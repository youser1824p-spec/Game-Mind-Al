'use strict';
(function(root,factory){const api=factory();if(typeof module==='object'&&module.exports)module.exports=api;if(root)root.GameMindAdapters=api;})(typeof globalThis!=='undefined'?globalThis:this,function(){
function createGameAdapterRegistry(){
 const adapters=new Map();
 function snapshotAdapter(adapter){
  if(!adapter||typeof adapter.id!=='string'||!/^[a-z0-9][a-z0-9._-]{1,63}$/i.test(adapter.id)||typeof adapter.name!=='string'||!adapter.name.trim())throw new TypeError('تعريف محول اللعبة غير صالح');
  for(const method of ['observe','perceive','plan','validateAction','execute'])if(typeof adapter[method]!=='function')throw new TypeError('المحول يفتقد الدالة: '+method);
  const capabilities=adapter.capabilities===undefined?[]:adapter.capabilities;
  if(!Array.isArray(capabilities)||capabilities.some(value=>typeof value!=='string'||!value.trim()))throw new TypeError('قائمة قدرات المحول غير صالحة');
  return Object.freeze({...adapter,capabilities:Object.freeze([...capabilities])});
 }
 function register(adapter){
  const snapshot=snapshotAdapter(adapter);
  if(adapters.has(snapshot.id))throw new Error('محول اللعبة مسجل بالفعل');
  adapters.set(snapshot.id,snapshot);return snapshot.id;
 }
 function replace(adapter){
  const snapshot=snapshotAdapter(adapter);
  if(!adapters.has(snapshot.id))throw new Error('لا يمكن استبدال محول غير مسجل');
  adapters.set(snapshot.id,snapshot);return snapshot.id;
 }
 function get(id){return adapters.get(id)||null;}
 function list(){return [...adapters.values()].map(a=>({id:a.id,name:a.name,version:a.version||'1',capabilities:[...a.capabilities],requiresCalibration:a.requiresCalibration!==false}));}
 function createAgentConfig(id,overrides={}){const a=get(id);if(!a)throw new Error('محول اللعبة غير موجود');return {observe:a.observe,perceive:a.perceive,plan:a.plan,validateAction:a.validateAction,execute:a.execute,...overrides};}
 return Object.freeze({register,replace,get,list,createAgentConfig,has:id=>adapters.has(id)});
}
return {createGameAdapterRegistry};
});