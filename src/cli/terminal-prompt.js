'use strict';

const readline = require('readline');
const { summarizeInventory, getEquippedSlots } = require('../tools/inventory');
const { logEvents } = require('../utils/logger');
const { classifyMessageIntent } = require('../chat/companion-chat');

/**
 * Interactive terminal command/prompt REPL so the user can operate the bot
 * completely from the terminal without running or opening the web UI.
 */
class TerminalPrompt {
  constructor({
    config,
    connectionManager,
    taskManager,
    autonomyDirector,
    chatHandler,
    openrouter,
    memoryManager,
    autoLearner,
    experienceBrain,
    skillLoader,
    onExit,
    input = process.stdin,
    output = process.stdout,
  } = {}) {
    this.config = config;
    this.connectionManager = connectionManager;
    this.taskManager = taskManager;
    this.autonomyDirector = autonomyDirector;
    this.chatHandler = chatHandler;
    this.openrouter = openrouter;
    this.memoryManager = memoryManager;
    this.autoLearner = autoLearner;
    this.experienceBrain = experienceBrain || memoryManager?.experienceBrain || null;
    this.skillLoader = skillLoader;
    this.onExit = onExit;
    this.input = input;
    this.output = output;

    this.rl = null;
    this.started = false;
    this._handlingLine = false;
    this._boundListeners = [];
    this.verbose = false;
  }

  start() {
    if (this.started) return;
    this.started = true;

    const botName = this.config?.minecraft?.username || 'AI_Bot';
    this.rl = readline.createInterface({
      input: this.input,
      output: this.output,
      prompt: `${botName}> `,
      terminal: Boolean(this.input.isTTY),
    });

    this._writeBanner();
    this._bindEvents();

    this.rl.on('line', async (rawLine) => {
      const line = String(rawLine || '').trim();
      if (!line) {
        if (this.started) this.rl.prompt();
        return;
      }

      this._handlingLine = true;
      try {
        await this.handleLine(line);
      } catch (err) {
        this.printLine(`[terminal] Error: ${err.message}`);
      } finally {
        this._handlingLine = false;
      }

      if (this.started && this.rl) {
        this.rl.prompt();
      }
    });

    this.rl.on('SIGINT', async () => {
      this.printLine('\nShutting down...');
      if (typeof this.onExit === 'function') {
        await this.onExit();
      } else {
        this.stop();
      }
    });

    this.rl.prompt();
  }

  stop() {
    if (!this.started) return;
    this.started = false;

    for (const { emitter, event, fn } of this._boundListeners) {
      emitter.removeListener(event, fn);
    }
    this._boundListeners = [];

    if (this.rl) {
      this.rl.close();
      this.rl = null;
    }
  }

  printLine(text) {
    if (!this.output) return;
    if (this.rl && this.input.isTTY) {
      readline.clearLine(this.output, 0);
      readline.cursorTo(this.output, 0);
      this.output.write(`${text}\n`);
      if (!this._handlingLine) {
        this.rl.prompt(true);
      }
    } else {
      this.output.write(`${text}\n`);
    }
  }

  _writeBanner() {
    this.printLine('');
    this.printLine('=== Minecraft AI Terminal Prompt ===');
    this.printLine('Type any natural-language instruction (e.g. "collect 16 oak logs and return to base")');
    this.printLine('Commands: /help  /status  /inv  /autonomy start|pause|stop|status  /stop  /terminatebuilds  /builds enable  /kill  /resetkill  /pause  /resume  /rerun  /thoughts  /verbose on|off  /patterns  /skills  /learnings  /brain  /learn <rule>  /provider  /model  /usage  /say <msg>  /reconnect  /quit');
    this.printLine('====================================');
    this.printLine('Creative team: /team start | /team status | /team stop | /team helper | /team standby');
  }

  _bindEvents() {
    const bind = (emitter, event, fn) => {
      if (typeof emitter?.on !== 'function') return;
      emitter.on(event, fn);
      this._boundListeners.push({ emitter, event, fn });
    };

    bind(this.taskManager, 'task_started', (task) => {
      this.printLine(`[TASK STARTED] "${task.instruction}" (${task.id})`);
    });

    bind(this.taskManager, 'task_completed', (task) => {
      this.printLine(`[TASK COMPLETED] "${task.instruction}" -> ${task.resultSummary || 'Done'}`);
    });

    bind(this.taskManager, 'task_failed', (task) => {
      this.printLine(`[TASK FAILED] "${task.instruction}" -> ${task.errorMessage || 'Unknown error'}`);
    });

    bind(this.taskManager, 'task_paused', (task) => {
      this.printLine(`[TASK PAUSED] "${task.instruction}" -> ${task.errorMessage || 'Paused'}`);
    });

    bind(this.taskManager, 'task_rerunning', (info) => {
      this.printLine(
        `[AUTO-RERUN ${info.attempt}/${info.maxAttempts}] Rerunning "${info.instruction}" in ${Math.round(
          info.delayMs / 1000
        )}s...`
      );
    });

    bind(this.taskManager, 'task_cancelled', (task) => {
      this.printLine(`[TASK CANCELLED] "${task.instruction}"`);
    });

    let previousAutonomyMode = this.autonomyDirector?.getStatus?.()?.mode;
    bind(this.autonomyDirector, 'status_change', (status) => {
      if (status.mode === 'paused' && previousAutonomyMode === 'running') {
        this.printLine(`[AUTONOMY PAUSED] ${status.reason || 'Review the last task.'} Use /autonomy start to resume.`);
      }
      previousAutonomyMode = status.mode;
    });

    bind(this.taskManager, 'bot_thought', (entry) => {
      if (!this.verbose && entry.kind !== 'decision') return;
      const tag =
        entry.kind === 'skill'
          ? 'SKILL'
          : entry.kind === 'playbook'
            ? 'PLAYBOOK'
            : entry.kind === 'decision'
              ? 'PLAN'
              : 'THOUGHT';
      this.printLine(`[${tag}] ${entry.thought}`);
    });

    bind(this.autoLearner, 'learned', (entry) => {
      if (!this.verbose) return;
      const suffix = entry.reinforced ? ' (reinforced)' : '';
      this.printLine(`[LEARNED][${entry.category}]${suffix} ${entry.text}`);
    });
    bind(this.experienceBrain, 'experience', (entry) => {
      if (!this.verbose) return;
      if (entry.kind === 'workflow') return;
      this.printLine(`[BRAIN] ${entry.tool}: reward ${entry.reward >= 0 ? '+' : ''}${entry.reward}` +
        `${entry.diamonds ? ` | earned diamonds +${entry.diamonds}` : ''}${entry.healthLost ? ` | HP lost ${entry.healthLost}` : ''}${entry.deaths ? ' | DEATH' : ''}`);
    });
    bind(this.experienceBrain?.voyager, 'voyager_skill_learned', (ev) => {
      this.printLine(`[VOYAGER] ${ev.upgraded ? 'Upgraded' : 'Learned'} verified skill "${ev.skillName}" v${ev.version} (successes: ${ev.successCount})`);
    });

    bind(this.autoLearner, 'task_reviewed', (review) => {
      if (review.source === 'ai') {
        this.printLine(`[AI REVIEW] ${review.summary} | Check: ${review.checkNote}`);
      } else {
        this.printLine(`[SUMMARY] ${review.summary}`);
        this.printLine(`[CHECK] ${review.checkNote}`);
      }
    });

    bind(this.connectionManager, 'bot_ready', ({ bot, isReconnect }) => {
      const pos = bot?.entity?.position;
      const coords = pos ? `(${Math.round(pos.x)}, ${Math.round(pos.y)}, ${Math.round(pos.z)})` : '';
      this.printLine(`[CONNECTED] ${isReconnect ? 'Reconnected' : 'Spawned'} as "${bot.username}" at ${coords}`);
    });

    bind(this.connectionManager, 'disconnected', ({ reason }) => {
      this.printLine(`[DISCONNECTED] ${reason}`);
    });

    // Keep prompt clean whenever background winston logs write to stdout
    bind(logEvents, 'log', () => {
      if (this.rl && this.input.isTTY) {
        setImmediate(() => {
          if (this.started && this.rl) {
            this.rl.prompt(true);
          }
        });
      }
    });
  }

  async handleLine(rawLine) {
    const line = String(rawLine || '').trim();
    if (!line) return { handled: false };

    if (/^(?:npm|npx|node|git|winget|powershell(?:\.exe)?|cmd(?:\.exe)?)(?:\s|$)/i.test(line)) {
      this.printLine('This is a shell command. Run it in a separate PowerShell terminal opened in the bot folder, not at Xyaa>. No gameplay task was created.');
      return { handled: true, command: 'shell-command', error: 'SHELL_COMMAND_NOT_GAMEPLAY' };
    }

    const lower = line.toLowerCase();
    const teamMatch = lower.match(/^\/team(?:\s+(start|stop|status|helper|standby))?$/);
    if (teamMatch) {
      try {
        const { controlTeam, teamSummary } = require('../team/commands');
        const status = await controlTeam(this.taskManager, teamMatch[1] || 'status');
        this.printLine(teamSummary(status));
        if (status.managerAssignment) this.printLine(`  ${status.owner}: manager-builder | ${status.managerAssignment.cells} assigned cells | ${status.managerAssignment.id}`);
        for (const worker of status.workers) this.printLine(`  ${worker.username}: ${worker.role} | ${worker.status}${worker.assignmentId ? ` | ${worker.assignmentId}` : worker.waitingFor && status.mode==='running' ? ` | ${worker.waitingFor}` : ''}`);
      } catch (err) { this.printLine(`Team: ${err.message}`); }
      return { handled: true, command: 'team' };
    }
    const buildControl=require('../utils/build-controls').buildControl(line);
    if(buildControl){
      if(buildControl==='terminate'){
        this.autonomyDirector?.stop();
        if(this.taskManager?.terminateAllBuilds)this.taskManager.terminateAllBuilds('Builds terminated from terminal');
        else this.taskManager?.cancelAllTasks('Builds terminated from terminal');
        this.printLine('Terminated active, queued and saved unfinished work. Construction is disabled until /builds enable. World blocks and saved projects were not cleared.');
      }else{this.taskManager?.enableBuilds?.();this.printLine('Construction enabled for new requests. Terminated tasks remain cancelled; free roam stays off.');}
      return{handled:true,command:buildControl==='terminate'?'terminatebuilds':'enablebuilds'};
    }
    if (/^\/setup(?:\s|$)/.test(lower)) {
      const { setupSummary } = require('../builder/staged-schematic');
      const store = this.taskManager?.projects;
      const id = line.split(/\s+/)[1];
      const project = id ? store?.get(id) : store?.recent(20).find(p => p.components.some(c => !c.supersededBy && c.data.blueprint?.staged));
      if (!project) this.printLine('No staged schematic project found. Use /setup <projectId> after a staged inspection.');
      else {
        this.printLine(`Setup checklist for project ${project.id}:`);
        for (const component of project.components.filter(c => !c.supersededBy && c.data.blueprint?.staged)) {
          const setup = setupSummary(component.data.blueprint, component.data.origin);
          this.printLine(`${setup.pendingCount} pending | ${JSON.stringify(setup.counts)}`);
          for (const entry of setup.requirements) this.printLine(`  ${entry.id}: ${entry.type || entry.kind} at (${entry.position.x}, ${entry.position.y}, ${entry.position.z}) — ${entry.reason}`);
        }
      }
      return { handled: true, command: 'setup' };
    }
    if (lower === '/projects') {
      const projects = this.taskManager?.projects?.recent(20) || [];
      if (!projects.length) this.printLine('No saved projects for this server and player.');
      for (const project of projects) {
        const designs = project.components.filter(c => !c.supersededBy && c.data?.blueprint);
        const names = designs.map(c => c.data.filename || c.data.blueprint.name).filter(Boolean).join(', ');
        const origin = designs[0]?.data.origin;
        const stopped = project.components.some(c => c.data?.operatorTerminated);
        this.printLine(`${project.id} | ${stopped ? 'terminated' : project.status} | ${names || project.instruction}${origin ? ` | (${origin.x}, ${origin.y}, ${origin.z})` : ''}`);
      }
      this.printLine('Resume a specific saved build with /resume <projectId> or /resume <filename>.');
      return { handled: true, command: 'projects' };
    }
    const verboseMatch = lower.match(/^\/verbose(?:\s+(on|off))?$/);
    if (verboseMatch) {
      if (verboseMatch[1]) this.verbose = verboseMatch[1] === 'on';
      this.printLine(`Detailed thoughts and learning logs: ${this.verbose ? 'on' : 'off'}. Use /verbose on|off; /thoughts shows recent reasoning.`);
      return { handled: true, command: 'verbose' };
    }

    if (['/kill', 'kill', '/emergency', 'emergency'].includes(lower)) {
      this.taskManager?.emergencyStop?.('Emergency stop from terminal');
      this.printLine('EMERGENCY STOP ACTIVE. Tasks, movement, connection, and API requests halted. Use /resetkill to clear it.');
      return { handled: true, command: 'kill' };
    }
    if (lower === '/resetkill') {
      this.taskManager?.clearEmergencyStop?.();
      this.printLine('Emergency stop cleared. Use /reconnect to rejoin; saved tasks will not auto-resume.');
      return { handled: true, command: 'resetkill' };
    }
    if (this.taskManager?.emergencyStopped && !['/help', 'help', '?', '/status', 'status', '/autonomy status', '/autonomy', '/quit', 'quit', '/exit', 'exit'].includes(lower)) {
      this.printLine('Emergency stop is active. Use /resetkill before issuing commands.');
      return { handled: true, command: 'emergency_blocked' };
    }

    const autonomyMatch = lower.match(/^\/autonomy(?:\s+(start|pause|stop|status))?$/);
    if (autonomyMatch) {
      const action = autonomyMatch[1] || 'status';
      if (!this.autonomyDirector) {
        this.printLine('Free roam is unavailable in this runtime.');
        return { handled: true, command: 'autonomy' };
      }
      try {
        const status = action === 'start' ? this.autonomyDirector.start()
          : action === 'pause' ? this.autonomyDirector.pause()
            : action === 'stop' ? this.autonomyDirector.stop()
              : this.autonomyDirector.getStatus();
        this.printLine(`Free roam: ${status.mode} | goals ${status.goalsCompleted}/${status.goalsAttempted} (limit ${status.maxGoals > 0 ? status.maxGoals : 'unlimited'}) | API requests ${status.requestsUsed}/${status.maxRequests > 0 ? status.maxRequests : 'unlimited'}${status.reason ? ` | ${status.reason}` : ''}`);
        if (action === 'stop') this.printLine('All active and queued tasks stopped. World blocks and saved projects were not cleared.');
        if (status.currentGoal?.task) this.printLine(`Current goal (${status.goalSource || 'local'}${status.decisionRule ? `/${status.decisionRule}` : ''}): ${status.currentGoal.task}${status.decisionReason ? ` | Why: ${status.decisionReason}` : ''}`);
      } catch (err) {
        this.printLine(`Free roam could not ${action}: ${err.message}`);
      }
      return { handled: true, command: `autonomy_${action}` };
    }

    if (lower === '/help' || lower === 'help' || lower === '?') {
      this.printLine(
        [
          'Terminal Commands:',
          '  <any instruction>   Give the AI an autonomous task (companion chat stays in Minecraft chat)',
          '  /chat <message>     Chat conversationally with the AI without stopping the active task',
          '  /status             Show connection, position, health, hunger, and active task',
          '  /team start|stop|status|helper|standby   Control shared-memory creative builders',
          '  /inv                Show bot inventory & equipped items',
          '  /stop               Stop free roam and all tasks; leave world blocks untouched',
          '  /terminatebuilds    Cancel active/queued/saved work and disable construction across restarts',
          '  /builds enable      Allow new construction requests without restarting cancelled tasks',
          '  /autonomy start     Enable persistent, budgeted Survival free roam',
          '  /autonomy pause|stop|status   Pause free roam or stop all bot work',
          '  /kill               Latch emergency stop, disconnect, and block all API requests',
          '  /resetkill          Clear emergency stop (then use /reconnect)',
          '  /pause              Pause current task (resumable later)',
          '  /resume [name|id]   Resume the latest task or a named saved project',
          '  /projects           List saved project names, IDs and locations',
          '  /rerun              Rerun the last failed or completed command',
          '  /thoughts           Show recent LLM reasoning and action decisions',
          '  /verbose on|off     Toggle detailed thought and learning logs (default off)',
          '  /setup [projectId]  Show saved staged schematic setup requirements',
          '  /patterns [key]     Show verified replay patterns and version history',
          '  /skills [name]      List loaded Markdown skills (or /skills reload, /skills <name>)',
          '  /learnings          Show saved survival & shortcut lessons from learnings.md',
          '  /brain [curve|skills|voyager] Show experience stats, learning curve, Q-skills, or Voyager skills',
          '  /curriculum         Show Voyager progression milestones and next suggested task',
          '  /learn <rule>       Save a permanent rule/shortcut to learnings.md',
          '  /provider [name]    Show or switch active API provider (openrouter | nous)',
          '  /model [id]         Show or switch the exact active model ID',
          '  /usage              Show OpenRouter token & request usage',
          '  /say <text>         Send a chat message to the Minecraft server',
          '  /reconnect          Reconnect to the Minecraft server',
          '  /quit | /exit       Gracefully disconnect and exit',
        ].join('\n')
      );
      return { handled: true, command: 'help' };
    }

    if (/^\/brain(?:\s|$)/i.test(line)) {
      const brain = this.experienceBrain;
      if (!brain?.enabled) {
        this.printLine('Experience brain is disabled.');
      } else if (lower === '/brain curve') {
        const curve = brain.getLearningCurve(12);
        this.printLine('Learning curve (50-experience batches): batch | actions | reward | diamonds | HP lost | deaths');
        for (const p of curve) this.printLine(`${p.batch} | ${p.actions} | ${p.reward.toFixed(1)} | ${p.diamonds} | ${p.health_lost} | ${p.deaths}`);
        if (!curve.length) this.printLine('No experiences yet.');
      } else if (lower === '/brain skills') {
        const skills = brain.listSkills();
        for (const s of skills) this.printLine(`${s.tool_name} ${s.target}: Q=${s.q_value.toFixed(2)}, observations=${s.visits}, HP lost=${s.health_lost}, deaths=${s.deaths} | ${s.skill_path}`);
        if (!skills.length) this.printLine('No rewarded/harmful skills recorded yet.');
      } else if (lower === '/brain voyager') {
        const vSkills = brain.voyager?.listSkills(15) || [];
        const vStats = brain.voyager?.getStats() || { skills: 0, upgradedVersions: 0, curriculumCompleted: 0, curriculumFailed: 0 };
        this.printLine(
          `Voyager Skill Library: ${vStats.skills} skill(s), ${vStats.upgradedVersions} upgrade(s) | Curriculum: ${vStats.curriculumCompleted} completed, ${vStats.curriculumFailed} failed`
        );
        for (const vs of vSkills) {
          this.printLine(`  - ${vs.name} v${vs.version} [critic=${vs.criticScore}, ok=${vs.successCount}, fail=${vs.failCount}]: ${vs.steps.map((st) => st.tool).join(' -> ')}`);
        }
        if (!vSkills.length) this.printLine('No verified Voyager skills recorded yet.');
      } else {
        const s = brain.getStats();
        this.printLine(`Experience brain: SQLite + observational Q-learning (CPU) | events ${s.events} | actions ${s.actions} | verified safe progress ${s.safe_actions}`);
        this.printLine(`Reward ${s.total_reward.toFixed(1)} | diamonds earned ${s.diamonds} | HP lost ${s.health_lost} | deaths ${s.deaths}`);
        if (s.voyager) {
          this.printLine(
            `Voyager Learning: verifiedSkills=${s.voyager.skills} (upgrades=${s.voyager.upgradedVersions}) | ` +
              `curriculum=${s.voyager.curriculumCompleted} completed / ${s.voyager.curriculumFailed} failed`
          );
        }
        if (s.smartBrain) {
          this.printLine(
            `SmartBrainLib: activity=${s.smartBrain.activity} | running=[${(s.smartBrain.runningBehaviours || []).join(', ') || 'none'}] | ` +
              `hostiles=${s.smartBrain.nearbyHostiles?.length || 0} | projectiles=${s.smartBrain.incomingProjectiles || 0} | ` +
              `stations=${s.smartBrain.nearbyStations?.length || 0} | unreachable=${s.smartBrain.unreachableTargets || 0}`
          );
        }
        this.printLine(`Generated skill files: ${brain.skillsDir}`);
      }
      return { handled: true, command: 'brain' };
    }

    if (lower === '/curriculum' || lower === 'curriculum') {
      const voyager = this.experienceBrain?.voyager;
      if (!voyager?.enabled) {
        this.printLine('Voyager curriculum is disabled.');
        return { handled: true, command: 'curriculum' };
      }
      const prog = voyager.getCurriculumProgress();
      const next = voyager.proposeNextTask();
      this.printLine(`Voyager Curriculum (${prog.completed.length}/${prog.totalMilestones} milestones completed, ${prog.failed.length} failed):`);
      if (next) {
        this.printLine(`  Next suggested task (tier ${next.tier}): "${next.task}"`);
        this.printLine(`  Context: ${next.context}`);
      } else {
        this.printLine('  All curriculum milestones satisfied!');
      }
      return { handled: true, command: 'curriculum' };
    }

    if (lower === '/quit' || lower === '/exit' || lower === 'exit' || lower === 'quit') {
      this.printLine('Disconnecting and exiting...');
      if (typeof this.onExit === 'function') {
        await this.onExit();
      } else {
        this.stop();
      }
      return { handled: true, command: 'quit' };
    }

    if (lower === '/status' || lower === 'status') {
      const conn = this.connectionManager?.getStatus();
      const bot = this.connectionManager?.getBot();
      const snap = this.taskManager?.getStatusSnapshot();
      const pos = bot?.entity?.position;
      const posStr = pos ? `(${Math.round(pos.x)}, ${Math.round(pos.y)}, ${Math.round(pos.z)})` : 'not spawned';
      const hpStr = bot?.entity ? `HP ${Math.round(bot.health ?? 20)}/20 | Food ${Math.round(bot.food ?? 20)}/20` : 'offline';

      this.printLine(`Connection: ${conn?.status || 'unknown'} (${conn?.host}:${conn?.port} as ${conn?.username})`);
      if (snap?.emergencyStopped) this.printLine('EMERGENCY STOP ACTIVE: /resetkill to clear; /reconnect to rejoin.');
      this.printLine(`State: ${hpStr} | Pos: ${posStr} | Model: ${this.openrouter?.getModel()}`);
      if (this.autonomyDirector) this.printLine(`Free roam: ${this.autonomyDirector.getStatus().mode}`);
      if (this.taskManager?.teamCoordinator) this.printLine(require('../team/commands').teamSummary(this.taskManager.teamCoordinator.getStatus()));
      if (snap?.constructionStatus) {
        for (const line of require('../planning/operator-status').formatOperatorStatusLines(snap.constructionStatus)) {
          this.printLine(line);
        }
      }
      if (snap?.activeTask) {
        this.printLine(
          `Active Task: [${snap.activeTask.status}] "${snap.activeTask.instruction}" (cycle ${snap.activeTask.progress?.cycleCount || 0})`
        );
        for (const step of snap.activeTask.plan || []) {
          this.printLine(`  - [${step.status}] ${step.title}`);
        }
      } else {
        this.printLine(`Active Task: Idle (queued: ${snap?.queuedCount || 0})`);
      }
      return { handled: true, command: 'status' };
    }

    if (lower === '/inv' || lower === '/inventory' || lower === 'inventory' || lower === 'inv') {
      const bot = this.connectionManager?.getBot();
      if (!bot || !bot.entity) {
        this.printLine('Bot is not connected/spawned.');
        return { handled: true, command: 'inventory' };
      }
      const inv = summarizeInventory(bot);
      const eq = getEquippedSlots(bot);
      this.printLine(`Slots used: ${inv.totalStacks}/36 (free: ${inv.emptySlots})`);
      this.printLine(`Equipped -> hand: ${eq.hand?.name || 'none'}, off-hand: ${eq.offHand?.name || 'none'}, armor: ${[eq.head?.name, eq.torso?.name, eq.legs?.name, eq.feet?.name].filter(Boolean).join(', ') || 'none'}`);
      const entries = Object.entries(inv.counts).sort((a, b) => b[1] - a[1]);
      if (entries.length === 0) {
        this.printLine('Items: (empty)');
      } else {
        this.printLine(`Items: ${entries.map(([k, v]) => `${k} x${v}`).join(', ')}`);
      }
      return { handled: true, command: 'inventory' };
    }

    if (lower === '/stop' || lower === 'stop' || /^clear active builds?$/.test(lower)) {
      this.autonomyDirector?.stop();
      this.taskManager?.cancelAllTasks('Stopped from terminal');
      this.printLine('Stopped free roam, tasks, and movement. World blocks and saved projects were not cleared.');
      return { handled: true, command: 'stop' };
    }

    if (lower === '/pause' || lower === 'pause') {
      const paused = this.taskManager?.pauseCurrentTask('Paused from terminal');
      this.printLine(paused ? 'Paused active task.' : 'No active task to pause.');
      return { handled: true, command: 'pause' };
    }

    if (/^\/?resume(?:\s|$)/i.test(line)) {
      const selector = line.replace(/^\/?resume\s*/i, '').trim();
      try {
        const resumed = this.taskManager?.resumePersistedTasks({ manual: true, ...(selector ? { selector } : {}) }) || [];
        this.printLine(resumed.length > 0 ? `Resumed ${resumed.length} task(s).` : 'No paused or unfinished tasks found.');
        for (const task of resumed) {
          const project = this.taskManager?.projects?.get(task.progress?.projectId);
          if (!project) continue;
          const component = project.components.find(c => !c.supersededBy && c.data?.blueprint);
          this.printLine(`Project ${project.id}: ${component?.data.filename || component?.data.blueprint.name || project.instruction}${component?.data.origin ? ` at (${component.data.origin.x}, ${component.data.origin.y}, ${component.data.origin.z})` : ''}`);
        }
        return { handled: true, command: 'resume', tasks: resumed };
      } catch (err) {
        this.printLine(err.message);
        return { handled: true, command: 'resume', error: err.code || 'RESUME_FAILED' };
      }
    }

    if (lower === '/rerun' || lower === 'rerun' || lower === '/retry' || lower === 'retry') {
      const rerunTask = this.taskManager?.rerunLastTask({ requestedBy: 'terminal' });
      if (!rerunTask) {
        this.printLine('No previous command found to rerun.');
      } else {
        this.printLine(`Rerunning command (${rerunTask.id}): "${rerunTask.instruction}"`);
      }
      return { handled: true, command: 'rerun', task: rerunTask || null };
    }

    if (lower === '/thoughts' || lower === '/thought' || lower === '/thinking' || lower === 'thoughts') {
      const thoughts =
        typeof this.taskManager?.getRecentThoughts === 'function'
          ? this.taskManager.getRecentThoughts(15)
          : [];
      if (thoughts.length === 0) {
        this.printLine('No thoughts recorded yet. Give the bot an instruction to see live thoughts.');
      } else {
        this.printLine(`Recent Bot Thoughts (${thoughts.length}):`);
        for (const t of thoughts) {
          const timeStr = t.timestamp ? t.timestamp.slice(11, 19) : '';
          const tag =
            t.kind === 'skill'
              ? 'SKILL'
              : t.kind === 'playbook'
                ? 'PLAYBOOK'
                : t.kind === 'decision'
                  ? 'PLAN'
                  : 'THOUGHT';
          this.printLine(`  [${timeStr}][${tag}] ${t.thought}`);
        }
      }
      return { handled: true, command: 'thoughts' };
    }

    if (lower === '/patterns' || lower.startsWith('/patterns ')) {
      const cache = this.experienceBrain?.localThoughts;
      const key = line.slice('/patterns'.length).trim();
      if (!cache?.isEnabled?.()) {
        this.printLine('Local pattern learning is unavailable.');
      } else if (key) {
        const versions = cache.listVersions(key);
        this.printLine(versions.length ? `Pattern ${key}:` : `No pattern found for ${key}.`);
        for (const v of versions) this.printLine(`  v${v.version} ${v.status}: ${v.successCount} success, ${v.failCount} failure; ${v.steps.map(s => s.tool).join(' -> ')}`);
      } else {
        const patterns = cache.listThoughts(15);
        this.printLine(patterns.length ? `Verified patterns (${patterns.length}):` : 'No verified patterns yet.');
        for (const p of patterns) this.printLine(`  ${p.thoughtKey} v${p.version}: ${p.successCount} success, ${p.failCount} failure; ${p.steps.map(s => s.tool).join(' -> ')}`);
      }
      return { handled: true, command: 'patterns' };
    }

    if (lower === '/skills' || lower === 'skills' || lower.startsWith('/skills ')) {
      if (!this.skillLoader) {
        this.printLine('SkillLoader is not enabled.');
        return { handled: true, command: 'skills' };
      }
      const arg = line.replace(/^\/?skills\s*/i, '').trim();
      if (arg.toLowerCase() === 'reload') {
        const reloaded = this.skillLoader.reloadIfChanged(true);
        this.printLine(`Reloaded ${reloaded.length} skill(s) from ${this.skillLoader.skillsDir}`);
        return { handled: true, command: 'skills' };
      }
      if (arg) {
        const skill = this.skillLoader.getSkill(arg);
        if (!skill) {
          this.printLine(`Skill "${arg}" not found. Run /skills to see loaded skills.`);
        } else {
          this.printLine(`Skill "${skill.name}" (${skill.relativePath}):`);
          this.printLine(`  Triggers: ${skill.triggers.join(', ') || '(none)'}`);
          this.printLine(skill.body);
        }
        return { handled: true, command: 'skills' };
      }
      const skills = this.skillLoader.listSkills();
      this.printLine(`Skills directory: ${this.skillLoader.skillsDir} (${skills.length} loaded)`);
      for (const s of skills) {
        const state = s.enabled ? (s.always ? 'always' : 'auto') : 'disabled';
        this.printLine(`  - ${s.name} [${state}] -> ${s.description || s.relativePath}`);
      }
      return { handled: true, command: 'skills' };
    }

    if (lower === '/learnings' || lower === 'learnings') {
      if (!this.autoLearner) {
        this.printLine('AutoLearner is not enabled.');
        return { handled: true, command: 'learnings' };
      }
      const data = this.autoLearner.getAllSections();
      this.printLine(`Playbook file: ${data.path}`);
      for (const [cat, entries] of Object.entries(data.sections)) {
        this.printLine(`  [${cat}] (${entries.length})`);
        for (const item of entries.slice(0, 10)) {
          this.printLine(`    - [${item.date}] ${item.text}${item.count > 1 ? ` (seen ${item.count}x)` : ''}`);
        }
      }
      return { handled: true, command: 'learnings' };
    }

    if (lower === '/learn' || lower.startsWith('/learn ')) {
      const note = line.slice('/learn'.length).trim();
      if (!note) {
        this.printLine('Usage: /learn <permanent survival tip or shortcut>');
      } else if (!this.autoLearner) {
        this.printLine('AutoLearner is not enabled.');
      } else {
        this.autoLearner.recordLesson({ category: 'notes', text: note });
        this.printLine(`Saved to playbook (${this.autoLearner.mdPath}): "${note}"`);
      }
      return { handled: true, command: 'learn' };
    }

    if (lower === '/usage') {
      const usage = this.openrouter?.getUsageStats();
      this.printLine(
        `Session: ${usage?.session?.requests || 0} requests, ${usage?.session?.totalTokens || 0} tokens | Total (SQLite): ${usage?.persistent?.totalRequests || 0} requests, ${usage?.persistent?.totalTokens || 0} tokens`
      );
      return { handled: true, command: 'usage' };
    }

    if (lower === '/provider' || lower.startsWith('/provider ') || lower === '/api' || lower.startsWith('/api ')) {
      const arg = line.replace(/^\/(provider|api)\b/i, '').trim().toLowerCase();
      if (!arg) {
        const cur = this.openrouter?.getProviderConfig();
        const altName = cur?.name === 'nous' ? 'openrouter' : 'nous';
        const alt = this.openrouter?.getProviderConfig(altName);
        this.printLine(
          `Active API: ${cur?.name} (${cur?.baseUrl}, model=${cur?.model}) | 2nd API: ${alt?.name} (${alt?.apiKey ? 'configured' : 'no key'}, model=${alt?.model || 'none'})`
        );
      } else {
        const updated = this.openrouter?.setProvider(arg);
        this.printLine(`Switched active API to ${updated.label} (${updated.baseUrl}, model=${updated.model})`);
      }
      return { handled: true, command: 'provider' };
    }

    if (lower === '/model' || lower.startsWith('/model ')) {
      const nextModel = line.slice('/model'.length).trim();
      const provider = this.openrouter?.getProvider?.() || 'openrouter';
      const providerLabel = provider === 'nous' ? 'Nous' : 'OpenRouter';
      if (!nextModel) {
        this.printLine(`Current ${providerLabel} model: ${this.openrouter?.getModel()}`);
      } else {
        const updated = this.openrouter?.setModel(nextModel);
        this.printLine(`Switched active ${providerLabel} model to: ${updated}`);
      }
      return { handled: true, command: 'model' };
    }

    if (/^\/(chat|talk|ask)(?:\s|$)/i.test(line)) {
      const msg = line.replace(/^\/(chat|talk|ask)\b/i, '').trim();
      if (!msg) {
        this.printLine('Usage: /chat <message to talk with AI companion>');
      } else {
        const res = await this.chatHandler.executeCommand({
          instruction: msg,
          requestedBy: 'terminal',
          channel: 'terminal',
          mode: 'chat',
        });
        const botName = this.connectionManager?.getBot?.()?.username || this.config?.minecraft?.username || 'AI_Bot';
        if (res?.reply) {
          this.printLine(`[CHAT] ${botName}: ${res.reply}`);
        } else {
          this.printLine(`[CHAT] (${res?.reason || 'no reply available'})`);
        }
      }
      return { handled: true, command: 'chat' };
    }

    if (lower.startsWith('/say ')) {
      const msg = line.slice(5).trim();
      if (!msg) {
        this.printLine('Usage: /say <message>');
      } else if (!this.connectionManager?.isConnected()) {
        this.printLine('Cannot send chat: bot is not connected.');
      } else {
        this.chatHandler.sendChat(msg);
        this.printLine(`Sent chat: ${msg}`);
      }
      return { handled: true, command: 'say' };
    }

    if (lower === '/reconnect') {
      this.printLine('Reconnecting to Minecraft server...');
      this.connectionManager?.connect().catch((err) => {
        this.printLine(`Reconnect attempt failed: ${err.message}`);
      });
      return { handled: true, command: 'reconnect' };
    }

    // Any unknown slash command warns user instead of sending to LLM
    if (line.startsWith('/')) {
      this.printLine(`Unknown terminal command "${line}". Type /help for available commands.`);
      return { handled: false, command: 'unknown' };
    }

    // A bare greeting is not a gameplay objective. Reply locally so it cannot
    // start a build or spend an AI request just to say hello.
    if (classifyMessageIntent(line).isGreeting) {
      const botName = this.connectionManager?.getBot?.()?.username || this.config?.minecraft?.username || 'AI_Bot';
      this.printLine(`[CHAT] ${botName}: Hey! Give me a task, or use /chat to talk.`);
      return { handled: true, command: 'greeting' };
    }

    // Terminal bare lines always run as autonomous objectives (companion chat is restricted to Minecraft chat unless /chat is explicit).
    const res = await this.chatHandler.executeCommand({
      instruction: line,
      requestedBy: 'terminal',
      mode: 'task',
    });

    if (res?.mode === 'chat_reply') {
      const botName = this.connectionManager?.getBot?.()?.username || this.config?.minecraft?.username || 'AI_Bot';
      if (res.reply) {
        this.printLine(`[CHAT] ${botName}: ${res.reply}`);
      }
      return { handled: true, command: 'chat', result: res };
    }

    if (!this.connectionManager?.isConnected()) {
      this.printLine('Note: Bot is not currently spawned; command will start as soon as connected.');
    }

    return { handled: true, command: 'objective', result: res };
  }
}

module.exports = {
  TerminalPrompt,
};
