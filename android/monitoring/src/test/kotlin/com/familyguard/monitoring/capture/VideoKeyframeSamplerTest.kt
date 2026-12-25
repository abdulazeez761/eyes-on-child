package com.familyguard.monitoring.capture

import com.familyguard.domain.model.UploadedScreenshot
import com.familyguard.monitoring.content.CandidateSource
import com.familyguard.monitoring.content.ContentDetection
import com.familyguard.monitoring.content.ContentFilter
import com.familyguard.monitoring.content.ContentMonitoringConfig
import com.familyguard.monitoring.content.EventDeduplicator
import com.familyguard.monitoring.content.RateLimiter
import com.familyguard.monitoring.content.SuspiciousContentSink
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class VideoKeyframeSamplerTest {

    private class FakeFrameSource(
        var active: Boolean = true,
    ) : IAuthorizedFrameSource {
        var captureCount = 0
        var uploadCount = 0

        override fun isCaptureSessionActive(): Boolean = active

        override suspend fun captureSingleFrameForScreening(): CapturedFrame {
            captureCount++
            return CapturedFrame(bitmap = null)
        }

        override suspend fun uploadCapturedFrame(
            sourceEventId: String,
            frame: CapturedFrame,
        ): UploadedScreenshot {
            uploadCount++
            return UploadedScreenshot(
                mediaRef = "media-$uploadCount",
                contentType = "image/webp",
                sizeBytes = 12_345,
                width = 480,
                height = 854,
                sha256 = "a".repeat(64),
                authorizedSessionId = "session-1",
                expiresAtIso = "2027-01-01T00:00:00Z",
            )
        }
    }

    @Test
    fun `discards benign Reel frames locally without uploading`() {
        val dispatcher = StandardTestDispatcher()
        val scope = TestScope(dispatcher)
        val source = FakeFrameSource(active = true)
        val emitted = mutableListOf<ContentDetection>()
        val sampler = VideoKeyframeSampler(
            frameSource = source,
            ocrAnalyzer = object : IFrameOcrAnalyzer {
                override suspend fun extractText(frame: CapturedFrame) = "Cooking pasta recipe tutorial"
            },
            contentFilter = ContentFilter(),
            deduplicator = EventDeduplicator(),
            rateLimiter = RateLimiter(),
            sink = object : SuspiciousContentSink {
                override suspend fun emit(detection: ContentDetection) {
                    emitted.add(detection)
                }
            },
            scope = scope,
            config = VideoSamplerConfig(
                settleDelayMs = 1_000L,
                minSampleIntervalMs = 20_000L,
                enablePeriodicVlmSampling = false,
            ),
            workDispatcher = dispatcher,
            clockMs = { scope.testScheduler.currentTime },
        )

        sampler.onVisualContentChanged(ContentMonitoringConfig.INSTAGRAM)
        scope.advanceTimeBy(1_500L)
        scope.runCurrent()

        assertEquals(1, source.captureCount)
        assertEquals(0, source.uploadCount)
        assertEquals(0, emitted.size)
    }

    @Test
    fun `uploads screenshot and emits VIDEO_OCR detection when burned-in Reel text is suspicious`() {
        val dispatcher = StandardTestDispatcher()
        val scope = TestScope(dispatcher)
        val source = FakeFrameSource(active = true)
        val emitted = mutableListOf<ContentDetection>()
        val sampler = VideoKeyframeSampler(
            frameSource = source,
            ocrAnalyzer = object : IFrameOcrAnalyzer {
                override suspend fun extractText(frame: CapturedFrame) = "try the blackout challenge tonight"
            },
            contentFilter = ContentFilter(),
            deduplicator = EventDeduplicator(),
            rateLimiter = RateLimiter(),
            sink = object : SuspiciousContentSink {
                override suspend fun emit(detection: ContentDetection) {
                    emitted.add(detection)
                }
            },
            scope = scope,
            config = VideoSamplerConfig(settleDelayMs = 1_000L, minSampleIntervalMs = 20_000L),
            workDispatcher = dispatcher,
            clockMs = { scope.testScheduler.currentTime },
        )

        sampler.onVisualContentChanged(ContentMonitoringConfig.INSTAGRAM)
        scope.advanceTimeBy(1_500L)
        scope.runCurrent()

        assertEquals(1, source.captureCount)
        assertEquals(1, source.uploadCount)
        assertEquals(1, emitted.size)
        assertEquals(CandidateSource.VIDEO_OCR, emitted[0].source)
        assertNotNull(emitted[0].preUploadedScreenshot)

        // Rapid follow-up scroll within throttle window must not re-capture
        sampler.onVisualContentChanged(ContentMonitoringConfig.INSTAGRAM)
        scope.advanceTimeBy(5_000L)
        scope.runCurrent()
        assertEquals(1, source.captureCount)
    }

    @Test
    fun `emits visual screenshot event when on-device LiteRT classifier flags pure-visual explicit frame`() {
        val dispatcher = StandardTestDispatcher()
        val scope = TestScope(dispatcher)
        val source = FakeFrameSource(active = true)
        val visualEvents = mutableListOf<Pair<String, VisualSafetyResult?>>()
        val sampler = VideoKeyframeSampler(
            frameSource = source,
            ocrAnalyzer = object : IFrameOcrAnalyzer {
                override suspend fun extractText(frame: CapturedFrame) = "" // Zero text on screen
            },
            contentFilter = ContentFilter(),
            deduplicator = EventDeduplicator(),
            rateLimiter = RateLimiter(),
            sink = object : SuspiciousContentSink {
                override suspend fun emit(detection: ContentDetection) {}
            },
            scope = scope,
            visualClassifier = object : IVisualSafetyClassifier {
                override fun isModelLoaded() = true
                override suspend fun classify(frame: CapturedFrame) = VisualSafetyResult(
                    category = com.familyguard.monitoring.content.ContentCategory.SEXUAL_CONTENT,
                    riskScore = 91,
                    confidence = 0.91,
                    isSuspicious = true,
                    label = "porn",
                    engine = "tflite_nsfw",
                )
            },
            visualSink = object : IVisualScreeningSink {
                override suspend fun emitVisualScreenshot(
                    packageName: String,
                    eventId: String,
                    uploaded: UploadedScreenshot,
                    detectedAtMs: Long,
                    visualHint: VisualSafetyResult?,
                ) {
                    visualEvents.add(uploaded.mediaRef to visualHint)
                }
            },
            config = VideoSamplerConfig(
                settleDelayMs = 1_000L,
                minSampleIntervalMs = 20_000L,
                enablePeriodicVlmSampling = false,
            ),
            workDispatcher = dispatcher,
            clockMs = { scope.testScheduler.currentTime },
        )

        sampler.onVisualContentChanged(ContentMonitoringConfig.INSTAGRAM)
        scope.advanceTimeBy(1_500L)
        scope.runCurrent()

        assertEquals(1, source.uploadCount)
        assertEquals(1, visualEvents.size)
        assertEquals("tflite_nsfw", visualEvents[0].second?.engine)
        assertEquals(91, visualEvents[0].second?.riskScore)
    }

    @Test
    fun `sends throttled periodic VLM visual frame when enabled and enforces 30s VLM cooldown`() {
        val dispatcher = StandardTestDispatcher()
        val scope = TestScope(dispatcher)
        val source = FakeFrameSource(active = true)
        val visualEvents = mutableListOf<String>()
        val sampler = VideoKeyframeSampler(
            frameSource = source,
            ocrAnalyzer = object : IFrameOcrAnalyzer {
                override suspend fun extractText(frame: CapturedFrame) = ""
            },
            contentFilter = ContentFilter(),
            deduplicator = EventDeduplicator(),
            rateLimiter = RateLimiter(),
            sink = object : SuspiciousContentSink {
                override suspend fun emit(detection: ContentDetection) {}
            },
            scope = scope,
            visualClassifier = object : IVisualSafetyClassifier {
                override fun isModelLoaded() = false
                override suspend fun classify(frame: CapturedFrame) = VisualSafetyResult.SAFE
            },
            visualSink = object : IVisualScreeningSink {
                override suspend fun emitVisualScreenshot(
                    packageName: String,
                    eventId: String,
                    uploaded: UploadedScreenshot,
                    detectedAtMs: Long,
                    visualHint: VisualSafetyResult?,
                ) {
                    visualEvents.add(uploaded.mediaRef)
                }
            },
            config = VideoSamplerConfig(
                settleDelayMs = 1_000L,
                minSampleIntervalMs = 10_000L,
                enablePeriodicVlmSampling = true,
                minVlmSampleIntervalMs = 30_000L,
            ),
            workDispatcher = dispatcher,
            clockMs = { scope.testScheduler.currentTime },
        )

        // First Reel -> periodic VLM sample sent
        sampler.onVisualContentChanged(ContentMonitoringConfig.INSTAGRAM)
        scope.advanceTimeBy(1_500L)
        scope.runCurrent()
        assertEquals(1, visualEvents.size)

        // 15s later -> OCR runs again, but periodic VLM is still in 30s cooldown (no upload)
        scope.advanceTimeBy(15_000L)
        sampler.onVisualContentChanged(ContentMonitoringConfig.INSTAGRAM)
        scope.advanceTimeBy(1_500L)
        scope.runCurrent()
        assertEquals(1, visualEvents.size)

        // 20s later (>30s since first VLM) -> second periodic VLM sample allowed
        scope.advanceTimeBy(20_000L)
        sampler.onVisualContentChanged(ContentMonitoringConfig.INSTAGRAM)
        scope.advanceTimeBy(1_500L)
        scope.runCurrent()
        assertEquals(2, visualEvents.size)
    }

    @Test
    fun `does not starve under continuous 500ms Reel accessibility ticks`() {
        val dispatcher = StandardTestDispatcher()
        val scope = TestScope(dispatcher)
        val source = FakeFrameSource(active = true)
        val visualEvents = mutableListOf<String>()
        val sampler = VideoKeyframeSampler(
            frameSource = source,
            ocrAnalyzer = object : IFrameOcrAnalyzer {
                override suspend fun extractText(frame: CapturedFrame) = ""
            },
            contentFilter = ContentFilter(),
            deduplicator = EventDeduplicator(),
            rateLimiter = RateLimiter(),
            sink = object : SuspiciousContentSink {
                override suspend fun emit(detection: ContentDetection) {}
            },
            scope = scope,
            visualSink = object : IVisualScreeningSink {
                override suspend fun emitVisualScreenshot(
                    packageName: String,
                    eventId: String,
                    uploaded: UploadedScreenshot,
                    detectedAtMs: Long,
                    visualHint: VisualSafetyResult?,
                ) {
                    visualEvents.add(uploaded.mediaRef)
                }
            },
            config = VideoSamplerConfig(
                settleDelayMs = 1_500L,
                minSampleIntervalMs = 15_000L,
                enablePeriodicVlmSampling = true,
                minVlmSampleIntervalMs = 25_000L,
            ),
            workDispatcher = dispatcher,
            clockMs = { scope.testScheduler.currentTime },
        )

        // Simulate playing Reel firing events every 500ms for 3 seconds
        repeat(6) {
            sampler.onVisualContentChanged(ContentMonitoringConfig.INSTAGRAM)
            scope.advanceTimeBy(500L)
            scope.runCurrent()
        }

        assertEquals(1, source.captureCount)
        assertEquals(1, visualEvents.size)
    }
}
