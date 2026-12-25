package com.familyguard.monitoring.packages

import com.familyguard.domain.model.EventEnvelope
import com.familyguard.domain.model.EventMetadata
import com.familyguard.domain.model.EventType
import com.familyguard.domain.model.InstalledAppInfo
import com.familyguard.domain.model.PairedDeviceCredentials
import com.familyguard.domain.model.SourceApp
import com.familyguard.domain.repository.IEventRepository
import com.familyguard.domain.repository.IInstalledAppSnapshotStore
import com.familyguard.domain.repository.ITokenStore
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import java.time.Instant
import java.time.ZoneId
import java.util.UUID

data class ReconcileResult(
    val eventsQueued: Int,
    val initialInventory: Boolean,
)

/**
 * Converts package lifecycle signals into APP_INSTALLED / APP_UNINSTALLED events.
 *
 * Two inputs feed this repository:
 *  1. Real-time broadcasts (PackageEventReceiver) while the app process is alive.
 *  2. Periodic reconciliation (PackageInventoryWorker) that diffs the local snapshot against
 *     PackageManager, catching changes missed while the process was stopped.
 *
 * Both paths share one snapshot and deterministic event IDs, so the same change is never reported twice.
 * The monitoring app itself is always ignored. It cannot observe its own uninstallation;
 * the backend heartbeat monitor covers that case.
 */
class PackageEventRepository(
    private val packageSource: PackageInfoSource,
    private val snapshotStore: IInstalledAppSnapshotStore,
    private val eventRepository: IEventRepository,
    private val tokenStore: ITokenStore,
    private val selfPackageName: String,
    private val appVersion: String,
    private val androidVersion: Int,
    private val clockMs: () -> Long = { System.currentTimeMillis() },
) {
    private val mutex = Mutex()

    /** Handles ACTION_PACKAGE_ADDED (isReplacing=false) and ACTION_PACKAGE_REPLACED (isReplacing=true). */
    suspend fun onPackageAdded(packageName: String, isReplacing: Boolean): Boolean = mutex.withLock {
        if (packageName == selfPackageName) return@withLock false
        val creds = tokenStore.getCredentials() ?: return@withLock false
        val info = packageSource.getTrackedPackage(packageName) ?: return@withLock false
        val previous = snapshotStore.get(packageName)
        if (previous != null && previous.hasSameInstallState(info)) return@withLock false

        val isUpdate = isReplacing || (previous != null && previous.firstInstallTime == info.firstInstallTime)
        val queued = eventRepository.enqueue(buildInstalledEvent(creds, info, isUpdate, initialInventory = false))
        snapshotStore.upsert(info)
        queued
    }

    /**
     * Handles ACTION_PACKAGE_REMOVED / ACTION_PACKAGE_FULLY_REMOVED.
     * EXTRA_REPLACING=true means the removal is part of an update, so it is ignored.
     */
    suspend fun onPackageRemoved(packageName: String, isReplacing: Boolean): Boolean = mutex.withLock {
        if (isReplacing || packageName == selfPackageName) return@withLock false
        val creds = tokenStore.getCredentials() ?: return@withLock false
        if (packageSource.isPackagePresent(packageName)) return@withLock false
        val previous = snapshotStore.get(packageName) ?: return@withLock false

        val queued = eventRepository.enqueue(buildUninstalledEvent(creds, previous))
        snapshotStore.delete(packageName)
        queued
    }

    suspend fun reconcile(): ReconcileResult = mutex.withLock {
        val creds = tokenStore.getCredentials() ?: return@withLock ReconcileResult(0, false)
        val current = packageSource.listTrackedPackages().filter { it.packageName != selfPackageName }
        val previous = snapshotStore.getAll()

        if (previous.isEmpty()) {
            var queued = 0
            current.forEach { app ->
                if (eventRepository.enqueue(buildInstalledEvent(creds, app, isUpdate = false, initialInventory = true))) {
                    queued++
                }
            }
            snapshotStore.replaceAll(current)
            return@withLock ReconcileResult(queued, initialInventory = true)
        }

        var queued = 0
        for (change in PackageInventoryDiffer.diff(previous, current)) {
            val event = when (change) {
                is PackageInventoryDiffer.Change.Installed ->
                    buildInstalledEvent(creds, change.app, isUpdate = false, initialInventory = false)
                is PackageInventoryDiffer.Change.Updated ->
                    buildInstalledEvent(creds, change.current, isUpdate = true, initialInventory = false)
                is PackageInventoryDiffer.Change.Removed ->
                    // A factory system app whose updates were removed is still present: not an uninstall.
                    if (packageSource.isPackagePresent(change.previous.packageName)) null
                    else buildUninstalledEvent(creds, change.previous)
            }
            if (event != null && eventRepository.enqueue(event)) queued++
        }
        snapshotStore.replaceAll(current)
        ReconcileResult(queued, initialInventory = false)
    }

    private fun buildInstalledEvent(
        creds: PairedDeviceCredentials,
        info: InstalledAppInfo,
        isUpdate: Boolean,
        initialInventory: Boolean,
    ): EventEnvelope {
        val now = clockMs()
        val eventId = deterministicId(
            "${creds.deviceId}|INSTALLED|${info.packageName}|${info.firstInstallTime}|${info.lastUpdateTime}|${info.versionCode}",
        )
        val installedAtMs = (if (isUpdate) info.lastUpdateTime else info.firstInstallTime).takeIf { it > 0 } ?: now
        return EventEnvelope(
            eventId = eventId,
            deviceId = creds.deviceId,
            childProfileId = creds.childProfileId,
            eventType = EventType.APP_INSTALLED,
            timestamp = iso(now),
            sourceApp = SourceApp(info.packageName, info.appName),
            payload = buildJsonObject {
                put("package_name", info.packageName)
                put("app_name", info.appName)
                info.versionName?.takeIf { it.isNotBlank() }?.let { put("version_name", it.take(64)) }
                put("version_code", info.versionCode)
                put("is_update", isUpdate)
                put("installed_at", iso(installedAtMs))
                put("is_system", info.isSystem)
                put("is_initial_inventory", initialInventory)
            },
            metadata = EventMetadata(
                appVersion = appVersion,
                androidVersion = androidVersion,
                timezone = ZoneId.systemDefault().id,
            ),
        )
    }

    private fun buildUninstalledEvent(creds: PairedDeviceCredentials, previous: InstalledAppInfo): EventEnvelope {
        val now = clockMs()
        return EventEnvelope(
            eventId = deterministicId("${creds.deviceId}|UNINSTALLED|${previous.packageName}|${previous.firstInstallTime}"),
            deviceId = creds.deviceId,
            childProfileId = creds.childProfileId,
            eventType = EventType.APP_UNINSTALLED,
            timestamp = iso(now),
            sourceApp = SourceApp(previous.packageName, previous.appName),
            payload = buildJsonObject {
                put("package_name", previous.packageName)
                put("app_name", previous.appName)
                put("removed_at", iso(now))
                put("is_replacing", false)
            },
            metadata = EventMetadata(
                appVersion = appVersion,
                androidVersion = androidVersion,
                timezone = ZoneId.systemDefault().id,
            ),
        )
    }

    private fun InstalledAppInfo.hasSameInstallState(other: InstalledAppInfo): Boolean =
        versionCode == other.versionCode &&
            lastUpdateTime == other.lastUpdateTime &&
            firstInstallTime == other.firstInstallTime

    private fun deterministicId(key: String): String =
        UUID.nameUUIDFromBytes(key.toByteArray(Charsets.UTF_8)).toString()

    private fun iso(ms: Long): String = Instant.ofEpochMilli(ms).toString()
}
