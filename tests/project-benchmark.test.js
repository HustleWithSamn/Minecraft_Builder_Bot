'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { summarize, geometrySignature, main } = require('../scripts/benchmark-project');
test('benchmark measures observed gains, preserving unknown measurements', () => {
  const report = { startedAt: '2026-01-01T00:00:00Z', finishedAt: '2026-01-01T00:01:00Z',
    before: { verifiedCount: 10 }, after: { verifiedCount: 16 },
    batches: [{ timings: { navigationMs: 300 }, errorCode: 'BUILD_ACCESS_BLOCKED' }], team: [{ participants: ['Xyaa', 'Xyaa_B3'] }] };
  assert.equal(summarize(report).verifiedBlocksPerMinute, 6);
  assert.equal(summarize(report).navigationMeasuredBatches, 1);
  assert.equal(summarize({ ...report, before: {} }).verifiedGain, null);
  assert.equal(summarize({ ...report, before: {verifiedCount:10,unloadedCount:1} }).verifiedGain, null,
    'Receiving more chunks must not be counted as placement progress');
});
test('benchmark source identity excludes status changes but detects moved geometry', () => {
  const project = { components: [{ kind: 'schematic', data: { origin: { x: 25, y: 85, z: 2 },
    blueprint: { blocks: [{ dx: 0, dy: 0, dz: 0, block: 'stone', properties: {} }] } } }] };
  const initial = geometrySignature(project);
  project.components[0].complete = true;
  assert.equal(geometrySignature(project), initial);
  project.components[0].data.origin.x++;
  assert.notEqual(geometrySignature(project), initial);
});
test('live benchmark refuses implicit projects and invalid time limits before connecting', async () => {
  await assert.rejects(main([]), /Specify --project/);
  await assert.rejects(main(['--project', 'test', '--seconds', 'Infinity']), /seconds/);
});
test('saved clearing recognizes native flight-route failures without relaxing protection failures', () => {
  const { isClearReachFailure } = require('../src/planning/project-runner');
  assert.equal(isClearReachFailure({ reason: 'No loaded collision-free flight route; move closer or clear access.' }), true);
  assert.equal(isClearReachFailure({ reason: 'Protected container; breaking denied.' }), false);
  assert.equal(isClearReachFailure({ reason: 'Server refused to break stone.' }), false);
});

test('benchmark summarizes worker utilization and temporary supports, keeping missing metrics null', () => {
  const empty = summarize({ startedAt: '2026-01-01T00:00:00Z', finishedAt: '2026-01-01T00:01:00Z',
    before: { verifiedCount: 0 }, after: { verifiedCount: 0 }, batches: [], team: [] });
  assert.equal(empty.workerUtilization, null);
  assert.equal(empty.temporarySupports, null);

  const report = {
    startedAt: '2026-01-01T00:00:00Z',
    finishedAt: '2026-01-01T00:01:00Z',
    before: { verifiedCount: 0 },
    after: { verifiedCount: 10 },
    batches: [
      { timings: { navigationMs: 1200 }, temporarySupports: { attempts: 3, leftover: 1, hatchesOpened: 2 } },
      { team: { temporarySupports: { attempts: 2, leftover: 0, hatchesOpened: 0 } } },
    ],
    team: [
      { elapsedMs: 10000, participants: ['Xyaa', 'Xyaa_B1'], workerUtilization: {
        Xyaa: { busyMs: 8000, jobs: 2, placed: 6, navigationMs: 500, placementMs: 1000, navigationFailures: 1 },
        Xyaa_B1: { busyMs: 5000, jobs: 1, placed: 4, navigationMs: null, placementMs: null, navigationFailures: null },
      } },
    ],
  };
  const summary = summarize(report);
  assert.deepEqual(summary.temporarySupports, { attempts: 5, leftover: 1, hatchesOpened: 2, measuredBatches: 2 });
  assert.deepEqual(summary.workerUtilization.Xyaa, {
    busyMs: 8000, jobs: 2, placed: 6, navigationMs: 500, placementMs: 1000, navigationFailures: 1,
    totalBatchElapsedMs: 10000, utilization: 0.8,
  });
  assert.equal(summary.workerUtilization.Xyaa_B1.utilization, 0.5);
  assert.equal(summary.workerUtilization.Xyaa_B1.navigationMs, null);
});
