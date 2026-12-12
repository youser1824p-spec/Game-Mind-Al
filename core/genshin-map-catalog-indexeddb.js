'use strict';

(function(root,factory){
  const api=factory();
  if(typeof module==='object'&&module.exports)module.exports=api;
  if(root)root.GenshinMapCatalogIndexedDB=api;
})(typeof globalThis!=='undefined'?globalThis:this,function(){
  const DB_VERSION=3;
  const DEFAULT_DB='game-mind-al.genshin-map-catalog';
  const MARKERS='markers', SOURCES='sources', MARKER_STATUS='markerStatus';

  function requestResult(request){
    return new Promise((resolve,reject)=>{
      request.onsuccess=()=>resolve(request.result);
      request.onerror=()=>reject(request.error||new Error('فشل طلب قاعدة البيانات'));
    });
  }
  function transactionDone(transaction){
    return new Promise((resolve,reject)=>{
      transaction.oncomplete=()=>resolve();
      transaction.onabort=()=>reject(transaction.error||new Error('أُلغيت معاملة قاعدة البيانات'));
      transaction.onerror=()=>reject(transaction.error||new Error('فشلت معاملة قاعدة البيانات'));
    });
  }
  function createGenshinMapCatalogIndexedDBStore({indexedDB=root&&root.indexedDB,name=DEFAULT_DB}={}){
    if(!indexedDB||typeof indexedDB.open!=='function')throw new Error('IndexedDB غير متاح في هذا المتصفح');
    let databasePromise=null;
    function open(){
      if(databasePromise)return databasePromise;
      let cachedOpen;
      cachedOpen=new Promise((resolve,reject)=>{
        const request=indexedDB.open(name,DB_VERSION);
        request.onupgradeneeded=()=>{
          const db=request.result;
          const markerStore=db.objectStoreNames.contains(MARKERS)?request.transaction.objectStore(MARKERS):db.createObjectStore(MARKERS,{keyPath:'id'});
          if(!markerStore.indexNames.contains('mapId'))markerStore.createIndex('mapId','mapId',{unique:false});
          if(!db.objectStoreNames.contains(SOURCES))db.createObjectStore(SOURCES,{keyPath:'key'});
          if(!db.objectStoreNames.contains(MARKER_STATUS))db.createObjectStore(MARKER_STATUS,{keyPath:'markerId'});
        };
        request.onsuccess=()=>{
          const db=request.result;
          db.onversionchange=()=>{
            db.close();
            if(databasePromise===cachedOpen)databasePromise=null;
          };
          resolve(db);
        };
        request.onerror=()=>reject(request.error||new Error('تعذر فتح قاعدة بيانات الخرائط'));
        request.onblocked=()=>reject(new Error('قاعدة بيانات الخرائط محجوبة من تبويب آخر'));
      }).catch(error=>{if(databasePromise===cachedOpen)databasePromise=null;throw error;});
      databasePromise=cachedOpen;
      return databasePromise;
    }
    async function load(){
      const db=await open(),tx=db.transaction([MARKERS,SOURCES],'readonly');
      const done=transactionDone(tx);
      const [total,sources]=await Promise.all([
        requestResult(tx.objectStore(MARKERS).count()),
        requestResult(tx.objectStore(SOURCES).getAll())
      ]);
      await done;
      return {total,sources:sources.map(s=>s.source)};
    }
    async function list(filters={}){
      const db=await open(),tx=db.transaction(MARKERS,'readonly'),done=transactionDone(tx);
      const store=tx.objectStore(MARKERS),rows=[];
      const source=filters.mapId!==undefined&&store.indexNames.contains('mapId')
        ?store.index('mapId').openCursor(root.IDBKeyRange.only(Number(filters.mapId)))
        :store.openCursor();
      await new Promise((resolve,reject)=>{
        source.onerror=()=>reject(source.error||new Error('تعذر قراءة علامات الخريطة'));
        source.onsuccess=()=>{
          const cursor=source.result;
          if(!cursor){resolve();return;}
          const marker=cursor.value;
          const regionMatches=Array.isArray(filters.regions)
            ?filters.regions.includes(marker.region)
            :(!filters.region||marker.region===filters.region);
          if((filters.mapId===undefined||marker.mapId===Number(filters.mapId))&&
            regionMatches&&(!filters.type||marker.type===filters.type))rows.push(marker);
          cursor.continue();
        };
      });
      await done;
      return rows;
    }
    async function importData(raw,{signal,onProgress,batchSize=50}={}){
      if(!root.GenshinMapCatalog)throw new Error('وحدة التحقق من فهرس الخرائط غير محملة');
      if(signal&&signal.aborted)throw new Error('أُلغي الاستيراد قبل البدء؛ لم تتغير البيانات');
      const doc=root.GenshinMapCatalog.normalizeDocument(raw);
      const step=Number.isInteger(batchSize)&&batchSize>0?Math.min(batchSize,500):50;
      const db=await open();
      if(signal&&signal.aborted)throw new Error('أُلغي الاستيراد أثناء فتح قاعدة البيانات؛ لم تتغير البيانات');
      const tx=db.transaction([MARKERS,SOURCES],'readwrite');
      const done=transactionDone(tx),markerStore=tx.objectStore(MARKERS),sourceStore=tx.objectStore(SOURCES);
      let added=0,updated=0,total=0,importError=null,index=0,finished=false,resolveWork=null;
      const abort=(error)=>{
        if(finished)return;
        importError=error;
        try{tx.abort();}catch(_){}
        if(resolveWork)resolveWork();
      };
      const onAbort=()=>abort(new Error('أُلغي الاستيراد؛ تراجعت قاعدة البيانات عن كل تغييرات هذه العملية'));
      if(signal)signal.addEventListener('abort',onAbort,{once:true});
      tx.addEventListener('complete',()=>{finished=true;});
      tx.addEventListener('abort',()=>{
        if(!finished&&!importError)importError=tx.error||new Error('أُلغيت معاملة استيراد الفهرس');
        if(resolveWork)resolveWork();
      });
      await new Promise(resolve=>{
        resolveWork=resolve;
        const fail=error=>{abort(error);resolve();};
        const processBatch=()=>{
          if(signal&&signal.aborted){fail(new Error('أُلغي الاستيراد؛ تراجعت قاعدة البيانات عن كل تغييرات هذه العملية'));return;}
          if(index>=doc.markers.length){
            const sourceKey=doc.source.name+'|'+doc.source.url;
            const sourceRequest=sourceStore.get(sourceKey);
            sourceRequest.onerror=()=>fail(sourceRequest.error||new Error('تعذر قراءة مصدر الفهرس'));
            sourceRequest.onsuccess=()=>{
              if(!sourceRequest.result)sourceStore.put({key:sourceKey,source:doc.source});
              const countRequest=markerStore.count();
              countRequest.onerror=()=>fail(countRequest.error||new Error('تعذر حساب عدد المواقع'));
              countRequest.onsuccess=()=>{total=countRequest.result;resolve();};
            };
            return;
          }
          const batch=doc.markers.slice(index,index+step);
          index+=batch.length;
          let completed=0,failed=false;
          for(const marker of batch){
            const getRequest=markerStore.get(marker.id);
            getRequest.onerror=()=>{if(!failed){failed=true;fail(getRequest.error||new Error('تعذر فحص الموقع الموجود'));}};
            getRequest.onsuccess=()=>{
              if(failed)return;
              const existingMarker=getRequest.result;
              if(existingMarker&&existingMarker.region!==marker.region){
                failed=true;
                fail(new Error('تعارض معرّف الموقع بين منطقتين؛ أُوقف الاستيراد لحماية بيانات المنطقة الموجودة'));
                return;
              }
              const putRequest=markerStore.put({...marker});
              putRequest.onerror=()=>{if(!failed){failed=true;fail(putRequest.error||new Error('تعذر حفظ الموقع'));}};
              putRequest.onsuccess=()=>{
                if(failed)return;
                if(existingMarker)updated++;else added++;
                completed++;
                if(completed===batch.length){
                  try{if(typeof onProgress==='function')onProgress({processed:index,total:doc.markers.length,added,updated});}
                  catch(error){fail(error);return;}
                  processBatch();
                }
              };
            };
          }
        };
        processBatch();
      });
      try{await done;}catch(error){if(!importError)importError=error;}
      finally{if(signal)signal.removeEventListener('abort',onAbort);}
      if(importError)throw importError;
      return {added,updated,total,source:doc.source.name};
    }
    async function findObjectiveCandidates(options={}){
      if(!root.GenshinMapCatalog||typeof root.GenshinMapCatalog.findObjectiveCandidates!=='function')
        throw new Error('بحث مرشّحات أهداف الخريطة غير متاح');
      const markers=await list(options.region?{region:options.region}:{});
      return root.GenshinMapCatalog.findObjectiveCandidates(markers,options);
    }
    async function stats(region){
      const markers=await list(region?{region}:{});
      const types=root.GenshinMapCatalog.TYPES;
      return {region:region||null,total:markers.length,byType:types.map(type=>({type,count:markers.filter(m=>m.type===type).length})).filter(x=>x.count)};
    }
    async function getMarkersByIds(ids){
      if(!Array.isArray(ids))throw new TypeError('قائمة معرّفات المواقع غير صالحة');
      const unique=[...new Set(ids.filter(id=>typeof id==='string'&&id.trim()))];
      const db=await open(),tx=db.transaction(MARKERS,'readonly'),done=transactionDone(tx);
      const rows=await Promise.all(unique.map(id=>requestResult(tx.objectStore(MARKERS).get(id))));
      await done;
      return rows.filter(Boolean);
    }
    async function getMarkerStatuses(ids){
      if(!Array.isArray(ids))throw new TypeError('قائمة معرّفات المواقع غير صالحة');
      const unique=[...new Set(ids.filter(id=>typeof id==='string'&&id.trim()))];
      const db=await open(),tx=db.transaction(MARKER_STATUS,'readonly'),done=transactionDone(tx);
      const rows=await Promise.all(unique.map(id=>requestResult(tx.objectStore(MARKER_STATUS).get(id))));
      await done;
      const result={};
      rows.forEach(row=>{if(row)result[row.markerId]=row.status;});
      return result;
    }
    async function getAllMarkerStatuses(){
      const db=await open(),tx=db.transaction(MARKER_STATUS,'readonly'),done=transactionDone(tx);
      const rows=await requestResult(tx.objectStore(MARKER_STATUS).getAll());
      await done;
      const result={};
      for(const row of rows)result[row.markerId]=row.status;
      return result;
    }
    async function setMarkerStatus(markerId,status){
      if(typeof markerId!=='string'||!markerId.trim())throw new TypeError('معرّف الموقع غير صالح');
      if(!['pending','done','skipped'].includes(status))throw new TypeError('حالة الموقع غير صالحة');
      const db=await open(),tx=db.transaction([MARKERS,MARKER_STATUS],'readwrite'),done=transactionDone(tx);
      const marker=await requestResult(tx.objectStore(MARKERS).get(markerId));
      if(!marker){tx.abort();try{await done;}catch(_){}throw new Error('الموقع غير موجود في فهرس الخريطة');}
      tx.objectStore(MARKER_STATUS).put({markerId,status,updatedAt:Date.now()});
      await done;
      return {markerId,status};
    }
    async function statsByRegionType(region){
      const db=await open(),tx=db.transaction([MARKERS,MARKER_STATUS],'readonly'),done=transactionDone(tx);
      const markerStore=tx.objectStore(MARKERS),statusStore=tx.objectStore(MARKER_STATUS),groups=new Map();
      await new Promise((resolve,reject)=>{
        const cursorRequest=markerStore.openCursor();
        cursorRequest.onerror=()=>reject(cursorRequest.error||new Error('تعذر حساب إحصاءات الفهرس'));
        cursorRequest.onsuccess=()=>{
          const cursor=cursorRequest.result;
          if(!cursor){resolve();return;}
          const marker=cursor.value;
          if(region&&marker.region!==region){cursor.continue();return;}
          const statusRequest=statusStore.get(marker.id);
          statusRequest.onerror=()=>reject(statusRequest.error||new Error('تعذر قراءة حالة الموقع'));
          statusRequest.onsuccess=()=>{
            const key=marker.region+'|'+marker.type;
            if(!groups.has(key))groups.set(key,{region:marker.region,type:marker.type,total:0,done:0,pending:0,skipped:0});
            const row=groups.get(key);row.total++;
            const status=statusRequest.result?.status||'pending';
            if(Object.prototype.hasOwnProperty.call(row,status))row[status]++;
            cursor.continue();
          };
        };
      });
      await done;
      return [...groups.values()].sort((a,b)=>a.region.localeCompare(b.region)||a.type.localeCompare(b.type));
    }
    async function exportData(){
      const markers=await list();
      return JSON.stringify({version:root.GenshinMapCatalog.VERSION,source:{name:'Game-Mind-Al local catalog',url:'',license:'user-managed'},markers},null,2);
    }
    return Object.freeze({load,list,importData,findObjectiveCandidates,stats,getMarkersByIds,getMarkerStatuses,getAllMarkerStatuses,setMarkerStatus,statsByRegionType,exportData});
  }
  return Object.freeze({DB_VERSION,DEFAULT_DB,createGenshinMapCatalogIndexedDBStore});
});
