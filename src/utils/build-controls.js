'use strict';
function buildControl(text){
  const value=String(text||'').trim().toLowerCase().replace(/[.!?]+$/,'');
  if(['/terminatebuilds','/builds stop','/builds terminate'].includes(value))return 'terminate';
  if(['/builds enable','/enablebuilds'].includes(value))return 'enable';
  if(/^(?:please\s+|can you\s+|could you\s+)?(?:terminate|cancel|stop|clear|remove|abort|halt)\s+(?:all\s+)?(?:the\s+)?(?:(?:active|queued|pending|in[- ]queue|and|or|builds)\s+)*(?:builds?|build\s+(?:tasks|queue|projects)|active commands)$/.test(value))return 'terminate';
  return null;
}
function isBuildTask(task){return Boolean(task?.progress?.projectId||task?.progress?.creativeSitePreparation||/\b(?:build|building|schematic|structure|flatten|terraform|nuke|clear(?:ing)? (?:area|land|terrain|grass)|repair.*farm)\b/i.test(task?.instruction||''));}
module.exports={buildControl,isBuildTask};
