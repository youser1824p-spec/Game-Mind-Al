'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const {translateOcrResult}=require('../core/genshin-live-ocr-translation');

test('translates exact OCR dialogue matches and preserves boxes and provider metadata',()=>{
  const input={
    text:'Hello',
    script:'latin',
    provider:'mlkit-latin',
    lines:[{text:' Hello ',normalizedBox:{left:0,top:0,right:1,bottom:1}}]
  };
  const output=translateOcrResult(input,(namespace,key,fallback)=>{
    assert.equal(namespace,'dialogue');
    assert.equal(key,'Hello');
    return 'مرحباً';
  });
  assert.equal(output.lines[0].sourceText,'Hello');
  assert.equal(output.lines[0].text,'مرحباً');
  assert.equal(output.lines[0].translated,true);
  assert.deepEqual(output.lines[0].normalizedBox,input.lines[0].normalizedBox);
  assert.equal(output.provider,'mlkit-latin');
  assert.equal(output.translatedLines,1);
  assert.equal(output.untranslatedLines,0);
});

test('keeps unknown OCR text unchanged instead of guessing a translation',()=>{
  const output=translateOcrResult({lines:[{text:'Uncatalogued line'}]},(_ns,_key,fallback)=>fallback);
  assert.equal(output.lines[0].text,'Uncatalogued line');
  assert.equal(output.lines[0].translated,false);
  assert.equal(output.untranslatedLines,1);
  assert.equal(output.translationMode,'exact-dictionary-only');
});

test('rejects malformed OCR results and missing translators',()=>{
  assert.throws(()=>translateOcrResult(null,()=>''),TypeError);
  assert.throws(()=>translateOcrResult({lines:[]},null),TypeError);
  assert.throws(()=>translateOcrResult({lines:[{text:4}]},()=>''),TypeError);
});

test('keeps empty OCR lines empty and does not count them as untranslated',()=>{
  const output=translateOcrResult({lines:[{text:'   '}]},(_ns,key,fallback)=>fallback);
  assert.equal(output.lines[0].text,'');
  assert.equal(output.translatedLines,0);
  assert.equal(output.untranslatedLines,0);
});
