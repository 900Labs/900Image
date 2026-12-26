import { readFileSync } from 'node:fs';

const sampleIntervalMs = 25;
const profileIntervalMs = 5;
// Cover 100 seconds at the profiling cadence while bounding storage even if
// a download stalls. Keep counting any observations that cannot be stored.
const profileSampleLimit = 20_000;

// Sample only an isolated cgroup v2 root, as used in the constrained runs.
// The kernel peak includes file caches and all earlier phases of this run.
export function memoryTelemetry(runMode, memoryEnabled) {
  const disabled = { phase() {}, stop() {}, startProfile() {}, finishProfile() {}, anonymousBytes() { return NaN; } };
  if (!memoryEnabled) return disabled;
  const read = (name, pattern) => {
    try {
      const value = readFileSync('/sys/fs/cgroup/memory.' + name, 'utf8');
      return Number(pattern ? value.match(pattern)?.[1] : value);
    } catch { return NaN; }
  };
  const kills = () => read('events', /^oom_kill (\d+)$/m);
  let label, timer, startKills, peakAnon, profile;
  try {
    if (process.platform !== 'linux' || !/^0::\/$/m.test(readFileSync('/proc/self/cgroup', 'utf8'))) {
      throw new Error('incompatible cgroup');
    }
    startKills = kills();
    if (!Number.isFinite(startKills)) throw new Error('inaccessible counters');
  } catch {
    console.log(runMode, 'memory unavailable (requires an isolated Linux cgroup v2)');
    return disabled;
  }

  function sample() {
    const started = profile && Date.now();
    const bytes = read('stat', /^anon (\d+)$/m);
    peakAnon = Math.max(peakAnon, bytes);
    if (profile) {
      if (profile.samples.length < profileSampleLimit) {
        profile.samples.push({ started, ended: Date.now(), bytes });
      } else profile.dropped++;
    }
  }
  function stop() {
    if (!timer) return;
    clearInterval(timer);
    timer = undefined;
    sample();
    const total = read('peak');
    const endKills = kills();
    // A download can finish even if the kernel killed another browser process.
    if (endKills > startKills) process.exitCode = 1;
    if ([peakAnon, total, startKills, endKills].every(Number.isFinite)) {
      console.log(runMode, 'memory', label, 'sampled_anon_bytes=' + peakAnon,
        'cgroup_peak_bytes=' + total, 'oom_kill_delta=' + (endKills - startKills));
    } else console.log(runMode, 'memory', label, 'unavailable');
    startKills = endKills;
  }
  return {
    anonymousBytes() { return read('stat', /^anon (\d+)$/m); },
    phase(next) {
      stop();
      label = next;
      peakAnon = 0;
      sample();
      timer = setInterval(sample, profile ? profileIntervalMs : sampleIntervalMs);
      timer.unref();
    },
    stop,
    startProfile() {
      profile = { samples: [], dropped: 0 };
    },
    finishProfile() {
      const completed = profile;
      profile = undefined;
      return completed;
    },
  };
}

export function reportSaveProfile(runMode, label, intervals, profile) {
  let missed = 0;
  for (const [phase, start, end] of intervals) {
    // Date.now() truncates to milliseconds. Exclude samples that might overlap
    // a phase boundary, including the entire counter read in the uncertainty.
    const samples = profile?.samples.filter(({ started, ended, bytes }) =>
      Number.isFinite(bytes) && start <= started && started <= ended && ended + 1 <= end);
    if (samples?.length === 0) missed++;
    const peak = samples?.length ? Math.max(...samples.map(({ bytes }) => bytes)) : 'unavailable';
    console.log(runMode, 'save-profile', label, phase, 'elapsed_ms=' + (end - start).toFixed(2),
      'anon_samples=' + (samples?.length ?? 'unavailable'), 'sampled_anon_bytes=' + peak);
  }
  console.log(runMode, 'save-profile', label, 'missed_subintervals=' + (profile ? missed : 'unavailable'),
    'dropped_samples=' + (profile?.dropped ?? 'unavailable'));
}

const retentionCounters = [['cgroup_anon_bytes', 'anonymousBytes'], ['reader_backing_bytes', 'backingStorageSize']];

// A stalled renderer must not prevent the harness from reporting the other counter.
export async function diagnosticRead(read, timeout = 2000) {
  let timer;
  try {
    return await Promise.race([read, new Promise(resolve => { timer = setTimeout(resolve, timeout); })]);
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}

// Request each counter once per boundary without forcing browser collection.
// Record points immediately so a later timeout or crash cannot hide them.
export function saveRetentionProbe(runMode, memory, readerSession, detailed = false) {
  let previous;
  return async (phase) => {
    const anonymousBytes = memory.anonymousBytes();
    const read = readerSession.send('Runtime.getHeapUsage');
    const usage = detailed ? await diagnosticRead(read) : await read;
    const sample = { anonymousBytes, backingStorageSize: usage?.backingStorageSize };
    if (!detailed) return sample;
    const amounts = retentionCounters.map(([name, key]) =>
      name + '=' + (Number.isFinite(sample[key]) ? sample[key] : 'unavailable'));
    const difference = previous ? ['since=' + previous.phase, ...retentionCounters.map(([name, key]) => {
      const start = previous.sample[key], end = sample[key];
      return name + '_delta=' + (Number.isFinite(start) && Number.isFinite(end) ? end - start : 'unavailable');
    })] : [];
    console.log(runMode, 'save-retention-boundary', phase, ...amounts, ...difference);
    previous = { phase, sample };
    return sample;
  };
}

// These counters overlap: report each boundary and delta separately, never a sum.
export function reportSaveRetention(runMode, before, after) {
  for (const [name, key] of retentionCounters) {
    const start = before[key], end = after[key];
    const available = Number.isFinite(start) && Number.isFinite(end);
    console.log(runMode, 'save-retention', name,
      'undo_draw=' + (Number.isFinite(start) ? start : 'unavailable'),
      'save_verified=' + (Number.isFinite(end) ? end : 'unavailable'),
      'delta=' + (available ? end - start : 'unavailable'));
  }
}
