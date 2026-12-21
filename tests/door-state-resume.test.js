'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {Vec3}=require('vec3');
const mc=require('minecraft-data')('26.1'),Block=require('prismarine-block')(mc);
const {runBlueprint}=require('../src/planning/project-runner');
const {BlueprintEngine}=require('../src/planning/blueprint-engine');
const {canRepairOpenState,canRepairPlacedState}=require('../src/builder/state-policy');
const {buildConfig}=require('../src/utils/config');

function fixture({partnerDelay=0}={}){
 const origin=new Vec3(29,78,166),states={lower:true,upper:true};let clicks=0,sneaking=true;
 const expected={facing:'north',hinge:'left',open:'false',powered:'false'};
 const blocks=['lower','upper'].map((half,dy)=>({dx:0,dy,dz:0,block:'birch_door',item:dy?null:'birch_door',skipPlacement:Boolean(dy),properties:{...expected,half}}));
 const bot={registry:mc,version:'26.1',game:{gameMode:'creative',dimension:'overworld'},entity:{position:origin.offset(2.5,0,0.5)},
  inventory:{items:()=>[],slots:Array(46).fill(null)},
  creative:{setInventorySlot(){assert.fail('Door closure needs no creative item');},startFlying(){},stopFlying(){}},
  getControlState:()=>sneaking,setControlState(_key,value){sneaking=value;},
  blockAt(p){const pos=p.floored();let b;
   if(pos.x===origin.x&&pos.z===origin.z&&[origin.y,origin.y+1].includes(pos.y)){
    const half=pos.y===origin.y?'lower':'upper';b=Block.fromProperties(mc.blocksByName.birch_door.id,{...expected,half,open:states[half]},0);
   }else b=Block.fromStateId(mc.blocksByName[pos.y<origin.y?'stone':'air'].defaultState,0);
   b.position=pos;return b;
  },
  async activateBlock(block){
   assert.equal(sneaking,false);clicks++;
   const next=!states[block.getProperties().half];states.lower=next;
   if(partnerDelay)setTimeout(()=>{states.upper=next;},partnerDelay);else states.upper=next;
  },
  dig(){assert.fail('Do not break a correctly built door to close it');},
 };
 return{bot,origin,states,blocks,get clicks(){return clicks;},get sneaking(){return sneaking;}};
}

test('saved JP birch door closes in place even when block breaking is disabled',async()=>{
 const f=fixture(),config=buildConfig({ALLOW_BLOCK_BREAKING:'false'});
 const result=await runBlueprint(f.bot,{origin:f.origin,mode:'creative',blueprint:{name:'door_resume',template:'schematic',blocks:f.blocks}},{config});
 assert.equal(result.complete,true,JSON.stringify(result));assert.equal(f.clicks,1);
 assert.deepEqual(f.states,{lower:false,upper:false});assert.equal(f.sneaking,true);
});

test('both saved door halves await a delayed partner update without a second toggle',async()=>{
 const f=fixture({partnerDelay:90});
 const result=await BlueprintEngine.correctMismatchedStates(f.bot,f.origin,f.blocks.map(cell=>({cell,x:29,y:78+cell.dy,z:166,reason:'Different block state'})),{config:buildConfig()});
 assert.equal(result.remainingCount,0,JSON.stringify(result));assert.equal(f.clicks,1);
 assert.deepEqual(f.states,{lower:false,upper:false});
});

test('door interaction eligibility never authorizes hinge replacement or redstone-only doors',()=>{
 const f=fixture(),actual=f.bot.blockAt(f.origin),cell=f.blocks[0];
 assert.equal(canRepairOpenState(cell,actual),true);assert.equal(canRepairPlacedState(cell),false);
 assert.equal(canRepairOpenState({...cell,properties:{...cell.properties,hinge:'right'}},actual),false);
 assert.equal(canRepairOpenState({...cell,block:'iron_door'},{...actual,name:'iron_door'}),false);
});
