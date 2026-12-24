'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {Vec3}=require('vec3');
const {ensureBuildAccess}=require('../src/planning/build-access');
const {clearBody}=require('../src/bot/creative');
const {BlueprintEngine}=require('../src/planning/blueprint-engine');
const {buildConfig}=require('../src/utils/config');
function fixture(){
  const world=new Map(),dug=[],registry=require('minecraft-data')('26.1'),Block=require('prismarine-block')(registry);
  for(let x=-1;x<=1;x++)for(let z=-1;z<=1;z++){
    world.set(`${x},66,${z}`,{name:'smooth_stone'});
    if(x||z)for(const y of[64,65])world.set(`${x},${y},${z}`,{name:'glass'});
  }
  world.set('0,64,0',{name:'red_bed',properties:{facing:'north',part:'foot',occupied:false}});
  const blocks=[...world.entries()].map(([key,value])=>{const[dx,dy,dz]=key.split(',').map(Number);return{dx,dy,dz,block:value.name,properties:value.properties||{}};});
  const data={origin:{x:0,y:0,z:0},blueprint:{name:'cage',blocks}};
  const bot={registry,game:{gameMode:'creative',dimension:'overworld'},entity:{position:new Vec3(0.5,64.5625,0.5),velocity:new Vec3(0,0,0)},
    inventory:{slots:Array(46).fill(null),items(){return this.slots.filter(Boolean);}},
    creative:{startFlying(){},stopFlying(){},async setInventorySlot(i,item){bot.inventory.slots[i]=item;}},
    blockAt(p){const pos=p.floored(),v=world.get(`${pos.x},${pos.y},${pos.z}`)||{name:'air'};const b=Block.fromProperties(registry.blocksByName[v.name].id,v.properties||{},0);b.position=pos;return b;},
    async dig(b){dug.push(b.name);world.delete(`${b.position.x},${b.position.y},${b.position.z}`);},
    async equip(item){bot.heldItem=item;},async placeBlock(ref,face){const p=ref.position.plus(face);world.set(`${p.x},${p.y},${p.z}`,{name:bot.heldItem.name});},
  };
  return {bot,data,dug,world,config:buildConfig()};
}
test('bed/roof enclosure recovery opens only owned masonry and the blueprint restores it from outside',async()=>{
  const f=fixture();assert.equal(clearBody(f.bot,f.bot.entity.position),false);
  const result=await ensureBuildAccess(f.bot,f.data,{config:f.config});
  assert.equal(result.ok,true,JSON.stringify(result));assert.equal(result.changed,1);
  assert.deepEqual(f.dug,['smooth_stone']);assert.equal(clearBody(f.bot,f.bot.entity.position),true);
  assert.equal(f.world.get('0,64,0').name,'red_bed');
  const restored=await BlueprintEngine.executeBlueprint(f.bot,new Vec3(0,66,0),{name:'roof_restore',blocks:[{dx:0,dy:0,dz:0,block:'smooth_stone'}]},{config:f.config,registerStructure:false});
  assert.equal(restored.complete,true,JSON.stringify(restored));assert.equal(f.world.get('0,66,0').name,'smooth_stone');
  assert.equal(clearBody(f.bot,f.bot.entity.position),true);
});
test('enclosure recovery preserves foreign protected blocks',async()=>{
  const f=fixture();const result=await ensureBuildAccess(f.bot,f.data,{config:f.config,memoryManager:{isProtectedPosition:()=>({protected:true,reason:'foreign'})}});
  assert.equal(result.ok,false);assert.equal(result.errorCode,'BUILD_ACCESS_BLOCKED');assert.deepEqual(f.dug,[]);
});

test('a narrow wooden room with a clear short step does not require breaking a two-block exit',async()=>{
 const f=fixture();f.world.clear();f.bot.entity.position=new Vec3(0.5,64,0.5);
 for(let x=-1;x<=1;x++)for(let z=-1;z<=2;z++)for(let y=63;y<=66;y++){
  if(x!==0||z===-1||z===2||y===63||y===66)f.world.set(`${x},${y},${z}`,{name:'oak_planks'});
 }
 const result=await ensureBuildAccess(f.bot,f.data,{config:f.config});
 assert.equal(result.ok,true);assert.equal(result.changed,0);assert.deepEqual(f.dug,[]);
 assert.ok(f.bot.entity.position.equals(new Vec3(0.5,64,0.5)));
});

test('forced roof escape opens a matching deepslate cell and retains its original blueprint',async()=>{
 const f=fixture();f.world.clear();f.bot.entity.position=new Vec3(0.5,64,0.5);
 f.world.set('0,66,0',{name:'deepslate_tiles'});
 const data={origin:{x:0,y:0,z:0},blueprint:{name:'house',blocks:[{dx:0,dy:66,dz:0,block:'deepslate_tiles'}]}};
 const saved=JSON.stringify(data);
 const result=await ensureBuildAccess(f.bot,data,{config:f.config,forceExit:true});
 assert.equal(result.ok,true,JSON.stringify(result));assert.deepEqual(f.dug,['deepslate_tiles']);
 assert.equal(JSON.stringify(data),saved,'The saved roof must still require restoration');
 assert.equal(clearBody(f.bot,f.bot.entity.position),true);
});

test('forced recovery moves through an already-open hatch instead of reporting success in place',async()=>{
 const f=fixture();f.world.clear();f.bot.entity.position=new Vec3(0.5,64,0.5);
 const result=await ensureBuildAccess(f.bot,{origin:{x:0,y:0,z:0},blueprint:{name:'open_hatch',blocks:[]}},{config:f.config,forceExit:true});
 assert.equal(result.ok,true);assert.equal(result.changed,0);assert.deepEqual(f.dug,[]);
 assert.ok(f.bot.entity.position.y>=66,'A forced escape must actually leave the previous level');
});
test('matching slab roofs also allow bounded escape without touching the bed',async()=>{
  const f=fixture();
  for(const [key,value]of f.world)if(value.name==='smooth_stone')f.world.set(key,{name:'smooth_stone_slab',properties:{type:'bottom',waterlogged:false}});
  for(const cell of f.data.blueprint.blocks)if(cell.block==='smooth_stone'){cell.block='smooth_stone_slab';cell.properties={type:'bottom',waterlogged:'false'};}
  const result=await ensureBuildAccess(f.bot,f.data,{config:f.config});
  assert.equal(result.ok,true,JSON.stringify(result));assert.deepEqual(f.dug,['smooth_stone_slab']);
  assert.equal(f.world.get('0,64,0').name,'red_bed');assert.equal(clearBody(f.bot,f.bot.entity.position),true);
});
test('cancelled enclosure recovery does not break or move',async()=>{
  const f=fixture(),controller=new AbortController();controller.abort();const start=f.bot.entity.position.clone();
  const result=await ensureBuildAccess(f.bot,f.data,{config:f.config,abortSignal:controller.signal});
  assert.equal(result.errorCode,'CANCELLED');assert.deepEqual(f.dug,[]);assert.equal(f.bot.entity.position.equals(start),true);
});

test('initial bed overlap is resolved upward without destroying the bed',async()=>{
  const f=fixture();f.bot.entity.position.y=64;
  const result=await ensureBuildAccess(f.bot,f.data,{config:f.config});
  assert.equal(result.ok,true,JSON.stringify(result));
  assert.ok(f.bot.entity.position.y>64.5625);assert.equal(clearBody(f.bot,f.bot.entity.position),true);
  assert.equal(f.world.get('0,64,0').name,'red_bed');assert.ok(!f.dug.includes('red_bed'));
});

test('escape is tested against the actual schematic bed/glass/slab cell at the reported position',async()=>{
  const {loadSchematic}=require('../src/builder/schematic-library');
  const blueprint=await loadSchematic('Iron_farm_3-4kh-from-abfielder.litematic','26.1');
  for(const [x,z]of[[-45.5,154.5],[-45,155]]){
    const f=fixture();f.world.clear();
    const data={origin:{x:-62,y:72,z:148},blueprint};
    for(const c of blueprint.blocks)f.world.set(`${-62+c.dx},${72+c.dy},${148+c.dz}`,{name:c.block,properties:c.properties});
    f.bot.entity.position=new Vec3(x,95,z);
    const result=await ensureBuildAccess(f.bot,data,{config:f.config});
    assert.equal(result.ok,true,JSON.stringify(result));assert.equal(clearBody(f.bot,f.bot.entity.position),true);
    assert.ok(result.changed<=8);assert.ok(!f.dug.includes('red_bed'));
  }
});

test('actual iron-farm kill-chamber reconnect position has a safe exit with saved openings',async()=>{
  const {loadSchematic}=require('../src/builder/schematic-library');
  const blueprint=await loadSchematic('Iron_farm_3-4kh-from-abfielder.litematic','26.1');
  const f=fixture();f.world.clear();const data={origin:{x:-62,y:72,z:148},blueprint};
  for(const c of blueprint.blocks)f.world.set(`${-62+c.dx},${72+c.dy},${148+c.dz}`,{name:c.block,properties:c.properties});
  f.bot.entity.position=new Vec3(-37,74,175);const saved=[];
  const result=await ensureBuildAccess(f.bot,data,{config:f.config,onBeforeBreak:async(block,cell)=>{assert.equal(block.name,cell.block);saved.push(cell);}});
  assert.equal(result.ok,true,JSON.stringify(result));assert.equal(clearBody(f.bot,f.bot.entity.position),true);
  assert.equal(saved.length,f.dug.length);assert.ok(!f.dug.some(name=>/campfire|sign|chest|hopper/.test(name)));
});

test('creative body checks allow lava fluid while preserving solid collisions and survival hazard checks',()=>{
  const f=fixture();f.world.clear();f.bot.entity.position=new Vec3(0.5,64,0.5);
  f.world.set('0,65,0',{name:'lava',properties:{level:0}});
  assert.equal(clearBody(f.bot,f.bot.entity.position),true);
  f.bot.game.gameMode='survival';assert.equal(clearBody(f.bot,f.bot.entity.position),false);
  f.bot.game.gameMode='creative';f.world.set('0,64,0',{name:'glass'});
  assert.equal(clearBody(f.bot,f.bot.entity.position),false);
});

test('unreachable cell is backed off across batches so fresh higher-layer blocks build first',async()=>{
  const f=fixture();f.world.clear();
  // Seal (0,65,0) inside a solid obsidian cube large enough that no outside air cell is within creative reach.
  for(let x=-4;x<=4;x++)for(let y=61;y<=69;y++)for(let z=-4;z<=4;z++){
    if(x===0&&y===65&&z===0)continue;
    f.world.set(`${x},${y},${z}`,{name:'obsidian'});
  }
  f.world.set('0,73,0',{name:'stone'});
  f.world.set('1,73,0',{name:'stone'});
  f.bot.entity.position=new Vec3(0.5,76,0.5);
  f.bot.abilities={mayFly:true,flying:true};
  f.bot.creative.flyTo=async(p)=>{f.bot.entity.position=p.clone();};
  const blueprint={
    name:'backoff_test',
    blocks:[
      {dx:0,dy:0,dz:0,block:'oak_planks'},
      {dx:0,dy:9,dz:0,block:'oak_planks'},
    ],
  };
  const cfg={...f.config,safety:{...f.config.safety,allowBlockBreaking:false,buildNavigationTimeoutMs:500}};
  const res1=await BlueprintEngine.executeBlueprint(f.bot,new Vec3(0,65,0),blueprint,{config:cfg,registerStructure:false,maxPlacements:1});
  assert.equal(res1.placed,1,JSON.stringify(res1));
  assert.equal(res1.timings.navigationFailures,1,'Batch 1 should attempt and back off the sealed cell first');
  assert.equal(f.world.get('0,74,0')?.name,'oak_planks');

  // Batch 2 adds a new fresh open block; sealed (0,0,0) must stay backed off behind it.
  const placedOrder=[];
  const origPlace=f.bot.placeBlock.bind(f.bot);
  f.bot.placeBlock=async(ref,face)=>{
    const p=ref.position.plus(face);
    placedOrder.push(`${p.x},${p.y},${p.z}`);
    return origPlace(ref,face);
  };
  const blueprint2={
    name:'backoff_test',
    blocks:[
      ...blueprint.blocks,
      {dx:1,dy:9,dz:0,block:'oak_planks'},
    ],
  };
  const res2=await BlueprintEngine.executeBlueprint(f.bot,new Vec3(0,65,0),blueprint2,{
    config:cfg,
    registerStructure:false,
    maxPlacements:1,
  });
  assert.equal(res2.placed,1,JSON.stringify(res2));
  assert.equal(f.world.get('1,74,0')?.name,'oak_planks');
  assert.deepEqual(placedOrder,['1,74,0']);
  assert.equal(res2.timings.navigationFailures,0,JSON.stringify(res2.timings));
  assert.equal(res2.pauseReason,'BATCH_LIMIT');
});

test('navigateCreativeBuildStep does not stall with BUILD_ACCESS_STALLED while fresh cells remain',async()=>{
  const {navigateCreativeBuildStep}=require('../src/planning/blueprint-modes');
  const f=fixture();f.world.clear();
  for(let x=-4;x<=4;x++)for(let y=61;y<=69;y++)for(let z=-4;z<=4;z++){
    if(x===0&&y===65&&z===0)continue;
    f.world.set(`${x},${y},${z}`,{name:'obsidian'});
  }
  f.bot.entity.position=new Vec3(0.5,72,0.5);
  f.bot.abilities={mayFly:true,flying:true};
  f.bot.creative.flyTo=async(p)=>{f.bot.entity.position=p.clone();};
  const deferred=[];
  const pending=[
    {step:{dx:5,dy:5,dz:5,block:'oak_planks'},deferredOnce:false},
    {step:{dx:6,dy:5,dz:5,block:'oak_planks'},deferredOnce:true},
  ];
  const reachBackoff=new Map([['6,5,5',Date.now()+60000]]);
  const failed=[];
  const timings={navigationFailures:0,navigationMs:25000,accessSample:[]};
  const res=await navigateCreativeBuildStep(f.bot,{
    targetPos:new Vec3(0,65,0),
    step:{dx:0,dy:0,dz:0,block:'oak_planks'},
    entry:{step:{dx:0,dy:0,dz:0,block:'oak_planks'},deferredOnce:false},
    cellKey:'0,0,0',
    preRef:{referenceBlock:f.bot.blockAt(new Vec3(0,64,0)),faceVector:new Vec3(0,1,0)},
    goal:null,
    start:new Vec3(0,65,0),
    blueprint:{name:'stall_guard',blocks:[]},
    pending,
    fixtureAccessTried:new Set(['0,0,0']),
    fixtureOpenings:new Map(),
    recoveredAccess:true,
    failuresSincePlacement:6,
    failed,
    timings,
    config:{...f.config,safety:{...f.config.safety,allowBlockBreaking:false,buildNavigationTimeoutMs:500}},
    memoryManager:null,
    logger:null,
    abortSignal:null,
    deadline:Date.now()+30000,
    deferOrFail:(code,reason)=>deferred.push({code,reason}),
    teamWorker:false,
    reachBackoff,
  });
  assert.equal(res.status,'continue',JSON.stringify(res));
  assert.equal(res.pauseReason,undefined);
  assert.equal(failed.length,0);
  assert.equal(deferred.length,1);

  // Once no fresh cells remain, the stall guard fires as expected.
  pending.shift();
  const resStalled=await navigateCreativeBuildStep(f.bot,{
    targetPos:new Vec3(0,65,0),
    step:{dx:0,dy:0,dz:0,block:'oak_planks'},
    entry:{step:{dx:0,dy:0,dz:0,block:'oak_planks'},deferredOnce:true},
    cellKey:'0,0,0',
    preRef:{referenceBlock:f.bot.blockAt(new Vec3(0,64,0)),faceVector:new Vec3(0,1,0)},
    goal:null,
    start:new Vec3(0,65,0),
    blueprint:{name:'stall_guard',blocks:[]},
    pending,
    fixtureAccessTried:new Set(['0,0,0']),
    fixtureOpenings:new Map(),
    recoveredAccess:true,
    failuresSincePlacement:6,
    failed,
    timings,
    config:{...f.config,safety:{...f.config.safety,allowBlockBreaking:false,buildNavigationTimeoutMs:500}},
    memoryManager:null,
    logger:null,
    abortSignal:null,
    deadline:Date.now()+30000,
    deferOrFail:(code,reason)=>deferred.push({code,reason}),
    teamWorker:false,
    reachBackoff,
  });
  assert.equal(resStalled.status,'break',JSON.stringify(resStalled));
  assert.equal(resStalled.pauseReason,'BUILD_ACCESS_STALLED');
  assert.equal(failed.length,1);
});
