'use strict';

(function(root,factory){
  const api=factory();
  if(typeof module==='object'&&module.exports)module.exports=api;
  if(root)root.GenshinMapIdentityObserver=api;
})(typeof globalThis!=='undefined'?globalThis:this,function(){
  function normalize(value){
    return String(value||'').normalize('NFKD').replace(/[\u064B-\u065F\u0670]/g,'')
      .replace(/[\u0300-\u036f]/g,'').toLocaleLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu,' ').trim().replace(/\s+/g,' ');
  }
  const MARKER_TYPE_LABELS=Object.freeze({
    waypoint:['teleport waypoint','waypoint','نقطة انتقال','نقطة النقل','مرسى الانتقال'],
    statue:['statue of the seven','statue','تمثال السبعة','تمثال'],
    chest:['precious chest','luxurious chest','exquisite chest','common chest','chest','صندوق فاخر','صندوق ثمين','صندوق رائع','صندوق عادي','صندوق'],
    oculus:['oculus','anemoculus','geoculus','electroculus','dendroculus','hydroculus','pyroculus','oculi','عين عنصرية','عين'],
    puzzle:['puzzle','mechanism','لغز','آلية'],
    world_quest:['world quest','side quest','مهمة عالمية','مهمة جانبية'],
    archon_quest:['archon quest','مهمة الأركون','مهمة ارخون'],
    hidden_area:['hidden area','secret area','منطقة مخفية','منطقة سرية']
  });
  function suggestMarkerTypeFromOcr(ocrResult){
    const raw=typeof ocrResult==='string'?ocrResult:ocrResult&&ocrResult.text;
    const text=normalize(raw);
    if(!text)return {available:false,ambiguous:false,reason:'لا يوجد نص OCR صالح لتصنيف العلامة.'};
    const matches=[];
    for(const [type,labels] of Object.entries(MARKER_TYPE_LABELS)){
      const matchedLabel=labels.map(normalize).find(label=>(' '+text+' ').includes(' '+label+' '));
      if(matchedLabel)matches.push({type,matchedLabel});
    }
    if(matches.length!==1)return {available:false,ambiguous:matches.length>1,candidates:matches,
      reason:matches.length?'نص OCR يحتوي أنواع علامات متعددة؛ لم يتم اختيار نوع.':'لم يظهر اسم صريح لنوع علامة معروف في OCR.'};
    return {available:true,confirmed:false,candidate:matches[0],
      requiresUserConfirmation:true,source:'explicit_ocr_label',
      reason:'تصنيف مقترح من تسمية صريحة في OCR، وليس من شكل الأيقونة؛ يحتاج تأكيد المستخدم.'};
  }
  function confirmMarkerTypeSuggestion(suggestion,{userConfirmed=false}={}){
    if(!suggestion||suggestion.available!==true||!suggestion.candidate||
      !Object.prototype.hasOwnProperty.call(MARKER_TYPE_LABELS,suggestion.candidate.type))
      return {available:false,reason:'لا يوجد نوع علامة وحيد صالح للتأكيد.'};
    if(userConfirmed!==true)return {available:false,reason:'يلزم تأكيد المستخدم الصريح لنوع العلامة.'};
    return {available:true,confirmed:true,type:suggestion.candidate.type,
      source:'user_confirmed_explicit_ocr_label'};
  }
  function suggestRegionFromOcr(ocrResult,regions){
    const text=normalize(typeof ocrResult==='string'?ocrResult:ocrResult&&ocrResult.text);
    if(!text)return {available:false,ambiguous:false,reason:'لم يُستخرج نص OCR صالح.'};
    if(!Array.isArray(regions)||!regions.length)return {available:false,ambiguous:false,reason:'قائمة المناطق غير متاحة.'};
    const matches=[];
    for(const item of regions){
      if(!item||typeof item.id!=='string'||!item.id.trim())continue;
      const aliases=[item.id,item.name,item.label,...(Array.isArray(item.aliases)?item.aliases:[])]
        .filter(value=>typeof value==='string'&&value.trim()).map(normalize).filter(Boolean);
      const found=aliases.find(alias=>(' '+text+' ').includes(' '+alias+' '));
      if(found)matches.push({mapId:item.id,region:item.id,matchedAlias:found});
    }
    const unique=[...new Map(matches.map(item=>[item.mapId,item])).values()];
    if(unique.length!==1)return {
      available:false,ambiguous:unique.length>1,
      candidates:unique,
      reason:unique.length?'ظهر أكثر من اسم منطقة؛ يلزم اختيار يدوي.':'لم يظهر اسم منطقة معروف بوضوح في نص OCR.'
    };
    return {available:true,confirmed:false,candidate:unique[0],
      reason:'اقتراح مستخرج من نص OCR فقط؛ يجب أن يؤكده المستخدم، ولا يحدد الطابق.'};
  }
  function suggestFloorFromOcr(ocrResult,floorRecords){
    const text=normalize(typeof ocrResult==='string'?ocrResult:ocrResult&&ocrResult.text);
    if(!text)return {available:false,ambiguous:false,reason:'لم يُستخرج نص OCR صالح للطابق.'};
    if(!Array.isArray(floorRecords)||!floorRecords.length)
      return {available:false,ambiguous:false,reason:'لا توجد بيانات طوابق مستوردة لهذه المنطقة.'};
    const matches=[];
    for(const record of floorRecords){
      if(!record||typeof record.name!=='string'||!record.name.trim())continue;
      const aliases=[record.name,...(Array.isArray(record.aliases)?record.aliases:[])]
        .filter(value=>typeof value==='string'&&value.trim()).map(normalize).filter(Boolean);
      const matchedAlias=aliases.find(alias=>(' '+text+' ').includes(' '+alias+' '));
      if(matchedAlias)matches.push({floor:record.name,matchedAlias});
    }
    const unique=[...new Map(matches.map(item=>[item.floor,item])).values()];
    if(unique.length!==1)return {available:false,ambiguous:unique.length>1,candidates:unique,
      reason:unique.length?'ظهر أكثر من طابق في نص OCR؛ يلزم اختيار يدوي.':'لم يظهر اسم طابق مستورد بوضوح في نص OCR.'};
    return {available:true,confirmed:false,candidate:unique[0],
      reason:'اقتراح الطابق مستخرج من بيانات المواقع المستوردة وOCR؛ يحتاج تأكيد المستخدم.'};
  }
  function analyzeIdentitySequence(frames,{regions=[],floorRecords=[],currentIdentity={},nowCapturedAtMs,maxAgeMs=1500,minFrames=3,requireRegion=true,requireRegionEveryFrame=false,requireFloorEveryFrame=false}={}){
    if(!Array.isArray(frames)||!Number.isInteger(minFrames)||minFrames<2||frames.length<minFrames)
      return {available:false,reason:'يلزم توفر عدد كافٍ من إطارات OCR المتتابعة.'};
    const selected=frames.slice(-minFrames);
    let previous=-Infinity;
    for(const frame of selected){
      if(!frame||!Number.isFinite(frame.capturedAtMs)||frame.capturedAtMs<=previous)
        return {available:false,reason:'طوابع الإطارات غير متزايدة؛ أعد الالتقاط.'};
      previous=frame.capturedAtMs;
    }
    if(!Number.isFinite(nowCapturedAtMs)||nowCapturedAtMs<previous||
       nowCapturedAtMs-selected[0].capturedAtMs>maxAgeMs)
      return {available:false,reason:'إطارات OCR قديمة أو غير متزامنة.'};
    const regionResults=selected.map(frame=>suggestRegionFromOcr(frame.ocr,regions));
    if(requireRegionEveryFrame&&regionResults.some(result=>!result.available||result.ambiguous))
      return {available:false,reason:'لم تتأكد هوية المنطقة في كل إطار من الإطارات الثلاثة؛ أعد الالتقاط بعد ثبات المشهد.'};
    if(regionResults.some(result=>result.ambiguous))
      return {available:false,reason:'إطار واحد على الأقل يحتوي أسماء مناطق متعارضة.'};
    const regionIds=regionResults.filter(result=>result.available).map(result=>result.candidate.mapId);
    if(new Set(regionIds).size>1)
      return {available:false,reason:'ظهرت منطقتان مختلفتان بين الإطارات؛ قد يكون المشهد في طور الانتقال.'};
    const regionCounts=new Map();
    regionIds.forEach(id=>regionCounts.set(id,(regionCounts.get(id)||0)+1));
    const regionWinner=[...regionCounts].sort((a,b)=>b[1]-a[1]);
    let regionId='';
    let regionCandidate=null;
    if(regionWinner.length&&regionWinner[0][1]>=2&&
       !(regionWinner[1]&&regionWinner[1][1]===regionWinner[0][1])){
      regionId=regionWinner[0][0];
      regionCandidate=regionResults.find(r=>r.available&&r.candidate.mapId===regionId).candidate;
    } else if(!requireRegion&&typeof currentIdentity.region==='string'&&currentIdentity.region.trim()){
      regionId=currentIdentity.region.trim();
      const known=regions.find(item=>item&&item.id===regionId);
      if(!known)return {available:false,reason:'المنطقة الحالية غير موجودة في قائمة المناطق.'};
      regionCandidate={mapId:known.id,region:known.id,matchedAlias:null};
    } else {
      return {available:false,reason:'لم تتكرر هوية منطقة واحدة بثبات عبر الإطارات.'};
    }
    if(!requireRegion&&regionIds.some(id=>id!==String(currentIdentity.region||'').trim()))
      return {available:false,reason:'نص OCR يشير إلى منطقة مختلفة عن المنطقة المختارة؛ راجع المنطقة أولاً.'};
    const regionSuggestion={available:true,confirmed:false,candidate:regionCandidate};
    const floorResults=selected.map(frame=>suggestFloorFromOcr(frame.ocr,floorRecords));
    if(requireFloorEveryFrame&&floorResults.some(result=>!result.available||result.ambiguous))
      return {available:false,reason:'لم تتأكد هوية الطابق في كل إطار من الإطارات الثلاثة؛ أعد الالتقاط بعد ثبات المشهد.'};
    if(floorResults.some(result=>result.ambiguous))
      return {available:false,reason:'إطار واحد على الأقل يحتوي أسماء طوابق متعارضة.'};
    const floorNames=floorResults.filter(result=>result.available).map(result=>result.candidate.floor);
    if(new Set(floorNames).size>1)
      return {available:false,reason:'ظهرت طوابق مختلفة بين الإطارات؛ انتظر استقرار المشهد ثم أعد التحليل.'};
    const floorCounts=new Map();
    floorNames.forEach(name=>floorCounts.set(name,(floorCounts.get(name)||0)+1));
    const floorWinner=[...floorCounts].sort((a,b)=>b[1]-a[1]);
    const floorSuggestion=floorWinner.length&&floorWinner[0][1]>=2&&
      !(floorWinner[1]&&floorWinner[1][1]===floorWinner[0][1])
      ?{available:true,confirmed:false,candidate:floorResults.find(r=>r.available&&r.candidate.floor===floorWinner[0][0]).candidate}
      :{available:false,reason:'لم يتكرر اسم طابق واحد بوضوح عبر الإطارات.'};
    return {available:true,confirmed:false,frameCount:selected.length,
      regionSuggestion,floorSuggestion,
      regionChanged:!!currentIdentity.region&&currentIdentity.region!==regionSuggestion.candidate.region,
      floorChanged:!!(floorSuggestion.available&&currentIdentity.floor&&currentIdentity.floor!==floorSuggestion.candidate.floor),
      capturedAtMs:previous,
      reason:'اقتراح ثابت عبر عدة إطارات فقط؛ يلزم تأكيد المنطقة والطابق كلٌ على حدة.'};
  }

  function compareFloorIdentity(currentFloor,suggestion){
    if(!suggestion||suggestion.available!==true||!suggestion.candidate)
      return {available:false,changed:false,reason:'لا يوجد اقتراح طابق للمقارنة.'};
    const current=typeof currentFloor==='string'?currentFloor.trim():'';
    if(!current)return {available:true,changed:false,firstDetection:true,candidate:suggestion.candidate};
    const changed=current!==suggestion.candidate.floor;
    return {available:true,changed,firstDetection:false,candidate:suggestion.candidate,
      reason:changed?'اقتراح OCR يختلف عن الطابق الحالي؛ لا تغيّره قبل التأكيد.':'اقتراح OCR يطابق الطابق الحالي.'};
  }
  function confirmFloorSuggestion(suggestion,{userConfirmed=false}={}){
    if(!suggestion||suggestion.available!==true||!suggestion.candidate)
      return {available:false,reason:'لا يوجد اقتراح طابق وحيد صالح.'};
    if(userConfirmed!==true)return {available:false,reason:'يلزم تأكيد المستخدم الصريح للطابق.'};
    return {available:true,confirmed:true,floor:suggestion.candidate.floor,
      source:'user_confirmed_imported_catalog_ocr'};
  }

  function compareRegionIdentity(currentIdentity,suggestion){
    if(!suggestion||suggestion.available!==true||!suggestion.candidate)
      return {available:false,changed:false,reason:'لا توجد هوية OCR مرشحة للمقارنة.'};
    const currentMap=typeof currentIdentity?.mapId==='string'?currentIdentity.mapId.trim():'';
    const currentRegion=typeof currentIdentity?.region==='string'?currentIdentity.region.trim():'';
    if(!currentMap&&!currentRegion)return {available:true,changed:false,firstDetection:true,
      candidate:suggestion.candidate,reason:'هذا أول اقتراح؛ لا توجد هوية سابقة للمقارنة.'};
    const changed=currentMap!==suggestion.candidate.mapId||currentRegion!==suggestion.candidate.region;
    return {available:true,changed,firstDetection:false,candidate:suggestion.candidate,
      reason:changed?'اكتُشف اختلاف بين اقتراح OCR وهوية المنطقة الحالية؛ لا تُحدّث الهوية قبل التأكيد.':'اقتراح OCR يطابق هوية المنطقة الحالية.'};
  }

  function confirmRegionSuggestion(suggestion,{userConfirmed=false}={}){
    if(!suggestion||suggestion.available!==true||!suggestion.candidate)
      return {available:false,reason:'لا يوجد اقتراح وحيد صالح لتأكيده.'};
    if(userConfirmed!==true)return {available:false,reason:'يلزم تأكيد المستخدم الصريح.'};
    return {available:true,confirmed:true,mapId:suggestion.candidate.mapId,
      region:suggestion.candidate.region,floor:null,
      source:'user_confirmed_ocr_region_suggestion'};
  }
  return {normalize,suggestMarkerTypeFromOcr,confirmMarkerTypeSuggestion,suggestRegionFromOcr,suggestFloorFromOcr,compareRegionIdentity,confirmRegionSuggestion,confirmFloorSuggestion,compareFloorIdentity,analyzeIdentitySequence};
});
