import { scaleExpAlphaFrom48k } from '../../audio/AudioStandard';
import { BiquadFilter } from '../filters/BiquadFilter';
import type { StereoSamplePair } from './ProcessorRegistry';

/**
 * Zero-GC dual Hann-windowed delay-line pitch shifter grain engine.
 */
class DualGrainPitchChannel {
  private readonly buf: Float32Array;
  private writeIdx = 0;
  private phase = 0;

  constructor(private readonly sampleRate: number, private readonly grainMs = 42) {
    const maxLen = Math.ceil((sampleRate * 0.14)) + 32;
    this.buf = new Float32Array(maxLen);
  }

  public reset(): void {
    this.buf.fill(0);
    this.writeIdx = 0;
    this.phase = 0;
  }

  private readLinear(delaySamp: number): number {
    const len = this.buf.length;
    let rp = this.writeIdx - delaySamp;
    while (rp < 0) rp += len;
    const f = Math.floor(rp);
    const i0 = f % len;
    const i1 = (i0 + 1) % len;
    const frac = rp - f;
    return this.buf[i0] + (this.buf[i1] - this.buf[i0]) * frac;
  }

  public processSample(input: number, pitchRatio: number): number {
    const len = this.buf.length;
    this.buf[this.writeIdx] = input;

    const grainSamples = Math.max(128, Math.min(len - 16, (this.grainMs / 1000) * this.sampleRate));
    // Rate of delay change = (1 - pitchRatio) samples per input sample
    const phaseInc = (1 - pitchRatio) / grainSamples;
    this.phase = (this.phase + phaseInc) % 1;
    if (this.phase < 0) this.phase += 1;

    const pA = this.phase;
    const pB = (pA + 0.5) % 1;

    const dA = 4 + pA * grainSamples;
    const dB = 4 + pB * grainSamples;

    const wA = 0.5 * (1 - Math.cos(2 * Math.PI * pA));
    const wB = 0.5 * (1 - Math.cos(2 * Math.PI * pB));

    const out = this.readLinear(dA) * wA + this.readLinear(dB) * wB;
    this.writeIdx = (this.writeIdx + 1) % len;
    return out;
  }
}

/**
 * 1. BOSS OC-2 Octave (1982) — Monophonic analog flip-flop -1 & -2 octave divider.
 */
export class BossOc2OctaveDsp {
  private readonly trackLpL: BiquadFilter;
  private readonly trackLpR: BiquadFilter;
  private readonly outLpL: BiquadFilter;
  private readonly outLpR: BiquadFilter;
  private prevSignL = false;
  private prevSignR = false;
  private div2L = 1;
  private div2R = 1;
  private div4CountL = 0;
  private div4CountR = 0;
  private div4L = 1;
  private div4R = 1;
  private envL = 0;
  private envR = 0;
  private readonly envAlpha: number;

  constructor(sampleRate: number) {
    this.envAlpha = scaleExpAlphaFrom48k(0.02, sampleRate);
    this.trackLpL = new BiquadFilter(sampleRate);
    this.trackLpR = new BiquadFilter(sampleRate);
    this.outLpL = new BiquadFilter(sampleRate);
    this.outLpR = new BiquadFilter(sampleRate);

    this.trackLpL.setParameters('lowpass', 380, 0.707, 0, true);
    this.trackLpR.setParameters('lowpass', 380, 0.707, 0, true);
    this.outLpL.setParameters('lowpass', 240, 0.75, 0, true);
    this.outLpR.setParameters('lowpass', 240, 0.75, 0, true);
  }

  public reset(): void {
    this.trackLpL.resetState();
    this.trackLpR.resetState();
    this.outLpL.resetState();
    this.outLpR.resetState();
    this.prevSignL = false;
    this.prevSignR = false;
    this.div2L = 1;
    this.div2R = 1;
    this.div4CountL = 0;
    this.div4CountR = 0;
    this.div4L = 1;
    this.div4R = 1;
    this.envL = 0;
    this.envR = 0;
  }

  private stepChannel(sample: number, isLeft: boolean, direct: number, oct1: number, oct2: number): number {
    const tracked = isLeft ? this.trackLpL.processSample(sample) : this.trackLpR.processSample(sample);
    const absVal = Math.abs(tracked);
    const env = isLeft
      ? (this.envL += (absVal - this.envL) * this.envAlpha)
      : (this.envR += (absVal - this.envR) * this.envAlpha);

    const sign = tracked >= 0;
    if (isLeft) {
      if (sign && !this.prevSignL) {
        this.div2L = -this.div2L;
        this.div4CountL = (this.div4CountL + 1) % 2;
        if (this.div4CountL === 0) this.div4L = -this.div4L;
      }
      this.prevSignL = sign;
      const rawSub = (this.div2L * oct1 + this.div4L * oct2) * env * 1.45;
      const smoothSub = this.outLpL.processSample(rawSub);
      return sample * direct + smoothSub;
    } else {
      if (sign && !this.prevSignR) {
        this.div2R = -this.div2R;
        this.div4CountR = (this.div4CountR + 1) % 2;
        if (this.div4CountR === 0) this.div4R = -this.div4R;
      }
      this.prevSignR = sign;
      const rawSub = (this.div2R * oct1 + this.div4R * oct2) * env * 1.45;
      const smoothSub = this.outLpR.processSample(rawSub);
      return sample * direct + smoothSub;
    }
  }

  public processMono(sample: number, direct: number, oct1: number, oct2: number): number {
    return this.stepChannel(sample, true, direct, oct1, oct2);
  }

  public process(inL: number, inR: number, direct: number, oct1: number, oct2: number, out: StereoSamplePair): void {
    out.left = this.stepChannel(inL, true, direct, oct1, oct2);
    out.right = this.stepChannel(inR, false, direct, oct1, oct2);
  }
}

/**
 * 2. DigiTech Whammy (1989) — Expression-controlled pitch shifter.
 * Modes: 0=+1 Oct, 1=+2 Oct, 2=-1 Oct, 3=-2 Oct, 4=Dive Bomb (-3 Oct), 5=+5th, 6=Detune
 */
export class DigiTechWhammyDsp {
  private readonly shifterL: DualGrainPitchChannel;
  private readonly shifterR: DualGrainPitchChannel;

  constructor(sampleRate: number) {
    this.shifterL = new DualGrainPitchChannel(sampleRate, 38);
    this.shifterR = new DualGrainPitchChannel(sampleRate, 38);
  }

  public reset(): void {
    this.shifterL.reset();
    this.shifterR.reset();
  }

  private targetSemitones(mode: number): number {
    const m = Math.round(mode);
    switch (m) {
      case 0: return 12; // +1 Oct
      case 1: return 24; // +2 Oct
      case 2: return -12; // -1 Oct
      case 3: return -24; // -2 Oct
      case 4: return -36; // Dive Bomb
      case 5: return 7; // +5th
      default: return 0.35; // Detune ~35 cents
    }
  }

  public processMono(sample: number, mode: number, pedal: number): number {
    const st = this.targetSemitones(mode) * Math.max(0, Math.min(1, pedal));
    const ratio = Math.pow(2, st / 12);
    const shifted = this.shifterL.processSample(sample, ratio);
    const isDetuneOrHarm = Math.round(mode) >= 5;
    return isDetuneOrHarm ? 0.55 * sample + 0.55 * shifted : shifted;
  }

  public process(inL: number, inR: number, mode: number, pedal: number, out: StereoSamplePair): void {
    const st = this.targetSemitones(mode) * Math.max(0, Math.min(1, pedal));
    const ratio = Math.pow(2, st / 12);
    const sL = this.shifterL.processSample(inL, ratio);
    const sR = this.shifterR.processSample(inR, ratio);
    const isDetuneOrHarm = Math.round(mode) >= 5;
    if (isDetuneOrHarm) {
      out.left = 0.55 * inL + 0.55 * sL;
      out.right = 0.55 * inR + 0.55 * sR;
    } else {
      out.left = sL;
      out.right = sR;
    }
  }
}

/**
 * 3. EHX POG (2005) — Polyphonic Octave Generator (Dry, Sub -1 Oct, Octave +1, LP Tone).
 */
export class EhxPogDsp {
  private readonly subL: DualGrainPitchChannel;
  private readonly subR: DualGrainPitchChannel;
  private readonly upL: DualGrainPitchChannel;
  private readonly upR: DualGrainPitchChannel;
  private readonly toneL: BiquadFilter;
  private readonly toneR: BiquadFilter;
  private lastToneHz = -1;

  constructor(sampleRate: number) {
    this.subL = new DualGrainPitchChannel(sampleRate, 46);
    this.subR = new DualGrainPitchChannel(sampleRate, 46);
    this.upL = new DualGrainPitchChannel(sampleRate, 36);
    this.upR = new DualGrainPitchChannel(sampleRate, 36);
    this.toneL = new BiquadFilter(sampleRate);
    this.toneR = new BiquadFilter(sampleRate);
    this.configure(5800, true);
  }

  public configure(lpToneHz: number, immediate = false): void {
    if (!immediate && Math.abs(lpToneHz - this.lastToneHz) < 15) return;
    this.lastToneHz = lpToneHz;
    this.toneL.setParameters('lowpass', lpToneHz, 0.707, 0, immediate);
    this.toneR.setParameters('lowpass', lpToneHz, 0.707, 0, immediate);
  }

  public reset(): void {
    this.subL.reset();
    this.subR.reset();
    this.upL.reset();
    this.upR.reset();
    this.toneL.resetState();
    this.toneR.resetState();
  }

  public processMono(sample: number, dryLvl: number, subOct: number, octUp: number): number {
    const sSub = this.subL.processSample(sample, 0.5);
    const sUp = this.upL.processSample(sample, 2.0);
    const octSum = this.toneL.processSample(sSub * subOct + sUp * octUp);
    return sample * dryLvl + octSum;
  }

  public process(inL: number, inR: number, dryLvl: number, subOct: number, octUp: number, out: StereoSamplePair): void {
    const sSubL = this.subL.processSample(inL, 0.5);
    const sSubR = this.subR.processSample(inR, 0.5);
    const sUpL = this.upL.processSample(inL, 2.0);
    const sUpR = this.upR.processSample(inR, 2.0);
    out.left = inL * dryLvl + this.toneL.processSample(sSubL * subOct + sUpL * octUp);
    out.right = inR * dryLvl + this.toneR.processSample(sSubR * subOct + sUpR * octUp);
  }
}

/**
 * 4. BOSS PS-5 Super Shifter (1999) — Chosen single PS model (PS-2 & PS-3 excluded).
 * Modes: 0=Pitch Shifter (-24..+24 st), 1=Harmonist (Dry+Shifted), 2=Detune, 3=Flutter/T.Arm
 */
export class BossPs5SuperShifterDsp {
  private readonly shifterL: DualGrainPitchChannel;
  private readonly shifterR: DualGrainPitchChannel;
  private flutterPhase = 0;

  constructor(private readonly sampleRate: number) {
    this.shifterL = new DualGrainPitchChannel(sampleRate, 40);
    this.shifterR = new DualGrainPitchChannel(sampleRate, 40);
  }

  public reset(): void {
    this.shifterL.reset();
    this.shifterR.reset();
    this.flutterPhase = 0;
  }

  private computeRatios(mode: number, pitchSt: number, flutterSpeed: number): [number, number] {
    const m = Math.round(mode);
    if (m === 2) {
      // Detune ±cents
      const cents = Math.max(0.05, Math.abs(pitchSt) * 0.03 + 0.18);
      return [Math.pow(2, -cents / 12), Math.pow(2, cents / 12)];
    }
    if (m === 3) {
      // T.Arm / Flutter pitch vibrato sweep
      this.flutterPhase += (2 * Math.PI * (2.0 + flutterSpeed * 12.0)) / this.sampleRate;
      if (this.flutterPhase > 2 * Math.PI) this.flutterPhase -= 2 * Math.PI;
      const modSt = pitchSt * (0.5 + 0.5 * Math.sin(this.flutterPhase));
      const r = Math.pow(2, modSt / 12);
      return [r, r];
    }
    const r = Math.pow(2, pitchSt / 12);
    return [r, r];
  }

  public processMono(sample: number, mode: number, pitchSt: number, balance: number, flutterSpeed: number): number {
    const [rL] = this.computeRatios(mode, pitchSt, flutterSpeed);
    const shifted = this.shifterL.processSample(sample, rL);
    const m = Math.round(mode);
    const bal = Math.max(0, Math.min(1, balance));
    if (m === 1 || m === 2) {
      return sample * (1 - bal * 0.5) + shifted * bal;
    }
    return sample * (1 - bal) + shifted * bal;
  }

  public process(
    inL: number,
    inR: number,
    mode: number,
    pitchSt: number,
    balance: number,
    flutterSpeed: number,
    out: StereoSamplePair
  ): void {
    const [rL, rR] = this.computeRatios(mode, pitchSt, flutterSpeed);
    const sL = this.shifterL.processSample(inL, rL);
    const sR = this.shifterR.processSample(inR, rR);
    const m = Math.round(mode);
    const bal = Math.max(0, Math.min(1, balance));
    if (m === 1 || m === 2) {
      out.left = inL * (1 - bal * 0.5) + sL * bal;
      out.right = inR * (1 - bal * 0.5) + sR * bal;
    } else {
      out.left = inL * (1 - bal) + sL * bal;
      out.right = inR * (1 - bal) + sR * bal;
    }
  }
}

/**
 * Dual Hann-windowed delay/grain voice supporting both forward pitch shifting
 * and backward (Inverse / Mode 7) reverse-pitch playback with 4-point cubic interpolation.
 */
class Ps3PitchVoice {
  private readonly buf: Float32Array;
  private writeIdx = 0;
  private phase = 0;
  private offsetA = 0;
  private offsetB = 0;
  private prevWA = 0;
  private prevWB = 1;

  constructor(private readonly sampleRate: number) {
    // 0.9s circular buffer supports up to +2 oct inverse spans cleanly
    const maxLen = Math.ceil(sampleRate * 0.9) + 64;
    this.buf = new Float32Array(maxLen);
  }

  public reset(): void {
    this.buf.fill(0);
    this.writeIdx = 0;
    this.phase = 0;
    this.offsetA = 0;
    this.offsetB = 0;
    this.prevWA = 0;
    this.prevWB = 1;
  }

  private readInt(delaySamp: number): number {
    const len = this.buf.length;
    let idx = this.writeIdx - delaySamp;
    while (idx < 0) idx += len;
    return this.buf[idx % len];
  }

  private findBestOffset(nominalDelay: number, refDelay: number, maxSearchSamples: number): number {
    const len = this.buf.length;
    const limit = Math.min(maxSearchSamples, Math.max(0, len - 64 - nominalDelay));
    if (limit <= 8) return 0;

    const r0 = Math.round(refDelay);
    const t0 = this.readInt(r0);
    const t1 = this.readInt(r0 + 8);
    const t2 = this.readInt(r0 + 16);
    const t3 = this.readInt(r0 + 24);
    const t4 = this.readInt(r0 + 32);

    const energy = t0 * t0 + t1 * t1 + t2 * t2 + t3 * t3 + t4 * t4;
    if (energy < 1e-12) return 0;

    let bestOff = 0;
    let bestErr = Infinity;
    const base = Math.round(nominalDelay);

    // Coarse search (step 6 samples) across ~13 ms search window
    for (let off = 0; off <= limit; off += 6) {
      const c = base + off;
      const e0 = this.readInt(c) - t0;
      const e1 = this.readInt(c + 8) - t1;
      const e2 = this.readInt(c + 16) - t2;
      const e3 = this.readInt(c + 24) - t3;
      const e4 = this.readInt(c + 32) - t4;
      const err = e0 * e0 + e1 * e1 + e2 * e2 + e3 * e3 + e4 * e4;
      if (err < bestErr) {
        bestErr = err;
        bestOff = off;
      }
    }

    // Fine search (±5 samples around coarse optimum)
    const fineStart = Math.max(0, bestOff - 5);
    const fineEnd = Math.min(limit, bestOff + 5);
    for (let off = fineStart; off <= fineEnd; off++) {
      const c = base + off;
      const e0 = this.readInt(c) - t0;
      const e1 = this.readInt(c + 8) - t1;
      const e2 = this.readInt(c + 16) - t2;
      const e3 = this.readInt(c + 24) - t3;
      const e4 = this.readInt(c + 32) - t4;
      const err = e0 * e0 + e1 * e1 + e2 * e2 + e3 * e3 + e4 * e4;
      if (err < bestErr) {
        bestErr = err;
        bestOff = off;
      }
    }
    return bestOff;
  }

  private readCubic(delaySamp: number): number {
    const len = this.buf.length;
    const clamped = Math.max(2, Math.min(len - 4, delaySamp));
    let rp = this.writeIdx - clamped;
    while (rp < 0) rp += len;
    const f = Math.floor(rp);
    const frac = rp - f;
    const i0 = (f - 1 + len) % len;
    const i1 = f % len;
    const i2 = (i1 + 1) % len;
    const i3 = (i1 + 2) % len;
    const y0 = this.buf[i0];
    const y1 = this.buf[i1];
    const y2 = this.buf[i2];
    const y3 = this.buf[i3];
    const c0 = y1;
    const c1 = 0.5 * (y2 - y0);
    const c2 = y0 - 2.5 * y1 + 2 * y2 - 0.5 * y3;
    const c3 = 0.5 * (y3 - y0) + 1.5 * (y1 - y2);
    return ((c3 * frac + c2) * frac + c1) * frac + c0;
  }

  private dualOverlapWeights(pA: number, overlap: number): [number, number] {
    const ov = Math.max(0.05, Math.min(0.5, overlap));
    if (pA < ov) {
      const wA = 0.5 * (1 - Math.cos((Math.PI * pA) / ov));
      return [wA, 1 - wA];
    }
    if (pA < 0.5) {
      return [1, 0];
    }
    if (pA < 0.5 + ov) {
      const wB = 0.5 * (1 - Math.cos((Math.PI * (pA - 0.5)) / ov));
      return [1 - wB, wB];
    }
    return [0, 1];
  }

  public processForward(
    input: number,
    pitchRatio: number,
    grainMs: number,
    baseDelayMs = 0.25,
    overlap = 0.25,
    alignPhase = false
  ): number {
    const len = this.buf.length;
    this.buf[this.writeIdx] = input;

    const grainSamples = Math.max(96, Math.min(len - 32, (grainMs / 1000) * this.sampleRate));
    const baseSamples = Math.max(4, (baseDelayMs / 1000) * this.sampleRate);
    const phaseInc = (1 - pitchRatio) / grainSamples;
    this.phase = (this.phase + phaseInc) % 1;
    if (this.phase < 0) this.phase += 1;

    const pA = this.phase;
    const pB = (pA + 0.5) % 1;

    const dA = baseSamples + pA * grainSamples;
    const dB = baseSamples + pB * grainSamples;

    const [wA, wB] = this.dualOverlapWeights(pA, overlap);
    if (alignPhase) {
      const searchSamples = Math.round((13 / 1000) * this.sampleRate);
      if (this.prevWA === 0 && wA > 0) {
        this.offsetA = this.findBestOffset(dA, dB + this.offsetB, searchSamples);
      } else if (this.prevWB === 0 && wB > 0) {
        this.offsetB = this.findBestOffset(dB, dA + this.offsetA, searchSamples);
      }
    } else {
      this.offsetA = 0;
      this.offsetB = 0;
    }
    this.prevWA = wA;
    this.prevWB = wB;

    const sA = wA > 0 ? this.readCubic(dA + this.offsetA) * wA : 0;
    const sB = wB > 0 ? this.readCubic(dB + this.offsetB) * wB : 0;

    this.writeIdx = (this.writeIdx + 1) % len;
    return sA + sB;
  }

  public processInverse(input: number, pitchRatio: number, grainMs = 142): number {
    const len = this.buf.length;
    this.buf[this.writeIdx] = input;

    // Reverse read head moves backward at -pitchRatio relative to buffer,
    // so delay relative to write head grows at (1 + pitchRatio) samples/sample.
    const baseWindow = Math.max(256, (grainMs / 1000) * this.sampleRate);
    const span = Math.min(len - 36, baseWindow * Math.max(1.2, 1 + pitchRatio));
    const phaseInc = (1 + pitchRatio) / span;
    this.phase = (this.phase + phaseInc) % 1;
    if (this.phase < 0) this.phase += 1;

    const pA = this.phase;
    const pB = (pA + 0.5) % 1;

    const dA = 8 + pA * span;
    const dB = 8 + pB * span;

    const [wA, wB] = this.dualOverlapWeights(pA, 0.45);
    const sA = wA > 0 ? this.readCubic(dA) * wA : 0;
    const sB = wB > 0 ? this.readCubic(dB) * wB : 0;

    this.writeIdx = (this.writeIdx + 1) % len;
    return sA + sB;
  }
}

export function ps3StepToSemitones(step: number): number {
  const s = Math.max(-13, Math.min(13, Math.round(step)));
  if (s <= -13) return -24;
  if (s >= 13) return 24;
  return s;
}

/**
 * 5. BOSS PS-3 Digital Pitch Shifter / Delay (1994)
 * - 11 modos originales:
 *   1: Delay (32–125 ms)
 *   2: Delay (125–500 ms)
 *   3: Delay (500–2000 ms)
 *   4: Single Pitch Shift — Detune
 *   5: Single Pitch Shift — Fast (±2 oct)
 *   6: Single Pitch Shift — Slow (±2 oct)
 *   7: Single Pitch Shift — Inverse (reproducción invertida + feedback shimmer)
 *   8: Dual Pitch Shift — Doble Detune
 *   9: Dual Pitch Shift — Detune (Out A) + Pitch (Out B)
 *  10: Dual Pitch Shift — Dos voces desplazables ±2 oct (Out A / Out B)
 *  11: Expression — Barrido continuo entre Pitch A y Pitch B
 * - Emulación electroacústica interna: pre-énfasis analógico -> 32 kHz / 16-bit ADC ->
 *   núcleo de retardo/grano cúbico con damping en lazo -> D/A 16-bit + de-énfasis complementario
 *   (dentro del estándar C.A.S.E. 48 kHz / 24-bit).
 * - Salidas diferenciadas A (L) y B (R) en modos duales, y suma mono en Output A.
 */
export class BossPs3Dsp {
  private readonly delayBufL: Float32Array;
  private readonly delayBufR: Float32Array;
  private delayWriteIdx = 0;

  private readonly voiceAL: Ps3PitchVoice;
  private readonly voiceBL: Ps3PitchVoice;
  private readonly voiceAR: Ps3PitchVoice;
  private readonly voiceBR: Ps3PitchVoice;

  private readonly preEmphL: BiquadFilter;
  private readonly preEmphR: BiquadFilter;
  private readonly aaPreL: BiquadFilter;
  private readonly aaPreR: BiquadFilter;

  private readonly aaPostAL: BiquadFilter;
  private readonly aaPostBL: BiquadFilter;
  private readonly aaPostAR: BiquadFilter;
  private readonly aaPostBR: BiquadFilter;
  private readonly deEmphAL: BiquadFilter;
  private readonly deEmphBL: BiquadFilter;
  private readonly deEmphAR: BiquadFilter;
  private readonly deEmphBR: BiquadFilter;

  private smoothedDelaySamples = 0;
  private smoothedExp = 0.5;
  private lastMode = -1;

  private fbStateAL = 0;
  private fbStateBL = 0;
  private fbStateAR = 0;
  private fbStateBR = 0;
  private fbLpDelayL = 0;
  private fbLpDelayR = 0;
  private fbLpPitchAL = 0;
  private fbLpPitchAR = 0;

  // 32 kHz internal clock / 16-bit ADC-DAC emulation state (wet path only)
  private zohPhaseL = 0;
  private zohPhaseR = 0;
  private heldSampleL = 0;
  private heldSampleR = 0;

  private readonly expAlpha: number;
  private readonly delayAlpha: number;
  private readonly delayDampAlpha: number;
  private readonly pitchDampAlpha: number;
  private readonly invDampAlpha: number;
  private readonly clockRatio32k: number;

  private lastCentsA = NaN;
  private cachedCentsRatioA = 1;
  private lastCentsB = NaN;
  private cachedCentsRatioB = 1;
  private lastStA = NaN;
  private cachedStRatioA = 1;
  private lastStB = NaN;
  private cachedStRatioB = 1;

  constructor(private readonly sampleRate: number) {
    const safeRate16k = Math.max(16000, sampleRate);
    this.expAlpha = 1 - Math.exp(-1 / Math.max(1, sampleRate * 0.012));
    this.delayAlpha = 1 - Math.exp(-1 / Math.max(1, sampleRate * 0.025));
    this.delayDampAlpha = 1 - Math.exp((-2 * Math.PI * 8200) / safeRate16k);
    this.pitchDampAlpha = 1 - Math.exp((-2 * Math.PI * 6200) / safeRate16k);
    this.invDampAlpha = 1 - Math.exp((-2 * Math.PI * 5800) / safeRate16k);
    this.clockRatio32k = 32000 / safeRate16k;

    const maxDelaySamp = Math.ceil(sampleRate * 2.15) + 64;
    this.delayBufL = new Float32Array(maxDelaySamp);
    this.delayBufR = new Float32Array(maxDelaySamp);

    this.voiceAL = new Ps3PitchVoice(sampleRate);
    this.voiceBL = new Ps3PitchVoice(sampleRate);
    this.voiceAR = new Ps3PitchVoice(sampleRate);
    this.voiceBR = new Ps3PitchVoice(sampleRate);

    this.preEmphL = new BiquadFilter(sampleRate);
    this.preEmphR = new BiquadFilter(sampleRate);
    this.aaPreL = new BiquadFilter(sampleRate);
    this.aaPreR = new BiquadFilter(sampleRate);

    this.aaPostAL = new BiquadFilter(sampleRate);
    this.aaPostBL = new BiquadFilter(sampleRate);
    this.aaPostAR = new BiquadFilter(sampleRate);
    this.aaPostBR = new BiquadFilter(sampleRate);
    this.deEmphAL = new BiquadFilter(sampleRate);
    this.deEmphBL = new BiquadFilter(sampleRate);
    this.deEmphAR = new BiquadFilter(sampleRate);
    this.deEmphBR = new BiquadFilter(sampleRate);

    // Pre-énfasis / de-énfasis complementario típico de conversores Roland/BOSS 16-bit / 32 kHz
    const emphHz = Math.min(2200, sampleRate * 0.25);
    const aaHz = Math.min(13800, sampleRate * 0.41);
    this.preEmphL.setParameters('highshelf', emphHz, 0.707, 6.5, true);
    this.preEmphR.setParameters('highshelf', emphHz, 0.707, 6.5, true);
    this.aaPreL.setParameters('lowpass', aaHz, 0.707, 0, true);
    this.aaPreR.setParameters('lowpass', aaHz, 0.707, 0, true);

    this.aaPostAL.setParameters('lowpass', aaHz, 0.707, 0, true);
    this.aaPostBL.setParameters('lowpass', aaHz, 0.707, 0, true);
    this.aaPostAR.setParameters('lowpass', aaHz, 0.707, 0, true);
    this.aaPostBR.setParameters('lowpass', aaHz, 0.707, 0, true);
    this.deEmphAL.setParameters('highshelf', emphHz, 0.707, -6.5, true);
    this.deEmphBL.setParameters('highshelf', emphHz, 0.707, -6.5, true);
    this.deEmphAR.setParameters('highshelf', emphHz, 0.707, -6.5, true);
    this.deEmphBR.setParameters('highshelf', emphHz, 0.707, -6.5, true);

    this.smoothedDelaySamples = 0.25 * sampleRate;
  }

  public reset(): void {
    this.delayBufL.fill(0);
    this.delayBufR.fill(0);
    this.delayWriteIdx = 0;
    this.voiceAL.reset();
    this.voiceBL.reset();
    this.voiceAR.reset();
    this.voiceBR.reset();

    this.preEmphL.resetState();
    this.preEmphR.resetState();
    this.aaPreL.resetState();
    this.aaPreR.resetState();
    this.aaPostAL.resetState();
    this.aaPostBL.resetState();
    this.aaPostAR.resetState();
    this.aaPostBR.resetState();
    this.deEmphAL.resetState();
    this.deEmphBL.resetState();
    this.deEmphAR.resetState();
    this.deEmphBR.resetState();

    this.fbStateAL = 0;
    this.fbStateBL = 0;
    this.fbStateAR = 0;
    this.fbStateBR = 0;
    this.fbLpDelayL = 0;
    this.fbLpDelayR = 0;
    this.fbLpPitchAL = 0;
    this.fbLpPitchAR = 0;
    this.zohPhaseL = 0;
    this.zohPhaseR = 0;
    this.heldSampleL = 0;
    this.heldSampleR = 0;
    this.smoothedDelaySamples = 0.25 * this.sampleRate;
    this.smoothedExp = 0.5;
    this.lastMode = -1;
  }

  private quantize16AndClock32k(sample: number, isLeft: boolean): number {
    // Emulates PS-3 32 kHz ADC/DAC sample clock & 16-bit resolution on the wet DSP path
    // (+18 dB headroom over C.A.S.E. 0 VU = 0.1 internal units)
    const ratio = this.clockRatio32k;
    const fullScale = 0.8;
    const quantize = (x: number): number => {
      if (x === 0) return 0;
      const norm = Math.max(-1, Math.min(1, x / fullScale));
      const q = Math.round(norm * 32767) / 32767;
      return q * fullScale;
    };

    if (ratio >= 1) {
      return quantize(sample);
    }

    if (isLeft) {
      this.zohPhaseL += ratio;
      if (this.zohPhaseL >= 1) {
        this.zohPhaseL -= 1;
        this.heldSampleL = quantize(sample);
      }
      return this.heldSampleL;
    } else {
      this.zohPhaseR += ratio;
      if (this.zohPhaseR >= 1) {
        this.zohPhaseR -= 1;
        this.heldSampleR = quantize(sample);
      }
      return this.heldSampleR;
    }
  }

  private reconstructA(sample: number, isLeft: boolean): number {
    if (isLeft) {
      return this.deEmphAL.processSample(this.aaPostAL.processSample(sample));
    }
    return this.deEmphAR.processSample(this.aaPostAR.processSample(sample));
  }

  private reconstructB(sample: number, isLeft: boolean): number {
    if (isLeft) {
      return this.deEmphBL.processSample(this.aaPostBL.processSample(sample));
    }
    return this.deEmphBR.processSample(this.aaPostBR.processSample(sample));
  }

  private readDelayCubic(buf: Float32Array, delaySamples: number): number {
    const len = buf.length;
    const clamped = Math.max(2, Math.min(len - 4, delaySamples));
    let rp = this.delayWriteIdx - clamped;
    while (rp < 0) rp += len;
    const f = Math.floor(rp);
    const frac = rp - f;
    const i0 = (f - 1 + len) % len;
    const i1 = f % len;
    const i2 = (i1 + 1) % len;
    const i3 = (i1 + 2) % len;
    const y0 = buf[i0];
    const y1 = buf[i1];
    const y2 = buf[i2];
    const y3 = buf[i3];
    const c0 = y1;
    const c1 = 0.5 * (y2 - y0);
    const c2 = y0 - 2.5 * y1 + 2 * y2 - 0.5 * y3;
    const c3 = 0.5 * (y3 - y0) + 1.5 * (y1 - y2);
    return ((c3 * frac + c2) * frac + c1) * frac + c0;
  }

  private targetDelayMs(mode: number, delayTime: number): number {
    const t = Math.max(0, Math.min(1, delayTime));
    if (mode === 1) return 32 + t * (125 - 32);
    if (mode === 2) return 125 + t * (500 - 125);
    return 500 + t * (2000 - 500);
  }

  private detuneCentsFromStep(step: number, defaultCents: number): number {
    const s = Math.max(-13, Math.min(13, Math.round(step)));
    if (s === 0) return defaultCents;
    return (s / 13) * 32;
  }

  private getCachedCentsRatioA(cents: number): number {
    if (cents !== this.lastCentsA) {
      this.lastCentsA = cents;
      this.cachedCentsRatioA = Math.pow(2, cents / 1200);
    }
    return this.cachedCentsRatioA;
  }

  private getCachedCentsRatioB(cents: number): number {
    if (cents !== this.lastCentsB) {
      this.lastCentsB = cents;
      this.cachedCentsRatioB = Math.pow(2, cents / 1200);
    }
    return this.cachedCentsRatioB;
  }

  private getCachedStRatioA(st: number): number {
    if (st !== this.lastStA) {
      this.lastStA = st;
      this.cachedStRatioA = Math.pow(2, st / 12);
    }
    return this.cachedStRatioA;
  }

  private getCachedStRatioB(st: number): number {
    if (st !== this.lastStB) {
      this.lastStB = st;
      this.cachedStRatioB = Math.pow(2, st / 12);
    }
    return this.cachedStRatioB;
  }

  private stepCore(
    inL: number,
    inR: number,
    isMono: boolean,
    modeRaw: number,
    balanceRaw: number,
    feedbackRaw: number,
    delayTimeRaw: number,
    pitchARaw: number,
    pitchBRaw: number,
    expressionRaw: number,
    out: StereoSamplePair
  ): void {
    const mode = Math.max(1, Math.min(11, Math.round(modeRaw)));
    const bal = Math.max(0, Math.min(1, balanceRaw));
    const fb = Math.max(0, Math.min(0.92, feedbackRaw));
    const expTarget = Math.max(0, Math.min(1, expressionRaw));

    if (this.lastMode !== -1 && mode !== this.lastMode) {
      this.fbStateAL = 0;
      this.fbStateBL = 0;
      this.fbStateAR = 0;
      this.fbStateBR = 0;
      this.fbLpDelayL = 0;
      this.fbLpDelayR = 0;
      this.fbLpPitchAL = 0;
      this.fbLpPitchAR = 0;
      this.heldSampleL = 0;
      this.heldSampleR = 0;
      this.zohPhaseL = 0;
      this.zohPhaseR = 0;
      this.preEmphL.resetState();
      this.preEmphR.resetState();
      this.aaPreL.resetState();
      this.aaPreR.resetState();
      this.aaPostAL.resetState();
      this.aaPostBL.resetState();
      this.aaPostAR.resetState();
      this.aaPostBR.resetState();
      this.deEmphAL.resetState();
      this.deEmphBL.resetState();
      this.deEmphAR.resetState();
      this.deEmphBR.resetState();
      if (mode <= 3 || this.lastMode <= 3) {
        this.delayBufL.fill(0);
        this.delayBufR.fill(0);
        this.delayWriteIdx = 0;
      }
      if (mode >= 4) {
        this.voiceAL.reset();
        this.voiceBL.reset();
        this.voiceAR.reset();
        this.voiceBR.reset();
      }
    }
    this.lastMode = mode;

    this.smoothedExp += (expTarget - this.smoothedExp) * this.expAlpha;

    // 32 kHz / 16-bit ADC conditioning with analog HF pre-emphasis on wet path
    const wetInL = this.quantize16AndClock32k(
      this.aaPreL.processSample(this.preEmphL.processSample(inL)),
      true
    );
    const wetInR = isMono
      ? wetInL
      : this.quantize16AndClock32k(
          this.aaPreR.processSample(this.preEmphR.processSample(inR)),
          false
        );

    // ─── Modes 1–3: Digital Delay (32–125 ms / 125–500 ms / 500–2000 ms) ────
    if (mode <= 3) {
      const targetSamp = (this.targetDelayMs(mode, delayTimeRaw) / 1000) * this.sampleRate;
      this.smoothedDelaySamples += (targetSamp - this.smoothedDelaySamples) * this.delayAlpha;

      const dL = this.readDelayCubic(this.delayBufL, this.smoothedDelaySamples);
      const dR = isMono ? dL : this.readDelayCubic(this.delayBufR, this.smoothedDelaySamples);

      const delayDampAlpha = this.delayDampAlpha;
      this.fbLpDelayL += (dL - this.fbLpDelayL) * delayDampAlpha;
      const fbCap = 0.72;
      this.delayBufL[this.delayWriteIdx] =
        fbCap * Math.tanh((wetInL + this.fbLpDelayL * fb) / fbCap);

      if (!isMono) {
        this.fbLpDelayR += (dR - this.fbLpDelayR) * delayDampAlpha;
        this.delayBufR[this.delayWriteIdx] =
          fbCap * Math.tanh((wetInR + this.fbLpDelayR * fb) / fbCap);
      }
      this.delayWriteIdx = (this.delayWriteIdx + 1) % this.delayBufL.length;

      const outWetL = this.reconstructA(dL, true);
      const outWetR = isMono ? outWetL : this.reconstructA(dR, false);

      out.left = inL * (1 - bal) + outWetL * bal;
      out.right = inR * (1 - bal) + outWetR * bal;
      return;
    }

    const stA = ps3StepToSemitones(pitchARaw);
    const stB = ps3StepToSemitones(pitchBRaw);
    const pitchDampAlpha = this.pitchDampAlpha;
    const pitchFbCap = 0.72;

    // ─── Mode 4: Single Detune ────────────────────────────────────────────────
    if (mode === 4) {
      const cents = this.detuneCentsFromStep(pitchARaw, 12);
      const ratio = this.getCachedCentsRatioA(cents);
      this.fbLpPitchAL += (this.fbStateAL - this.fbLpPitchAL) * pitchDampAlpha;
      const loopInL = wetInL + pitchFbCap * Math.tanh((this.fbLpPitchAL * fb * 0.45) / pitchFbCap);
      const vL = this.voiceAL.processForward(loopInL, ratio, 28, 0.4);
      this.fbStateAL = vL;
      const outWetL = this.reconstructA(vL, true);

      if (isMono) {
        out.left = inL * (1 - bal) + outWetL * bal;
        out.right = out.left;
      } else {
        this.fbLpPitchAR += (this.fbStateAR - this.fbLpPitchAR) * pitchDampAlpha;
        const loopInR = wetInR + pitchFbCap * Math.tanh((this.fbLpPitchAR * fb * 0.45) / pitchFbCap);
        const vR = this.voiceAR.processForward(loopInR, ratio, 28, 0.4);
        this.fbStateAR = vR;
        const outWetR = this.reconstructA(vR, false);
        out.left = inL * (1 - bal) + outWetL * bal;
        out.right = inR * (1 - bal) + outWetR * bal;
      }
      return;
    }

    // ─── Mode 5 (Fast Pitch) & Mode 6 (Slow Pitch) ────────────────────────────
    if (mode === 5 || mode === 6) {
      const grainMs = mode === 5 ? 20 : 64;
      const baseDelayMs = mode === 5 ? 0.25 : 14;
      const overlap = mode === 5 ? 0.42 : 0.14;
      const alignPhase = mode === 6;
      const ratio = this.getCachedStRatioA(stA);
      const fbGain = fb * 0.78;
      this.fbLpPitchAL += (this.fbStateAL - this.fbLpPitchAL) * pitchDampAlpha;
      const loopInL = wetInL + pitchFbCap * Math.tanh((this.fbLpPitchAL * fbGain) / pitchFbCap);
      const vL = this.voiceAL.processForward(
        loopInL,
        ratio,
        grainMs,
        baseDelayMs,
        overlap,
        alignPhase
      );
      this.fbStateAL = vL;
      const outWetL = this.reconstructA(vL, true);

      if (isMono) {
        out.left = inL * (1 - bal) + outWetL * bal;
        out.right = out.left;
      } else {
        this.fbLpPitchAR += (this.fbStateAR - this.fbLpPitchAR) * pitchDampAlpha;
        const loopInR = wetInR + pitchFbCap * Math.tanh((this.fbLpPitchAR * fbGain) / pitchFbCap);
        const vR = this.voiceAR.processForward(
          loopInR,
          ratio,
          grainMs,
          baseDelayMs,
          overlap,
          alignPhase
        );
        this.fbStateAR = vR;
        const outWetR = this.reconstructA(vR, false);
        out.left = inL * (1 - bal) + outWetL * bal;
        out.right = inR * (1 - bal) + outWetR * bal;
      }
      return;
    }

    // ─── Mode 7: Inverse Pitch Shift (Reverse + Feedback Shimmer) ──────────────
    if (mode === 7) {
      const ratio = this.getCachedStRatioA(stA);
      const fbGain = fb * 0.84;
      const invDampAlpha = this.invDampAlpha;
      const invCap = 0.75;
      this.fbLpPitchAL += (this.fbStateAL - this.fbLpPitchAL) * invDampAlpha;
      const loopInL = wetInL + invCap * Math.tanh((this.fbLpPitchAL * fbGain) / invCap);
      const vL = this.voiceAL.processInverse(loopInL, ratio, 142);
      this.fbStateAL = vL;
      const outWetL = this.reconstructA(vL, true);

      if (isMono) {
        out.left = inL * (1 - bal) + outWetL * bal;
        out.right = out.left;
      } else {
        this.fbLpPitchAR += (this.fbStateAR - this.fbLpPitchAR) * invDampAlpha;
        const loopInR = wetInR + invCap * Math.tanh((this.fbLpPitchAR * fbGain) / invCap);
        const vR = this.voiceAR.processInverse(loopInR, ratio, 142);
        this.fbStateAR = vR;
        const outWetR = this.reconstructA(vR, false);
        out.left = inL * (1 - bal) + outWetL * bal;
        out.right = inR * (1 - bal) + outWetR * bal;
      }
      return;
    }

    // ─── Mode 8: Dual Detune (Out A = Detune A, Out B = Detune B) ────────────
    if (mode === 8) {
      const centsA = this.detuneCentsFromStep(pitchARaw, 14);
      const centsB = this.detuneCentsFromStep(pitchBRaw, -14);
      const ratioA = this.getCachedCentsRatioA(centsA);
      const ratioB = this.getCachedCentsRatioB(centsB);

      const vA = this.reconstructA(this.voiceAL.processForward(wetInL, ratioA, 28, 0.4), true);
      const vB = this.reconstructB(
        this.voiceBL.processForward(isMono ? wetInL : wetInR, ratioB, 33, 0.8),
        true
      );

      if (isMono) {
        out.left = inL * (1 - bal) + 0.5 * (vA + vB) * bal;
        out.right = out.left;
      } else {
        out.left = inL * (1 - bal) + vA * bal;
        out.right = inR * (1 - bal) + vB * bal;
      }
      return;
    }

    // ─── Mode 9: Detune (Out A) + Pitch Shift (Out B) ─────────────────────────
    if (mode === 9) {
      const centsA = this.detuneCentsFromStep(pitchARaw, 12);
      const ratioA = this.getCachedCentsRatioA(centsA);
      const ratioB = this.getCachedStRatioB(stB);

      const vA = this.reconstructA(this.voiceAL.processForward(wetInL, ratioA, 28, 0.4), true);
      const vB = this.reconstructB(
        this.voiceBL.processForward(isMono ? wetInL : wetInR, ratioB, 26, 0.4),
        true
      );

      if (isMono) {
        out.left = inL * (1 - bal) + 0.5 * (vA + vB) * bal;
        out.right = out.left;
      } else {
        out.left = inL * (1 - bal) + vA * bal;
        out.right = inR * (1 - bal) + vB * bal;
      }
      return;
    }

    // ─── Mode 10: Dual Pitch Shift (Out A = Pitch A, Out B = Pitch B) ─────────
    if (mode === 10) {
      const ratioA = this.getCachedStRatioA(stA);
      const ratioB = this.getCachedStRatioB(stB);

      const vA = this.reconstructA(this.voiceAL.processForward(wetInL, ratioA, 26, 0.4), true);
      const vB = this.reconstructB(
        this.voiceBL.processForward(isMono ? wetInL : wetInR, ratioB, 28, 0.6),
        true
      );

      if (isMono) {
        out.left = inL * (1 - bal) + 0.5 * (vA + vB) * bal;
        out.right = out.left;
      } else {
        out.left = inL * (1 - bal) + vA * bal;
        out.right = inR * (1 - bal) + vB * bal;
      }
      return;
    }

    // ─── Mode 11: Expression Pedal Sweep (Pitch A ↔ Pitch B) ─────────────────
    const sweepSt = stA + (stB - stA) * this.smoothedExp;
    const sweepRatio = Math.pow(2, sweepSt / 12);
    const vExpL = this.reconstructA(this.voiceAL.processForward(wetInL, sweepRatio, 23, 0.35), true);
    if (isMono) {
      out.left = inL * (1 - bal) + vExpL * bal;
      out.right = out.left;
    } else {
      const vExpR = this.reconstructA(
        this.voiceAR.processForward(wetInR, sweepRatio, 23, 0.35),
        false
      );
      out.left = inL * (1 - bal) + vExpL * bal;
      out.right = inR * (1 - bal) + vExpR * bal;
    }
  }

  private readonly monoScratch: StereoSamplePair = { left: 0, right: 0 };

  public processMono(
    sample: number,
    mode: number,
    balance: number,
    feedback: number,
    delayTime: number,
    pitchA: number,
    pitchB: number,
    expression: number
  ): number {
    this.stepCore(
      sample,
      sample,
      true,
      mode,
      balance,
      feedback,
      delayTime,
      pitchA,
      pitchB,
      expression,
      this.monoScratch
    );
    return Number.isFinite(this.monoScratch.left) ? this.monoScratch.left : sample;
  }

  public process(
    inL: number,
    inR: number,
    mode: number,
    balance: number,
    feedback: number,
    delayTime: number,
    pitchA: number,
    pitchB: number,
    expression: number,
    out: StereoSamplePair
  ): void {
    this.stepCore(
      inL,
      inR,
      false,
      mode,
      balance,
      feedback,
      delayTime,
      pitchA,
      pitchB,
      expression,
      out
    );
  }
}
