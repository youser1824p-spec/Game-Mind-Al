'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createGameAgent, validateActionShape, STATES } = require('../core/game-agent-core');

test('ينفذ حلقة الملاحظة والتخطيط والتنفيذ حتى يعلن المخطط اكتمال الهدف', async () => {
  let plans = 0;
  const executed = [];
  const agent = createGameAgent({
    observe: async () => ({ frame: 'sample' }),
    perceive: async observation => ({ visible: Boolean(observation.frame) }),
    plan: async () => (++plans <= 2 ? { type: 'tap', x: 0.5, y: 0.6 } : { done: true }),
    execute: async action => executed.push(action),
    validateCompletion: async () => true
  });

  const result = await agent.start();
  assert.deepEqual(executed, [
    { type: 'tap', x: 0.5, y: 0.6 },
    { type: 'tap', x: 0.5, y: 0.6 }
  ]);
  assert.equal(result.state, STATES.STOPPED);
  assert.equal(result.reason, 'goal_reached');
  assert.equal(result.actionCount, 2);
});

test('accepts the combined movement and camera action shape within duration and vector bounds', () => {
  const valid = { type:'move_and_camera', x:0.3, y:-0.2, dx:0.1, dy:0.25, durationMs:500 };
  assert.equal(validateActionShape(valid, 1000), true);
  assert.equal(validateActionShape({...valid, durationMs:299}, 1000), false);
  assert.equal(validateActionShape({...valid, durationMs:801}, 1000), false);
  assert.equal(validateActionShape({...valid, durationMs:700}, 600), false);
  assert.equal(validateActionShape({...valid, dx:NaN}, 1000), false);
  assert.equal(validateActionShape({...valid, x:0.9, y:0.9}, 1000), false);
  assert.equal(validateActionShape({...valid, dy:1.2}, 1000), false);
});

test('يرفض الإحداثيات أو مدد الإيماءات خارج الحدود قبل التنفيذ', async () => {
  let executed = false;
  const agent = createGameAgent({
    observe: async () => ({}),
    perceive: async () => ({}),
    plan: async () => ({ type: 'tap', x: 1.2, y: 0.4 }),
    execute: async () => { executed = true; },
    validateCompletion: async () => true
  });

  const result = await agent.start();
  assert.equal(executed, false);
  assert.equal(result.state, STATES.ERROR);
  assert.match(result.reason, /غير صالحة/);
  assert.equal(validateActionShape({ type: 'swipe', startX: 0, startY: 0, endX: 1, endY: 1, durationMs: 900 }, 1000), true);
  assert.equal(validateActionShape({ type: 'swipe', startX: 0, startY: 0, endX: 1, endY: 1, durationMs: 5000 }, 1000), false);
});

test('الإيقاف المؤقت يمنع تنفيذ الخطة حتى استئناف المستخدم', async () => {
  let releasePlan;
  let plans = 0;
  const executed = [];
  const agent = createGameAgent({
    observe: async () => ({}),
    perceive: async () => ({}),
    plan: async () => {
      plans += 1;
      if (plans === 1) return new Promise(resolve => { releasePlan = resolve; });
      return { done: true };
    },
    execute: async action => executed.push(action),
    validateCompletion: async () => true
  });

  const completion = agent.start();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(agent.pause(), true);
  releasePlan({ type: 'tap', x: 0.2, y: 0.2 });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(executed.length, 0);
  assert.equal(agent.getStatus().state, STATES.PAUSED);

  assert.equal(agent.resume(), true);
  const result = await completion;
  assert.equal(result.state, STATES.STOPPED);
  assert.equal(result.actionCount, 0);
  assert.equal(executed.length, 0);
  assert.equal(plans, 2);
});

test('stop remains stopping until an already-started action settles',async()=>{
 let finishExecution,executionStarted,verifications=0;
 const started=new Promise(resolve=>{executionStarted=resolve;});
 const agent=createGameAgent({
  observe:async()=>({}),
  perceive:async()=>({}),
  plan:async()=>({type:'tap',x:0.5,y:0.5}),
  execute:async()=>{executionStarted();await new Promise(resolve=>{finishExecution=resolve;});},
  verifyAction:async()=>{verifications++;return true;},
  postActionDelayMs:0
 });
 const running=agent.start();
 await started;
 const stopping=agent.stop();
 assert.equal(agent.getStatus().state,STATES.STOPPING);
 let settled=false;
 stopping.then(()=>{settled=true;});
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(settled,false);
 finishExecution();
 const result=await stopping;
 await running;
 assert.equal(result.state,STATES.STOPPED);
 assert.equal(agent.getStatus().state,STATES.STOPPED);
 assert.equal(verifications,0);
});

test('stops a stalled planner after the configured consecutive wait limit', async () => {
  let plans = 0;
  let executions = 0;
  const agent = createGameAgent({
    observe: async () => ({}),
    perceive: async () => ({}),
    plan: async () => { plans += 1; return { type:'wait', durationMs:100 }; },
    execute: async () => { executions += 1; },
    verifyAction: async () => true,
    delay: async () => {},
    postActionDelayMs: 0,
    maxConsecutiveWaitActions: 3
  });
  const result = await agent.start();
  assert.equal(result.state, STATES.STOPPED);
  assert.equal(result.reason, 'wait_limit');
  assert.equal(result.actionCount, 3);
  assert.equal(plans, 3);
  assert.equal(executions, 3);
});

test('حد الجلسة يوقف الوكيل تلقائياً', async () => {
  let executions = 0;
  const agent = createGameAgent({
    observe: async () => ({}),
    perceive: async () => ({}),
    plan: async () => ({ type: 'tap', x: 0.5, y: 0.5 }),
    execute: async () => { executions += 1; },
    maxActionsPerSession: 3
  });

  const result = await agent.start();
  assert.equal(executions, 3);
  assert.equal(result.reason, 'action_limit');
  assert.equal(result.state, STATES.STOPPED);
});


test('يعيد قراءة الشاشة بعد كل إجراء ولا يخطط اعتماداً على إطار قديم', async () => {
  let observations = 0;
  let plans = 0;
  const seen = [];
  const agent = createGameAgent({
    observe: async () => ({ frameVersion: ++observations }),
    perceive: async observation => observation,
    plan: async perception => {
      seen.push(perception.frameVersion);
      return ++plans === 1
        ? { type: 'tap', x: 0.4, y: 0.5 }
        : { done: true };
    },
    execute: async () => {},
    validateCompletion: async () => true
  });
  const result = await agent.start();
  assert.deepEqual(seen, [1, 2]);
  assert.equal(observations, 2);
  assert.equal(result.reason, 'goal_reached');
  assert.equal(result.actionCount, 1);
});

test('الإيقاف أثناء انتظار التخطيط يمنع تنفيذ الإجراء المتأخر', async () => {
  let finishPlan;
  let executed = false;
  const agent = createGameAgent({
    observe: async () => ({}),
    perceive: async () => ({}),
    plan: async () => new Promise(resolve => { finishPlan = resolve; }),
    execute: async () => { executed = true; }
  });
  const completion = agent.start();
  await new Promise(resolve => setImmediate(resolve));
  const stopped = agent.stop();
  finishPlan({ type: 'tap', x: 0.5, y: 0.5 });
  await Promise.all([completion, stopped]);
  assert.equal(executed, false);
  assert.equal(agent.getStatus().state, STATES.STOPPED);
});


test('الإيقاف أثناء التحقق غير المتزامن يمنع إطلاق الإجراء بعد انتهاء التحقق', async () => {
  let finishValidation;
  let executed = false;
  const agent = createGameAgent({
    observe: async () => ({}),
    perceive: async () => ({}),
    plan: async () => ({ type: 'tap', x: 0.5, y: 0.5 }),
    validateAction: async () => new Promise(resolve => { finishValidation = resolve; }),
    execute: async () => { executed = true; }
  });
  const completion = agent.start();
  await new Promise(resolve => setImmediate(resolve));
  const stopped = agent.stop();
  finishValidation(true);
  await Promise.all([completion, stopped]);
  assert.equal(executed, false);
  assert.equal(agent.getStatus().state, STATES.STOPPED);
});

test('الإيقاف المؤقت أثناء التحقق ينتظر استئناف المستخدم قبل التنفيذ', async () => {
  let finishValidation;
  let signalValidationStarted;
  const validationStarted = new Promise(resolve => { signalValidationStarted = resolve; });
  let executed = false;
  let planCount = 0;
  const agent = createGameAgent({
    observe: async () => ({}),
    perceive: async () => ({}),
    plan: async () => (++planCount === 1
      ? { type: 'tap', x: 0.5, y: 0.5 }
      : { done: true }),
    validateAction: async () => {
      signalValidationStarted();
      return new Promise(resolve => { finishValidation = resolve; });
    },
    execute: async () => { executed = true; },
    validateCompletion: async () => true
  });
  const completion = agent.start();
  await validationStarted;
  assert.equal(agent.pause(), true);
  finishValidation(true);
  assert.equal(executed, false);
  assert.equal(agent.getStatus().state, STATES.PAUSED);
  // Resume immediately after validation resolves to exercise the fast-resume race.
  assert.equal(agent.resume(), true);
  const result = await completion;
  assert.equal(executed, false);
  assert.equal(result.state, STATES.STOPPED);
  assert.equal(result.actionCount, 0);
  assert.equal(planCount, 2);
});


test('after pausing during an in-flight action, waits for completion then re-observes without verifying or reusing the old plan',async()=>{
 let finishExecution,finishExecutionStarted,observations=0,plans=0,verifications=0;
 const executionStarted=new Promise(resolve=>{finishExecutionStarted=resolve;});
 const agent=createGameAgent({
  observe:async()=>({frameVersion:++observations}),
  perceive:async value=>value,
  plan:async()=> (++plans===1?{type:'tap',x:0.4,y:0.5}:{done:true}),
  execute:async()=>{finishExecutionStarted();await new Promise(resolve=>{finishExecution=resolve;});},
  verifyAction:async()=>{verifications++;return true;},
  validateCompletion:async()=>true,
  postActionDelayMs:0
 });
 const completion=agent.start();
 await executionStarted;
 assert.equal(agent.pause(),true);
 finishExecution();
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(agent.getStatus().state,STATES.PAUSED);
 assert.equal(agent.resume(),true);
 const result=await completion;
 assert.equal(result.state,STATES.STOPPED);
 assert.equal(observations,2);
 assert.equal(plans,2);
 assert.equal(verifications,0);
 assert.equal(result.actionCount,1);
});

test('does not declare a goal complete without explicit completion evidence', async () => {
  const rejected = createGameAgent({
    observe: async () => ({}), perceive: async () => ({}),
    plan: async () => ({ done: true }), execute: async () => {},
    validateCompletion: async () => false
  });
  const rejectedResult = await rejected.start();
  assert.equal(rejectedResult.state, STATES.ERROR);
  assert.match(rejectedResult.reason, /لا توجد أدلة موثوقة/);

  const accepted = createGameAgent({
    observe: async () => ({}), perceive: async () => ({}),
    plan: async () => ({ done: true }), execute: async () => {},
    validateCompletion: async () => true
  });
  const acceptedResult = await accepted.start();
  assert.equal(acceptedResult.state, STATES.STOPPED);
  assert.equal(acceptedResult.reason, 'goal_reached');
});

test('يتحقق من بقاء قناة التحكم والشاشة بعد الإجراء ويتوقف عند فشل التحقق', async () => {
  let checks = 0;
  let executions = 0;
  const agent = createGameAgent({
    observe: async () => ({}),
    perceive: async () => ({}),
    plan: async () => ({ type: 'tap', x: 0.5, y: 0.5 }),
    execute: async () => { executions += 1; },
    verifyAction: async () => { checks += 1; return false; },
    postActionDelayMs: 0
  });
  const result = await agent.start();
  assert.equal(executions, 1);
  assert.equal(checks, 1);
  assert.equal(result.state, STATES.ERROR);
  assert.match(result.reason, /تعذر التحقق/);
  assert.equal(result.actionCount, 1);
});


test('blocks a new session until the previous stopped loop has fully settled', async () => {
  let finishObservation;
  let observations = 0;
  const agent = createGameAgent({
    observe: async () => {
      observations += 1;
      if (observations === 1) return new Promise(resolve => { finishObservation = resolve; });
      return {};
    },
    perceive: async () => ({}),
    plan: async () => ({ done: true }),
    execute: async () => {},
    validateCompletion: async () => true
  });

  const first = agent.start();
  await new Promise(resolve => setImmediate(resolve));
  const stopped = agent.stop();
  assert.equal(stopped, first);
  assert.throws(() => agent.start(), /الجلسة السابقة لم تنتهِ/);

  finishObservation({});
  const firstResult = await first;
  assert.equal(firstResult.state, STATES.STOPPED);
  const secondResult = await agent.start();
  assert.equal(secondResult.reason, 'goal_reached');
  assert.equal(observations, 2);
});
