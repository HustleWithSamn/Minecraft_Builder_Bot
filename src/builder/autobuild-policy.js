'use strict';

// Adapted concepts from oDilan AutoBuild 2.0.1 (user-provided JAR):
// orderedBuildBlocks, tick budget, pauseMissing and matchesPlacedState.
// Mineflayer places through normal inventory and movement APIs.
const { Vec3 } = require('vec3');
const { goals } = require('mineflayer-pathfinder');
const { getShapeFaceCenters } = require('mineflayer-pathfinder/lib/shapes');
const { RaycastIterator } = require('prismarine-world/src/iterators');
const { normalizeMinecraftName } = require('../utils/validation');
const { chestPartnerOffset, isSignChainReference, isBannerReference, signClickOffset, legalReferenceDirection } = require('./state-policy');
const { isCreative, flyNear } = require('../bot/creative');

const CARDINAL_DIRS = [
  ['north', 0, -1],
  ['south', 0, 1],
  ['east', 1, 0],
  ['west', -1, 0],
];

const HORIZONTAL_DIRECTIONAL_EXACT = new Set([
  'chest', 'trapped_chest', 'ender_chest', 'furnace', 'blast_furnace',
  'smoker', 'barrel', 'loom', 'stonecutter', 'lectern', 'grindstone',
  'bell', 'observer', 'dispenser', 'dropper', 'piston', 'sticky_piston',
  'carved_pumpkin', 'jack_o_lantern', 'beehive', 'bee_nest', 'repeater', 'comparator',
]);

function isHorizontalDirectionalBlock(blockName) {
  const n = normalizeMinecraftName(blockName);
  if (!n) return false;
  return (
    HORIZONTAL_DIRECTIONAL_EXACT.has(n) ||
    /_(stairs|door|fence_gate|trapdoor|bed|glazed_terracotta)$/.test(n)
  );
}

const STAIR_SUPPORT_EXACT = {
  stone_brick_stairs: 'stone_bricks',
  mossy_stone_brick_stairs: 'mossy_stone_bricks',
  deepslate_brick_stairs: 'deepslate_bricks',
  deepslate_tile_stairs: 'deepslate_tiles',
  mud_brick_stairs: 'mud_bricks',
  nether_brick_stairs: 'nether_bricks',
  red_nether_brick_stairs: 'red_nether_bricks',
  polished_blackstone_brick_stairs: 'polished_blackstone_bricks',
  end_stone_brick_stairs: 'end_stone_bricks',
  quartz_stairs: 'quartz_block',
  smooth_quartz_stairs: 'smooth_quartz',
  purpur_stairs: 'purpur_block',
  prismarine_brick_stairs: 'prismarine_bricks',
  brick_stairs: 'bricks',
  bamboo_mosaic_stairs: 'bamboo_mosaic',
  resin_brick_stairs: 'resin_bricks',
};

function stairSupportBlock(stairsBlock, registry = null) {
  const clean = normalizeMinecraftName(stairsBlock);
  if (!clean.endsWith('_stairs')) return clean;
  if (STAIR_SUPPORT_EXACT[clean]) return STAIR_SUPPORT_EXACT[clean];
  const stem = clean.slice(0, -'_stairs'.length);
  const blocks = registry?.blocksByName;
  const candidates = [`${stem}_planks`, stem, `${stem}s`, `${stem}_block`];
  if (blocks) {
    for (const candidate of candidates) {
      if (blocks[candidate]) return candidate;
    }
  }
  if (/^(?:oak|spruce|birch|jungle|acacia|dark_oak|mangrove|cherry|bamboo|crimson|warped|pale_oak)$/.test(stem)) {
    return `${stem}_planks`;
  }
  return stem;
}

function readNeighborCell(bot, pos, plannedMap = null) {
  const key = `${pos.x},${pos.y},${pos.z}`;
  const planned = plannedMap?.get?.(key);
  if (planned) {
    const name = normalizeMinecraftName(planned.block);
    const empty = !name || ['air', 'cave_air', 'void_air', 'short_grass', 'tall_grass', 'snow'].includes(name);
    return { name, facing: planned.facing || null, boundingBox: empty ? 'empty' : 'block' };
  }
  const blk = bot?.blockAt?.(pos);
  if (!blk) return { name: 'air', facing: null, boundingBox: 'empty' };
  return {
    name: normalizeMinecraftName(blk.name),
    facing: blk.getProperties?.()?.facing || null,
    boundingBox: blk.boundingBox || 'empty',
  };
}

function inferDefaultFacing(bot, targetPos, blockName, plannedMap = null) {
  const clean = normalizeMinecraftName(blockName);
  if (!isHorizontalDirectionalBlock(clean) || !targetPos) return null;
  const base = targetPos.floored ? targetPos.floored() : new Vec3(Math.floor(targetPos.x), Math.floor(targetPos.y), Math.floor(targetPos.z));

  if (clean === 'chest' || clean === 'trapped_chest' || clean === 'ender_chest') {
    for (const [, dx, dz] of CARDINAL_DIRS) {
      const adj = readNeighborCell(bot, base.offset(dx, 0, dz), plannedMap);
      if (adj.name === clean && ['north', 'south', 'east', 'west'].includes(adj.facing)) {
        const frontVec = CARDINAL_DIRS.find(([d]) => d === adj.facing);
        if (frontVec) {
          const front = readNeighborCell(bot, base.offset(frontVec[1], 0, frontVec[2]), plannedMap);
          if (front.boundingBox !== 'block') return adj.facing;
        }
      }
    }
  }

  const botPos = bot?.entity?.position;
  let bestDir = 'south';
  let bestScore = -Infinity;

  for (const [dir, dx, dz] of CARDINAL_DIRS) {
    const front = readNeighborCell(bot, base.offset(dx, 0, dz), plannedMap);
    const frontHead = readNeighborCell(bot, base.offset(dx, 1, dz), plannedMap);
    const back = readNeighborCell(bot, base.offset(-dx, 0, -dz), plannedMap);

    let score = 0;
    if (front.boundingBox === 'block') score -= 10;
    else if (frontHead.boundingBox === 'block') score -= 4;
    else score += 6;

    if (back.boundingBox === 'block' && back.name !== clean) score += 4;

    if (clean === 'chest' || clean === 'trapped_chest' || clean === 'furnace' || clean === 'blast_furnace' || clean === 'smoker') {
      const sideA = readNeighborCell(bot, base.offset(dz, 0, dx), plannedMap);
      const sideB = readNeighborCell(bot, base.offset(-dz, 0, -dx), plannedMap);
      if (sideA.name === clean || sideB.name === clean) score += 1.5;
    }

    if (botPos) {
      const toBotX = botPos.x - (base.x + 0.5);
      const toBotZ = botPos.z - (base.z + 0.5);
      const len = Math.hypot(toBotX, toBotZ) || 1;
      score += ((toBotX / len) * dx + (toBotZ / len) * dz) * 0.5;
    }

    if (score > bestScore) {
      bestScore = score;
      bestDir = dir;
    }
  }
  return bestDir;
}

const INTERACTIVE_BLOCKS = new Set([
  'chest', 'trapped_chest', 'ender_chest', 'barrel', 'furnace', 'blast_furnace',
  'smoker', 'crafting_table', 'lever', 'anvil', 'chipped_anvil', 'damaged_anvil',
  'hopper', 'dispenser', 'dropper', 'repeater', 'comparator', 'daylight_detector',
  'note_block', 'campfire', 'soul_campfire', 'bell', 'lectern', 'enchanting_table',
  'stonecutter', 'cartography_table', 'fletching_table', 'grindstone', 'loom',
  'smithing_table', 'beacon', 'jukebox', 'respawn_anchor', 'shulker_box',
  'chiseled_bookshelf', 'crafter',
]);

function isInteractiveBlock(blockName) {
  const clean = String(blockName || '').replace(/^minecraft:/, '').replace(/\[.*\]$/, '').toLowerCase();
  if (!clean) return false;
  if (INTERACTIVE_BLOCKS.has(clean)) return true;
  return (
    clean.endsWith('_door') ||
    clean.endsWith('_trapdoor') ||
    clean.endsWith('_fence_gate') ||
    clean.endsWith('_button') ||
    clean.endsWith('_sign') ||
    clean.endsWith('_copper_golem_statue') || clean === 'copper_golem_statue' || /cauldron$/.test(clean) || clean === 'flower_pot' ||
    clean.endsWith('_bed') ||
    clean.endsWith('_shulker_box')
  );
}

async function placeBlockSafely(bot, reference, face, { options = null, usePlaceOptions = false, waitForBlockUpdate = true } = {}) {
  if (waitForBlockUpdate) return require('../planning/construction-action-context').performBlockAction(bot,'place',reference.position.plus(face),
    { block: bot.heldItem?.name || '' }, () => placeBlockSafelyInner(bot,reference,face,{options,usePlaceOptions,waitForBlockUpdate}));
  return placeBlockSafelyInner(bot,reference,face,{options,usePlaceOptions,waitForBlockUpdate});
}
async function placeBlockSafelyInner(bot, reference, face, { options = null, usePlaceOptions = false, waitForBlockUpdate = true } = {}) {
  const needsSneak = isInteractiveBlock(reference?.name) && typeof bot?.setControlState === 'function';
  if (needsSneak) {
    try {
      bot.setControlState('sneak', true);
    } catch (_e) {
      // Ignore if mock doesn't support control state
    }
  }
  try {
    if (!waitForBlockUpdate) {
      if (typeof bot._genericPlace !== 'function') throw Object.assign(new Error('Native item-on-block interaction is unavailable.'), { code: 'SETUP_API_UNAVAILABLE' });
      await bot._genericPlace(reference, face, options || { swingArm: 'right' });
    } else if ((usePlaceOptions || typeof bot.placeBlock !== 'function') && bot._placeBlockWithOptions) {
      await bot._placeBlockWithOptions(reference, face, options || { swingArm: 'right' });
    } else {
      await bot.placeBlock(reference, face);
    }
  } finally {
    if (needsSneak) {
      try {
        bot.setControlState('sneak', false);
      } catch (_e) {
        // Ignore cleanup failure
      }
    }
  }
}

// Compatibility adapter: existing callers consume the shared contract.
function getSupportConstraint(blockName, properties = {}, bot = null, target = null) {
  const { resolveBlockContract } = require('./block-contract');
  const contract = resolveBlockContract({ block: blockName, properties });
  const offset = chestPartnerOffset(contract.block, contract.properties);
  const partner = bot && target && offset ? bot.blockAt(target.offset(...offset)) : null;
  const { placement } = partner ? resolveBlockContract({ block: blockName, properties }, { partner }) : contract;
  return { bottomOnly: placement.bottomOnly, validBaseBlocks: placement.baseBlocks ? new Set(placement.baseBlocks) : null,
    phase: placement.phase, ...(placement.referenceOffset ? { referenceOffset: [...placement.referenceOffset] } : {}) };
}

// Offsets point from the destination to the support. Mineflayer clicks the
// opposite face. Restrict supports before pathfinding so the goal and click agree.
function referenceClickPoints(reference, face, props = {}, targetBlock = null) {
  const half = props?.half || props?.type;
  if(targetBlock?.endsWith('_slab')&&reference.name===targetBlock){
    const type=reference.getProperties?.().type;
    if(type==='bottom'&&face.y>0||type==='top'&&face.y<0)return[];
  }
  const shapes = isBannerReference(reference,targetBlock)?[[0.25,0,0.25,0.75,1,0.75]]:
    reference.shapes || (reference.boundingBox === 'block' ? [[0,0,0,1,1,1]] : []);
  // A top trapdoor only occupies y=.8125..1. A fixed .75 click aims into air.
  // Filter horizontal clicks to the requested half of the actual collision
  // shape; vertical clicks determine the destination half by their direction.
  return shapes.flatMap(shape=>{
    const point=getShapeFaceCenters([shape],face)[0];
    if(!face.y&&['top','bottom'].includes(half)){
      const low=half==='top'?Math.max(shape[1],0.5):shape[1];
      const high=half==='bottom'?Math.min(shape[4],0.5):shape[4];
      if(high-low<=0.001)return[];
      point.y=(low+high)/2;
    }
    return[point];
  });
}

function interactionGoal(bot,target){
  if(!bot.world?.raycast)return null;
  const goal=new goals.GoalNear(target.x,target.y,target.z,3);
  goal.getFaceAndRef=eye=>{
    const live=bot.blockAt(target);if(!live)return null;
    // Crops have selection geometry but no collision boxes in minecraft-data.
    // Aim at the actual plant cell and require a clear ray up to that point;
    // never invent an adjacent solid block or treat air as an interactable crop.
    if((['wheat','carrots','potatoes','beetroots','nether_wart','sweet_berry_bush'].includes(live.name)||live.name.endsWith('_fence_gate'))&&!live.shapes?.length){
      const to=target.offset(.5,live.name.endsWith('_fence_gate')?.5:.35,.5),delta=to.minus(eye),distance=delta.norm();
      if(distance>3.9||distance<.01)return null;
      const hit=bot.world.raycast(eye,delta.scaled(1/distance),distance-.01);
      return !hit||hit.position?.equals(target)?{face:new Vec3(0,1,0),to,ref:target}:null;
    }
    const points=[new Vec3(0,1,0),new Vec3(0,-1,0),new Vec3(1,0,0),new Vec3(-1,0,0),new Vec3(0,0,1),new Vec3(0,0,-1)]
      .flatMap(face=>referenceClickPoints(live,face).filter(delta=>[delta.x,delta.y,delta.z].every(v=>v>=0&&v<=1))
        .map(delta=>({face,to:target.plus(delta),ref:target})));
    points.sort((a,b)=>eye.distanceSquared(a.to)-eye.distanceSquared(b.to));
    return points.find(p=>{const delta=p.to.minus(eye),distance=delta.norm();if(distance>3.9||distance<0.01)return false;
      const hit=bot.world.raycast(eye,delta.scaled(1/distance),distance+0.001);return hit?.position?.equals(target);})||null;
  };
  goal.isEnd=node=>Boolean(goal.getFaceAndRef(node.offset(0.5,1.62,0.5)));
  return goal;
}

function placementGoal(bot, target, props, block) {
  const half = props.half || props.type;
  const support = getSupportConstraint(block, props, bot, target);
  if (support.referenceOffset) {
    const offset = new Vec3(...support.referenceOffset), ref = target.plus(offset), reference = bot.blockAt(ref);
    if (isSignChainReference(reference, block, props)) {
      const to = ref.offset(...signClickOffset(props.facing));
      const goal = new goals.GoalNear(target.x, target.y, target.z, 2);
      goal.getFaceAndRef = eye => {
        const delta=to.minus(eye),distance=delta.norm();
        if (distance>3.9 || distance<0.01) return null;
        const obstruction=bot.world?.raycast?.(eye,delta.scaled(1/distance),distance-0.01);
        if (obstruction?.position && !obstruction.position.equals(ref)) return null;
        return { face:offset, to, ref };
      };
      return goal;
    }
  }
  if (!bot.world?.getBlock || !bot.world.raycast) return null;
  const faces = [new Vec3(0,-1,0), new Vec3(0,1,0), new Vec3(1,0,0),
    new Vec3(-1,0,0), new Vec3(0,0,1), new Vec3(0,0,-1)].filter(dir => {
    const reference=bot.blockAt(target.plus(dir));
    if(reference&&!referenceClickPoints(reference,dir.scaled(-1),props,block).length)return false;
    if (!legalReferenceDirection(block, props, dir)) return false;
    if (support.referenceOffset) return dir.equals(new Vec3(...support.referenceOffset));
    if (support.bottomOnly || block.endsWith('_door') || block.endsWith('_bed')) return dir.y === -1;
    if (props.axis && /_(log|wood|stem|hyphae|pillar)$/.test(block)) return !!dir[props.axis];
    if (half === 'top' && dir.y < 0) return false;
    if (half === 'bottom' && dir.y > 0) return false;
    return true;
  });
  const goal = new goals.GoalPlaceBlock(target, bot.world, { faces, range: 4.5, LOS: true });
  if (half === 'top' || half === 'bottom' || faces.some(dir=>isBannerReference(bot.blockAt(target.plus(dir)),block))) {
    goal.facesPos = faces.flatMap(dir => {
      const ref = target.plus(dir), reference = bot.blockAt(ref);
      return reference ? referenceClickPoints(reference,dir.scaled(-1),props,block).map(delta=>[dir,ref.plus(delta),ref]) : [];
    });
  }
  const nativeFace=goal.getFaceAndRef.bind(goal);
  goal.getFaceAndRef=eye=>{
    const ordinary=nativeFace(eye);if(ordinary)return ordinary;
    for(const [face,to,ref]of goal.facesPos){
      const reference=bot.blockAt(ref);
      const outline=isBannerReference(reference,block);
      const protruding=to.y-ref.y>1.001||to.y-ref.y<0;
      if(!outline&&!protruding)continue;
      const delta=to.minus(eye),distance=delta.norm();
      if(distance>3.9||distance<0.01||eye.minus(to).dot(face.scaled(-1))<=0)continue;
      const obstruction=bot.world.raycast(eye,delta.scaled(1/distance),Math.max(0,distance-0.01));
      if(obstruction?.position&&!obstruction.position.equals(ref))continue;
      const trace=new RaycastIterator(eye,delta.scaled(1/distance),distance-0.01);
      let at=eye.floored(),clear=true;
      while(at){
        if(!bot.blockAt(new Vec3(at.x,at.y,at.z))){clear=false;break;}
        const below=bot.blockAt(new Vec3(at.x,at.y-1,at.z));
        if(below&&!below.position.equals(ref)&&below.shapes?.some(shape=>shape[4]>1)){
          const hit=trace.intersect(below.shapes,below.position);
          if(hit&&eye.distanceTo(hit.pos)<distance-0.01){clear=false;break;}
        }
        at=trace.next();
      }
      if(!clear)continue;
      return{face,to,ref};
    }
    return null;
  };
  return goal;
}

function visibleReference(bot, goal, blockName = null, properties = {}) {
  const eye = bot.entity.position.offset(0, bot.entity.eyeHeight ?? 1.62, 0);
  const hit = goal.getFaceAndRef(eye);
  if (!hit) return null;
  const referenceBlock = bot.blockAt(hit.ref);
  if (!referenceBlock) return null;
  const support = getSupportConstraint(blockName, properties);
  if (support.validBaseBlocks) {
    if (hit.face.y !== -1) return null;
    const baseName = String(referenceBlock.name || '').replace(/^minecraft:/, '').toLowerCase();
    if (!support.validBaseBlocks.has(baseName)) return null;
  } else if (referenceBlock.boundingBox === 'empty' && !isSignChainReference(referenceBlock, blockName, properties) && !isBannerReference(referenceBlock,blockName)) {
    return null;
  }
  return { referenceBlock, faceVector: hit.face.scaled(-1), delta: hit.to.minus(hit.ref) };
}

function orderBuildBlocks(blocks) {
  return [...blocks].sort((a, b) => {
    const late = s => s.phase || getSupportConstraint(s.block, s.properties).phase || 0;
    return late(a) - late(b) || a.dy - b.dy || a.dz - b.dz ||
      ((a.dz & 1) ? b.dx - a.dx : a.dx - b.dx);
  });
}

function sleep(ms, signal) {
  if (ms <= 0 || signal?.aborted) return Promise.resolve();
  return new Promise(resolve => {
    const done = () => { clearTimeout(timer); signal?.removeEventListener('abort', done); resolve(); };
    const timer = setTimeout(done, ms);
    signal?.addEventListener('abort', done, { once: true });
  });
}

async function placeWithState(bot, reference, face, step, properties = {}, deltaOrOptions = null, placementOptions = {}) {
  const expected={block:step.block,properties:{...parseBlockProps(step),...(properties||{})}};
  return require('../planning/construction-action-context').performBlockAction(bot,'place',reference.position.plus(face),expected,
    () => placeWithStateInner(bot,reference,face,step,properties,deltaOrOptions,placementOptions));
}
async function placeWithStateInner(bot, reference, face, step, properties = {}, deltaOrOptions = null, placementOptions = {}) {
  const delta = deltaOrOptions && Number.isFinite(deltaOrOptions.x) && Number.isFinite(deltaOrOptions.y)
    ? deltaOrOptions : null;
  const abortSignal = delta ? placementOptions.abortSignal : deltaOrOptions?.abortSignal || placementOptions.abortSignal;
  const props = properties && typeof properties === 'object' ? properties : parseBlockProps(step);
  const options = { swingArm: 'right' };
  const half = props.half || props.type;
  if (delta) {
    options.delta = delta;
  } else if ((half === 'top' || half === 'bottom') && face && face.y === 0) {
    options.delta = referenceClickPoints(reference,face,props,step?.block)[0];
    if (!options.delta) throw Object.assign(new Error('Reference has no clickable surface in the requested half.'), { code: 'NO_REFERENCE_BLOCK' });
  }
  const facing = props.facing;
  const blockName = String(step?.block || '');
  if (blockName.endsWith('_door') && ['left','right'].includes(props.hinge)) {
    const left = { north: [-1,0], south: [1,0], east: [0,-1], west: [0,1] }[facing];
    if (left) {
      const side = props.hinge === 'left' ? 0.3 : -0.3;
      options.delta = new Vec3(0.5 + left[0]*side, 1, 0.5 + left[1]*side);
    }
  }
  if (props.rotation !== undefined && bot.look) {
    // Standing signs/banners face opposite the player's direction.
    const rotation = Number(props.rotation), yaw = Math.PI - ((rotation*22.5-180)*Math.PI/180);
    await bot.look(yaw, 0, true);options.forceLook='ignore';
  }
  if (facing && bot.look) {
    if (facing === 'up' || facing === 'down') {
      const yaw = bot.entity?.yaw ?? 0;
      const pitch = facing === 'up' ? -Math.PI / 2 : Math.PI / 2;
      await bot.look(yaw, pitch, true);
      options.forceLook = 'ignore';
    } else if (['north', 'south', 'east', 'west'].includes(facing)) {
      // Vanilla stairs, doors, fence gates, and beds align with look direction.
      // Anvils rotate 90 deg clockwise from player look direction (so look counter-clockwise).
      // Most functional/orientable blocks (furnaces, chests, dispensers, observers, trapdoors) face toward the player.
      const isAnvil = ['anvil', 'chipped_anvil', 'damaged_anvil'].includes(blockName);
      const same = /_(stairs|door|fence_gate|bed)$/.test(blockName) || ['repeater', 'comparator', 'campfire', 'soul_campfire'].includes(blockName);
      const lookDir = isAnvil ? { north: 'west', east: 'north', south: 'east', west: 'south' }[facing] : facing;
      const yaw = { north: 0, south: Math.PI, east: -Math.PI / 2, west: Math.PI / 2 }[lookDir];
      let rawYaw = yaw + (isAnvil || same ? 0 : Math.PI);
      while (rawYaw > Math.PI) rawYaw -= 2 * Math.PI;
      while (rawYaw <= -Math.PI) rawYaw += 2 * Math.PI;
      await bot.look(rawYaw, 0, true);
      options.forceLook = 'ignore'; // placeBlock otherwise turns back toward the clicked face.
    }
    // Mineflayer updates local yaw before the server receives its rotation
    // packet. Wait one tick before placing blocks whose state follows yaw.
  }
  if ((facing || props.rotation !== undefined) && bot.waitForTicks) {
      let timer;
      let onAbort;
      try {
        await Promise.race([
          bot.waitForTicks(1),
          new Promise((_, reject) => {
            timer = setTimeout(() => reject(Object.assign(new Error('Rotation did not reach the server.'), { code: 'LOOK_NOT_SYNCHRONIZED' })), 1000);
            onAbort = () => reject(Object.assign(new Error('Placement cancelled.'), { code: 'CANCELLED' }));
            abortSignal?.addEventListener('abort', onAbort, { once: true });
            if (abortSignal?.aborted) onAbort();
          }),
        ]);
      } finally {
        clearTimeout(timer);
        abortSignal?.removeEventListener('abort', onAbort);
      }
  }
  if (half === 'top' || half === 'bottom') options.half = half;
  if (abortSignal?.aborted) throw Object.assign(new Error('Placement cancelled.'), { code: 'CANCELLED' });
  const support = checkFixtureSupport(bot, reference.position.plus(face), step.block, props);
  if (!support.ok) throw Object.assign(new Error(support.reason), { code: support.errorCode, dependency: support.dependency });
  await placeBlockSafely(bot, reference, face, {
    options,
    usePlaceOptions: Boolean(bot._placeBlockWithOptions),
  });
  await require('./placement-configuration').finishPlacement(bot, reference.position.plus(face), step, props, { abortSignal });

  if (!(placementOptions.deferInteractions && blockName.endsWith('_fence_gate')) && String(props.open) === 'true' && typeof bot.activateBlock === 'function' && reference?.position && face) {
    const targetPos = reference.position.plus(face);
    const live = bot.blockAt?.(targetPos);
    const liveProps = live?.getProperties?.() || {};
    if (live && live.name === blockName && liveProps.open === false) {
      try {
        await setOpenState(bot, live, props, { abortSignal });
      } catch (_err) {
        // Best-effort open state toggle
      }
    }
  }
}

// Interaction acknowledgements are asynchronous. Gate opening also follows the
// player's approach direction, so looking before activateBlock is insufficient:
// Mineflayer looks at the clicked block again inside activateBlock.
async function setOpenState(bot, block, props, { config, abortSignal, deadlineAt = null, logger = null } = {}) {
  const deadline = Math.min(deadlineAt || Infinity, Date.now() + 12000);
  const pos = block.position;
  const desired = String(props.open);
  const gate = block.name.endsWith('_fence_gate');
  const facing = props.facing;
  const matches = live => live?.name === block.name && String(live.getProperties?.().open) === desired &&
    (!gate || !facing || live.getProperties?.().facing === facing);
  if (matches(bot.blockAt(pos))) return true;
  if (gate && facing && isCreative(bot)) {
    // Getting out of an interior room is different from approaching the correct
    // side of a gate. Reuse collision-aware flight/walking before the short,
    // facing-sensitive approach; never click remotely or remove the gate.
    if(bot.entity.position.distanceTo(pos)>4){
      try{await require('../bot/creative').reachBuildTarget(bot,pos,{config,abortSignal,deadlineAt:deadline,
        timeoutMs:10000,walkingTimeoutMs:10000,placementGoal:interactionGoal(bot,pos),logger});}
      catch(err){if(err.code==='CANCELLED'||abortSignal?.aborted)return false;}
    }
    const [dx, dz] = { north: [0,-1], south: [0,1], east: [1,0], west: [-1,0] }[facing] || [0,0];
    const state=bot.blockAt(pos)?.getProperties?.()||{};
    const vx=pos.x+0.5-bot.entity.position.x,vz=pos.z+0.5-bot.entity.position.z;
    const approach=Math.abs(vx)>Math.abs(vz)?(vx>0?'east':'west'):(vz>0?'south':'north');
    const opposite={north:'south',south:'north',east:'west',west:'east'};
    // Opening only reverses a gate when approached directly against its facing.
    // A nearby perpendicular stand preserves a correct orientation too; do not
    // require a flight through furniture just to reach an unnecessary side.
    const visible=interactionGoal(bot,pos)?.getFaceAndRef(bot.entity.position.offset(0,bot.entity.eyeHeight??1.62,0));
    let reached=state.facing===facing&&(visible||!bot.world?.raycast&&bot.entity.position.distanceTo(pos.offset(0.5,0.5,0.5))<3)&&
      (desired==='false'||String(state.open)==='false'&&approach!==opposite[facing]);
    // Decorative gates can sit above bookshelves under a low ceiling. A stand
    // below the gate is legal too; all candidates still require a collision-free
    // route and the same horizontal approach orientation.
    let lastAccessError=null;
    for (const dy of [1.5, 0, 2, -1, -2]) {
      if(reached)break;
      if (abortSignal?.aborted || Date.now() >= deadline) break;
      try {
        await flyNear(bot, pos.offset(0.5 - dx * 1.7, dy, 0.5 - dz * 1.7), {
          range: 0.35, abortSignal, timeoutMs: Math.min(1800, deadline - Date.now()),
          maxDistance: config?.safety?.maxNavigationDistance || 150,
        });
        reached = true; break;
      } catch (err) { lastAccessError=err; if (abortSignal?.aborted || err.code === 'CANCELLED') return false; }
    }
    if (!reached) {logger?.warn?.(`Gate access at ${pos}: ${lastAccessError?.code||'DEADLINE'} ${lastAccessError?.message||'Interaction time budget exhausted'}; pose ${bot.entity.position}.`);return false;}
  }
  const wasSneaking = bot.getControlState?.('sneak') || false;
  try {
    bot.setControlState?.('sneak', false);
    // At most close -> open (to correct opposite facing) -> close if needed.
    for (let attempt = 0; attempt < 3 && Date.now() < deadline && !abortSignal?.aborted; attempt++) {
      const live = bot.blockAt(pos);
      if (matches(live)) return true;
      if (live?.name !== block.name) return false;
      const before = { ...(live.getProperties?.() || {}) };
      const goal=interactionGoal(bot,pos);
      const hit=goal?.getFaceAndRef(bot.entity.position.offset(0,bot.entity.eyeHeight??1.62,0));
      if(goal&&!hit)return false;
      if(hit)await bot.activateBlock(live,hit.face,hit.to.minus(pos));
      else await bot.activateBlock(live);
      const ackDeadline = Math.min(deadline, Date.now() + 1200);
      let changed = false;
      do {
        if (abortSignal?.aborted) return false;
        const after = bot.blockAt(pos);
        if (matches(after)) return true;
        const state = after?.getProperties?.() || {};
        changed = String(state.open) !== String(before.open) || state.facing !== before.facing;
        if (changed) break;
        await sleep(25, abortSignal);
      } while (Date.now() < ackDeadline);
      if (!changed || !gate || !facing) return false; // Never queue duplicate clicks while awaiting an acknowledgement.
    }
    return matches(bot.blockAt(pos));
  } finally { bot.setControlState?.('sneak', wasSneaking); }
}

function checkFixtureSupport(bot, target, blockName, properties = null) {
  const props = properties || bot.blockAt(target)?.getProperties?.() || {};
  const contract = require('./block-contract').resolveBlockContract({ block: blockName, properties: props });
  return require('./block-contract').evaluateBlockSupport(contract, target, p => bot.blockAt(p));
}

function parseBlockProps(step) {
  const body = String(step?.rawBlockState || '').match(/\[([^\]]+)\]/)?.[1];
  const parsed = body ? Object.fromEntries(body.split(',').map((pair) => pair.split('='))) : {};
  return { ...parsed, ...(step?.properties || {}) };
}

function snapshotBlock(block) {
  return block ? { name: block.name, properties: { ...(block.getProperties?.() || {}) } } : null;
}

function clickWithinReach(bot, reference, face, reach = 4.5) {
  const eye = bot.entity.position.offset(0, bot.entity.eyeHeight ?? 1.62, 0);
  const hit = reference.position.plus(new Vec3(0.5, 0.5, 0.5)).plus(face.scaled(0.5));
  return eye.distanceTo(hit) <= reach;
}

const NON_DOOR_SUPPORT_NAME = /(?:_stairs|_slab|_door|_fence|_fence_gate|_wall|_trapdoor|_bed|_carpet|_button|_pressure_plate|_pane)$/;
const NON_DOOR_SUPPORT_EXACT = new Set(['iron_bars', 'chest', 'trapped_chest', 'ender_chest', 'ladder', 'torch', 'wall_torch', 'lantern', 'soul_lantern', 'scaffolding']);

/** Verify a Minecraft door target has full solid support below (y-1) and open headroom above (y+1). */
function checkDoorPlacement(bot, pos, blockName) {
  const clean = normalizeMinecraftName(blockName);
  if (!clean || (!clean.endsWith('_door') && clean !== 'iron_door')) return { ok: true };
  if (!bot?.blockAt) return { ok: true };
  const below = bot.blockAt(pos.offset(0, -1, 0));
  const belowName = normalizeMinecraftName(below?.name || '');
  if (!below || below.boundingBox !== 'block' || NON_DOOR_SUPPORT_NAME.test(belowName) || NON_DOOR_SUPPORT_EXACT.has(belowName)) {
    const found = belowName || 'unloaded';
    return {
      ok: false,
      errorCode: 'DOOR_SUPPORT_INVALID',
      reason: `Cannot place ${clean} at (${pos.x}, ${pos.y}, ${pos.z}): block directly below at (${pos.x}, ${pos.y - 1}, ${pos.z}) is ${found}. Doors require a full solid support block underneath (never stairs or slabs).`,
    };
  }
  const above = bot.blockAt(pos.offset(0, 1, 0));
  if (above && above.boundingBox === 'block') {
    return {
      ok: false,
      errorCode: 'DOOR_HEADROOM_BLOCKED',
      reason: `Cannot place ${clean} at (${pos.x}, ${pos.y}, ${pos.z}): upper door half (${pos.x}, ${pos.y + 1}, ${pos.z}) is occupied by ${above.name}.`,
    };
  }
  return { ok: true };
}

module.exports = {
  interactionGoal,
  referenceClickPoints,
  placementGoal,
  visibleReference,
  orderBuildBlocks,
  sleep,
  placeWithState,
  setOpenState,
  placeBlockSafely,
  isInteractiveBlock,
  snapshotBlock,
  clickWithinReach,
  checkDoorPlacement,
  checkFixtureSupport,
  getSupportConstraint,
  isHorizontalDirectionalBlock,
  inferDefaultFacing,
  stairSupportBlock,
};
