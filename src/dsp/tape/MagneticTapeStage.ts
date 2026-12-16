import type { TapeStageHardwareConfig } from '../../machines/MachineHardwareConfig';
import { BiquadFilter } from '../filters/BiquadFilter';
import { NOMINAL_0VU_INTERNAL } from '../preamps/TascamPreamp';
import { TAPE_PROFILES, TapeFormulationId } from './TapeProfiles';

/**
 * Separates frequency-dependent SOL (HF self-erasure), MOL (LF/mid hysteresis & THD),
 * bias deviation (deltaBias), magnetic compression, and modulation/magnetic noise
 * per Spec 11.1–11.4.
 * Uses selective 2x oversampling in the non-linear hysteresis/saturation stage.
 */
export class MagneticTapeStage {
  private readonly sampleRate: number;
  private profileId: TapeFormulationId = 'tdk-sa';
  private machineBias = 0.5;
  private coercivityRetention = 1.0;

  private readonly solDriveScale: number;
  private readonly noiseScale: number;
  private readonly hysteresisMemory: number;
  private readonly imModulationDepth: number;
  private tapeSpeedRatio = 1.0;
  private deckEqMicroseconds: 70 | 120 | null = null;
  private calibrationTrimDb = 0;

  // Separate frequency bands to model MOL (low/mid) vs SOL (HF self-erasure) independently
  private readonly hfSplitterLp: BiquadFilter;
  private readonly biasTiltFilter: BiquadFilter;
  private readonly playback70usFilter: BiquadFilter;
  private readonly contourFilter: BiquadFilter;

  private prevLowSample = 0;
  private prevHighSample = 0;
  private hysteresisFlux = 0;
  private noiseSeed = 2441982;

  private sensGain = 1;
  private effectiveDrive = 0.2;
  private molCeiling = NOMINAL_0VU_INTERNAL;
  private solCeiling = NOMINAL_0VU_INTERNAL;
  private invMolCeiling = 1 / NOMINAL_0VU_INTERNAL;
  private invSolCeiling = 1 / NOMINAL_0VU_INTERNAL;
  private molKPlusDivCeil = 1 / NOMINAL_0VU_INTERNAL;
  private molKMinusDivCeil = 1 / NOMINAL_0VU_INTERNAL;
  private molScalePlus = NOMINAL_0VU_INTERNAL;
  private molScaleMinus = NOMINAL_0VU_INTERNAL;
  private solBaseDrive = 0.29;
  private solKPlusDivCeil = 1 / NOMINAL_0VU_INTERNAL;
  private solKMinusDivCeil = 1 / NOMINAL_0VU_INTERNAL;
  private solScalePlus = NOMINAL_0VU_INTERNAL;
  private solScaleMinus = NOMINAL_0VU_INTERNAL;
  private baseNoiseAmp = 0;
  private modNoiseAmp = 0;

  constructor(sampleRate: number, stageConfig?: TapeStageHardwareConfig, trackIndex = 0) {
    this.sampleRate = sampleRate;
    // Track 0 preserves legacy 2441982 seed while tracks 1..3 use uncorrelated deterministic seeds
    this.noiseSeed = trackIndex === 0 ? 2441982 : (2441982 + trackIndex * 2654435761) >>> 0;
    const hfSplitterHz = stageConfig?.hfSplitterHz.value ?? 3200;
    const playbackEqCornerHz = stageConfig?.playbackEqCornerHz.value ?? 2274;
    const playbackEqShelfDb = stageConfig?.playbackEqShelfDb.value ?? -1.5;
    this.solDriveScale = stageConfig?.solDriveScale.value ?? 1.45;
    this.noiseScale = stageConfig?.noiseScale.value ?? 1.0;
    this.hysteresisMemory = stageConfig?.hysteresisMemory?.value ?? 0;
    this.imModulationDepth = stageConfig?.imModulationDepth?.value ?? 0;

    this.hfSplitterLp = new BiquadFilter(sampleRate);
    this.biasTiltFilter = new BiquadFilter(sampleRate);
    this.playback70usFilter = new BiquadFilter(sampleRate);
    this.contourFilter = new BiquadFilter(sampleRate);

    this.hfSplitterLp.setParameters('lowpass', hfSplitterHz, 0.707, 0, true);
    // 70 µs tape EQ: subtle calibrated shelf balancing record pre-emphasis & Permalloy head response
    this.playback70usFilter.setParameters('highshelf', playbackEqCornerHz, 0.707, playbackEqShelfDb, true);
    this.reconfigureBiasAndProfile(true);
  }

  public configure(
    profileId: TapeFormulationId,
    machineBias: number,
    coercivityRetention = 1.0,
    deckEqMicroseconds?: 70 | 120 | null,
    calibrationTrimDb?: number
  ): void {
    const nextDeckEq = deckEqMicroseconds === undefined ? this.deckEqMicroseconds : deckEqMicroseconds;
    const nextCalTrim =
      calibrationTrimDb === undefined
        ? this.calibrationTrimDb
        : Math.max(-12, Math.min(12, Number.isFinite(calibrationTrimDb) ? calibrationTrimDb : 0));
    const changed =
      this.profileId !== profileId ||
      Math.abs(this.machineBias - machineBias) > 1e-4 ||
      Math.abs(this.coercivityRetention - coercivityRetention) > 1e-4 ||
      this.deckEqMicroseconds !== nextDeckEq ||
      Math.abs(this.calibrationTrimDb - nextCalTrim) > 1e-4;
    this.profileId = profileId;
    this.machineBias = Math.max(0, Math.min(1, machineBias));
    this.coercivityRetention = Math.max(0.25, Math.min(1.0, coercivityRetention));
    this.deckEqMicroseconds = nextDeckEq;
    this.calibrationTrimDb = nextCalTrim;
    if (changed) {
      this.reconfigureBiasAndProfile(false);
    }
  }

  public setTapeSpeedRatio(ratio: number): void {
    const clamped = Math.max(0.45, Math.min(1.5, ratio));
    if (Math.abs(clamped - this.tapeSpeedRatio) > 1e-4) {
      this.tapeSpeedRatio = clamped;
      this.reconfigureBiasAndProfile(false);
    }
  }

  public getTapeSpeedRatio(): number {
    return this.tapeSpeedRatio;
  }

  public setTapeAgingRetentionFactor(factor: number): void {
    const clamped = Math.max(0.25, Math.min(1.0, Number.isFinite(factor) ? factor : 1.0));
    if (Math.abs(clamped - this.coercivityRetention) > 1e-4) {
      this.coercivityRetention = clamped;
      this.reconfigureBiasAndProfile(false);
    }
  }

  private reconfigureBiasAndProfile(immediate: boolean): void {
    const profile = TAPE_PROFILES[this.profileId] ?? TAPE_PROFILES['tdk-sa'];
    const deltaBias = this.machineBias - profile.optimalBias.value;
    // Under-bias boosts HF slightly (+dB) while increasing distortion; over-bias softens HF (-dB)
    const biasHfDb = -deltaBias * 9.0;
    const activeDeckEq = this.deckEqMicroseconds ?? 70;
    // Matched 120 µs or 70 µs yields 0 dB mismatch; 120 µs tape on 70 µs deck rolls HF (-1.4 dB), reverse lifts HF (+1.4 dB)
    const eqMismatchDb =
      activeDeckEq === profile.tapeEqMicroseconds
        ? 0
        : activeDeckEq === 70
        ? -1.4
        : 1.4;
    // APPROXIMATION: at half speed (1-7/8 ips = 0.5x), slower oxide velocity lowers HF headroom and adds ~2.8 dB HF rolloff contour
    const speedContourDb = this.tapeSpeedRatio < 0.75 ? -2.8 * (1 - this.tapeSpeedRatio) * 2 : 0;
    const speedSolMultiplier = this.tapeSpeedRatio < 0.75 ? 1.25 : 1.0;
    const speedNoiseMultiplier = this.tapeSpeedRatio < 0.75 ? 1.12 : 1.0;

    this.biasTiltFilter.setParameters('highshelf', 5500, 0.707, biasHfDb, immediate);
    this.contourFilter.setParameters(
      'highshelf',
      3800,
      0.707,
      profile.hfContourDb.value + eqMismatchDb + speedContourDb,
      immediate
    );
    this.sensGain =
      Math.pow(10, (profile.sensitivityDb.value + this.calibrationTrimDb) / 20) *
      this.coercivityRetention;
    // Type I ferric oxide recorded at 70 µs High Bias keeps elevated saturation nonlinearity
    const ferricDriveFactor =
      profile.tapeType === 'I' && activeDeckEq === 70
        ? 1.0
        : Math.max(0.55, 1 - deltaBias * 0.85);
    this.effectiveDrive = Math.max(0.08, profile.thdDriveCoeff.value * ferricDriveFactor);
    this.molCeiling = NOMINAL_0VU_INTERNAL * Math.pow(10, profile.mol315HzOver0VuDb.value / 20);
    this.solCeiling = NOMINAL_0VU_INTERNAL * Math.pow(10, profile.sol10kHzOver0VuDb.value / 20);
    this.invMolCeiling = 1 / this.molCeiling;
    this.invSolCeiling = 1 / this.solCeiling;

    const molK = 1 + this.effectiveDrive;
    const molAsym = Math.min(0.28, 0.045 * this.effectiveDrive);
    const molKPlus = molK * (1 + molAsym);
    const molKMinus = molK * (1 - molAsym);
    this.molKPlusDivCeil = molKPlus * this.invMolCeiling;
    this.molKMinusDivCeil = molKMinus * this.invMolCeiling;
    this.molScalePlus = this.molCeiling / molKPlus;
    this.molScaleMinus = this.molCeiling / molKMinus;

    this.solBaseDrive = this.effectiveDrive * this.solDriveScale * speedSolMultiplier;
    const solK = 1 + this.solBaseDrive;
    const solAsym = Math.min(0.28, 0.045 * this.solBaseDrive);
    const solKPlus = solK * (1 + solAsym);
    const solKMinus = solK * (1 - solAsym);
    this.solKPlusDivCeil = solKPlus * this.invSolCeiling;
    this.solKMinusDivCeil = solKMinus * this.invSolCeiling;
    this.solScalePlus = this.solCeiling / solKPlus;
    this.solScaleMinus = this.solCeiling / solKMinus;

    this.baseNoiseAmp = profile.noiseFloorInternal.value * this.noiseScale * speedNoiseMultiplier;
    this.modNoiseAmp = profile.modulationNoiseCoeff.value * this.noiseScale * speedNoiseMultiplier;
  }

  public reset(): void {
    this.hfSplitterLp.resetState();
    this.biasTiltFilter.resetState();
    this.playback70usFilter.resetState();
    this.contourFilter.resetState();
    this.prevLowSample = 0;
    this.prevHighSample = 0;
    this.hysteresisFlux = 0;
  }

  private nextNoise(): number {
    this.noiseSeed = (this.noiseSeed * 1664525 + 1013904223) >>> 0;
    return (this.noiseSeed / 0xffffffff) * 2 - 1;
  }

  private fastExactTanh(x: number): number {
    const ax = x < 0 ? -x : x;
    if (ax <= 1e-4) return x;
    if (ax <= 1.8) {
      const x2 = x * x;
      return (
        (x * (135135 + x2 * (17325 + x2 * (378 + x2)))) /
        (135135 + x2 * (62370 + x2 * (3150 + 28 * x2)))
      );
    }
    return Math.tanh(x);
  }

  private saturatingCurvePrecomputed(
    x: number,
    kPlusDivCeil: number,
    kMinusDivCeil: number,
    scalePlus: number,
    scaleMinus: number
  ): number {
    if (x === 0) return 0;
    if (x >= 0) {
      const u = x * kPlusDivCeil;
      if (u < 1e-6) return x;
      return this.fastExactTanh(u) * scalePlus;
    }
    const u = x * kMinusDivCeil;
    if (u > -1e-6) return x;
    return this.fastExactTanh(u) * scaleMinus;
  }

  private saturatingCurveWithDrive(x: number, ceiling: number, invCeiling: number, driveCoeff: number): number {
    if (x === 0) return 0;
    const norm = x * invCeiling;
    const k = 1 + driveCoeff;
    const asym = Math.min(0.28, 0.045 * driveCoeff);
    const kBranch = norm >= 0 ? k * (1 + asym) : k * (1 - asym);
    const u = norm * kBranch;
    if (u > -1e-6 && u < 1e-6) return x;
    return (this.fastExactTanh(u) / kBranch) * ceiling;
  }

  /**
   * Record-side magnetic imprint onto tape medium (after DBX Encoder & Record Amp).
   */
  public processRecordSample(input: number): number {
    const preTilted = this.biasTiltFilter.processSample(input * this.sensGain);
    const lowBand = this.hfSplitterLp.processSample(preTilted);
    const highBand = preTilted - lowBand;

    // 2x oversampled MOL saturation (low/mid)
    const midLow = 0.5 * (this.prevLowSample + lowBand);
    const satLowRaw =
      0.5 *
      (this.saturatingCurvePrecomputed(
        midLow,
        this.molKPlusDivCeil,
        this.molKMinusDivCeil,
        this.molScalePlus,
        this.molScaleMinus
      ) +
        this.saturatingCurvePrecomputed(
          lowBand,
          this.molKPlusDivCeil,
          this.molKMinusDivCeil,
          this.molScalePlus,
          this.molScaleMinus
        ));
    this.prevLowSample = lowBand;

    // Optional magnetic hysteresis remanence memory when enabled by machine stageConfig
    let satLow = satLowRaw;
    if (this.hysteresisMemory > 0) {
      this.hysteresisFlux =
        this.hysteresisFlux * (1 - this.hysteresisMemory) + satLowRaw * this.hysteresisMemory;
      satLow = satLowRaw * (1 - this.hysteresisMemory * 0.25) + this.hysteresisFlux * (this.hysteresisMemory * 0.25);
    }

    // 2x oversampled SOL level-dependent HF compression / self-erasure + LF flux IM
    const midHigh = 0.5 * (this.prevHighSample + highBand);
    let satHigh: number;
    if (this.imModulationDepth > 0) {
      const solDrive = this.solBaseDrive * (1 + Math.abs(satLow) * this.invMolCeiling * this.imModulationDepth);
      satHigh =
        0.5 *
        (this.saturatingCurveWithDrive(midHigh, this.solCeiling, this.invSolCeiling, solDrive) +
          this.saturatingCurveWithDrive(highBand, this.solCeiling, this.invSolCeiling, solDrive));
    } else {
      satHigh =
        0.5 *
        (this.saturatingCurvePrecomputed(
          midHigh,
          this.solKPlusDivCeil,
          this.solKMinusDivCeil,
          this.solScalePlus,
          this.solScaleMinus
        ) +
          this.saturatingCurvePrecomputed(
            highBand,
            this.solKPlusDivCeil,
            this.solKMinusDivCeil,
            this.solScalePlus,
            this.solScaleMinus
          ));
    }
    this.prevHighSample = highBand;

    return satLow + satHigh;
  }

  /**
   * High-speed hoisted block version of processRecordSample (identical sample-by-sample output).
   */
  public processRecordBlock(
    src: Float32Array,
    dst: Float32Array,
    count: number,
    inputScale = 1
  ): void {
    let i = 0;
    while (
      i < count &&
      (!this.biasTiltFilter.isSettled() || !this.hfSplitterLp.isSettled())
    ) {
      dst[i] = this.processRecordSample(src[i] * inputScale);
      i++;
    }
    if (i >= count) return;

    const sensGainScale = this.sensGain * inputScale;
    const tb0 = this.biasTiltFilter.getRawB0();
    const tb1 = this.biasTiltFilter.getRawB1();
    const tb2 = this.biasTiltFilter.getRawB2();
    const ta1 = this.biasTiltFilter.getRawA1();
    const ta2 = this.biasTiltFilter.getRawA2();
    let tz1 = this.biasTiltFilter.getRawZ1();
    let tz2 = this.biasTiltFilter.getRawZ2();

    const lb0 = this.hfSplitterLp.getRawB0();
    const lb1 = this.hfSplitterLp.getRawB1();
    const lb2 = this.hfSplitterLp.getRawB2();
    const la1 = this.hfSplitterLp.getRawA1();
    const la2 = this.hfSplitterLp.getRawA2();
    let lz1 = this.hfSplitterLp.getRawZ1();
    let lz2 = this.hfSplitterLp.getRawZ2();

    const molKp = this.molKPlusDivCeil;
    const molKm = this.molKMinusDivCeil;
    const molSp = this.molScalePlus;
    const molSm = this.molScaleMinus;
    const solKp = this.solKPlusDivCeil;
    const solKm = this.solKMinusDivCeil;
    const solSp = this.solScalePlus;
    const solSm = this.solScaleMinus;
    const solCeil = this.solCeiling;
    const invSolCeil = this.invSolCeiling;
    const solBase = this.solBaseDrive;
    const invMolCeil = this.invMolCeiling;
    const hystMem = this.hysteresisMemory;
    const hystKeep = 1 - hystMem;
    const hystBlend = hystMem * 0.25;
    const hystDirect = 1 - hystBlend;
    const imDepth = this.imModulationDepth;

    let prevLow = this.prevLowSample;
    let prevHigh = this.prevHighSample;
    let hystFlux = this.hysteresisFlux;

    if (hystMem === 0 && imDepth === 0) {
      for (; i < count; i++) {
        const xIn = src[i] * sensGainScale;
        const preTilted = tb0 * xIn + tz1;
        tz1 = tb1 * xIn - ta1 * preTilted + tz2;
        tz2 = tb2 * xIn - ta2 * preTilted;

        const lowBand = lb0 * preTilted + lz1;
        lz1 = lb1 * preTilted - la1 * lowBand + lz2;
        lz2 = lb2 * preTilted - la2 * lowBand;
        const highBand = preTilted - lowBand;

        const midLow = 0.5 * (prevLow + lowBand);
        const isPos1 = midLow >= 0;
        const u1 = midLow * (isPos1 ? molKp : molKm);
        const au1 = u1 < 0 ? -u1 : u1;
        let th1: number;
        if (au1 <= 1.8) {
          const u2 = u1 * u1;
          th1 = (u1 * (135135 + u2 * (17325 + u2 * (378 + u2)))) / (135135 + u2 * (62370 + u2 * (3150 + 28 * u2)));
        } else {
          th1 = Math.tanh(u1);
        }
        const s1 = th1 * (isPos1 ? molSp : molSm);

        const isPos2 = lowBand >= 0;
        const u2v = lowBand * (isPos2 ? molKp : molKm);
        const au2 = u2v < 0 ? -u2v : u2v;
        let th2: number;
        if (au2 <= 1.8) {
          const u2 = u2v * u2v;
          th2 = (u2v * (135135 + u2 * (17325 + u2 * (378 + u2)))) / (135135 + u2 * (62370 + u2 * (3150 + 28 * u2)));
        } else {
          th2 = Math.tanh(u2v);
        }
        const s2 = th2 * (isPos2 ? molSp : molSm);
        const satLow = 0.5 * (s1 + s2);
        prevLow = lowBand;

        const midHigh = 0.5 * (prevHigh + highBand);
        const isPos3 = midHigh >= 0;
        const u3 = midHigh * (isPos3 ? solKp : solKm);
        const au3 = u3 < 0 ? -u3 : u3;
        let th3: number;
        if (au3 <= 1.8) {
          const u2 = u3 * u3;
          th3 = (u3 * (135135 + u2 * (17325 + u2 * (378 + u2)))) / (135135 + u2 * (62370 + u2 * (3150 + 28 * u2)));
        } else {
          th3 = Math.tanh(u3);
        }
        const s3 = th3 * (isPos3 ? solSp : solSm);

        const isPos4 = highBand >= 0;
        const u4 = highBand * (isPos4 ? solKp : solKm);
        const au4 = u4 < 0 ? -u4 : u4;
        let th4: number;
        if (au4 <= 1.8) {
          const u2 = u4 * u4;
          th4 = (u4 * (135135 + u2 * (17325 + u2 * (378 + u2)))) / (135135 + u2 * (62370 + u2 * (3150 + 28 * u2)));
        } else {
          th4 = Math.tanh(u4);
        }
        const s4 = th4 * (isPos4 ? solSp : solSm);
        prevHigh = highBand;

        dst[i] = satLow + 0.5 * (s3 + s4);
      }
    } else {
      for (; i < count; i++) {
        const xIn = src[i] * sensGainScale;
        const preTilted = tb0 * xIn + tz1;
        tz1 = tb1 * xIn - ta1 * preTilted + tz2;
        tz2 = tb2 * xIn - ta2 * preTilted;

        const lowBand = lb0 * preTilted + lz1;
        lz1 = lb1 * preTilted - la1 * lowBand + lz2;
        lz2 = lb2 * preTilted - la2 * lowBand;
        const highBand = preTilted - lowBand;

        const midLow = 0.5 * (prevLow + lowBand);
        const isPos1 = midLow >= 0;
        const u1 = midLow * (isPos1 ? molKp : molKm);
        const au1 = u1 < 0 ? -u1 : u1;
        let th1: number;
        if (au1 <= 1.8) {
          const u2 = u1 * u1;
          th1 = (u1 * (135135 + u2 * (17325 + u2 * (378 + u2)))) / (135135 + u2 * (62370 + u2 * (3150 + 28 * u2)));
        } else {
          th1 = Math.tanh(u1);
        }
        const s1 = th1 * (isPos1 ? molSp : molSm);

        const isPos2 = lowBand >= 0;
        const u2v = lowBand * (isPos2 ? molKp : molKm);
        const au2 = u2v < 0 ? -u2v : u2v;
        let th2: number;
        if (au2 <= 1.8) {
          const u2 = u2v * u2v;
          th2 = (u2v * (135135 + u2 * (17325 + u2 * (378 + u2)))) / (135135 + u2 * (62370 + u2 * (3150 + 28 * u2)));
        } else {
          th2 = Math.tanh(u2v);
        }
        const s2 = th2 * (isPos2 ? molSp : molSm);
        const satLowRaw = 0.5 * (s1 + s2);
        prevLow = lowBand;

        let satLow = satLowRaw;
        if (hystMem > 0) {
          hystFlux = hystFlux * hystKeep + satLowRaw * hystMem;
          satLow = satLowRaw * hystDirect + hystFlux * hystBlend;
        }

        const midHigh = 0.5 * (prevHigh + highBand);
        let satHigh: number;
        if (imDepth > 0) {
          const solDrive = solBase * (1 + (satLow < 0 ? -satLow : satLow) * invMolCeil * imDepth);
          const k = 1 + solDrive;
          const asym = 0.28 < 0.045 * solDrive ? 0.28 : 0.045 * solDrive;
          const kPlus = k * (1 + asym);
          const kMinus = k * (1 - asym);

          const kb1 = midHigh >= 0 ? kPlus : kMinus;
          const uh1 = midHigh * invSolCeil * kb1;
          const auh1 = uh1 < 0 ? -uh1 : uh1;
          let thh1: number;
          if (auh1 <= 1.8) {
            const u2 = uh1 * uh1;
            thh1 = (uh1 * (135135 + u2 * (17325 + u2 * (378 + u2)))) / (135135 + u2 * (62370 + u2 * (3150 + 28 * u2)));
          } else {
            thh1 = Math.tanh(uh1);
          }
          const sh1 = (thh1 / kb1) * solCeil;

          const kb2 = highBand >= 0 ? kPlus : kMinus;
          const uh2 = highBand * invSolCeil * kb2;
          const auh2 = uh2 < 0 ? -uh2 : uh2;
          let thh2: number;
          if (auh2 <= 1.8) {
            const u2 = uh2 * uh2;
            thh2 = (uh2 * (135135 + u2 * (17325 + u2 * (378 + u2)))) / (135135 + u2 * (62370 + u2 * (3150 + 28 * u2)));
          } else {
            thh2 = Math.tanh(uh2);
          }
          const sh2 = (thh2 / kb2) * solCeil;
          satHigh = 0.5 * (sh1 + sh2);
        } else {
          const isPos3 = midHigh >= 0;
          const u3 = midHigh * (isPos3 ? solKp : solKm);
          const au3 = u3 < 0 ? -u3 : u3;
          let th3: number;
          if (au3 <= 1.8) {
            const u2 = u3 * u3;
            th3 = (u3 * (135135 + u2 * (17325 + u2 * (378 + u2)))) / (135135 + u2 * (62370 + u2 * (3150 + 28 * u2)));
          } else {
            th3 = Math.tanh(u3);
          }
          const sh1 = th3 * (isPos3 ? solSp : solSm);

          const isPos4 = highBand >= 0;
          const u4 = highBand * (isPos4 ? solKp : solKm);
          const au4 = u4 < 0 ? -u4 : u4;
          let th4: number;
          if (au4 <= 1.8) {
            const u2 = u4 * u4;
            th4 = (u4 * (135135 + u2 * (17325 + u2 * (378 + u2)))) / (135135 + u2 * (62370 + u2 * (3150 + 28 * u2)));
          } else {
            th4 = Math.tanh(u4);
          }
          const sh2 = th4 * (isPos4 ? solSp : solSm);
          satHigh = 0.5 * (sh1 + sh2);
        }
        prevHigh = highBand;

        dst[i] = satLow + satHigh;
      }
    }

    this.biasTiltFilter.setRawState(tz1, tz2);
    this.hfSplitterLp.setRawState(lz1, lz2);
    this.prevLowSample = prevLow;
    this.prevHighSample = prevHigh;
    this.hysteresisFlux = hystFlux;
  }

  /**
   * Playback-side tape medium output (magnetic noise + modulation noise + 70us de-emphasis),
   * strictly BEFORE DBX Decoder (Spec 5.2 & 10.4).
   */
  public processPlaybackSample(rawTapeSample: number, isTapeMoving: boolean): number {
    if (!isTapeMoving) return 0;

    // Base magnetic noise + signal-correlated modulation noise (Spec 11.1 & 11.3)
    const baseNoise = this.nextNoise() * this.baseNoiseAmp;
    const modNoise =
      this.nextNoise() * Math.abs(rawTapeSample) * this.modNoiseAmp;

    const eqSignal = this.playback70usFilter.processSample(
      this.contourFilter.processSample(rawTapeSample)
    );

    return eqSignal + baseNoise + modNoise;
  }

  public getSampleRate(): number {
    return this.sampleRate;
  }

  public getMolCeiling(): number {
    return this.molCeiling;
  }
}
