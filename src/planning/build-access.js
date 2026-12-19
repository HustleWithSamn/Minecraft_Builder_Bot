'use strict';
const {Vec3}=require('vec3');
const {clearBody,flyNear,prepareCreativeBreak}=require('../bot/creative');
const {matchesBlock}=require('../builder/schematic-library');
const {checkBlockBreakPermission}=require('../utils/safety');

// Only an exact saved, non-data-bearing block may form a temporary exit. The
// original blueprint remains unchanged and will restore it after evacuation.
async function ensureBuildAccess(bot,data,{config,memoryManager,abortSignal,logger,allowedProtectionNames=[],onBeforeBreak=null}={}){
  const from=bot.entity.position;
  const own=new Map(data.blueprint.blocks.map(c=>[`${data.origin.x+c.dx},${data.origin.y+c.dy},${data.origin.z+c.dz}`,c]));
  const safe=new Set(['stone','smooth_stone','smooth_stone_slab','glass','glass_pane']);
  // An already-overlapping body can straddle four roof cells plus their slabs.
  // Limit normal exits to two cells; resolve only that small overlap footprint
  // with up to eight matching, non-data-bearing cells when already embedded.
  const maxOpenings=clearBody(bot,from)?2:8;
  const candidates=[];
  for(const [dx,dz]of[[2,0],[-2,0],[0,2],[0,-2],[0,0]])for(const dy of(dx===0&&dz===0?[2,3]:[0,0.5,1])){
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
        if(!cell||!safe.has(b.name)||!matchesBlock(b,cell)||!checkBlockBreakPermission(bot,b,config,memoryManager,{allowedProtectionNames}).allowed){valid=false;continue;}
        obstacles.set(`${x},${y},${z}`,b);if(obstacles.size>maxOpenings)valid=false;
      }
    }
    if(valid)candidates.push({to,liftY,blocks:[...obstacles.values()]});
  }
  candidates.sort((a,b)=>a.blocks.length-b.blocks.length);
  if(candidates[0]?.blocks.length===0&&candidates[0].liftY===from.y)return {ok:true,changed:0};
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
module.exports={ensureBuildAccess};
