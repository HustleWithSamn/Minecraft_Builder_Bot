'use strict';

const path = require('path');
const { sharedLearner } = require('../memory/access-learner');

function supportMemory(bot, origin, blueprint, config) {
  const db = config?.storage?.sqliteDbPath;
  return {
    learner: sharedLearner(db ? path.join(path.dirname(db), 'access-brain.json') : null),
    project: `${config?.minecraft?.host || ''}:${config?.minecraft?.port || ''}:${bot.game?.dimension || 'overworld'}:${blueprint.name}:${origin.x},${origin.y},${origin.z}`,
  };
}

// Only recorded temporary cobblestone may be removed here. Never infer ownership
// from a block's material or its proximity to the project.
async function cleanupTemporarySupports(bot, origin, blueprint, { config, memoryManager, logger, abortSignal, deadlineAt } = {}) {
  const { learner, project } = supportMemory(bot, origin, blueprint, config);
  const strays = learner.straysFor(project);
  if (!strays.length || config?.safety?.allowBlockBreaking === false || typeof bot.dig !== 'function') return;
  const { reachBuildTarget, prepareCreativeBreak, invalidateReachMap } = require('../bot/creative');
  const { checkBlockBreakPermission } = require('../utils/safety');
  const key = p => `${p.x},${p.y},${p.z}`;
  const designed = new Set(blueprint.blocks.filter(c => c.block === 'cobblestone')
    .map(c => key(origin.offset(c.dx, c.dy, c.dz))));
  const permitted = block => checkBlockBreakPermission(bot, block, config, memoryManager,
    { allowedProtectionNames: [`build_${blueprint.name}_${origin.x}_${origin.y}_${origin.z}`.toLowerCase()] }).allowed;
  try {
    for (const position of strays) {
      if (abortSignal?.aborted) throw Object.assign(new Error('Support cleanup cancelled.'), { code: 'CANCELLED' });
      if (deadlineAt && Date.now() + 1000 >= deadlineAt) return;
      const block = bot.blockAt(position);
      if (!block) continue;
      if (block.name !== 'cobblestone' || designed.has(key(position))) { learner.clearStray(project, position); continue; }
      if (!permitted(block)) continue;
      try {
        await reachBuildTarget(bot, position, { config, abortSignal, deadlineAt, timeoutMs: 4000 });
        const live = bot.blockAt(position);
        if (live?.name !== 'cobblestone' || !permitted(live)) continue;
        await prepareCreativeBreak(bot);
        if (abortSignal?.aborted) throw Object.assign(new Error('Support cleanup cancelled.'), { code: 'CANCELLED' });
        await bot.dig(live);
        const after = bot.blockAt(position);
        if (after && after.name !== 'cobblestone') learner.clearStray(project, position);
        invalidateReachMap(bot);
      } catch (err) {
        if (err.code === 'CANCELLED') throw err;
        logger?.warn?.(`Temporary support at ${position} remains on the cleanup list (${err.code || err.message}).`);
      }
    }
  } finally { learner.save(); }
}

module.exports = { supportMemory, cleanupTemporarySupports };
