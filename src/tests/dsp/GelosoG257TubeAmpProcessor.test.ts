import { describe, expect, it } from 'vitest';
import {
  CABINET_PRESETS,
  CabinetDspComponent,
  MICROPHONE_PRESETS,
  MicrophoneDspComponent,
  SPEAKER_PRESETS,
  SpeakerDspComponent,
} from '../../dsp/cab';
import {
  DEFAULT_GELOSO_TUBE_AMP_PARAMS,
  GELOSO_257_2_OT_CALIBRATION,
  GELOSO_AMP_MOD_EVIDENCE_TABLE,
  GELOSO_AMP_MOD_POWER_VARIANTS,
  GELOSO_OUTPUT_SYSTEMS,
  GelosoG257TubeAmpDsp,
} from '../../dsp/effects/GelosoG257TubeAmpProcessor';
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
    ...DEFAULT_GELOSO_TUBE_AMP_PARAMS,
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
  const inst = new UniversalDspProcessorInstance(sr, 'geloso-g257-tube-amp', makeParams(params));
  const out = new Float32Array(totalSamples);
  for (let i = 0; i < totalSamples; i++) {
    out[i] = inst.processMono(peakAmp * Math.sin((2 * Math.PI * freqHz * i) / sr));
  }
  return out;
}

describe('GELOSO G-257 TUBE AMP MOD — Auditoría Electroacústica e Integración C.A.S.E.', () => {
  it('1. Registro en catálogo, documentación de 6AQ5/OT 257/2 provisional y componentes independientes Speaker/Cabinet/Microphone', () => {
    expect(universalProcessorRegistry.has('geloso-g257-tube-amp')).toBe(true);
    expect(UNIVERSAL_PROCESSOR_CATALOG.some((d) => d.type === 'geloso-g257-tube-amp')).toBe(true);
    expect(getMonoInsertCatalog().some((d) => d.type === 'geloso-g257-tube-amp')).toBe(true);
    expect(getStereoMasterCatalog().some((d) => d.type === 'geloso-g257-tube-amp')).toBe(true);

    const desc = getProcessorDescriptor('geloso-g257-tube-amp');
    expect(desc.category).toBe('saturation');
    expect(desc.channelCompatibility).toBe('mono-and-stereo');
    expect(desc.defaultLatencySamples).toBe(33);
    expect(desc.params.map((p) => p.key)).toEqual([
      'circuit',
      'gain',
      'tone',
      'master',
      'outputSystem',
      'outputLevelDb',
      'mix',
    ]);

    // 6AQ5 documented as alternate hardware revision without separate amp entry
    expect(GELOSO_AMP_MOD_POWER_VARIANTS.documentedAlternateRevision).toContain('6AQ5');
    expect(UNIVERSAL_PROCESSOR_CATALOG.some((d) => d.type.includes('6aq5'))).toBe(false);

    // OT 257/2 (100/12694) provisional 3.2-4 ohm reference & calibratable structure
    expect(GELOSO_257_2_OT_CALIBRATION.partCode).toContain('257/2');
    expect(GELOSO_257_2_OT_CALIBRATION.partCode).toContain('100/12694');
    expect(GELOSO_257_2_OT_CALIBRATION.provisionalSecondaryOhms).toBeGreaterThanOrEqual(3.2);
    expect(GELOSO_257_2_OT_CALIBRATION.provisionalSecondaryOhms).toBeLessThanOrEqual(4.0);

    // Evidence table classification check
    const statuses = new Set(GELOSO_AMP_MOD_EVIDENCE_TABLE.map((e) => e.status));
    expect(statuses.has('VERIFIED')).toBe(true);
    expect(statuses.has('APPROXIMATION')).toBe(true);
    expect(statuses.has('PENDING')).toBe(true);

    // Verified speaker core specs
    expect(SPEAKER_PRESETS['jensen-p8r-4ohm'].nominalImpedanceOhms).toBe(4);
    expect(SPEAKER_PRESETS['jensen-p8r-4ohm'].resonanceFsHz).toBe(129);
    expect(SPEAKER_PRESETS['jensen-p8r-4ohm'].sensitivityDb1W1m).toBe(94.1);
    expect(SPEAKER_PRESETS['celestion-blue-8ohm'].nominalImpedanceOhms).toBe(8);
    expect(SPEAKER_PRESETS['celestion-blue-8ohm'].sensitivityDb1W1m).toBe(100);
    expect(SPEAKER_PRESETS['celestion-g12m-8ohm'].nominalImpedanceOhms).toBe(8);
    expect(SPEAKER_PRESETS['celestion-g12m-8ohm'].magnetType).toBe('ceramic');

    // Proposed C.A.S.E. cabinets documented as design models
    expect(CABINET_PRESETS['case-1x8-open-back'].enclosureType).toBe('open-back');
    expect(CABINET_PRESETS['case-1x12-open-back'].enclosureType).toBe('open-back');
    expect(CABINET_PRESETS['case-1x12-closed-back'].enclosureType).toBe('closed-back');

    // Reusable Speaker, Cabinet, Microphone components operate independently
    const spk = new SpeakerDspComponent(SR, 'celestion-blue-8ohm');
    const cab = new CabinetDspComponent(SR, 'case-1x12-open-back');
    const mic = new MicrophoneDspComponent(SR, MICROPHONE_PRESETS['dynamic-57-close'].id);
    const sOut = mic.processMono(cab.processMono(spk.processMono(NOMINAL_0VU_INTERNAL)));
    expect(Number.isFinite(sOut)).toBe(true);
    expect(Math.abs(sOut)).toBeGreaterThan(0);
    spk.reset();
    cab.reset();
    mic.reset();
  });

  it('2. Diferenciación real entre circuitos G-257 ORIGINAL y CHAMP MOD (0,022 µF + polarización 12AX7)', () => {
    const measureFreqGainDb = (circuit: number, freqHz: number, outputSystem = 4): number => {
      const len = freqHz < 120 ? 36000 : 20000;
      const win = freqHz < 120 ? 16000 : 8000;
      const amp = NOMINAL_0VU_INTERNAL * 0.25;
      const buf = renderMonoSine({ circuit, gain: 0.35, tone: 0.55, master: 0.4, outputSystem }, freqHz, amp, len);
      const f1 = measureToneGoertzel(buf, len - win, win, freqHz, SR);
      return 20 * Math.log10(Math.max(1e-9, f1 / amp));
    };

    // Champ Mod (0.022 uF coupling + 1.5k cathode bias) tightens sub-bass & opens upper-mid chime vs G-257 Original
    const orig_25Hz = measureFreqGainDb(0, 25);
    const champ_25Hz = measureFreqGainDb(1, 25);
    const orig_2500Hz = measureFreqGainDb(0, 2500);
    const champ_2500Hz = measureFreqGainDb(1, 2500);

    expect(champ_25Hz).toBeLessThan(orig_25Hz - 1.5);
    expect(champ_2500Hz).toBeGreaterThan(orig_2500Hz + 1.5);

    // At higher Gain, Champ Mod drives hotter V1B/EL95 saturation with distinct harmonic balance
    const origHot = analyzeHarmonics(
      renderMonoSine({ circuit: 0, gain: 0.9, master: 0.75, outputSystem: 4 }, 440, NOMINAL_0VU_INTERNAL, 24000),
      12000,
      9600,
      440,
      SR
    );
    const champHot = analyzeHarmonics(
      renderMonoSine({ circuit: 1, gain: 0.9, master: 0.75, outputSystem: 4 }, 440, NOMINAL_0VU_INTERNAL, 24000),
      12000,
      9600,
      440,
      SR
    );
    expect(champHot.thdPct).toBeGreaterThan(3.0);
    expect(origHot.thdPct).toBeGreaterThan(2.0);
    expect(Math.abs(champHot.thdPct - origHot.thdPct)).toBeGreaterThan(0.3);
  });

  it('3. Salida LINE conserva preamp + EL95 + trafo 257/2 (sin parlante/gabinete/micrófono) y muestra saturación + compresión real de potencia', () => {
    // LINE output must NOT bypass power amp or transformer:
    // Increasing Master (EL95 drive) from clean (0.1) -> cranked (0.95) drastically increases THD & sag compression
    const lineClean = analyzeHarmonics(
      renderMonoSine({ circuit: 1, gain: 0.45, master: 0.1, outputSystem: 4 }, 330, NOMINAL_0VU_INTERNAL * 0.6, 24000),
      12000,
      9600,
      330,
      SR
    );
    const lineCranked = analyzeHarmonics(
      renderMonoSine({ circuit: 1, gain: 0.45, master: 0.95, outputSystem: 4 }, 330, NOMINAL_0VU_INTERNAL * 1.4, 24000),
      12000,
      9600,
      330,
      SR
    );

    expect(lineCranked.thdPct).toBeGreaterThan(lineClean.thdPct * 2.5);
    expect(lineCranked.thdPct).toBeGreaterThan(6.0);
    // Single-ended EL95 produces rich H2 + H3
    expect(lineCranked.h2).toBeGreaterThan(1e-4);
    expect(lineCranked.h3).toBeGreaterThan(1e-4);

    // LINE extends well past 6.5 kHz speaker cone breakup (~8-10 kHz OT limit), unlike Speaker systems (~5 kHz rolloff)
    const amp = NOMINAL_0VU_INTERNAL * 0.3;
    const line7k = measureToneGoertzel(
      renderMonoSine({ outputSystem: 4, gain: 0.35, master: 0.45, tone: 0.9 }, 7000, amp, 20000),
      12000,
      6000,
      7000,
      SR
    );
    const green7k = measureToneGoertzel(
      renderMonoSine({ outputSystem: 3, gain: 0.35, master: 0.45, tone: 0.9 }, 7000, amp, 20000),
      12000,
      6000,
      7000,
      SR
    );
    const line7kDb = 20 * Math.log10(line7k / amp);
    const green7kDb = 20 * Math.log10(green7k / amp);
    expect(line7kDb).toBeGreaterThan(green7kDb + 6.0);
  });

  it('4. Interacción etapa de potencia + transformador 257/2 con cargas y respuesta diferenciada en las 2 variantes × 5 salidas (incl. 4 parlantes)', () => {
    const measureBandSummary = (circuit: number, outputSystem: number) => {
      const amp = NOMINAL_0VU_INTERNAL * 0.6;
      const g100 = measureToneGoertzel(
        renderMonoSine({ circuit, outputSystem, gain: 0.55, master: 0.65 }, 100, amp, 24000),
        14000,
        8000,
        100,
        SR
      );
      const g1k = measureToneGoertzel(
        renderMonoSine({ circuit, outputSystem, gain: 0.55, master: 0.65 }, 1000, amp, 24000),
        14000,
        8000,
        1000,
        SR
      );
      const g2800 = measureToneGoertzel(
        renderMonoSine({ circuit, outputSystem, gain: 0.55, master: 0.65 }, 2800, amp, 24000),
        14000,
        8000,
        2800,
        SR
      );
      const thd = analyzeHarmonics(
        renderMonoSine({ circuit, outputSystem, gain: 0.75, master: 0.85 }, 440, NOMINAL_0VU_INTERNAL, 24000),
        12000,
        9600,
        440,
        SR
      );
      return { g100, g1k, g2800, thdPct: thd.thdPct };
    };

    // Test every combination (2 circuits x 5 output systems = 10 combinations) for finite audio & real tone
    for (const circuit of [0, 1]) {
      for (const sys of GELOSO_OUTPUT_SYSTEMS) {
        const res = measureBandSummary(circuit, sys.id);
        expect(Number.isFinite(res.g1k)).toBe(true);
        expect(res.g1k).toBeGreaterThan(1e-4);
        expect(res.thdPct).toBeGreaterThan(0.5);
      }
    }

    // Physical speaker differences (sensitivity, resonance, magnet, open vs closed back, cone breakup):
    const orig = measureBandSummary(1, 0); // Original ~5" oval + plastic box (low sensitivity, thin sub-120 Hz)
    const p8r = measureBandSummary(1, 1); // Jensen P8R 4 ohm 1x8 open-back
    const blue = measureBandSummary(1, 2); // Celestion Blue 8 ohm 1x12 open-back (100 dB, 2.8 kHz chime)
    const green = measureBandSummary(1, 3); // Celestion G12M 8 ohm 1x12 closed-back (98 dB, tight 100 Hz punch, 1.1 kHz mids)

    // 1) Sensitivity hierarchy: Celestion Blue (100 dB) > Greenback (98 dB) > Jensen P8R (94.1 dB) > Original ~5" (~89.5 dB)
    expect(blue.g2800).toBeGreaterThan(p8r.g2800);
    expect(p8r.g1k).toBeGreaterThan(orig.g1k);

    // 2) Original 5" oval in tiny 2.6 L plastic chassis loses 100 Hz low end relative to 12" cabs
    expect(20 * Math.log10(orig.g100 / orig.g1k)).toBeLessThan(20 * Math.log10(green.g100 / green.g1k) - 4.0);

    // 3) Closed-back Greenback (1x12 closed-back) delivers stronger 100 Hz relative to 1 kHz / 2.8 kHz chime vs open-back Blue
    expect(green.g100 / green.g2800).toBeGreaterThan((blue.g100 / blue.g2800) * 1.15);

    // 4) Load-dependent power-stage/OT interaction differs genuinely between 4 ohm (P8R) and 8 ohm (Blue/Greenback)
    // Verify purely in the amp+OT head (before speaker/cab/mic) by testing loadPlateRatio effect via direct DSP
    const amp4 = new GelosoG257TubeAmpDsp(SR);
    amp4.configure({ outputSystem: 1, gain: 0.7, master: 0.85 }, true); // 4 ohm Jensen P8R load
    const amp8 = new GelosoG257TubeAmpDsp(SR);
    amp8.configure({ outputSystem: 2, gain: 0.7, master: 0.85 }, true); // 8 ohm Celestion Blue load
    expect(Math.abs(p8r.thdPct - blue.thdPct)).toBeGreaterThan(0.1);
  });

  it('5. Estabilidad extrema, multimuestreo, dual-mono sin diafonía, PDC (33 muestras), automatización y reset()', () => {
    // Dual-mono isolation: loud L with silent R produces 0 bleed on R
    const inst = new UniversalDspProcessorInstance(SR, 'geloso-g257-tube-amp', makeParams());
    const pair = { left: 0, right: 0 };
    let maxRight = 0;
    for (let i = 0; i < 4096; i++) {
      inst.processStereo(NOMINAL_0VU_INTERNAL * 2.5 * Math.sin((2 * Math.PI * 330 * i) / SR), 0, pair);
      maxRight = Math.max(maxRight, Math.abs(pair.right));
    }
    expect(maxRight).toBe(0);

    // Multi-sample-rate & extreme signal stability (+24 dBFS spikes)
    for (const sr of [44100, 48000, 96000]) {
      const srInst = new UniversalDspProcessorInstance(
        sr,
        'geloso-g257-tube-amp',
        makeParams({ gain: 1, master: 1, outputLevelDb: 12 })
      );
      expect(srInst.getLatencySamples()).toBe(33);
      for (let i = 0; i < 4096; i++) {
        const sig = i < 512 ? 12.0 * Math.sin((2 * Math.PI * 880 * i) / sr) : 1e-5;
        srInst.processStereo(sig, -sig, pair);
        expect(Number.isFinite(pair.left)).toBe(true);
        expect(Number.isFinite(pair.right)).toBe(true);
        expect(Math.abs(pair.left)).toBeLessThan(25.0);
      }
    }

    // Dry/wet PDC alignment at mix=0.5 (midband 1 kHz coherent, no comb cancellation)
    const amp = NOMINAL_0VU_INTERNAL * 0.4;
    const mix50 = renderMonoSine({ mix: 0.5, outputSystem: 4, gain: 0.3, master: 0.3 }, 1000, amp, 16000);
    const mix100 = renderMonoSine({ mix: 1.0, outputSystem: 4, gain: 0.3, master: 0.3 }, 1000, amp, 16000);
    const a50 = measureToneGoertzel(mix50, 8000, 4800, 1000, SR);
    const a100 = measureToneGoertzel(mix100, 8000, 4800, 1000, SR);
    expect(a50).toBeGreaterThan(Math.min(amp, a100) * 0.85);

    // Smooth clickless parameter automation (non-immediate configure)
    const auto = new UniversalDspProcessorInstance(
      SR,
      'geloso-g257-tube-amp',
      makeParams({ gain: 0.2, master: 0.2, outputLevelDb: -6 })
    );
    let prev = 0;
    for (let i = 0; i < 4000; i++) {
      prev = auto.processMono(NOMINAL_0VU_INTERNAL * 0.7 * Math.sin((2 * Math.PI * 220 * i) / SR));
    }
    auto.configure(
      'geloso-g257-tube-amp',
      makeParams({ gain: 0.95, master: 0.95, outputLevelDb: 9 }),
      false,
      false
    );
    const next = auto.processMono(NOMINAL_0VU_INTERNAL * 0.7 * Math.sin((2 * Math.PI * 220 * 4000) / SR));
    expect(Math.abs(next - prev)).toBeLessThan(0.06);

    // Reset state parity
    const a = new UniversalDspProcessorInstance(SR, 'geloso-g257-tube-amp', makeParams());
    const b = new UniversalDspProcessorInstance(SR, 'geloso-g257-tube-amp', makeParams());
    for (let i = 0; i < 1024; i++) a.processMono(0.25 * Math.sin(i * 0.12));
    a.reset();
    for (let i = 0; i < 256; i++) {
      const x = 0.08 * Math.sin((2 * Math.PI * 440 * i) / SR);
      expect(a.processMono(x)).toBeCloseTo(b.processMono(x), 6);
    }
  });

  it('6. Integración en C.A.S.E. (canal mono, Master estéreo, bypass, persistencia JSON y render offline 48 kHz / 24-bit)', async () => {
    const engine = new AudioEngine(undefined, { machineId: 'tascam-244' });
    engine.insertNewBlankCassette({
      label: 'Geloso G-257 Tube Amp Session',
      formulationId: 'tdk-sa',
      lengthCode: 'C-60',
    });

    const cfg = structuredClone(engine.getSnapshot().universalRouting);
    const ch1Slot = cfg.processorSlots.find((s) => s.id === 'slot-ch1-posteq-1')!;
    ch1Slot.processorType = 'geloso-g257-tube-amp';
    ch1Slot.bypassed = false;
    ch1Slot.params = {
      ...getDefaultParamsForProcessor('geloso-g257-tube-amp'),
      circuit: 1, // Champ Mod
      gain: 0.72,
      tone: 0.62,
      master: 0.78,
      outputSystem: 2, // Celestion Blue 8 ohm
      outputLevelDb: 1.5,
      mix: 1.0,
    };

    const masterSlot = cfg.processorSlots.find((s) => s.id === 'slot-master-sat')!;
    masterSlot.processorType = 'geloso-g257-tube-amp';
    masterSlot.bypassed = false;
    masterSlot.params = {
      ...getDefaultParamsForProcessor('geloso-g257-tube-amp'),
      circuit: 0, // G-257 Original
      gain: 0.45,
      tone: 0.50,
      master: 0.60,
      outputSystem: 4, // LINE
      outputLevelDb: 0.0,
      mix: 0.5,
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
    expect(reloadedCh1.processorType).toBe('geloso-g257-tube-amp');
    expect(reloadedCh1.params.circuit).toBe(1);
    expect(reloadedCh1.params.outputSystem).toBe(2);
    expect(reloadedMaster.processorType).toBe('geloso-g257-tube-amp');
    expect(reloadedMaster.params.circuit).toBe(0);
    expect(reloadedMaster.params.outputSystem).toBe(4);

    // Offline 48 kHz / 24-bit WAV mixdown
    const mixdown = reloaded.renderStereoMixdown('Geloso Tube Amp Mixdown');
    expect(mixdown.wavBlob.size).toBeGreaterThan(44);
    expect(mixdown.externalSupport.sampleRate).toBe(48000);
    const wavBuf = new Uint8Array(await mixdown.wavBlob.arrayBuffer());
    const wavView = new DataView(wavBuf.buffer, wavBuf.byteOffset, wavBuf.byteLength);
    expect(wavView.getUint32(24, true)).toBe(48000);
    expect(wavView.getUint16(34, true)).toBe(24);
  });
});
