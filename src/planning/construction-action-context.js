'use strict';
const {AsyncLocalStorage}=require('async_hooks');
const {createHash}=require('crypto');
const {Vec3}=require('vec3');
const {matchesBlock}=require('../builder/schematic-library');
const {isCoveredDecayedGrass}=require('../builder/state-policy');
const contexts=new AsyncLocalStorage(), wrapped=new WeakSet(), active=new Set();
const canonical=v=>Array.isArray(v)?v.map(canonical):v&&typeof v==='object'?Object.fromEntries(Object.keys(v).sort().map(k=>[k,canonical(v[k])])):v;
const digest=v=>createHash('sha256').update(JSON.stringify(canonical(v))).digest('hex');
const snapshot=b=>b?{name:b.name,properties:{...(b.getProperties?.()||{})}}:null;
const fail=(code,message)=>Object.assign(new Error(message),{code});
const cellLock=(scope,pos)=>`${scope}:${pos.x},${pos.y},${pos.z}`;
const worldAvailable=ctx=>ctx.bot.game?.dimension===ctx.dimension&&ctx.bot.version===ctx.version&&
  ctx.bot._client===ctx.client&&ctx.client?.socket?.destroyed!==true&&ctx.client?.ended!==true;
const equal=(a,b)=>JSON.stringify(canonical(a))===JSON.stringify(canonical(b));
function matches(bot,pos,expected,actual) {
  if(!actual)return false;
  if(expected.block==='air')return ['air','cave_air','void_air'].includes(actual.name);
  return matchesBlock(actual,expected,{placement:true})||isCoveredDecayedGrass(bot,pos,expected,actual);
}
function alive(pid){try{process.kill(pid,0);return true;}catch(e){return e.code!=='ESRCH';}}
function observe(ctx,row) {
  if(row.state==='executing'&&row.owner_pid&&row.owner_pid!==process.pid&&alive(row.owner_pid))return 'busy';
  const pos=new Vec3(row.position.x,row.position.y,row.position.z),actual=ctx.bot.blockAt(pos),observed=snapshot(actual);
  const freshBaseline=actual&&row.before===null&&row.attempts===0;
  const state=matches(ctx.bot,pos,row.expected,actual)?'verified':!actual?'uncertain':freshBaseline||equal(observed,row.before)?'retryable':'conflict';
  ctx.ledger.transition(row.id,state,{observed,phase:'reconcile',verification:'placement',reason:actual?undefined:'unloaded'},
    {expectedState:row.state,expectedUpdatedAt:row.updated_at,...(freshBaseline?{before:observed}:{})});
  return state;
}
async function withConstructionActions(bot,options,run) {
  if(contexts.getStore()?.bot===bot)return run();
  const ledger=options.memoryManager?.constructionActions;
  if(!ledger||!options.blueprint||!options.origin)return run();
  const source=options.accessBlueprint||options.blueprint;
  const scope=JSON.stringify([options.memoryManager.worldScope||options.project?.scope||'',options.config?.minecraft?.host||'',options.config?.minecraft?.port||'',bot.game?.dimension,bot.version]);
  const design=digest({name:source.name,template:source.template,blocks:source.blocks.map(c=>({dx:c.dx,dy:c.dy,dz:c.dz,block:c.block,properties:c.properties,rawBlockState:c.rawBlockState})),air:source.air,origin:options.origin});
  const ctx={bot,ledger,scope,design,source,origin:options.origin,config:options.config,memoryManager:options.memoryManager,abortSignal:options.abortSignal,dimension:bot.game?.dimension,version:bot.version,client:bot._client,actor:bot.username||''};
  if(!wrapped.has(bot)&&typeof bot.dig==='function'){
    const dig=bot.dig;bot.dig=function(block,...args){return performBlockAction(bot,'break',block.position,{block:'air'},()=>dig.call(this,block,...args));};wrapped.add(bot);
  }
  return contexts.run(ctx,()=>{
    if(!worldAvailable(ctx))throw fail('ACTION_CONTEXT_CHANGED','Construction connection is not available for reconciliation.');
    for(const row of ledger.pending(scope,design)){
      if(ctx.abortSignal?.aborted)throw fail('CANCELLED','Construction reconciliation cancelled.');
      const key=cellLock(scope,row.position);
      if(!active.has(key))observe(ctx,row); // Read-only world reconciliation; never replays actions.
    }
    return run();
  });
}
async function performBlockAction(bot,kind,position,expected,execute) {
  const ctx=contexts.getStore();if(!ctx||ctx.bot!==bot)return execute();
  const check=()=>{
    if(ctx.abortSignal?.aborted)throw fail('CANCELLED','Construction action cancelled.');
    if(!worldAvailable(ctx))throw fail('ACTION_CONTEXT_CHANGED','Construction world or connection context changed.');
  };
  check();
  if(ctx.activeAction?.position.equals(position.floored()))return execute();
  const pos=position.floored();
  if(![pos.x,pos.y,pos.z].every(Number.isFinite))throw fail('INVALID_ARGUMENTS','Construction coordinates must be finite.');
  const conversion=ctx.soilRepair?.position.equals(pos)?ctx.soilRepair.intent:null;
  const key=digest({kind,position:pos,expected,...(conversion?{conversion}:{})}), lock=cellLock(ctx.scope,pos);
  if(active.has(lock))throw fail('ACTION_BUSY','Another actor is executing this construction action.');
  active.add(lock);
  try {
    const actual=bot.blockAt(pos),before=snapshot(actual);
    let row=ctx.ledger.plan({scope:ctx.scope,design:ctx.design,key,kind,actor:ctx.actor,position:pos,expected,before});
    const state=observe(ctx,row);
    if(state==='verified')return; // A previous attempt already produced the expected block.
    if(state==='busy')throw fail('ACTION_BUSY','Another process still owns this construction action.');
    if(!actual)throw fail('CHUNK_NOT_LOADED','Action target is unloaded; no action replayed.');
    if(state==='conflict')throw fail('ACTION_RECONCILIATION_REQUIRED',`Action target at ${pos} changed; review the recorded before/after states.`);
    check();
    ctx.ledger.transition(row.id,'executing',{observed:before,phase:'execute'},{before,executing:true});
    let result,error;
    try{result=await contexts.run({...ctx,activeAction:{id:row.id,position:pos}},execute);}catch(e){error=e;}
    const after=worldAvailable(ctx)?bot.blockAt(pos):null;
    const observed=snapshot(after),verified=matches(bot,pos,expected,after);
    const status=verified?'verified':ctx.abortSignal?.aborted?'cancelled':!after?'uncertain':equal(observed,before)?'retryable':'conflict';
    ctx.ledger.transition(row.id,status,{observed,phase:'observe',verification:'placement',errorCode:error?.code||null});
    if(error)throw error;
    check();
    if(!verified)throw fail('ACTION_NOT_VERIFIED',`No verified ${kind} postcondition at ${pos}; acknowledgement alone is not success.`);
    return result;
  } finally { active.delete(lock); }
}
async function withSourceSoilRepair(bot,pos,step,run){
  const ctx=contexts.getStore();
  if(!ctx||ctx.bot!==bot||!['farmland','dirt_path'].includes(step.block))return run();
  const cell=ctx.source.blocks.find(c=>ctx.origin.x+c.dx===pos.x&&ctx.origin.y+c.dy===pos.y&&ctx.origin.z+c.dz===pos.z);
  const actual=bot.blockAt(pos);
  if(!cell||cell.block!==step.block||!['dirt','grass_block','dirt_path','coarse_dirt','rooted_dirt','podzol','mycelium'].includes(actual?.name))return run();
  const zone=`build_${ctx.source.name}_${ctx.origin.x}_${ctx.origin.y}_${ctx.origin.z}`.toLowerCase();
  if(!require('../utils/safety').checkBlockBreakPermission(bot,actual,ctx.config,ctx.memoryManager,{allowedProtectionNames:[zone]}).allowed)return run();
  // An authorized source conversion is a new intent, not a replay of an older
  // excavation (e.g. grass -> air). Keep that history and its conflicts intact.
  // Same-cell/process reservations, observation and CAS still apply normally.
  return contexts.run({...ctx,soilRepair:{position:pos.floored(),intent:{operation:'source-soil-conversion',target:step.block,before:actual.name}}},run);
}
module.exports={withConstructionActions,performBlockAction,withSourceSoilRepair};
