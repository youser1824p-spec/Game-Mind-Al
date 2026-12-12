'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');

test('Genshin page exposes a manual OCR translation panel and honest in-app scope',()=>{
  const html=fs.readFileSync(path.join(__dirname,'..','index.html'),'utf8');
  assert.match(html,/id="genshinLiveOcrRunButton"[^>]*onclick="runGenshinLiveOcrTranslation\(\)"/);
  assert.match(html,/id="genshinLiveOcrPanel"/);
  assert.match(html,/ليست نافذة Android عائمة فوق لعبة خارج التطبيق/);
  assert.match(html,/core\/genshin-live-ocr-overlay\.js/);
});

test('overlay renderer uses textContent for OCR text and provides hide control',()=>{
  const source=fs.readFileSync(path.join(__dirname,'..','core','genshin-live-ocr-overlay.js'),'utf8');
  assert.match(source,/original\.textContent='الأصل: '\+line\.sourceText/);
  assert.match(source,/output\.textContent=/);
  assert.match(source,/root\.recognizeGameMindScreen\(\)/);
  assert.match(source,/root\.hideGenshinLiveOcrPanel=function/);
  assert.doesNotMatch(source,/innerHTML/);
});
