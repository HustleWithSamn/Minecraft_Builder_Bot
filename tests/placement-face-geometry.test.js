'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {Vec3}=require('vec3');
const registry=require('minecraft-data')('26.1');
const Block=require('prismarine-block')(registry);
const WorldSync=require('prismarine-world/src/worldsync');
const {placementGoal,visibleReference,placeWithState}=require('../src/builder/autobuild-policy');
const {findReferenceCandidates}=require('../src/planning/blueprint-engine');

function fixture(name,props){
 const world=new WorldSync({}),refPos=new Vec3(1,74,0),map=new Map();
 const make=(name,props={})=>Block.fromProperties(registry.blocksByName[name].id,props,0);
 map.set(refPos.toString(),make(name,props));
 world.getBlock=p=>{const pos=p.floored(),b=Block.fromStateId(map.get(pos.toString())?.stateId||0,0);b.position=pos;return b;};
 const bot={world,blockAt:p=>world.getBlock(p),entity:{position:new Vec3(0.5,73,1.5)},look:async()=>{},waitForTicks:async()=>{},
  getControlState:()=>false,setControlState(){},async _placeBlockWithOptions(ref,face,options){bot.packet={ref,face,options};}};
 return{bot,refPos};
}

for(const half of ['top','bottom'])test(`native raycast can click the actual thin ${half} trapdoor face`,async()=>{
 const {bot,refPos}=fixture('spruce_trapdoor',{facing:'west',half,open:false,powered:false,waterlogged:false});
 const target=new Vec3(0,74,0),props={facing:'west',half,open:'false',waterlogged:'false'};
 if(half==='bottom')bot.entity.position=new Vec3(0.5,72,1.5);
 const goal=placementGoal(bot,target,props,'spruce_trapdoor');
 const ref=visibleReference(bot,goal,'spruce_trapdoor',props);
 assert.ok(ref,'A real raycast must hit the trapdoor, rather than aim into air');
 assert.ok(ref.referenceBlock.position.equals(refPos));
 const [shape]=ref.referenceBlock.shapes;
 assert.ok(ref.delta.y>shape[1]&&ref.delta.y<shape[4]);
 await placeWithState(bot,ref.referenceBlock,ref.faceVector,{block:'spruce_trapdoor',properties:props},props,ref.delta);
 assert.equal(bot.packet.options.delta.y,ref.delta.y,'The packet must use the same hit point as navigation');
 const fallback=findReferenceCandidates(bot,target,props,'spruce_trapdoor');
 assert.equal(fallback[0].delta.y,ref.delta.y);
});

test('a lower slab cannot supply an upper-half side click, while its vertical face remains usable',()=>{
 const {bot}=fixture('spruce_slab',{type:'bottom',waterlogged:false});
 const target=new Vec3(0,74,0),props={half:'top',facing:'west'};
 assert.equal(placementGoal(bot,target,props,'spruce_trapdoor').facesPos.length,0);
 assert.equal(findReferenceCandidates(bot,target,props,'spruce_trapdoor').length,0,'An impossible click must not start navigation');
 const above=new Vec3(1,75,0);
 const goal=placementGoal(bot,above,{type:'bottom'},'stone_slab');
 assert.ok(goal.facesPos.some(([dir,,ref])=>dir.y===-1&&ref.equals(new Vec3(1,74,0))));
});

test('slab placement never clicks an identical half slab vertically and merges the reference by accident',()=>{
 for(const type of ['bottom','top']){
  const {bot,refPos}=fixture('spruce_slab',{type,waterlogged:false});
  const target=refPos.offset(0,type==='bottom'?1:-1,0);
  assert.equal(placementGoal(bot,target,{type},'spruce_slab').facesPos.length,0);
  assert.equal(findReferenceCandidates(bot,target,{type},'spruce_slab').length,0);
  assert.ok(placementGoal(bot,target,{type},'stone_slab').facesPos.length>0,'A different slab material can use this support without merging');
 }
});
