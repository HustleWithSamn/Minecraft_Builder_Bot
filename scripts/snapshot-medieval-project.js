'use strict';
const fs=require('fs'),{Vec3}=require('vec3'),mineflayer=require('mineflayer');
const {defaultConfig:config}=require('../src/utils/config');
const id=process.argv[2]||'045e8a3d-ee8a-45d3-8947-b9240bb26426';
const db=new(require('better-sqlite3'))(config.storage.sqliteDbPath,{readonly:true});
const row=db.prepare('SELECT scope,data_json FROM build_projects WHERE id=?').get(id);db.close();
if(!row||row.scope!==require('../src/bot/runtime-context').scopeFor(config))throw Error('Project is missing or belongs to a different server/player scope.');
const project=JSON.parse(row.data_json),component=project.components.find(c=>!c.supersededBy&&c.data?.blueprint?.blocks?.length);
const data=component.data,bp=data.blueprint,o=data.origin,d=bp.dimensions;
const bounds={minX:o.x-4,maxX:o.x+d.width+3,minY:o.y-4,maxY:o.y+d.height+3,minZ:o.z-4,maxZ:o.z+d.length+3};
const bot=mineflayer.createBot({host:config.minecraft.host,port:config.minecraft.port,username:config.minecraft.username,version:config.minecraft.version||'26.1',auth:'offline',checkTimeoutInterval:90000,hideErrors:true});
let finished=false;
const timer=setTimeout(()=>{if(!finished){process.exitCode=1;console.error('Snapshot timed out');bot.quit();}},30000);
bot.on('error',err=>{process.exitCode=1;console.error(err.message);});
bot.once('spawn',async()=>{
 try{
  bot.physicsEnabled=false;await new Promise(resolve=>setTimeout(resolve,5000));
  const states=[];let unloaded=0;
  for(let y=bounds.minY;y<=bounds.maxY;y++){
   for(let z=bounds.minZ;z<=bounds.maxZ;z++)for(let x=bounds.minX;x<=bounds.maxX;x++){
    const block=bot.blockAt(new Vec3(x,y,z));states.push(block?.stateId??-1);if(!block)unloaded++;
   }
   await new Promise(resolve=>setImmediate(resolve));
  }
  const output={at:new Date().toISOString(),projectId:id,version:bot.version,position:bot.entity.position,mode:bot.game.gameMode,bounds,states,project};
  fs.writeFileSync('logs/medieval-project-world.json',JSON.stringify(output));
  console.log(JSON.stringify({projectId:id,position:output.position,volume:states.length,unloaded,sourceBlocks:bp.blocks.length,bounds}));
 }catch(err){process.exitCode=1;console.error(err.stack);}
 finally{finished=true;clearTimeout(timer);bot.quit('Read-only world snapshot complete');}
});
bot.once('end',()=>clearTimeout(timer));
