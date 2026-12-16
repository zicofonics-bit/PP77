/**
 * Independent N-track TAPE CUE sub-mixer (up to 12 tracks for Akai MG1212):
 * Each tape track has its own TAPE CUE GAIN and TAPE CUE PAN,
 * completely separate from the main REMIX L/R bus.
 */
import { scaleExpAlphaFrom48k } from '../audio/AudioStandard';

const SQRT1_2 = Math.SQRT1_2;
export const MAX_CUE_TRACKS = 12;

export class TapeCueMixer {
  private readonly smoothCoeff: number;
  private readonly gains = new Float64Array(MAX_CUE_TRACKS).fill(0.7);
  private readonly pans = new Float64Array(MAX_CUE_TRACKS).fill(0);
  private readonly smoothedGains = new Float64Array(MAX_CUE_TRACKS).fill(0.7);
  private readonly smoothedPans = new Float64Array(MAX_CUE_TRACKS).fill(0);
  private readonly gainCos = new Float64Array(MAX_CUE_TRACKS).fill(SQRT1_2);
  private readonly gainSin = new Float64Array(MAX_CUE_TRACKS).fill(SQRT1_2);
  private readonly outScratch = { cueL: 0, cueR: 0 };

  constructor(sampleRate = 48000) {
    this.smoothCoeff = scaleExpAlphaFrom48k(0.015, sampleRate);
  }

  public setTrackCue(trackIndex: number, gain: number, pan: number, immediate = false): void {
    if (trackIndex < 0 || trackIndex >= MAX_CUE_TRACKS) return;
    this.gains[trackIndex] = Math.max(0, Math.min(1, gain));
    this.pans[trackIndex] = Math.max(-1, Math.min(1, pan));
    if (immediate) {
      this.smoothedGains[trackIndex] = this.gains[trackIndex];
      this.smoothedPans[trackIndex] = this.pans[trackIndex];
      this.recomputeTrack(trackIndex);
    }
  }

  private recomputeTrack(i: number): void {
    const sg = this.smoothedGains[i];
    const g = sg <= 0.005 ? 0 : Math.pow(sg / 0.7, 1.7);
    const angle = ((this.smoothedPans[i] + 1) * Math.PI) / 4;
    this.gainCos[i] = g * Math.cos(angle);
    this.gainSin[i] = g * Math.sin(angle);
  }

  private stepSmoothing(trackCount: number): void {
    for (let i = 0; i < trackCount; i++) {
      let dirty = false;
      if (this.smoothedGains[i] !== this.gains[i]) {
        const diff = this.gains[i] - this.smoothedGains[i];
        if (Math.abs(diff) < 1e-13) {
          this.smoothedGains[i] = this.gains[i];
        } else {
          this.smoothedGains[i] += diff * this.smoothCoeff;
        }
        dirty = true;
      }
      if (this.smoothedPans[i] !== this.pans[i]) {
        const diff = this.pans[i] - this.smoothedPans[i];
        if (Math.abs(diff) < 1e-13) {
          this.smoothedPans[i] = this.pans[i];
        } else {
          this.smoothedPans[i] += diff * 0.015;
        }
        dirty = true;
      }
      if (dirty) {
        this.recomputeTrack(i);
      }
    }
  }

  public isSettled(trackCount = 4): boolean {
    const n = Math.min(MAX_CUE_TRACKS, Math.max(0, trackCount));
    for (let i = 0; i < n; i++) {
      if (this.smoothedGains[i] !== this.gains[i] || this.smoothedPans[i] !== this.pans[i]) {
        return false;
      }
    }
    return true;
  }

  public processTracks(t0: number, t1: number, t2: number, t3: number): { cueL: number; cueR: number } {
    this.stepSmoothing(4);
    const out = this.outScratch;
    out.cueL =
      t0 * this.gainCos[0] + t1 * this.gainCos[1] + t2 * this.gainCos[2] + t3 * this.gainCos[3];
    out.cueR =
      t0 * this.gainSin[0] + t1 * this.gainSin[1] + t2 * this.gainSin[2] + t3 * this.gainSin[3];
    return out;
  }

  public processTrackArray(samples: Float64Array, count: number): { cueL: number; cueR: number } {
    const n = Math.min(MAX_CUE_TRACKS, Math.max(0, count));
    this.stepSmoothing(n);
    let cueL = 0;
    let cueR = 0;
    for (let i = 0; i < n; i++) {
      const s = samples[i];
      cueL += s * this.gainCos[i];
      cueR += s * this.gainSin[i];
    }
    const out = this.outScratch;
    out.cueL = cueL;
    out.cueR = cueR;
    return out;
  }
}
