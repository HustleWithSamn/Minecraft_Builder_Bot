'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {Vec3}=require('vec3');
const {BlueprintEngine,findReferenceCandidates}=require('../src/planning/blueprint-engine');
const {buildConfig}=require('../src/utils/config');
const {loadSchematic}=require('../src/builder/schematic-library');
const {placementGoal}=require('../src/builder/autobuild-policy');

function fixture(){
  const world=new Map(),registry=require('minecraft-data')('26.1'),Block=require('prismarine-block')(registry);
  let sneak=false,dug=0,temporary=0;
  const bot={registry,version:'26.1',game:{gameMode:'creative',dimension:'overworld'},
    entity:{position:new Vec3(1.5,66.5,-1),velocity:new Vec3(0,0,0)},
    inventory:{slots:Array(46).fill(null),items(){return this.slots.filter(Boolean);}},
    creative:{startFlying(){},stopFlying(){},async setInventorySlot(i,item){bot.inventory.slots[i]=item;}},
    look:async()=>{},equip:async item=>{bot.heldItem=item;},
    setControlState:(_key,value)=>{sneak=value;},getControlState:()=>sneak,
    blockAt(p){const pos=p.floored(),saved=world.get(pos.toString());const b=Block.fromProperties(registry.blocksByName[saved?.name||'air'].id,saved?.properties||{},0);b.position=pos;return b;},
    async _placeBlockWithOptions(ref,face,options){
      if(bot.heldItem.name==='cobblestone')temporary++;
      if(ref.name==='oak_wall_sign'){
        assert.equal(sneak,true,'sign-on-sign must sneak instead of opening the text editor');
        assert.ok(options.delta.z>0.8,'hit the sign outline, not the empty front of its cell');
      }
      const target=ref.position.plus(face);
      world.set(target.toString(),{name:bot.heldItem.name==='oak_sign'?'oak_wall_sign':bot.heldItem.name,properties:bot.heldItem.name==='oak_sign'?{facing:'north',waterlogged:false}:{}});
    },
    async dig(block){
      dug++;world.delete(block.position.toString());
      // Model attachment loss: removing a backing block breaks every dependent sign.
      for(let z=block.position.z-1;z>=-1;z--){const key=block.position.offset(0,0,z-block.position.z).toString();if(world.get(key)?.name==='oak_wall_sign')world.delete(key);else break;}
    },
  };
  return {bot,world,get dug(){return dug;},get temporary(){return temporary;}};
}

test('actual iron farm sign chains build from permanent stone outward without disposable supports',async()=>{
  const source=await loadSchematic('Iron_farm_3-4kh-from-abfielder.litematic','26.1');
  const f=fixture(),origin=new Vec3(0,65,0);
  // Preserve the exact 3x3 sign chain and its three stone anchors from the file.
  const cells=source.blocks.filter(c=>c.block==='oak_wall_sign'||c.block==='stone').map(c=>({...c,dx:c.dx-23,dy:0,dz:c.dz-26}));
  for(const c of cells.filter(c=>c.block==='stone'))f.world.set(origin.offset(c.dx,c.dy,c.dz).toString(),{name:'stone'});
  const result=await BlueprintEngine.executeBlueprint(f.bot,origin,{name:'real_sign_chains',blocks:cells},{config:buildConfig(),registerStructure:false});
  assert.equal(result.complete,true,JSON.stringify(result));
  assert.equal(f.temporary,0);
  assert.equal(f.dug,0);
  for(const c of cells)assert.equal(f.bot.blockAt(origin.offset(c.dx,c.dy,c.dz)).name,c.block);
});

test('missing permanent sign backing pauses without placing and deleting cobblestone',async()=>{
  const f=fixture(),origin=new Vec3(0,65,0);
  f.world.set(new Vec3(0,64,1).toString(),{name:'stone'}); // disposable backing could have been built here
  const run=()=>BlueprintEngine.executeBlueprint(f.bot,origin,{name:'unsupported_sign',blocks:[{dx:0,dy:0,dz:0,block:'oak_wall_sign',item:'oak_sign',properties:{facing:'north'}}]},{config:buildConfig(),registerStructure:false});
  await run();await run();
  assert.equal(f.temporary,0);
  assert.equal(f.dug,0);
  assert.equal(f.bot.blockAt(origin).name,'air');
});

test('sign chain uses its interaction outline with collision-free signs and rejects intervening walls',()=>{
  const f=fixture(),target=new Vec3(0,65,0),reference=target.offset(0,0,1);
  f.world.set(reference.toString(),{name:'oak_wall_sign',properties:{facing:'north'}});
  assert.deepEqual(f.bot.blockAt(reference).shapes,[]);
  const refs=findReferenceCandidates(f.bot,target,{facing:'north'},'oak_wall_sign');
  assert.equal(refs.length,1);
  f.bot.world={getBlock:p=>f.bot.blockAt(p),raycast:()=>null};
  const eye=target.offset(0.5,1.6,-1);
  assert.ok(placementGoal(f.bot,target,{facing:'north'},'oak_wall_sign').getFaceAndRef(eye));
  f.bot.world.raycast=()=>({position:target.offset(0,0,-1)});
  assert.equal(placementGoal(f.bot,target,{facing:'north'},'oak_wall_sign').getFaceAndRef(eye),null);
});
