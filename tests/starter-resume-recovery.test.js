'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { Vec3 } = require('vec3');
const { reconcileProject, activeComponents, selectNextComponent } = require('../src/memory/project-state');
const { projectTargets } = require('../src/planning/construction-verifier');

const edit = (id, y, errorCode, x = -6) => ({ id, kind: 'edit', complete: false,
  data: { placeTargets: [{ x, y, z: 18, block: 'oak_planks' }] }, result: { errorCode } });
test('invalid floating edit is replaced by a corrected same-material column, preserving original audit data', () => {
  const bad = edit('old', 94, 'INVALID_BUILD_BLOCK_STATES'), fixed = edit('corrected', 80);
  const project = { components: [bad, fixed] };
  reconcileProject(project);
  assert.equal(bad.supersededBy, 'corrected'); assert.equal(bad.data.placeTargets[0].y, 94);
  assert.deepEqual(activeComponents(project).map(c => c.id), ['corrected']);
  assert.equal(selectNextComponent(project, { activeComponentId: 'old' }).id, 'corrected');
});
test('unrelated edits and clearing cannot erase an invalid saved design from pending work', () => {
  const bad = edit('old', 94, 'INVALID_BUILD_BLOCK_STATES');
  const project = { components: [bad, edit('elsewhere', 80, null, 40), { id: 'clear', kind: 'clear', complete: true, data: { bounds: { minX: 0, maxX: 0, minY: 0, maxY: 0, minZ: 0, maxZ: 0 } } }] };
  reconcileProject(project); assert.equal(bad.supersededBy, undefined);
});

test('furnishing a saved room with a bed replaces source air at both halves and requires the real head', () => {
  const project = { components: [
    { id: 'room', kind: 'schematic', data: { origin: { x: 0, y: 80, z: 0 }, blueprint: { blocks: [], air: [{ dx: 1, dy: 0, dz: 1 }, { dx: 2, dy: 0, dz: 1 }] } } },
    { id: 'bed', kind: 'edit', data: { placeTargets: [{ x: 1, y: 80, z: 1, block: 'red_bed', facing: 'east' }] } },
  ] };
  const targets = projectTargets(project);
  assert.equal(targets.get('1,80,1').componentId, 'bed');
  assert.equal(targets.get('1,80,1').properties.part, 'foot');
  assert.equal(targets.get('2,80,1').clear, undefined);
  assert.deepEqual(targets.get('2,80,1').properties, { facing: 'east', part: 'head' });
});
test('creative edit approach forwards collision-aware walking recovery and its original deadline', async t => {
  const creative = require('../src/bot/creative'); let received;
  t.mock.method(creative, 'reachBuildTarget', async (_bot, _pos, options) => { received = options; });
  const modulePath = require.resolve('../src/planning/structure-edit-modes'); const cached = require.cache[modulePath]; delete require.cache[modulePath];
  try {
    const { moveForEditPlacementCreative } = require(modulePath);
    const target = new Vec3(0, 80, 0), ref = { referenceBlock: { name: 'stone', position: target.offset(0, -1, 0) }, faceVector: new Vec3(0, 1, 0) };
    const deadline = Date.now() + 30000;
    await moveForEditPlacementCreative({ entity: { position: new Vec3(0, 80, 2) }, blockAt: () => ref.referenceBlock, world: { getBlock: () => ref.referenceBlock, raycast: () => null } }, target, ref, 1, { config: {}, deadline, step: { block: 'oak_planks' } });
    assert.equal(received.walkingTimeoutMs, 20000); assert.equal(received.deadlineAt, deadline);
    assert.ok(received.placementGoal); assert.equal(received.timeoutMs, 4000);
  } finally { if (cached) require.cache[modulePath] = cached; else delete require.cache[modulePath]; }
});

test('saved edit access recovery uses original geometry, preserves incomplete status and refuses unrelated failures', async t => {
  const access = require('../src/planning/build-access'); let calls = 0;
  const data = { origin: { x: -6, y: 79, z: 18 }, blueprint: { name: 'cabin', blocks: [], dimensions: { width: 7, height: 7, length: 9 } } };
  t.mock.method(access, 'ensureBuildAccess', async (_bot, source, options) => {
    calls++; assert.equal(source, data); assert.equal(options.forceExit, true);
    assert.ok(options.allowedProtectionNames.includes('build_cabin_-6_79_18')); return { ok: true, changed: 2 };
  });
  const { recoverSavedEditAccess } = require('../src/planning/project-runner');
  const bot = { game: { gameMode: 'creative' }, entity: { position: new Vec3(-10, 87, 17) } };
  const context = { project: { components: [{ data }] } };
  const blocked = { ok: false, complete: false, remainingBlocks: 5, failedSample: [{ x: -3, y: 81, z: 19, reason: 'No loaded collision-free flight route' }] };
  const recovered = await recoverSavedEditAccess(bot, blocked, context);
  assert.equal(recovered.pauseReason, 'BUILD_ACCESS_RECOVERED'); assert.equal(recovered.complete, false);
  assert.equal(recovered.remainingBlocks, 5); assert.equal(recovered.clearedCount, 2);
  await recoverSavedEditAccess(bot, { ...blocked, failedSample: [{ reason: 'Protected container' }] }, context);
  const controller = new AbortController(); controller.abort();
  await recoverSavedEditAccess(bot, blocked, { ...context, abortSignal: controller.signal }); assert.equal(calls, 1);
});
