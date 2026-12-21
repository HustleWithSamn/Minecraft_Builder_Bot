'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { loadSchematic } = require('../src/builder/schematic-library');
const { intentScore } = require('../src/memory/project-state');
const { verifyProject } = require('../src/planning/construction-verifier');
const { ToolRegistry } = require('../src/tools/registry');
const { ToolCaller } = require('../src/ai/tool-caller');
const { buildConfig } = require('../src/utils/config');
const { createSchematicTools } = require('../src/tools/schematics');
const { createBuildingTools } = require('../src/tools/building');
const { TaskManager } = require('../src/planning/task-manager');
const { stageBlueprint, setupSummary } = require('../src/builder/staged-schematic');

const request = 'build an iron farm using the given schematics';

test('an iron-farm request cannot inspect an unrelated Tropica schematic', async () => {
  const filename = 'tropica-3.schem';
  const tropica = await loadSchematic(filename, '26.1');
  assert.equal(tropica.compatibility.entityCount, 0);
  assert.equal(tropica.compatibility.blockEntityCount, 3);
  const task = { instruction: 'build iron farm check the schematics for it', progress: {} };
  const inspect = createSchematicTools({ config: buildConfig() }).find(tool => tool.name === 'inspect_schematic');
  const result = await inspect.execute({ filename, originX: -10, originY: 70, originZ: 88 }, {
    bot: { version: '26.1', game: { gameMode: 'creative', dimension: 'overworld' } }, task,
  });
  assert.equal(result.errorCode, 'SCHEMATIC_SOURCE_MISMATCH');
  assert.match(result.error, /Select a file containing iron_farm/);
  assert.equal(task.progress.projectId, undefined);
  const registry = new ToolRegistry({ config: buildConfig() });
  registry.register({ name: 'inspect_schematic', requiresBot: false,
    parameters: { type: 'object', properties: { filename: { type: 'string' } }, required: ['filename'] },
    execute: async () => ({ ok: true }) });
  const guarded = await registry.executeTool('inspect_schematic', { filename }, { task });
  assert.equal(guarded.errorCode, 'SCHEMATIC_SOURCE_MISMATCH');
  assert.equal(intentScore({ instruction: 'build a house', components: [{ kind: 'schematic', data: { filename } }] }, task.instruction), -Infinity);
});

test('iron farm schematic fits the new size limit but rejects missing entity support', async () => {
  const filename = 'Iron_farm_3-4kh-from-abfielder.litematic';
  const plan = await loadSchematic(filename, '26.1');
  assert.deepEqual(plan.dimensions, { width: 53, height: 27, length: 54 });
  assert.equal(plan.compatibility.volume, 77274);
  assert.equal(plan.compatibility.hasEntitiesOrNbt, true);
  assert.equal(plan.compatibility.entityCount, 28);
  assert.equal(plan.compatibility.blockEntityCount, 81);
  const staged = stageBlueprint(plan), setup = setupSummary(staged);
  assert.equal(setup.counts['minecraft:villager'], 24);
  assert.equal(setup.counts['minecraft:zombie'], 4);
  assert.equal(staged.setupManifest.filter(e => e.status === 'placement_only').length, 54);
  assert.ok(staged.setupManifest.filter(e=>e.kind==='block_entity'&&e.status==='placement_only').every(e=>require('../src/builder/staged-schematic').defaultBlockEntity(e.data)));
  assert.ok(staged.setupManifest.filter(e => e.kind === 'entity').every(e =>
    e.offset.x >= 0 && e.offset.x < 53 && e.offset.y >= 0 && e.offset.y < 27 && e.offset.z >= 0 && e.offset.z < 54));
  assert.ok(!staged.blocks.some(b => ['water', 'lava', 'bubble_column'].includes(b.block)));
  const inspect = createSchematicTools({ config: buildConfig({ MAX_BUILD_BLOCKS: '100000' }) })
    .find(tool => tool.name === 'inspect_schematic');
  const result = await inspect.execute({ filename, originX: 0, originY: 64, originZ: 0 }, {
    bot: { version: '26.1', game: { gameMode: 'creative', dimension: 'overworld' } },
    task: { instruction: request, progress: {} },
  });
  assert.equal(result.errorCode, 'SCHEMATIC_FEATURE_UNSUPPORTED');
  assert.match(result.error, /No plan was started/);
  const findSite = createBuildingTools({ config: buildConfig({ MAX_BUILD_BLOCKS: '100000' }) })
    .find(tool => tool.name === 'find_flat_build_site');
  const site = await findSite.execute({ filename }, {
    bot: { version: '26.1', game: { gameMode: 'creative', dimension: 'overworld' } },
    task: { instruction: 'make an iron farm from schematics', progress: {} },
  });
  assert.equal(site.errorCode, 'SCHEMATIC_FEATURE_UNSUPPORTED');
  assert.match(site.error, /No build site was selected/);
});

test('150-block-tall raid farm parses but stops before site search or construction', async () => {
  const filename = 'Raid_farm_1_21_1-1_21_3-from-abfielder.litematic';
  const plan = await loadSchematic(filename, '26.1');
  assert.deepEqual(plan.dimensions, { width: 30, height: 150, length: 15 });
  assert.equal(plan.compatibility.volume, 67500);
  assert.equal(plan.compatibility.hasEntitiesOrNbt, true);
  assert.equal(plan.compatibility.entityCount, 7);
  assert.equal(plan.compatibility.blockEntityCount, 137);
  const bot = { version: '26.1', game: { gameMode: 'creative', dimension: 'overworld' } };
  const task = { instruction: 'build a raid farm from schematics', progress: {} };
  const config = buildConfig({ MAX_BUILD_BLOCKS: '100000' });
  const inspect = createSchematicTools({ config }).find(tool => tool.name === 'inspect_schematic');
  const result = await inspect.execute({ filename, originX: -10, originY: 70, originZ: 88 }, { bot, task });
  assert.equal(result.errorCode, 'SCHEMATIC_FEATURE_UNSUPPORTED');
  assert.match(result.error, /7 entities and 137 block entities/);
  assert.equal(task.progress.projectId, undefined);
  const findSite = createBuildingTools({ config }).find(tool => tool.name === 'find_flat_build_site');
  const site = await findSite.execute({ filename }, { bot, task });
  assert.equal(site.errorCode, 'SCHEMATIC_FEATURE_UNSUPPORTED');
  assert.equal(intentScore({ instruction: task.instruction, components: [{ kind: 'edit', data: { placeTargets: [] } }] }, task.instruction), -Infinity);
});

test('an unsupported farm schematic never schedules the same failed task again', () => {
  const manager = new TaskManager({ config: buildConfig({ TASK_AUTO_RERUN_ON_ERROR: 'true', TASK_MAX_AUTO_RERUNS: '20' }) });
  let reruns = 0;
  manager.on('task_rerunning', () => reruns++);
  manager._maybeAutoRerun({ instruction: 'make an iron farm from schematics', requestedBy: 'terminal', status: 'failed', errorCode: 'SCHEMATIC_FEATURE_UNSUPPORTED' });
  manager._maybeAutoRerun({ instruction: 'try again', requestedBy: 'terminal', status: 'failed', errorCode: 'SCHEMATIC_FEATURE_UNSUPPORTED' });
  assert.equal(reruns, 0);
  assert.equal(manager.rerunTimer, null);
});

test('generic edit project cannot satisfy or continue a schematic request', async () => {
  const project = {
    id: 'old-box', instruction: 'build iron farm from schematics',
    components: [{ id: 'walls', kind: 'edit', complete: true,
      data: { placeTargets: [{ x: 0, y: 64, z: 0, block: 'cobblestone' }] } }],
  };
  assert.equal(intentScore(project, request), -Infinity);
  assert.equal(intentScore(project, 'build an iron farm'), -Infinity);
  const bot = { blockAt: () => ({ name: 'cobblestone', getProperties: () => ({}) }) };
  const verification = verifyProject(project, bot, { instruction: request });
  assert.equal(verification.complete, false);
  assert.match(verification.issue, /No component from the requested schematic/);

  const registry = new ToolRegistry({ config: buildConfig() });
  registry.register({ name: 'edit_structure', requiresBot: false,
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    execute: async () => ({ ok: true }) });
  const result = await registry.executeTool('edit_structure', {}, { task: { instruction: request } });
  assert.equal(result.errorCode, 'SCHEMATIC_SOURCE_REQUIRED');
  registry.register({ name: 'find_flat_build_site', requiresBot: false,
    parameters: { type: 'object', properties: { filename: { type: 'string' } }, additionalProperties: false },
    execute: async () => ({ ok: true }) });
  const site = await registry.executeTool('find_flat_build_site', {}, { task: { instruction: request } });
  assert.equal(site.errorCode, 'SCHEMATIC_FILENAME_REQUIRED');
});

test('a fatal schematic failure stops later model tools and further requests', async () => {
  let requests = 0;
  const executed = [];
  const registry = {
    toOpenAITools: () => [],
    get: () => ({ category: 'building' }),
    executeTool: async name => {
      executed.push(name);
      return { ok: false, errorCode: 'SCHEMATIC_FEATURE_UNSUPPORTED', error: 'Entity data cannot be reproduced.' };
    },
  };
  const caller = new ToolCaller({ config: buildConfig(), registry, openrouter: {
    chatCompletion: async () => {
      requests++;
      return { toolCalls: [
        { id: 'inspect', name: 'inspect_schematic', arguments: { filename: 'iron.litematic' } },
        { id: 'chat', name: 'send_chat', arguments: { message: 'Built it.' } },
      ] };
    },
  } });
  const task = { instruction: request, progress: {} };
  const bot = { entity: { position: { x: 0, y: 64, z: 0 } }, game: { gameMode: 'creative', dimension: 'overworld' }, version: '26.1' };
  const result = await caller.runCycle({ systemPrompt: 'Build the requested file', messages: [], toolContext: { bot, task }, maxToolCalls: 4 });
  assert.equal(result.status, 'blocked');
  assert.equal(result.errorCode, 'SCHEMATIC_FEATURE_UNSUPPORTED');
  assert.deepEqual(executed, ['inspect_schematic']);
  assert.equal(requests, 1);
  assert.ok(result.messages.some(m => m.role === 'tool' && m.tool_call_id === 'chat' && m.content.includes('NOT_EXECUTED_AFTER_FATAL')));
});
