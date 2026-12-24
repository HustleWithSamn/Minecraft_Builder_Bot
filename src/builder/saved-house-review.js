'use strict';
const {Vec3}=require('vec3');
const {projectTargets}=require('../planning/construction-verifier');
const {matchesBlock,matchesConstructionBlock}=require('./schematic-library');
const {passiveBlockConfiguration}=require('./setup-completion');
const {isCoveredDecayedGrass}=require('./state-policy');
const {GROWTH_BLOCKS,structuralCell}=require('./source-configuration');
function reviewSavedHouse(project,bot){
  const weather=[],unresolved=[],metadata=[],entities=[];
  for(const target of projectTargets(project).values()){
    const p=new Vec3(target.x,target.y,target.z),actual=bot.blockAt(p);
    if(target.clear){
      if(actual?.name==='snow'&&Number(actual.getProperties?.().layers)>=1&&Number(actual.getProperties?.().layers)<=8){weather.push({position:p,kind:'snow_overlay',actual:actual.getProperties()});continue;}
      if(actual&&['air','cave_air','void_air'].includes(actual.name))continue;
    }else{
      if(matchesConstructionBlock(actual,target)||isCoveredDecayedGrass(bot,p,target,actual))continue;
      if(['grass_block','podzol','mycelium'].includes(target.block)&&actual?.name===target.block&&String(actual.getProperties?.().snowy)==='true'&&
        ['snow','snow_block'].includes(bot.blockAt(p.offset(0,1,0))?.name)&&matchesBlock(actual,{...target,properties:{...target.properties,snowy:'true'}})){
        weather.push({position:p,kind:'snowy_substrate',actual:actual.getProperties()});continue;
      }
      const growth=GROWTH_BLOCKS.has(target.block);
      if(growth&&actual?.name===target.block&&Number(actual.getProperties?.().age)>=Number(target.properties?.age)&&
        matchesBlock(actual,structuralCell(target))){metadata.push({position:p,classification:'natural_growth',expected:target.properties,actual:actual.getProperties()});continue;}
    }
    unresolved.push({position:p,expected:target.clear?'air':target.block,actual:actual?.name||'unloaded',properties:actual?.getProperties?.()||{}});
  }
  for(const c of project.components.filter(c=>!c.supersededBy&&c.data.blueprint))for(const e of c.data.blueprint.setupManifest||[]){
    if(e.kind==='block_entity'&&e.status==='pending'){
      const runtimeOnly=passiveBlockConfiguration(e.data);
      metadata.push({id:e.id,classification:runtimeOnly?'export_runtime_defaults':'requires_exact_adapter',sourceRetained:true,exactNbtVerified:false});
    }
    if(e.kind==='entity'){
      const p=new Vec3(c.data.origin.x+e.offset.x,c.data.origin.y+e.offset.y,c.data.origin.z+e.offset.z),species=String(e.type).replace('minecraft:','');
      const adapter=require('./schematic-decorations');let anchor=p;
      try{anchor=e.type.endsWith('armor_stand')?p:adapter.attachment(e,c.data.origin).target;}catch{}
      const nearby=Object.values(bot.entities||{}).filter(x=>x.name===species&&x.position?.distanceTo(anchor)<.3);
      const verified=nearby.length===1&&adapter.verifyDecoration(bot,nearby[0],e,p);
      entities.push({id:e.id,type:e.type,position:p,status:verified?'verified':nearby.length?'configuration_unverified':'not_observed',candidates:nearby.map(x=>x.uuid||x.id)});
    }
  }
  return{readOnly:true,weather,weatherCompatibleGeometry:unresolved.length===0,unresolved,metadata,entities,
    complete:false,reason:'Weather compatibility is separate from exact source matching; entity appearance/equipment requires its own verified adapter.'};
}
module.exports={reviewSavedHouse};
