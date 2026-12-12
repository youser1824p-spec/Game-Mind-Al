'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {createGenshinMapCatalogStore,assessPlayerRelativeWaypoint}=require('../core/genshin-map-catalog');

function storage(){
  const values=new Map();
  return {getItem:k=>values.has(k)?values.get(k):null,setItem:(k,v)=>values.set(k,v)};
}
const doc=(markers)=>({version:1,source:{name:'Test source',url:'https://example.test/map',license:'CC0'},markers});

test('imports validated markers and filters them by region and type',()=>{
  const store=createGenshinMapCatalogStore();
  const result=store.importData(doc([
    {id:'m-1',type:'chest',region:'Mondstadt',title:'صندوق',x:12.5,y:-8},
    {id:'l-1',type:'oculus',region:'Liyue',title:'Oculus',x:2,y:3}
  ]));
  assert.equal(result.added,2);
  assert.equal(store.list({region:'Mondstadt',type:'chest'})[0].x,12.5);
  assert.deepEqual(store.stats('Liyue'),{region:'Liyue',total:1,byType:[{type:'oculus',count:1}]});
});

test('merges without replacing existing IDs and records source once',()=>{
  const store=createGenshinMapCatalogStore();
  store.importData(doc([{id:'same',region:'Mondstadt',title:'الاسم الأصلي'}]));
  const result=store.importData(doc([
    {id:'same',region:'Mondstadt',title:'اسم بديل',status:'done'},
    {id:'new',region:'Liyue',title:'موقع جديد'}
  ]));
  assert.deepEqual({added:result.added,duplicates:result.duplicates,total:result.total},{added:1,duplicates:1,total:2});
  assert.equal(store.list().find(x=>x.id==='same').title,'الاسم الأصلي');
});

test('rejects missing provenance, duplicate IDs, malformed coordinates and bad JSON',()=>{
  const store=createGenshinMapCatalogStore();
  assert.throws(()=>store.importData('{broken'),/JSON صالح/);
  assert.throws(()=>store.importData({version:1,markers:[]}),/مصدر المواقع/);
  assert.throws(()=>store.importData(doc([{id:'x',region:'A',title:'1'},{id:'x',region:'A',title:'2'}])),/معرّفات مكررة/);
  assert.throws(()=>store.importData(doc([{id:'x',region:'A',title:'1',x:Infinity,y:0}])),/إحداثيات/);
  assert.equal(store.list().length,0);
});

test('filters map markers by a user-confirmed type and exact region, map, and floor',()=>{
 const {findMarkersByConfirmedType}=require('../core/genshin-map-catalog');
 const markers=[
  {id:'chest-a',type:'chest',region:'Mondstadt',mapId:1,floor:'Surface',title:'Chest A'},
  {id:'chest-b',type:'chest',region:'Mondstadt',mapId:1,floor:'Basement',title:'Chest B'},
  {id:'chest-c',type:'chest',region:'Liyue',mapId:2,floor:'Surface',title:'Chest C'},
  {id:'statue-a',type:'statue',region:'Mondstadt',mapId:1,floor:'Surface',title:'Statue'}
 ];
 const result=findMarkersByConfirmedType(markers,{confirmedType:'chest',region:'Mondstadt',mapId:1,floor:'Surface'});
 assert.equal(result.available,true);
 assert.deepEqual(result.candidates.map(item=>item.marker.id),['chest-a']);
 assert.equal(result.candidates[0].autoNavigationAllowed,false);
 assert.equal(result.candidates[0].requiresWorldPositionConfirmation,true);
});

test('requires a confirmed known marker type and region before catalog filtering',()=>{
 const {findMarkersByConfirmedType}=require('../core/genshin-map-catalog');
 const markers=[{id:'a',type:'chest',region:'Mondstadt',title:'Chest'}];
 assert.equal(findMarkersByConfirmedType(markers,{confirmedType:'chest'}).available,false);
 assert.equal(findMarkersByConfirmedType(markers,{confirmedType:'other',region:'Mondstadt'}).available,false);
 assert.equal(findMarkersByConfirmedType(markers,{confirmedType:'chest',region:'Mondstadt'}).candidates.length,1);
});

test('infers a unique explicit marker type from the session goal and filters conflicting catalog types',()=>{
 const {inferObjectiveTypeFromGoal}=require('../core/genshin-map-catalog');
 const store=createGenshinMapCatalogStore();
 store.importData(doc([
  {id:'chest',type:'chest',region:'Mondstadt',title:'Windrise'},
  {id:'statue',type:'statue',region:'Mondstadt',title:'Windrise'},
  {id:'waypoint',type:'waypoint',region:'Mondstadt',title:'Windrise'}
 ]));
 assert.equal(inferObjectiveTypeFromGoal('Find the chest at Windrise').type,'chest');
 assert.deepEqual(store.findObjectiveCandidates({goal:'Find the chest at Windrise'}).map(x=>x.marker.id),['chest']);
 assert.equal(inferObjectiveTypeFromGoal('Find a chest and statue').available,false);
 assert.equal(inferObjectiveTypeFromGoal('Explore Windrise').available,false);
});

test('applies optional map and floor constraints to exact objective title matches',()=>{
 const store=createGenshinMapCatalogStore();
 store.importData(doc([
  {id:'a',type:'chest',region:'Mondstadt',mapId:1,floor:'Surface',title:'Precious Chest'},
  {id:'b',type:'chest',region:'Mondstadt',mapId:1,floor:'Basement',title:'Precious Chest'},
  {id:'c',type:'chest',region:'Mondstadt',mapId:2,floor:'Surface',title:'Precious Chest'}
 ]));
 assert.deepEqual(store.findObjectiveCandidates({goal:'Find Precious Chest',mapId:1,floor:'Surface'}).map(x=>x.marker.id),['a']);
});

test('returns only exact title matches for objective and visible screen evidence',()=>{
  const store=createGenshinMapCatalogStore();
  store.importData(doc([
    {id:'waypoint-1',type:'waypoint',region:'Mondstadt',title:'Windrise Statue',x:10,y:20},
    {id:'quest-1',type:'world_quest',region:'Mondstadt',title:'The Outlander Who Caught the Wind',x:30,y:40},
    {id:'other-1',type:'chest',region:'Mondstadt',title:'Ancient Chest',x:50,y:60}
  ]));
  const byGoal=store.findObjectiveCandidates({goal:'Complete The Outlander Who Caught the Wind'});
  assert.deepEqual(byGoal.map(item=>item.marker.id),['quest-1']);
  assert.deepEqual(byGoal[0].evidence,{goalTitleMatch:true,screenTitleMatch:false});
  assert.equal(byGoal[0].hasCoordinates,true);
  assert.equal(byGoal[0].screenTitleVisible,false);
  assert.equal(byGoal[0].requiresWorldPositionConfirmation,true);
  assert.equal(byGoal[0].autoNavigationAllowed,false);
  const byScreen=store.findObjectiveCandidates({visibleText:'Quest: The Outlander Who Caught the Wind'});
  assert.deepEqual(byScreen.map(item=>item.marker.id),['quest-1']);
  assert.deepEqual(byScreen[0].evidence,{goalTitleMatch:false,screenTitleMatch:true});
  assert.equal(byScreen[0].screenTitleVisible,true);
  assert.equal(byScreen[0].requiresWorldPositionConfirmation,true);
  assert.deepEqual(store.findObjectiveCandidates({goal:'Explore the area',visibleText:'A quest is available'}),[]);
  assert.deepEqual(store.findObjectiveCandidates({goal:'Complete The Outlander Who Caught the Wind',region:'Liyue'}),[]);
});

test('rejects catalog title matches that occur only inside a larger OCR or goal token',()=>{
  const store=createGenshinMapCatalogStore();
  store.importData(doc([
    {id:'short-title',type:'other',region:'Mondstadt',title:'Windrise'},
    {id:'long-title',type:'other',region:'Mondstadt',title:'Windrise Statue'}
  ]));
  assert.deepEqual(store.findObjectiveCandidates({goal:'Visit Windrisesomething'}),[]);
  assert.deepEqual(store.findObjectiveCandidates({visibleText:'WindriseStatue'}),[]);
  const exact=store.findObjectiveCandidates({visibleText:'Location: Windrise Statue!'});
  assert.deepEqual(exact.map(item=>item.marker.id),['long-title']);
});

test('normalizes Arabic punctuation and diacritics without enabling automatic navigation',()=>{
  const store=createGenshinMapCatalogStore();
  store.importData(doc([{id:'arabic-marker',type:'world_quest',region:'Sumeru',title:'ساعي الريح',x:7,y:9}]));
  const matches=store.findObjectiveCandidates({goal:'أكمل مهمة ساعي الريح'});
  assert.equal(matches.length,1);
  assert.equal(matches[0].evidence.goalTitleMatch,true);
  assert.equal(matches[0].autoNavigationAllowed,false);
  assert.equal(matches[0].requiresWorldPositionConfirmation,true);
});

test('calculates player-relative waypoint direction only from fresh calibrated same-map position',()=>{
  const candidate={marker:{id:'teyvat:10',mapId:2,region:'Mondstadt',floor:'Ground',x:30,y:40}};
  const position={verified:true,source:'calibrated_minimap',mapId:2,region:'Mondstadt',floor:'Ground',x:10,y:20,capturedAtMs:9000,confidence:0.97};
  const result=assessPlayerRelativeWaypoint(candidate,position,{nowMs:10000});
  assert.equal(result.verified,true);
  assert.equal(result.canGuideMovement,true);
  assert.deepEqual(result.delta,{x:20,y:20});
  assert.equal(result.distanceMapUnits,Math.sqrt(800));
  assert.equal(result.bearingDegrees,45);
});

test('fails closed for unverified, stale, low-confidence, wrong-map, wrong-region, and wrong-floor positions',()=>{
  const candidate={marker:{id:'teyvat:10',mapId:2,region:'Mondstadt',floor:'Ground',x:30,y:40}};
  const base={verified:true,source:'calibrated_minimap',mapId:2,region:'Mondstadt',floor:'Ground',x:10,y:20,capturedAtMs:9000,confidence:0.97};
  const assess=position=>assessPlayerRelativeWaypoint(candidate,position,{nowMs:10000});
  assert.equal(assess({...base,verified:false}).canGuideMovement,false);
  assert.equal(assess({...base,source:'ocr_guess'}).canGuideMovement,false);
  assert.equal(assess({...base,capturedAtMs:1}).canGuideMovement,false);
  assert.equal(assess({...base,confidence:0.5}).canGuideMovement,false);
  assert.equal(assess({...base,mapId:3}).canGuideMovement,false);
  assert.equal(assess({...base,region:'Liyue'}).canGuideMovement,false);
  assert.equal(assess({...base,floor:'Underground'}).canGuideMovement,false);
  assert.equal(assess(null).canGuideMovement,false);
});

test('rejects waypoint assessment when destination lacks map identity or coordinates',()=>{
  assert.equal(assessPlayerRelativeWaypoint({marker:{x:1,y:2,region:'Mondstadt'}},null).canGuideMovement,false);
  assert.equal(assessPlayerRelativeWaypoint({marker:{mapId:2,x:1,region:'Mondstadt'}},null).canGuideMovement,false);
});

test('does not return map candidates without a complete exact marker title',()=>{
  const store=createGenshinMapCatalogStore();
  store.importData(doc([{id:'m',type:'waypoint',region:'Mondstadt',title:'Windrise Statue',x:1,y:2}]));
  assert.deepEqual(store.findObjectiveCandidates({goal:'Go to Windrise'}),[]);
  assert.deepEqual(store.findObjectiveCandidates({visibleText:'Statue discovered'}),[]);
  assert.throws(()=>store.findObjectiveCandidates({goal:'Windrise',limit:0}),/حد نتائج/);
});

test('ranks exact current-screen matches above goal-only matches with explicit reasons',()=>{
 const candidates=[
  {marker:{id:'goal',type:'chest',region:'Mondstadt',mapId:4,floor:'Surface',title:'Windrise Chest'},
   evidence:{goalTitleMatch:true,screenTitleMatch:false}},
  {marker:{id:'screen',type:'chest',region:'Mondstadt',mapId:4,floor:'Surface',title:'Nearby Chest'},
   evidence:{goalTitleMatch:false,screenTitleMatch:true}}
 ];
 const ranked=require('../core/genshin-map-catalog').rankObjectiveCandidates(candidates,{
  region:'Mondstadt',mapId:4,floor:'Surface',frameCapturedAtMs:1000,currentFrameCapturedAtMs:1200
 });
 assert.equal(ranked[0].marker.id,'screen');
 assert.equal(ranked[0].ranking.score,100);
 assert.equal(ranked[0].ranking.eligibleForManualReview,true);
 assert.match(ranked[0].ranking.reasons.join(' '),/ظاهر نصياً/);
 assert.equal(ranked[1].marker.id,'goal');
 assert.equal(ranked[1].ranking.score,60);
 assert.equal(ranked.every(item=>item.autoNavigationAllowed===false),true);
 assert.equal(ranked.every(item=>item.requiresWorldPositionConfirmation===true),true);
});

test('blocks candidate ranking when map identity is incomplete or mismatched',()=>{
 const {rankObjectiveCandidates}=require('../core/genshin-map-catalog');
 const candidate={marker:{id:'m',type:'chest',region:'Mondstadt',mapId:4,floor:'Surface'},
  evidence:{goalTitleMatch:true}};
 const incomplete=rankObjectiveCandidates([candidate],{
  region:'Mondstadt',mapId:4,floor:'',frameCapturedAtMs:100,currentFrameCapturedAtMs:100
 })[0];
 assert.equal(incomplete.ranking.eligibleForManualReview,false);
 assert.equal(incomplete.ranking.status,'incomplete_map_identity');
 const mismatch=rankObjectiveCandidates([candidate],{
  region:'Liyue',mapId:4,floor:'Surface',frameCapturedAtMs:100,currentFrameCapturedAtMs:100
 })[0];
 assert.equal(mismatch.ranking.eligibleForManualReview,false);
 assert.equal(mismatch.ranking.status,'map_identity_mismatch');
});

test('blocks stale or replaced OCR frames and mismatched explicit objective types',()=>{
 const {rankObjectiveCandidates}=require('../core/genshin-map-catalog');
 const candidate={marker:{id:'m',type:'statue',region:'Mondstadt',mapId:4,floor:'Surface'},
  intentType:'chest',evidence:{screenTitleMatch:true}};
 const stale=rankObjectiveCandidates([candidate],{
  region:'Mondstadt',mapId:4,floor:'Surface',frameCapturedAtMs:100,currentFrameCapturedAtMs:1800
 })[0];
 assert.equal(stale.ranking.status,'stale_frame');
 assert.equal(stale.ranking.eligibleForManualReview,false);
 const wrongType=rankObjectiveCandidates([candidate],{
  region:'Mondstadt',mapId:4,floor:'Surface',frameCapturedAtMs:100,currentFrameCapturedAtMs:100
 })[0];
 assert.equal(wrongType.ranking.status,'objective_type_mismatch');
 assert.equal(wrongType.ranking.eligibleForManualReview,false);
});

test('persists and restores catalog entries',()=>{
  const s=storage(),first=createGenshinMapCatalogStore({storage:s});
  first.importData(doc([{id:'saved',region:'Fontaine',title:'محفوظ'}]));
  const second=createGenshinMapCatalogStore({storage:s});
  assert.equal(second.load()[0].id,'saved');
});

test('rolls back in-memory changes when persistence fails',()=>{
  let fail=false;
  const s={value:null,getItem(){return this.value;},setItem(k,v){if(fail)throw new Error('disk full');this.value=v;}};
  const store=createGenshinMapCatalogStore({storage:s});
  store.importData(doc([{id:'safe',region:'Inazuma',title:'موجود'}]));
  fail=true;
  assert.throws(()=>store.importData(doc([{id:'extra',region:'Liyue',title:'جديد'}])),/تعذر حفظ/);
  assert.deepEqual(store.list().map(x=>x.id),['safe']);
});

test('compares projected minimap positions to catalog markers without enabling movement',()=>{
 const {assessProjectedWaypointCandidate}=require('../core/genshin-map-catalog');
 const candidate={marker:{id:'wp-1',type:'waypoint',mapId:4,region:'Mondstadt',floor:'Surface',x:30,y:45}};
 const position={available:true,verified:false,canGuideMovement:false,
  source:'manually_selected_marker_with_calibrated_transform',
  mapId:'4',region:'Mondstadt',floor:'Surface',x:25,y:40,capturedAtMs:9000};
 const result=assessProjectedWaypointCandidate(candidate,position,{nowMs:9500,maxDistance:20});
 assert.equal(result.available,true);
 assert.equal(result.verified,false);
 assert.equal(result.canGuideMovement,false);
 assert.equal(result.distanceMapUnits,Math.sqrt(50));
 assert.equal(result.status,'spatial_candidate_unverified');
});

test('rejects projected catalog matches for mismatched map identity, region, floor, or stale frames',()=>{
 const {assessProjectedWaypointCandidate}=require('../core/genshin-map-catalog');
 const candidate={marker:{id:'wp-1',mapId:4,region:'Mondstadt',floor:'Surface',x:30,y:45}};
 const base={available:true,verified:false,canGuideMovement:false,
  source:'manually_selected_marker_with_calibrated_transform',
  mapId:'4',region:'Mondstadt',floor:'Surface',x:25,y:40,capturedAtMs:9000};
 const cases=[{...base,mapId:'5'},{...base,region:'Liyue'},
  {...base,floor:'Underground'},{...base,capturedAtMs:7000}];
 for(const position of cases){
  const result=assessProjectedWaypointCandidate(candidate,position,{nowMs:9500,maxAgeMs:1500});
  assert.equal(result.available,false);
  assert.equal(result.canGuideMovement,false);
 }
});


test('reports region map and floor identity checks independently for manual review',()=>{
 const {rankObjectiveCandidates}=require('../core/genshin-map-catalog');
 const candidate={marker:{id:'m',type:'chest',region:'Mondstadt',mapId:4,floor:'Surface'},
  evidence:{screenTitleMatch:true}};
 const cases=[
  {identity:{complete:true,regionMatch:false,mapIdMatch:true,floorMatch:true,allMatch:false},options:{region:'Liyue',mapId:4,floor:'Surface'}},
  {identity:{complete:true,regionMatch:true,mapIdMatch:false,floorMatch:true,allMatch:false},options:{region:'Mondstadt',mapId:5,floor:'Surface'}},
  {identity:{complete:true,regionMatch:true,mapIdMatch:true,floorMatch:false,allMatch:false},options:{region:'Mondstadt',mapId:4,floor:'Underground'}}
 ];
 for(const item of cases){
  const result=rankObjectiveCandidates([candidate],{
   ...item.options,frameCapturedAtMs:100,currentFrameCapturedAtMs:100
  })[0];
  assert.deepEqual(result.ranking.identityChecks,item.identity);
  assert.equal(result.ranking.eligibleForManualReview,false);
  assert.equal(result.autoNavigationAllowed,false);
 }
});


test('matches calibration anchors only to exact imported catalog references and full map identity',()=>{
 const {matchCalibrationAnchorsToCatalog}=require('../core/genshin-map-catalog');
 const markers=[
  {id:'ref-a',type:'waypoint',mapId:4,region:'Mondstadt',floor:'Surface',title:'A',x:0,y:0},
  {id:'ref-b',type:'waypoint',mapId:4,region:'Mondstadt',floor:'Surface',title:'B',x:100,y:0},
  {id:'ref-c',type:'chest',mapId:4,region:'Mondstadt',floor:'Surface',title:'C',x:0,y:100},
  {id:'ref-d',type:'statue',mapId:4,region:'Mondstadt',floor:'Surface',title:'D',x:100,y:100}
 ];
 const anchors=markers.map((marker,index)=>({referenceId:marker.id,
  minimap:{x:index%2,y:index>1?1:0},world:{x:marker.x,y:marker.y}}));
 const result=matchCalibrationAnchorsToCatalog(markers,anchors,{mapId:'4',region:'Mondstadt',floor:'Surface'});
 assert.equal(result.available,true);
 assert.equal(result.verified,false);
 assert.equal(result.canGuideMovement,false);
 assert.equal(result.matches.length,4);
 assert.equal(result.matches[0].sourceVerified,true);
 const cases=[
  {anchors:anchors.map((a,i)=>i===0?{...a,referenceId:'not-in-catalog'}:a)},
  {anchors:anchors.map((a,i)=>i===1?{...a,world:{x:101,y:0}}:a)},
  {anchors:anchors.map((a,i)=>i===2?{...a,referenceId:'ref-a'}:a)},
  {mapId:'5'},
  {region:'Liyue'},
  {floor:'Underground'}
 ];
 for(const item of cases){
  const checked=matchCalibrationAnchorsToCatalog(markers,item.anchors||anchors,{
   mapId:item.mapId||'4',region:item.region||'Mondstadt',floor:item.floor||'Surface'
  });
  assert.equal(checked.available,false);
  assert.equal(checked.canGuideMovement,false);
 }
});

test('rejects catalog calibration anchors without source coordinates or complete floor identity',()=>{
 const {matchCalibrationAnchorsToCatalog}=require('../core/genshin-map-catalog');
 const markers=[
  {id:'a',mapId:1,region:'Mondstadt',floor:'Surface',title:'A',x:0,y:0},
  {id:'b',mapId:1,region:'Mondstadt',floor:'Surface',title:'B',x:100,y:0},
  {id:'c',mapId:1,region:'Mondstadt',floor:'Surface',title:'C',x:0,y:100},
  {id:'d',mapId:1,region:'Mondstadt',floor:'Surface',title:'D',x:100,y:100}
 ];
 const anchors=markers.map((m,i)=>({referenceId:m.id,minimap:{x:i%2,y:i>1?1:0},world:{x:m.x,y:m.y}}));
 const missingCoordinate=markers.map((m,i)=>i===2?({...m,x:undefined}):m);
 assert.equal(matchCalibrationAnchorsToCatalog(missingCoordinate,anchors,
  {mapId:1,region:'Mondstadt',floor:'Surface'}).available,false);
 assert.equal(matchCalibrationAnchorsToCatalog(markers,anchors,
  {mapId:1,region:'Mondstadt',floor:''}).available,false);
});


test('rejects distinct catalog references that conflict by sharing calibration coordinates',()=>{
 const {matchCalibrationAnchorsToCatalog}=require('../core/genshin-map-catalog');
 const markers=[
  {id:'a',mapId:4,region:'Mondstadt',floor:'Surface',title:'A',x:0,y:0},
  {id:'b',mapId:4,region:'Mondstadt',floor:'Surface',title:'B',x:100,y:0},
  {id:'c',mapId:4,region:'Mondstadt',floor:'Surface',title:'C',x:0,y:100},
  {id:'d',mapId:4,region:'Mondstadt',floor:'Surface',title:'D',x:100,y:100}
 ];
 const conflicting=markers.map((marker,index)=>index===3?({...marker,x:0,y:0}):marker);
 const anchors=conflicting.map((marker,index)=>({referenceId:marker.id,
  minimap:{x:index%2,y:index>1?1:0},world:{x:marker.x,y:marker.y}}));
 const result=matchCalibrationAnchorsToCatalog(conflicting,anchors,
  {mapId:4,region:'Mondstadt',floor:'Surface'});
 assert.equal(result.available,false);
 assert.equal(result.verified,false);
 assert.equal(result.canGuideMovement,false);
 assert.match(result.reason,/تعارض في مصدر الإحداثيات/);
});

test('reports coordinate conflict checks for unique catalog calibration references',()=>{
 const {matchCalibrationAnchorsToCatalog}=require('../core/genshin-map-catalog');
 const markers=[
  {id:'a',mapId:4,region:'Mondstadt',floor:'Surface',title:'A',x:0,y:0},
  {id:'b',mapId:4,region:'Mondstadt',floor:'Surface',title:'B',x:100,y:0},
  {id:'c',mapId:4,region:'Mondstadt',floor:'Surface',title:'C',x:0,y:100},
  {id:'d',mapId:4,region:'Mondstadt',floor:'Surface',title:'D',x:100,y:100}
 ];
 const anchors=markers.map((marker,index)=>({referenceId:marker.id,
  minimap:{x:index%2,y:index>1?1:0},world:{x:marker.x,y:marker.y}}));
 const result=matchCalibrationAnchorsToCatalog(markers,anchors,
  {mapId:4,region:'Mondstadt',floor:'Surface'});
 assert.equal(result.available,true);
 assert.deepEqual(result.sourceConflictChecks,{
  duplicateIdsRejected:true,duplicateCoordinatesRejected:true,
  coordinateTolerance:1e-6,uniqueAnchorCoordinates:true
 });
 assert.equal(result.matches.every(match=>typeof match.type==='string'),true);
});


test('normalizes and detects duplicate marker IDs in one pass without a second ID array',()=>{
  const fs=require('node:fs');
  const source=fs.readFileSync(require.resolve('../core/genshin-map-catalog'),'utf8');
  const start=source.indexOf('function normalizeDocument');
  const end=source.indexOf('function normalizeMatchText',start);
  const normalizer=source.slice(start,end);
  assert.match(normalizer,/const markers=\[\],ids=new Set\(\)/);
  assert.match(normalizer,/for\(const rawMarker of data\.markers\)/);
  assert.match(normalizer,/ids\.has\(marker\.id\)/);
  assert.doesNotMatch(normalizer,/new Set\(markers\.map/);
  const store=createGenshinMapCatalogStore();
  assert.throws(()=>store.importData(doc([
    {id:'duplicate',region:'Mondstadt',title:'A'},
    {id:'duplicate',region:'Mondstadt',title:'B'}
  ])),/معرّفات مكررة/);
  assert.equal(store.list().length,0);
});
