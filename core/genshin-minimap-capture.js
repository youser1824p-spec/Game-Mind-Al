'use strict';

(function(root,factory){
  const api=factory();
  if(typeof module==='object'&&module.exports)module.exports=api;
  if(root)root.GameMindGenshinMinimapCapture=api;
})(typeof globalThis!=='undefined'?globalThis:this,function(){
  function monotonicNowMs(){
    if(typeof performance!=='undefined'&&performance&&typeof performance.now==='function')
      return performance.now();
    return Date.now();
  }

  async function waitForNewSnapshot(getFrameSnapshot,afterTimestamp,{timeoutMs=4000,pollMs=100}={}){
    if(typeof getFrameSnapshot!=='function'||!Number.isFinite(afterTimestamp))
      throw new TypeError('مصدر الإطارات أو الطابع الزمني غير صالح.');
    if(!Number.isFinite(timeoutMs)||timeoutMs<1||timeoutMs>30000||
      !Number.isFinite(pollMs)||pollMs<1||pollMs>1000)
      throw new RangeError('مهلة انتظار الإطار أو فترة الاستطلاع خارج الحدود المسموحة.');
    const deadline=monotonicNowMs()+timeoutMs;
    while(monotonicNowMs()<deadline){
      const snapshot=await getFrameSnapshot();
      if(monotonicNowMs()>=deadline)break;
      if(snapshot&&typeof snapshot.dataUrl==='string'&&snapshot.dataUrl.startsWith('data:image/')&&
        Number.isFinite(snapshot.capturedAtMs)&&snapshot.capturedAtMs>afterTimestamp)return snapshot;
      const remaining=deadline-monotonicNowMs();
      if(remaining>0)await new Promise(resolve=>setTimeout(resolve,Math.min(pollMs,remaining)));
    }
    throw new Error('لم يصل إطار شاشة أحدث خلال المهلة.');
  }

  const activeSnapshotSources=new WeakSet();

  async function analyzeRecentFrames(options={}){
    const source=options&&options.getFrameSnapshot;
    if(typeof source!=='function')throw new TypeError('مصدر الإطارات غير صالح.');
    if(activeSnapshotSources.has(source))
      throw new Error('يوجد تحليل آخر يستخدم مصدر الإطارات نفسه؛ انتظر اكتماله لتجنب تداخل مجموعات الالتقاط.');
    activeSnapshotSources.add(source);
    try{return await analyzeRecentFramesUnlocked(options);}
    finally{activeSnapshotSources.delete(source);}
  }

  function minimapSegmentsCross(a,b,c,d,epsilon=1e-9){
    const orient=(p,q,r)=>(q.x-p.x)*(r.y-p.y)-(q.y-p.y)*(r.x-p.x);
    const on=(p,q,r)=>Math.min(p.x,q.x)-epsilon<=r.x&&r.x<=Math.max(p.x,q.x)+epsilon&&
      Math.min(p.y,q.y)-epsilon<=r.y&&r.y<=Math.max(p.y,q.y)+epsilon;
    const o1=orient(a,b,c),o2=orient(a,b,d),o3=orient(c,d,a),o4=orient(c,d,b);
    if(((o1>epsilon&&o2< -epsilon)||(o1< -epsilon&&o2>epsilon))&&
      ((o3>epsilon&&o4< -epsilon)||(o3< -epsilon&&o4>epsilon)))return true;
    return (Math.abs(o1)<=epsilon&&on(a,b,c))||(Math.abs(o2)<=epsilon&&on(a,b,d))||
      (Math.abs(o3)<=epsilon&&on(c,d,a))||(Math.abs(o4)<=epsilon&&on(c,d,b));
  }

  function isValidBrightCandidateDescriptor(candidate){
    const shape=candidate?.shapeDescriptor,color=candidate?.colorDescriptor;
    const chromaticity=color?.chromaticity;
    return candidate?.center&&Number.isFinite(candidate.center.x)&&Number.isFinite(candidate.center.y)&&
      candidate.center.x>=0&&candidate.center.x<=1&&candidate.center.y>=0&&candidate.center.y<=1&&
      shape?.version===1&&Number.isFinite(shape.compactness)&&shape.compactness>0&&shape.compactness<=1&&
      Number.isFinite(shape.normalizedWidth)&&shape.normalizedWidth>0&&shape.normalizedWidth<=1&&
      Number.isFinite(shape.normalizedHeight)&&shape.normalizedHeight>0&&shape.normalizedHeight<=1&&
      color?.version===1&&chromaticity&&
      Number.isFinite(chromaticity.r)&&Number.isFinite(chromaticity.g)&&Number.isFinite(chromaticity.b)&&
      chromaticity.r>=0&&chromaticity.r<=1&&chromaticity.g>=0&&chromaticity.g<=1&&
      chromaticity.b>=0&&chromaticity.b<=1&&
      Math.abs(chromaticity.r+chromaticity.g+chromaticity.b-1)<=0.015&&
      Number.isFinite(color.meanLuminance)&&color.meanLuminance>=0&&color.meanLuminance<=1;
  }

  function buildBrightCandidateReferenceSequences(frames,{maxDrift=0.025,maxFrameGapMs=750,ambiguityMargin=0.0005}={}){
    const reject=reason=>Object.freeze({available:false,ambiguous:true,sequences:Object.freeze([]),reason});
    if(!Array.isArray(frames)||frames.length<3||!Number.isFinite(maxDrift)||maxDrift<=0||
      !Number.isFinite(maxFrameGapMs)||maxFrameGapMs<=0||
      !Number.isFinite(ambiguityMargin)||ambiguityMargin<0||ambiguityMargin>=maxDrift)
      return reject('يلزم ثلاثة إطارات وحدود زمنية ومكانية صالحة لبناء مسارات المرشحين.');
    const first=frames[0]?.candidates;
    if(!Array.isArray(first)||first.length===0||first.some(candidate=>
      !isValidBrightCandidateDescriptor(candidate)))
      return reject('المرشحون الأوائل يفتقدون أوصاف الشكل أو اللون أو إحداثيات صالحة.');
    let previousTimestamp=-Infinity;
    for(const frame of frames){
      if(!Number.isFinite(frame?.capturedAtMs)||frame.capturedAtMs<=previousTimestamp||
        (previousTimestamp!==-Infinity&&frame.capturedAtMs-previousTimestamp>maxFrameGapMs))
        return reject('توقيت الإطارات غير متتابع أو توجد فجوة زمنية؛ رُفض بناء المسارات.');
      previousTimestamp=frame.capturedAtMs;
    }
    if(frames.some(frame=>frame.available!==true||frame.ambiguous===true||
      frame.truncated===true||frame.diagnostics?.truncated===true))
      return reject('مسح المرشحين غير متاح أو ملتبس أو مقتطع؛ لا يمكن اعتبار القائمة مجموعة كاملة أو بناء مسارات موثوقة.');
    const tracks=first.map((candidate,index)=>({id:'bright-candidate-'+(index+1),items:[candidate]}));
    for(let fi=1;fi<frames.length;fi++){
      const candidates=frames[fi]?.candidates;
      if(!Array.isArray(candidates)||candidates.length!==tracks.length||
        candidates.some(candidate=>!isValidBrightCandidateDescriptor(candidate)))
        return reject('تغير عدد المرشحين أو نقصت أوصافهم أو إحداثياتهم بين الإطارات؛ رُفض بناء المسارات.');
      const spatialDistances=tracks.map(track=>{
        const prior=track.items[track.items.length-1];
        return candidates.map(candidate=>Math.hypot(candidate.center.x-prior.center.x,
          candidate.center.y-prior.center.y));
      });
      const descriptorCosts=tracks.map(track=>{
        const prior=track.items[track.items.length-1];
        return candidates.map(candidate=>{
          const a=prior.colorDescriptor.chromaticity,b=candidate.colorDescriptor.chromaticity;
          const colorDelta=Math.hypot(a.r-b.r,a.g-b.g,a.b-b.b);
          const shapeDelta=Math.abs(prior.shapeDescriptor.compactness-candidate.shapeDescriptor.compactness)+
            Math.abs(prior.shapeDescriptor.normalizedWidth-candidate.shapeDescriptor.normalizedWidth)+
            Math.abs(prior.shapeDescriptor.normalizedHeight-candidate.shapeDescriptor.normalizedHeight);
          return colorDelta*0.05+shapeDelta*0.02;
        });
      });
      const costs=spatialDistances.map((row,trackIndex)=>row.map((distance,index)=>
        distance+descriptorCosts[trackIndex][index]));
      const bestCandidate=costs.map((row,trackIndex)=>{
        const ranked=row.map((cost,index)=>({cost,distance:spatialDistances[trackIndex][index],index}))
          .filter(x=>x.distance<=maxDrift).sort((a,b)=>a.cost-b.cost);
        if(!ranked.length||(ranked.length>1&&ranked[1].cost-ranked[0].cost<=ambiguityMargin))
          return null;
        return ranked[0].index;
      });
      if(bestCandidate.some(index=>index===null))
        return reject('لا يوجد مرشح أقرب وحيد لكل مسار؛ رُفضت المطابقة.');
      const bestTrack=candidates.map((_,candidateIndex)=>{
        const ranked=costs.map((row,trackIndex)=>({cost:row[candidateIndex],
          distance:spatialDistances[trackIndex][candidateIndex],trackIndex}))
          .filter(x=>x.distance<=maxDrift).sort((a,b)=>a.cost-b.cost);
        if(!ranked.length||(ranked.length>1&&ranked[1].cost-ranked[0].cost<=ambiguityMargin))
          return null;
        return ranked[0].trackIndex;
      });
      if(bestTrack.some(index=>index===null))
        return reject('لا يوجد مسار أقرب وحيد لكل مرشح؛ رُفضت المطابقة.');
      for(let trackIndex=0;trackIndex<tracks.length;trackIndex++){
        const candidateIndex=bestCandidate[trackIndex];
        if(bestTrack[candidateIndex]!==trackIndex)
          return reject('المطابقة المكانية ليست متبادلة بين المسار والمرشح؛ رُفضت المجموعة لتجنب تبديل الهوية.');
      }
      for(let firstTrack=0;firstTrack<tracks.length;firstTrack++){
        const firstPrevious=tracks[firstTrack].items[tracks[firstTrack].items.length-1].center;
        const firstNext=candidates[bestCandidate[firstTrack]].center;
        for(let secondTrack=firstTrack+1;secondTrack<tracks.length;secondTrack++){
          const secondPrevious=tracks[secondTrack].items[tracks[secondTrack].items.length-1].center;
          const secondNext=candidates[bestCandidate[secondTrack]].center;
          if(minimapSegmentsCross(firstPrevious,firstNext,secondPrevious,secondNext))
            return reject('تقاطع مساري مرشحين بين إطارين؛ لا يمكن ضمان استمرار الهوية عبر التقاطع.');
        }
      }
      if(new Set(bestCandidate).size!==candidates.length)
        return reject('تتنافس مسارات متعددة على المرشح نفسه أو ظهر مرشح غير مرتبط؛ رُفض الاختيار.');
      for(let trackIndex=0;trackIndex<tracks.length;trackIndex++)
        tracks[trackIndex].items.push(candidates[bestCandidate[trackIndex]]);
    }
    const sequences=tracks.map(track=>Object.freeze({id:track.id,frames:Object.freeze(
      track.items.map((candidate,index)=>Object.freeze({frameCapturedAtMs:frames[index].capturedAtMs,
        shapeDescriptor:candidate.shapeDescriptor,colorDescriptor:candidate.colorDescriptor}))
    )}));
    return Object.freeze({available:true,ambiguous:false,sequences:Object.freeze(sequences),
      playerIdentityVerified:false,canGuideMovement:false,
      reason:'تم تتبع جميع المرشحين بمطابقة مكانية متبادلة وحدود زمنية صارمة؛ لا يدل ذلك على هوية أيقونة اللاعب.'});
  }

  async function analyzeRecentFramesUnlocked({getFrameSnapshot,decodeImageData,rect,observationApi,minFrames=3,timeoutMs=4000,maxFrameGapMs=750}={}){
    if(typeof decodeImageData!=='function'||!observationApi||
      typeof observationApi.findBrightMarkerCandidates!=='function'||
      typeof observationApi.analyzeMarkerFrameSequence!=='function'||
      !rect||![rect.left,rect.top,rect.right,rect.bottom].every(Number.isFinite)||
      !Number.isFinite(maxFrameGapMs)||maxFrameGapMs<=0)
      throw new TypeError('مدخلات تحليل الخريطة المصغّرة غير مكتملة.');
    const frames=[];
    let lastCapturedDataUrl=null;
    let previous=-1;
    let captureGeneration=null;
    let captureGenerationMode=null;
    let restartCount=0;
    while(frames.length<minFrames){
      const snapshot=await waitForNewSnapshot(getFrameSnapshot,previous,{timeoutMs});
      const hasCaptureGeneration=snapshot.captureGeneration!==undefined;
      if(captureGenerationMode===null)captureGenerationMode=hasCaptureGeneration;
      if(captureGenerationMode!==hasCaptureGeneration||
        (hasCaptureGeneration&&(!Number.isSafeInteger(snapshot.captureGeneration)||snapshot.captureGeneration<0||
          (captureGeneration!==null&&snapshot.captureGeneration!==captureGeneration))))
        throw new Error('تغيّرت جلسة التقاط الشاشة أو فُقد معرّفها أثناء جمع الإطارات؛ أُلغيت المجموعة القديمة.');
      if(hasCaptureGeneration)captureGeneration=snapshot.captureGeneration;
      previous=snapshot.capturedAtMs;
      lastCapturedDataUrl=snapshot.dataUrl;
      const decodedImageData=await decodeImageData(snapshot.dataUrl);
      if(!decodedImageData||!Number.isInteger(decodedImageData.width)||decodedImageData.width<=0||
        !Number.isInteger(decodedImageData.height)||decodedImageData.height<=0||!decodedImageData.data||
        decodedImageData.data.length!==decodedImageData.width*decodedImageData.height*4)
        throw new Error('أبعاد صورة أحد الإطارات غير صالحة.');
      const imageData={width:decodedImageData.width,height:decodedImageData.height,
        data:decodedImageData.data};
      const detection=observationApi.findBrightMarkerCandidates(imageData,{rect});
      const chromaticDetection=typeof observationApi.findChromaticMarkerCandidates==='function'
        ?observationApi.findChromaticMarkerCandidates(imageData,{rect}):null;
      const prior=frames[frames.length-1];
      const gapDetected=prior&&snapshot.capturedAtMs-prior.capturedAtMs>maxFrameGapMs;
      const dimensionsChanged=prior&&(prior.imageWidth!==imageData.width||prior.imageHeight!==imageData.height);
      if(gapDetected||dimensionsChanged){
        restartCount++;
        if(restartCount>3)
          throw new Error(gapDetected
            ?'تكررت فجوات الإطارات؛ تعذر تكوين مجموعة حديثة متصلة بعد ثلاث محاولات.'
            :'تكرّر تغيّر أبعاد الصورة؛ تعذر تكوين مجموعة متجانسة بعد ثلاث محاولات.');
        frames.length=0;
      }
      frames.push({...detection,chromaticDetection,imageData,capturedAtMs:snapshot.capturedAtMs,
        imageWidth:imageData.width,imageHeight:imageData.height});
    }
    const dimensions=new Set(frames.map(frame=>frame.imageWidth+'x'+frame.imageHeight));
    if(dimensions.size!==1)
      throw new Error('تغيّر حجم إطارات الشاشة أثناء الالتقاط؛ أُلغيت المقارنة لتجنب إحداثيات غير متوافقة.');
    const latest=await getFrameSnapshot();
        if(captureGenerationMode!==null&&((latest?.captureGeneration!==undefined)!==captureGenerationMode||
      (captureGenerationMode&&latest.captureGeneration!==captureGeneration)))
      throw new Error('تغيّرت جلسة التقاط الشاشة أثناء التحليل؛ أُلغيت النتيجة القديمة.');
    if(!latest||typeof latest.dataUrl!=='string'||!latest.dataUrl.startsWith('data:image/')||
      !Number.isFinite(latest.capturedAtMs)||latest.capturedAtMs!==previous||
      latest.dataUrl!==lastCapturedDataUrl)
      throw new Error('وصل إطار أحدث أو تغيّر محتوى الإطار أثناء التحليل؛ أُلغيت النتيجة لتجنب خلط المعاينة بمجموعة الإطارات.');

    const backgroundMotion=typeof observationApi.estimateBackgroundTranslation==='function'
      ?frames.slice(1).map((frame,index)=>Object.freeze({
        fromFrame:index+1,toFrame:index+2,
        fromCapturedAtMs:frames[index].capturedAtMs,toCapturedAtMs:frame.capturedAtMs,
        ...observationApi.estimateBackgroundTranslation(frames[index].imageData,frame.imageData,{rect})
      }))
      :[];
    const backgroundRotation=typeof observationApi.estimateBackgroundRotation==='function'
      ?frames.slice(1).map((frame,index)=>Object.freeze({
        fromFrame:index+1,toFrame:index+2,
        fromCapturedAtMs:frames[index].capturedAtMs,toCapturedAtMs:frame.capturedAtMs,
        ...observationApi.estimateBackgroundRotation(frames[index].imageData,frame.imageData,{rect})
      }))
      :[];
    const backgroundScale=typeof observationApi.estimateBackgroundScale==='function'
      ?frames.slice(1).map((frame,index)=>Object.freeze({
        fromFrame:index+1,toFrame:index+2,
        fromCapturedAtMs:frames[index].capturedAtMs,toCapturedAtMs:frame.capturedAtMs,
        ...observationApi.estimateBackgroundScale(frames[index].imageData,frame.imageData,{rect})
      }))
      :[];
    for(const frame of frames)frame.imageData=null;
    const markerBackgroundMotion=typeof observationApi.assessMarkerMotionRelativeToBackground==='function'
      ?observationApi.assessMarkerMotionRelativeToBackground(frames.map(frame=>({
        capturedAtMs:frame.capturedAtMs,imageWidth:frame.imageWidth,imageHeight:frame.imageHeight,
        candidates:Array.isArray(frame.candidates)?frame.candidates:[]
      })),backgroundMotion.slice(-(Math.min(3,frames.length)-1)),{
        backgroundRotation:backgroundRotation.slice(-(Math.min(3,frames.length)-1)),
        backgroundScale:backgroundScale.slice(-(Math.min(3,frames.length)-1)),rect,
        minFrames:Math.min(3,frames.length),maxFrameGapMs
      })
      :{available:false,ambiguous:true,stable:false,cameraMotionSeparated:false,
        worldMotionVerified:false,canGuideMovement:false,
        reason:'تحليل حركة المؤشر نسبةً إلى الخلفية غير متاح.'};
    const tracking=observationApi.analyzeMarkerFrameSequence(frames,{nowCapturedAtMs:latest.capturedAtMs,minFrames,maxFrameGapMs});
    const chromaticScansComplete=frames.every(frame=>
      frame.chromaticDetection?.available===true&&frame.chromaticDetection?.ambiguous!==true&&
      frame.chromaticDetection?.truncated!==true&&frame.chromaticDetection?.diagnostics?.truncated!==true);
    const chromaticFrames=frames.map(frame=>({
      candidates:Array.isArray(frame.chromaticDetection?.candidates)?frame.chromaticDetection.candidates:[],
      capturedAtMs:frame.capturedAtMs,imageWidth:frame.imageWidth,imageHeight:frame.imageHeight
    }));
    const chromaticTracking=chromaticScansComplete&&typeof observationApi.analyzeChromaticCandidateSequence==='function'
      ?observationApi.analyzeChromaticCandidateSequence(chromaticFrames,{nowCapturedAtMs:latest.capturedAtMs,minFrames})
      :{available:false,ambiguous:true,stable:false,canGuideMovement:false,
        reason:'المسح الملون غير مكتمل أو ملتبس أو غير متاح؛ رُفض تتبع قائمته.'};
    const multiCandidateTracking=chromaticScansComplete&&typeof observationApi.analyzeChromaticCandidateSetAcrossFrames==='function'
      ?observationApi.analyzeChromaticCandidateSetAcrossFrames(chromaticFrames,{minFrames})
      :{available:false,ambiguous:true,tracks:[],canGuideMovement:false,
        reason:'المسح الملون غير مكتمل أو ملتبس أو غير متاح؛ رُفض تتبع مجموعاته.'};
    const detectorCorroboration=frames.map(frame=>observationApi.corroborateMinimapMarkerDetectors
      ?observationApi.corroborateMinimapMarkerDetectors({
        brightResult:frame,chromaticResult:frame.chromaticDetection,
        brightFrameCapturedAtMs:frame.capturedAtMs,chromaticFrameCapturedAtMs:frame.capturedAtMs
      })
      :{available:false,corroborated:false,playerIdentityVerified:false,canGuideMovement:false,
        reason:'المطابقة بين الكاشفين غير متاحة.'});
    const diagnostics=frames.map((frame,index)=>{
      const scanComplete=frame.available===true&&frame.ambiguous!==true&&
        frame.truncated!==true&&frame.diagnostics?.truncated!==true;
      return Object.freeze({
        frame:index+1,capturedAtMs:frame.capturedAtMs,available:frame.available===true,
        ambiguous:frame.ambiguous===true,truncated:frame.truncated===true||frame.diagnostics?.truncated===true,
        scanComplete,candidateCount:Array.isArray(frame.candidates)?frame.candidates.length:0,
        reason:typeof frame.reason==='string'?frame.reason:'لا يوجد سبب مسجل.',
        detector:frame.diagnostics||null
      });
    });
    const chromaticDiagnostics=frames.map((frame,index)=>{
      const detection=frame.chromaticDetection;
      const scanComplete=detection?.available===true&&detection.ambiguous!==true&&
        detection.truncated!==true&&detection.diagnostics?.truncated!==true;
      return Object.freeze({
        frame:index+1,capturedAtMs:frame.capturedAtMs,available:detection?.available===true,
        ambiguous:detection?.ambiguous===true,
        truncated:detection?.truncated===true||detection?.diagnostics?.truncated===true,
        scanComplete,candidateCount:Array.isArray(detection?.candidates)?detection.candidates.length:0,
        reason:detection?.reason||'كاشف الألوان غير متاح.',
        detector:detection?.diagnostics||null
      });
    });
    const candidateScansComplete=frames.every(frame=>
      frame.available===true&&frame.ambiguous!==true&&frame.truncated!==true&&
      frame.diagnostics?.truncated!==true);
    const markerReferenceFrames=candidateScansComplete&&tracking?.available===true&&tracking.stable===true&&
      frames.every(frame=>Array.isArray(frame.candidates)&&frame.candidates.length===1&&
        frame.candidates[0]?.shapeDescriptor?.version===1&&
        frame.candidates[0]?.colorDescriptor?.version===1)
      ?frames.map(frame=>Object.freeze({frameCapturedAtMs:frame.capturedAtMs,
        shapeDescriptor:Object.freeze({...frame.candidates[0].shapeDescriptor}),
        colorDescriptor:Object.freeze({...frame.candidates[0].colorDescriptor,
          chromaticity:Object.freeze({...frame.candidates[0].colorDescriptor.chromaticity})})})):[];
    const latestChromaticFrame=frames[frames.length-1];
    const latestChromaticScanComplete=latestChromaticFrame?.chromaticDetection?.available===true&&
      latestChromaticFrame.chromaticDetection.ambiguous!==true&&
      latestChromaticFrame.chromaticDetection.truncated!==true&&
      latestChromaticFrame.chromaticDetection.diagnostics?.truncated!==true;
    const latestBrightScanComplete=latestChromaticFrame?.available===true&&
      latestChromaticFrame.ambiguous!==true&&latestChromaticFrame.truncated!==true&&
      latestChromaticFrame.diagnostics?.truncated!==true;
    const latestChromaticCandidates=latestChromaticScanComplete&&Array.isArray(latestChromaticFrame.chromaticDetection.candidates)
      ?latestChromaticFrame.chromaticDetection.candidates.map((candidate,index)=>Object.freeze({
        index:index+1,center:Object.freeze({...candidate.center}),pixelArea:candidate.pixelArea,
        aspectRatio:candidate.aspectRatio,meanColor:Object.freeze({...candidate.meanColor})
      })): [];
    const latestBrightCandidates=latestBrightScanComplete&&Array.isArray(latestChromaticFrame.candidates)
      ?latestChromaticFrame.candidates.map((candidate,index)=>Object.freeze({
        index:index+1,center:Object.freeze({...candidate.center}),pixelArea:candidate.pixelArea,
        aspectRatio:candidate.aspectRatio,orientationAxisDegrees:candidate.orientationAxisDegrees,
        orientationAxisConfidence:candidate.orientationAxisConfidence,
        orientationAxisSkewness:candidate.orientationAxisSkewness,
        orientationPolarityHint:candidate.orientationPolarityHint,
        orientationPolarityConfidence:candidate.orientationPolarityConfidence,
        facingDirectionAvailable:false,orientationRequiresVisualReview:true
      })): [];
    const brightOrientationSequence=candidateScansComplete&&typeof observationApi.summarizeBrightMarkerOrientationAcrossFrames==='function'
      ?observationApi.summarizeBrightMarkerOrientationAcrossFrames(frames.map(frame=>({
        capturedAtMs:frame.capturedAtMs,
        candidates:Array.isArray(frame.candidates)?frame.candidates:[]
      })),{minFrames:Math.min(3,frames.length),maxFrameGapMs}):{
        available:false,ambiguous:true,stable:false,facingDirectionAvailable:false,
        playerIdentityVerified:false,canGuideMovement:false,
        reason:candidateScansComplete
          ?'تحليل ثبات قطبية المؤشر عبر الإطارات غير متاح.'
          :'المسح الساطع غير مكتمل أو ملتبس؛ رُفض تحليل اتجاه المحور.'
      };

    const markerAxisRotationRelation=candidateScansComplete&&typeof observationApi.compareMarkerAxisChangesWithBackgroundRotation==='function'
      ?observationApi.compareMarkerAxisChangesWithBackgroundRotation(frames.map(frame=>({
        capturedAtMs:frame.capturedAtMs,candidates:Array.isArray(frame.candidates)?frame.candidates:[]
      })),backgroundRotation.slice(-(Math.min(3,frames.length)-1)),{minFrames:Math.min(3,frames.length),maxFrameGapMs})
      :{available:false,ambiguous:true,stable:false,relation:'indeterminate',
        shapeAxisFacingAvailable:false,cameraRotationVerified:false,canGuideMovement:false,
        requiresVisualReview:true,reason:candidateScansComplete
          ?'مقارنة تغير محور الشكل بدوران الخلفية غير متاحة.'
          :'المسح الساطع غير مكتمل أو ملتبس؛ رُفضت مقارنة محور الشكل بدوران الخلفية.'};

    const markerShapeMotionRelation=typeof observationApi.compareMarkerShapeAxisWithRelativeMotion==='function'
      ?observationApi.compareMarkerShapeAxisWithRelativeMotion(brightOrientationSequence,markerBackgroundMotion)
      :{available:false,ambiguous:true,relation:'indeterminate',facingDirectionAvailable:false,
        canGuideMovement:false,requiresVisualReview:true,
        reason:'مقارنة محور شكل المؤشر بالحركة النسبية غير متاحة.'};

    const backgroundStability=typeof observationApi.assessBackgroundTransformStability==='function'
      ?observationApi.assessBackgroundTransformStability(backgroundMotion,backgroundScale,backgroundRotation)
      :Object.freeze({available:false,stable:false,canInferPlayerPosition:false,canGuideMovement:false,
        reason:'تقييم استقرار التحول الهندسي غير متاح.'});
    const rotationValues=backgroundRotation.filter(item=>item.available===true&&Number.isFinite(item.rotationDegrees)).map(item=>item.rotationDegrees).sort((a,b)=>a-b);
    const rotationComplete=backgroundRotation.length===frames.length-1&&rotationValues.length===backgroundRotation.length;
    const rotationMedian=rotationValues.length
      ?(rotationValues.length%2
        ?rotationValues[(rotationValues.length-1)/2]
        :(rotationValues[rotationValues.length/2-1]+rotationValues[rotationValues.length/2])/2)
      :null;
    const rotationAbsoluteDeviations=rotationMedian===null?[]:rotationValues
      .map(value=>Math.abs(value-rotationMedian)).sort((a,b)=>a-b);
    const rotationMad=rotationAbsoluteDeviations.length
      ?(rotationAbsoluteDeviations.length%2
        ?rotationAbsoluteDeviations[(rotationAbsoluteDeviations.length-1)/2]
        :(rotationAbsoluteDeviations[rotationAbsoluteDeviations.length/2-1]+rotationAbsoluteDeviations[rotationAbsoluteDeviations.length/2])/2)
      :null;
    const nonZeroRotationValues=rotationValues.filter(value=>Math.abs(value)>=0.25);
    const dominantDirection=nonZeroRotationValues.length
      ?Math.sign(nonZeroRotationValues.reduce((sum,value)=>sum+Math.sign(value),0)):0;
    const directionAgreement=nonZeroRotationValues.length&&dominantDirection
      ?nonZeroRotationValues.filter(value=>Math.sign(value)===dominantDirection).length/nonZeroRotationValues.length
      :null;
    const backgroundRotationSummary=Object.freeze({
      available:rotationComplete&&rotationValues.length>0,
      medianDegrees:rotationMedian===null?null:Number(rotationMedian.toFixed(2)),
      minDegrees:rotationValues.length?Math.min(...rotationValues):null,
      maxDegrees:rotationValues.length?Math.max(...rotationValues):null,
      medianAbsoluteDeviationDegrees:rotationMad===null?null:Number(rotationMad.toFixed(2)),
      dominantDirection:dominantDirection>0?'positive':dominantDirection<0?'negative':'unclear',
      directionAgreement:directionAgreement===null?null:Number(directionAgreement.toFixed(3)),
      directionConsistent:directionAgreement!==null&&directionAgreement>=0.67,
      pairCount:rotationValues.length,
      stable:rotationComplete&&backgroundStability.available===true&&backgroundStability.stable===true&&
        rotationMad!==null&&rotationMad<=1.25,
      backgroundRotationVerified:false,playerFacingDirectionAvailable:false,
      canInferPlayerPosition:false,canGuideMovement:false,
      reason:rotationComplete
        ?'ملخص إحصائي لدوران الخلفية بين الإطارات؛ الاتساق لا يثبت اتجاه مواجهة الشخصية.'
        :'تعذر تجميع دوران موثوق لكل أزواج الإطارات؛ توجد تقديرات مفقودة أو ملتبسة.'
    });
    const finalSnapshot=await getFrameSnapshot();
    if(captureGenerationMode!==null&&((finalSnapshot?.captureGeneration!==undefined)!==captureGenerationMode||
      (captureGenerationMode&&finalSnapshot.captureGeneration!==captureGeneration)))
      throw new Error('تغيّرت جلسة التقاط الشاشة أثناء التشخيص؛ أُلغيت النتيجة القديمة.');
    if(!finalSnapshot||typeof finalSnapshot.dataUrl!=='string'||!finalSnapshot.dataUrl.startsWith('data:image/')||
      !Number.isFinite(finalSnapshot.capturedAtMs)||finalSnapshot.capturedAtMs!==previous||
      finalSnapshot.dataUrl!==lastCapturedDataUrl)
      throw new Error('وصل إطار أحدث أو تغيّر محتوى الإطار أثناء حساب التشخيصات؛ أُلغيت النتيجة قبل اعتماد المعاينة.');
    return Object.freeze({tracking,chromaticTracking,multiCandidateTracking,captureGenerationAvailable:captureGenerationMode===true,captureGeneration:captureGenerationMode===true?captureGeneration:null,detectorCorroboration:Object.freeze(detectorCorroboration),backgroundMotion:Object.freeze(backgroundMotion),backgroundScale:Object.freeze(backgroundScale),backgroundRotation:Object.freeze(backgroundRotation),backgroundRotationSummary,backgroundStability,diagnostics,chromaticDiagnostics,
      chromaticFrameCandidates:Object.freeze(latestChromaticCandidates),
      candidateScansComplete,chromaticCandidateScansComplete:chromaticScansComplete,
      markerReferenceFrames:Object.freeze(markerReferenceFrames),
      markerReferenceCandidateSequences:buildBrightCandidateReferenceSequences(frames).sequences,
      brightFrameCandidates:Object.freeze(latestBrightCandidates),
      brightOrientationSequence:Object.freeze(brightOrientationSequence),
      markerBackgroundMotion:Object.freeze(markerBackgroundMotion),
      markerShapeMotionRelation:Object.freeze(markerShapeMotionRelation),
      markerAxisRotationRelation:Object.freeze(markerAxisRotationRelation),
      chromaticFrameCapturedAtMs:latestChromaticFrame?.capturedAtMs??null,
      previewDataUrl:finalSnapshot.dataUrl,latestCapturedAtMs:finalSnapshot.capturedAtMs,
      frameCount:frames.length,captureRestartCount:restartCount,canGuideMovement:false});
  }

  function decodeDataUrlToImageData(dataUrl){
    return new Promise((resolve,reject)=>{
      if(typeof Image==='undefined'||typeof document==='undefined'){reject(new Error('فك الصور يتطلب WebView.'));return;}
      const image=new Image();
      image.onload=()=>{
        try{
          const canvas=document.createElement('canvas');
          canvas.width=image.naturalWidth;canvas.height=image.naturalHeight;
          const context=canvas.getContext('2d',{willReadFrequently:true});
          if(!context)throw new Error('تعذر إنشاء مساحة تحليل الصورة.');
          context.drawImage(image,0,0);
          resolve(context.getImageData(0,0,canvas.width,canvas.height));
        }catch(error){reject(error);}
      };
      image.onerror=()=>reject(new Error('تعذر فك صورة إطار الشاشة.'));
      image.src=dataUrl;
    });
  }

  return {waitForNewSnapshot,analyzeRecentFrames,buildBrightCandidateReferenceSequences,decodeDataUrlToImageData};
});
