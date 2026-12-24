'use strict';

const MANUAL_BLOCKS = new Set(['water', 'lava', 'bubble_column', 'kelp', 'kelp_plant', 'nether_portal', 'fire', 'soul_fire']);
const GROWTH_STATE_BLOCKS = new Set(['nether_wart', 'wheat', 'carrots', 'potatoes', 'beetroots', 'sweet_berry_bush']);

function defaultBlockEntity(data={}){
  const allowed=new Set(['x','y','z','Pos','id','Id','Items','components','front_text','back_text','is_waxed','BrewTime','Fuel','last_interacted_slot']);
  if(Object.keys(data).some(key=>!allowed.has(key))||data.Items?.length||Object.keys(data.components||{}).length||data.is_waxed||data.BrewTime||data.Fuel||
    (data.last_interacted_slot!==undefined&&data.last_interacted_slot!==-1))return false;
  const empty=value=>{
    // Whitespace-only, black, non-glowing signs have no visible text. Keep the
    // raw source record while avoiding a manual setup blocker for blank lines.
    if(typeof value==='string'&&value.trim()==='')return true;
    if(typeof value!=='string')return false;
    try{const decoded=JSON.parse(value);return decoded===''||(decoded&&decoded.text===''&&Object.keys(decoded).every(k=>k==='text'));}catch{return false;}
  };
  for(const side of ['front_text','back_text']){
    const text=data[side];if(!text)continue;
    if(Object.keys(text).some(key=>!['messages','filtered_messages','color','has_glowing_text'].includes(key))||text.has_glowing_text||(text.color&&text.color!=='black'))return false;
    for(const key of ['messages','filtered_messages'])if(text[key]&&(!Array.isArray(text[key])||!text[key].every(empty)))return false;
  }
  return true;
}

function stagedStructureMatches(bot,data){
  if(!data?.blueprint?.staged||!data.origin||!data.blueprint.blocks?.length||data.setupAccess?.length)return false;
  const {Vec3}=require('vec3'),{matchesConstructionBlock:matchesBlock}=require('./schematic-library');
  return data.blueprint.blocks.every(cell=>{
    if(cell.skipPlacement)return true;
    const configured=require('./source-configuration').structuralCell(cell);
    const expected=cell.block.endsWith('_bed')?{...configured,properties:Object.fromEntries(Object.entries(configured.properties||{}).filter(([key])=>key!=='occupied'))}:configured;
    const pos=new Vec3(data.origin.x+cell.dx,data.origin.y+cell.dy,data.origin.z+cell.dz),actual=bot.blockAt(pos);
    return matchesBlock(actual,expected)||require('./state-policy').isCoveredDecayedGrass(bot,pos,expected,actual)||require('./state-policy').isSnowCoveredSubstrate(bot,pos,expected,actual);
  });
}

function setupManifest(entities = [], blockEntities = [], entityOffset = { x: 0, y: 0, z: 0 }) {
  return [
    ...entities.map((data, index) => ({ id: `entity-${index}`, kind: 'entity', type: data.id || data.Id || data.nbt?.id || 'unknown',
      offset: { x: Number((data.Pos || data.pos)?.[0] || 0) + entityOffset.x, y: Number((data.Pos || data.pos)?.[1] || 0) + entityOffset.y, z: Number((data.Pos || data.pos)?.[2] || 0) + entityOffset.z },
      status: 'pending', data, reason: 'Entity placement and saved configuration require manual setup; nearby mobs alone do not verify it.' })),
    ...blockEntities.map((data, index) => ({ id: `block-entity-${index}`, kind: 'block_entity',
      offset: { x: data.x ?? data.Pos?.[0], y: data.y ?? data.Pos?.[1], z: data.z ?? data.Pos?.[2] }, data,
      status: defaultBlockEntity(data) ? 'placement_only' : 'pending',
      reason: 'Verify the block through placement; saved text, inventory and other configuration require manual setup.' })),
  ];
}

function stageBlueprint(blueprint) {
  if (!Array.isArray(blueprint.setupManifest)) throw Object.assign(new Error('Staged import is unavailable for this format; entity data must be retained before building.'), { code: 'SCHEMATIC_FEATURE_UNSUPPORTED' });
  const requirements = blueprint.setupManifest.map(entry => ({ ...entry,...(entry.kind==='block_entity'&&entry.status==='pending'&&defaultBlockEntity(entry.data)?{status:'placement_only',reason:'Default empty block configuration. Verify block placement; original metadata is retained.'}:{}) }));
  const blocks = blueprint.blocks.filter(block => {
    if (!MANUAL_BLOCKS.has(block.block) && (block.item || block.skipPlacement)) return true;
    requirements.push({ id: `block-${block.dx}-${block.dy}-${block.dz}`, kind: 'special_block', type: block.block,
      offset: { x: block.dx, y: block.dy, z: block.dz }, data: block, status: 'pending', reason: 'Fluid or special block setup is not verified by ordinary block placement.' });
    return false;
  }).map(block=>{
    if(!GROWTH_STATE_BLOCKS.has(block.block)||Number(block.properties?.age||0)===0)return block;
    if(!requirements.some(e=>e.id===`growth-${block.dx}-${block.dy}-${block.dz}`))requirements.push({id:`growth-${block.dx}-${block.dy}-${block.dz}`,kind:'growth_state',type:block.block,offset:{x:block.dx,y:block.dy,z:block.dz},data:block,status:'pending',reason:'Plant is placed on its correct substrate; source maturity requires natural growth and separate verification.'});
    return{...block,properties:Object.fromEntries(Object.entries(block.properties).filter(([key])=>key!=='age'))};
  });
  return require('./source-configuration').ensureSourceRequirements({ ...blueprint, blocks, staged: true, setupManifest: requirements,
    unsupported: blueprint.unsupported.filter(name => name !== 'entity or block-entity data') });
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
  if(structureComplete&&!setup.pendingCount&&blueprint.setupState?.setupComplete&&!blueprint.setupState.functionalVerified&&!/house|cabin|cottage|shelter/i.test(blueprint.name||''))return{
    ...result,ok:false,complete:false,structureComplete:true,staged:true,setup,setupComplete:true,functionalVerified:false,status:'ready_for_functional_test',errorCode:'SCHEMATIC_FUNCTION_TEST_REQUIRED',error:'Automatic setup is applied. Golem spawning and iron collection still need production verification; no rebuild is required.'};
  return { ...result, staged: true, structureComplete, setup,
    ...(structureComplete && setup.pendingCount ? { ok: false, complete: false, status: 'setup_required',
      errorCode: 'SCHEMATIC_SETUP_REQUIRED', error: `Structure verified. ${setup.pendingCount} entity/configuration or growth requirements remain saved for setup verification. The build is not fully verified.` } : {}) };
}

module.exports = { setupManifest, stageBlueprint, setupSummary, stagedResult, stagedStructureMatches, defaultBlockEntity };
