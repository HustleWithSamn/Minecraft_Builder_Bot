'use strict';

const { AsyncLocalStorage } = require('async_hooks');
const { key } = require('./work-allocation');

const fail = message => Object.assign(new Error(message), { code: 'TEAM_LEASE_REVOKED' });

// Keep the actual worker username in runtime-context. Only storage reads use
// the manager's scope; workers cannot switch the shared MemoryManager's scope.
function sharedMemoryView(memory, ownerScope) {
  const suppressed = new Set(['setWorldScope', 'saveLocation', 'upsertPlayer', 'addProtectedZone', 'saveConstructedStructure', 'recordBuildEditHistory', 'close']);
  return new Proxy(memory, {
    get(target, property) {
      if (property === 'teamCoordinator') return null;
      if (property === 'withWorldScope') return (_scope, run) => target.withWorldScope(ownerScope, run);
      if (suppressed.has(property)) return () => undefined;
      const value = Reflect.get(target, property);
      return typeof value === 'function' ? (...args) => target.withWorldScope(ownerScope, () => value.apply(target, args)) : value;
    },
    set() { throw fail('Workers cannot replace shared memory or change its scope.'); },
  });
}

function installWorkerGuard(bot, worker, valid, { allowUnassigned = false } = {}) {
  const context = new AsyncLocalStorage();
  const wrap = (name, check) => {
    if (typeof bot[name] !== 'function') return;
    const original = bot[name];
    bot[name] = function (...args) { check(...args); return original.apply(this, args); };
  };
  function lease() {
    const assigned = context.getStore();
    // Xyaa keeps its ordinary tools outside team assignments. A continuation
    // carrying an expired assignment can never fall back to that permission.
    if (allowUnassigned && !assigned && !worker.lease) return null;
    if (!assigned || assigned !== worker.lease || assigned.controller.signal.aborted || !valid(assigned)) throw fail('Worker action stopped: assignment is no longer active.');
    return assigned;
  }
  const placement = (reference, face) => {
    const assigned = lease();
    if (!assigned) return;
    const p = reference?.position?.plus?.(face);
    if (!p || !assigned.keys.has(key(p))) throw fail('Placement lies outside the worker assignment.');
    const cell = assigned.cells.get(key(p));
    if (!cell || bot.heldItem?.name !== (cell.item || cell.block)) throw fail('Worker material does not match its assigned source cell.');
  };
  for (const name of ['placeBlock', '_placeBlockWithOptions', '_genericPlace']) wrap(name, placement);
  // Parallel work never mines source blocks, scaffolds or opens containers.
  // Opening or closing a wooden door destroys nothing and is how a worker leaves a
  // room; it still needs a live lease.
  wrap('activateBlock', block => {
    const assigned = lease();
    const door = /_door$/.test(block?.name || '') && block.name !== 'iron_door';
    if (!door && (!allowUnassigned || assigned)) throw fail('This action belongs to the manager construction/setup path.');
  });
  for (const name of ['dig', 'activateItem', 'useOn', 'attack', 'toss', 'tossStack', 'chat']) wrap(name, () => {
    if (!allowUnassigned || lease()) throw fail('This action belongs to the manager construction/setup path.');
  });
  for (const name of ['equip', 'look', 'lookAt']) wrap(name, lease);
  wrap('setControlState', (_control, enabled) => { if (enabled) lease(); });
  // Item supply/discard changes inventory only, and still needs a live lease.
  if (bot.creative) for (const name of ['setInventorySlot', 'startFlying']) {
    if (typeof bot.creative[name] !== 'function') continue;
    const original = bot.creative[name];
    bot.creative[name] = function (...args) { lease(); return original.apply(this, args); };
  }

  // Pathfinder's physics listener is registered before assignments exist. Its
  // timer therefore does not inherit AsyncLocalStorage from goto()/setGoal().
  // Bind only that listener to the lease which actually started its route,
  // never whichever assignment happens to be current when the timer fires.
  const pathfinder = bot.pathfinder;
  if (pathfinder && typeof pathfinder.setGoal === 'function') {
    let routeOwner = allowUnassigned && pathfinder.goal ? null : undefined;
    const setGoal = pathfinder.setGoal;
    pathfinder.setGoal = function (goal, ...args) {
      if (goal == null) routeOwner = undefined;
      else routeOwner = lease();
      return setGoal.call(this, goal, ...args);
    };
    const stopRoute = () => {
      routeOwner = undefined;
      pathfinder.setGoal(null);
      bot.clearControlStates?.();
    };
    const listeners = bot.rawListeners?.('physicsTick') || [];
    const replacements = new Map();
    for (const listener of listeners) {
      if (listener.name !== 'monitorMovement') continue;
      replacements.set(listener, function (...args) {
        const owner = routeOwner;
        if (owner === undefined) return;
        if (owner === null) {
          if (!allowUnassigned || worker.lease) { stopRoute(); return; }
        } else if (owner !== worker.lease || owner.controller.signal.aborted || !valid(owner)) {
          stopRoute(); return;
        }
        try {
          return context.run(owner || undefined, () => listener.apply(this, args));
        } catch (err) {
          // A stop or replacement can occur synchronously in a path event.
          // Revoke movement here; do not throw out of Mineflayer's timer.
          if (err.code !== 'TEAM_LEASE_REVOKED') throw err;
          stopRoute();
        }
      });
    }
    if (replacements.size) {
      // Preserve listener order and other listeners' original async contexts.
      for (const listener of listeners) bot.removeListener('physicsTick', listener);
      for (const listener of listeners) {
        const fn = replacements.get(listener) || listener;
        if (listener.listener) bot.once('physicsTick', fn.listener || fn);
        else bot.on('physicsTick', fn);
      }
    }
  }
  return (assigned, run) => context.run(assigned, run);
}

module.exports = { sharedMemoryView, installWorkerGuard };
