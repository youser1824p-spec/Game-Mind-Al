'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const bridge = fs.readFileSync(
  path.join(root, 'android/app/src/main/java/ai/gamemind/bridge/GameMindJsBridge.kt'),
  'utf8'
);

test('local vision rejects oversized decoded frames before native image inference', () => {
  assert.ok(bridge.includes('inJustDecodeBounds = true'));
  assert.ok(bridge.includes('MAX_VISION_IMAGE_DIMENSION = 8192'));
  assert.ok(bridge.includes('MAX_VISION_IMAGE_PIXELS = 16L * 1024L * 1024L'));
  assert.ok(bridge.includes('imageBounds.outWidth.toLong() * imageBounds.outHeight.toLong()'));
});

test('local vision clears the copied image bytes on normal completion and launch cancellation', () => {
  assert.ok(bridge.includes('finally {\n                image.fill(0)'));
  assert.ok(bridge.includes('job.invokeOnCompletion {\n            image.fill(0)'));
  assert.ok(bridge.includes('synchronized(activeJobs) { activeJobs.add(job) }'));
  assert.ok(bridge.includes('synchronized(activeJobs) { activeJobs.remove(job) }'));
});

test('vision inference remains serialized with text inference', () => {
  assert.ok(bridge.includes('inferenceMutex.withLock {'));
  assert.ok(bridge.includes('engine.sendImagePrompt(prompt, image).collect'));
  assert.ok(bridge.includes('engine.sendUserPrompt'));
});

test('native vision bridge fails closed before decoding and again before inference', () => {
  const entry = bridge.indexOf('fun analyzeLatestFrame(prompt: String, requestId: String)');
  const earlyGuard = bridge.indexOf('if (!isVisionProjectorReady())', entry);
  const decode = bridge.indexOf('BitmapFactory.decodeByteArray', entry);
  const lock = bridge.indexOf('inferenceMutex.withLock {', decode);
  const lateGuard = bridge.indexOf('check(isVisionProjectorReady())', lock);
  const inference = bridge.indexOf('engine.sendImagePrompt(prompt, image)', lateGuard);

  assert.ok(entry >= 0 && earlyGuard > entry && decode > earlyGuard);
  assert.ok(lock > decode && lateGuard > lock && inference > lateGuard);
  assert.ok(bridge.includes('الرؤية غير جاهزة: حمّل نموذج الرؤية mmproj المتوافق أولاً'));
});

const mtmdPatch = fs.readFileSync(
  path.join(root, 'scripts/apply-llama-mtmd-patch.sh'),
  'utf8'
);

test('pinned Android runtime patch adds the real mtmd API and rejects incompatible projectors', () => {
  assert.ok(mtmdPatch.includes('EXPECTED_REV="d4adfb478e8f217a971686ed37a8cedd7c9cc7dd"'));
  assert.ok(mtmdPatch.includes('-DLLAMA_BUILD_MTMD=ON'));
  assert.ok(mtmdPatch.includes('fun sendImagePrompt(message: String, image: ByteArray'));
  assert.ok(mtmdPatch.includes('suspend fun loadVisionProjector(pathToProjector: String)'));
  assert.ok(mtmdPatch.includes('mtmd_support_vision(candidate)'));
  assert.ok(mtmdPatch.includes('if (g_mtmd_ctx) mtmd_free(g_mtmd_ctx)'));
});

test('native image path bounds JNI input and releases image-processing resources', () => {
  assert.ok(mtmdPatch.includes('image_size > 8 * 1024 * 1024'));
  assert.ok(mtmdPatch.includes('n_predict > 2048'));
  assert.ok(mtmdPatch.includes('mtmd_helper_bitmap_init_from_buf'));
  assert.ok(mtmdPatch.includes('env->ReleaseByteArrayElements(jimage_bytes, image_bytes, JNI_ABORT)'));
  assert.ok(mtmdPatch.includes('mtmd_tokenize(g_mtmd_ctx, chunks, &input_text, bitmaps, 1)'));
  assert.ok(mtmdPatch.includes('mtmd_helper_eval_chunks'));
  assert.ok(mtmdPatch.includes('mtmd_input_chunks_free(chunks)'));
  assert.ok(mtmdPatch.includes('mtmd_bitmap_free(bitmap_wrapper.bitmap)'));
  assert.ok(mtmdPatch.includes('if (bitmap_wrapper.video_ctx) mtmd_helper_video_free(bitmap_wrapper.video_ctx)'));
  assert.ok(mtmdPatch.includes('if (g_mtmd_ctx) { mtmd_free(g_mtmd_ctx); g_mtmd_ctx = nullptr; }'));
});


const capture = fs.readFileSync(
  path.join(root, 'android/app/src/main/java/ai/gamemind/capture/GameMindScreenCaptureService.kt'),
  'utf8'
);

test('screen capture expires stalled frames instead of exposing stale gameplay observations', () => {
  assert.ok(capture.includes('data class CapturedFrame(val jpeg: ByteArray, val capturedAtMs: Long)'));
  assert.ok(capture.includes('SystemClock.elapsedRealtime()'));
  assert.ok(capture.includes('MAX_FRAME_AGE_MS = 2_000L'));
  assert.ok(capture.includes('SystemClock.elapsedRealtime() - frame.capturedAtMs > MAX_FRAME_AGE_MS'));
});

test('screen rotation invalidates the old frame before replacing the image reader', () => {
  const resize = capture.indexOf('private fun resizeCapture(');
  const invalidation = capture.indexOf('latestFrame = null', resize);
  const replacement = capture.indexOf('createImageReader(safeWidth, safeHeight)', resize);
  assert.ok(resize >= 0 && invalidation > resize && replacement > invalidation);
  const resetTimestamp = capture.indexOf('lastFrameEncodeAtMs = 0L', invalidation);
  const invalidateReader = capture.indexOf('imageReader = null', resetTimestamp);
  const replacementFailure = capture.indexOf('} catch (_: Exception) {', replacement);
  const failureEnd = capture.indexOf('\n        }', replacementFailure);
  const failure = capture.slice(replacementFailure, failureEnd);
  assert.ok(resetTimestamp > invalidation && invalidateReader > resetTimestamp);
  assert.ok(replacementFailure > replacement);
  assert.ok(failure.includes('disarmActiveService()'));
  assert.ok(failure.includes('previous?.close()'));
  assert.ok(failure.includes('stopCapture()'));
});

const appIndex = fs.readFileSync(path.join(root, 'index.html'), 'utf8');

test('goal completion verifier binds accessibility and OCR evidence to one capture generation', () => {
  const start = appIndex.indexOf('verifyGoalCompletion:async ({goal,observation})=>');
  const end = appIndex.indexOf('\n          }', start);
  const verifier = appIndex.slice(start, end);
  assert.ok(start >= 0 && end > start);
  assert.ok(verifier.includes('observation.captureGeneration'));
  assert.ok(verifier.includes('generationBefore!==generationAfter'));
  assert.ok(verifier.includes('generationAfter!==observation.captureGeneration'));
});
