import type { SessionSampleRate } from '../audio/AudioStandard';
import type { PerformanceProfileSpec } from './PerformanceProfile';
import type { AudioRealtimeBackend } from './AudioEngine';

export const LATENCY_CALIBRATION_STORAGE_KEY = 'case.audio.latencyCalibration.v1';
export const MAX_INPUT_ALIGNMENT_DELAY_SAMPLES = 4096;

export type LatencyCalibrationMethod = 'none' | 'manual' | 'loopback';

export interface DeviceLatencyCalibrationEntry {
  deviceId: string;
  deviceLabel?: string;
  /**
   * Unmeasured hardware/driver round-trip residual detected by loopback calibration
   * (total measured loopback lag minus known browser base/output/SRC/fallback latency).
   */
  residualIoOffsetMs: number;
  /** User fine-trim adjustment in milliseconds (-250..+250). */
  manualTrimMs: number;
  calibrationMethod: LatencyCalibrationMethod;
  measuredRoundTripMs?: number;
  measuredAtSampleRate?: number;
  measuredOutputDeviceId?: string;
  updatedAtIso: string;
}

export interface ConnectedInputStreamLatencyDescriptor {
  channelIndex: number; // mixer channel index 0..5
  deviceId: string;
  deviceLabel?: string;
  /** Value from MediaStreamTrack.getSettings().latency (seconds), or null if unavailable. */
  reportedLatencySec: number | null;
}

export interface PerInputSlotLatencyDiagnostic {
  channelIndex: number; // 0..5
  deviceId: string;
  deviceLabel: string;
  reportedLatencyMs: number | null;
  calibrationOffsetMs: number;
  differentialDelaySamples: number;
  differentialDelayMs: number;
}

export type OutputLatencySource =
  | 'outputLatency'
  | 'getOutputTimestamp-fallback'
  | 'unavailable';

export type LatencyMeasurementStatus =
  | 'measured-loopback'
  | 'measured-loopback-invalidated'
  | 'estimated-api'
  | 'partial-estimate'
  | 'unavailable';

export interface AudioLatencyBreakdown {
  inputLatencyMs: number;
  outputLatencyMs: number;
  internalBlockSize: number;
  internalBlockMs: number;
  pdcLatencySamples: number;
  pdcLatencyMs: number;
  limiterLookaheadSamples: number;
  limiterLookaheadMs: number;
  srcLatencySamples: number;
  srcLatencyMs: number;
  totalEstimatedMs: number;
  bufferProfileDecoupledFromSampleRate: boolean;
  isNativeSampleRate: boolean;

  // Detailed phase-2 latency telemetry (additive, strictly separating each domain):
  audioContextAvailable: boolean;
  deviceSampleRate: number;
  sessionSampleRate: number;
  backend: AudioRealtimeBackend;
  extraBackendBlockMs: number;
  baseLatencyMs: number;
  baseLatencyKnown: boolean;
  hardwareOutputLatencyMs: number;
  reportedOutputLatencyMs: number | null;
  outputLatencySource: OutputLatencySource;
  timestampOutputLatencyMs: number | null;
  reportedCaptureLatencyMs: number;
  reportedCaptureLatencyKnown: boolean;
  srcInputLatencyMs: number;
  srcOutputLatencyMs: number;
  calibrationOffsetMs: number;
  residualIoOffsetMs: number;
  manualTrimMs: number;
  calibrationMethod: LatencyCalibrationMethod;
  calibratedDeviceId: string | null;
  hasPhysicalLoopbackMeasurement: boolean;
  physicalLoopbackMeasurementValid: boolean;
  latencyMeasurementStatus: LatencyMeasurementStatus;
  hardwareIoLatencyFullyReported: boolean;
  measuredRoundTripMs: number | null;
  measuredAtSampleRate: number | null;
  measuredOutputDeviceId: string | null;
  measuredAtIso: string | null;
  sampleRateChangedSinceMeasurement: boolean;
  outputDeviceChangedSinceMeasurement: boolean;
  activeMonitorPlaybackDelaySamples: number;
  activeMonitorPlaybackDelayMs: number;
  appliedRecordCompensationMs: number;
  appliedRecordCompensationSamples: number;
  monitoringOneWayMs: number;
  perInputLatencyMs: number[];
  perInputReportedKnown: boolean[];
  perInputAlignmentDelaySamples: number[];
  perInputSlotDiagnostics: PerInputSlotLatencyDiagnostic[];
}

export interface ComputedLatencyPlan {
  breakdown: AudioLatencyBreakdown;
  recordCompensationSamples: number;
  perInputDelaySamples: number[]; // length 6: integer alignment delay per input slot 0..5
}

export interface ComputeLatencyPlanInput {
  ctx: AudioContext | null;
  backend: AudioRealtimeBackend;
  deviceSampleRate: number;
  sessionSampleRate: SessionSampleRate;
  profileSpec: PerformanceProfileSpec;
  pdcLatencySamples: number;
  limiterLookaheadSamples: number;
  activeMonitorPlaybackDelaySamples: number;
  activeMonitorInputChannelDelaySamples?: number;
  selectedOutputDeviceId?: string | null;
  assignedExternalDeviceIds?: readonly string[];
  connectedStreams: readonly ConnectedInputStreamLatencyDescriptor[];
  calibrations: ReadonlyMap<string, DeviceLatencyCalibrationEntry>;
}

const STREAMING_CUBIC_FILTER_GROUP_DELAY_SAMPLES = 3;
const WORKLET_SRC_INPUT_RING_PREFILL_SAMPLES = 2;

function finiteNonNegative(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

export function clampManualTrimMs(ms: number): number {
  if (!Number.isFinite(ms)) return 0;
  return Math.max(-250, Math.min(250, Math.round(ms * 100) / 100));
}

export function clampResidualOffsetMs(ms: number): number {
  if (!Number.isFinite(ms)) return 0;
  return Math.max(-250, Math.min(500, Math.round(ms * 100) / 100));
}

export function normalizeLatencyDeviceKey(deviceId?: string | null): string {
  const trimmed = typeof deviceId === 'string' ? deviceId.trim() : '';
  return trimmed.length > 0 ? trimmed : 'default';
}

export function loadPersistedDeviceLatencyCalibrations(): Map<string, DeviceLatencyCalibrationEntry> {
  const map = new Map<string, DeviceLatencyCalibrationEntry>();
  if (typeof window === 'undefined' || !window.localStorage) {
    return map;
  }
  try {
    const raw = window.localStorage.getItem(LATENCY_CALIBRATION_STORAGE_KEY);
    if (!raw) return map;
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object') return map;
    const entries = Array.isArray(parsed)
      ? parsed
      : Object.values(parsed as Record<string, unknown>);
    for (const item of entries) {
      if (!item || typeof item !== 'object') continue;
      const rec = item as Partial<DeviceLatencyCalibrationEntry>;
      const deviceId = normalizeLatencyDeviceKey(rec.deviceId);
      const residualIoOffsetMs = clampResidualOffsetMs(rec.residualIoOffsetMs ?? 0);
      const manualTrimMs = clampManualTrimMs(rec.manualTrimMs ?? 0);
      const calibrationMethod: LatencyCalibrationMethod =
        rec.calibrationMethod === 'loopback' || rec.calibrationMethod === 'manual'
          ? rec.calibrationMethod
          : 'none';
      map.set(deviceId, {
        deviceId,
        deviceLabel: typeof rec.deviceLabel === 'string' ? rec.deviceLabel : undefined,
        residualIoOffsetMs,
        manualTrimMs,
        calibrationMethod,
        measuredRoundTripMs:
          typeof rec.measuredRoundTripMs === 'number' && Number.isFinite(rec.measuredRoundTripMs)
            ? rec.measuredRoundTripMs
            : undefined,
        measuredAtSampleRate:
          typeof rec.measuredAtSampleRate === 'number' && Number.isFinite(rec.measuredAtSampleRate)
            ? rec.measuredAtSampleRate
            : undefined,
        measuredOutputDeviceId:
          typeof rec.measuredOutputDeviceId === 'string' && rec.measuredOutputDeviceId.trim().length > 0
            ? normalizeLatencyDeviceKey(rec.measuredOutputDeviceId)
            : undefined,
        updatedAtIso:
          typeof rec.updatedAtIso === 'string' && rec.updatedAtIso.length > 0
            ? rec.updatedAtIso
            : new Date(0).toISOString(),
      });
    }
  } catch {
    // Ignore malformed persisted calibration entries
  }
  return map;
}

export function savePersistedDeviceLatencyCalibrations(
  map: ReadonlyMap<string, DeviceLatencyCalibrationEntry>
): void {
  if (typeof window === 'undefined' || !window.localStorage) {
    return;
  }
  try {
    const obj: Record<string, DeviceLatencyCalibrationEntry> = {};
    for (const [k, v] of map.entries()) {
      obj[k] = v;
    }
    window.localStorage.setItem(LATENCY_CALIBRATION_STORAGE_KEY, JSON.stringify(obj));
  } catch {
    // Ignore storage quota / privacy restrictions
  }
}

/**
 * Inspects AudioContext.getOutputTimestamp() safely when the context is running.
 * Returns null if unsupported, stationary, or out of plausible real-time bounds.
 */
export function measureOutputLatencyFromTimestampMs(ctx: AudioContext | null): number | null {
  if (!ctx || ctx.state !== 'running' || typeof ctx.getOutputTimestamp !== 'function') {
    return null;
  }
  try {
    const ts = ctx.getOutputTimestamp();
    if (
      !ts ||
      typeof ts.contextTime !== 'number' ||
      typeof ts.performanceTime !== 'number' ||
      !Number.isFinite(ts.contextTime) ||
      !Number.isFinite(ts.performanceTime) ||
      ts.contextTime <= 0 ||
      ts.performanceTime <= 0 ||
      !Number.isFinite(ctx.currentTime)
    ) {
      return null;
    }
    const perfNow =
      typeof performance !== 'undefined' && typeof performance.now === 'function'
        ? performance.now()
        : Date.now();
    const perfDeltaSec = (perfNow - ts.performanceTime) / 1000;
    // Project output presentation time at "now" and subtract from render clock currentTime
    const outputDelaySec = ctx.currentTime - (ts.contextTime + perfDeltaSec);
    if (!Number.isFinite(outputDelaySec) || outputDelaySec < 0 || outputDelaySec > 0.5) {
      return null;
    }
    return outputDelaySec * 1000;
  } catch {
    return null;
  }
}

/**
 * Computes exact SRC round-trip and group delay in project-rate samples when
 * deviceSampleRate !== sessionSampleRate (0 when native rate matches).
 */
export function computeSrcLatencyDetails(
  deviceSampleRate: number,
  sessionSampleRate: SessionSampleRate
): {
  isNativeSampleRate: boolean;
  inputSrcProjectSamples: number;
  outputSrcProjectSamples: number;
  totalSrcProjectSamples: number;
  totalSrcMs: number;
} {
  const safeDevRate = Math.max(8000, deviceSampleRate || sessionSampleRate);
  const isNative = Math.abs(safeDevRate - sessionSampleRate) < 0.5;
  if (isNative) {
    return {
      isNativeSampleRate: true,
      inputSrcProjectSamples: 0,
      outputSrcProjectSamples: 0,
      totalSrcProjectSamples: 0,
      totalSrcMs: 0,
    };
  }
  const inputDeviceDelaySamples =
    STREAMING_CUBIC_FILTER_GROUP_DELAY_SAMPLES + WORKLET_SRC_INPUT_RING_PREFILL_SAMPLES;
  const inputSrcProjectSamples = inputDeviceDelaySamples * (sessionSampleRate / safeDevRate);
  const outputSrcProjectSamples = STREAMING_CUBIC_FILTER_GROUP_DELAY_SAMPLES;
  const totalSrcProjectSamples = inputSrcProjectSamples + outputSrcProjectSamples;
  const totalSrcMs = (totalSrcProjectSamples / sessionSampleRate) * 1000;
  return {
    isNativeSampleRate: false,
    inputSrcProjectSamples,
    outputSrcProjectSamples,
    totalSrcProjectSamples,
    totalSrcMs,
  };
}

/**
 * Pure, deterministic breakdown + recording compensation calculator.
 * Never invents arbitrary hardware delays and never double-counts baseLatency,
 * outputLatency, getOutputTimestamp(), or the synchronous 128-sample Worklet quantum.
 */
export function computeAudioLatencyPlan(input: ComputeLatencyPlanInput): ComputedLatencyPlan {
  const sessionRate = input.sessionSampleRate;
  const deviceRate = Math.max(8000, input.deviceSampleRate || sessionRate);
  const ctxLike = input.ctx as (AudioContext & { baseLatency?: number; outputLatency?: number }) | null;
  const ctxActive = Boolean(ctxLike && ctxLike.state !== 'closed');

  const rawBaseLatencySec = ctxActive ? finiteNonNegative(ctxLike?.baseLatency) : null;
  const baseLatencyKnown = rawBaseLatencySec !== null;
  const baseLatencySec = rawBaseLatencySec ?? 0;
  const baseLatencyMs = baseLatencySec * 1000;

  const rawOutputSec = ctxActive ? finiteNonNegative(ctxLike?.outputLatency) : null;
  const reportedOutputLatencyMs = rawOutputSec !== null ? rawOutputSec * 1000 : null;
  const timestampOutputLatencyMs = ctxActive ? measureOutputLatencyFromTimestampMs(input.ctx) : null;
  // Use AudioContext.outputLatency when available (> 0); fall back to getOutputTimestamp() only when missing/0.
  let outputLatencySource: OutputLatencySource = 'unavailable';
  let hardwareOutputLatencyMs = 0;
  if (reportedOutputLatencyMs !== null && reportedOutputLatencyMs > 0) {
    outputLatencySource = 'outputLatency';
    hardwareOutputLatencyMs = reportedOutputLatencyMs;
  } else if (timestampOutputLatencyMs !== null) {
    outputLatencySource = 'getOutputTimestamp-fallback';
    hardwareOutputLatencyMs = timestampOutputLatencyMs;
  }

  // Total Web Audio output pipeline latency (base render buffer + hardware/driver DAC queue)
  const outputLatencyMs = baseLatencyMs + hardwareOutputLatencyMs;

  const internalBlockSize =
    input.backend === 'scriptprocessor-fallback' ? input.profileSpec.fallbackBufferSize : 128;
  const internalBlockMs = (internalBlockSize / deviceRate) * 1000;

  // ScriptProcessorNode adds main-thread double buffering on top of baseLatency.
  // AudioWorklet executes synchronously at the Web Audio render quantum already encompassed by baseLatency.
  const extraBackendBlockMs =
    input.backend === 'scriptprocessor-fallback' ? internalBlockMs : 0;

  const pdcLatencySamples = Math.max(0, Math.round(input.pdcLatencySamples));
  const limiterLookaheadSamples = Math.max(0, Math.round(input.limiterLookaheadSamples));
  const pdcLatencyMs = (pdcLatencySamples / sessionRate) * 1000;
  const limiterLookaheadMs = (limiterLookaheadSamples / sessionRate) * 1000;

  const srcDetails = computeSrcLatencyDetails(deviceRate, sessionRate);
  const srcLatencySamples = srcDetails.isNativeSampleRate
    ? 0
    : Math.max(1, Math.round(srcDetails.totalSrcProjectSamples));
  const srcLatencyMs = srcDetails.totalSrcMs;
  const srcInputLatencyMs = (srcDetails.inputSrcProjectSamples / sessionRate) * 1000;
  const srcOutputLatencyMs = (srcDetails.outputSrcProjectSamples / sessionRate) * 1000;

  const selectedOutKey =
    typeof input.selectedOutputDeviceId === 'string' && input.selectedOutputDeviceId.trim().length > 0
      ? normalizeLatencyDeviceKey(input.selectedOutputDeviceId)
      : null;

  const isLoopbackEntryValid = (cal: DeviceLatencyCalibrationEntry | undefined | null): boolean => {
    if (!cal || cal.calibrationMethod !== 'loopback') return false;
    if (typeof cal.measuredRoundTripMs !== 'number' || !Number.isFinite(cal.measuredRoundTripMs)) {
      return false;
    }
    if (
      typeof cal.measuredAtSampleRate === 'number' &&
      Number.isFinite(cal.measuredAtSampleRate) &&
      Math.abs(cal.measuredAtSampleRate - deviceRate) >= 1
    ) {
      return false;
    }
    if (
      selectedOutKey !== null &&
      typeof cal.measuredOutputDeviceId === 'string' &&
      cal.measuredOutputDeviceId.trim().length > 0 &&
      normalizeLatencyDeviceKey(cal.measuredOutputDeviceId) !== selectedOutKey
    ) {
      return false;
    }
    return true;
  };

  const perInputLatencyMs = [0, 0, 0, 0, 0, 0];
  const perInputKnown = [false, false, false, false, false, false];
  const perInputCalibrationMs = [0, 0, 0, 0, 0, 0];
  let primaryDeviceId: string | null = null;
  let primaryCalibrationEntry: DeviceLatencyCalibrationEntry | null = null;
  let primaryResidualMs = 0;
  let primaryManualTrimMs = 0;
  let primaryMethod: LatencyCalibrationMethod = 'none';
  let maxCapturePlusCalMs = 0;
  let representativeReportedCaptureMs = 0;
  let anyReportedCaptureKnown = false;
  const explicitExternalHardware = (input.assignedExternalDeviceIds ?? [])
    .map((id) => normalizeLatencyDeviceKey(id))
    .filter((id) => id !== 'default' && id !== 'test-synth');

  if (input.connectedStreams.length > 0) {
    for (const st of input.connectedStreams) {
      const ch = st.channelIndex;
      if (ch < 0 || ch >= 6) continue;
      const devKey = normalizeLatencyDeviceKey(st.deviceId);
      const repSec = finiteNonNegative(st.reportedLatencySec);
      const repMs = repSec !== null ? repSec * 1000 : 0;
      if (repSec !== null) {
        perInputKnown[ch] = true;
        anyReportedCaptureKnown = true;
      }
      // Strictly bind calibration by exact deviceId (never inherit 'default' calibration for a distinct hardware device)
      const cal =
        devKey === 'default'
          ? input.calibrations.get('default')
          : input.calibrations.get(devKey);
      const validLoopback = isLoopbackEntryValid(cal);
      const rawResidualMs = cal ? cal.residualIoOffsetMs : 0;
      const residualMs =
        cal?.calibrationMethod === 'loopback'
          ? validLoopback
            ? rawResidualMs
            : 0
          : rawResidualMs;
      const manualMs = cal ? cal.manualTrimMs : 0;
      const effectiveMethod: LatencyCalibrationMethod =
        cal?.calibrationMethod === 'loopback'
          ? validLoopback
            ? 'loopback'
            : manualMs !== 0
            ? 'manual'
            : 'none'
          : cal?.calibrationMethod ?? 'none';
      const calMs = residualMs + manualMs;
      perInputCalibrationMs[ch] = calMs;
      perInputLatencyMs[ch] = repMs;

      const totalSlotCaptureMs = repMs + calMs;
      if (primaryDeviceId === null || totalSlotCaptureMs > maxCapturePlusCalMs) {
        maxCapturePlusCalMs = totalSlotCaptureMs;
        primaryDeviceId = devKey;
        primaryCalibrationEntry = cal ?? null;
        primaryResidualMs = residualMs;
        primaryManualTrimMs = manualMs;
        primaryMethod = effectiveMethod;
        representativeReportedCaptureMs = repMs;
      }
    }
  } else {
    const lookupKey =
      explicitExternalHardware.length > 0 ? explicitExternalHardware[0] : 'default';
    const fallbackCal = input.calibrations.get(lookupKey);
    if (fallbackCal) {
      const validLoopback = isLoopbackEntryValid(fallbackCal);
      primaryDeviceId = fallbackCal.deviceId;
      primaryCalibrationEntry = fallbackCal;
      primaryResidualMs =
        fallbackCal.calibrationMethod === 'loopback'
          ? validLoopback
            ? fallbackCal.residualIoOffsetMs
            : 0
          : fallbackCal.residualIoOffsetMs;
      primaryManualTrimMs = fallbackCal.manualTrimMs;
      primaryMethod =
        fallbackCal.calibrationMethod === 'loopback'
          ? validLoopback
            ? 'loopback'
            : primaryManualTrimMs !== 0
            ? 'manual'
            : 'none'
          : fallbackCal.calibrationMethod;
      maxCapturePlusCalMs = primaryResidualMs + primaryManualTrimMs;
    } else if (explicitExternalHardware.length > 0) {
      primaryDeviceId = lookupKey;
    }
  }

  // Per-channel inter-device alignment: slower device defines reference; faster slots get positive sample delay.
  const perInputDelaySamples = [0, 0, 0, 0, 0, 0];
  if (input.connectedStreams.length > 1) {
    for (const st of input.connectedStreams) {
      const ch = st.channelIndex;
      if (ch < 0 || ch >= 6) continue;
      const slotMs = perInputLatencyMs[ch] + perInputCalibrationMs[ch];
      const lagBehindMaxMs = maxCapturePlusCalMs - slotMs;
      if (lagBehindMaxMs > (1000 / deviceRate) * 0.5) {
        perInputDelaySamples[ch] = Math.min(
          MAX_INPUT_ALIGNMENT_DELAY_SAMPLES,
          Math.max(0, Math.round((lagBehindMaxMs / 1000) * deviceRate))
        );
      }
    }
  }

  const perInputSlotDiagnostics: PerInputSlotLatencyDiagnostic[] = input.connectedStreams
    .filter((st) => st.channelIndex >= 0 && st.channelIndex < 6)
    .map((st) => {
      const ch = st.channelIndex;
      const devKey = normalizeLatencyDeviceKey(st.deviceId);
      const diffSamples = perInputDelaySamples[ch] ?? 0;
      return {
        channelIndex: ch,
        deviceId: devKey,
        deviceLabel: st.deviceLabel?.trim() || devKey,
        reportedLatencyMs: perInputKnown[ch] ? perInputLatencyMs[ch] : null,
        calibrationOffsetMs: perInputCalibrationMs[ch] ?? 0,
        differentialDelaySamples: diffSamples,
        differentialDelayMs: (diffSamples / deviceRate) * 1000,
      };
    })
    .sort((a, b) => a.channelIndex - b.channelIndex);

  const reportedCaptureLatencyMs = representativeReportedCaptureMs;
  const inputLatencyMs = reportedCaptureLatencyMs;
  const calibrationOffsetMs = primaryResidualMs + primaryManualTrimMs;

  const hasPhysicalLoopbackMeasurement = Boolean(
    primaryCalibrationEntry?.calibrationMethod === 'loopback' &&
      typeof primaryCalibrationEntry.measuredRoundTripMs === 'number' &&
      Number.isFinite(primaryCalibrationEntry.measuredRoundTripMs)
  );
  const measuredRoundTripMs = hasPhysicalLoopbackMeasurement
    ? primaryCalibrationEntry!.measuredRoundTripMs!
    : null;
  const measuredAtSampleRate =
    hasPhysicalLoopbackMeasurement &&
    typeof primaryCalibrationEntry?.measuredAtSampleRate === 'number' &&
    Number.isFinite(primaryCalibrationEntry.measuredAtSampleRate)
      ? primaryCalibrationEntry.measuredAtSampleRate
      : null;
  const measuredOutputDeviceId =
    hasPhysicalLoopbackMeasurement &&
    typeof primaryCalibrationEntry?.measuredOutputDeviceId === 'string' &&
    primaryCalibrationEntry.measuredOutputDeviceId.trim().length > 0
      ? normalizeLatencyDeviceKey(primaryCalibrationEntry.measuredOutputDeviceId)
      : null;
  const measuredAtIso = hasPhysicalLoopbackMeasurement
    ? primaryCalibrationEntry?.updatedAtIso ?? null
    : null;
  const sampleRateChangedSinceMeasurement =
    hasPhysicalLoopbackMeasurement &&
    measuredAtSampleRate !== null &&
    Math.abs(measuredAtSampleRate - deviceRate) >= 1;
  const outputDeviceChangedSinceMeasurement = Boolean(
    hasPhysicalLoopbackMeasurement &&
      selectedOutKey !== null &&
      measuredOutputDeviceId !== null &&
      measuredOutputDeviceId !== selectedOutKey
  );
  const physicalLoopbackMeasurementValid = Boolean(
    hasPhysicalLoopbackMeasurement &&
      !sampleRateChangedSinceMeasurement &&
      !outputDeviceChangedSinceMeasurement
  );

  const hardwareIoLatencyFullyReported = Boolean(
    ctxActive &&
      baseLatencyKnown &&
      outputLatencySource !== 'unavailable' &&
      (input.connectedStreams.length === 0
        ? explicitExternalHardware.length === 0
        : anyReportedCaptureKnown)
  );
  const latencyMeasurementStatus: LatencyMeasurementStatus = physicalLoopbackMeasurementValid
    ? 'measured-loopback'
    : hasPhysicalLoopbackMeasurement
    ? 'measured-loopback-invalidated'
    : !ctxActive
    ? 'unavailable'
    : hardwareIoLatencyFullyReported
    ? 'estimated-api'
    : 'partial-estimate';

  const activeMonitorPlaybackDelaySamples = Math.max(
    0,
    Math.round(input.activeMonitorPlaybackDelaySamples)
  );
  const activeMonitorPlaybackDelayMs = (activeMonitorPlaybackDelaySamples / sessionRate) * 1000;
  const activeMonitorInputChMs =
    (Math.max(0, Math.round(input.activeMonitorInputChannelDelaySamples ?? 0)) / sessionRate) * 1000;

  // One-way live monitoring latency for active performer input
  const monitoringOneWayMs = Math.max(
    0,
    reportedCaptureLatencyMs +
      outputLatencyMs +
      extraBackendBlockMs +
      srcLatencyMs +
      activeMonitorInputChMs
  );

  // Playback-to-capture round-trip compensation applied at TapeCoreKernel write index:
  // Playback heard = activeMonitorPlaybackDelay + outputLatency + extraBackendBlock + outSrc
  // Capture arriving = reportedCapture + inSrc + residual/manual calibration (referenced to max capture slot)
  const rawTotalCompMs =
    activeMonitorPlaybackDelayMs +
    outputLatencyMs +
    extraBackendBlockMs +
    srcLatencyMs +
    maxCapturePlusCalMs;
  const appliedRecordCompensationMs = Math.max(0, rawTotalCompMs);
  const recordCompensationSamples = ctxActive
    ? Math.max(0, Math.round((appliedRecordCompensationMs / 1000) * sessionRate))
    : 0;

  // Backward-compatible additive totalEstimatedMs matching SampleRateOptimizationBenchmark invariants
  const totalEstimatedMs =
    inputLatencyMs +
    outputLatencyMs +
    internalBlockMs +
    pdcLatencyMs +
    limiterLookaheadMs +
    srcLatencyMs;

  return {
    breakdown: {
      inputLatencyMs,
      outputLatencyMs,
      internalBlockSize,
      internalBlockMs,
      pdcLatencySamples,
      pdcLatencyMs,
      limiterLookaheadSamples,
      limiterLookaheadMs,
      srcLatencySamples,
      srcLatencyMs,
      totalEstimatedMs,
      bufferProfileDecoupledFromSampleRate: true,
      isNativeSampleRate: srcDetails.isNativeSampleRate,
      audioContextAvailable: ctxActive,
      deviceSampleRate: deviceRate,
      sessionSampleRate: sessionRate,
      backend: input.backend,
      extraBackendBlockMs,
      baseLatencyMs,
      baseLatencyKnown,
      hardwareOutputLatencyMs,
      reportedOutputLatencyMs,
      outputLatencySource,
      timestampOutputLatencyMs,
      reportedCaptureLatencyMs,
      reportedCaptureLatencyKnown: anyReportedCaptureKnown,
      srcInputLatencyMs,
      srcOutputLatencyMs,
      calibrationOffsetMs,
      residualIoOffsetMs: primaryResidualMs,
      manualTrimMs: primaryManualTrimMs,
      calibrationMethod: primaryMethod,
      calibratedDeviceId: primaryDeviceId,
      hasPhysicalLoopbackMeasurement,
      physicalLoopbackMeasurementValid,
      latencyMeasurementStatus,
      hardwareIoLatencyFullyReported,
      measuredRoundTripMs,
      measuredAtSampleRate,
      measuredOutputDeviceId,
      measuredAtIso,
      sampleRateChangedSinceMeasurement,
      outputDeviceChangedSinceMeasurement,
      activeMonitorPlaybackDelaySamples,
      activeMonitorPlaybackDelayMs,
      appliedRecordCompensationMs,
      appliedRecordCompensationSamples: recordCompensationSamples,
      monitoringOneWayMs,
      perInputLatencyMs,
      perInputReportedKnown: [...perInputKnown],
      perInputAlignmentDelaySamples: [...perInputDelaySamples],
      perInputSlotDiagnostics,
    },
    recordCompensationSamples,
    perInputDelaySamples,
  };
}

/**
 * Generates a deterministic broadband linear-chirp + Dirac click reference probe
 * suitable for acoustic or cable loopback latency measurement.
 */
export function buildLoopbackCalibrationProbe(
  sampleRate: number,
  durationMs = 80
): Float32Array {
  const len = Math.max(256, Math.round((durationMs / 1000) * sampleRate));
  const out = new Float32Array(len);
  const startOffset = Math.min(32, Math.floor(len * 0.05));
  const activeLen = Math.max(128, len - startOffset * 2);
  const f0 = 350;
  const f1 = Math.min(7200, sampleRate * 0.35);
  for (let i = 0; i < activeLen; i++) {
    const t = i / sampleRate;
    const dur = activeLen / sampleRate;
    const win = 0.5 * (1 - Math.cos((2 * Math.PI * i) / Math.max(1, activeLen - 1)));
    const phase = 2 * Math.PI * (f0 * t + ((f1 - f0) / (2 * dur)) * t * t);
    out[startOffset + i] = 0.35 * win * Math.sin(phase);
  }
  // Sharp onset marker for crisp peak resolution
  out[startOffset] += 0.25;
  return out;
}

export interface LoopbackLagDetectionResult {
  detected: boolean;
  lagSamples: number;
  confidence: number;
  peakRms: number;
}

/**
 * Normalized cross-correlation lag detector between emitted probe signal and captured loopback buffer.
 */
export function detectLoopbackLatencyLagSamples(
  reference: Float32Array,
  captured: Float32Array,
  minLagSamples = 0,
  maxLagSamples?: number
): LoopbackLagDetectionResult {
  const refLen = reference.length;
  const capLen = captured.length;
  if (refLen === 0 || capLen < refLen) {
    return { detected: false, lagSamples: 0, confidence: 0, peakRms: 0 };
  }

  let refEnergy = 0;
  for (let i = 0; i < refLen; i++) {
    refEnergy += reference[i] * reference[i];
  }
  if (refEnergy <= 1e-12) {
    return { detected: false, lagSamples: 0, confidence: 0, peakRms: 0 };
  }

  let capPeak = 0;
  for (let i = 0; i < capLen; i++) {
    const a = Math.abs(captured[i]);
    if (a > capPeak) capPeak = a;
  }
  if (capPeak < 0.002) {
    return { detected: false, lagSamples: 0, confidence: 0, peakRms: capPeak };
  }

  const maxSearch = Math.min(
    capLen - refLen,
    maxLagSamples !== undefined ? Math.max(0, maxLagSamples) : capLen - refLen
  );
  const minSearch = Math.max(0, minLagSamples);

  let bestLag = 0;
  let bestNormCorr = -1;
  let secondBestCorr = -1;

  for (let lag = minSearch; lag <= maxSearch; lag++) {
    let dot = 0;
    let winEnergy = 0;
    for (let j = 0; j < refLen; j++) {
      const c = captured[lag + j];
      dot += reference[j] * c;
      winEnergy += c * c;
    }
    const denom = Math.sqrt(refEnergy * Math.max(1e-12, winEnergy));
    const corr = dot / denom;
    if (corr > bestNormCorr) {
      secondBestCorr = bestNormCorr;
      bestNormCorr = corr;
      bestLag = lag;
    } else if (corr > secondBestCorr) {
      secondBestCorr = corr;
    }
  }

  const detected = bestNormCorr >= 0.45;
  return {
    detected,
    lagSamples: bestLag,
    confidence: Math.max(0, Math.min(1, bestNormCorr)),
    peakRms: capPeak,
  };
}
