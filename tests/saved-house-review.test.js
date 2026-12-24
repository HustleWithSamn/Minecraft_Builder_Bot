'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{Vec3}=require('vec3');
const {reviewSavedHouse}=require('../src/builder/saved-house-review');
const {passiveBlockConfiguration}=require('../src/builder/setup-completion');
test('weather review retains exact snow evidence and never forgives foreign blocks or missing chunks',()=>{
 const project={components:[{id:'house',kind:'schematic',data:{origin:{x:0,y:0,z:0},blueprint:{blocks:[{dx:0,dy:0,dz:0,block:'grass_block',properties:{snowy:'false'}}],air:[{dx:0,dy:1,dz:0},{dx:1,dy:1,dz:0},{dx:2,dy:1,dz:0}],setupManifest:[]}}}]};
 const bot={entities:{},blockAt:p=>{if(p.x===2)return null;const name=p.x===1?'anvil':p.y===0?'grass_block':'snow';return{name,position:p,getProperties:()=>name==='grass_block'?{snowy:true}:{layers:1}};}};
 const r=reviewSavedHouse(project,bot);assert.equal(r.weather.length,2);assert.equal(r.unresolved.length,2);assert.equal(r.complete,false);assert.equal(r.readOnly,true);
 assert.deepEqual(r.unresolved.map(x=>x.actual),['anvil','unloaded']);
});
test('empty legacy cooking metadata is optional export state, never permission to erase items or nonzero work',()=>{
 const data={id:'minecraft:furnace',Items:[],CookTime:0,BurnTime:0,CookTimeTotal:0,RecipesUsed:{}};
 assert.equal(passiveBlockConfiguration(data),true);
 assert.equal(passiveBlockConfiguration({...data,CookTime:2}),false);
 assert.equal(passiveBlockConfiguration({...data,RecipesUsed:{recipe:1}}),false);
 assert.equal(passiveBlockConfiguration({...data,Items:[{id:'minecraft:diamond'}]}),false);
});
test('reviewSavedHouse shares passiveBlockConfiguration semantics with setup completion',()=>{
 const base={components:[{id:'house',kind:'schematic',data:{origin:{x:0,y:0,z:0},blueprint:{blocks:[],air:[],setupManifest:[
  {id:'hopper-empty',kind:'block_entity',status:'pending',data:{id:'minecraft:hopper',Items:[],TransferCooldown:0}},
  {id:'hopper-active',kind:'block_entity',status:'pending',data:{id:'minecraft:hopper',Items:[],TransferCooldown:4}},
  {id:'chest-named',kind:'block_entity',status:'pending',data:{id:'minecraft:chest',Items:[],CustomName:'"Stash"'}},
 ]}}}]};
 const bot={entities:{},blockAt:()=>({name:'air',getProperties:()=>({})})};
 const r=reviewSavedHouse(base,bot);
 const byId=Object.fromEntries(r.metadata.map(m=>[m.id,m.classification]));
 assert.equal(byId['hopper-empty'],'export_runtime_defaults');
 assert.equal(byId['hopper-active'],'requires_exact_adapter');
 assert.equal(byId['chest-named'],'requires_exact_adapter');
});
