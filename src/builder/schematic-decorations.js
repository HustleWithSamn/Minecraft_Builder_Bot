'use strict';
const {Vec3}=require('vec3');
const {ensureBuildItem,reachBuildTarget}=require('../bot/creative');
const nbt=require('prismarine-nbt');
const species=e=>String(e.name||e.mobType||'').replace('minecraft:','');
const meta=(bot,mob,key)=>mob.metadata?.[bot.registry.entitiesByName[species(mob)]?.metadataKeys?.indexOf(key)];
function attachment(entry,origin){
  const d=entry.data,p=new Vec3(origin.x+entry.offset.x,origin.y+entry.offset.y,origin.z+entry.offset.z);
  if(entry.type.endsWith('armor_stand'))return{position:p,target:p.floored(),support:p.floored().offset(0,-1,0),face:new Vec3(0,1,0)};
  const source=d.Pos;if(!Array.isArray(source))throw Error('Missing source position.');
  const target=new Vec3(origin.x+d.TileX+entry.offset.x-source[0],origin.y+d.TileY+entry.offset.y-source[1],origin.z+d.TileZ+entry.offset.z-source[2]).floored();
  const f=entry.type.endsWith('painting')?{0:[0,0,1],1:[-1,0,0],2:[0,0,-1],3:[1,0,0]}[d.facing]:{2:[0,0,-1],3:[0,0,1],4:[-1,0,0],5:[1,0,0]}[d.Facing];
  if(!f)throw Error('Unsupported source attachment direction.');
  const face=new Vec3(...f);return{position:p,target,support:target.minus(face),face};
}
function paintingName(bot,value){
  if(typeof value==='number')return bot.paintingVariants?.find(v=>v.id===value)?.name;
  if(value?.paintingVariantId!==undefined)return bot.paintingVariants?.find(v=>v.id===value.paintingVariantId)?.name;
  if(value?.variantId!==undefined)return bot.paintingVariants?.find(v=>v.id===value.variantId)?.name;
  return value?.data?.assetId||value?.assetId||null;
}
function verifyDecoration(bot,mob,entry,position){
  const origin={x:position.x-entry.offset.x,y:position.y-entry.offset.y,z:position.z-entry.offset.z};
  const a=attachment(entry,origin),expected=entry.type.endsWith('armor_stand')?position:a.target;
  if(!mob?.uuid||species(mob)!==entry.type.replace('minecraft:','')||mob.position.distanceTo(expected)>.2)return false;
  if(!entry.type.endsWith('armor_stand')){
    const direction=a.face.x===1?5:a.face.x===-1?4:a.face.z===1?3:2;
    if((meta(bot,mob,'direction')??mob.decorationSpawn?.objectData)!==direction)return false;
  }
  if(species(mob)==='painting')return paintingName(bot,meta(bot,mob,'painting_variant'))===entry.data.variant;
  if(species(mob)==='item_frame'){
    const raw=meta(bot,mob,'item');let item=raw;
    if(raw&&!raw.name){try{item=require('prismarine-item')(bot.registry).fromNotch(raw);}catch{return false;}}
    return item?.name===entry.data.Item?.id?.replace('minecraft:','')&&Number(meta(bot,mob,'rotation')??0)===Number(entry.data.ItemRotation||0);
  }
  const expectedYaw=Math.PI-Number(entry.data.Rotation?.[0]||0)*Math.PI/180;
  if(Math.abs(Math.atan2(Math.sin(mob.yaw-expectedYaw),Math.cos(mob.yaw-expectedYaw)))>.05)return false;
  const flags=Number(meta(bot,mob,'client_flags')??0);
  if(!Number.isFinite(flags)||Boolean(flags&1)!==Boolean(entry.data.Small)||Boolean(flags&4)!==Boolean(entry.data.ShowArms)||Boolean(flags&8)!==Boolean(entry.data.NoBasePlate))return false;
  return (entry.data.ArmorItems||[]).every((item,i)=>item.id?mob.equipment?.[i+2]?.name===item.id.replace('minecraft:',''):!mob.equipment?.[i+2]);
}
function itemComponents(bot,entry){
  const type=entry.type.replace('minecraft:','');
  const data=type==='painting'?{variant:nbt.string(entry.data.variant)}:{};
  // Never replay source UUID, world position, attributes, commands or runtime NBT.
  return type==='painting'?[{type:'entity_data',data:{type:bot.registry.entitiesByName[type].id,data:nbt.comp(data)}}]:null;
}
async function setupDecorations({bot,project,components,config,memoryManager,abortSignal,save,maxActions=4,deadline=Date.now()+45000,logger}){
  const results=[];let actions=0;
  const check=()=>{if(abortSignal?.aborted||Date.now()>=deadline)throw Object.assign(new Error('Decoration batch cancelled or expired.'),{code:abortSignal?.aborted?'CANCELLED':'SETUP_BATCH_LIMIT'});};
  const wait=async fn=>{for(let n=0;n<50;n++){check();const result=fn();if(result)return result;await new Promise(r=>setTimeout(r,60));}return null;};
  for(const component of components)for(const entry of component.data.blueprint.setupManifest.filter(e=>e.kind==='entity'&&['minecraft:painting','minecraft:item_frame','minecraft:armor_stand'].includes(e.type))){
    if(entry.status==='verified')continue;
    if(actions>=maxActions||Date.now()+5000>=deadline)break;
    check();let result={id:entry.id,type:entry.type};
    try{
      const a=attachment(entry,component.data.origin),support=bot.blockAt(a.support);
      const source=component.data.blueprint.blocks.find(c=>component.data.origin.x+c.dx===a.support.x&&component.data.origin.y+c.dy===a.support.y&&component.data.origin.z+c.dz===a.support.z);
      if(!support||!source||!require('./schematic-library').matchesConstructionBlock(support,source))throw Error('Decoration attachment does not match its saved source support.');
      if(memoryManager.isProtectedPosition(a.target,project.dimension,{ignoredZoneNames:[require('../memory/project-state').ownedZone(component.data)]}).protected)throw Error('Decoration target has foreign protection.');
      const nav=require('../bot/creative');require('../planning/access-planner').prepareReachBounds(bot,new Vec3(component.data.origin.x,component.data.origin.y,component.data.origin.z),component.data.blueprint,nav.setReachBounds,nav.invalidateReachMap);
      await reachBuildTarget(bot,a.target,{config,abortSignal,deadlineAt:deadline,timeoutMs:18000,walkingTimeoutMs:14000,referenceBlock:support,faceVector:a.face,logger});
      await new Promise(r=>setTimeout(r,500));check();
      const networkPosition=entry.type.endsWith('armor_stand')?a.position:a.target;
      const nearby=()=>Object.values(bot.entities||{}).filter(e=>species(e)===entry.type.replace('minecraft:','')&&e.position?.distanceTo(networkPosition)<.3);
      let candidates=nearby(),mob=candidates.length===1?candidates[0]:null;
      if(candidates.length>1)throw Error('Ambiguous decoration population; no placement performed.');
      if(!mob){
        if(entry.spawn?.attempted){
          const possible=Object.values(bot.entities||{}).filter(e=>species(e)===entry.type.replace('minecraft:','')&&!entry.spawn.before.includes(e.uuid)&&e.position?.distanceTo(a.position)<4);
          entry.spawn.observedUuids=possible.map(e=>e.uuid);entry.spawn.review=possible.map(e=>({uuid:e.uuid,position:e.position,metadata:e.metadata}));save();
          throw Error(`Unresolved saved placement attempt; no duplicate decoration used. Nearby new identities: ${JSON.stringify(entry.spawn.review)}`);
        }
        if(entry.type.endsWith('painting')&&!bot.paintingVariants?.some(v=>v.name===entry.data.variant))throw Error('Source painting variant is not in the live registry.');
        const before=Object.values(bot.entities||{}).map(e=>e.uuid).filter(Boolean);
        const item=await ensureBuildItem(bot,entry.type.replace('minecraft:',''),{abortSignal,components:itemComponents(bot,entry)});await bot.equip(item,'hand');
        // Java ArmorStandItem faces the stand TOWARD the placing player (yaw + 180 deg, snapped to 45 deg).
        if(entry.type.endsWith('armor_stand'))await bot.look(-Number(entry.data.Rotation?.[0]||0)*Math.PI/180,0,true);
        entry.spawn={attempted:true,before,observedUuids:[]};save();check();
        const observe=()=>{const fresh=nearby().filter(e=>e.uuid&&!before.includes(e.uuid));return fresh.length===1?fresh[0]:null;};
        mob=await require('../planning/entity-action-receipt').journalEntitySpawn({bot,memoryManager,project,component,entry,pos:a.position,abortSignal,observe},async()=>{
          if(entry.type.endsWith('armor_stand')){
            if(bot.waitForTicks)await bot.waitForTicks(1);
            await bot._genericPlace(support,a.face,{forceLook:'ignore',delta:new Vec3(.5,1,.5),swingArm:'right'});
          }else await require('./placement-configuration').useOn(bot,support,a.face,{abortSignal,syncLook:true});
          actions++;return wait(observe);
        });
        if(!mob)throw Error('No unique new decoration confirmed; attempt retained to prevent duplicates.');
        entry.spawn.uuid=mob.uuid;save();
      }
      if(entry.type.endsWith('item_frame')){
        const held=meta(bot,mob,'item');
        if(actions<maxActions&&(!held||held.itemCount===0||held.present===false)){await bot.equip(await ensureBuildItem(bot,entry.data.Item.id.replace('minecraft:',''),{abortSignal}),'hand');check();await bot.activateEntity(mob);actions++;await wait(()=>verifyDecoration(bot,mob,entry,a.position));}
      }
      if(entry.type.endsWith('armor_stand'))for(let i=0;i<4;i++){
        if(actions>=maxActions)break;
        const item=entry.data.ArmorItems?.[i];if(!item?.id||mob.equipment?.[i+2]?.name===item.id.replace('minecraft:',''))continue;
        if(mob.equipment?.[i+2])throw Error('Existing armor-stand equipment differs; preserved.');
        await bot.equip(await ensureBuildItem(bot,item.id.replace('minecraft:',''),{abortSignal}),'hand');check();
        await bot.activateEntityAt(mob,mob.position.offset(0,[.1,.65,1.1,1.65][i],0));actions++;await wait(()=>mob.equipment?.[i+2]?.name===item.id.replace('minecraft:',''));
      }
      await wait(()=>verifyDecoration(bot,mob,entry,a.position));
      const verified=verifyDecoration(bot,mob,entry,a.position);
      if(verified){entry.spawn||={adopted:true};entry.spawn.uuid=mob.uuid;
        const ledger=memoryManager.constructionActions,scope=JSON.stringify([memoryManager.worldScope||project.scope||'',project.dimension,project.version]);
        const row=ledger?.get(scope,`setup-entities:${project.id}:${component.id}`,`${entry.id}:replacement:${entry.replacementHistory?.length||0}`);
        if(row&&row.state!=='verified')ledger.transition(row.id,'verified',{phase:'reconcile',observed:{uuid:mob.uuid,type:entry.type,position:mob.position},verification:'decoration_appearance_identity'});
      }
      entry.status=verified?'verified':'pending';entry.decorationReview={at:new Date().toISOString(),uuid:mob.uuid,verified,yaw:mob.yaw,metadata:mob.metadata,equipment:mob.equipment?.map(i=>i?.name||null)};
      result={...result,verified,uuid:mob.uuid,position:mob.position};save();
      if(!verified){results.push({...result,error:'Source appearance/equipment was not confirmed. No replace loop.'});continue;}
    }catch(error){if(error.code==='CANCELLED')throw error;result.error=error.message;results.push(result);save();continue;}
    results.push(result);
  }
  const decorationTypes=['minecraft:painting','minecraft:item_frame','minecraft:armor_stand'];
  const pending=components.flatMap(c=>c.data.blueprint.setupManifest).filter(e=>e.kind==='entity'&&decorationTypes.includes(e.type)&&e.status!=='verified').length;
  return{actions,results,pending,complete:pending===0};
}
module.exports={attachment,itemComponents,verifyDecoration,setupDecorations,paintingName};
