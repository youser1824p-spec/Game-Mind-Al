'use strict';

(function(root,factory){
  const api=factory();
  if(typeof module==='object'&&module.exports)module.exports=api;
  if(root)root.GenshinMapCatalog=api;
})(typeof globalThis!=='undefined'?globalThis:this,function(){
  const VERSION=1;
  const TYPES=Object.freeze(['waypoint','statue','chest','oculus','puzzle','world_quest','archon_quest','hidden_area','other']);
  const DEFAULT_KEY='game-mind-al.genshin-map-catalog.v1';

  function text(value,label,max=180){
    if(typeof value!=='string'||!value.trim()||value.trim().length>max)throw new TypeError(label+' غير صالح');
    return value.trim();
  }
  function normalizeMarker(raw){
    if(!raw||typeof raw!=='object'||Array.isArray(raw))throw new TypeError('سجل الموقع غير صالح');
    const marker={
      id:text(raw.id,'معرّف الموقع',120),
      type:TYPES.includes(raw.type)?raw.type:'other',
      region:text(raw.region,'المنطقة',100),
      title:text(raw.title,'اسم الموقع',180)
    };
    if(raw.x!==undefined||raw.y!==undefined){
      if(!Number.isFinite(raw.x)||!Number.isFinite(raw.y)||Math.abs(raw.x)>1e7||Math.abs(raw.y)>1e7)
        throw new TypeError('إحداثيات الموقع غير صالحة');
      marker.x=raw.x;marker.y=raw.y;
    }
    if(raw.mapId!==undefined&&raw.mapId!==null){
      if(!Number.isInteger(raw.mapId)||raw.mapId<0)throw new TypeError('معرّف الخريطة غير صالح');
      marker.mapId=raw.mapId;
    }
    if(raw.floor!==undefined&&raw.floor!==null)marker.floor=text(String(raw.floor),'الطابق',60);
    if(raw.note!==undefined){
      if(typeof raw.note!=='string'||raw.note.length>600)throw new TypeError('ملاحظة الموقع غير صالحة');
      marker.note=raw.note;
    }
    return Object.freeze(marker);
  }
  function normalizeDocument(raw){
    let data=raw;
    if(typeof raw==='string'){try{data=JSON.parse(raw);}catch(_){throw new Error('ملف المواقع ليس JSON صالحاً');}}
    if(!data||data.version!==VERSION||!Array.isArray(data.markers))throw new Error('صيغة فهرس المواقع غير مدعومة');
    if(data.markers.length>50000)throw new Error('عدد المواقع يتجاوز الحد المسموح');
    const markers=[],ids=new Set();
    for(const rawMarker of data.markers){
      const marker=normalizeMarker(rawMarker);
      if(ids.has(marker.id))throw new Error('فهرس المواقع يحتوي على معرّفات مكررة');
      ids.add(marker.id);
      markers.push(marker);
    }
    const source=data.source&&typeof data.source==='object'&&!Array.isArray(data.source)?{
      name:text(data.source.name,'اسم مصدر البيانات',120),
      url:typeof data.source.url==='string'?data.source.url.slice(0,500):'',
      license:typeof data.source.license==='string'?data.source.license.slice(0,120):'',
      retrievedAt:typeof data.source.retrievedAt==='string'?data.source.retrievedAt.slice(0,40):''
    }:null;
    if(!source)throw new Error('يجب إرفاق بيانات مصدر المواقع وترخيصها');
    return {version:VERSION,source,markers};
  }
  function normalizeMatchText(value){
    return typeof value==='string'
      ? value.toLocaleLowerCase().replace(/[\u200f\u200e]/g,'')
        .replace(/[ًٌٍَُِّْـ]/g,'').replace(/[\s\p{P}]+/gu,' ').trim()
      : '';
  }
  function assessPlayerRelativeWaypoint(candidate,playerPosition,{nowMs=Date.now(),maxAgeMs=5000,minConfidence=0.9}={}){
    const marker=candidate&&candidate.marker;
    const position=playerPosition;
    const reject=reason=>({verified:false,canGuideMovement:false,reason});
    if(!marker||!Number.isFinite(marker.x)||!Number.isFinite(marker.y)||!Number.isInteger(marker.mapId))
      return reject('الوجهة تفتقد إحداثيات أو معرّف خريطة موثوقاً');
    if(!position||position.verified!==true||position.source!=='calibrated_minimap')
      return reject('موقع اللاعب غير مثبت من معايرة الخريطة المصغرة');
    if(!Number.isFinite(position.x)||!Number.isFinite(position.y)||!Number.isInteger(position.mapId))
      return reject('إحداثيات اللاعب غير مكتملة');
    if(position.mapId!==marker.mapId)return reject('موقع اللاعب والوجهة لا ينتميان إلى الخريطة نفسها');
    if(typeof position.region!=='string'||position.region!==marker.region)
      return reject('المنطقة الحالية غير متطابقة');
    if((position.floor||null)!==(marker.floor||null))
      return reject('الطابق الحالي غير متطابق أو غير معروف');
    if(!Number.isFinite(position.capturedAtMs)||!Number.isFinite(nowMs)||nowMs<position.capturedAtMs||
      nowMs-position.capturedAtMs>maxAgeMs)return reject('بيانات موقع اللاعب قديمة');
    if(!Number.isFinite(position.confidence)||position.confidence<minConfidence)
      return reject('ثقة تحديد موقع اللاعب أقل من الحد المطلوب');
    const dx=marker.x-position.x,dy=marker.y-position.y,distance=Math.hypot(dx,dy);
    if(!Number.isFinite(distance))return reject('تعذر حساب المسافة');
    return {
      verified:true,
      canGuideMovement:true,
      mapId:marker.mapId,
      region:marker.region,
      floor:marker.floor||null,
      delta:{x:dx,y:dy},
      distanceMapUnits:distance,
      bearingDegrees:(Math.atan2(dy,dx)*180/Math.PI+360)%360,
      capturedAtMs:position.capturedAtMs
    };
  }

  function assessProjectedWaypointCandidate(candidate,playerPosition,{nowMs=Date.now(),maxAgeMs=1500,maxDistance=Infinity}={}) {
    const marker=candidate&&candidate.marker;
    const reject=reason=>({available:false,verified:false,canGuideMovement:false,status:'unverified',reason});
    if(!marker||!Number.isFinite(marker.x)||!Number.isFinite(marker.y)||!Number.isInteger(marker.mapId))
      return reject('العلامة لا تحتوي إحداثيات ومعرّف خريطة صالحين.');
    if(!playerPosition||playerPosition.available!==true||playerPosition.verified!==false||
      playerPosition.source!=='manually_selected_marker_with_calibrated_transform'||
      playerPosition.canGuideMovement!==false||!Number.isFinite(playerPosition.x)||!Number.isFinite(playerPosition.y))
      return reject('موضع اللاعب ليس إسقاطاً هندسياً غير مؤكد من معايرة الخريطة المصغرة.');
    if(String(marker.mapId)!==String(playerPosition.mapId))
      return reject('معرّف الخريطة في الفهرس لا يطابق معرّف معايرة الخريطة المصغرة.');
    if(typeof playerPosition.region!=='string'||playerPosition.region!==marker.region)
      return reject('المنطقة في الفهرس لا تطابق المنطقة المعايرة.');
    if((playerPosition.floor||null)!==(marker.floor||null))
      return reject('الطابق في الفهرس لا يطابق الطابق المعاير أو أنه غير معروف.');
    if(!Number.isFinite(playerPosition.capturedAtMs)||!Number.isFinite(nowMs)||
      nowMs<playerPosition.capturedAtMs||nowMs-playerPosition.capturedAtMs>maxAgeMs)
      return reject('إسقاط موضع اللاعب قديم أو توقيته غير صالح.');
    if(!(Number.isFinite(maxDistance)||maxDistance===Infinity)||maxDistance<=0)
      return reject('حد المسافة غير صالح.');
    const dx=marker.x-playerPosition.x,dy=marker.y-playerPosition.y,distance=Math.hypot(dx,dy);
    if(!Number.isFinite(distance)||distance>maxDistance)return reject('المسافة خارج نطاق المقارنة المحدد.');
    return Object.freeze({available:true,verified:false,canGuideMovement:false,
      status:'spatial_candidate_unverified',markerId:marker.id,mapId:marker.mapId,
      region:marker.region,floor:marker.floor||null,delta:Object.freeze({x:dx,y:dy}),
      distanceMapUnits:distance,bearingDegrees:(Math.atan2(dy,dx)*180/Math.PI+360)%360,
      capturedAtMs:playerPosition.capturedAtMs,requiresUserConfirmation:true,
      reason:'مطابقة مكانية تقريبية بين إسقاط غير مؤكد وعلامة فهرس؛ لا تثبت موقع اللاعب ولا تسمح بتوجيه الحركة.'});
  }

  function matchCalibrationAnchorsToCatalog(markers,anchors,{mapId,region,floor,coordinateTolerance=1e-6}={}) {
    const reject=reason=>({available:false,verified:false,canGuideMovement:false,reason,matches:[]});
    if(!Array.isArray(markers)||!Array.isArray(anchors)||anchors.length<4)
      return reject('يلزم فهرس علامات وأربع نقاط معايرة على الأقل.');
    const numericMapId=Number(mapId);
    if(!Number.isInteger(numericMapId)||numericMapId<0||typeof region!=='string'||!region.trim()||
      typeof floor!=='string'||!floor.trim())
      return reject('هوية الخريطة أو المنطقة أو الطابق غير مكتملة.');
    if(!Number.isFinite(coordinateTolerance)||coordinateTolerance<0||coordinateTolerance>0.01)
      return reject('هامش مطابقة إحداثيات المصدر غير صالح.');
    const byId=new Map();
    for(const raw of markers){
      let marker;
      try{marker=normalizeMarker(raw);}catch(_){continue;}
      if(byId.has(marker.id))return reject('الفهرس يحتوي على معرّف مرجع مكرر.');
      byId.set(marker.id,marker);
    }
    const used=new Set(),matches=[];
    for(let index=0;index<anchors.length;index++){
      const anchor=anchors[index],id=typeof anchor?.referenceId==='string'?anchor.referenceId.trim():'';
      if(!id)return reject('النقطة '+(index+1)+' لا تحتوي معرّف مرجع من فهرس الخرائط.');
      if(used.has(id))return reject('تم تكرار المرجع '+id+' لأكثر من نقطة معايرة.');
      used.add(id);
      const marker=byId.get(id);
      if(!marker)return reject('المرجع '+id+' غير موجود في فهرس الخرائط المستورد.');
      if(marker.mapId!==numericMapId||marker.region!==region.trim()||(marker.floor||'')!==floor.trim())
        return reject('هوية المرجع '+id+' لا تطابق الخريطة والمنطقة والطابق المحددين.');
      if(!Number.isFinite(anchor.world?.x)||!Number.isFinite(anchor.world?.y)||
        !Number.isFinite(marker.x)||!Number.isFinite(marker.y))
        return reject('المرجع '+id+' يفتقد إحداثيات مصدر مكتملة.');
      const dx=Math.abs(anchor.world.x-marker.x),dy=Math.abs(anchor.world.y-marker.y);
      if(dx>coordinateTolerance||dy>coordinateTolerance)
        return reject('إحداثيات النقطة '+(index+1)+' لا تطابق إحداثيات المرجع '+id+' في الفهرس.');
      const coordinateConflict=matches.find(previous=>
        previous.mapId===marker.mapId&&previous.region===marker.region&&previous.floor===(marker.floor||null)&&
        Math.abs(previous.world.x-marker.x)<=coordinateTolerance&&
        Math.abs(previous.world.y-marker.y)<=coordinateTolerance);
      if(coordinateConflict)
        return reject('تعارض في مصدر الإحداثيات: المرجع '+id+' يشارك المرجع '+coordinateConflict.markerId+
          ' الإحداثيات نفسها أو إحداثيات ضمن هامش المطابقة؛ لا يمكن اعتماد نقطتين مستقلتين منهما.');
      matches.push(Object.freeze({anchorIndex:index,markerId:marker.id,title:marker.title,type:marker.type,
        mapId:marker.mapId,region:marker.region,floor:marker.floor||null,
        world:Object.freeze({x:marker.x,y:marker.y}),sourceVerified:true}));
    }
    return Object.freeze({available:true,verified:false,canGuideMovement:false,
      source:'imported_genshin_map_catalog',mapId:numericMapId,region:region.trim(),floor:floor.trim(),
      sourceConflictChecks:Object.freeze({duplicateIdsRejected:true,duplicateCoordinatesRejected:true,
        coordinateTolerance,uniqueAnchorCoordinates:true}),
      matches:Object.freeze(matches),reason:'تطابقت مراجع النقاط وإحداثياتها وهوية الخريطة، واجتازت فحوص تعارض المعرّفات والإحداثيات في الفهرس؛ هذا تحقق من المصدر وليس إثباتاً لموقع اللاعب.'});
  }

  function findMarkersByConfirmedType(markers,{confirmedType='',region='',mapId,floor,limit=20}={}){
    if(!Array.isArray(markers))throw new TypeError('قائمة مواقع الخريطة غير صالحة');
    if(!TYPES.includes(confirmedType)||confirmedType==='other')
      return {available:false,reason:'يلزم نوع علامة معروف ومؤكد من المستخدم.',candidates:[]};
    if(typeof region!=='string'||!region.trim())
      return {available:false,reason:'يلزم تحديد المنطقة قبل البحث في الفهرس.',candidates:[]};
    if(mapId!==undefined&&(!Number.isInteger(mapId)||mapId<0))
      return {available:false,reason:'معرّف الخريطة غير صالح.',candidates:[]};
    if(floor!==undefined&&floor!==null&&(typeof floor!=='string'||!floor.trim()))
      return {available:false,reason:'قيمة الطابق غير صالحة.',candidates:[]};
    if(!Number.isInteger(limit)||limit<1||limit>100)
      throw new TypeError('حد نتائج البحث غير صالح');
    const candidates=[];
    for(const raw of markers){
      let marker;
      try{marker=normalizeMarker(raw);}catch(_){continue;}
      if(marker.type!==confirmedType||marker.region!==region.trim())continue;
      if(mapId!==undefined&&marker.mapId!==mapId)continue;
      if(floor!==undefined&&(marker.floor||null)!==(floor===null?null:floor.trim()))continue;
      candidates.push({
        marker:{...marker},
        evidence:{confirmedType,region:region.trim(),mapId:mapId??null,floor:floor??null},
        requiresWorldPositionConfirmation:true,
        autoNavigationAllowed:false
      });
      if(candidates.length>=limit)break;
    }
    return {available:true,confirmedType,region:region.trim(),mapId:mapId??null,
      floor:floor??null,candidates,
      reason:candidates.length?'نتائج مطابقة للنوع والمنطقة والقيود المحددة؛ يلزم التحقق من الموقع على الخريطة.':'لا توجد علامات مطابقة في الفهرس الحالي.'};
  }

  const GOAL_TYPE_TERMS=Object.freeze({
    waypoint:['teleport waypoint','waypoint','نقطة انتقال','نقطة النقل'],
    statue:['statue of the seven','statue','تمثال السبعة','تمثال'],
    chest:['chest','treasure chest','صندوق'],
    oculus:['anemoculus','geoculus','electroculus','dendroculus','hydroculus','pyroculus','oculus','عين'],
    puzzle:['puzzle','mechanism','لغز','آلية'],
    world_quest:['world quest','side quest','مهمة عالمية','مهمة جانبية'],
    archon_quest:['archon quest','مهمة الأركون','مهمة ارخون'],
    hidden_area:['hidden area','secret area','منطقة مخفية','منطقة سرية']
  });
  function inferObjectiveTypeFromGoal(goal){
    const text=normalizeMatchText(goal);
    if(!text)return {available:false,ambiguous:false,reason:'هدف الجلسة فارغ.'};
    const matches=[];
    for(const [type,terms] of Object.entries(GOAL_TYPE_TERMS)){
      if(terms.some(term=>(' '+text+' ').includes(' '+normalizeMatchText(term)+' ')))matches.push(type);
    }
    if(matches.length!==1)return {available:false,ambiguous:matches.length>1,types:matches,
      reason:matches.length?'الهدف يذكر أكثر من نوع علامة؛ لن نفرض تصنيفاً واحداً.':'لا يتضمن الهدف نوع علامة صريحاً.'};
    return {available:true,type:matches[0],source:'explicit_goal_terms'};
  }

  function findObjectiveCandidates(markers,{goal='',visibleText='',region='',mapId,floor,limit=10}={}){
    if(!Array.isArray(markers))throw new TypeError('قائمة مواقع الخريطة غير صالحة');
    if(!Number.isInteger(limit)||limit<1||limit>50)throw new TypeError('حد نتائج البحث غير صالح');
    const objective=normalizeMatchText(goal),screen=normalizeMatchText(visibleText);
    if(!objective&&!screen)return [];
    if(mapId!==undefined&&(!Number.isInteger(mapId)||mapId<0))throw new TypeError('معرّف الخريطة غير صالح');
    if(floor!==undefined&&floor!==null&&(typeof floor!=='string'||!floor.trim()))throw new TypeError('قيمة الطابق غير صالحة');
    const intent=inferObjectiveTypeFromGoal(goal);
    const results=[];
    for(const raw of markers){
      let marker;
      try{marker=normalizeMarker(raw);}catch(_){continue;}
      if(region&&marker.region!==region)continue;
      if(mapId!==undefined&&marker.mapId!==mapId)continue;
      if(floor!==undefined&&(marker.floor||null)!==(floor===null?null:floor.trim()))continue;
      if(intent.available&&marker.type!==intent.type)continue;
      const title=normalizeMatchText(marker.title);
      if(!title||title.length<3)continue;
      // Match complete normalized title phrases only. A short catalog title
      // must not match as an accidental substring inside a longer OCR token.
      const inGoal=(' '+objective+' ').includes(' '+title+' ');
      const inScreen=(' '+screen+' ').includes(' '+title+' ');
      if(!inGoal&&!inScreen)continue;
      results.push({
        marker:{...marker},
        intentType:intent.available?intent.type:null,
        evidence:{goalTitleMatch:inGoal,screenTitleMatch:inScreen},
        hasCoordinates:Number.isFinite(marker.x)&&Number.isFinite(marker.y),
        screenTitleVisible:inScreen,
        requiresWorldPositionConfirmation:true,
        autoNavigationAllowed:false
      });
    }
    results.sort((a,b)=>
      Number(b.evidence.screenTitleMatch)-Number(a.evidence.screenTitleMatch)||
      Number(b.evidence.goalTitleMatch)-Number(a.evidence.goalTitleMatch)||
      a.marker.title.length-b.marker.title.length
    );
    return results.slice(0,limit);
  }

  // Ordinal ranking explains catalog relevance; it is not a probability or proof.
  function rankObjectiveCandidates(candidates,{
    region='',mapId,floor,frameCapturedAtMs,currentFrameCapturedAtMs,maxAgeMs=1500
  }={}){
    if(!Array.isArray(candidates))return [];
    const identityComplete=typeof region==='string'&&!!region.trim()&&
      Number.isInteger(mapId)&&mapId>=0&&typeof floor==='string'&&!!floor.trim();
    const before=Number(frameCapturedAtMs),current=Number(currentFrameCapturedAtMs);
    const frameFresh=Number.isFinite(before)&&Number.isFinite(current)&&
      current>=before&&current-before<=maxAgeMs;
    return candidates.map(candidate=>{
      const marker=candidate&&candidate.marker||{};
      const regionMatch=identityComplete&&marker.region===region.trim();
      const mapMatch=identityComplete&&marker.mapId===mapId;
      const floorMatch=identityComplete&&(marker.floor||'')===floor.trim();
      const mapIdentityMatch=regionMatch&&mapMatch&&floorMatch;
      const identityChecks=Object.freeze({
        complete:identityComplete,
        regionMatch:!!regionMatch,
        mapIdMatch:!!mapMatch,
        floorMatch:!!floorMatch,
        allMatch:!!mapIdentityMatch
      });
      const typeMatch=!candidate?.intentType||candidate.intentType===marker.type;
      const screenMatch=candidate?.evidence?.screenTitleMatch===true;
      const goalMatch=candidate?.evidence?.goalTitleMatch===true;
      const score=(screenMatch?100:0)+(goalMatch?60:0);
      const reasons=[];
      if(screenMatch)reasons.push('عنوان العلامة ظاهر نصياً في OCR للإطار الحالي');
      if(goalMatch)reasons.push('عنوان العلامة يطابق نص الهدف');
      if(!identityComplete)reasons.push('هوية الخريطة غير مكتملة: يلزم mapId والمنطقة والطابق');
      else if(!mapIdentityMatch)reasons.push('بيانات العلامة لا تطابق هوية الخريطة الحالية بالكامل');
      if(!typeMatch)reasons.push('نوع العلامة لا يطابق نوع الهدف الصريح');
      if(!frameFresh)reasons.push('إطار OCR قديم أو تغيّر منذ البحث');
      if(!Number.isFinite(score)||score===0)reasons.push('لا يوجد تطابق عنوان صريح');
      const eligibleForManualReview=identityComplete&&mapIdentityMatch&&typeMatch&&frameFresh&&score>0;
      return {
        ...candidate,
        ranking:{
          score,meaning:'ترتيب أولوية نصي وليس درجة ثقة احتمالية',
          reasons,eligibleForManualReview,
          status:eligibleForManualReview?'eligible_for_manual_review':
            !frameFresh?'stale_frame':!identityComplete?'incomplete_map_identity':
            !mapIdentityMatch?'map_identity_mismatch':!typeMatch?'objective_type_mismatch':'no_exact_title_match',
          frameFresh,mapIdentityMatch,identityChecks,typeMatch
        },
        requiresWorldPositionConfirmation:true,
        autoNavigationAllowed:false
      };
    }).sort((a,b)=>
      Number(b.ranking.eligibleForManualReview)-Number(a.ranking.eligibleForManualReview)||
      b.ranking.score-a.ranking.score||
      String(a.marker?.title||'').localeCompare(String(b.marker?.title||''))
    );
  }

  function findObjectiveCandidatesForStore(options,markers){
    return findObjectiveCandidates(markers||[],options);
  }

  function createGenshinMapCatalogStore({storage=null,key=DEFAULT_KEY}={}){
    const storageKey=text(key,'مفتاح التخزين',180);
    let markers=[],sources=[];
    function persist(nextMarkers,nextSources){
      if(!storage)return;
      try{storage.setItem(storageKey,JSON.stringify({version:VERSION,markers:nextMarkers,sources:nextSources}));}
      catch(error){throw new Error('تعذر حفظ فهرس المواقع: '+(error&&error.message||'خطأ تخزين'));}
    }
    function commit(nextMarkers,nextSources){
      const oldMarkers=markers,oldSources=sources;
      markers=nextMarkers;sources=nextSources;
      try{persist(markers,sources);}catch(error){markers=oldMarkers;sources=oldSources;throw error;}
    }
    function load(){
      if(!storage)return list();
      const raw=storage.getItem(storageKey);if(raw===null)return list();
      let parsed;try{parsed=JSON.parse(raw);}catch(_){throw new Error('بيانات فهرس المواقع تالفة؛ لم يتم استبدالها');}
      if(!parsed||parsed.version!==VERSION||!Array.isArray(parsed.markers)||!Array.isArray(parsed.sources))throw new Error('إصدار فهرس المواقع غير مدعوم');
      const next=parsed.markers.map(normalizeMarker);
      if(new Set(next.map(x=>x.id)).size!==next.length)throw new Error('فهرس المواقع المحفوظ يحتوي على معرّفات مكررة');
      markers=next;sources=parsed.sources;return list();
    }
    function list(filters={}){
      return markers.filter(m=>(!filters.region||m.region===filters.region)&&(!filters.type||m.type===filters.type)).map(m=>({...m}));
    }
    function importData(raw){
      const doc=normalizeDocument(raw),known=new Set(markers.map(m=>m.id));
      const additions=doc.markers.filter(m=>!known.has(m.id));
      const nextSources=sources.some(s=>s.name===doc.source.name&&s.url===doc.source.url)?sources:[...sources,doc.source];
      commit([...markers,...additions],nextSources);
      return {added:additions.length,duplicates:doc.markers.length-additions.length,total:markers.length,source:doc.source.name};
    }
    function findObjectiveCandidates(options={}){
      return findObjectiveCandidatesForStore(options,markers);
    }
    function stats(region){
      const selected=markers.filter(m=>!region||m.region===region);
      return {region:region||null,total:selected.length,byType:TYPES.map(type=>({type,count:selected.filter(m=>m.type===type).length})).filter(x=>x.count)};
    }
    function exportData(){
      return JSON.stringify({version:VERSION,source:{name:'Game-Mind-Al local catalog',url:'',license:'user-managed'},markers},null,2);
    }
    return Object.freeze({load,list,importData,findObjectiveCandidates,stats,exportData});
  }
  return Object.freeze({VERSION,TYPES,DEFAULT_KEY,normalizeDocument,normalizeMatchText,inferObjectiveTypeFromGoal,findObjectiveCandidates,rankObjectiveCandidates,findMarkersByConfirmedType,matchCalibrationAnchorsToCatalog,assessPlayerRelativeWaypoint,assessProjectedWaypointCandidate,createGenshinMapCatalogStore});
});
