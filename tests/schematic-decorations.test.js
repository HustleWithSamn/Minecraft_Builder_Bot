'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{Vec3}=require('vec3');
const {attachment,itemComponents,verifyDecoration}=require('../src/builder/schematic-decorations');
const registry=require('minecraft-data')('26.1');
const entry={type:'minecraft:painting',offset:{x:12.03125,y:3.5,z:32},data:{Pos:[-11.96875,-23.5,-14],TileX:-12,TileY:-24,TileZ:-14,facing:3,variant:'minecraft:sea',UUID:[1,2,3,4]}};
test('hanging source positions resolve native anchors and support faces without replaying old world coordinates',()=>{
 const a=attachment(entry,{x:25,y:85,z:2});
 assert.deepEqual(a.target,new Vec3(37,88,34));assert.deepEqual(a.support,new Vec3(36,88,34));assert.deepEqual(a.face,new Vec3(1,0,0));
});
test('painting identity requires exact anchor, live registry variant and facing',()=>{
 const bot={registry,paintingVariants:[{id:37,name:'minecraft:sea'}]},metadata=[];
 metadata[registry.entitiesByName.painting.metadataKeys.indexOf('direction')]=5;
 metadata[registry.entitiesByName.painting.metadataKeys.indexOf('painting_variant')]={variantId:37};
 const mob={name:'painting',uuid:'new',position:new Vec3(37,88,34),metadata};
 assert.equal(verifyDecoration(bot,mob,entry,new Vec3(37.03125,88.5,34)),true);
 metadata[8]=4;assert.equal(verifyDecoration(bot,mob,entry,new Vec3(37.03125,88.5,34)),false);
 metadata[8]=5;metadata[9]={variantId:38};assert.equal(verifyDecoration(bot,mob,entry,new Vec3(37.03125,88.5,34)),false);
});
test('configured painting components serialize in the real protocol and contain no source UUID or commands',()=>{
 const components=itemComponents({registry},entry),text=JSON.stringify(components);
 assert.equal(text.includes('UUID'),false);assert.equal(text.includes('Pos'),false);
 assert.ok(require('../src/bot/creative-components').encode({version:'26.1'},components)[0].data.length>0);
 assert.equal(components[0].data.data.value.variant.value,'minecraft:sea');
});
test('setup_schematic phase:decorations ignores mob entries when reporting decoration completion',async()=>{
 const {MemoryManager}=require('../src/memory/memory-manager');
 const {projectsFor}=require('../src/memory/build-projects');
 const {createSchematicSetupTools}=require('../src/tools/schematic-setup');
 const {buildConfig}=require('../src/utils/config');
 const config=buildConfig(),mem=new MemoryManager(':memory:');
 try{
  const bot={registry,version:'26.1',game:{gameMode:'creative',dimension:'overworld'},entity:{position:new Vec3(0,1,0)},entities:{},blockAt:()=>({name:'air',getProperties:()=>({})})};
  const store=projectsFor(mem,config);
  const saved=store.register({id:'t1',instruction:'build house',progress:{}},bot,'schematic',{
   filename:'house.litematic',origin:{x:0,y:0,z:0},blueprint:{name:'house',staged:true,blocks:[],air:[],setupManifest:[
    {id:'mob-1',kind:'entity',type:'minecraft:villager',offset:{x:1,y:1,z:1},data:{},status:'pending'},
   ]},
  });
  const tool=createSchematicSetupTools({config,memoryManager:mem})[0];
  const task={id:'t1',progress:{projectId:saved.project.id}};
  const res=await tool.execute({projectId:saved.project.id,phase:'decorations'},{bot,task});
  assert.equal(res.ok,true,JSON.stringify(res));
  assert.equal(res.status,'decorations_verified');
  assert.equal(res.decorationsComplete,true);
  assert.equal(res.complete,false,'decorations phase alone must not certify the whole house');
  assert.equal(res.pending,0);
 }finally{mem.close();}
});
test('setup_schematic does not report unverified decorations as mob issues and setupDecorations continues past errors',async()=>{
 const {MemoryManager}=require('../src/memory/memory-manager');
 const {projectsFor}=require('../src/memory/build-projects');
 const {createSchematicSetupTools}=require('../src/tools/schematic-setup');
 const {buildConfig}=require('../src/utils/config');
 const config=buildConfig(),mem=new MemoryManager(':memory:');
 try{
  const bot={registry,version:'26.1',game:{gameMode:'creative',dimension:'overworld'},entity:{position:new Vec3(0,1,0)},entities:{},
   creative:{startFlying(){},stopFlying(){}},
   blockAt:p=>p.floored().y<=0?{name:'stone',position:p.floored(),boundingBox:'block',getProperties:()=>({})}:{name:'air',position:p.floored(),boundingBox:'empty',getProperties:()=>({})}};
  const store=projectsFor(mem,config);
  const saved=store.register({id:'t2',instruction:'build house',progress:{}},bot,'schematic',{
   filename:'house.litematic',origin:{x:0,y:0,z:0},blueprint:{name:'house',staged:true,blocks:[],air:[],setupManifest:[
    {id:'d1',kind:'entity',type:'minecraft:painting',offset:{x:1.03125,y:1.5,z:1},data:{Pos:[0.03125,0.5,0],TileX:0,TileY:0,TileZ:0,facing:3,variant:'minecraft:sea'},status:'pending',spawn:{uuid:'old-uuid',attempted:true}},
    {id:'d2',kind:'entity',type:'minecraft:painting',offset:{x:2.03125,y:1.5,z:1},data:{Pos:[0.03125,0.5,0],TileX:0,TileY:0,TileZ:0,facing:3,variant:'minecraft:sea'},status:'pending'},
   ]},
  });
  const tool=createSchematicSetupTools({config,memoryManager:mem})[0];
  const res=await tool.execute({projectId:saved.project.id,phase:'all'},{bot,task:{id:'t2',progress:{projectId:saved.project.id}}});
  assert.equal(Array.isArray(res.entityIssues),true,JSON.stringify(res));
  assert.equal(res.entityIssues.length,0,'decorations must never appear in farm mob entityIssues');
  assert.equal(res.remainingDecorations,2);
  assert.equal(res.decorations.results.length,2,'first decoration failure must not abort independent remaining decorations');
 }finally{mem.close();}
});
