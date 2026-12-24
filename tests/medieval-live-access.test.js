'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{Vec3}=require('vec3');
const mc=require('minecraft-data')('26.1'),Block=require('prismarine-block')(mc),WorldSync=require('prismarine-world/src/worldsync');
const snapshot=require('./fixtures/medieval-chimney-access.json');
const {prepareFixtureAccess}=require('../src/planning/build-access');
const {buildConfig}=require('../src/utils/config');

test('captured chimney floor can be exposed through at most two exact saved cells without changing the world',async()=>{
 const key=p=>`${p.x},${p.y},${p.z}`,map=new Map(snapshot.blocks.map(b=>[key(b.position),b])),target=new Vec3(snapshot.target.x,snapshot.target.y,snapshot.target.z);
 const world=new WorldSync({});
 world.getBlock=p=>{
  p=p.floored();if(Math.abs(p.x-target.x)>2||p.y<target.y-2||p.y>target.y+3||Math.abs(p.z-target.z)>2)return null;
  const data=map.get(key(p));const b=data?Block.fromProperties(mc.blocksByName[data.name].id,data.properties,0):Block.fromStateId(mc.blocksByName.air.defaultState,0);b.position=p;return b;
 };
 const bot={registry:mc,version:'26.1',world,blockAt:p=>world.getBlock(p),game:{gameMode:'creative'},entity:{position:new Vec3(snapshot.position.x,snapshot.position.y,snapshot.position.z)},dig(){assert.fail('Preview cannot edit blocks');}};
 const data={origin:new Vec3(snapshot.origin.x,snapshot.origin.y,snapshot.origin.z),blueprint:{name:'captured',blocks:snapshot.source}},saved=JSON.stringify(data);
 const result=await prepareFixtureAccess(bot,data,target,{block:'dirt',properties:{}},{config:buildConfig({ALLOW_BLOCK_BREAKING:'true'}),structuralTarget:true,previewOnly:true});
 assert.equal(result.ok,true,JSON.stringify(result));assert.ok(result.openings.length>0&&result.openings.length<=2);
 assert.equal(JSON.stringify(data),saved);
});

test('consecutive expensive navigation failures stop with the real access blocker instead of exhausting a 150-second batch',async()=>{
 const creative=require('../src/bot/creative'),original=creative.reachBuildTarget,path=require.resolve('../src/planning/blueprint-modes'),cached=require.cache[path];
 creative.reachBuildTarget=async()=>{throw Object.assign(new Error('No collision-free route'),{code:'FLIGHT_BLOCKED'});};delete require.cache[path];
 try{
  const {navigateCreativeBuildStep}=require('../src/planning/blueprint-modes'),target=new Vec3(38,85,7),failed=[];
  const result=await navigateCreativeBuildStep({entity:{position:new Vec3(38,88,42)}},{targetPos:target,step:{block:'dirt'},entry:{},cellKey:'dirt',start:target,blueprint:{blocks:[]},pending:[],fixtureAccessTried:new Set(),fixtureOpenings:new Map(),recoveredAccess:true,failuresSincePlacement:5,failed,timings:{navigationFailures:5,navigationMs:20000,accessSample:[]},abortSignal:new AbortController().signal,deadline:Date.now()+150000,teamWorker:true,deferOrFail(){assert.fail('Stalled access must return its blocker instead of requeuing');}});
  assert.equal(result.status,'break');assert.equal(result.pauseReason,'BUILD_ACCESS_STALLED');assert.equal(failed[0].errorCode,'FLIGHT_BLOCKED');
 }finally{creative.reachBuildTarget=original;if(cached)require.cache[path]=cached;else delete require.cache[path];}
});

test('an actual enclosure escape refreshes earlier failed fixture access without requiring a new task',async()=>{
 const creative=require('../src/bot/creative'),access=require('../src/planning/build-access'),original=creative.reachBuildTarget,escape=access.ensureBuildAccess,path=require.resolve('../src/planning/blueprint-modes'),cached=require.cache[path];
 creative.reachBuildTarget=async()=>{throw Object.assign(new Error('blocked'),{code:'FLIGHT_BLOCKED'});};
 access.ensureBuildAccess=async bot=>{bot.entity.position=bot.entity.position.offset(0,3,0);return{ok:true,changed:0};};delete require.cache[path];
 try{
  const {navigateCreativeBuildStep}=require('../src/planning/blueprint-modes'),attempted=new Set(['old-cell']),pending=[];
  const result=await navigateCreativeBuildStep({entity:{position:new Vec3(38,86,42)}},{targetPos:new Vec3(38,85,7),step:{block:'dirt'},entry:{},cellKey:'target',start:new Vec3(25,85,2),blueprint:{blocks:[]},pending,fixtureAccessTried:attempted,fixtureOpenings:new Map(),recoveredAccess:false,failuresSincePlacement:1,failed:[],timings:{navigationFailures:1,navigationMs:4000,accessSample:[]},config:{safety:{allowBlockBreaking:true}},deadline:Date.now()+150000,deferOrFail(){assert.fail('A changed access context must be retried');}});
  assert.equal(result.status,'continue');assert.equal(attempted.size,0);assert.equal(pending.length,1);assert.equal(result.failuresSincePlacement,0);
 }finally{creative.reachBuildTarget=original;access.ensureBuildAccess=escape;if(cached)require.cache[path]=cached;else delete require.cache[path];}
});
