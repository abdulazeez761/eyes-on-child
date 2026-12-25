package com.familyguard.data

import com.familyguard.data.local.EventDao
import com.familyguard.data.local.EventEntity
import com.familyguard.data.local.PendingScreenshotDao
import com.familyguard.data.local.PendingScreenshotEntity
import com.familyguard.data.remote.ApiClientFactory
import com.familyguard.data.remote.BatchEventResultItemDto
import com.familyguard.data.remote.BatchEventsRequestDto
import com.familyguard.data.remote.BatchEventsResponseDto
import com.familyguard.data.remote.BatchSummaryDto
import com.familyguard.data.remote.HeartbeatRequestDto
import com.familyguard.data.remote.HeartbeatResponseDto
import com.familyguard.data.remote.MonitoringApiService
import com.familyguard.data.remote.PairDeviceRequestDto
import com.familyguard.data.remote.PairDeviceResponseDto
import com.familyguard.data.remote.RefreshTokenRequestDto
import com.familyguard.data.remote.RefreshTokenResponseDto
import com.familyguard.data.remote.ScreenshotUploadRequestDto
import com.familyguard.data.remote.ScreenshotUploadResponseDto
import com.familyguard.data.repository.EventRepository
import com.familyguard.data.repository.OfflineSyncCoordinator
import com.familyguard.data.repository.PendingScreenshotRepository
import com.familyguard.domain.model.EventEnvelope
import com.familyguard.domain.model.EventMetadata
import com.familyguard.domain.model.EventType
import com.familyguard.domain.model.PairedDeviceCredentials
import com.familyguard.domain.model.PendingScreenshot
import com.familyguard.domain.model.RiskAssessment
import com.familyguard.domain.model.RiskLevel
import com.familyguard.domain.model.ScreenshotUploadException
import com.familyguard.domain.model.SourceApp
import com.familyguard.domain.model.UploadedScreenshot
import com.familyguard.domain.repository.IScreenshotUploader
import com.familyguard.domain.repository.ITokenStore
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import retrofit2.Call
import retrofit2.Response
import java.io.File

private class InMemoryPendingScreenshotDao : PendingScreenshotDao {
    private val items = linkedMapOf<String, PendingScreenshotEntity>()
    private val flow = MutableStateFlow(0)

    override suspend fun insertIgnore(entity: PendingScreenshotEntity): Long {
        if (items.containsKey(entity.sourceEventId)) return -1L
        items[entity.sourceEventId] = entity
        flow.value = items.size
        return items.size.toLong()
    }

    override suspend fun getPendingBatch(limit: Int, nowMs: Long): List<PendingScreenshotEntity> =
        items.values.filter { it.expiresAtMs > nowMs }.sortedBy { it.createdAtMs }.take(limit)

    override suspend fun getExpired(nowMs: Long): List<PendingScreenshotEntity> =
        items.values.filter { it.expiresAtMs <= nowMs }

    override suspend fun getOldest(count: Int): List<PendingScreenshotEntity> =
        items.values.sortedBy { it.createdAtMs }.take(count)

    override suspend fun countAll(): Int = items.size

    override fun observeCount(): Flow<Int> = flow

    override suspend fun getAll(): List<PendingScreenshotEntity> = items.values.toList()

    override suspend fun deleteAll(): Int {
        val count = items.size
        items.clear()
        flow.value = 0
        return count
    }

    override suspend fun deleteById(sourceEventId: String): Int {
        val removed = if (items.remove(sourceEventId) != null) 1 else 0
        flow.value = items.size
        return removed
    }

    override suspend fun deleteByIds(ids: List<String>): Int {
        var removed = 0
        ids.forEach { if (items.remove(it) != null) removed++ }
        flow.value = items.size
        return removed
    }

    override suspend fun markRetry(sourceEventId: String) {
        items[sourceEventId]?.let { items[sourceEventId] = it.copy(retryCount = it.retryCount + 1) }
    }

    fun get(id: String): PendingScreenshotEntity? = items[id]
}

private class InMemoryEventDao : EventDao {
    val items = linkedMapOf<String, EventEntity>()
    private val flow = MutableStateFlow(0)

    override suspend fun insertIgnore(entity: EventEntity): Long {
        if (items.containsKey(entity.eventId)) return -1L
        items[entity.eventId] = entity
        flow.value = items.size
        return items.size.toLong()
    }

    override suspend fun getPendingBatch(limit: Int, nowMs: Long): List<EventEntity> =
        items.values.filter { it.expiresAtMs > nowMs }.sortedBy { it.createdAtMs }.take(limit)

    override suspend fun countAll(): Int = items.size

    override fun observeCount(): Flow<Int> = flow

    override suspend fun getById(eventId: String): EventEntity? = items[eventId]

    override suspend fun updateEnvelopeJson(eventId: String, envelopeJson: String): Int {
        val existing = items[eventId] ?: return 0
        items[eventId] = existing.copy(envelopeJson = envelopeJson)
        return 1
    }

    override suspend fun deleteAll(): Int {
        val count = items.size
        items.clear()
        flow.value = 0
        return count
    }

    override suspend fun deleteByIds(eventIds: List<String>): Int {
        var removed = 0
        eventIds.forEach { if (items.remove(it) != null) removed++ }
        flow.value = items.size
        return removed
    }

    override suspend fun markRetry(eventIds: List<String>, status: String) {
        eventIds.forEach { id ->
            items[id]?.let { items[id] = it.copy(status = status, retryCount = it.retryCount + 1) }
        }
    }

    override suspend fun deleteExpired(nowMs: Long): Int {
        val expired = items.values.filter { it.expiresAtMs <= nowMs }.map { it.eventId }
        return deleteByIds(expired)
    }

    override suspend fun trimOldest(excessCount: Int): Int {
        val oldest = items.values.sortedBy { it.createdAtMs }.take(excessCount).map { it.eventId }
        return deleteByIds(oldest)
    }
}

private class TestTokenStore(
    private var creds: PairedDeviceCredentials? = PairedDeviceCredentials(
        serverBaseUrl = "http://localhost:4000/",
        deviceId = "dev-1",
        childProfileId = "prof-1",
        deviceName = "Pixel",
        accessToken = "acc-token",
        refreshToken = "ref-token",
    ),
) : ITokenStore {
    override fun getCredentials() = creds
    override fun saveCredentials(credentials: PairedDeviceCredentials) { creds = credentials }
    override fun updateTokens(accessToken: String, refreshToken: String) {
        creds = creds?.copy(accessToken = accessToken, refreshToken = refreshToken)
    }
    override fun getLastSyncAtIso(): String? = null
    override fun setLastSyncAtIso(iso: String) {}
    override fun hasAcknowledgedDisclosure() = true
    override fun setDisclosureAcknowledged(acknowledged: Boolean) {}
    override fun getLastUsageStatsPermissionState(): Boolean? = null
    override fun setLastUsageStatsPermissionState(granted: Boolean) {}
    override fun clearAll() { creds = null }
}

private class NoOpApiService : MonitoringApiService {
    override suspend fun pairDevice(request: PairDeviceRequestDto): Response<PairDeviceResponseDto> =
        throw NotImplementedError()

    override fun refreshDeviceTokenCall(request: RefreshTokenRequestDto): Call<RefreshTokenResponseDto> =
        throw NotImplementedError()

    override suspend fun sendHeartbeat(request: HeartbeatRequestDto): Response<HeartbeatResponseDto> =
        throw NotImplementedError()

    override suspend fun uploadEventBatch(request: BatchEventsRequestDto): Response<BatchEventsResponseDto> =
        Response.success(
            BatchEventsResponseDto(
                deviceId = request.deviceId,
                summary = BatchSummaryDto(accepted = request.events.size, duplicate = 0, rejected = 0),
                results = request.events.map { BatchEventResultItemDto(it.eventId, "ACCEPTED") },
            ),
        )

    override suspend fun uploadScreenshot(request: ScreenshotUploadRequestDto): Response<ScreenshotUploadResponseDto> =
        throw NotImplementedError()
}

class PendingScreenshotRepositoryTest {
    @get:Rule
    val tempFolder = TemporaryFolder()

    @Test
    fun `cached text-linked screenshot uploads on reconnect and patches TEXT_DETECTED`() = runTest {
        var now = 1_700_000_000_000L
        val eventDao = InMemoryEventDao()
        val screenshotDao = InMemoryPendingScreenshotDao()
        val tokenStore = TestTokenStore()
        val eventRepo = EventRepository(eventDao, tokenStore, { NoOpApiService() }, clockMs = { now })

        val uploader = object : IScreenshotUploader {
            var shouldFailRetryable = true
            override suspend fun uploadScreenshot(
                sourceEventId: String,
                authorizedSessionId: String,
                imageBytes: ByteArray,
                contentType: String,
                width: Int,
                height: Int,
                sha256: String,
            ): Result<UploadedScreenshot> {
                if (shouldFailRetryable) {
                    return Result.failure(ScreenshotUploadException(retryable = true, message = "Connection refused"))
                }
                return Result.success(
                    UploadedScreenshot(
                        mediaRef = "media-ref-123",
                        contentType = contentType,
                        sizeBytes = imageBytes.size,
                        width = width,
                        height = height,
                        sha256 = sha256,
                        authorizedSessionId = authorizedSessionId,
                        expiresAtIso = "2026-12-26T00:00:00Z",
                    ),
                )
            }
        }

        val storageDir = tempFolder.newFolder("pending_shots")
        val repo = PendingScreenshotRepository(
            dao = screenshotDao,
            storageDir = storageDir,
            tokenStore = tokenStore,
            screenshotUploader = uploader,
            eventRepository = eventRepo,
            appVersion = "1.0.0",
            androidVersion = 34,
            clockMs = { now },
        )

        val textEventId = "evt-text-1"
        eventRepo.enqueue(
            EventEnvelope(
                eventId = textEventId,
                deviceId = "dev-1",
                childProfileId = "prof-1",
                eventType = EventType.TEXT_DETECTED,
                timestamp = "2026-12-25T12:00:00Z",
                sourceApp = SourceApp("com.instagram.android", "Instagram"),
                payload = buildJsonObject { put("text_excerpt", "bad words") },
                risk = RiskAssessment(75, RiskLevel.HIGH, listOf("PROFANITY")),
                metadata = EventMetadata("1.0.0", 34, "UTC"),
            ),
        )

        val enqueued = repo.enqueue(
            PendingScreenshot(
                sourceEventId = textEventId,
                authorizedSessionId = "sess-1",
                contentType = "image/jpeg",
                width = 540,
                height = 960,
                sha256 = "abc123",
                packageName = "com.instagram.android",
                appName = "Instagram",
                detectedAtMs = now,
                isTextLinked = true,
            ),
            imageBytes = byteArrayOf(1, 2, 3, 4),
        )
        assertTrue(enqueued)
        assertEquals(1, repo.pendingCount())
        assertEquals(1, storageDir.listFiles()?.size ?: 0)

        // While backend is offline, syncPending pauses cleanly and keeps file
        val offlineSync = repo.syncPending()
        assertTrue(offlineSync.failedRetryable)
        assertEquals(0, offlineSync.uploaded)
        assertEquals(1, repo.pendingCount())
        assertEquals(1, screenshotDao.get(textEventId)?.retryCount)

        // Backend comes back online
        uploader.shouldFailRetryable = false
        val onlineSync = repo.syncPending()
        assertFalse(onlineSync.failedRetryable)
        assertEquals(1, onlineSync.uploaded)
        assertEquals(0, repo.pendingCount())
        assertEquals(0, storageDir.listFiles()?.size ?: 0)

        // TEXT_DETECTED should now have screenshot_media_ref patched, plus SCREENSHOT_CAPTURED enqueued
        assertEquals(2, eventRepo.pendingCount())
        val patchedTextJson = eventDao.getById(textEventId)?.envelopeJson
        assertNotNull(patchedTextJson)
        val patchedEnvelope = ApiClientFactory.json.decodeFromString(EventEnvelope.serializer(), patchedTextJson!!)
        assertEquals("media-ref-123", patchedEnvelope.payload["screenshot_media_ref"]?.jsonPrimitive?.content)
    }

    @Test
    fun `cached visual detection emits SCREENSHOT_CAPTURED with visual hint on reconnect`() = runTest {
        val now = 1_700_000_000_000L
        val eventDao = InMemoryEventDao()
        val screenshotDao = InMemoryPendingScreenshotDao()
        val tokenStore = TestTokenStore()
        val eventRepo = EventRepository(eventDao, tokenStore, { NoOpApiService() }, clockMs = { now })

        val uploader = object : IScreenshotUploader {
            override suspend fun uploadScreenshot(
                sourceEventId: String,
                authorizedSessionId: String,
                imageBytes: ByteArray,
                contentType: String,
                width: Int,
                height: Int,
                sha256: String,
            ): Result<UploadedScreenshot> = Result.success(
                UploadedScreenshot(
                    mediaRef = "media-vis-99",
                    contentType = contentType,
                    sizeBytes = imageBytes.size,
                    width = width,
                    height = height,
                    sha256 = sha256,
                    authorizedSessionId = authorizedSessionId,
                    expiresAtIso = "2026-12-26T00:00:00Z",
                ),
            )
        }

        val storageDir = tempFolder.newFolder("pending_vis")
        val repo = PendingScreenshotRepository(
            dao = screenshotDao,
            storageDir = storageDir,
            tokenStore = tokenStore,
            screenshotUploader = uploader,
            eventRepository = eventRepo,
            appVersion = "1.0.0",
            androidVersion = 34,
            clockMs = { now },
        )

        repo.enqueue(
            PendingScreenshot(
                sourceEventId = "vis-1",
                authorizedSessionId = "sess-2",
                contentType = "image/webp",
                width = 540,
                height = 960,
                sha256 = "def456",
                packageName = "com.google.android.youtube",
                appName = "YouTube",
                detectedAtMs = now,
                isTextLinked = false,
                visualHintCategory = "VIOLENCE",
                visualHintScore = 88,
                visualHintLabel = "weapon",
                visualHintEngine = "litert",
                visualHintSuspicious = true,
            ),
            imageBytes = byteArrayOf(9, 8, 7),
        )

        val result = repo.syncPending()
        assertEquals(1, result.uploaded)
        assertEquals(1, eventRepo.pendingCount())
        val savedJson = eventDao.getById("vis-1")?.envelopeJson
        assertNotNull(savedJson)
        val envelope = ApiClientFactory.json.decodeFromString(EventEnvelope.serializer(), savedJson!!)
        assertEquals(EventType.SCREENSHOT_CAPTURED, envelope.eventType)
        assertEquals("media-vis-99", envelope.payload["media_ref"]?.jsonPrimitive?.content)
        assertEquals("VIOLENCE", envelope.payload["client_visual_hint"]?.jsonObject?.get("category")?.jsonPrimitive?.content)
        assertEquals(RiskLevel.CRITICAL, envelope.risk?.level)
    }

    @Test
    fun `enforces max cache size and TTL pruning including disk cleanup`() = runTest {
        var now = 1_000_000L
        val eventDao = InMemoryEventDao()
        val screenshotDao = InMemoryPendingScreenshotDao()
        val tokenStore = TestTokenStore()
        val eventRepo = EventRepository(eventDao, tokenStore, { NoOpApiService() }, clockMs = { now })
        val uploader = object : IScreenshotUploader {
            override suspend fun uploadScreenshot(
                sourceEventId: String,
                authorizedSessionId: String,
                imageBytes: ByteArray,
                contentType: String,
                width: Int,
                height: Int,
                sha256: String,
            ): Result<UploadedScreenshot> = Result.failure(ScreenshotUploadException(false, "400 Bad Request"))
        }

        val storageDir = tempFolder.newFolder("pending_cap")
        val repo = PendingScreenshotRepository(
            dao = screenshotDao,
            storageDir = storageDir,
            tokenStore = tokenStore,
            screenshotUploader = uploader,
            eventRepository = eventRepo,
            appVersion = "1.0.0",
            androidVersion = 34,
            clockMs = { now },
            maxCachedScreenshots = 2,
        )

        repeat(3) { idx ->
            now += 100
            repo.enqueue(
                PendingScreenshot(
                    sourceEventId = "ev-$idx",
                    authorizedSessionId = "s",
                    contentType = "image/jpeg",
                    width = 100,
                    height = 100,
                    sha256 = "hash-$idx",
                    packageName = "com.instagram.android",
                    appName = "Instagram",
                    detectedAtMs = now,
                    isTextLinked = true,
                ),
                imageBytes = byteArrayOf(idx.toByte()),
                ttlMillis = 1_000L,
            )
        }

        // Oldest ev-0 should have been evicted from Room and disk
        assertEquals(2, repo.pendingCount())
        assertFalse(File(storageDir, "pending_ev-0.bin").exists())
        assertTrue(File(storageDir, "pending_ev-1.bin").exists())
        assertTrue(File(storageDir, "pending_ev-2.bin").exists())

        // Advance past TTL -> pruneExpired clears remaining files
        now += 2_000L
        repo.pruneExpired()
        assertEquals(0, repo.pendingCount())
        assertEquals(0, storageDir.listFiles()?.size ?: 0)
    }

    @Test
    fun `OfflineSyncCoordinator drains all screenshots before uploading linked TEXT_DETECTED events`() = runTest {
        val now = 1_700_000_000_000L
        val eventDao = InMemoryEventDao()
        val screenshotDao = InMemoryPendingScreenshotDao()
        val tokenStore = TestTokenStore()
        val uploadedEvents = mutableListOf<EventEnvelope>()

        val recordingApi = object : MonitoringApiService {
            override suspend fun pairDevice(request: PairDeviceRequestDto): Response<PairDeviceResponseDto> =
                throw NotImplementedError()

            override fun refreshDeviceTokenCall(request: RefreshTokenRequestDto): Call<RefreshTokenResponseDto> =
                throw NotImplementedError()

            override suspend fun sendHeartbeat(request: HeartbeatRequestDto): Response<HeartbeatResponseDto> =
                throw NotImplementedError()

            override suspend fun uploadEventBatch(request: BatchEventsRequestDto): Response<BatchEventsResponseDto> {
                uploadedEvents.addAll(request.events)
                return Response.success(
                    BatchEventsResponseDto(
                        deviceId = request.deviceId,
                        summary = BatchSummaryDto(accepted = request.events.size, duplicate = 0, rejected = 0),
                        results = request.events.map { BatchEventResultItemDto(it.eventId, "ACCEPTED") },
                    ),
                )
            }

            override suspend fun uploadScreenshot(request: ScreenshotUploadRequestDto): Response<ScreenshotUploadResponseDto> =
                throw NotImplementedError()
        }

        val eventRepo = EventRepository(eventDao, tokenStore, { recordingApi }, clockMs = { now })
        val uploader = object : IScreenshotUploader {
            var online = false
            override suspend fun uploadScreenshot(
                sourceEventId: String,
                authorizedSessionId: String,
                imageBytes: ByteArray,
                contentType: String,
                width: Int,
                height: Int,
                sha256: String,
            ): Result<UploadedScreenshot> {
                if (!online) {
                    return Result.failure(ScreenshotUploadException(retryable = true, message = "Backend offline"))
                }
                return Result.success(
                    UploadedScreenshot(
                        mediaRef = "scr_$sourceEventId",
                        contentType = contentType,
                        sizeBytes = imageBytes.size,
                        width = width,
                        height = height,
                        sha256 = sha256,
                        authorizedSessionId = authorizedSessionId,
                        expiresAtIso = "2026-12-26T00:00:00Z",
                    ),
                )
            }
        }

        val storageDir = tempFolder.newFolder("coord_shots")
        val shotRepo = PendingScreenshotRepository(
            dao = screenshotDao,
            storageDir = storageDir,
            tokenStore = tokenStore,
            screenshotUploader = uploader,
            eventRepository = eventRepo,
            appVersion = "1.0.0",
            androidVersion = 34,
            clockMs = { now },
        )
        val coordinator = OfflineSyncCoordinator(eventRepo, shotRepo, tokenStore)

        // Queue 3 linked text + screenshot detections while offline
        val ids = listOf("e-1", "e-2", "e-3")
        ids.forEach { id ->
            eventRepo.enqueue(
                EventEnvelope(
                    eventId = id,
                    deviceId = "dev-1",
                    childProfileId = "prof-1",
                    eventType = EventType.TEXT_DETECTED,
                    timestamp = "2026-12-25T12:00:00Z",
                    sourceApp = SourceApp("com.instagram.android", "Instagram"),
                    payload = buildJsonObject { put("text_excerpt", "flagged $id") },
                    metadata = EventMetadata("1.0.0", 34, "UTC"),
                ),
            )
            shotRepo.enqueue(
                PendingScreenshot(
                    sourceEventId = id,
                    authorizedSessionId = "sess-1",
                    contentType = "image/jpeg",
                    width = 540,
                    height = 960,
                    sha256 = "sha-$id",
                    packageName = "com.instagram.android",
                    appName = "Instagram",
                    detectedAtMs = now,
                    isTextLinked = true,
                ),
                imageBytes = byteArrayOf(1, 2, 3),
            )
        }

        // Offline sync pauses BEFORE uploading any TEXT_DETECTED events without screenshots
        val offlineRes = coordinator.syncAll(screenshotBatchSize = 1, eventBatchSize = 50)
        assertTrue(offlineRes.failedRetryable)
        assertEquals(0, uploadedEvents.size)
        assertEquals(6, coordinator.totalPendingCount())

        // Backend comes online -> even with screenshotBatchSize = 1, ALL 3 screenshots upload BEFORE events
        uploader.online = true
        val onlineRes = coordinator.syncAll(screenshotBatchSize = 1, eventBatchSize = 50)
        assertFalse(onlineRes.failedRetryable)
        assertEquals(3, onlineRes.screenshotsUploaded)
        assertEquals(6, onlineRes.eventsAccepted)
        assertEquals(0, coordinator.totalPendingCount())

        val textEvents = uploadedEvents.filter { it.eventType == EventType.TEXT_DETECTED }
        assertEquals(3, textEvents.size)
        ids.forEach { id ->
            val evt = textEvents.first { it.eventId == id }
            assertEquals("scr_$id", evt.payload["screenshot_media_ref"]?.jsonPrimitive?.content)
        }
    }
}
