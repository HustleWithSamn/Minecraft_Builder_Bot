'use strict';

// Pure, plain-language summary of active or most recent construction state for
// operators who should not have to interpret raw tool errors or stack traces.
const CATEGORY_TEXT = {
  access: 'The bot could not reach this spot safely (blocked path, closed room, or unloaded chunks).',
  dependency: 'A supporting block underneath or beside this spot must be finished first.',
  conflict: 'Another block or protected build is already in this spot.',
  state: 'The placed block did not match the required direction or settings.',
  setup: 'Follow-up setup (water, crops, mobs, or decorations) still needs to run.',
  receipt: 'An earlier action could not be confirmed yet and must be checked before retrying.',
  resources: 'Required materials are missing or the inventory is full.',
  arguments: 'A tool call used invalid options and did not change the world.',
  cancelled: 'Work was stopped before finishing.',
  unknown: 'The bot paused on an unexpected blocker and kept all saved progress.',
};

function fmtPos(pos) {
  return pos && ['x', 'y', 'z'].every((k) => Number.isFinite(pos[k]))
    ? `(${Math.floor(pos.x)}, ${Math.floor(pos.y)}, ${Math.floor(pos.z)})`
    : null;
}

function summarizeProject(project) {
  if (!project) return null;
  const active = (project.components || []).filter((c) => !c.supersededBy);
  const designs = active.filter((c) => c.data?.blueprint);
  const first = designs[0] || active[0] || null;
  const origin = first?.data?.origin || null;
  const name = designs.map((c) => c.data.filename || c.data.blueprint.name).filter(Boolean).join(', ') || project.instruction || project.id;
  const terminated = active.some((c) => c.data?.operatorTerminated);
  const setupState = designs.map((c) => c.data?.blueprint?.setupState).find(Boolean) || null;
  const setupPending = designs.reduce(
    (sum, c) => sum + (c.data?.blueprint?.setupManifest || []).filter((e) => e.status === 'pending').length,
    0
  );
  return {
    id: project.id,
    name,
    origin: origin ? { x: origin.x, y: origin.y, z: origin.z } : null,
    status: terminated ? 'terminated' : project.status || 'unknown',
    setupPending,
    setupComplete: Boolean(setupState?.setupComplete),
    functionalVerified: Boolean(setupState?.functionalVerified),
  };
}

function describeBlocker(diagnostic) {
  if (!diagnostic) return null;
  const category = diagnostic.category || 'unknown';
  const posStr = fmtPos(diagnostic.position);
  const depPos = fmtPos(diagnostic.dependency?.position);
  const what = diagnostic.block ? `${diagnostic.block}` : 'target';
  const summary = CATEGORY_TEXT[category] || CATEGORY_TEXT.unknown;
  return {
    category,
    code: diagnostic.code || null,
    block: diagnostic.block || null,
    position: diagnostic.position || null,
    summary: posStr ? `${what} at ${posStr}: ${summary}` : summary,
    dependency: diagnostic.dependency
      ? `${diagnostic.dependency.kind || 'support'}${depPos ? ` at ${depPos}` : ''}${diagnostic.dependency.baseBlocks?.length ? ` (${diagnostic.dependency.baseBlocks.join(', ')})` : ''}`
      : null,
  };
}

function buildOperatorStatus({
  task = null,
  project = null,
  teamStatus = null,
  emergencyStopped = false,
  buildsTerminated = false,
} = {}) {
  const proj = summarizeProject(project);
  const progress = task?.progress || {};
  const v = progress.projectWorldVerification || null;
  const diagnostic = progress.lastDiagnostic || null;
  const blocker = describeBlocker(diagnostic);
  const setupPendingCount = progress.schematicSetup?.pendingCount ?? proj?.setupPending ?? 0;

  let verification = 'unknown';
  if (v) {
    if (v.complete) verification = 'verified';
    else if (v.unloadedCount > 0) verification = 'unknown';
    else if (v.geometryComplete) verification = 'geometry_only';
    else verification = 'incomplete';
  } else if (proj?.status === 'complete' || proj?.status === 'completed') {
    verification = 'unverified';
  }

  const counts = v && Number.isFinite(v.verifiedCount) && Number.isFinite(v.targetCount)
    ? { verifiedCount: v.verifiedCount, targetCount: v.targetCount, missingCount: v.missingCount ?? null, unloadedCount: v.unloadedCount ?? 0 }
    : null;
  const progressSuffix = counts
    ? ` (${counts.verifiedCount}/${counts.targetCount} verified${counts.unloadedCount > 0 ? `, ${counts.unloadedCount} unloaded` : ''})`
    : '';

  const controls = {
    canStop: Boolean(task && task.status === 'running'),
    canResume: Boolean(!emergencyStopped && !buildsTerminated && proj && proj.status !== 'terminated' && (!task || task.status !== 'running')),
    canEnableBuilds: Boolean(buildsTerminated && !emergencyStopped),
    canResetEmergency: Boolean(emergencyStopped),
  };

  if (emergencyStopped) {
    return {
      state: 'emergency_stopped',
      headline: 'Emergency stop is active. All movement, tasks, and construction are halted.',
      project: proj,
      verification,
      progress: counts,
      blocker,
      nextAction: 'Run /resetkill to clear emergency stop, then /reconnect to rejoin.',
      controls,
    };
  }

  if (buildsTerminated) {
    return {
      state: 'builds_disabled',
      headline: 'Construction is turned off by operator command. Saved progress and world blocks were kept.',
      project: proj,
      verification,
      progress: counts,
      blocker,
      nextAction: 'Run /builds enable when you want to allow new builds again.',
      controls,
    };
  }

  const label = proj?.name || task?.instruction || 'current build';

  if (task?.status === 'running') {
    const teamNote = teamStatus?.mode === 'running' ? ' (team mode active)' : '';
    return {
      state: 'running',
      headline: `Working on "${label}"${progressSuffix}${teamNote}.`,
      project: proj,
      verification,
      progress: counts,
      blocker,
      nextAction: 'Wait for this batch to finish, or run /stop to pause safely.',
      controls,
    };
  }

  if (proj?.setupComplete && !proj.functionalVerified && setupPendingCount === 0 && verification === 'geometry_only') {
    return {
      state: 'ready_for_functional_test',
      headline: `"${label}" is built and set up, but real gameplay/farm output has not been tested yet.`,
      project: proj,
      verification,
      progress: counts,
      blocker: null,
      nextAction: 'Check the build in-game to confirm it works as expected.',
      controls,
    };
  }

  if (task && ['paused', 'failed'].includes(task.status)) {
    const needsSetup = verification === 'geometry_only' || (setupPendingCount > 0 && diagnostic?.category === 'setup');
    const state = needsSetup ? 'setup_required' : task.status === 'failed' ? 'blocked' : 'paused';
    const nextAction = needsSetup && proj?.id
      ? `Run /setup ${proj.id} to view the checklist, then ask the bot to continue setup (${setupPendingCount} item(s) left).`
      : proj?.id
        ? `Check the blocker below, then run /resume ${proj.id} to continue saved progress.`
        : 'Check the blocker below, then run /resume or send a new instruction.';
    return {
      state,
      headline: needsSetup
        ? `"${label}" structure matches, with ${setupPendingCount} setup item(s) remaining.`
        : `"${label}" is ${state}${progressSuffix}.`,
      project: proj,
      verification,
      progress: counts,
      blocker,
      nextAction,
      controls,
    };
  }

  if (proj && proj.status !== 'terminated' && verification === 'incomplete') {
    return {
      state: 'paused',
      headline: `"${label}" has saved unfinished progress${progressSuffix}.`,
      project: proj,
      verification,
      progress: counts,
      blocker,
      nextAction: `Run /resume ${proj.id} to continue from where it left off.`,
      controls,
    };
  }

  return {
    state: 'idle',
    headline: 'Ready for a new task.',
    project: proj,
    verification,
    progress: counts,
    blocker: null,
    nextAction: 'Enter a build/goal instruction, or run /projects to view saved builds.',
    controls,
  };
}

function formatOperatorStatusLines(status) {
  if (!status) return [];
  const lines = [`Construction: ${status.headline}`];
  if (status.verification && status.verification !== 'unknown') {
    lines.push(`  Verification: ${status.verification.replace(/_/g, ' ')}`);
  }
  if (status.blocker?.summary) {
    lines.push(`  Blocker: ${status.blocker.summary}`);
  }
  if (status.blocker?.dependency) {
    lines.push(`  Waiting on: ${status.blocker.dependency}`);
  }
  if (status.nextAction) {
    lines.push(`  Next step: ${status.nextAction}`);
  }
  return lines;
}

module.exports = { buildOperatorStatus, formatOperatorStatusLines };
