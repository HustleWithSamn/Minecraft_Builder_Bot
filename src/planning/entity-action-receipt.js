'use strict';
// Entity identity stays in the existing setup manifest. The ledger is a second
// write-ahead barrier: an unresolved attempt never authorizes another spawn egg.
async function journalEntitySpawn({bot,memoryManager,project,component,entry,pos,abortSignal,observe},execute) {
  const ledger=memoryManager?.constructionActions;if(!ledger)return execute();
  const scope=JSON.stringify([memoryManager.worldScope||project.scope||'',project.dimension,project.version]);
  const design=`setup-entities:${project.id}:${component.id}`;
  const key=`${entry.id}:replacement:${entry.replacementHistory?.length||0}`;
  const old=ledger.get(scope,design,key);
  if(old?.attempts>0)throw Object.assign(new Error('Recorded spawn attempt needs identity reconciliation; no duplicate egg used.'),{code:'SETUP_ENTITY_UNCONFIRMED'});
  const row=old||ledger.plan({scope,design,key,kind:'spawn_entity',actor:bot.username,position:pos,
    expected:{type:entry.type},before:Object.values(bot.entities||{}).map(e=>e.uuid).filter(Boolean)});
  if(abortSignal?.aborted)throw Object.assign(new Error('Spawn cancelled.'),{code:'CANCELLED'});
  ledger.transition(row.id,'executing',{observed:{uuids:entry.spawn?.before||[]},phase:'execute'},{executing:true});
  let found,error;
  try{found=await execute();}catch(e){error=e;}
  found ||= observe?.();
  ledger.transition(row.id,found?.uuid?'verified':abortSignal?.aborted?'cancelled':'uncertain',
    {observed:found?.uuid?{uuid:found.uuid,type:entry.type,position:found.position}:{uuids:entry.spawn?.observedUuids||[]},phase:'observe',verification:'entity_identity',errorCode:error?.code||null});
  if(error)throw error;
  if(abortSignal?.aborted)throw Object.assign(new Error('Spawn cancelled after observation.'),{code:'CANCELLED'});
  return found;
}
module.exports={journalEntitySpawn};
