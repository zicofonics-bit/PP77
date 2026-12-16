import type { EqualizerHardwareConfig } from '../../machines/MachineHardwareConfig';
import { BiquadFilter } from '../filters/BiquadFilter';
import type { ChannelEqualizer } from './ChannelEqualizer';

// Componentes exactos del esquemático TEAC 144 (MIX AMP PCB — U101 pines 1, 2, 3, NJM4558DF):
const R121_OHM = 820.0;
const G122_S = 1.0 / 2000.0;
const C109_F = 0.47e-6;
const G123_S = 1.0 / 1500.0;
const C110_F = 0.47e-6;
const G124_S = 1.0 / 43000.0;
const C111_F = 1e-9;
const R125_OHM = 27000.0;
const C112_F = 1e-9;
const R126_OHM = 18000.0;
const R_POT_OHM = 10000.0;

// Recorrido máximo calculado del circuito físico en los topes del potenciómetro (alpha = 0 o 1):
// Bass @ 100 Hz = ±10.75 dB, Treble @ 10 kHz = ±10.02 dB
const BAX144_BASS_MAX_100HZ_DB = 10.7495;
const BAX144_TREBLE_MAX_10KHZ_DB = 10.0241;

function evalComplexPolyMag(coeffsAsc: Float64Array, freqHz: number): number {
  const w = 2 * Math.PI * freqHz;
  // s = j*w -> s^0=1, s^1=j*w, s^2=-w^2, s^3=-j*w^3, s^4=w^4
  const w2 = w * w;
  const w3 = w2 * w;
  const w4 = w2 * w2;
  const re = coeffsAsc[0] - coeffsAsc[2] * w2 + coeffsAsc[4] * w4;
  const im = coeffsAsc[1] * w - coeffsAsc[3] * w3;
  return Math.hypot(re, im);
}

/**
 * Ecualizador Baxandall acoplado del CATE 144 (basado en TEAC Model 144, 1979 — U101 NJM4558DF).
 *
 * Reconstrucción nodal exacta del puente no inversor/inversor original:
 *  - Brazo inversor (pin 2): divisor simétrico R119 (10 kΩ) / R120 (10 kΩ).
 *  - Brazo no inversor (pin 3): los potenciómetros BASS (R134, 10 kΩ G) y TREBLE (R133, 10 kΩ G)
 *    abarcan entre Vin y Vout y SUMAN sus corrientes en el mismo nodo V+, produciendo la interacción
 *    real en medios (500 Hz – 2 kHz) y la leve caída por encima de 10 kHz documentada en la
 *    Figura 3 del manual de usuario del TEAC 144.
 *  - Función de transferencia continua de 4.º orden H(s) factorizada sin asignaciones por muestra
 *    y discretizada mediante transformada Z apareada (MZT, z = exp(s/fs)) para frecuencias >= 32 kHz
 *    (error < 0.12 dB a 48 kHz en 20 Hz–20 kHz, cero warping de frecuencias y estabilidad garantizada)
 *    o bilineal pre-warped en frecuencias de muestreo inferiores.
 */
export class BaxandallEq144 implements ChannelEqualizer {
  public readonly topology = 'two-band-shelving' as const;

  private readonly sampleRate: number;
  private readonly stage1: BiquadFilter;
  private readonly stage2: BiquadFilter;
  private readonly eqConfig: EqualizerHardwareConfig;

  private currentLowGainDb = 0;
  private currentHighGainDb = 0;
  private lastSolvedLowDb = NaN;
  private lastSolvedHighDb = NaN;
  private cachedStage1 = { b0: 1, b1: 0, b2: 0, a1: 0, a2: 0 };
  private cachedStage2 = { b0: 1, b1: 0, b2: 0, a1: 0, a2: 0 };

  // Buffers pre-asignados para cálculo nodal y factorización de orden 4 (cero GC)
  private readonly numPoly = new Float64Array(5);
  private readonly denPoly = new Float64Array(5);
  private readonly pb1 = new Float64Array(2);
  private readonly qb1 = new Float64Array(2);
  private readonly ybg124 = new Float64Array(2);
  private readonly pt = new Float64Array(2);
  private readonly qt = new Float64Array(2);
  private readonly ptg = new Float64Array(2);
  private readonly qtg = new Float64Array(2);
  private readonly m00 = new Float64Array(3);
  private readonly m01 = new Float64Array(2);
  private readonly rhs0 = new Float64Array(2);
  private readonly m10 = new Float64Array(3);
  private readonly m11 = new Float64Array(3);
  private readonly rhs1 = new Float64Array(3);
  private readonly nx1 = new Float64Array(5);
  private readonly tmpA = new Float64Array(5);
  private readonly tmpB = new Float64Array(5);

  private readonly monicScaled = new Float64Array(5);
  private readonly rootsRe = new Float64Array(4);
  private readonly rootsIm = new Float64Array(4);
  private readonly zRootsRe = new Float64Array(4);
  private readonly zRootsIm = new Float64Array(4);
  private readonly pRootsRe = new Float64Array(4);
  private readonly pRootsIm = new Float64Array(4);
  private readonly pairRe1 = new Float64Array(2);
  private readonly pairIm1 = new Float64Array(2);
  private readonly pairRe2 = new Float64Array(2);
  private readonly pairIm2 = new Float64Array(2);

  constructor(sampleRate: number, eqConfig: EqualizerHardwareConfig) {
    this.sampleRate = sampleRate;
    this.eqConfig = eqConfig;
    this.stage1 = new BiquadFilter(sampleRate);
    this.stage2 = new BiquadFilter(sampleRate);
    const lowHz = eqConfig.lowShelfCornerHz?.value ?? eqConfig.lowMidMinHz.value;
    const highHz = eqConfig.highShelfCornerHz?.value ?? eqConfig.midHighMaxHz.value;
    this.update(lowHz, 0, highHz, 0, true);
  }

  private polyMulInto(a: Float64Array, aLen: number, b: Float64Array, bLen: number, out: Float64Array): void {
    out.fill(0);
    for (let i = 0; i < aLen; i++) {
      const av = a[i];
      for (let j = 0; j < bLen; j++) {
        out[i + j] += av * b[j];
      }
    }
  }

  private assembleCircuitPolynomials(aB: number, aT: number): void {
    const rB0 = aB * (1 - aB) * R_POT_OHM + R121_OHM;
    const rT0 = aT * (1 - aT) * R_POT_OHM + R125_OHM;

    this.pb1[0] = G122_S;
    this.pb1[1] = C109_F;

    this.qb1[0] = 1 + rB0 * G122_S;
    this.qb1[1] = rB0 * C109_F;

    this.ybg124[0] = G123_S + G124_S;
    this.ybg124[1] = C110_F;

    this.pt[0] = 0;
    this.pt[1] = C111_F;
    this.qt[0] = 1;
    this.qt[1] = rT0 * C111_F;

    this.ptg[0] = 0;
    this.ptg[1] = C112_F;
    this.qtg[0] = 1;
    this.qtg[1] = R126_OHM * C112_F;

    // M00 = Pb1 + Qb1 * Ybg124
    this.polyMulInto(this.qb1, 2, this.ybg124, 2, this.m00);
    this.m00[0] += this.pb1[0];
    this.m00[1] += this.pb1[1];

    // M01 = -G124 * Qb1 - 2*aB * Pb1
    this.m01[0] = -G124_S * this.qb1[0] - 2 * aB * this.pb1[0];
    this.m01[1] = -G124_S * this.qb1[1] - 2 * aB * this.pb1[1];

    // rhs0 = (1 - 2*aB) * Pb1
    const kB = 1 - 2 * aB;
    this.rhs0[0] = kB * this.pb1[0];
    this.rhs0[1] = kB * this.pb1[1];

    // M10 = -G124 * Qt * Qtg
    this.polyMulInto(this.qt, 2, this.qtg, 2, this.m10);
    this.m10[0] *= -G124_S;
    this.m10[1] *= -G124_S;
    this.m10[2] *= -G124_S;

    // M11 = (G124*Qt + (1-2*aT)*Pt)*Qtg + Ptg*Qt
    const kT = 1 - 2 * aT;
    this.tmpA[0] = G124_S * this.qt[0] + kT * this.pt[0];
    this.tmpA[1] = G124_S * this.qt[1] + kT * this.pt[1];
    this.polyMulInto(this.tmpA, 2, this.qtg, 2, this.m11);
    this.polyMulInto(this.ptg, 2, this.qt, 2, this.tmpB);
    this.m11[0] += this.tmpB[0];
    this.m11[1] += this.tmpB[1];
    this.m11[2] += this.tmpB[2];

    // rhs1 = kT * Pt * Qtg
    this.polyMulInto(this.pt, 2, this.qtg, 2, this.rhs1);
    this.rhs1[0] *= kT;
    this.rhs1[1] *= kT;
    this.rhs1[2] *= kT;

    // det = M00*M11 - M01*M10
    this.polyMulInto(this.m00, 3, this.m11, 3, this.denPoly);
    this.polyMulInto(this.m01, 2, this.m10, 3, this.tmpA);
    for (let i = 0; i < 5; i++) this.denPoly[i] -= this.tmpA[i];

    // Nx1 = M00*rhs1 - M10*rhs0
    this.polyMulInto(this.m00, 3, this.rhs1, 3, this.nx1);
    this.polyMulInto(this.m10, 3, this.rhs0, 2, this.tmpA);
    for (let i = 0; i < 5; i++) this.nx1[i] -= this.tmpA[i];

    // Num = det - 2*Nx1 (invierte fase para mantener fase positiva coherente con mezclador)
    for (let i = 0; i < 5; i++) this.numPoly[i] = this.denPoly[i] - 2 * this.nx1[i];
  }

  private mapBassGainToPot(gainDb: number, maxRangeDb: number): number {
    if (Math.abs(gainDb) < 1e-6) return 0.5;
    const targetDb = (gainDb / maxRangeDb) * BAX144_BASS_MAX_100HZ_DB;
    // Búsqueda binaria sobre curva real en 100 Hz (emula potenciómetro simétrico tipo G)
    let lo = gainDb >= 0 ? 0.5 : 0.0;
    let hi = gainDb >= 0 ? 1.0 : 0.5;
    for (let iter = 0; iter < 14; iter++) {
      const mid = 0.5 * (lo + hi);
      this.assembleCircuitPolynomials(mid, 0.5);
      const mag = evalComplexPolyMag(this.numPoly, 100) / evalComplexPolyMag(this.denPoly, 100);
      const db = 20 * Math.log10(Math.max(1e-9, mag));
      if (db < targetDb) lo = mid;
      else hi = mid;
    }
    return 0.5 * (lo + hi);
  }

  private mapTrebleGainToPot(gainDb: number, maxRangeDb: number): number {
    if (Math.abs(gainDb) < 1e-6) return 0.5;
    const targetDb = (gainDb / maxRangeDb) * BAX144_TREBLE_MAX_10KHZ_DB;
    let lo = gainDb >= 0 ? 0.5 : 0.0;
    let hi = gainDb >= 0 ? 1.0 : 0.5;
    for (let iter = 0; iter < 14; iter++) {
      const mid = 0.5 * (lo + hi);
      this.assembleCircuitPolynomials(0.5, mid);
      const mag = evalComplexPolyMag(this.numPoly, 10000) / evalComplexPolyMag(this.denPoly, 10000);
      const db = 20 * Math.log10(Math.max(1e-9, mag));
      if (db < targetDb) lo = mid;
      else hi = mid;
    }
    return 0.5 * (lo + hi);
  }

  private solveQuarticRoots(coeffsAsc: Float64Array, outRe: Float64Array, outIm: Float64Array): void {
    const lead = coeffsAsc[4];
    const wScale = Math.max(1.0, Math.pow(Math.abs(coeffsAsc[0] / lead), 0.25));
    // monicScaled[k] = coeff(u^(4-k)) para s = wScale * u
    this.monicScaled[0] = 1.0;
    this.monicScaled[1] = coeffsAsc[3] / (lead * wScale);
    this.monicScaled[2] = coeffsAsc[2] / (lead * wScale * wScale);
    this.monicScaled[3] = coeffsAsc[1] / (lead * wScale * wScale * wScale);
    this.monicScaled[4] = coeffsAsc[0] / (lead * wScale * wScale * wScale * wScale);

    // Semillas iniciales asimétricas (0.4 + 0.9j)^k
    let sr = 1.0;
    let si = 0.0;
    for (let k = 0; k < 4; k++) {
      this.rootsRe[k] = sr;
      this.rootsIm[k] = si;
      const nsr = sr * 0.4 - si * 0.9;
      const nsi = sr * 0.9 + si * 0.4;
      sr = nsr;
      si = nsi;
    }

    for (let iter = 0; iter < 100; iter++) {
      let maxStepSq = 0;
      for (let i = 0; i < 4; i++) {
        const rr = this.rootsRe[i];
        const ri = this.rootsIm[i];
        let vr = 1.0;
        let vi = 0.0;
        for (let k = 1; k <= 4; k++) {
          const nvr = vr * rr - vi * ri + this.monicScaled[k];
          const nvi = vr * ri + vi * rr;
          vr = nvr;
          vi = nvi;
        }
        let pr = 1.0;
        let pi = 0.0;
        for (let j = 0; j < 4; j++) {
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

    for (let i = 0; i < 4; i++) {
      outRe[i] = this.rootsRe[i] * wScale;
      outIm[i] = this.rootsIm[i] * wScale;
    }
  }

  private sortIntoTwoPairs(inRe: Float64Array, inIm: Float64Array): void {
    const used0 = [false, false, false, false];
    const order = [0, 1, 2, 3].sort(
      (a, b) => Math.hypot(inRe[a], inIm[a]) - Math.hypot(inRe[b], inIm[b])
    );

    let pairIdx = 0;
    const realStack: number[] = [];
    for (let m = 0; m < 4; m++) {
      const i = order[m];
      if (used0[i]) continue;
      const re = inRe[i];
      const im = inIm[i];
      const mag = Math.hypot(re, im);
      if (Math.abs(im) > 1e-4 * mag) {
        let bestJ = -1;
        let bestDist = Infinity;
        for (let n = 0; n < 4; n++) {
          if (n === i || used0[n]) continue;
          const d = Math.hypot(inRe[n] - re, inIm[n] + im);
          if (d < bestDist) {
            bestDist = d;
            bestJ = n;
          }
        }
        used0[i] = true;
        used0[bestJ] = true;
        this.pairRe1[pairIdx] = re;
        this.pairIm1[pairIdx] = im;
        this.pairRe2[pairIdx] = inRe[bestJ];
        this.pairIm2[pairIdx] = inIm[bestJ];
        pairIdx++;
      } else {
        used0[i] = true;
        realStack.push(re);
      }
    }

    realStack.sort((a, b) => Math.abs(a) - Math.abs(b));
    for (let k = 0; k < realStack.length; k += 2) {
      this.pairRe1[pairIdx] = realStack[k];
      this.pairIm1[pairIdx] = 0;
      this.pairRe2[pairIdx] = realStack[k + 1];
      this.pairIm2[pairIdx] = 0;
      pairIdx++;
    }

    // Ordenar pares por frecuencia natural ascendente (BF primero, AF segundo)
    const w0Sq = Math.hypot(this.pairRe1[0], this.pairIm1[0]) * Math.hypot(this.pairRe2[0], this.pairIm2[0]);
    const w1Sq = Math.hypot(this.pairRe1[1], this.pairIm1[1]) * Math.hypot(this.pairRe2[1], this.pairIm2[1]);
    if (w1Sq < w0Sq) {
      const tR1 = this.pairRe1[0], tI1 = this.pairIm1[0];
      const tR2 = this.pairRe2[0], tI2 = this.pairIm2[0];
      this.pairRe1[0] = this.pairRe1[1]; this.pairIm1[0] = this.pairIm1[1];
      this.pairRe2[0] = this.pairRe2[1]; this.pairIm2[0] = this.pairIm2[1];
      this.pairRe1[1] = tR1; this.pairIm1[1] = tI1;
      this.pairRe2[1] = tR2; this.pairIm2[1] = tI2;
    }
  }

  private computeDiscretizedPairCoeffs(
    zr1: number, zi1: number, zr2: number, zi2: number,
    pr1: number, pi1: number, pr2: number, pi2: number,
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
    const maxGain = Math.max(1, this.eqConfig.gainRangeDb.value);
    const gLow = Math.max(-maxGain, Math.min(maxGain, Number.isFinite(lowGainDb) ? lowGainDb : 0));
    const gHigh = Math.max(-maxGain, Math.min(maxGain, Number.isFinite(highGainDb) ? highGainDb : 0));

    this.currentLowGainDb = gLow;
    this.currentHighGainDb = gHigh;

    const gainsChanged = gLow !== this.lastSolvedLowDb || gHigh !== this.lastSolvedHighDb;
    if (!gainsChanged) {
      if (immediate) {
        const s1 = this.cachedStage1;
        const s2 = this.cachedStage2;
        this.stage1.setCoefficients(s1.b0, s1.b1, s1.b2, s1.a1, s1.a2, true);
        this.stage2.setCoefficients(s2.b0, s2.b1, s2.b2, s2.a1, s2.a2, true);
      }
      return;
    }

    this.lastSolvedLowDb = gLow;
    this.lastSolvedHighDb = gHigh;

    if (Math.abs(gLow) < 1e-6 && Math.abs(gHigh) < 1e-6) {
      this.cachedStage1 = { b0: 1, b1: 0, b2: 0, a1: 0, a2: 0 };
      this.cachedStage2 = { b0: 1, b1: 0, b2: 0, a1: 0, a2: 0 };
      this.stage1.setCoefficients(1, 0, 0, 0, 0, immediate);
      this.stage2.setCoefficients(1, 0, 0, 0, 0, immediate);
      return;
    }

    const aB = this.mapBassGainToPot(gLow, maxGain);
    const aT = this.mapTrebleGainToPot(gHigh, maxGain);
    this.assembleCircuitPolynomials(aB, aT);

    const gDc = this.numPoly[0] / this.denPoly[0];
    this.solveQuarticRoots(this.numPoly, this.zRootsRe, this.zRootsIm);
    this.solveQuarticRoots(this.denPoly, this.pRootsRe, this.pRootsIm);

    this.sortIntoTwoPairs(this.zRootsRe, this.zRootsIm);
    const z1r0 = this.pairRe1[0], z1i0 = this.pairIm1[0], z1r1 = this.pairRe2[0], z1i1 = this.pairIm2[0];
    const z2r0 = this.pairRe1[1], z2i0 = this.pairIm1[1], z2r1 = this.pairRe2[1], z2i1 = this.pairIm2[1];

    this.sortIntoTwoPairs(this.pRootsRe, this.pRootsIm);
    const p1r0 = this.pairRe1[0], p1i0 = this.pairIm1[0], p1r1 = this.pairRe2[0], p1i1 = this.pairIm2[0];
    const p2r0 = this.pairRe1[1], p2i0 = this.pairIm1[1], p2r1 = this.pairRe2[1], p2i1 = this.pairIm2[1];

    const s1 = this.computeDiscretizedPairCoeffs(z1r0, z1i0, z1r1, z1i1, p1r0, p1i0, p1r1, p1i1, gDc);
    const s2 = this.computeDiscretizedPairCoeffs(z2r0, z2i0, z2r1, z2i1, p2r0, p2i0, p2r1, p2i1, 1.0);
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
    // Techo amplio de operacional NJM4558DF (±12 V -> ~±10.5 V pico ≈ 2.35 u.i.)
    const opCeiling = 2.35;
    if (y > opCeiling * 0.9 || y < -opCeiling * 0.9) {
      const absY = Math.abs(y);
      const knee = opCeiling * 0.9;
      const span = opCeiling - knee;
      return Math.sign(y) * (knee + span * Math.tanh((absY - knee) / span));
    }
    return y;
  }
}
