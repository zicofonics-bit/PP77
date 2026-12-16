import { describe, expect, it } from 'vitest';
import {
  getDefaultParamsForProcessor,
  UniversalDspProcessorInstance,
  type UniversalProcessorType,
} from '../../dsp/effects/UniversalProcessorCatalog';
import { Preamp144 } from '../../dsp/preamps/Preamp144';
import { Preamp244 } from '../../dsp/preamps/Preamp244';
import { NOMINAL_0VU_INTERNAL } from '../../dsp/preamps/TascamPreamp';
import { TASCAM_244_HARDWARE_CONFIG } from '../../machines/tascam244/Tascam244Config';
import { TEAC_144_HARDWARE_CONFIG } from '../../machines/teac144/Teac144Config';
import { StereoBusPair } from '../../mixer/Bus';

const SR = 48000;

function measureSecondHarmonicRatio(buf: Float32Array, start: number, freqHz: number, sr: number): number {
  const n = buf.length - start;
  let re1 = 0;
  let im1 = 0;
  let re2 = 0;
  let im2 = 0;
  for (let k = 0; k < n; k++) {
    const x = buf[start + k];
    const p1 = (2 * Math.PI * freqHz * k) / sr;
    const p2 = 2 * p1;
    re1 += x * Math.cos(p1);
    im1 -= x * Math.sin(p1);
    re2 += x * Math.cos(p2);
    im2 -= x * Math.sin(p2);
  }
  const mag1 = Math.hypot(re1, im1);
  const mag2 = Math.hypot(re2, im2);
  return mag1 > 1e-9 ? mag2 / mag1 : 0;
}

describe('Auditoría de Saturación — Monotonicidad, Bloqueo DC y Límites Físicos', () => {
  it('tape-saturator es estrictamente monótono sin inversión de fase en sobrecarga extrema y mantiene simetría vs asimetría sin deriva DC', () => {
    for (const biasColor of [-1, -0.5, 0, 0.5, 1]) {
      const inst = new UniversalDspProcessorInstance(SR, 'tape-saturator', {
        drive: 6.0,
        biasColor,
        outputDb: 0,
        mix: 1,
      });

      // En sobrecarga extrema (|norm*k| >> 19), Math.tanh en float64 alcanza su meseta física ±1.0
      // sin invertir ni replegar pendiente (>= prevOut), y dentro del rango activo es estrictamente creciente.
      let prevExtremeOut = -Infinity;
      const out = { left: 0, right: 0 };
      const extremeLevels = [-8, -4, -2, -1, -0.5, -0.15, -0.02, 0, 0.02, 0.15, 0.5, 1, 2, 4, 8];
      for (const level of extremeLevels) {
        inst.reset();
        inst.processStereo(level, level, out);
        expect(Number.isFinite(out.left)).toBe(true);
        expect(out.left).toBeGreaterThanOrEqual(prevExtremeOut);
        if (level < 0) expect(out.left).toBeLessThan(0);
        if (level > 0) expect(out.left).toBeGreaterThan(0);
        prevExtremeOut = out.left;
      }

      let prevActiveOut = -Infinity;
      const activeLevels = [-0.2, -0.1, -0.05, -0.01, 0, 0.01, 0.05, 0.1, 0.2];
      for (const level of activeLevels) {
        inst.reset();
        inst.processStereo(level, level, out);
        expect(out.left).toBeGreaterThan(prevActiveOut);
        prevActiveOut = out.left;
      }
    }

    // Deriva DC sobre seno caliente con biasColor = +1.0 y generación de 2º armónico par vs biasColor = 0
    const runSine = (biasColor: number) => {
      const inst = new UniversalDspProcessorInstance(SR, 'tape-saturator', {
        drive: 5.5,
        biasColor,
        outputDb: 0,
        mix: 1,
      });
      const n = SR * 2;
      const buf = new Float32Array(n);
      const out = { left: 0, right: 0 };
      for (let i = 0; i < n; i++) {
        const s = NOMINAL_0VU_INTERNAL * 3.5 * Math.sin((2 * Math.PI * 1000 * i) / SR);
        inst.processStereo(s, s, out);
        buf[i] = out.left;
      }
      let dcSum = 0;
      const start = Math.floor(n * 0.5);
      for (let i = start; i < n; i++) dcSum += buf[i];
      return {
        dcMean: dcSum / (n - start),
        h2Ratio: measureSecondHarmonicRatio(buf, start, 1000, SR),
      };
    };

    const sym = runSine(0);
    const asym = runSine(1.0);
    expect(Math.abs(sym.dcMean)).toBeLessThan(1e-4);
    expect(Math.abs(asym.dcMean)).toBeLessThan(1e-3);
    expect(asym.h2Ratio).toBeGreaterThan(0.03);
    expect(sym.h2Ratio).toBeLessThan(0.002);

    // mix = 0 entrega exactamente señal seca incluso después de saturación previa
    const dryCheck = new UniversalDspProcessorInstance(SR, 'tape-saturator', {
      drive: 6.0,
      biasColor: 1,
      outputDb: 6,
      mix: 0,
    });
    const out = { left: 0, right: 0 };
    dryCheck.processStereo(0.25, -0.35, out);
    expect(out.left).toBeCloseTo(0.25, 6);
    expect(out.right).toBeCloseTo(-0.35, 6);
  });

  it('todos los pedales de distorsión/overdrive/fuzz eliminan deriva DC en mono y estéreo y limpian estado con reset()', () => {
    const dirtTypes: UniversalProcessorType[] = [
      'proco-rat',
      'boss-sd1',
      'boss-ds2',
      'boss-hm2',
      'ehx-russian-big-muff',
      'zvex-fuzz-factory',
      'marshall-shredmaster',
      'dod-fx69-grunge',
      'zvex-woolly-mammoth',
    ];

    const n = SR * 2;
    const start = Math.floor(n * 0.5);
    const out = { left: 0, right: 0 };

    for (const type of dirtTypes) {
      const params = { ...getDefaultParamsForProcessor(type), mix: 1 };
      const stereo = new UniversalDspProcessorInstance(SR, type, params);
      const mono = new UniversalDspProcessorInstance(SR, type, params);

      let sumL = 0;
      let sumR = 0;
      let sumM = 0;
      let allFinite = true;
      for (let i = 0; i < n; i++) {
        const s = NOMINAL_0VU_INTERNAL * 2.5 * Math.sin((2 * Math.PI * 440 * i) / SR);
        stereo.processStereo(s, s * 0.85, out);
        const m = mono.processMono(s);
        if (!Number.isFinite(out.left) || !Number.isFinite(out.right) || !Number.isFinite(m)) {
          allFinite = false;
        }
        if (i >= start) {
          sumL += out.left;
          sumR += out.right;
          sumM += m;
        }
      }

      expect(allFinite, `${type} finite output`).toBe(true);
      const count = n - start;
      expect(Math.abs(sumL / count), `${type} DC L`).toBeLessThan(2e-3);
      expect(Math.abs(sumR / count), `${type} DC R`).toBeLessThan(2e-3);
      expect(Math.abs(sumM / count), `${type} DC Mono`).toBeLessThan(2e-3);

      // reset() debe restaurar exactamente la respuesta inicial ante un pulso idéntico
      const fresh = new UniversalDspProcessorInstance(SR, type, params);
      stereo.reset();
      const outA = { left: 0, right: 0 };
      const outB = { left: 0, right: 0 };
      for (let i = 0; i < 64; i++) {
        const s = NOMINAL_0VU_INTERNAL * Math.sin((2 * Math.PI * 330 * i) / SR);
        stereo.processStereo(s, s, outA);
        fresh.processStereo(s, s, outB);
        expect(outA.left, `${type} reset parity`).toBeCloseTo(outB.left, 6);
      }
    }
  });

  it('Preamp144 no invierte polaridad bajo sobrecarga extrema (+50 dB TRIM), Preamp244 y StereoBusPair se mantienen acotados y monótonos', () => {
    const p144 = new Preamp144(SR, TEAC_144_HARDWARE_CONFIG.preamp);
    p144.setTrimDb(50, true);
    // Calentar filtro con seno masivo y verificar polaridad negativa extrema sin foldback
    const n = 2048;
    for (let i = 0; i < n; i++) {
      const s = 0.35 * Math.sin((2 * Math.PI * 100 * i) / SR);
      const y = p144.processSample(s, true);
      expect(Number.isFinite(y)).toBe(true);
      // Para seno grande de 100 Hz (fuera de transitorio inicial), picos muy negativos deben seguir siendo negativos
      if (i > 400 && s < -0.3) {
        expect(y).toBeLessThan(0);
      }
    }

    const p244 = new Preamp244(SR, TASCAM_244_HARDWARE_CONFIG.preamp);
    p244.setTrimDb(45, true);
    for (let i = 0; i < n; i++) {
      const s = 0.25 * Math.sin((2 * Math.PI * 220 * i) / SR);
      const y = p244.processSample(s, true);
      expect(Number.isFinite(y)).toBe(true);
      if (i > 400 && s < -0.22) {
        expect(y).toBeLessThan(0);
      }
    }

    const bus = new StereoBusPair(TASCAM_244_HARDWARE_CONFIG.preamp);
    let prevBusOut = -Infinity;
    for (const lvl of [-10, -3, -1, -0.1, 0, 0.1, 1, 3, 10]) {
      const r = bus.sumAndLimit(lvl, lvl);
      expect(Number.isFinite(r.left)).toBe(true);
      expect(r.left).toBeGreaterThan(prevBusOut);
      prevBusOut = r.left;
    }
  });
});
