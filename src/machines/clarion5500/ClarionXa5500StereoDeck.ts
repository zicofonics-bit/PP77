import { PROJECT_SAMPLE_RATE } from '../../audio/AudioStandard';
import { SparseTapeMedium, TapeDefect } from '../../cassette/Cassette';
import { BiquadFilter } from '../../dsp/filters/BiquadFilter';
import { PermalloyHeadStage } from '../../dsp/heads/HeadStage';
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
import type { TransportHardwareConfig } from '../MachineHardwareConfig';
import { param } from '../Machine';
import { TransportSnapshot } from '../../session/Session';
import {
  CLARION_5500_CONFIG,
  CLARION_XA5500_STEREO_CASSETTE_FORMAT,
} from './Clarion5500Config';
import type {
  Xa5500StereoDeckState,
  Xa5500TapeSelector,
} from './Clarion5500Types';

const BASE_STEREO_SPEED_M_PER_SEC = 0.047625; // 1-7/8 ips base physical index rate

const XA_STEREO_DECK_TRANSPORT_CONFIG: TransportHardwareConfig = {
  nominalSpeedIps: param(3.75, 'VERIFIED', 'Soporte dual 1-7/8 y 3-3/4 ips en deck XA-5500'),
  nominalSpeedCmPerSec: param(9.525, 'VERIFIED', '9,525 cm/s en modo 2x; 4,7625 cm/s en modo 1x'),
  pitchRangeFraction: param(0.15, 'VERIFIED', 'Pitch ±15 % del deck estéreo XA-5500'),
  motorCount: param(1, 'APPROXIMATION', 'Motor DC servo del cassette maestro XA-5500'),
  wowFlutterPeakDinPercent: param(0.10, 'APPROXIMATION', 'Wow & Flutter estimado'),
  wowFlutterRmsJisPercent: param(0.06, 'APPROXIMATION', 'WRMS estimado'),
  standardSpeed1875Ips: param(1.875, 'VERIFIED', 'Velocidad estándar 1-7/8 ips'),
  capstanRampSeconds: param(0.08, 'APPROXIMATION', 'Rampa capstan'),
  shuttleMaxSpeedMultiplier: param(20, 'APPROXIMATION', 'Velocidad de bobinado rápido APC/FF/REW'),
  shuttleAccelMetersPerSec2: param(1.0, 'APPROXIMATION', 'Aceleración de carrete'),
  headActuationSeconds: param(0.055, 'APPROXIMATION', 'Acoplamiento de cabezal estéreo'),
};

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

function gainFromLevel(level01: number): number {
  const c = Math.max(0, Math.min(1, Number.isFinite(level01) ? level01 : 0));
  if (c <= 0.002) return 0;
  return Math.pow(c / 0.75, 1.6);
}

export function getFormulationAndEqForTapeSelector(selector: Xa5500TapeSelector): {
  defaultFormulationId: TapeFormulationId;
  deckEqMicroseconds: 70 | 120;
} {
  switch (selector) {
    case 'normal':
      return { defaultFormulationId: 'tdk-d', deckEqMicroseconds: 120 };
    case 'fecr':
      return { defaultFormulationId: 'sony-fecr', deckEqMicroseconds: 70 };
    case 'metal':
      return { defaultFormulationId: 'tdk-ma', deckEqMicroseconds: 70 };
    case 'cro2':
    default:
      return { defaultFormulationId: 'tdk-sa', deckEqMicroseconds: 70 };
  }
}

export interface Xa5500StereoDeckStepOutput {
  outL: number;
  outR: number;
}

/**
 * Deck de cassette estéreo de masterización integrado en Clarion XA-5500 (1983).
 *
 * Características:
 * - Transporte independiente y 2º medio físico `SparseTapeMedium` (canales L=0, R=1).
 * - Velocidad conmutable 1⅞ ips (4,7625 cm/s) / 3¾ ips (9,525 cm/s) y Pitch ±15 %.
 * - Selector de cinta de 4 posiciones: Normal (I, 120 µs), FeCr (III, 70 µs),
 *   CrO2 (II, 70 µs), Metal (IV, 70 µs).
 * - Dolby B conmutable, filtro MPX (~19 kHz notch antes del codificador),
 *   Record Mute físico (borrado activo + ruido residual de bias/circuito) y
 *   APC (Auto Program Control de 12 posiciones con detección real de pausas entre temas).
 */
export class ClarionXa5500StereoDeck {
  public readonly sampleRate: number;
  public readonly tape: SparseTapeMedium;
  public readonly transport: TransportEngine;

  private tapeSpeedIps: 1.875 | 3.75 = 1.875;
  private tapeSelector: Xa5500TapeSelector = 'cro2';
  private formulationId: TapeFormulationId = 'tdk-sa';
  private deckEqMicroseconds: 70 | 120 = 70;
  private coercivityRetention = 1.0;
  private calibrationTrimDb = 0;
  private secondaryWriteProtected = false;
  private defects: readonly TapeDefect[] = [];
  private readonly defectScratch: DefectEvaluation = {
    amplitudeGain: 1,
    spacingLossSeverity: 0,
    azimuthLossDb: 0,
    transientThump: 0,
  };
  private dolbyBEnabled = true;
  private mpxFilterEnabled = false;
  private recordMuteActive = false;
  private apcTargetIndex = 0; // 0 = off, 1..12
  private apcSearching = false;
  private apcTargetMeters: number | null = null;
  private apcDetectedStartsMeters: number[] = [];
  private recLevel = 0.75;
  private playLevel = 0.8;

  private readonly mpxNotchL: BiquadFilter;
  private readonly mpxNotchR: BiquadFilter;
  private readonly dolbyEncL: DolbyBEncoder;
  private readonly dolbyEncR: DolbyBEncoder;
  private readonly dolbyDecL: DolbyBDecoder;
  private readonly dolbyDecR: DolbyBDecoder;
  private readonly tapeStageL: MagneticTapeStage;
  private readonly tapeStageR: MagneticTapeStage;
  private readonly headStageL: PermalloyHeadStage;
  private readonly headStageR: PermalloyHeadStage;
  private readonly meterL: ChannelMeterAccumulator;
  private readonly meterR: ChannelMeterAccumulator;
  private readonly meterSnapL: StageMeterTelemetry = { instant: 0, vu: 0, peak: 0, clip: false };
  private readonly meterSnapR: StageMeterTelemetry = { instant: 0, vu: 0, peak: 0, clip: false };

  private readonly lastWrittenIdx: [number, number] = [-1, -1];
  private readonly lastWrittenFlux: [number, number] = [0, 0];
  private recordCompensationSamples = 0;
  private readonly recordMinWriteSampleIdx: [number, number] = [-1, -1];
  private readonly eraseResidualLinear: number;
  private readonly recMuteNoiseRms: number;
  private prngState = 0x517cc1b7;

  private readonly trSnapScratch: TransportSnapshot = {
    state: 'STOP',
    positionMeters: 0,
    linearVelocityMetersPerSec: 0,
    headEngagement: 0,
    pitchFraction: 0,
    zeroReferenceMeters: 0,
  };
  private readonly stepOut: Xa5500StereoDeckStepOutput = { outL: 0, outR: 0 };
  private lastCachedRecLevel = -1;
  private cachedRecGain = 1;
  private lastCachedPlayLevel = -1;
  private cachedPlayGain = 1;
  private lastSpeedRatio = -1;
  private lastHeadEngL = -1;
  private lastHeadVelL = -1;
  private lastHeadSpcL = -1;
  private lastHeadAzL = -1;
  private lastHeadEngR = -1;
  private lastHeadVelR = -1;
  private lastHeadSpcR = -1;
  private lastHeadAzR = -1;

  constructor(options?: {
    sampleRate?: number;
    tape?: SparseTapeMedium;
    transport?: TransportEngine;
  }) {
    this.sampleRate = options?.sampleRate ?? PROJECT_SAMPLE_RATE;
    this.tape =
      options?.tape ??
      new SparseTapeMedium(85.725, BASE_STEREO_SPEED_M_PER_SEC, this.sampleRate);
    this.transport =
      options?.transport ??
      new TransportEngine(
        85.725,
        XA_STEREO_DECK_TRANSPORT_CONFIG,
        CLARION_XA5500_STEREO_CASSETTE_FORMAT,
        {
          hasZeroReturn: true,
          hasDualTapeSpeed: true,
          hasPitchEnableSwitch: false,
          hasMemorySearch: true,
        }
      );
    this.transport.setTapeSpeedIps(1.875);

    this.mpxNotchL = new BiquadFilter(this.sampleRate);
    this.mpxNotchR = new BiquadFilter(this.sampleRate);
    const notchHz = Math.min(
      CLARION_5500_CONFIG.xa5500.mpxFilterNotchHz.value,
      this.sampleRate * 0.44
    );
    // RBJ 2nd-order notch biquad at ~19 kHz (Q = 5.0)
    const omega = (2 * Math.PI * notchHz) / this.sampleRate;
    const cosW = Math.cos(omega);
    const alpha = Math.sin(omega) / (2 * 5.0);
    const a0 = 1 + alpha;
    const nb0 = 1 / a0;
    const nb1 = (-2 * cosW) / a0;
    const nb2 = 1 / a0;
    const na1 = (-2 * cosW) / a0;
    const na2 = (1 - alpha) / a0;
    this.mpxNotchL.setCoefficients(nb0, nb1, nb2, na1, na2, true);
    this.mpxNotchR.setCoefficients(nb0, nb1, nb2, na1, na2, true);

    this.dolbyEncL = new DolbyBEncoder(this.sampleRate);
    this.dolbyEncR = new DolbyBEncoder(this.sampleRate);
    this.dolbyDecL = new DolbyBDecoder(this.sampleRate);
    this.dolbyDecR = new DolbyBDecoder(this.sampleRate);

    this.tapeStageL = new MagneticTapeStage(this.sampleRate, undefined, 0);
    this.tapeStageR = new MagneticTapeStage(this.sampleRate, undefined, 1);
    this.tapeStageL.configure(this.formulationId, 0.5, 1.0, this.deckEqMicroseconds);
    this.tapeStageR.configure(this.formulationId, 0.5, 1.0, this.deckEqMicroseconds);

    const headParams = {
      nominalSpeedMetersPerSec: BASE_STEREO_SPEED_M_PER_SEC,
      effectiveGapMeters: 1.5e-6,
      headBumpFreqHz: 54,
      headBumpGainDb: 0.9,
      nominalAzimuthLossDb: 0.2,
    };
    this.headStageL = new PermalloyHeadStage(this.sampleRate, headParams);
    this.headStageR = new PermalloyHeadStage(this.sampleRate, headParams);

    this.meterL = new ChannelMeterAccumulator(this.sampleRate);
    this.meterR = new ChannelMeterAccumulator(this.sampleRate);

    this.eraseResidualLinear = Math.pow(
      10,
      CLARION_5500_CONFIG.xd5500.ferriteEraseResidualDb.value / 20
    );
    this.recMuteNoiseRms = CLARION_5500_CONFIG.xa5500.recMuteCircuitNoiseRmsInternal.value;
  }

  private nextGaussianNoise(): number {
    this.prngState = (this.prngState * 1664525 + 1013904223) >>> 0;
    const u1 = Math.max(1e-7, (this.prngState & 0xffffff) / 0x1000000);
    this.prngState = (this.prngState * 1664525 + 1013904223) >>> 0;
    const u2 = (this.prngState & 0xffffff) / 0x1000000;
    return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
  }

  public reset(): void {
    this.mpxNotchL.resetState();
    this.mpxNotchR.resetState();
    this.dolbyEncL.reset();
    this.dolbyEncR.reset();
    this.dolbyDecL.reset();
    this.dolbyDecR.reset();
    this.tapeStageL.reset();
    this.tapeStageR.reset();
    this.headStageL.reset();
    this.headStageR.reset();
    this.meterL.reset();
    this.meterR.reset();
    this.lastWrittenIdx[0] = -1;
    this.lastWrittenIdx[1] = -1;
    this.lastWrittenFlux[0] = 0;
    this.lastWrittenFlux[1] = 0;
  }

  public applyState(state: Xa5500StereoDeckState): void {
    this.tapeSpeedIps = state.tapeSpeedIps === 3.75 ? 3.75 : 1.875;
    this.transport.setTapeSpeedIps(this.tapeSpeedIps);
    this.transport.setPitch(Math.max(-0.15, Math.min(0.15, state.pitchFraction)));

    const selChanged = state.tapeSelector !== this.tapeSelector;
    const formChanged = state.formulationId !== this.formulationId;
    this.tapeSelector = state.tapeSelector;
    const mapping = getFormulationAndEqForTapeSelector(this.tapeSelector);
    this.formulationId = state.formulationId || mapping.defaultFormulationId;
    this.deckEqMicroseconds = mapping.deckEqMicroseconds;

    if (selChanged || formChanged) {
      this.tapeStageL.configure(
        this.formulationId,
        0.5,
        this.coercivityRetention,
        this.deckEqMicroseconds,
        this.calibrationTrimDb
      );
      this.tapeStageR.configure(
        this.formulationId,
        0.5,
        this.coercivityRetention,
        this.deckEqMicroseconds,
        this.calibrationTrimDb
      );
    }

    this.dolbyBEnabled = state.dolbyBEnabled !== false;
    this.mpxFilterEnabled = Boolean(state.mpxFilterEnabled);
    this.recordMuteActive = Boolean(state.recordMuteActive);
    this.recLevel = Math.max(0, Math.min(1, state.recLevel));
    this.playLevel = Math.max(0, Math.min(1, state.playLevel));

    if (state.apcTargetIndex !== this.apcTargetIndex) {
      this.apcTargetIndex = Math.max(0, Math.min(12, Math.round(state.apcTargetIndex)));
      if (this.apcTargetIndex > 0) {
        this.triggerApcSearch(this.apcTargetIndex);
      } else {
        this.apcSearching = false;
        this.apcTargetMeters = null;
      }
    }
  }

  public setTapeAgingRetentionFactor(factor: number): void {
    const clamped = Math.max(0.25, Math.min(1.0, Number.isFinite(factor) ? factor : 1.0));
    if (Math.abs(clamped - this.coercivityRetention) > 1e-4) {
      this.coercivityRetention = clamped;
      this.tapeStageL.setTapeAgingRetentionFactor(clamped);
      this.tapeStageR.setTapeAgingRetentionFactor(clamped);
    }
  }

  public setSecondaryWriteProtected(protectedFlag: boolean): void {
    this.secondaryWriteProtected = Boolean(protectedFlag);
    if (this.secondaryWriteProtected) {
      const st = this.transport.getState();
      if (st === 'RECORD' || st === 'RECORD_READY' || st === 'RECORD_PAUSE') {
        this.transport.pressStop();
      }
    }
  }

  public isSecondaryWriteProtected(): boolean {
    return this.secondaryWriteProtected;
  }

  public setCassetteProfile(
    coercivityRetention = 1.0,
    defects: readonly TapeDefect[] = [],
    writeProtected?: boolean,
    calibrationTrimDb = 0
  ): void {
    const clamped = Math.max(0.25, Math.min(1.0, Number.isFinite(coercivityRetention) ? coercivityRetention : 1.0));
    this.coercivityRetention = clamped;
    this.defects = defects;
    this.calibrationTrimDb = Number.isFinite(calibrationTrimDb) ? calibrationTrimDb : 0;
    if (typeof writeProtected === 'boolean') {
      this.setSecondaryWriteProtected(writeProtected);
    }
    // Conserva estrictamente la formulación y EQ propia del selector del deck (120 µs Normal / 70 µs FeCr, CrO2, Metal)
    this.tapeStageL.configure(
      this.formulationId,
      0.5,
      clamped,
      this.deckEqMicroseconds,
      this.calibrationTrimDb
    );
    this.tapeStageR.configure(
      this.formulationId,
      0.5,
      clamped,
      this.deckEqMicroseconds,
      this.calibrationTrimDb
    );
  }

  /**
   * Escanea físicamente las pistas estéreo (0/1) de la cinta para detectar inicios de canciones
   * separados por pausas de silencio (>= ~2.4 s bajo -38 dB respecto a 0 VU nominal).
   */
  public scanProgramStartPositionsMeters(): number[] {
    const windowSamples = Math.max(512, Math.floor(this.sampleRate * 0.1)); // ventanas de 100 ms
    const totalSamples = this.tape.totalSamplesPerTrack;
    const silenceThresh =
      NOMINAL_0VU_INTERNAL *
      Math.pow(10, CLARION_5500_CONFIG.xa5500.apcSilenceThresholdDb.value / 20);
    const minGapWindows = Math.max(
      4,
      Math.round((CLARION_5500_CONFIG.xa5500.apcMinGapSeconds.value * this.sampleRate) / windowSamples)
    );

    const chunkIds0 = this.tape.getAllocatedChunkIds(0);
    const chunkIds1 = this.tape.getAllocatedChunkIds(1);
    const maxAllocatedSample = Math.max(
      chunkIds0.length > 0 ? (chunkIds0[chunkIds0.length - 1] + 1) * (this.sampleRate * 4) : 0,
      chunkIds1.length > 0 ? (chunkIds1[chunkIds1.length - 1] + 1) * (this.sampleRate * 4) : 0
    );
    const scanLimit = Math.min(totalSamples, maxAllocatedSample);

    const starts: number[] = [];
    let consecutiveSilentWindows = minGapWindows; // para detectar la primera canción desde el inicio
    let inProgram = false;

    const samplesPerMeter = this.sampleRate / BASE_STEREO_SPEED_M_PER_SEC;
    for (let s = 0; s < scanLimit; s += windowSamples) {
      let peak = 0;
      const end = Math.min(scanLimit, s + windowSamples);
      // Muestreo rápido cada 8 muestras dentro de la ventana de 100 ms (sin allocs)
      for (let i = s; i < end; i += 8) {
        const l = Math.abs(this.tape.readSample(0, i));
        const r = Math.abs(this.tape.readSample(1, i));
        const m = l > r ? l : r;
        if (m > peak) peak = m;
      }

      if (peak >= silenceThresh) {
        if (!inProgram && consecutiveSilentWindows >= minGapWindows) {
          starts.push(s / samplesPerMeter);
          inProgram = true;
        }
        consecutiveSilentWindows = 0;
      } else {
        consecutiveSilentWindows += 1;
        if (consecutiveSilentWindows >= minGapWindows) {
          inProgram = false;
        }
      }
    }

    this.apcDetectedStartsMeters = starts;
    return starts;
  }

  public triggerApcSearch(programIndex: number): {
    found: boolean;
    targetMeters: number | null;
    detectedPrograms: number;
  } {
    const idx = Math.max(0, Math.min(12, Math.round(programIndex)));
    this.apcTargetIndex = idx;
    if (idx === 0) {
      this.apcSearching = false;
      this.apcTargetMeters = null;
      return { found: false, targetMeters: null, detectedPrograms: this.apcDetectedStartsMeters.length };
    }

    const starts = this.scanProgramStartPositionsMeters();
    if (idx <= starts.length) {
      const targetMeters = starts[idx - 1];
      this.apcTargetMeters = targetMeters;
      this.apcSearching = true;
      const curPos = this.transport.getPositionMeters();
      if (targetMeters > curPos + 0.02) {
        this.transport.pressFastForward();
      } else if (targetMeters < curPos - 0.02) {
        this.transport.pressRewind();
      } else {
        this.apcSearching = false;
        this.transport.seekToMeters(targetMeters);
      }
      return { found: true, targetMeters, detectedPrograms: starts.length };
    }

    this.apcSearching = false;
    this.apcTargetMeters = null;
    return { found: false, targetMeters: null, detectedPrograms: starts.length };
  }

  public isApcSearching(): boolean {
    return this.apcSearching;
  }

  public getDetectedProgramCount(): number {
    return this.apcDetectedStartsMeters.length;
  }

  public getDeckMeters(outLR: [number, number]): void {
    this.meterL.fillSnapshot(this.meterSnapL);
    this.meterR.fillSnapshot(this.meterSnapR);
    outLR[0] = Math.max(0, Math.min(1, this.meterSnapL.vu / (NOMINAL_0VU_INTERNAL * 2.0)));
    outLR[1] = Math.max(0, Math.min(1, this.meterSnapR.vu / (NOMINAL_0VU_INTERNAL * 2.0)));
  }

  public getMeterSnapshots(): [StageMeterTelemetry, StageMeterTelemetry] {
    this.meterL.fillSnapshot(this.meterSnapL);
    this.meterR.fillSnapshot(this.meterSnapR);
    return [{ ...this.meterSnapL }, { ...this.meterSnapR }];
  }

  public getDeckEqMicroseconds(): 70 | 120 {
    return this.deckEqMicroseconds;
  }

  public isSettled(): boolean {
    if (this.apcSearching) {
      return false;
    }
    this.transport.fillSnapshot(this.trSnapScratch);
    if (
      this.trSnapScratch.state !== 'STOP' ||
      this.trSnapScratch.headEngagement > 1e-4 ||
      Math.abs(this.trSnapScratch.linearVelocityMetersPerSec) > 1e-7
    ) {
      return false;
    }
    return this.meterL.isSettled() && this.meterR.isSettled();
  }

  public setRecordCompensationSamples(samples: number): void {
    this.recordCompensationSamples =
      typeof samples === 'number' && Number.isFinite(samples) && samples > 0
        ? Math.round(samples)
        : 0;
  }

  public processSample(inL: number, inR: number, advanceTransport = true): Xa5500StereoDeckStepOutput {
    if (advanceTransport) {
      this.transport.step(1 / this.sampleRate);
    }
    this.transport.fillSnapshot(this.trSnapScratch);

    // Completar búsqueda APC al cruzar el punto objetivo durante FF/REW
    if (this.apcSearching && this.apcTargetMeters !== null) {
      const st = this.trSnapScratch.state;
      const pos = this.trSnapScratch.positionMeters;
      if (
        (st === 'FAST_FORWARD' && pos >= this.apcTargetMeters) ||
        (st === 'REWIND' && pos <= this.apcTargetMeters)
      ) {
        this.transport.seekToMeters(this.apcTargetMeters);
        this.transport.pressPlay();
        this.apcSearching = false;
        this.transport.fillSnapshot(this.trSnapScratch);
      } else if (st === 'STOP') {
        this.apcSearching = false;
      }
    }

    const st = this.trSnapScratch.state;
    const headEngaged = this.trSnapScratch.headEngagement >= 0.85;
    const isPlaying = st === 'PLAY' && headEngaged;
    const isRecording = st === 'RECORD' && headEngaged && !this.secondaryWriteProtected;
    const absVel = Math.abs(this.trSnapScratch.linearVelocityMetersPerSec);
    const speedRatio =
      (isPlaying || isRecording) && absVel > 0
        ? Math.max(0.5, Math.min(2.6, absVel / BASE_STEREO_SPEED_M_PER_SEC))
        : this.tapeSpeedIps === 3.75
        ? 2.0
        : 1.0;

    const samplesPerMeter = this.sampleRate / BASE_STEREO_SPEED_M_PER_SEC;
    const tapeSamplePos = this.trSnapScratch.positionMeters * samplesPerMeter;

    if (speedRatio !== this.lastSpeedRatio) {
      this.lastSpeedRatio = speedRatio;
      this.tapeStageL.setTapeSpeedRatio(speedRatio);
      this.tapeStageR.setTapeSpeedRatio(speedRatio);
    }

    if (this.recLevel !== this.lastCachedRecLevel) {
      this.lastCachedRecLevel = this.recLevel;
      this.cachedRecGain = gainFromLevel(this.recLevel);
    }
    if (this.playLevel !== this.lastCachedPlayLevel) {
      this.lastCachedPlayLevel = this.playLevel;
      this.cachedPlayGain = gainFromLevel(this.playLevel);
    }
    const recGain = this.cachedRecGain;
    const playGain = this.cachedPlayGain;

    if (isRecording) {
      const hEng = Math.max(0.2, this.trSnapScratch.headEngagement);
      const hVel = Math.max(BASE_STEREO_SPEED_M_PER_SEC * 0.5, absVel);
      if (this.lastHeadEngL !== hEng || this.lastHeadVelL !== hVel || this.lastHeadSpcL !== 0 || this.lastHeadAzL !== 0) {
        this.lastHeadEngL = hEng;
        this.lastHeadVelL = hVel;
        this.lastHeadSpcL = 0;
        this.lastHeadAzL = 0;
        this.headStageL.updateDynamicHeadGeometry(hEng, hVel, 0, false, 0);
      }
      if (this.lastHeadEngR !== hEng || this.lastHeadVelR !== hVel || this.lastHeadSpcR !== 0 || this.lastHeadAzR !== 0) {
        this.lastHeadEngR = hEng;
        this.lastHeadVelR = hVel;
        this.lastHeadSpcR = 0;
        this.lastHeadAzR = 0;
        this.headStageR.updateDynamicHeadGeometry(hEng, hVel, 0, false, 0);
      }

      const filtL = this.mpxFilterEnabled ? this.mpxNotchL.processSample(inL) : inL;
      const filtR = this.mpxFilterEnabled ? this.mpxNotchR.processSample(inR) : inR;

      const driveL = this.recordMuteActive ? 0 : filtL * recGain;
      const driveR = this.recordMuteActive ? 0 : filtR * recGain;

      const encL = this.dolbyBEnabled ? this.dolbyEncL.processSample(driveL) : driveL;
      const encR = this.dolbyBEnabled ? this.dolbyEncR.processSample(driveR) : driveR;

      // Record Mute escribe ruido físico real de circuito de bias + amplificador tras borrado
      const toTapeL = this.recordMuteActive
        ? this.nextGaussianNoise() * this.recMuteNoiseRms
        : this.tapeStageL.processRecordSample(encL);
      const toTapeR = this.recordMuteActive
        ? this.nextGaussianNoise() * this.recMuteNoiseRms
        : this.tapeStageR.processRecordSample(encR);

      const rawIdx = Math.floor(tapeSamplePos);
      if (this.recordMinWriteSampleIdx[0] < 0) {
        this.recordMinWriteSampleIdx[0] = Math.max(0, rawIdx);
        this.recordMinWriteSampleIdx[1] = Math.max(0, rawIdx);
      }
      const minGuardIdx = this.recordMinWriteSampleIdx[0];
      const targetIdx = rawIdx - this.recordCompensationSamples;
      const totalSamples = this.tape.totalSamplesPerTrack;
      for (let ch = 0; ch < 2; ch++) {
        const newFlux = ch === 0 ? toTapeL : toTapeR;
        const prevIdx = this.lastWrittenIdx[ch];
        if (targetIdx >= minGuardIdx && targetIdx < totalSamples) {
          if (prevIdx < 0 || targetIdx <= prevIdx || targetIdx - prevIdx > 16) {
            const ex = this.tape.readSample(ch, targetIdx);
            this.tape.writeSample(ch, targetIdx, ex * this.eraseResidualLinear + newFlux);
          } else {
            const span = targetIdx - prevIdx;
            const prevFlux = this.lastWrittenFlux[ch];
            for (let s = 1; s <= span; s++) {
              const frac = s / span;
              const writeIdx = prevIdx + s;
              if (writeIdx >= minGuardIdx && writeIdx < totalSamples) {
                const ex = this.tape.readSample(ch, writeIdx);
                const interp = prevFlux + (newFlux - prevFlux) * frac;
                this.tape.writeSample(ch, writeIdx, ex * this.eraseResidualLinear + interp);
              }
            }
          }
          this.lastWrittenIdx[ch] = targetIdx;
          this.lastWrittenFlux[ch] = newFlux;
        } else {
          this.lastWrittenIdx[ch] = -1;
          this.lastWrittenFlux[ch] = newFlux;
        }
      }

      // Monitoreo de entrada durante grabación (o silencio de mute)
      this.stepOut.outL = driveL;
      this.stepOut.outR = driveR;
    } else {
      this.lastWrittenIdx[0] = -1;
      this.lastWrittenIdx[1] = -1;
      this.recordMinWriteSampleIdx[0] = -1;
      this.recordMinWriteSampleIdx[1] = -1;
      if (isPlaying) {
        let rawL = cubicHermiteRead(this.tape, 0, tapeSamplePos);
        let rawR = cubicHermiteRead(this.tape, 1, tapeSamplePos);
        if (this.defects.length > 0) {
          const posMeters = this.trSnapScratch.positionMeters;
          const defL = evaluateTapeDefectsAtPosition(this.defects, posMeters, 1, this.defectScratch);
          this.headStageL.updateDynamicHeadGeometry(
            Math.max(0.2, this.trSnapScratch.headEngagement),
            Math.max(BASE_STEREO_SPEED_M_PER_SEC * 0.5, absVel),
            defL.spacingLossSeverity,
            false,
            defL.azimuthLossDb
          );
          rawL = rawL * defL.amplitudeGain + defL.transientThump;

          const defR = evaluateTapeDefectsAtPosition(this.defects, posMeters, 2, this.defectScratch);
          this.headStageR.updateDynamicHeadGeometry(
            Math.max(0.2, this.trSnapScratch.headEngagement),
            Math.max(BASE_STEREO_SPEED_M_PER_SEC * 0.5, absVel),
            defR.spacingLossSeverity,
            false,
            defR.azimuthLossDb
          );
          rawR = rawR * defR.amplitudeGain + defR.transientThump;
        } else {
          const hEng = Math.max(0.2, this.trSnapScratch.headEngagement);
          const hVel = Math.max(BASE_STEREO_SPEED_M_PER_SEC * 0.5, absVel);
          if (this.lastHeadEngL !== hEng || this.lastHeadVelL !== hVel || this.lastHeadSpcL !== 0 || this.lastHeadAzL !== 0) {
            this.lastHeadEngL = hEng;
            this.lastHeadVelL = hVel;
            this.lastHeadSpcL = 0;
            this.lastHeadAzL = 0;
            this.headStageL.updateDynamicHeadGeometry(hEng, hVel, 0, false, 0);
          }
          if (this.lastHeadEngR !== hEng || this.lastHeadVelR !== hVel || this.lastHeadSpcR !== 0 || this.lastHeadAzR !== 0) {
            this.lastHeadEngR = hEng;
            this.lastHeadVelR = hVel;
            this.lastHeadSpcR = 0;
            this.lastHeadAzR = 0;
            this.headStageR.updateDynamicHeadGeometry(hEng, hVel, 0, false, 0);
          }
        }
        const headL = this.headStageL.processPlaybackSample(rawL);
        const headR = this.headStageR.processPlaybackSample(rawR);
        const stageL = this.tapeStageL.processPlaybackSample(headL, isPlaying);
        const stageR = this.tapeStageR.processPlaybackSample(headR, isPlaying);
        const decL = this.dolbyBEnabled ? this.dolbyDecL.processSample(stageL) : stageL;
        const decR = this.dolbyBEnabled ? this.dolbyDecR.processSample(stageR) : stageR;
        this.stepOut.outL = decL * playGain;
        this.stepOut.outR = decR * playGain;
      } else {
        const hEng = Math.max(0.2, this.trSnapScratch.headEngagement);
        const hVel = Math.max(BASE_STEREO_SPEED_M_PER_SEC * 0.5, absVel);
        if (this.lastHeadEngL !== hEng || this.lastHeadVelL !== hVel || this.lastHeadSpcL !== 0 || this.lastHeadAzL !== 0) {
          this.lastHeadEngL = hEng;
          this.lastHeadVelL = hVel;
          this.lastHeadSpcL = 0;
          this.lastHeadAzL = 0;
          this.headStageL.updateDynamicHeadGeometry(hEng, hVel, 0, false, 0);
        }
        if (this.lastHeadEngR !== hEng || this.lastHeadVelR !== hVel || this.lastHeadSpcR !== 0 || this.lastHeadAzR !== 0) {
          this.lastHeadEngR = hEng;
          this.lastHeadVelR = hVel;
          this.lastHeadSpcR = 0;
          this.lastHeadAzR = 0;
          this.headStageR.updateDynamicHeadGeometry(hEng, hVel, 0, false, 0);
        }
        if (st === 'RECORD_READY' || st === 'RECORD_PAUSE') {
          const filtL = this.mpxFilterEnabled ? this.mpxNotchL.processSample(inL) : inL;
          const filtR = this.mpxFilterEnabled ? this.mpxNotchR.processSample(inR) : inR;
          this.stepOut.outL = this.recordMuteActive ? 0 : filtL * recGain;
          this.stepOut.outR = this.recordMuteActive ? 0 : filtR * recGain;
        } else {
          this.stepOut.outL = 0;
          this.stepOut.outR = 0;
        }
      }
    }

    this.meterL.processSample(this.stepOut.outL, Math.abs(this.stepOut.outL) >= NOMINAL_0VU_INTERNAL * 1.9);
    this.meterR.processSample(this.stepOut.outR, Math.abs(this.stepOut.outR) >= NOMINAL_0VU_INTERNAL * 1.9);
    return this.stepOut;
  }
}
