import { scaleExpAlphaFrom48k } from '../../audio/AudioStandard';
import { BiquadFilter } from '../filters/BiquadFilter';
import { NOMINAL_0VU_INTERNAL } from '../preamps/TascamPreamp';
import type { StereoSamplePair } from './ProcessorRegistry';

function dbToLinear(db: number): number {
  return Math.pow(10, db / 20);
}

function linearToVuDb(lin: number): number {
  return 20 * Math.log10(Math.max(lin, 1e-8) / NOMINAL_0VU_INTERNAL);
}

export class SimpleCompressorDsp {
  private readonly sampleRate: number;
  private env = 0;

  private lastAmount = NaN;
  private lastSpeed = NaN;
  private cachedThreshDb = -13.9;
  private cachedRatio = 3.76;
  private cachedAtkCoeff = 0.001;
  private cachedRelCoeff = 0.0001;
  private cachedAutoCompDb = 0;
  private lastGainDb = NaN;
  private cachedGain = 1;

  constructor(sampleRate: number) {
    this.sampleRate = sampleRate;
  }

  public reset(): void {
    this.env = 0;
  }

  public process(
    inL: number,
    inR: number,
    amount: number,
    speed: number,
    makeupDb: number,
    out: StereoSamplePair
  ): void {
    if (amount !== this.lastAmount || speed !== this.lastSpeed) {
      this.lastAmount = amount;
      this.lastSpeed = speed;
      const sq = Math.max(0, Math.min(1, amount));
      const sp = Math.max(0, Math.min(1, speed));
      this.cachedThreshDb = -4 - sq * 22;
      this.cachedRatio = 1.6 + sq * 4.8;
      const attackMs = 5 + sp * 28;
      const releaseMs = 75 + sp * 220;
      this.cachedAtkCoeff = 1 - Math.exp(-1 / ((attackMs / 1000) * this.sampleRate));
      this.cachedRelCoeff = 1 - Math.exp(-1 / ((releaseMs / 1000) * this.sampleRate));
      this.cachedAutoCompDb = sq * 2.5;
    }

    const level = Math.max(Math.abs(inL), Math.abs(inR), 1e-8);
    const coeff = level > this.env ? this.cachedAtkCoeff : this.cachedRelCoeff;
    this.env += (level - this.env) * coeff;

    const envDb = linearToVuDb(this.env);
    let grDb = 0;
    if (envDb > this.cachedThreshDb) {
      const over = envDb - this.cachedThreshDb;
      const effOver = over < 4 ? (over * over) / 8 : over - 2;
      grDb = effOver * (1 - 1 / this.cachedRatio);
    }
    const gainDb = makeupDb + this.cachedAutoCompDb - grDb;
    if (gainDb !== this.lastGainDb) {
      this.lastGainDb = gainDb;
      this.cachedGain = dbToLinear(gainDb);
    }
    const gain = this.cachedGain;
    out.left = inL * gain;
    out.right = inR * gain;
  }
}

export interface StudioCompressorParams {
  thresholdDb: number;
  ratio: number;
  attackMs: number;
  releaseMs: number;
  kneeDb: number;
  makeupDb: number;
  sidechainHpfHz: number;
}

export class StudioCompressorDsp {
  private readonly sampleRate: number;
  private env = 0;
  private scPrevInL = 0;
  private scPrevOutL = 0;
  private scPrevInR = 0;
  private scPrevOutR = 0;

  private lastHpfHz = NaN;
  private lastAttackMs = NaN;
  private lastReleaseMs = NaN;
  private cachedScAlpha = 0.99;
  private cachedAtkCoeff = 0.002;
  private cachedRelCoeff = 0.0002;
  private lastGainDb = NaN;
  private cachedGain = 1;

  constructor(sampleRate: number) {
    this.sampleRate = sampleRate;
  }

  public reset(): void {
    this.env = 0;
    this.scPrevInL = 0;
    this.scPrevOutL = 0;
    this.scPrevInR = 0;
    this.scPrevOutR = 0;
  }

  public process(
    inL: number,
    inR: number,
    params: StudioCompressorParams,
    out: StereoSamplePair
  ): void {
    if (params.sidechainHpfHz !== this.lastHpfHz) {
      this.lastHpfHz = params.sidechainHpfHz;
      const hpfHz = Math.max(20, Math.min(250, params.sidechainHpfHz));
      const rc = 1 / (2 * Math.PI * hpfHz);
      const dt = 1 / this.sampleRate;
      this.cachedScAlpha = rc / (rc + dt);
    }
    if (params.attackMs !== this.lastAttackMs) {
      this.lastAttackMs = params.attackMs;
      this.cachedAtkCoeff = 1 - Math.exp(-1 / ((Math.max(0.2, params.attackMs) / 1000) * this.sampleRate));
    }
    if (params.releaseMs !== this.lastReleaseMs) {
      this.lastReleaseMs = params.releaseMs;
      this.cachedRelCoeff = 1 - Math.exp(-1 / ((Math.max(10, params.releaseMs) / 1000) * this.sampleRate));
    }

    const scAlpha = this.cachedScAlpha;
    const scL = scAlpha * (this.scPrevOutL + inL - this.scPrevInL);
    this.scPrevInL = inL;
    this.scPrevOutL = scL;

    const scR = scAlpha * (this.scPrevOutR + inR - this.scPrevInR);
    this.scPrevInR = inR;
    this.scPrevOutR = scR;

    const detLevel = Math.max(Math.abs(scL), Math.abs(scR), 1e-8);
    this.env += (detLevel - this.env) * (detLevel > this.env ? this.cachedAtkCoeff : this.cachedRelCoeff);

    const envDb = linearToVuDb(this.env);
    const ratio = Math.max(1.0, params.ratio);
    const knee = Math.max(0, params.kneeDb);
    const diff = envDb - params.thresholdDb;

    let outDb = envDb;
    if (knee > 0.05) {
      if (2 * diff < -knee) {
        outDb = envDb;
      } else if (2 * Math.abs(diff) <= knee) {
        const x = diff + knee * 0.5;
        outDb = envDb + ((1 / ratio - 1) * x * x) / (2 * knee);
      } else {
        outDb = params.thresholdDb + diff / ratio;
      }
    } else if (diff > 0) {
      outDb = params.thresholdDb + diff / ratio;
    }

    const grDb = Math.max(0, envDb - outDb);
    const gainDb = params.makeupDb - grDb;
    if (gainDb !== this.lastGainDb) {
      this.lastGainDb = gainDb;
      this.cachedGain = dbToLinear(gainDb);
    }
    const gain = this.cachedGain;
    out.left = inL * gain;
    out.right = inR * gain;
  }
}

export class BrickwallLimiterDsp {
  private readonly sampleRate: number;
  private readonly atkCoeff: number;
  private readonly bufL: Float32Array;
  private readonly bufR: Float32Array;
  private readonly lookaheadSamples: number;
  private writeIdx = 0;
  private gain = 1;

  private lastCeilingDb = NaN;
  private lastGainDb = NaN;
  private lastReleaseMs = NaN;
  private cachedDrive = 1;
  private cachedCeiling = NOMINAL_0VU_INTERNAL * 2.5;
  private cachedRelCoeff = 0.001;

  constructor(sampleRate: number) {
    this.sampleRate = sampleRate;
    this.atkCoeff = scaleExpAlphaFrom48k(0.65, sampleRate);
    this.lookaheadSamples = Math.max(8, Math.round(sampleRate * 0.002));
    this.bufL = new Float32Array(this.lookaheadSamples + 4);
    this.bufR = new Float32Array(this.lookaheadSamples + 4);
  }

  public getLatencySamples(): number {
    return this.lookaheadSamples;
  }

  public reset(): void {
    this.bufL.fill(0);
    this.bufR.fill(0);
    this.writeIdx = 0;
    this.gain = 1;
  }

  public process(
    inL: number,
    inR: number,
    ceilingDb: number,
    gainDb: number,
    releaseMs: number,
    dryRef: StereoSamplePair,
    out: StereoSamplePair
  ): void {
    if (gainDb !== this.lastGainDb) {
      this.lastGainDb = gainDb;
      this.cachedDrive = dbToLinear(gainDb);
    }
    if (ceilingDb !== this.lastCeilingDb) {
      this.lastCeilingDb = ceilingDb;
      this.cachedCeiling = NOMINAL_0VU_INTERNAL * 2.5 * dbToLinear(ceilingDb);
    }
    if (releaseMs !== this.lastReleaseMs) {
      this.lastReleaseMs = releaseMs;
      this.cachedRelCoeff = 1 - Math.exp(-1 / ((Math.max(5, releaseMs) / 1000) * this.sampleRate));
    }

    const drive = this.cachedDrive;
    const ceiling = this.cachedCeiling;
    const xL = inL * drive;
    const xR = inR * drive;

    const len = this.bufL.length;
    this.bufL[this.writeIdx] = xL;
    this.bufR[this.writeIdx] = xR;

    const peak = Math.max(Math.abs(xL), Math.abs(xR), 1e-9);
    const targetGain = peak > ceiling ? ceiling / peak : 1;

    if (targetGain < this.gain) {
      this.gain += (targetGain - this.gain) * this.atkCoeff;
    } else {
      this.gain += (targetGain - this.gain) * this.cachedRelCoeff;
    }

    let readIdx = this.writeIdx - this.lookaheadSamples;
    if (readIdx < 0) readIdx += len;
    const delL = this.bufL[readIdx];
    const delR = this.bufR[readIdx];
    this.writeIdx = (this.writeIdx + 1) % len;

    dryRef.left = delL / drive;
    dryRef.right = delR / drive;

    const limL = delL * this.gain;
    const limR = delR * this.gain;
    out.left = Math.abs(limL) > ceiling ? Math.sign(limL) * ceiling : limL;
    out.right = Math.abs(limR) > ceiling ? Math.sign(limR) * ceiling : limR;
  }
}

export interface NoiseGateParams {
  thresholdDb: number;
  attackMs: number;
  holdMs: number;
  releaseMs: number;
  rangeDb: number;
}

export class NoiseGateDsp {
  private readonly sampleRate: number;
  private readonly fastDet: number;
  private env = 0;
  private gateGain = 1;
  private holdCounter = 0;
  private isOpen = true;

  private lastHoldMs = NaN;
  private lastRangeDb = NaN;
  private lastAttackMs = NaN;
  private lastReleaseMs = NaN;
  private cachedHoldSamples = 0;
  private cachedFloorGain = 0;
  private cachedAtkCoeff = 0.01;
  private cachedRelCoeff = 0.001;

  constructor(sampleRate: number) {
    this.sampleRate = sampleRate;
    this.fastDet = 1 - Math.exp(-1 / (0.002 * sampleRate));
  }

  public reset(): void {
    this.env = 0;
    this.gateGain = 1;
    this.holdCounter = 0;
    this.isOpen = true;
  }

  public process(
    inL: number,
    inR: number,
    params: NoiseGateParams,
    out: StereoSamplePair
  ): void {
    if (params.holdMs !== this.lastHoldMs) {
      this.lastHoldMs = params.holdMs;
      this.cachedHoldSamples = Math.round((params.holdMs / 1000) * this.sampleRate);
    }
    if (params.rangeDb !== this.lastRangeDb) {
      this.lastRangeDb = params.rangeDb;
      this.cachedFloorGain = dbToLinear(params.rangeDb);
    }
    if (params.attackMs !== this.lastAttackMs) {
      this.lastAttackMs = params.attackMs;
      this.cachedAtkCoeff = 1 - Math.exp(-1 / ((Math.max(0.3, params.attackMs) / 1000) * this.sampleRate));
    }
    if (params.releaseMs !== this.lastReleaseMs) {
      this.lastReleaseMs = params.releaseMs;
      this.cachedRelCoeff = 1 - Math.exp(-1 / ((Math.max(5, params.releaseMs) / 1000) * this.sampleRate));
    }

    const level = Math.max(Math.abs(inL), Math.abs(inR), 1e-9);
    const fastDet = this.fastDet;
    this.env += (level - this.env) * (level > this.env ? fastDet : fastDet * 0.25);

    const envDb = linearToVuDb(this.env);
    const openThresh = params.thresholdDb;
    const closeThresh = params.thresholdDb - 2.5;

    if (envDb >= openThresh) {
      this.isOpen = true;
      this.holdCounter = this.cachedHoldSamples;
    } else if (this.holdCounter > 0) {
      this.holdCounter--;
    } else if (envDb < closeThresh) {
      this.isOpen = false;
    }

    const targetGain = this.isOpen ? 1 : this.cachedFloorGain;
    const coeff = targetGain > this.gateGain ? this.cachedAtkCoeff : this.cachedRelCoeff;
    this.gateGain += (targetGain - this.gateGain) * coeff;

    out.left = inL * this.gateGain;
    out.right = inR * this.gateGain;
  }
}

export interface DynamicExpanderParams {
  thresholdDb: number;
  ratio: number;
  attackMs: number;
  releaseMs: number;
}

export class DynamicExpanderDsp {
  private readonly sampleRate: number;
  private readonly detCoeff: number;
  private env = 0;
  private expGain = 1;

  private lastAttackMs = NaN;
  private lastReleaseMs = NaN;
  private cachedAtkCoeff = 0.005;
  private cachedRelCoeff = 0.0005;

  constructor(sampleRate: number) {
    this.sampleRate = sampleRate;
    this.detCoeff = 1 - Math.exp(-1 / (0.004 * sampleRate));
  }

  public reset(): void {
    this.env = 0;
    this.expGain = 1;
  }

  public process(
    inL: number,
    inR: number,
    params: DynamicExpanderParams,
    out: StereoSamplePair
  ): void {
    if (params.attackMs !== this.lastAttackMs) {
      this.lastAttackMs = params.attackMs;
      this.cachedAtkCoeff = 1 - Math.exp(-1 / ((Math.max(0.5, params.attackMs) / 1000) * this.sampleRate));
    }
    if (params.releaseMs !== this.lastReleaseMs) {
      this.lastReleaseMs = params.releaseMs;
      this.cachedRelCoeff = 1 - Math.exp(-1 / ((Math.max(10, params.releaseMs) / 1000) * this.sampleRate));
    }

    const level = Math.max(Math.abs(inL), Math.abs(inR), 1e-8);
    this.env += (level - this.env) * this.detCoeff;

    const envDb = linearToVuDb(this.env);
    let targetGain = 1;
    if (envDb < params.thresholdDb) {
      const below = params.thresholdDb - envDb;
      const attenDb = Math.min(60, below * (Math.max(1, params.ratio) - 1));
      targetGain = dbToLinear(-attenDb);
    }

    this.expGain += (targetGain - this.expGain) * (targetGain > this.expGain ? this.cachedAtkCoeff : this.cachedRelCoeff);

    out.left = inL * this.expGain;
    out.right = inR * this.expGain;
  }
}

/**
 * BOSS CS-3 Compression Sustainer (1986) — Attack, Sustain, Tone, Level.
 */
export class BossCs3CompressorDsp {
  private readonly toneL: BiquadFilter;
  private readonly toneR: BiquadFilter;
  private env = 0;
  private lastTone = -1;
  private lastAttack = -1;
  private lastSustain = -1;
  private atkCoeff = 0.01;
  private relCoeff = 0.0002;
  private threshDb = -18;
  private slope = 0.78;
  private makeupDb = 4;
  private lastGainDb = NaN;
  private cachedGain = 1;

  constructor(private readonly sampleRate: number) {
    this.toneL = new BiquadFilter(sampleRate);
    this.toneR = new BiquadFilter(sampleRate);
    this.configure(0.55, 0.5, 0.6, true);
  }

  public configure(tone: number, attack: number, sustain: number, immediate = false): void {
    const t = Math.max(0, Math.min(1, tone));
    const a = Math.max(0, Math.min(1, attack));
    const s = Math.max(0, Math.min(1, sustain));

    if (immediate || Math.abs(t - this.lastTone) >= 0.005) {
      this.lastTone = t;
      this.toneL.setParameters('highshelf', 2400, 0.707, -6 + t * 12, immediate);
      this.toneR.setParameters('highshelf', 2400, 0.707, -6 + t * 12, immediate);
    }
    if (immediate || Math.abs(a - this.lastAttack) >= 0.005 || Math.abs(s - this.lastSustain) >= 0.005) {
      this.lastAttack = a;
      this.lastSustain = s;
      // CS-3 Attack knob clockwise = sharper attack transient (longer attack time 1..45 ms)
      const atkMs = 1.0 + a * 44.0;
      const relMs = 95 + s * 280;
      this.atkCoeff = 1 - Math.exp(-1 / ((atkMs / 1000) * this.sampleRate));
      this.relCoeff = 1 - Math.exp(-1 / ((relMs / 1000) * this.sampleRate));
      this.threshDb = -8 - s * 24;
      const ratio = 2.5 + s * 7.5;
      this.slope = 1 - 1 / ratio;
      this.makeupDb = s * 8.0;
    }
  }

  public reset(): void {
    this.toneL.resetState();
    this.toneR.resetState();
    this.env = 0;
  }

  private getCachedGain(gainDb: number): number {
    if (gainDb !== this.lastGainDb) {
      this.lastGainDb = gainDb;
      this.cachedGain = dbToLinear(gainDb);
    }
    return this.cachedGain;
  }

  public processMono(sample: number, levelDb: number): number {
    const level = Math.max(Math.abs(sample), 1e-8);
    this.env += (level - this.env) * (level > this.env ? this.atkCoeff : this.relCoeff);
    const envDb = linearToVuDb(this.env);
    const grDb = envDb > this.threshDb ? (envDb - this.threshDb) * this.slope : 0;
    const gain = this.getCachedGain(this.makeupDb + levelDb - grDb);
    return this.toneL.processSample(sample * gain);
  }

  public process(inL: number, inR: number, levelDb: number, out: StereoSamplePair): void {
    const level = Math.max(Math.abs(inL), Math.abs(inR), 1e-8);
    this.env += (level - this.env) * (level > this.env ? this.atkCoeff : this.relCoeff);
    const envDb = linearToVuDb(this.env);
    const grDb = envDb > this.threshDb ? (envDb - this.threshDb) * this.slope : 0;
    const gain = this.getCachedGain(this.makeupDb + levelDb - grDb);
    out.left = this.toneL.processSample(inL * gain);
    out.right = this.toneR.processSample(inR * gain);
  }
}

/**
 * DOD FX84 Milk Box (90s) — Optical/VCA pedal compressor with Cream/Hi-Expander sparkle.
 */
export class DodFx84MilkBoxDsp {
  private readonly lowL: BiquadFilter;
  private readonly lowR: BiquadFilter;
  private readonly hiExpL: BiquadFilter;
  private readonly hiExpR: BiquadFilter;
  private readonly atkCoeff: number;
  private env = 0;
  private lastLow = -1;
  private lastHi = -1;
  private lastCompAmt = NaN;
  private cachedRelCoeff = 0.0002;
  private cachedThreshDb = -17;
  private cachedSlope = 0.8;
  private cachedCompMakeupDb = 2.75;
  private lastGainDb = NaN;
  private cachedGain = 1;

  constructor(private readonly sampleRate: number) {
    this.atkCoeff = 1 - Math.exp(-1 / (0.006 * sampleRate));
    this.lowL = new BiquadFilter(sampleRate);
    this.lowR = new BiquadFilter(sampleRate);
    this.hiExpL = new BiquadFilter(sampleRate);
    this.hiExpR = new BiquadFilter(sampleRate);
    this.configure(0.5, 0.55, true);
  }

  public configure(lowPunch: number, hiExp: number, immediate = false): void {
    const l = Math.max(0, Math.min(1, lowPunch));
    const h = Math.max(0, Math.min(1, hiExp));
    if (immediate || Math.abs(l - this.lastLow) >= 0.005) {
      this.lastLow = l;
      this.lowL.setParameters('lowshelf', 140, 0.707, -3 + l * 8, immediate);
      this.lowR.setParameters('lowshelf', 140, 0.707, -3 + l * 8, immediate);
    }
    if (immediate || Math.abs(h - this.lastHi) >= 0.005) {
      this.lastHi = h;
      // Hi Expander restores bright top end when heavily compressed
      this.hiExpL.setParameters('highshelf', 3200, 0.707, h * 9.0, immediate);
      this.hiExpR.setParameters('highshelf', 3200, 0.707, h * 9.0, immediate);
    }
  }

  public reset(): void {
    this.lowL.resetState();
    this.lowR.resetState();
    this.hiExpL.resetState();
    this.hiExpR.resetState();
    this.env = 0;
  }

  private updateCompCache(compAmt: number): void {
    const c = Math.max(0, Math.min(1, compAmt));
    if (c !== this.lastCompAmt) {
      this.lastCompAmt = c;
      this.cachedRelCoeff = 1 - Math.exp(-1 / ((0.085 + c * 0.16) * this.sampleRate));
      this.cachedThreshDb = -6 - c * 22;
      this.cachedSlope = 1 - 1 / (2.0 + c * 6.0);
      this.cachedCompMakeupDb = c * 5.5;
    }
  }

  private getCachedGain(gainDb: number): number {
    if (gainDb !== this.lastGainDb) {
      this.lastGainDb = gainDb;
      this.cachedGain = dbToLinear(gainDb);
    }
    return this.cachedGain;
  }

  public processMono(sample: number, compAmt: number, levelDb: number): number {
    this.updateCompCache(compAmt);
    const level = Math.max(Math.abs(sample), 1e-8);
    this.env += (level - this.env) * (level > this.env ? this.atkCoeff : this.cachedRelCoeff);

    const envDb = linearToVuDb(this.env);
    const grDb = envDb > this.cachedThreshDb ? (envDb - this.cachedThreshDb) * this.cachedSlope : 0;
    const gain = this.getCachedGain(this.cachedCompMakeupDb + levelDb - grDb);
    return this.hiExpL.processSample(this.lowL.processSample(sample * gain));
  }

  public process(inL: number, inR: number, compAmt: number, levelDb: number, out: StereoSamplePair): void {
    this.updateCompCache(compAmt);
    const level = Math.max(Math.abs(inL), Math.abs(inR), 1e-8);
    this.env += (level - this.env) * (level > this.env ? this.atkCoeff : this.cachedRelCoeff);

    const envDb = linearToVuDb(this.env);
    const grDb = envDb > this.cachedThreshDb ? (envDb - this.cachedThreshDb) * this.cachedSlope : 0;
    const gain = this.getCachedGain(this.cachedCompMakeupDb + levelDb - grDb);

    out.left = this.hiExpL.processSample(this.lowL.processSample(inL * gain));
    out.right = this.hiExpR.processSample(this.lowR.processSample(inR * gain));
  }
}

