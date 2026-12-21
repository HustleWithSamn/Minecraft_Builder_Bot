'use strict';
const { Vec3 } = require('vec3');
const { ensureBuildItem } = require('../bot/creative');

function extraMaterials(block, props = {}) {
  props=props||{};
  if (block.startsWith('potted_')) return { [block.slice(7)]: 1 };
  if (block === 'water_cauldron') return Number(props.level || 3) === 3 ? { water_bucket: 1 } : { potion: Number(props.level) };
  if (block === 'lava_cauldron') return { lava_bucket: 1 };
  if (block === 'powder_snow_cauldron') return { powder_snow_bucket: 1 };
  return {};
}

function isConfigurationBase(actual,step){
  return Boolean(actual&&step&&(step.block.startsWith('potted_')&&actual.name==='flower_pot'||
    ['water_cauldron','lava_cauldron','powder_snow_cauldron'].includes(step.block)&&actual.name==='cauldron'||
    step.block.endsWith('_slab')&&step.properties?.type==='double'&&actual.name===step.block&&['top','bottom'].includes(actual.getProperties?.().type)));
}

async function waitFor(bot, pos, predicate, signal, timeout = 1600) {
  const end = Date.now() + timeout;
  do {
    if (signal?.aborted) throw Object.assign(new Error('Placement configuration cancelled.'), { code:'CANCELLED' });
    const live = bot.blockAt(pos);
    if (live && predicate(live)) return true;
    await new Promise(resolve => setTimeout(resolve,25));
  } while (Date.now() < end);
  return false;
}

// Native use-on-block actions update the reference cell, not its neighbor.
// Waiting for the ordinary placeBlock neighbor event would time out after success.
async function useOn(bot, block, face, { abortSignal, item = null, delta = null } = {}) {
  if (abortSignal?.aborted) throw Object.assign(new Error('Placement cancelled.'),{code:'CANCELLED'});
  if (item) {
    const supplied = await ensureBuildItem(bot,item,{abortSignal});
    if (!supplied) throw Object.assign(new Error(`Missing configuration material ${item}.`),{code:'MISSING_BUILD_MATERIALS'});
    await bot.equip(supplied,'hand');
  }
  if (typeof bot._genericPlace !== 'function') throw Object.assign(new Error('Native item interaction is unavailable.'),{code:'CONFIGURATION_API_UNAVAILABLE'});
  const wasSneaking = bot.getControlState?.('sneak') || false;
  try {
    bot.setControlState?.('sneak',false);
    await bot._genericPlace(block,face,{swingArm:'right',...(delta?{delta}:{}),forceLook:true});
  } finally { bot.setControlState?.('sneak',wasSneaking); }
}

async function finishPlacement(bot, pos, step, props = {}, { abortSignal } = {}) {
  const name = step.block;
  let live = bot.blockAt?.(pos);
  if (!live) return;
  const fail = reason => { throw Object.assign(new Error(`${name} at ${pos}: ${reason}; the existing block was preserved.`),{code:'BLOCK_CONFIGURATION_NOT_VERIFIED'}); };
  if (name.endsWith('_slab') && props.type === 'double' && live.name === name && live.getProperties?.().type !== 'double') {
    const bottom = live.getProperties?.().type === 'bottom';
    await useOn(bot,live,new Vec3(0,bottom?1:-1,0),{abortSignal,item:step.item||name,delta:new Vec3(0.5,bottom?1:0,0.5)});
    if (!await waitFor(bot,pos,b=>b.name===name&&b.getProperties?.().type==='double',abortSignal)) fail('second slab was not acknowledged');
  }
  if (name.startsWith('potted_') && live.name === 'flower_pot') {
    await useOn(bot,live,new Vec3(0,1,0),{abortSignal,item:name.slice(7)});
    if (!await waitFor(bot,pos,b=>b.name===name,abortSignal)) fail('plant insertion was not acknowledged');
  }
  if (['water_cauldron','lava_cauldron','powder_snow_cauldron'].includes(name) && live.name === 'cauldron') {
    if (name==='water_cauldron'&&Number(props.level||3)!==3) fail('partial cauldron levels require a potion adapter');
    const item = { water_cauldron:'water_bucket',lava_cauldron:'lava_bucket',powder_snow_cauldron:'powder_snow_bucket' }[name];
    await useOn(bot,live,new Vec3(0,1,0),{abortSignal,item});
    if (!await waitFor(bot,pos,b=>b.name===name&&(props.level===undefined||String(b.getProperties?.().level)===String(props.level)),abortSignal)) fail('bucket fill was not acknowledged');
  }
  if (name.endsWith('_copper_golem_statue') || name==='copper_golem_statue') {
    if (!props.copper_golem_pose || live.name!==name) return;
    for (let attempt=0;attempt<4;attempt++) {
      live=bot.blockAt(pos);
      if (live?.getProperties?.().copper_golem_pose===props.copper_golem_pose) return;
      const before=live?.getProperties?.().copper_golem_pose;
      if (live?.name!==name) fail('statue disappeared while configuring');
      await useOn(bot,live,new Vec3(0,1,0),{abortSignal,item:'stick'});
      if (!await waitFor(bot,pos,b=>b.name===name&&b.getProperties?.().copper_golem_pose!==before,abortSignal)) fail('pose change was not acknowledged');
    }
    if (bot.blockAt(pos)?.getProperties?.().copper_golem_pose!==props.copper_golem_pose) fail('requested pose was not reached');
  }
}

module.exports = { finishPlacement, extraMaterials, useOn, isConfigurationBase };
