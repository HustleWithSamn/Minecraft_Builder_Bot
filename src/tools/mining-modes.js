'use strict';

const { Vec3 } = require('vec3');
const { goals } = require('mineflayer-pathfinder');
const { checkBlockBreakPermission } = require('../utils/safety');
const { stopPathfinder } = require('../bot/plugins');
const { isCreative, prepareCreativeBreak, reachBuildTarget, flyTo, listExposedNeighbors } = require('../bot/creative');

/**
 * Creative-mode block breaking: flies to reach, clears natural access blockers
 * without tools/drops, and verifies removal strictly from world block state.
 */
async function digBlockCreative(
  bot,
  block,
  config,
  memoryManager,
  abortSignal,
  { naturalAccessBlocks, hasAdjacentHazard, digSingleBlockWithAbort, sleep }
) {
  const pos = block.position.clone();
  let clearedBlockers = 0;
  const MAX_CREATIVE_ACCESS_CLEARS = 3;

  for (let accessTry = 0; accessTry <= MAX_CREATIVE_ACCESS_CLEARS; accessTry++) {
    try {
      await reachBuildTarget(bot, pos, { config, abortSignal });
      break;
    } catch (err) {
      if (
        !['BUILD_UNREACHABLE', 'FLIGHT_BLOCKED', 'FLIGHT_TIMEOUT', 'FLIGHT_NOT_VERIFIED'].includes(err.code) ||
        accessTry === MAX_CREATIVE_ACCESS_CLEARS
      ) {
        throw err;
      }
      const neighbors = listExposedNeighbors(bot, pos);
      let clearedOne = false;
      for (const candidate of neighbors) {
        if (!naturalAccessBlocks.has(candidate.block.name)) continue;
        const perm = checkBlockBreakPermission(bot, candidate.block, config, memoryManager);
        if (!perm.allowed || hasAdjacentHazard(bot, candidate.pos)) continue;
        try {
          await reachBuildTarget(bot, candidate.pos, { config, abortSignal });
          await prepareCreativeBreak(bot);
          const oldName = candidate.block.name;
          await digSingleBlockWithAbort(bot, candidate.block, abortSignal);
          for (let w = 0; w < 4 && bot.blockAt(candidate.pos)?.name === oldName; w++) await sleep(50);
          if (bot.blockAt(candidate.pos)?.name !== oldName) {
            clearedBlockers += 1;
            clearedOne = true;
            break;
          }
        } catch (_clearErr) {
          // Try next natural access blocker
        }
      }
      if (!clearedOne) throw err;
    }
  }

  if (!isCreative(bot)) {
    throw Object.assign(new Error('Creative mode ended; retry using survival tool checks.'), { code: 'GAME_MODE_CHANGED' });
  }
  const current = bot.blockAt(pos);
  if (!current || current.name !== block.name) {
    return { broken: false, clearedBlockers, extraTargetBreaks: 0, reason: 'Block changed before breaking.' };
  }
  await prepareCreativeBreak(bot);
  await digSingleBlockWithAbort(bot, current, abortSignal);
  // Creative normally produces no drops. Verify the actual block, not inventory gains.
  for (let attempt = 0; attempt < 4; attempt++) {
    if (abortSignal?.aborted) throw Object.assign(new Error('Mining cancelled.'), { code: 'CANCELLED' });
    const after = bot.blockAt(pos);
    if (after && after.name !== current.name) {
      return { broken: true, clearedBlockers, extraTargetBreaks: 0 };
    }
    await sleep(50);
  }
  return { broken: false, clearedBlockers, extraTargetBreaks: 0, reason: 'Server did not confirm creative block removal.' };
}

/**
 * Survival-mode block digging: walks within reach, clears permitted sightline
 * obstructions, verifies break state, and collects dropped items.
 */
async function digBlockSurvival(
  bot,
  block,
  config,
  memoryManager,
  abortSignal,
  { targetNames = null, moveWithinDigReach, inspectSightline, hasAdjacentHazard, digSingleBlockWithAbort, pickupDropsNear, sleep }
) {
  const pos = block.position.clone();
  const originalType = block.type;
  const MAX_OBSTRUCTION_CLEARS = 8;
  let clearedBlockers = 0;
  let extraTargetBreaks = 0;

  await moveWithinDigReach(bot, pos, config, memoryManager, abortSignal);

  // Never dig blindly through walls: clear permitted obstructing blocks in front,
  // stepping into cleared pockets so buried/diagonal veins don't get stuck after 3 blocks.
  for (let clearAttempt = 0; clearAttempt < MAX_OBSTRUCTION_CLEARS; clearAttempt++) {
    const sight = inspectSightline(bot, pos);
    const blocker = sight.blocker;
    if (!blocker || blocker.position.equals(pos)) break;

    const blockerDist = bot.entity.position.distanceTo(blocker.position.offset(0.5, 0.5, 0.5));
    if (blockerDist > 4.4 && typeof bot.pathfinder?.goto === 'function') {
      let stepTimer = null;
      try {
        await Promise.race([
          bot.pathfinder.goto(new goals.GoalNear(blocker.position.x, blocker.position.y, blocker.position.z, 2)),
          new Promise((_, reject) => {
            stepTimer = setTimeout(() => reject(new Error('Blocker approach timed out')), 2500);
          }),
        ]);
      } catch (_err) {
        stopPathfinder(bot);
      } finally {
        if (stepTimer) clearTimeout(stepTimer);
      }
    }

    const perm = checkBlockBreakPermission(bot, blocker, config, memoryManager);
    if (!perm.allowed) {
      return {
        broken: false,
        clearedBlockers,
        extraTargetBreaks,
        reason: `Target at (${pos.x}, ${pos.y}, ${pos.z}) is blocked by protected ${blocker.name} at (${blocker.position.x}, ${blocker.position.y}, ${blocker.position.z}): ${perm.reason}`,
      };
    }
    const hazard = hasAdjacentHazard(bot, blocker.position);
    if (hazard) {
      return {
        broken: false,
        clearedBlockers,
        extraTargetBreaks,
        reason: `Front block ${blocker.name} has hazard: ${hazard}`,
      };
    }

    const blockerPos = blocker.position.clone();
    const blockerType = blocker.type;
    const blockerName = blocker.name;
    await digSingleBlockWithAbort(bot, blocker, abortSignal, { aimPoint: sight.blockerAim });
    await sleep(140);

    const blockerAfter = bot.blockAt(blockerPos);
    if (blockerAfter && blockerAfter.type === blockerType) {
      return {
        broken: false,
        clearedBlockers,
        extraTargetBreaks,
        reason: `Obstructing ${blocker.name} at (${blockerPos.x}, ${blockerPos.y}, ${blockerPos.z}) did not break.`,
      };
    }

    clearedBlockers += 1;
    if (targetNames && targetNames.has(blockerName)) {
      extraTargetBreaks += 1;
      await pickupDropsNear(bot, blockerPos, 4);
    }

    // Step closer after clearing every 3 blocks so diagonal ceiling/floor corners don't keep blocking
    if (
      clearedBlockers % 3 === 0 &&
      bot.entity.position.distanceTo(pos.offset(0.5, 0.5, 0.5)) > 2.6 &&
      typeof bot.pathfinder?.goto === 'function'
    ) {
      let advanceTimer = null;
      try {
        await Promise.race([
          bot.pathfinder.goto(new goals.GoalNear(pos.x, pos.y, pos.z, 1.8)),
          new Promise((_, reject) => {
            advanceTimer = setTimeout(() => reject(new Error('Pocket advance timed out')), 2000);
          }),
        ]);
      } catch (_err) {
        stopPathfinder(bot);
      } finally {
        if (advanceTimer) clearTimeout(advanceTimer);
      }
    }
  }

  const finalSight = inspectSightline(bot, pos);
  if (finalSight.blocker) {
    return {
      broken: false,
      clearedBlockers,
      extraTargetBreaks,
      reason: `Block at (${pos.x}, ${pos.y}, ${pos.z}) is still obstructed by ${finalSight.blocker.name} at (${finalSight.blocker.position.x}, ${finalSight.blocker.position.y}, ${finalSight.blocker.position.z}).`,
    };
  }

  const current = bot.blockAt(pos);
  if (!current || current.type !== originalType || current.name === 'air') {
    return {
      broken: extraTargetBreaks > 0,
      clearedBlockers,
      extraTargetBreaks,
      reason: 'Block disappeared before digging',
    };
  }

  await digSingleBlockWithAbort(bot, current, abortSignal, { aimPoint: finalSight.aimPoint });

  // Brief wait for server block break confirmation + item entity spawn
  await sleep(160);
  const after = bot.blockAt(pos);
  if (after && after.type === originalType) {
    return {
      broken: false,
      clearedBlockers,
      extraTargetBreaks,
      reason: `Block ${current.name} at (${pos.x}, ${pos.y}, ${pos.z}) did not break (server rollback, spawn protection, or out of reach).`,
    };
  }

  await pickupDropsNear(bot, pos, 5);
  return { broken: true, clearedBlockers, extraTargetBreaks };
}

/**
 * Creative slice advancement during excavate_pattern: flies into slice center.
 */
async function advanceExcavateSliceCreative(bot, centerX, minY, centerZ, config, abortSignal) {
  try {
    await flyTo(bot, new Vec3(centerX + 0.5, minY, centerZ + 0.5), {
      abortSignal,
      maxDistance: config.safety.maxNavigationDistance,
    });
    return { advanced: true, stopReason: null };
  } catch (err) {
    return { advanced: false, stopReason: err.code || 'FLIGHT_BLOCKED' };
  }
}

/**
 * Survival slice advancement during excavate_pattern: checks solid floor and walks in.
 */
async function advanceExcavateSliceSurvival(bot, centerX, minY, centerZ) {
  const floorCheck = bot.blockAt(new Vec3(centerX, minY - 1, centerZ));
  if (!floorCheck || floorCheck.boundingBox !== 'block') {
    return { advanced: false, stopReason: 'CAVERN_OR_DROP_AHEAD' };
  }
  let stepTimer = null;
  try {
    await Promise.race([
      bot.pathfinder.goto(new goals.GoalBlock(centerX, minY, centerZ)),
      new Promise((_, reject) => {
        stepTimer = setTimeout(() => reject(new Error('Step timed out')), 3500);
      }),
    ]);
    return { advanced: true, stopReason: null };
  } catch (_err) {
    stopPathfinder(bot);
    return { advanced: false, stopReason: null };
  } finally {
    if (stepTimer) clearTimeout(stepTimer);
  }
}

module.exports = {
  digBlockCreative,
  digBlockSurvival,
  advanceExcavateSliceCreative,
  advanceExcavateSliceSurvival,
};
