import { CalibratedParam, param } from '../../machines/Machine';
import { NOMINAL_0VU_INTERNAL } from '../preamps/TascamPreamp';

export interface DolbyBConfig {
  readonly fixedHighPassHz: CalibratedParam<number>;
  readonly minSlidingFreqHz: CalibratedParam<number>;
  readonly maxSlidingFreqHz: CalibratedParam<number>;
  readonly maxHfActionDb: CalibratedParam<number>;
  readonly detectorHighPassHz: CalibratedParam<number>;
  readonly referenceThresholdInternal: CalibratedParam<number>;
  readonly attackMs: CalibratedParam<number>;
  readonly releaseMs: CalibratedParam<number>;
  readonly measured144Curve: CalibratedParam<null>;
}

/**
 * Calibrated Dolby Type B sliding-band NR specification (TEAC 144 architecture).
 * Authentic 10 dB low-level HF companding curve with level-dependent sliding cutoff;
 * exact unit-to-unit TEAC 144 trim-pot values remain honestly flagged APPROXIMATION / PENDING.
 */
export const DOLBY_B_CONFIG: DolbyBConfig = {
  fixedHighPassHz: param(
    1500,
    'APPROXIMATION',
    'Filtro pasa-altos fijo de cadena lateral Dolby B (~1,5 kHz antes de etapa deslizante)'
  ),
  minSlidingFreqHz: param(
    1500,
    'APPROXIMATION',
    'Frecuencia inferior de reposo de la banda deslizante Dolby B (~1,5 kHz en niveles bajos)'
  ),
  maxSlidingFreqHz: param(
    15500,
    'APPROXIMATION',
    'Desplazamiento superior de banda deslizante (>10 kHz) ante transitorios o señales brillantes fuertes'
  ),
  maxHfActionDb: param(
    10.0,
    'VERIFIED',
    'Especificación histórica Dolby Type B: +10 dB encode / -10 dB decode en alta frecuencia a bajo nivel'
  ),
  detectorHighPassHz: param(
    2400,
    'APPROXIMATION',
    'Filtro detector ponderado HF para evitar modulación de agudos por contenido grave (< 500 Hz)'
  ),
  referenceThresholdInternal: param(
    0.25 * NOMINAL_0VU_INTERNAL,
    'APPROXIMATION',
    'Umbral de referencia Dolby acoplado al nivel nominal 0 VU del CATE 144'
  ),
  attackMs: param(3.5, 'APPROXIMATION', 'Ataque rápido del rectificador de envolvente Dolby B'),
  releaseMs: param(45, 'APPROXIMATION', 'Recuperación suave del rectificador de envolvente Dolby B'),
  measured144Curve: param(
    null,
    'PENDING',
    'Curva exacta medida sobre unidad física CATE 144 (calibración de trim Dolby Level pendiente)'
  ),
};

export const FOSTEX_X15_DOLBY_B_CONFIG: DolbyBConfig = {
  fixedHighPassHz: param(
    1500,
    'APPROXIMATION',
    'Filtro pasa-altos fijo Dolby B en Sanyo LA2730 (Fostex X-15)'
  ),
  minSlidingFreqHz: param(
    1500,
    'APPROXIMATION',
    'Frecuencia inferior de reposo Dolby B LA2730 (~1,5 kHz en niveles bajos)'
  ),
  maxSlidingFreqHz: param(
    14800,
    'APPROXIMATION',
    'Desplazamiento superior de banda deslizante LA2730 adaptado a ancho de banda a 1⅞ ips'
  ),
  maxHfActionDb: param(
    10.0,
    'VERIFIED',
    'Manual Fostex X-15: reducción de ruido Dolby Type B (+10 dB encode / -10 dB decode en HF a bajo nivel)'
  ),
  detectorHighPassHz: param(
    2400,
    'APPROXIMATION',
    'Detector HF de cadena lateral Dolby B (LA2730)'
  ),
  referenceThresholdInternal: param(
    0.25 * NOMINAL_0VU_INTERNAL,
    'APPROXIMATION',
    'Umbral de referencia Dolby acoplado a nivel nominal 0 VU del Fostex X-15'
  ),
  attackMs: param(3.5, 'APPROXIMATION', 'Ataque del rectificador Dolby B LA2730'),
  releaseMs: param(45, 'APPROXIMATION', 'Recuperación del rectificador Dolby B LA2730'),
  measured144Curve: param(
    null,
    'PENDING',
    'Curva exacta medida sobre unidad física Fostex X-15 (Sanyo LA2730) pendiente de banco'
  ),
};

const TWO_PI_INV_SAMPLE_BASE = Math.PI;

function computeSlidingCutoffHz(
  env: number,
  sampleRate: number,
  minSlidingHz: number,
  maxSlidingHz: number,
  invRefThreshold: number
): number {
  if (env <= 0) return minSlidingHz;
  const maxF = maxSlidingHz < 0.45 * sampleRate ? maxSlidingHz : 0.45 * sampleRate;
  const ratio = env * invRefThreshold;
  const powRatio = ratio * Math.sqrt(Math.sqrt(ratio));
  return minSlidingHz + (maxF - minSlidingHz) * (powRatio / (1 + powRatio));
}

/**
 * Dolby Type B sliding-band HF encoder (boosts quiet HF by up to +10 dB; slides up for loud HF).
 * Zero heap allocations inside processSample().
 */
export class DolbyBEncoder {
  public readonly sampleRate: number;
  private readonly minSlidingHz: number;
  private readonly maxSlidingHz: number;
  private readonly invRefThreshold: number;
  private readonly kSide: number;
  private readonly bf0: number;
  private readonly pf: number;
  private readonly bd0: number;
  private readonly pd: number;
  private readonly attackCoeff: number;
  private readonly releaseCoeff: number;

  private zf = 0;
  private zs = 0;
  private zDet = 0;
  private env = 0;
  private lastSlidingHz: number;
  private cachedSlideHz = -1;
  private cachedBs0 = 0;
  private cachedPs = 0;

  constructor(sampleRate: number, config: DolbyBConfig = DOLBY_B_CONFIG) {
    this.sampleRate = sampleRate;
    this.minSlidingHz = config.minSlidingFreqHz.value;
    this.maxSlidingHz = config.maxSlidingFreqHz.value;
    this.invRefThreshold = 1 / Math.max(1e-7, config.referenceThresholdInternal.value);
    this.lastSlidingHz = this.minSlidingHz;
    this.kSide = Math.pow(10, config.maxHfActionDb.value / 20) - 1;

    const kf = Math.tan((TWO_PI_INV_SAMPLE_BASE * config.fixedHighPassHz.value) / sampleRate);
    this.bf0 = 1 / (1 + kf);
    this.pf = (1 - kf) / (1 + kf);

    const kd = Math.tan((TWO_PI_INV_SAMPLE_BASE * config.detectorHighPassHz.value) / sampleRate);
    this.bd0 = 1 / (1 + kd);
    this.pd = (1 - kd) / (1 + kd);

    this.attackCoeff = 1 - Math.exp(-1 / (sampleRate * (config.attackMs.value / 1000)));
    this.releaseCoeff = 1 - Math.exp(-1 / (sampleRate * (config.releaseMs.value / 1000)));
  }

  public reset(): void {
    this.zf = 0;
    this.zs = 0;
    this.zDet = 0;
    this.env = 0;
    this.lastSlidingHz = this.minSlidingHz;
    this.cachedSlideHz = -1;
  }

  public getEnvelope(): number {
    return this.env;
  }

  public getSlidingCutoffHz(): number {
    return this.lastSlidingHz;
  }

  public processSample(input: number): number {
    const fSlide = computeSlidingCutoffHz(
      this.env,
      this.sampleRate,
      this.minSlidingHz,
      this.maxSlidingHz,
      this.invRefThreshold
    );
    this.lastSlidingHz = fSlide;

    if (this.cachedSlideHz >= 0 && this.env <= 0) {
      // Cached coefficients already match idle floor
    } else {
      const tol = Math.max(0.5, this.cachedSlideHz * 0.001);
      if (this.cachedSlideHz < 0 || Math.abs(fSlide - this.cachedSlideHz) > tol) {
        const ks = Math.tan((TWO_PI_INV_SAMPLE_BASE * fSlide) / this.sampleRate);
        this.cachedBs0 = 1 / (1 + ks);
        this.cachedPs = (1 - ks) / (1 + ks);
        this.cachedSlideHz = fSlide;
      }
    }
    const bs0 = this.cachedBs0;
    const ps = this.cachedPs;

    const h1 = this.bf0 * input + this.zf;
    const h2 = bs0 * h1 + this.zs;
    this.zf = -this.bf0 * input + this.pf * h1;
    this.zs = -bs0 * h1 + ps * h2;

    const encoded = input + this.kSide * h2;

    const detHp = this.bd0 * encoded + this.zDet;
    this.zDet = -this.bd0 * encoded + this.pd * detHp;
    const rect = Math.abs(detHp);
    const coeff = rect > this.env ? this.attackCoeff : this.releaseCoeff;
    this.env += (rect - this.env) * coeff;

    return encoded;
  }

  public processBlock(
    src: Float32Array,
    dst: Float32Array,
    count: number,
    inputScale = 1
  ): void {
    const sampleRate = this.sampleRate;
    const minSlidingHz = this.minSlidingHz;
    const maxF = this.maxSlidingHz < 0.45 * sampleRate ? this.maxSlidingHz : 0.45 * sampleRate;
    const invRefThreshold = this.invRefThreshold;
    const kSide = this.kSide;
    const bf0 = this.bf0;
    const pf = this.pf;
    const bd0 = this.bd0;
    const pd = this.pd;
    const attackCoeff = this.attackCoeff;
    const releaseCoeff = this.releaseCoeff;
    const piOverSr = TWO_PI_INV_SAMPLE_BASE / sampleRate;

    let zf = this.zf;
    let zs = this.zs;
    let zDet = this.zDet;
    let env = this.env;
    let fSlide = this.lastSlidingHz;
    let cachedSlideHz = this.cachedSlideHz;
    let bs0 = this.cachedBs0;
    let ps = this.cachedPs;

    for (let i = 0; i < count; i++) {
      if (env <= 0) {
        fSlide = minSlidingHz;
      } else {
        const ratio = env * invRefThreshold;
        const powRatio = ratio * Math.sqrt(Math.sqrt(ratio));
        fSlide = minSlidingHz + (maxF - minSlidingHz) * (powRatio / (1 + powRatio));
      }

      if (cachedSlideHz < 0 || env > 0) {
        const tol = 1.2 > cachedSlideHz * 0.0035 ? 1.2 : cachedSlideHz * 0.0035;
        if (cachedSlideHz < 0 || Math.abs(fSlide - cachedSlideHz) > tol) {
          const ks = Math.tan(piOverSr * fSlide);
          bs0 = 1 / (1 + ks);
          ps = (1 - ks) / (1 + ks);
          cachedSlideHz = fSlide;
        }
      }

      const x = src[i] * inputScale;
      const h1 = bf0 * x + zf;
      const h2 = bs0 * h1 + zs;
      zf = -bf0 * x + pf * h1;
      zs = -bs0 * h1 + ps * h2;

      const encoded = x + kSide * h2;

      const detHp = bd0 * encoded + zDet;
      zDet = -bd0 * encoded + pd * detHp;
      const rect = detHp < 0 ? -detHp : detHp;
      const coeff = rect > env ? attackCoeff : releaseCoeff;
      env += (rect - env) * coeff;

      dst[i] = encoded;
    }

    this.zf = zf;
    this.zs = zs;
    this.zDet = zDet;
    this.env = env;
    this.lastSlidingHz = fSlide;
    this.cachedSlideHz = cachedSlideHz;
    this.cachedBs0 = bs0;
    this.cachedPs = ps;
  }
}

/**
 * Dolby Type B sliding-band HF decoder (exact complementary negative-feedback topology:
 * attenuates quiet HF tape hiss by up to ~10 dB while restoring bright musical transients).
 * Zero heap allocations inside processSample().
 */
export class DolbyBDecoder {
  public readonly sampleRate: number;
  private readonly minSlidingHz: number;
  private readonly maxSlidingHz: number;
  private readonly invRefThreshold: number;
  private readonly kSide: number;
  private readonly bf0: number;
  private readonly pf: number;
  private readonly bd0: number;
  private readonly pd: number;
  private readonly attackCoeff: number;
  private readonly releaseCoeff: number;

  private zf = 0;
  private zs = 0;
  private zDet = 0;
  private env = 0;
  private lastSlidingHz: number;
  private cachedSlideHz = -1;
  private cachedBs0 = 0;
  private cachedPs = 0;

  constructor(sampleRate: number, config: DolbyBConfig = DOLBY_B_CONFIG) {
    this.sampleRate = sampleRate;
    this.minSlidingHz = config.minSlidingFreqHz.value;
    this.maxSlidingHz = config.maxSlidingFreqHz.value;
    this.invRefThreshold = 1 / Math.max(1e-7, config.referenceThresholdInternal.value);
    this.lastSlidingHz = this.minSlidingHz;
    this.kSide = Math.pow(10, config.maxHfActionDb.value / 20) - 1;

    const kf = Math.tan((TWO_PI_INV_SAMPLE_BASE * config.fixedHighPassHz.value) / sampleRate);
    this.bf0 = 1 / (1 + kf);
    this.pf = (1 - kf) / (1 + kf);

    const kd = Math.tan((TWO_PI_INV_SAMPLE_BASE * config.detectorHighPassHz.value) / sampleRate);
    this.bd0 = 1 / (1 + kd);
    this.pd = (1 - kd) / (1 + kd);

    this.attackCoeff = 1 - Math.exp(-1 / (sampleRate * (config.attackMs.value / 1000)));
    this.releaseCoeff = 1 - Math.exp(-1 / (sampleRate * (config.releaseMs.value / 1000)));
  }

  public reset(): void {
    this.zf = 0;
    this.zs = 0;
    this.zDet = 0;
    this.env = 0;
    this.lastSlidingHz = this.minSlidingHz;
    this.cachedSlideHz = -1;
  }

  public getEnvelope(): number {
    return this.env;
  }

  public getSlidingCutoffHz(): number {
    return this.lastSlidingHz;
  }

  public processSample(tapeSample: number): number {
    const fSlide = computeSlidingCutoffHz(
      this.env,
      this.sampleRate,
      this.minSlidingHz,
      this.maxSlidingHz,
      this.invRefThreshold
    );
    this.lastSlidingHz = fSlide;

    if (this.cachedSlideHz >= 0 && this.env <= 0) {
      // Cached coefficients already match idle floor
    } else {
      const tol = Math.max(0.5, this.cachedSlideHz * 0.001);
      if (this.cachedSlideHz < 0 || Math.abs(fSlide - this.cachedSlideHz) > tol) {
        const ks = Math.tan((TWO_PI_INV_SAMPLE_BASE * fSlide) / this.sampleRate);
        this.cachedBs0 = 1 / (1 + ks);
        this.cachedPs = (1 - ks) / (1 + ks);
        this.cachedSlideHz = fSlide;
      }
    }
    const bs0 = this.cachedBs0;
    const ps = this.cachedPs;

    // Analytic zero-delay feedback solution for x in y = x + kSide * H_slide(H_fixed(x))
    const g0 = this.kSide * bs0 * this.bf0;
    const sRest = this.kSide * (bs0 * this.zf + this.zs);
    const decoded = (tapeSample - sRest) / (1 + g0);

    const h1 = this.bf0 * decoded + this.zf;
    const h2 = bs0 * h1 + this.zs;
    this.zf = -this.bf0 * decoded + this.pf * h1;
    this.zs = -bs0 * h1 + ps * h2;

    const detHp = this.bd0 * tapeSample + this.zDet;
    this.zDet = -this.bd0 * tapeSample + this.pd * detHp;
    const rect = Math.abs(detHp);
    const coeff = rect > this.env ? this.attackCoeff : this.releaseCoeff;
    this.env += (rect - this.env) * coeff;

    return decoded;
  }
}
