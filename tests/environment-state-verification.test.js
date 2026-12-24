'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{Vec3}=require('vec3');
const {matchesBlock,matchesConstructionBlock,naturalEnvironmentDifferences}=require('../src/builder/schematic-library');
const {verifyProject}=require('../src/planning/construction-verifier');
const block=(name,properties)=>({name,properties,position:new Vec3(0,64,0),boundingBox:'block',getProperties:()=>properties});

test('natural farmland hydration is accepted for construction and retained as an exact source difference',()=>{
 const expected={block:'farmland',properties:{moisture:'0'}},actual=block('farmland',{moisture:'7'}),source=JSON.stringify(expected);
 assert.equal(matchesBlock(actual,expected),false);
 assert.equal(matchesConstructionBlock(actual,expected),true);
 assert.deepEqual(naturalEnvironmentDifferences(actual,expected),[{property:'moisture',source:'0',actual:'7',reason:'Natural hydration of source farmland'}]);
 assert.equal(JSON.stringify(expected),source);
 const project={instruction:'Place farmland',components:[{id:'soil',kind:'blueprint',complete:true,data:{origin:{x:0,y:64,z:0},blueprint:{blocks:[{...expected,dx:0,dy:0,dz:0}]}}}]};
 const result=verifyProject(project,{blockAt:()=>actual});
 assert.equal(result.complete,true,JSON.stringify(result));assert.equal(result.environmentChanges.length,1);assert.equal(result.missingCount,0);
});

test('hydration policy never forgives wrong blocks, missing hydration, other properties, or invalid moisture',()=>{
 const dry={block:'farmland',properties:{moisture:'0'}};
 for(const actual of [block('dirt',{moisture:7}),block('farmland',{moisture:8}),block('farmland',{}),null])assert.equal(matchesConstructionBlock(actual,dry),false);
 assert.equal(matchesConstructionBlock(block('farmland',{moisture:0}),{block:'farmland',properties:{moisture:'7'}}),false);
 assert.equal(matchesConstructionBlock(block('farmland',{moisture:7}),{...dry,properties:{moisture:'0',unexpected:'required'}}),false);
 assert.equal(matchesConstructionBlock(block('oak_fence_gate',{open:false,facing:'north'}),{block:'oak_fence_gate',properties:{open:'true',facing:'north'}}),false);
});
test('open fence gates with empty collision shapes still have an occlusion-checked interaction target',()=>{
 const {interactionGoal}=require('../src/builder/autobuild-policy');
 const target=new Vec3(23,71,173),eye=new Vec3(25.5,72.62,175.8);
 const openGate={name:'spruce_fence_gate',position:target,shapes:[],boundingBox:'empty',getProperties:()=>({open:true,facing:'west'})};
 const clearBot={blockAt:()=>openGate,world:{raycast:()=>null}};
 const hit=interactionGoal(clearBot,target).getFaceAndRef(eye);
 assert.ok(hit);
 assert.deepEqual(hit.to,new Vec3(23.5,71.5,173.5));
 const wallBot={blockAt:()=>openGate,world:{raycast:()=>({position:new Vec3(24,71,174)})}};
 assert.equal(interactionGoal(wallBot,target).getFaceAndRef(eye),null);
});
test('isSnowCoveredSubstrate accepts snowy=true only when snow sits directly above matching substrate',()=>{
 const {isSnowCoveredSubstrate}=require('../src/builder/state-policy');
 const pos=new Vec3(29,85,4),expected={block:'grass_block',properties:{snowy:'false'}};
 const actual=block('grass_block',{snowy:true});
 const snowBot={blockAt:p=>p.y===86?block('snow',{layers:1}):actual};
 const clearBot={blockAt:p=>p.y===86?block('air',{}):actual};
 assert.equal(isSnowCoveredSubstrate(snowBot,pos,expected,actual),true);
 assert.equal(isSnowCoveredSubstrate(clearBot,pos,expected,actual),false);
 assert.equal(isSnowCoveredSubstrate(snowBot,pos,{block:'grass_block',properties:{snowy:'false',extra:'x'}},actual),false);
 assert.equal(isSnowCoveredSubstrate(snowBot,pos,expected,block('dirt',{})),false);
});
