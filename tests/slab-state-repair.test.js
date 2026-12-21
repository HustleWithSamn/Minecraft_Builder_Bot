'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {Vec3}=require('vec3');
const {BlueprintEngine}=require('../src/planning/blueprint-engine');
const {buildConfig}=require('../src/utils/config');
const mc=require('minecraft-data')('26.1'),Block=require('prismarine-block')(mc);

function fixture({rejectBreak=false}={}){
 const world=new Map(),dug=[],clicks=[],origin=new Vec3(0,65,0),name='deepslate_tile_slab';
 const put=(p,name,props={})=>{
  const defaults=Block.fromStateId(mc.blocksByName[name].defaultState,0).getProperties();
  world.set(p.toString(),Block.fromProperties(mc.blocksByName[name].id,{...defaults,...props},0));
 };
 put(origin,name,{type:'double'});put(origin.offset(0,-1,0),name,{type:'bottom'});put(origin.offset(1,0,0),'stone');
 const bot={registry:mc,game:{gameMode:'creative'},entity:{position:new Vec3(-1.5,65,0.5)},
  inventory:{items:()=>[{name,count:64}],slots:[]},
  blockAt(p){const pos=p.floored(),b=Block.fromStateId(world.get(pos.toString())?.stateId||0,0);b.position=pos;return b;},
  async equip(item){bot.heldItem=item;},
  async dig(b){dug.push(b.position.toString());if(!rejectBreak)world.delete(b.position.toString());},
  async _placeBlockWithOptions(ref,face,options){
   clicks.push({name:ref.name,face,delta:options.delta});
   if(ref.name===name&&ref.getProperties().type==='bottom'&&face.y>0){put(ref.position,name,{type:'double'});return;}
   const p=ref.position.plus(face);if(bot.blockAt(p).name!=='air')return;
   put(p,name,{type:face.y>0?'bottom':face.y<0?'top':options.delta.y>0.5?'top':'bottom'});
  },
 };
 const cell={dx:0,dy:0,dz:0,block:name,properties:{type:'bottom',waterlogged:'false'}};
 return{bot,origin,dug,clicks,cell};
}

test('double-to-bottom slab repair preserves the lower half slab instead of merging it again',async()=>{
 const f=fixture();
 const result=await BlueprintEngine.correctMismatchedStates(f.bot,f.origin,[{cell:f.cell,x:0,y:65,z:0,reason:'Different block state'}],{config:buildConfig()});
 assert.equal(result.correctedCount,1,JSON.stringify(result));assert.equal(result.remainingCount,0);
 assert.equal(f.bot.blockAt(f.origin).getProperties().type,'bottom');
 assert.equal(f.bot.blockAt(f.origin.offset(0,-1,0)).getProperties().type,'bottom');
 assert.deepEqual(f.dug,[f.origin.toString()]);assert.equal(f.clicks[0].name,'stone');
});

test('a rejected slab break remains incomplete rather than recording a successful repair',async()=>{
 const f=fixture({rejectBreak:true});
 const result=await BlueprintEngine.correctMismatchedStates(f.bot,f.origin,[{cell:f.cell,x:0,y:65,z:0,reason:'Different block state'}],{config:buildConfig()});
 assert.equal(result.correctedCount,0);assert.equal(result.remainingCount,1);
 assert.equal(f.bot.blockAt(f.origin).getProperties().type,'double');assert.equal(f.dug.length,1);
 assert.match(result.remaining[0].reason,/different state/);
});
