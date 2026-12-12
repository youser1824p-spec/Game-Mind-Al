'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const read = relative => fs.readFileSync(path.join(root, relative), 'utf8');

test('Arabic voice UI uses explicit push-to-talk, transcript review and confirmed local submission', () => {
  const html = read('index.html');
  assert.ok(html.includes('startArabicVoiceCapture()'));
  assert.ok(html.includes('stopArabicVoiceCapture()'));
  assert.ok(html.includes('cancelArabicVoiceCapture()'));
  assert.ok(html.includes('voiceTranscriptReview'));
  assert.ok(html.includes('confirmArabicVoiceTranscript()'));
  assert.ok(html.includes('await nativeProvider.generateText(text)'));
  assert.ok(html.includes('لن يُرسل النص إلى النموذج المحلي قبل ضغط زر التأكيد'));
  assert.ok(html.includes('الصوت يبقى في الذاكرة المؤقتة على الجهاز ولا يُحفظ أو يُرسل إلى الشبكة'));
});

test('voice stop and cancel reuse the active native capture request ID', () => {
  const html = read('index.html');
  assert.ok(html.includes('let activeNativeVoiceCaptureId=null;'));
  assert.ok(html.includes('activeNativeVoiceCaptureId=data.requestId;'));
  assert.ok(html.includes('const requestId=activeVoiceSessionRequestId||activeNativeVoiceCaptureId;'));
  assert.ok(html.includes('const requestId=activeVoiceSessionRequestId||activeNativeVoiceCaptureId||pendingNativeVoiceCaptureId;'));
  assert.ok(html.includes('window.GameMindVoiceCapture.stop(requestId);'));
  assert.ok(html.includes('window.GameMindVoiceCapture.cancel(requestId);'));
  assert.ok(html.includes('if(activeNativeVoiceCaptureId===data.requestId)activeNativeVoiceCaptureId=null;'));
});

test('voice capture prevents overlapping start/stop/cancel and allows cancellation during ASR', () => {
  const html = read('index.html');
  assert.ok(html.includes('let voiceCaptureStartPending=false;'));
  assert.ok(html.includes('let voiceCaptureStopPending=false;'));
  assert.ok(html.includes('let voiceCaptureCancelPending=false;'));
  assert.ok(html.includes('let voiceCaptureProcessing=false;'));
  assert.ok(html.includes('if(voiceCaptureStartPending||activeNativeVoiceCaptureId||pendingNativeVoiceCaptureId)return false;'));
  assert.ok(html.includes('if(!voiceSession||voiceCaptureStopPending||voiceCaptureCancelPending)return false;'));
  assert.ok(html.includes('if(!voiceSession||voiceCaptureCancelPending)return false;'));
  assert.ok(html.includes('await voiceSession.release()'));
  assert.ok(html.includes('await voiceSession.cancel()'));
  assert.ok(html.includes('if(!voiceSession||voiceCaptureStopPending||voiceCaptureCancelPending)return false;'));
  assert.ok(html.includes('if(voiceSession.snapshot().state!==voiceSession.STATE.RECORDING)return false;'));
  assert.ok(html.includes('waiters.push({resolve,reject})'));
  assert.ok(html.includes('pending.forEach(waiter=>waiter.resolve(data))'));
});

test('Android requests microphone permission from explicit start action', () => {
  const activity = read('android/app/src/main/java/ai/gamemind/MainActivity.kt');
  const manifest = read('android/app/src/main/AndroidManifest.xml');
  assert.ok(activity.includes('ActivityResultContracts.RequestPermission()'));
  assert.ok(activity.includes('requestVoicePermission.launch(Manifest.permission.RECORD_AUDIO)'));
  assert.ok(activity.includes('fun start(requestId: String)'));
  assert.ok(activity.includes('fun stop(requestId: String)'));
  assert.ok(activity.includes('fun cancel(requestId: String)'));
  assert.ok(activity.includes('onStop()'));
  assert.ok(manifest.includes('android.permission.RECORD_AUDIO'));
});

test('Moonshine provider is isolated in the optional Sherpa source set', () => {
  const provider = read('android/app/src/sherpa/java/ai/gamemind/voice/SherpaArabicMoonshineProvider.kt');
  const contract = read('android/app/src/main/java/ai/gamemind/voice/GameMindAsrProvider.kt');
  const activity = read('android/app/src/main/java/ai/gamemind/MainActivity.kt');
  assert.ok(provider.includes('SherpaArabicMoonshineEngine'));
  assert.ok(provider.includes('override suspend fun transcribe'));
  assert.ok(contract.includes('interface GameMindAsrProvider'));
  assert.ok(activity.includes('Class.forName('));
  assert.ok(activity.includes('SherpaArabicMoonshineProvider'));
});

test('Moonshine engine remains isolated behind the optional Sherpa source set', () => {
  const gradle = read('android/app/build.gradle.kts');
  const engine = read('android/app/src/sherpa/java/ai/gamemind/voice/SherpaArabicMoonshineEngine.kt');
  assert.ok(gradle.includes('if (withSherpaRuntime)'));
  assert.ok(gradle.includes('src/sherpa/java'));
  assert.ok(engine.includes('decoder_model_merged.ort'));
  assert.ok(engine.includes('SAMPLE_RATE = 16000'));
  assert.ok(engine.includes('MAX_SAMPLE_COUNT = SAMPLE_RATE * 20'));
  assert.ok(engine.includes('stream.release()'));
  assert.ok(engine.includes('engineMutex.withLock'));
});

test('bounded local PCM recorder requires prior permission and clears in-memory samples', () => {
  const recorder = read('android/app/src/main/java/ai/gamemind/voice/GameMindLocalPcmRecorder.kt');
  assert.ok(recorder.includes('Manifest.permission.RECORD_AUDIO'));
  assert.ok(recorder.includes('PackageManager.PERMISSION_GRANTED'));
  assert.ok(recorder.includes('AudioFormat.CHANNEL_IN_MONO'));
  assert.ok(recorder.includes('SAMPLE_RATE = 16_000'));
  assert.ok(recorder.includes('MAX_DURATION_SECONDS = 20'));
  assert.ok(recorder.includes('samples.copyOf(sampleCount)'));
  assert.ok(recorder.includes('samples.fill(0f)'));
  assert.ok(recorder.includes('chunk.fill(0)'));
  assert.ok(!recorder.includes('openConnection'));
  assert.ok(!recorder.includes('FileOutputStream'));
});


test('voice teardown releases recorder after stop failure and does not use the destroyed Activity scope', () => {
  const activity = read('android/app/src/main/java/ai/gamemind/MainActivity.kt');
  const stopStart = activity.indexOf('private fun stopVoiceCapture(');
  const stopEnd = activity.indexOf('private fun cancelVoiceCapture(', stopStart);
  assert.ok(stopStart >= 0 && stopEnd > stopStart);
  const stopBody = activity.slice(stopStart, stopEnd);
  assert.ok(stopBody.includes('runCatching { recorder.close() }'));
  assert.ok(activity.includes('CoroutineScope(kotlinx.coroutines.Dispatchers.IO).launch'));
  assert.ok(!activity.includes('lifecycleScope.launch(kotlinx.coroutines.Dispatchers.IO)'));
});


test('cancelled ASR does not report a false error or clear a newer request handle', () => {
  const activity = read('android/app/src/main/java/ai/gamemind/MainActivity.kt');
  const start = activity.indexOf('voiceTranscriptionJob = lifecycleScope.launch');
  const end = activity.indexOf('private fun cancelVoiceCapture(', start);
  assert.ok(start >= 0 && end > start);
  const body = activity.slice(start, end);
  assert.ok(body.includes('catch (cancelled: kotlinx.coroutines.CancellationException)'));
  assert.ok(body.includes('throw cancelled'));
  assert.ok(body.includes('if (voiceTranscriptionRequestId == resultRequestId)'));
  assert.ok(body.includes('samples.fill(0f)'));
});


test('voice session accepts a native transcript while release is awaiting local ASR', async () => {
  const { createVoiceSession, STATE } = require('../core/voice-session.js');
  let finishCaptureStop;
  const session = createVoiceSession({
    captureStart: async () => {},
    captureStop: () => new Promise(resolve => { finishCaptureStop = resolve; })
  });

  await session.grantPermission(true);
  await session.pressToTalk();
  const releasing = session.release();

  assert.equal(session.snapshot().state, STATE.TRANSCRIPT_PENDING);
  session.receiveTranscript('افتح الخريطة');
  assert.equal(session.snapshot().state, STATE.READY);

  finishCaptureStop();
  await releasing;
  assert.equal(session.snapshot().state, STATE.READY);
  assert.equal(session.snapshot().transcript, 'افتح الخريطة');
});


test('local Arabic TTS resolves the single pending promise with the native result', () => {
  const html = read('index.html');
  assert.ok(html.includes('nativeArabicTtsRequests.delete(data.requestId);pending.resolve(data);'));
  assert.ok(!html.includes('nativeArabicTtsRequests.delete(data.requestId);pending.forEach(waiter=>waiter.resolve(data));'));
});


test('cancelling while Android microphone permission is pending resolves the start request', () => {
  const html = read('index.html');
  const activity = read('android/app/src/main/java/ai/gamemind/MainActivity.kt');
  assert.ok(html.includes('const result=await pending;'));
  assert.ok(html.includes('if(!result||result.event!=="started")throw new Error(result&&result.error||"لم يبدأ التسجيل.");'));
  assert.ok(html.includes('voiceCaptureStartPending=false;'));
  assert.ok(activity.includes('if (pendingVoiceStartRequestId == requestId) {\n            pendingVoiceStartRequestId = null\n            dispatchVoiceEvent(requestId, "cancelled")\n            return'));
});


test('voice UI exposes cancellation while the Android permission prompt is pending', () => {
  const html = read('index.html');
  assert.ok(html.includes('let pendingNativeVoiceCaptureId=null;'));
  assert.ok(html.includes('pendingNativeVoiceCaptureId=requestId;'));
  assert.ok(html.includes('pendingNativeVoiceCaptureId=requestId;'));
  assert.ok(html.includes('const requestId=activeVoiceSessionRequestId||activeNativeVoiceCaptureId||pendingNativeVoiceCaptureId;'));
  assert.ok(html.includes('if(pendingNativeVoiceCaptureId===data.requestId)pendingNativeVoiceCaptureId=null;'));
});


test('voice UI delegates capture, review, confirmation and cancellation to VoiceSession', () => {
  const html = read('index.html');
  const session = read('core/voice-session.js');
  assert.ok(html.includes('window.GameMindVoiceSession.createVoiceSession'));
  assert.ok(html.includes('await voiceSession.pressToTalk()'));
  assert.ok(html.includes('await voiceSession.release()'));
  assert.ok(html.includes('await voiceSession.cancel()'));
  assert.ok(html.includes('voiceSession.setReviewedTranscript(text)'));
  assert.ok(html.includes('await voiceSession.confirmTranscript(true)'));
  assert.ok(session.includes('async function cancel()'));
  assert.ok(session.includes('function markTranscriptPending()'));
  assert.ok(session.includes('function setReviewedTranscript(value)'));
});

test('native auto-stop and explicit TTS use the unified voice session safely', () => {
  const html = read('index.html');
  assert.ok(html.includes('if(voiceSession)voiceSession.markTranscriptPending();'));
  assert.ok(html.includes('await voiceSession.speak("مرحباً، هذا اختبار للنطق باللغة العربية الفصحى.")'));
  assert.ok(html.includes('nativeArabicTtsRequests.set(requestId,{resolve,reject})'));
});


test('VoiceSession cancellation invalidates a pending start and invokes native cancellation', async () => {
  const { createVoiceSession, STATE } = require('../core/voice-session.js');
  let finishStart;
  let cancelled = 0;
  const session = createVoiceSession({
    captureStart: () => new Promise(resolve => { finishStart = resolve; }),
    captureCancel: async () => { cancelled += 1; }
  });
  await session.grantPermission(true);
  const starting = session.pressToTalk();
  assert.equal(session.snapshot().state, STATE.STARTING);
  await session.cancel();
  finishStart();
  await starting;
  assert.equal(cancelled, 1);
  assert.equal(session.snapshot().state, STATE.IDLE);
});

test('VoiceSession keeps a reviewed transcript available after local submission failure', async () => {
  const { createVoiceSession, STATE } = require('../core/voice-session.js');
  const session = createVoiceSession({
    captureStart: async () => {},
    captureStop: async () => {},
    submitConfirmedText: async () => { throw new Error('local model unavailable'); }
  });
  await session.grantPermission(true);
  await session.pressToTalk();
  const releasing = session.release();
  session.receiveTranscript('نص للمراجعة');
  await releasing;
  session.setReviewedTranscript('نص معدل');
  await assert.rejects(session.confirmTranscript(true), /local model unavailable/);
  assert.equal(session.snapshot().state, STATE.READY);
  assert.equal(session.snapshot().transcript, 'نص معدل');
});

test('confirmed voice transcript is cleared from the review field after submission', () => {
  const html = read('index.html');
  assert.ok(html.includes('await voiceSession.confirmTranscript(true);\n        document.getElementById("voiceTranscriptReview").value="";'));
});

test('VoiceSession confirms permission only after native capture start and cancels stale starts', async () => {
  const { createVoiceSession, STATE } = require('../core/voice-session.js');
  let cancelCount = 0;
  const denied = createVoiceSession({ captureStart: async () => {} });
  await assert.rejects(denied.pressToTalk(), /إذن الميكروفون/);
  assert.equal(denied.snapshot().permissionGranted, false);
  let finishStart;
  const session = createVoiceSession({
    captureStart: () => new Promise(resolve => { finishStart = resolve; }),
    captureCancel: async () => { cancelCount += 1; }
  });
  await session.grantPermission(true);
  const starting = session.pressToTalk();
  await session.cancel();
  finishStart();
  await starting;
  assert.equal(cancelCount, 1);
  assert.equal(session.snapshot().state, STATE.IDLE);
});

test('revoking microphone permission cancels native capture without starting transcription', async () => {
  const { createVoiceSession, STATE } = require('../core/voice-session.js');
  let cancelled = 0;
  let stopped = 0;
  const session = createVoiceSession({
    captureStart: async () => {},
    captureStop: async () => { stopped += 1; },
    captureCancel: async () => { cancelled += 1; }
  });
  await session.grantPermission(true);
  await session.pressToTalk();
  await session.grantPermission(false);
  assert.equal(cancelled, 1);
  assert.equal(stopped, 0);
  assert.equal(session.snapshot().state, STATE.IDLE);
  assert.equal(session.snapshot().permissionGranted, false);
});

test('Android permission is treated as granted only after native started event', () => {
  const html = read('index.html');
  const activity = read('android/app/src/main/java/ai/gamemind/MainActivity.kt');
  assert.ok(html.includes('if(!result||result.event!=="started")throw new Error'));
  assert.ok(html.indexOf('if(!result||result.event!=="started")throw new Error') < html.indexOf('await voiceSession.grantPermission(true)'));
  assert.ok(activity.includes('if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED)'));
});


test('PCM recorder stops capture, joins its reader, then releases AudioRecord exactly once', () => {
  const recorder = read('android/app/src/main/java/ai/gamemind/voice/GameMindLocalPcmRecorder.kt');
  const stopStart = recorder.indexOf('fun stop(): FloatArray');
  const cancelStart = recorder.indexOf('fun cancel()', stopStart);
  const joinStart = recorder.indexOf('joinWorker(thread)', stopStart);
  const clearStart = recorder.indexOf('private fun releaseAndClear()', cancelStart);
  const stopBody = recorder.slice(stopStart, cancelStart);
  const cancelBody = recorder.slice(cancelStart, clearStart);
  assert.ok(stopBody.includes('audio.stop()'));
  assert.ok(cancelBody.includes('audio.stop()'));
  assert.ok(!stopBody.includes('audio.release()'));
  assert.ok(!cancelBody.includes('audio.release()'));
  assert.ok(joinStart > stopStart);
  assert.ok(recorder.slice(clearStart).includes('audio.release()'));
});

test('Nabra clears generated speech and temporary PCM chunks on every playback exit path', () => {
  const tts = read('android/app/src/sherpa/java/ai/gamemind/voice/SherpaArabicNabraEngine.kt');
  assert.match(tts, /try\s*\{\s*if \(stopRequested\) break[\s\S]*?playSamples\(audio\.samples, audio\.sampleRate\)\s*\}\s*finally\s*\{[\s\S]*?audio\.samples\.fill\(0f\)/);
  assert.match(tts, /try\s*\{[\s\S]*?track\.write\(pcm, 0, pcm\.size, AudioTrack\.WRITE_BLOCKING\)[\s\S]*?\}\s*finally\s*\{\s*pcm\.fill\(0\)/);
});


test('stopping the gameplay agent also cancels active voice capture, pending transcript, or TTS', () => {
  const html = read('index.html');
  const start = html.indexOf('window.stopGameMindAgent=()=>');
  const end = html.indexOf('\n', start);
  assert.ok(start >= 0 && end > start);
  const stopBody = html.slice(start, end);
  assert.ok(stopBody.includes('voiceSession?voiceSession.cancel():Promise.resolve()'));
  assert.ok(stopBody.includes('gameplayAgent?gameplayAgent.stop()'));
  assert.ok(stopBody.includes('Promise.all('));
  const session = read('core/voice-session.js');
  assert.ok(session.includes('if(previous===STATE.STARTING){'));
  assert.ok(session.includes('else if(previous===STATE.RECORDING||previous===STATE.TRANSCRIPT_PENDING){'));
  assert.ok(session.includes('if(previous===STATE.SPEAKING){try{await stopSpeech();}catch(_){}}'));
});

test('VoiceSession rejects starting TTS while recording and rejects capture while speaking', async () => {
  const { createVoiceSession, STATE } = require('../core/voice-session.js');
  let finishSpeech;
  let starts = 0;
  const session = createVoiceSession({
    captureStart: async () => { starts += 1; },
    speakExplicitly: () => new Promise(resolve => { finishSpeech = resolve; })
  });
  await session.grantPermission(true);
  const speaking = session.speak('اختبار');
  assert.equal(session.snapshot().state, STATE.SPEAKING);
  await assert.rejects(session.pressToTalk(), /جلسة الصوت مشغولة/);
  finishSpeech();
  await speaking;
  await session.pressToTalk();
  assert.equal(session.snapshot().state, STATE.RECORDING);
  await assert.rejects(session.speak('اختبار آخر'), /لا يمكن بدء النطق أثناء نشاط الصوت/);
  assert.equal(starts, 1);
});


test('Moonshine recognition and native recognizer release share one lifecycle mutex', () => {
  const engine = read('android/app/src/sherpa/java/ai/gamemind/voice/SherpaArabicMoonshineEngine.kt');
  const recognizeStart = engine.indexOf('suspend fun recognize(');
  const releaseStart = engine.indexOf('suspend fun release()');
  assert.ok(recognizeStart >= 0 && releaseStart > recognizeStart);
  assert.match(engine.slice(recognizeStart, releaseStart), /engineMutex\.withLock/);
  assert.match(engine.slice(releaseStart), /engineMutex\.withLock/);
  assert.ok(engine.includes('stream.release()'));
});

test('Nabra speech generation is serialized and stop requests halt playback without freeing an active JNI model', () => {
  const engine = read('android/app/src/sherpa/java/ai/gamemind/voice/SherpaArabicNabraEngine.kt');
  assert.match(engine, /override suspend fun speak[\s\S]*?engineMutex\.withLock/);
  assert.ok(engine.includes('stopRequested = true'));
  assert.ok(engine.includes('activeTrack?.let'));
  assert.match(engine, /finally\s*\{[\s\S]*?audio\.samples\.fill\(0f\)/);
  const closeStart = engine.indexOf('override fun close()');
  assert.ok(closeStart >= 0);
  const closeBody = engine.slice(closeStart);
  assert.ok(closeBody.includes('stop()'));
  assert.ok(closeBody.includes('tts = null'));
  assert.ok(!closeBody.includes('tts?.release()'));
});
