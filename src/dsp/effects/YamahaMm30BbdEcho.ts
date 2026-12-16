import { scaleExpAlphaFrom48k } from '../../audio/AudioStandard';
import {
  YAMAHA_MM30_CONFIG,
  YamahaMm30BbdConfig,
} from '../../machines/yamahaMt44/YamahaMm30Config';
import { BiquadFilter } from '../filters/BiquadFilter';
import { NOMINAL_0VU_INTERNAL } from '../preamps/ChannelPreamp';

export interface Mm30BbdTelemetry {
  readonly enabled: boolean;
  readonly delayMs: number;
  readonly clockFrequencyHz: number;
  readonly effectiveNyquistHz: number;
  readonly repeat: number;
  readonly level: number;
  readonly compressorGain: number;
  readonly expanderGain: number;
}

/**
 * Emulación física de la unidad de eco analógico BBD interna del Yamaha MM30 (1983):
 *
 * Cadena real de hardware reconstruida etapa por etapa:
 *  1. Suma de envío ECHO + lazo de realimentación REPEAT.
 *  2. Compresor analógico 2:1 del integrado **NE571N** (mantiene señal sobre el piso BBD).
 *  3. Filtro pasa-bajos anti-aliasing de 4.º orden (dos biquads en cascada) ligado al reloj.
 *  4. Registro de desplazamiento analógico **Panasonic MN3008** de **2048 etapas** reales,
 *     gobernado por el generador de reloj bifásico **MN3101** (`T_delay = 2048 / (2 * f_clk)`):
 *     - Transferencia de carga discreta con ineficiencia acumulada (CTI) dependiente del reloj.
 *     - Saturación suave de carga de condensador BBD (permite auto-oscilación cálida controlada).
 *     - Desplazamiento de tono analógico real al variar ECHO TIME en tiempo real.
 *     - Ruido térmico y residual de reloj intrínseco del MN3008.
 *  5. Filtro pasa-bajos de reconstrucción de 4.º orden (suprime artefactos de conmutación del reloj).
 *  6. Expansor analógico 1:2 del **NE571N** (restaura dinámica y reduce ruido BBD en silencio).
 */
export class YamahaMm30BbdEcho {
  public readonly sampleRate: number;
  private readonly cfg: YamahaMm30BbdConfig;
  private readonly stageCount: number;

  // Registro físico de 2048 cubetas analógicas del MN3008 (asignado bajo demanda al habilitar)
  private buckets: Float32Array | null = null;
  private writePtr = 0;

  // Reloj MN3101: acumulador de fase de transferencia de cubetas
  private clockPhase = 0;
  private lastSampledInput = 0;
  private heldBbdOutput = 0;
  private prevBbdOutput = 0;
  private ctiLpState = 0;

  // Parámetros del panel MM30
  private enabled = true;
  private timeNormalized = 0.5; // 0..1 -> minDelayMs..maxDelayMs
  private targetClockHz = 20000;
  private smoothedClockHz = 20000;
  private readonly clockSmoothCoeff: number;
  private repeat = 0.35; // 0..1
  private level = 0.5; // 0..1

  // NE571N Compander (compresor 2:1 + expansor 1:2)
  private readonly compAttackCoeff: number;
  private readonly compReleaseCoeff: number;
  private compEnv = 0;
  private expEnv = 0;
  private lastCompGain = 1;
  private lastExpGain = 1;

  // Filtros anti-aliasing (4.º orden) y reconstrucción (4.º orden), asignados bajo demanda
  private aaLpf1: BiquadFilter | null = null;
  private aaLpf2: BiquadFilter | null = null;
  private reconLpf1: BiquadFilter | null = null;
  private reconLpf2: BiquadFilter | null = null;
  private readonly fbHpfAlpha: number;
  private fbHpfX1 = 0;
  private fbHpfY1 = 0;
  private lastFilterClockHz = -1;

  // Estado de realimentación y PRNG de ruido BBD
  private feedbackSample = 0;
  private noiseSeed = 0x30083101;

  constructor(
    sampleRate: number,
    config: YamahaMm30BbdConfig = YAMAHA_MM30_CONFIG.bbdEcho
  ) {
    this.sampleRate = sampleRate;
    this.clockSmoothCoeff = scaleExpAlphaFrom48k(0.0018, sampleRate);
    this.cfg = config;
    this.stageCount = config.stageCount.value; // 2048 etapas MN3008

    this.compAttackCoeff =
      1 - Math.exp(-1 / Math.max(1, sampleRate * (config.companderAttackMs.value / 1000)));
    this.compReleaseCoeff =
      1 - Math.exp(-1 / Math.max(1, sampleRate * (config.companderReleaseMs.value / 1000)));

    // Pasa-altos de acoplamiento en el lazo de realimentación (~90 Hz) para evitar acumulación DC
    const rcFb = 1 / (2 * Math.PI * 90);
    this.fbHpfAlpha = rcFb / (rcFb + 1 / sampleRate);

    this.setTimeNormalized(0.5, true);
  }

  private ensureAllocated(): Float32Array {
    if (!this.buckets) {
      this.buckets = new Float32Array(this.stageCount);
    }
    if (!this.aaLpf1 || !this.aaLpf2 || !this.reconLpf1 || !this.reconLpf2) {
      this.aaLpf1 = new BiquadFilter(this.sampleRate);
      this.aaLpf2 = new BiquadFilter(this.sampleRate);
      this.reconLpf1 = new BiquadFilter(this.sampleRate);
      this.reconLpf2 = new BiquadFilter(this.sampleRate);
      this.lastFilterClockHz = -1;
      this.updateAnalogFiltersForClock(this.smoothedClockHz, true);
    }
    return this.buckets;
  }

  public hasAllocatedResources(): boolean {
    return this.buckets !== null || this.aaLpf1 !== null;
  }

  public setEnabled(enabled: boolean): void {
    const next = Boolean(enabled);
    if (!next) {
      if (this.enabled) {
        this.reset();
      }
      this.enabled = false;
      this.buckets = null;
      this.aaLpf1 = null;
      this.aaLpf2 = null;
      this.reconLpf1 = null;
      this.reconLpf2 = null;
      this.lastFilterClockHz = -1;
      return;
    }
    this.enabled = true;
    this.ensureAllocated();
  }

  public isEnabled(): boolean {
    return this.enabled;
  }

  public isSettled(): boolean {
    return !this.enabled && this.smoothedClockHz === this.targetClockHz;
  }

  /**
   * Ajusta ECHO TIME (0..1 -> ~18 ms a ~102 ms) mediante la frecuencia de reloj del MN3101:
   * T_delay = 2048 / (2 * f_clk) = 1024 / f_clk  =>  f_clk = 1024 / T_delay_sec
   */
  public setTimeNormalized(norm: number, immediate = false): void {
    const clamped = Math.max(0, Math.min(1, Number.isFinite(norm) ? norm : 0.5));
    this.timeNormalized = clamped;
    const minMs = this.cfg.minDelayMs.value;
    const maxMs = this.cfg.maxDelayMs.value;
    const delayMs = minMs + (maxMs - minMs) * clamped;
    this.setDelayMs(delayMs, immediate);
  }

  public setDelayMs(delayMs: number, immediate = false): void {
    const minMs = this.cfg.minDelayMs.value;
    const maxMs = this.cfg.maxDelayMs.value;
    const clampedMs = Math.max(minMs, Math.min(maxMs, Number.isFinite(delayMs) ? delayMs : 50));
    this.timeNormalized = (clampedMs - minMs) / Math.max(1e-6, maxMs - minMs);
    // MN3008: 2048 etapas bifásicas -> N/2 = 1024 períodos de reloj para atravesar la línea
    const delaySec = clampedMs / 1000;
    this.targetClockHz = (this.stageCount * 0.5) / delaySec;
    if (immediate) {
      this.smoothedClockHz = this.targetClockHz;
      this.updateAnalogFiltersForClock(this.smoothedClockHz, true);
    }
  }

  public setRepeat(repeat: number): void {
    this.repeat = Math.max(0, Math.min(1, Number.isFinite(repeat) ? repeat : 0));
  }

  public setLevel(level: number): void {
    this.level = Math.max(0, Math.min(1, Number.isFinite(level) ? level : 0));
  }

  public getDelayMs(): number {
    return ((this.stageCount * 0.5) / Math.max(1000, this.smoothedClockHz)) * 1000;
  }

  public getClockFrequencyHz(): number {
    return this.smoothedClockHz;
  }

  public getTelemetry(): Mm30BbdTelemetry {
    return {
      enabled: this.enabled,
      delayMs: this.getDelayMs(),
      clockFrequencyHz: this.smoothedClockHz,
      effectiveNyquistHz: this.smoothedClockHz * 0.5,
      repeat: this.repeat,
      level: this.level,
      compressorGain: this.lastCompGain,
      expanderGain: this.lastExpGain,
    };
  }

  public reset(): void {
    this.buckets?.fill(0);
    this.writePtr = 0;
    this.clockPhase = 0;
    this.lastSampledInput = 0;
    this.heldBbdOutput = 0;
    this.prevBbdOutput = 0;
    this.ctiLpState = 0;
    this.compEnv = 0;
    this.expEnv = 0;
    this.lastCompGain = 1;
    this.lastExpGain = 1;
    this.feedbackSample = 0;
    this.fbHpfX1 = 0;
    this.fbHpfY1 = 0;
    this.aaLpf1?.resetState();
    this.aaLpf2?.resetState();
    this.reconLpf1?.resetState();
    this.reconLpf2?.resetState();
  }

  private updateAnalogFiltersForClock(clockHz: number, immediate = false): void {
    if (!this.aaLpf1 || !this.aaLpf2 || !this.reconLpf1 || !this.reconLpf2) {
      return;
    }
    if (!immediate && Math.abs(clockHz - this.lastFilterClockHz) < 120) {
      return;
    }
    this.lastFilterClockHz = clockHz;

    // El ancho de banda analógico útil del MN3008 queda acotado tanto por los filtros fijos del MM30
    // como por el teorema de muestreo del reloj MN3101 (Nyquist = f_clk / 2).
    const nyquistBound = clockHz * 0.36;
    const aaFc = Math.max(
      1400,
      Math.min(this.cfg.antiAliasCutoffHz.value, nyquistBound, this.sampleRate * 0.4)
    );
    const reconFc = Math.max(
      1300,
      Math.min(this.cfg.reconstructionCutoffHz.value, nyquistBound * 0.94, this.sampleRate * 0.4)
    );

    // 4.º orden Butterworth (dos secciones biquad en cascada: Q1 = 0.541, Q2 = 1.307)
    this.aaLpf1.setParameters('lowpass', aaFc, 0.541, 0, immediate);
    this.aaLpf2.setParameters('lowpass', aaFc, 1.307, 0, immediate);
    this.reconLpf1.setParameters('lowpass', reconFc, 0.541, 0, immediate);
    this.reconLpf2.setParameters('lowpass', reconFc, 1.307, 0, immediate);
  }

  private nextNoise(): number {
    this.noiseSeed = (Math.imul(1664525, this.noiseSeed) + 1013904223) >>> 0;
    const u1 = (this.noiseSeed / 4294967296) * 2 - 1;
    this.noiseSeed = (Math.imul(1664525, this.noiseSeed) + 1013904223) >>> 0;
    const u2 = (this.noiseSeed / 4294967296) * 2 - 1;
    return (u1 + u2) * 0.866;
  }

  /**
   * Procesa una muestra del bus de envío ECHO del MM30 y devuelve la salida húmeda (wet)
   * escalada por `ECHO LEVEL`.
   */
  public processSample(echoSendSample: number): number {
    if (!this.enabled) {
      if (this.smoothedClockHz !== this.targetClockHz) {
        this.smoothedClockHz = this.targetClockHz;
      }
      return 0;
    }

    const buckets = this.ensureAllocated();
    const cleanIn = Number.isFinite(echoSendSample) ? echoSendSample : 0;

    // Suavizado analógico del potenciómetro ECHO TIME -> produce barrido de pitch BBD auténtico
    if (this.smoothedClockHz !== this.targetClockHz) {
      const diff = this.targetClockHz - this.smoothedClockHz;
      if (Math.abs(diff) < 0.5) {
        this.smoothedClockHz = this.targetClockHz;
      } else {
        this.smoothedClockHz += diff * this.clockSmoothCoeff;
      }
      this.updateAnalogFiltersForClock(this.smoothedClockHz, false);
    }

    // 1. Lazo de realimentación REPEAT (con acoplamiento AC ~90 Hz y límite suave)
    const fbHp = this.fbHpfAlpha * (this.fbHpfY1 + this.feedbackSample - this.fbHpfX1);
    this.fbHpfX1 = this.feedbackSample;
    this.fbHpfY1 = fbHp;

    // Curva de REPEAT: 0 -> sin repetición; 0.85..1.0 -> auto-oscilación cálida controlada
    const fbGain = this.repeat * this.cfg.maxFeedbackGain.value;
    const summed = cleanIn + fbHp * fbGain;

    // 2. Compresor 2:1 NE571N (ley de raíz cuadrada referida a NOMINAL_0VU_INTERNAL)
    const refLevel = NOMINAL_0VU_INTERNAL;
    const absIn = Math.abs(summed);
    const cCoeff = absIn > this.compEnv ? this.compAttackCoeff : this.compReleaseCoeff;
    this.compEnv += (absIn - this.compEnv) * cCoeff;
    const compDenom = Math.sqrt(Math.max(refLevel * 0.04, this.compEnv) * refLevel);
    const compGain = Math.min(4.5, refLevel / Math.max(1e-6, compDenom));
    this.lastCompGain = compGain;
    const compressed = summed * compGain;

    // 3. Filtro anti-aliasing de 4.º orden previo al MN3008
    const aaFiltered = this.aaLpf2!.processSample(this.aaLpf1!.processSample(compressed));

    // 4. Registro de cubetas MN3008 (2048 etapas) impulsado por reloj bifásico MN3101
    // En un BBD bifásico de 2048 etapas, cada ciclo completo de reloj f_clk avanza 2 etapas
    // (una muestra útil cada ciclo de reloj, recorriendo 1024 pasos de retardo = 1024 / f_clk).
    const effectiveStages = this.stageCount >> 1; // 1024 pasos de reloj
    const clockInc = this.smoothedClockHz / this.sampleRate;
    const ceiling = this.cfg.bucketChargeCeilingInternal.value;
    const ctiLoss = Math.min(0.28, this.cfg.chargeTransferLossPerStage.value * this.stageCount);

    this.clockPhase += clockInc;
    while (this.clockPhase >= 1.0) {
      this.clockPhase -= 1.0;

      // Interpolación de muestreo en el flanco de reloj del MN3101
      const sampled =
        this.lastSampledInput + (aaFiltered - this.lastSampledInput) * (1 - this.clockPhase);

      // Saturación de carga de cubetas MN3008 + ruido térmico/reloj intrínseco
      const bucketNoise = this.nextNoise() * this.cfg.bbdNoiseFloorRmsInternal.value;
      const chargeLimited = ceiling * Math.tanh((sampled + bucketNoise) / ceiling);

      // Leer la cubeta más antigua (1024 ciclos de reloj atrás) y escribir la nueva carga
      const readIdx = (this.writePtr - effectiveStages + this.stageCount) % this.stageCount;
      const rawDelayed = buckets[readIdx];
      buckets[this.writePtr] = chargeLimited;
      this.writePtr = (this.writePtr + 1) % this.stageCount;

      // Ineficiencia de transferencia de carga (CTI): suaviza sutilmente agudos en los 2048 traspasos
      this.ctiLpState = this.ctiLpState * ctiLoss + rawDelayed * (1 - ctiLoss);
      this.prevBbdOutput = this.heldBbdOutput;
      this.heldBbdOutput = this.ctiLpState;
    }
    this.lastSampledInput = aaFiltered;

    // Retención / interpolación lineal suave a la salida del muestreador de carga MN3008
    const bbdOut =
      this.prevBbdOutput + (this.heldBbdOutput - this.prevBbdOutput) * Math.min(1, this.clockPhase);

    // 5. Filtro de reconstrucción de 4.º orden (suprime residuos de reloj MN3101)
    const reconstructed = this.reconLpf2!.processSample(this.reconLpf1!.processSample(bbdOut));

    // 6. Expansor 1:2 NE571N (inverso complementario del compresor 2:1)
    const absRec = Math.abs(reconstructed);
    const eCoeff = absRec > this.expEnv ? this.compAttackCoeff : this.compReleaseCoeff;
    this.expEnv += (absRec - this.expEnv) * eCoeff;
    // En el NE571N, la ganancia del expansor 1:2 es linealmente proporcional a la envolvente / referencia
    const expGain = Math.max(0.04, Math.min(4.5, Math.max(refLevel * 0.04, this.expEnv) / refLevel));
    this.lastExpGain = expGain;
    const expanded = reconstructed * expGain;

    // Limitador de seguridad del lazo para auto-oscilación estable y musical (jamás NaN ni clipping digital)
    const loopCeiling = ceiling * 1.15;
    this.feedbackSample = loopCeiling * Math.tanh(expanded / loopCeiling);

    if (!this.enabled) {
      return 0;
    }
    return this.feedbackSample * this.level;
  }
}
