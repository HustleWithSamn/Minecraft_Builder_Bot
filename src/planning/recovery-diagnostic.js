'use strict';

const { createHash } = require('crypto');
const CONSTRUCTION_TOOLS = new Set(['build_blueprint', 'build_schematic', 'continue_project',
  'edit_structure', 'add_upper_floor', 'place_block', 'prepare_creative_build_site']);

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort()
    .filter(k => value[k] !== undefined).map(k => [k, canonical(value[k])]));
  return value;
}
const signature = value => createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex').slice(0, 24);
function position(value) {
  return value && ['x', 'y', 'z'].every(k => Number.isFinite(value[k]))
    ? { x: value.x, y: value.y, z: value.z } : null;
}

// These diagnoses grant no permissions and execute no actions. The source and
// ownership checks in the builder remain the authority for every repair.
function diagnoseConstruction(name, args = {}, result = {}, progress = {}) {
  args ||= {}; result ||= {}; progress ||= {};
  if (!CONSTRUCTION_TOOLS.has(name) || result.ok !== false) return null;
  const blocker = result.failedSample?.[0] || {};
  const code = blocker.errorCode || result.pauseReason || result.errorCode || 'UNKNOWN_ERROR';
  const pos = position(blocker.pos || blocker.position || blocker) || position(result.area?.protectedConflict?.pos) ||
    position(args);
  const site = position(result.origin) || position({ x: args.originX, y: args.originY, z: args.originZ });
  const project = result.projectId || progress.projectId || args.projectId || args.planId || 'active-build';
  const expected = blocker.expected ?? result.expected ?? null;
  const actual = blocker.actual ?? result.actual ?? null;
  const dependency = blocker.dependency ?? result.dependency ?? null;
  let category = 'unknown', next = 'Inspect the recorded blocker before retrying; do not invent a replacement design.';
  if (/PROTECTED|CONFLICT|OCCUPIED|NOT_PERMITTED/.test(code)) {
    category = 'conflict'; next = 'Reconcile this cell against source and recorded ownership. Never authorize generic clearing from this error.';
  } else if (/UNLOADED|FLIGHT|ACCESS|UNREACHABLE|NO_PATH/.test(code)) {
    category = 'access'; next = 'Observe loaded collision geometry and a reachable placement face. Retry only after access evidence changes.';
  } else if (/REFERENCE|SUPPORT|DEPENDENCY/.test(code)) {
    category = 'dependency'; next = 'Inspect the required support and alternate click faces; complete a source dependency or use the owned support workflow.';
  } else if (/STATE|PLACEMENT_NOT_VERIFIED/.test(code)) {
    category = 'state'; next = 'Compare expected and actual properties using the block contract; use the saved project repair/configuration workflow.';
  } else if (/SETUP_REQUIRED/.test(code)) {
    category = 'setup'; next = 'Continue saved setup requirements and verify entities/configuration; structure verification alone does not prove farm function.';
  } else if (/ACTION_/.test(code)) {
    category = 'receipt'; next = 'Reconcile the recorded action against loaded world evidence; do not replay an uncertain mutation or mob spawn.';
  } else if (/INVENTORY_FULL|MISSING_BUILD_MATERIALS/.test(code)) {
    category = 'resources'; next = 'Resolve material capacity or missing materials using the current game-mode workflow; retain the saved site and owned inventory.';
  } else if (/ARGUMENT|JSON/.test(code)) {
    category = 'arguments'; next = 'Correct the call using the advertised argument schema; validation failure does not authorize world changes.';
  } else if (/CANCELLED/.test(code)) {
    category = 'cancelled'; next = 'Preserve progress and wait for an explicit resume.';
  }
  const identity = signature({ project, site: pos ? null : site, pos, block: blocker.block || args.blockType || null, code });
  const evidence = { expected, actual, dependency };
  // Without a cell-level receipt, only aggregate verified progress is available.
  // It may advance a batch; it must not forgive a known unchanged cell blocker.
  if (!pos) evidence.verifiedCount = Number.isFinite(result.verifiedCount) ? result.verifiedCount : null;
  return { schemaVersion: 1, project, site, position: pos, block: blocker.block || args.blockType || null,
    code, category, expected, actual, dependency, identity, evidence: signature(evidence), next,
    constraint: 'Keep the same source and site. Diagnostics do not grant break, replacement or spawn authority.' };
}

function recordDiagnostic(state, diagnostic) {
  state.blockers ||= {};
  const previous = state.blockers[diagnostic.identity];
  const attempts = previous?.evidence === diagnostic.evidence ? previous.attempts + 1 : 1;
  const current = { ...diagnostic, attempts };
  // Bound task state; no world cache or global retry queue is created here.
  delete state.blockers[diagnostic.identity];
  state.blockers[diagnostic.identity] = current;
  const keys = Object.keys(state.blockers);
  if (keys.length > 64) delete state.blockers[keys[0]];
  state.lastDiagnostic = current;
  return current;
}

module.exports = { diagnoseConstruction, recordDiagnostic, canonical, signature };
