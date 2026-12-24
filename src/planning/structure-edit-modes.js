'use strict';

const { Vec3 } = require('vec3');
const { goals } = require('mineflayer-pathfinder');
const { normalizeMinecraftName } = require('../utils/validation');
const { checkBlockBreakPermission } = require('../utils/safety');
const { stopPathfinder } = require('../bot/plugins');
const { equipBestToolForBlock } = require('../tools/mining');
const { summarizeInventory } = require('../tools/inventory');
const { reachBuildTarget, prepareCreativeBreak, listExposedNeighbors } = require('../bot/creative');
const { clearCreativeTargets } = require('./creative-clear');
const { clickWithinReach, placementGoal, visibleReference, interactionGoal } = require('../builder/autobuild-policy');
const { editProperties } = require('./creative-edit-preflight');

/**
 * Survival pre-clear check: ensures replacement blocks are in inventory before
 * removing any blocks from an existing structure.
 */
function verifySurvivalReplacementMaterials(bot, clearTargets, placeTargets) {
  const available = summarizeInventory(bot).counts;
  const required = {};
  for (const target of placeTargets) {
    const existing = bot.blockAt(new Vec3(target.x, target.y, target.z));
    if (normalizeMinecraftName(existing?.name) !== target.block) {
      required[target.block] = (required[target.block] || 0) + 1;
    }
  }
  const missingMaterials = Object.fromEntries(
    Object.entries(required)
      .filter(([name, count]) => (available[name] || 0) < count)
      .map(([name, count]) => [name, count - (available[name] || 0)])
  );
  if (Object.keys(missingMaterials).length > 0) {
    return {
      ok: false,
      errorCode: 'MISSING_BUILD_MATERIALS',
      error: 'Gather replacement blocks before clearing part of the structure.',
      neededMaterials: required,
      missingMaterials,
      clearedCount: 0,
    };
  }
  return null;
}

/**
 * Creative clearing sweep for edit_structure: uses batched local hover sweeps
 * and preserves per-block history for rollback.
 */
async function clearStructureTargetsCreative(
  bot,
  clearTargets,
  { config, memoryManager, logger, abortSignal, authorizedStructureBreak, allowedProtectionNames },
  { isUtilityOrStationBlock, isTerrainDebris, passableReplaceable }
) {
  let clearSkipped = 0;
  const clearFailed = [];
  const changes = [];
  const sweepTargets = [];
  const before = new Map();

  for (const target of clearTargets) {
    const pos = new Vec3(target.x, target.y, target.z);
    const block = bot.blockAt(pos);
    if (block && ['air', 'cave_air', 'void_air', 'water', 'flowing_water', 'lava', 'flowing_lava'].includes(normalizeMinecraftName(block.name))) {
      clearSkipped++;
      continue;
    }
    sweepTargets.push(pos);
    if (block) before.set(pos.toString(), { name: block.name, properties: { ...(block.getProperties?.() || {}) } });
  }

  const sweep = await clearCreativeTargets(bot, sweepTargets, {
    config,
    memoryManager,
    logger,
    abortSignal,
    maxBlocks: 512,
    durationMs: config?.safety?.creativeClearBatchDurationMs || 120000,
    authorizedStructureBreak,
    allowedProtectionNames,
    moveIntoReach: (targetBot, targetPos, options) => reachBuildTarget(targetBot, targetPos, {
      ...options, placementGoal: interactionGoal(targetBot, targetPos), walkingTimeoutMs: 12000, logger,
    }),
    canBreak: (block) =>
      isUtilityOrStationBlock(block.name) && !authorizedStructureBreak
        ? { allowed: false, reason: `Protected station ${block.name}` }
        : { allowed: true },
    exposeTarget: async (targetBot, targetPos) => {
      for (const n of listExposedNeighbors(targetBot, targetPos)) {
        if (!clearTargets.some((p) => p.x === n.pos.x && p.y === n.pos.y && p.z === n.pos.z)) continue;
        if (!isTerrainDebris(n.block.name) && !passableReplaceable.has(n.block.name)) continue;
        if (isUtilityOrStationBlock(n.block.name)) continue;
        const perm = checkBlockBreakPermission(targetBot, n.block, config, memoryManager, { allowedProtectionNames });
        if (!perm.allowed) continue;
        try {
          await reachBuildTarget(targetBot, n.pos, { config, abortSignal });
          await prepareCreativeBreak(targetBot);
          const oldName = n.block.name;
          await targetBot.dig(n.block, true);
          if (targetBot.blockAt(n.pos)?.name !== oldName) return true;
        } catch (_err) {
          // Try next natural access blocker
        }
      }
      return false;
    },
  });

  const clearedCount = sweep.clearedCount;
  const failureReasons = new Map((sweep.failedSample || []).map((f) => [`${f.x},${f.y},${f.z}`, f.reason]));
  for (const pos of sweepTargets) {
    const old = before.get(pos.toString());
    const current = bot.blockAt(pos);
    if (old && current && ['air', 'cave_air', 'void_air'].includes(normalizeMinecraftName(current.name))) {
      changes.push({
        position: { x: pos.x, y: pos.y, z: pos.z },
        before: old,
        after: { name: current.name, properties: { ...(current.getProperties?.() || {}) } },
      });
    } else if (!current || !['air', 'cave_air', 'void_air'].includes(normalizeMinecraftName(current.name))) {
      clearFailed.push({
        x: pos.x,
        y: pos.y,
        z: pos.z,
        reason: failureReasons.get(`${pos.x},${pos.y},${pos.z}`) || 'Target remains after creative clearing',
      });
    }
  }

  return { cancelled: false, clearedCount, clearSkipped, clearFailed, changes };
}

/**
 * Survival sequential clearing for edit_structure: walks to each target, equips
 * the proper tool, and digs with protection/station checks.
 */
async function clearStructureTargetsSurvival(
  bot,
  clearTargets,
  { config, memoryManager, abortSignal, authorizedStructureBreak, allowedProtectionNames },
  { isUtilityOrStationBlock }
) {
  let clearedCount = 0;
  let clearSkipped = 0;
  const clearFailed = [];
  const changes = [];

  for (const target of clearTargets) {
    if (abortSignal?.aborted) {
      stopPathfinder(bot);
      return { cancelled: true, clearedCount, clearSkipped, clearFailed, changes };
    }
    const pos = new Vec3(target.x, target.y, target.z);
    const blk = bot.blockAt(pos);
    const blkName = normalizeMinecraftName(blk?.name);
    if (!blk || !blkName || ['air', 'cave_air', 'void_air', 'water', 'flowing_water', 'lava', 'flowing_lava'].includes(blkName)) {
      clearSkipped += 1;
      continue;
    }
    if (isUtilityOrStationBlock(blkName) && !authorizedStructureBreak) {
      clearFailed.push({ x: target.x, y: target.y, z: target.z, reason: `Protected station "${blkName}"` });
      continue;
    }

    const perm = checkBlockBreakPermission(bot, blk, config, memoryManager, {
      authorizedStructureBreak,
      allowedProtectionNames,
    });
    if (!perm.allowed) {
      clearFailed.push({ x: target.x, y: target.y, z: target.z, reason: perm.reason });
      continue;
    }

    if (bot.entity.position.distanceTo(pos) > 4.2) {
      let navTimer = null;
      try {
        await Promise.race([
          bot.pathfinder.goto(new goals.GoalNear(target.x, target.y, target.z, 3)),
          new Promise((_, reject) => {
            navTimer = setTimeout(() => reject(new Error('Nav timed out')), 4500);
          }),
        ]);
      } catch (_err) {
        stopPathfinder(bot);
      } finally {
        if (navTimer) clearTimeout(navTimer);
      }
    }

    try {
      if (abortSignal?.aborted) {
        return { cancelled: true, clearedCount, clearSkipped, clearFailed, changes };
      }
      const beforeBlock = { name: blk.name, properties: { ...(blk.getProperties?.() || {}) } };
      await equipBestToolForBlock(bot, blk);
      await bot.dig(blk);
      const afterBlk = bot.blockAt(pos);
      changes.push({
        position: { x: pos.x, y: pos.y, z: pos.z },
        before: beforeBlock,
        after: { name: afterBlk?.name || 'air', properties: { ...(afterBlk?.getProperties?.() || {}) } },
      });
      clearedCount += 1;
    } catch (err) {
      clearFailed.push({ x: target.x, y: target.y, z: target.z, reason: err.message });
    }
  }

  return { cancelled: false, clearedCount, clearSkipped, clearFailed, changes };
}

/**
 * Move within placement reach for edit_structure in creative mode (flight).
 */
async function moveForEditPlacementCreative(bot, targetPos, ref, blockHeight, { abortSignal, config, deadline, step, logger }) {
  const remainingMs = Math.max(1000, deadline - Date.now());
  const goal = step ? placementGoal(bot, targetPos, editProperties(step), step.block) : null;
  await reachBuildTarget(bot, targetPos, {
    ...ref,
    blockHeight,
    abortSignal,
    config,
    deadlineAt: deadline,
    placementGoal: goal,
    walkingTimeoutMs: step ? 20000 : 0,
    logger,
    timeoutMs: Math.min(config?.safety?.buildNavigationTimeoutMs || 4000, remainingMs),
  });
  return goal ? visibleReference(bot, goal, step.block, editProperties(step)) : null;
}

/**
 * Move within placement reach for edit_structure in survival mode (walking pathfinder).
 */
async function moveForEditPlacementSurvival(bot, step, ref, dist) {
  if (dist > 3.9 || dist < 1.3 || !clickWithinReach(bot, ref.referenceBlock, ref.faceVector, 3.9)) {
    let navTimer = null;
    try {
      await Promise.race([
        bot.pathfinder.goto(new goals.GoalNear(step.x, step.y, step.z, 3)),
        new Promise((_, reject) => {
          navTimer = setTimeout(() => reject(new Error('Nav timed out')), 4500);
        }),
      ]);
    } catch (_err) {
      stopPathfinder(bot);
    } finally {
      if (navTimer) clearTimeout(navTimer);
    }
  }
}

module.exports = {
  verifySurvivalReplacementMaterials,
  clearStructureTargetsCreative,
  clearStructureTargetsSurvival,
  moveForEditPlacementCreative,
  moveForEditPlacementSurvival,
};
