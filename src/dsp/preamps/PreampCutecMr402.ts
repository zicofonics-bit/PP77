import { scaleExpAlphaFrom48k } from '../../audio/AudioStandard';
import { param } from '../../machines/Machine';
import type { PreampHardwareConfig } from '../../machines/MachineHardwareConfig';
import { ChannelPreamp, NOMINAL_0VU_INTERNAL } from './ChannelPreamp';

export type CutecMr402InputMode = 'mic' | 'line';

/**
 * Configuración hardware del preamplificador de entrada del CUTEC MR402 (1983).
 *
 * Referencias documentadas (Ian Gilby, E&MM junio de 1983, pp. 74–76):
 *  - Entrada MIC frontal (jack 1/4"): nivel nominal -60 dBV (VERIFIED).
 *  - Entrada LINE posterior (RCA): nivel nominal -20 dBV (VERIFIED).
 *  - Sin indicador Overload LED por canal ni control TRIM separado en panel:
 *    la sensibilidad de grabación se ajusta mediante el selector MIC/LINE y el fader RECORD LEVEL de 45 mm.
 *  - Impedancias de entrada, topología exacta de circuito integrado/transistores y margen de headroom: PENDING
 *    (no publicados en E&MM junio 1983, One Two Testing junio 1984 ni Mix julio 1984).
 */
export const CUTEC_MR402_PREAMP_HARDWARE_CONFIG: PreampHardwareConfig = {
  topology: 'cutec-mr402-mic-line',
  circuitModel: 'cutec-mr402',
  hasOverloadLed: false,
  micNominalVolts: param(
    0.001,
    'VERIFIED',
    'Ian Gilby, Electronics & Music Maker (junio 1983, p. 76): entrada MIC -60 dBV (0,001 V RMS).'
  ),
  lineNominalVolts: param(
    0.1,
    'VERIFIED',
    'Ian Gilby, Electronics & Music Maker (junio 1983, p. 76): entrada LINE IN -20 dBV (0,1 V RMS).'
  ),
  maxInputVolts: param(
    1.0,
    'APPROXIMATION',
    'Margen operativo interno aproximado (~+20 dB sobre LINE -20 dBV) para estabilidad DSP; margen eléctrico real PENDING (no publicado).'
  ),
  trimRangeDb: param(
    40,
    'VERIFIED',
    'Diferencia documentada entre sensibilidad MIC (-60 dBV) y LINE (-20 dBV): 40 dB (E&MM junio 1983). No existe potenciómetro TRIM independiente.'
  ),
  overloadLedAboveNominalDb: param(
    18,
    'NOT_APPLICABLE',
    'El CUTEC MR402 no posee LED Overload independiente por canal; la indicación de nivel recae en los 4 VU meters.'
  ),
  harmonicColor: param(
    0.0085,
    'APPROXIMATION',
    'Coloración armónica suave reconstruida para etapa analógica de entrada de 1983; esquema eléctrico original PENDING.'
  ),
  electronicNoiseInternal: param(
    0.000024,
    'APPROXIMATION',
    'Piso de ruido electrónico aproximado de etapa de entrada analógica (esquema PENDING).'
  ),
  inputReferredNoiseInternal: param(
    0.00000028,
    'APPROXIMATION',
    'Ruido referido a entrada aproximado para etapa MIC -60 dBV (esquema PENDING).'
  ),
};

/**
 * Emulación dedicada de la etapa de entrada MIC (-60 dBV) / LINE (-20 dBV) del CUTEC MR402 (1983).
 *
 * Nivel de certeza:
 *  - Ganancia diferencial MIC vs LINE (+40 dB): VERIFIED.
 *  - Ausencia de TRIM continuo y de LED OL: VERIFIED.
 *  - Acoplamiento AC, limitación de ancho de banda y saturación suave de etapa: APPROXIMATION
 *    (sin esquema ni mediciones de laboratorio publicadas).
 *
 * Cero asignaciones de memoria dentro de `processSample()`.
 */
export class PreampCutecMr402 implements ChannelPreamp {
  public readonly topology = 'cutec-mr402-mic-line' as const;

  private readonly sampleRate: number;
  private readonly gainSmoothCoeff: number;
  private readonly trimRangeDb: number;
  private readonly micRailLimit: number;
  private readonly lineRailLimit: number;
  private readonly harmonicColor: number;
  private readonly postStageNoiseRms: number;
  private readonly inputReferredNoiseRms: number;

  private inputMode: CutecMr402InputMode = 'line';
  private trimDb = 0;
  private gainLinear = 1.0;
  private targetGainLinear = 1.0;
  private noiseSeed = 1983402;

  private inPinkB0 = 0;
  private inPinkB1 = 0;
  private inPinkB2 = 0;
  private postPinkB0 = 0;
  private postPinkB1 = 0;
  private postPinkB2 = 0;

  // Acoplamiento AC entrada (~1.2 Hz) y salida (~1.0 Hz)
  private readonly inHpfB0: number;
  private readonly inHpfB1: number;
  private readonly inHpfA1: number;
  private inHpfX1 = 0;
  private inHpfY1 = 0;

  // Limitación de ancho de banda suave (APPROXIMATION consistente con ancho de banda 40 Hz–14 kHz de la máquina)
  private bwB0 = 1;
  private bwB1 = 0;
  private bwA1 = 0;
  private bwX1 = 0;
  private bwY1 = 0;

  private readonly outHpfB0: number;
  private readonly outHpfB1: number;
  private readonly outHpfA1: number;
  private outHpfX1 = 0;
  private outHpfY1 = 0;

  constructor(
    sampleRate: number,
    preampConfig: PreampHardwareConfig = CUTEC_MR402_PREAMP_HARDWARE_CONFIG
  ) {
    this.sampleRate = sampleRate;
    this.gainSmoothCoeff = scaleExpAlphaFrom48k(0.015, sampleRate);
    this.trimRangeDb = preampConfig.trimRangeDb.value;

    // Relación LINE max / LINE nominal y MIC max equivalente: valores operativos APPROXIMATION
    const lineToMaxRatio =
      preampConfig.maxInputVolts.value / Math.max(1e-6, preampConfig.lineNominalVolts.value);
    const micToLineRatio =
      preampConfig.lineNominalVolts.value / Math.max(1e-6, preampConfig.micNominalVolts.value);
    this.lineRailLimit = NOMINAL_0VU_INTERNAL * Math.max(8, lineToMaxRatio);
    this.micRailLimit = NOMINAL_0VU_INTERNAL * Math.max(10, micToLineRatio * 0.35);

    this.harmonicColor = preampConfig.harmonicColor?.value ?? 0.0085;
    this.postStageNoiseRms = preampConfig.electronicNoiseInternal?.value ?? 0.000024;
    this.inputReferredNoiseRms = preampConfig.inputReferredNoiseInternal?.value ?? 0.00000028;

    const inCoeffs = this.computeFirstOrderHpf(1.2);
    this.inHpfB0 = inCoeffs.b0;
    this.inHpfB1 = inCoeffs.b1;
    this.inHpfA1 = inCoeffs.a1;

    const outCoeffs = this.computeFirstOrderHpf(1.0);
    this.outHpfB0 = outCoeffs.b0;
    this.outHpfB1 = outCoeffs.b1;
    this.outHpfA1 = outCoeffs.a1;

    this.updateBandwidthPole();
  }

  private computeFirstOrderHpf(fcHz: number): { b0: number; b1: number; a1: number } {
    const safeFc = Math.max(0.2, Math.min(this.sampleRate * 0.45, fcHz));
    const k = Math.tan((Math.PI * safeFc) / this.sampleRate);
    const norm = 1 / (1 + k);
    return {
      b0: norm,
      b1: -norm,
      a1: (k - 1) * norm,
    };
  }

  private computeFirstOrderLpf(fcHz: number): { b0: number; b1: number; a1: number } {
    const safeFc = Math.max(200, Math.min(this.sampleRate * 0.47, fcHz));
    const k = Math.tan((Math.PI * safeFc) / this.sampleRate);
    const norm = 1 / (1 + k);
    return {
      b0: k * norm,
      b1: k * norm,
      a1: (k - 1) * norm,
    };
  }

  private updateBandwidthPole(): void {
    // Ancho de banda aproximado de etapa de entrada (APPROXIMATION):
    // ~32 kHz en LINE, ~19 kHz en MIC (+40 dB) para coherencia analógica sin alterar banda audible.
    const fc = this.inputMode === 'mic' || this.trimDb > 20 ? 19000 : 32000;
    const lpf = this.computeFirstOrderLpf(fc);
    this.bwB0 = lpf.b0;
    this.bwB1 = lpf.b1;
    this.bwA1 = lpf.a1;
  }

  public setInputMode(mode: CutecMr402InputMode, immediate = false): void {
    this.inputMode = mode;
    const targetDb = mode === 'mic' ? this.trimRangeDb : 0;
    this.setTrimDb(targetDb, immediate);
  }

  public getInputMode(): CutecMr402InputMode {
    return this.inputMode;
  }

  public setTrimDb(trimDb: number, immediate = false): void {
    const clampedDb = Math.max(
      0,
      Math.min(this.trimRangeDb, Number.isFinite(trimDb) ? trimDb : 0)
    );
    this.trimDb = clampedDb;
    this.targetGainLinear = Math.pow(10, clampedDb / 20);
    if (immediate) {
      this.gainLinear = this.targetGainLinear;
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
    return 0.5 * pink + 0.5 * wFlat;
  }

  private nextPostNoiseSample(): number {
    const wPink = this.nextGaussianApproxSample();
    const wFlat = this.nextGaussianApproxSample();
    this.postPinkB0 = 0.99765 * this.postPinkB0 + wPink * 0.099046;
    this.postPinkB1 = 0.963 * this.postPinkB1 + wPink * 0.2965164;
    this.postPinkB2 = 0.57 * this.postPinkB2 + wPink * 1.0526913;
    const pink = (this.postPinkB0 + this.postPinkB1 + this.postPinkB2 + wPink * 0.1848) * 0.37;
    return 0.54 * pink + 0.46 * wFlat;
  }

  public processSample(inputSample: number, applyTrim = true): number {
    if (!Number.isFinite(inputSample)) return 0;
    if (!applyTrim) return inputSample;

    if (this.gainLinear !== this.targetGainLinear) {
      const diff = this.targetGainLinear - this.gainLinear;
      if (Math.abs(diff) < 1e-12) {
        this.gainLinear = this.targetGainLinear;
      } else {
        this.gainLinear += diff * this.gainSmoothCoeff;
      }
      this.updateBandwidthPole();
    }

    const inCoupled =
      this.inHpfB0 * inputSample + this.inHpfB1 * this.inHpfX1 - this.inHpfA1 * this.inHpfY1;
    this.inHpfX1 = inputSample;
    this.inHpfY1 = inCoupled;

    const inNoise = this.nextInputNoiseSample() * this.inputReferredNoiseRms;
    const postNoise = this.nextPostNoiseSample() * this.postStageNoiseRms;
    const gainedLinear = (inCoupled + inNoise) * this.gainLinear + postNoise;

    const bandLimited =
      this.bwB0 * gainedLinear + this.bwB1 * this.bwX1 - this.bwA1 * this.bwY1;
    this.bwX1 = gainedLinear;
    this.bwY1 = bandLimited;

    const activeRail = this.trimDb > 20 ? this.micRailLimit : this.lineRailLimit;
    const norm = bandLimited / activeRail;
    const colored =
      this.harmonicColor > 0 && bandLimited !== 0
        ? bandLimited +
          this.harmonicColor *
            (0.14 * norm * norm * activeRail - 0.11 * norm * norm * bandLimited)
        : bandLimited;

    const knee = activeRail * 0.78;
    let saturated = colored;
    if (Math.abs(colored) > knee) {
      const ceil = activeRail * 0.98;
      const span = Math.max(1e-6, ceil - knee);
      const sign = colored < 0 ? -1 : 1;
      saturated = sign * (knee + span * Math.tanh((Math.abs(colored) - knee) / span));
    }

    const out =
      this.outHpfB0 * saturated + this.outHpfB1 * this.outHpfX1 - this.outHpfA1 * this.outHpfY1;
    this.outHpfX1 = saturated;
    this.outHpfY1 = out;
    return out;
  }
}
