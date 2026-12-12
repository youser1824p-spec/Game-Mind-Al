'use strict';

(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.GameMindGenshinCalibration = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  const STORAGE_KEY = 'game-mind-genshin-calibration-v1';
  const STEPS = [
    ['attack', 'زر الهجوم'], ['skill', 'المهارة'], ['burst', 'الانفجار'],
    ['jump', 'القفز'], ['interact', 'التفاعل'], ['dash', 'الاندفاع'],
    ['movement-top-left', 'منطقة الحركة: الزاوية العلوية اليسرى'],
    ['movement-bottom-right', 'منطقة الحركة: الزاوية السفلية اليمنى'],
    ['camera-top-left', 'منطقة الكاميرا: الزاوية العلوية اليسرى'],
    ['camera-bottom-right', 'منطقة الكاميرا: الزاوية السفلية اليمنى'],
    ['minimap-top-left', 'الخريطة المصغّرة: الزاوية العلوية اليسرى'],
    ['minimap-bottom-right', 'الخريطة المصغّرة: الزاوية السفلية اليمنى']
  ];

  function pointFromClient(clientX, clientY, rect) {
    if (!rect || !Number.isFinite(rect.width) || !Number.isFinite(rect.height) ||
        rect.width <= 0 || rect.height <= 0) throw new TypeError('مساحة الصورة غير صالحة');
    const x = (clientX - rect.left) / rect.width;
    const y = (clientY - rect.top) / rect.height;
    if (x < 0 || x > 1 || y < 0 || y > 1) throw new RangeError('النقطة خارج الصورة');
    return { x, y };
  }

  function pointFromContainedImage(clientX,clientY,rect,naturalWidth,naturalHeight) {
    if(!rect||![rect.left,rect.top,rect.width,rect.height,clientX,clientY,naturalWidth,naturalHeight].every(Number.isFinite)||
      rect.width<=0||rect.height<=0||naturalWidth<=0||naturalHeight<=0)
      throw new TypeError('أبعاد الصورة المعروضة أو الأصلية غير صالحة.');
    const scale=Math.min(rect.width/naturalWidth,rect.height/naturalHeight);
    if(!Number.isFinite(scale)||scale<=0)throw new TypeError('تعذر حساب مقياس عرض الصورة.');
    const renderedWidth=naturalWidth*scale,renderedHeight=naturalHeight*scale;
    const offsetX=(rect.width-renderedWidth)/2,offsetY=(rect.height-renderedHeight)/2;
    const x=(clientX-rect.left-offsetX)/renderedWidth;
    const y=(clientY-rect.top-offsetY)/renderedHeight;
    if(x<0||x>1||y<0||y>1)
      throw new RangeError('النقرة خارج مساحة الصورة الفعلية؛ تجاهل الحواف الفارغة.');
    return {x,y};
  }

  function normalizePointWithinRect(point, rect) {
    if(!point||![point.x,point.y].every(Number.isFinite)||
      !rect||![rect.left,rect.top,rect.right,rect.bottom].every(Number.isFinite)||
      rect.left<0||rect.top<0||rect.right>1||rect.bottom>1||
      rect.right<=rect.left||rect.bottom<=rect.top)
      throw new TypeError('نقطة أو حدود الخريطة المصغّرة غير صالحة.');
    if(point.x<rect.left||point.x>rect.right||point.y<rect.top||point.y>rect.bottom)
      throw new RangeError('النقطة خارج حدود الخريطة المصغّرة.');
    return {
      x:(point.x-rect.left)/(rect.right-rect.left),
      y:(point.y-rect.top)/(rect.bottom-rect.top)
    };
  }

  function awaitWithTimeout(value, timeoutMs, message='انتهت مهلة العملية.') {
    if(!Number.isFinite(timeoutMs)||timeoutMs<=0)
      throw new TypeError('مدة المهلة يجب أن تكون رقماً موجباً.');
    let timeoutId;
    const timeout=new Promise((_,reject)=>{
      timeoutId=setTimeout(()=>reject(new Error(message)),timeoutMs);
    });
    return Promise.race([Promise.resolve(value),timeout])
      .finally(()=>clearTimeout(timeoutId));
  }

  function sameCalibrationViewport(left,right) {
    return Boolean(left&&right&&Number.isInteger(left.width)&&Number.isInteger(left.height)&&
      Number.isInteger(right.width)&&Number.isInteger(right.height)&&
      left.width>0&&left.height>0&&right.width>0&&right.height>0&&
      left.width===right.width&&left.height===right.height&&
      (left.orientationType||'')===(right.orientationType||'')&&
      (left.orientationAngle??null)===(right.orientationAngle??null));
  }

  function validateCalibrationImageBinding(frame,image) {
    if(!frame||typeof frame.dataUrl!=='string'||!frame.dataUrl.startsWith('data:image/')||
      !image||image.complete!==true||!Number.isFinite(image.naturalWidth)||image.naturalWidth<=0||
      !Number.isFinite(image.naturalHeight)||image.naturalHeight<=0||
      image.src!==frame.dataUrl||(image.currentSrc&&image.currentSrc!==frame.dataUrl))
      return {available:false,stable:false,reason:'الصورة المعروضة ليست الصورة نفسها المرتبطة بتوقيت لقطة المعايرة، أو لم يكتمل تحميلها.'};
    return {available:true,stable:true,width:image.naturalWidth,height:image.naturalHeight,
      reason:'مصدر الصورة المعروضة مطابق لبيانات لقطة المعايرة.'};
  }

  function assessSavedCalibrationContext(calibration,{mapIdentity,viewport}={}) {
    const reject=reason=>({available:false,compatible:false,reason});
    if(!calibration||calibration.version!==1||calibration.orientation!=='landscape'||
      !calibration.mapIdentity||!calibration.viewport)
      return reject('المعايرة المحفوظة قديمة أو تفتقد هوية الخريطة أو بصمة الشاشة؛ يلزم إجراء معايرة جديدة.');
    if(!mapIdentity||['mapId','region','floor'].some(key=>
      typeof mapIdentity[key]!=='string'||!mapIdentity[key].trim()))
      return reject('يلزم تحديد هوية الخريطة الحالية قبل استعادة المعايرة.');
    if(['mapId','region','floor'].some(key=>
      calibration.mapIdentity[key]!==mapIdentity[key].trim()))
      return reject('هوية الخريطة أو المنطقة أو الطابق لا تطابق المعايرة المحفوظة.');
    const saved=calibration.viewport,current=viewport;
    if(!saved||!current||!Number.isInteger(saved.width)||!Number.isInteger(saved.height)||
      !Number.isInteger(current.width)||!Number.isInteger(current.height)||
      saved.width<=0||saved.height<=0||current.width<=0||current.height<=0||
      saved.width!==current.width||saved.height!==current.height||
      (saved.orientationType||'')!==(current.orientationType||'')||
      (saved.orientationAngle??null)!==(current.orientationAngle??null))
      return reject('أبعاد الشاشة أو اتجاهها لا يطابقان المعايرة المحفوظة؛ أعد المعايرة.');
    if(!Number.isFinite(calibration.viewportAspectRatio)||
      Math.abs(calibration.viewportAspectRatio-current.width/current.height)>1e-9)
      return reject('نسبة أبعاد الشاشة لا تطابق المعايرة المحفوظة.');
    return {available:true,compatible:true,reason:'هوية الخريطة وبصمة الشاشة متطابقتان.'};
  }

  function validateCalibrationFrameDimensions(current,expected=null) {
    const valid=value=>value&&Number.isInteger(value.width)&&value.width>0&&
      Number.isInteger(value.height)&&value.height>0;
    if(!valid(current)||(expected!==null&&!valid(expected)))
      return {available:false,stable:false,reason:'أبعاد إطار المعايرة غير صالحة.'};
    const aspectRatio=current.width/current.height;
    if(expected&&(current.width!==expected.width||current.height!==expected.height))
      return {available:true,stable:false,width:current.width,height:current.height,
        aspectRatio:Number(aspectRatio.toFixed(6)),
        expectedWidth:expected.width,expectedHeight:expected.height,
        reason:'تغيّر عرض أو ارتفاع إطار المعايرة؛ رُفضت مقارنة الإحداثيات.'};
    if(expected&&Math.abs(aspectRatio-expected.width/expected.height)>1e-9)
      return {available:true,stable:false,reason:'تغيّرت نسبة أبعاد إطار المعايرة.'};
    return {available:true,stable:true,width:current.width,height:current.height,
      aspectRatio:Number(aspectRatio.toFixed(6)),reason:'أبعاد الإطار ونسبة أبعاده متطابقة.'};
  }

  function validateCalibrationRotationStability(rotations,{maxRotationDegrees=0.75}={}) {
    if(!Array.isArray(rotations)||rotations.length!==2||
      !Number.isFinite(maxRotationDegrees)||maxRotationDegrees<0||maxRotationDegrees>5)
      return {available:false,stable:false,canGuideMovement:false,reason:'تقديرات دوران اللقطات غير مكتملة أو إعداداتها غير صالحة.'};
    for(let index=0;index<rotations.length;index++){
      const item=rotations[index];
      if(!item||item.available!==true||item.ambiguous===true||
        !Number.isFinite(item.rotationDegrees)||
        !Number.isFinite(item.fromCapturedAtMs)||!Number.isFinite(item.toCapturedAtMs)||
        item.toCapturedAtMs<=item.fromCapturedAtMs||
        (index>0&&rotations[index-1].toCapturedAtMs!==item.fromCapturedAtMs))
        return {available:false,stable:false,canGuideMovement:false,pairIndex:index,
          reason:'تعذر تقدير دوران الخريطة المصغّرة بين إحدى اللقطات؛ رُفضت المعايرة بدلاً من افتراض ثبات الاتجاه.'};
      if(Math.abs(item.rotationDegrees)>maxRotationDegrees)
        return {available:true,stable:false,canGuideMovement:false,pairIndex:index,
          rotationDegrees:item.rotationDegrees,maxRotationDegrees,
          reason:'تغيّر اتجاه الخريطة المصغّرة بين اللقطات؛ أعد المعايرة بعد ثبات اتجاهها.'};
    }
    return {available:true,stable:true,canGuideMovement:false,
      rotations:rotations.map(item=>item.rotationDegrees),
      maxRotationDegrees,
      reason:'لم يُرصد دوران يتجاوز الحد بين لقطات المعايرة؛ هذا فحص اتساق نسبي ولا يثبت الاتجاه المطلق.'};
  }

  function buildCalibration(points, viewportAspectRatio, mapIdentity, healthBars, viewport = null, centerExclusionRadiusFraction = 0.12) {
    const controls = {};
    for (const name of ['attack', 'skill', 'burst', 'jump', 'interact', 'dash']) {
      if (!points[name]) throw new Error('لم يتم تحديد جميع الأزرار');
      controls[name] = points[name];
    }
    const zones = {};
    for (const name of ['movement', 'camera', 'minimap']) {
      const a = points[name + '-top-left'];
      const b = points[name + '-bottom-right'];
      if (!a || !b || b.x <= a.x || b.y <= a.y) {
        throw new Error('حدود منطقة ' + name + ' غير صالحة');
      }
      zones[name] = { left: a.x, top: a.y, right: b.x, bottom: b.y };
    }
    if (!Number.isFinite(centerExclusionRadiusFraction) || centerExclusionRadiusFraction < 0.05 || centerExclusionRadiusFraction > 0.24) {
      throw new Error('نصف قطر استبعاد مركز الخريطة يجب أن يكون بين 0.05 و0.24.');
    }
    const identity = mapIdentity || {};
    const hasIdentity = identity.mapId !== undefined || identity.region !== undefined || identity.floor !== undefined;
    if (hasIdentity && ['mapId', 'region', 'floor'].some(key =>
      typeof identity[key] !== 'string' || !identity[key].trim())) {
      throw new Error('لتحديد هوية الخريطة يجب إدخال المعرّف والمنطقة والطابق جميعاً.');
    }
    const normalizedHealthBars = Array.isArray(healthBars) ? healthBars.slice(0,2).map(bar => {
      if (!bar || !['player','enemy'].includes(bar.role) ||
          !['left','top','right','bottom'].every(key => Number.isFinite(bar[key])) ||
          bar.left < 0 || bar.top < 0 || bar.right > 1 || bar.bottom > 1 ||
          bar.right - bar.left < 0.01 || bar.bottom - bar.top < 0.003) {
        throw new Error('منطقة شريط الصحة غير صالحة؛ استخدم إحداثيات نسبية بين 0 و1.');
      }
      return {role:bar.role,left:bar.left,top:bar.top,right:bar.right,bottom:bar.bottom};
    }) : [];
    if (Array.isArray(healthBars) && healthBars.length > 2) throw new Error('يمكن معايرة شريطين فقط: اللاعب والخصم.');
    if (normalizedHealthBars.some((bar,index)=>normalizedHealthBars.slice(0,index).some(other=>other.role===bar.role))) {
      throw new Error('لا تكرر نوع شريط الصحة نفسه.');
    }
    return { version: 1, orientation: 'landscape', controls, zones,
      healthBars:normalizedHealthBars,
      centerExclusionRadiusFraction,
      ...(hasIdentity ? { mapIdentity: {
        mapId: identity.mapId.trim(), region: identity.region.trim(), floor: identity.floor.trim()
      } } : {}),
      viewportAspectRatio: Number.isFinite(viewportAspectRatio) && viewportAspectRatio > 1 ? viewportAspectRatio : null, viewport:viewport&&Number.isInteger(viewport.width)&&Number.isInteger(viewport.height)?{width:viewport.width,height:viewport.height,orientationType:viewport.orientationType||'',orientationAngle:viewport.orientationAngle??null}:null, savedAt: new Date().toISOString() };
  }

  function buildWorldTransform(anchors, mapIdentity, observationApi) {
    if (!mapIdentity || ['mapId','region','floor'].some(key =>
      typeof mapIdentity[key] !== 'string' || !mapIdentity[key].trim())) {
      throw new Error('هوية الخريطة غير مكتملة؛ أدخل المعرّف والمنطقة والطابق.');
    }
    if (!observationApi || typeof observationApi.calibrateWorldTransform !== 'function') {
      throw new Error('محرك معايرة إحداثيات العالم غير متاح.');
    }
    if (!Array.isArray(anchors) || anchors.length < 4) {
      throw new Error('أدخل أربع نقاط مرجعية موثقة على الأقل.');
    }
    return observationApi.calibrateWorldTransform({
      mapId:mapIdentity.mapId.trim(),
      region:mapIdentity.region.trim(),
      floor:mapIdentity.floor.trim(),
      anchors
    });
  }

  function createCalibrationUi({ getFrame, getFrameSnapshot, validateCalibration, onSaved = () => {}, onObservation = () => {}, onWorldTransform = () => {}, onMapIdentityConfirmed = () => {}, onMovementReference = () => {} } = {}) {
    let overlay = null;
    let calibrationSessionCleanup = null;
    let calibrationSessionGeneration = 0;
    let calibrationSessionClosed = true;
    let points = {};
    let stepIndex = 0;

    function isLandscape() { return window.innerWidth > window.innerHeight; }
    function isCalibrationSessionCurrent(generation) {
      return !calibrationSessionClosed && generation === calibrationSessionGeneration && !!overlay;
    }
    function showMessage(message) {
      const status = overlay && overlay.querySelector('[data-status]');
      if (status) status.textContent = message;
    }
    function currentStep() { return STEPS[stepIndex]; }
    function renderStep() {
      const step = currentStep();
      overlay.querySelector('[data-step]').textContent =
        'الخطوة ' + (stepIndex + 1) + ' من ' + STEPS.length + ': ' + step[1];
      overlay.querySelector('[data-progress]').textContent =
        Object.keys(points).length + ' / ' + STEPS.length + ' نقاط محددة';
    }
    function close() {
      calibrationSessionClosed = true;
      calibrationSessionGeneration++;
      if (calibrationSessionCleanup) {
        const cleanup=calibrationSessionCleanup;
        calibrationSessionCleanup=null;
        cleanup();
      }
      if (overlay) overlay.remove();
      overlay = null;
    }
    function open() {
      if (!calibrationSessionClosed && overlay) return true;
      if (!isLandscape()) {
        alert('أدر الهاتف إلى الوضع الأفقي أولاً، ثم افتح المعايرة.');
        return false;
      }
      if (typeof getFrame !== 'function') {
        alert('مصدر صورة الشاشة غير متصل.');
        return false;
      }
      const frame = getFrame();
      if (!frame) {
        alert('ابدأ مراقبة الشاشة وارجع إلى المعايرة بعد ظهور إطار.');
        return false;
      }
      calibrationSessionClosed = false;
      calibrationSessionGeneration++;
      points = {};
      stepIndex = 0;
      overlay = document.createElement('div');
      overlay.className = 'gm-calibration-overlay';
      overlay.innerHTML = '<div class="gm-calibration-panel" role="dialog" aria-modal="true">' +
        '<h2>معايرة أزرار Genshin</h2>' +
        '<p>اضغط على مراكز الأزرار وحدود المناطق الظاهرة في صورة لعبتك. لا تستخدم مواقع تقديرية.</p>' +
        '<fieldset data-map-identity><legend>هوية الخريطة (مطلوبة قبل إسقاط إحداثيات العالم)</legend>' +
        '<label>معرّف الخريطة <input data-map-id type="text" autocomplete="off" placeholder="أدخل معرّفاً موثقاً"></label>' +
        '<label>المنطقة <input data-map-region type="text" autocomplete="off" placeholder="أدخل المنطقة الظاهرة"></label>' +
        '<label>الطابق <input data-map-floor type="text" autocomplete="off" placeholder="مثلاً Ground"></label>' +
        '<p>اقتراح المنطقة من OCR يحتاج مراجعتك؛ الطابق لا يُستنتج تلقائياً.</p>' +
        '<button type="button" data-confirm-current-map>أؤكد أن هذه الهوية تطابق الخريطة الظاهرة الآن</button>' +
        '<p data-current-map-confirmation aria-live="polite">يلزم تأكيدك اليدوي لهوية الخريطة الحالية قبل استعادة أي معايرة محفوظة.</p>' +
        '<button type="button" data-suggest-map-identity>اقتراح المنطقة من نص الشاشة</button>' +
        '<button type="button" data-apply-map-identity disabled>تأكيد الاقتراح وتعبئة المنطقة</button>' +
        '<p data-map-identity-status aria-live="polite">لم يتم تحليل هوية المنطقة.</p>' +
        '<button type="button" data-suggest-map-floor>اقتراح الطابق من OCR والخرائط المستوردة</button>' +
        '<button type="button" data-apply-map-floor disabled>تأكيد الاقتراح وتعبئة الطابق</button>' +
        '<p data-map-floor-status aria-live="polite">لم يتم تحليل الطابق.</p></fieldset>' +
        '<fieldset data-minimap-vision><legend>قناع تحليل الخريطة المصغّرة</legend>' +
        '<label>نصف قطر الاستبعاد المركزي (كنسبة من طول ضلع مربع الخريطة) <input data-center-exclusion-radius type="number" min="0.05" max="0.24" step="0.005" value="" placeholder="مثلاً 0.12"></label>' +
        '<p>قِس نصف قطر المنطقة التي يغطيها مؤشر اللاعب في المركز نسبةً إلى طول ضلع مربع الخريطة المصغّرة. اترك هامشاً صغيراً حوله؛ هذا الإعداد يحدد المنطقة المستبعدة من المطابقة ولا يثبت هوية اللاعب.</p></fieldset>' +
        '<fieldset data-health-bars><legend>معايرة أشرطة الصحة (اختيارية)</legend>' +
        '<p>أدخل حدود كل شريط من صورة اللعبة بإحداثيات نسبية من 0 إلى 1. لا تستخدم تخمينات؛ حدّد مستطيلاً ضيقاً حول الجزء الملون من شريط اللاعب أو الخصم. هذا تحليل لون تقريبي وليس قراءة مؤكدة للصحة.</p>' +
        '<textarea data-health-bars-json rows="4" spellcheck="false" placeholder=\'[{"role":"player","left":0.1,"top":0.1,"right":0.4,"bottom":0.12},{"role":"enemy","left":0.3,"top":0.2,"right":0.7,"bottom":0.22}]\'></textarea>' +
        '<p>يمكن ترك الحقل فارغاً إذا لم تحدد مناطق موثوقة.</p></fieldset>' +
        '<fieldset data-world-calibration><legend>معايرة إحداثيات العالم (اختيارية)</legend>' +
        '<p>أدخل أربع نقاط أو أكثر من مواقع متطابقة على الخريطة المصغّرة والخريطة العالمية. عند التقاط الصور، لا تُقبل النقرة إلا داخل حدود الخريطة المصغّرة التي حددتها في معايرة الشاشة.</p>' +
        '<p>minimap.x و minimap.y إحداثيان نسبيان للصورة الكاملة من 0 إلى 1، وworld.x و world.y من مصدر خريطة موثوق وبنفس نظام الوحدات لكل النقاط.</p>' +
        '<textarea data-world-anchors rows="7" spellcheck="false" placeholder=\'[{"minimap":{"x":0.2,"y":0.3},"world":{"x":100,"y":200},"referenceId":"اسم/رابط المرجع"}, ...]\'></textarea>' +
        '<p>أضف referenceId يحدد مصدر إحداثيات العالم لكل نقطة. بعد ذلك راجع كل نقطة وحدد مربع التأكيد بنفسك؛ لا يُقبل مجرد وجود اسم مصدر داخل JSON.</p>' +
        '<button type="button" data-review-world-anchors>مراجعة مصادر النقاط</button>' +
        '<div data-world-anchor-review aria-live="polite"></div>' +
        '<button type="button" data-assess-snapshot-stability disabled>فحص ثبات النقاط عبر اللقطات</button>' +
        '<pre data-snapshot-stability aria-live="polite"></pre>' +
        '<button type="button" data-capture-calibration-frame disabled>التقاط لقطة معايرة فعلية</button>' +
        '<p data-capture-calibration-status aria-live="polite">بعد مراجعة المصادر، التقط ثلاث لقطات وحدد موضع كل مرجع على كل لقطة.</p>' +
        '<img data-capture-calibration-image alt="لقطة شاشة فعلية لمراجعة نقاط المعايرة" style="display:none;width:auto;max-width:100%;max-height:260px;height:auto;object-fit:contain;object-position:center;vertical-align:top">' +
        '<button type="button" data-calibrate-world disabled>تحقق وحفظ تحويل العالم</button>' +
        '<p data-world-status aria-live="polite">لم تُعاير إحداثيات العالم بعد.</p></fieldset>' +
        '<strong data-step></strong><span data-progress></span>' +
        '<div class="gm-calibration-image-wrap"><img alt="إطار شاشة اللعبة للمعايرة"></div>' +
        '<p data-status aria-live="polite">اضغط النقطة المطلوبة على الصورة.</p>' +
        '<div data-marker-preview style="position:relative;display:none"><img data-marker-image alt="معاينة إطار الخريطة" style="width:100%;display:block"><span data-marker-dot style="position:absolute;width:18px;height:18px;border:3px solid #00e6ce;border-radius:50%;transform:translate(-50%,-50%);pointer-events:none"></span><span data-chromatic-dot aria-label="مرشح ملون غير معروف النوع" style="position:absolute;width:22px;height:22px;border:3px dashed #ffb84d;border-radius:50%;transform:translate(-50%,-50%);pointer-events:none;display:none"></span><span data-candidate-dots style="position:absolute;inset:0;pointer-events:none"></span></div>' +
        '<pre data-marker-diagnostics aria-live="polite" style="white-space:pre-wrap;max-height:180px;overflow:auto;font-size:12px"></pre>' +
        '<fieldset data-catalog-overlay><legend>مقارنة مرشحات الخريطة مع فهرس العلامات</legend>' +
        '<p>اختر نوع العلامة بنفسك. النتائج تقارب مكاني غير مؤكد ولا تتعرف على الأيقونات.</p>' +
        '<label>نوع العلامة <select data-catalog-type>' +
        '<option value="waypoint">نقطة انتقال</option><option value="statue">تمثال السبعة</option>' +
        '<option value="chest">صندوق</option><option value="oculus">عين عنصرية</option>' +
        '<option value="puzzle">لغز</option><option value="world_quest">مهمة عالمية</option>' +
        '<option value="archon_quest">مهمة أرشون</option><option value="hidden_area">منطقة مخفية</option>' +
        '</select></label>' +
        '<button type="button" data-compare-catalog disabled>قارن مع فهرس المنطقة والطابق الحاليين</button>' +
        '<pre data-catalog-results aria-live="polite" style="white-space:pre-wrap;max-height:180px;overflow:auto;font-size:12px"></pre></fieldset>' +
        '<button type="button" data-analyze-marker>تحليل مؤشر الخريطة عبر 3 إطارات</button><button type="button" data-confirm-marker disabled>وضع علامة مرشح اللاعب (تأكيد يدوي)</button>' +
        '<fieldset data-marker-reference><legend>عينة مرجعية شكلية (داخل جلسة المعايرة فقط)</legend>' +
        '<p>احفظ عينة من جلسة مستقلة ثم حلّل إطارات جديدة وقارنها. العينة لا تثبت هوية اللاعب ولا تُحفظ بعد إغلاق النافذة.</p>' +
        '<button type="button" data-save-marker-reference disabled>حفظ العينة المرجعية الحالية</button>' +
        '<button type="button" data-compare-marker-reference disabled>مقارنة التحليل الحالي بالعينة</button>' +
        '<pre data-marker-reference-status aria-live="polite">لا توجد عينة مرجعية محفوظة في هذه الجلسة.</pre>' +
        '<button type="button" data-run-native-minimap-match>تحليل إطار حديث بالمحرك الأصلي</button>' +
        '<pre data-native-minimap-match-status aria-live="polite">لم يُشغّل التحليل الأصلي بعد.</pre></fieldset>' +
        '<fieldset><legend>مرجع حركة يدوي (للتشخيص فقط)</legend>' +
        '<p>أدخل إحداثيات نقطتين موثقتين من خريطة العالم، ثم سجّل بداية الحركة ونهايتها. لا تُنفذ الواجهة أي حركة.</p>' +
        '<label>إحداثي X للبداية <input data-movement-start-x type="number" step="any"></label>' +
        '<label>إحداثي Y للبداية <input data-movement-start-y type="number" step="any"></label>' +
        '<label>نوع الحركة التي ستنفذها بنفسك <select data-movement-intent>' +
        '<option value="forward">إلى الأمام بالنسبة لاتجاه الشخصية</option>' +
        '<option value="backward">إلى الخلف بالنسبة لاتجاه الشخصية</option>' +
        '<option value="left">إلى اليسار</option><option value="right">إلى اليمين</option>' +
        '<option value="unknown" selected>غير معروف / غير متأكد</option></select></label>' +
        '<button type="button" data-movement-start>تسجيل وقت البداية</button>' +
        '<label>إحداثي X للنهاية <input data-movement-end-x type="number" step="any"></label>' +
        '<label>إحداثي Y للنهاية <input data-movement-end-y type="number" step="any"></label>' +
        '<button type="button" data-movement-end disabled>تسجيل النهاية وإرسال المرجع</button>' +
        '<pre data-movement-reference-status aria-live="polite"></pre></fieldset>' +
        '<div class="gm-calibration-actions"><button type="button" data-back>السابق</button>' +
        '<button type="button" data-next>التالي</button><button type="button" data-save>حفظ المعايرة</button>' +
        '<button type="button" data-close>إغلاق</button></div></div>';
      document.body.appendChild(overlay);
      try {
        const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
        if(saved){
          const savedStatus=overlay.querySelector('[data-status]');
          if(savedStatus)savedStatus.textContent=Number.isFinite(saved.centerExclusionRadiusFraction)?'توجد معايرة سابقة، لكن لم تُستعد هويتها أو نقاطها. أدخل هوية الخريطة الظاهرة حالياً وأكّدها يدوياً قبل أي استخدام.':'المعايرة السابقة تفتقد إعداد استبعاد مركز الخريطة؛ اضبط القيمة الجديدة ثم احفظ المعايرة مجدداً.';
          const centerRadiusInput=overlay.querySelector('[data-center-exclusion-radius]');
          if(centerRadiusInput&&Number.isFinite(saved.centerExclusionRadiusFraction)&&
            saved.centerExclusionRadiusFraction>=0.05&&saved.centerExclusionRadiusFraction<=0.24)
            centerRadiusInput.value=String(saved.centerExclusionRadiusFraction);
        }
      } catch (_) {}
      const img = overlay.querySelector('img');
      img.src = frame;
      img.addEventListener('click', event => {
        if (!isLandscape()) { showMessage('أعد الهاتف إلى الوضع الأفقي لإكمال المعايرة.'); return; }
        try {
          const point = pointFromClient(event.clientX, event.clientY, img.getBoundingClientRect());
          points[currentStep()[0]] = point;
          showMessage('تم تسجيل النقطة. انتقل إلى الخطوة التالية.');
          renderStep();
        } catch (error) { showMessage(error.message); }
      });
      overlay.querySelector('[data-back]').onclick = () => {
        stepIndex = Math.max(0, stepIndex - 1); renderStep();
      };
      overlay.querySelector('[data-next]').onclick = () => {
        stepIndex = Math.min(STEPS.length - 1, stepIndex + 1); renderStep();
      };
      overlay.querySelector('[data-close]').onclick = close;

      let movementReferenceStart=null;
      const movementReferenceStatus=overlay.querySelector('[data-movement-reference-status]');
      const movementStartButton=overlay.querySelector('[data-movement-start]');
      const movementEndButton=overlay.querySelector('[data-movement-end]');
      const readFiniteMovementPoint=(xSelector,ySelector)=>{
        const x=Number(overlay.querySelector(xSelector).value);
        const y=Number(overlay.querySelector(ySelector).value);
        if(!Number.isFinite(x)||!Number.isFinite(y))throw new Error('أدخل إحداثيي X وY صالحين من مرجع الخريطة.');
        return {x,y};
      };
      movementStartButton.onclick=()=>{
        try{
          const identity=readTrackingIdentity();
          if(!identity.mapId||!identity.region||!identity.floor)
            throw new Error('أكمل هوية الخريطة والمنطقة والطابق أولاً.');
          const point=readFiniteMovementPoint('[data-movement-start-x]','[data-movement-start-y]');
          const bridge=window.GameMindAndroid;
          if(!bridge||typeof bridge.latestFrameCapturedAtMs!=='function')
            throw new Error('توقيت إطارات Android غير متاح؛ لا يمكن تسجيل مرجع متزامن.');
          if(typeof bridge.captureContextGeneration!=='function')
            throw new Error('جيل جلسة الالتقاط غير متاح؛ لا يمكن ربط مرجع الحركة بإطارات موثوقة.');
          const startedAtMs=Number(bridge.latestFrameCapturedAtMs());
          const captureGeneration=Number(bridge.captureContextGeneration());
          if(!Number.isFinite(startedAtMs)||startedAtMs<=0||
            !Number.isSafeInteger(captureGeneration)||captureGeneration<0)
            throw new Error('توقيت إطار البداية أو جيل الالتقاط غير صالح.');
          movementReferenceStart={point,startedAtMs,captureGeneration,identity,sessionGeneration:calibrationSessionGeneration};
          movementEndButton.disabled=false;
          movementReferenceStatus.textContent='سُجلت نقطة البداية ووقتها. نفّذ الحركة بنفسك داخل اللعبة، ثم أدخل إحداثيات النهاية.';
        }catch(error){movementReferenceStatus.textContent=error.message;}
      };
      movementEndButton.onclick=()=>{
        try{
          if(!movementReferenceStart||movementReferenceStart.sessionGeneration!==calibrationSessionGeneration)
            throw new Error('سجّل نقطة البداية من جديد في جلسة المعايرة الحالية.');
          const identity=readTrackingIdentity();
          if(!sameTrackingIdentity(identity,movementReferenceStart.identity))
            throw new Error('تغيرت هوية الخريطة؛ أعد تسجيل البداية.');
          const endWorldPosition=readFiniteMovementPoint('[data-movement-end-x]','[data-movement-end-y]');
          const bridge=window.GameMindAndroid;
          if(!bridge||typeof bridge.latestFrameCapturedAtMs!=='function')
            throw new Error('توقيت إطارات Android غير متاح؛ أُبطل مرجع الحركة.');
          if(typeof bridge.captureContextGeneration!=='function')
            throw new Error('جيل جلسة الالتقاط غير متاح؛ أُبطل مرجع الحركة.');
          const endedAtMs=Number(bridge.latestFrameCapturedAtMs());
          const endedCaptureGeneration=Number(bridge.captureContextGeneration());
          if(!Number.isFinite(endedAtMs)||endedAtMs<=movementReferenceStart.startedAtMs||
            !Number.isSafeInteger(endedCaptureGeneration)||endedCaptureGeneration!==movementReferenceStart.captureGeneration)
            throw new Error('تغيّرت جلسة الالتقاط أو لم يصل إطار أحدث؛ أُبطل مرجع الحركة وأعد تسجيل البداية.');
          const movementIntent=overlay.querySelector('[data-movement-intent]')?.value;
          if(!['forward','backward','left','right','unknown'].includes(movementIntent))
            throw new Error('حدد نوع الحركة أو اختر غير معروف.');
          const reference={
            kind:'user_guided_manual_movement',confirmedByUser:true,movementIntent,
            startedAtMs:movementReferenceStart.startedAtMs,endedAtMs,
            captureGeneration:movementReferenceStart.captureGeneration,
            startWorldPosition:movementReferenceStart.point,endWorldPosition,
            mapId:identity.mapId,region:identity.region,floor:identity.floor,
            coordinateSource:'user_entered_from_world_map',
            verified:false,canGuideMovement:false
          };
          onMovementReference(reference);
          movementReferenceStart=null;
          movementEndButton.disabled=true;
          movementReferenceStatus.textContent='أُرسل المرجع اليدوي للتشخيص فقط. الإحداثيات أدخلتها أنت ولم تُتحقق آلياً؛ لا تثبت اتجاه مواجهة الشخصية ولا تسمح بالحركة.';
        }catch(error){movementReferenceStatus.textContent=error.message;}
      };
      const analyzeButton = overlay.querySelector('[data-analyze-marker]');
      const confirmButton = overlay.querySelector('[data-confirm-marker]');
      let trackedMarker = null;
      let latestTrackingResult = null;
      let markerReferenceFrames = null;
      let markerReferenceIdentity = null;
      let markerReferenceMinimapRect = null;
      let markerReferenceCaptureGeneration = null;
      let minimapRect = null;
      let trackingIdentitySnapshot = null;
      let mapIdentityGeneration = 0;
      let pendingRegionSuggestion = null;
      let pendingRegionSuggestionContext = null;
      let pendingFloorSuggestion = null;
      let pendingFloorSuggestionContext = null;
      let markerAnalysisInFlight = false;
      let catalogComparisonInFlight = false;
      const readTrackingIdentity = () => ({
        mapId:overlay.querySelector('[data-map-id]').value.trim(),
        region:overlay.querySelector('[data-map-region]').value.trim(),
        floor:overlay.querySelector('[data-map-floor]').value.trim()
      });
      const sameTrackingIdentity = (left,right) => Boolean(left && right &&
        left.mapId===right.mapId && left.region===right.region && left.floor===right.floor);
      const invalidateTrackingForMapIdentityChange = () => {
        mapIdentityGeneration++;
        pendingRegionSuggestion=null;
        pendingFloorSuggestion=null;
        pendingRegionSuggestionContext=null;
        pendingFloorSuggestionContext=null;
        applyIdentityButton.disabled=true;
        applyFloorButton.disabled=true;
        catalogResults.textContent='أُبطلت المقارنة السابقة بسبب تغيير هوية الخريطة.';
        trackedMarker=null;
        latestTrackingResult=null;
        markerReferenceFrames=null;
        markerReferenceIdentity=null;
        markerReferenceMinimapRect=null;
        markerReferenceCaptureGeneration=null;
        trackingIdentitySnapshot=null;
        movementReferenceStart=null;
        movementEndButton.disabled=true;
        confirmButton.disabled=true;
        compareCatalogButton.disabled=true;
        const diagnostics=overlay.querySelector('[data-marker-diagnostics]');
        if(diagnostics)diagnostics.textContent='تغيّرت هوية الخريطة؛ أُبطلت نتائج تحليل المؤشر السابقة.';
        const catalogOutput=overlay.querySelector('[data-catalog-results]');
        if(catalogOutput)catalogOutput.textContent='أُبطلت المقارنة السابقة بسبب تغيير هوية الخريطة.';
      };
      const invalidateWorldTransform = () => {
        invalidateTrackingForMapIdentityChange();
        onMapIdentityConfirmed(null);
        const confirmationStatus=overlay.querySelector('[data-current-map-confirmation]');
        if(confirmationStatus)confirmationStatus.textContent='أُلغِي تأكيد هوية الخريطة؛ أكّدها مجدداً بعد مراجعة الشاشة.';
        onWorldTransform(null,null);
        const worldStatus = overlay.querySelector('[data-world-status]');
        if (worldStatus) worldStatus.textContent = 'تغيّرت هوية الخريطة؛ أُبطلت معايرة العالم السابقة. أعد معايرتها لهذه الهوية.';
      };
      const confirmCurrentMapButton=overlay.querySelector('[data-confirm-current-map]');
      confirmCurrentMapButton.onclick=()=>{
        const identity=readTrackingIdentity();
        if(!identity.mapId||!identity.region||!identity.floor){
          overlay.querySelector('[data-current-map-confirmation]').textContent='أدخل معرّف الخريطة والمنطقة والطابق أولاً.';
          onMapIdentityConfirmed(null);return;
        }
        invalidateTrackingForMapIdentityChange();
        onMapIdentityConfirmed(identity);
        overlay.querySelector('[data-current-map-confirmation]').textContent='تم تسجيل تأكيدك اليدوي لهذه الهوية في الجلسة الحالية فقط.';
      };
      ['[data-map-id]','[data-map-region]','[data-map-floor]'].forEach(selector => {
        const field = overlay.querySelector(selector);
        field.addEventListener('input',invalidateWorldTransform);
        field.addEventListener('change',invalidateWorldTransform);
      });
      const compareCatalogButton = overlay.querySelector('[data-compare-catalog]');
      const catalogResults = overlay.querySelector('[data-catalog-results]');
      const catalogType = overlay.querySelector('[data-catalog-type]');
      compareCatalogButton.onclick = async () => {
        if(catalogComparisonInFlight)return;
        catalogComparisonInFlight=true;
        const comparisonGenerationAtStart=mapIdentityGeneration;
        const sessionGenerationAtStart=calibrationSessionGeneration;
        const trackingResultAtStart=latestTrackingResult;
        compareCatalogButton.disabled = true;
        catalogResults.textContent = 'جارٍ مقارنة المرشحات بالفهرس…';
        try {
          const stableTracks = latestTrackingResult?.multiCandidateTracking?.available
            ? latestTrackingResult.multiCandidateTracking.tracks.filter(track =>
                track.status === 'persistent' &&
                track.framesObserved === latestTrackingResult.multiCandidateTracking.framesObserved &&
                track.lastFrameIndex === latestTrackingResult.frameCount-1)
            : [];
          if (!stableTracks.length)
            throw new Error('لا توجد مسارات مرشحات مستمرة عبر جميع الإطارات الثلاثة؛ لن تُقارن المسارات المتقطعة أو العابرة.');
          if (typeof window.findGenshinMarkersByConfirmedType !== 'function' ||
              typeof window.compareLatestMinimapCatalogMarkers !== 'function')
            throw new Error('ربط فهرس العلامات غير متاح.');
          const calibration = typeof window.getActiveGenshinCalibration === 'function'
            ? window.getActiveGenshinCalibration() : null;
          if (!calibration || !calibration.mapIdentity)
            throw new Error('أكمل هوية الخريطة ومعايرتها أولاً.');
          const identity = calibration.mapIdentity;
          const catalog = await window.findGenshinMarkersByConfirmedType({
            confirmedType:catalogType.value,region:identity.region,
            mapId:Number(identity.mapId),floor:identity.floor,limit:100
          });
          if(calibrationSessionClosed||sessionGenerationAtStart!==calibrationSessionGeneration)
            throw new Error('أُغلقت نافذة المعايرة أثناء المقارنة؛ أُهملت النتيجة المتأخرة.');
          if(comparisonGenerationAtStart!==mapIdentityGeneration||trackingResultAtStart!==latestTrackingResult)
            throw new Error('تغيّرت هوية الخريطة أو نتيجة التحليل أثناء تحميل الفهرس؛ أُبطلت المقارنة.');
          if (!catalog || !catalog.available) throw new Error(catalog?.reason || 'تعذر قراءة فهرس العلامات.');
          if (!catalog.candidates || !catalog.candidates.length)
            throw new Error(catalog.reason || 'لا توجد علامات مطابقة في الفهرس.');
          if(!Array.isArray(catalog.allMarkers))
            throw new Error('لم يصل فهرس الخرائط الكامل؛ أُوقفت المقارنة لمنع استخدام معايرة قديمة.');
          const comparison = window.compareLatestMinimapCatalogMarkers({
            temporalTracks:stableTracks,
            markers:catalog.allMarkers,
            confirmedType:catalogType.value,maxDistance:2
          });
          const rows = (comparison.matches || []).map(match => {
            const trackId = stableTracks[match.candidateIndex]?.candidateTrackId;
            const label = 'المسار البصري #' + (Number.isInteger(trackId) ? trackId : match.candidateIndex+1);
            if (match.status === 'temporal_spatial_match_unverified')
              return 'المسار البصري #' + match.candidateTrackId + ' ↔ ' + match.markerId +
                ' · تطابق مكاني متكرر ' + match.framesMatched + ' إطارات · أقصى فرق ' +
                Number(match.maxDistanceObserved).toFixed(2) + ' · غير مؤكد';
            if (match.status === 'spatial_match_unverified')
              return label + ' ↔ ' + match.markerId +
                ' · فرق هندسي ' + Number(match.distance).toFixed(2) + ' · غير مؤكد';
            if (match.status === 'ambiguous')
              return label + ' · ملتبس بين ' +
                (match.nearestMarkerId || '؟') + ' و' + (match.alternativeMarkerId || '؟');
            return label + ' · لا توجد مطابقة مكانية';
          });
          catalogResults.textContent = rows.join('\\n') +
            '\\n\\n' + (comparison.reason || catalog.reason) +
            '\\nالتحقق الزمني: ' + (comparison.temporalConsistencyVerified ? 'تكرر التقارب عبر الإطارات الثلاثة' : 'لم يثبت') +
            '\\nلا يثبت هذا التطابق نوع الأيقونة أو هوية الموقع، ولا يسمح بتوجيه الحركة.';
        } catch (error) {
          if(!calibrationSessionClosed&&sessionGenerationAtStart===calibrationSessionGeneration)
            catalogResults.textContent = error && error.message ? error.message : 'تعذرت مقارنة الفهرس.';
        } finally {
          catalogComparisonInFlight=false;
          const currentTracks=latestTrackingResult?.multiCandidateTracking?.available
            ?latestTrackingResult.multiCandidateTracking.tracks.filter(track=>track.status==='persistent'&&
              track.framesObserved===latestTrackingResult.multiCandidateTracking.framesObserved&&
              track.lastFrameIndex===latestTrackingResult.frameCount-1):[];
          if(!calibrationSessionClosed&&sessionGenerationAtStart===calibrationSessionGeneration)
            compareCatalogButton.disabled=currentTracks.length===0;
        }
      };
      overlay.querySelector('[data-save-marker-reference]').onclick=()=>{
        const status=overlay.querySelector('[data-marker-reference-status]');
        try{
          if(!latestTrackingResult||!trackingIdentitySnapshot||
            !sameTrackingIdentity(trackingIdentitySnapshot,readTrackingIdentity()))
            throw new Error('لا يوجد تحليل حديث مطابق لهوية الخريطة الحالية.');
          if(latestTrackingResult.captureGenerationAvailable!==true||
            !Number.isSafeInteger(latestTrackingResult.captureGeneration)||
            latestTrackingResult.captureGeneration<0)
            throw new Error('جيل جلسة التقاط الشاشة غير متاح؛ لا يمكن حفظ مرجع بصري مرتبط بجلسة موثوقة.');
          const samples=latestTrackingResult.markerReferenceFrames;
          if(!Array.isArray(samples)||samples.length<3||samples.some(item=>
            !Number.isFinite(item.frameCapturedAtMs)||item.shapeDescriptor?.version!==1||
            item.colorDescriptor?.version!==1||!item.colorDescriptor.chromaticity))
            throw new Error('العينة الحالية غير مكتملة؛ يلزم وصفا الشكل واللون في كل إطار.');
          markerReferenceFrames=Object.freeze(samples.map(item=>Object.freeze({
            frameCapturedAtMs:item.frameCapturedAtMs,
            shapeDescriptor:Object.freeze({...item.shapeDescriptor}),
            colorDescriptor:Object.freeze({...item.colorDescriptor,
              chromaticity:Object.freeze({...item.colorDescriptor.chromaticity})})})));
          markerReferenceIdentity=Object.freeze({...trackingIdentitySnapshot});
          markerReferenceMinimapRect=minimapRect?Object.freeze({...minimapRect}):null;
          markerReferenceCaptureGeneration=latestTrackingResult.captureGeneration;
          overlay.querySelector('[data-compare-marker-reference]').disabled=true;
          status.textContent='حُفظت عينة شكلية ولونية من '+markerReferenceFrames.length+' إطارات في الذاكرة المؤقتة لهذه الجلسة فقط. أجرِ تحليلاً جديداً للمقارنة؛ هذا لا يثبت هوية اللاعب.';
        }catch(error){status.textContent=error.message;}
      };
      overlay.querySelector('[data-compare-marker-reference]').onclick=()=>{
        const status=overlay.querySelector('[data-marker-reference-status]');
        try{
          if(!markerReferenceFrames||!markerReferenceMinimapRect||
            !sameTrackingIdentity(markerReferenceIdentity,readTrackingIdentity()))
            throw new Error('لا توجد عينة مرجعية صالحة لهوية الخريطة الحالية.');
          if(!minimapRect||['left','top','right','bottom'].some(key=>
            !Number.isFinite(minimapRect[key])||minimapRect[key]!==markerReferenceMinimapRect[key]))
            throw new Error('تغيّر إطار قص الخريطة المصغّرة منذ حفظ العينة؛ أعد حفظ المرجع قبل المقارنة.');
          if(!latestTrackingResult||!trackingIdentitySnapshot||
            !sameTrackingIdentity(trackingIdentitySnapshot,markerReferenceIdentity))
            throw new Error('أجرِ تحليلاً جديداً ضمن هوية الخريطة نفسها قبل المقارنة.');
          if(!Number.isSafeInteger(markerReferenceCaptureGeneration)||
            latestTrackingResult.captureGenerationAvailable!==true||
            latestTrackingResult.captureGeneration!==markerReferenceCaptureGeneration)
            throw new Error('تغيّرت جلسة التقاط الشاشة منذ حفظ العينة المرجعية؛ أعد حفظ المرجع ضمن الجلسة الحالية.');
          if(latestTrackingResult.candidateScansComplete!==true)
            throw new Error('اكتُشف اقتطاع أو نقص في مسح المرشحين؛ رُفضت المقارنة المرجعية لهذه الجلسة.');
          const current=latestTrackingResult.markerReferenceFrames;
          if(!Array.isArray(current)||current.some(item=>markerReferenceFrames.some(reference=>
            reference.frameCapturedAtMs===item.frameCapturedAtMs)))
            throw new Error('يجب أن تأتي العينة الحالية من إطارات جديدة غير إطارات المرجع.');
          if(current.some(item=>item.shapeDescriptor?.version!==1||
            item.colorDescriptor?.version!==1||!item.colorDescriptor.chromaticity))
            throw new Error('أوصاف الشكل واللون غير مكتملة في التحليل الحالي؛ رُفضت المقارنة.');
          const candidateSequences=latestTrackingResult.markerReferenceCandidateSequences;
          if(!Array.isArray(candidateSequences)||candidateSequences.length===0)
            throw new Error('تعذر تتبع جميع المرشحين عبر الإطارات دون فقد أو التباس؛ رُفضت المقارنة.');
          const comparison=window.GameMindGenshinMinimapObservation.assessCombinedMarkerReferenceMatch({
            candidateSequences,referenceFrames:markerReferenceFrames,minFrames:3});
          status.textContent=comparison.reason+'\\nعدد المرشحين المطابقين: '+comparison.matchCount+
            '.\\nتنبيه: التشابه الهندسي واللوني لا يثبت هوية اللاعب ولا يفعّل الحركة.';
        }catch(error){status.textContent=error.message;}
      };
      overlay.querySelector('[data-run-native-minimap-match]').onclick = async () => {
        const button=overlay.querySelector('[data-run-native-minimap-match]');
        const status=overlay.querySelector('[data-native-minimap-match-status]');
        if(button.disabled)return;
        if(typeof window.requestGenshinMinimapCandidate!=='function'){
          status.textContent='جسر تحليل الخريطة الأصلي غير متاح.';
          return;
        }
        const identityAtStart=readTrackingIdentity();
        if(!identityAtStart.mapId||!identityAtStart.region||!identityAtStart.floor){
          status.textContent='أكّد هوية الخريطة والمنطقة والطابق أولاً.';
          return;
        }
        button.disabled=true;
        status.textContent='جارٍ جمع وتحليل ثلاثة إطارات حديثة محلياً...';
        try{
          let result=null;
          for(let attempt=0;attempt<8;attempt++){
            result=await window.requestGenshinMinimapCandidate();
            if(calibrationSessionClosed)return;
            if(result?.available===true)break;
            if(result?.reason!=='collecting_three_frame_position_consensus')break;
            await new Promise(resolve=>setTimeout(resolve,120));
          }
          const identityNow=readTrackingIdentity();
          if(!sameTrackingIdentity(identityAtStart,identityNow)){
            status.textContent='تغيّرت هوية الخريطة أثناء التحليل؛ أُهملت النتيجة.';
            return;
          }
          if(!result||result.available!==true||!result.candidate){
            status.textContent='لا توجد نتيجة مرشحة: '+(result?.reason||'التحليل غير متاح');
            return;
          }
          const bridge=window.GameMindAndroid;
          const completedAt=Number(bridge?.monotonicTimeMs?.());
          const activeGeneration=Number(bridge?.captureContextGeneration?.());
          if(!Number.isFinite(completedAt)||completedAt<result.frameCapturedAtMs||
            completedAt-result.frameCapturedAtMs>1500||
            activeGeneration!==result.captureGeneration){
            status.textContent='أصبح الإطار قديماً أو تغيّرت جلسة الالتقاط أثناء التحليل؛ أُهملت النتيجة.';
            return;
          }
          const candidate=result.candidate;
          status.textContent='مرشح موقع من المحرك الأصلي (غير مؤكد)\n'+
            'الخريطة: '+candidate.mapId+' · المنطقة: '+candidate.region+' · الطابق: '+candidate.floor+'\n'+
            'الإحداثيات: X='+Number(candidate.x).toFixed(2)+' · Y='+Number(candidate.y).toFixed(2)+'\n'+
            'الدوران المقدر: '+Number(candidate.rotationDegrees).toFixed(1)+'° · الثقة: '+Number(candidate.confidence).toFixed(3)+'\n'+
            'المطابقات: '+candidate.matches+' · المتوافق منها مع RANSAC: '+candidate.inliers+'\n'+
            'الاتساق: ثلاثة إطارات متتابعة متقاربة؛ هذا لا يثبت هوية اللاعب.\n'+
            'الإطار: '+result.frameCapturedAtMs+' · جيل الالتقاط: '+result.captureGeneration+'\n'+
            'التحقق: غير مؤكد · توجيه الحركة: معطّل. يلزم التحقق المستقل من هوية اللاعب.';
        }catch(error){
          status.textContent=error?.message||'تعذر تشغيل المحرك الأصلي.';
        }finally{
          if(!calibrationSessionClosed)button.disabled=false;
        }
      };
      analyzeButton.onclick = async () => {
        if(markerAnalysisInFlight)return;
        trackedMarker = null;
        latestTrackingResult = null;
        trackingIdentitySnapshot = null;
        confirmButton.disabled = true;
        const diagnosticsAtAnalysisStart=overlay.querySelector('[data-marker-diagnostics]');
        if(diagnosticsAtAnalysisStart)diagnosticsAtAnalysisStart.textContent='بدأ تحليل جديد؛ أُبطلت نتائج التحليل السابق وتنتظر هذه اللوحة نتائج الإطارات الحالية.';
        const identityAtAnalysisStart = readTrackingIdentity();
        const identityGenerationAtAnalysisStart = mapIdentityGeneration;
        const sessionGenerationAtAnalysisStart = calibrationSessionGeneration;
        const first = points['minimap-top-left'];
        const last = points['minimap-bottom-right'];
        const api = window.GameMindGenshinMinimapObservation;
        const capture = window.GameMindGenshinMinimapCapture;
        if (!first || !last) { showMessage('حدد زاويتي الخريطة المصغّرة أولاً.'); return; }
        if (typeof getFrameSnapshot !== 'function' || !api || !capture) { showMessage('مصدر الإطارات أو محلل الخريطة غير متاح.'); return; }
        markerAnalysisInFlight=true;
        analyzeButton.disabled=true;
        try {
          const rect = {left:first.x,top:first.y,right:last.x,bottom:last.y};
          minimapRect = rect;
          const result = await capture.analyzeRecentFrames({
            getFrameSnapshot,
            decodeImageData:capture.decodeDataUrlToImageData,
            rect,
            observationApi:api,
            minFrames:3
          });
          if(calibrationSessionClosed||sessionGenerationAtAnalysisStart!==calibrationSessionGeneration)
            throw new Error('أُغلقت نافذة المعايرة أثناء التحليل؛ أُهملت النتيجة المتأخرة.');
          if (identityGenerationAtAnalysisStart!==mapIdentityGeneration ||
              !sameTrackingIdentity(identityAtAnalysisStart,readTrackingIdentity()))
            throw new Error('تغيّرت هوية الخريطة أو المنطقة أو الطابق أثناء التحليل؛ أُبطل هذا التحليل وأعده بعد تثبيت الهوية.');
          const diagnosticsBox = overlay.querySelector('[data-marker-diagnostics]');
          const brightText = (result.diagnostics || []).map(item => {
            const counts = item.detector && item.detector.rejected ? item.detector.rejected : {};
            return 'الإطار ' + item.frame + ' · الساطع: ' + item.candidateCount + ' مرشح · ' +
              (item.scanComplete === true ? 'المسح مكتمل' : item.ambiguous ? 'المسح ملتبس/غير مكتمل' : 'المسح غير مكتمل أو غير متاح') + '\n' +
              'مرفوض: صغير ' + (counts.tooSmall || 0) + '، كبير ' + (counts.tooLarge || 0) +
              '، شكل ' + (counts.shape || 0) + '، كثافة ' + (counts.density || 0) + '\n' +
              'السبب: ' + item.reason;
          });
          const chromaticText = (result.chromaticDiagnostics || []).map(item =>
            'الإطار ' + item.frame + ' · الملون: ' + item.candidateCount + ' مرشح · ' +
            (item.scanComplete === true ? 'المسح مكتمل' : item.ambiguous ? 'المسح ملتبس/غير مكتمل' : 'المسح غير مكتمل أو غير متاح') +
            '\nالسبب: ' + item.reason
          );
          const rawCandidates = Array.isArray(result.chromaticFrameCandidates)
            ? result.chromaticFrameCandidates : [];
          const candidateSummary = rawCandidates.length
            ? 'مرشحات الإطار الأخير (' + rawCandidates.length + '): ' +
              rawCandidates.map(item => '#' + item.index + ' عند (' +
                Number(item.center.x).toFixed(3) + ', ' +
                Number(item.center.y).toFixed(3) + ')').join(' · ')
            : result.chromaticCandidateScansComplete === true
              ? 'لا توجد مرشحات ملونة في آخر إطار محلل.'
              : 'قائمة المرشحات الملونة مخفية لأن مسح الإطار الأخير غير مكتمل أو ملتبس.';
          const brightCandidates = Array.isArray(result.brightFrameCandidates)
            ? result.brightFrameCandidates : [];
          const brightAxisSummary = brightCandidates.length
            ? 'محاور شكل المرشحات الساطعة (غير اتجاه مواجهة): ' +
              brightCandidates.map(item => '#' + item.index + ' محور ' +
                Number(item.orientationAxisDegrees).toFixed(1) + '° · تميّز المحور ' +
                Number(item.orientationAxisConfidence).toFixed(2) + ' · انحراف ' +
                Number(item.orientationAxisSkewness).toFixed(2) + ' · قطبية ' +
                (item.orientationPolarityHint === 'positive_axis' ? 'موجبة المحور' :
                 item.orientationPolarityHint === 'negative_axis' ? 'سالبة المحور' : 'غير محسومة') +
                ' (' + Number(item.orientationPolarityConfidence).toFixed(2) + ')').join(' | ')
            : result.candidateScansComplete === true
              ? 'لا تتوفر محاور شكلية لمرشحات ساطعة في الإطار الأخير.'
              : 'محاور المرشحات الساطعة مخفية لأن المسح غير مكتمل أو ملتبس.';
          const brightAxisCaveat = 'قطبية الشكل مجرد قرينة هندسية؛ لا تحدد مقدمة اللاعب أو اتجاه مواجهته.';
          const brightSequence = result.brightOrientationSequence;
          const brightSequenceSummary = brightSequence?.available
            ? 'ثبات شكل المؤشر عبر ' + brightSequence.framesObserved + ' إطارات: ' +
              (brightSequence.stable ? 'متسق' : 'غير مستقر') + ' · محور ' +
              Number(brightSequence.axisMeanDegrees).toFixed(1) + '° · أقصى انحراف ' +
              Number(brightSequence.axisDeviationDegrees).toFixed(1) + '° · اتفاق القطبية ' +
              Number(brightSequence.polarityAgreement).toFixed(2)
            : 'ثبات شكل المؤشر عبر الإطارات غير متاح: ' +
              (brightSequence?.reason || 'لا توجد بيانات كافية.');

          const relativeMotion = result.markerBackgroundMotion;
          const relativeMotionSummary = relativeMotion?.available
            ? 'إزاحة المرشح نسبةً إلى الخلفية' +
              (relativeMotion.rotationCompensated ? ' (مع تعويض دوران الخلفية)' : ' (دون تعويض الدوران)') +
              ': ' + (relativeMotion.stable ? 'متسقة' : 'متغيرة') + ' · X ' +
              Number(relativeMotion.relativeDisplacementPixels.x).toFixed(1) + ' px · Y ' +
              Number(relativeMotion.relativeDisplacementPixels.y).toFixed(1) + ' px · مقدار ' +
              Number(relativeMotion.meanRelativeMagnitudePixels).toFixed(1) + ' px'
            : 'إزاحة المرشح نسبةً إلى الخلفية غير متاحة: ' +
              (relativeMotion?.reason || 'لا توجد بيانات كافية.');
          const shapeMotionRelation = result.markerShapeMotionRelation;
          const shapeMotionRelationLabels = {aligned:'متوافق زاويّاً',opposed:'متعاكس زاويّاً',transverse:'متعامد تقريباً',oblique:'مائل'};
          const shapeMotionRelationSummary = shapeMotionRelation?.available
            ? 'مقارنة محور الشكل بالحركة: ' + (shapeMotionRelationLabels[shapeMotionRelation.relation] || 'غير محسومة') +
              ' · فرق الزاوية ' + Number(shapeMotionRelation.angleDifferenceDegrees).toFixed(1) + '°'
            : 'مقارنة محور الشكل بالحركة غير متاحة: ' + (shapeMotionRelation?.reason || 'لا توجد بيانات كافية.');
          const shapeMotionRelationCaveat = 'التوافق الزاوي لا يثبت اتجاه مواجهة الشخصية ولا يسمح بتوجيه الحركة.';
          const axisRotationRelation = result.markerAxisRotationRelation;
          const axisRotationLabels = {co_rotates_with_background:'محور الشكل يتغير مع دوران الخلفية',screen_axis_stable_during_background_rotation:'محور الشكل ثابت رغم تغير الخلفية',mixed_or_low_rotation:'تغير محدود أو مختلط',divergent:'التغيران غير متوافقين'};
          const axisRotationSummary = axisRotationRelation?.available
            ? 'مقارنة تغير محور الشكل بالخلفية: ' + (axisRotationLabels[axisRotationRelation.relation] || 'غير محسومة')
            : 'مقارنة تغير محور الشكل بالخلفية غير متاحة: ' + (axisRotationRelation?.reason || 'بيانات غير كافية.');
          const axisRotationCaveat = 'هذه قرائن بصرية فقط؛ لا تحدد اتجاه المواجهة ولا تثبت دوران الكاميرا.';
          const multiCandidateTracking = result.multiCandidateTracking;
          const trackStatusText = {persistent:'مستمر',recovered:'مستعاد بعد اختفاء إطار',intermittent:'متقطع',transient:'عابر'};
          const multiTrackSummary = multiCandidateTracking?.available
            ? 'تتبع المرشحات: مستمر ' + multiCandidateTracking.counts.persistent +
              ' · مستعاد بعد فجوة واحدة ' + (multiCandidateTracking.counts.recovered || 0) +
              ' · متقطع ' + multiCandidateTracking.counts.intermittent +
              ' · عابر ' + multiCandidateTracking.counts.transient + '\n' +
              multiCandidateTracking.tracks.map(track =>
                'مسار #' + track.id + ': ' + trackStatusText[track.status] +
                ' (' + track.framesObserved + '/' + multiCandidateTracking.framesObserved +
                ' إطارات) · آخر ظهور بالإطار ' + (track.lastFrameIndex+1) +
                (track.status === 'recovered' ? ' · فجوة واحدة' : '')
              ).join('\n')
            : 'تتبع المرشحات المتعددة غير متاح: ' +
              (multiCandidateTracking?.reason || 'لا توجد بيانات كافية.');
          const backgroundMotionText = (result.backgroundMotion || []).map(item =>
            'حركة الخلفية بين الإطارين ' + item.fromFrame + ' و' + item.toFrame + ': ' +
            (item.available ? 'انتقال تقريبي (' + item.dx + ', ' + item.dy + ') بكسل · ' +
              item.inlierPatches + '/' + item.matchedPatches + ' رقع متوافقة' : 'غير متاحة · ' + item.reason)
          );
          const backgroundScaleText = (result.backgroundScale || []).map(item =>
            'مقياس الخلفية بين الإطارين ' + item.fromFrame + ' و' + item.toFrame + ': ' +
            (item.available ? 'تغيّر تقريبي ×' + item.scale.toFixed(3) + ' · ' +
              item.matchedPatches + ' رقع · خطأ ' + item.meanError : 'غير متاح · ' + item.reason)
          );
          const backgroundRotationText = (result.backgroundRotation || []).map(item =>
            'دوران الخلفية بين الإطارين ' + item.fromFrame + ' و' + item.toFrame + ': ' +
            (item.available ? 'زاوية تقريبية ' + item.rotationDegrees.toFixed(2) + '° · ' +
              item.matchedPatches + ' رقع · خطأ ' + item.meanError : 'غير متاح · ' + item.reason)
          );
          const captureRestartText = result.captureRestartCount > 0
            ? 'أُعيد بدء الالتقاط ' + result.captureRestartCount + ' مرة بعد فجوة أو تغيّر أبعاد؛ المجموعة المعروضة جُمعت من جديد.'
            : 'لم يحتج الالتقاط إلى إعادة بدء.';
          const rotationSummary = result.backgroundRotationSummary;
          const rotationSummaryText = rotationSummary
            ? 'ملخص دوران الخلفية: ' + (rotationSummary.available
              ? 'وسيط ' + rotationSummary.medianDegrees.toFixed(2) + '° ضمن ' +
                rotationSummary.pairCount + ' مقارنات · المدى ' +
                rotationSummary.minDegrees.toFixed(2) + '° إلى ' +
                rotationSummary.maxDegrees.toFixed(2) + '° · انحراف وسيط ' +
                rotationSummary.medianAbsoluteDeviationDegrees.toFixed(2) + '° · ' +
                (rotationSummary.directionConsistent
                  ? 'اتجاه تغير متسق (' + rotationSummary.directionAgreement.toFixed(2) + ')'
                  : 'اتجاه التغير غير متسق') + ' · ' +
                (rotationSummary.stable ? 'استقرار نسبي' : 'لا يوجد استقرار كافٍ')
              : 'غير متاح · ' + rotationSummary.reason) +
              ' · لا يمثل اتجاه مواجهة اللاعب.'
            : 'ملخص دوران الخلفية غير متاح.';
          const transformPatternLabels = {
            within_diagnostic_limits:'ضمن حدود الاستقرار',
            translation_dominant:'تغير انتقال الخلفية',
            scale_dominant:'تغير مقياس الخلفية',
            rotation_dominant:'تغير دوران الخلفية',
            mixed_transform_change:'تغيرات مختلطة'
          };
          const transformPatternSummary = result.backgroundStability?.available
            ? 'تمييز تغيرات الخلفية: ' + Object.entries(result.backgroundStability.patternCounts || {})
                .map(([key,count]) => (transformPatternLabels[key] || key) + ': ' + count).join(' · ')
            : 'تمييز تغيرات الخلفية غير متاح؛ لا تستنتج سبب الحركة.';
          const backgroundStability = result.backgroundStability;
          const backgroundStabilityText = backgroundStability
            ? 'استقرار الخلفية: ' + (backgroundStability.available
              ? (backgroundStability.stable ? 'مستقرة ضمن الحدود التشخيصية' : 'غير مستقرة؛ تُمنع الاستنتاجات المكانية')
              : 'غير قابل للتقييم؛ تُمنع الاستنتاجات المكانية') + ' · ' + backgroundStability.reason
            : 'استقرار الخلفية غير متاح؛ لا تستنتج الموقع.';
          const detectorCorroboration = Array.isArray(result.detectorCorroboration)
            ? result.detectorCorroboration : [];
          const corroboratedFrames = detectorCorroboration.filter(item => item?.available === true && item.corroborated === true).length;
          const detectorCorroborationSummary = 'توافق كاشفي السطوع واللون: ' + corroboratedFrames + '/' + detectorCorroboration.length +
            ' إطارات؛ ' + (corroboratedFrames === detectorCorroboration.length && detectorCorroboration.length > 0
              ? 'اتفاق بصري متقاطع في كل الإطارات.'
              : 'الاتفاق غير مكتمل أو ملتبس؛ لا تُستخدم النتيجة كإثبات لهوية اللاعب.') +
            ' هذا التوافق لا يثبت أن العلامة هي مؤشر اللاعب.';
          const chromaticTracking = result.chromaticTracking;
          const chromaticSummary = chromaticTracking
            ? 'استمرارية اللون والشكل: ' + (chromaticTracking.available
              ? 'مسار واحد متسق عبر ' + chromaticTracking.framesObserved + ' إطارات · تغير اللون ' +
                Number(chromaticTracking.maxObservedColorDelta).toFixed(1) + ' · تغير الشكل ' +
                Number(chromaticTracking.maxObservedAspectDelta).toFixed(2) +
                ' · تغير الحجم النسبي ' + Number(chromaticTracking.maxObservedAreaRatioDelta).toFixed(2)
              : 'غير متحققة · ' + chromaticTracking.reason)
            : 'استمرارية اللون والشكل غير متاحة.';
          diagnosticsBox.textContent = brightText.concat(chromaticText).join('\\n\\n') +
            '\\n\\n' + candidateSummary + '\\n' + detectorCorroborationSummary + '\\n' + brightAxisSummary + '\\n' + brightSequenceSummary + '\\n' + relativeMotionSummary + '\\n' + shapeMotionRelationSummary + '\\n' + shapeMotionRelationCaveat + '\\n' + axisRotationSummary + '\\n' + axisRotationCaveat + '\\n' + brightAxisCaveat + '\\n' + multiTrackSummary + '\\n' + chromaticSummary + '\\n' + backgroundMotionText.concat(backgroundScaleText).join('\\n') + '\\n' + backgroundRotationText.join('\\n') + '\\n' + rotationSummaryText + '\\n' + transformPatternSummary + '\\n' + backgroundStabilityText + '\\n' + captureRestartText +
            '\\n\\nتنبيه: تصنيف مستمر/متقطع/عابر يصف الظهور عبر الإطارات فقط؛ لا يتعرف على نوع الأيقونة ولا يثبت هوية اللاعب أو موقع العلامة.';
          trackedMarker = result.tracking.available ? result.tracking : null;
          latestTrackingResult = result;
          trackingIdentitySnapshot = Object.freeze({...identityAtAnalysisStart});
          const saveMarkerReferenceButton=overlay.querySelector('[data-save-marker-reference]');
          const compareMarkerReferenceButton=overlay.querySelector('[data-compare-marker-reference]');
          const markerReferenceStatus=overlay.querySelector('[data-marker-reference-status]');
          const hasReferenceFrames=Array.isArray(result.markerReferenceFrames)&&result.markerReferenceFrames.length>=3;
          const hasCaptureGeneration=result.captureGenerationAvailable===true&&Number.isSafeInteger(result.captureGeneration)&&result.captureGeneration>=0;
          saveMarkerReferenceButton.disabled=!hasReferenceFrames||!hasCaptureGeneration;
          compareMarkerReferenceButton.disabled=!markerReferenceFrames||!markerReferenceMinimapRect||!hasReferenceFrames||
            !hasCaptureGeneration||result.captureGeneration!==markerReferenceCaptureGeneration||
            !sameTrackingIdentity(markerReferenceIdentity,identityAtAnalysisStart)||
            !minimapRect||['left','top','right','bottom'].some(key=>minimapRect[key]!==markerReferenceMinimapRect[key])||
            markerReferenceFrames.some(reference=>result.markerReferenceFrames.some(current=>
              current.frameCapturedAtMs===reference.frameCapturedAtMs));
          if(markerReferenceStatus&&!markerReferenceFrames)
            markerReferenceStatus.textContent=hasReferenceFrames
              ?'توجد عينة مرشحة للحفظ من الإطارات الحالية.'
              :'لم تتوفر عينة: يلزم مسار واحد مستقر ووصف شكل صالح في كل إطار.';
          const stableTrackCount = result.multiCandidateTracking?.available
            ? result.multiCandidateTracking.tracks.filter(track =>
                track.status === 'persistent' &&
                track.framesObserved === result.multiCandidateTracking.framesObserved &&
                track.lastFrameIndex === result.frameCount-1).length
            : 0;
          compareCatalogButton.disabled = stableTrackCount === 0;
          catalogResults.textContent = stableTrackCount
            ? stableTrackCount + ' مسار مستمر عبر جميع الإطارات جاهز للمقارنة بالفهرس. المسارات المستعادة بعد فجوة أو المتقطعة أو العابرة مستبعدة من المقارنة.'
            : 'لا توجد مسارات مستمرة أو مستعادة بعد فجوة واحدة تنتهي بظهور في الإطار الأخير.';
          const preview = overlay.querySelector('[data-marker-preview]');
          const previewImage = overlay.querySelector('[data-marker-image]');
          const dot = overlay.querySelector('[data-marker-dot]');
          previewImage.src = result.previewDataUrl;
          preview.style.display = 'block';
          if (trackedMarker) {
            dot.style.left = (trackedMarker.center.x*100)+'%';
            dot.style.top = (trackedMarker.center.y*100)+'%';
            dot.style.display = 'block';
          } else {
            dot.style.display = 'none';
          }
          const chromaticDot = overlay.querySelector('[data-chromatic-dot]');
          chromaticDot.style.display = 'none';
          const candidateDots = overlay.querySelector('[data-candidate-dots]');
          candidateDots.replaceChildren();
          const visibleTracks = multiCandidateTracking?.available
            ? multiCandidateTracking.tracks.filter(track => track.lastFrameIndex === result.frameCount-1)
            : [];
          visibleTracks.forEach(track => {
            const dot = document.createElement('span');
            dot.textContent = String(track.id);
            dot.setAttribute('aria-label','مسار مرشح '+track.id+'، '+trackStatusText[track.status]);
            const borderColor = track.status === 'persistent' ? '#f4c542'
              : track.status === 'recovered' ? '#67c8d4'
              : track.status === 'intermittent' ? '#e69b42' : '#b9a7d8';
            dot.style.cssText = 'position:absolute;width:25px;height:25px;display:flex;align-items:center;justify-content:center;border:2px dashed '+borderColor+';border-radius:50%;background:#171717cc;color:#fff;font-size:11px;font-weight:bold;transform:translate(-50%,-50%)';
            dot.style.left = (track.lastCenter.x*100)+'%';
            dot.style.top = (track.lastCenter.y*100)+'%';
            candidateDots.appendChild(dot);
          });
          if (!visibleTracks.length) rawCandidates.forEach(candidate => {
            const dot = document.createElement('span');
            dot.textContent = String(candidate.index);
            dot.setAttribute('aria-label','مرشح بصري غير مصنف رقم '+candidate.index);
            dot.style.cssText = 'position:absolute;width:24px;height:24px;display:flex;align-items:center;justify-content:center;border:2px dashed #ffb84d;border-radius:50%;background:#171717cc;color:#fff;font-size:11px;font-weight:bold;transform:translate(-50%,-50%)';
            dot.style.left = (candidate.center.x*100)+'%';
            dot.style.top = (candidate.center.y*100)+'%';
            candidateDots.appendChild(dot);
          });
          confirmButton.disabled = !trackedMarker;
          showMessage(trackedMarker
            ? 'مرشح ساطع ثابت عبر 3 إطارات. الدوائر المرقمة مرشحات ملونة منفصلة وغير مصنفة؛ راجعها يدوياً.'
            : 'لم يثبت مرشح ساطع واحد؛ عُرضت المرشحات الملونة الخام للمراجعة فقط دون تأكيد مؤشر اللاعب.');
        } catch (error) {
          if(!calibrationSessionClosed&&sessionGenerationAtAnalysisStart===calibrationSessionGeneration)
            showMessage(error && error.message ? error.message : 'تعذر تحليل الخريطة المصغّرة.');
        } finally {
          markerAnalysisInFlight=false;
          if(!calibrationSessionClosed&&sessionGenerationAtAnalysisStart===calibrationSessionGeneration)
            analyzeButton.disabled=false;
        }
      };
      let identityOcrCaptureInFlight=false;
      const captureIdentityOcrFramesUnlocked = async () => {
        const sessionGenerationAtCaptureStart=calibrationSessionGeneration;
        const ensureSession=()=>{if(!isCalibrationSessionCurrent(sessionGenerationAtCaptureStart))throw new Error('أُغلقت نافذة المعايرة أثناء التقاط OCR؛ أُهملت النتائج المتأخرة.');};
        const bridge = window.GameMindAndroid;
        if (!bridge || typeof bridge.latestFrameCapturedAtMs !== 'function' ||
            typeof window.recognizeGameMindScreen !== 'function') {
          throw new Error('التقاط الشاشة أو OCR غير متاح.');
        }
        const frames = [];
        let previous = Number(bridge.latestFrameCapturedAtMs());
        if (!Number.isFinite(previous)) throw new Error('لا يوجد توقيت صالح لإطار الشاشة.');
        while (frames.length < 3) {
          const deadline = Date.now() + 4000;
          let current = previous;
          while (current <= previous && Date.now() < deadline) {
            await new Promise(resolve => setTimeout(resolve, 80));
            ensureSession();
            current = Number(bridge.latestFrameCapturedAtMs());
          }
          if (!Number.isFinite(current) || current <= previous)
            throw new Error('لم يصل إطار شاشة جديد؛ تأكد من استمرار مشاركة الشاشة.');
          const requestedFrameCapturedAtMs=current;
          const ocr = await awaitWithTimeout(window.recognizeGameMindScreen(),5000,'انتهت مهلة OCR؛ أُوقف هذا الاقتراح ويمكنك المحاولة مجدداً.');
          ensureSession();
          const capturedAtMs = Number(ocr && ocr.capturedAtMs);
          const afterOcr = Number(bridge.latestFrameCapturedAtMs());
          if (!Number.isFinite(capturedAtMs) || capturedAtMs !== requestedFrameCapturedAtMs || capturedAtMs <= previous ||
              !Number.isFinite(afterOcr) || afterOcr < capturedAtMs)
            throw new Error('لم يُرجع OCR توقيت إطار مصدر صالحاً؛ أعد التحليل.');
          frames.push({ocr,capturedAtMs});
          previous = capturedAtMs;
        }
        ensureSession();
        return {frames,nowCapturedAtMs:Number(bridge.latestFrameCapturedAtMs())};
      };
      const captureIdentityOcrFrames = async () => {
        if(identityOcrCaptureInFlight)
          throw new Error('هناك عملية OCR أخرى لاقتراح هوية الخريطة قيد التنفيذ؛ انتظر اكتمالها ثم أعد المحاولة.');
        identityOcrCaptureInFlight=true;
        const sessionGenerationAtLock=calibrationSessionGeneration;
        try {
          if(typeof suggestIdentityButton!=='undefined')suggestIdentityButton.disabled=true;
          if(typeof suggestFloorButton!=='undefined')suggestFloorButton.disabled=true;
          return await captureIdentityOcrFramesUnlocked();
        } finally {
          identityOcrCaptureInFlight=false;
          if(isCalibrationSessionCurrent(sessionGenerationAtLock)){
            if(typeof suggestIdentityButton!=='undefined')suggestIdentityButton.disabled=false;
            if(typeof suggestFloorButton!=='undefined')suggestFloorButton.disabled=false;
          }
        }
      };

      const suggestIdentityButton = overlay.querySelector('[data-suggest-map-identity]');
      const applyIdentityButton = overlay.querySelector('[data-apply-map-identity]');
      const identityStatus = overlay.querySelector('[data-map-identity-status]');
      suggestIdentityButton.onclick = async () => {
        const sessionGenerationAtSuggestionStart=calibrationSessionGeneration;
        const identityGenerationAtSuggestionStart=mapIdentityGeneration;
        const identityAtSuggestionStart=readTrackingIdentity();
        const suggestionStillCurrent=()=>isCalibrationSessionCurrent(sessionGenerationAtSuggestionStart)&&identityGenerationAtSuggestionStart===mapIdentityGeneration&&sameTrackingIdentity(identityAtSuggestionStart,readTrackingIdentity());
        suggestIdentityButton.disabled = true;
        applyIdentityButton.disabled = true;
        pendingRegionSuggestion = null;
        pendingRegionSuggestionContext = null;
        try {
          if (typeof window.recognizeGameMindScreen !== 'function' ||
              !window.GenshinMapIdentityObserver || !window.GenshinRegions) {
            throw new Error('محرك OCR أو قائمة المناطق غير متاح.');
          }
          const captured = await captureIdentityOcrFrames();
          if(!suggestionStillCurrent())return;
          const sequence = window.GenshinMapIdentityObserver.analyzeIdentitySequence(
            captured.frames,{regions:window.GenshinRegions.all(),floorRecords:[],
              currentIdentity:{mapId:overlay.querySelector('[data-map-id]').value,
                region:overlay.querySelector('[data-map-region]').value},
              nowCapturedAtMs:captured.nowCapturedAtMs,requireRegionEveryFrame:true}
          );
          if (!sequence.available) throw new Error(sequence.reason);
          const suggestion = sequence.regionSuggestion;
          if(!suggestionStillCurrent())return;
          pendingRegionSuggestion = suggestion;
          pendingRegionSuggestionContext={sessionGeneration:sessionGenerationAtSuggestionStart,identityGeneration:identityGenerationAtSuggestionStart,identity:identityAtSuggestionStart};
          const change = window.GenshinMapIdentityObserver.compareRegionIdentity({
            mapId:overlay.querySelector('[data-map-id]').value,
            region:overlay.querySelector('[data-map-region]').value
          },suggestion);
          applyIdentityButton.disabled = false;
          identityStatus.textContent = (change.changed ? 'تنبيه: يبدو أن المنطقة تغيّرت. ' : '') +
            'اقتراح OCR ثابت عبر ' + sequence.frameCount + ' إطارات: ' + suggestion.candidate.region +
            ' (المعرّف: ' + suggestion.candidate.mapId + '). راجع النص ثم اضغط تأكيد الاقتراح. لم يُحدد الطابق.';
        } catch (error) {
          if(suggestionStillCurrent())
            identityStatus.textContent = error && error.message ? error.message : 'تعذر اقتراح المنطقة.';
        } finally {
          if(suggestionStillCurrent())suggestIdentityButton.disabled = false;
        }
      };
      applyIdentityButton.onclick = () => {
        const context=pendingRegionSuggestionContext;
        if(!context||!isCalibrationSessionCurrent(context.sessionGeneration)||context.identityGeneration!==mapIdentityGeneration||!sameTrackingIdentity(context.identity,readTrackingIdentity())){
          pendingRegionSuggestion=null;pendingRegionSuggestionContext=null;applyIdentityButton.disabled=true;
          identityStatus.textContent='انتهت صلاحية اقتراح المنطقة؛ أعد قراءة الإطارات الثلاثة.';return;
        }
        const confirmed = window.GenshinMapIdentityObserver.confirmRegionSuggestion(
          pendingRegionSuggestion,{userConfirmed:true}
        );
        if (!confirmed.available) { identityStatus.textContent = confirmed.reason; return; }
        overlay.querySelector('[data-map-id]').value = confirmed.mapId;
        overlay.querySelector('[data-map-region]').value = confirmed.region;
        invalidateWorldTransform();
        identityStatus.textContent = 'تم تأكيد المنطقة يدوياً. أدخل الطابق بنفسك؛ لم يتم تغييره.';
        applyIdentityButton.disabled = true;
        pendingRegionSuggestion = null;
        pendingRegionSuggestionContext = null;
      };

      const suggestFloorButton = overlay.querySelector('[data-suggest-map-floor]');
      const applyFloorButton = overlay.querySelector('[data-apply-map-floor]');
      const floorStatus = overlay.querySelector('[data-map-floor-status]');
      suggestFloorButton.onclick = async () => {
        const sessionGenerationAtFloorStart=calibrationSessionGeneration;
        const identityGenerationAtFloorStart=mapIdentityGeneration;
        const identityAtFloorStart=readTrackingIdentity();
        const floorSuggestionStillCurrent=()=>isCalibrationSessionCurrent(sessionGenerationAtFloorStart)&&identityGenerationAtFloorStart===mapIdentityGeneration&&sameTrackingIdentity(identityAtFloorStart,readTrackingIdentity());
        suggestFloorButton.disabled = true;
        applyFloorButton.disabled = true;
        pendingFloorSuggestion = null;
        pendingFloorSuggestionContext = null;
        try {
          const regionId = overlay.querySelector('[data-map-region]').value.trim();
          if (!regionId) throw new Error('أكد المنطقة أولاً.');
          if (typeof window.recognizeGameMindScreen !== 'function' ||
              typeof window.getGenshinCatalogFloorCandidates !== 'function' ||
              !window.GenshinMapIdentityObserver) {
            throw new Error('OCR أو فهرس الطوابق المستوردة غير متاح.');
          }
          const floorRecords = await awaitWithTimeout(window.getGenshinCatalogFloorCandidates(regionId),8000,'انتهت مهلة تحميل طوابق الفهرس؛ أعد المحاولة.');
          if(!floorSuggestionStillCurrent())return;
          if (!floorRecords.length) throw new Error('لا توجد طوابق مسجلة في فهرس المواقع لهذه المنطقة. استورد بيانات الخريطة أولاً.');
          const captured = await captureIdentityOcrFrames();
          if(!floorSuggestionStillCurrent())return;
          const sequence = window.GenshinMapIdentityObserver.analyzeIdentitySequence(
            captured.frames,{regions:window.GenshinRegions.all(),floorRecords,
              currentIdentity:{region:regionId,floor:overlay.querySelector('[data-map-floor]').value},
              nowCapturedAtMs:captured.nowCapturedAtMs,requireRegion:false,requireFloorEveryFrame:true}
          );
          if (!sequence.available) throw new Error(sequence.reason);
          const suggestion = sequence.floorSuggestion;
          if (!suggestion.available) throw new Error(suggestion.reason);
          if(!floorSuggestionStillCurrent())return;
          pendingFloorSuggestion = suggestion;
          pendingFloorSuggestionContext={sessionGeneration:sessionGenerationAtFloorStart,identityGeneration:identityGenerationAtFloorStart,identity:identityAtFloorStart};
          const floorChange = window.GenshinMapIdentityObserver.compareFloorIdentity(
            overlay.querySelector('[data-map-floor]').value,suggestion
          );
          applyFloorButton.disabled = false;
          floorStatus.textContent = (floorChange.changed ? 'تنبيه: يبدو أن الطابق تغيّر. ' : '') +
            'اقتراح الطابق ثابت عبر ' + sequence.frameCount + ' إطارات: ' +
            suggestion.candidate.floor + '. راجع النص ثم اضغط تأكيد الطابق.';
        } catch (error) {
          if(floorSuggestionStillCurrent())
            floorStatus.textContent = error && error.message ? error.message : 'تعذر اقتراح الطابق.';
        } finally {
          if(floorSuggestionStillCurrent())suggestFloorButton.disabled = false;
        }
      };
      applyFloorButton.onclick = () => {
        const context=pendingFloorSuggestionContext;
        if(!context||!isCalibrationSessionCurrent(context.sessionGeneration)||context.identityGeneration!==mapIdentityGeneration||!sameTrackingIdentity(context.identity,readTrackingIdentity())){
          pendingFloorSuggestion=null;pendingFloorSuggestionContext=null;applyFloorButton.disabled=true;
          floorStatus.textContent='انتهت صلاحية اقتراح الطابق؛ أعد قراءة الإطارات الثلاثة.';return;
        }
        const confirmed = window.GenshinMapIdentityObserver.confirmFloorSuggestion(
          pendingFloorSuggestion,{userConfirmed:true}
        );
        if (!confirmed.available) { floorStatus.textContent = confirmed.reason; return; }
        overlay.querySelector('[data-map-floor]').value = confirmed.floor;
        invalidateWorldTransform();
        floorStatus.textContent = 'تم تأكيد الطابق يدوياً اعتماداً على اقتراح OCR وبيانات الخريطة المستوردة.';
        applyFloorButton.disabled = true;
        pendingFloorSuggestion = null;
        pendingFloorSuggestionContext = null;
      };

      const reviewWorldAnchorsButton=overlay.querySelector('[data-review-world-anchors]');
      const worldAnchorReview=overlay.querySelector('[data-world-anchor-review]');
      const calibrateWorldButton=overlay.querySelector('[data-calibrate-world]');
      let reviewedWorldAnchors=null;
      let stableSnapshotReview=null;
      let liveCalibrationSnapshots=[];
      let calibrationCaptureIdentity=null;
      let calibrationCaptureDimensions=null;
      let calibrationViewportSignature=null;
      let calibrationCaptureGeneration=0;
      let activeCalibrationFrame=null;
      let activeCalibrationFrameIndex=0;
      let activeCalibrationAnchorIndex=0;
      const stabilityButton=overlay.querySelector('[data-assess-snapshot-stability]');
      const captureCalibrationButton=overlay.querySelector('[data-capture-calibration-frame]');
      const captureCalibrationStatus=overlay.querySelector('[data-capture-calibration-status]');
      const captureCalibrationImage=overlay.querySelector('[data-capture-calibration-image]');
      const stabilityOutput=overlay.querySelector('[data-snapshot-stability]');
      const readCalibrationViewportSignature=()=>({
        width:window.innerWidth,height:window.innerHeight,
        orientationType:window.screen?.orientation?.type||'',
        orientationAngle:Number.isFinite(window.screen?.orientation?.angle)
          ?window.screen.orientation.angle
          :(Number.isFinite(window.orientation)?window.orientation:null)
      });
      const invalidateCalibrationOnViewportChange=()=>{
        if(!calibrationViewportSignature||
          sameCalibrationViewport(calibrationViewportSignature,readCalibrationViewportSignature()))return;
        clearStabilityReview();
        captureCalibrationStatus.textContent='تغيّر اتجاه الشاشة أو أبعاد نافذة العرض أثناء المعايرة؛ أُلغيت اللقطات والنقاط المرتبطة بها. أعد التقاط المجموعة.';
      };
      const clearStabilityReview=()=>{
        calibrationCaptureGeneration++;
        stableSnapshotReview=null;
        liveCalibrationSnapshots=[];
        calibrationCaptureIdentity=null;
        calibrationCaptureDimensions=null;
        calibrationViewportSignature=null;
        activeCalibrationFrame=null;
        activeCalibrationFrameIndex=0;
        activeCalibrationAnchorIndex=0;
        captureCalibrationButton.disabled=!reviewedWorldAnchors;
        captureCalibrationImage.style.display='none';
        captureCalibrationImage.removeAttribute('src');
        captureCalibrationStatus.textContent='بعد مراجعة المصادر، التقط ثلاث لقطات وحدد موضع كل مرجع على كل لقطة.';
        calibrateWorldButton.disabled=true;
        stabilityOutput.textContent='';
      };
      window.addEventListener('resize',invalidateCalibrationOnViewportChange);
      window.screen?.orientation?.addEventListener?.('change',invalidateCalibrationOnViewportChange);
      calibrationSessionCleanup=()=>{
        clearStabilityReview();
        window.removeEventListener('resize',invalidateCalibrationOnViewportChange);
        window.screen?.orientation?.removeEventListener?.('change',invalidateCalibrationOnViewportChange);
      };
      const clearWorldAnchorReview=()=>{
        reviewedWorldAnchors=null;
        stabilityButton.disabled=true;
        clearStabilityReview();
        calibrateWorldButton.disabled=true;
        worldAnchorReview.replaceChildren();
      };
      overlay.querySelector('[data-world-anchors]').addEventListener('input',clearWorldAnchorReview);
      ['[data-map-id]','[data-map-region]','[data-map-floor]'].forEach(selector=>{
        overlay.querySelector(selector).addEventListener('input',clearWorldAnchorReview);
        overlay.querySelector(selector).addEventListener('change',clearWorldAnchorReview);
      });
      captureCalibrationButton.onclick=async()=>{
        const sessionGenerationAtCaptureStart=calibrationSessionGeneration;
        const captureGeneration=calibrationCaptureGeneration;
        try{
          if(!reviewedWorldAnchors)throw new Error('راجع مصادر النقاط أولاً.');
          if(!activeCalibrationFrame){
            if(liveCalibrationSnapshots.length>=3)throw new Error('اكتملت اللقطات الثلاث؛ أعد الفحص أو ابدأ من جديد.');
            if(typeof getFrameSnapshot!=='function')throw new Error('التقاط إطارات الشاشة غير متاح في هذه الجلسة.');
            const captureApi=window.GameMindGenshinMinimapCapture;
            if(!captureApi||typeof captureApi.waitForNewSnapshot!=='function')
              throw new Error('خدمة انتظار إطار شاشة أحدث غير متاحة.');
            const identityNow=readTrackingIdentity();
            if(calibrationCaptureIdentity&&!sameTrackingIdentity(calibrationCaptureIdentity,identityNow))
              throw new Error('تغيّرت هوية الخريطة أو المنطقة أو الطابق؛ أعد مراجعة النقاط وابدأ مجموعة لقطات جديدة.');
            const previous=liveCalibrationSnapshots[liveCalibrationSnapshots.length-1];
            const baseline=previous
              ?{capturedAtMs:previous.capturedAtMs}
              :await getFrameSnapshot();
            if(captureGeneration!==calibrationCaptureGeneration||!reviewedWorldAnchors||
              !sameTrackingIdentity(identityNow,readTrackingIdentity()))
              throw new Error('تغيّرت هوية المعايرة أثناء انتظار إطار البداية؛ أُلغيت العملية القديمة.');
            if(!calibrationCaptureIdentity)calibrationCaptureIdentity={...identityNow};
            if(!calibrationViewportSignature)calibrationViewportSignature=readCalibrationViewportSignature();
            if(!sameCalibrationViewport(calibrationViewportSignature,readCalibrationViewportSignature()))
              throw new Error('تغيّر اتجاه الشاشة أو أبعاد العرض؛ أعد بدء مجموعة المعايرة.');
            if(!baseline||!Number.isFinite(baseline.capturedAtMs))
              throw new Error('تعذر تحديد توقيت إطار البداية.');
            const snapshot=await captureApi.waitForNewSnapshot(getFrameSnapshot,baseline.capturedAtMs,{timeoutMs:4000,pollMs:100});
            if(captureGeneration!==calibrationCaptureGeneration||!reviewedWorldAnchors||
              !sameTrackingIdentity(calibrationCaptureIdentity,readTrackingIdentity()))
              throw new Error('تغيّرت هوية المعايرة أو اتجاه العرض أثناء انتظار الصورة؛ أُلغيت العملية القديمة.');
            if(!snapshot||typeof snapshot.dataUrl!=='string'||!snapshot.dataUrl.startsWith('data:image/')||
              !Number.isFinite(snapshot.capturedAtMs)||snapshot.capturedAtMs<=baseline.capturedAtMs)
              throw new Error('لم يصل إطار شاشة أحدث صالح؛ لم تُسجل لقطة.');
            if(!sameCalibrationViewport(calibrationViewportSignature,readCalibrationViewportSignature()))
              throw new Error('تغيّر اتجاه الشاشة أو أبعاد العرض أثناء انتظار الإطار؛ أُلغيت هذه المجموعة.');
            activeCalibrationFrame={capturedAtMs:snapshot.capturedAtMs,dataUrl:snapshot.dataUrl,anchors:[]};
            activeCalibrationFrameIndex=liveCalibrationSnapshots.length;
            activeCalibrationAnchorIndex=0;
            captureCalibrationImage.src=snapshot.dataUrl;
            captureCalibrationImage.style.display='block';
            captureCalibrationStatus.textContent='اللقطة '+(activeCalibrationFrameIndex+1)+' من 3: اضغط موضع المرجع '+reviewedWorldAnchors[0].provenance.referenceId+' على الصورة.';
            captureCalibrationButton.textContent='تسجيل موضع النقطة المحددة';
            return;
          }
          if(activeCalibrationAnchorIndex>=reviewedWorldAnchors.length)
            throw new Error('اكتملت نقاط هذه اللقطة.');
        }catch(error){
          if(isCalibrationSessionCurrent(sessionGenerationAtCaptureStart)&&captureGeneration===calibrationCaptureGeneration)
            captureCalibrationStatus.textContent=error?.message||'تعذر التقاط اللقطة.';
        }
      };
      captureCalibrationImage.addEventListener('click',event=>{
        try{
          if(!activeCalibrationFrame||!reviewedWorldAnchors||
            activeCalibrationAnchorIndex>=reviewedWorldAnchors.length)return;
          if(!sameCalibrationViewport(calibrationViewportSignature,readCalibrationViewportSignature()))
            throw new Error('تغيّر اتجاه الشاشة أو أبعاد العرض؛ أعد التقاط مجموعة المعايرة.');
          if(!sameTrackingIdentity(calibrationCaptureIdentity,readTrackingIdentity()))
            throw new Error('تغيّرت هوية الخريطة أثناء التقاط النقاط؛ ألغِ المجموعة وابدأ من جديد.');
          const imageBinding=validateCalibrationImageBinding(activeCalibrationFrame,captureCalibrationImage);
          if(!imageBinding.available)throw new Error(imageBinding.reason);
          const dimensions={width:imageBinding.width,height:imageBinding.height};
          const dimensionReview=validateCalibrationFrameDimensions(dimensions,calibrationCaptureDimensions);
          if(!dimensionReview.available||!dimensionReview.stable)throw new Error(dimensionReview.reason);
          if(!calibrationCaptureDimensions)calibrationCaptureDimensions=dimensions;
          if(!activeCalibrationFrame.imageDimensions)
            activeCalibrationFrame.imageDimensions=Object.freeze({...dimensions,aspectRatio:dimensionReview.aspectRatio});
          const rect=captureCalibrationImage.getBoundingClientRect();
          const point=pointFromContainedImage(event.clientX,event.clientY,rect,dimensions.width,dimensions.height);
          const miniTopLeft=points['minimap-top-left'];
          const miniBottomRight=points['minimap-bottom-right'];
          if(!miniTopLeft||!miniBottomRight)
            throw new RangeError('حدود الخريطة المصغّرة غير محددة.');
          const minimapPoint=normalizePointWithinRect(point,{
            left:miniTopLeft.x,top:miniTopLeft.y,
            right:miniBottomRight.x,bottom:miniBottomRight.y
          });
          const referenceId=reviewedWorldAnchors[activeCalibrationAnchorIndex].provenance.referenceId;
          activeCalibrationFrame.anchors.push({referenceId,minimap:minimapPoint});
          activeCalibrationAnchorIndex++;
          if(activeCalibrationAnchorIndex<reviewedWorldAnchors.length){
            captureCalibrationStatus.textContent='سُجل '+referenceId+'. اضغط موضع المرجع التالي: '+
              reviewedWorldAnchors[activeCalibrationAnchorIndex].provenance.referenceId+'.';
          }else{
            liveCalibrationSnapshots.push(activeCalibrationFrame);
            activeCalibrationFrame=null;
            captureCalibrationImage.style.display='none';
            captureCalibrationButton.textContent=liveCalibrationSnapshots.length<3?'التقاط اللقطة التالية':'فحص اللقطات الفعلية';
            captureCalibrationStatus.textContent='اكتملت اللقطة '+liveCalibrationSnapshots.length+' من 3. '+
              (liveCalibrationSnapshots.length<3?'التقط لقطة جديدة بعد تغيير/تحديث إطار اللعبة.':'يمكنك الآن فحص الاستقرار.');
          }
        }catch(error){captureCalibrationStatus.textContent=error?.message||'تعذر تسجيل موضع النقطة.';}
      });
      stabilityButton.onclick=async()=>{
        const sessionGenerationAtStabilityStart=calibrationSessionGeneration;
        const captureGenerationAtStabilityStart=calibrationCaptureGeneration;
        const ensureStabilitySession=()=>{
          if(!isCalibrationSessionCurrent(sessionGenerationAtStabilityStart)||captureGenerationAtStabilityStart!==calibrationCaptureGeneration)
            throw new Error('أُغلقت نافذة المعايرة أو أُبطلت لقطاتها أثناء الفحص؛ أُهملت النتيجة.');
        };
        stableSnapshotReview=null;
        calibrateWorldButton.disabled=true;
        stabilityOutput.textContent='';
        try{
          if(!reviewedWorldAnchors)throw new Error('راجع مصادر النقاط من الفهرس أولاً.');
          if(!sameCalibrationViewport(calibrationViewportSignature,readCalibrationViewportSignature()))
            throw new Error('تغيّر اتجاه الشاشة أو أبعاد العرض؛ لا يمكن اعتماد هذه اللقطات.');
          const snapshots=liveCalibrationSnapshots;
          if(snapshots.length!==3||snapshots.some(snapshot=>snapshot.anchors.length!==reviewedWorldAnchors.length))
            throw new Error('التقط ثلاث لقطات شاشة فعلية وحدد كل نقطة مرجعية في كل لقطة.');
          const expectedIds=reviewedWorldAnchors.map(anchor=>anchor.provenance.referenceId).sort();
          if(!Array.isArray(snapshots))throw new Error('أدخل مصفوفة لقطات JSON.');
          for(const snapshot of snapshots){
            if(!Array.isArray(snapshot?.anchors))throw new Error('كل لقطة يجب أن تحتوي مصفوفة anchors.');
            const ids=snapshot.anchors.map(anchor=>String(anchor?.referenceId||'')).sort();
            if(ids.length!==expectedIds.length||ids.some((id,index)=>id!==expectedIds[index]))
              throw new Error('يجب أن تحتوي كل لقطة على نفس مراجع نقاط الفهرس التي راجعتها.');
          }
          const api=window.GameMindGenshinMinimapObservation;
          if(!api||typeof api.assessCalibrationSnapshotStability!=='function')
            throw new Error('فاحص ثبات اللقطات غير متاح.');
          const result=api.assessCalibrationSnapshotStability(snapshots);
          if(!result.available||!result.stable)throw new Error(result.reason||'لم تجتز النقاط فحص الاستقرار.');
          if(!Array.isArray(result.frameTimestamps)||result.frameTimestamps.length!==snapshots.length||
            result.frameTimestamps.some((timestamp,index)=>timestamp!==snapshots[index].capturedAtMs))
            throw new Error('توقيتات فحص الاستقرار لا تطابق توقيتات الصور التي سُجلت عليها النقاط.');
          const captureApi=window.GameMindGenshinMinimapCapture;
          if(!captureApi||typeof captureApi.decodeDataUrlToImageData!=='function'||
            typeof api.estimateBackgroundRotation!=='function')
            throw new Error('فحص دوران الخريطة المصغّرة غير متاح؛ لا يمكن اعتماد المعايرة دون هذا الفحص.');
          const miniTopLeft=points['minimap-top-left'];
          const miniBottomRight=points['minimap-bottom-right'];
          if(!miniTopLeft||!miniBottomRight)throw new Error('حدود الخريطة المصغّرة غير محددة لفحص الدوران.');
          const rotationRect={left:miniTopLeft.x,top:miniTopLeft.y,
            right:miniBottomRight.x,bottom:miniBottomRight.y};
          const expectedDimensions=calibrationCaptureDimensions;
          if(!expectedDimensions||snapshots.some(snapshot=>{
            const review=validateCalibrationFrameDimensions(snapshot.imageDimensions,expectedDimensions);
            return !review.available||!review.stable;
          }))throw new Error('بيانات أبعاد إحدى لقطات المعايرة مفقودة أو غير متطابقة؛ أعد التقاط الصور.');
          const decoded=await Promise.all(snapshots.map(snapshot=>
            captureApi.decodeDataUrlToImageData(snapshot.dataUrl)));
          ensureStabilitySession();
          if(decoded.some(image=>!validateCalibrationFrameDimensions(image,expectedDimensions).stable))
            throw new Error('الأبعاد الفعلية للصور المفكوكة لا تطابق أبعاد المعايرة المسجلة.');
          const rotations=[];
          for(let index=1;index<decoded.length;index++){
            const estimate=api.estimateBackgroundRotation(decoded[index-1],decoded[index],{rect:rotationRect});
            rotations.push({...estimate,fromCapturedAtMs:snapshots[index-1].capturedAtMs,
              toCapturedAtMs:snapshots[index].capturedAtMs});
          }
          const rotationReview=validateCalibrationRotationStability(rotations);
          if(!rotationReview.available||!rotationReview.stable)
            throw new Error(rotationReview.reason||'لم تجتز اللقطات فحص ثبات الدوران.');
          stabilityOutput.textContent=JSON.stringify({
            status:result.status||'rejected',stable:result.stable===true,
            framesObserved:result.framesObserved||0,referenceCount:result.referenceCount||0,
            maxObservedDrift:result.maxObservedDrift??null,maxPointDrift:result.maxPointDrift??null,
            pointDiagnostics:result.pointDiagnostics||[],
            rotationReview,reason:result.reason
          },null,2);
          const meanByReference=new Map((result.pointDiagnostics||[]).map(item=>[item.referenceId,item.mean]));
          const anchorsFromCapturedFrames=reviewedWorldAnchors.map(anchor=>{
            const mean=meanByReference.get(anchor.provenance.referenceId);
            if(!mean||!Number.isFinite(mean.x)||!Number.isFinite(mean.y))
              throw new Error('تعذر ربط إحداثيات النقرة بمرجع المعايرة '+anchor.provenance.referenceId+'.');
            return Object.freeze({...anchor,minimap:Object.freeze({x:mean.x,y:mean.y})});
          });
          stableSnapshotReview=Object.freeze({stable:true,reviewedAtMs:Date.now(),
            frameTimestamps:result.frameTimestamps,maxObservedDrift:result.maxObservedDrift,
            anchors:Object.freeze(anchorsFromCapturedFrames),
            frameEvidence:liveCalibrationSnapshots.map(snapshot=>Object.freeze({
              capturedAtMs:snapshot.capturedAtMs,dataUrl:snapshot.dataUrl
            }))});
          ensureStabilitySession();
          calibrateWorldButton.disabled=false;
        }catch(error){
          if(isCalibrationSessionCurrent(sessionGenerationAtStabilityStart)&&captureGenerationAtStabilityStart===calibrationCaptureGeneration){
            stabilityOutput.textContent+=(stabilityOutput.textContent?'\n':'')+'لم تُعتمد المعايرة: '+(error?.message||'فشل فحص الاستقرار.');
            calibrateWorldButton.disabled=true;
          }
        }
      };
      reviewWorldAnchorsButton.onclick=async()=>{
        const sessionGenerationAtReviewStart=calibrationSessionGeneration;
        clearWorldAnchorReview();
        reviewWorldAnchorsButton.disabled=true;
        try{
          const anchors=JSON.parse(overlay.querySelector('[data-world-anchors]').value);
          if(!Array.isArray(anchors)||anchors.length<4)throw new Error('أدخل أربع نقاط على الأقل.');
          const ids=anchors.map(anchor=>typeof anchor?.referenceId==='string'?anchor.referenceId.trim():'');
          if(ids.some(id=>!id||id.length>180))throw new Error('أضف referenceId صالحاً لكل نقطة قبل المراجعة.');
          if(typeof window.matchGenshinCalibrationAnchorsToCatalog!=='function')
            throw new Error('فهرس الخرائط المستورد غير متصل؛ لا يمكن التحقق من مصادر النقاط.');
          const sourceCheck=await window.matchGenshinCalibrationAnchorsToCatalog(anchors,readTrackingIdentity());
          if(!isCalibrationSessionCurrent(sessionGenerationAtReviewStart))return;
          if(!sourceCheck||sourceCheck.available!==true||sourceCheck.matches?.length!==anchors.length)
            throw new Error(sourceCheck?.reason||'تعذر مطابقة كل النقاط مع فهرس الخرائط.');
          const panel=document.createElement('div');
          const heading=document.createElement('p');
          heading.textContent='راجع مصدر كل نقطة على حدة. لا تؤكد نقطة إذا لم تطابق إحداثياتها المرجع المذكور.';
          panel.appendChild(heading);
          anchors.forEach((anchor,index)=>{
            const label=document.createElement('label');
            const checkbox=document.createElement('input');
            checkbox.type='checkbox';
            checkbox.dataset.anchorIndex=String(index);
            const detail=document.createElement('span');
            const match=sourceCheck.matches[index];
            detail.textContent=' النقطة '+(index+1)+' — '+match.title+' ['+match.markerId+'] — '+match.region+
              ' / '+match.floor+' — minimap ('+anchor.minimap?.x+', '+anchor.minimap?.y+
              ') / world ('+anchor.world?.x+', '+anchor.world?.y+') — مطابق للفهرس المستورد';
            label.append(checkbox,detail);
            panel.appendChild(label);
          });
          const confirm=document.createElement('button');
          confirm.type='button';
          confirm.textContent='اعتماد النقاط المحددة للمراجعة';
          confirm.onclick=()=>{
            const checks=Array.from(panel.querySelectorAll('input[type="checkbox"]'));
            if(checks.length!==anchors.length||checks.some(input=>!input.checked)){
              overlay.querySelector('[data-world-status]').textContent='يجب مراجعة وتأكيد كل نقطة على حدة؛ لم يتم اعتماد المجموعة.';
              return;
            }
            reviewedWorldAnchors=anchors.map((anchor,index)=>({...anchor,provenance:{
              kind:'user_confirmed_reference',referenceId:ids[index],
              source:'imported_genshin_map_catalog',catalogMarkerId:sourceCheck.matches[index].markerId,
              sourceVerified:true,confirmedByUser:true,confirmedAtMs:Date.now()
            }}));
            stabilityButton.disabled=false;
            captureCalibrationButton.disabled=false;
            clearStabilityReview();
            overlay.querySelector('[data-world-status]').textContent='تم تأكيد مصادر النقاط '+anchors.length+' يدوياً. التقط ثلاث صور حديثة وحدد مواضع المراجع عليها قبل المعايرة.';
            confirm.disabled=true;
          };
          if(!isCalibrationSessionCurrent(sessionGenerationAtReviewStart))return;
          panel.appendChild(confirm);
          worldAnchorReview.appendChild(panel);
          overlay.querySelector('[data-world-status]').textContent='راجع كل مصدر ثم أكد جميع النقاط.';
        }catch(error){
          if(isCalibrationSessionCurrent(sessionGenerationAtReviewStart))
            overlay.querySelector('[data-world-status]').textContent=error?.message||'تعذرت مراجعة مصادر النقاط.';
        }finally{
          if(isCalibrationSessionCurrent(sessionGenerationAtReviewStart))reviewWorldAnchorsButton.disabled=false;
        }
      };
      calibrateWorldButton.onclick = () => {
        const status = overlay.querySelector('[data-world-status]');
        try {
          if(!reviewedWorldAnchors)throw new Error('راجع مصادر جميع النقاط وأكدها أولاً.');
          if(!stableSnapshotReview?.stable)throw new Error('افحص ثبات نقاط المعايرة عبر اللقطات المتتابعة أولاً.');
          const anchors = stableSnapshotReview.anchors;
          if(!Array.isArray(anchors)||anchors.length!==reviewedWorldAnchors.length)
            throw new Error('بيانات النقاط الملتقطة غير مكتملة؛ أعد فحص الاستقرار.');
          const identity = readTrackingIdentity();
          const transform = buildWorldTransform(anchors,identity,window.GameMindGenshinMinimapObservation);
          onWorldTransform(transform,anchors);
          status.textContent = 'نجحت المعايرة: ' + transform.anchorCount + ' نقاط؛ تغطية الخريطة X=' +
            (transform.geometry.maxX-transform.geometry.minX).toFixed(2) + ' وY=' +
            (transform.geometry.maxY-transform.geometry.minY).toFixed(2) + '؛ أكبر خطأ تحقق ' +
            transform.maxValidationResidual.toFixed(3) + ' من وحدات الإحداثيات المدخلة. لم يتم تفعيل الحركة.';
        } catch (error) {
          status.textContent = error && error.message ? error.message : 'تعذرت معايرة إحداثيات العالم.';
        }
      };

      confirmButton.onclick = async () => {
        const sessionGenerationAtConfirmationStart=calibrationSessionGeneration;
        const api = window.GameMindGenshinMinimapObservation;
        try {
          if (!latestTrackingResult || !minimapRect || typeof getFrameSnapshot !== 'function')
            throw new Error('أعد تحليل الخريطة قبل تأكيد المؤشر.');
          const identityGenerationAtConfirmationStart=mapIdentityGeneration;
          const currentSnapshot = await getFrameSnapshot();
          if(calibrationSessionClosed||sessionGenerationAtConfirmationStart!==calibrationSessionGeneration)
            throw new Error('أُغلقت نافذة المعايرة أثناء تأكيد المؤشر؛ أُهملت النتيجة المتأخرة.');
          if(identityGenerationAtConfirmationStart!==mapIdentityGeneration)
            throw new Error('تغيّرت هوية الخريطة أثناء التحقق؛ أُبطل تأكيد المؤشر.');
          const currentFrameTime = currentSnapshot && Number(currentSnapshot.capturedAtMs);
          const markerFrameTime = Number(trackedMarker && trackedMarker.latestFrameCapturedAtMs);
          const analyzedGenerationAvailable=latestTrackingResult.captureGenerationAvailable===true;
          const currentGenerationAvailable=currentSnapshot.captureGeneration!==undefined;
          if(analyzedGenerationAvailable!==currentGenerationAvailable||
            (analyzedGenerationAvailable&&(!Number.isSafeInteger(latestTrackingResult.captureGeneration)||
              latestTrackingResult.captureGeneration<0||currentSnapshot.captureGeneration!==latestTrackingResult.captureGeneration)))
            throw new Error('تغيّرت جلسة التقاط الشاشة منذ تحليل المؤشر؛ أعد التحليل قبل التأكيد.');
          if (!Number.isFinite(currentFrameTime) || !Number.isFinite(markerFrameTime) ||
              currentFrameTime !== markerFrameTime ||
              currentSnapshot.dataUrl !== latestTrackingResult.previewDataUrl)
            throw new Error('تغيّر إطار الشاشة منذ التحليل؛ أعد تحليل الخريطة قبل تأكيد المؤشر.');
          const identity = readTrackingIdentity();
          if (!sameTrackingIdentity(identity,trackingIdentitySnapshot))
            throw new Error('تغيّرت هوية الخريطة أو المنطقة أو الطابق منذ التحليل؛ أعد التحليل قبل التأكيد.');
          const confirmed = api.confirmTrackedPlayerMarker(trackedMarker,{userConfirmed:true});
          if (!confirmed.available) throw new Error(confirmed.reason);
          const observation = api.buildObservation({
            rect:minimapRect,
            playerMarker:confirmed.center,
            frameCapturedAtMs:markerFrameTime,
            mapId:identity.mapId,
            region:identity.region,
            floor:identity.floor,
            nowMs:currentFrameTime,
            maxAgeMs:1500
          });
          if (!observation.available) throw new Error(observation.reason || 'تعذر إنشاء الرصد.');
          const detectorContinuity=api.assessTrackedMarkerDetectorContinuity({
            tracking:latestTrackingResult.tracking,
            detectorCorroboration:latestTrackingResult.detectorCorroboration,
            maxDistance:0.012
          });
          const detectorCorroboration=Object.freeze({
            ...detectorContinuity,
            frameCapturedAtMs:latestTrackingResult.latestCapturedAtMs,
            captureGenerationAvailable:latestTrackingResult.captureGenerationAvailable===true,
            captureGeneration:latestTrackingResult.captureGenerationAvailable===true?latestTrackingResult.captureGeneration:null,
            selectedMarkerMatch:detectorContinuity.available===true&&
              detectorContinuity.selectedMarkerMatch===true&&
              detectorContinuity.frameCapturedAtMs===markerFrameTime&&
              latestTrackingResult.latestCapturedAtMs===markerFrameTime,
            reason:detectorContinuity.available===true
              ?'تطابق مسار المرشح المختار مع اتفاق الكاشفين في كل الإطارات؛ لا يثبت ذلك هوية اللاعب.'
              :detectorContinuity.reason
          });
          const orientationDiagnostics=latestTrackingResult?{
            frameCapturedAtMs:latestTrackingResult.latestCapturedAtMs,
            captureGenerationAvailable:latestTrackingResult.captureGenerationAvailable===true,
            captureGeneration:latestTrackingResult.captureGenerationAvailable===true
              ?latestTrackingResult.captureGeneration:null,
            frameCount:latestTrackingResult.frameCount,
            detectorCorroboration,
            brightOrientationSequence:latestTrackingResult.brightOrientationSequence,
            markerAxisRotationRelation:latestTrackingResult.markerAxisRotationRelation,
            markerShapeMotionRelation:latestTrackingResult.markerShapeMotionRelation,
            backgroundRotationSummary:latestTrackingResult.backgroundRotationSummary
          }:null;
          const playerIdentityAttestation=Object.freeze({
            status:'user_attested_candidate',
            confirmedBy:confirmed.confirmedBy,
            evidence:confirmed.identityEvidence,
            frameCapturedAtMs:markerFrameTime,
            captureGenerationAvailable:latestTrackingResult.captureGenerationAvailable===true,
            captureGeneration:latestTrackingResult.captureGenerationAvailable===true?latestTrackingResult.captureGeneration:null,
            mapIdentity:Object.freeze({...identity}),
            automatedVerification:false,
            playerIdentityVerified:false,
            canGuideMovement:false
          });
          onObservation({...observation,playerIdentityAttestation,orientationDiagnostics});
          confirmButton.disabled = true;
          showMessage('تم وضع علامة يدوية على المرشح كمؤشر محتمل للاعب وربط الرصد بهوية الخريطة والطابق. لم يتم التحقق آلياً من الهوية أو الاتجاه، ولم يُفعّل توجيه الحركة.');
        } catch (error) { showMessage(error.message || 'تعذر إنشاء الرصد.'); }
      };

      overlay.querySelector('[data-save]').onclick = () => {
        const saveSessionGeneration=calibrationSessionGeneration;
        const saveIdentity=readTrackingIdentity();
        const saveViewport=readCalibrationViewportSignature();
        const saveStillCurrent=()=>isCalibrationSessionCurrent(saveSessionGeneration)&&
          sameTrackingIdentity(saveIdentity,readTrackingIdentity())&&
          sameCalibrationViewport(saveViewport,readCalibrationViewportSignature());
        try {
          if(!saveStillCurrent())throw new Error('انتهت جلسة المعايرة أو تغيّرت هوية الخريطة/أبعاد الشاشة؛ افتح المعايرة وراجع البيانات مجدداً.');
          if(!saveIdentity.mapId||!saveIdentity.region||!saveIdentity.floor)
            throw new Error('أدخل معرّف الخريطة والمنطقة والطابق قبل الحفظ.');
          if (Object.keys(points).length !== STEPS.length) throw new Error('أكمل تحديد النقاط الاثنتي عشرة، بما فيها حدود الخريطة المصغّرة.');
          const calibration = buildCalibration(points, window.innerWidth / window.innerHeight, {
            mapId: saveIdentity.mapId, region: saveIdentity.region, floor: saveIdentity.floor
          }, (() => {
            const raw=overlay.querySelector('[data-health-bars-json]').value.trim();
            if(!raw)return [];
            let parsed;
            try{parsed=JSON.parse(raw);}catch(_){throw new Error('صيغة JSON لمناطق أشرطة الصحة غير صحيحة.');}
            if(!Array.isArray(parsed))throw new Error('مناطق أشرطة الصحة يجب أن تكون مصفوفة JSON.');
            return parsed;
          })(), {
            width:window.innerWidth,height:window.innerHeight,
            orientationType:window.screen?.orientation?.type||'',
            orientationAngle:Number.isFinite(window.screen?.orientation?.angle)
              ?window.screen.orientation.angle
              :(Number.isFinite(window.orientation)?window.orientation:null)
          }, (() => {
            const value=Number(overlay.querySelector('[data-center-exclusion-radius]').value);
            if(!Number.isFinite(value)||value<0.05||value>0.24)throw new Error('أدخل نصف قطر مركزي صالحاً بين 0.05 و0.24.');
            return value;
          })());
          if(!saveStillCurrent())throw new Error('تغيّرت جلسة المعايرة أو هوية الخريطة أثناء تجهيز البيانات؛ لم يتم الحفظ.');
          if (typeof validateCalibration === 'function' && !validateCalibration(calibration)) {
            throw new Error('فشل التحقق من بيانات المعايرة.');
          }
          if(!saveStillCurrent())throw new Error('تغيّرت هوية الخريطة أو أبعاد الشاشة قبل الحفظ؛ لم يتم حفظ بيانات قديمة.');
          localStorage.setItem(STORAGE_KEY, JSON.stringify(calibration));
          onSaved(calibration);
          showMessage('حُفظت معايرة الأزرار وحدود الخريطة المصغّرة. لم يتم تحديد مؤشر اللاعب أو تفعيل أي تحكم تلقائي.');
        } catch (error) { if(isCalibrationSessionCurrent(saveSessionGeneration))showMessage(error.message); }
      };
      renderStep();
      return true;
    }
    function load(context) {
      try {
        // A saved identity is never proof of the identity currently shown by the game.
        // Require an explicit, freshly confirmed identity and viewport from the caller.
        if(!context||!context.mapIdentity||!context.viewport)return null;
        const value = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
        if(!value|| (validateCalibration&&!validateCalibration(value)))return null;
        const compatibility=assessSavedCalibrationContext(value,context);
        return compatibility.compatible?value:null;
      } catch (_) { return null; }
    }
    function clear() { localStorage.removeItem(STORAGE_KEY); }
    return { open, close, load, clear };
  }

  return { STEPS, awaitWithTimeout, pointFromClient, pointFromContainedImage, normalizePointWithinRect, assessSavedCalibrationContext, sameCalibrationViewport, validateCalibrationImageBinding, validateCalibrationFrameDimensions, validateCalibrationRotationStability, buildCalibration, buildWorldTransform, createCalibrationUi };
});
