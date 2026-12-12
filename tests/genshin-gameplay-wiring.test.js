'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const calibrationUi = fs.readFileSync(path.join(__dirname, '..', 'core/genshin-calibration-ui.js'), 'utf8');

test('player marker confirmation requires the exact analyzed frame and image content', () => {
  const start = calibrationUi.indexOf('confirmButton.onclick = async () =>');
  const end = calibrationUi.indexOf("overlay.querySelector('[data-save]').onclick", start);
  const block = calibrationUi.slice(start, end);
  assert.ok(start >= 0 && end > start);
  assert.match(block, /await getFrameSnapshot\(\)/);
  assert.match(block, /currentFrameTime !== markerFrameTime/);
  assert.match(block, /currentSnapshot\.dataUrl !== latestTrackingResult\.previewDataUrl/);
  assert.ok(block.indexOf('confirmTrackedPlayerMarker') > block.indexOf('currentSnapshot.dataUrl !== latestTrackingResult.previewDataUrl'));
  assert.match(block, /تغيّر إطار الشاشة منذ التحليل/);
});



test('manual player-marker confirmation never promotes visual candidate into verified identity', () => {
  const source = fs.readFileSync(
    path.join(__dirname, '..', 'core/genshin-minimap-observation.js'),
    'utf8'
  );
  const start = source.indexOf('function confirmTrackedPlayerMarker(');
  const end = source.indexOf('function solve3(', start);
  const block = source.slice(start, end);
  assert.ok(start >= 0 && end > start);
  assert.match(block, /userConfirmed!==true/);
  assert.match(block, /playerIdentityVerified:false/);
  assert.match(block, /userConfirmedCandidate:true/);
  assert.match(block, /canGuideMovement:false/);
  assert.match(block, /لا يثبت اتجاه المواجهة أو يسمح بتوجيه الحركة/);
});

test('minimap tracking and confirmation remain bound to the map identity used at analysis start', () => {
  const start = calibrationUi.indexOf('const readTrackingIdentity = () =>');
  const end = calibrationUi.indexOf('const compareCatalogButton', start);
  const state = calibrationUi.slice(start, end);
  assert.ok(start >= 0 && end > start);
  assert.match(state, /trackingIdentitySnapshot = null/);
  assert.match(state, /mapId:overlay\.querySelector\('\[data-map-id\]'\)\.value\.trim\(\)/);
  assert.match(state, /region:overlay\.querySelector\('\[data-map-region\]'\)\.value\.trim\(\)/);
  assert.match(state, /floor:overlay\.querySelector\('\[data-map-floor\]'\)\.value\.trim\(\)/);
  const analyzeStart = calibrationUi.indexOf('analyzeButton.onclick = async () =>');
  const confirmStart = calibrationUi.indexOf('confirmButton.onclick = async () =>');
  const saveStart = calibrationUi.indexOf("overlay.querySelector('[data-save]').onclick", confirmStart);
  const analyze = calibrationUi.slice(analyzeStart, confirmStart);
  const confirm = calibrationUi.slice(confirmStart, saveStart);
  assert.ok(analyze.includes('const identityAtAnalysisStart = readTrackingIdentity()'));
  assert.ok(analyze.includes('sameTrackingIdentity(identityAtAnalysisStart,readTrackingIdentity())'));
  assert.ok(analyze.includes('trackingIdentitySnapshot = Object.freeze({...identityAtAnalysisStart})'));
  assert.ok(confirm.includes('sameTrackingIdentity(identity,trackingIdentitySnapshot)'));
  assert.ok(confirm.indexOf('sameTrackingIdentity(identity,trackingIdentitySnapshot)') < confirm.indexOf('confirmTrackedPlayerMarker'));
});


test('world transform is invalidated and removed from storage when map identity changes', () => {
  assert.match(calibrationUi, /const invalidateWorldTransform = \(\) => \{/);
  assert.match(calibrationUi, /onWorldTransform\(null,null\)/);
  assert.match(calibrationUi, /\['\[data-map-id\]','\[data-map-region\]','\[data-map-floor\]'\]/);
  assert.match(calibrationUi, /field\.addEventListener\('input',invalidateWorldTransform\)/);
  assert.match(calibrationUi, /field\.addEventListener\('change',invalidateWorldTransform\)/);
  assert.match(calibrationUi, /invalidateWorldTransform\(\);/);
  const callbackStart = html.indexOf('onWorldTransform:(transform,anchors)=>');
  const callbackEnd = html.indexOf('});', callbackStart);
  const callback = html.slice(callbackStart, callbackEnd);
  assert.ok(callbackStart >= 0 && callbackEnd > callbackStart);
  assert.match(callback, /window\.latestGenshinWorldTransform=transform\|\|null/);
  assert.match(callback, /localStorage\.removeItem\('game-mind-genshin-world-anchors-v1'\)/);
});

test('game arming and disarming are serialized with native gesture dispatch', () => {
  const service = fs.readFileSync(
    path.join(__dirname, '..', 'android/app/src/main/java/ai/gamemind/input/GameMindInputAccessibilityService.kt'),
    'utf8'
  );
  const armStart = service.indexOf('fun armForPackage(packageName: String): Boolean');
  const disarmStart = service.indexOf('fun disarmActiveService()');
  assert.ok(armStart >= 0 && disarmStart > armStart);
  const armBlock = service.slice(armStart, service.indexOf('fun isServiceConnected()', armStart));
  const disarmBlock = service.slice(disarmStart, service.indexOf('fun snapshotActiveGameElements()', disarmStart));
  assert.match(armBlock, /synchronized\(service\.gestureLock\)/);
  assert.ok(armBlock.indexOf('activeService !== service') < armBlock.indexOf('targetGamePackage = packageName'));
  assert.match(disarmBlock, /service\.disarm\(\)/);
  assert.doesNotMatch(disarmBlock, /targetGamePackage = null[\s\S]*service\.disarm\(\)/);
});

test('Genshin gameplay loop uses original OCR output without localization rewriting', () => {
  const start = html.indexOf('const recognizeGenshinScreen=');
  assert.notEqual(start, -1);
  const end = html.indexOf('};', start);
  assert.notEqual(end, -1);
  const recognizer = html.slice(start, end + 2);
  assert.match(recognizer, /ocrProvider\.recognizeLatestFrame\(\)/);
  assert.doesNotMatch(recognizer, /GenshinLiveOcrTranslation|translateGenshinContent|translateOcrResult/);
});

test('Genshin planner receives map candidates only through the bounded catalog lookup', () => {
  assert.match(html,/getObjectiveMapCandidates:async \({goal,visibleText}\)=>/);
  assert.match(html,/findGenshinObjectiveMapCandidates/);
  assert.match(html,/lookup\({goal,visibleText,limit:10}\)/);
});

test('waypoint position assessment requires the optional verified Android map-position bridge', () => {
  assert.match(html,/getVerifiedPlayerMapPosition\(\)/);
  assert.match(html,/assessGenshinWaypointFromPlayerPosition/);
  assert.match(html,/positionAssessment:/);
  assert.match(html,/canGuideMovement:false/);
});

test('Genshin goal completion requires fresh OCR and stable active-game accessibility evidence', () => {
  const connect = html.indexOf('gameplayAgent=GameMindAgentRuntime.createGameMindAgentRuntime({');
  const end = html.indexOf('const genshinAdapter=gameplayAgent.getAdapter()', connect);
  const verify = html.slice(connect, end);
  assert.ok(connect >= 0 && end > connect);
  assert.match(verify, /verifyGoalCompletion:async \({goal,observation}\)=>/);
  assert.match(verify, /capturedAtBefore<=observation\.frameCapturedAtMs/);
  assert.match(verify, /getVisibleAccessibilityElements\(\)/);
  assert.match(verify, /extractVisibleAccessibilityText\(accessibilityBefore\)/);
  assert.match(verify, /accessibilityBefore!==accessibilityAfter/);
  assert.match(verify, /hasExplicitGoalCompletionEvidence\(goal,combinedEvidence\)/);
});

test('Genshin gameplay adapter advertises vision-gated movement and camera capabilities', () => {
  assert.match(html, /id:"genshin\.gameplay"/);
  assert.match(html, /"local-vision","calibrated-movement","camera-control","calibrated-interact"/);
});


test('Genshin gameplay requires and forwards an explicit session objective', () => {
  assert.match(html, /id="genshinAgentGoal"/);
  assert.match(html, /goal:document\.getElementById\('genshinAgentGoal'\)\?\.value\.trim\(\)\|\|''/);
  assert.match(html, /if\(!goal\)throw new Error\('اكتب هدف جلسة Genshin Impact أولاً'\)/);
  assert.match(html, /لا يُعدّ ذلك دليلاً تلقائياً على اكتماله/);
});


test('switching the selected game stops the previous agent and disarms old input', () => {
  const activity = fs.readFileSync(path.join(__dirname, '..', 'android/app/src/main/java/ai/gamemind/MainActivity.kt'), 'utf8');
  const picker = activity.indexOf('.setItems(labels) { _, index ->');
  const next = activity.indexOf('.setNegativeButton', picker);
  assert.ok(picker >= 0 && next > picker);
  const selection = activity.slice(picker, next);
  assert.ok(selection.includes('window.stopGameMindAgent && window.stopGameMindAgent()'));
  assert.ok(selection.indexOf('disarmActiveService()') < selection.indexOf('window.stopGameMindAgent'));
  assert.ok(selection.includes('cancelPendingAgentStart()'));
});


test('native input is revoked before asynchronous JS agent shutdown on stop, game switch, and destroy', () => {
  const activity = fs.readFileSync(path.join(__dirname, '..', 'android/app/src/main/java/ai/gamemind/MainActivity.kt'), 'utf8');
  const stopButton = activity.indexOf('val stopAgentButton');
  const stopInputButton = activity.indexOf('val stopInputButton', stopButton);
  const gamePicker = activity.indexOf('private fun showGamePicker()');
  const onDestroy = activity.indexOf('override fun onDestroy()');
  assert.ok(stopButton >= 0 && stopInputButton > stopButton && gamePicker > stopInputButton && onDestroy > gamePicker);

  const stopBlock = activity.slice(stopButton, stopInputButton);
  const inputBlock = activity.slice(stopInputButton, gamePicker);
  const switchBlock = activity.slice(activity.indexOf('.setItems(labels)', gamePicker), activity.indexOf('.setNegativeButton', gamePicker));
  const destroyBlock = activity.slice(onDestroy);

  for (const block of [stopBlock, inputBlock, switchBlock, destroyBlock]) {
    const disarm = block.indexOf('GameMindInputAccessibilityService.disarmActiveService()');
    const shutdown = block.indexOf('window.stopGameMindAgent && window.stopGameMindAgent()');
    assert.ok(disarm >= 0 && shutdown > disarm);
  }
});


test('accessibility input rejects overlapping gestures until Android completes or cancels the active gesture', () => {
  const service = fs.readFileSync(path.join(__dirname, '..', 'android/app/src/main/java/ai/gamemind/input/GameMindInputAccessibilityService.kt'), 'utf8');
  assert.ok(service.includes('gestureInFlight.compareAndSet(false, true)'));
  assert.ok(service.includes('override fun onCompleted(gestureDescription: GestureDescription?)'));
  assert.ok(service.includes('override fun onCancelled(gestureDescription: GestureDescription?)'));
  assert.ok(service.includes('if (!accepted) gestureInFlight.set(false)'));
  assert.ok(service.includes('} catch (_: RuntimeException) {'));
  assert.ok(service.includes('gestureInFlight.set(false)\n                false'));
  assert.ok(!service.includes('gestureInFlight.set(false)\n                throw error'));
  assert.ok(service.includes('synchronized(gestureLock)'));
});


test('disarming native input clears the selected game even when the service instance is detached', () => {
  const service = fs.readFileSync(
    path.join(__dirname, '..', 'android/app/src/main/java/ai/gamemind/input/GameMindInputAccessibilityService.kt'),
    'utf8'
  );
  const start = service.indexOf('fun disarmActiveService()');
  const end = service.indexOf('}', start);
  const block = service.slice(start, end);
  assert.ok(start >= 0 && end > start);
  assert.ok(block.indexOf('targetGamePackage = null') >= 0);
  assert.ok(block.indexOf('targetGamePackage = null') < block.indexOf('activeService?.disarm()'));
});

test('normalized tap and swipe coordinates use the current real display dimensions', () => {
  const activity = fs.readFileSync(path.join(__dirname, '..', 'android/app/src/main/java/ai/gamemind/MainActivity.kt'), 'utf8');
  const tapStart = activity.indexOf('tapDispatcher = { x, y ->');
  const swipeStart = activity.indexOf('swipeDispatcher = { startX, startY, endX, endY, duration ->');
  const tapBlock = activity.slice(tapStart, activity.indexOf('swipeDispatcher =', tapStart));
  const swipeBlock = activity.slice(swipeStart, activity.indexOf('accessibilitySnapshot =', swipeStart));
  assert.ok(tapStart >= 0 && swipeStart > tapStart);
  assert.ok(tapBlock.includes('windowManager.defaultDisplay.getRealMetrics(metrics)'));
  assert.ok(tapBlock.includes('x * (metrics.widthPixels - 1).coerceAtLeast(1)'));
  assert.ok(tapBlock.includes('y * (metrics.heightPixels - 1).coerceAtLeast(1)'));
  assert.ok(swipeBlock.includes('windowManager.defaultDisplay.getRealMetrics(metrics)'));
  assert.ok(swipeBlock.includes('startX * maxX, startY * maxY'));
  assert.ok(swipeBlock.includes('endX * maxX, endY * maxY'));
  assert.ok(swipeBlock.includes('metrics.widthPixels - 1'));
  assert.ok(swipeBlock.includes('metrics.heightPixels - 1'));
});


test('landscape calibration is unavailable to gameplay input after rotation to portrait', () => {
  const connect = html.indexOf('window.connectGameMindModel=function()');
  const connectEnd = html.indexOf('const nativeArabicTtsRequests', connect);
  const block = html.slice(connect, connectEnd);
  assert.ok(connect >= 0 && connectEnd > connect);
  assert.ok(block.includes('const currentRatio=window.innerWidth/window.innerHeight'));
  assert.ok(block.includes('Number.isFinite(calibration.viewportAspectRatio)'));
  assert.ok(block.includes('Math.abs(calibration.viewportAspectRatio-currentRatio)<=0.015'));
  assert.ok(block.includes('getCalibration:getActiveGenshinCalibration'));
  assert.ok(block.includes("if(!getActiveGenshinCalibration())throw new Error('أدر الهاتف أفقياً وأكمل معايرة Genshin أولاً')"));
  assert.equal((block.match(/if\(!getActiveGenshinCalibration\(\)\)throw new Error/g) || []).length, 2);
  assert.ok(html.includes('window.getActiveGenshinCalibration=()=>{const calibration=genshinCalibrationUi.load()'));
  assert.ok(html.includes('window.getGenshinCalibration=()=>window.getActiveGenshinCalibration()'));
  assert.ok(html.includes('window.executeCalibratedGenshinAction=action=>{\n      const calibration=window.getActiveGenshinCalibration();'));
});


test('game switching waits for gameplay agent and voice session shutdown before selecting the next game', () => {
  const activity = fs.readFileSync(
    path.join(__dirname, '..', 'android/app/src/main/java/ai/gamemind/MainActivity.kt'),
    'utf8'
  );
  const start = activity.indexOf('private fun showGamePicker()');
  const end = activity.indexOf('private fun launchSelectedGame()', start);
  const picker = activity.slice(start, end);
  const stopRequest = picker.indexOf('window.stopGameMindAgent()');
  const callback = picker.indexOf(') { result ->', stopRequest);
  const selection = picker.indexOf('selectedGamePackage = info.packageName');
  const launch = picker.indexOf('launchSelectedGame()', selection);
  assert.ok(start >= 0 && end > start);
  assert.ok(picker.includes('GameMindInputAccessibilityService.disarmActiveService()'));
  assert.ok(stopRequest >= 0 && callback > stopRequest);
  assert.ok(selection > callback && launch > selection);
  assert.ok(picker.includes('if (result != "true")'));
  assert.ok(picker.includes('لم يتم تبديل اللعبة'));
});


test('saved world calibration is restored only after matching the active map identity', () => {
  const start = html.indexOf('window.projectLatestGenshinPlayerPosition=');
  const end = html.indexOf('window.compareLatestMinimapCatalogMarkers=', start);
  const block = html.slice(start, end);
  assert.ok(start >= 0 && end > start);
  assert.match(block, /saved\.anchors\.length>=4/);
  assert.match(block, /saved\.mapId!==calibration\.mapIdentity\.mapId/);
  assert.match(block, /saved\.region!==calibration\.mapIdentity\.region/);
  assert.match(block, /saved\.floor!==calibration\.mapIdentity\.floor/);
  assert.match(block, /localStorage\.removeItem\('game-mind-genshin-world-anchors-v1'\)/);
  assert.match(block, /typeof api\.calibrateWorldTransform!=='function'/);
  assert.match(block, /transform\.mapId!==calibration\.mapIdentity\.mapId/);
  assert.match(block, /بيانات معايرة العالم المحفوظة ناقصة أو غير صالحة/);
});


test('screen calibration requires matching landscape viewport and drops stale minimap observations after resize', () => {
  assert.match(html, /calibration\.orientation==='landscape'/);
  assert.match(html, /Number\.isFinite\(calibration\.viewportAspectRatio\)/);
  assert.match(html, /calibration\.viewportAspectRatio>1/);
  assert.match(html, /Math\.abs\(calibration\.viewportAspectRatio-currentRatio\)<=0\.015/);
  assert.match(html, /const invalidateMinimapObservationForViewportChange=\(\)=>\{/);
  assert.match(html, /window\.latestGenshinMinimapObservation=null/);
  assert.match(html, /window\.addEventListener\('resize',invalidateMinimapObservationForViewportChange\)/);
  assert.match(html, /window\.addEventListener\('orientationchange',invalidateMinimapObservationForViewportChange\)/);
});

test('world projection and catalog comparison require the current complete catalog snapshot',()=>{
  const start=html.indexOf('window.projectLatestGenshinPlayerPosition=');
  const end=html.indexOf('window.compareLatestMinimapCatalogMarkers=',start);
  const projection=html.slice(start,end);
  assert.match(projection,/async\(transform\)/);
  assert.match(projection,/getGenshinMapCatalogSnapshot/);
  assert.match(projection,/catalogSnapshot\.available!==true/);
  assert.match(projection,/catalogMarkers:catalogSnapshot\.markers/);
  assert.match(projection,/const nowMs=Number\(bridge\.monotonicTimeMs\(\)\)/);
  assert.match(projection,/projectionNowMs=Number\(bridge\.monotonicTimeMs\(\)\)/);
  assert.match(projection,/nowMs:projectionNowMs,maxAgeMs:1500/);
  assert.match(projection,/observationDiagnostics\.frameCapturedAtMs!==currentFrameCapturedAtMs/);
  assert.doesNotMatch(projection,/observationDiagnostics\.frameCapturedAtMs!==nowMs/);
  assert.doesNotMatch(projection,/const nowMs=Number\(bridge\.latestFrameCapturedAtMs\(\)\)/);
  const compareStart=end;
  const compareEnd=html.indexOf('window.renderGenshinPositionProjection=',compareStart);
  const compare=html.slice(compareStart,compareEnd);
  assert.match(compare,/markers,confirmedType/);
  assert.match(compare,/associateChromaticTracksWithCatalogAcrossFrames/);
  const calibrationUi=fs.readFileSync(path.join(__dirname,'..','core/genshin-calibration-ui.js'),'utf8');
  assert.match(calibrationUi,/Array\.isArray\(catalog\.allMarkers\)/);
  assert.match(calibrationUi,/markers:catalog\.allMarkers/);
  const catalogUi=fs.readFileSync(path.join(__dirname,'..','core/genshin-map-catalog-ui.js'),'utf8');
  assert.match(catalogUi,/window\.getGenshinMapCatalogSnapshot=async\(\)/);
  assert.match(catalogUi,/markers:await store\.list\(\)/);
});
test('world position projection is displayed as read-only diagnostics and never dispatches movement', () => {
  const start = html.indexOf('window.projectLatestGenshinPlayerPosition=');
  const end = html.indexOf('window.executeCalibratedGenshinAction=', start);
  const block = html.slice(start, end);
  assert.ok(start >= 0 && end > start);
  assert.ok(block.includes('window.renderGenshinPositionProjection='));
  assert.ok(block.includes('result.x.toFixed(2)'));
  assert.ok(block.includes('result.y.toFixed(2)'));
  assert.ok(block.includes('إسقاط هندسي غير مؤكّد'));
  assert.ok(block.includes('ليس موقعاً موثوقاً ولا يوجّه الحركة'));
  assert.ok(block.includes('result.cameraOrientation'));
  assert.ok(block.includes('تحليل دوران قطاع الرؤية'));
  assert.ok(block.includes('لا يحدد اتجاه مواجهة اللاعب'));
  assert.ok(block.includes('جميع النتائج تشخيصية فقط ولا تسمح بالحركة'));
  assert.ok(!block.includes('executeCalibratedGenshinAction'));
  assert.ok(!block.includes('dispatch('));
  assert.ok(html.includes('onObservation:observation=>{window.latestGenshinMinimapObservation=observation;window.renderGenshinPositionProjection&&window.renderGenshinPositionProjection()}'));
});

test('screen capture and normalized Android input share the same real-display coordinate space', () => {
  const activity = fs.readFileSync(
    path.join(__dirname, '..', 'android/app/src/main/java/ai/gamemind/MainActivity.kt'),
    'utf8'
  );
  const capture = fs.readFileSync(
    path.join(__dirname, '..', 'android/app/src/main/java/ai/gamemind/capture/GameMindScreenCaptureService.kt'),
    'utf8'
  );

  assert.match(capture, /display\.getRealMetrics\(metrics\)/);
  assert.match(capture, /val width = metrics\.widthPixels\.coerceAtLeast\(1\)/);
  assert.match(capture, /val height = metrics\.heightPixels\.coerceAtLeast\(1\)/);
  assert.match(capture, /imageReader = createImageReader\(width, height\)/);
  assert.match(capture, /resizeCapture\(metrics\.widthPixels, metrics\.heightPixels, metrics\.densityDpi\)/);

  const tapStart = activity.indexOf('tapDispatcher = { x, y ->');
  const swipeStart = activity.indexOf('swipeDispatcher = { startX, startY, endX, endY, duration ->');
  assert.ok(tapStart >= 0 && swipeStart > tapStart);
  const tapBlock = activity.slice(tapStart, swipeStart);
  const swipeBlock = activity.slice(swipeStart, activity.indexOf('accessibilitySnapshot =', swipeStart));
  assert.match(tapBlock, /defaultDisplay\.getRealMetrics\(metrics\)/);
  assert.match(swipeBlock, /defaultDisplay\.getRealMetrics\(metrics\)/);
  assert.match(tapBlock, /x \* \(metrics\.widthPixels - 1\)/);
  assert.match(tapBlock, /y \* \(metrics\.heightPixels - 1\)/);
  assert.match(swipeBlock, /startX \* maxX, startY \* maxY/);
  assert.match(swipeBlock, /endX \* maxX, endY \* maxY/);
})

test('Android gesture completion is exposed through the bridge and awaited by the provider', () => {
  const service = fs.readFileSync(path.join(__dirname, '..', 'android/app/src/main/java/ai/gamemind/input/GameMindInputAccessibilityService.kt'), 'utf8');
  const bridge = fs.readFileSync(path.join(__dirname, '..', 'android/app/src/main/java/ai/gamemind/bridge/GameMindJsBridge.kt'), 'utf8');
  const activity = fs.readFileSync(path.join(__dirname, '..', 'android/app/src/main/java/ai/gamemind/MainActivity.kt'), 'utf8');
  const nativeProvider = fs.readFileSync(path.join(__dirname, '..', 'core/native-model-provider.js'), 'utf8');
  const runtime = fs.readFileSync(path.join(__dirname, '..', 'core/game-agent-runtime.js'), 'utf8');

  assert.match(service, /lastGestureOutcome\.set\("completed"\)/);
  assert.match(service, /lastGestureOutcome\.set\("cancelled"\)/);
  assert.match(service, /fun getActiveGestureOutcome\(\): String/);
  assert.match(bridge, /fun getGestureOutcome\(\): String/);
  assert.match(activity, /gestureOutcomeProvider = \{[\s\S]*getActiveGestureOutcome\(\)/);
  assert.match(nativeProvider, /async function waitForGestureCompletion/);
  assert.match(nativeProvider, /status === 'completed'/);
  assert.match(runtime, /await provider\.waitForGestureCompletion\(\{ signal \}\)/);
  assert.match(runtime, /gestureOutcome\.completed !== true/);
});
test('live health analysis is surfaced as unverified UI feedback', () => {
  const runtime = fs.readFileSync(path.join(__dirname, '..', 'core/game-agent-runtime.js'), 'utf8');
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  assert.match(runtime, /onPerception = \(\) => \{\}/);
  assert.match(runtime, /onPerception\(perceptionResult\)/);
  assert.match(runtime, /healthBarAnalysis/);
  assert.match(html, /id="genshinCombatHealthPanel"/);
  assert.match(html, /onPerception:perception=>/);
  assert.match(html, /غير مؤكد ولا تُستخدم لاتخاذ إجراء تحكم تلقائي/);
});


test('camera rotation diagnostics require a three-frame sequence ending at the current observation', () => {
  const start = runtime.indexOf('nativeCameraRotationCandidate:{');
  const end = runtime.indexOf('temporalFrameCount:', start);
  const block = runtime.slice(start, end);
  assert.ok(start >= 0 && end > start);
  assert.match(block, /nativeCamera\.temporalFirstFrameCapturedAtMs>0/);
  assert.match(block, /nativeCamera\.temporalFirstFrameCapturedAtMs<nativeCamera\.temporalLastFrameCapturedAtMs/);
  assert.match(block, /nativeCamera\.temporalLastFrameCapturedAtMs===observation\.frameCapturedAtMs/);
  assert.match(block, /nativeCamera\.temporalLastFrameCapturedAtMs-nativeCamera\.temporalFirstFrameCapturedAtMs<=750/);
  assert.match(block, /Number\.isFinite\(nativeCamera\.temporalNetRotationDegrees\)/);
});


test('camera rotation and marker-axis candidates never certify facing or enable movement', () => {
  const orientationStart = runtime.indexOf('nativeCameraRotationCandidate:{');
  const headingStart = runtime.indexOf('headingAssessment: perception.headingAssessment', orientationStart);
  const outputStart = runtime.indexOf('facingDirectionAvailable:false,cameraRotationVerified:false,playerIdentityVerified:false,canGuideMovement:false', orientationStart);
  assert.ok(orientationStart >= 0 && headingStart > orientationStart && outputStart > orientationStart);
  const cameraBlock = runtime.slice(orientationStart, headingStart);
  assert.match(cameraBlock, /verified:false,cameraRotationVerified:false,facingDirectionAvailable:false/);
  assert.match(cameraBlock, /playerIdentityVerified:false,canGuideMovement:false/);
  const headingBlock = runtime.slice(headingStart, runtime.indexOf('markerCorroboration:', headingStart));
  assert.match(headingBlock, /facingDirectionAvailable:false,cameraRotationVerified:false,playerIdentityVerified:false,canGuideMovement:false/);
});


test('minimap capture composes marker-axis, background-rotation, and relative-motion diagnostics without authorizing facing or movement', () => {
  const capture = fs.readFileSync(
    path.join(__dirname, '..', 'core/genshin-minimap-capture.js'),
    'utf8'
  );
  const observation = fs.readFileSync(
    path.join(__dirname, '..', 'core/genshin-minimap-observation.js'),
    'utf8'
  );
  assert.match(capture, /summarizeBrightMarkerOrientationAcrossFrames/);
  assert.match(capture, /compareMarkerAxisChangesWithBackgroundRotation/);
  assert.match(capture, /compareMarkerShapeAxisWithRelativeMotion/);
  assert.match(capture, /assessBackgroundTransformStability/);
  assert.match(capture, /markerAxisRotationRelation/);
  assert.match(capture, /markerShapeMotionRelation/);
  assert.match(observation, /shapeDirectionCandidateAvailable:stable/);
  assert.match(observation, /facingDirectionAvailable:false/);
  assert.match(observation, /playerIdentityVerified:false/);
  assert.match(observation, /canGuideMovement:false/);
});


test('runtime keeps frame-bound minimap diagnostics when world-position projection is unavailable', () => {
  const runtime = fs.readFileSync(
    path.join(__dirname, '..', 'core/game-agent-runtime.js'),
    'utf8'
  );
  assert.match(runtime, /if\(projected&&frameStillCurrent&&[\s\S]*?projected\.floor===identity\?\.floor\)\{/);
  assert.match(runtime, /if\(projected\.available===true&&Number\.isFinite\(projected\.x\)&&Number\.isFinite\(projected\.y\)\)\{/);
  assert.match(runtime, /const orientation=projected\.orientationDiagnostics/);
  assert.match(runtime, /facingDirectionAvailable:false,cameraRotationVerified:false,playerIdentityVerified:false,[\s\S]*?canGuideMovement:false/);
});
