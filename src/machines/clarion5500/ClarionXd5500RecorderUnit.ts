import { PROJECT_SAMPLE_RATE } from '../../audio/AudioStandard';
import { SparseTapeMedium, TapeDefect } from '../../cassette/Cassette';
import { applyTrackCrosstalk } from '../../dsp/heads/HeadStage';
import {
  CLARION_XD5500_HEAD_PROFILE,
  ClarionXd5500HeadStageParams,
  ClarionXd5500PhysicalHeadSpec,
  ClarionXd5500PlaybackHeadStage,
  ClarionXd5500RecordHeadStage,
  createClarionXd5500PhysicalHeadSpec,
} from '../../dsp/heads/ClarionXd5500HeadStage';
import type { PhysicalTapeHeadCoupler } from '../../dsp/heads/PhysicalTapeHeadCoupler';
import { ChannelMeterAccumulator, StageMeterTelemetry } from '../../dsp/metering/ChannelMeter';
import { DolbyBDecoder, DolbyBEncoder } from '../../dsp/noise-reduction/DolbyB';
import {
  DefectEvaluation,
  evaluateTapeDefectsAtPosition,
} from '../../dsp/noise/TapeDefectProcessor';
import { NOMINAL_0VU_INTERNAL } from '../../dsp/preamps/TascamPreamp';
import { MagneticTapeStage } from '../../dsp/tape/MagneticTapeStage';
import { TapeFormulationId } from '../../dsp/tape/TapeProfiles';
import { TransportEngine } from '../../engine/TransportEngine';
import { TransportSnapshot } from '../../session/Session';
import {
  CLARION_5500_CONFIG,
  CLARION_XD5500_CASSETTE_FORMAT,
} from './Clarion5500Config';
import type {
  Xd5500ChannelMode,
  Xd5500ChannelState,
  Xd5500GainMode,
  Xd5500MonitorSelect,
  Xd5500RecorderSessionState,
} from './Clarion5500Types';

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

function gainFromSlider(slider01: number): number {
  const c = Math.max(0, Math.min(1, Number.isFinite(slider01) ? slider01 : 0));
  if (c <= 0.002) return 0;
  // ~0.75 nominal = 1.0x (0 dB), 1.0 = +4.5 dB
  return Math.pow(c / 0.75, 1.65);
}

export interface Xd5500StepOutput {
  /** 4 salidas individuales de pista RCA hacia canales XA-5500 */
  readonly trackOuts: [number, number, number, number];
  /** Señal agregada del modo Send para procesamiento externo (Echo / bounce) */
  sendBusOut: number;
  /** Salida estéreo RCA Mix Out */
  mixOutL: number;
  mixOutR: number;
  /** Salida de auriculares del XD-5500 */
  phonesL: number;
  phonesR: number;
}

/**
 * Grabador de 4 pistas sobre cassette Clarion XD-5500 (1983).
 *
 * Restricciones físicas fieles al hardware original:
 * - Arquitectura de 2 cabezales (sin simul-sync independiente): una pista en modo `'rec'`
 *   borra e imprime sobre la cinta y monitorea la señal de entrada; no puede leer
 *   simultáneamente la cinta pregrabada en esa pista.
 * - Velocidad nominal fija de 3¾ ips (9,525 cm/s) con Pitch ±10 %.
 * - Reducción de ruido Dolby B real en grabación (4 codificadores) y reproducción
 *   (4 decodificadores), modelando desajustes si se graba/reproduce con Dolby en estados distintos.
 * - Selectores mutuamente excluyentes por canal: `'rec' | 'play' | 'send'`.
 * - Deslizador único `Input/Output` por canal que actúa como nivel de grabación o
 *   reproducción según el modo del canal.
 * - Señal de cinta audible atenuada durante FF y REW (documentada en E&MM junio 1983,
 *   distinta de Cue/Review dedicado).
 * - Memory Stop relativo al contador mecánico (detiene FF/REW al cruzar la posición cero).
 */
export class ClarionXd5500RecorderUnit {
  public readonly sampleRate: number;
  public readonly tape: SparseTapeMedium;
  public readonly transport: TransportEngine;

  private powerOn = true;
  private dolbyBEnabled = true;
  private mixDownEnabled = false;
  private lineModeEnabled = true;
  private memoryStopEnabled = false;
  private punchInArmed = false;
  private monitorSelect: Xd5500MonitorSelect = 'mix';
  private outputMasterLevel = 0.8;
  private phonesLevel = 0.7;

  private readonly channelModes: [
    Xd5500ChannelMode,
    Xd5500ChannelMode,
    Xd5500ChannelMode,
    Xd5500ChannelMode,
  ] = ['play', 'play', 'play', 'play'];
  private readonly gainModes: [
    Xd5500GainMode,
    Xd5500GainMode,
    Xd5500GainMode,
    Xd5500GainMode,
  ] = ['normal', 'normal', 'normal', 'normal'];
  private readonly ioLevels: [number, number, number, number] = [0.75, 0.75, 0.75, 0.75];
  private readonly pans: [number, number, number, number] = [0, 0, 0, 0];
  private readonly markers: [
    number | null,
    number | null,
    number | null,
    number | null,
  ] = [null, null, null, null];

  private readonly dolbyEncoders: [
    DolbyBEncoder,
    DolbyBEncoder,
    DolbyBEncoder,
    DolbyBEncoder,
  ];
  private readonly dolbyDecoders: [
    DolbyBDecoder,
    DolbyBDecoder,
    DolbyBDecoder,
    DolbyBDecoder,
  ];
  private readonly tapeStages: [
    MagneticTapeStage,
    MagneticTapeStage,
    MagneticTapeStage,
    MagneticTapeStage,
  ];
  private readonly sharedPhysicalHeadSpec: ClarionXd5500PhysicalHeadSpec;
  private readonly recordHeadStages: [
    ClarionXd5500RecordHeadStage,
    ClarionXd5500RecordHeadStage,
    ClarionXd5500RecordHeadStage,
    ClarionXd5500RecordHeadStage,
  ];
  private readonly playbackHeadStages: [
    ClarionXd5500PlaybackHeadStage,
    ClarionXd5500PlaybackHeadStage,
    ClarionXd5500PlaybackHeadStage,
    ClarionXd5500PlaybackHeadStage,
  ];
  private readonly ledMeters: [
    ChannelMeterAccumulator,
    ChannelMeterAccumulator,
    ChannelMeterAccumulator,
    ChannelMeterAccumulator,
  ];
  private readonly meterSnaps: [
    StageMeterTelemetry,
    StageMeterTelemetry,
    StageMeterTelemetry,
    StageMeterTelemetry,
  ] = [
    { instant: 0, vu: 0, peak: 0, clip: false },
    { instant: 0, vu: 0, peak: 0, clip: false },
    { instant: 0, vu: 0, peak: 0, clip: false },
    { instant: 0, vu: 0, peak: 0, clip: false },
  ];

  // Zero-allocation scratch arrays
  private readonly rawReadBuf: [number, number, number, number] = [0, 0, 0, 0];
  private readonly crosstalkBuf: [number, number, number, number] = [0, 0, 0, 0];
  private readonly lastWrittenIdx: [number, number, number, number] = [-1, -1, -1, -1];
  private readonly lastErasedIdx: [number, number, number, number] = [-1, -1, -1, -1];
  private readonly lastWrittenFlux: [number, number, number, number] = [0, 0, 0, 0];
  private readonly lastBaseFlux: [number, number, number, number] = [0, 0, 0, 0];
  private recordCompensationSamples = 0;
  private readonly recordMinWriteSampleIdx: [number, number, number, number] = [-1, -1, -1, -1];
  private readonly defectScratch: DefectEvaluation = {
    amplitudeGain: 1,
    spacingLossSeverity: 0,
    azimuthLossDb: 0,
    transientThump: 0,
  };
  private formulationId: TapeFormulationId = 'tdk-sa';
  private machineBias = 0.5;
  private coercivityRetention = 1.0;
  private defects: readonly TapeDefect[] = [];
  private readonly crosstalkLin: number;
  private readonly eraseResidualLinear: number;
  private readonly eraseToRecGapMeters: number;
  private readonly lowGainLinear: number;
  private readonly ffRewAudibleGain: number;
  private flashPhaseSamples = 0;

  private readonly stepOut: Xd5500StepOutput = {
    trackOuts: [0, 0, 0, 0],
    sendBusOut: 0,
    mixOutL: 0,
    mixOutR: 0,
    phonesL: 0,
    phonesR: 0,
  };
  private readonly trSnapScratch: TransportSnapshot = {
    state: 'STOP',
    positionMeters: 0,
    linearVelocityMetersPerSec: 0,
    headEngagement: 0,
    pitchFraction: 0,
    zeroReferenceMeters: 0,
  };
  private prevPositionMeters = 0;
  private headCoupler: PhysicalTapeHeadCoupler | null = null;
  private primaryWriteProtected = false;
  private readonly lastCachedIoLevels = new Float64Array([-1, -1, -1, -1]);
  private readonly cachedSliderGains = new Float64Array([1, 1, 1, 1]);
  private readonly lastCachedPans = new Float64Array([Number.NaN, Number.NaN, Number.NaN, Number.NaN]);
  private readonly cachedPanCos = new Float64Array([Math.SQRT1_2, Math.SQRT1_2, Math.SQRT1_2, Math.SQRT1_2]);
  private readonly cachedPanSin = new Float64Array([Math.SQRT1_2, Math.SQRT1_2, Math.SQRT1_2, Math.SQRT1_2]);
  private lastCachedMaster = -1;
  private cachedMasterGain = 1;
  private lastCachedPhones = -1;
  private cachedPhonesGain = 1;
  private lastSpeedRatio = -1;
  private readonly lastRecHeadEng = new Float64Array([-1, -1, -1, -1]);
  private readonly lastRecHeadVel = new Float64Array([-1, -1, -1, -1]);
  private readonly lastRecHeadSpace = new Float64Array([-1, -1, -1, -1]);
  private readonly lastPbHeadEng = new Float64Array([-1, -1, -1, -1]);
  private readonly lastPbHeadVel = new Float64Array([-1, -1, -1, -1]);
  private readonly lastPbHeadSpace = new Float64Array([-1, -1, -1, -1]);
  private readonly lastPbHeadAzimuth = new Float64Array([-1, -1, -1, -1]);

  public setHeadCoupler(coupler: PhysicalTapeHeadCoupler | null): void {
    this.headCoupler = coupler;
  }

  public setPrimaryWriteProtected(protectedFlag: boolean): void {
    this.primaryWriteProtected = Boolean(protectedFlag);
  }

  constructor(options?: {
    sampleRate?: number;
    tape?: SparseTapeMedium;
    transport?: TransportEngine;
  }) {
    this.sampleRate = options?.sampleRate ?? PROJECT_SAMPLE_RATE;
    this.tape =
      options?.tape ??
      new SparseTapeMedium(
        85.725,
        CLARION_5500_CONFIG.xd5500.tapeSpeed.nominalSpeedMetersPerSec,
        this.sampleRate
      );
    this.transport =
      options?.transport ??
      new TransportEngine(
        85.725,
        CLARION_5500_CONFIG.xd5500.transport,
        CLARION_XD5500_CASSETTE_FORMAT,
        {
          hasZeroReturn: true,
          hasMemorySearch: true,
          hasDualTapeSpeed: false,
          hasPitchEnableSwitch: false,
        }
      );

    this.dolbyEncoders = [
      new DolbyBEncoder(this.sampleRate),
      new DolbyBEncoder(this.sampleRate),
      new DolbyBEncoder(this.sampleRate),
      new DolbyBEncoder(this.sampleRate),
    ];
    this.dolbyDecoders = [
      new DolbyBDecoder(this.sampleRate),
      new DolbyBDecoder(this.sampleRate),
      new DolbyBDecoder(this.sampleRate),
      new DolbyBDecoder(this.sampleRate),
    ];
    this.tapeStages = [
      new MagneticTapeStage(this.sampleRate, CLARION_5500_CONFIG.xd5500.tapeStage, 0),
      new MagneticTapeStage(this.sampleRate, CLARION_5500_CONFIG.xd5500.tapeStage, 1),
      new MagneticTapeStage(this.sampleRate, CLARION_5500_CONFIG.xd5500.tapeStage, 2),
      new MagneticTapeStage(this.sampleRate, CLARION_5500_CONFIG.xd5500.tapeStage, 3),
    ];
    for (let i = 0; i < 4; i++) {
      this.tapeStages[i].configure('tdk-sa', 0.5, 1.0, 70);
    }

    const headParams: ClarionXd5500HeadStageParams = {
      nominalSpeedMetersPerSec: CLARION_5500_CONFIG.xd5500.tapeSpeed.nominalSpeedMetersPerSec,
      prototypeGapMeters:
        CLARION_5500_CONFIG.xd5500.heads.effectiveGapMeters.value ??
        CLARION_5500_CONFIG.xd5500.heads.prototypeGapMeters?.value ??
        CLARION_XD5500_HEAD_PROFILE.prototypeEffectiveGapMeters.value,
      eraseToRecGapMeters:
        CLARION_5500_CONFIG.xd5500.heads.eraseToRecGapMeters?.value ??
        CLARION_XD5500_HEAD_PROFILE.eraseToRecGapMeters.value,
      headBumpFreqHz: CLARION_5500_CONFIG.xd5500.heads.headBumpFreqHz?.value,
      headBumpGainDb: CLARION_5500_CONFIG.xd5500.heads.headBumpGainDb?.value,
      headBumpQ: CLARION_5500_CONFIG.xd5500.heads.headBumpQ?.value,
      nominalAzimuthLossDb: CLARION_5500_CONFIG.xd5500.heads.nominalAzimuthLossDb?.value,
      azimuthSensitivityScale: CLARION_5500_CONFIG.xd5500.heads.azimuthSensitivityScale?.value,
      recordCoreLossCornerHz: CLARION_5500_CONFIG.xd5500.heads.recordCoreLossCornerHz?.value,
      playbackCoreLossCornerHz: CLARION_5500_CONFIG.xd5500.heads.playbackCoreLossCornerHz?.value,
    };
    this.sharedPhysicalHeadSpec = createClarionXd5500PhysicalHeadSpec(headParams);
    this.recordHeadStages = [
      new ClarionXd5500RecordHeadStage(this.sampleRate, headParams, this.sharedPhysicalHeadSpec),
      new ClarionXd5500RecordHeadStage(this.sampleRate, headParams, this.sharedPhysicalHeadSpec),
      new ClarionXd5500RecordHeadStage(this.sampleRate, headParams, this.sharedPhysicalHeadSpec),
      new ClarionXd5500RecordHeadStage(this.sampleRate, headParams, this.sharedPhysicalHeadSpec),
    ];
    this.playbackHeadStages = [
      new ClarionXd5500PlaybackHeadStage(this.sampleRate, headParams, this.sharedPhysicalHeadSpec),
      new ClarionXd5500PlaybackHeadStage(this.sampleRate, headParams, this.sharedPhysicalHeadSpec),
      new ClarionXd5500PlaybackHeadStage(this.sampleRate, headParams, this.sharedPhysicalHeadSpec),
      new ClarionXd5500PlaybackHeadStage(this.sampleRate, headParams, this.sharedPhysicalHeadSpec),
    ];
    this.ledMeters = [
      new ChannelMeterAccumulator(this.sampleRate),
      new ChannelMeterAccumulator(this.sampleRate),
      new ChannelMeterAccumulator(this.sampleRate),
      new ChannelMeterAccumulator(this.sampleRate),
    ];

    this.crosstalkLin = Math.pow(
      10,
      CLARION_5500_CONFIG.xd5500.heads.crosstalkFloorDb.value / 20
    );
    this.eraseResidualLinear = Math.pow(
      10,
      CLARION_5500_CONFIG.xd5500.ferriteEraseResidualDb.value / 20
    );
    this.eraseToRecGapMeters =
      CLARION_5500_CONFIG.xd5500.heads.eraseToRecGapMeters?.value ?? 0.0085;
    this.lowGainLinear = Math.pow(
      10,
      CLARION_5500_CONFIG.xd5500.lowGainAttenuationDb.value / 20
    );
    this.ffRewAudibleGain = CLARION_5500_CONFIG.xd5500.ffRewAudibleMonitorGain.value;
    this.prevPositionMeters = this.transport.getPositionMeters();
  }

  public isDolbyBEnabled(): boolean {
    return this.dolbyBEnabled;
  }

  public getSharedPhysicalHeadSpec(): ClarionXd5500PhysicalHeadSpec {
    return this.sharedPhysicalHeadSpec;
  }

  public getRecordHeadStage(trackIndex: number): ClarionXd5500RecordHeadStage | null {
    return this.recordHeadStages[trackIndex] ?? null;
  }

  public getPlaybackHeadStage(trackIndex: number): ClarionXd5500PlaybackHeadStage | null {
    return this.playbackHeadStages[trackIndex] ?? null;
  }

  public setTapeProfile(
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
    for (let i = 0; i < 4; i++) {
      this.tapeStages[i].configure(
        formulationId,
        biasOffset,
        this.coercivityRetention,
        70,
        calibrationTrimDb
      );
    }
  }

  public setCassetteProfile(
    formulationId: TapeFormulationId,
    biasOffset = 0.5,
    coercivityRetention = 1.0,
    defects: readonly TapeDefect[] = [],
    calibrationTrimDb = 0
  ): void {
    this.setTapeProfile(formulationId, biasOffset, coercivityRetention, defects, calibrationTrimDb);
  }

  public setTapeAgingRetentionFactor(factor: number): void {
    const clamped = Math.max(0.25, Math.min(1.0, Number.isFinite(factor) ? factor : 1.0));
    this.coercivityRetention = clamped;
    for (let i = 0; i < 4; i++) {
      this.tapeStages[i].setTapeAgingRetentionFactor(clamped);
    }
  }

  public reset(): void {
    for (let i = 0; i < 4; i++) {
      this.dolbyEncoders[i].reset();
      this.dolbyDecoders[i].reset();
      this.tapeStages[i].reset();
      this.recordHeadStages[i].reset();
      this.playbackHeadStages[i].reset();
      this.ledMeters[i].reset();
      this.lastWrittenIdx[i] = -1;
      this.lastErasedIdx[i] = -1;
      this.lastWrittenFlux[i] = 0;
      this.lastBaseFlux[i] = 0;
    }
    this.flashPhaseSamples = 0;
  }

  public applySessionState(state: Xd5500RecorderSessionState): void {
    this.powerOn = state.powerOn !== false;
    const nextDolby = state.dolbyBEnabled !== false;
    if (nextDolby !== this.dolbyBEnabled) {
      for (let i = 0; i < 4; i++) {
        this.dolbyEncoders[i].reset();
        this.dolbyDecoders[i].reset();
      }
    }
    this.dolbyBEnabled = nextDolby;
    this.mixDownEnabled = Boolean(state.mixDownEnabled);
    this.lineModeEnabled = state.lineModeEnabled !== false;
    this.memoryStopEnabled = Boolean(state.memoryStopEnabled);
    this.punchInArmed = Boolean(state.punchInArmed);
    this.monitorSelect = state.monitorSelect;
    this.outputMasterLevel = Math.max(0, Math.min(1, state.outputMasterLevel));
    this.phonesLevel = Math.max(0, Math.min(1, state.phonesLevel));

    this.transport.setPitch(Math.max(-0.1, Math.min(0.1, state.pitchFraction)));
    for (let i = 0; i < 4; i++) {
      const ch: Xd5500ChannelState | undefined = state.channels[i];
      if (!ch) continue;
      const prevMode = this.channelModes[i];
      this.channelModes[i] = ch.mode;
      this.gainModes[i] = ch.gainMode;
      this.ioLevels[i] = Math.max(0, Math.min(1, ch.inputOutputLevel));
      this.pans[i] = Math.max(-1, Math.min(1, ch.pan));
      this.markers[i] = ch.positionMarker;
      if (prevMode === 'rec' && ch.mode !== 'rec') {
        this.lastWrittenIdx[i] = -1;
        this.lastErasedIdx[i] = -1;
        this.lastBaseFlux[i] = 0;
      }
    }
  }

  public hasAnyRecChannel(): boolean {
    return (
      this.channelModes[0] === 'rec' ||
      this.channelModes[1] === 'rec' ||
      this.channelModes[2] === 'rec' ||
      this.channelModes[3] === 'rec'
    );
  }

  public isChannelRecArmed(index: number): boolean {
    if (index < 0 || index >= 4) return false;
    return this.channelModes[index] === 'rec';
  }

  public isPowerOn(): boolean {
    return this.powerOn;
  }

  public isMixDownEnabled(): boolean {
    return this.mixDownEnabled;
  }

  public getOutputMasterLevel(): number {
    return this.outputMasterLevel;
  }

  public getChannelModeFast(index: number): Xd5500ChannelMode {
    return this.channelModes[index] ?? 'play';
  }

  public getChannelIoLevelFast(index: number): number {
    return this.ioLevels[index] ?? 0;
  }

  public advanceIdleFlashPhase(samples: number): void {
    this.flashPhaseSamples = (this.flashPhaseSamples + samples) % (this.sampleRate * 60);
  }

  public isSettled(): boolean {
    if (!this.powerOn) {
      return (
        this.ledMeters[0].isSettled() &&
        this.ledMeters[1].isSettled() &&
        this.ledMeters[2].isSettled() &&
        this.ledMeters[3].isSettled()
      );
    }
    this.transport.fillSnapshot(this.trSnapScratch);
    if (
      this.trSnapScratch.state !== 'STOP' ||
      this.trSnapScratch.headEngagement > 1e-4 ||
      Math.abs(this.trSnapScratch.linearVelocityMetersPerSec) > 1e-7
    ) {
      return false;
    }
    return (
      this.ledMeters[0].isSettled() &&
      this.ledMeters[1].isSettled() &&
      this.ledMeters[2].isSettled() &&
      this.ledMeters[3].isSettled()
    );
  }

  public isRecordWaitingFlashing(): boolean {
    if (!this.powerOn) return false;
    const st = this.transport.getState();
    const isWait =
      st === 'RECORD_READY' ||
      st === 'RECORD_PAUSE' ||
      ((st === 'PLAY' || st === 'STOP') && this.punchInArmed && this.hasAnyRecChannel());
    if (!isWait) return false;
    // Blink at ~2 Hz
    return Math.floor((this.flashPhaseSamples / this.sampleRate) * 4) % 2 === 0;
  }

  public getLedLevels(
    outLevels: [number, number, number, number],
    outPeaks: [number, number, number, number]
  ): void {
    for (let i = 0; i < 4; i++) {
      const snap = this.meterSnaps[i];
      this.ledMeters[i].fillSnapshot(snap);
      // Normalize relative to NOMINAL_0VU_INTERNAL (+6 dB = 2.0 * 0.1 = 0.2)
      outLevels[i] = Math.max(0, Math.min(1, snap.vu / (NOMINAL_0VU_INTERNAL * 2.0)));
      outPeaks[i] = Math.max(0, Math.min(1, snap.peak / (NOMINAL_0VU_INTERNAL * 2.0)));
    }
  }

  public getChannelMeterSnapshot(index: number): StageMeterTelemetry {
    const idx = Math.max(0, Math.min(3, index));
    this.ledMeters[idx].fillSnapshot(this.meterSnaps[idx]);
    return { ...this.meterSnaps[idx] };
  }

  public setRecordCompensationSamples(samples: number): void {
    this.recordCompensationSamples =
      typeof samples === 'number' && Number.isFinite(samples) && samples > 0
        ? Math.round(samples)
        : 0;
  }

  /**
   * Ejecuta 1 muestra del Clarion XD-5500 y avanza el transporte lógico.
   * `directInputs` son las 4 entradas de jack ¼" (en rango interno 0VU=0.1);
   * `rcaLineInputs` son las entradas RCA traseras (por ejemplo bounce desde XA-5500).
   */
  public processSample(
    in0: number,
    in1: number,
    in2: number,
    in3: number,
    rcaIn0: number,
    rcaIn1: number,
    rcaIn2: number,
    rcaIn3: number,
    advanceTransport = true
  ): Xd5500StepOutput {
    this.flashPhaseSamples += 1;
    if (this.flashPhaseSamples >= this.sampleRate * 60) {
      this.flashPhaseSamples = 0;
    }

    if (!this.powerOn) {
      this.stepOut.trackOuts[0] = 0;
      this.stepOut.trackOuts[1] = 0;
      this.stepOut.trackOuts[2] = 0;
      this.stepOut.trackOuts[3] = 0;
      this.stepOut.sendBusOut = 0;
      this.stepOut.mixOutL = 0;
      this.stepOut.mixOutR = 0;
      this.stepOut.phonesL = 0;
      this.stepOut.phonesR = 0;
      for (let i = 0; i < 4; i++) {
        this.ledMeters[i].processSample(0, false);
      }
      return this.stepOut;
    }

    if (advanceTransport) {
      this.transport.step(1 / this.sampleRate);
    }

    this.transport.fillSnapshot(this.trSnapScratch);
    const tState = this.trSnapScratch.state;
    const posMeters = this.trSnapScratch.positionMeters;
    const zeroRef = this.trSnapScratch.zeroReferenceMeters;

    // Memory Stop: si está habilitado, detiene REW / FF al cruzar la referencia de contador
    if (
      this.memoryStopEnabled &&
      (tState === 'REWIND' || tState === 'FAST_FORWARD')
    ) {
      const crossedForward =
        this.prevPositionMeters < zeroRef && posMeters >= zeroRef;
      const crossedBackward =
        this.prevPositionMeters > zeroRef && posMeters <= zeroRef;
      if (crossedForward || crossedBackward) {
        this.transport.pressStop();
        this.transport.fillSnapshot(this.trSnapScratch);
      }
    }
    this.prevPositionMeters = posMeters;

    const nominalSpeed = CLARION_5500_CONFIG.xd5500.tapeSpeed.nominalSpeedMetersPerSec;
    const absVel = Math.abs(this.trSnapScratch.linearVelocityMetersPerSec);
    const samplesPerMeter = this.sampleRate / nominalSpeed;
    const tapeSamplePos = posMeters * samplesPerMeter;

    const isShuttle =
      this.trSnapScratch.state === 'FAST_FORWARD' ||
      this.trSnapScratch.state === 'REWIND' ||
      this.trSnapScratch.state === 'ZERO_RETURN' ||
      this.trSnapScratch.state === 'SEARCH_MEMORY';

    const headEngaged = this.trSnapScratch.headEngagement >= 0.85;
    const isPlaying =
      this.trSnapScratch.state === 'PLAY' && headEngaged;
    const isRecording =
      (this.trSnapScratch.state === 'RECORD' ||
        (this.trSnapScratch.state === 'PLAY' && this.punchInArmed)) &&
      headEngaged;

    const speedRatio =
      (isPlaying || isRecording) && nominalSpeed > 0
        ? Math.max(0.5, Math.min(2.0, absVel / nominalSpeed))
        : isShuttle && nominalSpeed > 0
        ? Math.max(2.0, Math.min(18.0, absVel / nominalSpeed))
        : 1.0;

    const coupler = this.headCoupler;
    const useCoupler = Boolean(coupler && coupler.isActive());

    // Leer cinta en todas las pistas que NO están grabando (arquitectura de 2 cabezales:
    // una pista en `'rec'` no reproduce cinta; solo graba y monitorea entrada)
    for (let t = 0; t < 4; t++) {
      const recNow = isRecording && this.channelModes[t] === 'rec';
      if ((isPlaying || isRecording) && !recNow) {
        this.rawReadBuf[t] = useCoupler
          ? coupler!.readCoupledTrackSample(this.tape, t, posMeters, true)
          : cubicHermiteRead(this.tape, t, tapeSamplePos);
      } else if (isShuttle && this.channelModes[t] !== 'rec') {
        // Señal de cinta audible durante FF/REW (E&MM junio 1983)
        this.rawReadBuf[t] =
          (useCoupler
            ? coupler!.readCoupledTrackSample(this.tape, t, posMeters, true)
            : cubicHermiteRead(this.tape, t, tapeSamplePos)) * this.ffRewAudibleGain;
      } else {
        this.rawReadBuf[t] = 0;
      }
    }

    if (isPlaying || isRecording || isShuttle) {
      applyTrackCrosstalk(
        this.rawReadBuf[0],
        this.rawReadBuf[1],
        this.rawReadBuf[2],
        this.rawReadBuf[3],
        this.crosstalkBuf,
        this.crosstalkLin
      );
    }

    let sendSum = 0;
    let mixL = 0;
    let mixR = 0;
    let monL = 0;
    let monR = 0;

    const speedChanged = speedRatio !== this.lastSpeedRatio;
    if (speedChanged) {
      this.lastSpeedRatio = speedRatio;
    }

    for (let t = 0; t < 4; t++) {
      const chMode = this.channelModes[t];
      const gainMult = this.gainModes[t] === 'low' ? this.lowGainLinear : 1.0;
      const ioLev = this.ioLevels[t];
      if (ioLev !== this.lastCachedIoLevels[t]) {
        this.lastCachedIoLevels[t] = ioLev;
        this.cachedSliderGains[t] = gainFromSlider(ioLev);
      }
      const sliderGain = this.cachedSliderGains[t];

      const directIn = t === 0 ? in0 : t === 1 ? in1 : t === 2 ? in2 : in3;
      const rcaIn = t === 0 ? rcaIn0 : t === 1 ? rcaIn1 : t === 2 ? rcaIn2 : rcaIn3;
      const sourceIn = this.lineModeEnabled ? rcaIn + directIn * gainMult : directIn * gainMult;
      const inputDrive = sourceIn * sliderGain;

      if (speedChanged) {
        this.tapeStages[t].setTapeSpeedRatio(speedRatio);
      }

      let channelSignal = 0;
      if (chMode === 'rec') {
        const hEng = isShuttle ? 0.32 : Math.max(0.15, this.trSnapScratch.headEngagement);
        const hVel = Math.max(nominalSpeed * 0.5, absVel);
        const hSpc = Math.max(
          isShuttle ? 0.45 : 0,
          useCoupler ? coupler!.getSpacingLossSeverity(t) : 0
        );
        if (
          this.lastRecHeadEng[t] !== hEng ||
          this.lastRecHeadVel[t] !== hVel ||
          this.lastRecHeadSpace[t] !== hSpc
        ) {
          this.lastRecHeadEng[t] = hEng;
          this.lastRecHeadVel[t] = hVel;
          this.lastRecHeadSpace[t] = hSpc;
          this.recordHeadStages[t].updateDynamicHeadGeometry(hEng, hVel, hSpc, false);
        }
        if (isRecording && !this.primaryWriteProtected && (!coupler || coupler.isCompatibleOrLabEnabled())) {
          // 1. Cabezal independiente de borrado desplazado físicamente (+eraseToRecGapMeters)
          const compSamples = this.recordCompensationSamples;
          const rawWriteIdx = Math.floor(tapeSamplePos);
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
                this.tape.eraseRange(t, eraseTargetIdx, endErase, this.eraseResidualLinear);
              }
            } else if (eraseTargetIdx < prevErasedIdx) {
              if (eraseTargetIdx < totalSamples) {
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

          // 2. Cadena separada de grabación: Electrónica (Dolby B) -> Cabezal REC/PLAY (modo REC) -> Medio magnético (cinta)
          const encoded = this.dolbyBEnabled
            ? this.dolbyEncoders[t].processSample(inputDrive)
            : inputDrive;
          const recHeadTransfer = this.recordHeadStages[t].processRecordSample(encoded);
          const newFlux = this.tapeStages[t].processRecordSample(recHeadTransfer);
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
        } else {
          this.lastWrittenIdx[t] = -1;
          this.lastErasedIdx[t] = -1;
          this.recordMinWriteSampleIdx[t] = -1;
          this.lastBaseFlux[t] = 0;
        }
        // En 2-head, una pista en `'rec'` monitorea su propia señal de entrada/grabación
        channelSignal = inputDrive;
      } else {
        this.lastWrittenIdx[t] = -1;
        this.lastErasedIdx[t] = -1;
        this.recordMinWriteSampleIdx[t] = -1;
        this.lastBaseFlux[t] = 0;
        if (isPlaying || isRecording || isShuttle) {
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
            const thump = isShuttle
              ? defEval.transientThump * this.ffRewAudibleGain
              : defEval.transientThump;
            tapeIn = tapeIn * defEval.amplitudeGain + thump;
          }
          const hEng = isShuttle ? 0.32 : Math.max(0.15, this.trSnapScratch.headEngagement);
          const hVel = Math.max(nominalSpeed * 0.5, absVel);
          if (
            this.lastPbHeadEng[t] !== hEng ||
            this.lastPbHeadVel[t] !== hVel ||
            this.lastPbHeadSpace[t] !== spacingLoss ||
            this.lastPbHeadAzimuth[t] !== azimuthLossDb
          ) {
            this.lastPbHeadEng[t] = hEng;
            this.lastPbHeadVel[t] = hVel;
            this.lastPbHeadSpace[t] = spacingLoss;
            this.lastPbHeadAzimuth[t] = azimuthLossDb;
            this.playbackHeadStages[t].updateDynamicHeadGeometry(
              hEng,
              hVel,
              spacingLoss,
              false,
              azimuthLossDb
            );
          }
          const headPb = this.playbackHeadStages[t].processPlaybackSample(tapeIn);
          const stagePb = this.tapeStages[t].processPlaybackSample(headPb, absVel > 0.0005);
          const decoded = this.dolbyBEnabled
            ? this.dolbyDecoders[t].processSample(stagePb)
            : stagePb;
          channelSignal = decoded * sliderGain;
        } else {
          const hEng = isShuttle ? 0.32 : Math.max(0.15, this.trSnapScratch.headEngagement);
          const hVel = Math.max(nominalSpeed * 0.5, absVel);
          const hSpc = isShuttle ? 0.45 : 0;
          if (
            this.lastPbHeadEng[t] !== hEng ||
            this.lastPbHeadVel[t] !== hVel ||
            this.lastPbHeadSpace[t] !== hSpc ||
            this.lastPbHeadAzimuth[t] !== 0
          ) {
            this.lastPbHeadEng[t] = hEng;
            this.lastPbHeadVel[t] = hVel;
            this.lastPbHeadSpace[t] = hSpc;
            this.lastPbHeadAzimuth[t] = 0;
            this.playbackHeadStages[t].updateDynamicHeadGeometry(hEng, hVel, hSpc, false, 0);
          }
          channelSignal = 0;
        }
      }

      // Medidor LED de 12 segmentos mide señal activa del canal XD-5500
      this.ledMeters[t].processSample(
        channelSignal,
        Math.abs(channelSignal) >= NOMINAL_0VU_INTERNAL * 1.9
      );

      // En modo SEND, la pista alimenta el bus Send para procesamiento externo (Echo / bounce)
      if (chMode === 'send') {
        sendSum += channelSignal;
        this.stepOut.trackOuts[t] = this.mixDownEnabled ? channelSignal : 0;
      } else {
        this.stepOut.trackOuts[t] = channelSignal;
      }

      // Pan / Mix Out (habilitado por Mix Down switch)
      const pan = this.pans[t];
      if (pan !== this.lastCachedPans[t]) {
        this.lastCachedPans[t] = pan;
        const angle = (pan + 1) * 0.25 * Math.PI;
        this.cachedPanCos[t] = Math.cos(angle);
        this.cachedPanSin[t] = Math.sin(angle);
      }
      const panL = this.cachedPanCos[t];
      const panR = this.cachedPanSin[t];
      if (this.mixDownEnabled && chMode !== 'send') {
        mixL += channelSignal * panL;
        mixR += channelSignal * panR;
      }

      // Monitor selector: 'mix' | 1 | 2 | 3 | 4 | 'off'
      if (this.monitorSelect === 'mix') {
        monL += channelSignal * panL;
        monR += channelSignal * panR;
      } else if (this.monitorSelect === t + 1) {
        monL += channelSignal * 0.707;
        monR += channelSignal * 0.707;
      }
    }

    if (this.outputMasterLevel !== this.lastCachedMaster) {
      this.lastCachedMaster = this.outputMasterLevel;
      this.cachedMasterGain = gainFromSlider(this.outputMasterLevel);
    }
    if (this.phonesLevel !== this.lastCachedPhones) {
      this.lastCachedPhones = this.phonesLevel;
      this.cachedPhonesGain = gainFromSlider(this.phonesLevel);
    }
    const masterGain = this.cachedMasterGain;
    const phonesGain = this.cachedPhonesGain;

    this.stepOut.sendBusOut = sendSum;
    this.stepOut.mixOutL = mixL * masterGain;
    this.stepOut.mixOutR = mixR * masterGain;
    this.stepOut.phonesL = monL * phonesGain;
    this.stepOut.phonesR = monR * phonesGain;

    return this.stepOut;
  }
}
