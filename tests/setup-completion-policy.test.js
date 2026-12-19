'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {passiveBlockConfiguration,supportedEntityProfile,text}=require('../src/builder/setup-completion');
test('empty export inventories/timers and cosmetic text are optional without erasing live items',()=>{
  assert.equal(passiveBlockConfiguration({Items:[],TransferCooldown:0}),true);
  assert.equal(passiveBlockConfiguration({Text1:'{"text":"A"}',Color:'black'}),true);
  assert.equal(passiveBlockConfiguration({Items:[{id:'minecraft:diamond',Count:1}]}),false);
  assert.equal(passiveBlockConfiguration({Command:'say hello'}),false);
  assert.equal(passiveBlockConfiguration({CookingTimes:[5]}),false);
});
test('functional entity adapters reject unsupported effects, babies and custom equipment',()=>{
  assert.equal(supportedEntityProfile({id:'minecraft:zombie',PersistenceRequired:1,CustomName:'Name'}),true);
  assert.equal(supportedEntityProfile({IsBaby:1}),false);
  assert.equal(supportedEntityProfile({ActiveEffects:[{}]}),false);
  assert.equal(supportedEntityProfile({ArmorItems:[{id:'minecraft:diamond_helmet'}]}),false);
  assert.equal(text({type:'compound',value:{text:{type:'string',value:'Farm Zombie'}}}),'Farm Zombie');
});
test('named creative items serialize correctly for real client-to-server protocol 26.1',()=>{
  const version='26.1',registry=require('minecraft-data')(version),Item=require('prismarine-item')(registry);
  const helper=require('../src/bot/creative-components');const bot={version};
  const components=[{type:'custom_name',data:{type:'string',value:'Farm Zombie'}}];
  const item=new Item(registry.itemsByName.name_tag.id,1,0);item.components=helper.encode(bot,components);
  const serializer=require('minecraft-protocol').createSerializer({state:'play',isServer:false,version});
  const packet=serializer.createPacketBuffer({name:'set_creative_slot',params:{slot:36,item:Item.toNotch(item)}});
  assert.ok(packet.length>10);assert.equal(helper.equal(bot,item.components,components),true);
  assert.equal(helper.equal(bot,item.components,[{type:'custom_name',data:{type:'string',value:'Different'}}]),false);
  const decoded=serializer.proto.parsePacketBuffer('anonymousNbt',item.components[0].data).data;
  assert.equal(text(decoded),'Farm Zombie');
});

test('all four actual iron-farm zombie columns resolve the soul-sand floor below their bubble column',async()=>{
  const {Vec3}=require('vec3'),{resolveSpawnSupport}=require('../src/builder/setup-completion');
  const registry=require('minecraft-data')('26.1'),Block=require('prismarine-block')(registry);
  const blueprint=await require('../src/builder/schematic-library').loadSchematic('Iron_farm_3-4kh-from-abfielder.litematic','26.1');
  const origin={x:-62,y:72,z:148},map=new Map(blueprint.blocks.map(c=>[`${origin.x+c.dx},${origin.y+c.dy},${origin.z+c.dz}`,c]));
  const bot={blockAt(p){const at=p.floored(),cell=map.get(`${at.x},${at.y},${at.z}`),b=Block.fromProperties(registry.blocksByName[cell?.block||'air'].id,cell?.properties||{},0);b.position=at;return b;}};
  for(const [x,z,dy]of[[4,27,22.368126568],[24,47,22.313454861],[24,7,22.075261271],[44,27,22.338044958]]){
    const {floor,target}=resolveSpawnSupport(bot,{data:{origin,blueprint}},new Vec3(origin.x+x+0.5,origin.y+dy,origin.z+z+0.5));
    assert.equal(floor.name,'soul_sand');assert.equal(floor.position.y,92);assert.equal(target.y,93);
    assert.equal(bot.blockAt(target).name,'bubble_column');
  }
});

test('spawn support cannot tunnel through a foreign floor or unloaded bubble column',()=>{
  const {Vec3}=require('vec3'),{resolveSpawnSupport}=require('../src/builder/setup-completion');
  const component={data:{origin:{x:0,y:0,z:0},blueprint:{blocks:[]}}};
  let unloaded=false;
  const bot={blockAt(p){if(unloaded)return null;return{name:p.y===63?'stone':'bubble_column',boundingBox:p.y===63?'block':'empty',position:p,getProperties:()=>({})};}};
  assert.throws(()=>resolveSpawnSupport(bot,component,new Vec3(0.5,65.3,0.5)),{code:'SETUP_ENTITY_NO_FLOOR'});
  unloaded=true;assert.throws(()=>resolveSpawnSupport(bot,component,new Vec3(0.5,65.3,0.5)),{code:'SETUP_UNLOADED'});
});
