'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { Vec3 } = require('vec3');
const { buildConfig } = require('../src/utils/config');
const { gameModeFor, liveContext } = require('../src/bot/runtime-context');
const { isCreative, ensureBuildItem } = require('../src/bot/creative');
const { isNonSurvivalMode } = require('../src/utils/creative');
const { evaluateSurvivalState } = require('../src/utils/safety');
const { buildTelemetrySnapshot, buildCompactPromptState } = require('../src/bot/events');
const { createCraftingTools } = require('../src/tools/crafting');
const { createCombatTools } = require('../src/tools/combat');

function fixture(mode = 'creative', existing = 0, name = 'oak_planks') {
  const registry = require('minecraft-data')('1.21.11'), slots = Array(46).fill(null);
  if (existing) slots[9] = { name, type: registry.itemsByName[name].id, count: existing, slot: 9 };
  const calls = { writes: 0, recipes: 0, consume: 0 };
  const bot = { username: 'ModeTest', version: '1.21.11', registry,
    game: { gameMode: mode, dimension: 'overworld' }, entity: { position: new Vec3(0, 64, 0) }, health: 4, food: 4, entities: {},
    inventory: { slots, items: () => slots.filter(Boolean) },
    creative: { async setInventorySlot(slot, item) { calls.writes++; slots[slot] = item; if (item) item.slot = slot; } },
    recipesFor() { calls.recipes++; return []; },
    async consume() { calls.consume++; },
  };
  const tools = Object.fromEntries(createCraftingTools({}).map(t => [t.name, t]));
  return { bot, calls, tools, count: target => bot.inventory.items().filter(i => i.name === target).reduce((n, i) => n + i.count, 0) };
}

test('numeric and named modes agree across runtime, capabilities, safety, telemetry and prompts', () => {
  const config = buildConfig();
  for (const [number, name] of ['survival', 'creative', 'adventure', 'spectator'].entries()) {
    for (const mode of [number, name]) {
      const { bot } = fixture(mode);
      assert.equal(gameModeFor(bot), name); assert.equal(liveContext(bot, config).gameMode, name);
      assert.equal(isCreative(bot), name === 'creative');
      assert.equal(isNonSurvivalMode(bot), ['creative', 'spectator'].includes(name));
      const state = evaluateSurvivalState(bot, config);
      assert.equal(state.isLowFood, !['creative', 'spectator'].includes(name));
      if (name === 'creative') assert.equal(state.creative, true);
      assert.equal(buildTelemetrySnapshot(bot, config).gameMode, name);
      assert.equal(buildCompactPromptState(bot, config).gameMode, name);
    }
  }
});

test('creative crafting and smelting reuse available inventory without inventing production', async () => {
  for (const mode of ['creative', 1]) for (const kind of ['craft', 'smelt']) {
    const name = kind === 'craft' ? 'oak_planks' : 'iron_ingot';
    const f = fixture(mode, 64, name);
    const result = await f.tools[kind === 'craft' ? 'craft_item' : 'smelt_item'].execute(kind === 'craft' ? { itemName: name, count: 4 } : { outputItem: name, count: 4 }, { bot: f.bot });
    assert.equal(result.ok, true); assert.equal(result.alreadyAvailable, true);
    assert.equal(result.provisionedCount, 0); assert.equal(kind === 'craft' ? result.craftedGain : result.smeltedCount, 0);
    assert.equal(f.count(name), 64); assert.equal(f.calls.writes, 0); assert.equal(f.calls.recipes, 0);
  }
});

test('creative production counts are observed inventory deltas, including partial existing stacks', async () => {
  for (const existing of [0, 3]) for (const kind of ['craft', 'smelt']) {
    const name = kind === 'craft' ? 'oak_planks' : 'iron_ingot', f = fixture(1, existing, name);
    const result = await f.tools[kind === 'craft' ? 'craft_item' : 'smelt_item'].execute(kind === 'craft' ? { itemName: name, count: 8 } : { outputItem: name, count: 8 }, { bot: f.bot });
    assert.equal(result.ok, true); assert.equal(result.totalInInventory, f.count(name));
    assert.equal(result.provisionedCount, f.count(name) - existing);
    assert.equal(kind === 'craft' ? result.craftedGain : result.smeltedCount, f.count(name) - existing);
    assert.equal(f.calls.recipes, 0);
  }
});

test('survival requires real inputs and never uses creative inventory writes', async () => {
  for (const mode of ['survival', 0]) {
    const f = fixture(mode);
    const craft = await f.tools.craft_item.execute({ itemName: 'oak_planks', count: 4 }, { bot: f.bot });
    const smelt = await f.tools.smelt_item.execute({ outputItem: 'iron_ingot', count: 4 }, { bot: f.bot });
    assert.equal(craft.errorCode, 'MISSING_INGREDIENTS'); assert.equal(smelt.errorCode, 'MISSING_SMELT_INPUT');
    assert.equal(f.calls.writes, 0); assert.ok(f.calls.recipes > 0);
    const stocked = fixture(mode, 12);
    assert.equal((await ensureBuildItem(stocked.bot, 'oak_planks')).count, 12);
    assert.equal(stocked.calls.writes, 0);
  }
});

test('cancelled requests and mode changes cannot report creative production', async () => {
  const f = fixture(); const controller = new AbortController(); controller.abort();
  const cancelled = await f.tools.craft_item.execute({ itemName: 'oak_planks' }, { bot: f.bot, abortSignal: controller.signal });
  assert.equal(cancelled.errorCode, 'CANCELLED'); assert.equal(f.calls.writes, 0);
  const queued = ensureBuildItem(f.bot, 'oak_planks'); f.bot.game.gameMode = 0;
  assert.equal(await queued, null); assert.equal(f.calls.writes, 0);
  f.bot.game.gameMode = 1;
  f.bot.creative.setInventorySlot = async () => { f.bot.game.gameMode = 0; };
  await assert.rejects(f.tools.craft_item.execute({ itemName: 'oak_planks' }, { bot: f.bot }));
});

test('numeric creative and spectator eating requests never consume survival food', async () => {
  const config = buildConfig();
  for (const mode of [1, 3, 'creative', 'spectator']) {
    const f = fixture(mode);
    const eat = createCombatTools({ config }).find(t => t.name === 'eat_food');
    const result = await eat.execute({}, { bot: f.bot });
    assert.equal(result.skipped, true); assert.equal(f.calls.consume, 0);
  }
});
