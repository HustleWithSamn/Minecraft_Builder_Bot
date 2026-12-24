'use strict';

// A hazard exception is tied to the exact source coordinate and fluid family.
// It never exempts a whole Creative build volume from spill detection.
function plannedFluids(blueprint) {
  const cells=new Map();
  const add=(x,y,z,type,properties={})=>{
    if(['water','flowing_water','bubble_column','lava','flowing_lava'].includes(type))cells.set(`${x},${y},${z}`,type.includes('lava')?'lava':'water');
    else if(String(properties?.waterlogged)==='true')cells.set(`${x},${y},${z}`,'water');
  };
  for(const c of blueprint.blocks||[])add(c.dx,c.dy,c.dz,c.block,c.properties||require('./schematic-library').parseProperties(c.rawBlockState));
  for(const entry of blueprint.setupManifest||[]){
    if(entry.kind!=='special_block'||!entry.offset)continue;
    add(entry.offset.x,entry.offset.y,entry.offset.z,entry.type||entry.data?.block,entry.data?.properties);
  }
  return cells;
}
function isPlannedFluid(map,x,y,z,actual){
  const family=actual?.name?.includes('lava')?'lava':['water','flowing_water','bubble_column'].includes(actual?.name)?'water':null;
  return Boolean(family&&map.get(`${x},${y},${z}`)===family);
}
module.exports={plannedFluids,isPlannedFluid};
