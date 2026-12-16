import { PROJECT_SAMPLE_RATE, scaleExpAlphaFrom48k } from '../../audio/AudioStandard';
import type { SparseTapeMedium, TapeDefect } from '../../cassette/Cassette';
import { BaxandallEq144 } from '../../dsp/equalizers/BaxandallEq144';
import type { ChannelEqualizer } from '../../dsp/equalizers/ChannelEqualizer';
import { EqClarion5500 } from '../../dsp/equalizers/EqClarion5500';
import { EqFostex250 } from '../../dsp/equalizers/EqFostex250';
import { EqFostexX15 } from '../../dsp/equalizers/EqFostexX15';
import { EqNoneBypass } from '../../dsp/equalizers/EqNoneBypass';
import { EqYamahaMm30 } from '../../dsp/equalizers/EqYamahaMm30';
import { ParametricEq244 } from '../../dsp/equalizers/ParametricEq244';
import { ParametricEq246 } from '../../dsp/equalizers/ParametricEq246';
import {
  CUTEC_MR402_HEAD_PROFILE,
  CutecMr402HeadStageParams,
  CutecMr402PlaybackHeadStage,
  CutecMr402RecordHeadStage,
} from '../../dsp/heads/CutecMr402HeadStage';
import { applyTrackCrosstalk } from '../../dsp/heads/HeadStage';
import type { PhysicalTapeHeadCoupler } from '../../dsp/heads/PhysicalTapeHeadCoupler';
import { ChannelMeterAccumulator, METER_CALIBRATION } from '../../dsp/metering/ChannelMeter';
import {
  DefectEvaluation,
  evaluateTapeDefectsAtPosition,
} from '../../dsp/noise/TapeDefectProcessor';
import { BiquadFilter } from '../../dsp/filters/BiquadFilter';
import { PreampCutecMr402 } from '../../dsp/preamps/PreampCutecMr402';
import { ChannelPreamp, createChannelPreamp, NOMINAL_0VU_INTERNAL } from '../../dsp/preamps/TascamPreamp';
import { MagneticTapeStage } from '../../dsp/tape/MagneticTapeStage';
import type { TapeFormulationId } from '../../dsp/tape/TapeProfiles';
import type { TransportEngine } from '../../engine/TransportEngine';
import {
  resolveEqualizerModuleConfig,
  resolvePreampModuleConfig,
} from '../HardwareModuleCatalog';
import type { MachineId } from '../Machine';
import type { EqualizerHardwareConfig } from '../MachineHardwareConfig';
import type { AutomationCurveEvaluator } from '../../session/CaseAutomation';
import type { TransportSnapshot } from '../../session/Session';
import type { UniversalRoutingEngine } from '../../routing/UniversalRoutingEngine';
import {
  SOURCE_IDX_CH_BASE,
  SOURCE_IDX_TAPE_BASE,
} from '../../routing/UniversalRoutingEngine';
import type { StereoSamplePair } from '../../dsp/effects/UniversalProcessorCatalog';
import { CUTEC_MR402_HARDWARE_CONFIG } from './CutecMr402Config';
import type {
  CutecMr402ChannelStatus,
  CutecMr402InputSource,
  CutecMr402MonitorMode,
  CutecMr402SystemSessionExtension,
  CutecMr402TelemetryData,
} from './CutecMr402Types';

const MAX_MR402_BLOCK = 2048;

/**
 * Parámetros configurables de la compensación automática de agudos durante bounce
 * en el CUTEC MR402 (documentada en Ian Gilby, E&MM junio de 1983, p. 75–76).
 *
 * Nivel de certeza:
 *  - Existencia del filtro de compensación HF automático en ruta bounce SEND->RECORD: VERIFIED.
 *  - Curva exacta (frecuencia de corte, ganancia +3 dB y pendiente): APPROXIMATION
 *    (sin esquema eléctrico ni medición de fábrica publicada).
 */
export const CUTEC_MR402_BOUNCE_HF_COMPENSATION = {
  centerFreqHz: 5200,
  gainDb: 3.0,
  slopeQ: 0.68,
  certainty: 'APPROXIMATION' as const,
};

/**
 * Constantes de conversión de contador mecánico de 3 dígitos (000..999).
 * Factor aproximado para recorrer gran parte de 000–999 en C-90 a 3¾ ips (APPROXIMATION).
 */
export const CUTEC_MR402_COUNTER_UNITS_PER_METER = 7.5;

function cubicHermiteRead(
  medium: SparseTapeMedium,
  trackIndex: number,
  samplePos: number
): number {
  const i1 = Math.floor(samplePos);
  const t = samplePos - i1;
  const y0 = medium.readSample(trackIndex, i1 - 1);
  const y1 = medium.readSample(trackIndex, i1);
  const y2 = medium.readSample(trackIndex, i1 + 1);
  const y3 = medium.readSample(trackIndex, i1 + 2);

  const c0 = y1;
  const c1 = 0.5 * (y2 - y0);
  const c2 = y0 - 2.5 * y1 + 2.0 * y2 - 0.5 * y3;
  const c3 = 0.5 * (y3 - y0) + 1.5 * (y1 - y2);
  return ((c3 * t + c2) * t + c1) * t + c0;
}

/**
 * Curva de fader vertical RECORD LEVEL de 45 mm (escala visual 0–10 -> 0..1).
 * Unidad ~0 dB alrededor de 0.70 (marca 7/10), máximo +5.1 dB en 1.0 (APPROXIMATION).
 */
export function recordFaderToGain(level01: number): number {
  const c = Math.max(0, Math.min(1, Number.isFinite(level01) ? level01 : 0));
  if (c <= 0.002) return 0;
  return Math.pow(c / 0.7, 1.65);
}

/**
 * Curva rotativa OUTPUT LEVEL (controla off-tape playback y bus SEND) (APPROXIMATION).
 * Unidad ~0 dB en 0.75, máximo +4.1 dB en 1.0.
 */
export function outputKnobToGain(level01: number): number {
  const c = Math.max(0, Math.min(1, Number.isFinite(level01) ? level01 : 0));
  if (c <= 0.002) return 0;
  return Math.pow(c / 0.75, 1.6);
}

/**
 * Curva de fader estéreo ganged MASTER (MIXDOWN OUT −20 dBV) (APPROXIMATION).
 */
export function masterFaderToGain(level01: number): number {
  const c = Math.max(0, Math.min(1, Number.isFinite(level01) ? level01 : 0));
  if (c <= 0.002) return 0;
  return Math.pow(c / 0.75, 1.65);
}

export function formatCutecMechanicalCounter(
  positionMeters: number,
  zeroReferenceMeters: number
): string {
  const deltaMeters = positionMeters - zeroReferenceMeters;
  const rawSteps = Math.round(deltaMeters * CUTEC_MR402_COUNTER_UNITS_PER_METER);
  const wrapped = ((rawSteps % 1000) + 1000) % 1000;
  return String(wrapped).padStart(3, '0');
}

function isAudioBufferSilent(buf: Float32Array | null | undefined, count: number): boolean {
  if (!buf || count <= 0) return true;
  const len = Math.min(count, buf.length);
  for (let i = 0; i < len; i++) {
    const v = buf[i];
    if (!(v <= 1e-12 && v >= -1e-12)) return false;
  }
  return true;
}

export interface CutecMr402BlockInput {
  extInputs: readonly [
    Float32Array | null,
    Float32Array | null,
    Float32Array | null,
    Float32Array | null,
  ];
  routingEngine?: UniversalRoutingEngine;
}

export interface CutecMr402BlockOutput {
  mixdownOutL: Float32Array;
  mixdownOutR: Float32Array;
  preMasterOutL: Float32Array;
  preMasterOutR: Float32Array;
  phonesOutL: Float32Array;
  phonesOutR: Float32Array;
  lineOut: readonly [Float32Array, Float32Array, Float32Array, Float32Array];
  inputMeters: readonly [Float32Array, Float32Array, Float32Array, Float32Array];
  channelVuFeed: readonly [Float32Array, Float32Array, Float32Array, Float32Array];
  recordMeters: readonly [Float32Array, Float32Array, Float32Array, Float32Array];
  tapePlaybackMeters: readonly [Float32Array, Float32Array, Float32Array, Float32Array];
  activeRecTracks: [boolean, boolean, boolean, boolean];
}

export function createIdleCutecMr402Telemetry(): CutecMr402TelemetryData {
  return {
    vuLevels: [0, 0, 0, 0],
    vuModes: ['play', 'play', 'play', 'play'],
    recordLedActive: false,
    playLedActive: false,
    pauseLedActive: false,
    recordInterlockFlash: false,
    memoryStopTriggered: false,
    bounceHfCompensationActive: false,
    mechanicalCounterDigits: '000',
    pitchFraction: 0,
    lineOutLevels: [0, 0, 0, 0],
    mixdownOutLevels: [0, 0],
    phonesOutLevels: [0, 0],
  };
}

export function createDefaultCutecMr402ExtensionState(): CutecMr402SystemSessionExtension {
  const makeCh = (num: 1 | 2 | 3 | 4) => ({
    channelNumber: num,
    inputSource: 'line' as CutecMr402InputSource,
    status: 'play' as CutecMr402ChannelStatus,
    recordLevel: 0.7,
    outputLevel: 0.75,
    pan: num === 1 ? -0.35 : num === 2 ? 0.35 : num === 3 ? -0.15 : 0.15,
    audioInputDeviceId: 'default',
    audioInputChannel: num as 1 | 2 | 3 | 4,
    preampModelId: 'cutec-mr402' as MachineId,
    eqModelId: 'cutec-mr402' as MachineId,
    eqLowMidFreqHz: 250,
    eqLowMidGainDb: 0,
    eqMidHighFreqHz: 3000,
    eqMidHighGainDb: 0,
  });
  return {
    schemaVersion: 1,
    powerOn: true,
    channels: [makeCh(1), makeCh(2), makeCh(3), makeCh(4)],
    masterFader: 0.75,
    monitorMode: 'mixdown',
    monitorTracks: [true, true, true, true],
    phonesLevel: 0.7,
    pitchFraction: 0,
    memoryStopEnabled: false,
    cassetteInserted: true,
    remotePunchActive: false,
  };
}

/**
 * Motor DSP dedicado del **CUTEC MR402 (1983)**.
 *
 * Fidelidad arquitectónica al equipo original:
 *  - 4 canales independientes (MIC frontal −60 dBV / LINE posterior −20 dBV) -> 4 pistas unidireccionales a 3¾ ips ±10%.
 *  - 2 cabezales (Borrado ferrita + R/P Permalloy combinado): sin cabezal repro separado.
 *  - Sin Dolby B/C, sin dbx, sin EQ por canal, sin compresor ni FX internos.
 *  - Fader RECORD LEVEL (45 mm, 0–10) controla únicamente señal MIC/LINE hacia grabación/bounce vivo.
 *  - Control OUTPUT LEVEL rotativo controla reproducción off-tape y nivel enviado al bus SEND.
 *  - Control PAN rotativo con centro definido posiciona estéreo únicamente en Mixdown / Monitor Mixdown.
 *  - Bounce mediante estado SEND -> RECORD con compensación automática de agudos activa solo en la ruta
 *    off-tape de SEND hacia RECORD (nunca en Mixdown ni en entradas MIC/LINE directas).
 *  - Sección violeta: MASTER estéreo (MIXDOWN OUT −20 dBV), MIXDOWN estéreo vs MONITOR mono (combinación TRACK 1–4).
 *  - Memory Stop sobre contador mecánico de 3 dígitos y pedal remoto Punch-In/Out durante PLAY.
 *
 * Cero asignaciones de memoria en `processBlock()`.
 */
export class CutecMr402System {
  public readonly sampleRate: number;
  public readonly tape: SparseTapeMedium;
  public readonly transport: TransportEngine;

  private powerOn = true;
  private cassetteInserted = true;
  private memoryStopEnabled = false;
  private remotePunchActive = false;
  private monitorMode: CutecMr402MonitorMode = 'mixdown';
  private readonly monitorTracks: [boolean, boolean, boolean, boolean] = [true, true, true, true];

  private readonly inputSources: [
    CutecMr402InputSource,
    CutecMr402InputSource,
    CutecMr402InputSource,
    CutecMr402InputSource,
  ] = ['line', 'line', 'line', 'line'];
  private readonly channelStatuses: [
    CutecMr402ChannelStatus,
    CutecMr402ChannelStatus,
    CutecMr402ChannelStatus,
    CutecMr402ChannelStatus,
  ] = ['play', 'play', 'play', 'play'];
  private readonly preampModelIds: [string, string, string, string] = [
    'cutec-mr402',
    'cutec-mr402',
    'cutec-mr402',
    'cutec-mr402',
  ];
  private readonly eqModelIds: [string, string, string, string] = [
    'cutec-mr402',
    'cutec-mr402',
    'cutec-mr402',
    'cutec-mr402',
  ];

  // Controles suavizados (sin clics ni saltos)
  private readonly smoothCoeff: number;
  private readonly recLevelTargets: [number, number, number, number] = [0.7, 0.7, 0.7, 0.7];
  private readonly recLevelSmoothed: [number, number, number, number] = [0.7, 0.7, 0.7, 0.7];
  private readonly recGainCached: [number, number, number, number] = [1, 1, 1, 1];
  private readonly outLevelTargets: [number, number, number, number] = [0.75, 0.75, 0.75, 0.75];
  private readonly outLevelSmoothed: [number, number, number, number] = [0.75, 0.75, 0.75, 0.75];
  private readonly outGainCached: [number, number, number, number] = [1, 1, 1, 1];
  private readonly panTargets: [number, number, number, number] = [-0.35, 0.35, -0.15, 0.15];
  private readonly panSmoothed: [number, number, number, number] = [-0.35, 0.35, -0.15, 0.15];
  private readonly panLCached: [number, number, number, number] = [0.7071, 0.7071, 0.7071, 0.7071];
  private readonly panRCached: [number, number, number, number] = [0.7071, 0.7071, 0.7071, 0.7071];

  private masterFaderTarget = 0.75;
  private masterFaderSmoothed = 0.75;
  private masterGainCached = 1.0;

  private phonesLevelTarget = 0.7;
  private phonesLevelSmoothed = 0.7;
  private phonesGainCached = 1.0;

  // Etapas analógicas por canal/pista
  private readonly preamps: [ChannelPreamp, ChannelPreamp, ChannelPreamp, ChannelPreamp];
  private readonly preampCache: [
    Map<string, ChannelPreamp>,
    Map<string, ChannelPreamp>,
    Map<string, ChannelPreamp>,
    Map<string, ChannelPreamp>,
  ] = [new Map(), new Map(), new Map(), new Map()];
  private readonly eqs: [ChannelEqualizer, ChannelEqualizer, ChannelEqualizer, ChannelEqualizer];
  private readonly eqCache: [
    Map<string, ChannelEqualizer>,
    Map<string, ChannelEqualizer>,
    Map<string, ChannelEqualizer>,
    Map<string, ChannelEqualizer>,
  ] = [new Map(), new Map(), new Map(), new Map()];
  private readonly extraEqScratch: { highShelfGainDb: number; highShelfFreqHz?: number } = {
    highShelfGainDb: 0,
    highShelfFreqHz: 10000,
  };
  private readonly tapeStages: [
    MagneticTapeStage,
    MagneticTapeStage,
    MagneticTapeStage,
    MagneticTapeStage,
  ];
  private readonly recordHeadStages: [
    CutecMr402RecordHeadStage,
    CutecMr402RecordHeadStage,
    CutecMr402RecordHeadStage,
    CutecMr402RecordHeadStage,
  ];
  private readonly playbackHeadStages: [
    CutecMr402PlaybackHeadStage,
    CutecMr402PlaybackHeadStage,
    CutecMr402PlaybackHeadStage,
    CutecMr402PlaybackHeadStage,
  ];
  // Filtro de compensación automática de agudos en la ruta de bounce SEND -> RECORD
  private readonly bounceHfCompFilter: BiquadFilter;

  // 4 VU meters iluminados independientes
  private readonly channelVuAccumulators: [
    ChannelMeterAccumulator,
    ChannelMeterAccumulator,
    ChannelMeterAccumulator,
    ChannelMeterAccumulator,
  ];

  // Estado de cinta y transporte
  private formulationId: TapeFormulationId = 'tdk-sa';
  private machineBias = 0.5;
  private coercivityRetention = 1.0;
  private defects: readonly TapeDefect[] = [];
  private headCoupler: PhysicalTapeHeadCoupler | null = null;
  private primaryWriteProtected = false;
  private automationEvaluator: AutomationCurveEvaluator | null = null;
  private silentDecayFrames = 0;
  private lastBlockIdleFastPath = false;

  private readonly crosstalkLin: number;
  private readonly eraseResidualLinear: number;
  private readonly eraseToRecGapMeters: number;

  // Memoria de posiciones y estado cero-asignaciones
  private prevPositionMeters = 0;
  private memoryStopTriggered = false;
  private recordInterlockFlashSamples = 0;
  private lastSpeedRatio = -1;
  private bounceHfCompActiveLastBlock = false;
  private readonly lastHeadEng: [number, number, number, number] = [-1, -1, -1, -1];
  private readonly lastHeadVel: [number, number, number, number] = [-1, -1, -1, -1];
  private readonly lastHeadSpace: [number, number, number, number] = [-1, -1, -1, -1];
  private readonly lastHeadAzimuth: [number, number, number, number] = [-1, -1, -1, -1];
  private readonly lastRecHeadEng: [number, number, number, number] = [-1, -1, -1, -1];
  private readonly lastRecHeadVel: [number, number, number, number] = [-1, -1, -1, -1];
  private readonly lastRecHeadSpace: [number, number, number, number] = [-1, -1, -1, -1];
  private readonly lastWrittenIdx: [number, number, number, number] = [-1, -1, -1, -1];
  private readonly lastErasedIdx: [number, number, number, number] = [-1, -1, -1, -1];
  private readonly lastWrittenFlux: [number, number, number, number] = [0, 0, 0, 0];
  private readonly lastBaseFlux: [number, number, number, number] = [0, 0, 0, 0];
  private recordCompensationSamples = 0;
  private readonly recordMinWriteSampleIdx: [number, number, number, number] = [-1, -1, -1, -1];
  private readonly rawReadBuf: [number, number, number, number] = [0, 0, 0, 0];
  private readonly crosstalkBuf: [number, number, number, number] = [0, 0, 0, 0];
  private readonly chPreOnlyScratch: [number, number, number, number] = [0, 0, 0, 0];
  private readonly chPreFeedScratch: [number, number, number, number] = [0, 0, 0, 0];
  private readonly chRecFeedScratch: [number, number, number, number] = [0, 0, 0, 0];
  private readonly chRawTapeScratch: [number, number, number, number] = [0, 0, 0, 0];
  private readonly chTapeOutScratch: [number, number, number, number] = [0, 0, 0, 0];
  private readonly chPreInsertScratch: [number, number, number, number] = [0, 0, 0, 0];
  private readonly chPostFx1Scratch: [number, number, number, number] = [0, 0, 0, 0];
  private readonly chPostEqScratch: [number, number, number, number] = [0, 0, 0, 0];
  private readonly defectScratch: DefectEvaluation = {
    amplitudeGain: 1,
    spacingLossSeverity: 0,
    azimuthLossDb: 0,
    transientThump: 0,
  };
  private readonly trSnapScratch: TransportSnapshot = {
    state: 'STOP',
    positionMeters: 0,
    linearVelocityMetersPerSec: 0,
    headEngagement: 0,
    pitchFraction: 0,
    zeroReferenceMeters: 0,
  };
  private readonly lastLineOutRms: [number, number, number, number] = [0, 0, 0, 0];
  private readonly lastMixdownOutRms: [number, number] = [0, 0];
  private readonly lastPhonesOutRms: [number, number] = [0, 0];
  private readonly mainPdcScratch: StereoSamplePair = { left: 0, right: 0 };
  private readonly masterInsertScratch: StereoSamplePair = { left: 0, right: 0 };

  // Buffers preasignados por bloque
  private readonly outMixL = new Float32Array(MAX_MR402_BLOCK);
  private readonly outMixR = new Float32Array(MAX_MR402_BLOCK);
  private readonly outPreMasterL = new Float32Array(MAX_MR402_BLOCK);
  private readonly outPreMasterR = new Float32Array(MAX_MR402_BLOCK);
  private readonly outPhonesL = new Float32Array(MAX_MR402_BLOCK);
  private readonly outPhonesR = new Float32Array(MAX_MR402_BLOCK);
  private readonly outLine: [Float32Array, Float32Array, Float32Array, Float32Array] = [
    new Float32Array(MAX_MR402_BLOCK),
    new Float32Array(MAX_MR402_BLOCK),
    new Float32Array(MAX_MR402_BLOCK),
    new Float32Array(MAX_MR402_BLOCK),
  ];
  private readonly outInputMeters: [Float32Array, Float32Array, Float32Array, Float32Array] = [
    new Float32Array(MAX_MR402_BLOCK),
    new Float32Array(MAX_MR402_BLOCK),
    new Float32Array(MAX_MR402_BLOCK),
    new Float32Array(MAX_MR402_BLOCK),
  ];
  private readonly outChannelVuFeed: [Float32Array, Float32Array, Float32Array, Float32Array] = [
    new Float32Array(MAX_MR402_BLOCK),
    new Float32Array(MAX_MR402_BLOCK),
    new Float32Array(MAX_MR402_BLOCK),
    new Float32Array(MAX_MR402_BLOCK),
  ];
  private readonly outRecordMeters: [Float32Array, Float32Array, Float32Array, Float32Array] = [
    new Float32Array(MAX_MR402_BLOCK),
    new Float32Array(MAX_MR402_BLOCK),
    new Float32Array(MAX_MR402_BLOCK),
    new Float32Array(MAX_MR402_BLOCK),
  ];
  private readonly outTapePlaybackMeters: [Float32Array, Float32Array, Float32Array, Float32Array] = [
    new Float32Array(MAX_MR402_BLOCK),
    new Float32Array(MAX_MR402_BLOCK),
    new Float32Array(MAX_MR402_BLOCK),
    new Float32Array(MAX_MR402_BLOCK),
  ];
  private readonly activeRecTracksScratch: [boolean, boolean, boolean, boolean] = [
    false,
    false,
    false,
    false,
  ];
  private readonly blockOutputScratch: CutecMr402BlockOutput = {
    mixdownOutL: this.outMixL,
    mixdownOutR: this.outMixR,
    preMasterOutL: this.outPreMasterL,
    preMasterOutR: this.outPreMasterR,
    phonesOutL: this.outPhonesL,
    phonesOutR: this.outPhonesR,
    lineOut: this.outLine,
    inputMeters: this.outInputMeters,
    channelVuFeed: this.outChannelVuFeed,
    recordMeters: this.outRecordMeters,
    tapePlaybackMeters: this.outTapePlaybackMeters,
    activeRecTracks: this.activeRecTracksScratch,
  };

  constructor(options: {
    sampleRate?: number;
    tapeMedium: SparseTapeMedium;
    transport: TransportEngine;
  }) {
    this.sampleRate = options.sampleRate ?? PROJECT_SAMPLE_RATE;
    this.smoothCoeff = scaleExpAlphaFrom48k(0.015, this.sampleRate);
    this.tape = options.tapeMedium;
    this.transport = options.transport;

    const p0 = new PreampCutecMr402(this.sampleRate, CUTEC_MR402_HARDWARE_CONFIG.preamp);
    const p1 = new PreampCutecMr402(this.sampleRate, CUTEC_MR402_HARDWARE_CONFIG.preamp);
    const p2 = new PreampCutecMr402(this.sampleRate, CUTEC_MR402_HARDWARE_CONFIG.preamp);
    const p3 = new PreampCutecMr402(this.sampleRate, CUTEC_MR402_HARDWARE_CONFIG.preamp);
    this.preamps = [p0, p1, p2, p3];
    this.preampCache[0].set('cutec-mr402', p0);
    this.preampCache[1].set('cutec-mr402', p1);
    this.preampCache[2].set('cutec-mr402', p2);
    this.preampCache[3].set('cutec-mr402', p3);

    const e0 = new EqNoneBypass();
    const e1 = new EqNoneBypass();
    const e2 = new EqNoneBypass();
    const e3 = new EqNoneBypass();
    this.eqs = [e0, e1, e2, e3];
    this.eqCache[0].set('cutec-mr402', e0);
    this.eqCache[1].set('cutec-mr402', e1);
    this.eqCache[2].set('cutec-mr402', e2);
    this.eqCache[3].set('cutec-mr402', e3);

    const ts = CUTEC_MR402_HARDWARE_CONFIG.tapeStage;
    this.tapeStages = [
      new MagneticTapeStage(this.sampleRate, ts, 0),
      new MagneticTapeStage(this.sampleRate, ts, 1),
      new MagneticTapeStage(this.sampleRate, ts, 2),
      new MagneticTapeStage(this.sampleRate, ts, 3),
    ];
    const headParams: CutecMr402HeadStageParams = {
      nominalSpeedMetersPerSec: CUTEC_MR402_HEAD_PROFILE.nominalSpeedMetersPerSec.value,
      prototypeGapMeters:
        CUTEC_MR402_HARDWARE_CONFIG.heads.prototypeGapMeters?.value ??
        CUTEC_MR402_HEAD_PROFILE.prototypeEffectiveGapMeters.value,
      headBumpFreqHz: CUTEC_MR402_HARDWARE_CONFIG.heads.headBumpFreqHz?.value,
      headBumpGainDb: CUTEC_MR402_HARDWARE_CONFIG.heads.headBumpGainDb?.value,
      headBumpQ: CUTEC_MR402_HARDWARE_CONFIG.heads.headBumpQ?.value,
      nominalAzimuthLossDb: CUTEC_MR402_HARDWARE_CONFIG.heads.nominalAzimuthLossDb?.value,
      azimuthSensitivityScale: CUTEC_MR402_HARDWARE_CONFIG.heads.azimuthSensitivityScale?.value,
      recordCoreLossCornerHz: CUTEC_MR402_HARDWARE_CONFIG.heads.recordCoreLossCornerHz?.value,
      playbackCoreLossCornerHz: CUTEC_MR402_HARDWARE_CONFIG.heads.playbackCoreLossCornerHz?.value,
    };
    this.recordHeadStages = [
      new CutecMr402RecordHeadStage(this.sampleRate, headParams),
      new CutecMr402RecordHeadStage(this.sampleRate, headParams),
      new CutecMr402RecordHeadStage(this.sampleRate, headParams),
      new CutecMr402RecordHeadStage(this.sampleRate, headParams),
    ];
    this.playbackHeadStages = [
      new CutecMr402PlaybackHeadStage(this.sampleRate, headParams),
      new CutecMr402PlaybackHeadStage(this.sampleRate, headParams),
      new CutecMr402PlaybackHeadStage(this.sampleRate, headParams),
      new CutecMr402PlaybackHeadStage(this.sampleRate, headParams),
    ];

    this.bounceHfCompFilter = new BiquadFilter(this.sampleRate);
    this.bounceHfCompFilter.setParameters(
      'highshelf',
      CUTEC_MR402_BOUNCE_HF_COMPENSATION.centerFreqHz,
      CUTEC_MR402_BOUNCE_HF_COMPENSATION.slopeQ,
      CUTEC_MR402_BOUNCE_HF_COMPENSATION.gainDb,
      true
    );

    this.channelVuAccumulators = [
      new ChannelMeterAccumulator(this.sampleRate),
      new ChannelMeterAccumulator(this.sampleRate),
      new ChannelMeterAccumulator(this.sampleRate),
      new ChannelMeterAccumulator(this.sampleRate),
    ];

    this.crosstalkLin = Math.pow(
      10,
      -Math.abs(CUTEC_MR402_HARDWARE_CONFIG.heads.crosstalkFloorDb.value) / 20
    );
    // Atenuación residual típica de cabezal de borrado de ferrita (~ -60 dB, APPROXIMATION)
    this.eraseResidualLinear = Math.pow(10, -60 / 20);
    this.eraseToRecGapMeters = CUTEC_MR402_HARDWARE_CONFIG.heads.eraseToRecGapMeters.value;

    const def = createDefaultCutecMr402ExtensionState();
    this.applySessionExtension(def, true);
    this.setCassetteProfile('tdk-sa', 0.5, 1.0, []);
  }

  public setHeadCoupler(coupler: PhysicalTapeHeadCoupler | null): void {
    this.headCoupler = coupler;
    this.silentDecayFrames = 0;
  }

  public wasIdleFastPath(): boolean {
    return this.lastBlockIdleFastPath;
  }

  public getRecordHeadStage(trackIndex: number): CutecMr402RecordHeadStage | null {
    return this.recordHeadStages[trackIndex] ?? null;
  }

  public getPlaybackHeadStage(trackIndex: number): CutecMr402PlaybackHeadStage | null {
    return this.playbackHeadStages[trackIndex] ?? null;
  }

  public setPrimaryWriteProtected(protectedFlag: boolean): void {
    this.primaryWriteProtected = Boolean(protectedFlag);
    this.silentDecayFrames = 0;
  }

  public setAutomationEvaluator(evaluator: AutomationCurveEvaluator | null): void {
    this.automationEvaluator = evaluator;
    this.silentDecayFrames = 0;
  }

  public isRemotePunchActive(): boolean {
    return this.remotePunchActive;
  }

  public triggerRecordInterlockFlash(): void {
    this.recordInterlockFlashSamples = Math.round(this.sampleRate * 0.85);
    this.silentDecayFrames = 0;
  }

  public setPhonesLevel(level01: number, immediate = false): void {
    const clamped =
      typeof level01 === 'number' && Number.isFinite(level01)
        ? Math.max(0, Math.min(1, level01))
        : 0.7;
    this.phonesLevelTarget = clamped;
    if (immediate) {
      this.phonesLevelSmoothed = clamped;
      this.phonesGainCached = clamped <= 0.005 ? 0 : Math.pow(clamped / 0.7, 1.5);
    }
    this.silentDecayFrames = 0;
  }

  public setCassetteProfile(
    formulationId: TapeFormulationId,
    biasOffset = 0.5,
    coercivityRetention = 1.0,
    defects: readonly TapeDefect[] = []
  ): void {
    this.formulationId = formulationId;
    this.machineBias = biasOffset;
    this.coercivityRetention = coercivityRetention;
    this.defects = defects;
    for (let t = 0; t < 4; t++) {
      this.tapeStages[t].configure(formulationId, biasOffset, coercivityRetention, 70);
    }
    this.silentDecayFrames = 0;
  }

  public reset(): void {
    for (let i = 0; i < 4; i++) {
      this.preamps[i].reset();
      this.eqs[i].reset();
      this.tapeStages[i].reset();
      this.recordHeadStages[i].reset();
      this.playbackHeadStages[i].reset();
      this.channelVuAccumulators[i].reset();
      this.lastWrittenIdx[i] = -1;
      this.lastErasedIdx[i] = -1;
      this.recordMinWriteSampleIdx[i] = -1;
      this.lastWrittenFlux[i] = 0;
      this.lastBaseFlux[i] = 0;
      this.lastHeadEng[i] = -1;
      this.lastHeadVel[i] = -1;
      this.lastHeadSpace[i] = -1;
      this.lastHeadAzimuth[i] = -1;
      this.lastRecHeadEng[i] = -1;
      this.lastRecHeadVel[i] = -1;
      this.lastRecHeadSpace[i] = -1;
    }
    this.bounceHfCompFilter.resetState();
    this.lastSpeedRatio = -1;
    this.prevPositionMeters = this.transport.getPositionMeters();
    this.memoryStopTriggered = false;
    this.recordInterlockFlashSamples = 0;
    this.bounceHfCompActiveLastBlock = false;
    this.lastLineOutRms.fill(0);
    this.lastMixdownOutRms.fill(0);
    this.lastPhonesOutRms.fill(0);
    this.silentDecayFrames = 0;
    this.lastBlockIdleFastPath = false;
  }

  private createEqualizerInstance(eqConfig?: EqualizerHardwareConfig): ChannelEqualizer {
    if (!eqConfig || eqConfig.topology === 'none') {
      return new EqNoneBypass();
    }
    if (eqConfig.topology === 'two-band-shelving') {
      return new BaxandallEq144(this.sampleRate, eqConfig);
    }
    if (eqConfig.topology === 'two-band-shelf-peak') {
      return new EqFostex250(this.sampleRate, eqConfig);
    }
    if (eqConfig.topology === 'single-band-high-shelf') {
      return new EqYamahaMm30(this.sampleRate, eqConfig);
    }
    if (eqConfig.topology === 'two-band-bass-treble') {
      if (eqConfig.circuitModel === 'fostex-x15') {
        return new EqFostexX15(this.sampleRate, eqConfig);
      }
      return new EqClarion5500(this.sampleRate, eqConfig);
    }
    if (eqConfig.circuitModel === 'tascam-246') {
      return new ParametricEq246(this.sampleRate, eqConfig);
    }
    return new ParametricEq244(this.sampleRate, eqConfig);
  }

  private resolvePreampForChannel(idx: number, modelId?: string): void {
    const cleanId = modelId && modelId.trim() ? modelId.trim() : 'cutec-mr402';
    if (this.preampModelIds[idx] === cleanId) return;
    let instance = this.preampCache[idx].get(cleanId);
    if (!instance) {
      if (cleanId === 'cutec-mr402') {
        instance = new PreampCutecMr402(
          this.sampleRate,
          CUTEC_MR402_HARDWARE_CONFIG.preamp
        );
      } else {
        const resolved = resolvePreampModuleConfig(cleanId, CUTEC_MR402_HARDWARE_CONFIG.preamp);
        instance = createChannelPreamp(this.sampleRate, resolved.config);
      }
      this.preampCache[idx].set(cleanId, instance);
    }
    instance.reset();
    this.preamps[idx] = instance;
    this.preampModelIds[idx] = cleanId;
  }

  private resolveEqForChannel(idx: number, modelId?: string): void {
    const cleanId = modelId && modelId.trim() ? modelId.trim() : 'cutec-mr402';
    if (this.eqModelIds[idx] === cleanId) return;
    let instance = this.eqCache[idx].get(cleanId);
    if (!instance) {
      if (cleanId === 'cutec-mr402') {
        instance = new EqNoneBypass();
      } else {
        const resolved = resolveEqualizerModuleConfig(cleanId, CUTEC_MR402_HARDWARE_CONFIG.equalizer);
        instance = this.createEqualizerInstance(resolved.config);
      }
      this.eqCache[idx].set(cleanId, instance);
    }
    instance.reset();
    this.eqs[idx] = instance;
    this.eqModelIds[idx] = cleanId;
  }

  private updatePanCache(idx: number, panValue: number): void {
    const p = Math.max(-1, Math.min(1, panValue));
    const theta = ((p + 1) * Math.PI) * 0.25;
    this.panLCached[idx] = Math.cos(theta);
    this.panRCached[idx] = Math.sin(theta);
  }

  public getMonitorMode(): CutecMr402MonitorMode {
    return this.monitorMode;
  }

  public getChannelStatus(trackIndex: number): CutecMr402ChannelStatus {
    return this.channelStatuses[trackIndex] ?? 'play';
  }

  public isMonitorTrackEnabled(trackIndex: number): boolean {
    return Boolean(this.monitorTracks[trackIndex]);
  }

  public getActivePlaybackMonitorDelaySamples(
    routing: UniversalRoutingEngine,
    mainBusAndMasterDelaySamples: number
  ): number {
    let anyMonitoredRecTrack = false;
    for (let t = 0; t < 4; t++) {
      if (this.channelStatuses[t] === 'record' && this.monitorTracks[t]) {
        anyMonitoredRecTrack = true;
        break;
      }
    }

    let maxPlayDelay = 0;
    for (let t = 0; t < 4; t++) {
      const status = this.channelStatuses[t];
      const tapePbLat = routing.getTapePlaybackInsertLatencySamples(t + 1);
      const postEqLat = routing.getPointLatencySamples(`ch-${t + 1}:post-eq`);
      const pbDelay = tapePbLat + postEqLat;

      if (this.monitorMode === 'mixdown') {
        if (status === 'play' && pbDelay > maxPlayDelay) {
          maxPlayDelay = pbDelay;
        }
      } else {
        if (
          (status === 'play' && this.monitorTracks[t]) ||
          (status === 'send' && (this.monitorTracks[t] || anyMonitoredRecTrack))
        ) {
          if (pbDelay > maxPlayDelay) {
            maxPlayDelay = pbDelay;
          }
        }
      }
    }

    return this.monitorMode === 'mixdown'
      ? mainBusAndMasterDelaySamples + maxPlayDelay
      : maxPlayDelay;
  }

  public applySessionExtension(
    ext: CutecMr402SystemSessionExtension,
    immediate = false
  ): void {
    this.powerOn = ext.powerOn !== false;
    this.cassetteInserted = ext.cassetteInserted !== false;
    this.memoryStopEnabled = Boolean(ext.memoryStopEnabled);
    const prevRemotePunch = this.remotePunchActive;
    this.remotePunchActive = Boolean(ext.remotePunchActive);
    if (prevRemotePunch && !this.remotePunchActive && this.transport.getState() !== 'RECORD') {
      for (let t = 0; t < 4; t++) {
        this.lastWrittenIdx[t] = -1;
        this.lastErasedIdx[t] = -1;
        this.recordMinWriteSampleIdx[t] = -1;
      }
    }
    this.monitorMode = ext.monitorMode === 'monitor' ? 'monitor' : 'mixdown';
    for (let t = 0; t < 4; t++) {
      this.monitorTracks[t] = Boolean(ext.monitorTracks?.[t]);
    }

    const clamp01 = (v: number, fb: number) =>
      typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : fb;

    this.masterFaderTarget = clamp01(ext.masterFader, 0.75);
    this.phonesLevelTarget = clamp01(ext.phonesLevel, 0.7);
    if (immediate) {
      this.masterFaderSmoothed = this.masterFaderTarget;
      this.masterGainCached = masterFaderToGain(this.masterFaderSmoothed);
      this.phonesLevelSmoothed = this.phonesLevelTarget;
      this.phonesGainCached =
        this.phonesLevelSmoothed <= 0.005 ? 0 : Math.pow(this.phonesLevelSmoothed / 0.7, 1.5);
    }

    for (let i = 0; i < 4; i++) {
      const ch = ext.channels[i];
      if (!ch) continue;
      this.resolvePreampForChannel(i, ch.preampModelId);
      this.resolveEqForChannel(i, ch.eqModelId);

      const eqCfg = resolveEqualizerModuleConfig(
        ch.eqModelId ?? 'cutec-mr402',
        CUTEC_MR402_HARDWARE_CONFIG.equalizer
      ).config;
      const maxDb = eqCfg.gainRangeDb.value;
      const clampDb = (v: number | undefined) =>
        typeof v === 'number' && Number.isFinite(v) ? Math.max(-maxDb, Math.min(maxDb, v)) : 0;
      const clampHz = (v: number | undefined, minHz: number, maxHz: number, fb: number) =>
        typeof v === 'number' && Number.isFinite(v) ? Math.max(minHz, Math.min(maxHz, v)) : fb;
      const lowHz =
        eqCfg.lowMidMinHz.value > 0
          ? clampHz(ch.eqLowMidFreqHz, eqCfg.lowMidMinHz.value, eqCfg.lowMidMaxHz.value, eqCfg.lowShelfCornerHz?.value ?? 250)
          : ch.eqLowMidFreqHz ?? 100;
      const midHighHz =
        eqCfg.midHighMinHz.value > 0
          ? clampHz(ch.eqMidHighFreqHz, eqCfg.midHighMinHz.value, eqCfg.midHighMaxHz.value, eqCfg.highShelfCornerHz?.value ?? 3000)
          : ch.eqMidHighFreqHz ?? 10000;
      const lowDb = clampDb(ch.eqLowMidGainDb);
      const midHighDb = clampDb(ch.eqMidHighGainDb);
      if (typeof ch.eqHighGainDb === 'number' && Number.isFinite(ch.eqHighGainDb)) {
        this.extraEqScratch.highShelfGainDb = Math.max(-15, Math.min(15, ch.eqHighGainDb));
        this.extraEqScratch.highShelfFreqHz = ch.eqHighFreqHz ?? 10000;
      } else {
        this.extraEqScratch.highShelfGainDb = 0;
        this.extraEqScratch.highShelfFreqHz = 10000;
      }
      this.eqs[i].update(lowHz, lowDb, midHighHz, midHighDb, immediate, this.extraEqScratch);

      const src: CutecMr402InputSource = ch.inputSource === 'mic' ? 'mic' : 'line';
      this.inputSources[i] = src;
      const prevStatus = this.channelStatuses[i];
      const nextStatus = ch.status === 'record' || ch.status === 'send' ? ch.status : 'play';
      this.channelStatuses[i] = nextStatus;
      if (prevStatus === 'record' && nextStatus !== 'record') {
        this.lastWrittenIdx[i] = -1;
        this.lastErasedIdx[i] = -1;
        this.recordMinWriteSampleIdx[i] = -1;
      }

      const pre = this.preamps[i];
      if (pre instanceof PreampCutecMr402) {
        pre.setInputMode(src, immediate);
      } else {
        pre.setTrimDb(src === 'mic' ? 40 : 0, immediate);
      }

      this.recLevelTargets[i] = clamp01(ch.recordLevel, 0.7);
      this.outLevelTargets[i] = clamp01(ch.outputLevel, 0.75);
      this.panTargets[i] =
        typeof ch.pan === 'number' && Number.isFinite(ch.pan)
          ? Math.max(-1, Math.min(1, ch.pan))
          : 0;

      if (immediate) {
        this.recLevelSmoothed[i] = this.recLevelTargets[i];
        this.recGainCached[i] = recordFaderToGain(this.recLevelSmoothed[i]);
        this.outLevelSmoothed[i] = this.outLevelTargets[i];
        this.outGainCached[i] = outputKnobToGain(this.outLevelSmoothed[i]);
        this.panSmoothed[i] = this.panTargets[i];
        this.updatePanCache(i, this.panSmoothed[i]);
      }
    }
    this.silentDecayFrames = 0;
  }

  public isChannelRecordStatus(trackIdx: number): boolean {
    if (trackIdx < 0 || trackIdx >= 4) return false;
    return this.channelStatuses[trackIdx] === 'record';
  }

  public setAutomationControl(
    channelIdx: number,
    paramKey: 'fader' | 'tapeCueGain' | 'pan' | 'master' | 'phones',
    value: number
  ): void {
    if (!Number.isFinite(value)) return;
    if (paramKey === 'master') {
      this.masterFaderTarget = Math.max(0, Math.min(1, value));
      return;
    }
    if (paramKey === 'phones') {
      this.phonesLevelTarget = Math.max(0, Math.min(1, value));
      return;
    }
    if (channelIdx < 0 || channelIdx >= 4) return;
    if (paramKey === 'fader') {
      this.recLevelTargets[channelIdx] = Math.max(0, Math.min(1, value));
    } else if (paramKey === 'tapeCueGain') {
      this.outLevelTargets[channelIdx] = Math.max(0, Math.min(1, value));
    } else if (paramKey === 'pan') {
      this.panTargets[channelIdx] = Math.max(-1, Math.min(1, value));
    }
  }

  public setRecordCompensationSamples(samples: number): void {
    this.recordCompensationSamples =
      typeof samples === 'number' && Number.isFinite(samples) && samples > 0
        ? Math.round(samples)
        : 0;
  }

  public processBlock(
    input: CutecMr402BlockInput,
    blockSize: number
  ): CutecMr402BlockOutput {
    const count = Math.max(0, Math.min(MAX_MR402_BLOCK, blockSize));
    if (count === 0) {
      return this.blockOutputScratch;
    }

    if (this.recordInterlockFlashSamples > 0) {
      this.recordInterlockFlashSamples = Math.max(0, this.recordInterlockFlashSamples - count);
    }

    if (!this.powerOn) {
      if (this.transport.getState() !== 'STOP') {
        this.transport.pressStop();
      }
      this.outMixL.fill(0, 0, count);
      this.outMixR.fill(0, 0, count);
      this.outPreMasterL.fill(0, 0, count);
      this.outPreMasterR.fill(0, 0, count);
      this.outPhonesL.fill(0, 0, count);
      this.outPhonesR.fill(0, 0, count);
      for (let t = 0; t < 4; t++) {
        this.outLine[t].fill(0, 0, count);
        this.outInputMeters[t].fill(0, 0, count);
        this.outChannelVuFeed[t].fill(0, 0, count);
        this.outRecordMeters[t].fill(0, 0, count);
        this.outTapePlaybackMeters[t].fill(0, 0, count);
        this.activeRecTracksScratch[t] = false;
        this.lastWrittenIdx[t] = -1;
        this.lastErasedIdx[t] = -1;
        this.recordMinWriteSampleIdx[t] = -1;
        this.channelVuAccumulators[t].processSample(0, false);
        this.lastLineOutRms[t] = 0;
      }
      this.bounceHfCompActiveLastBlock = false;
      this.lastMixdownOutRms[0] = 0;
      this.lastMixdownOutRms[1] = 0;
      this.lastPhonesOutRms[0] = 0;
      this.lastPhonesOutRms[1] = 0;
      this.lastBlockIdleFastPath =
        this.channelVuAccumulators[0].isSettled() &&
        this.channelVuAccumulators[1].isSettled() &&
        this.channelVuAccumulators[2].isSettled() &&
        this.channelVuAccumulators[3].isSettled();
      return this.blockOutputScratch;
    }

    const dtPerSample = 1 / this.sampleRate;
    const nominalSpeed = CUTEC_MR402_HARDWARE_CONFIG.tapeSpeed.nominalSpeedMetersPerSec;
    const samplesPerMeter = this.sampleRate / nominalSpeed;
    const coupler = this.headCoupler;
    const useCoupler = Boolean(coupler && coupler.isActive());
    const effectiveReadSpeed = useCoupler
      ? Math.max(1e-4, coupler!.getEffectiveReadSpeedMps())
      : nominalSpeed;
    const readSamplesPerMeter = this.sampleRate / effectiveReadSpeed;
    const writePermitted =
      !this.primaryWriteProtected && (!coupler || coupler.isCompatibleOrLabEnabled());

    let anySendTrack = false;
    let anyRecordTrack = false;
    for (let t = 0; t < 4; t++) {
      if (this.channelStatuses[t] === 'send') anySendTrack = true;
      if (this.channelStatuses[t] === 'record') anyRecordTrack = true;
    }
    const bounceFlowPossible = anySendTrack && anyRecordTrack;
    let bounceActiveInBlock = false;

    const in0 = input.extInputs[0];
    const in1 = input.extInputs[1];
    const in2 = input.extInputs[2];
    const in3 = input.extInputs[3];
    const routing = input.routingEngine;
    const evaluator = this.automationEvaluator;
    const hasAutoLanes = Boolean(evaluator && evaluator.hasActiveLanes());

    this.transport.fillSnapshot(this.trSnapScratch);
    let smoothAndMetersSettled =
      this.masterFaderSmoothed === this.masterFaderTarget &&
      this.phonesLevelSmoothed === this.phonesLevelTarget;
    if (smoothAndMetersSettled) {
      for (let t = 0; t < 4; t++) {
        if (
          this.recLevelSmoothed[t] !== this.recLevelTargets[t] ||
          this.outLevelSmoothed[t] !== this.outLevelTargets[t] ||
          this.panSmoothed[t] !== this.panTargets[t] ||
          this.preamps[t].isOverloadLedLit() ||
          !this.channelVuAccumulators[t].isSettled()
        ) {
          smoothAndMetersSettled = false;
          break;
        }
      }
    }
    const idleEligible =
      this.trSnapScratch.state === 'STOP' &&
      this.trSnapScratch.headEngagement <= 1e-4 &&
      Math.abs(this.trSnapScratch.linearVelocityMetersPerSec) <= 1e-7 &&
      isAudioBufferSilent(in0, count) &&
      isAudioBufferSilent(in1, count) &&
      isAudioBufferSilent(in2, count) &&
      isAudioBufferSilent(in3, count) &&
      !hasAutoLanes &&
      !routing?.hasPendingActivity() &&
      smoothAndMetersSettled;

    if (idleEligible && this.silentDecayFrames >= 512) {
      this.outMixL.fill(0, 0, count);
      this.outMixR.fill(0, 0, count);
      this.outPreMasterL.fill(0, 0, count);
      this.outPreMasterR.fill(0, 0, count);
      this.outPhonesL.fill(0, 0, count);
      this.outPhonesR.fill(0, 0, count);
      for (let t = 0; t < 4; t++) {
        this.outLine[t].fill(0, 0, count);
        this.outInputMeters[t].fill(0, 0, count);
        this.outChannelVuFeed[t].fill(0, 0, count);
        this.outRecordMeters[t].fill(0, 0, count);
        this.outTapePlaybackMeters[t].fill(0, 0, count);
        this.activeRecTracksScratch[t] = false;
        this.lastWrittenIdx[t] = -1;
        this.lastErasedIdx[t] = -1;
        this.recordMinWriteSampleIdx[t] = -1;
        this.lastLineOutRms[t] = 0;
      }
      this.bounceHfCompActiveLastBlock = false;
      this.lastMixdownOutRms[0] = 0;
      this.lastMixdownOutRms[1] = 0;
      this.lastPhonesOutRms[0] = 0;
      this.lastPhonesOutRms[1] = 0;
      this.lastBlockIdleFastPath = true;
      return this.blockOutputScratch;
    }

    let mixSqL = 0;
    let mixSqR = 0;
    let phSqL = 0;
    let phSqR = 0;
    let l0Sq = 0;
    let l1Sq = 0;
    let l2Sq = 0;
    let l3Sq = 0;

    for (let i = 0; i < count; i++) {
      routing?.beginSampleFrame();

      this.transport.stepMotionSample(dtPerSample, this.trSnapScratch);
      let tState = this.trSnapScratch.state;
      let posMeters = this.trSnapScratch.positionMeters;
      const zeroRef = this.trSnapScratch.zeroReferenceMeters;

      // Si hubo un salto manual de posición (seek/restoreTransport), sincronizar prevPositionMeters antes de evaluar cruces
      if (Math.abs(posMeters - this.prevPositionMeters) > 0.05) {
        this.prevPositionMeters = posMeters;
      }

      // Memory Stop: detiene REW (hacia atrás) / FF (hacia adelante) al cruzar la posición 000 del contador mecánico
      if (this.memoryStopEnabled && (tState === 'REWIND' || tState === 'FAST_FORWARD')) {
        const crossedBackward =
          tState === 'REWIND' && this.prevPositionMeters > zeroRef && posMeters <= zeroRef;
        const crossedForward =
          tState === 'FAST_FORWARD' && this.prevPositionMeters < zeroRef && posMeters >= zeroRef;
        if (crossedBackward || crossedForward) {
          this.transport.pressStop();
          this.transport.fillSnapshot(this.trSnapScratch);
          tState = this.trSnapScratch.state;
          posMeters = this.trSnapScratch.positionMeters;
          this.memoryStopTriggered = true;
        }
      } else if (tState === 'PLAY' || tState === 'RECORD') {
        this.memoryStopTriggered = false;
      }
      this.prevPositionMeters = posMeters;

      // Evaluación de automatización C.A.S.E.
      if (hasAutoLanes && evaluator) {
        evaluator.evaluateAtPosition(posMeters);
        const mask = evaluator.activeMask;
        const vals = evaluator.values;
        for (let ch = 0; ch < 4; ch++) {
          const base = ch * 8;
          if (mask[base]) {
            this.recLevelTargets[ch] = Math.max(0, Math.min(1, vals[base]));
          }
          if (mask[base + 1]) {
            this.panTargets[ch] = Math.max(-1, Math.min(1, vals[base + 1]));
          }
        }
        if (mask[96]) {
          this.masterFaderTarget = Math.max(0, Math.min(1, vals[96]));
        }
        const dynCount = evaluator.dynamicLaneCount;
        if (dynCount > 0) {
          const dKinds = evaluator.dynamicKinds;
          const dActive = evaluator.dynamicActiveMask;
          const dVals = evaluator.dynamicValues;
          const dArg0 = evaluator.dynamicArg0;
          const dArg1 = evaluator.dynamicArg1;
          const dStr0 = evaluator.dynamicStr0;
          const dStr1 = evaluator.dynamicStr1;
          for (let d = 0; d < dynCount; d++) {
            if (!dActive[d]) continue;
            const kind = dKinds[d];
            const v = dVals[d];
            if (kind === 1) {
              const ch = dArg0[d];
              const code = dArg1[d];
              if (code === 11 && ch >= 0 && ch < 4) {
                this.outLevelTargets[ch] = Math.max(0, Math.min(1, v));
              } else if ((code === 23 || code === 24) && routing) {
                routing.applyAutomatedChannelFxSend(ch + 1, code === 23 ? 1 : 2, v);
              }
            } else if (kind === 3 && routing && dStr0[d]) {
              routing.applyAutomatedReturnScalar(dStr0[d], dArg0[d], v);
            } else if (kind === 4) {
              const code = dArg0[d];
              if (code === 12) {
                this.phonesLevelTarget = Math.max(0, Math.min(1, v));
              } else if (code === 13 && routing) {
                routing.applyAutomatedMasterInsertChainBypass(v >= 0.5);
              } else if (code === 14 && routing && dStr0[d]) {
                routing.applyAutomatedReturnScalar(dStr0[d], 4, v);
              }
            } else if (kind === 5 && routing && dStr0[d]) {
              routing.applyAutomatedBusScalar(dStr0[d], dArg0[d], v);
            } else if (kind === 6 && routing && dStr0[d]) {
              routing.applyAutomatedSlotBypass(dStr0[d], v >= 0.5);
            } else if (kind === 7 && routing && dStr0[d] && dStr1[d]) {
              routing.applyAutomatedSlotParam(dStr0[d], dStr1[d], v);
            }
          }
        }
      }

      const absVel = Math.abs(this.trSnapScratch.linearVelocityMetersPerSec);
      const tapeWriteSamplePos = posMeters * samplesPerMeter;
      const tapeReadSamplePos = posMeters * readSamplesPerMeter;
      const headEngagement = this.trSnapScratch.headEngagement;
      const headEngaged = this.cassetteInserted && headEngagement >= 0.85;
      const isPlaying =
        this.cassetteInserted &&
        (tState === 'PLAY' ||
          tState === 'STARTING' ||
          tState === 'SETTLING' ||
          tState === 'DECELERATING' ||
          tState === 'BRAKING') &&
        headEngagement > 0.05;
      const isRecording =
        this.cassetteInserted &&
        (tState === 'RECORD' || (tState === 'PLAY' && this.remotePunchActive)) &&
        headEngaged;
      const isShuttle = tState === 'FAST_FORWARD' || tState === 'REWIND';

      const speedRatio =
        (isPlaying || isRecording) && nominalSpeed > 0
          ? Math.max(0.5, Math.min(1.5, absVel / nominalSpeed))
          : 1.0;
      const speedChanged = speedRatio !== this.lastSpeedRatio;
      if (speedChanged) {
        this.lastSpeedRatio = speedRatio;
      }

      for (let t = 0; t < 4; t++) {
        this.activeRecTracksScratch[t] = isRecording && this.channelStatuses[t] === 'record';
      }

      // Suavizado de controles
      if (this.masterFaderSmoothed !== this.masterFaderTarget) {
        const diff = this.masterFaderTarget - this.masterFaderSmoothed;
        this.masterFaderSmoothed =
          Math.abs(diff) < 1e-6
            ? this.masterFaderTarget
            : this.masterFaderSmoothed + diff * this.smoothCoeff;
        this.masterGainCached = masterFaderToGain(this.masterFaderSmoothed);
      }
      if (this.phonesLevelSmoothed !== this.phonesLevelTarget) {
        const diff = this.phonesLevelTarget - this.phonesLevelSmoothed;
        this.phonesLevelSmoothed =
          Math.abs(diff) < 1e-6
            ? this.phonesLevelTarget
            : this.phonesLevelSmoothed + diff * this.smoothCoeff;
        this.phonesGainCached =
          this.phonesLevelSmoothed <= 0.005 ? 0 : Math.pow(this.phonesLevelSmoothed / 0.7, 1.5);
      }

      for (let ch = 0; ch < 4; ch++) {
        if (this.recLevelSmoothed[ch] !== this.recLevelTargets[ch]) {
          const diff = this.recLevelTargets[ch] - this.recLevelSmoothed[ch];
          this.recLevelSmoothed[ch] =
            Math.abs(diff) < 1e-6
              ? this.recLevelTargets[ch]
              : this.recLevelSmoothed[ch] + diff * this.smoothCoeff;
          this.recGainCached[ch] = recordFaderToGain(this.recLevelSmoothed[ch]);
        }
        if (this.outLevelSmoothed[ch] !== this.outLevelTargets[ch]) {
          const diff = this.outLevelTargets[ch] - this.outLevelSmoothed[ch];
          this.outLevelSmoothed[ch] =
            Math.abs(diff) < 1e-6
              ? this.outLevelTargets[ch]
              : this.outLevelSmoothed[ch] + diff * this.smoothCoeff;
          this.outGainCached[ch] = outputKnobToGain(this.outLevelSmoothed[ch]);
        }
        if (this.panSmoothed[ch] !== this.panTargets[ch]) {
          const diff = this.panTargets[ch] - this.panSmoothed[ch];
          this.panSmoothed[ch] =
            Math.abs(diff) < 1e-6
              ? this.panTargets[ch]
              : this.panSmoothed[ch] + diff * this.smoothCoeff;
          this.updatePanCache(ch, this.panSmoothed[ch]);
        }

        // 1) Entrada física MIC (-60 dBV) o LINE (-20 dBV) -> PreampCutecMr402 -> Fader RECORD LEVEL
        const rawExt =
          ch === 0
            ? in0 && i < in0.length
              ? in0[i]
              : 0
            : ch === 1
            ? in1 && i < in1.length
              ? in1[i]
              : 0
            : ch === 2
            ? in2 && i < in2.length
              ? in2[i]
              : 0
            : in3 && i < in3.length
            ? in3[i]
            : 0;
        const preOnly = this.preamps[ch].processSample(rawExt, true);
        let postAccess = preOnly;
        if (routing) {
          postAccess = routing.processMonoInsertionPoint(
            `ch-${ch + 1}:post-preamp`,
            preOnly
          );
        }
        this.chPreOnlyScratch[ch] = preOnly;
        this.chPreFeedScratch[ch] = postAccess;
        if (this.channelStatuses[ch] === 'record') {
          const eqOut = this.eqs[ch].processSample(postAccess);
          const postEq = routing ? routing.processChannelPostEq(ch, eqOut) : eqOut;
          const postFx1 = routing ? routing.getChannelPostFx1Tap(ch) : eqOut;
          this.chPreInsertScratch[ch] = postAccess;
          this.chPostFx1Scratch[ch] = postFx1;
          this.chPostEqScratch[ch] = postEq;
          this.chRecFeedScratch[ch] = postEq * this.recGainCached[ch];
        } else {
          this.chRecFeedScratch[ch] = postAccess * this.recGainCached[ch];
        }
      }

      // 2) Lectura de cabezal R/P Permalloy para pistas que NO están grabando ni borrando (2 cabezales)
      for (let t = 0; t < 4; t++) {
        const recBlockingPlayback =
          this.channelStatuses[t] === 'record' &&
          (isRecording || tState === 'RECORD_READY');
        if ((isPlaying || isRecording) && !recBlockingPlayback) {
          this.rawReadBuf[t] = useCoupler
            ? coupler!.readCoupledTrackSample(this.tape, t, posMeters, true)
            : cubicHermiteRead(this.tape, t, tapeReadSamplePos);
        } else {
          this.rawReadBuf[t] = 0;
        }
      }

      if (isPlaying || isRecording) {
        applyTrackCrosstalk(
          this.rawReadBuf[0],
          this.rawReadBuf[1],
          this.rawReadBuf[2],
          this.rawReadBuf[3],
          this.crosstalkBuf,
          this.crosstalkLin
        );
      }

      // 3) Procesar reproducción off-tape por pista (Type II 70 µs) + EQ intercambiable + Insert Post-EQ 1/2
      let sendTapeSum = 0;
      let sendLiveSum = 0;

      for (let t = 0; t < 4; t++) {
        if (speedChanged) {
          this.tapeStages[t].setTapeSpeedRatio(speedRatio);
        }
        const status = this.channelStatuses[t];
        const recBlocking =
          status === 'record' && (isRecording || tState === 'RECORD_READY');

        if ((isPlaying || isRecording) && !recBlocking) {
          const hEng = Math.max(0.15, headEngagement);
          const hVel = Math.max(nominalSpeed * 0.5, absVel);
          let spacingLoss = Math.max(
            isShuttle ? 0.45 : 0,
            useCoupler ? coupler!.getSpacingLossSeverity(t) : 0
          );
          let azimuthLossDb = useCoupler ? coupler!.getAzimuthLossDb(t) : 0;

          let fluxSample = this.crosstalkBuf[t];
          if (this.defects.length > 0) {
            const defEval = evaluateTapeDefectsAtPosition(
              this.defects,
              posMeters,
              (t + 1) as 1 | 2 | 3 | 4,
              this.defectScratch
            );
            fluxSample = fluxSample * defEval.amplitudeGain + defEval.transientThump;
            spacingLoss = Math.max(spacingLoss, defEval.spacingLossSeverity);
            azimuthLossDb += defEval.azimuthLossDb;
          }

          if (
            this.lastHeadEng[t] !== hEng ||
            this.lastHeadVel[t] !== hVel ||
            this.lastHeadSpace[t] !== spacingLoss ||
            this.lastHeadAzimuth[t] !== azimuthLossDb
          ) {
            this.lastHeadEng[t] = hEng;
            this.lastHeadVel[t] = hVel;
            this.lastHeadSpace[t] = spacingLoss;
            this.lastHeadAzimuth[t] = azimuthLossDb;
            this.playbackHeadStages[t].updateDynamicHeadGeometry(
              hEng,
              hVel,
              spacingLoss,
              false,
              azimuthLossDb
            );
          }

          const headPlayed = this.playbackHeadStages[t].processPlaybackSample(fluxSample);
          const tapePlayed = this.tapeStages[t].processPlaybackSample(headPlayed, absVel > 0.0005);
          const postTapeInsert = routing
            ? routing.processTapePlaybackInsert(t, tapePlayed)
            : tapePlayed;
          this.chRawTapeScratch[t] = postTapeInsert;
          if (status !== 'record') {
            const eqOut = this.eqs[t].processSample(postTapeInsert);
            const postEq = routing ? routing.processChannelPostEq(t, eqOut) : eqOut;
            const postFx1 = routing ? routing.getChannelPostFx1Tap(t) : eqOut;
            this.chPreInsertScratch[t] = postTapeInsert;
            this.chPostFx1Scratch[t] = postFx1;
            this.chPostEqScratch[t] = postEq;
            this.chTapeOutScratch[t] = postEq * this.outGainCached[t];
          } else {
            this.chTapeOutScratch[t] = postTapeInsert * this.outGainCached[t];
          }
          if (routing) {
            routing.emitIndexedSourceSignal(
              SOURCE_IDX_TAPE_BASE + t,
              postTapeInsert,
              postTapeInsert,
              'mono'
            );
          }
        } else {
          this.chRawTapeScratch[t] = 0;
          this.chTapeOutScratch[t] = 0;
          if (status !== 'record') {
            this.chPreInsertScratch[t] = 0;
            this.chPostFx1Scratch[t] = 0;
            this.chPostEqScratch[t] = 0;
          }
        }

        if (status === 'send') {
          sendTapeSum += this.chTapeOutScratch[t];
          // Gilby E&MM junio 1983 p. 75: en bounce, entradas vivas en canales SEND ajustadas con RECORD LEVEL
          // se combinan con las pistas pregrabadas hacia la pista en RECORD ("hasta 6 grupos de señales").
          sendLiveSum += this.chRecFeedScratch[t];
        }
      }

      // 4) Compensación automática de agudos EXCLUSIVAMENTE sobre audio off-tape en ruta bounce SEND -> RECORD
      let bounceBusSample = 0;
      if (bounceFlowPossible) {
        const compensatedSendTape = this.bounceHfCompFilter.processSample(sendTapeSum);
        bounceBusSample = compensatedSendTape + sendLiveSum;
        if (Math.abs(sendTapeSum) > 1e-7 && isRecording) {
          bounceActiveInBlock = true;
        }
      }

      // 5) Escritura física en pista(s) RECORD, generación de Mixdown, Monitor, Line Out y VU
      let mixL = 0;
      let mixR = 0;
      let monitorMonoSum = 0;

      for (let t = 0; t < 4; t++) {
        const status = this.channelStatuses[t];
        let channelBusOut = 0;
        let vuFeed = 0;

        if (status === 'record') {
          // Alimentación destinada a cinta: entrada MIC/LINE del canal + mezcla bounce SEND (si hay)
          const totalRecordDrive =
            this.chRecFeedScratch[t] + (anySendTrack ? bounceBusSample : 0);

          if (isRecording && writePermitted) {
            const hEng = Math.max(0.15, headEngagement);
            const hVel = Math.max(nominalSpeed * 0.5, absVel);
            const recSpacingLoss = useCoupler ? coupler!.getSpacingLossSeverity(t) : 0;
            if (
              this.lastRecHeadEng[t] !== hEng ||
              this.lastRecHeadVel[t] !== hVel ||
              this.lastRecHeadSpace[t] !== recSpacingLoss
            ) {
              this.lastRecHeadEng[t] = hEng;
              this.lastRecHeadVel[t] = hVel;
              this.lastRecHeadSpace[t] = recSpacingLoss;
              this.recordHeadStages[t].updateDynamicHeadGeometry(
                hEng,
                hVel,
                recSpacingLoss,
                false
              );
            }

            // Cabezal de borrado ferrita adelantado físicamente
            const compSamples = this.recordCompensationSamples;
            const rawWriteIdx = Math.floor(tapeWriteSamplePos);
            if (this.recordMinWriteSampleIdx[t] < 0) {
              this.recordMinWriteSampleIdx[t] = Math.max(0, rawWriteIdx);
            }
            const minGuardIdx = this.recordMinWriteSampleIdx[t];
            const totalSamples = this.tape.totalSamplesPerTrack;
            const eraseTargetIdx =
              Math.floor((posMeters + this.eraseToRecGapMeters) * samplesPerMeter) - compSamples;
            if (eraseTargetIdx >= minGuardIdx) {
              const prevErasedIdx = this.lastErasedIdx[t];
              if (prevErasedIdx < 0) {
                if (eraseTargetIdx < totalSamples) {
                  this.tape.eraseRange(
                    t,
                    eraseTargetIdx,
                    eraseTargetIdx + 1,
                    this.eraseResidualLinear
                  );
                }
              } else if (eraseTargetIdx > prevErasedIdx) {
                const startErase = Math.max(minGuardIdx, prevErasedIdx + 1);
                const endErase = eraseTargetIdx + 1;
                if (eraseTargetIdx - prevErasedIdx <= 16) {
                  this.tape.eraseRange(t, startErase, endErase, this.eraseResidualLinear);
                } else if (eraseTargetIdx < totalSamples) {
                  this.tape.eraseRange(
                    t,
                    eraseTargetIdx,
                    eraseTargetIdx + 1,
                    this.eraseResidualLinear
                  );
                }
              }
              this.lastErasedIdx[t] = eraseTargetIdx;
            }

            const tapeMagnetized = this.tapeStages[t].processRecordSample(totalRecordDrive);
            const fluxWritten = this.recordHeadStages[t].processRecordSample(tapeMagnetized);
            const writeIdx = rawWriteIdx - compSamples;
            if (writeIdx >= minGuardIdx && writeIdx < totalSamples) {
              const prevIdx = this.lastWrittenIdx[t];
              if (prevIdx >= 0 && writeIdx > prevIdx && writeIdx - prevIdx <= 16) {
                const gap = writeIdx - prevIdx;
                if (gap === 1) {
                  this.tape.writeSample(t, writeIdx, fluxWritten);
                } else {
                  const prevF = this.lastWrittenFlux[t];
                  for (let k = 1; k <= gap; k++) {
                    const idxK = prevIdx + k;
                    if (idxK >= minGuardIdx && idxK < totalSamples) {
                      this.tape.writeSample(t, idxK, prevF + ((fluxWritten - prevF) * k) / gap);
                    }
                  }
                }
              } else {
                this.tape.writeSample(t, writeIdx, fluxWritten);
              }
              this.lastWrittenIdx[t] = writeIdx;
              this.lastWrittenFlux[t] = fluxWritten;
              this.lastBaseFlux[t] = fluxWritten;
            } else {
              this.lastWrittenIdx[t] = -1;
              this.lastWrittenFlux[t] = fluxWritten;
            }
          } else {
            this.lastWrittenIdx[t] = -1;
            this.lastErasedIdx[t] = -1;
            this.recordMinWriteSampleIdx[t] = -1;
          }

          channelBusOut = totalRecordDrive;
          vuFeed = totalRecordDrive;
          this.outRecordMeters[t][i] = totalRecordDrive;
          this.outTapePlaybackMeters[t][i] = 0;
        } else if (status === 'send') {
          this.lastWrittenIdx[t] = -1;
          this.lastErasedIdx[t] = -1;
          this.recordMinWriteSampleIdx[t] = -1;
          channelBusOut = this.chTapeOutScratch[t];
          // VU muestra el envío SEND (off-tape * OUTPUT LEVEL + señal viva en bounce)
          vuFeed = this.chTapeOutScratch[t] + this.chRecFeedScratch[t];
          this.outRecordMeters[t][i] = this.chRecFeedScratch[t];
          this.outTapePlaybackMeters[t][i] = this.chTapeOutScratch[t];
        } else {
          // status === 'play'
          this.lastWrittenIdx[t] = -1;
          this.lastErasedIdx[t] = -1;
          this.recordMinWriteSampleIdx[t] = -1;
          channelBusOut = this.chTapeOutScratch[t];
          vuFeed = channelBusOut;
          mixL += channelBusOut * this.panLCached[t];
          mixR += channelBusOut * this.panRCached[t];
          this.outRecordMeters[t][i] = 0;
          this.outTapePlaybackMeters[t][i] = channelBusOut;
        }

        // Envíos universales FX A / FX B por canal con tomas PRE FX / POST FX1 / POST FX2
        if (routing) {
          const chGain =
            status === 'record' ? this.recGainCached[t] : this.outGainCached[t];
          const preInsertPre = this.chPreInsertScratch[t];
          const postFx1Pre = this.chPostFx1Scratch[t];
          const postEqPre = this.chPostEqScratch[t];
          routing.emitIndexedSourceSignal(
            SOURCE_IDX_CH_BASE + t,
            postEqPre * chGain,
            postEqPre * chGain,
            'mono',
            postEqPre,
            preInsertPre,
            preInsertPre * chGain,
            postFx1Pre,
            postFx1Pre * chGain
          );
        }

        // LINE OUT individual (-20 dBV) por canal
        this.outLine[t][i] = channelBusOut;
        if (t === 0) l0Sq += channelBusOut * channelBusOut;
        else if (t === 1) l1Sq += channelBusOut * channelBusOut;
        else if (t === 2) l2Sq += channelBusOut * channelBusOut;
        else l3Sq += channelBusOut * channelBusOut;

        // Suma MONO para el bus MONITOR (combinación libre de botones TRACK 1–4)
        if (this.monitorTracks[t]) {
          monitorMonoSum += channelBusOut;
        }

        // Medidor LED pre-fader de entrada/reproducción del canal y medidor VU individual
        this.outInputMeters[t][i] =
          status === 'record'
            ? this.chPreOnlyScratch[t]
            : status === 'send'
            ? this.chPreOnlyScratch[t] + this.chRawTapeScratch[t]
            : this.chRawTapeScratch[t];
        this.outChannelVuFeed[t][i] = vuFeed;
        this.channelVuAccumulators[t].processSample(
          vuFeed,
          Math.abs(vuFeed) >= METER_CALIBRATION.digital0DbfsInternal
        );
      }

      // 6) Retornos FX A/B, Sección MASTER (inserts estéreo M1/M2) y MIXDOWN OUT (−20 dBV)
      let preMasterL = mixL;
      let preMasterR = mixR;
      if (routing) {
        const univBusOut = routing.processUniversalBusesAndReturnsSample();
        routing.compensateMainBusPair(mixL, mixR, this.mainPdcScratch);
        const printReturns = routing.shouldPrintReturnsToMixdown();
        preMasterL =
          this.mainPdcScratch.left +
          univBusOut.subgroupMasterL +
          (printReturns ? univBusOut.auxReturnL : 0);
        preMasterR =
          this.mainPdcScratch.right +
          univBusOut.subgroupMasterR +
          (printReturns ? univBusOut.auxReturnR : 0);
      }
      this.outPreMasterL[i] = preMasterL;
      this.outPreMasterR[i] = preMasterR;

      let masterL = preMasterL * this.masterGainCached;
      let masterR = preMasterR * this.masterGainCached;
      if (routing) {
        routing.processMasterChainSample(
          masterL,
          masterR,
          this.masterInsertScratch
        );
        masterL = this.masterInsertScratch.left;
        masterR = this.masterInsertScratch.right;
      }
      this.outMixL[i] = masterL;
      this.outMixR[i] = masterR;
      mixSqL += masterL * masterL;
      mixSqR += masterR * masterR;

      // 7) Sección de auriculares: MONITOR (pistas 1–4 en MONO) vs MIXDOWN (estéreo)
      const phonesRawL =
        this.monitorMode === 'monitor' ? monitorMonoSum : masterL;
      const phonesRawR =
        this.monitorMode === 'monitor' ? monitorMonoSum : masterR;
      const phL = phonesRawL * this.phonesGainCached;
      const phR = phonesRawR * this.phonesGainCached;
      this.outPhonesL[i] = phL;
      this.outPhonesR[i] = phR;
      phSqL += phL * phL;
      phSqR += phR * phR;
    }

    this.bounceHfCompActiveLastBlock = bounceActiveInBlock;
    const invN = 1 / Math.max(1, count);
    const inv0Vu = 1 / NOMINAL_0VU_INTERNAL;
    this.lastLineOutRms[0] = Math.sqrt(l0Sq * invN) * inv0Vu;
    this.lastLineOutRms[1] = Math.sqrt(l1Sq * invN) * inv0Vu;
    this.lastLineOutRms[2] = Math.sqrt(l2Sq * invN) * inv0Vu;
    this.lastLineOutRms[3] = Math.sqrt(l3Sq * invN) * inv0Vu;
    this.lastMixdownOutRms[0] = Math.sqrt(mixSqL * invN) * inv0Vu;
    this.lastMixdownOutRms[1] = Math.sqrt(mixSqR * invN) * inv0Vu;
    this.lastPhonesOutRms[0] = Math.sqrt(phSqL * invN) * inv0Vu;
    this.lastPhonesOutRms[1] = Math.sqrt(phSqR * invN) * inv0Vu;
    this.lastBlockIdleFastPath = false;
    if (
      idleEligible &&
      mixSqL === 0 &&
      mixSqR === 0 &&
      phSqL === 0 &&
      phSqR === 0 &&
      l0Sq === 0 &&
      l1Sq === 0 &&
      l2Sq === 0 &&
      l3Sq === 0
    ) {
      this.silentDecayFrames += count;
    } else {
      this.silentDecayFrames = 0;
    }

    return this.blockOutputScratch;
  }

  public getChannelVuLevel(channelIndex: number): number {
    if (channelIndex < 0 || channelIndex >= 4) return 0;
    return this.channelVuAccumulators[channelIndex].getVuLevel();
  }

  public isRecordInterlockFlashActive(): boolean {
    return this.powerOn && this.recordInterlockFlashSamples > 0;
  }

  public fillTelemetryData(target: CutecMr402TelemetryData): CutecMr402TelemetryData {
    this.transport.fillSnapshot(this.trSnapScratch);
    const tState = this.trSnapScratch.state;
    const powered = this.powerOn;

    for (let i = 0; i < 4; i++) {
      target.vuLevels[i] = powered ? this.channelVuAccumulators[i].getVuLevel() : 0;
      target.vuModes[i] = this.channelStatuses[i];
      target.lineOutLevels[i] = powered ? this.lastLineOutRms[i] : 0;
    }

    const recActive =
      powered &&
      (tState === 'RECORD' ||
        tState === 'RECORD_READY' ||
        tState === 'RECORD_PAUSE' ||
        (tState === 'PLAY' && this.remotePunchActive));
    const playActive =
      powered && (tState === 'PLAY' || tState === 'RECORD' || tState === 'STARTING' || tState === 'SETTLING');
    const pauseActive =
      powered && (tState === 'PAUSE' || tState === 'RECORD_PAUSE');

    target.recordLedActive = recActive;
    target.playLedActive = playActive;
    target.pauseLedActive = pauseActive;
    target.recordInterlockFlash = powered && this.recordInterlockFlashSamples > 0;
    target.memoryStopTriggered = powered && this.memoryStopTriggered;
    target.bounceHfCompensationActive = powered && this.bounceHfCompActiveLastBlock;
    target.mechanicalCounterDigits = formatCutecMechanicalCounter(
      this.trSnapScratch.positionMeters,
      this.trSnapScratch.zeroReferenceMeters
    );
    target.pitchFraction = this.trSnapScratch.pitchFraction;
    target.mixdownOutLevels[0] = powered ? this.lastMixdownOutRms[0] : 0;
    target.mixdownOutLevels[1] = powered ? this.lastMixdownOutRms[1] : 0;
    target.phonesOutLevels[0] = powered ? this.lastPhonesOutRms[0] : 0;
    target.phonesOutLevels[1] = powered ? this.lastPhonesOutRms[1] : 0;
    return target;
  }
}
