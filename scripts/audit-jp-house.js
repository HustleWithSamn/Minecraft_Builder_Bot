'use strict';
const fs=require('fs/promises'),path=require('path');
const {loadSchematic}=require('../src/builder/schematic-library');
const {auditBlueprint}=require('../src/builder/schematic-audit');
const {stageBlueprint}=require('../src/builder/staged-schematic');
const {getSupportConstraint}=require('../src/builder/autobuild-policy');
const filename='JP-House1-from-abfielder.litematic';

async function main(){
  const {defaultConfig}=require('../src/utils/config');
  let config=defaultConfig,manager,memory,source,report;
  try{
    let version=config.minecraft.version||'26.1';
    if(process.argv.includes('--live')){
      const {MemoryManager}=require('../src/memory/memory-manager');
      const {createLogger}=require('../src/utils/logger');
      const {BotConnectionManager}=require('../src/bot/connection');
      memory=new MemoryManager(config.storage.sqliteDbPath);
      if(memory.getRuntimeControl('emergency_stop')==='1')throw Error('Emergency stop is active. Clear it explicitly before connecting for a live audit.');
      config={...config,minecraft:{...config.minecraft,reconnectMaxAttempts:0,resumeTasksOnReconnect:false}};
      const logger=createLogger({logDir:config.logging.dir,level:'warn'});
      manager=new BotConnectionManager({config,logger,memoryManager:memory});
      const bot=await manager.connect();version=bot.version;
      if(bot.waitForChunksToLoad)await Promise.race([bot.waitForChunksToLoad(),new Promise(resolve=>setTimeout(resolve,6000).unref())]);
    }
    source=await loadSchematic(filename,version);
    const staged=stageBlueprint(source),cells=new Map(source.blocks.map(c=>[[c.dx,c.dy,c.dz].join(','),c]));
    const audit=auditBlueprint(source,version),dependencies=[];
    for(const cell of source.blocks){
      if(cell.skipPlacement)continue;
      const support=getSupportConstraint(cell.block,cell.properties);
      if(!support.referenceOffset&&!support.bottomOnly)continue;
      const d=support.referenceOffset||[0,-1,0],at=[cell.dx+d[0],cell.dy+d[1],cell.dz+d[2]],parent=cells.get(at.join(','));
      if(!parent)dependencies.push({block:cell.block,offset:[cell.dx,cell.dy,cell.dz],supportOffset:at,status:at[1]<0?'requires_verified_foundation':'missing_source_support'});
      else if(support.validBaseBlocks&&!support.validBaseBlocks.has(parent.block))dependencies.push({block:cell.block,offset:[cell.dx,cell.dy,cell.dz],supportOffset:at,status:'invalid_source_substrate',actual:parent.block});
    }
    report={filename,version,scope:'Local source/catalog/dependency audit plus optional read-only live site survey. Packet contract tests are separate. A report is not proof of a completed live build.',audit,dependencies,
      staged:{structuralCells:staged.blocks.length,configurationRecords:staged.setupManifest.length,naturalGrowthRequirements:staged.setupManifest.filter(e=>e.kind==='growth_state').length},liveVerified:false};
    if(manager){
      const bot=manager.getBot(),{scopeFor}=require('../src/bot/runtime-context');memory.setWorldScope(scopeFor(config));
      const {findBuildSites}=require('../src/planning/build-site-planner');
      const center=bot.entity.position.floored();
      const sites=await findBuildSites(bot,{...source.dimensions,centerX:center.x,centerY:center.y,centerZ:center.z,radius:48,memoryManager:memory,abortSignal:new AbortController().signal});
      report.live={username:config.minecraft.username,serverVersion:bot.version,gameMode:bot.game?.gameMode,position:bot.entity.position,readOnly:true,siteSurvey:sites};
    }
    const out=path.resolve(__dirname,'../docs/jp-house-audit.json');
    await fs.writeFile(out,JSON.stringify(report,null,2)+'\n');
    console.log(JSON.stringify({file:filename,version,username:config.minecraft.username,blockCount:audit.blockCount,blockTypes:audit.blockTypes,stateVariants:audit.stateVariants,catalogErrors:audit.catalogErrors,dependencies,live:report.live?{username:report.live.username,gameMode:report.live.gameMode,surveyOk:report.live.siteSurvey.ok,siteCount:report.live.siteSurvey.sites?.length||0}:null,report:out},null,2));
    if(audit.catalogErrors.length||dependencies.some(d=>d.status!=='requires_verified_foundation'))process.exitCode=1;
  }finally{manager?.disconnect();memory?.close();}
}
if(require.main===module)main().then(()=>process.exit(process.exitCode||0)).catch(error=>{console.error(error.message);process.exit(1);});
