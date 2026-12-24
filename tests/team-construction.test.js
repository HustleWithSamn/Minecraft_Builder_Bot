'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const EventEmitter = require('events');
const { Vec3 } = require('vec3');
const { MemoryManager } = require('../src/memory/memory-manager');
const { TeamCoordinator, validateNames } = require('../src/team/coordinator');
const { allocateWave, overlaps, parallelCell, position, assignNearest } = require('../src/team/work-allocation');
const { installWorkerGuard, sharedMemoryView } = require('../src/team/worker-guard');
const { scopeFor, bindConnection, liveContext } = require('../src/bot/runtime-context');
const { buildConfig } = require('../src/utils/config');
const { controlTeam } = require('../src/team/commands');
const { TaskManager } = require('../src/planning/task-manager');

const block = (name, p) => ({ name, position: p, boundingBox: name === 'air' ? 'empty' : 'block', getProperties: () => ({}) });
const registry = { blocksByName: { stone: { boundingBox: 'block' }, oak_planks: { boundingBox: 'block' }, sand: { boundingBox: 'block' }, chest: { boundingBox: 'block' }, oak_stairs: { boundingBox: 'block' }, redstone_block: { boundingBox: 'block' } } };
const key = p => `${p.x},${p.y},${p.z}`;
const origin = new Vec3(0, 64, 0);
const blueprint = { name: 'team_test', dimensions: { width: 34, height: 1, length: 1 }, blocks: [0, 1, 32, 33].map(dx => ({ dx, dy: 0, dz: 0, block: 'stone' })) };

function fixture(options = {}) {
  const config = buildConfig({ MC_HOST: 'team.test', MC_PORT: '25565', MC_USERNAME: 'Xyaa', MC_VERSION: '1.21.11', TEAM_BUILDERS: options.builders ?? 'Xyaa_B1,Xyaa_B2', TEAM_CHECKER: options.checker ?? 'Xyaa_Check', TEAM_HELPER: 'Xyaa_Help', TEAM_STANDBY: 'Xyaa_Spare' });
  const memory = new MemoryManager(':memory:'); memory.setWorldScope(scopeFor(config));
  const world = new Map(), connections = [], actions = [];
  function botFor(username) {
    const bot = new EventEmitter();
    Object.assign(bot, { username, game: { gameMode: 'creative', dimension: 'overworld' }, version: '1.21.11', registry,
      entity: { position: new Vec3(0, 66, 0) }, heldItem: { name: 'stone' },
      blockAt: p => block(world.get(key(p)) || (p.y < 64 ? 'stone' : 'air'), p),
      placeBlock: async (ref, face) => { const p = ref.position.plus(face); actions.push({ username, position: p }); world.set(key(p), 'stone'); },
      clearControlStates() {}, stopDigging() {},
      pathfinder: { stop() {}, setGoal() {}, movements: { canOpenDoors: true } },
    });
    if (options.native) {
      const slots = Array(46).fill(null);
      bot.registry = require('minecraft-data')('1.21.11'); bot.entities = {}; bot.health = 20; bot.food = 20;
      bot.entity.position = new Vec3(username.endsWith('_B2') ? 32.5 : 0.5, 64, -2.5);
      bot.entity.velocity = new Vec3(0, 0, 0); bot.physics = { gravity: 0.08 };
      bot.inventory = { slots, items: () => slots.slice(9, 45).filter(Boolean) };
      bot.blockAt = p => block(world.get(key(p.floored())) || (p.y < 64 ? 'stone' : 'air'), p.floored());
      bot.creative = { async setInventorySlot(slot, item) { slots[slot] = item; if (item) item.slot = slot; },
        startFlying() { bot.physics.gravity = 0; }, stopFlying() { bot.physics.gravity = 0.08; } };
      bot.equip = async item => { bot.heldItem = item; }; bot.lookAt = async () => {}; bot.look = async () => {};
      bot.setControlState = () => {}; bot.pathfinder.setMovements = movement => { bot.pathfinder.movements = movement; };
    }
    bindConnection(bot, { ...config, minecraft: { ...config.minecraft, username } });
    return bot;
  }
  const manager = botFor('Xyaa'), managerConnection = new EventEmitter();
  managerConnection.getBot = () => manager;
  managerConnection.isConnected = () => true;
  managerConnection.getStatus = () => ({ status: 'connected', username: 'Xyaa', host: config.minecraft.host, port: config.minecraft.port });
  const taskManager = new EventEmitter();
  taskManager.cancelAllTasks = reason => taskManager.emit('all_tasks_cancelled', { reason });
  const execute = options.execute || (async (bot, at, plan) => {
    for (const cell of plan.blocks) await bot.placeBlock(block('stone', new Vec3(at.x + cell.dx, at.y + cell.dy - 1, at.z + cell.dz)), new Vec3(0, 1, 0));
    return { ok: true, placed: plan.blocks.length };
  });
  const team = new TeamCoordinator({ config, memoryManager: memory, taskManager, connectionManager: managerConnection,
    logger: { info() {}, debug() {}, warn() {} }, wait: options.wait || (async (_ms, signal) => { if (signal.aborted) throw new Error('cancelled'); }), visit: options.visit || (async (bot,target) => { bot.entity.position=target.clone(); }), executeBlueprint: execute,
    createConnection({ config: workerConfig, memoryManager: shared }) {
      const connection = new EventEmitter(); connection.status = 'disconnected'; connection.bot = null;
      connection.connect = async () => {
        shared.setWorldScope(scopeFor(workerConfig)); // The real connection does this too.
        connection.bot = botFor(workerConfig.minecraft.username); connection.status = 'connected';
        if (options.connect) await options.connect(connection);
        return connection.bot;
      };
      connection.disconnect = () => { connection.status = 'stopped'; connection.emit('disconnected'); };
      connection.getStatus = () => ({ status: connection.status });
      connection.getBot = () => connection.bot;
      connection.isConnected = () => connection.status === 'connected';
      connections.push(connection); return connection;
    },
  });
  taskManager.teamCoordinator = team; memory.teamCoordinator = team;
  return { team, config, memory, manager, managerConnection, taskManager, world, connections, actions,
    async close() { await team.close(); memory.close(); } };
}

test('team startup spaces every login including the first worker after the manager', async () => {
  const events = [];
  const s = fixture({ wait: async ms => events.push(['wait', ms]), connect: async () => events.push(['connect']) });
  try {
    await s.team.start();
    assert.deepEqual(events, [['wait',6000],['connect'],['wait',6000],['connect'],['wait',6000],['connect']]);
  } finally { await s.close(); }
});

test('worker connection loss stops worker assignments without closing the manager socket', async () => {
  const s = fixture();
  s.managerConnection.disconnect = () => assert.fail('Worker loss must not disconnect the manager');
  try {
    await s.team.start();
    s.connections[0].emit('disconnected', { reason: 'socketClosed' });
    assert.equal(s.team.mode, 'off');
    assert.equal(s.managerConnection.isConnected(), true);
  } finally { await s.close(); }
});

test('three builders and Xyaa place concurrently, with manager-observed verification and no dedicated checker', async () => {
  const defaults = buildConfig({ MC_USERNAME: 'Xyaa' });
  assert.deepEqual(defaults.team.builders, ['Xyaa_B1', 'Xyaa_B2', 'Xyaa_B3']);
  assert.equal(defaults.team.checker, '');
  let running = 0, peak = 0;
  const s = fixture({ builders: defaults.team.builders.join(','), checker: '', execute: async (bot, at, plan) => {
    running++; peak = Math.max(peak, running);
    await new Promise(resolve => setImmediate(resolve));
    for (const cell of plan.blocks) await bot.placeBlock(block('stone', position(at, cell).offset(0,-1,0)), new Vec3(0,1,0));
    running--; return { placed: plan.blocks.length };
  } });
  const plan = { name: 'four_sections', dimensions: { width: 49, height: 1, length: 1 },
    blocks: [0,16,32,48].map(dx => ({ dx, dy: 0, dz: 0, block: 'stone' })) };
  const original = JSON.stringify(plan);
  try {
    await s.team.start();
    assert.equal(s.connections.length, 3);
    assert.ok([...s.team.workers.values()].every(w => w.role === 'builder'));
    const result = await s.team.dispatch(s.manager, origin, plan, {});
    assert.equal(peak, 4);
    assert.equal(result.verifiedCount, 4);
    assert.equal(result.complete, false, 'final project verification remains authoritative');
    assert.deepEqual(new Set(s.actions.map(a => a.username)), new Set(['Xyaa','Xyaa_B1','Xyaa_B2','Xyaa_B3']));
    assert.equal(JSON.stringify(plan), original);
    assert.throws(() => validateNames({ ...s.config, team: { ...s.config.team, builders: ['A','B','C','D'] } }), /three builders/);
  } finally { await s.close(); }
});

test('workers keep the full building for access planning while placement stays inside their assigned cells', async () => {
  const complete = { ...blueprint, blocks: [...blueprint.blocks,
    { dx: 16, dy: 0, dz: 0, block: 'oak_door', properties: { half: 'lower', open: 'false' } }] };
  for (const filtered of [false, true]) {
    const calls = [];
    const f = fixture({ execute: async (bot, at, section, options) => {
      calls.push(section);
      assert.equal(options.accessBlueprint, complete, 'own doors outside this section remain visible to the planner');
      assert.ok(section.blocks.every(c => c.block === 'stone'), 'door/fixture placement remains the manager job');
      assert.ok(section.blocks.length < complete.blocks.length);
      for (const c of section.blocks) await bot.placeBlock(block('stone', at.offset(c.dx, c.dy - 1, c.dz)), new Vec3(0, 1, 0));
      return { ok: true, placed: section.blocks.length };
    } });
    try {
      await f.team.start();
      await f.team.dispatch(f.manager, origin, filtered ? blueprint : complete, filtered ? { accessBlueprint: complete } : {});
      assert.ok(calls.length > 0);
      assert.ok([...f.world.keys()].every(k => k !== key(origin.offset(16, 0, 0))));
    } finally { await f.close(); }
  }
});

test('survival workers stay online and idle until an operator changes their mode and restarts the team', async () => {
  const f = fixture({ connect: async connection => { connection.bot.game.gameMode = 'survival'; } });
  try {
    const status = await f.team.start();
    assert.equal(status.mode, 'waiting_for_creative');
    assert.equal(f.connections.length, 3);
    assert.ok(f.connections.every(c => c.isConnected()));
    assert.match(status.reason, /Xyaa_B1, Xyaa_B2, Xyaa_Check/);
    assert.equal(await f.team.dispatch(f.manager, origin, blueprint, {}), null);
    assert.throws(() => f.connections[0].bot.placeBlock(block('stone', origin), new Vec3(0,1,0)), /assignment/);
    f.connections[0].bot.game.gameMode = 'creative';
    assert.equal((await f.team.start()).mode, 'waiting_for_creative');
    assert.equal(f.connections.length, 3, 'Reuse existing connections instead of kicking duplicate usernames');
    for (const c of f.connections) { c.bot.game.gameMode = 'creative'; c.bot.emit('game'); }
    assert.equal(f.team.mode, 'waiting_for_creative', 'Mode changes do not automatically authorize work');
    assert.equal((await f.team.start()).mode, 'running');
    assert.equal(f.connections.length, 3);
    await f.team.dispatch(f.manager, origin, blueprint, {});
    assert.ok(f.actions.length > 0);
  } finally { await f.close(); }
});

test('manager reconnect requires explicit team restart rather than silently downgrading to solo construction',async()=>{
 const f=fixture();
 try{
  await f.team.start();f.managerConnection.isConnected=()=>false;f.managerConnection.emit('status_change');f.managerConnection.emit('disconnected');
  assert.equal(f.team.needsRestart,true);assert.equal(f.team.mode,'off');
  f.managerConnection.isConnected=()=>true;await f.team.start();assert.equal(f.team.needsRestart,false);assert.equal(f.team.mode,'running');
 }finally{await f.close();}
});

test('waiting workers retain dimension checks and stop disconnects them without gameplay', async () => {
  const f = fixture({ connect: async connection => { connection.bot.game.dimension = 'the_nether'; } });
  try {
    assert.equal((await f.team.start()).mode, 'waiting_for_creative');
    assert.equal(await f.team.dispatch(f.manager, origin, blueprint, {}), null);
    await controlTeam(f.taskManager, 'stop');
    assert.equal(f.team.mode, 'off');
    assert.ok(f.connections.every(c => !c.isConnected()));
    assert.equal(f.actions.length, 0);
  } finally { await f.close(); }
});

test('a helper joining in survival waits online and a waiting disconnect shuts down the team', async () => {
  const f = fixture({ connect: async connection => {
    if (connection.bot.username === 'Xyaa_Help') connection.bot.game.gameMode = 'survival';
  } });
  try {
    await f.team.start();
    assert.equal((await controlTeam(f.taskManager, 'helper')).mode, 'waiting_for_creative');
    assert.ok(f.connections.every(c => c.isConnected()));
    assert.equal(await f.team.dispatch(f.manager, origin, blueprint, {}), null);
    f.connections.at(-1).disconnect();
    assert.equal(f.team.mode, 'off');
    assert.ok(f.connections.every(c => !c.isConnected()));
  } finally { await f.close(); }
});

test('allocateWave with requireSupport skips floating lower layer and dispatches supported higher layer', () => {
  const world = new Map();
  // Floating dy=0 cell has NO neighbor; dy=1 cell sits on an existing stone block.
  world.set(key(new Vec3(10, 64, 0)), 'stone');
  const bot = { registry, blockAt: p => block(world.get(key(p)) || 'air', p) };
  const plan = { blocks: [
    { dx: 0, dy: 0, dz: 0, block: 'stone' },   // unsupported
    { dx: 10, dy: 1, dz: 0, block: 'stone' },  // supported by (10,64,0)
  ] };
  const wave = allocateWave(plan, origin, bot, { workers: 2, requireSupport: true });
  assert.equal(wave.length, 1);
  assert.equal(wave[0].cells[0].dx, 10);
  assert.equal(wave[0].cells[0].dy, 1);
});

test('allocateWave with requireSupport fills all workers across layers when lowest supported layer has only 1 tile', () => {
  const world = new Map();
  world.set(key(new Vec3(0, 63, 0)), 'stone');
  world.set(key(new Vec3(16, 64, 0)), 'stone');
  world.set(key(new Vec3(32, 64, 0)), 'stone');
  const bot = { registry, blockAt: p => block(world.get(key(p)) || 'air', p) };
  const plan = { blocks: [
    { dx: 0, dy: 0, dz: 0, block: 'stone' },
    { dx: 16, dy: 1, dz: 0, block: 'stone' },
    { dx: 32, dy: 1, dz: 0, block: 'stone' },
  ] };
  const wave = allocateWave(plan, origin, bot, { workers: 3, requireSupport: true });
  assert.equal(wave.length, 3);
  assert.deepEqual(wave.map(j => j.cells[0].dx), [0, 16, 32]);
});

test('supported sections grow up a connected wall instead of allocating one tiny job per layer',()=>{
 const plan={blocks:[]};for(let y=0;y<6;y++)for(let x=0;x<6;x++)plan.blocks.push({dx:x,dy:y,dz:0,block:'stone'});
 const bot={registry,blockAt:p=>block(p.y===63?'stone':'air',p)};
 const jobs=allocateWave(plan,origin,bot,{workers:1,requireSupport:true,batchSize:64});
 assert.equal(jobs.length,1);assert.equal(jobs[0].cells.length,36);
 assert.equal(jobs[0].cells[0].dy,0);
 assert.equal(parallelCell({block:'oak_stairs',properties:{waterlogged:'true'}},registry),false);
});

test('a timed partial batch leaves unattempted cells queued instead of falsely marking them blocked',async()=>{
 const f=fixture({execute:async(bot,at,plan)=>{
  const cell=plan.blocks[0];await bot.placeBlock(block('stone',position(at,cell).offset(0,-1,0)),new Vec3(0,1,0));
  return{placed:1,status:'in_progress',pauseReason:'BATCH_LIMIT',failedCount:0};
 }});
 try{
  await f.team.start();
  const result=await f.team.dispatch(f.manager,origin,blueprint,{maxPlacements:4});
  assert.equal(result.placed,2);assert.equal(result.remainingBlocks,2);assert.equal(f.team.deferred.size,0);
  const next=await f.team.dispatch(f.manager,origin,blueprint,{maxPlacements:2});
  assert.equal(next.placed,2);assert.equal(next.remainingBlocks,0);assert.equal(f.team.deferred.size,0);
 }finally{await f.close();}
});

test('unchanged failed cells stay deferred through unrelated progress and reopen when their own support changes',async()=>{
 const f=fixture({execute:async()=>({placed:0})});
 try{
  await f.team.start();const p=origin;f.team.identity=`overworld:${blueprint.name}:${origin.x},${origin.y},${origin.z}`;
  f.world.set('0,63,0','air');f.team._deferCell(f.manager,p);f.world.set('33,64,0','stone');
  await f.team.dispatch(f.manager,origin,blueprint,{maxPlacements:1});assert.equal(f.team.deferred.has(key(p)),true);
  f.world.set('0,63,0','stone');
  assert.notEqual(f.team.blockedSnapshots.get(key(p)).fingerprint,f.team._cellSnapshot(f.manager,p));
  await f.team.dispatch(f.manager,origin,blueprint,{maxPlacements:0});assert.equal(f.team.deferred.has(key(p)),false);
 }finally{await f.close();}
});

test('one checker serializes unloaded section inspections without overwriting its active lease',async()=>{
 let active=0,peak=0,inspections=0;
 const f=fixture({execute:async()=>({placed:0}),visit:async(bot,target)=>{
  if(bot.username==='Xyaa_Check'){
   active++;peak=Math.max(peak,active);try{await new Promise(resolve=>setImmediate(resolve));await bot.look?.();inspections++;}finally{active--;}
  }
  bot.entity.position=target.clone();
 }});
 try{
  await f.team.start();f.manager.blockAt=()=>null;
  const checker=f.team.workers.get('Xyaa_Check');checker.connection.getBot().look=async()=>{};
  const jobs=blueprint.blocks.filter(c=>c.dx===0||c.dx===32).map(c=>({cells:[c],bounds:{minX:c.dx,maxX:c.dx,minY:64,maxY:64,minZ:0,maxZ:0}}));
  const workers=[f.team.workers.get('Xyaa_B1'),f.team.workers.get('Xyaa_B2')];
  f.team._stageClearance=async()=>{};
  await f.team._runWave(f.manager,origin,blueprint,{},workers,jobs,new AbortController());
  assert.equal(peak,1);assert.equal(inspections,2);assert.equal(f.team.leases.size,0);
 }finally{await f.close();}
});

test('team allocator reserves separated lower-layer regions and respects total placement budget', () => {
  const bot = { registry, blockAt: p => block('air', p) };
  const wave = allocateWave({ ...blueprint, blocks: [...blueprint.blocks, { dx: 32, dy: 1, dz: 0, block: 'stone' }] }, origin, bot, { maxPlacements: 3 });
  assert.equal(wave.length, 2); assert.equal(wave.flatMap(j => j.cells).length, 3);
  assert.equal(overlaps(wave[0].bounds, wave[1].bounds), false);
  assert.ok(wave.every(j => j.cells.every(c => c.dy === 0)));
  for (const name of ['sand', 'chest', 'redstone_block']) assert.equal(parallelCell({ block: name }, registry), false);
  assert.equal(parallelCell({block:'oak_stairs',properties:{facing:'north',half:'bottom',waterlogged:'false'}},registry),true);
  assert.equal(parallelCell({ block: 'stone', properties: { facing: 'north' } }, registry), false);
});

test('small single-tile houses split into separated simultaneous jobs and eventually retain every source cell', () => {
  const small={name:'small',blocks:[]},done=new Set();
  for(let x=0;x<7;x++)for(let z=0;z<7;z++)small.blocks.push({dx:x,dy:0,dz:z,block:'oak_planks'});
  const saved=JSON.stringify(small),bot={registry,blockAt:p=>block(done.has(key(p))?'oak_planks':'air',p)};
  const first=allocateWave(small,origin,bot,{maxPlacements:10});
  assert.equal(first.length,2);assert.ok(first.every(j=>j.cells.length<=5));
  assert.equal(overlaps(first[0].bounds,first[1].bounds),false);
  for(let n=0;n<49&&done.size<49;n++){
    const wave=allocateWave(small,origin,bot,{maxPlacements:10});
    assert.ok(wave.length>0);
    for(const job of wave)for(const cell of job.cells){const k=key(position(origin,cell));assert.equal(done.has(k),false);done.add(k);}
  }
  assert.equal(done.size,49);assert.equal(JSON.stringify(small),saved);
});

test('three-way allocation preserves separation, the shared budget and every cell across later waves',()=>{
  const plan={blocks:[]},done=new Set();
  for(let x=0;x<7;x++)for(let z=0;z<7;z++)plan.blocks.push({dx:x,dy:0,dz:z,block:'stone'});
  const bot={registry,blockAt:p=>block(done.has(key(p))?'stone':'air',p)},saved=JSON.stringify(plan);
  assert.equal(allocateWave(plan,origin,bot,{workers:3,maxPlacements:9}).length,3);
  for(let pass=0;pass<49&&done.size<49;pass++){
    const wave=allocateWave(plan,origin,bot,{workers:3,maxPlacements:9});
    assert.ok(wave.length>0);assert.ok(wave.flatMap(j=>j.cells).length<=9);
    for(let i=0;i<wave.length;i++)for(let j=i+1;j<wave.length;j++)assert.equal(overlaps(wave[i].bounds,wave[j].bounds),false);
    for(const job of wave)for(const cell of job.cells){const k=key(position(origin,cell));assert.equal(done.has(k),false);done.add(k);}
  }
  assert.equal(done.size,49);assert.equal(JSON.stringify(plan),saved);
});

test('section matching uses nearby participants instead of sending them across each other',()=>{
  const jobs=[0,16,32].map(x=>({cells:[],bounds:{minX:x,maxX:x,minY:64,maxY:64,minZ:0,maxZ:0}}));
  const participants=[0,32,16].map(x=>({connection:{getBot:()=>({entity:{position:new Vec3(x+.5,66,.5)}})}}));
  const saved=JSON.stringify(jobs),assigned=assignNearest(jobs,participants);
  assert.deepEqual(assigned.map(j=>j.bounds.minX),[0,32,16]);assert.equal(JSON.stringify(jobs),saved);
});

test('a faster builder claims more work while Xyaa and Builder 2 are still placing their first sections',{timeout:8000},async()=>{
  let release,refilled,fastCalls=0,released=false;
  const gate=new Promise(resolve=>release=resolve),refill=new Promise(resolve=>refilled=resolve);
  const f=fixture({execute:async(bot,at,plan)=>{
    if(bot.username!=='Xyaa_B1')await gate;
    else if(++fastCalls===2){assert.equal(released,false);refilled();}
    for(const c of plan.blocks)await bot.placeBlock(block('stone',position(at,c).offset(0,-1,0)),new Vec3(0,1,0));
    return{placed:plan.blocks.length};
  }});
  f.config.team.batchSize=1;
  const plan={name:'rolling',blocks:[0,1,16,17,32,33,48,49].map(dx=>({dx,dy:0,dz:0,block:'stone'}))};
  try{
    await f.team.start();const pending=f.team.dispatch(f.manager,origin,plan,{maxPlacements:6});
    await refill;assert.ok(f.team.getStatus().managerAssignment);released=true;release();
    const result=await pending;
    assert.ok(fastCalls>=2);assert.ok(result.team.sections>3);assert.equal(result.placed,6);
    assert.deepEqual(result.team.participants.sort(),['Xyaa','Xyaa_B1','Xyaa_B2']);
  }finally{release();await f.close();}
});

test('a block update wakes an idle builder before the other builders finish, and listeners are removed',async()=>{
 let release,started,awakened,initial=0;
 const gate=new Promise(r=>release=r),ready=new Promise(r=>started=r),wake=new Promise(r=>awakened=r);
 const f=fixture({execute:async(bot,at,plan)=>{
   if(plan.blocks.some(c=>c.dx===16)){assert.equal(initial,2,'initial builders must still be working');awakened();}
   else{initial++;if(initial===2)started();await gate;initial--;}
   for(const c of plan.blocks)await bot.placeBlock(block('stone',position(at,c).offset(0,-1,0)),new Vec3(0,1,0));
   return{ok:true,placed:plan.blocks.length};
 }});
 const plan={name:'event_ready',blocks:[{dx:0,dy:0,dz:0,block:'stone'},{dx:32,dy:0,dz:0,block:'stone'},{dx:16,dy:1,dz:0,block:'stone'}]};
 const read=f.manager.blockAt;let reads=0;f.manager.blockAt=p=>{reads++;return read(p);};
 let timer;try{
  await f.team.start();const listeners=f.manager.listenerCount('blockUpdate'),pending=f.team.dispatch(f.manager,origin,plan,{maxPlacements:3});
  await ready;const beforeReads=reads,far=new Vec3(1000,70,1000);
  f.manager.emit('blockUpdate',block('air',far),block('stone',far));await new Promise(r=>setImmediate(r));assert.equal(reads,beforeReads,'unrelated world updates must not rescan the plan');
  const support=origin.offset(16,0,0);f.world.set(key(support),'stone');f.manager.emit('blockUpdate',block('air',support),block('stone',support));
  await Promise.race([wake,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('idle builder was not awakened')),2000);})]);
  release();const result=await pending;assert.equal(result.placed,3);assert.equal(f.manager.listenerCount('blockUpdate'),listeners);assert.equal(f.team.leases.size,0);
 }finally{clearTimeout(timer);release();await f.close();}
});

test('a failure while persisting a worker lease cannot leave active assignments or scheduler listeners behind',async()=>{
 const f=fixture();let once=true;const lease=f.team._lease.bind(f.team);
 f.team._lease=(worker,job,...args)=>{const assigned=lease(worker,job,...args);if(job.cells.length&&once){once=false;throw Object.assign(Error('simulated lease persistence failure'),{code:'TEST_LEASE_FAILURE'});}return assigned;};
 try{await f.team.start();await f.team.dispatch(f.manager,origin,blueprint,{});assert.equal(once,false);assert.equal(f.team.leases.size,0);assert.equal(f.manager.listenerCount('blockUpdate'),0);
  assert.ok([...f.team.workers.values()].every(w=>!w.lease));assert.equal(f.team.managerWorker?.lease||null,null);
 }finally{await f.close();}
});

test('manager assignment guard preserves normal tools but rejects foreign placement and expired async work',async()=>{
  const w={lease:null},actions=[];
  const bot={heldItem:{name:'stone'},placeBlock:async()=>actions.push('place'),dig:async()=>actions.push('dig')};
  const run=installWorkerGuard(bot,w,()=>true,{allowUnassigned:true});
  const reference=block('stone',new Vec3(1,0,1)),face=new Vec3(0,1,0);
  await bot.dig(reference);
  const assigned={controller:new AbortController(),keys:new Set(['1,1,1']),cells:new Map([['1,1,1',{block:'stone'}]])};
  w.lease=assigned;
  assert.throws(()=>bot.placeBlock(reference,face),/no longer active/);
  await run(assigned,async()=>{
    await bot.placeBlock(reference,face);
    assert.throws(()=>bot.placeBlock(reference,new Vec3(1,0,0)),/outside/);
    assert.throws(()=>bot.dig(reference),/manager/);
  });
  let release;const gate=new Promise(resolve=>release=resolve);
  const stale=run(assigned,async()=>{await gate;await bot.placeBlock(reference,face);});
  w.lease=null;assigned.controller.abort();await bot.dig(reference);release();
  await assert.rejects(stale,/no longer active/);
  assert.deepEqual(actions,['dig','place','dig']);
});

test('global stop cancels Xyaa and both builders without disconnecting the manager connection',async()=>{
  let release,entered;const gate=new Promise(resolve=>release=resolve),ready=new Promise(resolve=>entered=resolve);
  const f=fixture({execute:async(bot,at,plan)=>{
    if(bot.username==='Xyaa')entered();await gate;
    for(const c of plan.blocks)await bot.placeBlock(block('stone',position(at,c).offset(0,-1,0)),new Vec3(0,1,0));
    return{placed:plan.blocks.length};
  }});
  const plan={name:'three',blocks:[0,16,32].map(dx=>({dx,dy:0,dz:0,block:'stone'}))};
  try{
    await f.team.start();const pending=f.team.dispatch(f.manager,origin,plan,{});await ready;
    assert.equal(f.team.leases.size,3);f.taskManager.cancelAllTasks('operator stop');release();
    assert.equal((await pending).errorCode,'CANCELLED');assert.equal(f.actions.length,0);
    assert.equal(f.team.leases.size,0);assert.equal(f.team.getStatus().managerAssignment,null);
    assert.equal(f.managerConnection.isConnected(),true);
  }finally{release();await f.close();}
});

test('Xyaa and both builders execute a small house concurrently while the checker stays out of the work area',async()=>{
  let peak=0,active=0;const visits=[];
  const f=fixture({visit:async(bot,target)=>{visits.push(bot.username);bot.entity.position=target.clone();},execute:async(bot,at,plan)=>{
    active++;peak=Math.max(peak,active);
    assert.ok(visits.includes('Xyaa'));assert.ok(visits.includes('Xyaa_Check'));
    const otherX=plan.blocks[0].dx<3?5.5:0.5;
    assert.equal(bot._teamBuildPositionAllowed(new Vec3(otherX,65,.5)),false,'Other builder workspace is reserved during flight and walking');
    assert.equal(require('../src/bot/creative').clearBody(bot,new Vec3(otherX,65,.5)),false);
    await new Promise(resolve=>setImmediate(resolve));
    for(const cell of plan.blocks)await bot.placeBlock(block('stone',position(at,cell).offset(0,-1,0)),new Vec3(0,1,0));
    active--;return{placed:plan.blocks.length};
  }});
  const small={name:'small',blocks:[],dimensions:{width:7,height:1,length:7}};
  for(let x=0;x<7;x++)for(let z=0;z<7;z++)small.blocks.push({dx:x,dy:0,dz:z,block:'stone'});
  try{
    await f.team.start();const result=await f.team.dispatch(f.manager,origin,small,{maxPlacements:10});
    assert.equal(peak,3);assert.equal(result.placed,10);
    assert.deepEqual([...new Set(f.actions.map(a=>a.username))].sort(),['Xyaa','Xyaa_B1','Xyaa_B2']);
    assert.equal(f.team.leases.size,0);
    assert.ok([...f.team.workers.values()].every(w=>w.connection.getBot()._teamBuildPositionAllowed===undefined));
  }finally{await f.close();}
});

test('narrow serial waves rotate builders and serial fixtures park every worker',async()=>{
  const f=fixture(),line={name:'line',blocks:[0,1].map(dx=>({dx,dy:0,dz:0,block:'stone'}))};
  try{
    await f.team.start();
    await f.team.dispatch(f.manager,origin,line,{maxPlacements:1});
    await f.team.dispatch(f.manager,origin,line,{maxPlacements:1});
    assert.deepEqual(f.actions.map(a=>a.username),['Xyaa_B1','Xyaa_B2']);
    for(const w of f.team.workers.values())w.connection.getBot().entity.position=new Vec3(.5,65,.5);
    const result=await f.team.dispatch(f.manager,origin,{name:'fixtures',blocks:[{dx:0,dy:0,dz:0,block:'chest'}]},{});
    assert.equal(result,null);
    for(const w of f.team.workers.values()){
      const p=w.connection.getBot().entity.position;assert.ok(p.x < -2 || p.x > 3 || p.z < -2 || p.z > 3);
    }
  }finally{await f.close();}
});

test('failed staging cannot start placement and cancellation revokes staging movement',async()=>{
  const f=fixture({visit:async()=>{throw Object.assign(new Error('blocked'),{code:'FLIGHT_BLOCKED'});}});
  try{
    await f.team.start();const result=await f.team.dispatch(f.manager,origin,blueprint,{});
    assert.equal(result.errorCode,'TEAM_CLEARANCE_BLOCKED');assert.equal(f.actions.length,0);assert.equal(f.team.leases.size,0);
  }finally{await f.close();}
  let entered;const ready=new Promise(resolve=>entered=resolve);
  const g=fixture({visit:async(_bot,_target,{abortSignal})=>{entered();await new Promise(resolve=>abortSignal.addEventListener('abort',resolve,{once:true}));}});
  try{
    await g.team.start();const pending=g.team.dispatch(g.manager,origin,blueprint,{});await ready;g.team.stop();
    assert.equal((await pending).errorCode,'CANCELLED');assert.equal(g.actions.length,0);assert.equal(g.team.leases.size,0);
  }finally{await g.close();}
});

test('solo fallback cleanup does not block on TEAM_CLEARANCE_BLOCKED when verifiedGain is 0',async()=>{
  let calls=0;
  const f=fixture({
    visit:async(bot,target)=>{
      calls++;
      if(calls>3)throw Object.assign(new Error('trapped inside finished house'),{code:'FLIGHT_BLOCKED'});
      bot.entity.position=target.clone();
    },
    execute:async()=>({ok:true,placed:0}),
  });
  try{
    await f.team.start();
    const result=await f.team.dispatch(f.manager,origin,blueprint,{});
    assert.equal(result,null);
    assert.equal(f.team.leases.size,0);
  }finally{await f.close();}
});

test('worker memory reads Xyaa knowledge without changing its owner or overwriting base', () => {
  const f = fixture();
  f.memory.rememberFact({ key: 'learned_building', content: 'Place supports first.' });
  const view = sharedMemoryView(f.memory, scopeFor(f.config));
  view.setWorldScope('other:25565/worker'); view.saveLocation({ name: 'base', x: 900, y: 70, z: 900 });
  assert.equal(view.getFact('learned_building'), 'Place supports first.');
  assert.equal(f.memory.worldScope, scopeFor(f.config)); assert.equal(f.memory.getBaseLocation(), null);
  assert.equal(view.teamCoordinator, null);
  assert.throws(() => { view.worldScope = 'other'; }, /cannot replace/);
  return f.close();
});

test('two builders run concurrently, checker confirms cells, and original geometry is retained', async () => {
  let running = 0, peak = 0;
  const f = fixture({ execute: async (bot, at, plan) => {
    running++; peak = Math.max(peak, running); await new Promise(resolve => setImmediate(resolve));
    for (const c of plan.blocks) await bot.placeBlock(block('stone', new Vec3(at.x + c.dx, at.y - 1, at.z + c.dz)), new Vec3(0, 1, 0));
    running--; return { placed: plan.blocks.length };
  } });
  try {
    const original = JSON.stringify(blueprint);
    await f.team.start(); assert.equal(f.connections.length, 3); // Helper/spare stay offline.
    const result = await f.team.dispatch(f.manager, origin, blueprint, {});
    assert.equal(peak, 2); assert.equal(result.placed, 4); assert.equal(result.complete, false);
    assert.equal(result.remainingBlocks, 0); assert.equal(f.team.leases.size, 0);
    assert.equal(JSON.stringify(blueprint), original); assert.equal(f.memory.worldScope, scopeFor(f.config));
    assert.match(f.memory.getFact('team:last_construction'), /verifiedGain/);
    assert.equal(f.memory.isProtectedPosition(origin).protected, true);
    for (const w of f.team.workers.values()) assert.notEqual(liveContext(w.connection.getBot(), f.config).scope, scopeFor(f.config));
  } finally { await f.close(); }
});

test('worker claims without live blocks receive no verified gain and do not complete a build', async () => {
  const f = fixture({ execute: async () => ({ placed: 100, complete: true }) });
  try {
    await f.team.start(); const result = await f.team.dispatch(f.manager, origin, blueprint, {});
    assert.equal(result, null); assert.equal(f.team.history.at(-1).verifiedGain, 0);
    assert.equal(f.team.deferred.size, 4);
  } finally { await f.close(); }
});

test('already decayed covered grass cannot become phantom team placement progress',async()=>{
 const f=fixture({execute:async()=>({placed:0})});
 try{
  await f.team.start();f.world.set('0,64,0','dirt');f.world.set('0,65,0','stone');
  const plan={name:'baseline',blocks:[{dx:0,dy:0,dz:0,block:'grass_block'},{dx:16,dy:0,dz:0,block:'stone'}]};
  const job={cells:[plan.blocks[1]],bounds:{minX:16,maxX:16,minY:64,maxY:64,minZ:0,maxZ:0}};
  const result=await f.team._runWave(f.manager,origin,plan,{},[f.team.workers.get('Xyaa_B1')],[job],new AbortController());
  assert.equal(result,null);assert.equal(f.team.history.at(-1).verifiedGain,0);assert.equal(f.actions.length,0);
 }finally{await f.close();}
});

test('real placement engine dispatches through guarded workers and performs final serial verification', async () => {
  const { BlueprintEngine } = require('../src/planning/blueprint-engine');
  const f = fixture({ native: true }); f.team.executeBlueprint = null;
  try {
    await f.team.start();
    const result = await BlueprintEngine.executeBlueprint(f.manager, origin, blueprint, { config: f.config, memoryManager: f.memory });
    assert.equal(result.pauseReason, 'TEAM_BATCH'); assert.equal(result.placed, 4); assert.equal(result.complete, false);
    assert.ok(f.actions.every(a => a.username !== 'Xyaa'));
    const final = await BlueprintEngine.executeBlueprint(f.manager, origin, blueprint, { config: f.config, memoryManager: f.memory });
    assert.equal(final.complete, true); assert.equal(final.verifiedCount, 4);
    assert.equal(f.memory.worldScope, scopeFor(f.config));
  } finally { await f.close(); }
});

test('build_blueprint default terrain preparation hands its saved project to both workers',async()=>{
  const f=fixture({native:true});f.team.executeBlueprint=null;
  try{
    await f.team.start();
    const tool=require('../src/tools/building').createBuildingTools({config:f.config,memoryManager:f.memory,logger:{info(){},warn(){},debug(){}}}).find(t=>t.name==='build_blueprint');
    const task={id:'default-terrain-build',instruction:'build a new structure',progress:{}};
    const result=await tool.execute({template:'custom',originX:0,originY:64,originZ:0,blocks:blueprint.blocks},{bot:f.manager,task});
    assert.equal(result.pauseReason,'TEAM_BATCH',JSON.stringify(result));
    assert.equal(result.placed,4);
    assert.deepEqual([...new Set(f.actions.map(a=>a.username))].sort(),['Xyaa_B1','Xyaa_B2']);
    assert.ok(result.projectId);
  }finally{await f.close();}
});

test('native placement runs Xyaa alongside both builders and returns to ordinary final verification',async()=>{
  const {BlueprintEngine}=require('../src/planning/blueprint-engine');
  const f=fixture({native:true});f.team.executeBlueprint=null;
  const plan={name:'native_three',dimensions:{width:33,height:1,length:1},blocks:[0,16,32].map(dx=>({dx,dy:0,dz:0,block:'stone'}))};
  try{
    await f.team.start();
    const result=await BlueprintEngine.executeBlueprint(f.manager,origin,plan,{config:f.config,memoryManager:f.memory});
    assert.equal(result.pauseReason,'TEAM_BATCH',JSON.stringify(result));assert.equal(result.placed,3,JSON.stringify(result));
    assert.deepEqual([...new Set(f.actions.map(a=>a.username))].sort(),['Xyaa','Xyaa_B1','Xyaa_B2']);
    assert.equal(f.team.getStatus().managerAssignment,null);assert.equal(f.manager._teamBuildPositionAllowed,undefined);
    const final=await BlueprintEngine.executeBlueprint(f.manager,origin,plan,{config:f.config,memoryManager:f.memory});
    assert.equal(final.complete,true);assert.equal(final.verifiedCount,3);
    assert.equal(f.memory.worldScope,scopeFor(f.config));
  }finally{await f.close();}
});

test('solo Xyaa executes the complete source when the team is off or has no active builders', async () => {
  const { BlueprintEngine } = require('../src/planning/blueprint-engine');
  for (const mode of ['off', 'running']) {
    const f = fixture({ native: true });
    try {
      f.team.mode = mode;
      const plan = { ...blueprint, dimensions: { width: 2, height: 1, length: 1 }, blocks: blueprint.blocks.slice(0, 2) };
      const source = JSON.stringify(plan);
      const result = await BlueprintEngine.executeBlueprint(f.manager, origin, plan, { config: f.config, memoryManager: f.memory });
      assert.equal(result.complete, true); assert.equal(result.verifiedCount, plan.blocks.length);
      assert.equal(result.remainingBlocks, 0); assert.equal(f.team.leases.size, 0);
      assert.equal(f.connections.length, 0); assert.equal(f.actions.length, plan.blocks.length);
      assert.ok(f.actions.every(a => a.username === 'Xyaa')); assert.equal(JSON.stringify(plan), source);
    } finally { await f.close(); }
  }
});

test('terminal, authorized chat and dashboard use one team; unauthorized control and emergency startup are blocked', async () => {
  const { TerminalPrompt } = require('../src/cli/terminal-prompt');
  const { ChatHandler } = require('../src/chat/chat-handler');
  const { DashboardServer } = require('../src/server/dashboard-server');
  const { PassThrough } = require('stream');
  const f = fixture({ native: true });
  f.config.chat.authorizedPlayers = ['Samn_7']; f.config.chat.allowAllPlayers = false;
  f.config.dashboard.authToken = 'local-team-test';
  f.taskManager.getStatusSnapshot = () => ({ activeTask: null, queuedCount: 0 });
  const logger = { info() {}, debug() {}, warn() {} };
  const chat = new ChatHandler({ config: f.config, logger, taskManager: f.taskManager, connectionManager: f.managerConnection, memoryManager: f.memory });
  chat.sendChat = () => {};
  const output = new PassThrough(); let printed = ''; output.on('data', data => { printed += data.toString(); });
  const cli = new TerminalPrompt({ config: f.config, taskManager: f.taskManager, output });
  const server = new DashboardServer({ config: f.config, logger, taskManager: f.taskManager, connectionManager: f.managerConnection, memoryManager: f.memory });
  await new Promise(resolve => server.server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.server.address().port}`, headers = { 'X-Dashboard-Token': 'local-team-test' };
  try {
    assert.equal((await fetch(base + '/api/control/team/start', { method: 'POST' })).status, 401);
    assert.equal(f.connections.length, 0);
    const denied = await chat.executeCommand({ instruction: 'team start', requestedBy: 'stranger' }); assert.equal(denied.reason, 'unauthorized');
    const accepted = await chat.executeCommand({ instruction: 'team start', requestedBy: 'Samn_7' }); assert.equal(accepted.status.mode, 'running');
    await cli.handleLine('/team status'); assert.match(printed, /Xyaa_B1/);
    const state = await (await fetch(base + '/api/state', { headers })).json(); assert.equal(state.data.team.owner, 'Xyaa');
    const stopped = await (await fetch(base + '/api/control/team/stop', { method: 'POST', headers })).json(); assert.equal(stopped.data.mode, 'off');
    f.taskManager.emergencyStopped = true;
    assert.equal((await fetch(base + '/api/control/team/start', { method: 'POST', headers })).status, 423);
    await cli.handleLine('/team start'); assert.equal(f.team.mode, 'off');
  } finally { await server.stop(); await f.close(); }
});

test('global stop revokes assignments immediately and stale continuations cannot write', async () => {
  let release, enteredResolve;
  const entered = new Promise(resolve => { enteredResolve = resolve; });
  const gate = new Promise(resolve => { release = resolve; });
  const f = fixture({ execute: async (bot, at, plan) => {
    enteredResolve(); await gate;
    const c = plan.blocks[0]; await bot.placeBlock(block('stone', at.offset(c.dx, -1, c.dz)), new Vec3(0, 1, 0));
    return { placed: 1 };
  } });
  try {
    await f.team.start(); const running = f.team.dispatch(f.manager, origin, blueprint, {}); await entered;
    f.taskManager.cancelAllTasks('operator stop');
    assert.equal(f.team.mode, 'off'); assert.ok(f.connections.every(c => c.status === 'stopped'));
    await assert.rejects(f.team.start(), /previous batch/);
    release(); const result = await running;
    assert.equal(result.errorCode, 'CANCELLED'); assert.equal(f.actions.length, 0);
  } finally { release(); await f.close(); }
});

test('worker guard rejects foreign destinations, mining, wrong materials and old lease contexts', async () => {
  const w = { lease: null }, actions = [];
  const bot = { heldItem: { name: 'stone' }, placeBlock: async () => actions.push('place'), dig: async () => actions.push('dig') };
  const assigned = { controller: new AbortController(), keys: new Set(['1,1,1']), cells: new Map([['1,1,1', { block: 'stone' }]]) };
  w.lease = assigned; const run = installWorkerGuard(bot, w, () => true);
  const reference = block('stone', new Vec3(1, 0, 1)), face = new Vec3(0, 1, 0);
  await run(assigned, async () => {
    await bot.placeBlock(reference, face);
    assert.throws(() => bot.placeBlock(reference, new Vec3(1, 0, 0)), /outside/);
    assert.throws(() => bot.dig(reference), /manager/);
    bot.heldItem = { name: 'dirt' }; assert.throws(() => bot.placeBlock(reference, face), /material/);
    w.lease = { ...assigned }; assert.throws(() => bot.placeBlock(reference, face), /no longer active/);
  });
  assert.deepEqual(actions, ['place']);
});

test('stop during startup disconnects a connection which resolves late', async () => {
  let release, enteredResolve;
  const entered = new Promise(resolve => { enteredResolve = resolve; });
  const gate = new Promise(resolve => { release = resolve; });
  const f = fixture({ connect: async () => { enteredResolve(); await gate; } });
  try {
    const starting = f.team.start(); await entered; f.team.stop();
    await assert.rejects(starting, /cancelled/);
    release(); await new Promise(resolve => setImmediate(resolve));
    assert.equal(f.team.mode, 'off'); assert.ok(f.connections.every(c => c.status === 'stopped'));
  } finally { release(); await f.close(); }
});

test('immediate stop cannot launch a connection in the next microtask', async () => {
  const f = fixture();
  try {
    const starting = f.team.start(); f.team.stop();
    await assert.rejects(starting, /cancelled/); await new Promise(resolve => setImmediate(resolve));
    assert.ok(f.connections.every(c => c.bot === null && c.status === 'stopped'));
  } finally { await f.close(); }
});

test('survival, duplicate names, foreign protection and changed worker modes cannot bypass normal safety', async () => {
  const f = fixture();
  try {
    f.manager.game.gameMode = 'survival'; await assert.rejects(f.team.start(), /creative/);
    assert.equal(f.connections.length, 0); f.manager.game.gameMode = 'creative';
    assert.throws(() => validateNames({ ...f.config, team: { ...f.config.team, builders: ['xyaa'] } }), /unique/);
    await f.team.start(); f.memory.addProtectedZone({ name: 'foreign_home', min: origin, max: origin, dimension: 'overworld' });
    assert.equal(await f.team.dispatch(f.manager, origin, blueprint, {}), null); assert.equal(f.actions.length, 0);
    const worker = [...f.team.workers.values()][0]; worker.connection.getBot().game.gameMode = 'survival'; worker.connection.getBot().emit('game');
    assert.equal(f.team.mode, 'off');
  } finally { await f.close(); }
});

test('helper stays a checker, standby replaces one builder, and restart never auto-resumes a lease', async () => {
  const f = fixture();
  try {
    await f.team.start(); await controlTeam(f.taskManager, 'helper'); await controlTeam(f.taskManager, 'standby');
    const connected = [...f.team.workers.values()].filter(w => w.connection.isConnected());
    assert.equal(connected.filter(w => w.role === 'builder').length, 2);
    assert.equal(connected.filter(w => w.role === 'helper').length, 1);
    assert.equal(f.team.mode, 'running'); f.team.stop(); await f.team.close();
    const replacement = new TeamCoordinator({ config: f.config, memoryManager: f.memory, taskManager: new EventEmitter(), connectionManager: f.managerConnection });
    assert.equal(replacement.getStatus().mode, 'off'); assert.equal(replacement.workers.size, 0); assert.equal(replacement.leases.size, 0);
    await replacement.close();
  } finally { await f.close(); }
});

test('real task manager routes pause, stop, replacement and emergency to global team controls', () => {
  const memory = new MemoryManager(':memory:'), config = buildConfig({ MC_HOST: 'team.test', MC_USERNAME: 'Xyaa' });
  const manager = new TaskManager({ config, memoryManager: memory });
  const events = [];
  manager.on('all_tasks_cancelled', e => events.push(e)); manager.on('work_paused', e => events.push(e));
  manager.cancelAllTasks('new prompt', { replacement: true }); manager.pauseCurrentTask('pause'); manager.emergencyStop('kill');
  assert.equal(events[0].replacement, true); assert.equal(events[1].reason, 'pause'); assert.equal(events[2].replacement, false);
  assert.equal(memory.getRuntimeControl('emergency_stop'), '1'); memory.close();
});
