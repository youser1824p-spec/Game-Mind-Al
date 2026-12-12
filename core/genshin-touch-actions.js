'use strict';

(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.GameMindGenshinTouch = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  const BUTTONS = new Set(['attack', 'skill', 'burst', 'jump', 'interact', 'dash']);
  const ZONES = new Set(['movement', 'camera']);
  const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

  function validPoint(point) {
    return point && Number.isFinite(point.x) && Number.isFinite(point.y) &&
      point.x >= 0 && point.x <= 1 && point.y >= 0 && point.y <= 1;
  }

  function validateCalibration(calibration) {
    if (!calibration || calibration.orientation !== 'landscape' ||
        !Number.isFinite(calibration.viewportAspectRatio) || calibration.viewportAspectRatio <= 1 ||
        !calibration.controls || !calibration.zones) return false;
    for (const button of BUTTONS) {
      if (!validPoint(calibration.controls[button])) return false;
    }
    for (const zone of ZONES) {
      const rect = calibration.zones[zone];
      if (!rect || !validPoint({ x: rect.left, y: rect.top }) ||
          !validPoint({ x: rect.right, y: rect.bottom }) ||
          rect.right <= rect.left || rect.bottom <= rect.top) return false;
    }
    if (calibration.mapIdentity !== undefined) {
      const identity = calibration.mapIdentity;
      if (!identity || ['mapId', 'region', 'floor'].some(key =>
        typeof identity[key] !== 'string' || !identity[key].trim())) return false;
    }
    if (calibration.zones.minimap !== undefined) {
      const rect = calibration.zones.minimap;
      if (!rect || !validPoint({ x: rect.left, y: rect.top }) ||
          !validPoint({ x: rect.right, y: rect.bottom }) ||
          rect.right - rect.left < 0.04 || rect.bottom - rect.top < 0.04) return false;
    }
    return true;
  }

  function normalizeVector(x, y) {
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      throw new TypeError('متجه الحركة غير صالح');
    }
    const magnitude = Math.hypot(x, y);
    if (magnitude > 1.001) throw new RangeError('قيمة متجه الحركة يتجاوز الحد');
    if (magnitude <= 1) return { x, y };
    return { x: x / magnitude, y: y / magnitude };
  }

  function normalizeDirection(x, y) {
    if (!Number.isFinite(x) || !Number.isFinite(y) || Math.abs(x) > 1.001 || Math.abs(y) > 1.001) {
      throw new RangeError('اتجاه الإيماءة خارج الحدود');
    }
    const magnitude = Math.hypot(x, y);
    return magnitude > 1 ? { x: x / magnitude, y: y / magnitude } : { x, y };
  }

  function hasValidThreeFrames(frames, currentCaptureGen, nowMs) {
    if (!Number.isSafeInteger(currentCaptureGen) || currentCaptureGen < 0 ||
        !Number.isSafeInteger(nowMs) || nowMs < 0 ||
        !Array.isArray(frames) || frames.length !== 3) return false;
    if (!frames.every(frame => frame && typeof frame === 'object' &&
        Number.isSafeInteger(frame.captureGeneration) && frame.captureGeneration === currentCaptureGen &&
        Number.isSafeInteger(frame.frameCapturedAtMs) && frame.frameCapturedAtMs >= 0)) return false;
    const times = frames.map(frame => frame.frameCapturedAtMs);
    return times[0] < times[1] && times[1] < times[2] &&
      times[2] <= nowMs && nowMs - times[0] <= 1500;
  }

  function assessTraversalSafety(context, options = {}) {
    const requireTraversal = options.requireTraversal === true;
    if (context === undefined || context === null) {
      return requireTraversal
        ? { accepted: false, required: true, reason: 'missing_required_traversal_context' }
        : { accepted: true, required: false, reason: null };
    }
    const states = new Set(['wall_contact', 'climbing', 'ledge_approach', 'ledge_transition']);
    if (!context || typeof context !== 'object' || Array.isArray(context) ||
        !states.has(context.state)) {
      return { accepted: false, required: true, reason: 'unknown_or_invalid_traversal_state' };
    }
    const currentCaptureGen = options.currentCaptureGen;
    const nowMs = options.nowMs;
    if (!Number.isSafeInteger(currentCaptureGen) || currentCaptureGen < 0 ||
        !Number.isSafeInteger(nowMs) || nowMs < 0 ||
        !Number.isSafeInteger(context.captureGeneration) ||
        context.captureGeneration !== currentCaptureGen ||
        !hasValidThreeFrames(context.frameEvidence, currentCaptureGen, nowMs) ||
        context.consensusReady !== true) {
      return { accepted: false, required: true, reason: 'traversal_visual_evidence_stale_or_unverified' };
    }
    if (!Number.isFinite(context.staminaRatio) || context.staminaRatio < 0.25 ||
        context.staminaRatio > 1 || !['high', 'medium'].includes(context.staminaStatus) ||
        !['approximately_stable', 'increasing_or_noisy'].includes(context.staminaTrend)) {
      return { accepted: false, required: true, reason: 'traversal_stamina_reserve_insufficient_or_uncertain' };
    }
    return { accepted: true, required: true, reason: 'fresh_three_frame_traversal_evidence_and_stamina_reserve' };
  }

  function compile(action, calibration, options = {}) {
    if (!validateCalibration(calibration)) {
      return { accepted: false, reason: 'calibration_missing_or_invalid', gestures: [] };
    }
    if (!action || typeof action.type !== 'string') {
      return { accepted: false, reason: 'invalid_action', gestures: [] };
    }

    if (action.type === 'wait') {
      const durationMs = action.durationMs;
      if (!Number.isInteger(durationMs) || durationMs < 100 || durationMs > 3000) {
        return { accepted: false, reason: 'invalid_wait_duration', gestures: [] };
      }
      return { accepted: true, gestures: [], waitMs: durationMs };
    }

    if (action.type === 'tap_button') {
      if (!BUTTONS.has(action.button)) {
        return { accepted: false, reason: 'unknown_button', gestures: [] };
      }
      const point = calibration.controls[action.button];
      return {
        accepted: true,
        gestures: [{ type: 'tap', x: point.x, y: point.y, durationMs: 55, control: action.button }]
      };
    }

    if (action.type === 'move_vector') {
      const traversal = assessTraversalSafety(action.traversalContext, options);
      if (!traversal.accepted) return { accepted: false, reason: traversal.reason, gestures: [] };
      const vector = normalizeVector(action.x, action.y);
      const durationMs = action.durationMs === undefined ? 450 : action.durationMs;
      if (!Number.isInteger(durationMs) || durationMs < 200 || durationMs > 900) {
        return { accepted: false, reason: 'invalid_movement_duration', gestures: [] };
      }
      const rect = calibration.zones.movement;
      const center = { x: Number(((rect.left + rect.right) / 2).toFixed(12)), y: Number(((rect.top + rect.bottom) / 2).toFixed(12)) };
      const radius = Math.min(rect.right - rect.left, rect.bottom - rect.top) * 0.42;
      return {
        accepted: true,
        gestures: [{
          type: 'swipe',
          start: center,
          end: {
            x: clamp(center.x + vector.x * radius, rect.left, rect.right),
            y: clamp(center.y + vector.y * radius, rect.top, rect.bottom)
          },
          durationMs,
          control: 'movement'
        }]
      };
    }

    if (action.type === 'move_and_camera') {
      const traversal = assessTraversalSafety(action.traversalContext, options);
      if (!traversal.accepted) return { accepted: false, reason: traversal.reason, gestures: [] };
      const move = normalizeVector(action.x, action.y);
      const camera = normalizeDirection(action.dx, action.dy);
      const durationMs = action.durationMs;
      if (!Number.isInteger(durationMs) || durationMs < 300 || durationMs > 800) {
        return { accepted: false, reason: 'invalid_combined_duration', gestures: [] };
      }
      const moveRect = calibration.zones.movement;
      const moveCenter = {
        x: Number(((moveRect.left + moveRect.right) / 2).toFixed(12)),
        y: Number(((moveRect.top + moveRect.bottom) / 2).toFixed(12))
      };
      const moveRadius = Math.min(moveRect.right - moveRect.left, moveRect.bottom - moveRect.top) * 0.42;
      const cameraRect = calibration.zones.camera;
      const cameraCenter = {
        x: (cameraRect.left + cameraRect.right) / 2,
        y: (cameraRect.top + cameraRect.bottom) / 2
      };
      const cameraDistance = Math.min(cameraRect.right - cameraRect.left, cameraRect.bottom - cameraRect.top) * 0.35;
      return {
        accepted: true,
        gestures: [{
          type: 'multi_swipe',
          moveStart: moveCenter,
          moveEnd: {
            x: clamp(moveCenter.x + move.x * moveRadius, moveRect.left, moveRect.right),
            y: clamp(moveCenter.y + move.y * moveRadius, moveRect.top, moveRect.bottom)
          },
          cameraStart: cameraCenter,
          cameraEnd: {
            x: clamp(cameraCenter.x + camera.x * cameraDistance, cameraRect.left, cameraRect.right),
            y: clamp(cameraCenter.y + camera.y * cameraDistance, cameraRect.top, cameraRect.bottom)
          },
          durationMs,
          control: 'movement_and_camera'
        }]
      };
    }

    if (action.type === 'camera_drag') {
      const rect = calibration.zones.camera;
      const vector = normalizeDirection(action.dx, action.dy);
      const durationMs = action.durationMs;
      if (!Number.isInteger(durationMs) || durationMs < 100 || durationMs > 800) {
        return { accepted: false, reason: 'invalid_camera_duration', gestures: [] };
      }
      const start = {
        x: (rect.left + rect.right) / 2,
        y: (rect.top + rect.bottom) / 2
      };
      const maxDistance = Math.min(rect.right - rect.left, rect.bottom - rect.top) * 0.35;
      return {
        accepted: true,
        gestures: [{
          type: 'swipe',
          start,
          end: {
            x: clamp(start.x + vector.x * maxDistance, rect.left, rect.right),
            y: clamp(start.y + vector.y * maxDistance, rect.top, rect.bottom)
          },
          durationMs,
          control: 'camera'
        }]
      };
    }

    return { accepted: false, reason: 'unsupported_action_type', gestures: [] };
  }


  function dispatch(action, calibration, provider, options = {}) {
    const compiled = compile(action, calibration, options);
    if (!compiled.accepted) return compiled;
    if (!provider || typeof provider.executeGameAction !== 'function') {
      return { accepted: false, reason: 'native_input_provider_unavailable', gestures: [] };
    }
    if (compiled.waitMs) return { accepted: true, waitMs: compiled.waitMs, dispatched: false };
    // Android accepts only one in-flight accessibility gesture at a time.
    // Reject malformed multi-gesture plans rather than partially dispatching them.
    if (!Array.isArray(compiled.gestures) || compiled.gestures.length !== 1) {
      return { accepted: false, reason: 'invalid_gesture_count', gestures: compiled.gestures || [], dispatched: false };
    }
    const results = compiled.gestures.map(gesture => {
      if (gesture.type === 'tap') {
        return provider.executeGameAction({ type: 'tap', x: gesture.x, y: gesture.y });
      }
      if (gesture.type === 'swipe') {
        return provider.executeGameAction({
          type: 'swipe',
          startX: gesture.start.x,
          startY: gesture.start.y,
          endX: gesture.end.x,
          endY: gesture.end.y,
          durationMs: gesture.durationMs
        });
      }
      if (gesture.type === 'multi_swipe') {
        return provider.executeGameAction({
          type: 'multi_swipe',
          moveStartX: gesture.moveStart.x,
          moveStartY: gesture.moveStart.y,
          moveEndX: gesture.moveEnd.x,
          moveEndY: gesture.moveEnd.y,
          cameraStartX: gesture.cameraStart.x,
          cameraStartY: gesture.cameraStart.y,
          cameraEndX: gesture.cameraEnd.x,
          cameraEndY: gesture.cameraEnd.y,
          durationMs: gesture.durationMs
        });
      }
      return false;
    });
    const dispatched = results.every(result => result === true);
    return {
      accepted: dispatched,
      reason: dispatched ? null : 'android_rejected_gesture',
      gestures: compiled.gestures,
      dispatched
    };
  }

  return { validateCalibration, compile, normalizeVector, assessTraversalSafety, dispatch };
});
