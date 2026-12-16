import { scaleExpAlphaFrom48k } from '../../audio/AudioStandard';

export type BiquadType = 'peaking' | 'lowshelf' | 'highshelf' | 'lowpass' | 'highpass' | 'bandpass';

/**
 * Pure TypeScript Transposed Direct Form II Biquad filter.
 * Zero heap allocations in processBlock(), persistent state across blocks,
 * and smooth coefficient interpolation to avoid zipper noise or clicks.
 */
export class BiquadFilter {
  private b0 = 1;
  private b1 = 0;
  private b2 = 0;
  private a1 = 0;
  private a2 = 0;

  private targetB0 = 1;
  private targetB1 = 0;
  private targetB2 = 0;
  private targetA1 = 0;
  private targetA2 = 0;

  private z1 = 0;
  private z2 = 0;
  private coeffsSettled = true;
  private isIdentity = true;

  private readonly sampleRate: number;
  private readonly smoothCoeff: number;

  constructor(sampleRate: number) {
    this.sampleRate = sampleRate;
    this.smoothCoeff = scaleExpAlphaFrom48k(0.015, sampleRate);
  }

  private updateIsIdentity(): void {
    this.isIdentity =
      this.b0 === 1 &&
      this.b1 === 0 &&
      this.b2 === 0 &&
      this.a1 === 0 &&
      this.a2 === 0;
  }

  public isIdentityPassThrough(): boolean {
    return this.coeffsSettled && this.isIdentity && this.z1 === 0 && this.z2 === 0;
  }

  public resetState(): void {
    this.z1 = 0;
    this.z2 = 0;
  }

  public setParameters(type: BiquadType, freqHz: number, q: number, gainDb: number, immediate = false): void {
    const nyquist = this.sampleRate * 0.49;
    const f = Math.max(10, Math.min(nyquist, freqHz));
    const safeQ = Math.max(0.1, q);

    const omega = (2 * Math.PI * f) / this.sampleRate;
    const sinW = Math.sin(omega);
    const cosW = Math.cos(omega);
    const alpha = sinW / (2 * safeQ);
    const A = Math.pow(10, gainDb / 40);

    let nb0 = 1;
    let nb1 = 0;
    let nb2 = 0;
    let na0 = 1;
    let na1 = 0;
    let na2 = 0;

    switch (type) {
      case 'peaking': {
        nb0 = 1 + alpha * A;
        nb1 = -2 * cosW;
        nb2 = 1 - alpha * A;
        na0 = 1 + alpha / A;
        na1 = -2 * cosW;
        na2 = 1 - alpha / A;
        break;
      }
      case 'lowshelf': {
        const twoSqrtAAlpha = 2 * Math.sqrt(A) * alpha;
        nb0 = A * (A + 1 - (A - 1) * cosW + twoSqrtAAlpha);
        nb1 = 2 * A * (A - 1 - (A + 1) * cosW);
        nb2 = A * (A + 1 - (A - 1) * cosW - twoSqrtAAlpha);
        na0 = A + 1 + (A - 1) * cosW + twoSqrtAAlpha;
        na1 = -2 * (A - 1 + (A + 1) * cosW);
        na2 = A + 1 + (A - 1) * cosW - twoSqrtAAlpha;
        break;
      }
      case 'highshelf': {
        const twoSqrtAAlpha = 2 * Math.sqrt(A) * alpha;
        nb0 = A * (A + 1 + (A - 1) * cosW + twoSqrtAAlpha);
        nb1 = -2 * A * (A - 1 + (A + 1) * cosW);
        nb2 = A * (A + 1 + (A - 1) * cosW - twoSqrtAAlpha);
        na0 = A + 1 - (A - 1) * cosW + twoSqrtAAlpha;
        na1 = 2 * (A - 1 - (A + 1) * cosW);
        na2 = A + 1 - (A - 1) * cosW - twoSqrtAAlpha;
        break;
      }
      case 'lowpass': {
        nb0 = (1 - cosW) / 2;
        nb1 = 1 - cosW;
        nb2 = (1 - cosW) / 2;
        na0 = 1 + alpha;
        na1 = -2 * cosW;
        na2 = 1 - alpha;
        break;
      }
      case 'highpass': {
        nb0 = (1 + cosW) / 2;
        nb1 = -(1 + cosW);
        nb2 = (1 + cosW) / 2;
        na0 = 1 + alpha;
        na1 = -2 * cosW;
        na2 = 1 - alpha;
        break;
      }
      case 'bandpass': {
        nb0 = alpha;
        nb1 = 0;
        nb2 = -alpha;
        na0 = 1 + alpha;
        na1 = -2 * cosW;
        na2 = 1 - alpha;
        break;
      }
    }

    this.targetB0 = nb0 / na0;
    this.targetB1 = nb1 / na0;
    this.targetB2 = nb2 / na0;
    this.targetA1 = na1 / na0;
    this.targetA2 = na2 / na0;

    if (immediate) {
      this.b0 = this.targetB0;
      this.b1 = this.targetB1;
      this.b2 = this.targetB2;
      this.a1 = this.targetA1;
      this.a2 = this.targetA2;
      this.coeffsSettled = true;
      this.updateIsIdentity();
    } else {
      this.coeffsSettled =
        this.b0 === this.targetB0 &&
        this.b1 === this.targetB1 &&
        this.b2 === this.targetB2 &&
        this.a1 === this.targetA1 &&
        this.a2 === this.targetA2;
      if (this.coeffsSettled) {
        this.updateIsIdentity();
      } else {
        this.isIdentity = false;
      }
    }
  }

  public setCoefficients(
    b0: number,
    b1: number,
    b2: number,
    a1: number,
    a2: number,
    immediate = false
  ): void {
    this.targetB0 = b0;
    this.targetB1 = b1;
    this.targetB2 = b2;
    this.targetA1 = a1;
    this.targetA2 = a2;

    if (immediate) {
      this.b0 = b0;
      this.b1 = b1;
      this.b2 = b2;
      this.a1 = a1;
      this.a2 = a2;
      this.coeffsSettled = true;
      this.updateIsIdentity();
    } else {
      this.coeffsSettled =
        this.b0 === this.targetB0 &&
        this.b1 === this.targetB1 &&
        this.b2 === this.targetB2 &&
        this.a1 === this.targetA1 &&
        this.a2 === this.targetA2;
      if (this.coeffsSettled) {
        this.updateIsIdentity();
      } else {
        this.isIdentity = false;
      }
    }
  }

  public isSettled(): boolean {
    return this.coeffsSettled;
  }

  public getRawB0(): number { return this.b0; }
  public getRawB1(): number { return this.b1; }
  public getRawB2(): number { return this.b2; }
  public getRawA1(): number { return this.a1; }
  public getRawA2(): number { return this.a2; }
  public getRawZ1(): number { return this.z1; }
  public getRawZ2(): number { return this.z2; }
  public setRawState(z1: number, z2: number): void {
    this.z1 = z1;
    this.z2 = z2;
  }

  public processSample(x: number): number {
    if (!this.coeffsSettled) {
      const c = this.smoothCoeff;
      const db0 = this.targetB0 - this.b0;
      const db1 = this.targetB1 - this.b1;
      const db2 = this.targetB2 - this.b2;
      const da1 = this.targetA1 - this.a1;
      const da2 = this.targetA2 - this.a2;
      if (
        Math.abs(db0) < 1e-13 &&
        Math.abs(db1) < 1e-13 &&
        Math.abs(db2) < 1e-13 &&
        Math.abs(da1) < 1e-13 &&
        Math.abs(da2) < 1e-13
      ) {
        this.b0 = this.targetB0;
        this.b1 = this.targetB1;
        this.b2 = this.targetB2;
        this.a1 = this.targetA1;
        this.a2 = this.targetA2;
        this.coeffsSettled = true;
        this.updateIsIdentity();
      } else {
        this.b0 += db0 * c;
        this.b1 += db1 * c;
        this.b2 += db2 * c;
        this.a1 += da1 * c;
        this.a2 += da2 * c;
      }
    } else if (this.isIdentity) {
      if (this.z1 === 0 && this.z2 === 0) {
        return x;
      }
      const y = x + this.z1;
      this.z1 = this.z2;
      this.z2 = 0;
      return y;
    }

    const y = this.b0 * x + this.z1;
    this.z1 = this.b1 * x - this.a1 * y + this.z2;
    this.z2 = this.b2 * x - this.a2 * y;
    return y;
  }

  public processBlockInPlace(buffer: Float32Array | Float64Array, count: number, offset = 0): void {
    const end = offset + count;
    let i = offset;
    if (!this.coeffsSettled) {
      while (i < end && !this.coeffsSettled) {
        buffer[i] = this.processSample(buffer[i]);
        i++;
      }
      if (i >= end) return;
    }
    if (this.isIdentity) {
      while (i < end && (this.z1 !== 0 || this.z2 !== 0)) {
        const y = buffer[i] + this.z1;
        this.z1 = this.z2;
        this.z2 = 0;
        buffer[i] = y;
        i++;
      }
      return;
    }

    const b0 = this.b0;
    const b1 = this.b1;
    const b2 = this.b2;
    const a1 = this.a1;
    const a2 = this.a2;
    let z1 = this.z1;
    let z2 = this.z2;

    for (; i < end; i++) {
      const x = buffer[i];
      const y = b0 * x + z1;
      z1 = b1 * x - a1 * y + z2;
      z2 = b2 * x - a2 * y;
      buffer[i] = y;
    }

    this.z1 = z1;
    this.z2 = z2;
  }

  public processBlock(
    input: Float32Array | Float64Array,
    output: Float32Array | Float64Array,
    count: number,
    inOffset = 0,
    outOffset = 0
  ): void {
    let i = 0;
    if (!this.coeffsSettled) {
      while (i < count && !this.coeffsSettled) {
        output[outOffset + i] = this.processSample(input[inOffset + i]);
        i++;
      }
      if (i >= count) return;
    }
    if (this.isIdentity) {
      while (i < count && (this.z1 !== 0 || this.z2 !== 0)) {
        const y = input[inOffset + i] + this.z1;
        this.z1 = this.z2;
        this.z2 = 0;
        output[outOffset + i] = y;
        i++;
      }
      for (; i < count; i++) {
        output[outOffset + i] = input[inOffset + i];
      }
      return;
    }

    const b0 = this.b0;
    const b1 = this.b1;
    const b2 = this.b2;
    const a1 = this.a1;
    const a2 = this.a2;
    let z1 = this.z1;
    let z2 = this.z2;

    for (; i < count; i++) {
      const x = input[inOffset + i];
      const y = b0 * x + z1;
      z1 = b1 * x - a1 * y + z2;
      z2 = b2 * x - a2 * y;
      output[outOffset + i] = y;
    }

    this.z1 = z1;
    this.z2 = z2;
  }
}
