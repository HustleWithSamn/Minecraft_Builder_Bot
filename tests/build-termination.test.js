'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {Vec3}=require('vec3');
const {MemoryManager}=require('../src/memory/memory-manager');
const {TaskManager}=require('../src/planning/task-manager');
const {ToolRegistry}=require('../src/tools/registry');
const {buildConfig}=require('../src/utils/config');
const {buildControl}=require('../src/utils/build-controls');
function fixture(t){
  const memory=new MemoryManager(':memory:');t.after(()=>memory.close());const config=buildConfig();
  const bot={version:'26.1',game:{dimension:'overworld',gameMode:'creative'},entity:{position:new Vec3(0.5,65,0.5)},clearControlStates(){},stopDigging(){},pathfinder:{setGoal(){}},inventory:{items:()=>[],slots:Array(46).fill(null)}};
  const connectionManager={getBot:()=>bot};const manager=new TaskManager({memoryManager:memory,config,connectionManager});manager._processNext=()=>{};
  return{memory,config,bot,connectionManager,manager};
}
test('build-control phrases are control requests, while removing buildings remains a separate world task',()=>{
  for(const s of['/terminatebuilds','remove all active builds','clear active builds','terminate all active and queued builds','cancel queued builds'])assert.equal(buildControl(s),'terminate',s);
  assert.equal(buildControl('/builds enable'),'enable');assert.equal(buildControl('remove all buildings'),null);assert.equal(buildControl('build an iron farm'),null);
});
test('termination cancels running, queued and persisted work, survives restart, and never clears world blocks',t=>{
  const f=fixture(t),m=f.manager;
  const active=m.enqueueTask({instruction:'clear grass for a build',requestedBy:'terminal'});m.queue=[];active.status='running';m.activeTask=active;m.activeAbortController=new AbortController();f.memory.saveTask(active);
  const queued=m.enqueueTask({instruction:'build a house',replaceCurrent:false});
  const paused=m.enqueueTask({instruction:'flatten another area',replaceCurrent:false});m.queue=m.queue.filter(x=>x.id!==paused.id);paused.status='paused';f.memory.saveTask(paused);
  let edits=0;f.bot.dig=()=>{edits++;};const signal=m.activeAbortController.signal;
  const p=m.projects.register(active,f.bot,'blueprint',{origin:{x:0,y:65,z:0},blueprint:{name:'house',template:'house',blocks:[{dx:0,dy:0,dz:0,block:'stone'}]}}).project;
  const result=m.terminateAllBuilds();assert.ok(result.cancelled>=3);assert.equal(signal.aborted,true);assert.equal(m.queue.length,0);assert.equal(edits,0);
  for(const task of[active,queued,paused]){const saved=f.memory.getTask(task.id);assert.equal(saved.status,'cancelled');assert.ok(saved.progress.operatorTerminated);}
  const restarted=new TaskManager({memoryManager:f.memory,config:f.config,connectionManager:f.connectionManager});restarted._processNext=()=>{};
  assert.equal(restarted.buildsTerminated,true);assert.deepEqual(restarted.resumePersistedTasks({manual:true}),[]);
  assert.throws(()=>restarted.enqueueTask({instruction:'build a castle'}),/Construction is disabled/);
  restarted.enableBuilds();assert.deepEqual(restarted.resumePersistedTasks({manual:true}),[],'enable must not resurrect old work');
  assert.equal(restarted.projects.findResume('resume building'),null);
  assert.ok(restarted.projects.get(p.id).components[0].data.operatorTerminated);
  assert.equal(restarted.enqueueTask({instruction:'build a new bridge'}).status,'pending');
});
test('dashboard/direct enqueue of remove all active builds never creates a clearing objective',t=>{
  const f=fixture(t);const result=f.manager.enqueueTask({instruction:'remove all active builds',requestedBy:'dashboard'});
  assert.equal(result.control,'terminate');assert.equal(f.manager.queue.length,0);assert.equal(f.memory.getRecentTasks(10).length,0);
});
test('construction registry gate blocks stale clearing even after cancellation loses its signal',async t=>{
  const f=fixture(t),r=new ToolRegistry({config:f.config});r.memoryManager=f.memory;let edits=0;
  r.register({name:'clear_area',category:'mining',requiresBot:false,parameters:{type:'object',properties:{},additionalProperties:false},execute:async()=>{edits++;return{ok:true};}});
  f.manager.terminateAllBuilds();let result=await r.executeTool('clear_area',{},{});assert.equal(result.errorCode,'BUILDS_TERMINATED');assert.equal(edits,0);
  f.manager.enableBuilds();result=await r.executeTool('clear_area',{},{task:{progress:{operatorTerminated:{reason:'stopped'}}}});assert.equal(result.errorCode,'CANCELLED');assert.equal(edits,0);
  result=await r.executeTool('clear_area',{},{});assert.equal(result.ok,true);assert.equal(edits,1);
});
test('late paused executor result cannot undo termination or auto-resume on reconnect',async t=>{
  const f=fixture(t);let release;
  const m=new TaskManager({memoryManager:f.memory,config:f.config,connectionManager:f.connectionManager,executor:{executeTask:task=>new Promise(resolve=>{release=()=>{task.progress={pauseKind:'disconnect'};resolve({...task,status:'paused',progress:task.progress});};})}});
  const task=m.enqueueTask({instruction:'flatten terrain for a build'});assert.ok(release);
  m.terminateAllBuilds();release();await new Promise(resolve=>setImmediate(resolve));
  assert.equal(f.memory.getTask(task.id).status,'cancelled');assert.equal(m.queue.length,0);assert.equal(m.processing,false);
});

test('terminal termination bypasses chat/planning, and enable leaves old tasks cancelled',async t=>{
  const f=fixture(t),{TerminalPrompt}=require('../src/cli/terminal-prompt'),{PassThrough}=require('node:stream');
  const cli=new TerminalPrompt({config:f.config,taskManager:f.manager,connectionManager:f.connectionManager,input:new PassThrough(),output:new PassThrough(),chatHandler:{executeCommand:()=>assert.fail('control must never go to the model')}});
  f.manager.enqueueTask({instruction:'build a tower'});
  let result=await cli.handleLine('remove all active builds');assert.equal(result.command,'terminatebuilds');assert.equal(f.manager.queue.length,0);assert.equal(f.manager.buildsTerminated,true);
  result=await cli.handleLine('/builds enable');assert.equal(result.command,'enablebuilds');assert.equal(f.manager.buildsTerminated,false);assert.equal(f.manager.queue.length,0);
});

test('only authorized Minecraft players can terminate or enable builds',async t=>{
  const f=fixture(t),{ChatHandler}=require('../src/chat/chat-handler');f.config.chat.allowAllPlayers=false;f.config.chat.authorizedPlayers=['operator'];
  const chat=new ChatHandler({config:f.config,taskManager:f.manager,connectionManager:f.connectionManager,memoryManager:f.memory,companionChat:{}});chat.sendChat=()=>{};
  let result=await chat.executeCommand({instruction:'terminate all active builds',requestedBy:'stranger'});assert.equal(result.reason,'unauthorized');assert.equal(f.manager.buildsTerminated,false);
  result=await chat.executeCommand({instruction:'terminate all active builds',requestedBy:'operator'});assert.equal(result.command,'terminatebuilds');assert.equal(f.manager.buildsTerminated,true);
  result=await chat.executeCommand({instruction:'/builds enable',requestedBy:'stranger'});assert.equal(result.reason,'unauthorized');assert.equal(f.manager.buildsTerminated,true);
});

test('termination stops and persists free roam instead of allowing new goals after restart',t=>{
  const f=fixture(t),{AutonomyDirector}=require('../src/autonomy/director');
  const director=new AutonomyDirector({config:f.config,memoryManager:f.memory,taskManager:f.manager,connectionManager:f.connectionManager});
  t.after(()=>director.close());director.start();assert.equal(director.state.mode,'running');
  f.manager.terminateAllBuilds();assert.equal(director.state.mode,'off');assert.equal(director.timer,null);
  assert.equal(JSON.parse(f.memory.getRuntimeControl('autonomy_free_roam')).mode,'off');
  assert.throws(()=>director.start(),/builds enable/);
  f.manager.enableBuilds();assert.equal(director.state.mode,'off');
  director.close();
});
