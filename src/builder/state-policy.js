'use strict';

// Shared placement/resume semantics. Neighbor states are deferred only during
// construction; final schematic verification remains exact.
function isNeighborProperty(block, key) {
  if (block.endsWith('_stairs')) return key === 'shape';
  if (['chest', 'trapped_chest'].includes(block)) return key === 'type';
  if (block.endsWith('_fence_gate')) return key === 'in_wall' || key === 'powered';
  if (/(?:_fence|_pane|_wall)$/.test(block) || block === 'iron_bars') return ['north', 'south', 'east', 'west', 'up'].includes(key);
  if (block.endsWith('_leaves')) return key === 'distance';
  if (['grass_block', 'podzol', 'mycelium'].includes(block)) return key === 'snowy';
  if (['campfire', 'soul_campfire'].includes(block)) return key === 'signal_fire';
  if (block === 'farmland') return key === 'moisture';
  if (/(?:_door|_trapdoor|_button)$/.test(block) || block === 'lectern') return key === 'powered';
  return false;
}

function isDeferredInteraction(block, key) {
  return (block.endsWith('_fence_gate') && key === 'open') ||
    key === 'waterlogged' ||
    (block === 'lectern' && key === 'has_book') ||
    (block === 'brewing_stand' && ['has_bottle_0', 'has_bottle_1', 'has_bottle_2'].includes(key));
}
function isUsableReference(block) {
  return block?.boundingBox === 'block' && (!Array.isArray(block.shapes) || block.shapes.length > 0);
}
function requiresPermanentSupport(block, props = {}) {
  return /(?:_sign|_wall_torch|_wall_banner|_wall_fan|_button)$/.test(block || '') ||
    ['wall_torch', 'ladder', 'lever'].includes(block) ||
    (block === 'grindstone' && ['wall', 'ceiling'].includes(props.face)) ||
    (['lantern', 'soul_lantern'].includes(block) && String(props.hanging) === 'true');
}
function isSignChainReference(reference, targetBlock, props = {}) {
  return targetBlock?.endsWith('_wall_sign') && reference?.name?.endsWith('_wall_sign') &&
    reference.getProperties?.()?.facing === props.facing;
}
function isBannerReference(reference,targetBlock){
  return /_banner$/.test(targetBlock||'')&&!targetBlock.includes('_wall_')&&
    /_banner$/.test(reference?.name||'')&&!reference.name.includes('_wall_');
}

// Direction points from the destination toward its reference block.
function legalReferenceDirection(block, props = {}, dir) {
  props = props || {};
  if (['x', 'y', 'z'].includes(props.axis) && !dir[props.axis]) return false;
  if (block?.endsWith('_trapdoor') && !dir.y && props.facing) {
    const required = { north: [0,0,1], south: [0,0,-1], east: [-1,0,0], west: [1,0,0] }[props.facing];
    if (required && (dir.x !== required[0] || dir.z !== required[2])) return false;
  }
  return true;
}
function signClickOffset(facing) {
  return { north: [0.5,0.53125,0.875], south: [0.5,0.53125,0.125], east: [0.125,0.53125,0.5], west: [0.875,0.53125,0.5] }[facing];
}

function canRepairPlacedState(step) {
  // Storage, sign text and multi-block beds/doors must not be blindly destroyed.
  return ['hopper', 'campfire', 'soul_campfire', 'anvil', 'chipped_anvil', 'damaged_anvil'].includes(step.block) ||
    /_(?:stairs|slab|trapdoor|fence_gate|log|wood|stem|hyphae|pillar|glazed_terracotta)$/.test(step.block);
}

function canRepairOpenState(step, actual) {
  if(!actual||actual.name!==step?.block||!/(?:_door|_trapdoor|_fence_gate)$/.test(step.block)||/^iron_(?:door|trapdoor)$/.test(step.block))return false;
  const body=String(step.rawBlockState||'').match(/\[([^\]]+)\]/)?.[1];
  const expected=step.properties||(body?Object.fromEntries(body.split(',').map(pair=>pair.split('='))):{});
  const found=actual.getProperties?.()||{};
  return expected.open!==undefined&&String(found.open)!==String(expected.open)&&
    Object.entries(expected).every(([key,value])=>key==='open'||isNeighborProperty(step.block,key)||String(found[key])===String(value));
}

function canRepairWaterloggedState(step, actual) {
  if (!actual || actual.name !== step?.block) return false;
  const body = String(step.rawBlockState || '').match(/\[([^\]]+)\]/)?.[1];
  const expected = step.properties || (body ? Object.fromEntries(body.split(',').map(pair => pair.split('='))) : {});
  const found = actual.getProperties?.() || {};
  return String(expected.waterlogged) === 'true' &&
    String(found.waterlogged) !== 'true' &&
    Object.entries(expected).every(([key, value]) => key === 'waterlogged' || isNeighborProperty(step.block, key) || String(found[key]) === String(value));
}

function attachmentOffset(block, properties = {}) {
  if ((['lantern', 'soul_lantern'].includes(block) && String(properties.hanging) === 'true') ||
      (block.endsWith('_hanging_sign') && !block.endsWith('_wall_hanging_sign'))) return [0,1,0];
  if (block === 'hopper') return { down: [0, -1, 0], east: [1, 0, 0], west: [-1, 0, 0], north: [0, 0, -1], south: [0, 0, 1] }[properties.facing];
  if (block?.endsWith('_button') || block === 'grindstone' || block === 'lever') {
    if (properties.face === 'wall') return { east: [-1, 0, 0], west: [1, 0, 0], north: [0, 0, 1], south: [0, 0, -1] }[properties.facing];
    if (properties.face === 'ceiling') return [0, 1, 0];
    if (properties.face === 'floor') return [0, -1, 0];
  }
  if (/(?:_wall_sign|_wall_torch|_wall_banner)$/.test(block) || ['wall_torch', 'ladder'].includes(block)) {
    return { east: [-1, 0, 0], west: [1, 0, 0], north: [0, 0, 1], south: [0, 0, -1] }[properties.facing];
  }
  return null;
}

function chestPartnerOffset(block, properties = {}) {
  if (!['chest', 'trapped_chest'].includes(block) || !['left', 'right'].includes(properties.type)) return null;
  const clockwise = { north: [1,0,0], east: [0,0,1], south: [-1,0,0], west: [0,0,-1] }[properties.facing];
  return clockwise && clockwise.map(n => n * (properties.type === 'left' ? 1 : -1));
}

// Vanilla Minecraft turns grass_block into dirt whenever a solid opaque block
// covers it directly above (e.g. under a chimney or wall foundation). Treating
// decayed dirt beneath opaque cover as satisfied prevents infinite dig/replace
// loops that tear open finished floors and stairs.
function isCoveredDecayedGrass(bot, pos, expected, actual = null) {
  if (!expected || expected.block !== 'grass_block') return false;
  const live = actual ?? bot?.blockAt?.(pos);
  if (!live || live.name !== 'dirt') return false;
  return hasOpaqueGrassCover(bot,pos);
}
// Snow falling on grass_block/podzol/mycelium flips snowy=true natively in Minecraft.
// Treat it as a physical weather state only when snow/snow_block is actually above it.
function isSnowCoveredSubstrate(bot, pos, expected, actual = null) {
  if (!expected || !['grass_block', 'podzol', 'mycelium'].includes(expected.block)) return false;
  const live = actual ?? bot?.blockAt?.(pos);
  if (!live || live.name !== expected.block) return false;
  const above = bot?.blockAt?.(pos.offset(0, 1, 0));
  if (!above || !['snow', 'snow_block'].includes(above.name)) return false;
  const rawProps = String(expected.rawBlockState || '').match(/\[([^\]]+)\]/)?.[1];
  const expectedProps = expected.properties || (rawProps ? Object.fromEntries(rawProps.split(',').map((p) => p.split('='))) : {});
  const actualProps = live.getProperties?.() || {};
  if (String(expectedProps.snowy) !== 'false' || String(actualProps.snowy) !== 'true') return false;
  return Object.entries(expectedProps).every(([key, value]) => key === 'snowy' || String(actualProps[key]) === String(value));
}
function hasOpaqueGrassCover(bot,pos){
  const above = bot?.blockAt?.(pos.offset(0, 1, 0));
  if (!above || ['air', 'cave_air', 'void_air', 'water', 'lava'].includes(above.name)) return false;
  if (above.boundingBox === 'empty') return false;
  if (/(?:_leaves|glass|_fence|_fence_gate|_trapdoor|_door|_bars|_pane|_wall|_carpet|_button|_pressure_plate|_sign|_banner)$/.test(above.name)) return false;
  if (['lantern', 'soul_lantern', 'torch', 'soul_torch', 'campfire', 'soul_campfire', 'flower_pot', 'iron_chain', 'ladder'].includes(above.name) || above.name.startsWith('potted_')) return false;
  return above.boundingBox === 'block' || /(?:_stairs|_slab)$/.test(above.name);
}

module.exports = { isNeighborProperty, isDeferredInteraction, isUsableReference, requiresPermanentSupport, isSignChainReference, isBannerReference, signClickOffset, canRepairPlacedState, canRepairOpenState, canRepairWaterloggedState, attachmentOffset, chestPartnerOffset, legalReferenceDirection, isCoveredDecayedGrass, isSnowCoveredSubstrate, hasOpaqueGrassCover };
