'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { buildOperatorStatus, formatOperatorStatusLines } = require('../src/planning/operator-status');

function sampleProject(overrides = {}) {
  return {
    id: 'proj-123',
    instruction: 'build medieval house',
    status: 'in_progress',
    components: [{
      id: 'c1',
      kind: 'schematic',
      data: {
        filename: 'Medieval_House.litematic',
        origin: { x: 25, y: 85, z: 2 },
        blueprint: {
          name: 'Medieval_House',
          setupManifest: overrides.setupManifest || [],
          setupState: overrides.setupState || null,
        },
      },
    }],
    ...overrides,
  };
}

test('emergency stop and disabled builds take precedence and expose clear controls', () => {
  const emergency = buildOperatorStatus({ emergencyStopped: true, project: sampleProject() });
  assert.equal(emergency.state, 'emergency_stopped');
  assert.equal(emergency.controls.canResetEmergency, true);
  assert.equal(emergency.controls.canResume, false);
  assert.match(emergency.nextAction, /\/resetkill/);

  const disabled = buildOperatorStatus({ buildsTerminated: true, project: sampleProject() });
  assert.equal(disabled.state, 'builds_disabled');
  assert.equal(disabled.controls.canEnableBuilds, true);
  assert.equal(disabled.controls.canResume, false);
  assert.match(disabled.nextAction, /\/builds enable/);
});

test('running team build shows progress counts and unloaded chunks stay unknown verification', () => {
  const status = buildOperatorStatus({
    task: {
      status: 'running',
      instruction: 'build medieval house',
      progress: {
        projectId: 'proj-123',
        projectWorldVerification: { complete: false, geometryComplete: false, verifiedCount: 5788, targetCount: 6208, missingCount: 420, unloadedCount: 0 },
      },
    },
    project: sampleProject(),
    teamStatus: { mode: 'running' },
  });
  assert.equal(status.state, 'running');
  assert.equal(status.verification, 'incomplete');
  assert.match(status.headline, /5788\/6208 verified/);
  assert.match(status.headline, /team mode active/);
  assert.equal(status.controls.canStop, true);

  const unloaded = buildOperatorStatus({
    task: {
      status: 'paused',
      progress: {
        projectWorldVerification: { complete: false, geometryComplete: false, verifiedCount: 100, targetCount: 200, missingCount: 100, unloadedCount: 40 },
      },
    },
    project: sampleProject(),
  });
  assert.equal(unloaded.verification, 'unknown');
  assert.match(unloaded.headline, /40 unloaded/);
});

test('blocked build translates diagnostics into plain language and dependency info', () => {
  const status = buildOperatorStatus({
    task: {
      status: 'failed',
      progress: {
        projectId: 'proj-123',
        projectWorldVerification: { complete: false, geometryComplete: false, verifiedCount: 10, targetCount: 12, missingCount: 2, unloadedCount: 0 },
        lastDiagnostic: {
          category: 'dependency',
          code: 'FIXTURE_SUPPORT_MISSING',
          block: 'wheat',
          position: { x: 39, y: 86, z: 42 },
          dependency: { kind: 'substrate', position: { x: 39, y: 85, z: 42 }, baseBlocks: ['farmland'] },
        },
      },
    },
    project: sampleProject(),
  });
  assert.equal(status.state, 'blocked');
  assert.match(status.blocker.summary, /wheat at \(39, 86, 42\): A supporting block/);
  assert.match(status.blocker.dependency, /substrate at \(39, 85, 42\) \(farmland\)/);
  assert.match(status.nextAction, /\/resume proj-123/);

  const lines = formatOperatorStatusLines(status);
  assert.equal(lines.length, 5);
  assert.ok(lines.some((l) => l.includes('Waiting on:')));
});

test('geometry-complete setup states distinguish pending setup from functional testing', () => {
  const pending = buildOperatorStatus({
    task: {
      status: 'paused',
      progress: {
        projectWorldVerification: { complete: false, geometryComplete: true, verifiedCount: 20, targetCount: 20, missingCount: 0, unloadedCount: 0 },
        schematicSetup: { pendingCount: 3 },
      },
    },
    project: sampleProject({ setupManifest: [{ status: 'pending' }, { status: 'pending' }, { status: 'pending' }] }),
  });
  assert.equal(pending.state, 'setup_required');
  assert.equal(pending.verification, 'geometry_only');
  assert.match(pending.headline, /3 setup item\(s\) remaining/);

  const ready = buildOperatorStatus({
    task: {
      status: 'paused',
      progress: {
        projectWorldVerification: { complete: false, geometryComplete: true, verifiedCount: 20, targetCount: 20, missingCount: 0, unloadedCount: 0 },
        schematicSetup: { pendingCount: 0 },
      },
    },
    project: sampleProject({ setupState: { setupComplete: true, functionalVerified: false } }),
  });
  assert.equal(ready.state, 'ready_for_functional_test');
  assert.match(ready.nextAction, /in-game/);
});

test('idle state without project directs user cleanly', () => {
  const idle = buildOperatorStatus({});
  assert.equal(idle.state, 'idle');
  assert.equal(idle.verification, 'unknown');
  assert.equal(idle.controls.canResume, false);
  assert.match(idle.nextAction, /\/projects/);
});
