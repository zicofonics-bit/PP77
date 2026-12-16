import { describe, expect, it } from 'vitest';
import { PROJECT_SAMPLE_RATE } from '../../audio/AudioStandard';
import { SparseTapeMedium } from '../../cassette/Cassette';
import { getCassettePhysicalLengthMetersForFormat } from '../../cassette/CassetteFormat';
import { BaxandallEq144 } from '../../dsp/equalizers/BaxandallEq144';
import { ParametricEq244 } from '../../dsp/equalizers/ParametricEq244';
import { Preamp144 } from '../../dsp/preamps/Preamp144';
import { Preamp244 } from '../../dsp/preamps/Preamp244';
import { createChannelPreamp, NOMINAL_0VU_INTERNAL } from '../../dsp/preamps/TascamPreamp';
import { Tascam244DspKernel } from '../../dsp/tape/TapeCoreKernel';
import { AudioEngine } from '../../engine/AudioEngine';
import { renderKernelOffline } from '../../engine/OfflineRenderer';
import { TransportEngine } from '../../engine/TransportEngine';
import { WorkletProcessorCore } from '../../engine/WorkletProcessorCore';
import { TASCAM_244_CAPABILITIES, TASCAM_244_HARDWARE_CONFIG } from '../../machines/tascam244/Tascam244Config';
import { TEAC_144_HARDWARE_CONFIG } from '../../machines/teac144/Teac144Config';
import { createDefaultUniversalRoutingConfig } from '../../routing/UniversalRoutingEngine';
import { MixerChannel } from '../../mixer/Channel';
import { ChannelMixerState } from '../../session/Session';
import {
  exportPortableSessionPackage,
  parsePortableSessionPackage,
} from '../../session/SessionPersistence';

function makeChan(id: 1 | 2 | 3 | 4, overrides: Partial<ChannelMixerState> = {}): ChannelMixerState {
  return {
    id,
    inputSelect: 'mic-line',
    trimDb: 0,
    eqLowMidFreqHz: 100,
    eqLowMidGainDb: 0,
    eqMidHighFreqHz: 10000,
    eqMidHighGainDb: 0,
    auxMode: 'off',
    auxGain: 0,
    auxPan: 0,
    fader: 0.7,
    pan: 0,
    busLAssign: 'off',
    busRAssign: 'off',
    tapeCueGain: 0.7,
    tapeCuePan: 0,
    ...overrides,
  };
}

/**
 * Mide la ganancia fundamental en dB con proyección coherente (sin sesgo por armónicos o ruido).
 */
function measureFundamentalGainDb(
  processSample: (x: number) => number,
  freqHz: number,
  sampleRate = PROJECT_SAMPLE_RATE,
  amp = 0.02,
  settleSec = 0.15,
  measureSec = 0.12
): number {
  const settle = Math.max(256, Math.round(sampleRate * settleSec));
  // Usar número entero exacto de ciclos para eliminar fuga espectral a bajas frecuencias (20 Hz)
  const cycles = Math.max(4, Math.round(freqHz * measureSec));
  const measure = Math.max(1024, Math.round((cycles * sampleRate) / freqHz));
  const w = (2 * Math.PI * freqHz) / sampleRate;
  let sumSin = 0;
  let sumCos = 0;
  for (let i = 0; i < settle + measure; i++) {
    const x = amp * Math.sin(w * i);
    const y = processSample(x);
    if (i >= settle) {
      sumSin += y * Math.sin(w * i);
      sumCos += y * Math.cos(w * i);
    }
  }
  const outAmp = (2 / measure) * Math.hypot(sumSin, sumCos);
  return 20 * Math.log10(Math.max(1e-12, outAmp) / Math.max(1e-12, amp));
}

function measureHarmonicsDb(
  processSample: (x: number) => number,
  freqHz: number,
  sampleRate: number,
  amp: number
): { h1Amp: number; h2RelDb: number; h3RelDb: number } {
  const settle = Math.round(sampleRate * 0.15);
  const measure = Math.round(sampleRate * 0.2);
  const w = (2 * Math.PI * freqHz) / sampleRate;
  let s1 = 0, c1 = 0;
  let s2 = 0, c2 = 0;
  let s3 = 0, c3 = 0;
  for (let i = 0; i < settle + measure; i++) {
    const x = amp * Math.sin(w * i);
    const y = processSample(x);
    if (i >= settle) {
      s1 += y * Math.sin(w * i);
      c1 += y * Math.cos(w * i);
      s2 += y * Math.sin(2 * w * i);
      c2 += y * Math.cos(2 * w * i);
      s3 += y * Math.sin(3 * w * i);
      c3 += y * Math.cos(3 * w * i);
    }
  }
  const scale = 2 / measure;
  const h1 = scale * Math.hypot(s1, c1);
  const h2 = scale * Math.hypot(s2, c2);
  const h3 = scale * Math.hypot(s3, c3);
  return {
    h1Amp: h1,
    h2RelDb: 20 * Math.log10(Math.max(1e-12, h2) / Math.max(1e-12, h1)),
    h3RelDb: 20 * Math.log10(Math.max(1e-12, h3) / Math.max(1e-12, h1)),
  };
}

function measureSilenceNoiseDbfsVs0Vu(
  processSample: (x: number) => number,
  sampleRate: number,
  applyTrim: boolean,
  durationSec = 0.4
): number {
  const settle = Math.round(sampleRate * 0.1);
  const n = Math.round(sampleRate * durationSec);
  let sq = 0;
  for (let i = 0; i < settle + n; i++) {
    const y = processSample(0);
    if (i >= settle) sq += y * y;
  }
  void applyTrim;
  const rms = Math.sqrt(sq / n);
  const ref0VuRms = NOMINAL_0VU_INTERNAL / Math.SQRT2;
  return 20 * Math.log10(Math.max(1e-12, rms) / ref0VuRms);
}

describe('Fase 2 — Reconstrucción física DSP PRE/EQ CATE 144 y CATSAM 244', () => {
  it('1. Barrido de frecuencia PRE CATE 144 vs CATSAM 244 (LINE 0 dB y MIC +50 dB en 48 kHz y 44.1 kHz)', () => {
    const freqs = [20, 50, 100, 1000, 5000, 10000, 15000, 20000];

    for (const sr of [48000, 44100]) {
      const p144 = createChannelPreamp(sr, TEAC_144_HARDWARE_CONFIG.preamp);
      const p244 = createChannelPreamp(sr, TASCAM_244_HARDWARE_CONFIG.preamp);
      expect(p144).toBeInstanceOf(Preamp144);
      expect(p244).toBeInstanceOf(Preamp244);

      // LINE (TRIM = 0 dB)
      p144.setTrimDb(0, true);
      p244.setTrimDb(0, true);
      const line144: Record<number, number> = {};
      const line244: Record<number, number> = {};
      for (const f of freqs) {
        p144.reset();
        p244.reset();
        line144[f] = measureFundamentalGainDb((x) => p144.processSample(x, true), f, sr, 0.05);
        line244[f] = measureFundamentalGainDb((x) => p244.processSample(x, true), f, sr, 0.05);
      }

      expect(Math.abs(line144[1000])).toBeLessThan(0.05);
      expect(Math.abs(line244[1000])).toBeLessThan(0.05);
      expect(Math.abs(line244[20])).toBeLessThan(0.08);
      expect(Math.abs(line244[20000])).toBeLessThan(0.08);
      // C102 RF LPF en 144 cae suavemente ~ -0.6 a -0.8 dB a 20 kHz
      expect(line144[20000]).toBeLessThan(-0.4);
      expect(line144[20000]).toBeGreaterThan(-1.1);

      // MIC (+50 dB)
      p144.setTrimDb(50, true);
      p244.setTrimDb(50, true);
      const mic144: Record<number, number> = {};
      const mic244: Record<number, number> = {};
      for (const f of freqs) {
        p144.reset();
        p244.reset();
        mic144[f] = measureFundamentalGainDb((x) => p144.processSample(x, true), f, sr, 0.00015);
        mic244[f] = measureFundamentalGainDb((x) => p244.processSample(x, true), f, sr, 0.00015);
      }

      // Ambos alcanzan exactamente +50 dB @ 1 kHz
      expect(mic144[1000]).toBeCloseTo(50.0, 1);
      expect(mic244[1000]).toBeCloseTo(50.0, 1);

      // 244 (2SK68AL + NJM072D) se mantiene plano 20 Hz - 20 kHz dentro de ±0.12 dB
      expect(Math.abs(mic244[20] - mic244[1000])).toBeLessThan(0.12);
      expect(Math.abs(mic244[20000] - mic244[1000])).toBeLessThan(0.12);

      // 144 (C114 Miller + C102 RF) cae aproximadamente -1.5 a -1.9 dB en 20 kHz respecto a 1 kHz
      const relDrop144At20k = mic144[20000] - mic144[1000];
      expect(relDrop144At20k).toBeLessThan(-1.2);
      expect(relDrop144At20k).toBeGreaterThan(-2.1);
    }
  });

  it('2. Barrido de frecuencia EQ CATE 144 (Baxandall nodal U101): plano, extremos, intermedios e interacción Bass+Treble', () => {
    const freqs = [20, 50, 100, 300, 1000, 3000, 10000, 15000, 20000];

    for (const sr of [48000, 44100]) {
      const eq = new BaxandallEq144(sr, TEAC_144_HARDWARE_CONFIG.equalizer);

      // Plano 0/0
      eq.update(100, 0, 10000, 0, true);
      for (const f of freqs) {
        eq.reset();
        expect(Math.abs(measureFundamentalGainDb((x) => eq.processSample(x), f, sr))).toBeLessThan(0.01);
      }

      // Extremos Bass +10 y -10
      eq.update(100, 10, 10000, 0, true);
      const bassPlus100 = (eq.reset(), measureFundamentalGainDb((x) => eq.processSample(x), 100, sr));
      const bassPlus1k = (eq.reset(), measureFundamentalGainDb((x) => eq.processSample(x), 1000, sr));
      expect(bassPlus100).toBeGreaterThan(10.3);
      expect(bassPlus100).toBeLessThan(11.1);
      expect(bassPlus1k).toBeGreaterThan(1.1);
      expect(bassPlus1k).toBeLessThan(2.0);

      eq.update(100, -10, 10000, 0, true);
      const bassMinus100 = (eq.reset(), measureFundamentalGainDb((x) => eq.processSample(x), 100, sr));
      expect(bassMinus100).toBeLessThan(-10.3);
      expect(bassMinus100).toBeGreaterThan(-11.1);

      // Extremos Treble +10 y -10 (incluye caída natural sobre 10 kHz de red U101)
      eq.update(100, 0, 10000, 10, true);
      const trebPlus10k = (eq.reset(), measureFundamentalGainDb((x) => eq.processSample(x), 10000, sr));
      const trebPlus20k = (eq.reset(), measureFundamentalGainDb((x) => eq.processSample(x), 20000, sr));
      const trebPlus1k = (eq.reset(), measureFundamentalGainDb((x) => eq.processSample(x), 1000, sr));
      expect(trebPlus10k).toBeGreaterThan(9.7);
      expect(trebPlus10k).toBeLessThan(10.4);
      expect(trebPlus20k).toBeLessThan(trebPlus10k); // caída natural top-end (Fig. 3 TEAC 144)
      expect(trebPlus20k).toBeGreaterThan(7.5);
      expect(trebPlus1k).toBeGreaterThan(1.5);
      expect(trebPlus1k).toBeLessThan(2.35);

      // Ajustes intermedios (+5 dB)
      eq.update(100, 5, 10000, 0, true);
      const bassPlus5_100 = (eq.reset(), measureFundamentalGainDb((x) => eq.processSample(x), 100, sr));
      expect(bassPlus5_100).toBeGreaterThan(4.5);
      expect(bassPlus5_100).toBeLessThan(6.0);

      eq.update(100, 0, 10000, -5, true);
      const trebMinus5_10k = (eq.reset(), measureFundamentalGainDb((x) => eq.processSample(x), 10000, sr));
      expect(trebMinus5_10k).toBeLessThan(-4.4);
      expect(trebMinus5_10k).toBeGreaterThan(-5.8);

      // Interacción entre bandas Bass +10 y Treble +10 en medios (1 kHz)
      // En circuito nodal U101 la combinación NO es suma aritmética simple de filtros RBJ desacoplados
      eq.update(100, 10, 10000, 10, true);
      const both1k = (eq.reset(), measureFundamentalGainDb((x) => eq.processSample(x), 1000, sr));
      const naiveSum1k = bassPlus1k + trebPlus1k;
      expect(Math.abs(both1k - naiveSum1k)).toBeGreaterThan(0.2);

      // Combinación opuesta Bass +10 / Treble -10 mantiene transición suave cruzada en medios
      eq.update(100, 10, 10000, -10, true);
      const tilt100 = (eq.reset(), measureFundamentalGainDb((x) => eq.processSample(x), 100, sr));
      const tilt10k = (eq.reset(), measureFundamentalGainDb((x) => eq.processSample(x), 10000, sr));
      expect(tilt100).toBeGreaterThan(9.5);
      expect(tilt10k).toBeLessThan(-9.0);
    }
  });

  it('3. Barrido de frecuencia EQ CATSAM 244 (Puentes de Wien U102): extremos, intermedios, Q proporcional y doble banda', () => {
    for (const sr of [48000, 44100]) {
      const eq = new ParametricEq244(sr, TASCAM_244_HARDWARE_CONFIG.equalizer);

      // Precisión exacta de frecuencia y ganancia pico en extremos (±15 dB) e intermedios (+5 dB, -9 dB)
      eq.update(1000, 15, 3000, 0, true);
      const peak1k15 = (eq.reset(), measureFundamentalGainDb((x) => eq.processSample(x), 1000, sr));
      const skirt500 = (eq.reset(), measureFundamentalGainDb((x) => eq.processSample(x), 500, sr));
      const skirt2k = (eq.reset(), measureFundamentalGainDb((x) => eq.processSample(x), 2000, sr));
      expect(peak1k15).toBeCloseTo(15.0, 1);

      // Propiedad característica del Puente de Wien (Q_half ~0.64 @ +15 dB, más ancho en faldas que Q=1.1 fijo):
      // Con Q=1.1 fijo a ±1 octava (+15 dB) caería a ~+3.9 dB; el puente de Wien U102 entrega ~+8.0 dB
      expect(skirt500).toBeGreaterThan(7.4);
      expect(skirt500).toBeLessThan(8.8);
      expect(Math.abs(skirt500 - skirt2k)).toBeLessThan(0.35);

      // Ajustes intermedios (+5 dB) muestran menor Q proporcional (faldas más anchas respecto al pico)
      eq.update(1000, 5, 3000, 0, true);
      const peak1k5 = (eq.reset(), measureFundamentalGainDb((x) => eq.processSample(x), 1000, sr));
      const skirt500_5 = (eq.reset(), measureFundamentalGainDb((x) => eq.processSample(x), 500, sr));
      expect(peak1k5).toBeCloseTo(5.0, 1);
      // Relación skirt/pico a ±1 octava es mayor en +5 dB (>0.65) que en +15 dB (~0.54) -> Q crece con ganancia
      expect(skirt500_5 / peak1k5).toBeGreaterThan(skirt500 / peak1k15 + 0.08);

      // Banda MID/HIGH @ 8 kHz (-15 dB) y 4 kHz (-9 dB)
      eq.update(250, 0, 8000, -15, true);
      const cut8k15 = (eq.reset(), measureFundamentalGainDb((x) => eq.processSample(x), 8000, sr));
      expect(cut8k15).toBeCloseTo(-15.0, 1);

      eq.update(250, 0, 4000, -9, true);
      const cut4k9 = (eq.reset(), measureFundamentalGainDb((x) => eq.processSample(x), 4000, sr));
      expect(cut4k9).toBeCloseTo(-9.0, 1);

      // Interacción de dos bandas en cascada: Low/Mid 400 Hz +12 dB (aporta ~+1.77 dB @ 2 kHz) + Mid/High 2000 Hz -10 dB -> ~ -8.23 dB
      eq.update(400, 12, 2000, -10, true);
      const g400 = (eq.reset(), measureFundamentalGainDb((x) => eq.processSample(x), 400, sr));
      const g2000 = (eq.reset(), measureFundamentalGainDb((x) => eq.processSample(x), 2000, sr));
      expect(g400).toBeGreaterThan(10.0);
      expect(g2000).toBeLessThan(-7.8);
      expect(g2000).toBeGreaterThan(-8.8);
    }
  });

  it('4. Niveles variables, pisos de ruido estimados, LED Overload (244 sí / 144 no) y no linealidad por topología', () => {
    const sr = PROJECT_SAMPLE_RATE;
    const p144 = createChannelPreamp(sr, TEAC_144_HARDWARE_CONFIG.preamp);
    const p244 = createChannelPreamp(sr, TASCAM_244_HARDWARE_CONFIG.preamp);

    // Pisos de ruido estimados (TAPE omite preamp; LINE 144 ~ -72 dB > 244 ~ -76 dB; MIC +50 dB: 144 ~ -60 dB > 244 ~ -65 dB)
    p144.setTrimDb(0, true);
    p244.setTrimDb(0, true);
    const lineNoise144 = measureSilenceNoiseDbfsVs0Vu((x) => p144.processSample(x, true), sr, true);
    const lineNoise244 = measureSilenceNoiseDbfsVs0Vu((x) => p244.processSample(x, true), sr, true);
    expect(lineNoise144).toBeGreaterThan(-74.5);
    expect(lineNoise144).toBeLessThan(-69.5);
    expect(lineNoise244).toBeGreaterThan(-78.5);
    expect(lineNoise244).toBeLessThan(-73.5);
    expect(lineNoise144).toBeGreaterThan(lineNoise244);

    p144.setTrimDb(50, true);
    p244.setTrimDb(50, true);
    const micNoise144 = measureSilenceNoiseDbfsVs0Vu((x) => p144.processSample(x, true), sr, true);
    const micNoise244 = measureSilenceNoiseDbfsVs0Vu((x) => p244.processSample(x, true), sr, true);
    expect(micNoise144).toBeGreaterThan(-62.5);
    expect(micNoise144).toBeLessThan(-57.5);
    expect(micNoise244).toBeGreaterThan(-67.5);
    expect(micNoise244).toBeLessThan(-62.5);
    expect(micNoise144).toBeGreaterThan(micNoise244);

    // No linealidad diferenciada a nivel alto (+19 dB sobre 0 VU = 0.891, por encima de 2.5V de 144 pero muy debajo de 5.6V de 244)
    p144.setTrimDb(0, true);
    p244.setTrimDb(0, true);
    p144.reset();
    p244.reset();
    const hot19dB = NOMINAL_0VU_INTERNAL * Math.pow(10, 19 / 20);
    const harm144 = measureHarmonicsDb((x) => p144.processSample(x, true), 1000, sr, hot19dB);
    const harm244 = measureHarmonicsDb((x) => p244.processSample(x, true), 1000, sr, hot19dB);

    // 144 (Clase A asimétrico) genera armónico 2.º (H2) significativo; 244 (par diferencial) cancela H2
    expect(harm144.h2RelDb).toBeGreaterThan(-38);
    expect(harm244.h2RelDb).toBeLessThan(-65);
    expect(harm144.h2RelDb - harm244.h2RelDb).toBeGreaterThan(25);

    // Overload LED en 244 @ +22.5 dB, ausencia en 144
    p144.reset();
    p244.reset();
    const level22_5dB = NOMINAL_0VU_INTERNAL * Math.pow(10, 22.5 / 20);
    for (let i = 0; i < 64; i++) {
      p144.processSample(level22_5dB * Math.sin((2 * Math.PI * 1000 * i) / sr), true);
      p244.processSample(level22_5dB * Math.sin((2 * Math.PI * 1000 * i) / sr), true);
    }
    expect(p144.hasHardwareOverloadLed()).toBe(false);
    expect(p144.isOverloadLedLit()).toBe(false);
    expect(p244.hasHardwareOverloadLed()).toBe(true);
    expect(p244.isOverloadLedLit()).toBe(true);
  });

  it('5. Coherencia total entre WorkletProcessorCore (AudioWorklet) y OfflineRenderer con intercambio PRE/EQ y persistencia', () => {
    const engine = new AudioEngine(undefined, { machineId: 'teac-144' });
    const baseChannels = engine.getSnapshot().session.mixer.channels;

    // Intercambio cruzado por canal + FX master apagados (por defecto vacíos y nivel 0)
    engine.updateChannel(0, {
      ...baseChannels[0],
      inputSelect: 'mic-line',
      preampModelId: 'teac-144',
      eqModelId: 'tascam-244',
      trimDb: 12,
      eqLowMidFreqHz: 500,
      eqLowMidGainDb: 9,
      eqMidHighFreqHz: 4000,
      eqMidHighGainDb: -6,
      fader: 0.72,
      pan: -0.4,
      busLAssign: 1,
    });
    engine.updateChannel(1, {
      ...baseChannels[1],
      inputSelect: 'mic-line',
      preampModelId: 'tascam-244',
      eqModelId: 'teac-144',
      trimDb: 18,
      eqLowMidFreqHz: 100,
      eqLowMidGainDb: 7,
      eqMidHighFreqHz: 10000,
      eqMidHighGainDb: -5,
      fader: 0.65,
      pan: 0.5,
      busRAssign: 2,
    });
    engine.setMasterFader(0.7);
    engine.setPhonesLevel(0.85);
    engine.setMonitoringMode('remix');

    // Persistencia portable ida y vuelta
    const pkg = exportPortableSessionPackage(engine.getSnapshot().session, engine.getCassetteBundle());
    const restored = parsePortableSessionPackage(pkg);
    const channels = restored.session.mixer.channels;
    expect(channels[0].preampModelId).toBe('teac-144');
    expect(channels[0].eqModelId).toBe('tascam-244');
    expect(channels[1].preampModelId).toBe('tascam-244');
    expect(channels[1].eqModelId).toBe('teac-144');

    const routing = restored.session.universalRouting ?? createDefaultUniversalRoutingConfig(TASCAM_244_CAPABILITIES);
    const totalLen = getCassettePhysicalLengthMetersForFormat(
      TEAC_144_HARDWARE_CONFIG.cassette.defaultLengthCode,
      TEAC_144_HARDWARE_CONFIG.cassette.defaultFormatSpec
    );

    // Núcleo A: OfflineRenderer
    const tapeOff = new SparseTapeMedium(
      totalLen,
      TEAC_144_HARDWARE_CONFIG.cassette.defaultFormatSpec.nominalSpeedMetersPerSec,
      PROJECT_SAMPLE_RATE
    );
    const trOff = new TransportEngine(
      totalLen,
      TEAC_144_HARDWARE_CONFIG.transport,
      TEAC_144_HARDWARE_CONFIG.cassette.defaultFormatSpec,
      { hasZeroReturn: false }
    );
    const kOff = new Tascam244DspKernel(PROJECT_SAMPLE_RATE, tapeOff, trOff, TEAC_144_HARDWARE_CONFIG);
    kOff.setUniversalRoutingConfig(routing, true);
    kOff.setMonitoringMode(restored.session.monitoringMode);
    kOff.setDbxEnabled(restored.session.mixer.dbxGlobalEnabled);
    kOff.setMasterFader(restored.session.mixer.masterFader, true);
    kOff.setPhonesLevel(restored.session.phonesLevel ?? 0, true);
    for (let i = 0; i < 4; i++) {
      kOff.setChannelState(i, channels[i], true);
    }

    const cassetteState = restored.cassette?.state ?? engine.getCassetteBundle().state;
    // Núcleo B: WorkletProcessorCore (AudioWorklet @ 48 kHz)
    const core = new WorkletProcessorCore(PROJECT_SAMPLE_RATE, () => {}, totalLen, 'teac-144');
    core.handleMessage({
      type: 'initState',
      machineId: 'teac-144',
      totalLengthMeters: totalLen,
      channels,
      recordingMode: restored.session.recordingMode,
      monitoringMode: restored.session.monitoringMode,
      dbxEnabled: restored.session.mixer.dbxGlobalEnabled,
      masterFader: restored.session.mixer.masterFader,
      auxReturnGain: restored.session.auxReturnGain ?? 1,
      auxLoopback: false,
      phonesLevel: restored.session.phonesLevel ?? 0,
      availablePhysicalInputs: 4,
      cassetteProfile: {
        formulationId: cassetteState.formulationId,
        biasOffset: 0.5,
        coercivityRetention: cassetteState.magneticState.coercivityRetention,
        defects: cassetteState.defects,
      },
      transportSnapshot: restored.session.transport,
      universalRouting: routing,
    });

    const totalSamples = 4096;
    const blockSize = 128;
    const in0 = new Float32Array(totalSamples);
    const in1 = new Float32Array(totalSamples);
    const zero = new Float32Array(totalSamples);
    for (let i = 0; i < totalSamples; i++) {
      in0[i] = 0.08 * Math.sin((2 * Math.PI * 480 * i) / PROJECT_SAMPLE_RATE);
      in1[i] = 0.05 * Math.sin((2 * Math.PI * 110 * i) / PROJECT_SAMPLE_RATE);
    }

    const offline = renderKernelOffline({
      kernel: kOff,
      totalSamples,
      blockSize,
      inputs: [in0, in1, zero, zero],
    });

    const workletOutL = new Float32Array(totalSamples);
    const workletOutR = new Float32Array(totalSamples);
    const blkL = new Float32Array(blockSize);
    const blkR = new Float32Array(blockSize);
    const emptyBlk = new Float32Array(blockSize);
    for (let cursor = 0; cursor < totalSamples; cursor += blockSize) {
      core.process(
        [
          in0.subarray(cursor, cursor + blockSize),
          in1.subarray(cursor, cursor + blockSize),
          emptyBlk,
          emptyBlk,
        ],
        blkL,
        blkR,
        blockSize
      );
      workletOutL.set(blkL, cursor);
      workletOutR.set(blkR, cursor);
    }

    let maxDiff = 0;
    let rmsEnergy = 0;
    let allWorkletFinite = true;
    for (let i = 0; i < totalSamples; i++) {
      if (!Number.isFinite(workletOutL[i]) || !Number.isFinite(workletOutR[i])) {
        allWorkletFinite = false;
      }
      maxDiff = Math.max(
        maxDiff,
        Math.abs(offline.left[i] - workletOutL[i]),
        Math.abs(offline.right[i] - workletOutR[i])
      );
      rmsEnergy += offline.left[i] * offline.left[i] + offline.right[i] * offline.right[i];
    }
    expect(allWorkletFinite).toBe(true);

    const rmsLeft = Math.sqrt(
      offline.left.reduce((acc, v) => acc + v * v, 0) / offline.left.length
    );
    const rmsRight = Math.sqrt(
      offline.right.reduce((acc, v) => acc + v * v, 0) / offline.right.length
    );
    expect(rmsLeft).toBeGreaterThan(0.05);
    expect(rmsRight).toBeGreaterThan(0.05);
    expect(rmsEnergy).toBeGreaterThan(0.1);
    expect(maxDiff).toBe(0);

    engine.dispose();
  }, 30000);

  it('6. Contraste H(s) analítico vs DSP discretizado, extremos, saturación multinivel y estabilidad numérica (48 kHz y 44.1 kHz)', () => {
    const cAdd = (a: [number, number], b: [number, number]): [number, number] => [a[0] + b[0], a[1] + b[1]];
    const cSub = (a: [number, number], b: [number, number]): [number, number] => [a[0] - b[0], a[1] - b[1]];
    const cMul = (a: [number, number], b: [number, number]): [number, number] => [
      a[0] * b[0] - a[1] * b[1],
      a[0] * b[1] + a[1] * b[0],
    ];
    const cDiv = (a: [number, number], b: [number, number]): [number, number] => {
      const d = b[0] * b[0] + b[1] * b[1];
      return [(a[0] * b[0] + a[1] * b[1]) / d, (a[1] * b[0] - a[0] * b[1]) / d];
    };

    // Función de transferencia nodal analítica H(jω) del Baxandall TEAC 144 (U101)
    const evalBax144HsDb = (aB: number, aT: number, fHz: number): number => {
      const w = 2 * Math.PI * fHz;
      const R121 = 820, R122 = 2000, C109 = 0.47e-6, R123 = 1500, C110 = 0.47e-6, G124 = 1 / 43000;
      const C111 = 1e-9, R125 = 27000, C112 = 1e-9, R126 = 18000, Rp = 10000;
      const rB0 = aB * (1 - aB) * Rp + R121;
      const rT0 = aT * (1 - aT) * Rp + R125;
      const Pb1: [number, number] = [1 / R122, w * C109];
      const Qb1: [number, number] = [1 + rB0 / R122, w * rB0 * C109];
      const Ybg124: [number, number] = [1 / R123 + G124, w * C110];
      const Pt: [number, number] = [0, w * C111];
      const Qt: [number, number] = [1, w * rT0 * C111];
      const Ptg: [number, number] = [0, w * C112];
      const Qtg: [number, number] = [1, w * R126 * C112];
      const M00 = cAdd(Pb1, cMul(Qb1, Ybg124));
      const M01 = cSub([-G124 * Qb1[0], -G124 * Qb1[1]], [2 * aB * Pb1[0], 2 * aB * Pb1[1]]);
      const rhs0: [number, number] = [(1 - 2 * aB) * Pb1[0], (1 - 2 * aB) * Pb1[1]];
      const M10 = cMul([-G124, 0], cMul(Qt, Qtg));
      const M11 = cAdd(cMul(cAdd(cMul([G124, 0], Qt), cMul([1 - 2 * aT, 0], Pt)), Qtg), cMul(Ptg, Qt));
      const rhs1 = cMul([1 - 2 * aT, 0], cMul(Pt, Qtg));
      const det = cSub(cMul(M00, M11), cMul(M01, M10));
      const Nx1 = cSub(cMul(M00, rhs1), cMul(M10, rhs0));
      const H = cDiv(cSub(det, [2 * Nx1[0], 2 * Nx1[1]]), det);
      return 20 * Math.log10(Math.hypot(H[0], H[1]));
    };

    // Función de transferencia analítica H(jω) de una banda Puente de Wien del TASCAM 244 (U102)
    const evalWienBandHsDb = (
      fTarget: number,
      gainDb: number,
      Rfix: number,
      Cs: number,
      Cp: number,
      fHz: number
    ): number => {
      if (Math.abs(gainDb) < 1e-4) return 0;
      const wTarget = 2 * Math.PI * fTarget;
      const kc = 1 / (wTarget * wTarget * Cs * Cp);
      const Rp = 10000;
      const gLin = Math.pow(10, gainDb / 20);
      const peakAt = (alpha: number, rf: number) => {
        const rSe = rf + Rfix + alpha * (1 - alpha) * Rp;
        const rP = rf + Rfix;
        const c1 = rSe * Cs + rP * Cp;
        const d = (2 * alpha - 1) * rP * Cs;
        return (c1 + d) / Math.max(1e-18, c1 - d);
      };
      let rf = Math.max(0, Math.sqrt(kc) - Rfix);
      let alpha = 0.5;
      for (let o = 0; o < 2; o++) {
        let lo = gainDb >= 0 ? 0.5 : 0.0;
        let hi = gainDb >= 0 ? 1.0 : 0.5;
        for (let it = 0; it < 16; it++) {
          const m = 0.5 * (lo + hi);
          if (peakAt(m, rf) < gLin) lo = m;
          else hi = m;
        }
        alpha = 0.5 * (lo + hi);
        const rTh = alpha * (1 - alpha) * Rp;
        const bSum = Rfix + Rfix + rTh;
        const cProd = (Rfix + rTh) * Rfix - kc;
        rf = Math.max(0, 0.5 * (-bSum + Math.sqrt(Math.max(0, bSum * bSum - 4 * cProd))));
      }
      const rSe = rf + Rfix + alpha * (1 - alpha) * Rp;
      const rP = rf + Rfix;
      const c2 = rSe * rP * Cs * Cp;
      const c1 = rSe * Cs + rP * Cp;
      const delta = (2 * alpha - 1) * rP * Cs;
      const w = 2 * Math.PI * fHz;
      const H = cDiv([1 - c2 * w * w, (c1 + delta) * w], [1 - c2 * w * w, (c1 - delta) * w]);
      return 20 * Math.log10(Math.hypot(H[0], H[1]));
    };

    const evalPreamp144HsDb = (trimDb: number, fHz: number): number => {
      const g = Math.pow(10, trimDb / 20);
      const fRf = 1 / (2 * Math.PI * 700 * 4.7e-9);
      const fIn = 1 / (2 * Math.PI * 68000 * 10e-6);
      const fMiller = Math.max(12000, 12.6e6 / g);
      const fSub = 0.9 + 1.7 * Math.min(1, (g - 1) / 315);
      return (
        20 *
        Math.log10(
          (g * (fHz / fIn) * (fHz / fSub)) /
            (Math.hypot(1, fHz / fRf) *
              Math.hypot(1, fHz / fMiller) *
              Math.hypot(1, fHz / fIn) *
              Math.hypot(1, fHz / fSub))
        )
      );
    };

    for (const sr of [48000, 44100]) {
      // A. PRE 144 H(s) vs DSP a TRIM 0, +25 y +50 dB
      const p144 = new Preamp144(sr, TEAC_144_HARDWARE_CONFIG.preamp);
      const p244 = new Preamp244(sr, TASCAM_244_HARDWARE_CONFIG.preamp);
      for (const trim of [0, 25, 50]) {
        p144.setTrimDb(trim, true);
        const amp = trim === 0 ? 0.05 : trim === 25 ? 0.003 : 0.00015;
        for (const f of [20, 100, 1000, 10000, 15000, 20000]) {
          p144.reset();
          const dspDb = measureFundamentalGainDb((x) => p144.processSample(x, true), f, sr, amp);
          const hsDb = evalPreamp144HsDb(trim, f);
          expect(Math.abs(dspDb - hsDb)).toBeLessThan(0.12);
        }
      }

      // B. Comportamiento multinivel de PRE (-20 dB a +26 dB ref 0 VU):
      //    144 comprime a +18/+22 dB sin OL LED; 244 enciende OL a +22 dB permaneciendo lineal hasta >+23 dB
      p144.setTrimDb(0, true);
      p244.setTrimDb(0, true);
      const gain144At0 = (p144.reset(), measureFundamentalGainDb((x) => p144.processSample(x, true), 1000, sr, NOMINAL_0VU_INTERNAL));
      const gain144At18 = (p144.reset(), measureFundamentalGainDb((x) => p144.processSample(x, true), 1000, sr, NOMINAL_0VU_INTERNAL * Math.pow(10, 18 / 20)));
      const gain144At22 = (p144.reset(), measureFundamentalGainDb((x) => p144.processSample(x, true), 1000, sr, NOMINAL_0VU_INTERNAL * Math.pow(10, 22 / 20)));
      const gain244At22 = (p244.reset(), measureFundamentalGainDb((x) => p244.processSample(x, true), 1000, sr, NOMINAL_0VU_INTERNAL * Math.pow(10, 22 / 20)));
      const ol244At22 = p244.isOverloadLedLit();
      const gain244At26 = (p244.reset(), measureFundamentalGainDb((x) => p244.processSample(x, true), 1000, sr, NOMINAL_0VU_INTERNAL * Math.pow(10, 26 / 20)));
      expect(Math.abs(gain144At0)).toBeLessThan(0.05);
      expect(gain144At18).toBeLessThan(-0.2);
      expect(gain144At22).toBeLessThan(-2.0);
      expect(ol244At22).toBe(true);
      expect(Math.abs(gain244At22)).toBeLessThan(0.05);
      expect(gain244At26).toBeLessThan(-0.25);

      // C. BaxandallEq144 H(s) vs DSP (MZT) en extremos e interacciones
      const eq144 = new BaxandallEq144(sr, TEAC_144_HARDWARE_CONFIG.equalizer);
      const maxErrBax = sr === 48000 ? 0.14 : 0.2;
      for (const [b, t, aB, aT] of [
        [10, 0, 1.0, 0.5],
        [-10, 0, 0.0, 0.5],
        [0, 10, 0.5, 1.0],
        [10, 10, 1.0, 1.0],
        [-10, -10, 0.0, 0.0],
        [10, -10, 1.0, 0.0],
        [-10, 10, 0.0, 1.0],
      ]) {
        eq144.update(100, b, 10000, t, true);
        for (const f of [20, 100, 1000, 10000, 15000, 20000]) {
          eq144.reset();
          const dspDb = measureFundamentalGainDb((x) => eq144.processSample(x), f, sr);
          const hsDb = evalBax144HsDb(aB, aT, f);
          expect(Math.abs(dspDb - hsDb)).toBeLessThan(maxErrBax);
        }
      }

      // D. ParametricEq244 H(s) vs DSP (polos MZT + ajuste DC/ω0/Nyquist con simetría recíproca):
      //    Exacto en ω0 y falda consistente sin caída artificial en alta frecuencia
      const eq244 = new ParametricEq244(sr, TASCAM_244_HARDWARE_CONFIG.equalizer);
      eq244.update(62, 15, 3000, 0, true);
      expect((eq244.reset(), measureFundamentalGainDb((x) => eq244.processSample(x), 62, sr))).toBeCloseTo(15.0, 1);
      eq244.update(62, -15, 3000, 0, true);
      expect((eq244.reset(), measureFundamentalGainDb((x) => eq244.processSample(x), 62, sr))).toBeCloseTo(-15.0, 1);
      eq244.update(1500, 15, 8000, 15, true);
      const dsp1500 = (eq244.reset(), measureFundamentalGainDb((x) => eq244.processSample(x), 1500, sr));
      const hs1500 =
        evalWienBandHsDb(1500, 15, 3900, 0.039e-6, 0.015e-6, 1500) +
        evalWienBandHsDb(8000, 15, 15000, 0.0022e-6, 820e-12, 1500);
      expect(Math.abs(dsp1500 - hs1500)).toBeLessThan(0.2);
      expect(dsp1500).toBeGreaterThan(16.5);

      // E. Estabilidad numérica completa sobre grilla de ganancias y frecuencias
      let maxBaxTail = 0;
      let allBaxFinite = true;
      for (let b = -10; b <= 10; b += 5) {
        for (let t = -10; t <= 10; t += 5) {
          eq144.update(100, b, 10000, t, true);
          eq144.reset();
          for (let i = 0; i < 4096; i++) {
            const y = eq144.processSample(i === 0 ? 0.5 : 0);
            if (!Number.isFinite(y)) allBaxFinite = false;
            if (i >= 3072) maxBaxTail = Math.max(maxBaxTail, Math.abs(y));
          }
        }
      }
      expect(allBaxFinite).toBe(true);
      expect(maxBaxTail).toBeLessThan(1e-6);

      let max244Tail = 0;
      let all244Finite = true;
      for (const lf of [62, 250, 1500]) {
        for (const lg of [-15, 0, 15]) {
          for (const hf of [1000, 3000, 8000]) {
            for (const hg of [-15, 0, 15]) {
              eq244.update(lf, lg, hf, hg, true);
              eq244.reset();
              for (let i = 0; i < 4096; i++) {
                const y = eq244.processSample(i === 0 ? 0.5 : 0);
                if (!Number.isFinite(y)) all244Finite = false;
                if (i >= 3072) max244Tail = Math.max(max244Tail, Math.abs(y));
              }
            }
          }
        }
      }
      expect(all244Finite).toBe(true);
      expect(max244Tail).toBeLessThan(1e-4);
    }
  });

  it('7. Documenta y verifica el recorrido LINE virtual (bypass de preamp) frente a MIC/LINE (TRIM 0 dB) y TAPE', () => {
    const sr = PROJECT_SAMPLE_RATE;
    const hot22dB = NOMINAL_0VU_INTERNAL * Math.pow(10, 22 / 20);

    // 1) En ambos modelos, 'mic-line' con trimDb = 0 dB atraviesa la electrónica completa del PRE:
    //    - En CATE 144: aplica caída RF C102 a 20 kHz y saturación Clase A al superar +8 dBV (+22 dB -> compresión)
    //    - En CATSAM 244: mantiene respuesta plana 20 kHz y enciende el LED Overload al alcanzar +22 dB
    const ch144MicZero = new MixerChannel(
      sr,
      makeChan(1, { inputSelect: 'mic-line', preampModelId: 'teac-144', eqModelId: 'teac-144', trimDb: 0 }),
      { machineId: 'teac-144', preamp: TEAC_144_HARDWARE_CONFIG.preamp, equalizer: TEAC_144_HARDWARE_CONFIG.equalizer }
    );
    const ch244MicZero = new MixerChannel(
      sr,
      makeChan(1, { inputSelect: 'mic-line', preampModelId: 'tascam-244', eqModelId: 'tascam-244', trimDb: 0 }),
      { machineId: 'tascam-244', preamp: TASCAM_244_HARDWARE_CONFIG.preamp, equalizer: TASCAM_244_HARDWARE_CONFIG.equalizer }
    );

    const g144Mic20k = measureFundamentalGainDb(
      (x) => ch144MicZero.processSample(x).preFaderPreInsert,
      20000,
      sr,
      0.05
    );
    expect(g144Mic20k).toBeLessThan(-0.4);

    for (let i = 0; i < 64; i++) {
      ch244MicZero.processSample(hot22dB * Math.sin((2 * Math.PI * 1000 * i) / sr));
    }
    expect(ch244MicZero.preamp.isOverloadLedLit()).toBe(true);

    // 2) En la arquitectura actual de MixerChannel, 'line' y 'tape' pasan applyTrim = false:
    //    - 'tape' reproduce el selector S101 del hardware (post-preamp)
    //    - 'line' actúa en el mezclador virtual como entrada de línea limpia calibrada a 0 dB (bypass total de etapa PRE)
    const ch144Line = new MixerChannel(
      sr,
      makeChan(1, { inputSelect: 'line', preampModelId: 'teac-144', eqModelId: 'teac-144', trimDb: 24 }),
      { machineId: 'teac-144', preamp: TEAC_144_HARDWARE_CONFIG.preamp, equalizer: TEAC_144_HARDWARE_CONFIG.equalizer }
    );
    const ch244Line = new MixerChannel(
      sr,
      makeChan(1, { inputSelect: 'line', preampModelId: 'tascam-244', eqModelId: 'tascam-244', trimDb: 24 }),
      { machineId: 'tascam-244', preamp: TASCAM_244_HARDWARE_CONFIG.preamp, equalizer: TASCAM_244_HARDWARE_CONFIG.equalizer }
    );
    const ch144Tape = new MixerChannel(
      sr,
      makeChan(1, { inputSelect: 'tape', preampModelId: 'teac-144', eqModelId: 'teac-144', trimDb: 24 }),
      { machineId: 'teac-144', preamp: TEAC_144_HARDWARE_CONFIG.preamp, equalizer: TEAC_144_HARDWARE_CONFIG.equalizer }
    );

    const g144Line20k = measureFundamentalGainDb((x) => ch144Line.processSample(x).preFaderPreInsert, 20000, sr, 0.05);
    expect(Math.abs(g144Line20k)).toBeLessThan(1e-6);
    expect(ch144Tape.processSample(hot22dB).preFaderPreInsert).toBe(hot22dB);
    expect(ch144Line.processSample(hot22dB).preFaderPreInsert).toBe(hot22dB);

    ch244Line.reset();
    for (let i = 0; i < 64; i++) {
      ch244Line.processSample(hot22dB * Math.sin((2 * Math.PI * 1000 * i) / sr));
    }
    expect(ch244Line.preamp.isOverloadLedLit()).toBe(false);
  });

  it('8. Validación rigurosa de ParametricEq244 a 44.1, 48 y 96 kHz: H(s) en alta frecuencia, simetría boost/cut y respuesta impulsional', () => {
    const cDiv = (a: [number, number], b: [number, number]): [number, number] => {
      const d = b[0] * b[0] + b[1] * b[1];
      return [(a[0] * b[0] + a[1] * b[1]) / d, (a[1] * b[0] - a[0] * b[1]) / d];
    };
    const evalWienHsDb = (
      fTarget: number,
      gainDb: number,
      Rfix: number,
      Cs: number,
      Cp: number,
      fHz: number
    ): number => {
      if (Math.abs(gainDb) < 1e-4) return 0;
      const wTarget = 2 * Math.PI * fTarget;
      const kc = 1 / (wTarget * wTarget * Cs * Cp);
      const Rp = 10000;
      const gLin = Math.pow(10, gainDb / 20);
      const peakAt = (alpha: number, rf: number) => {
        const rSe = rf + Rfix + alpha * (1 - alpha) * Rp;
        const rP = rf + Rfix;
        const c1 = rSe * Cs + rP * Cp;
        const d = (2 * alpha - 1) * rP * Cs;
        return (c1 + d) / Math.max(1e-18, c1 - d);
      };
      let rf = Math.max(0, Math.sqrt(kc) - Rfix);
      let alpha = 0.5;
      for (let o = 0; o < 2; o++) {
        let lo = gainDb >= 0 ? 0.5 : 0.0;
        let hi = gainDb >= 0 ? 1.0 : 0.5;
        for (let it = 0; it < 16; it++) {
          const m = 0.5 * (lo + hi);
          if (peakAt(m, rf) < gLin) lo = m;
          else hi = m;
        }
        alpha = 0.5 * (lo + hi);
        const rTh = alpha * (1 - alpha) * Rp;
        const bSum = Rfix + Rfix + rTh;
        const cProd = (Rfix + rTh) * Rfix - kc;
        rf = Math.max(0, 0.5 * (-bSum + Math.sqrt(Math.max(0, bSum * bSum - 4 * cProd))));
      }
      const rSe = rf + Rfix + alpha * (1 - alpha) * Rp;
      const rP = rf + Rfix;
      const c2 = rSe * rP * Cs * Cp;
      const c1 = rSe * Cs + rP * Cp;
      const delta = (2 * alpha - 1) * rP * Cs;
      const w = 2 * Math.PI * fHz;
      const H = cDiv([1 - c2 * w * w, (c1 + delta) * w], [1 - c2 * w * w, (c1 - delta) * w]);
      return 20 * Math.log10(Math.hypot(H[0], H[1]));
    };

    const freqs = [20, 62, 250, 1000, 1500, 4000, 8000, 12000, 15000, 18000, 20000];

    for (const sr of [44100, 48000, 96000]) {
      const eq = new ParametricEq244(sr, TASCAM_244_HARDWARE_CONFIG.equalizer);
      const maxSingleErr = sr === 96000 ? 0.35 : 0.85;
      const maxDualErr = sr === 96000 ? 0.4 : 0.9;

      // 1) Barrido completo H(s) vs DSP y simetría exacta boost/cut en ambas bandas
      const cases: Array<readonly ['low' | 'high', number, number]> = [
        ['low', 62, 15],
        ['low', 1500, 15],
        ['high', 1000, 15],
        ['high', 4000, 9],
        ['high', 8000, 15],
      ];

      for (const [band, fT, gDb] of cases) {
        const Rfix = band === 'low' ? 3900 : 15000;
        const Cs = band === 'low' ? 0.039e-6 : 0.0022e-6;
        const Cp = band === 'low' ? 0.015e-6 : 820e-12;

        for (const f of freqs) {
          eq.update(band === 'low' ? fT : 250, band === 'low' ? gDb : 0, band === 'high' ? fT : 3000, band === 'high' ? gDb : 0, true);
          eq.reset();
          const gainPlus = measureFundamentalGainDb((x) => eq.processSample(x), f, sr);

          eq.update(band === 'low' ? fT : 250, band === 'low' ? -gDb : 0, band === 'high' ? fT : 3000, band === 'high' ? -gDb : 0, true);
          eq.reset();
          const gainMinus = measureFundamentalGainDb((x) => eq.processSample(x), f, sr);

          const hsPlus = evalWienHsDb(fT, gDb, Rfix, Cs, Cp, f);
          expect(Math.abs(gainPlus - hsPlus)).toBeLessThan(maxSingleErr);
          expect(Math.abs(gainMinus + hsPlus)).toBeLessThan(maxSingleErr);
          expect(Math.abs(gainPlus + gainMinus)).toBeLessThan(0.01);
        }
      }

      // 2) Combinación extrema de dos bandas (1.5 kHz +15 / 8 kHz +15) entre 20 Hz y 20 kHz
      eq.update(1500, 15, 8000, 15, true);
      for (const f of freqs) {
        eq.reset();
        const dspDual = measureFundamentalGainDb((x) => eq.processSample(x), f, sr);
        const hsDual =
          evalWienHsDb(1500, 15, 3900, 0.039e-6, 0.015e-6, f) +
          evalWienHsDb(8000, 15, 15000, 0.0022e-6, 820e-12, f);
        expect(Math.abs(dspDual - hsDual)).toBeLessThan(maxDualErr);
      }

      // 3) Respuesta impulsional y estabilidad numérica sobre malla amplia (incl. 96 kHz y valores mínimos)
      const totalSamples = sr === 96000 ? 8192 : 4096;
      const tailStart = totalSamples - 1024;
      let maxTail = 0;
      let allImpulseFinite = true;
      for (const lf of [62, 250, 1500]) {
        for (const lg of [-15, -0.01, 0.01, 15]) {
          for (const hf of [1000, 3000, 8000]) {
            for (const hg of [-15, -0.01, 0.01, 15]) {
              eq.update(lf, lg, hf, hg, true);
              eq.reset();
              for (let i = 0; i < totalSamples; i++) {
                const y = eq.processSample(i === 0 ? 0.5 : 0);
                if (!Number.isFinite(y)) allImpulseFinite = false;
                if (i >= tailStart) {
                  maxTail = Math.max(maxTail, Math.abs(y));
                }
              }
            }
          }
        }
      }
      expect(allImpulseFinite).toBe(true);
      expect(maxTail).toBeLessThan(1e-4);
    }
  }, 30000);
});
