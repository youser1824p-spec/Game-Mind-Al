'use strict';

(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.GameMindAgent = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
const STATES = Object.freeze({
  STOPPED: 'stopped',
  STOPPING: 'stopping',
  RUNNING: 'running',
  PAUSED: 'paused',
  ERROR: 'error'
});

function isUnit(value) {
  return Number.isFinite(value) && value >= 0 && value <= 1;
}

function validateActionShape(action, maxActionDurationMs) {
  if (!action || typeof action !== 'object' || Array.isArray(action)) return false;
  if (action.type === 'tap') return isUnit(action.x) && isUnit(action.y);
  if (action.type === 'swipe') {
    return isUnit(action.startX) && isUnit(action.startY) &&
      isUnit(action.endX) && isUnit(action.endY) &&
      Number.isInteger(action.durationMs) &&
      action.durationMs >= 100 && action.durationMs <= maxActionDurationMs;
  }
  if (action.type === 'tap_button') {
    return ['attack', 'skill', 'burst', 'jump', 'interact', 'dash'].includes(action.button);
  }
  if (action.type === 'move_vector') {
    return Number.isFinite(action.x) && Number.isFinite(action.y) &&
      Math.hypot(action.x, action.y) <= 1.001;
  }
  if (action.type === 'camera_drag') {
    return Number.isFinite(action.dx) && Number.isFinite(action.dy) &&
      Math.hypot(action.dx, action.dy) <= 1.001 &&
      Number.isInteger(action.durationMs) && action.durationMs >= 100 &&
      action.durationMs <= Math.min(800, maxActionDurationMs);
  }
  if (action.type === 'move_and_camera') {
    return [action.x, action.y, action.dx, action.dy].every(Number.isFinite) &&
      Math.hypot(action.x, action.y) <= 1.001 &&
      Math.hypot(action.dx, action.dy) <= 1.001 &&
      Number.isInteger(action.durationMs) && action.durationMs >= 300 &&
      action.durationMs <= Math.min(800, maxActionDurationMs);
  }
  if (action.type === 'wait') {
    return Number.isInteger(action.durationMs) &&
      action.durationMs >= 0 && action.durationMs <= maxActionDurationMs;
  }
  return false;
}

function abortableDelay(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(new Error('تم إيقاف الوكيل'));
    const timer = setTimeout(resolve, ms);
    signal.addEventListener('abort', () => {
      clearTimeout(timer);
      reject(new Error('تم إيقاف الوكيل'));
    }, { once: true });
  });
}

/**
 * Small-horizon observe -> perceive -> plan -> validate -> act loop.
 * Platform adapters are injected; this module never performs device I/O itself.
 */
function createGameAgent({
  observe,
  perceive,
  plan,
  execute,
  validateAction = () => true,
  validateCompletion = async () => false,
  verifyAction = () => true,
  onStateChange = () => {},
  maxActionsPerSession = 500,
  maxConsecutiveWaitActions = 8,
  maxActionDurationMs = 1000,
  postActionDelayMs = 200,
  delay = abortableDelay
} = {}) {
  for (const [name, fn] of Object.entries({ observe, perceive, plan, execute })) {
    if (typeof fn !== 'function') throw new TypeError(name + ' must be a function');
  }
  if (typeof validateAction !== 'function' || typeof validateCompletion !== 'function' ||
      typeof verifyAction !== 'function' || typeof onStateChange !== 'function') {
    throw new TypeError('callbacks must be functions');
  }
  if (!Number.isInteger(postActionDelayMs) || postActionDelayMs < 0 || postActionDelayMs > 2000) {
    throw new RangeError('postActionDelayMs is invalid');
  }
  if (!Number.isInteger(maxActionsPerSession) || maxActionsPerSession < 1) {
    throw new RangeError('maxActionsPerSession is invalid');
  }
  if (!Number.isInteger(maxConsecutiveWaitActions) || maxConsecutiveWaitActions < 1) {
    throw new RangeError('maxConsecutiveWaitActions is invalid');
  }
  if (!Number.isInteger(maxActionDurationMs) || maxActionDurationMs < 100 || maxActionDurationMs > 5000) {
    throw new RangeError('maxActionDurationMs is invalid');
  }

  let state = STATES.STOPPED;
  let reason = 'not_started';
  let actionCount = 0;
  let consecutiveWaitActions = 0;
  let controller = null;
  let resumeWaiter = null;
  let pausePromise = null;
  let loopPromise = null;
  let pauseVersion = 0;

  function setState(next, nextReason) {
    state = next;
    reason = nextReason;
    onStateChange({ state, reason, actionCount });
  }

  async function waitWhilePaused(signal) {
    while (state === STATES.PAUSED && !signal.aborted) {
      // Create the gate in pause(), not lazily here, so a fast resume cannot
      // race ahead of waiter registration.
      if (!pausePromise) {
        pausePromise = new Promise(resolve => { resumeWaiter = resolve; });
      }
      const waiting = pausePromise;
      await waiting;
      if (pausePromise === waiting) pausePromise = null;
      resumeWaiter = null;
    }
  }

  async function runLoop(signal) {
    try {
      while (!signal.aborted && state !== STATES.STOPPED) {
        await waitWhilePaused(signal);
        if (signal.aborted || state === STATES.STOPPED) break;
        const iterationPauseVersion=pauseVersion;

        const observation = await observe({ signal, actionCount });
        if (signal.aborted) break;
        const perception = await perceive(observation, { signal, actionCount });
        if (signal.aborted) break;
        const action = await plan(perception, { signal, actionCount });
        await waitWhilePaused(signal);

        if (signal.aborted || state === STATES.STOPPED) break;
        if (action && action.done === true) {
          const completionVerified = await validateCompletion({ observation, perception, signal, actionCount });
          if (signal.aborted) break;
          if(pauseVersion!==iterationPauseVersion){
            await waitWhilePaused(signal);
            if(signal.aborted||state===STATES.STOPPED)break;
            continue;
          }
          if (completionVerified !== true) {
            throw new Error('لا توجد أدلة موثوقة تؤكد اكتمال هدف اللعبة؛ لن أعلن اكتماله');
          }
          setState(STATES.STOPPED, 'goal_reached');
          break;
        }

        const actionIsValid = validateActionShape(action, maxActionDurationMs) &&
          await validateAction(action, { observation, perception, actionCount });
        if (!actionIsValid) {
          throw new Error('رفض الوكيل خطة غير صالحة أو خارج الحدود');
        }

        // Re-check pause/stop after asynchronous validation: a late validator
        // must never release an action after the user has paused or stopped.
        await waitWhilePaused(signal);
        if (signal.aborted || state === STATES.STOPPED) break;
        // Discard any plan prepared before a pause; resumption must begin with a new observation.
        if(pauseVersion!==iterationPauseVersion)continue;

        await execute(action, { observation, perception, signal, actionCount });
        // Count an action as soon as the adapter confirms execution. A pause
        // during the in-flight action must not erase an already-dispatched action.
        actionCount += 1;
        if(pauseVersion!==iterationPauseVersion){
          await waitWhilePaused(signal);
          if(signal.aborted||state===STATES.STOPPED)break;
          continue;
        }
        if (signal.aborted) break;
        if (action.type === 'wait' && action.durationMs > 0) {
          await delay(action.durationMs, signal);
        } else if (postActionDelayMs > 0) {
          // Let the game UI settle before checking the input/screen channel again.
          await delay(postActionDelayMs, signal);
        }
        if (signal.aborted) break;
        if(pauseVersion!==iterationPauseVersion){
          await waitWhilePaused(signal);
          if(signal.aborted||state===STATES.STOPPED)break;
          continue;
        }
        const actionVerified = await verifyAction(action, {
          observation, perception, signal, actionCount: actionCount - 1
        });
        if (signal.aborted) break;
        if(pauseVersion!==iterationPauseVersion){
          await waitWhilePaused(signal);
          if(signal.aborted||state===STATES.STOPPED)break;
          continue;
        }
        if (actionVerified !== true) {
          throw new Error('تعذر التحقق من استمرار استجابة اللعبة بعد الإجراء؛ أوقف الوكيل للمراجعة');
        }
        if (action.type === 'wait') {
          consecutiveWaitActions += 1;
          if (consecutiveWaitActions >= maxConsecutiveWaitActions) {
            setState(STATES.STOPPED, 'wait_limit');
            break;
          }
        } else {
          consecutiveWaitActions = 0;
        }
        if (actionCount >= maxActionsPerSession) {
          setState(STATES.STOPPED, 'action_limit');
          break;
        }
      }
      if (state !== STATES.ERROR && state !== STATES.STOPPED) {
        setState(STATES.STOPPED, 'stopped');
      }
    } catch (error) {
      if (signal.aborted) {
        if (state !== STATES.STOPPED) setState(STATES.STOPPED, 'stopped');
      } else {
        setState(STATES.ERROR, error && error.message ? error.message : 'agent_error');
      }
    }
    return { state, reason, actionCount };
  }

  function start() {
    if (loopPromise) {
      throw new Error(state === STATES.RUNNING || state === STATES.PAUSED
        ? 'الوكيل يعمل بالفعل'
        : 'الجلسة السابقة لم تنتهِ بعد؛ انتظر اكتمال الإيقاف');
    }
    if (state === STATES.RUNNING || state === STATES.PAUSED) {
      throw new Error('الوكيل يعمل بالفعل');
    }
    actionCount = 0;
    controller = new AbortController();
    setState(STATES.RUNNING, 'started');
    const activeLoop = runLoop(controller.signal);
    loopPromise = activeLoop;
    // Keep the session slot occupied until every asynchronous stage has settled.
    // This also blocks a re-entrant start() from an onStateChange callback.
    activeLoop.then(
      () => { if (loopPromise === activeLoop) loopPromise = null; },
      () => { if (loopPromise === activeLoop) loopPromise = null; }
    );
    return activeLoop;
  }

  function pause() {
    if (state !== STATES.RUNNING) return false;
    pauseVersion += 1;
    pausePromise = new Promise(resolve => { resumeWaiter = resolve; });
    setState(STATES.PAUSED, 'user_paused');
    return true;
  }

  function resume() {
    if (state !== STATES.PAUSED) return false;
    setState(STATES.RUNNING, 'user_resumed');
    if (resumeWaiter) resumeWaiter();
    return true;
  }

  function stop() {
    if (state === STATES.STOPPED || state === STATES.STOPPING) return loopPromise || Promise.resolve({ state, reason, actionCount });
    setState(STATES.STOPPING, 'user_stopping');
    controller?.abort();
    if (resumeWaiter) resumeWaiter();
    return loopPromise || Promise.resolve({ state, reason, actionCount });
  }

  return {
    start,
    pause,
    resume,
    stop,
    getStatus: () => ({ state, reason, actionCount }),
    STATES
  };
}

return { createGameAgent, validateActionShape, STATES };
});
