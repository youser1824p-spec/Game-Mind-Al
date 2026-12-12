'use strict';

(function(root){
  if(!root||!root.document)return;
  const byId=id=>root.document.getElementById(id);
  function getStore(){
    if(!root.GenshinLocalizationImport)throw new Error('محرك استيراد قاموس التعريب غير محمّل');
    if(!root.genshinArabicGlossaryStore){
      root.genshinArabicGlossaryStore=root.GenshinLocalizationImport.createImportStore({storage:root.localStorage});
      root.genshinArabicGlossaryStore.load();
    }
    return root.genshinArabicGlossaryStore;
  }
  function status(message,isError=false){
    const el=byId('genshinGlossaryStatus');
    if(el){el.textContent=message;el.dataset.state=isError?'error':'ok';}
  }
  function refresh(){
    try{
      const store=getStore(),sources=store.listSources();
      const summary=byId('genshinGlossarySources');
      if(summary)summary.textContent=sources.length
        ?'مصادر القاموس المحفوظة: '+sources.map(s=>s.name+' ('+s.license+')').join('، ')
        :'لم يُستورد قاموس خارجي بعد.';
      const coverage=byId('genshinGlossaryCoverage');
      if(coverage){
        const labels={character:'الشخصيات',weapon:'الأسلحة',artifact:'الآثار',dialogue:'الحوارات',region:'المناطق',questType:'أنواع المهام',questStatus:'حالات المهام',mapType:'أنواع علامات الخريطة',mapLabel:'تسميات الخريطة',mapRegion:'أسماء المناطق على الخريطة'};
        coverage.textContent='حالة القواميس (مدمج + مستورد): '+store.translationCounts().map(item=>(labels[item.namespace]||item.namespace)+': '+item.builtIn+' + '+item.imported+' = '+item.total).join(' · ');
      }
    }catch(error){status(error.message,true);}
  }
  root.importGenshinArabicGlossary=async function(){
    const input=byId('genshinGlossaryFile');
    const file=input&&input.files&&input.files[0];
    if(!file){status('اختر ملف قاموس JSON أولاً.',true);return;}
    if(file.size>5*1024*1024){status('حجم الملف يتجاوز الحد المسموح (5 MB).',true);return;}
    try{
      const raw=await file.text();
      const result=getStore().importData(raw);
      status('تم استيراد '+result.imported+' ترجمة بعد التحقق من المصدر والترخيص. لم تُستبدل أي ترجمة متعارضة.');
      refresh();
      input.value='';
    }catch(error){status(error&&error.message||'تعذر استيراد القاموس.',true);}
  };
  root.exportGenshinArabicGlossaryBackup=function(){
    try{
      const content=getStore().exportData();
      const blob=new Blob([content],{type:'application/json;charset=utf-8'});
      const url=root.URL.createObjectURL(blob);
      const link=root.document.createElement('a');
      link.href=url;
      link.download='genshin-arabic-glossary-backup.json';
      root.document.body.appendChild(link);
      link.click();
      link.remove();
      root.setTimeout(()=>root.URL.revokeObjectURL(url),1000);
      status('تم تجهيز نسخة احتياطية قابلة للاستيراد من القواميس ومصادرها.');
      return true;
    }catch(error){status(error&&error.message||'تعذر تصدير النسخة الاحتياطية.',true);return false;}
  };
  root.getGenshinArabicGlossaryTranslator=function(){
    return getStore();
  };
  root.translateGenshinContent=function(namespace,key,fallback){
    try{return getStore().translate(namespace,key,fallback);}
    catch(_){return root.GenshinLocalization
      ?root.GenshinLocalization.translate(namespace,key,fallback)
      :(fallback==null?String(key):String(fallback));}
  };
  root.document.addEventListener('DOMContentLoaded',refresh);
  if(root.document.readyState!=='loading')refresh();
})(typeof globalThis!=='undefined'?globalThis:this);
