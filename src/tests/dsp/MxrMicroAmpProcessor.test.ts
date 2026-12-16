import { describe, expect, it } from 'vitest';
import {
  DEFAULT_MXR_MICRO_AMP_PARAMS,
  MXR_MICRO_AMP_SCHEMATIC_SPECS,
  MxrMicroAmpDsp,
} from '../../dsp/effects/MxrMicroAmpProcessor';
import {
  getDefaultParamsForProcessor,
  getMonoInsertCatalog,
  getStereoMasterCatalog,
  UNIVERSAL_PROCESSOR_CATALOG,
  UniversalDspProcessorInstance,
} from '../../dsp/effects/UniversalProcessorCatalog';
import { NOMINAL_0VU_INTERNAL } from '../../dsp/preamps/TascamPreamp';
import { AudioEngine } from '../../engine/AudioEngine';
import {
  exportPortableSessionPackage,
  parsePortableSessionPackage,
} from '../../session/SessionPersistence';

const SR = 48000;

function measureToneGoertzel(
  buf: Float32Array,
  start: number,
  len: number,
  targetHz: number,
  sampleRate = SR
): number {
  const omega = (2 * Math.PI * targetHz) / sampleRate;
  let re = 0;
  let im = 0;
  for (let n = 0; n < len; n++) {
    const w = 0.5 * (1 - Math.cos((2 * Math.PI * n) / Math.max(1, len - 1)));
    const x = buf[start + n] * w;
    re += x * Math.cos(omega * n);
    im -= x * Math.sin(omega * n);
  }
  const scale = 2.0 / (len * 0.5);
  return Math.hypot(re, im) * scale;
}

function analyzeHarmonics(buf: Float32Array, start: number, len: number, f0: number, sampleRate = SR) {
  const f1 = measureToneGoertzel(buf, start, len, f0, sampleRate);
  const h2 = measureToneGoertzel(buf, start, len, f0 * 2, sampleRate);
  const h3 = measureToneGoertzel(buf, start, len, f0 * 3, sampleRate);
  const h4 = measureToneGoertzel(buf, start, len, f0 * 4, sampleRate);
  const thdPct = (Math.hypot(h2, h3, h4) / Math.max(1e-9, f1)) * 100;
  return { f1, h2, h3, h4, thdPct };
}

function renderMonoSine(
  params: Record<string, number>,
  freqHz: number,
  amp: number,
  totalSamples = 16000,
  sr = SR
): Float32Array {
  const inst = new UniversalDspProcessorInstance(sr, 'mxr-micro-amp', {
    ...getDefaultParamsForProcessor('mxr-micro-amp'),
    ...params,
  });
  const out = new Float32Array(totalSamples);
  for (let i = 0; i < totalSamples; i++) {
    out[i] = inst.processMono(amp * Math.sin((2 * Math.PI * freqHz * i) / sr));
  }
  return out;
}

describe('MXR Micro Amp (M133, 1978) — Circuito & Motor Universal', () => {
  it('1. Especificaciones exactas del esquemático M133 y presencia en catálogo mono/estéreo con 0 latencia', () => {
    expect(MXR_MICRO_AMP_SCHEMATIC_SPECS.supplyVolts).toBe(9.0);
    expect(MXR_MICRO_AMP_SCHEMATIC_SPECS.r1PulldownOhms).toBe(22_000_000);
    expect(MXR_MICRO_AMP_SCHEMATIC_SPECS.r2BiasOhms).toBe(10_000_000);
    expect(MXR_MICRO_AMP_SCHEMATIC_SPECS.r3SeriesOhms).toBe(1_000);
    expect(MXR_MICRO_AMP_SCHEMATIC_SPECS.r4FeedbackOhms).toBe(56_000);
    expect(MXR_MICRO_AMP_SCHEMATIC_SPECS.r5GainPotOhms).toBe(500_000);
    expect(MXR_MICRO_AMP_SCHEMATIC_SPECS.r6MinGainOhms).toBe(2_700);
    expect(MXR_MICRO_AMP_SCHEMATIC_SPECS.c1InFarads).toBeCloseTo(0.1e-6, 12);
    expect(MXR_MICRO_AMP_SCHEMATIC_SPECS.c2CompFarads).toBeCloseTo(47e-12, 15);
    expect(MXR_MICRO_AMP_SCHEMATIC_SPECS.c3GainFarads).toBeCloseTo(4.7e-6, 12);
    expect(MXR_MICRO_AMP_SCHEMATIC_SPECS.c5OutFarads).toBeCloseTo(15e-6, 12);
    expect(MXR_MICRO_AMP_SCHEMATIC_SPECS.nominalInputImpedanceOhms).toBe(6_875_000);

    const desc = UNIVERSAL_PROCESSOR_CATALOG.find((d) => d.type === 'mxr-micro-amp');
    expect(desc).toBeDefined();
    expect(desc?.category).toBe('saturation');
    expect(desc?.channelCompatibility).toBe('mono-and-stereo');
    expect(desc?.defaultLatencySamples ?? 0).toBe(0);
    expect(desc?.params.map((p) => p.key)).toEqual(['gain', 'mix']);

    expect(getMonoInsertCatalog().some((d) => d.type === 'mxr-micro-amp')).toBe(true);
    expect(getStereoMasterCatalog().some((d) => d.type === 'mxr-micro-amp')).toBe(true);
  });

  it('2. Respuesta en frecuencia transparente de alta impedancia: plana dentro de ±0.4 dB entre 40 Hz y 15 kHz', () => {
    const amp = NOMINAL_0VU_INTERNAL * 0.1;
    const measureGainDb = (freqHz: number): number => {
      const len = freqHz < 100 ? 48000 : 18000;
      const win = freqHz < 100 ? 24000 : 8000;
      const buf = renderMonoSine({ gain: 0.75, mix: 1.0 }, freqHz, amp, len);
      const outAmp = measureToneGoertzel(buf, len - win, win, freqHz, SR);
      return 20 * Math.log10(Math.max(1e-9, outAmp / amp));
    };

    const g20Hz = measureGainDb(20);
    const g40Hz = measureGainDb(40);
    const g250Hz = measureGainDb(250);
    const g1kHz = measureGainDb(1000);
    const g12kHz = measureGainDb(12000);
    const g15kHz = measureGainDb(15000);

    // Distinct from LPB-1: Micro Amp stays virtually ruler-flat across bass, mids, and air
    expect(Math.abs(g40Hz - g1kHz)).toBeLessThan(0.35);
    expect(Math.abs(g250Hz - g1kHz)).toBeLessThan(0.15);
    expect(Math.abs(g12kHz - g1kHz)).toBeLessThan(0.35);
    expect(Math.abs(g15kHz - g1kHz)).toBeLessThan(0.45);
    // Even at 20 Hz, C3 = 4.7 uF & C5 = 15 uF keep bass drop under ~1.3 dB
    expect(g1kHz - g20Hz).toBeLessThan(1.5);
  });

  it('3. Curva Reverse-Log (C500k) del potenciómetro Gain: ~+0.9 dB al mínimo (sin mute), ~+8.7 dB al centro y ~+26.7 dB al máximo', () => {
    const amp = NOMINAL_0VU_INTERNAL * 0.04; // Small signal stays strictly inside TL061 linear headroom
    const measureBoostDb = (gain: number): number => {
      const buf = renderMonoSine({ gain, mix: 1.0 }, 1000, amp, 16000);
      const outAmp = measureToneGoertzel(buf, 8000, 6000, 1000, SR);
      return 20 * Math.log10(Math.max(1e-9, outAmp / amp));
    };

    const gMin = measureBoostDb(0.0);
    const gQuarter = measureBoostDb(0.25);
    const gDefault = measureBoostDb(DEFAULT_MXR_MICRO_AMP_PARAMS.gain);
    const gNoon = measureBoostDb(0.5);
    const gThreeQuarters = measureBoostDb(0.75);
    const gMax = measureBoostDb(1.0);

    // 0% is non-inverting unity-plus (~1 + 56k / 502.7k = +0.92 dB), never muted
    expect(gMin).toBeGreaterThan(0.75);
    expect(gMin).toBeLessThan(1.1);

    // Reverse-log musical sweep
    expect(gQuarter).toBeGreaterThan(2.6);
    expect(gQuarter).toBeLessThan(3.8);

    expect(gDefault).toBeGreaterThan(5.8);
    expect(gDefault).toBeLessThan(7.4);

    expect(gNoon).toBeGreaterThan(8.0);
    expect(gNoon).toBeLessThan(9.4);

    expect(gThreeQuarters).toBeGreaterThan(16.5);
    expect(gThreeQuarters).toBeLessThan(18.2);

    // Max gain = 1 + 56k / 2.7k = 21.74x (~+26.74 dB)
    expect(gMax).toBeGreaterThan(26.2);
    expect(gMax).toBeLessThan(27.0);
  });

  it('4. Operacional BIFET TL061 a 9V: ultra-limpio a niveles nominales y saturación suave contra rieles solo al exceder headroom', () => {
    // At +17.4 dB gain with nominal 0 VU input (amp = 0.06 -> out ~ 0.44), TL061 stays ultra-clean
    const clean = analyzeHarmonics(
      renderMonoSine({ gain: 0.75, mix: 1.0 }, 440, NOMINAL_0VU_INTERNAL * 0.6, 20000),
      10000,
      8000,
      440,
      SR
    );
    expect(clean.thdPct).toBeLessThan(0.05);

    // Driven past 9V battery swing (+26.7 dB on hot input) produces smooth odd + subtle rail-asym H2/H3 saturation
    const overdriven = analyzeHarmonics(
      renderMonoSine({ gain: 1.0, mix: 1.0 }, 440, NOMINAL_0VU_INTERNAL * 2.5, 20000),
      10000,
      8000,
      440,
      SR
    );
    expect(overdriven.thdPct).toBeGreaterThan(5.0);
    expect(overdriven.h3).toBeGreaterThan(overdriven.h2);
    expect(overdriven.h2).toBeGreaterThan(1e-4);

    // Sub-audio DC servo + C5 blocks rectified DC offset on rail overload (8000 samples = 55 exact 330 Hz cycles)
    const hotBuf = renderMonoSine({ gain: 1.0, mix: 1.0 }, 330, NOMINAL_0VU_INTERNAL * 3.0, 48000);
    let dcMean = 0;
    for (let i = 40000; i < 48000; i++) dcMean += hotBuf[i];
    dcMean /= 8000;
    expect(Math.abs(dcMean)).toBeLessThan(1e-3);
  });

  it('5. Estabilidad extrema, multimuestreo (44.1/48/96 kHz), dual-mono sin diafonía, automatización suave y reset()', () => {
    const inst = new UniversalDspProcessorInstance(SR, 'mxr-micro-amp', {
      ...DEFAULT_MXR_MICRO_AMP_PARAMS,
      gain: 0.85,
    });
    const pair = { left: 0, right: 0 };
    let maxR = 0;
    for (let i = 0; i < 4096; i++) {
      inst.processStereo(NOMINAL_0VU_INTERNAL * 2.5 * Math.sin((2 * Math.PI * 330 * i) / SR), 0, pair);
      maxR = Math.max(maxR, Math.abs(pair.right));
    }
    expect(maxR).toBe(0);

    // Multi-sample-rate invariance & extreme overload stability
    const gainsBySr: number[] = [];
    for (const sr of [44100, 48000, 96000]) {
      const srInst = new UniversalDspProcessorInstance(sr, 'mxr-micro-amp', { gain: 0.75, mix: 1.0 });
      expect(srInst.getLatencySamples()).toBe(0);
      const buf = renderMonoSine({ gain: 0.75, mix: 1.0 }, 12000, NOMINAL_0VU_INTERNAL * 0.05, Math.floor(sr * 0.4), sr);
      const out12k = measureToneGoertzel(buf, Math.floor(sr * 0.2), Math.floor(sr * 0.15), 12000, sr);
      gainsBySr.push(20 * Math.log10(out12k / (NOMINAL_0VU_INTERNAL * 0.05)));

      for (let i = 0; i < 4096; i++) {
        const sig = i < 256 ? 12.0 * Math.sin((2 * Math.PI * 880 * i) / sr) : 1e-5;
        srInst.processStereo(sig, -sig, pair);
        expect(Number.isFinite(pair.left)).toBe(true);
        expect(Number.isFinite(pair.right)).toBe(true);
        expect(Math.abs(pair.left)).toBeLessThan(10.0);
      }
    }
    // High-frequency gain at 12 kHz stays within 0.25 dB across 44.1, 48, and 96 kHz
    expect(Math.max(...gainsBySr) - Math.min(...gainsBySr)).toBeLessThan(0.25);

    // Smooth clickless gain automation
    const auto = new MxrMicroAmpDsp(SR);
    auto.configure({ gain: 0.0 }, true);
    let prev = 0;
    for (let i = 0; i < 4000; i++) {
      prev = auto.processMono(NOMINAL_0VU_INTERNAL * 0.4 * Math.sin((2 * Math.PI * 220 * i) / SR));
    }
    auto.configure({ gain: 1.0 }, false);
    const next = auto.processMono(NOMINAL_0VU_INTERNAL * 0.4 * Math.sin((2 * Math.PI * 220 * 4000) / SR));
    expect(Math.abs(next - prev)).toBeLessThan(0.05);

    // Reset state parity
    const a = new UniversalDspProcessorInstance(SR, 'mxr-micro-amp', { gain: 0.65, mix: 1.0 });
    const b = new UniversalDspProcessorInstance(SR, 'mxr-micro-amp', { gain: 0.65, mix: 1.0 });
    for (let i = 0; i < 1024; i++) a.processMono(0.2 * Math.sin(i * 0.15));
    a.reset();
    for (let i = 0; i < 256; i++) {
      const x = 0.06 * Math.sin((2 * Math.PI * 440 * i) / SR);
      expect(a.processMono(x)).toBeCloseTo(b.processMono(x), 6);
    }
  });

  it('6. Integración en C.A.S.E. (canal mono, Master estéreo, bypass, persistencia JSON y render offline 48 kHz / 24-bit)', async () => {
    const engine = new AudioEngine(undefined, { machineId: 'tascam-244' });
    engine.insertNewBlankCassette({
      label: 'MXR Micro Amp Session',
      formulationId: 'tdk-sa',
      lengthCode: 'C-60',
    });

    const cfg = structuredClone(engine.getSnapshot().universalRouting);
    const ch1Slot = cfg.processorSlots.find((s) => s.id === 'slot-ch1-posteq-1')!;
    ch1Slot.processorType = 'mxr-micro-amp';
    ch1Slot.bypassed = false;
    ch1Slot.params = {
      ...getDefaultParamsForProcessor('mxr-micro-amp'),
      gain: 0.62,
      mix: 1.0,
    };

    const masterSlot = cfg.processorSlots.find((s) => s.id === 'slot-master-sat')!;
    masterSlot.processorType = 'mxr-micro-amp';
    masterSlot.bypassed = false;
    masterSlot.params = {
      ...getDefaultParamsForProcessor('mxr-micro-amp'),
      gain: 0.25,
      mix: 0.7,
    };

    engine.updateUniversalRouting(cfg);

    // Bypass toggle
    const bpCfg = structuredClone(engine.getSnapshot().universalRouting);
    bpCfg.processorSlots.find((s) => s.id === 'slot-master-sat')!.bypassed = true;
    engine.updateUniversalRouting(bpCfg);
    expect(
      engine.getSnapshot().universalRouting.processorSlots.find((s) => s.id === 'slot-master-sat')!.bypassed
    ).toBe(true);
    bpCfg.processorSlots.find((s) => s.id === 'slot-master-sat')!.bypassed = false;
    engine.updateUniversalRouting(bpCfg);

    // Portable JSON persistence round-trip
    const pkg = exportPortableSessionPackage(engine.getSnapshot().session, engine.getCassetteBundle());
    const parsed = parsePortableSessionPackage(pkg);
    const reloaded = new AudioEngine(undefined, { machineId: 'tascam-244' });
    reloaded.loadFullSession(parsed.session, parsed.cassette!);

    const reloadedCh1 = reloaded
      .getSnapshot()
      .universalRouting.processorSlots.find((s) => s.id === 'slot-ch1-posteq-1')!;
    const reloadedMaster = reloaded
      .getSnapshot()
      .universalRouting.processorSlots.find((s) => s.id === 'slot-master-sat')!;
    expect(reloadedCh1.processorType).toBe('mxr-micro-amp');
    expect(reloadedCh1.params.gain).toBeCloseTo(0.62, 5);
    expect(reloadedMaster.processorType).toBe('mxr-micro-amp');
    expect(reloadedMaster.params.gain).toBeCloseTo(0.25, 5);
    expect(reloadedMaster.params.mix).toBeCloseTo(0.7, 5);

    // Offline 48 kHz / 24-bit WAV mixdown
    const mixdown = reloaded.renderStereoMixdown('MXR Micro Amp Mixdown');
    expect(mixdown.wavBlob.size).toBeGreaterThan(44);
    expect(mixdown.externalSupport.sampleRate).toBe(48000);
    const wavBuf = new Uint8Array(await mixdown.wavBlob.arrayBuffer());
    const wavView = new DataView(wavBuf.buffer, wavBuf.byteOffset, wavBuf.byteLength);
    expect(wavView.getUint32(24, true)).toBe(48000);
    expect(wavView.getUint16(34, true)).toBe(24);
  });
});
