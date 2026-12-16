import { PROJECT_SAMPLE_RATE, scaleExpAlphaFrom48k } from '../../audio/AudioStandard';
import type { SparseTapeMedium, TapeDefect } from '../../cassette/Cassette';
import { applyTrackCrosstalk, PermalloyHeadStage } from '../../dsp/heads/HeadStage';
import type { PhysicalTapeHeadCoupler } from '../../dsp/heads/PhysicalTapeHeadCoupler';
import type { AutomationCurveEvaluator } from '../../session/CaseAutomation';
import {
  ChannelMeterAccumulator,
  StageMeterTelemetry,
  METER_CALIBRATION,
} from '../../dsp/metering/ChannelMeter';
import {
  DolbyBDecoder,
  DolbyBEncoder,
  FOSTEX_X15_DOLBY_B_CONFIG,
} from '../../dsp/noise-reduction/DolbyB';
import {
  DefectEvaluation,
  evaluateTapeDefectsAtPosition,
} from '../../dsp/noise/TapeDefectProcessor';
import { BaxandallEq144 } from '../../dsp/equalizers/BaxandallEq144';
import type { ChannelEqualizer } from '../../dsp/equalizers/ChannelEqualizer';
import { EqClarion5500 } from '../../dsp/equalizers/EqClarion5500';
import { EqFostex250 } from '../../dsp/equalizers/EqFostex250';
import { EqFostexX15 } from '../../dsp/equalizers/EqFostexX15';
import { EqNoneBypass } from '../../dsp/equalizers/EqNoneBypass';
import { EqYamahaMm30 } from '../../dsp/equalizers/EqYamahaMm30';
import { ParametricEq244 } from '../../dsp/equalizers/ParametricEq244';
import { ParametricEq246 } from '../../dsp/equalizers/ParametricEq246';
import { PreampFostexX15 } from '../../dsp/preamps/PreampFostexX15';
import { NOMINAL_0VU_INTERNAL } from '../../dsp/preamps/TascamPreamp';
import { MagneticTapeStage } from '../../dsp/tape/MagneticTapeStage';
import type { TapeFormulationId } from '../../dsp/tape/TapeProfiles';
import type { TransportEngine } from '../../engine/TransportEngine';
import { resolveEqualizerModuleConfig } from '../HardwareModuleCatalog';
import type { EqualizerHardwareConfig } from '../MachineHardwareConfig';
import { MixerChannel } from '../../mixer/Channel';
import {
  SOURCE_IDX_CH_BASE,
  SOURCE_IDX_TAPE_BASE,
  UniversalRoutingEngine,
} from '../../routing/UniversalRoutingEngine';
import type { StereoSamplePair } from '../../dsp/effects/UniversalProcessorCatalog';
import type { ChannelMixerState, TransportSnapshot } from '../../session/Session';
import { createDefaultFostexX15SystemSessionExtension } from '../../session/MachineSessionExtensions';
import {
  FOSTEX_X15_CONFIG,
  FOSTEX_X15_HARDWARE_CONFIG,
} from './FostexX15Config';
import { detectFostexX15PingPongFeedback } from './FostexX15Routing';
import type {
  FostexX15SystemSessionExtension,
  FostexX15TelemetryData,
  X15InputSelect,
  X15RecAssign,
} from './FostexX15Types';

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

function gainFromLinearFader(level01: number): number {
  const c = Math.max(0, Math.min(1, Number.isFinite(level01) ? level01 : 0));
  if (c <= 0.005) return 0;
  return Math.pow(c / 0.7, 1.65);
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

export interface FostexX15BlockInput {
  extInA: Float32Array | null;
  extInB: Float32Array | null;
  routingEngine?: UniversalRoutingEngine;
  phonesLevel01?: number;
}

export interface FostexX15BlockOutput {
  lineOutL: Float32Array;
  lineOutR: Float32Array;
  preMasterOutL: Float32Array;
  preMasterOutR: Float32Array;
  phonesL: Float32Array;
  phonesR: Float32Array;
  /** Salidas TAPE OUT 1–4 tomadas ANTES de los controles MONMIX (post-Dolby B) */
  tapeOut: readonly [Float32Array, Float32Array, Float32Array, Float32Array];
  channelMeters: readonly [Float32Array, Float32Array];
  channelClip: readonly [Uint8Array, Uint8Array];
  trackMeters: readonly [Float32Array, Float32Array, Float32Array, Float32Array];
  recordMeters: readonly [Float32Array, Float32Array, Float32Array, Float32Array];
  activeRecTracks: readonly [boolean, boolean, boolean, boolean];
}

const MAX_X15_SCRATCH = 4096;

/**
 * Núcleo completo del **Fostex X-15 Multitracker (1983)**.
 *
 * Arquitectura hardware diferenciada:
 *  - 2 canales de entrada (A y B) con selector MIC / LINE / REMIX, EQ 2 bandas (BASS 100 Hz ±12 dB,
 *    TREBLE 10 kHz ±12 dB), fader vertical, medidor de picos (-20 a +6 dB) y selector REC TRACK:
 *      Canal A -> SAFE | 1 | 3
 *      Canal B -> SAFE | 2 | 4
 *  - Máximo 2 pistas grabando simultáneamente.
 *  - 2 cabezales (sin simul-sync): 1 cabezal combinado REC/PLAY de 4 pistas de permalloy
 *    y 1 cabezal de borrado de ferrita de 4 pistas; 1 motor DC con gobernador a 1⅞ ips ±1 %,
 *    Pitch ±15 %, Wow & Flutter ±0,10 % pico ponderado IEC/ANSI, cinta CrO₂ 70 µs (3180/70 µs).
 *  - 2 codificadores Dolby B (Sanyo LA2730) asignados por canales A/B en grabación y
 *    4 decodificadores Dolby B independientes en reproducción.
 *  - Salidas TAPE OUT 1–4 tomadas ANTES de los 4 controles MONMIX (GAIN + PAN).
 *  - Mezclador de monitorización 4×2 (MONMIX) hacia buses REMIX A/B, permitiendo ping-pong real
 *    e incluyendo la realimentación real advertida en el manual cuando el GAIN MONMIX de la
 *    pista destino permanece abierto.
 *
 * Cero asignaciones en el bucle muestra a muestra.
 */
export class FostexX15System {
  public readonly sampleRate: number;
  public readonly tape: SparseTapeMedium;
  public readonly transport: TransportEngine;

  public readonly channels: [MixerChannel, MixerChannel];
  private readonly channelInputs: [X15InputSelect, X15InputSelect] = ['off', 'off'];
  private readonly channelRecAssign: [X15RecAssign, X15RecAssign] = ['safe', 'safe'];
  private readonly monmixGains: [number, number, number, number] = [0.7, 0.7, 0.7, 0.7];
  private readonly monmixPans: [number, number, number, number] = [-0.6, 0.6, -0.35, 0.35];
  private readonly smoothedMonmixGains: [number, number, number, number] = [0.7, 0.7, 0.7, 0.7];
  private readonly smoothedMonmixPans: [number, number, number, number] = [-0.6, 0.6, -0.35, 0.35];
  private phonesLevel = 0.7;
  private smoothedPhonesLevel = 0.7;
  private dolbyBEnabled = true;
  private pitchFraction = 0;

  // Dolby B (Sanyo LA2730): 2 encoders (Canal A y Canal B) + 4 decoders independientes
  private readonly dolbyEncoders: [DolbyBEncoder, DolbyBEncoder];
  private readonly dolbyDecoders: [DolbyBDecoder, DolbyBDecoder, DolbyBDecoder, DolbyBDecoder];
  private readonly tapeStages: [MagneticTapeStage, MagneticTapeStage, MagneticTapeStage, MagneticTapeStage];
  private readonly headStages: [PermalloyHeadStage, PermalloyHeadStage, PermalloyHeadStage, PermalloyHeadStage];
  private readonly channelLedMeters: [ChannelMeterAccumulator, ChannelMeterAccumulator];

  // 4 ecualizadores intercambiables opcionales en la sección de salida MONMIX (desactivados por defecto)
  private readonly outputTrackEqBypass = new EqNoneBypass();
  private readonly outputTrackEqs: [
    ChannelEqualizer,
    ChannelEqualizer,
    ChannelEqualizer,
    ChannelEqualizer,
  ];
  private readonly outputTrackEqCaches: [
    Map<string, ChannelEqualizer>,
    Map<string, ChannelEqualizer>,
    Map<string, ChannelEqualizer>,
    Map<string, ChannelEqualizer>,
  ] = [new Map(), new Map(), new Map(), new Map()];
  private readonly outputTrackEqActiveKeys: [string, string, string, string] = [
    'none',
    'none',
    'none',
    'none',
  ];
  private readonly outputTrackEqEnabled: [boolean, boolean, boolean, boolean] = [
    false,
    false,
    false,
    false,
  ];

  private readonly crosstalkLinear: number;
  private readonly eraseResidualLinear: number;
  private readonly eraseToRecGapMeters: number;

  private formulationId: TapeFormulationId = 'tdk-sa';
  private machineBias = 0.5;
  private coercivityRetention = 1.0;
  private defects: readonly TapeDefect[] = [];
  private lastAppliedSpeedRatio = 0.5;

  // Registros de estado 0-allocation
  private readonly rawReadBuf: [number, number, number, number] = [0, 0, 0, 0];
  private readonly crosstalkBuf: [number, number, number, number] = [0, 0, 0, 0];
  private readonly postDolbyTapeOut: [number, number, number, number] = [0, 0, 0, 0];
  private readonly prevMonmixFeed: [number, number, number, number] = [0, 0, 0, 0];
  private readonly lastWrittenIdx: [number, number, number, number] = [-1, -1, -1, -1];
  private readonly lastErasedIdx: [number, number, number, number] = [-1, -1, -1, -1];
  private readonly lastWrittenFlux: [number, number, number, number] = [0, 0, 0, 0];
  private readonly lastBaseFlux: [number, number, number, number] = [0, 0, 0, 0];
  private recordCompensationSamples = 0;
  private readonly recordMinWriteSampleIdx: [number, number, number, number] = [-1, -1, -1, -1];
  private readonly trackRecActive: [boolean, boolean, boolean, boolean] = [false, false, false, false];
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
  private readonly meterSnapScratch: [StageMeterTelemetry, StageMeterTelemetry] = [
    { instant: 0, vu: 0, peak: 0, clip: false },
    { instant: 0, vu: 0, peak: 0, clip: false },
  ];
  private readonly mainPdcScratch: StereoSamplePair = { left: 0, right: 0 };
  private readonly masterInsertScratch: StereoSamplePair = { left: 0, right: 0 };

  // Buffers de salida pre-asignados para bloques <= MAX_X15_SCRATCH
  private readonly outLineOutL = new Float32Array(MAX_X15_SCRATCH);
  private readonly outLineOutR = new Float32Array(MAX_X15_SCRATCH);
  private readonly outPreMasterL = new Float32Array(MAX_X15_SCRATCH);
  private readonly outPreMasterR = new Float32Array(MAX_X15_SCRATCH);
  private readonly outPhonesL = new Float32Array(MAX_X15_SCRATCH);
  private readonly outPhonesR = new Float32Array(MAX_X15_SCRATCH);
  private readonly outTapeOut: [Float32Array, Float32Array, Float32Array, Float32Array] = [
    new Float32Array(MAX_X15_SCRATCH),
    new Float32Array(MAX_X15_SCRATCH),
    new Float32Array(MAX_X15_SCRATCH),
    new Float32Array(MAX_X15_SCRATCH),
  ];
  private readonly outChannelMeters: [Float32Array, Float32Array] = [
    new Float32Array(MAX_X15_SCRATCH),
    new Float32Array(MAX_X15_SCRATCH),
  ];
  private readonly outChannelClip: [Uint8Array, Uint8Array] = [
    new Uint8Array(MAX_X15_SCRATCH),
    new Uint8Array(MAX_X15_SCRATCH),
  ];
  private readonly outTrackMeters: [Float32Array, Float32Array, Float32Array, Float32Array] = [
    new Float32Array(MAX_X15_SCRATCH),
    new Float32Array(MAX_X15_SCRATCH),
    new Float32Array(MAX_X15_SCRATCH),
    new Float32Array(MAX_X15_SCRATCH),
  ];
  private readonly outRecordMeters: [Float32Array, Float32Array, Float32Array, Float32Array] = [
    new Float32Array(MAX_X15_SCRATCH),
    new Float32Array(MAX_X15_SCRATCH),
    new Float32Array(MAX_X15_SCRATCH),
    new Float32Array(MAX_X15_SCRATCH),
  ];

  private extensionState: FostexX15SystemSessionExtension =
    createDefaultFostexX15SystemSessionExtension();
  private headCoupler: PhysicalTapeHeadCoupler | null = null;
  private primaryWriteProtected = false;
  private automationEvaluator: AutomationCurveEvaluator | null = null;
  private silentDecayFrames = 0;
  private lastBlockIdleFastPath = false;

  public wasIdleFastPath(): boolean {
    return this.lastBlockIdleFastPath;
  }

  public setHeadCoupler(coupler: PhysicalTapeHeadCoupler | null): void {
    this.headCoupler = coupler;
    this.silentDecayFrames = 0;
  }

  public setPrimaryWriteProtected(protectedFlag: boolean): void {
    this.primaryWriteProtected = Boolean(protectedFlag);
    this.silentDecayFrames = 0;
  }

  public setAutomationEvaluator(evaluator: AutomationCurveEvaluator | null): void {
    this.automationEvaluator = evaluator;
    this.silentDecayFrames = 0;
  }

  public setAutomationChannelScalars(
    channelIdx: number,
    fader?: number,
    eqLowGainDb?: number,
    eqHighGainDb?: number
  ): void {
    if (channelIdx < 0 || channelIdx >= 2) return;
    this.channels[channelIdx].setAutomationScalars(
      fader,
      undefined,
      undefined,
      undefined,
      eqLowGainDb,
      eqHighGainDb
    );
  }

  public setAutomationExtendedChannelScalar(
    channelIdx: number,
    paramCode: number,
    value: number
  ): void {
    if (channelIdx < 0 || channelIdx >= 2 || !Number.isFinite(value)) return;
    if (paramCode === 2) {
      if (this.channelInputs[channelIdx] === 'line') return;
      const clamped = Math.max(0, Math.min(40, value));
      this.channels[channelIdx].setAutomationExtendedScalar(2, clamped);
    } else if (paramCode === 8 || paramCode === 9) {
      this.channels[channelIdx].setAutomationExtendedScalar(paramCode, value);
    }
  }

  public setAutomationMonmix(trackIdx: number, isPan: boolean, value: number): void {
    if (trackIdx < 0 || trackIdx >= 4 || !Number.isFinite(value)) return;
    if (isPan) {
      this.monmixPans[trackIdx] = Math.max(-1, Math.min(1, value));
    } else {
      this.monmixGains[trackIdx] = Math.max(0, Math.min(1, value));
    }
  }

  private readonly smooth15Coeff: number;

  constructor(options: {
    sampleRate?: number;
    tapeMedium: SparseTapeMedium;
    transport: TransportEngine;
  }) {
    this.sampleRate = options.sampleRate ?? PROJECT_SAMPLE_RATE;
    this.smooth15Coeff = scaleExpAlphaFrom48k(0.015, this.sampleRate);
    this.tape = options.tapeMedium;
    this.transport = options.transport;

    const makeChannelState = (idx: 0 | 1): ChannelMixerState => ({
      id: (idx + 1) as 1 | 2,
      preampModelId: 'fostex-x15',
      eqModelId: 'fostex-x15',
      inputSelect: 'off',
      monitorEnabled: false,
      monitorSource: 'channel',
      monitorLevel: 0,
      trimDb: 0,
      eqLowMidFreqHz: 100,
      eqLowMidGainDb: 0,
      eqMidHighFreqHz: 10000,
      eqMidHighGainDb: 0,
      auxMode: 'off',
      auxGain: 0,
      auxPan: 0,
      fader: 0.7,
      pan: idx === 0 ? -1 : 1,
      busLAssign: 'off',
      busRAssign: 'off',
      busAssignGroup: 'off',
      directOutToRecordIn: false,
      recArmed: false,
      tapeCueGain: 0,
      tapeCuePan: 0,
      audioInputDeviceId: undefined,
      audioInputChannel: (idx + 1) as 1 | 2,
    });

    this.channels = [
      new MixerChannel(this.sampleRate, makeChannelState(0), {
        machineId: 'fostex-x15',
        preamp: FOSTEX_X15_HARDWARE_CONFIG.preamp,
        equalizer: FOSTEX_X15_HARDWARE_CONFIG.equalizer,
        auxFormat: 'stereo',
      }),
      new MixerChannel(this.sampleRate, makeChannelState(1), {
        machineId: 'fostex-x15',
        preamp: FOSTEX_X15_HARDWARE_CONFIG.preamp,
        equalizer: FOSTEX_X15_HARDWARE_CONFIG.equalizer,
        auxFormat: 'stereo',
      }),
    ];

    this.dolbyEncoders = [
      new DolbyBEncoder(this.sampleRate, FOSTEX_X15_DOLBY_B_CONFIG),
      new DolbyBEncoder(this.sampleRate, FOSTEX_X15_DOLBY_B_CONFIG),
    ];
    this.dolbyDecoders = [
      new DolbyBDecoder(this.sampleRate, FOSTEX_X15_DOLBY_B_CONFIG),
      new DolbyBDecoder(this.sampleRate, FOSTEX_X15_DOLBY_B_CONFIG),
      new DolbyBDecoder(this.sampleRate, FOSTEX_X15_DOLBY_B_CONFIG),
      new DolbyBDecoder(this.sampleRate, FOSTEX_X15_DOLBY_B_CONFIG),
    ];

    this.tapeStages = [
      new MagneticTapeStage(this.sampleRate, FOSTEX_X15_CONFIG.tapeStage, 0),
      new MagneticTapeStage(this.sampleRate, FOSTEX_X15_CONFIG.tapeStage, 1),
      new MagneticTapeStage(this.sampleRate, FOSTEX_X15_CONFIG.tapeStage, 2),
      new MagneticTapeStage(this.sampleRate, FOSTEX_X15_CONFIG.tapeStage, 3),
    ];
    for (let t = 0; t < 4; t++) {
      this.tapeStages[t].configure('tdk-sa', 0.5, 1.0, 70);
      // En MagneticTapeStage, 0.5 representa velocidad lenta 1⅞ ips respecto a 3¾ ips
      this.tapeStages[t].setTapeSpeedRatio(0.5);
    }

    const headParams = {
      nominalSpeedMetersPerSec: FOSTEX_X15_CONFIG.tapeSpeed.nominalSpeedMetersPerSec,
      effectiveGapMeters:
        FOSTEX_X15_CONFIG.heads.effectiveGapMeters.value ??
        FOSTEX_X15_CONFIG.heads.prototypeGapMeters?.value,
      headBumpFreqHz: FOSTEX_X15_CONFIG.heads.headBumpFreqHz?.value,
      headBumpGainDb: FOSTEX_X15_CONFIG.heads.headBumpGainDb?.value,
      nominalAzimuthLossDb: FOSTEX_X15_CONFIG.heads.nominalAzimuthLossDb?.value,
      azimuthSensitivityScale: FOSTEX_X15_CONFIG.heads.azimuthSensitivityScale?.value,
    };
    this.headStages = [
      new PermalloyHeadStage(this.sampleRate, headParams),
      new PermalloyHeadStage(this.sampleRate, headParams),
      new PermalloyHeadStage(this.sampleRate, headParams),
      new PermalloyHeadStage(this.sampleRate, headParams),
    ];

    this.channelLedMeters = [
      new ChannelMeterAccumulator(this.sampleRate),
      new ChannelMeterAccumulator(this.sampleRate),
    ];

    this.outputTrackEqs = [
      this.outputTrackEqBypass,
      this.outputTrackEqBypass,
      this.outputTrackEqBypass,
      this.outputTrackEqBypass,
    ];
    for (let t = 0; t < 4; t++) {
      this.outputTrackEqCaches[t].set('none', this.outputTrackEqBypass);
    }

    // FOSTEX_X15_CONFIG.heads.crosstalkFloorDb es -40 dB (VERIFIED)
    this.crosstalkLinear = Math.pow(
      10,
      -Math.abs(FOSTEX_X15_CONFIG.heads.crosstalkFloorDb.value) / 20
    );
    // Supresión de borrado documentada: 70 dB @ 1 kHz (VERIFIED)
    this.eraseResidualLinear = Math.pow(
      10,
      -Math.abs(FOSTEX_X15_CONFIG.eraseAt1kHzDb.value) / 20
    );
    this.eraseToRecGapMeters = FOSTEX_X15_CONFIG.heads.eraseToRecGapMeters.value;

    this.applySessionExtension(this.extensionState, true);
  }

  public setCassetteProfile(
    formulationId: TapeFormulationId,
    biasOffset = 0.5,
    coercivityRetention = 1.0,
    defects: readonly TapeDefect[] = [],
    calibrationTrimDb = 0
  ): void {
    this.formulationId = formulationId;
    this.machineBias = biasOffset;
    this.coercivityRetention = Math.max(
      0.25,
      Math.min(1.0, Number.isFinite(coercivityRetention) ? coercivityRetention : 1.0)
    );
    this.defects = defects;
    for (let t = 0; t < 4; t++) {
      this.tapeStages[t].configure(
        this.formulationId,
        this.machineBias,
        this.coercivityRetention,
        70,
        calibrationTrimDb
      );
    }
    this.silentDecayFrames = 0;
  }

  public setTapeAgingRetentionFactor(factor: number): void {
    const clamped = Math.max(0.25, Math.min(1.0, Number.isFinite(factor) ? factor : 1.0));
    this.coercivityRetention = clamped;
    for (let t = 0; t < 4; t++) {
      this.tapeStages[t].setTapeAgingRetentionFactor(clamped);
    }
    this.silentDecayFrames = 0;
  }

  public setPhonesLevel(level01: number): void {
    this.phonesLevel = Math.max(0, Math.min(1, Number.isFinite(level01) ? level01 : 0.7));
    this.silentDecayFrames = 0;
  }

  public reset(): void {
    this.channels[0].reset();
    this.channels[1].reset();
    this.dolbyEncoders[0].reset();
    this.dolbyEncoders[1].reset();
    for (let t = 0; t < 4; t++) {
      this.dolbyDecoders[t].reset();
      this.tapeStages[t].reset();
      this.headStages[t].reset();
      this.lastWrittenIdx[t] = -1;
      this.lastErasedIdx[t] = -1;
      this.lastWrittenFlux[t] = 0;
      this.lastBaseFlux[t] = 0;
      this.prevMonmixFeed[t] = 0;
      this.postDolbyTapeOut[t] = 0;
    }
    this.channelLedMeters[0].reset();
    this.channelLedMeters[1].reset();
    for (let t = 0; t < 4; t++) {
      this.outputTrackEqs[t].reset();
    }
    this.silentDecayFrames = 0;
    this.lastBlockIdleFastPath = false;
  }

  private createOutputEqInstance(eqConfig: EqualizerHardwareConfig): ChannelEqualizer {
    if (eqConfig.topology === 'none') return this.outputTrackEqBypass;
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

  public applyChannelMixerStates(
    chStates: readonly ChannelMixerState[],
    immediate = false
  ): void {
    for (let idx = 0; idx < 2; idx++) {
      const ch = chStates[idx];
      if (!ch) continue;
      const current = this.channels[idx].getState();
      const inputMode = this.channelInputs[idx];
      const mappedSelect =
        inputMode === 'off' ? 'off' : inputMode === 'remix' ? 'tape' : 'mic-line';
      const mappedTrim = inputMode === 'line' ? 0 : ch.trimDb;
      this.channels[idx].applyState(
        {
          ...current,
          ...ch,
          id: (idx + 1) as 1 | 2,
          inputSelect: mappedSelect,
          trimDb: mappedTrim,
        },
        immediate
      );
      if (this.channels[idx].preamp instanceof PreampFostexX15) {
        (this.channels[idx].preamp as PreampFostexX15).setInputMode(inputMode, immediate);
      }
    }
    this.silentDecayFrames = 0;
  }

  public applySessionExtension(
    ext: FostexX15SystemSessionExtension,
    immediate = false
  ): void {
    this.silentDecayFrames = 0;
    this.extensionState = {
      ...ext,
      channels: [{ ...ext.channels[0] }, { ...ext.channels[1] }],
      monmix: [
        { ...ext.monmix[0] },
        { ...ext.monmix[1] },
        { ...ext.monmix[2] },
        { ...ext.monmix[3] },
      ],
    };

    const nextDolby = ext.dolbyBEnabled !== false;
    if (nextDolby !== this.dolbyBEnabled) {
      this.dolbyEncoders[0].reset();
      this.dolbyEncoders[1].reset();
      for (let t = 0; t < 4; t++) this.dolbyDecoders[t].reset();
    }
    this.dolbyBEnabled = nextDolby;
    this.phonesLevel = Math.max(0, Math.min(1, Number.isFinite(ext.phonesLevel) ? ext.phonesLevel : 0.7));
    this.pitchFraction = Math.max(
      -0.15,
      Math.min(0.15, Number.isFinite(ext.pitchFraction) ? ext.pitchFraction : 0)
    );

    for (let idx = 0; idx < 2; idx++) {
      const ch = ext.channels[idx];
      this.channelInputs[idx] = ch.inputSelect;
      if (idx === 0) {
        this.channelRecAssign[0] =
          ch.recAssign === 1 || ch.recAssign === 3 ? ch.recAssign : 'safe';
      } else {
        this.channelRecAssign[1] =
          ch.recAssign === 2 || ch.recAssign === 4 ? ch.recAssign : 'safe';
      }

      const prevState = this.channels[idx].getState();
      const mappedSelect =
        ch.inputSelect === 'off' ? 'off' : ch.inputSelect === 'remix' ? 'tape' : 'mic-line';
      const mappedTrim =
        ch.inputSelect === 'line'
          ? 0
          : Math.max(0, Math.min(40, Number.isFinite(ch.trimDb) ? ch.trimDb : 30));

      this.channels[idx].applyState(
        {
          ...prevState,
          id: (idx + 1) as 1 | 2,
          preampModelId: ch.preampModelId ?? 'fostex-x15',
          eqModelId: ch.eqModelId ?? 'fostex-x15',
          inputSelect: mappedSelect,
          trimDb: mappedTrim,
          eqLowMidFreqHz: ch.eqLowMidFreqHz ?? 100,
          eqLowMidGainDb: Math.max(-15, Math.min(15, ch.bassDb)),
          eqMidHighFreqHz: ch.eqMidHighFreqHz ?? 10000,
          eqMidHighGainDb: Math.max(-15, Math.min(15, ch.trebleDb)),
          eqHighFreqHz: ch.eqHighFreqHz,
          eqHighGainDb: ch.eqHighGainDb,
          fader: Math.max(0, Math.min(1, ch.fader)),
          pan: idx === 0 ? -1 : 1,
          busLAssign:
            idx === 0 && (this.channelRecAssign[0] === 1 || this.channelRecAssign[0] === 3)
              ? this.channelRecAssign[0]
              : 'off',
          busRAssign:
            idx === 1 && (this.channelRecAssign[1] === 2 || this.channelRecAssign[1] === 4)
              ? this.channelRecAssign[1]
              : 'off',
          recArmed: this.channelRecAssign[idx] !== 'safe',
        },
        immediate
      );

      if (this.channels[idx].preamp instanceof PreampFostexX15) {
        (this.channels[idx].preamp as PreampFostexX15).setInputMode(ch.inputSelect, immediate);
      }
    }

    for (let t = 0; t < 4; t++) {
      const m = ext.monmix[t];
      this.monmixGains[t] = Math.max(0, Math.min(1, m?.gain ?? 0.7));
      this.monmixPans[t] = Math.max(-1, Math.min(1, m?.pan ?? 0));
      if (immediate) {
        this.smoothedMonmixGains[t] = this.monmixGains[t];
        this.smoothedMonmixPans[t] = this.monmixPans[t];
      }

      const rawEqId = m?.eqModelId;
      const isOff = !rawEqId || rawEqId === 'none' || rawEqId === 'cutec-mr402';
      const targetKey = isOff ? 'none' : rawEqId;
      let eqSwapped = false;
      if (targetKey !== this.outputTrackEqActiveKeys[t]) {
        if (isOff) {
          this.outputTrackEqs[t] = this.outputTrackEqBypass;
          this.outputTrackEqActiveKeys[t] = 'none';
          this.outputTrackEqEnabled[t] = false;
        } else {
          let inst = this.outputTrackEqCaches[t].get(targetKey);
          if (!inst) {
            const resolved = resolveEqualizerModuleConfig(targetKey);
            inst = this.createOutputEqInstance(resolved.config);
            this.outputTrackEqCaches[t].set(targetKey, inst);
          }
          if (inst !== this.outputTrackEqs[t]) {
            inst.reset();
            this.outputTrackEqs[t] = inst;
          }
          this.outputTrackEqActiveKeys[t] = targetKey;
          this.outputTrackEqEnabled[t] = this.outputTrackEqs[t].topology !== 'none';
        }
        eqSwapped = true;
      }

      if (this.outputTrackEqEnabled[t]) {
        const extra =
          m?.eqHighGainDb !== undefined || m?.eqHighFreqHz !== undefined
            ? { highShelfGainDb: m.eqHighGainDb, highShelfFreqHz: m.eqHighFreqHz }
            : undefined;
        this.outputTrackEqs[t].update(
          m?.eqLowMidFreqHz ?? 250,
          Math.max(-15, Math.min(15, m?.eqLowMidGainDb ?? 0)),
          m?.eqMidHighFreqHz ?? 3000,
          Math.max(-15, Math.min(15, m?.eqMidHighGainDb ?? 0)),
          immediate || eqSwapped,
          extra
        );
      }
    }
    if (immediate) {
      this.smoothedPhonesLevel = this.phonesLevel;
    }
  }

  public getSessionExtension(): FostexX15SystemSessionExtension {
    return this.extensionState;
  }

  public getChannelInputSelect(channelIndex: number): X15InputSelect {
    return this.channelInputs[channelIndex] ?? 'off';
  }

  public getActivePlaybackMonitorDelaySamples(
    routing: UniversalRoutingEngine,
    mainBusAndMasterDelaySamples: number
  ): number {
    let maxTapeChInsert = 0;
    for (let chIdx = 0; chIdx < 2; chIdx++) {
      if (this.channelInputs[chIdx] !== 'remix') continue;
      if (this.channels[chIdx]?.getState().mute) continue;
      const chLat = routing.getChannelInsertLatencySamples(chIdx + 1, 'all');
      if (chLat > maxTapeChInsert) {
        maxTapeChInsert = chLat;
      }
    }

    let maxTapePbInsert = 0;
    for (let trk = 1; trk <= 4; trk++) {
      const pbLat = routing.getTapePlaybackInsertLatencySamples(trk);
      if (pbLat > maxTapePbInsert) {
        maxTapePbInsert = pbLat;
      }
    }

    return mainBusAndMasterDelaySamples + maxTapeChInsert + maxTapePbInsert;
  }

  public fillTelemetryData(target: FostexX15TelemetryData): FostexX15TelemetryData {
    this.channelLedMeters[0].fillSnapshot(this.meterSnapScratch[0]);
    this.channelLedMeters[1].fillSnapshot(this.meterSnapScratch[1]);

    target.channelMeters[0] = { ...this.meterSnapScratch[0] };
    target.channelMeters[1] = { ...this.meterSnapScratch[1] };

    // Escala a barra LED -20..+6 dB (0 VU = 1.0, +6 dB = 2.0)
    target.channelLedLevels[0] = Math.max(
      0,
      Math.min(1, this.meterSnapScratch[0].vu / 2.0)
    );
    target.channelLedLevels[1] = Math.max(
      0,
      Math.min(1, this.meterSnapScratch[1].vu / 2.0)
    );
    target.channelLedPeaks[0] = Math.max(
      0,
      Math.min(1, this.meterSnapScratch[0].peak / 2.0)
    );
    target.channelLedPeaks[1] = Math.max(
      0,
      Math.min(1, this.meterSnapScratch[1].peak / 2.0)
    );

    const fb = detectFostexX15PingPongFeedback(this.extensionState);
    target.feedbackLoopActive = fb.active;
    target.feedbackTracks[0] = fb.tracks[0];
    target.feedbackTracks[1] = fb.tracks[1];
    target.feedbackTracks[2] = fb.tracks[2];
    target.feedbackTracks[3] = fb.tracks[3];
    return target;
  }

  public setRecordCompensationSamples(samples: number): void {
    this.recordCompensationSamples =
      typeof samples === 'number' && Number.isFinite(samples) && samples > 0
        ? Math.round(samples)
        : 0;
  }

  public processBlock(
    input: FostexX15BlockInput,
    frameCount: number
  ): FostexX15BlockOutput {
    const count = Math.min(MAX_X15_SCRATCH, frameCount);
    const dtPerSample = 1 / this.sampleRate;
    const nominalSpeed = FOSTEX_X15_CONFIG.tapeSpeed.nominalSpeedMetersPerSec;
    const samplesPerMeter = this.sampleRate / nominalSpeed;
    const routing = input.routingEngine;

    let targetPhonesLevel =
      input.phonesLevel01 !== undefined
        ? Math.max(0, Math.min(1, input.phonesLevel01))
        : this.phonesLevel;

    const pitchSpeedRatio = Math.max(0.425, Math.min(0.65, 0.5 * (1 + this.pitchFraction)));
    if (Math.abs(pitchSpeedRatio - this.lastAppliedSpeedRatio) > 1e-4) {
      this.lastAppliedSpeedRatio = pitchSpeedRatio;
      for (let t = 0; t < 4; t++) {
        this.tapeStages[t].setTapeSpeedRatio(pitchSpeedRatio);
      }
    }

    const recTrackA =
      this.channelInputs[0] !== 'off' &&
      (this.channelRecAssign[0] === 1 || this.channelRecAssign[0] === 3)
        ? this.channelRecAssign[0]
        : null;
    const recTrackB =
      this.channelInputs[1] !== 'off' &&
      (this.channelRecAssign[1] === 2 || this.channelRecAssign[1] === 4)
        ? this.channelRecAssign[1]
        : null;

    this.trackRecActive[0] = recTrackA === 1;
    this.trackRecActive[1] = recTrackB === 2;
    this.trackRecActive[2] = recTrackA === 3;
    this.trackRecActive[3] = recTrackB === 4;

    const fbStatus = detectFostexX15PingPongFeedback(this.extensionState);

    this.transport.fillSnapshot(this.trSnapScratch);
    let monmixSettled = this.smoothedPhonesLevel === targetPhonesLevel;
    if (monmixSettled) {
      for (let t = 0; t < 4; t++) {
        if (
          this.smoothedMonmixGains[t] !== this.monmixGains[t] ||
          this.smoothedMonmixPans[t] !== this.monmixPans[t] ||
          Math.abs(this.prevMonmixFeed[t]) > 1e-12 ||
          Math.abs(this.postDolbyTapeOut[t]) > 1e-12
        ) {
          monmixSettled = false;
          break;
        }
      }
    }
    const idleEligible =
      count > 0 &&
      this.trSnapScratch.state === 'STOP' &&
      this.trSnapScratch.headEngagement <= 1e-4 &&
      Math.abs(this.trSnapScratch.linearVelocityMetersPerSec) <= 1e-7 &&
      isAudioBufferSilent(input.extInA, count) &&
      isAudioBufferSilent(input.extInB, count) &&
      !this.automationEvaluator?.hasActiveLanes() &&
      !routing?.hasPendingActivity() &&
      monmixSettled &&
      this.channels[0].isSettled() &&
      this.channels[1].isSettled() &&
      this.channelLedMeters[0].isSettled() &&
      this.channelLedMeters[1].isSettled();

    if (idleEligible && this.silentDecayFrames >= 512) {
      this.outLineOutL.fill(0, 0, count);
      this.outLineOutR.fill(0, 0, count);
      this.outPreMasterL.fill(0, 0, count);
      this.outPreMasterR.fill(0, 0, count);
      this.outPhonesL.fill(0, 0, count);
      this.outPhonesR.fill(0, 0, count);
      this.outChannelMeters[0].fill(0, 0, count);
      this.outChannelMeters[1].fill(0, 0, count);
      this.outChannelClip[0].fill(0, 0, count);
      this.outChannelClip[1].fill(0, 0, count);
      for (let t = 0; t < 4; t++) {
        this.outTapeOut[t].fill(0, 0, count);
        this.outTrackMeters[t].fill(0, 0, count);
        this.outRecordMeters[t].fill(0, 0, count);
        this.lastWrittenIdx[t] = -1;
        this.lastErasedIdx[t] = -1;
        this.recordMinWriteSampleIdx[t] = -1;
        this.lastBaseFlux[t] = 0;
        this.prevMonmixFeed[t] = 0;
        this.postDolbyTapeOut[t] = 0;
      }
      this.lastBlockIdleFastPath = true;
      return {
        lineOutL: this.outLineOutL,
        lineOutR: this.outLineOutR,
        preMasterOutL: this.outPreMasterL,
        preMasterOutR: this.outPreMasterR,
        phonesL: this.outPhonesL,
        phonesR: this.outPhonesR,
        tapeOut: this.outTapeOut,
        channelMeters: this.outChannelMeters,
        channelClip: this.outChannelClip,
        trackMeters: this.outTrackMeters,
        recordMeters: this.outRecordMeters,
        activeRecTracks: this.trackRecActive,
      };
    }

    let anyNonSilentOut = false;

    for (let n = 0; n < count; n++) {
      routing?.beginSampleFrame();

      this.transport.stepMotionSample(dtPerSample, this.trSnapScratch);
      const tState = this.trSnapScratch.state;
      const posMeters = this.trSnapScratch.positionMeters;
      const absVel = Math.abs(this.trSnapScratch.linearVelocityMetersPerSec);
      const headEngagement = this.trSnapScratch.headEngagement;
      const tapeSamplePos = posMeters * samplesPerMeter;

      const isMovingAudio =
        tState === 'PLAY' ||
        tState === 'RECORD' ||
        tState === 'STARTING' ||
        tState === 'SETTLING' ||
        tState === 'DECELERATING' ||
        tState === 'BRAKING';
      const isRecording = tState === 'RECORD' && headEngagement >= 0.85;
      const isShuttle =
        tState === 'FAST_FORWARD' || tState === 'REWIND' || tState === 'ZERO_RETURN';

      // 1. Calcular mezcla MONMIX de las 4 pistas (con suavizado sin zipper noise y retardo de 1 muestra para ping-pong)
      let remixBusA = 0;
      let remixBusB = 0;
      for (let t = 0; t < 4; t++) {
        if (this.smoothedMonmixGains[t] !== this.monmixGains[t]) {
          const diffG = this.monmixGains[t] - this.smoothedMonmixGains[t];
          this.smoothedMonmixGains[t] =
            Math.abs(diffG) < 1e-6 ? this.monmixGains[t] : this.smoothedMonmixGains[t] + diffG * this.smooth15Coeff;
        }
        if (this.smoothedMonmixPans[t] !== this.monmixPans[t]) {
          const diffP = this.monmixPans[t] - this.smoothedMonmixPans[t];
          this.smoothedMonmixPans[t] =
            Math.abs(diffP) < 1e-6 ? this.monmixPans[t] : this.smoothedMonmixPans[t] + diffP * this.smooth15Coeff;
        }
        const monGain = gainFromLinearFader(this.smoothedMonmixGains[t]);
        if (monGain > 1e-6) {
          const angle = ((this.smoothedMonmixPans[t] + 1) * Math.PI) / 4;
          const sig = this.prevMonmixFeed[t] * monGain;
          remixBusA += sig * Math.cos(angle);
          remixBusB += sig * Math.sin(angle);
        }
      }

      // Limitación suave del bus sumador NJM4559DF en REMIX para mantener estabilidad cuando hay realimentación real
      const busCeiling = NOMINAL_0VU_INTERNAL * 28.0; // ~2.8 internos (~+29 dB sobre 0 VU)
      if (Math.abs(remixBusA) > busCeiling * 0.7) {
        remixBusA = busCeiling * Math.tanh(remixBusA / busCeiling);
      }
      if (Math.abs(remixBusB) > busCeiling * 0.7) {
        remixBusB = busCeiling * Math.tanh(remixBusB / busCeiling);
      }

      // 2. Procesar canales de entrada A y B (MIC / LINE / REMIX / OFF -> PRE -> EQ 100 Hz/10 kHz -> Fader + Inserts C.A.S.E.)
      const extA = input.extInA && n < input.extInA.length ? input.extInA[n] : 0;
      const extB = input.extInB && n < input.extInB.length ? input.extInB[n] : 0;
      const chARaw =
        this.channelInputs[0] === 'off'
          ? 0
          : this.channelInputs[0] === 'remix'
            ? remixBusA
            : extA;
      const chBRaw =
        this.channelInputs[1] === 'off'
          ? 0
          : this.channelInputs[1] === 'remix'
            ? remixBusB
            : extB;

      const evaluator = this.automationEvaluator;
      if (evaluator && evaluator.hasActiveLanes()) {
        evaluator.evaluateAtPosition(posMeters);
        const mask = evaluator.activeMask;
        const vals = evaluator.values;
        for (let c = 0; c < 2; c++) {
          const base = c * 8;
          if (mask[base] || mask[base + 5] || mask[base + 6] || mask[base + 7]) {
            this.setAutomationChannelScalars(
              c,
              mask[base] ? vals[base] : undefined,
              mask[base + 5] ? vals[base + 5] : undefined,
              mask[base + 6] ? vals[base + 6] : mask[base + 7] ? vals[base + 7] : undefined
            );
          }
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
              const paramCode = dArg1[d];
              if (paramCode === 23 || paramCode === 24) {
                routing?.applyAutomatedChannelFxSend(
                  dArg0[d] + 1,
                  paramCode === 23 ? 1 : 2,
                  v
                );
              } else {
                this.setAutomationExtendedChannelScalar(dArg0[d], paramCode, v);
              }
            } else if (kind === 2) {
              this.setAutomationMonmix(dArg0[d], dArg1[d] === 1, v);
            } else if (kind === 3 && routing && dStr0[d]) {
              routing.applyAutomatedReturnScalar(dStr0[d], dArg0[d], v);
            } else if (kind === 4) {
              const code = dArg0[d];
              if (code === 12) {
                targetPhonesLevel = Math.max(0, Math.min(1, v));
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

      const chAOut = this.channels[0].processSample(chARaw, routing, 1);
      const chBOut = this.channels[1].processSample(chBRaw, routing, 2);

      const sigA = this.channelInputs[0] === 'off' ? 0 : chAOut.directToTrack;
      const sigB = this.channelInputs[1] === 'off' ? 0 : chBOut.directToTrack;

      // Medidores LED de picos (-20 a +6 dB) de Canal A y Canal B
      const peakClipThresh = NOMINAL_0VU_INTERNAL * 2.0; // +6 dB sobre 0 VU (zona roja del X-15)
      this.channelLedMeters[0].processSample(sigA, Math.abs(sigA) >= peakClipThresh);
      this.channelLedMeters[1].processSample(sigB, Math.abs(sigB) >= peakClipThresh);
      this.outChannelMeters[0][n] = sigA;
      this.outChannelMeters[1][n] = sigB;
      this.outChannelClip[0][n] = Math.abs(sigA) >= peakClipThresh ? 1 : 0;
      this.outChannelClip[1][n] = Math.abs(sigB) >= peakClipThresh ? 1 : 0;

      const coupler = this.headCoupler;
      const useCoupler = Boolean(coupler && coupler.isActive());

      // 3. Lectura de cinta 2-head (pistas grabando activamente silencian su lectura de cinta)
      for (let t = 0; t < 4; t++) {
        const recNow = isRecording && this.trackRecActive[t];
        if (isMovingAudio && !recNow && headEngagement > 0.05) {
          this.rawReadBuf[t] = useCoupler
            ? coupler!.readCoupledTrackSample(this.tape, t, posMeters, true)
            : cubicHermiteRead(this.tape, t, tapeSamplePos);
        } else {
          this.rawReadBuf[t] = 0;
        }
      }

      // Diafonía documentada de 40 dB a 1 kHz
      applyTrackCrosstalk(
        this.rawReadBuf[0],
        this.rawReadBuf[1],
        this.rawReadBuf[2],
        this.rawReadBuf[3],
        this.crosstalkBuf,
        this.crosstalkLinear
      );

      // 4. Procesar grabación (2 codificadores Dolby B LA2730 + borrado ferrita + escritura permalloy)
      //    y reproducción (4 decodificadores Dolby B -> TAPE OUT pre-MONMIX)
      const totalSamples = this.tape.totalSamplesPerTrack;
      const writePermitted =
        !this.primaryWriteProtected && (!coupler || coupler.isCompatibleOrLabEnabled());
      for (let t = 0; t < 4; t++) {
        const isTrackAssignedRec = this.trackRecActive[t];
        const chSourceSig = t === 0 || t === 2 ? sigA : sigB;
        const encIdx = t === 0 || t === 2 ? 0 : 1;

        if (isRecording && isTrackAssignedRec && writePermitted) {
          this.headStages[t].updateDynamicHeadGeometry(
            headEngagement,
            Math.max(nominalSpeed * 0.5, absVel),
            0,
            false,
            0
          );

          // Borrado previo en cabezal de ferrita (+eraseToRecGapMeters)
          const compSamples = this.recordCompensationSamples;
          const rawWriteIdx = Math.floor(tapeSamplePos);
          if (this.recordMinWriteSampleIdx[t] < 0) {
            this.recordMinWriteSampleIdx[t] = Math.max(0, rawWriteIdx);
          }
          const minGuardIdx = this.recordMinWriteSampleIdx[t];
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
                this.tape.eraseRange(t, eraseTargetIdx, endErase, this.eraseResidualLinear);
              }
            } else if (eraseTargetIdx < totalSamples) {
              this.tape.eraseRange(
                t,
                eraseTargetIdx,
                eraseTargetIdx + 1,
                this.eraseResidualLinear
              );
            }
            this.lastErasedIdx[t] = eraseTargetIdx;
          }

          // Codificación Dolby B (Sanyo LA2730) + etapa magnética 1⅞ ips CrO2
          const encoded = this.dolbyBEnabled
            ? this.dolbyEncoders[encIdx].processSample(chSourceSig)
            : chSourceSig;
          const newFlux = this.tapeStages[t].processRecordSample(encoded);
          const targetIdx = rawWriteIdx - compSamples;
          const prevIdx = this.lastWrittenIdx[t];
          if (targetIdx >= minGuardIdx && targetIdx < totalSamples) {
            if (prevIdx < 0 || targetIdx < prevIdx || targetIdx - prevIdx > 16) {
              const baseFlux = this.tape.readSample(t, targetIdx);
              this.lastBaseFlux[t] = baseFlux;
              this.tape.writeSample(t, targetIdx, baseFlux + newFlux);
            } else if (targetIdx === prevIdx) {
              this.tape.writeSample(t, targetIdx, this.lastBaseFlux[t] + newFlux);
            } else {
              const span = targetIdx - prevIdx;
              const prevFlux = this.lastWrittenFlux[t];
              for (let s = 1; s <= span; s++) {
                const frac = s / span;
                const writeIdx = prevIdx + s;
                if (writeIdx >= minGuardIdx && writeIdx < totalSamples) {
                  const existing = this.tape.readSample(t, writeIdx);
                  if (s === span) {
                    this.lastBaseFlux[t] = existing;
                  }
                  const interpFlux = prevFlux + (newFlux - prevFlux) * frac;
                  this.tape.writeSample(t, writeIdx, existing + interpFlux);
                }
              }
            }
            this.lastWrittenIdx[t] = targetIdx;
            this.lastWrittenFlux[t] = newFlux;
          } else {
            this.lastWrittenIdx[t] = -1;
            this.lastWrittenFlux[t] = newFlux;
          }

          // Arquitectura 2-head: en grabación activa no reproduce cinta grabada en esta pista;
          // TAPE OUT se silencia en reproducción off-tape y el monitoreo de fuente alimenta MONMIX.
          this.postDolbyTapeOut[t] = 0;
          this.prevMonmixFeed[t] = chSourceSig;
          this.outRecordMeters[t][n] = chSourceSig;
          this.outTrackMeters[t][n] = 0;
        } else {
          this.lastWrittenIdx[t] = -1;
          this.lastErasedIdx[t] = -1;
          this.recordMinWriteSampleIdx[t] = -1;
          this.lastBaseFlux[t] = 0;
          this.outRecordMeters[t][n] = isTrackAssignedRec ? chSourceSig : 0;

          let tapePbPostDolby = 0;
          if (isMovingAudio && headEngagement > 0.05) {
            let tapeIn = this.crosstalkBuf[t];
            let spacingLoss = Math.max(
              isShuttle ? 0.45 : 0,
              useCoupler ? coupler!.getSpacingLossSeverity(t) : 0
            );
            let azimuthLossDb = useCoupler ? coupler!.getAzimuthLossDb(t) : 0;
            if (this.defects.length > 0) {
              const defEval = evaluateTapeDefectsAtPosition(
                this.defects,
                posMeters,
                (t + 1) as 1 | 2 | 3 | 4,
                this.defectScratch
              );
              spacingLoss = Math.max(spacingLoss, defEval.spacingLossSeverity);
              azimuthLossDb += defEval.azimuthLossDb;
              tapeIn = tapeIn * defEval.amplitudeGain + defEval.transientThump;
            }
            this.headStages[t].updateDynamicHeadGeometry(
              headEngagement,
              Math.max(nominalSpeed * 0.5, absVel),
              spacingLoss,
              false,
              azimuthLossDb
            );
            const headPb = this.headStages[t].processPlaybackSample(tapeIn);
            const stagePb = this.tapeStages[t].processPlaybackSample(headPb, absVel > 0.0005);
            tapePbPostDolby = this.dolbyBEnabled
              ? this.dolbyDecoders[t].processSample(stagePb)
              : stagePb;
          } else {
            this.headStages[t].updateDynamicHeadGeometry(
              isShuttle ? 0.3 : Math.max(0.15, headEngagement),
              Math.max(nominalSpeed * 0.5, absVel),
              isShuttle ? 0.45 : 0,
              false,
              0
            );
          }

          const postOutputEq = this.outputTrackEqEnabled[t]
            ? this.outputTrackEqs[t].processSample(tapePbPostDolby)
            : tapePbPostDolby;

          const postTapeInsert = routing
            ? routing.processTapePlaybackInsert(t, postOutputEq)
            : postOutputEq;

          // TAPE OUT 1–4 se toma ANTES de MONMIX GAIN/PAN
          this.postDolbyTapeOut[t] = postTapeInsert;
          this.outTrackMeters[t][n] = postTapeInsert;

          // En modo STOP/armado (y cuando hay lazo de realimentación ping-pong en monitoreo),
          // el retorno de monitorización mezcla pista asignada en fuente + reproducción
          if (isTrackAssignedRec && (!isMovingAudio || fbStatus.tracks[t])) {
            this.prevMonmixFeed[t] = chSourceSig;
          } else {
            this.prevMonmixFeed[t] = postTapeInsert;
          }
        }

        this.outTapeOut[t][n] = this.postDolbyTapeOut[t];
      }

      // Emitir retornos para envíos FX universales C.A.S.E. (si el usuario conecta FX externos virtuales)
      if (routing) {
        routing.emitIndexedSourceSignal(
          SOURCE_IDX_CH_BASE,
          chAOut.directToTrack,
          chAOut.directToTrack,
          'mono',
          chAOut.postEqSample,
          chAOut.preFaderPreInsert,
          chAOut.postFaderPreInsert,
          chAOut.postFx1Sample,
          chAOut.postFx1PostFader
        );
        routing.emitIndexedSourceSignal(
          SOURCE_IDX_CH_BASE + 1,
          chBOut.directToTrack,
          chBOut.directToTrack,
          'mono',
          chBOut.postEqSample,
          chBOut.preFaderPreInsert,
          chBOut.postFaderPreInsert,
          chBOut.postFx1Sample,
          chBOut.postFx1PostFader
        );
        for (let t = 0; t < 4; t++) {
          routing.emitIndexedSourceSignal(
            SOURCE_IDX_TAPE_BASE + t,
            this.postDolbyTapeOut[t],
            this.postDolbyTapeOut[t],
            'mono'
          );
        }
      }

      // 5. Salida estéreo LINE OUT L/R y auriculares PHONES (independiente del nivel de cinta)
      //    - Si Canal A/B está en MIC o LINE: se escucha Canal A/B + MONMIX L/R (para overdubs).
      //    - Si Canal A/B está en REMIX: MONMIX L/R ya pasa por Canal A/B (EQ 100 Hz/10 kHz y Fader)
      //      evitando doble suma en modo REMIX.
      const basePreMasterL =
        this.channelInputs[0] === 'remix'
          ? sigA
          : this.channelInputs[0] === 'off'
            ? remixBusA
            : sigA + remixBusA;
      const basePreMasterR =
        this.channelInputs[1] === 'remix'
          ? sigB
          : this.channelInputs[1] === 'off'
            ? remixBusB
            : sigB + remixBusB;

      let preMasterL = basePreMasterL;
      let preMasterR = basePreMasterR;
      let lineL = basePreMasterL;
      let lineR = basePreMasterR;
      if (routing) {
        const univBusOut = routing.processUniversalBusesAndReturnsSample();
        routing.compensateMainBusPair(basePreMasterL, basePreMasterR, this.mainPdcScratch);
        const printReturns = routing.shouldPrintReturnsToMixdown();
        const extraL = univBusOut.subgroupMasterL + (printReturns ? univBusOut.auxReturnL : 0);
        const extraR = univBusOut.subgroupMasterR + (printReturns ? univBusOut.auxReturnR : 0);
        preMasterL = basePreMasterL + extraL;
        preMasterR = basePreMasterR + extraR;
        routing.processMasterChainSample(
          this.mainPdcScratch.left + extraL,
          this.mainPdcScratch.right + extraR,
          this.masterInsertScratch
        );
        lineL = this.masterInsertScratch.left;
        lineR = this.masterInsertScratch.right;
      }

      if (this.smoothedPhonesLevel !== targetPhonesLevel) {
        const diffPh = targetPhonesLevel - this.smoothedPhonesLevel;
        this.smoothedPhonesLevel =
          Math.abs(diffPh) < 1e-6 ? targetPhonesLevel : this.smoothedPhonesLevel + diffPh * this.smooth15Coeff;
      }
      const runtimePhonesGain = gainFromLinearFader(this.smoothedPhonesLevel);

      this.outPreMasterL[n] = preMasterL;
      this.outPreMasterR[n] = preMasterR;
      this.outLineOutL[n] = lineL;
      this.outLineOutR[n] = lineR;
      this.outPhonesL[n] = lineL * runtimePhonesGain;
      this.outPhonesR[n] = lineR * runtimePhonesGain;
      if (
        !anyNonSilentOut &&
        (Math.abs(lineL) > 1e-12 ||
          Math.abs(lineR) > 1e-12 ||
          Math.abs(preMasterL) > 1e-12 ||
          Math.abs(preMasterR) > 1e-12 ||
          Math.abs(this.prevMonmixFeed[0]) > 1e-12 ||
          Math.abs(this.prevMonmixFeed[1]) > 1e-12 ||
          Math.abs(this.prevMonmixFeed[2]) > 1e-12 ||
          Math.abs(this.prevMonmixFeed[3]) > 1e-12 ||
          Math.abs(this.postDolbyTapeOut[0]) > 1e-12 ||
          Math.abs(this.postDolbyTapeOut[1]) > 1e-12 ||
          Math.abs(this.postDolbyTapeOut[2]) > 1e-12 ||
          Math.abs(this.postDolbyTapeOut[3]) > 1e-12)
      ) {
        anyNonSilentOut = true;
      }
    }

    this.lastBlockIdleFastPath = false;
    if (idleEligible && !anyNonSilentOut) {
      this.silentDecayFrames += count;
    } else {
      this.silentDecayFrames = 0;
    }

    return {
      lineOutL: this.outLineOutL,
      lineOutR: this.outLineOutR,
      preMasterOutL: this.outPreMasterL,
      preMasterOutR: this.outPreMasterR,
      phonesL: this.outPhonesL,
      phonesR: this.outPhonesR,
      tapeOut: this.outTapeOut,
      channelMeters: this.outChannelMeters,
      channelClip: this.outChannelClip,
      trackMeters: this.outTrackMeters,
      recordMeters: this.outRecordMeters,
      activeRecTracks: this.trackRecActive,
    };
  }
}
