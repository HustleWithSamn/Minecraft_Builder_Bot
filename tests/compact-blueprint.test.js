'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { BlueprintEngine } = require('../src/planning/blueprint-engine');
const { ToolRegistry } = require('../src/tools/registry');
const { createBuildingTools } = require('../src/tools/building');
const { buildConfig } = require('../src/utils/config');
const resolve = (compact, rest = {}) => BlueprintEngine.resolveBlueprint({ template: 'custom', compact, ...rest }, '1.21.11');

test('compact rows compile into the existing blueprint and material representation', async () => {
  const blueprint = await resolve({ p: { S: 'minecraft:stone', W: 'oak_planks' }, l: [
    { y: 0, rows: ['S*4~3'] }, { y: 1, rows: ['W . . W', '. W*2 .'] },
  ] });
  assert.equal(blueprint.source, 'compact-blueprint');
  assert.equal(blueprint.template, 'custom');
  assert.equal(blueprint.blocks.length, 16);
  assert.deepEqual(blueprint.dimensions, { width: 4, height: 2, length: 3 });
  assert.deepEqual(BlueprintEngine.calculateMaterialRequirements(blueprint).materials, { stone: 12, oak_planks: 4 });
  assert.equal(blueprint.air.length, 0, 'skipped dots must never become clearing targets');
});

test('palette block states survive compilation, rotation, serialization and item mapping', async () => {
  const data = { p: { S: 'stone_brick_stairs[facing=south,half=top,shape=straight,waterlogged=false]', T: 'wall_torch[facing=east]' }, l: [{ y: 0, rows: ['S T'] }] };
  const blueprint = await resolve(data, { facing: 'east' });
  const saved = JSON.parse(JSON.stringify(blueprint));
  assert.equal(saved.blocks.find(b => b.block === 'wall_torch').item, 'torch');
  const stairs = saved.blocks.find(b => b.block === 'stone_brick_stairs');
  assert.match(stairs.rawBlockState, /facing=east/);
  assert.match(stairs.rawBlockState, /half=top/);
  assert.equal(saved.dimensions.length, 2);
});

test('explicit air is distinct from skipped cells', async () => {
  const blueprint = await resolve({ p: { S: 'stone', A: 'air' }, l: [{ y: 0, rows: ['S . A'] }] });
  assert.equal(blueprint.blocks.length, 1);
  assert.deepEqual(blueprint.air, [{ dx: 2, dy: 0, dz: 0, block: 'air' }]);
});

for (const [label, data] of Object.entries({
  unknownSymbol: { p: { S: 'stone' }, l: [{ y: 0, rows: ['X'] }] },
  invalidBlock: { p: { S: 'invented_block' }, l: [{ y: 0, rows: ['S'] }] },
  invalidState: { p: { S: 'stone[facing=west]' }, l: [{ y: 0, rows: ['S'] }] },
  nbt: { p: { S: 'chest{Items:[]}' }, l: [{ y: 0, rows: ['S'] }] },
  duplicateLayer: { p: { S: 'stone' }, l: [{ y: 0, rows: ['S'] }, { y: 0, rows: ['S'] }] },
  negativeY: { p: { S: 'stone' }, l: [{ y: -1, rows: ['S'] }] },
  hugeRun: { p: { S: 'stone' }, l: [{ y: 0, rows: ['S*9999999999999999999999999'] }] },
  hugeRows: { p: { S: 'stone' }, l: [{ y: 0, rows: ['S~999999999'] }] },
  hugeVolume: { p: { S: 'stone' }, l: [{ y: 0, rows: ['S*256~256'] }, { y: 2, rows: ['S*256~256'] }] },
  sparseVolume: { p: { S: 'stone' }, l: [{ y: 0, rows: ['S*256~256'] }, { y: 255, rows: ['S'] }] },
  empty: { p: { S: 'stone' }, l: [{ y: 0, rows: ['.'] }] },
  commands: { p: { S: '/setblock ~ ~ ~ stone' }, l: [{ y: 0, rows: ['S'] }] },
})) test(`compact rejects ${label} before execution`, async () => {
  await assert.rejects(resolve(data), { code: 'INVALID_COMPACT_BLUEPRINT' });
});

test('existing custom blocks and procedural generators remain unchanged; ambiguous sources are rejected', async () => {
  const old = await BlueprintEngine.resolveBlueprint({ template: 'custom', blocks: [{ dx: 0, dy: 0, dz: 0, block: 'stone' }] });
  assert.equal(old.blocks[0].block, 'stone');
  const bench = await BlueprintEngine.resolveBlueprint({ template: 'bench' });
  assert.equal(bench.source, 'minecraft-builder-skill');
  const data = { p: { S: 'stone' }, l: [{ y: 0, rows: ['S'] }] };
  await assert.rejects(resolve(data, { blocks: old.blocks }), /not both/);
  await assert.rejects(resolve(data, { template: 'house' }), /custom/);
});

test('both existing building tools expose compact input and reject invalid input before world access', async () => {
  const config = buildConfig(), registry = new ToolRegistry({ config });
  registry.registerMany(createBuildingTools({ config }));
  const bot = { entity: {}, game: { gameMode: 'creative' }, blockAt() { assert.fail('invalid input must not read the world'); } };
  for (const name of ['inspect_build_area', 'build_blueprint']) {
    assert.ok(registry.get(name).parameters.properties.compact);
    const result = await registry.executeTool(name, { template: 'custom', compact: { p: { S: 'stone' }, l: [{ y: 999, rows: ['S'] }] } }, { bot });
    assert.equal(result.ok, false);
    assert.equal(result.errorCode, 'INVALID_ARGUMENTS');
  }
});
