'use strict';
const {Vec3}=require('vec3');
module.exports=function(snapshot){
 const registry=require('minecraft-data')(snapshot.version),Block=require('prismarine-block')(registry),WorldSync=require('prismarine-world/src/worldsync'),world=new WorldSync({}),cache=new Map(),b=snapshot.bounds,w=b.maxX-b.minX+1,l=b.maxZ-b.minZ+1;
 world.getBlock=position=>{
  const p=position.floored(),key=p.toString();if(cache.has(key))return cache.get(key);
  if(p.x<b.minX||p.x>b.maxX||p.y<b.minY||p.y>b.maxY||p.z<b.minZ||p.z>b.maxZ)return null;
  const id=snapshot.states[((p.y-b.minY)*l+p.z-b.minZ)*w+p.x-b.minX];
  if(id<0)return null;const block=Block.fromStateId(id,0);block.position=p;cache.set(key,block);return block;
 };
 return{version:snapshot.version,registry,world,blockAt:p=>world.getBlock(p),entity:{position:new Vec3(snapshot.position.x,snapshot.position.y,snapshot.position.z)},game:{gameMode:snapshot.mode,dimension:'overworld',minY:-64,height:384}};
};
