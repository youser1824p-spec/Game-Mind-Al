package ai.gamemind.bridge

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Rect
import com.paddle.ocr.EngineConfig
import com.paddle.ocr.PaddleOCR
import com.paddle.ocr.PaddleOCRConfig
import com.paddle.ocr.model.OCRRunResult
import com.paddle.ocr.util.OpenCVUtils
import ai.gamemind.ocr.ArabicOcrModelInstaller
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.math.ceil
import kotlin.math.floor

/**
 * PaddleOCR Android SDK backend using verified app-private model files.
 * Model loading is lazy: registration does not allocate native sessions.
 */
class PaddleArabicOcrBackend(
    context: Context,
    private val models: ArabicOcrModelInstaller.InstalledModels
) : GameMindOcrBackend {
    override val name: String = "paddle-arabic-ppocrv5"
    override val script: String = "arabic"

    private val appContext = context.applicationContext
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val mutex = Mutex()
    private val closed = AtomicBoolean(false)
    private val maxImagePixels = 16_000_000L
    // OCR is serialized by mutex; keep no extra full-resolution bitmap queued.
    private val maxPendingRecognitions = 1
    private val pendingRecognitions = java.util.concurrent.atomic.AtomicInteger(0)
    private var engine: PaddleOCR? = null

    init {
        ArabicOcrModelInstaller.retain(models)
    }

    override fun recognize(
        bitmap: Bitmap,
        onSuccess: (GameMindOcrResult) -> Unit,
        onFailure: (Exception) -> Unit
    ) {
        if (closed.get()) {
            if (!bitmap.isRecycled) bitmap.recycle()
            onFailure(IllegalStateException("Arabic OCR backend is closed"))
            return
        }
        if (bitmap.isRecycled || bitmap.width <= 0 || bitmap.height <= 0 ||
            bitmap.width.toLong() * bitmap.height.toLong() > maxImagePixels
        ) {
            if (!bitmap.isRecycled) bitmap.recycle()
            onFailure(IllegalArgumentException("صورة OCR فارغة أو تتجاوز حد البكسلات"))
            return
        }
        val pending = pendingRecognitions.incrementAndGet()
        if (pending > maxPendingRecognitions) {
            pendingRecognitions.decrementAndGet()
            if (!bitmap.isRecycled) bitmap.recycle()
            onFailure(IllegalStateException("طابور OCR مشغول؛ أعد المحاولة بعد قليل"))
            return
        }
        val callbackDelivered = AtomicBoolean(false)
        fun deliverFailure(error: Exception) {
            if (callbackDelivered.compareAndSet(false, true)) onFailure(error)
        }
        val job = try {
            scope.launch {
                try {
                    val result = mutex.withLock {
                        check(!closed.get()) { "Arabic OCR backend is closed" }
                        val ocr = engine ?: run {
                            check(OpenCVUtils.init(appContext)) { "تعذر تهيئة OpenCV لمحرك OCR العربي" }
                            PaddleOCR.create(
                                appContext,
                                PaddleOCRConfig(recBatchSize = 1),
                                EngineConfig(numThreads = 2),
                                models.detector.absolutePath,
                                models.recognizer.absolutePath,
                                models.configuration.absolutePath
                            ).also { engine = it }
                        }
                        ocr.recognize(bitmap)
                    }
                    val gameMindResult = toGameMindResult(result, bitmap.width, bitmap.height)
                    if (callbackDelivered.compareAndSet(false, true)) {
                        onSuccess(gameMindResult)
                    }
                } catch (cancelled: CancellationException) {
                    deliverFailure(IllegalStateException("تم إلغاء تحليل OCR", cancelled))
                    throw cancelled
                } catch (error: Exception) {
                    deliverFailure(error)
                } finally {
                    if (!bitmap.isRecycled) bitmap.recycle()
                }
            }
        } catch (error: Exception) {
            pendingRecognitions.decrementAndGet()
            if (!bitmap.isRecycled) bitmap.recycle()
            deliverFailure(error)
            return
        }
        // Also handle cancellation before the queued coroutine starts.
        job.invokeOnCompletion { cause ->
            if (cause is CancellationException) {
                deliverFailure(IllegalStateException("تم إلغاء تحليل OCR", cause))
            }
            pendingRecognitions.decrementAndGet()
            if (!bitmap.isRecycled) bitmap.recycle()
        }
    }

    private fun toGameMindResult(
        result: OCRRunResult,
        width: Int,
        height: Int
    ): GameMindOcrResult {
        val lines = result.results.mapNotNull { item ->
            val points = item.box.points
            if (points.size != 4) return@mapNotNull null
            val left = floor(points.minOf { it.x }.toDouble()).toInt()
            val top = floor(points.minOf { it.y }.toDouble()).toInt()
            val right = ceil(points.maxOf { it.x }.toDouble()).toInt()
            val bottom = ceil(points.maxOf { it.y }.toDouble()).toInt()
            if (left < 0 || top < 0 || right > width || bottom > height ||
                right <= left || bottom <= top
            ) return@mapNotNull null
            GameMindOcrLine(
                text = item.text,
                box = Rect(left, top, right, bottom),
                normalizedBox = GameMindOcrBox(
                    left = left.toFloat() / width.toFloat(),
                    top = top.toFloat() / height.toFloat(),
                    right = right.toFloat() / width.toFloat(),
                    bottom = bottom.toFloat() / height.toFloat()
                )
            )
        }
        return GameMindOcrResult(
            text = lines.joinToString("\n") { it.text },
            script = script,
            lines = lines,
            textOrder = "paddle-arabic-ctc-visual"
        )
    }

    override fun close() {
        if (!closed.compareAndSet(false, true)) return
        scope.launch {
            var engineReleased = false
            try {
                mutex.withLock {
                    engine?.release()
                    engine = null
                    engineReleased = true
                }
            } finally {
                // If native release fails, keep the lease rather than risk
                // deleting model files that an engine may still be using.
                if (engineReleased) ArabicOcrModelInstaller.release(models)
                scope.cancel()
            }
        }
    }
}
