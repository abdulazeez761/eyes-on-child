package com.familyguard.monitoring.capture

import com.familyguard.domain.model.UploadedScreenshot
import com.familyguard.monitoring.content.CandidateSource
import com.familyguard.monitoring.content.ContentDetection
import com.familyguard.monitoring.content.ContentFilter
import com.familyguard.monitoring.content.ContentMonitoringConfig
import com.familyguard.monitoring.content.EventDeduplicator
import com.familyguard.monitoring.content.RateLimiter
import com.familyguard.monitoring.content.SuspiciousContentSink
import com.familyguard.monitoring.content.TextNormalizer
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.util.UUID

/**
 * Minimal abstraction for capturing a single frame for on-device screening and uploading it
 * ONLY if local screening flags it or an authorized periodic VLM visual check is due.
 */
sealed interface FrameUploadOutcome {
    data class Uploaded(val screenshot: UploadedScreenshot) : FrameUploadOutcome
    data object CachedOffline : FrameUploadOutcome
    data object Failed : FrameUploadOutcome
}

interface IAuthorizedFrameSource {
    fun isCaptureSessionActive(): Boolean
    suspend fun captureSingleFrameForScreening(): CapturedFrame?
    suspend fun uploadCapturedFrame(sourceEventId: String, frame: CapturedFrame): UploadedScreenshot?

    suspend fun uploadOrCacheCapturedFrame(
        sourceEventId: String,
        frame: CapturedFrame,
        packageName: String,
        appName: String,
        detectedAtMs: Long,
        isTextLinked: Boolean,
        visualHint: VisualSafetyResult? = null,
        allowOfflineCache: Boolean = true,
    ): FrameUploadOutcome =
        uploadCapturedFrame(sourceEventId, frame)?.let { FrameUploadOutcome.Uploaded(it) } ?: FrameUploadOutcome.Failed
}

/**
 * Sink for standalone pure-visual SCREENSHOT_CAPTURED events routed to Backend VLM moderation.
 */
interface IVisualScreeningSink {
    suspend fun emitVisualScreenshot(
        packageName: String,
        eventId: String,
        uploaded: UploadedScreenshot,
        detectedAtMs: Long,
        visualHint: VisualSafetyResult?,
    )
}

data class VideoSamplerConfig(
    /** Short settle period after a scroll/window change before sampling. */
    val settleDelayMs: Long = 300L,
    /** Minimum interval between on-device OCR + LiteRT visual scans (1s). */
    val minSampleIntervalMs: Long = 1_000L,
    /** Option 2: allow periodic compressed visual frames to backend VLM (auto-deleted if SAFE). */
    val enablePeriodicVlmSampling: Boolean = true,
    /** Minimum interval between periodic backend VLM visual checks (1s). */
    val minVlmSampleIntervalMs: Long = 1_000L,
)

/**
 * Hybrid Privacy-First Reel / Short / Video Keyframe Screener (Option 1 + Option 2):
 *
 *  - Active ONLY when the user explicitly started an Authorized Capture Session (MediaProjection)
 *    on non-password, non-private screens in Instagram, Facebook, or YouTube.
 *  - Pass 1 (On-Device OCR): extracts text burned into Reels/Videos -> ContentFilter -> uploads
 *    screenshot + VIDEO_OCR event if suspicious.
 *  - Pass 2 (Option 1 — On-Device LiteRT): classifies pixels locally (~40ms); if suspicious,
 *    uploads encrypted screenshot + client_visual_hint immediately.
 *  - Pass 3 (Option 2 — Periodic Backend VLM): at most once per 30s when watching Reels/Videos,
 *    uploads 1 compressed frame for Backend VLM (local CLIP / Gemini / Ollama) covering all visual
 *    categories (nudity, violence, weapons, drugs, stunts); backend auto-deletes if SAFE.
 */
class VideoKeyframeSampler(
    private val frameSource: IAuthorizedFrameSource,
    private val ocrAnalyzer: IFrameOcrAnalyzer,
    private val contentFilter: ContentFilter,
    private val deduplicator: EventDeduplicator,
    private val rateLimiter: RateLimiter,
    private val sink: SuspiciousContentSink,
    private val scope: CoroutineScope,
    private val visualClassifier: IVisualSafetyClassifier? = null,
    private val visualSink: IVisualScreeningSink? = null,
    private val config: VideoSamplerConfig = VideoSamplerConfig(),
    private val workDispatcher: CoroutineDispatcher = Dispatchers.Default,
    private val clockMs: () -> Long = { System.currentTimeMillis() },
    private val onLog: (String) -> Unit = {},
) {
    private var scheduledJob: Job? = null
    private var lastSampledAtMs: Long = Long.MIN_VALUE / 2
    private var lastVlmSampledAtMs: Long = Long.MIN_VALUE / 2

    fun onVisualContentChanged(packageName: String) {
        if (!frameSource.isCaptureSessionActive()) return
        // Never cancel an already-scheduled or running sample (prevents starvation on playing Reels)
        if (scheduledJob?.isActive == true) return
        val now = clockMs()
        if (now - lastSampledAtMs < config.minSampleIntervalMs) return

        scheduledJob = scope.launch {
            delay(config.settleDelayMs)
            sampleOnce(packageName)
        }
    }

    private suspend fun sampleOnce(packageName: String) {
        if (!frameSource.isCaptureSessionActive()) return
        val now = clockMs()
        if (now - lastSampledAtMs < config.minSampleIntervalMs) return
        lastSampledAtMs = now

        val frame = frameSource.captureSingleFrameForScreening()
        if (frame == null) {
            onLog("Frame capture returned null for $packageName")
            return
        }
        try {
            // Pass 1: On-Device OCR for text burned into Reels/Videos/Memes
            val extractedText = withContext(workDispatcher) {
                ocrAnalyzer.extractText(frame)
            }.trim()
            onLog("Sampled $packageName frame: ocrChars=${extractedText.length}")

            if (extractedText.length >= 3) {
                val filterResult = withContext(workDispatcher) {
                    contentFilter.evaluate(extractedText)
                }
                if (filterResult.shouldReport) {
                    val dedupKey = "$packageName|ocr|${TextNormalizer.normalize(extractedText)}"
                    val detectedAt = clockMs()
                    if (!deduplicator.isDuplicate(dedupKey, detectedAt) && rateLimiter.tryAcquire(detectedAt)) {
                        val eventId = UUID.randomUUID().toString()
                        val outcome = frameSource.uploadOrCacheCapturedFrame(
                            sourceEventId = eventId,
                            frame = frame,
                            packageName = packageName,
                            appName = ContentMonitoringConfig.APP_NAMES[packageName] ?: packageName,
                            detectedAtMs = detectedAt,
                            isTextLinked = true,
                            visualHint = null,
                            allowOfflineCache = true,
                        )
                        val uploaded = (outcome as? FrameUploadOutcome.Uploaded)?.screenshot
                        onLog("OCR flagged $packageName score=${filterResult.score} outcome=$outcome")
                        sink.emit(
                            ContentDetection(
                                packageName = packageName,
                                text = extractedText,
                                source = CandidateSource.VIDEO_OCR,
                                result = filterResult,
                                detectedAtMs = detectedAt,
                                preAssignedEventId = eventId,
                                preUploadedScreenshot = uploaded,
                                screenshotAlreadyHandled = true,
                            ),
                        )
                        return
                    }
                }
            }

            // Pass 2 (Option 1): On-Device LiteRT Visual Safety Classifier
            val visualResult = if (visualClassifier != null) {
                withContext(workDispatcher) { visualClassifier.classify(frame) }
            } else {
                VisualSafetyResult.SAFE
            }

            if (visualResult.isSuspicious && visualSink != null) {
                val detectedAt = clockMs()
                if (rateLimiter.tryAcquire(detectedAt)) {
                    val eventId = UUID.randomUUID().toString()
                    val outcome = frameSource.uploadOrCacheCapturedFrame(
                        sourceEventId = eventId,
                        frame = frame,
                        packageName = packageName,
                        appName = ContentMonitoringConfig.APP_NAMES[packageName] ?: packageName,
                        detectedAtMs = detectedAt,
                        isTextLinked = false,
                        visualHint = visualResult,
                        allowOfflineCache = true,
                    )
                    when (outcome) {
                        is FrameUploadOutcome.Uploaded -> {
                            lastVlmSampledAtMs = detectedAt
                            onLog("LiteRT flagged $packageName label=${visualResult.label} score=${visualResult.riskScore} mediaRef=${outcome.screenshot.mediaRef}")
                            visualSink.emitVisualScreenshot(
                                packageName = packageName,
                                eventId = eventId,
                                uploaded = outcome.screenshot,
                                detectedAtMs = detectedAt,
                                visualHint = visualResult,
                            )
                        }
                        FrameUploadOutcome.CachedOffline -> {
                            lastVlmSampledAtMs = detectedAt
                            onLog("LiteRT flagged $packageName label=${visualResult.label} cached offline")
                        }
                        FrameUploadOutcome.Failed -> Unit
                    }
                }
                return
            }

            // Pass 3 (Option 2): Throttled Periodic Backend VLM Visual Screening (auto-deleted if SAFE)
            if (config.enablePeriodicVlmSampling && visualSink != null) {
                val vlmNow = clockMs()
                if (vlmNow - lastVlmSampledAtMs >= config.minVlmSampleIntervalMs) {
                    lastVlmSampledAtMs = vlmNow
                    val eventId = UUID.randomUUID().toString()
                    val uploaded = frameSource.uploadCapturedFrame(eventId, frame)
                    onLog("Periodic VLM sample $packageName uploaded=${uploaded?.mediaRef}")
                    if (uploaded != null) {
                        visualSink.emitVisualScreenshot(
                            packageName = packageName,
                            eventId = eventId,
                            uploaded = uploaded,
                            detectedAtMs = vlmNow,
                            visualHint = null,
                        )
                    }
                }
            }
        } finally {
            frame.recycle()
        }
    }

    fun shutdown() {
        scheduledJob?.cancel()
        scheduledJob = null
    }
}
