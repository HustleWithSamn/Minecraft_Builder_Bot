'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{Vec3}=require('vec3');
const {ensureSourceRequirements,structuralCell,configureSourceRequirements}=require('../src/builder/source-configuration');
function fixture(){
 const registry=require('minecraft-data')('26.1'),world=new Map(),source=[
  {dx:0,dy:65,dz:0,block:'lectern',properties:{facing:'north',has_book:'true',powered:'false'}},
  {dx:2,dy:65,dz:0,block:'brewing_stand',properties:{has_bottle_0:'true',has_bottle_1:'true',has_bottle_2:'false'}},
  {dx:4,dy:65,dz:0,block:'wheat',properties:{age:'7'}},
 ];
 const component={data:{origin:{x:0,y:0,z:0},blueprint:{blocks:source,setupManifest:[]}}};
 world.set('0,65,0',{name:'lectern',properties:{facing:'north',has_book:false,powered:false}});
 world.set('2,65,0',{name:'brewing_stand',properties:{has_bottle_0:false,has_bottle_1:false,has_bottle_2:false}});
 world.set('4,65,0',{name:'wheat',properties:{age:0}});
 const bot={registry,version:'26.1',game:{gameMode:'creative'},entity:{position:new Vec3(.5,65,2)},
  inventory:{slots:Array(46).fill(null),items(){return this.slots.filter(Boolean);}},
  creative:{async setInventorySlot(i,item){bot.inventory.slots[i]=item;}},
  blockAt(p){const at=p.floored(),data=world.get(`${at.x},${at.y},${at.z}`)||{name:at.y===64?(at.x===4?'farmland':'stone'):'air',properties:{}};
   return{name:data.name,position:at,boundingBox:data.name==='air'?'empty':'block',getProperties:()=>({...data.properties})};},
  async equip(item){bot.heldItem=item;},getControlState:()=>false,setControlState(){},
  async _genericPlace(ref){const b=world.get(`${ref.position.x},${ref.position.y},${ref.position.z}`);
   if(bot.heldItem.name==='writable_book')b.properties.has_book=true;
   else if(bot.heldItem.name==='bone_meal')b.properties.age=Math.min(7,b.properties.age+3);},
  async openBlock(){return window;},async closeWindow(){closed++;},
  async transfer(options){assert.equal(options.count,1);assert.equal(options.sourceStart,5);assert.equal(options.destEnd,options.destStart+1);
   assert.equal(window.slots[options.destStart],null,'No existing item may be replaced');
   window.slots[options.destStart]={name:'glass_bottle',count:1};world.get('2,65,0').properties[`has_bottle_${options.destStart}`]=true;},
 };
 let closed=0,saves=0;
 const window={type:'minecraft:brewing_stand',slots:Array(41).fill(null),inventoryStart:5,inventoryEnd:41,selectedItem:null};
 const run=options=>configureSourceRequirements({bot,components:[component],abortSignal:new AbortController().signal,deadline:Date.now()+10000,maxActions:8,
  save(){saves++;},reach:async()=>{},safePosition:p=>bot.blockAt(p),wait:async predicate=>predicate(),...options});
 return{bot,component,world,window,run,get closed(){return closed;},get saves(){return saves;}};
}
test('book/bottle/crop setup uses native actions, source-exact slots and observations without changing source geometry',async()=>{
 const f=fixture(),source=JSON.stringify(f.component.data.blueprint.blocks);
 const result=await f.run();
 assert.equal(result.configurationComplete,true,JSON.stringify(result));assert.equal(result.actions,6);assert.equal(f.closed,1);
 assert.equal(f.component.data.blueprint.setupManifest.length,3);assert.ok(f.saves>3);
 assert.equal(JSON.stringify(f.component.data.blueprint.blocks),source);
 assert.ok(f.component.data.blueprint.setupManifest.find(e=>e.type==='lectern').contentPolicy.includes('blank book'));
 const again=await f.run();assert.equal(again.actions,0);assert.equal(again.configurationComplete,true);
});
test('deriving setup requirements is idempotent and leaves exact states available to source audits',()=>{
 const f=fixture(),b=f.component.data.blueprint;
 ensureSourceRequirements(b);ensureSourceRequirements(b);assert.equal(b.setupManifest.length,3);
 assert.equal(structuralCell(b.blocks[0]).properties.has_book,undefined);
 assert.equal(structuralCell(b.blocks[0]).properties.facing,'north');
 assert.equal(b.blocks[0].properties.has_book,'true');
});
test('verified crop observations are rechecked after a harvest, and verify-only never regrows a plant',async()=>{
 const f=fixture();await f.run();f.world.get('4,65,0').properties.age=0;
 const result=await f.run({verifyOnly:true});assert.equal(result.actions,0);assert.equal(result.pending,1);
 assert.equal(f.component.data.blueprint.setupManifest.find(e=>e.kind==='growth_state').status,'pending');
});
test('configuration preserves occupied unwanted brewing slots and still verifies independent crops',async()=>{
 const f=fixture();f.window.slots[2]={name:'potion',count:1};
 const result=await f.run();assert.equal(result.configurationComplete,false);assert.equal(f.window.slots[2].name,'potion');
 assert.equal(f.closed,1);assert.equal(f.world.get('4,65,0').properties.age,7);
 assert.ok(result.issues.some(e=>e.reason.includes('existing item')));
});
test('configuration respects action budgets, protection, orientation and cancellation',async()=>{
 const f=fixture();let r=await f.run({maxActions:1});assert.equal(r.actions,1);assert.ok(r.pending>0);
 r=await f.run({safePosition(){throw new Error('Foreign protection');}});assert.equal(r.actions,0);
 const g=fixture();g.world.get('0,65,0').properties.facing='south';r=await g.run();
 assert.equal(g.world.get('0,65,0').properties.has_book,false);assert.ok(r.issues.some(e=>e.reason.includes('orientation')));
 const abort=new AbortController();abort.abort();await assert.rejects(g.run({abortSignal:abort.signal}),{code:'CANCELLED'});
});
test('unacknowledged growth is not recorded as verified or rapidly retried',async()=>{
 const f=fixture();f.bot._genericPlace=async()=>{};
 const result=await f.run();assert.ok(result.pending>0);assert.equal(f.world.get('4,65,0').properties.age,0);
 assert.ok(result.issues.some(e=>e.reason.includes('not acknowledged')));
});

test('missing source crops are replanted through their real substrate after clearing only authorized natural cover',async()=>{
 const f=fixture(),b=f.component.data.blueprint;
 b.blocks.push({dx:4,dy:64,dz:0,block:'farmland',properties:{moisture:'0'}});
 f.world.set('4,64,0',{name:'farmland',properties:{moisture:7}});
 f.world.set('4,65,0',{name:'snow',properties:{layers:1}});
 const use=f.bot._genericPlace;
 f.bot._genericPlace=async(ref,...args)=>{if(f.bot.heldItem.name==='wheat_seeds')f.world.set('4,65,0',{name:'wheat',properties:{age:0}});else await use(ref,...args);};
 let dug=0;f.bot.dig=async block=>{assert.equal(block.name,'snow');dug++;f.world.set('4,65,0',{name:'air',properties:{}});};
 const result=await f.run({canBreak:()=>true});
 assert.equal(result.configurationComplete,true,JSON.stringify(result));assert.equal(dug,1);assert.equal(f.world.get('4,65,0').properties.age,7);
});

test('custom source contents cannot be certified from an occupied lectern alone',async()=>{
 const f=fixture();f.component.data.blueprint.setupManifest.push({id:'source-book',kind:'block_entity',offset:{x:0,y:65,z:0},data:{Book:{id:'minecraft:written_book',tag:{title:'Source'}}},status:'pending'});
 f.world.get('0,65,0').properties.has_book=true;
 const result=await f.run();assert.equal(result.configurationComplete,false);
 assert.ok(result.issues.some(e=>e.code==='SOURCE_BOOK_CONTENT_UNSUPPORTED'));
});
