import { scaleExpAlphaFrom48k } from '../../audio/AudioStandard';
import { param } from '../../machines/Machine';
import type { PreampHardwareConfig } from '../../machines/MachineHardwareConfig';
import { ChannelPreamp, NOMINAL_0VU_INTERNAL } from './ChannelPreamp';

export type FostexX15PreampInputMode = 'mic' | 'line' | 'remix' | 'off';

/**
 * Configuración hardware del preamplificador de entrada del Fostex X-15 Multitracker (1983).
 *
 * Basado en manual de servicio y manual de usuario Fostex X-15:
 *  - Placa MIC AMPLIFIER documentada con operacional doble NJM4559DF y transistores
 *    bipolares 2SC2240BL, 2SA1015GR y 2SC1815GR (sin topología JFET ni Clase A inventada).
 *  - Entrada MIC: -50 dBV nominal (3,16 mV), -60 dBV mínimo (1 mV), -20 dBV máximo (100 mV), 50 kΩ.
 *  - Entrada LINE: -20 dBV nominal (100 mV), +20 dBV máximo (10 V), 20 kΩ.
 */
export const FOSTEX_X15_PREAMP_HARDWARE_CONFIG: PreampHardwareConfig = {
  topology: 'fostex-x15-mic-line',
  circuitModel: 'fostex-x15',
  hasOverloadLed: false,
  inputImpedanceOhms: param(
    50000,
    'VERIFIED',
    'Manual de usuario/servicio Fostex X-15: impedancia de entrada MIC 50 kΩ (LINE 20 kΩ)'
  ),
  micNominalVolts: param(
    0.003162,
    'VERIFIED',
    'Fostex X-15: nivel nominal MIC -50 dBV (3,16 mV RMS); mínimo -60 dBV (1 mV RMS)'
  ),
  lineNominalVolts: param(
    0.1,
    'VERIFIED',
    'Fostex X-15: nivel nominal LINE -20 dBV (100 mV RMS)'
  ),
  maxInputVolts: param(
    10.0,
    'VERIFIED',
    'Fostex X-15: entrada máxima LINE +20 dBV (10 V RMS); entrada máxima MIC -20 dBV (0,1 V RMS)'
  ),
  trimRangeDb: param(
    40,
    'APPROXIMATION',
    'Diferencia nominal LINE (-20 dBV) a MIC (-50 dBV) de 30 dB (VERIFIED); margen hasta +40 dB para sensibilidad mínima MIC -60 dBV'
  ),
  overloadLedAboveNominalDb: param(
    20,
    'APPROXIMATION',
    'El X-15 carece de LED OL dedicado y muestra picos en el medidor de canal (-20 a +6 dB)'
  ),
  lineBNominalVolts: param(
    0.1,
    'VERIFIED',
    'Referencia de entrada LINE -20 dBV (0,1 V RMS)'
  ),
  lineBInputImpedanceOhms: param(
    20000,
    'VERIFIED',
    'Manual de usuario/servicio Fostex X-15: impedancia de entrada LINE 20 kΩ'
  ),
  harmonicColor: param(
    0.011,
    'APPROXIMATION',
    'Curva armónica aproximada de etapa bipolar 2SC2240BL/2SA1015GR/2SC1815GR + NJM4559DF (medición física PENDING)'
  ),
  electronicNoiseInternal: param(
    0.000018,
    'APPROXIMATION',
    'Piso de ruido post-etapa aproximado de placa MIC/LINE Fostex X-15'
  ),
  inputReferredNoiseInternal: param(
    0.00000022,
    'APPROXIMATION',
    'Ruido térmico/1-f referido a entrada aproximado para 2SC2240BL + NJM4559DF'
  ),
};

/**
 * Emulación del preamplificador de entrada A/B del Fostex X-15 Multitracker (1983).
 *
 * Topología documentada en placa MIC AMPLIFIER (manual de servicio Fostex X-15):
 *  - Operacional doble NJM4559DF + transistores bipolares discretos 2SC2240BL (bajo ruido),
 *    2SA1015GR y 2SC1815GR.
 *  - Selector MIC (-50 dBV nom / -60 dBV min / -20 dBV max / 50 kΩ) vs LINE (-20 dBV nom / +20 dBV max / 20 kΩ).
 *  - En modo REMIX el previo MIC/LINE queda completamente fuera de ruta (bypass limpio a fader/EQ).
 *
 * Sin mediciones de laboratorio del circuito físico (`harmonicColor` y curva exacta de ganancia `APPROXIMATION` / `PENDING`).
 * Cero asignaciones de memoria dentro de `processSample()`.
 */
export class PreampFostexX15 implements ChannelPreamp {
  public readonly topology = 'fostex-x15-mic-line' as const;

  private readonly sampleRate: number;
  private readonly trimSmoothCoeff: number;
  private readonly trimRangeDb: number;
  private readonly micRailLimit: number;
  private readonly lineRailLimit: number;
  private readonly harmonicColor: number;
  private readonly postStageNoiseRms: number;
  private readonly inputReferredNoiseRms: number;
  private readonly maxSlewPerHalfStep: number;

  private inputMode: FostexX15PreampInputMode = 'line';
  private trimDb = 0;
  private trimLinear = 1.0;
  private targetTrimLinear = 1.0;
  private noiseSeed = 1983015;

  // Ruido 1/f (3 polos Paul Kellet) + ruido blanco
  private inPinkB0 = 0;
  private inPinkB1 = 0;
  private inPinkB2 = 0;
  private postPinkB0 = 0;
  private postPinkB1 = 0;
  private postPinkB2 = 0;

  // Acoplamiento AC entrada (~0.9 Hz) y salida (~0.8 Hz)
  private readonly inHpfB0: number;
  private readonly inHpfB1: number;
  private readonly inHpfA1: number;
  private inHpfX1 = 0;
  private inHpfY1 = 0;

  // Limitación de ancho de banda dependiente de ganancia (NJM4559DF + 2SC2240BL)
  private bwB0 = 1;
  private bwB1 = 0;
  private bwA1 = 0;
  private bwX1 = 0;
  private bwY1 = 0;

  // Sobremuestreo 2× (interpolador half-band 10 taps + slew + decimador Butterworth 4.º orden)
  private upX1 = 0;
  private upX2 = 0;
  private upX3 = 0;
  private upX4 = 0;
  private upX5 = 0;
  private upX6 = 0;
  private upX7 = 0;
  private upX8 = 0;
  private upX9 = 0;
  private slewState = 0;

  private readonly dec1B0: number;
  private readonly dec1B1: number;
  private readonly dec1B2: number;
  private readonly dec1A1: number;
  private readonly dec1A2: number;
  private readonly dec2B0: number;
  private readonly dec2B1: number;
  private readonly dec2B2: number;
  private readonly dec2A1: number;
  private readonly dec2A2: number;
  private dec1Z1 = 0;
  private dec1Z2 = 0;
  private dec2Z1 = 0;
  private dec2Z2 = 0;

  private readonly outHpfB0: number;
  private readonly outHpfB1: number;
  private readonly outHpfA1: number;
  private outHpfX1 = 0;
  private outHpfY1 = 0;

  constructor(
    sampleRate: number,
    preampConfig: PreampHardwareConfig = FOSTEX_X15_PREAMP_HARDWARE_CONFIG
  ) {
    this.sampleRate = sampleRate;
    this.trimSmoothCoeff = scaleExpAlphaFrom48k(0.018, sampleRate);
    this.trimRangeDb = preampConfig.trimRangeDb.value;

    // MIC max (-20 dBV) respecto a MIC nominal (-50 dBV): +30 dB => ~31.62 * 0 VU
    // LINE max (+20 dBV) respecto a LINE nominal (-20 dBV): +40 dB => 100 * 0 VU (con divisor 20 kΩ)
    const micToMaxRatio = 0.1 / Math.max(1e-6, preampConfig.micNominalVolts.value);
    const lineToMaxRatio =
      preampConfig.maxInputVolts.value / Math.max(1e-6, preampConfig.lineNominalVolts.value);
    this.micRailLimit = NOMINAL_0VU_INTERNAL * Math.max(10, micToMaxRatio);
    this.lineRailLimit = NOMINAL_0VU_INTERNAL * Math.max(20, lineToMaxRatio);

    this.harmonicColor = preampConfig.harmonicColor?.value ?? 0.011;
    this.postStageNoiseRms = preampConfig.electronicNoiseInternal?.value ?? 0.000018;
    this.inputReferredNoiseRms = preampConfig.inputReferredNoiseInternal?.value ?? 0.00000022;

    const fs2 = sampleRate * 2;
    // Slew NJM4559DF (~1.5 V/µs típico) escalado respecto a techo interno
    const maxSlewPerSec = this.micRailLimit * 190000;
    this.maxSlewPerHalfStep = maxSlewPerSec / Math.max(1, fs2);

    const inCoeffs = this.computeFirstOrderHpf(0.9);
    this.inHpfB0 = inCoeffs.b0;
    this.inHpfB1 = inCoeffs.b1;
    this.inHpfA1 = inCoeffs.a1;

    const outCoeffs = this.computeFirstOrderHpf(0.8);
    this.outHpfB0 = outCoeffs.b0;
    this.outHpfB1 = outCoeffs.b1;
    this.outHpfA1 = outCoeffs.a1;

    // Decimador Butterworth 4.º orden a 2×Fs
    const fcDec = Math.min(20500, sampleRate * 0.427);
    const omega = (2 * Math.PI * fcDec) / fs2;
    const sn = Math.sin(omega);
    const cs = Math.cos(omega);

    const alpha1 = sn / (2 * 0.5411961);
    const a0Inv1 = 1 / (1 + alpha1);
    this.dec1B0 = (1 - cs) * 0.5 * a0Inv1;
    this.dec1B1 = (1 - cs) * a0Inv1;
    this.dec1B2 = this.dec1B0;
    this.dec1A1 = -2 * cs * a0Inv1;
    this.dec1A2 = (1 - alpha1) * a0Inv1;

    const alpha2 = sn / (2 * 1.306563);
    const a0Inv2 = 1 / (1 + alpha2);
    this.dec2B0 = (1 - cs) * 0.5 * a0Inv2;
    this.dec2B1 = (1 - cs) * a0Inv2;
    this.dec2B2 = this.dec2B0;
    this.dec2A1 = -2 * cs * a0Inv2;
    this.dec2A2 = (1 - alpha2) * a0Inv2;

    this.updateBandwidthPole();
  }

  private computeFirstOrderHpf(fcHz: number): { b0: number; b1: number; a1: number } {
    const safeFc = Math.max(0.1, Math.min(this.sampleRate * 0.45, fcHz));
    const k = Math.tan((Math.PI * safeFc) / this.sampleRate);
    const norm = 1 / (1 + k);
    return {
      b0: norm,
      b1: -norm,
      a1: (k - 1) * norm,
    };
  }

  private computeFirstOrderLpf(fcHz: number): { b0: number; b1: number; a1: number } {
    const safeFc = Math.max(100, Math.min(this.sampleRate * 0.47, fcHz));
    const k = Math.tan((Math.PI * safeFc) / this.sampleRate);
    const norm = 1 / (1 + k);
    return {
      b0: k * norm,
      b1: k * norm,
      a1: (k - 1) * norm,
    };
  }

  private updateBandwidthPole(): void {
    // Ancho de banda aproximado de etapa NJM4559DF + BJT: ~48 kHz en LINE,
    // cerrándose hacia ~15.5 kHz en ganancia máxima de MIC (+40 dB)
    const g = Math.max(1.0, this.trimLinear);
    const fc = Math.max(15000, 48000 / (1 + 0.022 * (g - 1)));
    const lpf = this.computeFirstOrderLpf(fc);
    this.bwB0 = lpf.b0;
    this.bwB1 = lpf.b1;
    this.bwA1 = lpf.a1;
  }

  public setInputMode(mode: FostexX15PreampInputMode, immediate = false): void {
    this.inputMode = mode;
    if (mode === 'line') {
      this.setTrimDb(0, immediate);
    } else if (mode === 'mic' && this.trimDb < 1) {
      // Ganancia nominal MIC (-50 dBV vs -20 dBV = +30 dB) si venía de LINE
      this.setTrimDb(30, immediate);
    }
  }

  public getInputMode(): FostexX15PreampInputMode {
    return this.inputMode;
  }

  public setTrimDb(trimDb: number, immediate = false): void {
    const clampedDb = Math.max(
      0,
      Math.min(this.trimRangeDb, Number.isFinite(trimDb) ? trimDb : 0)
    );
    if (clampedDb === this.trimDb && (!immediate || this.trimLinear === this.targetTrimLinear)) {
      return;
    }
    this.trimDb = clampedDb;
    this.targetTrimLinear = Math.pow(10, clampedDb / 20);
    if (immediate) {
      this.trimLinear = this.targetTrimLinear;
      this.updateBandwidthPole();
    }
  }

  public getTrimDb(): number {
    return this.trimDb;
  }

  public hasHardwareOverloadLed(): boolean {
    return false;
  }

  public isOverloadLedLit(): boolean {
    return false;
  }

  public reset(): void {
    this.inPinkB0 = 0;
    this.inPinkB1 = 0;
    this.inPinkB2 = 0;
    this.postPinkB0 = 0;
    this.postPinkB1 = 0;
    this.postPinkB2 = 0;
    this.inHpfX1 = 0;
    this.inHpfY1 = 0;
    this.bwX1 = 0;
    this.bwY1 = 0;
    this.upX1 = 0;
    this.upX2 = 0;
    this.upX3 = 0;
    this.upX4 = 0;
    this.upX5 = 0;
    this.upX6 = 0;
    this.upX7 = 0;
    this.upX8 = 0;
    this.upX9 = 0;
    this.slewState = 0;
    this.dec1Z1 = 0;
    this.dec1Z2 = 0;
    this.dec2Z1 = 0;
    this.dec2Z2 = 0;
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

  private nextInputNoiseSample(): number {
    const wPink = this.nextGaussianApproxSample();
    const wFlat = this.nextGaussianApproxSample();
    this.inPinkB0 = 0.99765 * this.inPinkB0 + wPink * 0.099046;
    this.inPinkB1 = 0.963 * this.inPinkB1 + wPink * 0.2965164;
    this.inPinkB2 = 0.57 * this.inPinkB2 + wPink * 1.0526913;
    const pink = (this.inPinkB0 + this.inPinkB1 + this.inPinkB2 + wPink * 0.1848) * 0.37;
    return 0.52 * pink + 0.48 * wFlat;
  }

  private nextPostNoiseSample(): number {
    const wPink = this.nextGaussianApproxSample();
    const wFlat = this.nextGaussianApproxSample();
    this.postPinkB0 = 0.99765 * this.postPinkB0 + wPink * 0.099046;
    this.postPinkB1 = 0.963 * this.postPinkB1 + wPink * 0.2965164;
    this.postPinkB2 = 0.57 * this.postPinkB2 + wPink * 1.0526913;
    const pink = (this.postPinkB0 + this.postPinkB1 + this.postPinkB2 + wPink * 0.1848) * 0.37;
    return 0.56 * pink + 0.44 * wFlat;
  }

  private processNonlinearHalfStep(target: number, activeRail: number): number {
    const dv = target - this.slewState;
    const slewKnee = this.maxSlewPerHalfStep * 0.75;
    const slewSpan = Math.max(1e-6, this.maxSlewPerHalfStep - slewKnee);
    const absDv = Math.abs(dv);
    let limitedDv = dv;
    if (absDv > slewKnee) {
      const compressedDv = slewKnee + slewSpan * Math.tanh((absDv - slewKnee) / slewSpan);
      limitedDv = dv < 0 ? -compressedDv : compressedDv;
    }
    this.slewState += limitedDv;

    // Curvatura suave de etapa diferencial BJT (2SC2240BL) + clase AB NJM4559DF
    const norm = this.slewState / activeRail;
    const shaped =
      this.harmonicColor > 0 && this.slewState !== 0
        ? this.slewState +
          this.harmonicColor *
            (0.18 * norm * norm * activeRail - 0.14 * norm * norm * this.slewState)
        : this.slewState;

    if (shaped >= 0) {
      const knee = activeRail * 0.76;
      if (shaped <= knee) return shaped;
      const ceil = activeRail * 0.94;
      const span = Math.max(1e-6, ceil - knee);
      return knee + span * Math.tanh((shaped - knee) / span);
    }

    const absNeg = -shaped;
    const kneeNeg = activeRail * 0.82;
    if (absNeg <= kneeNeg) return shaped;
    const ceilNeg = activeRail * 1.06;
    const spanNeg = Math.max(1e-6, ceilNeg - kneeNeg);
    return -(kneeNeg + spanNeg * Math.tanh((absNeg - kneeNeg) / spanNeg));
  }

  private stepDecimator(x: number): number {
    const y1 = this.dec1B0 * x + this.dec1Z1;
    this.dec1Z1 = this.dec1B1 * x - this.dec1A1 * y1 + this.dec1Z2;
    this.dec1Z2 = this.dec1B2 * x - this.dec1A2 * y1;

    const y2 = this.dec2B0 * y1 + this.dec2Z1;
    this.dec2Z1 = this.dec2B1 * y1 - this.dec2A1 * y2 + this.dec2Z2;
    this.dec2Z2 = this.dec2B2 * y1 - this.dec2A2 * y2;
    return y2;
  }

  public processSample(inputSample: number, applyTrim = true): number {
    if (!Number.isFinite(inputSample)) return 0;

    if (this.inputMode === 'off') {
      return 0;
    }

    // En modo REMIX o TAPE el previo MIC/LINE queda fuera de circuito
    if (!applyTrim || this.inputMode === 'remix') {
      return inputSample;
    }

    if (this.trimLinear !== this.targetTrimLinear) {
      const diff = this.targetTrimLinear - this.trimLinear;
      if (Math.abs(diff) < 1e-13) {
        this.trimLinear = this.targetTrimLinear;
      } else {
        this.trimLinear += diff * this.trimSmoothCoeff;
      }
      this.updateBandwidthPole();
    }

    const inCoupled =
      this.inHpfB0 * inputSample + this.inHpfB1 * this.inHpfX1 - this.inHpfA1 * this.inHpfY1;
    this.inHpfX1 = inputSample;
    this.inHpfY1 = inCoupled;

    const inNoise = this.nextInputNoiseSample() * this.inputReferredNoiseRms;
    const postNoise = this.nextPostNoiseSample() * this.postStageNoiseRms;
    const gainedLinear = (inCoupled + inNoise) * this.trimLinear + postNoise;

    const bandLimited =
      this.bwB0 * gainedLinear + this.bwB1 * this.bwX1 - this.bwA1 * this.bwY1;
    this.bwX1 = gainedLinear;
    this.bwY1 = bandLimited;

    const activeRail = this.trimDb > 6 ? this.micRailLimit : this.lineRailLimit;

    const x0 = bandLimited;
    const x1 = this.upX1;
    const x2 = this.upX2;
    const x3 = this.upX3;
    const x4 = this.upX4;
    const x5 = this.upX5;
    const x6 = this.upX6;
    const x7 = this.upX7;
    const x8 = this.upX8;
    const x9 = this.upX9;
    this.upX9 = x8;
    this.upX8 = x7;
    this.upX7 = x6;
    this.upX6 = x5;
    this.upX5 = x4;
    this.upX4 = x3;
    this.upX3 = x2;
    this.upX2 = x1;
    this.upX1 = x0;

    const midHalf =
      0.6251 * (x4 + x5) -
      0.1785 * (x3 + x6) +
      0.0757 * (x2 + x7) -
      0.0277 * (x1 + x8) +
      0.0054 * (x0 + x9);
    const y0 = this.processNonlinearHalfStep(midHalf, activeRail);
    this.stepDecimator(y0);
    const y1 = this.processNonlinearHalfStep(x4, activeRail);
    const decimated = this.stepDecimator(y1);

    const out =
      this.outHpfB0 * decimated + this.outHpfB1 * this.outHpfX1 - this.outHpfA1 * this.outHpfY1;
    this.outHpfX1 = decimated;
    this.outHpfY1 = out;
    return out;
  }
}
