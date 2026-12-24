'use strict';

const fs = require('fs');
const path = require('path');
const { signature } = require('../src/planning/recovery-diagnostic');
function geometrySignature(project) {
  return signature(project.components.map(c => ({ kind: c.kind, origin: c.data.origin,
    blocks: c.data.blueprint?.blocks.map(b => ({ dx: b.dx, dy: b.dy, dz: b.dz, block: b.block,
      properties: b.properties, rawBlockState: b.rawBlockState })),
    placeTargets: c.data.placeTargets, clearTargets: c.data.clearTargets })));
}
function reviewFixtures(project,bot){
  const {Vec3}=require('vec3'),{matchesBlock,matchesConstructionBlock}=require('../src/builder/schematic-library');
  return project.components.flatMap(c=>(c.data.blueprint?.blocks||[]).filter(b=>b.block.startsWith('potted_')||b.block==='farmland'||b.block.endsWith('_fence_gate')||['lectern','brewing_stand','wheat','carrots','potatoes','beetroots','sweet_berry_bush','nether_wart'].includes(b.block)).map(b=>{
    const p=new Vec3(c.data.origin.x+b.dx,c.data.origin.y+b.dy,c.data.origin.z+b.dz),actual=bot.blockAt(p);
    return{position:p,expected:{name:b.block,properties:b.properties},actual:actual?{name:actual.name,properties:actual.getProperties?.()||{}}:null,
      matches:matchesBlock(actual,b),constructionMatches:matchesConstructionBlock(actual,b),below:bot.blockAt(p.offset(0,-1,0))?.name};
  }));
}
function captureBlocker(project,bot,result){
  const f=result.failedSample?.[0]||result.issues?.find(issue=>issue.position),target=f?.pos||f?.position||f;
  if(!target||!Number.isFinite(target.x))return null;
  const {Vec3}=require('vec3'),blocks=[];
  for(let x=target.x-4;x<=target.x+4;x++)for(let y=target.y-3;y<=target.y+4;y++)for(let z=target.z-4;z<=target.z+4;z++){
    const p=new Vec3(x,y,z),b=bot.blockAt(p);
    if(!b||!['air','cave_air','void_air'].includes(b.name))blocks.push({position:p,name:b?.name||null,properties:b?.getProperties?.()||{},shapes:b?.shapes,boundingBox:b?.boundingBox});
  }
  return{target,position:bot.entity.position.clone(),bounds:{minX:target.x-4,maxX:target.x+4,minY:target.y-3,maxY:target.y+4,minZ:target.z-4,maxZ:target.z+4},blocks};
}
function captureWorld(project, bot) {
  const { Vec3 } = require('vec3');
  const cells = project.components.flatMap(c => (c.data.blueprint?.blocks || []).map(b =>
    ({ x:c.data.origin.x+b.dx, y:c.data.origin.y+b.dy, z:c.data.origin.z+b.dz })));
  const bounds = Object.fromEntries(['x','y','z'].flatMap(axis => [
    [`min${axis.toUpperCase()}`, Math.min(...cells.map(p=>p[axis]))-6],
    [`max${axis.toUpperCase()}`, Math.max(...cells.map(p=>p[axis]))+7]]));
  const blocks=[];
  for(let x=bounds.minX;x<=bounds.maxX;x++)for(let y=bounds.minY;y<=bounds.maxY;y++)for(let z=bounds.minZ;z<=bounds.maxZ;z++){
    const b=bot.blockAt(new Vec3(x,y,z));
    if(!b||!['air','cave_air','void_air'].includes(b.name))blocks.push([x,y,z,b?.stateId??null]);
  }
  return {version:bot.version,bounds,position:bot.entity.position.clone(),blocks};
}
function summarize(report) {
  const seconds = Math.max(0, (Date.parse(report.finishedAt) - Date.parse(report.startedAt)) / 1000);
  const before = report.before?.verifiedCount, after = report.after?.verifiedCount;
  const gain = Number.isFinite(before) && Number.isFinite(after) && !(report.before?.unloadedCount>0) && !(report.after?.unloadedCount>0) ? after - before : null;
  const supportBatches = (report.batches || []).filter(b => b.temporarySupports || b.team?.temporarySupports);
  const temporarySupports = supportBatches.length ? supportBatches.reduce((acc, b) => {
    const s = b.temporarySupports || b.team?.temporarySupports;
    acc.attempts += Number(s.attempts) || 0;
    acc.leftover += Number(s.leftover) || 0;
    acc.hatchesOpened += Number(s.hatchesOpened) || 0;
    return acc;
  }, { attempts: 0, leftover: 0, hatchesOpened: 0, measuredBatches: supportBatches.length }) : null;
  const utilReceipts = (report.team || []).filter(r => r && r.workerUtilization && Number.isFinite(r.elapsedMs));
  let workerUtilization = null;
  if (utilReceipts.length) {
    const totalBatchElapsedMs = utilReceipts.reduce((sum, r) => sum + r.elapsedMs, 0);
    const byWorker = {};
    for (const r of utilReceipts) {
      for (const [name, stats] of Object.entries(r.workerUtilization)) {
        const acc = (byWorker[name] ||= { busyMs: 0, jobs: 0, placed: 0, navigationMs: null, placementMs: null, navigationFailures: null });
        acc.busyMs += Number(stats.busyMs) || 0;
        acc.jobs += Number(stats.jobs) || 0;
        acc.placed += Number(stats.placed) || 0;
        if (Number.isFinite(stats.navigationMs)) acc.navigationMs = (acc.navigationMs || 0) + stats.navigationMs;
        if (Number.isFinite(stats.placementMs)) acc.placementMs = (acc.placementMs || 0) + stats.placementMs;
        if (Number.isFinite(stats.navigationFailures)) acc.navigationFailures = (acc.navigationFailures || 0) + stats.navigationFailures;
      }
    }
    workerUtilization = {};
    for (const [name, acc] of Object.entries(byWorker)) {
      workerUtilization[name] = {
        ...acc,
        totalBatchElapsedMs,
        utilization: totalBatchElapsedMs > 0 ? Math.min(1, Number((acc.busyMs / totalBatchElapsedMs).toFixed(4))) : null,
      };
    }
  }
  return { elapsedSeconds: seconds, verifiedGain: gain,
    verifiedBlocksPerMinute: gain !== null && seconds > 0 ? gain * 60 / seconds : null,
    apiRequests: 0, navigationMs: report.batches.reduce((n,b) => n + (b.timings?.navigationMs || 0), 0),
    navigationMeasuredBatches: report.batches.filter(b => Number.isFinite(b.timings?.navigationMs)).length,
    temporarySupports,
    workerUtilization,
    teamParticipants: [...new Set(report.team.flatMap(b => b.participants || []))],
    blockers: report.batches.filter(b => b.errorCode).map(b => ({ code: b.errorCode, sample: b.failedSample || [], error: b.error })) };
}

async function main(args = process.argv.slice(2)) {
  const value = flag => args[args.indexOf(flag) + 1];
  const projectId = args.includes('--project') ? value('--project') : null;
  const solo = args.includes('--solo');
  const inspectOnly = args.includes('--inspect-only');
  const auditOnly=args.includes('--audit-only');
  if(auditOnly&&!solo)throw new Error('--audit-only requires --solo.');
  const configuration = args.includes('--configuration');
  const decorations=args.includes('--decorations'),removeAnvil=args.includes('--remove-extra-anvil');
  if((decorations||removeAnvil)&&!solo)throw new Error('Decoration reconciliation requires --solo.');
  if(configuration&&!solo)throw new Error('--configuration requires --solo.');
  if (inspectOnly && !solo) throw new Error('--inspect-only requires --solo.');
  if (!projectId) throw new Error('Specify --project <saved-project-id>. This runner never selects a new site.');
  const seconds = args.includes('--seconds') ? Number(value('--seconds')) : 300;
  if (!Number.isFinite(seconds) || seconds < 10 || seconds > 3600) throw new Error('--seconds must be 10..3600.');
  const interruptBatch = args.includes('--interrupt-after-batch') ? Number(value('--interrupt-after-batch')) : 0;
  if (!Number.isInteger(interruptBatch) || interruptBatch < 0) throw new Error('Invalid interruption batch.');
  const { defaultConfig } = require('../src/utils/config');
  const { createLogger } = require('../src/utils/logger');
  const { MemoryManager } = require('../src/memory/memory-manager');
  const { BotConnectionManager } = require('../src/bot/connection');
  const { TaskManager } = require('../src/planning/task-manager');
  const { TeamCoordinator } = require('../src/team/coordinator');
  const { createDefaultToolRegistry } = require('../src/tools');
  const { verifyProject } = require('../src/planning/construction-verifier');
  const { isCreative } = require('../src/bot/creative');
  const config = { ...defaultConfig, minecraft: { ...defaultConfig.minecraft, reconnectMaxAttempts: 0 } };
  if (!solo && (config.team.builders.length !== 3 || config.team.checker)) throw new Error('Benchmark requires three builders and TEAM_CHECKER empty.');
  const logger = createLogger({ logDir: config.logging.dir, level: 'info', apiKeyHints: [config.openrouter.apiKey, config.nous?.apiKey].filter(Boolean) });
  const memory = new MemoryManager(config.storage.sqliteDbPath, logger);
  const connection = new BotConnectionManager({ config, logger, memoryManager: memory });
  const tasks = new TaskManager({ config, logger, memoryManager: memory, connectionManager: connection });
  const project = tasks.projects.get(projectId);
  if (!project) { memory.close(); throw new Error('Project not found in the configured owner/server scope.'); }
  const team = new TeamCoordinator({ config, logger, memoryManager: memory, taskManager: tasks, connectionManager: connection });
  if (!solo) { memory.teamCoordinator = team; tasks.teamCoordinator = team; }
  const registry = createDefaultToolRegistry({ config, logger, memoryManager: memory, getTaskManager: () => tasks });
  registry.isEmergencyStopped = () => tasks.emergencyStopped || memory.getRuntimeControl('emergency_stop') === '1';
  const abort = new AbortController();
  const report = { schemaVersion: 1, projectId, mode: solo ? 'solo' : 'team', sourceBefore: geometrySignature(project),
    startedAt: new Date().toISOString(), status: 'preflight', batches: [], team: [], connections: [],
    interruption: { requestedAfterBatch: interruptBatch, exercised: false },
    metricLimits: [
      'Resumed build, not a fresh-build throughput comparison.',
      'Worker utilization measures busy time inside team placement waves only (excludes login, staging clearance, and end-of-batch verification).',
    ] };
  const dir = path.resolve('data/benchmarks'); fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `project-${Date.now()}.json`);
  const save = () => fs.writeFileSync(file, JSON.stringify(report, null, 2));
  const stop = () => abort.abort();
  process.once('SIGINT', stop); process.once('SIGTERM', stop);
  let expectedDisconnect = false;
  connection.on('disconnected', event => { report.connections.push({ at: new Date().toISOString(), ...event }); if (!expectedDisconnect) abort.abort(); });
  const timer = setTimeout(() => { report.status = 'time_limit'; abort.abort(); }, seconds * 1000);
  const controls = setInterval(() => {
    if (memory.getRuntimeControl('emergency_stop') === '1' || memory.getRuntimeControl('builds_terminated') === '1') abort.abort();
  }, 1000);
  try {
    if (tasks.emergencyStopped || tasks.buildsTerminated) throw new Error('Operator stop control is active; benchmark will not clear it.');
    await memory.db.backup(path.join(dir, `memory-before-${Date.now()}.db`));
    let bot = await connection.connect();
    // A solo login has no worker-startup delay to receive the initial chunks.
    // Never interpret that temporary empty cache as a missing project/blocked exit.
    if (typeof bot.waitForChunksToLoad === 'function') {
      let chunkTimer;
      try { await Promise.race([bot.waitForChunksToLoad(), new Promise((_, reject) => {
        chunkTimer = setTimeout(() => reject(new Error('Initial chunks did not load within 15 seconds.')), 15000);
      })]); } finally { clearTimeout(chunkTimer); }
    }
    if (abort.signal.aborted) throw new Error('Connection interrupted or benchmark cancelled.');
    if (!isCreative(bot) || bot.version !== project.version || bot.game.dimension !== project.dimension) throw new Error('Manager mode/version/dimension does not match saved creative project.');
    const status = solo ? { mode: 'running', solo: true, workers: [] } : await team.start();
    report.startup = status;
    if (status.mode !== 'running') throw new Error(status.reason);
    report.before = verifyProject(project, bot, { instruction: project.instruction }); report.fixturesBefore=reviewFixtures(project,bot);save();
    if(auditOnly){
      const {Vec3}=require('vec3'),origin=project.components.find(c=>c.data.origin&&c.data.blueprint)?.data.origin;
      if(origin){
        try{await require('../src/bot/creative').flyNear(bot,new Vec3(origin.x-3,origin.y+15,origin.z+24),{range:2,abortSignal:abort.signal,timeoutMs:15000,maxDistance:100});
          await bot.waitForChunksToLoad();await new Promise(resolve=>setTimeout(resolve,1000));}
        catch(error){report.auditVisitWarning=error.message;}
      }
      report.houseReview=require('../src/builder/saved-house-review').reviewSavedHouse(project,bot);report.status='audited';return report;
    }
    if (inspectOnly) { report.worldSnapshot=captureWorld(project,bot);report.status='inspected';return report; }
    if(removeAnvil){
      const {Vec3}=require('vec3'),pos=new Vec3(49,86,41),target=require('../src/planning/construction-verifier').projectTargets(project).get('49,86,41');
      if(!target?.clear)throw new Error('Explicit anvil removal does not match a saved clearing target.');
      let block=bot.blockAt(pos);
      if(block?.name==='anvil'){
        await require('../src/bot/creative').reachBuildTarget(bot,pos,{config,abortSignal:abort.signal,timeoutMs:15000});
        block=bot.blockAt(pos);if(block?.name!=='anvil')throw new Error('Anvil target changed; no removal performed.');
        report.anvilRemoval={position:pos,before:'anvil',authorized:true,state:'planned'};save();
        await require('../src/bot/creative').prepareCreativeBreak(bot);if(abort.signal.aborted)throw new Error('Removal cancelled.');await bot.dig(block);
        report.anvilRemoval.after=bot.blockAt(pos)?.name;report.anvilRemoval.state=report.anvilRemoval.after==='air'?'verified':'unverified';save();
        if(report.anvilRemoval.state!=='verified')throw new Error('Anvil removal was not verified.');
      }else if(!block||!['air','cave_air','void_air','snow'].includes(block.name))throw new Error('Removal target is not the authorized extra anvil.');
      else report.anvilRemoval={position:pos,state:'already_clear',observed:block.name};
    }
    const task = { instruction: project.instruction, status: 'running', progress: { projectId, resumeExistingProject: true } };
    report.status = 'running';
    let lastVerified = report.before.verifiedCount, unchangedBatches = 0;
    while (!abort.signal.aborted) {
      const currentProject=tasks.projects.get(projectId);
      const result = decorations?await require('../src/builder/schematic-decorations').setupDecorations({bot,project:currentProject,components:currentProject.components.filter(c=>!c.supersededBy&&c.data.blueprint),config,memoryManager:memory,abortSignal:abort.signal,save:()=>tasks.projects.save(currentProject),maxActions:4,logger}):
        await registry.executeTool(configuration?'setup_schematic':'continue_project', configuration?{projectId,phase:'configuration',maxActions:8}:{projectId}, { bot, task, abortSignal: abort.signal });
      report.batches.push({ at: new Date().toISOString(), ...result });
      report.team = team.history.filter(h => h.at >= report.startedAt);
      const live=connection.isConnected()&&!abort.signal.aborted;
      report.after = live?verifyProject(tasks.projects.get(projectId), bot, { instruction: project.instruction }):null;
      report.fixturesAfter=live?reviewFixtures(tasks.projects.get(projectId),bot):[];save();
      if(decorations){report.decorations=result;report.houseReview=live?require('../src/builder/saved-house-review').reviewSavedHouse(tasks.projects.get(projectId),bot):null;save();
        if(result.complete){report.status='decorations_verified';break;}
        if(result.results.some(r=>r.error)){report.status='decoration_blocked';break;}
        if(!result.actions){report.status='stalled';break;}continue;
      }
      if(result.ok===false&&live)report.blockerSnapshot=captureBlocker(tasks.projects.get(projectId),bot,result);
      if(configuration)report.configuration=tasks.projects.get(projectId).components.flatMap(c=>(c.data.blueprint?.setupManifest||[]).filter(e=>['growth_state','block_configuration'].includes(e.kind)));
      logger.info(`BENCHMARK batch ${report.batches.length}: ${result.errorCode || result.status}; live ${report.after?.verifiedCount ?? 'unavailable'} verified.`);
      if(configuration&&result.configurationComplete&&live){report.status='configuration_verified';break;}
      if (result.complete && report.after?.complete) { report.status = 'verified_complete'; break; }
      if (!result.ok) { report.status = abort.signal.aborted ? 'interrupted' : 'blocked'; break; }
      unchangedBatches = report.after?.verifiedCount > lastVerified || result.clearedCount > 0 ? 0 : unchangedBatches + 1;
      lastVerified = report.after?.verifiedCount ?? lastVerified;
      if (unchangedBatches >= 3) { report.status = 'stalled'; break; }
      if (interruptBatch && report.batches.length === interruptBatch) {
        const original = geometrySignature(tasks.projects.get(projectId));
        expectedDisconnect = true; await team.close(); connection.disconnect();
        // Recreate coordinator: old leases must never survive the restart boundary.
        memory.teamCoordinator = null;
        throw Object.assign(new Error('Controlled interruption saved. Start a new benchmark process on this same project to measure restart reconciliation.'), { code: 'BENCHMARK_CHECKPOINT', source: original });
      }
    }
    if (abort.signal.aborted && report.status === 'running') report.status = 'interrupted';
  } catch (err) {
    report.status = err.code === 'BENCHMARK_CHECKPOINT' ? 'checkpoint_saved' : 'stopped';
    report.error = err.message;
    if (err.code === 'BENCHMARK_CHECKPOINT') report.interruption.exercised = true;
  } finally {
    clearTimeout(timer); clearInterval(controls);
    abort.abort(); await team.close(); expectedDisconnect = true; connection.disconnect();
    report.finishedAt = new Date().toISOString();
    report.sourceAfter = geometrySignature(tasks.projects.get(projectId));
    report.sourceUnchanged = report.sourceBefore === report.sourceAfter;
    report.metrics = summarize(report); save(); memory.close();
    process.removeListener('SIGINT', stop); process.removeListener('SIGTERM', stop);
    console.log(`BENCHMARK_REPORT ${file}`);
    console.log(JSON.stringify({ status: report.status, error: report.error, sourceUnchanged: report.sourceUnchanged, metrics: report.metrics }, null, 2));
  }
  return report;
}
if (require.main === module) main().then(r => { process.exit(['verified_complete', 'checkpoint_saved', 'inspected', 'audited', 'configuration_verified','decorations_verified'].includes(r.status) ? 0 : 1); }).catch(err => { console.error(err.message); process.exit(1); });
module.exports = { main, summarize, geometrySignature };
