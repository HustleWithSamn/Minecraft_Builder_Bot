'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {Vec3}=require('vec3');
const {MemoryManager}=require('../src/memory/memory-manager');
const {projectsFor}=require('../src/memory/build-projects');
const {createSchematicSetupTools}=require('../src/tools/schematic-setup');
const {buildConfig}=require('../src/utils/config');
const {Planner}=require('../src/ai/planner');
const {TaskManager}=require('../src/planning/task-manager');
function fixture(t,{entity=false,fluids=false,spawn=true}={}){
  const config=buildConfig(),memory=new MemoryManager(':memory:');t.after(()=>memory.close());
  const events=new(require('node:events').EventEmitter)();
  const world=new Map(),registry=require('minecraft-data')('26.1');let looked=null,uses=0,eggs=0;
  world.set('(5, 65, 5)',{name:'stone',props:{}});
  const bot={version:'26.1',username:'bot',registry,game:{gameMode:'creative',dimension:'overworld'},entity:{position:new Vec3(0.5,65,2.5),velocity:new Vec3(0,0,0)},
    on:events.on.bind(events),removeListener:events.removeListener.bind(events),emit:events.emit.bind(events),listenerCount:events.listenerCount.bind(events),
    entities:{},inventory:{slots:Array(46).fill(null),items(){return this.slots.filter(Boolean);}},
    creative:{startFlying(){},stopFlying(){},async setInventorySlot(i,item){bot.inventory.slots[i]=item;}},
    blockAt(p){const pos=p.floored(),v=world.get(pos.toString())||{name:pos.y===64?'stone':'air',props:{}};return{name:v.name,position:pos,boundingBox:v.name==='air'?'empty':'block',getProperties:()=>v.props||{}};},
    async lookAt(p){looked=p;},async equip(item){bot.heldItem=item;},
    activateItem(){uses++;const pos=looked.floored();world.set(pos.toString(),{name:pos.x===4?'bubble_column':bot.heldItem.name==='lava_bucket'?'lava':'water',props:pos.x===4?{drag:false}:{level:0}});if(pos.x===1)world.set('(2, 65, 0)',{name:'water',props:{level:1}});},
    async _genericPlace(ref,face,options){eggs++;if(spawn){const e={id:eggs,uuid:`new-entity-${eggs}`,name:bot.heldItem.name.replace('_spawn_egg',''),position:ref.position.plus(face).offset(options.delta.x,0,options.delta.z)};bot.entities[eggs]=e;bot.emit('entitySpawn',e);}},
    async activateEntity(e){e.metadata||=[];const data=bot.heldItem.components.find(c=>c.type==='custom_name').data;e.metadata[2]=Buffer.isBuffer(data)?require('minecraft-protocol').createSerializer({state:'play',isServer:false,version:bot.version}).proto.parsePacketBuffer('anonymousNbt',data).data:data;},
    async _placeBlockWithOptions(){assert.fail('spawn eggs must not wait for block acknowledgements');},
  };
  const manifest=[];
  if(fluids)for(const[x,type,props]of[[1,'water',{level:'0'}],[2,'water',{level:'1'}],[3,'lava',{level:'0'}],[4,'bubble_column',{drag:'false'}]])manifest.push({id:`f${x}`,kind:'special_block',type,status:'pending',offset:{x,y:65,z:0},data:{block:type,properties:props}});
  if(entity)manifest.push({id:'entity-0',kind:'entity',type:'minecraft:villager',offset:{x:1.5,y:65,z:1.5},status:'pending',data:{CustomName:'{"text":"Name"}',PersistenceRequired:1}});
  manifest.push({id:'be0',kind:'block_entity',offset:{x:5,y:65,z:5},status:'pending',data:{Items:[]}});
  const store=projectsFor(memory,config),saved=store.register({id:'original',instruction:'Build iron farm',progress:{}},bot,'schematic',{
    filename:'Iron_farm_fixture.litematic',origin:{x:0,y:0,z:0},blueprint:{name:'setup_fixture',template:'schematic',staged:true,blocks:[{dx:5,dy:65,dz:5,block:'stone'}],setupManifest:manifest},
  });
  const task={instruction:'Build iron farm',progress:{projectId:saved.project.id}};
  const tool=()=>createSchematicSetupTools({config,memoryManager:memory})[0];
  return{config,memory,bot,world,task,store,id:saved.project.id,tool,get uses(){return uses;},get eggs(){return eggs;},manifest:()=>store.get(saved.project.id).components[0].data.blueprint.setupManifest};
}
test('native fluid setup places sources only, verifies flowing cells and bubble columns, and resumes saved batches',async t=>{
  const f=fixture(t,{fluids:true});let result;
  for(let i=0;i<3;i++){result=await f.tool().execute({maxActions:1,phase:'fluids'},{bot:f.bot,task:f.task});if(i<2)assert.equal(result.status,'in_progress',JSON.stringify(result));}
  assert.equal(f.uses,3,'water source, lava source, bubble-column water; not every flowing cell');
  assert.equal(f.manifest().filter(e=>e.kind==='special_block'&&e.status==='verified').length,4);
  assert.equal(result.errorCode,'SCHEMATIC_SETUP_REQUIRED');assert.equal(result.functionalVerified,false);
  await f.tool().execute({phase:'fluids'},{bot:f.bot,task:f.task});assert.equal(f.uses,3);
});

test('authorized repair replaces a locally confirmed zombie loss and verifies native name-tag persistence',async t=>{
  const f=fixture(t,{entity:true}),project=f.store.get(f.id),e=project.components[0].data.blueprint.setupManifest.find(e=>e.kind==='entity');
  e.type='minecraft:zombie';e.spawn={uuid:'lost-zombie'};e.status='verified';f.store.save(project);
  f.task.progress.setupRepairAuthorized=true;
  const result=await f.tool().execute({phase:'entities',repair:true},{bot:f.bot,task:f.task});
  assert.equal(result.errorCode,'SCHEMATIC_FUNCTION_TEST_REQUIRED',JSON.stringify(result));assert.equal(result.setupComplete,true);assert.equal(result.functionalVerified,false);
  assert.equal(f.eggs,1);const saved=f.manifest().find(e=>e.kind==='entity');assert.equal(saved.replacementHistory[0].uuid,'lost-zombie');
  assert.equal(saved.spawn.uuid,'new-entity-1');
  const conf=f.manifest().find(e=>e.kind==='entity_configuration');assert.equal(conf.status,'adapted');assert.equal(conf.applied.persistence,'native_name_tag');
  await f.tool().execute({phase:'entities',repair:true},{bot:f.bot,task:f.task});assert.equal(f.eggs,1);
});

test('repair spawns a missing bobbing zombie on verified soul sand through a bubble column',async t=>{
  const f=fixture(t,{entity:true}),project=f.store.get(f.id),component=project.components[0],entry=component.data.blueprint.setupManifest.find(e=>e.kind==='entity');
  entry.type='minecraft:zombie';entry.offset.y=65.368;entry.spawn={uuid:'lost-bobbing-zombie'};entry.status='verified';
  component.data.blueprint.blocks.push({dx:1,dy:63,dz:1,block:'soul_sand'});f.store.save(project);
  f.world.set('(1, 64, 1)',{name:'bubble_column',props:{drag:false}});f.world.set('(1, 63, 1)',{name:'soul_sand'});
  f.task.progress.setupRepairAuthorized=true;const place=f.bot._genericPlace;
  f.bot._genericPlace=async(ref,face,options)=>{assert.equal(ref.name,'soul_sand');assert.equal(ref.position.y,63);return place(ref,face,options);};
  const result=await f.tool().execute({phase:'entities',repair:true},{bot:f.bot,task:f.task});
  assert.equal(result.setupComplete,true,JSON.stringify(result));assert.equal(f.eggs,1);assert.equal(result.functionalVerified,false);
  assert.equal(f.manifest().find(e=>e.kind==='entity').replacementHistory[0].uuid,'lost-bobbing-zombie');
  assert.equal(f.world.get('(1, 64, 1)').name,'bubble_column','no fluid or structure was removed');
});

test('blocked replacement is counted as remaining and reports its exact support failure',async t=>{
  const f=fixture(t,{entity:true}),project=f.store.get(f.id),entry=project.components[0].data.blueprint.setupManifest.find(e=>e.kind==='entity');
  entry.type='minecraft:zombie';entry.spawn={uuid:'lost'};f.store.save(project);
  f.task.progress.setupRepairAuthorized=true;f.world.set('(1, 64, 1)',{name:'air'});
  const result=await f.tool().execute({phase:'entities',repair:true},{bot:f.bot,task:f.task});
  assert.equal(result.remainingEntities,1,JSON.stringify(result));assert.equal(f.eggs,0);
  assert.equal(result.entityIssues[0].review.code,'SETUP_ENTITY_NO_FLOOR');
  assert.equal(result.configurationIssues[0].code,'SETUP_ENTITY_NO_FLOOR');
  assert.match(result.error,/1 supported entity placements remain/);
});

test('repair flag alone cannot authorize replacement of an old UUID',async t=>{
  const f=fixture(t,{entity:true}),project=f.store.get(f.id),e=project.components[0].data.blueprint.setupManifest.find(e=>e.kind==='entity');
  e.spawn={uuid:'lost'};f.store.save(project);
  const result=await f.tool().execute({phase:'entities',repair:true},{bot:f.bot,task:f.task});
  assert.equal(result.errorCode,'SCHEMATIC_SETUP_REQUIRED');assert.equal(f.eggs,0);
});

test('repair refuses to duplicate an unassigned occupant in a missing UUID pod',async t=>{
  const f=fixture(t,{entity:true}),project=f.store.get(f.id),e=project.components[0].data.blueprint.setupManifest.find(e=>e.kind==='entity');
  e.type='minecraft:zombie';e.spawn={uuid:'lost'};f.store.save(project);f.task.progress.setupRepairAuthorized=true;
  f.bot.entities.other={uuid:'unassigned',name:'zombie',position:new Vec3(1.5,65,1.5)};
  const result=await f.tool().execute({phase:'entities',repair:true},{bot:f.bot,task:f.task});
  assert.equal(f.eggs,0);assert.equal(result.errorCode,'SCHEMATIC_SETUP_REQUIRED');
  assert.equal(f.manifest().find(e=>e.kind==='entity').spawn.uuid,'lost');
});

test('repair cannot mark persistence applied when the server strips the configured name tag',async t=>{
  const f=fixture(t,{entity:true}),project=f.store.get(f.id),e=project.components[0].data.blueprint.setupManifest.find(e=>e.kind==='entity');
  e.spawn={uuid:'existing'};f.store.save(project);f.bot.entities.old={uuid:'existing',name:'villager',position:new Vec3(1.5,65,1.5)};
  const set=f.bot.creative.setInventorySlot;f.bot.creative.setInventorySlot=async(i,item)=>{if(item?.name==='name_tag')item.components=[];await set(i,item);};
  f.bot.activateEntity=()=>assert.fail('a rejected name tag must not be used');
  const result=await f.tool().execute({phase:'entities',repair:true},{bot:f.bot,task:f.task});
  assert.equal(result.errorCode,'SCHEMATIC_SETUP_REQUIRED');assert.notEqual(result.setupComplete,true);
  assert.equal(f.manifest().find(e=>e.kind==='entity_configuration').status,'pending');
});

test('repair names zombies before villagers under a one-action budget',async t=>{
  const f=fixture(t,{entity:true}),project=f.store.get(f.id),manifest=project.components[0].data.blueprint.setupManifest;
  manifest.find(e=>e.kind==='entity').spawn={uuid:'v'};
  manifest.push({id:'zombie-priority',kind:'entity',type:'minecraft:zombie',offset:{x:4.5,y:65,z:1.5},status:'verified',spawn:{uuid:'z'},data:{PersistenceRequired:1}});f.store.save(project);
  f.bot.entities.v={uuid:'v',name:'villager',position:new Vec3(1.5,65,1.5)};
  f.bot.entities.z={uuid:'z',name:'zombie',position:new Vec3(4.5,65,1.5)};
  const Item=require('prismarine-item')(f.bot.registry),set=f.bot.creative.setInventorySlot;
  f.bot.creative.setInventorySlot=async(slot,item)=>{if(Item.equal(f.bot.inventory.slots[slot],item,true))return;await set(slot,item);};
  const result=await f.tool().execute({phase:'entities',repair:true,maxActions:1},{bot:f.bot,task:f.task});
  assert.equal(result.status,'in_progress',JSON.stringify(result));
  assert.equal(f.manifest().find(e=>e.id==='configuration-zombie-priority').status,'adapted');
  assert.equal(f.manifest().find(e=>e.id==='configuration-entity-0').status,'pending');
  const next=await f.tool().execute({phase:'entities',repair:true,maxActions:1},{bot:f.bot,task:f.task});
  assert.equal(next.setupComplete,true,JSON.stringify(next));
  assert.equal(require('../src/builder/setup-completion').text(f.bot.entities.v.metadata[2]),'Name','new custom name must survive Mineflayer equality short-circuit');
});

test('repair reacquires an unloaded known mob before applying its name',async t=>{
  const f=fixture(t,{entity:true}),project=f.store.get(f.id),component=project.components[0],entry=component.data.blueprint.setupManifest.find(e=>e.kind==='entity');
  entry.spawn={uuid:'returning'};entry.status='verified';let reaches=0;
  const result=await require('../src/builder/setup-completion').completeSetup({bot:f.bot,components:[component],entities:[{entry,component,pos:new Vec3(1.5,65,1.5)}],reviewRun:'run',repairAuthorized:false,remainingActions:4,deadline:Date.now()+30000,save:()=>{},
    reach:async()=>{reaches++;f.bot.entities.mob={uuid:'returning',name:'villager',position:new Vec3(1.5,65,1.5)};},wait:async predicate=>predicate()});
  assert.ok(reaches>0);assert.equal(result.actions,1);assert.equal(f.eggs,0);
  assert.equal(component.data.blueprint.setupManifest.find(e=>e.kind==='entity_configuration').status,'adapted');
});

test('repair classifies hydraulic snapshot differences and names mobs in resumable action budgets',async t=>{
  const f=fixture(t,{fluids:true,entity:true}),use=f.bot.activateItem;f.task.progress.setupRepairAuthorized=true;
  f.bot.activateItem=()=>{use();f.world.set('(2, 65, 0)',{name:'water',props:{level:2}});};
  let result=await f.tool().execute({phase:'all',repair:true,maxActions:4},{bot:f.bot,task:f.task});
  assert.equal(result.status,'in_progress',JSON.stringify(result));assert.equal(f.task.progress.localSchematicSetup.repair,true);
  result=await f.tool().execute({phase:'all',repair:true,maxActions:4},{bot:f.bot,task:f.task});
  assert.equal(result.setupComplete,true,JSON.stringify(result));assert.equal(result.flowWarnings.length,1);
  assert.equal(result.flowWarnings[0].actual.properties.level,2);assert.equal(f.uses,3);
  result=await f.tool().execute({phase:'all'},{bot:f.bot,task:f.task});
  assert.equal(result.setupComplete,true,'normal continuation must retain the saved repair policy');assert.equal(f.uses,3);
  const component=f.store.get(f.id).components[0];
  const handoff=require('../src/builder/staged-schematic').stagedResult({ok:true,complete:true,remainingBlocks:0},component.data.blueprint,component.data.origin);
  assert.equal(handoff.errorCode,'SCHEMATIC_FUNCTION_TEST_REQUIRED');assert.equal(handoff.functionalVerified,false);
});

test('a rejected bucket interaction is re-aimed and retried without repeating verified sources',async t=>{
  const f=fixture(t,{fluids:true});const use=f.bot.activateItem;let attempts=0,looks=0;
  const look=f.bot.lookAt;f.bot.lookAt=async p=>{looks++;await look(p);};
  f.bot.activateItem=()=>{attempts++;if(attempts>1)use();};
  const result=await f.tool().execute({phase:'fluids',maxActions:1},{bot:f.bot,task:f.task});
  assert.equal(result.status,'in_progress',JSON.stringify(result));
  assert.equal(attempts,2);assert.equal(looks,2);
  assert.equal(f.manifest().find(e=>e.id==='f1').status,'verified');
  await f.tool().execute({phase:'fluids'},{bot:f.bot,task:f.task});
  assert.equal(attempts,4,'two attempts on first source, one each on lava and bubble');
});

test('a delayed server source update is observed without sending another bucket action',async t=>{
  const f=fixture(t,{fluids:true});const use=f.bot.activateItem;let attempts=0;
  f.bot.activateItem=()=>{attempts++;const timer=setTimeout(use,2300);t.after(()=>clearTimeout(timer));};
  const result=await f.tool().execute({phase:'fluids',maxActions:1},{bot:f.bot,task:f.task});
  assert.equal(result.status,'in_progress',JSON.stringify(result));assert.equal(attempts,1);
  assert.equal(f.manifest().find(e=>e.id==='f1').status,'verified');
});
test('entities are confirmed by new UUIDs, never adopted from unrelated nearby mobs or respawned on retry',async t=>{
  const f=fixture(t,{entity:true});f.bot.entities.old={uuid:'old',name:'villager',position:new Vec3(1.5,65,1.5)};
  const first=await f.tool().execute({phase:'entities'},{bot:f.bot,task:f.task});
  assert.equal(first.spawned,1,JSON.stringify(first));assert.equal(f.eggs,1);
  const e=f.manifest().find(e=>e.kind==='entity');assert.equal(e.spawn.uuid,'new-entity-1');assert.equal(e.status,'verified');
  assert.ok(f.manifest().some(e=>e.kind==='entity_configuration'&&e.status==='pending'));
  await f.tool().execute({phase:'entities'},{bot:f.bot,task:f.task});assert.equal(f.eggs,1);
  delete f.bot.entities[1];
  const missing=await f.tool().execute({phase:'entities'},{bot:f.bot,task:f.task});assert.equal(missing.errorCode,'SCHEMATIC_SETUP_REQUIRED');assert.equal(f.eggs,1);
  assert.equal(missing.entityIssues[0].review.state,'not_observed_after_visit');
});

test('recorded zombie is reloaded at its pod before being classified as missing',async t=>{
  const f=fixture(t,{entity:true}),project=f.store.get(f.id),entry=project.components[0].data.blueprint.setupManifest.find(e=>e.kind==='entity');
  entry.type='minecraft:zombie';entry.spawn={uuid:'saved-zombie'};entry.status='verified';f.store.save(project);
  f.bot.creative.startFlying=()=>{f.bot.entities.z={uuid:'saved-zombie',name:'zombie',position:new Vec3(1.5,65,1.5)};};
  const result=await f.tool().execute({phase:'entities'},{bot:f.bot,task:f.task});
  assert.equal(result.errorCode,'SCHEMATIC_SETUP_REQUIRED',JSON.stringify(result));
  assert.equal(result.entityIssues.length,0);assert.equal(result.inspections,1);assert.equal(f.eggs,0);
  assert.equal(f.manifest().find(e=>e.kind==='entity').status,'verified');
});

test('a missing recorded zombie does not prevent unfinished villager placement or trigger a replacement egg',async t=>{
  const f=fixture(t,{entity:true}),project=f.store.get(f.id),manifest=project.components[0].data.blueprint.setupManifest;
  manifest.unshift({id:'missing-zombie',kind:'entity',type:'minecraft:zombie',offset:{x:1.5,y:65,z:1.5},status:'verified',spawn:{uuid:'saved-zombie'}});f.store.save(project);
  let result=await f.tool().execute({phase:'entities'},{bot:f.bot,task:f.task});
  assert.equal(result.errorCode,'SCHEMATIC_SETUP_REQUIRED',JSON.stringify(result));
  assert.equal(f.eggs,1);assert.equal(result.spawned,1);assert.equal(result.entityIssues.length,1);
  assert.equal(result.entityIssues[0].type,'minecraft:zombie');assert.equal(result.inspections,1);
  result=await f.tool().execute({phase:'entities'},{bot:f.bot,task:f.task});
  assert.equal(result.inspections,0,'do not revisit the same missing UUID forever in one task');assert.equal(f.eggs,1);
});

test('recorded mob outside its pod is reported as moved without aborting setup',async t=>{
  const f=fixture(t,{entity:true}),project=f.store.get(f.id);
  project.components[0].data.blueprint.setupManifest.find(e=>e.kind==='entity').spawn={uuid:'moved'};f.store.save(project);
  f.bot.entities.mob={uuid:'moved',name:'villager',position:new Vec3(10,65,1.5)};
  const result=await f.tool().execute({phase:'entities'},{bot:f.bot,task:f.task});
  assert.equal(result.errorCode,'SCHEMATIC_SETUP_REQUIRED');assert.equal(result.entityIssues[0].review.state,'moved');
  assert.equal(result.entityIssues[0].review.position.x,10);assert.equal(f.eggs,0);
});

test('an inaccessible unplaced pod is deferred and another pod still gets its mob',async t=>{
  const f=fixture(t,{entity:true}),project=f.store.get(f.id);
  project.components[0].data.blueprint.setupManifest.unshift({id:'blocked-pod',kind:'entity',type:'minecraft:villager',offset:{x:10.5,y:65,z:1.5},status:'pending'});f.store.save(project);
  f.bot.world={raycast:(eye,direction,range)=>Math.floor(eye.plus(direction.scaled(range)).x)===10?{position:new Vec3(99,99,99)}:null};
  const result=await f.tool().execute({phase:'entities'},{bot:f.bot,task:f.task});
  assert.equal(result.errorCode,'SCHEMATIC_SETUP_REQUIRED',JSON.stringify(result));assert.equal(f.eggs,1);
  assert.equal(f.manifest().find(e=>e.id==='entity-0').status,'verified');
  assert.equal(result.entityIssues[0].id,'blocked-pod');assert.equal(result.entityIssues[0].review.state,'access_blocked');
  assert.equal(result.entityIssues[0].expectedPosition.x,10.5);
});

test('setup reconnect recovers a partial campfire overlap before moving to spawn',async t=>{
  const f=fixture(t,{entity:true}),project=f.store.get(f.id);
  project.components[0].data.blueprint.blocks.push({dx:0,dy:65,dz:2,block:'soul_campfire'});f.store.save(project);
  f.world.set('(0, 65, 2)',{name:'soul_campfire'});
  const blockAt=f.bot.blockAt;f.bot.blockAt=p=>{const b=blockAt(p);if(b.name==='soul_campfire')b.shapes=[[0,0,0,1,0.4375,1]];return b;};
  f.bot.dig=()=>assert.fail('campfire must not be destroyed for the small upward step');
  const result=await f.tool().execute({phase:'entities'},{bot:f.bot,task:f.task});
  assert.equal(result.spawned,1,JSON.stringify(result));assert.equal(f.eggs,1);
  assert.equal(f.world.get('(0, 65, 2)').name,'soul_campfire');
});

test('recorded mob visits are bounded and continue locally across batches',async t=>{
  const f=fixture(t),project=f.store.get(f.id),manifest=project.components[0].data.blueprint.setupManifest;
  for(let i=0;i<3;i++)manifest.push({id:`missing-${i}`,kind:'entity',type:'minecraft:zombie',offset:{x:1.5,y:65,z:1.5},status:'verified',spawn:{uuid:`z-${i}`}});
  f.store.save(project);
  let result=await f.tool().execute({phase:'entities'},{bot:f.bot,task:f.task});
  assert.equal(result.status,'in_progress',JSON.stringify(result));assert.equal(result.inspections,2);
  assert.equal(f.task.progress.localSchematicSetup.projectId,f.id);
  result=await f.tool().execute({phase:'entities'},{bot:f.bot,task:f.task});
  assert.equal(result.errorCode,'SCHEMATIC_SETUP_REQUIRED');assert.equal(result.inspections,1);
  assert.equal(result.entityIssues.length,3);assert.equal(f.eggs,0);
});

test('a successful pod visit is retained when the same task later unloads that entity',async t=>{
  const f=fixture(t,{entity:true}),project=f.store.get(f.id);
  project.components[0].data.blueprint.setupManifest.find(e=>e.kind==='entity').spawn={uuid:'reloaded'};f.store.save(project);
  let flights=0;f.bot.creative.startFlying=()=>{flights++;f.bot.entities.mob={uuid:'reloaded',name:'villager',position:new Vec3(1.5,65,1.5)};};
  const first=await f.tool().execute({phase:'entities'},{bot:f.bot,task:f.task});
  assert.equal(first.inspections,1);assert.equal(first.entityIssues.length,0);
  delete f.bot.entities.mob;const before=flights;
  const next=await f.tool().execute({phase:'entities'},{bot:f.bot,task:f.task});
  assert.equal(next.inspections,0);assert.equal(next.entityIssues.length,0);assert.equal(flights,before);assert.equal(f.eggs,0);
});

test('spawn identity is captured before a villager walks away and no block acknowledgement is awaited',async t=>{
  const f=fixture(t,{entity:true});const spawn=f.bot._genericPlace;
  f.bot._genericPlace=async(...args)=>{await spawn(...args);f.bot.entities[1].position=new Vec3(4,65,1.5);};
  const result=await f.tool().execute({phase:'entities'},{bot:f.bot,task:f.task});
  assert.equal(result.spawned,1,JSON.stringify(result));assert.equal(f.eggs,1);
  assert.equal(f.manifest().find(e=>e.kind==='entity').spawn.uuid,'new-entity-1');
  assert.equal(f.bot.listenerCount('entitySpawn'),0);
  await f.tool().execute({phase:'entities'},{bot:f.bot,task:f.task});assert.equal(f.eggs,1);
});

test('legacy uncertain attempt reconciles one moved villager in the pod without another egg',async t=>{
  const f=fixture(t,{entity:true});const project=f.store.get(f.id);
  project.components[0].data.blueprint.setupManifest.find(e=>e.kind==='entity').spawn={attempted:true,before:['old']};f.store.save(project);
  f.bot.entities.old={uuid:'old',name:'villager',position:new Vec3(1.5,65,1.5)};
  f.bot.entities.new={uuid:'moved-new',name:'villager',position:new Vec3(4,65,1.5)};
  const result=await f.tool().execute({phase:'entities'},{bot:f.bot,task:f.task});
  assert.equal(result.errorCode,'SCHEMATIC_SETUP_REQUIRED',JSON.stringify(result));
  assert.equal(f.eggs,0);assert.equal(f.manifest().find(e=>e.kind==='entity').spawn.uuid,'moved-new');
});

test('uncertain recovery rejects ambiguous mobs and UUIDs assigned to another setup entry',async t=>{
  const f=fixture(t,{entity:true});let project=f.store.get(f.id);
  project.components[0].data.blueprint.setupManifest.find(e=>e.kind==='entity').spawn={attempted:true,before:[]};f.store.save(project);
  f.bot.entities.a={uuid:'a',name:'villager',position:new Vec3(2,65,1.5)};
  f.bot.entities.b={uuid:'b',name:'villager',position:new Vec3(3,65,1.5)};
  assert.equal((await f.tool().execute({phase:'entities'},{bot:f.bot,task:f.task})).errorCode,'SETUP_ENTITY_UNCONFIRMED');
  delete f.bot.entities.b;project=f.store.get(f.id);
  project.components[0].data.blueprint.setupManifest.push({id:'claimed',kind:'entity',type:'minecraft:villager',offset:{x:2,y:65,z:1.5},status:'verified',spawn:{uuid:'a'}});f.store.save(project);
  assert.equal((await f.tool().execute({phase:'entities'},{bot:f.bot,task:f.task})).errorCode,'SETUP_ENTITY_UNCONFIRMED');
  assert.equal(f.eggs,0);
});
test('all mode continues source batches and spawns only after flow verification',async t=>{
  const f=fixture(t,{fluids:true,entity:true});let result;
  for(let i=0;i<4;i++){
    result=await f.tool().execute({phase:'all',maxActions:1},{bot:f.bot,task:f.task});
    if(i<3){assert.equal(result.status,'in_progress',JSON.stringify(result));assert.equal(f.eggs,0);}
  }
  assert.equal(f.uses,3);assert.equal(f.eggs,1);assert.equal(result.status,'setup_required');
});

test('a wet flow-level mismatch stays pending but does not block independent entity placement',async t=>{
  const f=fixture(t,{fluids:true,entity:true}),use=f.bot.activateItem;
  f.bot.activateItem=()=>{use();f.world.set('(2, 65, 0)',{name:'water',props:{level:2}});};
  const result=await f.tool().execute({phase:'all'},{bot:f.bot,task:f.task});
  assert.equal(f.eggs,1,JSON.stringify(result));assert.equal(result.remainingSources,0);
  assert.equal(result.remainingEntities,0);assert.equal(result.unverifiedFluidCount,1);
  assert.equal(result.functionalVerified,false);
  const flow=f.manifest().find(e=>e.id==='f2');
  assert.equal(flow.status,'pending');assert.equal(flow.observation.properties.level,2);
  assert.equal(result.unverifiedFluidSample[0].actual.name,'water');
  assert.equal(result.unverifiedFluidSample[0].issue,'state_mismatch');
  assert.equal(f.uses,3,'no extra bucket at the flowing cell');
});

test('source, lava and bubble mismatches still block entity placement',async t=>{
  for(const [x,name,props]of[[1,'water',{level:1}],[3,'lava',{level:1}],[4,'water',{level:0}]]){
    const f=fixture(t,{fluids:true,entity:true});
    for(const [px,type,properties]of[[1,'water',{level:0}],[2,'water',{level:1}],[3,'lava',{level:0}],[4,'bubble_column',{drag:false}]])f.world.set(`(${px}, 65, 0)`,{name:type,props:properties});
    f.world.set(`(${x}, 65, 0)`,{name,props});
    const result=await f.tool().execute({phase:'entities'},{bot:f.bot,task:f.task});
    assert.equal(result.errorCode,'SETUP_FLUIDS_PENDING',JSON.stringify(result));
    assert.equal(f.eggs,0);assert.equal(f.uses,0);
  }
});

test('missing flowing water gets bounded local surveys and still blocks mob spawning',async t=>{
  const f=fixture(t,{fluids:true,entity:true}),use=f.bot.activateItem;
  f.bot.activateItem=()=>{use();f.world.delete('(2, 65, 0)');};
  let result=await f.tool().execute({phase:'all'},{bot:f.bot,task:f.task});
  assert.equal(result.status,'in_progress',JSON.stringify(result));assert.equal(f.eggs,0);
  result=await f.tool().execute({phase:'all'},{bot:f.bot,task:f.task});
  assert.equal(result.errorCode,'SCHEMATIC_SETUP_REQUIRED');assert.equal(f.eggs,0);
  assert.equal(result.remainingEntities,1);assert.equal(result.unverifiedFluidSample[0].actual.name,'air');
  assert.equal(result.unverifiedFluidSample[0].issue,'missing_or_wrong_fluid');
  assert.equal(f.uses,3,'never replace streams with source buckets');
  const survey=f.store.get(f.id).components[0].data.setupFlowSurvey;assert.equal(survey.round,2);
  await f.tool().execute({phase:'verify'},{bot:f.bot,task:f.task});
  assert.equal(f.eggs,0);assert.equal(f.store.get(f.id).components[0].data.setupFlowSurvey.round,2);
});
test('uncertain spawn attempt is persisted before action and prevents duplicate retries',async t=>{
  const f=fixture(t,{entity:true,spawn:false});
  const first=await f.tool().execute({phase:'entities'},{bot:f.bot,task:f.task});assert.equal(first.errorCode,'SETUP_ENTITY_UNCONFIRMED');assert.equal(f.eggs,1);
  assert.equal(f.manifest().find(e=>e.kind==='entity').spawn.attempted,true);
  const again=await f.tool().execute({phase:'entities'},{bot:f.bot,task:f.task});assert.equal(again.errorCode,'SETUP_ENTITY_UNCONFIRMED');assert.equal(f.eggs,1);
});
test('setup refuses incomplete geometry, wrong world and foreign protection before item actions',async t=>{
  const f=fixture(t,{fluids:true});f.world.delete('(5, 65, 5)');
  assert.equal((await f.tool().execute({},{bot:f.bot,task:f.task})).errorCode,'SETUP_STRUCTURE_INCOMPLETE');assert.equal(f.uses,0);
  f.world.set('(5, 65, 5)',{name:'stone'});f.bot.game.dimension='the_nether';
  assert.equal((await f.tool().execute({},{bot:f.bot,task:f.task})).errorCode,'PROJECT_WORLD_MISMATCH');f.bot.game.dimension='overworld';
  f.memory.addProtectedZone({name:'foreign',min:new Vec3(3,65,0),max:new Vec3(3,65,0),dimension:'overworld'});
  assert.equal((await f.tool().execute({},{bot:f.bot,task:f.task})).errorCode,'PROTECTED_AREA_CONFLICT');assert.equal(f.uses,0);
});
test('cancellation and unverified bucket use never record successful fluid placement',async t=>{
  const f=fixture(t,{fluids:true});const c=new AbortController();c.abort();
  await assert.rejects(f.tool().execute({},{bot:f.bot,task:f.task,abortSignal:c.signal}),{code:'CANCELLED'});assert.equal(f.uses,0);
  f.bot.activateItem=()=>{};
  const result=await f.tool().execute({phase:'fluids'},{bot:f.bot,task:f.task});assert.equal(result.errorCode,'SETUP_FLUID_NOT_VERIFIED');
  assert.match(result.error,/actual.*air/);assert.match(result.error,/bounded bucket retries/);
  assert.equal(f.manifest().filter(e=>e.status==='verified').length,0);
});
test('setup continuation executes locally without a provider request',async t=>{
  const f=fixture(t,{fluids:true});let calls=0;
  f.task.progress.localSchematicSetup={projectId:f.id,phase:'fluids',maxActions:1};
  const registry={has:name=>name==='setup_schematic',executeTool:async(name,args,context)=>{calls++;return f.tool().execute(args,context);}};
  const planner=new Planner({config:f.config,toolCaller:{registry,runCycle:()=>assert.fail('must not request AI for saved setup batches')}});
  const result=await planner.runReasoningCycle({task:f.task,bot:f.bot,conversationHistory:[]});
  assert.equal(calls,1);assert.equal(result.localStage,'schematic_setup');assert.equal(result.status,'budget_exhausted');
});
test('explicit continue-setup prompt selects the existing project and queues setup instead of rebuilding',t=>{
  const f=fixture(t,{fluids:true});
  const manager=new TaskManager({config:f.config,memoryManager:f.memory,connectionManager:{getBot:()=>f.bot}});manager._processNext=()=>{};
  const task=manager.enqueueTask({instruction:'Continue setup for the existing iron farm',requestedBy:'terminal'});
  assert.equal(task.progress.projectId,f.id,JSON.stringify({task,projects:manager.projects?.recent(2)}));assert.equal(task.progress.localProjectPending,false);assert.equal(task.progress.localSchematicSetup.projectId,f.id);
});

test('completed staged farm resumes setup directly even when the prompt only says continue',t=>{
  const f=fixture(t,{fluids:true});
  const manager=new TaskManager({config:f.config,memoryManager:f.memory,connectionManager:{getBot:()=>f.bot}});manager._processNext=()=>{};
  const task=manager.enqueueTask({instruction:'Continue the existing iron farm',requestedBy:'terminal'});
  assert.equal(task.progress.projectId,f.id);assert.equal(task.progress.localProjectPending,false);
  assert.equal(task.progress.localSchematicSetup.projectId,f.id);
});

test('an explicit repair task authorizes scoped repair, while a later normal continuation does not',t=>{
  const f=fixture(t,{entity:true});const manager=new TaskManager({config:f.config,memoryManager:f.memory,connectionManager:{getBot:()=>f.bot}});manager._processNext=()=>{};
  let task=manager.enqueueTask({instruction:'Continue setup for the existing iron farm and repair all setup',requestedBy:'terminal'});
  assert.equal(task.progress.setupRepairAuthorized,true);assert.equal(task.progress.localSchematicSetup.repair,true);
  task=manager.enqueueTask({instruction:'Continue setup for the existing iron farm',requestedBy:'terminal'});
  assert.equal(task.progress.setupRepairAuthorized,false);assert.notEqual(task.progress.localSchematicSetup.repair,true);
});

test('verified staged geometry hands off setup without treating planned lava as a construction hazard',async t=>{
  const f=fixture(t,{fluids:true}),{runComponent}=require('../src/planning/project-runner');
  const project=f.store.get(f.id),component=project.components[0];
  component.data.blueprint.dimensions={width:6,height:66,length:6};
  f.world.set('(3, 65, 0)',{name:'lava',props:{level:0}});
  f.bot.dig=()=>assert.fail('setup handoff must not edit the structure');
  let result=await runComponent(f.bot,component,{config:f.config,memoryManager:f.memory});
  assert.equal(result.errorCode,'SCHEMATIC_SETUP_REQUIRED',JSON.stringify(result));
  assert.equal(result.structureComplete,true);assert.equal(result.remainingBlocks,0);
  f.world.delete('(5, 65, 5)');
  result=await runComponent(f.bot,component,{config:f.config,memoryManager:f.memory});
  assert.notEqual(result.errorCode,'BUILD_AREA_HAZARD','planned lava remains source-authorized during a partial resume');
  assert.equal(result.complete,false);assert.ok(result.remainingBlocks>0);
  f.world.set('(4, 65, 0)',{name:'lava',props:{level:0}});
  result=await runComponent(f.bot,component,{config:f.config,memoryManager:f.memory});
  assert.equal(result.errorCode,'BUILD_AREA_HAZARD','unplanned lava beside the source still blocks a partial resume');
});

test('spawn access opens only a saved roof and restores it after verified spawn',async t=>{
  const f=fixture(t,{entity:true});
  const project=f.store.get(f.id),component=project.components[0];
  const roof={dx:1,dy:67,dz:1,block:'stone'};component.data.blueprint.blocks.push(roof);f.store.save(project);
  const roofPos=new Vec3(1,67,1);f.world.set(roofPos.toString(),{name:'stone'});
  f.bot.world={raycast:()=>f.world.has(roofPos.toString())?{position:roofPos}:null};
  let dug=0;
  f.bot.dig=async block=>{assert.equal(block.position.equals(roofPos),true);dug++;f.world.delete(block.position.toString());};
  f.bot._placeBlockWithOptions=async(ref,face,options)=>{
    assert.equal(f.bot.heldItem.name.endsWith('_spawn_egg'),false);
    f.world.set(ref.position.plus(face).toString(),{name:f.bot.heldItem.name});
  };
  const result=await f.tool().execute({phase:'entities'},{bot:f.bot,task:f.task});
  assert.equal(result.spawned,1,JSON.stringify(result));assert.equal(dug,1);assert.equal(f.eggs,1);
  assert.equal(f.world.get(roofPos.toString()).name,'stone');
  assert.deepEqual(f.store.get(f.id).components[0].data.setupAccess,[]);
});

test('open water access recovers by flying above the cell without looking for or breaking a roof',async t=>{
  const f=fixture(t,{fluids:true});let approached=false,flights=0;
  // Simulate failure of the initial side approach. Only an overhead flight
  // exposes the bucket support face; water above it is not a solid roof.
  f.world.set('(1, 66, 0)',{name:'water',props:{level:1}});
  f.bot.world={raycast:()=>approached?null:{position:new Vec3(99,99,99)}};
  f.bot.pathfinder={async goto(){throw Error('side route blocked');},setGoal(){}};
  f.bot.creative.startFlying=()=>{approached=true;flights++;};
  f.bot.dig=()=>assert.fail('open basin recovery must not break blocks');
  const result=await f.tool().execute({phase:'fluids',maxActions:1},{bot:f.bot,task:f.task});
  assert.equal(result.status,'in_progress',JSON.stringify(result));assert.ok(flights>0);
  assert.equal(f.manifest().find(e=>e.id==='f1').status,'verified');
  assert.equal(f.world.get('(1, 66, 0)').name,'water');
});

test('setup time budget yields saved progress instead of reporting a roof failure',async t=>{
  const f=fixture(t,{fluids:true}),now=Date.now;let offset=0;
  t.mock.method(Date,'now',()=>now()+offset);
  const use=f.bot.activateItem;
  f.bot.activateItem=()=>{use();if(f.uses===1)offset=44100;};
  const first=await f.tool().execute({phase:'fluids'},{bot:f.bot,task:f.task});
  assert.equal(first.status,'in_progress',JSON.stringify(first));assert.equal(f.uses,1);
  assert.equal(f.task.progress.localSchematicSetup.projectId,f.id);
  const next=await f.tool().execute({phase:'fluids'},{bot:f.bot,task:f.task});
  assert.equal(next.errorCode,'SCHEMATIC_SETUP_REQUIRED');assert.equal(f.uses,3);
});

test('setup task starts without AI decomposition and pauses honestly when configuration remains',async t=>{
  const {TaskExecutor}=require('../src/planning/executor');
  const f=fixture(t,{fluids:true,entity:true});
  f.task.status='running';f.task.plan=[];f.task.progress.localSchematicSetup={projectId:f.id,phase:'all',maxActions:4};
  const registry={has:name=>name==='setup_schematic',executeTool:(name,args,context)=>f.tool().execute(args,context)};
  const planner=new Planner({config:f.config,toolCaller:{registry,runCycle:()=>assert.fail('setup is local')}});
  planner.decomposeObjective=()=>assert.fail('saved setup must not ask AI to decompose construction again');
  const executor=new TaskExecutor({config:f.config,planner});
  await executor.executeTask(f.task,{getBot:()=>f.bot,abortController:new AbortController()});
  assert.equal(f.task.status,'paused',f.task.errorMessage);assert.equal(f.task.errorCode,'SCHEMATIC_SETUP_REQUIRED');
  assert.equal(f.uses,3);assert.equal(f.eggs,1);assert.equal(f.task.progress.pauseKind,'manual');
});
