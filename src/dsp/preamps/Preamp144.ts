import { scaleExpAlphaFrom48k } from '../../audio/AudioStandard';
import type { PreampHardwareConfig } from '../../machines/MachineHardwareConfig';
import { ChannelPreamp, NOMINAL_0VU_INTERNAL } from './ChannelPreamp';

/**
 * Preamplificador físico CATE 144 (basado en TEAC Model 144 Portastudio, 1979 — MIX AMP PCB).
 *
 * Topología reconstruida del esquemático original (Q101, Q102, Q103 con rieles ±12 V):
 *  - Red de entrada: R101 (100 Ω) -> C101 (10 µF) -> R102 (68 kΩ) || C102 (4.7 nF) a masa.
 *    Impedancia de entrada efectiva Z_in = 68.1 kΩ (publicada 60 kΩ).
 *    Con una fuente nominal estándar de referencia (~600 Ω), C102 forma un pasa-bajos pasivo RF (~48 kHz).
 *  - Etapa 1 (Q101, 2SK68A JFET canal N en fuente común): carga de drenador R103 (5.6 kΩ), surtidor R107 (10 kΩ).
 *  - Etapa 2 (Q102, 2SA970 BL PNP en emisor común): compensación Miller C114 (47 pF) colector-base,
 *    generando caída progresiva de ancho de banda HF al aumentar la ganancia TRIM en modo MIC (+50 dB).
 *  - Etapa 3 (Q103, 2SA970 BL PNP seguidor de emisor Clase A): pull-up R106 (4.7 kΩ) hacia +12 V y
 *    acoplamiento de salida C107 (22 µF), originando compresión asimétrica Clase A al aproximarse al
 *    límite máximo de entrada (+8 dBV / 2.5 V RMS).
 *  - Lazo TRIM (R131 = 10 kΩ, R111 = 30 Ω, C106 = 100 µF): recorrido real 0 a +50 dB.
 *  - Sin indicador LED Overload por canal en hardware original (hasHardwareOverloadLed = false).
 *
 * Nota sobre ruido y THD:
 *  - Los pisos de ruido por etapa son estimaciones matemáticas derivadas del S/N global publicado
 *    (LINE 72 dB / MIC 60 dB sin ponderar ref. 0 VU), no mediciones aisladas de etapa.
 *  - La distorsión modelada corresponde únicamente al preamplificador discreto Clase A (subconjunto
 *    del 0.3% THD global del mezclador publicado en el manual).
 */
export class Preamp144 implements ChannelPreamp {
  public readonly topology = 'discrete-jfet-class-a' as const;

  private readonly sampleRate: number;
  private readonly trimSmoothCoeff: number;
  private readonly trimRangeDb: number;
  private readonly railLimit: number;
  private readonly asymStrength: number;
  private readonly postStageNoiseRms: number;
  private readonly inputReferredNoiseRms: number;

  private trimDb = 0;
  private trimLinear = 1.0;
  private targetTrimLinear = 1.0;
  private lastSample = 0;
  private noiseSeed = 1979144;

  // Filtro pasivo de entrada RF (C102=4.7nF con Rs_nom=600Ω + R101=100Ω -> fc ~48.4 kHz)
  private readonly rfB0: number;
  private readonly rfB1: number;
  private readonly rfA1: number;
  private rfX1 = 0;
  private rfY1 = 0;

  // Pasa-altos de acoplamiento de entrada C101 (10 µF) * R102 (68 kΩ) -> 0.234 Hz
  private readonly inHpfB0: number;
  private readonly inHpfB1: number;
  private readonly inHpfA1: number;
  private inHpfX1 = 0;
  private inHpfY1 = 0;

  // Polo dominante Miller C114 (47 pF) dependiente de ganancia cerrada (GBW ~12.6 MHz)
  private millerB0 = 1;
  private millerB1 = 0;
  private millerA1 = 0;
  private millerX1 = 0;
  private millerY1 = 0;

  // Pasa-altos subsónico del lazo C106 (100 µF) / salida C107 (22 µF), también bloquea cualquier DC de asimetría
  private subHpfB0 = 1;
  private subHpfB1 = 0;
  private subHpfA1 = 0;
  private subHpfX1 = 0;
  private subHpfY1 = 0;

  constructor(sampleRate: number, preampConfig: PreampHardwareConfig) {
    this.sampleRate = sampleRate;
    this.trimSmoothCoeff = scaleExpAlphaFrom48k(0.015, sampleRate);
    this.trimRangeDb = preampConfig.trimRangeDb.value;
    this.railLimit =
      NOMINAL_0VU_INTERNAL * (preampConfig.maxInputVolts.value / preampConfig.lineNominalVolts.value);
    this.asymStrength = preampConfig.harmonicColor?.value ?? 0.04;
    this.postStageNoiseRms = preampConfig.electronicNoiseInternal?.value ?? 0.00001776;
    this.inputReferredNoiseRms = preampConfig.inputReferredNoiseInternal?.value ?? 0.0000002164;

    // 1er orden RF entrada: C102 = 4.7 nF, R_eff = R101(100) + Rs_nom(600) = 700 Ω -> fc = 48381 Hz
    const fRf = 1 / (2 * Math.PI * 700 * 4.7e-9);
    const rfCoeffs = this.computeFirstOrderLpf(fRf);
    this.rfB0 = rfCoeffs.b0;
    this.rfB1 = rfCoeffs.b1;
    this.rfA1 = rfCoeffs.a1;

    // 1er orden bilineal acoplamiento entrada: C101 = 10 µF, R102 = 68 kΩ -> fc = 0.234 Hz
    const fIn = 1 / (2 * Math.PI * 68000 * 10e-6);
    const inCoeffs = this.computeFirstOrderHpf(fIn);
    this.inHpfB0 = inCoeffs.b0;
    this.inHpfB1 = inCoeffs.b1;
    this.inHpfA1 = inCoeffs.a1;

    this.updateGainDependentPoles(true);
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

  private updateGainDependentPoles(force = false): void {
    void force;
    // Lazo abierto Q101/Q102 con C114 = 47 pF (GBW ~12.6 MHz):
    // En LINE (G=1) el polo queda muy por encima de la banda audible (~12.6 MHz);
    // en MIC (+50 dB, G~316) cae a ~39.8 kHz (~ -0.98 dB @ 20 kHz, modelado con ajuste de magnitud continuo)
    const g = Math.max(1.0, this.trimLinear);
    const fMiller = Math.max(12000, 12.6e6 / g);
    const m = this.computeFirstOrderLpf(fMiller);
    this.millerB0 = m.b0;
    this.millerB1 = m.b1;
    this.millerA1 = m.a1;

    // Acoplamiento de salida C107 (22 µF) + polo subsónico C106 (100 µF) escalado suavemente con ganancia:
    // ~0.9 Hz en LINE -> ~2.6 Hz a máxima ganancia MIC (caída suave ~ -0.08 dB @ 20 Hz)
    const fSub = 0.9 + 1.7 * Math.min(1, (g - 1) / 315);
    const sub = this.computeFirstOrderHpf(fSub);
    this.subHpfB0 = sub.b0;
    this.subHpfB1 = sub.b1;
    this.subHpfA1 = sub.a1;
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
      this.updateGainDependentPoles(true);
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
    this.lastSample = 0;
    this.rfX1 = 0;
    this.rfY1 = 0;
    this.inHpfX1 = 0;
    this.inHpfY1 = 0;
    this.millerX1 = 0;
    this.millerY1 = 0;
    this.subHpfX1 = 0;
    this.subHpfY1 = 0;
  }

  private nextGaussianApproxSample(): number {
    // Suma de 3 variables uniformes [-1, 1] -> desviación estándar exacta = 1.0
    let acc = 0;
    for (let k = 0; k < 3; k++) {
      this.noiseSeed = (this.noiseSeed * 1664525 + 1013904223) >>> 0;
      acc += (this.noiseSeed / 0xffffffff) * 2 - 1;
    }
    return acc;
  }

  private shapeClassAStage(v: number): number {
    // No linealidad asimétrica discreta Clase A (JFET Q101 + seguidor PNP Q103 con pull-up R106=4.7k):
    // 1) Curvatura cuadrática suave de JFET (~0.04%-0.07% THD a 0 VU, nunca atribuyendo el 0.3% total del mezclador al PRE)
    // 2) Saturación asimétrica al superar el margen (+8 dBV): el semiciclo positivo se comprime antes por limitación de corriente en R106.
    const r = this.railLimit;
    const norm = v / r;
    let quad: number;
    if (this.asymStrength > 0 && norm < -1 / this.asymStrength) {
      const n0 = -1 / this.asymStrength;
      const v0 = n0 * r;
      quad = 0.75 * v0 + 0.5 * (v - v0);
    } else {
      quad = v + this.asymStrength * norm * norm * r * 0.25;
    }

    if (quad >= 0) {
      const knee = r * 0.62;
      if (quad <= knee) return quad;
      const span = r * 0.88 - knee;
      return knee + span * Math.tanh((quad - knee) / span);
    } else {
      const absQ = -quad;
      const knee = r * 0.78;
      if (absQ <= knee) return quad;
      const span = r * 1.05 - knee;
      return -(knee + span * Math.tanh((absQ - knee) / span));
    }
  }

  public processSample(inputSample: number, applyTrim = true): number {
    if (!Number.isFinite(inputSample)) return 0;

    // En TEAC 144, TAPE ingresa en S101 después de Q101-Q103 (applyTrim = false omite el preamp discreto)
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
      this.updateGainDependentPoles(false);
    }

    // 1. Red pasiva de entrada RF (C102) + acoplamiento AC (C101/R102)
    const rfOut = this.rfB0 * inputSample + this.rfB1 * this.rfX1 - this.rfA1 * this.rfY1;
    this.rfX1 = inputSample;
    this.rfY1 = rfOut;

    const inCoupled = this.inHpfB0 * rfOut + this.inHpfB1 * this.inHpfX1 - this.inHpfA1 * this.inHpfY1;
    this.inHpfX1 = rfOut;
    this.inHpfY1 = inCoupled;

    // 2. Ruido estimado en dos etapas (entrada JFET amplificada por TRIM + piso de salida)
    let inputWithNoise = inCoupled;
    let postNoise = 0;
    if (this.inputReferredNoiseRms > 0 || this.postStageNoiseRms > 0) {
      const g1 = this.nextGaussianApproxSample();
      const g2 = this.nextGaussianApproxSample();
      inputWithNoise += g1 * this.inputReferredNoiseRms;
      postNoise = g2 * this.postStageNoiseRms;
    }

    // 3. Ganancia discreta con polo Miller dependiente de TRIM (C114 = 47 pF)
    const gainedLinear = inputWithNoise * this.trimLinear + postNoise;
    const bandLimited =
      this.millerB0 * gainedLinear + this.millerB1 * this.millerX1 - this.millerA1 * this.millerY1;
    this.millerX1 = gainedLinear;
    this.millerY1 = bandLimited;

    // 4. Etapa de salida Clase A asimétrica con oversampling 2x selectivo cerca de compresión
    let shaped: number;
    const gate = this.railLimit * 0.5;
    if (Math.abs(bandLimited) > gate || Math.abs(this.lastSample) > gate) {
      const mid = 0.5 * (this.lastSample + bandLimited);
      const y0 = this.shapeClassAStage(mid);
      const y1 = this.shapeClassAStage(bandLimited);
      shaped = Math.abs(bandLimited) > this.railLimit * 0.62 ? 0.5 * (y0 + y1) : y1;
    } else {
      shaped = this.shapeClassAStage(bandLimited);
    }
    this.lastSample = bandLimited;

    // 5. Acoplamiento AC de salida C107 (22 µF) + lazo C106 (elimina componente DC de la asimetría Clase A)
    const out = this.subHpfB0 * shaped + this.subHpfB1 * this.subHpfX1 - this.subHpfA1 * this.subHpfY1;
    this.subHpfX1 = shaped;
    this.subHpfY1 = out;
    return out;
  }
}
