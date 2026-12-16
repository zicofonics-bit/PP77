import { PROJECT_SAMPLE_RATE } from '../../audio/AudioStandard';
import { NOMINAL_0VU_INTERNAL } from '../../dsp/preamps/TascamPreamp';
import type {
  Xa5500RhythmPreset,
  Xa5500RhythmState,
} from './Clarion5500Types';

interface PresetPatternDef {
  readonly stepsPerBar: 12 | 16;
  readonly subdivisionsPerBeat: 4 | 3; // 4 = semicorcheas, 3 = tresillos (swing / waltz)
  readonly kick: readonly number[];
  readonly snare: readonly number[];
  readonly hihat: readonly number[];
  readonly cymbal: readonly number[];
  readonly percussion: readonly number[];
}

/**
 * Los 8 ritmos analógicos fijos preestablecidos del Clarion XA-5500 (1983).
 * No son programables (la programación se añadió recién en el XA-5600 de 1984).
 */
export const XA5500_FIXED_RHYTHM_PRESETS: Readonly<Record<Xa5500RhythmPreset, PresetPatternDef>> = {
  beguine: {
    stepsPerBar: 16,
    subdivisionsPerBeat: 4,
    kick:       [1, 0, 0, 1, 0, 0, 1, 0, 1, 0, 0, 1, 0, 0, 1, 0],
    snare:      [0, 0, 1, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 1, 0, 0],
    hihat:      [1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0],
    cymbal:     [1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    percussion: [1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 1, 0],
  },
  'bossa-nova': {
    stepsPerBar: 16,
    subdivisionsPerBeat: 4,
    kick:       [1, 0, 0, 1, 1, 0, 0, 1, 1, 0, 0, 1, 1, 0, 0, 1],
    snare:      [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    hihat:      [1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0],
    cymbal:     [1, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0],
    percussion: [1, 0, 0, 1, 0, 0, 1, 0, 0, 0, 1, 0, 1, 0, 0, 0], // Clave Bossa clásica
  },
  'bossa-rock': {
    stepsPerBar: 16,
    subdivisionsPerBeat: 4,
    kick:       [1, 0, 0, 1, 0, 0, 0, 0, 1, 0, 1, 0, 0, 0, 0, 0],
    snare:      [0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0],
    hihat:      [1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0],
    cymbal:     [1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    percussion: [1, 0, 0, 1, 0, 0, 1, 0, 0, 0, 1, 0, 1, 0, 0, 1],
  },
  rock: {
    stepsPerBar: 16,
    subdivisionsPerBeat: 4,
    kick:       [1, 0, 0, 0, 0, 0, 0, 1, 1, 0, 1, 0, 0, 0, 0, 0],
    snare:      [0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0],
    hihat:      [1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0],
    cymbal:     [1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    percussion: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0],
  },
  swing: {
    stepsPerBar: 12,
    subdivisionsPerBeat: 3, // 4 beats x 3 tresillos
    kick:       [1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0],
    snare:      [0, 0, 0, 1, 0, 1, 0, 0, 0, 1, 0, 1],
    hihat:      [0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0, 0], // Hit en 2 y 4
    cymbal:     [1, 0, 0, 1, 0, 1, 1, 0, 0, 1, 0, 1], // Ride swing clásico
    percussion: [0, 0, 1, 0, 0, 0, 0, 0, 1, 0, 0, 0],
  },
  march: {
    stepsPerBar: 16,
    subdivisionsPerBeat: 4,
    kick:       [1, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0],
    snare:      [1, 0, 1, 1, 1, 0, 1, 1, 1, 0, 1, 1, 1, 0, 1, 0],
    hihat:      [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    cymbal:     [1, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0],
    percussion: [0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0],
  },
  'waltz-rock': {
    stepsPerBar: 12,
    subdivisionsPerBeat: 4, // 3/4 en semicorcheas (3 beats x 4)
    kick:       [1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0],
    snare:      [0, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0],
    hihat:      [1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0],
    cymbal:     [1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    percussion: [0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 1, 0],
  },
  waltz: {
    stepsPerBar: 12,
    subdivisionsPerBeat: 4, // 3/4 tradicional
    kick:       [1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    snare:      [0, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0],
    hihat:      [0, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0],
    cymbal:     [1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    percussion: [0, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0],
  },
};

export const XA5500_RHYTHM_PRESET_LABELS: Readonly<Record<Xa5500RhythmPreset, string>> = {
  beguine: 'Beguine',
  'bossa-nova': 'Bossa Nova',
  'bossa-rock': 'Bossa-Rock',
  rock: 'Rock',
  swing: 'Swing',
  march: 'March',
  'waltz-rock': 'Waltz-Rock',
  waltz: 'Waltz',
};

/**
 * Unidad analógica de ritmos preestablecidos del Clarion XA-5500 (1983).
 * Síntesis percusiva analógica en tiempo real (Kick, Snare, Hi-Hat, Cymbal, Percussion)
 * con 8 patrones fijos de fábrica, Start/Stop (+ footswitch), Tempo (50–210 BPM), Level
 * y LED de acento de primer tiempo de compás (`isDownbeatBarLedLit()`).
 *
 * Cero asignaciones de memoria dentro de `processSample()`.
 */
export class ClarionXa5500RhythmUnit {
  public readonly sampleRate: number;

  private preset: Xa5500RhythmPreset = 'rock';
  private running = false;
  private tempoBpm = 112;
  private level = 0.45;
  private swKick = true;
  private swSnare = true;
  private swHihat = true;
  private swCymbal = true;
  private swPerc = true;

  private currentStep = 0;
  private samplesUntilNextStep = 0;
  private downbeatHoldSamples = 0;

  // Voice synthesis states
  private kickEnv = 0;
  private kickPhase = 0;
  private snareEnv = 0;
  private snareNoiseEnv = 0;
  private snarePhase = 0;
  private hihatEnv = 0;
  private cymbalEnv = 0;
  private percEnv = 0;
  private percPhase = 0;
  private hatPhase1 = 0;
  private hatPhase2 = 0;
  private hatPhase3 = 0;
  private hatHpPrevIn = 0;
  private hatHpPrevOut = 0;
  private prng = 0x19835500;

  constructor(sampleRate: number = PROJECT_SAMPLE_RATE) {
    this.sampleRate = sampleRate;
  }

  private nextNoise(): number {
    this.prng = (Math.imul(1664525, this.prng) + 1013904223) >>> 0;
    return (this.prng / 4294967296) * 2 - 1;
  }

  public reset(): void {
    this.currentStep = 0;
    this.samplesUntilNextStep = 0;
    this.downbeatHoldSamples = 0;
    this.kickEnv = 0;
    this.snareEnv = 0;
    this.snareNoiseEnv = 0;
    this.hihatEnv = 0;
    this.cymbalEnv = 0;
    this.percEnv = 0;
  }

  public applyState(state: Xa5500RhythmState): void {
    const wasRunning = this.running;
    this.preset = state.preset;
    this.running = Boolean(state.running);
    this.tempoBpm = Math.max(50, Math.min(210, Number.isFinite(state.tempoBpm) ? state.tempoBpm : 112));
    this.level = Math.max(0, Math.min(1, Number.isFinite(state.level) ? state.level : 0.45));
    this.swKick = state.instrumentSwitches.kick !== false;
    this.swSnare = state.instrumentSwitches.snare !== false;
    this.swHihat = state.instrumentSwitches.hihat !== false;
    this.swCymbal = state.instrumentSwitches.cymbal !== false;
    this.swPerc = state.instrumentSwitches.percussion !== false;

    if (!wasRunning && this.running) {
      this.currentStep = 0;
      this.samplesUntilNextStep = 0; // Disparar inmediatamente en el primer tiempo
    }
    if (!this.running) {
      this.downbeatHoldSamples = 0;
    }
  }

  public isRunning(): boolean {
    return this.running;
  }

  public getCurrentStep(): number {
    return this.currentStep;
  }

  public isDownbeatBarLedLit(): boolean {
    return this.running && this.downbeatHoldSamples > 0;
  }

  public isSettled(): boolean {
    return (
      !this.running &&
      this.kickEnv < 1e-4 &&
      this.snareEnv < 1e-4 &&
      this.snareNoiseEnv < 1e-4 &&
      this.hihatEnv < 1e-4 &&
      this.cymbalEnv < 1e-4 &&
      this.percEnv < 1e-4
    );
  }

  private triggerStep(stepIdx: number): void {
    const pat = XA5500_FIXED_RHYTHM_PRESETS[this.preset];
    if (stepIdx === 0) {
      this.downbeatHoldSamples = Math.round(this.sampleRate * 0.085);
    }
    if (this.swKick && pat.kick[stepIdx]) {
      this.kickEnv = 1.0;
      this.kickPhase = 0;
    }
    if (this.swSnare && pat.snare[stepIdx]) {
      this.snareEnv = 1.0;
      this.snareNoiseEnv = 1.0;
      this.snarePhase = 0;
    }
    if (this.swHihat && pat.hihat[stepIdx]) {
      this.hihatEnv = 1.0;
    }
    if (this.swCymbal && pat.cymbal[stepIdx]) {
      this.cymbalEnv = 1.0;
    }
    if (this.swPerc && pat.percussion[stepIdx]) {
      this.percEnv = 1.0;
      this.percPhase = 0;
    }
  }

  public processSample(): number {
    if (!this.running) {
      // Permitir cola natural de decaimiento incluso tras Stop
      if (
        this.kickEnv < 1e-4 &&
        this.snareEnv < 1e-4 &&
        this.snareNoiseEnv < 1e-4 &&
        this.hihatEnv < 1e-4 &&
        this.cymbalEnv < 1e-4 &&
        this.percEnv < 1e-4
      ) {
        return 0;
      }
    } else {
      const pat = XA5500_FIXED_RHYTHM_PRESETS[this.preset];
      if (this.samplesUntilNextStep <= 0) {
        this.triggerStep(this.currentStep);
        const stepSec = 60 / (this.tempoBpm * pat.subdivisionsPerBeat);
        this.samplesUntilNextStep += stepSec * this.sampleRate;
        this.currentStep = (this.currentStep + 1) % pat.stepsPerBar;
      }
      this.samplesUntilNextStep -= 1;
      if (this.downbeatHoldSamples > 0) {
        this.downbeatHoldSamples -= 1;
      }
    }

    const sr = this.sampleRate;
    let sum = 0;

    // 1. Kick analógico (senoide con barrido 145 Hz -> 48 Hz)
    if (this.kickEnv > 1e-4) {
      const kFreq = 48 + 97 * this.kickEnv * this.kickEnv;
      this.kickPhase += (2 * Math.PI * kFreq) / sr;
      if (this.kickPhase > 2 * Math.PI) this.kickPhase -= 2 * Math.PI;
      sum += Math.sin(this.kickPhase) * this.kickEnv * 0.95;
      this.kickEnv *= 1 - 14 / sr;
    }

    // 2. Snare analógico (cuerpo 185 Hz + ruido filtrado)
    const noise = this.nextNoise();
    if (this.snareEnv > 1e-4 || this.snareNoiseEnv > 1e-4) {
      this.snarePhase += (2 * Math.PI * 185) / sr;
      if (this.snarePhase > 2 * Math.PI) this.snarePhase -= 2 * Math.PI;
      const body = Math.sin(this.snarePhase) * this.snareEnv * 0.45;
      const snap = noise * this.snareNoiseEnv * 0.55;
      sum += body + snap;
      this.snareEnv *= 1 - 24 / sr;
      this.snareNoiseEnv *= 1 - 18 / sr;
    }

    // 3 & 4. Hi-Hat & Cymbal metálicos analógicos (osciladores cuadrados inarmónicos + ruido HPF)
    if (this.hihatEnv > 1e-4 || this.cymbalEnv > 1e-4) {
      this.hatPhase1 += (2 * Math.PI * 3180) / sr;
      this.hatPhase2 += (2 * Math.PI * 4620) / sr;
      this.hatPhase3 += (2 * Math.PI * 6910) / sr;
      if (this.hatPhase1 > 2 * Math.PI) this.hatPhase1 -= 2 * Math.PI;
      if (this.hatPhase2 > 2 * Math.PI) this.hatPhase2 -= 2 * Math.PI;
      if (this.hatPhase3 > 2 * Math.PI) this.hatPhase3 -= 2 * Math.PI;

      const metallic =
        ((this.hatPhase1 < Math.PI ? 1 : -1) +
          (this.hatPhase2 < Math.PI ? 1 : -1) +
          (this.hatPhase3 < Math.PI ? 1 : -1)) *
        0.22 +
        noise * 0.35;

      // Highpass de 1 polo ~5 kHz
      const hp = 0.72 * (this.hatHpPrevOut + metallic - this.hatHpPrevIn);
      this.hatHpPrevIn = metallic;
      this.hatHpPrevOut = hp;

      sum += hp * (this.hihatEnv * 0.48 + this.cymbalEnv * 0.44);
      this.hihatEnv *= 1 - 45 / sr;
      this.cymbalEnv *= 1 - 7.5 / sr;
    }

    // 5. Percusión (clave/bongó analógico ~740 Hz -> 520 Hz)
    if (this.percEnv > 1e-4) {
      const pFreq = 520 + 220 * this.percEnv;
      this.percPhase += (2 * Math.PI * pFreq) / sr;
      if (this.percPhase > 2 * Math.PI) this.percPhase -= 2 * Math.PI;
      sum += Math.sin(this.percPhase) * this.percEnv * 0.55;
      this.percEnv *= 1 - 28 / sr;
    }

    const levelGain = this.level <= 0.002 ? 0 : Math.pow(this.level / 0.75, 1.4);
    return sum * NOMINAL_0VU_INTERNAL * 0.85 * levelGain;
  }
}
