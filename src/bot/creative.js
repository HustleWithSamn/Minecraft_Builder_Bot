'use strict';

const { Vec3 } = require('vec3');
const { goals } = require('mineflayer-pathfinder');
const { normalizeMinecraftName } = require('../utils/validation');
const { isDeepStrictEqual } = require('node:util');

const states = new WeakMap();
const error = (code, message) => Object.assign(new Error(message), { code });
const isCreative = bot => bot?.game?.gameMode === 'creative' || bot?.game?.gameMode === 1;
const itemIdentity = item => item ? { name: item.name, type: item.type, metadata: item.metadata, nbt: structuredClone(item.nbt || null), components: structuredClone(item.components || []), removedComponents: structuredClone(item.removedComponents || []) } : null;

function stateFor(bot) {
  if (!states.has(bot)) {
    const state = { slot: null, item: null, flying: false };
    states.set(bot, state);
    const reset = () => {
      if (state.flying) bot.creative?.stopFlying?.();
      state.flying = false;
      if (bot.entity) bot.entity.flying = false;
      if (!isCreative(bot) && bot.abilities?.flying && typeof bot._client?.write === 'function') {
        try {
          bot._client.write('abilities', { flags: 0 });
          bot.abilities.flying = false;
        } catch (_err) {
          // Ignore protocol write errors during disconnect or mode transitions.
        }
      }
    };
    bot.on?.('game', () => { if (!isCreative(bot)) reset(); });
    bot.on?.('end', reset);
    bot.on?.('respawn', reset);
  }
  return states.get(bot);
}

function capabilities(bot) {
  const creative = isCreative(bot);
  return { creative, unlimitedMaterials: creative && Boolean(bot.creative?.setInventorySlot),
    canFly: creative && Boolean(bot.creative?.startFlying), flying: states.get(bot)?.flying || false };
}

const preventsCreativeBreaking = item => /(?:_sword|_spear)$/.test(item?.name || '') || ['trident', 'mace', 'debug_stick', 'spear'].includes(item?.name);

async function prepareCreativeBreak(bot) {
  if (!isCreative(bot) || !preventsCreativeBreaking(bot.heldItem)) return;
  const harmless = bot.inventory?.items?.().find(item => !preventsCreativeBreaking(item));
  const slots = bot.inventory?.slots || [];
  const emptyHotbar = Array.from({ length: 9 }, (_, i) => i + 36).find(slot => !slots[slot]);
  if (harmless) await bot.equip(harmless, 'hand');
  else if (emptyHotbar !== undefined && bot.setQuickBarSlot) await bot.setQuickBarSlot(emptyHotbar - 36);
  else if (bot.unequip && Array.from({ length: 36 }, (_, i) => i + 9).some(slot => !slots[slot])) await bot.unequip('hand');
  if (preventsCreativeBreaking(bot.heldItem)) throw error('CREATIVE_BREAK_ITEM_BLOCKED', 'Select an empty hand or ordinary item; the held weapon/debug stick prevents creative block breaking.');
}

// A separate empty scratch slot is recycled; never replace the player's equipment or inventory.
const inventoryQueues = new WeakMap();
function discardBuildItem(bot) {
  const previous = inventoryQueues.get(bot) || Promise.resolve();
  const pending = previous.then(async () => {
    if (!isCreative(bot) || !bot.creative?.setInventorySlot) return;
    const state = states.get(bot);
    if (!state?.itemIdentity) return;
    const slots = bot.inventory?.slots || [];
    const matches = Array.from({ length: 36 }, (_, i) => i + 9)
      .filter(slot => isDeepStrictEqual(itemIdentity(slots[slot]), state.itemIdentity));
    if (matches.length !== 1) return;
    await bot.creative.setInventorySlot(matches[0], null);
    if (slots[matches[0]]) throw error('CREATIVE_DISCARD_REJECTED', 'Server did not confirm deletion of the temporary building stack.');
    state.slot = null;
    state.item = null;
    state.itemIdentity = null;
  });
  inventoryQueues.set(bot, pending.catch(() => {}));
  return pending;
}
function ensureBuildItem(bot, name, options = {}) {
  const previous = inventoryQueues.get(bot) || Promise.resolve();
  const pending = previous.then(() => supplyItem(bot, name, options));
  inventoryQueues.set(bot, pending.catch(() => {}));
  return pending;
}

async function supplyItem(bot, name, { abortSignal, retain = false, count = 1, components = null } = {}) {
  if (abortSignal?.aborted) throw error('CANCELLED', 'Build cancelled.');
  name = normalizeMinecraftName(name);
  if(components)components=require('./creative-components').encode(bot,components);
  const existing = bot.inventory?.items?.().find(item => item.name === name && item.count > 0 && (!components || require('./creative-components').equal(bot,item.components,components)));
  if (existing && (!retain || existing.count >= count)) return existing;
  if (!isCreative(bot)) return null;
  if (!bot.creative?.setInventorySlot) throw error('CREATIVE_UNAVAILABLE', 'Creative inventory API is unavailable.');
  const definition = bot.registry?.itemsByName?.[name];
  if (!definition) throw error('UNKNOWN_CREATIVE_ITEM', `No placeable item named ${name} exists in this Minecraft version.`);
  const state = stateFor(bot), slots = bot.inventory?.slots;
  if (!slots) throw error('CREATIVE_UNAVAILABLE', 'Player inventory is unavailable.');
  // equip() can swap a material from the scratch slot into the selected hotbar
  // slot. Follow that material instead of abandoning a new stack on every swap.
  if (!retain && state.itemIdentity && state.slot !== null &&
      !isDeepStrictEqual(itemIdentity(slots[state.slot]), state.itemIdentity)) {
    const matches = Array.from({ length: 36 }, (_, i) => i + 9)
      .filter(slot => isDeepStrictEqual(itemIdentity(slots[slot]), state.itemIdentity));
    if (matches.length === 1) state.slot = matches[0];
  }
  if (retain || state.slot === null || (slots[state.slot] && !isDeepStrictEqual(itemIdentity(slots[state.slot]), state.itemIdentity))) {
    state.slot = [...Array.from({ length: 9 }, (_, i) => i + 36), ...Array.from({ length: 27 }, (_, i) => i + 9)]
      .find(slot => !slots[slot]) ?? null;
  }
  if (state.slot === null && !retain) {
    // Recover old creative leftovers, preserving equipment and customized items.
    const disposable = Array.from({ length: 36 }, (_, i) => i + 9).find(slot => {
      const item = slots[slot];
      return item && bot.registry?.blocksByName?.[item.name] &&
        !/chest|shulker|barrel|bundle/.test(item.name) && !item.nbt &&
        !(item.components?.length) && !(item.removedComponents?.length);
    });
    if (disposable !== undefined) {
      await bot.creative.setInventorySlot(disposable, null);
      if (abortSignal?.aborted) throw error('CANCELLED', 'Build cancelled.');
      if (!isCreative(bot)) throw error('GAME_MODE_CHANGED', 'Creative mode ended during material cleanup.');
      if (slots[disposable]) throw error('CREATIVE_DISCARD_REJECTED', 'Server did not confirm deletion of the old building stack.');
      state.slot = disposable;
    }
  }
  if (state.slot === null) throw error('CREATIVE_INVENTORY_FULL', 'No disposable plain building stack or empty slot is available. Equipment and customized items were preserved.');
  const maxStack = Math.max(1, Number(definition.stackSize) || 64);
  let item;
  try {
    const Item = require('prismarine-item')(bot.registry);
    item = new Item(definition.id, maxStack, 0);
  } catch (_err) {
    item = {
      type: definition.id,
      id: definition.id,
      name,
      displayName: definition.displayName || name,
      count: maxStack,
      stackSize: maxStack,
      metadata: 0,
    };
  }
  if(components){
    if(!Array.isArray(item.components))throw error('CREATIVE_COMPONENTS_UNSUPPORTED','Configured creative items require item component support.');
    item.components=components.map(c=>({...c,data:Buffer.isBuffer(c.data)?Buffer.from(c.data):structuredClone(c.data)}));
    item.componentMap=new Map(item.components.map(component=>[component.type,component]));
  }
  // Mineflayer Item.equal currently ignores components. Clear only our scratch
  // stack first so a new custom name cannot be skipped as an "equal" item.
  if(components&&slots[state.slot]){
    await bot.creative.setInventorySlot(state.slot,null);
    if(slots[state.slot])throw error('CREATIVE_DISCARD_REJECTED','Configured material scratch slot was not cleared.');
    if(abortSignal?.aborted)throw error('CANCELLED','Configured item grant cancelled.');
  }
  await bot.creative.setInventorySlot(state.slot, item);
  if (abortSignal?.aborted) throw error('CANCELLED', 'Build cancelled.');
  if (!isCreative(bot)) throw error('GAME_MODE_CHANGED', 'Creative mode ended during material selection.');
  const confirmed = slots[state.slot];
  if (confirmed?.name !== name || confirmed.count < 1) throw error('CREATIVE_ITEM_REJECTED', `Server did not accept creative item ${name}.`);
  if(components&&!require('./creative-components').equal(bot,confirmed.components,components))throw error('CREATIVE_COMPONENTS_REJECTED','Server did not confirm the configured item components.');
  state.item = retain ? null : confirmed;
  state.itemIdentity = retain ? null : itemIdentity(confirmed);
  return confirmed;
}

// Check the entire player volume, including partial collision shapes and unloaded chunks.
function clearBody(bot, position) {
  const minY = bot.game?.minY ?? -64, maxY = minY + (bot.game?.height ?? 384);
  if (position.y < minY || position.y + 1.8 > maxY) return false;
  const min = position.offset(-0.3, 0.01, -0.3), max = position.offset(0.3, 1.79, 0.3);
  const minBlockY = Math.floor(min.y);
  // Check 1 block below min.y so 1.5-tall blocks (walls, fences, gates) projecting upward are caught.
  const yStart = Math.max(minY, minBlockY - 1);
  for (let x = Math.floor(min.x); x <= Math.floor(max.x); x++)
    for (let y = yStart; y <= Math.floor(max.y); y++)
      for (let z = Math.floor(min.z); z <= Math.floor(max.z); z++) {
        const block = bot.blockAt(new Vec3(x, y, z));
        if (!block) {
          if (y < minBlockY) continue;
          return false;
        }
        // Lava has no solid collision. Creative bots are fire-immune and must
        // be able to leave a farm's lava chamber after reconnecting there.
        // Survival still rejects lava, and every mode checks solid shapes.
        if (y >= minBlockY && /^(?:lava|flowing_lava|fire|soul_fire|cactus)$/.test(block.name) &&
            !(isCreative(bot) && /^(?:lava|flowing_lava)$/.test(block.name))) return false;
        const shapes = block.shapes || (block.boundingBox === 'block' ? [[0, 0, 0, 1, 1, 1]] : []);
        if (shapes.some(s => max.x > x + s[0] && min.x < x + s[3] && max.y > y + s[1] && min.y < y + s[4] && max.z > z + s[2] && min.z < z + s[5])) return false;
      }
  return true;
}

function clearSegment(bot, from, to) {
  const steps = Math.max(1, Math.ceil(from.distanceTo(to) / 0.25));
  for (let i = 1; i <= steps; i++) if (!clearBody(bot, from.plus(to.minus(from).scaled(i / steps)))) return false;
  return true;
}

function findClearGridEntry(bot, point, allowCurrentPoint = false) {
  const base = point.floored().offset(0.5, 0, 0.5);
  if (clearSegment(bot, point, base)) return base;
  const candidates = [];
  for (const dy of [0, 0.5, -0.5, 1, -1]) {
    for (const dx of [-1, 0, 1]) {
      for (const dz of [-1, 0, 1]) {
        const adj = base.offset(dx, dy, dz);
        if (adj.equals(base)) continue;
        if (!clearBody(bot, adj)) continue;
        if (allowCurrentPoint ? clearBody(bot, point.plus(adj.minus(point).scaled(0.5))) : clearSegment(bot, point, adj)) {
          candidates.push(adj);
        }
      }
    }
  }
  candidates.sort((a, b) => a.distanceTo(point) - b.distanceTo(point));
  return candidates[0] || null;
}

function flightRoute(bot, target, { deadlineAt = Infinity, abortSignal } = {}) {
  const checkBudget = () => {
    if (abortSignal?.aborted) throw error('CANCELLED', 'Flight route planning cancelled.');
    if (Date.now() >= deadlineAt) throw error('FLIGHT_TIMEOUT', 'Creative flight route planning exceeded its time budget.');
  };
  const finish = route => { checkBudget(); return route; };
  checkBudget();
  const from = bot.entity.position.clone();
  if (!clearBody(bot, target)) throw error('FLIGHT_BLOCKED', 'Flight destination is obstructed or unloaded.');
  if (clearSegment(bot, from, target)) return finish([target]);
  // Horizontal L-routes & bounded vertical detours handle porches, ceilings, walls, and doorways without noclip.
  const lRoutes = [
    [new Vec3(target.x, from.y, from.z), target],
    [new Vec3(from.x, from.y, target.z), target],
  ];
  for (const route of lRoutes) {
    checkBudget();
    if (route.every((p, i) => clearSegment(bot, i ? route[i - 1] : from, p))) return finish(route);
  }
  for (const lift of [1, 2, -1, -2, 3, -3, 6, 12, 20]) {
    checkBudget();
    const y = lift < 0 ? Math.min(from.y, target.y) + lift : Math.max(from.y, target.y) + lift;
    const route = [new Vec3(from.x, y, from.z), new Vec3(target.x, y, target.z), target];
    if (route.every((p, i) => clearSegment(bot, i ? route[i - 1] : from, p))) return finish(route);
  }
  const start = findClearGridEntry(bot, from, true);
  const end = findClearGridEntry(bot, target, false);
  if (!start || !end) throw error('FLIGHT_BLOCKED', 'No clear flight entry or exit.');
  const key = p => `${p.x},${p.y},${p.z}`;
  // Half-height floors and stairs can leave no valid integer-height passage.
  // Keep fractional Y nodes and use a heap/parent chain so searching them does
  // not copy every route or scan the whole frontier for every expansion.
  const heuristic = p => Math.abs(p.x-end.x)+Math.abs(p.y-end.y)+Math.abs(p.z-end.z);
  const open = [];
  const push = node => {
    let i=open.length;open.push(node);
    while(i>0){const parent=(i-1)>>1;if(open[parent].f<=node.f)break;open[i]=open[parent];i=parent;}open[i]=node;
  };
  const pop = () => {
    const head=open[0],tail=open.pop();
    if(open.length){let i=0;while(i*2+1<open.length){let child=i*2+1;if(child+1<open.length&&open[child+1].f<open[child].f)child++;if(open[child].f>=tail.f)break;open[i]=open[child];i=child;}open[i]=tail;}
    return head;
  };
  push({ p: start, g: 0, f: heuristic(start), parent: null });
  const visited = new Map([[key(start), 0]]);
  for (let count = 0; open.length && count < 8000; count++) {
    if ((count & 15) === 0) checkBudget();
    const node = pop();
    if(node.g>visited.get(key(node.p)))continue;
    if (node.p.equals(end)) {
      const route=[];for(let step=node;step;step=step.parent)route.push(step.p);
      return finish([...route.reverse(), target]);
    }
    for (const [x, y, z] of [[1, 0, 0], [-1, 0, 0], [0, 0.5, 0], [0, -0.5, 0], [0, 0, 1], [0, 0, -1]]) {
      const p = node.p.offset(x, y, z), g = node.g + Math.abs(x)+Math.abs(y)+Math.abs(z);
      if (g > from.distanceTo(target) + 48 || (visited.get(key(p)) ?? Infinity) <= g || !clearSegment(bot, node.p, p)) continue;
      visited.set(key(p), g);
      push({ p, g, f: g + heuristic(p), parent: node });
    }
  }
  throw error('FLIGHT_BLOCKED', 'No loaded collision-free flight route; move closer or clear access.');
}

function pause(ms, signal) {
  return new Promise(resolve => {
    const done = () => { clearTimeout(timer); signal?.removeEventListener('abort', done); resolve(); };
    const timer = setTimeout(done, ms);
    signal?.addEventListener('abort', done, { once: true });
    if (signal?.aborted) done();
  });
}

function startCreativeHover(bot) {
  if (!isCreative(bot) || !bot.creative?.startFlying) throw error('CREATIVE_REQUIRED', 'Flight requires server-confirmed creative mode.');
  const state = stateFor(bot);
  bot.pathfinder?.setGoal?.(null);
  bot.clearControlStates?.();
  bot.creative.startFlying();
  state.flying = true;
  if (bot.entity) {
    bot.entity.velocity = new Vec3(0, 0, 0);
    if (bot.abilities?.mayFly) bot.entity.flying = true;
  }
  // Mineflayer's creative.startFlying() only zeroes local gravity; inform the server so it allows mid-air steps.
  if (bot.abilities?.mayFly && !bot.abilities.flying && typeof bot._client?.write === 'function') {
    try {
      bot._client.write('abilities', { flags: 2 });
      bot.abilities.flying = true;
    } catch (_err) {
      // Fall back to local zero-gravity hover if protocol write fails.
    }
  }
  return state;
}

const AIR_LIKE_NAMES = new Set(['air', 'cave_air', 'void_air', 'water', 'flowing_water']);
const isAirLike = (block) => Boolean(block && AIR_LIKE_NAMES.has(block.name));

function exposedHitPoints(bot, target, { referenceBlock, faceVector, delta } = {}) {
  if (referenceBlock && faceVector) {
    return [{
      hit: delta ? referenceBlock.position.plus(delta) : referenceBlock.position.offset(0.5, 0.5, 0.5).plus(faceVector.scaled(0.5)),
      allowed: referenceBlock.position,
    }];
  }
  const points = [{ hit: target.offset(0.5, 0.5, 0.5), allowed: target }];
  for (const dir of [
    new Vec3(0, 1, 0), new Vec3(1, 0, 0), new Vec3(-1, 0, 0),
    new Vec3(0, 0, 1), new Vec3(0, 0, -1), new Vec3(0, -1, 0),
  ]) {
    const neighbor = bot.blockAt?.(target.plus(dir));
    if (!neighbor || neighbor.boundingBox !== 'block') {
      points.push({
        hit: target.offset(0.5, 0.5, 0.5).plus(dir.scaled(0.45)),
        allowed: target,
      });
    }
  }
  return points;
}

function canHitAnyPoint(bot, position, hitPoints, target, { requireNoOverlap = false, placementGoal = null, blockHeight = 1, maxReach = 4.5, maxAboveEyeDelta = 3.7 } = {}) {
  if (requireNoOverlap) {
    const overlapsTarget =
      position.x + 0.3 > target.x && position.x - 0.3 < target.x + 1 &&
      position.z + 0.3 > target.z && position.z - 0.3 < target.z + 1 &&
      position.y + 1.8 > target.y && position.y < target.y + blockHeight;
    if (overlapsTarget) return false;
  }
  const eye = position.offset(0, bot.entity.eyeHeight ?? 1.62, 0);
  if (placementGoal) {
    const visible = placementGoal.getFaceAndRef(eye);
    if (!visible) return false;
    // GoalPlaceBlock has already selected a usable face at this viewpoint.
    // Testing a different, hidden reference forces unnecessary repositioning.
    hitPoints = [{ hit: visible.to, allowed: visible.ref }];
  }
  const pointsToTest = bot.world?.raycast ? hitPoints : hitPoints.slice(0, 1);
  for (const { hit, allowed } of pointsToTest) {
    const delta = hit.minus(eye), distance = delta.norm();
    if (distance > maxReach) continue;
    if (requireNoOverlap && (eye.y - hit.y) > maxAboveEyeDelta) continue;
    if (bot.world?.raycast && distance > 0.01) {
      const obstruction = bot.world.raycast(eye, delta.scaled(1 / distance), distance - 0.01);
      if (obstruction?.position && !obstruction.position.equals(allowed)) continue;
    }
    return true;
  }
  return false;
}

function canReachBlock(bot, target) {
  return Boolean(bot.entity?.position) && canHitAnyPoint(bot, bot.entity.position, exposedHitPoints(bot, target), target);
}

async function flyTo(bot, target, { abortSignal, timeoutMs = 15000, maxDistance = 150 } = {}) {
  if (!isCreative(bot) || !bot.creative?.startFlying) throw error('CREATIVE_REQUIRED', 'Flight requires server-confirmed creative mode.');
  if (!bot.entity || ![target.x, target.y, target.z].every(Number.isFinite)) throw error('INVALID_FLIGHT_TARGET', 'Flight requires a spawned bot and finite coordinates.');
  if (bot.entity.position.distanceTo(target) > maxDistance) throw error('FLIGHT_TOO_FAR', 'Flight exceeds the configured navigation distance.');
  if (abortSignal?.aborted) throw error('CANCELLED', 'Flight cancelled.');
  // Route search is part of the deadline. Previously its synchronous 8000-node
  // search happened before the timeout even began, stalling the bot's loop.
  const deadline = Date.now() + timeoutMs;
  const route = flightRoute(bot, target, { deadlineAt: Math.min(deadline, Date.now() + 500), abortSignal });
  const state = stateFor(bot), dimension = bot.game?.dimension;
  let forcedMoves = 0;
  const onForcedMove = () => { forcedMoves += 1; };
  bot.on?.('forcedMove', onForcedMove);
  startCreativeHover(bot);
  try {
    for (const point of route) {
      let bestDist = Infinity;
      let stagnantSteps = 0;
      while (bot.entity.position.distanceTo(point) > 0.01) {
        if (abortSignal?.aborted) throw error('CANCELLED', 'Flight cancelled.');
        if (!isCreative(bot)) throw error('GAME_MODE_CHANGED', 'Creative mode ended during flight.');
        if (!state.flying || bot.game?.dimension !== dimension) throw error('FLIGHT_INTERRUPTED', 'Connection, spawn or dimension changed during flight.');
        if (Date.now() > deadline) throw error('FLIGHT_TIMEOUT', 'Creative flight timed out.');
        const from = bot.entity.position, delta = point.minus(from), norm = delta.norm();
        if (norm < bestDist - 0.02) {
          bestDist = norm;
          stagnantSteps = 0;
        } else {
          stagnantSteps += 1;
        }
        if (forcedMoves >= 4 || stagnantSteps >= 20) {
          throw error('FLIGHT_BLOCKED', 'Creative flight path was blocked or corrected by the server.');
        }
        const next = norm <= 0.5 ? point.clone() : from.plus(delta.scaled(0.5 / norm));
        if (!clearBody(bot, next) || (clearBody(bot, from) && !clearSegment(bot, from, next))) throw error('FLIGHT_BLOCKED', 'Flight path became blocked or unloaded.');
        // Short-step position control with collision/cancellation checks at ~11.9 blocks/s vanilla-safe creative cruise speed.
        bot.creative.startFlying();
        bot.entity.velocity = new Vec3(0, 0, 0); bot.entity.position = next;
        await pause(42, abortSignal);
      }
    }
    await pause(bot?._client ? 150 : 100, abortSignal);
    if (abortSignal?.aborted) throw error('CANCELLED', 'Flight cancelled.');
    if (!isCreative(bot)) throw error('GAME_MODE_CHANGED', 'Creative mode ended during flight.');
    if (bot.entity.position.distanceTo(target) > 0.75) throw error('FLIGHT_NOT_VERIFIED', 'Server corrected the flight position.');
  } finally {
    bot.removeListener?.('forcedMove', onForcedMove);
    if (bot.entity) bot.entity.velocity = new Vec3(0, 0, 0);
    // Hover in creative so cancellation/build completion does not drop the bot from a roof.
    if (!isCreative(bot)) {
      bot.creative.stopFlying();
      state.flying = false;
      if (bot.entity) bot.entity.flying = false;
    }
  }
}

function findClearFlightTargets(bot, target, range = 0) {
  const candidates = [];
  const seen = new Set();
  const push = (p) => {
    const k = `${p.x.toFixed(2)},${p.y.toFixed(2)},${p.z.toFixed(2)}`;
    if (seen.has(k)) return;
    seen.add(k);
    if (clearBody(bot, p)) candidates.push(p);
  };
  const centered = new Vec3(Math.floor(target.x) + 0.5, target.y, Math.floor(target.z) + 0.5);
  const integerXZ = target.x === Math.floor(target.x) && target.z === Math.floor(target.z);
  if (range > 0 && integerXZ) {
    push(centered);
    push(target);
  } else {
    push(target);
    if (range > 0) push(centered);
  }
  if (range > 0) {
    const maxR = Math.min(4, Math.ceil(range));
    const maxDist = Math.max(1.5, range);
    const extras = [];
    for (let dy = -1; dy <= 2; dy++) {
      for (let dx = -maxR; dx <= maxR; dx++) {
        for (let dz = -maxR; dz <= maxR; dz++) {
          const p = new Vec3(centered.x + dx, target.y + dy, centered.z + dz);
          if (p.distanceTo(target) <= maxDist + 0.5) extras.push(p);
        }
      }
    }
    extras.sort((a, b) => a.distanceTo(target) - b.distanceTo(target) || a.distanceTo(bot.entity.position) - b.distanceTo(bot.entity.position));
    for (const p of extras) push(p);
  }
  return candidates;
}

async function flyNear(bot, target, { range = 1.5, abortSignal, timeoutMs = 15000, maxDistance = 150 } = {}) {
  if (range <= 0) {
    return flyTo(bot, target, { abortSignal, timeoutMs, maxDistance });
  }
  const candidates = findClearFlightTargets(bot, target, range);
  if (candidates.length === 0) {
    throw error('FLIGHT_BLOCKED', 'Flight destination is obstructed or unloaded.');
  }
  const deadline = Date.now() + timeoutMs;
  let lastErr;
  for (const candidate of candidates.slice(0, 8)) {
    const remaining = deadline - Date.now();
    if (remaining <= 200) break;
    try {
      await flyTo(bot, candidate, { abortSignal, timeoutMs: remaining, maxDistance });
      return candidate;
    } catch (err) {
      if (!['FLIGHT_BLOCKED', 'FLIGHT_NOT_VERIFIED', 'FLIGHT_TIMEOUT'].includes(err.code)) throw err;
      lastErr = err;
    }
  }
  throw lastErr || error('FLIGHT_BLOCKED', 'Flight destination is obstructed or unloaded.');
}

const DEFAULT_PLACEMENT_REACH = 3.9;

function canReachPlacement(bot, target, { referenceBlock, faceVector, blockHeight = 1, config = null } = {}) {
  if (!bot?.entity?.position) return false;
  const maxReach = config?.safety?.placementReach ?? DEFAULT_PLACEMENT_REACH;
  const hitPoints = exposedHitPoints(bot, target, { referenceBlock, faceVector });
  return canHitAnyPoint(bot, bot.entity.position, hitPoints, target, {
    requireNoOverlap: Boolean(referenceBlock && faceVector),
    blockHeight,
    maxReach,
  });
}

async function walkToPlacement(bot, goal, reachable, { abortSignal, deadlineAt, timeoutMs, logger } = {}) {
  const pf=bot.pathfinder,previous=pf?.movements;
  if(!previous||typeof pf.getPathFromTo!=='function'||typeof pf.goto!=='function')return false;
  const safe=Object.assign(Object.create(Object.getPrototypeOf(previous)),previous,{
    canDig:false,allow1by1towers:false,allowParkour:false,scaffoldingBlocks:[],
  });
  const preview=pf.getPathFromTo(safe,bot.entity.position,goal,{timeout:500,tickTimeout:40});
  let path;
  for(const value of preview){path=value.result;if(abortSignal?.aborted)throw error('CANCELLED','Build access walk cancelled.');if(path.status!=='partial')break;}
  const doorUse=action=>action.useOne===true&&/_door$/.test(bot.blockAt(new Vec3(action.x,action.y,action.z))?.name||'')&&bot.blockAt(new Vec3(action.x,action.y,action.z))?.name!=='iron_door';
  if(path?.status!=='success'||path.path.some(node=>node.toBreak?.length||node.toPlace?.some(action=>!doorUse(action))))return false;
  const duration=Math.min(timeoutMs,Math.max(2500,path.path.length*550+1500),Number.isFinite(deadlineAt)?deadlineAt-Date.now():Infinity);
  if(duration<500)return false;
  logger?.info?.(`Build access: walking a verified ${path.path.length}-step route to the placement face; no digging or scaffolding.`);
  // Mineflayer's stopFlying assigns its saved gravity, which is null until
  // startFlying has run. Calling it on a fresh login disables falling, making
  // a valid descending walking route stall forever at its first drop.
  const state=stateFor(bot);
  if(state.flying)bot.creative.stopFlying();
  state.flying=false;
  bot.entity.flying=false;
  if(bot.abilities?.flying&&typeof bot._client?.write==='function'){
    bot._client.write('abilities',{flags:0});bot.abilities.flying=false;
  }
  pf.setMovements(safe);
  let timer,onAbort,watch;
  try{
    await Promise.race([pf.goto(goal),new Promise((_,reject)=>{
      timer=setTimeout(()=>reject(error('BUILD_UNREACHABLE','Verified access walk timed out.')),duration);
      onAbort=()=>reject(error('CANCELLED','Build access walk cancelled.'));
      abortSignal?.addEventListener('abort',onAbort,{once:true});if(abortSignal?.aborted)onAbort();
      let lastPosition=bot.entity.position.clone(),lastProgress=Date.now();
      watch=setInterval(()=>{
        if(bot.entity.position.distanceTo(lastPosition)>0.1){lastPosition=bot.entity.position.clone();lastProgress=Date.now();}
        else if(Date.now()-lastProgress>4000)reject(error('BUILD_ACCESS_STALLED','Access walk made no movement for four seconds.'));
      },500);
    })]);
    return reachable(bot.entity.position);
  }catch(err){if(err.code==='CANCELLED'||abortSignal?.aborted)throw err;logger?.warn?.(`Build access walk stopped (${err.code||err.name}): ${err.message}`);return false;}
  finally{
    clearTimeout(timer);clearInterval(watch);abortSignal?.removeEventListener('abort',onAbort);
    pf.setGoal(null);bot.clearControlStates?.();
    if(pf.movements===safe)pf.setMovements(previous);
    if(bot.entity&&isCreative(bot)&&!abortSignal?.aborted)startCreativeHover(bot);
  }
}

async function reachBuildTarget(bot, target, { referenceBlock, faceVector, delta, abortSignal, config, timeoutMs = null, blockHeight = 1, maxReach = null, placementGoal = null, deadlineAt = null, walkingTimeoutMs = 0, logger = null } = {}) {
  const maxBudgetMs = Number.isFinite(timeoutMs) ? timeoutMs : (config?.safety?.toolExecutionTimeoutMs || 15000);
  const overallDeadline = Math.min(Date.now() + maxBudgetMs, Number.isFinite(deadlineAt) ? deadlineAt : Infinity);
  if(abortSignal?.aborted)throw error('CANCELLED','Build navigation cancelled.');
  const hitPoints = exposedHitPoints(bot, target, { referenceBlock, faceVector, delta });
  const requireNoOverlap = Boolean(referenceBlock && faceVector);
  const effectiveReach = maxReach ?? (requireNoOverlap ? (config?.safety?.placementReach ?? DEFAULT_PLACEMENT_REACH) : 4.2);
  const reachable = position => canHitAnyPoint(bot, position, hitPoints, target, { requireNoOverlap, blockHeight, maxReach: effectiveReach, placementGoal });
  if (reachable(bot.entity.position)) return;
  const hitCenter = hitPoints[0]?.hit || target.offset(0.5, 0.5, 0.5);
  const offsets = [
    [0, 1, 0], // Hover directly above a floor gap without overlapping its target.
    [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1],
    [0, 1, 1], [1, 1, 0], [-1, 1, 0], [0, 1, -1],
    [1, 1, 1], [-1, 1, 1], [1, 1, -1], [-1, 1, -1],
    [0, 0, 2], [2, 0, 0], [-2, 0, 0], [0, 0, -2],
    [0, 1, 2], [2, 1, 0], [-2, 1, 0], [0, 1, -2],
    [0, 2, 0], [0, 2, 1], [1, 2, 0], [-1, 2, 0], [0, 2, -1],
    [1, 2, 1], [-1, 2, 1], [1, 2, -1], [-1, 2, -1],
    [0, 2, 2], [2, 2, 0], [-2, 2, 0], [0, 2, -2],
    [1, -1, 0], [-1, -1, 0], [0, -1, 1], [0, -1, -1],
    ...[-0.5,-1.5,-2,-2.5,-3].flatMap(y=>[[1,y,0],[-1,y,0],[0,y,1],[0,y,-1],[1,y,1],[-1,y,-1],[1,y,-1],[-1,y,1]]),
  ];
  const seen = new Set();
  const candidates = [];
  for (const [x, y, z] of offsets) {
    if(Date.now()>=overallDeadline)throw error('FLIGHT_TIMEOUT','Build access survey exceeded its time budget.');
    const p = target.offset(x + 0.5, y, z + 0.5);
    const k = `${p.x},${p.y},${p.z}`;
    if (seen.has(k)) continue;
    seen.add(k);
    if (reachable(p) && clearBody(bot, p)) candidates.push(p);
  }
  if (requireNoOverlap) {
    const scoreCandidate = (p) => {
      const heightPenalty = Math.abs((p.y - target.y) - 0.5);
      const eyeDist = p.offset(0, bot.entity.eyeHeight ?? 1.62, 0).distanceTo(hitCenter);
      const travelDist = p.distanceTo(bot.entity.position);
      return heightPenalty * 3.0 + eyeDist * 1.5 + travelDist * 0.35;
    };
    candidates.sort((a, b) => scoreCandidate(a) - scoreCandidate(b));
  } else {
    candidates.sort((a, b) => a.distanceTo(bot.entity.position) - b.distanceTo(bot.entity.position));
  }
  let failure;
  for (const p of candidates) {
    const remainingMs = overallDeadline - Date.now();
    if (remainingMs <= 300) break;
    const candidateTimeoutMs = Math.min(remainingMs, Math.max(6000, Math.ceil(bot.entity.position.distanceTo(p) * 350) + 4000));
    try {
      await flyTo(bot, p, { abortSignal, timeoutMs: candidateTimeoutMs, maxDistance: config?.safety?.maxNavigationDistance || 150 });
      return;
    } catch (err) {
      if (!['FLIGHT_BLOCKED', 'FLIGHT_TIMEOUT', 'FLIGHT_NOT_VERIFIED'].includes(err.code)) throw err;
      failure = err;
    }
  }
  if(walkingTimeoutMs>0&&placementGoal&&!abortSignal?.aborted&&(!deadlineAt||Date.now()<deadlineAt)){
    if(await walkToPlacement(bot,placementGoal,reachable,{abortSignal,deadlineAt,timeoutMs:walkingTimeoutMs,logger}))return;
  }
  if (!(walkingTimeoutMs > 0 && placementGoal) && typeof bot.pathfinder?.goto === 'function' && !abortSignal?.aborted && (overallDeadline - Date.now()) > 800) {
    const navBudgetMs = Math.min(4500, Math.max(800, overallDeadline - Date.now() - 100));
    let navTimer = null;
    try {
      await Promise.race([
        bot.pathfinder.goto(placementGoal || new goals.GoalNear(target.x, target.y, target.z, Math.max(1, Math.floor(effectiveReach - 0.5)))),
        new Promise((_, reject) => {
          navTimer = setTimeout(() => reject(new Error('Pathfinder fallback timed out')), navBudgetMs);
        }),
      ]);
    } catch (_navErr) {
      bot.pathfinder?.setGoal?.(null);
    } finally {
      if (navTimer) clearTimeout(navTimer);
    }
    if (reachable(bot.entity.position)) {
      return;
    }
  }
  throw failure || error('BUILD_UNREACHABLE', 'No loaded creative flight position within reach.');
}

function listExposedNeighbors(bot, target) {
  const dirs = [
    new Vec3(0, 1, 0), new Vec3(1, 0, 0), new Vec3(-1, 0, 0),
    new Vec3(0, 0, 1), new Vec3(0, 0, -1), new Vec3(0, -1, 0),
  ];
  const out = [];
  for (const d of dirs) {
    const pos = target.plus(d);
    const block = bot.blockAt?.(pos);
    if (!block || isAirLike(block)) continue;
    const hasAirNeighbor = dirs.some(n => {
      const adj = bot.blockAt?.(pos.plus(n));
      return adj && isAirLike(adj);
    });
    out.push({ block, pos, hasAirNeighbor });
  }
  out.sort((a, b) => Number(b.hasAirNeighbor) - Number(a.hasAirNeighbor) || bot.entity.position.distanceTo(a.pos) - bot.entity.position.distanceTo(b.pos));
  return out;
}

/** Pace rapid creative block packets when connected to a real server socket to avoid rate-limit kicks. */
async function throttleCreativeAction(bot, config, lastActionAt = 0, abortSignal = null) {
  const activeSocket = Boolean(bot?._client || config?.safety?.forceCreativeActionDelay);
  const minDelayMs = activeSocket ? (config?.safety?.creativeActionDelayMs ?? 25) : 0;
  if (minDelayMs > 0 && lastActionAt > 0) {
    const waitMs = lastActionAt + minDelayMs - Date.now();
    if (waitMs > 0) {
      await pause(waitMs, abortSignal);
      if (abortSignal?.aborted) throw error('CANCELLED', 'Cancelled during creative action pacing.');
    }
  }
  return Date.now();
}

module.exports = { isCreative, capabilities, ensureBuildItem, discardBuildItem, prepareCreativeBreak, clearBody, flightRoute, flyTo, flyNear, reachBuildTarget, canReachPlacement, canReachBlock, startCreativeHover, listExposedNeighbors, throttleCreativeAction };
