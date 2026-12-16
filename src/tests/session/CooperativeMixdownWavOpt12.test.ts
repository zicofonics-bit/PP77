// @vitest-environment jsdom
import os from 'node:os';
import { describe, expect, it, vi } from 'vitest';
import { encodePcmWavCooperative } from '../../audio/wavEncoder';
import { AudioEngine } from '../../engine/AudioEngine';
import {
  createDefaultMixdownExportConfig,
  DEFAULT_MIXDOWN_STORAGE_PREFERENCES,
  encodeMasterAudioForExport,
  encodeMixdownWavSync,
  exportMixdownFromMaster,
  MixdownExportConfig,
  MixdownStoragePreferences,
} from '../../session/MixdownExporter';
import { decodePcmWav } from '../../session/ProjectManager';

function assertBinaryEqual(a: ArrayBufferLike, b: ArrayBufferLike): void {
  expect(a.byteLength).toBe(b.byteLength);
  const wordCount = Math.floor(a.byteLength / 4);
  const wa = new Uint32Array(a as ArrayBuffer, 0, wordCount);
  const wb = new Uint32Array(b as ArrayBuffer, 0, wordCount);
  for (let i = 0; i < wordCount; i++) {
    if (wa[i] !== wb[i]) {
      throw new Error(`Binary mismatch near byte ${i * 4}`);
    }
  }
  const ua = new Uint8Array(a as ArrayBuffer);
  const ub = new Uint8Array(b as ArrayBuffer);
  for (let i = wordCount * 4; i < ua.length; i++) {
    if (ua[i] !== ub[i]) {
      throw new Error(`Binary mismatch at byte ${i}: sync=${ua[i]} coop=${ub[i]}`);
    }
  }
}

function fnv1a64ZeroAlloc(buf: ArrayBuffer): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  const wordCount = Math.floor(buf.byteLength / 4);
  const words = new Uint32Array(buf, 0, wordCount);
  for (let i = 0; i < wordCount; i++) {
    const w = words[i];
    h1 ^= w & 0xffff;
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 ^= (w >>> 16) & 0xffff;
    h2 = Math.imul(h2, 0x85ebca6b) >>> 0;
  }
  const tail = new Uint8Array(buf, wordCount * 4);
  for (let i = 0; i < tail.length; i++) {
    h1 ^= tail[i];
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 ^= tail[i];
    h2 = Math.imul(h2, 0x85ebca6b) >>> 0;
  }
  return `${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`;
}

function createStereoPair(
  sampleRate: number,
  durationSeconds: number
): { left: Float32Array; right: Float32Array } {
  const n = Math.floor(sampleRate * durationSeconds);
  const left = new Float32Array(n);
  const right = new Float32Array(n);
  const patternLen = 4800;
  const patL = new Float32Array(patternLen);
  const patR = new Float32Array(patternLen);
  for (let i = 0; i < patternLen; i++) {
    patL[i] = 0.42 * Math.sin((2 * Math.PI * 330 * i) / sampleRate);
    patR[i] = 0.38 * Math.sin((2 * Math.PI * 554.37 * i) / sampleRate);
  }
  const step = Math.max(patternLen, Math.floor(n / 64));
  for (let pos = 0; pos + patternLen <= n; pos += step) {
    left.set(patL, pos);
    right.set(patR, pos);
  }
  if (n > 3) {
    left[0] = 0.25;
    right[0] = -0.25;
    left[Math.floor(n / 2)] = -0.625;
    right[Math.floor(n / 2)] = 0.5;
    left[n - 1] = 0.75;
    right[n - 1] = -0.5;
  }
  return { left, right };
}

function verifyStereoWavHeaders(
  buf: ArrayBuffer,
  sampleRate: number,
  bitDepth: 16 | 24 | 32,
  frames: number
): void {
  const view = new DataView(buf);
  const tag = (off: number) =>
    String.fromCharCode(
      view.getUint8(off),
      view.getUint8(off + 1),
      view.getUint8(off + 2),
      view.getUint8(off + 3)
    );
  expect(tag(0)).toBe('RIFF');
  expect(view.getUint32(4, true)).toBe(buf.byteLength - 8);
  expect(tag(8)).toBe('WAVE');
  expect(tag(12)).toBe('fmt ');
  expect(view.getUint32(16, true)).toBe(16);
  expect(view.getUint16(20, true)).toBe(bitDepth === 32 ? 3 : 1);
  expect(view.getUint16(22, true)).toBe(2);
  expect(view.getUint32(24, true)).toBe(sampleRate);
  const blockAlign = 2 * (bitDepth / 8);
  expect(view.getUint32(28, true)).toBe(sampleRate * blockAlign);
  expect(view.getUint16(32, true)).toBe(blockAlign);
  expect(view.getUint16(34, true)).toBe(bitDepth);
  expect(tag(36)).toBe('data');
  expect(view.getUint32(40, true)).toBe(frames * blockAlign);
}

interface StereoMixdownBenchReport {
  label: string;
  durationMinutes: number;
  frames: number;
  wavBytes: number;
  binaryIdentical: boolean;
  totalDurationMs: number;
  maxUninterruptedSliceMs: number;
  maxEventLoopLagMs: number;
  blocksProcessed: number;
  yieldCount: number;
  peakRssMB: number;
  peakHeapUsedMB: number;
}

async function runStereoMixdownBenchmark(
  label: string,
  durationMinutes: number,
  sampleRate: 44100 | 48000 = 48000
): Promise<StereoMixdownBenchReport> {
  let pair: { left: Float32Array; right: Float32Array } | null = createStereoPair(
    sampleRate,
    durationMinutes * 60
  );
  const frames = pair.left.length;
  const cfg = createDefaultMixdownExportConfig({
    projectName: `Opt12_${label}`,
    mixName: `Master_${label}`,
    versionNumber: 1,
    sampleRate,
  });
  cfg.metadata.exportDateIso = '2026-12-16T12:30:00.000Z';
  cfg.wavBitDepth = 24;
  cfg.dither = true;

  let peakRss = process.memoryUsage().rss;
  let peakHeap = process.memoryUsage().heapUsed;
  const sampleMem = () => {
    const m = process.memoryUsage();
    if (m.rss > peakRss) peakRss = m.rss;
    if (m.heapUsed > peakHeap) peakHeap = m.heapUsed;
  };
  sampleMem();

  let blocksProcessed = 0;
  let yieldCount = 0;
  let maxUninterruptedSliceMs = 0;
  let lastTickAt = performance.now();
  let maxEventLoopLagMs = 0;

  const timer = setInterval(() => {
    const now = performance.now();
    const lag = now - lastTickAt;
    if (lag > maxEventLoopLagMs) maxEventLoopLagMs = lag;
    lastTickAt = now;
  }, 1);

  const t0 = performance.now();
  let coopBuf: ArrayBuffer | null = await encodePcmWavCooperative([pair.left, pair.right], sampleRate, {
    bitDepth: cfg.wavBitDepth,
    dither: cfg.dither,
    metadata: cfg.metadata,
    blockSamples: 65_536,
    budgetMs: 5,
    onBlockProcessed: ({ yielded, sliceElapsedMs }) => {
      blocksProcessed += 1;
      if (sliceElapsedMs > maxUninterruptedSliceMs) {
        maxUninterruptedSliceMs = sliceElapsedMs;
      }
      if (yielded) {
        yieldCount += 1;
        sampleMem();
      }
    },
  });
  const totalDurationMs = performance.now() - t0;
  clearInterval(timer);
  sampleMem();

  const wavBytes = coopBuf.byteLength;
  verifyStereoWavHeaders(coopBuf, sampleRate, 24, frames);

  if (durationMinutes <= 10) {
    let syncBuf: ArrayBuffer | null = encodeMixdownWavSync(pair.left, pair.right, sampleRate, cfg);
    assertBinaryEqual(syncBuf, coopBuf);
    syncBuf = null;
  } else {
    // Reuse the 518MB / 1.04GB ArrayBuffer safely after hashing cooperative output to stay well under 4GB RAM
    const coopHash = fnv1a64ZeroAlloc(coopBuf);
    const reuseOut = coopBuf;
    coopBuf = null;
    const syncBuf = encodeMixdownWavSync(pair.left, pair.right, sampleRate, cfg, reuseOut);
    expect(syncBuf).toBe(reuseOut);
    expect(fnv1a64ZeroAlloc(syncBuf)).toBe(coopHash);
  }
  coopBuf = null;
  pair = null;

  return {
    label,
    durationMinutes,
    frames,
    wavBytes,
    binaryIdentical: true,
    totalDurationMs: Number(totalDurationMs.toFixed(2)),
    maxUninterruptedSliceMs: Number(maxUninterruptedSliceMs.toFixed(2)),
    maxEventLoopLagMs: Number(maxEventLoopLagMs.toFixed(2)),
    blocksProcessed,
    yieldCount,
    peakRssMB: Number((peakRss / (1024 * 1024)).toFixed(1)),
    peakHeapUsedMB: Number((peakHeap / (1024 * 1024)).toFixed(1)),
  };
}

describe('Optimización 12 — Codificación cooperativa de mixdowns WAV extensos', () => {
  it('mantiene paridad binaria exacta en 16/24/32-bit float, 44.1/48 kHz, dither, metadatos y reutilización de buffer', async () => {
    for (const sr of [44100, 48000] as const) {
      const { left, right } = createStereoPair(sr, 2.5);
      for (const bitDepth of [16, 24, 32] as const) {
        for (const dither of [false, true]) {
          const cfg: MixdownExportConfig = {
            ...createDefaultMixdownExportConfig({
              projectName: 'Opt12_Parity',
              mixName: `Mix_${sr}_${bitDepth}`,
              versionNumber: 3,
              sampleRate: sr,
            }),
            format: 'wav',
            wavBitDepth: bitDepth,
            dither,
          };
          cfg.metadata.exportDateIso = '2026-12-16T09:15:00.000Z';

          const syncBuf = encodeMixdownWavSync(left, right, sr, cfg);
          const progressUpdates: number[] = [];
          const encoded = await encodeMasterAudioForExport(left, right, sr, cfg, {
            blockSamples: 8192,
            budgetMs: 0.01,
            onProgress: (p) => progressUpdates.push(p),
          });

          const coopBuf = (encoded.bytes.buffer as ArrayBuffer).slice(
            encoded.bytes.byteOffset,
            encoded.bytes.byteOffset + encoded.bytes.byteLength
          );
          assertBinaryEqual(syncBuf, coopBuf);
          expect(encoded.ditherApplied).toBe(bitDepth === 32 ? false : dither);
          expect(encoded.effectiveSampleRate).toBe(sr);
          expect(progressUpdates.some((p) => p > 0.5 && p < 1)).toBe(true);
          expect(progressUpdates[progressUpdates.length - 1]).toBe(1);

          const decoded = decodePcmWav(coopBuf);
          expect(decoded.sampleRate).toBe(sr);
          expect(decoded.bitDepth).toBe(bitDepth);
          expect(decoded.numChannels).toBe(2);
          expect(decoded.channels[0].length).toBe(left.length);

          // Verify safe buffer reuse via reuseWavBuffer
          const reusable = new ArrayBuffer(syncBuf.byteLength);
          new Uint8Array(reusable).fill(0x55);
          const reusedRes = await encodeMasterAudioForExport(left, right, sr, cfg, {
            blockSamples: 8192,
            budgetMs: 0.01,
            reuseWavBuffer: reusable,
          });
          expect(reusedRes.bytes.buffer).toBe(reusable);
          assertBinaryEqual(syncBuf, reusedRes.bytes.buffer);
        }
      }
    }
  }, 30_000);

  it('codifica mixdowns estéreo WAV de 10 min y 30 min a 48 kHz (y 60 min si hay RAM disponible) con paridad binaria y fluidez del event loop', async () => {
    const r10 = await runStereoMixdownBenchmark('10min_stereo', 10, 48000);
    console.info('[OPT12_BENCHMARK_10M_STEREO]', JSON.stringify(r10));
    expect(r10.binaryIdentical).toBe(true);
    expect(r10.blocksProcessed).toBeGreaterThan(100);
    expect(r10.yieldCount).toBeGreaterThan(0);
    expect(r10.maxUninterruptedSliceMs).toBeLessThan(120);

    // End-to-end encodeMasterAudioForExport validation on 10 min stereo (including LUFS metrics + cooperative WAV)
    {
      const pair10 = createStereoPair(48000, 10 * 60);
      const cfg10 = createDefaultMixdownExportConfig({
        projectName: 'Opt12_EndToEnd_10M',
        mixName: 'Master_10M',
        sampleRate: 48000,
      });
      cfg10.metadata.exportDateIso = '2026-12-16T12:30:00.000Z';
      const res10 = await encodeMasterAudioForExport(pair10.left, pair10.right, 48000, cfg10, {
        blockSamples: 65_536,
        budgetMs: 5,
      });
      const sync10 = encodeMixdownWavSync(pair10.left, pair10.right, 48000, cfg10);
      assertBinaryEqual(sync10, res10.bytes.buffer as ArrayBuffer);
      expect(res10.metrics.durationSeconds).toBeCloseTo(600, 3);
    }

    await new Promise((r) => setTimeout(r, 30));

    const r30 = await runStereoMixdownBenchmark('30min_stereo', 30, 48000);
    console.info('[OPT12_BENCHMARK_30M_STEREO]', JSON.stringify(r30));
    expect(r30.binaryIdentical).toBe(true);
    expect(r30.blocksProcessed).toBeGreaterThan(100);
    expect(r30.yieldCount).toBeGreaterThan(0);
    expect(r30.maxUninterruptedSliceMs).toBeLessThan(120);

    await new Promise((r) => setTimeout(r, 30));

    // 60 min stereo requires ~2.42 GB contiguous buffers (L+R+WAV); run whenever environment has sufficient free RAM
    const freeMemMB = os.freemem() / (1024 * 1024);
    if (freeMemMB >= 2500) {
      const r60 = await runStereoMixdownBenchmark('60min_stereo', 60, 48000);
      console.info('[OPT12_BENCHMARK_60M_STEREO]', JSON.stringify(r60));
      expect(r60.binaryIdentical).toBe(true);
      expect(r60.blocksProcessed).toBeGreaterThan(100);
      expect(r60.yieldCount).toBeGreaterThan(0);
      expect(r60.maxUninterruptedSliceMs).toBeLessThan(150);
    } else {
      console.info('[OPT12_BENCHMARK_60M_STEREO_SKIPPED]', JSON.stringify({ freeMemMB }));
    }
  }, 120_000);

  it('cancela durante la codificación WAV mediante AbortSignal y shouldCancel sin escribir archivos incompletos', async () => {
    const sr = 48000;
    const { left, right } = createStereoPair(sr, 60); // 1 min stereo (44 blocks @ 65536)
    const cfg = createDefaultMixdownExportConfig({
      projectName: 'Opt12_Cancel',
      mixName: 'Cancel_Master',
      sampleRate: sr,
    });

    const writableCloseSpy = vi.fn(async () => {});
    const writableWriteSpy = vi.fn(async () => {});
    const getFileHandleSpy = vi.fn(async () => ({
      name: 'Cancel_Master.wav',
      createWritable: async () => ({
        write: writableWriteSpy,
        close: writableCloseSpy,
      }),
    }));
    const mockDirHandle = {
      name: 'Mixdowns',
      getDirectoryHandle: async () => mockDirHandle,
      getFileHandle: getFileHandleSpy,
    } as unknown as FileSystemDirectoryHandle;

    const prefs: MixdownStoragePreferences = {
      ...DEFAULT_MIXDOWN_STORAGE_PREFERENCES,
      directoryHandle: mockDirHandle,
      exportedFilesIndex: [],
    };

    // 1. Cancel mid-WAV via AbortSignal inside exportMixdownFromMaster
    const ac = new AbortController();
    let encodedBlocks = 0;
    const cancelledRes = await exportMixdownFromMaster(left, right, sr, cfg, prefs, {
      mixVersionId: 'mix-cancel-1',
      filenameBase: 'Cancel_Master',
      allowOverwrite: true,
      triggerDownload: false,
      signal: ac.signal,
      blockSamples: 65_536,
      budgetMs: 0.01,
      progressiveWav: false,
      onWavBlockProcessed: ({ blockIndex }) => {
        encodedBlocks = blockIndex + 1;
        if (blockIndex === 3) ac.abort();
      },
    });

    expect(encodedBlocks).toBe(4);
    expect(cancelledRes.cancelled).toBe(true);
    expect(cancelledRes.receipt.status).toBe('error');
    expect(cancelledRes.blob).toBeNull();
    expect(cancelledRes.bytes).toBeNull();
    expect(getFileHandleSpy).not.toHaveBeenCalled();
    expect(writableWriteSpy).not.toHaveBeenCalled();
    expect(writableCloseSpy).not.toHaveBeenCalled();
    expect(cancelledRes.updatedStoragePrefs.exportedFilesIndex).toEqual([]);

    // 2. Cancel via shouldCancel inside encodeMasterAudioForExport throws AbortError
    let blockCount = 0;
    await expect(
      encodeMasterAudioForExport(left, right, sr, cfg, {
        blockSamples: 65_536,
        budgetMs: 0.01,
        shouldCancel: () => blockCount >= 2,
        onWavBlockProcessed: () => {
          blockCount += 1;
        },
      })
    ).rejects.toMatchObject({ name: 'AbortError' });
  }, 30_000);

  it('mantiene continuidad del event loop y respuesta inmediata de STOP durante exportación WAV concurrente', async () => {
    const sr = 48000;
    const { left, right } = createStereoPair(sr, 45);
    const makeMockNode = () => ({ connect: () => {}, disconnect: () => {} });
    const createMockAudioContext = () =>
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
      }) as unknown as AudioContext;

    const engine = new AudioEngine(undefined, {
      machineId: 'tascam-244',
      createAudioContext: createMockAudioContext,
    });
    await engine.createNewProjectSession({
      name: 'Opt12_Stop_Responsiveness',
      machineId: 'tascam-244',
      sampleRate: sr,
      seedDemo: false,
    });
    await engine.play();
    expect(engine.isTransportActiveOrRecording()).toBe(true);

    const writtenChunks: Uint8Array[] = [];
    const mockDirHandle = {
      name: 'Mixdowns',
      getDirectoryHandle: async () => mockDirHandle,
      getFileHandle: async () => ({
        name: 'Concurrent_Master.wav',
        createWritable: async () => ({
          write: async (data: Uint8Array) => {
            writtenChunks.push(data);
          },
          close: async () => {},
        }),
      }),
    } as unknown as FileSystemDirectoryHandle;

    const cfg = createDefaultMixdownExportConfig({
      projectName: 'Opt12_Stop_Responsiveness',
      mixName: 'Concurrent_Master',
      sampleRate: sr,
    });

    let maxStopLatencyMs = 0;
    let ticks = 0;
    const timer = setInterval(() => {
      ticks += 1;
      const t0 = performance.now();
      engine.stop();
      const dt = performance.now() - t0;
      if (dt > maxStopLatencyMs) maxStopLatencyMs = dt;
    }, 1);

    const res = await exportMixdownFromMaster(
      left,
      right,
      sr,
      cfg,
      {
        ...DEFAULT_MIXDOWN_STORAGE_PREFERENCES,
        directoryHandle: mockDirHandle,
      },
      {
        mixVersionId: 'mix-conc-1',
        filenameBase: 'Concurrent_Master',
        allowOverwrite: true,
        triggerDownload: false,
        blockSamples: 65_536,
        budgetMs: 0.5,
        progressiveWav: false,
      }
    );
    clearInterval(timer);

    expect(engine.isTransportActiveOrRecording()).toBe(false);
    expect(ticks).toBeGreaterThan(0);
    expect(maxStopLatencyMs).toBeLessThan(20);
    expect(res.receipt.status).toBe('ok');
    expect(res.receipt.storageLocation).toBe('directory-handle');
    expect(writtenChunks).toHaveLength(1);
    expect(writtenChunks[0].byteLength).toBe(res.receipt.fileSizeBytes);

    await engine.dispose();
  }, 30_000);
});
