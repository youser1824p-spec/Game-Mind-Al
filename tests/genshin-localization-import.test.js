'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const importer=require('../core/genshin-localization-import');

function doc(translations){
  return {version:1,source:{name:'Glossary test',url:'https://example.org/glossary',license:'CC BY 4.0',retrievedAt:'2026-12-08'},translations};
}

test('imports attributed Arabic character, weapon, artifact and dialogue glossary entries',()=>{
  const store=importer.createImportStore();
  const result=store.importData(doc({character:{'character-id':'اسم شخصية'},weapon:{'weapon-id':'اسم سلاح'},artifact:{'set-id':'اسم مجموعة'},dialogue:{'line-id':'نص عربي'}}));
  assert.equal(result.imported,4);
  assert.equal(store.translate('character','character-id'),'اسم شخصية');
  assert.equal(store.translate('weapon','weapon-id'),'اسم سلاح');
  assert.equal(store.translate('artifact','set-id'),'اسم مجموعة');
  assert.equal(store.translate('dialogue','line-id'),'نص عربي');
  assert.equal(store.translate('character','unknown','Original'),'Original');
  assert.equal(store.listSources()[0].license,'CC BY 4.0');
});

test('coverage combines built-in and imported entries without hiding gaps',()=>{
  const store=importer.createImportStore();
  store.importData(doc({character:{'new-id':'اسم عربي'}}));
  assert.deepEqual(store.coverage('character',['new-id','missing']),{
    namespace:'character',total:2,translated:1,missing:1,percent:50,missingKeys:['missing']
  });
});

test('rejects missing provenance, unsafe URLs, non-Arabic values and unsupported namespaces',()=>{
  assert.throws(()=>importer.normalizeDocument({version:1,translations:{character:{x:'اسم'}}}),/مصدر/);
  assert.throws(()=>importer.normalizeDocument({...doc({character:{x:'اسم'}}),source:{...doc({}).source,url:'http://example.org'}}),/HTTPS/);
  assert.throws(()=>importer.normalizeDocument(doc({character:{x:'Name'}})),/أحرف عربية/);
  assert.throws(()=>importer.normalizeDocument(doc({unknown:{Mondstadt:'موندشتات'}})),/غير مسموح/);
});

test('rejects conflicting translations and leaves previous data unchanged',()=>{
  const store=importer.createImportStore();
  store.importData(doc({character:{x:'الاسم الأول'}}));
  assert.throws(()=>store.importData(doc({character:{x:'الاسم الثاني'}})),/تعارض/);
  assert.equal(store.translate('character','x'),'الاسم الأول');
});

test('persists imports and reloads them with their provenance',()=>{
  const data=new Map();
  const storage={getItem:key=>data.has(key)?data.get(key):null,setItem:(key,value)=>data.set(key,value)};
  const first=importer.createImportStore({storage});
  first.importData(doc({artifact:{'set-a':'مجموعة أثرية'}}));
  const second=importer.createImportStore({storage});
  assert.equal(second.load().sources.length,1);
  assert.equal(second.translate('artifact','set-a'),'مجموعة أثرية');
});

test('rolls back memory when persistent storage fails',()=>{
  const storage={getItem:()=>null,setItem:()=>{throw new Error('full');}};
  const store=importer.createImportStore({storage});
  assert.throws(()=>store.importData(doc({weapon:{x:'سلاح عربي'}})),/تعذر حفظ/);
  assert.equal(store.translate('weapon','x'),'x');
});


test('exports a restorable backup and preserves multiple validated sources',()=>{
  const first=importer.createImportStore();
  first.importData(doc({character:{'char-a':'شخصية ألف'}}));
  first.importData({...doc({weapon:{'weapon-a':'سلاح ألف'}}),source:{name:'Second source',url:'https://second.example/glossary',license:'Apache-2.0'}});
  const backup=first.exportData();
  const second=importer.createImportStore();
  const result=second.importData(backup);
  assert.equal(result.imported,2);
  assert.equal(second.translate('character','char-a'),'شخصية ألف');
  assert.equal(second.translate('weapon','weapon-a'),'سلاح ألف');
  assert.equal(second.listSources().length,2);
  assert.equal(second.exportData().includes('"backup": true'),true);
});

test('rejects invalid source metadata in a restored backup',()=>{
  const backup={version:1,backup:true,entries:{character:{x:'اسم عربي'}},sources:[{name:'Bad',url:'http://unsafe.example',license:'Unknown'}]};
  assert.throws(()=>importer.normalizeBackup(backup),/HTTPS/);
});


test('validates saved source provenance before restoring stored translations',()=>{
  const raw={version:1,entries:{character:{x:'اسم عربي'}},sources:[{name:'Bad source',url:'http://unsafe.example',license:'Unknown'}]};
  const storage={getItem:()=>JSON.stringify(raw),setItem:()=>{}};
  const store=importer.createImportStore({storage});
  assert.throws(()=>store.load(),/HTTPS/);
  assert.equal(store.translate('character','x'),'x');
});


test('restored backups accept Arabic Unicode range and reject non-Arabic strings',()=>{
  const valid={version:1,backup:true,entries:{dialogue:{line:'حوار عربي'}},sources:[{name:'Source',url:'https://example.org',license:'CC BY 4.0'}]};
  assert.equal(importer.normalizeBackup(valid).count,1);
  const invalid={...valid,entries:{dialogue:{line:'English only'}}};
  assert.throws(()=>importer.normalizeBackup(invalid),/أحرف عربية/);
});

test('imports attributed Arabic map and region dictionaries alongside game glossaries',()=>{
  const store=importer.createImportStore();
  const result=store.importData(doc({
    mapLabel:{'17':'صندوق عادي'},
    mapRegion:{'蒙德':'موندشتات'},
    region:{'Mondstadt':'موندشتات'},
    mapType:{chest:'صندوق'}
  }));
  assert.equal(result.imported,4);
  assert.equal(store.translate('mapLabel','17'),'صندوق عادي');
  assert.equal(store.translate('mapRegion','蒙德'),'موندشتات');
  assert.equal(store.translate('region','Mondstadt'),'موندشتات');
  assert.equal(store.translate('mapType','chest'),'صندوق');
});


test('reports imported translation counts separately for each namespace',()=>{
  const store=importer.createImportStore();
  store.importData(doc({
    character:{'char-a':'شخصية ألف','char-b':'شخصية باء'},
    weapon:{'weapon-a':'سيف ألف'},
    dialogue:{'line-a':'حوار ألف'}
  }));
  const counts=Object.fromEntries(store.translationCounts().map(item=>[item.namespace,item.imported]));
  assert.equal(counts.character,2);
  assert.equal(counts.weapon,1);
  assert.equal(counts.dialogue,1);
  assert.equal(counts.artifact,0);
  assert.equal(counts.mapLabel,0);
  const character=store.translationCounts().find(item=>item.namespace==='character');
  assert.equal(character.builtIn,0);
  assert.equal(character.total,2);
});
