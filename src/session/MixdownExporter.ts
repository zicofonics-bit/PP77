import { resampleFloat32Sinc, resolveSessionSampleRate, SessionSampleRate } from '../audio/AudioStandard';
import { encodeFlac, SupportedFlacBitDepth } from '../audio/flacEncoder';
import { encodeMp3, SupportedMp3Bitrate, SupportedMp3Mode } from '../audio/mp3Encoder';
import {
  encodePcmWav,
  encodePcmWavCooperative,
  encodePcmWavToWritableCooperative,
  EncodeWavCooperativeOptions,
  SupportedWavBitDepth,
  WavEncodeAbortedError,
  WavWritableSink,
} from '../audio/wavEncoder';
import type { MachineId } from '../machines/Machine';
import type { UniversalRoutingGraphConfig } from '../routing/UniversalRoutingTypes';
import type { CaseAutomationState } from './CaseAutomation';
import type { MachineSessionExtensionMap } from './MachineSessionExtensions';
import type { MixerState } from './Session';

export type MixdownFormat = 'wav' | 'flac' | 'mp3';
export type MixdownSampleRate = SessionSampleRate;
export type MixdownCaptureSource = 'offline' | 'realtime';

export interface MixdownMetadata {
  projectName: string;
  mixName: string;
  artist: string;
  album: string;
  versionNumber: number;
  exportDateIso: string;
  comments: string;
}

export interface MixdownExportConfig {
  format: MixdownFormat;
  sampleRate: MixdownSampleRate;
  wavBitDepth: SupportedWavBitDepth;
  flacBitDepth: SupportedFlacBitDepth;
  flacCompressionLevel: number; // 0..8
  mp3Mode: SupportedMp3Mode;
  mp3BitrateKbps: SupportedMp3Bitrate;
  mp3VbrQuality: number; // 0..9
  dither: boolean;
  metadata: MixdownMetadata;
}

export interface MixdownAudioMetrics {
  peakLinear: number;
  peakDbfs: number;
  rmsDbfs: number;
  integratedLufs: number;
  clippedSamples: number;
  hasClipping: boolean;
  durationSeconds: number;
  sampleCount: number;
}

export interface MixdownExportReceipt {
  id: string;
  mixVersionId: string;
  filename: string;
  targetPath: string;
  storageLocation: 'directory-handle' | 'file-picker' | 'browser-download';
  format: MixdownFormat;
  sampleRate: MixdownSampleRate;
  bitDepth?: SupportedWavBitDepth | SupportedFlacBitDepth;
  flacCompressionLevel?: number;
  mp3Mode?: SupportedMp3Mode;
  mp3BitrateKbps?: SupportedMp3Bitrate;
  mp3VbrQuality?: number;
  ditherApplied: boolean;
  durationSeconds: number;
  fileSizeBytes: number;
  metrics: MixdownAudioMetrics;
  exportedAtIso: string;
  status: 'ok' | 'error';
  errorMessage?: string;
}

export interface MixdownStoragePreferences {
  defaultFolderLabel: string;
  lastFolderLabel: string;
  lastSubfolder: string;
  directoryHandle?: FileSystemDirectoryHandle | null;
  exportedFilesIndex: string[];
  abSlotAId?: string | null;
  abSlotBId?: string | null;
}

export interface MixdownVersionRecord {
  id: string;
  versionNumber: number;
  name: string;
  notes: string;
  createdAtIso: string;
  startedAtIso: string;
  endedAtIso: string;
  startMeters: number;
  endMeters: number;
  captureMode: MixdownCaptureSource;
  machineId: MachineId;
  sessionId: string;
  cassetteId: string;
  cassetteLabel: string;
  deviceUsed: string;
  sampleRate: number; // Session master rate (44100 or 48000 Hz)
  bitDepth: 24;
  durationSeconds: number;
  leftChannel: Float32Array;
  rightChannel: Float32Array;
  metrics: MixdownAudioMetrics;
  warnings: string[];
  mixerSnapshot: MixerState;
  routingSnapshot?: UniversalRoutingGraphConfig;
  automationSnapshot?: CaseAutomationState;
  machineExtensionsSnapshot?: MachineSessionExtensionMap;
  auxReturnGain: number;
  auxLoopback: boolean;
  tailSecondsAdded?: number;
  externalLiveInputWarnings?: string[];
  exportConfig?: MixdownExportConfig;
  exports: MixdownExportReceipt[];
}

export const DEFAULT_MIXDOWN_STORAGE_PREFERENCES: MixdownStoragePreferences = {
  defaultFolderLabel: 'C.A.S.E. Mixdowns',
  lastFolderLabel: 'C.A.S.E. Mixdowns',
  lastSubfolder: '',
  directoryHandle: null,
  exportedFilesIndex: [],
  abSlotAId: null,
  abSlotBId: null,
};

export function createDefaultMixdownExportConfig(params?: {
  projectName?: string;
  mixName?: string;
  versionNumber?: number;
  cassetteLabel?: string;
  sampleRate?: SessionSampleRate;
}): MixdownExportConfig {
  return {
    format: 'wav',
    sampleRate: resolveSessionSampleRate(params?.sampleRate, 48000),
    wavBitDepth: 24,
    flacBitDepth: 24,
    flacCompressionLevel: 5,
    mp3Mode: 'cbr',
    mp3BitrateKbps: 320,
    mp3VbrQuality: 2,
    dither: true,
    metadata: {
      projectName: params?.projectName || 'C.A.S.E. Session',
      mixName: params?.mixName || 'Mix Estéreo',
      artist: 'C.A.S.E. Studio',
      album: params?.cassetteLabel || 'Cassette Master',
      versionNumber: params?.versionNumber ?? 1,
      exportDateIso: new Date().toISOString(),
      comments: 'Mezcla generada con C.A.S.E. Analog Studio Emulator',
    },
  };
}

interface BiquadCoeffs {
  b0: number;
  b1: number;
  b2: number;
  a1: number;
  a2: number;
}

/**
 * ITU-R BS.1770-4 K-weighting stage 1 (head-effect high-shelf +4 dB @ ~1.5 kHz)
 * and stage 2 (RLB high-pass @ ~38 Hz) computed for the given sample rate.
 */
function createKWeightingBiquads(sampleRate: number): [BiquadCoeffs, BiquadCoeffs] {
  const sr = Math.max(8000, sampleRate);
  // Stage 1: pre-filter high shelf (+3.9998 dB, Q = 0.707175, f0 = 1681.974 Hz)
  {
    const db = 3.999843853973347;
    const f0 = 1681.974450955533;
    const Q = 0.7071752369554196;
    const K = Math.tan((Math.PI * f0) / sr);
    const Vh = Math.pow(10, db / 20);
    const Vb = Math.pow(Vh, 0.4996667741545416);
    const a0 = 1 + K / Q + K * K;
    const stage1: BiquadCoeffs = {
      b0: (Vh + (Vb * K) / Q + K * K) / a0,
      b1: (2 * (K * K - Vh)) / a0,
      b2: (Vh - (Vb * K) / Q + K * K) / a0,
      a1: (2 * (K * K - 1)) / a0,
      a2: (1 - K / Q + K * K) / a0,
    };

    // Stage 2: RLB high-pass (f0 = 38.135 Hz, Q = 0.500327)
    const f1 = 38.13547087602444;
    const Q1 = 0.5003270373238773;
    const K1 = Math.tan((Math.PI * f1) / sr);
    const a0_2 = 1 + K1 / Q1 + K1 * K1;
    const stage2: BiquadCoeffs = {
      b0: 1 / a0_2,
      b1: -2 / a0_2,
      b2: 1 / a0_2,
      a1: (2 * (K1 * K1 - 1)) / a0_2,
      a2: (1 - K1 / Q1 + K1 * K1) / a0_2,
    };
    return [stage1, stage2];
  }
}

const LUFS_BLOCK_CHUNK_CAPACITY = 4096; // 32 KB por bloque de energías (> -70 LUFS)

interface StereoMetricsAccumulator {
  n: number;
  sampleRate: number;
  b0_1: number;
  b1_1: number;
  b2_1: number;
  a1_1: number;
  a2_1: number;
  b0_2: number;
  b1_2: number;
  b2_2: number;
  a1_2: number;
  a2_2: number;
  x1aL: number;
  x2aL: number;
  y1aL: number;
  y2aL: number;
  x1bL: number;
  x2bL: number;
  y1bL: number;
  y2bL: number;
  x1aR: number;
  x2aR: number;
  y1aR: number;
  y2aR: number;
  x1bR: number;
  x2bR: number;
  y1bR: number;
  y2bR: number;
  peakLinear: number;
  sumSq: number;
  clippedSamples: number;
  blockSamples: number;
  hopSamples: number;
  absThreshold: number;
  shortMode: boolean;
  shortTotal: number;
  exactHopMode: boolean;
  hopsPerBlock: number;
  hopSums: Float64Array | null;
  hopRingIdx: number;
  completedHops: number;
  currentHopSum: number;
  hopSampleCount: number;
  sampleRing: Float64Array | null;
  sampleRingIdx: number;
  processedSamples: number;
  nextEmitEnd: number;
  absChunks: Float64Array[];
  lastChunkLen: number;
  absSum: number;
  absCount: number;
}

function createStereoMetricsAccumulator(
  n: number,
  sampleRate: number
): StereoMetricsAccumulator {
  const [c1, c2] = createKWeightingBiquads(sampleRate);
  const blockSamples = Math.max(1, Math.round(0.4 * sampleRate));
  const hopSamples = Math.max(1, Math.round(0.1 * sampleRate));
  const shortMode = n < blockSamples;
  const exactHopMode = !shortMode && blockSamples % hopSamples === 0;
  const hopsPerBlock = exactHopMode ? Math.floor(blockSamples / hopSamples) : 0;

  return {
    n,
    sampleRate,
    b0_1: c1.b0,
    b1_1: c1.b1,
    b2_1: c1.b2,
    a1_1: c1.a1,
    a2_1: c1.a2,
    b0_2: c2.b0,
    b1_2: c2.b1,
    b2_2: c2.b2,
    a1_2: c2.a1,
    a2_2: c2.a2,
    x1aL: 0,
    x2aL: 0,
    y1aL: 0,
    y2aL: 0,
    x1bL: 0,
    x2bL: 0,
    y1bL: 0,
    y2bL: 0,
    x1aR: 0,
    x2aR: 0,
    y1aR: 0,
    y2aR: 0,
    x1bR: 0,
    x2bR: 0,
    y1bR: 0,
    y2bR: 0,
    peakLinear: 0,
    sumSq: 0,
    clippedSamples: 0,
    blockSamples,
    hopSamples,
    absThreshold: Math.pow(10, (-70 + 0.691) / 10),
    shortMode,
    shortTotal: 0,
    exactHopMode,
    hopsPerBlock,
    hopSums: exactHopMode ? new Float64Array(hopsPerBlock) : null,
    hopRingIdx: 0,
    completedHops: 0,
    currentHopSum: 0,
    hopSampleCount: 0,
    sampleRing: !shortMode && !exactHopMode ? new Float64Array(blockSamples) : null,
    sampleRingIdx: 0,
    processedSamples: 0,
    nextEmitEnd: blockSamples,
    absChunks: [],
    lastChunkLen: LUFS_BLOCK_CHUNK_CAPACITY,
    absSum: 0,
    absCount: 0,
  };
}

function recordAboveAbsBlockEnergy(acc: StereoMetricsAccumulator, energy: number): void {
  if (energy <= acc.absThreshold) return;
  acc.absSum += energy;
  acc.absCount += 1;
  let chunk: Float64Array;
  if (acc.absChunks.length === 0 || acc.lastChunkLen === LUFS_BLOCK_CHUNK_CAPACITY) {
    chunk = new Float64Array(LUFS_BLOCK_CHUNK_CAPACITY);
    acc.absChunks.push(chunk);
    acc.lastChunkLen = 0;
  } else {
    chunk = acc.absChunks[acc.absChunks.length - 1];
  }
  chunk[acc.lastChunkLen++] = energy;
}

function processStereoMetricsBlock(
  acc: StereoMetricsAccumulator,
  left: Float32Array,
  right: Float32Array,
  start: number,
  end: number
): void {
  const {
    b0_1,
    b1_1,
    b2_1,
    a1_1,
    a2_1,
    b0_2,
    b1_2,
    b2_2,
    a1_2,
    a2_2,
    blockSamples,
    hopSamples,
    shortMode,
    exactHopMode,
    hopsPerBlock,
    hopSums,
    sampleRing,
  } = acc;

  let {
    x1aL,
    x2aL,
    y1aL,
    y2aL,
    x1bL,
    x2bL,
    y1bL,
    y2bL,
    x1aR,
    x2aR,
    y1aR,
    y2aR,
    x1bR,
    x2bR,
    y1bR,
    y2bR,
    peakLinear,
    sumSq,
    clippedSamples,
    shortTotal,
    hopRingIdx,
    completedHops,
    currentHopSum,
    hopSampleCount,
    sampleRingIdx,
    processedSamples,
    nextEmitEnd,
  } = acc;

  for (let i = start; i < end; i++) {
    const l = left[i];
    const r = right[i];
    const aL = Math.abs(l);
    const aR = Math.abs(r);
    if (aL > peakLinear) peakLinear = aL;
    if (aR > peakLinear) peakLinear = aR;
    if (aL >= 0.9999) clippedSamples++;
    if (aR >= 0.9999) clippedSamples++;
    sumSq += l * l + r * r;

    const yAL = b0_1 * l + b1_1 * x1aL + b2_1 * x2aL - a1_1 * y1aL - a2_1 * y2aL;
    x2aL = x1aL;
    x1aL = l;
    y2aL = y1aL;
    y1aL = yAL;
    const yBL = b0_2 * yAL + b1_2 * x1bL + b2_2 * x2bL - a1_2 * y1bL - a2_2 * y2bL;
    x2bL = x1bL;
    x1bL = yAL;
    y2bL = y1bL;
    y1bL = yBL;

    const yAR = b0_1 * r + b1_1 * x1aR + b2_1 * x2aR - a1_1 * y1aR - a2_1 * y2aR;
    x2aR = x1aR;
    x1aR = r;
    y2aR = y1aR;
    y1aR = yAR;
    const yBR = b0_2 * yAR + b1_2 * x1bR + b2_2 * x2bR - a1_2 * y1bR - a2_2 * y2bR;
    x2bR = x1bR;
    x1bR = yAR;
    y2bR = y1bR;
    y1bR = yBR;

    const sampleEnergy = yBL * yBL + yBR * yBR;

    if (shortMode) {
      shortTotal += sampleEnergy;
    } else if (exactHopMode) {
      currentHopSum += sampleEnergy;
      hopSampleCount += 1;
      if (hopSampleCount === hopSamples) {
        hopSums![hopRingIdx] = currentHopSum;
        hopRingIdx += 1;
        if (hopRingIdx === hopsPerBlock) hopRingIdx = 0;
        completedHops += 1;
        currentHopSum = 0;
        hopSampleCount = 0;
        if (completedHops >= hopsPerBlock) {
          let blockSum = 0;
          for (let k = 0; k < hopsPerBlock; k++) {
            blockSum += hopSums![k];
          }
          recordAboveAbsBlockEnergy(acc, blockSum / blockSamples);
        }
      }
    } else {
      sampleRing![sampleRingIdx] = sampleEnergy;
      sampleRingIdx += 1;
      if (sampleRingIdx === blockSamples) sampleRingIdx = 0;
      processedSamples += 1;
      if (processedSamples === nextEmitEnd) {
        let blockSum = 0;
        for (let k = 0; k < blockSamples; k++) {
          blockSum += sampleRing![k];
        }
        recordAboveAbsBlockEnergy(acc, blockSum / blockSamples);
        nextEmitEnd += hopSamples;
      }
    }
  }

  acc.x1aL = x1aL;
  acc.x2aL = x2aL;
  acc.y1aL = y1aL;
  acc.y2aL = y2aL;
  acc.x1bL = x1bL;
  acc.x2bL = x2bL;
  acc.y1bL = y1bL;
  acc.y2bL = y2bL;
  acc.x1aR = x1aR;
  acc.x2aR = x2aR;
  acc.y1aR = y1aR;
  acc.y2aR = y2aR;
  acc.x1bR = x1bR;
  acc.x2bR = x2bR;
  acc.y1bR = y1bR;
  acc.y2bR = y2bR;
  acc.peakLinear = peakLinear;
  acc.sumSq = sumSq;
  acc.clippedSamples = clippedSamples;
  acc.shortTotal = shortTotal;
  acc.hopRingIdx = hopRingIdx;
  acc.completedHops = completedHops;
  acc.currentHopSum = currentHopSum;
  acc.hopSampleCount = hopSampleCount;
  acc.sampleRingIdx = sampleRingIdx;
  acc.processedSamples = processedSamples;
  acc.nextEmitEnd = nextEmitEnd;
}

function finalizeStereoMetricsAccumulator(acc: StereoMetricsAccumulator): MixdownAudioMetrics {
  const { n, sampleRate, peakLinear, sumSq, clippedSamples } = acc;
  const durationSeconds = n / Math.max(1, sampleRate);
  if (n === 0) {
    return {
      peakLinear: 0,
      peakDbfs: -Infinity,
      rmsDbfs: -Infinity,
      integratedLufs: -70,
      clippedSamples: 0,
      hasClipping: false,
      durationSeconds: 0,
      sampleCount: 0,
    };
  }

  if (acc.shortMode) {
    recordAboveAbsBlockEnergy(acc, acc.shortTotal / n);
  }

  const peakDbfs = peakLinear > 1e-10 ? 20 * Math.log10(peakLinear) : -120;
  const rms = Math.sqrt(sumSq / (2 * n));
  const rmsDbfs = rms > 1e-10 ? 20 * Math.log10(rms) : -120;

  let integratedLufs = -70;
  if (acc.absCount > 0) {
    const absMean = acc.absSum / acc.absCount;
    const relThresholdDb = -0.691 + 10 * Math.log10(absMean) - 10;
    const relThreshold = Math.pow(10, (relThresholdDb + 0.691) / 10);
    let relSum = 0;
    let relCount = 0;
    const chunkCount = acc.absChunks.length;
    for (let c = 0; c < chunkCount; c++) {
      const chunk = acc.absChunks[c];
      const len = c === chunkCount - 1 ? acc.lastChunkLen : chunk.length;
      for (let j = 0; j < len; j++) {
        const z = chunk[j];
        if (z > relThreshold) {
          relSum += z;
          relCount += 1;
        }
      }
    }
    if (relCount > 0) {
      const finalMean = relSum / relCount;
      integratedLufs = Math.max(-70, -0.691 + 10 * Math.log10(finalMean));
    }
  }

  acc.absChunks.length = 0;
  acc.hopSums = null;
  acc.sampleRing = null;

  return {
    peakLinear,
    peakDbfs: Number.isFinite(peakDbfs) ? peakDbfs : -120,
    rmsDbfs: Number.isFinite(rmsDbfs) ? rmsDbfs : -120,
    integratedLufs: Number.isFinite(integratedLufs) ? integratedLufs : -70,
    clippedSamples,
    hasClipping: clippedSamples > 0,
    durationSeconds,
    sampleCount: n,
  };
}

function nowMs(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

function yieldAnalysisToMainThread(): Promise<void> {
  return new Promise<void>((resolve) => {
    if (typeof MessageChannel !== 'undefined') {
      const channel = new MessageChannel();
      channel.port1.onmessage = () => {
        channel.port1.onmessage = null;
        channel.port1.close();
        channel.port2.close();
        resolve();
      };
      channel.port2.postMessage(undefined);
      return;
    }
    setTimeout(resolve, 0);
  });
}

export interface StereoMetricsCooperativeOptions {
  signal?: AbortSignal;
  shouldCancel?: () => boolean;
  blockSamples?: number;
  budgetMs?: number;
  onProgress?: (fraction: number) => void;
  onBlockProcessed?: (info: {
    blockIndex: number;
    startSample: number;
    endSample: number;
    totalSamples: number;
    yielded: boolean;
    sliceElapsedMs: number;
  }) => void;
}

/**
 * Computes Peak dBFS, RMS dBFS, clipping count, and ITU-R BS.1770-4 gated Integrated LUFS
 * using fixed-size streaming accumulators (O(1) sample memory; no O(N_samples) arrays).
 */
export function measureStereoAudioMetrics(
  left: Float32Array,
  right: Float32Array,
  sampleRate: number
): MixdownAudioMetrics {
  const n = Math.min(left.length, right.length);
  if (n === 0) {
    return {
      peakLinear: 0,
      peakDbfs: -Infinity,
      rmsDbfs: -Infinity,
      integratedLufs: -70,
      clippedSamples: 0,
      hasClipping: false,
      durationSeconds: 0,
      sampleCount: 0,
    };
  }

  const acc = createStereoMetricsAccumulator(n, sampleRate);
  processStereoMetricsBlock(acc, left, right, 0, n);
  return finalizeStereoMetricsAccumulator(acc);
}

/**
 * Cooperative, block-sliced variant of measureStereoAudioMetrics that yields periodically
 * to the main thread on long mixdowns and supports safe cancellation via AbortSignal / shouldCancel.
 */
export async function measureStereoAudioMetricsCooperative(
  left: Float32Array,
  right: Float32Array,
  sampleRate: number,
  options: StereoMetricsCooperativeOptions = {}
): Promise<MixdownAudioMetrics> {
  throwIfAborted(options.signal, options.shouldCancel);

  const n = Math.min(left.length, right.length);
  if (n === 0) {
    options.onProgress?.(1);
    return {
      peakLinear: 0,
      peakDbfs: -Infinity,
      rmsDbfs: -Infinity,
      integratedLufs: -70,
      clippedSamples: 0,
      hasClipping: false,
      durationSeconds: 0,
      sampleCount: 0,
    };
  }

  const blockSamples = Math.max(
    256,
    Math.min(1_048_576, Math.floor(options.blockSamples ?? 65_536))
  );
  const budgetMs = options.budgetMs ?? 5;

  let acc: StereoMetricsAccumulator | null = createStereoMetricsAccumulator(n, sampleRate);
  let sliceStartMs = nowMs();
  let blockIndex = 0;

  for (let startSample = 0; startSample < n; startSample += blockSamples) {
    if (options.signal?.aborted || options.shouldCancel?.()) {
      acc.absChunks.length = 0;
      acc.hopSums = null;
      acc.sampleRing = null;
      acc = null;
      throw createAbortError();
    }

    const endSample = Math.min(n, startSample + blockSamples);
    processStereoMetricsBlock(acc, left, right, startSample, endSample);
    options.onProgress?.(endSample / n);

    const hasMore = endSample < n;
    const sliceElapsedMs = nowMs() - sliceStartMs;
    const shouldYield = hasMore && budgetMs > 0 && sliceElapsedMs >= budgetMs;

    options.onBlockProcessed?.({
      blockIndex,
      startSample,
      endSample,
      totalSamples: n,
      yielded: shouldYield,
      sliceElapsedMs,
    });
    blockIndex += 1;

    if (shouldYield) {
      await yieldAnalysisToMainThread();
      if (options.signal?.aborted || options.shouldCancel?.()) {
        acc.absChunks.length = 0;
        acc.hopSums = null;
        acc.sampleRing = null;
        acc = null;
        throw createAbortError();
      }
      sliceStartMs = nowMs();
    }
  }

  return finalizeStereoMetricsAccumulator(acc);
}

/**
 * Calculates the gain offset in dB required to level-match a mixdown version
 * against a reference integrated LUFS (clamped to safe [-18, +18] dB range).
 */
export function computeLevelMatchGainDb(
  versionLufs: number,
  referenceLufs: number
): number {
  if (!Number.isFinite(versionLufs) || !Number.isFinite(referenceLufs)) return 0;
  if (versionLufs <= -65 || referenceLufs <= -65) return 0;
  const delta = referenceLufs - versionLufs;
  return Math.max(-18, Math.min(18, delta));
}

export function sanitizeMixdownFilename(rawName: string, format: MixdownFormat): string {
  const base = rawName
    .trim()
    .replace(/\.(wav|flac|mp3)$/i, '')
    .replace(/[\\/:*?"<>|]+/g, '-')
    .replace(/\s+/g, ' ');
  const safeBase = base.length > 0 ? base : 'case-mixdown';
  return `${safeBase}.${format}`;
}

export function sanitizeSubfolderPath(rawSubfolder: string): string {
  return rawSubfolder
    .split(/[/\\]+/)
    .map((part) => part.trim().replace(/[:*?"<>|]+/g, ''))
    .filter((part) => part.length > 0 && part !== '.' && part !== '..')
    .join('/');
}

export function formatMixdownPathPreview(
  prefs: MixdownStoragePreferences,
  subfolder: string,
  filenameBase: string,
  format: MixdownFormat
): string {
  const root = (prefs.lastFolderLabel || prefs.defaultFolderLabel || 'C.A.S.E. Mixdowns').trim();
  const cleanSub = sanitizeSubfolderPath(subfolder);
  const file = sanitizeMixdownFilename(filenameBase, format);
  return cleanSub ? `${root}/${cleanSub}/${file}` : `${root}/${file}`;
}

export function isFileSystemDirectoryPickerSupported(): boolean {
  return typeof window !== 'undefined' && typeof (window as unknown as { showDirectoryPicker?: unknown }).showDirectoryPicker === 'function';
}

export function isFileSystemSavePickerSupported(): boolean {
  return typeof window !== 'undefined' && typeof (window as unknown as { showSaveFilePicker?: unknown }).showSaveFilePicker === 'function';
}

export function shouldApplyDitherForConfig(config: MixdownExportConfig): boolean {
  if (config.format === 'mp3') return false;
  if (config.format === 'wav') {
    if (config.wavBitDepth === 32) return false;
    return config.dither;
  }
  // FLAC 24-bit preserves the 24-bit PCM master resolution cleanly without unnecessary dither;
  // 16-bit FLAC applies TPDF dither when enabled.
  if (config.flacBitDepth === 24) return false;
  return config.dither;
}

export function formatFileSizeBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function formatMixdownDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '00:00.0';
  const mins = Math.floor(seconds / 60);
  const secs = seconds - mins * 60;
  return `${String(mins).padStart(2, '0')}:${secs.toFixed(1).padStart(4, '0')}`;
}

export async function pickMixdownDestinationDirectory(): Promise<{
  ok: boolean;
  cancelled?: boolean;
  folderLabel?: string;
  handle?: FileSystemDirectoryHandle;
  error?: string;
}> {
  if (!isFileSystemDirectoryPickerSupported()) {
    return {
      ok: false,
      error:
        'Este navegador no expone selector nativo de carpetas; se usará descarga directa con la ruta y nombre configurados.',
    };
  }
  try {
    const picker = (window as unknown as {
      showDirectoryPicker: (opts?: { mode?: 'read' | 'readwrite' }) => Promise<FileSystemDirectoryHandle>;
    }).showDirectoryPicker;
    const handle = await picker({ mode: 'readwrite' });
    return {
      ok: true,
      folderLabel: handle.name || 'Carpeta seleccionada',
      handle,
    };
  } catch (err) {
    if (isAbortError(err)) {
      return { ok: false, cancelled: true };
    }
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'No se pudo seleccionar la carpeta de destino.',
    };
  }
}

async function resolveNestedDirectory(
  root: FileSystemDirectoryHandle,
  subfolder: string,
  create: boolean
): Promise<FileSystemDirectoryHandle | null> {
  const parts = sanitizeSubfolderPath(subfolder)
    .split('/')
    .filter(Boolean);
  let dir = root;
  for (const part of parts) {
    try {
      dir = await dir.getDirectoryHandle(part, { create });
    } catch {
      return null;
    }
  }
  return dir;
}

export async function checkMixdownFileExists(
  prefs: MixdownStoragePreferences,
  subfolder: string,
  filenameBase: string,
  format: MixdownFormat
): Promise<boolean> {
  const targetPath = formatMixdownPathPreview(prefs, subfolder, filenameBase, format);
  if (prefs.directoryHandle) {
    try {
      const dir = await resolveNestedDirectory(prefs.directoryHandle, subfolder, false);
      if (dir) {
        const file = sanitizeMixdownFilename(filenameBase, format);
        await dir.getFileHandle(file, { create: false });
        return true;
      }
    } catch {
      // Not found on disk
    }
  }
  return prefs.exportedFilesIndex.includes(targetPath);
}

function triggerBrowserDownload(blob: Blob, filename: string): void {
  if (typeof document === 'undefined' || typeof URL === 'undefined' || !URL.createObjectURL) {
    return;
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => {
    try {
      URL.revokeObjectURL(url);
    } catch {
      // ignore
    }
  }, 4000);
}

export interface ExportFromMasterOptions {
  mixVersionId: string;
  filenameBase: string;
  subfolder?: string;
  allowOverwrite?: boolean;
  triggerDownload?: boolean;
  useSaveFilePicker?: boolean;
  /** Optional FileSystemWritableFileStream / compatible sink for direct progressive WAV writes. */
  writableStream?: FileSystemWritableFileStream | WavWritableSink | null;
  /**
   * Enables progressive block-by-block WAV writing directly to File System Access API
   * destinations (default: true). Set to false to force full in-memory ArrayBuffer/Blob encoding.
   */
  progressiveWav?: boolean;
  signal?: AbortSignal;
  shouldCancel?: () => boolean;
  onProgress?: (fraction: number) => void;
  blockSamples?: number;
  budgetMs?: number;
  reuseWavBuffer?: ArrayBuffer;
  onWavBlockProcessed?: EncodeWavCooperativeOptions['onBlockProcessed'];
  onAnalysisBlockProcessed?: StereoMetricsCooperativeOptions['onBlockProcessed'];
}

function isAbortError(err: unknown): boolean {
  return (
    err !== null &&
    typeof err === 'object' &&
    'name' in err &&
    (err as { name?: unknown }).name === 'AbortError'
  );
}

function createAbortError(message = 'Exportación cancelada por el usuario.'): Error {
  if (typeof DOMException !== 'undefined') {
    return new DOMException(message, 'AbortError');
  }
  const err = new Error(message);
  err.name = 'AbortError';
  return err;
}

function throwIfAborted(signal?: AbortSignal, shouldCancel?: () => boolean): void {
  if (!signal?.aborted && !shouldCancel?.()) return;
  throw createAbortError();
}

/**
 * Synchronous stereo WAV encoding path preserved for callers that require
 * immediate blocking execution with identical byte layout and metadata.
 */
export function encodeMixdownWavSync(
  left: Float32Array,
  right: Float32Array,
  sampleRate: MixdownSampleRate,
  config: Pick<MixdownExportConfig, 'wavBitDepth' | 'dither' | 'metadata'>,
  reuseBuffer?: ArrayBuffer
): ArrayBuffer {
  const ditherApplied = config.wavBitDepth !== 32 && config.dither;
  const meta = {
    ...config.metadata,
    exportDateIso: config.metadata.exportDateIso || new Date().toISOString(),
  };
  return encodePcmWav([left, right], sampleRate, {
    bitDepth: config.wavBitDepth,
    dither: ditherApplied,
    metadata: meta,
    reuseBuffer,
  });
}

interface PreparedMasterAudio {
  targetLeft: Float32Array;
  targetRight: Float32Array;
  effectiveSampleRate: MixdownSampleRate;
  metrics: MixdownAudioMetrics;
  meta: MixdownMetadata;
  ditherRequested: boolean;
}

type MasterEncodeOptions = {
  signal?: AbortSignal;
  shouldCancel?: () => boolean;
  onProgress?: (fraction: number) => void;
  blockSamples?: number;
  budgetMs?: number;
  reuseWavBuffer?: ArrayBuffer;
  onWavBlockProcessed?: EncodeWavCooperativeOptions['onBlockProcessed'];
  onAnalysisBlockProcessed?: StereoMetricsCooperativeOptions['onBlockProcessed'];
};

async function prepareAndAnalyzeMasterAudio(
  masterLeft: Float32Array,
  masterRight: Float32Array,
  masterSampleRate: number,
  config: MixdownExportConfig,
  encodeOptions?: MasterEncodeOptions
): Promise<PreparedMasterAudio> {
  throwIfAborted(encodeOptions?.signal, encodeOptions?.shouldCancel);
  encodeOptions?.onProgress?.(0.08);

  const effectiveSampleRate: MixdownSampleRate = resolveSessionSampleRate(
    config.sampleRate,
    resolveSessionSampleRate(masterSampleRate, 48000)
  );

  const needsResample = Math.abs(effectiveSampleRate - masterSampleRate) >= 1;
  const targetLeft = needsResample
    ? resampleFloat32Sinc(masterLeft, masterSampleRate, effectiveSampleRate)
    : masterLeft;
  throwIfAborted(encodeOptions?.signal, encodeOptions?.shouldCancel);
  encodeOptions?.onProgress?.(needsResample ? 0.28 : 0.16);

  const targetRight = needsResample
    ? resampleFloat32Sinc(masterRight, masterSampleRate, effectiveSampleRate)
    : masterRight;
  throwIfAborted(encodeOptions?.signal, encodeOptions?.shouldCancel);
  encodeOptions?.onProgress?.(0.38);

  const metrics = await measureStereoAudioMetricsCooperative(
    targetLeft,
    targetRight,
    effectiveSampleRate,
    {
      signal: encodeOptions?.signal,
      shouldCancel: encodeOptions?.shouldCancel,
      blockSamples: encodeOptions?.blockSamples,
      budgetMs: encodeOptions?.budgetMs,
      onProgress: (p) => encodeOptions?.onProgress?.(0.38 + p * 0.12),
      onBlockProcessed: encodeOptions?.onAnalysisBlockProcessed,
    }
  );
  encodeOptions?.onProgress?.(0.5);
  throwIfAborted(encodeOptions?.signal, encodeOptions?.shouldCancel);

  const meta: MixdownMetadata = {
    ...config.metadata,
    exportDateIso: config.metadata.exportDateIso || new Date().toISOString(),
  };

  return {
    targetLeft,
    targetRight,
    effectiveSampleRate,
    metrics,
    meta,
    ditherRequested: shouldApplyDitherForConfig(config),
  };
}

async function encodeMasterAudioFromPrepared(
  prepared: PreparedMasterAudio,
  config: MixdownExportConfig,
  encodeOptions?: MasterEncodeOptions
): Promise<{
  bytes: Uint8Array;
  blob: Blob;
  mimeType: string;
  effectiveSampleRate: MixdownSampleRate;
  ditherApplied: boolean;
  metrics: MixdownAudioMetrics;
}> {
  const { targetLeft, targetRight, effectiveSampleRate, metrics, meta, ditherRequested } =
    prepared;

  if (config.format === 'wav') {
    const ditherApplied = ditherRequested;
    let buf: ArrayBuffer;
    try {
      buf = await encodePcmWavCooperative([targetLeft, targetRight], effectiveSampleRate, {
        bitDepth: config.wavBitDepth,
        dither: ditherApplied,
        metadata: meta,
        signal: encodeOptions?.signal,
        shouldCancel: encodeOptions?.shouldCancel,
        blockSamples: encodeOptions?.blockSamples,
        budgetMs: encodeOptions?.budgetMs,
        reuseBuffer: encodeOptions?.reuseWavBuffer,
        onProgress: (p) => encodeOptions?.onProgress?.(0.5 + p * 0.5),
        onBlockProcessed: encodeOptions?.onWavBlockProcessed,
      });
    } catch (err) {
      if (err instanceof WavEncodeAbortedError) {
        throw createAbortError();
      }
      throw err;
    }
    throwIfAborted(encodeOptions?.signal, encodeOptions?.shouldCancel);
    const bytes = new Uint8Array(buf);
    const mimeType = 'audio/wav';
    encodeOptions?.onProgress?.(1);
    return {
      bytes,
      blob: new Blob([bytes.buffer as ArrayBuffer], { type: mimeType }),
      mimeType,
      effectiveSampleRate,
      ditherApplied,
      metrics,
    };
  }

  if (config.format === 'flac') {
    const ditherApplied = ditherRequested;
    const bytes = encodeFlac([targetLeft, targetRight], effectiveSampleRate, {
      bitDepth: config.flacBitDepth,
      compressionLevel: config.flacCompressionLevel,
      dither: ditherApplied,
      metadata: meta,
    });
    const mimeType = 'audio/flac';
    encodeOptions?.onProgress?.(1);
    return {
      bytes,
      blob: new Blob([bytes.buffer as ArrayBuffer], { type: mimeType }),
      mimeType,
      effectiveSampleRate,
      ditherApplied,
      metrics,
    };
  }

  // MP3 (CBR / VBR with ID3v2.3)
  const bytes = await encodeMp3([targetLeft, targetRight], effectiveSampleRate, {
    mode: config.mp3Mode,
    bitrateKbps: config.mp3BitrateKbps,
    vbrQuality: config.mp3VbrQuality,
    metadata: meta,
    signal: encodeOptions?.signal,
    onProgress: (p) => encodeOptions?.onProgress?.(0.5 + p * 0.5),
  });
  const mimeType = 'audio/mpeg';
  encodeOptions?.onProgress?.(1);
  return {
    bytes,
    blob: new Blob([bytes.buffer as ArrayBuffer], { type: mimeType }),
    mimeType,
    effectiveSampleRate,
    ditherApplied: false,
    metrics,
  };
}

/**
 * Encodes a cached session float32 Master (44.1 kHz or 48 kHz) into WAV (16/24/32f),
 * FLAC (16/24), or MP3 (CBR/VBR) at 44.1 kHz or 48 kHz without re-rendering DSP.
 */
export async function encodeMasterAudioForExport(
  masterLeft: Float32Array,
  masterRight: Float32Array,
  masterSampleRate: number,
  config: MixdownExportConfig,
  encodeOptions?: MasterEncodeOptions
): Promise<{
  bytes: Uint8Array;
  blob: Blob;
  mimeType: string;
  effectiveSampleRate: MixdownSampleRate;
  ditherApplied: boolean;
  metrics: MixdownAudioMetrics;
}> {
  const prepared = await prepareAndAnalyzeMasterAudio(
    masterLeft,
    masterRight,
    masterSampleRate,
    config,
    encodeOptions
  );
  return encodeMasterAudioFromPrepared(prepared, config, encodeOptions);
}

export async function exportMixdownFromMaster(
  masterLeft: Float32Array,
  masterRight: Float32Array,
  masterSampleRate: number,
  config: MixdownExportConfig,
  storagePrefs: MixdownStoragePreferences,
  options: ExportFromMasterOptions
): Promise<{
  receipt: MixdownExportReceipt;
  blob: Blob | null;
  bytes: Uint8Array | null;
  updatedStoragePrefs: MixdownStoragePreferences;
  requiresOverwriteConfirm?: boolean;
  cancelled?: boolean;
}> {
  const subfolder = options.subfolder ?? storagePrefs.lastSubfolder ?? '';
  const filename = sanitizeMixdownFilename(options.filenameBase, config.format);
  const targetPath = formatMixdownPathPreview(storagePrefs, subfolder, options.filenameBase, config.format);
  const nowIso = new Date().toISOString();

  if (!options.allowOverwrite) {
    const exists = await checkMixdownFileExists(storagePrefs, subfolder, options.filenameBase, config.format);
    if (exists) {
      return {
        receipt: {
          id: `exp-over-${Date.now()}`,
          mixVersionId: options.mixVersionId,
          filename,
          targetPath,
          storageLocation: storagePrefs.directoryHandle ? 'directory-handle' : 'browser-download',
          format: config.format,
          sampleRate: resolveSessionSampleRate(
            config.sampleRate,
            resolveSessionSampleRate(masterSampleRate, 48000)
          ),
          bitDepth:
            config.format === 'wav'
              ? config.wavBitDepth
              : config.format === 'flac'
              ? config.flacBitDepth
              : undefined,
          ditherApplied: false,
          durationSeconds: masterLeft.length / Math.max(1, masterSampleRate),
          fileSizeBytes: 0,
          metrics: measureStereoAudioMetrics(masterLeft, masterRight, masterSampleRate),
          exportedAtIso: nowIso,
          status: 'error',
          errorMessage: `El archivo "${targetPath}" ya existe. Confirmá la sobrescritura o elegí otro nombre.`,
        },
        blob: null,
        bytes: null,
        updatedStoragePrefs: storagePrefs,
        requiresOverwriteConfirm: true,
      };
    }
  }

  try {
    throwIfAborted(options.signal, options.shouldCancel);

    const encodeOpts: MasterEncodeOptions = {
      signal: options.signal,
      shouldCancel: options.shouldCancel,
      onProgress: options.onProgress,
      blockSamples: options.blockSamples,
      budgetMs: options.budgetMs,
      reuseWavBuffer: options.reuseWavBuffer,
      onWavBlockProcessed: options.onWavBlockProcessed,
      onAnalysisBlockProcessed: options.onAnalysisBlockProcessed,
    };

    const canTryProgressiveWav =
      config.format === 'wav' &&
      options.progressiveWav !== false &&
      !options.reuseWavBuffer;

    let pickedFileHandle: FileSystemFileHandle | null = null;
    if (
      canTryProgressiveWav &&
      !options.writableStream &&
      !storagePrefs.directoryHandle &&
      options.useSaveFilePicker &&
      isFileSystemSavePickerSupported()
    ) {
      const savePicker = (window as unknown as {
        showSaveFilePicker: (opts: {
          suggestedName: string;
          types?: Array<{ description: string; accept: Record<string, string[]> }>;
        }) => Promise<FileSystemFileHandle>;
      }).showSaveFilePicker;
      try {
        pickedFileHandle = await savePicker({
          suggestedName: filename,
          types: [
            {
              description: 'WAV Audio',
              accept: { 'audio/wav': ['.wav'] },
            },
          ],
        });
      } catch (err) {
        if (isAbortError(err)) {
          throw new Error('Exportación cancelada en el selector de archivos.');
        }
        pickedFileHandle = null;
      }
    }

    const prepared = await prepareAndAnalyzeMasterAudio(
      masterLeft,
      masterRight,
      masterSampleRate,
      config,
      encodeOpts
    );

    const buildOkResult = (params: {
      storageLocation: MixdownExportReceipt['storageLocation'];
      resolvedTargetPath: string;
      fileSizeBytes: number;
      ditherApplied: boolean;
      blob: Blob | null;
      bytes: Uint8Array | null;
    }) => {
      const nextIndex = storagePrefs.exportedFilesIndex.includes(params.resolvedTargetPath)
        ? storagePrefs.exportedFilesIndex
        : [...storagePrefs.exportedFilesIndex, params.resolvedTargetPath];

      const updatedStoragePrefs: MixdownStoragePreferences = {
        ...storagePrefs,
        lastSubfolder: sanitizeSubfolderPath(subfolder),
        exportedFilesIndex: nextIndex,
      };

      const receipt: MixdownExportReceipt = {
        id: `exp-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        mixVersionId: options.mixVersionId,
        filename,
        targetPath: params.resolvedTargetPath,
        storageLocation: params.storageLocation,
        format: config.format,
        sampleRate: prepared.effectiveSampleRate,
        bitDepth:
          config.format === 'wav'
            ? config.wavBitDepth
            : config.format === 'flac'
            ? config.flacBitDepth
            : undefined,
        ...(config.format === 'flac'
          ? { flacCompressionLevel: config.flacCompressionLevel }
          : {}),
        ...(config.format === 'mp3'
          ? {
              mp3Mode: config.mp3Mode,
              ...(config.mp3Mode === 'cbr'
                ? { mp3BitrateKbps: config.mp3BitrateKbps }
                : { mp3VbrQuality: config.mp3VbrQuality }),
            }
          : {}),
        ditherApplied: params.ditherApplied,
        durationSeconds: prepared.metrics.durationSeconds,
        fileSizeBytes: params.fileSizeBytes,
        metrics: prepared.metrics,
        exportedAtIso: nowIso,
        status: 'ok',
      };

      return {
        receipt,
        blob: params.blob,
        bytes: params.bytes,
        updatedStoragePrefs,
      };
    };

    const runProgressiveWavToSink = async (
      sink: WavWritableSink
    ) => {
      try {
        return await encodePcmWavToWritableCooperative(
          [prepared.targetLeft, prepared.targetRight],
          prepared.effectiveSampleRate,
          sink,
          {
            bitDepth: config.wavBitDepth,
            dither: prepared.ditherRequested,
            metadata: prepared.meta,
            signal: options.signal,
            shouldCancel: options.shouldCancel,
            blockSamples: options.blockSamples,
            budgetMs: options.budgetMs,
            onProgress: (p) => options.onProgress?.(0.5 + p * 0.5),
            onBlockProcessed: options.onWavBlockProcessed,
          }
        );
      } catch (err) {
        if (err instanceof WavEncodeAbortedError) {
          throw createAbortError();
        }
        throw err;
      }
    };

    // Progressive WAV streaming path (avoids allocating full-file ArrayBuffer / Blob)
    if (canTryProgressiveWav) {
      if (options.writableStream) {
        const streamRes = await runProgressiveWavToSink(
          options.writableStream as WavWritableSink
        );
        return buildOkResult({
          storageLocation: storagePrefs.directoryHandle ? 'directory-handle' : 'file-picker',
          resolvedTargetPath: targetPath,
          fileSizeBytes: streamRes.totalByteLength,
          ditherApplied: streamRes.ditherApplied,
          blob: null,
          bytes: null,
        });
      }

      if (storagePrefs.directoryHandle) {
        const dir = await resolveNestedDirectory(storagePrefs.directoryHandle, subfolder, true);
        if (dir) {
          let fileExistedBefore = false;
          if (options.allowOverwrite) {
            try {
              await dir.getFileHandle(filename, { create: false });
              fileExistedBefore = true;
            } catch {
              fileExistedBefore = false;
            }
          }
          let createdNewHandle = false;
          let writable: FileSystemWritableFileStream | null = null;
          let streamInvoked = false;
          try {
            throwIfAborted(options.signal, options.shouldCancel);
            const fileHandle = await dir.getFileHandle(filename, { create: true });
            createdNewHandle = !fileExistedBefore;
            throwIfAborted(options.signal, options.shouldCancel);
            writable = await fileHandle.createWritable();
            streamInvoked = true;
            const streamRes = await runProgressiveWavToSink(
              writable as unknown as WavWritableSink
            );
            return buildOkResult({
              storageLocation: 'directory-handle',
              resolvedTargetPath: targetPath,
              fileSizeBytes: streamRes.totalByteLength,
              ditherApplied: streamRes.ditherApplied,
              blob: null,
              bytes: null,
            });
          } catch (err) {
            if (!streamInvoked && writable && typeof writable.abort === 'function' && !writable.locked) {
              await writable.abort(err).catch(() => {});
            }
            if (createdNewHandle && !fileExistedBefore && typeof dir.removeEntry === 'function') {
              await dir.removeEntry(filename).catch(() => {});
            }
            throw err;
          }
        }
      } else if (pickedFileHandle) {
        let resolvedTargetPath = targetPath;
        if (pickedFileHandle.name) {
          resolvedTargetPath = formatMixdownPathPreview(
            storagePrefs,
            subfolder,
            pickedFileHandle.name,
            config.format
          );
        }
        let writable: FileSystemWritableFileStream | null = null;
        let streamInvoked = false;
        try {
          throwIfAborted(options.signal, options.shouldCancel);
          writable = await pickedFileHandle.createWritable();
          streamInvoked = true;
          const streamRes = await runProgressiveWavToSink(
            writable as unknown as WavWritableSink
          );
          return buildOkResult({
            storageLocation: 'file-picker',
            resolvedTargetPath,
            fileSizeBytes: streamRes.totalByteLength,
            ditherApplied: streamRes.ditherApplied,
            blob: null,
            bytes: null,
          });
        } catch (err) {
          if (!streamInvoked && writable && typeof writable.abort === 'function' && !writable.locked) {
            await writable.abort(err).catch(() => {});
          }
          throw err;
        }
      }
    }

    // Standard buffered path (browser-download, FLAC/MP3, reuseWavBuffer, progressiveWav: false, or fallback)
    const encoded = await encodeMasterAudioFromPrepared(prepared, config, encodeOpts);
    throwIfAborted(options.signal, options.shouldCancel);

    let storageLocation: MixdownExportReceipt['storageLocation'] = 'browser-download';
    let resolvedTargetPath = targetPath;
    if (options.writableStream) {
      const sink = options.writableStream as WavWritableSink;
      const writer = typeof sink.getWriter === 'function' && !sink.locked ? sink.getWriter() : null;
      try {
        const payload = new Uint8Array(encoded.bytes);
        if (writer) {
          await writer.write(payload);
          await writer.close();
        } else if ('write' in sink && typeof sink.write === 'function') {
          await sink.write(payload);
          await sink.close();
        } else {
          throw new Error('El destino de escritura está bloqueado o no es válido.');
        }
      } catch (err) {
        if (writer) {
          await writer.abort(err).catch(() => {});
        } else if (typeof sink.abort === 'function') {
          await sink.abort(err).catch(() => {});
        }
        throw err;
      } finally {
        if (writer) {
          try {
            writer.releaseLock();
          } catch {
            // ignore
          }
        }
      }
      storageLocation = storagePrefs.directoryHandle ? 'directory-handle' : 'file-picker';
    } else if (storagePrefs.directoryHandle) {
      const dir = await resolveNestedDirectory(storagePrefs.directoryHandle, subfolder, true);
      if (dir) {
        const fileHandle = await dir.getFileHandle(filename, { create: true });
        const writable = await fileHandle.createWritable();
        await writable.write(new Uint8Array(encoded.bytes));
        await writable.close();
        storageLocation = 'directory-handle';
      } else if (options.triggerDownload !== false) {
        triggerBrowserDownload(encoded.blob, filename);
      }
    } else if (options.useSaveFilePicker && isFileSystemSavePickerSupported()) {
      const savePicker = (window as unknown as {
        showSaveFilePicker: (opts: {
          suggestedName: string;
          types?: Array<{ description: string; accept: Record<string, string[]> }>;
        }) => Promise<FileSystemFileHandle>;
      }).showSaveFilePicker;
      try {
        const fileHandle = await savePicker({
          suggestedName: filename,
          types: [
            {
              description: `${config.format.toUpperCase()} Audio`,
              accept: { [encoded.mimeType]: [`.${config.format}`] },
            },
          ],
        });
        const writable = await fileHandle.createWritable();
        await writable.write(new Uint8Array(encoded.bytes));
        await writable.close();
        storageLocation = 'file-picker';
        if (fileHandle.name) {
          resolvedTargetPath = formatMixdownPathPreview(
            storagePrefs,
            subfolder,
            fileHandle.name,
            config.format
          );
        }
      } catch (err) {
        if (isAbortError(err)) {
          throw new Error('Exportación cancelada en el selector de archivos.');
        }
        if (options.triggerDownload !== false) {
          triggerBrowserDownload(encoded.blob, filename);
        }
      }
    } else if (options.triggerDownload !== false) {
      triggerBrowserDownload(encoded.blob, filename);
    }

    return buildOkResult({
      storageLocation,
      resolvedTargetPath,
      fileSizeBytes: encoded.bytes.byteLength,
      ditherApplied: encoded.ditherApplied,
      blob: encoded.blob,
      bytes: encoded.bytes,
    });
  } catch (err) {
    const isAbort = isAbortError(err);
    const message = isAbort
      ? 'Exportación cancelada por el usuario sin alterar archivos ni la sesión.'
      : err instanceof Error
      ? err.message
      : 'Error al codificar o guardar el mixdown.';
    const sampleCount = Math.min(masterLeft.length, masterRight.length);
    const durationSeconds = sampleCount / Math.max(1, masterSampleRate);
    return {
      receipt: {
        id: `exp-err-${Date.now()}`,
        mixVersionId: options.mixVersionId,
        filename,
        targetPath,
        storageLocation: storagePrefs.directoryHandle ? 'directory-handle' : 'browser-download',
        format: config.format,
        sampleRate: resolveSessionSampleRate(
          config.sampleRate,
          resolveSessionSampleRate(masterSampleRate, 48000)
        ),
        ditherApplied: false,
        durationSeconds,
        fileSizeBytes: 0,
        metrics: isAbort
          ? {
              peakLinear: 0,
              peakDbfs: -120,
              rmsDbfs: -120,
              integratedLufs: -70,
              clippedSamples: 0,
              hasClipping: false,
              durationSeconds,
              sampleCount,
            }
          : measureStereoAudioMetrics(masterLeft, masterRight, masterSampleRate),
        exportedAtIso: nowIso,
        status: 'error',
        errorMessage: message,
      },
      blob: null,
      bytes: null,
      updatedStoragePrefs: storagePrefs,
      ...(isAbort ? { cancelled: true } : {}),
    };
  }
}
