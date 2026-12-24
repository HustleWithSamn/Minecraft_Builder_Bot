'use strict';

const { compileSchema, parseToolArguments, validateWithSchema } = require('../utils/validation');
const { stopPathfinder } = require('../bot/plugins');
const { isNonSurvivalMode } = require('../utils/creative');
const { assertTaskContext, liveContext, sameContext, scopeFor } = require('../bot/runtime-context');
const { pendingComponents, isSchematicSourceRequest, schematicFarmMismatch } = require('../memory/project-state');

/**
 * Structured tool registry with JSON Schema validation, timeouts,
 * cancellation checks, and OpenAI/OpenRouter tool definition export.
 */
class ToolRegistry {
  constructor({ config, logger, brain = null } = {}) {
    this.config = config;
    this.logger = logger;
    this.brain = brain;
    this.tools = new Map();
    this._openAIToolsCache = new Map();
    this.isEmergencyStopped = () => false;
  }

  register(toolDef) {
    if (!toolDef || !toolDef.name || typeof toolDef.execute !== 'function') {
      throw new Error('Tool definition requires a valid name and execute() function.');
    }
    if (!toolDef.parameters || toolDef.parameters.type !== 'object') {
      throw new Error(`Tool "${toolDef.name}" parameters must be a JSON Schema object.`);
    }

    // Validate/compile schema at registration time to catch schema bugs early
    compileSchema(toolDef.parameters);

    this.tools.set(toolDef.name, {
      name: toolDef.name,
      category: toolDef.category || 'general',
      description: toolDef.description || '',
      parameters: toolDef.parameters,
      timeoutMs: toolDef.timeoutMs || null,
      requiresBot: toolDef.requiresBot !== false,
      execute: toolDef.execute,
    });
    this._openAIToolsCache.clear();
  }

  registerMany(toolDefs) {
    for (const def of toolDefs) {
      this.register(def);
    }
  }

  has(name) {
    return this.tools.has(name);
  }

  get(name) {
    return this.tools.get(name) || null;
  }

  list() {
    return Array.from(this.tools.values()).map((t) => ({
      name: t.name,
      category: t.category,
      description: t.description,
      parameters: t.parameters,
    }));
  }

  /**
   * Export tools in OpenAI/OpenRouter chat-completions function calling format.
   */
  toOpenAITools(categories = null) {
    const cacheKey = Array.isArray(categories) && categories.length > 0
      ? [...new Set(categories)].sort().join(',')
      : '__ALL__';
    if (this._openAIToolsCache.has(cacheKey)) {
      return this._openAIToolsCache.get(cacheKey);
    }

    const defs = Array.from(this.tools.values());
    const filtered = Array.isArray(categories) && categories.length > 0
      ? defs.filter((t) => categories.includes(t.category))
      : defs;

    const exported = filtered.map((t) => ({
      type: 'function',
      function: {
        name: t.name,
        description: t.description,
        parameters: t.parameters,
      },
    }));
    this._openAIToolsCache.set(cacheKey, exported);
    return exported;
  }

  /**
   * Validate and execute a single tool call with timeout and structured error handling.
   */
  async executeTool(name, rawArgs, context = {}) {
    if (context.task) {
      context.task.progress ||= {};
      context.task.progress.executionContext ||= liveContext(context.bot, this.config);
    }
    if (!this.brain?.enabled) return this._executeTool(name, rawArgs, context);
    const token = this.brain._safe(() => this.brain.beginAction(name, rawArgs, context));
    let result;
    try {
      result = await this._executeTool(name, rawArgs, { ...context, _experienceParentId: token?.id });
    } catch (err) {
      this.brain._safe(() => this.brain.finishAction(token, { ok: false, errorCode: err.code || 'TOOL_EXCEPTION', error: err.message }, context));
      throw err;
    }
    const learning = this.brain._safe(() => this.brain.finishAction(token, result, context));
    return learning ? { ...result, learning } : result;
  }

  async _executeTool(name, rawArgs, context = {}) {
    if (this.isEmergencyStopped()) {
      return { ok: false, tool: name, errorCode: 'EMERGENCY_STOP', error: 'Emergency stop is active.' };
    }
    if (context.bot && liveContext(context.bot, this.config).scope !== scopeFor(this.config)) {
      return { ok: false, tool: name, errorCode: 'TASK_CONTEXT_CHANGED', error: 'Connection settings changed. Reconnect before executing work on the new server.' };
    }
    try {
      assertTaskContext(context.task, context.bot, this.config);
    } catch (error) {
      return { ok: false, tool: name, errorCode: error.code, error: error.message };
    }
    this.refreshWorld?.();
    const startTime = Date.now();
    const tool = this.tools.get(name);
    if(context.task?.progress?.operatorTerminated||(context.task?.id&&this.memoryManager?.getTask?.(context.task.id)?.progress?.operatorTerminated))return{ok:false,tool:name,errorCode:'CANCELLED',error:'This task was permanently cancelled by the operator.'};
    if(this.memoryManager?.getRuntimeControl?.('builds_terminated')==='1'&&
      (['building','structure'].includes(tool?.category)||['clear_area','clear_build_area','continue_project','undo_build','run_checklist'].includes(name)||require('../utils/build-controls').isBuildTask(context.task)))return{ok:false,tool:name,errorCode:'BUILDS_TERMINATED',error:'Construction is disabled by the operator. Use /builds enable to allow new work; cancelled tasks stay cancelled.'};
    if (!tool) {
      return {
        ok: false,
        tool: name,
        errorCode: 'UNKNOWN_TOOL',
        error: `Tool "${name}" is not registered.`,
        elapsedMs: Date.now() - startTime,
      };
    }

    if (context.abortSignal?.aborted) {
      return {
        ok: false,
        tool: name,
        errorCode: 'CANCELLED',
        error: 'Task was cancelled before tool execution.',
        elapsedMs: Date.now() - startTime,
      };
    }

    if (tool.requiresBot && (!context.bot || !context.bot.entity)) {
      return {
        ok: false,
        tool: name,
        errorCode: 'BOT_NOT_SPAWNED',
        error: 'Bot is not currently spawned in the Minecraft world.',
        elapsedMs: Date.now() - startTime,
      };
    }

    if (
      this.brain?.enabled &&
      !isNonSurvivalMode(context.bot) &&
      (this.brain.dead || context.bot?.health <= (this.config?.safety?.criticalHealthThreshold ?? 5)) &&
      ['mine_block', 'collect_blocks', 'excavate_pattern', 'clear_area', 'place_block', 'edit_structure', 'build_blueprint', 'build_schematic', 'add_upper_floor'].includes(name)
    ) {
      return {
        ok: false,
        tool: name,
        errorCode: 'SURVIVAL_EMERGENCY',
        error: 'Critical health: flee, eat, or defend before resuming resource collection/construction.',
        elapsedMs: Date.now() - startTime,
      };
    }

    const parsed = parseToolArguments(rawArgs);
    if (!parsed.ok) {
      return {
        ok: false,
        tool: name,
        errorCode: 'INVALID_JSON_ARGUMENTS',
        error: parsed.error,
        elapsedMs: Date.now() - startTime,
      };
    }

    const validation = validateWithSchema(tool.parameters, parsed.value);
    if (!validation.valid) {
      const emptyRequired =
        parsed.value &&
        typeof parsed.value === 'object' &&
        Object.keys(parsed.value).length === 0 &&
        Array.isArray(tool.parameters?.required) &&
        tool.parameters.required.length > 0;
      const hint = emptyRequired
        ? (name === 'run_checklist'
            ? 'No arguments were generated for run_checklist. Call a single smaller tool directly (e.g. edit_structure, build_blueprint, or continue_project) instead of an empty checklist.'
            : `No arguments were supplied for "${name}" (required: ${tool.parameters.required.join(', ')}). Reissue with compact valid JSON arguments.`)
        : undefined;
      return {
        ok: false,
        tool: name,
        errorCode: 'INVALID_ARGUMENTS',
        error: emptyRequired ? `${validation.message} (model sent empty "{}")` : validation.message,
        ...(hint ? { hint } : {}),
        validationErrors: validation.errors,
        expectedArguments: tool.parameters,
        elapsedMs: Date.now() - startTime,
      };
    }

    const requestedInstruction = context.task?.progress?.command || context.task?.instruction;
    if (['inspect_schematic', 'find_flat_build_site'].includes(name) && parsed.value.filename) {
      const requestedFarm = schematicFarmMismatch(requestedInstruction, parsed.value.filename);
      if (requestedFarm) return { ok: false, tool: name, errorCode: 'SCHEMATIC_SOURCE_MISMATCH',
        error: `Requested ${requestedFarm} farm, but "${parsed.value.filename}" is a different schematic. Select a filename containing ${requestedFarm}_farm from list_schematics before choosing a site.` };
    }
    if (isSchematicSourceRequest(requestedInstruction) && name === 'find_flat_build_site' && !parsed.value.filename) {
      return { ok: false, tool: name, errorCode: 'SCHEMATIC_FILENAME_REQUIRED',
        error: 'Choose a supported schematic file first, then survey a site sized for that file.' };
    }
    if (isSchematicSourceRequest(requestedInstruction) &&
        ['edit_structure', 'build_blueprint', 'place_block', 'clear_area'].includes(name)) {
      return { ok: false, tool: name, errorCode: 'SCHEMATIC_SOURCE_REQUIRED',
        error: 'This objective requires the named schematic. Inspect and build that exact file; generic edits cannot verify a schematic-based build.' };
    }
    const savedProject = this.projectStore?.get(context.task?.progress?.projectId);
    if (context.task?.progress && pendingComponents(savedProject).some(c => ['blueprint', 'schematic'].includes(c.kind))) {
      context.task.progress.resumeExistingProject = true;
    }
    if (context.task?.progress?.resumeExistingProject) {
      const project = this.projectStore?.get(context.task.progress.projectId);
      if (name === 'find_flat_build_site') {
        return { ok: false, tool: name, errorCode: 'PROJECT_SITE_LOCKED', error: 'This is a resume request. Use the saved project/site and continue_project; do not find a new house site.' };
      }
      if (!project && ['build_blueprint', 'build_schematic', 'inspect_schematic', 'clear_area'].includes(name)) {
        return { ok: false, tool: name, errorCode: 'PROJECT_MEMORY_MISSING', error: 'The original project could not be recovered. Inspect the original structure or obtain its coordinates; do not invent a new build site.' };
      }
      if (project && ['build_blueprint', 'inspect_schematic'].includes(name)) {
        const b = this.projectStore.bounds(project);
        const args = parsed.value;
        if (b && (!Number.isFinite(args.originX) || !Number.isFinite(args.originZ) || args.originX < b.minX || args.originX > b.maxX || args.originZ < b.minZ || args.originZ > b.maxZ)) {
          return { ok: false, tool: name, errorCode: 'PROJECT_SITE_LOCKED', error: 'Use the original project coordinates or continue_project.' };
        }
      }
      if (project && name === 'continue_project' && parsed.value.projectId && parsed.value.projectId !== project.id) {
        return { ok: false, tool: name, errorCode: 'PROJECT_SWITCH_BLOCKED', projectId: project.id,
          error: `Continue the selected project with continue_project({projectId:"${project.id}"}). Do not invent another ID or plan.`,
          nextTool: { name: 'continue_project', arguments: { projectId: project.id } } };
      }
    }

    const timeoutMs =
      tool.timeoutMs ||
      this.config?.safety?.toolExecutionTimeoutMs ||
      45000;

    // Give each tool invocation its own AbortController so timeouts actively
    // cancel long-running loops (e.g. collect_blocks) instead of leaving zombies.
    const toolAbortController = new AbortController();
    const invocationContext = liveContext(context.bot, this.config);
    const onGameChange = () => {
      if (!sameContext(invocationContext, liveContext(context.bot, this.config))) toolAbortController.abort();
    };
    context.bot?.on?.('game', onGameChange);
    const parentSignal = context.abortSignal || null;
    const onParentAbort = () => toolAbortController.abort();
    if (parentSignal) {
      if (parentSignal.aborted) toolAbortController.abort();
      else parentSignal.addEventListener('abort', onParentAbort, { once: true });
    }
    const toolContext = {
      ...context,
      abortSignal: toolAbortController.signal,
    };
    if (toolAbortController.signal.aborted) {
      if (parentSignal) parentSignal.removeEventListener('abort', onParentAbort);
      return { ok: false, tool: name, errorCode: 'CANCELLED', error: 'Task was cancelled before tool execution.', elapsedMs: Date.now() - startTime };
    }

    const stopActiveControls = () => {
      if (!context.bot) return;
      stopPathfinder(context.bot);
      context.bot.pvp?.forceStop?.();
      context.bot.stopDigging?.();
    };
    let onAbort;
    let timedOut = false;
    const cancelled = new Promise((_, reject) => {
      onAbort = () => {
        if (timedOut) return;
        try { stopActiveControls(); } catch (_err) { /* Best effort cleanup */ }
        const err = new Error(`Tool "${name}" cancelled.`);
        err.code = 'CANCELLED';
        reject(err);
      };
      toolAbortController.signal.addEventListener('abort', onAbort, { once: true });
      if (toolAbortController.signal.aborted) onAbort();
    });

    let timer = null;
    try {
      const result = await Promise.race([
        Promise.resolve(tool.execute(validation.value, toolContext)),
        cancelled,
        new Promise((_, reject) => {
          timer = setTimeout(() => {
            timedOut = true;
            const err = new Error(`Tool "${name}" timed out after ${timeoutMs}ms.`);
            err.code = 'TOOL_TIMEOUT';
            reject(err);
            toolAbortController.abort();
            try {
              if (context.bot) {
                stopPathfinder(context.bot);
                if (typeof context.bot.stopDigging === 'function') {
                  context.bot.stopDigging();
                }
              }
            } catch (_err) {
              // Ignore cleanup failures during timeout
            }
          }, timeoutMs);
        }),
      ]);

      clearTimeout(timer);
      // Release only the builder-owned temporary stack once this operation has
      // finished. Deleting a creative slot creates no dropped item entities.
      if (!toolAbortController.signal.aborted && [
        'build_schematic', 'build_blueprint', 'continue_project', 'place_block',
        'edit_structure', 'prepare_creative_build_site', 'setup_schematic',
      ].includes(name)) {
        try { await require('../bot/creative').discardBuildItem(context.bot); }
        catch (err) { this.logger?.warn(`Creative material cleanup: ${err.message}`); }
      }
      const elapsedMs = Date.now() - startTime;

      if (result && typeof result === 'object') {
        return {
          ok: result.ok !== false,
          tool: name,
          ...result,
          elapsedMs,
        };
      }

      return {
        ok: true,
        tool: name,
        result,
        elapsedMs,
      };
    } catch (err) {
      if (timer) clearTimeout(timer);
      toolAbortController.abort();
      const elapsedMs = Date.now() - startTime;
      const errorCode = err?.code || 'TOOL_EXECUTION_ERROR';

      if (this.logger) {
        this.logger.warn(`Tool "${name}" failed (${errorCode}): ${err?.message || err}`);
      }

      return {
        ok: false,
        tool: name,
        errorCode,
        error: err?.message || String(err),
        elapsedMs,
      };
    } finally {
      context.bot?.removeListener?.('game', onGameChange);
      if (parentSignal) {
        parentSignal.removeEventListener('abort', onParentAbort);
      }
      toolAbortController.signal.removeEventListener('abort', onAbort);
    }
  }
}

module.exports = {
  ToolRegistry,
};
