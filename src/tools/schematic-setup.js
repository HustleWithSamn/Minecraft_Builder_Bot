'use strict';
const {Vec3}=require('vec3');
const {projectsFor}=require('../memory/build-projects');
const {ownedZone}=require('../memory/project-state');
const {matchesConstructionBlock:matchesBlock}=require('../builder/schematic-library');
const {setupSummary}=require('../builder/staged-schematic');
const {isCreative,ensureBuildItem,reachBuildTarget,clearBody,flyTo,flyNear}=require('../bot/creative');
const {findReferenceCandidates,BlueprintEngine}=require('../planning/blueprint-engine');
const {placeBlockSafely}=require('../builder/autobuild-policy');
const cancelled=signal=>{if(signal?.aborted)throw Object.assign(new Error('Setup cancelled.'),{code:'CANCELLED'});};
async function waitUntil(predicate,signal,ms=1800){
  const end=Date.now()+ms;
  do{cancelled(signal);const value=predicate();if(value)return value;await new Promise(r=>setTimeout(r,50));}while(Date.now()<end);
  return null;
}
const typeOf=e=>String(e.name||e.mobType||'').replace(/^minecraft:/,'').toLowerCase();
const identity=e=>e.uuid||null;

function createSchematicSetupTools({config,memoryManager,logger}){
  const projects=projectsFor(memoryManager,config);
  return [{name:'setup_schematic',category:'building',timeoutMs:120000,
    description:'Continue saved creative schematic setup. phase:configuration verifies source lectern books, brewing bottle slots and crop maturity with bounded native interactions; phase:decorations places and verifies paintings, item frames and armor stands against their saved supports; no mobs are spawned in either phase. Missing source book/potion contents use documented blank books/plain bottles, preserving existing items. all includes configuration, fluids, supported entities and decorations. repair:true also handles named mob persistence and flow review. Does not replay arbitrary NBT or certify farm production.',
    parameters:{type:'object',additionalProperties:false,properties:{projectId:{type:'string'},phase:{type:'string',enum:['all','fluids','entities','configuration','decorations','verify'],default:'all'},maxActions:{type:'integer',minimum:1,maximum:8,default:4},repair:{type:'boolean',default:false}}},
    async execute({projectId,phase='all',maxActions=4,repair=false},{bot,task,abortSignal}){
      if(!isCreative(bot))return{ok:false,errorCode:'CREATIVE_REQUIRED',error:'Automatic schematic fluid/entity placement currently requires creative mode.'};
      const id=projectId||task?.progress?.projectId,project=projects?.get(id);
      if(!project)return{ok:false,errorCode:'PROJECT_NOT_FOUND',error:'Select the original saved staged project.'};
      if(task?.progress?.projectId&&task.progress.projectId!==id)return{ok:false,errorCode:'PROJECT_SWITCH_BLOCKED',error:'Setup must use the project selected by the current task.'};
      if(project.dimension!==bot.game?.dimension||project.version!==bot.version)return{ok:false,errorCode:'PROJECT_WORLD_MISMATCH',error:'Return to the saved server, dimension and Minecraft version.'};
      const components=project.components.filter(c=>!c.supersededBy&&c.data.blueprint?.staged);
      if(!components.length)return{ok:false,errorCode:'STAGED_PROJECT_REQUIRED',error:'This project has no staged setup manifest.'};
      for(const component of components)require('../builder/source-configuration').ensureSourceRequirements(component.data.blueprint);
      repair=repair||components.some(c=>c.data.blueprint.setupRepairEnabled===true);
      const allowed=components.map(c=>ownedZone(c.data));
      let actions=0,verified=0,spawned=0,inspections=0,batchLimited=false,flowSurveyPending=false;
      if(task){task.progress||={};task.progress.setupReviewRunId||=require('node:crypto').randomUUID();}
      const reviewRun=task?.id||task?.progress?.setupReviewRunId||require('node:crypto').randomUUID();
      const repairAuthorized=repair&&task?.progress?.setupRepairAuthorized===true;
      let completion={actions:0,repaired:0,issues:[],more:false};
      let decorationResult=null;
      const deadline=Date.now()+45000;
      const save=()=>projects.save(project);
      const recoverCurrentAccess=async()=>{
        if(clearBody(bot,bot.entity.position))return;
        const component=components.find(c=>c.data.blueprint.blocks.some(cell=>Math.abs(c.data.origin.x+cell.dx-bot.entity.position.x)<3&&Math.abs(c.data.origin.y+cell.dy-bot.entity.position.y)<3&&Math.abs(c.data.origin.z+cell.dz-bot.entity.position.z)<3));
        if(!component)throw Object.assign(new Error(`Bot body is obstructed at ${bot.entity.position}, outside the saved structure. Move it into clear space; no foreign blocks were changed.`),{code:'BUILD_ACCESS_BLOCKED'});
        const result=await require('../planning/build-access').ensureBuildAccess(bot,component.data,{config,memoryManager,logger,abortSignal,allowedProtectionNames:allowed,
          onBeforeBreak:async(_block,cell)=>{
            component.data.setupAccess||=[];
            if(!component.data.setupAccess.some(c=>c.dx===cell.dx&&c.dy===cell.dy&&c.dz===cell.dz))component.data.setupAccess.push(cell);
            save();
          }});
        if(!result.ok)throw Object.assign(new Error(result.error||'Setup access recovery was cancelled.'),{code:result.errorCode||'BUILD_ACCESS_BLOCKED'});
      };
      const restoreAccess=async component=>{
        const cells=component.data.setupAccess||[];
        if(!cells.length)return;
        cancelled(abortSignal);
        const restored=await BlueprintEngine.executeBlueprint(bot,new Vec3(component.data.origin.x,component.data.origin.y,component.data.origin.z),
          {name:component.data.blueprint.name,blocks:cells},{config,memoryManager,logger,abortSignal,registerStructure:false,accessBlueprint:component.data.blueprint,deadlineAt:Date.now()+25000});
        if(!restored.complete)throw Object.assign(new Error(`A temporary setup opening is saved but not yet restored (${restored.errorCode||restored.pauseReason||'unverified'}): ${JSON.stringify(restored.failedSample?.[0]||{})}. Resume setup before further actions.`),{code:'SETUP_ACCESS_RESTORE_PENDING'});
        component.data.setupAccess=[];save();
      };
      const reachSetup=async(pos,ref,component)=>{
        const checkBudget=()=>{cancelled(abortSignal);if(Date.now()+1000>=deadline)throw Object.assign(new Error('Saved setup batch time reached; continue from the same cell.'),{code:'SETUP_BATCH_LIMIT'});};
        checkBudget();
        await recoverCurrentAccess();
        let reachError;
        const timeoutMs=Math.min(deadline-Date.now(),Math.max(12000,Math.ceil(bot.entity.position.distanceTo(pos)/6)*1000+5000));
        try{return await reachBuildTarget(bot,pos,{...ref,config,abortSignal,timeoutMs,deadlineAt:deadline,logger});}
        catch(error){if(abortSignal?.aborted||!['BUILD_UNREACHABLE','FLIGHT_BLOCKED','FLIGHT_TIMEOUT','FLIGHT_NOT_VERIFIED'].includes(error.code))throw error;reachError=error;}
        checkBudget();
        if(ref.placementGoal){
          const nav=require('../bot/creative'),{interactionGoal}=require('../builder/autobuild-policy');
          const optimistic=nav.currentReachMap(bot,pos,{deadlineAt:deadline,abortSignal});
          // A virtual door route has already failed above. Re-survey actual
          // closed-door collisions before deciding whether a source hatch can
          // help; reusing the optimistic map hides the sealed room indefinitely.
          const map=optimistic?new(require('../bot/reach-map').ReachMap)(bot,
            {minX:optimistic.min.x,minY:optimistic.min.y,minZ:optimistic.min.z,maxX:optimistic.min.x+optimistic.w-1,maxY:optimistic.min.y+optimistic.h/2-1,maxZ:optimistic.min.z+optimistic.l-1},
            {clearBody,clearSegment:(view,a,b)=>clearBody(view,a.plus(b).scaled(.5))&&clearBody(view,b)}).flood(bot.entity.position,{deadlineAt:deadline,abortSignal}):null;
          const accept=view=>{const goal=interactionGoal(view,pos);return stand=>Boolean(goal?.getFaceAndRef(stand.offset(0,bot.entity.eyeHeight??1.62,0)));};
          if(map&&!map.findStand(pos,accept(bot))){
            const opened=await require('../planning/build-access').openSealedAccess(bot,component.data,pos,map,accept,
              {config,memoryManager,logger,abortSignal,deadlineAt:deadline,allowedProtectionNames:allowed,onBeforeBreak:async(_block,cell)=>{
                component.data.setupAccess||=[];if(!component.data.setupAccess.some(c=>c.dx===cell.dx&&c.dy===cell.dy&&c.dz===cell.dz))component.data.setupAccess.push(cell);save();
              }});
            if(opened?.length){nav.invalidateReachMap(bot);return reachBuildTarget(bot,pos,{...ref,config,abortSignal,deadlineAt:deadline,timeoutMs:12000,logger});}
          }
        }
        const openings=[];
        for(let y=Math.floor(pos.y)+1;y<=Math.floor(pos.y)+3;y++){
          const at=new Vec3(Math.floor(pos.x),y,Math.floor(pos.z)),live=bot.blockAt(at);
          if(!live)throw Object.assign(new Error('Setup access column is unloaded.'),{code:'SETUP_UNLOADED'});
          if(['air','cave_air','void_air','water','bubble_column'].includes(live.name))continue;
          const cell=component.data.blueprint.blocks.find(c=>component.data.origin.x+c.dx===at.x&&component.data.origin.y+c.dy===at.y&&component.data.origin.z+c.dz===at.z);
          if(!cell||!['glass','smooth_stone','smooth_stone_slab','stone'].includes(live.name)||!matchesBlock(live,cell))throw Object.assign(new Error(`Preserved non-roof block at ${at}; cannot open setup access.`),{code:'SETUP_ACCESS_BLOCKED'});
          safePosition(at);openings.push(cell);
        }
        if(!openings.length){
          // Open basins have no roof to remove. Approach above the target rather
          // than treating a navigation timeout or water surface as an enclosure.
          for(const height of [2,1]){
            checkBudget();
            const approach=pos.floored().offset(0.5,height,0.5);
            if(!clearBody(bot,approach))continue;
            try{
              await flyTo(bot,approach,{abortSignal,timeoutMs:Math.min(12000,deadline-Date.now()),maxDistance:config?.safety?.maxNavigationDistance||150});
              checkBudget();
              return await reachBuildTarget(bot,pos,{...ref,config,abortSignal,timeoutMs:Math.min(6000,deadline-Date.now()),deadlineAt:deadline});
            }catch(error){
              if(abortSignal?.aborted||!['BUILD_UNREACHABLE','FLIGHT_BLOCKED','FLIGHT_TIMEOUT','FLIGHT_NOT_VERIFIED'].includes(error.code))throw error;
              reachError=error;
            }
          }
          checkBudget();
          throw Object.assign(new Error(`Cannot reach setup cell ${pos} from an open approach (${reachError.code}: ${reachError.message}). No roof or structure was removed.`),{code:'SETUP_ACCESS_UNREACHABLE'});
        }
        for(const cell of openings.slice().reverse()){
          cancelled(abortSignal);
          const at=new Vec3(component.data.origin.x+cell.dx,component.data.origin.y+cell.dy,component.data.origin.z+cell.dz);
          await reachBuildTarget(bot,at,{config,abortSignal,timeoutMs:6000,deadlineAt:deadline});
          component.data.setupAccess||=[];
          if(!component.data.setupAccess.some(c=>c.dx===cell.dx&&c.dy===cell.dy&&c.dz===cell.dz))component.data.setupAccess.push(cell);
          save(); // Record the original cell before opening it.
          await require('../bot/creative').prepareCreativeBreak(bot);cancelled(abortSignal);await bot.dig(bot.blockAt(at));
          if(!['air','cave_air','void_air'].includes(bot.blockAt(at)?.name))throw Object.assign(new Error('Setup opening was not confirmed.'),{code:'SETUP_ACCESS_BLOCKED'});
        }
        return reachBuildTarget(bot,pos,{...ref,config,abortSignal,timeoutMs:6000,deadlineAt:deadline});
      };
      const entries=components.flatMap(c=>c.data.blueprint.setupManifest.map(entry=>({entry,component:c,pos:new Vec3(c.data.origin.x+entry.offset.x,c.data.origin.y+entry.offset.y,c.data.origin.z+entry.offset.z)})));
      const fluids=entries.filter(x=>x.entry.kind==='special_block'&&['water','lava','bubble_column'].includes(x.entry.type));
      const entities=entries.filter(x=>x.entry.kind==='entity');
      if(entries.some(x=>![x.pos.x,x.pos.y,x.pos.z].every(Number.isFinite)))return{ok:false,errorCode:'SETUP_INVALID_POSITION',error:'Saved setup contains invalid coordinates.'};
      const safePosition=pos=>{
        const block=bot.blockAt(pos.floored());
        if(!block)throw Object.assign(new Error(`Setup position ${pos} is unloaded.`),{code:'SETUP_UNLOADED'});
        if(memoryManager.isProtectedPosition(pos,project.dimension,{ignoredZoneNames:allowed}).protected)throw Object.assign(new Error(`Foreign protection at ${pos}.`),{code:'PROTECTED_AREA_CONFLICT'});
        return block;
      };
      const verifyFluids=()=>{
        for(const {entry,pos}of fluids){
          const actual=bot.blockAt(pos);
          const expected=entry.data;
          // Always retain the CURRENT observation, including mismatches. A prior
          // successful observation must not disguise a subsequently changed flow.
          entry.observation={name:actual?.name||'unloaded',properties:actual?.getProperties?.()||{}};
          if(matchesBlock(actual,expected)){
            if(entry.status!=='verified')verified++;
            entry.status='verified';entry.observation={name:actual.name,properties:actual.getProperties?.()||{}};
          }else if(repair&&entry.type==='water'&&Number(expected.properties?.level)>0&&actual?.name==='water'){
            entry.status='adapted';entry.reason='Water presence verified; live hydraulic level differs from the exported snapshot. Exact difference retained as a functional flow warning.';
          }else if(['verified','adapted'].includes(entry.status))entry.status='pending';
        }
      };
      try{await recoverCurrentAccess();for(const c of components)await restoreAccess(c);}catch(error){save();return{ok:false,errorCode:error.code==='CANCELLED'?'CANCELLED':'SCHEMATIC_SETUP_REQUIRED',causeCode:error.code||'SETUP_ACCESS_RESTORE_PENDING',error:`Setup access at ${bot.entity.position}: ${error.message} Saved openings and setup progress are preserved.`,projectId:id,complete:false};}
      // Validate the complete structure before introducing fluids or mobs. No
      // arbitrary commands, block substitutions or generic protection overrides.
      for(const c of ['configuration','decorations'].includes(phase)?[]:components)for(const cell of c.data.blueprint.blocks){
        cancelled(abortSignal);
        const p=new Vec3(c.data.origin.x+cell.dx,c.data.origin.y+cell.dy,c.data.origin.z+cell.dz);
        const configured=require('../builder/source-configuration').structuralCell(cell);
        const structural=cell.block.endsWith('_bed')?{...configured,properties:Object.fromEntries(Object.entries(configured.properties||{}).filter(([key])=>key!=='occupied'))}:configured;
        const actual=safePosition(p);
        const {isCoveredDecayedGrass,isSnowCoveredSubstrate}=require('../builder/state-policy');
        if(!matchesBlock(actual,structural)&&!isCoveredDecayedGrass(bot,p,structural,actual)&&!isSnowCoveredSubstrate(bot,p,structural,actual))return{ok:false,complete:false,errorCode:'SETUP_STRUCTURE_INCOMPLETE',
          error:`Saved structure mismatch at ${p}: expected ${JSON.stringify(structural)}, actual ${JSON.stringify({name:actual.name,properties:actual.getProperties?.()||{}})}. Resume construction before setup.`,
          failedSample:[{pos:p,block:cell.block,expected:structural.properties,actual:{name:actual.name,properties:actual.getProperties?.()||{}}}]};
      }
      if(task){task.progress||={};task.progress.localSchematicSetup=null;task.progress.localProjectPending=false;}
      let fixtureConfiguration={more:false,actions:0,verified:0};
      if(['configuration','all','verify'].includes(phase)){
        const nav=require('../bot/creative');
        for(const component of components)require('../planning/access-planner').prepareReachBounds(bot,new Vec3(component.data.origin.x,component.data.origin.y,component.data.origin.z),component.data.blueprint,nav.setReachBounds,nav.invalidateReachMap);
        let result;
        try{result=await require('../builder/source-configuration').configureSourceRequirements({bot,components,abortSignal,deadline,maxActions,save,reach:reachSetup,safePosition,wait:waitUntil,
          verifyOnly:phase==='verify',canBreak:block=>require('../utils/safety').checkBlockBreakPermission(bot,block,config,memoryManager,{allowedProtectionNames:allowed}).allowed});}
        catch(error){save();return{ok:false,complete:false,errorCode:error.code||'CONFIGURATION_UNVERIFIED',error:error.message,projectId:id};}
        for(const component of components){try{await restoreAccess(component);}catch(error){save();return{ok:false,complete:false,errorCode:error.code||'SETUP_ACCESS_RESTORE_PENDING',error:error.message,projectId:id,...result,configurationComplete:false};}}
        save();
        fixtureConfiguration=result;actions+=result.actions;verified+=result.verified;
        if(phase==='configuration'){
        if(task)task.progress.localSchematicSetup=result.more?{projectId:id,phase:'configuration',maxActions}:null;
        return{ok:result.configurationComplete||result.more,complete:false,status:result.configurationComplete?'configuration_verified':result.more?'in_progress':'setup_required',
          ...(!result.configurationComplete&&!result.more?{errorCode:'SCHEMATIC_SETUP_REQUIRED',error:'Source fixture/crop requirements remain unverified; observations and reasons are saved.'}:{}),projectId:id,...result};
        }
      }
      const decorationTypes=new Set(['minecraft:painting','minecraft:item_frame','minecraft:armor_stand']);
      const hasPendingDecorations=entities.some(x=>decorationTypes.has(x.entry.type)&&x.entry.status!=='verified');
      if(phase==='decorations'){
        let result;
        try{result=await require('../builder/schematic-decorations').setupDecorations({bot,project,components,config,memoryManager,abortSignal,save,maxActions,deadline,logger});}
        catch(error){save();return{ok:false,complete:false,errorCode:error.code||'DECORATION_SETUP_FAILED',error:error.message,projectId:id};}
        for(const component of components){try{await restoreAccess(component);}catch(error){save();return{ok:false,errorCode:error.code||'SETUP_ACCESS_RESTORE_PENDING',error:error.message,projectId:id,...result,decorationsComplete:false,complete:false};}}
        save();
        const failed=result.results.some(r=>r.error);
        const more=!result.complete&&!failed&&result.actions>0;
        if(task)task.progress.localSchematicSetup=more?{projectId:id,phase:'decorations',maxActions}:null;
        return{ok:result.complete||more,status:result.complete?'decorations_verified':more?'in_progress':'setup_required',
          ...(!result.complete&&!more?{errorCode:'SCHEMATIC_SETUP_REQUIRED',error:`Decoration setup stopped with ${result.pending} decoration(s) remaining${failed?`: ${result.results.find(r=>r.error)?.error}`:''}.`}:{}),
          projectId:id,...result,decorationsComplete:result.complete,complete:false};
      }
      if(repair){for(const c of components)c.data.blueprint.setupRepairEnabled=true;save();}
      try{
        for(const x of [...fluids,...entities]){cancelled(abortSignal);safePosition(x.pos);}
        verifyFluids();
        for(const {entry,pos}of entities)if(!decorationTypes.has(entry.type)&&entry.spawn?.uuid){
          const found=Object.values(bot.entities||{}).some(e=>identity(e)===entry.spawn.uuid&&e.position?.distanceTo(pos)<=4&&typeOf(e)===String(entry.type).replace(/^minecraft:/,''));
          if(found){entry.status='verified';entry.spawn.review={run:reviewRun,state:'verified',visited:entry.spawn.review?.run===reviewRun&&entry.spawn.review?.visited===true,at:new Date().toISOString()};}
          else if(entry.spawn.review?.run!==reviewRun||entry.spawn.review?.state!=='verified'||!entry.spawn.review?.visited)entry.status='pending';
        }
        if(['all','fluids'].includes(phase))for(const {entry,pos,component}of fluids){
          cancelled(abortSignal);
          if(actions>=maxActions||Date.now()>=deadline)break;
          if(entry.status==='verified'||(entry.type!=='bubble_column'&&Number(entry.data.properties?.level)!==0))continue;
          const existing=safePosition(pos);
          if(!['air','cave_air','void_air','water','lava','bubble_column'].includes(existing.name))throw Object.assign(new Error(`Preserved ${existing.name} at fluid position ${pos}.`),{code:'SETUP_BLOCK_CONFLICT'});
          if(entry.type!=='lava'&&/nether/.test(project.dimension))throw Object.assign(new Error('Water cannot be placed in the Nether.'),{code:'SETUP_DIMENSION_UNSUPPORTED'});
          const itemName=entry.type==='lava'?'lava_bucket':'water_bucket';
          const refs=findReferenceCandidates(bot,pos,{},'stone');
          if(!refs.length)throw Object.assign(new Error(`No source-placement support at ${pos}.`),{code:'SETUP_NO_REFERENCE'});
          let confirmed=false;
          // A bucket has no block acknowledgement. Reobserve before each bounded
          // retry so a delayed source update never causes another interaction.
          for(let attempt=0;attempt<3&&!confirmed&&Date.now()<deadline;attempt++){
            cancelled(abortSignal);
            if(matchesBlock(bot.blockAt(pos),entry.data)){confirmed=true;break;}
            const current=safePosition(pos);
            if(!['air','cave_air','void_air','water','lava','bubble_column'].includes(current.name))throw Object.assign(new Error(`Preserved ${current.name} at fluid position ${pos}.`),{code:'SETUP_BLOCK_CONFLICT'});
            const available=findReferenceCandidates(bot,pos,{},'stone');
            if(!available.length)break;
            const ref=available[attempt%available.length];
            await reachSetup(pos,ref,component);
            const item=await ensureBuildItem(bot,itemName,{abortSignal});await bot.equip(item,'hand');
            cancelled(abortSignal);
            await bot.lookAt(ref.referenceBlock.position.offset(0.5,0.5,0.5).plus(ref.faceVector.scaled(0.5)),true);
            // Let movement/rotation reach the server before its bucket raycast.
            await new Promise(r=>setTimeout(r,200));cancelled(abortSignal);
            if(matchesBlock(bot.blockAt(pos),entry.data)){confirmed=true;break;}
            if(typeof bot.activateItem!=='function')throw Object.assign(new Error('Bucket interaction API is unavailable.'),{code:'SETUP_API_UNAVAILABLE'});
            bot.activateItem(false);actions++;
            confirmed=Boolean(await waitUntil(()=>matchesBlock(bot.blockAt(pos),entry.data),abortSignal,Math.min(entry.type==='bubble_column'?6000:4000,Math.max(0,deadline-Date.now()))));
            if(!confirmed)logger?.warn?.(`Fluid setup at ${pos}: attempt ${attempt+1}/3 did not match; expected ${JSON.stringify(entry.data.properties)}, actual ${JSON.stringify({name:bot.blockAt(pos)?.name,properties:bot.blockAt(pos)?.getProperties?.()||{}})}.`);
          }
          if(!confirmed){
            if(Date.now()+1000>=deadline)throw Object.assign(new Error('Setup batch time reached while observing fluid; resume the saved cell.'),{code:'SETUP_BATCH_LIMIT'});
            const actual=bot.blockAt(pos);
            throw Object.assign(new Error(`Source/bubble state was not confirmed at ${pos} after bounded bucket retries; expected ${JSON.stringify({name:entry.type,properties:entry.data.properties})}, actual ${JSON.stringify({name:actual?.name,properties:actual?.getProperties?.()||{}})}. Saved progress preserved.`),{code:'SETUP_FLUID_NOT_VERIFIED'});
          }
          verifyFluids();save();await restoreAccess(component);
        }
        verifyFluids();
        const sourcesDone=()=>fluids.filter(x=>x.entry.type==='bubble_column'||Number(x.entry.data.properties?.level)===0).every(x=>x.entry.status==='verified');
        if(sourcesDone()&&fluids.some(x=>x.entry.status!=='verified'))await waitUntil(()=>{verifyFluids();return fluids.every(x=>x.entry.status==='verified');},abortSignal,Math.min(6000,Math.max(0,deadline-Date.now())));
        const missingWater=()=>fluids.filter(x=>x.entry.type==='water'&&Number(x.entry.data.properties?.level)>0&&bot.blockAt(x.pos)?.name!=='water');
        // Chunk data can be loaded without nearby fluid ticks having settled.
        // Revisit dry flow regions twice at most; never pour buckets into every
        // flowing cell (that would turn a farm's streams into source pools).
        if(phase!=='verify'&&sourcesDone()&&missingWater().length){
          const missing=missingWater(),component=missing[0].component;
          const signature=JSON.stringify(missing.map(x=>[x.entry.id,x.entry.observation]));
          const survey=component.data.setupFlowSurvey;
          const round=survey?.signature===signature?survey.round:0;
          if(round<2){
            const target=missing.slice().sort((a,b)=>a.pos.distanceTo(bot.entity.position)-b.pos.distanceTo(bot.entity.position))[0];
            if(Date.now()+1000>=deadline)throw Object.assign(new Error('Flow survey continues in the next local batch.'),{code:'SETUP_BATCH_LIMIT'});
            await flyNear(bot,target.pos.offset(0.5,2,0.5),{range:1.5,abortSignal,timeoutMs:Math.min(10000,deadline-Date.now()),maxDistance:config?.safety?.maxNavigationDistance||150});
            await waitUntil(()=>{verifyFluids();return !missingWater().length;},abortSignal,Math.min(6000,Math.max(0,deadline-Date.now())));
            component.data.setupFlowSurvey={signature,round:round+1};save();
            flowSurveyPending=missingWater().length>0&&round+1<2;
          }
        }
        // Exact stream levels remain pending. Water presence permits the
        // independent entity-placement stage, but does not certify flow/farm
        // function. Sources, lava and bubble states still require exact matches.
        const fluidPlacementReady=()=>fluids.every(x=>x.entry.status==='verified'||
          (x.entry.type==='water'&&Number(x.entry.data.properties?.level)>0&&bot.blockAt(x.pos)?.name==='water'));
        if(phase==='entities'&&!fluidPlacementReady())throw Object.assign(new Error('Source, lava, bubble or missing-water checks still block entity placement.'),{code:'SETUP_FLUIDS_PENDING'});
        if(['all','entities'].includes(phase)&&fluidPlacementReady()){
          // Finish unplaced mobs before checking old UUIDs. A missing old mob
          // must not prevent independent unfinished placement elsewhere.
          for(const {entry,component,pos}of entities.slice().sort((a,b)=>Number(Boolean(a.entry.spawn?.uuid))-Number(Boolean(b.entry.spawn?.uuid)))){
            cancelled(abortSignal);
            if(actions>=maxActions||Date.now()>=deadline)break;
            const type=String(entry.type).replace(/^minecraft:/,'');
            if(!['villager','zombie'].includes(type))continue;
            if(entry.accessReview?.run===reviewRun)continue;
            if(inspections>=2)break;
            try{
            // Villagers walk around their bed pod. Identity is stable; their
            // exact schematic snapshot position is not. Never reuse another
            // manifest entry's assigned UUID when reconciling an old attempt.
            const assigned=new Set(entities.filter(x=>x.entry!==entry).map(x=>x.entry.spawn?.uuid).filter(Boolean));
            const present=Object.values(bot.entities||{}).filter(e=>e.position&&typeOf(e)===type&&identity(e)&&e.position.distanceTo(pos)<=4);
            if(entry.spawn?.uuid){
              const recorded=()=>Object.values(bot.entities||{}).find(e=>identity(e)===entry.spawn.uuid&&typeOf(e)===type&&e.position);
              let found=recorded();
              if(found?.position.distanceTo(pos)<=4){entry.status='verified';entry.spawn.review={run:reviewRun,state:'verified',visited:entry.spawn.review?.run===reviewRun&&entry.spawn.review?.visited===true,at:new Date().toISOString()};continue;}
              if(!found&&entry.spawn.review?.run===reviewRun&&entry.spawn.review.state==='verified'&&entry.spawn.review.visited)continue;
              entry.status='pending';
              if(entry.spawn.review?.run===reviewRun&&entry.spawn.review.state!=='verified')continue;
              if(inspections>=2||Date.now()+1500>=deadline)break;
              let state='moved',detail=null;
              if(!found){
                try{
                  // Loaded block data does not imply entity tracking. Visit
                  // above the saved pod and wait for entity spawn packets.
                  await flyNear(bot,pos.floored().offset(0.5,3,0.5),{range:2.5,abortSignal,timeoutMs:Math.min(12000,deadline-Date.now()),maxDistance:config?.safety?.maxNavigationDistance||150});
                  found=await waitUntil(recorded,abortSignal,Math.min(2500,Math.max(0,deadline-Date.now())));
                  state=found?(found.position.distanceTo(pos)<=4?'verified':'moved'):'not_observed_after_visit';
                }catch(error){
                  if(abortSignal?.aborted||error.code==='CANCELLED')throw error;
                  if(!['FLIGHT_BLOCKED','FLIGHT_TIMEOUT','FLIGHT_NOT_VERIFIED','FLIGHT_TOO_FAR','BUILD_UNREACHABLE'].includes(error.code))throw error;
                  state='unloaded_or_inaccessible';detail=error.message;
                }
              }
              inspections++;
              entry.spawn.review={run:reviewRun,state,visited:true,position:found?.position?{x:found.position.x,y:found.position.y,z:found.position.z}:null,detail,at:new Date().toISOString()};
              if(state==='verified'){entry.status='verified';verified++;}
              else logger?.warn?.(`Recorded ${type} at ${pos}: ${state}; UUID retained, no replacement egg used. Continuing other setup.`);
              save();continue;
            }
            if(entry.spawn?.attempted){
              const candidates=present.filter(e=>!(entry.spawn.before||[]).includes(identity(e))&&!assigned.has(identity(e)));
              if(candidates.length!==1)throw Object.assign(new Error(`Uncertain previous spawn for ${entry.id}; inspect it before retrying. No duplicate spawned.`),{code:'SETUP_ENTITY_UNCONFIRMED'});
              entry.spawn.uuid=identity(candidates[0]);
            }else{
              safePosition(pos);const {floor,target}=require('../builder/setup-completion').resolveSpawnSupport(bot,component,pos);
              await reachSetup(target,{referenceBlock:floor,faceVector:new Vec3(0,1,0)},component);
              await bot.equip(await ensureBuildItem(bot,`${type}_spawn_egg`,{abortSignal}),'hand');
              cancelled(abortSignal);
              if(typeof bot._genericPlace!=='function')throw Object.assign(new Error('Native spawn-egg item interaction is unavailable.'),{code:'SETUP_API_UNAVAILABLE'});
              entry.spawn={attempted:true,before:Object.values(bot.entities||{}).map(identity).filter(Boolean),observedUuids:[]};save(); // Persist BEFORE sending the action.
              const observed=new Set();
              const observe=e=>{
                const uuid=identity(e);
                if(!e.position||typeOf(e)!==type||!uuid||entry.spawn.before.includes(uuid)||assigned.has(uuid)||e.position.distanceTo(pos)>1.75||observed.has(uuid))return;
                observed.add(uuid);entry.spawn.observedUuids=[...observed];save();
              };
              const scan=()=>{
                for(const e of Object.values(bot.entities||{}))observe(e);
                const fresh=Object.values(bot.entities||{}).filter(e=>observed.has(identity(e))&&typeOf(e)===type&&e.position?.distanceTo(pos)<=4);
                return observed.size===1&&fresh.length===1?fresh[0]:null;
              };
              let found;
              bot.on?.('entitySpawn',observe);
              try{
                cancelled(abortSignal);
                // Egg use produces entity packets, not blockUpdate. Observe
                // before sending and retain identities even if mobs walk away.
                found=await require('../planning/entity-action-receipt').journalEntitySpawn({bot,memoryManager,project,component,entry,pos,abortSignal,observe:scan},async()=>{
                  await placeBlockSafely(bot,floor,new Vec3(0,1,0),{waitForBlockUpdate:false,options:{delta:new Vec3(pos.x-Math.floor(pos.x),1,pos.z-Math.floor(pos.z)),forceLook:true,swingArm:'right'}});
                  actions++;
                  return waitUntil(scan,abortSignal,4000);
                });
              }finally{bot.removeListener?.('entitySpawn',observe);}
              if(!found)throw Object.assign(new Error(`No unique new ${type} confirmed at ${pos}; spawn attempt saved to prevent duplication.`),{code:'SETUP_ENTITY_UNCONFIRMED'});
              entry.spawn.uuid=identity(found);spawned++;
            }
            entry.status='verified';entry.reason='Entity placement confirmed by a newly observed UUID; saved configuration is tracked separately.';
            const configId=`configuration-${entry.id}`;
            if(!component.data.blueprint.setupManifest.some(x=>x.id===configId))component.data.blueprint.setupManifest.push({id:configId,kind:'entity_configuration',type:entry.type,offset:entry.offset,status:'pending',data:entry.data,entityUuid:entry.spawn.uuid,reason:'Spawn eggs do not reproduce saved custom names, persistence flags, attributes or brain/NBT data. Configuration and farm function remain unverified.'});
            save();await restoreAccess(component);
            }catch(error){
              if(abortSignal?.aborted||error.code==='CANCELLED')throw error;
              if(!['FLIGHT_BLOCKED','FLIGHT_TIMEOUT','FLIGHT_NOT_VERIFIED','FLIGHT_TOO_FAR','BUILD_UNREACHABLE','BUILD_ACCESS_BLOCKED','SETUP_ACCESS_BLOCKED','SETUP_ACCESS_UNREACHABLE','SETUP_ENTITY_NO_FLOOR','SETUP_UNLOADED'].includes(error.code))throw error;
              entry.status='pending';entry.accessReview={run:reviewRun,state:'access_blocked',code:error.code,detail:error.message,from:{x:bot.entity.position.x,y:bot.entity.position.y,z:bot.entity.position.z},at:new Date().toISOString()};
              inspections++;save();await restoreAccess(component);
              logger?.warn?.(`Setup ${entry.id} (${type}) at ${pos} deferred: ${error.code}: ${error.message}. Continuing other pods; no replacement spawned.`);
            }
          }
        }
        if(phase==='all'&&hasPendingDecorations&&actions<maxActions&&Date.now()+5000<deadline){
          decorationResult=await require('../builder/schematic-decorations').setupDecorations({bot,project,components,config,memoryManager,abortSignal,save,maxActions:Math.max(0,maxActions-actions),deadline,logger});
          actions+=decorationResult.actions;
          for(const c of components)await restoreAccess(c);
        }
        if(repair&&phase!=='verify'){
          completion=await require('../builder/setup-completion').completeSetup({bot,memoryManager,project,components,entities,reviewRun,repairAuthorized,remainingActions:Math.max(0,maxActions-actions),deadline,abortSignal,save,reach:reachSetup,wait:waitUntil,logger});
          actions+=completion.actions;verified+=completion.repaired;
          for(const c of components)await restoreAccess(c);
        }
        save();
      }catch(error){
        if(!abortSignal?.aborted)for(const c of components){try{await restoreAccess(c);}catch(_err){/* Persistent opening remains in the project for next resume. */}}
        save();
        if(error.code==='SETUP_BATCH_LIMIT'&&(actions>0||verified>0))batchLimited=true;
        else return{ok:false,complete:false,errorCode:error.code||'SETUP_EXECUTION_ERROR',error:error.message,projectId:id,actions,verified,spawned,functionalVerified:false};}
      const remainingSources=fluids.filter(x=>x.entry.status!=='verified'&&(x.entry.type==='bubble_column'||Number(x.entry.data.properties?.level)===0)).length;
      const needsPlacement=x=>['minecraft:villager','minecraft:zombie','villager','zombie'].includes(x.entry.type)&&(!x.entry.spawn?.uuid||(repairAuthorized&&x.entry.status!=='verified'&&x.entry.spawn.review?.state==='not_observed_after_visit'));
      const remainingEntities=entities.filter(needsPlacement).length;
      const remainingPlaceableEntities=entities.filter(x=>needsPlacement(x)&&x.entry.accessReview?.run!==reviewRun&&x.entry.repairIssue?.run!==reviewRun).length;
      const pendingReviews=entities.some(x=>!decorationTypes.has(x.entry.type)&&x.entry.spawn?.uuid&&x.entry.status!=='verified'&&x.entry.spawn.review?.run!==reviewRun);
      const remainingDecorations=entities.filter(x=>decorationTypes.has(x.entry.type)&&x.entry.status!=='verified').length;
      const decorationMore=Boolean(decorationResult&&!decorationResult.complete&&decorationResult.actions>0);
      const more=phase!=='verify'&&(fixtureConfiguration.more||decorationMore||completion.more||flowSurveyPending||(['all','entities'].includes(phase)&&pendingReviews&&(inspections>0||actions>0||batchLimited))||((actions>0||batchLimited||inspections>0)&&((['all','fluids'].includes(phase)&&remainingSources>0)||(['all','entities'].includes(phase)&&remainingPlaceableEntities>0))));
      for(const component of components)for(const entry of component.data.blueprint.setupManifest){
        if(entry.kind!=='growth_state'||entry.status!=='pending')continue;
        const pos=new Vec3(component.data.origin.x+entry.offset.x,component.data.origin.y+entry.offset.y,component.data.origin.z+entry.offset.z);
        if(matchesBlock(bot.blockAt(pos),entry.data)){entry.status='verified';entry.reason='Natural growth now matches the saved source.';verified++;}
      }
      save();
      const setup=components.map(c=>setupSummary(c.data.blueprint,c.data.origin));
      const pendingGrowth=components.reduce((n,c)=>n+c.data.blueprint.setupManifest.filter(e=>e.kind==='growth_state'&&e.status==='pending').length,0);
      if(task){task.progress.schematicSetup={pendingCount:setup.reduce((n,s)=>n+s.pendingCount,0)};task.progress.localSchematicSetup=more?{projectId:id,phase,maxActions,repair}:null;task.progress.setupVerifiedCount=(task.progress.setupVerifiedCount||0)+verified+spawned;task.progress.setupInspectionCount=(task.progress.setupInspectionCount||0)+inspections;}
      const unverifiedFluids=fluids.filter(x=>!['verified','adapted'].includes(x.entry.status));
      const fluidIssues=unverifiedFluids.map(x=>({position:x.pos,expected:{name:x.entry.type,properties:x.entry.data.properties},actual:x.entry.observation,issue:bot.blockAt(x.pos)?.name===x.entry.type?'state_mismatch':'missing_or_wrong_fluid'}));
      if(fluidIssues.length)logger?.warn?.(`Setup fluid review: ${fluidIssues.length} unmatched cells; ${JSON.stringify(fluidIssues.slice(0,5))}`);
      const entityIssues=entities.filter(x=>!decorationTypes.has(x.entry.type)&&x.entry.status!=='verified'&&(x.entry.spawn?.uuid||x.entry.accessReview)).map(x=>({id:x.entry.id,type:x.entry.type,uuid:x.entry.spawn?.uuid||null,expectedPosition:x.pos,review:x.entry.repairIssue?.run===reviewRun?x.entry.repairIssue:x.entry.accessReview||x.entry.spawn?.review||{state:'pending_visit'}}));
      const flowWarnings=fluids.filter(x=>x.entry.status==='adapted').map(x=>({position:x.pos,expected:x.entry.data.properties,actual:x.entry.observation}));
      const setupComplete=!more&&setup.every(s=>s.pendingCount===0)&&!entityIssues.length&&!remainingSources&&!remainingEntities&&!remainingDecorations;
      if(setupComplete){
        for(const c of components)c.data.blueprint.setupState={setupComplete:true,functionalVerified:false,flowWarningCount:flowWarnings.length,at:new Date().toISOString()};save();
        const house=components.every(c=>/house|cabin|cottage|shelter/i.test(c.data.filename||c.data.blueprint.name||''));
        if(house&&!components.every(c=>require('../builder/staged-schematic').stagedStructureMatches(bot,c.data)))return{ok:false,complete:false,setupComplete:true,projectId:id,errorCode:'SCHEMATIC_STRUCTURE_INCOMPLETE',error:'House setup requirements are satisfied, but its full saved geometry is not verified or loaded. Continue the same project before declaring completion.'};
        if(house){
          for(const c of components){c.complete=true;c.result={ok:true,complete:true,verifiedCount:c.data.blueprint.blocks.length,remainingBlocks:0};}save();
          return{ok:true,complete:true,structureComplete:true,setupComplete:true,functionalVerified:false,projectId:id,setup,actions,verified,inspections,message:'House geometry and all saved setup requirements are verified. General gameplay behavior was not certified.'};
        }
        return{ok:false,complete:false,status:'ready_for_functional_test',errorCode:'SCHEMATIC_FUNCTION_TEST_REQUIRED',error:`Automatic setup applied. Native names/persistence verified; export-only settings archived. ${flowWarnings.length} hydraulic snapshot differences remain recorded for production testing. Observe golem spawning and iron collection before declaring the farm functional.`,projectId:id,setupComplete:true,functionalVerified:false,setup,flowWarnings,actions,verified,inspections};
      }
      return{ok:more,configurationIssues:completion.issues,flowWarnings,complete:false,status:more?'in_progress':'setup_required',...(more?{}:{errorCode:'SCHEMATIC_SETUP_REQUIRED',error:`Automatic setup batch finished. ${remainingSources} source/bubble actions and ${remainingEntities} supported entity placements remain. ${remainingDecorations} decoration(s) remain. ${pendingGrowth} crop maturity requirements remain. ${entityIssues.length} mob placements require review; replacement history is preserved. ${unverifiedFluids.length} fluid states require review${fluidIssues.length?`; first: ${JSON.stringify(fluidIssues[0])}`:''}; saved entity/block configuration and build behavior remain unverified. Structure was preserved.`}),projectId:id,actions,verified,spawned,inspections,entityIssues,remainingSources,remainingEntities,remainingDecorations,pendingGrowth,unverifiedFluidCount:unverifiedFluids.length,unverifiedFluidSample:fluidIssues.slice(0,5),...(decorationResult?{decorations:decorationResult}:{}),setup,functionalVerified:false};
    }
  }];
}
module.exports={createSchematicSetupTools};
