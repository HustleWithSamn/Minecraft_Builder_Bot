'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { MemoryManager } = require('../src/memory/memory-manager');
const { TaskManager } = require('../src/planning/task-manager');
const { ToolRegistry } = require('../src/tools/registry');
const { OpenRouterClient } = require('../src/ai/openrouter');
const { buildConfig } = require('../src/utils/config');

test('emergency stop aborts active work, clears the queue, and remains latched after restart', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-emergency-stop-'));
  const dbPath = path.join(directory, 'memory.db');
  const config = buildConfig({ SQLITE_DB_PATH: dbPath });
  let memory = new MemoryManager(dbPath);
  let disconnected = 0;
  let halted = 0;
  const bot = { entity: { position: { x: 0, y: 64, z: 0 } }, clearControlStates: () => {} };
  const connectionManager = { getBot: () => bot, disconnect: () => { disconnected += 1; } };
  const apiClient = { haltRequests: () => { halted += 1; }, resumeRequests: () => {} };
  const executor = {
    async executeTask(task, { abortController }) {
      await new Promise((resolve) => abortController.signal.addEventListener('abort', resolve, { once: true }));
      task.status = 'cancelled';
      return task;
    },
  };
  try {
    const manager = new TaskManager({ executor, memoryManager: memory, connectionManager, apiClient, config });
    manager.enqueueTask({ instruction: 'collect oak logs' });
    manager.enqueueTask({ instruction: 'build a shelter', replaceCurrent: false });
    assert.equal(manager.queue.length, 1);
    const stopped = new Promise((resolve) => manager.once('task_cancelled', resolve));
    manager.emergencyStop('test stop');
    await stopped;
    assert.equal(manager.getStatusSnapshot().emergencyStopped, true);
    assert.equal(manager.queue.length, 0);
    assert.equal(disconnected, 1);
    assert.equal(halted, 1);
    assert.throws(() => manager.enqueueTask({ instruction: 'mine iron' }), /Emergency stop is active/);
    assert.deepEqual(manager.resumePersistedTasks(), []);

    memory.close();
    memory = new MemoryManager(dbPath);
    const restored = new TaskManager({ executor, memoryManager: memory, connectionManager, apiClient, config });
    assert.equal(restored.emergencyStopped, true);
    assert.equal(halted, 2);
    restored.clearEmergencyStop();
    assert.equal(restored.emergencyStopped, false);
    assert.equal(restored.queue.length, 0);
    assert.equal(memory.getRuntimeControl('emergency_stop'), '0');
  } finally {
    if (memory.db.open) memory.close();
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('emergency stop cancels an in-flight provider request and blocks new requests and tools', async () => {
  const config = buildConfig({ OPENROUTER_API_KEY: 'test-key', LLM_FALLBACK_ENABLED: 'false' });
  let calls = 0;
  const client = new OpenRouterClient(config, {
    fetchImpl: (_url, { signal }) => {
      calls += 1;
      return new Promise((_, reject) => {
        const abort = () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
        if (signal.aborted) abort();
        else signal.addEventListener('abort', abort, { once: true });
      });
    },
  });
  const request = client.chatCompletion({ messages: [{ role: 'user', content: 'test' }] });
  await new Promise((resolve) => setImmediate(resolve));
  client.haltRequests();
  await assert.rejects(request, { code: 'CANCELLED' });
  await assert.rejects(client.chatCompletion({ messages: [{ role: 'user', content: 'again' }] }), { code: 'CANCELLED' });
  assert.equal(calls, 1);

  const registry = new ToolRegistry({ config });
  registry.isEmergencyStopped = () => true;
  assert.equal((await registry.executeTool('anything', {}, {})).errorCode, 'EMERGENCY_STOP');
});
