'use strict';

const MANUAL_BLOCKS = new Set(['water', 'lava', 'bubble_column', 'kelp', 'kelp_plant', 'nether_portal', 'fire', 'soul_fire']);

function stagedStructureMatches(bot,data){
  if(!data?.blueprint?.staged||!data.origin||!data.blueprint.blocks?.length||data.setupAccess?.length)return false;
  const {Vec3}=require('vec3'),{matchesBlock}=require('./schematic-library');
  return data.blueprint.blocks.every(cell=>{
    if(cell.skipPlacement)return true;
    const expected=cell.block.endsWith('_bed')?{...cell,properties:Object.fromEntries(Object.entries(cell.properties||{}).filter(([key])=>key!=='occupied'))}:cell;
    return matchesBlock(bot.blockAt(new Vec3(data.origin.x+cell.dx,data.origin.y+cell.dy,data.origin.z+cell.dz)),expected);
  });
}

function setupManifest(entities = [], blockEntities = [], entityOffset = { x: 0, y: 0, z: 0 }) {
  return [
    ...entities.map((data, index) => ({ id: `entity-${index}`, kind: 'entity', type: data.id || data.Id || data.nbt?.id || 'unknown',
      offset: { x: Number((data.Pos || data.pos)?.[0] || 0) + entityOffset.x, y: Number((data.Pos || data.pos)?.[1] || 0) + entityOffset.y, z: Number((data.Pos || data.pos)?.[2] || 0) + entityOffset.z },
      status: 'pending', data, reason: 'Entity placement and saved configuration require manual setup; nearby mobs alone do not verify it.' })),
    ...blockEntities.map((data, index) => ({ id: `block-entity-${index}`, kind: 'block_entity',
      offset: { x: data.x ?? data.Pos?.[0], y: data.y ?? data.Pos?.[1], z: data.z ?? data.Pos?.[2] }, data,
      status: Object.keys(data).every(k => ['x', 'y', 'z', 'Pos', 'id', 'Id'].includes(k)) ? 'placement_only' : 'pending',
      reason: 'Verify the block through placement; saved text, inventory and other configuration require manual setup.' })),
  ];
}

function stageBlueprint(blueprint) {
  if (!Array.isArray(blueprint.setupManifest)) throw Object.assign(new Error('Staged import is unavailable for this format; entity data must be retained before building.'), { code: 'SCHEMATIC_FEATURE_UNSUPPORTED' });
  const requirements = blueprint.setupManifest.map(entry => ({ ...entry }));
  const blocks = blueprint.blocks.filter(block => {
    if (!MANUAL_BLOCKS.has(block.block) && (block.item || block.skipPlacement)) return true;
    requirements.push({ id: `block-${block.dx}-${block.dy}-${block.dz}`, kind: 'special_block', type: block.block,
      offset: { x: block.dx, y: block.dy, z: block.dz }, data: block, status: 'pending', reason: 'Fluid or special block setup is not verified by ordinary block placement.' });
    return false;
  });
  return { ...blueprint, blocks, staged: true, setupManifest: requirements,
    unsupported: blueprint.unsupported.filter(name => name !== 'entity or block-entity data') };
}

function setupSummary(blueprint, origin = { x: 0, y: 0, z: 0 }) {
  const pending = (blueprint.setupManifest || []).filter(entry => entry.status === 'pending');
  const counts = {};
  for (const entry of pending) { const name = entry.type || entry.kind; counts[name] = (counts[name] || 0) + 1; }
  return { pendingCount: pending.length, counts, requirements: pending.slice(0, 12).map(({ data, offset, ...entry }) => ({ ...entry,
    position: { x: origin.x + offset.x, y: origin.y + offset.y, z: origin.z + offset.z } })) };
}

function stagedResult(result, blueprint, origin) {
  if (!blueprint.staged) return result;
  const setup = setupSummary(blueprint, origin);
  const structureComplete = result.complete === true || (result.ok === true && result.remainingBlocks === 0 && !result.failedCount);
  if(structureComplete&&!setup.pendingCount&&blueprint.setupState?.setupComplete&&!blueprint.setupState.functionalVerified)return{
    ...result,ok:false,complete:false,structureComplete:true,staged:true,setup,setupComplete:true,functionalVerified:false,status:'ready_for_functional_test',errorCode:'SCHEMATIC_FUNCTION_TEST_REQUIRED',error:'Automatic setup is applied. Golem spawning and iron collection still need production verification; no rebuild is required.'};
  return { ...result, staged: true, structureComplete, setup,
    ...(structureComplete && setup.pendingCount ? { ok: false, complete: false, status: 'setup_required',
      errorCode: 'SCHEMATIC_SETUP_REQUIRED', error: `Structure verified. ${setup.pendingCount} entity/configuration requirements remain saved for manual setup. The farm is not functionally verified.` } : {}) };
}

module.exports = { setupManifest, stageBlueprint, setupSummary, stagedResult, stagedStructureMatches };
