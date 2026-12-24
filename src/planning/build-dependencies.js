'use strict';
const {Vec3}=require('vec3');
const {resolveBlockContract,evaluateBlockSupport}=require('../builder/block-contract');
const {matchesBlock,parseProperties}=require('../builder/schematic-library');
const {isCoveredDecayedGrass,legalReferenceDirection}=require('../builder/state-policy');
const key=p=>`${p.x},${p.y},${p.z}`;
const offsets=[[0,-1,0],[0,1,0],[1,0,0],[-1,0,0],[0,0,1],[0,0,-1]];
const blockTypes=new WeakMap();

function readyReferences(bot,pos,cell){
  return require('./blueprint-engine').findReferenceCandidates(bot,pos,cell.properties||parseProperties(cell.rawBlockState),cell.block);
}
function plannedBlock(bot,pos,cell){
  const properties=cell.properties||parseProperties(cell.rawBlockState);
  // Simulate only source blocks, including their real collision shape. This is
  // planning evidence, never proof that a server actually placed the block.
  if(bot.registry?.supportFeature){
    let Block=blockTypes.get(bot.registry);if(!Block){Block=require('prismarine-block')(bot.registry);blockTypes.set(bot.registry,Block);}
    const block=Block.fromProperties(bot.registry.blocksByName[cell.block].id,properties,0);block.position=pos;return block;
  }
  return {name:cell.block,position:pos,boundingBox:'block',shapes:[[0,0,0,1,1,1]],getProperties:()=>properties};
}

class BuildDependencies{
  constructor(blueprint,origin){
    this.origin=new Vec3(origin.x,origin.y,origin.z);
    this.nodes=new Map(blueprint.blocks.filter(c=>!c.skipPlacement).map(cell=>{
      const pos=this.position(cell),contract=resolveBlockContract(cell);
      const directions=contract.placement.referenceOffset?[contract.placement.referenceOffset]:contract.placement.bottomOnly?[[0,-1,0]]:
        offsets.filter(d=>legalReferenceDirection(cell.block,contract.properties,new Vec3(...d)));
      return[key(pos),{cell,pos,contract,references:directions.map(d=>pos.offset(...d))}];
    }));
  }
  position(cell){return this.origin.offset(cell.dx,cell.dy,cell.dz);}
  inspect(bot,cell){
    const pos=this.position(cell),actual=bot.blockAt(pos),node=this.nodes.get(key(pos));
    const support=evaluateBlockSupport(node?.contract||resolveBlockContract(cell),pos,p=>bot.blockAt(p));
    if(!actual)return{state:'unloaded',position:pos};
    if((matchesBlock(actual,cell,{placement:true})||isCoveredDecayedGrass(bot,pos,cell,actual))&&support.ok)return{state:'satisfied',position:pos};
    if(!['air','cave_air','void_air'].includes(actual.name))return{state:'occupied',position:pos,actual:actual.name};
    if(support.ok&&readyReferences(bot,pos,cell).length)return{state:'ready',position:pos};
    return{state:'waiting',position:pos,permanent:support.dependency||null,
      alternatives:(node?.references||[]).map(p=>({position:p,planned:this.nodes.has(key(p)),loaded:Boolean(bot.blockAt(p))}))};
  }
  readyBatch(bot,cells,limit){
    const available=new Map(cells.map(c=>[key(this.position(c)),c])),virtual=new Map(),view=Object.create(bot),queued=new Set(),queue=[];
    view.blockAt=p=>virtual.get(key(p.floored()))||bot.blockAt(p);
    const enqueue=cell=>{
      const pos=this.position(cell),k=key(pos);if(queued.has(k))return;
      if(this.inspect(view,cell).state!=='ready')return;
      queued.add(k);queue.push(cell);
    };
    [...cells].sort((a,b)=>a.dy-b.dy).forEach(enqueue);
    const result=[];
    for(let i=0;i<queue.length&&result.length<limit;i++){
      const cell=queue[i],pos=this.position(cell);result.push(cell);virtual.set(key(pos),plannedBlock(bot,pos,cell));
      for(const d of offsets){const next=available.get(key(pos.offset(...d)));if(next)enqueue(next);}
    }
    return result;
  }
  summary(bot,{limit=8,eligible=()=>true}={}){
    const counts={satisfied:0,ready:0,waiting:0,unloaded:0,occupied:0},parallelCounts={...counts},blockers=[];
    for(const {cell} of this.nodes.values()){
      const status=this.inspect(bot,cell);counts[status.state]++;
      if(eligible(cell))parallelCounts[status.state]++;
      if(!['satisfied','ready'].includes(status.state)&&blockers.length<limit)blockers.push({block:cell.block,...status});
    }
    return{verification:'placement',counts,parallelCounts,blockers};
  }
}
module.exports={BuildDependencies,readyReferences};
