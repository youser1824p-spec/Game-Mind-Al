'use strict';

(function(root,factory){
  const localization=typeof module==='object'&&module.exports
    ?require('./genshin-localization')
    :root.GenshinLocalization;
  if(!localization)throw new Error('طبقة التعريب المركزية غير محملة');
  const api=factory(localization,root);
  if(typeof module==='object'&&module.exports)module.exports=api;
  if(root)root.GenshinOfficialMapAdapter=api;
})(typeof globalThis!=='undefined'?globalThis:this,function(localization,root){
  const SOURCE_URL='https://github.com/kxxoling/genshin-map-data';
  const LABELS_AR=localization.dictionary('mapLabel');
  function translateLabelPath(label){
    if(!label||!Array.isArray(label.path))return [];
    return label.path.map((name,index)=>{
      const id=label.pathIds&&label.pathIds[index];
      const fallback=Object.prototype.hasOwnProperty.call(LABELS_AR,id)?LABELS_AR[id]:name;
      return root&&typeof root.translateGenshinContent==='function'
        ?root.translateGenshinContent('mapLabel',String(id),fallback):fallback;
    });
  }
  const REGIONS_AR=localization.dictionary('mapRegion');
  function translateRegionName(name){
    const fallback=Object.prototype.hasOwnProperty.call(REGIONS_AR,name)?REGIONS_AR[name]:name;
    const namespace=Object.prototype.hasOwnProperty.call(REGIONS_AR,name)?'mapRegion':'region';
    return root&&typeof root.translateGenshinContent==='function'
      ?root.translateGenshinContent(namespace,String(name),fallback):fallback;
  }
  function parseRecords(value,label){
    if(Array.isArray(value))return value;
    if(value&&typeof value==='object')return [value];
    if(typeof value!=='string')throw new TypeError(label+' غير صالح');
    const raw=value.trim();
    if(!raw)throw new TypeError(label+' فارغ');
    try{
      const parsed=JSON.parse(raw);
      return Array.isArray(parsed)?parsed:[parsed];
    }catch(error){
      const rows=[];
      let start=0;
      while(start<raw.length){
        let end=raw.indexOf('\n',start);
        if(end<0)end=raw.length;
        const line=raw.slice(start,end).trim();
        if(line){
          try{rows.push(JSON.parse(line));}
          catch(_){throw new Error(label+' ليس JSON أو JSONL صالحاً');}
        }
        start=end+1;
      }
      return rows;
    }
  }
  function requiredString(value,label){
    if(typeof value!=='string'||!value.trim())throw new TypeError(label+' مفقود');
    return value.trim();
  }
  function indexLabels(roots){
    const index=new Map();
    function visit(nodes,path,pathIds,rootId){
      for(const node of nodes||[]){
        if(!node||!Number.isInteger(Number(node.id)))continue;
        const next=[...path,String(node.name||('تصنيف '+node.id))];
        const id=Number(node.id),nextIds=[...pathIds,id];
        index.set(id,{path:next,pathIds:nextIds,rootId:rootId===null?id:rootId,name:next[next.length-1]});
        visit(node.children,next,nextIds,rootId===null?id:rootId);
      }
    }
    visit(roots,[],[],null);
    return index;
  }
  function classify(label){
    const joined=label.path.join(' ');
    if(joined.includes('七天神像'))return 'statue';
    if(label.rootId===1||joined.includes('传送点'))return 'waypoint';
    if(joined.includes('解谜')||label.rootId===186)return 'puzzle';
    if(joined.includes('世界任务')||joined.includes('任务点'))return 'world_quest';
    if(joined.includes('秘境入口')||joined.includes('隐藏区域'))return 'hidden_area';
    if(label.rootId===13||joined.includes('宝箱'))return 'chest';
    if(label.rootId===4||joined.includes('神瞳'))return 'oculus';
    return 'other';
  }
  function convertOfficialMap(input){
    if(!input||typeof input!=='object')throw new TypeError('بيانات الخريطة غير صالحة');
    const map=input.map||{};
    const slug=requiredString(map.slug,'معرّف الخريطة');
    const mapName=requiredString(map.name,'اسم الخريطة');
    const allPoints=parseRecords(input.points,'ملف المواقع');
    const labels=parseRecords(input.labels,'ملف التصنيفات');
    const areas=parseRecords(input.areas,'ملف المناطق');
    const floors=input.floors===undefined?[]:parseRecords(input.floors,'ملف الطوابق');
    if(input.areaId!==undefined&&(!Number.isInteger(Number(input.areaId))))throw new Error('معرّف المنطقة غير صالح');
    const labelIndex=indexLabels(labels);
    const mapId=Number(map.id);
    if(!Number.isInteger(mapId))throw new Error('معرّف الخريطة غير صالح');
    const mapAreas=areas.filter(a=>a&&Number(a.mapId)===mapId&&Number.isFinite(Number(a.id)));
    const areaIndex=new Map(mapAreas.map(a=>[Number(a.id),a]));
    if(input.areaId!==undefined&&!areaIndex.has(Number(input.areaId)))throw new Error('المنطقة المطلوبة غير موجودة في ملف المناطق');
    const selectedAreaId=input.areaId===undefined?null:Number(input.areaId);
    const floorIndex=new Map();
    floors.forEach(group=>{
      if(group&&Array.isArray(group.floors))group.floors.forEach(f=>floorIndex.set(String(f.id),f.name||f.short||String(f.id)));
      if(group&&group.id!==undefined)floorIndex.set(String(group.id),group.name||String(group.id));
    });
    const ids=new Set(),markers=[];
    for(const point of allPoints){
      if(selectedAreaId!==null&&Number(point?.areaId)!==selectedAreaId)continue;
      if(markers.length>=50000)throw new Error('هذه الدفعة تتجاوز 50000 موقع؛ اختر منطقة واحدة للاستيراد');
      if(!point||point.id===undefined||point.labelId===undefined)throw new Error('سجل موقع يفتقد المعرّف أو التصنيف');
      const id=slug+':'+String(point.id);
      if(ids.has(id))throw new Error('معرّف موقع مكرر: '+id);
      ids.add(id);
      if(!Number.isFinite(point.x)||!Number.isFinite(point.y))throw new Error('إحداثيات غير صالحة للموقع '+id);
      const label=labelIndex.get(Number(point.labelId));
      const area=areaIndex.get(Number(point.areaId));
      const title=label?translateLabelPath(label).join(' / '):'موقع غير مصنف #'+point.labelId;
      const marker={
        id,
        mapId,
        type:label?classify(label):'other',
        region:area&&area.name?translateRegionName(String(area.name)):translateRegionName(mapName),
        title,
        x:point.x,
        y:point.y
      };
      if(point.floorId!==undefined&&point.floorId!==null){
        marker.floor=String(floorIndex.get(String(point.floorId))||point.floorId);
      }
      if(point.z!==undefined&&Number.isFinite(point.z))marker.note='مستوى عمق: '+point.z;
      markers.push(marker);
    }
    return {
      version:1,
      source:{
        name:'Official Genshin map snapshot via genshin-map-data'+(input.areaId===undefined?'':' · area '+input.areaId),
        url:SOURCE_URL,
        license:'بيانات الخريطة ليست مشمولة برخصة MIT للمستودع؛ راجع شروط المصدر قبل إعادة التوزيع',
        retrievedAt:typeof input.retrievedAt==='string'?input.retrievedAt:''
      },
      markers
    };
  }
  return Object.freeze({SOURCE_URL,LABELS_AR,REGIONS_AR,translateLabelPath,translateRegionName,parseRecords,indexLabels,classify,convertOfficialMap});
});
