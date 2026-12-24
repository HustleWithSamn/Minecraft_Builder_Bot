'use strict';

const { canonical, signature } = require('../planning/recovery-diagnostic');
const SHELL_COMMAND = /^(?:npm|npx|node|git|winget|powershell(?:\.exe)?|cmd(?:\.exe)?)(?:\s|$)/i;
const NON_GAMEPLAY = new Set(['send_chat', 'remember_fact', 'recall_memory', 'run_checklist',
  'get_inventory', 'get_player_status', 'get_task_status', 'look_around', 'inspect_block',
  'inspect_blocks', 'scan_structure', 'list_schematics', 'inspect_schematic', 'list_build_generators',
  'find_flat_build_site', 'plan_crafting_dependencies', 'get_nearby_players', 'save_location',
  'stop_current_task', 'find_nearest_block', 'find_nearest_entity']);

function reusableWorkflow(instruction, steps) {
  return !SHELL_COMMAND.test(String(instruction || '').trim()) && Array.isArray(steps) &&
    steps.some(s => !NON_GAMEPLAY.has(s.tool || s.name)) &&
    !steps.every(s => (s.tool || s.name) === 'continue_project');
}

function hasObservedChange(task) {
  if (task?.progress?.buildVerification || task?.progress?.additionVerification?.complete ||
      (task?.progress?.constructionChanged && task?.progress?.structureVerification?.isIntact)) return true;
  const before = task?._startSnapshot, after = task?._endSnapshot;
  if (!before || !after) return false;
  const changed = key => before[key] !== undefined && after[key] !== undefined &&
    JSON.stringify(canonical(before[key])) !== JSON.stringify(canonical(after[key]));
  return ['inventoryCounts', 'equipped', 'position', 'food'].some(changed) ||
    (Number.isFinite(before.health) && Number.isFinite(after.health) && after.health > before.health);
}

// Trial receipts supplement existing strategy/version tables; they do not
// introduce another executor or authorize source-code self-modification.
function recordStrategyTrial(db, { scope, owner, key, task, steps, preconditions, durationMs, baselineMs }) {
  const fingerprint = signature({ steps, preconditions });
  const before = task?._startSnapshot || {}, after = task?._endSnapshot || {};
  const sameContext = ['dimension', 'gameMode'].every(field =>
    (before[field] == null || after[field] == null || before[field] === after[field]) &&
    (preconditions?.[field] == null || before[field] == null || preconditions[field] === before[field]));
  const safe = task?.status === 'completed' && !task?.progress?.localReplayFailed &&
    !(Number(task?._deaths) > 0) && !task?._toolHistory?.some(t => t.ok === false) &&
    reusableWorkflow(task?.instruction, steps) && hasObservedChange(task) &&
    sameContext && Number.isFinite(before.health) && Number.isFinite(after.health) && after.health >= before.health;
  if (task?.id && safe && Number.isFinite(durationMs) && durationMs > 0) {
    db.prepare(`INSERT OR IGNORE INTO strategy_trials
      (scope, owner, strategy_key, fingerprint, task_id, duration_ms, evidence_json)
      VALUES (?, ?, ?, ?, ?, ?, ?)`)
      .run(scope, owner, key, fingerprint, String(task.id), durationMs,
        JSON.stringify(canonical({ preconditions, steps, requests: task.progress?.efficiency?.requests ?? null, healthBefore: task._startSnapshot?.health ?? null,
          healthAfter: task._endSnapshot?.health ?? null, inventoryBefore: task._startSnapshot?.inventoryCounts || {},
          inventoryAfter: task._endSnapshot?.inventoryCounts || {} })));
  }
  const trials = db.prepare(`SELECT COUNT(*) AS count, AVG(duration_ms) AS duration
    FROM strategy_trials WHERE scope = ? AND owner = ? AND strategy_key = ? AND fingerprint = ?`)
    .get(scope, owner, key, fingerprint);
  const approved = safe && trials.count >= 2 && Number(baselineMs) > 0 && trials.duration <= baselineMs * 1.1;
  return { approved, fingerprint, trials: trials.count, avgDurationMs: trials.duration || 0,
    reason: !safe ? 'unsafe_or_recovered_run' : trials.count < 2 ? 'needs_independent_repeat' :
      !(baselineMs > 0) ? 'baseline_not_measured' : !approved ? 'performance_regression' : 'repeated_verified_improvement' };
}

module.exports = { SHELL_COMMAND, NON_GAMEPLAY, reusableWorkflow, hasObservedChange, recordStrategyTrial };
