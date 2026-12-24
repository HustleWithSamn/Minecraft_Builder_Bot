'use strict';

// Authoritative block semantics. No movement, placement, inventory or persistence.
const { attachmentOffset, chestPartnerOffset, requiresPermanentSupport, canRepairPlacedState,
  isNeighborProperty, isDeferredInteraction, isUsableReference, isSignChainReference, isBannerReference } = require('./state-policy');

const DIRT_SUBSTRATES = new Set([
  'dirt', 'grass_block', 'coarse_dirt', 'rooted_dirt', 'podzol', 'mycelium', 'mud', 'moss_block', 'farmland',
]);
const SAND_SUBSTRATES = new Set(['sand', 'red_sand']);
const SUGAR_CANE_SUBSTRATES = new Set([...DIRT_SUBSTRATES, ...SAND_SUBSTRATES, 'sugar_cane']);
const CACTUS_SUBSTRATES = new Set([...SAND_SUBSTRATES, 'cactus']);
const BAMBOO_SUBSTRATES = new Set([...DIRT_SUBSTRATES, ...SAND_SUBSTRATES, 'gravel', 'bamboo', 'bamboo_sapling']);

const CROP_BLOCKS = new Set(['wheat', 'carrots', 'potatoes', 'beetroots']);
const PLANT_BLOCKS = new Set([
  'azalea', 'flowering_azalea', 'dead_bush', 'sweet_berry_bush', 'fern', 'large_fern',
  'short_grass', 'tall_grass', 'short_dry_grass', 'tall_dry_grass',
  'dandelion', 'poppy', 'blue_orchid', 'allium', 'azure_bluet', 'oxeye_daisy',
  'cornflower', 'lily_of_the_valley', 'wither_rose', 'sunflower', 'lilac',
  'rose_bush', 'peony', 'pink_petals', 'wildflowers', 'torchflower', 'pitcher_plant',
  'brown_mushroom', 'red_mushroom',
]);

const FLOOR_ONLY_FIXTURES = new Set([
  'rail', 'powered_rail', 'detector_rail', 'activator_rail',
  'torch', 'soul_torch', 'redstone_torch', 'snow',
]);
const GRAVITY_BLOCKS = new Set(['sand', 'red_sand', 'gravel', 'suspicious_sand', 'suspicious_gravel',
  'anvil', 'chipped_anvil', 'damaged_anvil', 'dragon_egg']);


function clickConstraint(blockName, properties = {}, partner = null) {
  const clean = String(blockName || '').replace(/^minecraft:/, '').replace(/\[.*\]$/, '').toLowerCase();
  if (!clean) return { bottomOnly: false, validBaseBlocks: null, phase: 0 };
  if (GRAVITY_BLOCKS.has(clean) || clean.endsWith('_concrete_powder')) {
    return { bottomOnly: true, validBaseBlocks: null, phase: 90 };
  }
  const partnerOffset = chestPartnerOffset(clean, properties);
  // A sneaking placement on the designated partner's side joins the intended
  // pair even when the floor is air or unrelated chests touch the next row.
  const referenceOffset = partner?.name === clean && partner.getProperties?.().facing === properties.facing
    ? partnerOffset : attachmentOffset(clean, properties);
  if (referenceOffset) {
    return { bottomOnly: false, validBaseBlocks: null, phase: referenceOffset[1] === 1 ? 100 : 0, referenceOffset };
  }
  if (/(^|_)chain$/.test(clean) || (clean === 'lantern' && String(properties?.hanging) === 'true') ||
      (clean === 'soul_lantern' && String(properties?.hanging) === 'true')) {
    return { bottomOnly: false, validBaseBlocks: null, phase: 100 };
  }
  if (clean === 'sugar_cane') {
    return { bottomOnly: true, validBaseBlocks: SUGAR_CANE_SUBSTRATES, phase: 92 };
  }
  if (clean === 'nether_wart') return { bottomOnly: true, validBaseBlocks: new Set(['soul_sand']), phase: 92 };
  // Java pots are stable without a floor. A real click reference is still
  // required by placement; this also permits hanging decorative pots and
  // removal of an owned temporary click support without destroying the pot.
  if (clean.startsWith('potted_') || clean === 'flower_pot') {
    return { bottomOnly: false, validBaseBlocks: null, phase: 92 };
  }
  if (/_banner$|_coral_fan$/.test(clean)) {
    return { bottomOnly: true, validBaseBlocks: null, phase: 92 };
  }
  if (clean === 'cactus') {
    return { bottomOnly: true, validBaseBlocks: CACTUS_SUBSTRATES, phase: 92 };
  }
  if (clean === 'bamboo' || clean === 'bamboo_sapling') {
    return { bottomOnly: true, validBaseBlocks: BAMBOO_SUBSTRATES, phase: 92 };
  }
  if (CROP_BLOCKS.has(clean)) {
    return { bottomOnly: true, validBaseBlocks: new Set(['farmland']), phase: 94 };
  }
  if (PLANT_BLOCKS.has(clean) || clean.endsWith('_sapling')) {
    return { bottomOnly: true, validBaseBlocks: DIRT_SUBSTRATES, phase: 92 };
  }
  if (
    FLOOR_ONLY_FIXTURES.has(clean) ||
    (clean.endsWith('_sign') && !clean.includes('_wall_') && !clean.endsWith('_hanging_sign')) ||
    clean.endsWith('_door') ||
    clean.endsWith('_bed') ||
    clean.endsWith('_carpet') ||
    clean.endsWith('_pressure_plate') ||
    ((clean === 'lantern' || clean === 'soul_lantern') && String(properties?.hanging) !== 'true')
  ) {
    return { bottomOnly: true, validBaseBlocks: null, phase: 90 };
  }
  return { bottomOnly: false, validBaseBlocks: null, phase: 0 };
}

function freeze(value) {
  if (value && typeof value === 'object') { Object.values(value).forEach(freeze); Object.freeze(value); }
  return value;
}

/** A versioned, immutable description. Caller/world permissions stay outside it. */
function resolveBlockContract(step, { registry = null, version = null, partner = null } = {}) {
  const raw = String(step?.block || step?.rawBlockState || '').replace(/^minecraft:/, '');
  const block = raw.split('[')[0].toLowerCase();
  const state = String(step?.rawBlockState || raw).match(/\[([^\]]+)\]/)?.[1];
  const properties = { ...(state ? Object.fromEntries(state.split(',').map(p => p.split('='))) : {}), ...(step?.properties || {}) };
  const click = clickConstraint(block, properties, partner);
  const baseBlocks = click.validBaseBlocks ? [...click.validBaseBlocks] : null;
  const attached = click.referenceOffset && (requiresPermanentSupport(block, properties) || block.endsWith('_hanging_sign'));
  const offset = attached ? [...click.referenceOffset] : click.bottomOnly ? [0,-1,0] : null;
  const kind = attached ? 'attachment' : baseBlocks ? 'substrate' : offset ? 'floor' : 'none';
  const classified = { exact: {}, neighbor: {}, interaction: {}, growth: {} };
  for (const [key,value] of Object.entries(properties)) {
    const family = isNeighborProperty(block,key) ? 'neighbor' : isDeferredInteraction(block,key) ? 'interaction' : key === 'age' ? 'growth' : 'exact';
    classified[family][key] = value;
  }
  const known = !block ? false : registry ? Boolean(registry.blocksByName?.[block]) : null;
  return freeze({ schemaVersion: 1, minecraftVersion: version, block, properties, known,
    placement: { bottomOnly: click.bottomOnly, baseBlocks, referenceOffset: click.referenceOffset ? [...click.referenceOffset] : null, phase: click.phase },
    support: { kind, offset, baseBlocks },
    temporarySupport: { allowed: kind === 'none' && known !== false && !['air','cave_air','void_air','water','lava'].includes(block) },
    states: classified,
    repair: { replacementSupported: canRepairPlacedState({ block }), permissionsRequired: true,
      preserveData: /(?:chest|barrel|furnace|smoker|hopper|dispenser|dropper|brewing_stand|lectern|chiseled_bookshelf|crafter|jukebox|beehive|bee_nest|shulker_box|decorated_pot|_sign|_bed)$/.test(block) },
  });
}

function evaluateBlockSupport(contract, target, blockAt) {
  const rule = contract.support;
  if (!rule.offset) return { ok: true };
  const position = target.offset(...rule.offset), block = blockAt(position);
  const supported = rule.baseBlocks ? rule.baseBlocks.includes(block?.name) :
    isUsableReference(block) || isSignChainReference(block, contract.block, contract.properties) || isBannerReference(block, contract.block);
  if (supported) return { ok: true };
  return { ok: false, errorCode: 'FIXTURE_SUPPORT_MISSING', dependency: { kind: rule.kind, position, baseBlocks: rule.baseBlocks },
    reason: `${contract.block} at (${target.x},${target.y},${target.z}) requires ${rule.baseBlocks ? `a valid substrate (${rule.baseBlocks.join(', ')})` : 'permanent support'} at (${position.x},${position.y},${position.z}). Finish that support before placing this block.` };
}

module.exports = { resolveBlockContract, evaluateBlockSupport };

