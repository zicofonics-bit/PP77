// @vitest-environment jsdom
import os from 'node:os';
import { describe, expect, it, vi } from 'vitest';
import {
  computeLevelMatchGainDb,
  createDefaultMixdownExportConfig,
  DEFAULT_MIXDOWN_STORAGE_PREFERENCES,
  encodeMasterAudioForExport,
  encodeMixdownWavSync,
  exportMixdownFromMaster,
  measureStereoAudioMetrics,
  measureStereoAudioMetricsCooperative,
  MixdownAudioMetrics,
  MixdownStoragePreferences,
} from '../../session/MixdownExporter';
import { AudioEngine } from '../../engine/AudioEngine';

/**
 * Copia exacta de la implementación previa (pre-Optimización 13) con kSumSq + prefix
 * de longitud O(N_samples), usada exclusivamente como referencia numérica y de memoria.
 */
function measureStereoAudioMetricsLegacyRef(
  left: Float32Array,
  right: Float32Array,
  sampleRate: number
): { metrics: MixdownAudioMetrics; peakWhileAlive: NodeJS.MemoryUsage } {
  const n = Math.min(left.length, right.length);
  const durationSeconds = n / Math.max(1, sampleRate);
  if (n === 0) {
    return {
      metrics: {
        peakLinear: 0,
        peakDbfs: -Infinity,
        rmsDbfs: -Infinity,
        integratedLufs: -70,
        clippedSamples: 0,
        hasClipping: false,
        durationSeconds: 0,
        sampleCount: 0,
      },
      peakWhileAlive: process.memoryUsage(),
    };
  }

  let peakLinear = 0;
  let sumSq = 0;
  let clippedSamples = 0;
  for (let i = 0; i < n; i++) {
    const aL = Math.abs(left[i]);
    const aR = Math.abs(right[i]);
    if (aL > peakLinear) peakLinear = aL;
    if (aR > peakLinear) peakLinear = aR;
    if (aL >= 0.9999) clippedSamples++;
    if (aR >= 0.9999) clippedSamples++;
    sumSq += left[i] * left[i] + right[i] * right[i];
  }
  const peakDbfs = peakLinear > 1e-10 ? 20 * Math.log10(peakLinear) : -120;
  const rms = Math.sqrt(sumSq / (2 * n));
  const rmsDbfs = rms > 1e-10 ? 20 * Math.log10(rms) : -120;

  const sr = Math.max(8000, sampleRate);
  const db = 3.999843853973347;
  const f0 = 1681.974450955533;
  const Q = 0.7071752369554196;
  const K = Math.tan((Math.PI * f0) / sr);
  const Vh = Math.pow(10, db / 20);
  const Vb = Math.pow(Vh, 0.4996667741545416);
  const a0 = 1 + K / Q + K * K;
  const c1 = {
    b0: (Vh + (Vb * K) / Q + K * K) / a0,
    b1: (2 * (K * K - Vh)) / a0,
    b2: (Vh - (Vb * K) / Q + K * K) / a0,
    a1: (2 * (K * K - 1)) / a0,
    a2: (1 - K / Q + K * K) / a0,
  };
  const f1 = 38.13547087602444;
  const Q1 = 0.5003270373238773;
  const K1 = Math.tan((Math.PI * f1) / sr);
  const a0_2 = 1 + K1 / Q1 + K1 * K1;
  const c2 = {
    b0: 1 / a0_2,
    b1: -2 / a0_2,
    b2: 1 / a0_2,
    a1: (2 * (K1 * K1 - 1)) / a0_2,
    a2: (1 - K1 / Q1 + K1 * K1) / a0_2,
  };

  const kSumSq = new Float64Array(n);
  for (const src of [left, right]) {
    let x1a = 0, x2a = 0, y1a = 0, y2a = 0;
    let x1b = 0, x2b = 0, y1b = 0, y2b = 0;
    for (let i = 0; i < n; i++) {
      const x = src[i];
      const yA = c1.b0 * x + c1.b1 * x1a + c1.b2 * x2a - c1.a1 * y1a - c1.a2 * y2a;
      x2a = x1a; x1a = x; y2a = y1a; y1a = yA;
      const yB = c2.b0 * yA + c2.b1 * x1b + c2.b2 * x2b - c2.a1 * y1b - c2.a2 * y2b;
      x2b = x1b; x1b = yA; y2b = y1b; y1b = yB;
      kSumSq[i] += yB * yB;
    }
  }

  const blockSamples = Math.max(1, Math.round(0.4 * sampleRate));
  const hopSamples = Math.max(1, Math.round(0.1 * sampleRate));
  let peakWhileAlive = process.memoryUsage();
  const blockMeanPowers: number[] = [];
  if (n < blockSamples) {
    let total = 0;
    for (let i = 0; i < n; i++) total += kSumSq[i];
    blockMeanPowers.push(total / n);
    peakWhileAlive = process.memoryUsage();
  } else {
    const prefix = new Float64Array(n + 1);
    for (let i = 0; i < n; i++) prefix[i + 1] = prefix[i] + kSumSq[i];
    peakWhileAlive = process.memoryUsage();
    if (kSumSq[0] + prefix[0] === Number.NEGATIVE_INFINITY) blockMeanPowers.push(0);
    for (let start = 0; start + blockSamples <= n; start += hopSamples) {
      blockMeanPowers.push((prefix[start + blockSamples] - prefix[start]) / blockSamples);
    }
  }

  const absThreshold = Math.pow(10, (-70 + 0.691) / 10);
  const aboveAbs = blockMeanPowers.filter((z) => z > absThreshold);
  let integratedLufs = -70;
  if (aboveAbs.length > 0) {
    const absMean = aboveAbs.reduce((a, b) => a + b, 0) / aboveAbs.length;
    const relThresholdDb = -0.691 + 10 * Math.log10(absMean) - 10;
    const relThreshold = Math.pow(10, (relThresholdDb + 0.691) / 10);
    const aboveRel = aboveAbs.filter((z) => z > relThreshold);
    if (aboveRel.length > 0) {
      const finalMean = aboveRel.reduce((a, b) => a + b, 0) / aboveRel.length;
      integratedLufs = Math.max(-70, -0.691 + 10 * Math.log10(finalMean));
    }
  }

  return {
    metrics: {
      peakLinear,
      peakDbfs: Number.isFinite(peakDbfs) ? peakDbfs : -120,
      rmsDbfs: Number.isFinite(rmsDbfs) ? rmsDbfs : -120,
      integratedLufs: Number.isFinite(integratedLufs) ? integratedLufs : -70,
      clippedSamples,
      hasClipping: clippedSamples > 0,
      durationSeconds,
      sampleCount: n,
    },
    peakWhileAlive,
  };
}

function measureStereoAudioMetricsLegacyOnly(
  left: Float32Array,
  right: Float32Array,
  sampleRate: number
): MixdownAudioMetrics {
  return measureStereoAudioMetricsLegacyRef(left, right, sampleRate).metrics;
}

function assertMetricsEquivalent(
  actual: MixdownAudioMetrics,
  expected: MixdownAudioMetrics,
  lufsTol = 1e-10
): void {
  expect(actual.sampleCount).toBe(expected.sampleCount);
  expect(actual.durationSeconds).toBe(expected.durationSeconds);
  expect(actual.clippedSamples).toBe(expected.clippedSamples);
  expect(actual.hasClipping).toBe(expected.hasClipping);
  expect(actual.peakLinear).toBe(expected.peakLinear);
  expect(actual.peakDbfs).toBe(expected.peakDbfs);
  expect(actual.rmsDbfs).toBe(expected.rmsDbfs);
  expect(Math.abs(actual.integratedLufs - expected.integratedLufs)).toBeLessThanOrEqual(lufsTol);
}

function assertBinaryEqual(a: ArrayBufferLike, b: ArrayBufferLike): void {
  expect(a.byteLength).toBe(b.byteLength);
  const wordCount = Math.floor(a.byteLength / 4);
  const wa = new Uint32Array(a as ArrayBuffer, 0, wordCount);
  const wb = new Uint32Array(b as ArrayBuffer, 0, wordCount);
  for (let i = 0; i < wordCount; i++) {
    if (wa[i] !== wb[i]) throw new Error(`Binary mismatch near byte ${i * 4}`);
  }
  const ua = new Uint8Array(a as ArrayBuffer);
  const ub = new Uint8Array(b as ArrayBuffer);
  for (let i = wordCount * 4; i < ua.length; i++) {
    if (ua[i] !== ub[i]) throw new Error(`Binary mismatch at byte ${i}`);
  }
}

function makeDynamicStereo(sampleRate: number, seconds: number): { left: Float32Array; right: Float32Array } {
  const n = Math.floor(sampleRate * seconds);
  const left = new Float32Array(n);
  const right = new Float32Array(n);
  const blockLen = 4800;
  const toneL = new Float32Array(blockLen);
  const toneR = new Float32Array(blockLen);
  for (let i = 0; i < blockLen; i++) {
    toneL[i] = 0.35 * Math.sin((2 * Math.PI * 440 * i) / sampleRate);
    toneR[i] = 0.28 * Math.sin((2 * Math.PI * 660 * i) / sampleRate);
  }
  const step = Math.max(blockLen, Math.floor(n / 120));
  for (let pos = 0; pos + blockLen <= n; pos += step) {
    const scale = (pos / Math.max(1, n)) > 0.5 ? 1.0 : 0.2;
    for (let j = 0; j < blockLen; j++) {
      left[pos + j] = toneL[j] * scale;
      right[pos + j] = toneR[j] * scale;
    }
  }
  if (n > 20) {
    left[10] = 1.02;
    right[10] = -0.99995;
  }
  return { left, right };
}

describe('Optimización 13 — Reducción de memoria temporal en el análisis de mixdown', () => {
  it('mantiene equivalencia numérica exacta/sub-picodecibel con la referencia previa en silencio, picos, constante, dinámico, 44.1/48 kHz y con/sin normalización', async () => {
    const scenarios: Array<{
      name: string;
      sr: number;
      build: (sr: number) => { left: Float32Array; right: Float32Array };
    }> = [
      {
        name: 'vacío',
        sr: 48000,
        build: () => ({ left: new Float32Array(0), right: new Float32Array(0) }),
      },
      {
        name: 'corto <400ms',
        sr: 48000,
        build: (sr) => makeDynamicStereo(sr, 0.2),
      },
      {
        name: 'silencio 48k',
        sr: 48000,
        build: (sr) => ({ left: new Float32Array(sr * 3), right: new Float32Array(sr * 3) }),
      },
      {
        name: 'pico aislado + silencio posterior (sin cancelación catastrófica)',
        sr: 48000,
        build: (sr) => {
          const left = new Float32Array(sr * 6);
          const right = new Float32Array(sr * 6);
          left[1000] = 0.99999;
          right[1000] = -0.95;
          left[1001] = -0.8;
          right[1002] = 0.7;
          return { left, right };
        },
      },
      {
        name: 'señal constante DC',
        sr: 44100,
        build: (sr) => ({
          left: new Float32Array(sr * 2).fill(0.25),
          right: new Float32Array(sr * 2).fill(-0.125),
        }),
      },
      {
        name: 'material dinámico 44.1 kHz',
        sr: 44100,
        build: (sr) => makeDynamicStereo(sr, 4),
      },
      {
        name: 'material dinámico 48 kHz',
        sr: 48000,
        build: (sr) => makeDynamicStereo(sr, 4),
      },
      {
        name: 'frecuencia no múltiplo de 10 Hz (ring fallback)',
        sr: 22051,
        build: (sr) => makeDynamicStereo(sr, 2.5),
      },
    ];

    let maxLufsDelta = 0;
    for (const sc of scenarios) {
      const { left, right } = sc.build(sc.sr);
      const legacy = measureStereoAudioMetricsLegacyOnly(left, right, sc.sr);
      const syncNew = measureStereoAudioMetrics(left, right, sc.sr);
      const coopNew = await measureStereoAudioMetricsCooperative(left, right, sc.sr, {
        blockSamples: 4096,
        budgetMs: 0.01,
      });

      assertMetricsEquivalent(syncNew, legacy, 1e-11);
      assertMetricsEquivalent(coopNew, syncNew, 0);
      const delta = Math.abs(syncNew.integratedLufs - legacy.integratedLufs);
      if (delta > maxLufsDelta) maxLufsDelta = delta;

      if (sc.sr === 44100 || sc.sr === 48000) {
        if (left.length > 0) {
          const gainLegacyDb = computeLevelMatchGainDb(legacy.integratedLufs, -14);
          const gainNewDb = computeLevelMatchGainDb(coopNew.integratedLufs, -14);
          expect(Math.abs(gainNewDb - gainLegacyDb)).toBeLessThan(1e-11);

          const cfg = createDefaultMixdownExportConfig({
            projectName: 'Opt13_Parity',
            mixName: sc.name,
            sampleRate: sc.sr as 44100 | 48000,
          });
          cfg.metadata.exportDateIso = '2026-12-16T13:00:00.000Z';

          const linGain = Math.pow(10, gainNewDb / 20);
          const normL = left.map((v) => Math.max(-1, Math.min(1, v * linGain)));
          const normR = right.map((v) => Math.max(-1, Math.min(1, v * linGain)));

          for (const [lBuf, rBuf] of [
            [left, right],
            [normL, normR],
          ]) {
            const syncWav = encodeMixdownWavSync(lBuf, rBuf, sc.sr as 44100 | 48000, cfg);
            const encoded = await encodeMasterAudioForExport(lBuf, rBuf, sc.sr, cfg, {
              blockSamples: 8192,
              budgetMs: 0.01,
            });
            assertBinaryEqual(syncWav, encoded.bytes.buffer);
          }
        }
      }
    }
    console.info('[OPT13_MAX_LUFS_DELTA]', JSON.stringify({ maxLufsDelta }));
  }, 30_000);

  it('no asigna buffers proporcionales al total de muestras (Float64Array O(N_samples) eliminados)', async () => {
    const sr = 48000;
    const { left, right } = makeDynamicStereo(sr, 120);
    const OriginalFloat64Array = globalThis.Float64Array;
    const allocatedLengths: number[] = [];

    const PatchedFloat64Array = new Proxy(OriginalFloat64Array, {
      construct(target, argArray, newTarget) {
        if (typeof argArray[0] === 'number') {
          allocatedLengths.push(argArray[0]);
        }
        return Reflect.construct(target, argArray, newTarget);
      },
    });
    globalThis.Float64Array = PatchedFloat64Array;

    try {
      const m = measureStereoAudioMetrics(left, right, sr);
      expect(m.sampleCount).toBe(left.length);
    } finally {
      globalThis.Float64Array = OriginalFloat64Array;
    }

    const maxAllocatedElements = allocatedLengths.reduce((m, v) => Math.max(m, v), 0);
    expect(maxAllocatedElements).toBeLessThanOrEqual(4096);
    console.info(
      '[OPT13_FLOAT64_ALLOCATIONS_2M]',
      JSON.stringify({ allocations: allocatedLengths, maxAllocatedElements })
    );
  });

  const runDurationBench = async (
    minutes: number,
    includeLegacy: boolean,
    includeFullExport: boolean
  ) => {
    const sr = 48000 as const;
    let pair: { left: Float32Array; right: Float32Array } | null = makeDynamicStereo(
      sr,
      minutes * 60
    );
    const frames = pair.left.length;

    const memBeforeNew = process.memoryUsage();
    let peakRssNew = memBeforeNew.rss;
    let peakHeapNew = memBeforeNew.heapUsed;
    let peakAbNew = memBeforeNew.arrayBuffers;
    const sampleMem = () => {
      const m = process.memoryUsage();
      if (m.rss > peakRssNew) peakRssNew = m.rss;
      if (m.heapUsed > peakHeapNew) peakHeapNew = m.heapUsed;
      if (m.arrayBuffers > peakAbNew) peakAbNew = m.arrayBuffers;
    };

    let blocksProcessed = 0;
    let yieldCount = 0;
    let maxSliceMs = 0;
    let lastTick = performance.now();
    let maxLagMs = 0;
    const timer = setInterval(() => {
      const now = performance.now();
      const lag = now - lastTick;
      if (lag > maxLagMs) maxLagMs = lag;
      lastTick = now;
    }, 1);

    const t0 = performance.now();
    const metricsNew = await measureStereoAudioMetricsCooperative(pair.left, pair.right, sr, {
      blockSamples: 65_536,
      budgetMs: 5,
      onBlockProcessed: ({ yielded, sliceElapsedMs }) => {
        blocksProcessed += 1;
        if (sliceElapsedMs > maxSliceMs) maxSliceMs = sliceElapsedMs;
        if (yielded) {
          yieldCount += 1;
          sampleMem();
        }
      },
    });
    const analysisMs = performance.now() - t0;
    clearInterval(timer);
    sampleMem();

    let legacyStats: {
      rssMB: number;
      heapUsedMB: number;
      arrayBuffersDeltaMB: number;
      ms: number;
      lufs: number;
    } | null = null;
    if (includeLegacy) {
      const abBefore = process.memoryUsage().arrayBuffers;
      const tl0 = performance.now();
      const { metrics: ref, peakWhileAlive } = measureStereoAudioMetricsLegacyRef(
        pair.left,
        pair.right,
        sr
      );
      const ms = performance.now() - tl0;
      legacyStats = {
        rssMB: Number((peakWhileAlive.rss / (1024 * 1024)).toFixed(1)),
        heapUsedMB: Number((peakWhileAlive.heapUsed / (1024 * 1024)).toFixed(1)),
        arrayBuffersDeltaMB: Number(
          ((peakWhileAlive.arrayBuffers - abBefore) / (1024 * 1024)).toFixed(2)
        ),
        ms: Number(ms.toFixed(2)),
        lufs: ref.integratedLufs,
      };
      expect(Math.abs(metricsNew.integratedLufs - ref.integratedLufs)).toBeLessThan(1e-10);
    }

    let exportWavBytes = 0;
    let exportMs = 0;
    let exportPeakRssMB = 0;
    if (includeFullExport) {
      const cfg = createDefaultMixdownExportConfig({
        projectName: `Opt13_${minutes}m`,
        mixName: `Master_${minutes}m`,
        sampleRate: sr,
      });
      cfg.metadata.exportDateIso = '2026-12-16T13:00:00.000Z';
      const te0 = performance.now();
      const exp = await encodeMasterAudioForExport(pair.left, pair.right, sr, cfg, {
        blockSamples: 65_536,
        budgetMs: 5,
      });
      exportMs = Number((performance.now() - te0).toFixed(2));
      exportWavBytes = exp.bytes.byteLength;
      exportPeakRssMB = Number((process.memoryUsage().rss / (1024 * 1024)).toFixed(1));
      expect(exp.metrics.sampleCount).toBe(frames);
      expect(Math.abs(exp.metrics.integratedLufs - metricsNew.integratedLufs)).toBeLessThan(1e-12);
    }

    pair = null;
    return {
      minutes,
      frames,
      newAnalysisStats: {
        rssMB: Number((peakRssNew / (1024 * 1024)).toFixed(1)),
        heapUsedMB: Number((peakHeapNew / (1024 * 1024)).toFixed(1)),
        arrayBuffersDeltaMB: Number(
          ((peakAbNew - memBeforeNew.arrayBuffers) / (1024 * 1024)).toFixed(2)
        ),
        ms: Number(analysisMs.toFixed(2)),
        blocksProcessed,
        yieldCount,
        maxSliceMs: Number(maxSliceMs.toFixed(2)),
        maxLagMs: Number(maxLagMs.toFixed(2)),
      },
      legacyStats,
      exportWavBytes,
      exportMs,
      exportPeakRssMB,
    };
  };

  it('compara memoria antes/después y tiempos en mixdown estéreo de 10 minutos @ 48 kHz', async () => {
    const r10 = await runDurationBench(10, true, true);
    console.info('[OPT13_BENCH_10M]', JSON.stringify(r10));
    expect(r10.newAnalysisStats.blocksProcessed).toBeGreaterThan(100);
    expect(r10.newAnalysisStats.yieldCount).toBeGreaterThan(0);
    expect(r10.newAnalysisStats.arrayBuffersDeltaMB).toBeLessThan(1.0);
    if (r10.legacyStats) {
      expect(r10.legacyStats.arrayBuffersDeltaMB).toBeGreaterThan(400);
    }
  }, 120_000);

  it('ejecuta análisis cooperativo y exportación end-to-end en mixdown estéreo de 30 minutos @ 48 kHz', async () => {
    const r30 = await runDurationBench(30, false, true);
    console.info('[OPT13_BENCH_30M]', JSON.stringify(r30));
    expect(r30.newAnalysisStats.blocksProcessed).toBeGreaterThan(100);
    expect(r30.newAnalysisStats.yieldCount).toBeGreaterThan(0);
    expect(r30.newAnalysisStats.arrayBuffersDeltaMB).toBeLessThan(1.5);
    expect(r30.exportWavBytes).toBe(86_400_000 * 6 + 1240);
  }, 180_000);

  it('ejecuta análisis cooperativo de 60 minutos @ 48 kHz cuando la RAM libre del worker lo permite', async () => {
    const freeMemMB = os.freemem() / (1024 * 1024);
    if (freeMemMB < 2000) {
      console.info('[OPT13_BENCH_60M_SKIPPED]', JSON.stringify({ freeMemMB }));
      return;
    }
    const r60 = await runDurationBench(60, false, false);
    console.info('[OPT13_BENCH_60M]', JSON.stringify({ freeMemMB, ...r60 }));
    expect(r60.newAnalysisStats.blocksProcessed).toBeGreaterThan(100);
    expect(r60.newAnalysisStats.yieldCount).toBeGreaterThan(0);
    expect(r60.newAnalysisStats.arrayBuffersDeltaMB).toBeLessThan(1.5);
  }, 240_000);

  it('permite cancelación durante el análisis cooperativo sin iniciar WAV ni escribir archivos, y mantiene STOP responsivo', async () => {
    const sr = 48000;
    const { left, right } = makeDynamicStereo(sr, 60);
    const cfg = createDefaultMixdownExportConfig({
      projectName: 'Opt13_Cancel_Analysis',
      mixName: 'Master_Cancel',
      sampleRate: sr,
    });

    const getFileHandleSpy = vi.fn();
    const prefs: MixdownStoragePreferences = {
      ...DEFAULT_MIXDOWN_STORAGE_PREFERENCES,
      directoryHandle: {
        name: 'Mixdowns',
        getDirectoryHandle: async () => prefs.directoryHandle!,
        getFileHandle: getFileHandleSpy,
      } as unknown as FileSystemDirectoryHandle,
      exportedFilesIndex: [],
    };

    const ac = new AbortController();
    let analysisBlocks = 0;
    let wavBlocks = 0;

    const cancelled = await exportMixdownFromMaster(left, right, sr, cfg, prefs, {
      mixVersionId: 'mix-cancel-analysis',
      filenameBase: 'Cancel_During_Analysis',
      allowOverwrite: true,
      triggerDownload: false,
      signal: ac.signal,
      blockSamples: 65_536,
      budgetMs: 0.01,
      onAnalysisBlockProcessed: ({ blockIndex }) => {
        analysisBlocks = blockIndex + 1;
        if (blockIndex === 2) ac.abort();
      },
      onWavBlockProcessed: () => {
        wavBlocks += 1;
      },
    });

    expect(analysisBlocks).toBe(3);
    expect(wavBlocks).toBe(0);
    expect(cancelled.cancelled).toBe(true);
    expect(cancelled.receipt.status).toBe('error');
    expect(cancelled.receipt.metrics.sampleCount).toBe(left.length);
    expect(cancelled.blob).toBeNull();
    expect(cancelled.bytes).toBeNull();
    expect(getFileHandleSpy).not.toHaveBeenCalled();

    const makeMockNode = () => ({ connect: () => {}, disconnect: () => {} });
    const engine = new AudioEngine(undefined, {
      machineId: 'tascam-244',
      createAudioContext: () =>
        ({
          sampleRate: sr,
          currentTime: 0,
          state: 'running' as AudioContextState,
          destination: makeMockNode(),
          resume: async () => {},
          close: async () => {},
          createChannelMerger: () => ({ ...makeMockNode(), channelInterpretation: 'discrete' }),
          createGain: () => ({
            ...makeMockNode(),
            channelCount: 1,
            channelCountMode: 'explicit',
            channelInterpretation: 'discrete',
          }),
          createScriptProcessor: () => ({ ...makeMockNode(), onaudioprocess: null }),
        }) as unknown as AudioContext,
    });
    await engine.createNewProjectSession({
      name: 'Opt13_Stop_During_Analysis',
      machineId: 'tascam-244',
      sampleRate: sr,
      seedDemo: false,
    });
    await engine.play();
    expect(engine.isTransportActiveOrRecording()).toBe(true);

    let maxStopLatencyMs = 0;
    let ticks = 0;
    const timer = setInterval(() => {
      ticks += 1;
      const t0 = performance.now();
      engine.stop();
      const dt = performance.now() - t0;
      if (dt > maxStopLatencyMs) maxStopLatencyMs = dt;
    }, 1);

    const okRes = await exportMixdownFromMaster(
      left,
      right,
      sr,
      cfg,
      { ...DEFAULT_MIXDOWN_STORAGE_PREFERENCES },
      {
        mixVersionId: 'mix-stop-analysis',
        filenameBase: 'Stop_Analysis',
        allowOverwrite: true,
        triggerDownload: false,
        blockSamples: 65_536,
        budgetMs: 0.5,
      }
    );
    clearInterval(timer);

    expect(engine.isTransportActiveOrRecording()).toBe(false);
    expect(ticks).toBeGreaterThan(0);
    expect(maxStopLatencyMs).toBeLessThan(20);
    expect(okRes.receipt.status).toBe('ok');
    await engine.dispose();
  }, 30_000);
});
