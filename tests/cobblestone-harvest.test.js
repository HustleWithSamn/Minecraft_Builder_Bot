'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { Vec3 } = require('vec3');
const { buildConfig } = require('../src/utils/config');
const { createMiningTools } = require('../src/tools/mining');
const { createPerceptionTools } = require('../src/tools/perception');
const { createMovementTools } = require('../src/tools/movement');
const { resolveHarvestSourceBlock } = require('../src/utils/resource-target');

test('Survival cobblestone searches and collection target natural stone', async () => {
  const config = buildConfig({ ALLOW_BLOCK_BREAKING: 'true', MAX_MINING_DURATION_MS: '1000' });
  const searched = [];
  const stonePos = new Vec3(2, 64, 0);
  const bot = {
    game: { gameMode: 'survival', dimension: 'overworld' },
    entity: { position: new Vec3(0, 64, 0) },
    health: 20,
    food: 20,
    entities: {},
    registry: { blocksByName: { stone: { id: 1 }, cobblestone: { id: 4 } } },
    inventory: { slots: Array(46).fill(null), items: () => [] },
    findBlocks: ({ matching }) => {
      searched.push(matching);
      return [stonePos];
    },
    blockAt: (pos) => ({ name: 'stone', type: 1, position: pos }),
  };

  const found = await createPerceptionTools({ config }).find(t => t.name === 'find_nearest_block')
    .execute({ blockType: 'cobblestone', maxDistance: 16 }, { bot });
  assert.equal(found.ok, true);
  assert.equal(found.nearest.name, 'stone');
  assert.equal(found.blockType, 'stone');

  const explored = await createMovementTools({ config }).find(t => t.name === 'explore_area')
    .execute({ targetBlock: 'cobblestone', direction: 'north', distance: 110 }, { bot });
  assert.equal(explored.foundTarget, true);
  assert.equal(explored.targetBlock, 'stone');

  bot.findBlocks = ({ matching }) => {
    searched.push(matching);
    return [];
  };
  const collected = await createMiningTools({ config }).find(t => t.name === 'collect_blocks')
    .execute({ blockType: 'cobblestone', count: 16, maxDistance: 16 }, { bot });
  assert.equal(collected.ok, false);
  assert.equal(collected.requestedBlockType, 'cobblestone');
  assert.equal(collected.harvestSourceBlock, 'stone');
  assert.ok(searched.every(ids => ids.length === 1 && ids[0] === 1));
});

test('Creative cobblestone searches retain the exact block name', () => {
  assert.equal(resolveHarvestSourceBlock('cobblestone', { game: { gameMode: 'creative' } }), 'cobblestone');
  assert.equal(resolveHarvestSourceBlock('cobblestone', { game: { gameMode: 'survival' } }), 'stone');
});
