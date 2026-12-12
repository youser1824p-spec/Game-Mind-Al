(() => {
  'use strict';
  if(!window.GenshinMapCatalog||!window.GenshinMapCatalogIndexedDB)return;
  const $=id=>document.getElementById(id);
  const status=$('genshinMapCatalogStatus'),summary=$('genshinMapCatalogSummary'),regions=$('genshinMapCatalogRegions');
  const sourceFiles={};
  const fileIds={points:'genshinSourcePoints',labels:'genshinSourceLabels',areas:'genshinSourceAreas',maps:'genshinSourceMaps',floors:'genshinSourceFloors',meta:'genshinSourceMeta'};
  let mapViewer=null;
  let store=null;
  let selectedMarker=null;
  let activeCatalogImportController=null;
  window.cancelGenshinOfficialImport=()=>{
    if(activeCatalogImportController&&!activeCatalogImportController.signal.aborted){
      $('genshinMapImportCancel').disabled=true;
      status.textContent='جارٍ إلغاء الاستيراد والتراجع عن تغييرات هذه العملية…';
      activeCatalogImportController.abort();
    }
  };
  async function render(){
    if(!store)return;
    const progress=await store.statsByRegionType();
    const totals=progress.reduce((sum,row)=>({total:sum.total+row.total,done:sum.done+row.done,pending:sum.pending+row.pending,skipped:sum.skipped+row.skipped}),{total:0,done:0,pending:0,skipped:0});
    const counts=new Map();
    progress.forEach(row=>counts.set(row.region,(counts.get(row.region)||0)+row.total));
    summary.textContent='المواقع المحفوظة: '+totals.total+' · المناطق: '+counts.size+' · المكتمل: '+totals.done+' · غير المكتمل: '+totals.pending+' · المتروك: '+totals.skipped;
    regions.textContent=counts.size?[...counts.entries()].sort((a,b)=>a[0].localeCompare(b[0])).map(([name,count])=>name+': '+count).join(' · '):'لم يُستورد فهرس مواقع بعد.';
  }
  function readFile(file){
    return new Promise((resolve,reject)=>{
      if(!file){reject(new Error('اختر كل ملفات المصدر المطلوبة'));return;}
      if(file.size>15*1024*1024){reject(new Error('حجم '+file.name+' يتجاوز 15 ميغابايت'));return;}
      const reader=new FileReader();
      reader.onload=()=>resolve(String(reader.result));
      reader.onerror=()=>reject(new Error('تعذرت قراءة '+file.name));
      reader.readAsText(file);
    });
  }
  function parseJson(raw,label){
    try{return JSON.parse(raw);}catch(_){throw new Error('ملف '+label+' ليس JSON صالحاً');}
  }
  function populateMaps(){
    const maps=sourceFiles.maps;
    const select=$('genshinSourceMap');
    select.replaceChildren();
    maps.forEach(map=>{
      const option=document.createElement('option');
      option.value=String(map.id);option.textContent=map.name+' ('+map.slug+')';
      select.appendChild(option);
    });
    populateAreas();
  }
  function populateAreas(){
    const maps=sourceFiles.maps;
    const areas=sourceFiles.areas;
    const map=maps.find(item=>String(item.id)===$('genshinSourceMap').value);
    const select=$('genshinSourceArea');
    select.replaceChildren();
    if(!map)return;
    areas.filter(area=>Number(area.mapId)===Number(map.id)).forEach(area=>{
      const option=document.createElement('option');
      option.value=String(area.id);option.textContent=area.name+' · '+area.id;
      select.appendChild(option);
    });
    status.textContent='تم تحميل فهارس المصدر. اختر المنطقة ثم ابدأ الاستيراد.';
  }
  window.populateGenshinSourceAreas=populateAreas;
  window.loadGenshinOfficialSource=async function(){
    try{
      status.textContent='جارٍ قراءة ملفات المصدر…';
      const keys=['points','labels','areas','maps','floors'];
      for(const key of keys){
        const raw=await readFile($(fileIds[key]).files[0]);
        sourceFiles[key]=window.GenshinOfficialMapAdapter.parseRecords(raw,key);
      }
      const metaFile=$(fileIds.meta).files[0];
      sourceFiles.meta=metaFile?parseJson(await readFile(metaFile),'meta'):null;
      populateMaps();
    }catch(error){status.textContent='تعذر تجهيز المصدر: '+error.message;}
  };
  window.setSelectedGenshinMarkerStatus=async function(nextStatus){
    try{
      if(!selectedMarker)throw new Error('حدد علامة على الخريطة أولاً');
      const result=await store.setMarkerStatus(selectedMarker.id,nextStatus);
      if(mapViewer)mapViewer.setMarkerStatus(selectedMarker.id,nextStatus);
      await render();
      const labels={done:'تم العثور عليه',pending:'لم يُسجل بعد',skipped:'متروك'};
      $('genshinMapSelected').textContent='الموقع المحدد: '+selectedMarker.title+' · '+selectedMarker.region+' · '+selectedMarker.id+' · الحالة: '+labels[result.status];
      $('genshinMarkerStatusDone').textContent=nextStatus==='done'?'✓ تم العثور عليه':'تسجيل: تم العثور عليه';
      $('genshinMarkerStatusPending').textContent=nextStatus==='pending'?'الحالة: لم يُسجل':'إعادة إلى غير مكتمل';
      $('genshinMarkerStatusSkipped').textContent=nextStatus==='skipped'?'الحالة: متروك':'تخطي هذا الموقع';
      status.textContent='تم تحديث تقدم الموقع المحدد وحفظه محلياً.';
    }catch(error){status.textContent='تعذر تحديث التقدم: '+error.message;}
  };
  window.openGenshinMapViewer=async function(){
    try{
      if(!sourceFiles.meta)throw new Error('حمّل ملف meta.json أولاً');
      if(!store)throw new Error('قاعدة بيانات المواقع لم تجهز بعد');
      const map=parseJson(JSON.stringify(sourceFiles.maps),'الخرائط').find(item=>String(item.id)===$('genshinSourceMap').value);
      if(!map)throw new Error('اختر خريطة صحيحة');
      if(Number(sourceFiles.meta.mapId)!==Number(map.id))throw new Error('ملف meta.json لا يخص الخريطة المحددة؛ اختر ملف meta من مجلد '+map.slug+'.');
      if(!mapViewer)mapViewer=window.GenshinMapViewer.createGenshinMapViewer({canvas:$('genshinMapCanvas'),onMarkerSelect:async marker=>{
        selectedMarker=marker||null;
        const controls=$('genshinMarkerStatusControls');
        if(!marker){$('genshinMapSelected').textContent='لم يتم تحديد موقع';controls.style.display='none';return;}
        controls.style.display='flex';
        const statuses=await store.getMarkerStatuses([marker.id]);
        const current=statuses[marker.id]||'pending';
        $('genshinMapSelected').textContent='الموقع المحدد: '+marker.title+' · '+marker.region+' · '+marker.id+' · الحالة: '+({done:'تم العثور عليه',pending:'لم يُسجل بعد',skipped:'متروك'}[current]||current);
        $('genshinMarkerStatusDone').textContent=current==='done'?'✓ تم العثور عليه':'تسجيل: تم العثور عليه';
        $('genshinMarkerStatusPending').textContent=current==='pending'?'الحالة: لم يُسجل':'إعادة إلى غير مكتمل';
        $('genshinMarkerStatusSkipped').textContent=current==='skipped'?'الحالة: متروك':'تخطي هذا الموقع';
      },onStatus:message=>{status.textContent=message;}});
      mapViewer.setMeta(sourceFiles.meta,map.slug);
      window.genshinMapViewerZoomIn=()=>mapViewer&&mapViewer.zoomIn();
      window.genshinMapViewerZoomOut=()=>mapViewer&&mapViewer.zoomOut();
      window.genshinMapViewerReset=()=>mapViewer&&mapViewer.reset();
      const count=mapViewer.setMarkers(await store.list({mapId:Number(map.id)}));
      mapViewer.setMarkerStatuses(await store.getAllMarkerStatuses());
      $('genshinMapViewerCard').style.display='block';
      $('genshinMapViewerCard').scrollIntoView({behavior:'smooth',block:'start'});
      status.textContent='تم فتح الخريطة '+map.name+'؛ العلامات المستوردة لهذه الخريطة: '+count+'.';
    }catch(error){status.textContent='تعذر فتح الخريطة: '+error.message;}
  };
  window.importGenshinOfficialArea=async function(){
    if(activeCatalogImportController){status.textContent='هناك عملية استيراد جارية بالفعل؛ يمكنك إلغاؤها من زر الإلغاء.';return;}
    const controller=new AbortController();
    activeCatalogImportController=controller;
    const importButton=$('genshinMapImportButton'),cancelButton=$('genshinMapImportCancel');
    importButton.disabled=true;cancelButton.disabled=false;cancelButton.style.display='inline-flex';
    try{
      if(!store)throw new Error('قاعدة بيانات الخرائط لم تجهز بعد');
      if(!sourceFiles.points||!sourceFiles.labels||!sourceFiles.areas||!sourceFiles.maps||!sourceFiles.floors)throw new Error('حمّل ملفات المصدر الخمسة الأساسية أولاً');
      const map=sourceFiles.maps.find(item=>String(item.id)===$('genshinSourceMap').value);
      const areaId=Number($('genshinSourceArea').value);
      if(!map||!Number.isInteger(areaId))throw new Error('اختر خريطة ومنطقة صحيحتين');
      status.textContent='جارٍ تحويل المواقع وتجهيز الاستيراد الذري…';
      const doc=window.GenshinOfficialMapAdapter.convertOfficialMap({
        map,points:sourceFiles.points,labels:sourceFiles.labels,areas:sourceFiles.areas,
        floors:sourceFiles.floors,areaId
      });
      const result=await store.importData(doc,{
        signal:controller.signal,
        batchSize:50,
        onProgress:({processed,total})=>{status.textContent='جارٍ استيراد المواقع '+processed+' / '+total+'؛ يمكنك الإلغاء وسيتم التراجع عن العملية كلها.';}
      });
      await render();
      if(mapViewer&&sourceFiles.meta&&Number(sourceFiles.meta.mapId)===Number(map.id)){mapViewer.setMeta(sourceFiles.meta,map.slug);mapViewer.setMarkers(await store.list({mapId:Number(map.id)}));}
      status.textContent='اكتمل استيراد '+map.name+' / '+(sourceFiles.areas.find(x=>Number(x.id)===areaId)?.name||areaId)+': أضيف '+result.added+' موقع، وحُدّث '+result.updated+' موقع موجود مع الحفاظ على حالات التقدم. الإجمالي '+result.total+'.';
    }catch(error){status.textContent='لم يكتمل الاستيراد: '+(error.message||'خطأ غير معروف');}
    finally{
      activeCatalogImportController=null;
      importButton.disabled=false;cancelButton.disabled=true;cancelButton.style.display='none';
    }
  };
  (async()=>{
    try{
      if(!window.GenshinMapViewer)throw new Error('عارض الخريطة غير محمّل');
      store=window.GenshinMapCatalogIndexedDB.createGenshinMapCatalogIndexedDBStore();
      window.getGenshinCatalogFloorCandidates=async(regionId)=>{
        if(!store||!window.GenshinRegions||!window.GenshinMapIdentityObserver)return [];
        const region=window.GenshinRegions.find(regionId);
        if(!region)return [];
        const aliases=[region.id,region.name,region.label].map(value=>window.GenshinMapIdentityObserver.normalize(value));
        const markers=await store.list({regions:[region.id,region.name,region.label].filter(value=>typeof value==='string'&&value)});
        const floors=new Map();
        for(const marker of markers){
          if(typeof marker.floor!=='string'||!marker.floor.trim())continue;
          const markerRegion=window.GenshinMapIdentityObserver.normalize(marker.region);
          if(!aliases.includes(markerRegion))continue;
          floors.set(marker.floor,{name:marker.floor,aliases:[]});
        }
        return [...floors.values()];
      };
      window.rankGenshinObjectiveMapCandidates=(candidates,options={})=>{
        if(!window.GenshinMapCatalog||typeof window.GenshinMapCatalog.rankObjectiveCandidates!=='function')return [];
        return window.GenshinMapCatalog.rankObjectiveCandidates(candidates,options);
      };
      window.findGenshinObjectiveMapCandidates=async({goal='',visibleText='',region='',mapId,floor,limit=10}={})=>{
        if(!store||typeof store.findObjectiveCandidates!=='function')return [];
        return store.findObjectiveCandidates({goal,visibleText,region,mapId,floor,limit});
      };
      window.getGenshinMapCatalogSnapshot=async()=>{
        if(!store)return {available:false,markers:[],reason:'فهرس الخرائط غير متاح.'};
        try{return {available:true,markers:await store.list()};}
        catch(error){return {available:false,markers:[],reason:error&&error.message||'تعذرت قراءة فهرس الخرائط.'};}
      };
      window.findGenshinMarkersByConfirmedType=async({confirmedType='',region='',mapId,floor,limit=20}={})=>{
        if(!store||!window.GenshinMapCatalog||
          typeof window.GenshinMapCatalog.findMarkersByConfirmedType!=='function')
          return {available:false,reason:'فهرس العلامات غير متاح.',candidates:[]};
        const allMarkers=await store.list({region,mapId,type:confirmedType});
        const filtered=window.GenshinMapCatalog.findMarkersByConfirmedType(
          allMarkers,{confirmedType,region,mapId,floor,limit}
        );
        return {...filtered,allMarkers};
      };
      window.matchGenshinCalibrationAnchorsToCatalog=async(anchors,identity)=>{
        if(!store||!window.GenshinMapCatalog||
          typeof window.GenshinMapCatalog.matchCalibrationAnchorsToCatalog!=='function')
          return {available:false,verified:false,canGuideMovement:false,
            reason:'مطابقة مراجع المعايرة مع فهرس الخرائط غير متاحة.',matches:[]};
        if(typeof store.getMarkersByIds!=='function')return {available:false,verified:false,canGuideMovement:false,
          reason:'القراءة المحددة لمراجع المعايرة غير متاحة.',matches:[]};
        const referenceIds=Array.isArray(anchors)?anchors.map(anchor=>anchor?.referenceId):[];
        const markers=await store.getMarkersByIds(referenceIds);
        return window.GenshinMapCatalog.matchCalibrationAnchorsToCatalog(
          markers,anchors,identity||{}
        );
      };
      window.assessGenshinWaypointFromPlayerPosition=(candidate,playerPosition,options={})=>{
        if(!window.GenshinMapCatalog||typeof window.GenshinMapCatalog.assessPlayerRelativeWaypoint!=='function')
          return {verified:false,canGuideMovement:false,reason:'أداة التحقق من موقع اللاعب غير متاحة'};
        return window.GenshinMapCatalog.assessPlayerRelativeWaypoint(candidate,playerPosition,options);
      };
      window.loadLatestGenshinWaypointProjection=async function(){
        const output=$('genshinWaypointProjectionResult');
        try{
          if(!selectedMarker)throw new Error('حدد علامة من الخريطة أولاً.');
          if(typeof window.projectLatestGenshinPlayerPosition!=='function')
            throw new Error('وظيفة إسقاط موضع اللاعب غير متاحة في هذه الصفحة.');
          const projection=await window.projectLatestGenshinPlayerPosition();
          if(!projection||projection.available!==true)
            throw new Error(projection?.reason||'لا يوجد إسقاط حديث صالح.');
          $('genshinWaypointPlayerProjection').value=JSON.stringify(projection,null,2);
          window.reviewSelectedGenshinWaypointProjection();
          window.renderNearestGenshinWaypointCandidates(projection);
        }catch(error){
          output.textContent='تعذر جلب الإسقاط الحالي: '+(error.message||'الرصد أو المعايرة غير متاحين.');
        }
      };
      window.renderNearestGenshinWaypointCandidates=async function(playerPosition){
        const list=$('genshinWaypointCandidates');
        const summary=$('genshinWaypointCandidatesSummary');
        if(!list||!summary)return;
        list.replaceChildren();
        if(mapViewer)mapViewer.setHighlightedMarkers([]);
        try{
          if(!playerPosition||playerPosition.available!==true){
            summary.textContent='لا يوجد إسقاط حديث صالح للمقارنة.';
            return;
          }
          const all=await store.list({region:playerPosition.region});
          const sameIdentity=all.filter(marker=>
            marker.mapId===Number(playerPosition.mapId)&&
            (marker.floor||null)===(playerPosition.floor||null)
          );
          const ranked=sameIdentity.map(marker=>({
            marker,
            comparison:window.GenshinMapCatalog.assessProjectedWaypointCandidate(
              {marker},playerPosition,{nowMs:Date.now(),maxAgeMs:1500}
            )
          })).filter(item=>item.comparison.available===true)
            .sort((a,b)=>a.comparison.distanceMapUnits-b.comparison.distanceMapUnits)
            .slice(0,8);
          if(!ranked.length){
            summary.textContent='لا توجد علامات متوافقة مكانياً في الخريطة والمنطقة والطابق الحالي.';
            return;
          }
          summary.textContent='أقرب '+ranked.length+' علامات مرشحة · نتائج تقريبية غير مؤكدة:';
          if(mapViewer)mapViewer.setHighlightedMarkers(ranked.map(item=>item.marker.id));
          for(const item of ranked){
            const li=document.createElement('li');
            const marker=item.marker,result=item.comparison;
            li.textContent=marker.title+' · مسافة '+result.distanceMapUnits.toFixed(2)+
              ' · ΔX '+result.delta.x.toFixed(2)+' · ΔY '+result.delta.y.toFixed(2)+
              ' · زاوية إحداثيات الفهرس '+result.bearingDegrees.toFixed(1)+'° · تأكيد يدوي مطلوب';
            list.appendChild(li);
          }
        }catch(error){
          summary.textContent='تعذر ترتيب العلامات: '+(error.message||'خطأ غير معروف');
        }
      };
      window.reviewSelectedGenshinWaypointProjection=function(){
        const output=$('genshinWaypointProjectionResult');
        const markerInfo=$('genshinWaypointSelectedInfo');
        try{
          if(!selectedMarker)throw new Error('حدد علامة من الخريطة أولاً.');
          markerInfo.textContent='العلامة: '+selectedMarker.title+' · الخريطة '+selectedMarker.mapId+
            ' · '+selectedMarker.region+' · '+(selectedMarker.floor||'طابق غير محدد')+
            ' · ('+selectedMarker.x+', '+selectedMarker.y+')';
          const raw=$('genshinWaypointPlayerProjection').value.trim();
          if(!raw)throw new Error('ألصق ناتج إسقاط موضع اللاعب غير المؤكد أولاً.');
          const playerPosition=JSON.parse(raw);
          const result=window.GenshinMapCatalog.assessProjectedWaypointCandidate(
            {marker:selectedMarker},playerPosition,{maxAgeMs:1500}
          );
          if(result.available!==true){
            output.textContent='لم تُقبل المقارنة: '+(result.reason||'البيانات لا تستوفي شروط المقارنة.');
            return;
          }
          output.textContent='مرشح مكاني غير مؤكد · المسافة: '+result.distanceMapUnits.toFixed(2)+
            ' وحدة خريطة · الاتجاه التقريبي: '+result.bearingDegrees.toFixed(1)+
            '° · يتطلب تأكيداً يدوياً. '+result.reason;
        }catch(error){output.textContent='تعذرت المراجعة: '+(error.message||'بيانات غير صالحة');}
      };
      const state=await store.load();
      await render();
      status.textContent='قاعدة IndexedDB جاهزة · '+state.total+' موقع محفوظ.';
    }catch(error){status.textContent='تعذر تشغيل التخزين المحلي: '+error.message+'؛ لم يتم استخدام localStorage كبديل لتجنب فقدان بيانات الخرائط الكبيرة.';}
  })();
})();