export const TANH_LUT_MAX = 8.0;
export const TANH_LUT_N = 1024;
export const TANH_LUT_SCALE = TANH_LUT_N / TANH_LUT_MAX;

const LUT_STEP = TANH_LUT_MAX / TANH_LUT_N;

/**
 * Interleaved [y0, b, c] midpoint-matched quadratic LUT for tanh(x) on [0, 8.0].
 * Fits in 24.6 KB (inside L1d cache) with max error ~2.25e-7 across [0, Infinity).
 */
export const TANH_QUAD_LUT = (() => {
  const lut = new Float64Array((TANH_LUT_N + 1) * 3);
  for (let i = 0; i <= TANH_LUT_N; i++) {
    const x0 = i * LUT_STEP;
    const xm = x0 + 0.5 * LUT_STEP;
    const x1 = x0 + LUT_STEP;
    const y0 = Math.tanh(x0);
    const ym = Math.tanh(xm);
    const y1 = Math.tanh(x1);
    const c = 2 * (y1 - 2 * ym + y0);
    const b = y1 - y0 - c;
    lut[i * 3] = y0;
    lut[i * 3 + 1] = b;
    lut[i * 3 + 2] = c;
  }
  return lut;
})();

export function fastTanhQuad(x: number): number {
  const ax = x < 0 ? -x : x;
  if (ax <= 1e-4) return x;
  if (ax >= TANH_LUT_MAX) return x >= 0 ? 1 : -1;
  const p = ax * TANH_LUT_SCALE;
  const idx = p | 0;
  const t = p - idx;
  const base = idx * 3;
  const v = TANH_QUAD_LUT[base] + t * (TANH_QUAD_LUT[base + 1] + t * TANH_QUAD_LUT[base + 2]);
  return x >= 0 ? v : -v;
}
