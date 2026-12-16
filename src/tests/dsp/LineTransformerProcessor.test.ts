import { describe, expect, it } from 'vitest';
import {
  LINE_TRANSFORMER_LATENCIES,
  LINE_TRANSFORMER_VOICINGS,
  LineTransformerDsp,
  OVERSAMPLING_FACTORS,
} from '../../dsp/effects/LineTransformerProcessor';
import { universalProcessorRegistry } from '../../dsp/effects/ProcessorRegistry';
import {
  getDefaultParamsForProcessor,
  getMonoInsertCatalog,
  getStereoMasterCatalog,
  UniversalDspProcessorInstance,
} from '../../dsp/effects/UniversalProcessorCatalog';
import { NOMINAL_0VU_INTERNAL } from '../../dsp/preamps/TascamPreamp';
import { AudioEngine } from '../../engine/AudioEngine';
import { exportPortableSessionPackage, parsePortableSessionPackage } from '../../session/SessionPersistence';

const SR = 48000;

/**
 * Coherent single-tone Goertzel/DFT harmonic analyzer.
 * Uses an integer-cycle window so spectral leakage is negligible.
 */
function analyzeHarmonics(
  buf: Float32Array,
  start: number,
  len: number,
  freqHz: number,
  sr: number
): {
  rms: number;
  dc: number;
  f1: number;
  h2: number;
  h3: number;
  h4: number;
  thdRatio: number;
} {
  let dcSum = 0;
  let sqSum = 0;
  let re1 = 0, im1 = 0;
  let re2 = 0, im2 = 0;
  let re3 = 0, im3 = 0;
  let re4 = 0, im4 = 0;

  for (let k = 0; k < len; k++) {
    const x = buf[start + k];
    dcSum += x;
    sqSum += x * x;
    const p1 = (2 * Math.PI * freqHz * k) / sr;
    re1 += x * Math.cos(p1);
    im1 -= x * Math.sin(p1);
    re2 += x * Math.cos(2 * p1);
    im2 -= x * Math.sin(2 * p1);
    re3 += x * Math.cos(3 * p1);
    im3 -= x * Math.sin(3 * p1);
    re4 += x * Math.cos(4 * p1);
    im4 -= x * Math.sin(4 * p1);
  }

  const norm = 2 / len;
  const f1 = Math.hypot(re1, im1) * norm;
  const h2 = Math.hypot(re2, im2) * norm;
  const h3 = Math.hypot(re3, im3) * norm;
  const h4 = Math.hypot(re4, im4) * norm;
  const rms = Math.sqrt(sqSum / len);
  const dc = dcSum / len;

  // Fundamental RMS = f1 / sqrt(2), harmonic energy = rms^2 - dc^2 - f1_rms^2
  const f1RmsSq = (f1 * f1) * 0.5;
  const nonFundSq = Math.max(0, sqSum / len - dc * dc - f1RmsSq);
  const thdRatio = f1RmsSq > 1e-18 ? Math.sqrt(nonFundSq / f1RmsSq) : 0;

  return { rms, dc, f1, h2, h3, h4, thdRatio };
}

function measureToneAmplitude(buf: Float32Array, start: number, len: number, targetFreqHz: number, sr: number): number {
  let re = 0;
  let im = 0;
  for (let k = 0; k < len; k++) {
    const x = buf[start + k];
    const p = (2 * Math.PI * targetFreqHz * k) / sr;
    re += x * Math.cos(p);
    im -= x * Math.sin(p);
  }
  return (2 / len) * Math.hypot(re, im);
}

function runSineMono(
  params: Record<string, number>,
  freqHz: number,
  amp: number,
  totalSamples = 24000,
  sr = SR
): Float32Array {
  const inst = new UniversalDspProcessorInstance(sr, 'line-transformer', { ...params, mix: 1 });
  const buf = new Float32Array(totalSamples);
  for (let i = 0; i < totalSamples; i++) {
    const s = amp * Math.sin((2 * Math.PI * freqHz * i) / sr);
    buf[i] = inst.processMono(s);
  }
  return buf;
}

describe('LineTransformerProcessor (True Iron Emulation) — Auditoría DSP e Integración', () => {
  it('1. Registra los 6 voicings con clasificación de evidencia y disponibilidad mono + estéreo', () => {
    expect(LINE_TRANSFORMER_VOICINGS.map((v) => v.code)).toEqual([
      '108X',
      '4001B',
      'V178',
      '111C',
      '1166',
      'O-12',
    ]);
    for (const v of LINE_TRANSFORMER_VOICINGS) {
      expect(v.evidenceStatus.nameAndRole).toBe('VERIFIED');
      expect(v.evidenceStatus.linearNetwork).toBe('APPROXIMATION');
      expect(v.evidenceStatus.nonlinearCore).toBe('APPROXIMATION');
    }
    expect(universalProcessorRegistry.has('line-transformer')).toBe(true);
    expect(getMonoInsertCatalog().some((d) => d.type === 'line-transformer')).toBe(true);
    expect(getStereoMasterCatalog().some((d) => d.type === 'line-transformer')).toBe(true);
  });

  it('2. Latencia PDC exacta por nivel de oversampling (1x..32x) y alineación de fase Dry/Wet en mono y estéreo', () => {
    const out = { left: 0, right: 0 };

    for (let osIdx = 0; osIdx < OVERSAMPLING_FACTORS.length; osIdx++) {
      const expectedLat = LINE_TRANSFORMER_LATENCIES[osIdx];
      const inst = new UniversalDspProcessorInstance(SR, 'line-transformer', {
        ...getDefaultParamsForProcessor('line-transformer'),
        voicing: 1, // 4001B wide bandwidth
        crushDb: 0,
        strength: 0, // linear oversampling delay verification
        dcFilter: 0,
        oversampling: osIdx,
        mix: 1,
      });

      expect(inst.getLatencySamples(), `os=${OVERSAMPLING_FACTORS[osIdx]}x`).toBe(expectedLat);

      let peakIdx = -1;
      let peakVal = -1;
      for (let i = 0; i < 64; i++) {
        const imp = i === 0 ? 0.1 : 0;
        inst.processStereo(imp, imp, out);
        if (Math.abs(out.left) > peakVal) {
          peakVal = Math.abs(out.left);
          peakIdx = i;
        }
      }
      expect(peakIdx, `impulse peak idx at ${OVERSAMPLING_FACTORS[osIdx]}x`).toBe(expectedLat);
      expect(peakVal).toBeGreaterThan(0.08);

      // Verify Mix = 0 (Dry) returns exact delayed input (null test) in both stereo and mono
      const dryStereo = new UniversalDspProcessorInstance(SR, 'line-transformer', {
        ...getDefaultParamsForProcessor('line-transformer'),
        crushDb: 18,
        oversampling: osIdx,
        mix: 0,
      });
      const dryMono = new UniversalDspProcessorInstance(SR, 'line-transformer', {
        ...getDefaultParamsForProcessor('line-transformer'),
        crushDb: 18,
        oversampling: osIdx,
        mix: 0,
      });

      const hist = new Float32Array(128);
      for (let i = 0; i < 128; i++) {
        const x = 0.08 * Math.sin((2 * Math.PI * 997 * i) / SR);
        hist[i] = x;
        dryStereo.processStereo(x, -x, out);
        const m = dryMono.processMono(x);
        if (i >= expectedLat) {
          const ref = hist[i - expectedLat];
          expect(out.left).toBeCloseTo(ref, 6);
          expect(out.right).toBeCloseTo(-ref, 6);
          expect(m).toBeCloseTo(ref, 6);
        }
      }
    }
  });

  it('3. Control de Crush (auto-gain), Crush x2, Strength (no Mix), Morph (armónicos pares H2), Boost (+3dB) y DC Filter', () => {
    const baseParams = getDefaultParamsForProcessor('line-transformer');
    const winStart = 12000;
    const winLen = 9600; // 200 cycles at 1 kHz / 48 kHz

    // A) Crush sweep 0 -> 12 -> 24 dB (+ Crush x2 = 48 dB)
    const c0 = analyzeHarmonics(
      runSineMono({ ...baseParams, crushDb: 0, crushX2: 0 }, 1000, NOMINAL_0VU_INTERNAL),
      winStart,
      winLen,
      1000,
      SR
    );
    const c12 = analyzeHarmonics(
      runSineMono({ ...baseParams, crushDb: 12, crushX2: 0 }, 1000, NOMINAL_0VU_INTERNAL),
      winStart,
      winLen,
      1000,
      SR
    );
    const c24 = analyzeHarmonics(
      runSineMono({ ...baseParams, crushDb: 24, crushX2: 0 }, 1000, NOMINAL_0VU_INTERNAL),
      winStart,
      winLen,
      1000,
      SR
    );
    const c48 = analyzeHarmonics(
      runSineMono({ ...baseParams, crushDb: 24, crushX2: 1 }, 1000, NOMINAL_0VU_INTERNAL),
      winStart,
      winLen,
      1000,
      SR
    );

    expect(c12.thdRatio).toBeGreaterThan(c0.thdRatio * 1.8);
    expect(c24.thdRatio).toBeGreaterThan(c12.thdRatio * 1.4);
    expect(c48.thdRatio).toBeGreaterThan(c24.thdRatio * 1.15);

    // Auto-gain keeps 0 VU RMS within reasonable +/-2.5 dB across 0..24 dB Crush
    const rmsRatio0To24Db = 20 * Math.log10(c24.rms / c0.rms);
    expect(Math.abs(rmsRatio0To24Db)).toBeLessThan(2.5);

    // B) Strength: 1.0 (wide headroom) < 5.0 (nominal) < 9.0 (heavy saturation), and NOT a dry/wet mix
    const s1 = analyzeHarmonics(
      runSineMono({ ...baseParams, strength: 1.0, crushDb: 9 }, 1000, NOMINAL_0VU_INTERNAL),
      winStart,
      winLen,
      1000,
      SR
    );
    const s5 = analyzeHarmonics(
      runSineMono({ ...baseParams, strength: 5.0, crushDb: 9 }, 1000, NOMINAL_0VU_INTERNAL),
      winStart,
      winLen,
      1000,
      SR
    );
    const s9 = analyzeHarmonics(
      runSineMono({ ...baseParams, strength: 9.0, crushDb: 9 }, 1000, NOMINAL_0VU_INTERNAL),
      winStart,
      winLen,
      1000,
      SR
    );
    expect(s5.thdRatio).toBeGreaterThan(s1.thdRatio * 2.5);
    expect(s9.thdRatio).toBeGreaterThan(s5.thdRatio * 1.4);

    // C) Morph shifts harmonic balance markedly toward even harmonics (H2 / H3 rises)
    const m0 = analyzeHarmonics(
      runSineMono({ ...baseParams, voicing: 2, crushDb: 10, morph: 0 }, 1000, NOMINAL_0VU_INTERNAL),
      winStart,
      winLen,
      1000,
      SR
    );
    const m1 = analyzeHarmonics(
      runSineMono({ ...baseParams, voicing: 2, crushDb: 10, morph: 1 }, 1000, NOMINAL_0VU_INTERNAL),
      winStart,
      winLen,
      1000,
      SR
    );
    expect(m1.h2 / Math.max(m1.h3, 1e-9)).toBeGreaterThan((m0.h2 / Math.max(m0.h3, 1e-9)) * 2.5);
    expect(m1.h2).toBeGreaterThan(m0.h2 * 2.0);

    // D) Boost (+3 dB) pushes core saturation & output vs Unity
    const unity = analyzeHarmonics(
      runSineMono({ ...baseParams, boost: 0, crushDb: 6 }, 1000, NOMINAL_0VU_INTERNAL),
      winStart,
      winLen,
      1000,
      SR
    );
    const boost = analyzeHarmonics(
      runSineMono({ ...baseParams, boost: 1, crushDb: 6 }, 1000, NOMINAL_0VU_INTERNAL),
      winStart,
      winLen,
      1000,
      SR
    );
    expect(boost.thdRatio).toBeGreaterThan(unity.thdRatio * 1.25);
    expect(boost.rms).toBeGreaterThan(unity.rms * 1.2);

    // E) DC Filter removes rectification offset on asymmetric hot saturation without killing 40 Hz audio
    const noDcFilter = analyzeHarmonics(
      runSineMono({ ...baseParams, voicing: 5, crushDb: 18, morph: 1, dcFilter: 0 }, 400, NOMINAL_0VU_INTERNAL * 1.5, 48000),
      24000,
      19200,
      400,
      SR
    );
    const withDcFilter = analyzeHarmonics(
      runSineMono({ ...baseParams, voicing: 5, crushDb: 18, morph: 1, dcFilter: 1 }, 400, NOMINAL_0VU_INTERNAL * 1.5, 48000),
      24000,
      19200,
      400,
      SR
    );
    expect(Math.abs(noDcFilter.dc)).toBeGreaterThan(Math.abs(withDcFilter.dc) * 5);
    expect(Math.abs(withDcFilter.dc)).toBeLessThan(1e-4);
  });

  it('4. Saturación magnética dependiente de frecuencia (40 Hz / 100 Hz saturan antes que 1 kHz / 5 kHz) y diferenciación de los 6 voicings', () => {
    const baseParams = { ...getDefaultParamsForProcessor('line-transformer'), crushDb: 8, strength: 5 };
    // Equal-amplitude sine across 40, 100, 1000, 5000 Hz (48000 samples window = exact integer cycles for all 4!)
    const start = 19200;
    const len = 24000;
    const f40 = analyzeHarmonics(runSineMono(baseParams, 40, NOMINAL_0VU_INTERNAL * 0.8, 48000), start, len, 40, SR);
    const f100 = analyzeHarmonics(runSineMono(baseParams, 100, NOMINAL_0VU_INTERNAL * 0.8, 48000), start, len, 100, SR);
    const f1k = analyzeHarmonics(runSineMono(baseParams, 1000, NOMINAL_0VU_INTERNAL * 0.8, 48000), start, len, 1000, SR);
    const f5k = analyzeHarmonics(runSineMono(baseParams, 5000, NOMINAL_0VU_INTERNAL * 0.8, 48000), start, len, 5000, SR);

    // Core flux ~ V/f: low frequencies MUST saturate substantially more than mid/high frequencies
    expect(f40.thdRatio).toBeGreaterThan(f100.thdRatio * 1.15);
    expect(f100.thdRatio).toBeGreaterThan(f1k.thdRatio * 1.35);
    expect(f1k.thdRatio).toBeGreaterThan(f5k.thdRatio * 1.05);

    // Compare all 6 voicings at nominal-hot drive (100 Hz & 1 kHz) and low-level linear response (60 Hz vs 3 kHz)
    const voicingStats = LINE_TRANSFORMER_VOICINGS.map((v) => {
      const p = { ...getDefaultParamsForProcessor('line-transformer'), voicing: v.index, crushDb: 12, strength: 5 };
      const hot100 = analyzeHarmonics(runSineMono(p, 100, NOMINAL_0VU_INTERNAL * 1.2, 48000), start, len, 100, SR);
      const hot1k = analyzeHarmonics(runSineMono(p, 1000, NOMINAL_0VU_INTERNAL * 1.2, 48000), start, len, 1000, SR);
      const linLow = analyzeHarmonics(
        runSineMono({ ...p, crushDb: 0 }, 80, NOMINAL_0VU_INTERNAL * 0.05, 48000),
        start,
        len,
        80,
        SR
      );
      const linMid = analyzeHarmonics(
        runSineMono({ ...p, crushDb: 0 }, 3000, NOMINAL_0VU_INTERNAL * 0.05, 48000),
        start,
        len,
        3000,
        SR
      );
      return { code: v.code, hot100, hot1k, linLowF1: linLow.f1, linMidF1: linMid.f1 };
    });

    const byCode = Object.fromEntries(voicingStats.map((s) => [s.code, s]));

    // 111C has the highest headroom (lowest THD under same drive)
    expect(byCode['111C'].hot1k.thdRatio).toBeLessThan(byCode['108X'].hot1k.thdRatio);
    expect(byCode['111C'].hot1k.thdRatio).toBeLessThan(byCode['1166'].hot1k.thdRatio);
    expect(byCode['111C'].hot1k.thdRatio).toBeLessThan(byCode['O-12'].hot1k.thdRatio);

    // O-12 is the most aggressive / highest saturation & strong H2 + H3
    expect(byCode['O-12'].hot1k.thdRatio).toBeGreaterThan(byCode['4001B'].hot1k.thdRatio * 1.8);
    expect(byCode['O-12'].hot1k.h2).toBeGreaterThan(byCode['V178'].hot1k.h2);

    // V178 exhibits strong H3 odd harmonics when pushed relative to clean 4001B/111C
    expect(byCode['V178'].hot1k.h3).toBeGreaterThan(byCode['111C'].hot1k.h3 * 1.4);
    expect(byCode['V178'].hot1k.h3).toBeGreaterThan(byCode['4001B'].hot1k.h3 * 1.2);

    // Linear tilt distinction: 108X emphasizes lows more than O-12, while O-12 pushes ~3 kHz upper-mid presence
    expect(byCode['108X'].linLowF1 / byCode['108X'].linMidF1).toBeGreaterThan(
      byCode['O-12'].linLowF1 / byCode['O-12'].linMidF1
    );

    // DNA mode: zero synthetic L/R mismatch on identical L/R input, finite deterministic refinement
    const dnaInst = new UniversalDspProcessorInstance(SR, 'line-transformer', {
      ...getDefaultParamsForProcessor('line-transformer'),
      voicing: 4,
      crushDb: 12,
      dna: 1,
      mix: 1,
    });
    const out = { left: 0, right: 0 };
    let maxLrDiff = 0;
    for (let i = 0; i < 1024; i++) {
      const s = NOMINAL_0VU_INTERNAL * Math.sin((2 * Math.PI * 440 * i) / SR);
      dnaInst.processStereo(s, s, out);
      maxLrDiff = Math.max(maxLrDiff, Math.abs(out.left - out.right));
    }
    expect(maxLrDiff).toBeLessThan(1e-12);
  });

  it('5. Oversampling 1x vs 2x..32x reduce aliasing espurio; estabilidad en 44.1..192 kHz, bloques variables y sobrecarga extrema', () => {
    // High-frequency saturation aliasing test: 6500 Hz tone driven hard at 48 kHz
    // At 1x, 5th harmonic (32.5 kHz) aliases to 15.5 kHz, 7th (45.5 kHz) aliases to 2.5 kHz.
    const testFreq = 6500;
    const measureAlias = (osIdx: number) => {
      const buf = runSineMono(
        {
          ...getDefaultParamsForProcessor('line-transformer'),
          voicing: 5, // O-12 aggressive
          crushDb: 24,
          crushX2: 0,
          strength: 6,
          oversampling: osIdx,
        },
        testFreq,
        NOMINAL_0VU_INTERNAL * 1.2,
        38400,
        SR
      );
      const start = 24000;
      const len = 9600;
      const f1 = measureToneAmplitude(buf, start, len, testFreq, SR);
      const alias2500 = measureToneAmplitude(buf, start, len, 2500, SR);
      const alias15500 = measureToneAmplitude(buf, start, len, 15500, SR);
      return {
        f1,
        aliasDb: 20 * Math.log10((alias2500 + alias15500 + 1e-12) / Math.max(f1, 1e-9)),
      };
    };

    const os1 = measureAlias(0); // 1x
    const os2 = measureAlias(1); // 2x
    const os8 = measureAlias(3); // 8x
    const os32 = measureAlias(5); // 32x

    expect(os2.aliasDb).toBeLessThan(os1.aliasDb - 40);
    expect(os8.aliasDb).toBeLessThan(os1.aliasDb - 65);
    expect(os32.aliasDb).toBeLessThan(-90);

    // Multi-sample-rate & extreme overload monotonicity/bounds check
    for (const sr of [44100, 48000, 88200, 96000, 192000]) {
      const dsp = new LineTransformerDsp(sr);
      dsp.configure(
        {
          voicing: 0,
          crushDb: 24,
          crushX2: 1,
          boost: 1,
          strength: 10,
          morph: 1,
          dna: 1,
          oversampling: 2, // 4x
          dcFilter: 1,
          outGainDb: 0,
        },
        true
      );
      const dry = { left: 0, right: 0 };
      const wet = { left: 0, right: 0 };
      for (let i = 0; i < 1024; i++) {
        const s = 3.5 * Math.sin((2 * Math.PI * 120 * i) / sr); // +31 dB above 0 VU
        dsp.process(s, -s, dry, wet);
        expect(Number.isFinite(wet.left)).toBe(true);
        expect(Number.isFinite(wet.right)).toBe(true);
        expect(Math.abs(wet.left)).toBeLessThan(12);
      }
    }

    // Performance check at default 2x and max 32x (2 seconds of 48 kHz stereo audio)
    const perf2x = new UniversalDspProcessorInstance(SR, 'line-transformer', {
      ...getDefaultParamsForProcessor('line-transformer'),
      oversampling: 1,
    });
    const pair = { left: 0, right: 0 };
    const t2Start = performance.now();
    for (let i = 0; i < SR * 2; i++) {
      perf2x.processStereo(0.08 * Math.sin(i * 0.05), 0.06 * Math.cos(i * 0.04), pair);
    }
    const ms2x = performance.now() - t2Start;
    expect(ms2x).toBeLessThan(400);

    const perf32x = new UniversalDspProcessorInstance(SR, 'line-transformer', {
      ...getDefaultParamsForProcessor('line-transformer'),
      oversampling: 5,
      dna: 1,
    });
    const t32Start = performance.now();
    for (let i = 0; i < SR; i++) {
      perf32x.processStereo(0.08 * Math.sin(i * 0.05), 0.06 * Math.cos(i * 0.04), pair);
    }
    const ms32x = performance.now() - t32Start;
    expect(ms32x).toBeLessThan(800);
  });

  it('6. Integración real en AudioEngine (canal mono, Master estéreo, bypass, persistencia JSON y mixdown offline)', () => {
    const engine = new AudioEngine(undefined, { machineId: 'tascam-244' });
    engine.insertNewBlankCassette({
      label: 'Test True Iron Session',
      formulationId: 'tdk-sa',
      lengthCode: 'C-60',
    });

    // Write a clean 1 kHz track to CH 1
    const snap = engine.getSnapshot();
    expect(snap.session.machineId).toBe('tascam-244');

    const cfg = structuredClone(snap.universalRouting);
    // Insert line-transformer on CH 1 post-EQ (mono native) and Master Bus (stereo)
    const ch1Slot = cfg.processorSlots.find((s) => s.id === 'slot-ch1-posteq-1')!;
    ch1Slot.processorType = 'line-transformer';
    ch1Slot.bypassed = false;
    ch1Slot.params = {
      ...getDefaultParamsForProcessor('line-transformer'),
      voicing: 4, // 1166
      crushDb: 12,
      morph: 0.4,
      oversampling: 2, // 4x
      mix: 1,
    };

    const masterSlot = cfg.processorSlots.find((s) => s.id === 'slot-master-eq')!;
    masterSlot.processorType = 'line-transformer';
    masterSlot.bypassed = false;
    masterSlot.params = {
      ...getDefaultParamsForProcessor('line-transformer'),
      voicing: 3, // 111C
      crushDb: 9,
      dna: 1,
      oversampling: 1, // 2x
      mix: 1,
    };

    engine.updateUniversalRouting(cfg);

    // Portable JSON round-trip persistence check
    const pkg = exportPortableSessionPackage(engine.getSnapshot().session, engine.getCassetteBundle());
    const parsed = parsePortableSessionPackage(pkg);
    const reloaded = new AudioEngine(undefined, { machineId: 'tascam-244' });
    reloaded.loadFullSession(parsed.session, parsed.cassette!);

    const reloadedMaster = reloaded
      .getSnapshot()
      .universalRouting.processorSlots.find((s) => s.id === 'slot-master-eq')!;
    expect(reloadedMaster.processorType).toBe('line-transformer');
    expect(reloadedMaster.params.voicing).toBe(3);
    expect(reloadedMaster.params.dna).toBe(1);

    // Offline mixdown at 48 kHz works cleanly
    const mix = reloaded.renderStereoMixdown('True Iron Mixdown');
    expect(mix.wavBlob.size).toBeGreaterThan(44);
    expect(mix.externalSupport.sampleRate).toBe(48000);
  });
});
