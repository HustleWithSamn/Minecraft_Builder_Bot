'use strict';
// Explicit live construction test: same protected tools and original memory,
// bounded batches, no AI requests, no clearing, no replay of old objectives.
const fs=require('fs/promises'),path=require('path'),crypto=require('crypto');
const filename='JP-House1-from-abfielder.litematic';
async function main(){
  const verifyOnly=process.argv.includes('--verify-only');
  if(!process.argv.includes('--build')&&!verifyOnly)throw Error('This places world blocks. Use --build to run; use audit-jp-house.js --live for a read-only survey.');
  const batchArg=process.argv.find(a=>a.startsWith('--batches='));
  const batches=batchArg?Number(batchArg.split('=')[1]):4;
  const resumeArg=process.argv.find(a=>a.startsWith('--resume=')),resumeId=resumeArg?.slice('--resume='.length);
  if(verifyOnly&&!resumeId)throw Error('Verification requires --resume=<projectId>; no new site or project will be created.');
  if(resumeId&&!/^[a-f0-9-]{36}$/i.test(resumeId))throw Error('Supply the saved JP house project UUID with --resume=<projectId>.');
  if(!Number.isInteger(batches)||batches<1||batches>100)throw Error('Choose --batches=1 through 100.');
  const base=require('../src/utils/config').defaultConfig;
  const config={...base,minecraft:{...base.minecraft,reconnectMaxAttempts:0,resumeTasksOnReconnect:false},safety:{...base.safety,projectBatchPlacements:64,buildBatchDurationMs:30000}};
  const {MemoryManager}=require('../src/memory/memory-manager'),{createLogger}=require('../src/utils/logger'),{BotConnectionManager}=require('../src/bot/connection');
  const {scopeFor,liveContext,assertTaskContext}=require('../src/bot/runtime-context');
  const memory=new MemoryManager(config.storage.sqliteDbPath),logger=createLogger({logDir:config.logging.dir,level:'info'}),abort=new AbortController();
  let manager,task,watch;const report={filename,username:config.minecraft.username,projectId:resumeId||null,startedAt:new Date().toISOString(),aiRequests:0,results:[]};
  const stopped=()=>memory.getRuntimeControl('emergency_stop')==='1'||memory.getRuntimeControl('builds_terminated')==='1';
  const interrupt=()=>abort.abort();process.on('SIGINT',interrupt);process.on('SIGTERM',interrupt);
  try{
    if(stopped())throw Error('Emergency stop or construction termination is active. Enable the new build explicitly in the original CLI first.');
    manager=new BotConnectionManager({config,logger,memoryManager:memory});
    manager.on('disconnected',()=>abort.abort());
    const bot=await manager.connect();
    if(bot.game?.gameMode!=='creative')throw Error('This live placement test requires Xyaa to already be in creative mode.');
    if(bot.waitForChunksToLoad)await Promise.race([bot.waitForChunksToLoad(),new Promise(resolve=>setTimeout(resolve,6000).unref())]);
    memory.setWorldScope(scopeFor(config));memory.isolateActiveBuildSite=true;
    const store=require('../src/memory/build-projects').projectsFor(memory,config),saved=resumeId?store.get(resumeId):null;
    if(resumeId&&(!saved||!saved.components.some(c=>c.data.filename===filename)||saved.components.some(c=>c.data.operatorTerminated)))throw Error('The selected saved JP house project is missing, mismatched or operator-terminated.');
    task=saved?memory.getTask(saved.taskId):null;
    if(resumeId&&!task)throw Error('The saved test task could not be loaded; use the original CLI to resume the named project.');
    task||={id:'jp_native_test_'+crypto.randomUUID(),instruction:`Build a new ${filename} in staged creative mode. Preserve existing builds. Do not clear or terraform. Save all unfinished progress at this site.`,requestedBy:'native_placement_test',status:'running',priority:5,currentStep:0,
      plan:[{id:'jp_structure',title:'Construct the exact JP house schematic',status:'in_progress'}],progress:{scope:scopeFor(config),executionContext:liveContext(bot,config)}};
    task.status='running';task.errorMessage=null;task.errorCode=null;
    if(resumeId){task.progress.projectId=resumeId;task.progress.resumeExistingProject=true;report.projectId=resumeId;report.origin=saved.components.find(c=>c.data.filename===filename).data.origin;}
    memory.activeSessionTaskIds=new Set([task.id]);memory.saveTask(task);
    watch=setInterval(()=>{if(stopped())abort.abort();},200);watch.unref();
    const registry=require('../src/tools').createDefaultToolRegistry({config,memoryManager:memory,logger});
    const context={bot,task,abortSignal:abort.signal};
    const invoke=async(name,args)=>{
      assertTaskContext(task,bot,config);
      if(abort.signal.aborted)throw Object.assign(new Error('Live test stopped.'),{code:'CANCELLED'});
      const result=await registry.executeTool(name,args,context);
      const summary={tool:name,ok:result.ok,errorCode:result.errorCode||null,complete:result.complete||false,status:result.status,placed:result.placed??result.placedCount??0,remainingBlocks:result.remainingBlocks,
        verifiedCount:result.verifiedCount,correctedStates:result.correctedStates,position:bot.entity.position.clone(),failedSample:result.failedSample?.slice(0,3),error:result.error};
      report.results.push(summary);console.log(JSON.stringify(summary));memory.saveTask(task);
      await fs.writeFile(path.resolve(__dirname,'../docs/jp-house-live-build.json'),JSON.stringify({...report,projectId:task.progress.projectId,taskId:task.id},null,2));
      return result;
    };
    let plan=resumeId?{projectId:resumeId}:null;
    if(verifyOnly){
      const result=await invoke('setup_schematic',{projectId:resumeId,phase:'verify',maxActions:1});
      report.structureComplete=Boolean(result.structureComplete)||saved.components.filter(c=>!c.supersededBy&&c.data.blueprint).every(c=>require('../src/builder/staged-schematic').stagedStructureMatches(bot,c.data));report.setupComplete=Boolean(result.setupComplete);
      task.status=result.ok&&result.complete?'completed':'paused';task.errorMessage=result.error||null;task.errorCode=result.complete?null:result.errorCode||null;
      return;
    }
    if(!resumeId){
    const source=await require('../src/builder/schematic-library').loadSchematic(filename,bot.version);
    const {findBuildSites}=require('../src/planning/build-site-planner'),p=bot.entity.position.floored();
    const survey=await findBuildSites(bot,{...source.dimensions,centerX:p.x,centerY:p.y,centerZ:p.z,radius:48,memoryManager:memory,abortSignal:abort.signal});
    const site=survey.sites?.filter(s=>s.flatEnoughDirect&&!s.requiresTerraforming).sort((a,b)=>b.originX-a.originX||a.score-b.score)[0];
    if(!site)throw Error('No clear, level, loaded site for the whole JP house. No blocks changed.');
    report.origin={x:site.originX,y:site.originY,z:site.originZ};
    task.progress.selectedBuildSite={...site,...source.dimensions,dimension:bot.game.dimension};
    plan=await invoke('inspect_schematic',{filename,staged:true,mode:'creative',originX:site.originX,originY:site.originY,originZ:site.originZ});
    if(!plan.ok||!plan.buildable)throw Error(plan.error||'JP house preflight did not pass; no world edits made.');
    report.projectId=plan.projectId;
    }
    let noProgress=0;
    for(let batch=0;batch<batches;batch++){
      const continuing=resumeId||batch;
      const result=await invoke(continuing?'continue_project':'build_schematic',continuing?{projectId:plan.projectId}:{planId:plan.planId,clearArea:false,allowPartial:false});
      if(result.complete||result.structureComplete){report.structureComplete=true;break;}
      if(result.errorCode&&result.errorCode!=='BUILD_INCOMPLETE')break;
      const progress=result.placed||result.placedCount||result.correctedStates;
      noProgress=progress?0:noProgress+1;
      if(noProgress>=2)break;
    }
    task.status='paused';task.errorMessage=report.structureComplete?'Structure built; setup verification is separate.':'Bounded live placement test finished. Resume this saved JP house project; do not choose a new site.';
  }catch(error){report.error=error.message;report.errorCode=error.code||'LIVE_TEST_BLOCKED';if(task){task.status='paused';task.errorMessage=error.message;}process.exitCode=1;}
  finally{
    clearInterval(watch);if(task){if(stopped()){task.status='cancelled';task.progress.operatorTerminated={at:new Date().toISOString(),reason:'Operator control stopped live test'};}memory.saveTask(task);}manager?.disconnect();memory.close();process.removeListener('SIGINT',interrupt);process.removeListener('SIGTERM',interrupt);
    report.finishedAt=new Date().toISOString();if(task){report.taskId=task.id;report.projectId=task.progress.projectId;}
    await fs.writeFile(path.resolve(__dirname,'../docs/jp-house-live-build.json'),JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify(report,null,2));
    const archive=path.resolve(__dirname,'../logs/jp-house-runs');await fs.mkdir(archive,{recursive:true});await fs.writeFile(path.join(archive,report.startedAt.replace(/[:.]/g,'-')+'.json'),JSON.stringify(report,null,2)+'\n');
  }
}
if(require.main===module)main().then(()=>process.exit(process.exitCode||0)).catch(error=>{console.error(error.message);process.exit(1);});
