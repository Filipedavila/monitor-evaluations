import { monitorEventLoopDelay } from 'node:perf_hooks';
import process from 'node:process';
import { env } from './config/env';

function startProfiler(): void {
  // libuv event loop monitor (10ms sampling)
  const elMonitor = monitorEventLoopDelay({ resolution: 10 });
  elMonitor.enable();

  // Initial snapshots for deltas
  let lastCpu = process.cpuUsage();
  let lastHr = process.hrtime();

  const INTERVAL_MS = 5000;

  const intervalTimer = setInterval(() => {
    // CPU and wall-clock deltas
    const cpuDiff = process.cpuUsage(lastCpu);
    const hrDiff = process.hrtime(lastHr);

    lastCpu = process.cpuUsage();
    lastHr = process.hrtime();

    // Normalize to microseconds
    const elapsedMicros = hrDiff[0] * 1_000_000 + hrDiff[1] / 1_000;
    const cpuMicros = cpuDiff.user + cpuDiff.system;

    // CPU % normalized to 1 core
    const cpuPercent = elapsedMicros > 0 ? (cpuMicros / elapsedMicros) * 100 : 0;

    // ns -> ms
    const p50 = (elMonitor.percentile(50) / 1_000_000).toFixed(2);
    const p95 = (elMonitor.percentile(95) / 1_000_000).toFixed(2);
    const p99 = (elMonitor.percentile(99) / 1_000_000).toFixed(2);
    const max = (elMonitor.max / 1_000_000).toFixed(2);

    // Heap memory
    const mem = process.memoryUsage();
    const heapUsedMb = (mem.heapUsed / 1024 / 1024).toFixed(1);
    const heapTotalMb = (mem.heapTotal / 1024 / 1024).toFixed(1);

    // Readable timestamp
    const timestamp = new Date().toISOString().substring(11, 19);

    console.log(`\n[${timestamp}] --- HEALTH CHECK (Últimos 5s) ---`);
    console.table([
      {
        'CPU (%)': `${cpuPercent.toFixed(1)}%`,
        'EL Lag p50': `${p50} ms`,
        'EL Lag p95': `${p95} ms`,
        'EL Lag p99': `${p99} ms`,
        'EL Lag Max': `${max} ms`,
        'Heap Memory': `${heapUsedMb} / ${heapTotalMb} MB`,
      },
    ]);

    // Reset histogram window
    elMonitor.reset();
  }, INTERVAL_MS);

  // Don't keep the process alive
  intervalTimer.unref();
}

if (env.NODE_ENV === 'development') startProfiler();
