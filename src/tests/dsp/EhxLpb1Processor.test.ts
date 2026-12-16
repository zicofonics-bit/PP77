import { describe, expect, it } from 'vitest';
import {
  DEFAULT_EHX_LPB1_PARAMS,
  EHX_LPB1_SCHEMATIC_SPECS,
  EhxLpb1Dsp,
} from '../../dsp/effects/EhxLpb1Processor';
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
  const cos = Math.cos(omega);
  const sin = Math.sin(omega);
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
  const inst = new UniversalDspProcessorInstance(sr, 'ehx-lpb1', {
    ...getDefaultParamsForProcessor('ehx-lpb1'),
    ...params,
  });
  const out = new Float32Array(totalSamples);
  for (let i = 0; i < totalSamples; i++) {
    out[i] = inst.processMono(amp * Math.sin((2 * Math.PI * freqHz * i) / sr));
  }
  return out;
}

describe('EHX LPB-1 Linear Power Booster (1968) — Circuito & Motor Universal', () => {
  it('1. Especificaciones del esquemático clásico y presencia en catálogo mono/estéreo con 0 latencia', () => {
    expect(EHX_LPB1_SCHEMATIC_SPECS.supplyVolts).toBe(9.0);
    expect(EHX_LPB1_SCHEMATIC_SPECS.r1BiasTopOhms).toBe(430_000);
    expect(EHX_LPB1_SCHEMATIC_SPECS.r2BiasBottomOhms).toBe(43_000);
    expect(EHX_LPB1_SCHEMATIC_SPECS.rEmitterOhms).toBe(390);
    expect(EHX_LPB1_SCHEMATIC_SPECS.rCollectorOhms).toBe(10_000);
    expect(EHX_LPB1_SCHEMATIC_SPECS.cInFarads).toBeCloseTo(0.1e-6, 12);
    expect(EHX_LPB1_SCHEMATIC_SPECS.cOutFarads).toBeCloseTo(0.1e-6, 12);
    expect(EHX_LPB1_SCHEMATIC_SPECS.boostPotOhms).toBe(100_000);

    const desc = UNIVERSAL_PROCESSOR_CATALOG.find((d) => d.type === 'ehx-lpb1');
    expect(desc).toBeDefined();
    expect(desc?.category).toBe('saturation');
    expect(desc?.channelCompatibility).toBe('mono-and-stereo');
    expect(desc?.defaultLatencySamples ?? 0).toBe(0);
    expect(desc?.params.map((p) => p.key)).toEqual(['boost', 'mix']);

    expect(getMonoInsertCatalog().some((d) => d.type === 'ehx-lpb1')).toBe(true);
    expect(getStereoMasterCatalog().some((d) => d.type === 'ehx-lpb1')).toBe(true);
  });

  it('2. Respuesta en frecuencia fiel: acoplamiento C_in 0.1 µF (~48 Hz), banda media plana y leve calidez de carga (~7.8 kHz)', () => {
    // At low drive & unity-ish boost (~0.25), check frequency shape relative to 1 kHz
    const amp = NOMINAL_0VU_INTERNAL * 0.12;
    const measureGainDb = (freqHz: number): number => {
      const len = freqHz < 100 ? 36000 : 18000;
      const win = freqHz < 100 ? 18000 : 8000;
      const buf = renderMonoSine({ boost: 0.25, mix: 1.0 }, freqHz, amp, len);
      const outAmp = measureToneGoertzel(buf, len - win, win, freqHz, SR);
      return 20 * Math.log10(Math.max(1e-9, outAmp / amp));
    };

    const g20Hz = measureGainDb(20);
    const g48Hz = measureGainDb(48);
    const g250Hz = measureGainDb(250);
    const g1kHz = measureGainDb(1000);
    const g12kHz = measureGainDb(12000);

    // Midband flatness (250 Hz vs 1 kHz)
    expect(Math.abs(g250Hz - g1kHz)).toBeLessThan(0.25);

    // 0.1 uF input coupling cap (~48 Hz HPF) + 0.1 uF output cap (~20 Hz HPF):
    // ~3.5 dB attenuation at 48 Hz, heavy sub-bass rolloff at 20 Hz
    expect(g1kHz - g48Hz).toBeGreaterThan(2.0);
    expect(g1kHz - g48Hz).toBeLessThan(5.0);
    expect(g1kHz - g20Hz).toBeGreaterThan(10.0);

    // Subtle passive pickup load shelf (~-0.85 dB around 7.8 kHz) without harsh dulling
    expect(g1kHz - g12kHz).toBeGreaterThan(0.5);
    expect(g1kHz - g12kHz).toBeLessThan(3.5);
  });

  it('3. Curva logarítmica A100k del potenciómetro Boost: mute en 0%, ~unidad cerca de 25%, hasta +25–26 dB al 100%', () => {
    const amp = NOMINAL_0VU_INTERNAL * 0.05; // Small signal avoids BJT saturation ceiling
    const measureBoostDb = (boost: number): number => {
      const buf = renderMonoSine({ boost, mix: 1.0 }, 1000, amp, 16000);
      const outAmp = measureToneGoertzel(buf, 8000, 6000, 1000, SR);
      return 20 * Math.log10(Math.max(1e-9, outAmp / amp));
    };

    const gMin = measureBoostDb(0.0);
    const gUnity = measureBoostDb(0.25);
    const gDefault = measureBoostDb(DEFAULT_EHX_LPB1_PARAMS.boost);
    const gNoon = measureBoostDb(0.5);
    const gMax = measureBoostDb(1.0);

    // 0% mutes pot wiper to ground
    expect(gMin).toBeLessThan(-80);
    // ~25% (9 o'clock) sits very close to unity (0 dB +/- 0.8 dB)
    expect(Math.abs(gUnity)).toBeLessThan(0.8);
    // Default (38%) delivers musical clean boost (~+7.5 dB)
    expect(gDefault).toBeGreaterThan(6.5);
    expect(gDefault).toBeLessThan(9.0);
    // Noon (50%) ~ +13 dB
    expect(gNoon).toBeGreaterThan(12.0);
    expect(gNoon).toBeLessThan(14.5);
    // Max (100%) reaches classic ~+26 dB common-emitter voltage gain
    expect(gMax).toBeGreaterThan(24.8);
    expect(gMax).toBeLessThan(26.5);
  });

  it('4. Saturación asimétrica de transistor BJT 2N5133/2N5088: limpio a bajo nivel, armónicos H2+H3 y bloqueo DC al empujar', () => {
    const clean = analyzeHarmonics(
      renderMonoSine({ boost: 0.45, mix: 1.0 }, 440, NOMINAL_0VU_INTERNAL * 0.1, 20000),
      10000,
      8000,
      440,
      SR
    );
    const driven = analyzeHarmonics(
      renderMonoSine({ boost: 0.45, mix: 1.0 }, 440, NOMINAL_0VU_INTERNAL * 3.5, 20000),
      10000,
      8000,
      440,
      SR
    );

    // Low level stays clean (< 0.5% THD)
    expect(clean.thdPct).toBeLessThan(0.5);

    // Hot pickup/line drive produces genuine asymmetric BJT grit (both H2 and H3)
    expect(driven.thdPct).toBeGreaterThan(4.0);
    expect(driven.h2).toBeGreaterThan(1e-3);
    expect(driven.h3).toBeGreaterThan(1e-3);

    // Verify DC blocking on asymmetrical clipped output
    const drivenBuf = renderMonoSine({ boost: 0.7, mix: 1.0 }, 330, NOMINAL_0VU_INTERNAL * 4.0, 24000);
    let dcMean = 0;
    for (let i = 16000; i < 24000; i++) dcMean += drivenBuf[i];
    dcMean /= 8000;
    expect(Math.abs(dcMean)).toBeLessThan(1e-3);

    // Non-inverting polarity preserves constructive Mix blending at 50%
    const dryBuf = new Float32Array(8000);
    for (let i = 0; i < 8000; i++) dryBuf[i] = NOMINAL_0VU_INTERNAL * 0.2 * Math.sin((2 * Math.PI * 1000 * i) / SR);
    const wet50 = renderMonoSine({ boost: 0.25, mix: 0.5 }, 1000, NOMINAL_0VU_INTERNAL * 0.2, 16000);
    const dryAmp = measureToneGoertzel(dryBuf, 2000, 4000, 1000, SR);
    const mixAmp = measureToneGoertzel(wet50, 8000, 4000, 1000, SR);
    expect(mixAmp).toBeGreaterThan(dryAmp * 0.85);
  });

  it('5. Estabilidad extrema, multimuestreo, dual-mono sin diafonía, automatización suave y reset()', () => {
    // Dual-mono isolation
    const inst = new UniversalDspProcessorInstance(SR, 'ehx-lpb1', {
      ...DEFAULT_EHX_LPB1_PARAMS,
      boost: 0.85,
    });
    const pair = { left: 0, right: 0 };
    let maxR = 0;
    for (let i = 0; i < 4096; i++) {
      inst.processStereo(NOMINAL_0VU_INTERNAL * 3.0 * Math.sin((2 * Math.PI * 330 * i) / SR), 0, pair);
      maxR = Math.max(maxR, Math.abs(pair.right));
    }
    expect(maxR).toBe(0);

    // Multi-sample-rate & +24 dBFS stability
    for (const sr of [44100, 48000, 96000]) {
      const srInst = new UniversalDspProcessorInstance(sr, 'ehx-lpb1', { boost: 1.0, mix: 1.0 });
      expect(srInst.getLatencySamples()).toBe(0);
      for (let i = 0; i < 4096; i++) {
        const sig = i < 256 ? 12.0 * Math.sin((2 * Math.PI * 880 * i) / sr) : 1e-5;
        srInst.processStereo(sig, -sig, pair);
        expect(Number.isFinite(pair.left)).toBe(true);
        expect(Number.isFinite(pair.right)).toBe(true);
        expect(Math.abs(pair.left)).toBeLessThan(35.0);
      }
    }

    // Smooth clickless boost automation
    const auto = new EhxLpb1Dsp(SR);
    auto.configure({ boost: 0.1 }, true);
    let prev = 0;
    for (let i = 0; i < 4000; i++) {
      prev = auto.processMono(NOMINAL_0VU_INTERNAL * 0.5 * Math.sin((2 * Math.PI * 220 * i) / SR));
    }
    auto.configure({ boost: 1.0 }, false);
    const next = auto.processMono(NOMINAL_0VU_INTERNAL * 0.5 * Math.sin((2 * Math.PI * 220 * 4000) / SR));
    expect(Math.abs(next - prev)).toBeLessThan(0.05);

    // Reset state parity
    const a = new UniversalDspProcessorInstance(SR, 'ehx-lpb1', { boost: 0.65, mix: 1.0 });
    const b = new UniversalDspProcessorInstance(SR, 'ehx-lpb1', { boost: 0.65, mix: 1.0 });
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
      label: 'EHX LPB-1 Session',
      formulationId: 'tdk-sa',
      lengthCode: 'C-60',
    });

    const cfg = structuredClone(engine.getSnapshot().universalRouting);
    const ch1Slot = cfg.processorSlots.find((s) => s.id === 'slot-ch1-posteq-1')!;
    ch1Slot.processorType = 'ehx-lpb1';
    ch1Slot.bypassed = false;
    ch1Slot.params = {
      ...getDefaultParamsForProcessor('ehx-lpb1'),
      boost: 0.52,
      mix: 1.0,
    };

    const masterSlot = cfg.processorSlots.find((s) => s.id === 'slot-master-sat')!;
    masterSlot.processorType = 'ehx-lpb1';
    masterSlot.bypassed = false;
    masterSlot.params = {
      ...getDefaultParamsForProcessor('ehx-lpb1'),
      boost: 0.28,
      mix: 0.6,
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
    expect(reloadedCh1.processorType).toBe('ehx-lpb1');
    expect(reloadedCh1.params.boost).toBeCloseTo(0.52, 5);
    expect(reloadedMaster.processorType).toBe('ehx-lpb1');
    expect(reloadedMaster.params.boost).toBeCloseTo(0.28, 5);
    expect(reloadedMaster.params.mix).toBeCloseTo(0.6, 5);

    // Offline 48 kHz / 24-bit WAV mixdown
    const mixdown = reloaded.renderStereoMixdown('EHX LPB-1 Mixdown');
    expect(mixdown.wavBlob.size).toBeGreaterThan(44);
    expect(mixdown.externalSupport.sampleRate).toBe(48000);
    const wavBuf = new Uint8Array(await mixdown.wavBlob.arrayBuffer());
    const wavView = new DataView(wavBuf.buffer, wavBuf.byteOffset, wavBuf.byteLength);
    expect(wavView.getUint32(24, true)).toBe(48000);
    expect(wavView.getUint16(34, true)).toBe(24);
  });
});
