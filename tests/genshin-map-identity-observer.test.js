'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {suggestMarkerTypeFromOcr,confirmMarkerTypeSuggestion,suggestRegionFromOcr,suggestFloorFromOcr,compareRegionIdentity,confirmRegionSuggestion,confirmFloorSuggestion,compareFloorIdentity,analyzeIdentitySequence}=require('../core/genshin-map-identity-observer');
const regions=[
 {id:'Mondstadt',name:'Mondstadt',label:'موندشتات',aliases:['City of Freedom']},
 {id:'Liyue',name:'Liyue',label:'ليوِييه'},
 {id:'Enkanomiya',name:'Enkanomiya',label:'إنكانوميا'}
];

test('suggests marker type only from an explicit unique OCR label and requires confirmation',()=>{
 const result=suggestMarkerTypeFromOcr('Precious Chest');
 assert.equal(result.available,true);
 assert.equal(result.candidate.type,'chest');
 assert.equal(result.confirmed,false);
 assert.equal(confirmMarkerTypeSuggestion(result).available,false);
 const confirmed=confirmMarkerTypeSuggestion(result,{userConfirmed:true});
 assert.equal(confirmed.available,true);
 assert.equal(confirmed.type,'chest');
});

test('supports explicit Arabic marker labels and rejects ambiguous or visual-only evidence',()=>{
 assert.equal(suggestMarkerTypeFromOcr('تمثال السبعة').candidate.type,'statue');
 const ambiguous=suggestMarkerTypeFromOcr('Chest beside a Statue');
 assert.equal(ambiguous.available,false);
 assert.equal(ambiguous.ambiguous,true);
 assert.equal(suggestMarkerTypeFromOcr('bright circular icon').available,false);
 assert.equal(suggestMarkerTypeFromOcr('teleportwaypoint').available,false);
});

test('suggests one region from an explicit OCR label without auto-confirming it',()=>{
 const result=suggestRegionFromOcr({text:'Mondstadt City'},regions);
 assert.equal(result.available,true);
 assert.equal(result.confirmed,false);
 assert.equal(result.candidate.mapId,'Mondstadt');
 assert.equal(confirmRegionSuggestion(result).available,false);
});

test('matches Arabic region labels after normalization',()=>{
 const result=suggestRegionFromOcr('منطقة موندشتات',regions);
 assert.equal(result.available,true);
 assert.equal(result.candidate.region,'Mondstadt');
});

test('rejects ambiguous OCR containing multiple region names',()=>{
 const result=suggestRegionFromOcr('Mondstadt then Liyue',regions);
 assert.equal(result.available,false);
 assert.equal(result.ambiguous,true);
 assert.equal(result.candidates.length,2);
});

test('does not infer floor from region text and requires explicit user confirmation',()=>{
 const result=suggestRegionFromOcr('Enkanomiya',regions);
 const confirmed=confirmRegionSuggestion(result,{userConfirmed:true});
 assert.equal(confirmed.available,true);
 assert.equal(confirmed.floor,null);
 assert.equal(confirmed.confirmed,true);
});

test('rejects missing or unknown OCR identity text',()=>{
 assert.equal(suggestRegionFromOcr('',regions).available,false);
 assert.equal(suggestRegionFromOcr('A random dialogue line',regions).available,false);
});

test('reports a possible region change without mutating the current identity',()=>{
 const suggestion=suggestRegionFromOcr('Liyue Harbor',regions);
 const current={mapId:'Mondstadt',region:'Mondstadt',floor:'Ground'};
 const change=compareRegionIdentity(current,suggestion);
 assert.equal(change.available,true);
 assert.equal(change.changed,true);
 assert.equal(current.region,'Mondstadt');
 assert.equal(current.floor,'Ground');
});

test('reports unchanged region when OCR suggestion matches current identity',()=>{
 const suggestion=suggestRegionFromOcr('Mondstadt',regions);
 const change=compareRegionIdentity({mapId:'Mondstadt',region:'Mondstadt'},suggestion);
 assert.equal(change.changed,false);
});

test('suggests a floor only when OCR matches one imported floor label',()=>{
 const floors=[{name:'Underground'},{name:'Ground'}];
 const result=suggestFloorFromOcr('Underground',floors);
 assert.equal(result.available,true);
 assert.equal(result.confirmed,false);
 assert.equal(result.candidate.floor,'Underground');
 assert.equal(confirmFloorSuggestion(result).available,false);
});

test('rejects ambiguous or absent imported floor labels',()=>{
 assert.equal(suggestFloorFromOcr('Ground and Underground',[{name:'Ground'},{name:'Underground'}]).ambiguous,true);
 assert.equal(suggestFloorFromOcr('A dialogue line',[{name:'Ground'}]).available,false);
 assert.equal(suggestFloorFromOcr('Ground',[]).available,false);
});

test('floor identity is applied only after explicit confirmation',()=>{
 const result=suggestFloorFromOcr('Underground',[{name:'Underground'}]);
 const confirmed=confirmFloorSuggestion(result,{userConfirmed:true});
 assert.equal(confirmed.available,true);
 assert.equal(confirmed.floor,'Underground');
 assert.equal(confirmed.confirmed,true);
});

test('detects a possible floor change without mutating the saved floor',()=>{
 const currentFloor='Ground';
 const suggestion=suggestFloorFromOcr('Underground',[{name:'Ground'},{name:'Underground'}]);
 const comparison=compareFloorIdentity(currentFloor,suggestion);
 assert.equal(comparison.changed,true);
 assert.equal(currentFloor,'Ground');
});

test('accepts region and floor suggestions only when repeated across three fresh frames',()=>{
 const frames=[
  {ocr:'Mondstadt Ground',capturedAtMs:100},
  {ocr:'Mondstadt Ground',capturedAtMs:200},
  {ocr:'Mondstadt Ground',capturedAtMs:300}
 ];
 const result=analyzeIdentitySequence(frames,{
  regions,floorRecords:[{name:'Ground'},{name:'Underground'}],
  currentIdentity:{region:'Liyue',floor:'Underground'},nowCapturedAtMs:300
 });
 assert.equal(result.available,true);
 assert.equal(result.frameCount,3);
 assert.equal(result.regionSuggestion.candidate.region,'Mondstadt');
 assert.equal(result.floorSuggestion.candidate.floor,'Ground');
 assert.equal(result.regionChanged,true);
 assert.equal(result.floorChanged,true);
 assert.equal(result.confirmed,false);
});

test('rejects identity sequences with repeated timestamps or stale frames',()=>{
 const repeated=analyzeIdentitySequence([
  {ocr:'Mondstadt Ground',capturedAtMs:100},
  {ocr:'Mondstadt Ground',capturedAtMs:100},
  {ocr:'Mondstadt Ground',capturedAtMs:300}
 ],{regions,floorRecords:[{name:'Ground'}],nowCapturedAtMs:300});
 assert.equal(repeated.available,false);
 const stale=analyzeIdentitySequence([
  {ocr:'Mondstadt Ground',capturedAtMs:100},
  {ocr:'Mondstadt Ground',capturedAtMs:200},
  {ocr:'Mondstadt Ground',capturedAtMs:300}
 ],{regions,floorRecords:[{name:'Ground'}],nowCapturedAtMs:3000,maxAgeMs:1500});
 assert.equal(stale.available,false);
});

test('rejects conflicting region readings rather than selecting a frame at random',()=>{
 const result=analyzeIdentitySequence([
  {ocr:'Mondstadt',capturedAtMs:100},
  {ocr:'Liyue',capturedAtMs:200},
  {ocr:'',capturedAtMs:300}
 ],{regions,nowCapturedAtMs:300});
 assert.equal(result.available,false);
});

test('checks repeated floor labels using the already selected region when OCR omits its name',()=>{
 const frames=[
  {ocr:'Ground',capturedAtMs:100},
  {ocr:'Ground',capturedAtMs:200},
  {ocr:'Ground',capturedAtMs:300}
 ];
 const result=analyzeIdentitySequence(frames,{
  regions,floorRecords:[{name:'Ground'},{name:'Underground'}],
  currentIdentity:{region:'Mondstadt',floor:'Underground'},
  nowCapturedAtMs:300,requireRegion:false
 });
 assert.equal(result.available,true);
 assert.equal(result.regionSuggestion.candidate.region,'Mondstadt');
 assert.equal(result.floorSuggestion.candidate.floor,'Ground');
});

test('rejects floor analysis when OCR consistently names a different region than the selected one',()=>{
 const result=analyzeIdentitySequence([
  {ocr:'Liyue Ground',capturedAtMs:100},
  {ocr:'Liyue Ground',capturedAtMs:200},
  {ocr:'Liyue Ground',capturedAtMs:300}
 ],{
  regions,floorRecords:[{name:'Ground'}],
  currentIdentity:{region:'Mondstadt'},nowCapturedAtMs:300,requireRegion:false
 });
 assert.equal(result.available,false);
});

test('rejects even a single contradictory region or floor reading during a sequence',()=>{
 const regionConflict=analyzeIdentitySequence([
  {ocr:'Mondstadt Ground',capturedAtMs:100},
  {ocr:'Liyue Ground',capturedAtMs:200},
  {ocr:'Mondstadt Ground',capturedAtMs:300}
 ],{regions,floorRecords:[{name:'Ground'}],nowCapturedAtMs:300});
 assert.equal(regionConflict.available,false);
 assert.match(regionConflict.reason,/منطقتان مختلفتان/);

 const floorConflict=analyzeIdentitySequence([
  {ocr:'Mondstadt Ground',capturedAtMs:100},
  {ocr:'Mondstadt Underground',capturedAtMs:200},
  {ocr:'Mondstadt Ground',capturedAtMs:300}
 ],{regions,floorRecords:[{name:'Ground'},{name:'Underground'}],
   currentIdentity:{region:'Mondstadt'},nowCapturedAtMs:300,requireRegion:false});
 assert.equal(floorConflict.available,false);
 assert.match(floorConflict.reason,/طوابق مختلفة/);
});


test('strict identity mode requires the same recognized region in every OCR frame',()=>{
 const result=analyzeIdentitySequence([
  {ocr:'Mondstadt Ground',capturedAtMs:100},
  {ocr:'',capturedAtMs:200},
  {ocr:'Mondstadt Ground',capturedAtMs:300}
 ],{regions,floorRecords:[{name:'Ground'}],nowCapturedAtMs:300,requireRegionEveryFrame:true});
 assert.equal(result.available,false);
 assert.match(result.reason,/كل إطار/);
});

test('strict identity mode requires the same recognized floor in every OCR frame',()=>{
 const result=analyzeIdentitySequence([
  {ocr:'Ground',capturedAtMs:100},
  {ocr:'',capturedAtMs:200},
  {ocr:'Ground',capturedAtMs:300}
 ],{regions,floorRecords:[{name:'Ground'}],currentIdentity:{region:'Mondstadt'},nowCapturedAtMs:300,requireRegion:false,requireFloorEveryFrame:true});
 assert.equal(result.available,false);
 assert.match(result.reason,/كل إطار/);
});
