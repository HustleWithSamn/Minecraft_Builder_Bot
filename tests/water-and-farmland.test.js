'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { Vec3 } = require('vec3');
const { finishPlacement, placeEnclosedWaterlogged } = require('../src/builder/placement-configuration');
const { runComponent } = require('../src/planning/project-runner');
const { buildConfig } = require('../src/utils/config');

function makeWorldBot({ initial = {}, onGenericPlace = null, onDig = null, onPlace = null, onActivateItem = null } = {}) {
  const world = new Map();
  const key = p => `${p.x},${p.y},${p.z}`;
  const set = (p, name, props = {}, boundingBox = ['air', 'cave_air', 'void_air', 'water'].includes(name) ? 'empty' : 'block') => {
    const pos = p instanceof Vec3 ? p.clone() : new Vec3(p[0], p[1], p[2]);
    const properties = { ...props };
    world.set(key(pos), { name, position: pos, boundingBox, getProperties: () => properties });
  };
  for (const [k, v] of Object.entries(initial)) {
    const [x, y, z] = k.split(',').map(Number);
    set(new Vec3(x, y, z), v.name, v.props || {}, v.boundingBox);
  }
  const slots = Array(46).fill(null);
  const bot = {
    version: '26.1',
    game: { gameMode: 'creative', dimension: 'overworld' },
    entity: { position: new Vec3(0.5, 86, 0.5), yaw: 0, pitch: 0, eyeHeight: 1.62 },
    abilities: { flying: true },
    registry: require('minecraft-data')('26.1'),
    inventory: { slots, items: () => slots.filter(Boolean) },
    creative: {
      async setInventorySlot(i, item) { slots[i] = item; },
      async startFlying() {},
      async stopFlying() {},
    },
    heldItem: null,
    async equip(item) { bot.heldItem = item; },
    async look() {},
    async lookAt() {},
    async waitForTicks() {},
    setControlState() {},
    getControlState: () => false,
    clearControlStates() {},
    blockAt: p => {
      const f = p.floored ? p.floored() : new Vec3(Math.floor(p.x), Math.floor(p.y), Math.floor(p.z));
      return world.get(key(f)) || { name: 'air', position: f, boundingBox: 'empty', getProperties: () => ({}) };
    },
    async _genericPlace(block, face, opts) {
      if (onGenericPlace) return onGenericPlace(bot, block, face, opts, set);
    },
    async dig(block) {
      if (onDig) return onDig(bot, block, set);
      set(block.position, 'air');
    },
    async placeBlock(ref, face) {
      const target = ref.position.plus(face);
      if (onPlace) return onPlace(bot, ref, face, target, set);
      set(target, bot.heldItem?.name || 'stone');
    },
    async _placeBlockWithOptions(ref, face, opts) {
      const target = ref.position.plus(face);
      if (onPlace) return onPlace(bot, ref, face, target, set, opts);
      set(target, bot.heldItem?.name || 'stone');
    },
    activateItem(offhand) {
      if (onActivateItem) return onActivateItem(bot, offhand, set);
    },
  };
  return { bot, set };
}

test('saved temporary supports are cleaned before resume conflict checks; unrecorded cobblestone stays protected', async t => {
  const fs = require('fs'), os = require('os'), path = require('path');
  const { supportMemory } = require('../src/planning/temporary-support-memory');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'support-resume-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const recorded of [false, true]) {
    const { bot } = makeWorldBot({ initial: { '1,85,0': { name: 'cobblestone' } } });
    const config = buildConfig(); config.storage.sqliteDbPath = path.join(dir, `${recorded}`, 'memory.db');
    const origin = new Vec3(0, 85, 0), blueprint = { name: 'resume_cleanup', template: 'schematic',
      dimensions: { width: 2, height: 1, length: 1 }, blocks: [{ dx: 1, dy: 0, dz: 0, block: 'stone' }], air: [] };
    if (recorded) { const { learner, project } = supportMemory(bot, origin, blueprint, config); learner.addStray(project, new Vec3(1,85,0)); learner.save(); }
    const component = { kind: 'schematic', data: { origin, blueprint, mode: 'creative' } };
    const result = await runComponent(bot, component, { config, project: { components: [component] } });
    if (!recorded) { assert.equal(result.errorCode, 'PROJECT_BLOCK_CONFLICT'); assert.equal(bot.blockAt(new Vec3(1,85,0)).name, 'cobblestone'); }
    else { assert.notEqual(result.errorCode, 'PROJECT_BLOCK_CONFLICT'); assert.notEqual(bot.blockAt(new Vec3(1,85,0)).name, 'cobblestone'); }
  }
});

test('finishPlacement replaces coarse_dirt directly with farmland in creative when hoe tilling is not acknowledged', async () => {
  const pos = new Vec3(0, 85, 0);
  let digCalls = 0;
  let genericPlaceCalls = 0;
  const { bot } = makeWorldBot({
    initial: {
      '0,84,0': { name: 'dirt' },
      '0,85,0': { name: 'coarse_dirt' },
    },
    onGenericPlace: () => { genericPlaceCalls += 1; /* server ignores hoe */ },
    onDig: (_b, block, set) => { digCalls += 1; set(block.position, 'air'); },
    onPlace: (_b, _ref, _face, target, set) => {
      assert.equal(bot.heldItem.name, 'farmland');
      set(target, 'farmland', { moisture: 0 });
    },
  });

  await finishPlacement(bot, pos, { block: 'farmland', item: 'farmland' }, {});
  assert.equal(genericPlaceCalls, 1, 'tries native hoe once before falling back');
  assert.equal(digCalls, 1, 'breaks un-tillable soil once in creative fallback');
  assert.equal(bot.blockAt(pos).name, 'farmland');
});

test('finishPlacement uses native hoe tilling without digging when server acknowledges it', async () => {
  const pos = new Vec3(0, 85, 0);
  let digCalls = 0;
  const { bot } = makeWorldBot({
    initial: {
      '0,84,0': { name: 'dirt' },
      '0,85,0': { name: 'dirt' },
    },
    onGenericPlace: (_b, block, _face, _opts, set) => {
      assert.ok(bot.heldItem.name.endsWith('_hoe'));
      set(block.position, 'farmland', { moisture: 0 });
    },
    onDig: () => { digCalls += 1; },
  });

  await finishPlacement(bot, pos, { block: 'farmland', item: 'farmland' }, {});
  assert.equal(digCalls, 0);
  assert.equal(bot.blockAt(pos).name, 'farmland');
});

test('runComponent defers farmland when nearby waterlogged trapdoor cannot be hydrated yet', async () => {
  const logs = [];
  const logger = { info: m => logs.push(m), warn: m => logs.push(m), error: m => logs.push(m) };
  let digCalls = 0;
  const initial = {
    '0,84,0': { name: 'dirt' },
    '1,84,0': { name: 'dirt' },
    '2,84,0': { name: 'dirt' },
    '0,85,0': { name: 'dirt' },
    '1,85,0': { name: 'spruce_trapdoor', props: { half: 'top', waterlogged: false, powered: false, facing: 'east', open: false } },
    '2,85,0': { name: 'dirt' },
    '1,85,-1': { name: 'dirt' },
    '1,85,1': { name: 'dirt' },
  };
  const { bot } = makeWorldBot({
    initial,
    onDig: () => { digCalls += 1; /* trapdoor removal not acked -> water stays dry */ },
  });
  const config = buildConfig();
  const origin = new Vec3(0, 85, 0);
  const blueprint = {
    name: 'farm_test',
    template: 'schematic',
    dimensions: { width: 3, height: 1, length: 1 },
    blocks: [
      { dx: 0, dy: 0, dz: 0, block: 'farmland', item: 'farmland', properties: { moisture: '0' } },
      { dx: 1, dy: 0, dz: 0, block: 'spruce_trapdoor', item: 'spruce_trapdoor', properties: { half: 'top', waterlogged: 'true', powered: 'false', facing: 'east', open: 'false' } },
      { dx: 2, dy: 0, dz: 0, block: 'farmland', item: 'farmland', properties: { moisture: '0' } },
    ],
    air: [],
  };
  const component = { id: 'c1', kind: 'schematic', data: { blueprint, origin, mode: 'creative' } };
  const result = await runComponent(bot, component, { config, logger, project: { components: [component] }, abortSignal: new AbortController().signal });
  assert.equal(result.complete, false);
  assert.equal(result.errorCode, 'BUILD_INCOMPLETE');
  assert.equal(result.remainingBlocks, 3);
  assert.equal(result.failedSample[0].block, 'spruce_trapdoor');
  assert.equal(bot.blockAt(new Vec3(0, 85, 0)).name, 'dirt');
  assert.equal(bot.blockAt(new Vec3(2, 85, 0)).name, 'dirt');
  assert.ok(logs.some(l => /Deferred enclosed waterlog/i.test(l)));
  assert.ok(logs.some(l => /Deferring farmland/i.test(l)));
  assert.equal(digCalls, 1, 'only attempted waterlog trapdoor, never dug farmland');
});

test('runComponent aborts soil conversion loop after 2 consecutive failures', async () => {
  const logs = [];
  const logger = { info: m => logs.push(m), warn: m => logs.push(m), error: m => logs.push(m) };
  const initial = {};
  const blocks = [];
  for (let i = 0; i < 8; i++) {
    initial[`${i},84,0`] = { name: 'dirt' };
    initial[`${i},85,0`] = { name: 'coarse_dirt' };
    blocks.push({ dx: i, dy: 0, dz: 0, block: 'farmland', item: 'farmland', properties: { moisture: '0' } });
  }
  let genericPlaceCalls = 0;
  let digCalls = 0;
  const { bot } = makeWorldBot({
    initial,
    onGenericPlace: () => { genericPlaceCalls += 1; },
    onDig: () => { digCalls += 1; /* refuse both hoe and creative break */ },
  });
  const config = buildConfig();
  const origin = new Vec3(0, 85, 0);
  const blueprint = { name: 'soil_loop_test', template: 'schematic', dimensions: { width: 8, height: 1, length: 1 }, blocks, air: [] };
  const component = { id: 'c2', kind: 'schematic', data: { blueprint, origin, mode: 'creative' } };
  const result = await runComponent(bot, component, { config, logger, project: { components: [component] }, abortSignal: new AbortController().signal });
  assert.equal(result.complete, false);
  assert.equal(result.errorCode, 'SOIL_CONVERSION_DEFERRED');
  assert.equal(result.remainingBlocks, 8);
  assert.equal(genericPlaceCalls, 2, 'stops after 2 consecutive failures instead of trying all 8');
  assert.equal(digCalls, 2);
  assert.ok(logs.some(l => /Stopping soil conversion loop after 2 consecutive failures/i.test(l)));
});

test('soil navigation retries an exit that moved the bot without breaking blocks', async t => {
  const creative=require('../src/bot/creative'),access=require('../src/planning/build-access');
  const target=new Vec3(0,85,0);let reaches=0,digs=0,forced=0;
  const {bot}=makeWorldBot({initial:{'0,84,0':{name:'stone'},'0,85,0':{name:'dirt'}},
    onGenericPlace:(_bot,_ref,_face,_opts,set)=>set(target,'farmland',{moisture:0}),
    onDig:()=>{digs++;assert.fail('native hoe conversion must not dig');}});
  t.mock.method(creative,'reachBuildTarget',async()=>{if(++reaches===1)throw Object.assign(new Error('No collision-free route'),{code:'FLIGHT_BLOCKED'});});
  t.mock.method(access,'ensureBuildAccess',async(_bot,_data,options)=>{if(options.forceExit){forced++;bot.entity.position=bot.entity.position.offset(2,0,0);}return{ok:true,changed:0};});
  const blueprint={name:'soil_exit',template:'schematic',dimensions:{width:1,height:1,length:1},blocks:[{dx:0,dy:0,dz:0,block:'farmland',properties:{moisture:'0'}}],air:[]};
  const component={id:'soil',kind:'schematic',data:{origin:target,blueprint,mode:'creative'}};
  const result=await runComponent(bot,component,{config:buildConfig(),project:{components:[component]}});
  assert.equal(result.complete,true,JSON.stringify(result));assert.equal(forced,1);assert.equal(reaches,2);assert.equal(digs,0);
});

test('blueprint placement reconciles a source soil cell that is dirt after preflight', async () => {
  const {BlueprintEngine}=require('../src/planning/blueprint-engine');
  const target=new Vec3(0,85,0);let tills=0;
  const {bot}=makeWorldBot({initial:{'0,84,0':{name:'stone'},'0,85,0':{name:'dirt'}},
    onGenericPlace:(_bot,_ref,_face,_opts,set)=>{tills++;set(target,'farmland',{moisture:0});},
    onDig:()=>assert.fail('soil reconciliation should use the hoe')});
  const blueprint={name:'changed_soil',blocks:[{dx:0,dy:0,dz:0,block:'farmland',properties:{moisture:'0'}}]};
  const result=await BlueprintEngine.executeBlueprint(bot,target,blueprint,{config:buildConfig(),registerStructure:false});
  assert.equal(result.complete,true,JSON.stringify(result));assert.equal(tills,1);
});

test('placeEnclosedWaterlogged refuses unenclosed hole and succeeds when sealed', async () => {
  const pos = new Vec3(1, 85, 1);
  const open = makeWorldBot({
    initial: {
      '1,84,1': { name: 'dirt' },
      '1,85,1': { name: 'air' },
      '0,85,1': { name: 'dirt' },
      '2,85,1': { name: 'dirt' },
      '1,85,0': { name: 'dirt' },
      // south side (1,85,2) missing
    },
  });
  const blocked = await placeEnclosedWaterlogged(open.bot, pos, { block: 'spruce_trapdoor', item: 'spruce_trapdoor', properties: { half: 'top', waterlogged: 'true', facing: 'east', open: 'false' } }, { half: 'top', waterlogged: 'true', facing: 'east', open: 'false' });
  assert.equal(blocked.ok, false);
  assert.match(blocked.reason, /not enclosed/i);

  const sealed = makeWorldBot({
    initial: {
      '1,84,1': { name: 'dirt' },
      '1,85,1': { name: 'air' },
      '0,85,1': { name: 'dirt' },
      '2,85,1': { name: 'dirt' },
      '1,85,0': { name: 'dirt' },
      '1,85,2': { name: 'dirt' },
    },
    onActivateItem: (_b, _off, set) => { set(pos, 'water', {}, 'empty'); },
    onPlace: (_b, _ref, _face, target, set) => {
      assert.equal(sealed.bot.blockAt(target).name, 'water');
      set(target, 'spruce_trapdoor', { half: 'top', waterlogged: true, powered: false, facing: 'east', open: false });
    },
  });
  const ok = await placeEnclosedWaterlogged(sealed.bot, pos, { block: 'spruce_trapdoor', item: 'spruce_trapdoor', properties: { half: 'top', waterlogged: 'true', powered: 'false', facing: 'east', open: 'false' } }, { half: 'top', waterlogged: 'true', powered: 'false', facing: 'east', open: 'false' });
  assert.equal(ok.ok, true);
  assert.equal(sealed.bot.blockAt(pos).getProperties().waterlogged, true);
});

test('runComponent hydrates dry enclosed trapdoor first, then replaces surrounding soil with farmland', async () => {
  const order = [];
  const initial = {
    '0,84,0': { name: 'dirt' },
    '1,84,0': { name: 'dirt' },
    '2,84,0': { name: 'dirt' },
    '0,85,0': { name: 'coarse_dirt' },
    '1,85,0': { name: 'spruce_trapdoor', props: { half: 'top', waterlogged: false, powered: false, facing: 'east', open: false } },
    '2,85,0': { name: 'coarse_dirt' },
    '1,85,-1': { name: 'dirt' },
    '1,85,1': { name: 'dirt' },
  };
  const { bot } = makeWorldBot({
    initial,
    onActivateItem: (_b, _off, set) => { order.push('water'); set(new Vec3(1, 85, 0), 'water', {}, 'empty'); },
    onGenericPlace: () => { order.push('hoe-ignored'); },
    onPlace: (_b, _ref, _face, target, set) => {
      if (bot.heldItem.name === 'spruce_trapdoor') {
        order.push('trapdoor');
        set(target, 'spruce_trapdoor', { half: 'top', waterlogged: true, powered: false, facing: 'east', open: false });
      } else {
        order.push(`place:${bot.heldItem.name}`);
        set(target, bot.heldItem.name, { moisture: 0 });
      }
    },
  });
  const config = buildConfig();
  const origin = new Vec3(0, 85, 0);
  const blueprint = {
    name: 'farm_happy_path',
    template: 'schematic',
    dimensions: { width: 3, height: 1, length: 1 },
    blocks: [
      { dx: 0, dy: 0, dz: 0, block: 'farmland', item: 'farmland', properties: { moisture: '0' } },
      { dx: 1, dy: 0, dz: 0, block: 'spruce_trapdoor', item: 'spruce_trapdoor', properties: { half: 'top', waterlogged: 'true', powered: 'false', facing: 'east', open: 'false' } },
      { dx: 2, dy: 0, dz: 0, block: 'farmland', item: 'farmland', properties: { moisture: '0' } },
    ],
    air: [],
  };
  const component = { id: 'c3', kind: 'schematic', data: { blueprint, origin, mode: 'creative' } };
  const result = await runComponent(bot, component, { config, project: { components: [component] }, abortSignal: new AbortController().signal });
  assert.equal(result.complete, true, JSON.stringify(result));
  assert.equal(bot.blockAt(new Vec3(1, 85, 0)).getProperties().waterlogged, true);
  assert.equal(bot.blockAt(new Vec3(0, 85, 0)).name, 'farmland');
  assert.equal(bot.blockAt(new Vec3(2, 85, 0)).name, 'farmland');
  assert.equal(order[0], 'water');
  assert.equal(order[1], 'trapdoor');
  assert.ok(order.indexOf('place:farmland') > order.indexOf('trapdoor'));
});

test('placeEnclosedWaterlogged closes an already-waterlogged trapdoor without breaking it', async () => {
  const pos = new Vec3(1, 85, 1);
  let digCalls = 0;
  let activateBlockCalls = 0;
  const { bot } = makeWorldBot({
    initial: {
      '1,84,1': { name: 'dirt' },
      '1,85,1': { name: 'spruce_trapdoor', props: { half: 'top', waterlogged: true, powered: false, facing: 'east', open: true } },
      '0,85,1': { name: 'dirt' },
      '2,85,1': { name: 'dirt' },
      '1,85,0': { name: 'dirt' },
      '1,85,2': { name: 'dirt' },
    },
    onDig: () => { digCalls += 1; },
  });
  bot.activateBlock = async live => {
    activateBlockCalls += 1;
    live.getProperties().open = false;
  };
  const props = { half: 'top', waterlogged: 'true', powered: 'false', facing: 'east', open: 'false' };
  const res = await placeEnclosedWaterlogged(bot, pos, { block: 'spruce_trapdoor', item: 'spruce_trapdoor', properties: props }, props);
  assert.equal(res.ok, true);
  assert.equal(digCalls, 0);
  assert.equal(activateBlockCalls, 1);
  assert.equal(bot.blockAt(pos).getProperties().waterlogged, true);
  assert.equal(bot.blockAt(pos).getProperties().open, false);
});

test('placeEnclosedWaterlogged rejects flowing water instead of placing a dry trapdoor', async () => {
  const pos = new Vec3(1, 85, 1);
  let placeCalls = 0;
  const { bot } = makeWorldBot({
    initial: {
      '1,84,1': { name: 'dirt' },
      '1,85,1': { name: 'air' },
      '0,85,1': { name: 'dirt' },
      '2,85,1': { name: 'dirt' },
      '1,85,0': { name: 'dirt' },
      '1,85,2': { name: 'dirt' },
    },
    onActivateItem: (_b, _off, set) => { set(pos, 'water', { level: 1 }, 'empty'); },
    onPlace: () => { placeCalls += 1; },
  });
  const props = { half: 'top', waterlogged: 'true', powered: 'false', facing: 'east', open: 'false' };
  const res = await placeEnclosedWaterlogged(bot, pos, { block: 'spruce_trapdoor', item: 'spruce_trapdoor', properties: props }, props);
  assert.equal(res.ok, false);
  assert.equal(placeCalls, 0);
  assert.match(res.reason, /Water source placement.*level/i);
});

test('replaceSoilInCreative rolls back dirt if server refuses farmland placement', async () => {
  const { replaceSoilInCreative } = require('../src/builder/placement-configuration');
  const pos = new Vec3(0, 85, 0);
  const placed = [];
  const { bot } = makeWorldBot({
    initial: {
      '0,84,0': { name: 'dirt' },
      '0,85,0': { name: 'coarse_dirt' },
    },
    onPlace: (_b, _ref, _face, target, set) => {
      placed.push(bot.heldItem.name);
      if (bot.heldItem.name === 'farmland') {
        throw new Error('Server refused to place farmland at (0, 85, 0): the block is still air');
      }
      set(target, bot.heldItem.name);
    },
  });
  const res = await replaceSoilInCreative(bot, pos, 'farmland');
  assert.equal(res.ok, false);
  assert.deepEqual(placed, ['farmland', 'dirt']);
  assert.equal(bot.blockAt(pos).name, 'dirt', 'must restore dirt instead of leaving an air hole');
});
