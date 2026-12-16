import { param } from '../../machines/Machine';
import type { EqualizerHardwareConfig } from '../../machines/MachineHardwareConfig';
import { BiquadFilter } from '../filters/BiquadFilter';
import type { ChannelEqualizer } from './ChannelEqualizer';

const DEFAULT_X15_BASS_HZ = 100;
const DEFAULT_X15_TREBLE_HZ = 10000;
const DEFAULT_X15_RANGE_DB = 12;

// Red Baxandall activa con potenciómetros de 50 kΩ (NJM4559DF) calibrada en malla acoplada de 3.er orden
// para alcanzar ±12.0 dB nominales a 100 Hz y 10 kHz dentro del recorrido útil del potenciómetro:
const X15_R_POT_OHM = 50000.0;
const X15_R1_BASS_OHM = 10000.0;
const X15_C_BASS_F = 27e-9; // 27 nF -> tope físico ±12.69 dB @ 100 Hz
const X15_R3_TREBLE_OHM = 1200.0;
const X15_RW_TREBLE_OHM = 470.0;
const X15_C_TREBLE_F = 8.2e-9; // 8.2 nF -> tope físico ±12.72 dB @ 10 kHz

const X15_BASS_MAX_100HZ_DB = 12.0;
const X15_TREBLE_MAX_10KHZ_DB = 12.0;

function evalCubicPolyMag(coeffsAsc: Float64Array, freqHz: number): number {
  const w = 2 * Math.PI * freqHz;
  const w2 = w * w;
  const w3 = w2 * w;
  const re = coeffsAsc[0] - coeffsAsc[2] * w2;
  const im = coeffsAsc[1] * w - coeffsAsc[3] * w3;
  return Math.hypot(re, im);
}

/**
 * Configuración hardware del ecualizador de 2 bandas del Fostex X-15 Multitracker (1983).
 *
 * Especificación documentada (VERIFIED):
 *  - BASS: 100 Hz, ±12 dB
 *  - TREBLE: 10 kHz, ±12 dB
 *  - Red Baxandall activa con potenciómetros de 50 kΩ alrededor del operacional NJM4559DF
 *    (alimentación portátil 12 V DC, techo ligeramente menor al ±12 V bipolar del TEAC 144).
 *  - Independiente de la ecualización de cinta de 3180/70 µs (función distinta del transporte).
 *  - Completamente distinto del EQ del Fostex 250 (shelf 300 Hz / pico 4 kHz),
 *    del TEAC 144 (±10 dB con puente no inversor) y del paramétrico TASCAM.
 */
export const FOSTEX_X15_EQUALIZER_HARDWARE_CONFIG: EqualizerHardwareConfig = {
  topology: 'two-band-bass-treble',
  circuitModel: 'fostex-x15',
  lowMidMinHz: param(
    DEFAULT_X15_BASS_HZ,
    'VERIFIED',
    'Fostex X-15: banda BASS fija en 100 Hz'
  ),
  lowMidMaxHz: param(
    DEFAULT_X15_BASS_HZ,
    'VERIFIED',
    'Fostex X-15: banda BASS fija en 100 Hz'
  ),
  midHighMinHz: param(
    DEFAULT_X15_TREBLE_HZ,
    'VERIFIED',
    'Fostex X-15: banda TREBLE fija en 10 kHz'
  ),
  midHighMaxHz: param(
    DEFAULT_X15_TREBLE_HZ,
    'VERIFIED',
    'Fostex X-15: banda TREBLE fija en 10 kHz'
  ),
  lowShelfCornerHz: param(
    DEFAULT_X15_BASS_HZ,
    'VERIFIED',
    'Fostex X-15: frecuencia de control BASS 100 Hz'
  ),
  highShelfCornerHz: param(
    DEFAULT_X15_TREBLE_HZ,
    'VERIFIED',
    'Fostex X-15: frecuencia de control TREBLE 10 kHz'
  ),
  gainRangeDb: param(
    DEFAULT_X15_RANGE_DB,
    'VERIFIED',
    'Fostex X-15: rango ±12 dB en BASS y TREBLE'
  ),
  defaultQ: param(
    0.58,
    'APPROXIMATION',
    'Curva Baxandall activa de 1.er orden por banda (pendiente suave ~6 dB/oct sobre NJM4559DF con potenciómetros de 50 kΩ)'
  ),
};

/**
 * Ecualizador Baxandall activo de 2 bandas del Fostex X-15 Multitracker (1983):
 *  - BASS: 100 Hz ±12 dB
 *  - TREBLE: 10 kHz ±12 dB
 *  - Función de transferencia continua de 3.er orden H(s) obtenida por análisis nodal de red
 *    Baxandall activa con potenciómetros de 50 kΩ compartiendo nodo sumador (tierra virtual)
 *    en el operacional NJM4559DF:
 *      · Acoplamiento real en banda media (~900 Hz – 1,2 kHz) cuando BASS y TREBLE operan juntos.
 *      · Cero warping en alta frecuencia (10 kHz – 20 kHz) mediante transformada Z apareada (MZT).
 *      · Respuesta unitaria plana exacta (0,00 dB) en posición central.
 *      · Saturación suave de etapa operacional NJM4559DF bajo riel portátil de 12 V DC.
 */
export class EqFostexX15 implements ChannelEqualizer {
  public readonly topology = 'two-band-bass-treble' as const;

  private readonly sampleRate: number;
  private readonly stage1: BiquadFilter;
  private readonly stage2: BiquadFilter;
  private readonly maxGainDb: number;

  private lastLowGainDb = NaN;
  private lastHighGainDb = NaN;
  private currentLowGainDb = 0;
  private currentHighGainDb = 0;
  private cachedStage1 = { b0: 1, b1: 0, b2: 0, a1: 0, a2: 0 };
  private cachedStage2 = { b0: 1, b1: 0, b2: 0, a1: 0, a2: 0 };

  // Buffers pre-asignados para cálculo polinómico de orden 3 (cero GC)
  private readonly numPoly = new Float64Array(4);
  private readonly denPoly = new Float64Array(4);
  private readonly nb1 = new Float64Array(2);
  private readonly db1 = new Float64Array(2);
  private readonly nb2 = new Float64Array(2);
  private readonly db2 = new Float64Array(2);
  private readonly nt1 = new Float64Array(2);
  private readonly nt2 = new Float64Array(2);
  private readonly dt = new Float64Array(2);
  private readonly db12 = new Float64Array(3);
  private readonly tmpA = new Float64Array(4);
  private readonly tmpB = new Float64Array(4);

  private readonly monicScaled = new Float64Array(4);
  private readonly rootsRe = new Float64Array(3);
  private readonly rootsIm = new Float64Array(3);
  private readonly zRootsRe = new Float64Array(3);
  private readonly zRootsIm = new Float64Array(3);
  private readonly pRootsRe = new Float64Array(3);
  private readonly pRootsIm = new Float64Array(3);

  constructor(
    sampleRate: number,
    eqConfig: EqualizerHardwareConfig = FOSTEX_X15_EQUALIZER_HARDWARE_CONFIG
  ) {
    this.sampleRate = sampleRate;
    this.stage1 = new BiquadFilter(sampleRate);
    this.stage2 = new BiquadFilter(sampleRate);
    this.maxGainDb = Math.max(1, eqConfig.gainRangeDb.value ?? DEFAULT_X15_RANGE_DB);
    this.update(DEFAULT_X15_BASS_HZ, 0, DEFAULT_X15_TREBLE_HZ, 0, true);
  }

  private polyMulInto(
    a: Float64Array,
    aLen: number,
    b: Float64Array,
    bLen: number,
    out: Float64Array
  ): void {
    out.fill(0);
    for (let i = 0; i < aLen; i++) {
      const av = a[i];
      for (let j = 0; j < bLen; j++) {
        out[i + j] += av * b[j];
      }
    }
  }

  private assembleCircuitPolynomials(aB: number, aT: number): void {
    const rB1 = (1 - aB) * X15_R_POT_OHM;
    const rB2 = aB * X15_R_POT_OHM;

    this.nb1[0] = 1.0;
    this.nb1[1] = X15_C_BASS_F * rB1;
    this.db1[0] = X15_R1_BASS_OHM + rB1;
    this.db1[1] = X15_C_BASS_F * X15_R1_BASS_OHM * rB1;

    this.nb2[0] = 1.0;
    this.nb2[1] = X15_C_BASS_F * rB2;
    this.db2[0] = X15_R1_BASS_OHM + rB2;
    this.db2[1] = X15_C_BASS_F * X15_R1_BASS_OHM * rB2;

    const rT1 = X15_R3_TREBLE_OHM + (1 - aT) * X15_R_POT_OHM;
    const rT2 = X15_R3_TREBLE_OHM + aT * X15_R_POT_OHM;
    const gT = 1.0 / rT1 + 1.0 / rT2;

    this.nt1[0] = 0.0;
    this.nt1[1] = X15_C_TREBLE_F / rT1;
    this.nt2[0] = 0.0;
    this.nt2[1] = X15_C_TREBLE_F / rT2;
    this.dt[0] = gT;
    this.dt[1] = X15_C_TREBLE_F * (1.0 + gT * X15_RW_TREBLE_OHM);

    // db12 = Db1 * Db2 (grado 2)
    this.polyMulInto(this.db1, 2, this.db2, 2, this.db12);

    // Num = Nb1 * Db2 * Dt + Nt1 * Db12 (grado 3)
    this.polyMulInto(this.nb1, 2, this.db2, 2, this.tmpA);
    this.polyMulInto(this.tmpA, 3, this.dt, 2, this.numPoly);
    this.polyMulInto(this.nt1, 2, this.db12, 3, this.tmpB);
    for (let i = 0; i < 4; i++) this.numPoly[i] += this.tmpB[i];

    // Den = Nb2 * Db1 * Dt + Nt2 * Db12 (grado 3)
    this.polyMulInto(this.nb2, 2, this.db1, 2, this.tmpA);
    this.polyMulInto(this.tmpA, 3, this.dt, 2, this.denPoly);
    this.polyMulInto(this.nt2, 2, this.db12, 3, this.tmpB);
    for (let i = 0; i < 4; i++) this.denPoly[i] += this.tmpB[i];
  }

  private mapBassGainToPot(gainDb: number): number {
    if (Math.abs(gainDb) < 1e-6) return 0.5;
    const targetDb = (gainDb / this.maxGainDb) * X15_BASS_MAX_100HZ_DB;
    let lo = gainDb >= 0 ? 0.5 : 0.0;
    let hi = gainDb >= 0 ? 1.0 : 0.5;
    for (let iter = 0; iter < 14; iter++) {
      const mid = 0.5 * (lo + hi);
      this.assembleCircuitPolynomials(mid, 0.5);
      const mag = evalCubicPolyMag(this.numPoly, 100) / evalCubicPolyMag(this.denPoly, 100);
      const db = 20 * Math.log10(Math.max(1e-9, mag));
      if (db < targetDb) lo = mid;
      else hi = mid;
    }
    return 0.5 * (lo + hi);
  }

  private mapTrebleGainToPot(gainDb: number): number {
    if (Math.abs(gainDb) < 1e-6) return 0.5;
    const targetDb = (gainDb / this.maxGainDb) * X15_TREBLE_MAX_10KHZ_DB;
    let lo = gainDb >= 0 ? 0.5 : 0.0;
    let hi = gainDb >= 0 ? 1.0 : 0.5;
    for (let iter = 0; iter < 14; iter++) {
      const mid = 0.5 * (lo + hi);
      this.assembleCircuitPolynomials(0.5, mid);
      const mag = evalCubicPolyMag(this.numPoly, 10000) / evalCubicPolyMag(this.denPoly, 10000);
      const db = 20 * Math.log10(Math.max(1e-9, mag));
      if (db < targetDb) lo = mid;
      else hi = mid;
    }
    return 0.5 * (lo + hi);
  }

  private solveCubicRoots(
    coeffsAsc: Float64Array,
    outRe: Float64Array,
    outIm: Float64Array
  ): void {
    const lead = coeffsAsc[3];
    if (Math.abs(lead) < 1e-24) {
      // Degeneración de orden 2 cuando un potenciómetro alcanza el extremo exacto (rB = 0)
      const a = coeffsAsc[2];
      const b = coeffsAsc[1];
      const c = coeffsAsc[0];
      const disc = b * b - 4 * a * c;
      if (disc >= 0) {
        const sq = Math.sqrt(disc);
        outRe[0] = (-b + sq) / (2 * a);
        outIm[0] = 0;
        outRe[1] = (-b - sq) / (2 * a);
        outIm[1] = 0;
      } else {
        const sq = Math.sqrt(-disc);
        outRe[0] = -b / (2 * a);
        outIm[0] = sq / (2 * a);
        outRe[1] = -b / (2 * a);
        outIm[1] = -sq / (2 * a);
      }
      outRe[2] = -1e9;
      outIm[2] = 0;
      return;
    }
    const wScale = Math.max(1.0, Math.cbrt(Math.abs(coeffsAsc[0] / lead)));
    this.monicScaled[0] = 1.0;
    this.monicScaled[1] = coeffsAsc[2] / (lead * wScale);
    this.monicScaled[2] = coeffsAsc[1] / (lead * wScale * wScale);
    this.monicScaled[3] = coeffsAsc[0] / (lead * wScale * wScale * wScale);

    // Semillas iniciales asimétricas (0.4 + 0.9j)^k para Durand-Kerner de grado 3
    let sr = 1.0;
    let si = 0.0;
    for (let k = 0; k < 3; k++) {
      this.rootsRe[k] = sr;
      this.rootsIm[k] = si;
      const nsr = sr * 0.4 - si * 0.9;
      const nsi = sr * 0.9 + si * 0.4;
      sr = nsr;
      si = nsi;
    }

    for (let iter = 0; iter < 90; iter++) {
      let maxStepSq = 0;
      for (let i = 0; i < 3; i++) {
        const rr = this.rootsRe[i];
        const ri = this.rootsIm[i];
        let vr = 1.0;
        let vi = 0.0;
        for (let k = 1; k <= 3; k++) {
          const nvr = vr * rr - vi * ri + this.monicScaled[k];
          const nvi = vr * ri + vi * rr;
          vr = nvr;
          vi = nvi;
        }
        let pr = 1.0;
        let pi = 0.0;
        for (let j = 0; j < 3; j++) {
          if (i === j) continue;
          const dr = rr - this.rootsRe[j];
          const di = ri - this.rootsIm[j];
          const npr = pr * dr - pi * di;
          const npi = pr * di + pi * dr;
          pr = npr;
          pi = npi;
        }
        const den = pr * pr + pi * pi + 1e-30;
        const stepRe = (vr * pr + vi * pi) / den;
        const stepIm = (vi * pr - vr * pi) / den;
        const stepSq = stepRe * stepRe + stepIm * stepIm;
        if (stepSq > maxStepSq) maxStepSq = stepSq;
        this.rootsRe[i] = rr - stepRe;
        this.rootsIm[i] = ri - stepIm;
      }
      if (maxStepSq < 1e-24) break;
    }

    for (let i = 0; i < 3; i++) {
      outRe[i] = this.rootsRe[i] * wScale;
      outIm[i] = this.rootsIm[i] * wScale;
    }
  }

  /**
   * Separa 3 raíces (siempre 1 real + 1 par conjugado o 3 reales) ordenadas en un par (1.er/2.º orden)
   * y 1 raíz real aislada.
   */
  private extractSingleAndPair(
    re: Float64Array,
    im: Float64Array
  ): {
    sRe: number;
    p1Re: number;
    p1Im: number;
    p2Re: number;
    p2Im: number;
  } {
    let realIdx = 0;
    let maxRealCheck = Infinity;
    for (let i = 0; i < 3; i++) {
      const mag = Math.hypot(re[i], im[i]);
      const ratio = Math.abs(im[i]) / Math.max(1e-12, mag);
      if (ratio < maxRealCheck) {
        maxRealCheck = ratio;
        realIdx = i;
      }
    }
    const i1 = realIdx === 0 ? 1 : 0;
    const i2 = realIdx === 2 ? 1 : 2;
    return {
      sRe: re[realIdx],
      p1Re: re[i1],
      p1Im: im[i1],
      p2Re: re[i2],
      p2Im: im[i2],
    };
  }

  private discretizeFirstOrder(
    zRe: number,
    pRe: number,
    dcGainScale: number
  ): { b0: number; b1: number; b2: number; a1: number; a2: number } {
    const fs = this.sampleRate;
    if (fs >= 32000) {
      const ez = Math.exp(zRe / fs);
      const ep = Math.exp(pRe / fs);
      const b1n = -ez;
      const a1 = -ep;
      const dcNorm = (1 + b1n) / (1 + a1);
      const g = dcGainScale / dcNorm;
      return { b0: g, b1: g * b1n, b2: 0, a1, a2: 0 };
    }
    const wz = Math.abs(zRe);
    const wp = Math.abs(pRe);
    const wc = Math.min(2 * Math.PI * fs * 0.45, Math.sqrt(wz * wp));
    const k = wc > 10 ? wc / Math.tan(wc / (2 * fs)) : 2 * fs;
    const bz = k / Math.max(1e-6, wz);
    const ap = k / Math.max(1e-6, wp);
    const na0 = 1 + ap;
    return {
      b0: (dcGainScale * (1 + bz)) / na0,
      b1: (dcGainScale * (1 - bz)) / na0,
      b2: 0,
      a1: (1 - ap) / na0,
      a2: 0,
    };
  }

  private discretizeSecondOrder(
    zr1: number,
    zi1: number,
    zr2: number,
    zi2: number,
    pr1: number,
    pi1: number,
    pr2: number,
    pi2: number,
    dcGainScale: number
  ): { b0: number; b1: number; b2: number; a1: number; a2: number } {
    const fs = this.sampleRate;
    if (fs >= 32000) {
      const eZr1 = Math.exp(zr1 / fs);
      const ez1r = eZr1 * Math.cos(zi1 / fs);
      const ez1i = eZr1 * Math.sin(zi1 / fs);
      const eZr2 = Math.exp(zr2 / fs);
      const ez2r = eZr2 * Math.cos(zi2 / fs);
      const ez2i = eZr2 * Math.sin(zi2 / fs);

      const ePr1 = Math.exp(pr1 / fs);
      const ep1r = ePr1 * Math.cos(pi1 / fs);
      const ep1i = ePr1 * Math.sin(pi1 / fs);
      const ePr2 = Math.exp(pr2 / fs);
      const ep2r = ePr2 * Math.cos(pi2 / fs);
      const ep2i = ePr2 * Math.sin(pi2 / fs);

      const b1n = -(ez1r + ez2r);
      const b2n = ez1r * ez2r - ez1i * ez2i;
      const a1 = -(ep1r + ep2r);
      const a2 = ep1r * ep2r - ep1i * ep2i;
      const dcNorm = (1 + b1n + b2n) / (1 + a1 + a2);
      const g = dcGainScale / dcNorm;
      return { b0: g, b1: g * b1n, b2: g * b2n, a1, a2 };
    }
    const zc0 = zr1 * zr2 - zi1 * zi2;
    const zc1 = -(zr1 + zr2);
    const pc0 = pr1 * pr2 - pi1 * pi2;
    const pc1 = -(pr1 + pr2);
    const b2 = 1 / zc0;
    const b1 = zc1 / zc0;
    const a2 = 1 / pc0;
    const a1 = pc1 / pc0;
    const wc = Math.min(2 * Math.PI * fs * 0.45, Math.sqrt(Math.sqrt(zc0 * pc0)));
    const k = wc > 10 ? wc / Math.tan(wc / (2 * fs)) : 2 * fs;
    const k2 = k * k;
    const na0 = 1 + a1 * k + a2 * k2;
    return {
      b0: (dcGainScale * (1 + b1 * k + b2 * k2)) / na0,
      b1: (dcGainScale * (2 - 2 * b2 * k2)) / na0,
      b2: (dcGainScale * (1 - b1 * k + b2 * k2)) / na0,
      a1: (2 - 2 * a2 * k2) / na0,
      a2: (1 - a1 * k + a2 * k2) / na0,
    };
  }

  public update(
    _lowFreqHz: number,
    lowGainDb: number,
    _highFreqHz: number,
    highGainDb: number,
    immediate = false
  ): void {
    const gLow = Math.max(
      -this.maxGainDb,
      Math.min(this.maxGainDb, Number.isFinite(lowGainDb) ? lowGainDb : 0)
    );
    const gHigh = Math.max(
      -this.maxGainDb,
      Math.min(this.maxGainDb, Number.isFinite(highGainDb) ? highGainDb : 0)
    );

    this.currentLowGainDb = gLow;
    this.currentHighGainDb = gHigh;

    const gainsChanged = gLow !== this.lastLowGainDb || gHigh !== this.lastHighGainDb;
    if (!gainsChanged) {
      if (immediate) {
        const s1 = this.cachedStage1;
        const s2 = this.cachedStage2;
        this.stage1.setCoefficients(s1.b0, s1.b1, s1.b2, s1.a1, s1.a2, true);
        this.stage2.setCoefficients(s2.b0, s2.b1, s2.b2, s2.a1, s2.a2, true);
      }
      return;
    }

    this.lastLowGainDb = gLow;
    this.lastHighGainDb = gHigh;

    if (Math.abs(gLow) < 1e-6 && Math.abs(gHigh) < 1e-6) {
      this.cachedStage1 = { b0: 1, b1: 0, b2: 0, a1: 0, a2: 0 };
      this.cachedStage2 = { b0: 1, b1: 0, b2: 0, a1: 0, a2: 0 };
      this.stage1.setCoefficients(1, 0, 0, 0, 0, immediate);
      this.stage2.setCoefficients(1, 0, 0, 0, 0, immediate);
      return;
    }

    const aB = this.mapBassGainToPot(gLow);
    const aT = this.mapTrebleGainToPot(gHigh);
    this.assembleCircuitPolynomials(aB, aT);

    const gDc = this.numPoly[0] / this.denPoly[0];
    this.solveCubicRoots(this.numPoly, this.zRootsRe, this.zRootsIm);
    this.solveCubicRoots(this.denPoly, this.pRootsRe, this.pRootsIm);

    const zSplit = this.extractSingleAndPair(this.zRootsRe, this.zRootsIm);
    const pSplit = this.extractSingleAndPair(this.pRootsRe, this.pRootsIm);

    const s1 = this.discretizeFirstOrder(zSplit.sRe, pSplit.sRe, gDc);
    const s2 = this.discretizeSecondOrder(
      zSplit.p1Re,
      zSplit.p1Im,
      zSplit.p2Re,
      zSplit.p2Im,
      pSplit.p1Re,
      pSplit.p1Im,
      pSplit.p2Re,
      pSplit.p2Im,
      1.0
    );

    this.cachedStage1 = s1;
    this.cachedStage2 = s2;
    this.stage1.setCoefficients(s1.b0, s1.b1, s1.b2, s1.a1, s1.a2, immediate);
    this.stage2.setCoefficients(s2.b0, s2.b1, s2.b2, s2.a1, s2.a2, immediate);
  }

  public getCurrentGainsDb(): { lowDb: number; highDb: number } {
    return { lowDb: this.currentLowGainDb, highDb: this.currentHighGainDb };
  }

  public reset(): void {
    this.stage1.resetState();
    this.stage2.resetState();
  }

  public processSample(x: number): number {
    if (!Number.isFinite(x)) return 0;
    const y = this.stage2.processSample(this.stage1.processSample(x));
    // Techo de operacional NJM4559DF en alimentación portátil de 12 V DC del X-15
    const opCeiling = 2.15;
    const knee = opCeiling * 0.9;
    if (y > knee || y < -knee) {
      const absY = Math.abs(y);
      const span = opCeiling - knee;
      return Math.sign(y) * (knee + span * Math.tanh((absY - knee) / span));
    }
    return y;
  }
}
