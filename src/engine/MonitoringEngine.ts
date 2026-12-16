import { scaleExpAlphaFrom48k } from '../audio/AudioStandard';
import { MonitoringMode } from '../machines/Machine';

export interface MonitoringSignalsSnapshot {
  inputSignal: [number, number, number, number];
  toRecordSignal: [number, number, number, number];
  reproducedTapeSignal: [number, number, number, number];
  tapeCueBus: { left: number; right: number };
  mainRemixBus: { left: number; right: number };
}

/**
 * Implements Spec 9 (Monitorización):
 * - REMIX: listens to main L/R stereo buses (+ Aux Return)
 * - CUE: listens to independent 4-track TAPE CUE sub-mix
 * - AUX: listens to stereo AUX system
 * Explicitly separates the 5 signal domains (Spec 9.4).
 */
export class MonitoringEngine {
  private readonly smoothCoeff: number;
  private mode: MonitoringMode = 'remix';
  private phonesLevel = 0.85;
  private smoothedPhones = 0.85;
  private cachedPhonesGain = 1.0;
  private readonly outScratch = { outL: 0, outR: 0 };

  constructor(sampleRate = 48000) {
    this.smoothCoeff = scaleExpAlphaFrom48k(0.015, sampleRate);
  }

  public setMode(mode: MonitoringMode): void {
    this.mode = mode;
  }

  public getMode(): MonitoringMode {
    return this.mode;
  }

  public setPhonesLevel(level: number, immediate = false): void {
    this.phonesLevel = Math.max(0, Math.min(1, level));
    if (immediate) {
      this.smoothedPhones = this.phonesLevel;
      this.cachedPhonesGain =
        this.smoothedPhones <= 0.005 ? 0 : Math.pow(this.smoothedPhones / 0.85, 1.4);
    }
  }

  public getLastPhonesGain(): number {
    return this.cachedPhonesGain;
  }

  public getTargetPhonesLevel(): number {
    return this.phonesLevel;
  }

  public isSettled(): boolean {
    return this.smoothedPhones === this.phonesLevel;
  }

  public selectMonitorOutputValues(
    remixL: number,
    remixR: number,
    cueL: number,
    cueR: number,
    auxL: number,
    auxR: number
  ): { outL: number; outR: number } {
    if (this.smoothedPhones !== this.phonesLevel) {
      const diff = this.phonesLevel - this.smoothedPhones;
      if (Math.abs(diff) < 1e-13) {
        this.smoothedPhones = this.phonesLevel;
      } else {
        this.smoothedPhones += diff * this.smoothCoeff;
      }
      this.cachedPhonesGain =
        this.smoothedPhones <= 0.005 ? 0 : Math.pow(this.smoothedPhones / 0.85, 1.4);
    }

    const level = this.cachedPhonesGain;
    const out = this.outScratch;
    switch (this.mode) {
      case 'remix':
        out.outL = remixL * level;
        out.outR = remixR * level;
        break;
      case 'cue':
        out.outL = cueL * level;
        out.outR = cueR * level;
        break;
      case 'aux':
        out.outL = auxL * level;
        out.outR = auxR * level;
        break;
    }
    return out;
  }

  public selectMonitorOutput(params: {
    remixL: number;
    remixR: number;
    cueL: number;
    cueR: number;
    auxL: number;
    auxR: number;
  }): { outL: number; outR: number } {
    return this.selectMonitorOutputValues(
      params.remixL,
      params.remixR,
      params.cueL,
      params.cueR,
      params.auxL,
      params.auxR
    );
  }
}
