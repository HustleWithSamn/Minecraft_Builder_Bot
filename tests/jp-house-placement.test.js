'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{Vec3}=require('vec3');
const mc=require('minecraft-data')('26.1'),Block=require('prismarine-block')(mc);
const {toNotchianYaw,toNotchianPitch}=require('mineflayer/lib/conversions');
const {loadSchematic,matchesBlock}=require('../src/builder/schematic-library');
const {auditBlueprint}=require('../src/builder/schematic-audit');
const {stageBlueprint}=require('../src/builder/staged-schematic');
const {findReferenceCandidates,BlueprintEngine}=require('../src/planning/blueprint-engine');
const {getSupportConstraint,placeWithState}=require('../src/builder/autobuild-policy');
const {blockStateToSurvivalItem}=require('../src/builder/skill-adapter');
const filename='JP-House1-from-abfielder.litematic';
const opposite={north:'south',south:'north',east:'west',west:'east'};
const faceName=f=>f.x>0?'east':f.x<0?'west':f.z>0?'south':f.z<0?'north':f.y>0?'up':'down';

function fixture(step){
  const world=new Map(),target=new Vec3(0,65,0);let yaw=Math.PI,pitch=0;
  const write=(p,name,props={})=>{
    const defaults=Block.fromStateId(mc.blocksByName[name].defaultState,0).getProperties();
    const properties={...defaults,...props};
    const live={name,position:p.clone(),boundingBox:mc.blocksByName[name].boundingBox,getProperties:()=>properties};
    world.set(p.toString(),live);return live;
  };
  const bot={registry:mc,game:{gameMode:'creative'},entity:{position:target.offset(2,0,0)},
    inventory:{slots:Array(46).fill(null),items(){return this.slots.filter(Boolean);}},
    creative:{async setInventorySlot(i,item){bot.inventory.slots[i]=item;}},
    async equip(item){bot.heldItem=item;},async look(y,p){yaw=y;pitch=p;},waitForTicks:async()=>{},
    blockAt:p=>world.get(p.toString())||{name:'air',position:p,boundingBox:'empty',getProperties:()=>({})},
    async _placeBlockWithOptions(ref,face,options){
      const pos=ref.position.plus(face),name=step.block.startsWith('potted_')?'flower_pot':step.block.endsWith('_cauldron')?'cauldron':step.block;
      const props={},look=['south','west','north','east'][((Math.round(toNotchianYaw(yaw)/90)%4)+4)%4];
      if(mc.blocksByName[name].states?.some(state=>state.name==='waterlogged'))props.waterlogged=false;
      if(step.properties.axis)props.axis=face.x?'x':face.z?'z':'y';
      if(step.properties.facing){
        props.facing=name==='barrel'&&Math.abs(toNotchianPitch(pitch))>45?(toNotchianPitch(pitch)>0?'up':'down'):
          /_wall_sign$/.test(name)||name==='ladder'?faceName(face):name.endsWith('_trapdoor')&&face.y===0?faceName(face):
            /_(stairs|door|bed|fence_gate)$/.test(name)?look:opposite[look];
      }
      if(name.endsWith('_slab'))props.type=face.y>0?'bottom':face.y<0?'top':options.delta.y>0.5?'top':'bottom';
      if(name.endsWith('_stairs')||name.endsWith('_trapdoor'))props.half=face.y<0?'top':face.y>0?'bottom':options.delta.y>0.5?'top':'bottom';
      if(name.endsWith('_door')){
        const delta=options.delta||new Vec3(0.5,1,0.5);
        // Isolated doorway: hinge follows the aimed side, relative to facing.
        const hit={north:0.5-delta.x,south:delta.x-0.5,east:0.5-delta.z,west:delta.z-0.5}[props.facing];
        props.hinge=hit>0?'left':'right';props.half='lower';
      }
      if(['lantern','soul_lantern'].includes(name))props.hanging=face.y<0;
      if(step.properties.rotation!==undefined)props.rotation=String((Math.round((toNotchianYaw(yaw)+180)*16/360)%16+16)%16);
      if(name.endsWith('_hanging_sign'))props.attached=false;
      if(name.endsWith('_fence_gate')||name.endsWith('_trapdoor')||name.endsWith('_door'))props.open=false;
      write(pos,name,props);
      if(name.endsWith('_door'))write(pos.offset(0,1,0),name,{...props,half:'upper'});
    },
    async _genericPlace(ref){
      const name=bot.heldItem.name,live=bot.blockAt(ref.position),props=live.getProperties();
      if(name.endsWith('_slab')&&live.name===name)write(ref.position,name,{...props,type:'double'});
      else if(live.name==='flower_pot')write(ref.position,'potted_'+name);
      else if(live.name==='cauldron'&&name==='water_bucket')write(ref.position,'water_cauldron',{level:3});
      else if(live.name.endsWith('_copper_golem_statue')&&name==='stick'){
        const poses=['standing','sitting','running','star'];write(ref.position,live.name,{...props,copper_golem_pose:poses[(poses.indexOf(props.copper_golem_pose)+1)%4]});
      }else assert.fail(`Unexpected native interaction ${name} on ${live.name}`);
    },
    async activateBlock(live){live.getProperties().open=!live.getProperties().open;},
  };
  const support=getSupportConstraint(step.block,step.properties);
  const offset=support.referenceOffset||(step.properties.axis==='x'?[-1,0,0]:step.properties.axis==='z'?[0,0,-1]:step.properties.half==='top'||step.properties.type==='top'?[0,1,0]:[0,-1,0]);
  write(target.offset(...offset),step.block==='nether_wart'?'soul_sand':'stone');
  return{bot,target,write};
}

test('JP house: all 50 block types and 189 source variants have an explicit placement/setup contract',async t=>{
  const source=await loadSchematic(filename,'26.1'),audit=auditBlueprint(source,'26.1'),staged=stageBlueprint(source);
  assert.equal(source.blocks.length,4188);assert.equal(audit.blockTypes,50);assert.equal(audit.stateVariants,189);assert.deepEqual(audit.catalogErrors,[]);
  for(const entry of audit.entries){
    assert.ok(entry.contractFamily,entry.block);
    for(const properties of entry.stateVariants)await t.test(entry.block+' '+JSON.stringify(properties),async()=>{
      const mapped=blockStateToSurvivalItem(entry.block,properties);
      if(mapped.skipPlacement){assert.ok(['upper','head'].includes(properties.half||properties.part));return;}
      const sourceCell=source.blocks.find(b=>b.block===entry.block&&JSON.stringify(b.properties)===JSON.stringify(properties));
      const step=staged.blocks.find(b=>b.dx===sourceCell.dx&&b.dy===sourceCell.dy&&b.dz===sourceCell.dz);
      const {bot,target}=fixture(step);
      const item={name:mapped.item,count:64};bot.inventory.slots[36]=item;bot.heldItem=item;
      const refs=findReferenceCandidates(bot,target,step.properties,step.block);assert.ok(refs.length,entry.block);
      await placeWithState(bot,refs[0].referenceBlock,refs[0].faceVector,step,step.properties);
      assert.equal(matchesBlock(bot.blockAt(target),step,{placement:true}),true,JSON.stringify(bot.blockAt(target).getProperties()));
    });
  }
});

test('JP cauldron and flower pots include all configuration materials; crop maturity is retained for verification',async()=>{
  const source=await loadSchematic(filename,'26.1'),staged=stageBlueprint(source);
  const materials=BlueprintEngine.calculateMaterialRequirements(source).materials;
  assert.equal(materials.cauldron,1);assert.equal(materials.water_bucket,1);assert.equal(materials.cherry_sapling,1);assert.equal(materials.dark_oak_sapling,1);
  const growth=staged.setupManifest.filter(e=>e.kind==='growth_state');assert.equal(growth.length,3);
  assert.equal(staged.setupManifest.filter(e=>e.kind==='block_entity'&&e.status==='pending').length,0,'188 empty records must not become manual setup blockers');
  for(const entry of growth){assert.equal(entry.data.properties.age,'3');assert.equal(source.blocks.find(c=>c.dx===entry.offset.x&&c.dy===entry.offset.y&&c.dz===entry.offset.z).properties.age,'3');assert.equal(entry.status,'pending');}
});

test('non-default signs, contents and components are retained as explicit setup requirements',()=>{
  const {defaultBlockEntity}=require('../src/builder/staged-schematic');
  assert.equal(defaultBlockEntity({components:{},Items:[],last_interacted_slot:-1}),true);
  assert.equal(defaultBlockEntity({Items:[{id:'minecraft:diamond',count:1}]}),false);
  assert.equal(defaultBlockEntity({components:{'minecraft:custom_name':'Title'}}),false);
  assert.equal(defaultBlockEntity({front_text:{messages:['hello','','',''],color:'black',has_glowing_text:0}}),false);
  assert.equal(defaultBlockEntity({front_text:{messages:[' ','','',''],color:'black',has_glowing_text:0}}),true);
  assert.equal(defaultBlockEntity({front_text:{messages:['','','',''],color:'red',has_glowing_text:0}}),false);
});

test('house setup verifies natural maturity without repair authorization or farm-only completion requirements',async t=>{
  const {MemoryManager}=require('../src/memory/memory-manager'),{projectsFor}=require('../src/memory/build-projects'),{buildConfig}=require('../src/utils/config');
  const memory=new MemoryManager(':memory:');t.after(()=>memory.close());const config=buildConfig();
  const cell={dx:0,dy:0,dz:0,block:'nether_wart',properties:{},item:'nether_wart'},f=fixture(cell);
  f.bot.version='26.1';f.bot.game.dimension='overworld';
  f.write(f.target,'nether_wart',{age:0});
  const task={id:'house-maturity',instruction:'Build JP house',progress:{}};
  const store=projectsFor(memory,config),saved=store.register(task,f.bot,'schematic',{filename:'JP-House1-from-abfielder.litematic',origin:f.target,blueprint:{name:'JP-House1',staged:true,template:'schematic',blocks:[cell],air:[],dimensions:{width:1,height:1,length:1},setupManifest:[{id:'growth',kind:'growth_state',offset:{x:0,y:0,z:0},status:'pending',data:{block:'nether_wart',properties:{age:'3'}}}]}});
  const tool=require('../src/tools/schematic-setup').createSchematicSetupTools({config,memoryManager:memory})[0];
  let result=await tool.execute({projectId:saved.project.id,phase:'verify'},{bot:f.bot,task,abortSignal:new AbortController().signal});
  assert.equal(result.complete,false);assert.equal(result.pendingGrowth,1);assert.equal(f.bot.blockAt(f.target).getProperties().age,0);
  f.write(f.target,'nether_wart',{age:3});
  result=await tool.execute({projectId:saved.project.id,phase:'verify'},{bot:f.bot,task,abortSignal:new AbortController().signal});
  assert.equal(result.complete,true,JSON.stringify(result));assert.equal(result.setupComplete,true);assert.equal(result.functionalVerified,false);
  f.write(f.target,'air');
  result=await tool.execute({projectId:saved.project.id,phase:'verify'},{bot:f.bot,task,abortSignal:new AbortController().signal});
  assert.equal(result.complete,false);assert.equal(result.errorCode,'SETUP_STRUCTURE_INCOMPLETE');
});

test('JP support constraints reject sideways log clicks, wrong trapdoor sides and floor support for hanging lamps',()=>{
  const pos=new Vec3(0,65,0),bot={blockAt:p=>({name:'stone',position:p,boundingBox:'block'})};
  for(const axis of ['x','y','z'])for(const ref of findReferenceCandidates(bot,pos,{axis},'spruce_log'))assert.ok(ref.faceVector[axis]);
  const refs=findReferenceCandidates(bot,pos,{hanging:'true'},'lantern');assert.equal(refs.length,1);assert.equal(refs[0].faceVector.y,-1);
  for(const facing of ['north','south','east','west'])for(const ref of findReferenceCandidates(bot,pos,{facing,half:'bottom'},'spruce_trapdoor'))if(!ref.faceVector.y)assert.equal(faceName(ref.faceVector),facing);
});

test('interrupted composite placements finish in place and cancellation preserves the base block',async()=>{
  const {finishPlacement,isConfigurationBase}=require('../src/builder/placement-configuration');
  for(const [block,base,props]of[['water_cauldron','cauldron',{level:'3'}],['potted_cherry_sapling','flower_pot',{}],['dark_oak_slab','dark_oak_slab',{type:'double',waterlogged:'false'}]]){
    const step={block,properties:props,item:blockStateToSurvivalItem(block,props).item},f=fixture(step);
    f.write(f.target,base,base.endsWith('_slab')?{type:'bottom',waterlogged:false}:{});
    assert.equal(isConfigurationBase(f.bot.blockAt(f.target),step),true);
    const abort=new AbortController();abort.abort();
    await assert.rejects(finishPlacement(f.bot,f.target,step,props,{abortSignal:abort.signal}),/cancelled/i);
    assert.equal(f.bot.blockAt(f.target).name,base);
    await finishPlacement(f.bot,f.target,step,props);
    assert.equal(matchesBlock(f.bot.blockAt(f.target),step),true);
  }
});
