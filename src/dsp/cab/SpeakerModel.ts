import { BiquadFilter } from '../filters/BiquadFilter';
import { NOMINAL_0VU_INTERNAL } from '../preamps/TascamPreamp';

/**
 * Reusable Electroacoustic Speaker Component for C.A.S.E.
 * ========================================================
 * Designed as a standalone DSP & impedance-modeling module prepared for reuse
 * in future universal C.A.S.E. Cab Simulator architectures.
 *
 * Models physical speaker characteristics rather than static generic EQ:
 *  - Electrical impedance & Thiele-Small resonance (fs, nominal Z, Re, Qts, Vas, Le)
 *    for tube amplifier / output transformer load reflection
 *  - Magnet motor topology (Alnico magnetic flux compression & hysteresis vs Ceramic stiffness)
 *  - Mechanical suspension resonance & upper-mid cone breakup / voice-coil inductance rolloff
 *  - Level-dependent thermal / magnetic power compression & cone excursion nonlinearity
 *  - Sensitivity offset calibrated relative to a reference 96 dB @ 1W/1m driver
 */

export type SpeakerEvidenceTag = 'VERIFIED' | 'APPROXIMATION' | 'PENDING';

export type SpeakerMagnetType = 'alnico' | 'ceramic';

export interface SpeakerSpec {
  readonly id: 'geloso-original-5in' | 'jensen-p8r-4ohm' | 'celestion-blue-8ohm' | 'celestion-g12m-8ohm';
  readonly name: string;
  readonly manufacturer: string;
  readonly diameterLabel: string;
  readonly magnetType: SpeakerMagnetType;
  readonly nominalImpedanceOhms: number;
  readonly dcResistanceReOhms: number;
  readonly resonanceFsHz: number;
  readonly totalQts: number;
  readonly vasLiters: number;
  readonly sensitivityDb1W1m: number;
  readonly powerRatingWatts: number;
  readonly voiceCoilInductanceMh: number;
  // Electroacoustic voicing & breakup profile
  readonly subCutoffHz: number;
  readonly resonancePeakDb: number;
  readonly resonanceQ: number;
  readonly midBodyFreqHz: number;
  readonly midBodyGainDb: number;
  readonly midBodyQ: number;
  readonly breakupFreqHz: number;
  readonly breakupGainDb: number;
  readonly breakupQ: number;
  readonly upperRolloffHz: number;
  readonly upperRolloffQ: number;
  // Nonlinear magnet/cone dynamics
  readonly breakupDriveThreshNorm: number; // Relative to 0 VU power output
  readonly breakupAsymBias: number;
  readonly alnicoFluxCompressionDepth: number; // Dynamic sag/compression under sustained power
  readonly thermalCompressionDepth: number;
  readonly impedancePeakRatioAtFs: number; // Z_max(fs) / Re electrical peak ratio
  readonly evidenceNotes: string;
  readonly evidenceStatus: {
    readonly coreSpecs: SpeakerEvidenceTag;
    readonly electroacousticVoicing: SpeakerEvidenceTag;
  };
}

export const SPEAKER_PRESETS: Record<SpeakerSpec['id'], SpeakerSpec> = {
  'geloso-original-5in': {
    id: 'geloso-original-5in',
    name: 'Geloso Original ~5" Ovalado',
    manufacturer: 'Geloso (OEM época)',
    diameterLabel: '~5" Ovalado',
    magnetType: 'alnico',
    nominalImpedanceOhms: 3.6, // Provisional 3.2-4 ohm service reference
    dcResistanceReOhms: 3.1,
    resonanceFsHz: 155,
    totalQts: 1.85,
    vasLiters: 2.2,
    sensitivityDb1W1m: 89.5,
    powerRatingWatts: 3.0,
    voiceCoilInductanceMh: 0.24,
    subCutoffHz: 128,
    resonancePeakDb: 3.4,
    resonanceQ: 1.65,
    midBodyFreqHz: 920,
    midBodyGainDb: 2.2,
    midBodyQ: 0.85,
    breakupFreqHz: 3150,
    breakupGainDb: 3.8,
    breakupQ: 1.45,
    upperRolloffHz: 5100,
    upperRolloffQ: 0.82,
    breakupDriveThreshNorm: 0.52, // Light paper 3 W cone cries/saturates early
    breakupAsymBias: 0.14,
    alnicoFluxCompressionDepth: 0.16,
    thermalCompressionDepth: 0.12,
    impedancePeakRatioAtFs: 3.1,
    evidenceNotes:
      'Parlante ovalado ~5" (impedancia provisional 3,2–4 Ω, fs ~155 Hz y sensibilidad ~89,5 dB reconstruidas de especificaciones G-257 y geometría de época; pendientes de medición en unidad física).',
    evidenceStatus: {
      coreSpecs: 'APPROXIMATION',
      electroacousticVoicing: 'APPROXIMATION',
    },
  },
  'jensen-p8r-4ohm': {
    id: 'jensen-p8r-4ohm',
    name: 'Jensen P8R (4 Ω)',
    manufacturer: 'Jensen',
    diameterLabel: '8"',
    magnetType: 'alnico',
    nominalImpedanceOhms: 4.0, // VERIFIED
    dcResistanceReOhms: 3.3, // APPROXIMATION scaled from 8-ohm Re=6.6 ohm
    resonanceFsHz: 129, // VERIFIED (datasheet 4 ohm P8R)
    totalQts: 2.15, // APPROXIMATION anchored to 8-ohm 2.28 datasheet
    vasLiters: 10.3, // VERIFIED (datasheet)
    sensitivityDb1W1m: 94.1, // VERIFIED (datasheet 4 ohm P8R)
    powerRatingWatts: 25.0, // VERIFIED
    voiceCoilInductanceMh: 0.34,
    subCutoffHz: 96,
    resonancePeakDb: 2.8,
    resonanceQ: 1.45,
    midBodyFreqHz: 1180,
    midBodyGainDb: 1.4,
    midBodyQ: 0.82,
    breakupFreqHz: 3450,
    breakupGainDb: 3.1,
    breakupQ: 1.35,
    upperRolloffHz: 5800,
    upperRolloffQ: 0.78,
    breakupDriveThreshNorm: 0.82,
    breakupAsymBias: 0.10,
    alnicoFluxCompressionDepth: 0.18,
    thermalCompressionDepth: 0.08,
    impedancePeakRatioAtFs: 3.4,
    evidenceNotes:
      'Datos verificados Jensen P8R 4 Ω: fs=129 Hz, sensibilidad=94,1 dB @ 1W/1m, Vas=10,3 L, 25 W, imán Alnico. Curva exacta de ruptura de cono y compresión Alnico son aproximaciones calibradas.',
    evidenceStatus: {
      coreSpecs: 'VERIFIED',
      electroacousticVoicing: 'APPROXIMATION',
    },
  },
  'celestion-blue-8ohm': {
    id: 'celestion-blue-8ohm',
    name: 'Celestion Blue (8 Ω)',
    manufacturer: 'Celestion',
    diameterLabel: '12"',
    magnetType: 'alnico',
    nominalImpedanceOhms: 8.0, // VERIFIED
    dcResistanceReOhms: 6.4, // VERIFIED (Celestion datasheet)
    resonanceFsHz: 75, // VERIFIED (Celestion datasheet)
    totalQts: 1.05, // APPROXIMATION
    vasLiters: 52.0, // APPROXIMATION typical 12" vintage guitar paper
    sensitivityDb1W1m: 100.0, // VERIFIED (Celestion datasheet)
    powerRatingWatts: 15.0, // VERIFIED (Celestion datasheet)
    voiceCoilInductanceMh: 0.56,
    subCutoffHz: 68,
    resonancePeakDb: 2.1,
    resonanceQ: 1.15,
    midBodyFreqHz: 680,
    midBodyGainDb: -0.9,
    midBodyQ: 0.72,
    breakupFreqHz: 2750,
    breakupGainDb: 4.1, // Signature Alnico chime & upper-mid ring
    breakupQ: 1.42,
    upperRolloffHz: 4950, // Published range 75-5000 Hz
    upperRolloffQ: 0.88,
    breakupDriveThreshNorm: 0.72, // 15 W Alnico compresses musically & blooms early
    breakupAsymBias: 0.09,
    alnicoFluxCompressionDepth: 0.24, // Characteristic Alnico magnetic flux compression
    thermalCompressionDepth: 0.10,
    impedancePeakRatioAtFs: 4.2,
    evidenceNotes:
      'Datos verificados Celestion Blue 8 Ω: fs=75 Hz, sensibilidad=100 dB @ 1W/1m, Re=6,4 Ω, 15 W, rango 75–5.000 Hz, imán Alnico. Respuesta fina de ruptura y compresión de flujo son aproximaciones calibradas.',
    evidenceStatus: {
      coreSpecs: 'VERIFIED',
      electroacousticVoicing: 'APPROXIMATION',
    },
  },
  'celestion-g12m-8ohm': {
    id: 'celestion-g12m-8ohm',
    name: 'Celestion G12M Greenback (8 Ω)',
    manufacturer: 'Celestion',
    diameterLabel: '12"',
    magnetType: 'ceramic',
    nominalImpedanceOhms: 8.0, // VERIFIED
    dcResistanceReOhms: 6.7, // VERIFIED (Celestion datasheet)
    resonanceFsHz: 75, // VERIFIED (Celestion datasheet)
    totalQts: 0.92, // APPROXIMATION
    vasLiters: 48.0, // APPROXIMATION
    sensitivityDb1W1m: 98.0, // VERIFIED (Celestion datasheet)
    powerRatingWatts: 25.0, // VERIFIED (Celestion datasheet)
    voiceCoilInductanceMh: 0.62,
    subCutoffHz: 74,
    resonancePeakDb: 1.9,
    resonanceQ: 1.05,
    midBodyFreqHz: 1120,
    midBodyGainDb: 2.3, // Woody Greenback midrange focus
    midBodyQ: 0.92,
    breakupFreqHz: 2450,
    breakupGainDb: 2.6,
    breakupQ: 1.25,
    upperRolloffHz: 4750, // Published range 75-5000 Hz
    upperRolloffQ: 0.94,
    breakupDriveThreshNorm: 1.05, // Ceramic 25 W handles tighter punch before edge breakup
    breakupAsymBias: 0.055,
    alnicoFluxCompressionDepth: 0.06, // Ceramic magnet has far stiffer flux stability than Alnico
    thermalCompressionDepth: 0.09,
    impedancePeakRatioAtFs: 3.7,
    evidenceNotes:
      'Datos verificados Celestion G12M Greenback 8 Ω: fs=75 Hz, sensibilidad=98 dB @ 1W/1m, Re=6,7 Ω, 25 W, imán cerámico, rango 75–5.000 Hz. Dinámica de cono y breakup son aproximaciones calibradas.',
    evidenceStatus: {
      coreSpecs: 'VERIFIED',
      electroacousticVoicing: 'APPROXIMATION',
    },
  },
};

export interface SpeakerChannelState {
  readonly subHpf: BiquadFilter;
  readonly resPeak: BiquadFilter;
  readonly midBody: BiquadFilter;
  readonly breakupPeak: BiquadFilter;
  readonly coilInductanceLpf: BiquadFilter;
  readonly coneDispersionLpf: BiquadFilter;
  fluxCompEnv: number;
  thermalEnv: number;
  dcPrevIn: number;
  dcPrevOut: number;
}

function createSpeakerChannelState(sampleRate: number): SpeakerChannelState {
  return {
    subHpf: new BiquadFilter(sampleRate),
    resPeak: new BiquadFilter(sampleRate),
    midBody: new BiquadFilter(sampleRate),
    breakupPeak: new BiquadFilter(sampleRate),
    coilInductanceLpf: new BiquadFilter(sampleRate),
    coneDispersionLpf: new BiquadFilter(sampleRate),
    fluxCompEnv: 0,
    thermalEnv: 0,
    dcPrevIn: 0,
    dcPrevOut: 0,
  };
}

export class SpeakerDspComponent {
  public readonly sampleRate: number;
  private spec: SpeakerSpec;
  private readonly chL: SpeakerChannelState;
  private readonly chR: SpeakerChannelState;

  // Sensitivity gain scaled gently (~35% slope of real SPL delta so switching 89 dB <-> 100 dB
  // conveys authentic loudness hierarchy without blowing up DAW mix levels)
  private sensitivityGain = 1.0;
  private effectiveResonanceHz = 129;
  private effectiveResonancePeakDb = 2.8;
  private effectiveResonanceQ = 1.45;
  private fluxEnvAttackAlpha = 0;
  private fluxEnvReleaseAlpha = 0;
  private thermalEnvAlpha = 0;
  private dcCoeff = 0;
  private fluxAbsDenom = NOMINAL_0VU_INTERNAL * 2.2;
  private breakupRef = NOMINAL_0VU_INTERNAL * 3.1;
  private breakupAsym = 0.09;
  private breakupTanhAsym = Math.tanh(0.09);
  private breakupInvSech2 = 1.0 / (1.0 - Math.tanh(0.09) * Math.tanh(0.09));

  constructor(sampleRate: number, initialId: SpeakerSpec['id'] = 'celestion-blue-8ohm') {
    this.sampleRate = Math.max(8000, sampleRate);
    this.spec = SPEAKER_PRESETS[initialId];
    this.chL = createSpeakerChannelState(this.sampleRate);
    this.chR = createSpeakerChannelState(this.sampleRate);

    this.fluxEnvAttackAlpha = 1.0 - Math.exp(-1.0 / (0.012 * this.sampleRate));
    this.fluxEnvReleaseAlpha = 1.0 - Math.exp(-1.0 / (0.085 * this.sampleRate));
    this.thermalEnvAlpha = 1.0 - Math.exp(-1.0 / (0.35 * this.sampleRate));
    this.dcCoeff = Math.exp((-2 * Math.PI * 10.0) / this.sampleRate);

    this.configure(initialId, 0, 0, 1.0, true);
  }

  public getSpec(): SpeakerSpec {
    return this.spec;
  }

  public configure(
    speakerId: SpeakerSpec['id'],
    enclosureFsShiftHz = 0,
    enclosureQDelta = 0,
    enclosureEfficiencyMult = 1.0,
    immediate = false
  ): void {
    const nextSpec = SPEAKER_PRESETS[speakerId];
    const changed = nextSpec.id !== this.spec.id;
    this.spec = nextSpec;

    // Reference sensitivity ~96 dB = unity; compress extreme SPL swings (~0.32 weight) for usable studio level
    const relSensDb = (nextSpec.sensitivityDb1W1m - 96.0) * 0.32;
    this.sensitivityGain = Math.pow(10, relSensDb / 20) * enclosureEfficiencyMult;

    this.effectiveResonanceHz = Math.max(45, nextSpec.resonanceFsHz + enclosureFsShiftHz);
    this.effectiveResonancePeakDb = Math.max(0.5, nextSpec.resonancePeakDb + enclosureQDelta * 2.4);
    this.effectiveResonanceQ = Math.max(0.65, nextSpec.resonanceQ + enclosureQDelta * 0.55);

    this.fluxAbsDenom = NOMINAL_0VU_INTERNAL * 2.2 * nextSpec.breakupDriveThreshNorm;
    this.breakupRef = NOMINAL_0VU_INTERNAL * 3.1 * nextSpec.breakupDriveThreshNorm;
    this.breakupAsym = nextSpec.breakupAsymBias;
    this.breakupTanhAsym = Math.tanh(this.breakupAsym);
    this.breakupInvSech2 = 1.0 / (1.0 - this.breakupTanhAsym * this.breakupTanhAsym);

    const nyq = this.sampleRate * 0.45;
    const applyTo = (ch: SpeakerChannelState) => {
      const snap = immediate || changed;
      ch.subHpf.setParameters('highpass', Math.min(nyq, Math.max(35, nextSpec.subCutoffHz + enclosureFsShiftHz * 0.55)), 0.74, 0, snap);
      ch.resPeak.setParameters('peaking', Math.min(nyq, this.effectiveResonanceHz), this.effectiveResonanceQ, this.effectiveResonancePeakDb, snap);
      ch.midBody.setParameters('peaking', Math.min(nyq, nextSpec.midBodyFreqHz), nextSpec.midBodyQ, nextSpec.midBodyGainDb, snap);
      ch.breakupPeak.setParameters('peaking', Math.min(nyq, nextSpec.breakupFreqHz), nextSpec.breakupQ, nextSpec.breakupGainDb, snap);
      ch.coilInductanceLpf.setParameters('lowpass', Math.min(nyq, nextSpec.upperRolloffHz), nextSpec.upperRolloffQ, 0, snap);
      ch.coneDispersionLpf.setParameters('lowpass', Math.min(nyq, nextSpec.upperRolloffHz * 1.15), 0.76, 0, snap);
    };
    applyTo(this.chL);
    applyTo(this.chR);
  }

  public reset(): void {
    const resetCh = (ch: SpeakerChannelState) => {
      ch.subHpf.resetState();
      ch.resPeak.resetState();
      ch.midBody.resetState();
      ch.breakupPeak.resetState();
      ch.coilInductanceLpf.resetState();
      ch.coneDispersionLpf.resetState();
      ch.fluxCompEnv = 0;
      ch.thermalEnv = 0;
      ch.dcPrevIn = 0;
      ch.dcPrevOut = 0;
    };
    resetCh(this.chL);
    resetCh(this.chR);
  }

  private processChannel(ch: SpeakerChannelState, xIn: number): number {
    // 1. Acoustic excursion HPF + Enclosure-coupled fs resonance + mid voicing
    let s = ch.subHpf.processSample(xIn);
    s = ch.resPeak.processSample(s);
    s = ch.midBody.processSample(s);

    // 2. Magnet flux & thermal voice-coil power compression
    const absNorm = Math.abs(s) / this.fluxAbsDenom;
    const fAlpha = absNorm > ch.fluxCompEnv ? this.fluxEnvAttackAlpha : this.fluxEnvReleaseAlpha;
    ch.fluxCompEnv += fAlpha * (absNorm - ch.fluxCompEnv);
    ch.thermalEnv += this.thermalEnvAlpha * (absNorm - ch.thermalEnv);

    const fluxCompGain = 1.0 / (1.0 + this.spec.alnicoFluxCompressionDepth * Math.min(2.5, ch.fluxCompEnv));
    const thermalGain = 1.0 / (1.0 + this.spec.thermalCompressionDepth * Math.min(2.5, ch.thermalEnv));
    s *= fluxCompGain * thermalGain;

    // 3. Cone breakup emphasis & progressive asymmetric paper breakup saturation
    const postBreakupPre = ch.breakupPeak.processSample(s);
    const breakupRef = this.breakupRef;
    const norm = postBreakupPre / breakupRef;
    const asym = this.breakupAsym;
    const tanhAsym = this.breakupTanhAsym;
    const invSech2 = this.breakupInvSech2;
    const coneOut = ((Math.tanh(norm + asym) - tanhAsym) * invSech2) * breakupRef;

    // 4. Voice-coil inductance & cone acoustic dispersion upper rolloff + DC safeguard
    let rolled = ch.coilInductanceLpf.processSample(coneOut);
    rolled = ch.coneDispersionLpf.processSample(rolled);
    const dcOut = rolled - ch.dcPrevIn + this.dcCoeff * ch.dcPrevOut;
    ch.dcPrevIn = rolled;
    ch.dcPrevOut = dcOut;

    return dcOut * this.sensitivityGain;
  }

  public processMono(sample: number): number {
    return this.processChannel(this.chL, sample);
  }

  public processStereo(inL: number, inR: number, out: { left: number; right: number }): void {
    out.left = this.processChannel(this.chL, inL);
    out.right = this.processChannel(this.chR, inR);
  }
}
