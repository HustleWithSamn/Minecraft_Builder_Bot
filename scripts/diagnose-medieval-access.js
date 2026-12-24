'use strict';
const fs=require('fs'),{Vec3}=require('vec3'),mineflayer=require('mineflayer');
const {defaultConfig:config}=require('../src/utils/config');
const {clearBody,flightRoute}=require('../src/bot/creative');
const {placementGoal}=require('../src/builder/autobuild-policy');
const db=new(require('better-sqlite3'))(config.storage.sqliteDbPath,{readonly:true});
const row=db.prepare('SELECT data_json FROM build_projects WHERE id=?').get('045e8a3d-ee8a-45d3-8947-b9240bb26426');db.close();
const components=JSON.parse(row.data_json).components;
const bot=mineflayer.createBot({host:config.minecraft.host,port:config.minecraft.port,username:config.minecraft.username,version:config.minecraft.version||'26.1',auth:'offline',checkTimeoutInterval:90000,hideErrors:true});
let finished=false;
const timer=setTimeout(()=>{if(!finished){console.error('Diagnostic connection timed out.');bot.quit();process.exitCode=1;}},25000);
bot.on('error',err=>{console.error(err.message);process.exitCode=1;});
bot.once('spawn',async()=>{
 try{
  await new Promise(resolve=>setTimeout(resolve,5000));
  const output={at:new Date().toISOString(),position:bot.entity.position,mode:bot.game.gameMode,targets:[]};
  for(const [x,y,z]of [[38,85,7],[39,88,37],[38,90,24],[37,85,41]]){
   const p=new Vec3(x,y,z),source=components.flatMap(c=>(c.data?.blueprint?.blocks||[]).map(cell=>({cell,origin:c.data.origin}))).find(s=>s.origin.x+s.cell.dx===x&&s.origin.y+s.cell.dy===y&&s.origin.z+s.cell.dz===z);
   const step=source?.cell||{block:'dirt',properties:{}},actual=bot.blockAt(p),goal=placementGoal(bot,p,step.properties||{},step.block),nearby=[],stances=[];
   for(let dx=-2;dx<=2;dx++)for(let dy=-2;dy<=3;dy++)for(let dz=-2;dz<=2;dz++){
    const b=bot.blockAt(p.offset(dx,dy,dz));if(b&&b.name!=='air')nearby.push({position:b.position,name:b.name,properties:b.getProperties(),shapes:b.shapes});
   }
   for(let dx=-3;dx<=3;dx++)for(let dy=-2;dy<=3;dy++)for(let dz=-3;dz<=3;dz++){
    const candidate=p.offset(dx+.5,dy,dz+.5);if(!clearBody(bot,candidate))continue;
    const eye=candidate.offset(0,1.62,0),hit=goal?.getFaceAndRef(eye);if(hit&&eye.distanceTo(hit.to)<=3.9)stances.push(candidate);
   }
   stances.sort((a,b)=>a.distanceTo(bot.entity.position)-b.distanceTo(bot.entity.position));
   const routes=[];
   for(const destination of stances.slice(0,2)){
    try{const route=flightRoute(bot,destination,{deadlineAt:Date.now()+400});routes.push({destination,route});}catch(err){routes.push({destination,error:err.message});}
   }
   output.targets.push({position:p,expected:step,actual:actual?{name:actual.name,properties:actual.getProperties()}:null,stanceCount:stances.length,stances:stances.slice(0,5),routes,nearby});
  }
  fs.writeFileSync('logs/medieval-access-snapshot.json',JSON.stringify(output,null,2));
  console.log(JSON.stringify({position:output.position,mode:output.mode,targets:output.targets.map(t=>({position:t.position,expected:t.expected.block,actual:t.actual,stances:t.stanceCount,routes:t.routes.map(r=>({destination:r.destination,error:r.error,route:r.route}))}))}));
 }catch(err){console.error(err.stack);process.exitCode=1;}
 finally{finished=true;clearTimeout(timer);bot.quit('Read-only diagnostic complete');}
});
bot.once('end',()=>{clearTimeout(timer);});
