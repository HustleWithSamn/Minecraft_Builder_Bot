'use strict';

// Shared placement/resume semantics. Neighbor states are deferred only during
// construction; final schematic verification remains exact.
function isNeighborProperty(block, key) {
  if (block.endsWith('_stairs')) return key === 'shape';
  if (['chest', 'trapped_chest'].includes(block)) return key === 'type';
  if (block.endsWith('_fence_gate')) return key === 'in_wall';
  if (/(?:_fence|_pane|_wall)$/.test(block) || block === 'iron_bars') return ['north', 'south', 'east', 'west', 'up'].includes(key);
  return false;
}

function isDeferredInteraction(block, key) { return block.endsWith('_fence_gate') && key === 'open'; }
function isUsableReference(block) {
  return block?.boundingBox === 'block' && (!Array.isArray(block.shapes) || block.shapes.length > 0);
}
function requiresPermanentSupport(block, props = {}) {
  return /(?:_sign|_wall_torch|_wall_banner|_wall_fan|_button)$/.test(block || '') ||
    ['wall_torch', 'ladder', 'lever'].includes(block) ||
    (['lantern', 'soul_lantern'].includes(block) && String(props.hanging) === 'true');
}
function isSignChainReference(reference, targetBlock, props = {}) {
  return targetBlock?.endsWith('_wall_sign') && reference?.name?.endsWith('_wall_sign') &&
    reference.getProperties?.()?.facing === props.facing;
}
function signClickOffset(facing) {
  return { north: [0.5,0.53125,0.875], south: [0.5,0.53125,0.125], east: [0.125,0.53125,0.5], west: [0.875,0.53125,0.5] }[facing];
}

function canRepairPlacedState(step) {
  // Storage, sign text and multi-block beds/doors must not be blindly destroyed.
  return ['hopper', 'campfire', 'soul_campfire'].includes(step.block) ||
    /_(?:stairs|slab|trapdoor|fence_gate|log|wood|stem|hyphae|pillar|glazed_terracotta)$/.test(step.block);
}

function attachmentOffset(block, properties = {}) {
  if (block === 'hopper') return { down: [0, -1, 0], east: [1, 0, 0], west: [-1, 0, 0], north: [0, 0, -1], south: [0, 0, 1] }[properties.facing];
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

module.exports = { isNeighborProperty, isDeferredInteraction, isUsableReference, requiresPermanentSupport, isSignChainReference, signClickOffset, canRepairPlacedState, attachmentOffset, chestPartnerOffset };
