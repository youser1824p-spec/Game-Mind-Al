'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const activity = fs.readFileSync(
  path.join(__dirname, '../android/app/src/main/java/ai/gamemind/MainActivity.kt'),
  'utf8'
);

const bridge = fs.readFileSync(
  path.join(__dirname, '../android/app/src/main/java/ai/gamemind/bridge/GameMindJsBridge.kt'),
  'utf8'
);

test('replacing the text model awaits agent shutdown and disarms input before loading', () => {
  const helperStart = activity.indexOf('private suspend fun stopAgentAndAwait()');
  const modelStart = activity.indexOf('private fun loadSelectedModel(uri: android.net.Uri)');
  const helper = activity.slice(helperStart, modelStart);
  const modelEnd = activity.indexOf('private fun loadSelectedVisionProjector', modelStart);
  const body = activity.slice(modelStart, modelEnd);

  const cancelPending = helper.indexOf('cancelPendingAgentStart()');
  const disarm = helper.indexOf('GameMindInputAccessibilityService.disarmActiveService()');
  const stopAgent = helper.indexOf('window.stopGameMindAgent');
  const awaitStop = body.indexOf('stopAgentAndAwait()');
  const load = body.indexOf('modelManager.loadFromUri(uri)');

  assert.ok(helperStart >= 0 && modelStart > helperStart && modelEnd > modelStart);
  assert.ok(cancelPending >= 0 && disarm > cancelPending && stopAgent > disarm);
  assert.ok(awaitStop >= 0 && load > awaitStop);
});

test('replacing the vision projector also awaits agent shutdown before loading', () => {
  const helperStart = activity.indexOf('private suspend fun stopAgentAndAwait()');
  const visionStart = activity.indexOf('private fun loadSelectedVisionProjector(uri: android.net.Uri)');
  const visionEnd = activity.indexOf('private fun connectJavascriptBridge()', visionStart);
  const helper = activity.slice(helperStart, visionStart);
  const body = activity.slice(visionStart, visionEnd);

  const cancelPending = helper.indexOf('cancelPendingAgentStart()');
  const disarm = helper.indexOf('GameMindInputAccessibilityService.disarmActiveService()');
  const stopAgent = helper.indexOf('window.stopGameMindAgent');
  const awaitStop = body.indexOf('stopAgentAndAwait()');
  const load = body.indexOf('modelManager.loadVisionProjectorFromUri(uri)');

  assert.ok(helperStart >= 0 && visionStart > helperStart && visionEnd > visionStart);
  assert.ok(cancelPending >= 0 && disarm > cancelPending && stopAgent > disarm);
  assert.ok(awaitStop >= 0 && load > awaitStop);
});

test('serializes text-model and vision-projector replacement through one engine mutex', () => {
  const mutexDeclaration = activity.indexOf('private val engineChangeMutex = Mutex()');
  const modelStart = activity.indexOf('private fun loadSelectedModel(uri: android.net.Uri)');
  const visionStart = activity.indexOf('private fun loadSelectedVisionProjector(uri: android.net.Uri)');
  const modelEnd = activity.indexOf('private fun loadSelectedVisionProjector', modelStart);
  const visionEnd = activity.indexOf('private fun connectJavascriptBridge()', visionStart);
  const modelBody = activity.slice(modelStart, modelEnd);
  const visionBody = activity.slice(visionStart, visionEnd);

  assert.ok(mutexDeclaration >= 0);
  assert.match(modelBody, /engineChangeMutex\.withLock/);
  assert.match(visionBody, /engineChangeMutex\.withLock/);
});

test('closing the native JavaScript bridge revokes the Android input grant', () => {
  const closeStart = bridge.indexOf('    fun close() {');
  const closeEnd = bridge.indexOf('\n    companion object {', closeStart);
  const closeBody = bridge.slice(closeStart, closeEnd);
  const idempotentClose = closeBody.indexOf('closed.compareAndSet(false, true)');
  const revokeInput = closeBody.indexOf('inputDisarmProvider()');
  const retireBackends = closeBody.indexOf('synchronized(ocrLifecycleLock)');

  assert.ok(closeStart >= 0 && closeEnd > closeStart);
  assert.ok(idempotentClose >= 0 && revokeInput > idempotentClose);
  assert.ok(retireBackends > revokeInput);
});
