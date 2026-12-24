'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { verifyProject } = require('../src/planning/construction-verifier');

function fixture() {
  const blocks = [], world = new Map();
  for (let x = 0; x < 5; x++) for (let z = 0; z < 5; z++) { blocks.push({ dx: x, dy: 0, dz: z, block: 'stone' }); world.set(`${x},0,${z}`, { name: 'stone' }); }
  blocks.push({ dx: 0, dy: 3, dz: 0, block: 'stone' }); world.set('0,3,0', { name: 'stone' });
  const project = { instruction: 'Furnish room with 1 crafting_table, 1 chest and 1 bed.', components: [{ id: 'room', kind: 'blueprint', complete: true,
    data: { origin: { x: 0, y: 0, z: 0 }, blueprint: { name: 'room', template: 'custom', dimensions: { width: 5, height: 4, length: 5 }, blocks } } }] };
  const bot = { blockAt(p) { const b = world.get(`${p.x},${p.y},${p.z}`) || { name: 'air' };
    return { ...b, position: p, boundingBox: b.name === 'air' ? 'empty' : 'block', getProperties: () => b.props || {} }; } };
  return { bot, world, project };
}
test('complete geometry lists every missing furnishing rather than reporting structural failure', () => {
  const f = fixture(), v = verifyProject(f.project, f.bot);
  assert.equal(v.complete, false); assert.equal(v.geometryComplete, true); assert.equal(v.missingCount, 0);
  assert.deepEqual(v.missingFixtures, ['crafting_table', 'chest', 'bed'].map(item => ({ item, required: 1, verified: 0, remaining: 1 })));
});
test('furniture is counted from live supported blocks, with a bed head excluded from quantities', () => {
  const f = fixture(); f.project.instruction = 'Furnish room with 1 crafting_table, 1 chest and 2 beds.';
  f.world.set('1,1,1', { name: 'crafting_table' }); f.world.set('2,1,1', { name: 'chest' });
  f.world.set('3,1,1', { name: 'red_bed', props: { part: 'foot', facing: 'south' } });
  f.world.set('3,1,2', { name: 'red_bed', props: { part: 'head', facing: 'south' } });
  let v = verifyProject(f.project, f.bot); assert.equal(v.complete, false);
  assert.deepEqual(v.missingFixtures, [{ item: 'bed', required: 2, verified: 1, remaining: 1 }]);
  f.project.instruction = 'Furnish room with 1 crafting_table, 1 chest and 1 bed.';
  v = verifyProject(f.project, f.bot); assert.equal(v.complete, true); assert.deepEqual(v.missingFixtures, []);
});
test('excluded and preserved furnishings do not become new construction requirements', () => {
  const f = fixture(); f.project.instruction = 'Furnish room with a crafting table, but no chest or bed. Preserve existing furnaces.';
  assert.deepEqual(verifyProject(f.project, f.bot).missingFixtures.map(f => f.item), ['crafting_table']);
});
test('geometry mismatch remains the first blocker and does not claim a furnishing-only handoff', () => {
  const f = fixture(); f.world.delete('0,0,0'); const v = verifyProject(f.project, f.bot);
  assert.equal(v.geometryComplete, false); assert.equal(v.missingCount, 1); assert.deepEqual(v.missingFixtures, []);
});

test('three-digit furnishing quantities cannot truncate to zero and falsely complete', () => {
  const f = fixture(); f.project.instruction = 'Furnish room with 100 chests.';
  const v = verifyProject(f.project, f.bot); assert.equal(v.complete, false);
  assert.deepEqual(v.missingFixtures, [{ item: 'chest', required: 100, verified: 0, remaining: 100 }]);
});

test('checklist summaries retain furnishing guidance and honest creative inventory counts', async () => {
  const { createSystemTools } = require('../src/tools/system');
  const checklist = createSystemTools({ config: {} }).find(t => t.name === 'run_checklist');
  const missingFixtures = [{ item: 'chest', required: 1, verified: 0, remaining: 1 }];
  const result = await checklist.execute({ goal: 'finish room', steps: [{ tool: 'continue_project', args: {} }] }, {
    executeTool: async () => ({ ok: false, errorCode: 'PROJECT_NOT_VERIFIED', geometryComplete: true, missingFixtures,
      nextAction: 'Add missing fixtures', creativeProvisioned: true, provisionedCount: 0, craftedGain: 0,
      alreadyAvailable: true, totalInInventory: 64, source: 'creative_inventory' }),
  });
  const summary = result.stepResults[0];
  assert.deepEqual(summary.missingFixtures, missingFixtures); assert.equal(summary.geometryComplete, true);
  assert.equal(summary.nextAction, 'Add missing fixtures'); assert.equal(summary.craftedGain, 0);
  assert.equal(summary.provisionedCount, 0); assert.equal(summary.alreadyAvailable, true);
});
