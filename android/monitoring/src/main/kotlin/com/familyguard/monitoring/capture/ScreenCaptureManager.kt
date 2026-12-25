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
import com.familyguard.domain.model.UploadedScreenshot
import com.familyguard.domain.repository.IScreenshotUploader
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
        val bitmap = frame.bitmap ?: return null
        val sessionId = activeSessionId ?: return null
        return captureMutex.withLock {
            val processed = withContext(Dispatchers.Default) { processor.processBitmap(bitmap) }
            val tempFile = withContext(Dispatchers.IO) {
                processor.writeTemporary(sourceEventId, processed.bytes)
            }
            try {
                val uploaded = uploader.uploadScreenshot(
                    sourceEventId = sourceEventId,
                    authorizedSessionId = sessionId,
                    imageBytes = processed.bytes,
                    contentType = processed.contentType,
                    width = processed.width,
                    height = processed.height,
                    sha256 = processed.sha256,
                ).getOrNull()
                if (uploaded != null) {
                    lastCaptureAtMs = clockMs()
                }
                uploaded
            } finally {
                withContext(Dispatchers.IO) { processor.deleteTemporary(tempFile) }
            }
        }
    }

    override suspend fun captureAndUploadForEvent(sourceEventId: String): UploadedScreenshot? {
        val vd = virtualDisplay ?: return null
        val sessionId = activeSessionId ?: return null
        val handler = captureHandler ?: return null

        return captureMutex.withLock {
            val now = clockMs()
            if (now - lastCaptureAtMs < config.minCaptureIntervalMs) {
                Log.i(TAG, "Skipping screenshot capture due to cooldown")
                return@withLock null
            }

            val bitmap = captureSingleFrame(vd, captureWidth, captureHeight, handler) ?: return@withLock null
            val processed = try {
                withContext(Dispatchers.Default) { processor.processBitmap(bitmap) }
            } finally {
                bitmap.recycle()
            }

            val tempFile = withContext(Dispatchers.IO) {
                processor.writeTemporary(sourceEventId, processed.bytes)
            }
            return@withLock try {
                val uploaded = uploader.uploadScreenshot(
                    sourceEventId = sourceEventId,
                    authorizedSessionId = sessionId,
                    imageBytes = processed.bytes,
                    contentType = processed.contentType,
                    width = processed.width,
                    height = processed.height,
                    sha256 = processed.sha256,
                ).getOrNull()
                if (uploaded != null) {
                    lastCaptureAtMs = clockMs()
                }
                uploaded
            } finally {
                // Always remove temporary screenshot after upload attempt
                withContext(Dispatchers.IO) { processor.deleteTemporary(tempFile) }
            }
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
