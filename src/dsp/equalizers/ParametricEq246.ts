import type { EqualizerHardwareConfig } from '../../machines/MachineHardwareConfig';
import { BiquadFilter } from '../filters/BiquadFilter';
import type { ChannelEqualizer } from './ChannelEqualizer';

interface Parametric246BandSpec {
  readonly rSeriesFixOhm: number;
  readonly rParallelFixOhm: number;
  readonly cSeriesF: number;
  readonly cParallelF: number;
  readonly rGainPotOhm: number;
}

// APROXIMACIÓN calibrada a las especificaciones verificadas del TASCAM 246:
// El 246 emplea un ecualizador paramétrico de 2 bandas con la misma filosofía funcional
// (62 Hz – 1.5 kHz y 1 kHz – 8 kHz) sobre operacionales NJM4560DX, pero limitado a ±12 dB
// (frente a ±15 dB en el 244). Las redes pasivas internas que fijan el límite ±12 dB del 246
// se calibran mediante resistencia serie/paralelo equivalente hasta verificar el plano PCB exacto.
const LOW_MID_246_SPEC: Parametric246BandSpec = {
  rSeriesFixOhm: 6600,
  rParallelFixOhm: 6600,
  cSeriesF: 0.039e-6,
  cParallelF: 0.015e-6,
  rGainPotOhm: 10000,
};

const MID_HIGH_246_SPEC: Parametric246BandSpec = {
  rSeriesFixOhm: 25500,
  rParallelFixOhm: 25500,
  cSeriesF: 0.0022e-6,
  cParallelF: 820e-12,
  rGainPotOhm: 10000,
};

/**
 * Ecualizador Paramétrico doble del CATSAM 246 (basado en TASCAM Portastudio 246, 1985 — NJM4560DX).
 *
 * Especificaciones verificadas:
 *  - Banda LOW / MID: barrido continuo 62 Hz – 1.5 kHz, realce/corte máximo ±12 dB.
 *  - Banda MID / HIGH: barrido continuo 1 kHz – 8 kHz, realce/corte máximo ±12 dB.
 *  - Etapa activa basada en NJM4560DX (bipolar de bajo ruido), separada de la implementación
 *    del CATSAM 244 (NJM072D, ±15 dB).
 */
export class ParametricEq246 implements ChannelEqualizer {
  public readonly topology = 'two-band-parametric' as const;
  private readonly sampleRate: number;
  private readonly lowMid: BiquadFilter;
  private readonly midHigh: BiquadFilter;
  private readonly eqConfig: EqualizerHardwareConfig;

  private lastLowFreqHz = NaN;
  private lastLowGainDb = NaN;
  private cachedLowCoeffs = { b0: 1, b1: 0, b2: 0, a1: 0, a2: 0 };

  private lastHighFreqHz = NaN;
  private lastHighGainDb = NaN;
  private cachedHighCoeffs = { b0: 1, b1: 0, b2: 0, a1: 0, a2: 0 };

  constructor(sampleRate: number, eqConfig: EqualizerHardwareConfig) {
    this.sampleRate = sampleRate;
    this.eqConfig = eqConfig;
    this.lowMid = new BiquadFilter(sampleRate);
    this.midHigh = new BiquadFilter(sampleRate);
    this.update(250, 0, 3000, 0, true);
  }

  private computeCalibratedWienParams(
    spec: Parametric246BandSpec,
    targetFreqHz: number,
    gainDb: number
  ): { b0: number; b1: number; b2: number; a1: number; a2: number } {
    if (Math.abs(gainDb) < 1e-4) {
      return { b0: 1, b1: 0, b2: 0, a1: 0, a2: 0 };
    }

    const wTarget = 2 * Math.PI * Math.max(15, Math.min(this.sampleRate * 0.45, targetFreqHz));
    const kc = 1 / (wTarget * wTarget * spec.cSeriesF * spec.cParallelF);
    const rfBase = Math.max(0, Math.sqrt(kc) - spec.rSeriesFixOhm);
    const targetLinearGain = Math.pow(10, gainDb / 20);

    const peakGainAtAlpha = (alpha: number, rf: number): number => {
      const rSe = rf + spec.rSeriesFixOhm + alpha * (1 - alpha) * spec.rGainPotOhm;
      const rP = rf + spec.rParallelFixOhm;
      const c1 = rSe * spec.cSeriesF + rP * spec.cParallelF;
      const delta = (2 * alpha - 1) * rP * spec.cSeriesF;
      return (c1 + delta) / Math.max(1e-18, c1 - delta);
    };

    let rf = rfBase;
    let alpha = 0.5;
    for (let outer = 0; outer < 2; outer++) {
      let lo = gainDb >= 0 ? 0.5 : 0.0;
      let hi = gainDb >= 0 ? 1.0 : 0.5;
      for (let iter = 0; iter < 16; iter++) {
        const mid = 0.5 * (lo + hi);
        if (peakGainAtAlpha(mid, rf) < targetLinearGain) lo = mid;
        else hi = mid;
      }
      alpha = 0.5 * (lo + hi);
      const rTh = alpha * (1 - alpha) * spec.rGainPotOhm;
      const bSum = spec.rSeriesFixOhm + spec.rParallelFixOhm + rTh;
      const cProd = (spec.rSeriesFixOhm + rTh) * spec.rParallelFixOhm - kc;
      const disc = Math.max(0, bSum * bSum - 4 * cProd);
      rf = Math.max(0, 0.5 * (-bSum + Math.sqrt(disc)));
    }

    const rSe = rf + spec.rSeriesFixOhm + alpha * (1 - alpha) * spec.rGainPotOhm;
    const rP = rf + spec.rParallelFixOhm;
    const c2 = rSe * rP * spec.cSeriesF * spec.cParallelF;
    const c1 = rSe * spec.cSeriesF + rP * spec.cParallelF;
    const delta = (2 * alpha - 1) * rP * spec.cSeriesF;

    const b1c = c1 + delta;
    const a1c = c1 - delta;
    const w0 = Math.min(2 * Math.PI * this.sampleRate * 0.46, 1 / Math.sqrt(c2));
    const fs = this.sampleRate;

    const isCut = b1c < a1c;
    const boostNumLin = isCut ? a1c : b1c;
    const boostDenLin = isCut ? b1c : a1c;

    const poleDisc = boostDenLin * boostDenLin - 4 * c2;
    let a1: number;
    let a2: number;
    if (poleDisc >= 0) {
      const sd = Math.sqrt(poleDisc);
      const z1 = Math.exp((-boostDenLin + sd) / (2 * c2 * fs));
      const z2 = Math.exp((-boostDenLin - sd) / (2 * c2 * fs));
      a1 = -(z1 + z2);
      a2 = z1 * z2;
    } else {
      const radius = Math.exp(-boostDenLin / (2 * c2 * fs));
      const omegaD = Math.sqrt(-poleDisc) / (2 * c2 * fs);
      a1 = -2 * radius * Math.cos(omegaD);
      a2 = radius * radius;
    }

    const A0 = (1 + a1 + a2) * (1 + a1 + a2);
    const A1 = -4 * (a1 * (1 + a2) + 4 * a2);
    const A2 = 16 * a2;
    const denMagSqAt = (x: number) => A0 + A1 * x + A2 * x * x;

    const evalWienBoostMagSq = (wRad: number): number => {
      const real = 1 - c2 * wRad * wRad;
      const realSq = real * real;
      const wSq = wRad * wRad;
      return (realSq + boostNumLin * boostNumLin * wSq) / (realSq + boostDenLin * boostDenLin * wSq);
    };

    const sinHalfW0 = Math.sin(w0 / (2 * fs));
    const x1 = sinHalfW0 * sinHalfW0;
    const x2 = 1.0;
    const g1Sq = evalWienBoostMagSq(w0);
    const g2Sq = evalWienBoostMagSq(Math.PI * fs);

    const B0 = A0;
    const rhs1 = g1Sq * denMagSqAt(x1) - B0;
    const rhs2 = g2Sq * denMagSqAt(x2) - B0;
    const det = x1 * x2 * x2 - x2 * x1 * x1;

    if (det > 1e-18) {
      const B1 = (rhs1 * x2 * x2 - rhs2 * x1 * x1) / det;
      const B2 = (x1 * rhs2 - x2 * rhs1) / det;

      const sumAll = Math.sqrt(Math.max(0, B0));
      const altAll = Math.sqrt(Math.max(0, B0 + B1 + B2));
      const b1 = 0.5 * (sumAll - altAll);
      const sum02 = 0.5 * (sumAll + altAll);
      const prod02 = B2 / 16;
      const discB = sum02 * sum02 - 4 * prod02;

      if (discB >= 0) {
        const sqrtDiscB = Math.sqrt(discB);
        const b0 = 0.5 * (sum02 + sqrtDiscB);
        const b2 = 0.5 * (sum02 - sqrtDiscB);

        if (b0 > 1e-12 && Math.abs(b2) < b0) {
          if (!isCut) {
            return { b0, b1, b2, a1, a2 };
          }
          return {
            b0: 1 / b0,
            b1: a1 / b0,
            b2: a2 / b0,
            a1: b1 / b0,
            a2: b2 / b0,
          };
        }
      }
    }

    const k = w0 / Math.tan(w0 / (2 * fs));
    const k2 = k * k;
    const na0 = 1 + a1c * k + c2 * k2;
    return {
      b0: (1 + b1c * k + c2 * k2) / na0,
      b1: (2 - 2 * c2 * k2) / na0,
      b2: (1 - b1c * k + c2 * k2) / na0,
      a1: (2 - 2 * c2 * k2) / na0,
      a2: (1 - a1c * k + c2 * k2) / na0,
    };
  }

  public update(
    lowMidFreqHz: number,
    lowMidGainDb: number,
    midHighFreqHz: number,
    midHighGainDb: number,
    immediate = false
  ): void {
    const cfg = this.eqConfig;
    const fLow = Math.max(cfg.lowMidMinHz.value, Math.min(cfg.lowMidMaxHz.value, lowMidFreqHz));
    const gLow = Math.max(-cfg.gainRangeDb.value, Math.min(cfg.gainRangeDb.value, lowMidGainDb));
    const fHigh = Math.max(cfg.midHighMinHz.value, Math.min(cfg.midHighMaxHz.value, midHighFreqHz));
    const gHigh = Math.max(-cfg.gainRangeDb.value, Math.min(cfg.gainRangeDb.value, midHighGainDb));

    const lowChanged = fLow !== this.lastLowFreqHz || gLow !== this.lastLowGainDb;
    if (lowChanged) {
      this.lastLowFreqHz = fLow;
      this.lastLowGainDb = gLow;
      this.cachedLowCoeffs = this.computeCalibratedWienParams(LOW_MID_246_SPEC, fLow, gLow);
    }
    if (lowChanged || immediate) {
      const c = this.cachedLowCoeffs;
      this.lowMid.setCoefficients(c.b0, c.b1, c.b2, c.a1, c.a2, immediate);
    }

    const highChanged = fHigh !== this.lastHighFreqHz || gHigh !== this.lastHighGainDb;
    if (highChanged) {
      this.lastHighFreqHz = fHigh;
      this.lastHighGainDb = gHigh;
      this.cachedHighCoeffs = this.computeCalibratedWienParams(MID_HIGH_246_SPEC, fHigh, gHigh);
    }
    if (highChanged || immediate) {
      const c = this.cachedHighCoeffs;
      this.midHigh.setCoefficients(c.b0, c.b1, c.b2, c.a1, c.a2, immediate);
    }
  }

  public reset(): void {
    this.lowMid.resetState();
    this.midHigh.resetState();
  }

  public processSample(x: number): number {
    if (!Number.isFinite(x)) return 0;
    const y = this.midHigh.processSample(this.lowMid.processSample(x));
    // Techo de etapa NJM4560DX (±15 V típico en rieles analógicos 246 -> compresión suave bipolar)
    const opCeiling = 2.65;
    if (y > opCeiling * 0.9 || y < -opCeiling * 0.9) {
      const absY = Math.abs(y);
      const knee = opCeiling * 0.9;
      const span = opCeiling - knee;
      return Math.sign(y) * (knee + span * Math.tanh((absY - knee) / span));
    }
    return y;
  }
}
