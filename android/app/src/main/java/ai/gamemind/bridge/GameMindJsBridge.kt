package ai.gamemind.bridge

import android.graphics.BitmapFactory
import android.os.Build
import android.os.Process
import android.os.SystemClock
import android.util.Base64
import android.webkit.JavascriptInterface
import android.webkit.WebView
import com.arm.aichat.InferenceEngine
import ai.gamemind.ocr.ArabicOcrModelInstaller
import ai.gamemind.ocr.ArabicOcrModelCompatibility
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.collect
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import org.json.JSONObject
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger

private val GENSHIN_MINIMAP_REQUEST_ID = Regex("^[A-Za-z0-9_-]{1,80}$")

/**
 * Thin WebView bridge for the already-loaded llama.cpp InferenceEngine.
 *
 * Register only after loading the trusted local Game Mind page and after
 * engine.loadModel(...) has completed. Call close() from the owning Activity.
 */
class GameMindJsBridge(
    private val webView: WebView,
    private val engine: InferenceEngine,
    private val frameProvider: () -> String? = { null },
    private val frameTimestampProvider: () -> Long? = { null },
    private val ocrFrameSnapshotProvider: () -> Pair<String, Long>? = { null },
    private val ocrContextGenerationProvider: () -> Long = { -1L },
    private val modelContextGenerationProvider: () -> Long = { -1L },
    private val visionReadyProvider: () -> Boolean = { false },
    private val tapDispatcher: (Float, Float) -> Boolean = { _, _ -> false },
    private val swipeDispatcher: (Float, Float, Float, Float, Long) -> Boolean =
        { _, _, _, _, _ -> false },
    private val multiSwipeDispatcher: (Float, Float, Float, Float, Float, Float, Float, Float, Long) -> Boolean =
        { _, _, _, _, _, _, _, _, _ -> false },
    private val gestureOutcomeProvider: () -> String = { "service_unavailable" },
    private val inputReadyProvider: () -> Boolean = { false },
    private val agentStartGenerationProvider: () -> Long = { -1L },
    private val inputDisarmProvider: () -> Unit = {},
    private val accessibilitySnapshot: () -> String = { JSONObject().put("available", false).toString() },
    private val accessibilityClick: (String) -> String = { JSONObject().put("success", false).toString() },
    private val ocrBackend: GameMindOcrBackend = MlKitLatinOcrBackend(),
    private val inferenceMutex: Mutex = Mutex(),
    private val genshinCalibrationSink: (String) -> Boolean = { false },
    private val genshinCalibrationSource: () -> String? = { null },
    private val genshinCalibrationClearer: () -> Unit = {},
    private val genshinMinimapCandidateProvider: (String, Long, Long) -> String = { _, _, _ ->
        JSONObject().put("available", false).put("reason", "native_minimap_provider_unavailable").toString()
    },
) {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    private val ocrInstallMutex = Mutex()
    private val activeJobs = mutableSetOf<Job>()
    private val activeGenerationJobs = mutableMapOf<String, Job>()
    private val closed = AtomicBoolean(false)
    private val activeMinimapRequests = AtomicInteger(0)
    private val ocrLifecycleLock = Any()
    private val activeOcrCalls = mutableMapOf<GameMindOcrBackend, Int>()
    private val retiredOcrBackends = mutableSetOf<GameMindOcrBackend>()
    private val ocrBackends = linkedMapOf(ocrBackend.name to ocrBackend)
    @Volatile private var activeOcrBackend: GameMindOcrBackend = ocrBackend

    /** Dispatches a normalized tap only when the selected game is the active window. */
    @JavascriptInterface
    fun tap(x: Float, y: Float): Boolean {
        if (closed.get()) return false
        if (!x.isFinite() || !y.isFinite() || x !in 0f..1f || y !in 0f..1f) return false
        // Recheck native Accessibility readiness at the final dispatch boundary.
        if (!isInputReady()) {
            try { inputDisarmProvider() } catch (_: Exception) { /* remain fail-closed */ }
            return false
        }
        // Fail closed while capture is stopped, stale, or being resized.
        if (frameProvider().isNullOrBlank()) return false
        return tapDispatcher(x, y)
    }

    /** Dispatches a bounded normalized swipe only to the active selected game. */
    @JavascriptInterface
    fun swipe(
        startX: Float,
        startY: Float,
        endX: Float,
        endY: Float,
        durationMs: Long
    ): Boolean {
        if (closed.get()) return false
        val values = listOf(startX, startY, endX, endY)
        if (values.any { !it.isFinite() || it !in 0f..1f }) return false
        if (durationMs !in 100L..1000L) return false
        // Recheck native Accessibility readiness at the final dispatch boundary.
        if (!isInputReady()) {
            try { inputDisarmProvider() } catch (_: Exception) { /* remain fail-closed */ }
            return false
        }
        // Fail closed while capture is stopped, stale, or being resized.
        if (frameProvider().isNullOrBlank()) return false
        return swipeDispatcher(startX, startY, endX, endY, durationMs)
    }

    /** Dispatches a bounded two-pointer movement-and-camera gesture. */
    @JavascriptInterface
    fun multiSwipe(
        moveStartX: Float, moveStartY: Float, moveEndX: Float, moveEndY: Float,
        cameraStartX: Float, cameraStartY: Float, cameraEndX: Float, cameraEndY: Float,
        durationMs: Long
    ): Boolean {
        if (closed.get()) return false
        val values = listOf(
            moveStartX, moveStartY, moveEndX, moveEndY,
            cameraStartX, cameraStartY, cameraEndX, cameraEndY
        )
        if (values.any { !it.isFinite() || it !in 0f..1f }) return false
        if (durationMs !in 100L..1000L) return false
        if (!isInputReady()) {
            try { inputDisarmProvider() } catch (_: Exception) { /* remain fail-closed */ }
            return false
        }
        if (frameProvider().isNullOrBlank()) return false
        return multiSwipeDispatcher(
            moveStartX, moveStartY, moveEndX, moveEndY,
            cameraStartX, cameraStartY, cameraEndX, cameraEndY, durationMs
        )
    }

    /** Latest Android accessibility gesture lifecycle outcome. */
    @JavascriptInterface
    fun getGestureOutcome(): String {
        if (closed.get()) return "service_unavailable"
        return try { gestureOutcomeProvider() } catch (_: Exception) { "service_unavailable" }
    }

    /** True only when the explicitly selected game is the active armed accessibility target. */
    @JavascriptInterface
    fun isInputReady(): Boolean {
        if (closed.get()) return false
        return try { inputReadyProvider() } catch (_: Exception) { false }
    }

    /** Rejects delayed JavaScript starts from a cancelled or superseded Activity request. */
    @JavascriptInterface
    fun isAgentStartRequestCurrent(requestGeneration: Long): Boolean {
        if (closed.get() || requestGeneration < 0L) return false
        return try { agentStartGenerationProvider() == requestGeneration } catch (_: Exception) { false }
    }

    /** Revokes the native accessibility package grant, not only the JavaScript gate. */
    @JavascriptInterface
    fun disarmInput() {
        if (closed.get()) return
        try { inputDisarmProvider() } catch (_: Exception) { /* remain fail-closed */ }
    }

    /** Device ABI and process bitness for selecting compatible optional native runtimes. */
    @JavascriptInterface
    fun getDeviceRuntimeInfo(): String {
        if (closed.get()) return JSONObject().put("available", false).toString()
        return JSONObject()
            .put("available", true)
            .put("androidRelease", Build.VERSION.RELEASE ?: "unknown")
            .put("sdkInt", Build.VERSION.SDK_INT)
            .put("supportedAbis", org.json.JSONArray(Build.SUPPORTED_ABIS.toList()))
            .put("supported64BitAbis", org.json.JSONArray(Build.SUPPORTED_64_BIT_ABIS.toList()))
            .put("supported32BitAbis", org.json.JSONArray(Build.SUPPORTED_32_BIT_ABIS.toList()))
            .put("appProcess64Bit", Process.is64Bit())
            .toString()
    }

    /** True only while a loaded text model and its successfully loaded vision projector are both active. */
    @JavascriptInterface
    fun isVisionProjectorReady(): Boolean {
        if (closed.get()) return false
        return try { visionReadyProvider() } catch (_: Exception) { false }
    }

    /**
     * Accepts only a bounded, structurally valid saved minimap calibration.
     * This transports calibration metadata; it does not establish north alignment,
     * player identity, or permission to move.
     */
    @JavascriptInterface
    fun setGenshinMinimapCalibration(json: String): Boolean {
        if (closed.get() || json.length !in 2..16_384) return false
        return try {
            val root = JSONObject(json)
            if (root.optInt("version", -1) != 1 || root.optString("orientation") != "landscape") {
                return false
            }
            val identity = root.optJSONObject("mapIdentity") ?: return false
            if (listOf("mapId", "region", "floor").any { identity.optString(it).isBlank() }) {
                return false
            }
            val zones = root.optJSONObject("zones") ?: return false
            val minimap = zones.optJSONObject("minimap") ?: return false
            val left = minimap.optDouble("left", Double.NaN)
            val top = minimap.optDouble("top", Double.NaN)
            val right = minimap.optDouble("right", Double.NaN)
            val bottom = minimap.optDouble("bottom", Double.NaN)
            if (listOf(left, top, right, bottom).any { !it.isFinite() || it !in 0.0..1.0 }) {
                return false
            }
            if (right <= left || bottom <= top) return false
            val centerExclusionRadius = root.optDouble("centerExclusionRadiusFraction", Double.NaN)
            if (!centerExclusionRadius.isFinite() || centerExclusionRadius !in 0.05..0.24) return false
            val viewport = root.optJSONObject("viewport") ?: return false
            val viewportWidth = viewport.optInt("width", 0)
            val viewportHeight = viewport.optInt("height", 0)
            if (viewportWidth <= viewportHeight || viewportHeight <= 0) return false
            val pixelAspectRatio = ((right - left) * viewportWidth) /
                ((bottom - top) * viewportHeight)
            if (pixelAspectRatio !in 0.80..1.25) return false
            genshinCalibrationSink(json)
        } catch (_: Exception) {
            false
        }
    }

    /** Returns the last calibration accepted by the owning Activity, if any. */
    @JavascriptInterface
    fun getGenshinMinimapCalibration(): String? {
        if (closed.get()) return null
        return try { genshinCalibrationSource() } catch (_: Exception) { null }
    }

    /** Clears native calibration metadata when the user explicitly clears calibration. */
    @JavascriptInterface
    fun clearGenshinMinimapCalibration(): Boolean {
        if (closed.get()) return false
        return try {
            genshinCalibrationClearer()
            true
        } catch (_: Exception) {
            false
        }
    }

    /**
     * Runs native minimap localization away from the WebView UI thread.
     * The callback receives a JSON string; candidates are never movement authorization.
     */
    @JavascriptInterface
    fun requestGenshinMinimapCandidate(
        requestId: String,
        mapIdentityJson: String,
        frameCapturedAtMs: Long,
        captureGeneration: Long,
    ): Boolean {
        if (closed.get() || !GENSHIN_MINIMAP_REQUEST_ID.matches(requestId) ||
            mapIdentityJson.length !in 2..1024 || frameCapturedAtMs <= 0L ||
            captureGeneration < 0L
        ) return false
        val identity = try {
            JSONObject(mapIdentityJson).let { value ->
                listOf("mapId", "region", "floor").all { value.optString(it).isNotBlank() }
            }
        } catch (_: Exception) { false }
        if (!identity || !activeMinimapRequests.compareAndSet(0, 1)) return false

        scope.launch(Dispatchers.Default) {
            try {
                val result = try {
                    genshinMinimapCandidateProvider(
                        mapIdentityJson,
                        frameCapturedAtMs,
                        captureGeneration,
                    )
                } catch (_: Exception) {
                    JSONObject().put("available", false)
                        .put("reason", "native_minimap_analysis_failed").toString()
                }
                if (!closed.get()) {
                    val callback = "window.onGenshinMinimapCandidateResult&&" +
                        "window.onGenshinMinimapCandidateResult(" +
                        JSONObject.quote(requestId) + "," + JSONObject.quote(result) + ");"
                    webView.post {
                        if (!closed.get()) runCatching { webView.evaluateJavascript(callback, null) }
                    }
                }
            } finally {
                activeMinimapRequests.set(0)
            }
        }
        return true
    }

    /** Latest consented screen frame as base64 JPEG; null until a frame is captured. */
    @JavascriptInterface
    fun latestFrameBase64(): String? = if (closed.get()) null else frameProvider()

    /** Monotonic timestamp of the latest fresh captured frame. */
    @JavascriptInterface
    fun latestFrameCapturedAtMs(): Long? = if (closed.get()) null else frameTimestampProvider()

    /** Monotonic clock shared with screen-capture timestamps. */
    @JavascriptInterface
    fun monotonicTimeMs(): Long = if (closed.get()) -1L else SystemClock.elapsedRealtime()

    /** Generation token for the active screen-capture binding; changes invalidate in-flight frame groups. */
    @JavascriptInterface
    fun captureContextGeneration(): Long = if (closed.get()) -1L else try {
        ocrContextGenerationProvider()
    } catch (_: Exception) { -1L }

    /** Bounded semantic accessibility tree for the currently armed game window. */
    @JavascriptInterface
    fun getVisibleAccessibilityElements(): String {
        if (closed.get()) return JSONObject().put("available", false)
            .put("reason", "bridge_closed").toString()
        return try { accessibilitySnapshot() } catch (_: Exception) {
            JSONObject().put("available", false).put("reason", "inspection_failed").toString()
        }
    }

    /** Clicks an exact visible label only when exactly one enabled clickable node matches. */
    @JavascriptInterface
    fun clickUniqueAccessibilityLabel(label: String): String {
        if (closed.get() || label.length > 160) return JSONObject()
            .put("success", false).put("reason", "invalid_request").toString()
        return try { accessibilityClick(label) } catch (_: Exception) {
            JSONObject().put("success", false).put("reason", "click_failed").toString()
        }
    }

    /** Runs the currently configured on-device OCR backend over the latest frame. */
    @JavascriptInterface
    fun recognizeLatestFrame(requestId: String) {
        if (closed.get()) return
        if (!REQUEST_ID.matches(requestId)) {
            rejectOcr(requestId.take(80), "معرف طلب OCR غير صالح")
            return
        }
        val contextGeneration = try { ocrContextGenerationProvider() } catch (_: Exception) { -1L }
        val modelGeneration = try { modelContextGenerationProvider() } catch (_: Exception) { -1L }
        fun isOcrContextCurrent(): Boolean = try {
            !closed.get() &&
                (contextGeneration < 0L || ocrContextGenerationProvider() == contextGeneration) &&
                (modelGeneration < 0L || modelContextGenerationProvider() == modelGeneration)
        } catch (_: Exception) { false }
        val snapshot = ocrFrameSnapshotProvider()
        val encoded = snapshot?.first ?: frameProvider()
        val capturedAtMs = snapshot?.second ?: frameTimestampProvider()
        if (!isOcrContextCurrent() || encoded.isNullOrBlank() || capturedAtMs == null) {
            rejectOcr(requestId, "تغيرت جلسة التقاط الشاشة؛ أعد طلب تحليل إطار جديد")
            return
        }
        val bitmap = decodeOcrBitmap(encoded)
        if (bitmap == null) {
            rejectOcr(requestId, "تعذر قراءة صورة الشاشة")
            return
        }

        val selectedBackend = acquireActiveOcrBackend()
        if (selectedBackend == null) {
            if (!bitmap.isRecycled) bitmap.recycle()
            rejectOcr(requestId, "محرك OCR غير متاح حالياً") { isOcrContextCurrent() }
            return
        }
        val completion = AtomicBoolean(false)
        fun finishOcr() {
            if (completion.compareAndSet(false, true)) releaseOcrBackend(selectedBackend)
        }
        try {
            selectedBackend.recognize(
                bitmap,
                onSuccess = { result ->
                    try {
                        val callbackContextCurrent = isOcrContextCurrent()
                        if (!closed.get() && callbackContextCurrent) {
                            val lines = org.json.JSONArray()
                            result.lines.forEach { line ->
                                val item = JSONObject()
                                    .put("text", line.text)
                                    .put("box", JSONObject()
                                        .put("left", line.box.left)
                                        .put("top", line.box.top)
                                        .put("right", line.box.right)
                                        .put("bottom", line.box.bottom))
                                    .put("normalizedBox", JSONObject()
                                        .put("left", line.normalizedBox.left)
                                        .put("top", line.normalizedBox.top)
                                        .put("right", line.normalizedBox.right)
                                        .put("bottom", line.normalizedBox.bottom))
                                lines.put(item)
                            }
                            val payload = JSONObject()
                                .put("id", requestId)
                                .put("text", result.text)
                                .put("lines", lines)
                                .put("script", result.script)
                                .put("provider", selectedBackend.name)
                                .put("capturedAtMs", capturedAtMs)
                                .put("textOrder", result.textOrder)
                                .toString()
                            dispatch("_resolveOCR", payload) { callbackContextCurrent }
                        }
                    } finally {
                        finishOcr()
                    }
                },
                onFailure = {
                    finishOcr()
                    val callbackContextCurrent = isOcrContextCurrent()
                    if (!closed.get() && callbackContextCurrent) {
                        rejectOcr(requestId, "تعذر تحليل نصوص الشاشة") { callbackContextCurrent }
                    }
                }
            )
        } catch (_: Exception) {
            finishOcr()
            val callbackContextCurrent = isOcrContextCurrent()
            if (!closed.get() && callbackContextCurrent) {
                rejectOcr(requestId, "تعذر بدء تحليل الشاشة") { callbackContextCurrent }
            }
            if (!bitmap.isRecycled) bitmap.recycle()
        }
        // The selected backend remains alive until its callback releases this OCR lease.
    }

    /** Downloads and verifies the official Arabic OCR model files after an explicit UI request. */
    @JavascriptInterface
    fun installArabicOcrModels(requestId: String) {
        if (closed.get()) return
        if (!REQUEST_ID.matches(requestId)) {
            rejectArabicOcrInstall(requestId.take(80), "معرف طلب تنزيل OCR غير صالح")
            return
        }

        val modelGeneration = try { modelContextGenerationProvider() } catch (_: Exception) { -1L }
        fun isInstallContextCurrent(): Boolean = try {
            !closed.get() &&
                (modelGeneration < 0L || modelContextGenerationProvider() == modelGeneration)
        } catch (_: Exception) { false }
        val job = scope.launch {
            var arabicBackend: PaddleArabicOcrBackend? = null
            var backendRegistered = false
            try {
                check(isInstallContextCurrent()) { "OCR install session is no longer current" }
                val models = ocrInstallMutex.withLock {
                    check(isInstallContextCurrent()) { "OCR install session is no longer current" }
                    ArabicOcrModelInstaller.install(webView.context, ::isInstallContextCurrent)
                }
                check(isInstallContextCurrent()) { "OCR install session is no longer current" }
                val compatibility = ArabicOcrModelCompatibility.inspect(models)
                check(isInstallContextCurrent()) { "OCR install session is no longer current" }
                val backend = PaddleArabicOcrBackend(webView.context.applicationContext, models)
                arabicBackend = backend
                check(isInstallContextCurrent()) { "OCR install session is no longer current" }
                if (!registerOcrBackend(backend)) {
                    backend.close()
                    error("تعذر تسجيل محرك OCR العربي")
                }
                backendRegistered = true
                check(isInstallContextCurrent()) { "OCR install session is no longer current" }
                val payload = JSONObject()
                    .put("id", requestId)
                    .put("verified", true)
                    .put("compatible", true)
                    .put("recognizerOutput", compatibility.recognizerOutputName)
                    .put("recognizerOutputShape", org.json.JSONArray(compatibility.recognizerOutput))
                    .put("detectorOutputShape", org.json.JSONArray(compatibility.detectorOutput))
                    .put("detectorBytes", models.detector.length())
                    .put("recognizerBytes", models.recognizer.length())
                    .put("configurationBytes", models.configuration.length())
                    .toString()
                dispatch("_resolveArabicOcrInstall", payload, ::isInstallContextCurrent)
            } catch (_: CancellationException) {
                // Activity teardown cancels the request; the installer removes partial files.
                if (backendRegistered) arabicBackend?.let(::unregisterOcrBackend)
                else arabicBackend?.close()
            } catch (_: Exception) {
                if (backendRegistered) arabicBackend?.let(::unregisterOcrBackend)
                else arabicBackend?.close()
                if (isInstallContextCurrent()) {
                    rejectArabicOcrInstall(requestId, "تعذر تنزيل ملفات OCR العربي أو التحقق منها") {
                        isInstallContextCurrent()
                    }
                }
            }
        }
        synchronized(activeJobs) { activeJobs.add(job) }
        job.invokeOnCompletion { synchronized(activeJobs) { activeJobs.remove(job) } }
    }

    private fun rejectArabicOcrInstall(
        id: String,
        message: String,
        isCurrent: () -> Boolean = { true },
    ) {
        val payload = JSONObject()
            .put("id", id)
            .put("error", message)
            .toString()
        dispatch("_rejectArabicOcrInstall", payload, isCurrent)
    }

    /** Acquires a lifecycle lease so close/replacement cannot race an active OCR request. */
    private fun acquireActiveOcrBackend(): GameMindOcrBackend? = synchronized(ocrLifecycleLock) {
        if (closed.get()) return@synchronized null
        val backend = activeOcrBackend
        activeOcrCalls[backend] = (activeOcrCalls[backend] ?: 0) + 1
        backend
    }

    private fun releaseOcrBackend(backend: GameMindOcrBackend) {
        val shouldClose = synchronized(ocrLifecycleLock) {
            val activeCalls = activeOcrCalls[backend] ?: return@synchronized false
            val remaining = activeCalls - 1
            if (remaining > 0) {
                activeOcrCalls[backend] = remaining
                false
            } else {
                activeOcrCalls.remove(backend)
                retiredOcrBackends.remove(backend)
            }
        }
        if (shouldClose) backend.close()
    }

    private fun retireOcrBackend(backend: GameMindOcrBackend) {
        val shouldClose = synchronized(ocrLifecycleLock) {
            retiredOcrBackends.add(backend)
            if ((activeOcrCalls[backend] ?: 0) == 0) {
                retiredOcrBackends.remove(backend)
                true
            } else false
        }
        if (shouldClose) backend.close()
    }

    private fun unregisterOcrBackend(backend: GameMindOcrBackend) {
        val removed = synchronized(ocrLifecycleLock) {
            synchronized(ocrBackends) {
                if (ocrBackends[backend.name] !== backend) return@synchronized false
                ocrBackends.remove(backend.name)
                if (activeOcrBackend === backend) {
                    activeOcrBackend = ocrBackends.values.firstOrNull() ?: ocrBackend
                }
                true
            }
        }
        if (removed) retireOcrBackend(backend)
    }

    /** Registers an additional native OCR backend before exposing it to the WebView. */
    fun registerOcrBackend(backend: GameMindOcrBackend): Boolean {
        if (closed.get() || backend.name.isBlank() || backend.name.length > 80) return false
        var previousToRetire: GameMindOcrBackend? = null
        synchronized(ocrLifecycleLock) {
            if (closed.get()) return false
            synchronized(ocrBackends) {
                val previous = ocrBackends[backend.name]
                if (previous === backend) return true
                ocrBackends[backend.name] = backend
                if (activeOcrBackend === previous) activeOcrBackend = backend
                if (previous != null && ocrBackends.values.none { it === previous }) {
                    previousToRetire = previous
                }
            }
        }
        previousToRetire?.let { retireOcrBackend(it) }
        return true
    }

    @JavascriptInterface
    fun listOcrBackends(): String {
        if (closed.get()) return "[]"
        val names = synchronized(ocrBackends) { ocrBackends.keys.toList() }
        return org.json.JSONArray(names).toString()
    }

    @JavascriptInterface
    fun selectOcrBackend(name: String): Boolean {
        if (closed.get() || name.isBlank() || name.length > 80) return false
        synchronized(ocrLifecycleLock) {
            if (closed.get()) return false
            synchronized(ocrBackends) {
                val backend = ocrBackends[name] ?: return false
                activeOcrBackend = backend
                return true
            }
        }
    }

    @JavascriptInterface
    fun generate(prompt: String, requestId: String) {
        if (closed.get()) return
        if (!REQUEST_ID.matches(requestId)) {
            reject(requestId.take(80), "معرف الطلب غير صالح")
            return
        }
        if (prompt.isBlank() || prompt.length > MAX_PROMPT_CHARS) {
            reject(requestId, "النص فارغ أو يتجاوز الحد المسموح")
            return
        }

        val job = scope.launch {
            try {
                val output = StringBuilder()
                inferenceMutex.withLock {
                    engine.sendUserPrompt(prompt, predictLength = 384).collect { token ->
                        currentCoroutineContext().ensureActive()
                        if (output.length + token.length > MAX_TEXT_OUTPUT_CHARS) {
                            throw IllegalStateException("Text output exceeded its limit")
                        }
                        output.append(token)
                    }
                }
                currentCoroutineContext().ensureActive()
                resolve(requestId, output.toString())
            } catch (_: CancellationException) {
                // A caller cancelled this request; do not deliver a late failure callback.
            } catch (_: Exception) {
                reject(requestId, "تعذر إكمال التوليد المحلي")
            }
        }
        synchronized(activeJobs) { activeJobs.add(job) }
        synchronized(activeGenerationJobs) { activeGenerationJobs[requestId] = job }
        job.invokeOnCompletion {
            synchronized(activeJobs) { activeJobs.remove(job) }
            synchronized(activeGenerationJobs) {
                if (activeGenerationJobs[requestId] === job) activeGenerationJobs.remove(requestId)
            }
        }
    }

    @JavascriptInterface
    fun cancelGeneration(requestId: String): Boolean {
        if (!REQUEST_ID.matches(requestId)) return false
        val job = synchronized(activeGenerationJobs) { activeGenerationJobs[requestId] } ?: return false
        job.cancel(CancellationException("Generation request cancelled by caller"))
        return true
    }

    /**
     * Runs the loaded local vision projector over the latest consented screen frame.
     * The frame stays in memory and is passed directly to llama.cpp; it is not uploaded.
     */
    @JavascriptInterface
    fun analyzeLatestFrame(prompt: String, requestId: String) {
        if (closed.get()) return
        if (!REQUEST_ID.matches(requestId)) {
            rejectVision(requestId.take(80), "معرف طلب الرؤية غير صالح")
            return
        }
        // Enforce projector readiness at the native boundary, not only in JavaScript.
        if (!isVisionProjectorReady()) {
            rejectVision(requestId, "الرؤية غير جاهزة: حمّل نموذج الرؤية mmproj المتوافق أولاً")
            return
        }
        if (prompt.isBlank() || prompt.length > MAX_VISION_PROMPT_CHARS) {
            rejectVision(requestId, "تعليمات تحليل الصورة فارغة أو طويلة أكثر من الحد المسموح")
            return
        }
        val contextGeneration = try { ocrContextGenerationProvider() } catch (_: Exception) { -1L }
        val modelGeneration = try { modelContextGenerationProvider() } catch (_: Exception) { -1L }
        val snapshot = ocrFrameSnapshotProvider()
        val encoded = snapshot?.first ?: frameProvider()
        val capturedAtMs = snapshot?.second ?: frameTimestampProvider()
        fun isVisionContextCurrent(): Boolean = try {
            !closed.get() &&
                (contextGeneration < 0L || ocrContextGenerationProvider() == contextGeneration) &&
                (modelGeneration < 0L || modelContextGenerationProvider() == modelGeneration)
        } catch (_: Exception) { false }
        fun isVisionFrameFresh(): Boolean {
            val captured = capturedAtMs ?: return false
            val age = SystemClock.elapsedRealtime() - captured
            return age in 0L..MAX_VISION_FRAME_AGE_MS
        }
        if (!isVisionContextCurrent() || encoded.isNullOrBlank() || !isVisionFrameFresh()) {
            rejectVision(requestId, "تغيرت جلسة التقاط الشاشة؛ أعد طلب تحليل إطار جديد")
            return
        }
        if (encoded.length > MAX_IMAGE_BASE64_CHARS) {
            rejectVision(requestId, "صورة الشاشة غير صالحة أو تتجاوز حد 8 MiB")
            return
        }
        val image = try {
            Base64.decode(encoded, Base64.DEFAULT)
        } catch (_: Exception) {
            null
        }
        if (image == null) {
            rejectVision(requestId, "صورة الشاشة غير صالحة أو تتجاوز حد 8 MiB")
            return
        }
        if (image.isEmpty() || image.size > MAX_IMAGE_BYTES) {
            image.fill(0)
            rejectVision(requestId, "صورة الشاشة غير صالحة أو تتجاوز حد 8 MiB")
            return
        }
        // Bound decoded dimensions before mtmd/stb allocates RGB image memory.
        val imageBounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        val imageDecoded = try {
            BitmapFactory.decodeByteArray(image, 0, image.size, imageBounds)
            imageBounds.outWidth > 0 &&
                imageBounds.outHeight > 0 &&
                imageBounds.outWidth <= MAX_VISION_IMAGE_DIMENSION &&
                imageBounds.outHeight <= MAX_VISION_IMAGE_DIMENSION &&
                imageBounds.outWidth.toLong() * imageBounds.outHeight.toLong() <= MAX_VISION_IMAGE_PIXELS &&
                imageBounds.outMimeType in setOf("image/jpeg", "image/png")
        } catch (_: Exception) {
            false
        }
        if (!imageDecoded) {
            image.fill(0)
            rejectVision(requestId, "أبعاد صورة الشاشة أو تنسيقها غير مدعومين")
            return
        }
        if (!isVisionContextCurrent() || !isVisionFrameFresh()) {
            image.fill(0)
            rejectVision(requestId, "إطار الشاشة قديم؛ التقط إطاراً جديداً قبل تحليل الرؤية")
            return
        }

        val job = scope.launch {
            try {
                val output = StringBuilder()
                inferenceMutex.withLock {
                    // A model/projector reload may happen after the request was queued.
                    // Recheck immediately before touching the native vision engine.
                    check(isVisionProjectorReady()) {
                        "Vision projector is no longer ready"
                    }
                    check(isVisionContextCurrent()) {
                        "Screen capture session changed before vision inference"
                    }
                    check(isVisionFrameFresh()) {
                        "Screen frame became stale before vision inference"
                    }
                    engine.sendImagePrompt(prompt, image).collect { token ->
                        output.append(token)
                        if (output.length > MAX_VISION_OUTPUT_CHARS) {
                            throw IllegalStateException("Vision output exceeded its limit")
                        }
                    }
                }
                if (isVisionContextCurrent()) {
                    resolveVision(requestId, output.toString()) { isVisionContextCurrent() }
                }
            } catch (_: CancellationException) {
                // Activity teardown or explicit provider disposal cancels this request.
            } catch (_: Exception) {
                if (isVisionContextCurrent()) {
                    rejectVision(requestId, "تعذر تحليل صورة الشاشة؛ تحقق من تحميل mmproj وتوافقه مع النموذج") { isVisionContextCurrent() }
                }
            } finally {
                image.fill(0)
            }
        }
        // Also cover cancellation racing with launch: if the body never starts,
        // its finally block cannot clear the copied screenshot bytes.
        synchronized(activeJobs) { activeJobs.add(job) }
        job.invokeOnCompletion {
            image.fill(0)
            synchronized(activeJobs) { activeJobs.remove(job) }
        }
    }

    /** Bounds encoded bytes and decoded dimensions before allocating a screen bitmap. */
    private fun decodeOcrBitmap(encoded: String): android.graphics.Bitmap? {
        if (encoded.length > MAX_OCR_BASE64_CHARS) return null
        val bytes = try {
            Base64.decode(encoded, Base64.DEFAULT)
        } catch (_: Exception) {
            return null
        }
        try {
            if (bytes.isEmpty() || bytes.size > MAX_OCR_IMAGE_BYTES) return null
            val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
            BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
            val width = bounds.outWidth
            val height = bounds.outHeight
            if (width <= 0 || height <= 0 ||
                width > MAX_OCR_IMAGE_DIMENSION || height > MAX_OCR_IMAGE_DIMENSION ||
                width.toLong() * height.toLong() > MAX_OCR_IMAGE_PIXELS
            ) return null
            return BitmapFactory.decodeByteArray(bytes, 0, bytes.size)
        } catch (_: Exception) {
            return null
        } finally {
            // The encoded screenshot is no longer needed after bitmap decoding.
            bytes.fill(0)
        }
    }

    private fun resolveVision(id: String, text: String, isCurrent: () -> Boolean = { true }) {
        dispatch("_resolveVision", JSONObject().put("id", id).put("text", text).toString(), isCurrent)
    }

    private fun rejectVision(id: String, message: String, isCurrent: () -> Boolean = { true }) {
        dispatch("_rejectVision", JSONObject().put("id", id).put("error", message).toString(), isCurrent)
    }

    private fun rejectOcr(id: String, message: String, isCurrent: () -> Boolean = { true }) {
        val payload = JSONObject()
            .put("id", id)
            .put("error", message)
            .toString()
        dispatch("_rejectOCR", payload, isCurrent)
    }

    private fun resolve(id: String, text: String) {
        val payload = JSONObject()
            .put("id", id)
            .put("text", text)
            .toString()
        dispatch("_resolve", payload)
    }

    private fun reject(id: String, message: String) {
        val payload = JSONObject()
            .put("id", id)
            .put("error", message)
            .toString()
        dispatch("_reject", payload)
    }

    private fun dispatch(method: String, payload: String, isCurrent: () -> Boolean = { true }) {
        if (closed.get() || !runCatching(isCurrent).getOrDefault(false)) return
        val safelyQuotedPayload = JSONObject.quote(payload)
        webView.post {
            if (closed.get() || !runCatching(isCurrent).getOrDefault(false)) return@post
            webView.evaluateJavascript(
                "window.GameMindNativeBridge && " +
                    "window.GameMindNativeBridge.$method($safelyQuotedPayload)",
                null
            )
        }
    }

    fun close() {
        if (!closed.compareAndSet(false, true)) return
        // Closing any bridge revokes native input authorization as well as JS access.
        // This keeps model replacement, Activity teardown, and error paths fail-closed.
        try { inputDisarmProvider() } catch (_: Exception) { /* remain fail-closed */ }
        val backendsToClose = synchronized(ocrLifecycleLock) {
            val backends = synchronized(ocrBackends) { ocrBackends.values.toSet() }
            retiredOcrBackends.addAll(backends)
            backends.filter { (activeOcrCalls[it] ?: 0) == 0 }.also { ready ->
                retiredOcrBackends.removeAll(ready.toSet())
            }
        }
        // In-flight OCR leases close their backend after their completion callback.
        backendsToClose.forEach { it.close() }
        synchronized(activeGenerationJobs) { activeGenerationJobs.clear() }
        synchronized(activeJobs) { activeJobs.toList().forEach { it.cancel() } }
        scope.cancel()
    }

    companion object {
        private const val MAX_PROMPT_CHARS = 12000
        private const val MAX_TEXT_OUTPUT_CHARS = 20000
        private const val MAX_VISION_PROMPT_CHARS = 6000
        private const val MAX_VISION_FRAME_AGE_MS = 1_500L
        private const val MAX_VISION_OUTPUT_CHARS = 20000
        private const val MAX_IMAGE_BYTES = 8 * 1024 * 1024
        private const val MAX_VISION_IMAGE_DIMENSION = 8192
        private const val MAX_VISION_IMAGE_PIXELS = 16L * 1024L * 1024L
        private const val MAX_IMAGE_BASE64_CHARS = 11_184_812
        private const val MAX_OCR_IMAGE_BYTES = 8 * 1024 * 1024
        private const val MAX_OCR_BASE64_CHARS = 11_184_812
        private const val MAX_OCR_IMAGE_DIMENSION = 8192
        private const val MAX_OCR_IMAGE_PIXELS = 16L * 1024L * 1024L
        private val REQUEST_ID = Regex("^[A-Za-z0-9_-]{1,80}$")
    }
}
