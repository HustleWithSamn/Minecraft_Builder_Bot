'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), {Vec3} = require('vec3');
const mc = require('minecraft-data')('26.1');
const {resolveBlockContract, evaluateBlockSupport} = require('../src/builder/block-contract');
const {getSupportConstraint, checkFixtureSupport} = require('../src/builder/autobuild-policy');
const at = new Vec3(10,70,10);
const block = (name, position) => ({name,position,boundingBox:name==='air'?'empty':'block',getProperties:()=>({})});

test('contracts normalize without altering source, and expose immutable independent fields', () => {
 const source={block:'minecraft:oak_stairs',rawBlockState:'oak_stairs[facing=west,shape=inner_left,half=top,waterlogged=true]'};
 const before=JSON.stringify(source), c=resolveBlockContract(source,{registry:mc,version:'26.1'});
 assert.equal(c.schemaVersion,1);assert.equal(c.minecraftVersion,'26.1');assert.equal(c.known,true);
 assert.equal(c.states.exact.facing,'west');assert.equal(c.states.neighbor.shape,'inner_left');assert.equal(c.states.interaction.waterlogged,'true');
 assert.throws(()=>{c.properties.facing='east'},TypeError);assert.equal(JSON.stringify(source),before);
});
test('click direction does not imply a permanent support dependency', () => {
 const hopper=resolveBlockContract({block:'hopper',properties:{facing:'west'}});
 assert.deepEqual(hopper.placement.referenceOffset,[-1,0,0]);assert.equal(hopper.support.kind,'none');assert.equal(hopper.temporarySupport.allowed,true);
 const lantern=resolveBlockContract({block:'lantern',properties:{hanging:'true'}});
 assert.deepEqual(lantern.support.offset,[0,1,0]);assert.equal(lantern.temporarySupport.allowed,false);
});
test('all entry points agree about stable furniture, gravity, substrate and attachment support', () => {
 const cases=[['furnace',{},'none'],['barrel',{},'none'],['anvil',{},'floor'],['wheat',{},'substrate'],['ladder',{facing:'east'},'attachment']];
 for(const [name,properties,kind] of cases){
  const c=resolveBlockContract({block:name,properties},{registry:mc});assert.equal(c.support.kind,kind,name);
  const bot={registry:mc,blockAt:p=>block('air',p)};
  assert.equal(checkFixtureSupport(bot,at,name,properties).ok,kind==='none',name);
  assert.equal(evaluateBlockSupport(c,at,bot.blockAt).ok,kind==='none',name);
  assert.equal(getSupportConstraint(name,properties).bottomOnly,c.placement.bottomOnly,name);
  if(kind!=='none'){
   const result=evaluateBlockSupport(c,at,bot.blockAt);assert.ok(result.dependency.position.equals(at.offset(...c.support.offset)));
   assert.equal(c.temporarySupport.allowed,false,'permanent support cannot be supplied then removed');
   const expected=at.offset(...c.support.offset),base=c.support.baseBlocks?.[0]||'stone';
   bot.blockAt=p=>block(p.equals(expected)?base:'air',p);assert.equal(checkFixtureSupport(bot,at,name,properties).ok,true,name);
  }
 }
});
test('chest joining is contextual click metadata and never permanent floor support', () => {
 const step={block:'chest',properties:{type:'left',facing:'north'}},partner={name:'chest',getProperties:()=>({facing:'north'})};
 const joined=resolveBlockContract(step,{partner});assert.ok(joined.placement.referenceOffset);assert.equal(joined.support.kind,'none');
 assert.equal(resolveBlockContract(step).placement.referenceOffset,null);
 const bot={blockAt:()=>partner};
 assert.deepEqual(getSupportConstraint('minecraft:chest[type=left,facing=north]',{},bot,at).referenceOffset,joined.placement.referenceOffset);
 const hopper=resolveBlockContract({block:'hopper'});assert.equal(hopper.repair.preserveData,true);assert.equal(hopper.repair.permissionsRequired,true);
});

test('Java hanging pots use side or ceiling click references without a permanent floor', () => {
 const {findReferenceCandidates}=require('../src/planning/blueprint-engine');
 for(const name of ['flower_pot','potted_fern','potted_azalea_bush','potted_flowering_azalea_bush']){
  const contract=resolveBlockContract({block:name},{registry:mc});
  assert.equal(contract.support.kind,'none',name);
  assert.equal(contract.placement.bottomOnly,false,name);
  assert.equal(contract.temporarySupport.allowed,true,name);
  const bot={blockAt:p=>block(p.equals(at.offset(0,1,0))?'iron_chain':'air',p)};
  assert.equal(evaluateBlockSupport(contract,at,bot.blockAt).ok,true);
  assert.ok(findReferenceCandidates(bot,at,{},name).some(r=>r.faceVector.equals(new Vec3(0,-1,0))),name);
  bot.blockAt=p=>block(p.equals(at.offset(1,0,0))?'stone':'air',p);
  assert.ok(findReferenceCandidates(bot,at,{},name).some(r=>r.faceVector.equals(new Vec3(-1,0,0))),name);
  bot.blockAt=p=>block('air',p);
  assert.equal(findReferenceCandidates(bot,at,{},name).length,0,'floating stability is not a fabricated click face');
 }
 for(const name of ['torch','oak_sign','oak_banner','wheat'])assert.notEqual(resolveBlockContract({block:name}).support.kind,'none',name);
});
test('unknown registry blocks cannot authorize temporary scaffolding, and returned bases cannot mutate future contracts', () => {
 const unknown=resolveBlockContract({block:'invented_block'},{registry:mc});assert.equal(unknown.known,false);assert.equal(unknown.temporarySupport.allowed,false);
 const legacy=getSupportConstraint('wheat');legacy.validBaseBlocks.clear();assert.ok(getSupportConstraint('wheat').validBaseBlocks.has('farmland'));
});
