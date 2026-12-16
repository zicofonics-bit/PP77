export interface ChannelSampleMetrics {
  /** 0-based channel index delivered by MediaStream / OS driver. */
  streamChannelIndex: number;
  sampleCount: number;
  rms: number;
  peak: number;
  energy: number;
  meanEnergy: number;
  dcOffset: number;
  signalPresent: boolean;
}

export interface ChannelPairCorrelation {
  channelA: number;
  channelB: number;
  zeroLagCorrelation: number;
  maxAbsLagCorrelation: number;
  bestLagSamples: number;
  rmsRatioDb: number;
}

export type StreamProbeClassification =
  | 'no-stream'
  | 'mono-stream-only'
  | 'silent'
  | 'channel-0-dominant'
  | 'channel-1-dominant'
  | 'dual-independent'
  | 'duplicated-mono-mirror'
  | 'multi-channel-active';

export interface StreamChannelProbeReport {
  deviceId: string;
  deviceSignature: string;
  streamId: string | null;
  reportedSettingsChannelCount: number | null;
  analyzedChannelCount: number;
  sampleRate: number;
  capturedAt: string;
  channels: ChannelSampleMetrics[];
  pairCorrelations: ChannelPairCorrelation[];
  classification: StreamProbeClassification;
  diagnosisSummary: string;
}

export interface PhysicalInputCalibrationResult {
  status:
    | 'verified-direct'
    | 'verified-swapped'
    | 'mono-only-cannot-resolve-input-2'
    | 'ambiguous-or-duplicated'
    | 'insufficient-signal';
  detectedChannelMap: Record<number, number>;
  swapped: boolean;
  input1StreamChannel: number | null;
  input2StreamChannel: number | null;
  summary: string;
}

export const DEFAULT_PROBE_RMS_THRESHOLD = 0.0015;
export const DEFAULT_PROBE_PEAK_THRESHOLD = 0.004;

export function computeSingleChannelMetrics(
  samples: Float32Array,
  streamChannelIndex: number,
  rmsThreshold = DEFAULT_PROBE_RMS_THRESHOLD,
  peakThreshold = DEFAULT_PROBE_PEAK_THRESHOLD
): ChannelSampleMetrics {
  const n = samples.length;
  if (n === 0) {
    return {
      streamChannelIndex,
      sampleCount: 0,
      rms: 0,
      peak: 0,
      energy: 0,
      meanEnergy: 0,
      dcOffset: 0,
      signalPresent: false,
    };
  }

  let sum = 0;
  let sumSq = 0;
  let peak = 0;
  for (let i = 0; i < n; i++) {
    const v = samples[i];
    sum += v;
    sumSq += v * v;
    const abs = Math.abs(v);
    if (abs > peak) peak = abs;
  }

  const meanEnergy = sumSq / n;
  const rms = Math.sqrt(meanEnergy);
  const dcOffset = sum / n;
  const signalPresent = rms >= rmsThreshold || peak >= peakThreshold;

  return {
    streamChannelIndex,
    sampleCount: n,
    rms,
    peak,
    energy: sumSq,
    meanEnergy,
    dcOffset,
    signalPresent,
  };
}

export function computeChannelPairCorrelation(
  a: Float32Array,
  b: Float32Array,
  channelA: number,
  channelB: number,
  maxLagSamples = 4
): ChannelPairCorrelation {
  const n = Math.min(a.length, b.length);
  if (n === 0) {
    return {
      channelA,
      channelB,
      zeroLagCorrelation: 0,
      maxAbsLagCorrelation: 0,
      bestLagSamples: 0,
      rmsRatioDb: 0,
    };
  }

  let meanA = 0;
  let meanB = 0;
  for (let i = 0; i < n; i++) {
    meanA += a[i];
    meanB += b[i];
  }
  meanA /= n;
  meanB /= n;

  let varA = 0;
  let varB = 0;
  for (let i = 0; i < n; i++) {
    const da = a[i] - meanA;
    const db = b[i] - meanB;
    varA += da * da;
    varB += db * db;
  }

  const rmsA = Math.sqrt(varA / n);
  const rmsB = Math.sqrt(varB / n);
  const eps = 1e-12;
  const rmsRatioDb = 20 * Math.log10((rmsA + 1e-7) / (rmsB + 1e-7));

  if (varA <= eps || varB <= eps) {
    return {
      channelA,
      channelB,
      zeroLagCorrelation: 0,
      maxAbsLagCorrelation: 0,
      bestLagSamples: 0,
      rmsRatioDb,
    };
  }

  let zeroLagCorrelation = 0;
  let maxAbsLagCorrelation = 0;
  let bestLagSamples = 0;

  for (let lag = -maxLagSamples; lag <= maxLagSamples; lag++) {
    let dot = 0;
    let normA = 0;
    let normB = 0;
    const start = Math.max(0, -lag);
    const end = Math.min(n, n - lag);
    for (let i = start; i < end; i++) {
      const da = a[i] - meanA;
      const db = b[i + lag] - meanB;
      dot += da * db;
      normA += da * da;
      normB += db * db;
    }
    const denom = Math.sqrt(normA * normB);
    const corr = denom > eps ? dot / denom : 0;
    if (lag === 0) {
      zeroLagCorrelation = corr;
    }
    if (Math.abs(corr) > Math.abs(maxAbsLagCorrelation)) {
      maxAbsLagCorrelation = corr;
      bestLagSamples = lag;
    }
  }

  return {
    channelA,
    channelB,
    zeroLagCorrelation,
    maxAbsLagCorrelation,
    bestLagSamples,
    rmsRatioDb,
  };
}

export function analyzeCapturedChannelSamples(args: {
  channelSamples: readonly Float32Array[];
  deviceId: string;
  deviceSignature: string;
  streamId: string | null;
  reportedSettingsChannelCount: number | null;
  sampleRate: number;
  rmsThreshold?: number;
  peakThreshold?: number;
}): StreamChannelProbeReport {
  const rmsTh = args.rmsThreshold ?? DEFAULT_PROBE_RMS_THRESHOLD;
  const peakTh = args.peakThreshold ?? DEFAULT_PROBE_PEAK_THRESHOLD;
  const channels = args.channelSamples.map((buf, idx) =>
    computeSingleChannelMetrics(buf, idx, rmsTh, peakTh)
  );

  const pairCorrelations: ChannelPairCorrelation[] = [];
  for (let i = 0; i < args.channelSamples.length; i++) {
    for (let j = i + 1; j < args.channelSamples.length; j++) {
      pairCorrelations.push(
        computeChannelPairCorrelation(args.channelSamples[i], args.channelSamples[j], i, j)
      );
    }
  }

  let classification: StreamProbeClassification;
  let diagnosisSummary: string;

  if (channels.length === 0) {
    classification = 'no-stream';
    diagnosisSummary = 'Sin muestras capturadas: el dispositivo no tiene un MediaStream activo.';
  } else if (channels.length === 1) {
    classification = 'mono-stream-only';
    diagnosisSummary = channels[0].signalPresent
      ? `Stream MONO real (1 canal · índice 0 activo con RMS ${channels[0].rms.toFixed(4)}, pico ${channels[0].peak.toFixed(4)}). No existe segundo canal en el stream.`
      : 'Stream MONO real (1 canal · índice 0 sin señal). No existe segundo canal en el stream.';
  } else if (channels.every((c) => !c.signalPresent)) {
    classification = 'silent';
    diagnosisSummary = `Stream de ${channels.length} canales sin señal presente por encima del umbral (revisá ganancia o enviá señal física).`;
  } else if (channels.length === 2) {
    const ch0 = channels[0];
    const ch1 = channels[1];
    const pair = pairCorrelations[0];
    const absCorr = Math.abs(pair?.maxAbsLagCorrelation ?? 0);
    const rmsDiffDb = Math.abs(pair?.rmsRatioDb ?? 0);

    if (ch0.signalPresent && ch1.signalPresent && absCorr >= 0.96 && rmsDiffDb < 1.2) {
      classification = 'duplicated-mono-mirror';
      diagnosisSummary = `ATENCIÓN: Stream Ch0 y Stream Ch1 contienen la misma señal duplicada (correlación ${absCorr.toFixed(3)}, ΔRMS ${rmsDiffDb.toFixed(2)} dB). El SO/driver podría estar entregando mono espejo en estéreo.`;
    } else if (ch0.signalPresent && (!ch1.signalPresent || (pair?.rmsRatioDb ?? 0) >= 6)) {
      classification = 'channel-0-dominant';
      diagnosisSummary = `Señal aislada/dominante en Stream Ch0 (RMS ${ch0.rms.toFixed(4)} vs Ch1 ${ch1.rms.toFixed(4)}, corr ${absCorr.toFixed(3)}).`;
    } else if (ch1.signalPresent && (!ch0.signalPresent || (pair?.rmsRatioDb ?? 0) <= -6)) {
      classification = 'channel-1-dominant';
      diagnosisSummary = `Señal aislada/dominante en Stream Ch1 (RMS ${ch1.rms.toFixed(4)} vs Ch0 ${ch0.rms.toFixed(4)}, corr ${absCorr.toFixed(3)}).`;
    } else {
      classification = 'dual-independent';
      diagnosisSummary = `Ambos canales Stream Ch0 (RMS ${ch0.rms.toFixed(4)}) y Stream Ch1 (RMS ${ch1.rms.toFixed(4)}) tienen señal independiente (correlación ${absCorr.toFixed(3)}).`;
    }
  } else {
    const activeIndices = channels
      .filter((c) => c.signalPresent)
      .map((c) => c.streamChannelIndex);
    classification = 'multi-channel-active';
    diagnosisSummary = `Stream multicanal (${channels.length} ch): canales con señal presente [${activeIndices.join(', ')}].`;
  }

  return {
    deviceId: args.deviceId,
    deviceSignature: args.deviceSignature,
    streamId: args.streamId,
    reportedSettingsChannelCount: args.reportedSettingsChannelCount,
    analyzedChannelCount: channels.length,
    sampleRate: args.sampleRate,
    capturedAt: new Date().toISOString(),
    channels,
    pairCorrelations,
    classification,
    diagnosisSummary,
  };
}

function resolveDominantChannelForProbe(
  report: StreamChannelProbeReport
): { dominantIdx: number | null; marginRatio: number } {
  const active = report.channels.filter((c) => c.signalPresent);
  if (active.length === 0) return { dominantIdx: null, marginRatio: 0 };
  const sorted = [...report.channels].sort((a, b) => b.rms - a.rms);
  const top = sorted[0];
  const runnerUp = sorted[1];
  if (!top.signalPresent) return { dominantIdx: null, marginRatio: 0 };
  const ratio = runnerUp ? top.rms / Math.max(runnerUp.rms, 1e-6) : Infinity;
  return { dominantIdx: top.streamChannelIndex, marginRatio: ratio };
}

/**
 * Compares two isolated physical captures:
 * - captureForPhysical1: measured while stimulating ONLY Physical Input 1 (e.g. Mic/Line jack)
 * - captureForPhysical2: measured while stimulating ONLY Physical Input 2 (e.g. Line jack)
 * Returns the exact MediaStream channel mapping { 1: idx1, 2: idx2 } proved by audio samples.
 */
export function identifyPhysicalInputsFromTwoCaptures(
  captureForPhysical1: StreamChannelProbeReport,
  captureForPhysical2: StreamChannelProbeReport
): PhysicalInputCalibrationResult {
  if (
    captureForPhysical1.analyzedChannelCount < 2 ||
    captureForPhysical2.analyzedChannelCount < 2
  ) {
    return {
      status: 'mono-only-cannot-resolve-input-2',
      detectedChannelMap: { 1: 0 },
      swapped: false,
      input1StreamChannel: captureForPhysical1.channels[0]?.signalPresent ? 0 : null,
      input2StreamChannel: null,
      summary:
        'El MediaStream capturado solo expone 1 canal real. La Entrada física 2 no existe en este stream y no se inventa ni se duplica.',
    };
  }

  if (
    captureForPhysical1.classification === 'duplicated-mono-mirror' ||
    captureForPhysical2.classification === 'duplicated-mono-mirror'
  ) {
    return {
      status: 'ambiguous-or-duplicated',
      detectedChannelMap: { 1: 0, 2: 1 },
      swapped: false,
      input1StreamChannel: null,
      input2StreamChannel: null,
      summary:
        'Ambos canales del stream entregan la misma señal mono duplicada (correlación >= 0.96). Revisá en Windows Propiedades de Sonido que la interfaz esté en 2 canales estéreo reales.',
    };
  }

  const dom1 = resolveDominantChannelForProbe(captureForPhysical1);
  const dom2 = resolveDominantChannelForProbe(captureForPhysical2);

  if (dom1.dominantIdx === null || dom2.dominantIdx === null) {
    return {
      status: 'insufficient-signal',
      detectedChannelMap: { 1: 0, 2: 1 },
      swapped: false,
      input1StreamChannel: dom1.dominantIdx,
      input2StreamChannel: dom2.dominantIdx,
      summary:
        'Señal insuficiente en una o ambas capturas físicas. Enviá una señal audible exclusivamente en cada jack físico al capturar cada paso.',
    };
  }

  if (dom1.dominantIdx === dom2.dominantIdx || dom1.marginRatio < 2.0 || dom2.marginRatio < 2.0) {
    return {
      status: 'ambiguous-or-duplicated',
      detectedChannelMap: { 1: 0, 2: 1 },
      swapped: false,
      input1StreamChannel: dom1.dominantIdx,
      input2StreamChannel: dom2.dominantIdx,
      summary: `Captura ambigua: Entrada 1 dominó en Stream Ch${dom1.dominantIdx} (${dom1.marginRatio.toFixed(1)}×) y Entrada 2 en Stream Ch${dom2.dominantIdx} (${dom2.marginRatio.toFixed(1)}×). Asegurate de silenciar la otra entrada durante cada paso.`,
    };
  }

  const map: Record<number, number> = {
    1: dom1.dominantIdx,
    2: dom2.dominantIdx,
  };
  const swapped = dom1.dominantIdx === 1 && dom2.dominantIdx === 0;

  return {
    status: swapped ? 'verified-swapped' : 'verified-direct',
    detectedChannelMap: map,
    swapped,
    input1StreamChannel: dom1.dominantIdx,
    input2StreamChannel: dom2.dominantIdx,
    summary: swapped
      ? `INVERSION DE DRIVER DETECTADA Y CORREGIDA: Entrada física 1 llegó en Stream Ch${dom1.dominantIdx} y Entrada física 2 en Stream Ch${dom2.dominantIdx}. Se aplicó mapeo central {1→Ch${dom1.dominantIdx}, 2→Ch${dom2.dominantIdx}} para CH1..CH4.`
      : `CORRESPONDENCIA DIRECTA VERIFICADA: Entrada física 1 llegó en Stream Ch${dom1.dominantIdx} y Entrada física 2 en Stream Ch${dom2.dominantIdx}.`,
  };
}
