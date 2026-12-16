import type { EqualizerHardwareConfig } from '../../machines/MachineHardwareConfig';
import { param } from '../../machines/Machine';
import { CLARION_5500_CONFIG } from '../../machines/clarion5500/Clarion5500Config';
import { BiquadFilter } from '../filters/BiquadFilter';
import type { ChannelEqualizer } from './ChannelEqualizer';

export const CLARION_5500_EQUALIZER_HARDWARE_CONFIG: EqualizerHardwareConfig = {
  topology: 'two-band-bass-treble',
  circuitModel: 'clarion-5500',
  lowMidMinHz: param(100, 'APPROXIMATION', 'Frecuencia de estantería Bass fija en 100 Hz'),
  lowMidMaxHz: param(100, 'APPROXIMATION', 'Frecuencia de estantería Bass fija en 100 Hz'),
  midHighMinHz: param(10000, 'APPROXIMATION', 'Frecuencia de estantería Treble fija en 10 kHz'),
  midHighMaxHz: param(10000, 'APPROXIMATION', 'Frecuencia de estantería Treble fija en 10 kHz'),
  lowShelfCornerHz: param(100, 'APPROXIMATION', 'Estantería Bass ~100 Hz del XA-5500'),
  highShelfCornerHz: param(10000, 'APPROXIMATION', 'Estantería Treble ~10 kHz del XA-5500'),
  gainRangeDb: param(12, 'APPROXIMATION', 'Margen ±12 dB de controles Bass y Treble'),
  defaultQ: param(0.707, 'APPROXIMATION', 'Pendiente shelving suave 6 dB/oct'),
};

/**
 * Ecualizador de canal de 2 bandas (Bass & Treble) del Clarion XA-5500 (1983).
 * Implementa `ChannelEqualizer` para ser intercambiable con todos los modelos en C.A.S.E.
 */
export class EqClarion5500 implements ChannelEqualizer {
  public readonly topology = 'two-band-bass-treble' as const;

  private readonly sampleRate: number;
  private readonly lowShelf: BiquadFilter;
  private readonly highShelf: BiquadFilter;
  private readonly maxGainDb: number;
  private readonly defaultLowHz: number;
  private readonly defaultHighHz: number;

  private lastLowGainDb = NaN;
  private lastHighGainDb = NaN;
  private lastLowHz = NaN;
  private lastHighHz = NaN;

  constructor(
    sampleRate: number,
    eqConfig: EqualizerHardwareConfig = CLARION_5500_EQUALIZER_HARDWARE_CONFIG
  ) {
    this.sampleRate = sampleRate;
    this.lowShelf = new BiquadFilter(sampleRate);
    this.highShelf = new BiquadFilter(sampleRate);
    this.maxGainDb = Math.max(1, eqConfig.gainRangeDb.value ?? 12);
    this.defaultLowHz = eqConfig.lowShelfCornerHz?.value ?? 100;
    this.defaultHighHz = eqConfig.highShelfCornerHz?.value ?? 10000;
    this.update(this.defaultLowHz, 0, this.defaultHighHz, 0, true);
  }

  public update(
    lowFreqHz: number,
    lowGainDb: number,
    highFreqHz: number,
    highGainDb: number,
    immediate = false
  ): void {
    const lowDb = Math.max(
      -this.maxGainDb,
      Math.min(this.maxGainDb, Number.isFinite(lowGainDb) ? lowGainDb : 0)
    );
    const highDb = Math.max(
      -this.maxGainDb,
      Math.min(this.maxGainDb, Number.isFinite(highGainDb) ? highGainDb : 0)
    );
    const loHz = Math.max(
      40,
      Math.min(400, Number.isFinite(lowFreqHz) ? lowFreqHz : this.defaultLowHz)
    );
    const hiHz = Math.max(
      2000,
      Math.min(this.sampleRate * 0.42, Number.isFinite(highFreqHz) ? highFreqHz : this.defaultHighHz)
    );

    if (immediate || lowDb !== this.lastLowGainDb || loHz !== this.lastLowHz) {
      this.lastLowGainDb = lowDb;
      this.lastLowHz = loHz;
      if (Math.abs(lowDb) < 1e-6) {
        this.lowShelf.setCoefficients(1, 0, 0, 0, 0, immediate);
      } else {
        this.lowShelf.setParameters('lowshelf', loHz * 1.4, 0.707, lowDb, immediate);
      }
    }

    if (immediate || highDb !== this.lastHighGainDb || hiHz !== this.lastHighHz) {
      this.lastHighGainDb = highDb;
      this.lastHighHz = hiHz;
      if (Math.abs(highDb) < 1e-6) {
        this.highShelf.setCoefficients(1, 0, 0, 0, 0, immediate);
      } else {
        this.highShelf.setParameters('highshelf', hiHz * 0.48, 0.707, highDb, immediate);
      }
    }
  }

  public reset(): void {
    this.lowShelf.resetState();
    this.highShelf.resetState();
  }

  public processSample(x: number): number {
    if (!Number.isFinite(x)) return 0;
    return this.highShelf.processSample(this.lowShelf.processSample(x));
  }
}

export type Clarion7BandGraphicEqValues = [
  number,
  number,
  number,
  number,
  number,
  number,
  number,
];

/**
 * Ecualizador gráfico estéreo de 7 bandas del Clarion XA-5500 (1983).
 * Frecuencias verificadas: 63 Hz, 160 Hz, 400 Hz, 1 kHz, 2.5 kHz, 6.3 kHz, 16 kHz.
 * Rango: ±10 dB según especificación primaria de E&MM (junio 1983).
 * Cero asignaciones dentro de `processStereoSample()`.
 */
export class Clarion7BandGraphicEq {
  public readonly sampleRate: number;
  public readonly frequenciesHz: readonly number[] =
    CLARION_5500_CONFIG.xa5500.graphicEqCenterFreqsHz.value;
  public readonly maxGainDb: number = CLARION_5500_CONFIG.xa5500.graphicEqRangeDb.value;

  private readonly filtersL: BiquadFilter[];
  private readonly filtersR: BiquadFilter[];
  private readonly gainsDb: Clarion7BandGraphicEqValues = [0, 0, 0, 0, 0, 0, 0];
  private enabled = true;
  private hasActiveBands = false;
  private readonly outPair: [number, number] = [0, 0];

  constructor(sampleRate: number) {
    this.sampleRate = sampleRate;
    this.filtersL = this.frequenciesHz.map(() => new BiquadFilter(sampleRate));
    this.filtersR = this.frequenciesHz.map(() => new BiquadFilter(sampleRate));
    this.setAllBands([0, 0, 0, 0, 0, 0, 0], true);
  }

  public setEnabled(enabled: boolean): void {
    this.enabled = Boolean(enabled);
  }

  public isEnabled(): boolean {
    return this.enabled;
  }

  private refreshHasActiveBands(): void {
    for (let i = 0; i < 7; i++) {
      if (
        !this.filtersL[i].isIdentityPassThrough() ||
        !this.filtersR[i].isIdentityPassThrough()
      ) {
        this.hasActiveBands = true;
        return;
      }
    }
    this.hasActiveBands = false;
  }

  public setBandGainDb(bandIndex: number, gainDb: number, immediate = false): void {
    if (bandIndex < 0 || bandIndex >= 7) return;
    const clamped = Math.max(
      -this.maxGainDb,
      Math.min(this.maxGainDb, Number.isFinite(gainDb) ? gainDb : 0)
    );
    this.gainsDb[bandIndex] = clamped;
    const fc = Math.min(this.sampleRate * 0.44, this.frequenciesHz[bandIndex]);
    if (Math.abs(clamped) < 1e-6) {
      this.filtersL[bandIndex].setCoefficients(1, 0, 0, 0, 0, immediate);
      this.filtersR[bandIndex].setCoefficients(1, 0, 0, 0, 0, immediate);
    } else {
      this.filtersL[bandIndex].setParameters('peaking', fc, 1.6, clamped, immediate);
      this.filtersR[bandIndex].setParameters('peaking', fc, 1.6, clamped, immediate);
    }
    this.refreshHasActiveBands();
  }

  public setAllBands(gains: readonly number[], immediate = false): void {
    for (let i = 0; i < 7; i++) {
      this.setBandGainDb(i, gains[i] ?? 0, immediate);
    }
  }

  public getBandGainsDb(): Clarion7BandGraphicEqValues {
    return [...this.gainsDb] as Clarion7BandGraphicEqValues;
  }

  public reset(): void {
    for (let i = 0; i < 7; i++) {
      this.filtersL[i].resetState();
      this.filtersR[i].resetState();
    }
    this.refreshHasActiveBands();
  }

  public processStereoSample(inL: number, inR: number): [number, number] {
    const cleanL = Number.isFinite(inL) ? inL : 0;
    const cleanR = Number.isFinite(inR) ? inR : 0;
    if (!this.enabled || !this.hasActiveBands) {
      this.outPair[0] = cleanL;
      this.outPair[1] = cleanR;
      return this.outPair;
    }

    let yL = cleanL;
    let yR = cleanR;
    let anyActive = false;
    for (let i = 0; i < 7; i++) {
      const fL = this.filtersL[i];
      const fR = this.filtersR[i];
      if (!fL.isIdentityPassThrough() || !fR.isIdentityPassThrough()) {
        yL = fL.processSample(yL);
        yR = fR.processSample(yR);
        if (!fL.isIdentityPassThrough() || !fR.isIdentityPassThrough()) {
          anyActive = true;
        }
      }
    }
    this.hasActiveBands = anyActive;
    this.outPair[0] = yL;
    this.outPair[1] = yR;
    return this.outPair;
  }
}
