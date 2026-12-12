'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createOcrProvider, normalizeResult, reverseArabicPrediction } = require('../core/ocr-provider');

test('normalizes OCR output and keeps only safe normalized boxes', () => {
  const result = normalizeResult({
    text: 'PLAY',
    script: 'latin',
    lines: [
      { text: 'PLAY', normalizedBox: { left: 0.1, top: 0.2, right: 0.5, bottom: 0.4 } },
      { text: 'bad', normalizedBox: { left: -1, top: 0, right: 2, bottom: 1 } },
      { text: 'pixel-only', box: { left: 10, top: 20, right: 30, bottom: 40 } }
    ]
  }, 'latin');
  assert.equal(result.provider, 'latin');
  assert.equal(result.lines.length, 1);
  assert.equal(result.lines[0].text, 'PLAY');
});

test('preserves the exact native source-frame timestamp through OCR normalization', () => {
  const result = normalizeResult({
    text: 'Mondstadt',
    script: 'latin',
    capturedAtMs: 123456,
    lines: []
  }, 'latin');
  assert.equal(result.capturedAtMs, 123456);
});

test('does not expose an invalid source-frame timestamp', () => {
  const result = normalizeResult({
    text: 'Mondstadt',
    script: 'latin',
    capturedAtMs: -1,
    lines: []
  }, 'latin');
  assert.equal(Object.hasOwn(result, 'capturedAtMs'), false);
});

test('uses the selected OCR provider and can switch to another registered backend', async () => {
  const calls = [];
  const router = createOcrProvider({
    preferred: 'latin',
    providers: {
      latin: { recognizeLatestFrame: async () => {
        calls.push('latin');
        return { text: 'PLAY', script: 'latin', lines: [] };
      } },
      arabic: { recognizeLatestFrame: async () => {
        calls.push('arabic');
        return { text: 'ابدأ', script: 'arabic', textOrder: 'logical', lines: [] };
      } }
    }
  });
  assert.equal((await router.recognizeLatestFrame()).provider, 'latin');
  router.setPreferred('arabic');
  const arabic = await router.recognizeLatestFrame();
  assert.equal(arabic.script, 'arabic');
  assert.equal(arabic.provider, 'arabic');
  assert.deepEqual(calls, ['latin', 'arabic']);
});

test('falls back to another registered provider if the preferred backend fails', async () => {
  const router = createOcrProvider({
    preferred: 'arabic',
    providers: {
      arabic: { recognizeLatestFrame: async () => { throw new Error('arabic backend unavailable'); } },
      latin: { recognizeLatestFrame: async () => ({
        text: 'PLAY', script: 'latin', lines: []
      }) }
    }
  });
  const result = await router.recognizeLatestFrame();
  assert.equal(result.provider, 'latin');
});

test('rejects unknown provider selections and invalid initial configuration', () => {
  assert.throws(() => createOcrProvider({ providers: {} }), /أي موفر OCR/);
  const router = createOcrProvider({
    preferred: 'latin',
    providers: { latin: { recognizeLatestFrame: async () => ({ text: '', lines: [] }) } }
  });
  assert.throws(() => router.setPreferred('arabic'), /غير متاح/);
});


test('normalizes Arabic CTC line text, then orders lines top-to-bottom and right-to-left', () => {
  const result = normalizeResult({
    script: 'arabic',
    textOrder: 'paddle-arabic-ctc-visual',
    lines: [
      { text: 'يناثلا رطسلا', normalizedBox: { left: 0.55, top: 0.55, right: 0.9, bottom: 0.65 } },
      { text: 'لوألا رطسلا راسي', normalizedBox: { left: 0.1, top: 0.1, right: 0.45, bottom: 0.2 } },
      { text: 'لوألا رطسلا نيمي', normalizedBox: { left: 0.6, top: 0.11, right: 0.95, bottom: 0.21 } }
    ]
  }, 'arabic');
  assert.deepEqual(result.lines.map(line => line.text), [
    'يمين السطر الأول',
    'يسار السطر الأول',
    'السطر الثاني'
  ]);
  assert.equal(result.text, 'يمين السطر الأول\nيسار السطر الأول\nالسطر الثاني');
});


test('reverses PaddleOCR Arabic CTC visual order into logical reading order', () => {
  assert.equal(reverseArabicPrediction('ابحرم'), 'مرحبا');
  assert.equal(reverseArabicPrediction('لوألا رطسلا نيمي'), 'يمين السطر الأول');
  assert.equal(reverseArabicPrediction(''), '');
});

test('preserves logical-order Arabic from providers that already decode RTL correctly', () => {
  const result = normalizeResult({
    text: 'مرحبا بالعالم',
    script: 'arabic',
    textOrder: 'logical',
    lines: [
      { text: 'مرحبا بالعالم', normalizedBox: { left: 0.1, top: 0.2, right: 0.8, bottom: 0.3 } }
    ]
  }, 'arabic');
  assert.equal(result.text, 'مرحبا بالعالم');
  assert.equal(result.lines[0].text, 'مرحبا بالعالم');
});

test('does not reverse Arabic unless provider explicitly marks raw Paddle CTC order', () => {
  const result = normalizeResult({
    text: 'ابحرم',
    script: 'arabic',
    lines: []
  }, 'arabic');
  assert.equal(result.text, 'ابحرم');
});

test('keeps Arabic diacritics attached to their letters while reversing CTC output', () => {
  assert.equal(reverseArabicPrediction('ابًحَرْمَ'), 'مَرْحَبًا');
});


test('does not retry the same OCR backend when it is registered under multiple script aliases', async () => {
  let calls = 0;
  const sharedNativeBridge = {
    recognizeLatestFrame: async () => {
      calls += 1;
      throw new Error('native OCR failed');
    }
  };
  const router = createOcrProvider({
    preferred: 'latin',
    providers: {
      latin: sharedNativeBridge,
      arabic: sharedNativeBridge
    }
  });
  await assert.rejects(router.recognizeLatestFrame(), /native OCR failed/);
  assert.equal(calls, 1);
});

test('still falls back to a distinct OCR backend after the preferred backend fails', async () => {
  const calls = [];
  const router = createOcrProvider({
    preferred: 'arabic',
    providers: {
      arabic: { recognizeLatestFrame: async () => {
        calls.push('arabic');
        throw new Error('arabic unavailable');
      } },
      latin: { recognizeLatestFrame: async () => {
        calls.push('latin');
        return { script: 'latin', text: 'PLAY', lines: [] };
      } }
    }
  });
  const result = await router.recognizeLatestFrame();
  assert.equal(result.provider, 'latin');
  assert.deepEqual(calls, ['arabic', 'latin']);
});
