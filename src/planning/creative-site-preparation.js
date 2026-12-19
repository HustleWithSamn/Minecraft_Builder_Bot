'use strict';

const crypto = require('crypto');
const { Vec3 } = require('vec3');
const { flyNear, isCreative } = require('../bot/creative');
const { loadSchematic } = require('../builder/schematic-library');
const { findBuildSites } = require('./build-site-planner');
const { BlueprintEngine, isNaturalSiteObstacle, isReplaceableGroundCover } = require('./blueprint-engine');
const { isNaturalTerrainBlock } = require('../utils/safety');
const { clearCreativeTargets } = require('./creative-clear');

const AIR = new Set(['air', 'cave_air', 'void_air']);
const natural = block => block.name !== 'cobblestone' && (isNaturalSiteObstacle(block) || isNaturalTerrainBlock(block.name));

async function prepareCreativeSite({ filename }, { bot, task, abortSignal }, { config, memoryManager, logger }) {
  if (!isCreative(bot)) return { ok: false, errorCode: 'CREATIVE_REQUIRED', error: 'Site preparation requires creative mode.' };
  if (!task) return { ok: false, errorCode: 'TASK_REQUIRED', error: 'Site preparation needs a task to preserve its footprint.' };
  if (task.progress?.resumeExistingProject && task.progress.projectId) return { ok: false, errorCode: 'PROJECT_SITE_LOCKED', error: 'Resume the saved construction with continue_project; site preparation must not restart around an existing build.' };
  const blueprint = await loadSchematic(filename, bot.version), dims = blueprint.dimensions;
  task.progress ||= {};
  const state = task.progress.creativeSitePreparation ||= { filename, direction: crypto.randomInt(4), hops: 0 };
  if (state.filename !== filename) return { ok: false, errorCode: 'SITE_PREPARATION_LOCKED', error: 'Resume preparation for the same schematic.' };
  const persist = () => { if (task.id && task.status) memoryManager?.saveTask?.(task); };
  const pending = detail => { persist(); return { ok: true, complete: false, status: 'in_progress', phase: state.site ? 'flatten' : 'scout', detail, direction: ['east', 'south', 'west', 'north'][state.direction] }; };
  if (abortSignal?.aborted) return { ok: false, errorCode: 'CANCELLED' };
  if (!state.site) {
    if (state.hops >= 8) return { ok: false, errorCode: 'CREATIVE_SITE_UNAVAILABLE', error: 'Scouted eight short flight legs without a loaded, unprotected natural footprint. Existing builds were preserved.' };
    const [dx, dz] = [[1, 0], [0, 1], [-1, 0], [0, -1]][state.direction];
    const pos = bot.entity.position;
    const destination = pos.offset(dx * 16, state.hops === 0 ? 8 : 0, dz * 16);
    try {
      await flyNear(bot, destination, { range: 6, abortSignal, timeoutMs: 15000, maxDistance: 40 });
    } catch (err) {
      if (abortSignal?.aborted) return { ok: false, errorCode: 'CANCELLED' };
      state.direction = (state.direction + 1) % 4; state.hops++; return pending(`Flight leg blocked (${err.code}); trying another axis.`);
    }
    state.hops++;
    // Give the server a chance to send terrain newly exposed by flight.
    await new Promise(resolve => setTimeout(resolve, 500));
    const center = bot.entity.position;
    const survey = await findBuildSites(bot, { ...dims, centerX: Math.floor(center.x), centerY: Math.floor(center.y), centerZ: Math.floor(center.z),
      radius: 32, memoryManager, abortSignal, excludedSites: task.progress.creativeSchematic?.rejectedSites || [] });
    if (!survey.ok) return survey;
    state.site = survey.sites[0]; persist();
    if (!state.site) return pending('No safe loaded footprint on this leg; continuing along the selected axis.');
  }
  const site = state.site, origin = new Vec3(site.originX, site.originY, site.originZ);
  const clear = [], fill = [];
  // Preflight the entire footprint before changing anything in this batch.
  for (let x = 0; x < dims.width; x++) for (let z = 0; z < dims.length; z++) {
    for (let y = 0; y < dims.height; y++) {
      const p = origin.offset(x, y, z), block = bot.blockAt(p);
      if (!block) return { ok: false, errorCode: 'SITE_UNLOADED', error: 'Preparation footprint unloaded. No new batch started.' };
      if (memoryManager?.isProtectedPosition(p, bot.game.dimension).protected || (!AIR.has(block.name) && !natural(block))) {
        return { ok: false, errorCode: 'SITE_STRUCTURE_CONFLICT', error: `Preserved existing/protected block ${block.name} at ${p}. Preparation paused.` };
      }
      if (!AIR.has(block.name)) clear.push(p);
    }
    for (let depth = 1; depth <= 32; depth++) {
      const p = origin.offset(x, -depth, z), block = bot.blockAt(p);
      if (!block) return { ok: false, errorCode: 'SITE_UNLOADED', error: 'Foundation terrain is unloaded.' };
      if (memoryManager?.isProtectedPosition(p, bot.game.dimension).protected || (!AIR.has(block.name) && !natural(block))) return { ok: false, errorCode: 'SITE_STRUCTURE_CONFLICT', error: 'Protected, artificial or hazardous foundation preserved.' };
      const cover = isReplaceableGroundCover(block);
      if (cover && (depth === 1 || state.supportColumns)) clear.push(p);
      if (!AIR.has(block.name) && !cover) break;
      if (depth === 32) return { ok: false, errorCode: 'SITE_FOUNDATION_TOO_DEEP', error: 'Natural foundation is more than 32 blocks below the chosen floor.' };
      // Build the level top surface from existing edges. Descending into every
      // narrow underground column caused long flight waits with zero placement.
      if (depth === 1 || state.supportColumns) fill.push({ dx: x, dy: -depth, dz: z, block: 'dirt' });
    }
  }
  if (clear.length) {
    const result = await clearCreativeTargets(bot, clear.sort((a, b) => b.y - a.y), { config, memoryManager, logger, abortSignal,
      maxBlocks: config.safety.projectBatchPlacements || 512, durationMs: config.safety.creativeClearBatchDurationMs, canBreak: block => ({ allowed: natural(block), reason: 'Preserve artificial blocks' }) });
    if (!result.ok) return result;
    state.clearedCount = (state.clearedCount || 0) + result.clearedCount;
    return { ...pending('Clearing natural terrain inside the saved footprint.'), clearedCount: result.clearedCount };
  }
  if (fill.length) {
    logger?.info?.(`Foundation pad: ${fill.length} surface cells remaining; ${state.filledCount || 0} placed so far. Starting a short placement batch.`);
    const baseDy = fill.reduce((min, block) => Math.min(min, block.dy), 0);
    const result = await BlueprintEngine.executeBlueprint(bot, origin.offset(0, baseDy, 0), {
      name: 'site_foundation', blocks: fill.map(block => ({ ...block, dy: block.dy - baseDy })),
    }, { config, memoryManager, logger, abortSignal, registerStructure: false,
      maxPlacements: Math.min(config.safety.projectBatchPlacements || 64, 64), deadlineAt: Date.now() + 20000 });
    const verified = fill.filter(step => {
      const block = bot.blockAt(origin.offset(step.dx, step.dy, step.dz));
      return block && block.boundingBox === 'block' && natural(block) && !isReplaceableGroundCover(block);
    }).length;
    if (abortSignal?.aborted || result.errorCode === 'CANCELLED') return { ...result, ok: false, errorCode: 'CANCELLED' };
    logger?.info?.(`Foundation pad: ${verified} cells verified filled; batch stopped at ${result.pauseReason || result.errorCode || 'verified completion'}.`);
    state.zeroFillBatches = verified > 0 ? 0 : (state.zeroFillBatches || 0) + 1;
    if (!verified && !state.supportColumns && (result.pauseReason === 'NO_REFERENCE_BLOCK' || result.errorCode === 'NO_REFERENCE_BLOCK')) {
      state.supportColumns = true;
      state.zeroFillBatches = 0;
      return { ...pending('Surface pad has no adjacent support; next batch will fill bottom-up from verified natural ground.'), placed: 0, remainingBlocks: fill.length };
    }
    if (state.zeroFillBatches >= 2) {
      persist();
      return { ok: false, errorCode: 'FOUNDATION_STALLED', error: `Foundation placement made no progress in two short batches (${result.pauseReason || result.errorCode || 'no placement confirmed'}). Saved site preserved.`,
        failedSample: result.failedSample, remainingBlocks: fill.length };
    }
    state.filledCount = (state.filledCount || 0) + verified;
    return { ...pending('Building a supported level foundation pad from the existing terrain edges.'), placed: verified,
      remainingBlocks: fill.length - verified, ...(result.failedCount ? { retryingFailures: result.failedCount, failedSample: result.failedSample } : {}) };
  }
  state.complete = true; persist();
  return { ok: true, complete: true, bestSite: { ...site, requiresTerraforming: false, flatEnoughDirect: true }, dimensions: dims, filename };
}
module.exports = { prepareCreativeSite };
