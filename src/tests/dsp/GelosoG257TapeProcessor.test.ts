import { describe, expect, it } from 'vitest';
import {
  DEFAULT_GELOSO_G257_PARAMS,
  GELOSO_G257_EVIDENCE_TABLE,
  GelosoG257TapeDsp,
} from '../../dsp/effects/GelosoG257TapeProcessor';
import { universalProcessorRegistry } from '../../dsp/effects/ProcessorRegistry';
import {
  getDefaultParamsForProcessor,
  getMonoInsertCatalog,
  getProcessorDescriptor,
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

function makeParams(overrides: Record<string, number> = {}): Record<string, number> {
  return {
    ...DEFAULT_GELOSO_G257_PARAMS,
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
  totalSamples = 24000,
  sr = SR
): Float32Array {
  const inst = new UniversalDspProcessorInstance(sr, 'geloso-g257-tape', makeParams(params));
  const out = new Float32Array(totalSamples);
  for (let i = 0; i < totalSamples; i++) {
    out[i] = inst.processMono(peakAmp * Math.sin((2 * Math.PI * freqHz * i) / sr));
  }
  return out;
}

describe('GELOSO G-257 TAPE (1962–1964) — Emulación Histórica y Validación C.A.S.E.', () => {
  it('1. Registro en catálogo mono/estéreo, controles fieles al equipo original y tabla de evidencia honesta', () => {
    expect(universalProcessorRegistry.has('geloso-g257-tape')).toBe(true);
    expect(UNIVERSAL_PROCESSOR_CATALOG.some((d) => d.type === 'geloso-g257-tape')).toBe(true);
    expect(getMonoInsertCatalog().some((d) => d.type === 'geloso-g257-tape')).toBe(true);
    expect(getStereoMasterCatalog().some((d) => d.type === 'geloso-g257-tape')).toBe(true);

    const desc = getProcessorDescriptor('geloso-g257-tape');
    expect(desc.category).toBe('saturation');
    expect(desc.channelCompatibility).toBe('mono-and-stereo');
    expect(desc.defaultLatencySamples).toBe(177);

    // Strictly faithful control set: Record Level, Playback Level, Noise, Wow & Flutter, and standard Mix
    const paramKeys = desc.params.map((p) => p.key);
    expect(paramKeys).toEqual(['recordLevelDb', 'playbackLevelDb', 'noise', 'wowFlutter', 'mix']);

    // Evidence classification sanity
    const statuses = new Set(GELOSO_G257_EVIDENCE_TABLE.map((e) => e.status));
    expect(statuses.has('VERIFIED')).toBe(true);
    expect(statuses.has('APPROXIMATION')).toBe(true);
    expect(statuses.has('PENDING')).toBe(true);
    expect(statuses.has('NOT_APPLICABLE')).toBe(true);
  });

  it('2. Respuesta en frecuencia calibrada a 80 Hz–6.500 Hz con limitación real de graves y agudos a 4,75 cm/s', () => {
    const measureFreqGainDb = (freqHz: number, recordLevelDb = 0): number => {
      const len = freqHz < 100 ? 48000 : 24000;
      const win = freqHz < 100 ? 24000 : 9600;
      const amp = NOMINAL_0VU_INTERNAL * 0.25; // Small-signal linear sweep
      const buf = renderMonoSine(
        { recordLevelDb, playbackLevelDb: 0, noise: 0, wowFlutter: 0, mix: 1 },
        freqHz,
        amp,
        len
      );
      const f1 = measureToneGoertzel(buf, len - win, win, freqHz, SR);
      return 20 * Math.log10(Math.max(1e-9, f1 / amp));
    };

    const g1k = measureFreqGainDb(1000);
    const g80 = measureFreqGainDb(80);
    const g35 = measureFreqGainDb(35);
    const g6500 = measureFreqGainDb(6500);
    const g14000 = measureFreqGainDb(14000);

    // Published 80 Hz – 6,500 Hz corridor stays well within ±4 dB relative to 1 kHz,
    // while sub-bass (35 Hz) and ultrasonic/air (14 kHz) drop steeply as expected for 4.75 cm/s
    expect(g80 - g1k).toBeGreaterThan(-4.0);
    expect(g80 - g1k).toBeLessThan(3.0);
    expect(g6500 - g1k).toBeGreaterThan(-4.5);
    expect(g6500 - g1k).toBeLessThan(1.5);

    expect(g35 - g1k).toBeLessThan(-6.0);
    expect(g14000 - g1k).toBeLessThan(-10.0);
  });

  it('3. Saturación magnética progresiva, generación armónica, compresión dependiente del nivel y pérdida progresiva de definición HF al subir Record Level', () => {
    // Low-level linearity
    const lowSig = analyzeHarmonics(
      renderMonoSine({ recordLevelDb: -6, noise: 0, wowFlutter: 0 }, 1000, NOMINAL_0VU_INTERNAL * 0.25, 24000),
      12000,
      9600,
      1000,
      SR
    );
    expect(lowSig.thdPct).toBeLessThan(1.0);

    // Progressive drive: Record Level -6 -> +3 -> +18 dB increases THD and compresses peak gain
    const recMid = analyzeHarmonics(
      renderMonoSine({ recordLevelDb: 3, noise: 0, wowFlutter: 0 }, 1000, NOMINAL_0VU_INTERNAL, 24000),
      12000,
      9600,
      1000,
      SR
    );
    const recHot = analyzeHarmonics(
      renderMonoSine({ recordLevelDb: 21, noise: 0, wowFlutter: 0 }, 1000, NOMINAL_0VU_INTERNAL * 2.0, 24000),
      12000,
      9600,
      1000,
      SR
    );

    expect(recMid.thdPct).toBeGreaterThan(lowSig.thdPct);
    expect(recHot.thdPct).toBeGreaterThan(recMid.thdPct * 2.0);
    expect(recHot.thdPct).toBeGreaterThan(4.0);
    // Tube + oxide asymmetry creates real H2 + magnetic H3
    expect(recHot.h2).toBeGreaterThan(1e-5);
    expect(recHot.h3).toBeGreaterThan(1e-5);
    // Transparent DC blockers prevent DC offset even under heavy asymmetric drive
    expect(Math.abs(recHot.dc)).toBeLessThan(1e-4);

    // Compression: increasing input drive at fixed Record Level compresses transfer gain cleanly
    const compLow = analyzeHarmonics(
      renderMonoSine({ recordLevelDb: 12, noise: 0, wowFlutter: 0 }, 1000, NOMINAL_0VU_INTERNAL * 0.25, 24000),
      12000,
      9600,
      1000,
      SR
    );
    const compHigh = analyzeHarmonics(
      renderMonoSine({ recordLevelDb: 12, noise: 0, wowFlutter: 0 }, 1000, NOMINAL_0VU_INTERNAL * 4.0, 24000),
      12000,
      9600,
      1000,
      SR
    );
    const gainLow = compLow.f1 / (NOMINAL_0VU_INTERNAL * 0.25);
    const gainHigh = compHigh.f1 / (NOMINAL_0VU_INTERNAL * 4.0);
    expect(gainHigh).toBeLessThan(gainLow * 0.55);

    // Also verify effective record-stage transfer gain compresses as Record Level rises (+3 dB -> +21 dB)
    const driveMid = NOMINAL_0VU_INTERNAL * Math.pow(10, 3 / 20);
    const driveHot = NOMINAL_0VU_INTERNAL * 2.0 * Math.pow(10, 21 / 20);
    expect(recHot.f1 / driveHot).toBeLessThan((recMid.f1 / driveMid) * 0.4);

    // Progressive loss of HF definition (3.5 kHz / 4.5 kHz compresses/attenuates faster than 400 Hz under hot drive)
    const measureRatioHfVsLf = (recordLevelDb: number, driveAmp: number): number => {
      const lfBuf = renderMonoSine({ recordLevelDb, noise: 0, wowFlutter: 0 }, 400, driveAmp, 24000);
      const hfBuf = renderMonoSine({ recordLevelDb, noise: 0, wowFlutter: 0 }, 4500, driveAmp, 24000);
      const lfMag = measureToneGoertzel(lfBuf, 12000, 9600, 400, SR);
      const hfMag = measureToneGoertzel(hfBuf, 12000, 9600, 4500, SR);
      return hfMag / Math.max(1e-9, lfMag);
    };

    const ratioClean = measureRatioHfVsLf(0, NOMINAL_0VU_INTERNAL * 0.4);
    const ratioHot = measureRatioHfVsLf(22, NOMINAL_0VU_INTERNAL * 2.0);
    // HF drops noticeably relative to LF as drive increases due to Record EQ pre-emphasis + bias self-erasure/slew rounding
    expect(ratioHot).toBeLessThan(ratioClean * 0.85);
  });

  it('4. Playback Level escala limpiamente la salida, Noise cumple SNR > 40 dB en nominal y Wow & Flutter modula el tono', () => {
    // Playback Level scaling (-6 dB vs +6 dB = 12 dB difference)
    const playNeg6 = analyzeHarmonics(
      renderMonoSine({ recordLevelDb: 0, playbackLevelDb: -6, noise: 0, wowFlutter: 0 }, 1000, NOMINAL_0VU_INTERNAL * 0.5, 24000),
      12000,
      9600,
      1000,
      SR
    );
    const playPos6 = analyzeHarmonics(
      renderMonoSine({ recordLevelDb: 0, playbackLevelDb: 6, noise: 0, wowFlutter: 0 }, 1000, NOMINAL_0VU_INTERNAL * 0.5, 24000),
      12000,
      9600,
      1000,
      SR
    );
    const diffDb = 20 * Math.log10(playPos6.f1 / playNeg6.f1);
    expect(diffDb).toBeGreaterThan(11.8);
    expect(diffDb).toBeLessThan(12.2);

    // Noise floor scaling & >40 dB SNR relative to nominal 0 VU
    const measureIdleNoiseRms = (noiseVal: number): { rmsL: number; rmsR: number; diffRms: number } => {
      const inst = new UniversalDspProcessorInstance(
        SR,
        'geloso-g257-tape',
        makeParams({ noise: noiseVal, wowFlutter: 0, mix: 1 })
      );
      inst.setDeterministicSlotKey('noise-slot');
      const pair = { left: 0, right: 0 };
      let sqL = 0;
      let sqR = 0;
      let sqDiff = 0;
      const N = 48000;
      for (let i = 0; i < N; i++) {
        inst.processStereo(0, 0, pair);
        if (i >= 12000) {
          sqL += pair.left * pair.left;
          sqR += pair.right * pair.right;
          const d = pair.left - pair.right;
          sqDiff += d * d;
        }
      }
      const count = N - 12000;
      return {
        rmsL: Math.sqrt(sqL / count),
        rmsR: Math.sqrt(sqR / count),
        diffRms: Math.sqrt(sqDiff / count),
      };
    };

    const n0 = measureIdleNoiseRms(0);
    const nNominal = measureIdleNoiseRms(0.25);
    const nMax = measureIdleNoiseRms(1.0);
    expect(n0.rmsL).toBe(0);
    expect(nNominal.rmsL).toBeGreaterThan(1e-5);
    expect(nMax.rmsL).toBeGreaterThan(nNominal.rmsL * 3.0);
    // L/R noise uncorrelated, matched level
    expect(nNominal.diffRms).toBeGreaterThan(nNominal.rmsL * 0.8);

    // Nominal SNR vs 0 VU output RMS (> 40 dB published spec)
    const sigNominal = analyzeHarmonics(
      renderMonoSine({ recordLevelDb: 3, playbackLevelDb: 0, noise: 0, wowFlutter: 0 }, 1000, NOMINAL_0VU_INTERNAL, 24000),
      12000,
      9600,
      1000,
      SR
    );
    const snrDb = 20 * Math.log10(sigNominal.rms / nNominal.rmsL);
    expect(snrDb).toBeGreaterThan(40.0);

    // Wow & Flutter jitter increases monotonically from 0 -> 0.3 -> 1.0
    const measurePitchJitter = (wowFlutter: number): number => {
      const inst = new UniversalDspProcessorInstance(
        SR,
        'geloso-g257-tape',
        makeParams({ wowFlutter, noise: 0, mix: 1 })
      );
      const total = 96000; // 2 s
      const periods: number[] = [];
      let prevY = 0;
      let lastCross = -1;
      for (let i = 0; i < total; i++) {
        const y = inst.processMono(NOMINAL_0VU_INTERNAL * 0.5 * Math.sin((2 * Math.PI * 3000 * i) / SR));
        if (i >= 12000) {
          if (prevY <= 0 && y > 0) {
            const frac = -prevY / (y - prevY);
            const cross = i - 1 + frac;
            if (lastCross >= 0) periods.push(cross - lastCross);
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
      return Math.sqrt(varSum / Math.max(1, periods.length));
    };

    const j0 = measurePitchJitter(0);
    const jNom = measurePitchJitter(0.3);
    const jMax = measurePitchJitter(1.0);
    expect(jNom).toBeGreaterThan(j0 + 1e-3);
    expect(jMax).toBeGreaterThan(jNom * 2.0);
  });

  it('5. Compatibilidad estéreo dual-mono sin diafonía inventada, estabilidad extrema, PDC, automatización y reset()', () => {
    // Dual-mono check: silence on R with loud signal on L produces ZERO bleed to R
    const dsp = new GelosoG257TapeDsp(SR);
    dsp.configure({ recordLevelDb: 18, playbackLevelDb: 0, noise: 0, wowFlutter: 0.3 }, true);
    const dry = { left: 0, right: 0 };
    const wet = { left: 0, right: 0 };
    let maxRightBleed = 0;
    for (let i = 0; i < 4096; i++) {
      const s = NOMINAL_0VU_INTERNAL * 3.0 * Math.sin((2 * Math.PI * 440 * i) / SR);
      dsp.process(s, 0, dry, wet);
      maxRightBleed = Math.max(maxRightBleed, Math.abs(wet.right));
    }
    expect(maxRightBleed).toBe(0);

    // Extreme input stability (+24 dBFS spikes & ultra-low -90 dBFS) across multiple sample rates
    for (const sr of [44100, 48000, 96000]) {
      const inst = new UniversalDspProcessorInstance(
        sr,
        'geloso-g257-tape',
        makeParams({ recordLevelDb: 24, playbackLevelDb: 18, noise: 1, wowFlutter: 1 })
      );
      const out = { left: 0, right: 0 };
      for (let i = 0; i < 4096; i++) {
        const burst = i < 512 ? 12.0 * Math.sin((2 * Math.PI * 1000 * i) / sr) : 1e-5;
        inst.processStereo(burst, -burst, out);
        expect(Number.isFinite(out.left)).toBe(true);
        expect(Number.isFinite(out.right)).toBe(true);
        expect(Math.abs(out.left)).toBeLessThan(20.0);
      }
    }

    // Smooth clickless parameter automation (non-immediate configure does not produce step spike)
    const autoInst = new UniversalDspProcessorInstance(
      SR,
      'geloso-g257-tape',
      makeParams({ recordLevelDb: 0, playbackLevelDb: 0, noise: 0, wowFlutter: 0 })
    );
    let prevOut = 0;
    for (let i = 0; i < 4000; i++) {
      const y = autoInst.processMono(NOMINAL_0VU_INTERNAL * 0.8 * Math.sin((2 * Math.PI * 220 * i) / SR));
      prevOut = y;
    }
    autoInst.configure(
      'geloso-g257-tape',
      makeParams({ recordLevelDb: 18, playbackLevelDb: 12, noise: 0, wowFlutter: 0 }),
      false,
      false
    );
    const nextOut = autoInst.processMono(NOMINAL_0VU_INTERNAL * 0.8 * Math.sin((2 * Math.PI * 220 * 4000) / SR));
    // Smooth interpolation avoids abrupt step jump (> 0.15 instantaneous jump)
    expect(Math.abs(nextOut - prevOut)).toBeLessThan(0.05);

    // Dry/Wet PDC alignment at mix=0.5 (no destructive comb nulls in midband 1 kHz,
    // and coherent blend at 4 kHz accounting for causal analog 6.5 kHz head/transformer phase lag)
    {
      const amp = NOMINAL_0VU_INTERNAL * 0.4;
      const mix50_1k = renderMonoSine({ mix: 0.5, noise: 0, wowFlutter: 0 }, 1000, amp, 16000);
      const mix100_1k = renderMonoSine({ mix: 1.0, noise: 0, wowFlutter: 0 }, 1000, amp, 16000);
      const a50_1k = measureToneGoertzel(mix50_1k, 8000, 4800, 1000, SR);
      const a100_1k = measureToneGoertzel(mix100_1k, 8000, 4800, 1000, SR);
      expect(a50_1k).toBeGreaterThan(Math.min(amp, a100_1k) * 0.85);

      const mix50_4k = renderMonoSine({ mix: 0.5, noise: 0, wowFlutter: 0 }, 4000, amp, 16000);
      const mix100_4k = renderMonoSine({ mix: 1.0, noise: 0, wowFlutter: 0 }, 4000, amp, 16000);
      const a50_4k = measureToneGoertzel(mix50_4k, 8000, 4800, 4000, SR);
      const a100_4k = measureToneGoertzel(mix100_4k, 8000, 4800, 4000, SR);
      expect(a50_4k).toBeGreaterThan(Math.min(amp, a100_4k) * 0.65);
    }

    // Reset clears all internal filter/hysteresis/ring buffers cleanly
    const a = new UniversalDspProcessorInstance(SR, 'geloso-g257-tape', makeParams({ noise: 0 }));
    const b = new UniversalDspProcessorInstance(SR, 'geloso-g257-tape', makeParams({ noise: 0 }));
    for (let i = 0; i < 1024; i++) a.processMono(0.2 * Math.sin(i * 0.1));
    a.reset();
    for (let i = 0; i < 256; i++) {
      const x = 0.08 * Math.sin((2 * Math.PI * 440 * i) / SR);
      expect(a.processMono(x)).toBeCloseTo(b.processMono(x), 6);
    }
  });

  it('6. Integración completa en C.A.S.E. (canal mono, Master estéreo, bypass, reordenamiento, persistencia JSON y render offline 48 kHz)', async () => {
    const engine = new AudioEngine(undefined, { machineId: 'tascam-244' });
    engine.insertNewBlankCassette({
      label: 'Geloso G-257 Test Session',
      formulationId: 'tdk-sa',
      lengthCode: 'C-60',
    });

    const snap = engine.getSnapshot();
    const cfg = structuredClone(snap.universalRouting);

    // Insert Geloso G-257 on CH 1 (mono insert) and Master Bus (stereo)
    const ch1Slot = cfg.processorSlots.find((s) => s.id === 'slot-ch1-posteq-1')!;
    ch1Slot.processorType = 'geloso-g257-tape';
    ch1Slot.bypassed = false;
    ch1Slot.params = {
      ...getDefaultParamsForProcessor('geloso-g257-tape'),
      recordLevelDb: 9.5,
      playbackLevelDb: 1.5,
      noise: 0.3,
      wowFlutter: 0.35,
      mix: 1.0,
    };

    const masterSlot = cfg.processorSlots.find((s) => s.id === 'slot-master-sat')!;
    masterSlot.processorType = 'geloso-g257-tape';
    masterSlot.bypassed = false;
    masterSlot.params = {
      ...getDefaultParamsForProcessor('geloso-g257-tape'),
      recordLevelDb: 6.0,
      playbackLevelDb: -1.0,
      noise: 0.2,
      wowFlutter: 0.25,
      mix: 0.8,
    };

    engine.updateUniversalRouting(cfg);

    // Verify Bypass toggling preserves parameters cleanly
    const bypassCfg = structuredClone(engine.getSnapshot().universalRouting);
    bypassCfg.processorSlots.find((s) => s.id === 'slot-master-sat')!.bypassed = true;
    engine.updateUniversalRouting(bypassCfg);
    expect(
      engine.getSnapshot().universalRouting.processorSlots.find((s) => s.id === 'slot-master-sat')!.bypassed
    ).toBe(true);

    // Unbypass before persistence check
    bypassCfg.processorSlots.find((s) => s.id === 'slot-master-sat')!.bypassed = false;
    engine.updateUniversalRouting(bypassCfg);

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
    expect(reloadedCh1.processorType).toBe('geloso-g257-tape');
    expect(reloadedCh1.params.recordLevelDb).toBe(9.5);
    expect(reloadedMaster.processorType).toBe('geloso-g257-tape');
    expect(reloadedMaster.params.wowFlutter).toBe(0.25);

    // Offline 48 kHz / 24-bit WAV mixdown
    const mixdown = reloaded.renderStereoMixdown('Geloso G-257 Mixdown');
    expect(mixdown.wavBlob.size).toBeGreaterThan(44);
    expect(mixdown.externalSupport.sampleRate).toBe(48000);
    const wavBuf = new Uint8Array(await mixdown.wavBlob.arrayBuffer());
    const wavView = new DataView(wavBuf.buffer, wavBuf.byteOffset, wavBuf.byteLength);
    expect(wavView.getUint32(24, true)).toBe(48000);
    expect(wavView.getUint16(34, true)).toBe(24);
  });
});
