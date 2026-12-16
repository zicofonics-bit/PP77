import type { EqualizerHardwareConfig } from '../../machines/MachineHardwareConfig';
import { TASCAM_244_CONFIG } from '../../machines/tascam244/Tascam244Config';
import { BiquadFilter } from '../filters/BiquadFilter';
import type { ChannelEqualizer } from './ChannelEqualizer';

interface WienBandSpec {
  readonly rSeriesFixOhm: number; // R124 (3.9 kΩ) o R120 (15 kΩ)
  readonly rParallelFixOhm: number; // R123 (3.9 kΩ) o R119 (15 kΩ)
  readonly cSeriesF: number; // C112 (39 nF) o C110 (2.2 nF)
  readonly cParallelF: number; // C113 (15 nF) o C111 (820 pF)
  readonly rGainPotOhm: number; // VR03 / VR02 = 10 kΩ
}

// Valores confirmados de lista de partes y esquemático TASCAM 244 (INPUT AMPL PCB, U102 NJM072D):
const LOW_MID_WIEN_SPEC: WienBandSpec = {
  rSeriesFixOhm: 3900,
  rParallelFixOhm: 3900,
  cSeriesF: 0.039e-6,
  cParallelF: 0.015e-6,
  rGainPotOhm: 10000,
};

const MID_HIGH_WIEN_SPEC: WienBandSpec = {
  rSeriesFixOhm: 15000,
  rParallelFixOhm: 15000,
  cSeriesF: 0.0022e-6,
  cParallelF: 820e-12,
  rGainPotOhm: 10000,
};

/**
 * Ecualizador Paramétrico doble del CATSAM 244 (basado en TASCAM Portastudio 244, 1982 — U102 NJM072D).
 *
 * Topología reconstruida de los dos puentes diferenciales con red Puente de Wien en cascada:
 *  - Banda LOW/MID (62 Hz – 1.5 kHz): R125=R126=10 kΩ, VR03 GAIN=10 kΩ, VR03 FREQ=100 kΩ(C,C),
 *    R123=R124=3.9 kΩ, C112=39 nF, C113=15 nF. Realce/atenuación máx. físico del puente: ±15.85 dB.
 *  - Banda MID/HIGH (1 kHz – 8 kHz): R121=R122=10 kΩ, VR02 GAIN=10 kΩ, VR02 FREQ=100 kΩ(C,C),
 *    R119=R120=15 kΩ, C110=2.2 nF, C111=820 pF. Realce/atenuación máx. físico del puente: ±16.08 dB.
 *
 * Relación exacta frecuencia – ganancia – ancho de banda (Q proporcional del circuito):
 *  - H(s) = (1 + (c1 + δ) s + c2 s^2) / (1 + (c1 - δ) s + c2 s^2)
 *    donde R_se = R_f + R_s_fix + α(1-α)R_pot, R_p = R_f + R_p_fix,
 *    c2 = R_se * R_p * C_s * C_p = 1/ω0^2, c1 = R_se*C_s + R_p*C_p, δ = (2α-1)*R_p*C_s.
 *  - El ancho de banda resulta intrínsecamente proporcional a la ganancia: Q de media ganancia varía
 *    de ~0.44 (ajustes suaves ±3 dB) a ~0.64 (extremos ±15–16 dB, Q_-3dB ≈ 1.55), sin utilizar un
 *    filtro peaking de Q constante arbitrario.
 *  - Discretización de orden 2 con preservación exacta de polos analógicos (invariancia al impulso / MZT)
 *    y ajuste algebraico de ceros en DC, frecuencia central ω0 y Nyquist (|H(jπfs)|), utilizando la
 *    forma recíproca de fase mínima para cortes (gainDb < 0). Elimina la caída artificial hacia
 *    0 dB en Nyquist de la bilineal estándar y reduce el error máx. en 20 Hz–20 kHz de >4.5 dB a <0.75 dB.
 */
export class ParametricEq244 implements ChannelEqualizer {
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

  constructor(sampleRate: number, eqConfig: EqualizerHardwareConfig = TASCAM_244_CONFIG.equalizer) {
    this.sampleRate = sampleRate;
    this.eqConfig = eqConfig;
    this.lowMid = new BiquadFilter(sampleRate);
    this.midHigh = new BiquadFilter(sampleRate);
    this.update(250, 0, 3000, 0, true);
  }

  private computeWienParams(
    spec: WienBandSpec,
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

    // Resolver posición de potenciómetro α ∈ [0, 1] que entrega exactamente la ganancia pedida en ω0
    const peakGainAtAlpha = (alpha: number, rf: number): number => {
      const rSe = rf + spec.rSeriesFixOhm + alpha * (1 - alpha) * spec.rGainPotOhm;
      const rP = rf + spec.rParallelFixOhm;
      const c1 = rSe * spec.cSeriesF + rP * spec.cParallelF;
      const delta = (2 * alpha - 1) * rP * spec.cSeriesF;
      return (c1 + delta) / Math.max(1e-18, c1 - delta);
    };

    // Iteración acoplada (2 pasos externos para compensar carga Thevenin α(1-α)*10k sobre Rf)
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
      // Resolver (Rf + R_s_fix + R_th)(Rf + R_p_fix) = Kc con R_s_fix === R_p_fix:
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

    // Para cortes (b1c < a1c), diseñamos el realce recíproco (b1c <-> a1c) y luego invertimos H(z)
    // aprovechando la factorización de fase mínima para garantizar estabilidad y simetría boost/cut.
    const isCut = b1c < a1c;
    const boostNumLin = isCut ? a1c : b1c;
    const boostDenLin = isCut ? b1c : a1c;

    // 1. Polos del realce por invariancia al impulso / MZT: z = exp(s / fs)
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

    // 2. Ajuste algebraico de |H(z)|^2 en DC (x=0), ω0 (x1) y Nyquist (x2=1)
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
          // Inversión recíproca normalizada por b0: (1 + a1 z^-1 + a2 z^-2) / (b0 + b1 z^-1 + b2 z^-2)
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

    // Respaldo bilineal pre-warped solo ante tasas de muestreo degeneradas fuera de banda audible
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
      this.cachedLowCoeffs = this.computeWienParams(LOW_MID_WIEN_SPEC, fLow, gLow);
    }
    if (lowChanged || immediate) {
      const c = this.cachedLowCoeffs;
      this.lowMid.setCoefficients(c.b0, c.b1, c.b2, c.a1, c.a2, immediate);
    }

    const highChanged = fHigh !== this.lastHighFreqHz || gHigh !== this.lastHighGainDb;
    if (highChanged) {
      this.lastHighFreqHz = fHigh;
      this.lastHighGainDb = gHigh;
      this.cachedHighCoeffs = this.computeWienParams(MID_HIGH_WIEN_SPEC, fHigh, gHigh);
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
    // Techo de operacional NJM072D (±12 V -> ~±11 V pico ≈ 2.45 u.i.)
    const opCeiling = 2.45;
    if (y > opCeiling * 0.9 || y < -opCeiling * 0.9) {
      const absY = Math.abs(y);
      const knee = opCeiling * 0.9;
      const span = opCeiling - knee;
      return Math.sign(y) * (knee + span * Math.tanh((absY - knee) / span));
    }
    return y;
  }
}
