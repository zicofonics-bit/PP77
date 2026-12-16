import type { EqualizerHardwareConfig } from '../../machines/MachineHardwareConfig';
import {
  MM30_GRAPHIC_EQ_FREQUENCIES_HZ,
  YAMAHA_MM30_CONFIG,
} from '../../machines/yamahaMt44/YamahaMm30Config';
import { BiquadFilter } from '../filters/BiquadFilter';
import type { ChannelEqualizer } from './ChannelEqualizer';

const DEFAULT_MM30_TONE_HZ = 10000;
const DEFAULT_MM30_TONE_GAIN_DB = 12;

/**
 * Control TONE de canal del Yamaha MM30 (1983):
 * - Ecualizador shelving de alta frecuencia centrado en 10 kHz (±12 dB).
 * - En posición central (0 dB), la respuesta es estrictamente plana.
 * - Implementa `ChannelEqualizer` para ser utilizable también dentro de la arquitectura
 *   modular de EQ de C.A.S.E. (usa `highGainDb` como control TONE).
 */
export class EqYamahaMm30 implements ChannelEqualizer {
  public readonly topology = 'single-band-high-shelf' as const;

  private readonly sampleRate: number;
  private readonly highShelf: BiquadFilter;
  private readonly maxGainDb: number;
  private readonly cornerHz: number;
  private currentToneDb = 0;
  private lastToneDb = NaN;

  constructor(
    sampleRate: number,
    eqConfig: EqualizerHardwareConfig = YAMAHA_MM30_CONFIG.channelTone
  ) {
    this.sampleRate = sampleRate;
    this.highShelf = new BiquadFilter(sampleRate);
    this.maxGainDb = Math.max(1, eqConfig.gainRangeDb.value ?? DEFAULT_MM30_TONE_GAIN_DB);
    this.cornerHz = Math.min(
      sampleRate * 0.42,
      eqConfig.highShelfCornerHz?.value ?? DEFAULT_MM30_TONE_HZ
    );
    this.setToneDb(0, true);
  }

  public setToneDb(toneDb: number, immediate = false): void {
    const clamped = Math.max(
      -this.maxGainDb,
      Math.min(this.maxGainDb, Number.isFinite(toneDb) ? toneDb : 0)
    );
    this.currentToneDb = clamped;
    if (clamped !== this.lastToneDb || immediate) {
      this.lastToneDb = clamped;
      if (Math.abs(clamped) < 1e-6) {
        this.highShelf.setCoefficients(1, 0, 0, 0, 0, immediate);
      } else {
        // Shelving suave centrado hacia 10 kHz (frecuencia de inflexión ~4.2 kHz para alcanzar
        // el realce/atenuación nominal en 10 kHz igual que un control TONE pasivo/activo analógico)
        const pivotHz = Math.min(this.sampleRate * 0.4, this.cornerHz * 0.42);
        this.highShelf.setParameters('highshelf', pivotHz, 0.707, clamped, immediate);
      }
    }
  }

  public getToneDb(): number {
    return this.currentToneDb;
  }

  /** Compatibilidad con la interfaz universal ChannelEqualizer de C.A.S.E. */
  public update(
    _lowFreqHz: number,
    _lowGainDb: number,
    _highFreqHz: number,
    highGainDb: number,
    immediate = false
  ): void {
    this.setToneDb(highGainDb, immediate);
  }

  public reset(): void {
    this.highShelf.resetState();
  }

  public processSample(x: number): number {
    if (!Number.isFinite(x)) return 0;
    return this.highShelf.processSample(x);
  }
}

export type Mm30GraphicEqBands = [number, number, number, number, number, number, number];

/**
 * Ecualizador gráfico estéreo de 7 bandas del mezclador Yamaha MM30 (1983).
 * Bandas: 60 Hz, 150 Hz, 400 Hz, 1 kHz, 2.4 kHz, 6 kHz, 15 kHz (±12 dB),
 * con procesamiento L/R independiente y bypass limpio.
 */
export class YamahaMm30GraphicEq {
  public readonly sampleRate: number;
  public readonly frequenciesHz: readonly number[] = MM30_GRAPHIC_EQ_FREQUENCIES_HZ;
  private readonly maxGainDb: number;
  private readonly bandQ: number;
  private readonly filtersL: BiquadFilter[];
  private readonly filtersR: BiquadFilter[];
  private readonly gainsDb: Mm30GraphicEqBands = [0, 0, 0, 0, 0, 0, 0];
  private enabled = true;
  private hasActiveBands = false;

  constructor(sampleRate: number) {
    this.sampleRate = sampleRate;
    this.maxGainDb = YAMAHA_MM30_CONFIG.graphicEq.gainRangeDb.value;
    this.bandQ = YAMAHA_MM30_CONFIG.graphicEq.bandQ.value;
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
      this.filtersL[bandIndex].setParameters('peaking', fc, this.bandQ, clamped, immediate);
      this.filtersR[bandIndex].setParameters('peaking', fc, this.bandQ, clamped, immediate);
    }
    this.refreshHasActiveBands();
  }

  public setAllBands(gains: readonly number[], immediate = false): void {
    for (let i = 0; i < 7; i++) {
      this.setBandGainDb(i, gains[i] ?? 0, immediate);
    }
  }

  public getBandGainsDb(): Mm30GraphicEqBands {
    return [...this.gainsDb] as Mm30GraphicEqBands;
  }

  public reset(): void {
    for (let i = 0; i < 7; i++) {
      this.filtersL[i].resetState();
      this.filtersR[i].resetState();
    }
    this.refreshHasActiveBands();
  }

  public processStereoOut(inL: number, inR: number, out: { left: number; right: number }): void {
    const cleanL = Number.isFinite(inL) ? inL : 0;
    const cleanR = Number.isFinite(inR) ? inR : 0;
    if (!this.enabled || !this.hasActiveBands) {
      out.left = cleanL;
      out.right = cleanR;
      return;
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
    out.left = yL;
    out.right = yR;
  }

  public processStereoSample(inL: number, inR: number): [number, number] {
    const cleanL = Number.isFinite(inL) ? inL : 0;
    const cleanR = Number.isFinite(inR) ? inR : 0;
    if (!this.enabled || !this.hasActiveBands) return [cleanL, cleanR];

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
    return [yL, yR];
  }
}
