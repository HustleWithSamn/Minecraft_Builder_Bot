'use strict';

const EventEmitter = require('events');
const { scopeFor } = require('../bot/runtime-context');
const { AutonomyGoalGenerator, isInfrastructureFailure } = require('./goal-generator');

const CONTROL_KEY = 'autonomy_free_roam';
const TICK_MS = 5000;

class AutonomyDirector extends EventEmitter {
  constructor({ config, memoryManager, taskManager, connectionManager, experienceBrain, apiClient, goalGenerator = null, logger } = {}) {
    super();
    this.config = config;
    this.memoryManager = memoryManager;
    this.taskManager = taskManager;
    this.connectionManager = connectionManager;
    this.experienceBrain = experienceBrain;
    this.apiClient = apiClient;
    this.goalGenerator = goalGenerator || new AutonomyGoalGenerator({ config, apiClient, logger });
    this.logger = logger;
    this.timer = null;
    this.closed = false;
    this.choosing = false;
    this.goalAbortController = null;
    const saved = memoryManager?.getRuntimeControl?.(CONTROL_KEY);
    try { this.state = saved ? JSON.parse(saved) : null; } catch (_err) { this.state = null; }
    this.state ||= { mode: 'off', scope: scopeFor(config), startedAt: null, goalsAttempted: 0, goalsCompleted: 0, requestsUsed: 0 };
    this.baseRequestsUsed = Number(this.state.requestsUsed) || 0;
    this.sessionBaseline = this._sessionRequests();
    this.activeRequestBaseline = this.state.currentTaskId && taskManager?.activeTask?.id === this.state.currentTaskId
      ? this.sessionBaseline : null;
    if (saved && this.state.mode === 'running') {
      this.state.mode = 'paused';
      this.state.reason = 'New session: use /autonomy start to resume free roam.';
      this.state.currentTaskId = null;
      this.state.currentGoal = null;
      this.activeRequestBaseline = null;
      this._save();
    }
    if (this.state.scope !== scopeFor(config) && this.state.mode === 'running') {
      this.state.mode = 'paused';
      this.state.reason = 'Server configuration changed; review before restarting free roam.';
      this._save();
    }
    taskManager?.on?.('task_started', (task) => {
      if (task?.requestedBy === 'autonomy') this.activeRequestBaseline = this._sessionRequests();
    });
    taskManager?.on?.('task_completed', (task) => this._onTaskEnd(task));
    taskManager?.on?.('task_failed', (task) => this._onTaskEnd(task));
    taskManager?.on?.('task_cancelled', (task) => this._onTaskEnd(task));
    taskManager?.on?.('task_paused', (task) => this._onTaskEnd(task));
    taskManager?.on?.('emergency_stop', () => this.pause('Emergency stop activated'));
    taskManager?.on?.('builds_terminated',()=>this.stop());
    connectionManager?.on?.('bot_ready', () => this._schedule(250));
    if(taskManager?.buildsTerminated){this.state.mode='off';this.state.reason='Construction terminated by operator';this._save();}
    if (this.state.mode === 'running') this._schedule(250);
  }

  _sessionRequests() {
    return Number(this.apiClient?.getUsageStats?.()?.session?.requests) || 0;
  }

  _requestsUsed() {
    return this.baseRequestsUsed + (this.activeRequestBaseline === null
      ? 0 : Math.max(0, this._sessionRequests() - this.activeRequestBaseline));
  }

  _commitActiveRequests() {
    this.baseRequestsUsed = this._requestsUsed();
    this.activeRequestBaseline = null;
  }

  _save() {
    this.state.requestsUsed = this._requestsUsed();
    this.state.updatedAt = new Date().toISOString();
    this.memoryManager?.setRuntimeControl?.(CONTROL_KEY, JSON.stringify(this.state));
    this.emit('status_change', this.getStatus());
  }

  _showWaiting(reason) {
    if (this.state.reason !== reason) {
      this.state.reason = reason;
      this._save();
    }
    this._schedule();
  }

  getStatus() {
    const maxRequests = this.config?.autonomy?.maxRequests ?? 0;
    const maxGoals = this.config?.autonomy?.maxGoals ?? 0;
    return {
      ...this.state,
      requestsUsed: this._requestsUsed(),
      maxRequests,
      requestsRemaining: maxRequests > 0 ? Math.max(0, maxRequests - this._requestsUsed()) : null,
      maxGoals,
    };
  }

  _schedule(delay = TICK_MS) {
    if (this.closed || this.state.mode !== 'running') return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.tick().catch((err) => this.pause(`Goal selection failed: ${err.message}`));
    }, delay);
    this.timer.unref?.();
  }

  start() {
    if(this.taskManager?.buildsTerminated)throw new Error('Construction was terminated. Use /builds enable before restarting free roam.');
    if (this.taskManager?.emergencyStopped) throw new Error('Clear the emergency stop before enabling free roam.');
    const scope = scopeFor(this.config);
    if (this.state.scope && this.state.scope !== scope) {
      this.state = { mode: 'off', scope, startedAt: null, goalsAttempted: 0, goalsCompleted: 0, requestsUsed: 0 };
      this.baseRequestsUsed = 0;
      this.activeRequestBaseline = null;
      this.sessionBaseline = this._sessionRequests();
    }
    if (this.state.mode === 'off') {
      this.state = {
        mode: 'running', scope, startedAt: new Date().toISOString(),
        goalsAttempted: 0, goalsCompleted: 0, requestsUsed: 0,
        currentGoal: null, currentTaskId: null, consecutiveFailures: 0, reason: null,
      };
      this.baseRequestsUsed = 0;
      this.sessionBaseline = this._sessionRequests();
      this.activeRequestBaseline = null;
    } else {
      this.state.mode = 'running';
      this.state.reason = null;
      this.state.scope = scope;
    }
    this._save();
    this._schedule(0);
    return this.getStatus();
  }

  _cancelOwnWork(reason) {
    this._commitActiveRequests();
    if (this.taskManager?.activeTask?.requestedBy === 'autonomy') {
      this.taskManager.cancelCurrentTask(reason);
    }
    const queued = this.taskManager?.queue || [];
    for (const task of queued.filter((item) => item.requestedBy === 'autonomy')) {
      task.status = 'cancelled';
      task.errorMessage = reason;
      this.memoryManager?.saveTask?.(task);
    }
    if (this.taskManager) this.taskManager.queue = queued.filter((item) => item.requestedBy !== 'autonomy');
    this.state.currentTaskId = null;
    this.state.currentGoal = null;
  }

  pause(reason = 'Paused by operator') {
    this.goalAbortController?.abort();
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (this.state.mode === 'running') this._cancelOwnWork(reason);
    this.state.mode = 'paused';
    this.state.reason = reason;
    this._save();
    return this.getStatus();
  }

  stop() {
    this.goalAbortController?.abort();
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this._cancelOwnWork('Free roam stopped by operator');
    this.taskManager?.cancelAllTasks?.('Stopped by operator');
    this.state.mode = 'off';
    this.state.reason = 'Stopped by operator';
    this._save();
    return this.getStatus();
  }

  async tick() {
    if (this.closed || this.state.mode !== 'running') return;
    if (this.choosing) return;
    if (this.taskManager?.emergencyStopped) return this.pause('Emergency stop activated');
    const maxRequests = this.config?.autonomy?.maxRequests ?? 0;
    const maxGoals = this.config?.autonomy?.maxGoals ?? 0;
    if (maxRequests > 0 && this._requestsUsed() >= maxRequests) return this.pause('Free-roam API request budget reached');
    if (maxGoals > 0 && (this.state.goalsAttempted || 0) >= maxGoals) return this.pause('Free-roam goal budget reached');
    const bot = this.connectionManager?.getBot?.();
    if (!bot?.entity) return this._showWaiting('Waiting for Minecraft connection');
    if ((bot.health ?? 20) <= 0) return this._showWaiting('Waiting for respawn');
    const mode = bot.game?.gameMode;
    if (['creative', 'adventure', 'spectator', 1, 2, 3].includes(mode)) return this.pause('Free roam currently requires Survival mode');
    if (this.taskManager?.activeTask || this.taskManager?.queue?.length) {
      return this._showWaiting('Waiting for the current task to finish');
    }
    this.state.reason = 'Choosing a goal from the current world state';
    this._save();
    this.choosing = true;
    const controller = new AbortController();
    this.goalAbortController = controller;
    let goal;
    try {
      const observation = this.goalGenerator.observe(bot);
      const curriculum = this.experienceBrain?.voyager?.proposeNextTask?.({ stateSnapshot: observation }) || null;
      const historicalOutcomes = (this.state.recentOutcomes?.length ? this.state.recentOutcomes :
        (this.memoryManager?.getRecentTasks?.(12) || [])
          .filter(task => task.requestedBy === 'autonomy')
          .reverse()
          .map(task => ({ task: task.instruction, status: task.status, errorCode: task.errorCode || null, failureCode: task.errorCode || null })));
      const lastFailedTask = this.state.lastFailedTask || (
        this.state.lastFailedGoal
          ? ([...historicalOutcomes].reverse().find(item => ['failed', 'paused'].includes(item.status))?.task ||
            (curriculum?.key === this.state.lastFailedGoal ? curriculum.task : null))
          : null
      );
      const beforeRequests = this._sessionRequests();
      goal = await this.goalGenerator.choose({
        observation,
        curriculum,
        recentOutcomes: historicalOutcomes,
        lastFailedTask,
        abortSignal: controller.signal,
      });
      this.baseRequestsUsed += Math.max(0, this._sessionRequests() - beforeRequests);
      if (controller.signal.aborted || this.closed || this.state.mode !== 'running') return;
      if (this.taskManager?.emergencyStopped) return this.pause('Emergency stop activated');
      if (this.connectionManager?.getBot?.() !== bot || this.taskManager?.activeTask || this.taskManager?.queue?.length) {
        this._schedule();
        return;
      }
      if (!goal) {
        const failed = [...historicalOutcomes].reverse().find(item => ['failed', 'paused'].includes(item.status));
        return this.pause(`No safe next goal is available after ${failed?.failureCode || failed?.errorCode || 'an unclassified failure'}; review the last task.`);
      }
      if (!this.state.lastFailedTask && lastFailedTask) this.state.lastFailedTask = lastFailedTask;
      const maxConsecutiveFailures = this.config?.autonomy?.maxConsecutiveFailures ?? 20;
      if (goal.task === this.state.lastFailedTask && this.state.consecutiveFailures >= maxConsecutiveFailures) {
        return this.pause(`Goal "${goal.task}" failed ${maxConsecutiveFailures} times; operator review required`);
      }
      const task = this.taskManager.enqueueTask({ instruction: goal.task, requestedBy: 'autonomy', priority: 3, replaceCurrent: false });
      this.state.currentGoal = goal;
      this.state.currentTaskId = task.id;
      this.state.reason = null;
      this.state.decisionReason = goal.reason || null;
      this.state.goalSource = goal.source || 'local';
      this.state.decisionRule = goal.ruleId || null;
      this.state.lastObservation = {
        position: observation.position,
        dimension: observation.dimension,
        health: observation.health,
        food: observation.food,
        nearbyBlocks: observation.nearbyBlocks,
        nearbyHostiles: observation.nearbyHostiles,
        nearbyEntities: observation.nearbyEntities,
        groundBlock: observation.groundBlock,
      };
      this.state.goalsAttempted += 1;
      this._save();
    } catch (err) {
      if (!controller.signal.aborted) this.pause(`Could not choose free-roam goal: ${err.message}`);
      return;
    } finally {
      if (this.goalAbortController === controller) this.goalAbortController = null;
      this.choosing = false;
      if (this.state.mode === 'running' && !this.timer && !this.taskManager?.activeTask && !this.taskManager?.queue?.length) {
        this._schedule();
      }
    }
    this._schedule();
  }

  _onTaskEnd(task) {
    if (task?.id === this.state.currentTaskId) {
      this._commitActiveRequests();
      const goal = this.state.currentGoal;
      const failedTool = (Array.isArray(task._toolHistory) ? [...task._toolHistory] : [])
        .reverse().find(entry => entry?.ok === false);
      const failureCode = failedTool?.errorCode || task.errorCode || null;
      this.state.recentOutcomes = [...(this.state.recentOutcomes || []), {
        task: goal?.task || task.instruction,
        status: task.status,
        errorCode: task.errorCode || null,
        failureCode,
        failedTool: failedTool?.name || null,
      }].slice(-8);
      this.state.currentTaskId = null;
      this.state.currentGoal = null;
      if (task.status === 'completed') {
        this.state.goalsCompleted += 1;
        this.state.consecutiveFailures = 0;
        this.state.lastFailedGoal = null;
        this.state.lastFailedTask = null;
      } else if (task.status === 'failed' || task.status === 'paused') {
        const infrastructureFailure = isInfrastructureFailure(task.errorCode) || isInfrastructureFailure(failureCode);
        this.state.lastFailedGoal = infrastructureFailure ? null : goal?.key || null;
        this.state.lastFailedTask = infrastructureFailure ? null : goal?.task || task.instruction;
        this.state.consecutiveFailures = infrastructureFailure ? 0 : (this.state.consecutiveFailures || 0) + 1;
        if (task.status === 'paused' || infrastructureFailure || /REQUEST_LIMIT/i.test(task.errorCode || '')) {
          this.pause(`Provider or task paused: ${task.errorCode || task.errorMessage || 'unknown'}`);
          return;
        }
      }
      this._save();
    }
    if (this.state.mode === 'running') {
      const failures = this.state.consecutiveFailures || 0;
      this._schedule(failures > 0 ? Math.min(60000, 1500 * (2 ** Math.min(failures, 6))) : 1500);
    }
  }

  close() {
    if (this.closed) return;
    this.goalAbortController?.abort();
    this._save();
    this.closed = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }
}

module.exports = { AutonomyDirector };
