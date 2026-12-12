'use strict';

(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.GameMindNativeProvider = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
function createNativeModelProvider({
  nativeApi,
  callbackTarget = {},
  timeoutMs = 120000,
  createRequestId = () => `gm-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
} = {}) {
  if (!nativeApi || typeof nativeApi.generate !== 'function') {
    throw new TypeError('واجهة Android الأصلية غير متاحة');
  }
  if (!Number.isFinite(timeoutMs) || timeoutMs < 1) {
    throw new TypeError('مهلة الانتظار غير صالحة');
  }

  const pending = new Map();
  const pendingOcr = new Map();
  const pendingOcrInstall = new Map();
  const pendingVision = new Map();
  let disposed = false;
  let gameInputEnabled = false;

  function rejectIfDisposed() {
    return disposed ? Promise.reject(new Error('موفر النموذج المحلي مغلق')) : null;
  }

  function cleanupRequest(request) {
    clearTimeout(request.timer);
    if (request.signal && request.abortHandler) {
      request.signal.removeEventListener('abort', request.abortHandler);
    }
  }

  function registerPending(map, id, request, signal, message, cancelNativeGeneration = false) {
    if (signal && typeof signal.addEventListener !== 'function') {
      request.reject(new TypeError('إشارة الإلغاء غير صالحة'));
      return false;
    }
    request.signal = signal || null;
    request.abortHandler = () => {
      if (map.get(id) !== request) return;
      map.delete(id);
      cleanupRequest(request);
      if (cancelNativeGeneration && typeof nativeApi.cancelGeneration === 'function') {
        try { nativeApi.cancelGeneration(id); } catch (_) { /* local promise still settles */ }
      }
      request.reject(new Error(message));
    };
    map.set(id, request);
    if (signal) {
      if (signal.aborted) {
        request.abortHandler();
        return false;
      }
      signal.addEventListener('abort', request.abortHandler, { once: true });
      if (signal.aborted) {
        request.abortHandler();
        return false;
      }
    }
    return map.get(id) === request;
  }

  function settle(serialized, failed) {
    let result;
    try { result = typeof serialized === 'string' ? JSON.parse(serialized) : serialized; } catch { return; }
    if (!result || typeof result.id !== 'string') return;
    const request = pending.get(result.id);
    if (!request) return;
    pending.delete(result.id);
    cleanupRequest(request);
    if (failed) request.reject(new Error(String(result.error || 'فشل تشغيل النموذج المحلي')));
    else if (typeof result.text === 'string') request.resolve(result.text);
    else request.reject(new Error('استجابة النموذج المحلي غير صالحة'));
  }
  callbackTarget._resolve = payload => settle(payload, false);
  callbackTarget._reject = payload => settle(payload, true);

  function settleOcr(serialized, failed) {
    let result;
    try { result = typeof serialized === 'string' ? JSON.parse(serialized) : serialized; } catch { return; }
    if (!result || typeof result.id !== 'string') return;
    const request = pendingOcr.get(result.id);
    if (!request) return;
    pendingOcr.delete(result.id);
    cleanupRequest(request);
    if (failed) request.reject(new Error(String(result.error || 'تعذر تحليل صورة الشاشة')));
    else if (typeof result.text === 'string' && Array.isArray(result.lines)) request.resolve(result);
    else request.reject(new Error('نتيجة تحليل الشاشة غير صالحة'));
  }
  callbackTarget._resolveOCR = payload => settleOcr(payload, false);
  callbackTarget._rejectOCR = payload => settleOcr(payload, true);

  function settleArabicOcrInstall(serialized, failed) {
    let result;
    try { result = typeof serialized === 'string' ? JSON.parse(serialized) : serialized; } catch { return; }
    if (!result || typeof result.id !== 'string') return;
    const request = pendingOcrInstall.get(result.id);
    if (!request) return;
    pendingOcrInstall.delete(result.id);
    cleanupRequest(request);
    if (failed) request.reject(new Error(String(result.error || 'تعذر تنزيل ملفات OCR العربي')));
    else if (result.verified === true && result.compatible === true &&
        Array.isArray(result.recognizerOutputShape) && result.recognizerOutputShape.length === 3 &&
        result.recognizerOutputShape.every(value => Number.isSafeInteger(value)) &&
        Number.isSafeInteger(result.detectorBytes) && result.detectorBytes > 0 &&
        Number.isSafeInteger(result.recognizerBytes) && result.recognizerBytes > 0 &&
        Number.isSafeInteger(result.configurationBytes) && result.configurationBytes > 0) {
      request.resolve({ verified: true, detectorBytes: result.detectorBytes,
        recognizerBytes: result.recognizerBytes, configurationBytes: result.configurationBytes,
        recognizerOutputShape: result.recognizerOutputShape });
    } else request.reject(new Error('نتيجة تنزيل ملفات OCR العربي غير صالحة'));
  }
  callbackTarget._resolveArabicOcrInstall = payload => settleArabicOcrInstall(payload, false);
  callbackTarget._rejectArabicOcrInstall = payload => settleArabicOcrInstall(payload, true);

  function settleVision(serialized, failed) {
    let result;
    try { result = typeof serialized === 'string' ? JSON.parse(serialized) : serialized; } catch { return; }
    if (!result || typeof result.id !== 'string') return;
    const request = pendingVision.get(result.id);
    if (!request) return;
    pendingVision.delete(result.id);
    cleanupRequest(request);
    if (failed) request.reject(new Error(String(result.error || 'تعذر تحليل الصورة بالنموذج المحلي')));
    else if (typeof result.text === 'string' && result.text.length <= 20000) request.resolve(result.text);
    else request.reject(new Error('استجابة تحليل الرؤية غير صالحة'));
  }
  callbackTarget._resolveVision = payload => settleVision(payload, false);
  callbackTarget._rejectVision = payload => settleVision(payload, true);

  function createId(activeMaps) {
    const id = createRequestId();
    if (typeof id !== 'string' || !id || activeMaps.some(map => map.has(id))) {
      throw new Error('تعذر إنشاء معرف طلب فريد');
    }
    return id;
  }

  function generateText(prompt, { signal } = {}) {
    const closed = rejectIfDisposed();
    if (closed) return closed;
    if (typeof prompt !== 'string' || !prompt.trim()) return Promise.reject(new TypeError('النص المطلوب توليده فارغ'));
    if (prompt.length > 12000) return Promise.reject(new RangeError('تجاوز الطلب الحد المسموح به'));
    let id;
    try { id = createId([pending, pendingOcr, pendingOcrInstall, pendingVision]); } catch (error) { return Promise.reject(error); }
    return new Promise((resolve, reject) => {
      const request = { resolve, reject, timer: null };
      request.timer = setTimeout(() => {
        if (pending.get(id) !== request) return;
        pending.delete(id); cleanupRequest(request); reject(new Error('انتهت مهلة النموذج المحلي'));
      }, timeoutMs);
      if (!registerPending(pending, id, request, signal, 'انتهى طلب النموذج المحلي بسبب الإيقاف', true)) return;
      try { nativeApi.generate(prompt, id); } catch (error) { pending.delete(id); cleanupRequest(request); reject(error); }
    });
  }

  function recognizeLatestFrame({ signal } = {}) {
    const closed = rejectIfDisposed();
    if (closed) return closed;
    if (typeof nativeApi.recognizeLatestFrame !== 'function') return Promise.reject(new Error('ميزة تحليل نصوص الشاشة غير متاحة'));
    let id;
    try { id = createId([pending, pendingOcr, pendingOcrInstall, pendingVision]); } catch (error) { return Promise.reject(error); }
    return new Promise((resolve, reject) => {
      const request = { resolve, reject, timer: null };
      request.timer = setTimeout(() => {
        if (pendingOcr.get(id) !== request) return;
        pendingOcr.delete(id); cleanupRequest(request); reject(new Error('انتهت مهلة تحليل الشاشة'));
      }, timeoutMs);
      if (!registerPending(pendingOcr, id, request, signal, 'انتهى طلب OCR بسبب الإيقاف')) return;
      try { nativeApi.recognizeLatestFrame(id); } catch (error) { pendingOcr.delete(id); cleanupRequest(request); reject(error); }
    });
  }

  function analyzeLatestFrame(prompt, { signal } = {}) {
    const closed = rejectIfDisposed();
    if (closed) return closed;
    if (typeof prompt !== 'string' || !prompt.trim()) return Promise.reject(new TypeError('تعليمات تحليل الصورة فارغة'));
    if (prompt.length > 6000) return Promise.reject(new RangeError('تعليمات تحليل الصورة طويلة أكثر من الحد المسموح'));
    if (typeof nativeApi.analyzeLatestFrame !== 'function') return Promise.reject(new Error('مسار الرؤية متعدد الوسائط غير مدمج في Android بعد'));
    let id;
    try { id = createId([pending, pendingOcr, pendingOcrInstall, pendingVision]); } catch (error) { return Promise.reject(error); }
    return new Promise((resolve, reject) => {
      const request = { resolve, reject, timer: null };
      request.timer = setTimeout(() => {
        if (pendingVision.get(id) !== request) return;
        pendingVision.delete(id); cleanupRequest(request); reject(new Error('انتهت مهلة تحليل الصورة'));
      }, Math.max(timeoutMs, 180000));
      if (!registerPending(pendingVision, id, request, signal, 'انتهى طلب الرؤية بسبب الإيقاف')) return;
      try { nativeApi.analyzeLatestFrame(prompt, id); } catch (error) { pendingVision.delete(id); cleanupRequest(request); reject(error); }
    });
  }

  function installArabicOcrModels({ signal } = {}) {
    const closed = rejectIfDisposed();
    if (closed) return closed;
    if (typeof nativeApi.installArabicOcrModels !== 'function') return Promise.reject(new Error('تنزيل نماذج OCR العربي غير متاح'));
    let id;
    try { id = createId([pending, pendingOcr, pendingOcrInstall, pendingVision]); } catch (error) { return Promise.reject(error); }
    return new Promise((resolve, reject) => {
      const request = { resolve, reject, timer: null };
      request.timer = setTimeout(() => {
        if (pendingOcrInstall.get(id) !== request) return;
        pendingOcrInstall.delete(id); cleanupRequest(request); reject(new Error('انتهت مهلة تنزيل ملفات OCR العربي'));
      }, Math.max(timeoutMs, 300000));
      if (!registerPending(pendingOcrInstall, id, request, signal, 'انتهى تثبيت OCR بسبب الإيقاف')) return;
      try { nativeApi.installArabicOcrModels(id); } catch (error) { pendingOcrInstall.delete(id); cleanupRequest(request); reject(error); }
    });
  }

  function listOcrBackends() {
    if (disposed) return [];
    if (typeof nativeApi.listOcrBackends !== 'function') return [];
    try { const names = JSON.parse(nativeApi.listOcrBackends()); return Array.isArray(names) && names.every(name => typeof name === 'string' && name.length > 0 && name.length <= 80) ? names : []; } catch { return []; }
  }
  function selectOcrBackend(name) {
    if (disposed) return false;
    if (typeof name !== 'string' || !name || name.length > 80 || typeof nativeApi.selectOcrBackend !== 'function' || !listOcrBackends().includes(name)) return false;
    return nativeApi.selectOcrBackend(name) === true;
  }
  function setGameInputEnabled(enabled) {
    if(disposed)return false;
    gameInputEnabled=enabled===true;
    return gameInputEnabled;
  }
  function executeGameAction(action) {
    if (disposed) return false;
    if (!action || typeof action !== 'object') return false;
    if (action.type === 'wait') return Number.isInteger(action.durationMs) && action.durationMs >= 0 && action.durationMs <= 1000;
    if (action.type === 'tap') {
      if(!gameInputEnabled)return false;
      if (![action.x, action.y].every(value => Number.isFinite(value) && value >= 0 && value <= 1)) return false;
      return typeof nativeApi.tap === 'function' && nativeApi.tap(action.x, action.y) === true;
    }
    if (action.type === 'swipe') {
      if(!gameInputEnabled)return false;
      const values = [action.startX, action.startY, action.endX, action.endY];
      if (!values.every(value => Number.isFinite(value) && value >= 0 && value <= 1) || !Number.isInteger(action.durationMs) || action.durationMs < 100 || action.durationMs > 1000) return false;
      return typeof nativeApi.swipe === 'function' && nativeApi.swipe(action.startX, action.startY, action.endX, action.endY, action.durationMs) === true;
    }
    if (action.type === 'multi_swipe') {
      if(!gameInputEnabled)return false;
      const values = [
        action.moveStartX, action.moveStartY, action.moveEndX, action.moveEndY,
        action.cameraStartX, action.cameraStartY, action.cameraEndX, action.cameraEndY
      ];
      if (!values.every(value => Number.isFinite(value) && value >= 0 && value <= 1) ||
          !Number.isInteger(action.durationMs) || action.durationMs < 100 || action.durationMs > 1000) return false;
      return typeof nativeApi.multiSwipe === 'function' && nativeApi.multiSwipe(
        action.moveStartX, action.moveStartY, action.moveEndX, action.moveEndY,
        action.cameraStartX, action.cameraStartY, action.cameraEndX, action.cameraEndY,
        action.durationMs
      ) === true;
    }
    return false;
  }
  async function waitForGestureCompletion({ timeoutMs = 5000, pollMs = 50, signal } = {}) {
    if (disposed || typeof nativeApi.getGestureOutcome !== 'function') {
      return { completed: false, status: 'outcome_unavailable' };
    }
    if (!Number.isInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 15000 ||
        !Number.isInteger(pollMs) || pollMs < 10 || pollMs > 500) {
      return { completed: false, status: 'invalid_wait_options' };
    }
    const startedAt = Date.now();
    // This observer owns the already-started native gesture lifecycle.
    // Provider disposal closes model/OCR work, but must not abandon this read-only
    // poll: reconnect disarms input without cancelling the accepted Android gesture.
    while (Date.now() - startedAt <= timeoutMs) {
// Once Android has accepted a gesture, keep observing its terminal outcome even if the provider is disposed.
      let status;
      try { status = nativeApi.getGestureOutcome(); } catch { status = 'outcome_unavailable'; }
      if (status === 'completed') return { completed: true, status };
      if (status === 'cancelled' || status === 'rejected' || status === 'service_unavailable' ||
          status === 'outcome_unavailable') return { completed: false, status };
      await new Promise(resolve => setTimeout(resolve, pollMs));
    }
    return { completed: false, status: 'timeout' };
  }

  function isVisionReady() {
    if (disposed) return false;
    if (typeof nativeApi.isVisionProjectorReady !== 'function') return false;
    try { return nativeApi.isVisionProjectorReady() === true; } catch { return false; }
  }

  function getLatestFrameDataUrl() {
    if (disposed) return null;
    if (typeof nativeApi.latestFrameBase64 !== 'function') return null;
    const encoded = nativeApi.latestFrameBase64();
    return typeof encoded === 'string' && encoded ? `data:image/jpeg;base64,${encoded}` : null;
  }

  function getMonotonicTimeMs() {
    if (disposed || typeof nativeApi.monotonicTimeMs !== 'function') return null;
    try {
      const value = Number(nativeApi.monotonicTimeMs());
      return Number.isFinite(value) && value >= 0 ? value : null;
    } catch (_) {
      return null;
    }
  }

  function dispose() {
    if (disposed) return;
    gameInputEnabled=false;
    disposed = true;
    const groups = [
      [pendingOcr, 'تم إغلاق موفر تحليل الشاشة'],
      [pendingOcrInstall, 'تم إغلاق موفر تنزيل OCR العربي'],
      [pendingVision, 'تم إغلاق موفر تحليل الرؤية'],
      [pending, 'تم إغلاق موفر النموذج المحلي']
    ];
    for (const [map, message] of groups) {
      for (const [id, request] of map.entries()) {
        cleanupRequest(request);
        if (map === pending && typeof nativeApi.cancelGeneration === 'function') {
          try { nativeApi.cancelGeneration(id); } catch (_) { /* disposal continues */ }
        }
        request.reject(new Error(message));
      }
      map.clear();
    }
    for (const name of ['_resolve','_reject','_resolveOCR','_rejectOCR','_resolveArabicOcrInstall','_rejectArabicOcrInstall','_resolveVision','_rejectVision']) delete callbackTarget[name];
  }

  return { generateText, recognizeLatestFrame, analyzeLatestFrame, installArabicOcrModels,
    listOcrBackends, selectOcrBackend, setGameInputEnabled, executeGameAction, waitForGestureCompletion, getLatestFrameDataUrl, getMonotonicTimeMs, isVisionReady, dispose };
}
return { createNativeModelProvider };
});
