'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { validateCalibration, compile } = require('../core/genshin-touch-actions');

const calibration = {
  orientation: 'landscape',
  viewportAspectRatio: 16 / 9,
  controls: {
    attack: { x: 0.9, y: 0.7 },
    skill: { x: 0.82, y: 0.56 },
    burst: { x: 0.9, y: 0.48 },
    jump: { x: 0.72, y: 0.72 },
    interact: { x: 0.5, y: 0.5 },
    dash: { x: 0.77, y: 0.68 }
  },
  zones: {
    movement: { left: 0.03, top: 0.52, right: 0.3, bottom: 0.96 },
    camera: { left: 0.34, top: 0.08, right: 0.95, bottom: 0.92 }
  }
};

test('requires explicit complete landscape calibration with a valid viewport ratio', () => {
  assert.equal(validateCalibration(calibration), true);
  const { viewportAspectRatio, ...withoutRatio } = calibration;
  assert.equal(validateCalibration(withoutRatio), false);
  assert.equal(validateCalibration({ ...calibration, viewportAspectRatio: 1 }), false);
  assert.equal(validateCalibration({ ...calibration, viewportAspectRatio: NaN }), false);
  assert.equal(compile({ type: 'tap_button', button: 'attack' }, null).accepted, false);
  assert.equal(compile({ type: 'tap_button', button: 'attack' }, { ...calibration, viewportAspectRatio: null }).accepted, false);
});

test('compiles only named mobile controls into calibrated gestures', () => {
  const result = compile({ type: 'tap_button', button: 'skill' }, calibration);
  assert.equal(result.accepted, true);
  assert.deepEqual(result.gestures[0], {
    type: 'tap', x: 0.82, y: 0.56, durationMs: 55, control: 'skill'
  });
});

test('movement vectors stay within the calibrated joystick region', () => {
  const result = compile({ type: 'move_vector', x: 1, y: 0 }, calibration);
  assert.equal(result.accepted, true);
  const { start, end } = result.gestures[0];
  assert.ok(end.x >= calibration.zones.movement.left);
  assert.ok(end.x <= calibration.zones.movement.right);
  assert.ok(end.y >= calibration.zones.movement.top);
  assert.ok(end.y <= calibration.zones.movement.bottom);
  assert.deepEqual(start, { x: 0.165, y: 0.74 });
});

test('rejects unknown controls, unsupported PC actions, and unsafe vectors', () => {
  assert.equal(compile({ type: 'tap_button', button: 'W' }, calibration).accepted, false);
  assert.equal(compile({ type: 'keyboard_key', key: 'W' }, calibration).accepted, false);
  assert.throws(() => compile({ type: 'move_vector', x: 4, y: 0 }, calibration), /يتجاوز الحد/);
});

test('bounds camera gestures to its calibrated region', () => {
  const result = compile({ type: 'camera_drag', dx: 1, dy: -1, durationMs: 250 }, calibration);
  assert.equal(result.accepted, true);
  const end = result.gestures[0].end;
  assert.ok(end.x <= calibration.zones.camera.right);
  assert.ok(end.y >= calibration.zones.camera.top);
});

test('wait is the only action that does not require screen gestures', () => {
  assert.deepEqual(compile({ type: 'wait', durationMs: 500 }, calibration), {
    accepted: true, gestures: [], waitMs: 500
  });
  assert.equal(compile({ type: 'wait', durationMs: 9999 }, calibration).accepted, false);
});

test('dispatches only calibrated gestures through the Android provider', () => {
  const calls = [];
  const provider = { executeGameAction(action) { calls.push(action); return true; } };
  const result = require('../core/genshin-touch-actions').dispatch(
    { type: 'tap_button', button: 'attack' }, calibration, provider
  );
  assert.equal(result.accepted, true);
  assert.deepEqual(calls, [{ type: 'tap', x: 0.9, y: 0.7 }]);
});

test('routes calibrated movement and camera gestures through the Android swipe provider', () => {
  const calls = [];
  const provider = {
    executeGameAction(action) {
      calls.push(action);
      return true;
    }
  };

  const movement = require('../core/genshin-touch-actions').dispatch(
    { type: 'move_vector', x: 1, y: 0 },
    calibration,
    provider
  );
  const camera = require('../core/genshin-touch-actions').dispatch(
    { type: 'camera_drag', dx: 0, dy: -1, durationMs: 250 },
    calibration,
    provider
  );

  assert.equal(movement.accepted, true);
  assert.equal(camera.accepted, true);
  assert.equal(calls.length, 2);
  assert.deepEqual(calls.map(action => action.type), ['swipe', 'swipe']);
  assert.ok(calls.every(action =>
    Number.isFinite(action.startX) && Number.isFinite(action.startY) &&
    Number.isFinite(action.endX) && Number.isFinite(action.endY) &&
    Number.isInteger(action.durationMs)
  ));
});

test('compiles each supported gameplay input into one Android gesture', () => {
  const api = require('../core/genshin-touch-actions');
  const actions = [
    { type: 'tap_button', button: 'attack' },
    { type: 'move_vector', x: 1, y: 0 },
    { type: 'camera_drag', dx: 0, dy: -1, durationMs: 250 }
  ];
  for (const action of actions) {
    const compiled = api.compile(action, calibration);
    assert.equal(compiled.accepted, true);
    assert.equal(compiled.gestures.length, 1);
  }
});

test('reports rejected Android movement and camera gestures without claiming dispatch', () => {
  const provider = { executeGameAction() { return false; } };
  for (const action of [
    { type: 'move_vector', x: 1, y: 0 },
    { type: 'camera_drag', dx: 0, dy: -1, durationMs: 250 }
  ]) {
    const result = require('../core/genshin-touch-actions').dispatch(action, calibration, provider);
    assert.equal(result.accepted, false);
    assert.equal(result.dispatched, false);
    assert.equal(result.reason, 'android_rejected_gesture');
  }
});

test('does not dispatch without a valid calibration or native provider', () => {
  const api = require('../core/genshin-touch-actions');
  assert.equal(api.dispatch({ type: 'tap_button', button: 'attack' }, null, {}).accepted, false);
  assert.equal(api.dispatch({ type: 'tap_button', button: 'attack' }, calibration, {}).reason,
    'native_input_provider_unavailable');
});

test('returns wait duration without sending a gesture', () => {
  const calls = [];
  const result = require('../core/genshin-touch-actions').dispatch(
    { type: 'wait', durationMs: 500 },
    calibration,
    { executeGameAction(action) { calls.push(action); return true; } }
  );
  assert.equal(result.waitMs, 500);
  assert.equal(result.dispatched, false);
  assert.deepEqual(calls, []);
});


test('validates optional minimap calibration bounds without breaking older calibrations',()=>{
  const withMinimap={...calibration,zones:{...calibration.zones,
    minimap:{left:0.78,top:0.06,right:0.97,bottom:0.28}}};
  assert.equal(validateCalibration(calibration),true);
  assert.equal(validateCalibration(withMinimap),true);
  assert.equal(validateCalibration({...withMinimap,zones:{...withMinimap.zones,
    minimap:{left:0.9,top:0.2,right:0.8,bottom:0.1}}}),false);
});

test('validates optional map identity metadata when present', () => {
  const complete = {...calibration, mapIdentity: {
    mapId: 'teyvat-main', region: 'Mondstadt', floor: 'Ground'
  }};
  assert.equal(validateCalibration(complete), true);
  assert.equal(validateCalibration({...complete, mapIdentity: {
    mapId: 'teyvat-main', region: '', floor: 'Ground'
  }}), false);
  assert.equal(validateCalibration({...complete, mapIdentity: {
    mapId: 'teyvat-main', region: 'Mondstadt'
  }}), false);
});

test('compiles movement and camera as one simultaneous two-pointer Android gesture', () => {
  const api = require('../core/genshin-touch-actions');
  const action = { type: 'move_and_camera', x: 0.5, y: -0.25, dx: -0.4, dy: 0.3, durationMs: 500 };
  const compiled = api.compile(action, calibration);
  assert.equal(compiled.accepted, true);
  assert.equal(compiled.gestures.length, 1);
  assert.equal(compiled.gestures[0].type, 'multi_swipe');

  const calls = [];
  const dispatched = api.dispatch(action, calibration, {
    executeGameAction(nativeAction) { calls.push(nativeAction); return true; }
  });
  assert.equal(dispatched.accepted, true);
  assert.equal(dispatched.dispatched, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].type, 'multi_swipe');
  for (const key of ['moveStartX','moveStartY','moveEndX','moveEndY',
    'cameraStartX','cameraStartY','cameraEndX','cameraEndY']) {
    assert.ok(Number.isFinite(calls[0][key]), 'missing normalized pointer coordinate: ' + key);
    assert.ok(calls[0][key] >= 0 && calls[0][key] <= 1, 'pointer coordinate out of bounds: ' + key);
  }
  assert.equal(calls[0].durationMs, 500);
});

test('treats climbing and ledge traversal as movement states, not standalone buttons', () => {
  const api = require('../core/genshin-touch-actions');
  const safe = {
    state: 'climbing', consensusReady: true,
    frameEvidence: [1000, 1100, 1200].map(frameCapturedAtMs => ({ frameCapturedAtMs, captureGeneration: 4 })),
    captureGeneration: 4, staminaRatio: 0.8, staminaStatus: 'high', staminaTrend: 'approximately_stable'
  };
  const options = { currentCaptureGen: 4, nowMs: 1320, requireTraversal: true };
  assert.equal(api.assessTraversalSafety(safe, options).accepted, true);
  assert.equal(compile({ type: 'move_vector', x: 0, y: -1, traversalContext: safe }, calibration, options).accepted, true);
  assert.equal(compile({ type: 'move_and_camera', x: 0, y: -1, dx: 0.2, dy: 0, durationMs: 400, traversalContext: safe }, calibration, options).accepted, true);
  assert.equal(compile({ type: 'tap_button', button: 'climb' }, calibration).accepted, false);
});

test('blocks traversal movement when frame evidence is stale, mismatched, or stamina is unsafe', () => {
  const safe = {
    state: 'wall_contact', consensusReady: true,
    frameEvidence: [1000, 1100, 1200].map(frameCapturedAtMs => ({ frameCapturedAtMs, captureGeneration: 4 })),
    captureGeneration: 4, staminaRatio: 0.8, staminaStatus: 'high', staminaTrend: 'approximately_stable'
  };
  const options = { currentCaptureGen: 4, nowMs: 1320, requireTraversal: true };
  assert.equal(compile({ type: 'move_vector', x: 0, y: -1, traversalContext: safe }, calibration,
    { ...options, nowMs: 2701 }).reason, 'traversal_visual_evidence_stale_or_unverified');
  assert.equal(compile({ type: 'move_vector', x: 0, y: -1, traversalContext: safe }, calibration,
    { ...options, currentCaptureGen: 5 }).reason, 'traversal_visual_evidence_stale_or_unverified');
  assert.equal(compile({ type: 'move_vector', x: 0, y: -1, traversalContext: {
    ...safe, frameEvidence: safe.frameEvidence.map((frame,index) => index === 2 ? { ...frame, frameCapturedAtMs: 1400 } : frame)
  } }, calibration, options).reason, 'traversal_visual_evidence_stale_or_unverified');
  assert.equal(compile({ type: 'move_vector', x: 0, y: -1, traversalContext: { ...safe, consensusReady: false } }, calibration, options).accepted, false);
  assert.equal(compile({ type: 'move_vector', x: 0, y: -1, traversalContext: { ...safe, staminaRatio: 0.2 } }, calibration, options).reason,
    'traversal_stamina_reserve_insufficient_or_uncertain');
  assert.equal(compile({ type: 'move_vector', x: 0, y: -1, traversalContext: { ...safe, staminaTrend: 'decreasing' } }, calibration, options).accepted, false);
  assert.equal(compile({ type: 'move_vector', x: 0, y: -1, traversalContext: { ...safe, state: 'unknown' } }, calibration, options).accepted, false);
  assert.equal(require('../core/genshin-touch-actions').assessTraversalSafety(null, { ...options, requireTraversal: false }).accepted, true);
  assert.equal(require('../core/genshin-touch-actions').assessTraversalSafety(null, options).accepted, false);
});

test('keeps ordinary calibrated movement unchanged when no traversal state is reported', () => {
  assert.equal(compile({ type: 'move_vector', x: 1, y: 0 }, calibration).accepted, true);
});

test('accepts runtime traversal consensus schema only with fresh three-frame climbing evidence and safe stamina', () => {
  const api = require('../core/genshin-touch-actions');
  const safe = {
    state: 'climbing', consensusReady: true,
    frameEvidence: [1000, 1100, 1200].map(frameCapturedAtMs => ({ frameCapturedAtMs, captureGeneration: 8 })),
    captureGeneration: 8, staminaRatio: 0.72, staminaStatus: 'high',
    staminaTrend: 'approximately_stable'
  };
  const options = { currentCaptureGen: 8, nowMs: 1240, requireTraversal: true };
  assert.equal(api.assessTraversalSafety(safe, options).accepted, true);
  assert.equal(api.assessTraversalSafety({ ...safe, consensusReady: false }, options).accepted, false);
  assert.equal(api.assessTraversalSafety({ ...safe, staminaStatus: 'low' }, options).accepted, false);
  assert.equal(api.assessTraversalSafety({ ...safe, staminaTrend: 'decreasing' }, options).accepted, false);
  assert.equal(api.assessTraversalSafety({ ...safe, captureGeneration: 9 }, options).accepted, false);
});
