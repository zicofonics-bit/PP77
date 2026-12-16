/**
 * Stereo AUX Send & Return Bus (Spec 8.5 & 8.6).
 * External FX hardware is outside V1 scope (Spec 2), so AUX provides a real
 * stereo auxiliary sum (`auxOutL`/`auxOutR`) plus a controllable stereo `AUX RETURN`
 * (either external/loopback patch or unity test return).
 */
import { scaleExpAlphaFrom48k } from '../audio/AudioStandard';

export class AuxSystem {
  private readonly smoothCoeff: number;
  private auxReturnGain = 0;
  private smoothedReturnGain = 0;
  private cachedRetScale = 0;
  private loopbackEnabled = false;
  private readonly outScratch = { auxOutL: 0, auxOutR: 0, auxReturnL: 0, auxReturnR: 0 };

  constructor(sampleRate = 48000) {
    this.smoothCoeff = scaleExpAlphaFrom48k(0.015, sampleRate);
  }

  public setAuxReturnGain(value: number, immediate = false): void {
    this.auxReturnGain = Math.max(0, Math.min(1, value));
    if (immediate) {
      this.smoothedReturnGain = this.auxReturnGain;
      this.cachedRetScale =
        this.smoothedReturnGain <= 0.002 ? 0 : Math.pow(this.smoothedReturnGain / 0.7, 1.5);
    }
  }

  public getAuxReturnGain(): number {
    return this.auxReturnGain;
  }

  public setLoopbackEnabled(enabled: boolean): void {
    this.loopbackEnabled = enabled;
  }

  public isLoopbackEnabled(): boolean {
    return this.loopbackEnabled;
  }

  public isSettled(): boolean {
    return this.smoothedReturnGain === this.auxReturnGain;
  }

  public processSample(
    auxSendSumL: number,
    auxSendSumR: number,
    externalReturnL = 0,
    externalReturnR = 0
  ): {
    auxOutL: number;
    auxOutR: number;
    auxReturnL: number;
    auxReturnR: number;
  } {
    if (this.smoothedReturnGain !== this.auxReturnGain) {
      const diff = this.auxReturnGain - this.smoothedReturnGain;
      if (Math.abs(diff) < 1e-13) {
        this.smoothedReturnGain = this.auxReturnGain;
      } else {
        this.smoothedReturnGain += diff * this.smoothCoeff;
      }
      this.cachedRetScale =
        this.smoothedReturnGain <= 0.002 ? 0 : Math.pow(this.smoothedReturnGain / 0.7, 1.5);
    }

    const retScale = this.cachedRetScale;
    const srcL = this.loopbackEnabled ? auxSendSumL : externalReturnL;
    const srcR = this.loopbackEnabled ? auxSendSumR : externalReturnR;

    const out = this.outScratch;
    out.auxOutL = auxSendSumL;
    out.auxOutR = auxSendSumR;
    out.auxReturnL = srcL * retScale;
    out.auxReturnR = srcR * retScale;
    return out;
  }
}
