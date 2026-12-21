'use strict';

const { Vec3 } = require('vec3');
const { stagedResult, stagedStructureMatches, stageBlueprint } = require('../builder/staged-schematic');
const { BlueprintEngine, isReplaceableGroundCover, isNaturalSiteObstacle } = require('./blueprint-engine');
const { matchesBlock } = require('../builder/schematic-library');
const { executeStructureEdits } = require('./structure-inspector');
const { clearCreativeTargets } = require('./creative-clear');
const { isCreative } = require('../bot/creative');
const { checkBlockBreakPermission, isNaturalTerrainBlock } = require('../utils/safety');
const { projectTargets } = require('./construction-verifier');
const { canRepairPlacedState, canRepairOpenState } = require('../builder/state-policy');
const { auditBlueprint, auditSummary } = require('../builder/schematic-audit');

function ownZone(data) { return `build_${data.blueprint.name}_${data.origin.x}_${data.origin.y}_${data.origin.z}`.toLowerCase(); }

function priorProjectBlocks(project) {
  const blocks = new Map();
  const add = (p, name) => { const key = `${p.x},${p.y},${p.z}`; if (!blocks.has(key)) blocks.set(key, new Set()); blocks.get(key).add(name); };
  for (const c of project?.components || []) {
    if (!c.complete && !(c.result?.placed > 0 || c.result?.placedCount > 0 || c.result?.verifiedCount > 0)) continue;
    if (c.data.blueprint && c.data.origin) for (const b of c.data.blueprint.blocks) add({ x: c.data.origin.x + b.dx, y: c.data.origin.y + b.dy, z: c.data.origin.z + b.dz }, b.block);
    for (const p of c.data.placeTargets || []) add(p, p.block);
  }
  return blocks;
}

async function runBlueprint(bot, data, { config, memoryManager, logger, abortSignal, allowedProtectionNames = [], clearMode = 'none', deadlineAt = null, maxPlacements = null, project = null } = {}) {
  if(data.blueprint.staged&&Array.isArray(data.blueprint.setupManifest)&&Array.isArray(data.blueprint.unsupported))data.blueprint=stageBlueprint(data.blueprint);
  const origin = new Vec3(data.origin.x, data.origin.y, data.origin.z), blueprint = data.blueprint;
  if (blueprint.template === 'schematic') {
    // Refresh only the derived item mapping of saved schematics. Geometry,
    // required states, source identity and original coordinates are unchanged.
    for(const cell of blueprint.blocks){
      if(['water_cauldron','lava_cauldron','powder_snow_cauldron'].includes(cell.block))cell.item='cauldron';
    }
    const audit = auditSummary(auditBlueprint(blueprint, bot.version || '1.21.11'));
    if (audit.catalogErrors.length) return { ok: false, complete: false, errorCode: 'SCHEMATIC_CATALOG_UNSUPPORTED',
      error: 'Saved schematic has unavailable items or invalid states. All catalog blockers are included; no blocks changed.', placementAudit: audit };
  }
  const ignoreProperties = data.mode === 'survival_best_effort';
  const maxBlocks = config?.safety?.maxBuildBlocks || 400;
  if ((blueprint.blocks || []).length > maxBlocks) {
    return { ok: false, complete: false, errorCode: 'BLUEPRINT_TOO_LARGE', error: `Blueprint requires ${blueprint.blocks.length} blocks, exceeding MAX_BUILD_BLOCKS (${maxBlocks}).`, remainingBlocks: blueprint.blocks.length };
  }
  const missing = blueprint.blocks.filter(step => !step.skipPlacement && !matchesBlock(bot.blockAt(origin.offset(step.dx, step.dy, step.dz)), step, { ignoreProperties, placement: true }));
  if(abortSignal?.aborted)return{ok:false,complete:false,errorCode:'CANCELLED',error:'Saved project continuation cancelled.'};
  // A live-verified staged structure needs setup, not construction-site
  // excavation. Its own water/lava must not trigger a new-site hazard check.
  // No edits occur here; mismatched or unloaded geometry takes the usual path.
  if(isCreative(bot)&&stagedStructureMatches(bot,data))return{ok:true,complete:true,remainingBlocks:0,verifiedCount:blueprint.blocks.length,failedCount:0,placed:0};
  const materials = BlueprintEngine.checkInventoryMaterials({ blocks: missing }, require('../tools/inventory').summarizeInventory(bot).counts, bot);
  if (!materials.hasAllMaterials && !data.allowPartial) return { ok: false, complete: false, errorCode: 'MISSING_BUILD_MATERIALS', error: 'Materials are missing for the remaining saved project blocks; keep this site and design.', missingMaterials: materials.missing, remainingBlocks: missing.length };
  const area = BlueprintEngine.inspectBuildArea(bot, origin, blueprint, { memoryManager, allowedProtectionNames: [ownZone(data), ...allowedProtectionNames] });
  if(isCreative(bot)&&!area.protectedConflict&&!area.hazardCount){
    const access=await require('./build-access').ensureBuildAccess(bot,data,{config,memoryManager,logger,abortSignal,allowedProtectionNames:[ownZone(data),...allowedProtectionNames]});
    if(!access.ok)return {...access,complete:false};
  }
  if (isCreative(bot)) {
    // Resume old placements with the corrected orientation rules. Restrict this
    // to supported state repairs, never arbitrary obstructions or storage chests.
    const stateIssues = missing.filter(step => {
      const pos=origin.offset(step.dx,step.dy,step.dz),actual=bot.blockAt(pos);
      const allowed=[ownZone(data),...allowedProtectionNames];
      const interaction=canRepairOpenState(step,actual)&&!memoryManager?.isProtectedPosition?.(pos,bot.game?.dimension||'overworld',{ignoredZoneNames:allowed})?.protected;
      return actual?.name===step.block&&(interaction||canRepairPlacedState(step)&&
        checkBlockBreakPermission(bot,actual,config,memoryManager,{allowedProtectionNames:allowed}).allowed);
    })
      .map(cell => ({ cell, x: origin.x + cell.dx, y: origin.y + cell.dy, z: origin.z + cell.dz, reason: 'Different block state' }));
    if (stateIssues.length && !area.protectedConflict && !area.hazardCount) {
      const repairDeadline=Math.min(deadlineAt||Infinity,Date.now()+20000);
      const repairOptions={config,memoryManager,logger,abortSignal,deadlineAt:repairDeadline};
      let repair = await BlueprintEngine.correctMismatchedStates(bot, origin, stateIssues, repairOptions);
      for(let exit=0;exit<3&&!repair.correctedCount&&repair.remaining?.some(issue=>/access|reach|flight/i.test(issue.reason))&&!abortSignal?.aborted&&Date.now()+3000<repairDeadline;exit++){
        const beforeExit=bot.entity.position.clone();
        const escape=await require('./build-access').ensureBuildAccess(bot,data,{config,memoryManager,logger,abortSignal,forceExit:true,
          allowedProtectionNames:[ownZone(data),...allowedProtectionNames]});
        if(!escape.ok||!escape.changed&&bot.entity.position.distanceTo(beforeExit)<1)break;
        repair=await BlueprintEngine.correctMismatchedStates(bot,origin,stateIssues,repairOptions);
      }
      if (abortSignal?.aborted) return { ok: false, complete: false, errorCode: 'CANCELLED', error: 'Saved state repair cancelled.' };
      if (repair.remainingCount) {
        const remaining = repair.remaining.filter(issue => !matchesBlock(bot.blockAt(new Vec3(issue.x, issue.y, issue.z)), issue.cell, { placement: true }));
        const corrected = stateIssues.filter(issue => matchesBlock(bot.blockAt(new Vec3(issue.x, issue.y, issue.z)), issue.cell, { placement: true })).length;
        const verifiedCount = blueprint.blocks.filter(step => matchesBlock(bot.blockAt(origin.offset(step.dx, step.dy, step.dz)), step)).length;
        if (remaining.length) return { ok: corrected > 0, complete: false,
          ...(corrected > 0 ? { status: 'in_progress', pauseReason: 'STATE_REPAIR_BATCH' } : { errorCode: 'PROJECT_STATE_REPAIR_INCOMPLETE', error: `Saved state repair made no verified progress. ${remaining[0].cell.block} at (${remaining[0].x},${remaining[0].y},${remaining[0].z}): ${remaining[0].reason}. Expected ${JSON.stringify(remaining[0].cell.properties||{})}; actual ${JSON.stringify(bot.blockAt(new Vec3(remaining[0].x,remaining[0].y,remaining[0].z))?.getProperties?.()||{})}.` }),
          correctedStates: corrected, verifiedCount, remainingBlocks: blueprint.blocks.length - verifiedCount,
          failedSample: remaining.slice(0, 3).map(issue => ({ pos: { x: issue.x, y: issue.y, z: issue.z }, block: issue.cell.block,
            expected: issue.cell.properties || issue.cell.rawBlockState, actual: bot.blockAt(new Vec3(issue.x, issue.y, issue.z))?.getProperties?.() || {}, reason: issue.reason })) };
      }
    }
  }
  if (/house|cottage|shelter/.test(blueprint.template || '') && area.solidGroundCount === 0 && !data.allowFloating) return { ok: false, complete: false, errorCode: 'UNSUPPORTED_FOUNDATION', error: 'The house footprint has no supporting ground or foundation. Use the saved ground level or construct its requested supports before building.', area, remainingBlocks: missing.length };
  if (area.protectedConflict || area.hazardCount) return { ok: false, complete: false, errorCode: area.protectedConflict ? 'PROTECTED_AREA_CONFLICT' : 'BUILD_AREA_HAZARD', error: 'Resolve the saved project site conflict; do not select a different build site.', area, remainingBlocks: missing.length };
  if(project&&isCreative(bot)){
    const {isConfigurationBase,finishPlacement}=require('../builder/placement-configuration');
    for(const cell of missing){
      const pos=origin.offset(cell.dx,cell.dy,cell.dz),actual=bot.blockAt(pos);
      if(!isConfigurationBase(actual,cell))continue;
      if(!checkBlockBreakPermission(bot,actual,config,memoryManager,{allowedProtectionNames:[ownZone(data),...allowedProtectionNames]}).allowed)continue;
      try{
        await require('../bot/creative').reachBuildTarget(bot,pos,{referenceBlock:actual,faceVector:new Vec3(0,1,0),config,abortSignal,deadlineAt});
        await finishPlacement(bot,pos,cell,cell.properties,{abortSignal});
      }catch(error){return{ok:false,complete:false,errorCode:error.code||'BLOCK_CONFIGURATION_NOT_VERIFIED',error:error.message,remainingBlocks:missing.length};}
    }
  }
  const terrainObstructions = [];
  const seenObstructions = new Set();
  const priorBlocks = priorProjectBlocks(project);
  for (const step of [...missing, ...(blueprint.air || [])]) {
    const pos = origin.offset(step.dx, step.dy, step.dz);
    const actual = bot.blockAt(pos);
    if (matchesBlock(actual, step, { ignoreProperties, placement: true })) continue;
    if (!actual) return { ok: false, complete: false, errorCode: 'CHUNK_NOT_LOADED', error: 'Load the original project site before resuming.', remainingBlocks: missing.length };
    if (actual.boundingBox !== 'empty' && !['air', 'cave_air', 'void_air', 'water'].includes(actual.name) && !isReplaceableGroundCover(actual)) {
      if (actual.name === step.block) return { ok: false, complete: false, errorCode: 'PROJECT_STATE_MISMATCH',
        error: `Saved ${actual.name} state at ${pos} requires configuration or neighbor completion, not generic clearing.`,
        failedSample: [{ pos, block: step.block, expected: step.properties || step.rawBlockState, actual: actual.getProperties?.() || {} }], remainingBlocks: missing.length };
      const priorOwnBlock = priorBlocks.get(`${pos.x},${pos.y},${pos.z}`)?.has(actual.name) && !/(?:chest|barrel|furnace|smoker|crafting_table|anvil|_bed|_sign)$/.test(actual.name);
      const canAutoClear = (clearMode === 'nuke' || ((isCreative(bot) || data.clearNaturalTerrain === true || clearMode === 'terrain') &&
        (isNaturalTerrainBlock(actual.name) || priorOwnBlock))) &&
        checkBlockBreakPermission(bot, actual, config, memoryManager, { allowedProtectionNames: [ownZone(data), ...allowedProtectionNames] }).allowed;
      if (!canAutoClear) {
        return { ok: false, complete: false, errorCode: 'PROJECT_BLOCK_CONFLICT', error: `Saved design is obstructed by ${actual.name} at ${actual.position}.`, remainingBlocks: missing.length };
      }
      const k = `${pos.x},${pos.y},${pos.z}`;
      if (!seenObstructions.has(k)) {
        seenObstructions.add(k);
        terrainObstructions.push(pos);
      }
    }
  }
  if (terrainObstructions.length > 0 && isCreative(bot)) {
    const sweep = await clearCreativeTargets(bot, terrainObstructions, {
      config,
      memoryManager,
      logger,
      abortSignal,
      maxBlocks: config?.safety?.projectBatchPlacements || 512,
      allowedProtectionNames: [ownZone(data), ...allowedProtectionNames],
      durationMs: config?.safety?.creativeClearBatchDurationMs || 120000,
    });
    if (!sweep.complete) {
      if (sweep.status === 'in_progress') {
        return { ok: true, complete: false, status: 'in_progress', pauseReason: 'BATCH_LIMIT', placed: 0, clearedCount: sweep.clearedCount, verifiedCount: 0, remainingBlocks: missing.length };
      }
      return {
        ok: false,
        complete: false,
        errorCode: sweep.errorCode || 'PROJECT_BLOCK_CONFLICT',
        error: sweep.failedSample?.[0] ? `Saved design clearing blocked at (${sweep.failedSample[0].x},${sweep.failedSample[0].y},${sweep.failedSample[0].z}): ${sweep.failedSample[0].reason}` : sweep.error || 'Could not clear terrain obstructions in saved design.',
        remainingBlocks: missing.length,
      };
    }
  }
  return BlueprintEngine.executeBlueprint(bot, origin, blueprint, { config, memoryManager, logger, abortSignal,
    clearMode, deadlineAt, survivalBestEffort: ignoreProperties, maxPlacements: maxPlacements ?? (config?.safety?.projectBatchPlacements || 512) });
}

async function runComponent(bot, component, context) {
  let data = component.data;
  const owned = context.project ? projectTargets(context.project) : null;
  const isOwned = p => !owned || owned.get(`${p.x},${p.y},${p.z}`)?.componentId === component.id;
  if (owned && data.blueprint && data.origin) data = { ...data, blueprint: { ...data.blueprint,
    blocks: data.blueprint.blocks.filter(b => isOwned({ x: data.origin.x + b.dx, y: data.origin.y + b.dy, z: data.origin.z + b.dz })),
    air: (data.blueprint.air || []).filter(b => isOwned({ x: data.origin.x + b.dx, y: data.origin.y + b.dy, z: data.origin.z + b.dz })) } };
  if (data.blueprint && data.blueprint.blocks.length === 0 && !data.blueprint.air?.length) return stagedResult({ ok: true, complete: true, remainingBlocks: 0, verifiedCount: 0, failedCount: 0 }, data.blueprint, data.origin);
  if (component.kind === 'blueprint' || component.kind === 'schematic') return stagedResult(await runBlueprint(bot, data, context), data.blueprint, data.origin);
  if (component.kind === 'clear') {
    const targets = [], b = data.bounds;
    for (let y = b.maxY; y >= b.minY; y--) for (let z = b.minZ; z <= b.maxZ; z++) for (let x = b.minX; x <= b.maxX; x++) { const p = new Vec3(x, y, z); if (isOwned(p)) targets.push(p); }
    return clearCreativeTargets(bot, targets, { ...context, maxBlocks: context.config?.safety?.projectBatchPlacements || 512,
      onlyBlocks: data.onlyBlocks, authorizedStructureBreak: data.authorizedStructureBreak,
      canBreak: block => !data.authorizedStructureBreak && /(?:chest|barrel|furnace|smoker|crafting_table|anvil|_bed|_door|_sign)/.test(block.name) ? { allowed: false, reason: 'Preserved station/fixture' } : { allowed: true } });
  }
  if (component.kind === 'edit') {
    const places = (data.placeTargets || []).filter(isOwned);
    const desired = new Map(places.map(p => [`${p.x},${p.y},${p.z}`, p]));
    const clears = (data.clearTargets || []).filter(p => {
      const wanted = desired.get(`${p.x},${p.y},${p.z}`), actual = bot.blockAt(new Vec3(p.x, p.y, p.z));
      return isOwned(p) && (!wanted || !matchesBlock(actual, { block: wanted.block, properties: { ...(wanted.facing ? { facing: wanted.facing } : {}), ...(wanted.half ? { half: wanted.half } : {}) } }));
    });
    if (!clears.length && !places.length) return { ok: true, complete: true, remainingBlocks: 0, failedCount: 0 };
    const result = await executeStructureEdits(bot, data, { ...context, expandedPlan: { clearTargets: clears, placeTargets: places, stairFlights: data.stairFlights || [], warnings: [] } });
    return { ...result, complete: result.complete === true };
  }
  return { ok: false, complete: false, errorCode: 'UNKNOWN_PROJECT_COMPONENT', error: 'This saved project component cannot be executed.' };
}

module.exports = { runBlueprint, runComponent, ownZone };
