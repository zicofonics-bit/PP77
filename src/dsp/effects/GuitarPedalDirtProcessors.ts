import { scaleExpAlphaFrom48k } from '../../audio/AudioStandard';
import { BiquadFilter } from '../filters/BiquadFilter';
import { NOMINAL_0VU_INTERNAL } from '../preamps/TascamPreamp';
import type { StereoSamplePair } from './ProcessorRegistry';

function softClip(x: number, knee = 1.0): number {
  const ax = Math.abs(x);
  if (ax < 1e-12) return 0;
  return Math.tanh(x * knee) / Math.tanh(knee);
}

function diodeAsymClip(x: number, posDrive: number, negDrive: number): number {
  return x >= 0 ? Math.tanh(x * posDrive) : Math.tanh(x * negDrive);
}

class StereoDcBlocker {
  private readonly pole: number;
  private x1L = 0;
  private y1L = 0;
  private x1R = 0;
  private y1R = 0;

  constructor(sampleRate: number, cutoffHz = 8) {
    this.pole = Math.exp((-2 * Math.PI * cutoffHz) / Math.max(1000, sampleRate));
  }

  public reset(): void {
    this.x1L = 0;
    this.y1L = 0;
    this.x1R = 0;
    this.y1R = 0;
  }

  public processL(x: number): number {
    const y = x - this.x1L + this.pole * this.y1L;
    this.x1L = x;
    this.y1L = y;
    return y;
  }

  public processR(x: number): number {
    const y = x - this.x1R + this.pole * this.y1R;
    this.x1R = x;
    this.y1R = y;
    return y;
  }
}

export type PorCoCatDiodeMode = 0 | 1 | 2 | 3 | 4 | 5;
export type PorCoCatCapMode = 0 | 1 | 2;
export type PorCoCatOpAmpMode = 0 | 1 | 2;

export interface PorCoCatConfig {
  /** 0=Si 1N914 (RAT 79), 1=LED (Turbo), 2=Ge 1N34A (Dirty), 3=MOSFET (Fat), 4=Asimétrico (Si+LED), 5=Lift (Sin Diodos) */
  version: number;
  /** 0=Tight (10nF), 1=Stock (22nF), 2=Fat (100nF) */
  capMod: number;
  /** 0=LM308 (30pF Vintage), 1=LM308 (100pF Cream), 2=OP07 (Rápido) */
  opAmp: number;
  /** Ruetz mod 47Ω -> 1kΩ sweep (0..1) */
  ruetz: number;
  /** Reverse-acting passive Filter pot (0=brightest, 1=darkest) */
  filter: number;
  /** Immediate filter coefficient snap */
  immediate?: boolean;
}

/**
 * 1. D.I.Y. PorCo Cat (ProCo RAT Multi-Mod)
 * Modelado de circuito:
 * - Selector de capacitor de entrada (10nF Tight / 22nF Stock / 100nF Fat)
 * - Doble red RC de ganancia (47Ω+2.2µF / 560Ω+4.7µF) con Ruetz Mod continuo (47Ω→1kΩ)
 * - Op-Amp LM308 (30pF / 100pF slew-rate limiter) u OP07 rápido con oversampling 4×
 * - Conmutador de 6 topologías de diodos (Si 1N914, Turbo LED, Ge 1N34A Dirty, MOSFET, Asimétrico y Lift)
 * - Filtro pasivo inverso (1.5kΩ + 100kΩ·x^2.2 con 3.3nF) + buffer JFET 2N5458 + bloqueo DC
 */
export class ProCoRatDsp {
  private readonly hpPreL: BiquadFilter;
  private readonly hpPreR: BiquadFilter;
  private readonly fatBodyL: BiquadFilter;
  private readonly fatBodyR: BiquadFilter;
  private readonly ruetzShelfL: BiquadFilter;
  private readonly ruetzShelfR: BiquadFilter;
  private readonly postFilterL: BiquadFilter;
  private readonly postFilterR: BiquadFilter;
  private readonly dcBlocker: StereoDcBlocker;

  private lastVersion = -1;
  private lastCapMod = -1;
  private lastOpAmp = -1;
  private lastRuetz = -1;
  private lastFilterTone = -1;

  private currentVersion: PorCoCatDiodeMode = 0;
  private currentRuetz = 0;
  private maxSlewPerSubSample = 0.04;
  private readonly dsAlpha: number;

  // 4x oversampling & slew state
  private prevDriveInL = 0;
  private prevDriveInR = 0;
  private slewStateL = 0;
  private slewStateR = 0;
  private dsL1 = 0;
  private dsL2 = 0;
  private dsR1 = 0;
  private dsR2 = 0;
  private lastLevelDb = Number.NaN;
  private cachedTrim = 1;

  constructor(private readonly sampleRate: number) {
    this.hpPreL = new BiquadFilter(sampleRate);
    this.hpPreR = new BiquadFilter(sampleRate);
    this.fatBodyL = new BiquadFilter(sampleRate);
    this.fatBodyR = new BiquadFilter(sampleRate);
    this.ruetzShelfL = new BiquadFilter(sampleRate);
    this.ruetzShelfR = new BiquadFilter(sampleRate);
    this.postFilterL = new BiquadFilter(sampleRate);
    this.postFilterR = new BiquadFilter(sampleRate);
    this.dcBlocker = new StereoDcBlocker(sampleRate, 15);

    // 2-pole anti-imaging LPF at 4x sample rate (~18 kHz @ 48kHz)
    const osRate = Math.max(4000, sampleRate) * 4;
    const lpCutoff = Math.min(18500, sampleRate * 0.42);
    const omega = (2 * Math.PI * lpCutoff) / osRate;
    this.dsAlpha = omega / (1 + omega);

    this.configure(
      {
        version: 0,
        capMod: 1,
        opAmp: 0,
        ruetz: 0,
        filter: 0.38,
        immediate: true,
      },
      true
    );
  }

  public configure(filterOrConfig: number | PorCoCatConfig, immediateArg = false): void {
    const cfg: PorCoCatConfig =
      typeof filterOrConfig === 'number'
        ? {
            version: this.lastVersion < 0 ? 0 : this.lastVersion,
            capMod: this.lastCapMod < 0 ? 1 : this.lastCapMod,
            opAmp: this.lastOpAmp < 0 ? 0 : this.lastOpAmp,
            ruetz: this.lastRuetz < 0 ? 0 : this.lastRuetz,
            filter: filterOrConfig,
            immediate: immediateArg,
          }
        : filterOrConfig;

    const immediate = Boolean(cfg.immediate ?? immediateArg);
    const version = Math.max(0, Math.min(5, Math.round(cfg.version))) as PorCoCatDiodeMode;
    const capMod = Math.max(0, Math.min(2, Math.round(cfg.capMod))) as PorCoCatCapMode;
    const opAmp = Math.max(0, Math.min(2, Math.round(cfg.opAmp))) as PorCoCatOpAmpMode;
    const ruetz = Math.max(0, Math.min(1, cfg.ruetz));
    const fc = Math.max(0, Math.min(1, cfg.filter));

    this.currentVersion = version;
    this.lastVersion = version;
    this.currentRuetz = ruetz;

    // 1. Input coupling cap mod: 0=Tight (10nF), 1=Stock (22nF), 2=Fat (100nF)
    if (immediate || capMod !== this.lastCapMod) {
      this.lastCapMod = capMod;
      const hpHz = capMod === 0 ? 125 : capMod === 2 ? 32 : 68;
      this.hpPreL.setParameters('highpass', hpHz, 0.707, 0, immediate);
      this.hpPreR.setParameters('highpass', hpHz, 0.707, 0, immediate);

      if (capMod === 0) {
        this.fatBodyL.setParameters('peaking', 1450, 0.9, 1.8, immediate);
        this.fatBodyR.setParameters('peaking', 1450, 0.9, 1.8, immediate);
      } else if (capMod === 2) {
        this.fatBodyL.setParameters('peaking', 185, 0.78, 3.0, immediate);
        this.fatBodyR.setParameters('peaking', 185, 0.78, 3.0, immediate);
      } else {
        this.fatBodyL.setParameters('peaking', 900, 0.75, 0.4, immediate);
        this.fatBodyR.setParameters('peaking', 900, 0.75, 0.4, immediate);
      }
    }

    // 2. Op-Amp compensation & slew-rate profile at 4x oversampled rate
    if (immediate || opAmp !== this.lastOpAmp) {
      this.lastOpAmp = opAmp;
      const osRate = Math.max(4000, this.sampleRate) * 4;
      // Slew rate calibrated to real LM308 (~0.3 V/us relative to 0.65V Si diode Vf):
      // 0 = LM308 + 30pF (~110k/s), 1 = LM308 + 100pF Cream (~48k/s), 2 = OP07 Fast (~450k/s)
      const slewPerSec = opAmp === 1 ? 48000 : opAmp === 2 ? 450000 : 110000;
      this.maxSlewPerSubSample = slewPerSec / osRate;
    }

    // 3. Ruetz Mod (47Ω -> 1kΩ feedback leg): flattens high-mid RAT bark & opens low-mids
    if (immediate || Math.abs(ruetz - this.lastRuetz) >= 0.005) {
      this.lastRuetz = ruetz;
      // Stock (ruetz=0): +10.5 dB upper-mid shelf around 1250 Hz (47Ω + 2.2µF network)
      // Full Ruetz (ruetz=1): drops to +1.2 dB around 650 Hz (560Ω + 4.7µF dominance)
      const shelfFreq = 1250 - ruetz * 600;
      const shelfGainDb = 10.5 - ruetz * 9.3;
      this.ruetzShelfL.setParameters('highshelf', shelfFreq, 0.72, shelfGainDb, immediate);
      this.ruetzShelfR.setParameters('highshelf', shelfFreq, 0.72, shelfGainDb, immediate);
    }

    // 4. Reverse-acting passive Filter: fc = 1 / (2π * (1.5k + 100k*fc^2.2) * 3.3nF)
    if (immediate || Math.abs(fc - this.lastFilterTone) >= 0.004) {
      this.lastFilterTone = fc;
      const resistanceOhm = 1500 + 100000 * Math.pow(fc, 2.2);
      const rawCutoff = 1 / (2 * Math.PI * resistanceOhm * 3.3e-9);
      const cutoffHz = Math.max(475, Math.min(13500, rawCutoff));
      this.postFilterL.setParameters('lowpass', cutoffHz, 0.68, 0, immediate);
      this.postFilterR.setParameters('lowpass', cutoffHz, 0.68, 0, immediate);
    }
  }

  public reset(): void {
    this.hpPreL.resetState();
    this.hpPreR.resetState();
    this.fatBodyL.resetState();
    this.fatBodyR.resetState();
    this.ruetzShelfL.resetState();
    this.ruetzShelfR.resetState();
    this.postFilterL.resetState();
    this.postFilterR.resetState();
    this.dcBlocker.reset();
    this.prevDriveInL = 0;
    this.prevDriveInR = 0;
    this.slewStateL = 0;
    this.slewStateR = 0;
    this.dsL1 = 0;
    this.dsL2 = 0;
    this.dsR1 = 0;
    this.dsR2 = 0;
  }

  private clipDiodeStage(x: number, version: PorCoCatDiodeMode): number {
    // Op-amp rail limit (~±4.6 normalized) before/around passive diode clipping
    const rail = 4.6 * Math.tanh(x / 4.6);

    switch (version) {
      case 0: {
        // Si 1N914 (RAT 79): Vf ~0.65V symmetrical crisp hard wall + slight knee
        const thresh = 0.66;
        const clamped = Math.max(-thresh, Math.min(thresh, rail));
        const clipped = 0.72 * (thresh * Math.tanh(rail / thresh)) + 0.28 * clamped;
        return clipped * 1.18;
      }
      case 1: {
        // Red LEDs (Turbo RAT): Vf ~1.75V high headroom, punchy, louder output
        const thresh = 1.65;
        const clamped = Math.max(-thresh, Math.min(thresh, rail));
        const clipped = 0.76 * (thresh * Math.tanh(rail / thresh)) + 0.24 * clamped;
        return clipped * 0.72;
      }
      case 2: {
        // Germanium 1N34A (You Dirty RAT): Vf ~0.30V early soft fuzzy compression
        const thresh = 0.36;
        const clipped = thresh * Math.tanh((rail * 1.25) / thresh);
        return clipped * 1.48;
      }
      case 3: {
        // MOSFET 2N7000 (Fat RAT / Boutique): Vf ~1.15V quadratic amp-like knee
        const thresh = 1.15;
        const u = rail / thresh;
        const clipped = thresh * (u / (1 + Math.abs(u) * 0.85 + 0.15 * u * u));
        return clipped * 0.96;
      }
      case 4: {
        // Asymmetric DIY (Si 1N914 + Red LED): strong 2nd harmonic even-order saturation
        const posThresh = 0.62;
        const negThresh = 1.48;
        const clipped =
          rail >= 0
            ? posThresh * Math.tanh((rail * 1.15) / posThresh)
            : negThresh * Math.tanh((rail * 0.92) / negThresh);
        return clipped * 0.96;
      }
      case 5:
      default: {
        // Diode Lift: diodes disconnected, pure LM308/OP07 rail clipping + open dynamics
        const openRail = 3.2 * Math.tanh(rail / 3.2);
        return openRail * 0.56;
      }
    }
  }

  private processChannelSample(
    sample: number,
    isLeft: boolean,
    dist: number,
    trim: number
  ): number {
    const hpPre = isLeft ? this.hpPreL : this.hpPreR;
    const fatBody = isLeft ? this.fatBodyL : this.fatBodyR;
    const ruetzShelf = isLeft ? this.ruetzShelfL : this.ruetzShelfR;
    const postFilter = isLeft ? this.postFilterL : this.postFilterR;

    const ref = NOMINAL_0VU_INTERNAL * 1.4;
    const pre = ruetzShelf.processSample(fatBody.processSample(hpPre.processSample(sample)));

    // Distortion pot + Ruetz attenuation factor
    const gain = (1.5 + dist * 32.0) * (1 - 0.54 * this.currentRuetz);
    const targetDrive = (pre / ref) * gain;

    const prevIn = isLeft ? this.prevDriveInL : this.prevDriveInR;
    let slew = isLeft ? this.slewStateL : this.slewStateR;
    let ds1 = isLeft ? this.dsL1 : this.dsR1;
    let ds2 = isLeft ? this.dsL2 : this.dsR2;

    const maxSlew = this.maxSlewPerSubSample;
    const alpha = this.dsAlpha;
    const version = this.currentVersion;

    // 4x oversampled slew-rate limiter + diode clipper + anti-imaging filter
    for (let k = 1; k <= 4; k++) {
      const interp = prevIn + (targetDrive - prevIn) * (k * 0.25);
      const delta = interp - slew;
      if (delta > maxSlew) {
        slew += maxSlew;
      } else if (delta < -maxSlew) {
        slew -= maxSlew;
      } else {
        slew = interp;
      }
      const shaped = this.clipDiodeStage(slew, version);
      ds1 += (shaped - ds1) * alpha;
      ds2 += (ds1 - ds2) * alpha;
    }

    if (isLeft) {
      this.prevDriveInL = targetDrive;
      this.slewStateL = slew;
      this.dsL1 = ds1;
      this.dsL2 = ds2;
    } else {
      this.prevDriveInR = targetDrive;
      this.slewStateR = slew;
      this.dsR1 = ds1;
      this.dsR2 = ds2;
    }

    // 2N5458 JFET source-follower subtle warmth + passive reverse filter + DC block
    const jfetWarm = ds2 + 0.035 * Math.tanh(ds2) * Math.abs(ds2);
    const filtered = postFilter.processSample(jfetWarm * ref * 0.88);
    const out = (isLeft ? this.dcBlocker.processL(filtered) : this.dcBlocker.processR(filtered)) * trim;
    return Number.isFinite(out) ? out : 0;
  }

  private getTrim(levelDb: number): number {
    if (levelDb !== this.lastLevelDb) {
      this.lastLevelDb = levelDb;
      this.cachedTrim = Math.pow(10, levelDb / 20);
    }
    return this.cachedTrim;
  }

  public processMono(sample: number, dist: number, levelDb: number): number {
    const trim = this.getTrim(levelDb);
    return this.processChannelSample(sample, true, dist, trim);
  }

  public process(inL: number, inR: number, dist: number, levelDb: number, out: StereoSamplePair): void {
    const trim = this.getTrim(levelDb);
    out.left = this.processChannelSample(inL, true, dist, trim);
    out.right = this.processChannelSample(inR, false, dist, trim);
  }
}

/**
 * 2. BOSS SD-1 (1981) — Asymmetric diode overdrive with focused midrange.
 */
export class BossSd1Dsp {
  private readonly preHpL: BiquadFilter;
  private readonly preHpR: BiquadFilter;
  private readonly midL: BiquadFilter;
  private readonly midR: BiquadFilter;
  private readonly toneL: BiquadFilter;
  private readonly toneR: BiquadFilter;
  private readonly dcBlocker: StereoDcBlocker;
  private lastTone = -1;
  private lastLevelDb = Number.NaN;
  private cachedTrim = 1;

  constructor(sampleRate: number) {
    this.preHpL = new BiquadFilter(sampleRate);
    this.preHpR = new BiquadFilter(sampleRate);
    this.midL = new BiquadFilter(sampleRate);
    this.midR = new BiquadFilter(sampleRate);
    this.toneL = new BiquadFilter(sampleRate);
    this.toneR = new BiquadFilter(sampleRate);
    this.dcBlocker = new StereoDcBlocker(sampleRate);

    this.preHpL.setParameters('highpass', 110, 0.707, 0, true);
    this.preHpR.setParameters('highpass', 110, 0.707, 0, true);
    this.midL.setParameters('peaking', 780, 0.95, 5.5, true);
    this.midR.setParameters('peaking', 780, 0.95, 5.5, true);
    this.configure(0.55, true);
  }

  public configure(tone: number, immediate = false): void {
    const t = Math.max(0, Math.min(1, tone));
    if (!immediate && Math.abs(t - this.lastTone) < 0.005) return;
    this.lastTone = t;
    const hz = 1200 + t * 5600;
    this.toneL.setParameters('lowpass', hz, 0.707, 0, immediate);
    this.toneR.setParameters('lowpass', hz, 0.707, 0, immediate);
  }

  public reset(): void {
    this.preHpL.resetState();
    this.preHpR.resetState();
    this.midL.resetState();
    this.midR.resetState();
    this.toneL.resetState();
    this.toneR.resetState();
    this.dcBlocker.reset();
  }

  private shapeSample(
    s: number,
    isLeft: boolean,
    preHp: BiquadFilter,
    mid: BiquadFilter,
    tone: BiquadFilter,
    drive: number,
    trim: number
  ): number {
    const ref = NOMINAL_0VU_INTERNAL * 1.6;
    const pre = mid.processSample(preHp.processSample(s));
    const x = (pre / ref) * (1.3 + drive * 12.0);
    // Asymmetric 2:1 diode clipping + slight clean blend inside SD-1 feedback loop
    const asym = diodeAsymClip(x + 0.06, 1.35, 0.85) - 0.08082391589742388;
    const mixed = asym * 0.8 + Math.tanh(x * 0.3) * 0.2;
    const shaped = tone.processSample(mixed * ref) * trim;
    return isLeft ? this.dcBlocker.processL(shaped) : this.dcBlocker.processR(shaped);
  }

  private getTrim(levelDb: number): number {
    if (levelDb !== this.lastLevelDb) {
      this.lastLevelDb = levelDb;
      this.cachedTrim = Math.pow(10, levelDb / 20);
    }
    return this.cachedTrim;
  }

  public processMono(sample: number, drive: number, levelDb: number): number {
    return this.shapeSample(sample, true, this.preHpL, this.midL, this.toneL, drive, this.getTrim(levelDb));
  }

  public process(inL: number, inR: number, drive: number, levelDb: number, out: StereoSamplePair): void {
    const trim = this.getTrim(levelDb);
    out.left = this.shapeSample(inL, true, this.preHpL, this.midL, this.toneL, drive, trim);
    out.right = this.shapeSample(inR, false, this.preHpR, this.midR, this.toneR, drive, trim);
  }
}

/**
 * 3. BOSS DS-2 Turbo Distortion (1987) — Turbo I (classic) & Turbo II (fierce mid boost).
 */
export class BossDs2Dsp {
  private readonly turboMidL: BiquadFilter;
  private readonly turboMidR: BiquadFilter;
  private readonly toneL: BiquadFilter;
  private readonly toneR: BiquadFilter;
  private lastMode = -1;
  private lastTone = -1;
  private lastLevelDb = Number.NaN;
  private cachedTrim = 1;

  constructor(sampleRate: number) {
    this.turboMidL = new BiquadFilter(sampleRate);
    this.turboMidR = new BiquadFilter(sampleRate);
    this.toneL = new BiquadFilter(sampleRate);
    this.toneR = new BiquadFilter(sampleRate);
    this.configure(0, 0.55, true);
  }

  public configure(turboMode: number, tone: number, immediate = false): void {
    const mode = turboMode >= 0.5 ? 1 : 0;
    const t = Math.max(0, Math.min(1, tone));
    if (!immediate && mode === this.lastMode && Math.abs(t - this.lastTone) < 0.005) return;
    this.lastMode = mode;
    this.lastTone = t;

    const midGain = mode === 1 ? 8.5 : 1.5;
    const midFreq = mode === 1 ? 880 : 1200;
    this.turboMidL.setParameters('peaking', midFreq, mode === 1 ? 1.3 : 0.8, midGain, immediate);
    this.turboMidR.setParameters('peaking', midFreq, mode === 1 ? 1.3 : 0.8, midGain, immediate);
    this.toneL.setParameters('lowpass', 1300 + t * 5900, 0.75, 0, immediate);
    this.toneR.setParameters('lowpass', 1300 + t * 5900, 0.75, 0, immediate);
  }

  public reset(): void {
    this.turboMidL.resetState();
    this.turboMidR.resetState();
    this.toneL.resetState();
    this.toneR.resetState();
  }

  private shapeSample(s: number, mid: BiquadFilter, tone: BiquadFilter, dist: number, mode: number, trim: number): number {
    const ref = NOMINAL_0VU_INTERNAL * 1.4;
    const pre = mid.processSample(s);
    const gain = (mode >= 0.5 ? 2.4 : 1.8) + dist * 24.0;
    const x = (pre / ref) * gain;
    const clipped = softClip(x, 1.8) * 0.7 + Math.tanh(x * 1.6) * 0.3;
    return tone.processSample(clipped * ref * 0.85) * trim;
  }

  private getTrim(levelDb: number): number {
    if (levelDb !== this.lastLevelDb) {
      this.lastLevelDb = levelDb;
      this.cachedTrim = Math.pow(10, levelDb / 20);
    }
    return this.cachedTrim;
  }

  public processMono(sample: number, turboMode: number, dist: number, levelDb: number): number {
    return this.shapeSample(sample, this.turboMidL, this.toneL, dist, turboMode, this.getTrim(levelDb));
  }

  public process(inL: number, inR: number, turboMode: number, dist: number, levelDb: number, out: StereoSamplePair): void {
    const trim = this.getTrim(levelDb);
    out.left = this.shapeSample(inL, this.turboMidL, this.toneL, dist, turboMode, trim);
    out.right = this.shapeSample(inR, this.turboMidR, this.toneR, dist, turboMode, trim);
  }
}

/**
 * 4. BOSS HM-2 Heavy Metal (1983) — Extreme clipping + signature Low/High Chainsaw EQ.
 */
export class BossHm2Dsp {
  private readonly lowEqL: BiquadFilter;
  private readonly lowEqR: BiquadFilter;
  private readonly midSawL: BiquadFilter;
  private readonly midSawR: BiquadFilter;
  private readonly highEqL: BiquadFilter;
  private readonly highEqR: BiquadFilter;
  private readonly dcBlocker: StereoDcBlocker;
  private static readonly TANH_004 = Math.tanh(0.04);
  private lastLow = -1;
  private lastHigh = -1;
  private lastLevelDb = Number.NaN;
  private cachedTrim = 1;

  constructor(sampleRate: number) {
    this.lowEqL = new BiquadFilter(sampleRate);
    this.lowEqR = new BiquadFilter(sampleRate);
    this.midSawL = new BiquadFilter(sampleRate);
    this.midSawR = new BiquadFilter(sampleRate);
    this.highEqL = new BiquadFilter(sampleRate);
    this.highEqR = new BiquadFilter(sampleRate);
    this.dcBlocker = new StereoDcBlocker(sampleRate);
    this.configure(0.85, 0.85, true);
  }

  public configure(lowEq: number, highEq: number, immediate = false): void {
    const l = Math.max(0, Math.min(1, lowEq));
    const h = Math.max(0, Math.min(1, highEq));
    if (!immediate && Math.abs(l - this.lastLow) < 0.005 && Math.abs(h - this.lastHigh) < 0.005) return;
    this.lastLow = l;
    this.lastHigh = h;

    const lowDb = -8 + l * 22; // -8 to +14 dB @ 92 Hz
    const sawDb = -4 + h * 18; // iconic 1.15 kHz HM-2 grind
    const highDb = -8 + h * 20; // high edge @ 3.1 kHz
    this.lowEqL.setParameters('peaking', 92, 0.9, lowDb, immediate);
    this.lowEqR.setParameters('peaking', 92, 0.9, lowDb, immediate);
    this.midSawL.setParameters('peaking', 1150, 1.4, sawDb, immediate);
    this.midSawR.setParameters('peaking', 1150, 1.4, sawDb, immediate);
    this.highEqL.setParameters('peaking', 3100, 1.1, highDb, immediate);
    this.highEqR.setParameters('peaking', 3100, 1.1, highDb, immediate);
  }

  public reset(): void {
    this.lowEqL.resetState();
    this.lowEqR.resetState();
    this.midSawL.resetState();
    this.midSawR.resetState();
    this.highEqL.resetState();
    this.highEqR.resetState();
    this.dcBlocker.reset();
  }

  private shapeSample(
    s: number,
    isLeft: boolean,
    lowF: BiquadFilter,
    sawF: BiquadFilter,
    highF: BiquadFilter,
    dist: number,
    trim: number
  ): number {
    const ref = NOMINAL_0VU_INTERNAL * 1.3;
    const x = (s / ref) * (3.0 + dist * 34.0);
    // Double cascaded hard op-amp clip
    const st1 = Math.tanh(x);
    const st2 = Math.tanh(st1 * 2.4 + 0.04) - BossHm2Dsp.TANH_004;
    const eq = highF.processSample(sawF.processSample(lowF.processSample(st2 * ref * 0.65)));
    const limited = Math.tanh(eq / (ref * 2.4)) * (ref * 2.4) * trim;
    return isLeft ? this.dcBlocker.processL(limited) : this.dcBlocker.processR(limited);
  }

  private getTrim(levelDb: number): number {
    if (levelDb !== this.lastLevelDb) {
      this.lastLevelDb = levelDb;
      this.cachedTrim = Math.pow(10, levelDb / 20);
    }
    return this.cachedTrim;
  }

  public processMono(sample: number, dist: number, levelDb: number): number {
    return this.shapeSample(sample, true, this.lowEqL, this.midSawL, this.highEqL, dist, this.getTrim(levelDb));
  }

  public process(inL: number, inR: number, dist: number, levelDb: number, out: StereoSamplePair): void {
    const trim = this.getTrim(levelDb);
    out.left = this.shapeSample(inL, true, this.lowEqL, this.midSawL, this.highEqL, dist, trim);
    out.right = this.shapeSample(inR, false, this.lowEqR, this.midSawR, this.highEqR, dist, trim);
  }
}

/**
 * 5. EHX Russian Big Muff (1990) — Dense green-Russian fuzz, abundant bass, long sustain, scoop Tone.
 */
export class EhxRussianBigMuffDsp {
  private readonly lowBoostL: BiquadFilter;
  private readonly lowBoostR: BiquadFilter;
  private readonly toneLpL: BiquadFilter;
  private readonly toneLpR: BiquadFilter;
  private readonly toneHpL: BiquadFilter;
  private readonly toneHpR: BiquadFilter;
  private lastLevelDb = Number.NaN;
  private cachedTrim = 1;

  constructor(sampleRate: number) {
    this.lowBoostL = new BiquadFilter(sampleRate);
    this.lowBoostR = new BiquadFilter(sampleRate);
    this.toneLpL = new BiquadFilter(sampleRate);
    this.toneLpR = new BiquadFilter(sampleRate);
    this.toneHpL = new BiquadFilter(sampleRate);
    this.toneHpR = new BiquadFilter(sampleRate);

    this.lowBoostL.setParameters('lowshelf', 140, 0.707, 4.5, true);
    this.lowBoostR.setParameters('lowshelf', 140, 0.707, 4.5, true);
    this.toneLpL.setParameters('lowpass', 480, 0.65, 0, true);
    this.toneLpR.setParameters('lowpass', 480, 0.65, 0, true);
    this.toneHpL.setParameters('highpass', 1250, 0.65, 0, true);
    this.toneHpR.setParameters('highpass', 1250, 0.65, 0, true);
  }

  public reset(): void {
    this.lowBoostL.resetState();
    this.lowBoostR.resetState();
    this.toneLpL.resetState();
    this.toneLpR.resetState();
    this.toneHpL.resetState();
    this.toneHpR.resetState();
  }

  private shapeSample(
    s: number,
    lowB: BiquadFilter,
    lp: BiquadFilter,
    hp: BiquadFilter,
    sustain: number,
    tone: number,
    trim: number
  ): number {
    const ref = NOMINAL_0VU_INTERNAL * 1.4;
    const bassHeavy = lowB.processSample(s);
    const x1 = (bassHeavy / ref) * (2.5 + sustain * 32.0);
    // Two cascaded Muff clipping gain stages
    const stage1 = Math.tanh(x1);
    const stage2 = Math.tanh(stage1 * (2.6 + sustain * 3.5));
    const lpSig = lp.processSample(stage2);
    const hpSig = hp.processSample(stage2);
    // Passive Muff tone stack crossfade (creates natural midrange scoop at 0.5)
    const t = Math.max(0, Math.min(1, tone));
    const voiced = lpSig * (1 - t) * 1.25 + hpSig * t * 1.15;
    return voiced * ref * 0.9 * trim;
  }

  private getTrim(levelDb: number): number {
    if (levelDb !== this.lastLevelDb) {
      this.lastLevelDb = levelDb;
      this.cachedTrim = Math.pow(10, levelDb / 20);
    }
    return this.cachedTrim;
  }

  public processMono(sample: number, sustain: number, tone: number, levelDb: number): number {
    return this.shapeSample(sample, this.lowBoostL, this.toneLpL, this.toneHpL, sustain, tone, this.getTrim(levelDb));
  }

  public process(inL: number, inR: number, sustain: number, tone: number, levelDb: number, out: StereoSamplePair): void {
    const trim = this.getTrim(levelDb);
    out.left = this.shapeSample(inL, this.lowBoostL, this.toneLpL, this.toneHpL, sustain, tone, trim);
    out.right = this.shapeSample(inR, this.lowBoostR, this.toneLpR, this.toneHpR, sustain, tone, trim);
  }
}

/**
 * 6. Z.Vex Fuzz Factory (1995) — Experimental oscillating, gated & feedback fuzz.
 */
export class ZvexFuzzFactoryDsp {
  private oscPhase = 0;
  private fbStateL = 0;
  private fbStateR = 0;
  private envL = 0;
  private envR = 0;
  private readonly postToneL: BiquadFilter;
  private readonly postToneR: BiquadFilter;
  private readonly dcBlocker: StereoDcBlocker;
  private readonly envAlpha: number;
  private lastLevelDb = Number.NaN;
  private cachedTrim = 1;

  constructor(private readonly sampleRate: number) {
    this.envAlpha = scaleExpAlphaFrom48k(0.015, sampleRate);
    this.postToneL = new BiquadFilter(sampleRate);
    this.postToneR = new BiquadFilter(sampleRate);
    this.dcBlocker = new StereoDcBlocker(sampleRate);
    this.postToneL.setParameters('lowpass', 4600, 0.75, 0, true);
    this.postToneR.setParameters('lowpass', 4600, 0.75, 0, true);
  }

  public reset(): void {
    this.oscPhase = 0;
    this.fbStateL = 0;
    this.fbStateR = 0;
    this.envL = 0;
    this.envR = 0;
    this.postToneL.resetState();
    this.postToneR.resetState();
    this.dcBlocker.reset();
  }

  private processChannel(
    s: number,
    isLeft: boolean,
    gate: number,
    comp: number,
    drive: number,
    stab: number,
    trim: number
  ): number {
    const ref = NOMINAL_0VU_INTERNAL * 1.4;
    const absIn = Math.abs(s) / ref;
    const env = isLeft
      ? (this.envL += (absIn - this.envL) * this.envAlpha)
      : (this.envR += (absIn - this.envR) * this.envAlpha);

    // Starved voltage instability: when stab < 0.75, controllable oscillation/pitch sag appears
    const instability = Math.max(0, 0.78 - stab) / 0.78;
    if (isLeft) {
      const oscHz = 180 + stab * 950 + env * 420;
      this.oscPhase += (2 * Math.PI * oscHz) / this.sampleRate;
      if (this.oscPhase > 2 * Math.PI) this.oscPhase -= 2 * Math.PI;
    }

    const gateThresh = gate * 0.45;
    const gateFactor = gate > 0.05 ? Math.max(0, Math.min(1, (env - gateThresh * 0.5) / Math.max(0.04, gateThresh * 0.6))) : 1;

    const fb = isLeft ? this.fbStateL : this.fbStateR;
    const sag = 1.0 - comp * 0.55 * Math.min(1, env);
    const oscInject = instability * 0.22 * Math.sin(this.oscPhase) * (1 - Math.min(0.85, env * 0.9));
    const gain = 2.0 + drive * 36.0;
    const x = ((s / ref) * sag + fb * (0.35 * instability + 0.12) + oscInject) * gain;
    const fuzzed = diodeAsymClip(x + comp * 0.25, 1.4, 0.9) - diodeAsymClip(comp * 0.25, 1.4, 0.9);
    const gated = fuzzed * (gate > 0.05 ? gateFactor : 1);

    if (isLeft) {
      this.fbStateL = gated * 0.45;
      return this.dcBlocker.processL(this.postToneL.processSample(gated * ref * 0.85) * trim);
    } else {
      this.fbStateR = gated * 0.45;
      return this.dcBlocker.processR(this.postToneR.processSample(gated * ref * 0.85) * trim);
    }
  }

  private getTrim(levelDb: number): number {
    if (levelDb !== this.lastLevelDb) {
      this.lastLevelDb = levelDb;
      this.cachedTrim = Math.pow(10, levelDb / 20);
    }
    return this.cachedTrim;
  }

  public processMono(sample: number, gate: number, comp: number, drive: number, stab: number, levelDb: number): number {
    return this.processChannel(sample, true, gate, comp, drive, stab, this.getTrim(levelDb));
  }

  public process(
    inL: number,
    inR: number,
    gate: number,
    comp: number,
    drive: number,
    stab: number,
    levelDb: number,
    out: StereoSamplePair
  ): void {
    const trim = this.getTrim(levelDb);
    out.left = this.processChannel(inL, true, gate, comp, drive, stab, trim);
    out.right = this.processChannel(inR, false, gate, comp, drive, stab, trim);
  }
}

/**
 * 7. Marshall ShredMaster (1991) — High-gain British distortion with Bass, Contour, Treble.
 */
export class MarshallShredMasterDsp {
  private readonly bassL: BiquadFilter;
  private readonly bassR: BiquadFilter;
  private readonly contourL: BiquadFilter;
  private readonly contourR: BiquadFilter;
  private readonly trebleL: BiquadFilter;
  private readonly trebleR: BiquadFilter;
  private readonly dcBlocker: StereoDcBlocker;
  private static readonly TANH_005 = Math.tanh(0.05);
  private lastBass = -1;
  private lastContour = -1;
  private lastTreble = -1;
  private lastLevelDb = Number.NaN;
  private cachedTrim = 1;

  constructor(sampleRate: number) {
    this.bassL = new BiquadFilter(sampleRate);
    this.bassR = new BiquadFilter(sampleRate);
    this.contourL = new BiquadFilter(sampleRate);
    this.contourR = new BiquadFilter(sampleRate);
    this.trebleL = new BiquadFilter(sampleRate);
    this.trebleR = new BiquadFilter(sampleRate);
    this.dcBlocker = new StereoDcBlocker(sampleRate);
    this.configure(0.6, 0.5, 0.6, true);
  }

  public configure(bass: number, contour: number, treble: number, immediate = false): void {
    const b = Math.max(0, Math.min(1, bass));
    const c = Math.max(0, Math.min(1, contour));
    const t = Math.max(0, Math.min(1, treble));
    if (
      !immediate &&
      Math.abs(b - this.lastBass) < 0.005 &&
      Math.abs(c - this.lastContour) < 0.005 &&
      Math.abs(t - this.lastTreble) < 0.005
    ) {
      return;
    }
    this.lastBass = b;
    this.lastContour = c;
    this.lastTreble = t;

    this.bassL.setParameters('lowshelf', 140, 0.707, -6 + b * 14, immediate);
    this.bassR.setParameters('lowshelf', 140, 0.707, -6 + b * 14, immediate);
    // Contour sweeps midrange scoop vs punch
    const contourFreq = 350 + c * 1150;
    const contourGain = 4.5 - c * 14.5;
    this.contourL.setParameters('peaking', contourFreq, 1.1, contourGain, immediate);
    this.contourR.setParameters('peaking', contourFreq, 1.1, contourGain, immediate);
    this.trebleL.setParameters('highshelf', 2800, 0.707, -6 + t * 13, immediate);
    this.trebleR.setParameters('highshelf', 2800, 0.707, -6 + t * 13, immediate);
  }

  public reset(): void {
    this.bassL.resetState();
    this.bassR.resetState();
    this.contourL.resetState();
    this.contourR.resetState();
    this.trebleL.resetState();
    this.trebleR.resetState();
    this.dcBlocker.reset();
  }

  private shapeSample(
    s: number,
    isLeft: boolean,
    bassF: BiquadFilter,
    contF: BiquadFilter,
    trebF: BiquadFilter,
    gainCtrl: number,
    trim: number
  ): number {
    const ref = NOMINAL_0VU_INTERNAL * 1.4;
    const x = (s / ref) * (2.0 + gainCtrl * 28.0);
    const st1 = Math.tanh(x * 0.85);
    const st2 = Math.tanh(st1 * 2.2 + 0.05) - MarshallShredMasterDsp.TANH_005;
    const shaped = trebF.processSample(contF.processSample(bassF.processSample(st2 * ref * 0.85))) * trim;
    return isLeft ? this.dcBlocker.processL(shaped) : this.dcBlocker.processR(shaped);
  }

  private getTrim(levelDb: number): number {
    if (levelDb !== this.lastLevelDb) {
      this.lastLevelDb = levelDb;
      this.cachedTrim = Math.pow(10, levelDb / 20);
    }
    return this.cachedTrim;
  }

  public processMono(sample: number, gain: number, levelDb: number): number {
    return this.shapeSample(sample, true, this.bassL, this.contourL, this.trebleL, gain, this.getTrim(levelDb));
  }

  public process(inL: number, inR: number, gain: number, levelDb: number, out: StereoSamplePair): void {
    const trim = this.getTrim(levelDb);
    out.left = this.shapeSample(inL, true, this.bassL, this.contourL, this.trebleL, gain, trim);
    out.right = this.shapeSample(inR, false, this.bassR, this.contourR, this.trebleR, gain, trim);
  }
}

/**
 * 8. DOD FX69 Grunge (1993) — Compressed, hyper-saturated distortion with Butt & Face EQ.
 */
export class DodFx69GrungeDsp {
  private readonly buttL: BiquadFilter;
  private readonly buttR: BiquadFilter;
  private readonly faceL: BiquadFilter;
  private readonly faceR: BiquadFilter;
  private compEnvL = 0;
  private compEnvR = 0;
  private readonly envAlpha: number;
  private lastButt = -1;
  private lastFace = -1;
  private lastLevelDb = Number.NaN;
  private cachedTrim = 1;

  constructor(sampleRate: number) {
    this.envAlpha = scaleExpAlphaFrom48k(0.02, sampleRate);
    this.buttL = new BiquadFilter(sampleRate);
    this.buttR = new BiquadFilter(sampleRate);
    this.faceL = new BiquadFilter(sampleRate);
    this.faceR = new BiquadFilter(sampleRate);
    this.configure(0.65, 0.7, true);
  }

  public configure(butt: number, face: number, immediate = false): void {
    const b = Math.max(0, Math.min(1, butt));
    const f = Math.max(0, Math.min(1, face));
    if (!immediate && Math.abs(b - this.lastButt) < 0.005 && Math.abs(f - this.lastFace) < 0.005) return;
    this.lastButt = b;
    this.lastFace = f;

    this.buttL.setParameters('lowshelf', 120, 0.707, -6 + b * 15, immediate);
    this.buttR.setParameters('lowshelf', 120, 0.707, -6 + b * 15, immediate);
    this.faceL.setParameters('peaking', 2600, 1.1, -6 + f * 15, immediate);
    this.faceR.setParameters('peaking', 2600, 1.1, -6 + f * 15, immediate);
  }

  public reset(): void {
    this.buttL.resetState();
    this.buttR.resetState();
    this.faceL.resetState();
    this.faceR.resetState();
    this.compEnvL = 0;
    this.compEnvR = 0;
  }

  private shapeSample(s: number, isLeft: boolean, grunge: number, trim: number): number {
    const ref = NOMINAL_0VU_INTERNAL * 1.3;
    const ax = Math.abs(s) / ref;
    const env = isLeft
      ? (this.compEnvL += (ax - this.compEnvL) * this.envAlpha)
      : (this.compEnvR += (ax - this.compEnvR) * this.envAlpha);
    // Strong pre-compression + harsh dual stage distortion
    const compGain = 1.0 / (0.25 + env * 1.6);
    const x = (s / ref) * compGain * (3.5 + grunge * 30.0);
    const harsh = Math.tanh(x) * 0.55 + Math.max(-0.85, Math.min(0.85, x * 0.5)) * 0.45;
    const eq = isLeft
      ? this.faceL.processSample(this.buttL.processSample(harsh * ref * 0.75))
      : this.faceR.processSample(this.buttR.processSample(harsh * ref * 0.75));
    return eq * trim;
  }

  private getTrim(levelDb: number): number {
    if (levelDb !== this.lastLevelDb) {
      this.lastLevelDb = levelDb;
      this.cachedTrim = Math.pow(10, levelDb / 20);
    }
    return this.cachedTrim;
  }

  public processMono(sample: number, grunge: number, levelDb: number): number {
    return this.shapeSample(sample, true, grunge, this.getTrim(levelDb));
  }

  public process(inL: number, inR: number, grunge: number, levelDb: number, out: StereoSamplePair): void {
    const trim = this.getTrim(levelDb);
    out.left = this.shapeSample(inL, true, grunge, trim);
    out.right = this.shapeSample(inR, false, grunge, trim);
  }
}

/**
 * 9. Z.Vex Woolly Mammoth — Sub-heavy bass fuzz with Pinch (PWM/gate) & Wool EQ.
 */
export class ZvexWoollyMammothDsp {
  private readonly subKeepL: BiquadFilter;
  private readonly subKeepR: BiquadFilter;
  private readonly eqFilterL: BiquadFilter;
  private readonly eqFilterR: BiquadFilter;
  private readonly dcBlocker: StereoDcBlocker;
  private envL = 0;
  private envR = 0;
  private readonly envAlpha: number;
  private lastEq = -1;
  private lastLevelDb = Number.NaN;
  private cachedTrim = 1;

  constructor(sampleRate: number) {
    this.envAlpha = scaleExpAlphaFrom48k(0.012, sampleRate);
    this.subKeepL = new BiquadFilter(sampleRate);
    this.subKeepR = new BiquadFilter(sampleRate);
    this.eqFilterL = new BiquadFilter(sampleRate);
    this.eqFilterR = new BiquadFilter(sampleRate);
    this.dcBlocker = new StereoDcBlocker(sampleRate);

    this.subKeepL.setParameters('lowshelf', 110, 0.707, 6.5, true);
    this.subKeepR.setParameters('lowshelf', 110, 0.707, 6.5, true);
    this.configure(0.55, true);
  }

  public configure(eqControl: number, immediate = false): void {
    const eq = Math.max(0, Math.min(1, eqControl));
    if (!immediate && Math.abs(eq - this.lastEq) < 0.005) return;
    this.lastEq = eq;
    const hz = 420 + eq * 4200;
    this.eqFilterL.setParameters('lowpass', hz, 0.8, 0, immediate);
    this.eqFilterR.setParameters('lowpass', hz, 0.8, 0, immediate);
  }

  public reset(): void {
    this.subKeepL.resetState();
    this.subKeepR.resetState();
    this.eqFilterL.resetState();
    this.eqFilterR.resetState();
    this.dcBlocker.reset();
    this.envL = 0;
    this.envR = 0;
  }

  private shapeSample(s: number, isLeft: boolean, pinch: number, wool: number, trim: number): number {
    const ref = NOMINAL_0VU_INTERNAL * 1.4;
    const sub = isLeft ? this.subKeepL.processSample(s) : this.subKeepR.processSample(s);
    const absIn = Math.abs(sub) / ref;
    const env = isLeft
      ? (this.envL += (absIn - this.envL) * this.envAlpha)
      : (this.envR += (absIn - this.envR) * this.envAlpha);

    // Pinch adds pulse-width duty asymmetry + gated snap
    const gateScale = pinch > 0.15 ? Math.max(0, Math.min(1, (env - pinch * 0.06) / Math.max(0.03, pinch * 0.1))) : 1;
    const bias = pinch * 0.85;
    const x = (sub / ref) * (4.0 + wool * 38.0);
    const fuzzed = (Math.tanh(x + bias) - Math.tanh(bias)) * gateScale;
    const outSig = isLeft
      ? this.dcBlocker.processL(this.eqFilterL.processSample(fuzzed * ref * 0.9) * trim)
      : this.dcBlocker.processR(this.eqFilterR.processSample(fuzzed * ref * 0.9) * trim);
    return outSig;
  }

  private getTrim(levelDb: number): number {
    if (levelDb !== this.lastLevelDb) {
      this.lastLevelDb = levelDb;
      this.cachedTrim = Math.pow(10, levelDb / 20);
    }
    return this.cachedTrim;
  }

  public processMono(sample: number, pinch: number, wool: number, levelDb: number): number {
    return this.shapeSample(sample, true, pinch, wool, this.getTrim(levelDb));
  }

  public process(inL: number, inR: number, pinch: number, wool: number, levelDb: number, out: StereoSamplePair): void {
    const trim = this.getTrim(levelDb);
    out.left = this.shapeSample(inL, true, pinch, wool, trim);
    out.right = this.shapeSample(inR, false, pinch, wool, trim);
  }
}
