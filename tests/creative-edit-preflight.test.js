'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { creativeEditPreflight, editProperties } = require('../src/planning/creative-edit-preflight');
const { executeStructureEdits } = require('../src/planning/structure-inspector');
const { projectTargets } = require('../src/planning/construction-verifier');
const { extraMaterials, finishPlacement } = require('../src/builder/placement-configuration');
const { Vec3 } = require('vec3');

const project = { components: [{ kind: 'schematic', id: 'cabin', data: { origin: { x: -6, y: 79, z: 18 },
  blueprint: { name: 'starter-cabin.schem', dimensions: { width: 7, height: 7, length: 9 }, blocks: [] } } }] };
const bot = mode => ({ game: { gameMode: mode }, registry: require('minecraft-data')('26.1') });
test('creative edits reject all impossible block states before any clearing or placement', async () => {
  let actions = 0; const b = bot('creative'); b.dig = b.placeBlock = () => { actions++; };
  const expanded = { clearTargets: [{ x: 0, y: 79, z: 0 }], placeTargets: [
    { x: 0, y: 79, z: 0, block: 'oak_planks', facing: 'north' },
    { x: 1, y: 79, z: 0, block: 'glass', half: 'top' },
  ], warnings: [], stairFlights: [] };
  const result = await executeStructureEdits(b, { operations: [] }, { expandedPlan: expanded });
  assert.equal(result.errorCode, 'INVALID_BUILD_BLOCK_STATES'); assert.equal(result.issues.length, 2); assert.equal(actions, 0);
});
test('saved cabin height is independent of flight altitude and detached additions are rejected', () => {
  for (const mode of [1, 'creative']) {
    const b = bot(mode); b.entity = { position: { y: 94 } };
    const expanded = { placeTargets: [{ x: -6, y: 94, z: 18, block: 'oak_planks' }] };
    const result = creativeEditPreflight(b, expanded, { project, task: { instruction: 'Build a starter house' } });
    assert.equal(result.errorCode, 'BUILD_HEIGHT_UNVERIFIED'); assert.equal(result.savedOrigin.y, 79);
    expanded.placeTargets[0].y = 80; assert.equal(creativeEditPreflight(b, expanded, { project }), null);
    expanded.placeTargets[0].y = 86; assert.equal(creativeEditPreflight(b, expanded, { project }), null);
    expanded.placeTargets[0].y = 94;
    assert.equal(creativeEditPreflight(b, expanded, { project, task: { instruction: 'Build a floating platform' } }), null);
    assert.equal(creativeEditPreflight(b, expanded, { project, task: { instruction: 'Build a house. Do not build a floating platform.' } }).errorCode, 'BUILD_HEIGHT_UNVERIFIED');
  }
});
test('survival is not subjected to creative-only edit preflight', () => {
  assert.equal(creativeEditPreflight(bot('survival'), { placeTargets: [{ block: 'oak_planks', facing: 'north', x: -6, y: 94, z: 18 }] }, { project }), null);
});
test('slab top/bottom settings map to type in both edit validation and saved verification', () => {
  for (const half of ['top', 'bottom']) {
    const cell = { x: 0, y: 79, z: 0, block: 'oak_slab', half };
    assert.deepEqual(editProperties(cell), { type: half });
    assert.equal(creativeEditPreflight(bot(1), { placeTargets: [cell] }), null);
    const saved = { components: [{ id: 'slab', kind: 'edit', data: { placeTargets: [cell] } }] };
    assert.deepEqual(projectTargets(saved).get('0,79,0').properties, { type: half });
  }
});

test('every catalog potted plant has real configuration items; both azalea variants use native insertion', async () => {
  const registry = require('minecraft-data')('26.1');
  for (const name of Object.keys(registry.blocksByName).filter(n => n.startsWith('potted_'))) {
    for (const item of Object.keys(extraMaterials(name))) assert.ok(registry.itemsByName[item], `${name}: missing ${item}`);
  }
  for (const [name, itemName] of [['potted_azalea_bush', 'azalea'], ['potted_flowering_azalea_bush', 'flowering_azalea']]) {
    const pos = new Vec3(0, 80, 0); let current = 'flower_pot';
    const item = { name: itemName, count: 1 };
    const b = { game: { gameMode: 'creative' }, inventory: { items: () => [item] },
      blockAt: () => ({ name: current, position: pos }), async equip(held) { this.heldItem = held; },
      async _genericPlace() { assert.equal(this.heldItem.name, itemName); current = name; } };
    await finishPlacement(b, pos, { block: name }); assert.equal(current, name);
  }
});
