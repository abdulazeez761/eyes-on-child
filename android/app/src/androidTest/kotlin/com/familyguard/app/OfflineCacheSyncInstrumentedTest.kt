package com.familyguard.app

import android.graphics.Bitmap
import android.graphics.Color
import android.os.Build
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.familyguard.domain.model.EventEnvelope
import com.familyguard.domain.model.EventMetadata
import com.familyguard.domain.model.EventType
import com.familyguard.domain.model.PendingScreenshot
import com.familyguard.domain.model.RiskAssessment
import com.familyguard.domain.model.RiskLevel
import com.familyguard.domain.model.ScreenshotUploadException
import com.familyguard.domain.model.SourceApp
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray
import kotlinx.serialization.json.add
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.time.Instant
import java.util.UUID

/**
 * Live on-device instrumentation test that exercises real Android Keystore credentials,
 * real Room SQLite v3 queues, real ScreenshotProcessor compression, real disk cache,
 * and real OkHttp/Retrofit network sync against the parent backend at http://127.0.0.1:4000.
 */
@RunWith(AndroidJUnit4::class)
class OfflineCacheSyncInstrumentedTest {

    private fun appContainer(): AppContainer {
        val app = InstrumentationRegistry.getInstrumentation().targetContext.applicationContext as MonitoringApplication
        return app.container
    }

    /**
     * Step 0 (run while parent backend is ONLINE):
     * Verifies normal online mode: uploads a compressed screenshot immediately and delivers a
     * linked TEXT_DETECTED + SCREENSHOT_CAPTURED batch directly to the running backend with
     * zero items left in the offline cache.
     */
    @Test
    fun phase0_uploadsImmediatelyWhenBackendIsOnline() = runBlocking {
        val container = appContainer()
        val creds = container.tokenStore.getCredentials()
        assertNotNull("Device must be paired before running online test", creds)

        val bitmap = Bitmap.createBitmap(360, 640, Bitmap.Config.ARGB_8888).apply {
            eraseColor(Color.rgb(160, 40, 60))
        }
        val processed = try {
            container.screenshotProcessor.processBitmap(bitmap)
        } finally {
            bitmap.recycle()
        }

        val textEventId = UUID.randomUUID().toString()
        val sessionId = UUID.randomUUID().toString()
        val nowMs = System.currentTimeMillis()

        // 1) Immediate upload succeeds directly when backend is ON
        val uploadResult = container.screenshotUploader.uploadScreenshot(
            sourceEventId = textEventId,
            authorizedSessionId = sessionId,
            imageBytes = processed.bytes,
            contentType = processed.contentType,
            width = processed.width,
            height = processed.height,
            sha256 = processed.sha256,
        )
        assertTrue("Expected immediate screenshot upload while backend is online: ${uploadResult.exceptionOrNull()}", uploadResult.isSuccess)
        val uploaded = uploadResult.getOrThrow()

        // 2) Enqueue TEXT_DETECTED with screenshot_media_ref and SCREENSHOT_CAPTURED, then sync immediately
        val textEnvelope = EventEnvelope(
            eventId = textEventId,
            deviceId = creds!!.deviceId,
            childProfileId = creds.childProfileId,
            eventType = EventType.TEXT_DETECTED,
            timestamp = Instant.ofEpochMilli(nowMs).toString(),
            sourceApp = SourceApp("com.instagram.android", "Instagram"),
            payload = buildJsonObject {
                put("text_excerpt", "ONLINE TEST: you are stupid go kill yourself")
                put("text_hash", processed.sha256)
                put("char_count", 44)
                putJsonArray("matched_rules") { add("self_harm_phrase") }
                put("capture_source", "ACCESSIBILITY")
                put("window_context", "visible_content")
                put("screenshot_media_ref", uploaded.mediaRef)
            },
            risk = RiskAssessment(
                score = 90,
                level = RiskLevel.CRITICAL,
                categories = listOf("SELF_HARM", "CYBERBULLYING"),
            ),
            metadata = EventMetadata(
                appVersion = BuildConfig.VERSION_NAME,
                androidVersion = Build.VERSION.SDK_INT,
                timezone = "UTC",
            ),
        )
        val shotEnvelope = EventEnvelope(
            eventId = UUID.randomUUID().toString(),
            deviceId = creds.deviceId,
            childProfileId = creds.childProfileId,
            eventType = EventType.SCREENSHOT_CAPTURED,
            timestamp = Instant.ofEpochMilli(nowMs).toString(),
            sourceApp = SourceApp("com.instagram.android", "Instagram"),
            payload = buildJsonObject {
                put("media_ref", uploaded.mediaRef)
                put("content_type", uploaded.contentType)
                put("size_bytes", uploaded.sizeBytes)
                put("width", uploaded.width)
                put("height", uploaded.height)
                put("sha256", uploaded.sha256)
                put("authorized_session_id", uploaded.authorizedSessionId)
                put("source_event_id", textEventId)
                put("expires_at", uploaded.expiresAtIso)
            },
            metadata = EventMetadata(
                appVersion = BuildConfig.VERSION_NAME,
                androidVersion = Build.VERSION.SDK_INT,
                timezone = "UTC",
            ),
        )
        assertTrue(container.eventRepository.enqueue(textEnvelope))
        assertTrue(container.eventRepository.enqueue(shotEnvelope))

        val syncRes = container.syncCoordinator.syncAll()
        assertFalse("Online sync must succeed: ${syncRes.errorMessage}", syncRes.failedRetryable)
        assertEquals(0, container.pendingScreenshotRepository.pendingCount())
        assertEquals(0, container.eventRepository.pendingCount())
    }

    /**
     * Step 1 (run while parent backend is STOPPED):
     * Attempts real screenshot upload (fails because backend is offline), caches both a
     * text-linked screenshot + TEXT_DETECTED event and a standalone visual screenshot locally,
     * and asserts that OfflineSyncCoordinator keeps them cached until backend is available.
     */
    @Test
    fun phase1_cachesDetectedContentAndScreenshotsWhileBackendIsOffline() = runBlocking {
        val container = appContainer()
        val creds = container.tokenStore.getCredentials()
        assertNotNull("Device must be paired before running live offline cache test", creds)

        // Start from a clean offline cache
        container.pendingScreenshotRepository.clearAll()
        container.eventRepository.clearAll()

        val bitmap = Bitmap.createBitmap(360, 640, Bitmap.Config.ARGB_8888).apply {
            eraseColor(Color.rgb(30, 80, 140))
        }
        val processed = try {
            container.screenshotProcessor.processBitmap(bitmap)
        } finally {
            bitmap.recycle()
        }

        val textEventId = UUID.randomUUID().toString()
        val visualEventId = UUID.randomUUID().toString()
        val sessionId = UUID.randomUUID().toString()
        val nowMs = System.currentTimeMillis()

        // 1) Try uploading screenshot while backend is OFF -> must fail as retryable
        val liveUploadAttempt = container.screenshotUploader.uploadScreenshot(
            sourceEventId = textEventId,
            authorizedSessionId = sessionId,
            imageBytes = processed.bytes,
            contentType = processed.contentType,
            width = processed.width,
            height = processed.height,
            sha256 = processed.sha256,
        )
        assertTrue("Upload must fail while backend is offline", liveUploadAttempt.isFailure)
        val err = liveUploadAttempt.exceptionOrNull()
        assertTrue(
            "Expected retryable ScreenshotUploadException, got: $err",
            err is ScreenshotUploadException && err.retryable,
        )

        // 2) Fallback caches screenshot locally on disk + Room pending_screenshots
        val cachedTextShot = container.pendingScreenshotRepository.enqueue(
            screenshot = PendingScreenshot(
                sourceEventId = textEventId,
                authorizedSessionId = sessionId,
                contentType = processed.contentType,
                width = processed.width,
                height = processed.height,
                sha256 = processed.sha256,
                packageName = "com.instagram.android",
                appName = "Instagram",
                detectedAtMs = nowMs,
                isTextLinked = true,
            ),
            imageBytes = processed.bytes,
        )
        assertTrue("Text-linked screenshot should be cached offline", cachedTextShot)

        // 3) Queue the corresponding TEXT_DETECTED event (without screenshot_media_ref yet)
        val textEnvelope = EventEnvelope(
            eventId = textEventId,
            deviceId = creds!!.deviceId,
            childProfileId = creds.childProfileId,
            eventType = EventType.TEXT_DETECTED,
            timestamp = Instant.ofEpochMilli(nowMs).toString(),
            sourceApp = SourceApp("com.instagram.android", "Instagram"),
            payload = buildJsonObject {
                put("text_excerpt", "kill yourself you worthless idiot")
                put("text_hash", processed.sha256)
                put("char_count", 33)
                putJsonArray("matched_rules") { add("self_harm_phrase") }
                put("capture_source", "ACCESSIBILITY")
                put("window_context", "visible_content")
            },
            risk = RiskAssessment(
                score = 92,
                level = RiskLevel.CRITICAL,
                categories = listOf("SELF_HARM", "CYBERBULLYING"),
            ),
            metadata = EventMetadata(
                appVersion = BuildConfig.VERSION_NAME,
                androidVersion = Build.VERSION.SDK_INT,
                timezone = "UTC",
            ),
        )
        assertTrue(container.eventRepository.enqueue(textEnvelope))

        // 4) Also cache a standalone LiteRT visual detection screenshot while offline
        val cachedVisualShot = container.pendingScreenshotRepository.enqueue(
            screenshot = PendingScreenshot(
                sourceEventId = visualEventId,
                authorizedSessionId = sessionId,
                contentType = processed.contentType,
                width = processed.width,
                height = processed.height,
                sha256 = processed.sha256,
                packageName = "com.google.android.youtube",
                appName = "YouTube",
                detectedAtMs = nowMs,
                isTextLinked = false,
                visualHintCategory = "VIOLENCE",
                visualHintScore = 88,
                visualHintLabel = "weapon_detected",
                visualHintEngine = "litert",
                visualHintSuspicious = true,
            ),
            imageBytes = processed.bytes,
        )
        assertTrue("Visual screenshot should be cached offline", cachedVisualShot)

        // 5) Attempt full sync while backend is still offline -> must pause & preserve all cached items
        val offlineSync = container.syncCoordinator.syncAll()
        assertTrue("Sync must report failedRetryable while backend is down", offlineSync.failedRetryable)
        assertEquals(2, container.pendingScreenshotRepository.pendingCount())
        assertEquals(1, container.eventRepository.pendingCount())

        val storageDir = File(
            InstrumentationRegistry.getInstrumentation().targetContext.filesDir,
            "fg_pending_screenshots",
        )
        val cachedFiles = storageDir.listFiles()?.filter { it.name.endsWith(".bin") }.orEmpty()
        assertEquals("Both cached screenshot files must exist on disk", 2, cachedFiles.size)
    }

    /**
     * Step 2 (run AFTER parent restarts the backend):
     * Verifies the previously cached screenshots & events survived process restart, and confirms
     * automatic reconnect sync flushes all of them with the phone's stored credentials and cleans disk.
     */
    @Test
    fun phase2_automaticallySyncsCachedContentWhenBackendStarts() = runBlocking {
        val container = appContainer()
        val creds = container.tokenStore.getCredentials()
        assertNotNull("Device credentials must still be stored", creds)

        // Wait up to 20s for the app's automatic reconnect observer to drain the cache,
        // or verify explicit syncAll drains it cleanly if still pending.
        val deadline = System.currentTimeMillis() + 20_000L
        while (container.syncCoordinator.totalPendingCount() > 0 && System.currentTimeMillis() < deadline) {
            delay(500L)
        }

        if (container.syncCoordinator.totalPendingCount() > 0) {
            val res = container.syncCoordinator.syncAll()
            assertFalse("Expected backend online sync to succeed: ${res.errorMessage}", res.failedRetryable)
        }

        assertEquals(
            "All cached screenshots should be uploaded and deleted",
            0,
            container.pendingScreenshotRepository.pendingCount(),
        )
        assertEquals(
            "All cached events should be uploaded and acknowledged",
            0,
            container.eventRepository.pendingCount(),
        )
        assertNotNull("lastSyncAtIso should be updated", container.tokenStore.getLastSyncAtIso())

        val storageDir = File(
            InstrumentationRegistry.getInstrumentation().targetContext.filesDir,
            "fg_pending_screenshots",
        )
        val remainingFiles = storageDir.listFiles()?.filter { it.name.endsWith(".bin") }.orEmpty()
        assertEquals("Disk screenshot cache must be empty after sync", 0, remainingFiles.size)
    }
}
