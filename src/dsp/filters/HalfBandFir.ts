/**
 * Shared zero-allocation linear-phase Kaiser half-band FIR polyphase oversampling stages.
 * Uses polyphase even/odd separation + mirrored double-buffer ring history + unrolled K=12/6/3
 * kernels to eliminate per-tap bitmasks and loop overhead while preserving bit-accurate latency.
 */

function besselI0(x: number): number {
  let sum = 1.0;
  let term = 1.0;
  const xHalf = x * 0.5;
  for (let k = 1; k <= 24; k++) {
    term *= (xHalf / k) * (xHalf / k);
    sum += term;
    if (term < sum * 1e-15) break;
  }
  return sum;
}

/**
 * Generates odd-offset coefficients [c1, c3, c5, ...] for a symmetric linear-phase
 * half-band FIR filter of odd length N = 4*K + 3 (where center tap h[0] = 0.5).
 */
export function buildHalfBandOddCoeffs(kCount: number, beta: number): Float64Array {
  const m = 2 * kCount + 1;
  const raw = new Float64Array(kCount + 1);
  const denom = besselI0(beta);
  let sumOdd = 0;
  for (let j = 0; j <= kCount; j++) {
    const offset = 2 * j + 1;
    const sincVal = (j % 2 === 0 ? 1 : -1) / (Math.PI * offset);
    const ratio = offset / m;
    const winArg = beta * Math.sqrt(Math.max(0, 1 - ratio * ratio));
    const w = besselI0(winArg) / denom;
    const val = sincVal * w;
    raw[j] = val;
    sumOdd += val;
  }
  // Normalize so 0.5 + 2 * sum(raw) === 1.0 exactly -> sum(raw) === 0.25
  const scale = 0.25 / sumOdd;
  for (let j = 0; j <= kCount; j++) {
    raw[j] *= scale;
  }
  return raw;
}

// Canonical stage presets shared across 2x..32x oversampled DSP stages
export const HB_COEFFS_S1_K12 = buildHalfBandOddCoeffs(12, 9.2); // N=51 (K=12, d=25)
export const HB_COEFFS_S2_K6 = buildHalfBandOddCoeffs(6, 9.0);   // N=27 (K=6, d=13)
export const HB_COEFFS_S3_K3 = buildHalfBandOddCoeffs(3, 8.8);   // N=15 (K=3, d=7)

const HIST_RING_LEN = 32;
const HIST_RING_MASK = HIST_RING_LEN - 1;
const CENTER_RING_LEN = 16;
const CENTER_RING_MASK = CENTER_RING_LEN - 1;

/**
 * Single-channel zero-allocation 2x linear-phase half-band upsampler/downsampler stage.
 *
 * Polyphase split:
 * - Every half-band filter has zero even taps except center (0.5).
 * - Upsample decomposes into pure delay x[n - K] and odd symmetric interpolation 2*sum(c[j]*...).
 * - Downsample splits inputs into center delay line + mirrored odd convolution ring.
 *
 * `centerFirst = false` (LineTransformer / ReelTape):
 *   upsample -> [odd, center], downsample(w0, w1) delays w1 by (K + 1) and convolves w0.
 * `centerFirst = true` (GelosoTape / GelosoTubeAmp):
 *   upsample -> [center, odd], downsample(sEven, sOdd) delays sEven by K and convolves sOdd.
 */
export class HalfBand2xStage {
  private readonly coeffs: Float64Array;
  private readonly upCoeffs: Float64Array;
  private readonly kCount: number;
  private readonly centerFirst: boolean;
  private readonly downCenterDelay: number;

  // Mirrored double-buffered history rings (2 * LEN) so offsets [w + 0 .. w + 31] never wrap
  private readonly upHist = new Float64Array(HIST_RING_LEN * 2);
  private upW = 0;

  private readonly downOddHist = new Float64Array(HIST_RING_LEN * 2);
  private downOddW = 0;

  private readonly downCenterHist = new Float64Array(CENTER_RING_LEN * 2);
  private downCenterW = 0;

  // Optional low-rate alignment delay (optimized scalar fast-path for 1-sample delay)
  private readonly extraDelayCount: number;
  private readonly extraLowDelayBuf: Float64Array | null;
  private extraLowDelayIdx = 0;
  private extraDelayScalar = 0;

  // Unrolled scalar coefficients (populated for K <= 12; K=3/6/12 unrolled kernels)
  private readonly c0: number;
  private readonly c1: number;
  private readonly c2: number;
  private readonly c3: number;
  private readonly c4: number;
  private readonly c5: number;
  private readonly c6: number;
  private readonly c7: number;
  private readonly c8: number;
  private readonly c9: number;
  private readonly c10: number;
  private readonly c11: number;
  private readonly c12: number;

  private readonly u0: number;
  private readonly u1: number;
  private readonly u2: number;
  private readonly u3: number;
  private readonly u4: number;
  private readonly u5: number;
  private readonly u6: number;
  private readonly u7: number;
  private readonly u8: number;
  private readonly u9: number;
  private readonly u10: number;
  private readonly u11: number;
  private readonly u12: number;

  constructor(
    coeffs: Float64Array,
    extraLowRateDelaySamples = 0,
    centerFirst = false
  ) {
    this.coeffs = coeffs;
    this.kCount = coeffs.length - 1;
    this.centerFirst = centerFirst;
    this.downCenterDelay = centerFirst ? this.kCount : this.kCount + 1;

    this.upCoeffs = new Float64Array(coeffs.length);
    for (let i = 0; i < coeffs.length; i++) {
      this.upCoeffs[i] = coeffs[i] * 2.0;
    }

    this.c0 = coeffs[0] ?? 0;
    this.c1 = coeffs[1] ?? 0;
    this.c2 = coeffs[2] ?? 0;
    this.c3 = coeffs[3] ?? 0;
    this.c4 = coeffs[4] ?? 0;
    this.c5 = coeffs[5] ?? 0;
    this.c6 = coeffs[6] ?? 0;
    this.c7 = coeffs[7] ?? 0;
    this.c8 = coeffs[8] ?? 0;
    this.c9 = coeffs[9] ?? 0;
    this.c10 = coeffs[10] ?? 0;
    this.c11 = coeffs[11] ?? 0;
    this.c12 = coeffs[12] ?? 0;

    this.u0 = this.c0 * 2.0;
    this.u1 = this.c1 * 2.0;
    this.u2 = this.c2 * 2.0;
    this.u3 = this.c3 * 2.0;
    this.u4 = this.c4 * 2.0;
    this.u5 = this.c5 * 2.0;
    this.u6 = this.c6 * 2.0;
    this.u7 = this.c7 * 2.0;
    this.u8 = this.c8 * 2.0;
    this.u9 = this.c9 * 2.0;
    this.u10 = this.c10 * 2.0;
    this.u11 = this.c11 * 2.0;
    this.u12 = this.c12 * 2.0;

    this.extraDelayCount = Math.max(0, extraLowRateDelaySamples | 0);
    if (this.extraDelayCount > 1) {
      this.extraLowDelayBuf = new Float64Array(this.extraDelayCount);
    } else {
      this.extraLowDelayBuf = null;
    }
  }

  public reset(): void {
    this.upHist.fill(0);
    this.downOddHist.fill(0);
    this.downCenterHist.fill(0);
    this.upW = 0;
    this.downOddW = 0;
    this.downCenterW = 0;
    this.extraDelayScalar = 0;
    this.extraLowDelayIdx = 0;
    if (this.extraLowDelayBuf) {
      this.extraLowDelayBuf.fill(0);
    }
  }

  public upsample(x: number, outArr: Float64Array, outOffset: number): void {
    const h = this.upHist;
    const w = (this.upW - 1) & HIST_RING_MASK;
    this.upW = w;
    h[w] = x;
    h[w + HIST_RING_LEN] = x;

    const k = this.kCount;
    const center = h[w + k];
    let odd: number;

    if (k === 12) {
      odd =
        this.u0 * (h[w + 12] + h[w + 13]) +
        this.u1 * (h[w + 11] + h[w + 14]) +
        this.u2 * (h[w + 10] + h[w + 15]) +
        this.u3 * (h[w + 9] + h[w + 16]) +
        this.u4 * (h[w + 8] + h[w + 17]) +
        this.u5 * (h[w + 7] + h[w + 18]) +
        this.u6 * (h[w + 6] + h[w + 19]) +
        this.u7 * (h[w + 5] + h[w + 20]) +
        this.u8 * (h[w + 4] + h[w + 21]) +
        this.u9 * (h[w + 3] + h[w + 22]) +
        this.u10 * (h[w + 2] + h[w + 23]) +
        this.u11 * (h[w + 1] + h[w + 24]) +
        this.u12 * (h[w] + h[w + 25]);
    } else if (k === 6) {
      odd =
        this.u0 * (h[w + 6] + h[w + 7]) +
        this.u1 * (h[w + 5] + h[w + 8]) +
        this.u2 * (h[w + 4] + h[w + 9]) +
        this.u3 * (h[w + 3] + h[w + 10]) +
        this.u4 * (h[w + 2] + h[w + 11]) +
        this.u5 * (h[w + 1] + h[w + 12]) +
        this.u6 * (h[w] + h[w + 13]);
    } else if (k === 3) {
      odd =
        this.u0 * (h[w + 3] + h[w + 4]) +
        this.u1 * (h[w + 2] + h[w + 5]) +
        this.u2 * (h[w + 1] + h[w + 6]) +
        this.u3 * (h[w] + h[w + 7]);
    } else {
      odd = 0;
      const u = this.upCoeffs;
      for (let j = 0; j <= k; j++) {
        odd += u[j] * (h[w + k - j] + h[w + k + 1 + j]);
      }
    }

    if (this.centerFirst) {
      outArr[outOffset] = center;
      outArr[outOffset + 1] = odd;
    } else {
      outArr[outOffset] = odd;
      outArr[outOffset + 1] = center;
    }
  }

  public downsample(s0: number, s1: number): number {
    const oddSample = this.centerFirst ? s1 : s0;
    const centerSample = this.centerFirst ? s0 : s1;

    const ch = this.downCenterHist;
    const cw = (this.downCenterW - 1) & CENTER_RING_MASK;
    this.downCenterW = cw;
    ch[cw] = centerSample;
    ch[cw + CENTER_RING_LEN] = centerSample;

    const h = this.downOddHist;
    const w = (this.downOddW - 1) & HIST_RING_MASK;
    this.downOddW = w;
    h[w] = oddSample;
    h[w + HIST_RING_LEN] = oddSample;

    let sum = 0.5 * ch[cw + this.downCenterDelay];
    const k = this.kCount;

    if (k === 12) {
      sum +=
        this.c0 * (h[w + 12] + h[w + 13]) +
        this.c1 * (h[w + 11] + h[w + 14]) +
        this.c2 * (h[w + 10] + h[w + 15]) +
        this.c3 * (h[w + 9] + h[w + 16]) +
        this.c4 * (h[w + 8] + h[w + 17]) +
        this.c5 * (h[w + 7] + h[w + 18]) +
        this.c6 * (h[w + 6] + h[w + 19]) +
        this.c7 * (h[w + 5] + h[w + 20]) +
        this.c8 * (h[w + 4] + h[w + 21]) +
        this.c9 * (h[w + 3] + h[w + 22]) +
        this.c10 * (h[w + 2] + h[w + 23]) +
        this.c11 * (h[w + 1] + h[w + 24]) +
        this.c12 * (h[w] + h[w + 25]);
    } else if (k === 6) {
      sum +=
        this.c0 * (h[w + 6] + h[w + 7]) +
        this.c1 * (h[w + 5] + h[w + 8]) +
        this.c2 * (h[w + 4] + h[w + 9]) +
        this.c3 * (h[w + 3] + h[w + 10]) +
        this.c4 * (h[w + 2] + h[w + 11]) +
        this.c5 * (h[w + 1] + h[w + 12]) +
        this.c6 * (h[w] + h[w + 13]);
    } else if (k === 3) {
      sum +=
        this.c0 * (h[w + 3] + h[w + 4]) +
        this.c1 * (h[w + 2] + h[w + 5]) +
        this.c2 * (h[w + 1] + h[w + 6]) +
        this.c3 * (h[w] + h[w + 7]);
    } else {
      const c = this.coeffs;
      for (let j = 0; j <= k; j++) {
        sum += c[j] * (h[w + k - j] + h[w + k + 1 + j]);
      }
    }

    const extra = this.extraDelayCount;
    if (extra === 0) return sum;
    if (extra === 1) {
      const out = this.extraDelayScalar;
      this.extraDelayScalar = sum;
      return out;
    }

    const buf = this.extraLowDelayBuf!;
    const dIdx = this.extraLowDelayIdx;
    const delayed = buf[dIdx];
    buf[dIdx] = sum;
    this.extraLowDelayIdx = dIdx + 1 >= extra ? 0 : dIdx + 1;
    return delayed;
  }

  public upsampleBlock(src: Float64Array, count: number, dst: Float64Array): void {
    const h = this.upHist;
    let w = this.upW;
    const k = this.kCount;
    const centerFirst = this.centerFirst;

    if (k === 3) {
      const u0 = this.u0, u1 = this.u1, u2 = this.u2, u3 = this.u3;
      for (let i = 0; i < count; i++) {
        const x = src[i];
        w = (w - 1) & HIST_RING_MASK;
        h[w] = x;
        h[w + HIST_RING_LEN] = x;
        const center = h[w + 3];
        const odd =
          u0 * (h[w + 3] + h[w + 4]) +
          u1 * (h[w + 2] + h[w + 5]) +
          u2 * (h[w + 1] + h[w + 6]) +
          u3 * (h[w] + h[w + 7]);
        const o = i * 2;
        if (centerFirst) {
          dst[o] = center;
          dst[o + 1] = odd;
        } else {
          dst[o] = odd;
          dst[o + 1] = center;
        }
      }
    } else if (k === 6) {
      const u0 = this.u0, u1 = this.u1, u2 = this.u2, u3 = this.u3;
      const u4 = this.u4, u5 = this.u5, u6 = this.u6;
      for (let i = 0; i < count; i++) {
        const x = src[i];
        w = (w - 1) & HIST_RING_MASK;
        h[w] = x;
        h[w + HIST_RING_LEN] = x;
        const center = h[w + 6];
        const odd =
          u0 * (h[w + 6] + h[w + 7]) +
          u1 * (h[w + 5] + h[w + 8]) +
          u2 * (h[w + 4] + h[w + 9]) +
          u3 * (h[w + 3] + h[w + 10]) +
          u4 * (h[w + 2] + h[w + 11]) +
          u5 * (h[w + 1] + h[w + 12]) +
          u6 * (h[w] + h[w + 13]);
        const o = i * 2;
        if (centerFirst) {
          dst[o] = center;
          dst[o + 1] = odd;
        } else {
          dst[o] = odd;
          dst[o + 1] = center;
        }
      }
    } else {
      for (let i = 0; i < count; i++) {
        this.upW = w;
        this.upsample(src[i], dst, i * 2);
        w = this.upW;
      }
      return;
    }

    this.upW = w;
  }

  public downsampleBlock(src: Float64Array, outCount: number, dst: Float64Array): void {
    const k = this.kCount;
    if (k !== 3 && k !== 6) {
      for (let i = 0; i < outCount; i++) {
        dst[i] = this.downsample(src[i * 2], src[i * 2 + 1]);
      }
      return;
    }

    const ch = this.downCenterHist;
    let cw = this.downCenterW;
    const h = this.downOddHist;
    let w = this.downOddW;
    const centerFirst = this.centerFirst;
    const centerDelay = this.downCenterDelay;
    const extra = this.extraDelayCount;
    let extraScalar = this.extraDelayScalar;
    const extraBuf = this.extraLowDelayBuf;
    let extraIdx = this.extraLowDelayIdx;

    if (k === 3) {
      const c0 = this.c0, c1 = this.c1, c2 = this.c2, c3 = this.c3;
      for (let i = 0; i < outCount; i++) {
        const s0 = src[i * 2];
        const s1 = src[i * 2 + 1];
        const oddSample = centerFirst ? s1 : s0;
        const centerSample = centerFirst ? s0 : s1;

        cw = (cw - 1) & CENTER_RING_MASK;
        ch[cw] = centerSample;
        ch[cw + CENTER_RING_LEN] = centerSample;

        w = (w - 1) & HIST_RING_MASK;
        h[w] = oddSample;
        h[w + HIST_RING_LEN] = oddSample;

        const sum =
          0.5 * ch[cw + centerDelay] +
          c0 * (h[w + 3] + h[w + 4]) +
          c1 * (h[w + 2] + h[w + 5]) +
          c2 * (h[w + 1] + h[w + 6]) +
          c3 * (h[w] + h[w + 7]);

        if (extra === 0) {
          dst[i] = sum;
        } else if (extra === 1) {
          dst[i] = extraScalar;
          extraScalar = sum;
        } else {
          dst[i] = extraBuf![extraIdx];
          extraBuf![extraIdx] = sum;
          extraIdx = extraIdx + 1 >= extra ? 0 : extraIdx + 1;
        }
      }
    } else {
      const c0 = this.c0, c1 = this.c1, c2 = this.c2, c3 = this.c3;
      const c4 = this.c4, c5 = this.c5, c6 = this.c6;
      for (let i = 0; i < outCount; i++) {
        const s0 = src[i * 2];
        const s1 = src[i * 2 + 1];
        const oddSample = centerFirst ? s1 : s0;
        const centerSample = centerFirst ? s0 : s1;

        cw = (cw - 1) & CENTER_RING_MASK;
        ch[cw] = centerSample;
        ch[cw + CENTER_RING_LEN] = centerSample;

        w = (w - 1) & HIST_RING_MASK;
        h[w] = oddSample;
        h[w + HIST_RING_LEN] = oddSample;

        const sum =
          0.5 * ch[cw + centerDelay] +
          c0 * (h[w + 6] + h[w + 7]) +
          c1 * (h[w + 5] + h[w + 8]) +
          c2 * (h[w + 4] + h[w + 9]) +
          c3 * (h[w + 3] + h[w + 10]) +
          c4 * (h[w + 2] + h[w + 11]) +
          c5 * (h[w + 1] + h[w + 12]) +
          c6 * (h[w] + h[w + 13]);

        if (extra === 0) {
          dst[i] = sum;
        } else if (extra === 1) {
          dst[i] = extraScalar;
          extraScalar = sum;
        } else {
          dst[i] = extraBuf![extraIdx];
          extraBuf![extraIdx] = sum;
          extraIdx = extraIdx + 1 >= extra ? 0 : extraIdx + 1;
        }
      }
    }

    this.downCenterW = cw;
    this.downOddW = w;
    this.extraDelayScalar = extraScalar;
    this.extraLowDelayIdx = extraIdx;
  }
}
