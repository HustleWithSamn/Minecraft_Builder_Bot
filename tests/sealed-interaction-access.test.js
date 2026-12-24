'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{Vec3}=require('vec3');
const {ReachMap}=require('../src/bot/reach-map');
const {clearBody}=require('../src/bot/creative');
const {openSealedAccess}=require('../src/planning/build-access');
const {interactionGoal}=require('../src/builder/autobuild-policy');
const {buildConfig}=require('../src/utils/config');
const WorldSync=require('prismarine-world/src/worldsync');

function room(){
 const registry=require('minecraft-data')('26.1'),Block=require('prismarine-block')(registry),cells=new Map(),blocks=[];
 for(let x=3;x<=7;x++)for(let y=1;y<=5;y++)for(let z=3;z<=7;z++){
  if(x===3||x===7||y===1||y===5||z===3||z===7)cells.set(`${x},${y},${z}`,{block:'spruce_planks',properties:{}});
 }
 cells.set('5,3,5',{block:'oak_fence_gate',properties:{facing:'north',open:'false'}});
 cells.set('5,2,5',{block:'bookshelf',properties:{}});
 for(const [key,cell] of cells){const [dx,dy,dz]=key.split(',').map(Number);blocks.push({dx,dy,dz,...cell});}
 const bot={registry,version:'26.1',game:{gameMode:'creative'},entity:{position:new Vec3(1.5,1,5.5)},dig(){assert.fail('Preview must not edit');}};
 bot.blockAt=p=>{const at=p.floored(),cell=cells.get(`${at.x},${at.y},${at.z}`)||{block:at.y<=0?'stone':'air',properties:{}};
  const b=Block.fromProperties(registry.blocksByName[cell.block].id,cell.properties,0);b.position=at;return b;};
 bot.world=new WorldSync({});bot.world.getBlock=p=>bot.blockAt(p);
 const map=new ReachMap(bot,{minX:0,maxX:10,minY:0,maxY:7,minZ:0,maxZ:10},{clearBody,clearSegment:(v,a,b)=>clearBody(v,a.plus(b).scaled(.5))&&clearBody(v,b)}).flood(bot.entity.position);
 const target=new Vec3(5,3,5),accept=view=>{const goal=interactionGoal(view,target);return p=>Boolean(goal.getFaceAndRef(p.offset(0,1.62,0)));};
 return {bot,map,target,accept,data:{origin:{x:0,y:0,z:0},blueprint:{name:'sealed_room',blocks}},config:buildConfig()};
}
test('sealed gate configuration finds a bounded source hatch while preserving fixtures and source identity',async()=>{
 const f=room(),before=JSON.stringify(f.data);
 assert.equal(f.map.findStand(f.target,f.accept(f.bot)),null);
 const plan=await openSealedAccess(f.bot,f.data,f.target,f.map,f.accept,{config:f.config,previewOnly:true});
 assert.ok(plan);assert.ok(plan.openings.length>=1&&plan.openings.length<=2);
 assert.equal(plan.restore.every(cell=>cell.block==='spruce_planks'),true);
 assert.equal(plan.openings.some(p=>p.equals(f.target)||p.equals(f.target.offset(0,-1,0))),false);
 assert.equal(JSON.stringify(f.data),before);
});
test('sealed interaction recovery cannot open foreign-protected building cells',async()=>{
 const f=room();
 const plan=await openSealedAccess(f.bot,f.data,f.target,f.map,f.accept,{config:f.config,previewOnly:true,memoryManager:{isProtectedPosition:()=>({protected:true,reason:'foreign'})}});
 assert.equal(plan,null);
});
