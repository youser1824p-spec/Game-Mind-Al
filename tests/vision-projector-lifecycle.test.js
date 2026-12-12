'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const manager = fs.readFileSync(
  path.join(root, 'android/app/src/main/java/ai/gamemind/model/GameMindModelManager.kt'),
  'utf8'
);
const activity = fs.readFileSync(
  path.join(root, 'android/app/src/main/java/ai/gamemind/MainActivity.kt'),
  'utf8'
);
const mtmdPatch = fs.readFileSync(
  path.join(root, 'scripts/apply-llama-mtmd-patch.sh'),
  'utf8'
);
const capture = fs.readFileSync(
  path.join(root, 'android/app/src/main/java/ai/gamemind/capture/GameMindScreenCaptureService.kt'),
  'utf8'
);
const bridge = fs.readFileSync(
  path.join(root, 'android/app/src/main/java/ai/gamemind/bridge/GameMindJsBridge.kt'),
  'utf8'
);

test('loading a new text model invalidates the previously loaded projector', () => {
  const loadModel = manager.indexOf('activeEngine.loadModel(modelFile.absolutePath)');
  const deleteProjector = manager.indexOf('activeProjectorFile?.delete()', loadModel);
  const clearProjector = manager.indexOf('activeProjectorFile = null', deleteProjector);

  assert.ok(loadModel >= 0 && deleteProjector > loadModel && clearProjector > deleteProjector);
});

test('projector is marked active only after native loading succeeds', () => {
  const loadFunction = manager.indexOf('suspend fun loadVisionProjectorFromUri');
  const readyGuard = manager.indexOf('activeEngine.state.value is InferenceEngine.State.ModelReady', loadFunction);
  const ggufCheck = manager.indexOf('magic.contentEquals(GGUF_MAGIC)', readyGuard);
  const nativeLoad = manager.indexOf('activeEngine.loadVisionProjector(candidate.absolutePath)', ggufCheck);
  const activateFile = manager.indexOf('activeProjectorFile = candidate', nativeLoad);
  const failureCleanup = manager.indexOf('candidate.delete()', activateFile);

  assert.ok(loadFunction >= 0 && readyGuard > loadFunction);
  assert.ok(ggufCheck > readyGuard && nativeLoad > ggufCheck);
  assert.ok(activateFile > nativeLoad && failureCleanup > activateFile);
  assert.ok(manager.includes('fun currentVisionProjector(): File? =\n        activeProjectorFile?.takeIf { projectorReady && it.exists() }'));
});

test('the JavaScript bridge requires both a ready text model and an existing projector', () => {
  const providerStart = activity.indexOf('visionReadyProvider = {');
  const providerEnd = activity.indexOf('},', providerStart);

  assert.ok(providerStart >= 0 && providerEnd > providerStart);
  const provider = activity.slice(providerStart, providerEnd);
  assert.ok(provider.includes('InferenceEngine.State.ModelReady'));
  assert.ok(provider.includes('modelManager.currentVisionProjector() != null'));
});

test('native cleanup releases the mtmd context before releasing the model', () => {
  const cleanup = mtmdPatch.indexOf('if (g_mtmd_ctx) { mtmd_free(g_mtmd_ctx); g_mtmd_ctx = nullptr; }');
  const modelFree = mtmdPatch.indexOf('if (g_model) { llama_model_free(g_model); g_model = nullptr; }', cleanup);

  assert.ok(cleanup >= 0 && modelFree > cleanup);
  assert.ok(mtmdPatch.includes('if (!candidate || !mtmd_support_vision(candidate))'));
  assert.ok(mtmdPatch.includes('if (g_mtmd_ctx) mtmd_free(g_mtmd_ctx);'));
});

test('model and projector loading share the native inference mutex', () => {
  const bridge = fs.readFileSync(
    path.join(root, 'android/app/src/main/java/ai/gamemind/bridge/GameMindJsBridge.kt'),
    'utf8'
  );
  const managerMutex = manager.indexOf('internal val engineOperationMutex = Mutex()');
  const modelLoadLock = manager.indexOf('engineOperationMutex.withLock {');
  const projectorLoadLock = manager.indexOf('engineOperationMutex.withLock {', modelLoadLock + 1);
  const bridgeMutexParameter = bridge.indexOf('private val inferenceMutex: Mutex = Mutex()');
  const activityBridge = activity.indexOf('inferenceMutex = modelManager.engineOperationMutex');

  assert.ok(managerMutex >= 0);
  assert.ok(modelLoadLock > managerMutex && projectorLoadLock > modelLoadLock);
  assert.ok(bridgeMutexParameter >= 0);
  assert.ok(activityBridge >= 0);
  assert.ok(bridge.includes('inferenceMutex.withLock {'));
});

test('the shared engine lock covers native model replacement and projector activation', () => {
  const modelLock = manager.indexOf('engineOperationMutex.withLock {');
  const nativeModelLoad = manager.indexOf('activeEngine.loadModel(modelFile.absolutePath)', modelLock);
  const clearOldProjector = manager.indexOf('activeProjectorFile = null', nativeModelLoad);
  const projectorLock = manager.indexOf('engineOperationMutex.withLock {', modelLock + 1);
  const nativeProjectorLoad = manager.indexOf(
    'activeEngine.loadVisionProjector(candidate.absolutePath)',
    projectorLock
  );
  const activateProjector = manager.indexOf('activeProjectorFile = candidate', nativeProjectorLoad);

  assert.ok(modelLock >= 0 && nativeModelLoad > modelLock && clearOldProjector > nativeModelLoad);
  assert.ok(projectorLock > clearOldProjector);
  assert.ok(nativeProjectorLoad > projectorLock && activateProjector > nativeProjectorLoad);
});

test('vision readiness is checked against the exact engine instance used by the bridge', () => {
  const providerStart = activity.indexOf('visionReadyProvider = {');
  const providerEnd = activity.indexOf('},', providerStart);
  const provider = activity.slice(providerStart, providerEnd);

  assert.ok(provider.includes('modelManager.currentEngine() === engine'));
  assert.ok(provider.includes('engine.state.value is InferenceEngine.State.ModelReady'));
  assert.ok(provider.includes('modelManager.currentVisionProjector() != null'));
});

test('screen capture ignores queued callbacks from a replaced ImageReader', () => {
  const capture = fs.readFileSync(
    path.join(root, 'android/app/src/main/java/ai/gamemind/capture/GameMindScreenCaptureService.kt'),
    'utf8'
  );
  const listener = capture.indexOf('reader.setOnImageAvailableListener({ source ->');
  const acquire = capture.indexOf('source.acquireLatestImage()', listener);
  const publish = capture.indexOf('latestFrame = CapturedFrame', acquire);
  const publishGuard = capture.lastIndexOf('if (source === imageReader)', publish);
  const resize = capture.indexOf('private fun resizeCapture(');
  const clearOldFrame = capture.indexOf('latestFrame = null', resize);

  assert.ok(listener >= 0 && acquire > listener);
  assert.ok(capture.indexOf('if (source !== imageReader)', listener) < acquire);
  assert.ok(publishGuard > acquire && publish > publishGuard);
  assert.ok(resize >= 0 && clearOldFrame > resize);
});


test('screen projection loss immediately revokes game input and stops the agent', () => {
  const capture = fs.readFileSync(
    path.join(root, 'android/app/src/main/java/ai/gamemind/capture/GameMindScreenCaptureService.kt'),
    'utf8'
  );
  const projectionStop = capture.indexOf('override fun onStop()');
  const projectionCleanup = capture.indexOf('projection = null', projectionStop);
  assert.ok(projectionStop >= 0);
  assert.ok(capture.indexOf('GameMindInputAccessibilityService.disarmActiveService()', projectionStop) < projectionCleanup);

  const disconnect = activity.indexOf('override fun onServiceDisconnected');
  const disconnectEnd = activity.indexOf('\n            }', disconnect);
  const disconnectBlock = activity.slice(disconnect, disconnectEnd);
  const invalidationStart = activity.indexOf('private fun invalidateCaptureBinding', disconnectEnd);
  const invalidationEnd = activity.indexOf('\n    }', invalidationStart);
  const invalidationBlock = activity.slice(invalidationStart, invalidationEnd);
  assert.ok(disconnectBlock.includes('invalidateCaptureBinding(this,'));
  assert.ok(invalidationStart > disconnect);
  assert.ok(invalidationBlock.includes('GameMindInputAccessibilityService.disarmActiveService()'));
  assert.ok(invalidationBlock.includes('window.stopGameMindAgent && window.stopGameMindAgent()'));
  assert.ok(invalidationBlock.indexOf('disarmActiveService()') < invalidationBlock.indexOf('window.stopGameMindAgent'));
});

test('failed screen projection startup revokes any previously armed input', () => {
  const capture = fs.readFileSync(
    path.join(root, 'android/app/src/main/java/ai/gamemind/capture/GameMindScreenCaptureService.kt'),
    'utf8'
  );
  const invalidResult = capture.indexOf('if (resultData == null || resultCode != Activity.RESULT_OK)');
  const invalidStop = capture.indexOf('stopCapture()', invalidResult);
  const startupCatch = capture.indexOf('} catch (_: Exception) {', invalidStop);
  assert.ok(invalidResult >= 0);
  assert.ok(capture.indexOf('GameMindInputAccessibilityService.disarmActiveService()', invalidResult) < invalidStop);
  assert.ok(startupCatch > invalidStop);
  assert.ok(capture.indexOf('GameMindInputAccessibilityService.disarmActiveService()', startupCatch) > startupCatch);
});


test('manual capture stop revokes native input before releasing the capture frame', () => {
  const stopStart = activity.indexOf('private fun stopScreenCapture()');
  const stopEnd = activity.indexOf('\n    }', stopStart);
  const stopBlock = activity.slice(stopStart, stopEnd);
  assert.ok(stopStart >= 0);
  assert.ok(stopBlock.indexOf('GameMindInputAccessibilityService.disarmActiveService()') >= 0);
  assert.ok(stopBlock.indexOf('disarmActiveService()') < stopBlock.indexOf('captureService?.stopCapture()'));
  assert.ok(stopBlock.includes('window.stopGameMindAgent && window.stopGameMindAgent()'));
});

test('capture service teardown disarms gameplay input before releasing resources', () => {
  const destroy = capture.indexOf('override fun onDestroy()');
  const cleanup = capture.indexOf('stopCapture()', destroy);
  assert.ok(destroy >= 0);
  assert.ok(capture.indexOf('GameMindInputAccessibilityService.disarmActiveService()', destroy) < cleanup);
});


test('screen resize invalidates the old reader and stops capture if replacement fails', () => {
  const capture = fs.readFileSync(
    path.join(root, 'android/app/src/main/java/ai/gamemind/capture/GameMindScreenCaptureService.kt'),
    'utf8'
  );
  const resize = capture.indexOf('private fun resizeCapture(');
  const createReplacement = capture.indexOf('createImageReader(safeWidth, safeHeight)', resize);
  const invalidateReader = capture.indexOf('imageReader = null', resize);
  const createFailure = capture.indexOf('} catch (_: Exception) {', createReplacement);
  const failureEnd = capture.indexOf('\n        }\n\n        try {', createFailure);
  const failureBlock = capture.slice(createFailure, failureEnd);
  const replaceReader = capture.indexOf('imageReader = replacement', createReplacement);
  const listener = capture.indexOf('reader.setOnImageAvailableListener({ source ->');
  assert.ok(resize >= 0 && invalidateReader > resize && invalidateReader < createReplacement);
  assert.ok(listener >= 0 && capture.indexOf('if (source !== imageReader)', listener) < capture.indexOf('source.acquireLatestImage()', listener));
  assert.ok(createFailure > createReplacement && failureBlock.includes('disarmActiveService()'));
  assert.ok(failureBlock.includes('previous?.close()') && failureBlock.includes('stopCapture()'));
  assert.ok(replaceReader > createReplacement);
});

test('screen resize failure after surface retargeting disarms input and tears capture down', () => {
  const capture = fs.readFileSync(
    path.join(root, 'android/app/src/main/java/ai/gamemind/capture/GameMindScreenCaptureService.kt'),
    'utf8'
  );
  const resize = capture.indexOf('private fun resizeCapture(');
  const surface = capture.indexOf('virtualDisplay?.setSurface(replacement.surface)', resize);
  const catchAfterSurface = capture.indexOf('} catch (_: Exception) {', surface);
  const catchEnd = capture.indexOf('\n        }', catchAfterSurface);
  const failure = capture.slice(catchAfterSurface, catchEnd);
  assert.ok(surface > resize && catchAfterSurface > surface);
  assert.ok(failure.includes('disarmActiveService()'));
  assert.ok(failure.includes('replacement.close()'));
  assert.ok(failure.includes('previous?.close()'));
  assert.ok(failure.includes('stopCapture()'));
});


test('native tap and swipe refuse dispatch when no fresh captured frame exists', () => {
  const bridge = fs.readFileSync(
    path.join(root, 'android/app/src/main/java/ai/gamemind/bridge/GameMindJsBridge.kt'),
    'utf8'
  );
  const tapStart = bridge.indexOf('fun tap(x: Float, y: Float)');
  const tapEnd = bridge.indexOf('\n    }', tapStart);
  const tap = bridge.slice(tapStart, tapEnd);
  const swipeStart = bridge.indexOf('fun swipe(');
  const swipeEnd = bridge.indexOf('\n    }', swipeStart);
  const swipe = bridge.slice(swipeStart, swipeEnd);

  assert.ok(tapStart >= 0 && tap.includes('frameProvider().isNullOrBlank()'));
  assert.ok(tap.indexOf('frameProvider().isNullOrBlank()') < tap.indexOf('tapDispatcher(x, y)'));
  assert.ok(swipeStart >= 0 && swipe.includes('frameProvider().isNullOrBlank()'));
  assert.ok(swipe.indexOf('frameProvider().isNullOrBlank()') < swipe.indexOf('swipeDispatcher('));
});

test('capture resize clears the frame before invalidating the active reader', () => {
  const capture = fs.readFileSync(
    path.join(root, 'android/app/src/main/java/ai/gamemind/capture/GameMindScreenCaptureService.kt'),
    'utf8'
  );
  const resize = capture.indexOf('private fun resizeCapture(');
  const clearFrame = capture.indexOf('latestFrame = null', resize);
  const invalidateReader = capture.indexOf('imageReader = null', resize);
  const createReplacement = capture.indexOf('createImageReader(safeWidth, safeHeight)', resize);
  assert.ok(resize >= 0 && clearFrame > resize);
  assert.ok(invalidateReader > clearFrame);
  assert.ok(createReplacement > invalidateReader);
});


test('display geometry changes disarm gameplay input before reading or resizing capture metrics', () => {
  const capture = fs.readFileSync(
    path.join(root, 'android/app/src/main/java/ai/gamemind/capture/GameMindScreenCaptureService.kt'),
    'utf8'
  );
  const listener = capture.indexOf('override fun onDisplayChanged(displayId: Int)');
  const listenerEnd = capture.indexOf('\n        }', listener);
  const block = capture.slice(listener, listenerEnd);
  const disarm = block.indexOf('GameMindInputAccessibilityService.disarmActiveService()');
  const invalidateFrame = block.indexOf('latestFrame = null');
  const readMetrics = block.indexOf('readDisplayMetrics()');
  const resize = block.indexOf('resizeCapture(');
  assert.ok(listener >= 0 && listenerEnd > listener);
  assert.ok(disarm >= 0 && invalidateFrame > disarm);
  assert.ok(readMetrics > invalidateFrame && resize > readMetrics);
  assert.ok(block.includes('stopCapture()'));
});


test('captured frame monotonic timestamp is exposed through the native JavaScript bridge', () => {
  assert.ok(capture.includes('fun latestFrameCapturedAtMs(): Long?'));
  assert.ok(capture.includes('fun latestFrameCapturedAtMs(): Long? = latestFrameSnapshot()?.second'));
  assert.ok(bridge.includes('fun latestFrameCapturedAtMs(): Long?'));
  assert.ok(bridge.includes('frameTimestampProvider()'));
  assert.ok(activity.includes('frameTimestampProvider = { captureService?.latestFrameCapturedAtMs() }'));
});
