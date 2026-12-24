'use strict';

const EventEmitter = require('events');
const crypto = require('crypto');
const { stopPathfinder } = require('../bot/plugins');
const { projectsFor, scopeFor, resumeRequest } = require('../memory/build-projects');
const { liveContext, sameContext } = require('../bot/runtime-context');
const { pendingComponents } = require('../memory/project-state');
const { reopenChangedComponents } = require('./construction-verifier');

/**
 * Coordinates task queuing, priority ordering, persistent recovery across server
 * restarts/disconnects, cancellation, and live status updates.
 */
class TaskManager extends EventEmitter {
  constructor({ executor, memoryManager, connectionManager, config, logger, apiClient = null } = {}) {
    super();
    this.executor = executor;
    this.memoryManager = memoryManager;
    this.connectionManager = connectionManager;
    this.config = config;
    this.logger = logger;
    this.apiClient = apiClient;
    this.emergencyStopped = memoryManager?.getRuntimeControl?.('emergency_stop') === '1';
    this.buildsTerminated=memoryManager?.getRuntimeControl?.('builds_terminated')==='1';
    this.terminatedTaskIds=new Set();
    if (this.emergencyStopped) this.apiClient?.haltRequests?.();

    this.queue = [];
    this.activeTask = null;
    this.activeAbortController = null;
    this.processing = false;
    this.lastTask = null;
    this.sessionTaskIds = new Set();
    if (memoryManager) {
      memoryManager.activeSessionTaskIds = this.sessionTaskIds;
      memoryManager.isolateActiveBuildSite = true;
    }
    this.rerunTimer = null;
    this.recentThoughts = [];
    this.projects = projectsFor(memoryManager, config);
    this.runtimeContext = null;
    this.boundBot = null;
    connectionManager?.on?.('bot_ready', ({ bot }) => this.attachBot(bot));
    const bot = connectionManager?.getBot?.();
    if (bot?.entity) this.attachBot(bot);
  }

  attachBot(bot) {
    if (this.boundBot !== bot) {
      this.boundBot?.removeListener?.('game', this.onGameChange);
      if (this.boundBot && this.activeTask) this.pauseCurrentTask('Connection replaced; validating task context.', { resumeOnReconnect: true });
      this.boundBot = bot;
      this.onGameChange = () => this.syncContext(bot);
      bot?.on?.('game', this.onGameChange);
    }
    this.syncContext(bot);
  }

  syncContext(bot = this.connectionManager?.getBot()) {
    const current = liveContext(bot, this.config);
    const changed = this.runtimeContext && (this.runtimeContext.scope !== current.scope ||
      ['dimension', 'gameMode'].some(key => this.runtimeContext[key] != null && current[key] != null && this.runtimeContext[key] !== current[key]));
    if (changed) {
      this.cancelAllTasks('Server, dimension, or game mode changed; old objectives were stopped.');
      this.lastTask = null;
      this.recentThoughts = [];
      this.logger?.info?.('World context changed: discarded old queued work and cached decisions. Send the current objective again.');
    }
    this.runtimeContext = current;
    this.projects = projectsFor(this.memoryManager, this.config);
    return current;
  }

  recordThought({ task = null, thought, kind = 'thought', round = null }) {
    const clean = String(thought || '').replace(/\s+/g, ' ').trim();
    if (!clean) return null;

    const entry = {
      timestamp: new Date().toISOString(),
      taskId: task?.id || this.activeTask?.id || null,
      instruction: task?.instruction || this.activeTask?.instruction || null,
      kind,
      round,
      thought: clean.slice(0, 320),
    };
    this.recentThoughts.push(entry);
    if (this.recentThoughts.length > 30) {
      this.recentThoughts.shift();
    }
    this.emit('bot_thought', entry);
    return entry;
  }

  getRecentThoughts(limit = 15) {
    return this.recentThoughts.slice(-Math.max(1, limit));
  }

  enqueueTask({ instruction, requestedBy = 'system', priority = 5, rerunAttempt = 0, replaceCurrent = true, sourceChannel = null }) {
    const control=require('../utils/build-controls').buildControl(instruction);
    if(control==='terminate')return{control,status:'cancelled',...this.terminateAllBuilds()};
    if(control==='enable'){this.enableBuilds();return{control,status:'completed'};}
    if(this.buildsTerminated&&require('../utils/build-controls').isBuildTask({instruction}))throw new Error('Construction is disabled. Use /builds enable before starting a new build. Terminated tasks will stay cancelled.');
    if (this.emergencyStopped) throw new Error('Emergency stop is active. Clear it from the terminal or dashboard before starting tasks.');
    const cleanInstruction = String(instruction || '').trim();
    if (!cleanInstruction) {
      throw new Error('Task instruction cannot be empty.');
    }

    const executionContext = this.syncContext();
    const { resumeSelector, resumeIdentityScore } = require('../memory/resume-selection');
    const selector = resumeRequest(cleanInstruction) ? resumeSelector(cleanInstruction) : null;
    let project = this.projects?.findResume(cleanInstruction, { dimension: executionContext.dimension, version: this.connectionManager?.getBot()?.version });
    if (project && !resumeRequest(cleanInstruction) && !this.sessionTaskIds.has(project.taskId)) project = null;
    if (project && this.connectionManager?.getBot()?.entity) reopenChangedComponents(project, this.connectionManager.getBot());
    if (!project && resumeRequest(cleanInstruction) && this.memoryManager) {
      const bot = this.connectionManager?.getBot();
      if (bot?.entity) {
        for (const previous of this.memoryManager.getLegacyBuildTasks?.(20) || this.memoryManager.getRecentTasks(20)) {
          if (previous.status === 'completed' || previous.progress?.operatorTerminated || require('../utils/build-controls').buildControl(previous.instruction) || !previous.progress?.latestBlueprintTargets?.length) continue;
          if (selector && !Number.isFinite(resumeIdentityScore({ instruction: previous.instruction, components: [] }, selector))) continue;
          project = this.projects?.migrateLegacy(previous, bot);
          if (project) break;
        }
      }
    }
    if (!project && selector) throw Object.assign(new Error('No matching saved project in this server/player, dimension and Minecraft version. Use /projects to check names and IDs. No other build was started.'), { code: 'PROJECT_NOT_FOUND' });
    const previous = project && (this.activeTask?.progress?.projectId === project.id ? this.activeTask : this.memoryManager?.getTask?.(project.taskId));
    const restored = previous ? JSON.parse(JSON.stringify(previous.progress || {})) : {};
    const reusePlan = project && sameContext(restored.executionContext, executionContext);
    const liveComponents=project?.components.filter(c=>!c.supersededBy)||[];
    const setupBot=this.connectionManager?.getBot?.();
    const setupReady=require('../bot/creative').isCreative(setupBot)&&liveComponents.length>0&&liveComponents.every(c=>require('../builder/staged-schematic').stagedStructureMatches(setupBot,c.data));
    const requestSetup=/\bsetup\b/i.test(cleanInstruction)||setupReady;
    const repairSetup=requestSetup&&/\brepair\b/i.test(cleanInstruction);

    // Immediate preemption: any new prompt cancels current/pending tasks so it runs right away
    if (replaceCurrent) {
      this.cancelAllTasks(`Replaced by new prompt: "${cleanInstruction}"`, { replacement: true });
    }

    const task = {
      id: `task_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
      instruction: project?.instruction || cleanInstruction,
      requestedBy,
      status: 'pending',
      priority: Math.min(10, Math.max(1, Number(priority) || 5)),
      plan: reusePlan ? JSON.parse(JSON.stringify(previous?.plan || [])) : [],
      progress: project
        ? {
            ...restored,
            command: cleanInstruction,
            sourceChannel,
            scope: scopeFor(this.config),
            projectId: project.id,
            resumeRequest: cleanInstruction,
            resumeExistingProject: true,
            localProjectPending: !requestSetup && pendingComponents(project).length > 0,
            setupRepairAuthorized:repairSetup,
            localSchematicSetup: requestSetup ? { projectId: project.id, phase: 'all', maxActions: 4, ...(repairSetup?{repair:true}:{}) } : restored.localSchematicSetup || null,
            projectPendingComponents: pendingComponents(project).length,
            cycleCount: 0,
            localBatchCount: 0,
            efficiency: {},
            conversationHistory: [],
            clearAreaPlans: {},
            unverifiedStructureAnswers: 0,
          }
        : {
            command: cleanInstruction,
            sourceChannel,
            scope: scopeFor(this.config),
            ...(resumeRequest(cleanInstruction) ? { resumeExistingProject: true, missingProjectMemory: true } : {}),
          },
      currentStep: reusePlan ? previous?.currentStep || 0 : 0,
      errorCode: null,
      errorMessage: null,
      resultSummary: null,
      rerunAttempt,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      completedAt: null,
    };
    task.progress.executionContext = executionContext;
    this.sessionTaskIds.add(task.id);
    task.progress.contextPending = !this.connectionManager?.getBot()?.entity;
    if (project) {
      project.taskId = task.id;
      project.status = 'unfinished';
      this.projects.save(project);
      this.logger?.info?.(`Resuming saved project ${project.id} at its original site; no new house/site will be selected.`);
    }

    this.lastTask = {
      id: task.id,
      executionContext,
      instruction: task.instruction,
      requestedBy: task.requestedBy,
      priority: task.priority,
    };

    if (this.memoryManager) {
      this.memoryManager.saveTask(task);
    }

    this.queue.push(task);
    this.queue.sort((a, b) => b.priority - a.priority);
    this.emit('task_queued', task);
    this.emit('status_change', this.getStatusSnapshot());

    this._processNext();
    return task;
  }

  /**
   * Re-enqueue the most recent command (either from memory or persisted SQLite history).
   */
  rerunLastTask({ requestedBy = null } = {}) {
    if (this.emergencyStopped || this.buildsTerminated || this.lastTask?.progress?.operatorTerminated) return null;
    let source = this.lastTask;
    const currentCtx = liveContext(this.connectionManager?.getBot(), this.config);
    if (source && source.executionContext && !sameContext(source.executionContext, currentCtx)) source = null;
    if (!source || !source.instruction) {
      return null;
    }
    return this.enqueueTask({
      instruction: source.instruction,
      requestedBy: requestedBy || source.requestedBy || 'system',
      priority: source.priority || 5,
      rerunAttempt: 0,
    });
  }

  /**
   * Load unfinished tasks from SQLite (e.g. after reconnect or bot restart)
   * and resume them when connected.
   */
  resumePersistedTasks({ includeManual = true, includeEmergency = false, manual = false, selector = null } = {}) {
    if(this.buildsTerminated)return [];
    if (this.emergencyStopped) return [];
    if (!this.memoryManager) return [];
    this.syncContext?.();
    if (manual && selector) return [this.enqueueTask({ instruction: `resume ${selector}`, requestedBy: 'terminal' })];
    if (manual) {
      const previous = this.memoryManager.getRecentTasks?.(1)[0];
      if (!previous?.progress?.operatorTerminated && previous?.progress?.creativeSitePreparation && ['failed', 'cancelled'].includes(previous.status) &&
          (!previous.progress.executionContext || sameContext(previous.progress.executionContext, this.runtimeContext))) {
        previous.status = 'paused'; previous.progress.pauseKind = 'manual'; this.memoryManager.saveTask(previous);
      }
    }
    const latestId = this.memoryManager.getRecentTasks?.(1)[0]?.id;
    const allResumable = this.memoryManager.getActiveOrResumableTasks().filter(task => {
      if(task.progress?.operatorTerminated||require('../utils/build-controls').buildControl(task.instruction))return false;
      if (task.progress?.waitingForRepairDesign) return false;
      if (!manual && !includeManual && task.status === 'paused' && task.progress?.pauseKind !== 'disconnect' &&
          !(includeEmergency && task.progress?.pauseKind === 'emergency')) return false;
      if (!manual && !includeEmergency && task.status === 'paused' && task.progress?.pauseKind === 'emergency') return false;
      if (latestId && task.id !== latestId) return false;
      if (task.progress?.executionContext && !sameContext(task.progress.executionContext, this.runtimeContext)) return false;
      if (!task.progress?.executionContext && this.runtimeContext?.dimension && !task.progress?.pauseKind) return false;
      return true;
    }).slice(0, 1);

    if (manual && allResumable[0]?.progress?.projectId) {
      return [this.enqueueTask({ instruction: `resume ${allResumable[0].progress.projectId}`, requestedBy: 'terminal' })];
    }
    if (manual && !allResumable.length && (this.projects?.recent(20).some(project => project.status !== 'completed'&&!project.components.some(c=>c.data.operatorTerminated)) || this.memoryManager.getLegacyBuildTasks?.(20).some(task => task.status !== 'completed'&&!task.progress?.operatorTerminated&&!require('../utils/build-controls').buildControl(task.instruction)))) {
      return [this.enqueueTask({ instruction: 'resume building', requestedBy: 'terminal' })];
    }

    const added = [];
    for (const task of allResumable) {
      if (task.progress?.waitingForRepairDesign) continue;
      if (!manual && !includeManual && task.status === 'paused' && task.progress?.pauseKind !== 'disconnect' &&
          !(includeEmergency && task.progress?.pauseKind === 'emergency')) continue;
      if (!manual && !includeEmergency && task.status === 'paused' && task.progress?.pauseKind === 'emergency') continue;
      const alreadyQueued =
        (this.activeTask && this.activeTask.id === task.id) ||
        this.queue.some((t) => t.id === task.id);
      if (!alreadyQueued) {
        task.progress ||= {};
        if (manual && task.progress.creativeSitePreparation) {
          task.progress.localSiteBatchCount = 0;
          task.progress.creativeSitePreparation.zeroFillBatches = 0;
          task.progress.cycleCount = 0;
          task.progress.conversationHistory = [];
          task.progress.efficiency = {};
        }
        if (manual && !task.progress.projectId && task.progress.latestBlueprintTargets?.length) {
          this.projects?.migrateLegacy(task, this.connectionManager?.getBot());
        }
        if (task.progress.projectId) {
          if (manual) {
            task.progress.cycleCount = 0;
            task.progress.localBatchCount = 0;
            task.progress.efficiency = {};
          }
          task.progress.conversationHistory = [];
          task.progress.resumeExistingProject = true;
          const resumedProject = this.projects?.get?.(task.progress.projectId);
          const resumedComponents = resumedProject?.components?.filter(c => !c.supersededBy) || [];
          const setupBot = this.connectionManager?.getBot?.();
          const setupReady = require('../bot/creative').isCreative(setupBot) &&
            resumedComponents.length > 0 &&
            resumedComponents.every(c => require('../builder/staged-schematic').stagedStructureMatches(setupBot, c.data));
          if (setupReady) {
            task.progress.localProjectPending = false;
            task.progress.localSchematicSetup ||= {
              projectId: task.progress.projectId,
              phase: 'all',
              maxActions: 4,
              ...(task.progress.setupRepairAuthorized ? { repair: true } : {}),
            };
          } else {
            task.progress.localProjectPending = true;
          }
        }
        task.status = 'pending';
        this.sessionTaskIds?.add(task.id);
        delete task.progress.pauseKind;
        this.queue.push(task);
        added.push(task);
      }
    }

    if (added.length > 0) {
      this.queue.sort((a, b) => b.priority - a.priority);
      if (this.logger) {
        this.logger.info(`Resuming ${added.length} unfinished task(s) from SQLite memory.`);
      }
      this._processNext();
    }
    return added;
  }

  pauseCurrentTask(reason = 'Paused', { resumeOnReconnect = false, pauseKind = null } = {}) {
    this.emit('work_paused', { reason });
    if (this.rerunTimer) {
      clearTimeout(this.rerunTimer);
      this.rerunTimer = null;
    }
    if (!this.activeTask || !this.activeAbortController) return false;
    this.activeTask.progress ||= {};
    this.activeTask.progress.pauseKind = pauseKind || (resumeOnReconnect ? 'disconnect' : 'manual');
    this.activeTask._pauseRequested = true;
    this.activeTask._pauseReason = reason;
    if (this.memoryManager) this.memoryManager.saveTask(this.activeTask);
    const bot = this.connectionManager?.getBot();
    if (bot) stopPathfinder(bot);
    this.activeAbortController.abort();
    return true;
  }

  async beginEmergency() {
    const taskId = this.activeTask?.id;
    if (!taskId || !this.activeAbortController) return null;
    const paused = new Promise(resolve => {
      const onPaused = task => {
        if (task.id !== taskId) return;
        clearTimeout(timer);
        this.off('task_paused', onPaused);
        resolve(true);
      };
      const timer = setTimeout(() => {
        this.off('task_paused', onPaused);
        resolve(false);
      }, 3000);
      this.on('task_paused', onPaused);
    });
    if (!this.pauseCurrentTask('Survival emergency', { pauseKind: 'emergency' })) return null;
    await paused;
    return taskId;
  }

  endEmergency(taskId, { safe = true } = {}) {
    if (!taskId || !safe) return;
    if (this.activeTask?.id === taskId) {
      this._emergencyResumeRequested = taskId;
      return;
    }
    this.resumePersistedTasks({ includeManual: false, includeEmergency: true });
  }

  cancelCurrentTask(reason = 'Cancelled by user') {
    let cancelled = false;
    if (this.activeTask && this.activeAbortController) {
      this.activeTask._pauseRequested = false;
      this.activeTask._pauseReason = reason;
      this.activeAbortController.abort();
      cancelled = true;
    }
    const bot = this.connectionManager?.getBot();
    if (bot) {
      try {
        stopPathfinder(bot);
        bot.clearControlStates?.();
        if (bot.pvp) bot.pvp.forceStop();
        if (typeof bot.stopDigging === 'function') bot.stopDigging();
      } catch (_err) {
        // Ignore
      }
    }
    this.emit('status_change', this.getStatusSnapshot());
    return cancelled;
  }

  cancelAllTasks(reason = 'All tasks cancelled', { replacement = false } = {}) {
    this.emit('all_tasks_cancelled', { reason, replacement });
    if (this.rerunTimer) {
      clearTimeout(this.rerunTimer);
      this.rerunTimer = null;
    }
    for (const queued of this.queue) {
      queued.status = 'cancelled';
      queued.errorMessage = reason;
      if (this.memoryManager) this.memoryManager.saveTask(queued);
    }
    this.queue = [];
    this.cancelCurrentTask(reason);
  }

  terminateAllBuilds(reason='All builds terminated by operator'){
    this.buildsTerminated=true;
    this.memoryManager?.setRuntimeControl?.('builds_terminated','1');
    this._emergencyResumeRequested=null;
    const tasks=new Map([...(this.memoryManager?.getRecentTasks?.(2000)||[]),...(this.memoryManager?.getActiveOrResumableTasks?.()||[]),...this.queue,...(this.activeTask?[this.activeTask]:[])].map(task=>[task.id,task]));
    this.cancelAllTasks(reason);
    let cancelled=0;
    for(const task of tasks.values()){
      if(task.status==='completed')continue;
      task.progress||={};task.progress.operatorTerminated={at:new Date().toISOString(),reason};
      this.terminatedTaskIds.add(task.id);
      task._pauseRequested=false;task.status='cancelled';task.errorMessage=reason;
      this.memoryManager?.saveTask?.(task);cancelled++;
    }
    this.lastTask=null;
    const projects=this.projects?.terminateAll?.(reason)||0;
    this.emit('builds_terminated',{reason,cancelled,projects});
    this.emit('status_change',this.getStatusSnapshot());
    return{cancelled,projects};
  }

  enableBuilds(){
    this.buildsTerminated=false;this.memoryManager?.setRuntimeControl?.('builds_terminated','0');
    this.emit('status_change',this.getStatusSnapshot());
  }

  emergencyStop(reason = 'Emergency stop activated') {
    this.emergencyStopped = true;
    this.memoryManager?.setRuntimeControl?.('emergency_stop', '1');
    this.apiClient?.haltRequests?.();
    this._emergencyResumeRequested = null;
    this.cancelAllTasks(reason);
    this.emit('emergency_stop', { reason });
    this.connectionManager?.disconnect?.();
    this.emit('status_change', this.getStatusSnapshot());
    return this.getStatusSnapshot();
  }

  clearEmergencyStop() {
    this.memoryManager?.setRuntimeControl?.('emergency_stop', '0');
    this.emergencyStopped = false;
    this.apiClient?.resumeRequests?.();
    this.emit('status_change', this.getStatusSnapshot());
    return this.getStatusSnapshot();
  }

  getStatusSnapshot() {
    const recent = this.memoryManager ? this.memoryManager.getRecentTasks(8).filter(t => this.sessionTaskIds.has(t.id)) : [];
    const statusTask = this.activeTask || (this.lastTask && this.lastTask.progress?.projectId && this.lastTask.status !== 'completed' ? this.lastTask : null);
    const project = statusTask?.progress?.projectId ? this.projects?.get?.(statusTask.progress.projectId) || null : null;
    const verificationSummary = (task) => {
      const v = task?.progress?.projectWorldVerification;
      if (!v) return null;
      return {
        complete: Boolean(v.complete),
        geometryComplete: Boolean(v.geometryComplete),
        verifiedCount: v.verifiedCount,
        targetCount: v.targetCount,
        missingCount: v.missingCount,
        unloadedCount: v.unloadedCount || 0,
        issue: v.issue || null,
      };
    };
    const constructionStatus = require('./operator-status').buildOperatorStatus({
      task: statusTask,
      project,
      teamStatus: this.teamCoordinator?.getStatus?.() || null,
      emergencyStopped: this.emergencyStopped,
      buildsTerminated: this.buildsTerminated,
    });
    return {
      emergencyStopped: this.emergencyStopped,
      buildsTerminated:this.buildsTerminated,
      constructionStatus,
      activeTask: this.activeTask
        ? {
            id: this.activeTask.id,
            instruction: this.activeTask.instruction,
            requestedBy: this.activeTask.requestedBy,
            status: this.activeTask.status,
            priority: this.activeTask.priority,
            currentStep: this.activeTask.currentStep,
            plan: this.activeTask.plan,
            progress: {
              cycleCount: this.activeTask.progress?.cycleCount || 0,
              lastTool: this.activeTask.progress?.lastTool || null,
              projectId: this.activeTask.progress?.projectId || null,
              projectWorldVerification: verificationSummary(this.activeTask),
              schematicSetup: this.activeTask.progress?.schematicSetup || null,
              lastDiagnostic: this.activeTask.progress?.lastDiagnostic || null,
              evidence: this.activeTask.progress?.evidence || [],
              lastToolOk: this.activeTask.progress?.lastToolOk ?? null,
              efficiency: this.activeTask.progress?.efficiency
                ? {
                    requests: this.activeTask.progress.efficiency.requests || 0,
                    observations: this.activeTask.progress.efficiency.observations || 0,
                    actionCalls: this.activeTask.progress.efficiency.actionCalls || 0,
                    repeatedObservations: this.activeTask.progress.efficiency.repeatedObservations || 0,
                    localBrainHits: this.activeTask.progress.efficiency.localBrainHits || 0,
                  }
                : null,
              localBrainUsed: Boolean(this.activeTask.progress?.localBrainUsed),
            },
            errorMessage: this.activeTask.errorMessage,
            resultSummary: this.activeTask.resultSummary,
            updatedAt: this.activeTask.updatedAt,
          }
        : null,
      queuedCount: this.queue.length,
      queue: this.queue.map((t) => ({
        id: t.id,
        instruction: t.instruction,
        requestedBy: t.requestedBy,
        priority: t.priority,
        status: t.status,
      })),
      recentTasks: recent.map((t) => ({
        id: t.id,
        instruction: t.instruction,
        requestedBy: t.requestedBy,
        status: t.status,
        resultSummary: t.resultSummary,
        errorMessage: t.errorMessage,
        updatedAt: t.updatedAt,
        completedAt: t.completedAt,
      })),
    };
  }

  async _processNext() {
    if (this.emergencyStopped) return;
    if (this.processing) return;
    if (this.queue.length === 0) return;

    const bot = this.connectionManager?.getBot();
    if (!bot || !bot.entity) {
      return; // Will be resumed when bot_ready fires
    }

    this.processing = true;
    try {
      while (this.queue.length > 0) {
        if (this.emergencyStopped) break;
        const currentBot = this.connectionManager?.getBot();
        if (!currentBot || !currentBot.entity) break;

        const nextTask = this.queue.shift();
        if(nextTask.progress?.operatorTerminated)continue;
        this.activeTask = nextTask;
        this.activeAbortController = new AbortController();

        this.emit('task_started', nextTask);
        this.emit('status_change', this.getStatusSnapshot());

        const finishedTask = await this.executor.executeTask(nextTask, {
          getBot: () => this.connectionManager?.getBot(),
          abortController: this.activeAbortController,
          onThought: (info) => this.recordThought({ task: nextTask, ...info }),
        });

        if (this.emergencyStopped || this.terminatedTaskIds.has(nextTask.id) || nextTask.progress?.operatorTerminated) {
          finishedTask.status = 'cancelled';
          finishedTask.progress||={};
          if(this.terminatedTaskIds.has(nextTask.id)||nextTask.progress?.operatorTerminated)finishedTask.progress.operatorTerminated=nextTask.progress?.operatorTerminated||{at:new Date().toISOString(),reason:'Terminated by operator'};
          finishedTask.errorMessage = nextTask.progress?.operatorTerminated?.reason||'Emergency stop activated';
          this.memoryManager?.saveTask?.(finishedTask);
        }

        this.activeTask = null;
        this.activeAbortController = null;

        if (finishedTask.status === 'completed') {
          this.emit('task_completed', finishedTask);
        } else if (finishedTask.status === 'failed') {
          this.emit('task_failed', finishedTask);
          this._maybeAutoRerun(finishedTask);
        } else if (finishedTask.status === 'cancelled') {
          this.emit('task_cancelled', finishedTask);
        } else if (finishedTask.status === 'paused') {
          this.emit('task_paused', finishedTask);
          // Reconnect may arrive before the aborting tool has finished.
          // Queue the same persisted task once it is actually paused.
          const connected = this.connectionManager?.getBot();
          if (finishedTask.progress?.pauseKind === 'disconnect' && connected?.entity) {
            finishedTask.status = 'pending';
            delete finishedTask.progress.pauseKind;
            if (this.memoryManager) this.memoryManager.saveTask(finishedTask);
            this.queue.unshift(finishedTask);
            continue;
          }
          if (finishedTask.progress?.pauseKind === 'emergency' &&
              this._emergencyResumeRequested === finishedTask.id && connected?.entity) {
            this._emergencyResumeRequested = null;
            finishedTask.status = 'pending';
            delete finishedTask.progress.pauseKind;
            if (this.memoryManager) this.memoryManager.saveTask(finishedTask);
            this.queue.unshift(finishedTask);
            continue;
          }
          if (finishedTask.errorCode === 'PROVIDER_COOLDOWN_PAUSED' && finishedTask.requestedBy !== 'autonomy') {
            const delay = Math.min(300000, Math.max(2000, Number(finishedTask.resumeAfterMs) || 60000));
            if (this.rerunTimer) clearTimeout(this.rerunTimer);
            this.rerunTimer = setTimeout(() => {
              this.rerunTimer = null;
              this.resumePersistedTasks({ includeManual: false, includeEmergency: true });
            }, delay);
          }
          break; // Wait for reconnect/resume
        }

        this.emit('status_change', this.getStatusSnapshot());
      }
    } finally {
      this.processing = false;
      if (this.queue.length > 0) {
        setImmediate(() => this._processNext());
      }
    }
  }

  _maybeAutoRerun(failedTask) {
    if (this.emergencyStopped || this.buildsTerminated || failedTask.progress?.operatorTerminated) return;
    if (failedTask.requestedBy === 'autonomy') return;
    // A fresh build task loses its original footprint and can expand destructive work.
    if (/\b(build|building|house|repair|roof|walls?|flatten|structure|schematics?|farm)\b/i.test(failedTask.instruction || '')) return;
    const autoRerun = this.config?.ai?.autoRerunOnError ?? true;
    const maxReruns = this.config?.ai?.maxAutoReruns ?? 20;
    const delayMs = this.config?.ai?.rerunDelayMs ?? 3000;
    const nonRerunnable = new Set([
      'MISSING_API_KEY',
      'INVALID_API_KEY',
      'INSUFFICIENT_CREDITS',
      'MISSING_MODEL',
      'BAD_REQUEST',
      'INVALID_PROVIDER',
      'NO_PROGRESS',
      'NO_PROGRESS_DETECTED',
      'TASK_REQUEST_LIMIT',
      'MODEL_OUTPUT_LIMIT',
      'MAX_PLANNING_CYCLES',
      'TASK_CONTEXT_CHANGED',
      'CRAFT_SYNC_TIMEOUT',
      'CRAFT_NOT_VERIFIED',
      'SCHEMATIC_TOO_LARGE',
      'SCHEMATIC_SOURCE_REQUIRED',
      'SCHEMATIC_SOURCE_MISMATCH',
      'SCHEMATIC_FEATURE_UNSUPPORTED',
      'SCHEMATIC_SETUP_REQUIRED',
      'SCHEMATIC_FUNCTION_TEST_REQUIRED',
      'BLUEPRINT_TOO_LARGE',
      'NO_FLAT_SITE_FOUND',
      'BUILD_ACCESS_STALLED',
    ]);

    if (['QUANTITY_UNVERIFIED', 'CHECKLIST_INCOMPLETE'].includes(failedTask.errorCode)) return;
    if (!autoRerun || maxReruns <= 0) return;
    if (failedTask.errorCode && nonRerunnable.has(failedTask.errorCode)) return;

    const currentAttempt = failedTask.rerunAttempt || 0;
    if (currentAttempt >= maxReruns) return;

    const nextAttempt = currentAttempt + 1;
    if (this.logger) {
      this.logger.warn(
        `Auto-rerunning failed command "${failedTask.instruction}" (attempt ${nextAttempt}/${maxReruns}) in ${delayMs}ms...`
      );
    }

    this.emit('task_rerunning', {
      instruction: failedTask.instruction,
      attempt: nextAttempt,
      maxAttempts: maxReruns,
      delayMs,
      previousError: failedTask.errorMessage,
    });

    if (this.rerunTimer) {
      clearTimeout(this.rerunTimer);
    }
    this.rerunTimer = setTimeout(() => {
      this.rerunTimer = null;
      if (this.emergencyStopped) return;
      if (failedTask.progress?.executionContext && !sameContext(failedTask.progress.executionContext, liveContext(this.connectionManager?.getBot(), this.config))) return;
      this.enqueueTask({
        instruction: failedTask.instruction,
        requestedBy: failedTask.requestedBy,
        priority: failedTask.priority,
        rerunAttempt: nextAttempt,
      });
    }, delayMs);
  }
}

module.exports = {
  TaskManager,
};
