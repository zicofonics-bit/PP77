import { BiquadFilter } from '../filters/BiquadFilter';
import { NOMINAL_0VU_INTERNAL } from '../preamps/TascamPreamp';

/**
 * Reusable Capture Microphone Component for C.A.S.E.
 * ====================================================
 * Independent DSP microphone module prepared for future universal C.A.S.E.
 * Cab Simulator architectures.
 *
 * Models transducer capsule response, close-mic proximity lift, off-axis air
 * damping, and gentle transformer/capsule saturation without hardcoding it into
 * the amplifier DSP itself.
 */

export interface MicrophoneSpec {
  readonly id: 'dynamic-57-close' | 'ribbon-vintage-room' | 'condenser-neutral';
  readonly name: string;
  readonly transducerType: 'moving-coil' | 'ribbon' | 'condenser';
  readonly proximityFreqHz: number;
  readonly proximityGainDb: number;
  readonly presenceFreqHz: number;
  readonly presenceGainDb: number;
  readonly presenceQ: number;
  readonly airLpfHz: number;
  readonly capsuleHeadroomNorm: number;
}

export const MICROPHONE_PRESETS: Record<MicrophoneSpec['id'], MicrophoneSpec> = {
  'dynamic-57-close': {
    id: 'dynamic-57-close',
    name: 'Dinámico Cardioide Cercano (Ref. SM57)',
    transducerType: 'moving-coil',
    proximityFreqHz: 145,
    proximityGainDb: 1.6,
    presenceFreqHz: 3300,
    presenceGainDb: 2.1,
    presenceQ: 0.95,
    airLpfHz: 9500,
    capsuleHeadroomNorm: 3.8,
  },
  'ribbon-vintage-room': {
    id: 'ribbon-vintage-room',
    name: 'Cinta Bidireccional Clásica (Ref. R121/Vintage)',
    transducerType: 'ribbon',
    proximityFreqHz: 115,
    proximityGainDb: 2.2,
    presenceFreqHz: 2400,
    presenceGainDb: -1.0,
    presenceQ: 0.75,
    airLpfHz: 7200,
    capsuleHeadroomNorm: 3.1,
  },
  'condenser-neutral': {
    id: 'condenser-neutral',
    name: 'Condensador Estudio Cercano (Ref. U47/87)',
    transducerType: 'condenser',
    proximityFreqHz: 120,
    proximityGainDb: 0.9,
    presenceFreqHz: 4200,
    presenceGainDb: 0.8,
    presenceQ: 0.8,
    airLpfHz: 13500,
    capsuleHeadroomNorm: 4.5,
  },
};

interface MicChannelState {
  readonly proximityShelf: BiquadFilter;
  readonly presencePeak: BiquadFilter;
  readonly airLpf: BiquadFilter;
}

export class MicrophoneDspComponent {
  public readonly sampleRate: number;
  private spec: MicrophoneSpec;
  private readonly chL: MicChannelState;
  private readonly chR: MicChannelState;

  constructor(sampleRate: number, initialId: MicrophoneSpec['id'] = 'dynamic-57-close') {
    this.sampleRate = Math.max(8000, sampleRate);
    this.spec = MICROPHONE_PRESETS[initialId];
    this.chL = {
      proximityShelf: new BiquadFilter(this.sampleRate),
      presencePeak: new BiquadFilter(this.sampleRate),
      airLpf: new BiquadFilter(this.sampleRate),
    };
    this.chR = {
      proximityShelf: new BiquadFilter(this.sampleRate),
      presencePeak: new BiquadFilter(this.sampleRate),
      airLpf: new BiquadFilter(this.sampleRate),
    };
    this.configure(initialId, 0.25, true);
  }

  public getSpec(): MicrophoneSpec {
    return this.spec;
  }

  /**
   * @param offAxis 0 = on-axis cap/cone center, 1 = off-axis edge (smoother HF & less bite)
   */
  public configure(micId: MicrophoneSpec['id'], offAxis = 0.25, immediate = false): void {
    const next = MICROPHONE_PRESETS[micId];
    const changed = next.id !== this.spec.id;
    this.spec = next;

    const axis = Math.max(0, Math.min(1, offAxis));
    const nyq = this.sampleRate * 0.45;
    const effPresenceGain = next.presenceGainDb * (1.0 - axis * 0.65);
    const effAirLpf = Math.min(nyq, next.airLpfHz * (1.0 - axis * 0.26));

    const apply = (ch: MicChannelState) => {
      const snap = immediate || changed;
      ch.proximityShelf.setParameters('lowshelf', Math.min(nyq, next.proximityFreqHz), 0.72, next.proximityGainDb, snap);
      ch.presencePeak.setParameters('peaking', Math.min(nyq, next.presenceFreqHz), next.presenceQ, effPresenceGain, snap);
      ch.airLpf.setParameters('lowpass', effAirLpf, 0.707, 0, snap);
    };
    apply(this.chL);
    apply(this.chR);
  }

  public reset(): void {
    const resetCh = (ch: MicChannelState) => {
      ch.proximityShelf.resetState();
      ch.presencePeak.resetState();
      ch.airLpf.resetState();
    };
    resetCh(this.chL);
    resetCh(this.chR);
  }

  private processChannel(ch: MicChannelState, xIn: number): number {
    let s = ch.proximityShelf.processSample(xIn);
    s = ch.presencePeak.processSample(s);
    // Gentle capsule/mic-transformer headroom knee
    const capRef = NOMINAL_0VU_INTERNAL * 2.5 * this.spec.capsuleHeadroomNorm;
    s = Math.tanh(s / capRef) * capRef;
    return ch.airLpf.processSample(s);
  }

  public processMono(sample: number): number {
    return this.processChannel(this.chL, sample);
  }

  public processStereo(inL: number, inR: number, out: { left: number; right: number }): void {
    out.left = this.processChannel(this.chL, inL);
    out.right = this.processChannel(this.chR, inR);
  }
}
