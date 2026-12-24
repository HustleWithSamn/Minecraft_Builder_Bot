'use strict';
// Offline replay of a saved build against a world snapshot. Runs the real
// BlueprintEngine; only the server is simulated. No network, no game changes.
//   node scripts/simulate-build.js [snapshot.json] [maxBatches]
// SIM_LOG=1 prints engine logs. SIM_SAVE/SIM_RESUME=file save and continue a run.
// Limits: no walking physics (flight only), no server lag or rejection, and
// block states are applied from the blueprint (log axis follows the clicked face).
const fs = require('fs');
const { Vec3 } = require('vec3');

// Virtual clock: sleeping advances time instantly; real CPU time still counts.
const realNow = Date.now.bind(Date), realSetTimeout = global.setTimeout;
let skipped = 0;
Date.now = () => realNow() + skipped;
global.setTimeout = (fn, ms = 0, ...args) => {
  skipped += ms;
  return realSetTimeout(fn, 0, ...args);
};

const load = require('./project-snapshot-world');
const { BlueprintEngine } = require('../src/planning/blueprint-engine');
const { matchesBlock } = require('../src/builder/schematic-library');

function createSimulation(snapshotPath) {
  const snap = JSON.parse(fs.readFileSync(snapshotPath, 'utf8'));
  const component = snap.project.components.find(c => !c.supersededBy && c.data?.blueprint?.blocks?.length);
  const { blueprint, origin: o } = component.data;
  const origin = new Vec3(o.x, o.y, o.z);
  const bot = load(snap);
  const registry = bot.registry;
  const Block = require('prismarine-block')(registry);
  const baseGet = bot.world.getBlock;
  const overrides = new Map();
  const key = p => `${p.x},${p.y},${p.z}`;
  // Numeric-keyed cache so the harness does not dominate the run time.
  const seen = new Map();
  bot.world.getBlock = position => {
    const x = Math.floor(position.x), y = Math.floor(position.y), z = Math.floor(position.z);
    const id = ((x + 32768) * 65536 + (z + 32768)) * 4096 + (y + 2048);
    let block = seen.get(id);
    if (block === undefined) {
      const p = new Vec3(x, y, z);
      seen.set(id, block = overrides.has(key(p)) ? overrides.get(key(p)) : baseGet(p));
    }
    return block;
  };
  bot.blockAt = p => bot.world.getBlock(p);
  const planned = new Map(blueprint.blocks.map(c => [key(origin.offset(c.dx, c.dy, c.dz)), c]));
  const make = (name, props, pos) => {
    const block = Block.fromProperties(registry.blocksByName[name].id, props || {}, 0);
    block.position = pos.clone();
    return block;
  };
  const set = (pos, name, props) => {
    overrides.set(key(pos), make(name, props, pos));
    seen.clear();
  };
  const stats = { placed: 0, dug: 0, supports: 0, distance: 0 };
  let position = bot.entity.position;
  bot.entity = {
    eyeHeight: 1.62, velocity: new Vec3(0, 0, 0), yaw: 0, pitch: 0,
    get position() { return position; },
    set position(next) { stats.distance += position.distanceTo(next); position = next; },
  };
  const slots = new Array(46).fill(null);
  bot.inventory = { slots, items: () => slots.filter(Boolean) };
  bot.creative = {
    startFlying() {}, stopFlying() {},
    async setInventorySlot(slot, item) {
      slots[slot] = item ? { ...item, name: registry.items[item.type].name, slot } : null;
    },
  };
  bot.heldItem = null;
  bot.equip = async item => { bot.heldItem = item; };
  bot.look = async () => {};
  bot.setControlState = () => {};
  bot.clearControlStates = () => {};
  bot.activateBlock = async block => {
    const props = block.getProperties();
    const open = !(String(props.open) === 'true');
    set(block.position, block.name, { ...props, open });
    if (block.name.endsWith('_door')) {
      const other = block.position.offset(0, props.half === 'upper' ? -1 : 1, 0), half = bot.blockAt(other);
      if (half?.name === block.name) set(other, half.name, { ...half.getProperties(), open });
    }
  };
  bot.dig = async block => { stats.dug++; set(block.position, 'air', {}); };
  bot.placeBlock = async (reference, face) => {
    const pos = reference.position.plus(face), held = bot.heldItem?.name, cell = planned.get(key(pos));
    const occupant = bot.blockAt(pos);
    if (!occupant || !['air', 'cave_air', 'void_air', 'water'].includes(occupant.name)) throw new Error('occupied');
    if (!cell || (cell.item || cell.block) !== held) {
      stats.supports++;
      set(pos, held, {});
      return;
    }
    const props = { ...(cell.properties || {}) };
    if (props.axis) props.axis = face.x ? 'x' : face.y ? 'y' : 'z';
    set(pos, cell.block, props);
    stats.placed++;
    if (cell.block.endsWith('_door')) set(pos.offset(0, 1, 0), cell.block, { ...props, half: 'upper' });
    if (cell.block.endsWith('_bed')) {
      const d = { north: [0, -1], south: [0, 1], east: [1, 0], west: [-1, 0] }[props.facing];
      if (d) set(pos.offset(d[0], 0, d[1]), cell.block, { ...props, part: 'head' });
    }
  };
  // SIM_RESUME=file continues from a state written by SIM_SAVE=file.
  const save = file => fs.writeFileSync(file, JSON.stringify({ position: bot.entity.position,
    blocks: [...overrides.values()].map(b => [b.position.x, b.position.y, b.position.z, b.name, b.getProperties()]) }));
  if (process.env.SIM_RESUME) {
    const saved = JSON.parse(fs.readFileSync(process.env.SIM_RESUME, 'utf8'));
    for (const [x, y, z, name, props] of saved.blocks) set(new Vec3(x, y, z), name, props);
    // Resume where the bot was; the snapshot position may be walled in by now.
    bot.entity.position = new Vec3(saved.position.x, saved.position.y, saved.position.z);
  }
  const missing = () => blueprint.blocks.filter(c => !c.skipPlacement &&
    !matchesBlock(bot.blockAt(origin.offset(c.dx, c.dy, c.dz)), c, { placement: true }));
  return { bot, blueprint, origin, missing, save, stats, project: snap.project };
}

async function run(snapshotPath, maxBatches) {
  const sim = createSimulation(snapshotPath);
  const config = { safety: { placementReach: 3.9, maxNavigationDistance: 250, maxBuildBlocks: 100000,
    buildNavigationTimeoutMs: 4000, buildBatchDurationMs: 90000, allowBlockBreaking: true },
    // A throwaway access memory, so learning and cleanup carry across batches as they do live.
    storage: { sqliteDbPath: require('path').join(fs.mkdtempSync(require('path').join(require('os').tmpdir(), 'sim-brain-')), 'memory.db') } };
  const startMissing = sim.missing().length, started = Date.now();
  let idle = 0, batch = 0;
  console.log(`Snapshot: ${startMissing} of ${sim.blueprint.blocks.length} planned blocks missing.`);
  for (; batch < maxBatches && idle < 3; batch++) {
    const before = sim.missing();
    if (!before.length) break;
    const result = await BlueprintEngine.executeBlueprint(sim.bot, sim.origin,
      { ...sim.blueprint, blocks: before },
      { config, accessBlueprint: sim.blueprint, deadlineAt: Date.now() + 90000, registerStructure: false,
        logger: process.env.SIM_LOG ? { info: m => console.log('  i', m), warn: m => console.log('  w', m) } : undefined });
    if (process.env.SIM_LOG) {
      const sample = (result.failedSample || []).slice(0, 4).map(f => [f.block, String(f.pos), f.errorCode || f.reason]);
      console.log('  failed', JSON.stringify(sample));
    }
    const after = sim.missing().length;
    if (process.env.SIM_SAVE) sim.save(process.env.SIM_SAVE);
    idle = after < before.length ? 0 : idle + 1;
    console.log(`batch ${String(batch + 1).padStart(2)}: ${before.length} -> ${after} missing ` +
      `(${result.pauseReason || result.status}); ${Math.round((Date.now() - started) / 1000)}s simulated`);
  }
  const left = sim.missing();
  const byBlock = {};
  for (const cell of left) byBlock[cell.block] = (byBlock[cell.block] || 0) + 1;
  console.log(JSON.stringify({ startMissing, endMissing: left.length, batches: batch,
    simulatedSeconds: Math.round((Date.now() - started) / 1000), temporarySupports: sim.stats.supports,
    blocksDug: sim.stats.dug, remaining: byBlock }, null, 1));
  return sim;
}

module.exports = { createSimulation };

if (require.main === module) {
  const file = process.argv[2] || 'logs/medieval-project-world.json';
  run(file, Number(process.argv[3]) || 40).then(() => process.exit(0), err => { console.error(err); process.exit(1); });
}
