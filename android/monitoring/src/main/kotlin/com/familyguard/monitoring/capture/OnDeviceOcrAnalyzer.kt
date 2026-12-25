package com.familyguard.monitoring.capture

import android.graphics.Bitmap
import com.google.mlkit.vision.common.InputImage
import com.google.mlkit.vision.text.TextRecognition
import com.google.mlkit.vision.text.latin.TextRecognizerOptions
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlin.coroutines.resume

/**
 * Lightweight frame holder so on-device screening logic stays 100% JVM unit-testable.
 */
data class CapturedFrame(
    val bitmap: Bitmap? = null,
) {
    fun recycle() {
        runCatching { bitmap?.recycle() }
    }
}

/**
 * Extracts text burned into video/Reel/meme frames strictly on-device.
 */
interface IFrameOcrAnalyzer {
    suspend fun extractText(frame: CapturedFrame): String
}

/**
 * Offline on-device OCR powered by Google ML Kit (zero external network calls).
 */
class MlKitFrameOcrAnalyzer : IFrameOcrAnalyzer {
    private val recognizer by lazy {
        TextRecognition.getClient(TextRecognizerOptions.DEFAULT_OPTIONS)
    }

    override suspend fun extractText(frame: CapturedFrame): String {
        val bitmap = frame.bitmap ?: return ""
        val image = InputImage.fromBitmap(bitmap, 0)
        return suspendCancellableCoroutine { cont ->
            recognizer.process(image)
                .addOnSuccessListener { visionText ->
                    if (cont.isActive) cont.resume(visionText.text.trim())
                }
                .addOnFailureListener {
                    if (cont.isActive) cont.resume("")
                }
        }
    }
}
