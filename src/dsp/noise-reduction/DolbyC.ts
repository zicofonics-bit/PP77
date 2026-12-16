import { CalibratedParam, param } from '../../machines/Machine';
import { NOMINAL_0VU_INTERNAL } from '../preamps/ChannelPreamp';

export interface DolbyCConfig {
  readonly highLevelFixedHpHz: CalibratedParam<number>;
  readonly highLevelMinSlidingHz: CalibratedParam<number>;
  readonly lowLevelFixedHpHz: CalibratedParam<number>;
  readonly lowLevelMinSlidingHz: CalibratedParam<number>;
  readonly maxSlidingFreqHz: CalibratedParam<number>;
  readonly highLevelActionDb: CalibratedParam<number>;
  readonly lowLevelActionDb: CalibratedParam<number>;
  readonly spectralSkewingCornerHz: CalibratedParam<number>;
  readonly spectralSkewingHfCornerHz?: CalibratedParam<number>;
  readonly spectralSkewingDepthDb?: CalibratedParam<number>;
  readonly antiSaturationShelfHz: CalibratedParam<number>;
  readonly antiSaturationDepthDb?: CalibratedParam<number>;
  readonly highLevelThresholdInternal: CalibratedParam<number>;
  readonly lowLevelThresholdInternal: CalibratedParam<number>;
  readonly attackMs: CalibratedParam<number>;
  readonly releaseMs: CalibratedParam<number>;
  readonly measured250Curve: CalibratedParam<null>;
}

/**
 * Especificación Dolby C Type II para el Fostex 250 Multitracker (1981).
 * Arquitectura dual-stage (etapa high-level ~375 Hz + etapa low-level ~1.5 kHz) con
 * spectral skewing dual (sub-graves ~80 Hz y agudos altos ~10.6 kHz) más red de
 * anti-saturación HF (~9 kHz) en grabación e inversa complementaria exacta en lectura,
 * alcanzando ~18–20 dB de reducción efectiva de ruido en alta frecuencia.
 * Circuito analógico específico original y calibración fina de banco documentados como PENDING.
 */
export const DOLBY_C_CONFIG: DolbyCConfig = {
  highLevelFixedHpHz: param(
    375,
    'APPROXIMATION',
    'Etapa High-Level Dolby C (~375 Hz, acción en banda media-alta y presencia)'
  ),
  highLevelMinSlidingHz: param(
    375,
    'APPROXIMATION',
    'Frecuencia inferior de reposo de banda deslizante High-Level Dolby C (~375 Hz)'
  ),
  lowLevelFixedHpHz: param(
    1500,
    'APPROXIMATION',
    'Etapa Low-Level Dolby C (~1.5 kHz, acción extendida en bajo nivel)'
  ),
  lowLevelMinSlidingHz: param(
    1500,
    'APPROXIMATION',
    'Frecuencia inferior de reposo de banda deslizante Low-Level Dolby C (~1.5 kHz)'
  ),
  maxSlidingFreqHz: param(
    23200,
    'APPROXIMATION',
    'Desplazamiento superior de bandas deslizantes Dolby C por encima de banda audible ante señal 0 VU / transitorios altos'
  ),
  highLevelActionDb: param(
    10.0,
    'VERIFIED',
    'Dolby C Type II dual-stage: ~10 dB por etapa (~20 dB acumulados en banda media-alta)'
  ),
  lowLevelActionDb: param(
    10.0,
    'VERIFIED',
    'Dolby C Type II dual-stage: ~10 dB de compresión/expansión en etapa Low-Level'
  ),
  spectralSkewingCornerHz: param(
    80,
    'APPROXIMATION',
    'Red de spectral skewing LF para reducir sensibilidad extrema por debajo de ~80 Hz y estabilizar el tracking'
  ),
  spectralSkewingHfCornerHz: param(
    10600,
    'APPROXIMATION',
    'Rama HF de spectral skewing (~10.6 kHz) previa a las etapas deslizantes para reducir errores por caída de cinta Type II'
  ),
  spectralSkewingDepthDb: param(
    -1.8,
    'APPROXIMATION',
    'Profundidad de atenuación de spectral skewing en extremos de banda (−1.8 dB, restaurada exactamente en decode)'
  ),
  antiSaturationShelfHz: param(
    9000,
    'APPROXIMATION',
    'Red de anti-saturación en agudos (HF rolloff en encode desde 9 kHz / restauración exacta en decode) para cinta Type II'
  ),
  antiSaturationDepthDb: param(
    -3.2,
    'APPROXIMATION',
    'Atenuación HF de la red de anti-saturación Dolby C (−3.2 dB en encode, restaurada en decode)'
  ),
  highLevelThresholdInternal: param(
    0.42 * NOMINAL_0VU_INTERNAL,
    'APPROXIMATION',
    'Umbral de referencia de etapa High-Level acoplado al nivel nominal 0 VU del Fostex 250'
  ),
  lowLevelThresholdInternal: param(
    0.09 * NOMINAL_0VU_INTERNAL,
    'APPROXIMATION',
    'Umbral de referencia de etapa Low-Level (~-13 dB bajo etapa High-Level)'
  ),
  attackMs: param(3.0, 'APPROXIMATION', 'Ataque rápido del rectificador de envolvente dual-stage Dolby C'),
  releaseMs: param(42, 'APPROXIMATION', 'Recuperación controlada del rectificador Dolby C'),
  measured250Curve: param(
    null,
    'PENDING',
    'Circuito analógico específico Dolby C del Fostex 250 y curva exacta medida en banco pendientes'
  ),
};

interface FirstOrderShelfCoeffs {
  readonly b0: number;
  readonly b1: number;
  readonly a1: number;
  readonly invB0: number;
  readonly invB1: number;
  readonly invA1: number;
}

function computeLowShelfCoeffs(
  cornerHz: number,
  depthDb: number,
  sampleRate: number
): FirstOrderShelfCoeffs {
  const safeFc = Math.max(10, Math.min(sampleRate * 0.35, cornerHz));
  const k = Math.tan((Math.PI * safeFc) / sampleRate);
  const g = Math.pow(10, depthDb / 20);
  const norm = 1 / (1 + k);
  const b0 = (1 + g * k) * norm;
  const b1 = (g * k - 1) * norm;
  const a1 = (k - 1) * norm;
  return {
    b0,
    b1,
    a1,
    invB0: 1 / b0,
    invB1: a1 / b0,
    invA1: b1 / b0,
  };
}

function computeHighShelfCoeffs(
  cornerHz: number,
  depthDb: number,
  sampleRate: number
): FirstOrderShelfCoeffs {
  const safeFc = Math.max(200, Math.min(sampleRate * 0.44, cornerHz));
  const k = Math.tan((Math.PI * safeFc) / sampleRate);
  const gInf = Math.pow(10, depthDb / 20);
  const norm = 1 / (1 + k);
  const b0 = (k + gInf) * norm;
  const b1 = (k - gInf) * norm;
  const a1 = (k - 1) * norm;
  return {
    b0,
    b1,
    a1,
    invB0: 1 / b0,
    invB1: a1 / b0,
    invA1: b1 / b0,
  };
}

function computeDolbyCSlidingCutoffHz(
  env: number,
  minHz: number,
  maxHz: number,
  invThreshold: number,
  sampleRate: number
): number {
  const safeMin = Math.min(minHz, 0.42 * sampleRate);
  if (env <= 0) return safeMin;
  const safeMax = Math.max(safeMin, Math.min(maxHz, 0.485 * sampleRate));
  const ratio = env * invThreshold;
  const powRatio = ratio * ratio * 1.6;
  return safeMin + (safeMax - safeMin) * (powRatio / (1 + powRatio));
}

class SlidingBandStage {
  private readonly sampleRate: number;
  private readonly minHz: number;
  private readonly maxHz: number;
  private readonly invThreshold: number;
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
  private cachedSlideHz = -1;
  private cachedBs0 = 0;
  private cachedPs = 0;

  constructor(
    sampleRate: number,
    fixedHpHz: number,
    minSlideHz: number,
    maxSlideHz: number,
    detHpHz: number,
    actionDb: number,
    thresholdInternal: number,
    attackMs: number,
    releaseMs: number
  ) {
    this.sampleRate = sampleRate;
    this.minHz = minSlideHz;
    this.maxHz = maxSlideHz;
    this.invThreshold = 1 / Math.max(1e-7, thresholdInternal);
    this.kSide = Math.pow(10, actionDb / 20) - 1;

    const kf = Math.tan((Math.PI * Math.min(fixedHpHz, 0.42 * sampleRate)) / sampleRate);
    this.bf0 = 1 / (1 + kf);
    this.pf = (1 - kf) / (1 + kf);

    const kd = Math.tan((Math.PI * Math.min(detHpHz, 0.42 * sampleRate)) / sampleRate);
    this.bd0 = 1 / (1 + kd);
    this.pd = (1 - kd) / (1 + kd);

    this.attackCoeff = 1 - Math.exp(-1 / Math.max(1, sampleRate * (attackMs / 1000)));
    this.releaseCoeff = 1 - Math.exp(-1 / Math.max(1, sampleRate * (releaseMs / 1000)));
  }

  public reset(): void {
    this.zf = 0;
    this.zs = 0;
    this.zDet = 0;
    this.env = 0;
    this.cachedSlideHz = -1;
  }

  public getEnvelope(): number {
    return this.env;
  }

  private ensureSlideCoeffs(): void {
    if (this.env <= 0 && this.cachedSlideHz >= 0) return;
    const fSlide = computeDolbyCSlidingCutoffHz(
      this.env,
      this.minHz,
      this.maxHz,
      this.invThreshold,
      this.sampleRate
    );
    const tol = Math.max(0.5, this.cachedSlideHz * 0.001);
    if (this.cachedSlideHz < 0 || Math.abs(fSlide - this.cachedSlideHz) > tol) {
      const ks = Math.tan((Math.PI * fSlide) / this.sampleRate);
      this.cachedBs0 = 1 / (1 + ks);
      this.cachedPs = (1 - ks) / (1 + ks);
      this.cachedSlideHz = fSlide;
    }
  }

  public encodeSample(input: number): number {
    this.ensureSlideCoeffs();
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

  public encodeSliceInPlace(buf: Float32Array, start: number, end: number): void {
    const sampleRate = this.sampleRate;
    const safeMin = this.minHz < 0.42 * sampleRate ? this.minHz : 0.42 * sampleRate;
    const rawMax = this.maxHz < 0.485 * sampleRate ? this.maxHz : 0.485 * sampleRate;
    const safeMax = safeMin > rawMax ? safeMin : rawMax;
    const invThreshold = this.invThreshold;
    const kSide = this.kSide;
    const bf0 = this.bf0;
    const pf = this.pf;
    const bd0 = this.bd0;
    const pd = this.pd;
    const attackCoeff = this.attackCoeff;
    const releaseCoeff = this.releaseCoeff;
    const piOverSr = Math.PI / sampleRate;

    let zf = this.zf;
    let zs = this.zs;
    let zDet = this.zDet;
    let env = this.env;
    let cachedSlideHz = this.cachedSlideHz;
    let bs0 = this.cachedBs0;
    let ps = this.cachedPs;

    for (let i = start; i < end; i++) {
      if (env > 0 || cachedSlideHz < 0) {
        let fSlide = safeMin;
        if (env > 0) {
          const ratio = env * invThreshold;
          const powRatio = ratio * ratio * 1.6;
          fSlide = safeMin + (safeMax - safeMin) * (powRatio / (1 + powRatio));
        }
        const tol = 1.2 > cachedSlideHz * 0.0035 ? 1.2 : cachedSlideHz * 0.0035;
        if (cachedSlideHz < 0 || Math.abs(fSlide - cachedSlideHz) > tol) {
          const ks = Math.tan(piOverSr * fSlide);
          bs0 = 1 / (1 + ks);
          ps = (1 - ks) / (1 + ks);
          cachedSlideHz = fSlide;
        }
      }

      const x = buf[i];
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

      buf[i] = encoded;
    }

    this.zf = zf;
    this.zs = zs;
    this.zDet = zDet;
    this.env = env;
    this.cachedSlideHz = cachedSlideHz;
    this.cachedBs0 = bs0;
    this.cachedPs = ps;
  }

  public decodeSample(encodedInput: number): number {
    this.ensureSlideCoeffs();
    const bs0 = this.cachedBs0;
    const ps = this.cachedPs;

    const g0 = this.kSide * bs0 * this.bf0;
    const sRest = this.kSide * (bs0 * this.zf + this.zs);
    const decoded = (encodedInput - sRest) / (1 + g0);

    const h1 = this.bf0 * decoded + this.zf;
    const h2 = bs0 * h1 + this.zs;
    this.zf = -this.bf0 * decoded + this.pf * h1;
    this.zs = -bs0 * h1 + ps * h2;

    const detHp = this.bd0 * encodedInput + this.zDet;
    this.zDet = -this.bd0 * encodedInput + this.pd * detHp;
    const rect = Math.abs(detHp);
    const coeff = rect > this.env ? this.attackCoeff : this.releaseCoeff;
    this.env += (rect - this.env) * coeff;

    return decoded;
  }
}

/**
 * Codificador Dolby C Type II por pista (4 independientes en Fostex 250).
 * Topología propia Fostex C.A.S.E.:
 *  1) Red de spectral skewing LF (`spectralSkewingCornerHz`) + rama HF (`spectralSkewingHfCornerHz`)
 *  2) Etapa Low-Level (~1.5 kHz) en cascada con etapa High-Level (~375 Hz)
 *  3) Red de anti-saturación HF (`antiSaturationShelfHz`, ~9 kHz) para proteger la cinta Type II 70 µs.
 * Cero asignaciones dinámicas en processSample().
 */
export class DolbyCEncoder {
  public readonly sampleRate: number;
  private readonly highLevelStage: SlidingBandStage;
  private readonly lowLevelStage: SlidingBandStage;

  // Spectral skewing LF + HF previo a las etapas deslizantes
  private readonly lfSkewB0: number;
  private readonly lfSkewB1: number;
  private readonly lfSkewA1: number;
  private lfSkewX1 = 0;
  private lfSkewY1 = 0;

  private readonly hfSkewB0: number;
  private readonly hfSkewB1: number;
  private readonly hfSkewA1: number;
  private hfSkewX1 = 0;
  private hfSkewY1 = 0;

  // Anti-saturación HF configurable (antiSaturationShelfHz)
  private readonly antiSatB0: number;
  private readonly antiSatB1: number;
  private readonly antiSatA1: number;
  private antiSatX1 = 0;
  private antiSatY1 = 0;

  constructor(sampleRate: number, config: DolbyCConfig = DOLBY_C_CONFIG) {
    this.sampleRate = sampleRate;
    const maxSlideHz = config.maxSlidingFreqHz.value;
    const attackMs = config.attackMs.value;
    const releaseMs = config.releaseMs.value;

    this.highLevelStage = new SlidingBandStage(
      sampleRate,
      config.highLevelFixedHpHz.value,
      config.highLevelMinSlidingHz.value,
      maxSlideHz,
      900,
      config.highLevelActionDb.value,
      config.highLevelThresholdInternal.value,
      attackMs,
      releaseMs
    );
    this.lowLevelStage = new SlidingBandStage(
      sampleRate,
      config.lowLevelFixedHpHz.value,
      config.lowLevelMinSlidingHz.value,
      maxSlideHz,
      2400,
      config.lowLevelActionDb.value,
      config.lowLevelThresholdInternal.value,
      attackMs,
      releaseMs
    );

    const skewDepthDb = config.spectralSkewingDepthDb?.value ?? -1.8;
    const lfSkew = computeLowShelfCoeffs(
      config.spectralSkewingCornerHz.value,
      skewDepthDb,
      sampleRate
    );
    this.lfSkewB0 = lfSkew.b0;
    this.lfSkewB1 = lfSkew.b1;
    this.lfSkewA1 = lfSkew.a1;

    const hfSkew = computeHighShelfCoeffs(
      config.spectralSkewingHfCornerHz?.value ?? 10600,
      skewDepthDb,
      sampleRate
    );
    this.hfSkewB0 = hfSkew.b0;
    this.hfSkewB1 = hfSkew.b1;
    this.hfSkewA1 = hfSkew.a1;

    const antiSat = computeHighShelfCoeffs(
      config.antiSaturationShelfHz.value,
      config.antiSaturationDepthDb?.value ?? -3.2,
      sampleRate
    );
    this.antiSatB0 = antiSat.b0;
    this.antiSatB1 = antiSat.b1;
    this.antiSatA1 = antiSat.a1;
  }

  public reset(): void {
    this.highLevelStage.reset();
    this.lowLevelStage.reset();
    this.lfSkewX1 = 0;
    this.lfSkewY1 = 0;
    this.hfSkewX1 = 0;
    this.hfSkewY1 = 0;
    this.antiSatX1 = 0;
    this.antiSatY1 = 0;
  }

  public getEnvelopes(): { highLevel: number; lowLevel: number } {
    return {
      highLevel: this.highLevelStage.getEnvelope(),
      lowLevel: this.lowLevelStage.getEnvelope(),
    };
  }

  public processSample(input: number): number {
    if (!Number.isFinite(input)) return 0;

    const lfSkewed =
      this.lfSkewB0 * input + this.lfSkewB1 * this.lfSkewX1 - this.lfSkewA1 * this.lfSkewY1;
    this.lfSkewX1 = input;
    this.lfSkewY1 = lfSkewed;

    const skewed =
      this.hfSkewB0 * lfSkewed +
      this.hfSkewB1 * this.hfSkewX1 -
      this.hfSkewA1 * this.hfSkewY1;
    this.hfSkewX1 = lfSkewed;
    this.hfSkewY1 = skewed;

    const s1 = this.lowLevelStage.encodeSample(skewed);
    const s2 = this.highLevelStage.encodeSample(s1);

    const y =
      this.antiSatB0 * s2 + this.antiSatB1 * this.antiSatX1 - this.antiSatA1 * this.antiSatY1;
    this.antiSatX1 = s2;
    this.antiSatY1 = y;
    return y;
  }

  public processBlock(
    src: Float32Array,
    dst: Float32Array,
    count: number,
    inputScale = 1
  ): void {
    const lfB0 = this.lfSkewB0;
    const lfB1 = this.lfSkewB1;
    const lfA1 = this.lfSkewA1;
    let lfX1 = this.lfSkewX1;
    let lfY1 = this.lfSkewY1;

    const hfB0 = this.hfSkewB0;
    const hfB1 = this.hfSkewB1;
    const hfA1 = this.hfSkewA1;
    let hfX1 = this.hfSkewX1;
    let hfY1 = this.hfSkewY1;

    const asB0 = this.antiSatB0;
    const asB1 = this.antiSatB1;
    const asA1 = this.antiSatA1;
    let asX1 = this.antiSatX1;
    let asY1 = this.antiSatY1;

    const chunkSize = 2048;
    for (let start = 0; start < count; start += chunkSize) {
      const end = start + chunkSize < count ? start + chunkSize : count;

      for (let i = start; i < end; i++) {
        const raw = src[i] * inputScale;
        const x = Number.isFinite(raw) ? raw : 0;
        const lfSkewed = lfB0 * x + lfB1 * lfX1 - lfA1 * lfY1;
        lfX1 = x;
        lfY1 = lfSkewed;

        const skewed = hfB0 * lfSkewed + hfB1 * hfX1 - hfA1 * hfY1;
        hfX1 = lfSkewed;
        hfY1 = skewed;
        dst[i] = skewed;
      }

      this.lowLevelStage.encodeSliceInPlace(dst, start, end);
      this.highLevelStage.encodeSliceInPlace(dst, start, end);

      for (let i = start; i < end; i++) {
        const s2 = dst[i];
        const y = asB0 * s2 + asB1 * asX1 - asA1 * asY1;
        asX1 = s2;
        asY1 = y;
        dst[i] = y;
      }
    }

    this.lfSkewX1 = lfX1;
    this.lfSkewY1 = lfY1;
    this.hfSkewX1 = hfX1;
    this.hfSkewY1 = hfY1;
    this.antiSatX1 = asX1;
    this.antiSatY1 = asY1;
  }
}

/**
 * Decodificador Dolby C Type II por pista (4 independientes en Fostex 250).
 * Es la inversa complementaria exacta del DolbyCEncoder:
 *  1) Restaura el shelf de anti-saturación HF (`antiSaturationShelfHz`)
 *  2) Decodifica la etapa High-Level (~375 Hz)
 *  3) Decodifica la etapa Low-Level (~1.5 kHz)
 *  4) Restaura exactamente el spectral skewing HF y LF (`spectralSkewingCornerHz`)
 * Reduciendo ~18–20 dB de ruido de cinta en pasajes suaves sin pérdida de brillo.
 */
export class DolbyCDecoder {
  public readonly sampleRate: number;
  private readonly highLevelStage: SlidingBandStage;
  private readonly lowLevelStage: SlidingBandStage;

  // Inverso exacto del shelf de anti-saturación del encoder
  private readonly invAntiSatB0: number;
  private readonly invAntiSatB1: number;
  private readonly invAntiSatA1: number;
  private invAntiSatX1 = 0;
  private invAntiSatY1 = 0;

  // Inverso exacto del spectral skewing HF y LF del encoder
  private readonly invHfSkewB0: number;
  private readonly invHfSkewB1: number;
  private readonly invHfSkewA1: number;
  private invHfSkewX1 = 0;
  private invHfSkewY1 = 0;

  private readonly invLfSkewB0: number;
  private readonly invLfSkewB1: number;
  private readonly invLfSkewA1: number;
  private invLfSkewX1 = 0;
  private invLfSkewY1 = 0;

  constructor(sampleRate: number, config: DolbyCConfig = DOLBY_C_CONFIG) {
    this.sampleRate = sampleRate;
    const maxSlideHz = config.maxSlidingFreqHz.value;
    const attackMs = config.attackMs.value;
    const releaseMs = config.releaseMs.value;

    this.highLevelStage = new SlidingBandStage(
      sampleRate,
      config.highLevelFixedHpHz.value,
      config.highLevelMinSlidingHz.value,
      maxSlideHz,
      900,
      config.highLevelActionDb.value,
      config.highLevelThresholdInternal.value,
      attackMs,
      releaseMs
    );
    this.lowLevelStage = new SlidingBandStage(
      sampleRate,
      config.lowLevelFixedHpHz.value,
      config.lowLevelMinSlidingHz.value,
      maxSlideHz,
      2400,
      config.lowLevelActionDb.value,
      config.lowLevelThresholdInternal.value,
      attackMs,
      releaseMs
    );

    const skewDepthDb = config.spectralSkewingDepthDb?.value ?? -1.8;
    const lfSkew = computeLowShelfCoeffs(
      config.spectralSkewingCornerHz.value,
      skewDepthDb,
      sampleRate
    );
    this.invLfSkewB0 = lfSkew.invB0;
    this.invLfSkewB1 = lfSkew.invB1;
    this.invLfSkewA1 = lfSkew.invA1;

    const hfSkew = computeHighShelfCoeffs(
      config.spectralSkewingHfCornerHz?.value ?? 10600,
      skewDepthDb,
      sampleRate
    );
    this.invHfSkewB0 = hfSkew.invB0;
    this.invHfSkewB1 = hfSkew.invB1;
    this.invHfSkewA1 = hfSkew.invA1;

    const antiSat = computeHighShelfCoeffs(
      config.antiSaturationShelfHz.value,
      config.antiSaturationDepthDb?.value ?? -3.2,
      sampleRate
    );
    this.invAntiSatB0 = antiSat.invB0;
    this.invAntiSatB1 = antiSat.invB1;
    this.invAntiSatA1 = antiSat.invA1;
  }

  public reset(): void {
    this.highLevelStage.reset();
    this.lowLevelStage.reset();
    this.invAntiSatX1 = 0;
    this.invAntiSatY1 = 0;
    this.invHfSkewX1 = 0;
    this.invHfSkewY1 = 0;
    this.invLfSkewX1 = 0;
    this.invLfSkewY1 = 0;
  }

  public getEnvelopes(): { highLevel: number; lowLevel: number } {
    return {
      highLevel: this.highLevelStage.getEnvelope(),
      lowLevel: this.lowLevelStage.getEnvelope(),
    };
  }

  public processSample(tapeSample: number): number {
    if (!Number.isFinite(tapeSample)) return 0;

    const unAntiSat =
      this.invAntiSatB0 * tapeSample +
      this.invAntiSatB1 * this.invAntiSatX1 -
      this.invAntiSatA1 * this.invAntiSatY1;
    this.invAntiSatX1 = tapeSample;
    this.invAntiSatY1 = unAntiSat;

    const dHigh = this.highLevelStage.decodeSample(unAntiSat);
    const dLow = this.lowLevelStage.decodeSample(dHigh);

    const unHfSkew =
      this.invHfSkewB0 * dLow +
      this.invHfSkewB1 * this.invHfSkewX1 -
      this.invHfSkewA1 * this.invHfSkewY1;
    this.invHfSkewX1 = dLow;
    this.invHfSkewY1 = unHfSkew;

    const unLfSkew =
      this.invLfSkewB0 * unHfSkew +
      this.invLfSkewB1 * this.invLfSkewX1 -
      this.invLfSkewA1 * this.invLfSkewY1;
    this.invLfSkewX1 = unHfSkew;
    this.invLfSkewY1 = unLfSkew;
    return unLfSkew;
  }
}
