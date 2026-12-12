'use strict';

(function(root,factory){
  const api=factory();
  if(typeof module==='object'&&module.exports)module.exports=api;
  if(root)root.GameMindGenshinMinimapObservation=api;
})(typeof globalThis!=='undefined'?globalThis:this,function(){
  const VERSION=1;

  function point(value,label){
    if(!value||!Number.isFinite(value.x)||!Number.isFinite(value.y)||
      value.x<0||value.x>1||value.y<0||value.y>1){
      throw new TypeError(label+' غير صالحة؛ يجب أن تكون داخل الصورة.');
    }
    return {x:value.x,y:value.y};
  }

  function rectangle(topLeft,bottomRight){
    const a=point(topLeft,'النقطة العلوية اليسرى');
    const b=point(bottomRight,'النقطة السفلية اليمنى');
    if(b.x-a.x<0.04||b.y-a.y<0.04){
      throw new RangeError('منطقة الخريطة المصغرة صغيرة جداً أو معكوسة.');
    }
    return Object.freeze({left:a.x,top:a.y,right:b.x,bottom:b.y});
  }

  function contains(rect,p){
    return !!rect&&p.x>=rect.left&&p.x<=rect.right&&p.y>=rect.top&&p.y<=rect.bottom;
  }

  function buildObservation({rect,playerMarker,frameCapturedAtMs,mapId,region,floor,nowMs,maxAgeMs=1500}={}){
    const reject=reason=>({available:false,worldPositionVerified:false,canGuideMovement:false,reason});
    if(!rect||![rect.left,rect.top,rect.right,rect.bottom].every(Number.isFinite)||
      rect.left<0||rect.top<0||rect.right>1||rect.bottom>1||
      rect.right-rect.left<0.04||rect.bottom-rect.top<0.04)return reject('معايرة إطار الخريطة المصغرة غير صالحة');
    let marker;
    try{marker=point(playerMarker,'مركز مؤشر اللاعب');}catch(error){return reject(error.message);}
    if(!contains(rect,marker))return reject('مؤشر اللاعب المحدد يقع خارج إطار الخريطة المصغرة');
    if(!Number.isFinite(frameCapturedAtMs)||!Number.isFinite(nowMs)||
      frameCapturedAtMs<=0||nowMs<frameCapturedAtMs||nowMs-frameCapturedAtMs>maxAgeMs){
      return reject('إطار الخريطة المصغرة قديم أو توقيته غير صالح');
    }
    const hasMapMetadata=mapId!==undefined||region!==undefined||floor!==undefined;
    if(hasMapMetadata&&(typeof mapId!=='string'||!mapId.trim()||typeof region!=='string'||!region.trim()||typeof floor!=='string'||!floor.trim()))
      return reject('بيانات الخريطة والمنطقة والطابق يجب أن تكون مكتملة وصريحة.');
    const local={
      x:(marker.x-rect.left)/(rect.right-rect.left),
      y:(marker.y-rect.top)/(rect.bottom-rect.top)
    };
    return Object.freeze({
      available:true,
      source:'manually_calibrated_minimap_pixels',
      frameCapturedAtMs,
      minimapRect:Object.freeze({...rect}),
      playerMarker:Object.freeze({...marker}),
      minimapRelativePoint:Object.freeze(local),
      ...(hasMapMetadata?{mapId:mapId.trim(),region:region.trim(),floor:floor.trim()}:{}),
      worldPositionVerified:false,
      canGuideMovement:false,
      reason:'تم تحديد موضع المؤشر داخل صورة الخريطة المصغرة فقط؛ يلزم تحويل جغرافي مستقل قبل استخدام إحداثيات العالم.'
    });
  }



  function findBrightMarkerCandidates(imageData,{rect,minArea=3,maxArea=90,brightness=205,maxColorSpread=48,minAlpha=181,minDensity=0.12,maxCandidates=20}={}){
    if(!imageData||!Number.isInteger(imageData.width)||!Number.isInteger(imageData.height)||
      imageData.width<1||imageData.height<1||!imageData.data||
      imageData.data.length!==imageData.width*imageData.height*4||
      !rect||![rect.left,rect.top,rect.right,rect.bottom].every(Number.isFinite)||
      rect.left<0||rect.top<0||rect.right>1||rect.bottom>1||
      rect.right<=rect.left||rect.bottom<=rect.top||
      !Number.isInteger(minArea)||!Number.isInteger(maxArea)||minArea<1||maxArea<minArea||
      !Number.isFinite(brightness)||brightness<0||brightness>255||
      !Number.isFinite(maxColorSpread)||maxColorSpread<0||maxColorSpread>255||
      !Number.isFinite(minAlpha)||minAlpha<0||minAlpha>255||
      !Number.isFinite(minDensity)||minDensity<0||minDensity>1||
      !Number.isInteger(maxCandidates)||maxCandidates<1) {
      return {available:false,ambiguous:true,candidates:[],reason:'بيانات صورة الخريطة أو حدودها غير صالحة.'};
    }
    const left=Math.max(0,Math.floor(rect.left*imageData.width));
    const top=Math.max(0,Math.floor(rect.top*imageData.height));
    const right=Math.min(imageData.width,Math.ceil(rect.right*imageData.width));
    const bottom=Math.min(imageData.height,Math.ceil(rect.bottom*imageData.height));
    const width=right-left,height=bottom-top;
    if(width<8||height<8)return {available:false,ambiguous:true,candidates:[],reason:'منطقة الخريطة المصغرة صغيرة جداً للتحليل.'};
    const seen=new Uint8Array(width*height),data=imageData.data,candidates=[];
    const diagnostics={regionPixels:width*height,componentsScanned:0,rejected:{tooSmall:0,tooLarge:0,shape:0,density:0},truncated:false,thresholds:{minArea,maxArea,brightness,maxColorSpread,minAlpha,minDensity,maxCandidates}};
    const isBright=(x,y)=>{
      const i=((top+y)*imageData.width+left+x)*4;
      const r=data[i],g=data[i+1],b=data[i+2],a=data[i+3];
      return a>=minAlpha&&r>=brightness&&g>=brightness&&b>=brightness&&Math.max(r,g,b)-Math.min(r,g,b)<=maxColorSpread;
    };
    for(let sy=0;sy<height&&candidates.length<maxCandidates+1;sy++){
      for(let sx=0;sx<width&&candidates.length<maxCandidates+1;sx++){
        const start=sy*width+sx;
        if(seen[start]||!isBright(sx,sy))continue;
        const queue=[start];seen[start]=1;diagnostics.componentsScanned++;let head=0,minX=sx,maxX=sx,minY=sy,maxY=sy,count=0,perimeter=0,sumX=0,sumY=0,sumXX=0,sumYY=0,sumXY=0,sumR=0,sumG=0,sumB=0;
        while(head<queue.length){
          const index=queue[head++],x=index%width,y=Math.floor(index/width);
          const colorIndex=((top+y)*imageData.width+left+x)*4;
          count++;sumX+=x;sumY+=y;sumXX+=x*x;sumYY+=y*y;sumXY+=x*y;
          sumR+=data[colorIndex];sumG+=data[colorIndex+1];sumB+=data[colorIndex+2];
          for(const [bx,by] of [[0,-1],[1,0],[0,1],[-1,0]])
            if(x+bx<0||y+by<0||x+bx>=width||y+by>=height||!isBright(x+bx,y+by))perimeter++;
          minX=Math.min(minX,x);maxX=Math.max(maxX,x);minY=Math.min(minY,y);maxY=Math.max(maxY,y);
          for(let dy=-1;dy<=1;dy++)for(let dx=-1;dx<=1;dx++){
            if(!dx&&!dy)continue;
            const nx=x+dx,ny=y+dy;
            if(nx<0||ny<0||nx>=width||ny>=height)continue;
            const ni=ny*width+nx;
            if(!seen[ni]&&isBright(nx,ny)){seen[ni]=1;queue.push(ni);}
          }
        }
        if(count<minArea){diagnostics.rejected.tooSmall++;continue;}
        if(count>maxArea){diagnostics.rejected.tooLarge++;continue;}
        const boxW=maxX-minX+1,boxH=maxY-minY+1,ratio=boxW/boxH;
        const density=count/(boxW*boxH);
        if(ratio<0.45||ratio>2.2){diagnostics.rejected.shape++;continue;}
        if(density<minDensity){diagnostics.rejected.density++;continue;}
        const meanX=sumX/count,meanY=sumY/count;
        const covarianceXX=sumXX/count-meanX*meanX;
        const covarianceYY=sumYY/count-meanY*meanY;
        const covarianceXY=sumXY/count-meanX*meanY;
        const axisRadians=0.5*Math.atan2(2*covarianceXY,covarianceXX-covarianceYY);
        const eigenSpread=Math.hypot(covarianceXX-covarianceYY,2*covarianceXY);
        const totalSpread=covarianceXX+covarianceYY;
        const axisConfidence=totalSpread>1e-9?eigenSpread/totalSpread:0;
        const orientationAxisDegrees=Number((((axisRadians*180/Math.PI)%180)+180)%180).toFixed(2);
        const axisCos=Math.cos(axisRadians),axisSin=Math.sin(axisRadians);
        let projectionThirdMoment=0;
        for(const pixelIndex of queue){
          const px=pixelIndex%width,py=Math.floor(pixelIndex/width);
          const projection=(px-meanX)*axisCos+(py-meanY)*axisSin;
          projectionThirdMoment+=projection*projection*projection;
        }
        const axisVariance=(covarianceXX*axisCos*axisCos+
          2*covarianceXY*axisCos*axisSin+covarianceYY*axisSin*axisSin);
        const axisSkewness=axisVariance>1e-9
          ?(projectionThirdMoment/count)/Math.pow(axisVariance,1.5):0;
        const polarityHint=Math.abs(axisSkewness)>=0.35
          ?(axisSkewness>0?'positive_axis':'negative_axis'):'indeterminate';
        const meanColor={r:Math.round(sumR/count),g:Math.round(sumG/count),b:Math.round(sumB/count)};
        const colorTotal=meanColor.r+meanColor.g+meanColor.b;
        const colorDescriptor=Object.freeze({version:1,
          chromaticity:Object.freeze({r:Number((colorTotal?meanColor.r/colorTotal:0).toFixed(4)),
            g:Number((colorTotal?meanColor.g/colorTotal:0).toFixed(4)),
            b:Number((colorTotal?meanColor.b/colorTotal:0).toFixed(4))}),
          meanLuminance:Number(((0.2126*meanColor.r+0.7152*meanColor.g+0.0722*meanColor.b)/255).toFixed(4))});
        candidates.push({
          center:{x:(left+meanX+0.5)/imageData.width,y:(top+meanY+0.5)/imageData.height},
          meanColor,colorDescriptor,
          pixelArea:count,aspectRatio:ratio,density,
          shapeDescriptor:Object.freeze({version:1,perimeter,compactness:Number((perimeter>0?4*Math.PI*count/(perimeter*perimeter):0).toFixed(4)),
            normalizedWidth:Number((boxW/Math.max(boxW,boxH)).toFixed(4)),
            normalizedHeight:Number((boxH/Math.max(boxW,boxH)).toFixed(4))}),
          orientationAxisDegrees:Number(orientationAxisDegrees),
          orientationAxisConfidence:Number(axisConfidence.toFixed(3)),
          orientationAxisSkewness:Number(axisSkewness.toFixed(3)),
          orientationPolarityHint:polarityHint,
          orientationPolarityConfidence:Number(Math.min(1,Math.abs(axisSkewness)/1.5).toFixed(3)),
          facingDirectionAvailable:false,orientationRequiresVisualReview:true,
          bounds:{left:left+minX,top:top+minY,right:left+maxX+1,bottom:top+maxY+1}
        });
      }
    }
    const truncated=candidates.length>maxCandidates;
    if(truncated)candidates.length=maxCandidates;
    return {
      available:candidates.length>0,
      ambiguous:truncated||candidates.length!==1,
      candidates,
      diagnostics:{...diagnostics,truncated},
      requiresUserConfirmation:true,
      playerIdentityVerified:false,
      canGuideMovement:false,
      reason:candidates.length===0?'لم يُعثر على مؤشر مرشح واضح.':
        candidates.length===1?'عُثر على شكل ساطع مرشح واحد؛ يجب تأكيد أنه مؤشر اللاعب يدوياً.':
        'عُثر على عدة أشكال ساطعة؛ لا يمكن تمييز مؤشر اللاعب بثقة.'
    };
  }


  function findChromaticMarkerCandidates(imageData,{
    rect,minArea=4,maxArea=120,minBrightness=70,minColorSpread=42,
    minDensity=0.12,maxCandidates=30,minAlpha=160
  }={}){
    const reject=reason=>({available:false,ambiguous:true,candidates:[],requiresUserConfirmation:true,
      playerIdentityVerified:false,canGuideMovement:false,reason});
    if(!imageData||!Number.isInteger(imageData.width)||!Number.isInteger(imageData.height)||
      imageData.width<1||imageData.height<1||!imageData.data||
      imageData.data.length!==imageData.width*imageData.height*4||
      !rect||![rect.left,rect.top,rect.right,rect.bottom].every(Number.isFinite)||
      rect.left<0||rect.top<0||rect.right>1||rect.bottom>1||
      rect.right<=rect.left||rect.bottom<=rect.top||
      !Number.isInteger(minArea)||!Number.isInteger(maxArea)||minArea<1||maxArea<minArea||
      !Number.isFinite(minBrightness)||minBrightness<0||minBrightness>255||
      !Number.isFinite(minColorSpread)||minColorSpread<1||minColorSpread>255||
      !Number.isFinite(minDensity)||minDensity<0||minDensity>1||
      !Number.isInteger(maxCandidates)||maxCandidates<1||
      !Number.isFinite(minAlpha)||minAlpha<0||minAlpha>255)
      return reject('بيانات الصورة أو إعدادات المرشحات الملونة غير صالحة.');
    const left=Math.max(0,Math.floor(rect.left*imageData.width));
    const top=Math.max(0,Math.floor(rect.top*imageData.height));
    const right=Math.min(imageData.width,Math.ceil(rect.right*imageData.width));
    const bottom=Math.min(imageData.height,Math.ceil(rect.bottom*imageData.height));
    const width=right-left,height=bottom-top;
    if(width<8||height<8)return reject('منطقة الخريطة المصغرة صغيرة جداً للتحليل.');
    const data=imageData.data,seen=new Uint8Array(width*height),candidates=[];
    const isChromatic=(x,y)=>{
      const i=((top+y)*imageData.width+left+x)*4;
      const r=data[i],g=data[i+1],b=data[i+2];
      return data[i+3]>=minAlpha&&Math.max(r,g,b)>=minBrightness&&
        Math.max(r,g,b)-Math.min(r,g,b)>=minColorSpread;
    };
    const diagnostics={regionPixels:width*height,componentsScanned:0,
      rejected:{tooSmall:0,tooLarge:0,shape:0,density:0},truncated:false,
      thresholds:{minArea,maxArea,minBrightness,minColorSpread,minDensity,minAlpha,maxCandidates}};
    for(let sy=0;sy<height&&candidates.length<maxCandidates+1;sy++){
      for(let sx=0;sx<width&&candidates.length<maxCandidates+1;sx++){
        const start=sy*width+sx;
        if(seen[start]||!isChromatic(sx,sy))continue;
        const queue=[start];seen[start]=1;diagnostics.componentsScanned++;
        let head=0,minX=sx,maxX=sx,minY=sy,maxY=sy,count=0,perimeter=0,sumX=0,sumY=0,sumR=0,sumG=0,sumB=0;
        while(head<queue.length){
          const index=queue[head++],x=index%width,y=Math.floor(index/width);
          const pixel=((top+y)*imageData.width+left+x)*4;
          count++;sumX+=x;sumY+=y;sumR+=data[pixel];sumG+=data[pixel+1];sumB+=data[pixel+2];
          for(const [bx,by] of [[0,-1],[1,0],[0,1],[-1,0]])
            if(x+bx<0||y+by<0||x+bx>=width||y+by>=height||!isChromatic(x+bx,y+by))perimeter++;
          minX=Math.min(minX,x);maxX=Math.max(maxX,x);minY=Math.min(minY,y);maxY=Math.max(maxY,y);
          for(let dy=-1;dy<=1;dy++)for(let dx=-1;dx<=1;dx++){
            if(!dx&&!dy)continue;
            const nx=x+dx,ny=y+dy;
            if(nx<0||ny<0||nx>=width||ny>=height)continue;
            const ni=ny*width+nx;
            if(!seen[ni]&&isChromatic(nx,ny)){seen[ni]=1;queue.push(ni);}
          }
        }
        if(count<minArea){diagnostics.rejected.tooSmall++;continue;}
        if(count>maxArea){diagnostics.rejected.tooLarge++;continue;}
        const boxW=maxX-minX+1,boxH=maxY-minY+1,aspectRatio=boxW/boxH;
        const density=count/(boxW*boxH);
        if(aspectRatio<0.35||aspectRatio>2.8){diagnostics.rejected.shape++;continue;}
        if(density<minDensity){diagnostics.rejected.density++;continue;}
        const meanColor={r:Math.round(sumR/count),g:Math.round(sumG/count),b:Math.round(sumB/count)};
        const colorTotal=meanColor.r+meanColor.g+meanColor.b;
        const colorDescriptor=Object.freeze({version:1,
          chromaticity:Object.freeze({r:Number((colorTotal?meanColor.r/colorTotal:0).toFixed(4)),
            g:Number((colorTotal?meanColor.g/colorTotal:0).toFixed(4)),
            b:Number((colorTotal?meanColor.b/colorTotal:0).toFixed(4))}),
          meanLuminance:Number(((0.2126*meanColor.r+0.7152*meanColor.g+0.0722*meanColor.b)/255).toFixed(4))});
        candidates.push({
          center:{x:(left+sumX/count+0.5)/imageData.width,y:(top+sumY/count+0.5)/imageData.height},
          pixelArea:count,aspectRatio,density,meanColor,colorDescriptor,
          shapeDescriptor:Object.freeze({version:1,perimeter,compactness:Number((perimeter>0?4*Math.PI*count/(perimeter*perimeter):0).toFixed(4)),
            normalizedWidth:Number((boxW/Math.max(boxW,boxH)).toFixed(4)),
            normalizedHeight:Number((boxH/Math.max(boxW,boxH)).toFixed(4))}),
          colorSpread:Math.max(meanColor.r,meanColor.g,meanColor.b)-Math.min(meanColor.r,meanColor.g,meanColor.b),
          bounds:{left:left+minX,top:top+minY,right:left+maxX+1,bottom:top+maxY+1}
        });
      }
    }
    const truncated=candidates.length>maxCandidates;
    if(truncated)candidates.length=maxCandidates;
    return {
      available:candidates.length>0,ambiguous:truncated||candidates.length!==1,candidates,
      diagnostics:{...diagnostics,truncated},
      requiresUserConfirmation:true,playerIdentityVerified:false,canGuideMovement:false,
      source:'chromatic_connected_components_not_icon_recognition',
      reason:candidates.length
        ?'اكتُشفت مجموعات بكسلية ملونة بخصائص هندسية ولونية وصفية فقط؛ لا يحدد ذلك نوع الأيقونة أو هوية الموقع.'
        :'لم تُكتشف مجموعات ملونة تستوفي الحدود المحددة.'
    };
  }



  function estimateBackgroundTranslation(previousImageData,currentImageData,{
    rect={left:0,top:0,right:1,bottom:1},gridSize=4,patchRadius=2,
    maxShiftPixels=6,minPatchMatches=5,maxMedianError=24,maxMotionSpread=1.5
  }={}){
    const reject=reason=>({available:false,ambiguous:true,dx:0,dy:0,
      matchedPatches:0,backgroundMotionVerified:false,canGuideMovement:false,reason});
    const validImage=image=>image&&Number.isInteger(image.width)&&Number.isInteger(image.height)&&
      image.width>0&&image.height>0&&image.data&&image.data.length===image.width*image.height*4;
    if(!validImage(previousImageData)||!validImage(currentImageData)||
      previousImageData.width!==currentImageData.width||previousImageData.height!==currentImageData.height||
      !rect||![rect.left,rect.top,rect.right,rect.bottom].every(Number.isFinite)||
      rect.left<0||rect.top<0||rect.right>1||rect.bottom>1||
      rect.right<=rect.left||rect.bottom<=rect.top||
      !Number.isInteger(gridSize)||gridSize<2||gridSize>8||
      !Number.isInteger(patchRadius)||patchRadius<1||patchRadius>8||
      !Number.isInteger(maxShiftPixels)||maxShiftPixels<1||maxShiftPixels>24||
      !Number.isInteger(minPatchMatches)||minPatchMatches<3||
      !Number.isFinite(maxMedianError)||maxMedianError<=0||
      !Number.isFinite(maxMotionSpread)||maxMotionSpread<=0)
      return reject('صور الخلفية أو إعدادات المقارنة غير صالحة.');
    const width=previousImageData.width,height=previousImageData.height;
    const left=Math.ceil(rect.left*width),right=Math.floor(rect.right*width);
    const top=Math.ceil(rect.top*height),bottom=Math.floor(rect.bottom*height);
    const gray=(image,x,y)=>{
      const i=(y*width+x)*4,d=image.data;
      return 0.299*d[i]+0.587*d[i+1]+0.114*d[i+2];
    };
    const matches=[];
    for(let gy=0;gy<gridSize;gy++)for(let gx=0;gx<gridSize;gx++){
      const cx=Math.round(left+(gx+0.5)*(right-left)/gridSize);
      const cy=Math.round(top+(gy+0.5)*(bottom-top)/gridSize);
      if(cx-patchRadius-maxShiftPixels<0||cx+patchRadius+maxShiftPixels>=width||
        cy-patchRadius-maxShiftPixels<0||cy+patchRadius+maxShiftPixels>=height)continue;
      const patch=[];
      let mean=0;
      for(let py=-patchRadius;py<=patchRadius;py++)for(let px=-patchRadius;px<=patchRadius;px++){
        const value=gray(previousImageData,cx+px,cy+py);patch.push([px,py,value]);mean+=value;
      }
      mean/=patch.length;
      const variance=patch.reduce((sum,item)=>sum+(item[2]-mean)*(item[2]-mean),0)/patch.length;
      if(variance<36)continue;
      let best=null,second=Infinity;
      for(let dy=-maxShiftPixels;dy<=maxShiftPixels;dy++)for(let dx=-maxShiftPixels;dx<=maxShiftPixels;dx++){
        let error=0;
        for(const [px,py,value] of patch)error+=Math.abs((gray(currentImageData,cx+dx+px,cy+dy+py)-mean)-(value-mean));
        error/=patch.length;
        if(!best||error<best.error){if(best)second=best.error;best={dx,dy,error};}
        else if(error<second)second=error;
      }
      if(best&&best.error<=maxMedianError&&second-best.error>0.35)
        matches.push(best);
    }
    if(matches.length<minPatchMatches)return reject('لا توجد رقع خلفية ذات نسيج كافٍ لتقدير حركة موثوقة.');
    const median=values=>{const sorted=[...values].sort((a,b)=>a-b);return sorted[Math.floor(sorted.length/2)];};
    const dx=median(matches.map(item=>item.dx)),dy=median(matches.map(item=>item.dy));
    const inliers=matches.filter(item=>Math.hypot(item.dx-dx,item.dy-dy)<=maxMotionSpread);
    if(inliers.length<minPatchMatches||inliers.length/matches.length<0.6)
      return {...reject('تقديرات الرقع لا تتفق على حركة خلفية واحدة؛ النتيجة ملتبسة.'),matchedPatches:matches.length,inlierPatches:inliers.length};
    return Object.freeze({available:true,ambiguous:false,dx,dy,matchedPatches:matches.length,
      inlierPatches:inliers.length,backgroundMotionVerified:false,canGuideMovement:false,
      source:'robust_grid_patch_translation_estimate',
      reason:'تقدير ترجمة بصري لخلفية الخريطة فقط؛ غير معتمد كإحداثيات عالمية ولا يوجّه الحركة.'});
  }


  function estimateBackgroundScale(previousImageData,currentImageData,{
    rect={left:0,top:0,right:1,bottom:1},gridSize=3,patchRadius=2,
    maxShiftPixels=4,minPatchMatches=5,scaleSteps=7,minScale=0.94,maxScale=1.06,
    maxMeanError=22,minScoreMargin=0.25
  }={}){
    const reject=reason=>({available:false,ambiguous:true,scale:1,dx:0,dy:0,
      matchedPatches:0,backgroundScaleVerified:false,canGuideMovement:false,reason});
    const validImage=image=>image&&Number.isInteger(image.width)&&Number.isInteger(image.height)&&
      image.width>0&&image.height>0&&image.data&&image.data.length===image.width*image.height*4;
    if(!validImage(previousImageData)||!validImage(currentImageData)||
      previousImageData.width!==currentImageData.width||previousImageData.height!==currentImageData.height||
      !rect||![rect.left,rect.top,rect.right,rect.bottom].every(Number.isFinite)||
      rect.left<0||rect.top<0||rect.right>1||rect.bottom>1||rect.right<=rect.left||rect.bottom<=rect.top||
      !Number.isInteger(gridSize)||gridSize<2||gridSize>6||
      !Number.isInteger(patchRadius)||patchRadius<1||patchRadius>5||
      !Number.isInteger(maxShiftPixels)||maxShiftPixels<0||maxShiftPixels>12||
      !Number.isInteger(minPatchMatches)||minPatchMatches<3||
      !Number.isInteger(scaleSteps)||scaleSteps<3||scaleSteps>15||
      !Number.isFinite(minScale)||!Number.isFinite(maxScale)||minScale<0.8||maxScale>1.2||minScale>=maxScale||
      !Number.isFinite(maxMeanError)||maxMeanError<=0||
      !Number.isFinite(minScoreMargin)||minScoreMargin<0)
      return reject('صور الخلفية أو إعدادات تقدير المقياس غير صالحة.');
    const width=previousImageData.width,height=previousImageData.height;
    const left=Math.ceil(rect.left*width),right=Math.floor(rect.right*width);
    const top=Math.ceil(rect.top*height),bottom=Math.floor(rect.bottom*height);
    const centerX=(left+right)/2,centerY=(top+bottom)/2;
    const gray=(image,x,y)=>{
      if(x<0||y<0||x>=width||y>=height)return null;
      const i=(Math.round(y)*width+Math.round(x))*4,d=image.data;
      return 0.299*d[i]+0.587*d[i+1]+0.114*d[i+2];
    };
    const patches=[];
    for(let gy=0;gy<gridSize;gy++)for(let gx=0;gx<gridSize;gx++){
      const x=Math.round(left+(gx+0.5)*(right-left)/gridSize);
      const y=Math.round(top+(gy+0.5)*(bottom-top)/gridSize);
      const values=[];let mean=0;
      for(let py=-patchRadius;py<=patchRadius;py++)for(let px=-patchRadius;px<=patchRadius;px++){
        const value=gray(previousImageData,x+px,y+py);
        if(value===null)continue;
        values.push([px,py,value]);mean+=value;
      }
      if(values.length!==(patchRadius*2+1)**2)continue;
      mean/=values.length;
      const variance=values.reduce((sum,item)=>sum+(item[2]-mean)**2,0)/values.length;
      if(variance>=36)patches.push({x,y,values,mean});
    }
    if(patches.length<minPatchMatches)return reject('الخلفية لا تحتوي رقعاً ذات نسيج كافٍ لتقدير المقياس.');
    const candidates=[];
    for(let si=0;si<scaleSteps;si++){
      const scale=minScale+(maxScale-minScale)*si/(scaleSteps-1);
      for(let dy=-maxShiftPixels;dy<=maxShiftPixels;dy++)for(let dx=-maxShiftPixels;dx<=maxShiftPixels;dx++){
        let error=0,count=0;
        for(const patch of patches){
          const mappedX=centerX+(patch.x-centerX)*scale+dx;
          const mappedY=centerY+(patch.y-centerY)*scale+dy;
          for(const [px,py,value] of patch.values){
            const current=gray(currentImageData,mappedX+px*scale,mappedY+py*scale);
            if(current===null)continue;
            error+=Math.abs((current-patch.mean)-(value-patch.mean));count++;
          }
        }
        const expected=patches.reduce((sum,p)=>sum+p.values.length,0);
        if(count>=expected*0.85)candidates.push({scale,dx,dy,error:error/count});
      }
    }
    candidates.sort((a,b)=>a.error-b.error);
    const best=candidates[0],second=candidates.find(item=>
      Math.abs(item.scale-best.scale)>0.015||Math.hypot(item.dx-best.dx,item.dy-best.dy)>1);
    if(!best||best.error>maxMeanError||!second||second.error-best.error<minScoreMargin)
      return {...reject('تقدير المقياس غير واضح أو لا يملك أفضلية كافية على البدائل.'),matchedPatches:patches.length,
        bestMeanError:best?.error??null};
    return Object.freeze({available:true,ambiguous:false,scale:Number(best.scale.toFixed(4)),
      dx:best.dx,dy:best.dy,matchedPatches:patches.length,meanError:Number(best.error.toFixed(3)),
      backgroundScaleVerified:false,canGuideMovement:false,source:'grid_patch_similarity_scale_estimate',
      reason:'تقدير تقريبي لتغيّر مقياس خلفية الخريطة؛ غير معتمد ولا يوجّه الحركة.'});
  }


  function estimateBackgroundRotation(previousImageData,currentImageData,{
    rect={left:0,top:0,right:1,bottom:1},gridSize=3,patchRadius=2,
    maxShiftPixels=4,minPatchMatches=5,angleSteps=25,minAngleDegrees=-6,maxAngleDegrees=6,
    maxMeanError=22,minScoreMargin=0.25
  }={}){
    const reject=reason=>({available:false,ambiguous:true,rotationDegrees:0,dx:0,dy:0,
      matchedPatches:0,backgroundRotationVerified:false,canGuideMovement:false,reason});
    const validImage=image=>image&&Number.isInteger(image.width)&&Number.isInteger(image.height)&&
      image.width>0&&image.height>0&&image.data&&image.data.length===image.width*image.height*4;
    if(!validImage(previousImageData)||!validImage(currentImageData)||
      previousImageData.width!==currentImageData.width||previousImageData.height!==currentImageData.height||
      !rect||![rect.left,rect.top,rect.right,rect.bottom].every(Number.isFinite)||
      rect.left<0||rect.top<0||rect.right>1||rect.bottom>1||rect.right<=rect.left||rect.bottom<=rect.top||
      !Number.isInteger(gridSize)||gridSize<2||gridSize>6||
      !Number.isInteger(patchRadius)||patchRadius<1||patchRadius>5||
      !Number.isInteger(maxShiftPixels)||maxShiftPixels<0||maxShiftPixels>12||
      !Number.isInteger(minPatchMatches)||minPatchMatches<3||
      !Number.isInteger(angleSteps)||angleSteps<3||angleSteps>41||
      !Number.isFinite(minAngleDegrees)||!Number.isFinite(maxAngleDegrees)||
      minAngleDegrees< -20||maxAngleDegrees>20||minAngleDegrees>=maxAngleDegrees||
      !Number.isFinite(maxMeanError)||maxMeanError<=0||
      !Number.isFinite(minScoreMargin)||minScoreMargin<0)
      return reject('صور الخلفية أو إعدادات تقدير الدوران غير صالحة.');
    const width=previousImageData.width,height=previousImageData.height;
    const left=Math.ceil(rect.left*width),right=Math.floor(rect.right*width);
    const top=Math.ceil(rect.top*height),bottom=Math.floor(rect.bottom*height);
    const centerX=(left+right)/2,centerY=(top+bottom)/2;
    const gray=(image,x,y)=>{
      const xx=Math.round(x),yy=Math.round(y);
      if(xx<0||yy<0||xx>=width||yy>=height)return null;
      const i=(yy*width+xx)*4,d=image.data;
      return 0.299*d[i]+0.587*d[i+1]+0.114*d[i+2];
    };
    const patches=[];
    for(let gy=0;gy<gridSize;gy++)for(let gx=0;gx<gridSize;gx++){
      const x=Math.round(left+(gx+0.5)*(right-left)/gridSize);
      const y=Math.round(top+(gy+0.5)*(bottom-top)/gridSize);
      const values=[];let mean=0;
      for(let py=-patchRadius;py<=patchRadius;py++)for(let px=-patchRadius;px<=patchRadius;px++){
        const value=gray(previousImageData,x+px,y+py);
        if(value===null)continue;
        values.push([px,py,value]);mean+=value;
      }
      if(values.length!==(patchRadius*2+1)**2)continue;
      mean/=values.length;
      const variance=values.reduce((sum,item)=>sum+(item[2]-mean)**2,0)/values.length;
      if(variance>=36)patches.push({x,y,gx,gy,values,mean});
    }
    if(patches.length<minPatchMatches)return reject('الخلفية لا تحتوي رقعاً ذات نسيج كافٍ لتقدير الدوران.');
    const patchColumns=[...new Set(patches.map(patch=>patch.gx))];
    const patchRows=[...new Set(patches.map(patch=>patch.gy))];
    const horizontalCoverage=patchColumns.length>1
      ?(Math.max(...patchColumns)-Math.min(...patchColumns))/(gridSize-1):0;
    const verticalCoverage=patchRows.length>1
      ?(Math.max(...patchRows)-Math.min(...patchRows))/(gridSize-1):0;
    if(patchColumns.length<2||patchRows.length<2||
      horizontalCoverage<0.45||verticalCoverage<0.45)
      return {...reject('رقع الخلفية متجمعة في جزء محدود من الخريطة؛ قد تؤثر أيقونات أو عناصر واجهة ثابتة في التقدير.'),matchedPatches:patches.length,
        horizontalCoverage:Number(horizontalCoverage.toFixed(3)),
        verticalCoverage:Number(verticalCoverage.toFixed(3))};
    const candidates=[];
    for(let ai=0;ai<angleSteps;ai++){
      const degrees=minAngleDegrees+(maxAngleDegrees-minAngleDegrees)*ai/(angleSteps-1);
      const radians=degrees*Math.PI/180,cos=Math.cos(radians),sin=Math.sin(radians);
      for(let dy=-maxShiftPixels;dy<=maxShiftPixels;dy++)for(let dx=-maxShiftPixels;dx<=maxShiftPixels;dx++){
        let error=0,count=0;
        for(const patch of patches){
          const rx=patch.x-centerX,ry=patch.y-centerY;
          const mappedX=centerX+rx*cos-ry*sin+dx;
          const mappedY=centerY+rx*sin+ry*cos+dy;
          for(const [px,py,value] of patch.values){
            const mappedPx=px*cos-py*sin,mappedPy=px*sin+py*cos;
            const current=gray(currentImageData,mappedX+mappedPx,mappedY+mappedPy);
            if(current===null)continue;
            error+=Math.abs((current-patch.mean)-(value-patch.mean));count++;
          }
        }
        const expected=patches.reduce((sum,p)=>sum+p.values.length,0);
        if(count>=expected*0.85)candidates.push({rotationDegrees:degrees,dx,dy,error:error/count});
      }
    }
    candidates.sort((a,b)=>a.error-b.error);
    const best=candidates[0],second=best&&candidates.find(item=>
      Math.abs(item.rotationDegrees-best.rotationDegrees)>1.1||
      Math.hypot(item.dx-best.dx,item.dy-best.dy)>1);
    const angularResolution=(maxAngleDegrees-minAngleDegrees)/(angleSteps-1);
    const atSearchBoundary=!!best&&(
      best.rotationDegrees<=minAngleDegrees+angularResolution*0.51||
      best.rotationDegrees>=maxAngleDegrees-angularResolution*0.51);
    if(!best||best.error>maxMeanError||!second||second.error-best.error<minScoreMargin)
      return {...reject('تقدير الدوران ملتبس أو لا يملك أفضلية كافية على البدائل.'),matchedPatches:patches.length,
        bestMeanError:best?.error??null,angularResolution:Number(angularResolution.toFixed(3))};
    if(atSearchBoundary)
      return {...reject('وصل أفضل تقدير إلى حد مجال البحث؛ قد يكون الدوران أكبر من المجال القابل للقياس، لذلك رُفضت النتيجة.'),matchedPatches:patches.length,
        bestMeanError:Number(best.error.toFixed(3)),candidateRotationDegrees:Number(best.rotationDegrees.toFixed(2)),
        angularResolution:Number(angularResolution.toFixed(3)),searchRange:{minAngleDegrees,maxAngleDegrees}};
    return Object.freeze({available:true,ambiguous:false,
      rotationDegrees:Number(best.rotationDegrees.toFixed(2)),dx:best.dx,dy:best.dy,
      matchedPatches:patches.length,meanError:Number(best.error.toFixed(3)),
      angularResolution:Number(angularResolution.toFixed(3)),searchRange:Object.freeze({minAngleDegrees,maxAngleDegrees}),
      backgroundRotationVerified:false,canGuideMovement:false,
      source:'grid_patch_rotation_estimate',
      reason:'تقدير تقريبي لدوران خلفية الخريطة فقط؛ غير معتمد ولا يوجّه الحركة.'});
  }


  function assessBackgroundTransformStability(backgroundMotion,backgroundScale,backgroundRotation,{
    maxTranslationPixels=2,maxScaleDelta=0.015,maxRotationDegrees=1.25
  }={}){
    const reject=(reason,details={})=>Object.freeze({available:false,stable:false,ambiguous:true,
      canInferPlayerPosition:false,canGuideMovement:false,reason,...details});
    if(!Array.isArray(backgroundMotion)||!Array.isArray(backgroundScale)||!Array.isArray(backgroundRotation)||
      !Number.isFinite(maxTranslationPixels)||maxTranslationPixels<0||
      !Number.isFinite(maxScaleDelta)||maxScaleDelta<0||maxScaleDelta>0.2||
      !Number.isFinite(maxRotationDegrees)||maxRotationDegrees<0||maxRotationDegrees>20||
      !backgroundMotion.length||backgroundMotion.length!==backgroundScale.length||
      backgroundMotion.length!==backgroundRotation.length)
      return reject('تشخيصات الحركة والمقياس والدوران غير مكتملة أو إعداداتها غير صالحة.');
    const pairs=[];
    for(let i=0;i<backgroundMotion.length;i++){
      const motion=backgroundMotion[i],scale=backgroundScale[i],rotation=backgroundRotation[i];
      if(!motion?.available||!scale?.available||!rotation?.available||
        ![motion.dx,motion.dy,scale.scale,rotation.rotationDegrees].every(Number.isFinite))
        return reject('تعذر تقدير أحد التحولات الثلاثة؛ تُمنع الاستنتاجات المكانية.',{pairIndex:i});
      if(motion.fromFrame!==scale.fromFrame||motion.toFrame!==scale.toFrame||
        motion.fromFrame!==rotation.fromFrame||motion.toFrame!==rotation.toFrame)
        return reject('أرقام الإطارات لا تتطابق بين تقديرات التحول.',{pairIndex:i});
      const timestamps=[motion.fromCapturedAtMs,motion.toCapturedAtMs,
        scale.fromCapturedAtMs,scale.toCapturedAtMs,
        rotation.fromCapturedAtMs,rotation.toCapturedAtMs];
      if(!timestamps.every(Number.isFinite)||
        motion.fromCapturedAtMs!==scale.fromCapturedAtMs||
        motion.fromCapturedAtMs!==rotation.fromCapturedAtMs||
        motion.toCapturedAtMs!==scale.toCapturedAtMs||
        motion.toCapturedAtMs!==rotation.toCapturedAtMs||
        motion.toCapturedAtMs<=motion.fromCapturedAtMs)
        return reject('توقيتات تقديرات الانتقال والمقياس والدوران غير متطابقة أو غير متزايدة.',{pairIndex:i});
      const translation=Math.hypot(motion.dx,motion.dy);
      const scaleDelta=Math.abs(scale.scale-1);
      const rotationMagnitude=Math.abs(rotation.rotationDegrees);
      const translationChanged=translation>maxTranslationPixels;
      const scaleChanged=scaleDelta>maxScaleDelta;
      const rotationChanged=rotationMagnitude>maxRotationDegrees;
      const changedComponents=[translationChanged,scaleChanged,rotationChanged].filter(Boolean).length;
      const transformPattern=changedComponents===0?'within_diagnostic_limits'
        :changedComponents>1?'mixed_transform_change'
        :translationChanged?'translation_dominant'
        :scaleChanged?'scale_dominant':'rotation_dominant';
      const stable=changedComponents===0;
      pairs.push(Object.freeze({fromFrame:motion.fromFrame,toFrame:motion.toFrame,
        translationPixels:Number(translation.toFixed(3)),scale:scale.scale,
        scaleDelta:Number(scaleDelta.toFixed(4)),rotationDegrees:rotation.rotationDegrees,
        translationChanged,scaleChanged,rotationChanged,changedComponents,transformPattern,stable}));
    }
    const stable=pairs.every(pair=>pair.stable);
    const patternCounts=pairs.reduce((counts,pair)=>{
      counts[pair.transformPattern]=(counts[pair.transformPattern]||0)+1;return counts;
    },{});
    return Object.freeze({available:true,stable,ambiguous:false,patternCounts:Object.freeze(patternCounts),
      canInferPlayerPosition:false,canGuideMovement:false,pairs:Object.freeze(pairs),
      reason:stable
        ?'الخلفية ضمن حدود الاستقرار التشخيصية؛ لا يثبت ذلك موقع اللاعب أو اتجاه الكاميرا.'
        :'تم فصل تغير الانتقال والمقياس والدوران وصفياً؛ لا يمكن الجزم بسبب الحركة أو توجيه اللاعب.'});
  }

  function trackMarkerAcrossFrames(frameResults,{minFrames=3,maxDrift=0.025}={}){
    const reject=reason=>({available:false,ambiguous:true,stable:false,playerIdentityVerified:false,canGuideMovement:false,reason});
    if(!Array.isArray(frameResults)||!Number.isInteger(minFrames)||minFrames<2||
      !Number.isFinite(maxDrift)||maxDrift<=0||frameResults.length<minFrames){
      return reject('عدد الإطارات غير كافٍ لتتبع مؤشر مرشح.');
    }
    const frames=frameResults.slice(-minFrames);
    if(frames.some(frame=>!frame||!Array.isArray(frame.candidates)||frame.candidates.length===0||
      frame.candidates.some(candidate=>!candidate?.center||
        !Number.isFinite(candidate.center.x)||!Number.isFinite(candidate.center.y)||
        candidate.center.x<0||candidate.center.x>1||candidate.center.y<0||candidate.center.y>1))){
      return reject('أحد الإطارات لا يحتوي على مرشحين صالحين للتتبع.');
    }
    let tracks=frames[0].candidates.map(candidate=>({centers:[candidate.center],last:candidate.center,ambiguous:false}));
    for(let frameIndex=1;frameIndex<frames.length;frameIndex++){
      const candidates=frames[frameIndex].candidates;
      const next=[];
      const claimed=new Set();
      for(const track of tracks){
        const matches=candidates.map((candidate,index)=>({candidate,index,
          distance:Math.hypot(candidate.center.x-track.last.x,candidate.center.y-track.last.y)}))
          .filter(item=>item.distance<=maxDrift).sort((a,b)=>a.distance-b.distance);
        if(!matches.length)continue;
        if(matches.length>1&&Math.abs(matches[0].distance-matches[1].distance)<0.0005)
          return reject('توجد مطابقة مكانية متعادلة بين مرشحين؛ النتيجة ملتبسة.');
        const match=matches[0];
        if(claimed.has(match.index))return reject('تتنافس مسارات متعددة على المرشح نفسه؛ تعذر الفصل بينها.');
        claimed.add(match.index);
        next.push({centers:[...track.centers,match.candidate.center],last:match.candidate.center,ambiguous:false});
      }
      if(next.length!==tracks.length)
        return reject('اختفى مرشح متتبع بين الإطارات؛ لا يمكن استبعاد فقدان مسار أو تغيّر هوية المرشح.');
      if(claimed.size!==candidates.length)
        return reject('ظهر مرشح جديد غير مرتبط بمسار سابق؛ أُبطل التتبع لتجنب اختيار علامة دون مقارنة كاملة.');
      tracks=next;
      if(!tracks.length)return reject('لم يستمر أي مرشح في الظهور ضمن نطاق الثبات بين الإطارات.');
    }
    if(tracks.length!==1)return reject('استمر أكثر من مرشح عبر الإطارات؛ لا يمكن تحديد أيها مؤشر اللاعب.');
    const centers=tracks[0].centers;
    const first=centers[0];
    const maxObservedDrift=Math.max(...centers.map(center=>Math.hypot(center.x-first.x,center.y-first.y)));
    if(maxObservedDrift>maxDrift)return reject('تحرك المرشح بين الإطارات أكثر من حد الثبات.');
    return {
      available:true,ambiguous:false,stable:true,framesObserved:minFrames,
      trackedCenters:Object.freeze(centers.map(center=>Object.freeze({x:center.x,y:center.y}))),
      center:{x:centers.reduce((sum,p)=>sum+p.x,0)/centers.length,
        y:centers.reduce((sum,p)=>sum+p.y,0)/centers.length},
      maxObservedDrift,requiresUserConfirmation:true,
      playerIdentityVerified:false,canGuideMovement:false,
      reason:'استمر مرشح مكاني واحد عبر عدة إطارات؛ قد تكون العلامة عنصراً آخر في الخريطة، لذا يلزم تأكيد المستخدم.'
    };
  }


  function summarizeBrightMarkerOrientationAcrossFrames(frameResults,{
    minFrames=3,maxAxisDeviationDegrees=18,minPolarityAgreement=0.67,maxFrameGapMs=750,maxCenterDrift=0.025
  }={}){
    const reject=reason=>({available:false,ambiguous:true,stable:false,framesObserved:0,
      polarityAgreement:null,axisMeanDegrees:null,axisDeviationDegrees:null,
      facingDirectionAvailable:false,playerIdentityVerified:false,canGuideMovement:false,reason});
    if(!Array.isArray(frameResults)||!Number.isInteger(minFrames)||minFrames<2||
      frameResults.length<minFrames||!Number.isFinite(maxAxisDeviationDegrees)||
      maxAxisDeviationDegrees<=0||maxAxisDeviationDegrees>90||
      !Number.isFinite(minPolarityAgreement)||minPolarityAgreement<0.5||minPolarityAgreement>1||
      !Number.isFinite(maxFrameGapMs)||maxFrameGapMs<=0||maxFrameGapMs>5000||
      !Number.isFinite(maxCenterDrift)||maxCenterDrift<=0||maxCenterDrift>0.25)
      return reject('عدد الإطارات أو حدود ثبات الاتجاه الشكلي غير صالحة.');
    const frames=frameResults.slice(-minFrames);
    if(frames.some((frame,index)=>!Number.isFinite(frame?.capturedAtMs)||
      (index>0&&(frame.capturedAtMs<=frames[index-1].capturedAtMs||
        frame.capturedAtMs-frames[index-1].capturedAtMs>maxFrameGapMs))))
      return reject('توقيت الإطارات مفقود أو غير متزايد أو يفوق الحد الزمني المسموح.');
    if(frames.some(frame=>!Array.isArray(frame.candidates)||frame.candidates.length!==1))
      return reject('يجب وجود مرشح ساطع واحد بالضبط في كل إطار؛ تعدد المرشحين أو غيابهم يجعل المقارنة ملتبسة.');
    const candidates=frames.map(frame=>frame.candidates[0]);
    if(candidates.some(candidate=>!candidate.center||
      !Number.isFinite(candidate.center.x)||!Number.isFinite(candidate.center.y)||
      candidate.center.x<0||candidate.center.x>1||candidate.center.y<0||candidate.center.y>1))
      return reject('مركز المرشح مفقود أو خارج حدود الخريطة المصغرة.');
    const firstCenter=candidates[0].center;
    const maxObservedCenterDrift=Math.max(...candidates.map(candidate=>
      Math.hypot(candidate.center.x-firstCenter.x,candidate.center.y-firstCenter.y)));
    if(maxObservedCenterDrift>maxCenterDrift)
      return reject('تغير موضع المرشح بين الإطارات؛ لا يمكن ربط محور الشكل بمسار مكاني مستمر.');
    if(candidates.some(candidate=>!Number.isFinite(candidate.orientationAxisDegrees)||
      candidate.orientationAxisDegrees<0||candidate.orientationAxisDegrees>=180||
      !Number.isFinite(candidate.orientationAxisConfidence)||candidate.orientationAxisConfidence<0||
      candidate.orientationAxisConfidence>1||
      !['positive_axis','negative_axis','indeterminate'].includes(candidate.orientationPolarityHint)||
      !Number.isFinite(candidate.orientationPolarityConfidence)||candidate.orientationPolarityConfidence<0||
      candidate.orientationPolarityConfidence>1))
      return reject('بيانات محور الشكل أو قطبيته غير مكتملة في أحد الإطارات.');
    const angles=candidates.map(candidate=>candidate.orientationAxisDegrees*Math.PI/90);
    const meanCos=angles.reduce((sum,value)=>sum+Math.cos(value),0)/angles.length;
    const meanSin=angles.reduce((sum,value)=>sum+Math.sin(value),0)/angles.length;
    const meanRadians=Math.atan2(meanSin,meanCos)/2;
    const axisMeanDegrees=((meanRadians*180/Math.PI)%180+180)%180;
    const axisDeviationDegrees=Math.max(...candidates.map(candidate=>{
      const delta=Math.abs(candidate.orientationAxisDegrees-axisMeanDegrees)%180;
      return Math.min(delta,180-delta);
    }));
    const votes=candidates.filter(candidate=>candidate.orientationPolarityHint!=='indeterminate');
    const positive=votes.filter(candidate=>candidate.orientationPolarityHint==='positive_axis').length;
    const negative=votes.length-positive;
    const dominantPolarity=positive===negative?'indeterminate':positive>negative?'positive_axis':'negative_axis';
    const polarityAgreement=votes.length?Math.max(positive,negative)/votes.length:0;
    const polarityStable=dominantPolarity!=='indeterminate'&&polarityAgreement>=minPolarityAgreement&&
      votes.length>=Math.ceil(minFrames*minPolarityAgreement);
    const axisStable=axisDeviationDegrees<=maxAxisDeviationDegrees;
    const axisConfidenceValues=candidates.map(candidate=>candidate.orientationAxisConfidence);
    const axisConfidenceMean=axisConfidenceValues.reduce((sum,value)=>sum+value,0)/axisConfidenceValues.length;
    const axisConfidenceSpread=Math.max(...axisConfidenceValues)-Math.min(...axisConfidenceValues);
    const axisShapeReliable=axisConfidenceMean>=0.12;
    const axisConfidenceConsistent=axisConfidenceSpread<=0.35;
    const polarityConfidenceValues=votes.map(candidate=>candidate.orientationPolarityConfidence);
    const polarityConfidenceMean=polarityConfidenceValues.length
      ?polarityConfidenceValues.reduce((sum,value)=>sum+value,0)/polarityConfidenceValues.length:0;
    const polarityEvidenceStrong=polarityConfidenceMean>=0.25;
    const stable=axisStable&&polarityStable&&axisShapeReliable&&axisConfidenceConsistent&&polarityEvidenceStrong;
    return Object.freeze({available:true,ambiguous:false,stable,framesObserved:minFrames,
      axisMeanDegrees:Number(axisMeanDegrees.toFixed(2)),axisDeviationDegrees:Number(axisDeviationDegrees.toFixed(2)),
      axisStable,axisConfidenceMean:Number(axisConfidenceMean.toFixed(3)),
      axisConfidenceSpread:Number(axisConfidenceSpread.toFixed(3)),
      axisShapeReliable,axisConfidenceConsistent,maxObservedCenterDrift:Number(maxObservedCenterDrift.toFixed(4)),
      dominantPolarity,polarityVotes:votes.length,
      polarityAgreement:Number(polarityAgreement.toFixed(3)),polarityStable,
      meanPolarityConfidence:Number(polarityConfidenceMean.toFixed(3)),polarityEvidenceStrong,
      shapeDirectionCandidateAvailable:stable,
      facingDirectionAvailable:false,playerIdentityVerified:false,canGuideMovement:false,
      requiresVisualReview:true,
      reason:stable?'محور الشكل وقطبيته وقوة أدلته متسقة عبر الإطارات؛ هذا مرشح اتجاه شكلي فقط ولا يحدد مواجهة الشخصية.'
        :'أدلة الشكل أو قوة المحور أو القطبية غير مستقرة؛ لا تستنتج اتجاه مواجهة.'});
  }


  function compareMarkerAxisChangesWithBackgroundRotation(frameResults,backgroundRotation,{
    minFrames=3,maxFrameGapMs=750,maxObservationSpanMs=750,stableAngleToleranceDegrees=2
  }={}){
    const reject=reason=>Object.freeze({available:false,ambiguous:true,stable:false,
      relation:'indeterminate',transitions:0,shapeAxisFacingAvailable:false,
      cameraRotationVerified:false,canGuideMovement:false,requiresVisualReview:true,reason});
    if(!Array.isArray(frameResults)||!Array.isArray(backgroundRotation)||
      !Number.isInteger(minFrames)||minFrames<3||frameResults.length<minFrames||
      backgroundRotation.length<minFrames-1||!Number.isFinite(maxFrameGapMs)||maxFrameGapMs<=0||
      !Number.isFinite(maxObservationSpanMs)||maxObservationSpanMs<=0||
      !Number.isFinite(stableAngleToleranceDegrees)||stableAngleToleranceDegrees<=0||
      stableAngleToleranceDegrees>15)
      return reject('الإطارات أو تقديرات دوران الخلفية غير كافية أو إعداداتها غير صالحة.');
    const frames=frameResults.slice(-minFrames);
    if(frames.some(frame=>!frame||frame.available===false||frame.scanComplete===false||
      frame.ambiguous===true||frame.truncated===true||frame.diagnostics?.truncated===true))
      return reject('أحد إطارات المحور غير متاح أو ملتبس أو مقتطع؛ رُفضت المقارنة.');
    for(let i=0;i<frames.length;i++){
      const frame=frames[i],candidate=frame?.candidates?.length===1?frame.candidates[0]:null;
      if(!Number.isFinite(frame?.capturedAtMs)||!candidate||
        !Number.isFinite(candidate.orientationAxisDegrees)||
        candidate.orientationAxisDegrees<0||candidate.orientationAxisDegrees>=180)
        return reject('يلزم مرشح واحد ومحور شكلي وتوقيت صالح في كل إطار.');
      if(i>0&&(frame.capturedAtMs<=frames[i-1].capturedAtMs||
        frame.capturedAtMs-frames[i-1].capturedAtMs>maxFrameGapMs))
        return reject('توقيت الإطارات غير متصل أو الفاصل بينها كبير.');
    }
    if(frames[frames.length-1].capturedAtMs-frames[0].capturedAtMs>maxObservationSpanMs)
      return reject('المدة الكلية لتسلسل الإطارات تتجاوز نافذة المقارنة المسموحة.');
    const transitions=[];
    for(let i=0;i<minFrames-1;i++){
      const rotation=backgroundRotation[backgroundRotation.length-(minFrames-1)+i];
      const before=frames[i],after=frames[i+1];
      if(!rotation||rotation.available!==true||!Number.isFinite(rotation.rotationDegrees)||
        rotation.fromCapturedAtMs!==before.capturedAtMs||
        rotation.toCapturedAtMs!==after.capturedAtMs)
        return reject('تقدير دوران الخلفية مفقود أو لا يطابق توقيت الإطارين.');
      const raw=after.candidates[0].orientationAxisDegrees-before.candidates[0].orientationAxisDegrees;
      const axisDelta=((raw+90)%180+180)%180-90;
      const cameraDelta=((rotation.rotationDegrees+90)%180+180)%180-90;
      const residual=((axisDelta-cameraDelta+90)%180+180)%180-90;
      transitions.push(Object.freeze({fromCapturedAtMs:before.capturedAtMs,
        toCapturedAtMs:after.capturedAtMs,shapeAxisDeltaDegrees:Number(axisDelta.toFixed(2)),
        backgroundRotationDegrees:Number(cameraDelta.toFixed(2)),
        relativeAxisDeltaDegrees:Number(residual.toFixed(2))}));
    }
    const tol=stableAngleToleranceDegrees;
    const followsBackground=transitions.every(item=>Math.abs(item.relativeAxisDeltaDegrees)<=tol);
    const screenStable=transitions.every(item=>Math.abs(item.shapeAxisDeltaDegrees)<=tol)&&
      transitions.some(item=>Math.abs(item.backgroundRotationDegrees)>tol);
    const stable=transitions.every(item=>Math.abs(item.relativeAxisDeltaDegrees)<=tol||
      Math.abs(item.shapeAxisDeltaDegrees)<=tol);
    const relation=followsBackground?'co_rotates_with_background'
      :screenStable?'screen_axis_stable_during_background_rotation'
      :stable?'mixed_or_low_rotation':'divergent';
    return Object.freeze({available:true,ambiguous:!followsBackground&&!screenStable,
      stable,relation,transitions:Object.freeze(transitions),
      transitionCount:transitions.length,shapeAxisFacingAvailable:false,
      cameraRotationVerified:false,canGuideMovement:false,requiresVisualReview:true,
      reason:'مقارنة تغير محور الشكل بتقدير دوران الخلفية وصفياً فقط؛ لا تثبت مواجهة الشخصية ولا تثبت دوران الكاميرا الحقيقي.'});
  }


  function compareMarkerShapeAxisWithRelativeMotion(orientationSequence,relativeMotion,{
    alignedMaxDegrees=30,opposedMinDegrees=150
  }={}){
    const reject=reason=>Object.freeze({available:false,ambiguous:true,relation:'indeterminate',
      angleDifferenceDegrees:null,facingDirectionAvailable:false,worldMotionVerified:false,
      canGuideMovement:false,requiresVisualReview:true,reason});
    if(!Number.isFinite(alignedMaxDegrees)||alignedMaxDegrees<=0||alignedMaxDegrees>=90||
      !Number.isFinite(opposedMinDegrees)||opposedMinDegrees<=90||opposedMinDegrees>=180||
      alignedMaxDegrees>=opposedMinDegrees)return reject('حدود مقارنة المحور والحركة غير صالحة.');
    if(!orientationSequence?.available||orientationSequence.stable!==true||
      orientationSequence.shapeDirectionCandidateAvailable!==true||
      !['positive_axis','negative_axis'].includes(orientationSequence.dominantPolarity))
      return reject('محور الشكل وقطبيته لا يشكلان مرشحاً مستقراً للمقارنة.');
    if(!relativeMotion?.available||relativeMotion.stable!==true||
      relativeMotion.relativeMotionObserved!==true||relativeMotion.rotationCompensated!==true||
      !relativeMotion.relativeDisplacementPixels||
      ![relativeMotion.relativeDisplacementPixels.x,relativeMotion.relativeDisplacementPixels.y].every(Number.isFinite))
      return reject('الحركة النسبية المستقرة وتعويض دوران الخلفية مطلوبان للمقارنة.');
    const {x,y}=relativeMotion.relativeDisplacementPixels;
    if(Math.hypot(x,y)<1.5)return reject('مقدار الحركة النسبية صغير جداً لمقارنة الاتجاهات.');
    const axisRadians=orientationSequence.axisMeanDegrees*Math.PI/180+
      (orientationSequence.dominantPolarity==='negative_axis'?Math.PI:0);
    const motionRadians=Math.atan2(y,x);
    const normalize=degrees=>((degrees%360)+360)%360;
    const axisDegrees=normalize(axisRadians*180/Math.PI);
    const motionDegrees=normalize(motionRadians*180/Math.PI);
    const rawDifference=Math.abs(axisDegrees-motionDegrees);
    const angleDifferenceDegrees=Math.min(rawDifference,360-rawDifference);
    const relation=angleDifferenceDegrees<=alignedMaxDegrees?'aligned'
      :angleDifferenceDegrees>=opposedMinDegrees?'opposed'
      :angleDifferenceDegrees>=60&&angleDifferenceDegrees<=120?'transverse':'oblique';
    return Object.freeze({available:true,ambiguous:false,relation,
      axisDirectionCandidateDegrees:Number(axisDegrees.toFixed(2)),
      relativeMotionDirectionDegrees:Number(motionDegrees.toFixed(2)),
      angleDifferenceDegrees:Number(angleDifferenceDegrees.toFixed(2)),
      shapeAxisStable:true,relativeMotionStable:true,rotationCompensated:true,
      facingDirectionAvailable:false,worldMotionVerified:false,canGuideMovement:false,
      requiresVisualReview:true,
      reason:'هذه مقارنة هندسية بين محور شكل المؤشر والإزاحة النسبية المرصودة فقط؛ لا تثبت أن المحور يمثل مقدمة اللاعب أو أن الحركة تعكس اتجاه المواجهة.'});
  }


  function trackChromaticCandidatesAcrossFrames(frameResults,{
    minFrames=3,maxDrift=0.025,maxColorDistance=65,maxAspectDelta=0.8,maxAreaRatioDelta=0.75,maxFrameGapMs=750,minMatchScoreMargin=0.15,predictionWeight=0.5
  }={}){
    const reject=(reason,details={})=>({available:false,ambiguous:true,stable:false,matches:[],
      iconTypeRecognized:false,playerIdentityVerified:false,canGuideMovement:false,reason,...details});
    if(!Array.isArray(frameResults)||!Number.isInteger(minFrames)||minFrames<2||
      frameResults.length<minFrames||!Number.isFinite(maxDrift)||maxDrift<=0||
      !Number.isFinite(maxColorDistance)||maxColorDistance<=0||
      !Number.isFinite(maxAspectDelta)||maxAspectDelta<=0||
      !Number.isFinite(maxAreaRatioDelta)||maxAreaRatioDelta<=0||maxAreaRatioDelta>1||
      !Number.isFinite(maxFrameGapMs)||maxFrameGapMs<=0||
      !Number.isFinite(minMatchScoreMargin)||minMatchScoreMargin<0||minMatchScoreMargin>2||
      !Number.isFinite(predictionWeight)||predictionWeight<0||predictionWeight>1)
      return reject('عدد الإطارات أو حدود مقارنة اللون والشكل والحجم غير صالحة.');
    const frames=frameResults.slice(-minFrames);
    if(frames.some(frame=>!frame||frame.available===false||frame.scanComplete===false||
      frame.ambiguous===true||frame.truncated===true||frame.diagnostics?.truncated===true))
      return reject('إحدى الإطارات الملونة غير متاحة أو ملتبسة أو مقتطعة؛ رُفض تتبعها مباشرة.');
    const expectedCandidateCount=frames[0]?.candidates?.length;
    if(!Number.isInteger(expectedCandidateCount)||expectedCandidateCount<1||
      frames.some(frame=>!Array.isArray(frame?.candidates)||frame.candidates.length!==expectedCandidateCount))
      return reject('تغير عدد المرشحات بين الإطارات؛ لا يمكن ضمان استمرار جميع المسارات دون فقد مرشح مشتبه به.');
    const hasTimestamps=frames.some(frame=>frame&&frame.capturedAtMs!==undefined);
    if(hasTimestamps){
      if(frames.some(frame=>!Number.isFinite(frame?.capturedAtMs)))
        return reject('توقيت بعض الإطارات مفقود؛ لا يمكن التحقق من استمرارية المسارات.');
      for(let i=1;i<frames.length;i++)if(frames[i].capturedAtMs<=frames[i-1].capturedAtMs||
        frames[i].capturedAtMs-frames[i-1].capturedAtMs>maxFrameGapMs)
        return reject('الإطارات غير متصلة زمنياً أو الفاصل بينها كبير؛ أُلغيت مطابقة المرشحات.');
    }
    const validCandidate=c=>c&&c.center&&Number.isFinite(c.center.x)&&Number.isFinite(c.center.y)&&
      c.center.x>=0&&c.center.x<=1&&c.center.y>=0&&c.center.y<=1&&
      c.meanColor&&['r','g','b'].every(k=>Number.isFinite(c.meanColor[k])&&c.meanColor[k]>=0&&c.meanColor[k]<=255)&&
      Number.isFinite(c.aspectRatio)&&c.aspectRatio>0&&Number.isFinite(c.pixelArea)&&c.pixelArea>0;
    if(frames.some(frame=>!frame||!Array.isArray(frame.candidates)||
      frame.candidates.some(candidate=>!validCandidate(candidate))))
      return reject('بيانات مرشح ملون غير مكتملة؛ يلزم الموقع واللون ونسبة الأبعاد والمساحة.');
    if(frames.some(frame=>frame.candidates.length===0))
      return reject('لم تظهر مرشحات ملونة في أحد الإطارات؛ لا يمكن إثبات الاستمرارية.');
    // Compare chromaticity rather than raw RGB intensity so uniform exposure changes
    // do not masquerade as a different marker color.
    const colorDistance=(a,b)=>{
      const sumA=a.r+a.g+a.b,sumB=b.r+b.g+b.b;
      if(sumA<=0||sumB<=0)return Infinity;
      const ar=a.r/sumA,ag=a.g/sumA,ab=a.b/sumA;
      const br=b.r/sumB,bg=b.g/sumB,bb=b.b/sumB;
      return 255*Math.hypot(ar-br,ag-bg,ab-bb);
    };
    if(expectedCandidateCount>8)
      return reject('عدد العلامات كبير لإجراء مطابقة شاملة موثوقة؛ يلزم تقليل المرشحات دون إسقاطها تلقائياً.');
    let tracks=frames[0].candidates.map(candidate=>({
      centers:[candidate.center],colors:[candidate.meanColor],
      aspects:[candidate.aspectRatio],areas:[candidate.pixelArea],last:candidate
    }));
    let minimumAssignmentMargin=Infinity;
    for(let fi=1;fi<frames.length;fi++){
      const costs=tracks.map(track=>frames[fi].candidates.map((candidate,index)=>{
        const distance=Math.hypot(candidate.center.x-track.last.center.x,candidate.center.y-track.last.center.y);
        const previous=track.centers.length>1?track.centers[track.centers.length-2]:null;
        const predicted=previous?{x:track.last.center.x+(track.last.center.x-previous.x),
          y:track.last.center.y+(track.last.center.y-previous.y)}:track.last.center;
        const predictionError=Math.hypot(candidate.center.x-predicted.x,candidate.center.y-predicted.y);
        const colorDelta=colorDistance(candidate.meanColor,track.last.meanColor);
        const aspectDelta=Math.abs(candidate.aspectRatio-track.last.aspectRatio);
        const areaRatioDelta=Math.abs(candidate.pixelArea-track.last.pixelArea)/Math.max(candidate.pixelArea,track.last.pixelArea);
        const valid=distance<=maxDrift&&colorDelta<=maxColorDistance&&
          aspectDelta<=maxAspectDelta&&areaRatioDelta<=maxAreaRatioDelta;
        return {index,valid,predictionError,score:distance/maxDrift+
          predictionWeight*predictionError/maxDrift+colorDelta/maxColorDistance+
          aspectDelta/maxAspectDelta+areaRatioDelta/maxAreaRatioDelta};
      }));
      const assignments=[];
      const visit=(row,used,indices,total)=>{
        if(row===tracks.length){assignments.push({indices:[...indices],score:total});return;}
        for(let col=0;col<expectedCandidateCount;col++){
          const item=costs[row][col];
          if(used.has(col)||!item.valid)continue;
          used.add(col);indices.push(col);visit(row+1,used,indices,total+item.score);
          indices.pop();used.delete(col);
        }
      };
      visit(0,new Set(),[],0);
      assignments.sort((a,b)=>a.score-b.score);
      if(!assignments.length||assignments[0].indices.length!==expectedCandidateCount)
        return reject('تعذر إيجاد مطابقة كاملة واحداً لواحد لجميع العلامات في الإطار.');
      if(assignments.length>1){
        const margin=(assignments[1].score-assignments[0].score)/expectedCandidateCount;
        minimumAssignmentMargin=Math.min(minimumAssignmentMargin,margin);
        if(margin<=0||margin<minMatchScoreMargin)
          return reject('توجد توزيعات كاملة متقاربة للعلامات؛ احتمال تبديل المسارات قائم.',{
            assignmentScoreMargin:Number(margin.toFixed(4)),requiredMatchScoreMargin:minMatchScoreMargin
          });
      }
      tracks=tracks.map((track,row)=>{
        const candidate=frames[fi].candidates[assignments[0].indices[row]];
        return {...track,centers:[...track.centers,candidate.center],
          colors:[...track.colors,candidate.meanColor],aspects:[...track.aspects,candidate.aspectRatio],
          areas:[...track.areas,candidate.pixelArea],last:candidate};
      });
    }
    if(tracks.length!==1)return reject('استمر أكثر من مسار ملون؛ لا يمكن اختيار مرشح وحيد.');
    const track=tracks[0],first=track.centers[0];
    const maxObservedDrift=Math.max(...track.centers.map(p=>Math.hypot(p.x-first.x,p.y-first.y)));
    const maxObservedColorDelta=Math.max(...track.colors.map(color=>colorDistance(color,track.colors[0])));
    const maxObservedAspectDelta=Math.max(...track.aspects.map(value=>Math.abs(value-track.aspects[0])));
    const maxObservedAreaRatioDelta=Math.max(...track.areas.map(value=>
      Math.abs(value-track.areas[0])/Math.max(value,track.areas[0])));
    const normalizedAspectDrift=maxObservedAspectDelta/maxAspectDelta;
    const normalizedAreaDrift=maxObservedAreaRatioDelta/maxAreaRatioDelta;
    const shapeDriftScore=Number((normalizedAspectDrift+normalizedAreaDrift).toFixed(4));
    const shapeConsistent=normalizedAspectDrift<=1&&normalizedAreaDrift<=1;
    if(maxObservedDrift>maxDrift||maxObservedColorDelta>maxColorDistance||
      maxObservedAspectDelta>maxAspectDelta||maxObservedAreaRatioDelta>maxAreaRatioDelta)
      return reject('تغيرت خصائص المرشح أكثر من الحدود؛ لا يمكن اعتباره مساراً مستقراً.');
    return Object.freeze({
      available:true,ambiguous:false,stable:true,framesObserved:minFrames,
      candidatesTrackedPerFrame:expectedCandidateCount,allCandidatesTracked:true,
      minMatchScoreMargin,predictionWeight,
      minimumAssignmentMargin:Number.isFinite(minimumAssignmentMargin)?Number(minimumAssignmentMargin.toFixed(4)):null,
      center:Object.freeze({x:track.centers.reduce((s,p)=>s+p.x,0)/minFrames,
        y:track.centers.reduce((s,p)=>s+p.y,0)/minFrames}),
      maxObservedDrift,maxObservedColorDelta,maxObservedAspectDelta,maxObservedAreaRatioDelta,
      normalizedAspectDrift:Number(normalizedAspectDrift.toFixed(4)),
      normalizedAreaDrift:Number(normalizedAreaDrift.toFixed(4)),
      shapeDriftScore,shapeConsistent,
      meanColor:Object.freeze({r:Math.round(track.colors.reduce((s,c)=>s+c.r,0)/minFrames),
        g:Math.round(track.colors.reduce((s,c)=>s+c.g,0)/minFrames),
        b:Math.round(track.colors.reduce((s,c)=>s+c.b,0)/minFrames)}),
      iconTypeRecognized:false,requiresUserConfirmation:true,
      playerIdentityVerified:false,canGuideMovement:false,
      source:'cross_frame_spatial_color_shape_consistency',
      reason:'استمر مسار ملون متشابه في الموقع واللون والشكل؛ هذا لا يحدد نوع الأيقونة ولا يثبت أنه مؤشر اللاعب.'
    });
  }

  function analyzeChromaticCandidateSetAcrossFrames(frameResults,{
    minFrames=3,maxDrift=0.025,maxColorDistance=65,maxAspectDelta=0.8,maxAreaRatioDelta=0.75,
    ambiguityScoreMargin=0.05,maxGapFrames=1,predictionWeight=0.5,maxRecoveryPredictionErrorRatio=0.75,
    maxRecoveryColorDistance=24,maxRecoveryAspectDelta=0.25,maxRecoveryAreaRatioDelta=0.3,
    maxFrameGapMs=750
  }={}){
    const reject=reason=>({available:false,ambiguous:true,stable:false,tracks:[],
      iconTypeRecognized:false,playerIdentityVerified:false,canGuideMovement:false,reason});
    if(!Array.isArray(frameResults)||!Number.isInteger(minFrames)||minFrames<2||
      frameResults.length<minFrames||!Number.isFinite(maxDrift)||maxDrift<=0||
      !Number.isFinite(maxColorDistance)||maxColorDistance<=0||
      !Number.isFinite(maxAspectDelta)||maxAspectDelta<=0||
      !Number.isFinite(maxAreaRatioDelta)||maxAreaRatioDelta<=0||maxAreaRatioDelta>1||
      !Number.isFinite(ambiguityScoreMargin)||ambiguityScoreMargin<0||
      !Number.isFinite(predictionWeight)||predictionWeight<0||predictionWeight>1||
      !Number.isFinite(maxRecoveryPredictionErrorRatio)||maxRecoveryPredictionErrorRatio<0||maxRecoveryPredictionErrorRatio>1||
      !Number.isInteger(maxGapFrames)||maxGapFrames<0||maxGapFrames>1||
      !Number.isFinite(maxRecoveryColorDistance)||maxRecoveryColorDistance<=0||
      !Number.isFinite(maxRecoveryAspectDelta)||maxRecoveryAspectDelta<=0||
      !Number.isFinite(maxRecoveryAreaRatioDelta)||maxRecoveryAreaRatioDelta<=0||maxRecoveryAreaRatioDelta>1||
      !Number.isFinite(maxFrameGapMs)||maxFrameGapMs<=0)
      return reject('عدد الإطارات أو حدود استعادة المرشحات أو الفاصل الزمني غير صالحة.');
    const frames=frameResults.slice(-minFrames);
    if(frames.some(frame=>!frame||frame.available===false||frame.scanComplete===false||
      frame.ambiguous===true||frame.truncated===true||frame.diagnostics?.truncated===true))
      return reject('إحدى مجموعات الإطارات الملونة غير مكتملة أو ملتبسة أو مقتطعة؛ رُفض التحليل المباشر.');
    const dimensions=frames.map(frame=>[frame?.imageWidth,frame?.imageHeight]);
    const hasDimensions=dimensions.some(([width,height])=>Number.isFinite(width)||Number.isFinite(height));
    if(hasDimensions&&(dimensions.some(([width,height])=>!Number.isFinite(width)||width<=0||!Number.isFinite(height)||height<=0)||
      new Set(dimensions.map(([width,height])=>width+'x'+height)).size!==1))
      return reject('أبعاد الصور غير مكتملة أو تغيّرت بين الإطارات؛ لا يمكن مقارنة الإحداثيات بأمان.');
    const valid=c=>c&&c.center&&Number.isFinite(c.center.x)&&Number.isFinite(c.center.y)&&
      c.center.x>=0&&c.center.x<=1&&c.center.y>=0&&c.center.y<=1&&
      c.meanColor&&['r','g','b'].every(k=>Number.isFinite(c.meanColor[k])&&c.meanColor[k]>=0&&c.meanColor[k]<=255)&&
      Number.isFinite(c.aspectRatio)&&c.aspectRatio>0&&Number.isFinite(c.pixelArea)&&c.pixelArea>0;
    if(frames.some(frame=>!frame||!Array.isArray(frame.candidates)||frame.candidates.some(x=>!valid(x))))
      return reject('بيانات أحد المرشحات ناقصة؛ يلزم الموقع واللون والشكل والحجم.');
    // Normalize RGB sums to reduce sensitivity to uniform lighting/exposure shifts.
    const colorDistance=(a,b)=>{
      const sumA=a.r+a.g+a.b,sumB=b.r+b.g+b.b;
      if(sumA<=0||sumB<=0)return Infinity;
      return 255*Math.hypot(
        a.r/sumA-b.r/sumB,
        a.g/sumA-b.g/sumB,
        a.b/sumA-b.b/sumB
      );
    };
    const score=(track,candidate,frameIndex)=>{
      const last=track.last;
      const d=Math.hypot(last.center.x-candidate.center.x,last.center.y-candidate.center.y);
      const color=colorDistance(last.meanColor,candidate.meanColor);
      const aspect=Math.abs(last.aspectRatio-candidate.aspectRatio);
      const area=Math.abs(last.pixelArea-candidate.pixelArea)/Math.max(last.pixelArea,candidate.pixelArea);
      if(d>maxDrift||color>maxColorDistance||aspect>maxAspectDelta||area>maxAreaRatioDelta)return Infinity;
      const previousIndex=track.observationFrameIndexes[track.observationFrameIndexes.length-2];
      const previous=track.observations[track.observations.length-2];
      let predictionError=0;
      if(previous&&Number.isInteger(previousIndex)&&track.lastFrame>previousIndex){
        const previousTime=frames[previousIndex]?.capturedAtMs;
        const lastTime=frames[track.lastFrame]?.capturedAtMs;
        const currentTime=frames[frameIndex]?.capturedAtMs;
        const observedDuration=lastTime-previousTime;
        const predictionDuration=currentTime-lastTime;
        if(!Number.isFinite(observedDuration)||observedDuration<=0||
          !Number.isFinite(predictionDuration)||predictionDuration<=0)return Infinity;
        const timeRatio=predictionDuration/observedDuration;
        const predicted={x:last.center.x+(last.center.x-previous.center.x)*timeRatio,
          y:last.center.y+(last.center.y-previous.center.y)*timeRatio};
        predictionError=Math.hypot(candidate.center.x-predicted.x,candidate.center.y-predicted.y);
        if(frameIndex-track.lastFrame>1&&predictionError>maxDrift*maxRecoveryPredictionErrorRatio)
          return Infinity;
      }
      return d/maxDrift+predictionWeight*predictionError/maxDrift+
        color/maxColorDistance+aspect/maxAspectDelta+area/maxAreaRatioDelta;
    };
    let previousTimestamp=-Infinity;
    for(const frame of frames){
      if(!Number.isFinite(frame.capturedAtMs)||frame.capturedAtMs<=previousTimestamp)
        return reject('توقيت الإطارات غير متتابع؛ لا يمكن تصنيف الاستمرارية.');
      if(previousTimestamp!==-Infinity&&frame.capturedAtMs-previousTimestamp>maxFrameGapMs)
        return reject('الفاصل الزمني بين الإطارات أكبر من الحد؛ لا يمكن اعتبار المرشحات متصلة.');
      previousTimestamp=frame.capturedAtMs;
    }
    let nextId=1;
    let tracks=frames[0].candidates.map(candidate=>({id:nextId++,observations:[candidate],observationFrameIndexes:[0],last:candidate,lastFrame:0,lastFrameIndex:0,ambiguous:false}));
    const allTracks=[...tracks];
    for(let fi=1;fi<frames.length;fi++){
      const candidates=frames[fi].candidates,claimed=new Set(),next=[];
      const eligibleTracks=tracks.filter(t=>
        Number.isInteger(t.lastFrame)&&fi-t.lastFrame>=1&&fi-t.lastFrame<=maxGapFrames+1);
      // Resolve each candidate to its strongest eligible track before updating any track.
      // Otherwise an earlier, weaker track can claim a candidate that clearly belongs to a later track.
      const candidateBestOwners=new Map();
      for(let ci=0;ci<candidates.length;ci++){
        const owners=eligibleTracks.map(track=>{
          const isRecovery=fi-track.lastFrame>1;
          const colorDelta=colorDistance(track.last.meanColor,candidates[ci].meanColor);
          const aspectDelta=Math.abs(track.last.aspectRatio-candidates[ci].aspectRatio);
          const areaRatioDelta=Math.abs(track.last.pixelArea-candidates[ci].pixelArea)/
            Math.max(track.last.pixelArea,candidates[ci].pixelArea);
          const recoveryCompatible=!isRecovery||
            (colorDelta<=maxRecoveryColorDistance&&aspectDelta<=maxRecoveryAspectDelta&&
              areaRatioDelta<=maxRecoveryAreaRatioDelta);
          return {track,score:recoveryCompatible?score(track,candidates[ci],fi):Infinity};
        }).filter(item=>Number.isFinite(item.score)).sort((a,b)=>a.score-b.score);
        if(owners.length>1&&owners[1].score-owners[0].score<=ambiguityScoreMargin)
          return reject('العلامة العائدة تناسب أكثر من مسار محتمل؛ رُفض ربطها لتجنب تبديل الهوية.',{
            candidateIndex:ci,competingTrackIds:owners.slice(0,2).map(item=>item.track.id),
            recoveryAmbiguityMargin:Number((owners[1].score-owners[0].score).toFixed(4))
          });
        if(owners.length)candidateBestOwners.set(ci,owners[0].track.id);
      }
      const ownerCandidateCounts=new Map();
      for(const trackId of candidateBestOwners.values())
        ownerCandidateCounts.set(trackId,(ownerCandidateCounts.get(trackId)||0)+1);
      const conflictingOwner=[...ownerCandidateCounts].find(([,count])=>count>1);
      if(conflictingOwner){
        const [trackId,count]=conflictingOwner;
        return reject('عدة مرشحات تتنافس على المسار نفسه بوصفه أفضل مالك؛ رُفضت المطابقة بدلاً من إنشاء مسار زائف.',{
          competingTrackId:trackId,competingCandidateCount:count
        });
      }
      for(const track of eligibleTracks){
        const isRecovery=fi-track.lastFrame>1;
        const options=candidates.map((candidate,index)=>{
          const colorDelta=colorDistance(track.last.meanColor,candidate.meanColor);
          const aspectDelta=Math.abs(track.last.aspectRatio-candidate.aspectRatio);
          const areaRatioDelta=Math.abs(track.last.pixelArea-candidate.pixelArea)/
            Math.max(track.last.pixelArea,candidate.pixelArea);
          const strictRecoveryMatch=!isRecovery||
            (colorDelta<=maxRecoveryColorDistance&&aspectDelta<=maxRecoveryAspectDelta&&
              areaRatioDelta<=maxRecoveryAreaRatioDelta);
          return {candidate,index,score:strictRecoveryMatch?score(track,candidate,fi):Infinity};
        }).filter(x=>Number.isFinite(x.score)&&candidateBestOwners.get(x.index)===track.id).sort((a,b)=>a.score-b.score);
        if(options.length>1&&Math.abs(options[0].score-options[1].score)<=ambiguityScoreMargin)
          return reject('توجد مطابقتان متقاربتان لمسار واحد؛ لا يمكن فصل المرشحات بثقة.');
        if(!options.length){
          if(fi-track.lastFrame<=maxGapFrames)next.push(track);
          continue;
        }
        const chosen=options[0];
        if(claimed.has(chosen.index))return reject('مرشح واحد يناسب أكثر من مسار؛ ظهرت مطابقة متداخلة.');
        claimed.add(chosen.index);
        const updated={...track,observations:[...track.observations,chosen.candidate],
          observationFrameIndexes:[...track.observationFrameIndexes,fi],
          last:chosen.candidate,lastFrame:fi,lastFrameIndex:fi};
        next.push(updated);
        allTracks[allTracks.findIndex(item=>item.id===track.id)]=updated;
      }
      for(let i=0;i<candidates.length;i++)if(!claimed.has(i)){
        const created={id:nextId++,observations:[candidates[i]],observationFrameIndexes:[fi],last:candidates[i],lastFrame:fi,lastFrameIndex:fi};
        next.push(created);allTracks.push(created);
      }
      tracks=next;
    }
    const summaries=allTracks.map(track=>{
      const count=track.observations.length,first=track.observations[0],last=track.observations[count-1];
      const maxDriftObserved=Math.max(...track.observations.map(item=>
        Math.hypot(item.center.x-first.center.x,item.center.y-first.center.y)));
      const maxColorObserved=Math.max(...track.observations.map(item=>colorDistance(item.meanColor,first.meanColor)));
      const maxAspectObserved=Math.max(...track.observations.map(item=>Math.abs(item.aspectRatio-first.aspectRatio)));
      const maxAreaRatioObserved=Math.max(...track.observations.map(item=>
        Math.abs(item.pixelArea-first.pixelArea)/Math.max(item.pixelArea,first.pixelArea)));
      const observedFrameIndexes=track.observationFrameIndexes.slice();
      const missingFrames=Math.max(0,minFrames-count);
      const gaps=observedFrameIndexes.slice(1).map((frameIndex,index)=>frameIndex-observedFrameIndexes[index]-1);
      const totalGapFrames=gaps.reduce((sum,gap)=>sum+gap,0);
      const recoveredAfterGap=totalGapFrames===1&&observedFrameIndexes[0]===0&&
        observedFrameIndexes[observedFrameIndexes.length-1]===minFrames-1;
      const status=count===minFrames?'persistent':
        count===minFrames-1&&missingFrames===1&&recoveredAfterGap
          ?'recovered':count===1?'transient':'intermittent';
      const frameObservations=Object.freeze(track.observations.map((candidate,index)=>Object.freeze({
        frameIndex:observedFrameIndexes[index],
        capturedAtMs:frames[observedFrameIndexes[index]]?.capturedAtMs??null,
        center:Object.freeze({...candidate.center})
      })));
      return Object.freeze({id:track.id,status,framesObserved:count,lastFrameIndex:track.lastFrameIndex??0,
        missingFrameCount:totalGapFrames,recoveredAfterGap,
        frameObservations,firstCenter:Object.freeze({...first.center}),
        lastCenter:Object.freeze({...last.center}),maxObservedDrift:maxDriftObserved,
        maxObservedColorDelta:maxColorObserved,maxObservedAspectDelta:maxAspectObserved,
        maxObservedAreaRatioDelta:maxAreaRatioObserved,
        normalizedAspectDrift:Number((maxAspectObserved/maxAspectDelta).toFixed(4)),
        normalizedAreaDrift:Number((maxAreaRatioObserved/maxAreaRatioDelta).toFixed(4)),
        shapeDriftScore:Number((maxAspectObserved/maxAspectDelta+maxAreaRatioObserved/maxAreaRatioDelta).toFixed(4)),
        shapeConsistent:maxAspectObserved<=maxAspectDelta&&maxAreaRatioObserved<=maxAreaRatioDelta,
        iconTypeRecognized:false,
        requiresUserConfirmation:true,playerIdentityVerified:false,canGuideMovement:false});
    });
    const counts={persistent:summaries.filter(x=>x.status==='persistent').length,
      recovered:summaries.filter(x=>x.status==='recovered').length,
      intermittent:summaries.filter(x=>x.status==='intermittent').length,
      transient:summaries.filter(x=>x.status==='transient').length};
    return Object.freeze({available:true,ambiguous:false,stable:counts.persistent>0,
      framesObserved:minFrames,tracks:Object.freeze(summaries),counts:Object.freeze(counts),
      iconTypeRecognized:false,playerIdentityVerified:false,canGuideMovement:false,
      source:'multi_candidate_cross_frame_spatial_color_shape_tracking',
      reason:'المسار المستعاد يعني ظهور المرشح قبل فجوة واحدة ثم عودته مع مطابقة وحيدة؛ لا يدل ذلك على نوع الأيقونة أو هوية اللاعب.'});
  }

  function analyzeChromaticCandidateSequence(frameResults,{
    nowCapturedAtMs,maxAgeMs=1500,minFrames=3,maxDrift=0.025,
    maxColorDistance=65,maxAspectDelta=0.8,maxAreaRatioDelta=0.75
  }={}){
    const reject=reason=>({available:false,ambiguous:true,stable:false,
      iconTypeRecognized:false,playerIdentityVerified:false,canGuideMovement:false,reason});
    if(!Array.isArray(frameResults)||!Number.isFinite(nowCapturedAtMs)||
      !Number.isFinite(maxAgeMs)||maxAgeMs<=0||!Number.isInteger(minFrames)||minFrames<2||
      frameResults.length<minFrames)return reject('بيانات الإطارات أو توقيتها غير كافية للمقارنة الملونة.');
    const frames=frameResults.slice(-minFrames);
    if(frames.some(frame=>!frame||frame.available===false||frame.scanComplete===false||
      frame.ambiguous===true||frame.truncated===true||frame.diagnostics?.truncated===true))
      return reject('أحد الإطارات الملونة غير متاح أو ملتبس أو مقتطع؛ رُفض التحليل المباشر.');
    let previous=-Infinity;
    for(const frame of frames){
      if(!Number.isFinite(frame?.capturedAtMs)||frame.capturedAtMs<=previous)
        return reject('توقيت الإطارات الملونة غير متتابع.');
      if(nowCapturedAtMs<frame.capturedAtMs||nowCapturedAtMs-frame.capturedAtMs>maxAgeMs)
        return reject('أحد الإطارات الملونة قديم؛ أعد الالتقاط.');
      previous=frame.capturedAtMs;
    }
    const tracking=trackChromaticCandidatesAcrossFrames(frames,{minFrames,maxDrift,maxColorDistance,maxAspectDelta,maxAreaRatioDelta});
    if(!tracking.available)return tracking;
    return Object.freeze({...tracking,firstFrameCapturedAtMs:frames[0].capturedAtMs,
      latestFrameCapturedAtMs:frames[frames.length-1].capturedAtMs,
      iconTypeRecognized:false,playerIdentityVerified:false,canGuideMovement:false});
  }


  function analyzeMarkerFrameSequence(frameResults,{nowCapturedAtMs,maxAgeMs=1500,maxFrameGapMs=750,minFrames=3,maxDrift=0.025}={}){
    const reject=reason=>({available:false,ambiguous:true,stable:false,playerIdentityVerified:false,canGuideMovement:false,reason});
    if(!Array.isArray(frameResults)||!Number.isFinite(nowCapturedAtMs)||
      !Number.isFinite(maxAgeMs)||maxAgeMs<=0||!Number.isFinite(maxFrameGapMs)||maxFrameGapMs<=0||
      !Number.isInteger(minFrames)||minFrames<2||frameResults.length<minFrames)
      return reject('بيانات الإطارات أو توقيتها غير كافية.');
    const frames=frameResults.slice(-minFrames);
    let previous=-Infinity;
    let previousDimensions=null;
    for(const frame of frames){
      if(!frame||!Number.isFinite(frame.capturedAtMs)||frame.capturedAtMs<=previous)
        return reject('الإطارات ليست متتابعة زمنياً أو تحمل توقيتاً غير صالح.');
      if(previous!==-Infinity&&frame.capturedAtMs-previous>maxFrameGapMs)
        return reject('فجوة زمنية كبيرة بين الإطارات؛ قد تكون إطارات مفقودة، أُلغيت المقارنة.');
      if(nowCapturedAtMs<frame.capturedAtMs||nowCapturedAtMs-frame.capturedAtMs>maxAgeMs)
        return reject('أحد الإطارات قديم؛ أعد الالتقاط قبل اعتماد النتيجة.');
      const hasWidth=Number.isFinite(frame.imageWidth),hasHeight=Number.isFinite(frame.imageHeight);
      if(hasWidth!==hasHeight||(hasWidth&&(frame.imageWidth<=0||frame.imageHeight<=0)))
        return reject('أبعاد أحد الإطارات غير مكتملة أو غير صالحة.');
      if(hasWidth){
        const dimensions=frame.imageWidth+'x'+frame.imageHeight;
        if(previousDimensions!==null&&dimensions!==previousDimensions)
          return reject('تغيّرت أبعاد الصورة بين الإطارات؛ أُلغيت المقارنة.');
        previousDimensions=dimensions;
      }
      previous=frame.capturedAtMs;
    }
    const tracking=trackMarkerAcrossFrames(frames,{minFrames,maxDrift});
    if(!tracking.available)return tracking;
    return Object.freeze({...tracking,
      trackedFrames:Object.freeze(tracking.trackedCenters.map((center,index)=>Object.freeze({
        frameCapturedAtMs:frames[index].capturedAtMs,center
      }))),
      firstFrameCapturedAtMs:frames[0].capturedAtMs,
      latestFrameCapturedAtMs:frames[frames.length-1].capturedAtMs,
      playerIdentityVerified:false,canGuideMovement:false,
      reason:'التتبع ثابت وحديث زمنياً، لكنه يظل مرشحاً بصرياً لا هوية مؤكدة للاعب.'});
  }

  function assessMarkerMotionRelativeToBackground(frameResults,backgroundMotion,{
    backgroundRotation=null,backgroundScale=null,rect={left:0,top:0,right:1,bottom:1},
    minFrames=3,maxFrameGapMs=750,maxVectorDeviationPixels=2.5,minMotionPixels=1.5
  }={}){
    const reject=reason=>({available:false,ambiguous:true,stable:false,transitions:0,
      relativeDisplacementPixels:null,cameraMotionSeparated:false,worldMotionVerified:false,
      canGuideMovement:false,reason});
    if(!Array.isArray(frameResults)||!Array.isArray(backgroundMotion)||
      !Number.isInteger(minFrames)||minFrames<2||frameResults.length<minFrames||
      backgroundMotion.length<minFrames-1||!Number.isFinite(maxFrameGapMs)||maxFrameGapMs<=0||
      !Number.isFinite(maxVectorDeviationPixels)||maxVectorDeviationPixels<=0||
      !Number.isFinite(minMotionPixels)||minMotionPixels<0)
      return reject('عدد الإطارات أو تقديرات حركة الخلفية غير كافٍ.');
    const frames=frameResults.slice(-minFrames);
    let previous=-Infinity;
    for(const frame of frames){
      if(!frame||!Number.isFinite(frame.capturedAtMs)||frame.capturedAtMs<=previous||
        !Number.isFinite(frame.imageWidth)||frame.imageWidth<=0||
        !Number.isFinite(frame.imageHeight)||frame.imageHeight<=0||
        !Array.isArray(frame.candidates)||frame.candidates.length!==1||
        !frame.candidates[0]?.center||
        !Number.isFinite(frame.candidates[0].center.x)||!Number.isFinite(frame.candidates[0].center.y)||
        frame.candidates[0].center.x<0||frame.candidates[0].center.x>1||
        frame.candidates[0].center.y<0||frame.candidates[0].center.y>1)
        return reject('يلزم مرشح واحد صالح وأبعاد وتوقيت صحيح في كل إطار.');
      if(previous!==-Infinity&&frame.capturedAtMs-previous>maxFrameGapMs)
        return reject('الفاصل الزمني بين الإطارات كبير؛ أُلغيت مقارنة الحركة.');
      previous=frame.capturedAtMs;
    }
    if(backgroundRotation!==null){
      if(!Array.isArray(backgroundRotation)||backgroundRotation.length<minFrames-1)
        return reject('تقديرات دوران الخلفية غير مكتملة؛ أُلغيت مقارنة الحركة.');
      for(let index=0;index<minFrames-1;index++){
        const rotation=backgroundRotation[index],before=frames[index],after=frames[index+1];
        if(!rotation||rotation.available!==true||!Number.isFinite(rotation.rotationDegrees)||
          !Number.isFinite(rotation.dx)||!Number.isFinite(rotation.dy)||
          rotation.fromCapturedAtMs!==before.capturedAtMs||rotation.toCapturedAtMs!==after.capturedAtMs)
          return reject('تقدير دوران الخلفية مفقود أو غير متزامن؛ أُلغيت مقارنة الحركة.');
      }
    }
    if(backgroundScale!==null){
      if(!Array.isArray(backgroundScale)||backgroundScale.length<minFrames-1)
        return reject('تقديرات مقياس الخلفية غير مكتملة؛ أُلغيت مقارنة الحركة.');
      for(let index=0;index<minFrames-1;index++){
        const scale=backgroundScale[index],before=frames[index],after=frames[index+1];
        if(!scale||scale.available!==true||!Number.isFinite(scale.scale)||
          scale.fromCapturedAtMs!==before.capturedAtMs||scale.toCapturedAtMs!==after.capturedAtMs)
          return reject('تقدير مقياس الخلفية مفقود أو لا يطابق توقيت الإطارات.');
        if(Math.abs(scale.scale-1)>0.015)
          return reject('تغير مقياس الخلفية خارج حد التعادل؛ لا يمكن دمج تقديرات المقياس والدوران المستقلة بأمان.');
      }
    }
    const transitions=[];
    for(let index=1;index<frames.length;index++){
      const before=frames[index-1],after=frames[index],background=backgroundMotion[index-1];
      if(before.imageWidth!==after.imageWidth||before.imageHeight!==after.imageHeight)
        return reject('تغيرت أبعاد الإطارات؛ لا يمكن مقارنة الإزاحات.');
      if(!background||background.available!==true||
        !Number.isFinite(background.dx)||!Number.isFinite(background.dy)||
        background.fromCapturedAtMs!==before.capturedAtMs||background.toCapturedAtMs!==after.capturedAtMs)
        return reject('تقدير حركة الخلفية لإحدى الفترات غير متاح أو لا يطابق توقيت الإطارات.');
      const markerDx=(after.candidates[0].center.x-before.candidates[0].center.x)*before.imageWidth;
      const markerDy=(after.candidates[0].center.y-before.candidates[0].center.y)*before.imageHeight;
      let expectedBackgroundDx=background.dx,expectedBackgroundDy=background.dy;
      const rotation=Array.isArray(backgroundRotation)?backgroundRotation[index-1]:null;
      if(rotation){
        if(rotation.available!==true||!Number.isFinite(rotation.rotationDegrees)||
          !Number.isFinite(rotation.dx)||!Number.isFinite(rotation.dy)||
          !rect||![rect.left,rect.top,rect.right,rect.bottom].every(Number.isFinite)||
          rect.left<0||rect.top<0||rect.right>1||rect.bottom>1||
          rect.right<=rect.left||rect.bottom<=rect.top)
          return reject('تقدير دوران الخلفية أو منطقة الدوران غير صالح؛ أُلغيت إزالة أثر الكاميرا.');
        if((Number.isFinite(rotation.fromCapturedAtMs)&&rotation.fromCapturedAtMs!==before.capturedAtMs)||
          (Number.isFinite(rotation.toCapturedAtMs)&&rotation.toCapturedAtMs!==after.capturedAtMs))
          return reject('توقيت تقدير دوران الخلفية لا يطابق الإطارات.');
        const centerX=(rect.left+rect.right)*0.5*before.imageWidth;
        const centerY=(rect.top+rect.bottom)*0.5*before.imageHeight;
        const oldX=before.candidates[0].center.x*before.imageWidth-centerX;
        const oldY=before.candidates[0].center.y*before.imageHeight-centerY;
        const radians=rotation.rotationDegrees*Math.PI/180;
        const rotatedX=oldX*Math.cos(radians)-oldY*Math.sin(radians);
        const rotatedY=oldX*Math.sin(radians)+oldY*Math.cos(radians);
        expectedBackgroundDx=rotatedX-oldX+rotation.dx;
        expectedBackgroundDy=rotatedY-oldY+rotation.dy;
      }
      const relativeDx=markerDx-expectedBackgroundDx,relativeDy=markerDy-expectedBackgroundDy;
      transitions.push({fromFrame:index,toFrame:index+1,markerDx,markerDy,
        backgroundDx:expectedBackgroundDx,backgroundDy:expectedBackgroundDy,
        relativeDx,relativeDy,magnitude:Math.hypot(relativeDx,relativeDy)});
    }
    const meanDx=transitions.reduce((sum,item)=>sum+item.relativeDx,0)/transitions.length;
    const meanDy=transitions.reduce((sum,item)=>sum+item.relativeDy,0)/transitions.length;
    const deviations=transitions.map(item=>Math.hypot(item.relativeDx-meanDx,item.relativeDy-meanDy));
    const maxDeviation=Math.max(...deviations);
    const meanMagnitude=Math.hypot(meanDx,meanDy);
    const stable=maxDeviation<=maxVectorDeviationPixels;
    return Object.freeze({
      available:true,ambiguous:false,stable,transitions:transitions.length,
      relativeDisplacementPixels:Object.freeze({x:Number(meanDx.toFixed(2)),y:Number(meanDy.toFixed(2))}),
      meanRelativeMagnitudePixels:Number(meanMagnitude.toFixed(2)),
      maxVectorDeviationPixels:Number(maxDeviation.toFixed(2)),
      relativeMotionObserved:meanMagnitude>=minMotionPixels,
      transitionSamples:Object.freeze(transitions.map(item=>Object.freeze({
        fromFrame:item.fromFrame,toFrame:item.toFrame,
        markerDeltaPixels:Object.freeze({x:Number(item.markerDx.toFixed(2)),y:Number(item.markerDy.toFixed(2))}),
        backgroundDeltaPixels:Object.freeze({x:Number(item.backgroundDx.toFixed(2)),y:Number(item.backgroundDy.toFixed(2))}),
        relativeDeltaPixels:Object.freeze({x:Number(item.relativeDx.toFixed(2)),y:Number(item.relativeDy.toFixed(2))})
      }))),
      rotationCompensated:Array.isArray(backgroundRotation)&&backgroundRotation.length>=minFrames-1&&backgroundRotation.slice(0,minFrames-1).every(item=>item?.available===true&&Number.isFinite(item.rotationDegrees)),
      cameraMotionSeparated:false,worldMotionVerified:false,
      playerIdentityVerified:false,canGuideMovement:false,requiresVisualReview:true,
      reason:stable?'تم حساب إزاحة المرشح نسبةً إلى تقدير انتقال الخلفية؛ لا يثبت ذلك حركة الشخصية أو يفصل دوران الكاميرا بالكامل.'
        :'إزاحة المرشح النسبية غير متسقة بين الفترات؛ لا يمكن تفسيرها كحركة للشخصية.'
    });
  }


  function corroborateMinimapMarkerDetectors({brightResult,chromaticResult,brightFrameCapturedAtMs,chromaticFrameCapturedAtMs,maxDistance=0.012,ambiguityMargin=0.002}={}){
    const reject=reason=>Object.freeze({available:false,corroborated:false,playerIdentityVerified:false,canGuideMovement:false,reason});
    if(!Number.isFinite(brightFrameCapturedAtMs)||brightFrameCapturedAtMs<=0||
      !Number.isFinite(chromaticFrameCapturedAtMs)||chromaticFrameCapturedAtMs!==brightFrameCapturedAtMs)
      return reject('تحليلا السطوع واللون لا يعودان إلى الإطار نفسه؛ أُلغيت المطابقة المتقاطعة.');
    if(!Number.isFinite(maxDistance)||maxDistance<=0||maxDistance>0.1||
      !Number.isFinite(ambiguityMargin)||ambiguityMargin<0||ambiguityMargin>maxDistance)
      return reject('حدود المطابقة المتقاطعة غير صالحة.');
    const bright=brightResult?.candidates,chromatic=chromaticResult?.candidates;
    const valid=c=>c?.center&&Number.isFinite(c.center.x)&&Number.isFinite(c.center.y)&&
      c.center.x>=0&&c.center.x<=1&&c.center.y>=0&&c.center.y<=1;
    if(brightResult?.available!==true||chromaticResult?.available!==true||
      brightResult?.ambiguous===true||chromaticResult?.ambiguous===true||
      brightResult?.truncated===true||chromaticResult?.truncated===true||
      brightResult?.diagnostics?.truncated===true||chromaticResult?.diagnostics?.truncated===true||
      !Array.isArray(bright)||!bright.length||!Array.isArray(chromatic)||!chromatic.length||
      bright.some(c=>!valid(c))||chromatic.some(c=>!valid(c)))
      return reject('يلزم وجود مرشحات صالحة من كاشفي السطوع واللون في الإطار نفسه.');
    if((Number.isFinite(brightResult.frameCapturedAtMs)&&brightResult.frameCapturedAtMs!==brightFrameCapturedAtMs)||
      (Number.isFinite(chromaticResult.frameCapturedAtMs)&&chromaticResult.frameCapturedAtMs!==chromaticFrameCapturedAtMs))
      return reject('توقيت الإطار المرفق بنتيجة أحد الكاشفين لا يطابق توقيت المطابقة؛ أُلغيت النتيجة.');
    const pairs=[];
    for(let bi=0;bi<bright.length;bi++)for(let ci=0;ci<chromatic.length;ci++){
      const distance=Math.hypot(bright[bi].center.x-chromatic[ci].center.x,
        bright[bi].center.y-chromatic[ci].center.y);
      if(distance<=maxDistance)pairs.push({brightIndex:bi,chromaticIndex:ci,distance});
    }
    pairs.sort((a,b)=>a.distance-b.distance);
    if(!pairs.length)return reject('لم يتطابق أي مرشح ساطع مع مرشح ملون ضمن هامش الموقع المحدد.');
    if(pairs.length!==1)
      return Object.freeze({...reject('توجد عدة أزواج متوافقة بين الكاشفين؛ لا يمكن اختيار موقع واحد دون افتراض هوية غير مثبتة.'),matchingPairCount:pairs.length});
    const match=pairs[0];
    if(pairs.some(pair=>pair!==match&&(pair.brightIndex===match.brightIndex||pair.chromaticIndex===match.chromaticIndex)))
      return reject('يتنافس أكثر من مرشح من أحد الكاشفين على المرشح المقابل؛ أُلغيت المطابقة.');
    return Object.freeze({available:true,corroborated:true,frameCapturedAtMs:brightFrameCapturedAtMs,
      brightCandidateIndex:match.brightIndex,chromaticCandidateIndex:match.chromaticIndex,
      center:Object.freeze({x:(bright[match.brightIndex].center.x+chromatic[match.chromaticIndex].center.x)/2,
        y:(bright[match.brightIndex].center.y+chromatic[match.chromaticIndex].center.y)/2}),
      normalizedDistance:Number(match.distance.toFixed(6)),
      evidence:'same_frame_bright_and_chromatic_detector_agreement',
      playerIdentityVerified:false,canGuideMovement:false,
      reason:'اتفق كاشف السطوع وكاشف اللون على الموقع نفسه في الإطار ذاته؛ هذا يعزز وجود مرشح بصري مشترك لكنه لا يثبت أنه مؤشر اللاعب.'});
  }

  function compareMarkerColorDescriptor(candidate,reference,{
    maxChromaticityDistance=0.08,maxLuminanceDelta=0.25
  }={}){
    const reject=reason=>Object.freeze({available:false,colorSimilar:false,
      playerIdentityVerified:false,canGuideMovement:false,reason});
    const valid=value=>value&&value.version===1&&value.chromaticity&&
      ['r','g','b'].every(key=>Number.isFinite(value.chromaticity[key])&&
        value.chromaticity[key]>=0&&value.chromaticity[key]<=1)&&
      Math.abs(value.chromaticity.r+value.chromaticity.g+value.chromaticity.b-1)<=0.015&&
      Number.isFinite(value.meanLuminance)&&value.meanLuminance>=0&&value.meanLuminance<=1;
    if(!valid(candidate)||!valid(reference))return reject('وصف اللون المرشح أو المرجعي غير صالح.');
    if(!Number.isFinite(maxChromaticityDistance)||maxChromaticityDistance<0||maxChromaticityDistance>1||
      !Number.isFinite(maxLuminanceDelta)||maxLuminanceDelta<0||maxLuminanceDelta>1)
      return reject('حدود مقارنة اللون غير صالحة.');
    const chromaticityDistance=Math.hypot(
      candidate.chromaticity.r-reference.chromaticity.r,
      candidate.chromaticity.g-reference.chromaticity.g,
      candidate.chromaticity.b-reference.chromaticity.b);
    const luminanceDelta=Math.abs(candidate.meanLuminance-reference.meanLuminance);
    const colorSimilar=chromaticityDistance<=maxChromaticityDistance&&luminanceDelta<=maxLuminanceDelta;
    return Object.freeze({available:true,colorSimilar,
      chromaticityDistance:Number(chromaticityDistance.toFixed(4)),
      luminanceDelta:Number(luminanceDelta.toFixed(4)),
      playerIdentityVerified:false,canGuideMovement:false,
      evidence:'color_descriptor_similarity_only',
      reason:colorSimilar
        ?'اللون قريب من العينة ضمن الحدود؛ اللون وحده لا يحدد هوية الأيقونة.'
        :'اللون خارج حدود العينة؛ رُفض التشابه اللوني.'});
  }

  function compareMarkerShapeDescriptor(candidate,reference,{
    maxCompactnessDelta=0.12,maxNormalizedDimensionDelta=0.15
  }={}){
    const reject=reason=>Object.freeze({available:false,shapeSimilar:false,
      playerIdentityVerified:false,canGuideMovement:false,reason});
    const valid=shape=>shape&&shape.version===1&&
      Number.isFinite(shape.compactness)&&shape.compactness>0&&shape.compactness<=1&&
      Number.isFinite(shape.normalizedWidth)&&shape.normalizedWidth>0&&shape.normalizedWidth<=1&&
      Number.isFinite(shape.normalizedHeight)&&shape.normalizedHeight>0&&shape.normalizedHeight<=1;
    if(!valid(candidate)||!valid(reference))return reject('وصف الشكل المرشح أو المرجعي غير صالح أو غير مدعوم.');
    if(!Number.isFinite(maxCompactnessDelta)||maxCompactnessDelta<0||maxCompactnessDelta>1||
      !Number.isFinite(maxNormalizedDimensionDelta)||maxNormalizedDimensionDelta<0||maxNormalizedDimensionDelta>1)
      return reject('حدود مقارنة الشكل غير صالحة.');
    const compactnessDelta=Math.abs(candidate.compactness-reference.compactness);
    const widthDelta=Math.abs(candidate.normalizedWidth-reference.normalizedWidth);
    const heightDelta=Math.abs(candidate.normalizedHeight-reference.normalizedHeight);
    const shapeSimilar=compactnessDelta<=maxCompactnessDelta&&
      widthDelta<=maxNormalizedDimensionDelta&&heightDelta<=maxNormalizedDimensionDelta;
    return Object.freeze({available:true,shapeSimilar,
      compactnessDelta:Number(compactnessDelta.toFixed(4)),
      normalizedWidthDelta:Number(widthDelta.toFixed(4)),
      normalizedHeightDelta:Number(heightDelta.toFixed(4)),
      playerIdentityVerified:false,canGuideMovement:false,
      evidence:'shape_descriptor_similarity_only',
      reason:shapeSimilar
        ?'الشكل قريب من الوصف المرجعي ضمن الحدود المحددة؛ التشابه الهندسي لا يحدد نوع الأيقونة أو هوية اللاعب.'
        :'الشكل خارج حدود الوصف المرجعي؛ رُفض التشابه الهندسي دون استنتاج هوية بديلة.'});
  }

  function assessMarkerReferenceSequence({frames,referenceFrames,minFrames=3,maxFrameGapMs=750,maxCompactnessDelta=0.12,maxNormalizedDimensionDelta=0.15}={}){
    const reject=reason=>Object.freeze({available:false,shapeSimilar:false,matchedFrameCount:0,
      playerIdentityVerified:false,canGuideMovement:false,reason});
    if(!Array.isArray(frames)||!Array.isArray(referenceFrames)||!Number.isInteger(minFrames)||minFrames<3||
      frames.length<minFrames||referenceFrames.length<minFrames)
      return reject('يلزم توفر عدد كافٍ من إطارات المرشح والعينة المرجعية.');
    if(!Number.isFinite(maxFrameGapMs)||maxFrameGapMs<=0||maxFrameGapMs>5000)
      return reject('الحد الأقصى للفاصل الزمني بين الإطارات غير صالح.');
    const current=frames.slice(-minFrames),reference=referenceFrames.slice(-minFrames);
    let previousCurrent=-Infinity,previousReference=-Infinity;
    const comparisons=[];
    for(let i=0;i<minFrames;i++){
      const frame=current[i],sample=reference[i];
      if(!frame||!sample||!Number.isFinite(frame.frameCapturedAtMs)||
        !Number.isFinite(sample.frameCapturedAtMs)||frame.frameCapturedAtMs<=previousCurrent||
        sample.frameCapturedAtMs<=previousReference||
        (i>0&&(frame.frameCapturedAtMs-previousCurrent>maxFrameGapMs||
          sample.frameCapturedAtMs-previousReference>maxFrameGapMs))||
        !frame.shapeDescriptor||!sample.shapeDescriptor)
        return reject('توقيت أو وصف أحد إطارات العينة المرجعية غير صالح أو يتضمن فجوة زمنية كبيرة.');
      previousCurrent=frame.frameCapturedAtMs;previousReference=sample.frameCapturedAtMs;
      const comparison=compareMarkerShapeDescriptor(frame.shapeDescriptor,sample.shapeDescriptor,
        {maxCompactnessDelta,maxNormalizedDimensionDelta});
      if(!comparison.available)return reject(comparison.reason);
      comparisons.push(comparison);
    }
    const matchedFrameCount=comparisons.filter(item=>item.shapeSimilar).length;
    const shapeSimilar=matchedFrameCount===minFrames;
    return Object.freeze({available:true,shapeSimilar,matchedFrameCount,requiredFrameCount:minFrames,
      comparisons:Object.freeze(comparisons),playerIdentityVerified:false,canGuideMovement:false,
      evidence:'multi_frame_reference_shape_similarity_only',
      reason:shapeSimilar
        ?'تطابقت الخصائص الهندسية مع العينة المرجعية في جميع الإطارات؛ هذا تشابه متعدد الإطارات ولا يثبت هوية أيقونة اللاعب.'
        :'لم تتطابق الخصائص الهندسية مع العينة المرجعية في جميع الإطارات؛ رُفض اعتماد التشابه.'});
  }

  function assessUniqueMarkerReferenceMatch({candidateSequences,referenceFrames,minFrames=3,maxFrameGapMs=750,maxCompactnessDelta=0.12,maxNormalizedDimensionDelta=0.15}={}){
    const reject=reason=>Object.freeze({available:false,ambiguous:true,shapeSimilar:false,
      matchedCandidateId:null,matchCount:0,playerIdentityVerified:false,canGuideMovement:false,reason});
    if(!Array.isArray(candidateSequences)||candidateSequences.length===0||
      !Array.isArray(referenceFrames)||!Number.isInteger(minFrames)||minFrames<3)
      return reject('قوائم المرشحين أو العينة المرجعية غير مكتملة.');
    const ids=new Set();
    const matches=[];
    for(const entry of candidateSequences){
      if(!entry||typeof entry.id!=='string'||!entry.id.trim()||ids.has(entry.id)||
        !Array.isArray(entry.frames))return reject('معرّفات المرشحين مفقودة أو مكررة أو تسلسل الإطارات غير صالح.');
      ids.add(entry.id);
      const assessment=assessMarkerReferenceSequence({frames:entry.frames,referenceFrames,minFrames,maxFrameGapMs,
        maxCompactnessDelta,maxNormalizedDimensionDelta});
      if(assessment.available&&assessment.shapeSimilar)matches.push({id:entry.id,assessment});
    }
    if(matches.length!==1)return Object.freeze({available:true,ambiguous:matches.length>1,
      shapeSimilar:false,matchedCandidateId:null,matchCount:matches.length,
      playerIdentityVerified:false,canGuideMovement:false,
      reason:matches.length>1
        ?'أكثر من مرشح يطابق العينة المرجعية؛ رُفض الاختيار بسبب الالتباس.'
        :'لا يوجد مرشح وحيد يطابق العينة المرجعية ضمن الحدود المحددة.'});
    return Object.freeze({available:true,ambiguous:false,shapeSimilar:true,
      matchedCandidateId:matches[0].id,matchCount:1,
      comparison:matches[0].assessment,playerIdentityVerified:false,canGuideMovement:false,
      evidence:'unique_geometric_reference_match_only',
      reason:'وُجد مرشح هندسي وحيد مطابق للعينة؛ هذا لا يثبت أن الأيقونة هي مؤشر اللاعب ولا يسمح بتوجيه الحركة.'});
  }

  function assessCombinedMarkerReferenceMatch({candidateSequences,referenceFrames,minFrames=3,maxFrameGapMs=750,
    maxCompactnessDelta=0.12,maxNormalizedDimensionDelta=0.15,
    maxChromaticityDistance=0.08,maxLuminanceDelta=0.25}={}){
    const reject=reason=>Object.freeze({available:false,ambiguous:true,matchedCandidateId:null,
      matchCount:0,playerIdentityVerified:false,canGuideMovement:false,reason});
    if(!Array.isArray(candidateSequences)||candidateSequences.length===0||
      !Array.isArray(referenceFrames)||!Number.isInteger(minFrames)||minFrames<3||referenceFrames.length<minFrames)
      return reject('قوائم المرشحين أو العينة المرجعية غير مكتملة.');
    if(!Number.isFinite(maxFrameGapMs)||maxFrameGapMs<=0||maxFrameGapMs>5000)
      return reject('الحد الأقصى للفاصل الزمني بين الإطارات غير صالح.');
    const ids=new Set(),matches=[];
    for(const entry of candidateSequences){
      if(!entry||typeof entry.id!=='string'||!entry.id.trim()||ids.has(entry.id)||!Array.isArray(entry.frames))
        return reject('معرّفات المرشحين مفقودة أو مكررة أو تسلسل الإطارات غير صالح.');
      ids.add(entry.id);
      const frames=entry.frames.slice(-minFrames),samples=referenceFrames.slice(-minFrames);
      if(frames.length!==minFrames)continue;
      let previous=-Infinity,previousSample=-Infinity,matched=true;
      for(let i=0;i<minFrames;i++){
        const frame=frames[i],sample=samples[i];
        if(!frame||!sample||!Number.isFinite(frame.frameCapturedAtMs)||!Number.isFinite(sample.frameCapturedAtMs)||
          frame.frameCapturedAtMs<=previous||sample.frameCapturedAtMs<=previousSample||
          (i>0&&(frame.frameCapturedAtMs-previous>maxFrameGapMs||
            sample.frameCapturedAtMs-previousSample>maxFrameGapMs))){matched=false;break;}
        previous=frame.frameCapturedAtMs;previousSample=sample.frameCapturedAtMs;
        const shape=compareMarkerShapeDescriptor(frame.shapeDescriptor,sample.shapeDescriptor,
          {maxCompactnessDelta,maxNormalizedDimensionDelta});
        const color=compareMarkerColorDescriptor(frame.colorDescriptor,sample.colorDescriptor,
          {maxChromaticityDistance,maxLuminanceDelta});
        if(!shape.available||!color.available||!shape.shapeSimilar||!color.colorSimilar){matched=false;break;}
      }
      if(matched)matches.push(entry.id);
    }
    if(matches.length!==1)return Object.freeze({available:true,ambiguous:matches.length>1,
      matchedCandidateId:null,matchCount:matches.length,playerIdentityVerified:false,canGuideMovement:false,
      evidence:'combined_shape_color_similarity_only',
      reason:matches.length>1?'تطابق أكثر من مرشح هندسياً ولونياً؛ رُفض الاختيار بسبب الالتباس.':
        'لم يوجد مرشح وحيد يطابق الخصائص الهندسية واللونية عبر جميع الإطارات.'});
    return Object.freeze({available:true,ambiguous:false,matchedCandidateId:matches[0],matchCount:1,
      playerIdentityVerified:false,canGuideMovement:false,evidence:'unique_combined_shape_color_similarity_only',
      reason:'وُجد مرشح وحيد مطابق للشكل واللون عبر الإطارات؛ هذا تشابه وصفي لا يثبت هوية اللاعب ولا يسمح بتوجيه الحركة.'});
  }

  function confirmTrackedPlayerMarker(tracking,{userConfirmed=false}={}){
    if(!tracking?.available||!tracking.stable||tracking.ambiguous||userConfirmed!==true){
      return {available:false,playerIdentityVerified:false,canGuideMovement:false,
        reason:'لا يمكن اعتماد هوية المؤشر دون تتبع صالح وتأكيد صريح من المستخدم.'};
    }
    return Object.freeze({available:true,center:Object.freeze({...tracking.center}),
      framesObserved:tracking.framesObserved,playerIdentityVerified:false,
      userConfirmedCandidate:true,identityEvidence:'user_attested_visual_candidate',
      confirmedBy:'explicit_user_confirmation',canGuideMovement:false,
      reason:'أكد المستخدم أن هذا المرشح يبدو كمؤشر اللاعب؛ هذا إسناد يدوي وليس تحققاً آلياً مستقلاً من الهوية، ولا يثبت اتجاه المواجهة أو يسمح بتوجيه الحركة.'});
  }

  function solve3(matrix,values){
    const a=matrix.map((row,i)=>[...row,values[i]]);
    for(let col=0;col<3;col++){
      let pivot=col;
      for(let row=col+1;row<3;row++)if(Math.abs(a[row][col])>Math.abs(a[pivot][col]))pivot=row;
      if(Math.abs(a[pivot][col])<1e-9)throw new RangeError('نقاط المعايرة متطابقة أو على خط واحد.');
      [a[col],a[pivot]]=[a[pivot],a[col]];
      const divisor=a[col][col];
      for(let j=col;j<4;j++)a[col][j]/=divisor;
      for(let row=0;row<3;row++){
        if(row===col)continue;
        const factor=a[row][col];
        for(let j=col;j<4;j++)a[row][j]-=factor*a[col][j];
      }
    }
    return a.map(row=>row[3]);
  }


  function convexHull(points){
    const sorted=points.map(p=>({x:p.x,y:p.y})).sort((a,b)=>a.x-b.x||a.y-b.y);
    const cross=(o,a,b)=>(a.x-o.x)*(b.y-o.y)-(a.y-o.y)*(b.x-o.x);
    const lower=[];
    for(const p of sorted){
      while(lower.length>=2&&cross(lower[lower.length-2],lower[lower.length-1],p)<=1e-12)lower.pop();
      lower.push(p);
    }
    const upper=[];
    for(let i=sorted.length-1;i>=0;i--){
      const p=sorted[i];
      while(upper.length>=2&&cross(upper[upper.length-2],upper[upper.length-1],p)<=1e-12)upper.pop();
      upper.push(p);
    }
    lower.pop();upper.pop();
    return lower.concat(upper);
  }

  function pointInsideConvexHull(value,hull,epsilon=1e-9){
    if(!value||!Number.isFinite(value.x)||!Number.isFinite(value.y)||!Array.isArray(hull)||hull.length<3)return false;
    let sign=0;
    for(let i=0;i<hull.length;i++){
      const a=hull[i],b=hull[(i+1)%hull.length];
      const cross=(b.x-a.x)*(value.y-a.y)-(b.y-a.y)*(value.x-a.x);
      if(Math.abs(cross)<=epsilon)continue;
      const current=Math.sign(cross);
      if(sign&&current!==sign)return false;
      sign=current;
    }
    return sign!==0;
  }


  function assessCalibrationSnapshotStability(snapshots,{
    minFrames=3,maxPointDrift=0.008,maxSnapshotGapMs=1500
  }={}){
    const reject=reason=>Object.freeze({available:false,stable:false,
      requiresUserConfirmation:true,canGuideMovement:false,reason});
    if(!Array.isArray(snapshots)||snapshots.length<minFrames||!Number.isInteger(minFrames)||minFrames<3)
      return reject('يلزم ثلاث لقطات معايرة متتابعة على الأقل.');
    if(!Number.isFinite(maxPointDrift)||maxPointDrift<=0||maxPointDrift>0.05||
      !Number.isFinite(maxSnapshotGapMs)||maxSnapshotGapMs<=0)
      return reject('حدود استقرار اللقطات غير صالحة.');
    const selected=snapshots.slice(0,minFrames);
    const times=selected.map(item=>item?.capturedAtMs);
    if(times.some((time,index)=>!Number.isFinite(time)||(index>0&&
      (time<=times[index-1]||time-times[index-1]>maxSnapshotGapMs))))
      return reject('توقيت اللقطات غير متتابع أو توجد فجوة زمنية كبيرة.');
    const first=selected[0]?.anchors;
    if(!Array.isArray(first)||first.length<4)
      return reject('كل لقطة تحتاج أربع نقاط مرجعية على الأقل.');
    const referenceIds=first.map(anchor=>anchor?.referenceId);
    if(referenceIds.some(id=>typeof id!=='string'||!id.trim())||
      new Set(referenceIds).size!==referenceIds.length)
      return reject('معرّفات نقاط اللقطة الأولى مفقودة أو مكررة.');
    const positions=new Map(referenceIds.map(id=>[id,[]]));
    for(let frameIndex=0;frameIndex<selected.length;frameIndex++){
      const anchors=selected[frameIndex]?.anchors;
      if(!Array.isArray(anchors)||anchors.length!==referenceIds.length)
        return reject('عدد نقاط المعايرة تغيّر بين اللقطات.');
      const byId=new Map();
      for(const anchor of anchors){
        const id=anchor?.referenceId;
        if(typeof id!=='string'||!positions.has(id)||byId.has(id)||
          !Number.isFinite(anchor.minimap?.x)||!Number.isFinite(anchor.minimap?.y)||
          anchor.minimap.x<0||anchor.minimap.x>1||anchor.minimap.y<0||anchor.minimap.y>1)
          return reject('إحدى اللقطات تحتوي نقطة مفقودة أو مكررة أو إحداثيات غير صالحة.');
        byId.set(id,anchor);
      }
      if(byId.size!==positions.size)return reject('مراجع نقاط المعايرة لا تتطابق بين اللقطات.');
      for(const id of referenceIds)positions.get(id).push(byId.get(id).minimap);
    }
    const diagnostics=referenceIds.map(referenceId=>{
      const points=positions.get(referenceId);
      const mean={x:points.reduce((sum,p)=>sum+p.x,0)/points.length,
        y:points.reduce((sum,p)=>sum+p.y,0)/points.length};
      const deviations=points.map(p=>Math.hypot(p.x-mean.x,p.y-mean.y));
      return Object.freeze({referenceId,mean:Object.freeze(mean),
        maxDeviation:Math.max(...deviations),meanDeviation:deviations.reduce((a,b)=>a+b,0)/deviations.length});
    });
    const maxObservedDrift=Math.max(...diagnostics.map(item=>item.maxDeviation));
    const stable=maxObservedDrift<=maxPointDrift;
    return Object.freeze({available:true,stable,status:stable?'stable_for_manual_review':'unstable',
      framesObserved:selected.length,referenceCount:referenceIds.length,
      frameTimestamps:Object.freeze(times),maxObservedDrift,maxPointDrift,
      pointDiagnostics:Object.freeze(diagnostics),requiresUserConfirmation:true,
      canGuideMovement:false,
      reason:stable
        ?'إحداثيات النقاط متقاربة عبر اللقطات المحددة؛ يلزم تأكيد المستخدم ولا يثبت ذلك موقع اللاعب.'
        :'تغيّرت مواضع نقطة أو أكثر بين اللقطات؛ أعد الالتقاط ولا تعتمد المعايرة.'});
  }

  function validateTransformCatalogSnapshot(transform,markers) {
    const reject=reason=>({available:false,valid:false,canGuideMovement:false,reason});
    if(!transform||transform.provenanceComplete!==true||
      !Array.isArray(transform.catalogAnchorSnapshot)||transform.catalogAnchorSnapshot.length<4||
      !Array.isArray(markers))
      return reject('المعايرة لا تحتوي لقطة موثقة لمراجع الفهرس أو لم يُمرر الفهرس الحالي.');
    const byId=new Map();
    for(const marker of markers){
      if(!marker||typeof marker.id!=='string'||byId.has(marker.id))return reject('الفهرس الحالي يحتوي مرجعاً غير صالح أو مكرراً.');
      byId.set(marker.id,marker);
    }
    for(const saved of transform.catalogAnchorSnapshot){
      const current=byId.get(saved.markerId);
      if(!current)return reject('أحد مراجع المعايرة لم يعد موجوداً في فهرس الخرائط الحالي.');
      if(current.mapId!==saved.mapId||current.region!==saved.region||
        (current.floor||'')!==saved.floor||current.x!==saved.world.x||current.y!==saved.world.y)
        return reject('تغيّرت هوية أحد مراجع المعايرة أو إحداثياته في فهرس الخرائط؛ أعد معايرة العالم.');
    }
    return {available:true,valid:true,canGuideMovement:false,
      reason:'مراجع المعايرة وإحداثياتها ما زالت مطابقة للفهرس الحالي.'};
  }

  function calibrateWorldTransform({mapId,region,floor='Ground',anchors,tolerance=3}={}){
    if(typeof mapId!=='string'||!mapId.trim()||
      typeof region!=='string'||!region.trim()||typeof floor!=='string'||!floor.trim()||!Array.isArray(anchors)||anchors.length<4||
      !Number.isFinite(tolerance)||tolerance<=0)throw new TypeError('تتطلب المعايرة هوية خريطة وأربع نقاط مرجعية على الأقل.');
    const clean=anchors.map((anchor,index)=>{
      const mini=point(anchor?.minimap,'إحداثيات الخريطة المصغرة للنقطة '+(index+1));
      if(!Number.isFinite(anchor.world?.x)||!Number.isFinite(anchor.world?.y))throw new TypeError('إحداثيات العالم للنقطة '+(index+1)+' غير صالحة.');
      const provenance=anchor.provenance;
      const provenanceValid=provenance&&provenance.kind==='user_confirmed_reference'&&
        typeof provenance.referenceId==='string'&&provenance.referenceId.trim().length>0&&
        provenance.referenceId.trim().length<=180&&provenance.confirmedByUser===true&&
        Number.isFinite(provenance.confirmedAtMs)&&provenance.confirmedAtMs>0;
      const catalogProvenanceValid=provenanceValid&&
        provenance.source==='imported_genshin_map_catalog'&&provenance.sourceVerified===true&&
        typeof provenance.catalogMarkerId==='string'&&provenance.catalogMarkerId.trim()===provenance.referenceId.trim();
      return {mini,world:{x:anchor.world.x,y:anchor.world.y},
        provenance:provenanceValid?{
          kind:'user_confirmed_reference',referenceId:provenance.referenceId.trim(),
          confirmedAtMs:provenance.confirmedAtMs,confirmedByUser:true,
          source:catalogProvenanceValid?'imported_genshin_map_catalog':'user_supplied_reference',
          catalogMarkerId:catalogProvenanceValid?provenance.catalogMarkerId.trim():null,
          sourceVerified:catalogProvenanceValid
        }:null};
    });
    const catalogReferenceIds=clean.map(anchor=>anchor.provenance?.catalogMarkerId)
      .filter(value=>typeof value==='string'&&value.length>0);
    if(new Set(catalogReferenceIds).size!==catalogReferenceIds.length)
      throw new RangeError('تكرر معرّف مرجع من فهرس الخرائط بين نقاط المعايرة؛ يجب أن تستخدم كل نقطة مرجعاً مستقلاً.');
    const provenanceComplete=clean.every(anchor=>anchor.provenance!==null&&
      anchor.provenance.source==='imported_genshin_map_catalog'&&
      anchor.provenance.sourceVerified===true&&
      typeof anchor.provenance.catalogMarkerId==='string'&&
      anchor.provenance.catalogMarkerId===anchor.provenance.referenceId);
    const provenanceReferences=Object.freeze(clean.map((anchor,index)=>Object.freeze({
      anchorIndex:index,available:anchor.provenance!==null&&
        anchor.provenance.source==='imported_genshin_map_catalog'&&anchor.provenance.sourceVerified===true&&
        anchor.provenance.catalogMarkerId===anchor.provenance.referenceId,
      kind:anchor.provenance?.kind||'missing_or_invalid',
      referenceId:anchor.provenance?.referenceId||null,
      source:anchor.provenance?.source||null,
      catalogMarkerId:anchor.provenance?.catalogMarkerId||null,
      sourceVerified:anchor.provenance?.sourceVerified===true,
      confirmedAtMs:anchor.provenance?.confirmedAtMs??null
    })));
    const uniqueCoordinates=(values,key)=>new Set(values.map(anchor=>
      anchor[key].x.toPrecision(12)+','+anchor[key].y.toPrecision(12))).size;
    if(uniqueCoordinates(clean,'mini')!==clean.length)
      throw new RangeError('توجد نقاط خريطة مصغّرة مكررة؛ استخدم نقاطاً مرجعية مستقلة.');
    if(uniqueCoordinates(clean,'world')!==clean.length)
      throw new RangeError('توجد إحداثيات عالم مكررة؛ تحقق من مطابقة كل نقطة مرجعية.');
    const fit=training=>{
      const sums=training.reduce((acc,a)=>{
        const u=a.mini.x,v=a.mini.y,wX=a.world.x,wY=a.world.y;
        acc[0]+=u*u;acc[1]+=u*v;acc[2]+=u;
        acc[3]+=v*v;acc[4]+=v;
        acc[5]+=1;acc[6]+=u*wX;acc[7]+=v*wX;acc[8]+=wX;
        acc[9]+=u*wY;acc[10]+=v*wY;acc[11]+=wY;
        return acc;
      },Array(12).fill(0));
      const matrix=[[sums[0],sums[1],sums[2]],[sums[1],sums[3],sums[4]],[sums[2],sums[4],sums[5]]];
      return {
        x:solve3(matrix,[sums[6],sums[7],sums[8]]),
        y:solve3(matrix,[sums[9],sums[10],sums[11]])
      };
    };
    const spread=values=>{
      const xs=values.map(a=>a.mini.x),ys=values.map(a=>a.mini.y);
      const minX=Math.min(...xs),maxX=Math.max(...xs),minY=Math.min(...ys),maxY=Math.max(...ys);
      const meanX=xs.reduce((a,b)=>a+b,0)/xs.length,meanY=ys.reduce((a,b)=>a+b,0)/ys.length;
      const covXX=xs.reduce((a,x)=>a+(x-meanX)**2,0)/xs.length;
      const covYY=ys.reduce((a,y)=>a+(y-meanY)**2,0)/ys.length;
      const covXY=xs.reduce((a,x,i)=>a+(x-meanX)*(ys[i]-meanY),0)/xs.length;
      const trace=covXX+covYY,disc=Math.sqrt(Math.max(0,(covXX-covYY)**2+4*covXY*covXY));
      const major=(trace+disc)/2,minor=(trace-disc)/2;
      return {minX,maxX,minY,maxY,majorVariance:major,minorVariance:minor,
        coverageRatio:major>0?minor/major:0};
    };
    const calibrationHull=convexHull(clean.map(anchor=>anchor.mini));
    if(calibrationHull.length<3)
      throw new RangeError('نقاط المعايرة لا تحيط بمساحة ثنائية الأبعاد كافية.');
    const geometry=spread(clean);
    if(geometry.maxX-geometry.minX<0.25||geometry.maxY-geometry.minY<0.25||
      geometry.minorVariance<1e-4||geometry.coverageRatio<0.01) {
      throw new RangeError('نقاط المعايرة متقاربة أو شبه خطية؛ وزّعها على مساحة أوسع من الخريطة المصغرة.');
    }
    const worldGeometry=spread(clean.map(anchor=>({mini:anchor.world})));
    if(worldGeometry.maxX-worldGeometry.minX<1e-6||worldGeometry.maxY-worldGeometry.minY<1e-6||
      worldGeometry.minorVariance<1e-10||worldGeometry.coverageRatio<0.01) {
      throw new RangeError('إحداثيات العالم متقاربة أو شبه خطية؛ تحقق من توزيع النقاط ومصدرها.');
    }
    const residuals=[];
    for(let omitted=0;omitted<clean.length;omitted++){
      const training=clean.filter((_,index)=>index!==omitted);
      const {x,y}=fit(training);
      const anchor=clean[omitted];
      const px=x[0]*anchor.mini.x+x[1]*anchor.mini.y+x[2];
      const py=y[0]*anchor.mini.x+y[1]*anchor.mini.y+y[2];
      residuals.push({
        anchorIndex:omitted,
        referenceId:anchor.provenance?.referenceId||null,
        catalogMarkerId:anchor.provenance?.catalogMarkerId||null,
        residual:Math.hypot(px-anchor.world.x,py-anchor.world.y)
      });
    }
    const maxResidual=Math.max(...residuals.map(item=>item.residual));
    const meanResidual=residuals.reduce((sum,item)=>sum+item.residual,0)/residuals.length;
    const worstResidual=residuals.reduce((worst,item)=>item.residual>worst.residual?item:worst,residuals[0]);
    if(maxResidual>tolerance)throw new RangeError('فشل تحقق المعايرة عند المرجع '+
      (worstResidual.referenceId||('رقم '+(worstResidual.anchorIndex+1)))+
      ': خطأ التحقق '+worstResidual.residual.toFixed(4)+' يتجاوز الحد '+tolerance+'.');
    const {x,y}=fit(clean);
    return Object.freeze({
      source:'user_calibrated_affine_map_leave_one_out',
      mapId:mapId.trim(),region:region.trim(),floor:floor.trim(),
      coefficients:Object.freeze({x:Object.freeze(x),y:Object.freeze(y)}),
      anchorCount:clean.length,validationAnchorCount:residuals.length,
      provenanceComplete,provenanceStatus:provenanceComplete?'user_attested_all_anchors':'unverified_missing_anchor_sources',
      provenanceReferences,
      catalogAnchorSnapshot:Object.freeze(provenanceComplete?clean.map(anchor=>Object.freeze({
        markerId:anchor.provenance.catalogMarkerId,mapId:Number(mapId),
        region:region.trim(),floor:floor.trim(),world:Object.freeze({...anchor.world})
      })):[]),
      validationResiduals:Object.freeze(residuals.map(item=>Object.freeze({
        ...item,withinTolerance:item.residual<=tolerance
      }))),
      geometry:Object.freeze(geometry),
      calibrationHull:Object.freeze(calibrationHull.map(p=>Object.freeze(p))),
      worldGeometry:Object.freeze(worldGeometry),
      maxValidationResidual:maxResidual,meanValidationResidual:meanResidual,
      tolerance
    });
  }

  function associateMinimapBlobsWithCatalog({
    visualCandidates,markers,minimapRect,transform,confirmedType,
    frameCapturedAtMs,currentFrameCapturedAtMs,maxDistance,ambiguityMargin=0.5,nowMs,maxAgeMs=1500
  }={}){
    const reject=reason=>({available:false,ambiguous:true,matches:[],requiresUserConfirmation:true,
      worldPositionVerified:false,typeIdentityVerified:false,canGuideMovement:false,reason});
    const allowedTypes=['waypoint','statue','chest','oculus','puzzle','world_quest','archon_quest','hidden_area'];
    if(!allowedTypes.includes(confirmedType))
      return reject('يجب اختيار نوع علامة معروف صراحة قبل تصفية مرشحات الفهرس؛ لا يستنتج النظام نوع الأيقونة من البكسلات.');
    if(!Array.isArray(visualCandidates)||!visualCandidates.length||
      !Array.isArray(markers)||!markers.length)return reject('لا توجد مرشحات بصرية أو علامات فهرس كافية للمقارنة.');
    if(!minimapRect||![minimapRect.left,minimapRect.top,minimapRect.right,minimapRect.bottom].every(Number.isFinite)||
      minimapRect.left<0||minimapRect.top<0||minimapRect.right>1||minimapRect.bottom>1||
      minimapRect.right<=minimapRect.left||minimapRect.bottom<=minimapRect.top)
      return reject('حدود الخريطة المصغرة غير صالحة.');
    if(!transform?.coefficients||typeof transform.mapId!=='string'||!transform.mapId.trim()||
      typeof transform.region!=='string'||!transform.region.trim()||
      typeof transform.floor!=='string'||!transform.floor.trim())
      return reject('تتطلب المقارنة معايرة عالمية وهوية خريطة مكتملة.');
    if(transform.provenanceComplete===true){
      const catalogCheck=validateTransformCatalogSnapshot(transform,markers);
      if(!catalogCheck.valid)return reject(catalogCheck.reason);
    }
    if(!Number.isFinite(maxDistance)||maxDistance<=0)
      return reject('يجب تحديد حد مسافة معايرة صريح قبل مقارنة العلامات.');
    if(!Number.isFinite(ambiguityMargin)||ambiguityMargin<0||ambiguityMargin>maxDistance)
      return reject('هامش الالتباس يجب أن يكون رقماً غير سالب ولا يتجاوز حد المسافة.');
    if(!Number.isFinite(frameCapturedAtMs)||!Number.isFinite(currentFrameCapturedAtMs)||
      !Number.isFinite(nowMs)||currentFrameCapturedAtMs!==frameCapturedAtMs||
      nowMs<frameCapturedAtMs||nowMs-frameCapturedAtMs>maxAgeMs)
      return reject('إطار الخريطة المصغرة قديم أو استُبدل أثناء المقارنة.');
    const cx=transform.coefficients.x,cy=transform.coefficients.y;
    if(!Array.isArray(cx)||cx.length!==3||!Array.isArray(cy)||cy.length!==3||
      !cx.every(Number.isFinite)||!cy.every(Number.isFinite))
      return reject('معاملات التحويل الجغرافي غير صالحة.');
    const eligible=markers.filter(marker=>marker&&marker.type===confirmedType&&
      Number.isFinite(marker.x)&&Number.isFinite(marker.y)&&
      Number.isInteger(marker.mapId)&&String(marker.mapId)===transform.mapId&&
      marker.region===transform.region&&(marker.floor||'')===transform.floor);
    if(!eligible.length)return reject('لا توجد علامات فهرس تطابق هوية الخريطة والمنطقة والطابق.');
    const projected=[];
    for(let index=0;index<visualCandidates.length;index++){
      const center=visualCandidates[index]?.center;
      if(!center||!Number.isFinite(center.x)||!Number.isFinite(center.y)||
        center.x<minimapRect.left||center.x>minimapRect.right||
        center.y<minimapRect.top||center.y>minimapRect.bottom)
        return reject('أحد المرشحات البصرية خارج حدود الخريطة المصغرة أو غير صالح.');
      const x=(center.x-minimapRect.left)/(minimapRect.right-minimapRect.left);
      const y=(center.y-minimapRect.top)/(minimapRect.bottom-minimapRect.top);
      projected.push({index,world:{x:cx[0]*x+cx[1]*y+cx[2],y:cy[0]*x+cy[1]*y+cy[2]}});
    }
    const matches=projected.map(item=>{
      const nearby=eligible.map(marker=>({marker,distance:Math.hypot(
        marker.x-item.world.x,marker.y-item.world.y
      )})).filter(entry=>entry.distance<=maxDistance).sort((a,b)=>a.distance-b.distance);
      if(!nearby.length)return {candidateIndex:item.index,status:'no_spatial_match',
        reason:'لا توجد علامة فهرس ضمن حد المسافة المحدد.'};
      if(nearby.length>1&&nearby[1].distance-nearby[0].distance<=ambiguityMargin)
        return {candidateIndex:item.index,status:'ambiguous',
          nearestMarkerId:nearby[0].marker.id,nearestDistance:nearby[0].distance,
          alternativeMarkerId:nearby[1].marker.id,alternativeDistance:nearby[1].distance,
          reason:'علامتان متقاربتان ضمن هامش الالتباس؛ لا يمكن اختيار إحداهما تلقائياً.'};
      return {candidateIndex:item.index,markerId:nearby[0].marker.id,
        distance:nearby[0].distance,status:'spatial_match_unverified',
        reason:'تقارب هندسي بين مرشح بكسلي وعلامة فهرس؛ لا يثبت أن الأيقونة أو الموقع متطابقان.'};
    });
    const claimed=new Map();
    for(const match of matches)if(match.markerId){
      claimed.set(match.markerId,(claimed.get(match.markerId)||0)+1);
    }
    for(const match of matches)if(match.markerId&&claimed.get(match.markerId)>1){
      match.status='ambiguous';
      match.reason='أكثر من مرشح بصري يرتبط بعلامة الفهرس نفسها.';
    }
    return Object.freeze({
      available:true,ambiguous:matches.some(match=>match.status==='ambiguous'),
      matches:Object.freeze(matches.map(match=>Object.freeze(match))),
      frameCapturedAtMs,typeFilter:confirmedType,typeIdentityVerified:false,
      requiresUserConfirmation:true,worldPositionVerified:false,canGuideMovement:false,
      source:'minimap_blob_to_catalog_spatial_comparison_with_user_type_filter',
      reason:'تم تطبيق نوع اختاره المستخدم لتصفية الفهرس فقط؛ لم يتعرف النظام على شكل الأيقونة ولم يثبت هوية الموقع.'
    });
  }

  function associateChromaticTracksWithCatalogAcrossFrames({
    tracks,markers,minimapRect,transform,confirmedType,maxDistance,
    minFrames=3,nowMs,maxAgeMs=1500,ambiguityMargin=0.5,maxCatalogDrift=0.012
  }={}){
    const reject=(reason,ambiguous=true)=>({available:false,ambiguous,matches:[],
      temporalConsistencyVerified:false,worldPositionVerified:false,typeIdentityVerified:false,
      requiresUserConfirmation:true,canGuideMovement:false,reason});
    if(!Array.isArray(tracks)||!tracks.length||!Array.isArray(markers)||!markers.length||
      !Number.isInteger(minFrames)||minFrames<2||!Number.isFinite(nowMs)||
      !Number.isFinite(maxAgeMs)||maxAgeMs<=0||
      !Number.isFinite(maxCatalogDrift)||maxCatalogDrift<=0||maxCatalogDrift>0.1)
      return reject('بيانات المسارات أو حدود حركة الخريطة غير صالحة للتحقق الزمني.');
    const persistent=tracks.filter(track=>track&&
      (track.status==='persistent'||track.status==='recovered')&&
      Array.isArray(track.frameObservations)&&track.frameObservations.length>=minFrames-1);
    if(!persistent.length)return reject('لا توجد مسارات مستمرة أو مستعادة مع سجل إطارات كافٍ.');
    const primaryObservations=persistent[0].frameObservations.slice(0,minFrames);
    const timestamps=primaryObservations.map(item=>item.capturedAtMs);
    if(primaryObservations[0]?.frameIndex!==0||
      primaryObservations[primaryObservations.length-1]?.frameIndex!==minFrames-1||
      timestamps.some((time,index)=>!Number.isFinite(time)||(index>0&&time<=timestamps[index-1]))||
      (minFrames-timestamps.length)>1)
      return reject('توقيتات أو تغطية سجل المرشح غير كافية للتحقق الزمني.');
    if(nowMs<timestamps[timestamps.length-1]||nowMs-timestamps[0]>maxAgeMs)
      return reject('تسلسل المرشح قديم؛ أعد التقاط الإطارات قبل المقارنة.');
    const matches=[];
    for(const track of persistent){
      const observations=track.frameObservations.slice(0,minFrames);
      if(Number.isFinite(track.maxObservedDrift)&&track.maxObservedDrift>maxCatalogDrift)
        return reject('تحرك المرشح أكثر من الحد المسموح بين الإطارات؛ قد تكون الخريطة المصغرة تحركت أو تغيّر منظورها.');
      const indexes=observations.map(item=>item.frameIndex);
      const times=observations.map(item=>item.capturedAtMs);
      const gaps=indexes.slice(1).map((frameIndex,index)=>frameIndex-indexes[index]-1);
      if(observations.length<minFrames-1||observations.length>minFrames||
        indexes[0]!==0||indexes[indexes.length-1]!==minFrames-1||
        gaps.some(gap=>gap<0||gap>1)||gaps.reduce((sum,gap)=>sum+gap,0)>1||
        times.some((time,index)=>!Number.isFinite(time)||(index>0&&time<=times[index-1]))||
        nowMs<times[times.length-1]||nowMs-times[0]>maxAgeMs||
        observations.some(item=>!item.center||!Number.isFinite(item.center.x)||!Number.isFinite(item.center.y)))
        return reject('سجل أحد المسارات ناقص أو توقيته غير متتابع؛ لا يمكن وصل المرشح عبر فجوة بأمان.');
      const frameMatches=[];
      for(const item of observations){
        const comparison=associateMinimapBlobsWithCatalog({
          visualCandidates:[{center:item.center}],markers,minimapRect,transform,confirmedType,
          frameCapturedAtMs:item.capturedAtMs,currentFrameCapturedAtMs:item.capturedAtMs,
          maxDistance,ambiguityMargin,nowMs,maxAgeMs
        });
        if(!comparison.available||comparison.ambiguous||
          comparison.matches?.[0]?.status!=='spatial_match_unverified')
          return reject(comparison.reason||'تعذر تأكيد الاتساق المكاني عبر الإطارات.');
        frameMatches.push(comparison.matches[0]);
      }
      const ids=new Set(frameMatches.map(match=>match.markerId));
      if(ids.size!==1)
        return reject('العلامة الأقرب تغيّرت بين الإطارات؛ رُفضت المطابقة الزمنية.');
      matches.push({candidateTrackId:track.id,markerId:frameMatches[0].markerId,
        status:'temporal_spatial_match_unverified',framesMatched:frameMatches.length,
        frameDistances:frameMatches.map(match=>match.distance),
        maxDistanceObserved:Math.max(...frameMatches.map(match=>match.distance)),
        reason:'تكرر التقارب المكاني مع العلامة نفسها عبر الإطارات؛ لا يثبت هوية الأيقونة أو الموقع.'});
    }
    const claimed=new Map();
    for(const match of matches)claimed.set(match.markerId,(claimed.get(match.markerId)||0)+1);
    if(matches.some(match=>claimed.get(match.markerId)>1))
      return reject('مساران بصريان مختلفان يشيران إلى علامة الفهرس نفسها؛ النتيجة ملتبسة.');
    return Object.freeze({available:true,ambiguous:false,matches:Object.freeze(matches.map(match=>Object.freeze(match))),
      temporalConsistencyVerified:true,framesObserved:minFrames,frameTimestamps:Object.freeze(timestamps),
      recoveredTracks:matches.filter(match=>match.framesMatched<minFrames).length,
      typeIdentityVerified:false,worldPositionVerified:false,requiresUserConfirmation:true,
      canGuideMovement:false,source:'multi_frame_temporal_spatial_catalog_consistency',
      reason:'تكرر التقارب الهندسي مع العلامة نفسها عبر الإطارات؛ يظل اقتراحاً غير مؤكد ولا يثبت نوع الأيقونة أو هوية الموقع.'});
  }

  function assessUserGuidedHeadingReference({worldHeadingCandidate,movementReference,mapIdentity}={}){
    const reject=reason=>Object.freeze({available:false,verified:false,canGuideMovement:false,
      facingDirectionAvailable:false,requiresIndependentFacingEvidence:true,reason});
    if(!worldHeadingCandidate||worldHeadingCandidate.available!==true||
      worldHeadingCandidate.verified===true||
      !worldHeadingCandidate.worldDirectionVector||
      !Number.isFinite(worldHeadingCandidate.worldDirectionVector.x)||
      !Number.isFinite(worldHeadingCandidate.worldDirectionVector.y))
      return reject('لا يوجد اتجاه عالمي مرشح صالح للمقارنة.');
    if(!movementReference||movementReference.confirmedByUser!==true||
      movementReference.kind!=='user_guided_manual_movement'||
      movementReference.coordinateSource!=='user_entered_from_world_map'||
      !['forward','backward','left','right','unknown'].includes(movementReference.movementIntent)||
      !Number.isFinite(movementReference.startedAtMs)||
      !Number.isFinite(movementReference.endedAtMs)||
      movementReference.startedAtMs<=0||movementReference.endedAtMs<=movementReference.startedAtMs||
      !Number.isSafeInteger(movementReference.captureGeneration)||movementReference.captureGeneration<0||
      worldHeadingCandidate.captureGenerationAvailable!==true||
      !Number.isSafeInteger(worldHeadingCandidate.captureGeneration)||
      worldHeadingCandidate.captureGeneration!==movementReference.captureGeneration)
      return reject('يلزم مرجع حركة واتجاه مرشح من جيل الالتقاط نفسه، مع نوع الحركة والتوقيت الصحيحين.');
    if(!Number.isFinite(worldHeadingCandidate.frameCapturedAtMs)||
      worldHeadingCandidate.frameCapturedAtMs>movementReference.startedAtMs||
      movementReference.startedAtMs-worldHeadingCandidate.frameCapturedAtMs>5000)
      return reject('إطار الاتجاه المرشح ليس حديثاً بما يكفي قبل بداية مرجع الحركة اليدوي.');
    const identityMatches=(key)=>String(movementReference[key]??'').trim()===String(mapIdentity?.[key]??'').trim()&&
      String(movementReference[key]??'').trim()===String(worldHeadingCandidate[key]??'').trim();
    if(!mapIdentity||!['mapId','region','floor'].every(identityMatches))
      return reject('هوية الخريطة أو المنطقة أو الطابق لا تتطابق بين مرجع الحركة والاتجاه المرشح.');
    const start=movementReference.startWorldPosition,end=movementReference.endWorldPosition;
    if(!start||!end||![start.x,start.y,end.x,end.y].every(Number.isFinite))
      return reject('إحداثيات بداية الحركة ونهايتها غير مكتملة.');
    const dx=end.x-start.x,dy=end.y-start.y;
    const movementMagnitude=Math.hypot(dx,dy);
    const candidate=worldHeadingCandidate.worldDirectionVector;
    const candidateMagnitude=Math.hypot(candidate.x,candidate.y);
    if(!Number.isFinite(movementMagnitude)||movementMagnitude<1e-6||
      !Number.isFinite(candidateMagnitude)||candidateMagnitude<1e-9)
      return reject('الإزاحة أو متجه الاتجاه صغير جداً أو غير صالح للمقارنة.');
    const dot=(dx*candidate.x+dy*candidate.y)/(movementMagnitude*candidateMagnitude);
    const cross=(dx*candidate.y-dy*candidate.x)/(movementMagnitude*candidateMagnitude);
    const angleDifferenceDegrees=(Math.atan2(Math.abs(cross),dot)*180/Math.PI);
    const geometricAlignment=angleDifferenceDegrees<=20?'aligned':
      angleDifferenceDegrees>=160?'opposed':'oblique';
    const alignmentInterpretation=movementReference.movementIntent==='forward'
      ?geometricAlignment
      :movementReference.movementIntent==='backward'
        ?(geometricAlignment==='aligned'?'opposed':geometricAlignment==='opposed'?'aligned':'oblique')
        :movementReference.movementIntent==='unknown'?'uninterpretable':'not_a_forward_reference';
    return Object.freeze({available:true,verified:false,canGuideMovement:false,
      facingDirectionAvailable:false,requiresIndependentFacingEvidence:true,
      status:'manual_movement_reference_diagnostic',
      movementIntent:movementReference.movementIntent,
      alignment:geometricAlignment,geometricAlignment,alignmentInterpretation,
      angleDifferenceDegrees:Number(angleDifferenceDegrees.toFixed(2)),
      movementMagnitude:Number(movementMagnitude.toFixed(6)),
      mapId:worldHeadingCandidate.mapId,region:worldHeadingCandidate.region,floor:worldHeadingCandidate.floor,
      candidateFrameCapturedAtMs:worldHeadingCandidate.frameCapturedAtMs,
      referenceStartedAtMs:movementReference.startedAtMs,referenceEndedAtMs:movementReference.endedAtMs,
      reason:movementReference.movementIntent==='forward'
        ?'قورنت الإزاحة بمرجع قال المستخدم إنه حركة أمامية؛ هذا تصريح يدوي وليس تحققاً مستقلاً من أن محور المؤشر يمثل مقدمة الشخصية.'
        :'نوع الحركة المسجل لا يصلح وحده مرجعاً أمامياً؛ النتيجة تشخيص هندسي فقط ولا تثبت مقدمة الشخصية.'});
  }

  function assessWorldHeadingCandidate({orientationSequence,transform,mapIdentity,frameCapturedAtMs}={}){
    const reject=reason=>Object.freeze({available:false,verified:false,worldHeadingCandidateAvailable:false,
      facingDirectionAvailable:false,playerIdentityVerified:false,cameraRotationVerified:false,
      canGuideMovement:false,frameCapturedAtMs:Number.isFinite(frameCapturedAtMs)?frameCapturedAtMs:null,reason});
    if(!Number.isFinite(frameCapturedAtMs)||frameCapturedAtMs<=0)
      return reject('توقيت إطار الاتجاه غير صالح.');
    if(!orientationSequence||orientationSequence.frameCapturedAtMs!==frameCapturedAtMs||
      orientationSequence.available!==true||orientationSequence.stable!==true||
      orientationSequence.shapeDirectionCandidateAvailable!==true||
      !Number.isFinite(orientationSequence.axisMeanDegrees)||
      orientationSequence.axisMeanDegrees<0||orientationSequence.axisMeanDegrees>=180||
      !Number.isFinite(orientationSequence.axisConfidenceMean)||
      orientationSequence.axisConfidenceMean<0.12||orientationSequence.axisConfidenceMean>1||
      !Number.isFinite(orientationSequence.axisConfidenceSpread)||
      orientationSequence.axisConfidenceSpread<0||orientationSequence.axisConfidenceSpread>0.35||
      orientationSequence.axisShapeReliable!==true||orientationSequence.axisConfidenceConsistent!==true||
      orientationSequence.axisStable!==true||orientationSequence.polarityStable!==true||
      orientationSequence.polarityEvidenceStrong!==true||
      !Number.isFinite(orientationSequence.meanPolarityConfidence)||
      orientationSequence.meanPolarityConfidence<0.25||orientationSequence.meanPolarityConfidence>1||
      !['positive_axis','negative_axis'].includes(orientationSequence.dominantPolarity))
      return reject('محور المؤشر وقطبيته غير مستقرين أو لا يطابقان إطار الملاحظة.');
    if(!transform?.coefficients||transform.provenanceComplete!==true||
      transform.provenanceStatus!=='user_attested_all_anchors'||
      !Array.isArray(transform.provenanceReferences)||
      transform.provenanceReferences.length!==transform.anchorCount||
      transform.provenanceReferences.some(reference=>reference.available!==true))
      return reject('تحويل العالم لا يحتوي مراجع فهرس موثقة بالكامل.');
    if(!mapIdentity||String(mapIdentity.mapId??'').trim()!==transform.mapId||
      String(mapIdentity.region??'').trim()!==transform.region||
      String(mapIdentity.floor??'').trim()!==transform.floor)
      return reject('هوية الخريطة أو المنطقة أو الطابق لا تطابق تحويل العالم.');
    const {x,y}=transform.coefficients;
    if(!Array.isArray(x)||!Array.isArray(y)||x.length<2||y.length<2||
      ![x[0],x[1],y[0],y[1]].every(Number.isFinite))
      return reject('مصفوفة تحويل العالم لا تحتوي معاملات اتجاه صالحة.');
    const polarity=orientationSequence.dominantPolarity==='negative_axis'?-1:1;
    const radians=orientationSequence.axisMeanDegrees*Math.PI/180;
    const miniDx=Math.cos(radians)*polarity,miniDy=Math.sin(radians)*polarity;
    const worldDx=x[0]*miniDx+x[1]*miniDy;
    const worldDy=y[0]*miniDx+y[1]*miniDy;
    const magnitude=Math.hypot(worldDx,worldDy);
    if(!Number.isFinite(magnitude)||magnitude<1e-9)
      return reject('تعذر تحويل محور المؤشر إلى متجه عالمي صالح.');
    const worldHeadingCandidateDegrees=(Math.atan2(worldDy,worldDx)*180/Math.PI+360)%360;
    return Object.freeze({available:true,verified:false,worldHeadingCandidateAvailable:true,
      worldHeadingCandidateDegrees:Number(worldHeadingCandidateDegrees.toFixed(2)),
      worldDirectionVector:Object.freeze({x:Number(worldDx.toFixed(6)),y:Number(worldDy.toFixed(6))}),
      frameCapturedAtMs,mapId:transform.mapId,region:transform.region,floor:transform.floor,
      source:'affine_projection_of_visual_marker_axis',
      facingDirectionAvailable:false,playerIdentityVerified:false,cameraRotationVerified:false,
      canGuideMovement:false,requiresUserReview:true,
      reason:'هذا اتجاه عالمي مرشح لمحور شكل المؤشر بعد تحويله هندسياً؛ لا يثبت هوية اللاعب أو مقدمة الشخصية أو اتجاه الكاميرا.'});
  }


  function projectPlayerPosition(observation,transform,{nowMs,maxAgeMs=1500,catalogMarkers}={}){
    const reject=reason=>({available:false,verified:false,canGuideMovement:false,reason});
    if(!observation?.available||observation.source!=='manually_calibrated_minimap_pixels'||
      !observation.minimapRelativePoint)return reject('لا يوجد رصد صالح لموضع المؤشر.');
    if(!transform?.coefficients||typeof transform.mapId!=='string'||!transform.mapId.trim()||
      typeof transform.region!=='string'||!transform.region.trim()||
      typeof transform.floor!=='string'||!transform.floor.trim())return reject('لا توجد معايرة عالمية مكتملة لهوية الخريطة والمنطقة والطابق.');
    if(transform.provenanceComplete===true){
      const catalogCheck=validateTransformCatalogSnapshot(transform,catalogMarkers);
      if(!catalogCheck.valid)return reject(catalogCheck.reason);
    }
    if(transform.provenanceComplete!==true||transform.provenanceStatus!=='user_attested_all_anchors'||
      !Array.isArray(transform.provenanceReferences)||transform.provenanceReferences.length!==transform.anchorCount||
      transform.provenanceReferences.some(reference=>reference.available!==true))
      return reject('مصدر نقطة معايرة واحدة أو أكثر غير موثق بتأكيد المستخدم؛ أعد إدخال المراجع وتأكيدها قبل إسقاط الإحداثيات.');
    if(typeof observation.mapId!=='string'||!observation.mapId.trim()||
      typeof observation.region!=='string'||!observation.region.trim()||
      typeof observation.floor!=='string'||!observation.floor.trim())return reject('بيانات هوية الخريطة والمنطقة والطابق غير موجودة في الرصد؛ لا يمكن التحقق من توافق المعايرة.');
    if(observation.mapId.trim()!==transform.mapId.trim()||
      observation.region.trim()!==transform.region.trim()||
      observation.floor.trim()!==transform.floor.trim())return reject('هوية الخريطة أو المنطقة أو الطابق في الرصد لا تطابق المعايرة.');
    if(!Number.isFinite(observation.frameCapturedAtMs)||!Number.isFinite(nowMs)||
      nowMs<observation.frameCapturedAtMs||nowMs-observation.frameCapturedAtMs>maxAgeMs)return reject('رصد المؤشر قديم.');
    const p=observation.minimapRelativePoint;
    if(!pointInsideConvexHull(p,transform.calibrationHull))
      return reject('موضع المؤشر خارج المساحة المحاطة بنقاط المعايرة؛ لا يمكن الاعتماد على استقراء التحويل خارجها.');
    const cx=transform.coefficients.x,cy=transform.coefficients.y;
    const world={x:cx[0]*p.x+cx[1]*p.y+cx[2],y:cy[0]*p.x+cy[1]*p.y+cy[2]};
    if(!Number.isFinite(world.x)||!Number.isFinite(world.y))return reject('تعذر تحويل موضع المؤشر.');
    return {
      available:true,verified:false,source:'manually_selected_marker_with_calibrated_transform',
      mapId:transform.mapId,region:transform.region,floor:transform.floor,
      x:world.x,y:world.y,capturedAtMs:observation.frameCapturedAtMs,
      calibrationSource:transform.source,canGuideMovement:false,
      reason:'الإحداثيات إسقاط هندسي لمؤشر اختير يدوياً؛ لا تُعد موقع لاعب موثوقاً ولا تسمح بتوجيه الحركة.'
    };
  }

  

  function assessTrackedMarkerDetectorContinuity({tracking,detectorCorroboration,maxDistance=0.012,maxFrameGapMs=750,minObservationSpanMs=200}={}){
    const reject=reason=>Object.freeze({available:false,corroborated:false,selectedMarkerMatch:false,
      playerIdentityVerified:false,canGuideMovement:false,frameCapturedAtMs:null,matchedFrameCount:0,reason});
    if(!tracking?.available||tracking.stable!==true||!Array.isArray(tracking.trackedFrames)||
      !Array.isArray(detectorCorroboration)||!Number.isFinite(maxDistance)||maxDistance<=0||maxDistance>0.1||
      !Number.isFinite(maxFrameGapMs)||maxFrameGapMs<=0||maxFrameGapMs>5000||
      !Number.isFinite(minObservationSpanMs)||minObservationSpanMs<0||minObservationSpanMs>10000)
      return reject('مسار المرشح أو بيانات توافق الكاشفين غير مكتملة.');
    if(tracking.trackedFrames.length<3||detectorCorroboration.length!==tracking.trackedFrames.length)
      return reject('عدد إطارات مسار المرشح لا يطابق عدد نتائج توافق الكاشفين.');
    let previous=-Infinity;
    for(let i=0;i<tracking.trackedFrames.length;i++){
      const tracked=tracking.trackedFrames[i],detected=detectorCorroboration[i];
      if(!tracked||!Number.isFinite(tracked.frameCapturedAtMs)||tracked.frameCapturedAtMs<=previous||
        !tracked.center||!Number.isFinite(tracked.center.x)||!Number.isFinite(tracked.center.y)||
        tracked.center.x<0||tracked.center.x>1||tracked.center.y<0||tracked.center.y>1||
        (i>0&&tracked.frameCapturedAtMs-previous>maxFrameGapMs))
        return reject('توقيت أو مركز أحد إطارات مسار المرشح غير صالح.');
      previous=tracked.frameCapturedAtMs;
      if(!detected||detected.available!==true||detected.corroborated!==true||
        detected.ambiguous===true||detected.truncated===true||detected.diagnostics?.truncated===true||
        detected.frameCapturedAtMs!==tracked.frameCapturedAtMs||!detected.center||
        !Number.isFinite(detected.center.x)||!Number.isFinite(detected.center.y)||
        detected.center.x<0||detected.center.x>1||detected.center.y<0||detected.center.y>1)
        return reject('أحد الإطارات لا يملك توافقاً صالحاً ومتزامناً بين الكاشفين.');
      const distance=Math.hypot(tracked.center.x-detected.center.x,tracked.center.y-detected.center.y);
      if(distance>maxDistance)
        return reject('مسار المرشح المختار لا يطابق موقع اتفاق الكاشفين في أحد الإطارات.');
    }
    const observationSpanMs=tracking.trackedFrames[tracking.trackedFrames.length-1].frameCapturedAtMs-
      tracking.trackedFrames[0].frameCapturedAtMs;
    if(observationSpanMs<minObservationSpanMs)
      return reject('الفترة المرصودة أقصر من الحد الأدنى؛ قد تكون الإطارات متقاربة زمنياً أكثر من اللازم.');
    return Object.freeze({available:true,corroborated:true,selectedMarkerMatch:true,
      playerIdentityVerified:false,canGuideMovement:false,
      frameCapturedAtMs:tracking.trackedFrames[tracking.trackedFrames.length-1].frameCapturedAtMs,
      matchedFrameCount:tracking.trackedFrames.length,maxDistance,maxFrameGapMs,minObservationSpanMs,observationSpanMs,
      reason:'تطابق مسار المرشح المختار مع اتفاق الكاشفين في جميع الإطارات؛ يثبت اتساق المسار فقط ولا يثبت هوية اللاعب.'});
  }

  return {VERSION,validateTransformCatalogSnapshot,point,rectangle,buildObservation,corroborateMinimapMarkerDetectors,assessTrackedMarkerDetectorContinuity,compareMarkerShapeDescriptor,compareMarkerColorDescriptor,assessCombinedMarkerReferenceMatch,assessMarkerReferenceSequence,assessUniqueMarkerReferenceMatch,assessWorldHeadingCandidate,assessUserGuidedHeadingReference,assessCalibrationSnapshotStability,findBrightMarkerCandidates,findChromaticMarkerCandidates,estimateBackgroundTranslation,estimateBackgroundScale,estimateBackgroundRotation,assessBackgroundTransformStability,summarizeBrightMarkerOrientationAcrossFrames,assessMarkerMotionRelativeToBackground,compareMarkerAxisChangesWithBackgroundRotation,compareMarkerShapeAxisWithRelativeMotion,trackChromaticCandidatesAcrossFrames,analyzeChromaticCandidateSetAcrossFrames,analyzeChromaticCandidateSequence,trackMarkerAcrossFrames,analyzeMarkerFrameSequence,confirmTrackedPlayerMarker,calibrateWorldTransform,associateMinimapBlobsWithCatalog,associateChromaticTracksWithCatalogAcrossFrames,projectPlayerPosition};
});
