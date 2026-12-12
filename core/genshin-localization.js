'use strict';

(function(root,factory){
  const api=factory();
  if(typeof module==='object'&&module.exports)module.exports=api;
  if(root)root.GenshinLocalization=api;
})(typeof globalThis!=='undefined'?globalThis:this,function(){
  // المفاتيح ثابتة؛ تبقى الأسماء الأصلية كما هي عند غياب ترجمة موثوقة.
  const CATALOG=Object.freeze({
    region:Object.freeze({
      Mondstadt:'موندشتات',Liyue:'ليوِييه',Inazuma:'إينازوما',Sumeru:'سوميرو',
      Fontaine:'فونتين',Natlan:'ناتلان','Nod-Krai':'نود-كراي',Snezhnaya:'سنيجنيا',
      Enkanomiya:'إنكانوميا','The Chasm: Underground Mines':'الهاوية: المناجم تحت الأرض',
      'Sea of Bygone Eras':'بحر العصور الماضية','Ancient Sacred Mountain':'الجبل المقدس القديم',
      'Temple of Space':'معبد الفضاء','Frost Moon':'قمر الصقيع'
    }),
    questType:Object.freeze({
      archon:'مهمة رئيسية',world:'مهمة عالمية',story:'قصة شخصية',
      hangout:'لقاء',commission:'تكليف يومي',unclassified:'غير مصنفة — تحتاج مراجعة'
    }),
    questStatus:Object.freeze({pending:'قيد الانتظار',done:'مكتملة',skipped:'متخطاة'}),
    mapType:Object.freeze({
      waypoint:'نقطة انتقال',statue:'تمثال السبعة',chest:'صندوق',
      oculus:'عين إقليمية',puzzle:'لغز',world_quest:'موقع مهمة عالمية',
      hidden_area:'منطقة مخفية',other:'عنصر استكشاف آخر'
    }),
    mapLabel:Object.freeze({
    1:'نقاط الانتقال',2:'تمثال السبعة',3:'نقطة انتقال',154:'نطاق',
    4:'مقتنيات نادرة',5:'عين الريح',6:'عين الأرض',194:'عين البرق',403:'عين الطبيعة',
    508:'عين الماء',626:'عين اللهب',694:'عين القمر',833:'عين الجليد',
    13:'صناديق العالم',17:'صندوق عادي',44:'صندوق متقن',45:'صندوق ثمين',46:'صندوق فاخر',269:'صندوق استثنائي',
    186:'ألغاز وصناديق الألغاز',8:'ضريح أعماق موندشتات',9:'ضريح أعماق ليويه',
    212:'ضريح أعماق إينازوما',411:'ضريح أعماق سوميرو',509:'ضريح أعماق فونتين',
    577:'ضريح أعماق ناتلان',703:'ضريح أعماق المنطقة الحدودية',835:'ضريح أعماق نيفا',
    18:'روح حارسة',70:'نصب العناصر',64:'تحدٍ زمني',71:'آلية المشاعل',77:'لغز صغير',
    79:'هزيمة الأعداء',69:'صندوق مدفون',520:'منطاد',499:'آلية بوسيا',547:'أسطورة محلية',
    67:'آلية ضغط',72:'صخرة ضخمة قابلة للكسر',73:'كومة صخور',155:'جليد قديم',
    65:'آلية طاحونة الهواء',74:'نبات قابل للجمع',68:'فاكهة منتفخة',76:'بذرة صخرية',
    205:'روح البرق',258:'مسبار العاصفة الرعدية',230:'توصيل كهربائي',259:'مقبض سيف',
    83:'حاجز الرياح',66:'سلايم رياح عائم',216:'مكعب آلي',148:'روح دافئة',
    75:'صندوق مقيد',231:'لوح حجري متصل',51:'الاستكشاف',52:'مهمة عالم',
    10:'موارد المناطق',11:'خامات معدنية',50:'الأعداء',60:'مواد الحقيبة',
    113:'أماكن التحقيق',143:'الإرشادات',173:'الأخشاب',232:'الصيد',
    273:'الحيوانات',426:'المعالم'
    }),
    mapRegion:Object.freeze({
    '蒙德':'موندشتات','璃月':'ليويه','稻妻':'إينازوما','须弥':'سوميرو',
    '枫丹':'فونتين','纳塔':'ناتلان','挪德卡莱':'نود-كراي','至冬':'سنيجنيا',
    '渊下宫':'إنكانوميا','层岩巨渊·地下矿区':'مناجم الصدع السحيق',
    '旧日之海':'بحر العصور الغابرة','远古圣山':'الجبل المقدس القديم',
    '空之神殿':'معبد السماء','霜月':'قمر الصقيع'
    }),
    character:Object.freeze({}),
    weapon:Object.freeze({}),
    artifact:Object.freeze({}),
    dialogue:Object.freeze({})
  });

  function namespace(name){
    if(typeof name!=='string'||!Object.prototype.hasOwnProperty.call(CATALOG,name))
      throw new TypeError('مساحة التعريب غير معروفة');
    return CATALOG[name];
  }
  function translate(name,key,fallback){
    if(key===null||key===undefined)return fallback==null?'':String(fallback);
    const value=namespace(name)[String(key)];
    return value|| (fallback==null?String(key):String(fallback));
  }
  function coverage(name,keys){
    if(!Array.isArray(keys))throw new TypeError('قائمة مفاتيح التعريب يجب أن تكون مصفوفة');
    const dictionary=namespace(name);
    const unique=[...new Set(keys.map(key=>String(key)))];
    const missing=unique.filter(key=>!Object.prototype.hasOwnProperty.call(dictionary,key));
    const translated=unique.length-missing.length;
    return {namespace:name,total:unique.length,translated,missing:missing.length,
      percent:unique.length?Math.round(translated/unique.length*100):100,missingKeys:missing};
  }
  function namespaces(){return Object.keys(CATALOG);}
  function dictionary(name){return namespace(name);}
  return Object.freeze({translate,coverage,namespaces,dictionary});
});
