// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import {
  encodePcmWav,
  encodePcmWavCooperative,
  WavEncodeAbortedError,
} from '../../audio/wavEncoder';
import { AudioEngine } from '../../engine/AudioEngine';
import {
  buildProjectSaveArtifacts,
  buildProjectSaveArtifactsAsync,
  createMemoryDirectoryAdapter,
  decodePcmWav,
  encodeTrackPcmWav,
  encodeTrackPcmWavCooperative,
  getLocalProjectRecord,
  openProjectFromDirectory,
  parsePortableProjectBundle,
  ProjectAutosaveCoordinator,
  ProjectSaveDeferredError,
  ProjectSaveIncrementalCache,
  saveLocalProjectRecord,
  saveProjectToDirectory,
  serializePortableProjectBundleAsync,
} from '../../session/ProjectManager';

function assertBinaryEqual(a: ArrayBuffer, b: ArrayBuffer): void {
  expect(a.byteLength).toBe(b.byteLength);
  const wordCount = Math.floor(a.byteLength / 4);
  const wa = new Uint32Array(a, 0, wordCount);
  const wb = new Uint32Array(b, 0, wordCount);
  for (let i = 0; i < wordCount; i++) {
    if (wa[i] !== wb[i]) {
      throw new Error(`Binary mismatch near byte ${i * 4}`);
    }
  }
  const ua = new Uint8Array(a);
  const ub = new Uint8Array(b);
  for (let i = wordCount * 4; i < ua.length; i++) {
    if (ua[i] !== ub[i]) {
      throw new Error(`Binary mismatch at byte ${i}: sync=${ua[i]} coop=${ub[i]}`);
    }
  }
}

function readFourCc(view: DataView, offset: number): string {
  return String.fromCharCode(
    view.getUint8(offset),
    view.getUint8(offset + 1),
    view.getUint8(offset + 2),
    view.getUint8(offset + 3)
  );
}

function verifyWavHeaderIntegrity(
  buf: ArrayBuffer,
  expectedSampleRate: number,
  expectedNumChannels: number,
  expectedBitDepth: number,
  expectedSamples: number
): void {
  const view = new DataView(buf);
  expect(readFourCc(view, 0)).toBe('RIFF');
  expect(view.getUint32(4, true)).toBe(buf.byteLength - 8);
  expect(readFourCc(view, 8)).toBe('WAVE');
  expect(readFourCc(view, 12)).toBe('fmt ');
  expect(view.getUint32(16, true)).toBe(16);
  expect(view.getUint16(20, true)).toBe(expectedBitDepth === 32 ? 3 : 1);
  expect(view.getUint16(22, true)).toBe(expectedNumChannels);
  expect(view.getUint32(24, true)).toBe(expectedSampleRate);
  const bytesPerSample = expectedBitDepth / 8;
  const blockAlign = expectedNumChannels * bytesPerSample;
  expect(view.getUint32(28, true)).toBe(expectedSampleRate * blockAlign);
  expect(view.getUint16(32, true)).toBe(blockAlign);
  expect(view.getUint16(34, true)).toBe(expectedBitDepth);
  expect(readFourCc(view, 36)).toBe('data');
  expect(view.getUint32(40, true)).toBe(expectedSamples * blockAlign);
}

function createSyntheticTrack(sampleRate: number, durationSeconds: number): Float32Array {
  const numSamples = Math.floor(sampleRate * durationSeconds);
  const pcm = new Float32Array(numSamples);
  // Populate periodic non-zero signal segments across the full timeline without expensive trig per sample
  const patternLen = 4800;
  const pattern = new Float32Array(patternLen);
  for (let i = 0; i < patternLen; i++) {
    pattern[i] = 0.45 * Math.sin((2 * Math.PI * 440 * i) / sampleRate);
  }
  const step = Math.max(patternLen, Math.floor(numSamples / 64));
  for (let pos = 0; pos + patternLen <= numSamples; pos += step) {
    pcm.set(pattern, pos);
  }
  // Ensure beginning, middle, and final odd/even edge samples have distinct values
  if (numSamples > 3) {
    pcm[0] = 0.25;
    pcm[Math.floor(numSamples / 2)] = -0.75;
    pcm[numSamples - 1] = 0.625;
  }
  return pcm;
}

interface LongTrackBenchmarkReport {
  label: string;
  durationMinutes: number;
  sampleCount: number;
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

async function runLongTrackBenchmark(
  label: string,
  durationMinutes: number,
  sampleRate = 48000
): Promise<LongTrackBenchmarkReport> {
  const pcm = createSyntheticTrack(sampleRate, durationMinutes * 60);
  const metaOpts = {
    projectName: `Opt11_Bench_${label}`,
    trackNumber: 1,
    sampleRate: sampleRate as 44100 | 48000,
    exportDateIso: '2026-12-16T12:00:00.000Z',
  };

  let peakRss = process.memoryUsage().rss;
  let peakHeap = process.memoryUsage().heapUsed;
  const sampleMem = () => {
    const m = process.memoryUsage();
    if (m.rss > peakRss) peakRss = m.rss;
    if (m.heapUsed > peakHeap) peakHeap = m.heapUsed;
  };
  sampleMem();

  // 1. Cooperative encode with slice & event-loop lag instrumentation (measured without sync buffer resident)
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
  let coopWav: ArrayBuffer | null = await encodeTrackPcmWavCooperative(pcm, {
    ...metaOpts,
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

  // 2. Synchronous baseline encode for exact binary comparison
  let syncWav: ArrayBuffer | null = encodeTrackPcmWav(pcm, metaOpts);

  // 3. Exact binary equality & header verification
  assertBinaryEqual(syncWav, coopWav);
  const wavBytes = coopWav.byteLength;
  verifyWavHeaderIntegrity(coopWav, sampleRate, 1, 24, pcm.length);

  // Check boundary & mid-track PCM sample accuracy via DataView without duplicating entire Float32Array
  const checkView = new DataView(coopWav);
  const decode24At = (sampleIdx: number): number => {
    const off = 44 + sampleIdx * 3;
    let s =
      checkView.getUint8(off) |
      (checkView.getUint8(off + 1) << 8) |
      (checkView.getUint8(off + 2) << 16);
    if (s & 0x800000) s |= ~0xffffff;
    return s < 0 ? s / 0x800000 : s / 0x7fffff;
  };
  expect(decode24At(0)).toBeCloseTo(0.25, 5);
  expect(decode24At(Math.floor(pcm.length / 2))).toBeCloseTo(-0.75, 5);
  expect(decode24At(pcm.length - 1)).toBeCloseTo(0.625, 5);

  // Release large ArrayBuffers before next test
  syncWav = null;
  coopWav = null;

  return {
    label,
    durationMinutes,
    sampleCount: pcm.length,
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

describe('Optimización 11 — Codificación WAV cooperativa para pistas de larga duración', () => {
  it('garantiza igualdad binaria exacta entre codificación síncrona y cooperativa en 16/24/32 bits, mono/estéreo, dither, padding impar y reutilización de buffer', async () => {
    const sr = 48000;
    // Odd sample count (100_003) exercises odd-length 24-bit mono RIFF padding byte
    const left = createSyntheticTrack(sr, 100_003 / sr);
    const right = createSyntheticTrack(sr, 100_003 / sr).map((v) => v * -0.8);
    const metadata = {
      projectName: 'Opt11_Parity',
      mixName: 'Track 01',
      artist: 'CASE',
      exportDateIso: '2026-12-16T08:00:00.000Z',
    };

    for (const bitDepth of [16, 24, 32] as const) {
      for (const channels of [[left], [left, right]] as const) {
        for (const dither of [false, true]) {
          const syncBuf = encodePcmWav(channels, sr, { bitDepth, dither, metadata });
          const coopBuf = await encodePcmWavCooperative(channels, sr, {
            bitDepth,
            dither,
            metadata,
            blockSamples: 4096,
            budgetMs: 0.01,
          });
          assertBinaryEqual(syncBuf, coopBuf);

          const decoded = decodePcmWav(coopBuf);
          expect(decoded.sampleRate).toBe(sr);
          expect(decoded.bitDepth).toBe(bitDepth);
          expect(decoded.numChannels).toBe(channels.length);
          expect(decoded.channels[0].length).toBe(left.length);
        }
      }
    }

    // Safe buffer reuse: dirty preallocated buffer with exact byteLength must produce binary-identical WAV (including zero pad byte)
    const syncRef = encodeTrackPcmWav(left, {
      projectName: 'ReuseTest',
      trackNumber: 2,
      sampleRate: sr,
      exportDateIso: '2026-12-16T08:00:00.000Z',
    });
    const dirtyReusable = new ArrayBuffer(syncRef.byteLength);
    new Uint8Array(dirtyReusable).fill(0xaa);
    const reusedOut = await encodeTrackPcmWavCooperative(left, {
      projectName: 'ReuseTest',
      trackNumber: 2,
      sampleRate: sr,
      exportDateIso: '2026-12-16T08:00:00.000Z',
      reuseBuffer: dirtyReusable,
      blockSamples: 4096,
      budgetMs: 0.01,
    });
    expect(reusedOut).toBe(dirtyReusable);
    assertBinaryEqual(syncRef, reusedOut);
  });

  it('procesa pistas de 10 min, 30 min y 60 min a 48 kHz de forma cooperativa, con igualdad binaria y continuidad del event loop', async () => {
    const report10 = await runLongTrackBenchmark('10min', 10, 48000);
    const report30 = await runLongTrackBenchmark('30min', 30, 48000);
    const report60 = await runLongTrackBenchmark('60min', 60, 48000);

    console.info('[OPT11_BENCHMARK_10M]', JSON.stringify(report10));
    console.info('[OPT11_BENCHMARK_30M]', JSON.stringify(report30));
    console.info('[OPT11_BENCHMARK_60M]', JSON.stringify(report60));

    for (const r of [report10, report30, report60]) {
      expect(r.binaryIdentical).toBe(true);
      expect(r.blocksProcessed).toBeGreaterThan(100);
      expect(r.yieldCount).toBeGreaterThan(0);
      expect(r.maxUninterruptedSliceMs).toBeLessThan(100);
      expect(r.maxEventLoopLagMs).toBeLessThan(150);
    }
  }, 120_000);

  it('permite cancelación limpia por shouldCancel y AbortSignal sin dejar artefactos parciales persistidos', async () => {
    const sr = 48000;
    const longTrack = createSyntheticTrack(sr, 300); // 5 min track (~14.4M samples)

    // 1. Cancel via AbortController mid-encode
    const ac = new AbortController();
    let blocksBeforeAbort = 0;
    await expect(
      encodePcmWavCooperative([longTrack], sr, {
        bitDepth: 24,
        dither: false,
        blockSamples: 65_536,
        budgetMs: 0.01,
        signal: ac.signal,
        onBlockProcessed: ({ blockIndex }) => {
          blocksBeforeAbort = blockIndex + 1;
          if (blockIndex === 3) ac.abort();
        },
      })
    ).rejects.toBeInstanceOf(WavEncodeAbortedError);
    expect(blocksBeforeAbort).toBe(4);

    // 2. Cancel via shouldCancel inside saveProjectToDirectory & saveLocalProjectRecord -> ZERO partial writes
    const engine = new AudioEngine(undefined, { machineId: 'teac-144' });
    await engine.createNewProjectSession({
      name: 'Opt11_Cancel_Project',
      machineId: 'teac-144',
      sampleRate: sr,
      seedDemo: false,
    });
    engine.loadTrackPcmBuffers([longTrack, null, null, null], sr);
    const snap = engine.getSnapshot();
    const pcm = await engine.getTrackPcmBuffers();

    const dir = createMemoryDirectoryAdapter('Opt11_Cancel_Project');
    const cache = new ProjectSaveIncrementalCache();
    let blockTicks = 0;

    await expect(
      buildProjectSaveArtifactsAsync(
        {
          projectId: 'proj-opt11-cancel',
          name: 'Opt11_Cancel_Project',
          machineId: 'teac-144',
          sampleRate: sr,
          storageMode: 'directory',
          autosaveEnabled: true,
          session: snap.session,
          cassette: snap.cassette,
          trackBuffers: pcm.tracks,
          tapeInstanceId: pcm.tapeInstanceId,
          trackRevisions: pcm.trackRevisions,
          incrementalCache: cache,
          detectedDevices: snap.audioInputDevices,
        },
        {
          budgetMs: 0.01,
          blockSamples: 65_536,
          shouldCancel: () => blockTicks >= 3,
          onTrackEncodeBlock: () => {
            blockTicks += 1;
          },
        }
      )
    ).rejects.toBeInstanceOf(ProjectSaveDeferredError);

    expect(cache.getTrackArtifact(1)).toBeUndefined();

    let abortOnSave = false;
    setTimeout(() => {
      abortOnSave = true;
    }, 0);
    await expect(
      saveProjectToDirectory(dir, {
        projectId: 'proj-opt11-cancel',
        name: 'Opt11_Cancel_Project',
        machineId: 'teac-144',
        sampleRate: sr,
        storageMode: 'directory',
        autosaveEnabled: true,
        session: snap.session,
        cassette: snap.cassette,
        trackBuffers: pcm.tracks,
        tapeInstanceId: pcm.tapeInstanceId,
        trackRevisions: pcm.trackRevisions,
        incrementalCache: cache,
        detectedDevices: snap.audioInputDevices,
        createBackup: true,
        shouldAbort: () => abortOnSave,
      })
    ).rejects.toBeInstanceOf(ProjectSaveDeferredError);

    expect(dir.getFileMap().size).toBe(0);
    expect(await dir.exists('Audio/Track_01.wav')).toBe(false);
    expect(await dir.exists('Session/Proyecto.case')).toBe(false);

    let abortLocal = false;
    setTimeout(() => {
      abortLocal = true;
    }, 0);
    await expect(
      saveLocalProjectRecord({
        projectId: 'proj-opt11-cancel-local',
        name: 'Opt11_Cancel_Local',
        machineId: 'teac-144',
        sampleRate: sr,
        storageMode: 'indexeddb',
        autosaveEnabled: true,
        session: snap.session,
        cassette: snap.cassette,
        trackBuffers: pcm.tracks,
        tapeInstanceId: pcm.tapeInstanceId,
        trackRevisions: pcm.trackRevisions,
        incrementalCache: new ProjectSaveIncrementalCache(),
        detectedDevices: snap.audioInputDevices,
        createBackup: true,
        shouldAbort: () => abortLocal,
      })
    ).rejects.toBeInstanceOf(ProjectSaveDeferredError);

    expect(await getLocalProjectRecord('proj-opt11-cancel-local')).toBeNull();
    await engine.dispose();
  });

  it('mantiene STOP y transporte responsivos en paralelo y conserva compatibilidad total en guardado, autosave y exportación portable', async () => {
    const sr = 48000;
    const track1 = createSyntheticTrack(sr, 45); // 45s track (~2.16M samples -> multi-block)
    const track2 = createSyntheticTrack(sr, 15); // 15s track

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
      name: 'Opt11_Transport_Compat',
      machineId: 'tascam-244',
      sampleRate: sr,
      seedDemo: false,
    });
    engine.loadTrackPcmBuffers([track1, track2, null, null], sr);

    const snap = engine.getSnapshot();
    const pcm = await engine.getTrackPcmBuffers();
    const coordinator = new ProjectAutosaveCoordinator();
    const dir = createMemoryDirectoryAdapter('Opt11_Transport_Compat');

    // Verify sync vs async buildProjectSaveArtifacts parity
    const syncArtifacts = buildProjectSaveArtifacts({
      projectId: 'proj-opt11-compat',
      name: 'Opt11_Transport_Compat',
      machineId: 'tascam-244',
      sampleRate: sr,
      storageMode: 'directory',
      autosaveEnabled: true,
      session: snap.session,
      cassette: snap.cassette,
      trackBuffers: pcm.tracks,
      detectedDevices: snap.audioInputDevices,
    });
    const asyncArtifacts = await buildProjectSaveArtifactsAsync(
      {
        projectId: 'proj-opt11-compat',
        name: 'Opt11_Transport_Compat',
        machineId: 'tascam-244',
        sampleRate: sr,
        storageMode: 'directory',
        autosaveEnabled: true,
        session: snap.session,
        cassette: snap.cassette,
        trackBuffers: pcm.tracks,
        detectedDevices: snap.audioInputDevices,
      },
      { budgetMs: 0.5, blockSamples: 65_536 }
    );
    for (let i = 0; i < 4; i++) {
      assertBinaryEqual(syncArtifacts.wavFiles[i].arrayBuffer, asyncArtifacts.wavFiles[i].arrayBuffer);
      expect(asyncArtifacts.manifest.trackFiles[i].checksum).toBe(
        syncArtifacts.manifest.trackFiles[i].checksum
      );
      expect(asyncArtifacts.manifest.trackFiles[i].hasSignal).toBe(
        syncArtifacts.manifest.trackFiles[i].hasSignal
      );
    }

    // Concurrent STOP & transport checks while cooperative save executes
    await engine.play();
    expect(engine.isTransportActiveOrRecording()).toBe(true);

    // Autosave while PLAY is active defers cleanly without running
    coordinator.markDirty();
    await coordinator.requestSave(
      async () => {
        throw new Error('Autosave should defer while PLAY is active');
      },
      { reason: 'autosave', createBackup: true },
      () => engine.isTransportActiveOrRecording()
    );
    expect(coordinator.hasDeferredAutosave()).toBe(true);

    let maxStopLatencyMs = 0;
    let transportTicks = 0;
    const timer = setInterval(() => {
      transportTicks += 1;
      const t0 = performance.now();
      engine.stop();
      const dt = performance.now() - t0;
      if (dt > maxStopLatencyMs) maxStopLatencyMs = dt;
    }, 1);

    await coordinator.requestSave(
      async ({ incrementalCache }) => {
        await saveProjectToDirectory(dir, {
          projectId: 'proj-opt11-compat',
          name: 'Opt11_Transport_Compat',
          machineId: 'tascam-244',
          sampleRate: sr,
          storageMode: 'directory',
          autosaveEnabled: true,
          session: snap.session,
          cassette: snap.cassette,
          trackBuffers: pcm.tracks,
          tapeInstanceId: pcm.tapeInstanceId,
          trackRevisions: pcm.trackRevisions,
          incrementalCache,
          detectedDevices: snap.audioInputDevices,
          createBackup: true,
        });
      },
      { reason: 'manual', createBackup: true },
      () => false
    );
    clearInterval(timer);

    expect(engine.isTransportActiveOrRecording()).toBe(false);
    expect(transportTicks).toBeGreaterThan(0);
    expect(maxStopLatencyMs).toBeLessThan(20);
    expect(coordinator.isDirty()).toBe(false);

    // Reopen directory & verify portable bundle export round-trip
    const opened = await openProjectFromDirectory(dir, []);
    expect(opened.inspection.ok).toBe(true);
    expect(opened.trackBuffers[0]?.length).toBe(track1.length);
    expect(opened.trackBuffers[1]?.length).toBe(track2.length);

    const portableBundle = await serializePortableProjectBundleAsync(
      asyncArtifacts.manifest,
      asyncArtifacts.wavFiles,
      coordinator.incrementalCache,
      { budgetMs: 2 }
    );
    const parsedPortable = parsePortableProjectBundle(JSON.stringify(portableBundle), []);
    expect(parsedPortable.inspection.ok).toBe(true);
    expect(parsedPortable.trackBuffers[0]?.length).toBe(track1.length);

    await engine.dispose();
  }, 30_000);
});
