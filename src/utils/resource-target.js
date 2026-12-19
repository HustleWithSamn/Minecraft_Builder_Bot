'use strict';

const { normalizeMinecraftName } = require('./validation');
const { isCreative } = require('../bot/creative');

// Cobblestone is an item goal in ordinary Survival progression. Natural stone
// is its abundant harvest source; searching for placed cobblestone can send the
// bot across the map to a structure that it cannot safely reach or break.
function resolveHarvestSourceBlock(blockType, bot) {
  const requested = normalizeMinecraftName(blockType);
  return requested === 'cobblestone' && !isCreative(bot) ? 'stone' : requested;
}

module.exports = { resolveHarvestSourceBlock };
