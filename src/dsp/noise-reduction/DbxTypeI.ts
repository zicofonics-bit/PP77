import { CalibratedParam, param } from '../../machines/Machine';
import { BiquadFilter } from '../filters/BiquadFilter';
import { NOMINAL_0VU_INTERNAL } from '../preamps/TascamPreamp';

export interface DbxTypeIConfig {
  readonly sidechainHighPassHz: CalibratedParam<number>;
  readonly sidechainLowPassHz: CalibratedParam<number>;
  readonly preEmphasisFreqHz: CalibratedParam<number>;
  readonly preEmphasisGainDb: CalibratedParam<number>;
  readonly rmsAttackMs: CalibratedParam<number>;
  readonly rmsReleaseMs: CalibratedParam<number>;
  readonly compressionRatio: CalibratedParam<number>;
}

/**
 * Wideband dbx Type I noise reduction profile (Akai MG1212 @ 7.5 / 3.75 ips over 1/2" MK20 tape).
 * Unlike dbx Type II (narrower 45Hz–9.5kHz detector designed for 1-7/8 ips cassette),
 * dbx Type I uses full-bandwidth 20Hz–20kHz RMS detection for high-speed studio formats.
 */
export const DBX_TYPE_I_CONFIG: DbxTypeIConfig = {
  sidechainHighPassHz: param(20, 'VERIFIED', 'dbx Type I: detector wideband subsónico 20 Hz'),
  sidechainLowPassHz: param(20000, 'VERIFIED', 'dbx Type I: detector wideband 20 kHz para velocidades de estudio'),
  preEmphasisFreqHz: param(1600, 'APPROXIMATION', 'dbx Type I: shelf de preénfasis/deénfasis studio'),
  preEmphasisGainDb: param(8.0, 'APPROXIMATION', 'dbx Type I: curva más suave (+8 dB) adecuada para 7.5 ips'),
  rmsAttackMs: param(10, 'APPROXIMATION', 'dbx Type I: constante de ataque RMS'),
  rmsReleaseMs: param(68, 'APPROXIMATION', 'dbx Type I: constante de recuperación RMS'),
  compressionRatio: param(2.0, 'VERIFIED', 'dbx Type I: compansión lineal logarítmica 2:1 / 1:2'),
};

export interface DbxTypeICalibrationOptions {
  readonly referenceTrimDb?: number;
}

export class DbxTypeIEncoder {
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

  constructor(sampleRate: number, options?: DbxTypeICalibrationOptions) {
    this.sidechainHp = new BiquadFilter(sampleRate);
    this.sidechainLp = new BiquadFilter(sampleRate);
    this.preEmphasis = new BiquadFilter(sampleRate);
    const trimDb = options?.referenceTrimDb ?? 0;
    this.refLinear = NOMINAL_0VU_INTERNAL * Math.pow(10, trimDb / 20);
    this.invRefLinear = 1 / this.refLinear;

    const lpHz = Math.min(sampleRate * 0.45, DBX_TYPE_I_CONFIG.sidechainLowPassHz.value);
    this.sidechainHp.setParameters('highpass', DBX_TYPE_I_CONFIG.sidechainHighPassHz.value, 0.707, 0, true);
    this.sidechainLp.setParameters('lowpass', lpHz, 0.707, 0, true);
    this.preEmphasis.setParameters(
      'highshelf',
      DBX_TYPE_I_CONFIG.preEmphasisFreqHz.value,
      0.707,
      DBX_TYPE_I_CONFIG.preEmphasisGainDb.value,
      true
    );

    this.rmsFastCoeff = 1 - Math.exp(-1 / (sampleRate * 0.002));
    this.rmsAttackCoeff = 1 - Math.exp(-1 / (sampleRate * (DBX_TYPE_I_CONFIG.rmsAttackMs.value / 1000)));
    this.rmsReleaseCoeff = 1 - Math.exp(-1 / (sampleRate * (DBX_TYPE_I_CONFIG.rmsReleaseMs.value / 1000)));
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
    const coeff = this.fastSq < this.rmsSq * 0.35 ? this.rmsReleaseCoeff : this.rmsAttackCoeff;
    this.rmsSq += (instSq - this.rmsSq) * coeff;

    const rms = Math.max(1e-6, Math.sqrt(this.rmsSq));
    const ratio = DBX_TYPE_I_CONFIG.compressionRatio.value;
    const rawGain =
      ratio === 2.0 ? Math.sqrt(this.refLinear / rms) : Math.pow(rms * this.invRefLinear, 1 / ratio - 1);
    const gain = Math.min(18, Math.max(0.05, rawGain));
    this.lastGainLinear = gain;
    return pre * gain;
  }
}

export class DbxTypeIDecoder {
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

  constructor(sampleRate: number, options?: DbxTypeICalibrationOptions) {
    this.sidechainHp = new BiquadFilter(sampleRate);
    this.sidechainLp = new BiquadFilter(sampleRate);
    this.deEmphasis = new BiquadFilter(sampleRate);
    const trimDb = options?.referenceTrimDb ?? 0;
    this.refLinear = NOMINAL_0VU_INTERNAL * Math.pow(10, trimDb / 20);
    this.invRefLinear = 1 / this.refLinear;

    const lpHz = Math.min(sampleRate * 0.45, DBX_TYPE_I_CONFIG.sidechainLowPassHz.value);
    this.sidechainHp.setParameters('highpass', DBX_TYPE_I_CONFIG.sidechainHighPassHz.value, 0.707, 0, true);
    this.sidechainLp.setParameters('lowpass', lpHz, 0.707, 0, true);
    this.deEmphasis.setParameters(
      'highshelf',
      DBX_TYPE_I_CONFIG.preEmphasisFreqHz.value,
      0.707,
      -DBX_TYPE_I_CONFIG.preEmphasisGainDb.value,
      true
    );

    this.rmsFastCoeff = 1 - Math.exp(-1 / (sampleRate * 0.002));
    this.rmsAttackCoeff = 1 - Math.exp(-1 / (sampleRate * (DBX_TYPE_I_CONFIG.rmsAttackMs.value / 1000)));
    this.rmsReleaseCoeff = 1 - Math.exp(-1 / (sampleRate * (DBX_TYPE_I_CONFIG.rmsReleaseMs.value / 1000)));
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
    const ratio = DBX_TYPE_I_CONFIG.compressionRatio.value;
    const rawGain =
      ratio === 2.0 ? rms * this.invRefLinear : Math.pow(rms * this.invRefLinear, ratio - 1);
    const gain = Math.min(16, Math.max(0.002, rawGain));
    this.lastGainLinear = gain;
    const expanded = tapeSample * gain;
    return this.deEmphasis.processSample(expanded);
  }
}
