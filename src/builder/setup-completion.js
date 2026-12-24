'use strict';
const {Vec3}=require('vec3');
const {ensureBuildItem}=require('../bot/creative');
const {placeBlockSafely}=require('./autobuild-policy');
const type=e=>String(e.name||e.mobType||'').replace(/^minecraft:/,'');
function resolveSpawnSupport(bot,component,pos){
  const {matchesBlock}=require('./schematic-library');
  for(let down=1;down<=4;down++){
    const at=pos.floored().offset(0,-down,0),block=bot.blockAt(at);
    if(!block)throw Object.assign(new Error(`Spawn support is unloaded at ${at}.`),{code:'SETUP_UNLOADED'});
    if(['air','cave_air','void_air','water','bubble_column'].includes(block.name))continue;
    const shapes=block.shapes||(block.boundingBox==='block'?[[0,0,0,1,1,1]]:[]);
    if(!shapes.length)break;
    if(down>1){
      const saved=component.data.blueprint.blocks.find(cell=>component.data.origin.x+cell.dx===at.x&&component.data.origin.y+cell.dy===at.y&&component.data.origin.z+cell.dz===at.z);
      if(!saved||!matchesBlock(block,saved))throw Object.assign(new Error(`Lower spawn support ${block.name} at ${at} does not match this saved structure.`),{code:'SETUP_ENTITY_NO_FLOOR'});
    }
    return{floor:block,target:at.offset(0,1,0)};
  }
  throw Object.assign(new Error(`No verified solid spawn support within four blocks below ${pos}; fluid/bubble columns cannot serve as egg-click references.`),{code:'SETUP_ENTITY_NO_FLOOR'});
}
function text(value){
  if(value==null)return '';
  if(value.type&&'value'in value)return text(value.value);
  if(typeof value==='string'){try{return text(JSON.parse(value));}catch{return value;}}
  if(Array.isArray(value))return value.map(text).join('');
  return typeof value==='object'?text(value.text)+(value.extra?text(value.extra):''):String(value);
}
function passiveBlockConfiguration(data){
  const allowed=new Set(['x','y','z','Pos','id','Id','Items','TransferCooldown','CookingTimes','CookingTotalTimes','CookTime','BurnTime','CookTimeTotal','RecipesUsed','Color','GlowingText','Text1','Text2','Text3','Text4','KeepPacked','CustomName','components','BrewTime','Fuel','last_interacted_slot']);
  return Object.keys(data||{}).every(k=>allowed.has(k))&&(!data.Items||data.Items.length===0)&&
    (!data.components||Object.keys(data.components).length===0)&&!data.BrewTime&&!data.Fuel&&
    ['CookingTimes','CookingTotalTimes'].every(k=>!data[k]||data[k].every(n=>n===0))&&
    ['CookTime','BurnTime','CookTimeTotal'].every(k=>data[k]===undefined||data[k]===0)&&
    (!data.RecipesUsed||Object.keys(data.RecipesUsed).length===0)&&(!data.TransferCooldown||data.TransferCooldown===0)&&!data.CustomName;
}
const runtimeEntityKeys=new Set(('DeathTime RestocksToday Xp LeftHanded OnGround AbsorptionAmount FoodLevel LastRestock Attributes Invulnerable Brain Age HandDropChances Rotation ArmorDropChances HurtByTimestamp ForcedAge CustomName ArmorItems Air HandItems UUID Inventory Gossips VillagerData FallDistance id Id Motion Fire Pos CanPickUpLoot Health HurtTime FallFlying PersistenceRequired LastGossipDecay PortalCooldown IsBaby DrownedConversionTime InWaterTime CanBreakDoors').split(' '));
function supportedEntityProfile(data){
  return Object.keys(data||{}).every(k=>runtimeEntityKeys.has(k))&&
    !data.IsBaby&&!(data.Age<0)&&!data.Invulnerable&&
    ['HandItems','ArmorItems','Inventory'].every(k=>!data[k]||data[k].every(v=>!v||Object.keys(v).length===0||
      (k==='HandItems'&&data.id==='minecraft:zombie'&&v.id==='minecraft:iron_shovel'&&v.Count===1&&Object.keys(v.tag||{}).every(key=>key==='Damage'))));
}

async function completeSetup({bot,memoryManager,project,components,entities,reviewRun,repairAuthorized,remainingActions,deadline,abortSignal,save,reach,wait,logger}){
  let actions=0,repaired=0;const issues=[];
  const check=()=>{if(abortSignal?.aborted)throw Object.assign(new Error('Setup repair cancelled.'),{code:'CANCELLED'});};
  const canAct=()=>actions<remainingActions&&Date.now()+1500<deadline;
  for(const component of components)for(const entry of component.data.blueprint.setupManifest){
    if(entry.kind==='growth_state'&&entry.status==='pending'){
      const pos=new Vec3(component.data.origin.x+entry.offset.x,component.data.origin.y+entry.offset.y,component.data.origin.z+entry.offset.z);
      if(require('./schematic-library').matchesBlock(bot.blockAt(pos),entry.data)){entry.status='verified';entry.reason='Natural growth now matches the source state.';repaired++;}
      else issues.push({id:entry.id,position:pos,reason:'Waiting for natural crop growth; plant preserved.'});
    }
    if(entry.kind==='block_entity'&&entry.status==='pending'&&passiveBlockConfiguration(entry.data)){
      entry.status='optional';entry.reason='Export-only empty inventory/timing data or cosmetic sign text; retained in source, not a functional placement blocker. Live inventories are preserved.';repaired++;
    }
  }
  // Name hostile mobs first so persistence is applied before long villager
  // configuration batches move the bot away from their tracking range.
  for(const {entry,component,pos}of entities.slice().sort((a,b)=>Number(!a.entry.type.includes('zombie'))-Number(!b.entry.type.includes('zombie')))){
    check();const species=String(entry.type).replace(/^minecraft:/,'');
    if(!['zombie','villager'].includes(species))continue;
    if(entry.repairIssue?.run===reviewRun)continue;
    try{
    let mob=Object.values(bot.entities||{}).find(e=>e.uuid===entry.spawn?.uuid&&type(e)===species&&e.position?.distanceTo(pos)<=4);
    if(!mob&&entry.status==='verified'&&entry.spawn?.uuid&&canAct()){
      await reach(pos.floored(),{},component);check();
      mob=await wait(()=>Object.values(bot.entities||{}).find(e=>e.uuid===entry.spawn.uuid&&type(e)===species&&e.position?.distanceTo(pos)<=4),abortSignal,2000);
    }
    if(!mob&&repairAuthorized&&entry.spawn?.uuid&&entry.spawn.review?.run===reviewRun&&entry.spawn.review.state==='not_observed_after_visit'&&canAct()){
      // Only a fresh local visit and an explicit repair request permit replacing
      // a recorded loss. An ambiguous/unloaded/inaccessible pod never does.
      const {floor,target}=resolveSpawnSupport(bot,component,pos);
      await reach(target,{referenceBlock:floor,faceVector:new Vec3(0,1,0)},component);check();
      await wait(()=>Object.values(bot.entities||{}).some(e=>type(e)===species&&e.position?.distanceTo(pos)<=4),abortSignal,1000);
      const occupants=Object.values(bot.entities||{}).filter(e=>type(e)===species&&e.position?.distanceTo(pos)<=4);
      mob=occupants.find(e=>e.uuid===entry.spawn.uuid);
      if(mob){entry.status='verified';save();}
      else if(occupants.length){
        entry.repairIssue={run:reviewRun,code:'SETUP_POD_OCCUPIED',reason:'Pod occupied by an unassigned mob; missing UUID was not replaced.'};
        issues.push({id:entry.id,...entry.repairIssue});save();continue;
      }
      if(!canAct())break;
      if(!mob){
      // Keep the old identity and the full before-action population checkpoint.
      const old=entry.spawn;
      entry.replacementHistory||=[];entry.replacementHistory.push({uuid:old.uuid,review:old.review,at:new Date().toISOString()});
      const before=Object.values(bot.entities||{}).map(e=>e.uuid).filter(Boolean);
      entry.spawn={attempted:true,before,observedUuids:[],replacementFor:old.uuid};save();
      await bot.equip(await ensureBuildItem(bot,`${species}_spawn_egg`,{abortSignal}),'hand');check();
      const observe=()=>{
        const fresh=Object.values(bot.entities||{}).filter(e=>e.uuid&&!before.includes(e.uuid)&&type(e)===species&&e.position?.distanceTo(pos)<=4);
        return fresh.length===1?fresh[0]:null;
      };
      mob=await require('../planning/entity-action-receipt').journalEntitySpawn({bot,memoryManager,project,component,entry,pos,abortSignal,observe},async()=>{
        await placeBlockSafely(bot,floor,new Vec3(0,1,0),{waitForBlockUpdate:false,options:{delta:new Vec3(pos.x-Math.floor(pos.x),1,pos.z-Math.floor(pos.z)),forceLook:true}});actions++;
        return wait(observe,abortSignal,4000);
      });
      if(!mob){save();throw Object.assign(new Error(`Replacement ${entry.id} was not uniquely observed; saved attempt prevents another egg.`),{code:'SETUP_ENTITY_UNCONFIRMED'});}
      entry.spawn.uuid=mob.uuid;entry.status='verified';delete entry.accessReview;repaired++;save();
      logger?.info?.(`Replaced locally confirmed missing ${species} at ${pos}; new UUID recorded.`);
      }
    }
    if(!mob)continue;
    let configuration=component.data.blueprint.setupManifest.find(e=>e.id===`configuration-${entry.id}`);
    if(!configuration){configuration={id:`configuration-${entry.id}`,kind:'entity_configuration',type:entry.type,offset:entry.offset,data:entry.data,status:'pending'};component.data.blueprint.setupManifest.push(configuration);}
    configuration.entityUuid=mob.uuid;
    if(configuration.nameAttemptRun!==reviewRun){configuration.nameAttemptRun=reviewRun;configuration.nameAttempts=0;}
    if(!supportedEntityProfile(entry.data||{})){issues.push({id:entry.id,reason:'Non-default equipment/age or unsupported configuration needs an explicit adapter.'});continue;}
    const desired=text(entry.data?.CustomName)||`Farm ${species} ${entry.id}`;
    const nameIndex=bot.registry?.entitiesByName?.[species]?.metadataKeys?.indexOf('custom_name')??2;
    const actualName=()=>text(mob.metadata?.[nameIndex>=0?nameIndex:2]);
    if(actualName()!==desired&&canAct()&&(configuration.nameAttempts||0)<2){
      await reach(mob.position.floored(),{},component);check();
      const components=[{type:'custom_name',data:{type:'string',value:desired}}];
      const item=await ensureBuildItem(bot,'name_tag',{abortSignal,components});await bot.equip(item,'hand');check();
      configuration.nameAttempts=(configuration.nameAttempts||0)+1;save();
      await bot.activateEntity(mob);actions++;
      const confirmed=await wait(()=>actualName()===desired,abortSignal,3000);
      if(!confirmed){issues.push({id:entry.id,reason:'Name-tag metadata acknowledgement was not observed.'});continue;}
      repaired++;logger?.info?.(`Name-tagged ${species} ${entry.id}; native naming provides despawn persistence.`);
    }
    if(actualName()===desired){
      configuration.status='adapted';configuration.applied={name:desired,persistence:'native_name_tag',uuid:mob.uuid};
      configuration.reason='Live name verified; native name-tag persistence applied. Export-world UUID, brain, gossip, health/timing, incidental shovel and random attributes are not replayed.';
    }
    save();
    }catch(error){
      if(abortSignal?.aborted||error.code==='CANCELLED')throw error;
      if(!['SETUP_API_UNAVAILABLE','CREATIVE_COMPONENTS_UNSUPPORTED','CREATIVE_COMPONENTS_REJECTED','CREATIVE_ITEM_REJECTED','BUILD_UNREACHABLE','FLIGHT_BLOCKED','FLIGHT_TIMEOUT','FLIGHT_NOT_VERIFIED','SETUP_ACCESS_BLOCKED','SETUP_ACCESS_UNREACHABLE','SETUP_BATCH_LIMIT','SETUP_ENTITY_NO_FLOOR','SETUP_UNLOADED'].includes(error.code))throw error;
      entry.repairIssue={run:reviewRun,code:error.code,reason:error.message};
      issues.push({id:entry.id,...entry.repairIssue});save();
      logger?.warn?.(`Repair ${entry.id} at ${pos}: ${error.code}: ${error.message}`);
    }
  }
  save();
  const pendingNames=entities.some(({entry,component})=>entry.repairIssue?.run!==reviewRun&&entry.status==='verified'&&component.data.blueprint.setupManifest.some(e=>e.id===`configuration-${entry.id}`&&e.status==='pending'&&(e.nameAttempts||0)<2)&&supportedEntityProfile(entry.data||{}));
  const pendingReplacement=repairAuthorized&&entities.some(({entry})=>entry.repairIssue?.run!==reviewRun&&entry.spawn?.uuid&&entry.status!=='verified'&&entry.spawn.review?.run===reviewRun&&entry.spawn.review.state==='not_observed_after_visit');
  return{actions,repaired,issues,more:(actions>0||remainingActions===0)&&(pendingNames||pendingReplacement)};
}
module.exports={completeSetup,passiveBlockConfiguration,supportedEntityProfile,text,resolveSpawnSupport};
