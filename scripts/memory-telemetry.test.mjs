import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { memoryTelemetry, reportSaveProfile, reportSaveRetention } from './memory-telemetry.mjs';

function report(t, profile) {
  const log = t.mock.method(console, 'log', () => {});
  reportSaveProfile('indexed', 1, [
    ['png-layer', 10.5, 15],
    ['png-mask', 15, 15.8],
    ['json-blob', 15.8, 20.5],
  ], profile);
  return log.mock.calls.map(call => call.arguments.join(' '));
}

test('only count finite samples whose entire read fits within one Save phase', t => {
  const lines = report(t, {
    samples: [
      { started: 10, ended: 10, bytes: 100 },
      { started: 11, ended: 12, bytes: 20 },
      { started: 14, ended: 14, bytes: 30 },
      { started: 14, ended: 15, bytes: 200 },
      { started: 15, ended: 15, bytes: 300 },
      { started: 16, ended: 16, bytes: NaN },
      { started: 17, ended: 19, bytes: 40 },
      { started: 20, ended: 20, bytes: 400 },
    ],
    dropped: 2,
  });
  assert.match(lines[0], /png-layer .*anon_samples=2 sampled_anon_bytes=30$/);
  assert.match(lines[1], /png-mask .*anon_samples=0 sampled_anon_bytes=unavailable$/);
  assert.match(lines[2], /json-blob .*anon_samples=1 sampled_anon_bytes=40$/);
  assert.match(lines[3], /missed_subintervals=1 dropped_samples=2$/);
});

test('timing without memory counters reports unavailable measurements', t => {
  const memory = memoryTelemetry('indexed', false);
  memory.startProfile();
  memory.phase('save-1');
  memory.stop();
  const lines = report(t, memory.finishProfile());
  assert.match(lines[0], /elapsed_ms=4.50 anon_samples=unavailable sampled_anon_bytes=unavailable$/);
  assert.match(lines[3], /missed_subintervals=unavailable dropped_samples=unavailable$/);
});

test('retention reports overlapping counters separately and preserves unavailable values', t => {
  const log = t.mock.method(console, 'log', () => {});
  reportSaveRetention('indexed', { anonymousBytes: 100, backingStorageSize: 50 },
    { anonymousBytes: 140, backingStorageSize: 30 });
  reportSaveRetention('indexed', { anonymousBytes: NaN, backingStorageSize: 50 },
    { anonymousBytes: 140, backingStorageSize: undefined });
  const lines = log.mock.calls.map(call => call.arguments.join(' '));
  assert.equal(lines[0], 'indexed save-retention cgroup_anon_bytes undo_draw=100 save_verified=140 delta=40');
  assert.equal(lines[1], 'indexed save-retention reader_backing_bytes undo_draw=50 save_verified=30 delta=-20');
  assert.match(lines[2], /undo_draw=unavailable save_verified=140 delta=unavailable$/);
  assert.match(lines[3], /undo_draw=50 save_verified=unavailable delta=unavailable$/);
});

test('save retention requires memory, history and paint and rejects other profiling', () => {
  const base = ['--save-retention', '--memory', '--history', '--paint'];
  const invalid = [
    ...['--memory', '--history', '--paint'].map(flag => base.filter(value => value !== flag)),
    ...['--heap', '--profile-save', '--profile-switch', '--retry-redo'].map(flag => [...base, flag]),
  ];
  for (const flags of invalid) {
    const result = spawnSync(process.execPath, [fileURLToPath(new URL('./recovery-chooser.mjs', import.meta.url)), ...flags], { encoding: 'utf8' });
    assert.notEqual(result.status, 0, flags.join(' '));
    assert.match(result.stderr, /AssertionError/);
  }
});
