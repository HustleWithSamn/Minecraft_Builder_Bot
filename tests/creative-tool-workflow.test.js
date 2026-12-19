'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { ToolCaller } = require('../src/ai/tool-caller');
const { ToolRegistry } = require('../src/tools/registry');
const { createSchematicTools } = require('../src/tools/schematics');
const { createBuildingTools } = require('../src/tools/building');
const { buildConfig } = require('../src/utils/config');
const { ModeToolPolicy } = require('../src/ai/mode-tool-policy');

test('creative schematic sequence repairs the reported calls without clearing an occupied build', async () => {
  const config = buildConfig(), registry = new ToolRegistry({ config });
  const filename = 'Iron_farm_3-4kh-from-abfielder.litematic';
  let inspections = 0, builds = 0, sites = 0;
  const handlers = {
    list_schematics: async args => { assert.deepEqual(args, {}); return { ok: true, schematics: [{ filename, recommendedMode: 'staged_creative' }] }; },
    find_flat_build_site: async args => {
      assert.equal(args.filename, filename); assert.equal(args.staged, true); assert.equal(args.radius, 96);
      return { ok: true, bestSite: { originX: ++sites * 100, originY: 70, originZ: 0 } };
    },
    inspect_schematic: async args => {
      assert.equal(args.originX, sites * 100); assert.equal(args.staged, true);
      return ++inspections === 1 ? { ok: false, buildable: false, errorCode: 'SCHEMATIC_SITE_CONFLICT' }
        : { ok: true, buildable: true, planId: 'verified-plan' };
    },
    build_schematic: async args => { builds++; assert.equal(args.planId, 'verified-plan'); assert.equal(args.clearArea, false);
      return { ok: false, complete: false, structureComplete: true, errorCode: 'SCHEMATIC_SETUP_REQUIRED', error: 'Structure built; setup remains.' }; },
  };
  for (const definition of [...createSchematicTools({ config }), ...createBuildingTools({ config })]) {
    if (handlers[definition.name]) registry.register({ ...definition, requiresBot: false, execute: handlers[definition.name] });
  }
  const calls = [
    ['list_schematics', { '': '{}' }], ['find_flat_build_site', { radius: 100 }],
    ['inspect_schematic', { filename, originX: -3, originY: 76, originZ: 95 }],
    ['clear_area', { minX: -3, maxX: 49 }], ['find_flat_build_site', { radius: 100 }],
    ['inspect_schematic', {}], ['build_schematic', { planId: 'wrong-plan', clearArea: true }],
  ];
  let index = 0;
  const caller = new ToolCaller({ config, registry, openrouter: { chatCompletion: async ({ tools }) => {
    const [name, args] = calls[index++];
    if (name !== 'clear_area') assert.ok(tools.some(tool => tool.function.name === name));
    assert.ok(!tools.some(tool => ['clear_area', 'collect_blocks', 'craft_item'].includes(tool.function.name)));
    return { toolCalls: [{ id: `call-${index}`, name, arguments: args }] };
  } } });
  const task = { instruction: `Build ${filename} in staged creative mode and preserve existing builds`, progress: {} };
  const result = await caller.runCycle({ systemPrompt: 'Build safely', messages: [], maxToolCalls: 10,
    toolContext: { task, bot: { game: { gameMode: 'creative', dimension: 'overworld' }, entity: {} } } });
  assert.equal(result.errorCode, 'SCHEMATIC_SETUP_REQUIRED');
  assert.equal(builds, 1); assert.equal(sites, 2);
  assert.ok(result.executedTools.some(tool => tool.result.errorCode === 'CREATIVE_WORKFLOW_REQUIRED'));
});

test('saved project resume bypasses stale creative preparation policy and local batches', async () => {
  const config = buildConfig();
  const registry = new ToolRegistry({ config });
  registry.registerMany(createSchematicTools({ config }));
  const task = { instruction: 'Resume Iron_farm.litematic', progress: {
    resumeExistingProject: true, projectId: 'saved-farm', localSitePreparationPending: true,
    creativeSchematic: { phase: 'prepare', filename: 'Iron_farm.litematic' },
  } };
  const bot = { game: { gameMode: 'creative' }, entity: {} };
  const policy = new ModeToolPolicy({ task, bot }, registry);
  const defs = ['continue_project', 'prepare_creative_build_site'].map(name => ({ function: { name } }));
  assert.ok(policy.tools(defs).some(tool => tool.function.name === 'continue_project'));
  const { runLocalSiteBatch } = require('../src/planning/local-site-runner');
  registry.executeTool = () => { assert.fail('stale preparation must never execute'); };
  assert.equal(await runLocalSiteBatch({ task, bot }, { config, registry }), null);
  assert.equal(task.progress.localSitePreparationPending, false);
});

test('survival keeps gathering dependencies and does not inherit creative phases', () => {
  const policy = new ModeToolPolicy({ task: { instruction: 'build a house', progress: {} }, bot: { game: { gameMode: 'survival' } } }, {});
  const defs = ['craft_item', 'collect_blocks', 'eat_food', 'creative_get_item'].map(name => ({ function: { name } }));
  assert.deepEqual(policy.tools(defs).map(t => t.function.name), ['craft_item', 'collect_blocks', 'eat_food']);
});

test('saved schematic recovery exposes continuation and observation but no generic construction tools', () => {
  const { RecoveryEngine } = require('../src/planning/recovery');
  const task={instruction:'Build Iron_farm.litematic',progress:{projectId:'saved',resumeExistingProject:true}};
  const policy=new ModeToolPolicy({task,bot:{game:{gameMode:'creative'}}},{});
  const names=['continue_project','move_to','inspect_block','place_block','edit_structure','build_blueprint','prepare_creative_build_site'];
  assert.deepEqual(policy.tools(names.map(name=>({function:{name}}))).map(t=>t.function.name),['continue_project','move_to','inspect_block']);
  assert.match(policy.directive(),/continue_project/);
  const hint=new RecoveryEngine().analyzeFailure({toolResults:[{name:'continue_project',result:{ok:false,errorCode:'BUILD_INCOMPLETE',error:'Temporary reach problem'}}]}).hint;
  assert.match(hint,/SAME saved project/);
  assert.match(hint,/Do not call place_block/);
  assert.doesNotMatch(hint,/clear specific failed coordinates/);
});

test('no-flat-site recovery expands the survey once without inventing terraforming permission', () => {
  const filename = 'farm.litematic';
  const context = { bot: { game: { gameMode: 'creative' } }, task: { instruction: 'Build the schematic and preserve existing builds',
    progress: { creativeSchematic: { phase: 'site', filename, files: [{ filename, recommendedMode: 'staged_creative' }] } } } };
  const policy = new ModeToolPolicy(context, { get: () => ({ parameters: {} }) });
  const first = policy.prepare('find_flat_build_site', { radius: 48, allowTerraforming: true });
  assert.equal(first.args.allowTerraforming, false);
  policy.observe('find_flat_build_site', first.args, { ok: false, errorCode: 'NO_FLAT_SITE_FOUND' });
  const second = policy.prepare('find_flat_build_site', { radius: 48, allowTerraforming: true });
  assert.equal(second.args.radius, 96);
  assert.equal(second.args.allowTerraforming, false);
  policy.observe('find_flat_build_site', second.args, { ok: false, errorCode: 'NO_FLAT_SITE_FOUND' });
  assert.equal(policy.next(), 'prepare_creative_build_site');
  assert.equal(policy.prepare('prepare_creative_build_site', {}).args.filename, filename);
  policy.observe('prepare_creative_build_site', { filename }, { ok: true, complete: false, status: 'in_progress' });
  assert.equal(policy.next(), 'prepare_creative_build_site');
  policy.observe('prepare_creative_build_site', { filename }, { ok: true, complete: true,
    bestSite: { originX: 60, originY: 70, originZ: 20 }, dimensions: { width: 53, height: 27, length: 54 } });
  assert.equal(policy.next(), 'inspect_schematic');
  assert.equal(policy.prepare('inspect_schematic', {}).args.originX, 60);
});
