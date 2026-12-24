'use strict';

// Glue between the build engine, the reach map and the learned access memory.
// When the bot has no real world model (unit mocks, survival) every method is a
// no-op and the engine behaves as before.
const path = require('path');
const { placementGoal } = require('../builder/autobuild-policy');
const { sharedLearner } = require('../memory/access-learner');
const { AIR } = require('../builder/schematic-library');

const hatches = new WeakMap(); // bot -> project -> Set of cell keys to restore last
function prepareReachBounds(bot,start,blueprint,setReachBounds,invalidateReachMap){
  const max=axis=>blueprint.blocks.reduce((n,c)=>Math.max(n,c[`d${axis}`]),0);
  const doors=new Set(blueprint.blocks.filter(c=>/_door$/.test(c.block)&&c.block!=='iron_door').map(c=>`${start.x+c.dx},${start.y+c.dy},${start.z+c.dz}`));
  setReachBounds(bot,{minX:start.x-6,maxX:start.x+max('x')+6,minY:start.y-3,maxY:start.y+max('y')+7,minZ:start.z-6,maxZ:start.z+max('z')+6},{doors});
  invalidateReachMap(bot);
}

function createAccessPlanner(bot, { start, blueprint, config, memoryManager, enabled, setReachBounds,
  invalidateReachMap, currentReachMap, canStandReach, logger }) {
  const usable = Boolean(enabled && bot.world?.raycast && bot.world?.getBlock && bot.creative?.startFlying &&
    bot.entity?.position && blueprint?.blocks?.length);
  if (!usable) {
    return { enabled: false, assess: () => null, scorer: () => null, orphans: () => [], changed() {},
      openHatch: async () => false, addStrays() {}, cleanStrays: async () => {}, placed() {}, failed() {}, rejected() {}, save() {} };
  }
  prepareReachBounds(bot,start,blueprint,setReachBounds,invalidateReachMap);

  const db = config?.storage?.sqliteDbPath;
  const learner = sharedLearner(db ? path.join(path.dirname(db), 'access-brain.json') : null);
  const project = `${config?.minecraft?.host || ''}:${config?.minecraft?.port || ''}:${bot.game?.dimension || 'overworld'}:${blueprint.name}:${start.x},${start.y},${start.z}`;
  if (!hatches.has(bot)) hatches.set(bot, new Map());
  if (!hatches.get(bot).has(project)) hatches.get(bot).set(project, new Set());
  const restoreLast = hatches.get(bot).get(project);
  // Hydrate persisted restore-last hatch keys so a restart mid-hatch cannot
  // immediately reseal the bot out before finishing interior targets.
  for (const savedKey of learner.hatchesFor(project)) restoreLast.add(savedKey);
  const cellKey = cell => `${cell.dx},${cell.dy},${cell.dz}`;
  // Visibility answers are reused until the map is rebuilt or the world changes.
  let answers = new Map(), answeredFor = null;

  const acceptFor = (view, pos, cell, reference) => {
    const goal = placementGoal(view, pos, cell.properties || {}, cell.block);
    return position => canStandReach(view, position, pos, { ...(reference || {}), placementGoal: goal, config });
  };

  return {
    enabled: true,
    learner,
    /** null when unknown; otherwise the lowest rank this cell may take and its travel distance.
     *  Ranks: 0 reachable fresh, 3 reachable but repeatedly failing (hopeless), 4 truly sealed, 5 restore-last hatch. */
    assess(pos, cell, reference, key) {
      if (restoreLast.has(key)) return { rank: 5, pathLength: null };
      const map = currentReachMap(bot, pos);
      if (!map) return null;
      if (map !== answeredFor) { answers = new Map(); answeredFor = map; }
      let answer = answers.get(key);
      if (!answer) {
        const stand = map.findStand(pos, acceptFor(bot, pos, cell, reference), { score: learner.scorer(cell, pos) });
        if (!stand) answer = { rank: 4, pathLength: null };
        else answer = { rank: learner.isHopeless(bot, project, pos) ? 3 : 0, pathLength: stand.pathLength };
        answers.set(key, answer);
      }
      return answer;
    },
    scorer: (step, pos) => learner.scorer(step, pos),
    /** Pending cells with nothing legal to click yet, lowest and nearest first. */
    orphans(pending, findReferenceBlock) {
      return pending.filter(({ step }) => !restoreLast.has(cellKey(step)) &&
        AIR.has(bot.blockAt(start.offset(step.dx, step.dy, step.dz))?.name) &&
        !findReferenceBlock(bot, start.offset(step.dx, step.dy, step.dz), step.properties, step.block))
        .sort((a, b) => a.step.dy - b.step.dy ||
          bot.entity.position.distanceSquared(start.offset(a.step.dx, a.step.dy, a.step.dz)) -
          bot.entity.position.distanceSquared(start.offset(b.step.dx, b.step.dy, b.step.dz)));
    },
    changed() { invalidateReachMap(bot); },
    addStrays(positions) { for (const position of positions) learner.addStray(project, position); },
    /** Remove temporary cobblestone that an earlier batch could not reach. */
    async cleanStrays({ abortSignal, deadline }) {
      return require('./temporary-support-memory').cleanupTemporarySupports(bot, start, blueprint,
        { config, memoryManager, logger, abortSignal, deadlineAt: deadline });
    },
    async openHatch(pos, step, { abortSignal, deadline, pending }) {
      const map = currentReachMap(bot, pos);
      if (!map) return false;
      const reference = require('./blueprint-engine').findReferenceBlock(bot, pos, step.properties, step.block);
      // Only a truly unreachable cell justifies breaking anything. A cell that is
      // merely remembered as failing already has a position and needs no hatch.
      if (map.findStand(pos, acceptFor(bot, pos, step, reference))) return false;
      const opened = await require('./build-access').openSealedAccess(bot, { origin: start, blueprint }, pos, map,
        view => acceptFor(view, pos, step, reference),
        { config, memoryManager, logger, abortSignal, deadlineAt: deadline,
          allowedProtectionNames: [`build_${blueprint.name}_${start.x}_${start.y}_${start.z}`.toLowerCase()] });
      invalidateReachMap(bot);
      if (!opened) return false;
      for (const cell of opened) {
        const k = cellKey(cell);
        restoreLast.add(k);
        learner.addHatch(project, k);
        if (!pending.some(entry => cellKey(entry.step) === k)) pending.push({ step: cell, deferredOnce: false });
      }
      learner.save();
      return true;
    },
    placed(step, pos) {
      const k = cellKey(step);
      restoreLast.delete(k);
      learner.clearHatch(project, k);
      learner.noteSuccess(project, pos);
      const stand = bot._lastBuildStand;
      if (stand?.target.equals(pos)) learner.record(step, pos, stand.position, true, stand.pathLength);
      // Only answers near the new block can have changed enough to matter.
      for (const key of answers.keys()) {
        const [x, y, z] = key.split(',').map(Number);
        if (Math.abs(x - step.dx) <= 4 && Math.abs(y - step.dy) <= 4 && Math.abs(z - step.dz) <= 4) answers.delete(key);
      }
    },
    failed(pos) { learner.noteFailure(bot, project, pos); },
    rejected(step, pos) {
      const stand = bot._lastBuildStand;
      if (stand?.target.equals(pos)) learner.record(step, pos, stand.position, false, stand.pathLength);
      learner.noteFailure(bot, project, pos);
    },
    save() { learner.save(); },
  };
}

module.exports = { createAccessPlanner, prepareReachBounds };
