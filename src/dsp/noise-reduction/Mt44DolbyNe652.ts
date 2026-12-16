import { CalibratedParam, param } from '../../machines/Machine';
import type { Mt44DolbyMode } from '../../machines/yamahaMt44/YamahaMt44Types';
import { NOMINAL_0VU_INTERNAL } from '../preamps/ChannelPreamp';

export interface Mt44DolbyNe652Config {
  readonly icFamily: CalibratedParam<string>;
  readonly dolbyBFixedHpHz: CalibratedParam<number>;
  readonly dolbyBMinSlidingHz: CalibratedParam<number>;
  readonly dolbyBMaxSlidingHz: CalibratedParam<number>;
  readonly dolbyBActionDb: CalibratedParam<number>;
  readonly dolbyBThresholdInternal: CalibratedParam<number>;
  readonly dolbyBAttackMs: CalibratedParam<number>;
  readonly dolbyBReleaseMs: CalibratedParam<number>;
  readonly dolbyCHighLevelFixedHpHz: CalibratedParam<number>;
  readonly dolbyCHighLevelMinSlidingHz: CalibratedParam<number>;
  readonly dolbyCLowLevelFixedHpHz: CalibratedParam<number>;
  readonly dolbyCLowLevelMinSlidingHz: CalibratedParam<number>;
  readonly dolbyCMaxSlidingHz: CalibratedParam<number>;
  readonly dolbyCHighLevelActionDb: CalibratedParam<number>;
  readonly dolbyCLowLevelActionDb: CalibratedParam<number>;
  readonly dolbyCHighLevelThresholdInternal: CalibratedParam<number>;
  readonly dolbyCLowLevelThresholdInternal: CalibratedParam<number>;
  readonly dolbyCAttackMs: CalibratedParam<number>;
  readonly dolbyCReleaseMs: CalibratedParam<number>;
  readonly dolbyCSpectralSkewingHz: CalibratedParam<number>;
  readonly dolbyCAntiSaturationShelfHz: CalibratedParam<number>;
  readonly dolbyCAntiSaturationDepthDb: CalibratedParam<number>;
  readonly measuredNe652Curve: CalibratedParam<null>;
}

/**
 * Parámetros calibrables del subsistema Dolby B / Dolby C del Yamaha MT44 (1983),
 * basado en la familia de integrados NE652 / NE654.
 * Separación estricta entre arquitectura verificada (VERIFIED), constantes de tiempo
 * y umbrales aproximados (APPROXIMATION) y curva medida en chasis original (PENDING).
 */
export const MT44_DOLBY_NE652_CONFIG: Mt44DolbyNe652Config = {
  icFamily: param('NE652 / NE654', 'VERIFIED', 'Yamaha MT44: circuitos integrados Dolby B/C NE652 / NE654'),
  dolbyBFixedHpHz: param(1500, 'APPROXIMATION', 'Filtro pasa-altos fijo de banda lateral Dolby B (~1.5 kHz)'),
  dolbyBMinSlidingHz: param(1500, 'APPROXIMATION', 'Frecuencia mínima de reposo de banda deslizante Dolby B'),
  dolbyBMaxSlidingHz: param(16500, 'APPROXIMATION', 'Desplazamiento superior de banda deslizante Dolby B ante señal alta'),
  dolbyBActionDb: param(10.0, 'VERIFIED', 'Dolby B-Type: acción complementaria nominal de 10 dB en agudos'),
  dolbyBThresholdInternal: param(
    0.26 * NOMINAL_0VU_INTERNAL,
    'APPROXIMATION',
    'Umbral de compansión Dolby B referido al nivel Dolby (-10 dB nominal MT44)'
  ),
  dolbyBAttackMs: param(2.5, 'APPROXIMATION', 'Tiempo de ataque rápido del rectificador NE652 en modo Dolby B'),
  dolbyBReleaseMs: param(48, 'APPROXIMATION', 'Tiempo de recuperación del rectificador NE652 en modo Dolby B'),

  dolbyCHighLevelFixedHpHz: param(375, 'APPROXIMATION', 'Etapa High-Level Dolby C (~375 Hz)'),
  dolbyCHighLevelMinSlidingHz: param(375, 'APPROXIMATION', 'Frecuencia de reposo etapa High-Level Dolby C'),
  dolbyCLowLevelFixedHpHz: param(1500, 'APPROXIMATION', 'Etapa Low-Level Dolby C (~1.5 kHz)'),
  dolbyCLowLevelMinSlidingHz: param(1500, 'APPROXIMATION', 'Frecuencia de reposo etapa Low-Level Dolby C'),
  dolbyCMaxSlidingHz: param(22800, 'APPROXIMATION', 'Desplazamiento superior de bandas deslizantes Dolby C'),
  dolbyCHighLevelActionDb: param(10.0, 'VERIFIED', 'Dolby C-Type dual-stage: ~10 dB etapa High-Level'),
  dolbyCLowLevelActionDb: param(10.0, 'VERIFIED', 'Dolby C-Type dual-stage: ~10 dB etapa Low-Level (~20 dB acumulados)'),
  dolbyCHighLevelThresholdInternal: param(
    0.40 * NOMINAL_0VU_INTERNAL,
    'APPROXIMATION',
    'Umbral etapa High-Level NE652/NE654 en Dolby C'
  ),
  dolbyCLowLevelThresholdInternal: param(
    0.085 * NOMINAL_0VU_INTERNAL,
    'APPROXIMATION',
    'Umbral etapa Low-Level (~-13.5 dB bajo High-Level) en Dolby C'
  ),
  dolbyCAttackMs: param(2.2, 'APPROXIMATION', 'Ataque rápido NE652/NE654 en Dolby C (sensible a transitorios percusivos)'),
  dolbyCReleaseMs: param(58, 'APPROXIMATION', 'Liberación controlada NE652/NE654 en Dolby C (preserva bombeo/respiración auténticos)'),
  dolbyCSpectralSkewingHz: param(
    12500,
    'APPROXIMATION',
    'Red de spectral skewing para estabilizar tracking ante rolloff HF de cinta CrO2 a 4.75 cm/s'
  ),
  dolbyCAntiSaturationShelfHz: param(
    9800,
    'APPROXIMATION',
    'Frecuencia de la red de anti-saturación HF en Dolby C'
  ),
  dolbyCAntiSaturationDepthDb: param(
    -3.0,
    'APPROXIMATION',
    'Atenuación HF de anti-saturación en encode (-3 dB, restaurada exactamente en decode)'
  ),
  measuredNe652Curve: param(
    null,
    'PENDING',
    'Curva exacta medida en banco del conjunto NE652/NE654 en chasis Yamaha MT44'
  ),
};

class Ne652SlidingBandStage {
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
  private readonly piOverSr: number;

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
    this.piOverSr = Math.PI / sampleRate;
    this.minHz = Math.min(minSlideHz, 0.42 * sampleRate);
    this.maxHz = Math.min(maxSlideHz, 0.485 * sampleRate);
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

  public getCurrentSlidingCutoffHz(): number {
    if (this.env <= 0) return this.minHz;
    const ratio = this.env * this.invThreshold;
    const powRatio = ratio * ratio * 1.65;
    return this.minHz + (this.maxHz - this.minHz) * (powRatio / (1 + powRatio));
  }

  private ensureSlideCoeffs(): void {
    if (this.env <= 0 && this.cachedSlideHz >= 0) return;
    const fSlide = this.getCurrentSlidingCutoffHz();
    const tol = Math.max(0.5, this.cachedSlideHz * 0.001);
    if (this.cachedSlideHz < 0 || Math.abs(fSlide - this.cachedSlideHz) > tol) {
      const ks = Math.tan(this.piOverSr * fSlide);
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

  public encodeSliceInPlace(buf: Float32Array, start: number, end: number, inputScale = 1): void {
    const minHz = this.minHz;
    const maxHz = this.maxHz;
    const invThreshold = this.invThreshold;
    const kSide = this.kSide;
    const bf0 = this.bf0;
    const pf = this.pf;
    const bd0 = this.bd0;
    const pd = this.pd;
    const attackCoeff = this.attackCoeff;
    const releaseCoeff = this.releaseCoeff;
    const piOverSr = this.piOverSr;

    let zf = this.zf;
    let zs = this.zs;
    let zDet = this.zDet;
    let env = this.env;
    let cachedSlideHz = this.cachedSlideHz;
    let bs0 = this.cachedBs0;
    let ps = this.cachedPs;

    for (let i = start; i < end; i++) {
      if (env > 0 || cachedSlideHz < 0) {
        let fSlide = minHz;
        if (env > 0) {
          const ratio = env * invThreshold;
          const powRatio = ratio * ratio * 1.65;
          fSlide = minHz + (maxHz - minHz) * (powRatio / (1 + powRatio));
        }
        const tol = 0.5 > cachedSlideHz * 0.001 ? 0.5 : cachedSlideHz * 0.001;
        if (cachedSlideHz < 0 || Math.abs(fSlide - cachedSlideHz) > tol) {
          const ks = Math.tan(piOverSr * fSlide);
          bs0 = 1 / (1 + ks);
          ps = (1 - ks) / (1 + ks);
          cachedSlideHz = fSlide;
        }
      }

      const x = buf[i] * inputScale;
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
 * Procesador de canal único Dolby B / C / OFF modelado según los integrados NE652 / NE654
 * del Yamaha MT44 (1983). Mantiene estados independientes para la ruta de codificación (REC)
 * y decodificación (PB), con soporte de conmutación en caliente y cero asignaciones por muestra.
 */
export class Mt44DolbyNe652Channel {
  public readonly sampleRate: number;
  private mode: Mt44DolbyMode = 'off';

  // Dolby B encode/decode
  private readonly bEncodeStage: Ne652SlidingBandStage;
  private readonly bDecodeStage: Ne652SlidingBandStage;

  // Dolby C dual-stage encode/decode
  private readonly cEncodeLow: Ne652SlidingBandStage;
  private readonly cEncodeHigh: Ne652SlidingBandStage;
  private readonly cDecodeHigh: Ne652SlidingBandStage;
  private readonly cDecodeLow: Ne652SlidingBandStage;

  // Red de anti-saturación HF + spectral skewing de Dolby C (inversa exacta en decode)
  private readonly antiSatB0: number;
  private readonly antiSatB1: number;
  private readonly antiSatA1: number;
  private readonly invAntiSatB0: number;
  private readonly invAntiSatB1: number;
  private readonly invAntiSatA1: number;
  private encAntiSatX1 = 0;
  private encAntiSatY1 = 0;
  private decAntiSatX1 = 0;
  private decAntiSatY1 = 0;

  // Spectral skewing suave (atenuación leve >12.5 kHz en encode, restaurada en decode)
  private readonly skewB0: number;
  private readonly skewB1: number;
  private readonly skewA1: number;
  private readonly invSkewB0: number;
  private readonly invSkewB1: number;
  private readonly invSkewA1: number;
  private encSkewX1 = 0;
  private encSkewY1 = 0;
  private decSkewX1 = 0;
  private decSkewY1 = 0;

  constructor(sampleRate: number, config: Mt44DolbyNe652Config = MT44_DOLBY_NE652_CONFIG) {
    this.sampleRate = sampleRate;

    this.bEncodeStage = new Ne652SlidingBandStage(
      sampleRate,
      config.dolbyBFixedHpHz.value,
      config.dolbyBMinSlidingHz.value,
      config.dolbyBMaxSlidingHz.value,
      1800,
      config.dolbyBActionDb.value,
      config.dolbyBThresholdInternal.value,
      config.dolbyBAttackMs.value,
      config.dolbyBReleaseMs.value
    );
    this.bDecodeStage = new Ne652SlidingBandStage(
      sampleRate,
      config.dolbyBFixedHpHz.value,
      config.dolbyBMinSlidingHz.value,
      config.dolbyBMaxSlidingHz.value,
      1800,
      config.dolbyBActionDb.value,
      config.dolbyBThresholdInternal.value,
      config.dolbyBAttackMs.value,
      config.dolbyBReleaseMs.value
    );

    this.cEncodeLow = new Ne652SlidingBandStage(
      sampleRate,
      config.dolbyCLowLevelFixedHpHz.value,
      config.dolbyCLowLevelMinSlidingHz.value,
      config.dolbyCMaxSlidingHz.value,
      2400,
      config.dolbyCLowLevelActionDb.value,
      config.dolbyCLowLevelThresholdInternal.value,
      config.dolbyCAttackMs.value,
      config.dolbyCReleaseMs.value
    );
    this.cEncodeHigh = new Ne652SlidingBandStage(
      sampleRate,
      config.dolbyCHighLevelFixedHpHz.value,
      config.dolbyCHighLevelMinSlidingHz.value,
      config.dolbyCMaxSlidingHz.value,
      900,
      config.dolbyCHighLevelActionDb.value,
      config.dolbyCHighLevelThresholdInternal.value,
      config.dolbyCAttackMs.value,
      config.dolbyCReleaseMs.value
    );
    this.cDecodeHigh = new Ne652SlidingBandStage(
      sampleRate,
      config.dolbyCHighLevelFixedHpHz.value,
      config.dolbyCHighLevelMinSlidingHz.value,
      config.dolbyCMaxSlidingHz.value,
      900,
      config.dolbyCHighLevelActionDb.value,
      config.dolbyCHighLevelThresholdInternal.value,
      config.dolbyCAttackMs.value,
      config.dolbyCReleaseMs.value
    );
    this.cDecodeLow = new Ne652SlidingBandStage(
      sampleRate,
      config.dolbyCLowLevelFixedHpHz.value,
      config.dolbyCLowLevelMinSlidingHz.value,
      config.dolbyCMaxSlidingHz.value,
      2400,
      config.dolbyCLowLevelActionDb.value,
      config.dolbyCLowLevelThresholdInternal.value,
      config.dolbyCAttackMs.value,
      config.dolbyCReleaseMs.value
    );

    // Anti-saturación HF de primer orden y su inversa exacta
    const fcAnti = Math.min(config.dolbyCAntiSaturationShelfHz.value, sampleRate * 0.36);
    const kAnti = Math.tan((Math.PI * fcAnti) / sampleRate);
    const gInfAnti = Math.pow(10, config.dolbyCAntiSaturationDepthDb.value / 20);
    const normAnti = 1 / (1 + kAnti);
    this.antiSatB0 = (kAnti + gInfAnti) * normAnti;
    this.antiSatB1 = (kAnti - gInfAnti) * normAnti;
    this.antiSatA1 = (kAnti - 1) * normAnti;
    this.invAntiSatB0 = 1 / this.antiSatB0;
    this.invAntiSatB1 = this.antiSatA1 / this.antiSatB0;
    this.invAntiSatA1 = this.antiSatB1 / this.antiSatB0;

    // Spectral skewing de primer orden (-1.5 dB por encima de ~12.5 kHz) y su inversa exacta
    const fcSkew = Math.min(config.dolbyCSpectralSkewingHz.value, sampleRate * 0.40);
    const kSkew = Math.tan((Math.PI * fcSkew) / sampleRate);
    const gInfSkew = Math.pow(10, -1.5 / 20);
    const normSkew = 1 / (1 + kSkew);
    this.skewB0 = (kSkew + gInfSkew) * normSkew;
    this.skewB1 = (kSkew - gInfSkew) * normSkew;
    this.skewA1 = (kSkew - 1) * normSkew;
    this.invSkewB0 = 1 / this.skewB0;
    this.invSkewB1 = this.skewA1 / this.skewB0;
    this.invSkewA1 = this.skewB1 / this.skewB0;
  }

  public setMode(mode: Mt44DolbyMode): void {
    if (this.mode !== mode) {
      this.mode = mode;
      this.reset();
    }
  }

  public getMode(): Mt44DolbyMode {
    return this.mode;
  }

  public reset(): void {
    this.bEncodeStage.reset();
    this.bDecodeStage.reset();
    this.cEncodeLow.reset();
    this.cEncodeHigh.reset();
    this.cDecodeHigh.reset();
    this.cDecodeLow.reset();
    this.encAntiSatX1 = 0;
    this.encAntiSatY1 = 0;
    this.decAntiSatX1 = 0;
    this.decAntiSatY1 = 0;
    this.encSkewX1 = 0;
    this.encSkewY1 = 0;
    this.decSkewX1 = 0;
    this.decSkewY1 = 0;
  }

  public getTelemetry(): {
    mode: Mt44DolbyMode;
    decodeHighLevelEnv: number;
    decodeLowLevelEnv: number;
    decodeSlidingCutoffHz: number;
  } {
    if (this.mode === 'dolby-b') {
      return {
        mode: this.mode,
        decodeHighLevelEnv: 0,
        decodeLowLevelEnv: this.bDecodeStage.getEnvelope(),
        decodeSlidingCutoffHz: this.bDecodeStage.getCurrentSlidingCutoffHz(),
      };
    }
    if (this.mode === 'dolby-c') {
      return {
        mode: this.mode,
        decodeHighLevelEnv: this.cDecodeHigh.getEnvelope(),
        decodeLowLevelEnv: this.cDecodeLow.getEnvelope(),
        decodeSlidingCutoffHz: this.cDecodeLow.getCurrentSlidingCutoffHz(),
      };
    }
    return {
      mode: 'off',
      decodeHighLevelEnv: 0,
      decodeLowLevelEnv: 0,
      decodeSlidingCutoffHz: 0,
    };
  }

  public processEncodeSample(input: number): number {
    if (!Number.isFinite(input)) return 0;
    if (this.mode === 'off') return input;

    if (this.mode === 'dolby-b') {
      return this.bEncodeStage.encodeSample(input);
    }

    // Dolby C: Spectral Skewing -> Low-Level -> High-Level -> Anti-Saturation HF
    const skewed = this.skewB0 * input + this.skewB1 * this.encSkewX1 - this.skewA1 * this.encSkewY1;
    this.encSkewX1 = input;
    this.encSkewY1 = skewed;

    const sLow = this.cEncodeLow.encodeSample(skewed);
    const sHigh = this.cEncodeHigh.encodeSample(sLow);

    const antiSat =
      this.antiSatB0 * sHigh + this.antiSatB1 * this.encAntiSatX1 - this.antiSatA1 * this.encAntiSatY1;
    this.encAntiSatX1 = sHigh;
    this.encAntiSatY1 = antiSat;
    return antiSat;
  }

  public processEncodeBlock(
    src: Float32Array,
    dst: Float32Array,
    count: number,
    inputScale = 1
  ): void {
    if (this.mode === 'off') {
      for (let i = 0; i < count; i++) {
        const v = src[i] * inputScale;
        dst[i] = Number.isFinite(v) ? v : 0;
      }
      return;
    }

    if (this.mode === 'dolby-b') {
      if (src !== dst) {
        for (let i = 0; i < count; i++) {
          const v = src[i] * inputScale;
          dst[i] = Number.isFinite(v) ? v : 0;
        }
        this.bEncodeStage.encodeSliceInPlace(dst, 0, count, 1);
      } else {
        this.bEncodeStage.encodeSliceInPlace(dst, 0, count, inputScale);
      }
      return;
    }

    const skB0 = this.skewB0;
    const skB1 = this.skewB1;
    const skA1 = this.skewA1;
    let skX1 = this.encSkewX1;
    let skY1 = this.encSkewY1;

    const asB0 = this.antiSatB0;
    const asB1 = this.antiSatB1;
    const asA1 = this.antiSatA1;
    let asX1 = this.encAntiSatX1;
    let asY1 = this.encAntiSatY1;

    const chunkSize = 2048;
    for (let start = 0; start < count; start += chunkSize) {
      const end = start + chunkSize < count ? start + chunkSize : count;

      for (let i = start; i < end; i++) {
        const raw = src[i] * inputScale;
        const x = Number.isFinite(raw) ? raw : 0;
        const skewed = skB0 * x + skB1 * skX1 - skA1 * skY1;
        skX1 = x;
        skY1 = skewed;
        dst[i] = skewed;
      }

      this.cEncodeLow.encodeSliceInPlace(dst, start, end, 1);
      this.cEncodeHigh.encodeSliceInPlace(dst, start, end, 1);

      for (let i = start; i < end; i++) {
        const sHigh = dst[i];
        const antiSat = asB0 * sHigh + asB1 * asX1 - asA1 * asY1;
        asX1 = sHigh;
        asY1 = antiSat;
        dst[i] = antiSat;
      }
    }

    this.encSkewX1 = skX1;
    this.encSkewY1 = skY1;
    this.encAntiSatX1 = asX1;
    this.encAntiSatY1 = asY1;
  }

  public processDecodeSample(tapeSample: number): number {
    if (!Number.isFinite(tapeSample)) return 0;
    if (this.mode === 'off') return tapeSample;

    if (this.mode === 'dolby-b') {
      return this.bDecodeStage.decodeSample(tapeSample);
    }

    // Dolby C inversa exacta: Inv Anti-Saturation -> High-Level Decode -> Low-Level Decode -> Inv Spectral Skewing
    const unAntiSat =
      this.invAntiSatB0 * tapeSample +
      this.invAntiSatB1 * this.decAntiSatX1 -
      this.invAntiSatA1 * this.decAntiSatY1;
    this.decAntiSatX1 = tapeSample;
    this.decAntiSatY1 = unAntiSat;

    const dHigh = this.cDecodeHigh.decodeSample(unAntiSat);
    const dLow = this.cDecodeLow.decodeSample(dHigh);

    const unSkew =
      this.invSkewB0 * dLow + this.invSkewB1 * this.decSkewX1 - this.invSkewA1 * this.decSkewY1;
    this.decSkewX1 = dLow;
    this.decSkewY1 = unSkew;
    return unSkew;
  }
}
