package com.familyguard.monitoring.capture

import android.graphics.Bitmap
import android.os.Build
import com.familyguard.monitoring.content.TextHashing
import java.io.ByteArrayOutputStream
import java.io.File
import java.security.MessageDigest

data class ScreenshotConfig(
    val maxWidthPx: Int = 720,
    val maxHeightPx: Int = 1280,
    val maxSizeBytes: Int = 250 * 1024, // 250 KB cap for low bandwidth & cost
    val initialQuality: Int = 75,
    val minQuality: Int = 30,
    val minCaptureIntervalMs: Long = 15_000L, // Never capture continuously
    val tempFileExpiryMs: Long = 15L * 60L * 1000L, // Delete stale temp files after 15m
)

data class ProcessedScreenshot(
    val bytes: ByteArray,
    val contentType: String,
    val width: Int,
    val height: Int,
    val sha256: String,
) {
    override fun equals(other: Any?): Boolean {
        if (this === other) return true
        if (other !is ProcessedScreenshot) return false
        return sha256 == other.sha256 && width == other.width && height == other.height
    }

    override fun hashCode(): Int = sha256.hashCode()
}

/**
 * Downscales, compresses, hashes, and safely manages ephemeral screenshot files.
 * Temporary files are stored only in app-private cache and deleted immediately after upload or expiry.
 */
class ScreenshotProcessor(
    private val cacheDir: File,
    private val config: ScreenshotConfig = ScreenshotConfig(),
    private val clockMs: () -> Long = { System.currentTimeMillis() },
) {
    private val tempDir: File
        get() = File(cacheDir, "fg_authorized_captures").apply { mkdirs() }

    fun processBitmap(source: Bitmap): ProcessedScreenshot {
        val scaled = scaleIfNeeded(source)
        val format = selectCompressFormat()
        val contentType = if (format == Bitmap.CompressFormat.JPEG) "image/jpeg" else "image/webp"

        var quality = config.initialQuality
        var bytes = compress(scaled, format, quality)
        while (bytes.size > config.maxSizeBytes && quality > config.minQuality) {
            quality = (quality - 15).coerceAtLeast(config.minQuality)
            bytes = compress(scaled, format, quality)
        }

        val width = scaled.width
        val height = scaled.height
        if (scaled !== source) {
            scaled.recycle()
        }

        return ProcessedScreenshot(
            bytes = bytes,
            contentType = contentType,
            width = width,
            height = height,
            sha256 = sha256Hex(bytes),
        )
    }

    fun writeTemporary(eventId: String, bytes: ByteArray): File {
        purgeExpiredTemporaryFiles()
        val file = File(tempDir, "cap_${eventId.replace(Regex("[^a-zA-Z0-9_-]"), "")}.bin")
        file.writeBytes(bytes)
        return file
    }

    fun deleteTemporary(file: File?) {
        if (file != null && file.exists()) {
            runCatching { file.delete() }
        }
    }

    fun purgeExpiredTemporaryFiles() {
        val dir = tempDir
        val cutoff = clockMs() - config.tempFileExpiryMs
        dir.listFiles()?.forEach { file ->
            if (file.lastModified() <= cutoff) {
                runCatching { file.delete() }
            }
        }
    }

    fun purgeAllTemporaryFiles() {
        tempDir.listFiles()?.forEach { runCatching { it.delete() } }
    }

    private fun scaleIfNeeded(bitmap: Bitmap): Bitmap {
        val (targetW, targetH) = computeScaledDimensions(
            bitmap.width,
            bitmap.height,
            config.maxWidthPx,
            config.maxHeightPx,
        )
        if (targetW == bitmap.width && targetH == bitmap.height) return bitmap
        return Bitmap.createScaledBitmap(bitmap, targetW, targetH, true)
    }

    private fun compress(bitmap: Bitmap, format: Bitmap.CompressFormat, quality: Int): ByteArray {
        val out = ByteArrayOutputStream()
        bitmap.compress(format, quality, out)
        return out.toByteArray()
    }

    @Suppress("DEPRECATION")
    private fun selectCompressFormat(): Bitmap.CompressFormat =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            Bitmap.CompressFormat.WEBP_LOSSY
        } else {
            Bitmap.CompressFormat.JPEG
        }

    companion object {
        fun computeScaledDimensions(
            srcWidth: Int,
            srcHeight: Int,
            maxWidth: Int,
            maxHeight: Int,
        ): Pair<Int, Int> {
            if (srcWidth <= 0 || srcHeight <= 0) return 1 to 1
            if (srcWidth <= maxWidth && srcHeight <= maxHeight) return srcWidth to srcHeight
            val ratio = minOf(maxWidth.toDouble() / srcWidth, maxHeight.toDouble() / srcHeight)
            return maxOf(1, (srcWidth * ratio).toInt()) to maxOf(1, (srcHeight * ratio).toInt())
        }

        fun sha256Hex(bytes: ByteArray): String {
            val digest = MessageDigest.getInstance("SHA-256").digest(bytes)
            return digest.joinToString("") { "%02x".format(it) }
        }
    }
}
