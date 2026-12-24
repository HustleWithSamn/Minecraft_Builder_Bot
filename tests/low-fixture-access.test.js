'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{Vec3}=require('vec3');
const mc=require('minecraft-data')('26.1'),Block=require('prismarine-block')(mc),WorldSync=require('prismarine-world/src/worldsync');
const {BlueprintEngine}=require('../src/planning/blueprint-engine');
const {prepareFixtureAccess}=require('../src/planning/build-access');
const {buildConfig}=require('../src/utils/config');

function fixture(){
 const map=new Map(),world=new WorldSync({}),dug=[],origin=new Vec3(0,65,0);
 const put=(p,name,props={})=>{const defaults=Block.fromStateId(mc.blocksByName[name].defaultState,0).getProperties();map.set(p.toString(),Block.fromProperties(mc.blocksByName[name].id,{...defaults,...props},0).stateId);};
 world.getBlock=p=>{const pos=p.floored(),id=map.get(pos.toString())??mc.blocksByName[pos.y<=64?'stone':'air'].defaultState;const b=Block.fromStateId(id,0);b.position=pos;return b;};
 const blocks=[];
 for(let x=-4;x<=4;x++)for(let z=-4;z<=4;z++){put(new Vec3(x,66,z),'dark_oak_slab',{type:'top'});blocks.push({dx:x,dy:1,dz:z,block:'dark_oak_slab',properties:{type:'top',waterlogged:'false'}});}
 put(new Vec3(0,67,0),'stripped_spruce_log',{axis:'y'});blocks.push({dx:0,dy:2,dz:0,block:'stripped_spruce_log',properties:{axis:'y'}});
 const lantern={dx:0,dy:0,dz:0,block:'lantern',properties:{hanging:'false',waterlogged:'false'}};blocks.push(lantern);
 const slots=Array(46).fill(null);
 const bot={registry:mc,version:'26.1',world,blockAt:p=>world.getBlock(p),game:{gameMode:'creative',dimension:'overworld'},entity:{position:new Vec3(1.5,67,0.5),velocity:new Vec3(0,0,0)},
  inventory:{slots,items:()=>slots.filter(Boolean)},creative:{startFlying(){},stopFlying(){},async setInventorySlot(i,item){slots[i]=item;if(item)item.slot=i;}},
  async equip(item){bot.heldItem=item;},async dig(b){dug.push(b.position.clone());map.delete(b.position.toString());},
  async _placeBlockWithOptions(ref,face,options){const p=ref.position.plus(face),name=bot.heldItem.name;put(p,name,name==='lantern'?{hanging:face.y<0,waterlogged:false}:{type:face.y>0?'bottom':face.y<0?'top':options.delta.y>0.5?'top':'bottom',waterlogged:false});},
 };
 return{bot,dug,origin,lantern,put,blueprint:{name:'low_fixture',blocks},config:buildConfig({BUILD_PLACEMENT_DELAY_MS:'0'})};
}

test('low-clearance lantern access restores its matching floor panel in the same construction batch',async()=>{
 const f=fixture(),saved=JSON.stringify(f.blueprint);
 const result=await BlueprintEngine.executeBlueprint(f.bot,f.origin,f.blueprint,{config:f.config,registerStructure:false});
 assert.equal(result.complete,true,JSON.stringify(result));assert.equal(result.failedCount,0);
 assert.equal(f.bot.blockAt(f.origin).name,'lantern');assert.ok(f.dug.length>0&&f.dug.length<=2);
 for(const p of f.dug){assert.equal(p.y,66,'Terrain and the fixture support must remain intact');assert.equal(f.bot.blockAt(p).name,'dark_oak_slab');assert.equal(f.bot.blockAt(p).getProperties().type,'top');}
 assert.equal(JSON.stringify(f.blueprint),saved);
});

test('fixture access refuses protected panels and cancellation without digging',async()=>{
 const f=fixture(),data={origin:f.origin,blueprint:f.blueprint};
 const blocked=await prepareFixtureAccess(f.bot,data,f.origin,f.lantern,{config:f.config,memoryManager:{isProtectedPosition:()=>({protected:true,reason:'another build'})}});
 assert.equal(blocked.ok,false);assert.equal(f.dug.length,0);
 const controller=new AbortController();controller.abort();
 const cancelled=await prepareFixtureAccess(f.bot,data,f.origin,f.lantern,{config:f.config,abortSignal:controller.signal});
 assert.equal(cancelled.ok,false);assert.equal(f.dug.length,0);
});

test('single-cell cobblestone repair uses the saved source for access and restores opened panels',async()=>{
 const f=fixture(),cell={dx:0,dy:0,dz:0,block:'cobblestone',properties:{}};
 f.blueprint.blocks[f.blueprint.blocks.length-1]=cell;
 const saved=JSON.stringify(f.blueprint),place=f.bot._placeBlockWithOptions.bind(f.bot);
 f.bot._placeBlockWithOptions=async(ref,face,options)=>{
  if(f.bot.heldItem.name==='cobblestone')f.put(ref.position.plus(face),'cobblestone');
  else await place(ref,face,options);
 };
 const result=await BlueprintEngine.executeBlueprint(f.bot,f.origin,{...f.blueprint,blocks:[cell]},
  {config:f.config,registerStructure:false,accessBlueprint:f.blueprint});
 assert.equal(result.complete,true,JSON.stringify(result));
 assert.equal(f.bot.blockAt(f.origin).name,'cobblestone');
 assert.ok(f.dug.length>0&&f.dug.length<=2);
 for(const p of f.dug){assert.equal(p.y,66);assert.equal(f.bot.blockAt(p).name,'dark_oak_slab');assert.equal(f.bot.blockAt(p).getProperties().type,'top');}
 assert.equal(JSON.stringify(f.blueprint),saved);
});

test('saved structural target can request at most two matching access panels while default calls cannot',async()=>{
 const f=fixture();const cell={...f.lantern,block:'oak_planks',properties:{}};
 f.blueprint.blocks[f.blueprint.blocks.length-1]=cell;
 const data={origin:f.origin,blueprint:f.blueprint},saved=JSON.stringify(data);
 const ordinary=await prepareFixtureAccess(f.bot,data,f.origin,cell,{config:f.config});
 assert.equal(ordinary.ok,false);assert.equal(f.dug.length,0);
 const allowed=await prepareFixtureAccess(f.bot,data,f.origin,cell,{config:f.config,structuralTarget:true,deadlineAt:Date.now()+10000});
 assert.equal(allowed.ok,true);assert.ok(allowed.changed>0&&allowed.changed<=2);
 assert.ok(f.dug.every(p=>p.y===66));assert.equal(JSON.stringify(data),saved);
 assert.equal(allowed.restore.length,allowed.changed);
});

test('clearing access exposes the actual block without deleting that block as a temporary panel',async()=>{
 const f=fixture(),read=f.bot.world.getBlock.bind(f.bot.world);
 f.bot.world.getBlock=p=>{if(p.floored().equals(f.origin)){const b=Block.fromStateId(mc.blocksByName.oak_planks.defaultState,0);b.position=p.floored();return b;}return read(p);};
 const cell={block:'oak_planks',properties:{}};
 const result=await prepareFixtureAccess(f.bot,{origin:f.origin,blueprint:f.blueprint},f.origin,cell,{config:f.config,structuralTarget:true,interactionTarget:true,deadlineAt:Date.now()+10000});
 assert.equal(result.ok,true);assert.ok(result.changed<=2);
 assert.ok(f.dug.every(p=>!p.equals(f.origin)));assert.equal(f.bot.blockAt(f.origin).name,'oak_planks');
});
