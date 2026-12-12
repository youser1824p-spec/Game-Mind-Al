'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {analyzeRecentFrames,waitForNewSnapshot,buildBrightCandidateReferenceSequences}=require('../core/genshin-minimap-capture');

function observationApi(){
  return {
    findBrightMarkerCandidates(_image,{rect}){
      assert.deepEqual(rect,{left:0.7,top:0.05,right:0.95,bottom:0.3});
      return {available:true,ambiguous:false,candidates:[{center:{x:0.82,y:0.17},shapeDescriptor:{"version":1,"compactness":0.7,"normalizedWidth":0.8,"normalizedHeight":0.9},colorDescriptor:{"version":1,"chromaticity":{"r":0.58,"g":0.25,"b":0.17},"meanLuminance":0.45}}],reason:'مرشح واحد',diagnostics:{componentsScanned:2,rejected:{tooSmall:1,tooLarge:0,shape:0,density:0},thresholds:{maxArea:90}}};
    },
    findChromaticMarkerCandidates(){
      return {available:true,ambiguous:false,candidates:[{
        center:{x:0.82,y:0.17},meanColor:{r:210,g:80,b:50},aspectRatio:1.2,pixelArea:12,density:0.75
      }],reason:'مرشح ملون',diagnostics:{componentsScanned:1}};
    },
    corroborateMinimapMarkerDetectors({brightResult,chromaticResult,brightFrameCapturedAtMs,chromaticFrameCapturedAtMs}){
      assert.equal(brightFrameCapturedAtMs,chromaticFrameCapturedAtMs);
      assert.equal(brightResult.candidates.length,1);
      assert.equal(chromaticResult.candidates.length,1);
      return {available:true,corroborated:true,frameCapturedAtMs:brightFrameCapturedAtMs,
        playerIdentityVerified:false,canGuideMovement:false};
    },
    analyzeChromaticCandidateSequence(frames,{nowCapturedAtMs,minFrames}){
      assert.equal(frames.length,minFrames);
      assert.deepEqual(frames.map(x=>x.capturedAtMs),[100,200,300]);
      assert.deepEqual(frames.map(x=>[x.imageWidth,x.imageHeight]),[[1,1],[1,1],[1,1]]);
      assert.equal(nowCapturedAtMs,300);
      return {available:true,stable:true,framesObserved:3,maxObservedColorDelta:2,maxObservedAspectDelta:0.1,
        iconTypeRecognized:false,playerIdentityVerified:false,canGuideMovement:false};
    },
    analyzeMarkerFrameSequence(frames,{nowCapturedAtMs,minFrames}){
      assert.equal(frames.length,minFrames);
      assert.deepEqual(frames.map(x=>x.capturedAtMs),[100,200,300]);
      assert.equal(nowCapturedAtMs,300);
      return {available:true,stable:true,ambiguous:false,center:{x:0.82,y:0.17},canGuideMovement:false};
    }
  };
}

test('captures three strictly newer frames and returns a preview without enabling movement',async()=>{
  const stamps=[100,200,300,300];
  const result=await analyzeRecentFrames({
    getFrameSnapshot:async()=>({dataUrl:'data:image/jpeg;base64,AA==',capturedAtMs:stamps.shift()}),
    decodeImageData:async()=>({width:1,height:1,data:new Uint8ClampedArray(4)}),
    rect:{left:0.7,top:0.05,right:0.95,bottom:0.3},
    observationApi:observationApi()
  });
  assert.equal(result.tracking.available,true);
  assert.equal(result.frameCount,3);
  assert.equal(result.markerReferenceFrames.length,3);
  assert.equal(result.markerReferenceFrames[0].shapeDescriptor.version,1);
  assert.equal(result.markerReferenceFrames[0].colorDescriptor.version,1);
  assert.equal(result.markerReferenceFrames[0].colorDescriptor.chromaticity.r,0.58);
  assert.equal(result.canGuideMovement,false);
  assert.equal(result.diagnostics.length,3);
  assert.equal(result.diagnostics[0].candidateCount,1);
  assert.equal(result.diagnostics[0].scanComplete,true);
  assert.equal(result.diagnostics[0].truncated,false);
  assert.equal(result.diagnostics[0].detector.rejected.tooSmall,1);
  assert.equal(result.diagnostics[0].reason,'مرشح واحد');
  assert.equal(result.chromaticDiagnostics.length,3);
  assert.equal(result.chromaticDiagnostics[0].candidateCount,2);
  assert.equal(result.chromaticDiagnostics[0].ambiguous,false);
  assert.equal(result.chromaticDiagnostics[0].scanComplete,true);
  assert.equal(result.chromaticDiagnostics[0].truncated,false);
  assert.equal(result.chromaticTracking.available,true);
  assert.equal(result.chromaticTracking.iconTypeRecognized,false);
  assert.equal(result.chromaticTracking.canGuideMovement,false);
  assert.equal(result.detectorCorroboration.length,3);
  assert.equal(result.detectorCorroboration[0].available,true);
  assert.equal(result.detectorCorroboration[0].frameCapturedAtMs,100);
  assert.equal(result.detectorCorroboration[2].playerIdentityVerified,false);
  assert.equal(result.previewDataUrl.startsWith('data:image/'),true);
  assert.equal(result.canGuideMovement,false);
});

test('tracks every bright candidate across frames and exports descriptors for unique reference matching',async()=>{
 const stamps=[100,200,300,300],shape={version:1,compactness:0.7,normalizedWidth:0.8,normalizedHeight:0.9},
  color={version:1,chromaticity:{r:0.2,g:0.3,b:0.5},meanLuminance:0.4};
 let frame=0;
 const api=observationApi();
 api.findBrightMarkerCandidates=()=>{
  frame++;
  return {available:true,ambiguous:false,candidates:[
   {center:{x:0.2+frame*0.001,y:0.2},shapeDescriptor:{...shape},colorDescriptor:{...color}},
   {center:{x:0.7+frame*0.001,y:0.7},shapeDescriptor:{...shape,compactness:0.55},colorDescriptor:{...color,chromaticity:{r:0.6,g:0.25,b:0.15}}}
  ]};
 };
 const result=await analyzeRecentFrames({
  getFrameSnapshot:async()=>({dataUrl:'data:image/jpeg;base64,AA==',capturedAtMs:stamps.shift()}),
  decodeImageData:async()=>({width:1,height:1,data:new Uint8ClampedArray(4)}),
  rect:{left:0.7,top:0.05,right:0.95,bottom:0.3},observationApi:api
 });
 assert.equal(result.markerReferenceCandidateSequences.length,2);
 assert.deepEqual(result.markerReferenceCandidateSequences.map(x=>x.id),['bright-candidate-1','bright-candidate-2']);
 assert.equal(result.markerReferenceCandidateSequences[0].frames.length,3);
 assert.equal(result.markerReferenceCandidateSequences[1].frames[2].colorDescriptor.version,1);
 assert.equal(result.markerReferenceCandidateSequences[1].frames[2].shapeDescriptor.compactness,0.55);
 assert.equal(result.canGuideMovement,false);
});

test('rejects non-mutual nearest-neighbor candidate assignments',async()=>{
 const stamps=[100,200,300,300],shape={version:1,compactness:0.7,normalizedWidth:0.8,normalizedHeight:0.9},
  color={version:1,chromaticity:{r:0.2,g:0.3,b:0.5},meanLuminance:0.4};
 let frame=0;
 const api=observationApi();
 api.findBrightMarkerCandidates=()=>{
  frame++;
  const xs=frame===1?[0.2,0.22]:frame===2?[0.205,0.24]:[0.21,0.245];
  return {available:true,ambiguous:false,candidates:xs.map((x,index)=>({
   center:{x,y:0.2},shapeDescriptor:{...shape},colorDescriptor:{...color,chromaticity:{...color.chromaticity}}
  }))};
 };
 api.corroborateMinimapMarkerDetectors=()=>({available:false,corroborated:false,playerIdentityVerified:false,canGuideMovement:false});
 const result=await analyzeRecentFrames({
  getFrameSnapshot:async()=>({dataUrl:'data:image/jpeg;base64,AA==',capturedAtMs:stamps.shift()}),
  decodeImageData:async()=>({width:1,height:1,data:new Uint8ClampedArray(4)}),
  rect:{left:0.7,top:0.05,right:0.95,bottom:0.3},observationApi:api
 });
 assert.deepEqual(result.markerReferenceCandidateSequences,[]);
 assert.equal(result.candidateScansComplete,false);
 assert.equal(result.diagnostics[0].scanComplete,false);
 assert.deepEqual(result.markerReferenceFrames,[]);
 assert.equal(result.canGuideMovement,false);
});

test('rejects non-normalized chromaticity descriptors before candidate matching',()=>{
 const frames=[0,1,2].map((index)=>({capturedAtMs:100+index*100,candidates:[{
  center:{x:0.2,y:0.2},
  shapeDescriptor:{version:1,compactness:0.7,normalizedWidth:0.8,normalizedHeight:0.9},
  colorDescriptor:{version:1,chromaticity:{r:0.2,g:0.3,b:0.3},meanLuminance:0.4}
 }]}));
 const result=buildBrightCandidateReferenceSequences(frames);
 assert.equal(result.available,false);
 assert.deepEqual(result.sequences,[]);
});

test('rejects malformed numeric marker descriptors before candidate matching',async()=>{
 const frames=[0,1,2].map((index)=>({capturedAtMs:100+index*100,candidates:[{
  center:{x:0.2,y:0.2},
  shapeDescriptor:{version:1,compactness:0.7,normalizedWidth:0.8,normalizedHeight:0.9},
  colorDescriptor:{version:1,chromaticity:{r:0.2,g:NaN,b:0.5},meanLuminance:0.4}
 }]}));
 const result=buildBrightCandidateReferenceSequences(frames);
 assert.equal(result.available,false);
 assert.deepEqual(result.sequences,[]);
});

test('rejects crossing candidate paths instead of silently swapping track identities',async()=>{
 const stamps=[100,200,300,300],shape={version:1,compactness:0.7,normalizedWidth:0.8,normalizedHeight:0.9},
  color={version:1,chromaticity:{r:0.2,g:0.3,b:0.5},meanLuminance:0.4};
 let frame=0;
 const api=observationApi();
 api.findBrightMarkerCandidates=()=>{
  frame++;
  const xs=frame===1?[0.2,0.22]:frame===2?[0.22,0.2]:[0.2,0.22];
  return {available:true,ambiguous:false,candidates:xs.map((x,index)=>({
   center:{x,y:0.2},shapeDescriptor:{...shape},
   colorDescriptor:{...color,chromaticity:index===0?{r:0.8,g:0.1,b:0.1}:{r:0.1,g:0.8,b:0.1}}
  }))};
 };
 api.corroborateMinimapMarkerDetectors=()=>({available:false,corroborated:false,playerIdentityVerified:false,canGuideMovement:false});
 const result=await analyzeRecentFrames({
  getFrameSnapshot:async()=>({dataUrl:'data:image/jpeg;base64,AA==',capturedAtMs:stamps.shift()}),
  decodeImageData:async()=>({width:1,height:1,data:new Uint8ClampedArray(4)}),
  rect:{left:0.7,top:0.05,right:0.95,bottom:0.3},observationApi:api
 });
 assert.deepEqual(result.markerReferenceCandidateSequences,[]);
 assert.equal(result.canGuideMovement,false);
});

test('rejects frame groups that cross capture binding generations',async()=>{
  const snapshots=[
    {dataUrl:'data:image/jpeg;base64,AA==',capturedAtMs:100,captureGeneration:7},
    {dataUrl:'data:image/jpeg;base64,AA==',capturedAtMs:200,captureGeneration:7},
    {dataUrl:'data:image/jpeg;base64,AA==',capturedAtMs:300,captureGeneration:8}
  ];
  await assert.rejects(()=>analyzeRecentFrames({
    getFrameSnapshot:async()=>snapshots.shift(),
    decodeImageData:async()=>({width:1,height:1,data:new Uint8ClampedArray(4)}),
    rect:{left:0.7,top:0.05,right:0.95,bottom:0.3},
    observationApi:observationApi()
  }),/تغيّرت جلسة التقاط الشاشة/);
});

test('rejects a capture generation change before publishing completed diagnostics',async()=>{
  const snapshots=[
    {dataUrl:'data:image/jpeg;base64,AA==',capturedAtMs:100,captureGeneration:11},
    {dataUrl:'data:image/jpeg;base64,AA==',capturedAtMs:200,captureGeneration:11},
    {dataUrl:'data:image/jpeg;base64,AA==',capturedAtMs:300,captureGeneration:11},
    {dataUrl:'data:image/jpeg;base64,AA==',capturedAtMs:300,captureGeneration:12}
  ];
  await assert.rejects(()=>analyzeRecentFrames({
    getFrameSnapshot:async()=>snapshots.shift(),
    decodeImageData:async()=>({width:1,height:1,data:new Uint8ClampedArray(4)}),
    rect:{left:0.7,top:0.05,right:0.95,bottom:0.3},
    observationApi:observationApi()
  }),/تغيّرت جلسة التقاط الشاشة/);
});

test('rejects duplicate timestamps instead of reusing a captured frame',async()=>{
  const stamps=[100,100,100,100,100];
  await assert.rejects(()=>analyzeRecentFrames({
    getFrameSnapshot:async()=>({dataUrl:'data:image/jpeg;base64,AA==',capturedAtMs:stamps.shift()}),
    decodeImageData:async()=>({width:1,height:1,data:new Uint8ClampedArray(4)}),
    rect:{left:0.7,top:0.05,right:0.95,bottom:0.3},
    observationApi:observationApi(),
    timeoutMs:5
  }),/إطار شاشة أحدث/);
});


test('restarts with a fresh consistent frame group after screen dimensions change',async()=>{
  const stamps=[100,200,300,400,500,600];
  const sizes=[[100,100],[100,100],[120,100],[120,100],[120,100],[120,100]];
  const observed={};
  const api={
    findBrightMarkerCandidates(){return {available:false,ambiguous:true,candidates:[],reason:'test'};},
    analyzeMarkerFrameSequence(frames){
      observed.timestamps=frames.map(frame=>frame.capturedAtMs);
      observed.dimensions=frames.map(frame=>[frame.imageWidth,frame.imageHeight]);
      return {available:false,ambiguous:true,stable:false,canGuideMovement:false,reason:'test'};
    }
  };
  const result=await analyzeRecentFrames({
    getFrameSnapshot:async()=>({dataUrl:'data:image/jpeg;base64,AA==',capturedAtMs:stamps.shift()}),
    decodeImageData:async()=>{const [width,height]=sizes.shift();return {width,height,data:new Uint8ClampedArray(width*height*4)};},
    rect:{left:0.7,top:0.05,right:0.95,bottom:0.3},
    observationApi:api
  });
  assert.equal(result.captureRestartCount,1);
  assert.deepEqual(observed.timestamps,[300,400,500]);
  assert.deepEqual(observed.dimensions,[[120,100],[120,100],[120,100]]);
  assert.equal(result.canGuideMovement,false);
});

test('restarts with a fresh frame group after a dropped-frame gap',async()=>{
  const stamps=[100,200,1200,1300,1400,1500];
  const observed={};
  const api={
    findBrightMarkerCandidates(){return {available:false,ambiguous:true,candidates:[],reason:'test'};},
    analyzeMarkerFrameSequence(frames){
      observed.timestamps=frames.map(frame=>frame.capturedAtMs);
      return {available:false,ambiguous:true,stable:false,canGuideMovement:false,reason:'test'};
    }
  };
  const result=await analyzeRecentFrames({
    getFrameSnapshot:async()=>({dataUrl:'data:image/jpeg;base64,AA==',capturedAtMs:stamps.shift()}),
    decodeImageData:async()=>({width:100,height:100,data:new Uint8ClampedArray(40000)}),
    rect:{left:0.7,top:0.05,right:0.95,bottom:0.3},
    observationApi:api,maxFrameGapMs:500
  });
  assert.equal(result.captureRestartCount,1);
  assert.deepEqual(observed.timestamps,[1200,1300,1400]);
  assert.equal(result.canGuideMovement,false);
});

test('returns per-frame diagnostics even when no stable marker can be tracked',async()=>{
  const stamps=[100,200,300,300];
  const api={
    findBrightMarkerCandidates(){return {available:false,ambiguous:true,candidates:[],reason:'لم يُعثر على مرشح.',diagnostics:{componentsScanned:4,rejected:{tooSmall:3,tooLarge:1,shape:0,density:0}}};},
    analyzeMarkerFrameSequence(){return {available:false,ambiguous:true,stable:false,reason:'لا يوجد مرشح ثابت.',canGuideMovement:false};}
  };
  const result=await analyzeRecentFrames({
    getFrameSnapshot:async()=>({dataUrl:'data:image/jpeg;base64,AA==',capturedAtMs:stamps.shift()}),
    decodeImageData:async()=>({width:1,height:1,data:new Uint8ClampedArray(4)}),
    rect:{left:0.7,top:0.05,right:0.95,bottom:0.3},
    observationApi:api
  });
  assert.equal(result.tracking.available,false);
  assert.equal(result.diagnostics.length,3);
  assert.equal(result.diagnostics[1].candidateCount,0);
  assert.equal(result.diagnostics[1].detector.rejected.tooLarge,1);
  assert.equal(result.canGuideMovement,false);
});


test('rejects a newer snapshot arriving after the analyzed frame group',async()=>{
  const stamps=[100,200,300,400];
  await assert.rejects(()=>analyzeRecentFrames({
    getFrameSnapshot:async()=>({dataUrl:'data:image/jpeg;base64,AA==',capturedAtMs:stamps.shift()}),
    decodeImageData:async()=>({width:1,height:1,data:new Uint8ClampedArray(4)}),
    rect:{left:0.7,top:0.05,right:0.95,bottom:0.3},
    observationApi:observationApi()
  }),/وصل إطار أحدث أو تغيّر محتوى الإطار/);
});

test('rejects changed snapshot content when timestamp is unchanged',async()=>{
  let call=0;
  await assert.rejects(()=>analyzeRecentFrames({
    getFrameSnapshot:async()=>{
      call++;
      return {dataUrl:call===4?'data:image/jpeg;base64,BB==':'data:image/jpeg;base64,AA==',
        capturedAtMs:call===4?300:[100,200,300][call-1]};
    },
    decodeImageData:async()=>({width:1,height:1,data:new Uint8ClampedArray(4)}),
    rect:{left:0.7,top:0.05,right:0.95,bottom:0.3},
    observationApi:observationApi()
  }),/وصل إطار أحدث أو تغيّر محتوى الإطار/);
});


test('rejects a newer snapshot that arrives while post-capture diagnostics are running',async()=>{
  const stamps=[100,200,300,300,400];
  const api=observationApi();
  const analyze=api.analyzeMarkerFrameSequence;
  api.analyzeMarkerFrameSequence=(...args)=>{
    const result=analyze(...args);
    return result;
  };
  await assert.rejects(()=>analyzeRecentFrames({
    getFrameSnapshot:async()=>({dataUrl:'data:image/jpeg;base64,AA==',capturedAtMs:stamps.shift()}),
    decodeImageData:async()=>({width:1,height:1,data:new Uint8ClampedArray(4)}),
    rect:{left:0.7,top:0.05,right:0.95,bottom:0.3},
    observationApi:api
  }),/وصل إطار أحدث أو تغيّر محتوى الإطار أثناء حساب التشخيصات/);
});

test('isolates concurrent analyses that share the same snapshot source',async()=>{
  let releaseDecode;
  let decodeStarted;
  const started=new Promise(resolve=>{decodeStarted=resolve;});
  const blockedDecode=new Promise(resolve=>{releaseDecode=resolve;});
  const stamps=[100,200,300,300];
  const getFrameSnapshot=async()=>({dataUrl:'data:image/jpeg;base64,AA==',
    capturedAtMs:stamps.shift()});
  const first=analyzeRecentFrames({
    getFrameSnapshot,
    decodeImageData:async()=>{decodeStarted();await blockedDecode;return {width:1,height:1,data:new Uint8ClampedArray(4)};},
    rect:{left:0.7,top:0.05,right:0.95,bottom:0.3},
    observationApi:observationApi(),timeoutMs:100
  });
  await started;
  await assert.rejects(()=>analyzeRecentFrames({
    getFrameSnapshot,
    decodeImageData:async()=>({width:1,height:1,data:new Uint8ClampedArray(4)}),
    rect:{left:0.7,top:0.05,right:0.95,bottom:0.3},
    observationApi:observationApi()
  }),/يوجد تحليل آخر يستخدم مصدر الإطارات نفسه/);
  releaseDecode();
  const result=await first;
  assert.equal(result.frameCount,3);
  assert.equal(result.canGuideMovement,false);
});

test('copies each decoded pixel buffer before the decoder can reuse or mutate it',async()=>{
  const stamps=[100,200,300,300];
  const sharedPixels=new Uint8ClampedArray([0,0,0,255]);
  const observed=[];
  const api={
    findBrightMarkerCandidates(imageData){
      observed.push({buffer:imageData.data,firstPixel:imageData.data[0]});
      return {available:false,ambiguous:true,candidates:[],reason:'test'};
    },
    analyzeMarkerFrameSequence(){return {available:false,ambiguous:true,stable:false,canGuideMovement:false};}
  };
  const result=await analyzeRecentFrames({
    getFrameSnapshot:async()=>({dataUrl:'data:image/jpeg;base64,AA==',capturedAtMs:stamps.shift()}),
    decodeImageData:async()=>{
      sharedPixels[0]+=10;
      return {width:1,height:1,data:sharedPixels};
    },
    rect:{left:0.7,top:0.05,right:0.95,bottom:0.3},
    observationApi:api
  });
  assert.deepEqual(observed.map(item=>item.firstPixel),[10,20,30]);
  assert.notEqual(observed[0].buffer,observed[1].buffer);
  assert.notEqual(observed[1].buffer,observed[2].buffer);
  assert.equal(result.canGuideMovement,false);
});


test('rejects overlapping analyses that share the same frame snapshot source',async()=>{
  let releaseFirst;
  let callCount=0;
  const stamps=[200,300,300];
  const getFrameSnapshot=()=>{
    callCount++;
    if(callCount===1)return new Promise(resolve=>{releaseFirst=()=>resolve({dataUrl:'data:image/jpeg;base64,AA==',capturedAtMs:100});});
    return Promise.resolve({dataUrl:'data:image/jpeg;base64,AA==',capturedAtMs:stamps.shift()});
  };
  const options={getFrameSnapshot,
    decodeImageData:async()=>({width:1,height:1,data:new Uint8ClampedArray(4)}),
    rect:{left:0.7,top:0.05,right:0.95,bottom:0.3},observationApi:observationApi()};
  const first=analyzeRecentFrames(options);
  await assert.rejects(()=>analyzeRecentFrames(options),/يوجد تحليل آخر يستخدم مصدر الإطارات نفسه/);
  releaseFirst();
  const result=await first;
  assert.equal(result.frameCount,3);
  assert.equal(result.canGuideMovement,false);
});


test('rejects exact nearest-neighbor ties even when ambiguity margin is zero',()=>{
 const frames=[100,200,300].map(capturedAtMs=>({capturedAtMs,candidates:[0.5,0.5].map(x=>({
  center:{x,y:0.5},
  shapeDescriptor:{version:1,compactness:0.7,normalizedWidth:0.8,normalizedHeight:0.9},
  colorDescriptor:{version:1,chromaticity:{r:0.2,g:0.3,b:0.5},meanLuminance:0.4}
 }))}));
 const result=buildBrightCandidateReferenceSequences(frames,{ambiguityMargin:0});
 assert.equal(result.available,false);
 assert.deepEqual(result.sequences,[]);
 assert.match(result.reason,/أقرب وحيد/);
});


test('rejects truncated bright-candidate scans before exporting reference tracks',async()=>{
 const stamps=[100,200,300,300];
 const api=observationApi();
 api.findBrightMarkerCandidates=()=>({
  available:true,ambiguous:true,candidates:[{
   center:{x:0.82,y:0.17},
   shapeDescriptor:{version:1,compactness:0.7,normalizedWidth:0.8,normalizedHeight:0.9},
   colorDescriptor:{version:1,chromaticity:{r:0.58,g:0.25,b:0.17},meanLuminance:0.45}
  }],
  diagnostics:{truncated:true}
 });
 const result=await analyzeRecentFrames({
  getFrameSnapshot:async()=>({dataUrl:'data:image/jpeg;base64,AA==',capturedAtMs:stamps.shift()}),
  decodeImageData:async()=>({width:1,height:1,data:new Uint8ClampedArray(4)}),
  rect:{left:0.7,top:0.05,right:0.95,bottom:0.3},observationApi:api
 });
 assert.deepEqual(result.markerReferenceCandidateSequences,[]);
 assert.deepEqual(result.brightFrameCandidates,[]);
 assert.equal(result.canGuideMovement,false);
});


test('rejects ambiguous candidate scans even when the detector did not mark truncation',async()=>{
 const stamps=[100,200,300,300];
 const api=observationApi();
 let orientationCalls=0;
 api.summarizeBrightMarkerOrientationAcrossFrames=()=>{orientationCalls++;return {available:true,stable:true};};
 api.compareMarkerAxisChangesWithBackgroundRotation=()=>{orientationCalls++;return {available:true,stable:true};};
 api.findBrightMarkerCandidates=()=>{
  const base=observationApi().findBrightMarkerCandidates(null,{rect:{left:0.7,top:0.05,right:0.95,bottom:0.3}});
  return {...base,ambiguous:true,diagnostics:{...base.diagnostics,truncated:false}};
 };
 const result=await analyzeRecentFrames({
  getFrameSnapshot:async()=>({dataUrl:'data:image/jpeg;base64,AA==',capturedAtMs:stamps.shift()}),
  decodeImageData:async()=>({width:1,height:1,data:new Uint8ClampedArray(4)}),
  rect:{left:0.7,top:0.05,right:0.95,bottom:0.3},observationApi:api
 });
 assert.equal(result.candidateScansComplete,false);
 assert.equal(orientationCalls,0);
 assert.equal(result.brightOrientationSequence.available,false);
 assert.equal(result.markerAxisRotationRelation.available,false);
 assert.match(result.brightOrientationSequence.reason,/غير مكتمل أو ملتبس/);
 assert.deepEqual(result.brightFrameCandidates,[]);
 assert.deepEqual(result.markerReferenceFrames,[]);
 assert.deepEqual(result.markerReferenceCandidateSequences,[]);
 assert.equal(result.canGuideMovement,false);
});


test('does not track chromatic candidates from truncated scans',async()=>{
 const stamps=[100,200,300,300];
 const api=observationApi();
 api.findChromaticMarkerCandidates=()=>({
  available:true,ambiguous:true,candidates:[{
   center:{x:0.82,y:0.17},meanColor:{r:210,g:80,b:50},aspectRatio:1.2,pixelArea:12
  }],diagnostics:{truncated:true}
 });
 const result=await analyzeRecentFrames({
  getFrameSnapshot:async()=>({dataUrl:'data:image/jpeg;base64,AA==',capturedAtMs:stamps.shift()}),
  decodeImageData:async()=>({width:1,height:1,data:new Uint8ClampedArray(4)}),
  rect:{left:0.7,top:0.05,right:0.95,bottom:0.3},observationApi:api
 });
 assert.equal(result.chromaticCandidateScansComplete,false);
 assert.equal(result.chromaticDiagnostics[0].scanComplete,false);
 assert.equal(result.chromaticDiagnostics[0].truncated,true);
 assert.deepEqual(result.chromaticFrameCandidates,[]);
 assert.equal(result.chromaticTracking.available,false);
 assert.equal(result.multiCandidateTracking.available,false);
 assert.equal(result.canGuideMovement,false);
});

test('reuses decoded pixel buffers across minimap detectors without copying them',async()=>{
  const stamps=[100,200,300,300],decodedBuffers=[],brightBuffers=[],chromaticBuffers=[];
  let currentBuffer=null;
  const api=observationApi();
  api.findBrightMarkerCandidates=imageData=>{
    currentBuffer=imageData.data;
    brightBuffers.push(imageData.data);
    return {available:false,ambiguous:true,candidates:[],reason:'test'};
  };
  api.findChromaticMarkerCandidates=imageData=>{
    assert.strictEqual(imageData.data,currentBuffer);
    chromaticBuffers.push(imageData.data);
    return {available:false,ambiguous:true,candidates:[],reason:'test'};
  };
  await analyzeRecentFrames({
    getFrameSnapshot:async()=>({dataUrl:'data:image/jpeg;base64,AA==',capturedAtMs:stamps.shift()}),
    decodeImageData:async()=>{
      const data=new Uint8ClampedArray(4);
      decodedBuffers.push(data);
      return {width:1,height:1,data};
    },
    rect:{left:0.7,top:0.05,right:0.95,bottom:0.3},
    observationApi:api
  });
  assert.equal(brightBuffers.length,3);
  assert.equal(chromaticBuffers.length,3);
  assert.deepEqual(brightBuffers,decodedBuffers);
  assert.deepEqual(chromaticBuffers,decodedBuffers);
  for(let index=0;index<3;index++)assert.strictEqual(brightBuffers[index],chromaticBuffers[index]);
});

test('releases decoded frame buffers and older data URLs after background analysis',async()=>{
 const stamps=[100,200,300,300,300],frameUrls=[
  'data:image/jpeg;base64,AA==','data:image/jpeg;base64,BB==','data:image/jpeg;base64,CC=='
 ];
 let snapshotIndex=0;
 const api=observationApi();
 let observedFrames=null;
 const analyze=api.analyzeMarkerFrameSequence;
 api.analyzeMarkerFrameSequence=(frames,options)=>{
  observedFrames=frames;
  return analyze(frames,options);
 };
 const result=await analyzeRecentFrames({
  getFrameSnapshot:async()=>{
   const capturedAtMs=stamps.shift();
   const dataUrl=frameUrls[Math.min(snapshotIndex,frameUrls.length-1)];
   snapshotIndex++;
   return {dataUrl,capturedAtMs};
  },
  decodeImageData:async()=>({width:1,height:1,data:new Uint8ClampedArray(4)}),
  rect:{left:0.7,top:0.05,right:0.95,bottom:0.3},observationApi:api
 });
 assert.equal(observedFrames.length,3);
 for(const frame of observedFrames){
  assert.equal(frame.imageData,null);
  assert.equal(Object.hasOwn(frame,'dataUrl'),false);
 }
 assert.equal(result.previewDataUrl,'data:image/jpeg;base64,CC==');
});


test('validates minimap frame wait timing bounds', async () => {
  const getter = async () => null;
  await assert.rejects(() => waitForNewSnapshot(getter, 10, {timeoutMs:0}), RangeError);
  await assert.rejects(() => waitForNewSnapshot(getter, 10, {timeoutMs:4000,pollMs:0}), RangeError);
  await assert.rejects(() => waitForNewSnapshot(getter, 10, {timeoutMs:30001}), RangeError);
});

test('does not accept a frame returned after the monotonic wait deadline', async () => {
  await assert.rejects(() => waitForNewSnapshot(async () => {
    await new Promise(resolve => setTimeout(resolve, 15));
    return {dataUrl:'data:image/jpeg;base64,AA==',capturedAtMs:20};
  }, 10, {timeoutMs:5,pollMs:1}), /لم يصل إطار شاشة أحدث/);
});

test('accepts only a newer captured frame within the wait deadline', async () => {
  const result = await waitForNewSnapshot(async () => ({
    dataUrl:'data:image/jpeg;base64,AA==',capturedAtMs:21
  }), 20, {timeoutMs:100,pollMs:5});
  assert.equal(result.capturedAtMs,21);
});
