'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const {createGameAdapterRegistry}=require('../core/game-adapters');

function adapter(id,name,observe){
  const noop=()=>({available:true});
  return {id,name,observe:observe||noop,perceive:noop,plan:noop,validateAction:noop,execute:noop,
    capabilities:['screen-observation']};
}

test('replaces an existing adapter session without leaving stale callbacks',()=>{
  const registry=createGameAdapterRegistry();
  const oldObserve=()=>({session:'old'});
  const newObserve=()=>({session:'new'});
  registry.register(adapter('genshin.gameplay','Genshin old',oldObserve));
  registry.replace(adapter('genshin.gameplay','Genshin new',newObserve));
  assert.equal(registry.get('genshin.gameplay').name,'Genshin new');
  assert.deepEqual(registry.createAgentConfig('genshin.gameplay').observe(),{session:'new'});
  assert.equal(registry.list().length,1);
});

test('does not allow replacing an adapter that is not registered',()=>{
  const registry=createGameAdapterRegistry();
  assert.throws(()=>registry.replace(adapter('genshin.gameplay','Genshin')),/غير مسجل/);
});

test('replacement validates the full adapter before changing the registry',()=>{
  const registry=createGameAdapterRegistry();
  registry.register(adapter('genshin.gameplay','Genshin old',()=>({session:'old'})));
  assert.throws(()=>registry.replace({id:'genshin.gameplay',name:'invalid'}),/يفتقد الدالة/);
  assert.deepEqual(registry.createAgentConfig('genshin.gameplay').observe(),{session:'old'});
});
