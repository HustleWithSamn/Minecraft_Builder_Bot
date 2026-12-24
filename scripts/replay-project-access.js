'use strict';
// Offline collision/visibility replay of a benchmark's native world snapshot.
const fs = require('fs');
const { Vec3 } = require('vec3');
const { ReachMap } = require('../src/bot/reach-map');
const { clearBody } = require('../src/bot/creative');
const { interactionGoal } = require('../src/builder/autobuild-policy');
const WorldSync = require('prismarine-world/src/worldsync');

function replayWorld(report) {
  const s=report.worldSnapshot,registry=require('minecraft-data')(s.version),Block=require('prismarine-block')(registry);
  const entries=new Map(s.blocks.map(([x,y,z,id])=>[`${x},${y},${z}`,id]));
  const bot={version:s.version,registry,game:{gameMode:'creative'},entity:{position:new Vec3(s.position.x,s.position.y,s.position.z),eyeHeight:1.62}};
  bot.blockAt=p=>{
    const at=p.floored(),b=s.bounds;
    if(at.x<b.minX||at.x>b.maxX||at.y<b.minY||at.y>b.maxY||at.z<b.minZ||at.z>b.maxZ)return null;
    const id=entries.get(`${at.x},${at.y},${at.z}`);
    if(id===null)return null;
    const block=Block.fromStateId(id??registry.blocksByName.air.minStateId,0);block.position=at;return block;
  };
  bot.world={getBlock:p=>bot.blockAt(p),raycast:WorldSync.prototype.raycast};
  return bot;
}
function survey(report) {
  const bot=replayWorld(report),bounds=report.worldSnapshot.bounds;
  const segment=(view,a,b)=>clearBody(view,a.plus(b).scaled(0.5))&&clearBody(view,b);
  const run=(view,from)=>new ReachMap(view,bounds,{clearBody,clearSegment:segment}).flood(from,{deadlineAt:Date.now()+10000});
  const map=run(bot,bot.entity.position);
  const fixtures=report.fixturesBefore.filter(f=>!f.matches&&(f.expected.name.endsWith('_fence_gate')||f.actual?.name!=='farmland'));
  const result=fixtures.map(f=>{
    const p=new Vec3(f.position.x,f.position.y,f.position.z),goal=interactionGoal(bot,p);
    const accept=stand=>Boolean(goal.getFaceAndRef(stand.offset(0,1.62,0)));
    const stand=map.findStand(p,accept);
    const local=[];
    for(let dx=-3;dx<=3;dx++)for(let dy=-2;dy<=2;dy+=0.5)for(let dz=-3;dz<=3;dz++){
      const at=p.offset(dx+0.5,dy,dz+0.5);
      if(clearBody(bot,at)&&accept(at))local.push(at);
    }
    return {target:p,block:f.expected.name,stand:stand?.position||null,local:local.slice(0,8)};
  });
  return {position:bot.entity.position,clear:clearBody(bot,bot.entity.position),reached:map.reached,escaped:map.escaped,result};
}
if(require.main===module)console.log(JSON.stringify(survey(JSON.parse(fs.readFileSync(process.argv[2],'utf8'))),null,2));
module.exports={replayWorld,survey};
