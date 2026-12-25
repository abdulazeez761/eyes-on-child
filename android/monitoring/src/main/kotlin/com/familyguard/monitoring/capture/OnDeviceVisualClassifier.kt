package com.familyguard.monitoring.capture

import android.content.Context
import android.graphics.Bitmap
import android.util.Log
import com.familyguard.monitoring.content.ContentCategory
import org.tensorflow.lite.DataType
import org.tensorflow.lite.Interpreter
import java.nio.ByteBuffer
import java.nio.ByteOrder

data class VisualSafetyResult(
    val category: ContentCategory,
    val riskScore: Int,
    val confidence: Double,
    val isSuspicious: Boolean,
    val label: String,
    val engine: String,
) {
    companion object {
        val SAFE = VisualSafetyResult(
            category = ContentCategory.OTHER,
            riskScore = 0,
            confidence = 0.0,
            isSuspicious = false,
            label = "neutral",
            engine = "none",
        )
    }
}

/**
 * On-device visual frame safety classifier (Option 1).
 * Evaluates a single video/Reel bitmap strictly on-device without uploading benign frames.
 */
interface IVisualSafetyClassifier {
    fun isModelLoaded(): Boolean
    suspend fun classify(frame: CapturedFrame): VisualSafetyResult
}

/**
 * LiteRT (TensorFlow Lite) on-device visual classifier supporting standard 5-class
 * MobileNetV2 NSFW models (`assets/models/nsfw_mobilenet.tflite`, MIT GantMan/nsfw_model format:
 * [drawings, hentai, neutral, porn, sexy], input [1, 224, 224, 3]).
 *
 * Gracefully returns SAFE when no .tflite asset is bundled so Option 2 (Backend VLM screening)
 * can operate seamlessly without crashing or producing fake detections.
 */
class LiteRtVisualSafetyClassifier(
    private val context: Context,
    private val assetModelPath: String = DEFAULT_ASSET_MODEL_PATH,
    private val unsafeThreshold: Float = 0.72f,
) : IVisualSafetyClassifier {

    private var interpreter: Interpreter? = null
    private var loadAttempted = false

    override fun isModelLoaded(): Boolean {
        ensureLoaded()
        return interpreter != null
    }

    private fun ensureLoaded() {
        if (loadAttempted) return
        loadAttempted = true
        runCatching {
            val bytes = context.assets.open(assetModelPath).use { it.readBytes() }
            val modelBuffer = ByteBuffer.allocateDirect(bytes.size)
                .order(ByteOrder.nativeOrder())
            modelBuffer.put(bytes)
            modelBuffer.rewind()
            val options = Interpreter.Options().apply { setNumThreads(2) }
            interpreter = Interpreter(modelBuffer, options)
            Log.i(TAG, "Loaded on-device LiteRT visual safety model ($assetModelPath)")
        }.onFailure {
            Log.i(TAG, "Optional on-device TFLite model not bundled ($assetModelPath); delegating visual checks to backend VLM")
            interpreter = null
        }
    }

    override suspend fun classify(frame: CapturedFrame): VisualSafetyResult {
        val bitmap = frame.bitmap ?: return VisualSafetyResult.SAFE
        ensureLoaded()
        val activeInterpreter = interpreter ?: return VisualSafetyResult.SAFE

        return runCatching {
            val inputTensor = activeInterpreter.getInputTensor(0)
            val inputShape = inputTensor.shape() // [1, H, W, 3]
            val height = inputShape.getOrElse(1) { INPUT_SIZE }
            val width = inputShape.getOrElse(2) { INPUT_SIZE }
            val inputBuffer = prepareInputBuffer(bitmap, width, height, inputTensor.dataType())

            val outputShape = activeInterpreter.getOutputTensor(0).shape()
            val numClasses = outputShape.lastOrNull() ?: 5
            val output = Array(1) { FloatArray(numClasses) }

            activeInterpreter.run(inputBuffer, output)
            interpretScores(output[0])
        }.getOrElse { ex ->
            Log.w(TAG, "LiteRT visual classification failed", ex)
            VisualSafetyResult.SAFE
        }
    }

    private fun prepareInputBuffer(
        source: Bitmap,
        width: Int,
        height: Int,
        dataType: DataType,
    ): ByteBuffer {
        val scaled = if (source.width == width && source.height == height) {
            source
        } else {
            Bitmap.createScaledBitmap(source, width, height, true)
        }
        val pixels = IntArray(width * height)
        scaled.getPixels(pixels, 0, width, 0, 0, width, height)
        if (scaled !== source) {
            scaled.recycle()
        }

        return if (dataType == DataType.UINT8) {
            val buf = ByteBuffer.allocateDirect(width * height * 3).order(ByteOrder.nativeOrder())
            for (px in pixels) {
                buf.put(((px shr 16) and 0xFF).toByte())
                buf.put(((px shr 8) and 0xFF).toByte())
                buf.put((px and 0xFF).toByte())
            }
            buf.rewind()
            buf
        } else {
            val buf = ByteBuffer.allocateDirect(width * height * 3 * 4).order(ByteOrder.nativeOrder())
            for (px in pixels) {
                buf.putFloat(((px shr 16) and 0xFF) / 255.0f)
                buf.putFloat(((px shr 8) and 0xFF) / 255.0f)
                buf.putFloat((px and 0xFF) / 255.0f)
            }
            buf.rewind()
            buf
        }
    }

    private fun interpretScores(scores: FloatArray): VisualSafetyResult {
        if (scores.size < 5) return VisualSafetyResult.SAFE
        // Standard GantMan/nsfw_model class order: [drawings, hentai, neutral, porn, sexy]
        val hentai = scores[1].coerceIn(0f, 1f)
        val porn = scores[3].coerceIn(0f, 1f)
        val sexy = scores[4].coerceIn(0f, 1f)

        val explicitProb = maxOf(porn, hentai)
        val combined = (explicitProb + 0.35f * sexy).coerceIn(0f, 1f)
        val topLabel = when {
            porn >= hentai && porn >= sexy -> "porn"
            hentai >= sexy -> "hentai"
            sexy >= 0.6f -> "sexy"
            else -> "neutral"
        }

        val suspicious = explicitProb >= 0.65f || combined >= unsafeThreshold
        val scoreInt = (combined * 100f).toInt().coerceIn(0, 100)
        return VisualSafetyResult(
            category = if (suspicious) ContentCategory.SEXUAL_CONTENT else ContentCategory.OTHER,
            riskScore = scoreInt,
            confidence = combined.toDouble(),
            isSuspicious = suspicious,
            label = topLabel,
            engine = "tflite_nsfw",
        )
    }

    companion object {
        private const val TAG = "LiteRtVisualSafety"
        private const val INPUT_SIZE = 224
        const val DEFAULT_ASSET_MODEL_PATH = "models/nsfw_mobilenet.tflite"
    }
}
