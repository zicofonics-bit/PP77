import { scaleExpAlphaFrom48k } from '../../audio/AudioStandard';
import { BiquadFilter } from '../filters/BiquadFilter';
import { NOMINAL_0VU_INTERNAL } from '../preamps/TascamPreamp';
import type { StereoSamplePair } from './ProcessorRegistry';
import { PlateReverbDsp, ReverseReverbDsp } from './TimeSpatialProcessors';

function readLinear(buf: Float32Array, writeIdx: number, delaySamp: number, len: number): number {
  let rp = writeIdx - delaySamp;
  while (rp < 0) rp += len;
  const f = Math.floor(rp);
  const i0 = f % len;
  const i1 = (i0 + 1) % len;
  const frac = rp - f;
  return buf[i0] + (buf[i1] - buf[i0]) * frac;
}

/**
 * 1. BOSS DM-2 Analog Delay (1981) — Warm dark MN3005 BBD echo (20–300 ms).
 */
export class BossDm2DelayDsp {
  private readonly bufL: Float32Array;
  private readonly bufR: Float32Array;
  private readonly lpAlpha: number;
  private readonly lfoInc: number;
  private writeIdx = 0;
  private lpL = 0;
  private lpR = 0;
  private lfo = 0;

  constructor(private readonly sampleRate: number) {
    const maxLen = Math.ceil(sampleRate * 0.4) + 16;
    this.bufL = new Float32Array(maxLen);
    this.bufR = new Float32Array(maxLen);
    const w = 2 * Math.PI * 2100;
    this.lpAlpha = Math.min(0.95, w / (sampleRate + w));
    this.lfoInc = (2 * Math.PI * 0.45) / sampleRate;
  }

  public reset(): void {
    this.bufL.fill(0);
    this.bufR.fill(0);
    this.writeIdx = 0;
    this.lpL = 0;
    this.lpR = 0;
    this.lfo = 0;
  }

  public processMono(sample: number, timeMs: number, intensity: number): number {
    const len = this.bufL.length;
    this.lfo += this.lfoInc;
    if (this.lfo > 2 * Math.PI) this.lfo -= 2 * Math.PI;
    const dSamp = Math.max(4, Math.min(len - 4, (timeMs / 1000) * this.sampleRate + Math.sin(this.lfo) * 0.6));
    const delayed = readLinear(this.bufL, this.writeIdx, dSamp, len);
    // Warm MN3005 BBD rolloff ~2.1 kHz
    this.lpL += (delayed - this.lpL) * this.lpAlpha;

    const fbCap = NOMINAL_0VU_INTERNAL * 2.8;
    const fb = Math.max(0, Math.min(0.92, intensity));
    this.bufL[this.writeIdx] = fbCap * Math.tanh((sample + this.lpL * fb) / fbCap);
    this.writeIdx = (this.writeIdx + 1) % len;
    return this.lpL;
  }

  public process(inL: number, inR: number, timeMs: number, intensity: number, out: StereoSamplePair): void {
    const len = this.bufL.length;
    this.lfo += this.lfoInc;
    if (this.lfo > 2 * Math.PI) this.lfo -= 2 * Math.PI;
    const dSamp = Math.max(4, Math.min(len - 4, (timeMs / 1000) * this.sampleRate + Math.sin(this.lfo) * 0.6));

    const delL = readLinear(this.bufL, this.writeIdx, dSamp, len);
    const delR = readLinear(this.bufR, this.writeIdx, dSamp, len);
    this.lpL += (delL - this.lpL) * this.lpAlpha;
    this.lpR += (delR - this.lpR) * this.lpAlpha;

    const fbCap = NOMINAL_0VU_INTERNAL * 2.8;
    const fb = Math.max(0, Math.min(0.92, intensity));
    this.bufL[this.writeIdx] = fbCap * Math.tanh((inL + this.lpL * fb) / fbCap);
    this.bufR[this.writeIdx] = fbCap * Math.tanh((inR + this.lpR * fb) / fbCap);
    this.writeIdx = (this.writeIdx + 1) % len;

    out.left = this.lpL;
    out.right = this.lpR;
  }
}

/**
 * 2. Ibanez AD-9 Analog Delay (1982) — Smooth, rounded companded BBD analog repeats.
 */
export class IbanezAd9DelayDsp {
  private readonly bufL: Float32Array;
  private readonly bufR: Float32Array;
  private readonly lpAlpha: number;
  private writeIdx = 0;
  private lpL = 0;
  private lpR = 0;

  constructor(private readonly sampleRate: number) {
    const maxLen = Math.ceil(sampleRate * 0.4) + 16;
    this.bufL = new Float32Array(maxLen);
    this.bufR = new Float32Array(maxLen);
    const w = 2 * Math.PI * 2900;
    this.lpAlpha = Math.min(0.95, w / (sampleRate + w));
  }

  public reset(): void {
    this.bufL.fill(0);
    this.bufR.fill(0);
    this.writeIdx = 0;
    this.lpL = 0;
    this.lpR = 0;
  }

  public processMono(sample: number, timeMs: number, repeat: number): number {
    const len = this.bufL.length;
    const dSamp = Math.max(4, Math.min(len - 4, (timeMs / 1000) * this.sampleRate));
    const delayed = readLinear(this.bufL, this.writeIdx, dSamp, len);
    this.lpL += (delayed - this.lpL) * this.lpAlpha;

    const fbCap = NOMINAL_0VU_INTERNAL * 3.0;
    const fb = Math.max(0, Math.min(0.88, repeat));
    this.bufL[this.writeIdx] = fbCap * Math.tanh((sample + this.lpL * fb) / fbCap);
    this.writeIdx = (this.writeIdx + 1) % len;
    return this.lpL;
  }

  public process(inL: number, inR: number, timeMs: number, repeat: number, out: StereoSamplePair): void {
    const len = this.bufL.length;
    const dSamp = Math.max(4, Math.min(len - 4, (timeMs / 1000) * this.sampleRate));
    const delL = readLinear(this.bufL, this.writeIdx, dSamp, len);
    const delR = readLinear(this.bufR, this.writeIdx, dSamp, len);
    this.lpL += (delL - this.lpL) * this.lpAlpha;
    this.lpR += (delR - this.lpR) * this.lpAlpha;

    const fbCap = NOMINAL_0VU_INTERNAL * 3.0;
    const fb = Math.max(0, Math.min(0.88, repeat));
    this.bufL[this.writeIdx] = fbCap * Math.tanh((inL + this.lpL * fb) / fbCap);
    this.bufR[this.writeIdx] = fbCap * Math.tanh((inR + this.lpR * fb) / fbCap);
    this.writeIdx = (this.writeIdx + 1) % len;

    out.left = this.lpL;
    out.right = this.lpR;
  }
}

/**
 * 3. BOSS DD-3 Digital Delay (1986) — Crisp classic 12-bit-tinged digital delay + Hold mode.
 */
export class BossDd3DelayDsp {
  private readonly bufL: Float32Array;
  private readonly bufR: Float32Array;
  private readonly dampL: BiquadFilter;
  private readonly dampR: BiquadFilter;
  private writeIdx = 0;

  constructor(private readonly sampleRate: number) {
    const maxLen = Math.ceil(sampleRate * 1.0) + 16;
    this.bufL = new Float32Array(maxLen);
    this.bufR = new Float32Array(maxLen);
    this.dampL = new BiquadFilter(sampleRate);
    this.dampR = new BiquadFilter(sampleRate);
    this.dampL.setParameters('lowpass', 8800, 0.707, 0, true);
    this.dampR.setParameters('lowpass', 8800, 0.707, 0, true);
  }

  public reset(): void {
    this.bufL.fill(0);
    this.bufR.fill(0);
    this.dampL.resetState();
    this.dampR.resetState();
    this.writeIdx = 0;
  }

  public processMono(sample: number, timeMs: number, feedback: number, holdMode: number): number {
    const len = this.bufL.length;
    const dSamp = Math.max(4, Math.min(len - 4, (timeMs / 1000) * this.sampleRate));
    const delayed = this.dampL.processSample(readLinear(this.bufL, this.writeIdx, dSamp, len));
    const fb = holdMode >= 0.5 ? 0.96 : Math.max(0, Math.min(0.88, feedback));
    const inGain = holdMode >= 0.5 ? 0.15 : 1.0;
    this.bufL[this.writeIdx] = sample * inGain + delayed * fb;
    this.writeIdx = (this.writeIdx + 1) % len;
    return delayed;
  }

  public process(inL: number, inR: number, timeMs: number, feedback: number, holdMode: number, out: StereoSamplePair): void {
    const len = this.bufL.length;
    const dSamp = Math.max(4, Math.min(len - 4, (timeMs / 1000) * this.sampleRate));
    const delL = this.dampL.processSample(readLinear(this.bufL, this.writeIdx, dSamp, len));
    const delR = this.dampR.processSample(readLinear(this.bufR, this.writeIdx, dSamp, len));
    const fb = holdMode >= 0.5 ? 0.96 : Math.max(0, Math.min(0.88, feedback));
    const inGain = holdMode >= 0.5 ? 0.15 : 1.0;
    this.bufL[this.writeIdx] = inL * inGain + delL * fb;
    this.bufR[this.writeIdx] = inR * inGain + delR * fb;
    this.writeIdx = (this.writeIdx + 1) % len;
    out.left = delL;
    out.right = delR;
  }
}

/**
 * 4. Line 6 DL4 Delay Modeler (1999) (Stereo-only)
 * Models: 0 Digital, 1 Tape Echo, 2 Analog Mod, 3 Ping-Pong, 4 Sweep Echo, 5 Reverse, 6 Looper Echo
 */
export class Line6Dl4Dsp {
  private readonly bufL: Float32Array;
  private readonly bufR: Float32Array;
  private readonly sweepFilterL: BiquadFilter;
  private readonly sweepFilterR: BiquadFilter;
  private writeIdx = 0;
  private revPhase = 0;
  private lfoPhase = 0;
  private lpL = 0;
  private lpR = 0;
  private lastSweepHz = -1;
  private lastSweepQ = -1;

  constructor(private readonly sampleRate: number) {
    const maxLen = Math.ceil(sampleRate * 1.8) + 16;
    this.bufL = new Float32Array(maxLen);
    this.bufR = new Float32Array(maxLen);
    this.sweepFilterL = new BiquadFilter(sampleRate);
    this.sweepFilterR = new BiquadFilter(sampleRate);
    this.sweepFilterL.setParameters('lowpass', 4800, 1.8, 0, true);
    this.sweepFilterR.setParameters('lowpass', 4800, 1.8, 0, true);
  }

  public reset(): void {
    this.bufL.fill(0);
    this.bufR.fill(0);
    this.sweepFilterL.resetState();
    this.sweepFilterR.resetState();
    this.writeIdx = 0;
    this.revPhase = 0;
    this.lfoPhase = 0;
    this.lpL = 0;
    this.lpR = 0;
    this.lastSweepHz = -1;
    this.lastSweepQ = -1;
  }

  public process(
    inL: number,
    inR: number,
    model: number,
    timeMs: number,
    repeats: number,
    tweak: number,
    tweez: number,
    out: StereoSamplePair
  ): void {
    const m = Math.round(model);
    const len = this.bufL.length;
    const baseSamp = Math.max(8, Math.min(len - 32, (timeMs / 1000) * this.sampleRate));

    this.lfoPhase += (2 * Math.PI * (0.4 + tweak * 2.8)) / this.sampleRate;
    if (this.lfoPhase > 2 * Math.PI) this.lfoPhase -= 2 * Math.PI;
    const mod = Math.sin(this.lfoPhase);

    let wetL = 0;
    let wetR = 0;

    if (m === 5) {
      // Reverse Delay window crossfade
      const win = Math.max(64, Math.floor(baseSamp));
      const pA = this.revPhase;
      const pB = (pA + 0.5) % 1;
      const dA = 2 + pA * 2 * win;
      const dB = 2 + pB * 2 * win;
      const wA = 0.5 * (1 - Math.cos(2 * Math.PI * pA));
      const wB = 0.5 * (1 - Math.cos(2 * Math.PI * pB));
      wetL = readLinear(this.bufL, this.writeIdx, dA, len) * wA + readLinear(this.bufL, this.writeIdx, dB, len) * wB;
      wetR = readLinear(this.bufR, this.writeIdx, dA, len) * wA + readLinear(this.bufR, this.writeIdx, dB, len) * wB;
      this.revPhase = (this.revPhase + 1 / win) % 1;
    } else {
      const wowSamp = (m === 1 || m === 2 ? 1.5 + tweak * 8 : tweak * 1.2) * mod;
      const spreadSamp = (tweez * 0.08 + (m === 3 ? 0.5 : 0)) * 0; // stereo offset via cross-feedback below
      const dL = Math.max(4, Math.min(len - 4, baseSamp + wowSamp));
      const dR = Math.max(4, Math.min(len - 4, baseSamp * (m === 3 ? 0.5 : 1) - wowSamp + spreadSamp));
      wetL = readLinear(this.bufL, this.writeIdx, dL, len);
      wetR = readLinear(this.bufR, this.writeIdx, dR, len);
    }

    const toneHz = m === 1 ? 2600 + tweez * 2400 : m === 2 ? 2200 + tweez * 2000 : 3500 + tweez * 6000;
    const alpha = Math.min(0.97, (2 * Math.PI * toneHz) / (this.sampleRate + 2 * Math.PI * toneHz));
    this.lpL += (wetL - this.lpL) * alpha;
    this.lpR += (wetR - this.lpR) * alpha;

    if (m === 4) {
      // Sweep echo resonant modulation (skip biquad update when delta < 0.5 Hz & < 0.01 Q)
      const sweepHz = 500 + (0.5 + 0.5 * mod) * (1500 + tweak * 4500);
      const sweepQ = 1.5 + tweez * 2.5;
      if (Math.abs(sweepHz - this.lastSweepHz) >= 0.5 || Math.abs(sweepQ - this.lastSweepQ) >= 0.01) {
        this.lastSweepHz = sweepHz;
        this.lastSweepQ = sweepQ;
        this.sweepFilterL.setParameters('lowpass', sweepHz, sweepQ, 0, true);
        this.sweepFilterR.setParameters('lowpass', sweepHz, sweepQ, 0, true);
      }
      wetL = this.sweepFilterL.processSample(this.lpL);
      wetR = this.sweepFilterR.processSample(this.lpR);
    } else {
      wetL = this.lpL;
      wetR = this.lpR;
    }

    const fb = m === 6 ? Math.min(0.95, 0.72 + repeats * 0.23) : Math.max(0, Math.min(0.88, repeats));
    const cap = NOMINAL_0VU_INTERNAL * 3.2;
    if (m === 3) {
      // Ping-pong cross feedback
      const monoIn = 0.5 * (inL + inR);
      this.bufL[this.writeIdx] = cap * Math.tanh((monoIn + wetR * fb) / cap);
      this.bufR[this.writeIdx] = cap * Math.tanh((wetL * fb) / cap);
    } else {
      this.bufL[this.writeIdx] = cap * Math.tanh((inL + wetL * fb) / cap);
      this.bufR[this.writeIdx] = cap * Math.tanh((inR + wetR * fb) / cap);
    }
    this.writeIdx = (this.writeIdx + 1) % len;

    out.left = wetL;
    out.right = wetR;
  }
}

/**
 * 5. BOSS RV-3 Digital Reverb / Delay (1994) (Stereo-only)
 */
export class BossRv3Dsp {
  private readonly delay: BossDd3DelayDsp;
  private readonly plate: PlateReverbDsp;
  private readonly toneL: BiquadFilter;
  private readonly toneR: BiquadFilter;
  private readonly tmpDel: StereoSamplePair = { left: 0, right: 0 };
  private readonly tmpRev: StereoSamplePair = { left: 0, right: 0 };
  private lastTone = -1;

  constructor(sampleRate: number) {
    this.delay = new BossDd3DelayDsp(sampleRate);
    this.plate = new PlateReverbDsp(sampleRate);
    this.toneL = new BiquadFilter(sampleRate);
    this.toneR = new BiquadFilter(sampleRate);
    this.configure(4500, true);
  }

  public configure(toneHz: number, immediate = false): void {
    if (!immediate && Math.abs(toneHz - this.lastTone) < 10) return;
    this.lastTone = toneHz;
    this.toneL.setParameters('lowpass', toneHz, 0.707, 0, immediate);
    this.toneR.setParameters('lowpass', toneHz, 0.707, 0, immediate);
  }

  public reset(): void {
    this.delay.reset();
    this.plate.reset();
    this.toneL.resetState();
    this.toneR.resetState();
  }

  public process(
    inL: number,
    inR: number,
    mode: number,
    timeMs: number,
    decay: number,
    balance: number,
    out: StereoSamplePair
  ): void {
    const m = Math.round(mode);
    const hasDelay = m <= 2;
    const revType = m % 3; // 0 Room, 1 Hall, 2 Plate
    const revDecay = revType === 0 ? decay * 0.65 : revType === 1 ? Math.min(0.95, decay * 1.05) : decay * 0.88;
    const predelay = revType === 0 ? 6 : revType === 1 ? 26 : 12;

    if (hasDelay) {
      this.delay.process(inL, inR, timeMs, 0.35, 0, this.tmpDel);
      const revInL = inL * 0.55 + this.tmpDel.left * 0.65;
      const revInR = inR * 0.55 + this.tmpDel.right * 0.65;
      this.plate.process(revInL, revInR, revDecay, predelay, 0.35, 0.88, this.tmpRev);
      const b = Math.max(0, Math.min(1, balance));
      out.left = this.toneL.processSample(this.tmpDel.left * (1 - b * 0.5) + this.tmpRev.left * (0.4 + b * 0.6));
      out.right = this.toneR.processSample(this.tmpDel.right * (1 - b * 0.5) + this.tmpRev.right * (0.4 + b * 0.6));
    } else {
      this.plate.process(inL, inR, revDecay, predelay, 0.32, 0.9, this.tmpRev);
      out.left = this.toneL.processSample(this.tmpRev.left);
      out.right = this.toneR.processSample(this.tmpRev.right);
    }
  }
}

/**
 * 6. EHX Holy Grail Reverb (2002) (Stereo-only) — Spring / Hall / Flerb
 */
export class EhxHolyGrailDsp {
  private readonly plate: PlateReverbDsp;
  private readonly flangerBufL: Float32Array;
  private readonly flangerBufR: Float32Array;
  private readonly springResL: BiquadFilter;
  private readonly springResR: BiquadFilter;
  private flangerIdx = 0;
  private flangerPhase = 0;
  private readonly tmpRev: StereoSamplePair = { left: 0, right: 0 };

  constructor(private readonly sampleRate: number) {
    this.plate = new PlateReverbDsp(sampleRate);
    const maxLen = Math.ceil(sampleRate * 0.025) + 16;
    this.flangerBufL = new Float32Array(maxLen);
    this.flangerBufR = new Float32Array(maxLen);
    this.springResL = new BiquadFilter(sampleRate);
    this.springResR = new BiquadFilter(sampleRate);
    this.springResL.setParameters('bandpass', 1650, 1.4, 0, true);
    this.springResR.setParameters('bandpass', 1650, 1.4, 0, true);
  }

  public reset(): void {
    this.plate.reset();
    this.flangerBufL.fill(0);
    this.flangerBufR.fill(0);
    this.springResL.resetState();
    this.springResR.resetState();
    this.flangerIdx = 0;
    this.flangerPhase = 0;
  }

  public process(inL: number, inR: number, mode: number, reverbAmt: number, out: StereoSamplePair): void {
    const m = Math.round(mode);
    const decay = m === 0 ? 0.38 + reverbAmt * 0.42 : 0.48 + reverbAmt * 0.44;
    const predelay = m === 0 ? 4 : 22;
    const damping = m === 0 ? 0.45 : 0.28;
    this.plate.process(inL, inR, decay, predelay, damping, 0.86, this.tmpRev);

    if (m === 0) {
      // Spring metallic chirp accent
      const spL = this.springResL.processSample(this.tmpRev.left) * 0.45;
      const spR = this.springResR.processSample(this.tmpRev.right) * 0.45;
      out.left = this.tmpRev.left + spL;
      out.right = this.tmpRev.right + spR;
    } else if (m === 2) {
      // Flerb: flanged reverb tail
      const len = this.flangerBufL.length;
      this.flangerBufL[this.flangerIdx] = this.tmpRev.left;
      this.flangerBufR[this.flangerIdx] = this.tmpRev.right;
      this.flangerPhase += (2 * Math.PI * 0.35) / this.sampleRate;
      if (this.flangerPhase > 2 * Math.PI) this.flangerPhase -= 2 * Math.PI;
      const dL = ((1.2 + 2.8 * (0.5 + 0.5 * Math.sin(this.flangerPhase))) / 1000) * this.sampleRate;
      const dR = ((1.2 + 2.8 * (0.5 - 0.5 * Math.sin(this.flangerPhase))) / 1000) * this.sampleRate;
      const fL = readLinear(this.flangerBufL, this.flangerIdx, dL, len);
      const fR = readLinear(this.flangerBufR, this.flangerIdx, dR, len);
      this.flangerIdx = (this.flangerIdx + 1) % len;
      out.left = 0.65 * this.tmpRev.left + 0.55 * fL;
      out.right = 0.65 * this.tmpRev.right + 0.55 * fR;
    } else {
      out.left = this.tmpRev.left;
      out.right = this.tmpRev.right;
    }
  }
}

/**
 * 7. Yamaha SPX90 Multi-FX Rack (1985) (Stereo-only)
 * Programs: 0 Hall, 1 Room, 2 Plate, 3 Gate Reverb, 4 Reverse Reverb, 5 Symphonic
 */
export class YamahaSpx90Dsp {
  private readonly plate: PlateReverbDsp;
  private readonly reverse: ReverseReverbDsp;
  private readonly symBufL: Float32Array;
  private readonly symBufR: Float32Array;
  private symIdx = 0;
  private symPhase = 0;
  private gateEnv = 0;
  private gateHoldCount = 0;
  private readonly gateEnvAlpha: number;
  private readonly tmpOut: StereoSamplePair = { left: 0, right: 0 };

  constructor(private readonly sampleRate: number) {
    this.plate = new PlateReverbDsp(sampleRate);
    this.reverse = new ReverseReverbDsp(sampleRate);
    this.gateEnvAlpha = scaleExpAlphaFrom48k(0.04, sampleRate);
    const maxLen = Math.ceil(sampleRate * 0.04) + 16;
    this.symBufL = new Float32Array(maxLen);
    this.symBufR = new Float32Array(maxLen);
  }

  public reset(): void {
    this.plate.reset();
    this.reverse.reset();
    this.symBufL.fill(0);
    this.symBufR.fill(0);
    this.symIdx = 0;
    this.symPhase = 0;
    this.gateEnv = 0;
    this.gateHoldCount = 0;
  }

  public process(
    inL: number,
    inR: number,
    program: number,
    decay: number,
    predelayMs: number,
    damping: number,
    out: StereoSamplePair
  ): void {
    const p = Math.round(program);
    if (p === 4) {
      // Reverse Reverb program
      const sizeMs = 180 + decay * 620;
      this.reverse.process(inL, inR, sizeMs, damping, 0.78, 0.9, out);
      return;
    }

    if (p === 5) {
      // Iconic Yamaha SPX90 Symphonic stereo detuned multi-tap modulation
      const len = this.symBufL.length;
      this.symBufL[this.symIdx] = inL;
      this.symBufR[this.symIdx] = inR;
      this.symPhase += (2 * Math.PI * (0.45 + decay * 0.9)) / this.sampleRate;
      if (this.symPhase > 2 * Math.PI) this.symPhase -= 2 * Math.PI;
      const d1 = ((6.0 + 3.5 * Math.sin(this.symPhase)) / 1000) * this.sampleRate;
      const d2 = ((11.5 + 4.0 * Math.cos(this.symPhase * 1.13)) / 1000) * this.sampleRate;
      const sL = 0.55 * readLinear(this.symBufL, this.symIdx, d1, len) + 0.45 * readLinear(this.symBufR, this.symIdx, d2, len);
      const sR = 0.55 * readLinear(this.symBufR, this.symIdx, d2, len) + 0.45 * readLinear(this.symBufL, this.symIdx, d1, len);
      this.symIdx = (this.symIdx + 1) % len;
      out.left = sL;
      out.right = sR;
      return;
    }

    const mappedDecay = p === 1 ? decay * 0.65 : p === 3 ? 0.85 : decay;
    this.plate.process(inL, inR, mappedDecay, predelayMs, damping, 0.9, this.tmpOut);

    if (p === 3) {
      // 1980s Gated Reverb
      const inLevel = Math.max(Math.abs(inL), Math.abs(inR));
      this.gateEnv += (inLevel - this.gateEnv) * this.gateEnvAlpha;
      const holdSamples = Math.floor((0.08 + decay * 0.32) * this.sampleRate);
      if (this.gateEnv > NOMINAL_0VU_INTERNAL * 0.04) {
        this.gateHoldCount = holdSamples;
      } else if (this.gateHoldCount > 0) {
        this.gateHoldCount--;
      }
      const gateGain = this.gateHoldCount > 0 ? 1.0 : 0.02;
      out.left = this.tmpOut.left * gateGain;
      out.right = this.tmpOut.right * gateGain;
    } else {
      out.left = this.tmpOut.left;
      out.right = this.tmpOut.right;
    }
  }
}

/**
 * 8. Alesis Midiverb II Rack (1987) (Stereo-only)
 * Programs: 0 Bright Hall, 1 Warm Chamber, 2 Rich Plate, 3 Bloom Reverb, 4 Reverse Reverb
 */
export class AlesisMidiverbIIDsp {
  private readonly plate: PlateReverbDsp;
  private readonly reverse: ReverseReverbDsp;
  private readonly tmpRev: StereoSamplePair = { left: 0, right: 0 };

  constructor(sampleRate: number) {
    this.plate = new PlateReverbDsp(sampleRate);
    this.reverse = new ReverseReverbDsp(sampleRate);
  }

  public reset(): void {
    this.plate.reset();
    this.reverse.reset();
  }

  public process(
    inL: number,
    inR: number,
    program: number,
    decay: number,
    damping: number,
    width: number,
    out: StereoSamplePair
  ): void {
    const p = Math.round(program);
    if (p === 4) {
      // Reverse Reverb
      const sizeMs = 180 + decay * 600;
      this.reverse.process(inL, inR, sizeMs, damping, 0.82, width, out);
      return;
    }
    if (p === 3) {
      // Bloom: hybrid forward plate + swelling reverse envelope
      this.reverse.process(inL, inR, 260 + decay * 360, damping, 0.85, width, this.tmpRev);
      this.plate.process(inL, inR, decay * 0.9, 38, damping, width, out);
      out.left = 0.55 * out.left + 0.55 * this.tmpRev.left;
      out.right = 0.55 * out.right + 0.55 * this.tmpRev.right;
      return;
    }
    const dampAdj = p === 0 ? damping * 0.5 : p === 1 ? Math.min(0.88, damping + 0.2) : damping;
    const predelay = p === 0 ? 28 : p === 1 ? 14 : 18;
    this.plate.process(inL, inR, decay, predelay, dampAdj, width, out);
  }
}
