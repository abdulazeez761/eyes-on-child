package com.familyguard.monitoring.content

import com.familyguard.domain.model.UploadedScreenshot
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

enum class ContentEventKind {
    WINDOW_STATE_CHANGED,
    WINDOW_CONTENT_CHANGED,
    VIEW_TEXT_CHANGED,
    VIEW_SCROLLED,
}

enum class CandidateSource {
    VISIBLE_CONTENT,
    TYPED_TEXT,
    VIDEO_OCR,
}

data class ContentDetection(
    val packageName: String,
    val text: String,
    val source: CandidateSource,
    val result: FilterResult,
    val detectedAtMs: Long,
    val preAssignedEventId: String? = null,
    val preUploadedScreenshot: UploadedScreenshot? = null,
    val screenshotAlreadyHandled: Boolean = false,
)

interface SuspiciousContentSink {
    suspend fun emit(detection: ContentDetection)
}

data class ProcessorStats(
    var eventsReceived: Int = 0,
    var extractions: Int = 0,
    var skippedPasswordSurfaces: Int = 0,
    var skippedPrivateSurfaces: Int = 0,
    var unchangedWindows: Int = 0,
    var duplicatesSuppressed: Int = 0,
    var rateLimited: Int = 0,
    var emitted: Int = 0,
    var lastStatus: String = "Idle",
)

/**
 * Turns noisy accessibility events into a small number of suspicious-content detections.
 *
 * Uses throttle + trailing scheduling (NOT cancelling debounce) so blinking cursors,
 * search autocomplete spinners, or playing Reels/YouTube videos NEVER starve extraction.
 */
class AccessibilityEventProcessor(
    private val config: ContentMonitoringConfig,
    private val textExtractor: TextExtractor,
    private val contentFilter: ContentFilter,
    private val deduplicator: EventDeduplicator,
    private val rateLimiter: RateLimiter,
    private val sink: SuspiciousContentSink,
    private val scope: CoroutineScope,
    private val workDispatcher: CoroutineDispatcher = Dispatchers.Default,
    private val clockMs: () -> Long = { System.currentTimeMillis() },
    private val onStatsUpdated: (ProcessorStats) -> Unit = {},
    private val onSafeVisualWindowActive: (packageName: String) -> Unit = {},
) {
    val stats = ProcessorStats()

    private val pendingJobs = HashMap<String, Job>()
    private val latestRootProviders = HashMap<String, () -> NodeView?>()
    private val pendingTypedText = HashMap<String, String>()
    private val lastExtractionAt = HashMap<String, Long>()
    private val lastWindowFingerprint = HashMap<String, String>()
    private val dirtyAfterRun = HashSet<String>()

    fun onEvent(
        packageName: String,
        kind: ContentEventKind,
        typedText: List<String>,
        isPassword: Boolean,
        rootProvider: () -> NodeView?,
    ) {
        if (packageName !in config.targetPackages) return
        stats.eventsReceived++
        latestRootProviders[packageName] = rootProvider

        if (kind == ContentEventKind.VIEW_TEXT_CHANGED) {
            if (isPassword) return
            typedText.lastOrNull { it.isNotBlank() }?.let {
                pendingTypedText[packageName] = it.take(config.maxTextLength)
            }
        }

        // If a job is already scheduled or running, do NOT cancel it (prevents starvation
        // from blinking cursors / playing video ticks). Mark dirty so one trailing pass runs.
        val existing = pendingJobs[packageName]
        if (existing != null && existing.isActive) {
            dirtyAfterRun.add(packageName)
            onStatsUpdated(stats.copy())
            return
        }

        scheduleNext(packageName)
        onStatsUpdated(stats.copy())
    }

    private fun scheduleNext(packageName: String) {
        val now = clockMs()
        val earliestAllowed = (lastExtractionAt[packageName] ?: Long.MIN_VALUE / 2) + config.minExtractionIntervalMs
        val delayMs = maxOf(config.debounceMs, earliestAllowed - now)
        pendingJobs[packageName] = scope.launch {
            delay(delayMs)
            runExtraction(packageName)
        }
    }

    private suspend fun runExtraction(packageName: String) {
        dirtyAfterRun.remove(packageName)
        lastExtractionAt[packageName] = clockMs()
        stats.extractions++

        val appLabel = config.appNameFor(packageName)
        val typed = pendingTypedText.remove(packageName)
        val root = runCatching { latestRootProviders[packageName]?.invoke() }.getOrNull()
        val extraction = if (root != null && root.packageName?.toString() == packageName) {
            textExtractor.extract(root)
        } else {
            ExtractionResult.EMPTY
        }

        when (extraction.skipReason) {
            SkipReason.PASSWORD_FIELD_PRESENT -> {
                stats.skippedPasswordSurfaces++
                stats.lastStatus = "$appLabel: skipped (password)"
                finishRun(packageName)
                return
            }
            SkipReason.PRIVATE_SURFACE -> {
                stats.skippedPrivateSurfaces++
                stats.lastStatus = "$appLabel: skipped (private chat)"
                finishRun(packageName)
                return
            }
            null -> Unit
        }

        // Only trigger optional Reel/Video OCR keyframe sampling on non-password, non-private screens
        onSafeVisualWindowActive(packageName)

        val fingerprint = TextHashing.sha256Hex(extraction.texts.joinToString("\n"))
        val windowChanged = lastWindowFingerprint[packageName] != fingerprint
        lastWindowFingerprint[packageName] = fingerprint
        if (!windowChanged) stats.unchangedWindows++

        val candidates = buildList {
            typed?.let { add(it to CandidateSource.TYPED_TEXT) }
            if (windowChanged) extraction.texts.forEach { add(it to CandidateSource.VISIBLE_CONTENT) }
        }
        if (candidates.isEmpty()) {
            stats.lastStatus = "$appLabel: scanned (${extraction.texts.size} visible, no new text)"
            finishRun(packageName)
            return
        }

        val detectedAt = clockMs()
        val detections = withContext(workDispatcher) {
            candidates.mapNotNull { (text, source) ->
                val result = contentFilter.evaluate(text)
                if (result.shouldReport) ContentDetection(packageName, text, source, result, detectedAt) else null
            }
        }

        var emittedThisWindow = 0
        for (detection in detections.sortedByDescending { it.result.score }) {
            if (emittedThisWindow >= config.maxDetectionsPerWindow) break
            val dedupKey = "$packageName|${TextNormalizer.normalize(detection.text)}"
            if (deduplicator.isDuplicate(dedupKey, clockMs())) {
                stats.duplicatesSuppressed++
                continue
            }
            if (!rateLimiter.tryAcquire(clockMs())) {
                stats.rateLimited++
                break
            }
            sink.emit(detection)
            emittedThisWindow++
            stats.emitted++
        }

        stats.lastStatus = if (emittedThisWindow > 0) {
            "$appLabel: flagged $emittedThisWindow item(s)"
        } else {
            "$appLabel: scanned ${candidates.size} text(s), benign"
        }
        finishRun(packageName)
    }

    private fun finishRun(packageName: String) {
        pendingJobs.remove(packageName)
        onStatsUpdated(stats.copy())
        if (dirtyAfterRun.remove(packageName) || pendingTypedText.containsKey(packageName)) {
            scheduleNext(packageName)
        }
    }

    fun shutdown() {
        pendingJobs.values.forEach { it.cancel() }
        pendingJobs.clear()
        latestRootProviders.clear()
        pendingTypedText.clear()
        lastWindowFingerprint.clear()
        dirtyAfterRun.clear()
    }
}
