'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {Vec3}=require('vec3'),mc=require('minecraft-data')('26.1'),Block=require('prismarine-block')(mc);
const WorldSync=require('prismarine-world/src/worldsync');
const {placementGoal,visibleReference}=require('../src/builder/autobuild-policy');
const {findReferenceCandidates}=require('../src/planning/blueprint-engine');
const {clearBody}=require('../src/bot/creative');

function fixture(){
 const cells=new Map(),world=new WorldSync({});
 const put=(p,name,props={})=>{const defaults=Block.fromStateId(mc.blocksByName[name].defaultState,0).getProperties();cells.set(p.toString(),Block.fromProperties(mc.blocksByName[name].id,{...defaults,...props},0).stateId);};
 world.getBlock=p=>{const at=p.floored(),b=Block.fromStateId(cells.get(at.toString())??0,0);b.position=at;return b;};
 const bot={world,blockAt:p=>world.getBlock(p),entity:{position:new Vec3(2.5,65,0.5)},game:{gameMode:'creative'}};
 return{bot,world,put};
}

test('a lantern sees and clicks the real fence top above the support voxel',()=>{
 const f=fixture(),target=new Vec3(0,65,0),support=new Vec3(0,64,0);f.put(support,'dark_oak_fence');
 const goal=placementGoal(f.bot,target,{hanging:'false'},'lantern'),hit=visibleReference(f.bot,goal,'lantern',{hanging:'false'});
 assert.ok(hit,'Tall fence support must have a reachable top face');assert.ok(hit.referenceBlock.position.equals(support));
 assert.equal(hit.delta.y,1.5);assert.equal(hit.faceVector.y,1);
 f.put(new Vec3(1,65,0),'stone');f.put(new Vec3(1,66,0),'stone');
 assert.equal(visibleReference(f.bot,placementGoal(f.bot,target,{hanging:'false'},'lantern'),'lantern',{hanging:'false'}),null,'Walls must still obstruct the click');
});

test('stacked standing banners use outline support without acquiring a collision box',()=>{
 const f=fixture(),target=new Vec3(0,65,0),support=new Vec3(0,64,0);f.put(support,'white_banner',{rotation:12});
 const props={rotation:'12'},refs=findReferenceCandidates(f.bot,target,props,'white_banner');
 assert.equal(refs.length,1);assert.equal(refs[0].referenceBlock.name,'white_banner');
 const hit=visibleReference(f.bot,placementGoal(f.bot,target,props,'white_banner'),'white_banner',props);
 assert.ok(hit);assert.equal(hit.delta.y,1);assert.equal(f.bot.blockAt(support).shapes.length,0);
 assert.equal(clearBody(f.bot,support.offset(0.5,0,0.5)),true,'Navigation must still walk through non-solid banners');
});

test('a special support does not permit a placement ray through unloaded terrain',()=>{
 const f=fixture(),target=new Vec3(0,65,0);f.put(new Vec3(0,64,0),'white_banner');
 const read=f.world.getBlock;f.world.getBlock=p=>p.floored().x===1?null:read(p);
 assert.equal(visibleReference(f.bot,placementGoal(f.bot,target,{rotation:'12'},'white_banner'),'white_banner',{rotation:'12'}),null);
});
