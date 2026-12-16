import { scaleExpAlphaFrom48k } from '../../audio/AudioStandard';
import type { PreampHardwareConfig } from '../../machines/MachineHardwareConfig';
import { ChannelPreamp, NOMINAL_0VU_INTERNAL } from './ChannelPreamp';

/**
 * Preamplificador específico del Fostex 250 Multitracker (1981).
 *
 * Especificaciones documentadas (VERIFIED):
 *  - Entrada frontal MIC/LINE desbalanceada de alta impedancia (50 kΩ).
 *  - Ganancia unitaria en posición LINE (TRIM = 0 dB, nominal -10 dBV = 0.316 V RMS).
 *  - Rango continuo de TRIM de 0 dB a +50 dB hacia sensibilidad MIC (-60 dBV = 1 mV RMS).
 *  - Cuando el selector de entrada está en TAPE, el preamplificador y su TRIM quedan
 *    completamente inactivos (entrada TAPE nominal -10 dBV directa al mezclador).
 *  - Techo máximo de entrada MIC/LINE: +12 dBV (~3.98 V RMS, +22 dB sobre 0 VU).
 *
 * Comportamiento analógico modelado (APPROXIMATION / PENDING de esquemático exacto):
 *  - Los circuitos integrados exactos del PRE no están confirmados sin esquemático original
 *    (`harmonicColor.certainty === 'PENDING'`), por lo que se implementa un modelo eléctrico
 *    plausible de etapa analógica de principios de los 80 sin atribuir ICs específicos:
 *      1. Ruido de fondo combinado 1/f (pink) + ruido blanco referido a entrada y post-etapa.
 *      2. Limitación de ancho de banda dependiente de ganancia asociada al polo dominante Miller.
 *      3. Sobremuestreo 2× alrededor del bloque no lineal con decimación Butterworth de 2.º orden.
 *      4. Limitación suave de slew rate ante transitorios rápidos de gran amplitud.
 *      5. Saturación no perfectamente simétrica (rodillas +/− diferenciadas y armónicos pares/impares).
 *      6. Recuperación progresiva de polarización/techo tras sobrecargas intensas.
 */
export class PreampFostex250 implements ChannelPreamp {
  public readonly topology = 'fostex-250-mic-line' as const;

  private readonly sampleRate: number;
  private readonly trimSmoothCoeff: number;
  private readonly trimRangeDb: number;
  private readonly hasOlLed: boolean;
  private readonly overloadThreshold: number;
  private readonly railLimit: number;
  private readonly harmonicColor: number;
  private readonly postStageNoiseRms: number;
  private readonly inputReferredNoiseRms: number;
  private readonly maxSlewPerHalfStep: number;
  private readonly overloadAttackCoeff: number;
  private readonly overloadReleaseCoeff: number;

  private trimDb = 0;
  private trimLinear = 1.0;
  private targetTrimLinear = 1.0;
  private overloadHoldSamples = 0;
  private overloadActive = false;
  private noiseSeed = 1981250;

  // Generadores 1/f (3 polos Paul Kellet) independientes para ruido referido a entrada y salida
  private inPinkB0 = 0;
  private inPinkB1 = 0;
  private inPinkB2 = 0;
  private postPinkB0 = 0;
  private postPinkB1 = 0;
  private postPinkB2 = 0;

  // Acoplamiento AC limpio de entrada (~0.5 Hz) y salida (~0.6 Hz, elimina DC de asimetría)
  private readonly inHpfB0: number;
  private readonly inHpfB1: number;
  private readonly inHpfA1: number;
  private inHpfX1 = 0;
  private inHpfY1 = 0;

  // Limitación de ancho de banda dependiente de TRIM (efecto Miller)
  private millerB0 = 1;
  private millerB1 = 0;
  private millerA1 = 0;
  private millerX1 = 0;
  private millerY1 = 0;

  // Estado de sobremuestreo 2× (interpolador half-band 10 taps), slew rate y recuperación progresiva tras sobrecarga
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
  private overloadStress = 0;

  // Filtro anti-aliasing de decimación Butterworth 4.º orden (Q1=0.5412, Q2=1.3066) a 2×Fs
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

  constructor(sampleRate: number, preampConfig: PreampHardwareConfig) {
    this.sampleRate = sampleRate;
    this.trimSmoothCoeff = scaleExpAlphaFrom48k(0.015, sampleRate);
    this.trimRangeDb = preampConfig.trimRangeDb.value;
    this.hasOlLed = preampConfig.hasOverloadLed === true;
    this.overloadThreshold =
      NOMINAL_0VU_INTERNAL * Math.pow(10, preampConfig.overloadLedAboveNominalDb.value / 20);
    // Máximo +12 dBV respecto a nominal -10 dBV (0.316 V RMS)
    this.railLimit =
      NOMINAL_0VU_INTERNAL *
      (preampConfig.maxInputVolts.value / Math.max(1e-6, preampConfig.lineNominalVolts.value));
    this.harmonicColor = preampConfig.harmonicColor?.value ?? 0.012;
    this.postStageNoiseRms = preampConfig.electronicNoiseInternal?.value ?? 0.000014;
    this.inputReferredNoiseRms = preampConfig.inputReferredNoiseInternal?.value ?? 0.00000015;

    const fs2 = sampleRate * 2;
    // Slew rate efectivo plausible (~0.82 V/µs equivalente respecto a 0 VU): transparente a 0 VU y hasta +12 dBV en audio,
    // activo progresivamente en transitorios escalón violentos y sobrecarga ultrasónica
    const maxSlewPerSec = this.railLimit * 145000;
    this.maxSlewPerHalfStep = maxSlewPerSec / Math.max(1, fs2);

    // Envolvente de estrés por sobrecarga (ataque ~1.5 ms, recuperación progresiva ~65 ms a 2×Fs)
    this.overloadAttackCoeff = 1 - Math.exp(-1 / Math.max(1, fs2 * 0.0015));
    this.overloadReleaseCoeff = 1 - Math.exp(-1 / Math.max(1, fs2 * 0.065));

    const inCoeffs = this.computeFirstOrderHpf(0.5);
    this.inHpfB0 = inCoeffs.b0;
    this.inHpfB1 = inCoeffs.b1;
    this.inHpfA1 = inCoeffs.a1;

    const outCoeffs = this.computeFirstOrderHpf(0.6);
    this.outHpfB0 = outCoeffs.b0;
    this.outHpfB1 = outCoeffs.b1;
    this.outHpfA1 = outCoeffs.a1;

    // Decimador Butterworth 4.º orden real (Q1 = 0.5412, Q2 = 1.3066) @ min(20.5 kHz, 0.427 * Fs) a 2×Fs
    const fcDec = Math.min(20500, sampleRate * 0.427);
    const omega = (2 * Math.PI * fcDec) / fs2;
    const sn = Math.sin(omega);
    const cs = Math.cos(omega);

    const alpha1 = sn / (2 * 0.5411961);
    const a0Inv1 = 1 / (1 + alpha1);
    this.dec1B0 = ((1 - cs) * 0.5) * a0Inv1;
    this.dec1B1 = (1 - cs) * a0Inv1;
    this.dec1B2 = this.dec1B0;
    this.dec1A1 = -2 * cs * a0Inv1;
    this.dec1A2 = (1 - alpha1) * a0Inv1;

    const alpha2 = sn / (2 * 1.306563);
    const a0Inv2 = 1 / (1 + alpha2);
    this.dec2B0 = ((1 - cs) * 0.5) * a0Inv2;
    this.dec2B1 = (1 - cs) * a0Inv2;
    this.dec2B2 = this.dec2B0;
    this.dec2A1 = -2 * cs * a0Inv2;
    this.dec2A2 = (1 - alpha2) * a0Inv2;

    this.updateMillerPole();
  }

  private computeFirstOrderLpf(fcHz: number): { b0: number; b1: number; a1: number } {
    if (!Number.isFinite(fcHz) || fcHz >= 2.0e6) {
      return { b0: 1, b1: 0, a1: 0 };
    }
    const f1 = Math.min(8000, this.sampleRate * 0.18);
    const f2 = Math.min(20000, this.sampleRate * 0.453);
    const r1 = f1 / fcHz;
    const r2 = f2 / fcHz;
    const t1 = 1 / (1 + r1 * r1);
    const t2 = 1 / (1 + r2 * r2);
    const u1 = Math.tan((Math.PI * f1) / this.sampleRate);
    const u2 = Math.tan((Math.PI * f2) / this.sampleRate);
    const rhs1 = (t1 - 1) / (u1 * u1);
    const rhs2 = (t2 - 1) / (u2 * u2);
    const det = t1 - t2;
    if (Math.abs(det) > 1e-18) {
      const x = (-t2 * rhs1 + t1 * rhs2) / det;
      const y = (-rhs1 + rhs2) / det;
      if (x >= 0 && y > 0) {
        const sy = Math.sqrt(y);
        const sx = Math.sqrt(x);
        const a1 = (1 - sy) / (1 + sy);
        return {
          b0: 0.5 * (1 + a1) * (1 + sx),
          b1: 0.5 * (1 + a1) * (1 - sx),
          a1,
        };
      }
    }
    const safeFc = Math.max(10, Math.min(this.sampleRate * 0.47, fcHz));
    const k = Math.tan((Math.PI * safeFc) / this.sampleRate);
    const norm = 1 / (1 + k);
    return {
      b0: k * norm,
      b1: k * norm,
      a1: (k - 1) * norm,
    };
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

  private updateMillerPole(): void {
    // Aproximación Miller dependiente de ganancia cerrada:
    // ~57 kHz en LINE (0 dB) reduciéndose progresivamente hacia ~17.3 kHz en MIC (+50 dB)
    const g = Math.max(1.0, this.trimLinear);
    const fMiller = Math.max(15000, 7.8e6 / (135 + g));
    const m = this.computeFirstOrderLpf(fMiller);
    this.millerB0 = m.b0;
    this.millerB1 = m.b1;
    this.millerA1 = m.a1;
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
      this.updateMillerPole();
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
    this.overloadHoldSamples = 0;
    this.overloadActive = false;
    this.inPinkB0 = 0;
    this.inPinkB1 = 0;
    this.inPinkB2 = 0;
    this.postPinkB0 = 0;
    this.postPinkB1 = 0;
    this.postPinkB2 = 0;
    this.inHpfX1 = 0;
    this.inHpfY1 = 0;
    this.millerX1 = 0;
    this.millerY1 = 0;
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
    this.overloadStress = 0;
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

  private nextPinkPlusWhiteInputSample(): number {
    const wPink = this.nextGaussianApproxSample();
    const wFlat = this.nextGaussianApproxSample();
    this.inPinkB0 = 0.99765 * this.inPinkB0 + wPink * 0.099046;
    this.inPinkB1 = 0.963 * this.inPinkB1 + wPink * 0.2965164;
    this.inPinkB2 = 0.57 * this.inPinkB2 + wPink * 1.0526913;
    const pink = (this.inPinkB0 + this.inPinkB1 + this.inPinkB2 + wPink * 0.1848) * 0.37;
    return 0.64 * pink + 0.36 * wFlat;
  }

  private nextPinkPlusWhitePostSample(): number {
    const wPink = this.nextGaussianApproxSample();
    const wFlat = this.nextGaussianApproxSample();
    this.postPinkB0 = 0.99765 * this.postPinkB0 + wPink * 0.099046;
    this.postPinkB1 = 0.963 * this.postPinkB1 + wPink * 0.2965164;
    this.postPinkB2 = 0.57 * this.postPinkB2 + wPink * 1.0526913;
    const pink = (this.postPinkB0 + this.postPinkB1 + this.postPinkB2 + wPink * 0.1848) * 0.37;
    return 0.58 * pink + 0.42 * wFlat;
  }

  private processNonlinearHalfStep(target: number): number {
    // 1. Limitación suave de slew rate en etapa de ganancia (transparente a 0 VU)
    const dv = target - this.slewState;
    const slewKnee = this.maxSlewPerHalfStep * 0.72;
    const slewSpan = Math.max(1e-6, this.maxSlewPerHalfStep - slewKnee);
    const absDv = Math.abs(dv);
    let limitedDv = dv;
    if (absDv > slewKnee) {
      const compressedDv = slewKnee + slewSpan * Math.tanh((absDv - slewKnee) / slewSpan);
      limitedDv = dv < 0 ? -compressedDv : compressedDv;
    }
    this.slewState += limitedDv;

    // 2. Detección de sobrecarga y recuperación progresiva tras señales intensas
    const stressThreshold = this.railLimit * 0.7;
    const absSlew = Math.abs(this.slewState);
    const overDrive = absSlew > stressThreshold
      ? Math.min(1, (absSlew - stressThreshold) / (this.railLimit * 0.65))
      : 0;
    const envCoeff =
      overDrive > this.overloadStress ? this.overloadAttackCoeff : this.overloadReleaseCoeff;
    this.overloadStress += (overDrive - this.overloadStress) * envCoeff;

    // El estrés por sobrecarga reduce levemente el techo dinámico y desplaza momentáneamente el punto de reposo
    const effRail = this.railLimit / (1 + 0.14 * this.overloadStress);
    const sagged = this.slewState - 0.04 * this.overloadStress * this.railLimit;

    // 3. Curvatura armónica asimétrica (2.º + 3.er orden) y saturación asimétrica de rieles
    const norm = sagged / effRail;
    const asymCurved =
      this.harmonicColor > 0 && sagged !== 0
        ? sagged +
          this.harmonicColor *
            (0.24 * norm * norm * effRail - 0.12 * norm * norm * sagged)
        : sagged;

    if (asymCurved >= 0) {
      const kneePos = effRail * 0.7;
      if (asymCurved <= kneePos) return asymCurved;
      const ceilPos = effRail * 0.9;
      const spanPos = Math.max(1e-6, ceilPos - kneePos);
      return kneePos + spanPos * Math.tanh((asymCurved - kneePos) / spanPos);
    }

    const absNeg = -asymCurved;
    const kneeNeg = effRail * 0.86;
    if (absNeg <= kneeNeg) return asymCurved;
    const ceilNeg = effRail * 1.12;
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

    // En modo TAPE, el TRIM y el preamplificador de micrófono quedan fuera de circuito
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
      this.updateMillerPole();
    }

    // 1. Acoplamiento AC de entrada
    const inCoupled =
      this.inHpfB0 * inputSample + this.inHpfB1 * this.inHpfX1 - this.inHpfA1 * this.inHpfY1;
    this.inHpfX1 = inputSample;
    this.inHpfY1 = inCoupled;

    // 2. Ruido 1/f + blanco en entrada (amplificado por TRIM) y piso post-etapa
    let inputWithNoise = inCoupled;
    let postNoise = 0;
    if (this.inputReferredNoiseRms > 0 || this.postStageNoiseRms > 0) {
      inputWithNoise += this.nextPinkPlusWhiteInputSample() * this.inputReferredNoiseRms;
      postNoise = this.nextPinkPlusWhitePostSample() * this.postStageNoiseRms;
    }

    // 3. Ganancia de TRIM + limitación de ancho de banda Miller
    const gainedLinear = inputWithNoise * this.trimLinear + postNoise;
    const bandLimited =
      this.millerB0 * gainedLinear +
      this.millerB1 * this.millerX1 -
      this.millerA1 * this.millerY1;
    this.millerX1 = gainedLinear;
    this.millerY1 = bandLimited;

    if (this.hasOlLed) {
      if (Math.abs(bandLimited) >= this.overloadThreshold) {
        this.overloadHoldSamples = Math.floor(this.sampleRate * 0.25);
        this.overloadActive = true;
      } else if (this.overloadHoldSamples > 0) {
        this.overloadHoldSamples--;
        if (this.overloadHoldSamples === 0) {
          this.overloadActive = false;
        }
      }
    }

    // 4. Sobremuestreo 2× (interpolador half-band 10 taps Kaiser sin asignaciones) + slew + saturación asimétrica + decimador 4.º orden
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
    const y0 = this.processNonlinearHalfStep(midHalf);
    this.stepDecimator(y0);
    const y1 = this.processNonlinearHalfStep(x4);
    const decimated = this.stepDecimator(y1);

    // 5. Acoplamiento AC de salida (elimina componente DC generada por la asimetría sin alterar >= 20 Hz)
    const out =
      this.outHpfB0 * decimated + this.outHpfB1 * this.outHpfX1 - this.outHpfA1 * this.outHpfY1;
    this.outHpfX1 = decimated;
    this.outHpfY1 = out;
    return out;
  }
}
