'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

test('loads the exact-dictionary OCR translator before the application bootstrap', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  const localizationUi = html.indexOf('<script src="core/genshin-localization-import-ui.js"></script>');
  const liveTranslator = html.indexOf('<script src="core/genshin-live-ocr-translation.js"></script>');
  const bootstrap = html.indexOf('window.connectGameMindModel=function()');
  assert.ok(localizationUi >= 0, 'localization UI script is present');
  assert.ok(liveTranslator > localizationUi, 'OCR translation bridge loads after localization');
  assert.ok(bootstrap > liveTranslator, 'OCR translation bridge loads before app bootstrap');
});

test('routes gameplay OCR directly from the original frame without translation', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  assert.match(html, /const recognizeGenshinScreen=\(\)=>ocrProvider\.recognizeLatestFrame\(\)/);
  assert.doesNotMatch(html, /GenshinLiveOcrTranslation\.translateOcrResult\(result,translate\)/);
  assert.match(html, /recognizeLatestFrame:recognizeGenshinScreen/);
  assert.match(html, /window\.recognizeGameMindScreen=\(\)=>ocrProvider\?recognizeGenshinScreen\(\)/);
});

test('gameplay control decisions do not call the localization dictionary bridge', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  const start = html.indexOf('const recognizeGenshinScreen=');
  const end = html.indexOf('};', start);
  assert.ok(start >= 0 && end > start);
  const recognizer = html.slice(start, end + 2);
  assert.doesNotMatch(recognizer, /translateGenshinContent|GenshinLiveOcrTranslation/);
});
