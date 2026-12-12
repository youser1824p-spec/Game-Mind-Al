'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

const read = path => fs.readFileSync(require.resolve(path), 'utf8');

test('Android OCR captures an atomic JPEG and monotonic timestamp pair', () => {
  const capture = read('../android/app/src/main/java/ai/gamemind/capture/GameMindScreenCaptureService.kt');
  const bridge = read('../android/app/src/main/java/ai/gamemind/bridge/GameMindJsBridge.kt');
  const activity = read('../android/app/src/main/java/ai/gamemind/MainActivity.kt');

  assert.match(capture, /fun latestFrameSnapshot\(\): Pair<String, Long>\?/);
  assert.match(capture, /Base64\.encodeToString\(frame\.jpeg, Base64\.NO_WRAP\) to frame\.capturedAtMs/);
  assert.match(bridge, /ocrFrameSnapshotProvider: \(\) -> Pair<String, Long>\?/);
  assert.match(bridge, /\.put\("capturedAtMs", capturedAtMs\)/);
  assert.match(activity, /ocrFrameSnapshotProvider = \{ captureService\?\.latestFrameSnapshot\(\) \}/);
});


test('screen capture throttles JPEG encoding and resets the throttle when capture geometry changes', () => {
  const capture = read('../android/app/src/main/java/ai/gamemind/capture/GameMindScreenCaptureService.kt');
  assert.match(capture, /private const val MIN_FRAME_INTERVAL_MS = 100L/);
  assert.match(capture, /captureStartedAtMs - lastFrameEncodeAtMs < MIN_FRAME_INTERVAL_MS/);
  assert.match(capture, /lastFrameEncodeAtMs = capturedAtMs/);
  assert.match(capture, /lastFrameEncodeAtMs = 0L/);
  assert.match(capture, /source === imageReader/);
  assert.match(capture, /source\.acquireLatestImage\(\)/);
});

test('screen capture refuses stale frames and clears snapshots when capture stops', () => {
  const capture = read('../android/app/src/main/java/ai/gamemind/capture/GameMindScreenCaptureService.kt');
  assert.match(capture, /SystemClock\.elapsedRealtime\(\) - frame\.capturedAtMs > MAX_FRAME_AGE_MS/);
  assert.match(capture, /private const val MAX_FRAME_AGE_MS = 2_000L/);
  assert.match(capture, /fun stopCapture\(\) \{\s*latestFrame = null/);
});
