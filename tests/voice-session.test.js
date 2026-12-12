'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createVoiceSession, STATE } = require('../core/voice-session');

test('voice capture is push-to-talk and transcript is not submitted before confirmation', async () => {
  const events = [];
  const submitted = [];
  let starts = 0;
  let stops = 0;
  const session = createVoiceSession({
    onEvent: event => events.push(event.event),
    captureStart: async () => { starts += 1; },
    captureStop: async () => { stops += 1; },
    submitConfirmedText: async text => { submitted.push(text); }
  });

  await assert.rejects(session.pressToTalk(), /إذن الميكروفون غير ممنوح/);
  await session.grantPermission(true);
  await session.pressToTalk();
  assert.equal(session.snapshot().state, STATE.RECORDING);
  assert.equal(starts, 1);

  await session.release();
  assert.equal(session.snapshot().state, STATE.TRANSCRIPT_PENDING);
  assert.equal(stops, 1);
  assert.deepEqual(submitted, []);

  session.receiveTranscript('حلّل هذه المرحلة');
  assert.equal(session.snapshot().state, STATE.READY);
  assert.deepEqual(submitted, []);

  await assert.rejects(session.confirmTranscript(false), /تأكيد النص/);
  await session.confirmTranscript(true);
  assert.deepEqual(submitted, ['حلّل هذه المرحلة']);
  assert.equal(session.snapshot().state, STATE.IDLE);
  assert.ok(events.includes('transcript-ready'));
  assert.ok(events.includes('transcript-confirmed'));
});

test('revoking microphone permission cancels capture and discards pending transcript', async () => {
  let cancels = 0;
  const session = createVoiceSession({
    captureStart: async () => {},
    captureCancel: async () => { cancels += 1; }
  });

  await session.grantPermission(true);
  await session.pressToTalk();
  await session.grantPermission(false);
  assert.equal(cancels, 1);
  assert.equal(session.snapshot().state, STATE.IDLE);
  assert.equal(session.snapshot().permissionGranted, false);

  await session.grantPermission(true);
  await session.pressToTalk();
  await session.release();
  session.receiveTranscript('نص مؤقت');
  await session.grantPermission(false);
  assert.equal(session.snapshot().state, STATE.IDLE);
  assert.equal(session.snapshot().transcript, '');
});

test('stopping a recording releases capture and returns to idle without submitting text', async () => {
  let stops = 0;
  let submitted = false;
  const session = createVoiceSession({
    captureStart: async () => {},
    captureStop: async () => { stops += 1; },
    submitConfirmedText: async () => { submitted = true; }
  });

  await session.grantPermission(true);
  await session.pressToTalk();
  await session.stop();

  assert.equal(stops, 1);
  assert.equal(session.snapshot().state, STATE.IDLE);
  assert.equal(session.snapshot().transcript, '');
  assert.equal(submitted, false);
});

test('speech playback is explicit and can be stopped', async () => {
  let spoken = '';
  let stopCount = 0;
  const session = createVoiceSession({
    speakExplicitly: async text => { spoken = text; },
    stopSpeech: async () => { stopCount += 1; }
  });

  assert.equal(spoken, '');
  await session.speak('مرحباً');
  assert.equal(spoken, 'مرحباً');
  assert.equal(session.snapshot().state, STATE.IDLE);

  // A long-running speech provider remains in SPEAKING until stop is requested.
  let finishSpeech;
  const longSpeech = createVoiceSession({
    speakExplicitly: () => new Promise(resolve => { finishSpeech = resolve; }),
    stopSpeech: async () => { stopCount += 1; finishSpeech(); }
  });
  const speaking = longSpeech.speak('اختبار');
  await Promise.resolve();
  assert.equal(longSpeech.snapshot().state, STATE.SPEAKING);
  await longSpeech.stop();
  await speaking;
  assert.equal(longSpeech.snapshot().state, STATE.IDLE);
  assert.equal(stopCount, 1);
});


test('stopping while microphone startup is pending prevents a stale recording session', async () => {
  let finishStart;
  let stops = 0;
  const session = createVoiceSession({
    captureStart: () => new Promise(resolve => { finishStart = resolve; }),
    captureStop: async () => { stops += 1; }
  });
  await session.grantPermission(true);
  const starting = session.pressToTalk();
  await Promise.resolve();
  assert.equal(session.snapshot().state, STATE.STARTING);
  await session.stop();
  finishStart();
  await starting;
  assert.equal(stops, 1);
  assert.equal(session.snapshot().state, STATE.IDLE);
});

test('a transcript can only be submitted once while confirmation is pending', async () => {
  let finishSubmit;
  let submissions = 0;
  const session = createVoiceSession({
    captureStart: async () => {},
    captureStop: async () => {},
    submitConfirmedText: () => {
      submissions += 1;
      return new Promise(resolve => { finishSubmit = resolve; });
    }
  });
  await session.grantPermission(true);
  await session.pressToTalk();
  await session.release();
  session.receiveTranscript('افحص الحالة');
  const confirming = session.confirmTranscript(true);
  await Promise.resolve();
  assert.equal(session.snapshot().state, STATE.CONFIRMING);
  await assert.rejects(session.confirmTranscript(true), /تأكيد النص/);
  assert.equal(submissions, 1);
  finishSubmit();
  await confirming;
  assert.equal(session.snapshot().state, STATE.IDLE);
});


test('revoking permission while microphone startup is pending stops the late capture exactly once', async () => {
  let finishStart;
  let stops = 0;
  const session = createVoiceSession({
    captureStart: () => new Promise(resolve => { finishStart = resolve; }),
    captureStop: async () => { stops += 1; }
  });

  await session.grantPermission(true);
  const starting = session.pressToTalk();
  await Promise.resolve();
  assert.equal(session.snapshot().state, STATE.STARTING);

  await session.grantPermission(false);
  assert.equal(session.snapshot().state, STATE.IDLE);
  assert.equal(stops, 0);

  finishStart();
  await assert.rejects(starting, /سُحب/);
  assert.equal(stops, 1);
  assert.equal(session.snapshot().state, STATE.IDLE);
});
