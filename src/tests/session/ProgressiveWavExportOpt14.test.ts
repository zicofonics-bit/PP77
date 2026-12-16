// @vitest-environment jsdom
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  encodePcmWav,
  encodePcmWavToWritableCooperative,
  WavEncodeAbortedError,
} from '../../audio/wavEncoder';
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
      throw new Error(`Binary mismatch at byte ${i}: a=${ua[i]} b=${ub[i]}`);
    }
  }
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

function verifyWavHeaders(
  buf: ArrayBuffer,
  sampleRate: number,
  numChannels: number,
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
  expect(view.getUint16(22, true)).toBe(numChannels);
  expect(view.getUint32(24, true)).toBe(sampleRate);
  const blockAlign = numChannels * (bitDepth / 8);
  expect(view.getUint32(28, true)).toBe(sampleRate * blockAlign);
  expect(view.getUint16(32, true)).toBe(blockAlign);
  expect(view.getUint16(34, true)).toBe(bitDepth);
  expect(tag(36)).toBe('data');
  expect(view.getUint32(40, true)).toBe(frames * blockAlign);
}

/**
 * Simulated FileSystemDirectoryHandle with Chromium .crswap semantics:
 * writes go to a staging buffer/swap and are only published to `publishedFiles` on `close()`.
 * `abort()` discards staging without touching any pre-existing published file.
 */
function createSimulatedFsDirectoryHandle(rootName = 'Mixdowns') {
  const publishedFiles = new Map<string, Uint8Array>();
  const subdirs = new Map<string, ReturnType<typeof createSimulatedFsDirectoryHandle>>();
  const trace: Array<{ event: string; name: string; bytes?: number }> = [];

  const handle = {
    kind: 'directory' as const,
    name: rootName,
    publishedFiles,
    trace,
    getDirectoryHandle: async (name: string, opts?: { create?: boolean }) => {
      let sub = subdirs.get(name);
      if (!sub) {
        if (!opts?.create) {
          throw new DOMException(`Directory ${name} not found`, 'NotFoundError');
        }
        sub = createSimulatedFsDirectoryHandle(name);
        subdirs.set(name, sub);
      }
      return sub as unknown as FileSystemDirectoryHandle;
    },
    getFileHandle: async (name: string, opts?: { create?: boolean }) => {
      if (!publishedFiles.has(name) && !opts?.create) {
        throw new DOMException(`File ${name} not found`, 'NotFoundError');
      }
      if (!publishedFiles.has(name) && opts?.create) {
        // Simulates Chromium creating an empty placeholder entry on { create: true }
        publishedFiles.set(name, new Uint8Array(0));
        trace.push({ event: 'create-entry', name });
      }
      return {
        kind: 'file' as const,
        name,
        createWritable: async () => {
          const chunks: Uint8Array[] = [];
          let closed = false;
          let aborted = false;
          trace.push({ event: 'createWritable', name });
          return {
            write: async (data: Uint8Array) => {
              if (closed || aborted) throw new Error('Stream already closed or aborted');
              const copy = new Uint8Array(data.byteLength);
              copy.set(data);
              chunks.push(copy);
              trace.push({ event: 'write', name, bytes: data.byteLength });
            },
            close: async () => {
              if (closed || aborted) throw new Error('Stream already closed or aborted');
              closed = true;
              publishedFiles.set(name, concatUint8Arrays(chunks));
              trace.push({ event: 'close', name });
            },
            abort: async () => {
              if (closed) return;
              aborted = true;
              chunks.length = 0;
              trace.push({ event: 'abort', name });
            },
          };
        },
      };
    },
    removeEntry: async (name: string) => {
      publishedFiles.delete(name);
      trace.push({ event: 'removeEntry', name });
    },
  };

  return handle;
}

/**
 * Node.js real-disk FileSystemDirectoryHandle adapter using atomic .crswap staging
 * to avoid keeping chunks in JS heap during 10/30/60 min benchmarks.
 */
function createDiskBackedFsDirectoryHandle(baseDir: string) {
  let writeCallCount = 0;

  const dirHandle = {
    name: path.basename(baseDir),
    getWriteCallCount: () => writeCallCount,
    getDirectoryHandle: async (name: string, opts?: { create?: boolean }) => {
      const subPath = path.join(baseDir, name);
      if (opts?.create) {
        await fs.mkdir(subPath, { recursive: true });
      } else {
        await fs.stat(subPath);
      }
      return createDiskBackedFsDirectoryHandle(subPath) as unknown as FileSystemDirectoryHandle;
    },
    getFileHandle: async (name: string, opts?: { create?: boolean }) => {
      const targetPath = path.join(baseDir, name);
      if (!opts?.create) {
        await fs.stat(targetPath);
      }
      return {
        name,
        createWritable: async () => {
          const swapPath = `${targetPath}.${Date.now()}.crswap`;
          const fh = await fs.open(swapPath, 'w');
          let closed = false;
          let aborted = false;
          return {
            write: async (data: Uint8Array) => {
              writeCallCount += 1;
              await fh.write(data, 0, data.byteLength);
            },
            close: async () => {
              if (closed || aborted) return;
              closed = true;
              await fh.close();
              await fs.rename(swapPath, targetPath);
            },
            abort: async () => {
              if (closed || aborted) return;
              aborted = true;
              await fh.close().catch(() => {});
              await fs.unlink(swapPath).catch(() => {});
            },
          };
        },
      };
    },
    removeEntry: async (name: string) => {
      await fs.unlink(path.join(baseDir, name)).catch(() => {});
    },
  };

  return dirHandle;
}

describe('Optimización 14 — Escritura WAV progresiva por bloques y reducción de memoria máxima', () => {
  it('garantiza paridad binaria exacta en mono/estéreo, 16/24/32-bit float, 44.1/48 kHz, con/sin dither, metadatos BWF/iXML/LIST-INFO y padding impar', async () => {
    const metadataBase = {
      projectName: 'Opt14_Parity_Project',
      mixName: 'Parity_Mix',
      artist: 'C.A.S.E. Lab',
      album: 'CrO2 Master',
      versionNumber: 7,
      exportDateIso: '2026-12-16T14:00:00.000Z',
      comments: 'Validación paridad binaria Opt 14',
    };

    for (const sr of [44100, 48000] as const) {
      // Odd sample count (100_003) exercises odd-length 24-bit mono RIFF padding + multi-block boundaries
      const { left, right } = createStereoPair(sr, 100_003 / sr);

      for (const bitDepth of [16, 24, 32] as const) {
        for (const dither of [false, true]) {
          // 1. Direct encodePcmWavToWritableCooperative parity for mono & stereo
          for (const channels of [[left], [left, right]] as const) {
            const syncBuf = encodePcmWav(channels, sr, {
              bitDepth,
              dither,
              metadata: metadataBase,
            });
            const chunks: Uint8Array[] = [];
            let closed = false;
            const streamRes = await encodePcmWavToWritableCooperative(
              channels,
              sr,
              {
                write: async (data) => {
                  const copy = new Uint8Array(data.byteLength);
                  copy.set(data);
                  chunks.push(copy);
                },
                close: async () => {
                  closed = true;
                },
              },
              {
                bitDepth,
                dither,
                metadata: metadataBase,
                blockSamples: 4096,
                budgetMs: 0.01,
              }
            );

            expect(closed).toBe(true);
            expect(chunks.length).toBeGreaterThan(3);
            expect(chunks[0].byteLength).toBe(44); // Header written first
            const streamed = concatUint8Arrays(chunks);
            expect(streamRes.totalByteLength).toBe(syncBuf.byteLength);
            assertBinaryEqual(syncBuf, streamed.buffer);
            verifyWavHeaders(streamed.buffer, sr, channels.length, bitDepth, left.length);

            const decoded = decodePcmWav(streamed.buffer);
            expect(decoded.sampleRate).toBe(sr);
            expect(decoded.bitDepth).toBe(bitDepth);
            expect(decoded.numChannels).toBe(channels.length);
            expect(decoded.channels[0].length).toBe(left.length);
          }

          // 2. End-to-end exportMixdownFromMaster parity (directoryHandle vs buffered fallback)
          const cfg: MixdownExportConfig = {
            ...createDefaultMixdownExportConfig({
              projectName: metadataBase.projectName,
              mixName: metadataBase.mixName,
              versionNumber: metadataBase.versionNumber,
              sampleRate: sr,
            }),
            format: 'wav',
            wavBitDepth: bitDepth,
            dither,
            metadata: metadataBase,
          };

          const simDir = createSimulatedFsDirectoryHandle('MasterDir');
          const prefsDir: MixdownStoragePreferences = {
            ...DEFAULT_MIXDOWN_STORAGE_PREFERENCES,
            directoryHandle: simDir as unknown as FileSystemDirectoryHandle,
            exportedFilesIndex: [],
          };

          const progUpdates: number[] = [];
          const progRes = await exportMixdownFromMaster(left, right, sr, cfg, prefsDir, {
            mixVersionId: 'ver-parity',
            filenameBase: `parity-${sr}-${bitDepth}-${dither}`,
            allowOverwrite: true,
            triggerDownload: false,
            blockSamples: 8192,
            budgetMs: 0.01,
            onProgress: (p) => progUpdates.push(p),
          });

          expect(progRes.receipt.status).toBe('ok');
          expect(progRes.receipt.storageLocation).toBe('directory-handle');
          expect(progRes.blob).toBeNull();
          expect(progRes.bytes).toBeNull();
          expect(progRes.updatedStoragePrefs.exportedFilesIndex).toEqual([
            progRes.receipt.targetPath,
          ]);
          expect(progUpdates[progUpdates.length - 1]).toBe(1);
          expect(progUpdates.some((p) => p > 0.5 && p < 1)).toBe(true);

          const syncMasterBuf = encodeMixdownWavSync(left, right, sr, cfg);
          const writtenFile = simDir.publishedFiles.get(progRes.receipt.filename)!;
          expect(writtenFile).toBeDefined();
          expect(progRes.receipt.fileSizeBytes).toBe(syncMasterBuf.byteLength);
          assertBinaryEqual(syncMasterBuf, writtenFile.buffer);
        }
      }
    }

    // 3. Cross-rate resampling (48k -> 44.1k) parity between buffered and progressive export
    const { left: src48L, right: src48R } = createStereoPair(48000, 0.8);
    const cfgResample: MixdownExportConfig = {
      ...createDefaultMixdownExportConfig({
        projectName: metadataBase.projectName,
        mixName: 'Resample_48_441',
        sampleRate: 44100,
      }),
      format: 'wav',
      wavBitDepth: 24,
      dither: true,
      metadata: metadataBase,
    };
    const simDirResample = createSimulatedFsDirectoryHandle('ResampleDir');
    const resProg = await exportMixdownFromMaster(
      src48L,
      src48R,
      48000,
      cfgResample,
      {
        ...DEFAULT_MIXDOWN_STORAGE_PREFERENCES,
        directoryHandle: simDirResample as unknown as FileSystemDirectoryHandle,
      },
      {
        mixVersionId: 'ver-resample',
        filenameBase: 'resample-check',
        allowOverwrite: true,
        triggerDownload: false,
      }
    );
    const resBuf = await exportMixdownFromMaster(
      src48L,
      src48R,
      48000,
      cfgResample,
      DEFAULT_MIXDOWN_STORAGE_PREFERENCES,
      {
        mixVersionId: 'ver-resample',
        filenameBase: 'resample-check',
        allowOverwrite: true,
        triggerDownload: false,
      }
    );
    expect(resBuf.bytes).not.toBeNull();
    assertBinaryEqual(
      resBuf.bytes!.buffer,
      simDirResample.publishedFiles.get('resample-check.wav')!.buffer
    );
    expect(resProg.receipt.sampleRate).toBe(44100);
    expect(resProg.receipt.metrics).toEqual(resBuf.receipt.metrics);
  }, 45_000);

  it('mantiene orden exacto de muestras y continuidad entre fronteras de bloque no alineadas', async () => {
    const sr = 48000;
    const n = 5000;
    const left = new Float32Array(n);
    const right = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      left[i] = ((i % 200) - 100) / 100; // asymmetric ramp
      right[i] = -(((i * 3) % 200) - 100) / 120;
    }

    const chunks: Uint8Array[] = [];
    await encodePcmWavToWritableCooperative(
      [left, right],
      sr,
      {
        write: async (data) => {
          const copy = new Uint8Array(data.byteLength);
          copy.set(data);
          chunks.push(copy);
        },
        close: async () => {},
      },
      {
        bitDepth: 32,
        dither: false,
        blockSamples: 333, // intentionally non-power-of-two boundary
        budgetMs: 0.01,
      }
    );

    const combined = concatUint8Arrays(chunks);
    const ref = encodePcmWav([left, right], sr, { bitDepth: 32, dither: false });
    assertBinaryEqual(ref, combined.buffer);

    const decoded = decodePcmWav(combined.buffer);
    for (let i = 0; i < n; i++) {
      expect(decoded.channels[0][i]).toBe(left[i]);
      expect(decoded.channels[1][i]).toBe(right[i]);
    }
  });

  it('soporta showSaveFilePicker, FileSystemWritableFileStream directo y fallbacks (download, reuseWavBuffer, FLAC, MP3)', async () => {
    const sr = 48000;
    const { left, right } = createStereoPair(sr, 0.6);
    const cfg = createDefaultMixdownExportConfig({
      projectName: 'Opt14_Destinations',
      mixName: 'Dest_Test',
      sampleRate: sr,
    });
    cfg.metadata.exportDateIso = '2026-12-16T14:15:00.000Z';
    const refBuf = encodeMixdownWavSync(left, right, sr, cfg);

    // 1. showSaveFilePicker progressive write
    const pickerChunks: Uint8Array[] = [];
    let pickerClosed = false;
    const pickerAbortSpy = vi.fn(async () => {});
    const originalPicker = (window as unknown as { showSaveFilePicker?: unknown })
      .showSaveFilePicker;
    (window as unknown as { showSaveFilePicker?: unknown }).showSaveFilePicker = vi.fn(
      async () => ({
        name: 'PickerChosenName.wav',
        createWritable: async () => ({
          write: async (data: Uint8Array) => {
            const copy = new Uint8Array(data.byteLength);
            copy.set(data);
            pickerChunks.push(copy);
          },
          close: async () => {
            pickerClosed = true;
          },
          abort: pickerAbortSpy,
        }),
      })
    );

    try {
      const pickerRes = await exportMixdownFromMaster(
        left,
        right,
        sr,
        cfg,
        DEFAULT_MIXDOWN_STORAGE_PREFERENCES,
        {
          mixVersionId: 'mix-picker',
          filenameBase: 'IgnoredSuggested',
          useSaveFilePicker: true,
          triggerDownload: false,
          blockSamples: 4096,
          budgetMs: 0.01,
        }
      );

      expect(pickerRes.receipt.status).toBe('ok');
      expect(pickerRes.receipt.storageLocation).toBe('file-picker');
      expect(pickerRes.receipt.targetPath).toContain('PickerChosenName.wav');
      expect(pickerRes.blob).toBeNull();
      expect(pickerRes.bytes).toBeNull();
      expect(pickerClosed).toBe(true);
      expect(pickerAbortSpy).not.toHaveBeenCalled();
      expect(pickerChunks.length).toBeGreaterThan(3);
      assertBinaryEqual(refBuf, concatUint8Arrays(pickerChunks).buffer);
      expect(pickerRes.updatedStoragePrefs.exportedFilesIndex).toContain(
        pickerRes.receipt.targetPath
      );

      // 1b. showSaveFilePicker user cancel inside OS dialog
      (window as unknown as { showSaveFilePicker?: unknown }).showSaveFilePicker = vi.fn(
        async () => {
          throw new DOMException('User cancelled', 'AbortError');
        }
      );
      const pickerCancelRes = await exportMixdownFromMaster(
        left,
        right,
        sr,
        cfg,
        DEFAULT_MIXDOWN_STORAGE_PREFERENCES,
        {
          mixVersionId: 'mix-picker-cancel',
          filenameBase: 'CancelledPicker',
          useSaveFilePicker: true,
          triggerDownload: false,
        }
      );
      expect(pickerCancelRes.receipt.status).toBe('error');
      expect(pickerCancelRes.receipt.errorMessage).toContain('selector de archivos');
      expect(pickerCancelRes.updatedStoragePrefs.exportedFilesIndex).toEqual([]);
    } finally {
      (window as unknown as { showSaveFilePicker?: unknown }).showSaveFilePicker = originalPicker;
    }

    // 2. Direct FileSystemWritableFileStream (writableStream option)
    const directChunks: Uint8Array[] = [];
    let directClosed = false;
    const directRes = await exportMixdownFromMaster(
      left,
      right,
      sr,
      cfg,
      DEFAULT_MIXDOWN_STORAGE_PREFERENCES,
      {
        mixVersionId: 'mix-direct-stream',
        filenameBase: 'DirectStream',
        triggerDownload: false,
        blockSamples: 4096,
        writableStream: {
          write: async (data: Uint8Array) => {
            const copy = new Uint8Array(data.byteLength);
            copy.set(data);
            directChunks.push(copy);
          },
          close: async () => {
            directClosed = true;
          },
          abort: async () => {},
        },
      }
    );
    expect(directRes.receipt.status).toBe('ok');
    expect(directRes.blob).toBeNull();
    expect(directRes.bytes).toBeNull();
    expect(directClosed).toBe(true);
    expect(directChunks.length).toBeGreaterThan(3);
    assertBinaryEqual(refBuf, concatUint8Arrays(directChunks).buffer);

    // 3. Fallback when reuseWavBuffer is passed even with directoryHandle
    const simDirFallback = createSimulatedFsDirectoryHandle('FallbackDir');
    const reusable = new ArrayBuffer(refBuf.byteLength);
    const reuseRes = await exportMixdownFromMaster(
      left,
      right,
      sr,
      cfg,
      {
        ...DEFAULT_MIXDOWN_STORAGE_PREFERENCES,
        directoryHandle: simDirFallback as unknown as FileSystemDirectoryHandle,
      },
      {
        mixVersionId: 'mix-reuse',
        filenameBase: 'ReuseFallback',
        allowOverwrite: true,
        triggerDownload: false,
        reuseWavBuffer: reusable,
      }
    );
    expect(reuseRes.receipt.status).toBe('ok');
    expect(reuseRes.bytes?.buffer).toBe(reusable);
    expect(reuseRes.blob).not.toBeNull();

    // 4. FLAC and MP3 keep existing buffered behavior unchanged even with directoryHandle
    const flacRes = await exportMixdownFromMaster(
      left,
      right,
      sr,
      { ...cfg, format: 'flac', flacBitDepth: 24 },
      {
        ...DEFAULT_MIXDOWN_STORAGE_PREFERENCES,
        directoryHandle: simDirFallback as unknown as FileSystemDirectoryHandle,
      },
      {
        mixVersionId: 'mix-flac',
        filenameBase: 'KeepFlac',
        allowOverwrite: true,
        triggerDownload: false,
      }
    );
    expect(flacRes.receipt.status).toBe('ok');
    expect(flacRes.bytes).not.toBeNull();
    expect(flacRes.blob).not.toBeNull();
    expect(simDirFallback.publishedFiles.has('KeepFlac.flac')).toBe(true);
  });

  it('aborta escritura sin publicar archivos incompletos ante cancelación o error de E/S y preserva archivos previos al sobrescribir', async () => {
    const sr = 48000;
    const { left, right } = createStereoPair(sr, 12); // ~12s -> ~9 blocks @ 65536

    const cfg = createDefaultMixdownExportConfig({
      projectName: 'Opt14_Abort',
      mixName: 'Abort_Check',
      sampleRate: sr,
    });
    cfg.metadata.exportDateIso = '2026-12-16T14:30:00.000Z';

    // 1. Cancel mid-stream on NEW file -> abort() called, close() NOT called, removeEntry cleans placeholder, index unchanged
    const simDir = createSimulatedFsDirectoryHandle('AbortDir');
    const prefs: MixdownStoragePreferences = {
      ...DEFAULT_MIXDOWN_STORAGE_PREFERENCES,
      directoryHandle: simDir as unknown as FileSystemDirectoryHandle,
      exportedFilesIndex: ['AbortDir/Previous.wav'],
    };

    const ac = new AbortController();
    let wavBlocks = 0;
    const cancelNew = await exportMixdownFromMaster(left, right, sr, cfg, prefs, {
      mixVersionId: 'mix-cancel-new',
      filenameBase: 'CancelledNew',
      allowOverwrite: false,
      triggerDownload: false,
      signal: ac.signal,
      blockSamples: 65_536,
      budgetMs: 0.01,
      onWavBlockProcessed: ({ blockIndex }) => {
        wavBlocks = blockIndex + 1;
        if (blockIndex === 2) ac.abort();
      },
    });

    expect(wavBlocks).toBe(3);
    expect(cancelNew.cancelled).toBe(true);
    expect(cancelNew.receipt.status).toBe('error');
    expect(cancelNew.receipt.fileSizeBytes).toBe(0);
    expect(cancelNew.updatedStoragePrefs.exportedFilesIndex).toEqual(['AbortDir/Previous.wav']);
    expect(simDir.publishedFiles.has('CancelledNew.wav')).toBe(false);
    expect(simDir.trace.some((e) => e.event === 'write')).toBe(true);
    expect(simDir.trace.some((e) => e.event === 'abort')).toBe(true);
    expect(simDir.trace.some((e) => e.event === 'close')).toBe(false);
    expect(simDir.trace.some((e) => e.event === 'removeEntry')).toBe(true);

    // 2. Cancel mid-stream while OVERWRITING existing file -> original intact, abort() called, close() NOT called, removeEntry NOT called
    const simOverwriteDir = createSimulatedFsDirectoryHandle('OverwriteAbortDir');
    const originalContent = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x99, 0x88, 0x77]);
    simOverwriteDir.publishedFiles.set('Existing.wav', originalContent);

    const acOver = new AbortController();
    const cancelOverwrite = await exportMixdownFromMaster(
      left,
      right,
      sr,
      cfg,
      {
        ...DEFAULT_MIXDOWN_STORAGE_PREFERENCES,
        directoryHandle: simOverwriteDir as unknown as FileSystemDirectoryHandle,
      },
      {
        mixVersionId: 'mix-cancel-overwrite',
        filenameBase: 'Existing',
        allowOverwrite: true,
        triggerDownload: false,
        signal: acOver.signal,
        blockSamples: 65_536,
        budgetMs: 0.01,
        onWavBlockProcessed: ({ blockIndex }) => {
          if (blockIndex === 1) acOver.abort();
        },
      }
    );

    expect(cancelOverwrite.cancelled).toBe(true);
    expect(simOverwriteDir.publishedFiles.get('Existing.wav')).toEqual(originalContent);
    expect(simOverwriteDir.trace.some((e) => e.event === 'abort')).toBe(true);
    expect(simOverwriteDir.trace.some((e) => e.event === 'close')).toBe(false);
    expect(simOverwriteDir.trace.some((e) => e.event === 'removeEntry')).toBe(false);

    // 3. Disk write error mid-stream -> aborts cleanly without close()
    const abortSpy = vi.fn(async () => {});
    const closeSpy = vi.fn(async () => {});
    let writes = 0;
    const errRes = await exportMixdownFromMaster(
      left,
      right,
      sr,
      cfg,
      DEFAULT_MIXDOWN_STORAGE_PREFERENCES,
      {
        mixVersionId: 'mix-io-error',
        filenameBase: 'IoError',
        triggerDownload: false,
        blockSamples: 65_536,
        writableStream: {
          write: async () => {
            writes += 1;
            if (writes === 3) throw new Error('Disk quota exceeded');
          },
          close: closeSpy,
          abort: abortSpy,
        },
      }
    );
    expect(errRes.receipt.status).toBe('error');
    expect(errRes.receipt.errorMessage).toContain('Disk quota exceeded');
    expect(abortSpy).toHaveBeenCalledTimes(1);
    expect(closeSpy).not.toHaveBeenCalled();

    // 4. Direct encodePcmWavToWritableCooperative cancellation throws WavEncodeAbortedError
    const directAbort = vi.fn(async () => {});
    const directClose = vi.fn(async () => {});
    let blocksSeen = 0;
    await expect(
      encodePcmWavToWritableCooperative(
        [left, right],
        sr,
        {
          write: async () => {},
          close: directClose,
          abort: directAbort,
        },
        {
          bitDepth: 24,
          dither: true,
          blockSamples: 65_536,
          budgetMs: 0.01,
          shouldCancel: () => blocksSeen >= 2,
          onBlockProcessed: () => {
            blocksSeen += 1;
          },
        }
      )
    ).rejects.toBeInstanceOf(WavEncodeAbortedError);
    expect(directAbort).toHaveBeenCalledTimes(1);
    expect(directClose).not.toHaveBeenCalled();
  });

  it('mantiene STOP responsivo y event loop fluido durante exportación WAV progresiva concurrente', async () => {
    const sr = 48000;
    const { left, right } = createStereoPair(sr, 45);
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
      name: 'Opt14_Stop_Responsiveness',
      machineId: 'tascam-244',
      sampleRate: sr,
      seedDemo: false,
    });
    await engine.play();
    expect(engine.isTransportActiveOrRecording()).toBe(true);

    const simDir = createSimulatedFsDirectoryHandle('ConcurrentDir');
    const cfg = createDefaultMixdownExportConfig({
      projectName: 'Opt14_Stop_Responsiveness',
      mixName: 'Concurrent_Progressive',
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
        directoryHandle: simDir as unknown as FileSystemDirectoryHandle,
      },
      {
        mixVersionId: 'mix-opt14-conc',
        filenameBase: 'Concurrent_Progressive',
        allowOverwrite: true,
        triggerDownload: false,
        blockSamples: 65_536,
        budgetMs: 0.5,
      }
    );
    clearInterval(timer);

    expect(engine.isTransportActiveOrRecording()).toBe(false);
    expect(ticks).toBeGreaterThan(0);
    expect(maxStopLatencyMs).toBeLessThan(25);
    expect(res.receipt.status).toBe('ok');
    expect(res.receipt.storageLocation).toBe('directory-handle');
    expect(res.blob).toBeNull();
    expect(res.bytes).toBeNull();
    const writeEvents = simDir.trace.filter((e) => e.event === 'write');
    expect(writeEvents.length).toBeGreaterThan(20);
    expect(simDir.publishedFiles.get('Concurrent_Progressive.wav')?.byteLength).toBe(
      res.receipt.fileSizeBytes
    );

    await engine.dispose();
  }, 30_000);

  it('compara memoria RSS/heap/ArrayBuffers y tiempos entre ruta en memoria (Opt 12/13) y escritura WAV progresiva (Opt 14) en 10 y 30 min @ 48 kHz', async () => {
    const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'case-opt14-bench-'));
    try {
      const runProgressiveDiskBench = async (minutes: number) => {
        const sr = 48000 as const;
        let pair: { left: Float32Array; right: Float32Array } | null = createStereoPair(
          sr,
          minutes * 60
        );
        const frames = pair.left.length;
        const cfg = createDefaultMixdownExportConfig({
          projectName: `Opt14_Bench_${minutes}m`,
          mixName: `Master_${minutes}m`,
          sampleRate: sr,
        });
        cfg.metadata.exportDateIso = '2026-12-16T15:00:00.000Z';

        const diskDir = createDiskBackedFsDirectoryHandle(tmpRoot);
        const prefs: MixdownStoragePreferences = {
          ...DEFAULT_MIXDOWN_STORAGE_PREFERENCES,
          directoryHandle: diskDir as unknown as FileSystemDirectoryHandle,
        };

        const memStart = process.memoryUsage();
        let peakRss = memStart.rss;
        let peakHeap = memStart.heapUsed;
        let peakArrayBuffers = memStart.arrayBuffers;
        const sampleMem = () => {
          const m = process.memoryUsage();
          if (m.rss > peakRss) peakRss = m.rss;
          if (m.heapUsed > peakHeap) peakHeap = m.heapUsed;
          if (m.arrayBuffers > peakArrayBuffers) peakArrayBuffers = m.arrayBuffers;
        };

        let blocksWritten = 0;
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
        const res = await exportMixdownFromMaster(pair.left, pair.right, sr, cfg, prefs, {
          mixVersionId: `bench-${minutes}m`,
          filenameBase: `bench_prog_${minutes}m`,
          allowOverwrite: true,
          triggerDownload: false,
          blockSamples: 65_536,
          budgetMs: 5,
          onWavBlockProcessed: ({ yielded, sliceElapsedMs }) => {
            blocksWritten += 1;
            if (sliceElapsedMs > maxSliceMs) maxSliceMs = sliceElapsedMs;
            if (yielded) sampleMem();
          },
        });
        const totalMs = performance.now() - t0;
        clearInterval(timer);
        sampleMem();

        expect(res.receipt.status).toBe('ok');
        expect(res.blob).toBeNull();
        expect(res.bytes).toBeNull();

        const filePath = path.join(tmpRoot, `bench_prog_${minutes}m.wav`);
        const stat = await fs.stat(filePath);
        expect(stat.size).toBe(res.receipt.fileSizeBytes);
        expect(stat.size).toBeGreaterThan(frames * 6);

        // Verify RIFF header directly on disk
        const fh = await fs.open(filePath, 'r');
        const headBuf = Buffer.alloc(44);
        await fh.read(headBuf, 0, 44, 0);
        await fh.close();
        const hv = new DataView(headBuf.buffer, headBuf.byteOffset, 44);
        expect(headBuf.subarray(0, 4).toString('ascii')).toBe('RIFF');
        expect(hv.getUint32(4, true)).toBe(stat.size - 8);
        expect(headBuf.subarray(8, 12).toString('ascii')).toBe('WAVE');
        expect(hv.getUint32(40, true)).toBe(frames * 6);

        await fs.unlink(filePath).catch(() => {});
        pair = null;

        return {
          minutes,
          frames,
          wavBytes: res.receipt.fileSizeBytes,
          blocksWritten,
          writeCalls: diskDir.getWriteCallCount(),
          totalMs: Number(totalMs.toFixed(2)),
          maxSliceMs: Number(maxSliceMs.toFixed(2)),
          maxLagMs: Number(maxLagMs.toFixed(2)),
          peakRssMB: Number((peakRss / (1024 * 1024)).toFixed(1)),
          peakHeapUsedMB: Number((peakHeap / (1024 * 1024)).toFixed(1)),
          peakArrayBuffersMB: Number((peakArrayBuffers / (1024 * 1024)).toFixed(2)),
          peakArrayBuffersDeltaMB: Number(
            ((peakArrayBuffers - memStart.arrayBuffers) / (1024 * 1024)).toFixed(2)
          ),
        };
      };

      const runBufferedBaselineBench = async (minutes: number) => {
        const sr = 48000 as const;
        let pair: { left: Float32Array; right: Float32Array } | null = createStereoPair(
          sr,
          minutes * 60
        );
        const cfg = createDefaultMixdownExportConfig({
          projectName: `Opt14_Legacy_${minutes}m`,
          mixName: `Master_${minutes}m`,
          sampleRate: sr,
        });
        cfg.metadata.exportDateIso = '2026-12-16T15:00:00.000Z';

        const memStart = process.memoryUsage();
        let peakRss = memStart.rss;
        let peakHeap = memStart.heapUsed;
        let peakArrayBuffers = memStart.arrayBuffers;
        const sampleMem = () => {
          const m = process.memoryUsage();
          if (m.rss > peakRss) peakRss = m.rss;
          if (m.heapUsed > peakHeap) peakHeap = m.heapUsed;
          if (m.arrayBuffers > peakArrayBuffers) peakArrayBuffers = m.arrayBuffers;
        };

        const t0 = performance.now();
        let encoded = await encodeMasterAudioForExport(pair.left, pair.right, sr, cfg, {
          blockSamples: 65_536,
          budgetMs: 5,
          onWavBlockProcessed: ({ yielded }) => {
            if (yielded) sampleMem();
          },
        });
        sampleMem();
        const totalMs = performance.now() - t0;
        const wavBytes = encoded.bytes.byteLength;
        encoded = null as unknown as typeof encoded;
        pair = null;

        return {
          minutes,
          wavBytes,
          totalMs: Number(totalMs.toFixed(2)),
          peakRssMB: Number((peakRss / (1024 * 1024)).toFixed(1)),
          peakHeapUsedMB: Number((peakHeap / (1024 * 1024)).toFixed(1)),
          peakArrayBuffersMB: Number((peakArrayBuffers / (1024 * 1024)).toFixed(2)),
          peakArrayBuffersDeltaMB: Number(
            ((peakArrayBuffers - memStart.arrayBuffers) / (1024 * 1024)).toFixed(2)
          ),
        };
      };

      // 10 min comparison
      const prog10 = await runProgressiveDiskBench(10);
      await new Promise((r) => setTimeout(r, 50));
      const buf10 = await runBufferedBaselineBench(10);
      console.info('[OPT14_BENCH_10M_COMPARISON]', JSON.stringify({ progressive: prog10, buffered: buf10 }));
      expect(prog10.peakArrayBuffersDeltaMB).toBeLessThan(buf10.peakArrayBuffersDeltaMB * 0.25);

      await new Promise((r) => setTimeout(r, 50));

      // 30 min comparison
      const prog30 = await runProgressiveDiskBench(30);
      await new Promise((r) => setTimeout(r, 50));
      const freeBeforeBuf30 = os.freemem() / (1024 * 1024);
      const buf30 = freeBeforeBuf30 >= 1450 ? await runBufferedBaselineBench(30) : null;
      console.info(
        '[OPT14_BENCH_30M_COMPARISON]',
        JSON.stringify({ progressive: prog30, buffered: buf30, freeBeforeBuf30 })
      );
      expect(prog30.peakArrayBuffersDeltaMB).toBeLessThan(40);
      if (buf30) {
        expect(prog30.peakArrayBuffersDeltaMB).toBeLessThan(buf30.peakArrayBuffersDeltaMB * 0.2);
      }
    } finally {
      await fs.rm(tmpRoot, { recursive: true, force: true }).catch(() => {});
    }
  }, 300_000);

  it('ejecuta exportación WAV progresiva de 60 min @ 48 kHz sin asignar ArrayBuffer completo de ~1.04 GB', async () => {
    const freeBefore60 = os.freemem() / (1024 * 1024);
    if (freeBefore60 < 1450) {
      console.info('[OPT14_BENCH_60M_SKIPPED]', JSON.stringify({ freeBefore60 }));
      return;
    }

    const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'case-opt14-60m-'));
    try {
      const sr = 48000 as const;
      let pair: { left: Float32Array; right: Float32Array } | null = createStereoPair(sr, 60 * 60);
      const frames = pair.left.length;
      const cfg = createDefaultMixdownExportConfig({
        projectName: 'Opt14_Bench_60m',
        mixName: 'Master_60m',
        sampleRate: sr,
      });
      cfg.metadata.exportDateIso = '2026-12-16T15:00:00.000Z';

      const diskDir = createDiskBackedFsDirectoryHandle(tmpRoot);
      const prefs: MixdownStoragePreferences = {
        ...DEFAULT_MIXDOWN_STORAGE_PREFERENCES,
        directoryHandle: diskDir as unknown as FileSystemDirectoryHandle,
      };

      const memStart = process.memoryUsage();
      let peakRss = memStart.rss;
      let peakHeap = memStart.heapUsed;
      let peakArrayBuffers = memStart.arrayBuffers;
      const sampleMem = () => {
        const m = process.memoryUsage();
        if (m.rss > peakRss) peakRss = m.rss;
        if (m.heapUsed > peakHeap) peakHeap = m.heapUsed;
        if (m.arrayBuffers > peakArrayBuffers) peakArrayBuffers = m.arrayBuffers;
      };

      let blocksWritten = 0;
      let maxSliceMs = 0;
      const t0 = performance.now();
      const res = await exportMixdownFromMaster(pair.left, pair.right, sr, cfg, prefs, {
        mixVersionId: 'bench-60m',
        filenameBase: 'bench_prog_60m',
        allowOverwrite: true,
        triggerDownload: false,
        blockSamples: 65_536,
        budgetMs: 5,
        onWavBlockProcessed: ({ yielded, sliceElapsedMs }) => {
          blocksWritten += 1;
          if (sliceElapsedMs > maxSliceMs) maxSliceMs = sliceElapsedMs;
          if (yielded) sampleMem();
        },
      });
      const totalMs = performance.now() - t0;
      sampleMem();

      expect(res.receipt.status).toBe('ok');
      expect(res.blob).toBeNull();
      expect(res.bytes).toBeNull();

      const filePath = path.join(tmpRoot, 'bench_prog_60m.wav');
      const stat = await fs.stat(filePath);
      const cfg60Empty = createDefaultMixdownExportConfig({
        projectName: 'Opt14_Bench_60m',
        mixName: 'Master_60m',
        sampleRate: sr,
      });
      cfg60Empty.metadata.exportDateIso = '2026-12-16T15:00:00.000Z';
      const headerAndMetaOverhead = encodeMixdownWavSync(
        new Float32Array(0),
        new Float32Array(0),
        sr,
        cfg60Empty
      ).byteLength;

      expect(stat.size).toBe(res.receipt.fileSizeBytes);
      expect(res.receipt.fileSizeBytes).toBe(frames * 6 + headerAndMetaOverhead);

      const fh = await fs.open(filePath, 'r');
      const headBuf = Buffer.alloc(44);
      await fh.read(headBuf, 0, 44, 0);
      await fh.close();
      const hv = new DataView(headBuf.buffer, headBuf.byteOffset, 44);
      expect(headBuf.subarray(0, 4).toString('ascii')).toBe('RIFF');
      expect(hv.getUint32(4, true)).toBe(stat.size - 8);
      expect(hv.getUint32(40, true)).toBe(frames * 6);

      await fs.unlink(filePath).catch(() => {});
      pair = null;

      const summary = {
        freeBefore60MB: Number(freeBefore60.toFixed(1)),
        minutes: 60,
        frames,
        wavBytes: res.receipt.fileSizeBytes,
        blocksWritten,
        writeCalls: diskDir.getWriteCallCount(),
        totalMs: Number(totalMs.toFixed(2)),
        maxSliceMs: Number(maxSliceMs.toFixed(2)),
        peakRssMB: Number((peakRss / (1024 * 1024)).toFixed(1)),
        peakHeapUsedMB: Number((peakHeap / (1024 * 1024)).toFixed(1)),
        peakArrayBuffersMB: Number((peakArrayBuffers / (1024 * 1024)).toFixed(2)),
        peakArrayBuffersDeltaMB: Number(
          ((peakArrayBuffers - memStart.arrayBuffers) / (1024 * 1024)).toFixed(2)
        ),
      };
      console.info('[OPT14_BENCH_60M_PROGRESSIVE]', JSON.stringify(summary));
      expect(summary.peakArrayBuffersDeltaMB).toBeLessThan(50);
    } finally {
      await fs.rm(tmpRoot, { recursive: true, force: true }).catch(() => {});
    }
  }, 420_000);
});
