package com.familyguard.monitoring.capture

import android.content.Context
import android.graphics.Bitmap
import android.graphics.PixelFormat
import android.hardware.display.DisplayManager
import android.hardware.display.VirtualDisplay
import android.media.ImageReader
import android.media.projection.MediaProjection
import android.media.projection.MediaProjectionManager
import android.os.Handler
import android.os.HandlerThread
import android.util.Log
import com.familyguard.domain.model.PendingScreenshot
import com.familyguard.domain.model.ScreenshotUploadException
import com.familyguard.domain.model.UploadedScreenshot
import com.familyguard.domain.repository.IPendingScreenshotRepository
import com.familyguard.domain.repository.IScreenshotUploader
import java.io.IOException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull

/**
 * Abstraction for capturing and uploading a single authorized screenshot when suspicious
 * content is flagged. Returns null cleanly when no authorized session is active.
 */
interface IScreenCaptureTrigger {
    fun isCaptureSessionActive(): Boolean

    suspend fun captureAndUploadForEvent(
        sourceEventId: String,
    ): UploadedScreenshot?

    suspend fun captureAndUploadOrCache(
        sourceEventId: String,
        packageName: String,
        appName: String,
        detectedAtMs: Long,
    ): UploadedScreenshot? = captureAndUploadForEvent(sourceEventId)
}

/**
 * Performs on-demand, single-frame screen capture using an already-authorized MediaProjection.
 *
 * Android 14–16 (API 34–37) compliance & privacy safeguards:
 *  - Activated ONLY after explicit user authorization via the Android system dialog and a visible
 *    mediaProjection foreground service.
 *  - Creates ONE persistent VirtualDisplay with surface = null (zero idle frame rendering, no
 *    continuous recording), and attaches a short-lived ImageReader surface ONLY for the instant a
 *    single frame is captured, then detaches surface = null immediately.
 *  - Enforces a minimum cooldown between captures.
 *  - Deletes temporary files immediately after upload (or expiration).
 */
class ScreenCaptureManager(
    context: Context,
    private val permissionManager: ProjectionPermissionManager,
    private val processor: ScreenshotProcessor,
    private val uploader: IScreenshotUploader,
    private val config: ScreenshotConfig = ScreenshotConfig(),
    private val pendingScreenshotRepository: IPendingScreenshotRepository? = null,
    private val cachedScreenshotTtlMs: Long = IPendingScreenshotRepository.DEFAULT_TTL_MILLIS,
    private val clockMs: () -> Long = { System.currentTimeMillis() },
) : IScreenCaptureTrigger, IAuthorizedFrameSource {

    private val appContext = context.applicationContext
    private val projectionManager =
        appContext.getSystemService(Context.MEDIA_PROJECTION_SERVICE) as MediaProjectionManager
    private val captureMutex = Mutex()

    @Volatile
    private var mediaProjection: MediaProjection? = null

    @Volatile
    private var virtualDisplay: VirtualDisplay? = null

    @Volatile
    private var captureWidth: Int = 720

    @Volatile
    private var captureHeight: Int = 1280

    @Volatile
    private var activeSessionId: String? = null

    @Volatile
    private var lastCaptureAtMs: Long = 0L

    @Volatile
    private var onSystemStoppedCallback: (() -> Unit)? = null

    private var handlerThread: HandlerThread? = null
    private var captureHandler: Handler? = null

    private val projectionCallback = object : MediaProjection.Callback() {
        override fun onStop() {
            Log.w(TAG, "MediaProjection stopped by user or system")
            val cb = onSystemStoppedCallback
            stopSession()
            cb?.invoke()
        }

        override fun onCapturedContentResize(width: Int, height: Int) {
            val vd = virtualDisplay ?: return
            if (width <= 0 || height <= 0) return
            val (scaledW, scaledH) = ScreenshotProcessor.computeScaledDimensions(
                width,
                height,
                config.maxWidthPx,
                config.maxHeightPx,
            )
            if (scaledW != captureWidth || scaledH != captureHeight) {
                captureWidth = scaledW
                captureHeight = scaledH
                val densityDpi = appContext.resources.displayMetrics.densityDpi.coerceAtLeast(160)
                runCatching { vd.resize(scaledW, scaledH, densityDpi) }
                Log.i(TAG, "Resized capture VirtualDisplay to ${scaledW}x$scaledH")
            }
        }
    }

    /**
     * Must be invoked ONLY from ScreenCaptureForegroundService after startForeground()
     * with FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION (Android 14/15/16 requirement).
     */
    fun startSession(
        grant: ProjectionGrant,
        onSystemStopped: (() -> Unit)? = null,
    ): Boolean {
        stopSession()
        return try {
            val thread = HandlerThread("fg_capture_thread").apply { start() }
            val handler = Handler(thread.looper)
            val projection = projectionManager.getMediaProjection(grant.resultCode, grant.data)
            if (projection == null) {
                thread.quitSafely()
                return false
            }
            // Android 14+ requires registering a callback BEFORE creating any VirtualDisplay
            projection.registerCallback(projectionCallback, handler)

            val metrics = appContext.resources.displayMetrics
            val (width, height) = ScreenshotProcessor.computeScaledDimensions(
                metrics.widthPixels.coerceAtLeast(360),
                metrics.heightPixels.coerceAtLeast(640),
                config.maxWidthPx,
                config.maxHeightPx,
            )
            val densityDpi = metrics.densityDpi.coerceAtLeast(160)

            // Create ONE VirtualDisplay with surface = null so we comply with Android 14+
            // single-createVirtualDisplay restrictions while performing ZERO continuous recording.
            val vd = projection.createVirtualDisplay(
                "FamilyGuardOnDemand",
                width,
                height,
                densityDpi,
                DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR,
                null,
                null,
                handler,
            )

            handlerThread = thread
            captureHandler = handler
            captureWidth = width
            captureHeight = height
            virtualDisplay = vd
            mediaProjection = projection
            activeSessionId = grant.sessionId
            onSystemStoppedCallback = onSystemStopped
            permissionManager.markSessionActive(grant.sessionId)
            Log.i(TAG, "Authorized MediaProjection session started (${grant.sessionId}, ${width}x$height)")
            true
        } catch (ex: Exception) {
            Log.e(TAG, "Failed to start MediaProjection session", ex)
            stopSession()
            false
        }
    }

    fun stopSession() {
        onSystemStoppedCallback = null
        val vd = virtualDisplay
        virtualDisplay = null
        val proj = mediaProjection
        mediaProjection = null
        activeSessionId = null
        if (vd != null) {
            runCatching { vd.surface = null }
            runCatching { vd.release() }
        }
        if (proj != null) {
            runCatching { proj.unregisterCallback(projectionCallback) }
            runCatching { proj.stop() }
        }
        handlerThread?.quitSafely()
        handlerThread = null
        captureHandler = null
        processor.purgeAllTemporaryFiles()
        permissionManager.markSessionStopped()
    }

    override fun isCaptureSessionActive(): Boolean =
        mediaProjection != null && virtualDisplay != null && activeSessionId != null

    override suspend fun captureSingleFrameForScreening(): CapturedFrame? {
        val vd = virtualDisplay ?: return null
        val handler = captureHandler ?: return null
        return captureMutex.withLock {
            captureSingleFrame(vd, captureWidth, captureHeight, handler)?.let { CapturedFrame(it) }
        }
    }

    override suspend fun uploadCapturedFrame(
        sourceEventId: String,
        frame: CapturedFrame,
    ): UploadedScreenshot? {
        val outcome = uploadOrCacheCapturedFrame(
            sourceEventId = sourceEventId,
            frame = frame,
            packageName = "",
            appName = "",
            detectedAtMs = clockMs(),
            isTextLinked = false,
            visualHint = null,
            allowOfflineCache = false,
        )
        return (outcome as? FrameUploadOutcome.Uploaded)?.screenshot
    }

    override suspend fun uploadOrCacheCapturedFrame(
        sourceEventId: String,
        frame: CapturedFrame,
        packageName: String,
        appName: String,
        detectedAtMs: Long,
        isTextLinked: Boolean,
        visualHint: VisualSafetyResult?,
        allowOfflineCache: Boolean,
    ): FrameUploadOutcome {
        val bitmap = frame.bitmap ?: return FrameUploadOutcome.Failed
        val sessionId = activeSessionId ?: return FrameUploadOutcome.Failed
        return captureMutex.withLock {
            val processed = withContext(Dispatchers.Default) { processor.processBitmap(bitmap) }
            uploadOrCacheProcessed(
                sourceEventId = sourceEventId,
                sessionId = sessionId,
                processed = processed,
                packageName = packageName,
                appName = appName,
                detectedAtMs = detectedAtMs,
                isTextLinked = isTextLinked,
                visualHint = visualHint,
                allowOfflineCache = allowOfflineCache,
            )
        }
    }

    override suspend fun captureAndUploadForEvent(sourceEventId: String): UploadedScreenshot? =
        captureAndUploadOrCacheInternal(
            sourceEventId = sourceEventId,
            packageName = "",
            appName = "",
            detectedAtMs = clockMs(),
            allowOfflineCache = false,
        ).let { (it as? FrameUploadOutcome.Uploaded)?.screenshot }

    override suspend fun captureAndUploadOrCache(
        sourceEventId: String,
        packageName: String,
        appName: String,
        detectedAtMs: Long,
    ): UploadedScreenshot? =
        captureAndUploadOrCacheInternal(
            sourceEventId = sourceEventId,
            packageName = packageName,
            appName = appName,
            detectedAtMs = detectedAtMs,
            allowOfflineCache = true,
        ).let { (it as? FrameUploadOutcome.Uploaded)?.screenshot }

    private suspend fun captureAndUploadOrCacheInternal(
        sourceEventId: String,
        packageName: String,
        appName: String,
        detectedAtMs: Long,
        allowOfflineCache: Boolean,
    ): FrameUploadOutcome {
        val vd = virtualDisplay ?: return FrameUploadOutcome.Failed
        val sessionId = activeSessionId ?: return FrameUploadOutcome.Failed
        val handler = captureHandler ?: return FrameUploadOutcome.Failed

        return captureMutex.withLock {
            val now = clockMs()
            if (now - lastCaptureAtMs < config.minCaptureIntervalMs) {
                Log.i(TAG, "Skipping screenshot capture due to cooldown")
                return@withLock FrameUploadOutcome.Failed
            }

            val bitmap = captureSingleFrame(vd, captureWidth, captureHeight, handler)
                ?: return@withLock FrameUploadOutcome.Failed
            val processed = try {
                withContext(Dispatchers.Default) { processor.processBitmap(bitmap) }
            } finally {
                bitmap.recycle()
            }

            uploadOrCacheProcessed(
                sourceEventId = sourceEventId,
                sessionId = sessionId,
                processed = processed,
                packageName = packageName,
                appName = appName,
                detectedAtMs = detectedAtMs,
                isTextLinked = true,
                visualHint = null,
                allowOfflineCache = allowOfflineCache,
            )
        }
    }

    private suspend fun uploadOrCacheProcessed(
        sourceEventId: String,
        sessionId: String,
        processed: ProcessedScreenshot,
        packageName: String,
        appName: String,
        detectedAtMs: Long,
        isTextLinked: Boolean,
        visualHint: VisualSafetyResult?,
        allowOfflineCache: Boolean,
    ): FrameUploadOutcome {
        val tempFile = withContext(Dispatchers.IO) {
            processor.writeTemporary(sourceEventId, processed.bytes)
        }
        return try {
            val result = uploader.uploadScreenshot(
                sourceEventId = sourceEventId,
                authorizedSessionId = sessionId,
                imageBytes = processed.bytes,
                contentType = processed.contentType,
                width = processed.width,
                height = processed.height,
                sha256 = processed.sha256,
            )
            val uploaded = result.getOrNull()
            if (uploaded != null) {
                lastCaptureAtMs = clockMs()
                FrameUploadOutcome.Uploaded(uploaded)
            } else {
                val err = result.exceptionOrNull()
                val retryable = (err as? ScreenshotUploadException)?.retryable ?: (err is IOException)
                if (allowOfflineCache && retryable && pendingScreenshotRepository != null && packageName.isNotBlank()) {
                    val cached = pendingScreenshotRepository.enqueue(
                        screenshot = PendingScreenshot(
                            sourceEventId = sourceEventId,
                            authorizedSessionId = sessionId,
                            contentType = processed.contentType,
                            width = processed.width,
                            height = processed.height,
                            sha256 = processed.sha256,
                            packageName = packageName,
                            appName = appName,
                            detectedAtMs = detectedAtMs,
                            isTextLinked = isTextLinked,
                            visualHintCategory = visualHint?.category?.name,
                            visualHintScore = visualHint?.riskScore,
                            visualHintLabel = visualHint?.label,
                            visualHintEngine = visualHint?.engine,
                            visualHintSuspicious = visualHint?.isSuspicious == true,
                        ),
                        imageBytes = processed.bytes,
                        ttlMillis = cachedScreenshotTtlMs,
                    )
                    if (cached) {
                        lastCaptureAtMs = clockMs()
                        Log.i(TAG, "Backend offline; cached screenshot locally for event=$sourceEventId")
                        FrameUploadOutcome.CachedOffline
                    } else {
                        FrameUploadOutcome.Failed
                    }
                } else {
                    FrameUploadOutcome.Failed
                }
            }
        } finally {
            // Always remove temporary screenshot after upload or durable cache write
            withContext(Dispatchers.IO) { processor.deleteTemporary(tempFile) }
        }
    }

    private suspend fun captureSingleFrame(
        vd: VirtualDisplay,
        width: Int,
        height: Int,
        handler: Handler,
    ): Bitmap? {
        val deferred = CompletableDeferred<Bitmap?>()
        var imageReader: ImageReader? = null

        return try {
            imageReader = ImageReader.newInstance(width, height, PixelFormat.RGBA_8888, 2)
            imageReader.setOnImageAvailableListener({ reader ->
                if (deferred.isCompleted) return@setOnImageAvailableListener
                val image = runCatching { reader.acquireLatestImage() }.getOrNull() ?: return@setOnImageAvailableListener
                try {
                    val plane = image.planes[0]
                    val buffer = plane.buffer
                    val pixelStride = plane.pixelStride
                    val rowStride = plane.rowStride
                    val rowPadding = rowStride - pixelStride * width
                    val rawBitmap = Bitmap.createBitmap(
                        width + rowPadding / pixelStride,
                        height,
                        Bitmap.Config.ARGB_8888,
                    )
                    rawBitmap.copyPixelsFromBuffer(buffer)
                    val cropped = if (rowPadding > 0) {
                        Bitmap.createBitmap(rawBitmap, 0, 0, width, height).also { rawBitmap.recycle() }
                    } else {
                        rawBitmap
                    }
                    deferred.complete(cropped)
                } catch (e: Exception) {
                    Log.w(TAG, "Frame decode failed", e)
                    deferred.complete(null)
                } finally {
                    image.close()
                }
            }, handler)

            // Attach ImageReader surface ONLY long enough to capture 1 single frame
            vd.surface = imageReader.surface

            val result = withTimeoutOrNull(FRAME_TIMEOUT_MS) { deferred.await() }
            if (result == null) {
                Log.w(TAG, "Single-frame capture timed out after ${FRAME_TIMEOUT_MS}ms (protected or static surface)")
            }
            result
        } catch (ex: Exception) {
            Log.e(TAG, "Single-frame MediaProjection capture unavailable", ex)
            null
        } finally {
            runCatching { vd.surface = null }
            runCatching { imageReader?.setOnImageAvailableListener(null, null) }
            runCatching { imageReader?.close() }
        }
    }

    companion object {
        private const val TAG = "ScreenCaptureManager"
        private const val FRAME_TIMEOUT_MS = 2_500L
    }
}
