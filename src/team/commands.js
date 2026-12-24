'use strict';

async function controlTeam(taskManager, action = 'status') {
  const team = taskManager?.teamCoordinator;
  if (!team) throw new Error('Team construction is unavailable in this runtime.');
  if (action === 'status') return team.getStatus();
  if (action === 'stop') {
    team.autonomyDirector?.stop('Team stopped by operator');
    taskManager.cancelAllTasks('Team stopped by operator');
    return team.stop('Team stopped by operator');
  }
  if (action === 'start') return team.start();
  if (['helper', 'standby'].includes(action)) return team.activate(action);
  throw new Error('Use /team start|stop|status|helper|standby.');
}

function teamSummary(status) {
  const counts=status.scheduler?.parallelCounts;
  return `Team: ${status.mode} | owner ${status.owner} | ${status.activeAssignments} assignments | ${status.workers.filter(w => w.status === 'connected').length} workers connected | ${status.reason}`+
    (counts?` | Source support snapshot: ${counts.ready} ready, ${counts.waiting} waiting, ${counts.unloaded} unloaded`:'');
}

module.exports = { controlTeam, teamSummary };
