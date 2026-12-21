'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { Vec3 } = require('vec3');
const { toNotchianYaw } = require('mineflayer/lib/conversions');
const { loadSchematic, matchesBlock } = require('../src/builder/schematic-library');
const { placeWithState, getSupportConstraint } = require('../src/builder/autobuild-policy');
const { findReferenceCandidates, BlueprintEngine } = require('../src/planning/blueprint-engine');
const { blockStateToSurvivalItem } = require('../src/builder/skill-adapter');
const { auditBlueprint } = require('../src/builder/schematic-audit');
const { stageBlueprint } = require('../src/builder/staged-schematic');
const { buildConfig } = require('../src/utils/config');
const filename = 'Iron_farm_3-4kh-from-abfielder.litematic';
const opposite = { north: 'south', south: 'north', east: 'west', west: 'east', up: 'down', down: 'up' };
const faceName = f => f.x > 0 ? 'east' : f.x < 0 ? 'west' : f.z > 0 ? 'south' : f.z < 0 ? 'north' : f.y > 0 ? 'up' : 'down';

test('every iron farm block-state variant has catalog, item and placement-contract coverage or explicit manual setup', async t => {
  const source = await loadSchematic(filename, '26.1');
  const audit = auditBlueprint(source, '26.1');
  assert.equal(audit.blockTypes, 16);
  assert.deepEqual(audit.catalogErrors, []);
  const staged = stageBlueprint(source);
  assert.equal(new Set(staged.blocks.map(b => b.block)).size, 13);
  for (const entry of audit.entries) {
    if (['water', 'lava', 'bubble_column'].includes(entry.block)) {
      assert.equal(entry.placement, 'manual-setup');
      assert.ok(staged.setupManifest.some(e => e.kind === 'special_block' && e.type === entry.block));
      continue;
    }
    assert.ok(entry.contractFamily, entry.block);
    for (const props of entry.stateVariants) await t.test(`${entry.block} ${JSON.stringify(props)}`, async () => {
      const step = { block: entry.block, properties: props }, mapped = blockStateToSurvivalItem(entry.block, props);
      if (mapped.skipPlacement) {
        assert.equal(props.part, 'head');
        // Validate each source head against the foot that will generate it.
        const delta = { north: [0,0,1], south: [0,0,-1], east: [-1,0,0], west: [1,0,0] }[props.facing];
        for (const head of source.blocks.filter(b => b.block === entry.block && b.properties.part === 'head' && b.properties.facing === props.facing)) {
          assert.ok(source.blocks.some(b => b.block === entry.block && b.properties.part === 'foot' && b.properties.facing === props.facing &&
            b.dx === head.dx + delta[0] && b.dy === head.dy && b.dz === head.dz + delta[2]));
        }
        return;
      }
      const target = new Vec3(0, 65, 0);
      const offset = getSupportConstraint(entry.block, props).referenceOffset || (props.type === 'top' ? [0,1,0] : [0,-1,0]);
      const reference = { name: 'stone', position: target.offset(...offset), boundingBox: 'block' };
      let yaw = 0, actual = null;
      const bot = { entity: { position: target.offset(2,0,0) },
        look: async y => { yaw = y; }, waitForTicks: async () => {},
        blockAt: p => p.equals(reference.position) ? reference : actual || { name: 'air', position: p, boundingBox: 'empty' },
        async _placeBlockWithOptions(ref, face, options) {
          assert.equal(ref.position.plus(face).equals(target), true);
          const quarter = ((Math.round(toNotchianYaw(yaw) / 90) % 4) + 4) % 4;
          const look = ['south', 'west', 'north', 'east'][quarter];
          const found = {};
          if (props.facing) found.facing = entry.block === 'hopper' ? opposite[faceName(face)]
            : entry.block.endsWith('_wall_sign') ? faceName(face)
              : entry.block === 'chest' ? opposite[look] : look;
          if (entry.block.endsWith('_slab')) found.type = face.y < 0 ? 'top' : face.y > 0 ? 'bottom' : options.delta.y > 0.5 ? 'top' : 'bottom';
          if (entry.block.endsWith('_stairs')) found.half = options.half;
          if (entry.block.endsWith('_fence_gate')) found.open = false;
          actual = { name: entry.block, position: target, boundingBox: 'block', getProperties: () => found };
        },
        activateBlock: async live => { live.getProperties().open = !live.getProperties().open; },
      };
      const refs = findReferenceCandidates(bot, target, props, entry.block);
      assert.equal(refs.length, 1);
      await placeWithState(bot, refs[0].referenceBlock, refs[0].faceVector, step, props);
      const found = actual.getProperties();
      for (const key of ['facing', 'half', 'open']) if (props[key] !== undefined) assert.equal(String(found[key]), props[key], key);
      if (entry.block.endsWith('_slab')) assert.equal(found.type, props.type);
    });
  }
});

test('first chest is accepted as single during placement; pair must join before final verification', async () => {
  const world = new Map(), origin = new Vec3(0,65,0), registry = require('minecraft-data')('26.1');
  const bot = { registry, game: { gameMode: 'creative' }, entity: { position: new Vec3(0,65,2), velocity: new Vec3(0,0,0) },
    inventory: { slots: Array(46).fill(null), items() { return this.slots.filter(Boolean); } },
    creative: { async setInventorySlot(i, item) { bot.inventory.slots[i] = item; } },
    look: async () => {}, equip: async item => { bot.heldItem = item; },
    blockAt(p) { const pos=p.floored(), saved=world.get(pos.toString()); return { name: saved ? 'chest' : pos.y===64 ? 'stone' : 'air',
      position: pos, boundingBox: saved || pos.y===64 ? 'block':'empty', getProperties: () => saved || {} }; },
    async _placeBlockWithOptions(ref, face) {
      const target=ref.position.plus(face);
      world.set(target.toString(), { facing:'north', type:'single', waterlogged:false });
      if(world.size===2) { world.get('(0, 65, 0)').type='left'; world.get('(1, 65, 0)').type='right'; }
    },
  };
  const blocks = ['left','right'].map((type,dx)=>({dx,dy:0,dz:0,block:'chest',properties:{facing:'north',type,waterlogged:'false'}}));
  const result=await BlueprintEngine.executeBlueprint(bot,origin,{name:'pair',blocks},{config:buildConfig(),registerStructure:false});
  assert.equal(result.complete,true,JSON.stringify(result));
  assert.equal(world.size,2);
  const single={name:'chest',getProperties:()=>({facing:'north',type:'single',waterlogged:false})};
  assert.equal(matchesBlock(single,blocks[0],{placement:true}),true);
  assert.equal(matchesBlock(single,blocks[0]),false);
});

test('neighbor-computed state variants never relax final verification', async () => {
  const { isNeighborProperty } = require('../src/builder/state-policy');
  const source = await loadSchematic(filename, '26.1');
  for (const cell of source.blocks) for (const [key, value] of Object.entries(cell.properties)) {
    if (!isNeighborProperty(cell.block, key)) continue;
    const actual = { name: cell.block, getProperties: () => ({ ...cell.properties, [key]: value === 'none' ? 'low' : value === 'left' ? 'single' : '__different__' }) };
    assert.equal(matchesBlock(actual, cell, { placement: true }), true, `${cell.block}.${key}`);
    assert.equal(matchesBlock(actual, cell), false, `${cell.block}.${key}`);
  }
});

test('wall attachment never selects a different adjacent face even when that face is nearer', () => {
  const bot = { blockAt: p => ({ name:'stone', position:p, boundingBox:'block' }) };
  const target = new Vec3(0,65,0);
  for(const [facing, offset] of Object.entries({ north:[0,0,1],south:[0,0,-1],east:[-1,0,0],west:[1,0,0] })) {
    for(const block of ['oak_wall_sign','wall_torch','ladder']) {
      const refs=findReferenceCandidates(bot,target,{facing},block);
      assert.equal(refs.length,1);
      assert.equal(refs[0].referenceBlock.position.equals(target.offset(...offset)),true);
    }
  }
});

test('floating double chests select their designated partner rather than a touching row or floor', async () => {
  const { chestPartnerOffset } = require('../src/builder/state-policy');
  const source = await loadSchematic(filename,'26.1');
  for(const cell of source.blocks.filter(b=>b.block==='chest')) {
    const target=new Vec3(cell.dx,cell.dy,cell.dz), props=cell.properties;
    const offset=chestPartnerOffset('chest',props);
    const partner=source.blocks.find(b=>b.block==='chest' && b.dx===cell.dx+offset[0] && b.dy===cell.dy && b.dz===cell.dz+offset[2]);
    assert.ok(partner,'source must contain the required matching half');
    const bot={blockAt:p=>({name:'chest',position:p,boundingBox:'block',getProperties:()=>({facing:props.facing,type:'single'})})};
    const refs=findReferenceCandidates(bot,target,props,'chest');
    assert.equal(refs.length,1);
    assert.equal(refs[0].referenceBlock.position.equals(target.offset(...offset)),true);
  }
});

test('all repository schematics are audited without executing them; every failure has an explicit report', async () => {
  const fs = require('node:fs/promises');
  const { LIBRARY } = require('../src/builder/schematic-library');
  const files = (await fs.readdir(LIBRARY)).filter(name => /\.(schem|schematic|litematic|nbt)$/.test(name));
  let loaded = 0, oversized = 0;
  for (const file of files) {
    let source;
    try { source = await loadSchematic(file, '26.1'); }
    catch(error) { assert.equal(error.code,'SCHEMATIC_TOO_LARGE',file); oversized++; continue; }
    const report=auditBlueprint(source,'26.1');
    assert.equal(report.liveVerified,false);
    assert.equal(report.entries.reduce((n,e)=>n+e.count,0),source.blocks.length);
    for(const entry of report.entries) assert.ok(entry.placement && entry.stateVariants.length);
    loaded++;
  }
  assert.equal(loaded+oversized,files.length);
  assert.ok(loaded>=13);
});

test('resume reports every invalid item/state before any world edits', async () => {
  const { runBlueprint } = require('../src/planning/project-runner');
  const bot = { version: '26.1', blockAt() { assert.fail('preflight must run before world reads'); } };
  const result = await runBlueprint(bot, { origin: { x:0,y:65,z:0 }, blueprint: { name:'bad', template:'schematic', blocks:[
    { dx:0,dy:0,dz:0,block:'piston_head',properties:{} },
    { dx:1,dy:0,dz:0,block:'water_cauldron',properties:{level:'1'} },
    { dx:2,dy:0,dz:0,block:'stone',properties:{facing:'west'} },
  ] } }, { config: buildConfig() });
  assert.equal(result.errorCode,'SCHEMATIC_CATALOG_UNSUPPORTED');
  assert.equal(result.placementAudit.catalogErrors.length,3);
});

test('state repair never destroys a chest inventory or sign text for orientation', async () => {
  const origin=new Vec3(0,65,0);
  for(const name of ['chest','oak_wall_sign']) {
    const bot={ game:{gameMode:'creative'}, blockAt:p=>({name,position:p,getProperties:()=>({facing:'east',type:'single'})}),
      dig:()=>assert.fail('must not destroy data-bearing block') };
    const result=await BlueprintEngine.correctMismatchedStates(bot,origin,[{cell:{dx:0,dy:0,dz:0,block:name,properties:{facing:'north'}},reason:'Different block state'}],{config:buildConfig()});
    assert.equal(result.correctedCount,0);
    assert.equal(result.remainingCount,1);
  }
});
