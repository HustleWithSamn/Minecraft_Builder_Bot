'use strict';

const { Vec3 } = require('vec3');
const { stagedResult, stagedStructureMatches, stageBlueprint } = require('../builder/staged-schematic');
const { BlueprintEngine, isReplaceableGroundCover, isNaturalSiteObstacle } = require('./blueprint-engine');
const { matchesConstructionBlock: matchesBlock } = require('../builder/schematic-library');
const { executeStructureEdits } = require('./structure-inspector');
const { clearCreativeTargets } = require('./creative-clear');
const { isCreative } = require('../bot/creative');
const { checkBlockBreakPermission, isNaturalTerrainBlock } = require('../utils/safety');
const { projectTargets } = require('./construction-verifier');
const { canRepairPlacedState, canRepairOpenState, canRepairWaterloggedState, isCoveredDecayedGrass, isSnowCoveredSubstrate } = require('../builder/state-policy');
const { auditBlueprint, auditSummary } = require('../builder/schematic-audit');
const { editProperties } = require('./creative-edit-preflight');

function ownZone(data) { return `build_${data.blueprint.name}_${data.origin.x}_${data.origin.y}_${data.origin.z}`.toLowerCase(); }
function isClearReachFailure(failure) {
  return /No loaded creative flight position|No loaded collision-free flight route|Flight destination is obstructed or unloaded|unreachable|time budget|timed out|No visible block within creative breaking reach/i.test(failure?.reason || '');
}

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

async function runBlueprint(bot, data, options = {}) {
  return require('./construction-action-context').withConstructionActions(bot,
    { ...options, blueprint: data.blueprint, origin: new Vec3(data.origin.x,data.origin.y,data.origin.z) },
    () => runBlueprintInner(bot,data,options));
}
async function runBlueprintInner(bot, data, { config, memoryManager, logger, abortSignal, allowedProtectionNames = [], clearMode = 'none', deadlineAt = null, maxPlacements = null, project = null } = {}) {
  if(data.blueprint.staged&&Array.isArray(data.blueprint.setupManifest)&&Array.isArray(data.blueprint.unsupported))data.blueprint=stageBlueprint(data.blueprint);
  // Fly back first when the saved site is out of view; nothing below can scan it.
  if(isCreative(bot)&&data.origin&&bot.entity?.position&&typeof bot.blockAt==='function'){
    const site=new Vec3(data.origin.x,data.origin.y,data.origin.z);
    if(!bot.blockAt(site)){
      try{await require('./build-site-anchor').ensureNearBuildOrigin(bot,site,{config,abortSignal});}
      catch(err){if(err.code==='CANCELLED')throw err;logger?.warn?.(`Could not reach the saved site yet (${err.code||'ERROR'}): ${err.message}`);}
    }
  }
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
  // Leftover click supports must be reconciled before obstruction/state checks
  // can reject them. This never grants permission to clear unrecorded blocks.
  if (isCreative(bot)) await require('./temporary-support-memory').cleanupTemporarySupports(bot, origin, blueprint,
    { config, memoryManager, logger, abortSignal, deadlineAt });
  const missing = blueprint.blocks.filter(step => {
    if (step.skipPlacement) return false;
    const pos = origin.offset(step.dx, step.dy, step.dz);
    const actual = bot.blockAt(pos);
    if (matchesBlock(actual, step, { ignoreProperties, placement: true })) return false;
    if (isCoveredDecayedGrass(bot, pos, step, actual) || isSnowCoveredSubstrate(bot, pos, step, actual)) return false;
    return true;
  });
  if(abortSignal?.aborted)return{ok:false,complete:false,errorCode:'CANCELLED',error:'Saved project continuation cancelled.'};
  // A live-verified staged structure needs setup, not construction-site
  // excavation. Its own water/lava must not trigger a new-site hazard check.
  // No edits occur here; mismatched or unloaded geometry takes the usual path.
  const area = BlueprintEngine.inspectBuildArea(bot, origin, blueprint, { memoryManager, allowedProtectionNames: [ownZone(data), ...allowedProtectionNames] });
  if(isCreative(bot)&&!area.protectedConflict&&!area.hazardCount&&stagedStructureMatches(bot,data))return{ok:true,complete:true,remainingBlocks:0,verifiedCount:blueprint.blocks.length,failedCount:0,placed:0};
  const materials = BlueprintEngine.checkInventoryMaterials({ blocks: missing }, require('../tools/inventory').summarizeInventory(bot).counts, bot);
  if (!materials.hasAllMaterials && !data.allowPartial) return { ok: false, complete: false, errorCode: 'MISSING_BUILD_MATERIALS', error: 'Materials are missing for the remaining saved project blocks; keep this site and design.', missingMaterials: materials.missing, remainingBlocks: missing.length };
  if(isCreative(bot)&&!area.protectedConflict&&!area.hazardCount){
    const access=await require('./build-access').ensureBuildAccess(bot,data,{config,memoryManager,logger,abortSignal,allowedProtectionNames:[ownZone(data),...allowedProtectionNames]});
    if(!access.ok)return {...access,complete:false};
  }
  if (isCreative(bot)) {
    const nav=require('../bot/creative');
    require('./access-planner').prepareReachBounds(bot,origin,blueprint,nav.setReachBounds,nav.invalidateReachMap);
    // Resume old placements with the corrected orientation rules. Restrict this
    // to supported state repairs, never arbitrary obstructions or storage chests.
    // Gate `open` is deferred by placement matching, so it is absent from
    // `missing`. Repair those interactions before restoring access panels or
    // moving down into garden work.
    const repairCandidates=[...new Set([...missing,...blueprint.blocks.filter(step=>step.block.endsWith('_fence_gate')&&
      canRepairOpenState(step,bot.blockAt(origin.offset(step.dx,step.dy,step.dz))))])];
    const stateIssues = repairCandidates.filter(step => {
      const pos=origin.offset(step.dx,step.dy,step.dz),actual=bot.blockAt(pos);
      const allowed=[ownZone(data),...allowedProtectionNames];
      // Defer waterlog-only mismatches rather than spilling bucket water or halting the rest of the build.
      if (canRepairWaterloggedState(step, actual)) return false;
      const interaction=canRepairOpenState(step,actual)&&!memoryManager?.isProtectedPosition?.(pos,bot.game?.dimension||'overworld',{ignoredZoneNames:allowed})?.protected;
      return actual?.name===step.block&&(interaction||canRepairPlacedState(step)&&
        checkBlockBreakPermission(bot,actual,config,memoryManager,{allowedProtectionNames:allowed}).allowed);
    })
      .map(cell => ({ cell, x: origin.x + cell.dx, y: origin.y + cell.dy, z: origin.z + cell.dz, reason: 'Different block state' }));
    // Do not spend the bounded configuration window closing a transit door
    // before the upper-room gate interactions that still need that route.
    stateIssues.sort((a,b)=>Number(!a.cell.block.endsWith('_fence_gate'))-Number(!b.cell.block.endsWith('_fence_gate')));
    if (stateIssues.length && !area.protectedConflict && !area.hazardCount) {
      // Configuration needs the same targeted sealed-room recovery as placement.
      // Repeated global exits cannot connect an upstairs room. Open at most one
      // permission-checked source hatch; all removed cells remain in the design.
      const gateIssue=stateIssues.find(issue=>issue.cell.block.endsWith('_fence_gate'));
      if(gateIssue&&bot.world?.raycast){
        const target=new Vec3(gateIssue.x,gateIssue.y,gateIssue.z);
        const accessDeadline=Math.min(deadlineAt||Infinity,Date.now()+25000);
        const accept=view=>{
          const goal=require('../builder/autobuild-policy').interactionGoal(view,target);
          return pos=>Boolean(goal?.getFaceAndRef(pos.offset(0,bot.entity.eyeHeight??1.62,0)));
        };
        try{
          const map=nav.currentReachMap(bot,target,{deadlineAt:accessDeadline,abortSignal});
          if(map&&!map.findStand(target,accept(bot))){
            const opened=await require('./build-access').openSealedAccess(bot,data,target,map,accept,
              {config,memoryManager,logger,abortSignal,deadlineAt:accessDeadline,allowedProtectionNames:[ownZone(data),...allowedProtectionNames]});
            if(opened?.length)nav.invalidateReachMap(bot);
          }
        }catch(err){
          if(abortSignal?.aborted||err.code==='CANCELLED')throw err;
          logger?.warn?.(`Saved gate access recovery: ${err.code||'ERROR'} ${err.message}`);
        }
      }
      const repairDeadline=Math.min(deadlineAt||Infinity,Date.now()+40000);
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
        const remaining = repair.remaining.filter(issue => !matchesBlock(bot.blockAt(new Vec3(issue.x, issue.y, issue.z)), issue.cell, { placement: !issue.cell.block.endsWith('_fence_gate') }));
        const corrected = stateIssues.filter(issue => matchesBlock(bot.blockAt(new Vec3(issue.x, issue.y, issue.z)), issue.cell, { placement: !issue.cell.block.endsWith('_fence_gate') })).length;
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
  const pendingWaterCells = [];
  const deferredSoilKeys = new Set();
  const deferredCandleKeys = new Set();
  let soilLoopAborted = false;
  let candleLoopAborted = false;
  const needsPendingWater = (pos, blockName) => blockName === 'farmland' &&
    pendingWaterCells.some(w => pos.y === w.y && Math.abs(pos.x - w.x) <= 4 && Math.abs(pos.z - w.z) <= 4);
  if(project&&isCreative(bot)){
    const {isConfigurationBase,isTillableBase,isCandleBase,finishPlacement,placeEnclosedWaterlogged}=require('../builder/placement-configuration');
    const {ensureBuildItem}=require('../bot/creative');
    const {placeBlockSafely,interactionGoal}=require('../builder/autobuild-policy');
    const allowed=[ownZone(data),...allowedProtectionNames];
    const sideDirs=[new Vec3(1,0,0),new Vec3(-1,0,0),new Vec3(0,0,1),new Vec3(0,0,-1)];
    const blueprintByPos=new Map(blueprint.blocks.map(b=>[`${origin.x+b.dx},${origin.y+b.dy},${origin.z+b.dz}`,b]));
    const isHydrated=b=>Boolean(b&&(b.name==='water'||String(b.getProperties?.().waterlogged)==='true'));
    // 1. Hydrate enclosed waterlogged blocks FIRST (e.g. farm trapdoor) so nearby
    // farmland stays moist instead of decaying back to dirt.
    // Scan blueprint.blocks (not missing): matchesBlock(..., { placement: true })
    // defers waterlogged, so a dry trapdoor would otherwise be omitted from missing.
    for(const cell of blueprint.blocks){
      if(cell.skipPlacement||String(cell.properties?.waterlogged)!=='true')continue;
      const pos=origin.offset(cell.dx,cell.dy,cell.dz),actual=bot.blockAt(pos);
      if(!actual){pendingWaterCells.push(pos);logger?.warn?.(`Deferred enclosed waterlog for ${cell.block} at ${pos}: chunk not loaded.`);continue;}
      if(isHydrated(actual)&&matchesBlock(actual,cell)){logger?.info?.(`Waterlogged ${cell.block} at ${pos} already verified.`);continue;}
      if(actual.name!==cell.block&&!['air','cave_air','void_air','water'].includes(actual.name)){
        if(!isHydrated(actual))pendingWaterCells.push(pos);
        logger?.warn?.(`Deferred enclosed waterlog for ${cell.block} at ${pos}: occupied by ${actual.name}.`);
        continue;
      }
      if(!checkBlockBreakPermission(bot,actual,config,memoryManager,{allowedProtectionNames:allowed}).allowed){
        if(!isHydrated(actual))pendingWaterCells.push(pos);
        logger?.warn?.(`Deferred enclosed waterlog for ${cell.block} at ${pos}: protected block.`);
        continue;
      }
      // If any side of the water hole is still air/missing, seal it with dirt first when the blueprint expects a solid/soil block there.
      for(const d of sideDirs){
        const sidePos=pos.plus(d),sideActual=bot.blockAt(sidePos);
        if(sideActual&&sideActual.boundingBox==='block')continue;
        if(!sideActual||!['air','cave_air','void_air','water'].includes(sideActual.name))continue;
        const sideCell=blueprintByPos.get(`${sidePos.x},${sidePos.y},${sidePos.z}`);
        const sideFloor=bot.blockAt(sidePos.offset(0,-1,0));
        if(!sideCell||!['farmland','dirt','grass_block','coarse_dirt','dirt_path'].includes(sideCell.block)||!sideFloor||sideFloor.boundingBox!=='block')continue;
        try{
          await require('../bot/creative').reachBuildTarget(bot,sidePos,{referenceBlock:sideFloor,faceVector:new Vec3(0,1,0),config,abortSignal,deadlineAt,logger});
          const dirt=await ensureBuildItem(bot,'dirt',{abortSignal});
          if(dirt){
            await bot.equip(dirt,'hand');
            await placeBlockSafely(bot,sideFloor,new Vec3(0,1,0),{options:{swingArm:'right',delta:new Vec3(0.5,1,0.5),forceLook:true},usePlaceOptions:Boolean(bot._placeBlockWithOptions)});
            logger?.info?.(`Sealed side wall at ${sidePos} with dirt before waterlogging ${pos}.`);
          }
        }catch(err){
          if(err.code==='CANCELLED')return{ok:false,complete:false,errorCode:'CANCELLED',error:err.message,remainingBlocks:missing.length};
          logger?.warn?.(`Could not seal side wall at ${sidePos} before waterlogging ${pos}: ${err.message}`);
        }
      }
      try{
        await require('../bot/creative').reachBuildTarget(bot,pos,{config,abortSignal,deadlineAt,walkingTimeoutMs:12000,placementGoal:interactionGoal(bot,pos),logger});
        const res=await placeEnclosedWaterlogged(bot,pos,cell,cell.properties,{abortSignal});
        if(res.ok){
          logger?.info?.(res.alreadyCorrect?`Waterlogged ${cell.block} at ${pos} already verified.`:`Waterlogged ${cell.block} at ${pos} successfully.`);
        }else{
          if(!isHydrated(bot.blockAt(pos)))pendingWaterCells.push(pos);
          logger?.warn?.(`Deferred enclosed waterlog for ${cell.block} at ${pos}: ${res.reason}`);
        }
      }catch(error){
        if(error.code==='CANCELLED')return{ok:false,complete:false,errorCode:'CANCELLED',error:error.message,remainingBlocks:missing.length};
        if(!isHydrated(bot.blockAt(pos)))pendingWaterCells.push(pos);
        logger?.warn?.(`Deferred enclosed waterlog for ${cell.block} at ${pos}: ${error.message}`);
      }
    }
    // 2. Finish composite bases (pots, cauldrons, double slabs), tillable soil (hoe/shovel -> creative replace fallback), and candles (stack + flint_and_steel).
    // Defer farmland while a nearby required water cell is still dry, and abort repeating soil/candle loops after 2 consecutive failures.
    let consecutiveSoilFailures=0;
    let consecutiveCandleFailures=0;
    let loggedPendingWaterDefer=false;
    let triedForceExit=false;
    const { reachBuildTarget } = require('../bot/creative');
    const { ensureBuildAccess } = require('./build-access');
    for(const cell of missing){
      const pos=origin.offset(cell.dx,cell.dy,cell.dz),actual=bot.blockAt(pos);
      if(!isConfigurationBase(actual,cell))continue;
      const tillable=isTillableBase(actual,cell);
      const candle=isCandleBase(actual,cell);
      if(tillable&&needsPendingWater(pos,cell.block)){
        deferredSoilKeys.add(`${pos.x},${pos.y},${pos.z}`);
        if(!loggedPendingWaterDefer){
          loggedPendingWaterDefer=true;
          logger?.warn?.(`Deferring farmland conversion/replacement until required water cell(s) are placed first (${pendingWaterCells.map(p=>p.toString()).join(', ')}).`);
        }
        continue;
      }
      if(tillable&&soilLoopAborted){
        deferredSoilKeys.add(`${pos.x},${pos.y},${pos.z}`);
        continue;
      }
      if(candle&&candleLoopAborted){
        deferredCandleKeys.add(`${pos.x},${pos.y},${pos.z}`);
        continue;
      }
      if(!checkBlockBreakPermission(bot,actual,config,memoryManager,{allowedProtectionNames:allowed}).allowed)continue;
      try{
        const navOpts={referenceBlock:actual,faceVector:new Vec3(0,1,0),config,abortSignal,deadlineAt,walkingTimeoutMs:12000,placementGoal:interactionGoal(bot,pos),logger};
        try{
          await reachBuildTarget(bot,pos,navOpts);
        }catch(navErr){
          if(navErr.code==='CANCELLED')throw navErr;
          if(!/FLIGHT_BLOCKED|BUILD_UNREACHABLE|BUILD_ACCESS|NO_PATH|NAVIGATION_TIMEOUT|collision-free flight route/i.test(`${navErr.code||''} ${navErr.message||''}`))throw navErr;
          let reached=false;
          if(!triedForceExit){
            triedForceExit=true;
            const beforeExit=bot.entity.position.clone();
            const esc=await ensureBuildAccess(bot,data,{config,memoryManager,logger,abortSignal,forceExit:true,allowedProtectionNames:allowed});
            if(esc.ok&&(esc.changed||bot.entity.position.distanceTo(beforeExit)>0.25)){
              try{await reachBuildTarget(bot,pos,navOpts);reached=true;}catch(retryErr){if(retryErr.code==='CANCELLED')throw retryErr;}
            }
          }
          if(!reached){
            const access=await require('./build-access').prepareFixtureAccess(bot,data,pos,cell,
              {config,memoryManager,logger,abortSignal,allowedProtectionNames:allowed,deadlineAt,structuralTarget:true,interactionTarget:true});
            if(!access.ok||!access.changed)throw navErr;
            await reachBuildTarget(bot,pos,navOpts);
          }
        }
        await finishPlacement(bot,pos,cell,cell.properties,{abortSignal});
        if(tillable)consecutiveSoilFailures=0;
        if(candle)consecutiveCandleFailures=0;
      }catch(error){
        if(error.code==='CANCELLED'||(!tillable&&!candle))return{ok:false,complete:false,errorCode:error.code||'BLOCK_CONFIGURATION_NOT_VERIFIED',error:error.message,remainingBlocks:missing.length};
        if(tillable){
          consecutiveSoilFailures+=1;
          deferredSoilKeys.add(`${pos.x},${pos.y},${pos.z}`);
          logger?.warn?.(`Deferred soil conversion for ${cell.block} at ${pos}: ${error.message}`);
          if(consecutiveSoilFailures>=2){
            soilLoopAborted=true;
            logger?.warn?.(`Stopping soil conversion loop after ${consecutiveSoilFailures} consecutive failures; continuing with the rest of the build.`);
          }
        }else if(candle){
          consecutiveCandleFailures+=1;
          deferredCandleKeys.add(`${pos.x},${pos.y},${pos.z}`);
          logger?.warn?.(`Deferred candle configuration for ${cell.block} at ${pos}: ${error.message}`);
          if(consecutiveCandleFailures>=2){
            candleLoopAborted=true;
            logger?.warn?.(`Stopping candle configuration loop after ${consecutiveCandleFailures} consecutive failures; continuing with the rest of the build.`);
          }
        }
      }
    }
  }
  const terrainObstructions = [];
  const seenObstructions = new Set();
  const skippedSoilKeys = new Set();
  const priorBlocks = priorProjectBlocks(project);
  for (const step of [...missing, ...(blueprint.air || [])]) {
    const pos = origin.offset(step.dx, step.dy, step.dz);
    const actual = bot.blockAt(pos);
    if (matchesBlock(actual, step, { ignoreProperties, placement: true })) continue;
    if (!actual) return { ok: false, complete: false, errorCode: 'CHUNK_NOT_LOADED', error: 'Load the original project site before resuming.', remainingBlocks: missing.length };
    if (step.block === 'farmland' && (soilLoopAborted || deferredSoilKeys.has(`${pos.x},${pos.y},${pos.z}`) || needsPendingWater(pos, step.block)) && actual.boundingBox === 'block' && ['dirt', 'grass_block', 'dirt_path', 'coarse_dirt', 'rooted_dirt'].includes(actual.name)) {
      skippedSoilKeys.add(`${pos.x},${pos.y},${pos.z}`);
      continue;
    }
    if (actual.boundingBox !== 'empty' && !['air', 'cave_air', 'void_air', 'water'].includes(actual.name) && !isReplaceableGroundCover(actual)) {
      if (actual.name === step.block) return { ok: false, complete: false, errorCode: 'PROJECT_STATE_MISMATCH',
        error: `Saved ${actual.name} state at ${pos} requires configuration or neighbor completion, not generic clearing.`,
        failedSample: [{ pos, block: step.block, expected: step.properties || step.rawBlockState, actual: actual.getProperties?.() || {} }], remainingBlocks: missing.length };
      const priorOwnBlock = priorBlocks.get(`${pos.x},${pos.y},${pos.z}`)?.has(actual.name) && !/(?:chest|barrel|furnace|smoker|crafting_table|anvil|_bed|_sign)$/.test(actual.name);
      const canAutoClear = (clearMode === 'nuke' || ((isCreative(bot) || data.clearNaturalTerrain === true || clearMode === 'terrain') &&
        (isNaturalTerrainBlock(actual.name) || priorOwnBlock))) &&
        checkBlockBreakPermission(bot, actual, config, memoryManager, { allowedProtectionNames: [ownZone(data), ...allowedProtectionNames] }).allowed;
      if (!canAutoClear) {
        return { ok: false, complete: false, errorCode: 'PROJECT_BLOCK_CONFLICT', error: `Saved design is obstructed by ${actual.name} at ${actual.position}.`,
          failedSample: [{ pos, block: step.block, expected: step.properties || step.rawBlockState || {},
            actual: { name: actual.name, properties: actual.getProperties?.() || {} }, errorCode: 'PROJECT_BLOCK_CONFLICT' }],
          remainingBlocks: missing.length };
      }
      const k = `${pos.x},${pos.y},${pos.z}`;
      if (!seenObstructions.has(k)) {
        seenObstructions.add(k);
        terrainObstructions.push(pos);
      }
    }
  }
  const deferredBuriedKeys = new Set();
  if (terrainObstructions.length > 0 && isCreative(bot)) {
    const allowedNames = [ownZone(data), ...allowedProtectionNames];
    const sweep = await clearCreativeTargets(bot, terrainObstructions, {
      config,
      memoryManager,
      logger,
      abortSignal,
      maxBlocks: config?.safety?.projectBatchPlacements || 512,
      allowedProtectionNames: allowedNames,
      durationMs: config?.safety?.creativeClearBatchDurationMs || 120000,
      exposeTarget: async (targetBot, targetPos) => {
        const { listExposedNeighbors, reachBuildTarget, prepareCreativeBreak } = require('../bot/creative');
        for (const n of listExposedNeighbors(targetBot, targetPos)) {
          if (!isNaturalTerrainBlock(n.block.name)) continue;
          const perm = checkBlockBreakPermission(targetBot, n.block, config, memoryManager, { allowedProtectionNames: allowedNames });
          if (!perm.allowed) continue;
          try {
            await reachBuildTarget(targetBot, n.pos, { config, abortSignal, timeoutMs: 4000, walkingTimeoutMs: 12000, placementGoal: require('../builder/autobuild-policy').interactionGoal(targetBot, n.pos), logger });
            await prepareCreativeBreak(targetBot);
            const oldName = n.block.name;
            await targetBot.dig(n.block, true);
            if (targetBot.blockAt(n.pos)?.name !== oldName) return true;
          } catch (_err) {
            // Try next exposed natural blocker
          }
        }
        const liveTarget = targetBot.blockAt(targetPos);
        if (!liveTarget) return false;
        const access = await require('./build-access').prepareFixtureAccess(
          targetBot,
          data,
          targetPos,
          { block: liveTarget.name, properties: liveTarget.getProperties?.() || {} },
          { config, memoryManager, logger, abortSignal, structuralTarget: true, interactionTarget: true, allowedProtectionNames: allowedNames, deadlineAt }
        );
        return Boolean(access.ok && access.changed);
      },
    });
    if (!sweep.complete) {
      if (sweep.status === 'in_progress' || (sweep.clearedCount > 0 && !['CANCELLED', 'GAME_MODE_CHANGED', 'DIMENSION_CHANGED'].includes(sweep.errorCode))) {
        return { ok: true, complete: false, status: 'in_progress', pauseReason: 'BATCH_LIMIT', placed: 0, clearedCount: sweep.clearedCount, verifiedCount: 0, remainingBlocks: missing.length };
      }
      const allReachFailures = !['CANCELLED', 'GAME_MODE_CHANGED', 'DIMENSION_CHANGED'].includes(sweep.errorCode) &&
        Array.isArray(sweep.failedSample) && sweep.failedSample.length > 0 &&
        sweep.failedCount <= sweep.failedSample.length &&
        sweep.failedSample.every(isClearReachFailure);
      if (allReachFailures) {
        for (const f of sweep.failedSample) deferredBuriedKeys.add(`${f.x},${f.y},${f.z}`);
        const hasOtherWork = missing.some(step => !deferredBuriedKeys.has(`${origin.x + step.dx},${origin.y + step.dy},${origin.z + step.dz}`) && !skippedSoilKeys.has(`${origin.x + step.dx},${origin.y + step.dy},${origin.z + step.dz}`));
        if (hasOtherWork) {
          logger?.warn?.(`Deferring ${deferredBuriedKeys.size} unreachable buried obstruction(s) (${sweep.failedSample.map(f => `(${f.x},${f.y},${f.z})`).join(', ')}); continuing with the remaining build.`);
        } else {
          return {
            ok: false,
            complete: false,
            errorCode: sweep.errorCode || 'CLEARING_BLOCKED',
            error: `Saved design clearing blocked at (${sweep.failedSample[0].x},${sweep.failedSample[0].y},${sweep.failedSample[0].z}): ${sweep.failedSample[0].reason}`,
            remainingBlocks: missing.length,
            failedSample: sweep.failedSample,
          };
        }
      } else {
        return {
          ok: false,
          complete: false,
          errorCode: sweep.errorCode || 'PROJECT_BLOCK_CONFLICT',
          error: sweep.failedSample?.[0] ? `Saved design clearing blocked at (${sweep.failedSample[0].x},${sweep.failedSample[0].y},${sweep.failedSample[0].z}): ${sweep.failedSample[0].reason}` : sweep.error || 'Could not clear terrain obstructions in saved design.',
          remainingBlocks: missing.length,
          failedSample: sweep.failedSample,
        };
      }
    }
  }
  const deferredCropKeys = new Set();
  if (skippedSoilKeys.size > 0) {
    for (const step of missing) {
      if (!['wheat', 'carrots', 'potatoes', 'beetroots'].includes(step.block)) continue;
      const pos = origin.offset(step.dx, step.dy, step.dz);
      if (skippedSoilKeys.has(`${pos.x},${pos.y - 1},${pos.z}`)) {
        deferredCropKeys.add(`${pos.x},${pos.y},${pos.z}`);
      }
    }
  }
  const skippedExecKeys = new Set([...skippedSoilKeys, ...deferredCropKeys, ...deferredCandleKeys, ...deferredBuriedKeys]);
  const execBlueprint = skippedExecKeys.size
    ? { ...blueprint, blocks: blueprint.blocks.filter(b => !skippedExecKeys.has(`${origin.x + b.dx},${origin.y + b.dy},${origin.z + b.dz}`)) }
    : blueprint;
  const result = await BlueprintEngine.executeBlueprint(bot, origin, execBlueprint, { config, memoryManager, logger, abortSignal,
    accessBlueprint: blueprint,
    // Creative obstruction clearing above is already checked and complete.
    // Carrying 'terrain' into placement disables team dispatch and repeats a
    // broad clearing pass. Workers must only receive the prepared placement phase.
    clearMode: isCreative(bot) && clearMode !== 'nuke' ? 'none' : clearMode, deadlineAt, survivalBestEffort: ignoreProperties, maxPlacements: maxPlacements ?? (config?.safety?.projectBatchPlacements || 512) });
  if (skippedExecKeys.size > 0) {
    const remainingBlocks = (typeof result.remainingBlocks === 'number' ? result.remainingBlocks : 0) + skippedExecKeys.size;
    if (result.complete || (result.ok && result.remainingBlocks === 0 && !result.failedCount)) {
      return {
        ...result,
        ok: false,
        complete: false,
        remainingBlocks,
        errorCode: pendingWaterCells.length ? 'WATER_PLACEMENT_PENDING'
          : deferredCandleKeys.size && !skippedSoilKeys.size && !deferredBuriedKeys.size ? 'CANDLE_CONFIGURATION_DEFERRED'
          : deferredBuriedKeys.size && !skippedSoilKeys.size && !deferredCandleKeys.size ? 'CLEARING_BLOCKED'
          : 'SOIL_CONVERSION_DEFERRED',
        error: pendingWaterCells.length
          ? `${skippedSoilKeys.size} farmland / ${deferredCropKeys.size} crop block(s) deferred until required water cell(s) are placed.`
          : deferredCandleKeys.size && !skippedSoilKeys.size && !deferredBuriedKeys.size
            ? `${deferredCandleKeys.size} candle block(s) deferred after configuration failed.`
            : deferredBuriedKeys.size && !skippedSoilKeys.size && !deferredCandleKeys.size
              ? `${deferredBuriedKeys.size} unreachable buried obstruction(s) remain deferred (${[...deferredBuriedKeys].join('; ')}).`
              : `${skippedSoilKeys.size} farmland / ${deferredCropKeys.size} crop / ${deferredCandleKeys.size} candle / ${deferredBuriedKeys.size} buried obstruction block(s) deferred.`,
      };
    }
    return { ...result, remainingBlocks };
  }
  return result;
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
    const protectedCells = new Set();
    if (!data.authorizedStructureBreak && context.project) {
      for (const other of context.project.components || []) {
        if (other.supersededBy || !['schematic', 'blueprint'].includes(other.kind) || !other.data?.blueprint?.blocks || !other.data.origin) continue;
        for (const blk of other.data.blueprint.blocks) {
          protectedCells.add(`${other.data.origin.x + blk.dx},${other.data.origin.y + blk.dy},${other.data.origin.z + blk.dz}`);
        }
      }
    }
    const targets = [], b = data.bounds;
    for (let y = b.maxY; y >= b.minY; y--) for (let z = b.minZ; z <= b.maxZ; z++) for (let x = b.minX; x <= b.maxX; x++) {
      const p = new Vec3(x, y, z);
      if (isOwned(p) && !protectedCells.has(`${x},${y},${z}`)) targets.push(p);
    }
    if (!targets.length && protectedCells.size) {
      return { ok: false, complete: false, errorCode: 'PROTECTED_PROJECT_CONFLICT', error: 'Refusing to clear blocks belonging to an active saved schematic/blueprint without authorizedStructureBreak: true.' };
    }
    return clearCreativeTargets(bot, targets, { ...context,
      allowedProtectionNames: data.authorizedStructureBreak ? context.allowedProtectionNames : [],
      maxBlocks: context.config?.safety?.projectBatchPlacements || 512,
      onlyBlocks: data.onlyBlocks, authorizedStructureBreak: data.authorizedStructureBreak,
      canBreak: block => !data.authorizedStructureBreak && /(?:chest|barrel|furnace|smoker|crafting_table|anvil|_bed|_door|_sign)/.test(block.name) ? { allowed: false, reason: 'Preserved station/fixture' } : { allowed: true } });
  }
  if (component.kind === 'edit') {
    const places = (data.placeTargets || []).filter(isOwned);
    const desired = new Map(places.map(p => [`${p.x},${p.y},${p.z}`, p]));
    const clears = (data.clearTargets || []).filter(p => {
      const wanted = desired.get(`${p.x},${p.y},${p.z}`), actual = bot.blockAt(new Vec3(p.x, p.y, p.z));
      return isOwned(p) && (!wanted || !matchesBlock(actual, { block: wanted.block, properties: editProperties(wanted) }));
    });
    if (!clears.length && !places.length) return { ok: true, complete: true, remainingBlocks: 0, failedCount: 0 };
    const result = await executeStructureEdits(bot, data, { ...context, expandedPlan: { clearTargets: clears, placeTargets: places, stairFlights: data.stairFlights || [], warnings: [] } });
    return recoverSavedEditAccess(bot, { ...result, complete: result.complete === true }, context);
  }
  return { ok: false, complete: false, errorCode: 'UNKNOWN_PROJECT_COMPONENT', error: 'This saved project component cannot be executed.' };
}

async function recoverSavedEditAccess(bot, result, context) {
  if (!isCreative(bot) || context.abortSignal?.aborted || result.ok || result.placedCount || result.clearedCount ||
      !result.failedSample?.length || !result.failedSample.every(f => /flight|reach|path/i.test(f.reason || ''))) return result;
  const pos = result.failedSample[0];
  const source = context.project?.components.find(c => !c.supersededBy && c.data?.origin && c.data.blueprint?.dimensions &&
    pos && pos.x >= c.data.origin.x && pos.x < c.data.origin.x + c.data.blueprint.dimensions.width &&
    pos.z >= c.data.origin.z && pos.z < c.data.origin.z + c.data.blueprint.dimensions.length);
  if (!source) return result;
  const accessOptions = { ...context, forceExit: true, allowedProtectionNames: [ownZone(source.data), ...(context.allowedProtectionNames || [])] };
  const target = result.failedSample[0], targetPos = new Vec3(target.x, target.y, target.z);
  const targets = projectTargets(context.project);
  const interactionTarget = targets.get(`${target.x},${target.y},${target.z}`)?.clear === true;
  const step = interactionTarget ? { ...target, block: bot.blockAt?.(targetPos)?.name } : target;
  const cells = [...targets.values()].filter(p => !p.clear).map(p => ({ block: p.block, properties: p.properties,
    dx: p.x - source.data.origin.x, dy: p.y - source.data.origin.y, dz: p.z - source.data.origin.z }));
  const accessData = { ...source.data, blueprint: { ...source.data.blueprint, blocks: cells } };
  const fixtureAccess = await require('./build-access').prepareFixtureAccess(bot, accessData, targetPos, step,
    { ...accessOptions, structuralTarget: true, interactionTarget, deadlineAt: Date.now() + 15000 });
  const access = fixtureAccess.ok && fixtureAccess.changed ? fixtureAccess :
    await require('./build-access').ensureBuildAccess(bot, source.data, accessOptions);
  if (!access.ok || !access.changed || context.abortSignal?.aborted) return result;
  return { ...result, ok: true, complete: false, status: 'in_progress', pauseReason: 'BUILD_ACCESS_RECOVERED',
    errorCode: undefined, error: undefined, clearedCount: access.changed,
    hint: 'Temporary matching project exit opened. Continue this exact project; its source cells must be restored before completion.' };
}
module.exports = { runBlueprint, runComponent, ownZone, recoverSavedEditAccess, isClearReachFailure };
