package com.familyguard.data.repository

import com.familyguard.data.local.PendingScreenshotDao
import com.familyguard.data.local.PendingScreenshotEntity
import com.familyguard.domain.model.EventEnvelope
import com.familyguard.domain.model.EventMetadata
import com.familyguard.domain.model.EventType
import com.familyguard.domain.model.PendingScreenshot
import com.familyguard.domain.model.PendingScreenshotSyncResult
import com.familyguard.domain.model.RiskAssessment
import com.familyguard.domain.model.RiskLevel
import com.familyguard.domain.model.ScreenshotUploadException
import com.familyguard.domain.model.SourceApp
import com.familyguard.domain.repository.IEventRepository
import com.familyguard.domain.repository.IPendingScreenshotRepository
import com.familyguard.domain.repository.IScreenshotUploader
import com.familyguard.domain.repository.ITokenStore
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonObject
import java.io.File
import java.io.IOException
import java.time.Instant
import java.time.ZoneId
import java.util.UUID

/**
 * Offline-first screenshot cache backed by Room + app-private file storage.
 *
 * When the parent's backend is offline, authorized screenshots are saved locally instead of
 * being dropped. Once the backend comes back online, [syncPending] uploads each cached image
 * with the device's stored credentials, links `screenshot_media_ref` onto any queued
 * `TEXT_DETECTED` event, and enqueues the corresponding `SCREENSHOT_CAPTURED` event.
 */
class PendingScreenshotRepository(
    private val dao: PendingScreenshotDao,
    private val storageDir: File,
    private val tokenStore: ITokenStore,
    private val screenshotUploader: IScreenshotUploader,
    private val eventRepository: IEventRepository,
    private val appVersion: String,
    private val androidVersion: Int,
    private val clockMs: () -> Long = { System.currentTimeMillis() },
    private val maxCachedScreenshots: Int = IPendingScreenshotRepository.MAX_CACHED_SCREENSHOTS,
) : IPendingScreenshotRepository {
    private val syncMutex = Mutex()

    private fun ensureDir(): File = storageDir.apply { mkdirs() }

    private fun fileFor(sourceEventId: String): File {
        val safeId = sourceEventId.replace(Regex("[^a-zA-Z0-9_-]"), "")
        return File(ensureDir(), "pending_$safeId.bin")
    }

    override suspend fun enqueue(
        screenshot: PendingScreenshot,
        imageBytes: ByteArray,
        ttlMillis: Long,
    ): Boolean {
        val now = clockMs()
        pruneExpired()

        val file = withContext(Dispatchers.IO) {
            fileFor(screenshot.sourceEventId).apply { writeBytes(imageBytes) }
        }

        val entity = PendingScreenshotEntity(
            sourceEventId = screenshot.sourceEventId,
            authorizedSessionId = screenshot.authorizedSessionId,
            filePath = file.absolutePath,
            contentType = screenshot.contentType,
            width = screenshot.width,
            height = screenshot.height,
            sha256 = screenshot.sha256,
            packageName = screenshot.packageName,
            appName = screenshot.appName,
            detectedAtMs = screenshot.detectedAtMs,
            isTextLinked = screenshot.isTextLinked,
            visualHintCategory = screenshot.visualHintCategory,
            visualHintScore = screenshot.visualHintScore,
            visualHintLabel = screenshot.visualHintLabel,
            visualHintEngine = screenshot.visualHintEngine,
            visualHintSuspicious = screenshot.visualHintSuspicious,
            retryCount = 0,
            createdAtMs = now,
            expiresAtMs = now + ttlMillis,
        )

        val rowId = dao.insertIgnore(entity)
        if (rowId == -1L) {
            return false
        }

        val total = dao.countAll()
        if (total > maxCachedScreenshots) {
            val oldest = dao.getOldest(total - maxCachedScreenshots)
            oldest.forEach { old -> deleteFile(old.filePath) }
            if (oldest.isNotEmpty()) {
                dao.deleteByIds(oldest.map { it.sourceEventId })
            }
        }
        return true
    }

    override suspend fun pendingCount(): Int = dao.countAll()

    override fun observePendingCount(): Flow<Int> = dao.observeCount()

    override suspend fun pruneExpired() {
        val expired = dao.getExpired(clockMs())
        if (expired.isNotEmpty()) {
            expired.forEach { deleteFile(it.filePath) }
            dao.deleteByIds(expired.map { it.sourceEventId })
        }
    }

    override suspend fun clearAll() = syncMutex.withLock {
        dao.getAll().forEach { deleteFile(it.filePath) }
        dao.deleteAll()
        storageDir.listFiles()?.forEach { runCatching { it.delete() } }
        Unit
    }

    override suspend fun syncPending(batchSize: Int): PendingScreenshotSyncResult = syncMutex.withLock {
        val creds = tokenStore.getCredentials()
            ?: return@withLock PendingScreenshotSyncResult(0, 0, failedRetryable = false, errorMessage = "Device not paired")

        pruneExpired()
        val batch = dao.getPendingBatch(limit = batchSize, nowMs = clockMs())
        if (batch.isEmpty()) {
            return@withLock PendingScreenshotSyncResult(0, 0, failedRetryable = false)
        }

        var uploadedCount = 0
        var droppedCount = 0

        for (item in batch) {
            val file = File(item.filePath)
            if (!file.exists()) {
                dao.deleteById(item.sourceEventId)
                droppedCount++
                continue
            }

            val bytes = withContext(Dispatchers.IO) { runCatching { file.readBytes() }.getOrNull() }
            if (bytes == null || bytes.isEmpty()) {
                deleteFile(item.filePath)
                dao.deleteById(item.sourceEventId)
                droppedCount++
                continue
            }

            val uploadResult = screenshotUploader.uploadScreenshot(
                sourceEventId = item.sourceEventId,
                authorizedSessionId = item.authorizedSessionId,
                imageBytes = bytes,
                contentType = item.contentType,
                width = item.width,
                height = item.height,
                sha256 = item.sha256,
            )

            val uploaded = uploadResult.getOrNull()
            if (uploaded != null) {
                val timestampIso = Instant.ofEpochMilli(item.detectedAtMs).toString()
                val timezoneId = ZoneId.systemDefault().id

                if (item.isTextLinked) {
                    eventRepository.attachScreenshotRef(item.sourceEventId, uploaded.mediaRef)
                    val envelope = EventEnvelope(
                        eventId = UUID.randomUUID().toString(),
                        deviceId = creds.deviceId,
                        childProfileId = creds.childProfileId,
                        eventType = EventType.SCREENSHOT_CAPTURED,
                        timestamp = timestampIso,
                        sourceApp = SourceApp(item.packageName, item.appName),
                        payload = buildJsonObject {
                            put("media_ref", uploaded.mediaRef)
                            put("content_type", uploaded.contentType)
                            put("size_bytes", uploaded.sizeBytes)
                            put("width", uploaded.width)
                            put("height", uploaded.height)
                            put("sha256", uploaded.sha256)
                            put("authorized_session_id", uploaded.authorizedSessionId)
                            put("source_event_id", item.sourceEventId)
                            put("expires_at", uploaded.expiresAtIso)
                        },
                        metadata = EventMetadata(
                            appVersion = appVersion,
                            androidVersion = androidVersion,
                            timezone = timezoneId,
                        ),
                    )
                    eventRepository.enqueue(envelope)
                } else {
                    val envelope = EventEnvelope(
                        eventId = item.sourceEventId,
                        deviceId = creds.deviceId,
                        childProfileId = creds.childProfileId,
                        eventType = EventType.SCREENSHOT_CAPTURED,
                        timestamp = timestampIso,
                        sourceApp = SourceApp(item.packageName, item.appName),
                        payload = buildJsonObject {
                            put("media_ref", uploaded.mediaRef)
                            put("content_type", uploaded.contentType)
                            put("size_bytes", uploaded.sizeBytes)
                            put("width", uploaded.width)
                            put("height", uploaded.height)
                            put("sha256", uploaded.sha256)
                            put("authorized_session_id", uploaded.authorizedSessionId)
                            put("visual_screening_requested", true)
                            if (item.visualHintCategory != null && item.visualHintScore != null && item.visualHintLabel != null && item.visualHintEngine != null) {
                                putJsonObject("client_visual_hint") {
                                    put("category", item.visualHintCategory)
                                    put("score", item.visualHintScore)
                                    put("label", item.visualHintLabel)
                                    put("engine", item.visualHintEngine)
                                }
                            }
                            put("expires_at", uploaded.expiresAtIso)
                        },
                        risk = if (item.visualHintSuspicious && item.visualHintScore != null && item.visualHintCategory != null) {
                            RiskAssessment(
                                score = item.visualHintScore,
                                level = if (item.visualHintScore >= 85) RiskLevel.CRITICAL else RiskLevel.HIGH,
                                categories = listOf(item.visualHintCategory),
                            )
                        } else {
                            null
                        },
                        metadata = EventMetadata(
                            appVersion = appVersion,
                            androidVersion = androidVersion,
                            timezone = timezoneId,
                        ),
                    )
                    eventRepository.enqueue(envelope)
                }

                deleteFile(item.filePath)
                dao.deleteById(item.sourceEventId)
                uploadedCount++
            } else {
                val err = uploadResult.exceptionOrNull()
                val retryable = when (err) {
                    is ScreenshotUploadException -> err.retryable
                    is IOException -> true
                    else -> false
                }
                if (retryable) {
                    dao.markRetry(item.sourceEventId)
                    return@withLock PendingScreenshotSyncResult(
                        uploaded = uploadedCount,
                        dropped = droppedCount,
                        failedRetryable = true,
                        errorMessage = err?.message ?: "Backend unreachable",
                    )
                } else {
                    deleteFile(item.filePath)
                    dao.deleteById(item.sourceEventId)
                    droppedCount++
                }
            }
        }

        PendingScreenshotSyncResult(
            uploaded = uploadedCount,
            dropped = droppedCount,
            failedRetryable = false,
        )
    }

    private fun deleteFile(path: String) {
        runCatching { File(path).delete() }
    }
}
