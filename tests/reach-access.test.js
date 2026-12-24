'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { Vec3 } = require('vec3');
const { ReachMap } = require('../src/bot/reach-map');
const { AccessLearner } = require('../src/memory/access-learner');
const { clearBody, flyTo, setReachBounds, currentReachMap, reachBuildTarget } = require('../src/bot/creative');

const clearSegment = (bot, a, b) => clearBody(bot, a.plus(b).scaled(0.5)) && clearBody(bot, b);

test('a carpeted low corridor is reachable without increasing the grid size or ignoring collisions',()=>{
 const bot={entity:{position:new Vec3(0.5,1.0625,0.5)},game:{gameMode:'creative'},blockAt:p=>{
  const at=p.floored(),wall=at.z!==0||at.x<0||at.x>6||at.y<=0||at.y>=3,carpet=!wall&&at.y===1;
  return{name:wall?'stone':carpet?'red_carpet':'air',position:at,boundingBox:wall?'block':'empty',shapes:wall?[[0,0,0,1,1,1]]:carpet?[[0,0,0,1,0.0625,1]]:[]};
 }};
 const map=new ReachMap(bot,{minX:0,maxX:6,minY:1,maxY:2,minZ:0,maxZ:0},{clearBody,clearSegment}).flood(bot.entity.position);
 assert.equal(map.size,28);
 const i=map.index(new Vec3(6.5,1,0.5));assert.ok(map.dist[i]>=0);
 assert.equal(map.point(i).y,1.0625);
 for(const p of map.route(i,bot.entity.position))assert.equal(clearBody(bot,p),true);
});

// A flat floor at y=0 with a walled 5x5 room around (5,1,5), 3 blocks high and roofed.
function world({ door = null } = {}) {
  const bot = new EventEmitter();
  const overrides = new Map();
  const solid = (x, y, z) => y <= 0 || (x >= 3 && x <= 7 && z >= 3 && z <= 7 && y <= 4 &&
    (x === 3 || x === 7 || z === 3 || z === 7 || y === 4));
  const block = position => {
    const p = position.floored(), key = `${p.x},${p.y},${p.z}`;
    if (overrides.has(key)) return { ...overrides.get(key), position: p };
    const full = solid(p.x, p.y, p.z);
    return { name: full ? 'spruce_planks' : 'air', position: p, boundingBox: full ? 'block' : 'empty',
      shapes: full ? [[0, 0, 0, 1, 1, 1]] : [], getProperties: () => ({}) };
  };
  if (door) {
    for (const y of [1, 2]) {
      const state = { open: false };
      const make = () => ({ name: 'spruce_door', boundingBox: 'block', shapes: state.open ? [[0, 0, 0, 1, 1, 0.1875]] : [[0, 0, 0, 0.1875, 1, 1]],
        getProperties: () => ({ open: state.open }) });
      overrides.set(`${door.x},${y},${door.z}`, make());
      overrides.get(`${door.x},${y},${door.z}`).state = state;
      overrides.get(`${door.x},${y},${door.z}`).make = make;
    }
  }
  const clicks = [];
  bot.blockAt = block;
  bot.world = { getBlock: block, raycast: () => null };
  bot.game = { gameMode: 'creative', dimension: 'overworld', minY: 0, height: 64 };
  bot.entity = { position: new Vec3(1.5, 1, 5.5), velocity: new Vec3(0, 0, 0), eyeHeight: 1.62 };
  bot.creative = { startFlying() {}, stopFlying() {}, async setInventorySlot() {} };
  bot.clearControlStates = () => {};
  bot.activateBlock = async target => {
    clicks.push(`${target.position}`);
    const open = !target.getProperties().open;
    for (const y of [1, 2]) {
      const entry = overrides.get(`${target.position.x},${y},${target.position.z}`);
      entry.state.open = open;
      Object.assign(entry, entry.make());
    }
  };
  return { bot, clicks };
}
const bounds = { minX: 0, minY: 0, minZ: 0, maxX: 12, maxY: 8, maxZ: 12 };

test('flood map separates a sealed room from open space', () => {
  const { bot } = world();
  const map = new ReachMap(bot, bounds, { clearBody, clearSegment }).flood(bot.entity.position);
  assert.ok(map.contains(new Vec3(10.5, 1, 10.5)));
  assert.equal(map.contains(new Vec3(5.5, 1, 5.5)), false);
  assert.equal(map.escaped, true);
  const stand = map.findStand(new Vec3(9, 1, 9), () => true);
  assert.ok(stand);
  assert.ok(map.route(stand.index, bot.entity.position).length >= 1);
});

test('flight enters a room through its own wooden door and closes it behind itself', async () => {
  const { bot, clicks } = world({ door: { x: 3, z: 5 } });
  setReachBounds(bot, bounds, { doors: new Set(['3,1,5', '3,2,5']) });
  const map = currentReachMap(bot);
  const inside = new Vec3(5.5, 1, 5.5);
  assert.ok(map.contains(inside));
  await flyTo(bot, inside, { route: map.route(map.index(inside), bot.entity.position), timeoutMs: 8000 });
  assert.ok(bot.entity.position.distanceTo(inside) < 0.1);
  assert.equal(clicks.length, 2, 'opened once, closed once');
  assert.equal(bot.blockAt(new Vec3(3, 1, 5)).getProperties().open, false);
});

test('a door that is not part of the build is never opened', () => {
  const { bot } = world({ door: { x: 3, z: 5 } });
  setReachBounds(bot, bounds, { doors: new Set() });
  assert.equal(currentReachMap(bot).contains(new Vec3(5.5, 1, 5.5)), false);
});

test('reach surveys stop at a deadline and honor a cancelled task', () => {
  const { bot } = world();
  const map = () => new ReachMap(bot, bounds, { clearBody, clearSegment });
  assert.throws(() => map().flood(bot.entity.position, { deadlineAt: Date.now() - 1 }), { code: 'FLIGHT_TIMEOUT' });
  const control = new AbortController(); control.abort();
  assert.throws(() => map().flood(bot.entity.position, { abortSignal: control.signal }), { code: 'CANCELLED' });
});

test('a cached reach route cannot reset a caller deadline into a four-second flight', async () => {
  const { bot } = world();
  setReachBounds(bot, bounds);
  currentReachMap(bot); // Exclude flood cost; the regression was the flight budget.
  const started = Date.now();
  await assert.rejects(reachBuildTarget(bot, new Vec3(11, 1, 10), { timeoutMs: 60 }),
    err => ['FLIGHT_TIMEOUT', 'BUILD_UNREACHABLE'].includes(err.code));
  assert.ok(Date.now() - started < 800, 'the route must share the short caller budget across retries');
  assert.ok(bot.entity.position.distanceTo(new Vec3(11.5, 1, 10.5)) > 2, 'no late flight to the far target');
});

test('access learner prefers what has worked and persists it', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'access-')), 'brain.json');
  const learner = new AccessLearner(file), target = new Vec3(0, 10, 0), step = { block: 'spruce_stairs', properties: { facing: 'north' } };
  const good = new Vec3(0.5, 11, 2.5), bad = new Vec3(0.5, 8, 2.5);
  for (let i = 0; i < 200; i++) {
    learner.record(step, target, good, true, 10);
    learner.record(step, target, bad, false, 10);
  }
  const score = learner.scorer(step, target);
  assert.ok(score(good, 0, 0, 10) < score(bad, 0, 0, 10));
  assert.equal(learner.save(), true);
  const reloaded = new AccessLearner(file);
  assert.equal(reloaded.samples, 400);
  assert.ok(reloaded.scorer(step, target)(good, 0, 0, 10) < reloaded.scorer(step, target)(bad, 0, 0, 10));
});

test('a failing cell is remembered only while its surroundings are unchanged', () => {
  const learner = new AccessLearner(null), target = new Vec3(1, 1, 1);
  const blocks = new Map();
  const bot = { blockAt: p => ({ name: blocks.get(`${p}`) || 'air' }) };
  for (let i = 0; i < 3; i++) learner.noteFailure(bot, 'project', target);
  assert.equal(learner.isHopeless(bot, 'project', target), true);
  blocks.set(`${target.offset(1, 0, 0)}`, 'stone');
  assert.equal(learner.isHopeless(bot, 'project', target), false);
});

test('a damaged memory file starts fresh', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'access-')), 'brain.json');
  fs.writeFileSync(file, '{not json');
  assert.equal(new AccessLearner(file).samples, 0);
});

test('unremoved temporary supports are remembered across restarts', t => {
  const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
  const { AccessLearner } = require('../src/memory/access-learner');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'strays-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'access-brain.json'), at = { x: 39, y: 94, z: 37 };
  const first = new AccessLearner(file);
  first.addStray('site', at);
  first.addStray('site', at);
  first.save();
  const next = new AccessLearner(file);
  assert.equal(next.straysFor('site').length, 1);
  next.clearStray('site', at);
  assert.equal(next.straysFor('site').length, 0);
});

test('opened hatches persist across restarts and hopeless cells rank below sealed cells', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hatches-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const dbPath = path.join(dir, 'memory.db');
  const brainPath = path.join(dir, 'access-brain.json');
  const first = new AccessLearner(brainPath);
  first.addHatch('::overworld:hatch_test:0,0,0', '3,1,5');
  first.addHatch('::overworld:hatch_test:0,0,0', '3,1,5');
  assert.equal(first.save(), true);
  const reloaded = new AccessLearner(brainPath);
  assert.deepEqual(reloaded.hatchesFor('::overworld:hatch_test:0,0,0'), ['3,1,5']);
  reloaded.clearHatch('::overworld:hatch_test:0,0,0', '3,1,5');
  assert.deepEqual(reloaded.hatchesFor('::overworld:hatch_test:0,0,0'), []);

  // Oldest timestamp eviction when exceeding MAX_CELLS (5000).
  const evict = new AccessLearner(null);
  evict.cells['newer'] = { fails: 3, print: 1, at: 2000 };
  evict.cells['oldest'] = { fails: 3, print: 2, at: 1000 };
  for (let i = 0; i < 4998; i++) evict.cells[`fill_${i}`] = { fails: 1, print: i, at: 3000 + i };
  evict.noteFailure({ blockAt: () => ({ name: 'air' }) }, 'scope', new Vec3(9, 9, 9));
  assert.equal('oldest' in evict.cells, false, 'Oldest cell by timestamp should be evicted first');
  assert.equal('newer' in evict.cells, true);

  // Separate ranks in createAccessPlanner: hopeless=3 (reachable), sealed=4 (no stand), restore-last=5.
  const { createAccessPlanner } = require('../src/planning/access-planner');
  const { sharedLearner } = require('../src/memory/access-learner');
  const shared = sharedLearner(brainPath);
  const scope = '::overworld:rank_test:0,0,0';
  shared.addHatch(scope, '1,1,1');
  const { bot } = world();
  shared.noteFailure(bot, scope, new Vec3(10, 1, 10));
  shared.noteFailure(bot, scope, new Vec3(10, 1, 10));
  shared.noteFailure(bot, scope, new Vec3(10, 1, 10));
  const planner = createAccessPlanner(bot, {
    start: new Vec3(0, 0, 0),
    blueprint: { name: 'rank_test', blocks: [{ dx: 1, dy: 1, dz: 1, block: 'stone' }, { dx: 12, dy: 8, dz: 12, block: 'stone' }] },
    config: { storage: { sqliteDbPath: dbPath }, minecraft: { host: '', port: '' } },
    memoryManager: null,
    enabled: true,
    setReachBounds,
    invalidateReachMap: () => {},
    currentReachMap,
    canStandReach: (_view, _pos, target) => target.x !== 5,
    logger: null,
  });
  assert.equal(planner.assess(new Vec3(1, 1, 1), { block: 'stone' }, null, '1,1,1').rank, 5);
  assert.equal(planner.assess(new Vec3(5, 1, 5), { block: 'stone' }, null, '5,1,5').rank, 4);
  assert.equal(planner.assess(new Vec3(10, 1, 10), { block: 'stone' }, null, '10,1,10').rank, 3);
  assert.equal(planner.assess(new Vec3(9, 1, 9), { block: 'stone' }, null, '9,1,9').rank, 0);
  // Placed clears persisted hatch key.
  planner.placed({ dx: 1, dy: 1, dz: 1, block: 'stone' }, new Vec3(1, 1, 1));
  assert.deepEqual(shared.hatchesFor(scope), []);
});
