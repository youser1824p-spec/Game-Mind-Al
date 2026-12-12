'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {createGenshinMapCatalogIndexedDBStore,DB_VERSION}=require('../core/genshin-map-catalog-indexeddb');

test('requires IndexedDB instead of silently falling back to localStorage',()=>{
  assert.throws(()=>createGenshinMapCatalogIndexedDBStore({indexedDB:null}),/IndexedDB غير متاح/);
});

test('exposes asynchronous catalog operations when an IndexedDB provider exists',()=>{
  const provider={open(){return {}}};
  const store=createGenshinMapCatalogIndexedDBStore({indexedDB:provider});
  assert.equal(DB_VERSION,3,'existing databases migrate to the mapId index schema v3');
  for(const method of ['load','list','importData','findObjectiveCandidates','stats','getMarkerStatuses','getAllMarkerStatuses','setMarkerStatus','statsByRegionType','exportData']){
    assert.equal(typeof store[method],'function');
  }
});

test('map UI exposes a guarded player-position assessment helper',()=>{
  const fs=require('node:fs');
  const source=fs.readFileSync(require('node:path').join(__dirname,'../core/genshin-map-catalog-ui.js'),'utf8');
  assert.match(source,/window\.assessGenshinWaypointFromPlayerPosition=/);
  assert.match(source,/assessPlayerRelativeWaypoint\(candidate,playerPosition,options\)/);
});

test('map UI exposes candidate lookup without treating suggestions as navigation commands',()=>{
  const fs=require('node:fs');
  const source=fs.readFileSync(require('node:path').join(__dirname,'../core/genshin-map-catalog-ui.js'),'utf8');
  assert.match(source,/window\.findGenshinObjectiveMapCandidates=async/);
  assert.match(source,/store\.findObjectiveCandidates\(\{goal,visibleText,region,limit\}\)/);
});


test('releases the cached IndexedDB connection when another context upgrades the database',()=>{
  const fs=require('node:fs');
  const source=fs.readFileSync(require.resolve('../core/genshin-map-catalog-indexeddb'),'utf8');
  assert.ok(source.includes('db.onversionchange=()=>{\n            db.close();\n            if(databasePromise===cachedOpen)databasePromise=null;\n          };'));
});


test('updates imported marker records while keeping progress statuses in a separate store',()=>{
  const fs=require('node:fs');
  const source=fs.readFileSync(require.resolve('../core/genshin-map-catalog-indexeddb'),'utf8');
  assert.match(source,/if\(existingMarker\)updated\+\+;else added\+\+/);
  assert.match(source,/markerStore\.put\(\{\.\.\.marker\}\)/);
  assert.match(source,/return \{added,updated,total,source:doc\.source\.name\};/);
  assert.match(source,/tx\.objectStore\(MARKER_STATUS\)\.put\(\{markerId,status,updatedAt:Date\.now\(\)\}\)/);
});


test('rejects cross-region marker ID collisions before changing any imported records',()=>{
  const fs=require('node:fs');
  const source=fs.readFileSync(require.resolve('../core/genshin-map-catalog-indexeddb'),'utf8');
  assert.match(source,/const getRequest=markerStore\.get\(marker\.id\)/);
  assert.match(source,/existingMarker&&existingMarker\.region!==marker\.region/);
  assert.match(source,/tx\.abort\(\)[\s\S]*?تعارض معرّف الموقع بين منطقتين/);
});


test('loads large official map source files sequentially instead of retaining five raw texts together',()=>{
  const fs=require('node:fs');
  const source=fs.readFileSync(require('node:path').join(__dirname,'../core/genshin-map-catalog-ui.js'),'utf8');
  assert.match(source,/for\(const key of keys\)\{\s*const raw=await readFile\(\$\(fileIds\[key\]\)\.files\[0\]\);\s*sourceFiles\[key\]=window\.GenshinOfficialMapAdapter\.parseRecords\(raw,key\);\s*\}/);
  assert.doesNotMatch(source,/Promise\.all\(keys\.map\(key=>readFile/);
});


test('indexes map IDs and queries only matching markers through a cursor',()=>{
  const fs=require('node:fs');
  const source=fs.readFileSync(require.resolve('../core/genshin-map-catalog-indexeddb'),'utf8');
  assert.match(source,/const DB_VERSION=3/);
  assert.match(source,/createIndex\('mapId','mapId'/);
  assert.match(source,/store\.index\('mapId'\)\.openCursor\(root\.IDBKeyRange\.only\(Number\(filters\.mapId\)\)\)/);
  assert.match(source,/const marker=cursor\.value;[\s\S]*?cursor\.continue\(\);/);
  assert.doesNotMatch(source,/async function list\(filters=\{\}\)\{[\s\S]*?getAll\(\)/);
});

test('aggregates region progress with cursors instead of loading all marker and status rows',()=>{
  const fs=require('node:fs');
  const source=fs.readFileSync(require.resolve('../core/genshin-map-catalog-indexeddb'),'utf8');
  const start=source.indexOf('async function statsByRegionType');
  const end=source.indexOf('async function exportData',start);
  const stats=source.slice(start,end);
  assert.match(stats,/markerStore\.openCursor\(\)/);
  assert.match(stats,/statusStore\.get\(marker\.id\)/);
  assert.doesNotMatch(stats,/getAll\(\)/);
});


test('avoids bulk reads while importing catalog markers',()=>{
  const fs=require('node:fs');
  const source=fs.readFileSync(require.resolve('../core/genshin-map-catalog-indexeddb'),'utf8');
  const start=source.indexOf('async function importData');
  const end=source.indexOf('async function findObjectiveCandidates',start);
  const importer=source.slice(start,end);
  assert.match(importer,/markerStore\.get\(marker\.id\)/);
  assert.match(importer,/markerStore\.put\(\{\.\.\.marker\}\)/);
  assert.match(importer,/markerStore\.count\(\)/);
  assert.doesNotMatch(importer,/markerStore\.getAll\(\)/);
  assert.doesNotMatch(importer,/new Map\(existingMarkers\.map/);
});


test('supports cancellation and progress callbacks while keeping each import atomic',()=>{
  const fs=require('node:fs');
  const source=fs.readFileSync(require.resolve('../core/genshin-map-catalog-indexeddb'),'utf8');
  const start=source.indexOf('async function importData');
  const end=source.indexOf('async function findObjectiveCandidates',start);
  const importer=source.slice(start,end);
  assert.match(importer,/async function importData\(raw,\{signal,onProgress,batchSize=50\}=\{\}\)/);
  assert.match(importer,/signal\.addEventListener\('abort',onAbort/);
  assert.match(importer,/tx\.abort\(\)/);
  assert.match(importer,/signal\.removeEventListener\('abort',onAbort\)/);
  assert.match(importer,/onProgress\(\{processed:index,total:doc\.markers\.length,added,updated\}\)/);
  assert.match(importer,/if\(resolveWork\)resolveWork\(\)/);
});

test('exposes a user cancel control and progress feedback for official map imports',()=>{
  const fs=require('node:fs');
  const ui=fs.readFileSync(require('node:path').join(__dirname,'../core/genshin-map-catalog-ui.js'),'utf8');
  const html=fs.readFileSync(require('node:path').join(__dirname,'../index.html'),'utf8');
  assert.match(ui,/window\.cancelGenshinOfficialImport=\(\)=>/);
  assert.match(ui,/activeCatalogImportController\.abort\(\)/);
  assert.match(ui,/onProgress:\(\{processed,total\}\)=>/);
  assert.match(html,/id="genshinMapImportCancel"[^>]*onclick="cancelGenshinOfficialImport\(\)"/);
});


test('keeps the abort listener active until the IndexedDB transaction commits',()=>{
  const fs=require('node:fs');
  const source=fs.readFileSync(require.resolve('../core/genshin-map-catalog-indexeddb'),'utf8');
  const start=source.indexOf('async function importData');
  const end=source.indexOf('async function findObjectiveCandidates',start);
  const importer=source.slice(start,end);
  const waitForCommit=importer.indexOf('try{await done;}');
  const removeAbortListener=importer.indexOf('signal.removeEventListener(\'abort\',onAbort)');
  assert.ok(waitForCommit>=0&&removeAbortListener>waitForCommit,
    'cancellation must remain available between the final request and transaction completion');
});


test('processes catalog records in bounded concurrent batches inside the same transaction',()=>{
  const fs=require('node:fs');
  const source=fs.readFileSync(require.resolve('../core/genshin-map-catalog-indexeddb'),'utf8');
  const start=source.indexOf('async function importData');
  const end=source.indexOf('async function findObjectiveCandidates',start);
  const importer=source.slice(start,end);
  assert.match(importer,/const step=Number\.isInteger\(batchSize\)&&batchSize>0\?Math\.min\(batchSize,500\):50/);
  assert.match(importer,/const batch=doc\.markers\.slice\(index,index\+step\)/);
  assert.match(importer,/for\(const marker of batch\)/);
  assert.match(importer,/if\(completed===batch\.length\)[\s\S]*?processBatch\(\)/);
  assert.match(importer,/db\.transaction\(\[MARKERS,SOURCES\],'readwrite'\)/);
  assert.match(importer,/tx\.abort\(\)/);
});


test('counts catalog markers at startup without loading every marker into memory',()=>{
  const fs=require('node:fs');
  const source=fs.readFileSync(require.resolve('../core/genshin-map-catalog-indexeddb'),'utf8');
  const start=source.indexOf('async function load()');
  const end=source.indexOf('async function list(',start);
  const loader=source.slice(start,end);
  assert.match(loader,/objectStore\(MARKERS\)\.count\(\)/);
  assert.match(loader,/objectStore\(SOURCES\)\.getAll\(\)/);
  assert.doesNotMatch(loader,/objectStore\(MARKERS\)\.getAll\(\)/);
  assert.match(loader,/return \{total,sources:sources\.map\(s=>s\.source\)\}/);
});

test('does not start a catalog transaction when cancellation arrives while IndexedDB is opening',()=>{
  const fs=require('node:fs');
  const source=fs.readFileSync(require.resolve('../core/genshin-map-catalog-indexeddb'),'utf8');
  const start=source.indexOf('async function importData');
  const end=source.indexOf('async function findObjectiveCandidates',start);
  const importer=source.slice(start,end);
  assert.match(importer,/const db=await open\(\);\s*if\(signal&&signal\.aborted\)throw new Error\('أُلغي الاستيراد أثناء فتح قاعدة البيانات؛ لم تتغير البيانات'\);\s*const tx=db\.transaction\(\[MARKERS,SOURCES\],'readwrite'\)/);
});

test('filters catalog cursor results by multiple exact region aliases without loading unrelated markers',()=>{
  const fs=require('node:fs');
  const source=fs.readFileSync(require.resolve('../core/genshin-map-catalog-indexeddb'),'utf8');
  const start=source.indexOf('async function list(filters={})');
  const end=source.indexOf('async function importData',start);
  const listing=source.slice(start,end);
  assert.match(listing,/Array\.isArray\(filters\.regions\)/);
  assert.match(listing,/filters\.regions\.includes\(marker\.region\)/);
  const ui=fs.readFileSync(require('node:path').join(__dirname,'../core/genshin-map-catalog-ui.js'),'utf8');
  assert.match(ui,/store\.list\(\{regions:\[region\.id,region\.name,region\.label\]/);
});

test('scopes confirmed marker lookup to the requested region, map, and type before reading candidates',()=>{
  const fs=require('node:fs');
  const source=fs.readFileSync(require('node:path').join(__dirname,'../core/genshin-map-catalog-ui.js'),'utf8');
  const start=source.indexOf('window.findGenshinMarkersByConfirmedType');
  const end=source.indexOf('window.matchGenshinCalibrationAnchorsToCatalog',start);
  const lookup=source.slice(start,end);
  assert.match(lookup,/store\.list\(\{region,mapId,type:confirmedType\}\)/);
  assert.doesNotMatch(lookup,/store\.list\(\)/);
});

test('provides direct marker ID reads for small calibration reference sets',()=>{
  const fs=require('node:fs');
  const source=fs.readFileSync(require.resolve('../core/genshin-map-catalog-indexeddb'),'utf8');
  assert.match(source,/async function getMarkersByIds\(ids\)/);
  assert.match(source,/unique\.map\(id=>requestResult\(tx\.objectStore\(MARKERS\)\.get\(id\)\)\)/);
  assert.match(source,/getMarkersByIds,getMarkerStatuses/);
  const ui=fs.readFileSync(require('node:path').join(__dirname,'../core/genshin-map-catalog-ui.js'),'utf8');
  const start=ui.indexOf('window.matchGenshinCalibrationAnchorsToCatalog');
  const end=ui.indexOf('window.assessGenshinWaypointFromPlayerPosition',start);
  const matching=ui.slice(start,end);
  assert.match(matching,/store\.getMarkersByIds\(referenceIds\)/);
  assert.doesNotMatch(matching,/store\.list\(\)/);
});
