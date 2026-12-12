'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { pointFromClient, pointFromContainedImage, normalizePointWithinRect, assessSavedCalibrationContext, sameCalibrationViewport, validateCalibrationImageBinding, validateCalibrationFrameDimensions, validateCalibrationRotationStability, buildCalibration, STEPS } = require('../core/genshin-calibration-ui');

test('maps a screen tap to normalized image coordinates', () => {
  assert.deepEqual(
    pointFromClient(150, 75, { left: 100, top: 25, width: 200, height: 100 }),
    { x: 0.25, y: 0.5 }
  );
});


test('maps taps through centered contain letterboxing to source-image coordinates',()=>{
 const rect={left:0,top:0,width:400,height:300};
 assert.deepEqual(pointFromContainedImage(200,150,rect,1600,900),{x:0.5,y:0.5});
 assert.deepEqual(pointFromContainedImage(100,150,rect,1600,900),{x:0.25,y:0.5});
});

test('rejects taps in empty contain letterbox margins',()=>{
 assert.throws(
  ()=>pointFromContainedImage(200,20,{left:0,top:0,width:400,height:300},1600,900),
  /خارج مساحة الصورة الفعلية/
 );
});

test('maps a non-letterboxed image without changing normalized tap coordinates',()=>{
 assert.deepEqual(
  pointFromContainedImage(150,75,{left:100,top:25,width:200,height:100},1600,800),
  {x:0.25,y:0.5}
 );
});

test('rejects calibration taps outside the image', () => {
  assert.throws(
    () => pointFromClient(301, 75, { left: 100, top: 25, width: 200, height: 100 }),
    /خارج الصورة/
  );
});






test('removes calibration viewport listeners and invalidates pending capture on close',()=>{
 const fs=require('node:fs');
 const ui=fs.readFileSync(require.resolve('../core/genshin-calibration-ui'),'utf8');
 assert.ok(ui.includes('let calibrationSessionCleanup = null'));
 assert.ok(ui.includes('if (calibrationSessionCleanup)'));
 assert.ok(ui.includes('const cleanup=calibrationSessionCleanup;'));
 assert.ok(ui.includes('calibrationSessionCleanup=null;'));
 assert.ok(ui.includes('cleanup();'));
 assert.ok(ui.includes('window.removeEventListener(\'resize\',invalidateCalibrationOnViewportChange)'));
 assert.ok(ui.includes('window.screen?.orientation?.removeEventListener?.(\'change\',invalidateCalibrationOnViewportChange)'));
 assert.ok(ui.includes('calibrationSessionCleanup=()=>{'));
 assert.ok(ui.includes('clearStabilityReview();'));
});

test('cancels stale asynchronous capture work after calibration state invalidation',()=>{
 const fs=require('node:fs');
 const ui=fs.readFileSync(require.resolve('../core/genshin-calibration-ui'),'utf8');
 assert.ok(ui.includes('let calibrationCaptureGeneration=0'));
 assert.ok(ui.includes('calibrationCaptureGeneration++'));
 assert.ok(ui.includes('captureGeneration!==calibrationCaptureGeneration'));
 assert.ok(ui.includes('تغيّرت هوية المعايرة أثناء انتظار إطار البداية'));
 assert.ok(ui.includes('تغيّرت هوية المعايرة أو اتجاه العرض أثناء انتظار الصورة'));
 assert.ok(ui.includes("['[data-map-id]','[data-map-region]','[data-map-floor]'].forEach(selector=>"));
 assert.ok(ui.includes('const clearWorldAnchorReview=()=>{'));
 assert.ok(ui.includes('clearStabilityReview();'));
});


test('binds projected heading and detector diagnostics to the current capture generation',()=>{
 const html=require('node:fs').readFileSync(require.resolve('../index.html'),'utf8');
 assert.ok(html.includes('markerCorroboration.captureGenerationAvailable===true'));
 assert.ok(html.includes('markerCorroboration.captureGeneration===captureGeneration'));
 assert.ok(html.includes('diagnostics.captureGeneration===observation.captureGeneration'));
 assert.ok(html.includes('captureGenerationAvailable:true,captureGeneration:diagnostics.captureGeneration'));
 assert.ok(html.includes('diagnostics.captureGeneration!==observation.captureGeneration'));
});

test('rejects stale minimap projection when frame or capture generation changes during catalog loading',()=>{
 const html=require('node:fs').readFileSync(require.resolve('../index.html'),'utf8');
 assert.ok(html.includes('observation.frameCapturedAtMs!==nowMs'));
 assert.ok(html.includes('Number(bridge.captureContextGeneration())!==observationGeneration'));
 assert.ok(html.includes('window.latestGenshinMinimapObservation!==observation'));
 assert.ok(html.includes('تغيّر إطار الشاشة أو جلسة الالتقاط أثناء تحميل فهرس الخرائط'));
});

test('startup reports saved calibration as requiring fresh map identity confirmation',()=>{
 const fs=require('node:fs');
 const html=fs.readFileSync(require.resolve('../index.html'),'utf8');
 assert.ok(html.includes('const hasSavedGenshinCalibration='));
 assert.ok(html.includes('يلزم تأكيد هوية الخريطة الحالية قبل استخدامها'));
 assert.ok(!html.includes('const existingGenshinCalibration=genshinCalibrationUi.load()'));
});

test('does not preload a saved map identity into a newly opened calibration session',()=>{
 const fs=require('node:fs');
 const source=fs.readFileSync(require.resolve('../core/genshin-calibration-ui'),'utf8');
 const openStart=source.indexOf('    function open()');
 const openEnd=source.indexOf('    function load(context)',openStart);
 const openSource=source.slice(openStart,openEnd);
 assert.ok(openSource.includes('توجد معايرة سابقة، لكن لم تُستعد هويتها أو نقاطها'));
 assert.ok(!openSource.includes("value=saved.mapIdentity.mapId"));
 assert.ok(!openSource.includes("value=saved.mapIdentity.region"));
 assert.ok(!openSource.includes("value=saved.mapIdentity.floor"));
 assert.ok(!openSource.includes('mapIdentity:saved?.mapIdentity'));
});

test('refuses to restore saved calibration unless the caller supplies current confirmed map identity and viewport',()=>{
 const fs=require('node:fs');
 const source=fs.readFileSync(require.resolve('../core/genshin-calibration-ui'),'utf8');
 const start=source.indexOf('    function load(context)');
 const end=source.indexOf('    function clear()',start);
 const loader=source.slice(start,end);
 assert.ok(loader.includes('if(!context||!context.mapIdentity||!context.viewport)return null;'));
 assert.ok(loader.includes('assessSavedCalibrationContext(value,context)'));
 assert.ok(!loader.includes('mapIdentity:value.mapIdentity'));
 assert.ok(!loader.includes('const currentContext=context||'));
});
test('accepts saved calibration only for the exact map identity and viewport signature',()=>{
 const calibration={
  version:1,orientation:'landscape',
  mapIdentity:{mapId:'map-a',region:'Mondstadt',floor:'Ground'},
  viewportAspectRatio:16/9,
  viewport:{width:1920,height:1080,orientationType:'landscape-primary',orientationAngle:90}
 };
 const context={mapIdentity:{...calibration.mapIdentity},
  viewport:{...calibration.viewport}};
 assert.equal(assessSavedCalibrationContext(calibration,context).compatible,true);
 assert.equal(assessSavedCalibrationContext(calibration,{...context,
  mapIdentity:{...context.mapIdentity,region:'Liyue'}}).compatible,false);
 assert.equal(assessSavedCalibrationContext(calibration,{...context,
  viewport:{...context.viewport,width:1600}}).compatible,false);
 assert.equal(assessSavedCalibrationContext(calibration,{...context,
  viewport:{...context.viewport,orientationAngle:0}}).compatible,false);
 assert.equal(assessSavedCalibrationContext({...calibration,viewport:null},context).compatible,false);
 assert.equal(assessSavedCalibrationContext(calibration,{}).compatible,false);
});

test('invalidates calibration viewport when dimensions or orientation change',()=>{
 const portrait={width:393,height:873,orientationType:'portrait-primary',orientationAngle:0};
 assert.equal(sameCalibrationViewport(portrait,{...portrait}),true);
 assert.equal(sameCalibrationViewport(portrait,{...portrait,width:873,height:393,
  orientationType:'landscape-primary',orientationAngle:90}),false);
 assert.equal(sameCalibrationViewport(portrait,{...portrait,orientationAngle:180}),false);
 assert.equal(sameCalibrationViewport(portrait,{...portrait,width:400}),false);
 assert.equal(sameCalibrationViewport(portrait,null),false);
});

test('binds annotation clicks to the exact loaded screenshot data URL',()=>{
 const frame={capturedAtMs:1234,dataUrl:'data:image/png;base64,frame-one'};
 const image={complete:true,naturalWidth:1920,naturalHeight:1080,
  src:frame.dataUrl,currentSrc:frame.dataUrl};
 assert.equal(validateCalibrationImageBinding(frame,image).stable,true);
 const stale={...image,src:'data:image/png;base64,older-frame',currentSrc:'data:image/png;base64,older-frame'};
 assert.equal(validateCalibrationImageBinding(frame,stale).available,false);
 const loading={...image,complete:false};
 assert.equal(validateCalibrationImageBinding(frame,loading).available,false);
});

test('requires exact calibration image dimensions and matching aspect ratio across snapshots',()=>{
 const first={width:1920,height:1080};
 assert.equal(validateCalibrationFrameDimensions(first).stable,true);
 assert.equal(validateCalibrationFrameDimensions({width:1920,height:1080},first).stable,true);
 const widthChanged=validateCalibrationFrameDimensions({width:1600,height:900},first);
 assert.equal(widthChanged.stable,false);
 assert.match(widthChanged.reason,/تغيّر عرض أو ارتفاع/);
 const heightChanged=validateCalibrationFrameDimensions({width:1920,height:1200},first);
 assert.equal(heightChanged.stable,false);
 const invalid=validateCalibrationFrameDimensions({width:0,height:1080},first);
 assert.equal(invalid.available,false);
});

test('accepts calibration rotation only when both consecutive estimates are available and small',()=>{
  const result=validateCalibrationRotationStability([
    {available:true,rotationDegrees:0.2,fromCapturedAtMs:100,toCapturedAtMs:200},
    {available:true,rotationDegrees:-0.3,fromCapturedAtMs:200,toCapturedAtMs:300}
  ]);
  assert.equal(result.available,true);
  assert.equal(result.stable,true);
  assert.equal(result.canGuideMovement,false);
});

test('rejects missing or excessive minimap rotation estimates during calibration',()=>{
  const missing=validateCalibrationRotationStability([
    {available:true,rotationDegrees:0,fromCapturedAtMs:100,toCapturedAtMs:200},
    {available:false,fromCapturedAtMs:200,toCapturedAtMs:300}
  ]);
  assert.equal(missing.available,false);
  assert.equal(missing.stable,false);
  const rotated=validateCalibrationRotationStability([
    {available:true,rotationDegrees:1.2,fromCapturedAtMs:100,toCapturedAtMs:200},
    {available:true,rotationDegrees:0,fromCapturedAtMs:200,toCapturedAtMs:300}
  ]);
  assert.equal(rotated.available,true);
  assert.equal(rotated.stable,false);
});


test('rejects calibration rotation estimates with a timestamp gap or ambiguous result',()=>{
 const gap=validateCalibrationRotationStability([
  {available:true,rotationDegrees:0.1,fromCapturedAtMs:100,toCapturedAtMs:200},
  {available:true,rotationDegrees:0.1,fromCapturedAtMs:201,toCapturedAtMs:300}
 ]);
 assert.equal(gap.available,false);
 assert.equal(gap.stable,false);
 const ambiguous=validateCalibrationRotationStability([
  {available:true,ambiguous:true,rotationDegrees:0.1,fromCapturedAtMs:100,toCapturedAtMs:200},
  {available:true,rotationDegrees:0.1,fromCapturedAtMs:200,toCapturedAtMs:300}
 ]);
 assert.equal(ambiguous.available,false);
 assert.equal(ambiguous.stable,false);
});

test('converts full-screen taps into minimap-local normalized coordinates', () => {
  assert.deepEqual(
    normalizePointWithinRect({x:0.875,y:0.17},{left:0.78,top:0.06,right:0.97,bottom:0.28}),
    {x:0.5,y:0.5}
  );
});

test('rejects points outside the calibrated minimap rectangle', () => {
  assert.throws(
    () => normalizePointWithinRect({x:0.5,y:0.5},{left:0.78,top:0.06,right:0.97,bottom:0.28}),
    /خارج حدود الخريطة المصغّرة/
  );
});

test('requires all six button anchors and both corners of each zone', () => {
  const points = {};
  for (const [key] of STEPS) points[key] = { x: 0.5, y: 0.5 };
  points['movement-top-left'] = { x: 0.05, y: 0.55 };
  points['movement-bottom-right'] = { x: 0.3, y: 0.95 };
  points['camera-top-left'] = { x: 0.35, y: 0.08 };
  points['camera-bottom-right'] = { x: 0.96, y: 0.92 };
  points['minimap-top-left'] = { x: 0.78, y: 0.06 };
  points['minimap-bottom-right'] = { x: 0.97, y: 0.28 };
  const calibration = buildCalibration(points);
  assert.equal(calibration.orientation, 'landscape');
  const withAspectRatio = buildCalibration(points, 16 / 9);
  assert.equal(withAspectRatio.viewportAspectRatio, 16 / 9);
  assert.equal(calibration.controls.attack.x, 0.5);
  assert.deepEqual(calibration.zones.minimap, {
    left: 0.78, top: 0.06, right: 0.97, bottom: 0.28
  });
  assert.deepEqual(calibration.zones.movement, {
    left: 0.05, top: 0.55, right: 0.3, bottom: 0.95
  });
});

test('rejects reversed or incomplete zone corners', () => {
  const points = {};
  for (const [key] of STEPS) points[key] = { x: 0.5, y: 0.5 };
  points['movement-top-left'] = { x: 0.6, y: 0.6 };
  points['movement-bottom-right'] = { x: 0.4, y: 0.4 };
  assert.throws(() => buildCalibration(points), /حدود منطقة movement غير صالحة/);
  delete points.attack;
  assert.throws(() => buildCalibration(points), /لم يتم تحديد جميع الأزرار/);
});

test('stores explicit map identity and rejects partial identity', () => {
  const points = {};
  for (const [key] of STEPS) points[key] = { x: 0.5, y: 0.5 };
  points['movement-top-left'] = { x: 0.05, y: 0.55 };
  points['movement-bottom-right'] = { x: 0.3, y: 0.95 };
  points['camera-top-left'] = { x: 0.35, y: 0.08 };
  points['camera-bottom-right'] = { x: 0.96, y: 0.92 };
  points['minimap-top-left'] = { x: 0.78, y: 0.06 };
  points['minimap-bottom-right'] = { x: 0.97, y: 0.28 };
  const calibration = buildCalibration(points, 16 / 9, {
    mapId: 'teyvat-main', region: 'Mondstadt', floor: 'Ground'
  });
  assert.deepEqual(calibration.mapIdentity, {
    mapId: 'teyvat-main', region: 'Mondstadt', floor: 'Ground'
  });
  assert.throws(() => buildCalibration(points, 16 / 9, {
    mapId: 'teyvat-main', region: '', floor: 'Ground'
  }), /إدخال المعرّف والمنطقة والطابق جميعاً/);
});

test('stores only explicit normalized player and enemy health bar regions', () => {
  const points = {};
  for (const [key] of STEPS) points[key] = { x: 0.5, y: 0.5 };
  points['movement-top-left'] = { x: 0.05, y: 0.55 };
  points['movement-bottom-right'] = { x: 0.3, y: 0.95 };
  points['camera-top-left'] = { x: 0.35, y: 0.08 };
  points['camera-bottom-right'] = { x: 0.96, y: 0.92 };
  points['minimap-top-left'] = { x: 0.78, y: 0.06 };
  points['minimap-bottom-right'] = { x: 0.97, y: 0.28 };
  const bars = [
    { role:'player',left:0.1,top:0.1,right:0.4,bottom:0.12 },
    { role:'enemy',left:0.3,top:0.2,right:0.7,bottom:0.22 }
  ];
  const calibration = buildCalibration(points,16/9,undefined,bars);
  assert.deepEqual(calibration.healthBars,bars);
  assert.deepEqual(buildCalibration(points).healthBars,[]);
  assert.throws(()=>buildCalibration(points,16/9,undefined,[{...bars[0],right:1.2}]),/منطقة شريط الصحة غير صالحة/);
  assert.throws(()=>buildCalibration(points,16/9,undefined,[bars[0],bars[0]]),/لا تكرر نوع شريط الصحة/);
  assert.throws(()=>buildCalibration(points,16/9,undefined,[...bars,bars[0]]),/يمكن معايرة شريطين فقط/);
});

test('exposes explicit health bar calibration without changing existing touch calibration steps', () => {
  const fs=require('node:fs');
  const ui=fs.readFileSync(require.resolve('../core/genshin-calibration-ui'),'utf8');
  assert.equal(STEPS.length,12);
  assert.ok(ui.includes('data-health-bars-json'));
  assert.ok(ui.includes('healthBars:normalizedHealthBars'));
  assert.ok(ui.includes('إحداثيات نسبية من 0 إلى 1'));
});

test('builds world transform only from explicit matching identity and four verified anchors', () => {
  const { buildWorldTransform } = require('../core/genshin-calibration-ui');
  const { calibrateWorldTransform } = require('../core/genshin-minimap-observation');
  const anchors = [
    { minimap:{x:0,y:0}, world:{x:0,y:0}, provenance:{kind:'user_confirmed_reference',referenceId:'ref-a',confirmedByUser:true,confirmedAtMs:9000} },
    { minimap:{x:1,y:0}, world:{x:100,y:0}, provenance:{kind:'user_confirmed_reference',referenceId:'ref-b',confirmedByUser:true,confirmedAtMs:9000} },
    { minimap:{x:0,y:1}, world:{x:0,y:100}, provenance:{kind:'user_confirmed_reference',referenceId:'ref-c',confirmedByUser:true,confirmedAtMs:9000} },
    { minimap:{x:1,y:1}, world:{x:100,y:100}, provenance:{kind:'user_confirmed_reference',referenceId:'ref-d',confirmedByUser:true,confirmedAtMs:9000} }
  ];
  const identity = { mapId:'map-test', region:'Mondstadt', floor:'Ground' };
  const transform = buildWorldTransform(anchors,identity,{calibrateWorldTransform});
  assert.equal(transform.mapId,'map-test');
  assert.equal(transform.anchorCount,4);
  assert.throws(() => buildWorldTransform(anchors,{...identity,floor:''},{calibrateWorldTransform}),/هوية الخريطة غير مكتملة/);
  assert.throws(() => buildWorldTransform(anchors.slice(0,3),identity,{calibrateWorldTransform}),/أربع نقاط/);
  assert.throws(() => buildWorldTransform(anchors,identity,{}),/غير متاح/);
});

test('offers OCR region suggestion but requires a separate explicit confirmation and leaves floor manual',()=>{
  const fs=require('node:fs');
  const ui=fs.readFileSync(require.resolve('../core/genshin-calibration-ui'),'utf8');
  assert.ok(ui.includes('data-suggest-map-identity'));
  assert.ok(ui.includes('data-apply-map-identity disabled'));
  assert.ok(ui.includes('confirmRegionSuggestion'));
  assert.ok(ui.includes("overlay.querySelector('[data-map-floor]').value"));
  assert.ok(ui.includes('أدخل الطابق بنفسك؛ لم يتم تغييره'));
});

test('offers imported-catalog OCR floor suggestion with a separate confirmation action',()=>{
  const fs=require('node:fs');
  const ui=fs.readFileSync(require.resolve('../core/genshin-calibration-ui'),'utf8');
  assert.ok(ui.includes('data-suggest-map-floor'));
  assert.ok(ui.includes('data-apply-map-floor disabled'));
  assert.ok(ui.includes('getGenshinCatalogFloorCandidates'));
  assert.ok(ui.includes('confirmFloorSuggestion'));
  assert.ok(ui.includes('لم يتم تحليل الطابق'));
});

test('captures three strictly newer stable frames before suggesting map identity',()=>{
  const fs=require('node:fs');
  const ui=fs.readFileSync(require.resolve('../core/genshin-calibration-ui'),'utf8');
  assert.ok(ui.includes('captureIdentityOcrFrames'));
  assert.ok(ui.includes('current <= previous'));
  assert.ok(ui.includes('afterOcr < capturedAtMs'));
  assert.ok(ui.includes('Number(ocr && ocr.capturedAtMs)'));
  assert.ok(ui.includes('frames.push({ocr,capturedAtMs}'));
  assert.ok(ui.includes('analyzeIdentitySequence'));
  assert.ok(ui.includes('اقتراح OCR ثابت عبر'));
  assert.ok(ui.includes('اقتراح الطابق ثابت عبر'));
});


test('world calibration UI reviews each reference and requires an explicit checkbox for every anchor',()=>{
  const fs=require('node:fs');
  const ui=fs.readFileSync(require.resolve('../core/genshin-calibration-ui'),'utf8');
  assert.ok(ui.includes('data-review-world-anchors'));
  assert.ok(ui.includes('data-world-anchor-review'));
  assert.ok(ui.includes('input.dataset.anchorIndex=String(index)'));
  assert.ok(ui.includes('checks.some(input=>!input.checked)'));
  assert.ok(ui.includes("kind:'user_confirmed_reference'"));
  assert.ok(ui.includes('confirmedByUser:true,confirmedAtMs:Date.now()'));
  assert.ok(ui.includes('if(!reviewedWorldAnchors)'));
  assert.ok(ui.includes('calibrateWorldButton.disabled=true'));
});


test('requires imported catalog identity and coordinates before reviewing calibration anchor sources',()=>{
  const fs=require('node:fs');
  const ui=fs.readFileSync(require.resolve('../core/genshin-calibration-ui'),'utf8');
  assert.ok(ui.includes('window.matchGenshinCalibrationAnchorsToCatalog'));
  assert.ok(ui.includes('sourceCheck.available!==true'));
  assert.ok(ui.includes('sourceCheck.matches?.length!==anchors.length'));
  assert.ok(ui.includes('مطابق للفهرس المستورد'));
  assert.ok(ui.includes("source:'imported_genshin_map_catalog'"));
  assert.ok(ui.includes('sourceVerified:true'));
});


test('guards overlapping marker analysis and invalidates stale catalog comparisons',()=>{
 const fs=require('node:fs');
 const source=fs.readFileSync(require.resolve('../core/genshin-calibration-ui'),'utf8');
 assert.ok(source.includes('let markerAnalysisInFlight = false;'));
 assert.ok(source.includes('if(markerAnalysisInFlight)return;'));
 assert.ok(source.includes('markerAnalysisInFlight=true;'));
 assert.ok(source.includes('markerAnalysisInFlight=false; analyzeButton.disabled = false;'));
 assert.ok(source.includes('let catalogComparisonInFlight = false;'));
 assert.ok(source.includes('if(catalogComparisonInFlight)return;'));
 assert.ok(source.includes('comparisonGenerationAtStart!==mapIdentityGeneration||trackingResultAtStart!==latestTrackingResult'));
 assert.ok(source.includes('compareCatalogButton.disabled=currentTracks.length===0;'));
});


test('enables catalog comparison only for tracks persistent across every captured frame',()=>{
 const fs=require('node:fs');
 const source=fs.readFileSync(require.resolve('../core/genshin-calibration-ui'),'utf8');
 assert.ok(source.includes("track.status === 'persistent' &&\n                track.framesObserved === result.multiCandidateTracking.framesObserved &&\n                track.lastFrameIndex === result.frameCount-1"));
 assert.ok(source.includes("track.status === 'persistent' &&\n                track.framesObserved === latestTrackingResult.multiCandidateTracking.framesObserved &&\n                track.lastFrameIndex === latestTrackingResult.frameCount-1"));
 assert.ok(source.includes('المسارات المستعادة بعد فجوة أو المتقطعة أو العابرة مستبعدة من المقارنة.'));
 assert.ok(source.includes('لن تُقارن المسارات المتقطعة أو العابرة.'));
});

test('invalidates pending minimap work when the calibration session closes',()=>{
 const fs=require('node:fs');
 const source=fs.readFileSync(require.resolve('../core/genshin-calibration-ui'),'utf8');
 assert.ok(source.includes('let calibrationSessionGeneration = 0;'));
 assert.ok(source.includes('let calibrationSessionClosed = true;'));
 assert.ok(source.includes('calibrationSessionClosed = true;'));
 assert.ok(source.includes('calibrationSessionGeneration++;'));
 assert.ok(source.includes('sessionGenerationAtAnalysisStart!==calibrationSessionGeneration'));
 assert.ok(source.includes('sessionGenerationAtStart!==calibrationSessionGeneration'));
 assert.ok(source.includes('sessionGenerationAtConfirmationStart!==calibrationSessionGeneration'));
 assert.ok(source.includes('if(!calibrationSessionClosed&&sessionGenerationAtAnalysisStart===calibrationSessionGeneration)'));
 assert.ok(source.includes('if(!calibrationSessionClosed&&sessionGenerationAtStart===calibrationSessionGeneration)'));
});


test('ignores late OCR, floor lookup, anchor review, and calibration capture results after close',()=>{
 const fs=require('node:fs');
 const source=fs.readFileSync(require.resolve('../core/genshin-calibration-ui'),'utf8');
 assert.ok(source.includes('const ensureSession=()=>{if(!isCalibrationSessionCurrent(sessionGenerationAtCaptureStart))'));
 assert.ok(source.includes('if(!isCalibrationSessionCurrent(sessionGenerationAtSuggestionStart))return;'));
 assert.ok(source.includes('if(!isCalibrationSessionCurrent(sessionGenerationAtFloorStart))return;'));
 assert.ok(source.includes('if(!isCalibrationSessionCurrent(sessionGenerationAtReviewStart))return;'));
 assert.ok(source.includes('if(!isCalibrationSessionCurrent(sessionGenerationAtCaptureStart)&&'));
 assert.ok(source.includes('ensureStabilitySession();'));
 assert.ok(source.includes('captureGenerationAtStabilityStart!==calibrationCaptureGeneration'));
 assert.ok(source.includes('if(isCalibrationSessionCurrent(sessionGenerationAtReviewStart))'));
});


test('invalidates pending OCR identity suggestions when map identity changes',()=>{
 const fs=require('node:fs');
 const source=fs.readFileSync(require.resolve('../core/genshin-calibration-ui'),'utf8');
 assert.ok(source.includes('pendingRegionSuggestion=null;\n        pendingFloorSuggestion=null;'));
 assert.ok(source.includes('const suggestionStillCurrent=()=>isCalibrationSessionCurrent(sessionGenerationAtSuggestionStart)&&identityGenerationAtSuggestionStart===mapIdentityGeneration&&sameTrackingIdentity(identityAtSuggestionStart,readTrackingIdentity());'));
 assert.ok(source.includes('const floorSuggestionStillCurrent=()=>isCalibrationSessionCurrent(sessionGenerationAtFloorStart)&&identityGenerationAtFloorStart===mapIdentityGeneration&&sameTrackingIdentity(identityAtFloorStart,readTrackingIdentity());'));
 assert.ok(source.includes('if(!suggestionStillCurrent())return;'));
 assert.ok(source.includes('if(!floorSuggestionStillCurrent())return;'));
 assert.ok(source.includes('applyIdentityButton.disabled=true;\n        applyFloorButton.disabled=true;'));
});


test('guards calibration persistence against closed sessions and changed map identity or viewport',()=>{
 const fs=require('node:fs');
 const source=fs.readFileSync(require.resolve('../core/genshin-calibration-ui'),'utf8');
 const start=source.indexOf("overlay.querySelector('[data-save]').onclick");
 const end=source.indexOf("      renderStep();",start);
 const handler=source.slice(start,end);
 assert.ok(handler.includes('const saveSessionGeneration=calibrationSessionGeneration;'));
 assert.ok(handler.includes('const saveIdentity=readTrackingIdentity();'));
 assert.ok(handler.includes('const saveViewport=readCalibrationViewportSignature();'));
 assert.ok(handler.includes('isCalibrationSessionCurrent(saveSessionGeneration)'));
 assert.ok(handler.includes('sameTrackingIdentity(saveIdentity,readTrackingIdentity())'));
 assert.ok(handler.includes('sameCalibrationViewport(saveViewport,readCalibrationViewportSignature())'));
 assert.ok(handler.indexOf('if(!saveStillCurrent())')<handler.indexOf('localStorage.setItem(STORAGE_KEY'));
 assert.ok(handler.includes('لم يتم حفظ بيانات قديمة'));
});

test('requires current session and exact map identity before applying OCR region or floor suggestions',()=>{
 const fs=require('node:fs');
 const source=fs.readFileSync(require.resolve('../core/genshin-calibration-ui'),'utf8');
 assert.ok(source.includes('let pendingRegionSuggestionContext = null;'));
 assert.ok(source.includes('let pendingFloorSuggestionContext = null;'));
 assert.ok(source.includes('pendingRegionSuggestionContext={sessionGeneration:sessionGenerationAtSuggestionStart,identityGeneration:identityGenerationAtSuggestionStart,identity:identityAtSuggestionStart};'));
 assert.ok(source.includes('pendingFloorSuggestionContext={sessionGeneration:sessionGenerationAtFloorStart,identityGeneration:identityGenerationAtFloorStart,identity:identityAtFloorStart};'));
 assert.ok(source.includes('if(!context||!isCalibrationSessionCurrent(context.sessionGeneration)||context.identityGeneration!==mapIdentityGeneration||!sameTrackingIdentity(context.identity,readTrackingIdentity()))'));
 assert.ok(source.includes('انتهت صلاحية اقتراح المنطقة؛ أعد قراءة الإطارات الثلاثة.'));
 assert.ok(source.includes('انتهت صلاحية اقتراح الطابق؛ أعد قراءة الإطارات الثلاثة.'));
 assert.ok(source.includes('pendingRegionSuggestionContext=null;'));
 assert.ok(source.includes('pendingFloorSuggestionContext=null;'));
});

test('binds each identity OCR result to its exact frame and requires per-frame map identity',()=>{
 const fs=require('node:fs');
 const source=fs.readFileSync(require.resolve('../core/genshin-calibration-ui'),'utf8');
 assert.ok(source.includes('const requestedFrameCapturedAtMs=current;'));
 assert.ok(source.includes('capturedAtMs !== requestedFrameCapturedAtMs'));
 assert.ok(source.includes('requireRegionEveryFrame:true'));
 assert.ok(source.includes('requireFloorEveryFrame:true'));
});


test('times out stalled OCR and catalog requests so the shared capture lock can be released',async()=>{
 const {awaitWithTimeout}=require('../core/genshin-calibration-ui');
 await assert.rejects(
  awaitWithTimeout(new Promise(()=>{}),10,'OCR timeout'),
  /OCR timeout/
 );
 assert.equal(await awaitWithTimeout(Promise.resolve('ready'),100,'unexpected timeout'),'ready');
 await assert.rejects(
  awaitWithTimeout(Promise.resolve('late'),0,'invalid timeout'),
  /مدة المهلة/
 );
});

test('serializes region and floor OCR frame capture requests',()=>{
 const fs=require('node:fs');
 const source=fs.readFileSync(require.resolve('../core/genshin-calibration-ui'),'utf8');
 assert.ok(source.includes('let identityOcrCaptureInFlight=false;'));
 assert.ok(source.includes('if(identityOcrCaptureInFlight)'));
 assert.ok(source.includes('identityOcrCaptureInFlight=true;'));
 assert.ok(source.includes('return await captureIdentityOcrFramesUnlocked();'));
 assert.ok(source.includes('identityOcrCaptureInFlight=false;'));
 assert.ok(source.includes("suggestIdentityButton.disabled=true;"));
 assert.ok(source.includes("suggestFloorButton.disabled=true;"));
});


test('captures user-entered manual movement reference endpoints without issuing game input',()=>{
 const fs=require('node:fs');
 const ui=fs.readFileSync(require.resolve('../core/genshin-calibration-ui'),'utf8');
 assert.ok(ui.includes('data-movement-start-x'));
 assert.ok(ui.includes('data-movement-start-y'));
 assert.ok(ui.includes('data-movement-end-x'));
 assert.ok(ui.includes('data-movement-end-y'));
 assert.ok(ui.includes("kind:'user_guided_manual_movement'"));
 assert.ok(ui.includes("coordinateSource:'user_entered_from_world_map'"));
 assert.ok(ui.includes('onMovementReference(reference)'));
 assert.ok(ui.includes("bridge.latestFrameCapturedAtMs!=='function'"));
 assert.ok(ui.includes('const startedAtMs=Number(bridge.latestFrameCapturedAtMs())'));
 assert.ok(ui.includes('const endedAtMs=Number(bridge.latestFrameCapturedAtMs())'));
 assert.equal(ui.includes('performance.now()'),false);
 assert.ok(ui.includes('movementReferenceStart=null;'));
 assert.ok(ui.includes('movementEndButton.disabled=true;'));
 assert.ok(ui.includes('لا تثبت اتجاه مواجهة الشخصية ولا تسمح بالحركة'));
 assert.equal(ui.includes('executeGameAction('),false);
});


test('connects the manual movement reference to the heading diagnostic without enabling movement',()=>{
 const fs=require('node:fs');
 const html=fs.readFileSync(require.resolve('../index.html'),'utf8');
 assert.ok(html.includes('api.assessUserGuidedHeadingReference'));
 assert.ok(html.includes('window.assessLatestGenshinManualMovementReference'));
 assert.ok(html.includes('api.assessWorldHeadingCandidate'));
 assert.ok(html.includes('manualMovementHeadingAssessment'));
 assert.ok(html.includes('manualMovementHeadingAssessment'));
 assert.ok(html.includes('window.latestGenshinManualMovementReference'));
 assert.ok(html.includes('لا تثبت اتجاه المواجهة أو تسمح بالحركة'));
});


test('labels marker confirmation as a user-attested candidate, not verified identity',()=>{
 const fs=require('node:fs');
 const ui=fs.readFileSync(require.resolve('../core/genshin-calibration-ui'),'utf8');
 assert.ok(ui.includes('وضع علامة مرشح اللاعب (تأكيد يدوي)'));
 assert.ok(ui.includes('لم يتم التحقق آلياً من الهوية أو الاتجاه'));
});


test('shows same-frame detector corroboration as supporting evidence without verifying player identity',()=>{
 const fs=require('node:fs');
 const source=fs.readFileSync(require.resolve('../core/genshin-calibration-ui'),'utf8');
 assert.match(source,/detectorCorroborationSummary/);
 assert.match(source,/توافق كاشفي السطوع واللون/);
 assert.match(source,/هذا التوافق لا يثبت أن العلامة هي مؤشر اللاعب/);
 assert.match(source,/detectorCorroboration\.filter\(item => item\?\.available === true && item\.corroborated === true\)/);
});


test('passes only the latest same-frame detector corroboration from calibration into the projection provider',()=>{
 const fs=require('node:fs');
 const ui=fs.readFileSync(require.resolve('../core/genshin-calibration-ui'),'utf8');
 const html=fs.readFileSync(require.resolve('../index.html'),'utf8');
 assert.ok(ui.includes('latestTrackingResult.detectorCorroboration'));
 assert.ok(ui.includes('latestDetectorCorroboration.frameCapturedAtMs===latestTrackingResult.latestCapturedAtMs'));
 assert.ok(ui.includes('api.assessTrackedMarkerDetectorContinuity'));
 assert.ok(ui.includes('detectorCorroboration:latestTrackingResult.detectorCorroboration'));
 assert.ok(ui.includes('detectorContinuity.selectedMarkerMatch===true'));
 assert.ok(ui.includes('لم يثبت أن المرشح المختار يدوياً هو المرشح نفسه'));
 assert.ok(ui.includes('detectorCorroboration,'));
 assert.ok(html.includes('const markerCorroboration=orientationDiagnostics?.detectorCorroboration'));
 assert.ok(html.includes('markerCorroboration.frameCapturedAtMs===frameCapturedAtMs'));
 assert.ok(html.includes('markerCorroboration:sameFrameCorroboration'));
});

test('provides session-only multi-frame marker reference capture and comparison without enabling identity',()=>{
 const fs=require('node:fs');
 const ui=fs.readFileSync(require.resolve('../core/genshin-calibration-ui'),'utf8');
 assert.ok(ui.includes('data-save-marker-reference'));
 assert.ok(ui.includes('data-compare-marker-reference'));
 assert.ok(ui.includes('markerReferenceFrames=Object.freeze(samples.map'));
 assert.ok(ui.includes('assessCombinedMarkerReferenceMatch'));
 assert.ok(ui.includes('markerReferenceCandidateSequences'));
 assert.ok(ui.includes('تعذر تتبع جميع المرشحين'));
 assert.ok(ui.includes('colorDescriptor:Object.freeze'));
 assert.ok(ui.includes('أوصاف الشكل واللون غير مكتملة'));
 assert.ok(ui.includes('لا يثبت هذا التشابه هوية اللاعب'));
 assert.ok(ui.includes('markerReferenceFrames=null'));
});


test('preserves explicit user marker attestation without upgrading it to verified identity',()=>{
 const fs=require('node:fs');
 const ui=fs.readFileSync(require.resolve('../core/genshin-calibration-ui'),'utf8');
 assert.ok(ui.includes("status:'user_attested_candidate'"));
 assert.ok(ui.includes("confirmedBy:confirmed.confirmedBy"));
 assert.ok(ui.includes("automatedVerification:false"));
 assert.ok(ui.includes("playerIdentityVerified:false"));
 assert.ok(ui.includes("canGuideMovement:false"));
 assert.ok(ui.includes("onObservation({...observation,playerIdentityAttestation,orientationDiagnostics})"));
});

test('binds orientation diagnostics to the exact capture generation before forwarding',()=>{
 const fs=require('node:fs');
 const ui=fs.readFileSync(require.resolve('../core/genshin-calibration-ui'),'utf8');
 const html=fs.readFileSync(require.resolve('../index.html'),'utf8');
 assert.ok(ui.includes('captureGenerationAvailable:latestTrackingResult.captureGenerationAvailable===true'));
 assert.ok(ui.includes('captureGeneration:latestTrackingResult.captureGenerationAvailable===true'));
 const start=html.indexOf('getMinimapPositionProjection:async');
 const end=html.indexOf('executeGameAction:sessionProvider.executeGameAction',start);
 const handoff=html.slice(start,end);
 assert.ok(handoff.includes('diagnostics.captureGenerationAvailable===true'));
 assert.ok(handoff.includes('Number.isSafeInteger(diagnostics.captureGeneration)'));
 assert.ok(handoff.includes('diagnostics.captureGeneration===captureGeneration'));
});

test('forwards user marker attestation only for the same frame and confirmed map identity',()=>{
 const fs=require('node:fs');
 const html=fs.readFileSync(require.resolve('../index.html'),'utf8');
 const start=html.indexOf('getMinimapPositionProjection:async');
 const end=html.indexOf('executeGameAction:sessionProvider.executeGameAction',start);
 const handoff=html.slice(start,end);
 assert.ok(handoff.includes('attestation.frameCapturedAtMs===frameCapturedAtMs'));
 assert.ok(handoff.includes('attestation.captureGenerationAvailable===true'));
 assert.ok(handoff.includes('Number.isSafeInteger(attestation.captureGeneration)'));
 assert.ok(handoff.includes('attestation.captureGeneration===captureGeneration'));
 assert.ok(handoff.includes('attestation.mapIdentity?.mapId===mapIdentity.mapId'));
 assert.ok(handoff.includes('attestation.mapIdentity?.region===mapIdentity.region'));
 assert.ok(handoff.includes('attestation.mapIdentity?.floor===mapIdentity.floor'));
 assert.ok(handoff.includes("attestation.status==='user_attested_candidate'"));
 assert.ok(handoff.includes('automatedVerification:false'));
 assert.ok(handoff.includes('playerIdentityVerified:false'));
 assert.ok(handoff.includes('canGuideMovement:false'));
 assert.ok(handoff.includes('playerIdentityAttestation:sameFrameAttestation'));
});

test('clears stale marker diagnostics as soon as a new analysis invalidates the previous result',()=>{
 const fs=require('node:fs');
 const ui=fs.readFileSync(require.resolve('../core/genshin-calibration-ui'),'utf8');
 assert.ok(ui.includes("latestTrackingResult = null;\n        trackingIdentitySnapshot = null;\n        confirmButton.disabled = true;\n        const diagnosticsAtAnalysisStart=overlay.querySelector('[data-marker-diagnostics]');"));
 assert.ok(ui.includes("diagnosticsAtAnalysisStart.textContent='بدأ تحليل جديد؛ أُبطلت نتائج التحليل السابق وتنتظر هذه اللوحة نتائج الإطارات الحالية.'"));
});


test('does not create a second calibration overlay when the current session is already open',()=>{
 const fs=require('node:fs');
 const source=fs.readFileSync(require.resolve('../core/genshin-calibration-ui'),'utf8');
 assert.ok(source.includes('function open() {\n      if (!calibrationSessionClosed && overlay) return true;'));
});


test('clears prior minimap observation and manual movement reference when a new calibration session opens',()=>{
 const fs=require('node:fs');
 const html=fs.readFileSync(require.resolve('../index.html'),'utf8');
 assert.ok(html.includes('window.openGenshinCalibration=()=>{confirmedCurrentGenshinMapIdentity=null;window.latestGenshinWorldTransform=null;window.latestGenshinWorldAnchors=null;window.latestGenshinMinimapObservation=null;window.latestGenshinManualMovementReference=null;window.renderGenshinPositionProjection&&window.renderGenshinPositionProjection();return genshinCalibrationUi.open();};'));
});


test('removes invalid saved world anchors when transform reconstruction fails',()=>{
 const fs=require('node:fs');
 const html=fs.readFileSync(require.resolve('../index.html'),'utf8');
 const start=html.indexOf('const saved=JSON.parse(localStorage.getItem(\'game-mind-genshin-world-anchors-v1\')');
 const end=html.indexOf("if(!observation)return",start);
 const restore=html.slice(start,end);
 assert.ok(restore.includes("catch(error){\n            try{localStorage.removeItem('game-mind-genshin-world-anchors-v1');}catch(_){}"));
 assert.ok(restore.includes('window.latestGenshinWorldTransform=null;'));
 assert.ok(restore.includes('window.latestGenshinWorldAnchors=null;'));
});

test('rejects marker confirmation when capture generation differs from the analyzed frame group',()=>{
 const fs=require('node:fs');
 const ui=fs.readFileSync(require.resolve('../core/genshin-calibration-ui'),'utf8');
 const capture=fs.readFileSync(require.resolve('../core/genshin-minimap-capture'),'utf8');
 assert.ok(capture.includes('captureGenerationAvailable:captureGenerationMode===true'));
 assert.ok(capture.includes('captureGeneration:captureGenerationMode===true?captureGeneration:null'));
 assert.ok(ui.includes('analyzedGenerationAvailable=latestTrackingResult.captureGenerationAvailable===true'));
 assert.ok(ui.includes('currentGenerationAvailable=currentSnapshot.captureGeneration!==undefined'));
 assert.ok(ui.includes('latestTrackingResult.captureGeneration!==currentSnapshot.captureGeneration'));
 assert.ok(ui.includes('تغيّرت جلسة التقاط الشاشة منذ تحليل المؤشر'));
});

test('binds marker reference comparison to the same Android capture generation',()=>{
  const ui=fs.readFileSync(path.join(__dirname,'..','core','genshin-calibration-ui.js'),'utf8');
  assert.ok(ui.includes('let markerReferenceCaptureGeneration = null;'));
  assert.ok(ui.includes('markerReferenceCaptureGeneration=latestTrackingResult.captureGeneration;'));
  assert.ok(ui.includes('latestTrackingResult.captureGeneration!==markerReferenceCaptureGeneration'));
  assert.ok(ui.includes('result.captureGeneration!==markerReferenceCaptureGeneration'));
  assert.ok(ui.includes('markerReferenceCaptureGeneration=null;'));
  assert.ok(ui.includes('result.captureGenerationAvailable===true'));
});
