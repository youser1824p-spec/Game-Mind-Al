'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createNativeModelProvider } = require('../core/native-model-provider');

const makeNativeApi = (overrides = {}) => ({ generate: () => {}, ...overrides });


// Multimodal contract tests: the native JNI method is intentionally absent until its lifecycle is implemented.
test('rejects vision requests safely while native image inference is not integrated', async () => {
  const provider = createNativeModelProvider({ nativeApi: { generate: () => {} }, callbackTarget: {} });
  await assert.rejects(provider.analyzeLatestFrame('صف المشهد'), /غير مدمج في Android بعد/);
  await assert.rejects(provider.analyzeLatestFrame('  '), /فارغة/);
  await assert.rejects(provider.analyzeLatestFrame('x'.repeat(6001)), /طويلة/);
  provider.dispose();
});

test('routes a bounded vision request through native bridge and validates callback payload', async () => {
  const callbackTarget = {};
  let sent;
  const provider = createNativeModelProvider({
    nativeApi: {
      generate: () => {},
      analyzeLatestFrame: (prompt, id) => {
        sent = { prompt, id };
        queueMicrotask(() => callbackTarget._resolveVision(JSON.stringify({ id, text: 'المشهد يحتوي على قائمة إعدادات' })));
      }
    },
    callbackTarget,
    createRequestId: () => 'vision-1'
  });
  const result = await provider.analyzeLatestFrame('حلل عناصر الواجهة الظاهرة فقط');
  assert.deepEqual(sent, { prompt: 'حلل عناصر الواجهة الظاهرة فقط', id: 'vision-1' });
  assert.equal(result, 'المشهد يحتوي على قائمة إعدادات');
  provider.dispose();
  assert.equal(callbackTarget._resolveVision, undefined);
});

test('rejects malformed vision responses and settles pending vision work on dispose', async () => {
  const callbackTarget = {};
  const provider = createNativeModelProvider({
    nativeApi: {
      generate: () => {},
      analyzeLatestFrame: (_prompt, id) => queueMicrotask(() =>
        callbackTarget._resolveVision(JSON.stringify({ id, text: 42 })))
    },
    callbackTarget,
    createRequestId: () => 'vision-invalid'
  });
  await assert.rejects(provider.analyzeLatestFrame('حلل الصورة'), /غير صالحة/);
  provider.dispose();

  const pendingTarget = {};
  const pendingProvider = createNativeModelProvider({
    nativeApi: { generate: () => {}, analyzeLatestFrame: () => {} },
    callbackTarget: pendingTarget,
    createRequestId: () => 'vision-pending'
  });
  const pending = pendingProvider.analyzeLatestFrame('حلل الصورة');
  pendingProvider.dispose();
  await assert.rejects(pending, /إغلاق موفر تحليل الرؤية/);
  assert.equal(pendingTarget._resolveVision, undefined);
  assert.equal(pendingTarget._rejectVision, undefined);
});

test('reports vision readiness only when Android confirms a loaded projector', () => {
  const ready = createNativeModelProvider({
    nativeApi: { generate: () => {}, isVisionProjectorReady: () => true },
    callbackTarget: {}
  });
  assert.equal(ready.isVisionReady(), true);
  ready.dispose();

  const notReady = createNativeModelProvider({
    nativeApi: { generate: () => {}, isVisionProjectorReady: () => false },
    callbackTarget: {}
  });
  assert.equal(notReady.isVisionReady(), false);
  notReady.dispose();

  const unavailable = createNativeModelProvider({
    nativeApi: { generate: () => {} },
    callbackTarget: {}
  });
  assert.equal(unavailable.isVisionReady(), false);
  unavailable.dispose();
});



test('rejects all new asynchronous work after dispose and makes sync accessors inert', async () => {
  const callbackTarget = {};
  let generateCalls = 0;
  let ocrCalls = 0;
  const provider = createNativeModelProvider({
    nativeApi: {
      generate: () => { generateCalls += 1; },
      recognizeLatestFrame: () => { ocrCalls += 1; },
      analyzeLatestFrame: () => {},
      installArabicOcrModels: () => {},
      listOcrBackends: () => '["mlkit"]',
      selectOcrBackend: () => true,
      isVisionProjectorReady: () => true,
      latestFrameBase64: () => 'ZmFrZQ=='
    },
    callbackTarget
  });

  provider.dispose();
  provider.dispose();
  await assert.rejects(provider.generateText('اختبار'), /موفر النموذج المحلي مغلق/);
  await assert.rejects(provider.recognizeLatestFrame(), /موفر النموذج المحلي مغلق/);
  await assert.rejects(provider.analyzeLatestFrame('حلل المشهد'), /موفر النموذج المحلي مغلق/);
  await assert.rejects(provider.installArabicOcrModels(), /موفر النموذج المحلي مغلق/);
  assert.deepEqual(provider.listOcrBackends(), []);
  assert.equal(provider.selectOcrBackend('mlkit'), false);
  assert.equal(provider.executeGameAction({ type: 'wait', durationMs: 100 }), false);
  assert.equal(provider.isVisionReady(), false);
  assert.equal(provider.getLatestFrameDataUrl(), null);
  assert.equal(generateCalls, 0);
  assert.equal(ocrCalls, 0);
  assert.equal(callbackTarget._resolve, undefined);
  assert.equal(callbackTarget._resolveOCR, undefined);
});

test('aborts pending native generation and ignores its late callback', async () => {
  const callbackTarget = {};
  let sentId;
  let nativeCalls = 0;
  const provider = createNativeModelProvider({
    nativeApi: { generate: (_prompt, id) => { nativeCalls += 1; sentId = id; } },
    callbackTarget,
    timeoutMs: 5000
  });
  const controller = new AbortController();
  const pending = provider.generateText('طلب اختبار', { signal: controller.signal });
  controller.abort();
  await assert.rejects(pending, /بسبب الإيقاف/);
  assert.equal(nativeCalls, 1);
  callbackTarget._resolve({ id: sentId, text: 'نتيجة متأخرة' });
  provider.dispose();
});


test('blocks native game input until explicitly armed and immediately after disarming',()=>{
 let taps=0,swipes=0;
 const provider=createNativeModelProvider({nativeApi:{
  generate:()=>{},
  tap:()=>{taps++;return true;},
  swipe:()=>{swipes++;return true;}
 },callbackTarget:{}});
 assert.equal(provider.executeGameAction({type:'tap',x:0.5,y:0.5}),false);
 assert.equal(provider.executeGameAction({type:'swipe',startX:0.2,startY:0.2,endX:0.8,endY:0.8,durationMs:180}),false);
 assert.equal(provider.setGameInputEnabled(true),true);
 assert.equal(provider.executeGameAction({type:'tap',x:0.5,y:0.5}),true);
 assert.equal(provider.setGameInputEnabled(false),false);
 assert.equal(provider.executeGameAction({type:'tap',x:0.5,y:0.5}),false);
 assert.equal(taps,1);
 assert.equal(swipes,0);
 provider.dispose();
});
test('continues observing an already accepted gesture after the agent aborts',async()=>{
 let status='pending';
 const controller=new AbortController();
 const provider=createNativeModelProvider({nativeApi: makeNativeApi({ getGestureOutcome: () => status }),callbackTarget:{}});
 const pending=provider.waitForGestureCompletion({timeoutMs:1000,pollMs:10,signal:controller.signal});
 controller.abort();
 setTimeout(()=>{status='completed';},30);
 assert.deepEqual(await pending,{completed:true,status:'completed'});
 provider.dispose();
});

test('continues observing an accepted Android gesture after provider disposal',async()=>{
  let status='pending';
  const provider=createNativeModelProvider({nativeApi: makeNativeApi({ getGestureOutcome: () => status }),callbackTarget:{}});
  const pending=provider.waitForGestureCompletion({timeoutMs:1000,pollMs:10});
  provider.dispose();
  setTimeout(()=>{status='completed';},30);
  assert.deepEqual(await pending,{completed:true,status:'completed'});
  assert.deepEqual(
    await provider.waitForGestureCompletion({timeoutMs:100,pollMs:10}),
    {completed:false,status:'outcome_unavailable'}
  );
});

test('waits until Android confirms gesture completion', async () => {
  let status = 'pending';
  const provider = createNativeModelProvider({
    nativeApi: makeNativeApi({ getGestureOutcome: () => status }),
    callbackTarget: {}
  });
  const pending = provider.waitForGestureCompletion({ timeoutMs: 1000, pollMs: 10 });
  setTimeout(() => { status = 'completed'; }, 30);
  const result = await pending;
  assert.deepEqual(result, { completed: true, status: 'completed' });
  provider.dispose();
});

test('fails closed when Android cancels a gesture or completion times out', async () => {
  const cancelled = createNativeModelProvider({
    nativeApi: makeNativeApi({ getGestureOutcome: () => 'cancelled' }),
    callbackTarget: {}
  });
  assert.deepEqual(
    await cancelled.waitForGestureCompletion({ timeoutMs: 200, pollMs: 10 }),
    { completed: false, status: 'cancelled' }
  );
  cancelled.dispose();

  const pending = createNativeModelProvider({
    nativeApi: makeNativeApi({ getGestureOutcome: () => 'pending' }),
    callbackTarget: {}
  });
  assert.deepEqual(
    await pending.waitForGestureCompletion({ timeoutMs: 100, pollMs: 10 }),
    { completed: false, status: 'timeout' }
  );
  pending.dispose();
});

test('returns the exact native source-frame timestamp with OCR results',async()=>{
  const callbackTarget={};
  let sentId;
  const provider=createNativeModelProvider({
    nativeApi:{
      generate:()=>{},
      recognizeLatestFrame:id=>{
        sentId=id;
        queueMicrotask(()=>callbackTarget._resolveOCR(JSON.stringify({
          id,text:'Mondstadt Ground',lines:[],capturedAtMs:123456
        })));
      }
    },
    callbackTarget,
    createRequestId:()=> 'ocr-frame-1'
  });
  const result=await provider.recognizeLatestFrame();
  assert.equal(sentId,'ocr-frame-1');
  assert.equal(result.capturedAtMs,123456);
  assert.equal(result.text,'Mondstadt Ground');
  provider.dispose();
});
