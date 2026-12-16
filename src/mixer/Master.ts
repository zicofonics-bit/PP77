/**
 * TASCAM 244 Master Section (Spec 8.6):
 * Controls main L/R level affecting Line Out, REMIX monitoring,
 * and main-bus recording level.
 */
import { scaleExpAlphaFrom48k } from '../audio/AudioStandard';

export class MasterSection {
  private readonly smoothCoeff: number;
  private masterFader = 0.7;
  private smoothedMasterFader = 0.7;
  private cachedMasterGain = 1.0;
  private readonly outScratch = { masterL: 0, masterR: 0, masterGain: 1.0 };

  constructor(sampleRate = 48000) {
    this.smoothCoeff = scaleExpAlphaFrom48k(0.015, sampleRate);
  }

  public setMasterFader(value: number, immediate = false): void {
    this.masterFader = Math.max(0, Math.min(1, value));
    if (immediate) {
      this.smoothedMasterFader = this.masterFader;
      this.cachedMasterGain =
        this.smoothedMasterFader <= 0.005 ? 0 : Math.pow(this.smoothedMasterFader / 0.7, 1.8);
    }
  }

  public getMasterFader(): number {
    return this.masterFader;
  }

  public isSettled(): boolean {
    return this.smoothedMasterFader === this.masterFader;
  }

  public processSample(busL: number, busR: number): { masterL: number; masterR: number; masterGain: number } {
    if (this.smoothedMasterFader !== this.masterFader) {
      const diff = this.masterFader - this.smoothedMasterFader;
      if (Math.abs(diff) < 1e-13) {
        this.smoothedMasterFader = this.masterFader;
      } else {
        this.smoothedMasterFader += diff * this.smoothCoeff;
      }
      this.cachedMasterGain =
        this.smoothedMasterFader <= 0.005 ? 0 : Math.pow(this.smoothedMasterFader / 0.7, 1.8);
    }

    const g = this.cachedMasterGain;
    const out = this.outScratch;
    out.masterL = busL * g;
    out.masterR = busR * g;
    out.masterGain = g;
    return out;
  }
}
