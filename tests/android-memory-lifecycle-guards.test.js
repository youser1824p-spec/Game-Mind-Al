'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const read = relative => fs.readFileSync(path.join(root, relative), 'utf8');

test('screen OCR backends release their input bitmap after asynchronous completion', () => {
  const mlKit = read('android/app/src/main/java/ai/gamemind/bridge/GameMindOcrBackend.kt');
  const paddle = read('android/app/src/main/java/ai/gamemind/bridge/PaddleArabicOcrBackend.kt');

  assert.match(mlKit, /\.addOnCompleteListener\s*\{[\s\S]*?if \(!bitmap\.isRecycled\) bitmap\.recycle\(\)/);
  assert.match(paddle, /finally\s*\{\s*if \(!bitmap\.isRecycled\) bitmap\.recycle\(\)\s*\}/);
  assert.match(paddle, /job\.invokeOnCompletion\s*\{[\s\S]*?bitmap\.recycle\(\)/);
});

test('vision image bytes are cleared after inference and if a queued job is cancelled', () => {
  const bridge = read('android/app/src/main/java/ai/gamemind/bridge/GameMindJsBridge.kt');
  const analyzeStart = bridge.indexOf('fun analyzeLatestFrame(');
  const analyzeEnd = bridge.indexOf('private fun decodeOcrBitmap', analyzeStart);
  const analyze = bridge.slice(analyzeStart, analyzeEnd);

  assert.match(analyze, /finally\s*\{\s*image\.fill\(0\)\s*\}/);
  assert.match(analyze, /job\.invokeOnCompletion\s*\{\s*image\.fill\(0\)/);
  assert.match(analyze, /image\.size > MAX_IMAGE_BYTES/);
});

test('native vision and model resources are released in dependency order', () => {
  const patch = read('scripts/apply-llama-mtmd-patch.sh');
  const cleanup = patch.indexOf('if (g_mtmd_ctx) { mtmd_free(g_mtmd_ctx); g_mtmd_ctx = nullptr; }');
  const context = patch.indexOf('if (g_context) { llama_free(g_context); g_context = nullptr; }', cleanup);
  const model = patch.indexOf('if (g_model) { llama_model_free(g_model); g_model = nullptr; }', context);

  assert.ok(cleanup >= 0 && context > cleanup && model > context);
});

test('model and projector files are retained until replacement loads successfully', () => {
  const manager = read('android/app/src/main/java/ai/gamemind/model/GameMindModelManager.kt');
  const modelLoad = manager.indexOf('activeEngine.loadModel(modelFile.absolutePath)');
  const oldModelDelete = manager.indexOf('activeModelFile?.takeIf { it != modelFile }?.delete()', modelLoad);
  const projectorLoad = manager.indexOf('activeEngine.loadVisionProjector(candidate.absolutePath)');
  const oldProjectorDelete = manager.indexOf('activeProjectorFile?.takeIf { it != candidate }?.delete()', projectorLoad);

  assert.ok(modelLoad >= 0 && oldModelDelete > modelLoad);
  assert.ok(projectorLoad >= 0 && oldProjectorDelete > projectorLoad);
});
