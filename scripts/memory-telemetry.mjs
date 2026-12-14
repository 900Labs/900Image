import { readFileSync } from 'node:fs';

// Sample only an isolated cgroup v2 root, as used in the constrained runs.
// The kernel peak includes file caches and all earlier phases of this run.
export function memoryTelemetry(runMode, memoryEnabled) {
  const disabled = { phase() {}, stop() {} };
  if (!memoryEnabled) return disabled;
  const read = (name, pattern) => {
    try {
      const value = readFileSync('/sys/fs/cgroup/memory.' + name, 'utf8');
      return Number(pattern ? value.match(pattern)?.[1] : value);
    } catch { return NaN; }
  };
  const kills = () => read('events', /^oom_kill (\d+)$/m);
  let label, timer, startKills, peakAnon;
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
    const bytes = read('stat', /^anon (\d+)$/m);
    peakAnon = Math.max(peakAnon, bytes);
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
    phase(next) {
      stop();
      label = next;
      peakAnon = 0;
      sample();
      timer = setInterval(sample, 25);
      timer.unref();
    },
    stop,
  };
}
