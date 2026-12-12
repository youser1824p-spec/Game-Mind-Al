'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const regions=require('../core/genshin-regions');

test('يحتوي فهرس Genshin على الأمم الثماني المعروفة',()=>{
  assert.deepEqual(regions.NATIONS.map(item=>item.id),[
    'Mondstadt','Liyue','Inazuma','Sumeru','Fontaine','Natlan','Nod-Krai','Snezhnaya'
  ]);
});

test('يفصل الخرائط المستقلة عن قائمة الأمم ويمنع تكرار المعرّفات',()=>{
  assert.equal(regions.SEPARATE_MAPS.length,6);
  const all=regions.all();
  assert.equal(new Set(all.map(item=>item.id)).size,all.length);
  assert.equal(regions.find('Enkanomiya').label,'إنكانوميا');
  assert.equal(regions.find('missing'),null);
});


test('تتوفر تسمية عربية لكل منطقة ولا تتكرر معرّفات الخرائط',()=>{
  const arabic=/[؀-ۿ]/;
  for(const item of regions.all()){
    assert.ok(typeof item.label==='string'&&item.label.trim(), 'تسمية مفقودة: '+item.id);
    assert.match(item.label,arabic,'التسمية ليست عربية: '+item.id);
  }
});
