'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{Vec3}=require('vec3');
const {BlueprintEngine}=require('../src/planning/blueprint-engine');
const {verifyProject}=require('../src/planning/construction-verifier');

function scene(){
 const origin=new Vec3(0,64,0),world=new Map();
 const set=(x,y,z,name,properties={})=>world.set(`${x},${y},${z}`,{name,position:new Vec3(x,y,z),boundingBox:['air','water','lava'].includes(name)?'empty':'block',getProperties:()=>properties});
 const bot={game:{gameMode:'creative',dimension:'overworld'},version:'26.1',entity:{position:new Vec3(3,64,0)},blockAt:p=>world.get(`${p.x},${p.y},${p.z}`)||{name:'air',position:p,boundingBox:'empty',getProperties:()=>({})}};
 return{origin,bot,set};
}
test('water exceptions are coordinate- and fluid-specific, including staged setup and source waterlogging',()=>{
 const f=scene(),plan={dimensions:{width:5,height:1,length:1},blocks:[{dx:0,dy:0,dz:0,block:'water'},{dx:1,dy:0,dz:0,block:'spruce_trapdoor',properties:{waterlogged:'true'}}],setupManifest:[{kind:'special_block',type:'lava',offset:{x:2,y:0,z:0}}]};
 f.set(0,64,0,'water');f.set(1,64,0,'water');f.set(2,64,0,'lava');
 assert.equal(BlueprintEngine.inspectBuildArea(f.bot,f.origin,plan).hazardCount,0);
 f.set(3,64,0,'water');assert.equal(BlueprintEngine.inspectBuildArea(f.bot,f.origin,plan,{ignoreWater:true}).hazardCount,1,'Legacy blanket water flag cannot hide a spill');
 f.set(0,64,0,'lava');assert.equal(BlueprintEngine.inspectBuildArea(f.bot,f.origin,plan).hazardCount,2);
 f.set(4,64,0,'fire');assert.equal(BlueprintEngine.inspectBuildArea(f.bot,f.origin,plan).hazardCount,3);
});
test('a waterlogged source does not exempt neighboring cells or a dry target from water verification',()=>{
 const f=scene(),plan={dimensions:{width:2,height:1,length:1},blocks:[{dx:0,dy:0,dz:0,block:'spruce_trapdoor',properties:{waterlogged:'false'}}]};
 f.set(0,64,0,'water');assert.equal(BlueprintEngine.inspectBuildArea(f.bot,f.origin,plan).hazardCount,1);
 plan.blocks[0].properties.waterlogged='true';assert.equal(BlueprintEngine.inspectBuildArea(f.bot,f.origin,plan).hazardCount,0);
 assert.equal(require('../src/builder/schematic-library').matchesBlock(f.bot.blockAt(f.origin),plan.blocks[0]),false,'Allowed setup water is not a completed trapdoor');
});
test('engine and project verification agree on natural covered-grass decay and still reject exposed missing grass',async()=>{
 const f=scene(),blueprint={name:'covered',dimensions:{width:1,height:1,length:1},blocks:[{dx:0,dy:0,dz:0,block:'grass_block'}]};
 f.set(0,64,0,'dirt');f.set(0,65,0,'stone');
 const saved=JSON.stringify(blueprint),result=await BlueprintEngine.executeBlueprint(f.bot,f.origin,blueprint,{registerStructure:false});
 assert.equal(result.complete,true);
 const project={instruction:'Build terrain sample',components:[{id:'source',kind:'blueprint',complete:true,data:{origin:f.origin,blueprint},result}]};
 assert.equal(verifyProject(project,f.bot).missingCount,0);
 f.set(0,65,0,'air');assert.equal(verifyProject(project,f.bot).missingCount,1);
 assert.equal(JSON.stringify(blueprint),saved);
});

test('correct covered grass is preserved rather than rewritten to dirt inside a protected build',async()=>{
 const f=scene(),blueprint={name:'covered_grass',dimensions:{width:1,height:1,length:1},blocks:[{dx:0,dy:0,dz:0,block:'grass_block',properties:{snowy:'false'}}]};
 f.set(0,64,0,'grass_block',{snowy:false});f.set(0,65,0,'stone');
 f.bot.dig=async()=>assert.fail('Correct grass must not be dug');
 const result=await BlueprintEngine.executeBlueprint(f.bot,f.origin,blueprint,{registerStructure:false,memoryManager:{isProtectedPosition:()=>({protected:true,zone:{name:'own'}})}});
 assert.equal(result.complete,true,JSON.stringify(result));assert.equal(result.placed,0);assert.equal(f.bot.blockAt(f.origin).name,'grass_block');
 assert.equal(verifyProject({instruction:'Build terrain sample',components:[{id:'c',kind:'blueprint',complete:true,data:{origin:f.origin,blueprint},result}]},f.bot).missingCount,0);
});
