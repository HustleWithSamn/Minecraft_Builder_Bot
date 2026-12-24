'use strict';

const { Vec3 } = require('vec3');
const { goals } = require('mineflayer-pathfinder');
const { stopPathfinder } = require('../bot/plugins');
const { parseProperties, matchesBlock, AIR } = require('../builder/schematic-library');
const {
  placeWithState,
  placeBlockSafely,
  snapshotBlock,
  clickWithinReach,
  getSupportConstraint,
} = require('../builder/autobuild-policy');
const { ensureBuildItem, reachBuildTarget, prepareCreativeBreak } = require('../bot/creative');
const { equipBestToolForBlock } = require('../tools/mining');
const { supportMemory } = require('./temporary-support-memory');

/**
 * Creative temporary-support fallback when no pending cell has a natural reference face.
 * Places a minimal cobblestone chain, places the target block, and cleans up supports.
 */
async function tryCreativeTemporarySupport(
  bot,
  { start, blueprint, pending, triedSupports, supportAttemptCount, maxSupportAttempts = 4, config, memoryManager, logger, abortSignal, deadline, survivalBestEffort },
  { findTemporarySupport, findReferenceBlock }
) {
  let supported = false;
  let attemptsUsed = 0;
  let placedDelta = 0;
  const changes = [];
  const leftoverSupports = [];
  const { learner, project } = supportMemory(bot, start, blueprint, config);

  for (let index = 0; index < pending.length && !supported; index++) {
    const step = pending[index].step;
    const properties = step.properties || parseProperties(step.rawBlockState);
    if (!require('../builder/block-contract').resolveBlockContract(step, { registry: bot.registry }).temporarySupport.allowed) continue;
    const pos = start.offset(step.dx, step.dy, step.dz);
    // This fallback creates click faces, not replacement/state repairs. The
    // pending list can still contain completed cells or work done by a teammate.
    if (!AIR.has(bot.blockAt(pos)?.name) || findReferenceBlock(bot, pos, properties, step.block)) continue;
    const scaffold = findTemporarySupport(bot, pos, properties, step.block);
    if (!scaffold || Date.now() + 2000 >= deadline || abortSignal?.aborted) continue;
    const supportChain = scaffold.chain || [scaffold];
    if (
      supportChain.some(
        (s) =>
          memoryManager?.isProtectedPosition(s.pos, bot.game?.dimension || 'overworld', {
            ignoredZoneNames: [`build_${blueprint.name}_${start.x}_${start.y}_${start.z}`.toLowerCase()],
          })?.protected
      )
    ) {
      continue;
    }
    const fingerprintFor = () => JSON.stringify([
      bot.game?.dimension,
      blueprint.name,
      pos,
      step.block,
      step.properties || step.rawBlockState,
      ...[pos, ...supportChain.map((s) => s.pos)].flatMap((p) =>
        [p, p.offset(0, -1, 0), p.offset(0, 1, 0), p.offset(1, 0, 0), p.offset(-1, 0, 0), p.offset(0, 0, 1), p.offset(0, 0, -1)].map((q) =>
          snapshotBlock(bot.blockAt(q))
        )
      ),
    ]);
    const fingerprint = fingerprintFor();
    if (triedSupports.has(fingerprint) || supportAttemptCount + attemptsUsed >= maxSupportAttempts) continue;
    if (triedSupports.size >= 4000) break;
    attemptsUsed++;
    let scaffoldName = null;
    const createdSupports = [];
    try {
      const item = await ensureBuildItem(bot, 'cobblestone', { abortSignal });
      if (!item) continue;
      scaffoldName = item.name;
      logger?.info?.(`Temporary support path: ${supportChain.length} block(s) for ${step.block} at ${pos}.`);
      for (const support of supportChain) {
        if (abortSignal?.aborted || Date.now() + 1500 >= deadline) break;
        const live = bot.blockAt(support.pos);
        if (!live || !['air', 'cave_air', 'void_air'].includes(live.name)) break;
        const supportRef = findReferenceBlock(bot, support.pos, null, 'cobblestone');
        if (!supportRef) break;
        await reachBuildTarget(bot, support.pos, { ...supportRef, abortSignal, config, deadlineAt: deadline });
        await bot.equip(await ensureBuildItem(bot, 'cobblestone', { abortSignal }), 'hand');
        // Write ahead: even cancellation during the native placement call must
        // leave an exact cleanup coordinate on disk.
        learner.addStray(project, support.pos);
        learner.save();
        await placeBlockSafely(bot, supportRef.referenceBlock, supportRef.faceVector);
        if (bot.blockAt(support.pos)?.name !== scaffoldName) break;
        createdSupports.push(support.pos);
      }
      if (createdSupports.length !== supportChain.length) continue;
      const ref = findReferenceBlock(bot, pos, properties, step.block);
      if (!ref) continue;
      await reachBuildTarget(bot, pos, { ...ref, abortSignal, config, deadlineAt: deadline });
      // Recheck after travel; another actor may have filled the target.
      if (!AIR.has(bot.blockAt(pos)?.name)) continue;
      const targetItem = await ensureBuildItem(bot, step.item || step.block, { abortSignal });
      if (!targetItem) continue;
      await bot.equip(targetItem, 'hand');
      const before = snapshotBlock(bot.blockAt(pos));
      await placeWithState(bot, ref.referenceBlock, ref.faceVector, step, properties, ref.delta, { abortSignal, deferInteractions: !survivalBestEffort });
      if (matchesBlock(bot.blockAt(pos), step, { ignoreProperties: survivalBestEffort, placement: true })) {
        placedDelta++;
        changes.push({ position: { x: pos.x, y: pos.y, z: pos.z }, before, after: snapshotBlock(bot.blockAt(pos)) });
        pending.splice(index, 1);
        supported = true;
      }
    } catch (err) {
      if (abortSignal?.aborted) {
        return { cancelled: true, supported: false, attemptsUsed, placedDelta, changes, leftoverSupports };
      }
      logger?.warn?.(`Temporary support for ${step.block} at ${pos} failed (${err.code || 'PLACEMENT_ERROR'}): ${err.message}`);
    } finally {
      for (const supportPos of createdSupports.reverse()) {
        const beforeCleanup = bot.blockAt(supportPos);
        if (beforeCleanup && beforeCleanup.name !== scaffoldName) { learner.clearStray(project, supportPos); continue; }
        if (!beforeCleanup) continue;
        try {
          if (abortSignal?.aborted) throw Object.assign(new Error('Cleanup cancelled'), { code: 'CANCELLED' });
          await reachBuildTarget(bot, supportPos, { config, abortSignal, timeoutMs: 3000 });
          await prepareCreativeBreak(bot);
          if (abortSignal?.aborted) throw Object.assign(new Error('Cleanup cancelled'), { code: 'CANCELLED' });
          await bot.dig(bot.blockAt(supportPos));
          const after = bot.blockAt(supportPos);
          if (after && after.name !== scaffoldName) learner.clearStray(project, supportPos);
        } catch (_err) {
          leftoverSupports.push(supportPos);
          logger?.warn?.(`Temporary support cleanup pending at ${supportPos}.`);
        }
      }
      learner.save();
      if (!supported && !abortSignal?.aborted) {
        triedSupports.add(fingerprint);
        // Remember the settled world too, including rejected partial placements
        // or a support left for cleanup. Do not let a new batch reset this.
        triedSupports.add(fingerprintFor());
      }
    }
  }

  return { cancelled: false, supported, attemptsUsed, placedDelta, changes, leftoverSupports };
}

/**
 * Survival scaffolding fallback for elevated overhangs when spare scaffold material is in inventory.
 */
async function trySurvivalScaffolding(
  bot,
  { start, pending, survivalBestEffort },
  { findBlockItemInInventory }
) {
  let scaffoldFixed = false;
  let placedDelta = 0;
  const changes = [];

  const scaffoldNames = ['scaffolding', 'dirt', 'netherrack', 'cobblestone'];
  const scaffoldItem = scaffoldNames.map((n) => findBlockItemInInventory(bot, n)).find((it) => it && it.count > 1);
  if (!scaffoldItem) return { scaffoldFixed, placedDelta, changes };

  const candidateIdx = pending.findIndex(({ step: cand }) => {
    if (getSupportConstraint(cand.block, cand.properties).bottomOnly) return false;
    const tPos = start.offset(cand.dx, cand.dy, cand.dz);
    const subPos = tPos.offset(0, -1, 0);
    const belowSub = subPos.offset(0, -1, 0);
    const subBlk = bot.blockAt(subPos);
    const belowBlk = bot.blockAt(belowSub);
    const feet = bot.entity?.position?.floored?.();
    const insideBot = feet && feet.x === subPos.x && feet.z === subPos.z && (subPos.y === feet.y || subPos.y === feet.y + 1);
    return !insideBot && subBlk && ['air', 'cave_air', 'void_air'].includes(subBlk.name) && belowBlk && belowBlk.boundingBox === 'block';
  });

  if (candidateIdx >= 0) {
    const targetStep = pending[candidateIdx].step;
    const tPos = start.offset(targetStep.dx, targetStep.dy, targetStep.dz);
    const subPos = tPos.offset(0, -1, 0);
    const belowBlk = bot.blockAt(subPos.offset(0, -1, 0));
    const stepItem = findBlockItemInInventory(bot, targetStep.item || targetStep.block);
    if (stepItem && belowBlk && clickWithinReach(bot, belowBlk, new Vec3(0, 1, 0))) {
      try {
        await bot.equip(scaffoldItem, 'hand');
        await placeBlockSafely(bot, belowBlk, new Vec3(0, 1, 0));
        const scaffoldPlaced = bot.blockAt(subPos);
        if (scaffoldPlaced && scaffoldPlaced.boundingBox === 'block') {
          const beforeTargetSnap = snapshotBlock(bot.blockAt(tPos));
          await bot.equip(stepItem, 'hand');
          await placeWithState(bot, scaffoldPlaced, new Vec3(0, 1, 0), targetStep, targetStep.properties || parseProperties(targetStep.rawBlockState));
          const targetActual = bot.blockAt(tPos);
          if (matchesBlock(targetActual, targetStep, { ignoreProperties: survivalBestEffort })) {
            placedDelta += 1;
            changes.push({ position: { x: tPos.x, y: tPos.y, z: tPos.z }, before: beforeTargetSnap, after: snapshotBlock(targetActual) });
            pending.splice(candidateIdx, 1);
            scaffoldFixed = true;
          }
          // Clean up temporary scaffold block immediately
          const liveScaffold = bot.blockAt(subPos);
          if (liveScaffold && !['air', 'cave_air', 'void_air'].includes(liveScaffold.name)) {
            await bot.dig(liveScaffold).catch(() => {});
          }
        }
      } catch (_scaffErr) {
        const leftover = bot.blockAt(subPos);
        if (leftover && leftover.name === scaffoldItem.name) {
          await bot.dig(leftover).catch(() => {});
        }
      }
    }
  }

  return { scaffoldFixed, placedDelta, changes };
}

/**
 * Creative per-cell approach: uses flight with bounded walking fallback,
 * optional lantern fixture panel access, and bounded roof escape.
 */
async function navigateCreativeBuildStep(bot, context) {
  const {
    targetPos,
    step,
    entry,
    cellKey,
    preRef,
    goal,
    start,
    blueprint,
    pending,
    fixtureAccessTried,
    fixtureOpenings,
    recoveredAccess,
    failuresSincePlacement,
    failed,
    timings,
    config,
    memoryManager,
    logger,
    abortSignal,
    deadline,
    deferOrFail,
    teamWorker = false,
    reachBackoff = null,
  } = context;

  let nextRecoveredAccess = recoveredAccess;
  let nextFailures = failuresSincePlacement;
  const navStartedAt = Date.now();
  try {
    await reachBuildTarget(bot, targetPos, {
      ...preRef,
      abortSignal,
      config,
      placementGoal: goal,
      deadlineAt: deadline,
      timeoutMs: config?.safety?.buildNavigationTimeoutMs ?? 4000,
      walkingTimeoutMs: context.walkingTimeoutMs ?? 20000,
      standScore: context.standScore ?? null,
      logger,
    });
    return { status: 'ok', recoveredAccess: nextRecoveredAccess, failuresSincePlacement: nextFailures };
  } catch (err) {
    timings.navigationFailures++;
    nextFailures++;
    if (timings.accessSample.length < 3) {
      timings.accessSample.push({ block: step.block, position: targetPos, code: err.code, reason: err.message });
    }
    if (!teamWorker && !fixtureAccessTried.has(cellKey) && !abortSignal?.aborted && Date.now() + 5000 < deadline) {
      fixtureAccessTried.add(cellKey);
      try {
        const access = await require('./build-access').prepareFixtureAccess(bot, { origin: start, blueprint }, targetPos, step, {
          config,
          memoryManager,
          logger,
          abortSignal,
          deadlineAt: deadline,
          structuralTarget: true,
          allowedProtectionNames: [`build_${blueprint.name}_${start.x}_${start.y}_${start.z}`.toLowerCase()],
        });
        if (access.ok && access.changed) {
          fixtureOpenings.set(cellKey, access.restore || []);
          pending.unshift(entry);
          return { status: 'continue', recoveredAccess: nextRecoveredAccess, failuresSincePlacement: nextFailures };
        }
      } catch (accessError) {
        if (accessError.code === 'CANCELLED') throw accessError;
      }
    }
    if (!teamWorker && !nextRecoveredAccess && nextFailures >= 2 && config?.safety?.allowBlockBreaking !== false && !abortSignal?.aborted && Date.now() + 5000 < deadline) {
      nextRecoveredAccess = true;
      const beforeEscape=bot.entity.position.clone();
      const escape = await require('./build-access').ensureBuildAccess(bot, { origin: start, blueprint }, {
        config,
        memoryManager,
        logger,
        abortSignal,
        forceExit: true,
        allowedProtectionNames: [`build_${blueprint.name}_${start.x}_${start.y}_${start.z}`.toLowerCase()],
      });
      if (escape.ok && (escape.changed || bot.entity.position.distanceTo(beforeEscape)>0.5)) {
        fixtureAccessTried.clear();
        // Push the failing cell to the back instead of unshifting it so the bot
        // moves on to other reachable cells rather than retrying the exact same blocker.
        pending.push({ ...entry, deferredOnce: true });
        nextFailures = 0;
        return { status: 'continue', recoveredAccess: nextRecoveredAccess, failuresSincePlacement: nextFailures };
      }
    }
    if (err.code === 'FLIGHT_TIMEOUT' && Date.now() >= deadline) {
      pending.unshift(entry);
      return { status: 'break', pauseReason: 'BATCH_LIMIT', recoveredAccess: nextRecoveredAccess, failuresSincePlacement: nextFailures };
    }
    if (['BUILD_UNREACHABLE', 'BUILD_ACCESS_STALLED', 'FLIGHT_BLOCKED', 'FLIGHT_NOT_VERIFIED', 'FLIGHT_TIMEOUT'].includes(err.code)) {
      const nowMs = Date.now();
      const hasFreshRemaining = pending.some(p => !p.deferredOnce && !((reachBackoff?.get(`${p.step.dx},${p.step.dy},${p.step.dz}`) || 0) > nowMs));
      if (!hasFreshRemaining && nextFailures >= 6 && timings.navigationMs >= 20000) {
        failed.push({ pos: targetPos, block: step.block, errorCode: err.code, reason: err.message });
        return { status: 'break', pauseReason: 'BUILD_ACCESS_STALLED', recoveredAccess: nextRecoveredAccess, failuresSincePlacement: nextFailures };
      }
      deferOrFail(err.code, err.message);
      return { status: 'continue', recoveredAccess: nextRecoveredAccess, failuresSincePlacement: nextFailures };
    }
    failed.push({ pos: targetPos, block: step.block, reason: err.message });
    return {
      status: 'break',
      pauseReason: err.code || 'BUILD_UNREACHABLE',
      recoveredAccess: nextRecoveredAccess,
      failuresSincePlacement: nextFailures,
    };
  } finally {
    timings.navigationMs += Date.now() - navStartedAt;
  }
}

/**
 * Survival per-cell approach: walks via pathfinder and steps out of the target hitbox.
 */
async function navigateSurvivalBuildStep(
  bot,
  { targetPos, entry, pending, goal, dist, withinPreReach, remainingBeforeNav, deadline, abortSignal, deferOrFail },
  { isInsideBotHitbox, stepOutOfBlock }
) {
  if (bot.pathfinder?.goto && (dist > 4.2 || dist < 1.3 || !withinPreReach)) {
    const navTimeoutMs = Math.min(remainingBeforeNav, dist > 12 ? Math.min(18000, Math.round(dist * 350)) : 4500);
    if (navTimeoutMs < 400) {
      pending.unshift(entry);
      return { status: 'break', pauseReason: 'BATCH_LIMIT' };
    }
    let navTimer = null;
    try {
      await Promise.race([
        bot.pathfinder.goto(goal || new goals.GoalNear(targetPos.x, targetPos.y, targetPos.z, 2)),
        new Promise((_, reject) => {
          navTimer = setTimeout(() => reject(new Error('Build step nav timed out')), navTimeoutMs);
        }),
      ]);
    } catch (_navErr) {
      stopPathfinder(bot);
    } finally {
      if (navTimer) clearTimeout(navTimer);
    }
    if (Date.now() >= deadline) {
      pending.unshift(entry);
      return { status: 'break', pauseReason: 'BATCH_LIMIT' };
    }
  }

  // If bot is standing inside the target block, step cleanly aside (bounded by deadline & max 4 attempts)
  if (isInsideBotHitbox(bot, targetPos)) {
    await stepOutOfBlock(bot, targetPos, { abortSignal, deadlineAt: deadline });
  }
  if (Date.now() >= deadline) {
    pending.unshift(entry);
    return { status: 'break', pauseReason: 'BATCH_LIMIT' };
  }
  if (isInsideBotHitbox(bot, targetPos)) {
    const stopped = deferOrFail('POSITION_OCCUPIED_BY_BOT', `Bot is standing inside (${targetPos.x},${targetPos.y},${targetPos.z}) and cannot step clear`);
    return { status: stopped ? 'break' : 'continue' };
  }

  return { status: 'ok' };
}

/**
 * Prepare to clear a single obstacle block in creative mode (fly to reach + drop blocking weapons).
 */
async function prepareClearTargetCreative(bot, targetPos, { abortSignal, config }) {
  await reachBuildTarget(bot, targetPos, { abortSignal, config });
  await prepareCreativeBreak(bot);
  return true;
}

/**
 * Prepare to clear a single obstacle block in survival mode (walk to reach + equip best tool).
 */
async function prepareClearTargetSurvival(bot, targetPos, liveBlock) {
  if (bot.entity.position.distanceTo(targetPos) > 4.2 && bot.pathfinder?.goto) {
    let navTimer = null;
    try {
      await Promise.race([
        bot.pathfinder.goto(new goals.GoalNear(targetPos.x, targetPos.y, targetPos.z, 3)),
        new Promise((_, reject) => {
          navTimer = setTimeout(() => reject(new Error('Clear site nav timed out')), 4000);
        }),
      ]);
    } catch (_navErr) {
      stopPathfinder(bot);
    } finally {
      if (navTimer) clearTimeout(navTimer);
    }
  }
  if (bot.entity.position.distanceTo(targetPos) > 5.0) return false;
  await equipBestToolForBlock(bot, liveBlock).catch(() => {});
  return true;
}

module.exports = {
  tryCreativeTemporarySupport,
  trySurvivalScaffolding,
  navigateCreativeBuildStep,
  navigateSurvivalBuildStep,
  prepareClearTargetCreative,
  prepareClearTargetSurvival,
};
