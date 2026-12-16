import { nominalSecondsToMeters } from './TapePosition';
import { SparseTapeMedium, TAPE_CHUNK_SAMPLES } from './Cassette';
import type { TrackState } from '../session/Track';

export interface TapeSignalSegment {
  startMeters: number;
  endMeters: number;
  peak: number;
  generation: number;
}

export type TrackSignalActivityTuple = [
  TapeSignalSegment[],
  TapeSignalSegment[],
  TapeSignalSegment[],
  TapeSignalSegment[],
];

export const EMPTY_TRACK_SIGNAL_ACTIVITY: TrackSignalActivityTuple = [[], [], [], []];

// 25 ms @ 48 kHz (exact divisor of TAPE_CHUNK_SAMPLES = 192000 -> 160 windows per chunk)
const WINDOW_SAMPLES_48K = 1200;
const RMS_ACTIVITY_THRESHOLD = 0.0018;
const PEAK_ACTIVITY_THRESHOLD = 0.0045;

export interface AnalyzeTapeActivityParams {
  tape: SparseTapeMedium;
  nominalSpeedMetersPerSec: number;
  sampleRate: number;
  tracks?: readonly TrackState[];
}

export interface AnalyzeTapeActivityCooperativeOptions {
  cache?: TapeActivityIncrementalCache;
  budgetMs?: number;
  shouldCancel?: () => boolean;
}

interface ChunkRun {
  absStart: number;
  absEnd: number;
  peak: number;
}

interface CachedChunkActivityEntry {
  chunkVersion: number;
  chunkLen: number;
  windowSamples: number;
  runs: ChunkRun[];
}

interface CachedTrackActivityEntry {
  trackRevision: number;
  sampleRate: number;
  nominalSpeedMetersPerSec: number;
  totalSamplesPerTrack: number;
  recordingsDigest: string;
  segments: TapeSignalSegment[];
}

export interface TapeActivityCacheStats {
  trackCacheHits: number;
  chunkCacheHits: number;
  chunksScanned: number;
}

function resolveRegionGeneration(
  startMeters: number,
  endMeters: number,
  track: TrackState | undefined
): number {
  if (!track || track.recordings.length === 0) return 1;
  let maxGen = 1;
  for (let i = 0; i < track.recordings.length; i++) {
    const r = track.recordings[i];
    if (r.endPosition >= startMeters && r.startPosition <= endMeters && r.generation > maxGen) {
      maxGen = r.generation;
    }
  }
  return maxGen;
}

function computeTrackRecordingsDigest(track: TrackState | undefined): string {
  const recs = track?.recordings;
  if (!recs || recs.length === 0) return '0';
  let acc = `${recs.length}`;
  for (let i = 0; i < recs.length; i++) {
    const r = recs[i];
    acc += `|${r.generation}:${r.startPosition}:${r.endPosition}`;
  }
  return acc;
}

const SHARED_ACTIVITY_READ_BUF = new Float32Array(TAPE_CHUNK_SAMPLES);

function scanSingleChunkRuns(
  tape: SparseTapeMedium,
  trackIndex: number,
  chunkId: number,
  chunkLen: number,
  windowSamples: number,
  chunkReadBuf: Float32Array
): ChunkRun[] {
  const chunkBaseSample = chunkId * TAPE_CHUNK_SAMPLES;
  tape.readBlock(trackIndex, chunkBaseSample, chunkReadBuf, chunkLen);

  const runs: ChunkRun[] = [];
  let activeStart = -1;
  let activeEnd = -1;
  let activePeak = 0;

  for (let off = 0; off < chunkLen; off += windowSamples) {
    const winEnd = Math.min(chunkLen, off + windowSamples);
    const winLen = winEnd - off;
    let sumSq = 0;
    let peak = 0;
    for (let i = off; i < winEnd; i++) {
      const v = chunkReadBuf[i];
      const av = v < 0 ? -v : v;
      if (av > peak) peak = av;
      sumSq += v * v;
    }
    const rms = Math.sqrt(sumSq / Math.max(1, winLen));
    const hasSignal = rms >= RMS_ACTIVITY_THRESHOLD || peak >= PEAK_ACTIVITY_THRESHOLD;

    if (hasSignal) {
      const absStart = chunkBaseSample + off;
      const absEnd = chunkBaseSample + winEnd;
      if (activeStart < 0) {
        activeStart = absStart;
        activeEnd = absEnd;
        activePeak = peak;
      } else {
        activeEnd = absEnd;
        if (peak > activePeak) activePeak = peak;
      }
    } else if (activeStart >= 0) {
      runs.push({ absStart: activeStart, absEnd: activeEnd, peak: activePeak });
      activeStart = -1;
      activeEnd = -1;
      activePeak = 0;
    }
  }

  if (activeStart >= 0) {
    runs.push({ absStart: activeStart, absEnd: activeEnd, peak: activePeak });
  }
  return runs;
}

function stitchChunkRunsToSegments(
  chunkRunsList: ReadonlyArray<ReadonlyArray<ChunkRun>>,
  safeRate: number,
  nominalSpeedMetersPerSec: number,
  trackMeta: TrackState | undefined
): TapeSignalSegment[] {
  const segs: TapeSignalSegment[] = [];
  let activeStartSample = -1;
  let activeEndSample = -1;
  let activePeak = 0;

  const flushSegment = () => {
    if (activeStartSample < 0 || activeEndSample <= activeStartSample) return;
    const startMeters = nominalSecondsToMeters(
      activeStartSample / safeRate,
      nominalSpeedMetersPerSec
    );
    const endMeters = nominalSecondsToMeters(
      activeEndSample / safeRate,
      nominalSpeedMetersPerSec
    );
    if (endMeters > startMeters) {
      const generation = resolveRegionGeneration(startMeters, endMeters, trackMeta);
      const last = segs[segs.length - 1];
      if (last && last.generation === generation && startMeters - last.endMeters <= 1e-5) {
        last.endMeters = endMeters;
        if (activePeak > last.peak) last.peak = activePeak;
      } else {
        segs.push({
          startMeters,
          endMeters,
          peak: activePeak,
          generation,
        });
      }
    }
    activeStartSample = -1;
    activeEndSample = -1;
    activePeak = 0;
  };

  for (let c = 0; c < chunkRunsList.length; c++) {
    const runs = chunkRunsList[c];
    for (let rIdx = 0; rIdx < runs.length; rIdx++) {
      const run = runs[rIdx];
      if (activeStartSample >= 0 && run.absStart === activeEndSample) {
        activeEndSample = run.absEnd;
        if (run.peak > activePeak) activePeak = run.peak;
      } else {
        flushSegment();
        activeStartSample = run.absStart;
        activeEndSample = run.absEnd;
        activePeak = run.peak;
      }
    }
  }

  flushSegment();
  return segs;
}

function cloneSegments(segs: readonly TapeSignalSegment[]): TapeSignalSegment[] {
  const out = new Array<TapeSignalSegment>(segs.length);
  for (let i = 0; i < segs.length; i++) {
    const s = segs[i];
    out[i] = { ...s };
  }
  return out;
}

export class TapeActivityIncrementalCache {
  private tapeInstanceId: number | null = null;
  private readonly chunkCaches: Array<Map<number, CachedChunkActivityEntry>> = [
    new Map(),
    new Map(),
    new Map(),
    new Map(),
  ];
  private readonly trackCaches: Array<CachedTrackActivityEntry | null> = [
    null,
    null,
    null,
    null,
  ];
  public stats: TapeActivityCacheStats = {
    trackCacheHits: 0,
    chunkCacheHits: 0,
    chunksScanned: 0,
  };

  public reset(nextTapeInstanceId: number | null = null): void {
    this.tapeInstanceId = nextTapeInstanceId;
    for (let t = 0; t < 4; t++) {
      this.chunkCaches[t].clear();
      this.trackCaches[t] = null;
    }
  }

  public ensureTape(tapeInstanceId: number): void {
    if (this.tapeInstanceId !== tapeInstanceId) {
      this.reset(tapeInstanceId);
    }
  }

  public getTrackEntry(trackIndex: number): CachedTrackActivityEntry | null {
    return this.trackCaches[trackIndex] ?? null;
  }

  public setTrackEntry(trackIndex: number, entry: CachedTrackActivityEntry): void {
    this.trackCaches[trackIndex] = entry;
  }

  public getChunkMap(trackIndex: number): Map<number, CachedChunkActivityEntry> {
    return this.chunkCaches[trackIndex];
  }

  public resetStats(): void {
    this.stats = {
      trackCacheHits: 0,
      chunkCacheHits: 0,
      chunksScanned: 0,
    };
  }
}

function nowMs(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

function yieldToMainThread(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function getOrScanChunkRuns(
  tape: SparseTapeMedium,
  trackIndex: number,
  chunkId: number,
  chunkLen: number,
  windowSamples: number,
  readBuf: Float32Array,
  cache?: TapeActivityIncrementalCache
): ChunkRun[] {
  if (cache) {
    const chunkMap = cache.getChunkMap(trackIndex);
    const chunkVersion = tape.getChunkVersion(trackIndex, chunkId);
    const cached = chunkMap.get(chunkId);
    if (
      cached &&
      cached.chunkVersion === chunkVersion &&
      cached.chunkLen === chunkLen &&
      cached.windowSamples === windowSamples
    ) {
      cache.stats.chunkCacheHits += 1;
      return cached.runs;
    }
    const runs = scanSingleChunkRuns(tape, trackIndex, chunkId, chunkLen, windowSamples, readBuf);
    cache.stats.chunksScanned += 1;
    chunkMap.set(chunkId, {
      chunkVersion,
      chunkLen,
      windowSamples,
      runs,
    });
    return runs;
  }
  return scanSingleChunkRuns(tape, trackIndex, chunkId, chunkLen, windowSamples, readBuf);
}

/**
 * Computes real time-domain signal activity segments across all 4 tracks from the
 * actual samples stored in SparseTapeMedium. When an incremental cache is supplied,
 * unmodified tracks skip in O(1) and only mutated chunks are re-scanned while
 * producing bit-identical segment outputs.
 */
export function analyzeTapeSignalActivity(
  params: AnalyzeTapeActivityParams,
  cache?: TapeActivityIncrementalCache
): TrackSignalActivityTuple {
  const { tape, nominalSpeedMetersPerSec, sampleRate, tracks } = params;
  const safeRate = Math.max(8000, sampleRate || 48000);
  const windowSamples = Math.max(
    256,
    Math.round((WINDOW_SAMPLES_48K * safeRate) / 48000)
  );
  cache?.ensureTape(tape.tapeInstanceId);
  const chunkReadBuf = SHARED_ACTIVITY_READ_BUF;
  const result: TrackSignalActivityTuple = [[], [], [], []];

  for (let t = 0; t < 4; t++) {
    const trackMeta = tracks?.[t];
    const trackRevision = tape.getTrackRevision(t);
    const recordingsDigest = cache ? computeTrackRecordingsDigest(trackMeta) : '';
    const cachedTrack = cache?.getTrackEntry(t);
    if (
      cache &&
      cachedTrack &&
      cachedTrack.trackRevision === trackRevision &&
      cachedTrack.sampleRate === safeRate &&
      cachedTrack.nominalSpeedMetersPerSec === nominalSpeedMetersPerSec &&
      cachedTrack.totalSamplesPerTrack === tape.totalSamplesPerTrack &&
      cachedTrack.recordingsDigest === recordingsDigest
    ) {
      cache.stats.trackCacheHits += 1;
      result[t] = cloneSegments(cachedTrack.segments);
      continue;
    }

    const chunkIds = tape.getAllocatedChunkIds(t);
    if (chunkIds.length === 0) {
      if (cache) {
        cache.getChunkMap(t).clear();
        cache.setTrackEntry(t, {
          trackRevision,
          sampleRate: safeRate,
          nominalSpeedMetersPerSec,
          totalSamplesPerTrack: tape.totalSamplesPerTrack,
          recordingsDigest,
          segments: [],
        });
      }
      continue;
    }

    if (cache) {
      const chunkMap = cache.getChunkMap(t);
      if (chunkMap.size > chunkIds.length) {
        const allocatedSet = new Set(chunkIds);
        for (const existingId of chunkMap.keys()) {
          if (!allocatedSet.has(existingId)) {
            chunkMap.delete(existingId);
          }
        }
      }
    }

    const chunkRunsList: ChunkRun[][] = [];
    for (let cIdx = 0; cIdx < chunkIds.length; cIdx++) {
      const chunkId = chunkIds[cIdx];
      const chunkBaseSample = chunkId * TAPE_CHUNK_SAMPLES;
      const chunkLen = Math.min(TAPE_CHUNK_SAMPLES, tape.totalSamplesPerTrack - chunkBaseSample);
      if (chunkLen <= 0) continue;
      chunkRunsList.push(
        getOrScanChunkRuns(tape, t, chunkId, chunkLen, windowSamples, chunkReadBuf, cache)
      );
    }

    const segs = stitchChunkRunsToSegments(
      chunkRunsList,
      safeRate,
      nominalSpeedMetersPerSec,
      trackMeta
    );
    if (cache) {
      cache.setTrackEntry(t, {
        trackRevision,
        sampleRate: safeRate,
        nominalSpeedMetersPerSec,
        totalSamplesPerTrack: tape.totalSamplesPerTrack,
        recordingsDigest,
        segments: segs,
      });
      result[t] = cloneSegments(segs);
    } else {
      result[t] = segs;
    }
  }

  return result;
}

/**
 * Cooperative time-sliced variant of analyzeTapeSignalActivity for large background
 * refreshes or session loads. Yields cleanly between chunks when slice duration
 * exceeds `budgetMs` and aborts safely if `shouldCancel` returns true.
 */
export async function analyzeTapeSignalActivityCooperative(
  params: AnalyzeTapeActivityParams,
  options: AnalyzeTapeActivityCooperativeOptions = {}
): Promise<TrackSignalActivityTuple | null> {
  const { tape, nominalSpeedMetersPerSec, sampleRate, tracks } = params;
  const { cache, budgetMs = 4, shouldCancel } = options;
  if (shouldCancel?.()) return null;

  const safeRate = Math.max(8000, sampleRate || 48000);
  const windowSamples = Math.max(
    256,
    Math.round((WINDOW_SAMPLES_48K * safeRate) / 48000)
  );
  cache?.ensureTape(tape.tapeInstanceId);
  const localReadBuf = new Float32Array(TAPE_CHUNK_SAMPLES);
  const result: TrackSignalActivityTuple = [[], [], [], []];
  let sliceStartMs = nowMs();

  for (let t = 0; t < 4; t++) {
    if (shouldCancel?.()) return null;
    const trackMeta = tracks?.[t];
    const trackRevision = tape.getTrackRevision(t);
    const recordingsDigest = cache ? computeTrackRecordingsDigest(trackMeta) : '';
    const cachedTrack = cache?.getTrackEntry(t);
    if (
      cache &&
      cachedTrack &&
      cachedTrack.trackRevision === trackRevision &&
      cachedTrack.sampleRate === safeRate &&
      cachedTrack.nominalSpeedMetersPerSec === nominalSpeedMetersPerSec &&
      cachedTrack.totalSamplesPerTrack === tape.totalSamplesPerTrack &&
      cachedTrack.recordingsDigest === recordingsDigest
    ) {
      cache.stats.trackCacheHits += 1;
      result[t] = cloneSegments(cachedTrack.segments);
      continue;
    }

    const chunkIds = tape.getAllocatedChunkIds(t);
    if (chunkIds.length === 0) {
      if (cache) {
        cache.getChunkMap(t).clear();
        cache.setTrackEntry(t, {
          trackRevision,
          sampleRate: safeRate,
          nominalSpeedMetersPerSec,
          totalSamplesPerTrack: tape.totalSamplesPerTrack,
          recordingsDigest,
          segments: [],
        });
      }
      continue;
    }

    const chunkRunsList: ChunkRun[][] = [];
    for (let cIdx = 0; cIdx < chunkIds.length; cIdx++) {
      if (shouldCancel?.()) return null;
      const chunkId = chunkIds[cIdx];
      const chunkBaseSample = chunkId * TAPE_CHUNK_SAMPLES;
      const chunkLen = Math.min(TAPE_CHUNK_SAMPLES, tape.totalSamplesPerTrack - chunkBaseSample);
      if (chunkLen <= 0) continue;

      const hadCacheHitBefore = cache ? cache.stats.chunkCacheHits : 0;
      chunkRunsList.push(
        getOrScanChunkRuns(tape, t, chunkId, chunkLen, windowSamples, localReadBuf, cache)
      );
      const scannedNewChunk = !cache || cache.stats.chunkCacheHits === hadCacheHitBefore;

      if (scannedNewChunk && budgetMs > 0 && nowMs() - sliceStartMs >= budgetMs) {
        await yieldToMainThread();
        if (shouldCancel?.()) return null;
        sliceStartMs = nowMs();
      }
    }

    const segs = stitchChunkRunsToSegments(
      chunkRunsList,
      safeRate,
      nominalSpeedMetersPerSec,
      trackMeta
    );
    if (cache) {
      cache.setTrackEntry(t, {
        trackRevision,
        sampleRate: safeRate,
        nominalSpeedMetersPerSec,
        totalSamplesPerTrack: tape.totalSamplesPerTrack,
        recordingsDigest,
        segments: segs,
      });
      result[t] = cloneSegments(segs);
    } else {
      result[t] = segs;
    }
  }

  return result;
}
