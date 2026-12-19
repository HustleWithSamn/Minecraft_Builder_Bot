'use strict';

const { assertTaskContext } = require('../bot/runtime-context');
const { ModeToolPolicy } = require('../ai/mode-tool-policy');

async function runLocalSiteBatch({ task, bot, abortSignal, conversationHistory = [], onToolResult }, { config, registry, logger }) {
  if (!task?.progress?.localSitePreparationPending || !registry) return null;
  if (task.progress.resumeExistingProject && task.progress.projectId) {
    task.progress.localSitePreparationPending = false;
    return null; // Saved construction takes precedence over stale terrain work.
  }
  assertTaskContext(task, bot, config);
  if (abortSignal?.aborted) return { status: 'cancelled', finalText: 'Site preparation cancelled.', messages: conversationHistory, executedTools: [] };
  const state = task.progress.creativeSchematic;
  if (!['creative', 1].includes(bot.game?.gameMode) || state?.phase !== 'prepare' || !state.filename) {
    task.progress.localSitePreparationPending = false;
    return null;
  }
  if ((task.progress.localSiteBatchCount || 0) >= (config.ai?.maxLocalProjectBatches || 64)) {
    return { status: 'blocked', errorCode: 'LOCAL_SITE_BATCH_LIMIT', finalText: 'Local site batch budget reached. Site progress is saved; use /resume to continue.', messages: conversationHistory, executedTools: [] };
  }
  const name = 'prepare_creative_build_site', args = { filename: state.filename };
  logger?.info?.(`Continuing saved site preparation locally (batch ${(task.progress.localSiteBatchCount || 0) + 1}; no AI request).`);
  const result = await registry.executeTool(name, args, { task, bot, abortSignal });
  new ModeToolPolicy({ task, bot }, registry).observe(name, args, result);
  task.progress.localSitePreparationPending = result.ok === true && result.complete === false && result.status === 'in_progress';
  const entry = { name, args, result };
  await onToolResult?.({ toolCall: { name, arguments: args }, result });
  return { status: result.ok ? 'budget_exhausted' : result.errorCode === 'CANCELLED' ? 'cancelled' : 'blocked',
    errorCode: result.errorCode, finalText: result.error || result.detail || 'Saved site batch executed locally.',
    localContinuation: true, localStage: 'site_preparation', executedTools: [entry],
    messages: [...conversationHistory, { role: 'user', content: `LOCAL SITE PROGRESS: ${JSON.stringify({ phase: task.progress.creativeSchematic.phase, complete: result.complete, placed: result.placed, clearedCount: result.clearedCount, error: result.error })}` }].slice(-24) };
}
module.exports = { runLocalSiteBatch };
