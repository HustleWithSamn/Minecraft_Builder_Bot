'use strict';
const {Vec3}=require('vec3');
const {clearBody,flyNear,prepareCreativeBreak}=require('../bot/creative');
const {matchesBlock}=require('../builder/schematic-library');
const {checkBlockBreakPermission}=require('../utils/safety');

// Only an exact saved, non-data-bearing block may form a temporary exit. The
// original blueprint remains unchanged and will restore it after evacuation.
async function ensureBuildAccess(bot,data,{config,memoryManager,abortSignal,logger,allowedProtectionNames=[],onBeforeBreak=null,forceExit=false}={}){
  const from=bot.entity.position;
  if(abortSignal?.aborted)return{ok:false,errorCode:'CANCELLED'};
  // A small furnished room need not offer a two-metre straight exit in every
  // direction. If a short collision-free step is available, let normal target
  // navigation work instead of treating the room as a sealed farm cage.
  if(!forceExit&&clearBody(bot,from))for(const [dx,dz]of[[0.5,0],[-0.5,0],[0,0.5],[0,-0.5]]){
    if([0.25,0.5,0.75,1].every(t=>clearBody(bot,from.offset(dx*t,0,dz*t))))return{ok:true,changed:0};
  }
  const own=new Map(data.blueprint.blocks.map(c=>[`${data.origin.x+c.dx},${data.origin.y+c.dy},${data.origin.z+c.dz}`,c]));
  const safe=new Set(['stone','smooth_stone','smooth_stone_slab','glass','glass_pane',
    'deepslate','cobbled_deepslate','polished_deepslate','deepslate_bricks','deepslate_tiles',
    'cobbled_deepslate_stairs','cobbled_deepslate_slab','polished_deepslate_stairs','polished_deepslate_slab',
    'deepslate_brick_stairs','deepslate_brick_slab','deepslate_tile_stairs','deepslate_tile_slab']);
  const supportedFixtures=new Set();
  for(const c of data.blueprint.blocks){
    const support=require('../builder/autobuild-policy').getSupportConstraint(c.block,c.properties);
    const offset=support.referenceOffset||(support.bottomOnly?[0,-1,0]:null);
    if(offset)supportedFixtures.add(`${data.origin.x+c.dx+offset[0]},${data.origin.y+c.dy+offset[1]},${data.origin.z+c.dz+offset[2]}`);
  }
  // An already-overlapping body can straddle four roof cells plus their slabs.
  // Limit normal exits to two cells; resolve only that small overlap footprint
  // with up to eight matching, non-data-bearing cells when already embedded.
  const maxOpenings=clearBody(bot,from)?(forceExit?4:2):8;
  const candidates=[];
  for(const [dx,dz]of(forceExit?[[0,0]]:[[2,0],[-2,0],[0,2],[0,-2],[0,0]]))for(const dy of(dx===0&&dz===0?(forceExit?[2,3,4,5]:[2,3]):[0,0.5,1])){
    const to=from.offset(dx,dy,dz),obstacles=new Map();let valid=true,liftY=from.y;
    for(let s=0;s<=12&&valid;s++){
      const p=from.plus(to.minus(from).scaled(s/12));
      for(let x=Math.floor(p.x-0.3);x<=Math.floor(p.x+0.3);x++)for(let y=Math.floor(p.y)-1;y<=Math.floor(p.y+1.8);y++)for(let z=Math.floor(p.z-0.3);z<=Math.floor(p.z+0.3);z++){
        const b=bot.blockAt(new Vec3(x,y,z));if(!b){valid=false;continue;}
        const shapes=b.shapes||(b.boundingBox==='block'?[[0,0,0,1,1,1]]:[]);
        if(!shapes.some(a=>p.x+0.3>x+a[0]&&p.x-0.3<x+a[3]&&p.y+1.8>y+a[1]+0.001&&p.y+0.01<y+a[4]&&p.z+0.3>z+a[2]&&p.z-0.3<z+a[5]))continue;
        const cell=own.get(`${x},${y},${z}`);
        // Reconnect/collision correction can embed the bot in a saved partial
        // bed, slab or campfire surface.
        // Allow only a vertical, <= vanilla step-height escape from that initial
        // overlap; never delete the support or travel sideways through it.
        const top=y+Math.max(...shapes.map(a=>a[4]));
        const stepSurface=b.name.endsWith('_bed')||b.name.endsWith('_slab')||['campfire','soul_campfire'].includes(b.name);
        if(dx===0&&dz===0&&cell&&stepSurface&&matchesBlock(b,cell)&&
          top>from.y&&top-from.y<=0.6&&p.y>=from.y&&from.x+0.3>x&&from.x-0.3<x+1&&from.z+0.3>z&&from.z-0.3<z+1){
          liftY=Math.max(liftY,top);continue;
        }
        const plainBuildingBlock=safe.has(b.name)||/_planks$|_(?:stairs|slab)$/.test(b.name);
        if(!cell||!plainBuildingBlock||supportedFixtures.has(`${x},${y},${z}`)||!matchesBlock(b,cell)||!checkBlockBreakPermission(bot,b,config,memoryManager,{allowedProtectionNames}).allowed){valid=false;continue;}
        obstacles.set(`${x},${y},${z}`,b);if(obstacles.size>maxOpenings)valid=false;
      }
    }
    if(valid)candidates.push({to,liftY,blocks:[...obstacles.values()]});
  }
  candidates.sort((a,b)=>a.blocks.length-b.blocks.length||(forceExit?b.to.y-a.to.y:0));
  if(!forceExit&&candidates[0]?.blocks.length===0&&candidates[0].liftY===from.y)return {ok:true,changed:0};
  const exit=candidates[0];
  if(!exit)return {ok:false,errorCode:'BUILD_ACCESS_BLOCKED',error:`No safe exit within ${maxOpenings} matching project stone/glass cells. Beds, containers, signs and foreign structures were preserved.`,position:{x:from.x,y:from.y,z:from.z}};
  let changed=0;
  for(const block of exit.blocks){
    if(abortSignal?.aborted)return {ok:false,errorCode:'CANCELLED'};
    await onBeforeBreak?.(block,own.get(`${block.position.x},${block.position.y},${block.position.z}`));
    await prepareCreativeBreak(bot);await bot.dig(block);
    if(bot.blockAt(block.position)?.name!=='air')return {ok:false,errorCode:'BUILD_ACCESS_BLOCKED',error:'Server did not confirm opening the temporary project exit.'};
    changed++;
  }
  if(exit.liftY>bot.entity.position.y){
    if(abortSignal?.aborted)return {ok:false,errorCode:'CANCELLED'};
    const lifted=new Vec3(from.x,exit.liftY,from.z);
    if(!clearBody(bot,lifted))return {ok:false,errorCode:'BUILD_ACCESS_BLOCKED',error:'The partial-block step is still obstructed; support preserved.'};
    bot.entity.position=lifted;bot.entity.velocity=new Vec3(0,0,0);
    await new Promise(resolve=>setTimeout(resolve,100));
    if(abortSignal?.aborted)return {ok:false,errorCode:'CANCELLED'};
    if(!clearBody(bot,bot.entity.position))return {ok:false,errorCode:'BUILD_ACCESS_BLOCKED',error:'Server did not accept the small partial-block step; support preserved.'};
  }
  await flyNear(bot,exit.to,{range:0,abortSignal,timeoutMs:5000,maxDistance:8});
  if(!clearBody(bot,bot.entity.position))return {ok:false,errorCode:'BUILD_ACCESS_BLOCKED',error:'Exit movement was not verified; opened project cells remain in the saved repair plan.'};
  logger?.info?.(`Moved outside the build enclosure through ${changed} temporary opening(s); original blueprint will restore them.`);
  return {ok:true,changed};
}
// Access a low fixture without altering terrain or its support. Only matching
// saved building cells may be opened; the source still requires restoration.
async function prepareFixtureAccess(bot,data,target,step,{config,memoryManager,abortSignal,logger,allowedProtectionNames=[],deadlineAt=null}={}){
  if(!['lantern','soul_lantern'].includes(step.block)||!bot.world?.getBlock||config?.safety?.allowBlockBreaking===false)return{ok:false,changed:0};
  const {placementGoal,interactionGoal,getSupportConstraint}=require('../builder/autobuild-policy');
  const {reachBuildTarget}=require('../bot/creative');
  const own=new Map(data.blueprint.blocks.map(cell=>[`${data.origin.x+cell.dx},${data.origin.y+cell.dy},${data.origin.z+cell.dz}`,cell]));
  const supports=new Set();
  for(const cell of data.blueprint.blocks){const rule=getSupportConstraint(cell.block,cell.properties),d=rule.referenceOffset||(rule.bottomOnly?[0,-1,0]:null);
    if(d)supports.add(`${data.origin.x+cell.dx+d[0]},${data.origin.y+cell.dy+d[1]},${data.origin.z+cell.dz+d[2]}`);}
  const props=step.properties||{},proposals=[];
  const actualAt=bot.blockAt.bind(bot);
  for(const dy of [1,0.5,1.5,2,0])for(let dx=-3;dx<=3;dx++)for(let dz=-3;dz<=3;dz++){
    if(abortSignal?.aborted||deadlineAt&&Date.now()>=deadlineAt)return{ok:false,changed:0};
    const pos=target.offset(dx+0.5,dy,dz+0.5),open=new Map();let valid=true;
    for(let x=Math.floor(pos.x-0.3);x<=Math.floor(pos.x+0.3);x++)for(let y=Math.floor(pos.y)-1;y<=Math.floor(pos.y+1.79);y++)for(let z=Math.floor(pos.z-0.3);z<=Math.floor(pos.z+0.3);z++){
      const at=new Vec3(x,y,z),block=actualAt(at);if(!block){valid=false;continue;}
      const shapes=block.shapes||(block.boundingBox==='block'?[[0,0,0,1,1,1]]:[]);
      if(!shapes.some(s=>pos.x+0.3>x+s[0]&&pos.x-0.3<x+s[3]&&pos.y+1.8>y+s[1]&&pos.y+0.01<y+s[4]&&pos.z+0.3>z+s[2]&&pos.z-0.3<z+s[5]))continue;
      const key=`${x},${y},${z}`,cell=own.get(key);
      if(!cell||!/_slab$|_stairs$|_planks$/.test(block.name)||supports.has(key)||!matchesBlock(block,cell)||
        !checkBlockBreakPermission(bot,block,config,memoryManager,{allowedProtectionNames}).allowed){valid=false;continue;}
      open.set(key,block);
    }
    if(!valid||!open.size||open.size>2)continue;
    const virtualWorld=Object.create(bot.world);
    virtualWorld.getBlock=at=>open.has(`${Math.floor(at.x)},${Math.floor(at.y)},${Math.floor(at.z)}`)?
      {name:'air',position:at.floored(),shapes:[],boundingBox:'empty',getProperties:()=>({})}:actualAt(at);
    const preview=Object.create(bot);preview.world=virtualWorld;preview.blockAt=at=>virtualWorld.getBlock(at);
    const goal=placementGoal(preview,target,props,step.block);
    const face=goal?.getFaceAndRef(pos.offset(0,bot.entity.eyeHeight??1.62,0));
    if(!face||pos.offset(0,bot.entity.eyeHeight??1.62,0).distanceTo(face.to)>3.9||!clearBody(preview,pos))continue;
    proposals.push({pos,blocks:[...open.values()]});
  }
  proposals.sort((a,b)=>a.blocks.length-b.blocks.length||a.pos.distanceTo(bot.entity.position)-b.pos.distanceTo(bot.entity.position));
  const plan=proposals[0];if(!plan)return{ok:false,changed:0};
  let changed=0;
  for(const original of plan.blocks){
    if(abortSignal?.aborted)return{ok:false,changed,errorCode:'CANCELLED'};
    const block=actualAt(original.position),cell=own.get(`${block.position.x},${block.position.y},${block.position.z}`);
    if(!matchesBlock(block,cell)||!checkBlockBreakPermission(bot,block,config,memoryManager,{allowedProtectionNames}).allowed)return{ok:false,changed};
    await reachBuildTarget(bot,block.position,{config,abortSignal,deadlineAt,timeoutMs:4000,walkingTimeoutMs:12000,placementGoal:interactionGoal(bot,block.position),logger});
    if(abortSignal?.aborted)return{ok:false,changed,errorCode:'CANCELLED'};
    await prepareCreativeBreak(bot);await bot.dig(block);
    if(!['air','cave_air','void_air'].includes(actualAt(block.position)?.name))return{ok:false,changed};
    changed++;
  }
  logger?.info?.(`Opened ${changed} matching saved floor panel(s) for ${step.block} access; the original blueprint still requires restoration.`);
  return{ok:true,changed,restore:plan.blocks.map(block=>own.get(`${block.position.x},${block.position.y},${block.position.z}`))};
}
module.exports={ensureBuildAccess,prepareFixtureAccess};
