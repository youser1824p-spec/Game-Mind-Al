'use strict';

(function(root,factory){
  const api=factory();
  if(typeof module==='object'&&module.exports)module.exports=api;
  if(root)root.GenshinLiveOcrTranslation=api;
})(typeof globalThis!=='undefined'?globalThis:this,function(){
  /**
   * Applies only exact, user-imported dialogue dictionary matches to OCR lines.
   * Unknown text is preserved verbatim; this module never invents translations.
   */
  function translateOcrResult(result,translate){
    if(!result||typeof result!=='object'||!Array.isArray(result.lines))
      throw new TypeError('نتيجة OCR غير صالحة');
    if(typeof translate!=='function')
      throw new TypeError('يجب توفير دالة قاموس الترجمة');

    const lines=result.lines.map(line=>{
      if(!line||typeof line!=='object'||typeof line.text!=='string')
        throw new TypeError('سطر OCR غير صالح');
      const sourceText=line.text.trim();
      if(!sourceText)return {...line,sourceText:'',text:'',translated:false};
      const candidate=translate('dialogue',sourceText,sourceText);
      const translated=typeof candidate==='string'&&candidate.trim()
        ?candidate.trim():sourceText;
      return {
        ...line,
        sourceText,
        text:translated,
        translated:translated!==sourceText
      };
    });
    return {
      ...result,
      lines,
      text:lines.map(line=>line.text).filter(Boolean).join('\n'),
      translationMode:'exact-dictionary-only',
      translatedLines:lines.filter(line=>line.translated).length,
      untranslatedLines:lines.filter(line=>line.sourceText&&!line.translated).length
    };
  }

  return Object.freeze({translateOcrResult});
});
