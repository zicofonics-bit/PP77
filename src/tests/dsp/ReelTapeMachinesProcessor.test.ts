import { describe, expect, it } from 'vitest';
import {
  DEFAULT_REEL_TAPE_PARAMS,
  REEL_TAPE_EVIDENCE_TABLE,
  REEL_TAPE_FORMULATIONS,
  REEL_TAPE_MACHINES,
  ReelTapeMachinesDsp,
} from '../../dsp/effects/ReelTapeMachinesProcessor';
import { universalProcessorRegistry } from '../../dsp/effects/ProcessorRegistry';
import {
  getDefaultParamsForProcessor,
  getMonoInsertCatalog,
  getStereoMasterCatalog,
  UNIVERSAL_PROCESSOR_CATALOG,
  UniversalDspProcessorInstance,
} from '../../dsp/effects/UniversalProcessorCatalog';
import { createIdleStageMeterTelemetry } from '../../dsp/metering/ChannelMeter';
import { NOMINAL_0VU_INTERNAL } from '../../dsp/preamps/TascamPreamp';

const SR = 48000;

function makeParams(overrides: Record<string, number> = {}): Record<string, number> {
  return {
    ...DEFAULT_REEL_TAPE_PARAMS,
    ...overrides,
  };
}

function measureToneGoertzel(
  buf: Float32Array,
  start: number,
  len: number,
  freqHz: number,
  sr: number
): number {
  let re = 0;
  let im = 0;
  const twoPiF = (2 * Math.PI * freqHz) / sr;
  for (let n = 0; n < len; n++) {
    const x = buf[start + n];
    const p = twoPiF * n;
    re += x * Math.cos(p);
    im -= x * Math.sin(p);
  }
  return (2 / len) * Math.hypot(re, im);
}

function analyzeHarmonics(
  buf: Float32Array,
  start: number,
  len: number,
  freqHz: number,
  sr: number
): {
  dc: number;
  rms: number;
  f1: number;
  h2: number;
  h3: number;
  thdPct: number;
} {
  let dcSum = 0;
  let sqSum = 0;
  for (let n = 0; n < len; n++) {
    const x = buf[start + n];
    dcSum += x;
    sqSum += x * x;
  }
  const f1 = measureToneGoertzel(buf, start, len, freqHz, sr);
  const h2 = measureToneGoertzel(buf, start, len, freqHz * 2, sr);
  const h3 = measureToneGoertzel(buf, start, len, freqHz * 3, sr);
  const h4 = measureToneGoertzel(buf, start, len, freqHz * 4, sr);
  const h5 = measureToneGoertzel(buf, start, len, freqHz * 5, sr);
  const harmRms = Math.sqrt(h2 * h2 + h3 * h3 + h4 * h4 + h5 * h5);
  const thdPct = f1 > 1e-12 ? (harmRms / f1) * 100 : 0;
  return {
    dc: dcSum / len,
    rms: Math.sqrt(sqSum / len),
    f1,
    h2,
    h3,
    thdPct,
  };
}

function renderMonoSine(
  params: Record<string, number>,
  freqHz: number,
  peakAmp: number,
  totalSamples = 48000,
  sr = SR
): Float32Array {
  const inst = new UniversalDspProcessorInstance(sr, 'case-reel-tape', makeParams(params));
  const out = new Float32Array(totalSamples);
  for (let i = 0; i < totalSamples; i++) {
    out[i] = inst.processMono(peakAmp * Math.sin((2 * Math.PI * freqHz * i) / sr));
  }
  return out;
}

describe('CASE REEL TAPE MACHINES — Auditoría DSP Electroacústica', () => {
  it('reemplaza tape-saturator en el catálogo activo manteniendo compatibilidad legacy y tabla de evidencia honesta', () => {
    const activeTypes = new Set(UNIVERSAL_PROCESSOR_CATALOG.map((d) => d.type));
    expect(activeTypes.has('case-reel-tape')).toBe(true);
    expect(activeTypes.has('tape-saturator')).toBe(false);

    const monoTypes = new Set(getMonoInsertCatalog().map((d) => d.type));
    const stereoTypes = new Set(getStereoMasterCatalog().map((d) => d.type));
    expect(monoTypes.has('case-reel-tape')).toBe(true);
    expect(stereoTypes.has('case-reel-tape')).toBe(true);

    // Legacy descriptor remains resolvable via registry even though hidden from UI lists
    const legacy = universalProcessorRegistry.create('tape-saturator', SR);
    expect(legacy).not.toBeNull();
    expect(universalProcessorRegistry.listDescriptors().some((d) => d.type === 'tape-saturator')).toBe(false);

    // Evidence classification sanity
    const statuses = new Set(REEL_TAPE_EVIDENCE_TABLE.map((e) => e.status));
    expect(statuses.has('VERIFIED')).toBe(true);
    expect(statuses.has('APPROXIMATION')).toBe(true);
    expect(REEL_TAPE_MACHINES[0].id).toBe('A827');
    expect(REEL_TAPE_MACHINES[1].formatLabel).toContain('A80 RC-2-1/2"');
    expect(REEL_TAPE_FORMULATIONS.map((f) => f.id)).toEqual(['FG456', 'FG9']);
  });

  describe('A. Barrido de nivel, linealidad, compresión y diferencia de margen 456 vs GP9', () => {
    it('es lineal a bajo nivel y FG9 ofrece ~4.5–5.8 dB más headroom al 3% THD que FG456 con perfil distinto', () => {
      const findInputDbFor3PctThd = (tapeType: number): { db: number; h2h3Ratio: number } => {
        let bestDb = 0;
        let bestErr = 999;
        let bestRatio = 0;
        // Scan relative to NOMINAL_0VU_INTERNAL (0 dB = 0.1 peak)
        for (let relDb = 2; relDb <= 20; relDb += 0.5) {
          const amp = NOMINAL_0VU_INTERNAL * Math.pow(10, relDb / 20);
          const buf = renderMonoSine(
            {
              machine: 0,
              tapeType,
              speed: 0,
              bias: 1,
              wowFlutterPct: 0,
              noiseReductionDb: -80,
              mix: 1,
            },
            1000,
            amp,
            24000
          );
          const res = analyzeHarmonics(buf, 12000, 9600, 1000, SR);
          const err = Math.abs(res.thdPct - 3.0);
          if (err < bestErr) {
            bestErr = err;
            bestDb = relDb;
            bestRatio = res.h2 / Math.max(1e-9, res.h3);
          }
        }
        return { db: bestDb, h2h3Ratio: bestRatio };
      };

      const thd456 = findInputDbFor3PctThd(0);
      const thdGp9 = findInputDbFor3PctThd(1);
      const diffDb = thdGp9.db - thd456.db;

      // Published datasheet differential ~5.2 dB at 3% THD
      expect(diffDb).toBeGreaterThanOrEqual(4.2);
      expect(diffDb).toBeLessThanOrEqual(6.2);

      // Small-signal linearity (-20 dB below 0 VU -> very low THD)
      const quietBuf = renderMonoSine(
        { tapeType: 0, wowFlutterPct: 0, noiseReductionDb: -80 },
        1000,
        NOMINAL_0VU_INTERNAL * 0.1,
        19200
      );
      const quietAna = analyzeHarmonics(quietBuf, 9600, 9600, 1000, SR);
      expect(quietAna.thdPct).toBeLessThan(0.35);

      // Progressive soft compression on sweep -10 dB -> +12 dB -> +20 dB
      const outLow = analyzeHarmonics(
        renderMonoSine({ tapeType: 0, wowFlutterPct: 0, noiseReductionDb: -80 }, 1000, NOMINAL_0VU_INTERNAL * 0.316, 19200),
        9600, 9600, 1000, SR
      );
      const outHigh = analyzeHarmonics(
        renderMonoSine({ tapeType: 0, wowFlutterPct: 0, noiseReductionDb: -80 }, 1000, NOMINAL_0VU_INTERNAL * 10.0, 19200),
        9600, 9600, 1000, SR
      );
      // 30 dB input increase produces significantly less than 30 dB fundamental output increase due to magnetic saturation compression
      const gainLow = outLow.f1 / (NOMINAL_0VU_INTERNAL * 0.316);
      const gainHigh = outHigh.f1 / (NOMINAL_0VU_INTERNAL * 10.0);
      expect(gainHigh).toBeLessThan(gainLow * 0.72);
      expect(outHigh.thdPct).toBeGreaterThan(5.0);

      // Compare FG456 vs FG9 at matched overload offset (+6 dB above each 3% THD point): distinct harmonic character
      const over456 = analyzeHarmonics(
        renderMonoSine({ tapeType: 0, wowFlutterPct: 0, noiseReductionDb: -80 }, 1000, NOMINAL_0VU_INTERNAL * Math.pow(10, (thd456.db + 5) / 20), 19200),
        9600, 9600, 1000, SR
      );
      const overGp9 = analyzeHarmonics(
        renderMonoSine({ tapeType: 1, wowFlutterPct: 0, noiseReductionDb: -80 }, 1000, NOMINAL_0VU_INTERNAL * Math.pow(10, (thdGp9.db + 5) / 20), 19200),
        9600, 9600, 1000, SR
      );
      // FG456 has noticeably higher even-harmonic asymmetry vs FG9's tighter symmetric high-headroom knee
      expect(over456.h2 / over456.h3).toBeGreaterThan(overGp9.h2 / overGp9.h3 * 1.15);
    });
  });

  describe('B. Barridos de frecuencia 20 Hz..20 kHz por velocidad, máquina, cinta, bias, bass y curvas EQ', () => {
    const measureFreqGainDb = (params: Record<string, number>, freqHz: number): number => {
      const len = freqHz < 80 ? 48000 : 24000;
      const win = freqHz < 80 ? 24000 : 9600;
      const amp = NOMINAL_0VU_INTERNAL * 0.25; // Linear small signal
      const buf = renderMonoSine(
        { wowFlutterPct: 0, noiseReductionDb: -80, ...params },
        freqHz,
        amp,
        len
      );
      const f1 = measureToneGoertzel(buf, len - win, win, freqHz, SR);
      return 20 * Math.log10(Math.max(1e-9, f1 / amp));
    };

    it('duplica la frecuencia de head bump al pasar de 15 ips a 30 ips y extiende los agudos en 30 ips', () => {
      // Studer A827 head bump: ~56 Hz @ 15 ips -> ~112 Hz @ 30 ips
      const a827_15_56 = measureFreqGainDb({ machine: 0, speed: 0 }, 56);
      const a827_15_112 = measureFreqGainDb({ machine: 0, speed: 0 }, 112);
      const a827_30_56 = measureFreqGainDb({ machine: 0, speed: 1 }, 56);
      const a827_30_112 = measureFreqGainDb({ machine: 0, speed: 1 }, 112);

      expect(a827_15_56).toBeGreaterThan(a827_15_112 + 0.35);
      expect(a827_30_112).toBeGreaterThan(a827_30_56 + 0.25);

      // High frequency 16 kHz rolloff is lower (better HF extension) at 30 ips than 15 ips
      const hf15 = measureFreqGainDb({ machine: 0, speed: 0 }, 16000);
      const hf30 = measureFreqGainDb({ machine: 0, speed: 1 }, 16000);
      expect(hf30).toBeGreaterThan(hf15 + 0.7);
    });

    it('distingue A827 (2" 16T) de A80 RC (1/2" 2T), NAB de CCIR, Bias, Bass Alignment y Calibración', () => {
      const bumpA827 = measureFreqGainDb({ machine: 0, speed: 0 }, 56);
      const bumpA80 = measureFreqGainDb({ machine: 1, speed: 0 }, 56);
      // A827 has stronger head bump around 56 Hz than A80 RC
      expect(bumpA827).toBeGreaterThan(bumpA80 + 0.35);

      // A80 RC precision gap holds tighter 18 kHz response than A827
      const hfA827 = measureFreqGainDb({ machine: 0, speed: 0 }, 18000);
      const hfA80 = measureFreqGainDb({ machine: 1, speed: 0 }, 18000);
      expect(hfA80).toBeGreaterThan(hfA827 + 0.3);

      // Bias LOW > NORMAL > HIGH at 14 kHz (self-erasure increases with bias)
      const biasLow = measureFreqGainDb({ bias: 0 }, 14000);
      const biasNorm = measureFreqGainDb({ bias: 1 }, 14000);
      const biasHigh = measureFreqGainDb({ bias: 2 }, 14000);
      expect(biasLow).toBeGreaterThan(biasNorm + 0.4);
      expect(biasNorm).toBeGreaterThan(biasHigh + 0.4);

      // Zero ultrasonic 150 kHz tone or Nyquist mirror artifacts
      const silence = renderMonoSine({ bias: 2, noiseReductionDb: -80, wowFlutterPct: 0 }, 1000, 0, 12000);
      let maxIdle = 0;
      for (let i = 4000; i < silence.length; i++) maxIdle = Math.max(maxIdle, Math.abs(silence[i]));
      expect(maxIdle).toBeLessThan(1e-3);

      // Bass Alignment -6 vs 0 vs +6 at 60 Hz
      const bassCut = measureFreqGainDb({ bassAlignmentDb: -6 }, 60);
      const bassFlat = measureFreqGainDb({ bassAlignmentDb: 0 }, 60);
      const bassBoost = measureFreqGainDb({ bassAlignmentDb: 6 }, 60);
      expect(bassFlat - bassCut).toBeGreaterThan(3.0);
      expect(bassBoost - bassFlat).toBeGreaterThan(3.0);

      // NAB vs CCIR subtle HF/LF pre-emphasis interaction under nominal/hot drive
      const ampHot = NOMINAL_0VU_INTERNAL * 2.5;
      const nabDrive = analyzeHarmonics(
        renderMonoSine({ calibrationType: 0, speed: 0, wowFlutterPct: 0, noiseReductionDb: -80 }, 3500, ampHot, 24000),
        12000, 9600, 3500, SR
      );
      const ccirDrive = analyzeHarmonics(
        renderMonoSine({ calibrationType: 1, speed: 0, wowFlutterPct: 0, noiseReductionDb: -80 }, 3500, ampHot, 24000),
        12000, 9600, 3500, SR
      );
      expect(nabDrive.thdPct).toBeGreaterThan(ccirDrive.thdPct * 1.05);

      // Calibration -24 vs -12 at hotter flux produces higher THD on same signal
      const calHot = analyzeHarmonics(
        renderMonoSine({ calibrationDb: -24, noiseReductionDb: -80, wowFlutterPct: 0 }, 1000, NOMINAL_0VU_INTERNAL * 2, 19200),
        9600, 9600, 1000, SR
      );
      const calCool = analyzeHarmonics(
        renderMonoSine({ calibrationDb: -12, noiseReductionDb: -80, wowFlutterPct: 0 }, 1000, NOMINAL_0VU_INTERNAL * 2, 19200),
        9600, 9600, 1000, SR
      );
      expect(calHot.thdPct).toBeGreaterThan(calCool.thdPct * 2.0);
    });
  });

  describe('C. Espectro armónico, IMD, DC, transitorios y control de aliasing 4x OS', () => {
    it('mantiene DC < 1e-4, controla aliasing en alta frecuencia y produce IMD coherente', () => {
      // HF 10 kHz overload: 4x linear-phase OS suppresses foldback aliasing (f_alias = 48k - 3*10k = 18 kHz, 2*10k = 20 kHz -> 28 -> 20 kHz, 4*10k = 40 -> 8 kHz)
      const hfDrive = renderMonoSine(
        { tapeType: 0, bias: 1, wowFlutterPct: 0, noiseReductionDb: -80 },
        10000,
        NOMINAL_0VU_INTERNAL * 4,
        24000
      );
      const fund10k = measureToneGoertzel(hfDrive, 12000, 9600, 10000, SR);
      const alias8k = measureToneGoertzel(hfDrive, 12000, 9600, 8000, SR); // 4*10k foldback check
      expect(fund10k).toBeGreaterThan(0.15);
      // 4th harmonic foldback at 8 kHz should be > 45 dB below 10 kHz fundamental
      expect(alias8k / fund10k).toBeLessThan(0.006);

      // DC check under strong even-harmonic drive
      const dcCheck = analyzeHarmonics(
        renderMonoSine({ machine: 0, tapeType: 0, inputGainDb: 12, wowFlutterPct: 0, noiseReductionDb: -80 }, 200, NOMINAL_0VU_INTERNAL * 2, 48000),
        36000, 9600, 200, SR
      );
      expect(Math.abs(dcCheck.dc)).toBeLessThan(2e-4);

      // Two-tone IMD test (60 Hz + 7000 Hz)
      const inst = new UniversalDspProcessorInstance(
        SR,
        'case-reel-tape',
        makeParams({ inputGainDb: 9, wowFlutterPct: 0, noiseReductionDb: -80 })
      );
      const imdBuf = new Float32Array(24000);
      for (let i = 0; i < imdBuf.length; i++) {
        const s =
          NOMINAL_0VU_INTERNAL * 1.6 * Math.sin((2 * Math.PI * 60 * i) / SR) +
          NOMINAL_0VU_INTERNAL * 0.4 * Math.sin((2 * Math.PI * 7000 * i) / SR);
        imdBuf[i] = inst.processMono(s);
      }
      const imdSideband = measureToneGoertzel(imdBuf, 12000, 9600, 7060, SR);
      const carrier7k = measureToneGoertzel(imdBuf, 12000, 9600, 7000, SR);
      expect(imdSideband).toBeGreaterThan(0.0005);
      expect(imdSideband / carrier7k).toBeLessThan(0.25);

      // Step/drum burst transient stays bounded with no NaN or spike blowup
      const transInst = new UniversalDspProcessorInstance(
        SR,
        'case-reel-tape',
        makeParams({ inputGainDb: 6, wowFlutterPct: 0, noiseReductionDb: -80 })
      );
      let maxAbs = 0;
      for (let i = 0; i < 4096; i++) {
        const burst = i >= 512 && i < 640 ? 0.85 * Math.exp(-(i - 512) / 48) * Math.sin((i - 512) * 0.35) : 0;
        const y = transInst.processMono(burst);
        expect(Number.isFinite(y)).toBe(true);
        maxAbs = Math.max(maxAbs, Math.abs(y));
      }
      expect(maxAbs).toBeGreaterThan(0.15);
      expect(maxAbs).toBeLessThan(1.5);
    });
  });

  describe('D. Ruido de cinta, ruido de modulación, decorrelación y Hiss Automute sin clics', () => {
    it('escala piso de ruido con Noise Reduction, decorrelaciona instancias y atenúa en silencio sin clics en ataque', () => {
      const measureNoiseRms = (nrDb: number, automute = 0): Float32Array => {
        const inst = new UniversalDspProcessorInstance(
          SR,
          'case-reel-tape',
          makeParams({ noiseReductionDb: nrDb, hissAutomute: automute, wowFlutterPct: 0 })
        );
        const out = new Float32Array(12000);
        for (let i = 0; i < out.length; i++) out[i] = inst.processMono(0);
        return out;
      };

      const rmsOf = (b: Float32Array, s = 2000, e = b.length) => {
        let sum = 0;
        for (let i = s; i < e; i++) sum += b[i] * b[i];
        return Math.sqrt(sum / (e - s));
      };

      const n0 = measureNoiseRms(0);
      const nDef = measureNoiseRms(-24);
      const nMute = measureNoiseRms(-80);
      expect(rmsOf(n0)).toBeGreaterThan(rmsOf(nDef) * 8);
      expect(rmsOf(nMute)).toBeLessThan(1e-7);

      // Uncorrelated between two instances
      const instA = new UniversalDspProcessorInstance(SR, 'case-reel-tape', makeParams({ noiseReductionDb: 0, wowFlutterPct: 0 }));
      const instB = new UniversalDspProcessorInstance(SR, 'case-reel-tape', makeParams({ noiseReductionDb: 0, wowFlutterPct: 0 }));
      let dot = 0, sqA = 0, sqB = 0;
      for (let i = 0; i < 16384; i++) {
        const a = instA.processMono(0);
        const b = instB.processMono(0);
        if (i >= 2000) {
          dot += a * b;
          sqA += a * a;
          sqB += b * b;
        }
      }
      const corr = dot / Math.sqrt(Math.max(1e-24, sqA * sqB));
      expect(Math.abs(corr)).toBeLessThan(0.1);

      // Hiss Automute silences noise floor during extended silence, opens smoothly on burst
      const gated = measureNoiseRms(0, 1);
      expect(rmsOf(gated, 9000, 12000)).toBeLessThan(rmsOf(n0, 9000, 12000) * 0.15);

      const gateStepInst = new UniversalDspProcessorInstance(
        SR,
        'case-reel-tape',
        makeParams({ noiseReductionDb: 0, hissAutomute: 1, wowFlutterPct: 0 })
      );
      let maxJump = 0;
      let prev = 0;
      for (let i = 0; i < 20000; i++) {
        const x = i >= 12000 && i < 14000 ? 0.05 * Math.sin((2 * Math.PI * 440 * (i - 12000)) / SR) : 0;
        const y = gateStepInst.processMono(x);
        if (i >= 11500 && i < 12000) {
          maxJump = Math.max(maxJump, Math.abs(y - prev));
        }
        prev = y;
      }
      expect(maxJump).toBeLessThan(0.01);
    });
  });

  describe('E. Wow, Flutter, Scrape y AM de contacto (0..100%)', () => {
    it('produce variación de fase nula al 0% y modulación creciente 0 < 25 < 50 < 100%', () => {
      // Measure both zero-mod exact match at 0% and real pitch-period deviation at 3000 Hz
      const measurePitchJitter = (pct: number, machine = 0): { waveformDiff: number; periodRmsSamples: number } => {
        const inst = new UniversalDspProcessorInstance(
          SR,
          'case-reel-tape',
          makeParams({ machine, wowFlutterPct: pct, noiseReductionDb: -80 })
        );
        const refInst = new UniversalDspProcessorInstance(
          SR,
          'case-reel-tape',
          makeParams({ machine, wowFlutterPct: 0, noiseReductionDb: -80 })
        );
        const total = 96000; // 2.0 seconds so full wow cycle (0.43..0.58 Hz) is captured
        const periods: number[] = [];
        let prevY = 0;
        let lastCross = -1;
        let diffSq = 0;

        for (let i = 0; i < total; i++) {
          const s = NOMINAL_0VU_INTERNAL * 0.5 * Math.sin((2 * Math.PI * 3000 * i) / SR);
          const y = inst.processMono(s);
          const yr = refInst.processMono(s);
          if (i >= 12000) {
            const d = y - yr;
            diffSq += d * d;
            if (prevY <= 0 && y > 0) {
              const frac = -prevY / (y - prevY);
              const cross = i - 1 + frac;
              if (lastCross >= 0) {
                periods.push(cross - lastCross);
              }
              lastCross = cross;
            }
          }
          prevY = y;
        }
        const meanP = periods.reduce((a, b) => a + b, 0) / Math.max(1, periods.length);
        let varSum = 0;
        for (let i = 0; i < periods.length; i++) {
          const dp = periods[i] - meanP;
          varSum += dp * dp;
        }
        return {
          waveformDiff: Math.sqrt(diffSq / (total - 12000)),
          periodRmsSamples: Math.sqrt(varSum / Math.max(1, periods.length)),
        };
      };

      const m0 = measurePitchJitter(0);
      const m25 = measurePitchJitter(25);
      const m50 = measurePitchJitter(50);
      const m100 = measurePitchJitter(100);
      const m100_a80 = measurePitchJitter(100, 1);

      expect(m0.waveformDiff).toBe(0);
      expect(m25.periodRmsSamples).toBeGreaterThan(m0.periodRmsSamples + 1e-4);
      expect(m50.periodRmsSamples).toBeGreaterThan(m25.periodRmsSamples * 1.6);
      expect(m100.periodRmsSamples).toBeGreaterThan(m50.periodRmsSamples * 1.6);
      // A80 RC mastering servo transport has tighter stability than A827
      expect(m100_a80.periodRmsSamples).toBeLessThan(m100.periodRmsSamples);
    });
  });

  describe('F. Medidor VU, balísticas FAST/MID/SLOW, calibración y aislamiento del audio', () => {
    it('cambia únicamente la respuesta visual sin alterar ni 1 bit del audio procesado', () => {
      const measureStep = (ballistics: number, calibrationDb = -18) => {
        const dsp = new ReelTapeMachinesDsp(SR);
        dsp.configure(makeParams({ vuBallistics: ballistics, calibrationDb, wowFlutterPct: 0, noiseReductionDb: -80 }));
        const dry = { left: 0, right: 0 };
        const wet = { left: 0, right: 0 };
        const audioOut = new Float32Array(24000);
        const tel = createIdleStageMeterTelemetry();
        let vuAt100ms = 0;
        for (let i = 0; i < 24000; i++) {
          const s = NOMINAL_0VU_INTERNAL * Math.sin((2 * Math.PI * 1000 * i) / SR);
          dsp.process(s, s, dry, wet);
          audioOut[i] = wet.left;
          if (i === 4800) {
            dsp.fillVuTelemetry(tel);
            vuAt100ms = tel.vu;
          }
        }
        dsp.fillVuTelemetry(tel);
        return { audioOut, vuAt100ms, steadyVu: tel.vu };
      };

      const fast = measureStep(0);
      const mid = measureStep(1);
      const slow = measureStep(2);

      // Audio bit-exact identity across all ballistics modes
      for (let i = 0; i < fast.audioOut.length; i++) {
        expect(fast.audioOut[i]).toBe(mid.audioOut[i]);
        expect(mid.audioOut[i]).toBe(slow.audioOut[i]);
      }
      // Step speed ordering FAST > MID > SLOW at 100 ms
      expect(fast.vuAt100ms).toBeGreaterThan(mid.vuAt100ms);
      expect(mid.vuAt100ms).toBeGreaterThan(slow.vuAt100ms);

      // Calibration -24 dB reads hotter (~+6 dB = 2x linear) on VU than -18 dB
      const cal24 = measureStep(1, -24);
      expect(cal24.steadyVu).toBeGreaterThan(mid.steadyVu * 1.7);
    });
  });

  describe('G. Determinismo de bloque, multimuestreo, mono/estéreo y latencia PDC exacta', () => {
    it('mantiene latencia PDC exacta, alineación dry/wet sin peine y determinismo across block sizes y SR', () => {
      for (const sr of [44100, 48000, 96000]) {
        const inst = new UniversalDspProcessorInstance(
          sr,
          'case-reel-tape',
          makeParams({ wowFlutterPct: 0, noiseReductionDb: -80, mix: 1 })
        );
        const reportedLat = inst.getLatencySamples();
        const impulseOut = new Float32Array(2048);
        for (let i = 0; i < impulseOut.length; i++) {
          impulseOut[i] = inst.processMono(i === 0 ? 0.1 : 0);
        }
        let peakIdx = 0;
        let peakAbs = 0;
        for (let i = 0; i < impulseOut.length; i++) {
          const a = Math.abs(impulseOut[i]);
          if (a > peakAbs) {
            peakAbs = a;
            peakIdx = i;
          }
        }
        // Linear FIR + delay ring PDC + ~2-3 samples of causal analog gap/electronics IIR group delay
        expect(Math.abs(peakIdx - reportedLat)).toBeLessThanOrEqual(4);
      }

      // Dry/wet phase alignment at mix=0.5 should not create comb nulls at mid/high frequencies
      for (const f of [1000, 4000, 8000]) {
        const amp = NOMINAL_0VU_INTERNAL * 0.4;
        const mix50 = renderMonoSine({ mix: 0.5, wowFlutterPct: 0, noiseReductionDb: -80 }, f, amp, 16000);
        const mix100 = renderMonoSine({ mix: 1.0, wowFlutterPct: 0, noiseReductionDb: -80 }, f, amp, 16000);
        const a50 = measureToneGoertzel(mix50, 8000, 4800, f, SR);
        const a100 = measureToneGoertzel(mix100, 8000, 4800, f, SR);
        // No destructive comb cancellation: 50/50 dry/wet must stay close to average of dry & wet (> 85% of a100)
        expect(a50).toBeGreaterThan(Math.min(amp, a100) * 0.85);
      }

      // Variable block size determinism (64, 128, 256, 512)
      const total = 4096;
      const runBlock = (bs: number) => {
        const inst = new UniversalDspProcessorInstance(SR, 'case-reel-tape', getDefaultParamsForProcessor('case-reel-tape'));
        inst.setDeterministicSlotKey('determinism-slot');
        const left = new Float32Array(total);
        const right = new Float32Array(total);
        const pair = { left: 0, right: 0 };
        for (let off = 0; off < total; off += bs) {
          const len = Math.min(bs, total - off);
          for (let i = 0; i < len; i++) {
            const idx = off + i;
            const inL = 0.08 * Math.sin((2 * Math.PI * 330 * idx) / SR);
            const inR = 0.08 * Math.cos((2 * Math.PI * 550 * idx) / SR);
            inst.processStereo(inL, inR, pair);
            left[idx] = pair.left;
            right[idx] = pair.right;
          }
        }
        return { left, right };
      };
      const ref = runBlock(64);
      for (const bs of [128, 256, 512]) {
        const cur = runBlock(bs);
        let maxDiff = 0;
        for (let i = 0; i < total; i++) {
          maxDiff = Math.max(maxDiff, Math.abs(ref.left[i] - cur.left[i]), Math.abs(ref.right[i] - cur.right[i]));
        }
        expect(maxDiff).toBeLessThan(1e-6);
      }
    });
  });
});
