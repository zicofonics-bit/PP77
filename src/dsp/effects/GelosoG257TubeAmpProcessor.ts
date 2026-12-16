import {
  CABINET_PRESETS,
  CabinetDspComponent,
  CabinetSpec,
  MicrophoneDspComponent,
  SPEAKER_PRESETS,
  SpeakerDspComponent,
  SpeakerSpec,
} from '../cab';
import { BiquadFilter } from '../filters/BiquadFilter';
import { fastTanh } from '../filters/FastMath';
import { HalfBand2xStage, HB_COEFFS_S1_K12, HB_COEFFS_S2_K6 } from '../filters/HalfBandFir';
import { NOMINAL_0VU_INTERNAL } from '../preamps/TascamPreamp';
import { StereoSamplePair } from './ProcessorRegistry';

/**
 * GELOSO G-257 TUBE AMP MOD — Guitar Amplifier Conversion & Electroacoustic Load Simulation
 * ==========================================================================================
 * Historical & Technical Basis:
 *  - Geloso Bollettino Tecnico N.º 84 (1962), N.º 92 (1964), N.º 92-A: ECC83/12AX7 + EL95 (~2 W)
 *    + Output Transformer Geloso 257/2 (part 100/12694).
 *  - Documented Argentine/European "Champ Mod" conversion: preserves EL95 single-ended Class-A
 *    power stage and 257/2 (100/12694) output transformer while modifying the 12AX7 preamplifier
 *    with 0.022 µF coupling capacitors and Fender-style triode cathode bias (e.g., 1.5 kΩ / 25 µF).
 *  - Hardware Revision Note: 6AQ5 (EL90) is documented as a factory/service alternate output tube
 *    variant on certain chassis revisions, WITHOUT being instantiated as an independent amp model.
 *
 * Explicit Evidence Classification:
 *
 * [VERIFIED]
 * - Tube architecture for committed chassis: 12AX7/ECC83 dual-triode preamp + EL95 Class-A
 *   single-ended pentode (~2 W nominal) + Geloso 257/2 (100/12694) output transformer.
 * - 6AQ5 production/service alternate variant documented in historical literature (retained in
 *   documentation/metadata only, not turned into a separate amplifier).
 * - Champ Mod preamp changes: 0.022 µF interstage/output-grid coupling capacitors and modified
 *   12AX7 triode cathode biasing relative to stock Geloso G-257 preamp.
 * - Alternate speaker core datasheet benchmarks:
 *     * Jensen P8R (4 Ω): fs = 129 Hz, sensitivity = 94.1 dB @ 1W/1m, 25 W, Alnico, Vas = 10.3 L.
 *     * Celestion Blue (8 Ω): fs = 75 Hz, sensitivity = 100 dB @ 1W/1m, Re = 6.4 Ω, 15 W,
 *       75–5,000 Hz, Alnico.
 *     * Celestion G12M Greenback (8 Ω): fs = 75 Hz, sensitivity = 98 dB @ 1W/1m, Re = 6.7 Ω, 25 W,
 *       75–5,000 Hz, Ceramic.
 *
 * [APPROXIMATION]
 * - Provisional OT 257/2 (100/12694) secondary tap reference of ~3.2–4 Ω (3.6 Ω nominal default),
 *   primary inductance, leakage inductance, winding capacitance, and iron core B-H saturation
 *   (exposed via calibratable `GELOSO_257_2_OT_CALIBRATION` object; NOT final factory measurements).
 * - Stock G-257 ORIGINAL preamp component tolerances & feedback/tone contour vs Champ Mod triode
 *   operating curves.
 * - EL95 Class-A pentode plate loadline interaction, B+/screen sag envelope, and frequency-dependent
 *   source-to-load impedance coupling Z_spk(f).
 * - Geloso Original ~5" oval speaker (fs ~155 Hz, ~89.5 dB, ~3.6 Ω provisional ref) and small
 *   plastic chassis enclosure (~2.6 L).
 * - Proposed C.A.S.E. alternate cabinets (1x8 Open-Back 14 L, 1x12 Open-Back 38 L, 1x12 Closed-Back
 *   42 L): coherent design models scaled to each driver, NOT official manufacturer cabinet specs.
 * - LINE output virtual load (~3.6 Ω damped resistive/inductive dummy load) preserving preamp,
 *   EL95 power amp, and 257/2 OT without Speaker, Cabinet, or Microphone processing.
 *
 * [PENDING]
 * - LCR / impedance-analyzer sweep of an isolated original Geloso 257/2 (100/12694) transformer
 *   (turns ratio, primary Lp, leakage L_k, DCR, and saturation B-H curve).
 * - Physical Thiele-Small sweep of an intact Geloso ~5" oval speaker and original chassis voltages
 *   under load (12AX7 V1A/V1B + EL95 plate/screen).
 */

export type GelosoAmpEvidenceTag = 'VERIFIED' | 'APPROXIMATION' | 'PENDING';

export interface GelosoAmpEvidenceEntry {
  readonly subsystem: string;
  readonly summary: string;
  readonly status: GelosoAmpEvidenceTag;
  readonly notes: string;
}

export const GELOSO_AMP_MOD_EVIDENCE_TABLE: readonly GelosoAmpEvidenceEntry[] = [
  {
    subsystem: 'Arquitectura base G-257 (ECC83/12AX7 + EL95 + OT 257/2)',
    summary: 'Etapa de entrada/driver 12AX7, pentodo Clase A EL95 (~2 W) y transformador 257/2 (100/12694)',
    status: 'VERIFIED',
    notes: 'Boletines Geloso N.º 84 / 92 / 92-A. Variante 6AQ5 documentada sin crear amplificador aparte.',
  },
  {
    subsystem: 'Champ Mod (Preamp 12AX7)',
    summary: 'Capacitores de acoplamiento de 0,022 µF y re-polarización de cátodo en tríodos 12AX7',
    status: 'VERIFIED',
    notes: 'Conversión documentada para guitarra conservando etapa de potencia EL95 y transformador 257/2.',
  },
  {
    subsystem: 'Transformador Geloso 257/2 (100/12694) e impedancia 3,2–4 Ω',
    summary: 'Referencia provisional ~3,6 Ω, inductancia primaria/dispersión y lazo B-H calibrables',
    status: 'APPROXIMATION',
    notes: 'Sin hoja técnica LCR de fábrica disponible; parámetros expuestos para calibración y marcados PENDING.',
  },
  {
    subsystem: 'Parlantes alternativos (Jensen P8R 4Ω, Celestion Blue 8Ω, G12M Greenback 8Ω)',
    summary: 'fs, sensibilidad, Re, potencia e imán (Alnico/Cerámico) verificados; ruptura/compresión aproximadas',
    status: 'VERIFIED',
    notes: 'Specs base de fabricantes; curvas de ruptura de cono y compresión dinámica son modelos electroacústicos.',
  },
  {
    subsystem: 'Parlante original ~5" ovalado y gabinetes propuestos (1×8 OB, 1×12 OB, 1×12 CB)',
    summary: 'Recinto plástico G-257 y cajas C.A.S.E. dimensionadas según Vas/fs de cada parlante',
    status: 'APPROXIMATION',
    notes: 'Modelos propuestos de diseño para C.A.S.E., no especificaciones oficiales de fabricantes.',
  },
  {
    subsystem: 'Medición LCR/B-H de OT 257/2 y T/S del parlante ovalado original',
    summary: 'Requiere medición física en chasis original bajo carga real',
    status: 'PENDING',
    notes: 'Base abierta para calibración exacta futura sin alterar la topología DSP.',
  },
];

export const GELOSO_AMP_MOD_POWER_VARIANTS = {
  committedTube: 'EL95 (7-pin miniature single-ended Class-A power pentode, ~2 W)',
  documentedAlternateRevision:
    '6AQ5 / EL90 (documented alternate production/service output tube variant; retained as hardware documentation, not exposed as a separate amplifier)',
} as const;

/**
 * Calibratable electric/magnetic parameters for the Geloso 257/2 (100/12694) output transformer.
 * Treated explicitly as provisional calibration approximations until measured on an LCR/B-H bench.
 */
export interface GelosoOutputTransformerCalibration {
  readonly partCode: string;
  readonly provisionalSecondaryOhms: number; // 3.2-4 ohm provisional service ref (NOT definitive)
  readonly primaryInductanceH: number; // Approximate SE primary magnetizing inductance
  readonly leakageInductanceMh: number; // Approximate primary-secondary leakage inductance
  readonly windingCapacitancePf: number; // Inter-winding capacitive damping
  readonly coreFluxKneeFactor: number; // Magnetic core flux saturation sensitivity
  readonly hysteresisPinning: number; // Jiles-Atherton minor-loop pinning
  readonly hysteresisReversibility: number;
  readonly hysteresisAlpha: number;
  readonly eddyCutoffHz: number;
}

export const GELOSO_257_2_OT_CALIBRATION: Readonly<GelosoOutputTransformerCalibration> = {
  partCode: 'Geloso 257/2 (100/12694)',
  provisionalSecondaryOhms: 3.6, // Provisional 3.2–4 Ω reference center
  primaryInductanceH: 7.8,
  leakageInductanceMh: 24.0,
  windingCapacitancePf: 320.0,
  coreFluxKneeFactor: 1.0,
  hysteresisPinning: 0.42,
  hysteresisReversibility: 0.38,
  hysteresisAlpha: 0.14,
  eddyCutoffHz: 14500,
};

export type GelosoCircuitMode = 0 | 1; // 0 = G-257 ORIGINAL, 1 = CHAMP MOD
export type GelosoOutputSystemId = 0 | 1 | 2 | 3 | 4; // 0=Original, 1=Jensen P8R, 2=Celestion Blue, 3=Greenback, 4=LINE

export interface GelosoG257TubeAmpParams {
  circuit: number; // 0 = G-257 ORIGINAL, 1 = CHAMP MOD
  gain: number; // 0 .. 1
  tone: number; // 0 .. 1
  master: number; // 0 .. 1
  outputSystem: number; // 0..4
  outputLevelDb: number; // -18 .. +12 dB
}

export const DEFAULT_GELOSO_TUBE_AMP_PARAMS: Readonly<GelosoG257TubeAmpParams & { mix: number }> = {
  circuit: 1, // Champ Mod default (guitar conversion)
  gain: 0.55,
  tone: 0.55,
  master: 0.65,
  outputSystem: 2, // Speaker B: Celestion Blue 8 ohm 1x12 Open-Back
  outputLevelDb: 0.0,
  mix: 1.0,
};

interface OutputSystemMapping {
  readonly id: GelosoOutputSystemId;
  readonly label: string;
  readonly isLineOut: boolean;
  readonly speakerId: SpeakerSpec['id'] | null;
  readonly cabinetId: CabinetSpec['id'] | null;
}

export const GELOSO_OUTPUT_SYSTEMS: readonly OutputSystemMapping[] = [
  {
    id: 0,
    label: 'ORIGINAL (~5" Oval + Recinto Plástico G-257)',
    isLineOut: false,
    speakerId: 'geloso-original-5in',
    cabinetId: 'geloso-g257-plastic-chassis',
  },
  {
    id: 1,
    label: 'SPEAKER A — Jensen P8R (4 Ω · 1×8 Open-Back)',
    isLineOut: false,
    speakerId: 'jensen-p8r-4ohm',
    cabinetId: 'case-1x8-open-back',
  },
  {
    id: 2,
    label: 'SPEAKER B — Celestion Blue (8 Ω · 1×12 Open-Back)',
    isLineOut: false,
    speakerId: 'celestion-blue-8ohm',
    cabinetId: 'case-1x12-open-back',
  },
  {
    id: 3,
    label: 'SPEAKER C — Celestion G12M Greenback (8 Ω · 1×12 Closed-Back)',
    isLineOut: false,
    speakerId: 'celestion-g12m-8ohm',
    cabinetId: 'case-1x12-closed-back',
  },
  {
    id: 4,
    label: 'LINE (Preamp + EL95 + Trafo 257/2 sobre Carga Virtual)',
    isLineOut: true,
    speakerId: null,
    cabinetId: null,
  },
];

// 4x linear-phase halfband FIR oversampling (exact 33 samples latency at base sample rate)
export const GELOSO_AMP_OS_LATENCY_SAMPLES = 33;

const DRY_RING_SIZE = 128;
const DRY_RING_MASK = DRY_RING_SIZE - 1;

class AmpChannelState {
  // Stage 1: Preamp 12AX7 filters (circuit-dependent coupling, cathode shaping, tone taper)
  public readonly preInputHpf: BiquadFilter;
  public readonly preV1VoiceShelf: BiquadFilter;
  public readonly preInterstageCapHpf: BiquadFilter; // 0.022 µF Champ Mod vs stock Geloso
  public readonly preToneLpf: BiquadFilter;
  public readonly preGridCapHpf: BiquadFilter; // 0.022 µF EL95 grid coupling in Champ Mod

  // Stage 2 & 3: EL95 Power Amp & OT 257/2 Load Interaction filters (base rate post-OS / pre-OS)
  public readonly otPrimaryHpf: BiquadFilter; // Primary inductance LF rolloff coupled to R_load
  public readonly otLeakageLpf: BiquadFilter; // Winding leakage & capacitance HF rolloff coupled to R_load
  public readonly loadImpedanceResPeak: BiquadFilter; // Z_spk(f) electrical resonance interaction on OT secondary
  public readonly loadVoiceCoilRise: BiquadFilter; // Reactive jwLe load reflection interaction

  // 4x Oversampling cascade (covers V1A -> V1B -> EL95 -> OT 257/2 B-H core)
  public readonly osStage1 = new HalfBand2xStage(HB_COEFFS_S1_K12, 0, true);
  public readonly osStage2 = new HalfBand2xStage(HB_COEFFS_S2_K6, 0, true);

  // Nonlinear 4x-rate tube & OT magnetic states
  public v1aDcPrevIn = 0;
  public v1aDcPrevOut = 0;
  public v1bDcPrevIn = 0;
  public v1bDcPrevOut = 0;
  public bPlusSagEnv = 0;
  public otFluxPreX1 = 0;
  public otFluxPreY1 = 0;
  public otFluxPostX1 = 0;
  public otFluxPostY1 = 0;
  public otPrevH = 0;
  public otMagIrr = 0;
  public otMagTotal = 0;
  public otEddyState = 0;
  public otDcPrevIn = 0;
  public otDcPrevOut = 0;

  // PDC Dry Delay ring
  public readonly dryBuf = new Float32Array(DRY_RING_SIZE);
  public dryWriteIdx = 0;

  constructor(sampleRate: number) {
    this.preInputHpf = new BiquadFilter(sampleRate);
    this.preV1VoiceShelf = new BiquadFilter(sampleRate);
    this.preInterstageCapHpf = new BiquadFilter(sampleRate);
    this.preToneLpf = new BiquadFilter(sampleRate);
    this.preGridCapHpf = new BiquadFilter(sampleRate);
    this.otPrimaryHpf = new BiquadFilter(sampleRate);
    this.otLeakageLpf = new BiquadFilter(sampleRate);
    this.loadImpedanceResPeak = new BiquadFilter(sampleRate);
    this.loadVoiceCoilRise = new BiquadFilter(sampleRate);
  }

  public resetState(): void {
    this.preInputHpf.resetState();
    this.preV1VoiceShelf.resetState();
    this.preInterstageCapHpf.resetState();
    this.preToneLpf.resetState();
    this.preGridCapHpf.resetState();
    this.otPrimaryHpf.resetState();
    this.otLeakageLpf.resetState();
    this.loadImpedanceResPeak.resetState();
    this.loadVoiceCoilRise.resetState();

    this.osStage1.reset();
    this.osStage2.reset();

    this.v1aDcPrevIn = 0;
    this.v1aDcPrevOut = 0;
    this.v1bDcPrevIn = 0;
    this.v1bDcPrevOut = 0;
    this.bPlusSagEnv = 0;
    this.otFluxPreX1 = 0;
    this.otFluxPreY1 = 0;
    this.otFluxPostX1 = 0;
    this.otFluxPostY1 = 0;
    this.otPrevH = 0;
    this.otMagIrr = 0;
    this.otMagTotal = 0;
    this.otEddyState = 0;
    this.otDcPrevIn = 0;
    this.otDcPrevOut = 0;

    this.dryBuf.fill(0);
    this.dryWriteIdx = 0;
  }
}

export class GelosoG257TubeAmpDsp {
  public readonly sampleRate: number;
  private readonly otCal: Readonly<GelosoOutputTransformerCalibration>;

  private readonly chL: AmpChannelState;
  private readonly chR: AmpChannelState;

  // Independent reusable Cab Simulator components
  public readonly speaker: SpeakerDspComponent;
  public readonly cabinet: CabinetDspComponent;
  public readonly microphone: MicrophoneDspComponent;

  private circuitMode: GelosoCircuitMode = 1;
  private outputSystemId: GelosoOutputSystemId = 2;
  private isLineOut = false;

  // Target vs smoothed runtime controls
  private targetGainDrive = 1.0;
  private smoothedGainDrive = 1.0;
  private targetMasterDrive = 1.0;
  private smoothedMasterDrive = 1.0;
  private targetOutputGain = 1.0;
  private smoothedOutputGain = 1.0;
  private readonly paramSmoothAlpha: number;

  // 2x / 4x oversampled tube & OT constants
  private maxOversamplingFactor = 32;
  private activeOsFactor: 2 | 4 = 4;
  private osLatencySamples = GELOSO_AMP_OS_LATENCY_SAMPLES;
  private osRate: number;
  private readonly v1aInvRef: number;
  private readonly v1aScaleBack: number;
  private readonly v1bInvRef: number;
  private readonly v1bScaleBack: number;
  private readonly el95InvRef: number;
  private readonly el95ScaleBack: number;
  private readonly otInvRef: number;
  private readonly otScaleBack: number;

  private sagAttackAlpha = 0;
  private sagReleaseAlpha = 0;
  private osDcCoeff = 0;
  private otPreB0 = 1;
  private otPreB1 = 0;
  private otPreA1 = 0;
  private otPostB0 = 1;
  private otPostB1 = 0;
  private otPostA1 = 0;
  private otAlphaEddy = 0;

  // Load-coupled runtime state (EL95 + OT 257/2 <-> Speaker/Virtual Load)
  private loadPlateRatio = 1.0; // R_load / Z_ref_provisional
  private loadSagScale = 1.0;
  private loadTransferEfficiencyGain = 1.0;

  // Cached circuit-mode constants for 4x oversampled 12AX7 stages (avoid tanh/branch recomputation per sub-sample)
  private v1aBias = 0.14;
  private v1aTanhBias = Math.tanh(0.14);
  private v1aSech2 = 1.0 - Math.tanh(0.14) * Math.tanh(0.14);
  private v1bGainBoost = 1.28;
  private v1bBias = -0.11;
  private v1bTanhBias = Math.tanh(-0.11);
  private v1bSech2 = 1.0 - Math.tanh(-0.11) * Math.tanh(-0.11);

  // Scratch buffers for 4x OS
  private readonly osScratch1 = new Float64Array(2);
  private readonly osScratch2 = new Float64Array(4);
  private readonly cabScratchOut = { left: 0, right: 0 };

  constructor(
    sampleRate: number,
    otCalibration: Readonly<GelosoOutputTransformerCalibration> = GELOSO_257_2_OT_CALIBRATION
  ) {
    this.sampleRate = Math.max(8000, sampleRate);
    this.osRate = this.sampleRate * 4;
    this.otCal = otCalibration;

    this.chL = new AmpChannelState(this.sampleRate);
    this.chR = new AmpChannelState(this.sampleRate);

    this.speaker = new SpeakerDspComponent(this.sampleRate, 'celestion-blue-8ohm');
    this.cabinet = new CabinetDspComponent(this.sampleRate, 'case-1x12-open-back');
    this.microphone = new MicrophoneDspComponent(this.sampleRate, 'dynamic-57-close');

    this.paramSmoothAlpha = 1.0 - Math.exp(-1.0 / (0.015 * this.sampleRate));

    // Calibrated internal references around NOMINAL_0VU_INTERNAL = 0.1 (-20 dBFS)
    const v1aRef = NOMINAL_0VU_INTERNAL * 2.8;
    this.v1aInvRef = 1.0 / v1aRef;
    this.v1aScaleBack = v1aRef;

    const v1bRef = NOMINAL_0VU_INTERNAL * 2.4;
    this.v1bInvRef = 1.0 / v1bRef;
    this.v1bScaleBack = v1bRef;

    const el95Ref = NOMINAL_0VU_INTERNAL * 2.25;
    this.el95InvRef = 1.0 / el95Ref;
    this.el95ScaleBack = el95Ref;

    const otRef = NOMINAL_0VU_INTERNAL * 2.6 * this.otCal.coreFluxKneeFactor;
    this.otInvRef = 1.0 / otRef;
    this.otScaleBack = otRef;

    this.updateOversamplingCoefficients();
    this.configure(DEFAULT_GELOSO_TUBE_AMP_PARAMS, true);
  }

  private updateOversamplingCoefficients(): void {
    this.osRate = this.sampleRate * this.activeOsFactor;
    this.osLatencySamples = this.activeOsFactor === 2 ? 25 : GELOSO_AMP_OS_LATENCY_SAMPLES;

    // EL95 screen/B+ supply sag envelope time constants (~42 ms attack, ~155 ms release)
    this.sagAttackAlpha = 1.0 - Math.exp(-1.0 / (0.042 * this.osRate));
    this.sagReleaseAlpha = 1.0 - Math.exp(-1.0 / (0.155 * this.osRate));
    this.osDcCoeff = Math.exp((-2 * Math.PI * 9.0) / this.osRate);

    // OT 257/2 Faraday primary magnetizing flux emphasis below ~130 Hz (+5 dB low flux stress)
    const omegaZ = 2 * Math.PI * 145.0;
    const omegaP = 2 * Math.PI * 78.0;
    const kW = 2 * this.osRate;
    const a0Pre = kW + omegaP;
    this.otPreB0 = (kW + omegaZ) / a0Pre;
    this.otPreB1 = (-kW + omegaZ) / a0Pre;
    this.otPreA1 = (-kW + omegaP) / a0Pre;
    const a0Post = kW + omegaZ;
    this.otPostB0 = (kW + omegaP) / a0Post;
    this.otPostB1 = (-kW + omegaP) / a0Post;
    this.otPostA1 = (-kW + omegaZ) / a0Post;
    this.otAlphaEddy = Math.exp((-2 * Math.PI * this.otCal.eddyCutoffHz) / this.osRate);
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
    return this.osLatencySamples;
  }

  public getOutputTransformerCalibration(): Readonly<GelosoOutputTransformerCalibration> {
    return this.otCal;
  }

  public configure(params: Partial<GelosoG257TubeAmpParams>, immediate = false): void {
    const circuitNum = Number.isFinite(params.circuit) ? Math.round(params.circuit!) : DEFAULT_GELOSO_TUBE_AMP_PARAMS.circuit;
    const nextCircuit: GelosoCircuitMode = circuitNum <= 0 ? 0 : 1;
    const circuitChanged = nextCircuit !== this.circuitMode;
    this.circuitMode = nextCircuit;
    this.v1aBias = nextCircuit === 1 ? 0.14 : 0.22;
    this.v1aTanhBias = fastTanh(this.v1aBias);
    this.v1aSech2 = 1.0 - this.v1aTanhBias * this.v1aTanhBias;
    this.v1bGainBoost = nextCircuit === 1 ? 1.28 : 1.05;
    this.v1bBias = nextCircuit === 1 ? -0.11 : -0.18;
    this.v1bTanhBias = fastTanh(this.v1bBias);
    this.v1bSech2 = 1.0 - this.v1bTanhBias * this.v1bTanhBias;

    const gainNorm = Number.isFinite(params.gain)
      ? Math.max(0, Math.min(1, params.gain!))
      : DEFAULT_GELOSO_TUBE_AMP_PARAMS.gain;
    const toneNorm = Number.isFinite(params.tone)
      ? Math.max(0, Math.min(1, params.tone!))
      : DEFAULT_GELOSO_TUBE_AMP_PARAMS.tone;
    const masterNorm = Number.isFinite(params.master)
      ? Math.max(0, Math.min(1, params.master!))
      : DEFAULT_GELOSO_TUBE_AMP_PARAMS.master;

    const sysNum = Number.isFinite(params.outputSystem)
      ? Math.max(0, Math.min(4, Math.round(params.outputSystem!)))
      : DEFAULT_GELOSO_TUBE_AMP_PARAMS.outputSystem;
    const nextSysId = sysNum as GelosoOutputSystemId;
    const sysChanged = nextSysId !== this.outputSystemId;
    this.outputSystemId = nextSysId;

    const outDb = Number.isFinite(params.outputLevelDb)
      ? Math.max(-18, Math.min(12, params.outputLevelDb!))
      : DEFAULT_GELOSO_TUBE_AMP_PARAMS.outputLevelDb;

    // Preamp Gain maps exponentially (~ -6 dB clean to +22 dB hot 12AX7 overdrive)
    // Champ Mod pushes slightly hotter & tighter into V1B/EL95 drive
    const gainDb = -6.0 + gainNorm * (nextCircuit === 1 ? 26.5 : 23.0);
    this.targetGainDrive = Math.pow(10, gainDb / 20);

    // Master Volume controls drive from V1B into EL95 power tube (-14 dB clean to +14 dB full 2W crank)
    const masterDb = -14.0 + masterNorm * 28.0;
    this.targetMasterDrive = Math.pow(10, masterDb / 20);
    this.targetOutputGain = Math.pow(10, outDb / 20) * 0.85;

    if (immediate) {
      this.smoothedGainDrive = this.targetGainDrive;
      this.smoothedMasterDrive = this.targetMasterDrive;
      this.smoothedOutputGain = this.targetOutputGain;
    }

    const nyq = this.sampleRate * 0.45;
    const snapPreamp = immediate || circuitChanged;
    const snapLoad = immediate || sysChanged;

    // ─── 1. Preamp 12AX7 Circuit Voicing (G-257 ORIGINAL vs CHAMP MOD) ──────
    // G-257 ORIGINAL (0): stock Bollettino 84/92 playback/mic preamp (looser low-mid coupling, softer top)
    // CHAMP MOD (1): 0.022 µF coupling capacitors + 1.5kΩ/25µF Fender-style cathode rebiasing
    const inputHpfHz = nextCircuit === 1 ? 34.0 : 22.0; // Tighter guitar subsonic entry on Champ Mod
    const v1VoiceFreqHz = nextCircuit === 1 ? 1850.0 : 620.0;
    const v1VoiceDb = nextCircuit === 1 ? 2.4 : 1.8;
    const interstageCapHz = nextCircuit === 1 ? 32.0 : 14.0; // 0.022 uF interstage coupling cap pole
    const gridCapHz = nextCircuit === 1 ? 26.0 : 12.0; // 0.022 uF into EL95 grid leak
    const toneMinHz = nextCircuit === 1 ? 1900 : 1350;
    const toneMaxHz = nextCircuit === 1 ? 8200 : 5900;
    const toneCornerHz = Math.min(nyq, toneMinHz + Math.pow(toneNorm, 1.35) * (toneMaxHz - toneMinHz));

    // ─── 2. Output System + OT 257/2 Load Coupling ───────────────────────────
    const sysCfg = GELOSO_OUTPUT_SYSTEMS[nextSysId];
    this.isLineOut = sysCfg.isLineOut;

    let zNominalOhms = this.otCal.provisionalSecondaryOhms; // Virtual LINE load matches ~3.6 ohm ref
    let resPeakHz = 120;
    let resPeakDb = 0.0; // Flat virtual dummy load for LINE (no speaker mechanical Z peak)
    let resPeakQ = 1.0;
    let voiceCoilRiseHz = 4500;
    let voiceCoilRiseDb = 0.0;

    if (!sysCfg.isLineOut && sysCfg.speakerId && sysCfg.cabinetId) {
      const cabSpec = CABINET_PRESETS[sysCfg.cabinetId];
      const spkSpec = SPEAKER_PRESETS[sysCfg.speakerId];

      this.cabinet.configure(sysCfg.cabinetId, snapLoad);
      this.speaker.configure(
        sysCfg.speakerId,
        cabSpec.speakerFsShiftHz,
        cabSpec.speakerQDelta,
        cabSpec.efficiencyMult,
        snapLoad
      );
      this.microphone.configure('dynamic-57-close', 0.28, snapLoad);

      zNominalOhms = spkSpec.nominalImpedanceOhms;
      // Coupled mechanical resonance reflected onto the EL95/OT secondary via finite damping factor
      resPeakHz = Math.max(50, spkSpec.resonanceFsHz + cabSpec.speakerFsShiftHz);
      resPeakDb = Math.min(3.6, 0.85 * Math.log2(spkSpec.impedancePeakRatioAtFs) * 1.45);
      resPeakQ = spkSpec.magnetType === 'alnico' ? 1.55 : 1.25;
      voiceCoilRiseHz = 2800;
      voiceCoilRiseDb = Math.min(2.4, (spkSpec.voiceCoilInductanceMh / 0.35) * 1.15);
    }

    // Load ratio relative to provisional 3.2-4 ohm OT tap (e.g., 4 ohm -> ~1.11, 8 ohm -> ~2.22)
    this.loadPlateRatio = zNominalOhms / this.otCal.provisionalSecondaryOhms;
    // Higher reflected load impedance on an SE pentode reduces plate current swing (softens headroom/sag)
    this.loadSagScale = 1.0 / Math.sqrt(Math.max(0.6, this.loadPlateRatio));
    // Gentle transfer coupling compensation so mismatched 8 ohm isn't overly quiet while keeping mismatch feel
    this.loadTransferEfficiencyGain = 1.0 / Math.pow(Math.max(0.75, this.loadPlateRatio), 0.18);

    // OT 257/2 physical poles shift with connected secondary load:
    // Primary inductance HPF: f_L = R_load_reflected / (2 * pi * L_pri) -> rises proportionally with R_load
    // Leakage inductance LPF: f_H = R_load_reflected / (2 * pi * L_leak) -> shifts with load damping
    const otPrimaryHpfHz = Math.min(nyq, Math.max(28, 44.0 * Math.pow(this.loadPlateRatio, 0.72)));
    const otLeakageLpfHz = Math.min(nyq, Math.max(4800, 9600.0 * Math.pow(this.loadPlateRatio, 0.22)));

    const configureCh = (ch: AmpChannelState) => {
      ch.preInputHpf.setParameters('highpass', Math.min(nyq, inputHpfHz), 0.707, 0, snapPreamp);
      ch.preV1VoiceShelf.setParameters('highshelf', Math.min(nyq, v1VoiceFreqHz), 0.68, v1VoiceDb, snapPreamp);
      ch.preInterstageCapHpf.setParameters('highpass', Math.min(nyq, interstageCapHz), 0.707, 0, snapPreamp);
      ch.preToneLpf.setParameters('lowpass', toneCornerHz, 0.65, 0, immediate);
      ch.preGridCapHpf.setParameters('highpass', Math.min(nyq, gridCapHz), 0.707, 0, snapPreamp);

      ch.otPrimaryHpf.setParameters('highpass', otPrimaryHpfHz, 0.68, 0, snapLoad);
      ch.otLeakageLpf.setParameters('lowpass', otLeakageLpfHz, 0.65, 0, snapLoad);
      ch.loadImpedanceResPeak.setParameters('peaking', Math.min(nyq, resPeakHz), resPeakQ, resPeakDb, snapLoad);
      ch.loadVoiceCoilRise.setParameters('highshelf', Math.min(nyq, voiceCoilRiseHz), 0.72, voiceCoilRiseDb, snapLoad);
    };
    configureCh(this.chL);
    configureCh(this.chR);
  }

  public reset(): void {
    this.chL.resetState();
    this.chR.resetState();
    this.speaker.reset();
    this.cabinet.reset();
    this.microphone.reset();
    this.smoothedGainDrive = this.targetGainDrive;
    this.smoothedMasterDrive = this.targetMasterDrive;
    this.smoothedOutputGain = this.targetOutputGain;
  }

  /**
   * 4x Oversampled Analog Tube + OT Core:
   *   12AX7 V1A -> 12AX7 V1B -> EL95 Class-A Power Pentode (with B+ sag & load coupling)
   *   -> Geloso 257/2 (100/12694) Output Transformer B-H Hysteresis & Faraday Flux Core
   */
  private evalTubeAndTransformerSample(
    ch: AmpChannelState,
    v1aIn: number,
    masterDrive: number
  ): number {
    // ─── Stage A: 12AX7 V1A Triode (different bias asymmetry for Original vs Champ Mod) ───
    const v1aBias = this.v1aBias;
    const nA = v1aIn * this.v1aInvRef;
    const tBiasA = this.v1aTanhBias;
    const sech2A = this.v1aSech2;
    const v1aOut = (((fastTanh(nA + v1aBias) - tBiasA) / sech2A) * 0.92 + fastTanh(nA * 0.65) * 0.08 / 0.65) * this.v1aScaleBack;

    // 12AX7 V1A->V1B coupling DC restore (prevents bias drift before V1B grid)
    const dcA = v1aOut - ch.v1aDcPrevIn + this.osDcCoeff * ch.v1aDcPrevOut;
    ch.v1aDcPrevIn = v1aOut;
    ch.v1aDcPrevOut = dcA;

    // ─── Stage B: 12AX7 V1B Driver Triode ───
    const v1bGainBoost = this.v1bGainBoost;
    const v1bBias = this.v1bBias;
    const nB = dcA * v1bGainBoost * this.v1bInvRef;
    const tBiasB = this.v1bTanhBias;
    const sech2B = this.v1bSech2;
    // Soft grid conduction clipping on positive half-cycle
    const posGridLimitB = nB > 0 ? fastTanh(nB * 1.12) / 1.12 : nB;
    const v1bShaped = ((fastTanh(posGridLimitB + v1bBias) - tBiasB) / sech2B) * this.v1bScaleBack;

    const dcB = v1bShaped - ch.v1bDcPrevIn + this.osDcCoeff * ch.v1bDcPrevOut;
    ch.v1bDcPrevIn = v1bShaped;
    ch.v1bDcPrevOut = dcB;

    // ─── Stage C: EL95 Single-Ended Class-A Power Pentode (with B+ Sag & Load Coupling) ───
    const elGridIn = dcB * masterDrive;
    const absElNorm = Math.abs(elGridIn) * this.el95InvRef;
    const sAlpha = absElNorm > ch.bPlusSagEnv ? this.sagAttackAlpha : this.sagReleaseAlpha;
    ch.bPlusSagEnv += sAlpha * (absElNorm - ch.bPlusSagEnv);

    // B+ supply sag reduces headroom & shifts operating bias dynamically under heavy load
    const sagFactor = 1.0 / (1.0 + 0.22 * this.loadSagScale * Math.min(2.5, ch.bPlusSagEnv));
    // Higher load impedance (8 ohm vs 3.6 ohm tap) lowers effective current saturation threshold slightly
    const loadCurrentCompress = 1.0 + 0.14 * Math.max(0, this.loadPlateRatio - 1.0);
    const nEl = (elGridIn * this.el95InvRef * loadCurrentCompress) / Math.max(0.55, sagFactor);

    // Single-ended EL95 pentode bias shift + asymmetrical Class-A grid conduction & plate cutoff knee
    const elBiasShift = 0.18 + 0.08 * Math.min(1.5, ch.bPlusSagEnv);
    const tanhElShift = fastTanh(elBiasShift);
    const invSech2El = 1.0 / (1.0 - tanhElShift * tanhElShift);
    const elShaped =
      ((fastTanh(nEl * 0.92 + elBiasShift) - tanhElShift) * invSech2El) / 0.92;
    const elPlateOut = elShaped * sagFactor * this.el95ScaleBack;

    // ─── Stage D: Geloso 257/2 (100/12694) Output Transformer Core ───
    // Faraday low-frequency flux stress (low notes saturate small 257/2 laminations faster)
    const otFluxIn =
      this.otPreB0 * elPlateOut + this.otPreB1 * ch.otFluxPreX1 - this.otPreA1 * ch.otFluxPreY1;
    ch.otFluxPreX1 = elPlateOut;
    ch.otFluxPreY1 = otFluxIn;

    const hInst = otFluxIn * this.otInvRef;
    const dH = hInst - ch.otPrevH;
    const hEff = hInst + this.otCal.hysteresisAlpha * ch.otMagTotal;
    const mAn = fastTanh(hEff);
    const absDH = dH >= 0 ? dH : -dH;
    const dMAn = mAn - ch.otMagIrr;
    if (dH * dMAn > 0 && absDH > 1e-12) {
      const wIrr = absDH / (this.otCal.hysteresisPinning + absDH);
      ch.otMagIrr += dMAn * (wIrr * 1.1 < 1.0 ? wIrr * 1.1 : 1.0);
      if (ch.otMagIrr > 1.25) ch.otMagIrr = 1.25;
      else if (ch.otMagIrr < -1.25) ch.otMagIrr = -1.25;
    }
    ch.otMagTotal =
      (1.0 - this.otCal.hysteresisReversibility) * ch.otMagIrr +
      this.otCal.hysteresisReversibility * mAn;
    ch.otPrevH = hInst;

    const eddy = this.otAlphaEddy * ch.otEddyState + (1.0 - this.otAlphaEddy) * ch.otMagTotal;
    ch.otEddyState = eddy;

    // Symmetrical iron core saturation + laminated hysteresis difference
    const coreSaturated = fastTanh(hInst * 0.9) / 0.9;
    const hystDiff = (ch.otMagTotal - eddy) * 0.24;
    const hWeight = Math.sqrt(hInst * hInst + 1e-6);
    const otCore = (coreSaturated + hystDiff * (hWeight / (1.0 + hWeight))) * this.otScaleBack;

    // Reciprocal Faraday differentiation + OT DC blocker (transformer blocks DC!)
    const otDiff =
      this.otPostB0 * otCore + this.otPostB1 * ch.otFluxPostX1 - this.otPostA1 * ch.otFluxPostY1;
    ch.otFluxPostX1 = otCore;
    ch.otFluxPostY1 = otDiff;

    const dcOt = otDiff - ch.otDcPrevIn + this.osDcCoeff * ch.otDcPrevOut;
    ch.otDcPrevIn = otDiff;
    ch.otDcPrevOut = dcOt;
    return dcOt;
  }

  private advanceParameterSmoothers(): void {
    const a = this.paramSmoothAlpha;
    this.smoothedGainDrive += a * (this.targetGainDrive - this.smoothedGainDrive);
    this.smoothedMasterDrive += a * (this.targetMasterDrive - this.smoothedMasterDrive);
    this.smoothedOutputGain += a * (this.targetOutputGain - this.smoothedOutputGain);
  }

  private getAlignedDry(ch: AmpChannelState, dryIn: number): number {
    const buf = ch.dryBuf;
    const w = ch.dryWriteIdx;
    buf[w] = dryIn;
    const r = (w - this.osLatencySamples) & DRY_RING_MASK;
    const delayed = buf[r];
    ch.dryWriteIdx = (w + 1) & DRY_RING_MASK;
    return delayed;
  }

  private processAmpHeadChannel(ch: AmpChannelState, sampleIn: number): number {
    // 1. Preamp 12AX7 linear shaping (coupling caps, tone, voicing)
    let pre = ch.preInputHpf.processSample(sampleIn * this.smoothedGainDrive);
    pre = ch.preV1VoiceShelf.processSample(pre);
    pre = ch.preInterstageCapHpf.processSample(pre);
    pre = ch.preToneLpf.processSample(pre);
    pre = ch.preGridCapHpf.processSample(pre);

    // 2. 2x / 4x Linear-Phase Oversampled Tubes (12AX7 V1A/V1B + EL95) & OT 257/2 B-H Core
    const mDrive = this.smoothedMasterDrive;
    let otOut: number;
    if (this.activeOsFactor === 2) {
      const s1 = this.osScratch1;
      ch.osStage1.upsample(pre, s1, 0);
      s1[0] = this.evalTubeAndTransformerSample(ch, s1[0], mDrive);
      s1[1] = this.evalTubeAndTransformerSample(ch, s1[1], mDrive);
      otOut = ch.osStage1.downsample(s1[0], s1[1]);
    } else {
      const s1 = this.osScratch1;
      const s2 = this.osScratch2;
      ch.osStage1.upsample(pre, s1, 0);
      ch.osStage2.upsampleBlock(s1, 2, s2);
      s2[0] = this.evalTubeAndTransformerSample(ch, s2[0], mDrive);
      s2[1] = this.evalTubeAndTransformerSample(ch, s2[1], mDrive);
      s2[2] = this.evalTubeAndTransformerSample(ch, s2[2], mDrive);
      s2[3] = this.evalTubeAndTransformerSample(ch, s2[3], mDrive);
      ch.osStage2.downsampleBlock(s2, 2, s1);
      otOut = ch.osStage1.downsample(s1[0], s1[1]);
    }

    // 3. OT 257/2 Load-Dependent Frequency Bounds & Reactive Speaker Impedance Coupling
    otOut = ch.otPrimaryHpf.processSample(otOut);
    otOut = ch.otLeakageLpf.processSample(otOut);
    if (!this.isLineOut) {
      otOut = ch.loadImpedanceResPeak.processSample(otOut);
      otOut = ch.loadVoiceCoilRise.processSample(otOut);
    }

    return otOut * this.loadTransferEfficiencyGain;
  }

  public process(inL: number, inR: number, dryRef: StereoSamplePair, wetOut: StereoSamplePair): void {
    this.advanceParameterSmoothers();
    dryRef.left = this.getAlignedDry(this.chL, inL);
    dryRef.right = this.getAlignedDry(this.chR, inR);

    // Preamp -> Power Amp -> OT 257/2 (always active, including in LINE output!)
    const otL = this.processAmpHeadChannel(this.chL, inL);
    const otR = this.processAmpHeadChannel(this.chR, inR);

    if (this.isLineOut) {
      // LINE output: NO Speaker, NO Cabinet, NO Microphone
      wetOut.left = Number.isFinite(otL) ? otL * this.smoothedOutputGain : inL;
      wetOut.right = Number.isFinite(otR) ? otR * this.smoothedOutputGain : inR;
      return;
    }

    // Reusable Speaker -> Cabinet -> Microphone chain
    const tmp = this.cabScratchOut;
    this.speaker.processStereo(otL, otR, tmp);
    this.cabinet.processStereo(tmp.left, tmp.right, tmp);
    this.microphone.processStereo(tmp.left, tmp.right, tmp);

    const outL = tmp.left * this.smoothedOutputGain;
    const outR = tmp.right * this.smoothedOutputGain;
    wetOut.left = Number.isFinite(outL) ? outL : inL;
    wetOut.right = Number.isFinite(outR) ? outR : inR;
  }

  public processMonoBlended(sample: number, mix: number, dryMix: number): number {
    this.advanceParameterSmoothers();
    const alignedDry = this.getAlignedDry(this.chL, sample);

    let wet = this.processAmpHeadChannel(this.chL, sample);
    if (!this.isLineOut) {
      wet = this.speaker.processMono(wet);
      wet = this.cabinet.processMono(wet);
      wet = this.microphone.processMono(wet);
    }
    wet *= this.smoothedOutputGain;

    const out = alignedDry * dryMix + wet * mix;
    return Number.isFinite(out) ? out : sample;
  }
}
