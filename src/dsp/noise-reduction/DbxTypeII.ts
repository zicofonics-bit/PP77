import { CalibratedParam, param } from '../../machines/Machine';
import { BiquadFilter } from '../filters/BiquadFilter';
import { NOMINAL_0VU_INTERNAL } from '../preamps/TascamPreamp';

export interface DbxTypeIIConfig {
  readonly sidechainHighPassHz: CalibratedParam<number>;
  readonly sidechainLowPassHz: CalibratedParam<number>;
  readonly preEmphasisFreqHz: CalibratedParam<number>;
  readonly preEmphasisGainDb: CalibratedParam<number>;
  readonly rmsAttackMs: CalibratedParam<number>;
  readonly rmsReleaseMs: CalibratedParam<number>;
  readonly compressionRatio: CalibratedParam<number>;
  readonly measured244Curve: CalibratedParam<null>;
}

/**
 * Calibratable DBX Type II prototype configuration (Spec 10.5 & 23).
 * Exact TASCAM 244 hardware curve remains explicitly marked PENDING measurement.
 */
export const DBX_TYPE_II_CONFIG: DbxTypeIIConfig = {
  sidechainHighPassHz: param(45, 'APPROXIMATION', 'Spec 10.2/10.5: Filtro detector Type II pasa-altos'),
  sidechainLowPassHz: param(9500, 'APPROXIMATION', 'Spec 10.2/10.5: Filtro detector Type II pasa-bajos para inmunidad HF de cinta'),
  preEmphasisFreqHz: param(1800, 'APPROXIMATION', 'Spec 10.2/10.5: Preénfasis complementaria DBX Type II'),
  preEmphasisGainDb: param(9.5, 'APPROXIMATION', 'Spec 10.2/10.5: Ganancia shelf de preénfasis/deénfasis'),
  rmsAttackMs: param(12, 'APPROXIMATION', 'Spec 10.2: Dinámica temporal del detector RMS'),
  rmsReleaseMs: param(75, 'APPROXIMATION', 'Spec 10.2: Tiempo de recuperación RMS'),
  compressionRatio: param(2.0, 'VERIFIED', 'Spec 10: Compansión complementaria 2:1 / 1:2 DBX'),
  measured244Curve: param(null, 'PENDING', 'Spec 10.5: Curva exacta medida del CATSAM 244 pendiente'),
};

export interface DbxCalibrationOptions {
  /** Calibration level mismatch in dB (0 = perfectly aligned 0 VU reference). */
  readonly referenceTrimDb?: number;
}

export class DbxTypeIIEncoder {
  private readonly sidechainHp: BiquadFilter;
  private readonly sidechainLp: BiquadFilter;
  private readonly preEmphasis: BiquadFilter;
  private fastSq = 0;
  private rmsSq = 0;
  private readonly rmsFastCoeff: number;
  private readonly rmsAttackCoeff: number;
  private readonly rmsReleaseCoeff: number;
  private readonly refLinear: number;
  private readonly invRefLinear: number;
  private lastGainLinear = 1;

  constructor(sampleRate: number, options?: DbxCalibrationOptions) {
    this.sidechainHp = new BiquadFilter(sampleRate);
    this.sidechainLp = new BiquadFilter(sampleRate);
    this.preEmphasis = new BiquadFilter(sampleRate);
    const trimDb = options?.referenceTrimDb ?? 0;
    this.refLinear = NOMINAL_0VU_INTERNAL * Math.pow(10, trimDb / 20);
    this.invRefLinear = 1 / this.refLinear;

    this.sidechainHp.setParameters('highpass', DBX_TYPE_II_CONFIG.sidechainHighPassHz.value, 0.707, 0, true);
    this.sidechainLp.setParameters('lowpass', DBX_TYPE_II_CONFIG.sidechainLowPassHz.value, 0.707, 0, true);
    this.preEmphasis.setParameters(
      'highshelf',
      DBX_TYPE_II_CONFIG.preEmphasisFreqHz.value,
      0.707,
      DBX_TYPE_II_CONFIG.preEmphasisGainDb.value,
      true
    );

    this.rmsFastCoeff = 1 - Math.exp(-1 / (sampleRate * 0.0025));
    this.rmsAttackCoeff = 1 - Math.exp(-1 / (sampleRate * (DBX_TYPE_II_CONFIG.rmsAttackMs.value / 1000)));
    this.rmsReleaseCoeff = 1 - Math.exp(-1 / (sampleRate * (DBX_TYPE_II_CONFIG.rmsReleaseMs.value / 1000)));
  }

  public getRmsEnvelope(): number {
    return Math.sqrt(this.rmsSq);
  }

  public getLastGainLinear(): number {
    return this.lastGainLinear;
  }

  public reset(): void {
    this.sidechainHp.resetState();
    this.sidechainLp.resetState();
    this.preEmphasis.resetState();
    this.fastSq = 0;
    this.rmsSq = 0;
    this.lastGainLinear = 1;
  }

  public processSample(input: number): number {
    const pre = this.preEmphasis.processSample(input);
    const detSig = this.sidechainLp.processSample(this.sidechainHp.processSample(pre));
    const instSq = detSig * detSig;
    this.fastSq += (instSq - this.fastSq) * this.rmsFastCoeff;
    // Direct 1-pole 12ms attack from instSq; 2.5ms fastSq ripple-gates genuine decays into 75ms rmsReleaseMs
    const coeff = this.fastSq < this.rmsSq * 0.35 ? this.rmsReleaseCoeff : this.rmsAttackCoeff;
    this.rmsSq += (instSq - this.rmsSq) * coeff;

    const rms = Math.max(1e-6, Math.sqrt(this.rmsSq));
    // 2:1 log compression anchored at calibrated 0 VU reference
    const ratio = DBX_TYPE_II_CONFIG.compressionRatio.value;
    const rawGain =
      ratio === 2.0 ? Math.sqrt(this.refLinear / rms) : Math.pow(rms * this.invRefLinear, 1 / ratio - 1);
    const gain = Math.min(18, Math.max(0.05, rawGain));
    this.lastGainLinear = gain;
    return pre * gain;
  }

  public processBlock(
    src: Float32Array,
    dst: Float32Array,
    count: number,
    inputScale = 1
  ): void {
    let i = 0;
    while (
      i < count &&
      (!this.preEmphasis.isSettled() ||
        !this.sidechainHp.isSettled() ||
        !this.sidechainLp.isSettled())
    ) {
      dst[i] = this.processSample(src[i] * inputScale);
      i++;
    }
    if (i >= count) return;

    const pb0 = this.preEmphasis.getRawB0();
    const pb1 = this.preEmphasis.getRawB1();
    const pb2 = this.preEmphasis.getRawB2();
    const pa1 = this.preEmphasis.getRawA1();
    const pa2 = this.preEmphasis.getRawA2();
    let pz1 = this.preEmphasis.getRawZ1();
    let pz2 = this.preEmphasis.getRawZ2();

    const hb0 = this.sidechainHp.getRawB0();
    const hb1 = this.sidechainHp.getRawB1();
    const hb2 = this.sidechainHp.getRawB2();
    const ha1 = this.sidechainHp.getRawA1();
    const ha2 = this.sidechainHp.getRawA2();
    let hz1 = this.sidechainHp.getRawZ1();
    let hz2 = this.sidechainHp.getRawZ2();

    const lb0 = this.sidechainLp.getRawB0();
    const lb1 = this.sidechainLp.getRawB1();
    const lb2 = this.sidechainLp.getRawB2();
    const la1 = this.sidechainLp.getRawA1();
    const la2 = this.sidechainLp.getRawA2();
    let lz1 = this.sidechainLp.getRawZ1();
    let lz2 = this.sidechainLp.getRawZ2();

    const rmsFastCoeff = this.rmsFastCoeff;
    const rmsAttackCoeff = this.rmsAttackCoeff;
    const rmsReleaseCoeff = this.rmsReleaseCoeff;
    const refLinear = this.refLinear;
    const invRefLinear = this.invRefLinear;
    const ratio = DBX_TYPE_II_CONFIG.compressionRatio.value;
    const isRatio2 = ratio === 2.0;
    const ratioExp = 1 / ratio - 1;

    let fastSq = this.fastSq;
    let rmsSq = this.rmsSq;
    let gain = this.lastGainLinear;

    for (; i < count; i++) {
      const x = src[i] * inputScale;
      const pre = pb0 * x + pz1;
      pz1 = pb1 * x - pa1 * pre + pz2;
      pz2 = pb2 * x - pa2 * pre;

      const hp = hb0 * pre + hz1;
      hz1 = hb1 * pre - ha1 * hp + hz2;
      hz2 = hb2 * pre - ha2 * hp;

      const detSig = lb0 * hp + lz1;
      lz1 = lb1 * hp - la1 * detSig + lz2;
      lz2 = lb2 * hp - la2 * detSig;

      const instSq = detSig * detSig;
      fastSq += (instSq - fastSq) * rmsFastCoeff;
      const coeff = fastSq < rmsSq * 0.35 ? rmsReleaseCoeff : rmsAttackCoeff;
      rmsSq += (instSq - rmsSq) * coeff;

      const rms = rmsSq > 1e-12 ? Math.sqrt(rmsSq) : 1e-6;
      const rawGain = isRatio2 ? Math.sqrt(refLinear / rms) : Math.pow(rms * invRefLinear, ratioExp);
      gain = rawGain > 18 ? 18 : rawGain < 0.05 ? 0.05 : rawGain;
      dst[i] = pre * gain;
    }

    this.preEmphasis.setRawState(pz1, pz2);
    this.sidechainHp.setRawState(hz1, hz2);
    this.sidechainLp.setRawState(lz1, lz2);
    this.fastSq = fastSq;
    this.rmsSq = rmsSq;
    this.lastGainLinear = gain;
  }
}

export class DbxTypeIIDecoder {
  private readonly sidechainHp: BiquadFilter;
  private readonly sidechainLp: BiquadFilter;
  private readonly deEmphasis: BiquadFilter;
  private fastSq = 0;
  private rmsSq = 0;
  private readonly rmsFastCoeff: number;
  private readonly rmsAttackCoeff: number;
  private readonly rmsReleaseCoeff: number;
  private readonly refLinear: number;
  private readonly invRefLinear: number;
  private lastGainLinear = 1;

  constructor(sampleRate: number, options?: DbxCalibrationOptions) {
    this.sidechainHp = new BiquadFilter(sampleRate);
    this.sidechainLp = new BiquadFilter(sampleRate);
    this.deEmphasis = new BiquadFilter(sampleRate);
    const trimDb = options?.referenceTrimDb ?? 0;
    this.refLinear = NOMINAL_0VU_INTERNAL * Math.pow(10, trimDb / 20);
    this.invRefLinear = 1 / this.refLinear;

    this.sidechainHp.setParameters('highpass', DBX_TYPE_II_CONFIG.sidechainHighPassHz.value, 0.707, 0, true);
    this.sidechainLp.setParameters('lowpass', DBX_TYPE_II_CONFIG.sidechainLowPassHz.value, 0.707, 0, true);
    this.deEmphasis.setParameters(
      'highshelf',
      DBX_TYPE_II_CONFIG.preEmphasisFreqHz.value,
      0.707,
      -DBX_TYPE_II_CONFIG.preEmphasisGainDb.value,
      true
    );

    this.rmsFastCoeff = 1 - Math.exp(-1 / (sampleRate * 0.0025));
    this.rmsAttackCoeff = 1 - Math.exp(-1 / (sampleRate * (DBX_TYPE_II_CONFIG.rmsAttackMs.value / 1000)));
    this.rmsReleaseCoeff = 1 - Math.exp(-1 / (sampleRate * (DBX_TYPE_II_CONFIG.rmsReleaseMs.value / 1000)));
  }

  public getRmsEnvelope(): number {
    return Math.sqrt(this.rmsSq);
  }

  public getLastGainLinear(): number {
    return this.lastGainLinear;
  }

  public reset(): void {
    this.sidechainHp.resetState();
    this.sidechainLp.resetState();
    this.deEmphasis.resetState();
    this.fastSq = 0;
    this.rmsSq = 0;
    this.lastGainLinear = 1;
  }

  public processSample(tapeSample: number): number {
    const detSig = this.sidechainLp.processSample(this.sidechainHp.processSample(tapeSample));
    const instSq = detSig * detSig;
    this.fastSq += (instSq - this.fastSq) * this.rmsFastCoeff;
    const coeff = this.fastSq < this.rmsSq * 0.35 ? this.rmsReleaseCoeff : this.rmsAttackCoeff;
    this.rmsSq += (instSq - this.rmsSq) * coeff;

    const rms = Math.max(1e-6, Math.sqrt(this.rmsSq));
    // Complementary 1:2 log expansion anchored at calibrated 0 VU reference
    const ratio = DBX_TYPE_II_CONFIG.compressionRatio.value;
    const rawGain =
      ratio === 2.0 ? rms * this.invRefLinear : Math.pow(rms * this.invRefLinear, ratio - 1);
    const gain = Math.min(16, Math.max(0.002, rawGain));
    this.lastGainLinear = gain;
    const expanded = tapeSample * gain;
    return this.deEmphasis.processSample(expanded);
  }
}
