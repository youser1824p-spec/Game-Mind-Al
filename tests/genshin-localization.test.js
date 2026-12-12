'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const localization=require('../core/genshin-localization');

test('known Genshin regions have stable Arabic labels',()=>{
  const regions=['Mondstadt','Liyue','Inazuma','Sumeru','Fontaine','Natlan','Nod-Krai','Snezhnaya','Enkanomiya','The Chasm: Underground Mines','Sea of Bygone Eras','Ancient Sacred Mountain','Temple of Space','Frost Moon'];
  for(const id of regions)assert.match(localization.translate('region',id),/[\u0600-\u06FF]/);
  assert.equal(localization.coverage('region',regions).percent,100);
});

test('quest types and statuses are localized',()=>{
  assert.equal(localization.translate('questType','archon'),'مهمة رئيسية');
  assert.equal(localization.translate('questStatus','done'),'مكتملة');
});

test('unknown names fall back to their original source text',()=>{
  assert.equal(localization.translate('character','unknown-character','Unknown Character'),'Unknown Character');
  assert.equal(localization.translate('weapon','unknown-weapon'),'unknown-weapon');
});

test('coverage reports missing keys without hiding them',()=>{
  const result=localization.coverage('artifact',['known-set','missing-set']);
  assert.deepEqual(result,{namespace:'artifact',total:2,translated:0,missing:2,percent:0,missingKeys:['known-set','missing-set']});
});

test('unknown namespaces and invalid coverage input are rejected',()=>{
  assert.throws(()=>localization.translate('unknown','x'),/غير معروفة/);
  assert.throws(()=>localization.coverage('region','not-an-array'),/مصفوفة/);
});

test('map adapter consumes the shared immutable category and region dictionaries',()=>{
  const adapter=require('../core/genshin-official-map-adapter');
  assert.equal(adapter.LABELS_AR,localization.dictionary('mapLabel'));
  assert.equal(adapter.REGIONS_AR,localization.dictionary('mapRegion'));
  assert.equal(adapter.translateRegionName('蒙德'),'موندشتات');
  assert.equal(adapter.translateLabelPath({path:['传送点','七天神像'],pathIds:[1,2]}).join(' / '),'نقاط الانتقال / تمثال السبعة');
  assert.equal(Object.isFrozen(localization.dictionary('mapLabel')),true);
  assert.equal(Object.isFrozen(localization.dictionary('mapRegion')),true);
});
