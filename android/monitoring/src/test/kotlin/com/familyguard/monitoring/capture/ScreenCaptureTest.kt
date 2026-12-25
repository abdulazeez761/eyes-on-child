package com.familyguard.monitoring.capture

import com.familyguard.domain.model.EventEnvelope
import com.familyguard.domain.model.EventType
import com.familyguard.domain.model.PairedDeviceCredentials
import com.familyguard.domain.model.RiskLevel
import com.familyguard.domain.model.SyncResult
import com.familyguard.domain.model.UploadedScreenshot
import com.familyguard.domain.repository.IEventRepository
import com.familyguard.domain.repository.ITokenStore
import com.familyguard.monitoring.content.CandidateSource
import com.familyguard.monitoring.content.ContentCategory
import com.familyguard.monitoring.content.ContentDetection
import com.familyguard.monitoring.content.ContentEventEmitter
import com.familyguard.monitoring.content.ContentMonitoringConfig
import com.familyguard.monitoring.content.FilterResult
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

private class TestEventRepo : IEventRepository {
    val queued = mutableListOf<EventEnvelope>()
    private val count = MutableStateFlow(0)
    override suspend fun enqueue(event: EventEnvelope, ttlMillis: Long): Boolean {
        queued.add(event)
        count.value = queued.size
        return true
    }
    override suspend fun pendingCount(): Int = queued.size
    override fun observePendingCount(): Flow<Int> = count
    override suspend fun syncPendingBatch(batchSize: Int): SyncResult = SyncResult(0, 0, 0)
    override suspend fun pruneExpired() {}
}

private class TestTokenStore : ITokenStore {
    private val creds = PairedDeviceCredentials("https://example.test/", "dev-1", "prof-1", "Pixel", "acc", "ref")
    override fun getCredentials() = creds
    override fun saveCredentials(credentials: PairedDeviceCredentials) {}
    override fun updateTokens(accessToken: String, refreshToken: String) {}
    override fun getLastSyncAtIso(): String? = null
    override fun setLastSyncAtIso(iso: String) {}
    override fun hasAcknowledgedDisclosure(): Boolean = true
    override fun setDisclosureAcknowledged(acknowledged: Boolean) {}
    override fun getLastUsageStatsPermissionState(): Boolean? = true
    override fun setLastUsageStatsPermissionState(granted: Boolean) {}
    override fun clearAll() {}
}

class ScreenCaptureTest {
    @Test
    fun `ScreenshotProcessor scales dimensions and purges expired temporary files`() {
        assertEquals(720 to 1280, ScreenshotProcessor.computeScaledDimensions(1440, 2560, 720, 1280))
        assertEquals(500 to 900, ScreenshotProcessor.computeScaledDimensions(500, 900, 720, 1280))

        val tempRoot = File(System.getProperty("java.io.tmpdir"), "fg_test_${System.nanoTime()}").apply { mkdirs() }
        try {
            var now = 1_000_000L
            val processor = ScreenshotProcessor(
                cacheDir = tempRoot,
                config = ScreenshotConfig(tempFileExpiryMs = 10_000L),
                clockMs = { now },
            )
            val file = processor.writeTemporary("evt-1", byteArrayOf(1, 2, 3, 4))
            assertTrue(file.exists())
            file.setLastModified(now - 20_000L)
            processor.purgeExpiredTemporaryFiles()
            assertFalse(file.exists())
        } finally {
            tempRoot.deleteRecursively()
        }
    }

    @Test
    fun `ContentEventEmitter uploads authorized screenshot before queuing and links media_ref`() = runTest {
        val repo = TestEventRepo()
        val trigger = object : IScreenCaptureTrigger {
            override fun isCaptureSessionActive(): Boolean = true
            override suspend fun captureAndUploadForEvent(sourceEventId: String) = UploadedScreenshot(
                mediaRef = "scr-abc123",
                contentType = "image/webp",
                sizeBytes = 42_000,
                width = 720,
                height = 1280,
                sha256 = "a".repeat(64),
                authorizedSessionId = "11111111-1111-4111-8111-111111111111",
                expiresAtIso = "2026-12-30T12:00:00Z",
            )
        }
        val emitter = ContentEventEmitter(
            eventRepository = repo,
            tokenStore = TestTokenStore(),
            config = ContentMonitoringConfig(),
            appVersion = "1.0.0",
            androidVersion = 35,
            onQueued = {},
            screenCaptureTrigger = trigger,
        )

        emitter.emit(
            ContentDetection(
                packageName = ContentMonitoringConfig.INSTAGRAM,
                text = "nobody likes you go die",
                source = CandidateSource.VISIBLE_CONTENT,
                result = FilterResult(75, RiskLevel.HIGH, listOf(ContentCategory.CYBERBULLYING), listOf("bullying_explicit_en"), 0.8, true),
                detectedAtMs = 1_700_000_000_000L,
            ),
        )

        assertEquals(2, repo.queued.size)
        val textEvt = repo.queued[0]
        val shotEvt = repo.queued[1]
        assertEquals(EventType.TEXT_DETECTED, textEvt.eventType)
        assertEquals("scr-abc123", textEvt.payload["screenshot_media_ref"]?.jsonPrimitive?.content)
        assertEquals(EventType.SCREENSHOT_CAPTURED, shotEvt.eventType)
        assertEquals(textEvt.eventId, shotEvt.payload["source_event_id"]?.jsonPrimitive?.content)
        assertEquals("scr-abc123", shotEvt.payload["media_ref"]?.jsonPrimitive?.content)
    }

    @Test
    fun `ContentEventEmitter falls back to text-only when capture permission is inactive`() = runTest {
        val repo = TestEventRepo()
        val inactiveTrigger = object : IScreenCaptureTrigger {
            override fun isCaptureSessionActive(): Boolean = false
            override suspend fun captureAndUploadForEvent(sourceEventId: String): UploadedScreenshot? =
                throw AssertionError("Should not capture when session is inactive")
        }
        val emitter = ContentEventEmitter(
            eventRepository = repo,
            tokenStore = TestTokenStore(),
            config = ContentMonitoringConfig(),
            appVersion = "1.0.0",
            androidVersion = 35,
            onQueued = {},
            screenCaptureTrigger = inactiveTrigger,
        )

        emitter.emit(
            ContentDetection(
                packageName = ContentMonitoringConfig.YOUTUBE,
                text = "blackout challenge tutorial",
                source = CandidateSource.VISIBLE_CONTENT,
                result = FilterResult(70, RiskLevel.HIGH, listOf(ContentCategory.DANGEROUS_CHALLENGES), listOf("challenge_explicit"), 0.7, true),
                detectedAtMs = 1_700_000_000_000L,
            ),
        )

        assertEquals(1, repo.queued.size)
        assertEquals(EventType.TEXT_DETECTED, repo.queued[0].eventType)
        assertNull(repo.queued[0].payload["screenshot_media_ref"])
    }
}
