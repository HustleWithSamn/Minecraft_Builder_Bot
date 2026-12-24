'use strict';
const { parseProperties } = require('./schematic-library');
const { blockStateToSurvivalItem } = require('./skill-adapter');
const { canRepairPlacedState, attachmentOffset, isNeighborProperty } = require('./state-policy');

const MANUAL = new Set(['water', 'lava', 'bubble_column', 'kelp', 'kelp_plant', 'nether_portal', 'fire', 'soul_fire']);
// These families have placement-contract regression coverage. This is explicitly
// not a claim that a remote server or a complete redstone machine was tested.
function contractFamily(name) {
  if (['smooth_stone', 'stone', 'glass', 'soul_sand', 'bookshelf','enchanting_table','deepslate_tiles','cracked_deepslate_tiles','crafting_table','glowstone','grass_block','andesite','polished_andesite','cobblestone','stone_bricks'].includes(name)||/_(planks|wool|concrete)$/.test(name)) return 'solid';
  if (name === 'hopper') return 'hopper';
  if (['chest', 'trapped_chest'].includes(name)) return 'paired-chest';
  if (['campfire', 'soul_campfire'].includes(name)) return 'campfire';
  if (name.endsWith('_wall_sign')) return 'wall-sign';
  if (name.endsWith('_stairs')) return 'stairs';
  if (name.endsWith('_slab')) return 'slab';
  if (name.endsWith('_fence_gate')) return 'fence-gate';
  if (name.endsWith('_wall')) return 'wall';
  if (name.endsWith('_bed')) return 'bed';
  if (name.endsWith('_trapdoor')) return 'trapdoor';
  if (name.endsWith('_door')) return 'door';
  if (/(?:_log|_wood|_stem|_hyphae|_pillar)$/.test(name)||['iron_chain','hay_block'].includes(name)) return 'axis';
  if (['lantern','soul_lantern'].includes(name)) return 'lantern';
  if (name.endsWith('_fence')) return 'fence';
  if (name.endsWith('_hanging_sign')) return 'hanging-sign';
  if (name.endsWith('_banner')) return 'banner';
  if (name.endsWith('_carpet')||name.endsWith('_coral_fan')||['brewing_stand','ladder'].includes(name)) return 'fixture';
  if (['barrel','ender_chest','chiseled_bookshelf','stonecutter','lectern','furnace','smoker','blast_furnace','anvil','chipped_anvil','damaged_anvil'].includes(name)) return 'directional';
  if (name === 'flower_pot') return 'fixture';
  if (name.endsWith('_button') || name === 'grindstone' || name === 'lever') return 'attached-fixture';
  if (name === 'candle' || name.endsWith('_candle')) return 'candle';
  if (name==='composter') return 'empty-composter';
  if (['nether_wart','wheat','carrots','potatoes','beetroots','sweet_berry_bush'].includes(name)) return 'crop-growth';
  if (['farmland','dirt_path'].includes(name)) return 'soil-config';
  if (name === 'iron_bars' || name.endsWith('_glass_pane')) return 'pane';
  if (name.endsWith('_leaves')) return 'leaves';
  if (['cake','cobweb','short_grass','fern','azure_bluet','allium','lily_of_the_valley'].includes(name)) return 'fixture';
  if (name.startsWith('potted_')||['water_cauldron','lava_cauldron','powder_snow_cauldron'].includes(name)) return 'composite';
  if (name.endsWith('_copper_golem_statue')||name==='copper_golem_statue') return 'statue';
  return null;
}

function auditBlueprint(blueprint, version = '26.1') {
  const mc = require('minecraft-data')(version);
  if (!mc) throw new Error(`Unsupported version ${version}`);
  const groups = new Map();
  for (const cell of blueprint.blocks) {
    if (!groups.has(cell.block)) groups.set(cell.block, { block: cell.block, count: 0, states: new Map() });
    const group = groups.get(cell.block), properties = cell.properties || parseProperties(cell.rawBlockState);
    group.count++;
    const key = JSON.stringify(Object.fromEntries(Object.entries(properties).sort()));
    group.states.set(key, properties);
  }
  const entries = [...groups.values()].map(group => {
    const def = mc.blocksByName[group.block];
    const states = [...group.states.values()];
    const errors = new Set(), notes = new Set();
    for (const props of states) {
      for (const [key, value] of Object.entries(props)) {
        const state = def?.states?.find(s => s.name === key);
        const values = state?.type === 'bool' ? ['true', 'false'] : state?.values?.map(String);
        if (!state || (values?.length && !values.includes(String(value)))) errors.add(`Invalid state ${key}=${value}`);
        if (isNeighborProperty(group.block, key)) notes.add('Neighbor states are deferred for placement, then verified exactly.');
        if ((key === 'waterlogged' && String(value) === 'true') || ['note', 'delay', 'age', 'candles', 'rotation', 'has_book', 'extended'].includes(key)) notes.add('Non-default configuration may need additional interactions or manual setup.');
        if (['powered', 'power', 'enabled', 'locked', 'lit', 'occupied', 'signal_fire'].includes(key)) notes.add('Runtime state depends on world/server conditions and is verified, not forced.');
      }
      const item = blockStateToSurvivalItem(group.block, props);
      if (!MANUAL.has(group.block) && !item.skipPlacement && !mc.itemsByName[item.item]) errors.add(`No creative inventory item ${item.item}`);
      for(const name of Object.keys(require('./placement-configuration').extraMaterials(group.block,props)))if(!mc.itemsByName[name])errors.add(`No configuration item ${name}`);
      if(group.block==='water_cauldron'&&Number(props.level||3)!==3)errors.add('Partial cauldron fill requires an explicit water-potion adapter.');
    }
    if (!def) errors.add('Unknown block');
    if (/^potted_|cauldron|piston_head/.test(group.block)) notes.add('Composite or derived block: ordinary item placement is insufficient.');
    const family = contractFamily(group.block);
    return { block: group.block, count: group.count, stateVariants: states, catalogErrors: [...errors],
      placement: MANUAL.has(group.block) ? 'manual-setup' : family ? 'contract-covered; live-unverified' : 'live-unverified',
      contractFamily: family, resumeRepair: canRepairPlacedState({ block: group.block }) ? 'same-type state repair' : 'preserve/configure/verify',
      attachmentOffsets: states.map(p => attachmentOffset(group.block, p)).filter(Boolean), notes: [...notes] };
  });
  return { filename: blueprint.name, version, dimensions: blueprint.dimensions, blockCount: blueprint.blocks.length,
    blockTypes: entries.length, stateVariants: entries.reduce((n, e) => n + e.stateVariants.length, 0),
    catalogErrors: entries.flatMap(e => e.catalogErrors.map(error => ({ block: e.block, error }))),
    setupRequirements: (blueprint.setupManifest || []).filter(e => e.status === 'pending').length,
    liveVerified: false, entries };
}
function auditSummary(audit) {
  return { blockTypes: audit.blockTypes, stateVariants: audit.stateVariants, catalogErrors: audit.catalogErrors,
    manualBlockTypes: audit.entries.filter(e => e.placement === 'manual-setup').map(e => e.block),
    unverifiedBlockTypes: audit.entries.filter(e => !e.contractFamily && e.placement !== 'manual-setup').map(e => e.block),
    liveVerified: false };
}
module.exports = { auditBlueprint, auditSummary, contractFamily };
