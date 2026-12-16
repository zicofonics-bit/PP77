import { NOMINAL_0VU_INTERNAL } from '../dsp/preamps/TascamPreamp';
import type { PreampHardwareConfig } from '../machines/MachineHardwareConfig';
import { TASCAM_244_CONFIG } from '../machines/tascam244/Tascam244Config';

/**
 * Models analog L/R summing buses with headroom and bus overload detection (Spec 8.6).
 */
export class StereoBusPair {
  private readonly overloadThresh: number;
  private readonly railKnee: number;
  private readonly railSpan: number;
  private overloadL = false;
  private overloadR = false;
  private holdL = 0;
  private holdR = 0;
  private readonly holdSamples = 6600; // ~150ms LED hold @ 44.1kHz
  private readonly sumScratch = { left: 0, right: 0 };

  constructor(preampConfig: PreampHardwareConfig = TASCAM_244_CONFIG.preamp) {
    this.overloadThresh =
      NOMINAL_0VU_INTERNAL * Math.pow(10, preampConfig.overloadLedAboveNominalDb.value / 20);
    const railLimit =
      NOMINAL_0VU_INTERNAL * (preampConfig.maxInputVolts.value / preampConfig.lineNominalVolts.value);
    this.railKnee = railLimit * 0.8;
    this.railSpan = railLimit - this.railKnee;
  }

  private shapeSample(v: number): number {
    const absV = Math.abs(v);
    if (absV <= this.railKnee) return v;
    return (v < 0 ? -1 : 1) * (this.railKnee + this.railSpan * Math.tanh((absV - this.railKnee) / this.railSpan));
  }

  public shapeSumSample(v: number): number {
    return this.shapeSample(v);
  }

  public sumAndLimit(lSum: number, rSum: number): { left: number; right: number } {
    if (Math.abs(lSum) >= this.overloadThresh) {
      this.holdL = this.holdSamples;
      this.overloadL = true;
    } else if (this.holdL > 0) {
      this.holdL--;
      if (this.holdL === 0) this.overloadL = false;
    }

    if (Math.abs(rSum) >= this.overloadThresh) {
      this.holdR = this.holdSamples;
      this.overloadR = true;
    } else if (this.holdR > 0) {
      this.holdR--;
      if (this.holdR === 0) this.overloadR = false;
    }

    const out = this.sumScratch;
    out.left = this.shapeSample(lSum);
    out.right = this.shapeSample(rSum);
    return out;
  }

  public isLeftOverloaded(): boolean {
    return this.overloadL;
  }

  public isRightOverloaded(): boolean {
    return this.overloadR;
  }

  public isOverloaded(): { left: boolean; right: boolean } {
    return { left: this.overloadL, right: this.overloadR };
  }
}
