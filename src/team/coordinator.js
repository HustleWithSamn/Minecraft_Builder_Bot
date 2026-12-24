'use strict';

const EventEmitter = require('events');
const crypto = require('crypto');
const { Vec3 } = require('vec3');
const { BotConnectionManager } = require('../bot/connection');
const { liveContext, sameContext, scopeFor } = require('../bot/runtime-context');
const { isCreative, flyNear, clearBody, setReachBounds, invalidateReachMap } = require('../bot/creative');
const { stopPathfinder } = require('../bot/plugins');
const { matchesBlock } = require('../builder/schematic-library');
const { allocateWave, position, key, bounds, assignNearest, parallelCell } = require('./work-allocation');
const {BuildDependencies}=require('../planning/build-dependencies');
const { sharedMemoryView, installWorkerGuard } = require('./worker-guard');
const {WorkReservations}=require('./work-reservations');

const error = (code, message) => Object.assign(new Error(message), { code });
function teamNames(config) {
  const prefix = String(config.minecraft.username).slice(0, 10);
  return {
    builders: config.team?.builders || [`${prefix}_B1`, `${prefix}_B2`, `${prefix}_B3`],
    checker: config.team?.checker ?? '',
    helper: config.team?.helper ?? `${prefix}_Help`,
    standby: config.team?.standby ?? `${prefix}_Spare`,
  };
}
function validateNames(config) {
  const names = teamNames(config), all = [config.minecraft.username, ...names.builders, names.checker, names.helper, names.standby].filter(Boolean);
  if (!names.builders.length || names.builders.length > 3 || all.some(n => !/^[A-Za-z0-9_]{1,16}$/.test(n)) || new Set(all.map(n => n.toLowerCase())).size !== all.length) {
    throw error('TEAM_INVALID_NAMES', 'Choose one to three builders and unique Minecraft usernames (1–16 letters, numbers or underscores), different from the manager.');
  }
  return names;
}

class TeamCoordinator extends EventEmitter {
  constructor({ config, memoryManager, taskManager, connectionManager, autonomyDirector, logger,
    createConnection = options => new BotConnectionManager(options), executeBlueprint = null,
    visit = flyNear, wait = (ms, signal) => require('../builder/autobuild-policy').sleep(ms, signal) } = {}) {
    super();
    Object.assign(this, { config, memoryManager, taskManager, connectionManager, autonomyDirector, logger, createConnection, executeBlueprint, visit, wait });
    this.ownerScope = scopeFor(config);
    this.controlKey = `team:${this.ownerScope}`;
    this.workers = new Map(); this.leases = new Map(); this.deferred = new Set(); this.listeners = [];
    this.mode = 'off'; this.reason = 'Use /team start to connect builders. Xyaa builds and verifies their work.';
    this.generation = 0; this.closed = false; this.inFlight = null; this.starting = null;
    this.history = [];
    this.builderCursor = 0;
    this.blockedSnapshots = new Map();
    try {
      const history = JSON.parse(memoryManager?.getRuntimeControl?.(this.controlKey) || '{}').history;
      this.history = Array.isArray(history) ? history.slice(-40) : [];
    } catch (_) { /* Corrupt status never resumes actions. */ }
    this.memoryView = sharedMemoryView(memoryManager, this.ownerScope);
    const bind = (emitter, event, run) => { emitter?.on?.(event, run); this.listeners.push([emitter, event, run]); };
    bind(taskManager, 'all_tasks_cancelled', ({ reason, replacement }) => { if (!replacement) this.stop(reason); });
    bind(taskManager, 'emergency_stop', ({ reason }) => this.stop(reason));
    bind(taskManager, 'work_paused', ({ reason }) => this.stop(reason));
    bind(connectionManager, 'disconnected', () => {
      this.needsRestart=this.needsRestart||this.mode!=='off';
      this.stop('Manager disconnected; explicitly restart the team.');
    });
    bind(connectionManager, 'status_change', () => {
      if (this.mode !== 'off' && !connectionManager.isConnected()) {
        this.needsRestart=true;
        this.stop('Manager connection changed.');
      }
    });
    this._save(); // Previous process leases are never trusted or auto-resumed.
  }

  _allowed() {
    const manager = this.connectionManager.getBot();
    if (this.closed || this.taskManager.emergencyStopped || this.taskManager.buildsTerminated) throw error('TEAM_STOPPED', 'Clear the stop/terminated-build control before starting the team.');
    if (!this.connectionManager.isConnected() || !manager?.entity) throw error('BOT_NOT_SPAWNED', 'Connect Xyaa before starting the team.');
    if (scopeFor(this.config) !== this.ownerScope || liveContext(manager, this.config).scope !== this.ownerScope) throw error('TEAM_CONTEXT_CHANGED', 'Manager server or username changed. Restart the application before connecting workers.');
    if (!isCreative(manager)) throw error('TEAM_CREATIVE_REQUIRED', 'Team construction currently requires creative mode. Survival continues using the original single-bot path.');
    return manager;
  }

  _sameWorld(workerBot, manager) {
    if (!workerBot?.entity || !manager?.entity) return false;
    const context = liveContext(workerBot, this.config), owner = liveContext(manager, this.config);
    // Usernames are intentionally different; world, dimension, version and mode
    // must match. Ordinary tool execution still enforces the full runtime scope.
    return context.scope.slice(0, context.scope.lastIndexOf('/')) === this.ownerScope.slice(0, this.ownerScope.lastIndexOf('/')) &&
      context.dimension === owner.dimension && context.gameMode === 'creative' && workerBot.version === manager.version;
  }

  _save() {
    if (this.closed) return;
    const status = this.getStatus();
    this.memoryManager.setRuntimeControl(this.controlKey, JSON.stringify({ ...status, history: this.history.slice(-40) }));
    this.emit('status_change', status);
  }

  getStatus() {
    return { mode: this.mode, reason: this.reason, owner: this.config.minecraft.username, ownerScope: this.ownerScope,
      apiRequests: 0, sharedMemory: true, activeAssignments: this.leases.size,
      scheduler: this.scheduler ? { ...this.scheduler, active: this.mode==='running'&&Boolean(this.inFlight) } : null,
      managerAssignment: this.managerWorker?.lease ? { id:this.managerWorker.lease.id, cells:this.managerWorker.lease.cells.size } : null,
      workers: [...this.workers.values()].map(w => ({ username: w.username, role: w.role, status: w.connection.getStatus().status,
        assignmentId: w.lease?.id || null, position: w.connection.getBot()?.entity?.position || null, lastResult: w.lastResult || null, waitingFor: w.waitingFor || null })),
      lastBatch: this.history.at(-1) || null };
  }

  _finishStartup(manager) {
    const pending = [...this.workers.values()].filter(w => !w.retiring && w.connection.isConnected() && !this._sameWorld(w.connection.getBot(), manager));
    if (pending.length) {
      this.mode = 'waiting_for_creative';
      this.reason = `Workers remain connected and idle. Give ${pending.map(w => w.username).join(', ')} creative mode in Xyaa's dimension/version, then run /team start again.`;
    } else {
      this.mode = 'running';
      this.needsRestart=false;
      this.reason = 'Ready. Resume a saved project or request a build; sections will be assigned locally.';
    }
    this._save(); return this.getStatus();
  }

  async _connect(username, role, generation, signal) {
    let worker = this.workers.get(username);
    if (worker?.connection.isConnected()) return worker;
    const config = { ...this.config, minecraft: { ...this.config.minecraft, username, reconnectMaxAttempts: 0, resumeTasksOnReconnect: false },
      safety: { ...this.config.safety, autoEatEnabled: false, allowBlockBreaking: false } };
    const connection = this.createConnection({ config, logger: this.logger, memoryManager: this.memoryView });
    worker = { username, role, config, connection, lease: null };
    this.workers.set(username, worker);
    connection.on('disconnected', (event) => {
      if (!worker.retiring && ['starting', 'running', 'waiting_for_creative'].includes(this.mode)) {
        this.logger?.warn?.(`Team worker ${username} disconnected (${event?.reason || 'connection closed'}); stopping worker assignments. Manager connection is not closed by this handler.`);
        this.stop(`Worker ${username} disconnected; no work will auto-resume.`);
      }
    });
    const bot = await new Promise((resolve, reject) => {
      let settled = false;
      const finish = (run, value) => {
        if (settled) return;
        settled = true; signal.removeEventListener('abort', onAbort); run(value);
      };
      const onAbort = () => { connection.disconnect(); finish(reject, error('CANCELLED', 'Team startup cancelled.')); };
      signal.addEventListener('abort', onAbort, { once: true });
      if (signal.aborted) { onAbort(); return; }
      Promise.resolve().then(() => {
        if (signal.aborted || generation !== this.generation) throw error('CANCELLED', 'Team startup cancelled.');
        return connection.connect();
      }).then(connected => {
        if (signal.aborted || generation !== this.generation) { connection.disconnect(); finish(reject, error('CANCELLED', 'Team startup cancelled.')); }
        else finish(resolve, connected);
      }, e => finish(reject, e));
    });
    if (signal.aborted || generation !== this.generation) { connection.disconnect(); throw error('CANCELLED', 'Team startup cancelled.'); }
    this._allowed();
    if (bot.pathfinder?.movements) bot.pathfinder.movements.canOpenDoors = false;
    worker.run = installWorkerGuard(bot, worker, lease => this.mode === 'running' && lease.generation === this.generation &&
      this.leases.has(lease.id) && this.connectionManager.isConnected() && !this.taskManager.emergencyStopped &&
      !this.taskManager.buildsTerminated && sameContext(lease.managerContext, liveContext(this.connectionManager.getBot(), this.config)) &&
      this._sameWorld(bot, this.connectionManager.getBot()));
    bot.on?.('game', () => { if (this.mode === 'running' && !this._sameWorld(bot, this.connectionManager.getBot())) this.stop(`${username}'s world or game mode changed.`); });
    this._save(); return worker;
  }

  async start() {
    if (this.starting) return this.starting;
    if (this.mode === 'running') return this.getStatus();
    if (this.inFlight) throw error('TEAM_DRAINING', 'The previous batch is still stopping. Wait for it to finish before restarting workers.');
    this._allowed(); const names = validateNames(this.config);
    const generation = ++this.generation;
    const controller = this.startController = new AbortController();
    this.mode = 'starting'; this.reason = 'Connecting workers in sequence.'; this._save();
    this.starting = (async () => {
      try {
        const roles = [...names.builders.map(username => [username, 'builder']), ...(names.checker ? [[names.checker, 'checker']] : [])];
        for (let i = 0; i < roles.length; i++) {
          // The manager's login counts toward the same server/IP throttle.
          await this.wait(this.config.team?.joinDelayMs ?? 6000, controller.signal);
          if (controller.signal.aborted || generation !== this.generation) throw error('CANCELLED', 'Team startup cancelled.');
          await this._connect(...roles[i], generation, controller.signal);
        }
        const manager = this._allowed();
        if (roles.some(([username]) => !this.workers.get(username)?.connection.isConnected())) throw error('TEAM_WORKER_OFFLINE', 'A worker disconnected during startup. Check the server and run /team start again.');
        if (controller.signal.aborted || generation !== this.generation) throw error('CANCELLED', 'Team startup cancelled.');
        this.deferred.clear(); this.blockedSnapshots.clear(); return this._finishStartup(manager);
      } catch (e) { this.stop(e.message); throw e; }
      finally { this.starting = null; }
    })();
    return this.starting;
  }

  async activate(role) {
    if (!['helper', 'standby'].includes(role)) throw error('TEAM_ROLE', 'Use helper or standby.');
    this._allowed();
    if (this.mode !== 'running' || this.inFlight) throw error('TEAM_BUSY', 'Start the team and wait until its current batch finishes before activating a reserve.');
    const name = validateNames(this.config)[role];
    if (!name) throw error('TEAM_ROLE', `No ${role} username configured.`);
    try {
      await this._connect(name, role === 'standby' ? 'builder' : 'helper', this.generation, this.startController.signal);
      if (role === 'standby') {
        const replaced = [...this.workers.values()].filter(w => w.role === 'builder' && w.username !== name && w.connection.isConnected()).at(-1);
        if (replaced) { replaced.retiring = true; replaced.connection.disconnect(); }
      }
    }
    catch (e) { this.stop(e.message); throw e; }
    return this._finishStartup(this._allowed());
  }

  stop(reason = 'Stopped by operator') {
    this.generation++; this.mode = 'off'; this.reason = reason;
    this.startController?.abort(); this.batchController?.abort();
    for (const lease of this.leases.values()) lease.controller.abort();
    if (this.managerWorker?.lease) {
      const manager=this.managerWorker.bot;
      try { stopPathfinder(manager); manager.clearControlStates?.(); manager.stopDigging?.(); } catch (_) { /* Abort also stops the assigned engine. */ }
    }
    for (const worker of this.workers.values()) {
      const bot = worker.connection.getBot();
      try { if (bot) { stopPathfinder(bot); bot.clearControlStates?.(); bot.stopDigging?.(); } } catch (_) { /* Disconnect is the final stop boundary. */ }
      worker.connection.disconnect();
    }
    this._save(); return this.getStatus();
  }

  _lease(worker, job, manager, controller) {
    const lease = { ...job, id: crypto.randomUUID(), generation: this.generation, controller,
      managerContext: liveContext(manager, this.config), keys: new Set(job.cells.map(c => key(position(job.origin, c)))),
      cells: new Map(job.cells.map(c => [key(position(job.origin, c)), c])) };
    worker.lease = lease; this.leases.set(lease.id, lease); this._save(); return lease;
  }

  _cellSnapshot(bot,pos){
    const offsets=[];
    for(let x=-1;x<=1;x++)for(let y=-1;y<=1;y++)for(let z=-1;z<=1;z++)offsets.push([x,y,z]);
    for(let distance=2;distance<=4;distance++)for(const d of [[1,0,0],[-1,0,0],[0,1,0],[0,-1,0],[0,0,1],[0,0,-1]])offsets.push(d.map(v=>v*distance));
    return JSON.stringify(offsets.map(d=>{
      const b=bot.blockAt(new Vec3(pos.x+d[0],pos.y+d[1],pos.z+d[2]));return [b?.name||'unloaded',b?.getProperties?.()||{}];
    }));
  }
  _deferCell(bot,pos){const k=key(pos);this.deferred.add(k);this.blockedSnapshots.set(k,{pos,fingerprint:this._cellSnapshot(bot,pos)});}

  _managerParticipant(manager) {
    if (this.managerWorker?.bot === manager) return this.managerWorker;
    const worker = { username:this.config.minecraft.username, role:'manager-builder', config:this.config,
      connection:this.connectionManager, bot:manager, lease:null };
    worker.run=installWorkerGuard(manager,worker,lease=>this.mode==='running' && lease.generation===this.generation &&
      this.leases.has(lease.id) && this.connectionManager.isConnected() && this.connectionManager.getBot()===manager && !this.taskManager.emergencyStopped &&
      !this.taskManager.buildsTerminated && sameContext(lease.managerContext,liveContext(manager,this.config)), {allowUnassigned:true});
    this.managerWorker=worker;
    return worker;
  }

  async _stageClearance(manager, origin, blueprint, options, workers, jobs, controller, { allowBlocked = false } = {}) {
    const cells = blueprint.blocks.filter(c => !c.skipPlacement);
    if (!cells.length) return;
    const area = bounds(cells, origin), work = jobs.length ? jobs.map(j => j.bounds) : [area];
    const actors = [...(jobs.length ? [{ bot: manager, username: this.config.minecraft.username, worker: workers.find(w => w.bot === manager) }] : []),
      ...[...this.workers.values()].filter(w => !w.retiring && w.connection.isConnected()).map(worker => ({ bot: worker.connection.getBot(), username: worker.username, worker }))];
    const inArea = (p, b) => p.x >= b.minX - 2.5 && p.x <= b.maxX + 3.5 && p.z >= b.minZ - 2.5 && p.z <= b.maxZ + 3.5 && p.y >= b.minY - 1 && p.y <= b.maxY + 3.5;
    const toMove = actors.filter(actor => {
      const own = actor.worker ? jobs[workers.indexOf(actor.worker)] : null;
      return work.some(b => b !== own?.bounds && inArea(actor.bot.entity.position, b));
    });
    if (!toMove.length) return;
    if (controller.signal.aborted || this.mode !== 'running') throw error('CANCELLED', 'Team staging cancelled.');
    const deadline = Math.min(options.deadlineAt || Infinity, Date.now() + 8000);
    const stageController = new AbortController();
    const onAbort = () => stageController.abort();
    controller.signal.addEventListener('abort', onAbort, { once: true });
    const reservedTargets = [];
    // Give every actor the flood-map fallback so it can leave a room by its door.
    const doors = new Set(blueprint.blocks.filter(c => /_door$/.test(c.block) && c.block !== 'iron_door').map(c => key(position(origin, c))));
    for (const actor of toMove) setReachBounds(actor.bot, { minX: area.minX - 7, maxX: area.maxX + 7, minY: area.minY - 2, maxY: area.maxY + 7,
      minZ: area.minZ - 7, maxZ: area.maxZ + 7 }, { doors });
    // Pre-plan distinct parking positions (including above the work bounds), then fly all blocked bots in parallel.
    try {
      const staging = await Promise.allSettled(toMove.map(async actor => {
        const y = Math.max(area.minY + 2, Math.min(actor.bot.entity.position.y, area.maxY + 3));
        const highY = area.maxY + 4.5;
        const horizontalCandidates = [];
        const verticalCandidates = [];
        for (const offset of [0, 3, -3, 6, -6]) {
          const x = (area.minX + area.maxX + 1) / 2 + offset, z = (area.minZ + area.maxZ + 1) / 2 + offset;
          horizontalCandidates.push(new Vec3(area.minX - 4.5, y, z), new Vec3(area.maxX + 5.5, y, z),
            new Vec3(x, y, area.minZ - 4.5), new Vec3(x, y, area.maxZ + 5.5));
          if (highY > y + 0.5) verticalCandidates.push(new Vec3(x, highY, z));
        }
        verticalCandidates.push(new Vec3(actor.bot.entity.position.x, highY, actor.bot.entity.position.z));
        horizontalCandidates.sort((a, b) => a.distanceTo(actor.bot.entity.position) - b.distanceTo(actor.bot.entity.position));
        verticalCandidates.sort((a, b) => a.distanceTo(actor.bot.entity.position) - b.distanceTo(actor.bot.entity.position));
        const candidates = [...horizontalCandidates, ...verticalCandidates];
        let cleared = false;
        const lease = actor.worker ? this._lease(actor.worker, { cells: [], bounds: area, origin }, manager, stageController) : null;
        try {
          for (const target of candidates) {
            if (Date.now() >= deadline || stageController.signal.aborted) break;
            if (!clearBody(actor.bot, target) ||
                actors.some(other => other !== actor && target.distanceTo(other.bot.entity.position) < 2) ||
                reservedTargets.some(t => target.distanceTo(t) < 2)) continue;
            reservedTargets.push(target);
            const move = () => this.visit(actor.bot, target, { range: 0, abortSignal: stageController.signal, timeoutMs: Math.max(1, deadline - Date.now()) });
            try { if (lease) await actor.worker.run(lease, move); else await move(); }
            catch (e) { if (stageController.signal.aborted) throw e; continue; }
            if (!work.some(b => inArea(actor.bot.entity.position, b))) { cleared = true; break; }
          }
        } finally { if (lease) { actor.worker.lease = null; this.leases.delete(lease.id); } }
        if (!cleared) {
          if (stageController.signal.aborted && !controller.signal.aborted) return;
          if (!controller.signal.aborted && !allowBlocked) stageController.abort();
          if (allowBlocked) {
            this.logger?.warn?.(`[team] ${actor.username} stayed inside the build during solo fallback (no clear exit).`);
            return;
          }
          const err = error('TEAM_CLEARANCE_BLOCKED', `${actor.username} could not leave the placement area safely. Move that bot outside the build and resume; no parallel placement was started.`);
          err.blockedActor = actor.username;
          throw err;
        }
        if (!stageController.signal.aborted) this.logger?.info?.(`[team] ${actor.username} staged outside the placement area.`);
      }));
      const blocked = staging.filter(result => result.status === 'rejected' && result.reason?.code === 'TEAM_CLEARANCE_BLOCKED');
      if (blocked.length) {
        const err = blocked[0].reason;
        err.blockedActors = blocked.map(result => result.reason.blockedActor).filter(Boolean);
        throw err;
      }
      const failed = staging.find(result => result.status === 'rejected');
      if (failed) throw failed.reason;
    } finally {
      stageController.abort();
      controller.signal.removeEventListener('abort', onAbort);
    }
  }

  async dispatch(manager, origin, blueprint, options) {
    if (this.mode !== 'running' || options.teamWorker || options.clearMode && options.clearMode !== 'none') return null;
    this._allowed();
    if (manager !== this.connectionManager.getBot()) throw error('TEAM_CONTEXT_CHANGED', 'Only the current manager connection can assign construction.');
    if (this.inFlight) throw error('TEAM_BUSY', 'A shared construction batch is already running.');
    let workers = [...this.workers.values()].filter(w => w.role === 'builder' && !w.retiring && w.connection.isConnected() && this._sameWorld(w.connection.getBot(), manager));
    if (!workers.length) return null;
    const cursor=this.builderCursor%workers.length;
    workers=[...workers.slice(cursor),...workers.slice(0,cursor)];
    const builderCount=workers.length;
    workers.push(this._managerParticipant(manager));
    const ownZone = options.ownZonePrefix || `build_${blueprint.name}_${origin.x}_${origin.y}_${origin.z}`.toLowerCase();
    if (blueprint.blocks.some(c => this.memoryManager.isProtectedPosition(position(origin, c), manager.game.dimension, { ignoredZoneNames: [ownZone] })?.protected)) return null;
    const identity = `${manager.game.dimension}:${blueprint.name}:${origin.x},${origin.y},${origin.z}`;
    const liveMatchedCount = blueprint.blocks.reduce((n, c) => !c.skipPlacement && matchesBlock(manager.blockAt(position(origin, c)), c) ? n + 1 : n, 0);
    if (this.identity !== identity) {
      this.identity = identity;
      this.deferred.clear();
      this.blockedSnapshots.clear();
    } else {
      for (const [k, entry] of this.blockedSnapshots.entries()) {
        if(this._cellSnapshot(manager,entry.pos)!==entry.fingerprint){this.deferred.delete(k);this.blockedSnapshots.delete(k);}
      }
    }
    this.lastMatchedCount = liveMatchedCount;
    const tileSize = blueprint.blocks.length > 64 ? 12 : 8;
    this.scheduler = { ...new BuildDependencies(blueprint,origin).summary(manager,{eligible:c=>parallelCell(c,manager.registry)}),
      eligibleCells: blueprint.blocks.filter(c=>parallelCell(c,manager.registry)).length };
    const jobs = assignNearest(allocateWave(blueprint, origin, manager, { workers: workers.length, tileSize, batchSize: this.config.team?.batchSize || 64,
      deferred: this.deferred, maxPlacements: options.maxPlacements ?? Infinity, requireSupport: true }), workers);
    if (options.deadlineAt && Date.now() + 1000 >= options.deadlineAt) return null;
    const controller = this.batchController = new AbortController();
    const abort = () => controller.abort();
    options.abortSignal?.addEventListener('abort', abort, { once: true });
    if (options.abortSignal?.aborted) controller.abort();
    this.inFlight = (async()=>{
      try {
        try {
          await this._stageClearance(manager,origin,blueprint,options,workers,jobs,controller);
        } catch (stageErr) {
          // If only non-manager builder(s) couldn't leave their spot inside an enclosed
          // build, bench them (avoiding their body bounds) instead of halting the whole
          // construction task. If Xyaa herself (or a checker/all actors) is blocked, keep failing loudly.
          const blockedActors = stageErr.blockedActors || (stageErr.blockedActor ? [stageErr.blockedActor] : []);
          const managerName = this.config.minecraft.username;
          const stuckBuilders = workers.filter(w => w.username !== managerName && blockedActors.includes(w.username));
          if (stageErr.code === 'TEAM_CLEARANCE_BLOCKED' && stuckBuilders.length > 0 && !blockedActors.includes(managerName) && workers.length > stuckBuilders.length) {
            const remainingWorkers = workers.filter(w => !stuckBuilders.includes(w));
            const blockedBounds = stuckBuilders.map(w => w.connection?.getBot?.()?.entity?.position).filter(Boolean).map(p => ({
              minX: Math.floor(p.x) - 1, maxX: Math.floor(p.x) + 1,
              minY: Math.floor(p.y) - 1, maxY: Math.floor(p.y) + 2,
              minZ: Math.floor(p.z) - 1, maxZ: Math.floor(p.z) + 1,
            }));
            const fallbackJobs = assignNearest(allocateWave(blueprint, origin, manager, {
              workers: remainingWorkers.length, tileSize, batchSize: this.config.team?.batchSize || 64,
              deferred: this.deferred, maxPlacements: options.maxPlacements ?? Infinity, requireSupport: true, blockedBounds,
            }), remainingWorkers);
            if (!fallbackJobs.length) {
              this.logger?.warn?.(`[team] ${stuckBuilders.map(w => w.username).join(', ')} stayed inside the build; handing remaining cells to solo ${managerName}.`);
              return null;
            }
            this.logger?.warn?.(`[team] ${stuckBuilders.map(w => w.username).join(', ')} could not clear out; continuing with ${remainingWorkers.map(w => w.username).join(', ')} around them.`);
            await this._stageClearance(manager, origin, blueprint, options, remainingWorkers, fallbackJobs, controller);
            this.builderCursor = (cursor + fallbackJobs.length) % builderCount;
            return await this._runWave(manager, origin, blueprint, options, remainingWorkers, fallbackJobs, controller);
          }
          throw stageErr;
        }
        if (!jobs.length) return null; // Fixtures remain serial, with workers out of the way.
        this.builderCursor=(cursor+jobs.length)%builderCount;
        return await this._runWave(manager,origin,blueprint,options,workers,jobs,controller);
      } catch (e) {
        return {ok:false,complete:false,errorCode:controller.signal.aborted?'CANCELLED':e.code||'TEAM_STAGING_FAILED',error:e.message};
      }
    })();
    try { return await this.inFlight; }
    finally { options.abortSignal?.removeEventListener('abort', abort); this.inFlight = null; this.batchController = null; }
  }

  async _runWave(manager, origin, blueprint, options, workers, initialJobs, controller) {
    const tileSize = blueprint.blocks.length > 64 ? 12 : 8;
    const before = new Set(blueprint.blocks.filter(c => !c.skipPlacement && (matchesBlock(manager.blockAt(position(origin,c)),c)||require('../builder/state-policy').isCoveredDecayedGrass(manager,position(origin,c),c))).map(c => key(position(origin, c))));
    const started = Date.now(), outcomes = [], allJobs = [];
    const budgetLimitedJobs=new Set(),explicitFailures=new Set();
    const deadlineAt = Math.min(options.deadlineAt || Infinity, started + (this.config.team?.batchDurationMs || 30000));
    const maxTotal = options.maxPlacements ?? Infinity;
    let allocated = 0, layerJobs = initialJobs, lastVerified = before;

    while (layerJobs.length && !controller.signal.aborted && this.mode === 'running') {
      const activeJobs = new Map(layerJobs.map((job, index) => [workers[index], job]));
      const reservations = new WorkReservations();
      const claims = new Map();
      const changedReservations=()=>{for(const worker of workers){const bot=worker.connection.getBot();if(bot)invalidateReachMap(bot);}};
      for (const [worker,job] of activeJobs) claims.set(worker,reservations.reserve(worker.username,job));
      const idleBounds = worker => workers.filter(w=>w!==worker&&!activeJobs.has(w)).map(w=>{
        const p=w.connection.getBot()?.entity?.position;if(!p)return null;
        return{minX:p.x-0.3,maxX:p.x+0.3,minY:p.y,maxY:p.y+1.8,minZ:p.z-0.3,maxZ:p.z+0.3};
      }).filter(Boolean);
      const attempted = new Set(layerJobs.flatMap(job => job.cells.map(cell => key(position(origin, cell)))));
      const wakeKeys = new Set(blueprint.blocks.filter(c=>parallelCell(c,manager.registry)).map(c=>key(position(origin,c))));
      const layerJobList = [...layerJobs];
      allJobs.push(...layerJobs);
      allocated += attempted.size;

      const claimNext = worker => {
        if (controller.signal.aborted || this.mode !== 'running' || Date.now() + 1000 >= deadlineAt) return null;
        const remaining = maxTotal - allocated;
        if (remaining < 1) return null;
        const pending = { ...blueprint, blocks: blueprint.blocks.filter(cell => !attempted.has(key(position(origin, cell)))) };
        const next = allocateWave(pending, origin, manager, { workers: 1, tileSize, batchSize: this.config.team?.batchSize || 64,
          deferred: this.deferred, maxPlacements: remaining, blockedBounds: reservations.bounds(worker.username).concat(idleBounds(worker)), requireSupport: true })[0];
        if (!next) return null;
        claims.set(worker,reservations.reserve(worker.username,next));
        changedReservations();
        for (const cell of next.cells) attempted.add(key(position(origin, cell)));
        allocated += next.cells.length; layerJobList.push(next); allJobs.push(next); activeJobs.set(worker, next);
        return next;
      };

      const running = new Map();
      let waveOpen=true,wakeQueued=false,wakeFailure=null;
      const wakeIdle=()=>{
        if(!waveOpen||controller.signal.aborted||this.mode!=='running')return;
        for(const other of workers){
          if(activeJobs.has(other)||running.has(other))continue;
          const extra=claimNext(other);if(extra)launch(other,extra);
        }
      };
      const scheduleWake=(oldBlock,newBlock)=>{
        if(!waveOpen||wakeQueued)return;wakeQueued=true;
        if(!workers.some(w=>!activeJobs.has(w)&&!running.has(w))){wakeQueued=false;return;}
        const changed=newBlock?.position||oldBlock?.position;
        if(changed&&![[0,0,0],[1,0,0],[-1,0,0],[0,1,0],[0,-1,0],[0,0,1],[0,0,-1]].some(d=>{
          const k=key(new Vec3(changed.x+d[0],changed.y+d[1],changed.z+d[2]));return wakeKeys.has(k)&&!attempted.has(k);
        })){wakeQueued=false;return;}
        queueMicrotask(()=>{wakeQueued=false;if(!waveOpen)return;try{wakeIdle();}catch(e){wakeFailure=e;controller.abort();}});
      };
      const launch = (worker, initialJob) => {
        const bot = worker.connection.getBot();
        const task = (async () => {
          let job = initialJob;
          while (job) {
            let lease;
            const execute = this.executeBlueprint || require('../planning/blueprint-engine').BlueprintEngine.executeBlueprint.bind(require('../planning/blueprint-engine').BlueprintEngine);
            const previousClearance = bot._teamBuildPositionAllowed;
            bot._teamBuildPositionAllowed = p => {
              if (previousClearance && !previousClearance(p)) return false;
              if ([...activeJobs.values()].some(other => other !== job && p.x + 0.3 > other.bounds.minX - 1 && p.x - 0.3 < other.bounds.maxX + 2 &&
                p.z + 0.3 > other.bounds.minZ - 1 && p.z - 0.3 < other.bounds.maxZ + 2 && p.y + 1.8 > other.bounds.minY - 1 && p.y < other.bounds.maxY + 3)) return false;
              const others = [manager, ...[...this.workers.values()].filter(w => w.connection.isConnected()).map(w => w.connection.getBot())];
              return !others.some(other => other !== bot && other?.entity && Math.abs(p.x - other.entity.position.x) < 0.7 &&
                Math.abs(p.z - other.entity.position.z) < 0.7 && Math.abs(p.y - other.entity.position.y) < 1.8);
            };
            try {
              worker.waitingFor=null;
              lease = this._lease(worker, { ...job, origin }, manager, controller);
              this.logger?.info?.(`[team] ${worker.username}: ${job.cells.length} source cells reserved (${lease.id}).`);
              const jobStartedAt = Date.now();
              const result = await worker.run(lease, async () => {
                const b = job.bounds, approach = new Vec3((b.minX + b.maxX + 1) / 2, b.maxY + 2, (b.minZ + b.maxZ + 1) / 2);
                if (bot.entity.position.distanceTo(approach) > 8) {
                  const remaining = deadlineAt - Date.now();
                  if (remaining < 1000) return { placed: 0, pauseReason: 'BATCH_LIMIT' };
                  await this.visit(bot, approach, { range: 2, abortSignal: controller.signal, timeoutMs: Math.min(12000, remaining) });
                }
                return execute(bot, origin, { ...blueprint, blocks: job.cells, air: [] }, {
                  ...options, config: worker.config, memoryManager: this.memoryView, abortSignal: controller.signal,
                  accessBlueprint: options.accessBlueprint || blueprint,
                  clearMode: 'none', registerStructure: false, teamWorker: true, maxPlacements: job.cells.length,
                  deadlineAt,
                });
              });
              const jobElapsedMs = Math.max(0, Date.now() - jobStartedAt);
              worker.lastResult = { placed: result.placed || 0, errorCode: result.errorCode || result.pauseReason || null,
                elapsedMs: jobElapsedMs,
                ...(result.timings ? { timings: {
                  selectionMs: result.timings.selectionMs,
                  navigationMs: result.timings.navigationMs,
                  placementMs: result.timings.placementMs,
                  navigationFailures: result.timings.navigationFailures,
                } } : {}),
                ...(result.temporarySupports ? { temporarySupports: result.temporarySupports } : {}),
                ...(result.failedSample?.length ? { firstBlocker: result.failedSample[0] } : {}) };
              if(result.status==='in_progress'||result.pauseReason==='BATCH_LIMIT'||result.failedSample?.length)budgetLimitedJobs.add(job);
              for(const failure of result.failedSample||[]){const p=failure.pos||failure;if(Number.isFinite(p.x))explicitFailures.add(key(p));}
              if(!worker.lastResult.placed&&worker.lastResult.firstBlocker)this.logger?.warn?.(`[team] ${worker.username} deferred ${worker.lastResult.firstBlocker.block}: ${worker.lastResult.firstBlocker.reason}. Retry waits for local conditions to change.`);
              outcomes.push({ worker: worker.username, ...worker.lastResult });
            } catch (e) { worker.lastResult = { placed: 0, errorCode: e.code || 'TEAM_WORKER_ERROR', elapsedMs: 0 }; outcomes.push({ worker: worker.username, ...worker.lastResult }); }
            finally {
              bot._teamBuildPositionAllowed = previousClearance;
              stopPathfinder(bot);bot.clearControlStates?.();
              const ended=lease||worker.lease;worker.lease=null;if(ended)this.leases.delete(ended.id);
              const claim=claims.get(worker);if(claim)reservations.release(worker.username,claim.id);claims.delete(worker);
              changedReservations();
            }
            activeJobs.delete(worker);
            // Wake any idle teammate if a newly opened area can feed them too.
            wakeIdle();
            job = claimNext(worker);
            if(!job)worker.waitingFor='No ready separated work within this batch budget; waiting for dependencies or clearance.';
          }
        })().finally(() => {running.delete(worker);scheduleWake();});
        running.set(worker, task);
      };

      manager.on?.('blockUpdate',scheduleWake);
      try {
        layerJobs.forEach((job, index) => launch(workers[index], job));
        while (running.size) await Promise.all([...running.values()]);
        if(wakeFailure)throw wakeFailure;
      } catch(e){controller.abort();throw e;}
      finally {
        waveOpen=false;manager.removeListener?.('blockUpdate',scheduleWake);
        await Promise.allSettled([...running.values()]);reservations.clear();
      }

      if (controller.signal.aborted || this.mode !== 'running') break;
      // Fast synchronous check using manager's loaded world so we can immediately
      // advance to the next layer without pausing for redundant round-trips/staging.
      let layerGained = 0;
      const nextVerified = new Set(lastVerified);
      for (const job of layerJobList) {
        for (const cell of job.cells) {
          const p = position(origin, cell), k = key(p), actual = manager.blockAt(p);
          if (actual && matchesBlock(actual, cell)) {
            if (!nextVerified.has(k)) { nextVerified.add(k); layerGained++; }
          } else if (actual && (!budgetLimitedJobs.has(job)||explicitFailures.has(k))) {
            this._deferCell(manager,p);
          }
        }
      }
      lastVerified = nextVerified;
      const remainingBudget = maxTotal - allocated;
      if (layerGained === 0 || remainingBudget < 1 || Date.now() + 2000 >= deadlineAt) break;
      layerJobs = assignNearest(allocateWave(blueprint, origin, manager, { workers: workers.length, tileSize,
        batchSize: this.config.team?.batchSize || 64, deferred: this.deferred, maxPlacements: remainingBudget, requireSupport: true }), workers);
    }

    if (controller.signal.aborted || this.mode !== 'running') return { ok: false, complete: false, errorCode: 'CANCELLED', error: 'Team batch stopped. Source geometry and saved project remain unchanged.' };
    this._allowed();
    // Only dispatch checker/helper visits for sections that actually have unloaded
    // cells from the manager's view; deduplicate by chunk and visit concurrently.
    const inspectors = [...this.workers.values()].filter(w => ['checker', 'helper'].includes(w.role) && w.connection.isConnected());
    if (inspectors.length) {
      const seenChunks = new Set();
      const jobsToInspect = allJobs.filter(job => {
        if (!job.cells.some(c => !manager.blockAt(position(origin, c)))) return false;
        const b = job.bounds, chunkKey = `${Math.floor((b.minX + b.maxX) / 32)},${Math.floor((b.minZ + b.maxZ) / 32)}`;
        if (seenChunks.has(chunkKey)) return false;
        seenChunks.add(chunkKey);
        return true;
      });
      await Promise.all(inspectors.map(async (inspector,index) => {
       for(const job of jobsToInspect.filter((_,jobIndex)=>jobIndex%inspectors.length===index)){
        const b = job.bounds;
        const lease = this._lease(inspector, { cells: [], bounds: b, origin }, manager, controller);
        try {
          await inspector.run(lease, () => this.visit(inspector.connection.getBot(), new Vec3((b.minX + b.maxX) / 2, b.maxY + 3, (b.minZ + b.maxZ) / 2), {
            range: 3, abortSignal: controller.signal, timeoutMs: Math.max(1, Math.min(3000, (options.deadlineAt || started + 45000) - Date.now())) }));
        } catch (e) { this.logger?.debug?.(`[team] Checker access: ${e.message}`); }
        finally { inspector.lease = null; this.leases.delete(lease.id); }
       }
      }));
    }
    if (controller.signal.aborted || this.mode !== 'running') return { ok: false, complete: false, errorCode: 'CANCELLED', error: 'Team verification stopped.' };
    const observers = [...inspectors.map(w => w.connection.getBot()), manager].filter(Boolean);
    const observe = cell => { const p = position(origin, cell); for (const bot of observers) { const actual = bot.blockAt(p); if (actual) return matchesBlock(actual, cell)||require('../builder/state-policy').isCoveredDecayedGrass(bot,p,cell,actual); } return false; };
    const verified = blueprint.blocks.filter(c => !c.skipPlacement && observe(c));
    const gained = verified.filter(c => !before.has(key(position(origin, c)))).length;
    for (const job of allJobs) for (const cell of job.cells) if (!observe(cell)&&(!budgetLimitedJobs.has(job)||explicitFailures.has(key(position(origin,cell))))) {
      const dk = key(position(origin, cell));
      this._deferCell(manager,position(origin,cell));
    }
    const elapsedMs = Date.now() - started;
    const perWorker = {};
    const workerUtilization = {};
    let supportMeasured = false;
    const temporarySupports = { attempts: 0, leftover: 0, hatchesOpened: 0 };
    for (const o of outcomes) {
      perWorker[o.worker] = (perWorker[o.worker] || 0) + (o.placed || 0);
      const u = (workerUtilization[o.worker] ||= { busyMs: 0, jobs: 0, placed: 0, navigationMs: null, placementMs: null, navigationFailures: null });
      u.busyMs += Number(o.elapsedMs) || 0;
      u.jobs += 1;
      u.placed += Number(o.placed) || 0;
      if (Number.isFinite(o.timings?.navigationMs)) u.navigationMs = (u.navigationMs || 0) + o.timings.navigationMs;
      if (Number.isFinite(o.timings?.placementMs)) u.placementMs = (u.placementMs || 0) + o.timings.placementMs;
      if (Number.isFinite(o.timings?.navigationFailures)) u.navigationFailures = (u.navigationFailures || 0) + o.timings.navigationFailures;
      if (o.temporarySupports) {
        supportMeasured = true;
        temporarySupports.attempts += Number(o.temporarySupports.attempts) || 0;
        temporarySupports.leftover += Number(o.temporarySupports.leftover) || 0;
        temporarySupports.hatchesOpened += Number(o.temporarySupports.hatchesOpened) || 0;
      }
    }
    for (const u of Object.values(workerUtilization)) {
      u.utilization = elapsedMs > 0 ? Math.min(1, Number((u.busyMs / elapsedMs).toFixed(4))) : null;
    }
    this.logger?.info?.(`[team] Batch done in ${Math.round(elapsedMs / 1000)}s: +${gained} verified (${Object.entries(perWorker).map(([u, n]) => `${u}: ${n}`).join(', ')}).`);
    const receipt = { at: new Date().toISOString(), blueprint: blueprint.name, origin: { x: origin.x, y: origin.y, z: origin.z },
      dependencies: new BuildDependencies(blueprint,origin).summary(manager,{eligible:c=>parallelCell(c,manager.registry)}),
      verifiedGain: gained, verifiedCount: verified.length, elapsedMs, outcomes,
      workerUtilization, temporarySupports: supportMeasured ? temporarySupports : null,
      sections:allJobs.length, participants:[...new Set(outcomes.map(o=>o.worker))] };
    this.scheduler = { ...this.scheduler, ...receipt.dependencies };
    this.history.push(receipt); this.history = this.history.slice(-40);
    this.memoryManager.withWorldScope(this.ownerScope, () => this.memoryManager.rememberFact({ key: 'team:last_construction', topic: 'building', importance: 6,
      content: JSON.stringify({ ...receipt, note: 'Observed construction evidence only. Final structure and setup still require normal project verification.' }) }));
    this.reason = `Last batch: ${gained} new cells confirmed across ${allJobs.length} sections by ${receipt.participants.join(', ')}; complex cells and unresolved placements use the original builder.`;
    this._save();
    if (!gained) {
      await this._stageClearance(manager, origin, blueprint, options, workers, [], controller, { allowBlocked: true });
      return null;
    }
    const dims = blueprint.dimensions;
    if (options.registerStructure !== false && dims) this.memoryManager.withWorldScope(this.ownerScope, () => this.memoryManager.addProtectedZone({
      name: `build_${blueprint.name}_${origin.x}_${origin.y}_${origin.z}`, dimension: manager.game.dimension,
      min: origin, max: new Vec3(origin.x + dims.width - 1, origin.y + dims.height - 1, origin.z + dims.length - 1), reason: 'Saved team construction footprint',
    }));
    this.lastMatchedCount = Math.max(this.lastMatchedCount || 0, verified.length);
    return { ok: true, complete: false, status: 'in_progress', pauseReason: 'TEAM_BATCH', placed: gained,
      verifiedCount: verified.length, remainingBlocks: blueprint.blocks.filter(c => !c.skipPlacement).length - verified.length,
      failedCount: 0, team: receipt, hint: 'Continue the same project. Final geometry, protection and setup use the original verification path.' };
  }

  async close() {
    this.stop('Application shutting down');
    await Promise.allSettled([this.inFlight, this.starting].filter(Boolean));
    for (const [emitter, event, listener] of this.listeners) emitter?.off?.(event, listener);
    this.closed = true;
  }
}

module.exports = { TeamCoordinator, teamNames, validateNames };
