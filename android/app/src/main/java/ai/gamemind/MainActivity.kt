package ai.gamemind

import ai.gamemind.bridge.GameMindJsBridge
import ai.gamemind.capture.GameMindScreenCaptureService
import ai.gamemind.input.GameMindInputAccessibilityService
import ai.gamemind.model.GameMindModelManager
import ai.gamemind.update.GameMindUpdateJsBridge
import ai.gamemind.voice.GameMindVoiceModelJsBridge
import ai.gamemind.voice.GameMindArabicTtsJsBridge
import ai.gamemind.voice.GameMindAsrProvider
import ai.gamemind.voice.GameMindLocalPcmRecorder
import ai.gamemind.genshin.vision.GenshinMapPackArchiveImporter
import ai.gamemind.genshin.vision.GenshinMapAssetLoader
import ai.gamemind.genshin.vision.GenshinMinimapFramePipeline
import ai.gamemind.genshin.vision.GenshinMinimapFramePreprocessor
import ai.gamemind.genshin.vision.GenshinMinimapTemplateMatcher
import android.Manifest
import android.content.pm.PackageManager
import android.app.Activity
import android.app.AlertDialog
import android.graphics.Color
import android.media.projection.MediaProjectionManager
import android.os.Bundle
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.ServiceConnection
import android.provider.Settings
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.JavascriptInterface
import android.webkit.WebViewClient
import android.webkit.WebChromeClient
import android.webkit.JsResult
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView
import android.os.IBinder
import androidx.activity.ComponentActivity
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.ContextCompat
import androidx.lifecycle.lifecycleScope
import androidx.webkit.WebViewAssetLoader
import com.arm.aichat.InferenceEngine
import kotlinx.coroutines.launch
import org.json.JSONObject
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlin.coroutines.resume
import kotlinx.coroutines.suspendCancellableCoroutine

private val VOICE_REQUEST_ID = Regex("^[A-Za-z0-9_-]{1,80}$")

class MainActivity : ComponentActivity() {
    private lateinit var modelManager: GameMindModelManager
    private lateinit var webView: WebView
    private lateinit var statusView: TextView
    private lateinit var gameStatusView: TextView
    private lateinit var captureButton: Button
    private lateinit var visionStatusView: TextView
    private lateinit var mapPackStatusView: TextView
    private var loadedMinimapAssets: GenshinMapAssetLoader.LoadedMapAssets? = null
    @Volatile private var genshinMinimapCalibrationJson: String? = null
    private var modelEngine: InferenceEngine? = null
    private var jsBridge: GameMindJsBridge? = null
    private var updateJsBridge: GameMindUpdateJsBridge? = null
    private var voiceModelJsBridge: GameMindVoiceModelJsBridge? = null
    private var arabicTtsJsBridge: GameMindArabicTtsJsBridge? = null
    private var voiceRecorder: GameMindLocalPcmRecorder? = null
    private var voiceAsrProvider: GameMindAsrProvider? = null
    private var pendingVoiceStartRequestId: String? = null
    private var activeVoiceCaptureRequestId: String? = null
    private var voiceCaptureLimitRunnable: Runnable? = null
    private var voiceTranscriptionJob: kotlinx.coroutines.Job? = null
    private var voiceTranscriptionRequestId: String? = null
    private var pageReady = false
    @Volatile private var captureService: GameMindScreenCaptureService? = null
    private var captureBound = false
    @Volatile private var captureBindingGeneration = 0L
    private val genshinVisionLock = Any()
    private var genshinMinimapFramePipeline: GenshinMinimapFramePipeline? = null
    @Volatile private var modelContextGeneration = 0L
    @Volatile private var activityDestroyed = false
    private var captureConnection: ServiceConnection? = null
    private var selectedGamePackage: String? = null
    private var selectedGameLabel: String? = null
    private var pendingGameLaunch = false
    private var agentStartPending = false
    @Volatile private var agentStartGeneration = 0L
    // Serialize model and projector changes initiated from the Activity UI.
    private val engineChangeMutex = Mutex()
    // Activity context is not attached during property initialization. Resolve the main looper lazily.
    private val mainHandler by lazy(LazyThreadSafetyMode.NONE) {
        android.os.Handler(android.os.Looper.getMainLooper())
    }
    private var agentStartRunnable: Runnable? = null

    private val selectModel = registerForActivityResult(
        ActivityResultContracts.OpenDocument()
    ) { uri ->
        if (uri != null) loadSelectedModel(uri)
    }

    private val selectVisionProjector = registerForActivityResult(
        ActivityResultContracts.OpenDocument()
    ) { uri ->
        if (uri != null) loadSelectedVisionProjector(uri)
    }

    private val selectMapPack = registerForActivityResult(
        ActivityResultContracts.OpenDocument()
    ) { uri ->
        if (uri != null) importSelectedMapPack(uri)
    }

    private val requestVoicePermission = registerForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) { granted ->
        val requestId = pendingVoiceStartRequestId
        pendingVoiceStartRequestId = null
        if (requestId == null) return@registerForActivityResult
        if (granted) {
            startVoiceCaptureAfterPermission(requestId)
        } else {
            dispatchVoiceEvent(requestId, "error", error = "لم يتم منح إذن الميكروفون")
        }
    }

    private val requestScreenCapture = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) { result ->
        val data = result.data
        if (result.resultCode == Activity.RESULT_OK && data != null) {
            val serviceIntent = Intent(this, GameMindScreenCaptureService::class.java).apply {
                putExtra(GameMindScreenCaptureService.EXTRA_RESULT_CODE, result.resultCode)
                putExtra(GameMindScreenCaptureService.EXTRA_RESULT_DATA, data)
            }
            ContextCompat.startForegroundService(this, serviceIntent)
            bindScreenCaptureService(serviceIntent)
        } else {
            statusView.text = "لم يتم منح إذن مراقبة الشاشة"
        }
    }

    private fun bindScreenCaptureService(serviceIntent: Intent) {
        if (activityDestroyed || captureBound) return
        val bindingGeneration = ++captureBindingGeneration
        val connection = object : ServiceConnection {
            private fun isCurrentBinding(): Boolean =
                !activityDestroyed && bindingGeneration == captureBindingGeneration &&
                    captureConnection === this

            override fun onServiceConnected(name: ComponentName?, binder: IBinder?) {
                if (!isCurrentBinding()) return
                val service = (binder as? GameMindScreenCaptureService.LocalBinder)?.service()
                if (service == null) {
                    invalidateCaptureBinding(this, "تعذر الوصول إلى خدمة التقاط الشاشة")
                    return
                }
                captureService = service
                statusView.text = if (service.latestFrameBase64() != null) {
                    "مراقبة الشاشة نشطة؛ وصل أول إطار"
                } else {
                    "مراقبة الشاشة متصلة؛ بانتظار أول إطار"
                }
            }

            override fun onServiceDisconnected(name: ComponentName?) {
                if (!isCurrentBinding()) return
                invalidateCaptureBinding(this, "انقطع التقاط الشاشة؛ أُوقف الوكيل")
            }

            override fun onBindingDied(name: ComponentName?) {
                if (!isCurrentBinding()) return
                invalidateCaptureBinding(this, "انتهى ارتباط خدمة التقاط الشاشة؛ أعد تشغيل المراقبة")
            }

            override fun onNullBinding(name: ComponentName?) {
                if (!isCurrentBinding()) return
                invalidateCaptureBinding(this, "لم توفر خدمة التقاط الشاشة اتصالاً صالحاً")
            }
        }
        captureConnection = connection
        captureBound = bindService(
            Intent(this, GameMindScreenCaptureService::class.java),
            connection,
            Context.BIND_AUTO_CREATE
        )
        if (captureBound) {
            captureButton.text = "إيقاف رؤية الشاشة"
            statusView.text = "مراقبة الشاشة نشطة بموافقتك؛ بانتظار اتصال الخدمة"
        } else {
            captureConnection = null
            captureBindingGeneration++
            stopService(serviceIntent)
            captureButton.text = "بدء رؤية الشاشة"
            statusView.text = "تعذر الاتصال بخدمة مراقبة الشاشة"
        }
    }

    private fun invalidateCaptureBinding(connection: ServiceConnection, message: String) {
        if (captureConnection !== connection) return
        GameMindInputAccessibilityService.disarmActiveService()
        if (!activityDestroyed) {
            webView.evaluateJavascript("window.stopGameMindAgent && window.stopGameMindAgent()", null)
        }
        val disconnectedService = captureService
        captureService = null
        captureBound = false
        captureConnection = null
        captureBindingGeneration++
        runCatching { disconnectedService?.stopCapture() }
        runCatching { unbindService(connection) }
        stopService(Intent(this, GameMindScreenCaptureService::class.java))
        if (!activityDestroyed) {
            captureButton.text = "بدء رؤية الشاشة"
            statusView.text = message
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        modelManager = GameMindModelManager.getInstance(applicationContext)
        // Activity recreation must re-check the process-wide engine's live state;
        // a non-null engine reference alone does not mean a model is ready.
        modelEngine = modelManager.currentEngine()?.takeIf {
            it.state.value is InferenceEngine.State.ModelReady
        }

        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(Color.rgb(16, 23, 19))
        }
        val toolbar = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            setPadding(12, 10, 12, 10)
            setBackgroundColor(Color.rgb(25, 35, 29))
        }
        statusView = TextView(this).apply {
            text = if (modelEngine != null) "النموذج المحلي جاهز" else "النموذج المحلي غير محمّل"
            setTextColor(Color.WHITE)
            textSize = 13f
            gravity = android.view.Gravity.CENTER_VERTICAL
        }
        val chooseButton = Button(this).apply {
            text = "اختيار نموذج GGUF"
            setOnClickListener { selectModel.launch(arrayOf("*/*")) }
        }
        captureButton = Button(this).apply {
            text = "بدء رؤية الشاشة"
            setOnClickListener {
                if (captureBound) {
                    stopScreenCapture()
                } else {
                    val manager = getSystemService(MEDIA_PROJECTION_SERVICE) as MediaProjectionManager
                    requestScreenCapture.launch(manager.createScreenCaptureIntent())
                }
            }
        }
        toolbar.addView(statusView, LinearLayout.LayoutParams(0, 52, 1f))
        toolbar.addView(chooseButton, LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.WRAP_CONTENT, 52
        ))
        root.addView(toolbar)

        val visionControls = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            setPadding(8, 2, 8, 2)
        }
        visionStatusView = TextView(this).apply {
            text = modelManager.currentVisionProjector()?.let { "ملف الرؤية محمّل" }
                ?: "لم يتم تحميل mmproj"
            setTextColor(Color.WHITE)
            textSize = 12f
            gravity = android.view.Gravity.CENTER_VERTICAL
        }
        val chooseVisionButton = Button(this).apply {
            text = "اختيار ملف mmproj"
            setOnClickListener { selectVisionProjector.launch(arrayOf("*/*")) }
        }
        visionControls.addView(visionStatusView, LinearLayout.LayoutParams(0, 48, 1f))
        visionControls.addView(chooseVisionButton)
        root.addView(visionControls)

        val mapPackControls = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            setPadding(8, 2, 8, 2)
        }
        mapPackStatusView = TextView(this).apply {
            text = "لم يتم استيراد حزمة خرائط محلية"
            setTextColor(Color.WHITE)
            textSize = 12f
            gravity = android.view.Gravity.CENTER_VERTICAL
        }
        val chooseMapPackButton = Button(this).apply {
            text = "استيراد خرائط ZIP"
            setOnClickListener { selectMapPack.launch(arrayOf("application/zip", "application/x-zip-compressed", "application/octet-stream")) }
        }
        mapPackControls.addView(mapPackStatusView, LinearLayout.LayoutParams(0, 48, 1f))
        mapPackControls.addView(chooseMapPackButton)
        root.addView(mapPackControls)
        root.addView(captureButton)
        val diagnosticsButton = Button(this).apply {
            text = "فحص حالة التطبيق"
            setOnClickListener { openDiagnostics() }
        }
        root.addView(diagnosticsButton)

        val gameControls = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            setPadding(8, 4, 8, 4)
        }
        gameStatusView = TextView(this).apply {
            text = "لم تُحدد لعبة"
            setTextColor(Color.WHITE)
            textSize = 12f
            gravity = android.view.Gravity.CENTER_VERTICAL
        }
        val chooseGameButton = Button(this).apply {
            text = "اختيار لعبة"
            setOnClickListener { showGamePicker() }
        }
        val accessibilityButton = Button(this).apply {
            text = "إعداد التحكم"
            setOnClickListener {
                startActivity(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS))
            }
        }
        val startAgentButton = Button(this).apply {
            text = "تشغيل الوكيل"
            setOnClickListener {
                if (selectedGamePackage == null) {
                    gameStatusView.text = "اختر لعبة أولاً"
                } else if (modelEngine == null || !pageReady) {
                    gameStatusView.text = "حمّل نموذج GGUF أولاً"
                } else if (!captureBound || captureService?.latestFrameBase64() == null) {
                    gameStatusView.text = "ابدأ مراقبة الشاشة وانتظر ظهور إطار"
                } else if (!GameMindInputAccessibilityService.armForPackage(selectedGamePackage!!)) {
                    gameStatusView.text = "فعّل خدمة التحكم من إعدادات إمكانية الوصول"
                } else {
                    cancelPendingAgentStart()
                    val requestGeneration = agentStartGeneration
                    gameStatusView.text = "جارٍ فتح اللعبة؛ سيبدأ الوكيل بعد تحميلها"
                    agentStartPending = true
                    if (!launchSelectedGame()) {
                        cancelPendingAgentStart()
                        GameMindInputAccessibilityService.disarmActiveService()
                        gameStatusView.text = "تعذر فتح اللعبة؛ أُلغي تشغيل الوكيل"
                        return@setOnClickListener
                    }
                    val startRunnable = Runnable {
                        val packageName = selectedGamePackage
                        if (!agentStartPending || requestGeneration != agentStartGeneration ||
                            isFinishing || isDestroyed || activityDestroyed || packageName == null
                        ) return@Runnable
                        // The delayed start is valid only while its original page,
                        // model and capture session are still ready.
                        if (!pageReady || !captureBound || captureService?.latestFrameBase64() == null ||
                            modelEngine == null
                        ) {
                            cancelPendingAgentStart()
                            GameMindInputAccessibilityService.disarmActiveService()
                            gameStatusView.text = "تغيرت جاهزية النموذج أو التقاط الشاشة؛ أُلغي تشغيل الوكيل"
                            return@Runnable
                        }
                        if (!GameMindInputAccessibilityService.isTargetGameActive(packageName)) {
                            cancelPendingAgentStart()
                            GameMindInputAccessibilityService.disarmActiveService()
                            gameStatusView.text = "اللعبة ليست في الواجهة؛ أُلغي تشغيل الوكيل"
                            return@Runnable
                        }
                        agentStartPending = false
                        agentStartRunnable = null
                        webView.evaluateJavascript(
                            "try { if (!window.GameMindAndroid || window.GameMindAndroid.isAgentStartRequestCurrent("+requestGeneration+") !== true) throw new Error('طلب تشغيل قديم؛ أُهمل'); if (!window.armGameMindInput || !window.armGameMindInput("+requestGeneration+")) throw new Error('تعذر تسليح التحكم'); if (!window.startGameMindAgent) throw new Error('الوكيل غير متصل'); window.startGameMindAgent("+requestGeneration+").then(function(r){console.log(r)}).catch(function(e){console.error(e); window.disarmGameMindInput && window.disarmGameMindInput()}); } catch(e) { console.error(e); window.disarmGameMindInput && window.disarmGameMindInput(); }",
                            null
                        )
                        gameStatusView.text = "تم إرسال طلب تشغيل الوكيل"
                    }
                    agentStartRunnable = startRunnable
                    mainHandler.postDelayed(startRunnable, 3000L)
                }
            }
        }
        val stopAgentButton = Button(this).apply {
            text = "إيقاف الوكيل"
            setOnClickListener {
                // Revoke native input synchronously before asking the JS loop to settle.
                pendingGameLaunch = false
                cancelPendingAgentStart()
                GameMindInputAccessibilityService.disarmActiveService()
                webView.evaluateJavascript("window.stopGameMindAgent && window.stopGameMindAgent()", null)
                gameStatusView.text = "تم إيقاف الوكيل وتعطيل التحكم"
            }
        }
        val stopInputButton = Button(this).apply {
            text = "إيقاف التحكم"
            setOnClickListener {
                pendingGameLaunch = false
                cancelPendingAgentStart()
                GameMindInputAccessibilityService.disarmActiveService()
                webView.evaluateJavascript("window.stopGameMindAgent && window.stopGameMindAgent()", null)
                gameStatusView.text = "التحكم متوقف"
            }
        }
        gameControls.addView(gameStatusView, LinearLayout.LayoutParams(0, 52, 1f))
        gameControls.addView(chooseGameButton)
        gameControls.addView(accessibilityButton)
        gameControls.addView(startAgentButton)
        gameControls.addView(stopAgentButton)
        gameControls.addView(stopInputButton)
        root.addView(gameControls)

        webView = WebView(this)
        updateJsBridge = GameMindUpdateJsBridge(webView)
        webView.addJavascriptInterface(updateJsBridge!!, "GameMindUpdates")
        voiceModelJsBridge = GameMindVoiceModelJsBridge(webView)
        webView.addJavascriptInterface(voiceModelJsBridge!!, "GameMindVoiceModels")
        arabicTtsJsBridge = GameMindArabicTtsJsBridge(webView)
        webView.addJavascriptInterface(arabicTtsJsBridge!!, "GameMindArabicTts")
        webView.addJavascriptInterface(object {
            @JavascriptInterface
            fun start(requestId: String) {
                if (!VOICE_REQUEST_ID.matches(requestId)) return
                mainHandler.post { requestVoiceCapture(requestId) }
            }

            @JavascriptInterface
            fun stop(requestId: String) {
                if (!VOICE_REQUEST_ID.matches(requestId)) return
                mainHandler.post { stopVoiceCapture(requestId) }
            }

            @JavascriptInterface
            fun cancel(requestId: String) {
                if (!VOICE_REQUEST_ID.matches(requestId)) return
                mainHandler.post { cancelVoiceCapture(requestId) }
            }
        }, "GameMindVoiceCapture")
        // The overlay is shown only after an explicit tap in the OCR panel and Android permission.
        webView.addJavascriptInterface(object {
            @JavascriptInterface
            fun hasPermission(): Boolean =
                android.os.Build.VERSION.SDK_INT < android.os.Build.VERSION_CODES.M ||
                    Settings.canDrawOverlays(this@MainActivity)

            @JavascriptInterface
            fun openPermissionSettings(): Boolean {
                if (android.os.Build.VERSION.SDK_INT < android.os.Build.VERSION_CODES.M ||
                    Settings.canDrawOverlays(this@MainActivity)) return true
                return try {
                    startActivity(Intent(
                        Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
                        android.net.Uri.parse("package:$packageName")
                    ))
                    true
                } catch (_: Exception) { false }
            }

            @JavascriptInterface
            fun showTranslation(source: String, translation: String): Boolean {
                if (isFinishing || isDestroyed ||
                    android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.M &&
                    !Settings.canDrawOverlays(this@MainActivity)) return false
                if (source.length > 6000 || translation.length > 6000 ||
                    source.isBlank() && translation.isBlank()) return false
                return try {
                    startService(Intent(this@MainActivity,
                        ai.gamemind.overlay.GenshinTranslationOverlayService::class.java).apply {
                        action = ai.gamemind.overlay.GenshinTranslationOverlayService.ACTION_SHOW
                        putExtra(ai.gamemind.overlay.GenshinTranslationOverlayService.EXTRA_SOURCE, source)
                        putExtra(ai.gamemind.overlay.GenshinTranslationOverlayService.EXTRA_TRANSLATION, translation)
                    })
                    true
                } catch (_: Exception) { false }
            }

            @JavascriptInterface
            fun hideTranslation(): Boolean = try {
                stopService(Intent(this@MainActivity,
                    ai.gamemind.overlay.GenshinTranslationOverlayService::class.java).apply {
                    action = ai.gamemind.overlay.GenshinTranslationOverlayService.ACTION_HIDE
                })
            } catch (_: Exception) { false }
        }, "GameMindOverlay")
        // Read-only device facts are available before a GGUF model is loaded.
        // Keep this bridge limited to runtime metadata; no device actions are exposed.
        webView.addJavascriptInterface(object {
            @JavascriptInterface
            fun getDeviceRuntimeInfo(): String {
                val memoryInfo = android.app.ActivityManager.MemoryInfo()
                (this@MainActivity.getSystemService(Context.ACTIVITY_SERVICE) as? android.app.ActivityManager)
                    ?.getMemoryInfo(memoryInfo)
                val storage = android.os.StatFs(android.os.Environment.getDataDirectory().absolutePath)
                return org.json.JSONObject()
                    .put("available", true)
                    .put("androidRelease", android.os.Build.VERSION.RELEASE ?: "unknown")
                    .put("sdkInt", android.os.Build.VERSION.SDK_INT)
                    .put("supportedAbis", org.json.JSONArray(android.os.Build.SUPPORTED_ABIS.toList()))
                    .put("supported64BitAbis", org.json.JSONArray(android.os.Build.SUPPORTED_64_BIT_ABIS.toList()))
                    .put("supported32BitAbis", org.json.JSONArray(android.os.Build.SUPPORTED_32_BIT_ABIS.toList()))
                    .put("appProcess64Bit", android.os.Process.is64Bit())
                    .put("totalMemoryBytes", memoryInfo.totalMem)
                    .put("availableMemoryBytes", memoryInfo.availMem)
                    .put("storageTotalBytes", storage.totalBytes)
                    .put("storageAvailableBytes", storage.availableBytes)
                    .toString()
            }
        }, "GameMindRuntime")
        webView.setBackgroundColor(Color.rgb(16, 23, 19))
        webView.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            allowFileAccess = false
            allowContentAccess = false
            javaScriptCanOpenWindowsAutomatically = false
            setSupportMultipleWindows(false)
        }

        val assetLoader = WebViewAssetLoader.Builder()
            .addPathHandler("/assets/", WebViewAssetLoader.AssetsPathHandler(this))
            .build()

        webView.webViewClient = object : WebViewClient() {
            override fun shouldInterceptRequest(
                view: WebView,
                request: WebResourceRequest
            ) = assetLoader.shouldInterceptRequest(request.url)

            override fun shouldOverrideUrlLoading(
                view: WebView,
                request: WebResourceRequest
            ): Boolean = request.url.host != "appassets.androidplatform.net"

            override fun onPageFinished(view: WebView, url: String) {
                if (activityDestroyed || view !== webView) return
                pageReady = url.startsWith("https://appassets.androidplatform.net/assets/")
                if (pageReady && modelEngine != null) connectJavascriptBridge()
            }
        }
        // Handle JavaScript confirmation prompts used for explicit user approvals.
        // Only the trusted local app origin may display a confirmation dialog.
        webView.webChromeClient = object : WebChromeClient() {
            override fun onJsConfirm(
                view: WebView?,
                url: String?,
                message: String?,
                result: JsResult?
            ): Boolean {
                if (url?.startsWith("https://appassets.androidplatform.net/assets/") != true) {
                    result?.cancel()
                    return true
                }
                AlertDialog.Builder(this@MainActivity)
                    .setMessage(message ?: "هل تريد المتابعة؟")
                    .setPositiveButton("موافقة") { _, _ -> result?.confirm() }
                    .setNegativeButton("إلغاء") { _, _ -> result?.cancel() }
                    .setOnCancelListener { result?.cancel() }
                    .show()
                return true
            }
        }
        root.addView(webView, LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.MATCH_PARENT, 0, 1f
        ))
        setContentView(root)
        webView.loadUrl("https://appassets.androidplatform.net/assets/index.html")
    }

    private fun openDiagnostics() {
        val activeEngine = modelManager.currentEngine()
        val modelReady = activeEngine != null &&
            activeEngine.state.value is InferenceEngine.State.ModelReady
        val capture = captureService
        val captureConnected = captureBound && capture != null
        val freshFrame = capture?.hasFreshFrameForDiagnostics() == true
        val diagnosticsIntent = Intent(this, CrashReportActivity::class.java).apply {
            putExtra("runtime_snapshot", true)
            putExtra("model_ready", modelReady)
            putExtra("web_page_ready", pageReady)
            putExtra("native_bridge_attached", pageReady && jsBridge != null)
            putExtra("capture_service_connected", captureConnected)
            putExtra("capture_frame_fresh", freshFrame)
            putExtra("vision_projector_ready", modelReady && modelManager.currentVisionProjector() != null)
            putExtra("game_selected", !selectedGamePackage.isNullOrBlank())
        }
        startActivity(diagnosticsIntent)
    }

    private fun requestVoiceCapture(requestId: String) {
        if (isFinishing || isDestroyed) {
            dispatchVoiceEvent(requestId, "error", error = "التطبيق غير جاهز للتسجيل")
            return
        }
        if (voiceRecorder != null || pendingVoiceStartRequestId != null) {
            dispatchVoiceEvent(requestId, "error", error = "يوجد تسجيل صوتي قيد التشغيل")
            return
        }

        val provider = try {
            voiceAsrProvider ?: run {
                val providerClass = Class.forName(
                    "ai.gamemind.voice.SherpaArabicMoonshineProvider"
                )
                val instance = providerClass
                    .getConstructor(Context::class.java)
                    .newInstance(applicationContext) as GameMindAsrProvider
                voiceAsrProvider = instance
                instance
            }
        } catch (_: Exception) {
            dispatchVoiceEvent(
                requestId, "error",
                error = "محرك Moonshine غير متاح في هذا البناء؛ يلزم تضمين Sherpa-ONNX"
            )
            return
        }

        if (!provider.isModelInstalled()) {
            dispatchVoiceEvent(
                requestId, "error",
                error = "ثبّت ملفات نموذج Moonshine العربي أولاً من إعدادات الصوت"
            )
            return
        }

        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            pendingVoiceStartRequestId = requestId
            requestVoicePermission.launch(Manifest.permission.RECORD_AUDIO)
            return
        }
        startVoiceCaptureAfterPermission(requestId)
    }

    private fun startVoiceCaptureAfterPermission(requestId: String) {
        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            dispatchVoiceEvent(requestId, "error", error = "إذن الميكروفون غير ممنوح")
            return
        }
        try {
            val recorder = GameMindLocalPcmRecorder(applicationContext)
            recorder.start()
            voiceRecorder = recorder
            activeVoiceCaptureRequestId = requestId
            dispatchVoiceEvent(requestId, "started")
            val limitRunnable = Runnable {
                val activeId = activeVoiceCaptureRequestId ?: return@Runnable
                dispatchVoiceEvent(activeId, "limit")
                stopVoiceCapture(activeId)
            }
            voiceCaptureLimitRunnable = limitRunnable
            mainHandler.postDelayed(
                limitRunnable,
                GameMindLocalPcmRecorder.MAX_DURATION_SECONDS * 1000L
            )
        } catch (error: Exception) {
            voiceRecorder?.close()
            voiceRecorder = null
            activeVoiceCaptureRequestId = null
            dispatchVoiceEvent(
                requestId, "error",
                error = error.message ?: "تعذر بدء التسجيل المحلي"
            )
        }
    }

    private fun stopVoiceCapture(resultRequestId: String) {
        voiceCaptureLimitRunnable?.let(mainHandler::removeCallbacks)
        voiceCaptureLimitRunnable = null
        val recorder = voiceRecorder
        val captureId = activeVoiceCaptureRequestId
        if (recorder == null || captureId == null || captureId != resultRequestId) {
            dispatchVoiceEvent(resultRequestId, "error", error = "معرّف طلب التسجيل لا يطابق الجلسة النشطة")
            return
        }
        val samples = try {
            recorder.stop()
        } catch (error: Exception) {
            voiceRecorder = null
            activeVoiceCaptureRequestId = null
            runCatching { recorder.close() }
            dispatchVoiceEvent(
                resultRequestId, "error",
                error = error.message ?: "تعذر إيقاف التسجيل"
            )
            return
        }
        voiceRecorder = null
        activeVoiceCaptureRequestId = null
        val provider = voiceAsrProvider
        if (provider == null) {
            samples.fill(0f)
            dispatchVoiceEvent(resultRequestId, "error", error = "محرك التعرف العربي غير متصل")
            return
        }

        dispatchVoiceEvent(resultRequestId, "processing")
        voiceTranscriptionRequestId = resultRequestId
        voiceTranscriptionJob = lifecycleScope.launch {
            try {
                val transcript = provider.transcribe(samples).trim()
                if (transcript.isBlank()) {
                    dispatchVoiceEvent(resultRequestId, "error", error = "لم يتم التعرف على كلام واضح؛ جرّب التسجيل مجدداً")
                } else if (transcript.length > 1200) {
                    dispatchVoiceEvent(resultRequestId, "error", error = "النص المستخرج تجاوز الحد المسموح")
                } else {
                    dispatchVoiceEvent(resultRequestId, "transcript", transcript = transcript)
                }
            } catch (cancelled: kotlinx.coroutines.CancellationException) {
                throw cancelled
            } catch (error: Exception) {
                dispatchVoiceEvent(
                    resultRequestId, "error",
                    error = error.message ?: "تعذر التعرف على الكلام محلياً"
                )
            } finally {
                samples.fill(0f)
                // An older cancelled request must not clear the handles of a newer one.
                if (voiceTranscriptionRequestId == resultRequestId) {
                    voiceTranscriptionJob = null
                    voiceTranscriptionRequestId = null
                }
            }
        }
    }

    private fun cancelVoiceCapture(requestId: String) {
        if (pendingVoiceStartRequestId == requestId) {
            pendingVoiceStartRequestId = null
            dispatchVoiceEvent(requestId, "cancelled")
            return
        }
        if (activeVoiceCaptureRequestId == requestId) {
            voiceCaptureLimitRunnable?.let(mainHandler::removeCallbacks)
            voiceCaptureLimitRunnable = null
            val recorder = voiceRecorder
            voiceRecorder = null
            activeVoiceCaptureRequestId = null
            try {
                recorder?.cancel()
                dispatchVoiceEvent(requestId, "cancelled")
            } catch (error: Exception) {
                dispatchVoiceEvent(
                    requestId, "error",
                    error = error.message ?: "تعذر إلغاء التسجيل"
                )
            }
            return
        }
        if (voiceTranscriptionRequestId == requestId) {
            voiceTranscriptionJob?.cancel()
            dispatchVoiceEvent(requestId, "cancelled")
            return
        }
        dispatchVoiceEvent(requestId, "error", error = "لا توجد جلسة صوتية مطابقة لهذا المعرّف")
    }

    private fun dispatchVoiceEvent(
        requestId: String,
        event: String,
        transcript: String? = null,
        error: String? = null
    ) {
        val payload = org.json.JSONObject()
            .put("requestId", requestId)
            .put("event", event)
        if (transcript != null) payload.put("transcript", transcript)
        if (error != null) payload.put("error", error)
        val quoted = org.json.JSONObject.quote(payload.toString())
        if (!::webView.isInitialized || isFinishing || isDestroyed) return
        webView.post {
            if (!isFinishing && !isDestroyed) {
                webView.evaluateJavascript(
                    "window._onGameMindVoiceCaptureEvent && window._onGameMindVoiceCaptureEvent($quoted)",
                    null
                )
            }
        }
    }

    private fun cancelActiveVoiceCapture() {
        voiceCaptureLimitRunnable?.let(mainHandler::removeCallbacks)
        voiceCaptureLimitRunnable = null
        voiceTranscriptionRequestId?.let { requestId ->
            dispatchVoiceEvent(requestId, "error", error = "أُلغي التعرف الصوتي عند مغادرة التطبيق")
        }
        voiceTranscriptionJob?.cancel()
        voiceTranscriptionJob = null
        voiceTranscriptionRequestId = null
        pendingVoiceStartRequestId = null
        val recorder = voiceRecorder ?: return
        voiceRecorder = null
        activeVoiceCaptureRequestId = null
        runCatching { recorder.cancel() }
    }

    private fun cancelPendingAgentStart() {
        agentStartGeneration++
        agentStartPending = false
        agentStartRunnable?.let(mainHandler::removeCallbacks)
        agentStartRunnable = null
    }

    private fun showGamePicker() {
        val launcherIntent = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER)
        val games = packageManager.queryIntentActivities(launcherIntent, 0)
            .filter { it.activityInfo.packageName != packageName }
            .sortedBy { it.loadLabel(packageManager).toString().lowercase() }

        if (games.isEmpty()) {
            gameStatusView.text = "لم يتم العثور على تطبيقات قابلة للتشغيل"
            return
        }

        val labels = games.map { it.loadLabel(packageManager).toString() }.toTypedArray()
        AlertDialog.Builder(this)
            .setTitle("اختر اللعبة التي تريد تشغيلها")
            .setItems(labels) { _, index ->
                val info = games[index].activityInfo
                // Revoke native input immediately, then wait for agent + voice teardown
                // before changing the selected game or launching another one.
                cancelPendingAgentStart()
                val switchGeneration = agentStartGeneration
                GameMindInputAccessibilityService.disarmActiveService()
                gameStatusView.text = "جارٍ إيقاف الوكيل وجلسة الصوت..."
                webView.evaluateJavascript(
                    "(function(){return Promise.resolve().then(function(){if(typeof window.stopGameMindAgent!=='function')return true;return window.stopGameMindAgent();}).then(function(result){return !!(result&&result.state==='stopped');},function(){return false;});})()"
                ) { result ->
                    runOnUiThread {
                        // A later start, stop, or switch request invalidates this
                        // callback; stale teardown must never select/launch a game.
                        if (switchGeneration != agentStartGeneration || activityDestroyed ||
                            isFinishing || isDestroyed
                        ) return@runOnUiThread
                        if (result != "true") {
                            gameStatusView.text = "تعذر تأكيد إيقاف الوكيل والصوت؛ لم يتم تبديل اللعبة"
                            return@runOnUiThread
                        }
                        selectedGamePackage = info.packageName
                        selectedGameLabel = labels[index]
                        if (GameMindInputAccessibilityService.isServiceConnected()) {
                            gameStatusView.text = "اللعبة المحددة: ${labels[index]}"
                            launchSelectedGame()
                        } else {
                            pendingGameLaunch = true
                            gameStatusView.text = "فعّل خدمة التحكم ثم ارجع إلى التطبيق"
                        }
                    }
                }
            }
            .setNegativeButton("إلغاء", null)
            .show()
    }

    private fun launchSelectedGame(): Boolean {
        val selectedPackage = selectedGamePackage ?: run {
            pendingGameLaunch = false
            GameMindInputAccessibilityService.disarmActiveService()
            return false
        }
        val launchIntent = packageManager.getLaunchIntentForPackage(selectedPackage)
        if (launchIntent == null) {
            pendingGameLaunch = false
            GameMindInputAccessibilityService.disarmActiveService()
            gameStatusView.text = "تعذر تشغيل اللعبة المحددة"
            return false
        }
        // Consume the pending request before calling the platform so a failed
        // launch cannot be retried automatically on every Activity resume.
        pendingGameLaunch = false
        return try {
            launchIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            startActivity(launchIntent)
            true
        } catch (error: Exception) {
            GameMindInputAccessibilityService.disarmActiveService()
            gameStatusView.text = "تعذر فتح اللعبة المحددة"
            false
        }
    }

    override fun onResume() {
        super.onResume()
        val selectedPackage = selectedGamePackage ?: return
        // Returning to the assistant means the selected game is no longer the
        // foreground target. Revoke the native grant and stop the JS loop; never
        // silently resume gameplay input when the user returns to this Activity.
        if (!GameMindInputAccessibilityService.isTargetGameActive(selectedPackage)) {
            cancelPendingAgentStart()
            GameMindInputAccessibilityService.disarmActiveService()
            if (pageReady && !activityDestroyed) {
                webView.evaluateJavascript(
                    "window.stopGameMindAgent && window.stopGameMindAgent()",
                    null
                )
            }
        }
        if (GameMindInputAccessibilityService.isServiceConnected()) {
            gameStatusView.text = "اللعبة المحددة: ${selectedGameLabel ?: selectedPackage}"
            if (pendingGameLaunch) launchSelectedGame()
        } else if (pendingGameLaunch) {
            gameStatusView.text = "فعّل خدمة التحكم من إعدادات إمكانية الوصول"
        }
    }

    private fun stopScreenCapture() {
        // Revoke native input before the capture service can release its last frame.
        GameMindInputAccessibilityService.disarmActiveService()
        webView.evaluateJavascript("window.stopGameMindAgent && window.stopGameMindAgent()", null)
        captureBindingGeneration++
        val connection = captureConnection
        captureConnection = null
        captureService?.stopCapture()
        stopService(Intent(this, GameMindScreenCaptureService::class.java))
        if (captureBound && connection != null) {
            runCatching { unbindService(connection) }
        }
        captureBound = false
        captureService = null
        captureButton.text = "بدء رؤية الشاشة"
        statusView.text = "مراقبة الشاشة متوقفة"
    }

    /**
     * Stop the JS agent and wait for its loop to settle before mutating the
     * process-wide inference engine. evaluateJavascript does not await Promises,
     * so the page converts the stop result into a boolean callback explicitly.
     */
    private suspend fun stopAgentAndAwait(): Boolean {
        cancelPendingAgentStart()
        GameMindInputAccessibilityService.disarmActiveService()
        if (!pageReady || isFinishing || isDestroyed) return false
        return withTimeout(8_000L) {
            suspendCancellableCoroutine { continuation ->
                webView.post {
                    if (isFinishing || isDestroyed) {
                        if (continuation.isActive) continuation.resume(false)
                    } else {
                        val script = "(function(){return Promise.resolve().then(function(){if(typeof window.stopGameMindAgent!=='function')return true;return window.stopGameMindAgent();}).then(function(result){return result&&result.state?result.state==='stopped':true;},function(){return false;});})()"
                        webView.evaluateJavascript(script) { value ->
                            if (continuation.isActive) continuation.resume(value == "true")
                        }
                    }
                }
            }
        }
    }

    private fun importSelectedMapPack(uri: android.net.Uri) {
        mapPackStatusView.text = "جارٍ استيراد حزمة الخرائط والتحقق منها..."
        lifecycleScope.launch {
            try {
                val imported = withContext(Dispatchers.IO) {
                    GenshinMapPackArchiveImporter.importZip(applicationContext, uri)
                }
                synchronized(genshinVisionLock) {
                    genshinMinimapFramePipeline?.close()
                    genshinMinimapFramePipeline = null
                    loadedMinimapAssets?.close()
                    loadedMinimapAssets = imported
                }
                mapPackStatusView.text = "تم تحميل ${imported.layers.size} طبقة من ${imported.mapId}؛ تحليل المرشح الأصلي متاح دون توجيه الحركة"
            } catch (error: Exception) {
                mapPackStatusView.text = "فشل استيراد الخرائط: ${error.message ?: "ملف غير صالح"}"
            }
        }
    }

    private fun analyzeGenshinMinimapCandidate(
        mapIdentityJson: String,
        requestedFrameCapturedAtMs: Long,
        requestedCaptureGeneration: Long,
    ): String = synchronized(genshinVisionLock) {
        fun unavailable(reason: String) = JSONObject()
            .put("available", false)
            .put("reason", reason)
            .toString()

        try {
            val service = captureService ?: return@synchronized unavailable("screen_capture_unavailable")
            val assets = loadedMinimapAssets ?: return@synchronized unavailable("map_pack_not_loaded")
            val calibrationJson = genshinMinimapCalibrationJson
                ?: return@synchronized unavailable("active_minimap_calibration_missing")
            val calibration = JSONObject(calibrationJson)
            val confirmedIdentity = JSONObject(mapIdentityJson)
            val savedIdentity = calibration.optJSONObject("mapIdentity")
                ?: return@synchronized unavailable("calibration_map_identity_missing")
            val mapId = confirmedIdentity.optString("mapId", "").trim()
            val region = confirmedIdentity.optString("region", "").trim()
            val floor = confirmedIdentity.optString("floor", "").trim()
            if (mapId.isBlank() || region.isBlank() || floor.isBlank() ||
                savedIdentity.optString("mapId") != mapId ||
                savedIdentity.optString("region") != region ||
                savedIdentity.optString("floor") != floor ||
                assets.mapId != mapId
            ) return@synchronized unavailable("confirmed_map_identity_mismatch")

            val viewport = calibration.optJSONObject("viewport")
                ?: return@synchronized unavailable("calibration_viewport_missing")
            val zones = calibration.optJSONObject("zones")
                ?: return@synchronized unavailable("calibration_zones_missing")
            val minimap = zones.optJSONObject("minimap")
                ?: return@synchronized unavailable("calibrated_minimap_rect_missing")
            val rect = GenshinMinimapFramePreprocessor.RectF(
                left = minimap.optDouble("left", Double.NaN),
                top = minimap.optDouble("top", Double.NaN),
                right = minimap.optDouble("right", Double.NaN),
                bottom = minimap.optDouble("bottom", Double.NaN),
            )
            val centerRadius = calibration.optDouble(
                "centerExclusionRadiusFraction",
                Double.NaN,
            )
            val generationBefore = captureBindingGeneration
            val snapshot = service.latestNativeJpegFrameSnapshot()
                ?: return@synchronized unavailable("fresh_native_frame_missing")
            val timestampBefore = snapshot.capturedAtMs
            val timestampAfter = service.latestNativeFrameCapturedAtMs()
                ?: return@synchronized unavailable("native_frame_expired")
            val generationAfter = captureBindingGeneration
            if (snapshot.capturedAtMs != requestedFrameCapturedAtMs ||
                requestedCaptureGeneration != generationBefore
            ) return@synchronized unavailable("requested_frame_no_longer_current")

            val context = GenshinMinimapFramePipeline.FrameContext(
                expectedCaptureGeneration = requestedCaptureGeneration,
                generationBefore = generationBefore,
                generationAfter = generationAfter,
                timestampBeforeMs = timestampBefore,
                timestampAfterMs = timestampAfter,
                nowMs = android.os.SystemClock.elapsedRealtime(),
                viewportWidth = viewport.optInt("width", 0),
                viewportHeight = viewport.optInt("height", 0),
                minimapRect = rect,
                centerExclusionRadiusFraction = centerRadius,
            )
            val identity = GenshinMinimapFramePipeline.MapIdentity(mapId, region, floor)
            val pipeline = genshinMinimapFramePipeline
                ?: GenshinMinimapFramePipeline().also { genshinMinimapFramePipeline = it }
            pipeline.analyze(snapshot, context, identity, assets).toJson()
        } catch (_: Exception) {
            unavailable("native_minimap_pipeline_failed")
        }
    }

    private fun loadSelectedModel(uri: android.net.Uri) {
        modelContextGeneration += 1L
        statusView.text = "جارٍ إيقاف الوكيل بأمان قبل تبديل النموذج..."
        lifecycleScope.launch {
            engineChangeMutex.withLock {
                try {
                    if (!stopAgentAndAwait()) {
                        statusView.text = "أُلغي تبديل النموذج لأن إيقاف الوكيل لم يتأكد."
                        return@withLock
                    }
                    statusView.text = "جارٍ فحص النموذج وتحميله..."
                    val loaded = modelManager.loadFromUri(uri)
                    modelEngine = loaded
                    statusView.text = "النموذج المحلي جاهز"
                    // A new text model invalidates the previously loaded projector.
                    visionStatusView.text = "لم يتم تحميل mmproj لهذا النموذج"
                    if (pageReady) connectJavascriptBridge()
                } catch (error: Exception) {
                    // Keep the previous model only when the shared native engine
                    // explicitly reports ModelReady; otherwise revoke the UI bridge.
                    val stillReadyEngine = modelManager.currentEngine()?.takeIf {
                        it.state.value is InferenceEngine.State.ModelReady
                    }
                    modelEngine = stillReadyEngine
                    if (stillReadyEngine == null) {
                        jsBridge?.close()
                        jsBridge = null
                        webView.removeJavascriptInterface("GameMindAndroid")
                        statusView.text = "فشل التحميل؛ لا يوجد نموذج جاهز حالياً"
                    } else {
                        statusView.text = "تعذر تبديل النموذج؛ النموذج السابق ما زال جاهزاً"
                        if (pageReady) connectJavascriptBridge()
                    }
                    android.widget.Toast.makeText(
                        this@MainActivity,
                        error.message ?: "فشل تحميل النموذج",
                        android.widget.Toast.LENGTH_LONG
                    ).show()
                }
            }
        }
    }

    private fun loadSelectedVisionProjector(uri: android.net.Uri) {
        modelContextGeneration += 1L
        visionStatusView.text = "جارٍ إيقاف الوكيل بأمان قبل تبديل ملف الرؤية..."
        lifecycleScope.launch {
            engineChangeMutex.withLock {
                try {
                    if (!stopAgentAndAwait()) {
                        visionStatusView.text = "أُلغي تبديل ملف الرؤية لأن إيقاف الوكيل لم يتأكد."
                        return@withLock
                    }
                    visionStatusView.text = "جارٍ فحص ملف mmproj وتحميله..."
                    modelManager.loadVisionProjectorFromUri(uri)
                    visionStatusView.text = "ملف الرؤية محمّل وجاهز"
                } catch (error: Exception) {
                    visionStatusView.text = "تعذر تحميل mmproj"
                    android.widget.Toast.makeText(
                        this@MainActivity,
                        error.message ?: "فشل تحميل mmproj",
                        android.widget.Toast.LENGTH_LONG
                    ).show()
                }
            }
        }
    }

    private fun connectJavascriptBridge() {
        if (activityDestroyed || isFinishing || isDestroyed || !pageReady) return
        val engine = modelEngine ?: return
        // Never attach a bridge to an engine reference that is no longer the
        // process manager's active, ready model after reload or Activity recreation.
        if (modelManager.currentEngine() !== engine ||
            engine.state.value !is InferenceEngine.State.ModelReady
        ) {
            jsBridge?.close()
            jsBridge = null
            webView.removeJavascriptInterface("GameMindAndroid")
            modelEngine = null
            return
        }
        cancelPendingAgentStart()
        GameMindInputAccessibilityService.disarmActiveService()
        jsBridge?.close()
        webView.removeJavascriptInterface("GameMindAndroid")
        jsBridge = GameMindJsBridge(
            webView,
            engine,
            frameProvider = { captureService?.latestFrameBase64() },
            frameTimestampProvider = { captureService?.latestFrameCapturedAtMs() },
            ocrFrameSnapshotProvider = { captureService?.latestFrameSnapshot() },
            ocrContextGenerationProvider = { captureBindingGeneration },
            modelContextGenerationProvider = { modelContextGeneration },
            visionReadyProvider = {
                // The bridge must validate the exact engine instance it invokes.
                modelManager.currentEngine() === engine &&
                    engine.state.value is InferenceEngine.State.ModelReady &&
                    modelManager.currentVisionProjector() != null
            },
            tapDispatcher = { x, y ->
                val metrics = android.util.DisplayMetrics()
                @Suppress("DEPRECATION")
                windowManager.defaultDisplay.getRealMetrics(metrics)
                GameMindInputAccessibilityService.tapActiveGame(
                    x * (metrics.widthPixels - 1).coerceAtLeast(1),
                    y * (metrics.heightPixels - 1).coerceAtLeast(1)
                )
            },
            swipeDispatcher = { startX, startY, endX, endY, duration ->
                val metrics = android.util.DisplayMetrics()
                @Suppress("DEPRECATION")
                windowManager.defaultDisplay.getRealMetrics(metrics)
                val maxX = (metrics.widthPixels - 1).coerceAtLeast(1)
                val maxY = (metrics.heightPixels - 1).coerceAtLeast(1)
                GameMindInputAccessibilityService.swipeActiveGame(
                    startX * maxX, startY * maxY,
                    endX * maxX, endY * maxY, duration
                )
            },
            multiSwipeDispatcher = { moveStartX, moveStartY, moveEndX, moveEndY,
                                     cameraStartX, cameraStartY, cameraEndX, cameraEndY, duration ->
                val metrics = android.util.DisplayMetrics()
                @Suppress("DEPRECATION")
                windowManager.defaultDisplay.getRealMetrics(metrics)
                val maxX = (metrics.widthPixels - 1).coerceAtLeast(1)
                val maxY = (metrics.heightPixels - 1).coerceAtLeast(1)
                GameMindInputAccessibilityService.multiSwipeActiveGame(
                    moveStartX * maxX, moveStartY * maxY, moveEndX * maxX, moveEndY * maxY,
                    cameraStartX * maxX, cameraStartY * maxY, cameraEndX * maxX, cameraEndY * maxY,
                    duration
                )
            },
            gestureOutcomeProvider = {
                GameMindInputAccessibilityService.getActiveGestureOutcome()
            },
            inputReadyProvider = {
                val selectedPackage = selectedGamePackage
                selectedPackage != null &&
                    GameMindInputAccessibilityService.isTargetGameActive(selectedPackage)
            },
            agentStartGenerationProvider = { agentStartGeneration },
            inputDisarmProvider = {
                GameMindInputAccessibilityService.disarmActiveService()
            },
            accessibilitySnapshot = {
                GameMindInputAccessibilityService.snapshotActiveGameElements()
            },
            accessibilityClick = { label ->
                GameMindInputAccessibilityService.clickUniqueActiveGameElement(label)
            },
            inferenceMutex = modelManager.engineOperationMutex,
            genshinCalibrationSink = { json ->
                if (activityDestroyed) false else {
                    genshinMinimapCalibrationJson = json
                    true
                }
            },
            genshinCalibrationSource = { genshinMinimapCalibrationJson },
            genshinCalibrationClearer = { genshinMinimapCalibrationJson = null },
            genshinMinimapCandidateProvider = { identityJson, capturedAtMs, generation ->
                analyzeGenshinMinimapCandidate(identityJson, capturedAtMs, generation)
            }
        )
        webView.addJavascriptInterface(jsBridge!!, "GameMindAndroid")
        webView.evaluateJavascript(
            "(function(){if(!window.connectGameMindModel)return;var result=window.connectGameMindModel();if(result&&typeof result.catch==='function')result.catch(function(error){var status=document.getElementById('agentManagerStatus');if(status)status.textContent='تعذر ربط جلسة النموذج: '+(error&&error.message||error);console.error(error);});})();",
            null
        )
    }

    override fun onStop() {
        cancelActiveVoiceCapture()
        super.onStop()
    }

    override fun onDestroy() {
        activityDestroyed = true
        captureBindingGeneration++
        cancelActiveVoiceCapture()
        cancelPendingAgentStart()
        if (captureBound || captureService != null) stopScreenCapture()
        GameMindInputAccessibilityService.disarmActiveService()
        webView.evaluateJavascript("window.stopGameMindAgent && window.stopGameMindAgent()", null)
        jsBridge?.close()
        updateJsBridge?.close()
        voiceModelJsBridge?.close()
        arabicTtsJsBridge?.close()
        voiceAsrProvider?.let { provider ->
            kotlinx.coroutines.CoroutineScope(kotlinx.coroutines.Dispatchers.IO).launch {
                runCatching { provider.release() }
            }
        }
        voiceAsrProvider = null
        synchronized(genshinVisionLock) {
            genshinMinimapFramePipeline?.close()
            genshinMinimapFramePipeline = null
            loadedMinimapAssets?.close()
            loadedMinimapAssets = null
        }
        webView.removeJavascriptInterface("GameMindAndroid")
        webView.removeJavascriptInterface("GameMindUpdates")
        webView.removeJavascriptInterface("GameMindVoiceModels")
        webView.removeJavascriptInterface("GameMindArabicTts")
        webView.removeJavascriptInterface("GameMindVoiceCapture")
        webView.stopLoading()
        webView.loadUrl("about:blank")
        webView.destroy()
        // The inference engine is process-wide; do not destroy it when this Activity
        // is recreated. The shared manager remains available to the next Activity.
        super.onDestroy()
    }
}
