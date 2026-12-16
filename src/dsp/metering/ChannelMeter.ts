import { NOMINAL_0VU_INTERNAL } from '../preamps/TascamPreamp';

/**
 * Calibración de referencia y medidores por etapa para C.A.S.E. v1.0
 * (CATSAM 244 y CATE 144).
 *
 * Convenciones documentadas (verificables vs. aproximaciones):
 * - 0 VU interno (`NOMINAL_0VU_INTERNAL = 0.1`): nivel pico de una onda senoidal
 *   nominal de 0 VU (0,3 V RMS en entrada LINE del 244 [VERIFIED]; ~0,3 V/-10 dBV
 *   estimado en 144 [APPROXIMATION]). Equivale a -20,0 dBFS pico digital interno
 *   (-23,01 dBFS RMS senoidal), reservando +20 dB de headroom digital interno
 *   hasta 0 dBFS (`1.0`). Esta relación -20 dBFS = 0 VU es una [APPROXIMATION]
 *   configurable (las máquinas analógicas de 1979/1982 no tienen escala digital
 *   de fábrica).
 * - Escala VU: respuesta temporal simétrica ANSI C16.5 / IEC 60268-17
 *   (integración cuadrática media tau = 75 ms -> ~99,1 % del estado estacionario
 *   a 300 ms). Un tono senoidal de amplitud pico 0.1 (RMS 0.07071) marca 1.000
 *   (0.0 VU).
 * - Nivel instantáneo: RMS rápido de ventana corta (tau = 2,5 ms -> ~99,6 % a
 *   11 ms), invariante a fase para evitar aliasing de muestreo a 30 Hz.
 * - Pico máximo (Peak): ataque instantáneo (0 muestras) con retención 350 ms y
 *   caída de -20 dB/s. Captura transitorios breves sin pérdida entre cuadros de
 *   telemetría.
 */

export const METER_CALIBRATION = {
  /** 0.1 interno = pico senoidal de 0 VU (-20 dBFS interno). [APPROXIMATION] */
  nominal0VuInternal: NOMINAL_0VU_INTERNAL,
  /** 1.0 interno = 0 dBFS escala digital completa. */
  digital0DbfsInternal: 1.0,
  /** Relación 0 VU / 0 dBFS interno (-20 dBFS pico = 0 VU). [APPROXIMATION] */
  zeroVuDbfsPeakReference: -20.0,
  /** Relación RMS de seno a 0 VU en dBFS (-23.01 dBFS). [APPROXIMATION] */
  zeroVuDbfsRmsReference: 20 * Math.log10(NOMINAL_0VU_INTERNAL / Math.SQRT2),
  /** Constante temporal cuadrática media para integración VU ~300 ms. [VERIFIED IEC/ANSI] */
  vuTauSeconds: 0.075,
  /** Ventana rápida para nivel instantáneo invariante de fase (2.5 ms). */
  instantTauSeconds: 0.0025,
  /** Tiempo de retención de pico antes de caída -20 dB/s. */
  peakHoldSeconds: 0.35,
  /** Tiempo de retención visual del indicador de clipping/saturación. */
  clipHoldSeconds: 0.25,
  /** +22 dB sobre 0 VU en preamp CATSAM 244 (R139/R140, Sec. 6-5-2). [VERIFIED] */
  overload244Above0VuDb: 22.0,
  /** +18 dB sobre 0 VU (+8 dBV / 2,5 V RMS) límite máx. de entrada CATE 144; no posee LED OL por canal. [VERIFIED] */
  maxInput144Above0VuDb: 18.0,
} as const;

export type ChannelMeterStageId = 'input' | 'record' | 'tapePlayback';

export interface StageMeterTelemetry {
  /** Nivel instantáneo (RMS rápido 2.5 ms normalizado a seno 0 VU = 1.0) */
  instant: number;
  /** Nivel promedio ponderado VU (~300 ms normalizado a seno 0 VU = 1.0) */
  vu: number;
  /** Pico máximo retenido (amplitud pico normalizada a pico 0 VU = 1.0) */
  peak: number;
  /** Estado de clipping o saturación de esta etapa (con hold de 250 ms) */
  clip: boolean;
}

export interface ChannelTripleMeterTelemetry {
  input: StageMeterTelemetry;
  record: StageMeterTelemetry;
  tapePlayback: StageMeterTelemetry;
}

export function createIdleStageMeterTelemetry(): StageMeterTelemetry {
  return {
    instant: 0,
    vu: 0,
    peak: 0,
    clip: false,
  };
}

export function createIdleChannelTripleMeterTelemetry(): ChannelTripleMeterTelemetry {
  return {
    input: createIdleStageMeterTelemetry(),
    record: createIdleStageMeterTelemetry(),
    tapePlayback: createIdleStageMeterTelemetry(),
  };
}

export function copyStageMeterTelemetry(
  target: StageMeterTelemetry,
  src: StageMeterTelemetry
): void {
  target.instant = src.instant;
  target.vu = src.vu;
  target.peak = src.peak;
  target.clip = src.clip;
}

export function stageMeterTelemetryEqual(
  a: StageMeterTelemetry,
  b: StageMeterTelemetry
): boolean {
  return (
    a.instant === b.instant &&
    a.vu === b.vu &&
    a.peak === b.peak &&
    a.clip === b.clip
  );
}

/**
 * Convierte razón relativa a 0 VU (1.0 = 0 VU) a decibelios VU ([-60, +30]).
 */
export function vuRatioToVuDb(vuRatio: number): number {
  if (!(vuRatio > 1e-5)) return -Infinity;
  return 20 * Math.log10(vuRatio);
}

/**
 * Convierte amplitud de pico relativa a 0 VU (1.0 = pico 0.1 = -20 dBFS) a dBFS digital interno.
 * 10.0 (= 1.0 interno) -> 0.0 dBFS.
 * 1.0 (= 0.1 interno) -> -20.0 dBFS.
 */
export function zeroVuRelativePeakToDbfs(peakRelTo0Vu: number): number {
  const internalAmp = peakRelTo0Vu * NOMINAL_0VU_INTERNAL;
  if (!(internalAmp > 1e-6)) return -Infinity;
  return 20 * Math.log10(internalAmp);
}

/**
 * Convierte nivel RMS/VU normalizado (1.0 = seno pico 0.1 -> RMS 0.07071) a dBFS RMS real.
 * 1.0 -> -23.01 dBFS RMS.
 */
export function vuRatioToRmsDbfs(vuRatio: number): number {
  const rmsInternal = (vuRatio * NOMINAL_0VU_INTERNAL) / Math.SQRT2;
  if (!(rmsInternal > 1e-6)) return -Infinity;
  return 20 * Math.log10(rmsInternal);
}

/**
 * Formatea un valor en dB (VU o dBFS) de manera compacta para lectura rápida en consola.
 */
export function formatMeterDb(db: number): string {
  if (!Number.isFinite(db) || db <= -59.5) return '-∞';
  const sign = db >= 0.05 ? '+' : '';
  return `${sign}${db.toFixed(1)}`;
}

/**
 * Acumulador balístico DSP sin asignaciones de memoria por bloque.
 * Modela simultáneamente:
 *  - RMS rápido (`instant`) para nivel instantáneo invariante de fase
 *  - RMS ponderado VU (`vu`) con constante de integración ~300 ms
 *  - Detector de pico máximo con ataque 0 y retención de 350 ms (`peak`)
 *  - Latch de clipping/saturación específico de etapa (`clip`)
 */
export class ChannelMeterAccumulator {
  private readonly instAlpha: number;
  private readonly vuAlpha: number;
  private readonly peakDecayPerSample: number;
  private readonly peakHoldDurationSamples: number;
  private readonly clipHoldDurationSamples: number;
  private readonly vuScaleFromRms: number;
  private readonly peakScaleFromInternal: number;

  private instSq = 0;
  private vuSq = 0;
  private peakHold = 0;
  private peakHoldSamples = 0;
  private clipHoldSamples = 0;

  constructor(sampleRate: number) {
    const sr = Math.max(8000, sampleRate || 48000);
    this.instAlpha = 1 - Math.exp(-1 / (sr * METER_CALIBRATION.instantTauSeconds));
    this.vuAlpha = 1 - Math.exp(-1 / (sr * METER_CALIBRATION.vuTauSeconds));
    // Caída de -20 dB por segundo después del tiempo de hold
    this.peakDecayPerSample = Math.pow(10, -20 / (20 * sr));
    this.peakHoldDurationSamples = Math.max(1, Math.round(sr * METER_CALIBRATION.peakHoldSeconds));
    this.clipHoldDurationSamples = Math.max(1, Math.round(sr * METER_CALIBRATION.clipHoldSeconds));
    // Un seno de pico = NOMINAL_0VU_INTERNAL tiene RMS = NOMINAL_0VU_INTERNAL / sqrt(2) -> 1.0 VU
    this.vuScaleFromRms = Math.SQRT2 / NOMINAL_0VU_INTERNAL;
    this.peakScaleFromInternal = 1 / NOMINAL_0VU_INTERNAL;
  }

  public reset(): void {
    this.instSq = 0;
    this.vuSq = 0;
    this.peakHold = 0;
    this.peakHoldSamples = 0;
    this.clipHoldSamples = 0;
  }

  public processSample(internalSample: number, isClipping: boolean): void {
    const absX = internalSample < 0 ? -internalSample : internalSample;
    const sq = internalSample * internalSample;

    this.instSq += (sq - this.instSq) * this.instAlpha;
    this.vuSq += (sq - this.vuSq) * this.vuAlpha;
    if (sq === 0) {
      if (this.instSq < 1e-15) this.instSq = 0;
      if (this.vuSq < 1e-15) this.vuSq = 0;
    }

    if (absX >= this.peakHold) {
      this.peakHold = absX;
      this.peakHoldSamples = this.peakHoldDurationSamples;
    } else if (this.peakHoldSamples > 0) {
      this.peakHoldSamples--;
    } else {
      this.peakHold *= this.peakDecayPerSample;
      if (this.peakHold < 1e-7) {
        this.peakHold = 0;
      }
    }

    if (isClipping) {
      this.clipHoldSamples = this.clipHoldDurationSamples;
    } else if (this.clipHoldSamples > 0) {
      this.clipHoldSamples--;
    }
  }

  public isSettled(): boolean {
    return (
      this.instSq === 0 &&
      this.vuSq === 0 &&
      this.peakHold === 0 &&
      this.clipHoldSamples === 0
    );
  }

  public getVuLevel(): number {
    if (this.vuSq < 1e-14) return 0;
    return Math.sqrt(this.vuSq) * this.vuScaleFromRms;
  }

  public getInstantLevel(): number {
    if (this.instSq < 1e-14) return 0;
    return Math.sqrt(this.instSq) * this.vuScaleFromRms;
  }

  public getPeakLevel(): number {
    return this.peakHold * this.peakScaleFromInternal;
  }

  public isClipping(): boolean {
    return this.clipHoldSamples > 0;
  }

  public fillSnapshot(target: StageMeterTelemetry): void {
    target.instant = this.getInstantLevel();
    target.vu = this.getVuLevel();
    target.peak = this.getPeakLevel();
    target.clip = this.clipHoldSamples > 0;
  }

  public matchesSnapshot(snap: StageMeterTelemetry): boolean {
    return (
      snap.instant === this.getInstantLevel() &&
      snap.vu === this.getVuLevel() &&
      snap.peak === this.getPeakLevel() &&
      snap.clip === (this.clipHoldSamples > 0)
    );
  }
}
