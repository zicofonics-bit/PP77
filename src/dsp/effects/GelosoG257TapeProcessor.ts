import { BiquadFilter } from '../filters/BiquadFilter';
import { fastTanh } from '../filters/FastMath';
import { HalfBand2xStage, HB_COEFFS_S1_K12, HB_COEFFS_S2_K6 } from '../filters/HalfBandFir';
import { NOMINAL_0VU_INTERNAL } from '../preamps/TascamPreamp';
import { StereoSamplePair } from './ProcessorRegistry';

/**
 * GELOSO G-257 (1962–1964) — OPEN-REEL TAPE RECORDER EMULATION
 * ============================================================================
 * Historical & technical reference:
 *   - Bollettino Tecnico Geloso N.º 84 (1962), p. 60 (specs & schematic)
 *   - Bollettino Tecnico Geloso N.º 92 (1964) (maintenance, circuit & bias calibration)
 *   - Bollettino Tecnico Geloso N.º 92-A (operating instructions, schematic & voltages)
 *
 * Committed Hardware Revision (strictly single-revision calibration; no mixing of
 * 6AQ5/EL90 production tweaks with EL95 values):
 *   - Tubes: 12AX7 / ECC83 dual-triode pre/driver + EL95 single-ended Class-A pentode
 *     (~2 W audio output / 35 kHz bias-erase oscillator in Record mode) + DM70 magic-eye level ref.
 *   - Transport: Single speed 4.75 cm/s (1-7/8 ips = 0.0475 m/s), 3" open-reel oxide tape,
 *     2 mono half-track faces, separate erase head + dual-winding combined R/P head.
 *
 * Explicit Evidence Classification:
 *
 * [VERIFIED]
 * - Single tape speed: 4.75 cm/s (1-7/8 ips = 0.0475 m/s), 3" open-reel mono half-track.
 * - Combined R/P head with dual windings (audio winding + bias winding in series with erase head).
 * - Published global bandwidth target: 80 Hz - 6,500 Hz.
 * - Published global signal-to-noise ratio: > 40 dB.
 * - Tube complement for committed revision: 12AX7/ECC83 + EL95 (~2 W) + DM70 indicator
 *   (6AQ5 variant documented as separate production revision and NOT mixed here).
 * - Service bulletin N.º 92 bias/erase calibration reference: 35 kHz oscillator / 0.28 A current
 *   measured in the erase/bias loop (used as physical operating calibration reference, NOT
 *   literal 35 kHz tone injection).
 * - C.A.S.E. audio contract: 48 kHz canonical project rate, NOMINAL_0VU_INTERNAL = 0.1 (-20 dBFS),
 *   4x linear-phase polyphase halfband oversampling + exact integer PDC latency.
 *
 * [APPROXIMATION]
 * - Split Record Pre-Emphasis EQ vs Playback De-Emphasis EQ contours across the combined R/P head
 *   (reconstructed so Record boosts HF into nonlinear tape/bias early while total small-signal
 *   Record->Head->Playback response conforms to the 80 Hz - 6,500 Hz band).
 * - Combined head effective gap (~3.2 µm compromise geometry at 4.75 cm/s), spacing loss,
 *   and 1-7/8 ips head-bump contour (~95 Hz bump / sub-80 Hz rolloff).
 * - Electroacoustic bias influence at 35 kHz / 0.28 A reference: anhysteretic small-signal
 *   linearization paired with level-dependent HF self-erasure/demagnetization and series-winding
 *   inductive loading causing progressive loss of high-frequency definition as Record Level rises.
 * - 12AX7 triode input asymmetry & Miller capacitance + EL95 Class-A single-ended pentode &
 *   output transformer bandlimiting/asymmetry.
 * - Reduced Jiles-Atherton minor-loop hysteresis + Faraday flux integration + asymmetric oxide
 *   saturation knee for 1960s 3" ferric oxide tape at 4.75 cm/s.
 * - Multi-component noise floor (1-7/8 ips oxide hiss, 12AX7/EL95 1/f flicker, subtle 50/100 Hz
 *   European mains/selenium-rectifier ripple, signal-dependent asperity noise) scaled around > 40 dB SNR.
 * - Mechanical Wow & Flutter (~0.2% nominal heritage for compact 4.75 cm/s capstan/idler transport).
 *
 * [PENDING]
 * - Direct physical bench sweep on a calibrated 1962-1964 Geloso G-257 (ECC83 + EL95) separating
 *   isolated pre-head record current EQ, dual-winding bias impedance transfer, and open-circuit
 *   playback EQ, plus B-H measurements on period 1960s 3" ferric tape.
 *
 * [NOT_APPLICABLE]
 * - Literal 35 kHz ultrasonic sine synthesis in 48 kHz DSP (modeled analytically/electroacoustically
 *   to avoid Nyquist foldback aliasing).
 * - EL95/6AQ5 cross-revision component mixing, invented stereo crosstalk/widening (stereo channels
 *   run identical independent mono G-257 physics), speed selectors, tape selectors, or extra EQs.
 */

export type GelosoG257EvidenceTag = 'VERIFIED' | 'APPROXIMATION' | 'PENDING' | 'NOT_APPLICABLE';

export interface GelosoG257EvidenceEntry {
  readonly aspect: string;
  readonly valueSummary: string;
  readonly status: GelosoG257EvidenceTag;
  readonly basis: string;
}

export const GELOSO_G257_EVIDENCE_TABLE: readonly GelosoG257EvidenceEntry[] = [
  {
    aspect: 'Formato y velocidad de transporte',
    valueSummary: '4,75 cm/s (1⅞ ips), cinta abierta 3", 2 pistas mono por caras',
    status: 'VERIFIED',
    basis: 'Bollettino Tecnico Geloso N.º 84 (1962), N.º 92 (1964) y N.º 92-A.',
  },
  {
    aspect: 'Topología de válvulas y cabezales (revisión fijada)',
    valueSummary: '12AX7/ECC83 + EL95 (~2 W) + DM70; cabezal combinado G/R de doble devanado + borrado',
    status: 'VERIFIED',
    basis: 'Boletines N.º 84 y N.º 92 (variante 6AQ5 documentada como revisión separada, no mezclada).',
  },
  {
    aspect: 'Referencia global de ancho de banda y SNR',
    valueSummary: '80 Hz – 6.500 Hz; SNR > 40 dB',
    status: 'VERIFIED',
    basis: 'Especificaciones publicadas Geloso N.º 84 / N.º 92.',
  },
  {
    aspect: 'Referencia física de bias y borrado',
    valueSummary: 'Oscilador ~35 kHz calibrado a 0,28 A en serie con borrado y devanado bias del cabezal R/P',
    status: 'VERIFIED',
    basis: 'Bollettino Tecnico Geloso N.º 92 (trasladado como modelo electroacústico, sin portadora ultrasónica).',
  },
  {
    aspect: 'Curvas independientes de pre-énfasis de grabación y de-énfasis de reproducción',
    valueSummary: 'Pre-énfasis HF/LF pre-cinta + de-énfasis y trafo post-cabezal calibrados a 80 Hz–6,5 kHz',
    status: 'APPROXIMATION',
    basis: 'Reconstrucción electroacústica ante ausencia de curvas aisladas de corriente de cabezal en boletines.',
  },
  {
    aspect: 'Saturación magnética, histéresis, auto-borrado HF por bias y etapa valvular',
    valueSummary: 'Jiles-Atherton reducido 4× OS + compresión slew dependiente de excitación + asimetría 12AX7/EL95',
    status: 'APPROXIMATION',
    basis: 'Modelo físico calibrado sobre 4,75 cm/s y referencia 0,28 A; mediciones B-H directas quedan PENDING.',
  },
  {
    aspect: 'Piso de ruido y fluctuación mecánica (Wow & Flutter)',
    valueSummary: 'Hiss 1⅞ ips + flicker 1/f + ripple 50/100 Hz (>40 dB SNR) y wow/flutter ~0,2% nominal',
    status: 'APPROXIMATION',
    basis: 'Calibrado sobre especificación >40 dB SNR y mecánica de capstan/rodillo de 4,75 cm/s.',
  },
  {
    aspect: 'Mediciones de banco en unidad física G-257 y cinta férrica 3" de época',
    valueSummary: 'Barrido aislado pre/post cabezal y lazo B-H físico',
    status: 'PENDING',
    basis: 'Requiere medición instrumental sobre chasis físico restaurado ECC83/EL95.',
  },
  {
    aspect: 'Síntesis ultrasónica literal a 35 kHz o diafonía estéreo inventada',
    valueSummary: 'Excluidos intencionalmente; estéreo aplica dos canales mono idénticos sin crossfeed',
    status: 'NOT_APPLICABLE',
    basis: 'Evita aliasing en 48 kHz PCM y preserva la arquitectura mono original del G-257.',
  },
];

export interface GelosoG257TapeParams {
  recordLevelDb: number; // -12 .. +24 dB
  playbackLevelDb: number; // -18 .. +18 dB
  noise: number; // 0 .. 1 (%)
  wowFlutter: number; // 0 .. 1 (%)
}

export const DEFAULT_GELOSO_G257_PARAMS: Readonly<GelosoG257TapeParams & { mix: number }> = {
  recordLevelDb: 3.0,
  playbackLevelDb: 0.0,
  noise: 0.25,
  wowFlutter: 0.30,
  mix: 1.0,
};

// Physical & electrical constants for the committed Geloso G-257 (ECC83 + EL95)
const GELOSO_TAPE_SPEED_MPS = 0.0475; // 4.75 cm/s (1-7/8 ips) [VERIFIED]
const GELOSO_COMBINED_HEAD_GAP_M = 0.0000025; // ~2.5 µm effective combined R/P head gap [APPROXIMATION]
const GELOSO_SPACING_METERS = 0.00000068; // ~0.68 µm effective oxide spacing/roughness [APPROXIMATION]
const GELOSO_REF_BIAS_CURRENT_A = 0.28; // Bollettino N.º 92 ref 0.28 A @ 35 kHz [VERIFIED]
const GELOSO_REF_BIAS_FREQ_HZ = 35000; // Bollettino N.º 92 ref 35 kHz [VERIFIED]

// 4x linear-phase FIR oversampling cascade (exact 25 + 8 = 33 base-sample latency)
export const GELOSO_G257_OS_LATENCY_SAMPLES = 33;

const WOW_RING_SIZE = 1024;
const WOW_RING_MASK = WOW_RING_SIZE - 1;
const DRY_RING_SIZE = 512;
const DRY_RING_MASK = DRY_RING_SIZE - 1;

class GelosoChannelState {
  // Record chain (Preamp 12AX7 + Record EQ + Bias Winding)
  public readonly recCouplingHpf: BiquadFilter;
  public readonly recTubeMillerLpf: BiquadFilter;
  public readonly recEqLowShelf: BiquadFilter;
  public readonly recEqHighShelf: BiquadFilter;
  public readonly recEqPresencePeak: BiquadFilter;
  public readonly biasWindingLpf: BiquadFilter;

  // Combined R/P Head + Playback EQ + EL95 Output Transformer chain
  public readonly headSubDip: BiquadFilter;
  public readonly headBump: BiquadFilter;
  public readonly headGapSpacingLpf: BiquadFilter;
  public readonly reproEqLowShelf: BiquadFilter;
  public readonly reproEqHighShelf: BiquadFilter;
  public readonly el95TransformerHpf: BiquadFilter;
  public readonly el95TransformerLpf: BiquadFilter;

  // 4x Oversampling cascade
  public readonly osStage1 = new HalfBand2xStage(HB_COEFFS_S1_K12, 0, true);
  public readonly osStage2 = new HalfBand2xStage(HB_COEFFS_S2_K6, 0, true);

  // Magnetic Core State (4x rate)
  public fluxPreX1 = 0;
  public fluxPreY1 = 0;
  public fluxPostX1 = 0;
  public fluxPostY1 = 0;
  public slewState = 0;
  public prevH = 0;
  public magIrr = 0;
  public magTotal = 0;
  public eddyState = 0;
  public modFluxEnv = 0;
  public biasSatEnv = 0;

  // Post-core DC blockers (tape + EL95 output stage)
  public dcCorePrevIn = 0;
  public dcCorePrevOut = 0;
  public dcOutPrevIn = 0;
  public dcOutPrevOut = 0;

  // Noise generator state (PRNG + 1/f tube pink + 1-7/8 ips oxide hiss)
  private prngState: number;
  public pinkB0 = 0;
  public pinkB1 = 0;
  public pinkB2 = 0;
  public hissLpState = 0;
  public humPhase50 = 0;

  // Transport Wow & Flutter delay ring + Dry PDC ring
  public readonly wowBuf = new Float32Array(WOW_RING_SIZE);
  public wowWriteIdx = 0;
  public readonly dryBuf = new Float32Array(DRY_RING_SIZE);
  public dryWriteIdx = 0;

  constructor(sampleRate: number, seed: number) {
    this.recCouplingHpf = new BiquadFilter(sampleRate);
    this.recTubeMillerLpf = new BiquadFilter(sampleRate);
    this.recEqLowShelf = new BiquadFilter(sampleRate);
    this.recEqHighShelf = new BiquadFilter(sampleRate);
    this.recEqPresencePeak = new BiquadFilter(sampleRate);
    this.biasWindingLpf = new BiquadFilter(sampleRate);

    this.headSubDip = new BiquadFilter(sampleRate);
    this.headBump = new BiquadFilter(sampleRate);
    this.headGapSpacingLpf = new BiquadFilter(sampleRate);
    this.reproEqLowShelf = new BiquadFilter(sampleRate);
    this.reproEqHighShelf = new BiquadFilter(sampleRate);
    this.el95TransformerHpf = new BiquadFilter(sampleRate);
    this.el95TransformerLpf = new BiquadFilter(sampleRate);

    this.prngState = seed >>> 0 || 1;
  }

  public setSeed(seed: number): void {
    this.prngState = seed >>> 0 || 1;
  }

  public nextUniformBipolar(): number {
    let x = this.prngState;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.prngState = x >>> 0;
    return ((this.prngState & 0x7fffffff) / 0x3fffffff) - 1.0;
  }

  public resetFiltersAndState(): void {
    this.recCouplingHpf.resetState();
    this.recTubeMillerLpf.resetState();
    this.recEqLowShelf.resetState();
    this.recEqHighShelf.resetState();
    this.recEqPresencePeak.resetState();
    this.biasWindingLpf.resetState();

    this.headSubDip.resetState();
    this.headBump.resetState();
    this.headGapSpacingLpf.resetState();
    this.reproEqLowShelf.resetState();
    this.reproEqHighShelf.resetState();
    this.el95TransformerHpf.resetState();
    this.el95TransformerLpf.resetState();

    this.osStage1.reset();
    this.osStage2.reset();

    this.fluxPreX1 = 0;
    this.fluxPreY1 = 0;
    this.fluxPostX1 = 0;
    this.fluxPostY1 = 0;
    this.slewState = 0;
    this.prevH = 0;
    this.magIrr = 0;
    this.magTotal = 0;
    this.eddyState = 0;
    this.modFluxEnv = 0;
    this.biasSatEnv = 0;

    this.dcCorePrevIn = 0;
    this.dcCorePrevOut = 0;
    this.dcOutPrevIn = 0;
    this.dcOutPrevOut = 0;

    this.pinkB0 = 0;
    this.pinkB1 = 0;
    this.pinkB2 = 0;
    this.hissLpState = 0;
    this.humPhase50 = 0;

    this.wowBuf.fill(0);
    this.wowWriteIdx = 0;
    this.dryBuf.fill(0);
    this.dryWriteIdx = 0;
  }
}

export class GelosoG257TapeDsp {
  public readonly sampleRate: number;
  private readonly chL: GelosoChannelState;
  private readonly chR: GelosoChannelState;

  private readonly centerWowDelaySamples: number;
  private totalLatencySamples: number;
  private maxOversamplingFactor = 32;
  private activeOsFactor: 2 | 4 = 4;
  private baseSeed = 0x47323537; // 'G257'

  // Targets & smoothed runtime gains (zero-allocation parameter automation)
  private targetRecordGain = 1.4125;
  private smoothedRecordGain = 1.4125;
  private targetPlaybackGain = 1.0;
  private smoothedPlaybackGain = 1.0;
  private targetNoiseNorm = 0.25;
  private smoothedNoiseNorm = 0.25;
  private targetWowNorm = 0.30;
  private smoothedWowNorm = 0.30;
  private readonly paramSmoothAlpha: number;

  // Precomputed 2x/4x-rate magnetic core & flux shelf coefficients
  private osRate: number;
  private preB0 = 1;
  private preB1 = 0;
  private preA1 = 0;
  private postB0 = 1;
  private postB1 = 0;
  private postA1 = 0;
  private modFluxAlpha = 0;
  private biasEnvAttackAlpha = 0;
  private biasEnvReleaseAlpha = 0;
  private baseAlphaSlew = 0;
  private minAlphaSlew = 0;
  private alphaEddy = 0;
  private readonly dcCoeff: number;

  // Calibrated magnetic reference constants derived from 4.75 cm/s + 0.28 A @ 35 kHz bias
  private readonly tapeInvRef: number;
  private readonly tapeScaleBack: number;
  private readonly tubeInvRef: number;
  private readonly tubeScaleBack: number;
  private readonly el95InvRef: number;
  private readonly el95ScaleBack: number;

  // Noise floor calibrated coefficients (>40 dB SNR at nominal)
  private readonly hissLpAlpha: number;
  private readonly humPhase50Inc: number;
  private readonly hissFloorAmp: number;
  private readonly tubePinkAmp: number;
  private readonly hum50Amp: number;
  private readonly hum100Amp: number;
  private readonly modNoiseGain: number;

  // Transport Wow & Flutter modulation constants (~0.2% nominal heritage)
  private readonly wowPhaseInc: number;
  private readonly wowDriftPhaseInc: number;
  private readonly flutterPhaseInc: number;
  private readonly scrapePhaseInc: number;
  private readonly maxWowDelaySamples: number;
  private readonly maxFlutterDelaySamples: number;
  private readonly maxScrapeDelaySamples: number;

  private wowPhase = 0;
  private wowDriftPhase = 0;
  private flutterPhase = 0;
  private scrapePhase = 0;

  // Scratch buffers for 4x OS (no per-sample allocation)
  private readonly osScratch1 = new Float64Array(2);
  private readonly osScratch2 = new Float64Array(4);

  // Calibrated internal playback staging so default +3 dB Record Level stays near unity RMS @ 0 VU
  private readonly internalCalTrim = 0.76;

  constructor(sampleRate: number) {
    this.sampleRate = Math.max(8000, sampleRate);
    this.osRate = this.sampleRate * 4;

    // 3.0 ms wow buffer center @ 48 kHz = 144 samples -> 33 + 144 = 177 total PDC samples
    this.centerWowDelaySamples = Math.max(24, Math.round(0.003 * this.sampleRate));
    this.totalLatencySamples = GELOSO_G257_OS_LATENCY_SAMPLES + this.centerWowDelaySamples;

    this.chL = new GelosoChannelState(this.sampleRate, this.baseSeed);
    this.chR = new GelosoChannelState(this.sampleRate, (this.baseSeed ^ 0x9e3779b9) >>> 0);

    // ~15 ms smooth parameter interpolation for clickless live automation
    this.paramSmoothAlpha = 1.0 - Math.exp(-1.0 / (0.015 * this.sampleRate));

    // Reference operating levels anchored to NOMINAL_0VU_INTERNAL (0.1 = -20 dBFS)
    // 12AX7 input preamp clips/compresses gently well above nominal tape flux
    const tubeRef = NOMINAL_0VU_INTERNAL * 5.2;
    this.tubeInvRef = 1.0 / tubeRef;
    this.tubeScaleBack = tubeRef;

    // 3" 4.75 cm/s ferric oxide remanence window under 0.28 A @ 35 kHz bias calibration
    // Normalized factor (0.28 A optimal bias / 35 kHz keeps small-signal linearity clean around 0 VU
    // and enters progressive soft saturation around +3..+9 dB over 0 VU).
    const biasLinearityFactor = Math.min(1.15, Math.max(0.85, GELOSO_REF_BIAS_CURRENT_A / 0.28)) *
      (1.0 + 0.02 * ((GELOSO_REF_BIAS_FREQ_HZ - 35000) / 35000));
    const tapeRef = NOMINAL_0VU_INTERNAL * 2.55 * biasLinearityFactor;
    this.tapeInvRef = 1.0 / tapeRef;
    this.tapeScaleBack = tapeRef;

    // EL95 Class-A single-ended output stage (~2 W) headroom reference
    const el95Ref = NOMINAL_0VU_INTERNAL * 4.4;
    this.el95InvRef = 1.0 / el95Ref;
    this.el95ScaleBack = el95Ref;

    this.dcCoeff = Math.exp((-2 * Math.PI * 7.5) / this.sampleRate);
    this.updateOversamplingCoefficients();

    // Noise floor calibrated to > 40 dB SNR at nominal Noise = 0.25..0.40
    // (NOMINAL_0VU_INTERNAL = 0.1 -> RMS 0.0707; -46 dB relative = ~0.00035 RMS)
    this.hissLpAlpha = 1.0 - Math.exp((-2 * Math.PI * Math.min(this.sampleRate * 0.42, 7400)) / this.sampleRate);
    this.humPhase50Inc = (2 * Math.PI * 50.0) / this.sampleRate; // 50 Hz Milan/European mains
    this.hissFloorAmp = 0.00125;
    this.tubePinkAmp = 0.00095;
    this.hum50Amp = 0.00018;
    this.hum100Amp = 0.00012; // Selenium full-wave bridge ripple
    this.modNoiseGain = 0.0014; // Signal-dependent oxide asperity

    // Mechanical 4.75 cm/s transport wow (~0.85 Hz + 0.27 Hz drift) & flutter (~6.4 Hz + 13.5 Hz)
    const twoPi = Math.PI * 2;
    this.wowPhaseInc = (twoPi * 0.85) / this.sampleRate;
    this.wowDriftPhaseInc = (twoPi * 0.27) / this.sampleRate;
    this.flutterPhaseInc = (twoPi * 6.4) / this.sampleRate;
    this.scrapePhaseInc = (twoPi * 13.5) / this.sampleRate;

    // Peak delay deviations at 100% Wow & Flutter (~0.75% peak pitch dev; ~0.22% at 30%)
    // Note: pitch_ratio_dev = 2*pi*f_mod * delta_delay_sec
    // At f_wow = 0.85 Hz: delta_sec = 0.005 / (2*pi*0.85) ~ 0.94 ms (~45 samples @ 48 kHz)
    // At f_flutter = 6.4 Hz: delta_sec = 0.0022 / (2*pi*6.4) ~ 0.055 ms (~2.6 samples @ 48 kHz)
    this.maxWowDelaySamples = 0.00105 * this.sampleRate;
    this.maxFlutterDelaySamples = 0.000065 * this.sampleRate;
    this.maxScrapeDelaySamples = 0.000018 * this.sampleRate;

    this.initStaticElectroacousticFilters();
    this.configure(DEFAULT_GELOSO_G257_PARAMS, true);
  }

  private initStaticElectroacousticFilters(): void {
    const nyquistSafe = this.sampleRate * 0.45;
    // Physical wavelength gap/spacing cutoff at 4.75 cm/s:
    // f_gap_eff ≈ 0.48 * v / g ≈ 0.48 * 0.0475 / 2.5e-6 ≈ 9,120 Hz; combined with spacing loss -> ~8.2 kHz
    const gapHz = (0.48 * GELOSO_TAPE_SPEED_MPS) / GELOSO_COMBINED_HEAD_GAP_M;
    const spacingHz = (0.19 * GELOSO_TAPE_SPEED_MPS) / GELOSO_SPACING_METERS;
    const combinedHeadCutoffHz =
      1.0 / Math.sqrt(1.0 / (gapHz * gapHz) + 1.0 / (spacingHz * spacingHz));
    const headLpfHz = Math.max(5800, Math.min(nyquistSafe, combinedHeadCutoffHz));

    const setupChannel = (ch: GelosoChannelState) => {
      // Stage 1 & 2: 12AX7 Input Coupling + Miller LPF + Independent Record Pre-Emphasis EQ
      ch.recCouplingHpf.setParameters('highpass', Math.min(nyquistSafe, 28.0), 0.707, 0, true);
      ch.recTubeMillerLpf.setParameters('lowpass', Math.min(nyquistSafe, 15000.0), 0.65, 0, true);
      ch.recEqLowShelf.setParameters('lowshelf', Math.min(nyquistSafe, 120.0), 0.70, -1.5, true);
      ch.recEqHighShelf.setParameters('highshelf', Math.min(nyquistSafe, 2200.0), 0.65, 6.2, true);
      ch.recEqPresencePeak.setParameters('peaking', Math.min(nyquistSafe, 5000.0), 0.90, 2.8, true);
      // Series dual-winding R/P + Erase bias-coil inductive reactive damping
      ch.biasWindingLpf.setParameters('lowpass', Math.min(nyquistSafe, 12500.0), 0.62, 0, true);

      // Stage 5: Combined R/P Head Geometry (4.75 cm/s head bump + sub-dip + gap/spacing loss)
      ch.headSubDip.setParameters('peaking', Math.min(nyquistSafe, 58.0), 1.2, -2.2, true);
      ch.headBump.setParameters('peaking', Math.min(nyquistSafe, 95.0), 1.15, 1.8, true);
      ch.headGapSpacingLpf.setParameters('lowpass', headLpfHz, 0.68, 0, true);

      // Stage 6: Playback De-Emphasis EQ + EL95 Output Transformer Bandlimiting (80 Hz - 6.5 kHz net)
      ch.reproEqLowShelf.setParameters('lowshelf', Math.min(nyquistSafe, 135.0), 0.70, 2.8, true);
      ch.reproEqHighShelf.setParameters('highshelf', Math.min(nyquistSafe, 1650.0), 0.62, -4.0, true);
      ch.el95TransformerHpf.setParameters('highpass', Math.min(nyquistSafe, 56.0), 0.68, 0, true);
      ch.el95TransformerLpf.setParameters('lowpass', Math.min(nyquistSafe, 10200.0), 0.72, 0, true);
    };

    setupChannel(this.chL);
    setupChannel(this.chR);
  }

  public setDeterministicSeed(seed: number): void {
    const clean = seed >>> 0 || 1;
    this.baseSeed = clean;
    this.chL.setSeed(clean);
    this.chR.setSeed((clean ^ 0x9e3779b9) >>> 0 || 2);
  }

  private updateOversamplingCoefficients(): void {
    this.osRate = this.sampleRate * this.activeOsFactor;
    const osLatency = this.activeOsFactor === 2 ? 25 : GELOSO_G257_OS_LATENCY_SAMPLES;
    this.totalLatencySamples = osLatency + this.centerWowDelaySamples;

    // Faraday low-frequency flux pre-emphasis (+4.8 dB LF flux excursion below ~175 Hz)
    const omegaZero = 2 * Math.PI * 175.0;
    const omegaPole = 2 * Math.PI * 100.0;
    const kWarp = 2 * this.osRate;
    const a0Pre = kWarp + omegaPole;
    this.preB0 = (kWarp + omegaZero) / a0Pre;
    this.preB1 = (-kWarp + omegaZero) / a0Pre;
    this.preA1 = (-kWarp + omegaPole) / a0Pre;
    // Exact inverse flux differentiator post-core
    const a0Post = kWarp + omegaZero;
    this.postB0 = (kWarp + omegaPole) / a0Post;
    this.postB1 = (-kWarp + omegaPole) / a0Post;
    this.postA1 = (-kWarp + omegaZero) / a0Post;

    this.modFluxAlpha = 1.0 - Math.exp((-2 * Math.PI * 380.0) / this.osRate);
    this.biasEnvAttackAlpha = 1.0 - Math.exp((-2 * Math.PI * 65.0) / this.osRate);
    this.biasEnvReleaseAlpha = 1.0 - Math.exp((-2 * Math.PI * 14.0) / this.osRate);

    // Level-dependent HF slew softening / bias self-demagnetization range
    this.baseAlphaSlew = 1.0 - Math.exp((-2 * Math.PI * 12500.0) / this.osRate);
    this.minAlphaSlew = 1.0 - Math.exp((-2 * Math.PI * 3100.0) / this.osRate);
    this.alphaEddy = Math.exp((-2 * Math.PI * 16000.0) / this.osRate);
  }

  public getActiveOversamplingFactor(): 2 | 4 {
    return this.activeOsFactor;
  }

  public setMaxOversamplingFactor(maxFactor: number): void {
    const nextMax = maxFactor <= 2 ? 2 : 32;
    if (nextMax === this.maxOversamplingFactor) return;
    this.maxOversamplingFactor = nextMax;
    this.activeOsFactor = nextMax <= 2 ? 2 : 4;
    this.chL.osStage1.reset();
    this.chL.osStage2.reset();
    this.chR.osStage1.reset();
    this.chR.osStage2.reset();
    this.chL.dryBuf.fill(0);
    this.chR.dryBuf.fill(0);
    this.updateOversamplingCoefficients();
  }

  public getLatencySamples(): number {
    return this.totalLatencySamples;
  }

  public isNoiseFloorSilent(): boolean {
    return this.targetNoiseNorm <= 1e-6 && this.smoothedNoiseNorm <= 1e-6;
  }

  public configure(params: Partial<GelosoG257TapeParams>, immediate = false): void {
    const recDb = Number.isFinite(params.recordLevelDb)
      ? Math.max(-12, Math.min(24, params.recordLevelDb!))
      : DEFAULT_GELOSO_G257_PARAMS.recordLevelDb;
    const playDb = Number.isFinite(params.playbackLevelDb)
      ? Math.max(-18, Math.min(18, params.playbackLevelDb!))
      : DEFAULT_GELOSO_G257_PARAMS.playbackLevelDb;
    const noise = Number.isFinite(params.noise)
      ? Math.max(0, Math.min(1, params.noise!))
      : DEFAULT_GELOSO_G257_PARAMS.noise;
    const wow = Number.isFinite(params.wowFlutter)
      ? Math.max(0, Math.min(1, params.wowFlutter!))
      : DEFAULT_GELOSO_G257_PARAMS.wowFlutter;

    this.targetRecordGain = Math.pow(10, recDb / 20);
    this.targetPlaybackGain = Math.pow(10, playDb / 20);
    this.targetNoiseNorm = noise;
    this.targetWowNorm = wow;

    if (immediate) {
      this.smoothedRecordGain = this.targetRecordGain;
      this.smoothedPlaybackGain = this.targetPlaybackGain;
      this.smoothedNoiseNorm = this.targetNoiseNorm;
      this.smoothedWowNorm = this.targetWowNorm;
    }
  }

  public reset(): void {
    this.chL.setSeed(this.baseSeed);
    this.chR.setSeed((this.baseSeed ^ 0x9e3779b9) >>> 0 || 2);
    this.chL.resetFiltersAndState();
    this.chR.resetFiltersAndState();
    this.wowPhase = 0;
    this.wowDriftPhase = 0;
    this.flutterPhase = 0;
    this.scrapePhase = 0;
    this.smoothedRecordGain = this.targetRecordGain;
    this.smoothedPlaybackGain = this.targetPlaybackGain;
    this.smoothedNoiseNorm = this.targetNoiseNorm;
    this.smoothedWowNorm = this.targetWowNorm;
  }

  /**
   * 12AX7 Triode Input / Record Driver Nonlinearity:
   * Preserves exact unit small-signal derivative (1.000) while introducing mild
   * cathode-biased asymmetric grid/plate compression when pushed hard by Record Level.
   */
  private eval12AX7Triode(x: number): number {
    const n = x * this.tubeInvRef;
    // Soft asymmetrical triode curve: slightly softer positive grid excursion than negative cutoff
    const asym = 0.085;
    const gainNorm = n >= 0 ? 1.0 + asym : 1.0 - asym * 0.65;
    const shaped = (fastTanh(n * gainNorm) / gainNorm) * 0.94 + fastTanh(n * 0.55) * 0.06 / 0.55;
    return shaped * this.tubeScaleBack;
  }

  /**
   * EL95 Single-Ended Class-A Pentode + Output Transformer Saturation:
   * Generates warm second + third harmonic saturation when driven by hot tape playback.
   */
  private evalEl95OutputStage(x: number): number {
    const n = x * this.el95InvRef;
    // Single-ended pentode asymmetry (H2 + gentle H3 knee)
    const biasShift = 0.14;
    const tanhShift = fastTanh(biasShift);
    const sech2Shift = 1.0 - tanhShift * tanhShift;
    const shaped = (fastTanh(n + biasShift) - tanhShift) / sech2Shift;
    return shaped * this.el95ScaleBack;
  }

  /**
   * 4x Oversampled Magnetic Tape + 0.28 A Bias Self-Erasure Core:
   * - Faraday LF flux emphasis
   * - Level-dependent HF bias self-demagnetization / slew compression
   *   (progressive loss of high-frequency definition as Record Level increases)
   * - Reduced Jiles-Atherton minor-loop hysteresis & oxide remanence knee
   * - Reciprocal flux differentiation
   */
  private evalTapeBiasCoreSample(ch: GelosoChannelState, xRec: number): number {
    // 1. Frequency-dependent magnetic flux excursion
    const xFlux =
      this.preB0 * xRec + this.preB1 * ch.fluxPreX1 - this.preA1 * ch.fluxPreY1;
    ch.fluxPreX1 = xRec;
    ch.fluxPreY1 = xFlux;

    const absFluxNorm = Math.abs(xFlux) * this.tapeInvRef;
    const envAlpha = absFluxNorm > ch.biasSatEnv ? this.biasEnvAttackAlpha : this.biasEnvReleaseAlpha;
    ch.biasSatEnv += envAlpha * (absFluxNorm - ch.biasSatEnv);

    // 2. Bias HF Self-Erasure & Dynamic Slew Softening (progressive HF definition loss with drive)
    // At low/moderate drive (<0.4), HF bandwidth remains open; as flux exceeds nominal (1..4+),
    // the effective bias-zone self-erasure pole tightens downward smoothly, rounding fast transients.
    const driveFactor = ch.biasSatEnv / (1.0 + ch.biasSatEnv * 0.55);
    const adaptiveSlewAlpha =
      this.baseAlphaSlew - (this.baseAlphaSlew - this.minAlphaSlew) * Math.min(1.0, driveFactor * 0.85);

    const prevSlew = ch.slewState;
    const dx = xFlux - prevSlew;
    const normDx = dx * this.tapeInvRef;
    const slewCeiling = 1.35;
    const compressedDx = slewCeiling * fastTanh(normDx / slewCeiling);
    const nextSlew = prevSlew + adaptiveSlewAlpha * (compressedDx * this.tapeScaleBack);
    ch.slewState = nextSlew;

    // Smoothly increase slew-rounded blend under drive (0.28 clean -> up to 0.72 at high saturation)
    const slewMix = 0.24 + 0.48 * Math.min(1.0, driveFactor);
    const xEff = xFlux * (1.0 - slewMix) + nextSlew * slewMix;
    const hInst = xEff * this.tapeInvRef;

    const absH = hInst >= 0 ? hInst : -hInst;
    ch.modFluxEnv += this.modFluxAlpha * (absH - ch.modFluxEnv);

    // 3. Reduced Jiles-Atherton hysteresis minor-loop memory (3" ferric oxide @ 4.75 cm/s)
    const c = 0.34; // Reversible magnetization fraction
    const kPin = 0.44; // Pinning/coercivity
    const alpha = 0.16; // Inter-domain coupling
    const oxideAsym = 0.075;
    const tanhAsym = fastTanh(oxideAsym);
    const invSech2Asym = 1.0 / (1.0 - tanhAsym * tanhAsym);

    const dH = hInst - ch.prevH;
    const hEff = hInst + alpha * ch.magTotal;
    const mAn = fastTanh(hEff + oxideAsym) - tanhAsym;
    const absDH = dH >= 0 ? dH : -dH;
    const dMAn = mAn - ch.magIrr;
    if (dH * dMAn > 0 && absDH > 1e-12) {
      const wIrr = absDH / (kPin + absDH);
      ch.magIrr += dMAn * (wIrr * 1.1 < 1.0 ? wIrr * 1.1 : 1.0);
      if (ch.magIrr > 1.25) ch.magIrr = 1.25;
      else if (ch.magIrr < -1.25) ch.magIrr = -1.25;
    }
    ch.magTotal = (1.0 - c) * ch.magIrr + c * mAn;
    ch.prevH = hInst;

    // 4. Eddy/particle damping + unit-slope remanent saturation curve
    const eddy = this.alphaEddy * ch.eddyState + (1.0 - this.alphaEddy) * ch.magTotal;
    ch.eddyState = eddy;

    const kh = 0.92;
    const shaped = ((fastTanh(hInst * kh + oxideAsym) - tanhAsym) * invSech2Asym) / kh;
    const hystDelta = (ch.magTotal - eddy) * 0.22;
    const hWeight = Math.sqrt(hInst * hInst + 1e-6);
    const satFlux = (shaped + hystDelta * (hWeight / (1.0 + hWeight))) * this.tapeScaleBack;

    // 5. Reciprocal flux differentiation
    const coreOut =
      this.postB0 * satFlux + this.postB1 * ch.fluxPostX1 - this.postA1 * ch.fluxPostY1;
    ch.fluxPostX1 = satFlux;
    ch.fluxPostY1 = coreOut;
    return coreOut;
  }

  private generateNoiseFloor(ch: GelosoChannelState, noiseNorm: number): number {
    if (noiseNorm <= 1e-6) return 0;

    // Nonlinear curve: 0.25 nominal (~>42-46 dB SNR), 1.0 aged machine (~30-34 dB SNR)
    const scaled = noiseNorm * (0.45 + 1.35 * noiseNorm);

    const w1 = ch.nextUniformBipolar();
    const w2 = ch.nextUniformBipolar();

    // 1/f Pink noise (12AX7 + EL95 tube flicker & carbon resistors)
    ch.pinkB0 = 0.99765 * ch.pinkB0 + w1 * 0.099046;
    ch.pinkB1 = 0.96300 * ch.pinkB1 + w1 * 0.2965164;
    ch.pinkB2 = 0.57000 * ch.pinkB2 + w1 * 1.0526913;
    const pink = (ch.pinkB0 + ch.pinkB1 + ch.pinkB2 + w1 * 0.1848) * 0.11;

    // 1-7/8 ips ferric oxide band-limited hiss
    ch.hissLpState += this.hissLpAlpha * (w2 - ch.hissLpState);

    // 50 Hz mains + 100 Hz selenium rectifier hum
    ch.humPhase50 += this.humPhase50Inc;
    if (ch.humPhase50 >= Math.PI * 2) ch.humPhase50 -= Math.PI * 2;
    const hum =
      Math.sin(ch.humPhase50) * this.hum50Amp +
      Math.sin(ch.humPhase50 * 2.0 + 0.4) * this.hum100Amp;

    // Signal-dependent oxide asperity modulation noise
    const modNoise = ch.hissLpState * (ch.modFluxEnv * this.modNoiseGain);

    return (
      ch.hissLpState * this.hissFloorAmp +
      pink * this.tubePinkAmp +
      hum +
      modNoise
    ) * scaled;
  }

  private processTransportWowFlutter(ch: GelosoChannelState, sampleIn: number, wowNorm: number): number {
    const wIdx = ch.wowWriteIdx;
    ch.wowBuf[wIdx] = sampleIn;

    let out: number;
    if (wowNorm <= 1e-6) {
      const rIdx = (wIdx - this.centerWowDelaySamples) & WOW_RING_MASK;
      out = ch.wowBuf[rIdx];
    } else {
      // Smooth non-linear sensitivity so ~0.25-0.35 sits right around ~0.2% heritage spec
      const intensity = wowNorm * (0.55 + 0.45 * wowNorm);
      const modWow = Math.sin(this.wowPhase) * 0.78 + Math.sin(this.wowDriftPhase) * 0.22;
      const modFlutter = Math.sin(this.flutterPhase);
      const modScrape = Math.sin(this.scrapePhase);

      const delayDelta =
        (modWow * this.maxWowDelaySamples +
          modFlutter * this.maxFlutterDelaySamples +
          modScrape * this.maxScrapeDelaySamples) *
        intensity;

      const totalDelay = Math.max(
        2.0,
        Math.min(WOW_RING_SIZE - 5.0, this.centerWowDelaySamples + delayDelta)
      );

      const intDelay = Math.floor(totalDelay);
      const frac = totalDelay - intDelay;

      const idx0 = (wIdx - intDelay + 1) & WOW_RING_MASK;
      const idx1 = (wIdx - intDelay) & WOW_RING_MASK;
      const idx2 = (wIdx - intDelay - 1) & WOW_RING_MASK;
      const idx3 = (wIdx - intDelay - 2) & WOW_RING_MASK;

      const y0 = ch.wowBuf[idx0];
      const y1 = ch.wowBuf[idx1];
      const y2 = ch.wowBuf[idx2];
      const y3 = ch.wowBuf[idx3];

      // 4-point cubic Hermite interpolation
      const c0 = y1;
      const c1 = 0.5 * (y2 - y0);
      const c2 = y0 - 2.5 * y1 + 2.0 * y2 - 0.5 * y3;
      const c3 = 0.5 * (y3 - y0) + 1.5 * (y1 - y2);
      const delayed = ((c3 * frac + c2) * frac + c1) * frac + c0;

      // Subtle coherent tape-to-head contact AM (~0.6% max)
      const amGain = 1.0 + 0.006 * intensity * (0.65 * modFlutter + 0.35 * modWow);
      out = delayed * amGain;
    }

    ch.wowWriteIdx = (wIdx + 1) & WOW_RING_MASK;
    return out;
  }

  private getAlignedDry(ch: GelosoChannelState, dryIn: number): number {
    const buf = ch.dryBuf;
    const wIdx = ch.dryWriteIdx;
    buf[wIdx] = dryIn;
    const rIdx = (wIdx - this.totalLatencySamples) & DRY_RING_MASK;
    const delayed = buf[rIdx];
    ch.dryWriteIdx = (wIdx + 1) & DRY_RING_MASK;
    return delayed;
  }

  private advanceTransportPhasesAndSmoothParams(): void {
    const a = this.paramSmoothAlpha;
    this.smoothedRecordGain += a * (this.targetRecordGain - this.smoothedRecordGain);
    this.smoothedPlaybackGain += a * (this.targetPlaybackGain - this.smoothedPlaybackGain);
    this.smoothedNoiseNorm += a * (this.targetNoiseNorm - this.smoothedNoiseNorm);
    this.smoothedWowNorm += a * (this.targetWowNorm - this.smoothedWowNorm);

    if (this.smoothedWowNorm > 1e-6) {
      const twoPi = Math.PI * 2;
      this.wowPhase += this.wowPhaseInc;
      if (this.wowPhase >= twoPi) this.wowPhase -= twoPi;
      this.wowDriftPhase += this.wowDriftPhaseInc;
      if (this.wowDriftPhase >= twoPi) this.wowDriftPhase -= twoPi;
      this.flutterPhase += this.flutterPhaseInc;
      if (this.flutterPhase >= twoPi) this.flutterPhase -= twoPi;
      this.scrapePhase += this.scrapePhaseInc;
      if (this.scrapePhase >= twoPi) this.scrapePhase -= twoPi;
    }
  }

  private processMonoMachineChannel(ch: GelosoChannelState, sampleIn: number): number {
    // 1. Input Gain (Record Level) + 12AX7 Preamp Coupling, Triode Coloration & Miller Load
    let rec = ch.recCouplingHpf.processSample(sampleIn * this.smoothedRecordGain);
    rec = this.eval12AX7Triode(rec);
    rec = ch.recTubeMillerLpf.processSample(rec);

    // 2. Independent Record Equalization + Series Bias/R/P Winding Reactive Damping
    rec = ch.recEqLowShelf.processSample(rec);
    rec = ch.recEqHighShelf.processSample(rec);
    rec = ch.recEqPresencePeak.processSample(rec);
    rec = ch.biasWindingLpf.processSample(rec);

    // 3. 2x / 4x Linear-Phase Oversampled Magnetic Tape + 0.28 A Bias Core
    let tapeSig: number;
    if (this.activeOsFactor === 2) {
      const s1 = this.osScratch1;
      ch.osStage1.upsample(rec, s1, 0);
      s1[0] = this.evalTapeBiasCoreSample(ch, s1[0]);
      s1[1] = this.evalTapeBiasCoreSample(ch, s1[1]);
      tapeSig = ch.osStage1.downsample(s1[0], s1[1]);
    } else {
      const s1 = this.osScratch1;
      const s2 = this.osScratch2;
      ch.osStage1.upsample(rec, s1, 0);
      ch.osStage2.upsampleBlock(s1, 2, s2);
      s2[0] = this.evalTapeBiasCoreSample(ch, s2[0]);
      s2[1] = this.evalTapeBiasCoreSample(ch, s2[1]);
      s2[2] = this.evalTapeBiasCoreSample(ch, s2[2]);
      s2[3] = this.evalTapeBiasCoreSample(ch, s2[3]);
      ch.osStage2.downsampleBlock(s2, 2, s1);
      tapeSig = ch.osStage1.downsample(s1[0], s1[1]);
    }

    // Transparent post-core DC blocker
    const dcCore = tapeSig - ch.dcCorePrevIn + this.dcCoeff * ch.dcCorePrevOut;
    ch.dcCorePrevIn = tapeSig;
    ch.dcCorePrevOut = dcCore;
    tapeSig = dcCore;

    // 4. Add Tape / Electronics / Mains Noise Floor prior to Playback EQ & Transport
    tapeSig += this.generateNoiseFloor(ch, this.smoothedNoiseNorm);

    // 5. Mechanical Transport (4.75 cm/s Wow & Flutter)
    let repro = this.processTransportWowFlutter(ch, tapeSig, this.smoothedWowNorm);

    // 6. Combined R/P Head Geometry (Head Bump, Sub-Dip, Gap + Spacing Loss)
    repro = ch.headSubDip.processSample(repro);
    repro = ch.headBump.processSample(repro);
    repro = ch.headGapSpacingLpf.processSample(repro);

    // 7. Independent Playback De-Emphasis EQ + EL95 Class-A Stage + Output Transformer
    repro = ch.reproEqLowShelf.processSample(repro);
    repro = ch.reproEqHighShelf.processSample(repro);
    repro = ch.el95TransformerHpf.processSample(repro);
    repro = this.evalEl95OutputStage(repro);
    repro = ch.el95TransformerLpf.processSample(repro);

    // Post-EL95 DC blocker so single-ended even-harmonic asymmetry stays DC-free
    const dcOut = repro - ch.dcOutPrevIn + this.dcCoeff * ch.dcOutPrevOut;
    ch.dcOutPrevIn = repro;
    ch.dcOutPrevOut = dcOut;

    // 8. Playback Level trim & internal nominal calibration
    const out = dcOut * this.internalCalTrim * this.smoothedPlaybackGain;
    return Number.isFinite(out) ? out : sampleIn;
  }

  public process(inL: number, inR: number, dryRef: StereoSamplePair, wetOut: StereoSamplePair): void {
    this.advanceTransportPhasesAndSmoothParams();
    dryRef.left = this.getAlignedDry(this.chL, inL);
    dryRef.right = this.getAlignedDry(this.chR, inR);

    // Dual-mono identical architecture: no stereo crosstalk or artificial widening
    wetOut.left = this.processMonoMachineChannel(this.chL, inL);
    wetOut.right = this.processMonoMachineChannel(this.chR, inR);
  }

  public processMonoBlended(sample: number, mix: number, dryMix: number): number {
    this.advanceTransportPhasesAndSmoothParams();
    const alignedDry = this.getAlignedDry(this.chL, sample);
    const wet = this.processMonoMachineChannel(this.chL, sample);
    const out = alignedDry * dryMix + wet * mix;
    return Number.isFinite(out) ? out : sample;
  }
}
