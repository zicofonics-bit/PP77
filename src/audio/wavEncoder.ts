import { PROJECT_PCM_BIT_DEPTH } from './AudioStandard';

export type SupportedWavBitDepth = 16 | 24 | 32;

export interface WavMetadataOptions {
  projectName?: string;
  mixName?: string;
  artist?: string;
  album?: string;
  versionNumber?: number;
  exportDateIso?: string;
  comments?: string;
}

export interface EncodeWavOptions {
  bitDepth?: SupportedWavBitDepth;
  dither?: boolean;
  metadata?: WavMetadataOptions;
  /** Optional preallocated buffer reused ONLY when byteLength matches the exact output WAV size. */
  reuseBuffer?: ArrayBuffer;
}

export class WavEncodeAbortedError extends Error {
  constructor(message = 'Codificación WAV cancelada.') {
    super(message);
    this.name = 'WavEncodeAbortedError';
  }
}

export interface EncodeWavCooperativeOptions extends EncodeWavOptions {
  /** Number of audio frames processed per block (default: 65536). */
  blockSamples?: number;
  /** Maximum synchronous execution budget in milliseconds before yielding (default: 5). */
  budgetMs?: number;
  /** Optional cancellation predicate checked before/between blocks. */
  shouldCancel?: () => boolean;
  /** Optional AbortSignal to cancel encoding cleanly. */
  signal?: AbortSignal;
  /** Optional progress callback receiving [0..1]. */
  onProgress?: (fraction: number) => void;
  /** Optional telemetry callback invoked after each encoded block. */
  onBlockProcessed?: (info: {
    blockIndex: number;
    startSample: number;
    endSample: number;
    totalSamples: number;
    yielded: boolean;
    sliceElapsedMs: number;
  }) => void;
}

function nowMs(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

function yieldToMainThread(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

/**
 * Deterministic TPDF (Triangular Probability Density Function) dither generator
 * seeded per export so repeated master exports remain bit-reproducible while eliminating
 * quantization harmonic distortion when reducing float32 to 16-bit or 24-bit PCM.
 */
function createDitherPrng(seed = 0x5f3759df): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    const u1 = state / 0x100000000;
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    const u2 = state / 0x100000000;
    // Triangular distribution in (-1, +1)
    return u1 - u2;
  };
}

function encodeAscii(str: string, maxBytes?: number): Uint8Array {
  const bytes: number[] = [];
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    bytes.push(code >= 0x20 && code <= 0x7e ? code : code === 0x0a || code === 0x0d ? code : 0x3f);
    if (maxBytes !== undefined && bytes.length >= maxBytes) break;
  }
  return new Uint8Array(bytes);
}

function encodeUtf8(str: string): Uint8Array {
  return new TextEncoder().encode(str);
}

function makeRiffChunk(id: string, payload: Uint8Array): Uint8Array {
  const pad = payload.length % 2 === 1 ? 1 : 0;
  const out = new Uint8Array(8 + payload.length + pad);
  for (let i = 0; i < 4; i++) {
    out[i] = id.charCodeAt(i) & 0xff;
  }
  const view = new DataView(out.buffer);
  view.setUint32(4, payload.length, true);
  out.set(payload, 8);
  return out;
}

function escapeXml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function buildBextChunk(meta: WavMetadataOptions, sampleRate: number, bitDepth: SupportedWavBitDepth): Uint8Array {
  // BWF 'bext' v1 structure is 602 bytes + CodingHistory ASCII
  const iso = meta.exportDateIso || new Date().toISOString();
  const dateStr = iso.slice(0, 10);
  const timeStr = iso.slice(11, 19) || '00:00:00';
  const desc = [meta.projectName, meta.mixName, meta.comments].filter(Boolean).join(' - ') || 'C.A.S.E. Mixdown';
  const codingHistory = `A=PCM,F=${Math.round(sampleRate)},W=${bitDepth},M=stereo,T=CASE\r\n`;
  const codingBytes = encodeAscii(codingHistory);
  const payload = new Uint8Array(602 + codingBytes.length);
  const view = new DataView(payload.buffer);

  payload.set(encodeAscii(desc, 255), 0); // Description [256]
  payload.set(encodeAscii(meta.artist || 'C.A.S.E. Studio', 31), 256); // Originator [32]
  payload.set(encodeAscii(`CASE-V${meta.versionNumber ?? 1}`, 31), 288); // OriginatorReference [32]
  payload.set(encodeAscii(dateStr, 10), 320); // OriginationDate [10]
  payload.set(encodeAscii(timeStr, 8), 330); // OriginationTime [8]
  view.setUint32(338, 0, true); // TimeReferenceLow
  view.setUint32(342, 0, true); // TimeReferenceHigh
  view.setUint16(346, 1, true); // BWF Version = 1
  payload.set(codingBytes, 602);
  return makeRiffChunk('bext', payload);
}

function buildIxmlChunk(meta: WavMetadataOptions): Uint8Array {
  const xml =
    `<?xml version="1.0" encoding="UTF-8"?>` +
    `<BWFXML>` +
    `<IXML_VERSION>1.5</IXML_VERSION>` +
    `<PROJECT>${escapeXml(meta.projectName || 'C.A.S.E. Session')}</PROJECT>` +
    `<SCENE>${escapeXml(meta.mixName || 'Stereo Mixdown')}</SCENE>` +
    `<TAKE>${meta.versionNumber ?? 1}</TAKE>` +
    `<TAPE>${escapeXml(meta.album || 'Cassette Mix')}</TAPE>` +
    `<NOTE>${escapeXml(meta.comments || '')}</NOTE>` +
    `<USER>` +
    `<ARTIST>${escapeXml(meta.artist || '')}</ARTIST>` +
    `<EXPORT_DATE>${escapeXml(meta.exportDateIso || new Date().toISOString())}</EXPORT_DATE>` +
    `</USER>` +
    `</BWFXML>`;
  return makeRiffChunk('iXML', encodeUtf8(xml));
}

function buildListInfoChunk(meta: WavMetadataOptions): Uint8Array | null {
  const entries: Array<[string, string]> = [];
  if (meta.mixName) entries.push(['INAM', meta.mixName]);
  if (meta.artist) entries.push(['IART', meta.artist]);
  if (meta.album || meta.projectName) entries.push(['IPRD', meta.album || meta.projectName || '']);
  if (meta.comments) entries.push(['ICMT', meta.comments]);
  if (meta.exportDateIso) entries.push(['ICRD', meta.exportDateIso.slice(0, 10)]);
  entries.push(['ISFT', 'C.A.S.E. Analog Studio Emulator']);

  if (entries.length === 0) return null;
  const subChunks = entries.map(([id, text]) => makeRiffChunk(id, encodeUtf8(`${text}\0`)));
  const totalLen = 4 + subChunks.reduce((acc, c) => acc + c.length, 0);
  const payload = new Uint8Array(totalLen);
  payload[0] = 'I'.charCodeAt(0);
  payload[1] = 'N'.charCodeAt(0);
  payload[2] = 'F'.charCodeAt(0);
  payload[3] = 'O'.charCodeAt(0);
  let off = 4;
  for (const c of subChunks) {
    payload.set(c, off);
    off += c.length;
  }
  return makeRiffChunk('LIST', payload);
}

interface WavEncodingPlan {
  bitDepth: SupportedWavBitDepth;
  numChannels: number;
  left: Float32Array;
  right: Float32Array;
  numSamples: number;
  blockAlign: number;
  dataSize: number;
  paddedDataSize: number;
  extraChunks: Uint8Array[];
  totalByteLength: number;
  cleanRate: number;
  ditherL: (() => number) | null;
  ditherR: (() => number) | null;
}

function prepareWavEncodingPlan(
  channels: readonly Float32Array[],
  sampleRate: number,
  bitDepthOrOptions: SupportedWavBitDepth | EncodeWavOptions
): WavEncodingPlan {
  const opts: EncodeWavOptions =
    typeof bitDepthOrOptions === 'number'
      ? { bitDepth: bitDepthOrOptions }
      : bitDepthOrOptions;
  const bitDepth: SupportedWavBitDepth = opts.bitDepth ?? PROJECT_PCM_BIT_DEPTH;
  // Never dither 32-bit float; enable TPDF dither by default when quantizing to integer PCM
  const applyDither = bitDepth !== 32 && (opts.dither ?? true);

  const numChannels = Math.max(1, Math.min(2, channels.length));
  const left = channels[0] ?? new Float32Array(0);
  const right = numChannels > 1 ? (channels[1] ?? left) : left;
  const numSamples = left.length;
  const bytesPerSample = bitDepth === 32 ? 4 : bitDepth === 24 ? 3 : 2;
  const blockAlign = numChannels * bytesPerSample;
  const dataSize = numSamples * blockAlign;
  const paddedDataSize = dataSize + (dataSize % 2 === 1 ? 1 : 0);
  const cleanRate = Math.round(sampleRate);

  const extraChunks: Uint8Array[] = [];
  if (opts.metadata) {
    const resolvedMeta = opts.metadata.exportDateIso
      ? opts.metadata
      : { ...opts.metadata, exportDateIso: new Date().toISOString() };
    extraChunks.push(buildBextChunk(resolvedMeta, cleanRate, bitDepth));
    extraChunks.push(buildIxmlChunk(resolvedMeta));
    const listInfo = buildListInfoChunk(opts.metadata);
    if (listInfo) extraChunks.push(listInfo);
  }
  const extraBytes = extraChunks.reduce((acc, c) => acc + c.length, 0);

  return {
    bitDepth,
    numChannels,
    left,
    right,
    numSamples,
    blockAlign,
    dataSize,
    paddedDataSize,
    extraChunks,
    // RIFF header (12) + fmt chunk (24) + data header (8) + data + metadata chunks
    totalByteLength: 44 + paddedDataSize + extraBytes,
    cleanRate,
    ditherL: applyDither ? createDitherPrng(0x5f3759df) : null,
    ditherR: applyDither ? createDitherPrng(0x9e3779b9) : null,
  };
}

function allocateOrReuseWavBuffer(
  totalByteLength: number,
  reuseBuffer?: ArrayBuffer
): ArrayBuffer {
  if (reuseBuffer instanceof ArrayBuffer && reuseBuffer.byteLength === totalByteLength) {
    return reuseBuffer;
  }
  return new ArrayBuffer(totalByteLength);
}

function writeWavHeaderBytes(
  plan: WavEncodingPlan,
  view: DataView,
  bytes: Uint8Array
): void {
  const { bitDepth, numChannels, cleanRate, blockAlign, dataSize, paddedDataSize } = plan;
  const extraBytes = plan.totalByteLength - 44 - paddedDataSize;

  const writeString = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) {
      bytes[offset + i] = str.charCodeAt(i);
    }
  };

  writeString(0, 'RIFF');
  view.setUint32(4, 36 + paddedDataSize + extraBytes, true);
  writeString(8, 'WAVE');
  writeString(12, 'fmt ');
  view.setUint32(16, 16, true); // fmt chunk size
  view.setUint16(20, bitDepth === 32 ? 3 : 1, true); // 3 = IEEE float, 1 = PCM linear
  view.setUint16(22, numChannels, true);
  view.setUint32(24, cleanRate, true);
  view.setUint32(28, cleanRate * blockAlign, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitDepth, true);
  writeString(36, 'data');
  view.setUint32(40, dataSize, true);
}

function writeWavTailBytes(
  plan: WavEncodingPlan,
  bytes: Uint8Array,
  tailStartOffset: number
): void {
  const { dataSize, paddedDataSize, extraChunks } = plan;
  let off = tailStartOffset;
  if (paddedDataSize > dataSize) {
    bytes[off] = 0;
    off += 1;
  }
  for (const chunk of extraChunks) {
    bytes.set(chunk, off);
    off += chunk.length;
  }
}

function writeWavHeaderAndTail(
  plan: WavEncodingPlan,
  view: DataView,
  bytes: Uint8Array
): void {
  writeWavHeaderBytes(plan, view, bytes);
  writeWavTailBytes(plan, bytes, 44 + plan.dataSize);
}

function buildWavHeaderBytes(plan: WavEncodingPlan): Uint8Array {
  const buf = new ArrayBuffer(44);
  const view = new DataView(buf);
  const bytes = new Uint8Array(buf);
  writeWavHeaderBytes(plan, view, bytes);
  return bytes;
}

function buildWavTailBytes(plan: WavEncodingPlan): Uint8Array | null {
  const tailLength = plan.totalByteLength - (44 + plan.dataSize);
  if (tailLength <= 0) return null;
  const bytes = new Uint8Array(tailLength);
  writeWavTailBytes(plan, bytes, 0);
  return bytes;
}

function encodeWavSampleBlock(
  plan: WavEncodingPlan,
  view: DataView,
  bytes: Uint8Array,
  startSample: number,
  endSample: number,
  startByteOffset = 44 + startSample * plan.blockAlign
): void {
  const { bitDepth, numChannels, left, right, ditherL, ditherR } = plan;
  let offset = startByteOffset;

  if (bitDepth === 32) {
    for (let i = startSample; i < endSample; i++) {
      view.setFloat32(offset, left[i], true);
      offset += 4;
      if (numChannels > 1) {
        view.setFloat32(offset, right[i], true);
        offset += 4;
      }
    }
  } else if (bitDepth === 24) {
    const scalePos = 0x7fffff; // +8,388,607
    const scaleNeg = 0x800000; // -8,388,608
    for (let i = startSample; i < endSample; i++) {
      const l = Math.max(-1, Math.min(1, left[i]));
      const dL = ditherL ? ditherL() : 0;
      const li = Math.round((l < 0 ? l * scaleNeg : l * scalePos) + dL);
      const lSigned = Math.max(-0x800000, Math.min(0x7fffff, li));
      bytes[offset] = lSigned & 0xff;
      bytes[offset + 1] = (lSigned >> 8) & 0xff;
      bytes[offset + 2] = (lSigned >> 16) & 0xff;
      offset += 3;

      if (numChannels > 1) {
        const r = Math.max(-1, Math.min(1, right[i]));
        const dR = ditherR ? ditherR() : 0;
        const ri = Math.round((r < 0 ? r * scaleNeg : r * scalePos) + dR);
        const rSigned = Math.max(-0x800000, Math.min(0x7fffff, ri));
        bytes[offset] = rSigned & 0xff;
        bytes[offset + 1] = (rSigned >> 8) & 0xff;
        bytes[offset + 2] = (rSigned >> 16) & 0xff;
        offset += 3;
      }
    }
  } else {
    for (let i = startSample; i < endSample; i++) {
      const lSample = Math.max(-1, Math.min(1, left[i]));
      const dL = ditherL ? ditherL() : 0;
      const li = Math.round((lSample < 0 ? lSample * 0x8000 : lSample * 0x7fff) + dL);
      view.setInt16(offset, Math.max(-0x8000, Math.min(0x7fff, li)), true);
      offset += 2;

      if (numChannels > 1) {
        const rSample = Math.max(-1, Math.min(1, right[i]));
        const dR = ditherR ? ditherR() : 0;
        const ri = Math.round((rSample < 0 ? rSample * 0x8000 : rSample * 0x7fff) + dR);
        view.setInt16(offset, Math.max(-0x8000, Math.min(0x7fff, ri)), true);
        offset += 2;
      }
    }
  }
}

/**
 * Encodes multi-channel Float32Array audio directly (DOM-free) into a PCM or 32-bit float WAV ArrayBuffer.
 * Defaults to the project standard: 24-bit signed integer PCM.
 * Supports TPDF dithering for 16/24-bit quantization and optional BWF/iXML/INFO metadata chunks.
 */
export function encodePcmWav(
  channels: readonly Float32Array[],
  sampleRate: number,
  bitDepthOrOptions: SupportedWavBitDepth | EncodeWavOptions = PROJECT_PCM_BIT_DEPTH
): ArrayBuffer {
  const opts: EncodeWavOptions =
    typeof bitDepthOrOptions === 'number'
      ? { bitDepth: bitDepthOrOptions }
      : bitDepthOrOptions;
  const plan = prepareWavEncodingPlan(channels, sampleRate, opts);
  const arrayBuffer = allocateOrReuseWavBuffer(plan.totalByteLength, opts.reuseBuffer);
  const view = new DataView(arrayBuffer);
  const bytes = new Uint8Array(arrayBuffer);

  writeWavHeaderAndTail(plan, view, bytes);
  if (plan.numSamples > 0) {
    encodeWavSampleBlock(plan, view, bytes, 0, plan.numSamples);
  }

  return arrayBuffer;
}

/**
 * Cooperative, block-sliced variant of encodePcmWav that yields to the main thread
 * between blocks to keep the event loop responsive on long tracks (30–60+ minutes)
 * and supports safe cancellation without returning partial artifacts.
 * Output bytes are bit-for-bit identical to encodePcmWav for identical inputs.
 */
export async function encodePcmWavCooperative(
  channels: readonly Float32Array[],
  sampleRate: number,
  options: EncodeWavCooperativeOptions = {}
): Promise<ArrayBuffer> {
  const isCancelled = () => Boolean(options.signal?.aborted || options.shouldCancel?.());
  if (isCancelled()) {
    throw new WavEncodeAbortedError();
  }

  const blockSamples = Math.max(
    256,
    Math.min(1_048_576, Math.floor(options.blockSamples ?? 65_536))
  );
  const budgetMs = options.budgetMs ?? 5;

  const plan = prepareWavEncodingPlan(channels, sampleRate, options);
  let arrayBuffer: ArrayBuffer | null = allocateOrReuseWavBuffer(
    plan.totalByteLength,
    options.reuseBuffer
  );
  let view: DataView | null = new DataView(arrayBuffer);
  let bytes: Uint8Array | null = new Uint8Array(arrayBuffer);

  writeWavHeaderAndTail(plan, view, bytes);

  const totalSamples = plan.numSamples;
  if (totalSamples === 0) {
    options.onProgress?.(1);
    return arrayBuffer;
  }

  let sliceStartMs = nowMs();
  let blockIndex = 0;

  for (let startSample = 0; startSample < totalSamples; startSample += blockSamples) {
    if (isCancelled()) {
      arrayBuffer = null;
      view = null;
      bytes = null;
      throw new WavEncodeAbortedError();
    }

    const endSample = Math.min(totalSamples, startSample + blockSamples);
    encodeWavSampleBlock(plan, view, bytes, startSample, endSample);
    options.onProgress?.(endSample / totalSamples);

    const hasMore = endSample < totalSamples;
    const sliceElapsedMs = nowMs() - sliceStartMs;
    const shouldYield = hasMore && budgetMs > 0 && sliceElapsedMs >= budgetMs;

    options.onBlockProcessed?.({
      blockIndex,
      startSample,
      endSample,
      totalSamples,
      yielded: shouldYield,
      sliceElapsedMs,
    });
    blockIndex += 1;

    if (shouldYield) {
      await yieldToMainThread();
      if (isCancelled()) {
        arrayBuffer = null;
        view = null;
        bytes = null;
        throw new WavEncodeAbortedError();
      }
      sliceStartMs = nowMs();
    }
  }

  return arrayBuffer;
}

export type WavWritableSink =
  | {
      write: (data: Uint8Array) => Promise<void>;
      close: () => Promise<void>;
      abort?: (reason?: unknown) => Promise<void>;
      /** Optional Web Streams / FileSystemWritableFileStream interface for lock-safe abort during in-flight writes. */
      getWriter?: () => WritableStreamDefaultWriter<Uint8Array>;
      readonly locked?: boolean;
    }
  | WritableStream<Uint8Array>;

export type EncodeWavStreamingOptions = Omit<EncodeWavCooperativeOptions, 'reuseBuffer'>;

export interface EncodeWavStreamingResult {
  totalByteLength: number;
  dataSize: number;
  numSamples: number;
  numChannels: number;
  bitDepth: SupportedWavBitDepth;
  ditherApplied: boolean;
  blocksWritten: number;
}

/**
 * Progressive, block-by-block cooperative WAV encoder that writes directly to a
 * FileSystemWritableFileStream (or compatible WavWritableSink) without allocating
 * a full-file output ArrayBuffer in memory.
 * Maintains strict 1:1 sequential backpressure (at most 1 block in flight at any time),
 * races in-flight I/O against cancellation signals, and outputs bytes bit-for-bit
 * identical to encodePcmWav / encodePcmWavCooperative.
 */
export async function encodePcmWavToWritableCooperative(
  channels: readonly Float32Array[],
  sampleRate: number,
  sink: WavWritableSink,
  options: EncodeWavStreamingOptions = {}
): Promise<EncodeWavStreamingResult> {
  const isCancelled = () => Boolean(options.signal?.aborted || options.shouldCancel?.());
  const blockSamples = Math.max(
    256,
    Math.min(1_048_576, Math.floor(options.blockSamples ?? 65_536))
  );
  const budgetMs = options.budgetMs ?? 5;

  const writer =
    typeof sink.getWriter === 'function' && !sink.locked ? sink.getWriter() : null;

  let abortCalled = false;
  let finalized = false;

  const abortSinkSafely = async (reason: unknown) => {
    if (finalized || abortCalled) return;
    abortCalled = true;
    const abortPromise = (async () => {
      if (writer) {
        await writer.abort(reason);
      } else if (typeof sink.abort === 'function') {
        await sink.abort(reason);
      }
    })();
    abortPromise.catch(() => {});

    if (reason instanceof WavEncodeAbortedError) {
      // Do not block UI cancellation if an underlying OS write in a WritableStream is stalled;
      // local fast aborts finish immediately within the 50ms grace window while stalled writes unwind in background.
      let timerId: ReturnType<typeof setTimeout> | null = null;
      try {
        await Promise.race([
          abortPromise,
          new Promise<void>((resolve) => {
            timerId = setTimeout(resolve, 50);
          }),
        ]);
      } finally {
        if (timerId !== null) clearTimeout(timerId);
      }
    } else {
      try {
        await abortPromise;
      } catch {
        // Ignore secondary abort failure while propagating original error
      }
    }
  };

  const writeChunk = (data: Uint8Array): Promise<void> => {
    if (writer) return writer.write(data);
    if ('write' in sink && typeof sink.write === 'function') return sink.write(data);
    return Promise.reject(new Error('El destino WAV está bloqueado o no admite escritura.'));
  };

  const closeSink = (): Promise<void> => {
    if (writer) return writer.close();
    if ('close' in sink && typeof sink.close === 'function') return sink.close();
    return Promise.reject(new Error('El destino WAV no admite cierre.'));
  };

  const awaitWithCancellation = async <T>(opPromise: Promise<T>): Promise<T> => {
    if (isCancelled()) {
      // Prevent unhandled rejection if caller passed an already-started promise
      opPromise.catch(() => {});
      throw new WavEncodeAbortedError();
    }

    const signal = options.signal;
    const shouldCancelFn = options.shouldCancel;
    if (!signal && !shouldCancelFn) {
      return await opPromise;
    }

    let cleanup = () => {};
    const cancelPromise = new Promise<never>((_, reject) => {
      let settled = false;
      let pollId: ReturnType<typeof setInterval> | null = null;
      const triggerCancel = () => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(new WavEncodeAbortedError());
      };

      const onAbort = () => triggerCancel();
      if (signal) {
        if (signal.aborted) {
          triggerCancel();
          return;
        }
        signal.addEventListener('abort', onAbort, { once: true });
      }

      if (shouldCancelFn) {
        pollId = setInterval(() => {
          if (shouldCancelFn()) {
            triggerCancel();
          }
        }, 15);
      }

      cleanup = () => {
        settled = true;
        if (signal) {
          signal.removeEventListener('abort', onAbort);
        }
        if (pollId !== null) {
          clearInterval(pollId);
          pollId = null;
        }
      };
    });

    // Attach catch handler so a cancelled in-flight write/close never emits UnhandledPromiseRejection
    opPromise.catch(() => {});

    try {
      return await Promise.race([opPromise, cancelPromise]);
    } finally {
      cleanup();
    }
  };

  let blockIndex = 0;
  try {
    if (isCancelled()) {
      throw new WavEncodeAbortedError();
    }

    const plan = prepareWavEncodingPlan(channels, sampleRate, options);
    const totalSamples = plan.numSamples;

    const headerBytes = buildWavHeaderBytes(plan);
    if (isCancelled()) {
      throw new WavEncodeAbortedError();
    }
    await awaitWithCancellation(writeChunk(headerBytes));
    if (isCancelled()) {
      throw new WavEncodeAbortedError();
    }

    let sliceStartMs = nowMs();

    for (let startSample = 0; startSample < totalSamples; startSample += blockSamples) {
      if (isCancelled()) {
        throw new WavEncodeAbortedError();
      }

      const endSample = Math.min(totalSamples, startSample + blockSamples);
      const blockFrames = endSample - startSample;
      const blockBuffer = new ArrayBuffer(blockFrames * plan.blockAlign);
      const blockView = new DataView(blockBuffer);
      const blockBytes = new Uint8Array(blockBuffer);

      encodeWavSampleBlock(plan, blockView, blockBytes, startSample, endSample, 0);

      if (isCancelled()) {
        throw new WavEncodeAbortedError();
      }
      await awaitWithCancellation(writeChunk(blockBytes));

      // Progress reflects confirmed write completion (never ahead of destination I/O)
      options.onProgress?.((endSample / totalSamples) * 0.98);

      const hasMore = endSample < totalSamples;
      const sliceElapsedMs = nowMs() - sliceStartMs;
      const shouldYield = hasMore && budgetMs > 0 && sliceElapsedMs >= budgetMs;

      options.onBlockProcessed?.({
        blockIndex,
        startSample,
        endSample,
        totalSamples,
        yielded: shouldYield,
        sliceElapsedMs,
      });
      blockIndex += 1;

      if (shouldYield) {
        await yieldToMainThread();
        if (isCancelled()) {
          throw new WavEncodeAbortedError();
        }
        sliceStartMs = nowMs();
      }
    }

    if (isCancelled()) {
      throw new WavEncodeAbortedError();
    }

    const tailBytes = buildWavTailBytes(plan);
    if (tailBytes && tailBytes.byteLength > 0) {
      await awaitWithCancellation(writeChunk(tailBytes));
    }

    if (isCancelled()) {
      throw new WavEncodeAbortedError();
    }

    await awaitWithCancellation(closeSink());
    finalized = true;
    options.onProgress?.(1);

    return {
      totalByteLength: plan.totalByteLength,
      dataSize: plan.dataSize,
      numSamples: plan.numSamples,
      numChannels: plan.numChannels,
      bitDepth: plan.bitDepth,
      ditherApplied: Boolean(plan.ditherL),
      blocksWritten: blockIndex,
    };
  } catch (err) {
    await abortSinkSafely(err);
    throw err;
  } finally {
    if (writer) {
      try {
        writer.releaseLock();
      } catch {
        // Ignore if stream is already errored/closed
      }
    }
  }
}

/**
 * Encodes an AudioBuffer into a standard 24-bit PCM WAV Blob (or 16-bit / 32-bit float).
 */
export function encodeAudioBufferToWav(
  buffer: AudioBuffer,
  bitDepth: SupportedWavBitDepth = PROJECT_PCM_BIT_DEPTH
): Blob {
  const numChannels = Math.min(2, buffer.numberOfChannels);
  const channels: Float32Array[] = [buffer.getChannelData(0)];
  if (numChannels > 1) {
    channels.push(buffer.getChannelData(1));
  }
  const arrayBuffer = encodePcmWav(channels, buffer.sampleRate, bitDepth);
  return new Blob([arrayBuffer], { type: 'audio/wav' });
}
