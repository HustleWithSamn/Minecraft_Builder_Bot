'use strict';

const {Vec3}=require('vec3');
const GROWTH_BLOCKS=new Set(['wheat','carrots','potatoes','beetroots','nether_wart','sweet_berry_bush']);
const {parseProperties}=require('./schematic-library');
const props=cell=>cell.properties||parseProperties(cell.rawBlockState);
const kindFor=cell=>GROWTH_BLOCKS.has(cell.block)&&props(cell).age!==undefined?'growth_state':
  cell.block==='lectern'&&String(props(cell).has_book)==='true'||cell.block==='brewing_stand'&&[0,1,2].some(i=>props(cell)[`has_bottle_${i}`]!==undefined)?'block_configuration':null;

function ensureSourceRequirements(blueprint){
  blueprint.setupManifest||=[];
  for(const cell of blueprint.blocks||[]){
    const kind=kindFor(cell);if(!kind)continue;
    const id=`${kind==='growth_state'?'growth':'fixture'}-${cell.dx}-${cell.dy}-${cell.dz}`;
    let entry=blueprint.setupManifest.find(e=>e.id===id);
    if(!entry){entry={id,kind,type:cell.block,offset:{x:cell.dx,y:cell.dy,z:cell.dz},
      data:{...cell,properties:{...props(cell)}},status:'pending',reason:kind==='growth_state'?'Verify live crop maturity without replanting.':'Verify source fixture occupancy through native interactions.'};blueprint.setupManifest.push(entry);}
    const record=blueprint.setupManifest.find(e=>e.kind==='block_entity'&&e.offset.x===cell.dx&&e.offset.y===cell.dy&&e.offset.z===cell.dz);
    entry.requiresExactContent=Boolean(cell.block==='lectern'&&record?.data?.Book||cell.block==='brewing_stand'&&record?.data?.Items?.length);
  }
  return blueprint;
}

// Geometry can precede configuration; exact source states remain in the saved
// cells and manifest and must be checked by the configuration adapter.
function structuralCell(cell){
  const kind=kindFor(cell);if(!kind)return cell;
  return {...cell,properties:Object.fromEntries(Object.entries(props(cell)).filter(([key])=>
    kind==='growth_state'?key!=='age':cell.block==='lectern'?key!=='has_book':!/^has_bottle_[012]$/.test(key)))};
}

async function configureSourceRequirements({bot,components,abortSignal,deadline,maxActions,save,reach,safePosition,wait,verifyOnly=false,canBreak=()=>false}){
  const {ensureBuildItem}=require('../bot/creative');
  const {useOn,finishPlacement,isTillableBase}=require('./placement-configuration');
  const {interactionGoal,checkFixtureSupport}=require('./autobuild-policy');
  const check=()=>{if(abortSignal?.aborted)throw Object.assign(new Error('Configuration cancelled.'),{code:'CANCELLED'});};
  let actions=0,verified=0;const issues=[];
  const canAct=()=>!verifyOnly&&actions<maxActions&&Date.now()+2000<deadline;
  const entries=components.flatMap(component=>{
    ensureSourceRequirements(component.data.blueprint);
    return component.data.blueprint.setupManifest.filter(e=>['growth_state','block_configuration'].includes(e.kind)).map(entry=>({component,entry}));
  });
  save();
  const observation=(entry,pos)=>{
    const live=bot.blockAt(pos);entry.observation={name:live?.name||'unloaded',properties:live?.getProperties?.()||{}};
    return live;
  };
  const matches=(entry,live)=>{
    if(live?.name!==entry.data.block)return false;
    if(entry.requiresExactContent)return false;
    if(entry.inventoryConflict)return false;
    if(!require('./schematic-library').matchesConstructionBlock(live,structuralCell(entry.data)))return false;
    if(!checkFixtureSupport(bot,live.position,entry.data.block,props(entry.data)).ok)return false;
    const expected=props(entry.data),actual=live.getProperties?.()||{};
    if(entry.kind==='growth_state')return /^\d+$/.test(String(actual.age))&&Number(actual.age)>=Number(expected.age)&&
      Number(actual.age)<=(['beetroots','nether_wart','sweet_berry_bush'].includes(entry.data.block)?3:7);
    return Object.entries(expected).filter(([key])=>key==='has_book'||/^has_bottle_[012]$/.test(key)).every(([key,value])=>String(actual[key])===String(value));
  };
  for(const {component,entry} of entries){
    check();const pos=new Vec3(component.data.origin.x+entry.offset.x,component.data.origin.y+entry.offset.y,component.data.origin.z+entry.offset.z);
    let live=observation(entry,pos);
    if(matches(entry,live)){entry.status='verified';entry.reason='Required live occupancy/maturity observed.';verified++;continue;}
    entry.status='pending';
    if(live&&entry.kind==='growth_state'&&live.name!==entry.data.block&&['air','cave_air','void_air','snow','short_grass'].includes(live.name)&&canAct()){
      try{
        safePosition(pos);const soilPos=pos.offset(0,-1,0);
        const soilCell=component.data.blueprint.blocks.find(c=>c.dx===entry.offset.x&&c.dy===entry.offset.y-1&&c.dz===entry.offset.z);
        let soil=bot.blockAt(soilPos);
        if(!soilCell||!soil)throw new Error('Source crop substrate is unavailable.');
        if(isTillableBase(soil,soilCell)){
          if(!canBreak(soil))throw new Error('Source soil conversion is not authorized.');
          safePosition(soilPos);await reach(soilPos,{placementGoal:interactionGoal(bot,soilPos),walkingTimeoutMs:12000},component);check();
          if(!canAct())continue;
          entry.attempt={action:'restore_source_soil',at:new Date().toISOString()};save();
          await finishPlacement(bot,soilPos,soilCell,props(soilCell),{abortSignal});actions++;soil=bot.blockAt(soilPos);
        }
        if(!checkFixtureSupport(bot,pos,entry.data.block,props(entry.data)).ok)throw new Error('Crop substrate does not match its source support.');
        await reach(soilPos,{placementGoal:interactionGoal(bot,soilPos),walkingTimeoutMs:12000},component);check();
        live=bot.blockAt(pos);
        if(live?.name===entry.data.block)continue;
        if(!live||!['air','cave_air','void_air','snow','short_grass'].includes(live.name))throw new Error('Crop target changed; existing block preserved.');
        if(!canAct())continue;
        if(['snow','short_grass'].includes(live.name)){
          if(!canBreak(live))throw new Error('Crop-cell natural cover is protected.');
          safePosition(pos);entry.attempt={action:'clear_source_crop_cover',at:new Date().toISOString()};save();
          await require('../bot/creative').prepareCreativeBreak(bot);await bot.dig(live);actions++;
          if(!['air','cave_air','void_air'].includes(bot.blockAt(pos)?.name))throw new Error('Crop cover removal was not confirmed.');
        }
        if(!canAct())continue;
        const item=entry.data.item||{wheat:'wheat_seeds',carrots:'carrot',potatoes:'potato',beetroots:'beetroot_seeds',nether_wart:'nether_wart',sweet_berry_bush:'sweet_berries'}[entry.data.block];
        entry.attempt={action:'restore_source_plant',at:new Date().toISOString()};save();safePosition(pos);
        await useOn(bot,soil,new Vec3(0,1,0),{abortSignal,item,syncLook:true});actions++;
        await wait(()=>bot.blockAt(pos)?.name===entry.data.block,abortSignal,1600);live=observation(entry,pos);
      }catch(error){if(error.code==='CANCELLED'||abortSignal?.aborted)throw error;issues.push({id:entry.id,position:pos,reason:error.message});continue;}
    }
    if(!live||live.name!==entry.data.block){issues.push({id:entry.id,position:pos,reason:'Required source block is missing or unloaded; no configuration attempted.'});continue;}
    if(!canAct()){issues.push({id:entry.id,position:pos,reason:verifyOnly?'Live state does not satisfy the source requirement.':'Configuration action/time budget reached.'});continue;}
    try{
      safePosition(pos);check();
      if(!require('./schematic-library').matchesConstructionBlock(live,structuralCell(entry.data)))throw new Error('Source fixture geometry/orientation is not verified; configuration was not applied.');
      // Do not fabricate source book text or replay unsupported item NBT.
      const record=component.data.blueprint.setupManifest.find(e=>e.kind==='block_entity'&&e.offset.x===entry.offset.x&&e.offset.y===entry.offset.y&&e.offset.z===entry.offset.z);
      if(entry.data.block==='lectern'&&record?.data?.Book)throw Object.assign(new Error('Saved book content needs its own exact item adapter; source content was preserved.'),{code:'SOURCE_BOOK_CONTENT_UNSUPPORTED'});
      if(entry.data.block==='brewing_stand'&&record?.data?.Items?.length)throw Object.assign(new Error('Saved brewing inventory needs an exact item adapter; existing contents were preserved.'),{code:'SOURCE_BREWING_CONTENT_UNSUPPORTED'});
      await reach(pos,{placementGoal:interactionGoal(bot,pos),walkingTimeoutMs:12000},component);check();safePosition(pos);
      live=observation(entry,pos);if(matches(entry,live)){entry.status='verified';verified++;continue;}
      if(live?.name!==entry.data.block)continue;
      if(!canAct())continue;
      if(entry.kind==='growth_state'){
        if(!checkFixtureSupport(bot,pos,entry.data.block,props(entry.data)).ok)throw new Error('Crop substrate is not verified.');
        if(entry.data.block==='nether_wart'){issues.push({id:entry.id,position:pos,reason:'Nether wart requires natural growth; plant preserved.'});continue;}
        for(let attempt=0;attempt<3&&canAct()&&!matches(entry,live);attempt++){
          check();safePosition(pos);
          const before=live.getProperties?.().age;
          const face=interactionGoal(bot,pos)?.getFaceAndRef(bot.entity.position.offset(0,bot.entity.eyeHeight??1.62,0));
          if(bot.world?.raycast&&!face)throw new Error('No visible crop interaction face.');
          entry.attempt={beforeAge:before,at:new Date().toISOString(),action:'bone_meal'};save();
          await useOn(bot,live,face?.face||new Vec3(0,1,0),{abortSignal,item:'bone_meal',delta:face?.to.minus(pos),syncLook:true});actions++;
          const changed=await wait(()=>{const b=bot.blockAt(pos);return b?.name===entry.data.block&&String(b.getProperties?.().age)!==String(before);},abortSignal,1500);
          live=observation(entry,pos);if(!changed){issues.push({id:entry.id,position:pos,reason:'Growth was not acknowledged; no duplicate rapid retry.'});break;}
        }
      }else if(entry.data.block==='lectern'){
        const face=interactionGoal(bot,pos)?.getFaceAndRef(bot.entity.position.offset(0,bot.entity.eyeHeight??1.62,0));
        if(bot.world?.raycast&&!face)throw new Error('No visible lectern face.');
        entry.attempt={action:'insert_blank_writable_book',at:new Date().toISOString()};save();
        await useOn(bot,live,face?.face||new Vec3(0,1,0),{abortSignal,item:'writable_book',delta:face?.to.minus(pos),syncLook:true});actions++;
        await wait(()=>matches(entry,bot.blockAt(pos)),abortSignal,1600);
        entry.contentPolicy='Source has_book=true without book payload: blank book occupancy only; no source text was invented.';
      }else{
        await ensureBuildItem(bot,'glass_bottle',{abortSignal});check();
        const face=interactionGoal(bot,pos)?.getFaceAndRef(bot.entity.position.offset(0,bot.entity.eyeHeight??1.62,0));
        if(bot.world?.raycast&&!face)throw new Error('No visible brewing-stand face.');
        let window;const sneaking=bot.getControlState?.('sneak')||false;
        try{
          bot.setControlState?.('sneak',false);
          let timer,onAbort,abandoned=false;
          const pending=bot.openBlock(live,face?.face,face?.to.minus(pos)).then(opened=>{
            if(abandoned||abortSignal?.aborted){bot.closeWindow(opened);throw Object.assign(new Error('Late configuration window closed.'),{code:'CANCELLED'});}return opened;
          });
          try{window=await Promise.race([pending,new Promise((_,reject)=>{
            timer=setTimeout(()=>{abandoned=true;reject(new Error('Brewing window was not acknowledged within four seconds.'));},4000);
            onAbort=()=>{abandoned=true;reject(Object.assign(new Error('Configuration cancelled.'),{code:'CANCELLED'}));};
            abortSignal?.addEventListener('abort',onAbort,{once:true});if(abortSignal?.aborted)onAbort();
          })]);}finally{clearTimeout(timer);abortSignal?.removeEventListener('abort',onAbort);}
          check();
          if(!String(window.type).includes('brewing'))throw new Error('Expected a native brewing-stand window.');
          if(window.selectedItem)throw new Error('Inventory cursor is occupied; no slot changes made.');
          for(let slot=0;slot<3;slot++){
            check();safePosition(pos);
            const wanted=String(props(entry.data)[`has_bottle_${slot}`]);
            if(wanted==='false'&&window.slots[slot]){entry.inventoryConflict={slot,item:window.slots[slot].name};throw new Error(`Brewing slot ${slot} contains an existing item; preserved.`);}
            if(wanted!=='true'||window.slots[slot]||!canAct())continue;
            entry.attempt={action:'insert_plain_bottle',slot,at:new Date().toISOString()};save();
            await bot.transfer({window,itemType:bot.registry.itemsByName.glass_bottle.id,metadata:null,count:1,sourceStart:window.inventoryStart,sourceEnd:window.inventoryEnd,destStart:slot,destEnd:slot+1});actions++;
            if(!await wait(()=>Boolean(window.slots[slot]),abortSignal,1600))throw new Error(`Bottle slot ${slot} was not acknowledged.`);
          }
          if([0,1,2].every(slot=>props(entry.data)[`has_bottle_${slot}`]===undefined||Boolean(window.slots[slot])===(String(props(entry.data)[`has_bottle_${slot}`])==='true')))delete entry.inventoryConflict;
          entry.contentPolicy='Source slot occupancy without item payload: plain bottles only; no potion/fuel/ingredient contents were invented.';
        }finally{if(window)await bot.closeWindow(window);bot.setControlState?.('sneak',sneaking);}
        await wait(()=>matches(entry,bot.blockAt(pos)),abortSignal,1600);
      }
      live=observation(entry,pos);
      if(matches(entry,live)){entry.status='verified';entry.reason='Native interaction confirmed required occupancy/maturity.';verified++;}
      else issues.push({id:entry.id,position:pos,reason:'Required state remains unverified; block and progress preserved.'});
    }catch(error){if(error.code==='CANCELLED'||abortSignal?.aborted)throw error;issues.push({id:entry.id,position:pos,code:error.code||'CONFIGURATION_UNVERIFIED',reason:error.message});}
    save();
  }
  // Re-read earlier cells after the batch too: growth/harvesting/weather may
  // have changed them while the bot was configuring another floor.
  for(const {component,entry} of entries){
    const pos=new Vec3(component.data.origin.x+entry.offset.x,component.data.origin.y+entry.offset.y,component.data.origin.z+entry.offset.z);
    entry.status=matches(entry,observation(entry,pos))?'verified':'pending';
  }
  save();
  const pending=entries.filter(({entry})=>entry.status!=='verified').length;
  return {actions,verified,pending,requirements:entries.length,issues,configurationComplete:pending===0,more:pending>0&&actions>0&&!verifyOnly};
}

module.exports={ensureSourceRequirements,structuralCell,configureSourceRequirements,GROWTH_BLOCKS};
