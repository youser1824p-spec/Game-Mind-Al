'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createGameMindAgentRuntime, parseTraversalVisionAssessment, parseCombatVisionAssessment, parsePlan, parseTaskStepSuggestions, classifyTaskProgressChange, hasExplicitGoalCompletionEvidence, extractVisibleAccessibilityText, matchCombatControlLabels, analyzeCombatControlSequence, captureCombatControlSequence, classifyCombatStatusSignals, classifyCombatActionGate, assessEnemyCombatState, classifyCombatWaveSignal, summarizeEnemyCombatSequence, assessCombatCompletionEvidence, analyzeCalibratedHealthBars, assessTraversalSafetyPolicy, classifyTraversalMovementState } = require('../core/game-agent-runtime');
const touchActions = require('../core/genshin-touch-actions');

test('summarizes character-facing candidates across three frames without authorizing movement', () => {
  const { assessCharacterFacingTemporalConsensus } = require('../core/game-agent-runtime');
  const frame = (at,direction='up_left',confidence=0.8) => ({
    status:'visual_traversal_candidate_unverified',frameCapturedAtMs:at,captureGeneration:7,
    characterFacingCandidate:{
      status:'visible',screenDirection:direction,confidence,evidence:'Visible torso direction',
      frameCapturedAtMs:at,captureGeneration:7,coordinateSpace:'screen_image',
      verified:false,worldHeadingAvailable:false,playerIdentityVerified:false,canGuideMovement:false
    }
  });
  const stable=assessCharacterFacingTemporalConsensus([frame(1000),frame(1200),frame(1400)]);
  assert.equal(stable.status,'repeated_screen_facing_candidate');
  assert.equal(stable.screenDirection,'up_left');
  assert.equal(stable.framesUsed,3);
  assert.equal(stable.verified,false);
  assert.equal(stable.worldHeadingAvailable,false);
  assert.equal(stable.canGuideMovement,false);
  const conflicting=assessCharacterFacingTemporalConsensus([
    frame(1000,'up_left'),frame(1200,'right'),frame(1400,'up_left')
  ]);
  assert.equal(conflicting.status,'conflicting_screen_facing_candidates');
  assert.equal(conflicting.canGuideMovement,false);
});

test('rejects empty visual evidence for traversal and enemy candidates', () => {
  const traversal = {
    schemaVersion:1, sceneSummary:'Climbing scene', movementMode:'climbing',
    climbableSurface:'yes', surfaceContact:'contact', staminaStatus:'high',
    staminaFraction:0.8, ledgeState:'no_ledge', evidence:'   '
  };
  const parsedTraversal = parseTraversalVisionAssessment(JSON.stringify(traversal),1000,4);
  assert.equal(parsedTraversal.status,'unavailable');
  assert.equal(parsedTraversal.canGuideMovement,false);

  const combat = {
    schemaVersion:1, enemyTargets:[{
      left:0.2,top:0.2,right:0.4,bottom:0.5,confidence:0.9,evidence:' '
    }]
  };
  const parsedCombat = parseCombatVisionAssessment(JSON.stringify(combat),1000,4);
  assert.equal(parsedCombat.status,'unavailable');
  assert.deepEqual(parsedCombat.targets,[]);
  assert.equal(parsedCombat.canGuideCombat,false);
});

test('accepts visual candidates only when their evidence fields are non-empty', () => {
  const traversal = {
    schemaVersion:1, sceneSummary:'Climbing scene', movementMode:'climbing',
    climbableSurface:'yes', surfaceContact:'contact', staminaStatus:'high',
    staminaFraction:0.8, ledgeState:'no_ledge', evidence:'Character posture and wall contact are visible'
  };
  const parsedTraversal = parseTraversalVisionAssessment(JSON.stringify(traversal),1000,4);
  assert.equal(parsedTraversal.status,'visual_traversal_candidate_unverified');
  assert.equal(parsedTraversal.verified,false);
  assert.equal(parsedTraversal.canGuideMovement,false);
  assert.deepEqual(parsedTraversal.characterFacingCandidate,{
    status:'unavailable',screenDirection:'unclear',confidence:0,evidence:'',
    frameCapturedAtMs:1000,captureGeneration:4,coordinateSpace:'screen_image',
    verified:false,worldHeadingAvailable:false,playerIdentityVerified:false,canGuideMovement:false
  });

  const facingTraversal = parseTraversalVisionAssessment(JSON.stringify({
    ...traversal,
    characterFacing:{status:'visible',screenDirection:'up_left',confidence:0.82,evidence:'Visible torso and face orientation'}
  }),1100,4);
  assert.equal(facingTraversal.characterFacingCandidate.status,'visible');
  assert.equal(facingTraversal.characterFacingCandidate.screenDirection,'up_left');
  assert.equal(facingTraversal.characterFacingCandidate.coordinateSpace,'screen_image');
  assert.equal(facingTraversal.characterFacingCandidate.verified,false);
  assert.equal(facingTraversal.characterFacingCandidate.worldHeadingAvailable,false);
  assert.equal(facingTraversal.characterFacingCandidate.canGuideMovement,false);

  const combat = {
    schemaVersion:1, enemyTargets:[{
      left:0.2,top:0.2,right:0.4,bottom:0.5,confidence:0.9,evidence:'Visible enemy body'
    }]
  };
  const parsedCombat = parseCombatVisionAssessment(JSON.stringify(combat),1000,4);
  assert.equal(parsedCombat.status,'enemy_body_regions_visual_candidates');
  assert.equal(parsedCombat.targets.length,1);
  assert.equal(parsedCombat.canGuideCombat,false);
});


const calibration = { orientation:'landscape', controls:{attack:{x:0.9,y:0.7},skill:{x:0.82,y:0.56},burst:{x:0.9,y:0.48},jump:{x:0.72,y:0.72},interact:{x:0.5,y:0.5},dash:{x:0.77,y:0.68}}, zones:{movement:{left:0.03,top:0.52,right:0.3,bottom:0.96},camera:{left:0.34,top:0.08,right:0.95,bottom:0.92}} };
function makeProvider({ plan = '{"type":"tap_button","button":"interact"}', accepted = true } = {}) {
  const actions = [];
  let capturedAtMs = 100;
  let monotonicTimeMs = 100;
  return {
    actions,
    setCapturedAtMs: value => { capturedAtMs = value; },
    setMonotonicTimeMs: value => { monotonicTimeMs = value; },
    getLatestFrameCapturedAtMs: () => capturedAtMs,
    getMonotonicTimeMs: () => monotonicTimeMs,
    getLatestFrameDataUrl: () => 'data:image/jpeg;base64,ZmFrZQ==',
    recognizeLatestFrame: async () => ({
      text: 'PLAY',
      script: 'latin',
      lines: [{
        text: 'PLAY',
        normalizedBox: { left: 0.2, top: 0.2, right: 0.8, bottom: 0.8 }
      }]
    }),
    generateText: async () => plan,
    analyzeLatestFrame: async () => 'تظهر واجهة اللعبة وأيقوناتها بوضوح',
    isVisionReady: () => true,
    executeGameAction: action => {
      actions.push(action);
      return accepted;
    },
    waitForGestureCompletion: async () => ({ completed: true, status: 'completed' })
  };
}

function setFrameReadSequence(provider, frames, timestamps) {
  let frameRead = 0;
  let timestampRead = 0;
  provider.getLatestFrameDataUrl = () => frames[Math.min(frameRead++, frames.length - 1)];
  provider.getLatestFrameCapturedAtMs = () => timestamps[Math.min(timestampRead++, timestamps.length - 1)];
  return {
    get frameReads() { return frameRead; },
    get timestampReads() { return timestampRead; }
  };
}

test('minimap identity assessment uses the Android monotonic frame clock', async () => {
  const provider = makeProvider();
  const runtime = createGameMindAgentRuntime({
    goal:'استكشف المنطقة',
    provider,
    touchActions,
    getCalibration:()=>({...calibration,mapIdentity:{mapId:2,region:'Mondstadt',floor:'surface'}}),
    isInputArmed:()=>false
  });
  const observation = await runtime.getAdapter().observe();
  const perception = await runtime.getAdapter().perceive(observation);
  assert.equal(perception.minimapIdentityAssessment.status,'calibrated_map_identity_available');
  assert.equal(perception.minimapIdentityAssessment.verified,false);
  assert.equal(perception.minimapIdentityAssessment.canGuideMovement,false);
});

test('accepts string map identifiers from the Genshin calibration UI', async () => {
  const provider = makeProvider();
  const runtime = createGameMindAgentRuntime({
    goal:'استكشف المنطقة',
    provider,
    touchActions,
    getCalibration:()=>({...calibration,mapIdentity:{mapId:'teyvat-main',region:'Mondstadt',floor:'Ground'}}),
    isInputArmed:()=>false
  });
  const observation = await runtime.getAdapter().observe();
  const perception = await runtime.getAdapter().perceive(observation);
  assert.equal(perception.minimapIdentityAssessment.status,'calibrated_map_identity_available');
  assert.equal(perception.minimapIdentityAssessment.mapId,'teyvat-main');
  assert.equal(perception.minimapIdentityAssessment.region,'Mondstadt');
  assert.equal(perception.minimapIdentityAssessment.floor,'Ground');
  assert.equal(perception.minimapIdentityAssessment.verified,false);
  assert.equal(perception.minimapIdentityAssessment.canGuideMovement,false);
});

test('normalizes numeric-string map IDs for the numeric map catalog', async () => {
  const provider = makeProvider();
  const runtime = createGameMindAgentRuntime({
    goal:'استكشف المنطقة',
    provider,
    touchActions,
    getCalibration:()=>({...calibration,mapIdentity:{mapId:'007',region:'Mondstadt',floor:'Ground'}}),
    isInputArmed:()=>false
  });
  const observation = await runtime.getAdapter().observe();
  const perception = await runtime.getAdapter().perceive(observation);
  assert.equal(perception.minimapIdentityAssessment.status,'calibrated_map_identity_available');
  assert.equal(perception.minimapIdentityAssessment.mapId,7);
});

test('surfaces a same-frame world heading candidate as diagnostic-only evidence', async () => {
  const provider=makeProvider();
  let captureGeneration=4;
  provider.getCaptureContextGeneration=()=>captureGeneration;
  provider.getMinimapPositionProjection=async()=>({
    available:true,captureGenerationAvailable:true,captureGeneration:4,
    source:'manually_selected_marker_with_calibrated_transform',
    mapId:2,region:'Mondstadt',floor:'surface',x:12,y:34,capturedAtMs:100,
    worldHeadingCandidate:{
      available:true,verified:false,worldHeadingCandidateAvailable:true,
      worldHeadingCandidateDegrees:42.5,worldDirectionVector:{x:0.74,y:0.67},
      frameCapturedAtMs:100,captureGenerationAvailable:true,captureGeneration:4,mapId:2,region:'Mondstadt',floor:'surface',
      facingDirectionAvailable:false,playerIdentityVerified:false,
      cameraRotationVerified:false,canGuideMovement:false,
      reason:'محور مرشح فقط؛ لم تثبت مقدمة الشخصية.'
    }
  });
  const runtime=createGameMindAgentRuntime({
    goal:'استكشف المنطقة',provider,touchActions,
    getCalibration:()=>({...calibration,mapIdentity:{mapId:2,region:'Mondstadt',floor:'surface'}}),
    isInputArmed:()=>false
  });
  const observation=await runtime.getAdapter().observe();
  const perception=await runtime.getAdapter().perceive(observation);
  assert.equal(perception.headingAssessment.status,'world_heading_candidate_unverified');
  assert.equal(perception.headingAssessment.worldHeadingCandidateAvailable,true);
  assert.equal(perception.headingAssessment.worldHeadingCandidateDegrees,42.5);
  assert.equal(perception.headingAssessment.verified,false);
  assert.equal(perception.headingAssessment.facingDirectionAvailable,false);
  assert.equal(perception.headingAssessment.cameraRotationVerified,false);
  assert.equal(perception.headingAssessment.playerIdentityVerified,false);
  assert.equal(perception.headingAssessment.canGuideMovement,false);
});

test('surfaces only a same-frame manual minimap projection as unverified position evidence', async () => {
  const provider=makeProvider();
  let captureGeneration=4;
  provider.getCaptureContextGeneration=()=>captureGeneration;
  provider.getMinimapPositionProjection=async()=>({
    available:true,captureGenerationAvailable:true,captureGeneration:4,
    source:'manually_selected_marker_with_calibrated_transform',
    mapId:2,region:'Mondstadt',floor:'surface',x:12.5,y:8.25,capturedAtMs:100,
    playerIdentityAttestation:{status:'user_attested_candidate',confirmedBy:'explicit_user_confirmation',
      evidence:'user_attested_visual_candidate',frameCapturedAtMs:100,
      captureGenerationAvailable:true,captureGeneration:4,
      mapIdentity:{mapId:2,region:'Mondstadt',floor:'surface'},
      automatedVerification:false,playerIdentityVerified:false,canGuideMovement:false}
  });
  const runtime=createGameMindAgentRuntime({
    goal:'استكشف المنطقة',provider,touchActions,
    getCalibration:()=>({...calibration,mapIdentity:{mapId:2,region:'Mondstadt',floor:'surface'}}),
    isInputArmed:()=>false
  });
  const observation=await runtime.getAdapter().observe();
  const perception=await runtime.getAdapter().perceive(observation);
  assert.equal(perception.positionAssessment.status,'world_projection_unverified');
  assert.equal(perception.positionAssessment.x,12.5);
  assert.equal(perception.positionAssessment.verified,false);
  assert.equal(perception.positionAssessment.canGuideMovement,false);
  assert.equal(perception.positionAssessment.frameCapturedAtMs,100);
  assert.deepEqual(perception.playerIdentityAttestation,{
    status:'user_attested_candidate',confirmedBy:'explicit_user_confirmation',
    evidence:'user_attested_visual_candidate',frameCapturedAtMs:100,
    captureGenerationAvailable:true,captureGeneration:4,
    mapIdentity:{mapId:2,region:'Mondstadt',floor:'surface'},
    automatedVerification:false,playerIdentityVerified:false,canGuideMovement:false
  });
  captureGeneration=5;
  const changedGenerationObservation=await runtime.getAdapter().observe();
  const changedGenerationPerception=await runtime.getAdapter().perceive(changedGenerationObservation);
  assert.equal(changedGenerationPerception.playerIdentityAttestation,null);
});

test('rejects a minimap projection from a different capture generation',async()=>{
  const provider=makeProvider();
  provider.getCaptureContextGeneration=()=>4;
  provider.getMinimapPositionProjection=async()=>({
    available:true,captureGenerationAvailable:true,captureGeneration:3,
    mapId:2,region:'Mondstadt',floor:'surface',x:12.5,y:8.25,capturedAtMs:100
  });
  const runtime=createGameMindAgentRuntime({goal:'استكشف المنطقة',provider,touchActions,
    getCalibration:()=>({...calibration,mapIdentity:{mapId:2,region:'Mondstadt',floor:'surface'}}),
    isInputArmed:()=>false
  });
  const observation=await runtime.getAdapter().observe();
  const perception=await runtime.getAdapter().perceive(observation);
  assert.equal(perception.positionAssessment.status,'unavailable');
  assert.equal(perception.positionAssessment.verified,false);
  assert.equal(perception.positionAssessment.canGuideMovement,false);
});

test('rejects a minimap projection when its map identity differs from calibration', async () => {
  const provider=makeProvider();
  provider.getMinimapPositionProjection=async()=>({
    available:true,mapId:'3',region:'Mondstadt',floor:'surface',x:12.5,y:8.25,capturedAtMs:100
  });
  const runtime=createGameMindAgentRuntime({
    goal:'استكشف المنطقة',provider,touchActions,
    getCalibration:()=>({...calibration,mapIdentity:{mapId:2,region:'Mondstadt',floor:'surface'}}),
    isInputArmed:()=>false
  });
  const observation=await runtime.getAdapter().observe();
  const perception=await runtime.getAdapter().perceive(observation);
  assert.equal(perception.positionAssessment.status,'unavailable');
  assert.equal(perception.positionAssessment.verified,false);
  assert.equal(perception.positionAssessment.canGuideMovement,false);
});

test('exposes marker shape and background rotation diagnostics without claiming player facing direction', async () => {
  const provider=makeProvider();
  provider.getCaptureContextGeneration=()=>4;
  provider.getMinimapPositionProjection=async()=>({
    available:true,captureGenerationAvailable:true,captureGeneration:4,
    mapId:2,region:'Mondstadt',floor:'surface',x:12.5,y:8.25,capturedAtMs:100,
    markerCorroboration:{available:true,corroborated:true,selectedMarkerMatch:true,frameCapturedAtMs:100,
      captureGenerationAvailable:true,captureGeneration:4,
      playerIdentityVerified:false,canGuideMovement:false,reason:'same-frame test evidence'},
    orientationDiagnostics:{
      frameCapturedAtMs:100,captureGenerationAvailable:true,captureGeneration:4,frameCount:3,
      brightOrientationSequence:{available:true,stable:true,axisMeanDegrees:42,dominantPolarity:'positive_axis'},
      markerAxisRotationRelation:{available:true,relation:'co_rotates_with_background'},
      markerShapeMotionRelation:{available:true,relation:'aligned'},
      backgroundRotationSummary:{medianDegrees:3.2,directionConsistent:true}
    }
  });
  const runtime=createGameMindAgentRuntime({
    goal:'استكشف المنطقة',provider,touchActions,
    getCalibration:()=>({...calibration,mapIdentity:{mapId:2,region:'Mondstadt',floor:'surface'}}),
    isInputArmed:()=>false
  });
  const observation=await runtime.getAdapter().observe();
  const perception=await runtime.getAdapter().perceive(observation);
  assert.equal(perception.orientationAssessment.status,'shape_axis_diagnostic_only');
  assert.equal(perception.orientationAssessment.shapeAxisDegrees,42);
  assert.equal(perception.orientationAssessment.backgroundRelation,'co_rotates_with_background');
  assert.equal(perception.orientationAssessment.relativeMotionRelation,'aligned');
  assert.equal(perception.orientationAssessment.facingDirectionAvailable,false);
  assert.equal(perception.orientationAssessment.cameraRotationVerified,false);
  assert.equal(perception.orientationAssessment.playerIdentityVerified,false);
  assert.equal(perception.orientationAssessment.canGuideMovement,false);
  assert.deepEqual(perception.markerCorroboration,{
    available:true,corroborated:true,selectedMarkerMatch:true,playerIdentityVerified:false,canGuideMovement:false,
    frameCapturedAtMs:100,reason:'same-frame test evidence'
  });
});

test('rejects orientation and heading diagnostics from a different capture generation', async () => {
  const provider=makeProvider();
  provider.getMinimapPositionProjection=async()=>({
    available:true,captureGenerationAvailable:true,captureGeneration:4,
    mapId:2,region:'Mondstadt',floor:'surface',x:12.5,y:8.25,capturedAtMs:100,
    orientationDiagnostics:{
      frameCapturedAtMs:100,captureGenerationAvailable:true,captureGeneration:3,frameCount:3,
      brightOrientationSequence:{available:true,stable:true,axisMeanDegrees:42,dominantPolarity:'positive_axis'},
      markerAxisRotationRelation:{available:true,relation:'co_rotates_with_background'}
    },
    worldHeadingCandidate:{
      available:true,frameCapturedAtMs:100,captureGenerationAvailable:true,captureGeneration:3,
      mapId:2,region:'Mondstadt',floor:'surface',worldHeadingCandidateAvailable:true,
      worldHeadingCandidateDegrees:42,worldDirectionVector:{x:0.7,y:0.7}
    }
  });
  const runtime=createGameMindAgentRuntime({
    goal:'استكشف المنطقة',provider,touchActions,
    getCalibration:()=>({...calibration,mapIdentity:{mapId:2,region:'Mondstadt',floor:'surface'}}),
    isInputArmed:()=>false
  });
  const observation=await runtime.getAdapter().observe();
  const perception=await runtime.getAdapter().perceive(observation);
  assert.equal(perception.orientationAssessment.status,'unavailable');
  assert.equal(perception.headingAssessment.status,'unavailable');
  assert.equal(perception.orientationAssessment.canGuideMovement,false);
  assert.equal(perception.headingAssessment.canGuideMovement,false);
});

test('rejects detector corroboration from a different capture generation', async () => {
  const provider=makeProvider();
  provider.getMinimapPositionProjection=async()=>({
    available:true,captureGenerationAvailable:true,captureGeneration:4,
    mapId:2,region:'Mondstadt',floor:'surface',x:12.5,y:8.25,capturedAtMs:100,
    markerCorroboration:{available:true,corroborated:true,selectedMarkerMatch:true,
      frameCapturedAtMs:100,captureGenerationAvailable:true,captureGeneration:3}
  });
  const runtime=createGameMindAgentRuntime({
    goal:'استكشف المنطقة',provider,touchActions,
    getCalibration:()=>({...calibration,mapIdentity:{mapId:2,region:'Mondstadt',floor:'surface'}}),
    isInputArmed:()=>false
  });
  const observation=await runtime.getAdapter().observe();
  const perception=await runtime.getAdapter().perceive(observation);
  assert.equal(perception.markerCorroboration.available,false);
  assert.equal(perception.markerCorroboration.corroborated,false);
  assert.equal(perception.markerCorroboration.canGuideMovement,false);
});

test('does not surface stale orientation diagnostics from a different frame', async () => {
  const provider=makeProvider();
  provider.getMinimapPositionProjection=async()=>({
    available:true,mapId:2,region:'Mondstadt',floor:'surface',x:12.5,y:8.25,capturedAtMs:100,
    markerCorroboration:{available:true,corroborated:true,playerIdentityVerified:false,
      canGuideMovement:false,frameCapturedAtMs:99,reason:'stale detector result'},
    orientationDiagnostics:{
      frameCapturedAtMs:99,frameCount:3,
      detectorCorroboration:{available:true,corroborated:true,playerIdentityVerified:false,
        canGuideMovement:false,frameCapturedAtMs:99},
      brightOrientationSequence:{available:true,stable:true,axisMeanDegrees:42,dominantPolarity:'positive_axis'},
      markerAxisRotationRelation:{available:true,relation:'co_rotates_with_background'}
    }
  });
  const runtime=createGameMindAgentRuntime({
    goal:'استكشف المنطقة',provider,touchActions,
    getCalibration:()=>({...calibration,mapIdentity:{mapId:2,region:'Mondstadt',floor:'surface'}}),
    isInputArmed:()=>false
  });
  const observation=await runtime.getAdapter().observe();
  const perception=await runtime.getAdapter().perceive(observation);
  assert.equal(perception.orientationAssessment.status,'unavailable');
  assert.equal(perception.orientationAssessment.facingDirectionAvailable,false);
  assert.equal(perception.orientationAssessment.canGuideMovement,false);
  assert.equal(perception.markerCorroboration.available,false);
  assert.equal(perception.markerCorroboration.corroborated,false);
});

test('rejects a minimap projection when its frame timestamp differs from the observation', async () => {
  const provider=makeProvider();
  provider.getMinimapPositionProjection=async()=>({
    available:true,mapId:2,region:'Mondstadt',floor:'surface',x:12.5,y:8.25,capturedAtMs:99
  });
  const runtime=createGameMindAgentRuntime({
    goal:'استكشف المنطقة',provider,touchActions,
    getCalibration:()=>({...calibration,mapIdentity:{mapId:2,region:'Mondstadt',floor:'surface'}}),
    isInputArmed:()=>false
  });
  const observation=await runtime.getAdapter().observe();
  const perception=await runtime.getAdapter().perceive(observation);
  assert.equal(perception.positionAssessment.status,'unavailable');
  assert.equal(perception.positionAssessment.verified,false);
  assert.equal(perception.positionAssessment.canGuideMovement,false);
});

test('rejects an OCR observation when the capture generation changes but frame URL and timestamp stay equal',async()=>{
  const provider=makeProvider();
  let generation=4;
  provider.getCaptureContextGeneration=()=>generation;
  provider.recognizeLatestFrame=async()=>{
    generation+=1;
    return {text:'PLAY',script:'latin',lines:[]};
  };
  const runtime=createGameMindAgentRuntime({goal:'test objective',
    provider,touchActions,getCalibration:()=>calibration,isInputArmed:()=>false
  });
  await assert.rejects(runtime.getAdapter().observe(),/تغيرت الشاشة أثناء تحليل OCR أو الرؤية/);
});

test('rejects a vision result when capture generation changes without a frame timestamp change',async()=>{
  const provider=makeProvider();
  let generation=9;
  provider.getCaptureContextGeneration=()=>generation;
  provider.analyzeLatestFrame=async()=>{
    generation+=1;
    return 'وصف مرئي محلي';
  };
  const runtime=createGameMindAgentRuntime({goal:'test objective',
    provider,touchActions,getCalibration:()=>calibration,isInputArmed:()=>false,useVision:true
  });
  await assert.rejects(runtime.getAdapter().observe(),/تغيرت الشاشة أثناء تحليل OCR أو الرؤية/);
});

test('retries observation when the screen changes during OCR and returns a matching frame', async () => {
  const provider = makeProvider();
  provider.getCaptureContextGeneration=()=>7;
  const frames = [
    'data:image/jpeg;base64,first',
    ...Array(10).fill('data:image/jpeg;base64,second')
  ];
  const timestamps = [100,100,200,200,210,210,220,220,230,230,230];
  setFrameReadSequence(provider,frames,timestamps);
  let recognitions = 0;
  provider.recognizeLatestFrame = async () => {
    recognitions += 1;
    return { text: 'PLAY', script: 'latin', lines: [] };
  };
  const runtime = createGameMindAgentRuntime({ goal: 'test objective',
    provider, touchActions, getCalibration:()=>calibration, isInputArmed:()=>false
  });
  const observation = await runtime.getAdapter().observe();
  assert.equal(observation.frame, 'data:image/jpeg;base64,second');
  assert.equal(observation.captureGeneration,7);
  assert.equal(recognitions,5);
  assert.equal(observation.combatControlSequence.framesUsed,3);
  assert.equal(observation.combatControlSequence.captureGeneration,7);
  assert.equal(observation.combatControlSequence.canDispatch,false);
});

test('rejects an observation if the screen keeps changing during OCR', async () => {
  const provider = makeProvider();
  let frame = 0;
  provider.getLatestFrameDataUrl = () => `data:image/jpeg;base64,frame-${++frame}`;
  provider.recognizeLatestFrame = async () => ({
    text: 'PLAY', script: 'latin', lines: []
  });
  const runtime = createGameMindAgentRuntime({ goal: 'test objective',
    provider, touchActions, getCalibration:()=>calibration, isInputArmed:()=>false
  });
  await assert.rejects(
    runtime.getAdapter().observe(),
    /تغيرت الشاشة أثناء تحليل OCR/
  );
});

test('combines OCR and multimodal vision only when enabled and keeps one matching frame', async () => {
  const provider = makeProvider();
  provider.getCaptureContextGeneration=()=>7;
  const frames = [
    'data:image/jpeg;base64,frame-a',
    'data:image/jpeg;base64,frame-a',
    ...Array(11).fill('data:image/jpeg;base64,frame-b')
  ];
  const timestamps = [100,100,100,200,200,200,210,210,220,220,230,230,230];
  setFrameReadSequence(provider,frames,timestamps);
  let ocrCalls = 0;
  let visionCalls = 0;
  let visionPrompt = '';
  provider.recognizeLatestFrame = async () => { ocrCalls += 1; return {
    text: 'PLAY', script: 'latin', lines: [{
      text: 'PLAY', normalizedBox: { left: 0.2, top: 0.2, right: 0.8, bottom: 0.8 }
    }]
  }; };
  provider.analyzeLatestFrame = async (description) => {
    visionCalls += 1;
    visionPrompt = description;
    return 'تظهر أيقونة القائمة في أعلى الشاشة';
  };
  const runtime = createGameMindAgentRuntime({ goal: 'test objective',
    provider, touchActions, getCalibration:()=>calibration,
    isInputArmed:()=>false, useVision:true
  });
  const observation = await runtime.getAdapter().observe();
  const perception = await runtime.getAdapter().perceive(observation);
  assert.equal(observation.frame, 'data:image/jpeg;base64,frame-b');
  assert.equal(perception.text, 'PLAY');
  assert.equal(perception.visual, '');
  assert.equal(perception.visionReady, false);
  assert.equal(ocrCalls, 5);
  assert.equal(visionCalls, 2);
  assert.equal(observation.combatControlSequence.framesUsed,3);
  assert.equal(observation.combatControlSequence.captureGeneration,7);
  assert.equal(observation.combatControlSequence.canDispatch,false);
  assert.match(visionPrompt, /,"characterFacing":/);
  assert.doesNotMatch(visionPrompt, /,""characterFacing":/);
});

test('does not bind a combat OCR sequence across a capture-generation change', async () => {
  const provider=makeProvider();
  let generation=3;
  provider.getCaptureContextGeneration=()=>generation;
  setFrameReadSequence(provider,
    Array(24).fill('data:image/jpeg;base64,stable'),
    Array(24).fill(100)
  );
  let recognitions=0;
  provider.recognizeLatestFrame=async()=>{
    recognitions+=1;
    if(recognitions===2)generation=4;
    return {text:'PLAY',script:'latin',lines:[]};
  };
  const runtime=createGameMindAgentRuntime({
    goal:'test objective',provider,touchActions,getCalibration:()=>calibration,isInputArmed:()=>false
  });
  const observation=await runtime.getAdapter().observe();
  assert.equal(observation.captureGeneration,4);
  assert.equal(observation.combatControlSequence.status,'insufficient_distinct_frames');
  assert.equal(observation.combatControlSequence.canDispatch,false);
  assert.equal(recognitions,4);
});

test('keeps ordinary observation when three stable combat OCR frames are unavailable', async () => {
  const provider=makeProvider();
  setFrameReadSequence(provider,
    Array(24).fill('data:image/jpeg;base64,stable'),
    Array(24).fill(100)
  );
  const runtime=createGameMindAgentRuntime({
    goal:'test objective',provider,touchActions,getCalibration:()=>calibration,isInputArmed:()=>false
  });
  const observation=await runtime.getAdapter().observe();
  assert.ok(observation.frame);
  assert.equal(observation.combatControlSequence.status,'insufficient_distinct_frames');
  assert.equal(observation.combatControlSequence.framesUsed,1);
  assert.equal(observation.combatControlSequence.canDispatch,false);
});

test('reads the explicit vision toggle for each new observation', async () => {
  const provider = makeProvider();
  let enabled = false;
  let visionCalls = 0;
  provider.analyzeLatestFrame = async () => {
    visionCalls += 1;
    return 'وصف مرئي محلي';
  };
  const runtime = createGameMindAgentRuntime({ goal: 'test objective',
    provider, touchActions, getCalibration:()=>calibration,
    isInputArmed:()=>false, useVision:()=>enabled
  });
  const first = await runtime.getAdapter().observe();
  assert.equal(first.vision, '');
  enabled = true;
  const second = await runtime.getAdapter().observe();
  assert.equal(second.vision, 'وصف مرئي محلي');
  assert.equal(visionCalls, 1);
});

test('fails closed if projector readiness is lost during vision inference', async () => {
  const provider = makeProvider();
  let checks = 0;
  provider.isVisionReady = () => {
    checks += 1;
    return checks === 1;
  };
  const runtime = createGameMindAgentRuntime({ goal: 'test objective',
    provider, touchActions, getCalibration:()=>calibration,
    isInputArmed:()=>true, useVision:true
  });
  await assert.rejects(
    runtime.getAdapter().observe(),
    /فُقدت جاهزية نموذج الرؤية/
  );
  assert.equal(checks, 2);
});

test('fails closed when the native projector is not loaded even if the vision API exists', async () => {
  const provider = makeProvider();
  provider.isVisionReady = () => false;
  const runtime = createGameMindAgentRuntime({ goal: 'test objective',
    provider, touchActions, getCalibration:()=>calibration,
    isInputArmed:()=>true, useVision:true
  });
  await assert.rejects(
    runtime.getAdapter().observe(),
    /الرؤية غير جاهزة/
  );
});

test('fails closed when multimodal vision is requested but unavailable', async () => {
  const provider = makeProvider();
  delete provider.analyzeLatestFrame;
  const runtime = createGameMindAgentRuntime({ goal: 'test objective',
    provider, touchActions, getCalibration:()=>calibration,
    isInputArmed:()=>false, useVision:true
  });
  await assert.rejects(
    runtime.getAdapter().observe(),
    /تحليل الرؤية متعدد الوسائط غير متاح/
  );
});


test('cancels a planned input when the live screen changes before dispatch', async () => {
  const provider = makeProvider();
  const runtime = createGameMindAgentRuntime({ goal: 'test objective',
    provider, touchActions, getCalibration:()=>calibration,
    isInputArmed:()=>true
  });
  const adapter = runtime.getAdapter();
  const observation = await adapter.observe();
  provider.getLatestFrameDataUrl = () => 'data:image/jpeg;base64,newer-frame';
  await assert.rejects(
    adapter.execute({ type:'tap_button', button:'interact' }, { observation, perception:{} }),
    /تغيرت صورة الشاشة أو توقيتها أو جلسة الالتقاط بعد التخطيط/
  );
  assert.equal(provider.actions.length, 0);
});

test('requires the independent movement gate before jump or dash despite stable combat labels', async () => {
  const provider=makeProvider();
  const runtime=createGameMindAgentRuntime({
    goal:'test objective',provider,touchActions,getCalibration:()=>calibration,isInputArmed:()=>true
  });
  const perception={
    combatActionGate:{allowGameInput:true,status:'combat_controls_sequence_stable_unverified'},
    sceneState:'unknown',
    frameCapturedAtMs:100,
    combatControlSequence:{
      status:'persistent_candidates_unverified',framesUsed:3,capturedAtMs:100,
      matches:['attack','jump','dash'].map(control=>({
        control,status:'persistent_unverified',framesObserved:3,maxCenterDrift:0.01
      }))
    }
  };
  const context={perception};
  assert.equal(await runtime.getAdapter().validateAction({type:'tap_button',button:'attack'},context),true);
  assert.equal(await runtime.getAdapter().validateAction({type:'tap_button',button:'jump'},context),false);
  assert.equal(await runtime.getAdapter().validateAction({type:'tap_button',button:'dash'},context),false);
});

test('cancels a planned input when capture generation changes but the frame stays identical',async()=>{
  const provider=makeProvider();
  let generation=3;
  provider.getCaptureContextGeneration=()=>generation;
  const originalGenerate=provider.generateText;
  provider.generateText=async(...args)=>{
    const plan=await originalGenerate(...args);
    generation=4;
    return plan;
  };
  const runtime=createGameMindAgentRuntime({goal:'test objective',
    provider,touchActions,getCalibration:()=>calibration,
    isInputArmed:()=>true,maxActionsPerSession:1
  });
  const result=await runtime.start();
  assert.equal(result.state,'error');
  assert.match(result.reason,/تغيرت صورة الشاشة أو توقيتها أو جلسة الالتقاط بعد التخطيط/);
  assert.equal(provider.actions.length,0);
});

test('does not treat an accepted adapter response as dispatched without explicit confirmation', async () => {
  const provider = makeProvider();
  const runtime = createGameMindAgentRuntime({
    goal: 'test objective',
    provider,
    touchActions: { dispatch: () => ({
      accepted: true,
      dispatched: false,
      reason: 'gesture_not_confirmed'
    }) },
    getCalibration: () => calibration,
    isInputArmed: () => true
  });
  const adapter = runtime.getAdapter();
  const observation = await adapter.observe();

  await assert.rejects(
    adapter.execute(
      { type: 'tap_button', button: 'interact' },
      { observation }
    ),
    /لم يؤكد موصل Android قبول الإيماءة/
  );
  assert.equal(provider.actions.length, 0);
});

test('disarms input when Android reports a cancelled gesture', async () => {
  const provider = makeProvider();
  provider.waitForGestureCompletion = async () => ({ completed: false, status: 'cancelled' });
  let armed = true;
  let disarmed = 0;
  const runtime = createGameMindAgentRuntime({
    goal: 'test objective',
    provider,
    touchActions,
    getCalibration: () => calibration,
    isInputArmed: () => armed,
    onInputDisarm: () => { armed = false; disarmed++; }
  });
  const adapter = runtime.getAdapter();
  const observation = await adapter.observe();
  await assert.rejects(
    adapter.execute({ type: 'tap_button', button: 'interact' }, { observation }),
    /أُوقف التحكم وإرسال الأوامر التالية/
  );
  assert.equal(armed, false);
  assert.equal(disarmed, 1);
  assert.equal(provider.actions.length, 1);
});

test('disarms input when Android gesture monitoring reports service unavailable', async () => {
  const provider = makeProvider();
  provider.waitForGestureCompletion = async () => ({ completed: false, status: 'service_unavailable' });
  let armed = true;
  let disarmed = 0;
  const runtime = createGameMindAgentRuntime({
    goal: 'test objective',
    provider,
    touchActions,
    getCalibration: () => calibration,
    isInputArmed: () => armed,
    onInputDisarm: () => { armed = false; disarmed++; }
  });
  const observation = await runtime.getAdapter().observe();
  await assert.rejects(
    runtime.getAdapter().execute({ type: 'tap_button', button: 'interact' }, { observation }),
    /انقطعت خدمة الإدخال/
  );
  assert.equal(armed, false);
  assert.equal(disarmed, 1);
  assert.equal(provider.actions.length, 1);
});

test('does not dispatch when Android gesture outcome monitoring is unavailable', async () => {
  const provider = makeProvider();
  delete provider.waitForGestureCompletion;
  let armed = true;
  let disarmed = 0;
  const runtime = createGameMindAgentRuntime({
    goal: 'test objective',
    provider,
    touchActions,
    getCalibration: () => calibration,
    isInputArmed: () => armed,
    onInputDisarm: () => { armed = false; disarmed++; }
  });
  const observation = await runtime.getAdapter().observe();
  await assert.rejects(
    runtime.getAdapter().execute({ type: 'tap_button', button: 'interact' }, { observation }),
    /أُوقف التحكم قبل إرسال أي إدخال/
  );
  assert.equal(armed, false);
  assert.equal(disarmed, 1);
  assert.equal(provider.actions.length, 0);
});

test('cancels a planned input when the agent is aborted before dispatch', async () => {
  const provider = makeProvider();
  const runtime = createGameMindAgentRuntime({ goal: 'test objective',
    provider, touchActions, getCalibration:()=>calibration,
    isInputArmed:()=>true
  });
  const adapter = runtime.getAdapter();
  const observation = await adapter.observe();
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    adapter.execute({type:'tap_button',button:'interact'}, {observation, signal:controller.signal}),
    /تم إيقاف الوكيل/
  );
  assert.equal(provider.actions.length, 0);
});

test('parses JSON plans including fenced model output', () => {
  assert.deepEqual(parsePlan('```json\n{"type":"wait","durationMs":300}\n```'), {
    type: 'wait',
    durationMs: 300
  });
});

test('allows a harmless wait while device input is disarmed', async () => {
  const provider = makeProvider({ plan: '{"type":"wait","durationMs":300}' });
  const runtime = createGameMindAgentRuntime({ goal: 'test objective',
    provider, touchActions, getCalibration:()=>calibration, isInputArmed:()=>false,
    maxActionsPerSession:1
  });
  const result = await runtime.start();
  assert.equal(result.state, 'stopped');
  assert.equal(result.reason, 'action_limit');
  assert.equal(provider.actions.length, 0);
});

test('allows a calibrated interact tap only when OCR finds a visible choice', async () => {
  const provider = makeProvider();
  const runtime = createGameMindAgentRuntime({ goal: 'test objective', provider, touchActions, getCalibration:()=>calibration, isInputArmed:()=>true, maxActionsPerSession: 1 });
  const result = await runtime.start();
  assert.equal(result.state, 'stopped');
  assert.equal(result.reason, 'action_limit');
  assert.deepEqual(provider.actions, [{ type: 'tap', x: 0.5, y: 0.5 }]);
});

test('rejects a tap outside every recognized OCR box', async () => {
  const provider = makeProvider({ plan: '{"type":"move_vector","x":4,"y":0}' });
  const runtime = createGameMindAgentRuntime({ goal: 'test objective', provider, touchActions, getCalibration:()=>calibration, isInputArmed:()=>true });
  const result = await runtime.start();
  assert.equal(result.state, 'error');
  assert.match(result.reason, /غير صالحة/);
  assert.equal(provider.actions.length, 0);
});

test('does not repeat a dispatched action when post-action OCR fails', async () => {
  const provider = makeProvider();
  let recognitionCount = 0;
  provider.recognizeLatestFrame = async () => {
    recognitionCount += 1;
    if (recognitionCount === 2) throw new Error('OCR temporarily unavailable');
    return { text:'PLAY', script:'latin', lines:[{
      text:'PLAY',
      normalizedBox:{left:0.2,top:0.2,right:0.8,bottom:0.8}
    }] };
  };
  provider.executeGameAction = action => {
    provider.actions.push(action);
    provider.setCapturedAtMs(101);
    return true;
  };
  const runtime = createGameMindAgentRuntime({
    goal:'test objective', provider, touchActions,
    getCalibration:()=>calibration, isInputArmed:()=>true,
    maxActionsPerSession:3
  });
  const result = await runtime.start();
  assert.equal(result.state,'error');
  assert.match(result.reason,/OCR temporarily unavailable/);
  assert.equal(provider.actions.length,1);
  assert.equal(recognitionCount,2);
});

test('does not dispatch an action when the initial OCR observation fails', async () => {
  const provider = makeProvider();
  let recognitionCount = 0;
  provider.recognizeLatestFrame = async () => {
    recognitionCount += 1;
    throw new Error('OCR unavailable');
  };
  const runtime = createGameMindAgentRuntime({
    goal:'test objective', provider, touchActions,
    getCalibration:()=>calibration, isInputArmed:()=>true
  });
  const result = await runtime.start();
  assert.equal(result.state,'error');
  assert.match(result.reason,/OCR unavailable/);
  assert.equal(provider.actions.length,0);
  assert.equal(recognitionCount,1);
});

test('does not continue if Android refuses to dispatch the selected-game action', async () => {
  const provider = makeProvider({ accepted: false });
  const runtime = createGameMindAgentRuntime({ goal: 'test objective', provider, touchActions, getCalibration:()=>calibration, isInputArmed:()=>true, maxActionsPerSession: 1 });
  const result = await runtime.start();
  assert.equal(result.state, 'error');
  assert.match(result.reason, /رفض محول اللمس/);
});

test('stops safely when no current screen frame exists', async () => {
  const provider = makeProvider();
  provider.getLatestFrameDataUrl = () => null;
  const runtime = createGameMindAgentRuntime({ goal: 'test objective', provider, touchActions, getCalibration:()=>calibration, isInputArmed:()=>true });
  const result = await runtime.start();
  assert.equal(result.state, 'error');
  assert.match(result.reason, /لا توجد صورة شاشة/);
});

test('refuses calibrated input when the explicit arming gate is closed', async () => {
  const provider = makeProvider();
  const runtime = createGameMindAgentRuntime({ goal: 'test objective',
    provider, touchActions, getCalibration:()=>calibration, isInputArmed:()=>false
  });
  const result = await runtime.start();
  assert.equal(result.state, 'error');
  assert.match(result.reason, /غير صالحة/);
  assert.equal(provider.actions.length, 0);
});

test('refuses to dispatch when calibration is missing', async () => {
  const provider = makeProvider();
  const runtime = createGameMindAgentRuntime({ goal: 'test objective',
    provider, touchActions, getCalibration:()=>null, isInputArmed:()=>true, maxActionsPerSession:1
  });
  const result = await runtime.start();
  assert.equal(result.state, 'error');
  assert.equal(provider.actions.length, 0);
});

test('blocks movement vectors until multimodal visual perception is connected', async () => {
  const provider = makeProvider({ plan: '{"type":"move_vector","x":1,"y":0}' });
  const runtime = createGameMindAgentRuntime({ goal: 'test objective',
    provider, touchActions, getCalibration:()=>calibration, isInputArmed:()=>true,
    maxActionsPerSession:1
  });
  const result = await runtime.start();
  assert.equal(result.state, 'error');
  assert.equal(provider.actions.length, 0);
});

test('allows interaction only for a standalone visible choice, not incidental text', async () => {
  const provider = makeProvider();
  const runtime = createGameMindAgentRuntime({
    goal:'Talk to the visible character',
    provider, touchActions, getCalibration:()=>calibration, isInputArmed:()=>true
  });
  const validate = runtime.getAdapter().validateAction;
  const line = text => ({text,normalizedBox:{left:0.1,top:0.1,right:0.8,bottom:0.2}});
  assert.equal(await validate({type:'tap_button',button:'interact'},{
    perception:{sceneState:'unknown',lines:[line('The next quest says Talk to Katheryne')]}
  }),false);
  assert.equal(await validate({type:'tap_button',button:'interact'},{
    perception:{sceneState:'unknown',lines:[line('Talk to Katheryne')]}
  }),true);
  assert.equal(await validate({type:'tap_button',button:'interact'},{
    perception:{sceneState:'unknown',lines:[line('تحدث مع كاثرين')]}
  }),true);
});

test('rejects raw tap and swipe actions that bypass semantic button validation', async () => {
  const runtime = createGameMindAgentRuntime({
    goal:'استكشف المنطقة', provider:makeProvider(), touchActions,
    getCalibration:()=>calibration, isInputArmed:()=>true
  });
  const validate = runtime.getAdapter().validateAction;
  const context = {perception:{sceneState:'exploration_signal_unverified',lines:[]}};
  assert.equal(await validate({type:'tap',x:0.5,y:0.5},context),false);
  assert.equal(await validate({type:'swipe',startX:0.2,startY:0.5,endX:0.3,endY:0.5,durationMs:200},context),false);
});

test('blocks combat buttons when OCR-only perception cannot verify the scene', async () => {
  const provider = makeProvider({ plan: '{"type":"tap_button","button":"attack"}' });
  const runtime = createGameMindAgentRuntime({ goal: 'test objective',
    provider, touchActions, getCalibration:()=>calibration, isInputArmed:()=>true
  });
  const result = await runtime.start();
  assert.equal(result.state, 'error');
  assert.equal(provider.actions.length, 0);
});

test('exposes the active Genshin pipeline through the generic adapter contract', () => {
  const runtime = createGameMindAgentRuntime({ goal: 'test objective',
    provider: makeProvider(), touchActions,
    getCalibration:()=>calibration, isInputArmed:()=>false
  });
  const adapter = runtime.getAdapter();
  for (const method of ['observe','perceive','plan','validateAction','execute']) {
    assert.equal(typeof adapter[method], 'function');
  }
  assert.equal(Object.isFrozen(adapter), true);
});


test('blocks player movement unless a fresh verified minimap position assessment matches the calibrated map', async () => {
  const provider = makeProvider();
  const runtime = createGameMindAgentRuntime({ goal: 'test objective',
    provider, touchActions, getCalibration:()=>({...calibration,mapIdentity:{mapId:2,region:'Mondstadt',floor:'surface'}}),
    isInputArmed:()=>true, useVision:true
  });
  const validate = runtime.getAdapter().validateAction;
  const base = {
    visual:'الشخصية أمام طريق مفتوح', visionReady:true,
    sceneState:'exploration_signal_unverified',
    frameCapturedAtMs:100,
    minimapIdentityAssessment:{mapId:2,region:'Mondstadt',floor:'surface'}
  };
  assert.equal(await validate({type:'move_vector',x:0.2,y:0.1},{perception:base}),false);
  const verified = {...base,markerCorroboration:{
    available:true,corroborated:true,selectedMarkerMatch:true,playerIdentityVerified:false,
    frameCapturedAtMs:100
  },positionAssessment:{
    verified:true,canGuideMovement:true,confidence:0.95,frameCapturedAtMs:100,
    mapId:2,region:'Mondstadt',floor:'surface'
  },headingAssessment:{
    verified:true,canGuideMovement:true,facingDirectionAvailable:true,
    cameraRotationVerified:true,playerIdentityVerified:true,frameCapturedAtMs:100,
    mapId:2,region:'Mondstadt',floor:'surface'
  }};
  assert.equal(await validate({type:'move_vector',x:0.2,y:0.1},{perception:verified}),true);
  assert.equal(await validate({type:'move_vector',x:0.2,y:0.1},{perception:{
    ...verified,markerCorroboration:{...verified.markerCorroboration,frameCapturedAtMs:99}
  }}),false);
  assert.equal(await validate({type:'move_vector',x:0.2,y:0.1},{perception:{
    ...verified,markerCorroboration:{...verified.markerCorroboration,corroborated:false}
  }}),false);
  assert.equal(await validate({type:'move_vector',x:0.2,y:0.1},{perception:{
    ...verified,markerCorroboration:{...verified.markerCorroboration,selectedMarkerMatch:false}
  }}),false);
  assert.equal(await validate({type:'move_vector',x:0.2,y:0.1},{perception:{
    ...verified,markerCorroboration:{...verified.markerCorroboration,playerIdentityVerified:true}
  }}),false);
  assert.equal(await validate({type:'move_vector',x:0.2,y:0.1},{perception:{
    ...verified,headingAssessment:{...verified.headingAssessment,verified:false}
  }}),false);
  assert.equal(await validate({type:'move_vector',x:0.2,y:0.1},{perception:{
    ...verified,headingAssessment:{...verified.headingAssessment,cameraRotationVerified:false}
  }}),false);
  assert.equal(await validate({type:'move_vector',x:0.2,y:0.1},{perception:{
    ...verified,headingAssessment:{...verified.headingAssessment,frameCapturedAtMs:99}
  }}),false);
  assert.equal(await validate({type:'move_vector',x:0.2,y:0.1},{perception:{
    ...verified,positionAssessment:{...verified.positionAssessment,confidence:0.7}
  }}),false);
  assert.equal(await validate({type:'move_vector',x:0.2,y:0.1},{perception:{
    ...verified,positionAssessment:{...verified.positionAssessment,frameCapturedAtMs:99}
  }}),false);
  assert.equal(await validate({type:'move_vector',x:0.2,y:0.1},{perception:{
    ...verified,positionAssessment:{...verified.positionAssessment,region:'Liyue'}
  }}),false);
  assert.equal(await validate({type:'move_vector',x:0.8,y:0},{perception:verified}),false);
});

test('allows only bounded short camera drags with visual scene analysis', async () => {
  const provider = makeProvider();
  const runtime = createGameMindAgentRuntime({ goal: 'test objective',
    provider, touchActions, getCalibration:()=>calibration,
    isInputArmed:()=>true, useVision:true
  });
  const validate = runtime.getAdapter().validateAction;
  const context = { perception:{ visual:'المشهد يظهر ممراً أمام الشخصية', visionReady:true, sceneState:'exploration_signal_unverified' } };
  assert.equal(await validate({type:'camera_drag',dx:0.3,dy:0.1,durationMs:250},context),true);
  assert.equal(await validate({type:'camera_drag',dx:0.8,dy:0,durationMs:250},context),false);
  assert.equal(await validate({type:'camera_drag',dx:0.2,dy:0,durationMs:700},context),false);
  assert.equal(await validate({type:'camera_drag',dx:0.2,dy:0,durationMs:250},{perception:{visual:'مشهد',visionReady:false}}),false);
  assert.equal(await validate({type:'camera_drag',dx:0.2,dy:0,durationMs:250},{perception:{visual:'',visionReady:true}}),false);
});

test('keeps combat actions disabled until dedicated combat validation exists', async () => {
  const provider = makeProvider();
  const runtime = createGameMindAgentRuntime({ goal: 'test objective',
    provider, touchActions, getCalibration:()=>calibration,
    isInputArmed:()=>true, useVision:true
  });
  const validate = runtime.getAdapter().validateAction;
  assert.equal(await validate({type:'tap_button',button:'attack'},{perception:{lines:[],visual:'مشهد لعبة'}}),false);
  assert.equal(await validate({type:'tap_button',button:'skill'},{perception:{lines:[],visual:'مشهد لعبة'}}),false);
});


test('يتحقق من بقاء إطار الشاشة والتحكم بعد الإجراء قبل التخطيط التالي', async () => {
  const provider = makeProvider();
  const runtime = createGameMindAgentRuntime({ goal: 'test objective',
    provider, touchActions, getCalibration:()=>calibration,
    isInputArmed:()=>true, maxActionsPerSession:1
  });
  const adapter = runtime.getAdapter();
  const observation = await adapter.observe();
  provider.setCapturedAtMs(101);
  assert.equal(await adapter.verifyAction({type:'tap_button',button:'interact'},{observation}), true);
  provider.getLatestFrameDataUrl = () => null;
  assert.equal(await adapter.verifyAction({type:'tap_button',button:'interact'},{observation}), false);
  assert.equal(await adapter.verifyAction({type:'wait',durationMs:200},{observation}), false);
});


test('waits briefly for a delayed post-action frame before running OCR verification', async () => {
  const provider = makeProvider();
  const runtime = createGameMindAgentRuntime({ goal: 'test objective',
    provider, touchActions, getCalibration:()=>calibration, isInputArmed:()=>true
  });
  const adapter = runtime.getAdapter();
  const observation = await adapter.observe();
  setTimeout(() => provider.setCapturedAtMs(101), 150);
  assert.equal(await adapter.verifyAction(
    { type:'tap_button', button:'interact' }, { observation }
  ), true);
  assert.equal(adapter.getLastActionFeedback().status, 'same_scene');
});

test('rejects post-action verification when capture generation changes during OCR',async()=>{
  const provider=makeProvider();
  let generation=8;
  provider.getCaptureContextGeneration=()=>generation;
  provider.recognizeLatestFrame=async()=>{
    generation=9;
    return {text:'PLAY',script:'latin',lines:[{
      text:'PLAY',normalizedBox:{left:0.2,top:0.2,right:0.8,bottom:0.8}
    }]};
  };
  const runtime=createGameMindAgentRuntime({goal:'test objective',
    provider,touchActions,getCalibration:()=>calibration,isInputArmed:()=>true
  });
  const adapter=runtime.getAdapter();
  const observation=await adapter.observe();
  provider.setCapturedAtMs(101);
  assert.equal(await adapter.verifyAction({type:'tap_button',button:'interact'},{observation}),false);
});

test('rejects post-action verification when no newer frame has been captured', async () => {
  const provider = makeProvider();
  const runtime = createGameMindAgentRuntime({ goal: 'test objective',
    provider, touchActions, getCalibration:()=>calibration, isInputArmed:()=>true
  });
  const adapter = runtime.getAdapter();
  const observation = await adapter.observe();
  assert.equal(await adapter.verifyAction(
    { type:'tap_button', button:'interact' }, { observation }
  ), false);
  assert.equal(adapter.getLastActionFeedback().status, 'stale_frame');
});

test('classifies post-action OCR feedback without treating text change as objective success', async () => {
  const provider = makeProvider();
  let ocrText = 'PLAY';
  provider.recognizeLatestFrame = async () => ({ text: ocrText, script: 'latin', lines: [] });
  const runtime = createGameMindAgentRuntime({ goal: 'test objective',
    provider, touchActions, getCalibration:()=>calibration, isInputArmed:()=>true
  });
  const adapter = runtime.getAdapter();
  const observation = await adapter.observe();
  provider.setCapturedAtMs(101);
  assert.equal(await adapter.verifyAction({ type:'tap_button', button:'interact' },{observation}), true);
  assert.deepEqual(adapter.getLastActionFeedback(), {
    status:'same_scene',
    detail:'نص OCR لم يتغير؛ المشهد النصي يبدو ثابتاً فقط'
  });
  ocrText = 'CONTINUE';
  provider.setCapturedAtMs(102);
  assert.equal(await adapter.verifyAction({ type:'tap_button', button:'interact' },{observation}), true);
  assert.equal(adapter.getLastActionFeedback().status, 'text_changed');
  assert.match(adapter.getLastActionFeedback().detail, /لا تعتبر ذلك نجاحاً مؤكداً/);
});

test('fails post-action feedback closed when OCR and captured frame do not match', async () => {
  const provider = makeProvider();
  const frames = [
    'data:image/jpeg;base64,stable-before',
    'data:image/jpeg;base64,stable-before',
    'data:image/jpeg;base64,stable-before',
    'data:image/jpeg;base64,changed-during-ocr'
  ];
  let frameReads = 0;
  provider.getLatestFrameDataUrl = () => frames[frameReads++] || frames[frames.length - 1];
  const runtime = createGameMindAgentRuntime({ goal: 'test objective',
    provider, touchActions, getCalibration:()=>calibration, isInputArmed:()=>true
  });
  const adapter = runtime.getAdapter();
  const observation = await adapter.observe();
  provider.setCapturedAtMs(101);
  assert.equal(await adapter.verifyAction({ type:'tap_button', button:'interact' },{observation}), false);
});


test('classifies combat UI only from explicit OCR objective and result labels', () => {
  const { classifyCombatUiState } = require('../core/game-agent-runtime');
  assert.deepEqual(classifyCombatUiState('Defeat all opponents'), {
    status:'combat_objective_visible', confidence:'explicit_text', verified:false
  });
  assert.equal(classifyCombatUiState('Wave 2/3').status,'combat_objective_visible');
  assert.equal(classifyCombatUiState('Opponents Defeated').status,'combat_result_screen');
  assert.equal(classifyCombatUiState('Claim Reward').status,'combat_choice_visible');
  assert.equal(classifyCombatUiState('Elemental Skill').status,'combat_controls_visible');
  assert.equal(classifyCombatUiState('Elemental Burst').status,'combat_controls_visible');
  assert.equal(classifyCombatUiState('Switch Character').status,'combat_controls_visible');
  assert.equal(classifyCombatUiState('Bright red health bar').status,'unknown');
  assert.equal(classifyCombatUiState('Attack Skill Burst').status,'unknown');
});

test('analyzes calibrated player and enemy health-bar color regions conservatively', () => {
  const width=20,height=10,data=new Uint8ClampedArray(width*height*4);
  for(let y=0;y<height;y++)for(let x=0;x<width;x++){
    const i=(y*width+x)*4;
    if(x<10){data[i]=30;data[i+1]=210;data[i+2]=45;data[i+3]=255;}
    else {data[i]=210;data[i+1]=35;data[i+2]=30;data[i+3]=255;}
  }
  const result=analyzeCalibratedHealthBars({width,height,data},[
    {role:'player',left:0,top:0,right:0.5,bottom:1},
    {role:'enemy',left:0.5,top:0,right:1,bottom:1}
  ]);
  assert.equal(result.status,'calibrated_color_regions_analyzed');
  assert.equal(result.bars[0].role,'player');
  assert.equal(result.bars[0].colorCoverage,1);
  assert.equal(result.bars[1].role,'enemy');
  assert.equal(result.bars[1].colorCoverage,1);
  assert.equal(result.bars[0].fillExtentEstimate,1);
  const partialData=new Uint8ClampedArray(width*height*4);
  for(let y=0;y<height;y++)for(let x=0;x<width;x++){
    const i=(y*width+x)*4;
    if(x<5){partialData[i]=30;partialData[i+1]=210;partialData[i+2]=45;}
    else {partialData[i]=35;partialData[i+1]=35;partialData[i+2]=35;}
    partialData[i+3]=255;
  }
  const partial=analyzeCalibratedHealthBars({width,height,data:partialData},[
    {role:'player',left:0,top:0,right:0.5,bottom:1}
  ]);
  assert.equal(partial.bars[0].fillExtentEstimate,0.5);
  assert.equal(partial.bars[0].verified,false);
  assert.ok(result.bars.every(bar=>bar.verified===false));
  assert.equal(analyzeCalibratedHealthBars(null,[]).status,'unavailable');
});

test('reports explicit combat HP and level OCR without estimating health bars', () => {
  const hp = classifyCombatStatusSignals('HP: 85%\nLv. 90\nEnemy');
  assert.equal(hp.status,'explicit_hp_text_visible');
  assert.deepEqual(hp.hpReadings.map(item=>item.value),[85]);
  assert.deepEqual(hp.levelReadings.map(item=>item.level),[90]);
  assert.equal(hp.healthEstimate,null);
  assert.equal(hp.verified,false);
  const levelOnly = classifyCombatStatusSignals('Level 88');
  assert.equal(levelOnly.status,'combat_level_text_visible');
  assert.equal(levelOnly.healthEstimate,null);
  assert.equal(classifyCombatStatusSignals('Bright red health bar').status,'unknown');
  assert.equal(classifyCombatStatusSignals('HP: 150%').status,'unknown');
});

test('matches OCR combat labels only near their calibrated control points', () => {
  const result = matchCombatControlLabels([
    { text:'Elemental Skill', normalizedBox:{left:0.78,top:0.52,right:0.86,bottom:0.60} },
    { text:'Attack', normalizedBox:{left:0.86,top:0.66,right:0.94,bottom:0.74} },
    { text:'Elemental Burst', normalizedBox:{left:0.1,top:0.1,right:0.2,bottom:0.2} }
  ], calibration);
  assert.equal(result.status,'candidates_found');
  assert.equal(result.matches.length,2);
  assert.ok(result.matches.every(item=>item.verified===false&&item.canDispatch===false));
  assert.equal(result.matches.some(item=>item.control==='skill'),true);
  assert.equal(result.matches.some(item=>item.control==='attack'),true);
  assert.equal(matchCombatControlLabels([], calibration).status,'no_matching_labels');
  const duplicate = matchCombatControlLabels([
    { text:'Attack', normalizedBox:{left:0.86,top:0.66,right:0.94,bottom:0.74} },
    { text:'Normal Attack', normalizedBox:{left:0.85,top:0.65,right:0.95,bottom:0.75} }
  ], calibration);
  assert.equal(duplicate.status,'ambiguous_candidates');
  assert.ok(duplicate.matches.every(item=>item.ambiguityReason==='multiple_ocr_labels_for_same_control'));
  const invalidBounds = matchCombatControlLabels([
    { text:'Attack', normalizedBox:{left:-0.2,top:0.66,right:0.1,bottom:0.74} }
  ], calibration);
  assert.equal(invalidBounds.status,'no_matching_labels');
});

test('classifies only explicit OCR evidence for dialogue, menus, and loading', () => {
  const { classifyOcrSceneState } = require('../core/game-agent-runtime');
  assert.equal(classifyOcrSceneState('PLAY', 'Loading...'), 'loading');
  assert.equal(classifyOcrSceneState('PLAY', 'Settings'), 'menu');
  assert.equal(classifyOcrSceneState('PLAY', 'Choose your response'), 'dialogue');
  assert.equal(classifyOcrSceneState('PLAY', 'A new unrelated phrase'), 'text_changed');
  assert.equal(classifyOcrSceneState('', '   '), 'unknown');
  assert.equal(classifyOcrSceneState('', 'random text'), 'unknown');
  assert.equal(classifyOcrSceneState('PLAY', 'PLAY'), 'same_scene');
});

test('classifies explicit quest and challenge completion text as unverified only', () => {
  const { classifyOcrSceneState } = require('../core/game-agent-runtime');
  assert.equal(classifyOcrSceneState('PLAY', 'Quest completed'), 'completion_text_unverified');
  assert.equal(classifyOcrSceneState('PLAY', 'Challenge completed'), 'completion_text_unverified');
  assert.equal(classifyOcrSceneState('PLAY', 'اكتملت المهمة'), 'completion_text_unverified');
  assert.equal(classifyOcrSceneState('PLAY', 'Quest completion progress'), 'text_changed');
});

test('does not infer a menu or dialogue from ambiguous words', () => {
  const { classifyOcrSceneState } = require('../core/game-agent-runtime');
  assert.equal(classifyOcrSceneState('PLAY', 'Continue'), 'text_changed');
  assert.equal(classifyOcrSceneState('PLAY', 'Talk'), 'text_changed');
  assert.equal(classifyOcrSceneState('PLAY', 'Loading screen background'), 'text_changed');
});


test('adds exact map marker candidates to perception as non-authoritative context', async () => {
  const provider=makeProvider({plan:'{"type":"wait","durationMs":500}'});
  let received=null;
  provider.getObjectiveMapCandidates=async input=>{
    received=input;
    return [{marker:{id:'m-1',title:'Windrise Statue'},evidence:{goalTitleMatch:true,screenTitleMatch:false},hasCoordinates:true,screenTitleVisible:false,requiresWorldPositionConfirmation:true,autoNavigationAllowed:false}];
  };
  const runtime=createGameMindAgentRuntime({
    goal:'Reach Windrise Statue',provider,touchActions,
    getCalibration:()=>calibration,isInputArmed:()=>false
  });
  const observation=await runtime.getAdapter().observe();
  const perception=await runtime.getAdapter().perceive(observation);
  assert.deepEqual(received,{goal:'Reach Windrise Statue',parentGoal:'Reach Windrise Statue',
    stepId:null,stepLabel:null,mapIdentity:null,frameCapturedAtMs:100,visibleText:'PLAY'});
  assert.equal(perception.mapCandidates.length,1);
  assert.equal(perception.mapCandidates[0].autoNavigationAllowed,false);
  let prompt='';
  provider.generateText=async value=>{prompt=value;return '{"type":"wait","durationMs":500}';};
  await runtime.getAdapter().plan(perception);
  assert.match(prompt,/نتائج فهرس الخريطة.*مرشّحات بحث فقط/);
  assert.match(prompt,/لا تختَر نقطة انتقال ولا تتحرك نحو مرشّح اعتماداً على الفهرس وحده/);
  assert.match(prompt,/positionAssessment.*verified:true.*canGuideMovement:true/);
  assert.match(prompt,/calibrated_minimap/);
});

test('searches map candidates for the active substep and associates only exact goal-title matches',async()=>{
 const provider=makeProvider({plan:'{"type":"wait","durationMs":500}'});
 let received=null;
 provider.getObjectiveMapCandidates=async input=>{
  received=input;
  return [
   {marker:{id:'chest-marker',title:'Chest'},evidence:{goalTitleMatch:true,screenTitleMatch:false},autoNavigationAllowed:true},
   {marker:{id:'unrelated-marker',title:'Statue'},evidence:{goalTitleMatch:false,screenTitleMatch:true},autoNavigationAllowed:true}
  ];
 };
 const runtime=createGameMindAgentRuntime({goal:'Complete the domain',provider,touchActions,
  getCalibration:()=>calibration,isInputArmed:()=>false});
 runtime.setTaskSteps(['Find the chest','Open the domain gate']);
 const observation=await runtime.getAdapter().observe();
 const perception=await runtime.getAdapter().perceive(observation);
 assert.deepEqual(received,{goal:'Find the chest',parentGoal:'Complete the domain',
  stepId:'step-1',stepLabel:'Find the chest',visibleText:'PLAY'});
 assert.equal(perception.activeTaskStep.id,'step-1');
 assert.equal(perception.mapCandidates.length,2);
 assert.equal(perception.mapCandidates[0].taskStepId,'step-1');
 assert.equal(perception.mapCandidates[0].taskStepMatch,true);
 assert.equal(perception.mapCandidates[0].autoNavigationAllowed,false);
 assert.equal(perception.mapCandidates[1].taskStepId,null);
 assert.equal(perception.mapCandidates[1].taskStepMatch,false);
 assert.equal(perception.mapCandidates[1].autoNavigationAllowed,false);
 const stepEvidence=runtime.getTaskProgress().evidence.find(item=>item.type==='step_map_candidates');
 assert.equal(stepEvidence.stepId,'step-1');
 assert.deepEqual(stepEvidence.markerIds,['chest-marker']);
 let prompt='';
 provider.generateText=async value=>{prompt=value;return '{"type":"wait","durationMs":500}';};
 await runtime.getAdapter().plan(perception);
 assert.match(prompt,/الخطوة الفرعية النشطة/);
 assert.match(prompt,/taskStepMatch:true/);
});

test('records an empty current step search instead of retaining stale map candidates',async()=>{
 const provider=makeProvider({plan:'{"type":"wait","durationMs":500}'});
 let calls=0;
 provider.getObjectiveMapCandidates=async()=>++calls===1
  ?[{marker:{id:'old-chest',title:'Chest'},evidence:{goalTitleMatch:true}}]:[];
 const runtime=createGameMindAgentRuntime({goal:'Complete the domain',provider,touchActions,
  getCalibration:()=>calibration,isInputArmed:()=>false});
 runtime.setTaskSteps(['Find the chest']);
 let observation=await runtime.getAdapter().observe();
 await runtime.getAdapter().perceive(observation);
 observation=await runtime.getAdapter().observe();
 await runtime.getAdapter().perceive(observation);
 const latest=[...runtime.getTaskProgress().evidence].reverse().find(item=>item.type==='step_map_candidates');
 assert.equal(latest.stepId,'step-1');
 assert.deepEqual(latest.markerIds,[]);
 assert.match(latest.summary,/لم تظهر مرشحات/);
});

test('drops catalog results if calibration changes while the lookup is pending',async()=>{
 const provider=makeProvider({plan:'{"type":"wait","durationMs":500}'});
 let activeCalibration={...calibration,mapIdentity:{mapId:1,region:'Mondstadt',floor:'Surface'}};
 provider.getObjectiveMapCandidates=async()=>{
  activeCalibration={...activeCalibration,mapIdentity:{mapId:2,region:'Liyue',floor:'Surface'}};
  return [{marker:{id:'stale-map-marker',title:'Chest'},evidence:{goalTitleMatch:true}}];
 };
 const runtime=createGameMindAgentRuntime({goal:'Find a chest',provider,touchActions,
  getCalibration:()=>activeCalibration,isInputArmed:()=>false});
 runtime.setTaskSteps(['Find the chest']);
 const observation=await runtime.getAdapter().observe();
 const perception=await runtime.getAdapter().perceive(observation);
 assert.deepEqual(perception.mapCandidates,[]);
 const latest=[...runtime.getTaskProgress().evidence].reverse().find(item=>item.type==='step_map_candidates');
 assert.deepEqual(latest.markerIds,[]);
});

test('drops catalog results if the live frame changes while the lookup is pending',async()=>{
 const provider=makeProvider({plan:'{"type":"wait","durationMs":500}'});
 provider.getObjectiveMapCandidates=async()=>{provider.setCapturedAtMs(101);return [
  {marker:{id:'stale-marker',title:'Chest'},evidence:{goalTitleMatch:true}}
 ];};
 const runtime=createGameMindAgentRuntime({goal:'Find a chest',provider,touchActions,
  getCalibration:()=>({...calibration,mapIdentity:{mapId:1,region:'Mondstadt',floor:'Surface'}}),
  isInputArmed:()=>false});
 runtime.setTaskSteps(['Find the chest']);
 const observation={frame:'data:image/jpeg;base64,ZmFrZQ==',frameCapturedAtMs:100,
  ocr:{text:'Chest',lines:[]},vision:'',visionReady:false};
 const perception=await runtime.getAdapter().perceive(observation);
 assert.deepEqual(perception.mapCandidates,[]);
 const latest=[...runtime.getTaskProgress().evidence].reverse().find(item=>item.type==='step_map_candidates');
 assert.deepEqual(latest.markerIds,[]);
});

test('moves map candidate search to the next unverified task substep',async()=>{
 const provider=makeProvider({plan:'{"type":"wait","durationMs":500}'});
 const searched=[];
 provider.getObjectiveMapCandidates=async input=>{
  searched.push(input);
  return [{marker:{id:'candidate-'+searched.length,title:'Marker'},evidence:{goalTitleMatch:true}}];
 };
 const runtime=createGameMindAgentRuntime({goal:'Complete the domain',provider,touchActions,
  getCalibration:()=>calibration,isInputArmed:()=>false});
 runtime.setTaskSteps(['Find the chest','Open the gate']);
 runtime.confirmTaskStep('step-1',{userConfirmed:true});
 provider.verifyTaskStepCompletion=async()=>true;
 await runtime.verifyTaskStep('step-1',{userConfirmed:true});
 const observation=await runtime.getAdapter().observe();
 await runtime.getAdapter().perceive(observation);
 assert.equal(searched[0].goal,'Open the gate');
 assert.equal(searched[0].stepId,'step-2');
});

test('remembers only user-confirmed map visits and hides visited candidates for the current session', async()=>{
 const provider=makeProvider({plan:'{"type":"wait","durationMs":500}'});
 provider.getObjectiveMapCandidates=async()=>[
  {marker:{id:'marker-a',title:'Windrise Chest'},autoNavigationAllowed:false},
  {marker:{id:'marker-b',title:'Windrise Statue'},autoNavigationAllowed:false}
 ];
 const runtime=createGameMindAgentRuntime({goal:'Find a chest',provider,touchActions,
  getCalibration:()=>calibration,isInputArmed:()=>false});
 const adapter=runtime.getAdapter();
 let observation=await adapter.observe();
 let perception=await adapter.perceive(observation);
 assert.equal(perception.mapCandidates.length,2);
 assert.equal(runtime.getSessionMemory().visitedMapCandidateCount,0);
 assert.equal(runtime.confirmMapCandidateVisited('marker-a').available,false);
 assert.equal(runtime.confirmMapCandidateVisited('not-in-results',{userConfirmed:true}).available,false);
 assert.equal(runtime.confirmMapCandidateVisited('marker-a',{userConfirmed:true}).available,true);
 observation=await adapter.observe();
 perception=await adapter.perceive(observation);
 assert.deepEqual(perception.mapCandidates.map(x=>x.marker.id),['marker-b']);
 assert.deepEqual(perception.sessionMemory.visitedMapCandidateIds,['marker-a']);
});

test('clears visited map memory when the stopped session goal changes',()=>{
 const provider=makeProvider({plan:'{"type":"wait","durationMs":500}'});
 provider.getObjectiveMapCandidates=async()=>[{marker:{id:'marker-a',title:'Chest'}}];
 const runtime=createGameMindAgentRuntime({goal:'Find a chest',provider,touchActions,
  getCalibration:()=>calibration,isInputArmed:()=>false});
 runtime.getAdapter().perceive({frameCapturedAtMs:100,ocr:{text:'PLAY',lines:[]}});
 assert.equal(runtime.confirmMapCandidateVisited('marker-a',{userConfirmed:true}).available,true);
 runtime.setGoal('Find a statue');
 assert.equal(runtime.getSessionMemory().visitedMapCandidateCount,0);
});

test('separates OCR text changes from unverified objective text signals',()=>{
 const first=classifyTaskProgressChange('Find a chest','','PLAY');
 assert.equal(first.status,'initial_observation');
 const same=classifyTaskProgressChange('Find a chest','PLAY','PLAY');
 assert.equal(same.status,'same_scene');
 const objective=classifyTaskProgressChange('Find a chest','PLAY','Chest');
 assert.equal(objective.status,'objective_text_signal_unverified');
 assert.equal(objective.verified,false);
 const changed=classifyTaskProgressChange('Find a chest','PLAY','A new region');
 assert.equal(changed.status,'text_changed_unconfirmed');
 assert.equal(changed.verified,false);
 assert.equal(classifyTaskProgressChange('Find a chest','PLAY','').status,'unknown');
});

test('tracks objective text signals without treating them as verified task progress',async()=>{
 const provider=makeProvider();
 const texts=['PLAY','Chest','A new region'];
 provider.recognizeLatestFrame=async()=>({text:texts.shift(),lines:[]});
 const runtime=createGameMindAgentRuntime({goal:'Find a chest',provider,touchActions,
  getCalibration:()=>calibration,isInputArmed:()=>false});
 provider.setCapturedAtMs(100);
 const first=await runtime.getAdapter().observe();
 assert.equal(first.taskProgressSignal.status,'initial_observation');
 provider.setCapturedAtMs(200);
 const second=await runtime.getAdapter().observe();
 assert.equal(second.taskProgressSignal.status,'objective_text_signal_unverified');
 assert.equal(runtime.getTaskProgress().progressSignal.verified,false);
 await runtime.getAdapter().perceive(second);
 assert.ok(runtime.getTaskProgress().evidence.some(item=>item.type==='objective_text_signal_unverified'));
 provider.setCapturedAtMs(300);
 const third=await runtime.getAdapter().observe();
 assert.equal(third.taskProgressSignal.status,'text_changed_unconfirmed');
 assert.equal(runtime.getTaskProgress().completionVerified,false);
});

test('keeps a bounded in-session context of recent observations and clears it on goal change',async()=>{
 const provider=makeProvider();
 const runtime=createGameMindAgentRuntime({goal:'Find a chest',provider,touchActions,
  getCalibration:()=>calibration,isInputArmed:()=>false});
 for(let i=0;i<14;i++){
  provider.getLatestFrameCapturedAtMs=()=>100+i;
  await runtime.getAdapter().observe();
  await runtime.getAdapter().perceive({frameCapturedAtMs:100+i,ocr:{text:'Visible scene '+i,lines:[]},vision:'A visible landmark'});
 }
 const memory=runtime.getSessionMemory();
 assert.equal(memory.recentContext.length,12);
 assert.equal(memory.recentContext.at(-1).textSummary,'Visible scene 13');
 assert.equal(memory.recentContext.at(-1).visualSummary,'A visible landmark');
 assert.equal(runtime.getTaskProgress().recentContext.length,6);
 runtime.setGoal('Find a statue');
 assert.deepEqual(runtime.getSessionMemory().recentContext,[]);
 assert.deepEqual(runtime.getTaskProgress().recentContext,[]);
 assert.equal(runtime.getTaskProgress().progressSignal.status,'unknown');
});

test('records observations and map suggestions as evidence without claiming completion',async()=>{
 const provider=makeProvider({plan:'{"type":"wait","durationMs":500}'});
 provider.getObjectiveMapCandidates=async()=>[{marker:{id:'map-1',title:'Chest'}}];
 const updates=[];
 const runtime=createGameMindAgentRuntime({goal:'Find a chest',provider,touchActions,
  getCalibration:()=>calibration,isInputArmed:()=>false,
  onTaskProgressChange:value=>updates.push(value)});
 const observation=await runtime.getAdapter().observe();
 await runtime.getAdapter().perceive(observation);
 const progress=runtime.getTaskProgress();
 assert.equal(progress.status,'in_progress');
 assert.equal(progress.completionVerified,false);
 assert.equal(progress.observationCount,1);
 assert.equal(progress.candidateSuggestionCount,1);
 assert.ok(progress.evidence.some(item=>item.type==='map_candidates'&&item.source==='catalog_search_only'));
 assert.ok(updates.length>=2);
});

test('records completion only after the independent completion verifier returns true',async()=>{
 const provider=makeProvider({plan:'{"done":true}'});
 provider.verifyGoalCompletion=async()=>true;
 const runtime=createGameMindAgentRuntime({goal:'Open the named waypoint',provider,touchActions,
  getCalibration:()=>calibration,isInputArmed:()=>false});
 const result=await runtime.start();
 assert.equal(result.state,'stopped');
 const progress=runtime.getTaskProgress();
 assert.equal(progress.status,'completion_verified');
 assert.equal(progress.completionVerified,true);
 assert.ok(progress.evidence.some(item=>item.type==='completion_verified'));
});

test('does not record completion when the independent verifier rejects it',async()=>{
 const provider=makeProvider({plan:'{"done":true}'});
 provider.verifyGoalCompletion=async()=>false;
 const runtime=createGameMindAgentRuntime({goal:'Open the named waypoint',provider,touchActions,
  getCalibration:()=>calibration,isInputArmed:()=>false});
 const result=await runtime.start();
 assert.equal(result.state,'error');
 assert.equal(runtime.getTaskProgress().completionVerified,false);
});

test('exports and restores a checkpoint only for the same goal and map identity',()=>{
 const calibrationWithIdentity={...calibration,mapIdentity:{mapId:7,region:'Mondstadt',floor:'surface'}};
 const provider=makeProvider({plan:'{"type":"wait","durationMs":500}'});
 provider.getObjectiveMapCandidates=async()=>[{marker:{id:'marker-checkpoint',title:'Chest'}}];
 const runtime=createGameMindAgentRuntime({goal:'Find a chest',provider,touchActions,
  getCalibration:()=>calibrationWithIdentity,isInputArmed:()=>false});
 runtime.getAdapter().perceive({frameCapturedAtMs:100,ocr:{text:'Visible chest',lines:[]}});
 assert.equal(runtime.confirmMapCandidateVisited('marker-checkpoint',{userConfirmed:true}).available,true);
 const checkpoint=runtime.exportSessionCheckpoint();
 const restored=createGameMindAgentRuntime({goal:'Find a chest',provider:makeProvider({plan:'{"type":"wait","durationMs":500}'}),
  touchActions,getCalibration:()=>calibrationWithIdentity,isInputArmed:()=>false});
 const result=restored.restoreSessionCheckpoint(checkpoint);
 assert.equal(result.available,true);
 assert.equal(result.restoredVisitedCount,1);
 assert.equal(restored.getSessionMemory().visitedMapCandidateCount,1);
 assert.equal(restored.getTaskProgress().completionVerified,false);
 assert.ok(restored.getTaskProgress().evidence.every(item=>item.source==='restored_historical_record'));
});

test('rejects restoring a checkpoint after goal or map identity changes',()=>{
 const provider=makeProvider({plan:'{"type":"wait","durationMs":500}'});
 const checkpointRuntime=createGameMindAgentRuntime({goal:'Find a chest',provider,touchActions,
  getCalibration:()=>({...calibration,mapIdentity:{mapId:7,region:'Mondstadt',floor:'surface'}}),
  isInputArmed:()=>false});
 const checkpoint=checkpointRuntime.exportSessionCheckpoint();
 const wrongGoal=createGameMindAgentRuntime({goal:'Find a statue',provider:makeProvider({plan:'{"type":"wait","durationMs":500}'}),
  touchActions,getCalibration:()=>({...calibration,mapIdentity:{mapId:7,region:'Mondstadt',floor:'surface'}}),isInputArmed:()=>false});
 assert.equal(wrongGoal.restoreSessionCheckpoint(checkpoint).available,false);
 const wrongMap=createGameMindAgentRuntime({goal:'Find a chest',provider:makeProvider({plan:'{"type":"wait","durationMs":500}'}),
  touchActions,getCalibration:()=>({...calibration,mapIdentity:{mapId:8,region:'Mondstadt',floor:'surface'}}),isInputArmed:()=>false});
 assert.equal(wrongMap.restoreSessionCheckpoint(checkpoint).available,false);
});

test('parses only bounded plain-text task step suggestions',()=>{
 assert.deepEqual(parseTaskStepSuggestions('{"steps":["Reach the entrance","Complete the trial"]}'),
  ['Reach the entrance','Complete the trial']);
 assert.throws(()=>parseTaskStepSuggestions('{"steps":["ok",3]}'));
 assert.throws(()=>parseTaskStepSuggestions('{"steps":[]}'));
 assert.throws(()=>parseTaskStepSuggestions(JSON.stringify({steps:Array(13).fill('step')})));
});

test('grounds AI task suggestions in the same current OCR frame',async()=>{
 const provider=makeProvider();
 let prompt='';
 provider.recognizeLatestFrame=async()=>({text:'Domain Entrance PLAY',lines:[]});
 provider.generateText=async value=>{
  prompt=value;
  return '{"steps":["Inspect the visible entrance"]}';
 };
 const runtime=createGameMindAgentRuntime({goal:'Complete the domain',provider,touchActions,
  getCalibration:()=>calibration,isInputArmed:()=>false});
 const result=await runtime.suggestTaskSteps();
 assert.equal(result.available,true);
 assert.match(prompt,/مصدر السياق: OCR من الإطار الحالي/);
 assert.match(prompt,/Domain Entrance PLAY/);
 assert.match(prompt,/sceneState=/);
 assert.equal(runtime.getTaskProgress().evidence.at(-1).source,'ai_planner_with_current_frame_ocr');
 assert.equal(runtime.getTaskProgress().evidence.at(-1).capturedAtMs,100);
});

test('avoids proposing task steps already present in the approved plan',async()=>{
 const provider=makeProvider();
 let prompt='';
 provider.generateText=async value=>{
  prompt=value;
  return '{"steps":["Reach the entrance","Inspect the visible gate"]}';
 };
 const runtime=createGameMindAgentRuntime({goal:'Complete the domain',provider,touchActions,
  getCalibration:()=>calibration,isInputArmed:()=>false});
 runtime.setTaskSteps(['Reach the entrance']);
 const result=await runtime.suggestTaskSteps();
 assert.equal(result.available,true);
 assert.deepEqual(result.steps,['Inspect the visible gate']);
 assert.match(prompt,/existingSteps/);
 assert.match(runtime.getTaskProgress().evidence.at(-1).summary,/1 اقتراحات مكررة حُذفت/);
});

test('uses multimodal vision for task suggestions when explicitly enabled',async()=>{
 const provider=makeProvider();
 let prompt='';
 let visionCalls=0;
 provider.analyzeLatestFrame=async(description)=>{
  visionCalls++;
  assert.match(description,/لا تقترح إجراءات/);
  return 'تظهر بوابة تحدٍ وأيقونة تفاعل قرب المدخل';
 };
 provider.generateText=async value=>{
  prompt=value;
  return '{"steps":["Inspect the visible challenge entrance"]}';
 };
 const runtime=createGameMindAgentRuntime({goal:'Complete the domain',provider,touchActions,
  getCalibration:()=>calibration,isInputArmed:()=>false,useVision:true});
 const result=await runtime.suggestTaskSteps();
 assert.equal(result.available,true);
 assert.equal(result.visionUsed,true);
 assert.equal(visionCalls,1);
 assert.match(prompt,/وصف العناصر المرئية/);
 assert.match(prompt,/بوابة تحدٍ وأيقونة تفاعل/);
 assert.match(prompt,/استخدام الرؤية متعددة الوسائط: نعم/);
 assert.equal(runtime.getTaskProgress().evidence.at(-1).source,'ai_planner_with_current_frame_ocr_and_vision');
});

test('rejects task suggestions when the frame changes during multimodal vision',async()=>{
 const provider=makeProvider();
 let frame='data:image/jpeg;base64,stable';
 provider.analyzeLatestFrame=async()=>{
  frame='data:image/jpeg;base64,changed';
  return 'تظهر بوابة';
 };
 provider.generateText=async()=> '{"steps":["Enter the gate"]}';
 const runtime=createGameMindAgentRuntime({goal:'Complete the domain',provider,touchActions,
  getCalibration:()=>calibration,isInputArmed:()=>false,useVision:true});
 const result=await runtime.suggestTaskSteps();
 assert.equal(result.available,false);
 assert.match(result.reason,/تغيرت الشاشة أثناء تحليل الرؤية/);
 assert.deepEqual(runtime.getTaskProgress().suggestedSteps,[]);
});

test('requires a ready multimodal model before using vision in task suggestions',async()=>{
 const provider=makeProvider();
 provider.isVisionReady=()=>false;
 const runtime=createGameMindAgentRuntime({goal:'Complete the domain',provider,touchActions,
  getCalibration:()=>calibration,isInputArmed:()=>false,useVision:true});
 const result=await runtime.suggestTaskSteps();
 assert.equal(result.available,false);
 assert.match(result.reason,/نموذج الرؤية غير جاهز/);
});

test('rejects AI task suggestions if the screen changes during OCR capture',async()=>{
 const provider=makeProvider();
 let frame='data:image/jpeg;base64,first';
 provider.getLatestFrameDataUrl=()=>frame;
 provider.recognizeLatestFrame=async()=>{
  frame='data:image/jpeg;base64,second';
  return {text:'PLAY',lines:[]};
 };
 provider.generateText=async()=> '{"steps":["Do something"]}';
 const runtime=createGameMindAgentRuntime({goal:'Explore the domain',provider,touchActions,
  getCalibration:()=>calibration,isInputArmed:()=>false});
 const result=await runtime.suggestTaskSteps();
 assert.equal(result.available,false);
 assert.match(result.reason,/تغيرت الشاشة/);
 assert.deepEqual(runtime.getTaskProgress().suggestedSteps,[]);
});

test('AI task suggestions remain unapproved until explicit user approval',async()=>{
 const provider=makeProvider();
 provider.generateText=async prompt=>{
  assert.match(prompt,/لا تخترع أسماء أماكن/);
  return '{"steps":["Reach the entrance","Complete the trial"]}';
 };
 const runtime=createGameMindAgentRuntime({goal:'Complete the domain',provider,touchActions,
  getCalibration:()=>calibration,isInputArmed:()=>false});
 const suggestion=await runtime.suggestTaskSteps();
 assert.equal(suggestion.available,true);
 assert.equal(suggestion.approved,false);
 assert.equal(runtime.getTaskProgress().steps.length,0);
 assert.deepEqual(runtime.getTaskProgress().suggestedSteps,['Reach the entrance','Complete the trial']);
 assert.equal(runtime.approveSuggestedTaskSteps().available,false);
 const approved=runtime.approveSuggestedTaskSteps({userConfirmed:true});
 assert.equal(approved.available,true);
 assert.equal(runtime.getTaskProgress().steps.length,2);
 assert.equal(runtime.getTaskProgress().suggestedSteps.length,0);
 assert.ok(runtime.getTaskProgress().evidence.some(item=>item.type==='task_steps_approved'));
});

test('discards an AI suggestion that returns after the goal changes',async()=>{
 let resolveGeneration;
 const provider=makeProvider();
 provider.generateText=()=>new Promise(resolve=>{resolveGeneration=resolve;});
 const runtime=createGameMindAgentRuntime({goal:'Explore the domain',provider,touchActions,
  getCalibration:()=>calibration,isInputArmed:()=>false});
 const pending=runtime.suggestTaskSteps();
 runtime.setGoal('Find a waypoint');
 resolveGeneration('{"steps":["Reach the waypoint"]}');
 const result=await pending;
 assert.equal(result.available,false);
 assert.deepEqual(runtime.getTaskProgress().suggestedSteps,[]);
});
test('clears AI step suggestions when the goal changes',async()=>{
 const provider=makeProvider();
 provider.generateText=async()=>'{"steps":["Find the entrance"]}';
 const runtime=createGameMindAgentRuntime({goal:'Explore the domain',provider,touchActions,
  getCalibration:()=>calibration,isInputArmed:()=>false});
 assert.equal((await runtime.suggestTaskSteps()).available,true);
 runtime.setGoal('Find a waypoint');
 assert.deepEqual(runtime.getTaskProgress().suggestedSteps,[]);
});

test('sets ordered task steps and distinguishes user confirmation from verification',async()=>{
 const provider=makeProvider({plan:'{"type":"wait","durationMs":500}'});
 provider.verifyTaskStepCompletion=async()=>true;
 const runtime=createGameMindAgentRuntime({goal:'Complete the domain',provider,touchActions,
  getCalibration:()=>calibration,isInputArmed:()=>false});
 assert.equal(runtime.setTaskSteps(['Reach the entrance','Clear the challenge']).available,true);
 let progress=runtime.getTaskProgress();
 assert.equal(progress.stepCounts.pending,2);
 assert.equal(runtime.confirmTaskStep('step-2',{userConfirmed:true}).available,false);
 assert.equal(runtime.confirmTaskStep('step-1',{userConfirmed:true}).available,true);
 assert.equal(runtime.getTaskProgress().stepCounts.userConfirmed,1);
 assert.equal(runtime.getTaskProgress().stepCounts.verified,0);
 assert.equal((await runtime.verifyTaskStep('step-1',{userConfirmed:true})).available,true);
 assert.equal(runtime.getTaskProgress().stepCounts.verified,1);
 assert.equal(runtime.confirmTaskStep('step-2',{userConfirmed:true}).available,true);
 assert.equal((await runtime.verifyTaskStep('step-2',{userConfirmed:true})).available,true);
 assert.equal(runtime.getTaskProgress().stepCounts.verified,2);
 assert.equal(runtime.getTaskProgress().completionVerified,false);
});

test('does not accept duplicate confirmation for an already user-confirmed step',()=>{
 const runtime=createGameMindAgentRuntime({goal:'Complete the domain',provider:makeProvider(),touchActions,
  getCalibration:()=>calibration,isInputArmed:()=>false});
 runtime.setTaskSteps(['Reach the entrance']);
 assert.equal(runtime.confirmTaskStep('step-1',{userConfirmed:true}).available,true);
 assert.equal(runtime.confirmTaskStep('step-1',{userConfirmed:true}).available,false);
});

test('does not verify task steps without an independent verifier',async()=>{
 const runtime=createGameMindAgentRuntime({goal:'Explore the domain',provider:makeProvider(),touchActions,
  getCalibration:()=>calibration,isInputArmed:()=>false});
 runtime.setTaskSteps(['Find the entrance']);
 runtime.confirmTaskStep('step-1',{userConfirmed:true});
 const result=await runtime.verifyTaskStep('step-1',{userConfirmed:true});
 assert.equal(result.available,false);
 assert.equal(runtime.getTaskProgress().stepCounts.verified,0);
});

test('exports task steps as historical and resets them when goal changes',()=>{
 const runtime=createGameMindAgentRuntime({goal:'Find a chest',provider:makeProvider(),touchActions,
  getCalibration:()=>calibration,isInputArmed:()=>false});
 runtime.setTaskSteps(['Reach the marker','Open the chest']);
 const checkpoint=JSON.parse(runtime.exportSessionCheckpoint());
 assert.equal(checkpoint.steps.length,2);
 const restored=createGameMindAgentRuntime({goal:'Find a chest',provider:makeProvider(),touchActions,
  getCalibration:()=>calibration,isInputArmed:()=>false});
 assert.equal(restored.restoreSessionCheckpoint(checkpoint).available,true);
 assert.ok(restored.getTaskProgress().steps.every(step=>step.status==='pending'));
 runtime.setGoal('Find a statue');
 assert.equal(runtime.getTaskProgress().steps.length,0);
});

test('grounds gameplay planning and completion claims in current visible evidence', async () => {
  const provider = makeProvider({plan:'{"type":"wait","durationMs":500}'});
  let capturedPrompt = '';
  provider.generateText = async prompt => {
    capturedPrompt = prompt;
    return '{"type":"wait","durationMs":500}';
  };
  const runtime = createGameMindAgentRuntime({
    goal:'افتح نقطة انتقال ظاهرة',
    provider, touchActions, getCalibration:()=>calibration,
    isInputArmed:()=>false
  });
  const adapter = runtime.getAdapter();
  const observation = await adapter.observe();
  const perception = await adapter.perceive(observation);
  await adapter.plan(perception);
  assert.match(capturedPrompt,/اربط الهدف بعلامة مرئية حالية/);
  assert.match(capturedPrompt,/لا تُرجع done:true لمجرد تغير النص أو المشهد/);
  assert.match(capturedPrompt,/استخدم ما يظهر في الإطار الحالي فقط/);
});

test('accepts completion only for an explicit visible marker matching the goal category', () => {
  assert.equal(hasExplicitGoalCompletionEvidence('Complete the quest', 'Quest Completed'), true);
  assert.equal(hasExplicitGoalCompletionEvidence('Complete the quest The Outlander Who Caught the Wind', 'Quest Completed: The Outlander Who Caught the Wind'), true);
  assert.equal(hasExplicitGoalCompletionEvidence('Complete the quest The Outlander Who Caught the Wind', 'Quest Completed: A New Star Approaches'), false);
  assert.equal(hasExplicitGoalCompletionEvidence('أكمل المهمة ساعي الريح', 'اكتملت المهمة: ساعي الريح'), true);
  assert.equal(hasExplicitGoalCompletionEvidence('أكمل المهمة', 'اكتملت المهمة'), true);
  assert.equal(hasExplicitGoalCompletionEvidence('Complete the challenge', 'Challenge Completed'), true);
  assert.equal(hasExplicitGoalCompletionEvidence('Complete the quest', 'Challenge Completed'), false);
  assert.equal(hasExplicitGoalCompletionEvidence('Explore the area', 'Quest Completed'), false);
  assert.equal(hasExplicitGoalCompletionEvidence('Complete the quest', 'The quest is available'), false);
  assert.equal(hasExplicitGoalCompletionEvidence('Complete the quest', ''), false);
});

test('extracts completion evidence only from an available active-game accessibility snapshot', () => {
  const snapshot = {
    available:true, package:'com.example.genshin',
    elements:[
      {text:'Quest Completed',description:''},
      {text:'',description:'The Outlander Who Caught the Wind'}
    ]
  };
  assert.match(extractVisibleAccessibilityText(snapshot),/Quest Completed/);
  assert.match(extractVisibleAccessibilityText(JSON.stringify(snapshot)),/The Outlander Who Caught the Wind/);
  assert.equal(extractVisibleAccessibilityText({available:false,package:'com.example.genshin',elements:[{text:'Quest Completed'}]}),'');
  assert.equal(extractVisibleAccessibilityText({available:true,elements:[{text:'Quest Completed'}]}),'');
  assert.equal(extractVisibleAccessibilityText('{invalid json'),'');
});

test('does not accept Genshin goal completion without provider verification', async () => {
  const provider = makeProvider({ plan: '{"done":true}' });
  const runtime = createGameMindAgentRuntime({ goal: 'test objective',
    provider, touchActions, getCalibration:()=>calibration, isInputArmed:()=>false
  });
  const rejected = await runtime.start();
  assert.equal(rejected.state, 'error');
  assert.match(rejected.reason, /لا توجد أدلة موثوقة/);

  const verifiedProvider = makeProvider({ plan: '{"done":true}' });
  verifiedProvider.recognizeLatestFrame = async () => ({ text:'Quest Completed', script:'latin', lines:[] });
  verifiedProvider.verifyGoalCompletion = async ({ goal, perception }) =>
    hasExplicitGoalCompletionEvidence(goal, perception.text);
  const verifiedRuntime = createGameMindAgentRuntime({ goal: 'test objective',
    provider:verifiedProvider, touchActions, getCalibration:()=>calibration, isInputArmed:()=>false
  });
  const accepted = await verifiedRuntime.start();
  assert.equal(accepted.state, 'stopped');
  assert.equal(accepted.reason, 'goal_reached');
});

test('exposes explicit OCR scene state to perception and blocks device input during loading', async () => {
  const provider = makeProvider();
  provider.recognizeLatestFrame = async () => ({
    text:'Loading...', script:'latin', lines:[{text:'Loading...', normalizedBox:{left:0.1,top:0.1,right:0.4,bottom:0.2}}]
  });
  const runtime = createGameMindAgentRuntime({ goal: 'test objective',
    provider, touchActions, getCalibration:()=>calibration, isInputArmed:()=>true
  });
  const adapter = runtime.getAdapter();
  const observation = await adapter.observe();
  const perception = await adapter.perceive(observation);
  assert.equal(perception.sceneState, 'loading');
  assert.equal(await adapter.validateAction({type:'tap_button',button:'interact'},{perception}), false);
  assert.equal(await adapter.validateAction({type:'wait',durationMs:500},{perception}), true);
});


test('blocks movement, camera, and interaction inputs when OCR detects menu or dialogue', async () => {
  for (const [sceneText, sceneState] of [
    ['Settings','menu'],
    ['Choose your response','dialogue']
  ]) {
    const provider = makeProvider();
    provider.recognizeLatestFrame = async () => ({
      text:sceneText, script:'latin', lines:[{
        text:sceneText,
        normalizedBox:{left:0.1,top:0.1,right:0.8,bottom:0.3}
      }]
    });
    const runtime = createGameMindAgentRuntime({
      goal:'test objective', provider, touchActions,
      getCalibration:()=>calibration, isInputArmed:()=>true
    });
    const adapter = runtime.getAdapter();
    const observation = await adapter.observe();
    const perception = await adapter.perceive(observation);
    assert.equal(perception.sceneState,sceneState);
    assert.equal(await adapter.validateAction(
      {type:'move_vector',x:0.2,y:0}, {perception}
    ),false);
    assert.equal(await adapter.validateAction(
      {type:'camera_drag',dx:0.2,dy:0,durationMs:180}, {perception}
    ),false);
    assert.equal(await adapter.validateAction(
      {type:'tap_button',button:'interact'}, {perception}
    ),false);
    assert.equal(await adapter.validateAction(
      {type:'wait',durationMs:500}, {perception}
    ),true);
  }
});

test('accepts an explicit session goal before start and locks it while running', async () => {
  const provider = makeProvider({ plan: '{"type":"wait","durationMs":1000}' });
  const runtime = createGameMindAgentRuntime({ goal: 'test objective',
    provider, touchActions, getCalibration:()=>calibration, isInputArmed:()=>false
  });
  assert.equal(runtime.setGoal('أكمل المهمة الحالية'), true);
  assert.equal(runtime.getGoal(), 'أكمل المهمة الحالية');
  assert.throws(() => runtime.setGoal(''), /هدف الجلسة/);
  assert.throws(() => runtime.setGoal('x'.repeat(241)), /240 حرفاً/);
  const running = runtime.start();
  assert.throws(() => runtime.setGoal('هدف آخر'), /أثناء تشغيل الوكيل/);
  await runtime.stop();
  await running;
});


test('refuses to start a gameplay agent without a concrete objective', async () => {
  const provider = makeProvider({ plan: '{"type":"wait","durationMs":1000}' });
  const runtime = createGameMindAgentRuntime({
    provider, touchActions, getCalibration:()=>calibration, isInputArmed:()=>false
  });
  assert.throws(() => runtime.start(), /هدف جلسة واضحاً/);
  assert.equal(runtime.getStatus().state, 'stopped');
});

test('passes the agent AbortSignal into an in-flight OCR request', async () => {
  let receivedSignal;
  const provider = {
    getLatestFrameDataUrl: () => 'data:image/jpeg;base64,ZmFrZQ==',
    recognizeLatestFrame: ({ signal } = {}) => {
      receivedSignal = signal;
      return new Promise((resolve, reject) => {
        if (signal.aborted) return reject(new Error('aborted'));
        signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
      });
    },
    generateText: async () => '{"done":true}',
    analyzeLatestFrame: async () => '',
    isVisionReady: () => false,
    executeGameAction: () => true
  };
  const runtime = createGameMindAgentRuntime({
    provider,
    touchActions,
    getCalibration: () => calibration,
    isInputArmed: () => true,
    goal: 'قراءة واجهة اللعبة'
  });
  const running = runtime.start();
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(receivedSignal);
  assert.equal(receivedSignal.aborted, false);
  const stopped = runtime.stop();
  assert.equal(receivedSignal.aborted, true);
  const result = await running;
  assert.equal(result.state, 'stopped');
  await stopped;
});


test('requires manual re-arming and a fresh post-pause frame before resuming',async()=>{
 const provider=makeProvider();
 let armed=true,disarmed=0;
 const runtime=createGameMindAgentRuntime({
  goal:'test objective',provider,touchActions,getCalibration:()=>calibration,
  isInputArmed:()=>armed,onInputDisarm:()=>{armed=false;disarmed++}
 });
 const originalNow=Date.now;let now=5000;Date.now=()=>now;
 try{
  const completion=runtime.start();
  assert.equal(runtime.pause(),true);
  assert.equal(armed,false);
  assert.equal(disarmed,1);
  assert.equal(runtime.resume(),false);
  armed=true;
  assert.equal(runtime.resume(),false);
  provider.setCapturedAtMs(5001);
  provider.setMonotonicTimeMs(5002);
  now=5002;
  assert.equal(runtime.resume(),true);
  await runtime.stop();
  const result=await completion;
  assert.equal(result.state,'stopped');
 }finally{Date.now=originalNow;}
});

test('disarms input and rejects dispatch when the observation frame becomes stale during planning',async()=>{
 const provider=makeProvider();
 let armed=true,disarmed=0;
 const runtime=createGameMindAgentRuntime({
  goal:'test objective',provider,touchActions,getCalibration:()=>calibration,
  isInputArmed:()=>armed,onInputDisarm:()=>{armed=false;disarmed++},maxActionsPerSession:1
 });
 const adapter=runtime.getAdapter();
 const originalNow=Date.now;
 let now=5000;
 Date.now=()=>now;
 try{
  const observation=await adapter.observe();
  const action=await adapter.plan(observation);
  now+=1501;
  await assert.rejects(adapter.execute(action,{observation}),/أُوقف التحكم ويلزم تفعيله يدوياً/);
  assert.equal(armed,false);
  assert.equal(disarmed,1);
  assert.equal(provider.actions.length,0);
 }finally{Date.now=originalNow;}
});

test('disarms input when screen calibration changes before dispatch', async () => {
  const provider = makeProvider();
  let activeCalibration = calibration;
  let armed = true;
  let disarmed = 0;
  const originalGenerate = provider.generateText;
  provider.generateText = async (...args) => {
    const plan = await originalGenerate(...args);
    activeCalibration = { ...calibration, controls: { ...calibration.controls, attack: { x: 0.8, y: 0.6 } } };
    return plan;
  };
  const runtime = createGameMindAgentRuntime({
    goal: 'test objective',
    provider,
    touchActions,
    getCalibration: () => activeCalibration,
    isInputArmed: () => armed,
    onInputDisarm: () => { armed = false; disarmed++; },
    maxActionsPerSession: 1
  });
  const result = await runtime.start();
  assert.equal(result.state, 'error');
  assert.match(result.reason, /أُوقف التحكم/);
  assert.equal(armed, false);
  assert.equal(disarmed, 1);
  assert.equal(provider.actions.length, 0);
});

test('disarms input when the live screen changes after planning', async () => {
  const provider = makeProvider();
  provider.recognizeLatestFrame = async () => ({
    text: 'PLAY\nOpen World', script: 'latin',
    lines: [
      { text:'PLAY', normalizedBox:{left:0.2,top:0.2,right:0.8,bottom:0.8} },
      { text:'Open World', normalizedBox:{left:0.2,top:0.82,right:0.8,bottom:0.94} }
    ]
  });
  let frame = 'data:image/jpeg;base64,ZmFrZQ==';
  provider.getLatestFrameDataUrl = () => frame;
  let armed = true;
  let disarmed = 0;
  const originalGenerate = provider.generateText;
  provider.generateText = async (...args) => {
    const plan = await originalGenerate(...args);
    frame = 'data:image/jpeg;base64,bmV3ZnJhbWU=';
    return plan;
  };
  const runtime = createGameMindAgentRuntime({
    goal: 'test objective',
    provider,
    touchActions,
    getCalibration: () => calibration,
    isInputArmed: () => armed,
    onInputDisarm: () => { armed = false; disarmed++; },
    maxActionsPerSession: 1
  });
  const result = await runtime.start();
  assert.equal(result.state, 'error');
  assert.match(result.reason, /تغيرت صورة الشاشة أو توقيتها أو جلسة الالتقاط بعد التخطيط/);
  assert.equal(armed, false);
  assert.equal(disarmed, 1);
  assert.equal(provider.actions.length, 0);
});

test('rejects an observation if calibration changes while OCR is running', async () => {
  const provider = makeProvider();
  let activeCalibration = calibration;
  provider.recognizeLatestFrame = async () => {
    activeCalibration = { ...calibration, viewportAspectRatio: 1.6 };
    return { text: 'Genshin Impact', lines: [] };
  };
  const runtime = createGameMindAgentRuntime({
    goal: 'test objective',
    provider,
    touchActions,
    getCalibration: () => activeCalibration,
    isInputArmed: () => true
  });
  await assert.rejects(
    runtime.getAdapter().observe(),
    /تغيرت معايرة الشاشة أثناء الملاحظة/
  );
});


test('combat control labels require a stable match across fresh consecutive frames', () => {
  const frames = [100, 200, 300].map(capturedAtMs => ({
    capturedAtMs,
    lines: [{ text:'Normal Attack', normalizedBox:{left:0.89,top:0.69,right:0.91,bottom:0.71} }]
  }));
  const result = analyzeCombatControlSequence(frames, calibration, {nowCapturedAtMs:300});
  assert.equal(result.status, 'persistent_candidates_unverified');
  assert.equal(result.matches.length, 1);
  assert.equal(result.matches[0].control, 'attack');
  assert.equal(result.matches[0].framesObserved, 3);
  assert.equal(result.verified, false);
  assert.equal(result.canDispatch, false);
});

test('combat control sequence rejects missing, drifting, stale, and widely spaced frames', () => {
  const base = [100, 200, 300].map(capturedAtMs => ({
    capturedAtMs,
    lines: [{ text:'Normal Attack', normalizedBox:{left:0.89,top:0.69,right:0.91,bottom:0.71} }]
  }));
  assert.equal(analyzeCombatControlSequence(base.slice(0,2), calibration, {nowCapturedAtMs:300}).status, 'insufficient_frames');
  const drift = structuredClone(base);
  drift[2].lines[0].normalizedBox = {left:0.72,top:0.69,right:0.74,bottom:0.71};
  assert.equal(analyzeCombatControlSequence(drift, calibration, {nowCapturedAtMs:300}).status, 'no_persistent_candidates');
  const stale = base.map(frame=>({...frame,capturedAtMs:frame.capturedAtMs-5000}));
  assert.equal(analyzeCombatControlSequence(stale, calibration, {nowCapturedAtMs:300}).status, 'stale_or_invalid_sequence');
  const gap = base.map(frame=>({...frame}));
  gap[2].capturedAtMs = 1200;
  assert.equal(analyzeCombatControlSequence(gap, calibration, {nowCapturedAtMs:1200}).status, 'stale_or_invalid_sequence');
});


test('captures distinct stable OCR frames before reporting persistent combat controls', async () => {
  let frameIndex = 0;
  const frames = [100, 200, 300];
  const provider = {
    getLatestFrameCapturedAtMs: () => frames[frameIndex],
    getLatestFrameDataUrl: () => 'frame-' + frameIndex,
    recognizeLatestFrame: async () => {
      const result = { lines:[{text:'Normal Attack',normalizedBox:{left:0.89,top:0.69,right:0.91,bottom:0.71}}] };
      if(frameIndex<frames.length-1)setTimeout(()=>{frameIndex+=1;},30);
      return result;
    }
  };
  const result = await captureCombatControlSequence(provider,calibration,{maxAttempts:5});
  assert.equal(result.status,'persistent_candidates_unverified');
  assert.equal(result.framesUsed,3);
  assert.equal(result.matches[0].control,'attack');
  assert.equal(result.canDispatch,false);
});

test('rejects a combat OCR frame when capture generation changes during recognition',async()=>{
  let generation=12;
  const provider={
    getCaptureContextGeneration:()=>generation,
    getLatestFrameCapturedAtMs:()=>100,
    getLatestFrameDataUrl:()=>'combat-frame',
    recognizeLatestFrame:async()=>{
      generation+=1;
      return {lines:[{text:'Normal Attack',normalizedBox:{left:0.89,top:0.69,right:0.91,bottom:0.71}}]};
    }
  };
  const result=await captureCombatControlSequence(provider,calibration,{maxAttempts:4});
  assert.equal(result.status,'capture_generation_changed');
  assert.equal(result.framesUsed,0);
  assert.equal(result.canDispatch,false);
});

test('rejects a combat OCR sequence when capture generation changes between frames',async()=>{
  let frameIndex=0;
  let generation=21;
  const timestamps=[100,200,300];
  const provider={
    getCaptureContextGeneration:()=>generation,
    getLatestFrameCapturedAtMs:()=>timestamps[frameIndex],
    getLatestFrameDataUrl:()=> 'combat-frame-'+frameIndex,
    recognizeLatestFrame:async()=>{
      const lines=[{text:'Normal Attack',normalizedBox:{left:0.89,top:0.69,right:0.91,bottom:0.71}}];
      if(frameIndex<timestamps.length-1)setTimeout(()=>{
        frameIndex+=1;
        generation+=1;
      },30);
      return {lines};
    }
  };
  const result=await captureCombatControlSequence(provider,calibration,{maxAttempts:5});
  assert.equal(result.status,'capture_generation_changed');
  assert.equal(result.framesUsed,1);
  assert.equal(result.canDispatch,false);
});

test('rejects a combat sequence when the final frame URL changes without a timestamp change',async()=>{
  let frameIndex=0;
  let reads=0;
  const timestamps=[100,200,300];
  const provider={
    getLatestFrameCapturedAtMs:()=>timestamps[frameIndex],
    getLatestFrameDataUrl:()=>{
      reads+=1;
      return reads>6?'same-timestamp-replacement':'combat-frame-'+frameIndex;
    },
    recognizeLatestFrame:async()=>{
      const lines=[{text:'Normal Attack',normalizedBox:{left:0.89,top:0.69,right:0.91,bottom:0.71}}];
      if(frameIndex<timestamps.length-1)setTimeout(()=>{frameIndex+=1;},30);
      return {lines};
    }
  };
  const result=await captureCombatControlSequence(provider,calibration,{maxAttempts:5});
  assert.equal(result.status,'stale_sequence');
  assert.equal(result.framesUsed,3);
  assert.equal(result.canDispatch,false);
});

test('does not claim persistence when the OCR provider repeats the same captured frame', async () => {
  const provider = {
    getLatestFrameCapturedAtMs: () => 100,
    getLatestFrameDataUrl: () => 'same-frame',
    recognizeLatestFrame: async () => ({
      lines:[{text:'Normal Attack',normalizedBox:{left:0.89,top:0.69,right:0.91,bottom:0.71}}]
    })
  };
  const result = await captureCombatControlSequence(provider,calibration,{maxAttempts:4});
  assert.equal(result.status,'insufficient_distinct_frames');
  assert.equal(result.framesUsed,1);
  assert.equal(result.canDispatch,false);
});


test('combat UI states gate automatic input conservatively', () => {
  const resultScreen = classifyCombatActionGate({status:'combat_result_screen'});
  assert.equal(resultScreen.status,'hold_result_screen');
  assert.equal(resultScreen.allowGameInput,false);
  assert.equal(resultScreen.requiresUserReview,true);

  const choiceScreen = classifyCombatActionGate({status:'combat_choice_visible'});
  assert.equal(choiceScreen.status,'hold_choice_screen');
  assert.equal(choiceScreen.allowGameInput,false);
  assert.equal(choiceScreen.requiresUserReview,true);

  const controls = classifyCombatActionGate({status:'combat_controls_visible'});
  assert.equal(controls.status,'controls_visible_unverified');
  assert.equal(controls.allowGameInput,false);

  const objective = classifyCombatActionGate({status:'combat_objective_visible'});
  assert.equal(objective.status,'objective_visible_unverified');
  assert.equal(objective.allowGameInput,false);
  assert.equal(objective.requiresUserReview,true);

  const unknown = classifyCombatActionGate({status:'unknown'});
  assert.equal(unknown.allowGameInput,false);

  const explicitExploration = classifyCombatActionGate(
    {status:'unknown'}, 'exploration_signal_unverified'
  );
  assert.equal(explicitExploration.status,'exploration_input_allowed_with_action_validation');
  assert.equal(explicitExploration.allowGameInput,true);

  const ambiguousScene = classifyCombatActionGate({status:'unknown'}, 'unknown');
  assert.equal(ambiguousScene.allowGameInput,false);
  const menuScene = classifyCombatActionGate({status:'unknown'}, 'menu');
  assert.equal(menuScene.allowGameInput,false);
  const combatInExplorationText = classifyCombatActionGate(
    {status:'combat_controls_visible'}, 'exploration_signal_unverified'
  );
  assert.equal(combatInExplorationText.allowGameInput,false);
});


test('enemy combat assessment keeps OCR counts and calibrated enemy bars unverified', () => {
  const visibleCount = assessEnemyCombatState('Remaining opponents: 3', {
    status:'calibrated_color_regions_analyzed',
    bars:[{role:'enemy',colorCoverage:0.42,fillExtentEstimate:0.6,fillExtentStatus:'approximate_left_to_right_extent'}]
  });
  assert.equal(visibleCount.status,'enemy_count_signal_visible');
  assert.equal(visibleCount.opponentCount,3);
  assert.equal(visibleCount.calibratedEnemyBarRegions,1);
  assert.equal(visibleCount.verified,false);
  assert.equal(visibleCount.canGuideCombat,false);

  const conflicting = assessEnemyCombatState('Remaining opponents: 2\nRemaining opponents: 4', {bars:[]});
  assert.equal(conflicting.status,'ambiguous_enemy_count');
  assert.equal(conflicting.opponentCount,null);

  const noEvidence = assessEnemyCombatState('', {status:'unavailable',bars:[]});
  assert.equal(noEvidence.status,'enemy_state_unknown');
  assert.equal(noEvidence.verified,false);
});




test('combat completion evidence remains unverified and requires user review', () => {
  const result = assessCombatCompletionEvidence(
    'Challenge Completed\\nClaim Reward',
    {status:'count_signal_stable_across_frames',zeroCountSignal:true,
      waveAssessment:{status:'wave_signal_stable',readings:[
        {wave:3,totalWaves:3},{wave:3,totalWaves:3},{wave:3,totalWaves:3}
      ]}}
  );
  assert.equal(result.status,'result_screen_candidate_needs_user_review');
  assert.equal(result.evidence.explicitResultText,true);
  assert.equal(result.evidence.resultChoiceVisible,true);
  assert.equal(result.challengeCompleted,false);
  assert.equal(result.canAutoSelectResult,false);
  assert.equal(result.requiresUserReview,true);

  const zeroOnly = assessCombatCompletionEvidence('',{
    status:'count_signal_stable_across_frames',zeroCountSignal:true
  });
  assert.equal(zeroOnly.status,'combat_end_indicators_unconfirmed');
  assert.equal(zeroOnly.challengeCompleted,false);

  const choiceOnly = assessCombatCompletionEvidence('Claim Reward',null);
  assert.equal(choiceOnly.status,'result_choice_only_unconfirmed');
});

test('combat wave signals require explicit bounded OCR labels', () => {
  const visible = classifyCombatWaveSignal('Wave 2/3');
  assert.equal(visible.status,'wave_signal_visible');
  assert.equal(visible.wave,2);
  assert.equal(visible.totalWaves,3);
  assert.equal(visible.verified,false);
  assert.equal(visible.canConfirmChallengeCompletion,false);

  assert.equal(classifyCombatWaveSignal('Wave 4/3').status,'wave_signal_not_visible');
  assert.equal(classifyCombatWaveSignal('الموجة 1/2').wave,1);
});

test('enemy sequence reports wave transitions without claiming challenge completion', () => {
  const sequence = summarizeEnemyCombatSequence([
    {capturedAtMs:1000,lines:[{text:'Wave 1/3'}]},
    {capturedAtMs:1200,lines:[{text:'Wave 1/3'}]},
    {capturedAtMs:1400,lines:[{text:'Wave 2/3'}]}
  ]);
  assert.equal(sequence.waveAssessment.status,'wave_progression_signal');
  assert.equal(sequence.waveAssessment.progressionObserved,true);
  assert.equal(sequence.waveAssessment.verified,false);
  assert.equal(sequence.waveAssessment.canConfirmChallengeCompletion,false);

  const missing = summarizeEnemyCombatSequence([
    {capturedAtMs:1000,lines:[{text:'Wave 1/3'}]},
    {capturedAtMs:1200,lines:[]},
    {capturedAtMs:1400,lines:[{text:'Wave 1/3'}]}
  ]);
  assert.equal(missing.waveAssessment.status,'wave_signal_temporarily_missing');
});

test('enemy sequence rejects capture generation changes and stale frame gaps',()=>{
  const base=[1000,1200,1400].map(capturedAtMs=>({
    capturedAtMs,captureGeneration:7,lines:[{text:'Remaining opponents: 2'}]
  }));
  const changed=base.map(frame=>({...frame}));
  changed[2].captureGeneration=8;
  assert.equal(summarizeEnemyCombatSequence(changed).status,'capture_generation_changed');

  const mixed=base.map(frame=>({...frame}));
  delete mixed[1].captureGeneration;
  assert.equal(summarizeEnemyCombatSequence(mixed).status,'invalid_capture_generation_sequence');

  const stale=[
    {...base[0]},
    {...base[1],capturedAtMs:1751},
    {...base[2],capturedAtMs:2500}
  ];
  assert.equal(summarizeEnemyCombatSequence(stale).status,'stale_frame_sequence');

  const boundary=[
    {...base[0]},
    {...base[1],capturedAtMs:1750},
    {...base[2],capturedAtMs:2500}
  ];
  assert.equal(summarizeEnemyCombatSequence(boundary).status,'count_signal_stable_across_frames');
});

test('enemy count sequence requires the same OCR count across three ordered frames', () => {
  const frames = [1000, 1200, 1400].map(capturedAtMs => ({
    capturedAtMs, lines:[{text:'Remaining opponents: 3'}]
  }));
  const stable = summarizeEnemyCombatSequence(frames);
  assert.equal(stable.status,'count_signal_stable_across_frames');
  assert.equal(stable.opponentCount,3);
  assert.equal(stable.stableAcrossFrames,true);
  assert.equal(stable.verified,false);
  assert.equal(stable.canGuideCombat,false);

  const changed = summarizeEnemyCombatSequence([
    {capturedAtMs:1000,lines:[{text:'Remaining opponents: 3'}]},
    {capturedAtMs:1200,lines:[{text:'Remaining opponents: 2'}]},
    {capturedAtMs:1400,lines:[{text:'Remaining opponents: 2'}]}
  ]);
  assert.equal(changed.status,'count_signal_changed_or_conflicted');
  assert.equal(changed.opponentCount,null);

  const interrupted = summarizeEnemyCombatSequence([
    {capturedAtMs:1000,lines:[{text:'Remaining opponents: 3'}]},
    {capturedAtMs:1200,lines:[]},
    {capturedAtMs:1400,lines:[{text:'Remaining opponents: 3'}]}
  ]);
  assert.equal(interrupted.status,'count_signal_temporarily_missing');
  assert.equal(interrupted.possibleTemporaryOcclusion,true);
  assert.equal(interrupted.verified,false);

  const zeroSignal = summarizeEnemyCombatSequence([1000,1200,1400].map(capturedAtMs=>({
    capturedAtMs,lines:[{text:'Remaining opponents: 0'}]
  })));
  assert.equal(zeroSignal.zeroCountSignal,true);
  assert.equal(zeroSignal.verified,false);

  const unordered = summarizeEnemyCombatSequence([
    {capturedAtMs:1200,lines:[]},{capturedAtMs:1100,lines:[]},{capturedAtMs:1400,lines:[]}
  ]);
  assert.equal(unordered.status,'invalid_frame_sequence');
});


test('classifies explicit Genshin exploration, combat, dialogue, reward, and menu scene signals conservatively', () => {
  const { classifyOcrSceneState } = require('../core/game-agent-runtime');
  assert.equal(classifyOcrSceneState('', 'Adventure Rank'), 'exploration_signal_unverified');
  assert.equal(classifyOcrSceneState('', 'Teleport Waypoint'), 'exploration_signal_unverified');
  assert.equal(classifyOcrSceneState('', 'Wave 2/3'), 'combat');
  assert.equal(classifyOcrSceneState('', 'الموجة 1 / 3'), 'combat');
  assert.equal(classifyOcrSceneState('', 'Elemental Skill'), 'combat');
  assert.equal(classifyOcrSceneState('', 'Claim Reward'), 'reward');
  assert.equal(classifyOcrSceneState('', 'استلام المكافأة'), 'reward');
  assert.equal(classifyOcrSceneState('', 'Choose your response'), 'dialogue');
  assert.equal(classifyOcrSceneState('', 'Wish'), 'menu');
  assert.equal(classifyOcrSceneState('', 'Random text mentioning rewards'), 'unknown');
});

test('scene classification does not convert ambiguous text or completion text into verified state', () => {
  const { classifyOcrSceneState } = require('../core/game-agent-runtime');
  assert.equal(classifyOcrSceneState('', 'Challenge completed'), 'completion_text_unverified');
  assert.equal(classifyOcrSceneState('', 'The reward is mentioned in a tutorial'), 'unknown');
  assert.equal(classifyOcrSceneState('', 'Explore the world'), 'unknown');
});


test('minimap identity readiness requires calibrated map, region, floor, and a fresh frame', () => {
  const { assessMinimapIdentity } = require('../core/game-agent-runtime');
  const now = 5000;
  const missing = assessMinimapIdentity(null, 4900, now);
  const missingClock = assessMinimapIdentity({ mapId: 2, region: 'Mondstadt', floor: 'surface' }, 4900);
  assert.equal(missingClock.status, 'minimap_frame_stale_or_invalid');
  assert.equal(missingClock.canGuideMovement, false);
  assert.equal(missing.status, 'map_identity_incomplete');
  assert.equal(missing.canGuideMovement, false);

  const incomplete = assessMinimapIdentity({ mapId: 2, region: 'Mondstadt', floor: '' }, 4900, now);
  assert.equal(incomplete.status, 'map_identity_incomplete');

  const stale = assessMinimapIdentity({ mapId: 2, region: 'Mondstadt', floor: 'surface' }, 3000, now);
  assert.equal(stale.status, 'minimap_frame_stale_or_invalid');
  assert.equal(stale.canGuideMovement, false);

  const ready = assessMinimapIdentity({ mapId: 2, region: ' Mondstadt ', floor: 'surface' }, 4900, now);
  assert.equal(ready.status, 'calibrated_map_identity_available');
  assert.equal(ready.region, 'Mondstadt');
  assert.equal(ready.verified, false);
  assert.equal(ready.canGuideMovement, false);
});




test('recognizes distinct walking, running, sprinting, jumping, falling, landing, and gliding visual states without authorizing input', () => {
  const { parseTraversalVisionAssessment, assessTraversalTemporalConsensus } = require('../core/game-agent-runtime');
  const cases = [
    ['walking','walking_candidate'],
    ['running','running_candidate'],
    ['sprinting','sprinting_candidate'],
    ['jumping','jumping_candidate'],
    ['falling','falling_candidate'],
    ['landing','landing_transition_candidate'],
    ['gliding','gliding_candidate']
  ];
  for (const [mode, expectedState] of cases) {
    const frames = [1000,1200,1400].map(at => parseTraversalVisionAssessment(JSON.stringify({
      schemaVersion:1,sceneSummary:`Visible ${mode} state`,movementMode:mode,
      climbableSurface:'uncertain',surfaceContact:'uncertain',staminaStatus:'high',
      staminaFraction:0.8,ledgeState:'no_ledge',evidence:`Clear visual evidence of ${mode}`
    }),at,9));
    assert.ok(frames.every(frame=>frame.status==='visual_traversal_candidate_unverified'),mode);
    const temporal=assessTraversalTemporalConsensus(frames);
    const classified=classifyTraversalMovementState(temporal);
    assert.equal(classified.state,expectedState,mode);
    assert.equal(classified.canGuideMovement,false,mode);
    assert.equal(classified.verified,false,mode);
    if(mode==='landing') {
      assert.equal(classified.transitionCandidate,true);
      assert.equal(assessTraversalSafetyPolicy(temporal,classified).decision,'pause_during_transition');
    } else {
      assert.equal(classified.stable,true,mode);
      assert.equal(classified.transitionCandidate,false,mode);
    }
  }
});

test('running-to-sprinting changes are preserved as transitions and require a pause', () => {
  const { parseTraversalVisionAssessment, assessTraversalTemporalConsensus } = require('../core/game-agent-runtime');
  const frames = ['running','sprinting','running'].map((mode,index) =>
    parseTraversalVisionAssessment(JSON.stringify({
      schemaVersion:1,sceneSummary:'Visible locomotion state',movementMode:mode,
      climbableSurface:'uncertain',surfaceContact:'uncertain',staminaStatus:'high',
      staminaFraction:0.8,ledgeState:'no_ledge',evidence:'Visible player locomotion'
    }),1000+index*200,12));
  const temporal=assessTraversalTemporalConsensus(frames);
  const classified=classifyTraversalMovementState(temporal);
  assert.equal(classified.state,'movement_transition_candidate');
  assert.deepEqual(classified.transitionPath,['running','sprinting','running']);
  assert.equal(classified.transitionCandidate,true);
  assert.equal(assessTraversalSafetyPolicy(temporal,classified).decision,'pause_during_transition');
  assert.equal(classified.canGuideMovement,false);
});


test('classifies ledge approach and clearance as traversal transitions requiring a pause', () => {
  const approach = classifyTraversalMovementState({
    framesUsed:3,
    status:'repeated_grounded_visual_candidate',
    movementMode:'grounded',
    ledgeTransitionCandidate:true,
    ledgeTransitionStatus:'approach_to_ledge_candidate'
  });
  assert.equal(approach.state,'ledge_transition_candidate');
  assert.equal(approach.transitionCandidate,true);

  const approachingPersistently = classifyTraversalMovementState({
    framesUsed:3,
    status:'repeated_grounded_visual_candidate',
    movementMode:'grounded',
    ledgeTransitionCandidate:false,
    ledgeTransitionStatus:'approach_persisting'
  });
  assert.equal(approachingPersistently.state,'ledge_transition_candidate');
  assert.equal(approachingPersistently.transitionCandidate,true);

  const atLedge = classifyTraversalMovementState({
    framesUsed:3,
    status:'repeated_climbing_visual_candidate',
    movementMode:'climbing',
    ledgeTransitionCandidate:false,
    ledgeTransitionStatus:'ledge_contact_persisting'
  });
  assert.equal(atLedge.state,'ledge_transition_candidate');
  assert.equal(atLedge.transitionCandidate,true);

  const cleared = classifyTraversalMovementState({
    framesUsed:3,
    status:'repeated_mode_candidate',
    movementMode:'grounded',
    ledgeTransitionCandidate:false,
    ledgeTransitionStatus:'ledge_cleared_candidate'
  });
  assert.equal(cleared.state,'ledge_transition_candidate');
  assert.equal(cleared.transitionCandidate,true);

  assert.equal(assessTraversalSafetyPolicy(
    {status:'repeated_climbing_visual_candidate',framesUsed:3,movementMode:'climbing'},
    approach
  ).forceWait,true);
});

test('climbing safety policy pauses across transitions, critical stamina, and low or falling stamina', () => {
  const climbing = {
    status:'repeated_climbing_visual_candidate',
    framesUsed:3,
    movementMode:'climbing',
    staminaStatus:'high',
    staminaFraction:0.7,
    staminaTrend:'stable',
    verified:false,
    canGuideMovement:false
  };

  const transition = assessTraversalSafetyPolicy(
    {...climbing, staminaStatus:'critical', staminaFraction:0.05},
    {transitionCandidate:true}
  );
  assert.equal(transition.decision,'pause_during_transition');
  assert.equal(transition.forceWait,true);

  const critical = assessTraversalSafetyPolicy(
    {...climbing, staminaStatus:'critical', staminaFraction:0.08},
    {transitionCandidate:false}
  );
  assert.equal(critical.decision,'stop_movement_and_reobserve');
  assert.equal(critical.forceWait,true);

  const low = assessTraversalSafetyPolicy(
    {...climbing, staminaStatus:'low', staminaFraction:0.25, staminaTrend:'decreasing'},
    {transitionCandidate:false}
  );
  assert.equal(low.decision,'stop_movement_and_reobserve');
  assert.equal(low.forceWait,true);
  assert.equal(low.cautiousMovement,false);

  const stable = assessTraversalSafetyPolicy(climbing,{transitionCandidate:false});
  assert.equal(stable.decision,'continue_observation_only');
  assert.equal(stable.cautiousMovement,false);
});


test('runtime validation blocks all game input during traversal transitions and critical climbing stamina', async () => {
  const provider = makeProvider();
  const runtime = createGameMindAgentRuntime({
    goal:'اختبر بوابة الحركة',
    provider,
    touchActions,
    getCalibration:()=>calibration,
    isInputArmed:()=>true
  });
  const validate = runtime.getAdapter().validateAction;
  const action = {type:'tap_button',button:'interact'};
  const basePerception = {
    sceneState:'unknown',
    combatUiState:'combat',
    combatActionGate:{allowGameInput:true},
    lines:[{text:'PLAY'}]
  };
  const climbing = {
    status:'repeated_climbing_visual_candidate',
    framesUsed:3,
    movementMode:'climbing',
    staminaStatus:'high',
    staminaFraction:0.7,
    staminaTrend:'stable',
    verified:false,
    canGuideMovement:false
  };

  const transitionAllowed = await validate(action,{perception:{
    ...basePerception,
    traversalTemporalAssessment:{...climbing,staminaStatus:'critical',staminaFraction:0.05},
    traversalMovementState:{transitionCandidate:true}
  }});
  assert.equal(transitionAllowed,false);

  const criticalAllowed = await validate(action,{perception:{
    ...basePerception,
    traversalTemporalAssessment:{...climbing,staminaStatus:'critical',staminaFraction:0.08},
    traversalMovementState:{transitionCandidate:false}
  }});
  assert.equal(criticalAllowed,false);

  const lowStaminaAllowed = await validate(action,{perception:{
    ...basePerception,
    traversalTemporalAssessment:{...climbing,staminaStatus:'low',staminaFraction:0.25,staminaTrend:'decreasing'},
    traversalMovementState:{transitionCandidate:false}
  }});
  assert.equal(lowStaminaAllowed,false);

  const stableAllowed = await validate(action,{perception:{
    ...basePerception,
    traversalTemporalAssessment:climbing,
    traversalMovementState:{transitionCandidate:false}
  }});
  assert.equal(stableAllowed,true);
});


test('low or falling climbing stamina rejects long movement and simultaneous movement-camera gestures', async () => {
  const provider=makeProvider();
  const runtime=createGameMindAgentRuntime({
    goal:'اختبر حد الحركة عند انخفاض التحمل',
    provider,
    touchActions,
    getCalibration:()=>calibration,
    isInputArmed:()=>true
  });
  const validate=runtime.getAdapter().validateAction;
  const perception={
    sceneState:'unknown',
    combatActionGate:{allowGameInput:true},
    traversalTemporalAssessment:{
      status:'repeated_climbing_visual_candidate',
      framesUsed:3,
      movementMode:'climbing',
      staminaStatus:'low',
      staminaFraction:0.24,
      staminaTrend:'decreasing',
      verified:false,
      canGuideMovement:false
    },
    traversalMovementState:{transitionCandidate:false}
  };
  const longMove=await validate({type:'move_vector',x:0.35,y:0.1,durationMs:500},{perception});
  assert.equal(longMove,false);

  const longCombined=await validate({
    type:'move_and_camera',x:0.25,y:0.1,dx:0.1,dy:0.1,durationMs:500
  },{perception});
  assert.equal(longCombined,false);
});

test('unconfirmed or incomplete traversal observations never authorize movement', () => {
  const unavailable = assessTraversalSafetyPolicy(null,{transitionCandidate:false});
  assert.equal(unavailable.decision,'observe_only');
  assert.equal(unavailable.forceWait,false);

  const insufficient = assessTraversalSafetyPolicy({
    status:'insufficient_distinct_frames',
    framesUsed:2,
    movementMode:'unknown',
    staminaStatus:'uncertain',
    staminaFraction:null,
    verified:false,
    canGuideMovement:false
  },{transitionCandidate:false});
  assert.equal(insufficient.decision,'observe_only');
  assert.equal(insufficient.cautiousMovement,undefined);
});


test('execution independently blocks Android dispatch during ledge and movement transitions', async () => {
  const provider = makeProvider();
  const runtime = createGameMindAgentRuntime({
    goal:'تحقق من توقف الحركة عند الحافة',
    provider,
    touchActions,
    getCalibration:()=>calibration,
    isInputArmed:()=>true
  });
  const execute = runtime.getAdapter().execute;
  const climbing = {
    status:'repeated_climbing_visual_candidate',
    framesUsed:3,
    movementMode:'climbing',
    staminaStatus:'high',
    staminaFraction:0.8,
    staminaTrend:'approximately_stable',
    verified:false,
    canGuideMovement:false
  };
  await assert.rejects(
    execute({type:'move_vector',x:0,y:-0.2},{
      perception:{
        traversalTemporalAssessment:climbing,
        traversalMovementState:{state:'ledge_transition_candidate',transitionCandidate:true}
      }
    }),
    /أوقف إرسال الإيماءة/
  );
  assert.equal(provider.actions.length,0);
});
