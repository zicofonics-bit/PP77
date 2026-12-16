import { NOMINAL_0VU_INTERNAL } from '../preamps/TascamPreamp';
import type { StereoSamplePair } from './ProcessorRegistry';

/**
 * MXR MICRO AMP (M133, 1978)
 * ============================================================================
 * Faithful schematic reconstruction of the single-stage non-inverting BIFET
 * op-amp clean booster powered from a 9V DC rail biased to V_ref = 4.5V:
 *
 *   Input -> [C1 0.1 µF] -> [R1=22 MΩ || R2=10 MΩ bias to 4.5V] -> [R3=1 kΩ]
 *     -> (+) Non-Inverting Input of U1 [TL061 / LF351 BIFET Op-Amp @ 9V DC]
 *     -> Feedback Network: R4 = 56 kΩ || C2 = 47 pF (f_c ≈ 60.5 kHz)
 *     -> Shunt Gain Leg to Ground: R5 (500 kΩ C-taper Gain pot) + R6 (2.7 kΩ) + C3 (4.7 µF)
 *     -> Output: [R9 = 470 Ω] -> [C5 = 15 µF] -> [R10 = 10 kΩ] -> Output
 *
 * Circuit Analysis & Calibrated Behavior:
 *  - Input Impedance: R1 || R2 = 22 MΩ || 10 MΩ ≈ 6.88 MΩ (zero pickup loading,
 *    preserving full high-frequency clarity and transient definition).
 *  - Input & Output Coupling Poles:
 *      C1 = 0.1 µF into 6.88 MΩ -> f_c ≈ 0.23 Hz
 *      C5 = 15 µF into 10 kΩ    -> f_c ≈ 1.06 Hz
 *  - Gain Transfer Function:
 *      H(s) = 1 + [ R4 / (1 + s * R4 * C2) ] * [ s * C3 / (1 + s * R_s * C3) ]
 *      where R_s = R_pot(gain) + R6 (2.7 kΩ .. 502.7 kΩ).
 *    - At Gain = 0.00 (CCW): R_s = 502.7 kΩ -> A_v = 1 + 56k / 502.7k ≈ 1.111× (+0.92 dB).
 *    - At Gain = 1.00 (CW):  R_s = 2.7 kΩ   -> A_v = 1 + 56k / 2.7k  ≈ 21.74× (+26.74 dB).
 *    - Reverse-log (C500k) taper spreads gain smoothly across the dial (~+8.7 dB at noon).
 *    - Gain-dependent LF shelf pole f_p = 1 / (2π * R_s * C3) ranges from 0.07 Hz (min)
 *      to 12.54 Hz (max gain), keeping 20 Hz–20 kHz remarkably flat and open.
 *  - 9V TL061 BIFET Headroom & Saturation:
 *    Strong negative feedback keeps THD ultra-low across normal clean boost levels,
 *    with smooth C^5 op-amp rail saturation (subtle positive/negative rail asymmetry)
 *    only when pushed past the 9V battery swing.
 */

export const MXR_MICRO_AMP_SCHEMATIC_SPECS = {
  supplyVolts: 9.0,
  opAmpRef: 'TL061 (BIFET) / LF351',
  r1PulldownOhms: 22_000_000,
  r2BiasOhms: 10_000_000,
  r3SeriesOhms: 1_000,
  r4FeedbackOhms: 56_000,
  r5GainPotOhms: 500_000,
  r6MinGainOhms: 2_700,
  r7DividerTopOhms: 100_000,
  r8DividerBottomOhms: 100_000,
  r9OutputOhms: 470,
  r10OutputPulldownOhms: 10_000,
  c1InFarads: 0.1e-6,
  c2CompFarads: 47e-12,
  c3GainFarads: 4.7e-6,
  c4VrefFarads: 1.0e-6,
  c5OutFarads: 15e-6,
  nominalInputImpedanceOhms: 6_875_000,
  nominalOutputImpedanceOhms: 540,
  minStageGainLinear: 1 + 56_000 / (500_000 + 2_700), // ~1.1114x (+0.92 dB)
  maxStageGainLinear: 1 + 56_000 / 2_700, // ~21.7407x (+26.74 dB)
} as const;

export interface MxrMicroAmpParams {
  gain: number; // 0 .. 1 (C500k reverse-log taper)
}

export const DEFAULT_MXR_MICRO_AMP_PARAMS: Readonly<MxrMicroAmpParams & { mix: number }> = {
  gain: 0.42,
  mix: 1.0,
};

interface FlattenedButterworth6Coeffs {
  b0_0: number;
  a1_0: number;
  a2_0: number;
  b0_1: number;
  a1_1: number;
  a2_1: number;
  b0_2: number;
  a1_2: number;
  a2_2: number;
}

function designButterworth6Lpf(cutoffHz: number, osRate: number): FlattenedButterworth6Coeffs {
  const qs: [number, number, number] = [0.5176380902050415, Math.SQRT1_2, 1.9318516525781366];
  const w0 = (2 * Math.PI * cutoffHz) / osRate;
  const cosW0 = Math.cos(w0);
  const sinW0 = Math.sin(w0);

  const b0: [number, number, number] = [0, 0, 0];
  const a1: [number, number, number] = [0, 0, 0];
  const a2: [number, number, number] = [0, 0, 0];

  for (let i = 0; i < 3; i++) {
    const alpha = sinW0 / (2 * qs[i]);
    const invA0 = 1 / (1 + alpha);
    b0[i] = (1 - cosW0) * 0.5 * invA0;
    a1[i] = -2 * cosW0 * invA0;
    a2[i] = (1 - alpha) * invA0;
  }

  return {
    b0_0: b0[0],
    a1_0: a1[0],
    a2_0: a2[0],
    b0_1: b0[1],
    a1_1: a1[1],
    a2_1: a2[1],
    b0_2: b0[2],
    a1_2: a1[2],
    a2_2: a2[2],
  };
}

/**
 * TL061 BIFET 9V op-amp rail saturation curve:
 * - C^5 continuous at 0 (zero crossover distortion, ultra-clean < 0.05% THD in normal range)
 * - Fast zero-transcendental Taylor branch for clean/nominal excursions (|u| <= 0.22, < 1e-13 error)
 * - Fast sqrt+cbrt branch above 0.22 (avoids slow 2-arg Math.pow)
 */
function evalTl061OpAmpRailFast(normX: number): number {
  const scaled = normX >= 0 ? normX : -normX * (1 / 1.07);
  if (scaled <= 0.005) {
    return normX;
  }
  const u2 = scaled * scaled;
  const u6 = u2 * u2 * u2;
  if (scaled <= 0.22) {
    // Exact Taylor expansion of (1 + u6)^(-1/6) accurate to < 1e-13 on [0, 0.22]
    return normX * (1 - u6 * (1 / 6) + u6 * u6 * (7 / 72));
  }
  return normX / Math.cbrt(Math.sqrt(1 + u6));
}

class MicroAmpChannelState {
  // True 1st-order RC coupling HPF states (C1 = 0.1uF || 6.875MOhm, C5 = 15uF || 10kOhm)
  public c1PrevIn = 0;
  public c1PrevOut = 0;
  public c5PrevIn = 0;
  public c5PrevOut = 0;
  public dcPrevIn = 0;
  public dcPrevOut = 0;

  // C3 = 4.7uF gain shelf TPT state & C2 = 47pF 4x feedback pole TPT state
  public c3TptState = 0;
  public c2LpState = 0;

  // Flattened scalar states for 6th-order Butterworth 4x upsampling & anti-imaging LPF
  public upZ1_0 = 0;
  public upZ2_0 = 0;
  public upZ1_1 = 0;
  public upZ2_1 = 0;
  public upZ1_2 = 0;
  public upZ2_2 = 0;

  public dsZ1_0 = 0;
  public dsZ2_0 = 0;
  public dsZ1_1 = 0;
  public dsZ2_1 = 0;
  public dsZ1_2 = 0;
  public dsZ2_2 = 0;

  public reset(): void {
    this.c1PrevIn = 0;
    this.c1PrevOut = 0;
    this.c5PrevIn = 0;
    this.c5PrevOut = 0;
    this.dcPrevIn = 0;
    this.dcPrevOut = 0;
    this.c3TptState = 0;
    this.c2LpState = 0;
    this.upZ1_0 = 0;
    this.upZ2_0 = 0;
    this.upZ1_1 = 0;
    this.upZ2_1 = 0;
    this.upZ1_2 = 0;
    this.upZ2_2 = 0;
    this.dsZ1_0 = 0;
    this.dsZ2_0 = 0;
    this.dsZ1_1 = 0;
    this.dsZ2_1 = 0;
    this.dsZ1_2 = 0;
    this.dsZ2_2 = 0;
  }
}

const MXR_POT_TAPER_K = 5.5;
const MXR_POT_TAPER_DENOM = Math.exp(MXR_POT_TAPER_K) - 1;

export class MxrMicroAmpDsp {
  public readonly sampleRate: number;
  private readonly chL = new MicroAmpChannelState();
  private readonly chR = new MicroAmpChannelState();

  // Cached scalar Butterworth6 coefficients (zero array indirection in audio loop)
  private readonly b0_0: number;
  private readonly a1_0: number;
  private readonly a2_0: number;
  private readonly b0_1: number;
  private readonly a1_1: number;
  private readonly a2_1: number;
  private readonly b0_2: number;
  private readonly a1_2: number;
  private readonly a2_2: number;

  // Schematic RC coupling & servo filter coefficients
  private readonly c1HpfGain: number;
  private readonly c1HpfPole: number;
  private readonly c5HpfGain: number;
  private readonly c5HpfPole: number;
  private readonly dcCoeff: number;

  private readonly c2TptGain: number;
  private readonly opAmpRailCeiling: number;
  private readonly invOpAmpRailCeiling: number;
  private readonly paramSmoothAlpha: number;

  private targetGainPot = 0.42;
  private smoothedGainPot = 0.42;
  private cachedCoeffGainPot = -1;
  private cachedFeedbackRatio = 0;
  private cachedC3TptGain = 0;

  constructor(sampleRate: number) {
    this.sampleRate = Math.max(8000, sampleRate);

    // 4x oversampled 6th-order Butterworth upsampling & anti-imaging LPF
    const osRate = this.sampleRate * 4;
    const lpCutoff = Math.min(22000, this.sampleRate * 0.455);
    const coeffs = designButterworth6Lpf(lpCutoff, osRate);
    this.b0_0 = coeffs.b0_0;
    this.a1_0 = coeffs.a1_0;
    this.a2_0 = coeffs.a2_0;
    this.b0_1 = coeffs.b0_1;
    this.a1_1 = coeffs.a1_1;
    this.a2_1 = coeffs.a2_1;
    this.b0_2 = coeffs.b0_2;
    this.a1_2 = coeffs.a1_2;
    this.a2_2 = coeffs.a2_2;

    // True schematic 1st-order bilinear RC coupling poles:
    // C1 = 0.1 µF into R1 || R2 = 6.875 MΩ -> f_c ≈ 0.2315 Hz
    const fC1 =
      1 /
      (2 *
        Math.PI *
        MXR_MICRO_AMP_SCHEMATIC_SPECS.nominalInputImpedanceOhms *
        MXR_MICRO_AMP_SCHEMATIC_SPECS.c1InFarads);
    const kC1 = Math.tan((Math.PI * Math.min(this.sampleRate * 0.45, fC1)) / this.sampleRate);
    this.c1HpfGain = 1 / (1 + kC1);
    this.c1HpfPole = (1 - kC1) / (1 + kC1);

    // C5 = 15 µF into R10 = 10 kΩ -> f_c ≈ 1.061 Hz
    const fC5 =
      1 /
      (2 *
        Math.PI *
        MXR_MICRO_AMP_SCHEMATIC_SPECS.r10OutputPulldownOhms *
        MXR_MICRO_AMP_SCHEMATIC_SPECS.c5OutFarads);
    const kC5 = Math.tan((Math.PI * Math.min(this.sampleRate * 0.45, fC5)) / this.sampleRate);
    this.c5HpfGain = 1 / (1 + kC5);
    this.c5HpfPole = (1 - kC5) / (1 + kC5);

    // Sub-audio DC servo after asymmetric rail clipping (3.0 Hz)
    this.dcCoeff = Math.exp((-2 * Math.PI * 3.0) / this.sampleRate);

    // R4 (56k) || C2 (47 pF) compensation pole (~60.47 kHz) evaluated in 4x oversampled domain
    const fComp =
      1 /
      (2 *
        Math.PI *
        MXR_MICRO_AMP_SCHEMATIC_SPECS.r4FeedbackOhms *
        MXR_MICRO_AMP_SCHEMATIC_SPECS.c2CompFarads);
    const gC2 = Math.tan((Math.PI * Math.min(fComp, osRate * 0.45)) / osRate);
    this.c2TptGain = gC2 / (1 + gC2);

    // 9V TL061 rail swing (~+/- 3.4V peak -> generous ~+23.2 dB headroom above NOMINAL_0VU_INTERNAL = 0.1)
    this.opAmpRailCeiling = NOMINAL_0VU_INTERNAL * 14.5;
    this.invOpAmpRailCeiling = 1 / this.opAmpRailCeiling;
    this.paramSmoothAlpha = 1.0 - Math.exp(-1.0 / (0.012 * this.sampleRate));

    this.configure(DEFAULT_MXR_MICRO_AMP_PARAMS, true);
  }

  public configure(params: Partial<MxrMicroAmpParams>, immediate = false): void {
    const gain = Number.isFinite(params.gain)
      ? Math.max(0, Math.min(1, params.gain!))
      : DEFAULT_MXR_MICRO_AMP_PARAMS.gain;

    this.targetGainPot = gain;
    if (immediate) {
      this.smoothedGainPot = gain;
      this.updateNetworkCoeffsIfNeeded();
    }
  }

  public reset(): void {
    this.chL.reset();
    this.chR.reset();
    this.smoothedGainPot = this.targetGainPot;
    this.updateNetworkCoeffsIfNeeded();
  }

  private processChannel(
    ch: MicroAmpChannelState,
    sampleIn: number,
    feedbackRatio: number,
    c3TptGain: number
  ): number {
    // 1. High-Z input coupling (6.88 MOhm || C1 0.1 uF, ~0.23 Hz)
    const inputCoupled =
      this.c1HpfGain * (sampleIn - ch.c1PrevIn) + this.c1HpfPole * ch.c1PrevOut;
    ch.c1PrevIn = sampleIn;
    ch.c1PrevOut = inputCoupled;

    // 2. Non-inverting op-amp feedback network with C3 = 4.7 uF gain shelf
    const c3State = ch.c3TptState;
    const v3 = (inputCoupled - c3State) * c3TptGain;
    const yLp3 = v3 + c3State;
    ch.c3TptState = yLp3 + v3;
    const yHp3 = inputCoupled - yLp3;

    const linearAmpTarget = inputCoupled + feedbackRatio * yHp3;

    // 3. Unrolled 4x zero-stuffed oversampled R4 || C2 feedback pole + TL061 9V rail limiting
    // Exploits Butterworth LPF symmetry (b2 === b0, b1 === 2*b0) and zero-input specialization for k=1..3.
    const x4 = linearAmpTarget * this.invOpAmpRailCeiling * 4;
    const b00 = this.b0_0;
    const a10 = this.a1_0;
    const a20 = this.a2_0;
    const b01 = this.b0_1;
    const a11 = this.a1_1;
    const a21 = this.a2_1;
    const b02 = this.b0_2;
    const a12 = this.a1_2;
    const a22 = this.a2_2;
    const c2G = this.c2TptGain;

    let uz10 = ch.upZ1_0;
    let uz20 = ch.upZ2_0;
    let uz11 = ch.upZ1_1;
    let uz21 = ch.upZ2_1;
    let uz12 = ch.upZ1_2;
    let uz22 = ch.upZ2_2;

    let dz10 = ch.dsZ1_0;
    let dz20 = ch.dsZ2_0;
    let dz11 = ch.dsZ1_1;
    let dz21 = ch.dsZ2_1;
    let dz12 = ch.dsZ1_2;
    let dz22 = ch.dsZ2_2;

    let c2State = ch.c2LpState;

    // --- Sub-sample k = 0 (non-zero upsampler input x4) ---
    {
      const t0 = b00 * x4;
      const u0 = t0 + uz10;
      uz10 = t0 + t0 - a10 * u0 + uz20;
      uz20 = t0 - a20 * u0;

      const t1 = b01 * u0;
      const u1 = t1 + uz11;
      uz11 = t1 + t1 - a11 * u1 + uz21;
      uz21 = t1 - a21 * u1;

      const t2 = b02 * u1;
      const up0 = t2 + uz12;
      uz12 = t2 + t2 - a12 * up0 + uz22;
      uz22 = t2 - a22 * up0;

      const v2 = (up0 - c2State) * c2G;
      const filtered = v2 + c2State;
      c2State = filtered + v2;

      const shaped = evalTl061OpAmpRailFast(filtered);

      const dt0 = b00 * shaped;
      const d0 = dt0 + dz10;
      dz10 = dt0 + dt0 - a10 * d0 + dz20;
      dz20 = dt0 - a20 * d0;

      const dt1 = b01 * d0;
      const d1 = dt1 + dz11;
      dz11 = dt1 + dt1 - a11 * d1 + dz21;
      dz21 = dt1 - a21 * d1;

      const dt2 = b02 * d1;
      const d2 = dt2 + dz12;
      dz12 = dt2 + dt2 - a12 * d2 + dz22;
      dz22 = dt2 - a22 * d2;
    }

    // --- Sub-samples k = 1, 2 (zero-stuffed upsampler input: stage 0 skips b0..b2 multiplies) ---
    for (let k = 1; k <= 2; k++) {
      const u0 = uz10;
      uz10 = uz20 - a10 * u0;
      uz20 = -a20 * u0;

      const t1 = b01 * u0;
      const u1 = t1 + uz11;
      uz11 = t1 + t1 - a11 * u1 + uz21;
      uz21 = t1 - a21 * u1;

      const t2 = b02 * u1;
      const up = t2 + uz12;
      uz12 = t2 + t2 - a12 * up + uz22;
      uz22 = t2 - a22 * up;

      const v2 = (up - c2State) * c2G;
      const filtered = v2 + c2State;
      c2State = filtered + v2;

      const shaped = evalTl061OpAmpRailFast(filtered);

      const dt0 = b00 * shaped;
      const d0 = dt0 + dz10;
      dz10 = dt0 + dt0 - a10 * d0 + dz20;
      dz20 = dt0 - a20 * d0;

      const dt1 = b01 * d0;
      const d1 = dt1 + dz11;
      dz11 = dt1 + dt1 - a11 * d1 + dz21;
      dz21 = dt1 - a21 * d1;

      const dt2 = b02 * d1;
      const d2 = dt2 + dz12;
      dz12 = dt2 + dt2 - a12 * d2 + dz22;
      dz22 = dt2 - a22 * d2;
    }

    // --- Sub-sample k = 3 (zero-stuffed upsampler input, captures decimated output y) ---
    let y: number;
    {
      const u0 = uz10;
      uz10 = uz20 - a10 * u0;
      uz20 = -a20 * u0;

      const t1 = b01 * u0;
      const u1 = t1 + uz11;
      uz11 = t1 + t1 - a11 * u1 + uz21;
      uz21 = t1 - a21 * u1;

      const t2 = b02 * u1;
      const up3 = t2 + uz12;
      uz12 = t2 + t2 - a12 * up3 + uz22;
      uz22 = t2 - a22 * up3;

      const v2 = (up3 - c2State) * c2G;
      const filtered = v2 + c2State;
      c2State = filtered + v2;

      const shaped = evalTl061OpAmpRailFast(filtered);

      const dt0 = b00 * shaped;
      const d0 = dt0 + dz10;
      dz10 = dt0 + dt0 - a10 * d0 + dz20;
      dz20 = dt0 - a20 * d0;

      const dt1 = b01 * d0;
      const d1 = dt1 + dz11;
      dz11 = dt1 + dt1 - a11 * d1 + dz21;
      dz21 = dt1 - a21 * d1;

      const dt2 = b02 * d1;
      y = dt2 + dz12;
      dz12 = dt2 + dt2 - a12 * y + dz22;
      dz22 = dt2 - a22 * y;
    }

    ch.upZ1_0 = uz10;
    ch.upZ2_0 = uz20;
    ch.upZ1_1 = uz11;
    ch.upZ2_1 = uz21;
    ch.upZ1_2 = uz12;
    ch.upZ2_2 = uz22;

    ch.dsZ1_0 = dz10;
    ch.dsZ2_0 = dz20;
    ch.dsZ1_1 = dz11;
    ch.dsZ2_1 = dz21;
    ch.dsZ1_2 = dz12;
    ch.dsZ2_2 = dz22;

    ch.c2LpState = c2State;

    const opAmpOut = y * this.opAmpRailCeiling;

    // 4. DC blocking servo + C5 (15 uF) / R10 (10 kOhm, ~1.06 Hz) output coupling stage
    const dcBlocked = opAmpOut - ch.dcPrevIn + this.dcCoeff * ch.dcPrevOut;
    ch.dcPrevIn = opAmpOut;
    ch.dcPrevOut = dcBlocked;

    const out = this.c5HpfGain * (dcBlocked - ch.c5PrevIn) + this.c5HpfPole * ch.c5PrevOut;
    ch.c5PrevIn = dcBlocked;
    ch.c5PrevOut = out;

    return Number.isFinite(out) ? out : sampleIn;
  }

  private updateNetworkCoeffsIfNeeded(): void {
    const gainPot = this.smoothedGainPot;
    if (gainPot === this.cachedCoeffGainPot) {
      return;
    }
    this.cachedCoeffGainPot = gainPot;
    // Reverse-log (C-taper) 500 kOhm potentiometer law in series with R6 = 2.7 kOhm.
    const potFrac = (Math.exp(MXR_POT_TAPER_K * (1 - gainPot)) - 1) / MXR_POT_TAPER_DENOM;
    const shuntOhms =
      MXR_MICRO_AMP_SCHEMATIC_SPECS.r6MinGainOhms +
      MXR_MICRO_AMP_SCHEMATIC_SPECS.r5GainPotOhms * potFrac;
    const fPole = 1 / (2 * Math.PI * shuntOhms * MXR_MICRO_AMP_SCHEMATIC_SPECS.c3GainFarads);
    const g = Math.tan((Math.PI * Math.min(fPole, this.sampleRate * 0.45)) / this.sampleRate);
    this.cachedFeedbackRatio = MXR_MICRO_AMP_SCHEMATIC_SPECS.r4FeedbackOhms / shuntOhms;
    this.cachedC3TptGain = g / (1 + g);
  }

  private advanceGainSmoothing(): void {
    const target = this.targetGainPot;
    const current = this.smoothedGainPot;
    if (current !== target) {
      const diff = target - current;
      this.smoothedGainPot = Math.abs(diff) < 1e-12 ? target : current + this.paramSmoothAlpha * diff;
      this.updateNetworkCoeffsIfNeeded();
    }
  }

  public process(inL: number, inR: number, wetOut: StereoSamplePair): void {
    this.advanceGainSmoothing();
    const fb = this.cachedFeedbackRatio;
    const c3G = this.cachedC3TptGain;
    wetOut.left = this.processChannel(this.chL, inL, fb, c3G);
    wetOut.right = this.processChannel(this.chR, inR, fb, c3G);
  }

  public processMono(sample: number): number {
    this.advanceGainSmoothing();
    return this.processChannel(this.chL, sample, this.cachedFeedbackRatio, this.cachedC3TptGain);
  }
}
