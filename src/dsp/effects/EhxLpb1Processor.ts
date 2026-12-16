import { BiquadFilter } from '../filters/BiquadFilter';
import { NOMINAL_0VU_INTERNAL } from '../preamps/TascamPreamp';
import type { StereoSamplePair } from './ProcessorRegistry';

/**
 * ELECTRO-HARMONIX LPB-1 (LINEAR POWER BOOSTER, 1968)
 * ============================================================================
 * Classic single-transistor common-emitter booster schematic reconstruction:
 *
 *   Input -> [C_in 0.1 µF] -> [Bias Divider R1=430 kΩ / R2=43 kΩ] -> [Q1 2N5133 / 2N5088 NPN]
 *     -> Emitter Degeneration [R_E = 390 Ω] -> Collector Load [R_C = 10 kΩ @ 9V DC]
 *     -> [C_out 0.1 µF] -> [Boost Pot A100k] -> Output
 *
 * Circuit Analysis & Calibrated Behavior:
 *  - DC Biasing (9V supply): V_B ≈ 0.80 V, V_E ≈ 0.16 V -> I_CQ ≈ 0.41 mA, V_C ≈ 4.9 V.
 *    Dynamic emitter thermal resistance r_e = V_T / I_C ≈ 60 Ω.
 *  - Input Impedance: R1 || R2 || (h_FE * (R_E + r_e)) ≈ 31–43 kΩ. Lower than modern 1 MΩ buffers,
 *    causing subtle high-frequency pickup/cable warmth (~8.2 kHz gentle load shelf).
 *  - Input Coupling HPF: C_in = 0.1 µF with Z_in ≈ 31–43 kΩ -> f_c ≈ 42–51 Hz (clean guitar
 *    fundamentals down to low E 82.4 Hz, tightens sub-50 Hz rumble).
 *  - Open-loop Voltage Gain: A_v ≈ (R_C || R_pot) / (R_E + r_e) ≈ 9.09 kΩ / 450 Ω ≈ 20.2× (+26.1 dB).
 *  - Nonlinear Common-Emitter BJT Transfer:
 *    At low signals, stage is linear with clean gain; as input amplitude increases, Q1 exhibits
 *    characteristic asymmetrical BJT transfer (dynamic r_e compression toward collector saturation vs
 *    softer exponential cutoff knee), generating warm 2nd + 3rd harmonics and vintage grit.
 *    (Note: Physical common-emitter collector inverts phase by 180°; this C.A.S.E. processor keeps
 *    non-inverting DAW polarity so parallel Wet/Dry `Mezcla` blends constructively without nulling.)
 *  - Output Coupling HPF: C_out = 0.1 µF into A100k pot / downstream input -> ~20 Hz coupling pole.
 *  - A100k Audio Taper Boost Knob:
 *      0.00 = Muted / min (-∞), ~0.25 (9 o'clock) = Unity (0 dB),
 *      0.38 (default) ≈ +7.8 dB, 0.50 (noon) ≈ +13.2 dB, 1.00 (max) ≈ +26.1 dB.
 */

export const EHX_LPB1_SCHEMATIC_SPECS = {
  supplyVolts: 9.0,
  transistorRef: '2N5133 (1968 original) / 2N5088 (reissue/Nano)',
  r1BiasTopOhms: 430_000,
  r2BiasBottomOhms: 43_000,
  rEmitterOhms: 390,
  rCollectorOhms: 10_000,
  cInFarads: 0.1e-6,
  cOutFarads: 0.1e-6,
  boostPotOhms: 100_000,
  nominalInputImpedanceOhms: 39_000,
  maxStageGainLinear: 20.2, // ~+26.1 dB unloaded collector into 100k pot
} as const;

export interface EhxLpb1Params {
  boost: number; // 0 .. 1 (A100k audio taper)
}

export const DEFAULT_EHX_LPB1_PARAMS: Readonly<EhxLpb1Params & { mix: number }> = {
  boost: 0.38,
  mix: 1.0,
};

interface Lpb1ChannelState {
  readonly inputCouplingHpf: BiquadFilter;
  readonly pickupLoadShelf: BiquadFilter;
  readonly outputCouplingHpf: BiquadFilter;
  prevDriveIn: number;
  dsZ1: number;
  dsZ2: number;
  dcPrevIn: number;
  dcPrevOut: number;
}

function createChannelState(sampleRate: number): Lpb1ChannelState {
  return {
    inputCouplingHpf: new BiquadFilter(sampleRate),
    pickupLoadShelf: new BiquadFilter(sampleRate),
    outputCouplingHpf: new BiquadFilter(sampleRate),
    prevDriveIn: 0,
    dsZ1: 0,
    dsZ2: 0,
    dcPrevIn: 0,
    dcPrevOut: 0,
  };
}

const LPB1_BIAS_ASYM = 0.15;
const LPB1_TANH_BIAS = Math.tanh(LPB1_BIAS_ASYM);
const LPB1_INV_SECH2 = 1.0 / (1.0 - LPB1_TANH_BIAS * LPB1_TANH_BIAS);

export class EhxLpb1Dsp {
  public readonly sampleRate: number;
  private readonly chL: Lpb1ChannelState;
  private readonly chR: Lpb1ChannelState;

  private readonly dsB0: number;
  private readonly dsB1: number;
  private readonly dsB2: number;
  private readonly dsA1: number;
  private readonly dsA2: number;
  private readonly dcCoeff: number;
  private readonly stageHeadroomRef: number;
  private readonly paramSmoothAlpha: number;

  private targetPotAtten = 0.125;
  private smoothedPotAtten = 0.125;

  constructor(sampleRate: number) {
    this.sampleRate = Math.max(8000, sampleRate);
    this.chL = createChannelState(this.sampleRate);
    this.chR = createChannelState(this.sampleRate);

    // 4x oversampled 2nd-order Butterworth anti-imaging LPF (flat passband, steep > 21 kHz attenuation)
    const osRate = this.sampleRate * 4;
    const lpCutoff = Math.min(21500, this.sampleRate * 0.435);
    const w0 = (2 * Math.PI * lpCutoff) / osRate;
    const cosW0 = Math.cos(w0);
    const sinW0 = Math.sin(w0);
    const alpha = sinW0 / (2 * Math.SQRT1_2);
    const invA0 = 1 / (1 + alpha);
    this.dsB0 = ((1 - cosW0) * 0.5) * invA0;
    this.dsB1 = (1 - cosW0) * invA0;
    this.dsB2 = this.dsB0;
    this.dsA1 = (-2 * cosW0) * invA0;
    this.dsA2 = (1 - alpha) * invA0;

    this.dcCoeff = Math.exp((-2 * Math.PI * 10.0) / this.sampleRate);
    // Calibrated collector headroom relative to NOMINAL_0VU_INTERNAL = 0.1 (-20 dBFS)
    this.stageHeadroomRef = NOMINAL_0VU_INTERNAL * 2.8;
    this.paramSmoothAlpha = 1.0 - Math.exp(-1.0 / (0.012 * this.sampleRate));

    this.initFilters();
    this.configure(DEFAULT_EHX_LPB1_PARAMS, true);
  }

  private initFilters(): void {
    const nyq = this.sampleRate * 0.45;
    // C_in = 0.1 uF into Z_in ~ 32-39 kOhm => f_c ~ 48 Hz
    const fInHpf = Math.min(nyq, 48.0);
    // Low Z_in (~39 kOhm) passive pickup air warmth
    const fLoadShelf = Math.min(nyq, 7800.0);
    // C_out = 0.1 uF into 100k pot || 470k load => f_c ~ 20 Hz
    const fOutHpf = Math.min(nyq, 20.0);

    const apply = (ch: Lpb1ChannelState) => {
      ch.inputCouplingHpf.setParameters('highpass', fInHpf, 0.707, 0, true);
      ch.pickupLoadShelf.setParameters('highshelf', fLoadShelf, 0.65, -0.85, true);
      ch.outputCouplingHpf.setParameters('highpass', fOutHpf, 0.707, 0, true);
    };
    apply(this.chL);
    apply(this.chR);
  }

  public configure(params: Partial<EhxLpb1Params>, immediate = false): void {
    const boost = Number.isFinite(params.boost)
      ? Math.max(0, Math.min(1, params.boost!))
      : DEFAULT_EHX_LPB1_PARAMS.boost;

    // A100k audio/log taper: 0 -> 0.0, ~0.25 -> ~0.0495 (unity 0 dB with 20.2x stage), 1.0 -> 1.0 (+26.1 dB)
    const potTaper = boost <= 1e-6 ? 0.0 : Math.pow(boost, 2.15);
    this.targetPotAtten = potTaper;
    if (immediate) {
      this.smoothedPotAtten = potTaper;
    }
  }

  public reset(): void {
    const resetCh = (ch: Lpb1ChannelState) => {
      ch.inputCouplingHpf.resetState();
      ch.pickupLoadShelf.resetState();
      ch.outputCouplingHpf.resetState();
      ch.prevDriveIn = 0;
      ch.dsZ1 = 0;
      ch.dsZ2 = 0;
      ch.dcPrevIn = 0;
      ch.dcPrevOut = 0;
    };
    resetCh(this.chL);
    resetCh(this.chR);
    this.smoothedPotAtten = this.targetPotAtten;
  }

  /**
   * 2N5133 / 2N5088 Common-Emitter BJT Transfer Curve (smooth C^inf analytic model):
   * - Small-signal derivative === 1.000 at normX = 0 (clean linear boost at low input levels)
   * - Asymmetric collector swing around quiescent bias (V_C ~ 4.9V vs V_E ~ 0.16V on 9V rail),
   *   producing smooth progressive 2nd + 3rd harmonic warmth as input pushes collector headroom.
   */
  private evalCommonEmitterBjt(normX: number): number {
    const drive = normX + 0.04 * normX * normX;
    return (Math.tanh(drive + LPB1_BIAS_ASYM) - LPB1_TANH_BIAS) * LPB1_INV_SECH2;
  }

  private processChannel(ch: Lpb1ChannelState, sampleIn: number, potAtten: number): number {
    // 1. Input RC coupling (0.1 uF + ~39 kOhm) & passive pickup load warmth
    const coupled = ch.pickupLoadShelf.processSample(ch.inputCouplingHpf.processSample(sampleIn));

    // 2. 4x oversampled 2N5088/2N5133 common-emitter transistor stage (~20.2x / +26.1 dB gain)
    const targetNorm = coupled / this.stageHeadroomRef;
    const prevIn = ch.prevDriveIn;
    let dsZ1 = ch.dsZ1;
    let dsZ2 = ch.dsZ2;
    let y = 0;

    for (let k = 1; k <= 4; k++) {
      const interp = prevIn + (targetNorm - prevIn) * (k * 0.25);
      const shaped = this.evalCommonEmitterBjt(interp);
      y = this.dsB0 * shaped + dsZ1;
      dsZ1 = this.dsB1 * shaped - this.dsA1 * y + dsZ2;
      dsZ2 = this.dsB2 * shaped - this.dsA2 * y;
    }

    ch.prevDriveIn = targetNorm;
    ch.dsZ1 = dsZ1;
    ch.dsZ2 = dsZ2;

    // Scale back with real +26.1 dB stage voltage gain (20.2x) and remove BJT bias-rectified DC
    const collectorOut = y * this.stageHeadroomRef * EHX_LPB1_SCHEMATIC_SPECS.maxStageGainLinear;
    const dcBlocked = collectorOut - ch.dcPrevIn + this.dcCoeff * ch.dcPrevOut;
    ch.dcPrevIn = collectorOut;
    ch.dcPrevOut = dcBlocked;

    // 3. Output coupling capacitor (0.1 uF) & A100k Boost pot attenuator
    const out = ch.outputCouplingHpf.processSample(dcBlocked) * potAtten;
    return Number.isFinite(out) ? out : sampleIn;
  }

  public process(inL: number, inR: number, wetOut: StereoSamplePair): void {
    this.smoothedPotAtten += this.paramSmoothAlpha * (this.targetPotAtten - this.smoothedPotAtten);
    const atten = this.smoothedPotAtten;
    wetOut.left = this.processChannel(this.chL, inL, atten);
    wetOut.right = this.processChannel(this.chR, inR, atten);
  }

  public processMono(sample: number): number {
    this.smoothedPotAtten += this.paramSmoothAlpha * (this.targetPotAtten - this.smoothedPotAtten);
    return this.processChannel(this.chL, sample, this.smoothedPotAtten);
  }
}
