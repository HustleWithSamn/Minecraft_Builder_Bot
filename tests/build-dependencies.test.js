'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{Vec3}=require('vec3');
const registry=require('minecraft-data')('26.1'),Block=require('prismarine-block')(registry);
const {BuildDependencies}=require('../src/planning/build-dependencies');
const {WorkReservations}=require('../src/team/work-reservations');
const origin=new Vec3(0,65,0),key=p=>`${p.x},${p.y},${p.z}`;
function scene(){
 const world=new Map();
 const set=(pos,name,props={})=>{const b=Block.fromProperties(registry.blocksByName[name].id,props,0);b.position=pos;world.set(key(pos),b);};
 const bot={registry,blockAt:p=>{if(world.has(key(p)))return world.get(key(p));const b=Block.fromStateId(registry.blocksByName.air.defaultState,0);b.position=p;return b;}};
 return{world,set,bot};
}
test('connected batches follow legal click dependencies without modifying or pretending to complete the world',()=>{
 const f=scene(),cells=[0,1,2,40].map(dx=>({dx,dy:0,dz:0,block:'stone'})),graph=new BuildDependencies({blocks:cells},origin);
 f.set(origin.offset(-1,0,0),'stone');const saved=f.world.size;
 assert.deepEqual(graph.readyBatch(f.bot,cells,64).map(c=>c.dx),[0,1,2]);assert.equal(f.world.size,saved);
 assert.equal(graph.summary(f.bot).counts.satisfied,0);assert.equal(graph.inspect(f.bot,cells[3]).state,'waiting');
 assert.deepEqual(graph.readyBatch(f.bot,cells,2).map(c=>c.dx),[0,1]);
});
test('an unanchored group is not treated as ready just because its source cells touch',()=>{
 const f=scene(),cells=[0,1,2].map(dx=>({dx,dy:0,dz:0,block:'stone'})),graph=new BuildDependencies({blocks:cells},origin);
 assert.deepEqual(graph.readyBatch(f.bot,cells,64),[]);
 assert.equal(graph.summary(f.bot).counts.waiting,3);assert.ok(graph.inspect(f.bot,cells[1]).alternatives.some(a=>a.planned));
});
test('wood axis dependencies require the correct face, including within the virtual batch',()=>{
 const f=scene(),cells=[{dx:0,dy:0,dz:0,block:'stripped_spruce_wood',properties:{axis:'x'}},
 {dx:1,dy:0,dz:0,block:'stripped_spruce_wood',properties:{axis:'x'}},{dx:0,dy:1,dz:0,block:'stripped_spruce_wood',properties:{axis:'x'}}];
 f.set(origin.offset(0,-1,0),'stone');const graph=new BuildDependencies({blocks:cells},origin);
 assert.deepEqual(graph.readyBatch(f.bot,cells,64),[]);
 f.set(origin.offset(-1,0,0),'stone');assert.deepEqual(graph.readyBatch(f.bot,cells,64).map(c=>[c.dx,c.dy]),[[0,0],[1,0]]);
});
test('substrate and permanent support requirements are reported independently of nearby click faces',()=>{
 const f=scene(),cell={dx:0,dy:0,dz:0,block:'wheat'},graph=new BuildDependencies({blocks:[cell]},origin);
 f.set(origin.offset(-1,0,0),'stone');f.set(origin.offset(0,-1,0),'stone');
 assert.equal(graph.inspect(f.bot,cell).state,'waiting');assert.ok(graph.inspect(f.bot,cell).permanent.position.equals(origin.offset(0,-1,0)));
 f.set(origin.offset(0,-1,0),'farmland');assert.equal(graph.inspect(f.bot,cell).state,'ready');
 f.set(origin,'barrel');assert.equal(graph.inspect(f.bot,cell).state,'occupied');
 const read=f.bot.blockAt;f.bot.blockAt=p=>p.equals(origin)?null:read(p);assert.equal(graph.inspect(f.bot,cell).state,'unloaded');
});
test('reservations reject overlap and stale release, and cannot be modified by a caller',()=>{
 const pool=new WorkReservations(),job={bounds:{minX:0,maxX:2,minY:65,maxY:67,minZ:0,maxZ:2}};
 const a=pool.reserve('a',job);assert.throws(()=>pool.reserve('b',job),{code:'TEAM_RESERVATION_CONFLICT'});
 assert.throws(()=>pool.reserve('a',{bounds:{...job.bounds,minX:20,maxX:22}}),{code:'TEAM_RESERVATION_CONFLICT'});
 assert.throws(()=>{a.bounds.minX=100;},TypeError);const copied=pool.bounds();copied[0].minX=100;assert.equal(pool.bounds()[0].minX,0);
 assert.equal(pool.release('a','stale'),false);assert.equal(pool.release('a',a.id),true);
 const b=pool.reserve('a',job);assert.equal(pool.release('a',a.id),false);assert.equal(pool.claims.size,1);pool.clear();assert.equal(pool.release('a',b.id),false);
});
