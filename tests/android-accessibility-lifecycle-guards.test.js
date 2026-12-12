'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const read = relative => fs.readFileSync(path.join(root, relative), 'utf8');

test('Accessibility service clears the armed target across disconnect and fresh connection', () => {
  const service = read('android/app/src/main/java/ai/gamemind/input/GameMindInputAccessibilityService.kt');
  assert.match(service, /override fun onServiceConnected\(\)[\s\S]*?targetGamePackage = null[\s\S]*?activeService = this/);
  assert.match(service, /override fun onUnbind\(intent: Intent\?\)[\s\S]*?targetGamePackage = null[\s\S]*?activeService = null/);
  assert.match(service, /override fun onRebind\(intent: Intent\?\)[\s\S]*?targetGamePackage = null[\s\S]*?activeService = this/);
  assert.match(service, /override fun onInterrupt\(\)[\s\S]*?disarm\(\)/);
  assert.match(service, /override fun onDestroy\(\)[\s\S]*?targetGamePackage = null[\s\S]*?activeService = null/);
});

test('JavaScript revokes its input gate after Accessibility readiness disappears', () => {
  const page = read('index.html');
  assert.match(page, /let inputReadinessMonitor=null/);
  assert.match(page, /setInterval\(\(\)=>[\s\S]*?isInputReady\?\.\(\)===true[\s\S]*?gameMindInputArmed=false[\s\S]*?setGameInputEnabled\(false\)[\s\S]*?disarmInput\?\.\(\)[\s\S]*?gameplayAgent\?\.stop\?\.\(\)/);
  assert.match(page, /startInputReadinessMonitor\(\)/);
  assert.match(page, /nativeProviderGeneration\+\+/);
  assert.match(page, /generation!==nativeProviderGeneration\|\|provider!==nativeProvider/);
  assert.match(page, /clearInterval\(monitorId\)[\s\S]*?inputReadinessMonitor===monitorId/);
  assert.match(page, /window\.armGameMindInput=\(requestGeneration\)=>\{[\s\S]*?isAgentStartRequestCurrent\?\.\(requestGeneration\)[\s\S]*?isInputReady\?\.\(\)!==true[\s\S]*?getActiveGenshinCalibration\(\)[\s\S]*?setGameInputEnabled\(true\)[\s\S]*?startInputReadinessMonitor\(\)/);
  assert.match(page, /window\.disarmGameMindInput=\(\)=>\{[\s\S]*?stopInputReadinessMonitor\(\)[\s\S]*?setGameInputEnabled\(false\)/);
});

test('native WebView bridge rechecks Accessibility immediately before each touch dispatch', () => {
  const bridge = read('android/app/src/main/java/ai/gamemind/bridge/GameMindJsBridge.kt');
  const tap = bridge.slice(bridge.indexOf('fun tap('), bridge.indexOf('fun swipe('));
  const swipe = bridge.slice(bridge.indexOf('fun swipe('), bridge.indexOf('fun getGestureOutcome('));
  for (const method of [tap, swipe]) {
    assert.match(method, /if \(!isInputReady\(\)\)/);
    assert.match(method, /inputDisarmProvider\(\)/);
    assert.match(method, /return false/);
  }
});

test('MainActivity invalidates delayed start requests and native bridge rejects stale tokens', () => {
  const activity = read('android/app/src/main/java/ai/gamemind/MainActivity.kt');
  const bridge = read('android/app/src/main/java/ai/gamemind/bridge/GameMindJsBridge.kt');
  const page = read('index.html');
  assert.match(activity, /agentStartGeneration\+\+/);
  assert.match(activity, /requestGeneration != agentStartGeneration/);
  assert.match(activity, /agentStartGenerationProvider = \{ agentStartGeneration \}/);
  assert.match(activity, /isAgentStartRequestCurrent\("\+requestGeneration\+"\)/);
  assert.match(bridge, /fun isAgentStartRequestCurrent\(requestGeneration: Long\): Boolean/);
  assert.match(bridge, /agentStartGenerationProvider\(\) == requestGeneration/);
  assert.match(page, /window\.armGameMindInput=\(requestGeneration\)=>[\s\S]*?isAgentStartRequestCurrent\?\.\(requestGeneration\)/);
  assert.match(page, /window\.startGameMindAgent=\(requestGeneration\)=>[\s\S]*?isAgentStartRequestCurrent\?\.\(requestGeneration\)/);
});

test('WebView recreation never restores an armed JavaScript session', () => {
  const activity = read('android/app/src/main/java/ai/gamemind/MainActivity.kt');
  const connect = activity.slice(activity.indexOf('private fun connectJavascriptBridge()'), activity.indexOf('override fun onStop()'));
  const destroy = activity.slice(activity.indexOf('override fun onDestroy()'));
  assert.match(connect, /cancelPendingAgentStart\(\)/);
  assert.match(connect, /GameMindInputAccessibilityService\.disarmActiveService\(\)/);
  assert.match(connect, /jsBridge\?\.close\(\)/);
  assert.match(activity, /webView = WebView\(this\)/);
  assert.doesNotMatch(activity, /webView\.restoreState\(/);
  assert.doesNotMatch(activity, /webView\.saveState\(/);
  assert.match(destroy, /cancelPendingAgentStart\(\)/);
  assert.match(destroy, /GameMindInputAccessibilityService\.disarmActiveService\(\)/);
  assert.match(destroy, /webView\.stopLoading\(\)[\s\S]*?webView\.loadUrl\("about:blank"\)[\s\S]*?webView\.destroy\(\)/);
});

test('screen capture bindings reject stale Activity callbacks and stop orphaned sessions', () => {
  const activity = read('android/app/src/main/java/ai/gamemind/MainActivity.kt');
  const capture = read('android/app/src/main/java/ai/gamemind/capture/GameMindScreenCaptureService.kt');
  assert.match(activity, /captureBindingGeneration\+\+/);
  assert.match(activity, /bindingGeneration == captureBindingGeneration/);
  assert.match(activity, /captureConnection === this/);
  assert.match(activity, /if \(!activityDestroyed\)/);
  assert.match(activity, /override fun onBindingDied[\s\S]*?invalidateCaptureBinding/);
  assert.match(activity, /override fun onNullBinding[\s\S]*?invalidateCaptureBinding/);
  assert.match(activity, /private fun invalidateCaptureBinding[\s\S]*?GameMindInputAccessibilityService\.disarmActiveService\(\)[\s\S]*?disconnectedService\?\.stopCapture\(\)[\s\S]*?stopService\(Intent\(this, GameMindScreenCaptureService::class\.java\)\)/);
  assert.match(activity, /override fun onDestroy\(\)[\s\S]*?activityDestroyed = true[\s\S]*?captureBindingGeneration\+\+/);
  assert.match(capture, /if \(source !== imageReader\) return@setOnImageAvailableListener/);
  assert.match(capture, /if \(source === imageReader\)[\s\S]*?latestFrame = CapturedFrame/);
  assert.match(capture, /fun stopCapture\(\)[\s\S]*?latestFrame = null/);
  assert.match(capture, /SystemClock\.elapsedRealtime\(\) - frame\.capturedAtMs > MAX_FRAME_AGE_MS/);
});

test('OCR results are discarded when capture or model generation changes', () => {
  const bridge = read('android/app/src/main/java/ai/gamemind/bridge/GameMindJsBridge.kt');
  const activity = read('android/app/src/main/java/ai/gamemind/MainActivity.kt');
  const ocr = bridge.slice(bridge.indexOf('fun recognizeLatestFrame(requestId: String)'), bridge.indexOf('fun installArabicOcrModels'));
  assert.match(bridge, /ocrContextGenerationProvider: \(\) -> Long = \{ -1L \}/);
  assert.match(bridge, /modelContextGenerationProvider: \(\) -> Long = \{ -1L \}/);
  assert.match(activity, /ocrContextGenerationProvider = \{ captureBindingGeneration \}/);
  assert.match(activity, /modelContextGenerationProvider = \{ modelContextGeneration \}/);
  assert.match(ocr, /val contextGeneration = try \{ ocrContextGenerationProvider\(\) \}/);
  assert.match(ocr, /val modelGeneration = try \{ modelContextGenerationProvider\(\) \}/);
  assert.match(ocr, /fun isOcrContextCurrent\(\): Boolean[\s\S]*?ocrContextGenerationProvider\(\) == contextGeneration[\s\S]*?modelContextGenerationProvider\(\) == modelGeneration/);
  assert.match(ocr, /if \(!isOcrContextCurrent\(\) \|\| encoded\.isNullOrBlank\(\) \|\| capturedAtMs == null\)/);
  assert.match(ocr, /val callbackContextCurrent = isOcrContextCurrent\(\)/);
  assert.match(ocr, /if \(!closed\.get\(\) && callbackContextCurrent\)/);
  assert.match(ocr, /\.put\("capturedAtMs", capturedAtMs\)/);
  assert.match(ocr, /if \(!closed\.get\(\) && callbackContextCurrent\) \{\s*rejectOcr\(requestId, "تعذر تحليل نصوص الشاشة"\)/);
});

test('vision inference rejects stale monotonic screen frames before decode and again before inference', () => {
  const bridge = read('android/app/src/main/java/ai/gamemind/bridge/GameMindJsBridge.kt');
  const vision = bridge.slice(bridge.indexOf('fun analyzeLatestFrame(prompt: String, requestId: String)'), bridge.indexOf('private fun resolveVision'));
  assert.match(bridge, /import android\.os\.SystemClock/);
  assert.match(vision, /MAX_VISION_FRAME_AGE_MS/);
  assert.match(vision, /SystemClock\.elapsedRealtime\(\) - captured/);
  assert.match(vision, /age in 0L\.\.MAX_VISION_FRAME_AGE_MS/);
  assert.match(vision, /!isVisionContextCurrent\(\) \|\| encoded\.isNullOrBlank\(\) \|\| !isVisionFrameFresh\(\)/);
  assert.match(vision, /!isVisionContextCurrent\(\) \|\| !isVisionFrameFresh\(\)/);
  assert.match(vision, /check\(isVisionFrameFresh\(\)\)[\s\S]*?engine\.sendImagePrompt/);
});

test('vision inference is bound to one current screen-capture generation', () => {
  const bridge = read('android/app/src/main/java/ai/gamemind/bridge/GameMindJsBridge.kt');
  const activity = read('android/app/src/main/java/ai/gamemind/MainActivity.kt');
  const vision = bridge.slice(bridge.indexOf('fun analyzeLatestFrame(prompt: String, requestId: String)'), bridge.indexOf('private fun resolveVision'));
  assert.match(activity, /ocrFrameSnapshotProvider = \{ captureService\?\.latestFrameSnapshot\(\) \}/);
  assert.match(vision, /val contextGeneration = try \{ ocrContextGenerationProvider\(\) \}/);
  assert.match(vision, /val snapshot = ocrFrameSnapshotProvider\(\)/);
  assert.match(vision, /val capturedAtMs = snapshot\?\.second \?: frameTimestampProvider\(\)/);
  assert.match(vision, /fun isVisionContextCurrent\(\): Boolean[\s\S]*?ocrContextGenerationProvider\(\) == contextGeneration/);
  assert.match(vision, /check\(isVisionContextCurrent\(\)\)[\s\S]*?engine\.sendImagePrompt/);
  assert.match(vision, /if \(isVisionContextCurrent\(\)\) \{\s*resolveVision\(requestId/);
  assert.match(vision, /if \(isVisionContextCurrent\(\)\) \{\s*rejectVision\(requestId/);
  assert.match(vision, /image\.fill\(0\)/);
});

test('queued native vision and OCR callbacks recheck session validity on the WebView thread', () => {
  const bridge = read('android/app/src/main/java/ai/gamemind/bridge/GameMindJsBridge.kt');
  assert.match(bridge, /private fun resolveVision\(id: String, text: String, isCurrent: \(\) -> Boolean/);
  assert.match(bridge, /private fun dispatch\(method: String, payload: String, isCurrent: \(\) -> Boolean/);
  assert.match(bridge, /webView\.post \{[\s\S]*?runCatching\(isCurrent\)\.getOrDefault\(false\)\) return@post/);
  assert.match(bridge, /dispatch\("_resolveOCR", payload\) \{ callbackContextCurrent \}/);
});

test('model and projector replacement invalidate in-flight vision generations', () => {
  const bridge = read('android/app/src/main/java/ai/gamemind/bridge/GameMindJsBridge.kt');
  const activity = read('android/app/src/main/java/ai/gamemind/MainActivity.kt');
  const vision = bridge.slice(bridge.indexOf('fun analyzeLatestFrame(prompt: String, requestId: String)'), bridge.indexOf('private fun resolveVision'));
  assert.match(bridge, /modelContextGenerationProvider: \(\) -> Long = \{ -1L \}/);
  assert.match(activity, /@Volatile private var modelContextGeneration = 0L/);
  assert.match(activity, /loadSelectedModel\(uri: android\.net\.Uri\) \{\s*modelContextGeneration \+= 1L/);
  assert.match(activity, /loadSelectedVisionProjector\(uri: android\.net\.Uri\) \{\s*modelContextGeneration \+= 1L/);
  assert.match(activity, /modelContextGenerationProvider = \{ modelContextGeneration \}/);
  assert.match(vision, /val modelGeneration = try \{ modelContextGenerationProvider\(\) \}/);
  assert.match(vision, /modelContextGenerationProvider\(\) == modelGeneration/);
  assert.match(vision, /resolveVision\(requestId, output\.toString\(\)\) \{ isVisionContextCurrent\(\) \}/);
});

test('model and projector loading share the inference mutex with vision requests', () => {
  const manager = read('android/app/src/main/java/ai/gamemind/model/GameMindModelManager.kt');
  const activity = read('android/app/src/main/java/ai/gamemind/MainActivity.kt');
  const bridge = read('android/app/src/main/java/ai/gamemind/bridge/GameMindJsBridge.kt');
  assert.match(manager, /internal val engineOperationMutex = Mutex\(\)/);
  assert.match(manager, /engineOperationMutex\.withLock \{[\s\S]*?activeEngine\.loadModel/);
  assert.match(manager, /engineOperationMutex\.withLock \{[\s\S]*?activeEngine\.loadVisionProjector/);
  assert.match(activity, /inferenceMutex = modelManager\.engineOperationMutex/);
  assert.match(bridge, /inferenceMutex\.withLock \{[\s\S]*?engine\.sendImagePrompt/);
});

test('process-wide inference engine survives Activity recreation without unsafe teardown', () => {
  const manager = read('android/app/src/main/java/ai/gamemind/model/GameMindModelManager.kt');
  const activity = read('android/app/src/main/java/ai/gamemind/MainActivity.kt');
  const destroy = activity.slice(activity.indexOf('override fun onDestroy()'));
  assert.match(manager, /private var processInstance: GameMindModelManager\? = null/);
  assert.match(manager, /fun getInstance\(context: Context\): GameMindModelManager/);
  assert.match(manager, /engineOperationMutex\.withLock \{[\s\S]*?activeEngine\.cleanUp\(\)/);
  assert.match(destroy, /jsBridge\?\.close\(\)/);
  assert.match(destroy, /The inference engine is process-wide; do not destroy it when this Activity/);
  assert.doesNotMatch(destroy, /modelManager\.[A-Za-z0-9_]*(?:close|dispose|cleanUp|shutdown)\(/i);
  assert.doesNotMatch(destroy, /modelEngine\?\.cleanUp\(/);
});

test('model manager removes abandoned imports but preserves active model and projector files', () => {
  const manager = read('android/app/src/main/java/ai/gamemind/model/GameMindModelManager.kt');
  assert.match(manager, /private fun cleanupAbandonedImports\(directory: File\)/);
  assert.match(manager, /activeModelFile\?\.let \{ runCatching \{ it\.canonicalPath \}\.getOrNull\(\) \}/);
  assert.match(manager, /activeProjectorFile\?\.let \{ runCatching \{ it\.canonicalPath \}\.getOrNull\(\) \}/);
  assert.ok(manager.includes('Regex("(model|mmproj)-[A-Fa-f0-9-]+\\\\.gguf")'));
  assert.match(manager, /canonicalPath != null && canonicalPath !in activeFiles/);
  assert.match(manager, /cleanupAbandonedImports\(modelsDirectory\)[\s\S]*?model-/);
  assert.match(manager, /cleanupAbandonedImports\(modelsDirectory\)[\s\S]*?mmproj-/);
});
test('failed model and projector imports delete their incomplete candidate files', () => {
  const manager = read('android/app/src/main/java/ai/gamemind/model/GameMindModelManager.kt');
  assert.match(manager, /catch \(error: Exception\) \{\s*modelFile\.delete\(\)\s*throw error/);
  assert.match(manager, /catch \(error: Exception\) \{\s*candidate\.delete\(\)\s*throw error/);
});

test('failed projector replacement is never advertised as vision-ready', () => {
  const manager = read('android/app/src/main/java/ai/gamemind/model/GameMindModelManager.kt');
  const activity = read('android/app/src/main/java/ai/gamemind/MainActivity.kt');
  assert.match(manager, /private var projectorReady = false/);
  assert.match(manager, /projectorReady = false[\s\S]*?activeEngine\.loadVisionProjector/);
  assert.match(manager, /activeEngine\.loadVisionProjector\(candidate\.absolutePath\)[\s\S]*?projectorReady = true/);
  assert.match(manager, /activeProjectorFile\?\.takeIf \{ projectorReady && it\.exists\(\) \}/);
  assert.match(activity, /modelManager\.currentVisionProjector\(\) != null/);
});

test('failed model replacement revokes the bridge unless the engine remains ModelReady', () => {
  const activity = read('android/app/src/main/java/ai/gamemind/MainActivity.kt');
  const block = activity.slice(activity.indexOf('private fun loadSelectedModel'), activity.indexOf('private fun loadSelectedVisionProjector'));
  assert.match(block, /currentEngine\(\)\?\.takeIf \{[\s\S]*?InferenceEngine\.State\.ModelReady/);
  assert.match(block, /modelEngine = stillReadyEngine/);
  assert.match(block, /if \(stillReadyEngine == null\)[\s\S]*?jsBridge\?\.close\(\)[\s\S]*?removeJavascriptInterface\("GameMindAndroid"\)/);
  assert.match(block, /else[\s\S]*?النموذج السابق ما زال جاهزاً[\s\S]*?connectJavascriptBridge\(\)/);
});

test('Activity recreation only restores a model bridge for a live ModelReady engine', () => {
  const activity = read('android/app/src/main/java/ai/gamemind/MainActivity.kt');
  const startup = activity.slice(activity.indexOf('override fun onCreate'), activity.indexOf('val root = LinearLayout'));
  assert.match(startup, /modelManager = GameMindModelManager\.getInstance\(applicationContext\)/);
  assert.match(startup, /modelEngine = modelManager\.currentEngine\(\)\?\.takeIf \{[\s\S]*?it\.state\.value is InferenceEngine\.State\.ModelReady/);
  assert.doesNotMatch(startup, /modelEngine = modelManager\.currentEngine\(\)\s*$/m);
});


test('JavaScript bridge reconnect rejects destroyed Activities and stale model engines', () => {
  const activity = read('android/app/src/main/java/ai/gamemind/MainActivity.kt');
  const connect = activity.slice(activity.indexOf('private fun connectJavascriptBridge()'), activity.indexOf('override fun onStop()'));
  assert.match(connect, /activityDestroyed \|\| isFinishing \|\| isDestroyed \|\| !pageReady/);
  assert.match(connect, /modelManager\.currentEngine\(\) !== engine/);
  assert.match(connect, /engine\.state\.value !is InferenceEngine\.State\.ModelReady/);
  assert.match(connect, /jsBridge\?\.close\(\)[\s\S]*?removeJavascriptInterface\("GameMindAndroid"\)[\s\S]*?modelEngine = null/);
  assert.match(activity, /if \(activityDestroyed \|\| view !== webView\) return[\s\S]*?pageReady =/);
});


test('Arabic OCR installation stops on stale model generations before publishing files or backend', () => {
  const bridge = read('android/app/src/main/java/ai/gamemind/bridge/GameMindJsBridge.kt');
  const installer = read('android/app/src/main/java/ai/gamemind/ocr/ArabicOcrModelInstaller.kt');
  const install = bridge.slice(bridge.indexOf('fun installArabicOcrModels(requestId: String)'), bridge.indexOf('private fun rejectArabicOcrInstall'));
  assert.match(install, /val modelGeneration = try \{ modelContextGenerationProvider\(\) \}/);
  assert.match(install, /fun isInstallContextCurrent\(\): Boolean[\s\S]*?modelContextGenerationProvider\(\) == modelGeneration/);
  assert.match(install, /ArabicOcrModelInstaller\.install\(webView\.context, ::isInstallContextCurrent\)/);
  assert.match(install, /check\(isInstallContextCurrent\(\)\)[\s\S]*?ArabicOcrModelCompatibility\.inspect/);
  assert.match(install, /check\(isInstallContextCurrent\(\)\)[\s\S]*?registerOcrBackend/);
  assert.match(install, /dispatch\("_resolveArabicOcrInstall", payload, ::isInstallContextCurrent\)/);
  assert.match(install, /if \(backendRegistered\) arabicBackend\?\.let\(::unregisterOcrBackend\)/);
  assert.match(bridge, /private fun unregisterOcrBackend\(backend: GameMindOcrBackend\)/);
  assert.match(install, /if \(isInstallContextCurrent\(\)\)[\s\S]*?rejectArabicOcrInstall/);
  assert.match(install, /catch \(_:\s*Exception\)[\s\S]*?if \(backendRegistered\) arabicBackend\?\.let\(::unregisterOcrBackend\)[\s\S]*?if \(isInstallContextCurrent\(\)\)/);
  assert.match(installer, /isCurrent: \(\) -> Boolean = \{ true \}/);
  assert.match(installer, /suspend fun ensureCurrent\(\)[\s\S]*?currentCoroutineContext\(\)\.ensureActive\(\)[\s\S]*?check\(isCurrent\(\)\)/);
  assert.match(installer, /ensureCurrent: suspend \(\) -> Unit/);
  assert.match(installer, /installArtifact\(directory, detector, ::ensureCurrent\)/);
  assert.match(installer, /installArtifact\(directory, arabicRecognizer, ::ensureCurrent\)/);
  assert.match(installer, /installArtifact\(directory, recognizerConfig, ::ensureCurrent\)/);
  assert.match(installer, /ensureCurrent\(\)\s*\n\s*val count = input\.read\(buffer\)/);
  assert.match(installer, /ensureCurrent\(\)\s*\n\s*Files\.move\(/);
});


test('OCR backend replacement and bridge close defer disposal until active recognition releases its lease', () => {
  const bridge = read('android/app/src/main/java/ai/gamemind/bridge/GameMindJsBridge.kt');
  const acquire = bridge.slice(bridge.indexOf('private fun acquireActiveOcrBackend'), bridge.indexOf('private fun releaseOcrBackend'));
  const release = bridge.slice(bridge.indexOf('private fun releaseOcrBackend'), bridge.indexOf('private fun retireOcrBackend'));
  const retire = bridge.slice(bridge.indexOf('private fun retireOcrBackend'), bridge.indexOf('private fun unregisterOcrBackend'));
  const recognize = bridge.slice(bridge.indexOf('fun recognizeLatestFrame(requestId: String)'), bridge.indexOf('fun installArabicOcrModels'));
  const close = bridge.slice(bridge.indexOf('fun close()'), bridge.indexOf('companion object'));
  assert.match(acquire, /synchronized\(ocrLifecycleLock\)[\s\S]*?activeOcrCalls\[backend\] = \(activeOcrCalls\[backend\] \?: 0\) \+ 1/);
  assert.match(release, /activeOcrCalls\[backend\] \?: return@synchronized false/);
  assert.match(release, /if \(shouldClose\) backend\.close\(\)/);
  assert.match(retire, /retiredOcrBackends\.add\(backend\)[\s\S]*?\(activeOcrCalls\[backend\] \?: 0\) == 0/);
  assert.match(recognize, /val selectedBackend = acquireActiveOcrBackend\(\)/);
  assert.match(recognize, /val completion = AtomicBoolean\(false\)/);
  assert.match(recognize, /if \(completion\.compareAndSet\(false, true\)\) releaseOcrBackend\(selectedBackend\)/);
  assert.match(recognize, /onSuccess = \{ result ->[\s\S]*?finally \{\s*finishOcr\(\)/);
  assert.match(recognize, /onFailure = \{\s*finishOcr\(\)/);
  assert.match(close, /retiredOcrBackends\.addAll\(backends\)[\s\S]*?backends\.filter \{ \(activeOcrCalls\[it\] \?: 0\) == 0 \}/);
  assert.match(close, /backendsToClose\.forEach \{ it\.close\(\) \}/);
});


test('OCR requests are rejected when no backend is available instead of remaining pending', () => {
  const bridge = read('android/app/src/main/java/ai/gamemind/bridge/GameMindJsBridge.kt');
  const recognize = bridge.slice(bridge.indexOf('fun recognizeLatestFrame(requestId: String)'), bridge.indexOf('fun installArabicOcrModels'));
  assert.match(recognize, /val selectedBackend = acquireActiveOcrBackend\(\)/);
  assert.match(recognize, /if \(selectedBackend == null\) \{[\s\S]*?recycle\(\)[\s\S]*?rejectOcr\(requestId, "محرك OCR غير متاح حالياً"\) \{ isOcrContextCurrent\(\) \}[\s\S]*?return/);
  assert.match(recognize, /val completion = AtomicBoolean\(false\)/);
  assert.match(recognize, /if \(completion\.compareAndSet\(false, true\)\) releaseOcrBackend\(selectedBackend\)/);
});
