import { scaleExpAlphaFrom48k } from '../../audio/AudioStandard';
import type { PreampHardwareConfig } from '../../machines/MachineHardwareConfig';
import { ChannelPreamp, NOMINAL_0VU_INTERNAL } from './ChannelPreamp';

/**
 * Preamplificador físico CATSAM 246 (basado en TASCAM Portastudio 246, 1985 — INPUT AMPL).
 *
 * Referencias del manual de usuario / servicio TASCAM 246:
 *  - Operacionales: NJM4560D y NJM4560DX (bipolar de bajo ruido, GBW 10 MHz, 4 V/µs,
 *    alimentación bipolar). Distinto del NJM072D (entrada JFET, 10 V/µs) usado en el 244.
 *  - Etapa de entrada discreta: incluye etapas FET discretas en el módulo Input Amplifier
 *    (referencia exacta del dispositivo discreto y valores pasivos locales marcados como
 *    APPROXIMATION / PENDING hasta verificación directa del plano de partes PCB 246).
 *  - Niveles eléctricos publicados (0 dBV = 1 V RMS):
 *    · MIC/LINE (Canales 1–6): Z_in = 100 kΩ (fuente < 10 kΩ),
 *      MIC nominal -60 dBV (1 mV) / máx. -10 dBV (0,3 V),
 *      LINE nominal -10 dBV (0,3 V) / máx. +15 dBV (5,6 V RMS), TRIM = 50 dB.
 *    · LINE B (Canales 5–6, RCA traseros): Z_in = 28 kΩ, nominal -10 dBV (0,3 V),
 *      máx. +15 dBV (5,6 V RMS); entra posterior al TRIM MIC con su propio nivel LINE B.
 *
 * Aproximaciones documentadas:
 *  - El comportamiento de asimetría discreta FET + saturación bipolar de la etapa NJM4560D/DX
 *    y el umbral de retención del LED OVERLOAD (+22 dB sobre nominal) están calibrados a partir
 *    de las especificaciones publicadas del 246 y de las hojas de datos NJM4560, no medidos en
 *    banco sobre un circuito físico ni copiados del par diferencial 2SK68AL + NJM072D del 244.
 */
export class Preamp246 implements ChannelPreamp {
  public readonly topology = 'discrete-fet-njm4560' as const;

  private readonly sampleRate: number;
  private readonly trimSmoothCoeff: number;
  private readonly trimRangeDb: number;
  private readonly hasOlLed: boolean;
  private readonly overloadThreshold: number;
  private readonly railLimit: number;
  private readonly fetAsymColor: number;
  private readonly postStageNoiseRms: number;
  private readonly inputReferredNoiseRms: number;
  private readonly maxSlewStepPerSample: number;

  private trimDb = 0;
  private trimLinear = 1.0;
  private targetTrimLinear = 1.0;
  private lastShapedInput = 0;
  private lastSlewOut = 0;
  private overloadHoldSamples = 0;
  private overloadActive = false;
  private noiseSeed = 1985246;

  // Red de acoplamiento de entrada MIC/LINE (~100 kΩ, polo subsónico aproximado ~0.2 Hz)
  private readonly inHpfB0: number;
  private readonly inHpfB1: number;
  private readonly inHpfA1: number;
  private inHpfX1 = 0;
  private inHpfY1 = 0;

  // Red de acoplamiento de entrada LINE B (Z_in = 28 kΩ verificado, polo subsónico ~0.57 Hz con 10 µF aprox.)
  private readonly lineBHpfB0: number;
  private readonly lineBHpfB1: number;
  private readonly lineBHpfA1: number;
  private lineBHpfX1 = 0;
  private lineBHpfY1 = 0;

  // Acoplamiento de salida hacia etapa EQ / fader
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
    this.fetAsymColor = preampConfig.harmonicColor?.value ?? 0.011;
    this.postStageNoiseRms = preampConfig.electronicNoiseInternal?.value ?? 0.0000105;
    this.inputReferredNoiseRms = preampConfig.inputReferredNoiseInternal?.value ?? 0.000000108;

    // NJM4560 slew rate = 4 V/µs (pico de salida ~13 V -> tasa normalizada al rango interno del 246)
    // En 44.1 kHz..96 kHz, 4 V/µs equivale a varios veces la escala completa por muestra;
    // actúa solo ante sobreimpulsos extremos de alta frecuencia sin colorear el rango audible lineal.
    const nominalRmsVolts = preampConfig.lineNominalVolts.value;
    const njm4560SlewVoltsPerSec = 4_000_000;
    const voltsToInternal = NOMINAL_0VU_INTERNAL / nominalRmsVolts;
    this.maxSlewStepPerSample = (njm4560SlewVoltsPerSec * voltsToInternal) / Math.max(8000, sampleRate);

    // Z_in MIC/LINE verificado 100 kΩ; C_in estimado 10 µF (~0.159 Hz)
    const inCoeffs = this.computeFirstOrderHpf(0.16);
    this.inHpfB0 = inCoeffs.b0;
    this.inHpfB1 = inCoeffs.b1;
    this.inHpfA1 = inCoeffs.a1;

    // Z_in LINE B verificado 28 kΩ; C_in estimado 10 µF (~0.568 Hz)
    const lineBCoeffs = this.computeFirstOrderHpf(1 / (2 * Math.PI * 28000 * 10e-6));
    this.lineBHpfB0 = lineBCoeffs.b0;
    this.lineBHpfB1 = lineBCoeffs.b1;
    this.lineBHpfA1 = lineBCoeffs.a1;

    // Acoplamiento de salida AC hacia módulo EQ NJM4560DX
    const outCoeffs = this.computeFirstOrderHpf(0.24);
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
    this.lastShapedInput = 0;
    this.lastSlewOut = 0;
    this.overloadHoldSamples = 0;
    this.overloadActive = false;
    this.inHpfX1 = 0;
    this.inHpfY1 = 0;
    this.lineBHpfX1 = 0;
    this.lineBHpfY1 = 0;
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

  /**
   * Etapa híbrida discreta FET + operacional bipolar NJM4560D/DX:
   *  - Curvatura cuadrática leve propia de la etapa FET de entrada antes de realimentación.
   *  - Recorte bipolar más firme del NJM4560D/DX al superar el umbral +15 dBV (5.6 V RMS).
   */
  private shapeFetNjm4560Stage(v: number): number {
    const r = this.railLimit;
    const norm = v / r;
    const quad = v + this.fetAsymColor * norm * norm * r * 0.08;
    const absQ = Math.abs(quad);
    const knee = r * 0.84;
    if (absQ <= knee) {
      return quad - this.fetAsymColor * norm * norm * quad * 0.06;
    }
    const span = r * 1.02 - knee;
    const compressed = knee + span * Math.tanh((absQ - knee) / span);
    return quad < 0 ? -compressed : compressed;
  }

  /**
   * Procesa la entrada dedicada LINE B (solo canales 5 y 6 del 246):
   * Z_in = 28 kΩ, nominal -10 dBV, máx +15 dBV, control propio de nivel LINE B y bypass de TRIM MIC.
   */
  public processLineBSample(inputSample: number, lineBGain = 1): number {
    if (!Number.isFinite(inputSample)) return 0;

    const safeGain = Math.max(0, Math.min(2, Number.isFinite(lineBGain) ? lineBGain : 1));
    const inCoupled =
      this.lineBHpfB0 * inputSample +
      this.lineBHpfB1 * this.lineBHpfX1 -
      this.lineBHpfA1 * this.lineBHpfY1;
    this.lineBHpfX1 = inputSample;
    this.lineBHpfY1 = inCoupled;

    const scaled = inCoupled * safeGain + this.nextGaussianApproxSample() * this.postStageNoiseRms * 0.7;
    const shaped = this.shapeFetNjm4560Stage(scaled);
    const out =
      this.outHpfB0 * shaped + this.outHpfB1 * this.outHpfX1 - this.outHpfA1 * this.outHpfY1;
    this.outHpfX1 = shaped;
    this.outHpfY1 = out;
    return out;
  }

  public processSample(inputSample: number, applyTrim = true): number {
    if (!Number.isFinite(inputSample)) return 0;

    // En TASCAM 246, TAPE (canales 1-4) ingresa después del preamp MIC/LINE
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

    // 1. Acoplamiento AC de entrada MIC/LINE (Z_in = 100 kΩ)
    const inCoupled =
      this.inHpfB0 * inputSample + this.inHpfB1 * this.inHpfX1 - this.inHpfA1 * this.inHpfY1;
    this.inHpfX1 = inputSample;
    this.inHpfY1 = inCoupled;

    // 2. Piso de ruido en dos etapas (etapa discreta FET + NJM4560D)
    let inputWithNoise = inCoupled;
    let postNoise = 0;
    if (this.inputReferredNoiseRms > 0 || this.postStageNoiseRms > 0) {
      inputWithNoise += this.nextGaussianApproxSample() * this.inputReferredNoiseRms;
      postNoise = this.nextGaussianApproxSample() * this.postStageNoiseRms;
    }

    // 3. Ganancia TRIM (0..+50 dB) sobre etapa FET + NJM4560D
    const gained = inputWithNoise * this.trimLinear + postNoise;

    // 4. Indicador OVERLOAD por canal (+22 dB sobre nominal, retención ~250 ms)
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

    // 5. No linealidad discreta FET + techo bipolar NJM4560D con oversampling 2x selectivo cerca de techo
    let shaped: number;
    const gate = this.railLimit * 0.74;
    if (Math.abs(gained) > gate || Math.abs(this.lastShapedInput) > gate) {
      const mid = 0.5 * (this.lastShapedInput + gained);
      const y0 = this.shapeFetNjm4560Stage(mid);
      const y1 = this.shapeFetNjm4560Stage(gained);
      shaped = Math.abs(gained) > this.railLimit * 0.82 ? 0.5 * (y0 + y1) : y1;
    } else {
      shaped = this.shapeFetNjm4560Stage(gained);
    }
    this.lastShapedInput = gained;

    // 6. Protección de slew rate físico NJM4560D (4 V/µs) ante transitorios extremos
    const delta = shaped - this.lastSlewOut;
    const slewed =
      Math.abs(delta) > this.maxSlewStepPerSample
        ? this.lastSlewOut + Math.sign(delta) * this.maxSlewStepPerSample
        : shaped;
    this.lastSlewOut = slewed;

    // 7. Acoplamiento AC de salida hacia etapa EQ (NJM4560DX)
    const out =
      this.outHpfB0 * slewed + this.outHpfB1 * this.outHpfX1 - this.outHpfA1 * this.outHpfY1;
    this.outHpfX1 = slewed;
    this.outHpfY1 = out;
    return out;
  }
}
