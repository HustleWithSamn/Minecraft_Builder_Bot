'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { Vec3 } = require('vec3');
const { setOpenState } = require('../src/builder/autobuild-policy');
const { interactionGoal } = require('../src/builder/autobuild-policy');
const { BlueprintEngine } = require('../src/planning/blueprint-engine');
const { runBlueprint } = require('../src/planning/project-runner');
const { buildConfig } = require('../src/utils/config');
const dirs = { north:[0,-1],south:[0,1],east:[1,0],west:[-1,0] };
const opposite = { north:'south',south:'north',east:'west',west:'east' };

test('non-colliding crops have an occlusion-checked native interaction target; air and intervening walls do not',()=>{
 const target=new Vec3(0,65,0),eye=target.offset(.5,1.62,2.5);let name='wheat',wall=false;
 const bot={blockAt:()=>({name,position:target,shapes:[],boundingBox:'empty'}),world:{raycast:()=>wall?{position:target.offset(0,0,1)}:null}};
 assert.ok(interactionGoal(bot,target).getFaceAndRef(eye));
 wall=true;assert.equal(interactionGoal(bot,target).getFaceAndRef(eye),null);
 wall=false;name='air';assert.equal(interactionGoal(bot,target).getFaceAndRef(eye),null);
});

function fixture(facing, { wrongOpenFacing = false, acknowledge = true } = {}) {
  const pos=new Vec3(0,65,0), [dx,dz]=dirs[facing];
  let state={facing:wrongOpenFacing?opposite[facing]:facing,open:wrongOpenFacing,in_wall:false,powered:false};
  let clicks=0,sneak=true;
  const bot={game:{gameMode:'creative',dimension:'overworld'},version:'26.1',registry:require('minecraft-data')('26.1'),
    entity:{position:pos.offset(0.5+dx*1.7,1.5,0.5+dz*1.7),velocity:new Vec3(0,0,0)},
    inventory:{items:()=>[],slots:Array(46).fill(null)},
    creative:{startFlying(){},stopFlying(){},async setInventorySlot(i,item){bot.inventory.slots[i]=item;}},
    getControlState:()=>sneak,setControlState:(_key,value)=>{sneak=value;},
    blockAt(p){const at=p.floored();return at.equals(pos)?{name:'oak_fence_gate',position:pos,boundingBox:'block',getProperties:()=>({...state})}
      :{name:at.y<=64?'stone':'air',position:at,boundingBox:at.y<=64?'block':'empty',getProperties:()=>({})};},
    async activateBlock(){
      clicks++; assert.equal(sneak,false,'sneaking suppresses ordinary interaction');
      const vx=pos.x+0.5-bot.entity.position.x,vz=pos.z+0.5-bot.entity.position.z;
      const looking=Math.abs(vx)>Math.abs(vz)?vx>0?'east':'west':vz>0?'south':'north';
      if(acknowledge) setTimeout(()=>{
        if(!state.open && state.facing===opposite[looking])state.facing=looking;
        state.open=!state.open;
      },70);
    },
    dig(){assert.fail('interaction repair must not break a gate');},
  };
  return {bot,pos,get state(){return state;},get clicks(){return clicks;},get sneak(){return sneak;},setState:s=>{state=s;}};
}

for(const facing of Object.keys(dirs)) for(const wrongOpenFacing of [false,true]) test(`gate ${facing}: ${wrongOpenFacing?'fix open opposite facing':'open from correct side'} with delayed server acknowledgement`,async()=>{
  const f=fixture(facing,{wrongOpenFacing});
  const ok=await setOpenState(f.bot,f.bot.blockAt(f.pos),{facing,open:'true'},{config:buildConfig()});
  assert.equal(ok,true);
  assert.equal(f.state.facing,facing);
  assert.equal(f.state.open,true);
  assert.equal(f.clicks,wrongOpenFacing?2:1);
  assert.equal(f.sneak,true,'restore original sneak state');
});

test('missing acknowledgement sends one click and reports unverified state',async()=>{
  const f=fixture('north',{acknowledge:false});
  f.bot.game.gameMode='survival';
  assert.equal(await setOpenState(f.bot,f.bot.blockAt(f.pos),{facing:'north',open:'true'},{deadlineAt:Date.now()+180}),false);
  assert.equal(f.clicks,1);
});
test('a reachable perpendicular gate interaction preserves facing without forcing a flight to the far side',async()=>{
 const f=fixture('north');f.bot.entity.position=f.pos.offset(1.7,0,0.5);
 const before=f.bot.entity.position.clone();
 assert.equal(await setOpenState(f.bot,f.bot.blockAt(f.pos),{facing:'north',open:'true'},{config:buildConfig()}),true);
 assert.equal(f.state.facing,'north');assert.equal(f.clicks,1);assert.equal(f.bot.entity.position.equals(before),true);
});

test('a visible gate beyond three blocks uses its reachable side face, never an oversized collision-box top',async()=>{
 const f=fixture('north'),Block=require('prismarine-block')(f.bot.registry),WorldSync=require('prismarine-world/src/worldsync');
 const read=f.bot.blockAt.bind(f.bot);
 f.bot.blockAt=p=>{const value=read(p),b=Block.fromProperties(f.bot.registry.blocksByName[value.name].id,value.getProperties(),0);b.position=p.floored();return b;};
 const world=new WorldSync({});world.getBlock=p=>f.bot.blockAt(p);f.bot.world=world;
 f.bot.entity.position=f.pos.offset(-3.1,0,0.5);
 const before=f.bot.entity.position.clone(),activate=f.bot.activateBlock;
 let clicked;
 f.bot.activateBlock=async(block,face,cursor)=>{clicked={face,cursor};await activate(block);};
 assert.equal(await setOpenState(f.bot,f.bot.blockAt(f.pos),{facing:'north',open:'true'},{config:buildConfig()}),true);
 assert.equal(f.bot.entity.position.equals(before),true);
 assert.ok(clicked.face.x!==0||clicked.face.z!==0,'Use a visible side rather than the hidden/default top');
 assert.ok([clicked.cursor.x,clicked.cursor.y,clicked.cursor.z].every(v=>v>=0&&v<=1));
 assert.equal(f.clicks,1);assert.equal(f.state.facing,'north');
});
test('a decorative gate under a low ceiling can be configured from a lower collision-free stand',async()=>{
 const f=fixture('north',{wrongOpenFacing:true}),read=f.bot.blockAt.bind(f.bot);
 f.bot.entity.position=f.pos.offset(2.2,-1,2.2);
 f.bot.blockAt=p=>{
  const at=p.floored();if(at.equals(f.pos))return read(p);
  const solid=at.y<=63||at.y>=66;
  return{name:solid?'stone':'air',position:at,boundingBox:solid?'block':'empty',getProperties:()=>({})};
 };
 assert.equal(await setOpenState(f.bot,f.bot.blockAt(f.pos),{facing:'north',open:'true'},{config:buildConfig()}),true);
 assert.ok(f.bot.entity.position.y<f.pos.y);assert.equal(f.state.facing,'north');assert.equal(f.state.open,true);
});

test('cancelled state wait sends no further interactions',async()=>{
  const f=fixture('north',{acknowledge:false}),controller=new AbortController();
  f.bot.game.gameMode='survival';
  const timer=setTimeout(()=>controller.abort(),40);
  try{assert.equal(await setOpenState(f.bot,f.bot.blockAt(f.pos),{open:'true'},{abortSignal:controller.signal}),false);}
  finally{clearTimeout(timer);}
  assert.equal(f.clicks,1);
});

test('verified partial state repairs remain a local batch and include precise remaining states',async t=>{
  const f=fixture('north');
  f.setState({facing:'south',open:true,in_wall:false,powered:false});
  const second=f.pos.offset(3,0,0),read=f.bot.blockAt;
  f.bot.blockAt=p=>p.floored().equals(second)?{name:'oak_fence_gate',position:second,boundingBox:'block',getProperties:()=>({facing:'south',open:true,in_wall:false,powered:false})}:read(p);
  const repair=BlueprintEngine.correctMismatchedStates;
  t.after(()=>{BlueprintEngine.correctMismatchedStates=repair;});
  BlueprintEngine.correctMismatchedStates=async(_bot,_origin,issues)=>{
    f.setState({facing:'north',open:true,in_wall:false,powered:false});
    // Server update arrives after an earlier unverified interaction snapshot.
    return {correctedCount:0,remainingCount:issues.length,remaining:issues};
  };
  const result=await runBlueprint(f.bot,{origin:f.pos,mode:'creative',blueprint:{name:'gates',template:'schematic',blocks:[0,3].map(dx=>({dx,dy:0,dz:0,block:'oak_fence_gate',properties:{facing:'north',open:'true',in_wall:'false',powered:'false'}}))}},{config:buildConfig()});
  assert.equal(result.ok,true,JSON.stringify(result));
  assert.equal(result.status,'in_progress');
  assert.equal(result.correctedStates,1);
  assert.equal(result.remainingBlocks,1);
  assert.equal(result.failedSample[0].actual.facing,'south');
  assert.equal(result.failedSample[0].expected.facing,'north');
});

test('an already-placed closed gate is not counted as a successful interaction repair',async t=>{
 const f=fixture('north');
 t.mock.method(BlueprintEngine,'correctMismatchedStates',async(_bot,_origin,issues)=>({correctedCount:0,remainingCount:issues.length,remaining:issues}));
 const result=await runBlueprint(f.bot,{origin:f.pos,mode:'creative',blueprint:{name:'gate_state',template:'schematic',blocks:[{dx:0,dy:0,dz:0,block:'oak_fence_gate',properties:{facing:'north',open:'true',in_wall:'false',powered:'false'}}]}},{config:buildConfig()});
 assert.equal(result.ok,false);assert.equal(result.correctedStates,0);assert.equal(result.errorCode,'PROJECT_STATE_REPAIR_INCOMPLETE');
});
test('real state correction never promotes an unacknowledged closed gate as repaired',async()=>{
 const f=fixture('north',{acknowledge:false});f.bot.game.gameMode='survival';
 const cell={dx:0,dy:0,dz:0,block:'oak_fence_gate',properties:{facing:'north',open:'true',in_wall:'false',powered:'false'}};
 const result=await BlueprintEngine.correctMismatchedStates(f.bot,f.pos,[{cell,x:f.pos.x,y:f.pos.y,z:f.pos.z,reason:'Different block state'}],
   {config:buildConfig(),deadlineAt:Date.now()+180});
 assert.equal(result.correctedCount,0);assert.equal(result.remainingCount,1);assert.equal(f.state.open,false);assert.equal(f.clicks,1);
});

test('adjacent floating gates assemble closed across batches before any opening interaction',async()=>{
  const registry=require('minecraft-data')('26.1'),Block=require('prismarine-block')(registry);
  const world=new Map(),origin=new Vec3(0,65,0);
  let opened=0;
  const bot={version:'26.1',registry,game:{gameMode:'creative',dimension:'overworld'},
    entity:{position:new Vec3(0.5,66.5,2.2),velocity:new Vec3(0,0,0)},
    inventory:{slots:Array(46).fill(null),items(){return this.slots.filter(Boolean);}},
    creative:{startFlying(){},stopFlying(){},async setInventorySlot(i,item){bot.inventory.slots[i]=item;}},
    look:async()=>{},equip:async item=>{bot.heldItem=item;},setControlState(){},
    blockAt(p){
      const pos=p.floored(),saved=world.get(pos.toString());
      const name=saved?'oak_fence_gate':pos.equals(new Vec3(0,64,0))?'stone':'air';
      const block=Block.fromProperties(registry.blocksByName[name].id,saved||{},0);block.position=pos;return block;
    },
    async _placeBlockWithOptions(ref,face){
      assert.ok(bot.blockAt(ref.position).shapes.length,'open gates cannot be used as a clickable support');
      world.set(ref.position.plus(face).toString(),{facing:'north',open:false,in_wall:false,powered:false});
    },
    async activateBlock(block){
      assert.equal(world.size,3,'all physical gate cells must exist before opening starts');
      opened++;world.get(block.position.toString()).open=true;
    },
    dig(){assert.fail('no destructive support or state repair needed');},
  };
  const blueprint={name:'adjacent_gates',blocks:[0,1,2].map(dx=>({dx,dy:0,dz:0,block:'oak_fence_gate',properties:{facing:'north',open:'true',in_wall:'false',powered:'false'}}))};
  const config=buildConfig();
  const first=await BlueprintEngine.executeBlueprint(bot,origin,blueprint,{config,maxPlacements:1,registerStructure:false});
  assert.equal(first.status,'in_progress',JSON.stringify(first));
  assert.equal(opened,0);
  assert.equal(world.size,1);
  const final=await BlueprintEngine.executeBlueprint(bot,origin,blueprint,{config,registerStructure:false});
  assert.equal(final.complete,true,JSON.stringify(final));
  assert.equal(opened,3);
  assert.equal(final.verifiedCount,3);
});
