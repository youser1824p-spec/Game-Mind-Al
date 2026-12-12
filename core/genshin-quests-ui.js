(() => {
  'use strict';
  const store=window.GenshinQuests.createGenshinQuestStore({storage:window.localStorage});
  const $=id=>document.getElementById(id);
  const esc=value=>String(value).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const localization=window.GenshinLocalization||null;
  const labels={archon:'مهمة رئيسية',world:'مهمة عالمية',story:'قصة شخصية',hangout:'لقاء',commission:'تكليف يومي',unclassified:'غير مصنفة — تحتاج مراجعة'};
  function translate(space,key,fallback){
    if(typeof window.translateGenshinContent==='function')return window.translateGenshinContent(space,key,fallback);
    return localization?localization.translate(space,key,fallback):fallback;
  }
  function statusText(status){return translate('questStatus',status,status==='done'?'مكتملة':status==='skipped'?'متخطاة':'قيد الانتظار');}
  function regionText(region){return region?translate('region',region,region):'منطقة غير محددة';}
  function typeText(type){return translate('questType',type,labels[type]||type);}
  function render(){
    const filters={type:$('genshinQuestTypeFilter').value};
    const records=store.list(filters.type?filters:{});
    const stats=store.stats(filters.type?filters:{});
    $('genshinQuestSummary').textContent=stats.total+' مهمة · '+stats.done+' مكتملة · '+stats.pending+' متبقية · '+stats.percent+'%';
    $('genshinQuestList').innerHTML=records.length?records.map(item=>
      '<article class="manager-card"><b>'+esc(item.title)+'</b><p>'+esc(typeText(item.type))+' · '+esc(item.chapter||'بلا فصل محدد')+' · '+esc(regionText(item.region))+' · '+statusText(item.status)+'</p>'+
      (item.series?'<p>السلسلة: '+esc(item.series)+'</p>':'')+
      (item.prerequisiteIds.length?'<p>المتطلبات: '+esc(item.prerequisiteIds.join('، '))+'</p>':'')+
      '<p>المصدر: '+esc(item.source)+'</p>'+
      (item.sourceUrl?'<p><a href="'+esc(item.sourceUrl)+'" target="_blank" rel="noopener noreferrer">فتح المرجع</a></p>':'')+
      '<label class="manager-field">تحديد النوع بعد المراجعة</label><select class="manager-input" data-quest-classify="'+esc(item.id)+'">'+[['unclassified','غير مصنفة'],['archon','رئيسية'],['world','عالمية'],['story','قصص الشخصيات'],['hangout','لقاءات'],['commission','تكليف يومي']].map(([value,label])=>'<option value="'+value+'"'+(item.type===value?' selected':'')+'>'+label+'</option>').join('')+'</select>'+
      '<div class="manager-actions"><button class="small-btn" data-quest-status="'+esc(item.id)+'" data-next="'+(item.status==='pending'?'done':item.status==='done'?'skipped':'pending')+'">تغيير الحالة</button><button class="small-btn reject" data-quest-remove="'+esc(item.id)+'">حذف</button></div></article>'
    ).join(''):'<div class="empty">لا توجد مهام موثقة في الفهرس بعد. أضف مهمة مع مرجعها؛ لا يضيف التطبيق بيانات تخمينية.</div>';
  }
  window.addGenshinQuest=function(){
    const title=$('genshinQuestTitle').value.trim(),source=$('genshinQuestSource').value.trim();
    if(!title||!source){$('genshinQuestStatus').textContent='أدخل عنوان المهمة ومرجعها أولاً.';return;}
    const rawPrereqs=$('genshinQuestPrereqs').value.trim();
    const prerequisiteIds=rawPrereqs?rawPrereqs.split(',').map(x=>x.trim()).filter(Boolean):[];
    try{
      store.add({id:'quest-'+Date.now().toString(36)+'-'+Math.random().toString(36).slice(2,7),type:$('genshinQuestType').value,title,chapter:$('genshinQuestChapter').value.trim(),series:$('genshinQuestSeries').value.trim(),region:$('genshinQuestRegion').value.trim(),prerequisiteIds,source,sourceUrl:$('genshinQuestSourceUrl').value.trim()});
      ['genshinQuestTitle','genshinQuestChapter','genshinQuestSeries','genshinQuestRegion','genshinQuestPrereqs','genshinQuestSource','genshinQuestSourceUrl'].forEach(id=>$(id).value='');
      $('genshinQuestStatus').textContent='تمت إضافة المهمة وحفظها محلياً.';
      render();
    }catch(error){$('genshinQuestStatus').textContent='تعذرت الإضافة: '+error.message;}
  };
  $('genshinQuestList').addEventListener('click',event=>{
    const status=event.target.closest('[data-quest-status]'),remove=event.target.closest('[data-quest-remove]');
    try{
      if(status)store.update(status.dataset.questStatus,{status:status.dataset.next});
      if(remove)store.remove(remove.dataset.questRemove);
      render();
      $('genshinQuestStatus').textContent='تم تحديث فهرس المهام.';
    }catch(error){$('genshinQuestStatus').textContent='تعذر التحديث: '+error.message;}
  });
  $('genshinQuestList').addEventListener('change',event=>{
    const classify=event.target.closest('[data-quest-classify]');
    if(!classify)return;
    try{store.update(classify.dataset.questClassify,{type:classify.value});$('genshinQuestStatus').textContent='تم تصنيف المهمة بعد مراجعتها.';render();}
    catch(error){$('genshinQuestStatus').textContent='تعذر التصنيف: '+error.message;render();}
  });
  window.importGenshinQuestDataset=function(input){
    const file=input.files&&input.files[0];if(!file)return;
    const reader=new FileReader();
    reader.onload=()=>{
      try{
        const result=store.importSourceDataset(String(reader.result));
        $('genshinQuestStatus').textContent='اكتمل الاستيراد: '+result.added+' جديدة، '+result.skipped+' مكررة، '+result.invalid+' غير صالحة. صنّف السجلات غير المصنفة بعد مراجعتها.';
        render();
      }catch(error){$('genshinQuestStatus').textContent='تعذر استيراد الملف: '+error.message;}
      input.value='';
    };
    reader.onerror=()=>{$('genshinQuestStatus').textContent='تعذرت قراءة الملف.';input.value='';};
    reader.readAsText(file);
  };
  $('genshinQuestTypeFilter').addEventListener('change',render);
  try{store.load();render();}catch(error){$('genshinQuestStatus').textContent='تعذر تحميل فهرس المهام: '+error.message;}
})();
