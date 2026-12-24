'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('fs'),os=require('os'),path=require('path');
const {spawnSync}=require('child_process'),{Vec3}=require('vec3');
const {MemoryManager}=require('../src/memory/memory-manager');
const {withConstructionActions,performBlockAction}=require('../src/planning/construction-action-context');
const {journalEntitySpawn}=require('../src/planning/entity-action-receipt');
const {withSourceSoilRepair}=require('../src/planning/construction-action-context');
const pos=new Vec3(1,65,0),expected={block:'stone',properties:{}},blueprint={name:'durable',blocks:[{dx:1,dy:0,dz:0,...expected}]};
function fixture(t,file=':memory:'){
 const memory=new MemoryManager(file);memory.setWorldScope('server:25565/Xyaa');t.after(()=>memory.close());
 let name='air',loaded=true;const bot={username:'Xyaa',version:'26.1',game:{dimension:'overworld',gameMode:'creative'},
 blockAt:p=>loaded?{name,position:p,getProperties:()=>({}),boundingBox:name==='air'?'empty':'block'}:null};
 const options={memoryManager:memory,config:{minecraft:{host:'server',port:25565}},origin:new Vec3(0,65,0),blueprint};
 const run=execute=>withConstructionActions(bot,options,()=>performBlockAction(bot,'place',pos,expected,execute));
 return{memory,bot,options,run,set:v=>{name=v;},loaded:v=>{loaded=v;},row:()=>memory.db.prepare('SELECT * FROM construction_actions ORDER BY rowid DESC LIMIT 1').get()};
}
test('intent and executing checkpoint are committed before the native mutation, and acknowledgement alone is not success',async t=>{
 const f=fixture(t);await assert.rejects(f.run(async()=>{assert.equal(f.row().state,'executing');return 'ack';}),{code:'ACTION_NOT_VERIFIED'});
 assert.equal(f.row().state,'retryable');assert.equal(f.row().attempts,1);
 await f.run(async()=>f.set('stone'));assert.equal(f.row().state,'verified');assert.ok(JSON.parse(f.row().receipt_json).observed);
 let calls=0;await f.run(async()=>calls++);assert.equal(calls,0);assert.equal(f.row().attempts,2);
});

test('source soil repair creates a distinct intent without waiving an old excavation conflict',async t=>{
 const f=fixture(t);f.options.blueprint={name:'soil',blocks:[{dx:1,dy:0,dz:0,block:'farmland'}]};
 f.options.config=require('../src/utils/config').buildConfig({MC_HOST:'server',MC_PORT:'25565',ALLOW_BLOCK_BREAKING:'true'});
 const breakSoil=()=>performBlockAction(f.bot,'break',pos,{block:'air'},async()=>f.set('air'));
 f.set('grass_block');await withConstructionActions(f.bot,f.options,breakSoil);
 f.set('dirt');await assert.rejects(withConstructionActions(f.bot,f.options,breakSoil),{code:'ACTION_RECONCILIATION_REQUIRED'});
 await withConstructionActions(f.bot,f.options,()=>withSourceSoilRepair(f.bot,pos,{block:'farmland'},breakSoil));
 const rows=f.memory.db.prepare('SELECT state,before_json FROM construction_actions ORDER BY rowid').all();
 assert.equal(rows.length,2);assert.equal(rows[0].state,'conflict');assert.equal(rows[1].state,'verified');
 assert.equal(JSON.parse(rows[1].before_json).name,'dirt');
});

test('a mismatched source cannot relabel excavation as soil repair',async t=>{
 const f=fixture(t);const dig=()=>performBlockAction(f.bot,'break',pos,{block:'air'},async()=>f.set('air'));
 f.set('grass_block');await withConstructionActions(f.bot,f.options,dig);f.set('dirt');
 await assert.rejects(withConstructionActions(f.bot,f.options,()=>withSourceSoilRepair(f.bot,pos,{block:'farmland'},dig)),{code:'ACTION_RECONCILIATION_REQUIRED'});
 assert.equal(f.row().state,'conflict');
});
test('cancel after placement saves observed progress and never sends a duplicate on explicit resume',async t=>{
 const f=fixture(t),control=new AbortController();f.options.abortSignal=control.signal;
 await assert.rejects(f.run(async()=>{f.set('stone');control.abort();}),{code:'CANCELLED'});assert.equal(f.row().state,'verified');
 f.options.abortSignal=new AbortController().signal;let calls=0;await f.run(async()=>calls++);assert.equal(calls,0);
});
test('cancellation before execution prevents mutation and an unloaded target is never guessed or replayed',async t=>{
 const f=fixture(t),control=new AbortController();control.abort();f.options.abortSignal=control.signal;
 await assert.rejects(f.run(async()=>assert.fail('cancelled mutation')),{code:'CANCELLED'});assert.equal(f.row(),undefined);
 f.options.abortSignal=null;f.loaded(false);await assert.rejects(f.run(async()=>assert.fail('unloaded mutation')),{code:'CHUNK_NOT_LOADED'});
 assert.equal(f.row().state,'uncertain');f.loaded(true);await f.run(async()=>f.set('stone'));assert.equal(f.row().state,'verified');
});
test('a changed target requires review; reconciliation performs no world mutation',async t=>{
 const f=fixture(t);await assert.rejects(f.run(async()=>{throw Error('server rejected');}));f.set('barrel');
 await assert.rejects(f.run(async()=>assert.fail('foreign block overwrite')),{code:'ACTION_RECONCILIATION_REQUIRED'});
 assert.equal(f.row().state,'conflict');assert.equal(f.bot.blockAt(pos).name,'barrel');
});
test('parallel actors cannot execute the same action concurrently',async t=>{
 const f=fixture(t);let release;const first=f.run(()=>new Promise(resolve=>{release=()=>{f.set('stone');resolve();};}));
 await new Promise(resolve=>setImmediate(resolve));
 await assert.rejects(f.run(async()=>assert.fail('duplicate actor')),{code:'ACTION_BUSY'});release();await first;
});
test('the active coordinate is reserved even when another action wants a different block',async t=>{
 const f=fixture(t);let release;const first=f.run(()=>new Promise(resolve=>{release=()=>{f.set('stone');resolve();};}));
 await new Promise(resolve=>setImmediate(resolve));
 await assert.rejects(withConstructionActions(f.bot,f.options,()=>performBlockAction(f.bot,'place',pos,{block:'glass'},async()=>assert.fail('different action overwrote a reserved cell'))),{code:'ACTION_BUSY'});
 release();await first;
});
test('SQLite claims serialize different actions and reject stale reconciliation snapshots',t=>{
 const f=fixture(t),ledger=f.memory.constructionActions;
 const args={scope:'world',design:'design',kind:'place',actor:'a',position:pos,expected,before:{name:'air',properties:{}}};
 const a=ledger.plan({...args,key:'a'}),b=ledger.plan({...args,key:'b'});
 ledger.transition(a.id,'executing',{observed:a.before},{executing:true});
 assert.throws(()=>ledger.transition(b.id,'executing',{observed:b.before},{executing:true}),{code:'ACTION_BUSY'});
 assert.throws(()=>ledger.transition(a.id,'retryable',{observed:a.before},{expectedState:a.state,expectedUpdatedAt:a.updated_at}),{code:'ACTION_BUSY'});
 assert.equal(f.memory.db.prepare('SELECT state FROM construction_actions WHERE id=?').get(a.id).state,'executing');
});
test('failure while saving the final receipt leaves a recoverable intent instead of causing a second placement',async t=>{
 const f=fixture(t),ledger=f.memory.constructionActions,transition=ledger.transition.bind(ledger);let failOnce=true;
 ledger.transition=(id,state,...args)=>{if(state==='verified'&&failOnce){failOnce=false;throw Error('simulated receipt failure');}return transition(id,state,...args);};
 await assert.rejects(f.run(async()=>f.set('stone')),/receipt failure/);assert.equal(f.row().state,'executing');
 await f.run(async()=>assert.fail('repeat after receipt failure'));assert.equal(f.row().state,'verified');
});
test('a different dimension cannot consume an earlier world receipt',async t=>{
 const f=fixture(t);await f.run(async()=>f.set('stone'));f.bot.game.dimension='the_nether';f.set('air');
 await f.run(async()=>f.set('stone'));assert.equal(f.memory.db.prepare('SELECT COUNT(*) AS n FROM construction_actions').get().n,2);
});
test('disconnect after execution does not turn a cached block into a verified receipt',async t=>{
 const f=fixture(t);f.bot._client={socket:{destroyed:false}};
 await assert.rejects(f.run(async()=>{f.set('stone');f.bot._client.socket.destroyed=true;}),{code:'ACTION_CONTEXT_CHANGED'});
 assert.equal(f.row().state,'uncertain');f.bot._client={socket:{destroyed:false}};
 await f.run(async()=>assert.fail('duplicate after reconnect'));assert.equal(f.row().state,'verified');
});
test('process restart reconciles crashes before and after a server-side placement without duplicate work',async t=>{
 for(const phase of ['before','after']){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'action-crash-'));let opened;
  t.after(()=>{opened?.close();assert.equal(path.dirname(path.resolve(dir)),path.resolve(os.tmpdir()));assert.ok(path.basename(dir).startsWith('action-crash-'));fs.rmSync(dir,{recursive:true,force:true});});const file=path.join(dir,'memory.db');
  const code=`const fs=require('fs'),{Vec3}=require('vec3'),{MemoryManager}=require('./src/memory/memory-manager'),{withConstructionActions,performBlockAction}=require('./src/planning/construction-action-context');
   const m=new MemoryManager(process.argv[1]);m.setWorldScope('server:25565/Xyaa');const p=new Vec3(1,65,0),e={block:'stone',properties:{}},b={username:'Xyaa',version:'26.1',game:{dimension:'overworld'},blockAt:p=>({name:'air',position:p,getProperties:()=>({})})};
   withConstructionActions(b,{memoryManager:m,config:{minecraft:{host:'server',port:25565}},origin:new Vec3(0,65,0),blueprint:{name:'durable',blocks:[{dx:1,dy:0,dz:0,...e}]}},()=>performBlockAction(b,'place',p,e,async()=>{if(process.argv[2]==='after')fs.writeFileSync(process.argv[1]+'.world','stone');process.exit(0);}));`;
  const child=spawnSync(process.execPath,['-e',code,file,phase],{cwd:path.join(__dirname,'..'),encoding:'utf8',windowsHide:true});assert.equal(child.status,0,child.stderr);
  const f=fixture(t,file);opened=f.memory;assert.equal(f.row().state,'executing');if(fs.existsSync(file+'.world'))f.set('stone');
  let calls=0;await f.run(async()=>{calls++;f.set('stone');});assert.equal(calls,phase==='after'?0:1);assert.equal(f.row().state,'verified');
 }
});
test('unconfirmed entity use is durably blocked from a second egg, while explicit replacement generations remain separate',async t=>{
 const f=fixture(t);f.bot.entities={};const entry={id:'mob',type:'zombie',spawn:{attempted:true,before:[],observedUuids:[]}},component={id:'c'},project={id:'p',dimension:'overworld',version:'26.1'};
 const options={bot:f.bot,memoryManager:f.memory,project,component,entry,pos};let eggs=0;
 await journalEntitySpawn(options,async()=>{eggs++;return null;});assert.equal(f.row().state,'uncertain');
 await assert.rejects(journalEntitySpawn(options,async()=>eggs++),{code:'SETUP_ENTITY_UNCONFIRMED'});assert.equal(eggs,1);
 entry.replacementHistory=[{uuid:'old'}];await journalEntitySpawn(options,async()=>{eggs++;return{uuid:'new',position:pos};});
 assert.equal(eggs,2);assert.equal(f.row().state,'verified');assert.equal(JSON.parse(f.row().receipt_json).observed.uuid,'new');
});
