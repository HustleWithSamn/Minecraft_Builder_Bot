'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { Vec3 } = require('vec3');
const mc = require('minecraft-data')('26.1');
const Block = require('prismarine-block')(mc);
const { toNotchianYaw, toNotchianPitch } = require('mineflayer/lib/conversions');
const { loadSchematic, matchesBlock } = require('../src/builder/schematic-library');
const { auditBlueprint } = require('../src/builder/schematic-audit');
const { stageBlueprint } = require('../src/builder/staged-schematic');
const { findReferenceCandidates } = require('../src/planning/blueprint-engine');
const { getSupportConstraint, placeWithState } = require('../src/builder/autobuild-policy');
const { blockStateToSurvivalItem } = require('../src/builder/skill-adapter');
const { finishPlacement, isCandleBase, extraMaterials } = require('../src/builder/placement-configuration');
const { runComponent } = require('../src/planning/project-runner');
const { buildConfig } = require('../src/utils/config');

const filename = 'Medieval_House_With_Full_Interior-from-abfielder.litematic';
const opposite = { north: 'south', south: 'north', east: 'west', west: 'east' };
const faceName = f => f.x > 0 ? 'east' : f.x < 0 ? 'west' : f.z > 0 ? 'south' : f.z < 0 ? 'north' : f.y > 0 ? 'up' : 'down';

function fixture(step) {
  const world = new Map();
  const target = new Vec3(0, 65, 0);
  let yaw = Math.PI;
  let pitch = 0;
  const write = (p, name, props = {}) => {
    const defaults = Block.fromStateId(mc.blocksByName[name].defaultState, 0).getProperties();
    const properties = { ...defaults, ...props };
    const live = { name, position: p.clone(), boundingBox: mc.blocksByName[name].boundingBox, getProperties: () => properties };
    world.set(p.toString(), live);
    return live;
  };
  const bot = {
    registry: mc,
    game: { gameMode: 'creative', dimension: 'overworld' },
    entity: { position: target.offset(2, 0, 0) },
    inventory: { slots: Array(46).fill(null), items() { return this.slots.filter(Boolean); } },
    creative: { async setInventorySlot(i, item) { bot.inventory.slots[i] = item; } },
    async equip(item) { bot.heldItem = item; },
    async look(y, p) { yaw = y; pitch = p; },
    async lookAt() {},
    waitForTicks: async () => {},
    setControlState() {},
    getControlState: () => false,
    blockAt: p => world.get(p.toString()) || { name: 'air', position: p, boundingBox: 'empty', getProperties: () => ({}) },
    async _placeBlockWithOptions(ref, face, options) {
      const pos = ref.position.plus(face);
      const name = step.block.startsWith('potted_') ? 'flower_pot' : step.block.endsWith('_cauldron') ? 'cauldron' : step.block;
      const props = {};
      const look = ['south', 'west', 'north', 'east'][((Math.round(toNotchianYaw(yaw) / 90) % 4) + 4) % 4];
      if (mc.blocksByName[name].states?.some(s => s.name === 'waterlogged')) props.waterlogged = false;
      if (mc.blocksByName[name].states?.some(s => s.name === 'persistent')) props.persistent = true;
      if (step.properties.axis) props.axis = face.x ? 'x' : face.z ? 'z' : 'y';
      if (step.properties.face) props.face = face.y > 0 ? 'floor' : face.y < 0 ? 'ceiling' : 'wall';
      if (step.properties.facing) {
        if (name === 'grindstone' || name.endsWith('_button')) props.facing = face.y === 0 ? faceName(face) : look;
        else if (name === 'barrel' && Math.abs(toNotchianPitch(pitch)) > 45) props.facing = toNotchianPitch(pitch) > 0 ? 'up' : 'down';
        else if (/_wall_sign$|_wall_banner$/.test(name) || name === 'ladder') props.facing = faceName(face);
        else if (name.endsWith('_trapdoor') && face.y === 0) props.facing = faceName(face);
        else if (['anvil', 'chipped_anvil', 'damaged_anvil'].includes(name)) props.facing = { north: 'east', east: 'south', south: 'west', west: 'north' }[look];
        else if (/_(stairs|door|bed|fence_gate)$/.test(name) || ['campfire', 'soul_campfire'].includes(name)) props.facing = look;
        else props.facing = opposite[look];
      }
      if (name.endsWith('_slab')) props.type = face.y > 0 ? 'bottom' : face.y < 0 ? 'top' : options.delta.y > 0.5 ? 'top' : 'bottom';
      if (name.endsWith('_stairs') || name.endsWith('_trapdoor')) props.half = face.y < 0 ? 'top' : face.y > 0 ? 'bottom' : options.delta.y > 0.5 ? 'top' : 'bottom';
      if (name.endsWith('_door')) {
        const delta = options.delta || new Vec3(0.5, 1, 0.5);
        const hit = { north: 0.5 - delta.x, south: delta.x - 0.5, east: 0.5 - delta.z, west: delta.z - 0.5 }[props.facing];
        props.hinge = hit > 0 ? 'left' : 'right';
        props.half = 'lower';
      }
      if (['lantern', 'soul_lantern'].includes(name)) props.hanging = face.y < 0;
      if (step.properties.rotation !== undefined) props.rotation = String((Math.round((toNotchianYaw(yaw) + 180) * 16 / 360) % 16 + 16) % 16);
      if (name.endsWith('_hanging_sign')) props.attached = false;
      if (name.endsWith('_fence_gate') || name.endsWith('_trapdoor') || name.endsWith('_door')) props.open = false;
      if (name === 'campfire') props.lit = true;
      if (name === 'candle' || name.endsWith('_candle')) { props.candles = 1; props.lit = false; }
      write(pos, name, props);
      if (name.endsWith('_door')) write(pos.offset(0, 1, 0), name, { ...props, half: 'upper' });
    },
    async _genericPlace(ref) {
      const name = bot.heldItem.name;
      const live = bot.blockAt(ref.position);
      const props = live.getProperties();
      if (name.endsWith('_slab') && live.name === name) write(ref.position, name, { ...props, type: 'double' });
      else if (live.name === 'flower_pot') {
        const potted = { azalea: 'potted_azalea_bush', flowering_azalea: 'potted_flowering_azalea_bush' }[name] || `potted_${name}`;
        write(ref.position, potted);
      } else if (live.name === 'cauldron' && name === 'water_bucket') write(ref.position, 'water_cauldron', { level: 3 });
      else if ((live.name === 'candle' || live.name.endsWith('_candle')) && name === live.name) {
        write(ref.position, live.name, { ...props, candles: Math.min(4, Number(props.candles || 1) + 1) });
      } else if ((live.name === 'candle' || live.name.endsWith('_candle')) && name === 'flint_and_steel') {
        write(ref.position, live.name, { ...props, lit: true });
      } else assert.fail(`Unexpected native interaction ${name} on ${live.name}`);
    },
    async activateBlock(live) { live.getProperties().open = !live.getProperties().open; },
  };
  const support = getSupportConstraint(step.block, step.properties);
  const offset = support.referenceOffset || (step.properties.axis === 'x' ? [-1, 0, 0] : step.properties.axis === 'z' ? [0, 0, -1] : step.properties.half === 'top' || step.properties.type === 'top' || step.properties.face === 'ceiling' ? [0, 1, 0] : [0, -1, 0]);
  const floorBlock = step.block === 'wheat'
    ? 'farmland'
    : ['short_grass', 'fern', 'azure_bluet', 'allium', 'lily_of_the_valley', 'sweet_berry_bush'].includes(step.block)
      ? 'grass_block'
      : 'stone';
  write(target.offset(...offset), floorBlock);
  return { bot, target, write };
}

test('barrels attach to existing side faces with air below in every orientation and both modes', async () => {
  for (const gameMode of ['creative', 'survival']) for (const facing of ['north', 'south', 'east', 'west', 'up', 'down']) {
    const step = { block: 'barrel', properties: { facing, open: 'false' } };
    const { bot, target, write } = fixture(step);
    bot.game.gameMode = gameMode;
    write(target.offset(0, -1, 0), 'air');
    write(target.offset(-1, 0, 0), 'deepslate_tiles');
    const refs = findReferenceCandidates(bot, target, step.properties, step.block);
    assert.ok(refs.length, `${gameMode} ${facing}: a side face is valid`);
    assert.ok(refs[0].faceVector.y === 0);
    await placeWithState(bot, refs[0].referenceBlock, refs[0].faceVector, step, step.properties);
    assert.equal(matchesBlock(bot.blockAt(target), step), true, `${gameMode} ${facing}`);
    assert.equal(bot.blockAt(target.offset(0, -1, 0)).name, 'air', 'no invented foundation or temporary floor');
    write(target.offset(-1, 0, 0), 'air');
    assert.equal(findReferenceCandidates(bot, target.offset(0, 0, 3), step.properties, step.block).length, 0,
      'a barrel still cannot be placed in isolated air');
  }
});

test('non-gravity furniture uses side references without a floor in creative and survival', async () => {
  const furniture = ['furnace', 'blast_furnace', 'smoker', 'crafting_table', 'barrel', 'chest', 'trapped_chest', 'ender_chest',
    'dispenser', 'dropper', 'loom', 'stonecutter', 'smithing_table', 'cartography_table', 'fletching_table',
    'enchanting_table', 'brewing_stand', 'lectern', 'chiseled_bookshelf', 'beehive', 'bee_nest', 'composter', 'note_block', 'jukebox'];
  for (const gameMode of ['creative', 'survival']) for (const block of furniture) {
    const properties = mc.blocksByName[block].states?.some(s => s.name === 'facing') ? { facing: 'west' } : {};
    const step = { block, properties }, { bot, target, write } = fixture(step);
    bot.game.gameMode = gameMode;
    write(target.offset(0, -1, 0), 'air'); write(target.offset(1, 0, 0), 'stone');
    const ref = findReferenceCandidates(bot, target, properties, block)[0];
    assert.ok(ref, `${gameMode}: ${block} has a legal wall click`);
    await placeWithState(bot, ref.referenceBlock, ref.faceVector, step, properties);
    assert.ok(matchesBlock(bot.blockAt(target), step), `${gameMode}: ${block}`);
    assert.equal(bot.blockAt(target.offset(0, -1, 0)).name, 'air');
  }
});

test('permanent support validation shares the placement contract for gravity, plants and attachments', () => {
  const { checkFixtureSupport } = require('../src/builder/autobuild-policy');
  for (const step of [
    { block: 'anvil', properties: {} }, { block: 'sand', properties: {} }, { block: 'white_concrete_powder', properties: {} },
    { block: 'torch', properties: {} }, { block: 'wheat', properties: {}, base: 'farmland' },
    { block: 'ladder', properties: { facing: 'east' }, offset: [-1,0,0] },
    { block: 'lantern', properties: { hanging: 'true' }, offset: [0,1,0] },
  ]) {
    const { bot, target, write } = fixture(step), offset = step.offset || [0,-1,0];
    write(target.offset(...offset), 'air');
    assert.equal(checkFixtureSupport(bot, target, step.block, step.properties).ok, false, step.block);
    write(target.offset(...offset), step.base || 'stone');
    assert.equal(checkFixtureSupport(bot, target, step.block, step.properties).ok, true, step.block);
    if (step.base) { write(target.offset(...offset), 'stone'); assert.equal(checkFixtureSupport(bot, target, step.block, step.properties).ok, false); }
  }
});

test('Medieval house: all 90 block types and 277 source variants satisfy their placement/setup contracts', async t => {
  const source = await loadSchematic(filename, '26.1');
  const audit = auditBlueprint(source, '26.1');
  const staged = stageBlueprint(source);
  assert.equal(audit.blockTypes, 90);
  assert.equal(audit.stateVariants, 277);
  assert.deepEqual(audit.catalogErrors, []);
  const growth = staged.setupManifest.filter(e => e.kind === 'growth_state');
  assert.equal(growth.filter(e => e.type === 'wheat').length, 29);
  assert.equal(growth.filter(e => e.type === 'sweet_berry_bush').length, 10);

  for (const entry of audit.entries) {
    assert.ok(entry.contractFamily, `Missing contractFamily for ${entry.block}`);
    for (const properties of entry.stateVariants) {
      await t.test(`${entry.block} ${JSON.stringify(properties)}`, async () => {
        const mapped = blockStateToSurvivalItem(entry.block, properties);
        if (mapped.skipPlacement) {
          assert.ok(['upper', 'head'].includes(properties.half || properties.part));
          return;
        }
        const sourceCell = source.blocks.find(b => b.block === entry.block && JSON.stringify(b.properties) === JSON.stringify(properties));
        const step = staged.blocks.find(b => b.dx === sourceCell.dx && b.dy === sourceCell.dy && b.dz === sourceCell.dz);
        const { bot, target } = fixture(step);
        const item = { name: mapped.item, count: 64 };
        bot.inventory.slots[36] = item;
        bot.heldItem = item;
        const refs = findReferenceCandidates(bot, target, step.properties, step.block);
        assert.ok(refs.length, `NO_REFERENCE_BLOCK for ${entry.block} ${JSON.stringify(properties)}`);
        await placeWithState(bot, refs[0].referenceBlock, refs[0].faceVector, step, step.properties);
        assert.equal(matchesBlock(bot.blockAt(target), step, { placement: true }), true,
          `${entry.block} expected=${JSON.stringify(step.properties)} actual=${JSON.stringify(bot.blockAt(target).getProperties())}`);
      });
    }
  }
});

test('candles stack and light cleanly and declare extraMaterials', async () => {
  assert.deepEqual(extraMaterials('orange_candle', { candles: '4', lit: 'true' }), { orange_candle: 3, flint_and_steel: 1 });
  const step = { block: 'orange_candle', item: 'orange_candle', properties: { candles: '3', lit: 'true', waterlogged: 'false' } };
  const f = fixture(step);
  f.write(f.target, 'orange_candle', { candles: 1, lit: false, waterlogged: false });
  assert.equal(isCandleBase(f.bot.blockAt(f.target), step), true);
  await finishPlacement(f.bot, f.target, step, step.properties);
  assert.equal(f.bot.blockAt(f.target).getProperties().candles, 3);
  assert.equal(f.bot.blockAt(f.target).getProperties().lit, true);
  assert.equal(isCandleBase(f.bot.blockAt(f.target), step), false);
});

test('runComponent defers remaining candles after 2 consecutive config failures', async () => {
  const logs = [];
  const logger = { info: m => logs.push(m), warn: m => logs.push(m), error: m => logs.push(m) };
  const world = new Map();
  const key = p => `${p.x},${p.y},${p.z}`;
  for (let i = 0; i < 5; i++) {
    world.set(`${i},84,0`, { name: 'oak_planks', position: new Vec3(i, 84, 0), boundingBox: 'block', getProperties: () => ({}) });
    world.set(`${i},85,0`, { name: 'orange_candle', position: new Vec3(i, 85, 0), boundingBox: 'empty', getProperties: () => ({ candles: 1, lit: false, waterlogged: false }) });
  }
  let calls = 0;
  const slots = Array(46).fill(null);
  const bot = {
    version: '26.1',
    game: { gameMode: 'creative', dimension: 'overworld' },
    entity: { position: new Vec3(0.5, 86, 0.5), yaw: 0, pitch: 0, eyeHeight: 1.62 },
    abilities: { flying: true },
    registry: mc,
    inventory: { slots, items: () => slots.filter(Boolean) },
    creative: { async setInventorySlot(i, item) { slots[i] = item; }, async startFlying() {}, async stopFlying() {} },
    async equip(item) { bot.heldItem = item; },
    async look() {},
    async lookAt() {},
    async waitForTicks() {},
    setControlState() {},
    getControlState: () => false,
    clearControlStates() {},
    blockAt: p => world.get(key(p.floored())) || { name: 'air', position: p.floored(), boundingBox: 'empty', getProperties: () => ({}) },
    async _genericPlace() { calls += 1; /* ignored by server */ },
  };
  const origin = new Vec3(0, 85, 0);
  const blocks = Array.from({ length: 5 }, (_, i) => ({
    dx: i, dy: 0, dz: 0, block: 'orange_candle', item: 'orange_candle', properties: { candles: '4', lit: 'true', waterlogged: 'false' },
  }));
  const component = { id: 'candles', kind: 'schematic', data: { blueprint: { name: 'candle_test', template: 'schematic', dimensions: { width: 5, height: 1, length: 1 }, blocks, air: [] }, origin, mode: 'creative' } };
  const result = await runComponent(bot, component, { config: buildConfig(), logger, project: { components: [component] }, abortSignal: new AbortController().signal });
  assert.equal(result.complete, false);
  assert.equal(result.errorCode, 'CANDLE_CONFIGURATION_DEFERRED');
  assert.equal(result.remainingBlocks, 5);
  assert.equal(calls, 2);
  assert.ok(logs.some(l => /Stopping candle configuration loop after 2 consecutive failures/i.test(l)));
});

test('crops require farmland only at phase 94', () => {
  const wheat = getSupportConstraint('wheat', {});
  assert.equal(wheat.phase, 94);
  assert.deepEqual([...wheat.validBaseBlocks], ['farmland']);
  const berry = getSupportConstraint('sweet_berry_bush', {});
  assert.equal(berry.phase, 92);
  assert.equal(berry.validBaseBlocks.has('grass_block'), true);
});

test('isCoveredDecayedGrass skips dirt beneath opaque cover without ignoring exposed grass_block', () => {
  const { isCoveredDecayedGrass } = require('../src/builder/state-policy');
  const pos = new Vec3(38, 85, 7);
  const makeBot = aboveName => ({
    blockAt: p => {
      if (p.equals(pos)) return { name: 'dirt', boundingBox: 'block' };
      return { name: aboveName, boundingBox: ['air', 'short_grass', 'glass'].includes(aboveName) ? 'empty' : 'block' };
    },
  });
  for (const cover of ['polished_andesite_stairs', 'andesite', 'polished_andesite', 'hay_block', 'light_gray_concrete', 'stone_bricks']) {
    assert.equal(isCoveredDecayedGrass(makeBot(cover), pos, { block: 'grass_block' }), true, cover);
  }
  for (const open of ['air', 'oak_leaves', 'glass', 'oak_fence', 'spruce_trapdoor', 'short_grass']) {
    assert.equal(isCoveredDecayedGrass(makeBot(open), pos, { block: 'grass_block' }), false, open);
  }
});
