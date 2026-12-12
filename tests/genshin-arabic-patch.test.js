'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const patch=require('../core/genshin-arabic-patch');

test('registers the verified external Android Arabic patch without bundling it',()=>{
  const info=patch.getPatch();
  assert.equal(info.id,'asmar-genshin-arabic-android');
  assert.equal(info.platform,'Android');
  assert.equal(info.version,'v2026.12.05.1');
  assert.equal(info.updatedAt,'2026-12-05');
  assert.equal(info.catalogUrl,'https://muarrab.com/patches/genshin-impact/');
  assert.equal(info.catalogReportedTextCount,763000);
  assert.deepEqual(info.catalogReportedScope,['الحوارات','المهام','القوائم','ملفات الشخصيات']);
  assert.equal(info.catalogReportedMethod,'آلية');
  assert.equal(info.launcherSha256,'32747721DC22161B73C18C49BF48F36CE13D57850352CFF5C54ED2BDB5B26D0F');
  assert.equal(info.catalogReportedDetails.length,2);
  assert.match(info.pageUrl,/asmar-ar\.com\/games\/genshin-impact-mobile/);
  assert.equal(info.includesTranslationFiles,false);
  assert.equal(info.bundledInGameMind,false);
  assert.equal(patch.hasBundledTranslation(),false);
});

test('reports Android as the supported platform only',()=>{
  assert.equal(patch.isAvailableOn('Android'),true);
  assert.equal(patch.isAvailableOn('android'),true);
  assert.equal(patch.isAvailableOn('Windows'),false);
});

test('patch metadata is immutable',()=>{
  assert.equal(Object.isFrozen(patch.getPatch()),true);
  assert.equal(Object.isFrozen(patch.getPatch().notes),true);
});
