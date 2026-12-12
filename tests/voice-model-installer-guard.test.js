'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const read = relative => fs.readFileSync(path.join(root, relative), 'utf8');

test('voice model artifacts are pinned to immutable revisions with SHA-256 digests', () => {
  const installer = read('android/app/src/main/java/ai/gamemind/voice/ArabicVoiceModelInstaller.kt');
  assert.match(installer, /MOONSHINE_REVISION = "[a-f0-9]{40}"/);
  assert.match(installer, /NABRA_REVISION = "[a-f0-9]{40}"/);
  const hashes = [...installer.matchAll(/sha256 = "([a-f0-9]{64})"/g)];
  assert.ok(hashes.length >= 9, 'expected pinned hashes for model, token, and license artifacts');
  assert.ok(hashes.every(match => /^[a-f0-9]{64}$/.test(match[1])));
});

test('staging copies retain the configured free-space reserve and remove verified duplicates', () => {
  const installer = read('android/app/src/main/java/ai/gamemind/voice/ArabicVoiceModelInstaller.kt');
  assert.ok(installer.includes('StatFs(parent.absolutePath).availableBytes'));
  assert.ok(installer.includes('source.length() + MIN_FREE_BYTES'));
  assert.ok(installer.includes('count + MIN_FREE_BYTES'));
  assert.ok(installer.includes('verified.file.delete()'));
  assert.ok(installer.includes('private const val MIN_FREE_BYTES = 64L * 1024L * 1024L'));
});

test('Moonshine and Nabra reject manifests for an unexpected pinned revision', () => {
  const moonshine = read('android/app/src/sherpa/java/ai/gamemind/voice/SherpaArabicMoonshineEngine.kt');
  const provider = read('android/app/src/sherpa/java/ai/gamemind/voice/SherpaArabicMoonshineProvider.kt');
  const nabra = read('android/app/src/sherpa/java/ai/gamemind/voice/SherpaArabicNabraEngine.kt');
  assert.ok(moonshine.includes('manifest.optString("revision") == MODEL_REVISION'));
  assert.ok(provider.includes('manifest.optString("revision") == "00c1062f1b70e4da96658486f4fd79552d8bc22b"'));
  assert.ok(nabra.includes('manifest.optString("revision") == NABRA_REVISION'));
});


test('voice package installation serializes writers and atomically preserves the previous verified package', () => {
  const installer = read('android/app/src/main/java/ai/gamemind/voice/ArabicVoiceModelInstaller.kt');
  assert.ok(installer.includes('private val installMutex = Mutex()'));
  assert.match(installer, /suspend fun install[\s\S]*?installMutex\.withLock/);
  assert.ok(installer.includes('currentCoroutineContext().ensureActive()'));
  assert.ok(installer.includes('writeSynced(File(staging, "model-manifest.json")'));
  assert.ok(installer.includes('StandardCopyOption.ATOMIC_MOVE'));
  assert.ok(installer.includes('if (previousMoved && backup.exists() && !destination.exists())'));
  assert.ok(installer.includes('staging.deleteRecursively()'));
});
