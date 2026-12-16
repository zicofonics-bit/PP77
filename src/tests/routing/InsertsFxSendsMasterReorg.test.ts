import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { App } from '../../app/App';
import { SparseTapeMedium } from '../../cassette/Cassette';
import { getCassettePhysicalLengthMeters, TASCAM_244_CASSETTE_FORMAT } from '../../cassette/CassetteFormat';
import {
  getDefaultParamsForRoute,
  getMonoInsertCatalog,
  getStereoMasterCatalog,
  isProcessorCompatibleWithFormat,
  UniversalDspProcessorInstance,
} from '../../dsp/effects/UniversalProcessorCatalog';
import { createIdleStageMeterTelemetry } from '../../dsp/metering/ChannelMeter';
import { Tascam244DspKernel } from '../../dsp/tape/TapeCoreKernel';
import { AudioEngine } from '../../engine/AudioEngine';
import { renderKernelOffline } from '../../engine/OfflineRenderer';
import { TransportEngine } from '../../engine/TransportEngine';
import { TASCAM_244_CAPABILITIES } from '../../machines/tascam244/Tascam244Config';
import { TEAC_144_CAPABILITIES } from '../../machines/teac144/Teac144Profile';
import { TEAC_144_HARDWARE_CONFIG } from '../../machines/teac144/Teac144Config';
import { TASCAM_244_HARDWARE_CONFIG } from '../../machines/tascam244/Tascam244Config';
import { createDefaultUniversalRoutingConfig } from '../../routing/UniversalRoutingEngine';
import {
  ChannelMixerState,
  createInitialSessionForMachine,
  normalizeLoadedSession,
} from '../../session/Session';
import {
  exportPortableSessionPackage,
  parsePortableSessionPackage,
} from '../../session/SessionPersistence';
import { ChannelStrip244 } from '../../ui/mixer/ChannelStrip244';
import { MasterCuePanel244 } from '../../ui/mixer/MasterCuePanel244';
import { ProcessorEditModal } from '../../ui/routing/ProcessorEditModal';
import { UniversalFxDock } from '../../ui/routing/UniversalFxDock';

function makeSineCassette(sr: number, freqs: [number, number, number, number]): SparseTapeMedium {
  const totalLen = getCassettePhysicalLengthMeters('C-60');
  const cassette = new SparseTapeMedium(
    totalLen,
    TASCAM_244_CASSETTE_FORMAT.nominalSpeedMetersPerSec,
    sr
  );
  const len = sr * 2;
  for (let tr = 0; tr < 4; tr++) {
    const f = freqs[tr];
    if (f <= 0) continue;
    const buf = new Float32Array(len);
    for (let i = 0; i < len; i++) {
      buf[i] = 0.22 * Math.sin((2 * Math.PI * f * i) / sr);
    }
    cassette.writeBlock(tr, 0, buf);
  }
  return cassette;
}

function makeChannel(
  id: 1 | 2 | 3 | 4,
  overrides: Partial<ChannelMixerState> = {}
): ChannelMixerState {
  return {
    id,
    inputSelect: 'tape',
    trimDb: 0,
    eqLowMidFreqHz: 100,
    eqLowMidGainDb: 0,
    eqMidHighFreqHz: 10000,
    eqMidHighGainDb: 0,
    auxMode: 'off',
    auxGain: 0,
    auxPan: 0,
    pan: 0,
    fader: 0.7,
    tapeCueGain: 0,
    tapeCuePan: 0,
    busLAssign: 'off',
    busRAssign: 'off',
    ...overrides,
  };
}

function rmsSlice(buf: Float32Array, start: number, end: number): number {
  let sum = 0;
  const count = Math.max(1, end - start);
  for (let i = start; i < end; i++) {
    sum += buf[i] * buf[i];
  }
  return Math.sqrt(sum / count);
}

describe('Reorganización de INSERTS mono, FX Sends A/B Pre-Fader, Master FX A/B estéreo y Rack FX', () => {
  it('1. Catálogo INSERT ofrece exclusivamente procesadores mono compatibles y reserva opciones estéreo al Master', () => {
    const monoList = getMonoInsertCatalog();
    const monoTypes = new Set(monoList.map((d) => d.type));

    // Incluye emulaciones CASE 1.0 mono-compatibles
    expect(monoTypes.has('ehx-small-clone')).toBe(true);
    expect(monoList.find((d) => d.type === 'ehx-small-clone')?.name).toBe(
      'EHX Small Clone (1979)'
    );
    expect(monoTypes.has('boss-bf3')).toBe(true);
    expect(monoTypes.has('boss-ph3')).toBe(true);
    expect(monoTypes.has('boss-dm2')).toBe(true);
    expect(monoTypes.has('proco-rat')).toBe(true);
    expect(monoTypes.has('boss-ps5')).toBe(true);
    expect(monoTypes.has('moog-mf102')).toBe(true);
    expect(monoTypes.has('boss-cs3')).toBe(true);
    expect(monoTypes.has('console-3band-eq')).toBe(true);

    // Excluye estrictamente procesadores exclusivamente estéreo
    const forbiddenStereoOnMono: string[] = [
      'boss-ch1',
      'boss-pn2',
      'line6-dl4',
      'boss-rv3',
      'ehx-holy-grail',
      'yamaha-spx90',
      'alesis-midiverb2',
      'stereo-imager',
      'haas-spatializer',
      'parametric-bus-eq',
    ];
    for (const st of forbiddenStereoOnMono) {
      expect(monoTypes.has(st)).toBe(false);
      expect(isProcessorCompatibleWithFormat(st, 'mono')).toBe(false);
      expect(isProcessorCompatibleWithFormat(st, 'stereo')).toBe(true);
    }

    // Catálogo estéreo del Master conserva todos los efectos estéreo y excluye variantes sustituidas
    const stereoTypes = new Set(getStereoMasterCatalog().map((d) => d.type));
    for (const st of forbiddenStereoOnMono) {
      expect(stereoTypes.has(st)).toBe(true);
    }
    expect(stereoTypes.has('boss-dd2')).toBe(false);
    expect(stereoTypes.has('boss-bf2')).toBe(false);
    expect(stereoTypes.has('boss-ph2')).toBe(false);
    expect(stereoTypes.has('boss-cs2')).toBe(false);
  });

  it('2. Procesamiento mono verdadero sin mezclas L+R artificiales y cadena multi-INSERT independiente en canal', () => {
    const sr = 48000;
    const [monoChorus, monoTremolo] = [
      new UniversalDspProcessorInstance(sr, 'mono-chorus', {
        rateHz: 1.5,
        depthMs: 4.5,
        mix: 0.7,
      }),
      new UniversalDspProcessorInstance(sr, 'mono-tremolo', {
        rateHz: 6.0,
        tremDepth: 0.85,
        vibDepthMs: 1.2,
        mix: 1.0,
      }),
    ];
    const chorus = monoChorus;
    const tremolo = monoTremolo;

    // Verifica procesamiento mono directo en processMono
    let modulated = 0;
    for (let i = 0; i < 4096; i++) {
      const s = 0.25 * Math.sin((2 * Math.PI * 220 * i) / sr);
      const y1 = chorus.processMono(s);
      const y2 = tremolo.processMono(y1);
      expect(Number.isFinite(y2)).toBe(true);
      if (i > 1024) modulated += Math.abs(y2 - s);
    }
    expect(modulated).toBeGreaterThan(10);

    // Verifica que las cadenas INSERT por canal sean independientes y el orden altere el resultado
    const cassette = makeSineCassette(sr, [110, 440, 0, 0]);
    const renderOrder = (order: ['hpf-80hz', 'analog-distortion'] | ['analog-distortion', 'hpf-80hz']) => {
      const tr = new TransportEngine(getCassettePhysicalLengthMeters('C-60'));
      const kernel = new Tascam244DspKernel(sr, cassette, tr, TASCAM_244_HARDWARE_CONFIG);
      kernel.setChannelState(0, makeChannel(1, { fader: 0.8, pan: -1 }), true);
      kernel.setChannelState(1, makeChannel(2, { fader: 0.8, pan: 1 }), true);
      const cfg = createDefaultUniversalRoutingConfig(TASCAM_244_CAPABILITIES);
      cfg.processorSlots.push(
        {
          id: 'ins-hpf',
          label: 'HPF',
          processorType: 'hpf-80hz',
          bypassed: false,
          params: { cutoffHz: 260, mix: 1 },
        },
        {
          id: 'ins-dist',
          label: 'Dist',
          processorType: 'analog-distortion',
          bypassed: false,
          params: { drive: 12, toneHz: 3500, outputDb: 0, mix: 1 },
        }
      );
      const ch1Conn = cfg.connections.find(
        (c) => c.type === 'insert' && c.sourceNodeId === 'ch-1:post-preamp'
      )!;
      ch1Conn.processorSlotIds =
        order[0] === 'hpf-80hz' ? ['ins-hpf', 'ins-dist'] : ['ins-dist', 'ins-hpf'];
      kernel.setUniversalRoutingConfig(cfg, true);
      tr.pressPlay();
      return renderKernelOffline({ kernel, totalSamples: 12000, blockSize: 256 });
    };

    const hpfFirst = renderOrder(['hpf-80hz', 'analog-distortion']);
    const distFirst = renderOrder(['analog-distortion', 'hpf-80hz']);

    // CH2 (R) permanece completamente intacto e idéntico entre corridas
    let rightDiff = 0;
    let leftDiff = 0;
    for (let i = 4000; i < 12000; i++) {
      rightDiff += Math.abs(hpfFirst.right[i] - distFirst.right[i]);
      leftDiff += Math.abs(hpfFirst.left[i] - distFirst.left[i]);
    }
    expect(rightDiff).toBeLessThan(1e-6);
    expect(leftDiff).toBeGreaterThan(0.5);
  });

  it('3. Envíos FX A y FX B Pre-Fader: suman canales, operan con fader=0 y distinguen PRE FX vs POST FX simultáneamente', () => {
    const sr = 48000;
    const cassette = makeSineCassette(sr, [80, 1000, 0, 0]);
    const totalSamples = 16000;

    const runScenario = (opts: {
      ch1Fader: number;
      ch1TapA: 'pre-insert' | 'post-insert';
      ch1TapB: 'pre-insert' | 'post-insert';
      ch1SendA: number;
      ch1SendB: number;
      ch2SendA: number;
      ch2SendB: number;
    }) => {
      const tr = new TransportEngine(getCassettePhysicalLengthMeters('C-60'));
      const kernel = new Tascam244DspKernel(sr, cassette, tr, TASCAM_244_HARDWARE_CONFIG);
      kernel.setChannelState(0, makeChannel(1, { fader: opts.ch1Fader }), true);
      kernel.setChannelState(1, makeChannel(2, { fader: 0 }), true);

      const cfg = createDefaultUniversalRoutingConfig(TASCAM_244_CAPABILITIES);
      // HPF agresivo (320 Hz) como INSERT de CH1 para atenuar el tono de 80 Hz solo en POST FX
      cfg.processorSlots.push({
        id: 'ins-ch1-hpf320',
        label: 'HPF 320Hz',
        processorType: 'hpf-80hz',
        bypassed: false,
        params: { cutoffHz: 320, mix: 1 },
      });
      cfg.connections.find((c) => c.type === 'insert' && c.sourceNodeId === 'ch-1:post-preamp')!.processorSlotIds = [
        'ins-ch1-hpf320',
      ];

      // FX A y FX B en paso plano (mix=1, bypass=false) en los buses Master fx-bus-1 / fx-bus-2
      const fx1 = cfg.processorSlots.find((s) => s.id === 'slot-fx1-reverb')!;
      fx1.processorType = 'bypass';
      fx1.bypassed = false;
      const fx2 = cfg.processorSlots.find((s) => s.id === 'slot-fx2-delay')!;
      fx2.processorType = 'bypass';
      fx2.bypassed = false;

      // Retornos FX A -> Master L/R o aislados con return volumes
      const r1 = cfg.returns.find((r) => r.id === 'return-1')!;
      const r2 = cfg.returns.find((r) => r.id === 'return-2')!;
      r1.volume = opts.ch1SendA > 0 || opts.ch2SendA > 0 ? 1.0 : 0;
      r2.volume = opts.ch1SendB > 0 || opts.ch2SendB > 0 ? 1.0 : 0;

      cfg.connections.push(
        {
          id: 'send-ch1-fxa',
          type: 'send',
          sourceNodeId: 'ch-1',
          destinationNodeId: 'fx-bus-1',
          signalType: 'aux-feed',
          channelFormat: 'stereo',
          conversionMode: 'mono-to-stereo-pan',
          enabled: opts.ch1SendA > 0,
          virtualExternal: true,
          params: { gain: opts.ch1SendA, pan: 0, preFader: true, insertTap: opts.ch1TapA },
        },
        {
          id: 'send-ch1-fxb',
          type: 'send',
          sourceNodeId: 'ch-1',
          destinationNodeId: 'fx-bus-2',
          signalType: 'aux-feed',
          channelFormat: 'stereo',
          conversionMode: 'mono-to-stereo-pan',
          enabled: opts.ch1SendB > 0,
          virtualExternal: true,
          params: { gain: opts.ch1SendB, pan: 0, preFader: true, insertTap: opts.ch1TapB },
        },
        {
          id: 'send-ch2-fxa',
          type: 'send',
          sourceNodeId: 'ch-2',
          destinationNodeId: 'fx-bus-1',
          signalType: 'aux-feed',
          channelFormat: 'stereo',
          conversionMode: 'mono-to-stereo-pan',
          enabled: opts.ch2SendA > 0,
          virtualExternal: true,
          params: { gain: opts.ch2SendA, pan: 0, preFader: true, insertTap: 'post-insert' },
        },
        {
          id: 'send-ch2-fxb',
          type: 'send',
          sourceNodeId: 'ch-2',
          destinationNodeId: 'fx-bus-2',
          signalType: 'aux-feed',
          channelFormat: 'stereo',
          conversionMode: 'mono-to-stereo-pan',
          enabled: opts.ch2SendB > 0,
          virtualExternal: true,
          params: { gain: opts.ch2SendB, pan: 0, preFader: true, insertTap: 'post-insert' },
        }
      );

      kernel.setUniversalRoutingConfig(cfg, true);
      tr.pressPlay();
      return renderKernelOffline({ kernel, totalSamples, blockSize: 256 });
    };

    // Fader CH1=0: FX A en PRE FX debe transmitir 80 Hz completo, FX B en POST FX recibe señal filtrada (<25%)
    const fxaPreFader0 = runScenario({
      ch1Fader: 0,
      ch1TapA: 'pre-insert',
      ch1TapB: 'post-insert',
      ch1SendA: 1.0,
      ch1SendB: 0,
      ch2SendA: 0,
      ch2SendB: 0,
    });
    const fxbPostFader0 = runScenario({
      ch1Fader: 0,
      ch1TapA: 'pre-insert',
      ch1TapB: 'post-insert',
      ch1SendA: 0,
      ch1SendB: 1.0,
      ch2SendA: 0,
      ch2SendB: 0,
    });

    const rmsPre = rmsSlice(fxaPreFader0.left, 4000, totalSamples);
    const rmsPost = rmsSlice(fxbPostFader0.left, 4000, totalSamples);
    expect(rmsPre).toBeGreaterThan(0.025);
    expect(rmsPost).toBeLessThan(rmsPre * 0.25);

    // Suma múltiple de canales hacia FX A (CH1 + CH2 conserva energía ortogonal sqrt(rms1² + rms2²))
    const sumCh1AndCh2 = runScenario({
      ch1Fader: 0,
      ch1TapA: 'pre-insert',
      ch1TapB: 'pre-insert',
      ch1SendA: 0.25,
      ch1SendB: 0,
      ch2SendA: 0.25,
      ch2SendB: 0,
    });
    const onlyCh1 = runScenario({
      ch1Fader: 0,
      ch1TapA: 'pre-insert',
      ch1TapB: 'pre-insert',
      ch1SendA: 0.25,
      ch1SendB: 0,
      ch2SendA: 0,
      ch2SendB: 0,
    });
    const onlyCh2 = runScenario({
      ch1Fader: 0,
      ch1TapA: 'pre-insert',
      ch1TapB: 'pre-insert',
      ch1SendA: 0,
      ch1SendB: 0,
      ch2SendA: 0.25,
      ch2SendB: 0,
    });
    const rms1 = rmsSlice(onlyCh1.left, 4000, totalSamples);
    const rms2 = rmsSlice(onlyCh2.left, 4000, totalSamples);
    const rmsSum = rmsSlice(sumCh1AndCh2.left, 4000, totalSamples);
    expect(rms1).toBeGreaterThan(0.05);
    expect(rms2).toBeGreaterThan(0.05);
    expect(rmsSum).toBeGreaterThan(Math.max(rms1, rms2) * 1.15);
    expect(rmsSum).toBeCloseTo(Math.hypot(rms1, rms2), 2);
  });

  it('4. Master FX A/B estéreo preservan estéreo, son independientes entre sí y nunca duplican señal seca', () => {
    const sr = 48000;
    const cassette = makeSineCassette(sr, [440, 0, 0, 0]);
    const totalSamples = 24000;

    // 4a. Paralelo Wet-Only: cuando el efecto tiene mix < 1 o se pone en BYPASS, return NO filtra señal seca con fader=0
    const renderParallelLeakCheck = (opts: { mix: number; bypassed: boolean; sendGain?: number }) => {
      const tr = new TransportEngine(getCassettePhysicalLengthMeters('C-60'));
      const kernel = new Tascam244DspKernel(sr, cassette, tr, TASCAM_244_HARDWARE_CONFIG);
      kernel.setChannelState(0, makeChannel(1, { fader: 0 }), true);
      const cfg = createDefaultUniversalRoutingConfig(TASCAM_244_CAPABILITIES);
      const fx1 = cfg.processorSlots.find((s) => s.id === 'slot-fx1-reverb')!;
      fx1.processorType = 'parametric-bus-eq';
      fx1.bypassed = opts.bypassed;
      fx1.params = { lowFreqHz: 100, lowGainDb: 0, highFreqHz: 5000, highGainDb: 0, mix: opts.mix };

      // Return 1 abierto a 1.0, envío pre-fader de CH1 -> FX A activo
      cfg.returns.find((r) => r.id === 'return-1')!.volume = 1.0;
      cfg.returns.find((r) => r.id === 'return-2')!.volume = 0;
      cfg.connections.push({
        id: 'send-dry-check',
        type: 'send',
        sourceNodeId: 'ch-1',
        destinationNodeId: 'fx-bus-1',
        signalType: 'aux-feed',
        channelFormat: 'stereo',
        conversionMode: 'mono-to-stereo-pan',
        enabled: (opts.sendGain ?? 1.0) > 0,
        virtualExternal: true,
        params: { gain: opts.sendGain ?? 1.0, pan: 0, preFader: true, insertTap: 'pre-insert' },
      });

      kernel.setUniversalRoutingConfig(cfg, true);
      tr.pressPlay();
      return renderKernelOffline({ kernel, totalSamples, blockSize: 256 });
    };

    const baselineNoSendOut = renderParallelLeakCheck({ mix: 1.0, bypassed: false, sendGain: 0 });
    const baselineNoiseL = rmsSlice(baselineNoSendOut.left, 2000, totalSamples);
    const baselineNoiseR = rmsSlice(baselineNoSendOut.right, 2000, totalSamples);

    // Bypass en paralelo -> únicamente piso de ruido analógico (0% fuga de señal seca)
    const bypassedOut = renderParallelLeakCheck({ mix: 1.0, bypassed: true });
    expect(rmsSlice(bypassedOut.left, 2000, totalSamples)).toBeLessThan(1e-4);
    expect(rmsSlice(bypassedOut.right, 2000, totalSamples)).toBeLessThan(1e-4);
    expect(Math.abs(rmsSlice(bypassedOut.left, 2000, totalSamples) - baselineNoiseL)).toBeLessThan(2e-6);
    expect(Math.abs(rmsSlice(bypassedOut.right, 2000, totalSamples) - baselineNoiseR)).toBeLessThan(2e-6);

    // Mix = 0.0 en paralelo -> cachedDryMix = 0 -> únicamente piso de ruido analógico (cero duplicación seca)
    const wetZeroMixOut = renderParallelLeakCheck({ mix: 0.0, bypassed: false });
    expect(rmsSlice(wetZeroMixOut.left, 2000, totalSamples)).toBeLessThan(1e-4);
    expect(Math.abs(rmsSlice(wetZeroMixOut.left, 2000, totalSamples) - baselineNoiseL)).toBeLessThan(2e-6);

    // Mix = 0.5 vs Mix = 1.0 en paralelo -> exactamente mitad de amplitud húmeda (sin suma constante de señal seca)
    const wetHalf = renderParallelLeakCheck({ mix: 0.5, bypassed: false });
    const wetFull = renderParallelLeakCheck({ mix: 1.0, bypassed: false });
    const ratio =
      rmsSlice(wetHalf.left, 4000, totalSamples) /
      Math.max(1e-9, rmsSlice(wetFull.left, 4000, totalSamples));
    expect(ratio).toBeCloseTo(0.5, 2);

    // 4b. Procesamiento estéreo verdadero en Master FX B (Ping-Pong Delay paneado L->R diferencia L y R)
    const trStereo = new TransportEngine(getCassettePhysicalLengthMeters('C-60'));
    const kStereo = new Tascam244DspKernel(sr, cassette, trStereo, TEAC_144_HARDWARE_CONFIG);
    kStereo.setChannelState(0, makeChannel(1, { fader: 0 }), true);
    const cfgStereo = createDefaultUniversalRoutingConfig(TEAC_144_CAPABILITIES);
    cfgStereo.returns.find((r) => r.id === 'return-1')!.volume = 0;
    cfgStereo.returns.find((r) => r.id === 'return-2')!.volume = 1.0;
    const fxBSlot = cfgStereo.processorSlots.find((s) => s.id === 'slot-fx2-delay')!;
    fxBSlot.processorType = 'digital-pingpong-delay';
    fxBSlot.bypassed = false;
    fxBSlot.params = {
      ...getDefaultParamsForRoute('digital-pingpong-delay', 'parallel-fx'),
      timeMs: 40,
      feedback: 0.48,
      spread: 0.95,
      mix: 1.0,
    };
    cfgStereo.connections.push({
      id: 'send-ch1-fxb-stereo',
      type: 'send',
      sourceNodeId: 'ch-1',
      destinationNodeId: 'fx-bus-2',
      signalType: 'aux-feed',
      channelFormat: 'stereo',
      conversionMode: 'mono-to-stereo-pan',
      enabled: true,
      virtualExternal: true,
      params: { gain: 1.0, pan: -0.9, preFader: true, insertTap: 'pre-insert' },
    });
    kStereo.setUniversalRoutingConfig(cfgStereo, true);
    trStereo.pressPlay();
    const pingPongOut = renderKernelOffline({ kernel: kStereo, totalSamples, blockSize: 256 });
    let stereoSpread = 0;
    for (let i = 4000; i < totalSamples; i++) {
      stereoSpread += Math.abs(pingPongOut.left[i] - pingPongOut.right[i]);
    }
    expect(stereoSpread).toBeGreaterThan(20);
  });

  it('5. Persistencia completa de sesión (INSERTs mono, FX Sends A/B y Master FX A/B) en CATE 144 y CATSAM 244', { timeout: 30000 }, () => {
    for (const machineId of ['teac-144', 'tascam-244'] as const) {
      const eng = new AudioEngine(undefined, { machineId });
      const snap = eng.getSnapshot();
      const routing = structuredClone(snap.universalRouting);

      routing.processorSlots.push({
        id: 'persist-mono-chorus',
        label: 'Boss CE-2 Chorus (Mono)',
        processorType: 'mono-chorus',
        bypassed: false,
        params: { rateHz: 2.1, depthMs: 5.5, mix: 0.65 },
      });
      const ch2Ins = routing.connections.find(
        (c) => c.type === 'insert' && c.sourceNodeId === 'ch-2:post-preamp'
      )!;
      ch2Ins.processorSlotIds = ['persist-mono-chorus'];

      routing.connections.push(
        {
          id: 'persist-ch1-fxa',
          type: 'send',
          sourceNodeId: 'ch-1',
          destinationNodeId: 'fx-bus-1',
          signalType: 'aux-feed',
          channelFormat: 'stereo',
          conversionMode: 'mono-to-stereo-pan',
          enabled: true,
          virtualExternal: true,
          params: { gain: 0.62, pan: 0, preFader: true, insertTap: 'pre-insert' },
        },
        {
          id: 'persist-ch1-fxb',
          type: 'send',
          sourceNodeId: 'ch-1',
          destinationNodeId: 'fx-bus-2',
          signalType: 'aux-feed',
          channelFormat: 'stereo',
          conversionMode: 'mono-to-stereo-pan',
          enabled: true,
          virtualExternal: true,
          params: { gain: 0.44, pan: 0, preFader: true, insertTap: 'post-insert' },
        }
      );

      const masterA = routing.processorSlots.find((s) => s.id === 'slot-fx1-reverb')!;
      masterA.processorType = 'studio-plate-reverb';
      masterA.bypassed = false;
      masterA.params = { ...getDefaultParamsForRoute('studio-plate-reverb', 'parallel-fx'), decay: 0.72 };

      eng.updateUniversalRouting(routing);

      const exportedJson = exportPortableSessionPackage(
        eng.getSnapshot().session,
        eng.getCassetteBundle()
      );
      const parsed = parsePortableSessionPackage(exportedJson);

      const reloaded = new AudioEngine(undefined, { machineId });
      reloaded.loadFullSession(parsed.session, parsed.cassette);
      const rSnap = reloaded.getSnapshot().universalRouting;

      const rCh2Ins = rSnap.connections.find(
        (c) => c.type === 'insert' && c.sourceNodeId === 'ch-2:post-preamp'
      )!;
      expect(rCh2Ins.processorSlotIds).toContain('persist-mono-chorus');
      expect(rSnap.processorSlots.find((s) => s.id === 'persist-mono-chorus')?.params.mix).toBeCloseTo(
        0.65,
        2
      );

      const rFxa = rSnap.connections.find(
        (c) => c.type === 'send' && c.sourceNodeId === 'ch-1' && c.destinationNodeId === 'fx-bus-1'
      )!;
      const rFxb = rSnap.connections.find(
        (c) => c.type === 'send' && c.sourceNodeId === 'ch-1' && c.destinationNodeId === 'fx-bus-2'
      )!;
      expect(rFxa.params.preFader).toBe(true);
      expect(rFxa.params.insertTap).toBe('pre-insert');
      expect(rFxa.params.gain).toBeCloseTo(0.62, 2);
      expect(rFxb.params.preFader).toBe(true);
      expect(rFxb.params.insertTap).toBe('post-insert');
      expect(rFxb.params.gain).toBeCloseTo(0.44, 2);

      const rMasterA = rSnap.processorSlots.find((s) => s.id === 'slot-fx1-reverb')!;
      expect(rMasterA.processorType).toBe('studio-plate-reverb');
      expect(rMasterA.params.decay).toBeCloseTo(0.72, 2);

      eng.dispose();
      reloaded.dispose();
    }
  });

  it('6. UI integrada: ChannelStrip244 (3 inserts mono + FX A/B 3 tomas), MasterCuePanel244 (FX A/B estéreo + retornos), Rack FX y ProcessorEditModal', () => {
    const appHtml = renderToStaticMarkup(React.createElement(App));
    expect(appHtml).toContain('data-testid="channel-1-insert-select"');
    expect(appHtml).toContain('data-testid="channel-1-posteq-1-select"');
    expect(appHtml).toContain('data-testid="channel-1-posteq-2-select"');
    expect(appHtml).toContain('data-testid="channel-1-posteq-swap-btn"');
    expect(appHtml).toContain('data-testid="channel-1-fxa-tap-select"');
    expect(appHtml).toContain('data-testid="channel-1-fxb-tap-select"');
    expect(appHtml).toContain('data-testid="master-fxa-select"');
    expect(appHtml).toContain('data-testid="master-fxb-select"');
    // Por defecto Master FX A/B inician vacíos (sin botón Editar/Bypass hasta elegir efecto) y nivel de retorno en 0 (0%)
    expect(appHtml).not.toContain('data-testid="master-fxa-edit-btn"');
    expect(appHtml).not.toContain('data-testid="master-fxb-edit-btn"');
    expect(appHtml).not.toContain('data-testid="master-fxa-bypass-btn"');
    expect(appHtml).not.toContain('data-testid="master-fxb-bypass-btn"');
    expect(appHtml).toContain('data-testid="master-fxa-return-slider"');
    expect(appHtml).toContain('data-testid="master-fxb-return-slider"');
    expect(appHtml).toMatch(/data-testid="master-fxa-return-slider"[^>]*value="0"/);
    expect(appHtml).toMatch(/data-testid="master-fxb-return-slider"[^>]*value="0"/);
    expect(appHtml).toContain('data-testid="master-fxa-return-mute"');
    expect(appHtml).toContain('data-testid="master-fxb-return-mute"');
    expect(appHtml).toContain('data-testid="rack-fx-toggle-btn"');
    expect(appHtml).toContain('ENVÍOS FX (POST-FADER)');
    expect(appHtml).toContain('data-testid="master-inserts-panel"');
    expect(appHtml).toContain('data-testid="master-slot-0-select"');
    expect(appHtml).toContain('data-testid="master-slot-1-select"');
    expect(appHtml).toContain('data-testid="master-slot-2-select"');
    // En App conectado, ninguno de los selectores POST EQ 1/2 queda deshabilitado
    expect(appHtml).not.toMatch(/data-testid="channel-1-posteq-1-select"[^>]*disabled/);
    expect(appHtml).not.toMatch(/data-testid="channel-1-posteq-2-select"[^>]*disabled/);

    // ChannelStrip244 ofrece emulaciones mono CASE 1.0, excluye opciones estéreo y expone los 3 inserts + 3 puntos de toma
    const sess = createInitialSessionForMachine({
      id: 'ui-test',
      cassetteId: 'cas-test',
      machineId: 'teac-144',
    });
    const stripHtml = renderToStaticMarkup(
      React.createElement(ChannelStrip244, {
        channelIndex: 0,
        state: sess.mixer.channels[0],
        allChannels: sess.mixer.channels,
        recordingMode: sess.recordingMode,
        availablePhysicalInputs: 2,
        inputMeter: createIdleStageMeterTelemetry(),
        accessInsert: 'bypass',
        inputInsertSlot: {
          id: 'slot-ch1-access',
          label: 'EHX Small Clone (1979)',
          processorType: 'ehx-small-clone',
          bypassed: false,
          params: getDefaultParamsForRoute('ehx-small-clone', 'insert'),
        },
        postEqInsertSlots: [
          {
            id: 'slot-ch1-posteq-1',
            label: 'CH 1 · Insert Post EQ 1',
            processorType: 'opto-compressor',
            bypassed: false,
            params: getDefaultParamsForRoute('opto-compressor', 'insert'),
          },
          {
            id: 'slot-ch1-posteq-2',
            label: 'CH 1 · Insert Post EQ 2',
            processorType: 'boss-dm2',
            bypassed: false,
            params: getDefaultParamsForRoute('boss-dm2', 'insert'),
          },
        ],
        fxSendA: { gain: 0.5, insertTap: 'pre-insert' },
        fxSendB: { gain: 0.3, insertTap: 'post-fx1' },
        overloadLedLit: false,
        isArmedForRec: false,
        isActivelyRecording: false,
        hasRecordedAudio: false,
        hardwareConfig: TEAC_144_HARDWARE_CONFIG,
        onSelectChannelSlotProcessor: vi.fn(),
        onSwapPostEqInserts: vi.fn(),
        onToggleInsertBypass: vi.fn(),
        onEditInsertSlot: vi.fn(),
        onFxSendChange: vi.fn(),
        onChange: vi.fn(),
        onAccessInsertChange: vi.fn(),
        onImportAudioFile: vi.fn(),
      })
    );
    expect(stripHtml).toContain('EHX Small Clone (1979)');
    expect(stripHtml).toContain('BOSS BF-3 Flanger');
    expect(stripHtml).not.toContain('BOSS CH-1 Super Chorus (Estéreo)');
    expect(stripHtml).not.toContain('Line 6 DL4');
    expect(stripHtml).toContain('PRE FX');
    expect(stripHtml).toContain('POST FX1');
    expect(stripHtml).toContain('POST FX2');
    expect(stripHtml).toContain('data-testid="channel-1-insert-edit-0"');
    expect(stripHtml).toContain('data-testid="channel-1-posteq-1-edit"');
    expect(stripHtml).toContain('data-testid="channel-1-posteq-2-edit"');
    expect(stripHtml).toContain('data-testid="channel-1-posteq-swap-btn"');

    // MasterCuePanel244 incluye estéreo, excluye variantes mono y muestra retornos independientes
    const masterHtml = renderToStaticMarkup(
      React.createElement(MasterCuePanel244, {
        monitoringMode: 'remix',
        masterFader: 0.7,
        auxReturnGain: 0,
        auxLoopback: false,
        phonesLevel: 0.5,
        hardwareConfig: TASCAM_244_HARDWARE_CONFIG,
        masterFxA: {
          id: 'slot-fx1-reverb',
          label: 'Yamaha SPX90 Rack (1985)',
          processorType: 'yamaha-spx90',
          bypassed: false,
          params: getDefaultParamsForRoute('yamaha-spx90', 'parallel-fx'),
        },
        masterFxB: {
          id: 'slot-fx2-delay',
          label: 'Line 6 DL4 Delay Modeler (1999)',
          processorType: 'line6-dl4',
          bypassed: false,
          params: getDefaultParamsForRoute('line6-dl4', 'parallel-fx'),
        },
        masterFxAReturn: {
          id: 'return-1',
          label: 'RTN 1 · Reverb',
          sourceBusId: 'fx-bus-1',
          destinationNodeId: 'master-bus',
          channelFormat: 'stereo',
          volume: 0.72,
          pan: 0,
          mute: false,
          solo: false,
          chainBypassed: false,
          insertSlotIds: [],
        },
        masterFxBReturn: {
          id: 'return-2',
          label: 'RTN 2 · Delay',
          sourceBusId: 'fx-bus-2',
          destinationNodeId: 'master-bus',
          channelFormat: 'stereo',
          volume: 0.65,
          pan: 0,
          mute: false,
          solo: false,
          chainBypassed: false,
          insertSlotIds: [],
        },
        onChangeMasterFxProcessor: vi.fn(),
        onToggleMasterFxBypass: vi.fn(),
        onEditMasterFx: vi.fn(),
        onUpdateMasterFxReturn: vi.fn(),
        onChangeMonitoringMode: vi.fn(),
        onChangeMasterFader: vi.fn(),
        onChangeAuxReturnGain: vi.fn(),
        onToggleAuxLoopback: vi.fn(),
        onChangePhonesLevel: vi.fn(),
      })
    );
    expect(masterHtml).toContain('FX A (ESTÉREO)');
    expect(masterHtml).toContain('FX B (ESTÉREO)');
    expect(masterHtml).toContain('BOSS CH-1 Super Chorus (Estéreo)');
    expect(masterHtml).toContain('Yamaha SPX90 Rack (1985)');
    expect(masterHtml).toContain('data-testid="master-fxa-return-slider"');
    expect(masterHtml).toContain('data-testid="master-fxb-return-slider"');

    // ProcessorEditModal muestra título, bypass, WET/DRY y controles específicos
    const modalHtml = renderToStaticMarkup(
      React.createElement(ProcessorEditModal, {
        open: true,
        slot: {
          id: 'slot-ui-smallclone',
          label: 'EHX Small Clone (1979)',
          processorType: 'ehx-small-clone',
          bypassed: false,
          params: { rateHz: 1.4, depthSwitch: 1, mix: 0.6 },
        },
        target: {
          slotId: 'slot-ui-smallclone',
          routeLabel: 'CANAL 1 · INSERT INPUT (MONO)',
          routeKind: 'insert',
        },
        onUpdateSlotParams: vi.fn(),
        onClose: vi.fn(),
      })
    );
    expect(modalHtml).toContain('data-testid="processor-edit-modal"');
    expect(modalHtml).toContain('CANAL 1 · INSERT INPUT (MONO)');
    expect(modalHtml).toContain('EHX Small Clone (1979)');
    expect(modalHtml).toContain('BALANCE WET / DRY');
    expect(modalHtml).toContain('data-testid="fx-editor-wetdry-slider"');
    expect(modalHtml).toContain('data-testid="fx-editor-bypass-btn"');

    // UniversalFxDock (RACK FX) compacto y expandido distingue Inserts Mono por canal vs Master FX A/B compartido
    const routing = createDefaultUniversalRoutingConfig(TASCAM_244_CAPABILITIES);
    const dockCompactHtml = renderToStaticMarkup(
      React.createElement(UniversalFxDock, {
        routing,
        machineProfile: TASCAM_244_CAPABILITIES,
        selectedTarget: 'sends',
        onSelectTarget: vi.fn(),
        onChangeRouting: vi.fn(),
        onUpdateSlotParams: vi.fn(),
        onUpdateConnectionParams: vi.fn(),
        onUpdateReturnState: vi.fn(),
        onEditSlot: vi.fn(),
        onOpenAdvancedMatrix: vi.fn(),
      })
    );
    expect(dockCompactHtml).toContain('RACK FX');
    expect(dockCompactHtml).toContain('Expandir Rack FX');

    const dockInsertsHtml = renderToStaticMarkup(
      React.createElement(UniversalFxDock, {
        routing,
        machineProfile: TASCAM_244_CAPABILITIES,
        selectedTarget: 'inserts',
        defaultExpanded: true,
        onSelectTarget: vi.fn(),
        onChangeRouting: vi.fn(),
        onUpdateSlotParams: vi.fn(),
        onUpdateConnectionParams: vi.fn(),
        onUpdateReturnState: vi.fn(),
        onEditSlot: vi.fn(),
        onOpenAdvancedMatrix: vi.fn(),
      })
    );
    expect(dockInsertsHtml).toContain('data-testid="rack-ch1-input-select"');
    expect(dockInsertsHtml).toContain('data-testid="rack-ch1-posteq1-select"');
    expect(dockInsertsHtml).toContain('data-testid="rack-ch1-posteq2-select"');
    expect(dockInsertsHtml).toContain('data-testid="rack-ch1-swap-posteq"');
    expect(dockInsertsHtml).not.toContain('MASTER FX A COMPARTIDO');

    const dockMasterFxHtml = renderToStaticMarkup(
      React.createElement(UniversalFxDock, {
        routing,
        machineProfile: TASCAM_244_CAPABILITIES,
        selectedTarget: 'sends',
        defaultExpanded: true,
        onSelectTarget: vi.fn(),
        onChangeRouting: vi.fn(),
        onUpdateSlotParams: vi.fn(),
        onUpdateConnectionParams: vi.fn(),
        onUpdateReturnState: vi.fn(),
        onEditSlot: vi.fn(),
        onOpenAdvancedMatrix: vi.fn(),
      })
    );
    expect(dockMasterFxHtml).toContain('MASTER FX A COMPARTIDO');
    expect(dockMasterFxHtml).toContain('MASTER FX B COMPARTIDO');
    expect(dockMasterFxHtml).not.toContain('CANAL 1 · MONO');
  });

  it('7. Tres inserts mono reales por canal (INPUT -> EQ -> POST EQ 1 -> POST EQ 2 -> FADER), reordenamiento 1↔2, bypass/WET-DRY e independencia total', () => {
    const sr = 48000;
    const cassette = makeSineCassette(sr, [120, 440, 0, 0]);
    const totalSamples = 16000;

    // 7a. Verifica orden exacto PRE -> INSERT INPUT -> EQ -> POST EQ 1 -> POST EQ 2 -> FADER y efecto de reordenar POST EQ 1 ↔ 2
    const renderPostEqOrder = (opts: {
      swapPostEq: boolean;
      inputBypass?: boolean;
      postEq1Bypass?: boolean;
      postEq2Mix?: number;
      eqLowBoostDb?: number;
    }) => {
      const tr = new TransportEngine(getCassettePhysicalLengthMeters('C-60'));
      const kernel = new Tascam244DspKernel(sr, cassette, tr, TASCAM_244_HARDWARE_CONFIG);
      kernel.setChannelState(
        0,
        makeChannel(1, { fader: 0.8, pan: -1, eqLowMidGainDb: opts.eqLowBoostDb ?? 0 }),
        true
      );
      kernel.setChannelState(1, makeChannel(2, { fader: 0.8, pan: 1 }), true);

      const cfg = createDefaultUniversalRoutingConfig(TASCAM_244_CAPABILITIES);
      // Silenciar retornos FX para medir únicamente señal directa por canal
      cfg.returns.find((r) => r.id === 'return-1')!.volume = 0;
      cfg.returns.find((r) => r.id === 'return-2')!.volume = 0;

      const ch1In = cfg.processorSlots.find((s) => s.id === 'slot-ch1-access')!;
      ch1In.processorType = 'tape-saturator';
      ch1In.bypassed = Boolean(opts.inputBypass);
      ch1In.params = { ...getDefaultParamsForRoute('tape-saturator', 'insert'), drive: 1.5, mix: 1 };

      const ch1Pe1 = cfg.processorSlots.find((s) => s.id === 'slot-ch1-posteq-1')!;
      ch1Pe1.processorType = 'hpf-80hz';
      ch1Pe1.bypassed = Boolean(opts.postEq1Bypass);
      ch1Pe1.params = { cutoffHz: 280, mix: 1 };

      const ch1Pe2 = cfg.processorSlots.find((s) => s.id === 'slot-ch1-posteq-2')!;
      ch1Pe2.processorType = 'analog-distortion';
      ch1Pe2.bypassed = false;
      ch1Pe2.params = { drive: 14, toneHz: 3200, outputDb: 0, mix: opts.postEq2Mix ?? 1 };

      const postEqConn = cfg.connections.find(
        (c) => c.type === 'insert' && c.sourceNodeId === 'ch-1:post-eq'
      )!;
      postEqConn.processorSlotIds = opts.swapPostEq
        ? ['slot-ch1-posteq-2', 'slot-ch1-posteq-1']
        : ['slot-ch1-posteq-1', 'slot-ch1-posteq-2'];

      kernel.setUniversalRoutingConfig(cfg, true);
      tr.pressPlay();
      const out = renderKernelOffline({ kernel, totalSamples, blockSize: 256 });
      // Verificar que no hubo fuga ni modificación hacia canal 2 (L/R aislado)
      return out;
    };

    const orderA = renderPostEqOrder({ swapPostEq: false });
    const orderB = renderPostEqOrder({ swapPostEq: true });
    let diffOrderL = 0;
    let diffOrderR = 0;
    for (let i = 4000; i < totalSamples; i++) {
      diffOrderL += Math.abs(orderA.left[i] - orderB.left[i]);
      diffOrderR += Math.abs(orderA.right[i] - orderB.right[i]);
    }
    expect(diffOrderL).toBeGreaterThan(1.0);
    expect(diffOrderR).toBeLessThan(1e-6);

    // 7b. Independencias de bypass y WET/DRY: bypass en POST EQ 1 aumenta notablemente la señal de 120 Hz respecto a HPF 280Hz activo,
    // y mix=0 en POST EQ 2 elimina la distorsión sin afectar los otros slots ni canales.
    const postEq1ActiveRms = rmsSlice(orderA.left, 4000, totalSamples);
    const postEq1BypassedOut = renderPostEqOrder({ swapPostEq: false, postEq1Bypass: true, postEq2Mix: 0 });
    const postEq1BypassedRms = rmsSlice(postEq1BypassedOut.left, 4000, totalSamples);
    expect(postEq1BypassedRms).toBeGreaterThan(postEq1ActiveRms * 1.4);

    // 7c. Independencia de parámetros por ranura en UniversalRoutingEngine (editar slot X nunca toca otros slots)
    const trIso = new TransportEngine(getCassettePhysicalLengthMeters('C-60'));
    const kIso = new Tascam244DspKernel(sr, cassette, trIso, TASCAM_244_HARDWARE_CONFIG);
    const cfgIso = createDefaultUniversalRoutingConfig(TASCAM_244_CAPABILITIES);
    cfgIso.processorSlots.find((s) => s.id === 'slot-ch1-access')!.processorType = 'opto-compressor';
    cfgIso.processorSlots.find((s) => s.id === 'slot-ch1-access')!.params = { thresholdDb: -18, ratio: 4, mix: 0.7 };
    cfgIso.processorSlots.find((s) => s.id === 'slot-ch1-posteq-1')!.processorType = 'opto-compressor';
    cfgIso.processorSlots.find((s) => s.id === 'slot-ch1-posteq-1')!.params = { thresholdDb: -10, ratio: 2, mix: 0.5 };
    cfgIso.processorSlots.find((s) => s.id === 'slot-ch1-posteq-2')!.processorType = 'opto-compressor';
    cfgIso.processorSlots.find((s) => s.id === 'slot-ch1-posteq-2')!.params = { thresholdDb: -24, ratio: 6, mix: 0.9 };
    kIso.setUniversalRoutingConfig(cfgIso, true);
    kIso.routingEngine.updateSlotParameters('slot-ch1-posteq-1', { thresholdDb: -30, mix: 0.25 }, true, true);
    const afterCfg = kIso.getUniversalRoutingConfig();
    expect(afterCfg.processorSlots.find((s) => s.id === 'slot-ch1-access')!.params.thresholdDb).toBeCloseTo(-18, 2);
    expect(afterCfg.processorSlots.find((s) => s.id === 'slot-ch1-access')!.bypassed).toBe(false);
    expect(afterCfg.processorSlots.find((s) => s.id === 'slot-ch1-posteq-1')!.params.thresholdDb).toBeCloseTo(-30, 2);
    expect(afterCfg.processorSlots.find((s) => s.id === 'slot-ch1-posteq-1')!.params.mix).toBeCloseTo(0.25, 2);
    expect(afterCfg.processorSlots.find((s) => s.id === 'slot-ch1-posteq-1')!.bypassed).toBe(true);
    expect(afterCfg.processorSlots.find((s) => s.id === 'slot-ch1-posteq-2')!.params.thresholdDb).toBeCloseTo(-24, 2);
    expect(afterCfg.processorSlots.find((s) => s.id === 'slot-ch1-posteq-2')!.bypassed).toBe(false);
  });

  it('8. Tres puntos de toma reales (PRE FX, POST FX1, POST FX2), aislamiento de señal directa, independencia de retornos y compatibilidad TEAC 144 / TASCAM 244', () => {
    const sr = 48000;
    const totalSamples = 16000;

    for (const hwConfig of [TEAC_144_HARDWARE_CONFIG, TASCAM_244_HARDWARE_CONFIG]) {
      const caps = hwConfig.identity.machineId === 'teac-144' ? TEAC_144_CAPABILITIES : TASCAM_244_CAPABILITIES;
      const cassette = new SparseTapeMedium(
        getCassettePhysicalLengthMeters('C-60'),
        hwConfig.cassette.defaultFormatSpec.nominalSpeedMetersPerSec,
        sr
      );
      const len = sr * 2;
      const buf = new Float32Array(len);
      for (let i = 0; i < len; i++) {
        buf[i] = 0.22 * Math.sin((2 * Math.PI * 80 * i) / sr);
      }
      cassette.writeBlock(0, 0, buf);

      const renderTapScenario = (opts: {
        tap: 'pre-insert' | 'post-fx1' | 'post-fx2';
        sendGain: number;
        retAVol?: number;
        retBVol?: number;
        retAMute?: boolean;
        ch1Fader?: number;
      }) => {
        const tr = new TransportEngine(getCassettePhysicalLengthMeters('C-60'));
        const kernel = new Tascam244DspKernel(sr, cassette, tr, hwConfig);
        kernel.setChannelState(0, makeChannel(1, { fader: opts.ch1Fader ?? 0 }), true);

        const cfg = createDefaultUniversalRoutingConfig(caps);
        // INSERT INPUT: atenuador fuerte mediante HPF 180 Hz -> solo afecta POST FX1 / POST FX2, NO PRE FX
        const sIn = cfg.processorSlots.find((s) => s.id === 'slot-ch1-access')!;
        sIn.processorType = 'hpf-80hz';
        sIn.bypassed = false;
        sIn.params = { cutoffHz: 180, mix: 1 };

        // POST EQ 1: pasa plano (compresor suave sin ganancia) -> POST FX1 mantiene nivel alto respecto a POST FX2
        const sPe1 = cfg.processorSlots.find((s) => s.id === 'slot-ch1-posteq-1')!;
        sPe1.processorType = 'bypass';
        sPe1.bypassed = false;

        // POST EQ 2: LPF/HPF extremo (HPF 350 Hz) -> atenúa aún más los 90 Hz exclusivamente en POST FX2
        const sPe2 = cfg.processorSlots.find((s) => s.id === 'slot-ch1-posteq-2')!;
        sPe2.processorType = 'hpf-80hz';
        sPe2.bypassed = false;
        sPe2.params = { cutoffHz: 350, mix: 1 };

        // Master FX A y FX B con EQ plano wet=1 para medir transferencia directa de los envíos
        const fxA = cfg.processorSlots.find((s) => s.id === 'slot-fx1-reverb')!;
        fxA.processorType = 'parametric-bus-eq';
        fxA.bypassed = false;
        fxA.params = { lowFreqHz: 100, lowGainDb: 0, highFreqHz: 5000, highGainDb: 0, mix: 1 };

        const fxB = cfg.processorSlots.find((s) => s.id === 'slot-fx2-delay')!;
        fxB.processorType = 'parametric-bus-eq';
        fxB.bypassed = false;
        fxB.params = { lowFreqHz: 100, lowGainDb: 0, highFreqHz: 5000, highGainDb: 0, mix: 1 };

        const r1 = cfg.returns.find((r) => r.id === 'return-1')!;
        const r2 = cfg.returns.find((r) => r.id === 'return-2')!;
        r1.volume = opts.retAVol ?? 1.0;
        r1.mute = Boolean(opts.retAMute);
        r2.volume = opts.retBVol ?? 0.0;
        r2.mute = false;

        cfg.connections.push({
          id: 'test-send-ch1-fxa',
          type: 'send',
          sourceNodeId: 'ch-1',
          destinationNodeId: 'fx-bus-1',
          signalType: 'aux-feed',
          channelFormat: 'stereo',
          conversionMode: 'mono-to-stereo-pan',
          enabled: opts.sendGain > 0,
          virtualExternal: true,
          params: { gain: opts.sendGain, pan: 0, preFader: true, insertTap: opts.tap },
        });

        kernel.setUniversalRoutingConfig(cfg, true);
        tr.pressPlay();
        return renderKernelOffline({ kernel, totalSamples, blockSize: 256 });
      };

      const rmsPre = rmsSlice(renderTapScenario({ tap: 'pre-insert', sendGain: 1.0 }).left, 4000, totalSamples);
      const rmsPostFx1 = rmsSlice(renderTapScenario({ tap: 'post-fx1', sendGain: 1.0 }).left, 4000, totalSamples);
      const rmsPostFx2 = rmsSlice(renderTapScenario({ tap: 'post-fx2', sendGain: 1.0 }).left, 4000, totalSamples);
      expect(rmsPre).toBeGreaterThan(rmsPostFx1 * 1.5);
      expect(rmsPostFx1).toBeGreaterThan(rmsPostFx2 * 1.5);

      // Muting Return 1 elimina por completo la salida de FX A aunque el envío siga en 1.0,
      // y subir/bajar FX send con retornos silenciados no altera la señal directa del canal (fader=0.75)
      const directSendZero = renderTapScenario({
        tap: 'post-fx2',
        sendGain: 0,
        retAVol: 0,
        retBVol: 0,
        ch1Fader: 0.75,
      });
      const directSendHot = renderTapScenario({
        tap: 'pre-insert',
        sendGain: 1.2,
        retAVol: 0,
        retBVol: 0,
        ch1Fader: 0.75,
      });
      let directDiff = 0;
      for (let i = 4000; i < totalSamples; i++) {
        directDiff += Math.abs(directSendZero.left[i] - directSendHot.left[i]);
      }
      expect(directDiff).toBeLessThan(1e-6);

      const zeroSendBaseline = renderTapScenario({ tap: 'pre-insert', sendGain: 0, retAVol: 0, ch1Fader: 0 });
      const mutedRtnOut = renderTapScenario({ tap: 'pre-insert', sendGain: 1.0, retAVol: 1.0, retAMute: true });
      const baselineRms = rmsSlice(zeroSendBaseline.left, 4000, totalSamples);
      const mutedRms = rmsSlice(mutedRtnOut.left, 4000, totalSamples);
      expect(Math.abs(mutedRms - baselineRms)).toBeLessThan(2e-6);
    }
  });

  it('9. Persistencia completa de los 3 inserts por canal (incluido orden POST EQ 1⇄2), envíos A/B, 3 tomas y retornos en CATE 144 y CATSAM 244', { timeout: 30000 }, () => {
    for (const machineId of ['teac-144', 'tascam-244'] as const) {
      const eng = new AudioEngine(undefined, { machineId });
      const snap = eng.getSnapshot();
      const routing = structuredClone(snap.universalRouting);

      // 3 inserts con params y bypass independientes en CH1 + orden intercambiado POST EQ 2 -> POST EQ 1
      const sIn = routing.processorSlots.find((s) => s.id === 'slot-ch1-access')!;
      sIn.processorType = 'tape-saturator';
      sIn.bypassed = false;
      sIn.params = { drive: 2.2, toneHz: 6500, outputDb: -1, mix: 0.55 };

      const sPe1 = routing.processorSlots.find((s) => s.id === 'slot-ch1-posteq-1')!;
      sPe1.processorType = 'opto-compressor';
      sPe1.bypassed = true;
      sPe1.params = { thresholdDb: -22, ratio: 4, mix: 0.8 };

      const sPe2 = routing.processorSlots.find((s) => s.id === 'slot-ch1-posteq-2')!;
      sPe2.processorType = 'bbd-delay';
      sPe2.bypassed = false;
      sPe2.params = { timeMs: 185, feedback: 0.35, mix: 0.42 };

      const postEqConn = routing.connections.find(
        (c) => c.type === 'insert' && c.sourceNodeId === 'ch-1:post-eq'
      )!;
      postEqConn.processorSlotIds = ['slot-ch1-posteq-2', 'slot-ch1-posteq-1'];

      // Envíos con post-fx1 y post-fx2 + niveles
      routing.connections.push(
        {
          id: 'persist-fxa-postfx1',
          type: 'send',
          sourceNodeId: 'ch-3',
          destinationNodeId: 'fx-bus-1',
          signalType: 'aux-feed',
          channelFormat: 'stereo',
          conversionMode: 'mono-to-stereo-pan',
          enabled: true,
          virtualExternal: true,
          params: { gain: 0.48, pan: 0, preFader: true, insertTap: 'post-fx1' },
        },
        {
          id: 'persist-fxb-postfx2',
          type: 'send',
          sourceNodeId: 'ch-3',
          destinationNodeId: 'fx-bus-2',
          signalType: 'aux-feed',
          channelFormat: 'stereo',
          conversionMode: 'mono-to-stereo-pan',
          enabled: true,
          virtualExternal: true,
          params: { gain: 0.77, pan: 0, preFader: true, insertTap: 'post-fx2' },
        }
      );

      // Master FX A y FX B + retornos independientes
      const fxB = routing.processorSlots.find((s) => s.id === 'slot-fx2-delay')!;
      fxB.processorType = 'digital-pingpong-delay';
      fxB.bypassed = true;
      fxB.params = { timeMs: 310, feedback: 0.44, spread: 0.9, mix: 0.75 };

      routing.returns.find((r) => r.id === 'return-1')!.volume = 0.88;
      routing.returns.find((r) => r.id === 'return-2')!.volume = 0.36;
      routing.returns.find((r) => r.id === 'return-2')!.mute = true;

      eng.updateUniversalRouting(routing);

      // Normaliza también una sesión heredada sin slots POST EQ explícitos para validar backfill
      const legacySession = structuredClone(eng.getSnapshot().session);
      legacySession.universalRouting!.connections = legacySession.universalRouting!.connections.filter(
        (c) => c.sourceNodeId !== 'ch-4:post-eq'
      );
      const normalizedLegacy = normalizeLoadedSession(legacySession);
      const backfilledCh4 = normalizedLegacy.universalRouting!.connections.find(
        (c) => c.type === 'insert' && c.sourceNodeId === 'ch-4:post-eq'
      );
      expect(backfilledCh4?.processorSlotIds).toEqual(['slot-ch4-posteq-1', 'slot-ch4-posteq-2']);

      const exported = exportPortableSessionPackage(eng.getSnapshot().session, eng.getCassetteBundle());
      const parsed = parsePortableSessionPackage(exported);

      const reloaded = new AudioEngine(undefined, { machineId });
      reloaded.loadFullSession(parsed.session, parsed.cassette);
      const rRouting = reloaded.getSnapshot().universalRouting;

      // Verificar orden preservado y params en CH1
      const rPostEqConn = rRouting.connections.find(
        (c) => c.type === 'insert' && c.sourceNodeId === 'ch-1:post-eq'
      )!;
      expect(rPostEqConn.processorSlotIds).toEqual(['slot-ch1-posteq-2', 'slot-ch1-posteq-1']);
      expect(rRouting.processorSlots.find((s) => s.id === 'slot-ch1-access')?.params.mix).toBeCloseTo(0.55, 2);
      expect(rRouting.processorSlots.find((s) => s.id === 'slot-ch1-posteq-1')?.bypassed).toBe(true);
      expect(rRouting.processorSlots.find((s) => s.id === 'slot-ch1-posteq-2')?.params.mix).toBeCloseTo(0.42, 2);

      // Verificar envíos y puntos de toma post-fx1 / post-fx2
      const rSendA = rRouting.connections.find(
        (c) => c.type === 'send' && c.sourceNodeId === 'ch-3' && c.destinationNodeId === 'fx-bus-1'
      )!;
      const rSendB = rRouting.connections.find(
        (c) => c.type === 'send' && c.sourceNodeId === 'ch-3' && c.destinationNodeId === 'fx-bus-2'
      )!;
      expect(rSendA.params.insertTap).toBe('post-fx1');
      expect(rSendA.params.gain).toBeCloseTo(0.48, 2);
      expect(rSendB.params.insertTap).toBe('post-fx2');
      expect(rSendB.params.gain).toBeCloseTo(0.77, 2);

      // Verificar Master FX B y retornos independientes + cambio de modelo manteniendo arquitectura
      const rFxB = rRouting.processorSlots.find((s) => s.id === 'slot-fx2-delay')!;
      expect(rFxB.processorType).toBe('digital-pingpong-delay');
      expect(rFxB.bypassed).toBe(true);
      expect(rFxB.params.mix).toBeCloseTo(0.75, 2);
      expect(rRouting.returns.find((r) => r.id === 'return-1')?.volume).toBeCloseTo(0.88, 2);
      expect(rRouting.returns.find((r) => r.id === 'return-2')?.volume).toBeCloseTo(0.36, 2);
      expect(rRouting.returns.find((r) => r.id === 'return-2')?.mute).toBe(true);

      const otherMachine = machineId === 'teac-144' ? 'tascam-244' : 'teac-144';
      reloaded.selectMachine(otherMachine);
      const switchedRouting = reloaded.getSnapshot().universalRouting;
      expect(
        switchedRouting.connections.find((c) => c.type === 'insert' && c.sourceNodeId === 'ch-1:post-eq')
          ?.processorSlotIds
      ).toEqual(['slot-ch1-posteq-1', 'slot-ch1-posteq-2']);

      // Al regresar al portaestudio original, conserva intacto el orden intercambiado y la sesión guardada
      reloaded.selectMachine(machineId);
      const returnedRouting = reloaded.getSnapshot().universalRouting;
      expect(
        returnedRouting.connections.find((c) => c.type === 'insert' && c.sourceNodeId === 'ch-1:post-eq')
          ?.processorSlotIds
      ).toEqual(['slot-ch1-posteq-2', 'slot-ch1-posteq-1']);

      eng.dispose();
      reloaded.dispose();
    }
  });

  it('10. Rack FX (Inserts Mono y Master FX A/B compartido) conecta editores individuales y distingue ambos modelos TEAC 144 / TASCAM 244', () => {
    for (const [profile, hwConfig] of [
      [TEAC_144_CAPABILITIES, TEAC_144_HARDWARE_CONFIG],
      [TASCAM_244_CAPABILITIES, TASCAM_244_HARDWARE_CONFIG],
    ] as const) {
      const routing = createDefaultUniversalRoutingConfig(profile);
      // Por defecto Master FX A y FX B inician vacíos (bypass) y con nivel de retorno en 0
      const defFxA = routing.processorSlots.find((s) => s.id === 'slot-fx1-reverb')!;
      const defFxB = routing.processorSlots.find((s) => s.id === 'slot-fx2-delay')!;
      expect(defFxA.processorType).toBe('bypass');
      expect(defFxA.bypassed).toBe(true);
      expect(defFxA.params).toEqual({});
      expect(defFxB.processorType).toBe('bypass');
      expect(defFxB.bypassed).toBe(true);
      expect(defFxB.params).toEqual({});
      expect(routing.returns.find((r) => r.id === 'return-1')?.volume).toBe(0);
      expect(routing.returns.find((r) => r.id === 'return-2')?.volume).toBe(0);

      // En estado por defecto los chips de Rack FX muestran Bypass y (0%) sin botones de edición hasta elegir efecto
      const defaultDockHtml = renderToStaticMarkup(
        React.createElement(UniversalFxDock, {
          routing,
          machineProfile: profile,
          selectedTarget: 'sends',
          defaultExpanded: true,
          onSelectTarget: vi.fn(),
          onChangeRouting: vi.fn(),
          onUpdateSlotParams: vi.fn(),
          onUpdateConnectionParams: vi.fn(),
          onUpdateReturnState: vi.fn(),
          onEditSlot: vi.fn(),
          onOpenAdvancedMatrix: vi.fn(),
        })
      );
      expect(defaultDockHtml).toContain('(0%)');
      expect(defaultDockHtml).not.toContain('data-testid="rack-fxa-edit-btn"');
      expect(defaultDockHtml).not.toContain('data-testid="rack-fxb-edit-btn"');

      // Al cargar efectos en los inserts mono y en Master FX A/B se muestran sus controles de edición
      routing.processorSlots.find((s) => s.id === 'slot-ch1-access')!.processorType = 'tape-saturator';
      routing.processorSlots.find((s) => s.id === 'slot-ch1-posteq-1')!.processorType = 'opto-compressor';
      routing.processorSlots.find((s) => s.id === 'slot-ch1-posteq-2')!.processorType = 'bbd-delay';
      defFxA.processorType = 'spring-reverb';
      defFxA.bypassed = false;
      defFxA.params = getDefaultParamsForRoute('spring-reverb', 'parallel-fx');
      defFxB.processorType = 'digital-pingpong-delay';
      defFxB.bypassed = false;
      defFxB.params = getDefaultParamsForRoute('digital-pingpong-delay', 'parallel-fx');

      const onEditSlot = vi.fn();
      const insertsDockHtml = renderToStaticMarkup(
        React.createElement(UniversalFxDock, {
          routing,
          machineProfile: profile,
          selectedTarget: 'ch-1',
          defaultExpanded: true,
          expandTrigger: 1,
          onSelectTarget: vi.fn(),
          onChangeRouting: vi.fn(),
          onUpdateSlotParams: vi.fn(),
          onUpdateConnectionParams: vi.fn(),
          onUpdateReturnState: vi.fn(),
          onEditSlot,
          onOpenAdvancedMatrix: vi.fn(),
        })
      );
      expect(insertsDockHtml).toContain('CANAL 1 · MONO');
      expect(insertsDockHtml).toContain('CANAL 4 · MONO');
      expect(insertsDockHtml).toContain('data-testid="rack-ch1-input-edit"');
      expect(insertsDockHtml).toContain('data-testid="rack-ch1-posteq1-edit"');
      expect(insertsDockHtml).toContain('data-testid="rack-ch1-posteq2-edit"');
      expect(insertsDockHtml).toContain('data-testid="rack-ch1-input-bypass"');
      expect(insertsDockHtml).toContain('data-testid="rack-ch1-posteq1-bypass"');
      expect(insertsDockHtml).toContain('data-testid="rack-ch1-posteq2-bypass"');
      expect(insertsDockHtml).toContain('data-testid="rack-ch1-swap-posteq"');
      // Los chips rápidos FX A/FX B tienen su botón de edición compartido sin replicarse como inserts por canal
      expect(insertsDockHtml).toContain('data-testid="rack-fxa-edit-btn"');
      expect(insertsDockHtml).toContain('data-testid="rack-fxb-edit-btn"');

      const masterFxDockHtml = renderToStaticMarkup(
        React.createElement(UniversalFxDock, {
          routing,
          machineProfile: profile,
          selectedTarget: 'sends',
          defaultExpanded: true,
          onSelectTarget: vi.fn(),
          onChangeRouting: vi.fn(),
          onUpdateSlotParams: vi.fn(),
          onUpdateConnectionParams: vi.fn(),
          onUpdateReturnState: vi.fn(),
          onEditSlot,
          onOpenAdvancedMatrix: vi.fn(),
        })
      );
      expect(masterFxDockHtml).toContain('data-testid="rack-master-fxa-panel"');
      expect(masterFxDockHtml).toContain('data-testid="rack-master-fxb-panel"');
      expect(masterFxDockHtml).toContain('MASTER FX A COMPARTIDO');
      expect(masterFxDockHtml).toContain('MASTER FX B COMPARTIDO');
      expect(masterFxDockHtml).toContain('Nivel Retorno');
      expect(masterFxDockHtml).toContain('Panorama');
      expect(masterFxDockHtml).toContain('MUTE');
      expect(masterFxDockHtml).toContain('SOLO');

      // Verificar que ChannelStrip244 refleja identidad de modelo (ACCESS INS vs PATCH EXT) y los 3 inserts + 2 envíos
      const sess = createInitialSessionForMachine({
        id: `test-${profile.machineId}`,
        cassetteId: 'cas-test',
        machineId: profile.machineId,
      });
      const stripHtml = renderToStaticMarkup(
        React.createElement(ChannelStrip244, {
          channelIndex: 0,
          state: sess.mixer.channels[0],
          allChannels: sess.mixer.channels,
          recordingMode: sess.recordingMode,
          availablePhysicalInputs: 2,
          inputMeter: createIdleStageMeterTelemetry(),
          accessInsert: 'bypass',
          inputInsertSlot: routing.processorSlots.find((s) => s.id === 'slot-ch1-access')!,
          postEqInsertSlots: [
            routing.processorSlots.find((s) => s.id === 'slot-ch1-posteq-1')!,
            routing.processorSlots.find((s) => s.id === 'slot-ch1-posteq-2')!,
          ],
          fxSendA: { gain: 0.4, insertTap: 'pre-insert' },
          fxSendB: { gain: 0.6, insertTap: 'post-fx2' },
          overloadLedLit: false,
          isArmedForRec: false,
          isActivelyRecording: false,
          hasRecordedAudio: false,
          hardwareConfig: hwConfig,
          onSelectChannelSlotProcessor: vi.fn(),
          onSwapPostEqInserts: vi.fn(),
          onToggleInsertBypass: vi.fn(),
          onEditInsertSlot: vi.fn(),
          onFxSendChange: vi.fn(),
          onChange: vi.fn(),
          onAccessInsertChange: vi.fn(),
          onImportAudioFile: vi.fn(),
        })
      );
      if (profile.machineId === 'tascam-244') {
        expect(stripHtml).toContain('INS IN · ACCESS INS');
      } else {
        expect(stripHtml).toContain('INS IN · PATCH EXT');
      }
      expect(stripHtml).toContain('INS POST EQ 1 / 2');
      expect(stripHtml).toContain('ENVÍOS FX (POST-FADER)');
      expect(stripHtml).not.toContain('FX A (ESTÉREO)');
      expect(stripHtml).not.toContain('FX B (ESTÉREO)');
    }
  });

  it('11. Actualiza referencias inmutables de universalRouting al ajustar FX A/B sin kernel activo para que los knobs respondan continuo', () => {
    const eng = new AudioEngine(undefined, { machineId: 'tascam-244' });
    const routing = createDefaultUniversalRoutingConfig(TASCAM_244_CAPABILITIES);
    routing.connections.push(
      {
        id: 'send-ch1-fxa-live',
        type: 'send',
        sourceNodeId: 'ch-1',
        destinationNodeId: 'fx-bus-1',
        signalType: 'aux-feed',
        channelFormat: 'stereo',
        conversionMode: 'mono-to-stereo-pan',
        enabled: true,
        virtualExternal: true,
        params: { gain: 0.02, pan: 0, preFader: true, insertTap: 'post-fx2' },
      },
      {
        id: 'send-ch1-fxb-live',
        type: 'send',
        sourceNodeId: 'ch-1',
        destinationNodeId: 'fx-bus-2',
        signalType: 'aux-feed',
        channelFormat: 'stereo',
        conversionMode: 'mono-to-stereo-pan',
        enabled: true,
        virtualExternal: true,
        params: { gain: 0.04, pan: 0, preFader: true, insertTap: 'post-fx2' },
      }
    );
    eng.updateUniversalRouting(routing);

    let prevSnap = eng.getSnapshot().universalRouting;
    for (const gain of [0.18, 0.56, 1.12, 0, 0.34]) {
      eng.updateUniversalConnectionParams('send-ch1-fxa-live', {
        enabled: gain > 0.005,
        gain,
        preFader: true,
      });
      const nextSnap = eng.getSnapshot().universalRouting;
      expect(nextSnap).not.toBe(prevSnap);
      expect(nextSnap.connections).not.toBe(prevSnap.connections);
      const connA = nextSnap.connections.find((c) => c.id === 'send-ch1-fxa-live')!;
      expect(connA.params.gain).toBeCloseTo(gain, 4);
      expect(connA.enabled).toBe(gain > 0.005);
      prevSnap = nextSnap;
    }

    eng.updateUniversalConnectionParams('send-ch1-fxb-live', {
      enabled: true,
      gain: 0.88,
      preFader: true,
      insertTap: 'post-fx1',
    });
    const afterB = eng.getSnapshot().universalRouting;
    expect(afterB).not.toBe(prevSnap);
    const connB = afterB.connections.find((c) => c.id === 'send-ch1-fxb-live')!;
    expect(connB.params.gain).toBeCloseTo(0.88, 4);
    expect(connB.params.insertTap).toBe('post-fx1');

    eng.dispose();
  });

  it('12. Verificación transversal CATE 144 / CATSAM 244: reordenamiento en FX Bus A y Master L/R, compresores simple/studio y aislamiento de arquitectura', () => {
    const sr = 48000;
    const cassette = makeSineCassette(sr, [110, 440, 0, 0]);
    const totalSamples = 12000;

    for (const hwConfig of [TEAC_144_HARDWARE_CONFIG, TASCAM_244_HARDWARE_CONFIG]) {
      const caps = hwConfig.identity.machineId === 'teac-144' ? TEAC_144_CAPABILITIES : TASCAM_244_CAPABILITIES;

      // 12a. Reordenar cadena compartida en FX Bus A (fx-bus-1) y cadena Master L/R (master:master-bus) cambia la salida en ambas máquinas
      const renderOrderTest = (mode: 'order-a' | 'order-b') => {
        const tr = new TransportEngine(getCassettePhysicalLengthMeters('C-60'));
        const kernel = new Tascam244DspKernel(sr, cassette, tr, hwConfig);
        kernel.setChannelState(0, makeChannel(1, { fader: 0.72, pan: 0 }), true);

        const cfg = createDefaultUniversalRoutingConfig(caps);
        cfg.processorSlots.push(
          {
            id: 'fxa-bus-dist',
            label: 'Bus Dist',
            processorType: 'analog-distortion',
            bypassed: false,
            params: { drive: 12, toneHz: 3200, outputDb: 0, mix: 1 },
          },
          {
            id: 'fxa-bus-hpf',
            label: 'Bus HPF',
            processorType: 'hpf-80hz',
            bypassed: false,
            params: { cutoffHz: 280, mix: 1 },
          },
          {
            id: 'mst-comp-simple',
            label: 'Simple Comp',
            processorType: 'simple-compressor',
            bypassed: false,
            params: { ...getDefaultParamsForRoute('simple-compressor', 'insert'), amount: 0.75, mix: 1 },
          },
          {
            id: 'mst-comp-studio',
            label: 'Studio Comp',
            processorType: 'studio-compressor',
            bypassed: false,
            params: { ...getDefaultParamsForRoute('studio-compressor', 'insert'), thresholdDb: -24, ratio: 6, mix: 1 },
          }
        );

        const fxBus1 = cfg.buses.find((b) => b.id === 'fx-bus-1')!;
        fxBus1.insertSlotIds =
          mode === 'order-a' ? ['fxa-bus-dist', 'fxa-bus-hpf'] : ['fxa-bus-hpf', 'fxa-bus-dist'];

        cfg.returns.find((r) => r.id === 'return-1')!.volume = 0.85;
        cfg.connections.push({
          id: 'cross-fxa-send',
          type: 'send',
          sourceNodeId: 'ch-1',
          destinationNodeId: 'fx-bus-1',
          signalType: 'aux-feed',
          channelFormat: 'stereo',
          conversionMode: 'mono-to-stereo-pan',
          enabled: true,
          virtualExternal: true,
          params: { gain: 0.85, pan: 0, preFader: true, insertTap: 'pre-insert' },
        });

        const masterConn = cfg.connections.find(
          (c) => c.sourceNodeId === 'master:master-bus'
        )!;
        masterConn.processorSlotIds =
          mode === 'order-a' ? ['mst-comp-simple', 'mst-comp-studio'] : ['mst-comp-studio', 'mst-comp-simple'];

        kernel.setUniversalRoutingConfig(cfg, true);
        tr.pressPlay();
        return renderKernelOffline({ kernel, totalSamples, blockSize: 256 });
      };

      const outA = renderOrderTest('order-a');
      const outB = renderOrderTest('order-b');
      let maxDiff = 0;
      for (let i = 4000; i < totalSamples; i++) {
        maxDiff = Math.max(maxDiff, Math.abs(outA.left[i] - outB.left[i]));
      }
      expect(rmsSlice(outA.left, 4000, totalSamples)).toBeGreaterThan(0.01);
      expect(maxDiff).toBeGreaterThan(0.005);
    }

    // 12b. Cambiar entre CATE 144 y CATSAM 244 con FX activos mantiene estrictamente separadas sus arquitecturas y NR/EQ
    const eng = new AudioEngine(undefined, { machineId: 'teac-144' });
    const r144 = structuredClone(eng.getSnapshot().universalRouting);
    r144.processorSlots.find((s) => s.id === 'slot-fx1-reverb')!.processorType = 'yamaha-spx90';
    r144.processorSlots.find((s) => s.id === 'slot-fx1-reverb')!.bypassed = false;
    eng.updateUniversalRouting(r144);
    expect(eng.getSnapshot().hardwareConfig.noiseReduction.system).toBe('dolby-b');
    expect(eng.getSnapshot().hardwareConfig.equalizer.topology).toBe('two-band-shelving');

    eng.selectMachine('tascam-244');
    const snap244 = eng.getSnapshot();
    expect(snap244.hardwareConfig.noiseReduction.system).toBe('dbx-type-ii');
    expect(snap244.hardwareConfig.equalizer.topology).toBe('two-band-parametric');
    // CATSAM conserva su slot-fx1-reverb por defecto sin heredar la asignación temporal del workspace CATE
    expect(snap244.universalRouting.processorSlots.find((s) => s.id === 'slot-fx1-reverb')!.processorType).toBe('bypass');

    eng.selectMachine('teac-144');
    const back144 = eng.getSnapshot();
    expect(back144.hardwareConfig.noiseReduction.system).toBe('dolby-b');
    expect(back144.universalRouting.processorSlots.find((s) => s.id === 'slot-fx1-reverb')!.processorType).toBe('yamaha-spx90');

    eng.dispose();
  }, 15000);

  it('13. Sincroniza cadenas multi-slot en FX A/B, inserts de canal (>1 IN / >2 Post-EQ / tape) entre MasterCuePanel244, UniversalFxDock y ChannelStrip244', () => {
    const routing = createDefaultUniversalRoutingConfig(TASCAM_244_CAPABILITIES);
    // FX A con 2 slots: slot 0 en bypass, slot 1 activo
    const fxA0 = routing.processorSlots.find((s) => s.id === 'slot-fx1-reverb')!;
    fxA0.processorType = 'boss-ch1-super-chorus';
    fxA0.bypassed = true;
    routing.processorSlots.push({
      id: 'slot-fx1-extra-2',
      label: 'Yamaha SPX90 Rack (1985)',
      processorType: 'yamaha-spx90',
      bypassed: false,
      params: getDefaultParamsForRoute('yamaha-spx90', 'parallel-fx'),
    });
    const fxBus1 = routing.buses.find((b) => b.id === 'fx-bus-1')!;
    fxBus1.insertSlotIds = ['slot-fx1-reverb', 'slot-fx1-extra-2'];

    // FX B con 2 slots activos y chainBypassed = true
    const fxB0 = routing.processorSlots.find((s) => s.id === 'slot-fx2-delay')!;
    fxB0.processorType = 'line6-dl4';
    fxB0.bypassed = false;
    routing.processorSlots.push({
      id: 'slot-fx2-extra-2',
      label: 'Spring Reverb',
      processorType: 'spring-reverb',
      bypassed: false,
      params: getDefaultParamsForRoute('spring-reverb', 'parallel-fx'),
    });
    const fxBus2 = routing.buses.find((b) => b.id === 'fx-bus-2')!;
    fxBus2.insertSlotIds = ['slot-fx2-delay', 'slot-fx2-extra-2'];
    fxBus2.chainBypassed = true;

    // MasterCuePanel244 debe detectar slot 1 activo en FX A (+1 badge y select en yamaha-spx90) y respetar chainBypassed en FX B
    const masterHtml = renderToStaticMarkup(
      React.createElement(MasterCuePanel244, {
        monitoringMode: 'remix',
        masterFader: 0.7,
        auxReturnGain: 0,
        auxLoopback: false,
        phonesLevel: 0.5,
        masterFxA: fxA0,
        masterFxB: fxB0,
        masterFxASlots: [fxA0, routing.processorSlots.find((s) => s.id === 'slot-fx1-extra-2')!],
        masterFxBSlots: [fxB0, routing.processorSlots.find((s) => s.id === 'slot-fx2-extra-2')!],
        masterFxABusChainBypassed: false,
        masterFxBBusChainBypassed: true,
        masterFxAReturn: routing.returns.find((r) => r.id === 'return-1')!,
        masterFxBReturn: routing.returns.find((r) => r.id === 'return-2')!,
        onChangeMasterFxProcessor: vi.fn(),
        onToggleMasterFxBypass: vi.fn(),
        onEditMasterFx: vi.fn(),
        onUpdateMasterFxReturn: vi.fn(),
        onChangeMonitoringMode: vi.fn(),
        onChangeMasterFader: vi.fn(),
        onChangeAuxReturnGain: vi.fn(),
        onToggleAuxLoopback: vi.fn(),
        onChangePhonesLevel: vi.fn(),
      })
    );
    expect(masterHtml).toContain('data-testid="master-fxa-chain-badge"');
    expect(masterHtml).toContain('+1');
    expect(masterHtml).toContain('data-testid="master-fxa-select" data-bypass="false"');
    expect(masterHtml).toContain('data-testid="master-fxb-select" data-bypass="true"');

    // Canal 1 con 2 inserts IN y 3 inserts POST EQ -> Dock y ChannelStrip deben mostrar todos y coincidir en el conteo
    routing.processorSlots.find((s) => s.id === 'slot-ch1-access')!.processorType = 'tape-saturator';
    routing.processorSlots.find((s) => s.id === 'slot-ch1-posteq-1')!.processorType = 'opto-compressor';
    routing.processorSlots.find((s) => s.id === 'slot-ch1-posteq-2')!.processorType = 'hpf-80hz';
    const extraInSlot = {
      id: 'slot-ch1-access-2',
      label: 'BOSS SD-1',
      processorType: 'boss-sd1' as const,
      bypassed: false,
      params: getDefaultParamsForRoute('boss-sd1', 'insert'),
    };
    const extraPostEq3Slot = {
      id: 'slot-ch1-posteq-3',
      label: 'BBD Delay',
      processorType: 'bbd-delay' as const,
      bypassed: false,
      params: getDefaultParamsForRoute('bbd-delay', 'insert'),
    };
    routing.processorSlots.push(extraInSlot, extraPostEq3Slot);
    routing.connections
      .find((c) => c.type === 'insert' && c.sourceNodeId === 'ch-1:post-preamp')!
      .processorSlotIds = ['slot-ch1-access', 'slot-ch1-access-2'];
    routing.connections
      .find((c) => c.type === 'insert' && c.sourceNodeId === 'ch-1:post-eq')!
      .processorSlotIds = ['slot-ch1-posteq-1', 'slot-ch1-posteq-2', 'slot-ch1-posteq-3'];

    const dockHtml = renderToStaticMarkup(
      React.createElement(UniversalFxDock, {
        routing,
        machineProfile: TASCAM_244_CAPABILITIES,
        selectedTarget: 'inserts',
        defaultExpanded: true,
        onSelectTarget: vi.fn(),
        onChangeRouting: vi.fn(),
        onUpdateSlotParams: vi.fn(),
        onUpdateConnectionParams: vi.fn(),
        onUpdateReturnState: vi.fn(),
        onEditSlot: vi.fn(),
        onOpenAdvancedMatrix: vi.fn(),
      })
    );
    expect(dockHtml).toContain('Inserts Mono (5)');
    expect(dockHtml).toContain('data-testid="rack-ch1-input-2-select"');
    expect(dockHtml).toContain('data-testid="rack-ch1-posteq3-select"');
    expect(dockHtml).toContain('Yamaha SPX90 Rack (1985)');
    expect(dockHtml).toContain('data-testid="rack-fxb-chip-label"');

    const sess = createInitialSessionForMachine({
      id: 'sync-test',
      cassetteId: 'cas-sync',
      machineId: 'tascam-244',
    });
    const stripHtml = renderToStaticMarkup(
      React.createElement(ChannelStrip244, {
        channelIndex: 0,
        state: sess.mixer.channels[0],
        allChannels: sess.mixer.channels,
        recordingMode: sess.recordingMode,
        availablePhysicalInputs: 2,
        inputMeter: createIdleStageMeterTelemetry(),
        accessInsert: 'tape-saturator',
        inputInsertSlot: routing.processorSlots.find((s) => s.id === 'slot-ch1-access')!,
        insertSlots: [
          routing.processorSlots.find((s) => s.id === 'slot-ch1-access')!,
          extraInSlot,
        ],
        postEqInsertSlots: [
          routing.processorSlots.find((s) => s.id === 'slot-ch1-posteq-1')!,
          routing.processorSlots.find((s) => s.id === 'slot-ch1-posteq-2')!,
          extraPostEq3Slot,
        ],
        overloadLedLit: false,
        isArmedForRec: false,
        isActivelyRecording: false,
        hasRecordedAudio: false,
        hardwareConfig: TASCAM_244_HARDWARE_CONFIG,
        activeFxCount: 5,
        onOpenChannelFx: vi.fn(),
        onSelectChannelSlotProcessor: vi.fn(),
        onSwapPostEqInserts: vi.fn(),
        onToggleInsertBypass: vi.fn(),
        onEditInsertSlot: vi.fn(),
        onFxSendChange: vi.fn(),
        onChange: vi.fn(),
        onAccessInsertChange: vi.fn(),
        onImportAudioFile: vi.fn(),
      })
    );
    expect(stripHtml).toContain('data-testid="channel-1-insert-edit-1"');
    expect(stripHtml).toContain('data-testid="channel-1-posteq-3-select"');
    expect(stripHtml).toContain('FX (5)');
  });

  it('14. Envíos FX A/B post-fader en las 3 tomas y 3 slots estéreo/mastering en Master para CATE 144 y CATSAM 244', () => {
    const sr = 48000;
    const cassette = makeSineCassette(sr, [100, 0, 0, 0]);
    const totalSamples = 12000;

    for (const hwConfig of [TEAC_144_HARDWARE_CONFIG, TASCAM_244_HARDWARE_CONFIG]) {
      const is144 = hwConfig.identity.machineId === 'teac-144';
      const caps = is144 ? TEAC_144_CAPABILITIES : TASCAM_244_CAPABILITIES;

      // 14a. Configuración por defecto incluye 3 slots en Master L/R y normalización conserva/rellena 3 slots
      const defCfg = createDefaultUniversalRoutingConfig(caps);
      const defMasterConn = defCfg.connections.find(
        (c) => c.type === 'insert' && c.sourceNodeId === 'master:master-bus'
      )!;
      expect(defMasterConn.processorSlotIds).toEqual([
        'slot-master-eq',
        'slot-master-sat',
        'slot-master-3',
      ]);
      expect(defCfg.processorSlots.find((s) => s.id === 'slot-master-3')?.processorType).toBe(
        'bypass'
      );

      // Sesión heredada con solo 2 slots Master se normaliza automáticamente a 3 slots
      const legacySession = createInitialSessionForMachine({
        id: `legacy-${hwConfig.identity.machineId}`,
        cassetteId: `cas-${hwConfig.identity.machineId}`,
        machineId: hwConfig.identity.machineId,
      });
      const legacyMasterConn = legacySession.universalRouting!.connections.find(
        (c) => c.type === 'insert' && c.sourceNodeId === 'master:master-bus'
      )!;
      legacyMasterConn.processorSlotIds = ['slot-master-eq', 'slot-master-sat'];
      legacySession.universalRouting!.processorSlots =
        legacySession.universalRouting!.processorSlots.filter((s) => s.id !== 'slot-master-3');
      const normalized = normalizeLoadedSession(legacySession);
      const normMasterConn = normalized.universalRouting!.connections.find(
        (c) => c.type === 'insert' && c.sourceNodeId === 'master:master-bus'
      )!;
      expect(normMasterConn.processorSlotIds?.length).toBe(3);
      expect(normMasterConn.processorSlotIds?.[2]).toBe('slot-master-3');

      // 14b. FX A y FX B post-fader en las 3 tomas (pre-insert, post-fx1, post-fx2):
      // fader = 0 silencia ambos envíos; fader = 0.8 envía señal y post-fx1 incluye POST EQ 1 pero excluye POST EQ 2
      const renderPostFaderSend = (opts: {
        fader: number;
        tap: 'pre-insert' | 'post-fx1' | 'post-fx2';
        busId: 'fx-bus-1' | 'fx-bus-2';
      }) => {
        const tr = new TransportEngine(getCassettePhysicalLengthMeters('C-60'));
        const kernel = new Tascam244DspKernel(sr, cassette, tr, hwConfig);
        kernel.setMonitoringMode('aux');
        kernel.setChannelState(
          0,
          makeChannel(1, { fader: opts.fader, pan: 0, busLAssign: 'off', busRAssign: 'off' }),
          true
        );

        const cfg = createDefaultUniversalRoutingConfig(caps);
        // POST EQ 1 = HPF 80Hz ajustado alto (280Hz) que atenúa fuertemente los 100Hz de entrada
        const postEq1 = cfg.processorSlots.find((s) => s.id === 'slot-ch1-posteq-1')!;
        postEq1.processorType = 'hpf-80hz';
        postEq1.bypassed = false;
        postEq1.params = { cutoffHz: 280, mix: 1 };

        // POST EQ 2 = EQ +12dB a 100Hz que levanta linealmente la señal tras POST EQ 1 sin recorte
        const postEq2 = cfg.processorSlots.find((s) => s.id === 'slot-ch1-posteq-2')!;
        postEq2.processorType = 'parametric-bus-eq';
        postEq2.bypassed = false;
        postEq2.params = { lowFreqHz: 100, lowGainDb: 12, highFreqHz: 5000, highGainDb: 0, mix: 1 };

        // EQ plano (mix=1) en FX A y FX B para medir transferencia limpia del bus paralelo
        const fxA = cfg.processorSlots.find((s) => s.id === 'slot-fx1-reverb')!;
        fxA.processorType = 'parametric-bus-eq';
        fxA.bypassed = false;
        fxA.params = { lowFreqHz: 100, lowGainDb: 0, highFreqHz: 5000, highGainDb: 0, mix: 1 };

        const fxB = cfg.processorSlots.find((s) => s.id === 'slot-fx2-delay')!;
        fxB.processorType = 'parametric-bus-eq';
        fxB.bypassed = false;
        fxB.params = { lowFreqHz: 100, lowGainDb: 0, highFreqHz: 5000, highGainDb: 0, mix: 1 };

        cfg.returns.find((r) => r.id === 'return-1')!.volume = opts.busId === 'fx-bus-1' ? 1.0 : 0.0;
        cfg.returns.find((r) => r.id === 'return-2')!.volume = opts.busId === 'fx-bus-2' ? 1.0 : 0.0;
        cfg.connections.push({
          id: `pf-send-${opts.busId}-${opts.tap}`,
          type: 'send',
          sourceNodeId: 'ch-1',
          destinationNodeId: opts.busId,
          signalType: 'aux-feed',
          channelFormat: 'stereo',
          conversionMode: 'mono-to-stereo-pan',
          enabled: true,
          virtualExternal: true,
          params: { gain: 0.9, pan: 0, preFader: false, insertTap: opts.tap },
        });

        kernel.setUniversalRoutingConfig(cfg, true);
        tr.pressPlay();
        return renderKernelOffline({ kernel, totalSamples, blockSize: 256 });
      };

      for (const busId of ['fx-bus-1', 'fx-bus-2'] as const) {
        const silentPre = renderPostFaderSend({ fader: 0, tap: 'pre-insert', busId });
        const silentFx1 = renderPostFaderSend({ fader: 0, tap: 'post-fx1', busId });
        const silentFx2 = renderPostFaderSend({ fader: 0, tap: 'post-fx2', busId });
        expect(rmsSlice(silentPre.left, 2000, totalSamples)).toBeLessThan(0.0005);
        expect(rmsSlice(silentFx1.left, 2000, totalSamples)).toBeLessThan(0.0005);
        expect(rmsSlice(silentFx2.left, 2000, totalSamples)).toBeLessThan(0.0005);

        const openPre = renderPostFaderSend({ fader: 0.8, tap: 'pre-insert', busId });
        const openFx1 = renderPostFaderSend({ fader: 0.8, tap: 'post-fx1', busId });
        const openFx2 = renderPostFaderSend({ fader: 0.8, tap: 'post-fx2', busId });
        const rmsPre = rmsSlice(openPre.left, 2000, totalSamples);
        const rmsFx1 = rmsSlice(openFx1.left, 2000, totalSamples);
        const rmsFx2 = rmsSlice(openFx2.left, 2000, totalSamples);

        expect(rmsPre).toBeGreaterThan(0.02);
        // post-fx1 incluye HPF 280Hz (atenúa 100Hz), pero excluye el boost +12dB de post-fx2
        expect(rmsFx1).toBeLessThan(rmsPre * 0.45);
        expect(rmsFx2).toBeGreaterThan(rmsFx1 * 1.5);
      }

      // 14c. El 3er slot estéreo/mastering en Master L/R procesa audio real en serie en ambas máquinas
      const renderMasterSlot3 = (enableSlot3: boolean) => {
        const tr = new TransportEngine(getCassettePhysicalLengthMeters('C-60'));
        const kernel = new Tascam244DspKernel(sr, cassette, tr, hwConfig);
        kernel.setChannelState(
          0,
          makeChannel(1, { fader: 0.8, pan: 0, busLAssign: 1, busRAssign: 2 }),
          true
        );
        const cfg = createDefaultUniversalRoutingConfig(caps);
        const slot3 = cfg.processorSlots.find((s) => s.id === 'slot-master-3')!;
        if (enableSlot3) {
          slot3.processorType = 'studio-compressor';
          slot3.bypassed = false;
          slot3.params = {
            ...getDefaultParamsForRoute('studio-compressor', 'insert'),
            thresholdDb: -24,
            ratio: 4,
            makeupDb: 6,
            mix: 1,
          };
        }
        kernel.setUniversalRoutingConfig(cfg, true);
        tr.pressPlay();
        return renderKernelOffline({ kernel, totalSamples, blockSize: 256 });
      };
      const baseMaster = renderMasterSlot3(false);
      const compMaster = renderMasterSlot3(true);
      const baseMasterRms = rmsSlice(baseMaster.left, 3000, totalSamples);
      const compMasterRms = rmsSlice(compMaster.left, 3000, totalSamples);
      expect(baseMasterRms).toBeGreaterThan(0.1);
      expect(compMasterRms).toBeGreaterThan(0.01);
      expect(compMasterRms).toBeLessThan(baseMasterRms * 0.5);

      // 14d. MasterCuePanel244 y UniversalFxDock (Master L/R) muestran los 3 slots estéreo/mastering
      const panelHtml = renderToStaticMarkup(
        React.createElement(MasterCuePanel244, {
          monitoringMode: 'remix',
          masterFader: 0.7,
          auxReturnGain: 0,
          auxLoopback: false,
          phonesLevel: 0.5,
          masterInsertSlots: defMasterConn.processorSlotIds!.map(
            (sid) => defCfg.processorSlots.find((s) => s.id === sid)!
          ),
          masterInsertChainBypassed: false,
          onSelectMasterInsertProcessor: vi.fn(),
          onToggleMasterInsertBypass: vi.fn(),
          onEditMasterInsertSlot: vi.fn(),
          onToggleMasterChainBypass: vi.fn(),
          onChangeMonitoringMode: vi.fn(),
          onChangeMasterFader: vi.fn(),
          onChangeAuxReturnGain: vi.fn(),
          onToggleAuxLoopback: vi.fn(),
          onChangePhonesLevel: vi.fn(),
        })
      );
      expect(panelHtml).toContain('data-testid="master-slot-0-select"');
      expect(panelHtml).toContain('data-testid="master-slot-1-select"');
      expect(panelHtml).toContain('data-testid="master-slot-2-select"');
      expect(panelHtml).toContain('data-testid="master-chain-bypass-btn"');

      const dockMasterHtml = renderToStaticMarkup(
        React.createElement(UniversalFxDock, {
          routing: defCfg,
          machineProfile: caps,
          selectedTarget: 'master',
          defaultExpanded: true,
          onSelectTarget: vi.fn(),
          onChangeRouting: vi.fn(),
          onUpdateSlotParams: vi.fn(),
          onUpdateConnectionParams: vi.fn(),
          onUpdateReturnState: vi.fn(),
          onEditSlot: vi.fn(),
          onOpenAdvancedMatrix: vi.fn(),
        })
      );
      expect(dockMasterHtml).toContain('3 SLOTS');
      expect(dockMasterHtml).toContain('data-testid="rack-master-slot-0-select"');
      expect(dockMasterHtml).toContain('data-testid="rack-master-slot-1-select"');
      expect(dockMasterHtml).toContain('data-testid="rack-master-slot-2-select"');
    }

    // 14e. Cambio entre CATE 144 y CATSAM 244 aísla los 3 slots Master por máquina
    const eng = new AudioEngine(undefined, { machineId: 'teac-144' });
    const r144 = structuredClone(eng.getSnapshot().universalRouting);
    const s3_144 = r144.processorSlots.find((s) => s.id === 'slot-master-3')!;
    s3_144.processorType = 'brickwall-limiter';
    s3_144.bypassed = false;
    s3_144.params = getDefaultParamsForRoute('brickwall-limiter', 'insert');
    eng.updateUniversalRouting(r144);

    eng.selectMachine('tascam-244');
    const snap244 = eng.getSnapshot();
    const s3_244 = snap244.universalRouting.processorSlots.find((s) => s.id === 'slot-master-3')!;
    expect(s3_244.processorType).toBe('bypass');
    expect(
      snap244.universalRouting.connections.find((c) => c.sourceNodeId === 'master:master-bus')
        ?.processorSlotIds
    ).toEqual(['slot-master-eq', 'slot-master-sat', 'slot-master-3']);

    eng.selectMachine('teac-144');
    expect(
      eng.getSnapshot().universalRouting.processorSlots.find((s) => s.id === 'slot-master-3')
        ?.processorType
    ).toBe('brickwall-limiter');
    eng.dispose();
  }, 15000);
});
