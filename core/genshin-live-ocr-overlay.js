'use strict';

(function(root){
  if(!root||!root.document)return;
  const byId=id=>root.document.getElementById(id);
  let busy=false;

  function setStatus(message){
    const el=byId('genshinLiveOcrStatus');
    if(el)el.textContent=message;
  }

  function render(result){
    const list=byId('genshinLiveOcrLines');
    const summary=byId('genshinLiveOcrSummary');
    if(!list||!summary) return;
    list.replaceChildren();
    const lines=Array.isArray(result.lines)?result.lines:[];
    for(const line of lines){
      if(!line||!line.sourceText)continue;
      const item=root.document.createElement('article');
      item.className='genshin-ocr-line';
      const translated=line.translated===true;
      const original=root.document.createElement('p');
      original.className='genshin-ocr-original';
      original.textContent='الأصل: '+line.sourceText;
      item.appendChild(original);
      const output=root.document.createElement('p');
      output.className=translated?'genshin-ocr-translated':'genshin-ocr-untranslated';
      output.textContent=(translated?'العربية: ':'لم تُعثر على ترجمة: ')+line.text;
      item.appendChild(output);
      list.appendChild(item);
    }
    summary.textContent='المترجم: '+(result.translatedLines||0)+' · غير المترجم: '+(result.untranslatedLines||0);
    let overlayButton=byId('genshinLiveOcrNativeOverlayButton');
    if(!overlayButton){
      overlayButton=root.document.createElement('button');
      overlayButton.id='genshinLiveOcrNativeOverlayButton';
      overlayButton.type='button';
      overlayButton.className='secondary-button';
      overlayButton.textContent='عرض الترجمة فوق اللعبة';
      summary.insertAdjacentElement('afterend',overlayButton);
    }
    overlayButton.onclick=function(){
      const bridge=root.GameMindOverlay;
      if(!bridge||typeof bridge.showTranslation!=='function'){
        setStatus('النافذة العائمة غير متاحة في هذا البناء.');
        return;
      }
      if(typeof bridge.hasPermission==='function'&&!bridge.hasPermission()){
        if(typeof bridge.openPermissionSettings==='function')bridge.openPermissionSettings();
        setStatus('امنح إذن الظهور فوق التطبيقات من إعدادات Android، ثم اضغط الزر مجدداً.');
        return;
      }
      const sourceLines=lines.filter(line=>line&&line.sourceText).map(line=>line.sourceText);
      const arabicLines=lines.filter(line=>line&&line.sourceText).map(line=>
        line.translated===true?line.text:'[غير مترجم] '+line.sourceText);
      const ok=bridge.showTranslation(sourceLines.join('\\n'),arabicLines.join('\\n'));
      setStatus(ok?'عُرضت الترجمة في نافذة Android العائمة.':'تعذر عرض النافذة؛ تحقق من الإذن ثم أعد المحاولة.');
    };
    if(!list.childElementCount){
      const empty=root.document.createElement('p');
      empty.className='notice';
      empty.textContent='لم يتعرف OCR على نص واضح في الإطار الحالي.';
      list.appendChild(empty);
    }
  }

  root.runGenshinLiveOcrTranslation=async function(){
    if(busy)return false;
    if(typeof root.recognizeGameMindScreen!=='function'){
      setStatus('اربط خدمات Android أولاً، ثم ابدأ التقاط الشاشة.');
      return false;
    }
    const button=byId('genshinLiveOcrRunButton');
    busy=true;
    if(button)button.disabled=true;
    setStatus('جارٍ قراءة النصوص من إطار الشاشة الحالي…');
    try{
      const result=await root.recognizeGameMindScreen();
      if(!result||!Array.isArray(result.lines))throw new Error('استجابة OCR لا تحتوي على أسطر قابلة للعرض');
      render(result);
      setStatus('اكتمل التحليل. تُعرض الترجمات المطابقة للقاموس فقط.');
      const panel=byId('genshinLiveOcrPanel');
      if(panel)panel.hidden=false;
      return result;
    }catch(error){
      setStatus('تعذر تحليل الشاشة: '+(error&&error.message?error.message:'خطأ غير معروف'));
      return false;
    }finally{
      busy=false;
      if(button)button.disabled=false;
    }
  };

  root.hideGenshinLiveOcrPanel=function(){
    const panel=byId('genshinLiveOcrPanel');
    if(panel)panel.hidden=true;
  };
})(typeof globalThis!=='undefined'?globalThis:this);
