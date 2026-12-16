// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import {
  encodePcmWavToWritableCooperative,
  WavEncodeAbortedError,
  WavWritableSink,
} from '../../audio/wavEncoder';
import { AudioEngine } from '../../engine/AudioEngine';
import {
  createDefaultMixdownExportConfig,
  DEFAULT_MIXDOWN_STORAGE_PREFERENCES,
  encodeMixdownWavSync,
  exportMixdownFromMaster,
  MixdownStoragePreferences,
} from '../../session/MixdownExporter';

function concatUint8Arrays(chunks: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const total = chunks.reduce((acc, c) => acc + c.byteLength, 0);
  const out = new Uint8Array(new ArrayBuffer(total));
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.byteLength;
  }
  return out;
}

function assertBinaryEqual(a: ArrayBuffer, b: ArrayBuffer): void {
  expect(a.byteLength).toBe(b.byteLength);
  const ua = new Uint8Array(a);
  const ub = new Uint8Array(b);
  for (let i = 0; i < ua.length; i++) {
    if (ua[i] !== ub[i]) {
      throw new Error(`Binary mismatch at byte ${i}: a=${ua[i]} b=${ub[i]}`);
    }
  }
}

function createStereoTestAudio(sampleRate: number, durationSeconds: number) {
  const n = Math.floor(sampleRate * durationSeconds);
  const left = new Float32Array(n);
  const right = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    left[i] = 0.45 * Math.sin((2 * Math.PI * 220 * i) / sampleRate);
    right[i] = 0.4 * Math.cos((2 * Math.PI * 440 * i) / sampleRate);
  }
  return { left, right };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

interface StagingFsStats {
  maxConcurrentWrites: number;
  writeCount: number;
  aborted: boolean;
  closed: boolean;
}

/**
 * Simulates Chromium FileSystemDirectoryHandle with atomic .crswap staging
 * and configurable write/close latency profiles.
 */
function createConfigurableFsDirectory(options?: {
  initialFiles?: Record<string, Uint8Array>;
  writeDelayMs?: (writeIndex: number) => number;
  failOnWriteIndex?: number;
  failOnClose?: boolean;
}) {
  const publishedFiles = new Map<string, Uint8Array>(
    Object.entries(options?.initialFiles ?? {}).map(([k, v]) => [k, new Uint8Array(v)])
  );
  const trace: string[] = [];
  const stats: StagingFsStats = {
    maxConcurrentWrites: 0,
    writeCount: 0,
    aborted: false,
    closed: false,
  };

  const dirHandle = {
    kind: 'directory' as const,
    name: 'BackpressureMixdowns',
    publishedFiles,
    trace,
    stats,
    getDirectoryHandle: async () => dirHandle as unknown as FileSystemDirectoryHandle,
    getFileHandle: async (name: string, opts?: { create?: boolean }) => {
      const exists = publishedFiles.has(name);
      if (!exists && !opts?.create) {
        throw new DOMException(`Not found: ${name}`, 'NotFoundError');
      }
      if (!exists && opts?.create) {
        publishedFiles.set(name, new Uint8Array(0));
        trace.push(`create-entry:${name}`);
      }
      return {
        kind: 'file' as const,
        name,
        createWritable: async () => {
          trace.push(`createWritable:${name}`);
          const staged: Uint8Array[] = [];
          let inFlight = 0;
          let streamClosed = false;
          let streamAborted = false;

          return {
            get locked() {
              return inFlight > 0;
            },
            write: async (data: Uint8Array) => {
              if (streamClosed || streamAborted) {
                throw new Error('Writable is no longer active');
              }
              const idx = stats.writeCount;
              stats.writeCount += 1;
              inFlight += 1;
              if (inFlight > stats.maxConcurrentWrites) {
                stats.maxConcurrentWrites = inFlight;
              }
              try {
                const delay = options?.writeDelayMs?.(idx) ?? 0;
                if (delay > 0) {
                  await sleep(delay);
                }
                if (streamAborted) {
                  throw new Error('Write aborted');
                }
                if (options?.failOnWriteIndex === idx) {
                  throw new Error(`Simulated I/O write error at chunk ${idx}`);
                }
                const copy = new Uint8Array(data.byteLength);
                copy.set(data);
                staged.push(copy);
                trace.push(`write:${idx}:${data.byteLength}`);
              } finally {
                inFlight -= 1;
              }
            },
            close: async () => {
              if (streamClosed || streamAborted) {
                throw new Error('Cannot close inactive stream');
              }
              if (options?.failOnClose) {
                throw new Error('Simulated I/O flush/rename error on close');
              }
              streamClosed = true;
              stats.closed = true;
              publishedFiles.set(name, concatUint8Arrays(staged));
              trace.push(`close:${name}`);
            },
            abort: async () => {
              if (streamClosed) return;
              streamAborted = true;
              stats.aborted = true;
              staged.length = 0;
              trace.push(`abort:${name}`);
            },
          };
        },
      };
    },
    removeEntry: async (name: string) => {
      publishedFiles.delete(name);
      trace.push(`removeEntry:${name}`);
    },
  };

  return dirHandle;
}

describe('Optimización 15 — Backpressure y estabilidad de escritura WAV progresiva', () => {
  it('mantiene backpressure estricto 1:1 y progreso real en destinos rápidos, lentos variables y con pausas prolongadas', async () => {
    const sr = 48000;
    const { left, right } = createStereoTestAudio(sr, 2.5); // 120,000 frames
    const cfg = createDefaultMixdownExportConfig({
      projectName: 'Opt15_Backpressure',
      mixName: 'Speed_Profiles',
      sampleRate: sr,
    });
    cfg.metadata.exportDateIso = '2026-12-16T16:00:00.000Z';
    const refBuf = encodeMixdownWavSync(left, right, sr, cfg);

    const profiles = [
      { name: 'fast', delayFn: () => 0 },
      { name: 'slow-variable', delayFn: (idx: number) => (idx % 3 === 0 ? 12 : idx % 2 === 0 ? 5 : 2) },
      { name: 'prolonged-pause', delayFn: (idx: number) => (idx === 3 ? 90 : 2) },
    ] as const;

    for (const profile of profiles) {
      const events: string[] = [];
      let inFlight = 0;
      let maxInFlight = 0;
      const committedBytesAtProgress: Array<{ progress: number; committedBytes: number }> = [];
      let committedBytes = 0;
      let closed = false;
      const chunks: Uint8Array[] = [];

      const sink: WavWritableSink = {
        write: async (data) => {
          inFlight += 1;
          if (inFlight > maxInFlight) maxInFlight = inFlight;
          const idx = chunks.length;
          events.push(`write-start:${idx}`);
          const delay = profile.delayFn(idx);
          if (delay > 0) await sleep(delay);
          const copy = new Uint8Array(data.byteLength);
          copy.set(data);
          chunks.push(copy);
          committedBytes += data.byteLength;
          events.push(`write-end:${idx}`);
          inFlight -= 1;
        },
        close: async () => {
          events.push('close-start');
          await sleep(profile.name === 'prolonged-pause' ? 25 : 2);
          closed = true;
          events.push('close-end');
        },
      };

      const memBefore = process.memoryUsage().arrayBuffers;
      const res = await encodePcmWavToWritableCooperative([left, right], sr, sink, {
        bitDepth: cfg.wavBitDepth,
        dither: cfg.dither,
        metadata: cfg.metadata,
        blockSamples: 16_384, // ~8 PCM blocks + header + tail
        budgetMs: 4,
        onBlockProcessed: ({ blockIndex }) => {
          events.push(`block-done:${blockIndex}`);
        },
        onProgress: (p) => {
          events.push(`progress:${p.toFixed(4)}`);
          committedBytesAtProgress.push({ progress: p, committedBytes });
          if (p === 1) {
            expect(closed).toBe(true);
          } else {
            expect(closed).toBe(false);
          }
        },
      });
      const memDeltaMB = (process.memoryUsage().arrayBuffers - memBefore) / (1024 * 1024);

      expect(maxInFlight).toBe(1);
      expect(closed).toBe(true);
      expect(memDeltaMB).toBeLessThan(8);
      expect(res.totalByteLength).toBe(refBuf.byteLength);

      // Verify strict pacing: every block-done happens AFTER its write-end (header is chunk 0, block i is chunk i+1)
      for (let b = 0; b < res.blocksWritten; b++) {
        const writeEndIdx = events.indexOf(`write-end:${b + 1}`);
        const blockDoneIdx = events.indexOf(`block-done:${b}`);
        expect(writeEndIdx).toBeGreaterThan(-1);
        expect(blockDoneIdx).toBeGreaterThan(writeEndIdx);
        if (b + 1 < res.blocksWritten) {
          const nextWriteStartIdx = events.indexOf(`write-start:${b + 2}`);
          expect(nextWriteStartIdx).toBeGreaterThan(blockDoneIdx);
        }
      }

      // Verify progress never runs ahead of confirmed bytes written
      for (let i = 1; i < committedBytesAtProgress.length; i++) {
        expect(committedBytesAtProgress[i].progress).toBeGreaterThanOrEqual(
          committedBytesAtProgress[i - 1].progress
        );
        expect(committedBytesAtProgress[i].committedBytes).toBeGreaterThanOrEqual(
          committedBytesAtProgress[i - 1].committedBytes
        );
      }

      assertBinaryEqual(refBuf, concatUint8Arrays(chunks).buffer);
    }
  });

  it('aborta inmediatamente durante escritura o cierre lento/bloqueado via AbortSignal y shouldCancel sin fugas ni bloqueo de WritableStream', async () => {
    const sr = 48000;
    const { left, right } = createStereoTestAudio(sr, 2.0);

    // 1. Cancel via AbortSignal while sink.write() is stalled for 10 seconds
    const ac1 = new AbortController();
    let abortCalled1 = 0;
    let closeCalled1 = 0;
    let writesStarted1 = 0;
    const stalledSink: WavWritableSink = {
      write: async () => {
        writesStarted1 += 1;
        if (writesStarted1 === 3) {
          // Schedule abort 25ms after stalled write starts
          setTimeout(() => ac1.abort(), 25);
          await sleep(10_000);
        }
      },
      close: async () => {
        closeCalled1 += 1;
      },
      abort: async () => {
        abortCalled1 += 1;
      },
    };

    const t0 = performance.now();
    await expect(
      encodePcmWavToWritableCooperative([left, right], sr, stalledSink, {
        bitDepth: 24,
        blockSamples: 16_384,
        signal: ac1.signal,
      })
    ).rejects.toBeInstanceOf(WavEncodeAbortedError);
    const elapsed1 = performance.now() - t0;

    expect(elapsed1).toBeLessThan(250); // Did NOT wait 10,000 ms for stalled write
    expect(abortCalled1).toBe(1);
    expect(closeCalled1).toBe(0);

    // 2. Cancel via shouldCancel() while sink.write() is stalled for 5 seconds
    let shouldCancelFlag = false;
    let abortCalled2 = 0;
    let writesStarted2 = 0;
    const stalledPollSink: WavWritableSink = {
      write: async () => {
        writesStarted2 += 1;
        if (writesStarted2 === 2) {
          setTimeout(() => {
            shouldCancelFlag = true;
          }, 25);
          await sleep(5_000);
        }
      },
      close: async () => {},
      abort: async () => {
        abortCalled2 += 1;
      },
    };

    const t1 = performance.now();
    await expect(
      encodePcmWavToWritableCooperative([left, right], sr, stalledPollSink, {
        bitDepth: 24,
        blockSamples: 16_384,
        shouldCancel: () => shouldCancelFlag,
      })
    ).rejects.toBeInstanceOf(WavEncodeAbortedError);
    const elapsed2 = performance.now() - t1;

    expect(elapsed2).toBeLessThan(250);
    expect(abortCalled2).toBe(1);

    // 3. Cancel via AbortSignal against a REAL Web Streams WritableStream during an in-flight write
    //    Verifies writer.abort() triggers cleanly without throwing "TypeError: WritableStream is locked"
    //    and without blocking cancellation response while the slow OS write (400ms) unwinds.
    const ac3 = new AbortController();
    let realStreamAborted = false;
    let realStreamAbortReason: unknown = null;
    let realWrites = 0;
    const realWritable = new WritableStream<Uint8Array>({
      write: () =>
        new Promise<void>((resolve) => {
          realWrites += 1;
          if (realWrites === 3) {
            setTimeout(() => ac3.abort(), 20);
            setTimeout(resolve, 400);
          } else {
            resolve();
          }
        }),
      abort: (reason) => {
        realStreamAborted = true;
        realStreamAbortReason = reason;
      },
    });

    const t2 = performance.now();
    await expect(
      encodePcmWavToWritableCooperative([left, right], sr, realWritable, {
        bitDepth: 24,
        blockSamples: 16_384,
        signal: ac3.signal,
      })
    ).rejects.toBeInstanceOf(WavEncodeAbortedError);
    const elapsed3 = performance.now() - t2;

    // Responded well before the 400ms stalled underlying write completed
    expect(elapsed3).toBeLessThan(200);
    expect(realWritable.locked).toBe(false);
    // Once the underlying write unwinds, WritableStream completes sink.abort(reason)
    await sleep(450);
    expect(realStreamAborted).toBe(true);
    expect(realStreamAbortReason).toBeInstanceOf(WavEncodeAbortedError);

    // 3b. Cancel BETWEEN blocks cleanly (between block 1 and block 2)
    const acBetween = new AbortController();
    let blocksBeforeCancel = 0;
    const betweenAbort = vi.fn(async () => {});
    const betweenClose = vi.fn(async () => {});
    await expect(
      encodePcmWavToWritableCooperative(
        [left, right],
        sr,
        {
          write: async () => {
            await sleep(2);
          },
          close: betweenClose,
          abort: betweenAbort,
        },
        {
          bitDepth: 24,
          blockSamples: 16_384,
          budgetMs: 0.01,
          signal: acBetween.signal,
          onBlockProcessed: ({ blockIndex }) => {
            blocksBeforeCancel = blockIndex + 1;
            if (blockIndex === 1) acBetween.abort();
          },
        }
      )
    ).rejects.toBeInstanceOf(WavEncodeAbortedError);
    expect(blocksBeforeCancel).toBe(2);
    expect(betweenAbort).toHaveBeenCalledTimes(1);
    expect(betweenClose).not.toHaveBeenCalled();

    // 4. Cancel during a slow sink.close()
    const ac4 = new AbortController();
    const slowCloseSink: WavWritableSink = {
      write: async () => {},
      close: async () => {
        setTimeout(() => ac4.abort(), 25);
        await sleep(5_000);
      },
      abort: async () => {},
    };
    const t3 = performance.now();
    await expect(
      encodePcmWavToWritableCooperative([left, right], sr, slowCloseSink, {
        bitDepth: 24,
        blockSamples: 16_384,
        signal: ac4.signal,
      })
    ).rejects.toBeInstanceOf(WavEncodeAbortedError);
    expect(performance.now() - t3).toBeLessThan(250);

    // 5. Pre-write cancellation still calls sink.abort() so an already-opened .crswap stream is never leaked
    const preWriteAbort = vi.fn(async () => {});
    await expect(
      encodePcmWavToWritableCooperative(
        [left, right],
        sr,
        {
          write: async () => {},
          close: async () => {},
          abort: preWriteAbort,
        },
        { shouldCancel: () => true }
      )
    ).rejects.toBeInstanceOf(WavEncodeAbortedError);
    expect(preWriteAbort).toHaveBeenCalledTimes(1);
  });

  it('preserva archivos existentes en sobrescritura fallida/cancelada, limpia archivos nuevos incompletos y maneja errores de write/close', async () => {
    const sr = 48000;
    const { left, right } = createStereoTestAudio(sr, 2.0);
    const cfg = createDefaultMixdownExportConfig({
      projectName: 'Opt15_Safety',
      mixName: 'Safety_Mix',
      sampleRate: sr,
    });
    cfg.metadata.exportDateIso = '2026-12-16T16:10:00.000Z';
    const refBuf = encodeMixdownWavSync(left, right, sr, cfg);

    // 1. Overwrite succeeds -> new content written with exact binary parity
    const previousBytes = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);
    const dirOverwriteOk = createConfigurableFsDirectory({
      initialFiles: { 'Master.wav': previousBytes },
      writeDelayMs: () => 2,
    });
    const okRes = await exportMixdownFromMaster(
      left,
      right,
      sr,
      cfg,
      {
        ...DEFAULT_MIXDOWN_STORAGE_PREFERENCES,
        directoryHandle: dirOverwriteOk as unknown as FileSystemDirectoryHandle,
        exportedFilesIndex: ['BackpressureMixdowns/Master.wav'],
      },
      {
        mixVersionId: 'opt15-over-ok',
        filenameBase: 'Master',
        allowOverwrite: true,
        triggerDownload: false,
        blockSamples: 16_384,
      }
    );
    expect(okRes.receipt.status).toBe('ok');
    expect(dirOverwriteOk.stats.maxConcurrentWrites).toBe(1);
    assertBinaryEqual(refBuf, dirOverwriteOk.publishedFiles.get('Master.wav')!.buffer as ArrayBuffer);

    // 2. Overwrite fails mid-write -> original file preserved intact, abort called, no removeEntry
    const dirOverwriteWriteErr = createConfigurableFsDirectory({
      initialFiles: { 'Master.wav': previousBytes },
      writeDelayMs: () => 2,
      failOnWriteIndex: 3,
    });
    const errOverRes = await exportMixdownFromMaster(
      left,
      right,
      sr,
      cfg,
      {
        ...DEFAULT_MIXDOWN_STORAGE_PREFERENCES,
        directoryHandle: dirOverwriteWriteErr as unknown as FileSystemDirectoryHandle,
        exportedFilesIndex: ['BackpressureMixdowns/Master.wav'],
      },
      {
        mixVersionId: 'opt15-over-err',
        filenameBase: 'Master',
        allowOverwrite: true,
        triggerDownload: false,
        blockSamples: 16_384,
      }
    );
    expect(errOverRes.receipt.status).toBe('error');
    expect(errOverRes.receipt.errorMessage).toContain('Simulated I/O write error');
    expect(dirOverwriteWriteErr.stats.aborted).toBe(true);
    expect(dirOverwriteWriteErr.stats.closed).toBe(false);
    expect(dirOverwriteWriteErr.publishedFiles.get('Master.wav')).toEqual(previousBytes);
    expect(dirOverwriteWriteErr.trace.some((e) => e.startsWith('removeEntry'))).toBe(false);

    // 3. Overwrite fails on close() -> original file preserved intact
    const dirOverwriteCloseErr = createConfigurableFsDirectory({
      initialFiles: { 'Master.wav': previousBytes },
      failOnClose: true,
    });
    const closeErrRes = await exportMixdownFromMaster(
      left,
      right,
      sr,
      cfg,
      {
        ...DEFAULT_MIXDOWN_STORAGE_PREFERENCES,
        directoryHandle: dirOverwriteCloseErr as unknown as FileSystemDirectoryHandle,
      },
      {
        mixVersionId: 'opt15-close-err',
        filenameBase: 'Master',
        allowOverwrite: true,
        triggerDownload: false,
        blockSamples: 16_384,
      }
    );
    expect(closeErrRes.receipt.status).toBe('error');
    expect(closeErrRes.receipt.errorMessage).toContain('flush/rename error');
    expect(dirOverwriteCloseErr.stats.aborted).toBe(true);
    expect(dirOverwriteCloseErr.publishedFiles.get('Master.wav')).toEqual(previousBytes);

    // 4. Cancel DURING a stalled write on a NEW file -> responds fast, aborts, removes placeholder, index untouched
    const dirNewSlowCancel = createConfigurableFsDirectory({
      writeDelayMs: (idx) => (idx === 2 ? 5_000 : 1),
    });
    const acNew = new AbortController();
    setTimeout(() => acNew.abort(), 60);
    const tStart = performance.now();
    const prefsInitial: MixdownStoragePreferences = {
      ...DEFAULT_MIXDOWN_STORAGE_PREFERENCES,
      directoryHandle: dirNewSlowCancel as unknown as FileSystemDirectoryHandle,
      exportedFilesIndex: ['BackpressureMixdowns/KeepMe.wav'],
    };
    const cancelRes = await exportMixdownFromMaster(left, right, sr, cfg, prefsInitial, {
      mixVersionId: 'opt15-cancel-slow',
      filenameBase: 'IncompleteNew',
      allowOverwrite: false,
      triggerDownload: false,
      blockSamples: 16_384,
      signal: acNew.signal,
    });
    const cancelDuration = performance.now() - tStart;
    expect(cancelDuration).toBeLessThan(600);
    expect(cancelRes.cancelled).toBe(true);
    expect(cancelRes.receipt.status).toBe('error');
    expect(dirNewSlowCancel.stats.aborted).toBe(true);
    expect(dirNewSlowCancel.stats.closed).toBe(false);
    expect(dirNewSlowCancel.publishedFiles.has('IncompleteNew.wav')).toBe(false);
    expect(cancelRes.updatedStoragePrefs.exportedFilesIndex).toEqual([
      'BackpressureMixdowns/KeepMe.wav',
    ]);
  });

  it('mantiene STOP responsivo y event loop fluido durante escritura progresiva con latencia lenta/variable', async () => {
    const sr = 48000;
    const { left, right } = createStereoTestAudio(sr, 6);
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
      name: 'Opt15_Stop_Responsiveness',
      machineId: 'tascam-244',
      sampleRate: sr,
      seedDemo: false,
    });
    await engine.play();

    const slowDir = createConfigurableFsDirectory({
      writeDelayMs: (idx) => (idx % 2 === 0 ? 6 : 2),
    });
    const cfg = createDefaultMixdownExportConfig({
      projectName: 'Opt15_Stop_Responsiveness',
      mixName: 'Slow_Concurrent',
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
    }, 2);

    const res = await exportMixdownFromMaster(
      left,
      right,
      sr,
      cfg,
      {
        ...DEFAULT_MIXDOWN_STORAGE_PREFERENCES,
        directoryHandle: slowDir as unknown as FileSystemDirectoryHandle,
      },
      {
        mixVersionId: 'opt15-stop',
        filenameBase: 'Slow_Concurrent',
        allowOverwrite: true,
        triggerDownload: false,
        blockSamples: 32_768,
        budgetMs: 0.5,
      }
    );
    clearInterval(timer);

    expect(engine.isTransportActiveOrRecording()).toBe(false);
    expect(ticks).toBeGreaterThan(5);
    expect(maxStopLatencyMs).toBeLessThan(25);
    expect(res.receipt.status).toBe('ok');
    expect(slowDir.stats.maxConcurrentWrites).toBe(1);
    expect(slowDir.publishedFiles.get('Slow_Concurrent.wav')?.byteLength).toBe(
      res.receipt.fileSizeBytes
    );

    await engine.dispose();
  });
});
