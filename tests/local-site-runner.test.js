'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { Planner } = require('../src/ai/planner');
const { buildConfig } = require('../src/utils/config');

test('saved site batches finish locally without model requests and return to inspection', async () => {
  let requests = 0, batches = 0, outcomes = 0;
  const registry = { get: () => ({ parameters: {} }), executeTool: async (name, args) => {
    assert.equal(name, 'prepare_creative_build_site'); assert.equal(args.filename, 'farm.litematic');
    return ++batches < 3 ? { ok: true, complete: false, status: 'in_progress', clearedCount: 64 }
      : { ok: true, complete: true, bestSite: { originX: 10, originY: 70, originZ: 20 }, dimensions: { width: 10, height: 10, length: 10 } };
  } };
  const planner = new Planner({ config: buildConfig(), toolCaller: { registry, runCycle: async () => { requests++; throw Error('Model must not run during local preparation'); } } });
  const task = { instruction: 'build farm from schematic', progress: { localSitePreparationPending: true,
    creativeSchematic: { phase: 'prepare', filename: 'farm.litematic' } } };
  const bot = { game: { gameMode: 'creative', dimension: 'overworld' } };
  for (let i = 0; i < 3; i++) {
    const result = await planner.runReasoningCycle({ task, bot, conversationHistory: [], onToolResult: () => { outcomes++; } });
    assert.equal(result.localContinuation, true);
    assert.equal(result.localStage, 'site_preparation');
  }
  assert.equal(requests, 0); assert.equal(batches, 3); assert.equal(outcomes, 3);
  assert.equal(task.progress.localSitePreparationPending, false);
  assert.equal(task.progress.creativeSchematic.phase, 'inspect');
});

test('local preparation respects cancellation and a finite saved batch budget', async () => {
  let calls = 0;
  const planner = new Planner({ config: buildConfig({ AI_MAX_LOCAL_PROJECT_BATCHES: '2' }),
    toolCaller: { registry: { executeTool: async () => { calls++; } } } });
  const task = { instruction: 'build from schematics', progress: { localSitePreparationPending: true, localSiteBatchCount: 2,
    creativeSchematic: { phase: 'prepare', filename: 'farm.litematic' } } };
  const bot = { game: { gameMode: 'creative', dimension: 'overworld' } };
  const blocked = await planner.runReasoningCycle({ task, bot, conversationHistory: [] });
  assert.equal(blocked.errorCode, 'LOCAL_SITE_BATCH_LIMIT');
  const controller = new AbortController(); controller.abort();
  const cancelled = await planner.runReasoningCycle({ task, bot, conversationHistory: [], abortSignal: controller.signal });
  assert.equal(cancelled.status, 'cancelled'); assert.equal(calls, 0);
});
