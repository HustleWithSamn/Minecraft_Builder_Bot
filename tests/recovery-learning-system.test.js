'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { MemoryManager } = require('../src/memory/memory-manager');
const { buildConfig } = require('../src/utils/config');
const { ToolRegistry } = require('../src/tools/registry');
const { ToolCaller } = require('../src/ai/tool-caller');
const { RecoveryEngine } = require('../src/planning/recovery');
const { diagnoseConstruction, recordDiagnostic } = require('../src/planning/recovery-diagnostic');
const { recordStrategyTrial } = require('../src/memory/strategy-evidence');
const { VoyagerLearner, VoyagerCritic } = require('../src/memory/voyager-learner');
const { AutoLearner } = require('../src/memory/auto-learner');

const failure = (actual = { name: 'air', properties: {} }) => ({ ok: false, errorCode: 'BUILD_INCOMPLETE',
  projectId: 'source-project', verifiedCount: 10, placed: 1, failedSample: [{ block: 'lantern',
    pos: { x: 3, y: 80, z: 5 }, errorCode: 'NO_REFERENCE_BLOCK', expected: { hanging: true }, actual,
    dependency: { permanent: { position: { x: 3, y: 81, z: 5 } } } }] });

test('recovery fingerprints track cell evidence, not unrelated progress or object key ordering', () => {
  const state = {};
  const diagnose = r => diagnoseConstruction('continue_project', {}, r);
  const first = recordDiagnostic(state, diagnose(failure()));
  const second = recordDiagnostic(state, diagnose({ ...failure({ properties: {}, name: 'air' }), verifiedCount: 100 }));
  assert.equal(first.category, 'dependency');
  assert.equal(second.attempts, 2);
  const third = recordDiagnostic(state, diagnose(failure()));
  assert.equal(third.attempts, 3);
  const plan = new RecoveryEngine().analyzeFailure({ toolResults: [{ name: 'continue_project',
    result: { ...failure(), recoveryDiagnostic: third } }] });
  assert.equal(plan.recoverable, false);
  assert.match(plan.hint, /SAME saved project/);
  assert.equal(recordDiagnostic(state, diagnose(failure({ name: 'lantern', properties: { hanging: false } }))).attempts, 1);
  assert.equal(recordDiagnostic(state, diagnose({ ...failure(), projectId: 'other-source' })).attempts, 1);
  assert.equal(diagnoseConstruction('get_inventory', {}, { ok: false }), null);
});

test('real tool loop stops a known unchanged blocker despite unrelated placement gains', async () => {
  const config = buildConfig({ AI_MAX_OBSERVATION_CALLS: '0' });
  const registry = new ToolRegistry({ config });
  let calls = 0;
  registry.register({ name: 'build_blueprint', category: 'building', requiresBot: false,
    parameters: { type: 'object', properties: {} }, execute: async () => ({ ...failure(), verifiedCount: ++calls * 10 }) });
  const caller = new ToolCaller({ config, registry, openrouter: { chatCompletion: async () => ({
    toolCalls: [{ id: `c${calls}`, name: 'build_blueprint', arguments: {} }], content: '',
  }) } });
  const task = { instruction: 'build a house', progress: {} };
  const observed = [];
  const result = await caller.runCycle({ systemPrompt: 'test', messages: [], toolContext: { task }, maxToolCalls: 8,
    onToolResult: ({ result: receipt }) => observed.push(receipt) });
  assert.equal(calls, 3);
  assert.equal(result.status, 'blocked');
  assert.match(result.finalText, /changed blocker evidence/);
  assert.equal(observed.at(-1).recoveryDiagnostic.attempts, 3);
  const truncated = JSON.parse(caller._truncateToolOutput({ ...observed.at(-1), payload: 'x'.repeat(15000) }));
  assert.equal(truncated.recoveryDiagnostic.code, 'NO_REFERENCE_BLOCK');
});

function cleanTask(id) {
  return { id, status: 'completed', instruction: 'mine 8 coal', progress: {},
    _startSnapshot: { health: 20, gameMode: 'survival', dimension: 'overworld', inventoryCounts: {} },
    _endSnapshot: { health: 20, gameMode: 'survival', dimension: 'overworld', inventoryCounts: { coal: 8 } },
    _toolHistory: [{ name: 'collect_blocks', ok: true, args: { blockType: 'coal_ore', count: 8 }, summary: { minedCount: 8 } }] };
}

test('strategy evidence survives restart, deduplicates tasks and refuses regressions or failed runs', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-strategy-evidence-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'memory.db');
  let memory = new MemoryManager(file);
  const input = { scope: 'test/survival', owner: 'test', key: 'coal', task: cleanTask('one'),
    steps: [{ tool: 'collect_blocks', args: { blockType: 'coal_ore', count: 8 } }],
    preconditions: { gameMode: 'survival' }, durationMs: 6000, baselineMs: 10000 };
  try {
    assert.equal(recordStrategyTrial(memory.db, input).approved, false);
    assert.equal(recordStrategyTrial(memory.db, input).trials, 1);
    memory.close(); memory = new MemoryManager(file);
    const repeat = recordStrategyTrial(memory.db, { ...input, task: cleanTask('two') });
    assert.equal(repeat.approved, true);
    assert.equal(repeat.trials, 2);
    assert.equal(recordStrategyTrial(memory.db, { ...input, task: cleanTask('slow'), baselineMs: 1000 }).reason, 'performance_regression');
    const creative = cleanTask('creative');
    creative._startSnapshot.gameMode = 'creative'; creative._endSnapshot.gameMode = 'creative';
    assert.equal(recordStrategyTrial(memory.db, { ...input, task: creative, preconditions: { gameMode: 'creative' } }).trials, 1,
      'survival evidence does not transfer to a different precondition');
    const changedMode = cleanTask('changed-mode'); changedMode._endSnapshot.gameMode = 'creative';
    assert.equal(recordStrategyTrial(memory.db, { ...input, task: changedMode }).approved, false);
    const failed = cleanTask('failed'); failed._toolHistory.unshift({ name: 'collect_blocks', ok: false });
    assert.equal(recordStrategyTrial(memory.db, { ...input, task: failed }).approved, false);
    assert.equal(recordStrategyTrial(memory.db, { ...input, task: cleanTask('unmeasured'), baselineMs: 0 }).approved, false);
  } finally { memory.close(); }
});

test('changing local blocker evidence receives a new retry budget through the real tool loop', async () => {
  const config = buildConfig();
  const registry = new ToolRegistry({ config });
  let calls = 0;
  registry.register({ name: 'build_blueprint', category: 'building', requiresBot: false,
    parameters: { type: 'object', properties: {} }, execute: async () => {
      calls++;
      return failure({ name: 'oak_trapdoor', properties: { power: calls } });
    } });
  const caller = new ToolCaller({ config, registry, openrouter: { chatCompletion: async () => ({
    toolCalls: [{ id: `c${calls}`, name: 'build_blueprint', arguments: {} }], content: '',
  }) } });
  const task = { instruction: 'build a house', progress: {} };
  const result = await caller.runCycle({ systemPrompt: 'test', messages: [], toolContext: { task }, maxToolCalls: 4 });
  assert.equal(calls, 4);
  assert.notEqual(result.status, 'blocked');
  const diagnostic = task.progress.efficiency.construction.lastDiagnostic;
  assert.equal(diagnostic.attempts, 1);
  const recovery = new RecoveryEngine().analyzeFailure({ retryCounts: { BUILD_INCOMPLETE: 50 },
    toolResults: [{ name: 'build_blueprint', result: { ...failure(), recoveryDiagnostic: diagnostic } }] });
  assert.equal(recovery.recoverable, true, 'old aggregate-code retries cannot exhaust a changed blocker');
});

test('shell/chat-only workflows and legacy false skills cannot enter retrieval', () => {
  const memory = new MemoryManager(':memory:');
  const config = buildConfig({ VOYAGER_LEARNING_ENABLED: 'true', BRAIN_WRITE_SKILLS: 'false' });
  const voyager = new VoyagerLearner({ memoryManager: memory, config });
  try {
    const shell = { ...cleanTask('shell'), instruction: 'npm run audit:actions',
      _toolHistory: [{ name: 'send_chat', ok: true, args: { message: 'Cannot execute shell commands' } }] };
    assert.equal(new VoyagerCritic().evaluate(shell).success, false);
    assert.equal(voyager.recordTaskOutcome(shell).skill, null);
    memory.db.prepare(`INSERT INTO voyager_skills(scope, skill_name, description, keywords, steps_json, updated_at)
      VALUES (?, 'npm_run_audit_actions', 'legacy bad workflow', 'npm audit actions', ?, '2026-01-01')`)
      .run(voyager.scope, JSON.stringify([{ tool: 'send_chat', args: { message: 'Done' } }]));
    memory.db.prepare(`INSERT INTO voyager_skill_tokens(scope, token, skill_name) VALUES (?, 'audit', 'npm_run_audit_actions')`).run(voyager.scope);
    assert.deepEqual(voyager.retrieveSkills('audit'), []);
    assert.deepEqual(voyager.retrieveSkills(''), []);
    assert.deepEqual(voyager.listSkills(), []);
    const ackOnly = { ...cleanTask('ack'), _endSnapshot: cleanTask('ack')._startSnapshot };
    assert.equal(voyager.recordTaskOutcome(ackOnly).skill, null);
  } finally { memory.close(); }
});

test('a later compatible action without a verified retry does not teach a fix', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-recovery-evidence-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const learner = new AutoLearner(path.join(dir, 'learnings.md'), { llmReflectEnabled: false });
  const task = cleanTask('hypothesis');
  task._toolHistory = [{ name: 'collect_blocks', args: { blockType: 'coal_ore', count: 8 }, ok: false,
    errorCode: 'INSUFFICIENT_TOOL_TIER' }, { name: 'craft_item', ok: true, args: { itemName: 'stone_pickaxe' } }];
  assert.deepEqual(learner.observeTaskCompletion(task).recoveredFailures, []);
  task._toolHistory.push(cleanTask('retry')._toolHistory[0]);
  assert.equal(learner.observeTaskCompletion(task).recoveredFailures.length, 1);
});
