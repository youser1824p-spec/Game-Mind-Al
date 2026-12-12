'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {rectangle,buildObservation,assessUserGuidedHeadingReference}=require('../core/genshin-minimap-observation');

test('builds a normalized minimap frame from two manually selected corners',()=>{
  assert.deepEqual(rectangle({x:0.7,y:0.05},{x:0.96,y:0.34}),{
    left:0.7,top:0.05,right:0.96,bottom:0.34
  });
});

test('records player marker only as a pixel-relative observation, never world coordinates',()=>{
  const rect=rectangle({x:0.7,y:0.05},{x:0.96,y:0.34});
  const result=buildObservation({
    rect,playerMarker:{x:0.83,y:0.195},frameCapturedAtMs:9000,nowMs:9500
  });
  assert.equal(result.available,true);
  assert.equal(result.source,'manually_calibrated_minimap_pixels');
  assert.equal(result.worldPositionVerified,false);
  assert.equal(result.canGuideMovement,false);
  assert.ok(Math.abs(result.minimapRelativePoint.x-0.5)<1e-12);
  assert.ok(Math.abs(result.minimapRelativePoint.y-0.5)<1e-12);
  assert.equal('mapId' in result,false);
  assert.equal('worldX' in result,false);
});

test('rejects tiny, inverted, out-of-frame minimap rectangles and marker points',()=>{
  assert.throws(()=>rectangle({x:0.8,y:0.2},{x:0.81,y:0.21}),/صغيرة/);
  assert.throws(()=>rectangle({x:0.9,y:0.2},{x:0.8,y:0.4}),/صغيرة/);
  const rect=rectangle({x:0.7,y:0.05},{x:0.96,y:0.34});
  const outside=buildObservation({rect,playerMarker:{x:0.5,y:0.2},frameCapturedAtMs:9000,nowMs:9500});
  assert.equal(outside.available,false);
  assert.equal(outside.canGuideMovement,false);
});

test('rejects stale or invalid frame timestamps',()=>{
  const rect=rectangle({x:0.7,y:0.05},{x:0.96,y:0.34});
  for(const frameCapturedAtMs of [0,NaN,1000]){
    const result=buildObservation({rect,playerMarker:{x:0.8,y:0.2},frameCapturedAtMs,nowMs:10000});
    assert.equal(result.available,false);
    assert.equal(result.worldPositionVerified,false);
  }
});


test('requires an explicit shared monotonic clock for minimap observations',()=>{
  const rect=rectangle({x:0,y:0},{x:1,y:1});
  const missingClock=buildObservation({
    rect,playerMarker:{x:0.5,y:0.5},frameCapturedAtMs:9000,
    mapId:'teyvat-main',region:'Mondstadt',floor:'Ground'
  });
  assert.equal(missingClock.available,false);
  assert.equal(missingClock.canGuideMovement,false);
  assert.match(missingClock.reason,/قديم|توقيته غير صالح/);
});

test('requires current catalog markers to match every imported world-calibration anchor',()=>{
  const {calibrateWorldTransform,validateTransformCatalogSnapshot,projectPlayerPosition}=require('../core/genshin-minimap-observation');
  const markers=[
    {id:'ref-a',mapId:7,region:'Mondstadt',floor:'Ground',x:0,y:0},
    {id:'ref-b',mapId:7,region:'Mondstadt',floor:'Ground',x:100,y:0},
    {id:'ref-c',mapId:7,region:'Mondstadt',floor:'Ground',x:0,y:100},
    {id:'ref-d',mapId:7,region:'Mondstadt',floor:'Ground',x:100,y:100}
  ];
  const anchors=markers.map((marker,index)=>({
    minimap:{x:index%2,y:index>1?1:0},world:{x:marker.x,y:marker.y},
    provenance:{kind:'user_confirmed_reference',referenceId:marker.id,
      source:'imported_genshin_map_catalog',catalogMarkerId:marker.id,
      sourceVerified:true,confirmedByUser:true,confirmedAtMs:9000}
  }));
  const transform=calibrateWorldTransform({mapId:'7',region:'Mondstadt',floor:'Ground',anchors});
  assert.equal(transform.catalogAnchorSnapshot.length,4);
  assert.equal(validateTransformCatalogSnapshot(transform,markers).valid,true);
  const changed=markers.map((item,index)=>index===1?{...item,x:101}:item);
  assert.equal(validateTransformCatalogSnapshot(transform,changed).valid,false);
  assert.equal(validateTransformCatalogSnapshot(transform,markers.slice(1)).valid,false);
  const observation=buildObservation({
    rect:rectangle({x:0,y:0},{x:1,y:1}),playerMarker:{x:0.5,y:0.5},
    frameCapturedAtMs:9000,mapId:'7',region:'Mondstadt',floor:'Ground',nowMs:9500
  });
  assert.equal(projectPlayerPosition(observation,transform,{nowMs:9500}).available,false);
  assert.equal(projectPlayerPosition(observation,transform,{nowMs:9500,catalogMarkers:markers}).available,true);
  assert.equal(projectPlayerPosition(observation,transform,{nowMs:9500,catalogMarkers:changed}).available,false);
});
test('calibrates minimap-to-world affine transform with an independent validation anchor',()=>{
  const {calibrateWorldTransform,projectPlayerPosition}=require('../core/genshin-minimap-observation');
  const transform=calibrateWorldTransform({
    mapId:'teyvat-main',region:'Mondstadt',floor:'Ground',
    anchors:[
      {minimap:{x:0,y:0},world:{x:0,y:0},provenance:{kind:'user_confirmed_reference',referenceId:'test-anchor-1',confirmedByUser:true,confirmedAtMs:9000}},
      {minimap:{x:1,y:0},world:{x:100,y:0},provenance:{kind:'user_confirmed_reference',referenceId:'test-anchor-2',confirmedByUser:true,confirmedAtMs:9000}},
      {minimap:{x:0,y:1},world:{x:0,y:100},provenance:{kind:'user_confirmed_reference',referenceId:'test-anchor-3',confirmedByUser:true,confirmedAtMs:9000}},
      {minimap:{x:1,y:1},world:{x:100,y:100},provenance:{kind:'user_confirmed_reference',referenceId:'test-anchor-4',confirmedByUser:true,confirmedAtMs:9000}}
    ]
  });
  const rect=rectangle({x:0,y:0},{x:1,y:1});
  const observation=buildObservation({rect,playerMarker:{x:0.25,y:0.75},frameCapturedAtMs:9000,mapId:'teyvat-main',region:'Mondstadt',floor:'Ground',nowMs:9500});
  const projected=projectPlayerPosition(observation,transform,{nowMs:9500});
  const missingClockProjection=projectPlayerPosition(observation,transform);
  assert.equal(missingClockProjection.available,false);
  assert.equal(missingClockProjection.canGuideMovement,false);
  assert.equal(projected.available,true);
  assert.equal(projected.x,25);
  assert.equal(projected.y,75);
  assert.equal(projected.verified,false);
  assert.equal(projected.canGuideMovement,false);
});

test('rejects degenerate or inconsistent world calibration anchors',()=>{
  const {calibrateWorldTransform}=require('../core/genshin-minimap-observation');
  assert.throws(()=>calibrateWorldTransform({mapId:'m',region:'A',anchors:[
    {minimap:{x:0,y:0},world:{x:0,y:0},provenance:{kind:'user_confirmed_reference',referenceId:'test-anchor-5',confirmedByUser:true,confirmedAtMs:9000}},
    {minimap:{x:0.5,y:0},world:{x:1,y:0},provenance:{kind:'user_confirmed_reference',referenceId:'test-anchor-6',confirmedByUser:true,confirmedAtMs:9000}},
    {minimap:{x:1,y:0},world:{x:2,y:0},provenance:{kind:'user_confirmed_reference',referenceId:'test-anchor-7',confirmedByUser:true,confirmedAtMs:9000}},
    {minimap:{x:0,y:1},world:{x:0,y:1},provenance:{kind:'user_confirmed_reference',referenceId:'test-anchor-8',confirmedByUser:true,confirmedAtMs:9000}}
  ]}),/خط واحد/);
  assert.throws(()=>calibrateWorldTransform({mapId:'m',region:'A',anchors:[
    {minimap:{x:0,y:0},world:{x:0,y:0},provenance:{kind:'user_confirmed_reference',referenceId:'test-anchor-9',confirmedByUser:true,confirmedAtMs:9000}},
    {minimap:{x:1,y:0},world:{x:100,y:0},provenance:{kind:'user_confirmed_reference',referenceId:'test-anchor-10',confirmedByUser:true,confirmedAtMs:9000}},
    {minimap:{x:0,y:1},world:{x:0,y:100},provenance:{kind:'user_confirmed_reference',referenceId:'test-anchor-11',confirmedByUser:true,confirmedAtMs:9000}},
    {minimap:{x:1,y:1},world:{x:150,y:100},provenance:{kind:'user_confirmed_reference',referenceId:'test-anchor-12',confirmedByUser:true,confirmedAtMs:9000}}
  ]}),/فشل تحقق/);
});

test('leave-one-out validation detects an outlier even among the first three fitting anchors',()=>{
  const {calibrateWorldTransform}=require('../core/genshin-minimap-observation');
  assert.throws(()=>calibrateWorldTransform({mapId:'m',region:'A',tolerance:3,anchors:[
    {minimap:{x:0,y:0},world:{x:30,y:0},provenance:{kind:'user_confirmed_reference',referenceId:'test-anchor-13',confirmedByUser:true,confirmedAtMs:9000}},
    {minimap:{x:1,y:0},world:{x:100,y:0},provenance:{kind:'user_confirmed_reference',referenceId:'test-anchor-14',confirmedByUser:true,confirmedAtMs:9000}},
    {minimap:{x:0,y:1},world:{x:0,y:100},provenance:{kind:'user_confirmed_reference',referenceId:'test-anchor-15',confirmedByUser:true,confirmedAtMs:9000}},
    {minimap:{x:1,y:1},world:{x:100,y:100},provenance:{kind:'user_confirmed_reference',referenceId:'test-anchor-16',confirmedByUser:true,confirmedAtMs:9000}}
  ]}),/فشل تحقق/);
});

test('reports validation statistics for all independent calibration anchors',()=>{
  const {calibrateWorldTransform}=require('../core/genshin-minimap-observation');
  const result=calibrateWorldTransform({mapId:'m',region:'A',anchors:[
    {minimap:{x:0,y:0},world:{x:0,y:0},provenance:{kind:'user_confirmed_reference',referenceId:'test-anchor-17',confirmedByUser:true,confirmedAtMs:9000}},
    {minimap:{x:1,y:0},world:{x:100,y:0},provenance:{kind:'user_confirmed_reference',referenceId:'test-anchor-18',confirmedByUser:true,confirmedAtMs:9000}},
    {minimap:{x:0,y:1},world:{x:0,y:100},provenance:{kind:'user_confirmed_reference',referenceId:'test-anchor-19',confirmedByUser:true,confirmedAtMs:9000}},
    {minimap:{x:1,y:1},world:{x:100,y:100},provenance:{kind:'user_confirmed_reference',referenceId:'test-anchor-20',confirmedByUser:true,confirmedAtMs:9000}},
    {minimap:{x:0.5,y:0.5},world:{x:50,y:50},provenance:{kind:'user_confirmed_reference',referenceId:'test-anchor-21',confirmedByUser:true,confirmedAtMs:9000}}
  ]});
  assert.equal(result.validationAnchorCount,5);
  assert.ok(result.maxValidationResidual<1e-9);
  assert.ok(result.meanValidationResidual<1e-9);
  assert.equal(result.source,'user_calibrated_affine_map_leave_one_out');
});


test('rejects world projection outside the convex hull of calibrated minimap anchors',()=>{
  const {calibrateWorldTransform,projectPlayerPosition}=require('../core/genshin-minimap-observation');
  const anchors=[
    {minimap:{x:0.2,y:0.2},world:{x:20,y:20},provenance:{kind:'user_confirmed_reference',referenceId:'hull-a',catalogMarkerId:'hull-a',source:'imported_genshin_map_catalog',sourceVerified:true,confirmedByUser:true,confirmedAtMs:9000}},
    {minimap:{x:0.8,y:0.2},world:{x:80,y:20},provenance:{kind:'user_confirmed_reference',referenceId:'hull-b',catalogMarkerId:'hull-b',source:'imported_genshin_map_catalog',sourceVerified:true,confirmedByUser:true,confirmedAtMs:9000}},
    {minimap:{x:0.2,y:0.8},world:{x:20,y:80},provenance:{kind:'user_confirmed_reference',referenceId:'hull-c',catalogMarkerId:'hull-c',source:'imported_genshin_map_catalog',sourceVerified:true,confirmedByUser:true,confirmedAtMs:9000}},
    {minimap:{x:0.8,y:0.8},world:{x:80,y:80},provenance:{kind:'user_confirmed_reference',referenceId:'hull-d',catalogMarkerId:'hull-d',source:'imported_genshin_map_catalog',sourceVerified:true,confirmedByUser:true,confirmedAtMs:9000}}
  ];
  const transform=calibrateWorldTransform({mapId:'m',region:'A',floor:'Ground',anchors});
  assert.equal(transform.calibrationHull.length,4);
  const makeObservation=playerMarker=>buildObservation({
    rect:rectangle({x:0,y:0},{x:1,y:1}),playerMarker,frameCapturedAtMs:9000,
    mapId:'m',region:'A',floor:'Ground',nowMs:9500
  });
  const inside=projectPlayerPosition(makeObservation({x:0.5,y:0.5}),transform,{nowMs:9500});
  assert.equal(inside.available,true);
  assert.equal(inside.canGuideMovement,false);
  const outside=projectPlayerPosition(makeObservation({x:0.1,y:0.5}),transform,{nowMs:9500});
  assert.equal(outside.available,false);
  assert.equal(outside.canGuideMovement,false);
  assert.match(outside.reason,/خارج المساحة المحاطة/);
});

test('requires explicit matching map, region and floor metadata before world projection',()=>{
  const {calibrateWorldTransform,projectPlayerPosition}=require('../core/genshin-minimap-observation');
  const transform=calibrateWorldTransform({mapId:'map-a',region:'Mondstadt',floor:'Ground',anchors:[
    {minimap:{x:0,y:0},world:{x:0,y:0},provenance:{kind:'user_confirmed_reference',referenceId:'test-anchor-22',confirmedByUser:true,confirmedAtMs:9000}},
    {minimap:{x:1,y:0},world:{x:10,y:0},provenance:{kind:'user_confirmed_reference',referenceId:'test-anchor-23',confirmedByUser:true,confirmedAtMs:9000}},
    {minimap:{x:0,y:1},world:{x:0,y:10},provenance:{kind:'user_confirmed_reference',referenceId:'test-anchor-24',confirmedByUser:true,confirmedAtMs:9000}},
    {minimap:{x:1,y:1},world:{x:10,y:10},provenance:{kind:'user_confirmed_reference',referenceId:'test-anchor-25',confirmedByUser:true,confirmedAtMs:9000}}
  ]});
  const base={rect:rectangle({x:0,y:0},{x:1,y:1}),playerMarker:{x:0.5,y:0.5},frameCapturedAtMs:1000,nowMs:1100};
  const missing=buildObservation(base);
  assert.equal(projectPlayerPosition(missing,transform,{nowMs:1100}).available,false);
  for(const metadata of [
    {mapId:'map-b',region:'Mondstadt',floor:'Ground'},
    {mapId:'map-a',region:'Liyue',floor:'Ground'},
    {mapId:'map-a',region:'Mondstadt',floor:'Upper'},
  ]){
    const observation=buildObservation({...base,...metadata});
    const result=projectPlayerPosition(observation,transform,{nowMs:1100});
    assert.equal(result.available,false);
    assert.equal(result.canGuideMovement,false);
  }
  const matching=buildObservation({...base,mapId:'map-a',region:'Mondstadt',floor:'Ground'});
  assert.equal(projectPlayerPosition(matching,transform,{nowMs:1100}).available,true);
});

test('rejects partial map identity metadata and incomplete transform identity',()=>{
  const {calibrateWorldTransform,projectPlayerPosition}=require('../core/genshin-minimap-observation');
  const rect=rectangle({x:0,y:0},{x:1,y:1});
  const partial=buildObservation({rect,playerMarker:{x:0.5,y:0.5},frameCapturedAtMs:1000,mapId:'map-a',nowMs:1100});
  assert.equal(partial.available,false);
  assert.throws(()=>calibrateWorldTransform({mapId:'map-a',region:'Mondstadt',floor:' ',anchors:[
    {minimap:{x:0,y:0},world:{x:0,y:0},provenance:{kind:'user_confirmed_reference',referenceId:'test-anchor-26',confirmedByUser:true,confirmedAtMs:9000}},
    {minimap:{x:1,y:0},world:{x:10,y:0},provenance:{kind:'user_confirmed_reference',referenceId:'test-anchor-27',confirmedByUser:true,confirmedAtMs:9000}},
    {minimap:{x:0,y:1},world:{x:0,y:10},provenance:{kind:'user_confirmed_reference',referenceId:'test-anchor-28',confirmedByUser:true,confirmedAtMs:9000}},
    {minimap:{x:1,y:1},world:{x:10,y:10},provenance:{kind:'user_confirmed_reference',referenceId:'test-anchor-29',confirmedByUser:true,confirmedAtMs:9000}}
  ]}),/هوية خريطة/);
  const transform=calibrateWorldTransform({mapId:'map-a',region:'Mondstadt',floor:'Ground',anchors:[
    {minimap:{x:0,y:0},world:{x:0,y:0},provenance:{kind:'user_confirmed_reference',referenceId:'test-anchor-30',confirmedByUser:true,confirmedAtMs:9000}},
    {minimap:{x:1,y:0},world:{x:10,y:0},provenance:{kind:'user_confirmed_reference',referenceId:'test-anchor-31',confirmedByUser:true,confirmedAtMs:9000}},
    {minimap:{x:0,y:1},world:{x:0,y:10},provenance:{kind:'user_confirmed_reference',referenceId:'test-anchor-32',confirmedByUser:true,confirmedAtMs:9000}},
    {minimap:{x:1,y:1},world:{x:10,y:10},provenance:{kind:'user_confirmed_reference',referenceId:'test-anchor-33',confirmedByUser:true,confirmedAtMs:9000}}
  ]});
  const observation=buildObservation({...{rect,playerMarker:{x:0.5,y:0.5},frameCapturedAtMs:1000,nowMs:1100},mapId:'map-a',region:'Mondstadt',floor:'Ground'});
  const malformed={...transform,floor:''};
  assert.equal(projectPlayerPosition(observation,malformed,{nowMs:1100}).available,false);
});

test('rejects stale minimap observations during world projection',()=>{
  const {calibrateWorldTransform,projectPlayerPosition}=require('../core/genshin-minimap-observation');
  const transform=calibrateWorldTransform({mapId:'m',region:'A',anchors:[
    {minimap:{x:0,y:0},world:{x:0,y:0},provenance:{kind:'user_confirmed_reference',referenceId:'test-anchor-34',confirmedByUser:true,confirmedAtMs:9000}},
    {minimap:{x:1,y:0},world:{x:10,y:0},provenance:{kind:'user_confirmed_reference',referenceId:'test-anchor-35',confirmedByUser:true,confirmedAtMs:9000}},
    {minimap:{x:0,y:1},world:{x:0,y:10},provenance:{kind:'user_confirmed_reference',referenceId:'test-anchor-36',confirmedByUser:true,confirmedAtMs:9000}},
    {minimap:{x:1,y:1},world:{x:10,y:10},provenance:{kind:'user_confirmed_reference',referenceId:'test-anchor-37',confirmedByUser:true,confirmedAtMs:9000}}
  ]});
  const observation=buildObservation({rect:rectangle({x:0,y:0},{x:1,y:1}),playerMarker:{x:0.5,y:0.5},frameCapturedAtMs:1000,mapId:'m',region:'A',floor:'Ground',nowMs:1100});
  const result=projectPlayerPosition(observation,transform,{nowMs:5000});
  assert.equal(result.available,false);
  assert.equal(result.canGuideMovement,false);
});

test('bright pixel candidate detector returns suggestions but never verifies player identity',()=>{
  const {findBrightMarkerCandidates}=require('../core/genshin-minimap-observation');
  const width=20,height=20,data=new Uint8ClampedArray(width*height*4);
  for(let y=8;y<11;y++)for(let x=9;x<12;x++){
    const i=(y*width+x)*4;data[i]=245;data[i+1]=245;data[i+2]=245;data[i+3]=255;
  }
  const result=findBrightMarkerCandidates({width,height,data},{rect:{left:0,top:0,right:1,bottom:1}});
  assert.equal(result.available,true);
  assert.equal(result.ambiguous,false);
  assert.equal(result.requiresUserConfirmation,true);
  assert.equal(result.playerIdentityVerified,false);
  assert.equal(result.canGuideMovement,false);
  assert.equal(result.candidates.length,1);
});

test('bright pixel candidate detector rejects ambiguous multiple bright shapes',()=>{
  const {findBrightMarkerCandidates}=require('../core/genshin-minimap-observation');
  const width=24,height=16,data=new Uint8ClampedArray(width*height*4);
  for(const [ox,oy] of [[3,5],[17,5]])for(let y=oy;y<oy+3;y++)for(let x=ox;x<ox+3;x++){
    const i=(y*width+x)*4;data[i]=250;data[i+1]=250;data[i+2]=250;data[i+3]=255;
  }
  const result=findBrightMarkerCandidates({width,height,data},{rect:{left:0,top:0,right:1,bottom:1}});
  assert.equal(result.available,true);
  assert.equal(result.ambiguous,true);
  assert.equal(result.candidates.length,2);
  assert.equal(result.canGuideMovement,false);
});

test('bright pixel candidate detector rejects malformed image buffers',()=>{
  const {findBrightMarkerCandidates}=require('../core/genshin-minimap-observation');
  const result=findBrightMarkerCandidates({width:10,height:10,data:new Uint8ClampedArray(2)},{rect:{left:0,top:0,right:1,bottom:1}});
  assert.equal(result.available,false);
  assert.equal(result.canGuideMovement,false);
});

test('tracks a single minimap candidate across consecutive frames without verifying identity',()=>{
  const {trackMarkerAcrossFrames}=require('../core/genshin-minimap-observation');
  const frames=[0,1,2].map(offset=>({candidates:[{center:{x:0.4+offset*0.001,y:0.6}}]}));
  const result=trackMarkerAcrossFrames(frames);
  assert.equal(result.available,true);
  assert.equal(result.stable,true);
  assert.equal(result.framesObserved,3);
  assert.equal(result.playerIdentityVerified,false);
  assert.equal(result.canGuideMovement,false);
});

test('rejects unstable or ambiguous candidate sequences',()=>{
  const {trackMarkerAcrossFrames}=require('../core/genshin-minimap-observation');
  const unstable=trackMarkerAcrossFrames([0,1,2].map(i=>({candidates:[{center:{x:i*0.1,y:0.5}}]})));
  assert.equal(unstable.available,false);
  const ambiguous=trackMarkerAcrossFrames([
    {candidates:[{center:{x:0.2,y:0.5}},{center:{x:0.8,y:0.5}}]},
    {candidates:[{center:{x:0.201,y:0.5}},{center:{x:0.801,y:0.5}}]},
    {candidates:[{center:{x:0.202,y:0.5}},{center:{x:0.802,y:0.5}}]}
  ]);
  assert.equal(ambiguous.available,false);
  assert.equal(ambiguous.canGuideMovement,false);
});


test('rejects marker tracking when a competing candidate disappears or a new candidate appears',()=>{
  const {trackMarkerAcrossFrames}=require('../core/genshin-minimap-observation');
  const competingCandidateDisappears=trackMarkerAcrossFrames([
    {candidates:[{center:{x:0.2,y:0.5}},{center:{x:0.8,y:0.5}}]},
    {candidates:[{center:{x:0.201,y:0.5}}]},
    {candidates:[{center:{x:0.202,y:0.5}}]}
  ]);
  assert.equal(competingCandidateDisappears.available,false);
  assert.equal(competingCandidateDisappears.playerIdentityVerified,false);
  assert.equal(competingCandidateDisappears.canGuideMovement,false);
  const newCandidateAppears=trackMarkerAcrossFrames([
    {candidates:[{center:{x:0.2,y:0.5}}]},
    {candidates:[{center:{x:0.201,y:0.5}},{center:{x:0.8,y:0.5}}]},
    {candidates:[{center:{x:0.202,y:0.5}},{center:{x:0.801,y:0.5}}]}
  ]);
  assert.equal(newCandidateAppears.available,false);
  assert.equal(newCandidateAppears.ambiguous,true);
});

test('analyzes only fresh, strictly newer frame timestamps before marker tracking',()=>{
  const {analyzeMarkerFrameSequence}=require('../core/genshin-minimap-observation');
  const frames=[1000,1100,1200].map((capturedAtMs,i)=>({
    capturedAtMs,candidates:[{center:{x:0.4+i*0.001,y:0.6}}]
  }));
  const result=analyzeMarkerFrameSequence(frames,{nowCapturedAtMs:1300});
  assert.equal(result.available,true);
  assert.equal(result.framesObserved,3);
  assert.equal(result.playerIdentityVerified,false);
  assert.equal(result.canGuideMovement,false);
  assert.equal(analyzeMarkerFrameSequence(frames,{nowCapturedAtMs:3000}).available,false);
  assert.equal(analyzeMarkerFrameSequence([frames[0],frames[0],frames[2]],{nowCapturedAtMs:1300}).available,false);
});

test('requires explicit user confirmation and still forbids movement guidance',()=>{
  const {analyzeMarkerFrameSequence,confirmTrackedPlayerMarker}=require('../core/genshin-minimap-observation');
  const frames=[1000,1100,1200].map((capturedAtMs,i)=>({
    capturedAtMs,candidates:[{center:{x:0.4+i*0.001,y:0.6}}]
  }));
  const tracking=analyzeMarkerFrameSequence(frames,{nowCapturedAtMs:1300});
  const pending=confirmTrackedPlayerMarker(tracking);
  assert.equal(pending.available,false);
  const confirmed=confirmTrackedPlayerMarker(tracking,{userConfirmed:true});
  assert.equal(confirmed.available,true);
  assert.equal(confirmed.playerIdentityVerified,false);
  assert.equal(confirmed.userConfirmedCandidate,true);
  assert.equal(confirmed.identityEvidence,'user_attested_visual_candidate');
  assert.equal(confirmed.canGuideMovement,false);
});


test('asymmetric bright marker shapes produce opposite polarity hints without claiming facing direction',()=>{
  const {findBrightMarkerCandidates}=require('../core/genshin-minimap-observation');
  const makeImage=(mirrored)=>{
    const width=24,height=20,data=new Uint8ClampedArray(width*height*4);
    for(let x=0;x<=8;x++){
      const half=Math.round(x*3/8);
      for(let y=3-half;y<=3+half;y++){
        const px=5+(mirrored?8-x:x),py=6+y;
        const i=(py*width+px)*4;
        data[i]=245;data[i+1]=245;data[i+2]=245;data[i+3]=255;
      }
    }
    return {width,height,data};
  };
  const forward=findBrightMarkerCandidates(makeImage(false),{rect:{left:0,top:0,right:1,bottom:1}});
  const mirrored=findBrightMarkerCandidates(makeImage(true),{rect:{left:0,top:0,right:1,bottom:1}});
  assert.equal(forward.candidates.length,1);
  assert.equal(mirrored.candidates.length,1);
  assert.notEqual(forward.candidates[0].orientationPolarityHint,'indeterminate');
  assert.notEqual(mirrored.candidates[0].orientationPolarityHint,'indeterminate');
  assert.notEqual(forward.candidates[0].orientationPolarityHint,mirrored.candidates[0].orientationPolarityHint);
  assert.equal(forward.candidates[0].facingDirectionAvailable,false);
  assert.equal(mirrored.candidates[0].facingDirectionAvailable,false);
  assert.equal(forward.canGuideMovement,false);
  assert.equal(mirrored.canGuideMovement,false);
});

test('summarizes stable marker shape polarity across frames without inferring player heading',()=>{
  const {summarizeBrightMarkerOrientationAcrossFrames}=require('../core/genshin-minimap-observation');
  const frames=[0,1,2,3].map(offset=>({capturedAtMs:1000+offset*100,candidates:[{
    center:{x:0.82+offset*0.001,y:0.17},
    orientationAxisDegrees:42+offset*1.5,orientationAxisConfidence:0.8,
    orientationPolarityHint:'positive_axis',
    orientationPolarityConfidence:0.72+offset*0.03
  }]}));
  const result=summarizeBrightMarkerOrientationAcrossFrames(frames);
  assert.equal(result.available,true);
  assert.equal(result.stable,true);
  assert.equal(result.framesObserved,3);
  assert.equal(result.dominantPolarity,'positive_axis');
  assert.equal(result.polarityStable,true);
  assert.equal(result.facingDirectionAvailable,false);
  assert.equal(result.canGuideMovement,false);
});

test('rejects a stable-looking orientation when the single candidate jumps between frames',()=>{
  const {summarizeBrightMarkerOrientationAcrossFrames}=require('../core/genshin-minimap-observation');
  const frames=[0,1,2].map(index=>({capturedAtMs:1000+index*100,candidates:[{
    center:{x:index===1?0.9:0.82,y:0.17},
    orientationAxisDegrees:42,orientationAxisConfidence:0.8,
    orientationPolarityHint:'positive_axis',orientationPolarityConfidence:0.8
  }]}));
  const result=summarizeBrightMarkerOrientationAcrossFrames(frames);
  assert.equal(result.available,false);
  assert.equal(result.ambiguous,true);
  assert.equal(result.facingDirectionAvailable,false);
  assert.equal(result.canGuideMovement,false);
});

test('rejects unstable marker polarity and ambiguous multi-candidate frames',()=>{
  const {summarizeBrightMarkerOrientationAcrossFrames}=require('../core/genshin-minimap-observation');
  const unstable=[
    {capturedAtMs:1000,candidates:[{center:{x:0.82,y:0.17},orientationAxisDegrees:20,orientationAxisConfidence:0.8,orientationPolarityHint:'positive_axis',orientationPolarityConfidence:0.8}]},
    {capturedAtMs:1100,candidates:[{center:{x:0.82,y:0.17},orientationAxisDegrees:22,orientationAxisConfidence:0.8,orientationPolarityHint:'negative_axis',orientationPolarityConfidence:0.8}]},
    {capturedAtMs:1200,candidates:[{center:{x:0.82,y:0.17},orientationAxisDegrees:21,orientationAxisConfidence:0.8,orientationPolarityHint:'positive_axis',orientationPolarityConfidence:0.8}]}
  ];
  const result=summarizeBrightMarkerOrientationAcrossFrames(unstable);
  assert.equal(result.stable,false);
  assert.equal(result.polarityStable,false);
  assert.equal(result.canGuideMovement,false);
  const ambiguous=summarizeBrightMarkerOrientationAcrossFrames([
    ...unstable.slice(0,2),
    {candidates:[unstable[2].candidates[0],unstable[2].candidates[0]]}
  ]);
  assert.equal(ambiguous.available,false);
  assert.equal(ambiguous.ambiguous,true);
  assert.equal(ambiguous.facingDirectionAvailable,false);
});

test('measures marker displacement relative to background without claiming camera separation',()=>{
  const {assessMarkerMotionRelativeToBackground}=require('../core/genshin-minimap-observation');
  const frames=[0,1,2].map(index=>({
    capturedAtMs:1000+index*100,imageWidth:100,imageHeight:100,
    candidates:[{center:{x:0.1+index*0.02,y:0.3}}]
  }));
  const backgroundMotion=[
    {available:true,dx:1,dy:0,fromCapturedAtMs:1000,toCapturedAtMs:1100},
    {available:true,dx:1,dy:0,fromCapturedAtMs:1100,toCapturedAtMs:1200}
  ];
  const result=assessMarkerMotionRelativeToBackground(frames,backgroundMotion);
  assert.equal(result.available,true);
  assert.equal(result.stable,true);
  assert.equal(result.relativeMotionObserved,false);
  assert.equal(result.relativeDisplacementPixels.x,1);
  assert.equal(result.relativeDisplacementPixels.y,0);
  assert.equal(result.cameraMotionSeparated,false);
  assert.equal(result.worldMotionVerified,false);
  assert.equal(result.canGuideMovement,false);
});

test('rejects inconsistent marker-relative-background motion and missing background estimates',()=>{
  const {assessMarkerMotionRelativeToBackground}=require('../core/genshin-minimap-observation');
  const frames=[0,1,2].map(index=>({
    capturedAtMs:2000+index*100,imageWidth:100,imageHeight:100,
    candidates:[{center:{x:index===1?0.14:0.1,y:0.3}}]
  }));
  const inconsistent=[
    {available:true,dx:0,dy:0,fromCapturedAtMs:2000,toCapturedAtMs:2100},
    {available:true,dx:0,dy:0,fromCapturedAtMs:2100,toCapturedAtMs:2200}
  ];
  const result=assessMarkerMotionRelativeToBackground(frames,inconsistent);
  assert.equal(result.available,true);
  assert.equal(result.stable,false);
  assert.equal(result.canGuideMovement,false);
  const missing=assessMarkerMotionRelativeToBackground(frames,[inconsistent[0],{available:false}]);
  assert.equal(missing.available,false);
  assert.equal(missing.ambiguous,true);
  assert.equal(missing.cameraMotionSeparated,false);
});

test('compensates marker displacement for background rotation around the minimap center',()=>{
  const {assessMarkerMotionRelativeToBackground}=require('../core/genshin-minimap-observation');
  const radians=10*Math.PI/180;
  const x=20,y=0;
  const rotatedX=x*Math.cos(radians)-y*Math.sin(radians);
  const rotatedY=x*Math.sin(radians)+y*Math.cos(radians);
  const frames=[
    {capturedAtMs:3000,imageWidth:100,imageHeight:100,candidates:[{center:{x:0.7,y:0.5}}]},
    {capturedAtMs:3100,imageWidth:100,imageHeight:100,candidates:[{center:{x:(50+rotatedX)/100,y:(50+rotatedY)/100}}]},
    {capturedAtMs:3200,imageWidth:100,imageHeight:100,candidates:[{center:{x:(50+20*Math.cos(2*radians))/100,y:(50+20*Math.sin(2*radians))/100}}]}
  ];
  const backgroundMotion=[
    {available:true,dx:0,dy:0,fromCapturedAtMs:3000,toCapturedAtMs:3100},
    {available:true,dx:0,dy:0,fromCapturedAtMs:3100,toCapturedAtMs:3200}
  ];
  const backgroundRotation=[
    {available:true,rotationDegrees:10,dx:0,dy:0,fromCapturedAtMs:3000,toCapturedAtMs:3100},
    {available:true,rotationDegrees:10,dx:0,dy:0,fromCapturedAtMs:3100,toCapturedAtMs:3200}
  ];
  const result=assessMarkerMotionRelativeToBackground(frames,backgroundMotion,{backgroundRotation});
  assert.equal(result.available,true);
  assert.equal(result.stable,true);
  assert.equal(result.relativeMotionObserved,false);
  assert.ok(result.meanRelativeMagnitudePixels<0.01);
  assert.equal(result.cameraMotionSeparated,false);
  assert.equal(result.worldMotionVerified,false);
  assert.equal(result.canGuideMovement,false);
});

test('rejects missing or time-mismatched background rotation during compensation',()=>{
  const {assessMarkerMotionRelativeToBackground}=require('../core/genshin-minimap-observation');
  const frames=[0,1,2].map(index=>({
    capturedAtMs:4000+index*100,imageWidth:100,imageHeight:100,
    candidates:[{center:{x:0.5,y:0.5}}]
  }));
  const translation=[0,1].map(index=>({
    available:true,dx:0,dy:0,fromCapturedAtMs:4000+index*100,toCapturedAtMs:4100+index*100
  }));
  const missing=assessMarkerMotionRelativeToBackground(frames,translation,{
    backgroundRotation:[{available:false},{available:false}]
  });
  assert.equal(missing.available,false);
  assert.equal(missing.canGuideMovement,false);
  const mismatched=assessMarkerMotionRelativeToBackground(frames,translation,{
    backgroundRotation:[
      {available:true,rotationDegrees:2,dx:0,dy:0,fromCapturedAtMs:3999,toCapturedAtMs:4100},
      {available:true,rotationDegrees:2,dx:0,dy:0,fromCapturedAtMs:4100,toCapturedAtMs:4200}
    ]
  });
  assert.equal(mismatched.available,false);
  assert.equal(mismatched.ambiguous,true);
});

test('bright marker detection is confined to the calibrated minimap rectangle and returns whole-frame normalized coordinates',()=>{
  const {findBrightMarkerCandidates}=require('../core/genshin-minimap-observation');
  const width=40,height=30,data=new Uint8ClampedArray(width*height*4);
  const paint=(x0,y0,w,h)=>{for(let y=y0;y<y0+h;y++)for(let x=x0;x<x0+w;x++){
    const i=(y*width+x)*4;data[i]=245;data[i+1]=245;data[i+2]=245;data[i+3]=255;
  }};
  paint(2,2,3,3); // Outside the calibrated minimap.
  paint(18,12,3,3); // Inside the calibrated minimap.
  const result=findBrightMarkerCandidates({width,height,data},{
    rect:{left:0.25,top:0.2,right:0.75,bottom:0.8}
  });
  assert.equal(result.candidates.length,1);
  assert.equal(result.ambiguous,false);
  assert.ok(Math.abs(result.candidates[0].center.x-0.4875)<1e-12);
  assert.ok(Math.abs(result.candidates[0].center.y-0.45)<1e-12);
  assert.deepEqual(result.candidates[0].bounds,{left:18,top:12,right:21,bottom:15});
  assert.equal(Number.isFinite(result.candidates[0].orientationAxisDegrees),true);
  assert.equal(result.candidates[0].orientationPolarityHint,'indeterminate');
  assert.equal(result.candidates[0].facingDirectionAvailable,false);
  assert.equal(result.playerIdentityVerified,false);
  assert.equal(result.canGuideMovement,false);
});

test('rejects an oversized connected bright component without splitting its pixels into false candidates',()=>{
  const {findBrightMarkerCandidates}=require('../core/genshin-minimap-observation');
  const width=32,height=24,data=new Uint8ClampedArray(width*height*4);
  for(let y=5;y<15;y++)for(let x=8;x<20;x++){
    const i=(y*width+x)*4;data[i]=245;data[i+1]=245;data[i+2]=245;data[i+3]=255;
  }
  const result=findBrightMarkerCandidates({width,height,data},{
    rect:{left:0,top:0,right:1,bottom:1}
  });
  assert.equal(result.available,false);
  assert.equal(result.ambiguous,true);
  assert.equal(result.candidates.length,0);
  assert.equal(result.diagnostics.componentsScanned,1);
  assert.equal(result.diagnostics.rejected.tooLarge,1);
  assert.equal(result.diagnostics.thresholds.maxArea,90);
  assert.equal(result.canGuideMovement,false);
});


test('supports calibrated color tolerance without assuming every player marker is white',()=>{
  const {findBrightMarkerCandidates}=require('../core/genshin-minimap-observation');
  const width=24,height=20,data=new Uint8ClampedArray(width*height*4);
  for(let y=8;y<11;y++)for(let x=10;x<13;x++){
    const i=(y*width+x)*4;data[i]=255;data[i+1]=225;data[i+2]=205;data[i+3]=255;
  }
  const rect={left:0,top:0,right:1,bottom:1};
  const strict=findBrightMarkerCandidates({width,height,data},{rect});
  assert.equal(strict.candidates.length,0);
  const tuned=findBrightMarkerCandidates({width,height,data},{rect,maxColorSpread:52});
  assert.equal(tuned.candidates.length,1);
  assert.ok(tuned.candidates[0].density>0.9);
  assert.ok(tuned.candidates[0].aspectRatio>0.9);
  assert.equal(tuned.playerIdentityVerified,false);
  assert.equal(tuned.canGuideMovement,false);
});

test('rejects invalid calibrated detector thresholds',()=>{
  const {findBrightMarkerCandidates}=require('../core/genshin-minimap-observation');
  const width=12,height=12,data=new Uint8ClampedArray(width*height*4);
  const result=findBrightMarkerCandidates({width,height,data},{
    rect:{left:0,top:0,right:1,bottom:1},maxColorSpread:300
  });
  assert.equal(result.available,false);
  assert.equal(result.ambiguous,true);
  assert.equal(result.canGuideMovement,false);
});


test('reports shape and density rejection reasons for diagnostic tuning',()=>{
  const {findBrightMarkerCandidates}=require('../core/genshin-minimap-observation');
  const width=32,height=20,data=new Uint8ClampedArray(width*height*4);
  const paint=(x,y)=>{const i=(y*width+x)*4;data[i]=250;data[i+1]=250;data[i+2]=250;data[i+3]=255;};
  for(let y=8;y<10;y++)for(let x=5;x<15;x++)paint(x,y);
  for(let offset=0;offset<5;offset++)paint(22+offset,5+offset);
  const result=findBrightMarkerCandidates({width,height,data},{
    rect:{left:0,top:0,right:1,bottom:1},minDensity:0.5
  });
  assert.equal(result.available,false);
  assert.equal(result.diagnostics.componentsScanned,1);
  assert.equal(result.diagnostics.rejected.shape,1);
  assert.equal(result.diagnostics.rejected.density,1);
  assert.equal(result.diagnostics.thresholds.minDensity,0.5);
  assert.equal(result.diagnostics.truncated,false);
  assert.equal(result.canGuideMovement,false);
});


test('tracks one persistent candidate while rejecting transient distractors',()=>{
  const {trackMarkerAcrossFrames}=require('../core/genshin-minimap-observation');
  const frames=[
    {candidates:[{center:{x:0.3,y:0.5}},{center:{x:0.8,y:0.2}}]},
    {candidates:[{center:{x:0.302,y:0.5}}]},
    {candidates:[{center:{x:0.304,y:0.5}},{center:{x:0.1,y:0.8}}]}
  ];
  const result=trackMarkerAcrossFrames(frames);
  assert.equal(result.available,true);
  assert.ok(Math.abs(result.center.x-0.302)<1e-9);
  assert.equal(result.playerIdentityVerified,false);
  assert.equal(result.canGuideMovement,false);
});

test('rejects multiple persistent spatial tracks even when one is visually steadier',()=>{
  const {trackMarkerAcrossFrames}=require('../core/genshin-minimap-observation');
  const frames=[
    {candidates:[{center:{x:0.3,y:0.5}},{center:{x:0.8,y:0.2}}]},
    {candidates:[{center:{x:0.301,y:0.5}},{center:{x:0.805,y:0.2}}]},
    {candidates:[{center:{x:0.302,y:0.5}},{center:{x:0.81,y:0.2}}]}
  ];
  const result=trackMarkerAcrossFrames(frames);
  assert.equal(result.available,false);
  assert.equal(result.canGuideMovement,false);
});

test('rejects world calibration anchors clustered into a small area',()=>{
  const {calibrateWorldTransform}=require('../core/genshin-minimap-observation');
  const anchors=[
    {minimap:{x:0.1,y:0.1},world:{x:0,y:0},provenance:{kind:'user_confirmed_reference',referenceId:'test-anchor-38',confirmedByUser:true,confirmedAtMs:9000}},
    {minimap:{x:0.2,y:0.1},world:{x:10,y:0},provenance:{kind:'user_confirmed_reference',referenceId:'test-anchor-39',confirmedByUser:true,confirmedAtMs:9000}},
    {minimap:{x:0.1,y:0.2},world:{x:0,y:10},provenance:{kind:'user_confirmed_reference',referenceId:'test-anchor-40',confirmedByUser:true,confirmedAtMs:9000}},
    {minimap:{x:0.2,y:0.2},world:{x:10,y:10},provenance:{kind:'user_confirmed_reference',referenceId:'test-anchor-41',confirmedByUser:true,confirmedAtMs:9000}}
  ];
  assert.throws(()=>calibrateWorldTransform({mapId:'map',region:'Mondstadt',floor:'Ground',anchors}),/متقاربة أو شبه خطية/);
});

test('associates a minimap visual blob with a catalog marker by calibrated proximity only',()=>{
 const {associateMinimapBlobsWithCatalog}=require('../core/genshin-minimap-observation');
 const result=associateMinimapBlobsWithCatalog({
  visualCandidates:[{center:{x:0.2,y:0.3}}],
  confirmedType:'chest',
  markers:[{id:'chest-1',type:'chest',x:20,y:30,mapId:4,region:'Mondstadt',floor:'Surface'}],
  minimapRect:{left:0,top:0,right:1,bottom:1},
  transform:{mapId:'4',region:'Mondstadt',floor:'Surface',
   coefficients:{x:[100,0,0],y:[0,100,0]}},
  frameCapturedAtMs:1000,currentFrameCapturedAtMs:1000,
  maxDistance:2,nowMs:1100
 });
 assert.equal(result.available,true);
 assert.equal(result.matches[0].markerId,'chest-1');
 assert.equal(result.matches[0].status,'spatial_match_unverified');
 assert.equal(result.worldPositionVerified,false);
 assert.equal(result.canGuideMovement,false);
 assert.equal(result.requiresUserConfirmation,true);
});

test('rejects minimap-to-catalog matching for stale frames or mismatched map identity',()=>{
 const {associateMinimapBlobsWithCatalog}=require('../core/genshin-minimap-observation');
 const args={
  visualCandidates:[{center:{x:0.2,y:0.3}}],
  confirmedType:'chest',
  markers:[{id:'chest-1',type:'chest',x:20,y:30,mapId:4,region:'Mondstadt',floor:'Surface'}],
  minimapRect:{left:0,top:0,right:1,bottom:1},
  transform:{mapId:'4',region:'Mondstadt',floor:'Surface',
   coefficients:{x:[100,0,0],y:[0,100,0]}},
  frameCapturedAtMs:1000,currentFrameCapturedAtMs:1000,
  maxDistance:2,nowMs:1100
 };
 const stale=associateMinimapBlobsWithCatalog({...args,currentFrameCapturedAtMs:1001});
 assert.equal(stale.available,false);
 assert.match(stale.reason,/استُبدل/);
 const mismatch=associateMinimapBlobsWithCatalog({...args,
  transform:{...args.transform,region:'Liyue'}});
 assert.equal(mismatch.available,false);
 assert.match(mismatch.reason,/لا توجد علامات فهرس/);
});

test('marks equally close or multiply claimed catalog markers as ambiguous',()=>{
 const {associateMinimapBlobsWithCatalog}=require('../core/genshin-minimap-observation');
 const base={
  visualCandidates:[{center:{x:0.2,y:0.3}}],
  confirmedType:'chest',
  minimapRect:{left:0,top:0,right:1,bottom:1},
  transform:{mapId:'4',region:'Mondstadt',floor:'Surface',
   coefficients:{x:[100,0,0],y:[0,100,0]}},
  frameCapturedAtMs:1000,currentFrameCapturedAtMs:1000,
  maxDistance:3,nowMs:1000
 };
 const tied=associateMinimapBlobsWithCatalog({...base,markers:[
  {id:'a',type:'chest',x:19,y:30,mapId:4,region:'Mondstadt',floor:'Surface'},
  {id:'b',type:'chest',x:21,y:30,mapId:4,region:'Mondstadt',floor:'Surface'}
 ]});
 assert.equal(tied.ambiguous,true);
 assert.equal(tied.matches[0].status,'ambiguous');
});

test('tracks one chromatic candidate using position color and shape across fresh frames',()=>{
 const {analyzeChromaticCandidateSequence}=require('../core/genshin-minimap-observation');
 const candidate=(x,color={r:210,g:80,b:50},aspectRatio=1.2)=>({
  center:{x,y:0.4},meanColor:color,aspectRatio,pixelArea:12,density:0.75
 });
 const frames=[
  {capturedAtMs:100,candidates:[candidate(0.4)]},
  {capturedAtMs:200,candidates:[candidate(0.405,{r:215,g:82,b:52},1.25)]},
  {capturedAtMs:300,candidates:[candidate(0.41,{r:212,g:85,b:54},1.22)]}
 ];
 const result=analyzeChromaticCandidateSequence(frames,{nowCapturedAtMs:350});
 assert.equal(result.available,true);
 assert.equal(result.stable,true);
 assert.equal(result.framesObserved,3);
 assert.equal(result.iconTypeRecognized,false);
 assert.equal(result.playerIdentityVerified,false);
 assert.equal(result.canGuideMovement,false);
 assert.ok(result.maxObservedColorDelta<65);
});

test('classifies multiple chromatic candidates as persistent intermittent or transient',()=>{
  const {analyzeChromaticCandidateSetAcrossFrames}=require('../core/genshin-minimap-observation');
  const candidate=(x,color={r:220,g:90,b:40})=>({
   center:{x,y:0.5},meanColor:color,aspectRatio:1,pixelArea:10,density:0.7
  });
  const frames=[
   {capturedAtMs:100,candidates:[candidate(0.2),candidate(0.8,{r:40,g:180,b:220})]},
   {capturedAtMs:200,candidates:[candidate(0.21),candidate(0.5,{r:80,g:180,b:210})]},
   {capturedAtMs:300,candidates:[candidate(0.22),candidate(0.51,{r:82,g:182,b:212})]}
  ];
  const result=analyzeChromaticCandidateSetAcrossFrames(frames);
  assert.equal(result.available,true);
  assert.deepEqual(result.counts,{persistent:1,intermittent:1,transient:1});
  assert.equal(result.tracks.find(track=>track.status==='persistent').framesObserved,3);
  assert.equal(result.tracks.find(track=>track.status==='intermittent').framesObserved,2);
  assert.equal(result.tracks.find(track=>track.status==='transient').framesObserved,1);
  assert.equal(result.iconTypeRecognized,false);
  assert.equal(result.playerIdentityVerified,false);
  assert.equal(result.canGuideMovement,false);
});
test('rejects multiple-candidate tracking with duplicate frame timestamps',()=>{
  const {analyzeChromaticCandidateSetAcrossFrames}=require('../core/genshin-minimap-observation');
  const candidate={center:{x:0.4,y:0.5},meanColor:{r:200,g:80,b:50},aspectRatio:1,pixelArea:10};
  const frames=[100,100,200].map(capturedAtMs=>({capturedAtMs,candidates:[candidate]}));
  const result=analyzeChromaticCandidateSetAcrossFrames(frames);
  assert.equal(result.available,false);
  assert.match(result.reason,/توقيت/);
});
test('rejects chromatic candidate continuity across an excessive elapsed frame gap',()=>{
 const {analyzeChromaticCandidateSetAcrossFrames}=require('../core/genshin-minimap-observation');
 const candidate={center:{x:0.4,y:0.5},meanColor:{r:200,g:80,b:50},aspectRatio:1,pixelArea:10};
 const frames=[
  {capturedAtMs:100,candidates:[candidate]},
  {capturedAtMs:200,candidates:[candidate]},
  {capturedAtMs:1200,candidates:[candidate]}
 ];
 const result=analyzeChromaticCandidateSetAcrossFrames(frames);
 assert.equal(result.available,false);
 assert.equal(result.ambiguous,true);
 assert.match(result.reason,/الفاصل الزمني/);
 assert.equal(result.playerIdentityVerified,false);
 assert.equal(result.canGuideMovement,false);
 const custom=analyzeChromaticCandidateSetAcrossFrames(frames,{maxFrameGapMs:1100});
 assert.equal(custom.available,true);
 assert.equal(custom.playerIdentityVerified,false);
 assert.equal(custom.canGuideMovement,false);
});

test('rejects ambiguous chromatic tracks and incomplete feature data',()=>{
 const {trackChromaticCandidatesAcrossFrames}=require('../core/genshin-minimap-observation');
 const make=(x)=>({center:{x,y:0.5},meanColor:{r:220,g:90,b:40},aspectRatio:1,pixelArea:10});
 const ambiguous=[
  {candidates:[make(0.3)]},
  {candidates:[make(0.31),make(0.29)]},
  {candidates:[make(0.32)]}
 ];
 assert.equal(trackChromaticCandidatesAcrossFrames(ambiguous).available,false);
 const missing=[
  {candidates:[{center:{x:0.2,y:0.2}}]},
  {candidates:[{center:{x:0.2,y:0.2}}]},
  {candidates:[{center:{x:0.2,y:0.2}}]}
 ];
 assert.equal(trackChromaticCandidatesAcrossFrames(missing).available,false);
});

test('rejects stale chromatic frames and changing candidate colors',()=>{
 const {analyzeChromaticCandidateSequence}=require('../core/genshin-minimap-observation');
 const candidate=(x,r)=>({center:{x,y:0.5},meanColor:{r,g:80,b:40},aspectRatio:1,pixelArea:10});
 const stale=[100,200,300].map(t=>({capturedAtMs:t,candidates:[candidate(0.4,200)]}));
 assert.equal(analyzeChromaticCandidateSequence(stale,{nowCapturedAtMs:2000}).available,false);
 const changed=[220,120,20].map((r,i)=>({capturedAtMs:100+i*50,candidates:[candidate(0.4,r)]}));
 assert.equal(analyzeChromaticCandidateSequence(changed,{nowCapturedAtMs:250}).available,false);
});

test('rejects unavailable ambiguous and truncated frames in direct chromatic analysis',()=>{
 const {trackChromaticCandidatesAcrossFrames,analyzeChromaticCandidateSequence,analyzeChromaticCandidateSetAcrossFrames}=require('../core/genshin-minimap-observation');
 const candidate={center:{x:0.4,y:0.5},meanColor:{r:200,g:80,b:50},aspectRatio:1,pixelArea:10};
 const makeFrames=flags=>[100,200,300].map((capturedAtMs,index)=>({
  capturedAtMs,candidates:[candidate],...(index===1?flags:{})
 }));
 for(const flags of [{available:false},{scanComplete:false},{ambiguous:true},{truncated:true},{diagnostics:{truncated:true}}]){
  const direct=trackChromaticCandidatesAcrossFrames(makeFrames(flags));
  assert.equal(direct.available,false);
  assert.equal(direct.ambiguous,true);
  const sequence=analyzeChromaticCandidateSequence(makeFrames(flags),{nowCapturedAtMs:350});
  assert.equal(sequence.available,false);
  assert.equal(sequence.ambiguous,true);
  const set=analyzeChromaticCandidateSetAcrossFrames(makeFrames(flags));
  assert.equal(set.available,false);
  assert.equal(set.ambiguous,true);
  assert.equal(set.playerIdentityVerified,false);
  assert.equal(set.canGuideMovement,false);
 }
});

test('extracts chromatic minimap blobs with geometry and color descriptors without naming icons',()=>{
 const {findChromaticMarkerCandidates}=require('../core/genshin-minimap-observation');
 const width=20,height=20,data=new Uint8ClampedArray(width*height*4);
 for(let i=0;i<width*height;i++){data[i*4]=20;data[i*4+1]=20;data[i*4+2]=20;data[i*4+3]=255;}
 for(let y=8;y<=10;y++)for(let x=8;x<=10;x++){
  const i=(y*width+x)*4;data[i]=220;data[i+1]=80;data[i+2]=60;data[i+3]=255;
 }
 const result=findChromaticMarkerCandidates({width,height,data},{
  rect:{left:0,top:0,right:1,bottom:1},minArea:4,maxArea:20,minColorSpread:40
 });
 assert.equal(result.available,true);
 assert.equal(result.candidates.length,1);
 assert.equal(result.candidates[0].pixelArea,9);
 assert.deepEqual(result.candidates[0].meanColor,{r:220,g:80,b:60});
 assert.equal(result.source,'chromatic_connected_components_not_icon_recognition');
 assert.equal(result.playerIdentityVerified,false);
 assert.equal(result.canGuideMovement,false);
 assert.equal(result.requiresUserConfirmation,true);
});

test('does not classify achromatic pixels as chromatic markers and reports multiple blobs as ambiguous',()=>{
 const {findChromaticMarkerCandidates}=require('../core/genshin-minimap-observation');
 const width=20,height=20,data=new Uint8ClampedArray(width*height*4);
 for(let i=0;i<width*height;i++){data[i*4]=230;data[i*4+1]=230;data[i*4+2]=230;data[i*4+3]=255;}
 const rect={left:0,top:0,right:1,bottom:1};
 const none=findChromaticMarkerCandidates({width,height,data},{rect,minArea:3});
 assert.equal(none.available,false);
 for(let i=0;i<width*height;i++){data[i*4]=15;data[i*4+1]=15;data[i*4+2]=15;}
 for(const [x0,y0] of [[3,3],[14,14]])for(let y=y0;y<y0+2;y++)for(let x=x0;x<x0+2;x++){
  const i=(y*width+x)*4;data[i]=60;data[i+1]=190;data[i+2]=100;
 }
 const multiple=findChromaticMarkerCandidates({width,height,data},{rect,minArea:3,maxArea:20});
 assert.equal(multiple.candidates.length,2);
 assert.equal(multiple.ambiguous,true);
 assert.equal(multiple.canGuideMovement,false);
});

test('requires an explicit type filter and never infers icon type from bright pixels',()=>{
 const {associateMinimapBlobsWithCatalog}=require('../core/genshin-minimap-observation');
 const args={
  visualCandidates:[{center:{x:0.2,y:0.3}}],
  markers:[{id:'chest-1',type:'chest',x:20,y:30,mapId:4,region:'Mondstadt',floor:'Surface'}],
  minimapRect:{left:0,top:0,right:1,bottom:1},
  transform:{mapId:'4',region:'Mondstadt',floor:'Surface',
   coefficients:{x:[100,0,0],y:[0,100,0]}},
  frameCapturedAtMs:1000,currentFrameCapturedAtMs:1000,
  maxDistance:2,nowMs:1000
 };
 const missing=associateMinimapBlobsWithCatalog(args);
 assert.equal(missing.available,false);
 assert.match(missing.reason,/اختيار نوع علامة/);
 const wrongType=associateMinimapBlobsWithCatalog({...args,confirmedType:'waypoint'});
 assert.equal(wrongType.available,false);
 assert.match(wrongType.reason,/لا توجد علامات فهرس/);
 const filtered=associateMinimapBlobsWithCatalog({...args,confirmedType:'chest'});
 assert.equal(filtered.typeFilter,'chest');
 assert.equal(filtered.typeIdentityVerified,false);
 assert.equal(filtered.worldPositionVerified,false);
 assert.equal(filtered.canGuideMovement,false);
 assert.equal(filtered.matches[0].status,'spatial_match_unverified');
 assert.equal(filtered.matches[0].markerId,'chest-1');
 assert.equal(filtered.matches[0].distance,0);
 assert.equal(filtered.requiresUserConfirmation,true);
});

test('marks nearby catalog alternatives ambiguous within a configurable distance margin',()=>{
 const {associateMinimapBlobsWithCatalog}=require('../core/genshin-minimap-observation');
 const args={
  visualCandidates:[{center:{x:0.2,y:0.3}}],
  markers:[
   {id:'chest-a',type:'chest',x:20,y:30,mapId:4,region:'Mondstadt',floor:'Surface'},
   {id:'chest-b',type:'chest',x:20.2,y:30,mapId:4,region:'Mondstadt',floor:'Surface'}
  ],
  minimapRect:{left:0,top:0,right:1,bottom:1},
  transform:{mapId:'4',region:'Mondstadt',floor:'Surface',coefficients:{x:[100,0,0],y:[0,100,0]}},
  frameCapturedAtMs:1000,currentFrameCapturedAtMs:1000,maxDistance:2,ambiguityMargin:0.5,nowMs:1000
 };
 const result=associateMinimapBlobsWithCatalog({...args,confirmedType:'chest'});
 assert.equal(result.available,true);
 assert.equal(result.ambiguous,true);
 assert.equal(result.matches[0].status,'ambiguous');
 assert.equal(result.matches[0].nearestMarkerId,'chest-a');
 assert.equal(result.matches[0].alternativeMarkerId,'chest-b');
 assert.equal(result.typeIdentityVerified,false);
 assert.equal(result.worldPositionVerified,false);
 assert.equal(result.canGuideMovement,false);
});

test('recovers the same minimap candidate after one missing frame without treating it as fully persistent',()=>{
 const {analyzeChromaticCandidateSetAcrossFrames,associateChromaticTracksWithCatalogAcrossFrames}=require('../core/genshin-minimap-observation');
 const candidate=x=>({center:{x,y:0.3},meanColor:{r:210,g:80,b:50},aspectRatio:1.1,pixelArea:12,density:0.75});
 const tracking=analyzeChromaticCandidateSetAcrossFrames([
  {capturedAtMs:100,candidates:[candidate(0.2)]},
  {capturedAtMs:200,candidates:[]},
  {capturedAtMs:300,candidates:[candidate(0.201)]}
 ]);
 assert.equal(tracking.available,true);
 assert.equal(tracking.counts.persistent,0);
 assert.equal(tracking.counts.recovered,1);
 const track=tracking.tracks[0];
 assert.equal(track.status,'recovered');
 assert.deepEqual(track.frameObservations.map(item=>item.frameIndex),[0,2]);
 const result=associateChromaticTracksWithCatalogAcrossFrames({
  tracks:tracking.tracks,confirmedType:'chest',
  markers:[{id:'chest-1',type:'chest',x:20.1,y:30,mapId:4,region:'Mondstadt',floor:'Surface'}],
  minimapRect:{left:0,top:0,right:1,bottom:1},
  transform:{mapId:'4',region:'Mondstadt',floor:'Surface',coefficients:{x:[100,0,0],y:[0,100,0]}},
  maxDistance:2,nowMs:350
 });
 assert.equal(result.available,true);
 assert.equal(result.matches[0].framesMatched,2);
 assert.equal(result.recoveredTracks,1);
 assert.equal(result.worldPositionVerified,false);
 assert.equal(result.canGuideMovement,false);
});
test('does not recover a candidate after a large color change during a one-frame gap',()=>{
 const {analyzeChromaticCandidateSetAcrossFrames}=require('../core/genshin-minimap-observation');
 const candidate=(x,color)=>({center:{x,y:0.3},meanColor:color,aspectRatio:1.1,pixelArea:12,density:0.75});
 const result=analyzeChromaticCandidateSetAcrossFrames([
  {capturedAtMs:100,candidates:[candidate(0.2,{r:210,g:80,b:50})]},
  {capturedAtMs:200,candidates:[]},
  {capturedAtMs:300,candidates:[candidate(0.201,{r:150,g:170,b:190})]}
 ]);
 assert.equal(result.available,true);
 assert.equal(result.counts.recovered,0);
 assert.equal(result.tracks.filter(track=>track.status==='recovered').length,0);
 assert.equal(result.canGuideMovement,false);
});
test('does not recover a candidate after a large size or aspect change during a one-frame gap',()=>{
 const {analyzeChromaticCandidateSetAcrossFrames}=require('../core/genshin-minimap-observation');
 const candidate=(area,aspect)=>({center:{x:0.2,y:0.3},meanColor:{r:210,g:80,b:50},aspectRatio:aspect,pixelArea:area,density:0.75});
 for(const returned of [candidate(30,1.1),candidate(12,1.8)]){
  const result=analyzeChromaticCandidateSetAcrossFrames([
   {capturedAtMs:100,candidates:[candidate(12,1.1)]},
   {capturedAtMs:200,candidates:[]},
   {capturedAtMs:300,candidates:[returned]}
  ]);
  assert.equal(result.available,true);
  assert.equal(result.counts.recovered,0);
  assert.equal(result.tracks.some(track=>track.status==='recovered'),false);
  assert.equal(result.canGuideMovement,false);
 }
});
test('recovers a candidate after a one-frame gap only when color, size, and shape remain close',()=>{
 const {analyzeChromaticCandidateSetAcrossFrames}=require('../core/genshin-minimap-observation');
 const candidate=(x,area)=>({center:{x,y:0.3},meanColor:{r:210,g:80,b:50},aspectRatio:1.1,pixelArea:area,density:0.75});
 const result=analyzeChromaticCandidateSetAcrossFrames([
  {capturedAtMs:100,candidates:[candidate(0.2,12)]},
  {capturedAtMs:200,candidates:[]},
  {capturedAtMs:300,candidates:[candidate(0.201,13)]}
 ]);
 assert.equal(result.available,true);
 assert.equal(result.counts.recovered,1);
 assert.equal(result.tracks.find(track=>track.status==='recovered').maxObservedAreaRatioDelta<0.3,true);
 assert.equal(result.canGuideMovement,false);
});
test('does not bridge a missing candidate when its return is ambiguous',()=>{
 const {analyzeChromaticCandidateSetAcrossFrames}=require('../core/genshin-minimap-observation');
 const candidate=x=>({center:{x,y:0.3},meanColor:{r:210,g:80,b:50},aspectRatio:1.1,pixelArea:12,density:0.75});
 const result=analyzeChromaticCandidateSetAcrossFrames([
  {capturedAtMs:100,candidates:[candidate(0.2)]},
  {capturedAtMs:200,candidates:[]},
  {capturedAtMs:300,candidates:[candidate(0.201),candidate(0.202)]}
 ]);
 assert.equal(result.available,false);
 assert.equal(result.ambiguous,true);
 assert.equal(result.canGuideMovement,false);
});
test('does not reconnect a candidate after more than one missing frame',()=>{
 const {analyzeChromaticCandidateSetAcrossFrames}=require('../core/genshin-minimap-observation');
 const candidate=x=>({center:{x,y:0.3},meanColor:{r:210,g:80,b:50},aspectRatio:1.1,pixelArea:12,density:0.75});
 const result=analyzeChromaticCandidateSetAcrossFrames([
  {capturedAtMs:100,candidates:[candidate(0.2)]},
  {capturedAtMs:200,candidates:[]},
  {capturedAtMs:300,candidates:[]},
  {capturedAtMs:400,candidates:[candidate(0.201)]}
 ]);
 assert.equal(result.available,true);
 assert.equal(result.counts.recovered,0);
 assert.equal(result.tracks.some(track=>track.status==='persistent'),false);
});
test('requires the same catalog marker to remain nearest across three frames',()=>{
 const {analyzeChromaticCandidateSetAcrossFrames,associateChromaticTracksWithCatalogAcrossFrames}=require('../core/genshin-minimap-observation');
 const candidate=x=>({center:{x,y:0.3},meanColor:{r:210,g:80,b:50},aspectRatio:1.1,pixelArea:12,density:0.75});
 const tracking=analyzeChromaticCandidateSetAcrossFrames([
  {capturedAtMs:100,candidates:[candidate(0.2)]},
  {capturedAtMs:200,candidates:[candidate(0.201)]},
  {capturedAtMs:300,candidates:[candidate(0.202)]}
 ]);
 const result=associateChromaticTracksWithCatalogAcrossFrames({
  tracks:tracking.tracks,confirmedType:'chest',
  markers:[{id:'chest-1',type:'chest',x:20.1,y:30,mapId:4,region:'Mondstadt',floor:'Surface'}],
  minimapRect:{left:0,top:0,right:1,bottom:1},
  transform:{mapId:'4',region:'Mondstadt',floor:'Surface',coefficients:{x:[100,0,0],y:[0,100,0]}},
  maxDistance:2,nowMs:350
 });
 assert.equal(result.available,true);
 assert.equal(result.temporalConsistencyVerified,true);
 assert.equal(result.matches[0].status,'temporal_spatial_match_unverified');
 assert.equal(result.matches[0].framesMatched,3);
 assert.equal(result.matches[0].markerId,'chest-1');
 assert.equal(result.worldPositionVerified,false);
 assert.equal(result.canGuideMovement,false);
});
test('rejects catalog match when nearest marker changes between frames',()=>{
 const {analyzeChromaticCandidateSetAcrossFrames,associateChromaticTracksWithCatalogAcrossFrames}=require('../core/genshin-minimap-observation');
 const candidate=x=>({center:{x,y:0.3},meanColor:{r:210,g:80,b:50},aspectRatio:1.1,pixelArea:12,density:0.75});
 const tracking=analyzeChromaticCandidateSetAcrossFrames([
  {capturedAtMs:100,candidates:[candidate(0.2)]},
  {capturedAtMs:200,candidates:[candidate(0.208)]},
  {capturedAtMs:300,candidates:[candidate(0.209)]}
 ]);
 const result=associateChromaticTracksWithCatalogAcrossFrames({
  tracks:tracking.tracks,confirmedType:'chest',
  markers:[
   {id:'chest-a',type:'chest',x:20,y:30,mapId:4,region:'Mondstadt',floor:'Surface'},
   {id:'chest-b',type:'chest',x:20.9,y:30,mapId:4,region:'Mondstadt',floor:'Surface'}
  ],
  minimapRect:{left:0,top:0,right:1,bottom:1},
  transform:{mapId:'4',region:'Mondstadt',floor:'Surface',coefficients:{x:[100,0,0],y:[0,100,0]}},
  maxDistance:2,ambiguityMargin:0.5,nowMs:350
 });
 assert.equal(result.available,false);
 assert.match(result.reason,/تغيّرت/);
 assert.equal(result.canGuideMovement,false);
});
test('rejects temporal catalog comparison when a candidate drifts across the minimap',()=>{
 const {analyzeChromaticCandidateSetAcrossFrames,associateChromaticTracksWithCatalogAcrossFrames}=require('../core/genshin-minimap-observation');
 const candidate=x=>({center:{x,y:0.3},meanColor:{r:210,g:80,b:50},aspectRatio:1.1,pixelArea:12,density:0.75});
 const tracking=analyzeChromaticCandidateSetAcrossFrames([
  {capturedAtMs:100,candidates:[candidate(0.2)]},
  {capturedAtMs:200,candidates:[candidate(0.21)]},
  {capturedAtMs:300,candidates:[candidate(0.225)]}
 ]);
 const result=associateChromaticTracksWithCatalogAcrossFrames({
  tracks:tracking.tracks,confirmedType:'chest',
  markers:[{id:'chest-1',type:'chest',x:20,y:30,mapId:4,region:'Mondstadt',floor:'Surface'}],
  minimapRect:{left:0,top:0,right:1,bottom:1},
  transform:{mapId:'4',region:'Mondstadt',floor:'Surface',coefficients:{x:[100,0,0],y:[0,100,0]}},
  maxDistance:3,nowMs:350
 });
 assert.equal(result.available,false);
 assert.match(result.reason,/تحرك المرشح/);
 assert.equal(result.temporalConsistencyVerified,false);
 assert.equal(result.canGuideMovement,false);
});
test('rejects invalid ambiguity margins and stale catalog comparisons',()=>{
 const {associateMinimapBlobsWithCatalog}=require('../core/genshin-minimap-observation');
 const args={
  visualCandidates:[{center:{x:0.2,y:0.3}}],
  markers:[{id:'chest-1',type:'chest',x:20,y:30,mapId:4,region:'Mondstadt',floor:'Surface'}],
  minimapRect:{left:0,top:0,right:1,bottom:1},
  transform:{mapId:'4',region:'Mondstadt',floor:'Surface',coefficients:{x:[100,0,0],y:[0,100,0]}},
  frameCapturedAtMs:1000,currentFrameCapturedAtMs:1000,maxDistance:2,nowMs:1000,confirmedType:'chest'
 };
 const missingClock=associateMinimapBlobsWithCatalog({...args,nowMs:undefined});
 assert.equal(missingClock.available,false);
 assert.equal(missingClock.canGuideMovement,false);
 assert.equal(associateMinimapBlobsWithCatalog({...args,ambiguityMargin:3}).available,false);
 assert.equal(associateMinimapBlobsWithCatalog({...args,nowMs:3000}).available,false);
});

test('rejects near-collinear world calibration anchors even when their ranges appear broad',()=>{
  const {calibrateWorldTransform}=require('../core/genshin-minimap-observation');
  const anchors=[
    {minimap:{x:0.05,y:0.05},world:{x:5,y:5},provenance:{kind:'user_confirmed_reference',referenceId:'test-anchor-42',confirmedByUser:true,confirmedAtMs:9000}},
    {minimap:{x:0.35,y:0.35001},world:{x:35,y:35},provenance:{kind:'user_confirmed_reference',referenceId:'test-anchor-43',confirmedByUser:true,confirmedAtMs:9000}},
    {minimap:{x:0.65,y:0.64999},world:{x:65,y:65},provenance:{kind:'user_confirmed_reference',referenceId:'test-anchor-44',confirmedByUser:true,confirmedAtMs:9000}},
    {minimap:{x:0.95,y:0.95},world:{x:95,y:95},provenance:{kind:'user_confirmed_reference',referenceId:'test-anchor-45',confirmedByUser:true,confirmedAtMs:9000}}
  ];
  assert.throws(()=>calibrateWorldTransform({mapId:'map',region:'Mondstadt',floor:'Ground',anchors}),/متقاربة أو شبه خطية/);
});

test('reports calibration anchor spatial coverage when geometry is sufficient',()=>{
  const {calibrateWorldTransform}=require('../core/genshin-minimap-observation');
  const anchors=[
    {minimap:{x:0.05,y:0.05},world:{x:5,y:5},provenance:{kind:'user_confirmed_reference',referenceId:'test-anchor-46',confirmedByUser:true,confirmedAtMs:9000}},
    {minimap:{x:0.95,y:0.05},world:{x:95,y:5},provenance:{kind:'user_confirmed_reference',referenceId:'test-anchor-47',confirmedByUser:true,confirmedAtMs:9000}},
    {minimap:{x:0.05,y:0.95},world:{x:5,y:95},provenance:{kind:'user_confirmed_reference',referenceId:'test-anchor-48',confirmedByUser:true,confirmedAtMs:9000}},
    {minimap:{x:0.95,y:0.95},world:{x:95,y:95},provenance:{kind:'user_confirmed_reference',referenceId:'test-anchor-49',confirmedByUser:true,confirmedAtMs:9000}}
  ];
  const result=calibrateWorldTransform({mapId:'map',region:'Mondstadt',floor:'Ground',anchors});
  assert.ok(result.geometry.coverageRatio>0.01);
  assert.ok(result.geometry.minorVariance>=1e-4);
  assert.equal(result.anchorCount,4);
});

test('rejects chromatic tracks when candidate size changes sharply across frames',()=>{
 const {analyzeChromaticCandidateSequence}=require('../core/genshin-minimap-observation');
 const candidate=(area)=>({center:{x:0.4,y:0.5},meanColor:{r:210,g:90,b:40},aspectRatio:1,pixelArea:area});
 const frames=[10,10,50].map((area,i)=>({capturedAtMs:100+i*50,candidates:[candidate(area)]}));
 const result=analyzeChromaticCandidateSequence(frames,{nowCapturedAtMs:200});
 assert.equal(result.available,false);
 assert.equal(result.canGuideMovement,false);
});

test('passes a caller-provided size tolerance into chromatic sequence tracking',()=>{
 const {analyzeChromaticCandidateSequence}=require('../core/genshin-minimap-observation');
 const candidate=area=>({center:{x:0.4,y:0.5},meanColor:{r:210,g:90,b:40},aspectRatio:1,pixelArea:area});
 const frames=[10,12,12].map((area,i)=>({capturedAtMs:100+i*50,candidates:[candidate(area)]}));
 const strict=analyzeChromaticCandidateSequence(frames,{nowCapturedAtMs:200,maxAreaRatioDelta:0.1});
 const permissive=analyzeChromaticCandidateSequence(frames,{nowCapturedAtMs:200,maxAreaRatioDelta:0.3});
 assert.equal(strict.available,false);
 assert.equal(permissive.available,true);
 assert.equal(permissive.canGuideMovement,false);
});

test('rejects chromatic sequences with duplicate or future timestamps',()=>{
 const {analyzeChromaticCandidateSequence}=require('../core/genshin-minimap-observation');
 const candidate={center:{x:0.4,y:0.5},meanColor:{r:210,g:90,b:40},aspectRatio:1,pixelArea:10};
 const duplicate=[100,100,200].map(capturedAtMs=>({capturedAtMs,candidates:[candidate]}));
 const future=[100,200,300].map(capturedAtMs=>({capturedAtMs,candidates:[candidate]}));
 assert.equal(analyzeChromaticCandidateSequence(duplicate,{nowCapturedAtMs:300}).available,false);
 assert.equal(analyzeChromaticCandidateSequence(future,{nowCapturedAtMs:250}).available,false);
});

test('rejects a chromatic candidate that disappears before the final frame',()=>{
 const {analyzeChromaticCandidateSequence}=require('../core/genshin-minimap-observation');
 const candidate={center:{x:0.4,y:0.5},meanColor:{r:210,g:90,b:40},aspectRatio:1,pixelArea:10};
 const frames=[
  {capturedAtMs:100,candidates:[candidate]},
  {capturedAtMs:150,candidates:[]},
  {capturedAtMs:200,candidates:[candidate]}
 ];
 const result=analyzeChromaticCandidateSequence(frames,{nowCapturedAtMs:200});
 assert.equal(result.available,false);
 assert.equal(result.stable,false);
 assert.equal(result.canGuideMovement,false);
});


test('estimates a consistent minimap background translation without authorizing movement',()=>{
 const {estimateBackgroundTranslation}=require('../core/genshin-minimap-observation');
 const width=80,height=80,previous=new Uint8ClampedArray(width*height*4),current=new Uint8ClampedArray(width*height*4);
 const value=(x,y)=>((x*73+y*151+x*y*19+(x%7)*43+(y%11)*29)%220)+20;
 for(let y=0;y<height;y++)for(let x=0;x<width;x++){
  const i=(y*width+x)*4,v=value(x,y);
  previous[i]=previous[i+1]=previous[i+2]=v;previous[i+3]=255;
  const sx=x-2,sy=y+1,si=(y*width+x)*4,sv=sx>=0&&sy>=0&&sx<width&&sy<height?value(sx,sy):0;
  current[si]=current[si+1]=current[si+2]=sv;current[si+3]=255;
 }
 const result=estimateBackgroundTranslation(
  {width,height,data:previous},{width,height,data:current},
  {rect:{left:0.1,top:0.1,right:0.9,bottom:0.9},maxShiftPixels:4,minPatchMatches:5}
 );
 assert.equal(result.available,true);
 assert.equal(result.dx,2);
 assert.equal(result.dy,-1);
 assert.equal(result.backgroundMotionVerified,false);
 assert.equal(result.canGuideMovement,false);
});

test('rejects background motion estimation when the minimap region has no texture',()=>{
 const {estimateBackgroundTranslation}=require('../core/genshin-minimap-observation');
 const width=64,height=64,data=new Uint8ClampedArray(width*height*4);
 for(let i=0;i<width*height;i++){data[i*4]=80;data[i*4+1]=80;data[i*4+2]=80;data[i*4+3]=255;}
 const result=estimateBackgroundTranslation({width,height,data},{width,height,data},{
  rect:{left:0.1,top:0.1,right:0.9,bottom:0.9}
 });
 assert.equal(result.available,false);
 assert.equal(result.canGuideMovement,false);
});


test('estimates a small minimap background scale change without verifying identity or movement',()=>{
 const {estimateBackgroundScale}=require('../core/genshin-minimap-observation');
 const width=96,height=96,center=47.5,previous=new Uint8ClampedArray(width*height*4),current=new Uint8ClampedArray(width*height*4);
 const value=(x,y)=>Math.max(0,Math.min(255,90+((Math.floor(x/3)*37+Math.floor(y/4)*53+Math.floor((x+y)/7)*19)%130)));
 for(let y=0;y<height;y++)for(let x=0;x<width;x++){
  const i=(y*width+x)*4,v=value(x,y);
  previous[i]=previous[i+1]=previous[i+2]=v;previous[i+3]=255;
 }
 for(let y=0;y<height;y++)for(let x=0;x<width;x++){
  const sx=center+(x-center)/1.04,sy=center+(y-center)/1.04;
  const v=sx>=0&&sy>=0&&sx<width&&sy<height?value(sx,sy):0;
  const i=(y*width+x)*4;current[i]=current[i+1]=current[i+2]=v;current[i+3]=255;
 }
 const result=estimateBackgroundScale({width,height,data:previous},{width,height,data:current},{
  rect:{left:0.12,top:0.12,right:0.88,bottom:0.88},gridSize:3,patchRadius:2,
  maxShiftPixels:2,minPatchMatches:5,scaleSteps:7,minScale:0.94,maxScale:1.06
 });
 assert.equal(result.available,true);
 assert.ok(Math.abs(result.scale-1.04)<=0.02);
 assert.equal(result.backgroundScaleVerified,false);
 assert.equal(result.canGuideMovement,false);
});

test('rejects minimap scale estimation on a textureless background',()=>{
 const {estimateBackgroundScale}=require('../core/genshin-minimap-observation');
 const width=64,height=64,data=new Uint8ClampedArray(width*height*4);
 for(let i=0;i<width*height;i++){data[i*4]=90;data[i*4+1]=90;data[i*4+2]=90;data[i*4+3]=255;}
 const result=estimateBackgroundScale({width,height,data},{width,height,data},{
  rect:{left:0.1,top:0.1,right:0.9,bottom:0.9}
 });
 assert.equal(result.available,false);
 assert.equal(result.canGuideMovement,false);
});


test('estimates a small minimap background rotation without verifying identity or movement',()=>{
 const {estimateBackgroundRotation}=require('../core/genshin-minimap-observation');
 const width=112,height=112,center=(width-1)/2,previous=new Uint8ClampedArray(width*height*4),current=new Uint8ClampedArray(width*height*4);
 const value=(x,y)=>Math.max(0,Math.min(255,70+((Math.floor(x/3)*37+Math.floor(y/4)*53+Math.floor((x+y)/7)*19)%150)));
 for(let y=0;y<height;y++)for(let x=0;x<width;x++){
  const i=(y*width+x)*4,v=value(x,y);
  previous[i]=previous[i+1]=previous[i+2]=v;previous[i+3]=255;
 }
 const angle=4*Math.PI/180,cos=Math.cos(angle),sin=Math.sin(angle);
 for(let y=0;y<height;y++)for(let x=0;x<width;x++){
  const dx=x-center,dy=y-center;
  const sx=center+dx*cos+dy*sin,sy=center-dx*sin+dy*cos;
  const v=sx>=0&&sy>=0&&sx<width&&sy<height?value(sx,sy):0;
  const i=(y*width+x)*4;current[i]=current[i+1]=current[i+2]=v;current[i+3]=255;
 }
 const result=estimateBackgroundRotation({width,height,data:previous},{width,height,data:current},{
  rect:{left:0.12,top:0.12,right:0.88,bottom:0.88},gridSize:3,patchRadius:2,
  maxShiftPixels:2,minPatchMatches:5,angleSteps:9,minAngleDegrees:-8,maxAngleDegrees:8
 });
 assert.equal(result.available,true);
 assert.ok(Math.abs(result.rotationDegrees-4)<=2.1);
 assert.equal(result.backgroundRotationVerified,false);
 assert.equal(result.canGuideMovement,false);
});

test('uses a finer default minimap rotation search and reports its angular resolution',()=>{
 const {estimateBackgroundRotation}=require('../core/genshin-minimap-observation');
 const width=112,height=112,center=(width-1)/2,previous=new Uint8ClampedArray(width*height*4),current=new Uint8ClampedArray(width*height*4);
 const value=(x,y)=>Math.max(0,Math.min(255,70+((Math.floor(x/3)*37+Math.floor(y/4)*53+Math.floor((x+y)/7)*19)%150)));
 for(let y=0;y<height;y++)for(let x=0;x<width;x++){
  const i=(y*width+x)*4,v=value(x,y);previous[i]=previous[i+1]=previous[i+2]=v;previous[i+3]=255;
 }
 const angle=2*Math.PI/180,cos=Math.cos(angle),sin=Math.sin(angle);
 for(let y=0;y<height;y++)for(let x=0;x<width;x++){
  const dx=x-center,dy=y-center,sx=center+dx*cos+dy*sin,sy=center-dx*sin+dy*cos;
  const v=sx>=0&&sy>=0&&sx<width&&sy<height?value(sx,sy):0;
  const i=(y*width+x)*4;current[i]=current[i+1]=current[i+2]=v;current[i+3]=255;
 }
 const result=estimateBackgroundRotation({width,height,data:previous},{width,height,data:current},{
  rect:{left:0.12,top:0.12,right:0.88,bottom:0.88},maxShiftPixels:2
 });
 assert.equal(result.canGuideMovement,false);
 if(result.available)assert.ok(result.angularResolution<=0.5);
});

test('rejects minimap rotation estimates that reach the configured search boundary',()=>{
 const {estimateBackgroundRotation}=require('../core/genshin-minimap-observation');
 const width=112,height=112,center=(width-1)/2,previous=new Uint8ClampedArray(width*height*4),current=new Uint8ClampedArray(width*height*4);
 const value=(x,y)=>Math.max(0,Math.min(255,70+((Math.floor(x/3)*37+Math.floor(y/4)*53+Math.floor((x+y)/7)*19)%150)));
 for(let y=0;y<height;y++)for(let x=0;x<width;x++){
  const i=(y*width+x)*4,v=value(x,y);previous[i]=previous[i+1]=previous[i+2]=v;previous[i+3]=255;
 }
 const angle=10*Math.PI/180,cos=Math.cos(angle),sin=Math.sin(angle);
 for(let y=0;y<height;y++)for(let x=0;x<width;x++){
  const dx=x-center,dy=y-center,sx=center+dx*cos+dy*sin,sy=center-dx*sin+dy*cos;
  const v=sx>=0&&sy>=0&&sx<width&&sy<height?value(sx,sy):0;
  const i=(y*width+x)*4;current[i]=current[i+1]=current[i+2]=v;current[i+3]=255;
 }
 const result=estimateBackgroundRotation({width,height,data:previous},{width,height,data:current},{
  rect:{left:0.12,top:0.12,right:0.88,bottom:0.88},maxShiftPixels:2
 });
 assert.equal(result.available,false);
 assert.equal(result.canGuideMovement,false);
 assert.match(result.reason,/حد مجال البحث/);
});

test('rejects minimap rotation estimation on a textureless background',()=>{
 const {estimateBackgroundRotation}=require('../core/genshin-minimap-observation');
 const width=64,height=64,data=new Uint8ClampedArray(width*height*4);
 for(let i=0;i<width*height;i++){data[i*4]=90;data[i*4+1]=90;data[i*4+2]=90;data[i*4+3]=255;}
 const result=estimateBackgroundRotation({width,height,data},{width,height,data},{
  rect:{left:0.1,top:0.1,right:0.9,bottom:0.9}
 });
 assert.equal(result.available,false);
 assert.equal(result.canGuideMovement,false);
});



test('rejects rotation estimates when textured patches are confined to one minimap corner',()=>{
 const {estimateBackgroundRotation}=require('../core/genshin-minimap-observation');
 const width=112,height=112,data=new Uint8ClampedArray(width*height*4);
 for(let y=0;y<height;y++)for(let x=0;x<width;x++){
  const i=(y*width+x)*4;
  const textured=x<70&&y<70;
  const v=textured?70+((Math.floor(x/3)*37+Math.floor(y/4)*53+Math.floor((x+y)/7)*19)%150):90;
  data[i]=data[i+1]=data[i+2]=v;data[i+3]=255;
 }
 const result=estimateBackgroundRotation({width,height,data},{width,height,data},{
  rect:{left:0.12,top:0.12,right:0.88,bottom:0.88},gridSize:3,patchRadius:2,
  maxShiftPixels:2,minPatchMatches:3
 });
 assert.equal(result.available,false);
 assert.equal(result.canGuideMovement,false);
 assert.match(result.reason,/متجمعة/);
});

test('accepts only mutually aligned low-motion scale and rotation diagnostics as stable',()=>{
 const {assessBackgroundTransformStability}=require('../core/genshin-minimap-observation');
 const motion=[{available:true,fromFrame:1,toFrame:2,dx:1,dy:0}];
 const scale=[{available:true,fromFrame:1,toFrame:2,scale:1.005}];
 const rotation=[{available:true,fromFrame:1,toFrame:2,rotationDegrees:0.5}];
 const result=assessBackgroundTransformStability(motion,scale,rotation);
 assert.equal(result.available,true);
 assert.equal(result.stable,true);
 assert.equal(result.canInferPlayerPosition,false);
 assert.equal(result.canGuideMovement,false);
});

test('blocks spatial inference when any background transform is unstable or ambiguous',()=>{
 const {assessBackgroundTransformStability}=require('../core/genshin-minimap-observation');
 const motion=[{available:true,fromFrame:1,toFrame:2,dx:8,dy:0}];
 const scale=[{available:true,fromFrame:1,toFrame:2,scale:1.01}];
 const rotation=[{available:true,fromFrame:1,toFrame:2,rotationDegrees:0.2}];
 const unstable=assessBackgroundTransformStability(motion,scale,rotation);
 assert.equal(unstable.available,true);
 assert.equal(unstable.stable,false);
 assert.equal(unstable.canInferPlayerPosition,false);
 const missing=assessBackgroundTransformStability(motion,[{available:false}],rotation);
 assert.equal(missing.available,false);
 assert.equal(missing.canGuideMovement,false);
});

test('rejects transform diagnostics that refer to different frame pairs',()=>{
 const {assessBackgroundTransformStability}=require('../core/genshin-minimap-observation');
 const result=assessBackgroundTransformStability(
  [{available:true,fromFrame:1,toFrame:2,dx:0,dy:0}],
  [{available:true,fromFrame:2,toFrame:3,scale:1}],
  [{available:true,fromFrame:1,toFrame:2,rotationDegrees:0}]
 );
 assert.equal(result.available,false);
 assert.equal(result.canInferPlayerPosition,false);
});



test('rejects background transforms whose timestamps differ despite matching frame numbers',()=>{
 const {assessBackgroundTransformStability}=require('../core/genshin-minimap-observation');
 const result=assessBackgroundTransformStability(
  [{available:true,fromFrame:1,toFrame:2,fromCapturedAtMs:100,toCapturedAtMs:200,dx:0,dy:0}],
  [{available:true,fromFrame:1,toFrame:2,fromCapturedAtMs:101,toCapturedAtMs:200,scale:1}],
  [{available:true,fromFrame:1,toFrame:2,fromCapturedAtMs:100,toCapturedAtMs:200,rotationDegrees:0}]
 );
 assert.equal(result.available,false);
 assert.equal(result.canInferPlayerPosition,false);
 assert.match(result.reason,/توقيتات/);
});

test('rejects background transform timestamps that are not increasing',()=>{
 const {assessBackgroundTransformStability}=require('../core/genshin-minimap-observation');
 const pair={available:true,fromFrame:1,toFrame:2,fromCapturedAtMs:200,toCapturedAtMs:100};
 const result=assessBackgroundTransformStability(
  [{...pair,dx:0,dy:0}],[{...pair,scale:1}],[{...pair,rotationDegrees:0}]
 );
 assert.equal(result.available,false);
 assert.equal(result.canGuideMovement,false);
});

test('rejects minimap tracking when frame timestamps contain a dropped-frame gap',()=>{
 const {analyzeMarkerFrameSequence}=require('../core/genshin-minimap-observation');
 const frames=[1000,1100,2100].map((capturedAtMs,i)=>({
  capturedAtMs,candidates:[{center:{x:0.4+i*0.001,y:0.6}}],imageWidth:320,imageHeight:240
 }));
 const result=analyzeMarkerFrameSequence(frames,{nowCapturedAtMs:2200,maxFrameGapMs:500});
 assert.equal(result.available,false);
 assert.match(result.reason,/فجوة زمنية/);
 assert.equal(result.canGuideMovement,false);
});

test('rejects minimap tracking when frame dimensions change within a sequence',()=>{
 const {analyzeMarkerFrameSequence}=require('../core/genshin-minimap-observation');
 const frames=[1000,1100,1200].map((capturedAtMs,i)=>({
  capturedAtMs,candidates:[{center:{x:0.4+i*0.001,y:0.6}}],
  imageWidth:i===1?640:320,imageHeight:240
 }));
 const result=analyzeMarkerFrameSequence(frames,{nowCapturedAtMs:1300});
 assert.equal(result.available,false);
 assert.match(result.reason,/تغيّرت أبعاد الصورة/);
 assert.equal(result.canGuideMovement,false);
});

test('rejects incomplete or invalid frame dimensions before minimap tracking',()=>{
 const {analyzeMarkerFrameSequence}=require('../core/genshin-minimap-observation');
 const frames=[1000,1100,1200].map((capturedAtMs,i)=>({
  capturedAtMs,candidates:[{center:{x:0.4+i*0.001,y:0.6}}],
  imageWidth:i===1?0:320,imageHeight:240
 }));
 const result=analyzeMarkerFrameSequence(frames,{nowCapturedAtMs:1300});
 assert.equal(result.available,false);
 assert.equal(result.canGuideMovement,false);
});


test('rejects projected player position when map identity, floor, or frame freshness does not match', () => {
  const { calibrateWorldTransform, buildObservation, projectPlayerPosition, rectangle } =
    require('../core/genshin-minimap-observation');
  const transform = calibrateWorldTransform({
    mapId: 'teyvat-main', region: 'Mondstadt', floor: 'Ground',
    anchors: [
      { minimap: { x: 0, y: 0 }, world: { x: 0, y: 0 } },
      { minimap: { x: 1, y: 0 }, world: { x: 100, y: 0 } },
      { minimap: { x: 0, y: 1 }, world: { x: 0, y: 100 } },
      { minimap: { x: 1, y: 1 }, world: { x: 100, y: 100 } }
    ]
  });
  const rect = rectangle({ x: 0, y: 0 }, { x: 1, y: 1 });
  const cases = [
    { mapId: 'teyvat-main', region: 'Liyue', floor: 'Ground', capturedAt: 9000, now: 9500 },
    { mapId: 'teyvat-main', region: 'Mondstadt', floor: 'Underground', capturedAt: 9000, now: 9500 },
    { mapId: 'teyvat-main', region: 'Mondstadt', floor: 'Ground', capturedAt: 7000, now: 9500 },
    { mapId: 'teyvat-main', region: 'Mondstadt', floor: 'Ground', capturedAt: 9600, now: 9500 }
  ];
  for (const item of cases) {
    const observation = buildObservation({
      rect, playerMarker: { x: 0.25, y: 0.75 }, frameCapturedAtMs: item.capturedAt,
      mapId: item.mapId, region: item.region, floor: item.floor, nowMs: item.now
    });
    const projected = projectPlayerPosition(observation, transform, { nowMs: item.now });
    assert.equal(projected.available, false);
    assert.equal(projected.verified, false);
    assert.equal(projected.canGuideMovement, false);
  }
});

test('rejects marker motion interpretation when background scale changes beyond neutral range',()=> {
  const {assessMarkerMotionRelativeToBackground}=require('../core/genshin-minimap-observation');
  const frames=[0,1,2].map(index=>({
    capturedAtMs:5000+index*100,imageWidth:100,imageHeight:100,
    candidates:[{center:{x:0.5,y:0.5}}]
  }));
  const translation=[0,1].map(index=>({
    available:true,dx:0,dy:0,fromCapturedAtMs:5000+index*100,toCapturedAtMs:5100+index*100
  }));
  const scales=[0,1].map(index=>({
    available:true,scale:1.04,fromCapturedAtMs:5000+index*100,toCapturedAtMs:5100+index*100
  }));
  const result=assessMarkerMotionRelativeToBackground(frames,translation,{backgroundScale:scales});
  assert.equal(result.available,false);
  assert.equal(result.ambiguous,true);
  assert.equal(result.canGuideMovement,false);
  assert.match(result.reason,/تغير مقياس الخلفية/);
});



test('rejects stale gaps in shape-only marker reference matching',()=>{
 const {assessMarkerReferenceSequence,assessUniqueMarkerReferenceMatch}=require('../core/genshin-minimap-observation');
 const shape={version:1,compactness:0.72,normalizedWidth:0.8,normalizedHeight:1};
 const frames=[100,200,1200].map(frameCapturedAtMs=>({frameCapturedAtMs,shapeDescriptor:{...shape}}));
 const referenceFrames=[1000,1100,2100].map(frameCapturedAtMs=>({frameCapturedAtMs,shapeDescriptor:{...shape}}));
 const rejected=assessMarkerReferenceSequence({frames,referenceFrames});
 assert.equal(rejected.available,false);
 const unique=assessUniqueMarkerReferenceMatch({candidateSequences:[{id:'candidate',frames}],referenceFrames});
 assert.equal(unique.matchCount,0);
 const exactFrames=[100,850,1600].map(frameCapturedAtMs=>({frameCapturedAtMs,shapeDescriptor:{...shape}}));
 const exactReference=[1000,1750,2500].map(frameCapturedAtMs=>({frameCapturedAtMs,shapeDescriptor:{...shape}}));
 assert.equal(assessMarkerReferenceSequence({frames:exactFrames,referenceFrames:exactReference}).shapeSimilar,true);
 assert.equal(assessMarkerReferenceSequence({frames:exactFrames,referenceFrames:exactReference,maxFrameGapMs:0}).available,false);
});

test('requires stable axis strength and meaningful polarity evidence for a shape-direction candidate',()=>{
  const {summarizeBrightMarkerOrientationAcrossFrames}=require('../core/genshin-minimap-observation');
  const weakAxis=[0,1,2].map((_,index)=>({capturedAtMs:1000+index*100,candidates:[{
    orientationAxisDegrees:35,orientationAxisConfidence:0.04,
    orientationPolarityHint:'positive_axis',orientationPolarityConfidence:0.8
  }]}));
  const weakAxisResult=summarizeBrightMarkerOrientationAcrossFrames(weakAxis);
  assert.equal(weakAxisResult.axisShapeReliable,false);
  assert.equal(weakAxisResult.shapeDirectionCandidateAvailable,false);
  assert.equal(weakAxisResult.facingDirectionAvailable,false);
  const weakPolarity=[0,1,2].map((_,index)=>({capturedAtMs:1000+index*100,candidates:[{
    orientationAxisDegrees:35,orientationAxisConfidence:0.8,
    orientationPolarityHint:'positive_axis',orientationPolarityConfidence:0.1
  }]}));
  const weakPolarityResult=summarizeBrightMarkerOrientationAcrossFrames(weakPolarity);
  assert.equal(weakPolarityResult.polarityEvidenceStrong,false);
  assert.equal(weakPolarityResult.shapeDirectionCandidateAvailable,false);
  assert.equal(weakPolarityResult.canGuideMovement,false);
});


test('compares stable marker shape axis with rotation-compensated relative motion without inferring facing',()=>{
  const {compareMarkerShapeAxisWithRelativeMotion}=require('../core/genshin-minimap-observation');
  const orientation={available:true,stable:true,shapeDirectionCandidateAvailable:true,
    axisMeanDegrees:0,dominantPolarity:'positive_axis'};
  const motion={available:true,stable:true,relativeMotionObserved:true,rotationCompensated:true,
    relativeDisplacementPixels:{x:5,y:0}};
  const aligned=compareMarkerShapeAxisWithRelativeMotion(orientation,motion);
  assert.equal(aligned.available,true);
  assert.equal(aligned.relation,'aligned');
  assert.equal(aligned.angleDifferenceDegrees,0);
  assert.equal(aligned.facingDirectionAvailable,false);
  assert.equal(aligned.canGuideMovement,false);
  const opposed=compareMarkerShapeAxisWithRelativeMotion({...orientation,dominantPolarity:'negative_axis'},motion);
  assert.equal(opposed.relation,'opposed');
  const noRotation=compareMarkerShapeAxisWithRelativeMotion(orientation,{...motion,rotationCompensated:false});
  assert.equal(noRotation.available,false);
  assert.equal(noRotation.ambiguous,true);
});

test('rejects relative marker motion when any background rotation estimate is missing or unsynchronized',()=>{
  const {assessMarkerMotionRelativeToBackground}=require('../core/genshin-minimap-observation');
  const frames=[0,1,2].map((n)=>({capturedAtMs:1000+n*100,imageWidth:100,imageHeight:100,
    candidates:[{center:{x:0.5+n*0.02,y:0.5}}]}));
  const backgroundMotion=[0,1].map((n)=>({available:true,dx:0,dy:0,
    fromCapturedAtMs:frames[n].capturedAtMs,toCapturedAtMs:frames[n+1].capturedAtMs}));
  const validRotation=[0,1].map((n)=>({available:true,rotationDegrees:0,dx:0,dy:0,
    fromCapturedAtMs:frames[n].capturedAtMs,toCapturedAtMs:frames[n+1].capturedAtMs}));
  const missing=[validRotation[0],{...validRotation[1],available:false}];
  const mismatched=[validRotation[0],{...validRotation[1],toCapturedAtMs:9999}];
  assert.equal(assessMarkerMotionRelativeToBackground(frames,backgroundMotion,
    {backgroundRotation:missing}).available,false);
  assert.equal(assessMarkerMotionRelativeToBackground(frames,backgroundMotion,
    {backgroundRotation:mismatched}).available,false);
  const accepted=assessMarkerMotionRelativeToBackground(frames,backgroundMotion,
    {backgroundRotation:validRotation});
  assert.equal(accepted.available,true);
  assert.equal(accepted.rotationCompensated,true);
});


test('compares marker axis changes with timestamp-matched background rotation conservatively',()=>{
  const {compareMarkerAxisChangesWithBackgroundRotation}=require('../core/genshin-minimap-observation');
  const frames=[0,1,2].map((n)=>({capturedAtMs:1000+n*100,
    candidates:[{orientationAxisDegrees:n*5}]}));
  const rotations=[0,1].map((n)=>({available:true,rotationDegrees:5,
    fromCapturedAtMs:frames[n].capturedAtMs,toCapturedAtMs:frames[n+1].capturedAtMs}));
  const follows=compareMarkerAxisChangesWithBackgroundRotation(frames,rotations);
  assert.equal(follows.available,true);
  assert.equal(follows.relation,'co_rotates_with_background');
  assert.equal(follows.shapeAxisFacingAvailable,false);
  assert.equal(follows.canGuideMovement,false);
  const stableAxis=compareMarkerAxisChangesWithBackgroundRotation(
    frames.map(frame=>({...frame,candidates:[{orientationAxisDegrees:0}]})),
    rotations);
  assert.equal(stableAxis.relation,'screen_axis_stable_during_background_rotation');
  const mismatch=compareMarkerAxisChangesWithBackgroundRotation(frames,
    [{...rotations[0]},{...rotations[1],toCapturedAtMs:9999}]);
  assert.equal(mismatch.available,false);
  const spreadFrames=[1000,1400,1800].map(capturedAtMs=>({capturedAtMs,
    candidates:[{orientationAxisDegrees:0}]}));
  const spreadRotations=[0,1].map(n=>({available:true,rotationDegrees:0,
    fromCapturedAtMs:spreadFrames[n].capturedAtMs,toCapturedAtMs:spreadFrames[n+1].capturedAtMs}));
  const overlong=compareMarkerAxisChangesWithBackgroundRotation(spreadFrames,spreadRotations);
  assert.equal(overlong.available,false);
  assert.equal(overlong.canGuideMovement,false);
});


test('rejects unavailable ambiguous and truncated frames in marker axis comparison',()=>{
  const {compareMarkerAxisChangesWithBackgroundRotation}=require('../core/genshin-minimap-observation');
  const base=[0,1,2].map(n=>({capturedAtMs:1000+n*100,candidates:[{orientationAxisDegrees:n*5}]}));
  const rotations=[0,1].map(n=>({available:true,rotationDegrees:5,
    fromCapturedAtMs:base[n].capturedAtMs,toCapturedAtMs:base[n+1].capturedAtMs}));
  for(const flags of [{available:false},{scanComplete:false},{ambiguous:true},{truncated:true},{diagnostics:{truncated:true}}]){
    const frames=base.map((frame,index)=>index===1?{...frame,...flags}:frame);
    const result=compareMarkerAxisChangesWithBackgroundRotation(frames,rotations);
    assert.equal(result.available,false);
    assert.equal(result.ambiguous,true);
    assert.equal(result.shapeAxisFacingAvailable,false);
    assert.equal(result.canGuideMovement,false);
  }
});

test('rejects chromatic candidate tracking when candidate counts change or frame timing is discontinuous',()=>{
 const {trackChromaticCandidatesAcrossFrames}=require('../core/genshin-minimap-observation');
 const make=x=>({center:{x,y:0.5},meanColor:{r:210,g:80,b:50},aspectRatio:1,pixelArea:10});
 const changedCounts=[
  {capturedAtMs:100,candidates:[make(0.2),make(0.7)]},
  {capturedAtMs:200,candidates:[make(0.21)]},
  {capturedAtMs:300,candidates:[make(0.22),make(0.71)]}
 ];
 const countResult=trackChromaticCandidatesAcrossFrames(changedCounts);
 assert.equal(countResult.available,false);
 assert.match(countResult.reason,/عدد المرشحات/);
 const gap=[
  {capturedAtMs:100,candidates:[make(0.2)]},
  {capturedAtMs:200,candidates:[make(0.21)]},
  {capturedAtMs:1200,candidates:[make(0.22)]}
 ];
 const timeResult=trackChromaticCandidatesAcrossFrames(gap);
 assert.equal(timeResult.available,false);
 assert.match(timeResult.reason,/زمنياً/);
});


test('rejects close marker matches without a sufficient best-match score margin',()=>{
 const {trackChromaticCandidatesAcrossFrames}=require('../core/genshin-minimap-observation');
 const make=(x,r)=>({center:{x,y:0.5},meanColor:{r,g:80,b:50},aspectRatio:1,pixelArea:10});
 const frames=[
  {candidates:[make(0.30,200)]},
  {candidates:[make(0.31,200),make(0.315,202)]},
  {candidates:[make(0.32,200)]}
 ];
 const result=trackChromaticCandidatesAcrossFrames(frames,{minMatchScoreMargin:0.15});
 assert.equal(result.available,false);
 assert.match(result.reason,/هامش كافٍ/);
 assert.equal(result.canGuideMovement,false);
});


test('uses a unique global assignment when local nearest matches conflict',()=>{
 const {trackChromaticCandidatesAcrossFrames}=require('../core/genshin-minimap-observation');
 const make=(x,r)=>({center:{x,y:0.5},meanColor:{r,g:80,b:50},aspectRatio:1,pixelArea:10});
 const frames=[
  {candidates:[make(0.20,200),make(0.24,100)]},
  {candidates:[make(0.215,100),make(0.225,200)]},
  {candidates:[make(0.23,200),make(0.21,100)]}
 ];
 const result=trackChromaticCandidatesAcrossFrames(frames,{maxDrift:0.08,minMatchScoreMargin:0.01});
 assert.equal(result.available,true);
 assert.equal(result.allCandidatesTracked,true);
 assert.equal(result.candidatesTrackedPerFrame,2);
 assert.equal(result.playerIdentityVerified,false);
 assert.equal(result.canGuideMovement,false);
});
test('rejects crossing marker paths when multiple global assignments are near tied',()=>{
 const {trackChromaticCandidatesAcrossFrames}=require('../core/genshin-minimap-observation');
 const make=x=>({center:{x,y:0.5},meanColor:{r:200,g:80,b:50},aspectRatio:1,pixelArea:10});
 const frames=[
  {candidates:[make(0.40),make(0.60)]},
  {candidates:[make(0.49),make(0.51)]},
  {candidates:[make(0.40),make(0.60)]}
 ];
 const result=trackChromaticCandidatesAcrossFrames(frames,{maxDrift:0.2,minMatchScoreMargin:0.15});
 assert.equal(result.available,false);
 assert.match(result.reason,/توزيعات كاملة متقاربة/);
});


test('uses recent trajectory to disambiguate marker paths through a crossing',()=>{
 const {trackChromaticCandidatesAcrossFrames}=require('../core/genshin-minimap-observation');
 const make=x=>({center:{x,y:0.5},meanColor:{r:200,g:80,b:50},aspectRatio:1,pixelArea:10});
 const frames=[
  {candidates:[make(0.20),make(0.80)]},
  {candidates:[make(0.40),make(0.60)]},
  {candidates:[make(0.60),make(0.40)]}
 ];
 const result=trackChromaticCandidatesAcrossFrames(frames,{maxDrift:0.25,minMatchScoreMargin:0.01});
 assert.equal(result.available,false);
 assert.match(result.reason,/أكثر من مسار/);
 assert.ok(result.minimumAssignmentMargin>0.01);
 assert.equal(result.playerIdentityVerified,false);
 assert.equal(result.canGuideMovement,false);
});
test('includes assignment ambiguity details in rejected marker tracking results',()=>{
 const {trackChromaticCandidatesAcrossFrames}=require('../core/genshin-minimap-observation');
 const make=x=>({center:{x,y:0.5},meanColor:{r:200,g:80,b:50},aspectRatio:1,pixelArea:10});
 const frames=[
  {candidates:[make(0.40),make(0.60)]},
  {candidates:[make(0.49),make(0.51)]},
  {candidates:[make(0.40),make(0.60)]}
 ];
 const result=trackChromaticCandidatesAcrossFrames(frames,{maxDrift:0.2,minMatchScoreMargin:0.15});
 assert.equal(result.available,false);
 assert.match(result.reason,/توزيعات كاملة متقاربة/);
 assert.ok(Number.isFinite(result.assignmentScoreMargin));
 assert.equal(result.requiredMatchScoreMargin,0.15);
});


test('rejects a returning marker when it is similarly compatible with an existing track',()=>{
 const {analyzeChromaticCandidateSetAcrossFrames}=require('../core/genshin-minimap-observation');
 const candidate=(x,color={r:210,g:80,b:50})=>({center:{x,y:0.5},meanColor:color,aspectRatio:1,pixelArea:10});
 const frames=[
  {capturedAtMs:100,candidates:[candidate(0.40)]},
  {capturedAtMs:200,candidates:[candidate(0.80)]},
  {capturedAtMs:300,candidates:[candidate(0.405)]}
 ];
 const result=analyzeChromaticCandidateSetAcrossFrames(frames,{maxDrift:0.5,maxGapFrames:1});
 assert.equal(result.available,false);
 assert.match(result.reason,/أكثر من مسار محتمل/);
 assert.equal(result.playerIdentityVerified,false);
 assert.equal(result.canGuideMovement,false);
});
test('does not recover a marker after a gap when recovery appearance features changed',()=>{
 const {analyzeChromaticCandidateSetAcrossFrames}=require('../core/genshin-minimap-observation');
 const candidate=(x,r)=>({center:{x,y:0.5},meanColor:{r,g:80,b:50},aspectRatio:1,pixelArea:10});
 const frames=[
  {capturedAtMs:100,candidates:[candidate(0.40,210)]},
  {capturedAtMs:200,candidates:[]},
  {capturedAtMs:300,candidates:[candidate(0.405,150)]}
 ];
 const result=analyzeChromaticCandidateSetAcrossFrames(frames,{maxDrift:0.1,maxGapFrames:1});
 assert.equal(result.available,true);
 assert.equal(result.counts.persistent,0);
 assert.equal(result.counts.recovered,0);
 assert.equal(result.counts.transient,2);
 assert.equal(result.canGuideMovement,false);
});


test('keeps marker color continuity under uniform brightness changes',()=>{
 const {trackChromaticCandidatesAcrossFrames,analyzeChromaticCandidateSetAcrossFrames}=
   require('../core/genshin-minimap-observation');
 const candidate=(x,meanColor)=>({center:{x,y:0.5},meanColor,aspectRatio:1,pixelArea:10});
 const frames=[
  {capturedAtMs:100,candidates:[candidate(0.40,{r:210,g:80,b:50})]},
  {capturedAtMs:200,candidates:[candidate(0.405,{r:168,g:64,b:40})]},
  {capturedAtMs:300,candidates:[candidate(0.41,{r:126,g:48,b:30})]}
 ];
 const tracked=trackChromaticCandidatesAcrossFrames(frames);
 assert.equal(tracked.available,true);
 assert.equal(tracked.playerIdentityVerified,false);
 assert.equal(tracked.canGuideMovement,false);
 const recovered=analyzeChromaticCandidateSetAcrossFrames(frames);
 assert.equal(recovered.available,true);
 assert.equal(recovered.counts.persistent,1);
 assert.equal(recovered.canGuideMovement,false);
});

test('still rejects marker color identity changes despite brightness normalization',()=>{
 const {trackChromaticCandidatesAcrossFrames}=require('../core/genshin-minimap-observation');
 const candidate=(x,meanColor)=>({center:{x,y:0.5},meanColor,aspectRatio:1,pixelArea:10});
 const frames=[
  {candidates:[candidate(0.40,{r:210,g:80,b:50})]},
  {candidates:[candidate(0.405,{r:50,g:200,b:80})]},
  {candidates:[candidate(0.41,{r:50,g:200,b:80})]}
 ];
 const result=trackChromaticCandidatesAcrossFrames(frames);
 assert.equal(result.available,false);
 assert.equal(result.playerIdentityVerified,false);
 assert.equal(result.canGuideMovement,false);
});


test('reports normalized shape and size drift while keeping conservative marker identity gates',()=>{
 const {trackChromaticCandidatesAcrossFrames,analyzeChromaticCandidateSetAcrossFrames}=
   require('../core/genshin-minimap-observation');
 const candidate=(x,aspectRatio,pixelArea)=>({center:{x,y:0.5},
   meanColor:{r:210,g:80,b:50},aspectRatio,pixelArea});
 const frames=[
  {capturedAtMs:100,candidates:[candidate(0.40,1.0,100)]},
  {capturedAtMs:200,candidates:[candidate(0.405,1.1,115)]},
  {capturedAtMs:300,candidates:[candidate(0.41,1.05,110)]}
 ];
 const tracked=trackChromaticCandidatesAcrossFrames(frames);
 assert.equal(tracked.available,true);
 assert.equal(tracked.shapeConsistent,true);
 assert.ok(Number.isFinite(tracked.shapeDriftScore));
 assert.ok(Number.isFinite(tracked.normalizedAreaDrift));
 assert.equal(tracked.playerIdentityVerified,false);
 assert.equal(tracked.canGuideMovement,false);
 const setResult=analyzeChromaticCandidateSetAcrossFrames(frames);
 assert.equal(setResult.available,true);
 assert.equal(setResult.tracks[0].shapeConsistent,true);
 assert.ok(Number.isFinite(setResult.tracks[0].shapeDriftScore));
 assert.equal(setResult.canGuideMovement,false);
});

test('marks shape and size drift beyond configured bounds as inconsistent',()=>{
 const {trackChromaticCandidatesAcrossFrames}=require('../core/genshin-minimap-observation');
 const candidate=(x,aspectRatio,pixelArea)=>({center:{x,y:0.5},
   meanColor:{r:210,g:80,b:50},aspectRatio,pixelArea});
 const frames=[
  {candidates:[candidate(0.40,1.0,100)]},
  {candidates:[candidate(0.405,1.2,150)]},
  {candidates:[candidate(0.41,1.0,100)]}
 ];
 const result=trackChromaticCandidatesAcrossFrames(frames,{maxAspectDelta:0.1,maxAreaRatioDelta:0.2});
 assert.equal(result.available,false);
 assert.match(result.reason,/حدود/);
 assert.equal(result.canGuideMovement,false);
});


test('exposes a single-frame visual occlusion as explicit recovery metadata',()=>{
 const {analyzeChromaticCandidateSetAcrossFrames}=require('../core/genshin-minimap-observation');
 const candidate=(x,meanColor={r:210,g:80,b:50},aspectRatio=1,pixelArea=100)=>
  ({center:{x,y:0.5},meanColor,aspectRatio,pixelArea});
 const frames=[
  {capturedAtMs:100,candidates:[candidate(0.40)]},
  {capturedAtMs:200,candidates:[]},
  {capturedAtMs:300,candidates:[candidate(0.405,{r:168,g:64,b:40},1.02,105)]}
 ];
 const result=analyzeChromaticCandidateSetAcrossFrames(frames);
 assert.equal(result.available,true);
 assert.equal(result.counts.recovered,1);
 assert.equal(result.tracks[0].status,'recovered');
 assert.equal(result.tracks[0].missingFrameCount,1);
 assert.equal(result.tracks[0].recoveredAfterGap,true);
 assert.equal(result.tracks[0].playerIdentityVerified,false);
 assert.equal(result.canGuideMovement,false);
});

test('does not mark a marker as recovered when it disappears at the end of the sequence',()=>{
 const {analyzeChromaticCandidateSetAcrossFrames}=require('../core/genshin-minimap-observation');
 const candidate=x=>({center:{x,y:0.5},meanColor:{r:210,g:80,b:50},aspectRatio:1,pixelArea:100});
 const frames=[
  {capturedAtMs:100,candidates:[candidate(0.40)]},
  {capturedAtMs:200,candidates:[candidate(0.405)]},
  {capturedAtMs:300,candidates:[]}
 ];
 const result=analyzeChromaticCandidateSetAcrossFrames(frames);
 assert.equal(result.available,true);
 assert.equal(result.counts.recovered,0);
 assert.equal(result.tracks[0].recoveredAfterGap,false);
 assert.equal(result.tracks[0].status,'intermittent');
 assert.equal(result.canGuideMovement,false);
});


test('rejects duplicate minimap or world anchor coordinates before fitting',()=>{
  const {calibrateWorldTransform}=require('../core/genshin-minimap-observation');
  const base=[
    {minimap:{x:0,y:0},world:{x:0,y:0},provenance:{kind:'user_confirmed_reference',referenceId:'test-anchor-50',confirmedByUser:true,confirmedAtMs:9000}},
    {minimap:{x:1,y:0},world:{x:100,y:0},provenance:{kind:'user_confirmed_reference',referenceId:'test-anchor-51',confirmedByUser:true,confirmedAtMs:9000}},
    {minimap:{x:0,y:1},world:{x:0,y:100},provenance:{kind:'user_confirmed_reference',referenceId:'test-anchor-52',confirmedByUser:true,confirmedAtMs:9000}},
    {minimap:{x:1,y:1},world:{x:100,y:100},provenance:{kind:'user_confirmed_reference',referenceId:'test-anchor-53',confirmedByUser:true,confirmedAtMs:9000}}
  ];
  assert.throws(()=>calibrateWorldTransform({mapId:'m',region:'A',anchors:[
    base[0],base[1],base[2],{...base[3],minimap:{x:0,y:0}}
  ]}),/الخريطة المصغّرة مكررة/);
  assert.throws(()=>calibrateWorldTransform({mapId:'m',region:'A',anchors:[
    base[0],base[1],base[2],{...base[3],world:{x:0,y:0},provenance:{kind:'user_confirmed_reference',referenceId:'test-anchor-54',confirmedByUser:true,confirmedAtMs:9000}}
  ]}),/إحداثيات عالم مكررة/);
});

test('rejects collinear world reference coordinates even when minimap anchors cover an area',()=>{
  const {calibrateWorldTransform}=require('../core/genshin-minimap-observation');
  assert.throws(()=>calibrateWorldTransform({mapId:'m',region:'A',anchors:[
    {minimap:{x:0,y:0},world:{x:0,y:0},provenance:{kind:'user_confirmed_reference',referenceId:'test-anchor-55',confirmedByUser:true,confirmedAtMs:9000}},
    {minimap:{x:1,y:0},world:{x:10,y:10},provenance:{kind:'user_confirmed_reference',referenceId:'test-anchor-56',confirmedByUser:true,confirmedAtMs:9000}},
    {minimap:{x:0,y:1},world:{x:20,y:20},provenance:{kind:'user_confirmed_reference',referenceId:'test-anchor-57',confirmedByUser:true,confirmedAtMs:9000}},
    {minimap:{x:1,y:1},world:{x:30,y:30},provenance:{kind:'user_confirmed_reference',referenceId:'test-anchor-58',confirmedByUser:true,confirmedAtMs:9000}}
  ]}),/إحداثيات العالم متقاربة أو شبه خطية/);
});


test('requires a user-confirmed source reference for every world calibration anchor',()=>{
  const {calibrateWorldTransform,projectPlayerPosition}=require('../core/genshin-minimap-observation');
  const anchors=[
    {minimap:{x:0,y:0},world:{x:0,y:0},provenance:{kind:'user_confirmed_reference',referenceId:'map-ref-a',source:'imported_genshin_map_catalog',catalogMarkerId:'map-ref-a',sourceVerified:true,confirmedByUser:true,confirmedAtMs:9000}},
    {minimap:{x:1,y:0},world:{x:100,y:0},provenance:{kind:'user_confirmed_reference',referenceId:'map-ref-b',source:'imported_genshin_map_catalog',catalogMarkerId:'map-ref-b',sourceVerified:true,confirmedByUser:true,confirmedAtMs:9000}},
    {minimap:{x:0,y:1},world:{x:0,y:100},provenance:{kind:'user_confirmed_reference',referenceId:'map-ref-c',source:'imported_genshin_map_catalog',catalogMarkerId:'map-ref-c',sourceVerified:true,confirmedByUser:true,confirmedAtMs:9000}},
    {minimap:{x:1,y:1},world:{x:100,y:100},provenance:{kind:'user_confirmed_reference',referenceId:'map-ref-d',source:'imported_genshin_map_catalog',catalogMarkerId:'map-ref-d',sourceVerified:true,confirmedByUser:true,confirmedAtMs:9000}}
  ];
  const complete=calibrateWorldTransform({mapId:'m',region:'A',floor:'Ground',anchors});
  assert.equal(complete.provenanceComplete,true);
  assert.equal(complete.provenanceStatus,'user_attested_all_anchors');
  assert.equal(complete.provenanceReferences.length,4);
  const rect=rectangle({x:0,y:0},{x:1,y:1});
  const observation=buildObservation({rect,playerMarker:{x:0.5,y:0.5},frameCapturedAtMs:9000,
    mapId:'m',region:'A',floor:'Ground',nowMs:9500});
  assert.equal(projectPlayerPosition(observation,complete,{nowMs:9500}).available,true);
  const missing=calibrateWorldTransform({mapId:'m',region:'A',floor:'Ground',
    anchors:anchors.map((anchor,index)=>index===2?({...anchor,provenance:undefined}):anchor)});
  assert.equal(missing.provenanceComplete,false);
  assert.equal(missing.provenanceStatus,'unverified_missing_anchor_sources');
  const rejected=projectPlayerPosition(observation,missing,{nowMs:9500});
  assert.equal(rejected.available,false);
  assert.equal(rejected.canGuideMovement,false);
  assert.match(rejected.reason,/مصدر نقطة معايرة/);
});

test('rejects malformed or unconfirmed anchor provenance as incomplete',()=>{
  const {calibrateWorldTransform}=require('../core/genshin-minimap-observation');
  const anchors=[
    {minimap:{x:0,y:0},world:{x:0,y:0},provenance:{kind:'user_confirmed_reference',referenceId:'a',confirmedByUser:true,confirmedAtMs:9000}},
    {minimap:{x:1,y:0},world:{x:100,y:0},provenance:{kind:'user_confirmed_reference',referenceId:'b',confirmedByUser:true,confirmedAtMs:9000}},
    {minimap:{x:0,y:1},world:{x:0,y:100},provenance:{kind:'user_confirmed_reference',referenceId:'c',confirmedByUser:false,confirmedAtMs:9000}},
    {minimap:{x:1,y:1},world:{x:100,y:100},provenance:{kind:'user_confirmed_reference',referenceId:'d',confirmedByUser:true,confirmedAtMs:9000}}
  ];
  const result=calibrateWorldTransform({mapId:'m',region:'A',floor:'Ground',anchors});
  assert.equal(result.provenanceComplete,false);
  assert.equal(result.provenanceReferences[2].available,false);
});


test('preserves imported catalog marker provenance on calibration anchors',()=>{
  const {calibrateWorldTransform}=require('../core/genshin-minimap-observation');
  const anchors=[
    {minimap:{x:0,y:0},world:{x:0,y:0},provenance:{kind:'user_confirmed_reference',referenceId:'a',catalogMarkerId:'a',source:'imported_genshin_map_catalog',sourceVerified:true,confirmedByUser:true,confirmedAtMs:9000}},
    {minimap:{x:1,y:0},world:{x:100,y:0},provenance:{kind:'user_confirmed_reference',referenceId:'b',catalogMarkerId:'b',source:'imported_genshin_map_catalog',sourceVerified:true,confirmedByUser:true,confirmedAtMs:9000}},
    {minimap:{x:0,y:1},world:{x:0,y:100},provenance:{kind:'user_confirmed_reference',referenceId:'c',catalogMarkerId:'c',source:'imported_genshin_map_catalog',sourceVerified:true,confirmedByUser:true,confirmedAtMs:9000}},
    {minimap:{x:1,y:1},world:{x:100,y:100},provenance:{kind:'user_confirmed_reference',referenceId:'d',catalogMarkerId:'d',source:'imported_genshin_map_catalog',sourceVerified:true,confirmedByUser:true,confirmedAtMs:9000}}
  ];
  const result=calibrateWorldTransform({mapId:'4',region:'Mondstadt',floor:'Surface',anchors});
  assert.equal(result.provenanceComplete,true);
  assert.equal(result.provenanceReferences.every(item=>
    item.source==='imported_genshin_map_catalog'&&item.sourceVerified===true&&
    item.catalogMarkerId===item.referenceId),true);
  assert.equal(result.validationResiduals.length,4);
  assert.equal(result.validationResiduals.every(item=>
    item.withinTolerance===true&&item.referenceId===item.catalogMarkerId),true);
});


test('does not mark user-supplied references as catalog-verified calibration provenance',()=>{
  const {calibrateWorldTransform,projectPlayerPosition}=require('../core/genshin-minimap-observation');
  const anchors=[
    {minimap:{x:0,y:0},world:{x:0,y:0},provenance:{kind:'user_confirmed_reference',referenceId:'a',confirmedByUser:true,confirmedAtMs:9000}},
    {minimap:{x:1,y:0},world:{x:100,y:0},provenance:{kind:'user_confirmed_reference',referenceId:'b',confirmedByUser:true,confirmedAtMs:9000}},
    {minimap:{x:0,y:1},world:{x:0,y:100},provenance:{kind:'user_confirmed_reference',referenceId:'c',confirmedByUser:true,confirmedAtMs:9000}},
    {minimap:{x:1,y:1},world:{x:100,y:100},provenance:{kind:'user_confirmed_reference',referenceId:'d',confirmedByUser:true,confirmedAtMs:9000}}
  ];
  const transform=calibrateWorldTransform({mapId:'m',region:'A',floor:'Ground',anchors});
  assert.equal(transform.provenanceComplete,false);
  assert.equal(transform.provenanceStatus,'unverified_missing_anchor_sources');
  assert.equal(transform.provenanceReferences.every(item=>item.available===false),true);
  const observation=buildObservation({rect:rectangle({x:0,y:0},{x:1,y:1}),
    playerMarker:{x:0.5,y:0.5},frameCapturedAtMs:9000,mapId:'m',region:'A',floor:'Ground',nowMs:9500});
  const projected=projectPlayerPosition(observation,transform,{nowMs:9500});
  assert.equal(projected.available,false);
  assert.equal(projected.canGuideMovement,false);
});


test('rejects repeated catalog marker ids across otherwise valid calibration anchors',()=>{
  const {calibrateWorldTransform}=require('../core/genshin-minimap-observation');
  const anchors=[
    {minimap:{x:0,y:0},world:{x:0,y:0},provenance:{kind:'user_confirmed_reference',referenceId:'a',catalogMarkerId:'a',source:'imported_genshin_map_catalog',sourceVerified:true,confirmedByUser:true,confirmedAtMs:9000}},
    {minimap:{x:1,y:0},world:{x:100,y:0},provenance:{kind:'user_confirmed_reference',referenceId:'b',catalogMarkerId:'b',source:'imported_genshin_map_catalog',sourceVerified:true,confirmedByUser:true,confirmedAtMs:9000}},
    {minimap:{x:0,y:1},world:{x:0,y:100},provenance:{kind:'user_confirmed_reference',referenceId:'a',catalogMarkerId:'a',source:'imported_genshin_map_catalog',sourceVerified:true,confirmedByUser:true,confirmedAtMs:9000}},
    {minimap:{x:1,y:1},world:{x:100,y:100},provenance:{kind:'user_confirmed_reference',referenceId:'d',catalogMarkerId:'d',source:'imported_genshin_map_catalog',sourceVerified:true,confirmedByUser:true,confirmedAtMs:9000}}
  ];
  assert.throws(()=>calibrateWorldTransform({mapId:'4',region:'Mondstadt',floor:'Surface',anchors}),
    /تكرر معرّف مرجع/);
});


test('assesses calibration anchor stability across consecutive minimap snapshots',()=>{
  const {assessCalibrationSnapshotStability}=require('../core/genshin-minimap-observation');
  const make=(capturedAtMs,shift=0)=>({capturedAtMs,anchors:[
    {referenceId:'a',minimap:{x:0.1+shift,y:0.1}},
    {referenceId:'b',minimap:{x:0.9+shift,y:0.1}},
    {referenceId:'c',minimap:{x:0.1+shift,y:0.9}},
    {referenceId:'d',minimap:{x:0.9+shift,y:0.9}}
  ]});
  const stable=assessCalibrationSnapshotStability([
    make(100),make(300,0.001),make(500,0.002)
  ]);
  assert.equal(stable.available,true);
  assert.equal(stable.stable,true);
  assert.equal(stable.framesObserved,3);
  assert.equal(stable.canGuideMovement,false);
  const unstable=assessCalibrationSnapshotStability([
    make(100),make(300,0.02),make(500,0.04)
  ]);
  assert.equal(unstable.available,true);
  assert.equal(unstable.stable,false);
  assert.equal(unstable.status,'unstable');
  assert.equal(unstable.canGuideMovement,false);
});

test('rejects calibration snapshot sequences with mismatched references or timing gaps',()=>{
  const {assessCalibrationSnapshotStability}=require('../core/genshin-minimap-observation');
  const make=(capturedAtMs,ids=['a','b','c','d'])=>({capturedAtMs,anchors:ids.map((referenceId,index)=>({
    referenceId,minimap:{x:index%2?0.9:0.1,y:index>1?0.9:0.1}
  }))});
  const mismatch=assessCalibrationSnapshotStability([
    make(100),make(300,['a','b','c','x']),make(500)
  ]);
  assert.equal(mismatch.available,false);
  assert.equal(mismatch.canGuideMovement,false);
  const gap=assessCalibrationSnapshotStability([make(100),make(300),make(3000)]);
  assert.equal(gap.available,false);
});


test('projects a stable minimap marker axis into a world-heading candidate without verifying facing',()=>{
  const {calibrateWorldTransform,assessWorldHeadingCandidate}=require('../core/genshin-minimap-observation');
  const anchors=[
    {minimap:{x:0,y:0},world:{x:0,y:0},provenance:{kind:'user_confirmed_reference',referenceId:'a',catalogMarkerId:'a',source:'imported_genshin_map_catalog',sourceVerified:true,confirmedByUser:true,confirmedAtMs:9000}},
    {minimap:{x:1,y:0},world:{x:100,y:0},provenance:{kind:'user_confirmed_reference',referenceId:'b',catalogMarkerId:'b',source:'imported_genshin_map_catalog',sourceVerified:true,confirmedByUser:true,confirmedAtMs:9000}},
    {minimap:{x:0,y:1},world:{x:0,y:100},provenance:{kind:'user_confirmed_reference',referenceId:'c',catalogMarkerId:'c',source:'imported_genshin_map_catalog',sourceVerified:true,confirmedByUser:true,confirmedAtMs:9000}},
    {minimap:{x:1,y:1},world:{x:100,y:100},provenance:{kind:'user_confirmed_reference',referenceId:'d',catalogMarkerId:'d',source:'imported_genshin_map_catalog',sourceVerified:true,confirmedByUser:true,confirmedAtMs:9000}}
  ];
  const transform=calibrateWorldTransform({mapId:'2',region:'Mondstadt',floor:'Ground',anchors});
  const result=assessWorldHeadingCandidate({
    transform,mapIdentity:{mapId:2,region:'Mondstadt',floor:'Ground'},frameCapturedAtMs:12000,
    orientationSequence:{available:true,stable:true,shapeDirectionCandidateAvailable:true,
      axisMeanDegrees:0,axisConfidenceMean:0.8,axisConfidenceSpread:0.1,axisShapeReliable:true,axisConfidenceConsistent:true,axisStable:true,
      polarityStable:true,polarityEvidenceStrong:true,meanPolarityConfidence:0.8,
      dominantPolarity:'positive_axis',frameCapturedAtMs:12000}
  });
  assert.equal(result.available,true);
  assert.equal(result.verified,false);
  assert.equal(result.worldHeadingCandidateAvailable,true);
  assert.ok(Math.abs(result.worldHeadingCandidateDegrees)<0.01);
  assert.equal(result.facingDirectionAvailable,false);
  assert.equal(result.playerIdentityVerified,false);
  assert.equal(result.cameraRotationVerified,false);
  assert.equal(result.canGuideMovement,false);
});

test('rejects world-heading candidates without reliable axis confidence evidence',()=>{
 const {calibrateWorldTransform,assessWorldHeadingCandidate}=require('../core/genshin-minimap-observation');
 const anchors=[
  {minimap:{x:0,y:0},world:{x:0,y:0},provenance:{kind:'user_confirmed_reference',referenceId:'a',catalogMarkerId:'a',source:'imported_genshin_map_catalog',sourceVerified:true,confirmedByUser:true,confirmedAtMs:9000}},
  {minimap:{x:1,y:0},world:{x:100,y:0},provenance:{kind:'user_confirmed_reference',referenceId:'b',catalogMarkerId:'b',source:'imported_genshin_map_catalog',sourceVerified:true,confirmedByUser:true,confirmedAtMs:9000}},
  {minimap:{x:0,y:1},world:{x:0,y:100},provenance:{kind:'user_confirmed_reference',referenceId:'c',catalogMarkerId:'c',source:'imported_genshin_map_catalog',sourceVerified:true,confirmedByUser:true,confirmedAtMs:9000}},
  {minimap:{x:1,y:1},world:{x:100,y:100},provenance:{kind:'user_confirmed_reference',referenceId:'d',catalogMarkerId:'d',source:'imported_genshin_map_catalog',sourceVerified:true,confirmedByUser:true,confirmedAtMs:9000}}
 ];
 const transform=calibrateWorldTransform({mapId:'2',region:'Mondstadt',floor:'Ground',anchors});
 const base={transform,mapIdentity:{mapId:2,region:'Mondstadt',floor:'Ground'},frameCapturedAtMs:12000,
  orientationSequence:{available:true,stable:true,shapeDirectionCandidateAvailable:true,
   axisMeanDegrees:0,axisConfidenceMean:0.8,axisConfidenceSpread:0.1,
   dominantPolarity:'positive_axis',frameCapturedAtMs:12000}};
 for(const patch of [
  {axisConfidenceMean:undefined},{axisConfidenceMean:0.119},{axisConfidenceMean:1.01},
  {axisConfidenceSpread:0.351},{axisConfidenceSpread:-0.01}
 ]){
  const sequence={...base.orientationSequence,...patch};
  assert.equal(assessWorldHeadingCandidate({...base,orientationSequence:sequence}).available,false);
 }
 const accepted=assessWorldHeadingCandidate(base);
 assert.equal(accepted.available,true);
 assert.equal(accepted.verified,false);
 assert.equal(accepted.canGuideMovement,false);
});

test('rejects heading projection when summary confidence flags or polarity evidence are missing',()=>{
 const {calibrateWorldTransform,assessWorldHeadingCandidate}=require('../core/genshin-minimap-observation');
 const anchors=[
  {minimap:{x:0,y:0},world:{x:0,y:0},provenance:{kind:'user_confirmed_reference',referenceId:'a',catalogMarkerId:'a',source:'imported_genshin_map_catalog',sourceVerified:true,confirmedByUser:true,confirmedAtMs:9000}},
  {minimap:{x:1,y:0},world:{x:100,y:0},provenance:{kind:'user_confirmed_reference',referenceId:'b',catalogMarkerId:'b',source:'imported_genshin_map_catalog',sourceVerified:true,confirmedByUser:true,confirmedAtMs:9000}},
  {minimap:{x:0,y:1},world:{x:0,y:100},provenance:{kind:'user_confirmed_reference',referenceId:'c',catalogMarkerId:'c',source:'imported_genshin_map_catalog',sourceVerified:true,confirmedByUser:true,confirmedAtMs:9000}},
  {minimap:{x:1,y:1},world:{x:100,y:100},provenance:{kind:'user_confirmed_reference',referenceId:'d',catalogMarkerId:'d',source:'imported_genshin_map_catalog',sourceVerified:true,confirmedByUser:true,confirmedAtMs:9000}}
 ];
 const transform=calibrateWorldTransform({mapId:'2',region:'Mondstadt',floor:'Ground',anchors});
 const base={transform,mapIdentity:{mapId:2,region:'Mondstadt',floor:'Ground'},frameCapturedAtMs:12000,
  orientationSequence:{available:true,stable:true,shapeDirectionCandidateAvailable:true,
   axisMeanDegrees:0,axisConfidenceMean:0.8,axisConfidenceSpread:0.1,
   axisShapeReliable:true,axisConfidenceConsistent:true,axisStable:true,polarityStable:true,
   polarityEvidenceStrong:true,meanPolarityConfidence:0.8,
   dominantPolarity:'positive_axis',frameCapturedAtMs:12000}};
 for(const patch of [
  {axisShapeReliable:false},{axisConfidenceConsistent:false},{axisStable:false},
  {polarityStable:false},{polarityEvidenceStrong:false},
  {meanPolarityConfidence:undefined},{meanPolarityConfidence:0.249}
 ]){
  assert.equal(assessWorldHeadingCandidate({...base,orientationSequence:{...base.orientationSequence,...patch}}).available,false);
 }
 assert.equal(assessWorldHeadingCandidate(base).available,true);
});

test('rejects world-heading projection when the marker axis frame or map identity differs',()=>{
  const {calibrateWorldTransform,assessWorldHeadingCandidate}=require('../core/genshin-minimap-observation');
  const anchors=[
    {minimap:{x:0,y:0},world:{x:0,y:0},provenance:{kind:'user_confirmed_reference',referenceId:'a',catalogMarkerId:'a',source:'imported_genshin_map_catalog',sourceVerified:true,confirmedByUser:true,confirmedAtMs:9000}},
    {minimap:{x:1,y:0},world:{x:100,y:0},provenance:{kind:'user_confirmed_reference',referenceId:'b',catalogMarkerId:'b',source:'imported_genshin_map_catalog',sourceVerified:true,confirmedByUser:true,confirmedAtMs:9000}},
    {minimap:{x:0,y:1},world:{x:0,y:100},provenance:{kind:'user_confirmed_reference',referenceId:'c',catalogMarkerId:'c',source:'imported_genshin_map_catalog',sourceVerified:true,confirmedByUser:true,confirmedAtMs:9000}},
    {minimap:{x:1,y:1},world:{x:100,y:100},provenance:{kind:'user_confirmed_reference',referenceId:'d',catalogMarkerId:'d',source:'imported_genshin_map_catalog',sourceVerified:true,confirmedByUser:true,confirmedAtMs:9000}}
  ];
  const transform=calibrateWorldTransform({mapId:'2',region:'Mondstadt',floor:'Ground',anchors});
  const base={transform,mapIdentity:{mapId:2,region:'Mondstadt',floor:'Ground'},frameCapturedAtMs:12000,
    orientationSequence:{available:true,stable:true,shapeDirectionCandidateAvailable:true,
      axisMeanDegrees:0,axisConfidenceMean:0.8,axisConfidenceSpread:0.1,axisShapeReliable:true,axisConfidenceConsistent:true,axisStable:true,
      polarityStable:true,polarityEvidenceStrong:true,meanPolarityConfidence:0.8,
      dominantPolarity:'positive_axis',frameCapturedAtMs:11999}};
  assert.equal(assessWorldHeadingCandidate(base).available,false);
  assert.equal(assessWorldHeadingCandidate({...base,
    mapIdentity:{mapId:2,region:'Liyue',floor:'Ground'},
    orientationSequence:{...base.orientationSequence,frameCapturedAtMs:12000}
  }).available,false);
  const unverified=calibrateWorldTransform({mapId:'2',region:'Mondstadt',floor:'Ground',anchors:anchors.map(a=>({
    minimap:a.minimap,world:a.world,provenance:{kind:'user_confirmed_reference',referenceId:a.provenance.referenceId,confirmedByUser:true,confirmedAtMs:9000}
  }))});
  assert.equal(assessWorldHeadingCandidate({...base,transform:unverified,
    orientationSequence:{...base.orientationSequence,frameCapturedAtMs:12000}
  }).available,false);
});


test('compares a user-confirmed manual movement reference with a world heading candidate without verifying facing',()=>{
  const result=assessUserGuidedHeadingReference({
    worldHeadingCandidate:{available:true,verified:false,worldDirectionVector:{x:1,y:0},
      mapId:'2',region:'Mondstadt',floor:'Ground',frameCapturedAtMs:12000,
      captureGenerationAvailable:true,captureGeneration:7},
    movementReference:{kind:'user_guided_manual_movement',confirmedByUser:true,
      movementIntent:'forward',coordinateSource:'user_entered_from_world_map',captureGeneration:7,
      startedAtMs:12000,endedAtMs:14000,
      startWorldPosition:{x:10,y:20},endWorldPosition:{x:15,y:20},
      mapId:'2',region:'Mondstadt',floor:'Ground'},
    mapIdentity:{mapId:2,region:'Mondstadt',floor:'Ground'}
  });
  assert.equal(result.available,true);
  assert.equal(result.status,'manual_movement_reference_diagnostic');
  assert.equal(result.alignment,'aligned');
  assert.equal(result.angleDifferenceDegrees,0);
  assert.equal(result.verified,false);
  assert.equal(result.facingDirectionAvailable,false);
  assert.equal(result.canGuideMovement,false);
  assert.equal(result.requiresIndependentFacingEvidence,true);
});

test('rejects unconfirmed, stale-order, mismatched-map, or zero-displacement manual heading references',()=>{
  const candidate={available:true,verified:false,worldDirectionVector:{x:1,y:0},
    mapId:'2',region:'Mondstadt',floor:'Ground',frameCapturedAtMs:12000,
    captureGenerationAvailable:true,captureGeneration:7};
  const reference={kind:'user_guided_manual_movement',confirmedByUser:true,coordinateSource:'user_entered_from_world_map',
    captureGeneration:7,startedAtMs:12000,endedAtMs:14000,
    startWorldPosition:{x:10,y:20},endWorldPosition:{x:15,y:20},
    mapId:'2',region:'Mondstadt',floor:'Ground'};
  const identity={mapId:2,region:'Mondstadt',floor:'Ground'};
  assert.equal(assessUserGuidedHeadingReference({
    worldHeadingCandidate:{...candidate,captureGeneration:8},movementReference:reference,mapIdentity:identity
  }).available,false);
  assert.equal(assessUserGuidedHeadingReference({
    worldHeadingCandidate:candidate,movementReference:{...reference,captureGeneration:8},mapIdentity:identity
  }).available,false);
  assert.equal(assessUserGuidedHeadingReference({
    worldHeadingCandidate:candidate,movementReference:{...reference,captureGeneration:undefined},mapIdentity:identity
  }).available,false);
  assert.equal(assessUserGuidedHeadingReference({
    worldHeadingCandidate:candidate,movementReference:{...reference,confirmedByUser:false},mapIdentity:identity
  }).available,false);
  assert.equal(assessUserGuidedHeadingReference({
    worldHeadingCandidate:candidate,movementReference:{...reference,coordinateSource:'unverified'},mapIdentity:identity
  }).available,false);
  assert.equal(assessUserGuidedHeadingReference({
    worldHeadingCandidate:candidate,movementReference:{...reference,endedAtMs:11000},mapIdentity:identity
  }).available,false);
  assert.equal(assessUserGuidedHeadingReference({
    worldHeadingCandidate:{...candidate,frameCapturedAtMs:6000},
    movementReference:reference,mapIdentity:identity
  }).available,false);
  assert.equal(assessUserGuidedHeadingReference({
    worldHeadingCandidate:{...candidate,frameCapturedAtMs:13000},
    movementReference:reference,mapIdentity:identity
  }).available,false);
  assert.equal(assessUserGuidedHeadingReference({
    worldHeadingCandidate:candidate,movementReference:{...reference,region:'Liyue'},mapIdentity:identity
  }).available,false);
  assert.equal(assessUserGuidedHeadingReference({
    worldHeadingCandidate:candidate,movementReference:{...reference,endWorldPosition:{x:10,y:20}},mapIdentity:identity
  }).available,false);
});


test('requires exact frame timestamps for translation, rotation, and scale compensation inputs',()=>{
  const {assessMarkerMotionRelativeToBackground}=require('../core/genshin-minimap-observation');
  const frames=[0,1,2].map(index=>({
    capturedAtMs:7000+index*100,imageWidth:100,imageHeight:100,
    candidates:[{center:{x:0.5,y:0.5}}]
  }));
  const translation=[0,1].map(index=>({
    available:true,dx:0,dy:0,fromCapturedAtMs:7000+index*100,
    toCapturedAtMs:7100+index*100
  }));
  const missingTranslationTime=translation.map(({fromCapturedAtMs,toCapturedAtMs,...item})=>item);
  assert.equal(assessMarkerMotionRelativeToBackground(frames,missingTranslationTime).available,false);
  const missingRotationTime=[0,1].map(index=>({
    available:true,rotationDegrees:0,dx:0,dy:0,
    fromCapturedAtMs:7000+index*100,toCapturedAtMs:7100+index*100
  })).map(({fromCapturedAtMs,toCapturedAtMs,...item})=>item);
  assert.equal(assessMarkerMotionRelativeToBackground(frames,translation,
    {backgroundRotation:missingRotationTime}).available,false);
  const missingScaleTime=[0,1].map(index=>({
    available:true,scale:1,
    fromCapturedAtMs:7000+index*100,toCapturedAtMs:7100+index*100
  })).map(({fromCapturedAtMs,toCapturedAtMs,...item})=>item);
  assert.equal(assessMarkerMotionRelativeToBackground(frames,translation,
    {backgroundScale:missingScaleTime}).available,false);
});


test('preserves distinct frame indexes when the same candidate object is reused',()=>{
 const {analyzeChromaticCandidateSetAcrossFrames}=require('../core/genshin-minimap-observation');
 const candidate={center:{x:0.4,y:0.5},meanColor:{r:200,g:80,b:50},aspectRatio:1,pixelArea:10};
 const result=analyzeChromaticCandidateSetAcrossFrames([
  {capturedAtMs:100,candidates:[candidate]},
  {capturedAtMs:200,candidates:[candidate]},
  {capturedAtMs:300,candidates:[candidate]}
 ]);
 assert.equal(result.available,true);
 assert.equal(result.tracks[0].status,'persistent');
 assert.deepEqual(result.tracks[0].frameObservations.map(item=>item.frameIndex),[0,1,2]);
 assert.deepEqual(result.tracks[0].frameObservations.map(item=>item.capturedAtMs),[100,200,300]);
 assert.equal(result.playerIdentityVerified,false);
 assert.equal(result.canGuideMovement,false);
});


test('tracks a newly appearing chromatic candidate with explicit frame indexes',()=>{
 const {analyzeChromaticCandidateSetAcrossFrames}=require('../core/genshin-minimap-observation');
 const candidate=x=>({center:{x,y:0.5},meanColor:{r:200,g:80,b:50},aspectRatio:1,pixelArea:10});
 const result=analyzeChromaticCandidateSetAcrossFrames([
  {capturedAtMs:100,candidates:[candidate(0.2)]},
  {capturedAtMs:200,candidates:[candidate(0.2),candidate(0.7)]},
  {capturedAtMs:300,candidates:[candidate(0.2),candidate(0.701)]}
 ]);
 assert.equal(result.available,true);
 const lateTrack=result.tracks.find(track=>track.frameObservations[0].frameIndex===1);
 assert.ok(lateTrack);
 assert.equal(lateTrack.status,'intermittent');
 assert.deepEqual(lateTrack.frameObservations.map(item=>item.frameIndex),[1,2]);
 assert.deepEqual(lateTrack.frameObservations.map(item=>item.capturedAtMs),[200,300]);
 assert.equal(result.playerIdentityVerified,false);
 assert.equal(result.canGuideMovement,false);
});


test('does not reconnect a chromatic track after two consecutive missing frames',()=>{
 const {analyzeChromaticCandidateSetAcrossFrames}=require('../core/genshin-minimap-observation');
 const candidate=x=>({center:{x,y:0.5},meanColor:{r:210,g:80,b:50},aspectRatio:1,pixelArea:10});
 const result=analyzeChromaticCandidateSetAcrossFrames([
  {capturedAtMs:100,candidates:[candidate(0.4)]},
  {capturedAtMs:200,candidates:[]},
  {capturedAtMs:300,candidates:[]},
  {capturedAtMs:400,candidates:[candidate(0.401)]}
 ],{minFrames:4,maxGapFrames:1});
 assert.equal(result.available,true);
 assert.equal(result.counts.recovered,0);
 assert.equal(result.counts.persistent,0);
 assert.equal(result.counts.transient,2);
 assert.deepEqual(result.tracks.map(track=>track.frameObservations.map(item=>item.frameIndex)),[[0],[3]]);
 assert.equal(result.playerIdentityVerified,false);
 assert.equal(result.canGuideMovement,false);
});


test('normalizes global assignment ambiguity margins across different candidate counts',()=>{
 const {trackChromaticCandidatesAcrossFrames}=require('../core/genshin-minimap-observation');
 const make=x=>({center:{x,y:0.5},meanColor:{r:200,g:80,b:50},aspectRatio:1,pixelArea:10});
 const result=trackChromaticCandidatesAcrossFrames([
  {candidates:[make(0.20),make(0.41),make(0.65),make(0.95)]},
  {candidates:[make(0.28),make(0.32),make(0.65),make(0.95)]},
  {candidates:[make(0.29),make(0.33),make(0.65),make(0.95)]}
 ],{maxDrift:0.25,minMatchScoreMargin:0.15});
 assert.equal(result.available,false);
 assert.match(result.reason,/توزيعات كاملة متقاربة/);
 assert.ok(result.assignmentScoreMargin<0.15);
 assert.equal(result.playerIdentityVerified,false);
 assert.equal(result.canGuideMovement,false);
});


test('rejects an exact global assignment tie even when the configured ambiguity margin is zero',()=>{
 const {trackChromaticCandidatesAcrossFrames}=require('../core/genshin-minimap-observation');
 const make=()=>({center:{x:0.5,y:0.5},meanColor:{r:200,g:80,b:50},aspectRatio:1,pixelArea:10});
 const result=trackChromaticCandidatesAcrossFrames([
  {candidates:[make(),make()]},
  {candidates:[make(),make()]},
  {candidates:[make(),make()]}
 ],{minMatchScoreMargin:0});
 assert.equal(result.available,false);
 assert.match(result.reason,/توزيعات كاملة متقاربة/);
 assert.equal(result.assignmentScoreMargin,0);
 assert.equal(result.requiredMatchScoreMargin,0);
 assert.equal(result.playerIdentityVerified,false);
 assert.equal(result.canGuideMovement,false);
});


test('assigns a chromatic candidate to its strongest eligible track regardless of track order',()=>{
 const {analyzeChromaticCandidateSetAcrossFrames}=require('../core/genshin-minimap-observation');
 const make=x=>({center:{x,y:0.5},meanColor:{r:210,g:80,b:50},aspectRatio:1,pixelArea:10});
 const result=analyzeChromaticCandidateSetAcrossFrames([
  {capturedAtMs:100,candidates:[make(0.20),make(0.35)]},
  {capturedAtMs:200,candidates:[make(0.29),make(0.10)]},
  {capturedAtMs:300,candidates:[make(0.28),make(0.11)]}
 ],{maxDrift:0.2,ambiguityScoreMargin:0.05});
 assert.equal(result.available,true);
 assert.equal(result.counts.persistent,2);
 assert.deepEqual(result.tracks.map(track=>track.frameObservations.map(item=>item.center.x)),[[0.2,0.1,0.11],[0.35,0.29,0.28]]);
 assert.equal(result.playerIdentityVerified,false);
 assert.equal(result.canGuideMovement,false);
});


test('rejects multiple candidates competing for the same strongest chromatic track',()=>{
 const {analyzeChromaticCandidateSetAcrossFrames}=require('../core/genshin-minimap-observation');
 const make=x=>({center:{x,y:0.5},meanColor:{r:210,g:80,b:50},aspectRatio:1,pixelArea:10});
 const result=analyzeChromaticCandidateSetAcrossFrames([
  {capturedAtMs:100,candidates:[make(0.20),make(0.35)]},
  {capturedAtMs:200,candidates:[make(0.21),make(0.23)]},
  {capturedAtMs:300,candidates:[make(0.22),make(0.24)]}
 ],{maxDrift:0.2,ambiguityScoreMargin:0.05});
 assert.equal(result.available,false);
 assert.match(result.reason,/عدة مرشحات تتنافس على المسار نفسه/);
 assert.equal(result.playerIdentityVerified,false);
 assert.equal(result.canGuideMovement,false);
});


test('uses motion prediction to preserve chromatic track identity through a crossing',()=>{
 const {analyzeChromaticCandidateSetAcrossFrames}=require('../core/genshin-minimap-observation');
 const make=x=>({center:{x,y:0.5},meanColor:{r:210,g:80,b:50},aspectRatio:1,pixelArea:10});
 const result=analyzeChromaticCandidateSetAcrossFrames([
  {capturedAtMs:100,candidates:[make(0.20),make(0.40)]},
  {capturedAtMs:200,candidates:[make(0.27),make(0.33)]},
  {capturedAtMs:300,candidates:[make(0.24),make(0.36)]}
 ],{maxDrift:0.2,ambiguityScoreMargin:0.01,predictionWeight:0.5});
 assert.equal(result.available,true);
 assert.deepEqual(result.tracks.map(track=>track.frameObservations.map(item=>item.center.x)),[[0.2,0.27,0.36],[0.4,0.33,0.24]]);
 assert.equal(result.playerIdentityVerified,false);
 assert.equal(result.canGuideMovement,false);
});


test('rejects one-gap recovery when the returning marker contradicts its predicted motion beyond the recovery bound',()=>{
 const {analyzeChromaticCandidateSetAcrossFrames}=require('../core/genshin-minimap-observation');
 const candidate=x=>({center:{x,y:0.3},meanColor:{r:210,g:80,b:50},aspectRatio:1.1,pixelArea:12});
 const result=analyzeChromaticCandidateSetAcrossFrames([
  {capturedAtMs:100,candidates:[candidate(0.20)]},
  {capturedAtMs:200,candidates:[candidate(0.25)]},
  {capturedAtMs:300,candidates:[]},
  {capturedAtMs:400,candidates:[candidate(0.22)]}
 ],{minFrames:4,maxDrift:0.1,maxGapFrames:1,maxRecoveryPredictionErrorRatio:0.75});
 assert.equal(result.available,true);
 assert.equal(result.counts.recovered,0);
 assert.equal(result.tracks.some(track=>track.status==='recovered'),false);
 assert.deepEqual(result.tracks.map(track=>track.frameObservations.map(item=>item.frameIndex)),[[0,1],[3]]);
 assert.equal(result.playerIdentityVerified,false);
 assert.equal(result.canGuideMovement,false);
});


test('corroborates bright and chromatic marker detectors only when a unique same-frame candidate agrees',()=>{
 const {corroborateMinimapMarkerDetectors}=require('../core/genshin-minimap-observation');
 const bright={available:true,candidates:[{center:{x:0.4,y:0.5}},{center:{x:0.8,y:0.2}}]};
 const chromatic={available:true,candidates:[{center:{x:0.401,y:0.501}},{center:{x:0.2,y:0.8}}]};
 const result=corroborateMinimapMarkerDetectors({brightResult:bright,chromaticResult:chromatic,
  brightFrameCapturedAtMs:1200,chromaticFrameCapturedAtMs:1200});
 assert.equal(result.available,true);
 assert.equal(result.corroborated,true);
 assert.deepEqual(result.center,{x:0.4005,y:0.5005});
 assert.equal(result.evidence,'same_frame_bright_and_chromatic_detector_agreement');
 assert.equal(result.playerIdentityVerified,false);
 assert.equal(result.canGuideMovement,false);
 const stale=corroborateMinimapMarkerDetectors({brightResult:bright,chromaticResult:chromatic,
  brightFrameCapturedAtMs:1200,chromaticFrameCapturedAtMs:1201});
 assert.equal(stale.available,false);
 assert.equal(stale.playerIdentityVerified,false);
});

test('rejects ambiguous cross-detector marker matches instead of choosing a nearby candidate',()=>{
 const {corroborateMinimapMarkerDetectors}=require('../core/genshin-minimap-observation');
 const result=corroborateMinimapMarkerDetectors({
  brightResult:{available:true,candidates:[{center:{x:0.5,y:0.5}}]},
  chromaticResult:{available:true,candidates:[{center:{x:0.499,y:0.5}},{center:{x:0.501,y:0.5}}]},
  brightFrameCapturedAtMs:900,chromaticFrameCapturedAtMs:900
 });
 assert.equal(result.available,false);
 assert.match(result.reason,/مطابقات متقاطعة متقاربة/);
 assert.equal(result.playerIdentityVerified,false);
 assert.equal(result.canGuideMovement,false);
});


test('predicts chromatic marker recovery from elapsed frame time rather than frame count',()=>{
 const {analyzeChromaticCandidateSetAcrossFrames}=require('../core/genshin-minimap-observation');
 const candidate=x=>({center:{x,y:0.3},meanColor:{r:210,g:80,b:50},aspectRatio:1.1,pixelArea:12});
 const result=analyzeChromaticCandidateSetAcrossFrames([
  {capturedAtMs:100,candidates:[candidate(0.20)]},
  {capturedAtMs:200,candidates:[candidate(0.25)]},
  {capturedAtMs:500,candidates:[]},
  {capturedAtMs:800,candidates:[candidate(0.40)]}
 ],{minFrames:4,maxDrift:0.2,maxGapFrames:1,maxRecoveryPredictionErrorRatio:0.75});
 assert.equal(result.available,true);
 assert.equal(result.counts.recovered,1);
 assert.equal(result.tracks[0].status,'recovered');
 assert.deepEqual(result.tracks[0].frameObservations.map(item=>item.frameIndex),[0,1,3]);
 assert.equal(result.playerIdentityVerified,false);
 assert.equal(result.canGuideMovement,false);
});


test('rejects multiple independent cross-detector matches instead of selecting the nearest location',()=>{
 const {corroborateMinimapMarkerDetectors}=require('../core/genshin-minimap-observation');
 const result=corroborateMinimapMarkerDetectors({
  brightResult:{available:true,candidates:[{center:{x:0.2,y:0.2}},{center:{x:0.8,y:0.8}}]},
  chromaticResult:{available:true,candidates:[{center:{x:0.201,y:0.2}},{center:{x:0.801,y:0.8}}]},
  brightFrameCapturedAtMs:1500,chromaticFrameCapturedAtMs:1500
 });
 assert.equal(result.available,false);
 assert.equal(result.matchingPairCount,2);
 assert.match(result.reason,/عدة أزواج متوافقة/);
 assert.equal(result.playerIdentityVerified,false);
 assert.equal(result.canGuideMovement,false);
});

test('rejects detector result timestamps that disagree with the requested corroboration frame',()=>{
 const {corroborateMinimapMarkerDetectors}=require('../core/genshin-minimap-observation');
 const result=corroborateMinimapMarkerDetectors({
  brightResult:{available:true,frameCapturedAtMs:1499,candidates:[{center:{x:0.4,y:0.5}}]},
  chromaticResult:{available:true,frameCapturedAtMs:1500,candidates:[{center:{x:0.401,y:0.5}}]},
  brightFrameCapturedAtMs:1500,chromaticFrameCapturedAtMs:1500
 });
 assert.equal(result.available,false);
 assert.match(result.reason,/توقيت الإطار المرفق/);
});


test('requires the selected bright-marker track to match cross-detector agreement in every same-frame observation',()=>{
 const {analyzeMarkerFrameSequence,assessTrackedMarkerDetectorContinuity}=require('../core/genshin-minimap-observation');
 const frames=[1000,1100,1200].map((capturedAtMs,i)=>({capturedAtMs,candidates:[{center:{x:0.4+i*0.001,y:0.6}}]}));
 const tracking=analyzeMarkerFrameSequence(frames,{nowCapturedAtMs:1250});
 const detectorCorroboration=tracking.trackedFrames.map(item=>({available:true,corroborated:true,
   frameCapturedAtMs:item.frameCapturedAtMs,center:{...item.center},playerIdentityVerified:false,canGuideMovement:false}));
 const matched=assessTrackedMarkerDetectorContinuity({tracking,detectorCorroboration});
 assert.equal(matched.available,true);
 assert.equal(matched.selectedMarkerMatch,true);
 assert.equal(matched.matchedFrameCount,3);
 assert.equal(matched.playerIdentityVerified,false);
 assert.equal(matched.canGuideMovement,false);
 const stale=detectorCorroboration.map((item,index)=>index===1?{...item,frameCapturedAtMs:item.frameCapturedAtMs+1}:item);
 assert.equal(assessTrackedMarkerDetectorContinuity({tracking,detectorCorroboration:stale}).available,false);
 const mismatched=detectorCorroboration.map((item,index)=>index===0?{...item,center:{x:0.9,y:0.9}}:item);
 assert.equal(assessTrackedMarkerDetectorContinuity({tracking,detectorCorroboration:mismatched}).selectedMarkerMatch,false);
 const missing=detectorCorroboration.slice(1);
 assert.equal(assessTrackedMarkerDetectorContinuity({tracking,detectorCorroboration:missing}).available,false);
 for(const invalid of [
  {...detectorCorroboration[0],ambiguous:true},
  {...detectorCorroboration[0],truncated:true},
  {...detectorCorroboration[0],diagnostics:{truncated:true}}
 ]){
  const unsafe=detectorCorroboration.map((item,index)=>index===0?invalid:item);
  assert.equal(assessTrackedMarkerDetectorContinuity({tracking,detectorCorroboration:unsafe}).available,false);
 }
});


test('extracts resolution-normalized shape descriptors without claiming marker identity',()=>{
 const {findBrightMarkerCandidates,findChromaticMarkerCandidates}=require('../core/genshin-minimap-observation');
 const makeImage=(width,height,points,color)=>{
  const data=new Uint8ClampedArray(width*height*4);
  for(const [x,y] of points){const i=(y*width+x)*4;data[i]=color[0];data[i+1]=color[1];data[i+2]=color[2];data[i+3]=255;}
  return {width,height,data};
 };
 const points=[];
 for(let y=8;y<13;y++)for(let x=8;x<13;x++)points.push([x,y]);
 const rect={left:0,top:0,right:1,bottom:1};
 const bright=findBrightMarkerCandidates(makeImage(24,24,points,[245,245,245]),{rect,minArea:3,maxArea:90});
 const chromatic=findChromaticMarkerCandidates(makeImage(24,24,points,[220,40,80]),{rect,minArea:4,maxArea:120});
 for(const result of [bright,chromatic]){
  assert.equal(result.candidates.length,1);
  const shape=result.candidates[0].shapeDescriptor;
  assert.equal(shape.version,1);
  assert.equal(shape.perimeter,20);
  assert.ok(shape.compactness>0&&shape.compactness<=1);
  assert.equal(result.playerIdentityVerified,false);
  assert.equal(result.canGuideMovement,false);
 }
 assert.equal(bright.candidates[0].shapeDescriptor.compactness,chromatic.candidates[0].shapeDescriptor.compactness);
});


test('compares marker shape descriptors as diagnostics without verifying player identity',()=>{
 const {compareMarkerShapeDescriptor}=require('../core/genshin-minimap-observation');
 const reference={version:1,compactness:0.72,normalizedWidth:0.8,normalizedHeight:1};
 const similar=compareMarkerShapeDescriptor({version:1,compactness:0.75,normalizedWidth:0.78,normalizedHeight:0.98},reference);
 assert.equal(similar.available,true);
 assert.equal(similar.shapeSimilar,true);
 assert.equal(similar.playerIdentityVerified,false);
 assert.equal(similar.canGuideMovement,false);
 const different=compareMarkerShapeDescriptor({version:1,compactness:0.2,normalizedWidth:0.2,normalizedHeight:1},reference);
 assert.equal(different.available,true);
 assert.equal(different.shapeSimilar,false);
 const malformed=compareMarkerShapeDescriptor({version:2,compactness:0.72,normalizedWidth:0.8,normalizedHeight:1},reference);
 assert.equal(malformed.available,false);
 const invalidThreshold=compareMarkerShapeDescriptor(reference,reference,{maxCompactnessDelta:2});
 assert.equal(invalidThreshold.available,false);
});


test('compares normalized marker color descriptors without claiming identity',()=>{
 const {compareMarkerColorDescriptor}=require('../core/genshin-minimap-observation');
 const reference={version:1,chromaticity:{r:0.2,g:0.3,b:0.5},meanLuminance:0.55};
 const similar={version:1,chromaticity:{r:0.21,g:0.29,b:0.5},meanLuminance:0.62};
 const different={version:1,chromaticity:{r:0.7,g:0.2,b:0.1},meanLuminance:0.55};
 const match=compareMarkerColorDescriptor(similar,reference);
 assert.equal(match.available,true);
 assert.equal(match.colorSimilar,true);
 assert.equal(match.playerIdentityVerified,false);
 assert.equal(match.canGuideMovement,false);
 const mismatch=compareMarkerColorDescriptor(different,reference);
 assert.equal(mismatch.colorSimilar,false);
 const malformed=compareMarkerColorDescriptor({...similar,chromaticity:{r:1,g:1,b:1}},reference);
 assert.equal(malformed.available,false);
 assert.equal(compareMarkerColorDescriptor(reference,reference,{maxLuminanceDelta:2}).available,false);
});

 
test('selects only a unique geometric marker reference and rejects ambiguous matches',()=>{
 const {assessUniqueMarkerReferenceMatch}=require('../core/genshin-minimap-observation');
 const shape={version:1,compactness:0.72,normalizedWidth:0.8,normalizedHeight:1};
 const referenceFrames=[1000,1100,1200].map(frameCapturedAtMs=>({frameCapturedAtMs,shapeDescriptor:{...shape}}));
 const frames=offset=>[100,200,300].map((frameCapturedAtMs,index)=>({
  frameCapturedAtMs,shapeDescriptor:{...shape,compactness:shape.compactness+offset+index*0.001}
 }));
 const unique=assessUniqueMarkerReferenceMatch({candidateSequences:[
  {id:'candidate-a',frames:frames(0)},
  {id:'candidate-b',frames:frames(0.3)}
 ],referenceFrames});
 assert.equal(unique.available,true);
 assert.equal(unique.ambiguous,false);
 assert.equal(unique.matchedCandidateId,'candidate-a');
 assert.equal(unique.playerIdentityVerified,false);
 assert.equal(unique.canGuideMovement,false);
 const ambiguous=assessUniqueMarkerReferenceMatch({candidateSequences:[
  {id:'candidate-a',frames:frames(0)},
  {id:'candidate-b',frames:frames(0.01)}
 ],referenceFrames});
 assert.equal(ambiguous.available,true);
 assert.equal(ambiguous.ambiguous,true);
 assert.equal(ambiguous.matchedCandidateId,null);
 assert.equal(ambiguous.playerIdentityVerified,false);
 assert.equal(ambiguous.canGuideMovement,false);
 const duplicate=assessUniqueMarkerReferenceMatch({candidateSequences:[
  {id:'same',frames:frames(0)},{id:'same',frames:frames(0.3)}
 ],referenceFrames});
 assert.equal(duplicate.available,false);
});


test('compares marker shape reference samples across multiple timestamped frames without identity verification',()=>{
 const {assessMarkerReferenceSequence}=require('../core/genshin-minimap-observation');
 const shape={version:1,compactness:0.72,normalizedWidth:0.8,normalizedHeight:1};
 const frames=[100,200,300].map(frameCapturedAtMs=>({frameCapturedAtMs,shapeDescriptor:{...shape}}));
 const referenceFrames=[1000,1100,1200].map(frameCapturedAtMs=>({frameCapturedAtMs,shapeDescriptor:{...shape}}));
 const matched=assessMarkerReferenceSequence({frames,referenceFrames});
 assert.equal(matched.available,true);
 assert.equal(matched.shapeSimilar,true);
 assert.equal(matched.matchedFrameCount,3);
 assert.equal(matched.playerIdentityVerified,false);
 assert.equal(matched.canGuideMovement,false);
 const mismatch=referenceFrames.map((item,index)=>index===1?{...item,shapeDescriptor:{...shape,compactness:0.1}}:item);
 assert.equal(assessMarkerReferenceSequence({frames,referenceFrames:mismatch}).shapeSimilar,false);
 const unordered=referenceFrames.map((item,index)=>index===2?{...item,frameCapturedAtMs:1000}:item);
 assert.equal(assessMarkerReferenceSequence({frames,referenceFrames:unordered}).available,false);
 assert.equal(assessMarkerReferenceSequence({frames:frames.slice(1),referenceFrames}).available,false);
});

 
test('combines shape and color evidence and rejects ambiguous reference matches',()=>{
 const {assessCombinedMarkerReferenceMatch}=require('../core/genshin-minimap-observation');
 const shape={version:1,compactness:0.72,normalizedWidth:0.8,normalizedHeight:1};
 const color={version:1,chromaticity:{r:0.2,g:0.3,b:0.5},meanLuminance:0.55};
 const referenceFrames=[1000,1100,1200].map(frameCapturedAtMs=>({frameCapturedAtMs,shapeDescriptor:{...shape},colorDescriptor:{...color}}));
 const frames=(shapeOffset=0,colorOffset=0)=>[100,200,300].map((frameCapturedAtMs,index)=>({
  frameCapturedAtMs,
  shapeDescriptor:{...shape,compactness:shape.compactness+shapeOffset+index*0.001},
  colorDescriptor:{...color,chromaticity:{r:color.chromaticity.r+colorOffset,g:color.chromaticity.g-colorOffset,b:color.chromaticity.b}}
 }));
 const unique=assessCombinedMarkerReferenceMatch({candidateSequences:[
  {id:'a',frames:frames()},{id:'b',frames:frames(0.3,0.3)}
 ],referenceFrames});
 assert.equal(unique.available,true);
 assert.equal(unique.matchedCandidateId,'a');
 assert.equal(unique.playerIdentityVerified,false);
 assert.equal(unique.canGuideMovement,false);
 const ambiguous=assessCombinedMarkerReferenceMatch({candidateSequences:[
  {id:'a',frames:frames()},{id:'b',frames:frames(0.01,0.01)}
 ],referenceFrames});
 assert.equal(ambiguous.ambiguous,true);
 assert.equal(ambiguous.matchedCandidateId,null);
 const duplicate=assessCombinedMarkerReferenceMatch({candidateSequences:[
  {id:'a',frames:frames()},{id:'a',frames:frames()}
 ],referenceFrames});
 assert.equal(duplicate.available,false);
  const staleCandidateFrames=frames().map((item,index)=>({...item,frameCapturedAtMs:[100,200,1200][index]}));
  const staleReferenceFrames=referenceFrames.map((item,index)=>({...item,frameCapturedAtMs:[1000,1100,2100][index]}));
  const staleGap=assessCombinedMarkerReferenceMatch({candidateSequences:[
   {id:'a',frames:staleCandidateFrames}
  ],referenceFrames:staleReferenceFrames});
  assert.equal(staleGap.available,true);
  assert.equal(staleGap.matchCount,0);
  const invalidGap=assessCombinedMarkerReferenceMatch({candidateSequences:[
   {id:'a',frames:frames()}
  ],referenceFrames,maxFrameGapMs:0});
  assert.equal(invalidGap.available,false);
  const exactBoundaryFrames=frames().map((item,index)=>({...item,frameCapturedAtMs:[100,850,1600][index]}));
  const exactBoundaryReference=referenceFrames.map((item,index)=>({...item,frameCapturedAtMs:[1000,1750,2500][index]}));
  const boundary=assessCombinedMarkerReferenceMatch({candidateSequences:[
   {id:'a',frames:exactBoundaryFrames}
  ],referenceFrames:exactBoundaryReference});
  assert.equal(boundary.matchedCandidateId,'a');
});


test('rejects detector continuity with out-of-bounds centers or excessive frame gaps',()=>{
 const {analyzeMarkerFrameSequence,assessTrackedMarkerDetectorContinuity}=require('../core/genshin-minimap-observation');
 const frames=[1000,1100,1200].map((capturedAtMs,i)=>({capturedAtMs,candidates:[{center:{x:0.4+i*0.001,y:0.6}}]}));
 const tracking=analyzeMarkerFrameSequence(frames,{nowCapturedAtMs:1250});
 const corroboration=tracking.trackedFrames.map(item=>({available:true,corroborated:true,
  frameCapturedAtMs:item.frameCapturedAtMs,center:{...item.center}}));
 const outside=corroboration.map((item,index)=>index===1?{...item,center:{x:1.01,y:0.5}}:item);
 assert.equal(assessTrackedMarkerDetectorContinuity({tracking,detectorCorroboration:outside}).available,false);
 const gapTracking={...tracking,trackedFrames:tracking.trackedFrames.map((item,index)=>index===2?{...item,frameCapturedAtMs:item.frameCapturedAtMs+1000}:item)};
 const gapCorroboration=corroboration.map((item,index)=>index===2?{...item,frameCapturedAtMs:item.frameCapturedAtMs+1000}:item);
 assert.equal(assessTrackedMarkerDetectorContinuity({tracking:gapTracking,detectorCorroboration:gapCorroboration}).available,false);
});


test('rejects detector agreement observed over an insufficient time span',()=>{
 const {analyzeMarkerFrameSequence,assessTrackedMarkerDetectorContinuity}=require('../core/genshin-minimap-observation');
 const frames=[1000,1050,1100].map((capturedAtMs,i)=>({capturedAtMs,candidates:[{center:{x:0.4+i*0.001,y:0.6}}]}));
 const tracking=analyzeMarkerFrameSequence(frames,{nowCapturedAtMs:1150});
 const detectorCorroboration=tracking.trackedFrames.map(item=>({available:true,corroborated:true,
  frameCapturedAtMs:item.frameCapturedAtMs,center:{...item.center}}));
 const rejected=assessTrackedMarkerDetectorContinuity({tracking,detectorCorroboration,minObservationSpanMs:200});
 assert.equal(rejected.available,false);
 assert.match(rejected.reason,/أقصر من الحد الأدنى/);
 const accepted=assessTrackedMarkerDetectorContinuity({tracking,detectorCorroboration,minObservationSpanMs:100});
 assert.equal(accepted.available,true);
 assert.equal(accepted.observationSpanMs,100);
 assert.equal(accepted.playerIdentityVerified,false);
 assert.equal(accepted.canGuideMovement,false);
});


test('uses a 200ms default observation span without promoting identity or movement',()=>{
 const {analyzeMarkerFrameSequence,assessTrackedMarkerDetectorContinuity}=require('../core/genshin-minimap-observation');
 const make=(times)=> {
  const tracking=analyzeMarkerFrameSequence(times.map((capturedAtMs,i)=>({capturedAtMs,
   candidates:[{center:{x:0.3+i*0.001,y:0.55}}]})),{nowCapturedAtMs:times[times.length-1]+50});
  const detectorCorroboration=tracking.trackedFrames.map(item=>({available:true,corroborated:true,
   frameCapturedAtMs:item.frameCapturedAtMs,center:{...item.center}}));
  return assessTrackedMarkerDetectorContinuity({tracking,detectorCorroboration});
 };
 const short=make([1000,1090,1180]);
 assert.equal(short.available,false);
 assert.match(short.reason,/أقصر من الحد الأدنى/);
 const sufficient=make([1000,1100,1200]);
 assert.equal(sufficient.available,true);
 assert.equal(sufficient.observationSpanMs,200);
 assert.equal(sufficient.playerIdentityVerified,false);
 assert.equal(sufficient.canGuideMovement,false);
});


test('rejects shape-direction candidates when axis confidence is missing or invalid',()=>{
 const {summarizeBrightMarkerOrientationAcrossFrames}=require('../core/genshin-minimap-observation');
 const make=confidence=>[0,1,2].map(()=>({candidates:[{
  orientationAxisDegrees:35,
  ...(confidence===undefined?{}:{orientationAxisConfidence:confidence}),
  orientationPolarityHint:'positive_axis',orientationPolarityConfidence:0.9
 }]}));
 for(const confidence of [undefined,-0.01,1.01,NaN]){
  const result=summarizeBrightMarkerOrientationAcrossFrames(make(confidence));
  assert.equal(result.available,false);
  assert.equal(result.shapeDirectionCandidateAvailable,undefined);
  assert.equal(result.facingDirectionAvailable,false);
  assert.equal(result.canGuideMovement,false);
 }
});


test('marks bright candidate scans truncated at the configured limit as ambiguous',()=>{
 const {findBrightMarkerCandidates}=require('../core/genshin-minimap-observation');
 const width=24,height=16,data=new Uint8ClampedArray(width*height*4);
 for(const [x0,y0] of [[3,5],[17,5]])for(let y=y0;y<y0+3;y++)for(let x=x0;x<x0+3;x++){
  const i=(y*width+x)*4;data[i]=250;data[i+1]=250;data[i+2]=250;data[i+3]=255;
 }
 const result=findBrightMarkerCandidates({width,height,data},{
  rect:{left:0,top:0,right:1,bottom:1},maxCandidates:1
 });
 assert.equal(result.available,true);
 assert.equal(result.candidates.length,1);
 assert.equal(result.ambiguous,true);
 assert.equal(result.diagnostics.truncated,true);
 assert.equal(result.playerIdentityVerified,false);
 assert.equal(result.canGuideMovement,false);
});

test('marks chromatic candidate scans truncated at the configured limit as ambiguous',()=>{
 const {findChromaticMarkerCandidates}=require('../core/genshin-minimap-observation');
 const width=24,height=16,data=new Uint8ClampedArray(width*height*4);
 for(let i=0;i<width*height;i++){data[i*4]=15;data[i*4+1]=15;data[i*4+2]=15;data[i*4+3]=255;}
 for(const [x0,y0] of [[3,5],[17,5]])for(let y=y0;y<y0+3;y++)for(let x=x0;x<x0+3;x++){
  const i=(y*width+x)*4;data[i]=60;data[i+1]=190;data[i+2]=100;data[i+3]=255;
 }
 const result=findChromaticMarkerCandidates({width,height,data},{
  rect:{left:0,top:0,right:1,bottom:1},minArea:3,maxArea:20,maxCandidates:1
 });
 assert.equal(result.available,true);
 assert.equal(result.candidates.length,1);
 assert.equal(result.ambiguous,true);
 assert.equal(result.diagnostics.truncated,true);
 assert.equal(result.playerIdentityVerified,false);
 assert.equal(result.canGuideMovement,false);
});


test('rejects missing, non-monotonic, and stale timestamps in marker orientation summaries',()=>{
 const {summarizeBrightMarkerOrientationAcrossFrames}=require('../core/genshin-minimap-observation');
 const candidate={orientationAxisDegrees:35,orientationAxisConfidence:0.8,
  orientationPolarityHint:'positive_axis',orientationPolarityConfidence:0.8};
 const frame=capturedAtMs=>({capturedAtMs,candidates:[candidate]});
 for(const frames of [
  [{candidates:[candidate]},frame(1100),frame(1200)],
  [frame(1000),frame(1000),frame(1200)],
  [frame(1000),frame(1900),frame(2000)]
 ]){
  const result=summarizeBrightMarkerOrientationAcrossFrames(frames);
  assert.equal(result.available,false);
  assert.equal(result.ambiguous,true);
  assert.equal(result.facingDirectionAvailable,false);
  assert.equal(result.canGuideMovement,false);
 }
 assert.equal(summarizeBrightMarkerOrientationAcrossFrames(
  [frame(1000),frame(1750),frame(2500)]).available,true);
});


test('rejects ambiguous or truncated detector output during cross-detector corroboration',()=>{
 const {corroborateMinimapMarkerDetectors}=require('../core/genshin-minimap-observation');
 const bright={available:true,candidates:[{center:{x:0.4,y:0.5}}]};
 const chromatic={available:true,candidates:[{center:{x:0.401,y:0.501}}]};
 for(const invalid of [
  { ...chromatic,ambiguous:true },
  { ...chromatic,truncated:true },
  { ...chromatic,diagnostics:{truncated:true} }
 ]){
  const result=corroborateMinimapMarkerDetectors({brightResult:bright,chromaticResult:invalid,
   brightFrameCapturedAtMs:1200,chromaticFrameCapturedAtMs:1200});
  assert.equal(result.available,false);
  assert.equal(result.corroborated,false);
  assert.equal(result.playerIdentityVerified,false);
  assert.equal(result.canGuideMovement,false);
 }
});
