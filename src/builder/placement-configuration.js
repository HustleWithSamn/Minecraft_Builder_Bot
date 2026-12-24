'use strict';
const { Vec3 } = require('vec3');
const { ensureBuildItem, isCreative, prepareCreativeBreak } = require('../bot/creative');
const plantItem = block => ({ potted_azalea_bush: 'azalea', potted_flowering_azalea_bush: 'flowering_azalea' }[block] || block.slice(7));

const isCandleBlock = block => block === 'candle' || Boolean(block?.endsWith('_candle'));

function extraMaterials(block, props = {}) {
  props=props||{};
  if (block.startsWith('potted_')) return { [plantItem(block)]: 1 };
  if (block === 'water_cauldron') return Number(props.level || 3) === 3 ? { water_bucket: 1 } : { potion: Number(props.level) };
  if (block === 'lava_cauldron') return { lava_bucket: 1 };
  if (block === 'powder_snow_cauldron') return { powder_snow_bucket: 1 };
  if (isCandleBlock(block)) {
    const out = {};
    const count = Number(props.candles || 1);
    if (count > 1) out[block] = count - 1;
    if (String(props.lit) === 'true') out.flint_and_steel = 1;
    return out;
  }
  return {};
}

const TILLABLE_TO_FARMLAND = new Set(['dirt', 'grass_block', 'dirt_path', 'coarse_dirt', 'rooted_dirt']);
const FLATTENABLE_TO_PATH = new Set(['dirt', 'grass_block', 'coarse_dirt', 'rooted_dirt', 'podzol', 'mycelium']);
const isAirLike = b => Boolean(b && ['air', 'cave_air', 'void_air'].includes(b.name));

function isTillableBase(actual, step) {
  if (!actual || !step) return false;
  if (step.block === 'farmland') return TILLABLE_TO_FARMLAND.has(actual.name);
  if (step.block === 'dirt_path') return FLATTENABLE_TO_PATH.has(actual.name);
  return false;
}

function findTool(bot, suffix) {
  return bot.inventory?.items?.().find(item => item?.name?.endsWith(suffix))?.name || null;
}

function isCandleBase(actual, step) {
  if (!actual || !step || !isCandleBlock(step.block) || actual.name !== step.block) return false;
  const props = actual.getProperties?.() || {};
  const expectedCount = Number(step.properties?.candles || 1);
  const actualCount = Number(props.candles || 1);
  return actualCount < expectedCount || (String(step.properties?.lit) === 'true' && String(props.lit) !== 'true');
}

function isConfigurationBase(actual,step){
  return Boolean(actual&&step&&(step.block.startsWith('potted_')&&actual.name==='flower_pot'||
    ['water_cauldron','lava_cauldron','powder_snow_cauldron'].includes(step.block)&&actual.name==='cauldron'||
    step.block.endsWith('_slab')&&step.properties?.type==='double'&&actual.name===step.block&&['top','bottom'].includes(actual.getProperties?.().type)||
    isTillableBase(actual, step)||
    isCandleBase(actual, step)));
}

async function waitFor(bot, pos, predicate, signal, timeout = 1600) {
  const end = Date.now() + timeout;
  do {
    if (signal?.aborted) throw Object.assign(new Error('Placement configuration cancelled.'), { code:'CANCELLED' });
    const live = bot.blockAt(pos);
    if (live && predicate(live)) return true;
    await new Promise(resolve => setTimeout(resolve,25));
  } while (Date.now() < end);
  return false;
}

// Native use-on-block actions update the reference cell, not its neighbor.
// Waiting for the ordinary placeBlock neighbor event would time out after success.
async function useOn(bot, block, face, { abortSignal, item = null, delta = null, sneak = false, syncLook = false } = {}) {
  if (abortSignal?.aborted) throw Object.assign(new Error('Placement cancelled.'),{code:'CANCELLED'});
  if (item) {
    const supplied = await ensureBuildItem(bot,item,{abortSignal});
    if (!supplied) throw Object.assign(new Error(`Missing configuration material ${item}.`),{code:'MISSING_BUILD_MATERIALS'});
    await bot.equip(supplied,'hand');
  }
  if (typeof bot._genericPlace !== 'function') throw Object.assign(new Error('Native item interaction is unavailable.'),{code:'CONFIGURATION_API_UNAVAILABLE'});
  let forceLook = true;
  if (syncLook && typeof bot.lookAt === 'function') {
    const dx = delta ? delta.x : 0.5 + face.x * 0.5;
    const dy = delta ? delta.y : 0.5 + face.y * 0.5;
    const dz = delta ? delta.z : 0.5 + face.z * 0.5;
    await bot.lookAt(block.position.offset(dx, dy, dz), true);
    if (typeof bot.waitForTicks === 'function') {
      let tickTimer;
      try {
        await Promise.race([bot.waitForTicks(1), new Promise(resolve => { tickTimer = setTimeout(resolve, 120); })]);
      } finally { clearTimeout(tickTimer); }
    } else {
      await new Promise(resolve => setTimeout(resolve, 60));
    }
    forceLook = 'ignore';
  }
  const wasSneaking = bot.getControlState?.('sneak') || false;
  try {
    bot.setControlState?.('sneak', Boolean(sneak));
    await bot._genericPlace(block,face,{swingArm:'right',...(delta?{delta}:{}),forceLook});
  } finally { bot.setControlState?.('sneak',wasSneaking); }
}

async function replaceSoilInCreative(bot, pos, targetBlock, { abortSignal } = {}) {
  if (!isCreative(bot) || typeof bot.dig !== 'function') {
    return { ok: false, reason: 'Creative block replacement unavailable.' };
  }
  const { placeBlockSafely } = require('./autobuild-policy');
  const { flyNear } = require('../bot/creative');
  const live = bot.blockAt?.(pos);
  if (!live) return { ok: false, reason: 'Target block is not loaded.' };
  if (live.name === targetBlock) return { ok: true, alreadyCorrect: true };
  const floor = bot.blockAt?.(pos.offset(0, -1, 0));
  if (!floor || floor.boundingBox !== 'block') {
    return { ok: false, reason: 'No solid floor below to safely replace soil block.' };
  }
  if (abortSignal?.aborted) throw Object.assign(new Error('Soil replacement cancelled.'), { code: 'CANCELLED' });
  const originalName = live.name;
  // Step/hover clear if the bot's feet overlap the cell so the server accepts placement.
  const bp = bot.entity?.position;
  if (bp && bp.x + 0.3 > pos.x && bp.x - 0.3 < pos.x + 1 && bp.z + 0.3 > pos.z && bp.z - 0.3 < pos.z + 1 && bp.y < pos.y + 1 && bp.y + 1.8 > pos.y) {
    if (typeof flyNear === 'function') {
      try { await flyNear(bot, pos.offset(0.5, 1.3, 0.5), { range: 0.35, abortSignal, timeoutMs: 2000 }); }
      catch (err) { if (err.code === 'CANCELLED') throw err; }
    }
  }
  await prepareCreativeBreak(bot);
  await bot.dig(live);
  if (!await waitFor(bot, pos, b => isAirLike(b), abortSignal, 1200)) {
    return { ok: false, reason: `Server did not confirm breaking ${originalName} before replacing with ${targetBlock}.` };
  }
  const item = await ensureBuildItem(bot, targetBlock, { abortSignal });
  if (!item) return { ok: false, reason: `Missing creative item ${targetBlock}.` };
  await bot.equip(item, 'hand');
  let placeError = null;
  try {
    await placeBlockSafely(bot, floor, new Vec3(0, 1, 0), {
      options: { swingArm: 'right', delta: new Vec3(0.5, 1, 0.5), forceLook: true },
      usePlaceOptions: Boolean(bot._placeBlockWithOptions),
    });
  } catch (err) {
    placeError = err;
  }
  const replaced = !placeError && await waitFor(bot, pos, b => b?.name === targetBlock, abortSignal, 1200);
  if (replaced) return { ok: true, replaced: true };
  // Roll back with dirt if replacement left an empty hole where soil used to be.
  if (isAirLike(bot.blockAt?.(pos)) && ['dirt', 'coarse_dirt', 'grass_block', 'dirt_path', 'rooted_dirt', 'podzol', 'mycelium'].includes(originalName)) {
    try {
      const rollbackName = ['dirt', 'coarse_dirt', 'grass_block', 'dirt_path'].includes(originalName) ? 'dirt' : originalName;
      const dirt = await ensureBuildItem(bot, rollbackName, { abortSignal });
      if (dirt) {
        await bot.equip(dirt, 'hand');
        await placeBlockSafely(bot, floor, new Vec3(0, 1, 0), {
          options: { swingArm: 'right', delta: new Vec3(0.5, 1, 0.5), forceLook: true },
          usePlaceOptions: Boolean(bot._placeBlockWithOptions),
        });
      }
    } catch (_rollbackErr) {
      // Best-effort rollback only; report original placement failure below.
    }
  }
  return { ok: false, reason: placeError ? placeError.message : `Direct placement of ${targetBlock} was not acknowledged.` };
}

async function finishPlacement(bot, pos, step, props = {}, { abortSignal } = {}) {
  return require('../planning/construction-action-context').withSourceSoilRepair(bot,pos,step,
    ()=>finishPlacementInner(bot,pos,step,props,{abortSignal}));
}
async function finishPlacementInner(bot, pos, step, props = {}, { abortSignal } = {}) {
  const name = step.block;
  let live = bot.blockAt?.(pos);
  if (!live) return;
  const fail = reason => { throw Object.assign(new Error(`${name} at ${pos}: ${reason}; the existing block was preserved.`),{code:'BLOCK_CONFIGURATION_NOT_VERIFIED'}); };
  if (name.endsWith('_slab') && props.type === 'double' && live.name === name && live.getProperties?.().type !== 'double') {
    const bottom = live.getProperties?.().type === 'bottom';
    await useOn(bot,live,new Vec3(0,bottom?1:-1,0),{abortSignal,item:step.item||name,delta:new Vec3(0.5,bottom?1:0,0.5)});
    if (!await waitFor(bot,pos,b=>b.name===name&&b.getProperties?.().type==='double',abortSignal)) fail('second slab was not acknowledged');
  }
  if (name.startsWith('potted_') && live.name === 'flower_pot') {
    await useOn(bot,live,new Vec3(0,1,0),{abortSignal,item:plantItem(name)});
    if (!await waitFor(bot,pos,b=>b.name===name,abortSignal)) fail('plant insertion was not acknowledged');
  }
  if (['water_cauldron','lava_cauldron','powder_snow_cauldron'].includes(name) && live.name === 'cauldron') {
    if (name==='water_cauldron'&&Number(props.level||3)!==3) fail('partial cauldron levels require a potion adapter');
    const item = { water_cauldron:'water_bucket',lava_cauldron:'lava_bucket',powder_snow_cauldron:'powder_snow_bucket' }[name];
    await useOn(bot,live,new Vec3(0,1,0),{abortSignal,item});
    if (!await waitFor(bot,pos,b=>b.name===name&&(props.level===undefined||String(b.getProperties?.().level)===String(props.level)),abortSignal)) fail('bucket fill was not acknowledged');
  }
  if (name.endsWith('_copper_golem_statue') || name==='copper_golem_statue') {
    if (!props.copper_golem_pose || live.name!==name) return;
    for (let attempt=0;attempt<4;attempt++) {
      live=bot.blockAt(pos);
      if (live?.getProperties?.().copper_golem_pose===props.copper_golem_pose) return;
      const before=live?.getProperties?.().copper_golem_pose;
      if (live?.name!==name) fail('statue disappeared while configuring');
      await useOn(bot,live,new Vec3(0,1,0),{abortSignal,item:'stick'});
      if (!await waitFor(bot,pos,b=>b.name===name&&b.getProperties?.().copper_golem_pose!==before,abortSignal)) fail('pose change was not acknowledged');
    }
    if (bot.blockAt(pos)?.getProperties?.().copper_golem_pose!==props.copper_golem_pose) fail('requested pose was not reached');
  }
  if (name === 'farmland' && TILLABLE_TO_FARMLAND.has(live.name)) {
    const above = bot.blockAt?.(pos.offset(0, 1, 0));
    if (above && !isAirLike(above) && above.boundingBox !== 'empty') return;
    let tillError = null;
    try {
      const hoe = findTool(bot, '_hoe') || 'iron_hoe';
      for (let attempt = 0; attempt < 2; attempt++) {
        live = bot.blockAt(pos);
        if (!live || live.name === 'farmland') return;
        if (!TILLABLE_TO_FARMLAND.has(live.name)) {
          tillError = `expected tillable soil, found ${live.name}`;
          break;
        }
        const beforeName = live.name;
        await useOn(bot, live, new Vec3(0, 1, 0), { abortSignal, item: hoe, delta: new Vec3(0.5, 1, 0.5), syncLook: true });
        if (!await waitFor(bot, pos, b => b.name !== beforeName, abortSignal, 800)) {
          tillError = 'hoe tilling was not acknowledged';
          break;
        }
      }
      if (bot.blockAt(pos)?.name === 'farmland') return;
      tillError = tillError || 'soil did not convert to farmland';
    } catch (err) {
      if (err.code === 'CANCELLED') throw err;
      tillError = err.message;
    }
    if (isCreative(bot)) {
      const replaced = await replaceSoilInCreative(bot, pos, 'farmland', { abortSignal });
      if (replaced.ok) return;
      fail(`${tillError}; creative replace failed: ${replaced.reason}`);
    }
    fail(tillError);
  }
  if (name === 'dirt_path' && FLATTENABLE_TO_PATH.has(live.name)) {
    const above = bot.blockAt?.(pos.offset(0, 1, 0));
    if (above && !isAirLike(above) && above.boundingBox !== 'empty') return;
    let pathError = null;
    try {
      const shovel = findTool(bot, '_shovel') || 'iron_shovel';
      await useOn(bot, live, new Vec3(0, 1, 0), { abortSignal, item: shovel, delta: new Vec3(0.5, 1, 0.5), syncLook: true });
      if (await waitFor(bot, pos, b => b.name === 'dirt_path', abortSignal, 800)) return;
      pathError = 'shovel pathing was not acknowledged';
    } catch (err) {
      if (err.code === 'CANCELLED') throw err;
      pathError = err.message;
    }
    if (isCreative(bot)) {
      const replaced = await replaceSoilInCreative(bot, pos, 'dirt_path', { abortSignal });
      if (replaced.ok) return;
      fail(`${pathError}; creative replace failed: ${replaced.reason}`);
    }
    fail(pathError);
  }
  if (isCandleBlock(name) && live.name === name) {
    const targetCount = Math.min(4, Math.max(1, Number(props.candles || 1)));
    for (let attempt = 0; attempt < 3; attempt++) {
      live = bot.blockAt(pos);
      if (!live || live.name !== name) fail('candle disappeared while stacking');
      const currentCount = Number(live.getProperties?.().candles || 1);
      if (currentCount >= targetCount) break;
      await useOn(bot, live, new Vec3(0, 1, 0), { abortSignal, item: name, delta: new Vec3(0.5, 0.4, 0.5), syncLook: true });
      if (!await waitFor(bot, pos, b => Number(b.getProperties?.().candles || 1) > currentCount, abortSignal, 800)) {
        fail('adding extra candle was not acknowledged');
      }
    }
    if (Number(bot.blockAt(pos)?.getProperties?.().candles || 1) < targetCount) fail('requested candle count was not reached');
    if (String(props.lit) === 'true' && String(bot.blockAt(pos)?.getProperties?.().lit) !== 'true') {
      live = bot.blockAt(pos);
      await useOn(bot, live, new Vec3(0, 1, 0), { abortSignal, item: 'flint_and_steel', delta: new Vec3(0.5, 0.4, 0.5), syncLook: true });
      if (!await waitFor(bot, pos, b => String(b.getProperties?.().lit) === 'true', abortSignal, 800)) {
        fail('lighting candle with flint_and_steel was not acknowledged');
      }
    }
  }
}

/**
 * Safely waterlog a block that is enclosed on all four horizontal sides and
 * has a solid floor below (e.g. a trapdoor inside a farm plot):
 *   1. Remove dry block temporarily (if present)
 *   2. Place a water source into the sealed 1x1x1 hole (zero spill risk)
 *   3. Place the target block directly into the water so Java sets waterlogged=true
 */
async function placeEnclosedWaterlogged(bot, pos, step, props = {}, { abortSignal } = {}) {
  const { prepareCreativeBreak, isCreative: creativeMode, flyNear } = require('../bot/creative');
  const { placeWithState, referenceClickPoints, setOpenState } = require('./autobuild-policy');
  const { legalReferenceDirection, isUsableReference } = require('./state-policy');
  const { matchesBlock } = require('./schematic-library');
  const sideDirs = [new Vec3(1, 0, 0), new Vec3(-1, 0, 0), new Vec3(0, 0, 1), new Vec3(0, 0, -1)];
  const isSourceWater = b => b?.name === 'water' && Number(b.getProperties?.().level ?? 0) === 0;
  const floor = bot.blockAt?.(pos.offset(0, -1, 0));
  if (!floor || floor.boundingBox !== 'block') return { ok: false, reason: 'Floor below is not solid; skipped to prevent water draining.' };
  const enclosed = sideDirs.every(d => {
    const n = bot.blockAt?.(pos.plus(d));
    return n && n.boundingBox === 'block';
  });
  if (!enclosed) return { ok: false, reason: 'Position is not enclosed on all 4 sides; skipped to prevent water spilling.' };
  const current = bot.blockAt(pos);
  if (current && matchesBlock(current, step)) return { ok: true, alreadyCorrect: true };

  // Never break an already-waterlogged target just to toggle open/closed.
  if (current && current.name === step.block && String(current.getProperties?.().waterlogged) === 'true') {
    const liveProps = current.getProperties?.() || {};
    const onlyOpenDiffers = Object.entries(props).every(
      ([k, v]) => k === 'open' || k === 'powered' || String(liveProps[k]) === String(v)
    );
    if (onlyOpenDiffers && props.open !== undefined && String(liveProps.open) !== String(props.open) && typeof bot.activateBlock === 'function') {
      await setOpenState(bot, current, props, { abortSignal });
      if (await waitFor(bot, pos, b => matchesBlock(b, step), abortSignal, 2000)) return { ok: true };
    }
    const after = bot.blockAt(pos);
    return matchesBlock(after, step)
      ? { ok: true, alreadyCorrect: true }
      : { ok: false, reason: `${step.block} is already waterlogged but state differs: expected ${JSON.stringify(props)}, actual ${JSON.stringify(after?.getProperties?.() || {})}.` };
  }

  // Find a legal side reference face for placing the block back into the water.
  let chosenRef = null;
  for (const dir of sideDirs) {
    if (!legalReferenceDirection(step.block, props, dir)) continue;
    const neighbor = bot.blockAt(pos.plus(dir));
    if (!isUsableReference(neighbor)) continue;
    const faceVector = dir.scaled(-1);
    const points = referenceClickPoints(neighbor, faceVector, props, step.block);
    if (points.length) {
      chosenRef = { referenceBlock: neighbor, faceVector, delta: points[0] };
      break;
    }
  }
  if (!chosenRef) return { ok: false, reason: 'No legal side reference face for re-placing the waterlogged block.' };

  // In creative, hover directly over the hole so the water-bucket ray goes
  // straight down onto the floor inside the 1x1x1 pocket and never hits the rim.
  if (creativeMode(bot) && typeof flyNear === 'function' && bot.entity?.position) {
    try {
      await flyNear(bot, pos.offset(0.5, 1.8, 0.5), { range: 0.45, abortSignal, timeoutMs: 3000 });
    } catch (err) {
      if (err.code === 'CANCELLED') throw err;
      // Continue with current position if flyNear isn't needed/available.
    }
  }

  if (current && current.name === step.block && typeof bot.dig === 'function') {
    await prepareCreativeBreak(bot);
    await bot.dig(current);
    if (!await waitFor(bot, pos, b => isAirLike(b) || isSourceWater(b), abortSignal, 2000)) {
      return { ok: false, reason: 'Server did not confirm removing the dry block before placing water.' };
    }
  }

  // Fill the sealed 1x1x1 hole with a water SOURCE block (level 0) first.
  if (!isSourceWater(bot.blockAt(pos))) {
    const bucket = await ensureBuildItem(bot, 'water_bucket', { abortSignal });
    if (!bucket) return { ok: false, reason: 'Missing water_bucket.' };
    await bot.equip(bucket, 'hand');
    if (typeof bot.lookAt === 'function') {
      await bot.lookAt(pos.offset(0.5, 0.05, 0.5), true);
      if (typeof bot.waitForTicks === 'function') {
        let tickTimer;
        try {
          await Promise.race([bot.waitForTicks(1), new Promise(resolve => { tickTimer = setTimeout(resolve, 150); })]);
        } finally { clearTimeout(tickTimer); }
      } else {
        await new Promise(resolve => setTimeout(resolve, 200));
      }
    }
    if (abortSignal?.aborted) throw Object.assign(new Error('Waterlogging cancelled.'), { code: 'CANCELLED' });
    if (typeof bot.activateItem !== 'function') return { ok: false, reason: 'activateItem unavailable.' };
    bot.activateItem(false);
    if (!await waitFor(bot, pos, b => isSourceWater(b), abortSignal, 3000)) {
      const got = bot.blockAt(pos);
      return { ok: false, reason: `Water source placement inside sealed hole was not acknowledged (found ${got?.name || 'unloaded'} ${JSON.stringify(got?.getProperties?.() || {})}).` };
    }
  }

  // Place the target block directly into the water source.
  const item = await ensureBuildItem(bot, step.item || step.block, { abortSignal });
  if (!item) return { ok: false, reason: `Missing ${step.item || step.block}.` };
  await bot.equip(item, 'hand');
  await placeWithState(bot, chosenRef.referenceBlock, chosenRef.faceVector, step, props, chosenRef.delta, { abortSignal });
  const placedTarget = await waitFor(bot, pos, b => b?.name === step.block, abortSignal, 3500);
  if (!placedTarget) {
    const got = bot.blockAt(pos);
    return { ok: false, reason: `Tried to place ${step.block} in water but found ${got?.name || 'unloaded'} ${JSON.stringify(got?.getProperties?.() || {})}.` };
  }
  let live = bot.blockAt(pos);
  if (matchesBlock(live, step)) return { ok: true };
  // If placed waterlogged with the wrong open/closed state, toggle it in-place without breaking the water source.
  if (String(live.getProperties?.().waterlogged) === 'true' && props.open !== undefined && String(live.getProperties?.().open) !== String(props.open) && typeof bot.activateBlock === 'function') {
    await setOpenState(bot, live, props, { abortSignal });
    if (await waitFor(bot, pos, b => matchesBlock(b, step), abortSignal, 2000)) return { ok: true };
    live = bot.blockAt(pos);
  }
  if (await waitFor(bot, pos, b => matchesBlock(b, step), abortSignal, 1500)) return { ok: true };
  live = bot.blockAt(pos);
  return {
    ok: false,
    reason: `Placed ${step.block} in water but state did not match: expected ${JSON.stringify(props)}, actual ${live ? `${live.name} ${JSON.stringify(live.getProperties?.() || {})}` : 'unloaded'}.`,
  };
}

module.exports = { finishPlacement, extraMaterials, useOn, isConfigurationBase, isTillableBase, isCandleBase, isCandleBlock, placeEnclosedWaterlogged, replaceSoilInCreative };
