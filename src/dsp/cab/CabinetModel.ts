import { BiquadFilter } from '../filters/BiquadFilter';

/**
 * Reusable Acoustic Cabinet Enclosure Component for C.A.S.E.
 * ==========================================================
 * Independent DSP cabinet simulator building block prepared for future universal
 * C.A.S.E. Cab Simulator integration.
 *
 * IMPORTANT EVIDENCE NOTE:
 * All alternate enclosures (1x8 open-back for Jensen P8R, 1x12 open-back for Celestion Blue,
 * 1x12 closed-back for Celestion G12M Greenback) and the reconstructed Geloso G-257 small plastic
 * chassis enclosure are **proposed C.A.S.E. design models** whose dimensions and internal air
 * volumes are chosen coherently with each driver's Vas/fs/diameter — NOT official manufacturer
 * cabinet measurements.
 */

export type CabinetEnclosureType = 'small-plastic-enclosure' | 'open-back' | 'closed-back';

export interface CabinetSpec {
  readonly id:
    | 'geloso-g257-plastic-chassis'
    | 'case-1x8-open-back'
    | 'case-1x12-open-back'
    | 'case-1x12-closed-back';
  readonly name: string;
  readonly enclosureType: CabinetEnclosureType;
  readonly dimensionsCm: { readonly width: number; readonly height: number; readonly depth: number };
  readonly internalVolumeLiters: number;
  readonly wallMaterial: string;
  // Acoustic coupling parameters passed to Speaker & applied in Cabinet filters
  readonly speakerFsShiftHz: number; // Sealed/small enclosure raises effective system resonance fc
  readonly speakerQDelta: number; // Sealed/small box increases Qtc damping/bump vs open baffle
  readonly efficiencyMult: number;
  // Acoustic enclosure transfer (baffle dipole notch, box cavity modes, cabinet absorption)
  readonly dipoleLowDipFreqHz: number;
  readonly dipoleLowDipGainDb: number;
  readonly boxMode1FreqHz: number;
  readonly boxMode1GainDb: number;
  readonly boxMode1Q: number;
  readonly boxMode2FreqHz: number;
  readonly boxMode2GainDb: number;
  readonly boxMode2Q: number;
  readonly baffleTiltFreqHz: number;
  readonly baffleTiltGainDb: number;
  readonly internalReflectionDelayMs: number;
  readonly internalReflectionMix: number;
  readonly evidenceBasis: string;
}

export const CABINET_PRESETS: Record<CabinetSpec['id'], CabinetSpec> = {
  'geloso-g257-plastic-chassis': {
    id: 'geloso-g257-plastic-chassis',
    name: 'Recinto Plástico Original G-257 (~5")',
    enclosureType: 'small-plastic-enclosure',
    dimensionsCm: { width: 24.5, height: 18.0, depth: 12.0 },
    internalVolumeLiters: 2.6,
    wallMaterial: 'Poliestireno / plástico rígido con ranuras acústicas',
    speakerFsShiftHz: 42, // Small 2.6 L box shifts ~155 Hz oval resonance up near ~197 Hz
    speakerQDelta: 0.45,
    efficiencyMult: 0.94,
    dipoleLowDipFreqHz: 115,
    dipoleLowDipGainDb: -3.2,
    boxMode1FreqHz: 520, // Small plastic chassis boxy nasal resonance
    boxMode1GainDb: 3.1,
    boxMode1Q: 1.75,
    boxMode2FreqHz: 1380,
    boxMode2GainDb: 1.8,
    boxMode2Q: 1.9,
    baffleTiltFreqHz: 2600,
    baffleTiltGainDb: -1.4,
    internalReflectionDelayMs: 0.72,
    internalReflectionMix: 0.14,
    evidenceBasis:
      'Modelo propuesto de C.A.S.E. reconstruido sobre las dimensiones compactas del gabinete plástico del Geloso G-257 (aproximación calibrable).',
  },
  'case-1x8-open-back': {
    id: 'case-1x8-open-back',
    name: 'Gabinete Propuesto 1×8 Open-Back (Pine)',
    enclosureType: 'open-back',
    dimensionsCm: { width: 34.0, height: 32.0, depth: 19.5 },
    internalVolumeLiters: 14.0,
    wallMaterial: 'Pino macizo ligero 15 mm (espalda semiabierta ~45%)',
    speakerFsShiftHz: 8, // Open-back yields minimal air-spring stiffness increase over free-air fs
    speakerQDelta: -0.1,
    efficiencyMult: 1.0,
    dipoleLowDipFreqHz: 215, // Open baffle dipole rear-wave partial cancellation region
    dipoleLowDipGainDb: -2.1,
    boxMode1FreqHz: 410,
    boxMode1GainDb: 1.5,
    boxMode1Q: 1.35,
    boxMode2FreqHz: 940,
    boxMode2GainDb: -1.2,
    boxMode2Q: 1.45,
    baffleTiltFreqHz: 1850,
    baffleTiltGainDb: 0.8,
    internalReflectionDelayMs: 1.15,
    internalReflectionMix: 0.09,
    evidenceBasis:
      'Configuración propuesta para C.A.S.E. (no especificación oficial de fabricante) dimensionada para Vas=10,3 L del Jensen P8R 4 Ω.',
  },
  'case-1x12-open-back': {
    id: 'case-1x12-open-back',
    name: 'Gabinete Propuesto 1×12 Open-Back',
    enclosureType: 'open-back',
    dimensionsCm: { width: 50.0, height: 44.0, depth: 24.5 },
    internalVolumeLiters: 38.0,
    wallMaterial: 'Multilaminado abedul/pino 18 mm (espalda abierta ~40%)',
    speakerFsShiftHz: 6, // Free-breathing 1x12 open-back stays close to 75 Hz fs
    speakerQDelta: -0.08,
    efficiencyMult: 1.02,
    dipoleLowDipFreqHz: 155, // Open-back rear dipole air cancellation notch
    dipoleLowDipGainDb: -2.3,
    boxMode1FreqHz: 285,
    boxMode1GainDb: 1.4,
    boxMode1Q: 1.25,
    boxMode2FreqHz: 780,
    boxMode2GainDb: -1.1,
    boxMode2Q: 1.3,
    baffleTiltFreqHz: 1500,
    baffleTiltGainDb: 0.7,
    internalReflectionDelayMs: 1.55,
    internalReflectionMix: 0.10,
    evidenceBasis:
      'Configuración propuesta para C.A.S.E. (no especificación oficial de fabricante) coherente con un 12" Alnico (Celestion Blue 8 Ω, fs=75 Hz).',
  },
  'case-1x12-closed-back': {
    id: 'case-1x12-closed-back',
    name: 'Gabinete Propuesto 1×12 Closed-Back',
    enclosureType: 'closed-back',
    dimensionsCm: { width: 54.0, height: 46.0, depth: 27.5 },
    internalVolumeLiters: 42.0,
    wallMaterial: 'Multilaminado abedul 18 mm sellado con refuerzo interno',
    speakerFsShiftHz: 24, // Acoustic suspension air spring raises fc from 75 Hz -> ~99 Hz with tight punch
    speakerQDelta: 0.36, // Controlled sealed Qtc thump around ~100 Hz
    efficiencyMult: 1.04,
    dipoleLowDipFreqHz: 165,
    dipoleLowDipGainDb: 0.6, // No rear-wave dipole cancellation in closed-back!
    boxMode1FreqHz: 235,
    boxMode1GainDb: 1.9,
    boxMode1Q: 1.4,
    boxMode2FreqHz: 640,
    boxMode2GainDb: -1.6,
    boxMode2Q: 1.35,
    baffleTiltFreqHz: 1400,
    baffleTiltGainDb: 0.4,
    internalReflectionDelayMs: 1.72,
    internalReflectionMix: 0.13,
    evidenceBasis:
      'Configuración propuesta para C.A.S.E. (no especificación oficial de fabricante) sellada de ~42 L coherente con Celestion G12M Greenback 8 Ω.',
  },
};

const CAB_RING_SIZE = 512;
const CAB_RING_MASK = CAB_RING_SIZE - 1;

interface CabinetChannelState {
  readonly dipoleFilter: BiquadFilter;
  readonly mode1Filter: BiquadFilter;
  readonly mode2Filter: BiquadFilter;
  readonly baffleTiltFilter: BiquadFilter;
  readonly reflectionBuf: Float32Array;
  reflectionWriteIdx: number;
  reflectionLp: number;
}

function createCabinetChannelState(sampleRate: number): CabinetChannelState {
  return {
    dipoleFilter: new BiquadFilter(sampleRate),
    mode1Filter: new BiquadFilter(sampleRate),
    mode2Filter: new BiquadFilter(sampleRate),
    baffleTiltFilter: new BiquadFilter(sampleRate),
    reflectionBuf: new Float32Array(CAB_RING_SIZE),
    reflectionWriteIdx: 0,
    reflectionLp: 0,
  };
}

export class CabinetDspComponent {
  public readonly sampleRate: number;
  private spec: CabinetSpec;
  private readonly chL: CabinetChannelState;
  private readonly chR: CabinetChannelState;
  private reflectionDelaySamples = 64;
  private reflectionLpAlpha = 0.25;

  constructor(sampleRate: number, initialId: CabinetSpec['id'] = 'case-1x12-open-back') {
    this.sampleRate = Math.max(8000, sampleRate);
    this.spec = CABINET_PRESETS[initialId];
    this.chL = createCabinetChannelState(this.sampleRate);
    this.chR = createCabinetChannelState(this.sampleRate);
    this.reflectionLpAlpha = 1.0 - Math.exp((-2 * Math.PI * 1900) / this.sampleRate);
    this.configure(initialId, true);
  }

  public getSpec(): CabinetSpec {
    return this.spec;
  }

  public configure(cabinetId: CabinetSpec['id'], immediate = false): void {
    const next = CABINET_PRESETS[cabinetId];
    const changed = next.id !== this.spec.id;
    this.spec = next;

    this.reflectionDelaySamples = Math.max(
      4,
      Math.min(CAB_RING_SIZE - 4, Math.round((next.internalReflectionDelayMs * 0.001) * this.sampleRate))
    );

    const nyq = this.sampleRate * 0.45;
    const apply = (ch: CabinetChannelState) => {
      const snap = immediate || changed;
      ch.dipoleFilter.setParameters('peaking', Math.min(nyq, next.dipoleLowDipFreqHz), 1.05, next.dipoleLowDipGainDb, snap);
      ch.mode1Filter.setParameters('peaking', Math.min(nyq, next.boxMode1FreqHz), next.boxMode1Q, next.boxMode1GainDb, snap);
      ch.mode2Filter.setParameters('peaking', Math.min(nyq, next.boxMode2FreqHz), next.boxMode2Q, next.boxMode2GainDb, snap);
      ch.baffleTiltFilter.setParameters('highshelf', Math.min(nyq, next.baffleTiltFreqHz), 0.70, next.baffleTiltGainDb, snap);
    };
    apply(this.chL);
    apply(this.chR);
  }

  public reset(): void {
    const resetCh = (ch: CabinetChannelState) => {
      ch.dipoleFilter.resetState();
      ch.mode1Filter.resetState();
      ch.mode2Filter.resetState();
      ch.baffleTiltFilter.resetState();
      ch.reflectionBuf.fill(0);
      ch.reflectionWriteIdx = 0;
      ch.reflectionLp = 0;
    };
    resetCh(this.chL);
    resetCh(this.chR);
  }

  private processChannel(ch: CabinetChannelState, xIn: number): number {
    let y = ch.dipoleFilter.processSample(xIn);
    y = ch.mode1Filter.processSample(y);
    y = ch.mode2Filter.processSample(y);
    y = ch.baffleTiltFilter.processSample(y);

    // Subtle damped internal back-wall / baffle standing-wave acoustic reflection
    const w = ch.reflectionWriteIdx;
    ch.reflectionBuf[w] = y;
    const r = (w - this.reflectionDelaySamples) & CAB_RING_MASK;
    const reflRaw = ch.reflectionBuf[r];
    ch.reflectionWriteIdx = (w + 1) & CAB_RING_MASK;

    ch.reflectionLp += this.reflectionLpAlpha * (reflRaw - ch.reflectionLp);
    const mix = this.spec.internalReflectionMix;
    const sign = this.spec.enclosureType === 'open-back' ? -1.0 : 1.0;
    return y * (1.0 - mix * 0.35) + ch.reflectionLp * mix * sign;
  }

  public processMono(sample: number): number {
    return this.processChannel(this.chL, sample);
  }

  public processStereo(inL: number, inR: number, out: { left: number; right: number }): void {
    out.left = this.processChannel(this.chL, inL);
    out.right = this.processChannel(this.chR, inR);
  }
}
