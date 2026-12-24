'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const EventEmitter=require('events');
const {Vec3}=require('vec3');
const {pathfinder}=require('mineflayer-pathfinder');
const {installWorkerGuard}=require('../src/team/worker-guard');

function fixture({manager=false}={}){
  const bot=new EventEmitter(),actions=[],worker={lease:null};
  Object.assign(bot,{
    registry:require('minecraft-data')('26.1'),version:'26.1',entities:{},
    entity:{position:new Vec3(.5,64,.5),velocity:new Vec3(0,0,0),isInWater:true,effects:{}},
    inventory:{items:()=>[]},game:{minY:-64},heldItem:{name:'stone'},controlState:{},
    look(){actions.push('look');return Promise.resolve();},
    lookAt(){actions.push('lookAt');return Promise.resolve();},
    placeBlock(){actions.push('place');return Promise.resolve();},
    clearControlStates(){bot.controlState={};},
    setControlState(name,value){bot.controlState[name]=value;},
  });
  pathfinder(bot);
  assert.ok(bot.listeners('physicsTick').some(listener=>listener.name==='monitorMovement'),'Test must exercise the installed native pathfinder monitor');
  // The native monitor, goal lifecycle and controls are real; use a fixed
  // water route to avoid needing a server or simulating an entire world.
  bot.pathfinder.getPathTo=()=>({status:'success',path:[{x:2.5,y:64,z:.5,toBreak:[],toPlace:[]}]});
  let valid=true;
  const run=installWorkerGuard(bot,worker,()=>valid,{allowUnassigned:manager});
  const assignment=()=>({controller:new AbortController(),keys:new Set(['1,64,0']),cells:new Map([['1,64,0',{block:'stone'}]])});
  const goal={isValid:()=>true,hasChanged:()=>false,isEnd:()=>false};
  const tick=()=>new Promise((resolve,reject)=>setImmediate(()=>{try{bot.emit('physicsTick');resolve();}catch(err){reject(err);}}));
  return{bot,worker,actions,run,assignment,goal,tick,invalidate(){valid=false;}};
}

test('native pathfinder physics callbacks use the route lease without granting it to other event listeners',async()=>{
  for(const manager of [false,true]){
    const f=fixture({manager}),lease=f.worker.lease=f.assignment();
    f.run(lease,()=>f.bot.pathfinder.setGoal(f.goal));
    let unrelated=0;
    f.bot.on('physicsTick',()=>{
      unrelated++;
      assert.throws(()=>f.bot.placeBlock({position:new Vec3(1,63,0)},new Vec3(0,1,0)),/no longer active/);
    });
    await f.tick();
    assert.deepEqual(f.actions,['look']);assert.equal(f.bot.controlState.forward,true);assert.equal(unrelated,1);
  }
});

test('expired routes stop quietly and cannot inherit a replacement assignment',async()=>{
  const f=fixture(),old=f.worker.lease=f.assignment();
  f.run(old,()=>f.bot.pathfinder.setGoal(f.goal));await f.tick();
  old.controller.abort();const replacement=f.worker.lease=f.assignment();
  await f.tick();assert.equal(f.bot.pathfinder.goal,null);assert.deepEqual(f.actions,['look']);
  assert.notEqual(f.bot.controlState.forward,true);
  await f.tick();assert.deepEqual(f.actions,['look']);
  f.run(replacement,()=>f.bot.pathfinder.setGoal(f.goal));await f.tick();
  assert.deepEqual(f.actions,['look','look']);
  f.invalidate();await f.tick();assert.equal(f.bot.pathfinder.goal,null);assert.deepEqual(f.actions,['look','look']);
});

test('manager ordinary pathfinding works outside assignments and does not carry into team work',async()=>{
  const f=fixture({manager:true});
  f.bot.pathfinder.setGoal(f.goal);await f.tick();assert.deepEqual(f.actions,['look']);
  const lease=f.worker.lease=f.assignment();await f.tick();
  assert.equal(f.bot.pathfinder.goal,null);assert.deepEqual(f.actions,['look']);
  f.run(lease,()=>f.bot.pathfinder.setGoal(f.goal));await f.tick();assert.deepEqual(f.actions,['look','look']);
  f.worker.lease=null;lease.controller.abort();await f.tick();assert.equal(f.bot.pathfinder.goal,null);
  f.bot.pathfinder.setGoal(f.goal);await f.tick();assert.deepEqual(f.actions,['look','look','look']);
});

test('cancellation inside a native path event stops the timer callback instead of throwing into physics',async()=>{
  const f=fixture(),lease=f.worker.lease=f.assignment();
  f.run(lease,()=>f.bot.pathfinder.setGoal(f.goal));
  f.bot.on('path_update',()=>lease.controller.abort());
  await f.tick();assert.equal(f.bot.pathfinder.goal,null);assert.deepEqual(f.actions,[]);
  assert.notEqual(f.bot.controlState.forward,true);
});
