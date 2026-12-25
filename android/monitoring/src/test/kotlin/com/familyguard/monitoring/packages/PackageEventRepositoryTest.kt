package com.familyguard.monitoring.packages

import com.familyguard.domain.model.EventEnvelope
import com.familyguard.domain.model.EventType
import com.familyguard.domain.model.InstalledAppInfo
import com.familyguard.domain.model.PairedDeviceCredentials
import com.familyguard.domain.model.SyncResult
import com.familyguard.domain.repository.IEventRepository
import com.familyguard.domain.repository.IInstalledAppSnapshotStore
import com.familyguard.domain.repository.ITokenStore
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

private class InMemoryPackageSource(
    initial: List<InstalledAppInfo> = emptyList(),
) : PackageInfoSource {
    val tracked = linkedMapOf<String, InstalledAppInfo>()
    val systemOnly = hashSetOf<String>()

    init {
        initial.forEach { tracked[it.packageName] = it }
    }

    override fun listTrackedPackages(): List<InstalledAppInfo> = tracked.values.toList()
    override fun getTrackedPackage(packageName: String): InstalledAppInfo? = tracked[packageName]
    override fun isPackagePresent(packageName: String): Boolean =
        packageName in tracked || packageName in systemOnly
}

private class InMemorySnapshotStore : IInstalledAppSnapshotStore {
    private val map = linkedMapOf<String, InstalledAppInfo>()
    override suspend fun getAll(): List<InstalledAppInfo> = map.values.toList()
    override suspend fun get(packageName: String): InstalledAppInfo? = map[packageName]
    override suspend fun upsert(info: InstalledAppInfo) { map[info.packageName] = info }
    override suspend fun delete(packageName: String) { map.remove(packageName) }
    override suspend fun replaceAll(apps: List<InstalledAppInfo>) {
        map.clear()
        apps.forEach { map[it.packageName] = it }
    }
    override suspend fun clear() = map.clear()
}

private class RecordingEventRepository : IEventRepository {
    val events = mutableListOf<EventEnvelope>()
    private val seenIds = hashSetOf<String>()
    private val count = MutableStateFlow(0)

    override suspend fun enqueue(event: EventEnvelope, ttlMillis: Long): Boolean {
        if (!seenIds.add(event.eventId)) return false
        events.add(event)
        count.value = events.size
        return true
    }

    override suspend fun pendingCount(): Int = events.size
    override fun observePendingCount(): Flow<Int> = count
    override suspend fun syncPendingBatch(batchSize: Int): SyncResult = SyncResult(0, 0, 0)
    override suspend fun pruneExpired() {}
}

private class StubTokenStore : ITokenStore {
    private var creds: PairedDeviceCredentials? = PairedDeviceCredentials(
        serverBaseUrl = "https://example.test/",
        deviceId = "dev-111",
        childProfileId = "prof-111",
        deviceName = "Pixel",
        accessToken = "acc",
        refreshToken = "ref",
    )
    override fun getCredentials() = creds
    override fun saveCredentials(credentials: PairedDeviceCredentials) { creds = credentials }
    override fun updateTokens(accessToken: String, refreshToken: String) {}
    override fun getLastSyncAtIso(): String? = null
    override fun setLastSyncAtIso(iso: String) {}
    override fun hasAcknowledgedDisclosure(): Boolean = true
    override fun setDisclosureAcknowledged(acknowledged: Boolean) {}
    override fun getLastUsageStatsPermissionState(): Boolean? = true
    override fun setLastUsageStatsPermissionState(granted: Boolean) {}
    override fun clearAll() { creds = null }
}

class PackageEventRepositoryTest {
    private fun app(pkg: String, name: String, versionCode: Long = 1L, updatedAt: Long = 1_000L) =
        InstalledAppInfo(
            packageName = pkg,
            appName = name,
            versionName = "$versionCode.0",
            versionCode = versionCode,
            firstInstallTime = 1_000L,
            lastUpdateTime = updatedAt,
            isSystem = false,
        )

    @Test
    fun `detects new install, distinguishes update from uninstall, and ignores self`() = runTest {
        val source = InMemoryPackageSource(
            listOf(
                app("com.familyguard.child", "FamilyGuard Child"),
                app("com.instagram.android", "Instagram", versionCode = 10L),
            ),
        )
        val snapshot = InMemorySnapshotStore()
        val events = RecordingEventRepository()
        val repo = PackageEventRepository(
            packageSource = source,
            snapshotStore = snapshot,
            eventRepository = events,
            tokenStore = StubTokenStore(),
            selfPackageName = "com.familyguard.child",
            appVersion = "1.0.0",
            androidVersion = 35,
            clockMs = { 5_000L },
        )

        // Initial reconcile captures Instagram and ignores FamilyGuard itself
        val initial = repo.reconcile()
        assertTrue(initial.initialInventory)
        assertEquals(1, initial.eventsQueued)
        assertEquals("com.instagram.android", events.events[0].sourceApp?.packageName)
        assertTrue(events.events[0].payload["is_initial_inventory"]!!.jsonPrimitive.boolean)

        // Install a new game
        source.tracked["com.example.game"] = app("com.example.game", "Example Game", versionCode = 1L)
        assertTrue(repo.onPackageAdded("com.example.game", isReplacing = false))
        val installedEvt = events.events.last()
        assertEquals(EventType.APP_INSTALLED, installedEvt.eventType)
        assertFalse(installedEvt.payload["is_update"]!!.jsonPrimitive.boolean)

        // Update flow: ACTION_PACKAGE_REMOVED with EXTRA_REPLACING=true must NOT emit uninstall
        assertFalse(repo.onPackageRemoved("com.example.game", isReplacing = true))

        // Followed by ACTION_PACKAGE_REPLACED -> emits APP_INSTALLED with is_update=true
        source.tracked["com.example.game"] = app("com.example.game", "Example Game", versionCode = 2L, updatedAt = 2_000L)
        assertTrue(repo.onPackageAdded("com.example.game", isReplacing = true))
        val updateEvt = events.events.last()
        assertEquals(EventType.APP_INSTALLED, updateEvt.eventType)
        assertTrue(updateEvt.payload["is_update"]!!.jsonPrimitive.boolean)

        // Duplicate broadcast for same version is ignored
        assertFalse(repo.onPackageAdded("com.example.game", isReplacing = true))

        // Genuine uninstall
        source.tracked.remove("com.example.game")
        assertTrue(repo.onPackageRemoved("com.example.game", isReplacing = false))
        val uninstallEvt = events.events.last()
        assertEquals(EventType.APP_UNINSTALLED, uninstallEvt.eventType)
        assertEquals("com.example.game", uninstallEvt.sourceApp?.packageName)

        // Self-package events are always ignored
        assertFalse(repo.onPackageAdded("com.familyguard.child", isReplacing = true))
        assertFalse(repo.onPackageRemoved("com.familyguard.child", isReplacing = false))
    }

    @Test
    fun `reconcile catches missed installs and ignores system-app update rollback`() = runTest {
        val yt = app("com.google.android.youtube", "YouTube", versionCode = 50L)
        val source = InMemoryPackageSource(listOf(yt))
        val snapshot = InMemorySnapshotStore()
        val events = RecordingEventRepository()
        val repo = PackageEventRepository(
            packageSource = source,
            snapshotStore = snapshot,
            eventRepository = events,
            tokenStore = StubTokenStore(),
            selfPackageName = "com.familyguard.child",
            appVersion = "1.0.0",
            androidVersion = 35,
            clockMs = { 9_000L },
        )

        repo.reconcile()
        // Simulate YouTube updates uninstalled -> still present as factory system app
        source.tracked.remove("com.google.android.youtube")
        source.systemOnly.add("com.google.android.youtube")
        // Plus a new app installed while process was dead
        source.tracked["com.snapchat.android"] = app("com.snapchat.android", "Snapchat")

        val diffRes = repo.reconcile()
        assertFalse(diffRes.initialInventory)
        assertEquals(1, diffRes.eventsQueued)
        assertEquals(EventType.APP_INSTALLED, events.events.last().eventType)
        assertEquals("com.snapchat.android", events.events.last().sourceApp?.packageName)
    }
}
