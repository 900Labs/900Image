import assert from 'node:assert/strict';
import test from 'node:test';
import { memoryTelemetry, reportSaveProfile } from './memory-telemetry.mjs';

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
