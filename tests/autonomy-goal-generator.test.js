'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const EventEmitter = require('events');
const { Vec3 } = require('vec3');
const { buildConfig } = require('../src/utils/config');
const { MemoryManager } = require('../src/memory/memory-manager');
const { AutonomyGoalGenerator, localGoal, validGoal } = require('../src/autonomy/goal-generator');
const { AutonomyDirector } = require('../src/autonomy/director');

function visibleBot() {
  const pos = new Vec3(0, 64, 0);
  return {
    entity: { position: pos },
    game: { gameMode: 'survival', dimension: 'overworld' },
    health: 20, food: 20,
    inventory: { slots: Array(46).fill(null), items: () => [{ name: 'wooden_pickaxe', count: 1 }] },
    registry: { blocksByName: { oak_log: { id: 10 }, stone: { id: 1 } } },
    findBlocks: ({ matching }) => matching === 1 ? [new Vec3(1, 63, 0)] : [new Vec3(2, 64, 0)],
    blockAt: (p) => p.y === 63 ? ({ name: 'stone', type: 1 }) : ({ name: 'oak_log', type: 10 }),
    players: {}, entities: {},
  };
}

test('autonomous goal reasoning sees live blocks, history, and may override the curriculum', async () => {
  const config = buildConfig();
  let prompt;
  const apiClient = {
    chatCompletion: async ({ messages }) => {
      prompt = JSON.parse(messages[1].content);
      return { toolCalls: [{ name: 'choose_autonomous_goal', arguments: {
        goal: 'Collect nearby oak logs for future crafting',
        reason: 'Oak logs are visible two blocks away.',
      } }] };
    },
  };
  const generator = new AutonomyGoalGenerator({ config, apiClient });
  const observation = generator.observe(visibleBot());
  assert.equal(observation.nearbyBlocks.oak_log, 1);
  assert.equal(observation.nearbyBlocks.stone, 1);
  const choice = await generator.choose({
    observation,
    curriculum: { task: 'Mine 16 cobblestone and craft stone tools', context: 'Stone age milestone' },
    recentOutcomes: [{ task: 'Explore west', status: 'failed', errorCode: 'NO_PATH' }],
  });
  assert.equal(choice.source, 'model');
  assert.match(choice.task, /oak logs/);
  assert.equal(prompt.observation.nearbyBlocks.oak_log, 1);
  assert.equal(prompt.recentOutcomes[0].errorCode, 'NO_PATH');
});

test('a repeated failed milestone is rejected and local reasoning chooses a different action', async () => {
  const failed = 'Mine 16 cobblestone and craft stone pickaxe, stone axe, stone sword, and furnace';
  const generator = new AutonomyGoalGenerator({
    config: buildConfig(),
    apiClient: { chatCompletion: async () => ({ content: JSON.stringify({ goal: failed, reason: 'Do the curriculum again.' }) }) },
  });
  const choice = await generator.choose({
    observation: generator.observe(visibleBot()),
    curriculum: { task: failed },
    lastFailedTask: failed,
  });
  assert.equal(choice.source, 'local');
  assert.match(choice.task, /Explore a fresh nearby route/);
  assert.notEqual(choice.task, failed);
  assert.equal(validGoal('Mine 8 cobblestone and craft a stone pickaxe', { lastFailedTask: failed }), null);
  assert.equal(validGoal('Mine nearby natural stone to collect cobblestone', { lastFailedTask: failed }), 'Mine nearby natural stone to collect cobblestone');
});

test('low health or hunger selects survival recovery without asking the model', async () => {
  let calls = 0;
  const generator = new AutonomyGoalGenerator({
    config: buildConfig(),
    apiClient: { chatCompletion: async () => { calls++; return { content: '{}' }; } },
  });
  const choice = await generator.choose({
    observation: { health: 6, food: 9, inventoryCounts: {}, nearbyBlocks: {} },
  });
  assert.match(choice.task, /Eat available food/);
  assert.equal(calls, 0);
});

test('local recovery uses partial materials and the failure type instead of always exploring', () => {
  const base = { health: 20, food: 20, inventoryCounts: { wooden_pickaxe: 1, cobblestone: 4 }, nearbyBlocks: { stone: 8 } };
  const failedTask = 'Mine 16 cobblestone and craft stone tools';
  const missing = localGoal(base, {
    lastFailedTask: failedTask,
    recentOutcomes: [{ task: failedTask, status: 'failed', failureCode: 'MISSING_INGREDIENTS' }],
  });
  assert.equal(missing.ruleId, 'recover_stone_tool');
  assert.match(missing.task, /Craft a stone pickaxe/);

  const route = localGoal(base, {
    lastFailedTask: failedTask,
    recentOutcomes: [{ task: failedTask, status: 'failed', failureCode: 'NO_REACHABLE_BLOCKS' }],
  });
  assert.equal(route.ruleId, 'recover_route');
  assert.match(route.task, /Explore a fresh nearby route/);

  const tier = localGoal({ ...base, inventoryCounts: { oak_log: 4 } }, {
    lastFailedTask: failedTask,
    recentOutcomes: [{ task: failedTask, status: 'failed', failureCode: 'INSUFFICIENT_TOOL_TIER' }],
  });
  assert.equal(tier.ruleId, 'recover_wooden_tool');
});

test('free roam uses held cobblestone and rejects a stocked repeat milestone', async () => {
  const observation = {
    health: 20, food: 20,
    inventoryCounts: { cobblestone: 17, stone_pickaxe: 2, stone_axe: 1, stone_sword: 1, furnace: 1 },
    nearbyBlocks: {},
  };
  const generator = new AutonomyGoalGenerator({
    config: buildConfig(),
    apiClient: { chatCompletion: async () => ({ content: JSON.stringify({
      goal: 'Mine 16 cobblestone and craft stone pickaxe, stone axe, stone sword, and furnace',
      reason: 'Repeat stone progression',
    }) }) },
  });
  const choice = await generator.choose({ observation, curriculum: { task: 'Collect 8 coal for fuel and torches' } });
  assert.equal(choice.ruleId, 'curriculum_gap');
  assert.match(choice.task, /coal/);
  const afterFailedMilestone = await generator.choose({
    observation,
    curriculum: { task: 'Collect 8 coal for fuel and torches' },
    lastFailedTask: 'Mine 16 cobblestone and craft stone pickaxe, stone axe, stone sword, and furnace',
    recentOutcomes: [{ task: 'Mine 16 cobblestone and craft stone pickaxe, stone axe, stone sword, and furnace',
      status: 'failed', failureCode: 'MISSING_INGREDIENTS' }],
  });
  assert.equal(afterFailedMilestone.ruleId, 'curriculum_gap');
  assert.match(afterFailedMilestone.task, /coal/);

  const withOnlyWoodenTool = localGoal({ ...observation,
    inventoryCounts: { wooden_pickaxe: 1, cobblestone: 4 },
  });
  assert.equal(withOnlyWoodenTool.ruleId, 'craft_stone_tool');
});

test('provider and unknown failures do not produce speculative local gameplay', async () => {
  const observation = { health: 20, food: 20, inventoryCounts: {}, nearbyBlocks: {} };
  const failedTask = 'Craft a furnace';
  assert.equal(localGoal(observation, {
    lastFailedTask: failedTask,
    recentOutcomes: [{ task: failedTask, status: 'failed', failureCode: 'RATE_LIMITED' }],
  }), null);
  assert.equal(localGoal(observation, {
    lastFailedTask: failedTask,
    recentOutcomes: [{ task: failedTask, status: 'failed', failureCode: 'CRAFT_SYNC_TIMEOUT' }],
  }), null);
  assert.equal(localGoal(observation, {
    lastFailedTask: failedTask,
    recentOutcomes: [{ task: failedTask, status: 'failed', failureCode: 'MYSTERY_ERROR' }],
  }), null);
  const generator = new AutonomyGoalGenerator({
    config: buildConfig(),
    apiClient: { chatCompletion: async () => ({ content: 'invalid response' }) },
  });
  const choice = await generator.choose({
    observation, lastFailedTask: failedTask,
    recentOutcomes: [{ task: failedTask, status: 'failed', failureCode: 'MYSTERY_ERROR' }],
  });
  assert.equal(choice, null);
});

test('pausing free roam cancels pending goal reasoning before it can queue work', async () => {
  const config = buildConfig();
  const memoryManager = new MemoryManager(':memory:');
  const taskManager = new EventEmitter();
  taskManager.queue = [];
  const queued = [];
  taskManager.enqueueTask = args => { queued.push(args); return { id: 'auto', ...args }; };
  const connectionManager = new EventEmitter();
  const bot = visibleBot();
  connectionManager.getBot = () => bot;
  let release;
  let requestStarted;
  const started = new Promise(resolve => { requestStarted = resolve; });
  const apiClient = {
    getUsageStats: () => ({ session: { requests: 0 } }),
    chatCompletion: async () => {
      requestStarted();
      return new Promise(resolve => { release = resolve; });
    },
  };
  const director = new AutonomyDirector({ config, memoryManager, taskManager, connectionManager, apiClient });
  try {
    director.start();
    const pending = director.tick();
    await started;
    director.pause();
    release({ content: JSON.stringify({ goal: 'Collect nearby oak logs', reason: 'Visible wood.' }) });
    await pending;
    assert.equal(queued.length, 0);
    assert.equal(director.getStatus().mode, 'paused');
  } finally {
    director.close();
    memoryManager.close();
  }
});

test('free roam feeds a failed objective into the next decision and chooses a new goal', async () => {
  const config = buildConfig();
  const memoryManager = new MemoryManager(':memory:');
  const taskManager = new EventEmitter();
  taskManager.queue = [];
  const queued = [];
  taskManager.enqueueTask = args => {
    const task = { id: `auto_${queued.length}`, status: 'running', ...args };
    queued.push(task);
    taskManager.activeTask = task;
    taskManager.emit('task_started', task);
    return task;
  };
  const connectionManager = new EventEmitter();
  const bot = visibleBot();
  connectionManager.getBot = () => bot;
  const seenFailures = [];
  const goalGenerator = {
    observe: () => ({ health: 20, food: 20, inventoryCounts: {}, nearbyBlocks: {} }),
    choose: async ({ lastFailedTask }) => {
      seenFailures.push(lastFailedTask);
      return lastFailedTask
        ? { key: 'explore', task: 'Explore a fresh nearby route to find reachable stone', reason: 'Previous mining route failed.', source: 'local' }
        : { key: 'stone', task: 'Mine 16 cobblestone and craft stone tools', reason: 'Progression needs stone.', source: 'model' };
    },
  };
  const director = new AutonomyDirector({
    config, memoryManager, taskManager, connectionManager, goalGenerator,
    apiClient: { getUsageStats: () => ({ session: { requests: 0 } }) },
  });
  try {
    director.start();
    await director.tick();
    assert.equal(queued[0].instruction, 'Mine 16 cobblestone and craft stone tools');
    taskManager.activeTask = null;
    taskManager.emit('task_failed', { ...queued[0], status: 'failed', errorCode: 'TASK_ERROR',
      _toolHistory: [{ name: 'collect_blocks', ok: false, errorCode: 'NO_REACHABLE_BLOCKS' }] });
    await director.tick();
    assert.equal(seenFailures[1], queued[0].instruction);
    assert.equal(director.getStatus().recentOutcomes.at(-1).failureCode, 'NO_REACHABLE_BLOCKS');
    assert.match(queued[1].instruction, /Explore a fresh nearby route/);
    assert.match(director.getStatus().decisionReason, /Previous mining route failed/);
  } finally {
    director.close();
    memoryManager.close();
  }
});

test('saved curriculum failures from older runs are used to avoid repeating the stone goal', async () => {
  const config = buildConfig();
  const memoryManager = new MemoryManager(':memory:');
  memoryManager.setRuntimeControl('autonomy_free_roam', JSON.stringify({
    mode: 'paused', goalsAttempted: 3, goalsCompleted: 0, requestsUsed: 53,
    lastFailedGoal: 'stone_tools_furnace', consecutiveFailures: 3,
  }));
  const taskManager = new EventEmitter();
  taskManager.queue = [];
  const queued = [];
  taskManager.enqueueTask = args => { queued.push(args); taskManager.activeTask = args; return { id: 'auto', ...args }; };
  const connectionManager = new EventEmitter();
  const bot = visibleBot();
  connectionManager.getBot = () => bot;
  const director = new AutonomyDirector({
    config, memoryManager, taskManager, connectionManager,
    experienceBrain: { voyager: { proposeNextTask: () => ({
      key: 'stone_tools_furnace',
      task: 'Mine 16 cobblestone and craft stone pickaxe, stone axe, stone sword, and furnace',
    }) } },
    apiClient: { getUsageStats: () => ({ session: { requests: 0 } }) },
  });
  try {
    director.start();
    await director.tick();
    assert.equal(queued.length, 1);
    assert.match(queued[0].instruction, /Explore a fresh nearby route/);
  } finally {
    director.close();
    memoryManager.close();
  }
});
