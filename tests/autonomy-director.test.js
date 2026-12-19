'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const EventEmitter = require('events');
const { MemoryManager } = require('../src/memory/memory-manager');
const { AutonomyDirector } = require('../src/autonomy/director');
const { buildConfig } = require('../src/utils/config');

test('saved free roam progress opens paused in a new process', () => {
  let persisted;
  const memoryManager = {
    getRuntimeControl: () => JSON.stringify({ mode: 'running', scope: null, goalsAttempted: 4,
      goalsCompleted: 2, requestsUsed: 19, currentTaskId: 'old-task', currentGoal: { task: 'old goal' } }),
    setRuntimeControl: (_key, value) => { persisted = JSON.parse(value); },
  };
  const director = new AutonomyDirector({ config: buildConfig(), memoryManager,
    taskManager: new EventEmitter(), connectionManager: new EventEmitter() });
  assert.equal(director.getStatus().mode, 'paused');
  assert.equal(director.getStatus().goalsCompleted, 2);
  assert.equal(director.getStatus().currentTaskId, null);
  assert.equal(persisted.mode, 'paused');
  director.close();
});

test('stopping free roam also cancels a separate active terminal task', () => {
  const taskManager = Object.assign(new EventEmitter(), {
    queue: [], activeTask: { id: 'manual', requestedBy: 'terminal' },
    cancelAllTasks() { this.activeTask = null; this.cancelled = true; },
  });
  const director = new AutonomyDirector({ config: buildConfig(), taskManager });
  director.stop();
  assert.equal(taskManager.cancelled, true);
  assert.equal(taskManager.activeTask, null);
  director.close();
});

test('free roam pauses in unsupported game modes', async () => {
  for (const gameMode of ['creative', 'adventure', 'spectator', 1, 2, 3]) {
    const director = new AutonomyDirector({
      config: buildConfig(),
      taskManager: new EventEmitter(),
      connectionManager: Object.assign(new EventEmitter(), {
        getBot: () => ({ entity: {}, game: { gameMode }, health: 20 }),
      }),
    });
    try {
      director.start();
      await director.tick();
      assert.equal(director.getStatus().mode, 'paused', `mode ${gameMode} should pause`);
      assert.match(director.getStatus().reason, /requires Survival/);
    } finally {
      director.close();
    }
  }
});

test('free roam starts explicitly, defers to human tasks, persists state, and pauses at request budget', async () => {
  const config = buildConfig({ AUTONOMY_MAX_REQUESTS: '2', AUTONOMY_MAX_GOALS: '4' });
  const memoryManager = new MemoryManager(':memory:');
  const taskManager = new EventEmitter();
  const connectionManager = new EventEmitter();
  const queued = [];
  let requests = 0;
  const bot = {
    entity: { position: { x: 0, y: 64, z: 0 } },
    game: { gameMode: 'survival' }, health: 20, food: 20,
    inventory: { slots: new Array(46).fill(null), items: () => [] },
  };
  connectionManager.getBot = () => bot;
  taskManager.queue = [];
  taskManager.activeTask = { id: 'human', requestedBy: 'Samn_7' };
  taskManager.enqueueTask = (args) => {
    const task = { id: `auto_${queued.length + 1}`, status: 'pending', ...args };
    queued.push(task);
    taskManager.activeTask = task;
    taskManager.emit('task_started', task);
    return task;
  };
  const options = {
    config, memoryManager, taskManager, connectionManager,
    experienceBrain: { voyager: { proposeNextTask: () => ({ key: 'wood_logs', task: 'Collect 6 wood logs' }) } },
    apiClient: { getUsageStats: () => ({ session: { requests } }) },
  };
  const director = new AutonomyDirector(options);
  try {
    assert.equal(director.getStatus().mode, 'off');
    director.start();
    await director.tick();
    assert.equal(queued.length, 0, 'human work has priority');
    assert.match(director.getStatus().reason, /current task/);
    requests = 30;
    assert.equal(director.getStatus().requestsUsed, 0, 'manual task requests must not exhaust free roam');
    taskManager.activeTask = null;
    await director.tick();
    assert.equal(queued.length, 1);
    assert.equal(queued[0].requestedBy, 'autonomy');
    assert.equal(queued[0].replaceCurrent, false);
    requests = 32;
    taskManager.emit('task_completed', { ...queued[0], status: 'completed' });
    taskManager.activeTask = null;
    await director.tick();
    assert.equal(director.getStatus().mode, 'paused');
    assert.match(director.getStatus().reason, /budget/i);
    assert.equal(queued.length, 1);

    director.close();
    const restored = new AutonomyDirector(options);
    assert.equal(restored.getStatus().mode, 'paused');
    assert.equal(restored.getStatus().requestsUsed, 2);
    restored.stop();
    restored.start();
    assert.equal(restored.getStatus().requestsUsed, 0);
    restored.close();
  } finally {
    director.close();
    memoryManager.close();
  }
});

test('provider failures pause free roam without teaching a false gameplay recovery', async () => {
  const config = buildConfig();
  const memoryManager = new MemoryManager(':memory:');
  const taskManager = new EventEmitter();
  taskManager.queue = [];
  const queued = [];
  taskManager.enqueueTask = args => {
    const task = { id: 'auto_1', ...args };
    queued.push(task);
    taskManager.activeTask = task;
    taskManager.emit('task_started', task);
    return task;
  };
  const connectionManager = new EventEmitter();
  const bot = { entity: { position: { x: 0, y: 64, z: 0 } }, game: { gameMode: 'survival' }, health: 20, food: 20,
    inventory: { slots: Array(46).fill(null), items: () => [] } };
  connectionManager.getBot = () => bot;
  const director = new AutonomyDirector({
    config, memoryManager, taskManager, connectionManager,
    goalGenerator: { observe: () => ({ health: 20, food: 20, inventoryCounts: {}, nearbyBlocks: {} }),
      choose: async () => ({ key: 'stone', task: 'Mine 16 cobblestone', reason: 'Need stone.', source: 'model' }) },
    apiClient: { getUsageStats: () => ({ session: { requests: 0 } }) },
  });
  try {
    director.start();
    await director.tick();
    taskManager.activeTask = null;
    taskManager.emit('task_failed', { ...queued[0], status: 'failed', errorCode: 'RATE_LIMITED' });
    const state = director.getStatus();
    assert.equal(state.mode, 'paused');
    assert.equal(state.lastFailedTask, null);
    assert.equal(state.consecutiveFailures, 0);
    assert.equal(state.recentOutcomes.at(-1).failureCode, 'RATE_LIMITED');
  } finally {
    director.close();
    memoryManager.close();
  }
});

test('switching servers clears prior world goals and failure history', () => {
  const config = buildConfig({ MC_HOST: 'new-world.local' });
  const memoryManager = new MemoryManager(':memory:');
  memoryManager.setRuntimeControl('autonomy_free_roam', JSON.stringify({
    mode: 'paused', scope: 'old-world', requestsUsed: 53, goalsAttempted: 3,
    lastFailedGoal: 'stone_tools_furnace', lastFailedTask: 'Mine 16 cobblestone',
    recentOutcomes: [{ task: 'Mine 16 cobblestone', status: 'failed' }],
  }));
  const director = new AutonomyDirector({ config, memoryManager });
  try {
    const state = director.start();
    assert.equal(state.goalsAttempted, 0);
    assert.equal(state.requestsUsed, 0);
    assert.equal(state.lastFailedTask, undefined);
    assert.equal(state.recentOutcomes, undefined);
  } finally {
    director.close();
    memoryManager.close();
  }
});

test('an unclassified failure pauses instead of starting a guessed local task', async () => {
  const config = buildConfig();
  const memoryManager = new MemoryManager(':memory:');
  memoryManager.setRuntimeControl('autonomy_free_roam', JSON.stringify({
    mode: 'paused', goalsAttempted: 1, requestsUsed: 0,
    lastFailedGoal: 'furnace', lastFailedTask: 'Craft a furnace',
    recentOutcomes: [{ task: 'Craft a furnace', status: 'failed', failureCode: 'MYSTERY_ERROR' }],
  }));
  const taskManager = new EventEmitter();
  taskManager.queue = [];
  let queued = 0;
  taskManager.enqueueTask = () => { queued++; return { id: 'unexpected' }; };
  const connectionManager = new EventEmitter();
  const bot = { entity: { position: { x: 0, y: 64, z: 0 } }, game: { gameMode: 'survival' }, health: 20, food: 20,
    inventory: { slots: Array(46).fill(null), items: () => [] } };
  connectionManager.getBot = () => bot;
  const director = new AutonomyDirector({
    config, memoryManager, taskManager, connectionManager,
    goalGenerator: { observe: () => ({ health: 20, food: 20, inventoryCounts: {}, nearbyBlocks: {} }), choose: async () => null },
    apiClient: { getUsageStats: () => ({ session: { requests: 0 } }) },
  });
  try {
    director.start();
    await director.tick();
    assert.equal(queued, 0);
    assert.equal(director.getStatus().mode, 'paused');
    assert.match(director.getStatus().reason, /MYSTERY_ERROR/);
  } finally {
    director.close();
    memoryManager.close();
  }
});

test('free roam resumes past old request and goal ceilings when limits are disabled', async () => {
  const config = buildConfig({ AUTONOMY_MAX_REQUESTS: '0', AUTONOMY_MAX_GOALS: '0' });
  const memoryManager = new MemoryManager(':memory:');
  memoryManager.setRuntimeControl('autonomy_free_roam', JSON.stringify({
    mode: 'paused', requestsUsed: 53, goalsAttempted: 3, goalsCompleted: 0,
    currentGoal: null, currentTaskId: null, consecutiveFailures: 0,
  }));
  const taskManager = new EventEmitter();
  taskManager.queue = [];
  const queued = [];
  taskManager.enqueueTask = (args) => {
    const task = { id: `auto_${queued.length}`, ...args };
    queued.push(task);
    taskManager.activeTask = task;
    taskManager.emit('task_started', task);
    return task;
  };
  const connectionManager = new EventEmitter();
  const bot = {
    entity: { position: { x: 0, y: 64, z: 0 } },
    game: { gameMode: 'survival' }, health: 20, food: 20,
    inventory: { slots: Array(46).fill(null), items: () => [] },
  };
  connectionManager.getBot = () => bot;
  const director = new AutonomyDirector({
    config, memoryManager, taskManager, connectionManager,
    experienceBrain: { voyager: { proposeNextTask: () => ({ key: 'logs', task: 'Collect 6 logs' }) } },
    apiClient: { getUsageStats: () => ({ session: { requests: 0 } }) },
  });
  try {
    director.start();
    assert.equal(director.getStatus().maxRequests, 0);
    assert.equal(director.getStatus().requestsUsed, 53);
    await director.tick();
    assert.equal(queued.length, 1);
    assert.equal(director.getStatus().mode, 'running');
  } finally {
    director.close();
    memoryManager.close();
  }
});
