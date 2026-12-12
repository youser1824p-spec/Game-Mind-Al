'use strict';

(function(root,factory){
  const api=factory(typeof require==='function'?require('./genshin-localization'):root.GenshinLocalization);
  if(typeof module==='object'&&module.exports)module.exports=api;
  if(root)root.GenshinLocalizationImport=api;
})(typeof globalThis!=='undefined'?globalThis:this,function(localization){
  const VERSION=1;
  const ALLOWED=Object.freeze(['character','weapon','artifact','dialogue','region','questType','questStatus','mapType','mapLabel','mapRegion']);
  const DEFAULT_KEY='game-mind-al.genshin-localization-import.v1';
  const FORBIDDEN=new Set(['__proto__','prototype','constructor']);

  function cleanText(value,label,max=180){
    if(typeof value!=='string'||!value.trim()||value.trim().length>max)
      throw new TypeError(label+' غير صالح');
    return value.trim();
  }
  function normalizeSource(source){
    if(!source||typeof source!=='object'||Array.isArray(source))
      throw new Error('يجب إرفاق بيانات مصدر القاموس');
    const normalized={
      name:cleanText(source.name,'اسم المصدر',120),
      url:cleanText(source.url,'رابط المصدر',500),
      license:cleanText(source.license,'ترخيص الاستخدام',160),
      retrievedAt:source.retrievedAt==null||source.retrievedAt===''?'':cleanText(source.retrievedAt,'تاريخ الحصول',40)
    };
    if(!/^https:\/\//i.test(normalized.url))
      throw new TypeError('يجب أن يكون رابط المصدر آمناً (HTTPS)');
    return normalized;
  }

  function normalizeDocument(raw){
    let data=raw;
    if(typeof raw==='string'){
      try{data=JSON.parse(raw);}catch(_){throw new Error('ملف قاموس التعريب ليس JSON صالحاً');}
    }
    if(!data||typeof data!=='object'||Array.isArray(data)||data.version!==VERSION)
      throw new Error('إصدار ملف قاموس التعريب غير مدعوم');
    const normalizedSource=normalizeSource(data.source);
    const input=data.translations;
    if(!input||typeof input!=='object'||Array.isArray(input))
      throw new Error('قاموس الترجمات غير صالح');
    const translations=Object.create(null);
    let count=0;
    for(const namespace of Object.keys(input)){
      if(!ALLOWED.includes(namespace))throw new Error('مساحة التعريب غير مسموح باستيرادها: '+namespace);
      const entries=input[namespace];
      if(!entries||typeof entries!=='object'||Array.isArray(entries))
        throw new TypeError('جدول الترجمات غير صالح: '+namespace);
      const normalized=Object.create(null);
      for(const key of Object.keys(entries)){
        const safeKey=cleanText(key,'مفتاح الترجمة',160);
        if(FORBIDDEN.has(safeKey))throw new Error('مفتاح ترجمة محظور');
        const value=cleanText(entries[key],'النص العربي',180);
        if(!/[\u0600-\u06FF]/.test(value))
          throw new TypeError('يجب أن يحتوي النص على أحرف عربية: '+safeKey);
        normalized[safeKey]=value;
        count++;
        if(count>20000)throw new Error('ملف التعريب يتجاوز الحد المسموح (20000 ترجمة)');
      }
      translations[namespace]=normalized;
    }
    if(!count)throw new Error('لا يحتوي الملف على ترجمات');
    return {version:VERSION,source:normalizedSource,translations,count};
  }

  function normalizeBackup(raw){
    let data=raw;
    if(typeof raw==='string'){
      try{data=JSON.parse(raw);}catch(_){throw new Error('نسخة قاموس التعريب ليست JSON صالحة');}
    }
    if(!data||typeof data!=='object'||Array.isArray(data)||data.version!==VERSION||data.backup!==true)
      throw new Error('صيغة النسخة الاحتياطية غير مدعومة');
    if(!Array.isArray(data.sources))throw new Error('قائمة مصادر النسخة الاحتياطية غير صالحة');
    const sources=data.sources.map(normalizeSource);
    const input=data.entries;
    if(!input||typeof input!=='object'||Array.isArray(input))throw new Error('مدخلات النسخة الاحتياطية غير صالحة');
    const translations=Object.create(null);let count=0;
    for(const ns of Object.keys(input)){
      if(!ALLOWED.includes(ns))throw new Error('مساحة تعريب محفوظة غير مسموح بها: '+ns);
      const entries=input[ns];
      if(!entries||typeof entries!=='object'||Array.isArray(entries))throw new TypeError('جدول الترجمات غير صالح: '+ns);
      const normalized=Object.create(null);
      for(const key of Object.keys(entries)){
        const safeKey=cleanText(key,'مفتاح الترجمة',160);
        if(FORBIDDEN.has(safeKey))throw new Error('مفتاح ترجمة محظور');
        const value=cleanText(entries[key],'النص العربي',180);
        if(!/[\u0600-\u06FF]/.test(value))throw new TypeError('يجب أن يحتوي النص على أحرف عربية: '+safeKey);
        normalized[safeKey]=value;if(++count>20000)throw new Error('النسخة الاحتياطية تتجاوز الحد المسموح (20000 ترجمة)');
      }
      translations[ns]=normalized;
    }
    if(count&&!sources.length)throw new Error('النسخة الاحتياطية لا تحتوي على مصدر موثق');
    return {translations,sources,count};
  }

  function createImportStore({storage=null,key=DEFAULT_KEY}={}){
    const storageKey=cleanText(key,'مفتاح التخزين',180);
    let entries=Object.create(null),sources=[];
    function persist(nextEntries,nextSources){
      if(!storage)return;
      try{storage.setItem(storageKey,JSON.stringify({version:VERSION,entries:nextEntries,sources:nextSources}));}
      catch(error){throw new Error('تعذر حفظ قاموس التعريب محلياً: '+(error&&error.message||'خطأ تخزين'));}
    }
    function importData(raw){
      let doc,importedSources;
      let parsed=raw;
      if(typeof raw==='string'){try{parsed=JSON.parse(raw);}catch(_){throw new Error('ملف قاموس التعريب ليس JSON صالحاً');}}
      if(parsed&&parsed.backup===true){doc=normalizeBackup(parsed);importedSources=doc.sources;}
      else{doc=normalizeDocument(parsed);importedSources=[doc.source];}
      const next=Object.create(null);
      for(const ns of Object.keys(entries))next[ns]=Object.assign(Object.create(null),entries[ns]);
      for(const ns of Object.keys(doc.translations)){
        if(!next[ns])next[ns]=Object.create(null);
        for(const key of Object.keys(doc.translations[ns])){
          const value=doc.translations[ns][key],old=next[ns][key];
          if(old!==undefined&&old!==value)
            throw new Error('تعارض في ترجمة المفتاح '+ns+'.'+key+'؛ لم يتم استبدال الترجمة السابقة');
          next[ns][key]=value;
        }
      }
      const nextSources=sources.slice();
      for(const source of importedSources){
        const sourceKey=source.name+'|'+source.url;
        if(!nextSources.some(s=>s.name+'|'+s.url===sourceKey))nextSources.push(source);
      }
      persist(next,nextSources);
      entries=next;sources=nextSources;
      return {imported:doc.count,namespaces:Object.keys(doc.translations),sources:sources.length};
    }
    function translate(namespace,key,fallback){
      const imported=entries[namespace]&&entries[namespace][String(key)];
      if(imported)return imported;
      return localization.translate(namespace,key,fallback);
    }
    function coverage(namespace,keys){
      if(!Array.isArray(keys))throw new TypeError('قائمة مفاتيح التعريب يجب أن تكون مصفوفة');
      const base=localization.dictionary(namespace);
      const imported=entries[namespace]||{};
      const unique=[...new Set(keys.map(String))];
      const missing=unique.filter(k=>!Object.prototype.hasOwnProperty.call(base,k)&&!Object.prototype.hasOwnProperty.call(imported,k));
      const translated=unique.length-missing.length;
      return {namespace,total:unique.length,translated,missing:missing.length,
        percent:unique.length?Math.round(translated/unique.length*100):100,missingKeys:missing};
    }
    function listSources(){return sources.map(source=>({...source}));}
    function translationCounts(){
      return ALLOWED.map(namespace=>{
        const importedCount=Object.keys(entries[namespace]||{}).length;
        const builtInCount=Object.keys(localization.dictionary(namespace)).length;
        return {
          namespace,
          imported:importedCount,
          builtIn:builtInCount,
          total:importedCount+builtInCount
        };
      });
    }
    function exportData(){
      return JSON.stringify({version:VERSION,backup:true,entries,sources},null,2);
    }
    function load(){
      if(!storage)return {namespaces:Object.keys(entries),sources:listSources()};
      const raw=storage.getItem(storageKey);
      if(raw===null)return {namespaces:[],sources:[]};
      let parsed;
      try{parsed=JSON.parse(raw);}catch(_){throw new Error('بيانات قاموس التعريب المحفوظة تالفة؛ لم يتم استبدالها');}
      if(!parsed||parsed.version!==VERSION||!parsed.entries||typeof parsed.entries!=='object'||!Array.isArray(parsed.sources))
        throw new Error('صيغة قاموس التعريب المحفوظة غير مدعومة');
      const next=Object.create(null);
      for(const ns of Object.keys(parsed.entries)){
        if(!ALLOWED.includes(ns)||!parsed.entries[ns]||typeof parsed.entries[ns]!=='object'||Array.isArray(parsed.entries[ns]))
          throw new Error('مساحة تعريب محفوظة غير صالحة');
        next[ns]=Object.create(null);
        for(const k of Object.keys(parsed.entries[ns])){
          const keyName=cleanText(k,'مفتاح الترجمة',160),value=cleanText(parsed.entries[ns][k],'النص العربي',180);
          if(FORBIDDEN.has(keyName)||!/[\u0600-\u06FF]/.test(value))throw new Error('بيانات ترجمة محفوظة غير صالحة');
          next[ns][keyName]=value;
        }
      }
      const nextSources=parsed.sources.map(normalizeSource);
      const entryCount=Object.values(next).reduce((sum,group)=>sum+Object.keys(group).length,0);
      if(entryCount&&!nextSources.length)throw new Error('الترجمات المحفوظة تفتقد بيانات المصدر');
      if(entryCount>20000)throw new Error('البيانات المحفوظة تتجاوز الحد المسموح');
      entries=next;sources=nextSources;
      return {namespaces:Object.keys(entries),sources:listSources()};
    }
    return Object.freeze({importData,translate,coverage,listSources,translationCounts,exportData,load});
  }

  return Object.freeze({VERSION,ALLOWED,normalizeDocument,normalizeBackup,createImportStore});
});
