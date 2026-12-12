'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const adapter=require('../core/genshin-official-map-adapter');

const input={
  map:{id:2,slug:'teyvat',name:'Teyvat'},
  labels:[
    {id:1,name:'传送点',children:[{id:2,name:'七天神像'},{id:3,name:'传送锚点'}]},
    {id:51,name:'见闻',children:[{id:52,name:'世界任务'}]},
    {id:4,name:'贵重收集物',children:[{id:5,name:'风神瞳'}]},
    {id:13,name:'露天宝箱',children:[{id:17,name:'普通的宝箱'}]},
    {id:186,name:'解谜宝箱',children:[{id:18,name:'指引仙灵'}]}
  ],
  areas:[{id:1,name:'Mondstadt',mapId:2}],
  points:[
    {id:10,labelId:2,x:12.5,y:-4,areaId:1},
    {id:11,labelId:5,x:13,y:7,areaId:1},
    {id:12,labelId:17,x:20,y:30,areaId:1},
    {id:13,labelId:18,x:22,y:31,areaId:1,floorId:4},
    {id:14,labelId:52,x:23,y:32,areaId:1}
  ],
  floors:[{id:4,name:'Underground',floors:[]}]
};

test('converts official points and preserves map coordinates',()=>{
  const result=adapter.convertOfficialMap(input);
  assert.equal(result.version,1);
  assert.equal(result.markers.length,5);
  assert.deepEqual(result.markers[0],{
    id:'teyvat:10',mapId:2,type:'statue',region:'Mondstadt',
    title:'نقاط الانتقال / تمثال السبعة',x:12.5,y:-4
  });
  assert.equal(result.markers[1].title,'مقتنيات نادرة / عين الريح');
  assert.equal(result.markers[1].type,'oculus');
  assert.equal(result.markers[2].type,'chest');
  assert.equal(result.markers[3].type,'puzzle');
  assert.equal(result.markers[4].title,'الاستكشاف / مهمة عالم');
  assert.equal(result.markers[4].type,'world_quest');
  assert.equal(result.markers[3].floor,'Underground');
});

test('supports JSONL source files',()=>{
  const rows=adapter.parseRecords('{"id":1}\n{"id":2}','points');
  assert.deepEqual(rows,[{id:1},{id:2}]);
});

test('rejects missing map identity and invalid coordinates',()=>{
  assert.throws(()=>adapter.convertOfficialMap({...input,map:{name:'Teyvat'}}),/معرّف الخريطة/);
  assert.throws(()=>adapter.convertOfficialMap({...input,points:[{id:1,labelId:2,x:'bad',y:1}]}),/إحداثيات/);
});

test('rejects duplicate source point ids',()=>{
  assert.throws(()=>adapter.convertOfficialMap({...input,points:[input.points[0],input.points[0]]}),/مكرر/);
});

test('supports region-sized batches and rejects oversized all-region imports',()=>{
  const multi={...input,points:[...input.points,{id:14,labelId:2,x:1,y:2,areaId:2}],areas:[...input.areas,{id:2,name:'Liyue',mapId:2}]};
  const batch=adapter.convertOfficialMap({...multi,areaId:1});
  assert.equal(batch.markers.length,5);
  assert.ok(batch.markers.every(marker=>marker.region==='Mondstadt'));
  assert.throws(()=>adapter.convertOfficialMap({...input,points:Array.from({length:50001},(_,i)=>({id:i+1,labelId:2,x:i,y:i,areaId:1}))}),/اختر منطقة واحدة/);
});

test('records that the data files are not covered by repository MIT license',()=>{
  const result=adapter.convertOfficialMap(input);
  assert.match(result.source.license,/ليست مشمولة/);
  assert.match(result.source.url,/genshin-map-data/);
});

test('translates known category IDs and preserves unknown source names',()=>{
  const labels=adapter.indexLabels([{id:1,name:'传送点',children:[{id:2,name:'七天神像',children:[{id:9001,name:'未知地点'}]}]}]);
  assert.deepEqual(adapter.translateLabelPath(labels.get(9001)),['نقاط الانتقال','تمثال السبعة','未知地点']);
});

test('translates known official region names and preserves unknown names',()=>{
  assert.equal(adapter.translateRegionName('蒙德'),'موندشتات');
  assert.equal(adapter.translateRegionName('Unmapped Region'),'Unmapped Region');
  const result=adapter.convertOfficialMap({
    ...input,
    areas:[{id:1,name:'蒙德',mapId:2}],
    points:[{id:99,labelId:2,x:1,y:2,areaId:1}]
  });
  assert.equal(result.markers[0].region,'موندشتات');
});


test('قاموس تصنيفات الخريطة الحالي يقدم تسميات عربية',()=>{
  const arabic=/[؀-ۿ]/;
  const entries=Object.entries(adapter.LABELS_AR);
  assert.ok(entries.length>=40,'القاموس العربي تقلص بصورة غير متوقعة');
  for(const [id,label] of entries){
    assert.match(label,arabic,'التصنيف '+id+' لا يحتوي تسمية عربية');
  }
});

test('uses imported Arabic map glossary entries when the shared translator is available',()=>{
  const previous=global.translateGenshinContent;
  global.translateGenshinContent=(namespace,key,fallback)=>{
    if(namespace==='mapLabel'&&key==='2')return 'تمثال مستورد';
    if(namespace==='region'&&key==='Mondstadt')return 'موندشتات محدثة';
    return fallback;
  };
  try{
    assert.deepEqual(adapter.translateLabelPath({path:['七天神像'],pathIds:[2]}),['تمثال مستورد']);
    assert.equal(adapter.translateRegionName('Mondstadt'),'موندشتات محدثة');
  }finally{
    if(previous===undefined)delete global.translateGenshinContent;
    else global.translateGenshinContent=previous;
  }
});


test('filters selected areas while building markers without allocating a second points array',()=>{
  const fs=require('node:fs');
  const source=fs.readFileSync(require.resolve('../core/genshin-official-map-adapter'),'utf8');
  const start=source.indexOf('function convertOfficialMap');
  const end=source.indexOf('return Object.freeze({SOURCE_URL',start);
  const converter=source.slice(start,end);
  assert.match(converter,/for\(const point of allPoints\)/);
  assert.match(converter,/selectedAreaId!==null&&Number\(point\?\.areaId\)!==selectedAreaId/);
  assert.match(converter,/markers\.push\(marker\)/);
  assert.doesNotMatch(converter,/allPoints\.filter\(/);
  const mixed={...input,points:[...input.points,{id:90,labelId:2,x:9,y:9,areaId:2}],
    areas:[...input.areas,{id:2,name:'Liyue',mapId:2}]};
  const result=adapter.convertOfficialMap({...mixed,areaId:1});
  assert.equal(result.markers.length,5);
  assert.ok(result.markers.every(marker=>marker.id!=='teyvat:90'));
});


test('parses JSONL incrementally without splitting the entire source into temporary line arrays',()=>{
  const fs=require('node:fs');
  const source=fs.readFileSync(require.resolve('../core/genshin-official-map-adapter'),'utf8');
  const start=source.indexOf('function parseRecords');
  const end=source.indexOf('function requiredString',start);
  const parser=source.slice(start,end);
  assert.match(parser,/let start=0/);
  assert.match(parser,/raw\.indexOf\('\\n',start\)/);
  assert.doesNotMatch(parser,/raw\.split\(/);
  const raw=Array.from({length:2500},(_,id)=>JSON.stringify({id})).join('\\r\\n');
  const rows=adapter.parseRecords(raw,'points');
  assert.equal(rows.length,2500);
  assert.equal(rows[0].id,0);
  assert.equal(rows[2499].id,2499);
});

test('rejects malformed JSONL while scanning records',()=>{
  assert.throws(()=>adapter.parseRecords('{"id":1}\\nnot-json\\n{"id":3}','points'),/ليس JSON أو JSONL صالحاً/);
});
