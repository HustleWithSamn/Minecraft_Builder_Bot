'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { PassThrough } = require('stream');
const { Vec3 } = require('vec3');

const { buildConfig } = require('../src/utils/config');
const { MemoryManager } = require('../src/memory/memory-manager');
const { ExperienceBrain } = require('../src/memory/experience-brain');
const { parseThoughtIntent } = require('../src/brain/local-thought-cache');
const { ToolRegistry } = require('../src/tools/registry');
const { ToolCaller } = require('../src/ai/tool-caller');
const { Planner } = require('../src/ai/planner');
const { RecoveryEngine } = require('../src/planning/recovery');
const { TaskExecutor } = require('../src/planning/executor');
const { TerminalPrompt } = require('../src/cli/terminal-prompt');

function makeRuntime({ dbPath = ':memory:', env = {} } = {}) {
  const cfg = buildConfig({
    OPENROUTER_API_KEY: 'test-key',
    AI_DECISION_INTERVAL_MS: '0',
    AI_LOCAL_THOUGHT_CACHE: 'true',
    AI_LOCAL_FAST_THOUGHTS: 'true',
    ...env,
  });
  const mem = new MemoryManager(dbPath);
  const brain = new ExperienceBrain({ memoryManager: mem, config: cfg });
  mem.experienceBrain = brain;
  const registry = new ToolRegistry({ config: cfg });
  registry.brain = brain;
  return { cfg, mem, brain, registry };
}

test('LocalThoughtCache stores verified thought process and replays repeat/scaled commands with 0 LLM requests', async () => {
  const { cfg, mem, brain, registry } = makeRuntime();
  try {
    let logs = 0;
    let llmCalls = 0;
    let toolExecs = 0;

    const bot = {
      username: 'DimpyBot',
      health: 20,
      food: 20,
      game: { dimension: 'overworld', gameMode: 'survival' },
      entity: { position: new Vec3(0, 64, 0) },
      entities: {},
      inventory: {
        slots: [],
        items: () => (logs > 0 ? [{ name: 'oak_log', count: logs }] : []),
      },
    };

    registry.register({
      name: 'collect_blocks',
      category: 'mining',
      parameters: {
        type: 'object',
        properties: { blockType: { type: 'string' }, count: { type: 'number' } },
      },
      execute: async ({ count = 1 }) => {
        toolExecs += 1;
        logs += Number(count) || 1;
        return { ok: true, blockType: 'oak_log', collected: Number(count) || 1, minedCount: Number(count) || 1 };
      },
    });

    const fakeOpenRouter = {
      getProviderConfig: () => ({ maxTokens: 800 }),
      chatCompletion: async ({ messages }) => {
        llmCalls += 1;
        const hasToolMsg = messages.some((m) => m.role === 'tool');
        if (!hasToolMsg) {
          return {
            content: '',
            reasoning: 'Nearest oak trees are right outside; collect 16 oak_log directly.',
            toolCalls: [{ id: 'tc1', name: 'collect_blocks', arguments: { blockType: 'oak_log', count: 16 } }],
            rawAssistantMessage: {
              role: 'assistant',
              content: '',
              tool_calls: [{ id: 'tc1', type: 'function', function: { name: 'collect_blocks', arguments: '{"blockType":"oak_log","count":16}' } }],
            },
          };
        }
        return {
          content: 'Collected 16 oak logs.',
          toolCalls: [],
          rawAssistantMessage: { role: 'assistant', content: 'Collected 16 oak logs.' },
        };
      },
    };

    const toolCaller = new ToolCaller({ openrouter: fakeOpenRouter, registry, config: cfg });
    const planner = new Planner({ openrouter: fakeOpenRouter, toolCaller, memoryManager: mem, config: cfg });
    const executor = new TaskExecutor({
      planner,
      recovery: new RecoveryEngine({ config: cfg, registry }),
      memoryManager: mem,
      config: cfg,
    });

    // 1. First execution goes through LLM and learns verified thought process locally
    const task1 = { id: 't1', instruction: 'mine 16 oak logs', status: 'pending', plan: [], progress: {} };
    const res1 = await executor.executeTask(task1, {
      getBot: () => bot,
      abortController: new AbortController(),
    });
    assert.equal(res1.status, 'completed');
    assert.equal(logs, 16);
    assert.equal(llmCalls, 2);

    const typedSnap = mem.getTypedMemorySnapshot('overworld');
    assert.equal(typedSnap.thoughtProcesses.length, 1);
    assert.equal(typedSnap.thoughtProcesses[0].thoughtKey, 'gather:oak_log');

    // 2. Second command (scaled from 16 -> 32) executes locally with ZERO LLM API calls
    const llmCallsBefore = llmCalls;
    const task2 = { id: 't2', instruction: 'chop 32 oak logs', status: 'pending', plan: [], progress: {} };
    const thoughtsSeen = [];
    const res2 = await executor.executeTask(task2, {
      getBot: () => bot,
      abortController: new AbortController(),
      onThought: async (info) => thoughtsSeen.push(info),
    });

    assert.equal(res2.status, 'completed');
    assert.equal(llmCalls, llmCallsBefore, 'repeat scaled command must not hit remote LLM');
    assert.equal(logs, 48);
    assert.equal(toolExecs, 2);
    assert.equal(res2.progress?.localBrainUsed, true);
    assert.ok(thoughtsSeen.some((t) => t.kind === 'local-brain'));
  } finally {
    brain.close();
    mem.close();
  }
});

test('verified patterns are compared, versioned, and rolled back after repeated replay failures', async () => {
  const { brain, mem, cfg } = makeRuntime();
  const cache = brain.localThoughts;
  const makeTask = (id, steps, progress = {}) => ({
    id, instruction: 'mine 8 coal', status: 'completed', progress,
    _startSnapshot: { health: 20, dimension: 'overworld', gameMode: 'survival', inventoryCounts: {} },
    _endSnapshot: { health: 20, dimension: 'overworld', gameMode: 'survival', inventoryCounts: { coal: 8 } },
    _toolHistory: steps.map(([name, args]) => ({ name, args, ok: true, summary: name === 'collect_blocks' ? { minedCount: 8 } : {} })),
  });
  const collect = ['collect_blocks', { blockType: 'coal_ore', count: 8 }];
  try {
    const first = cache.saveFromTask(makeTask('v1', [['equip_item', { itemName: 'stone_pickaxe' }], collect]), { durationMs: 12000 });
    assert.equal(first.version, 1);
    const candidate = cache.saveFromTask(makeTask('v2', [collect]), { durationMs: 6000 });
    assert.equal(candidate.promoted, false);
    assert.equal(candidate.candidate.trials, 1);
    assert.equal(cache.saveFromTask(makeTask('v2', [collect]), { durationMs: 6000 }).candidate.trials, 1,
      'duplicate task completion is not another experiment');
    const improved = cache.saveFromTask(makeTask('v2-repeat', [collect]), { durationMs: 6500 });
    assert.equal(improved.version, 2);
    assert.equal(improved.promoted, true);
    assert.deepEqual(cache.findMatch('chop 16 coal', { stateSnapshot: { dimension: 'overworld', gameMode: 'survival', inventoryCounts: {} } }).steps[0].args.count, 16);

    const slower = cache.saveFromTask(makeTask('slower', [['eat_food', {}], collect]), { durationMs: 15000 });
    assert.equal(slower.promoted, false);
    assert.equal(cache.findMatch('mine 8 coal', { stateSnapshot: { dimension: 'overworld', gameMode: 'survival', inventoryCounts: {} } }).version, 2);
    const versions = cache.listVersions('gather:coal');
    assert.deepEqual(versions.map((v) => v.status), ['rejected', 'active', 'superseded']);

    const mixedRecovery = cache.saveFromTask(makeTask('recovered', [collect], { localReplayFailed: true }), { durationMs: 2000 });
    assert.equal(mixedRecovery.skipped, 'recovered_after_failed_replay');
    assert.equal(cache.listVersions('gather:coal').length, 3);

    cache.recordOutcome('gather:coal', { ok: false });
    cache.recordOutcome('gather:coal', { ok: false });
    const rolledBack = cache.findMatch('mine 8 coal', { stateSnapshot: { dimension: 'overworld', gameMode: 'survival', inventoryCounts: {} } });
    assert.equal(rolledBack.version, 1);
    assert.equal(rolledBack.steps.length, 2);
    assert.equal(cache.listVersions('gather:coal').find((v) => v.version === 2).status, 'rolled_back');
    assert.equal(cache.saveFromTask(makeTask('v2-again', [collect]), { durationMs: 6000 }).skipped, 'rolled_back_candidate');

    const output = new PassThrough();
    let shown = '';
    output.on('data', (chunk) => { shown += chunk.toString(); });
    const cli = new TerminalPrompt({ config: cfg, experienceBrain: brain, input: new PassThrough(), output });
    await cli.handleLine('/patterns gather:coal');
    assert.match(shown, /v2 rolled_back/);
    assert.match(shown, /v1 active/);
  } finally {
    brain.close();
    mem.close();
  }
});

test('LocalThoughtCache checks pickaxe preconditions and never caches P0 structure tasks', async () => {
  const { cfg, mem, brain, registry } = makeRuntime();
  try {
    assert.equal(parseThoughtIntent('fix this house').cacheable, false);
    assert.equal(parseThoughtIntent('build a cozy cottage').cacheable, false);

    let hasIronPickaxe = true;
    let diamonds = 0;
    let llmCalls = 0;

    const bot = {
      username: 'DimpyBot',
      health: 20,
      food: 20,
      game: { dimension: 'overworld', gameMode: 'survival' },
      entity: { position: new Vec3(0, -58, 0) },
      entities: {},
      inventory: {
        slots: [],
        items: () => {
          const out = [hasIronPickaxe ? { name: 'iron_pickaxe', count: 1 } : { name: 'wooden_pickaxe', count: 1 }];
          if (diamonds > 0) out.push({ name: 'diamond', count: diamonds });
          return out;
        },
      },
    };

    registry.register({
      name: 'collect_blocks',
      category: 'mining',
      parameters: { type: 'object', properties: { blockType: { type: 'string' }, count: { type: 'number' } } },
      execute: async () => {
        diamonds += 5;
        return { ok: true, blockType: 'diamond_ore', collected: 5, minedCount: 5 };
      },
    });

    const sharedOpenRouter = {
      getProviderConfig: () => ({ maxTokens: 600 }),
      chatCompletion: async ({ messages }) => {
        llmCalls += 1;
        if (!messages.some((m) => m.role === 'tool')) {
          return {
            content: '',
            toolCalls: [{ id: 'tc_d1', name: 'collect_blocks', arguments: { blockType: 'diamond_ore', count: 5 } }],
            rawAssistantMessage: {
              role: 'assistant',
              content: '',
              tool_calls: [{ id: 'tc_d1', type: 'function', function: { name: 'collect_blocks', arguments: '{"blockType":"diamond_ore","count":5}' } }],
            },
          };
        }
        return { content: 'Crafted iron pickaxe and mined diamonds.', toolCalls: [], rawAssistantMessage: { role: 'assistant', content: 'Done.' } };
      },
    };
    const executor = new TaskExecutor({
      planner: new Planner({
        openrouter: sharedOpenRouter,
        toolCaller: new ToolCaller({
          openrouter: sharedOpenRouter,
          registry,
          config: cfg,
        }),
        memoryManager: mem,
        config: cfg,
      }),
      recovery: new RecoveryEngine({ config: cfg, registry }),
      memoryManager: mem,
      config: cfg,
    });

    // Save verified diamond thought process learned while holding iron_pickaxe
    brain.localThoughts.saveFromTask({
      id: 'seed_d',
      instruction: 'mine 5 diamonds',
      status: 'completed',
      _startSnapshot: { dimension: 'overworld', inventoryCounts: { iron_pickaxe: 1 } },
      _endSnapshot: { dimension: 'overworld', inventoryCounts: { iron_pickaxe: 1, diamond: 5 } },
      _toolHistory: [{ name: 'collect_blocks', args: { blockType: 'diamond_ore', count: 5 }, ok: true }],
    });

    // Bot currently only has wooden_pickaxe -> must bypass local replay and invoke LLM
    hasIronPickaxe = false;
    const out = await executor.executeTask(
      { id: 't_precond', instruction: 'mine 5 diamonds', status: 'pending', plan: [], progress: {} },
      { getBot: () => bot, abortController: new AbortController() }
    );
    assert.equal(out.status, 'completed');
    assert.ok(llmCalls >= 1, 'precondition mismatch must fall back to LLM');
  } finally {
    brain.close();
    mem.close();
  }
});

test('LocalThoughtCache falls back smoothly to LLM when local replay fails or comes up short', async () => {
  const { cfg, mem, brain, registry } = makeRuntime();
  try {
    let coal = 0;
    let llmCalls = 0;
    let firstAttempt = true;

    const bot = {
      username: 'DimpyBot',
      health: 20,
      food: 20,
      game: { dimension: 'overworld', gameMode: 'survival' },
      entity: { position: new Vec3(0, 64, 0) },
      entities: {},
      inventory: {
        slots: [],
        items: () => (coal > 0 ? [{ name: 'coal', count: coal }] : []),
      },
    };

    registry.register({
      name: 'collect_blocks',
      category: 'mining',
      parameters: { type: 'object', properties: { blockType: { type: 'string' }, count: { type: 'number' } } },
      execute: async ({ count }) => {
        if (firstAttempt) {
          firstAttempt = false;
          coal += 2; // short of target 8!
          return { ok: true, blockType: 'coal_ore', collected: 2, minedCount: 2 };
        }
        coal += Number(count) || 6;
        return { ok: true, blockType: 'coal_ore', collected: Number(count) || 6, minedCount: Number(count) || 6 };
      },
    });

    brain.localThoughts.saveFromTask({
      id: 'seed_coal',
      instruction: 'mine 8 coal',
      status: 'completed',
      _startSnapshot: { dimension: 'overworld', inventoryCounts: {} },
      _endSnapshot: { dimension: 'overworld', inventoryCounts: { coal: 8 } },
      _toolHistory: [{ name: 'collect_blocks', args: { blockType: 'coal_ore', count: 8 }, ok: true }],
    });

    const fakeOpenRouter = {
      getProviderConfig: () => ({ maxTokens: 600 }),
      chatCompletion: async () => {
        llmCalls += 1;
        if (coal < 8) {
          return {
            content: '',
            toolCalls: [{ id: 'tc_fix', name: 'collect_blocks', arguments: { blockType: 'coal_ore', count: 6 } }],
            rawAssistantMessage: {
              role: 'assistant',
              content: '',
              tool_calls: [{ id: 'tc_fix', type: 'function', function: { name: 'collect_blocks', arguments: '{"blockType":"coal_ore","count":6}' } }],
            },
          };
        }
        return { content: 'Finished mining 8 coal.', toolCalls: [], rawAssistantMessage: { role: 'assistant', content: 'Done.' } };
      },
    };

    const toolCaller = new ToolCaller({ openrouter: fakeOpenRouter, registry, config: cfg });
    const planner = new Planner({ openrouter: fakeOpenRouter, toolCaller, memoryManager: mem, config: cfg });
    const executor = new TaskExecutor({
      planner,
      recovery: new RecoveryEngine({ config: cfg, registry }),
      memoryManager: mem,
      config: cfg,
    });

    const res = await executor.executeTask(
      { id: 't_fallback', instruction: 'mine 8 coal', status: 'pending', plan: [], progress: {} },
      { getBot: () => bot, abortController: new AbortController() }
    );

    assert.equal(res.status, 'completed');
    assert.equal(coal, 8);
    assert.ok(llmCalls >= 1, 'short local replay must seamlessly fall back to LLM');
  } finally {
    brain.close();
    mem.close();
  }
});

test('Deterministic fast thoughts execute survival, follow, and free-roam exploration without LLM calls', async () => {
  const { cfg, mem, brain, registry } = makeRuntime();
  try {
    let llmCalls = 0;
    const ran = [];

    for (const toolName of ['eat_food', 'sleep_in_bed', 'return_to_base', 'follow_player']) {
      registry.register({
        name: toolName,
        category: 'interaction',
        parameters: { type: 'object', properties: { playerName: { type: 'string' } } },
        execute: async (args) => {
          ran.push({ toolName, args });
          return { ok: true };
        },
      });
    }

    const bot = {
      username: 'DimpyBot',
      health: 18,
      food: 19,
      game: { dimension: 'overworld', gameMode: 'survival' },
      entity: { position: new Vec3(10, 64, 10) },
      entities: {},
      inventory: { slots: [], items: () => [] },
    };

    const fakeOpenRouter = {
      getProviderConfig: () => ({ maxTokens: 500 }),
      chatCompletion: async () => {
        llmCalls += 1;
        return { content: 'Should not be called', toolCalls: [], rawAssistantMessage: { role: 'assistant', content: '' } };
      },
    };

    const toolCaller = new ToolCaller({ openrouter: fakeOpenRouter, registry, config: cfg });
    const planner = new Planner({ openrouter: fakeOpenRouter, toolCaller, memoryManager: mem, config: cfg });
    const executor = new TaskExecutor({
      planner,
      recovery: new RecoveryEngine({ config: cfg, registry }),
      memoryManager: mem,
      config: cfg,
    });

    for (const instruction of ['eat food', 'sleep in bed', 'return to base', 'follow Steve']) {
      const res = await executor.executeTask(
        { id: `fast_${instruction}`, instruction, requestedBy: 'Steve', status: 'pending', plan: [], progress: {} },
        { getBot: () => bot, abortController: new AbortController() }
      );
      assert.equal(res.status, 'completed');
    }

    assert.equal(llmCalls, 0);
    assert.deepEqual(
      ran.map((r) => r.toolName),
      ['eat_food', 'sleep_in_bed', 'return_to_base', 'follow_player']
    );
    assert.equal(ran[3].args.playerName, 'Steve');

    registry.register({
      name: 'explore_area',
      category: 'movement',
      parameters: { type: 'object', properties: { distance: { type: 'integer' }, direction: { type: 'string' }, avoidBacktrack: { type: 'boolean' } } },
      execute: async (args) => {
        ran.push({ toolName: 'explore_area', args });
        bot.entity.position = new Vec3(74, 64, 10);
        return { ok: true, distanceTraveled: 64 };
      },
    });
    const explore = await executor.executeTask(
      { id: 'fast_autonomy_explore', instruction: 'Explore a fresh nearby route to scout new terrain', requestedBy: 'autonomy', status: 'pending', plan: [], progress: {} },
      { getBot: () => bot, abortController: new AbortController() }
    );
    assert.equal(explore.status, 'completed');
    assert.equal(ran[4].toolName, 'explore_area');
    assert.equal(llmCalls, 0);
  } finally {
    brain.close();
    mem.close();
  }
});
