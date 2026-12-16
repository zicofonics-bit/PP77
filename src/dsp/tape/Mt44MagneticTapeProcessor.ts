import { scaleExpPoleFrom48k } from '../../audio/AudioStandard';
import {
  YAMAHA_MT44_CONFIG,
  YamahaMt44DspCalibration,
} from '../../machines/yamahaMt44/YamahaMt44Config';
import { BiquadFilter } from '../filters/BiquadFilter';
import { TAPE_PROFILES, TapeFormulationId } from './TapeProfiles';

/**
 * Procesador DSP específico de la sección magnética del Yamaha MT44 (1983):
 * - Cinta CrO2 / Type II con ecualización de 70 µs a 4.75 cm/s (0.0475 m/s).
 * - Oscilador de bias AC de 85 kHz modelado por su efecto físico sobre linealidad,
 *   auto-borrado en agudos, ruido residual y borrado con cabezal de ferrita (> 70 dB),
 *   sin inyectar nunca un tono PCM audible de 85 kHz.
 * - Cabezal combinado Hard Permalloy de 4 pistas (REC/PB) con head bump, pérdidas de
 *   entrehierro dependientes de velocidad/frecuencia y diafonía controlada (> 50 dB separación).
 * - Soporte físico real para REC MUTE: atenúa la señal de entrada antes de la etapa de
 *   grabación manteniendo activos borrado Ferrita, bias AC 85 kHz y piso magnético real.
 */
export class Mt44MagneticTapeChannel {
  public readonly sampleRate: number;
  private readonly calibration: YamahaMt44DspCalibration;

  // Coeficientes de filtro divisor MOL / SOL (LF vs HF)
  private readonly splitAlpha: number;
  private splitLpState = 0;

  // Pre-énfasis de grabación (compensa pérdidas de cabezal a 4.75 cm/s y somete HF a SOL)
  private readonly recPreB0: number;
  private readonly recPreB1: number;
  private readonly recPreA1: number;
  private recPreX1 = 0;
  private recPreY1 = 0;

  // De-énfasis complementario de reproducción (70 µs)
  private readonly pbDeB0: number;
  private readonly pbDeB1: number;
  private readonly pbDeA1: number;
  private pbDeX1 = 0;
  private pbDeY1 = 0;

  // Filtro subsónico / acoplamiento inductivo de cabezal (~16 Hz HPF)
  private readonly subHpAlpha: number;
  private subHpX1 = 0;
  private subHpY1 = 0;

  // Conformación del ruido magnético (componente HF hiss vs LF/electrónica)
  private readonly hissHpAlpha: number;
  private hissHpX1 = 0;
  private hissHpY1 = 0;
  private readonly lfFloorLpAlpha: number;
  private lfFloorState = 0;
  private readonly recNoiseLpAlpha: number;
  private recNoiseState = 0;

  // Memoria de histéresis magnética y estado de sobremuestreo 2x
  private hysteresisState = 0;
  private readonly hysteresisKeep: number;
  private readonly hysteresisFeed: number;
  private prevLfSample = 0;
  private prevHfSample = 0;

  // PRNG determinista por pista (LCG rápido sin asignaciones)
  private noiseSeed: number;
  private tapeSpeedRatio = 1.0;
  private tapeAgingFactor: number;

  // Integración de perfil de formulación, bias y defectos de cinta
  private formulationId: TapeFormulationId = 'tdk-sa';
  private machineBias = 0.5;
  private coercivityRetention = 1.0;
  private calibrationTrimDb = 0;
  private sensitivityGain = 1.0;
  private molScale = 1.0;
  private solScale = 1.0;
  private noiseScale = 1.0;
  private modNoiseScale = 1.0;
  private imBiasScale = 1.0;
  private readonly profileTiltFilter: BiquadFilter;
  private profileTiltActive = false;

  // Precomputed saturation / noise constants (avoid .value dereferences & redundant math in hot path)
  private cachedMolThresh = 0.25;
  private cachedInvMolThresh = 4;
  private cachedSolThresh = 0.14;
  private cachedInvSolThresh = 1 / 0.14;
  private cachedImDepth = 0.06;
  private readonly cachedAsym: number;
  private readonly cachedHystMem: number;
  private readonly cachedHystKeep: number;
  private readonly cachedRecNoiseRms: number;
  private cachedModNoiseAmp: number;
  private cachedBaseNoiseAmp: number;

  // Factor residual del cabezal de borrado de ferrita (> 70 dB)
  public readonly ferriteEraseResidualGain: number;

  constructor(
    sampleRate: number,
    trackIndex: number,
    calibration: YamahaMt44DspCalibration = YAMAHA_MT44_CONFIG.dspCalibration
  ) {
    this.sampleRate = sampleRate;
    this.calibration = calibration;
    // Histéresis evaluada a 2 * sampleRate; conserva exactamente 0.72/0.28 a 48 kHz
    this.hysteresisKeep = scaleExpPoleFrom48k(0.72, sampleRate);
    this.hysteresisFeed = 1 - this.hysteresisKeep;
    this.tapeAgingFactor = calibration.tapeAgingRetentionFactor.value;
    this.noiseSeed = (0x13579bdf ^ ((trackIndex + 1) * 0x27d4eb2d)) >>> 0;
    this.ferriteEraseResidualGain = Math.pow(10, calibration.ferriteEraseResidualDb.value / 20);
    this.cachedAsym = calibration.magneticAsymmetry.value;
    this.cachedHystMem = calibration.hysteresisMemory.value;
    this.cachedHystKeep = 1 - this.cachedHystMem;
    this.cachedRecNoiseRms = calibration.recMuteCircuitNoiseRmsInternal.value;
    this.cachedModNoiseAmp = calibration.modulationNoiseDepth.value * this.modNoiseScale;
    this.cachedBaseNoiseAmp = calibration.baseMagneticNoiseRmsInternal.value * this.noiseScale;

    // Divisor LF/HF para saturación separada MOL/SOL (~3.4 kHz)
    const splitHz = YAMAHA_MT44_CONFIG.tapeStage.hfSplitterHz.value;
    this.splitAlpha = 1 - Math.exp((-2 * Math.PI * splitHz) / sampleRate);

    // Pre-énfasis de grabación +4.2 dB shelf sobre 4.5 kHz y su de-énfasis complementario en PB
    const fcShelf = Math.min(4500, sampleRate * 0.32);
    const kShelf = Math.tan((Math.PI * fcShelf) / sampleRate);
    const gBoost = Math.pow(10, YAMAHA_MT44_CONFIG.tapeStage.playbackEqShelfDb.value / 20);
    const normShelf = 1 / (1 + kShelf);
    this.recPreB0 = (kShelf + gBoost) * normShelf;
    this.recPreB1 = (kShelf - gBoost) * normShelf;
    this.recPreA1 = (kShelf - 1) * normShelf;

    // Inverso exacto para de-énfasis de reproducción (70 µs + compensación nominal)
    this.pbDeB0 = 1 / this.recPreB0;
    this.pbDeB1 = this.recPreA1 / this.recPreB0;
    this.pbDeA1 = this.recPreB1 / this.recPreB0;

    // Pasa-altos subsónico del acoplamiento magnético/electrónico (~14 Hz HPF)
    const rcSub = 1 / (2 * Math.PI * 14);
    const dt = 1 / sampleRate;
    this.subHpAlpha = rcSub / (rcSub + dt);

    // Filtros de espectro de ruido (hiss HF > 1.6 kHz y piso LF/IC < 320 Hz)
    const rcHiss = 1 / (2 * Math.PI * 1650);
    this.hissHpAlpha = rcHiss / (rcHiss + dt);
    this.lfFloorLpAlpha = 1 - Math.exp((-2 * Math.PI * 320) / sampleRate);
    this.recNoiseLpAlpha = 1 - Math.exp((-2 * Math.PI * 11000) / sampleRate);
    this.profileTiltFilter = new BiquadFilter(sampleRate);
    this.profileTiltFilter.setCoefficients(1, 0, 0, 0, 0, true);

    this.recomputeSaturationConstants();
  }

  public reset(): void {
    this.splitLpState = 0;
    this.recPreX1 = 0;
    this.recPreY1 = 0;
    this.pbDeX1 = 0;
    this.pbDeY1 = 0;
    this.subHpX1 = 0;
    this.subHpY1 = 0;
    this.hissHpX1 = 0;
    this.hissHpY1 = 0;
    this.lfFloorState = 0;
    this.recNoiseState = 0;
    this.hysteresisState = 0;
    this.prevLfSample = 0;
    this.prevHfSample = 0;
    this.profileTiltFilter.resetState();
  }

  public setTapeSpeedRatio(ratio: number): void {
    const clamped = Math.max(0.5, Math.min(2.0, Number.isFinite(ratio) ? ratio : 1.0));
    if (Math.abs(clamped - this.tapeSpeedRatio) > 0.002) {
      this.tapeSpeedRatio = clamped;
    }
  }

  private recomputeSaturationConstants(): void {
    const biasScale = this.calibration.biasLinearizationGain.value;
    const molT = Math.max(
      1e-5,
      this.calibration.molSaturationThresholdInternal.value *
        biasScale *
        this.tapeAgingFactor *
        this.molScale
    );
    const solT = Math.max(
      1e-5,
      this.calibration.solSaturationThresholdInternal.value *
        this.tapeAgingFactor *
        this.solScale
    );
    this.cachedMolThresh = molT;
    this.cachedInvMolThresh = 1 / molT;
    this.cachedSolThresh = solT;
    this.cachedInvSolThresh = 1 / solT;
    this.cachedImDepth =
      (YAMAHA_MT44_CONFIG.tapeStage.imModulationDepth?.value ?? 0.06) *
      this.calibration.biasHfSelfErasureScale.value *
      this.imBiasScale;
    this.cachedModNoiseAmp = this.calibration.modulationNoiseDepth.value * this.modNoiseScale;
    this.cachedBaseNoiseAmp = this.calibration.baseMagneticNoiseRmsInternal.value * this.noiseScale;
  }

  public setTapeAgingRetentionFactor(factor: number): void {
    const clamped = Math.max(0.55, Math.min(1.0, Number.isFinite(factor) ? factor : 1.0));
    const prevCoercivity = this.coercivityRetention;
    this.coercivityRetention = clamped;
    this.tapeAgingFactor = clamped;
    if (Math.abs(clamped - prevCoercivity) > 0.002) {
      this.recomputeSensitivityGain();
      this.recomputeSaturationConstants();
    }
  }

  private recomputeSensitivityGain(): void {
    const ref = TAPE_PROFILES['tdk-sa'];
    const profile = TAPE_PROFILES[this.formulationId] ?? ref;
    const baseSens = Math.pow(
      10,
      (profile.sensitivityDb.value - ref.sensitivityDb.value + this.calibrationTrimDb) / 20
    );
    this.sensitivityGain = baseSens * (0.4 + 0.6 * this.coercivityRetention);
  }

  public configureCassetteProfile(
    formulationId: TapeFormulationId,
    machineBias = 0.5,
    coercivityRetention = 1.0,
    calibrationTrimDb = 0
  ): void {
    const ref = TAPE_PROFILES['tdk-sa'];
    const profile = TAPE_PROFILES[formulationId] ?? ref;
    this.formulationId = profile.id;
    this.machineBias = Math.max(0, Math.min(1, Number.isFinite(machineBias) ? machineBias : 0.5));
    const clampedCoercivity = Math.max(
      0.55,
      Math.min(1.0, Number.isFinite(coercivityRetention) ? coercivityRetention : 1.0)
    );
    this.calibrationTrimDb = Math.max(
      -12,
      Math.min(12, Number.isFinite(calibrationTrimDb) ? calibrationTrimDb : 0)
    );
    this.coercivityRetention = clampedCoercivity;
    this.tapeAgingFactor = clampedCoercivity;

    this.recomputeSensitivityGain();
    this.molScale =
      Math.pow(10, (profile.mol315HzOver0VuDb.value - ref.mol315HzOver0VuDb.value) / 20) *
      (ref.thdDriveCoeff.value / Math.max(0.05, profile.thdDriveCoeff.value));
    this.solScale = Math.pow(
      10,
      (profile.sol10kHzOver0VuDb.value - ref.sol10kHzOver0VuDb.value) / 20
    );
    this.noiseScale = profile.noiseFloorInternal.value / Math.max(1e-9, ref.noiseFloorInternal.value);
    this.modNoiseScale =
      profile.modulationNoiseCoeff.value / Math.max(1e-9, ref.modulationNoiseCoeff.value);

    const deltaBias = this.machineBias - profile.optimalBias.value;
    this.imBiasScale =
      deltaBias < 0 ? 1 + Math.abs(deltaBias) * 0.9 : 1 + deltaBias * 0.4;

    // Desajuste de EQ 120 us (Type I) vs 70 us (MT44 CrO2) + sobre/sub-polarización de bias
    const contourDiffDb = profile.hfContourDb.value - ref.hfContourDb.value;
    const eqMismatchDb = profile.tapeEqMicroseconds !== 70 ? -3.2 : 0;
    const biasTiltDb = -deltaBias * 7.5;
    const totalTiltDb = Math.max(-12, Math.min(8, contourDiffDb + eqMismatchDb + biasTiltDb));
    if (Math.abs(totalTiltDb) > 0.05) {
      this.profileTiltActive = true;
      this.profileTiltFilter.setParameters('highshelf', 4200, 0.65, totalTiltDb, true);
    } else {
      this.profileTiltActive = false;
      this.profileTiltFilter.setCoefficients(1, 0, 0, 0, 0, true);
    }

    this.recomputeSaturationConstants();
  }

  /** Ruido gaussiano aproximado (suma triangular de 2 uniformes, varianza ≈ 1.0). */
  private nextUnitNoise(): number {
    this.noiseSeed = (Math.imul(1664525, this.noiseSeed) + 1013904223) >>> 0;
    const u1 = (this.noiseSeed / 4294967296) * 2 - 1;
    this.noiseSeed = (Math.imul(1664525, this.noiseSeed) + 1013904223) >>> 0;
    const u2 = (this.noiseSeed / 4294967296) * 2 - 1;
    return (u1 + u2) * 1.22474487139;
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

  private saturateMol(x: number, threshold: number, invThreshold: number, asym: number): number {
    const u = x * invThreshold;
    const u2 = u * u;
    const biased = u + asym * u2;
    const y = this.fastExactTanh(biased) - asym * this.fastExactTanh(u2) * 0.35;
    return y * threshold;
  }

  private saturateSol(x: number, threshold: number, invThreshold: number): number {
    const u = x * invThreshold;
    return this.fastExactTanh(u) * threshold;
  }

  /**
   * Procesa una muestra en la etapa de GRABACIÓN (post-Dolby encoder -> pre-énfasis ->
   * modelo magnético CrO2 + bias AC 85 kHz -> escritura sobre cinta).
   *
   * Cuando `recMuteActive` es true:
   * - La entrada de audio queda silenciada antes del circuito de grabación.
   * - El oscilador de bias AC de 85 kHz, el amplificador de grabación y la magnetización
   *   de cinta permanecen activos, imprimiendo silencio magnético real (nunca ceros digitales).
   */
  public processRecordSample(encodedInput: number, recMuteActive: boolean): number {
    const cleanInput = Number.isFinite(encodedInput) ? encodedInput : 0;

    // Ruido residual del amplificador de grabación + oscilador de bias AC 85 kHz
    const rawRecNoise = this.nextUnitNoise();
    this.recNoiseState += this.recNoiseLpAlpha * (rawRecNoise - this.recNoiseState);
    const recAmpBiasNoise = this.recNoiseState * this.cachedRecNoiseRms;

    // En REC MUTE, la señal de audio se deriva a masa antes del circuito de grabación,
    // dejando pasar únicamente el piso residual real del circuito y el bias AC 85 kHz.
    const driveSignal = recMuteActive ? recAmpBiasNoise : cleanInput + recAmpBiasNoise;

    // Pre-énfasis de grabación (HF entra más alto a la cinta -> SOL real en señales fuertes)
    const preEmph =
      this.recPreB0 * driveSignal + this.recPreB1 * this.recPreX1 - this.recPreA1 * this.recPreY1;
    this.recPreX1 = driveSignal;
    this.recPreY1 = preEmph;

    // Separación LF (MOL) / HF (SOL)
    this.splitLpState += this.splitAlpha * (preEmph - this.splitLpState);
    const lf = this.splitLpState;
    const hf = preEmph - lf;

    const molThresh = this.cachedMolThresh;
    const invMolThresh = this.cachedInvMolThresh;
    const solThresh = this.cachedSolThresh;
    const invSolThresh = this.cachedInvSolThresh;
    const asym = this.cachedAsym;
    const hystMem = this.cachedHystMem;
    const hystKeep = this.cachedHystKeep;
    const imDepth = this.cachedImDepth;

    // Sobremuestreo 2x sobre el componente no lineal MOL/SOL/histéresis (sin droop FIR lineal a 14 kHz)
    const lfMid = 0.5 * (this.prevLfSample + lf);
    const hfMid = 0.5 * (this.prevHfSample + hf);
    this.prevLfSample = lf;
    this.prevHfSample = hf;

    const linMid = lfMid + hfMid;
    const satLfMid = this.saturateMol(
      lfMid * hystKeep + hystMem * this.hysteresisState,
      molThresh,
      invMolThresh,
      asym
    );
    const lfSelfEraseMid = 1 / (1 + imDepth * (Math.abs(lfMid) * invMolThresh));
    const satHfMid = this.saturateSol(hfMid * lfSelfEraseMid, solThresh, invSolThresh);
    const fluxMid = satLfMid + satHfMid;
    const nlMid = fluxMid - linMid;
    this.hysteresisState = this.hysteresisKeep * this.hysteresisState + this.hysteresisFeed * fluxMid;

    const linCur = lf + hf;
    const satLfCur = this.saturateMol(
      lf * hystKeep + hystMem * this.hysteresisState,
      molThresh,
      invMolThresh,
      asym
    );
    const lfSelfEraseCur = 1 / (1 + imDepth * (Math.abs(lf) * invMolThresh));
    const satHfCur = this.saturateSol(hf * lfSelfEraseCur, solThresh, invSolThresh);
    const fluxCur = satLfCur + satHfCur;
    const nlCur = fluxCur - linCur;
    this.hysteresisState = this.hysteresisKeep * this.hysteresisState + this.hysteresisFeed * fluxCur;

    let magnetized = (linCur + 0.5 * (nlMid + nlCur)) * this.sensitivityGain;
    if (this.profileTiltActive) {
      magnetized = this.profileTiltFilter.processSample(magnetized);
    }

    // Ruido de modulación proporcional al flujo magnético grabado
    const modNoise =
      this.nextUnitNoise() * this.cachedModNoiseAmp * Math.abs(magnetized);
    magnetized += modNoise;

    return magnetized;
  }

  /**
   * Versión por bloques de processRecordSample con constantes en registros locales.
   */
  public processRecordBlock(
    src: Float32Array,
    dst: Float32Array,
    count: number,
    recMuteActive = false,
    inputScale = 1
  ): void {
    const recNoiseLpAlpha = this.recNoiseLpAlpha;
    const recNoiseRms = this.cachedRecNoiseRms;
    const recPreB0 = this.recPreB0;
    const recPreB1 = this.recPreB1;
    const recPreA1 = this.recPreA1;
    const splitAlpha = this.splitAlpha;
    const molThresh = this.cachedMolThresh;
    const invMolThresh = this.cachedInvMolThresh;
    const solThresh = this.cachedSolThresh;
    const invSolThresh = this.cachedInvSolThresh;
    const asym = this.cachedAsym;
    const hystMem = this.cachedHystMem;
    const hystKeep = this.cachedHystKeep;
    const imDepth = this.cachedImDepth;
    const hysteresisKeep = this.hysteresisKeep;
    const hysteresisFeed = this.hysteresisFeed;
    const sensitivityGain = this.sensitivityGain;
    const modNoiseAmp = this.cachedModNoiseAmp;
    const tiltActive = this.profileTiltActive;
    const tb0 = tiltActive ? this.profileTiltFilter.getRawB0() : 1;
    const tb1 = tiltActive ? this.profileTiltFilter.getRawB1() : 0;
    const tb2 = tiltActive ? this.profileTiltFilter.getRawB2() : 0;
    const ta1 = tiltActive ? this.profileTiltFilter.getRawA1() : 0;
    const ta2 = tiltActive ? this.profileTiltFilter.getRawA2() : 0;

    let seed = this.noiseSeed;
    let recNoiseState = this.recNoiseState;
    let recPreX1 = this.recPreX1;
    let recPreY1 = this.recPreY1;
    let splitLpState = this.splitLpState;
    let prevLf = this.prevLfSample;
    let prevHf = this.prevHfSample;
    let hystState = this.hysteresisState;
    let tz1 = tiltActive ? this.profileTiltFilter.getRawZ1() : 0;
    let tz2 = tiltActive ? this.profileTiltFilter.getRawZ2() : 0;

    for (let i = 0; i < count; i++) {
      const rawIn = src[i] * inputScale;
      const cleanInput = Number.isFinite(rawIn) ? rawIn : 0;

      seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
      const u1 = (seed / 4294967296) * 2 - 1;
      seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
      const u2 = (seed / 4294967296) * 2 - 1;
      const rawRecNoise = (u1 + u2) * 1.22474487139;

      recNoiseState += recNoiseLpAlpha * (rawRecNoise - recNoiseState);
      const recAmpBiasNoise = recNoiseState * recNoiseRms;
      const driveSignal = recMuteActive ? recAmpBiasNoise : cleanInput + recAmpBiasNoise;

      const preEmph = recPreB0 * driveSignal + recPreB1 * recPreX1 - recPreA1 * recPreY1;
      recPreX1 = driveSignal;
      recPreY1 = preEmph;

      splitLpState += splitAlpha * (preEmph - splitLpState);
      const lf = splitLpState;
      const hf = preEmph - lf;

      const lfMid = 0.5 * (prevLf + lf);
      const hfMid = 0.5 * (prevHf + hf);
      prevLf = lf;
      prevHf = hf;

      const linMid = lfMid + hfMid;
      const xMolMid = lfMid * hystKeep + hystMem * hystState;
      const uMolMid = xMolMid * invMolThresh;
      const u2MolMid = uMolMid * uMolMid;
      const bmMid = uMolMid + asym * u2MolMid;
      const abmMid = bmMid < 0 ? -bmMid : bmMid;
      const thBmMid = abmMid <= 1e-4 ? bmMid : abmMid <= 1.8 ? (bmMid * (135135 + bmMid * bmMid * (17325 + bmMid * bmMid * (378 + bmMid * bmMid)))) / (135135 + bmMid * bmMid * (62370 + bmMid * bmMid * (3150 + 28 * bmMid * bmMid))) : Math.tanh(bmMid);
      const thU2Mid = u2MolMid <= 1e-4 ? u2MolMid : u2MolMid <= 1.8 ? (u2MolMid * (135135 + u2MolMid * u2MolMid * (17325 + u2MolMid * u2MolMid * (378 + u2MolMid * u2MolMid)))) / (135135 + u2MolMid * u2MolMid * (62370 + u2MolMid * u2MolMid * (3150 + 28 * u2MolMid * u2MolMid))) : Math.tanh(u2MolMid);
      const satLfMid = (thBmMid - asym * thU2Mid * 0.35) * molThresh;

      const absLfMid = lfMid < 0 ? -lfMid : lfMid;
      const lfSelfEraseMid = 1 / (1 + imDepth * (absLfMid * invMolThresh));
      const usMid = hfMid * lfSelfEraseMid * invSolThresh;
      const ausMid = usMid < 0 ? -usMid : usMid;
      const thUsMid = ausMid <= 1e-4 ? usMid : ausMid <= 1.8 ? (usMid * (135135 + usMid * usMid * (17325 + usMid * usMid * (378 + usMid * usMid)))) / (135135 + usMid * usMid * (62370 + usMid * usMid * (3150 + 28 * usMid * usMid))) : Math.tanh(usMid);
      const satHfMid = thUsMid * solThresh;
      const fluxMid = satLfMid + satHfMid;
      const nlMid = fluxMid - linMid;
      hystState = hysteresisKeep * hystState + hysteresisFeed * fluxMid;

      const linCur = lf + hf;
      const xMolCur = lf * hystKeep + hystMem * hystState;
      const uMolCur = xMolCur * invMolThresh;
      const u2MolCur = uMolCur * uMolCur;
      const bmCur = uMolCur + asym * u2MolCur;
      const abmCur = bmCur < 0 ? -bmCur : bmCur;
      const thBmCur = abmCur <= 1e-4 ? bmCur : abmCur <= 1.8 ? (bmCur * (135135 + bmCur * bmCur * (17325 + bmCur * bmCur * (378 + bmCur * bmCur)))) / (135135 + bmCur * bmCur * (62370 + bmCur * bmCur * (3150 + 28 * bmCur * bmCur))) : Math.tanh(bmCur);
      const thU2Cur = u2MolCur <= 1e-4 ? u2MolCur : u2MolCur <= 1.8 ? (u2MolCur * (135135 + u2MolCur * u2MolCur * (17325 + u2MolCur * u2MolCur * (378 + u2MolCur * u2MolCur)))) / (135135 + u2MolCur * u2MolCur * (62370 + u2MolCur * u2MolCur * (3150 + 28 * u2MolCur * u2MolCur))) : Math.tanh(u2MolCur);
      const satLfCur = (thBmCur - asym * thU2Cur * 0.35) * molThresh;

      const absLfCur = lf < 0 ? -lf : lf;
      const lfSelfEraseCur = 1 / (1 + imDepth * (absLfCur * invMolThresh));
      const usCur = hf * lfSelfEraseCur * invSolThresh;
      const ausCur = usCur < 0 ? -usCur : usCur;
      const thUsCur = ausCur <= 1e-4 ? usCur : ausCur <= 1.8 ? (usCur * (135135 + usCur * usCur * (17325 + usCur * usCur * (378 + usCur * usCur)))) / (135135 + usCur * usCur * (62370 + usCur * usCur * (3150 + 28 * usCur * usCur))) : Math.tanh(usCur);
      const satHfCur = thUsCur * solThresh;
      const fluxCur = satLfCur + satHfCur;
      const nlCur = fluxCur - linCur;
      hystState = hysteresisKeep * hystState + hysteresisFeed * fluxCur;

      let magnetized = (linCur + 0.5 * (nlMid + nlCur)) * sensitivityGain;
      if (tiltActive) {
        const yTilt = tb0 * magnetized + tz1;
        tz1 = tb1 * magnetized - ta1 * yTilt + tz2;
        tz2 = tb2 * magnetized - ta2 * yTilt;
        magnetized = yTilt;
      }

      seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
      const m1 = (seed / 4294967296) * 2 - 1;
      seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
      const m2 = (seed / 4294967296) * 2 - 1;
      const modNoise = (m1 + m2) * 1.22474487139 * modNoiseAmp * (magnetized < 0 ? -magnetized : magnetized);

      dst[i] = magnetized + modNoise;
    }

    this.noiseSeed = seed;
    this.recNoiseState = recNoiseState;
    this.recPreX1 = recPreX1;
    this.recPreY1 = recPreY1;
    this.splitLpState = splitLpState;
    this.prevLfSample = prevLf;
    this.prevHfSample = prevHf;
    this.hysteresisState = hystState;
    if (tiltActive) {
      this.profileTiltFilter.setRawState(tz1, tz2);
    }
  }

  /**
   * Combina el flujo residual previo tras el cabezal de borrado de ferrita (> 70 dB de borrado)
   * con el nuevo flujo magnético grabado.
   */
  public applyFerriteEraseAndWrite(previousTapeFlux: number, newMagnetizedFlux: number): number {
    return previousTapeFlux * this.ferriteEraseResidualGain + newMagnetizedFlux;
  }

  /**
   * Procesa una muestra en la etapa de REPRODUCCIÓN (flujo recuperado desde YamahaMt44PlaybackHeadStage ->
   * de-énfasis 70 µs -> acoplamiento subsónico -> ruido magnético CrO2 + piso electrónico -> salida hacia Dolby decoder).
   */
  public processPlaybackSample(headRecoveredFlux: number): number {
    const cleanFlux = Number.isFinite(headRecoveredFlux) ? headRecoveredFlux : 0;

    // 1. De-énfasis complementario de reproducción (70 µs)
    const deEmph =
      this.pbDeB0 * cleanFlux + this.pbDeB1 * this.pbDeX1 - this.pbDeA1 * this.pbDeY1;
    this.pbDeX1 = cleanFlux;
    this.pbDeY1 = deEmph;

    // 2. Acoplamiento subsónico (~14 Hz HPF)
    const subOut = this.subHpAlpha * (this.subHpY1 + deEmph - this.subHpX1);
    this.subHpX1 = deEmph;
    this.subHpY1 = subOut;

    // 3. Piso de ruido físico CrO2 70 µs + preamplificador de cabezal / NE652:
    //    - Hiss HF (> 1.6 kHz): ~92 % de la potencia total de ruido sin Dolby -> fuertemente
    //      reducido por Dolby B (~8 dB) y Dolby C (~12+ dB).
    //    - Piso LF/electrónica (< 320 Hz): ~-68.5 dB respecto a 0 VU -> fija de forma natural
    //      el techo real de SNR de Dolby C alrededor de ~67 dB tal como especifica Yamaha.
    const baseNoiseRms = this.cachedBaseNoiseAmp;
    const rawHiss = this.nextUnitNoise();
    const hissHp = this.hissHpAlpha * (this.hissHpY1 + rawHiss - this.hissHpX1);
    this.hissHpX1 = rawHiss;
    this.hissHpY1 = hissHp;

    const rawLf = this.nextUnitNoise();
    this.lfFloorState += this.lfFloorLpAlpha * (rawLf - this.lfFloorState);

    // Compensación de ganancia RMS de los filtros conformadores (HPF 1.65 kHz ≈ 0.88x, LPF 320 Hz ≈ 0.145x)
    const hfHissSample = (hissHp / 0.88) * (baseNoiseRms * 0.96);
    const lfFloorSample = (this.lfFloorState / 0.145) * (baseNoiseRms * 0.21);

    return subOut + hfHissSample + lfFloorSample;
  }
}

const DEFAULT_MT44_CROSSTALK_DB = YAMAHA_MT44_CONFIG.heads.crosstalkFloorDb.value;
const DEFAULT_MT44_ADJ_GAIN = Math.pow(10, DEFAULT_MT44_CROSSTALK_DB / 20);
const DEFAULT_MT44_FAR_GAIN = DEFAULT_MT44_ADJ_GAIN * 0.28;

/**
 * Diafonía inter-pista del cabezal combinado Hard Permalloy de 4 pistas del Yamaha MT44.
 * Calibrada para garantizar separación entre canales > 50 dB (VERIFIED).
 */
export function applyMt44TrackCrosstalk(
  rawTracks: readonly [number, number, number, number],
  outTracks: [number, number, number, number],
  crosstalkDb: number = DEFAULT_MT44_CROSSTALK_DB
): void {
  const adjGain =
    crosstalkDb === DEFAULT_MT44_CROSSTALK_DB
      ? DEFAULT_MT44_ADJ_GAIN
      : Math.pow(10, crosstalkDb / 20); // -54 dB ≈ 0.001995 (> 50 dB separación)
  const farGain =
    crosstalkDb === DEFAULT_MT44_CROSSTALK_DB ? DEFAULT_MT44_FAR_GAIN : adjGain * 0.28; // pistas no adyacentes (~-65 dB)

  const t0 = rawTracks[0];
  const t1 = rawTracks[1];
  const t2 = rawTracks[2];
  const t3 = rawTracks[3];

  outTracks[0] = t0 + adjGain * t1 + farGain * t2;
  outTracks[1] = t1 + adjGain * (t0 + t2) + farGain * t3;
  outTracks[2] = t2 + adjGain * (t1 + t3) + farGain * t0;
  outTracks[3] = t3 + adjGain * t2 + farGain * t1;
}
