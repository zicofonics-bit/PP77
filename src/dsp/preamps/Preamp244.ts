import { scaleExpAlphaFrom48k } from '../../audio/AudioStandard';
import type { PreampHardwareConfig } from '../../machines/MachineHardwareConfig';
import { ChannelPreamp, NOMINAL_0VU_INTERNAL } from './ChannelPreamp';

/**
 * Preamplificador físico CATSAM 244 (basado en TASCAM Portastudio 244, 1982 — INPUT AMPL PCB ASSY).
 *
 * Topología reconstruida del esquemático original (Q101, Q102 + U101 NJM072D, rieles ±12 V):
 *  - Red de entrada: R101 (100 Ω) -> R148 (220 kΩ a masa) -> C102 (10 µF) -> R103 (100 kΩ a masa)
 *    con red snubber C101 (1 nF) + R102 (1 kΩ) (~159 kHz).
 *    Impedancia de entrada efectiva Z_in = 68.85 kΩ (publicada 60 kΩ); HPF de entrada = 0.159 Hz.
 *  - Par diferencial JFET apareado (Q101, Q102 = 2SK68AL): cargas R104/R105 (2.7 kΩ), cola R107 (4.7 kΩ).
 *    La simetría diferencial cancela armónicos pares dominantes en operación nominal.
 *  - Etapa operacional push-pull (U101 1/2 NJM072D, 10 V/µs): respuesta plana 20 Hz – 20 kHz
 *    incluso al máximo de TRIM (+50 dB) y recorte simétrico cercano a +15 dBV (5.6 V RMS).
 *  - Lazo TRIM (VR01 = 10 kΩ C, R113 = 30 Ω, C108 = 22 µF, C107 = 47 µF): rango 0 a +50 dB,
 *    polo subsónico combinado ~0.88 Hz (-0.01 dB @ 20 Hz).
 *  - Indicador OVERLOAD LED (D101 SLP-135B, Q103 2SC1815BL, U104 HD14049UBP):
 *    divisor R139 (100 kΩ) / R140 (12 kΩ) en salida de U101 (pin 7), dispara exactamente a +22 dB
 *    sobre nominal (+12 dBV RMS / 5.6 V pico) con retención de pulso RC (C121/R143 ~250 ms).
 *
 * Nota sobre ruido y THD:
 *  - Los pisos de ruido por etapa son estimaciones matemáticas derivadas del S/N global publicado
 *    (LINE 76 dB / MIC 65 dB sin ponderar ref. 0 VU), no mediciones aisladas en ACCESS SEND.
 *  - La distorsión modelada corresponde únicamente al preamp diferencial + NJM072D (subconjunto
 *    del 0.05% THD global del mezclador publicado en el manual).
 */
export class Preamp244 implements ChannelPreamp {
  public readonly topology = 'diff-jfet-opamp' as const;

  private readonly sampleRate: number;
  private readonly trimSmoothCoeff: number;
  private readonly trimRangeDb: number;
  private readonly hasOlLed: boolean;
  private readonly overloadThreshold: number;
  private readonly railLimit: number;
  private readonly oddNonlinearity: number;
  private readonly postStageNoiseRms: number;
  private readonly inputReferredNoiseRms: number;

  private trimDb = 0;
  private trimLinear = 1.0;
  private targetTrimLinear = 1.0;
  private lastSample = 0;
  private overloadHoldSamples = 0;
  private overloadActive = false;
  private noiseSeed = 1982244;

  // HPF acoplamiento entrada (C102 = 10 µF, R103 = 100 kΩ -> 0.159 Hz) y salida (C108 = 22 µF -> 0.88 Hz)
  private readonly inHpfB0: number;
  private readonly inHpfB1: number;
  private readonly inHpfA1: number;
  private inHpfX1 = 0;
  private inHpfY1 = 0;

  private readonly outHpfB0: number;
  private readonly outHpfB1: number;
  private readonly outHpfA1: number;
  private outHpfX1 = 0;
  private outHpfY1 = 0;

  constructor(sampleRate: number, preampConfig: PreampHardwareConfig) {
    this.sampleRate = sampleRate;
    this.trimSmoothCoeff = scaleExpAlphaFrom48k(0.015, sampleRate);
    this.trimRangeDb = preampConfig.trimRangeDb.value;
    this.hasOlLed = preampConfig.hasOverloadLed !== false;
    this.overloadThreshold =
      NOMINAL_0VU_INTERNAL * Math.pow(10, preampConfig.overloadLedAboveNominalDb.value / 20);
    this.railLimit =
      NOMINAL_0VU_INTERNAL * (preampConfig.maxInputVolts.value / preampConfig.lineNominalVolts.value);
    this.oddNonlinearity = preampConfig.harmonicColor?.value ?? 0.008;
    this.postStageNoiseRms = preampConfig.electronicNoiseInternal?.value ?? 0.00001121;
    this.inputReferredNoiseRms = preampConfig.inputReferredNoiseInternal?.value ?? 0.0000001206;

    const inCoeffs = this.computeFirstOrderHpf(1 / (2 * Math.PI * 100000 * 10e-6));
    this.inHpfB0 = inCoeffs.b0;
    this.inHpfB1 = inCoeffs.b1;
    this.inHpfA1 = inCoeffs.a1;

    // Acoplamiento AC de salida hacia etapa EQ U102 (~47 kΩ, C109 = 22 µF -> ~0.154 Hz, -0.0001 dB @ 20 Hz)
    const outCoeffs = this.computeFirstOrderHpf(0.154);
    this.outHpfB0 = outCoeffs.b0;
    this.outHpfB1 = outCoeffs.b1;
    this.outHpfA1 = outCoeffs.a1;
  }

  private computeFirstOrderHpf(fcHz: number): { b0: number; b1: number; a1: number } {
    const safeFc = Math.max(0.05, Math.min(this.sampleRate * 0.45, fcHz));
    const k = Math.tan((Math.PI * safeFc) / this.sampleRate);
    const norm = 1 / (1 + k);
    return {
      b0: norm,
      b1: -norm,
      a1: (k - 1) * norm,
    };
  }

  public setTrimDb(trimDb: number, immediate = false): void {
    const clampedDb = Math.max(0, Math.min(this.trimRangeDb, Number.isFinite(trimDb) ? trimDb : 0));
    if (clampedDb === this.trimDb && (!immediate || this.trimLinear === this.targetTrimLinear)) {
      return;
    }
    this.trimDb = clampedDb;
    this.targetTrimLinear = Math.pow(10, clampedDb / 20);
    if (immediate) {
      this.trimLinear = this.targetTrimLinear;
    }
  }

  public getTrimDb(): number {
    return this.trimDb;
  }

  public hasHardwareOverloadLed(): boolean {
    return this.hasOlLed;
  }

  public isOverloadLedLit(): boolean {
    return this.hasOlLed && this.overloadActive;
  }

  public reset(): void {
    this.lastSample = 0;
    this.overloadHoldSamples = 0;
    this.overloadActive = false;
    this.inHpfX1 = 0;
    this.inHpfY1 = 0;
    this.outHpfX1 = 0;
    this.outHpfY1 = 0;
  }

  private nextGaussianApproxSample(): number {
    let acc = 0;
    for (let k = 0; k < 3; k++) {
      this.noiseSeed = (this.noiseSeed * 1664525 + 1013904223) >>> 0;
      acc += (this.noiseSeed / 0xffffffff) * 2 - 1;
    }
    return acc;
  }

  private shapePushPullStage(v: number): number {
    // Etapa diferencial JFET + operacional push-pull NJM072D:
    // - Sin armónico par asimétrico (cancelación diferencial Q101/Q102)
    // - Mantiene linealidad estricta más allá del LED +22 dB (1.259) y +23 dB (1.413)
    // - Compresión simétrica suave al acercarse al límite de +15 dBV / 5.6 V RMS (knee = 0.80 * railLimit)
    const absV = Math.abs(v);
    const knee = this.railLimit * 0.8;
    if (absV <= knee) {
      if (this.oddNonlinearity <= 0 || absV === 0) return v;
      const n = v / this.railLimit;
      // Compresión cúbica muy sutil de 3er orden (<0.01% @ 0 VU)
      return v - this.oddNonlinearity * n * n * v * 0.15;
    }
    const span = this.railLimit - knee;
    const compressed = knee + span * Math.tanh((absV - knee) / span);
    return v < 0 ? -compressed : compressed;
  }

  public processSample(inputSample: number, applyTrim = true): number {
    if (!Number.isFinite(inputSample)) return 0;

    // En TASCAM 244, TAPE entra al selector después del preamp Q101/Q102/U101
    if (!applyTrim) {
      return inputSample;
    }

    if (this.trimLinear !== this.targetTrimLinear) {
      const diff = this.targetTrimLinear - this.trimLinear;
      if (Math.abs(diff) < 1e-13) {
        this.trimLinear = this.targetTrimLinear;
      } else {
        this.trimLinear += diff * this.trimSmoothCoeff;
      }
    }

    // 1. Acoplamiento AC de entrada C102/R103 (0.159 Hz)
    const inCoupled =
      this.inHpfB0 * inputSample + this.inHpfB1 * this.inHpfX1 - this.inHpfA1 * this.inHpfY1;
    this.inHpfX1 = inputSample;
    this.inHpfY1 = inCoupled;

    // 2. Ruido estimado en dos etapas (entrada diferencial 2SK68AL + piso de salida)
    let inputWithNoise = inCoupled;
    let postNoise = 0;
    if (this.inputReferredNoiseRms > 0 || this.postStageNoiseRms > 0) {
      const g1 = this.nextGaussianApproxSample();
      const g2 = this.nextGaussianApproxSample();
      inputWithNoise += g1 * this.inputReferredNoiseRms;
      postNoise = g2 * this.postStageNoiseRms;
    }

    // 3. Ganancia lineal con ancho de banda plano 20 Hz - 20 kHz
    const gained = inputWithNoise * this.trimLinear + postNoise;

    // 4. Detector Overload LED en pin 7 de U101 (+22 dB sobre 0 VU)
    if (this.hasOlLed) {
      if (Math.abs(gained) >= this.overloadThreshold) {
        this.overloadHoldSamples = Math.floor(this.sampleRate * 0.25);
        this.overloadActive = true;
      } else if (this.overloadHoldSamples > 0) {
        this.overloadHoldSamples--;
        if (this.overloadHoldSamples === 0) {
          this.overloadActive = false;
        }
      }
    }

    // 5. Etapa push-pull simétrica con oversampling 2x selectivo cerca del techo +15 dBV
    let shaped: number;
    const gate = this.railLimit * 0.72;
    if (Math.abs(gained) > gate || Math.abs(this.lastSample) > gate) {
      const mid = 0.5 * (this.lastSample + gained);
      const y0 = this.shapePushPullStage(mid);
      const y1 = this.shapePushPullStage(gained);
      shaped = Math.abs(gained) > this.railLimit * 0.8 ? 0.5 * (y0 + y1) : y1;
    } else {
      shaped = this.shapePushPullStage(gained);
    }
    this.lastSample = gained;

    // 6. Acoplamiento AC de salida C108 (0.875 Hz)
    const out = this.outHpfB0 * shaped + this.outHpfB1 * this.outHpfX1 - this.outHpfA1 * this.outHpfY1;
    this.outHpfX1 = shaped;
    this.outHpfY1 = out;
    return out;
  }
}
