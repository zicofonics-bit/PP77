import { BiquadFilter } from './BiquadFilter';

/**
 * Zero-allocation vectorized cascade of linear BiquadFilter stages.
 * Processes each filter stage sequentially across contiguous sample blocks so
 * coefficients and delay states remain hoisted in local registers.
 */
export class LinearBiquadChain {
  private readonly stages: BiquadFilter[];
  private linearGain = 1.0;

  constructor(stages: BiquadFilter[] = [], linearGain = 1.0) {
    this.stages = stages;
    this.linearGain = linearGain;
  }

  public setStages(stages: readonly BiquadFilter[], linearGain = 1.0): void {
    this.stages.length = 0;
    for (let i = 0; i < stages.length; i++) {
      this.stages.push(stages[i]);
    }
    this.linearGain = linearGain;
  }

  public getStageCount(): number {
    return this.stages.length;
  }

  public setLinearGain(gain: number): void {
    this.linearGain = gain;
  }

  public reset(): void {
    for (let s = 0; s < this.stages.length; s++) {
      this.stages[s].resetState();
    }
  }

  public processSample(x: number): number {
    let y = x;
    for (let s = 0; s < this.stages.length; s++) {
      y = this.stages[s].processSample(y);
    }
    return y * this.linearGain;
  }

  public processInPlace(buffer: Float32Array | Float64Array, count: number, offset = 0): void {
    if (count <= 0) return;
    for (let s = 0; s < this.stages.length; s++) {
      this.stages[s].processBlockInPlace(buffer, count, offset);
    }
    const g = this.linearGain;
    if (g !== 1.0) {
      const end = offset + count;
      for (let i = offset; i < end; i++) {
        buffer[i] *= g;
      }
    }
  }

  public processInto(
    input: Float32Array | Float64Array,
    output: Float32Array | Float64Array,
    count: number,
    inOffset = 0,
    outOffset = 0
  ): void {
    if (count <= 0) return;
    if (this.stages.length === 0) {
      const g = this.linearGain;
      for (let i = 0; i < count; i++) {
        output[outOffset + i] = input[inOffset + i] * g;
      }
      return;
    }

    this.stages[0].processBlock(input, output, count, inOffset, outOffset);
    for (let s = 1; s < this.stages.length; s++) {
      this.stages[s].processBlockInPlace(output, count, outOffset);
    }
    const g = this.linearGain;
    if (g !== 1.0) {
      const end = outOffset + count;
      for (let i = outOffset; i < end; i++) {
        output[i] *= g;
      }
    }
  }
}

/**
 * Vectorized linear dry/wet mix over contiguous typed buffers:
 * output[i] = dry[i] * dryGain + wet[i] * wetGain
 */
export function blendLinearBuffers(
  dry: Float32Array | Float64Array,
  wet: Float32Array | Float64Array,
  output: Float32Array | Float64Array,
  count: number,
  dryGain: number,
  wetGain: number,
  offset = 0
): void {
  const end = offset + count;
  if (dryGain === 0) {
    if (wetGain === 1) {
      for (let i = offset; i < end; i++) {
        const y = wet[i];
        output[i] = Number.isFinite(y) ? y : 0;
      }
      return;
    }
    for (let i = offset; i < end; i++) {
      const y = wet[i] * wetGain;
      output[i] = Number.isFinite(y) ? y : 0;
    }
    return;
  }

  for (let i = offset; i < end; i++) {
    const y = dry[i] * dryGain + wet[i] * wetGain;
    output[i] = Number.isFinite(y) ? y : dry[i];
  }
}
