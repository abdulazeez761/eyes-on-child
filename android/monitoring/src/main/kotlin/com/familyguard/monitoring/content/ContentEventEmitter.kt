package com.familyguard.monitoring.content

import com.familyguard.domain.model.EventEnvelope
import com.familyguard.domain.model.EventMetadata
import com.familyguard.domain.model.EventType
import com.familyguard.domain.model.RiskAssessment
import com.familyguard.domain.model.RiskLevel
import com.familyguard.domain.model.SourceApp
import com.familyguard.domain.model.UploadedScreenshot
import com.familyguard.domain.repository.IEventRepository
import com.familyguard.domain.repository.ITokenStore
import com.familyguard.monitoring.capture.IScreenCaptureTrigger
import com.familyguard.monitoring.capture.IVisualScreeningSink
import com.familyguard.monitoring.capture.VisualSafetyResult
import kotlinx.serialization.json.add
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray
import kotlinx.serialization.json.putJsonObject
import java.time.Instant
import java.time.ZoneId
import java.util.UUID

/**
 * Converts a suspicious detection into a TEXT_DETECTED event and stores it in the offline queue.
 *
 * When an explicitly user-authorized MediaProjection session is active, captures and uploads a
 * single compressed screenshot FIRST, links its media_ref onto TEXT_DETECTED (for Phase 4 AI/VLM
 * moderation), and records a SCREENSHOT_CAPTURED audit event. If capture is inactive or denied,
 * seamlessly falls back to text-only moderation.
 */
class ContentEventEmitter(
    private val eventRepository: IEventRepository,
    private val tokenStore: ITokenStore,
    private val config: ContentMonitoringConfig,
    private val appVersion: String,
    private val androidVersion: Int,
    private val onQueued: () -> Unit,
    private val screenCaptureTrigger: IScreenCaptureTrigger? = null,
) : SuspiciousContentSink, IVisualScreeningSink {

    override suspend fun emit(detection: ContentDetection) {
        val creds = tokenStore.getCredentials() ?: return
        val textEventId = detection.preAssignedEventId ?: UUID.randomUUID().toString()
        val timestampIso = Instant.ofEpochMilli(detection.detectedAtMs).toString()
        val timezoneId = ZoneId.systemDefault().id
        val excerpt = detection.text.trim().take(config.maxExcerptLength)

        val captureTrigger = screenCaptureTrigger
        val uploadedScreenshot = detection.preUploadedScreenshot ?: if (!detection.screenshotAlreadyHandled && captureTrigger?.isCaptureSessionActive() == true) {
            runCatching {
                captureTrigger.captureAndUploadOrCache(
                    sourceEventId = textEventId,
                    packageName = detection.packageName,
                    appName = config.appNameFor(detection.packageName),
                    detectedAtMs = detection.detectedAtMs,
                )
            }.getOrNull()
        } else {
            null
        }

        val textEnvelope = EventEnvelope(
            eventId = textEventId,
            deviceId = creds.deviceId,
            childProfileId = creds.childProfileId,
            eventType = EventType.TEXT_DETECTED,
            timestamp = timestampIso,
            sourceApp = SourceApp(detection.packageName, config.appNameFor(detection.packageName)),
            payload = buildJsonObject {
                put("text_excerpt", excerpt)
                put("text_hash", TextHashing.sha256Hex(TextNormalizer.normalize(detection.text)))
                put("char_count", detection.text.length)
                putJsonArray("matched_rules") { detection.result.matchedRules.take(50).forEach { add(it) } }
                put(
                    "capture_source",
                    if (detection.source == CandidateSource.VIDEO_OCR) "VIDEO_OCR" else "ACCESSIBILITY",
                )
                put(
                    "window_context",
                    when (detection.source) {
                        CandidateSource.TYPED_TEXT -> "typed_text"
                        CandidateSource.VIDEO_OCR -> "video_ocr_frame"
                        CandidateSource.VISIBLE_CONTENT -> "visible_content"
                    },
                )
                uploadedScreenshot?.let { put("screenshot_media_ref", it.mediaRef) }
            },
            risk = RiskAssessment(
                score = detection.result.score,
                level = detection.result.level,
                categories = detection.result.categories.map { it.name },
            ),
            metadata = EventMetadata(
                appVersion = appVersion,
                androidVersion = androidVersion,
                timezone = timezoneId,
            ),
        )

        var anyQueued = eventRepository.enqueue(textEnvelope, config.sensitiveEventTtlMs)

        if (uploadedScreenshot != null) {
            val screenshotEnvelope = EventEnvelope(
                eventId = UUID.randomUUID().toString(),
                deviceId = creds.deviceId,
                childProfileId = creds.childProfileId,
                eventType = EventType.SCREENSHOT_CAPTURED,
                timestamp = timestampIso,
                sourceApp = SourceApp(detection.packageName, config.appNameFor(detection.packageName)),
                payload = buildJsonObject {
                    put("media_ref", uploadedScreenshot.mediaRef)
                    put("content_type", uploadedScreenshot.contentType)
                    put("size_bytes", uploadedScreenshot.sizeBytes)
                    put("width", uploadedScreenshot.width)
                    put("height", uploadedScreenshot.height)
                    put("sha256", uploadedScreenshot.sha256)
                    put("authorized_session_id", uploadedScreenshot.authorizedSessionId)
                    put("source_event_id", textEventId)
                    put("expires_at", uploadedScreenshot.expiresAtIso)
                },
                metadata = EventMetadata(
                appVersion = appVersion,
                androidVersion = androidVersion,
                timezone = timezoneId,
            ),
            )
            if (eventRepository.enqueue(screenshotEnvelope, config.sensitiveEventTtlMs)) {
                anyQueued = true
            }
        }

        if (anyQueued) {
            onQueued()
        }
    }

    override suspend fun emitVisualScreenshot(
        packageName: String,
        eventId: String,
        uploaded: UploadedScreenshot,
        detectedAtMs: Long,
        visualHint: VisualSafetyResult?,
    ) {
        val creds = tokenStore.getCredentials() ?: return
        val timestampIso = Instant.ofEpochMilli(detectedAtMs).toString()
        val timezoneId = ZoneId.systemDefault().id

        val envelope = EventEnvelope(
            eventId = eventId,
            deviceId = creds.deviceId,
            childProfileId = creds.childProfileId,
            eventType = EventType.SCREENSHOT_CAPTURED,
            timestamp = timestampIso,
            sourceApp = SourceApp(packageName, config.appNameFor(packageName)),
            payload = buildJsonObject {
                put("media_ref", uploaded.mediaRef)
                put("content_type", uploaded.contentType)
                put("size_bytes", uploaded.sizeBytes)
                put("width", uploaded.width)
                put("height", uploaded.height)
                put("sha256", uploaded.sha256)
                put("authorized_session_id", uploaded.authorizedSessionId)
                put("visual_screening_requested", true)
                visualHint?.let { hint ->
                    putJsonObject("client_visual_hint") {
                        put("category", hint.category.name)
                        put("score", hint.riskScore)
                        put("label", hint.label)
                        put("engine", hint.engine)
                    }
                }
                put("expires_at", uploaded.expiresAtIso)
            },
            risk = visualHint?.takeIf { it.isSuspicious }?.let { hint ->
                RiskAssessment(
                    score = hint.riskScore,
                    level = if (hint.riskScore >= 85) RiskLevel.CRITICAL else RiskLevel.HIGH,
                    categories = listOf(hint.category.name),
                )
            },
            metadata = EventMetadata(
                appVersion = appVersion,
                androidVersion = androidVersion,
                timezone = timezoneId,
            ),
        )

        if (eventRepository.enqueue(envelope, config.sensitiveEventTtlMs)) {
            onQueued()
        }
    }
}
