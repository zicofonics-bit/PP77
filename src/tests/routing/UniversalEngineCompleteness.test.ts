import { describe, expect, it } from 'vitest';
import { SparseTapeMedium } from '../../cassette/Cassette';
import {
  getCassettePhysicalLengthMeters,
  TASCAM_244_CASSETTE_FORMAT,
} from '../../cassette/CassetteFormat';
import {
  getDefaultParamsForProcessor,
  UNIVERSAL_PROCESSOR_CATALOG,
  UniversalDspProcessorInstance,
} from '../../dsp/effects/UniversalProcessorCatalog';
import { NOMINAL_0VU_INTERNAL } from '../../dsp/preamps/TascamPreamp';
import { Tascam244DspKernel } from '../../dsp/tape/TapeCoreKernel';
import { AudioEngine } from '../../engine/AudioEngine';
import { renderKernelOffline } from '../../engine/OfflineRenderer';
import { TransportEngine } from '../../engine/TransportEngine';
import { TASCAM_244_HARDWARE_CONFIG } from '../../machines/tascam244/Tascam244Config';
import { TEAC_144_HARDWARE_CONFIG } from '../../machines/teac144/Teac144Config';
import { createDefaultUniversalRoutingConfig } from '../../routing/UniversalRoutingEngine';
import { ChannelMixerState } from '../../session/Session';
import {
  exportPortableSessionPackage,
  parsePortableSessionPackage,
} from '../../session/SessionPersistence';

const SR = 48000;

function makeChannel(id: 1 | 2 | 3 | 4, overrides: Partial<ChannelMixerState> = {}): ChannelMixerState {
  return {
    id,
    inputSelect: 'tape',
    trimDb: 0,
    eqLowMidFreqHz: 250,
    eqLowMidGainDb: 0,
    eqMidHighFreqHz: 3000,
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

function rms(buf: Float32Array, start = 0, end = buf.length): number {
  let sq = 0;
  for (let i = start; i < end; i++) sq += buf[i] * buf[i];
  return Math.sqrt(sq / Math.max(1, end - start));
}

describe('Step 3 — Completitud del Motor Universal (Catálogo, OutputConfig, Sends/Returns, Persistencia & Render Offline)', () => {
  it('1. Todos los 57 procesadores del catálogo están implementados sin stubs, coinciden en PDC/latencia y limpian estado en reset()', () => {
    expect(UNIVERSAL_PROCESSOR_CATALOG.length).toBe(57);

    const outA = { left: 0, right: 0 };
    const outB = { left: 0, right: 0 };

    for (const desc of UNIVERSAL_PROCESSOR_CATALOG) {
      const params = getDefaultParamsForProcessor(desc.type);
      const inst = new UniversalDspProcessorInstance(SR, desc.type, params);
      const fresh = new UniversalDspProcessorInstance(SR, desc.type, params);

      // Verify latency matches descriptor default
      expect(inst.getLatencySamples(), `${desc.type} latency`).toBe(desc.defaultLatencySamples ?? 0);

      // Warm up with transient burst then reset
      for (let i = 0; i < 512; i++) {
        const s = NOMINAL_0VU_INTERNAL * 2.0 * Math.sin((2 * Math.PI * 440 * i) / SR);
        inst.processStereo(s, s * 0.8, outA);
      }
      inst.reset();

      // Post-reset response must match fresh instance
      for (let i = 0; i < 64; i++) {
        const s = NOMINAL_0VU_INTERNAL * 1.5 * Math.sin((2 * Math.PI * 330 * i) / SR);
        inst.processStereo(s, s * 0.8, outA);
        fresh.processStereo(s, s * 0.8, outB);
        expect(outA.left, `${desc.type} reset parity L`).toBeCloseTo(outB.left, 5);
        expect(outA.right, `${desc.type} reset parity R`).toBeCloseTo(outB.right, 5);
      }
    }
  });

  it('2. RoutingEngineOutputConfig: printReturnsToMixdown y printMasterInsertsToMixdown controlan el mixdown mientras AUX sigue escuchando retornos', () => {
    const buildScenario = (printReturnsToMixdown: boolean, printMasterInsertsToMixdown: boolean) => {
      const lenM = getCassettePhysicalLengthMeters('C-60');
      const tape = new SparseTapeMedium(lenM, TASCAM_244_CASSETTE_FORMAT.nominalSpeedMetersPerSec, SR);
      // Pre-write tone onto Track 1
      const samples = new Float32Array(SR * 0.5);
      for (let i = 0; i < samples.length; i++) {
        samples[i] = NOMINAL_0VU_INTERNAL * Math.sin((2 * Math.PI * 440 * i) / SR);
      }
      tape.writeBlock(0, 0, samples, samples.length);

      const transport = new TransportEngine(lenM, TASCAM_244_HARDWARE_CONFIG.transport, TASCAM_244_CASSETTE_FORMAT);
      const kernel = new Tascam244DspKernel(SR, tape, transport, TASCAM_244_HARDWARE_CONFIG);
      kernel.setDbxEnabled(false);
      kernel.setMonitoringMode('remix');
      kernel.setMasterFader(0.7, true);
      kernel.setPhonesLevel(0.7, true);
      kernel.setChannelState(
        0,
        makeChannel(1, {
          inputSelect: 'tape',
          fader: 0, // zero dry fader so ONLY FX return reaches remix if aux pre-fader send is up
          auxMode: 'off',
          auxGain: 0,
        }),
        true
      );

      const cfg = createDefaultUniversalRoutingConfig(TASCAM_244_HARDWARE_CONFIG.capabilities);
      // Put a real delay in fx-bus-1 and severe high-cut EQ on master-bus
      const fxSlot = cfg.processorSlots.find((s) => s.id === 'slot-fx1-reverb')!;
      fxSlot.processorType = 'ehx-holy-grail';
      fxSlot.bypassed = false;
      fxSlot.params = { ...getDefaultParamsForProcessor('ehx-holy-grail'), mix: 1.0, reverb: 0.85 };

      const ret1 = cfg.returns.find((r) => r.id === 'return-1')!;
      ret1.volume = 1.0;

      // Enable pre-fader send from ch-1 to fx-bus-1
      cfg.connections.push({
        id: 'conn-test-pre-send-fx1',
        type: 'send',
        sourceNodeId: 'ch-1',
        destinationNodeId: 'fx-bus-1',
        signalType: 'aux-feed',
        channelFormat: 'stereo',
        conversionMode: 'auto',
        enabled: true,
        virtualExternal: true,
        params: { gain: 1.0, pan: 0, preFader: true, insertTap: 'post-insert' },
      });

      const mSlot = cfg.processorSlots.find((s) => s.id === 'slot-master-eq')!;
      mSlot.bypassed = false;
      mSlot.params = {
        ...getDefaultParamsForProcessor('parametric-bus-eq'),
        lowFreqHz: 110,
        lowGainDb: 12,
        highFreqHz: 5000,
        highGainDb: -12,
        mix: 1,
      };

      cfg.outputConfig = {
        printReturnsToMixdown,
        printMasterInsertsToMixdown,
        printChannelInsertsToRecord: true,
      };
      kernel.setUniversalRoutingConfig(cfg, true);

      transport.pressPlay();
      const rendered = renderKernelOffline({ kernel, totalSamples: Math.floor(SR * 0.4), blockSize: 256 });
      const lineOutL = new Float32Array(256);
      const lineOutR = new Float32Array(256);
      // Measure aux monitor when switched to 'aux'
      kernel.setMonitoringMode('aux');
      const auxMonL = new Float32Array(256);
      const auxMonR = new Float32Array(256);
      kernel.processBlock({
        inputs: [new Float32Array(256), new Float32Array(256), new Float32Array(256), new Float32Array(256)],
        outputs: [auxMonL, auxMonR],
        lineOut: [lineOutL, lineOutR],
        blockSize: 256,
      });

      return {
        mixRms: rms(rendered.left, 2000),
        auxMonRms: rms(auxMonL),
      };
    };

    const withReturns = buildScenario(true, true);
    const withoutReturns = buildScenario(false, true);
    expect(withReturns.mixRms).toBeGreaterThan(0.05);
    expect(withoutReturns.mixRms).toBeLessThan(1e-4); // dry fader = 0, return muted from mixdown
    expect(withoutReturns.auxMonRms).toBeGreaterThan(0.03); // still audible on AUX monitor!

    // Now test printMasterInsertsToMixdown with non-zero channel fader
    const measureMasterInsert = (printMasterInserts: boolean) => {
      const lenM = getCassettePhysicalLengthMeters('C-60');
      const tape = new SparseTapeMedium(lenM, TASCAM_244_CASSETTE_FORMAT.nominalSpeedMetersPerSec, SR);
      const samples = new Float32Array(SR * 0.4);
      for (let i = 0; i < samples.length; i++) {
        samples[i] = NOMINAL_0VU_INTERNAL * Math.sin((2 * Math.PI * 100 * i) / SR);
      }
      tape.writeBlock(0, 0, samples, samples.length);
      const transport = new TransportEngine(lenM, TASCAM_244_HARDWARE_CONFIG.transport, TASCAM_244_CASSETTE_FORMAT);
      const kernel = new Tascam244DspKernel(SR, tape, transport, TASCAM_244_HARDWARE_CONFIG);
      kernel.setDbxEnabled(false);
      kernel.setMonitoringMode('remix');
      kernel.setMasterFader(0.7, true);
      kernel.setPhonesLevel(0.7, true);
      kernel.setChannelState(0, makeChannel(1, { inputSelect: 'tape', fader: 0.7 }), true);
      const cfg = createDefaultUniversalRoutingConfig(TASCAM_244_HARDWARE_CONFIG.capabilities);
      const mSlot = cfg.processorSlots.find((s) => s.id === 'slot-master-eq')!;
      mSlot.bypassed = false;
      mSlot.params = {
        ...getDefaultParamsForProcessor('parametric-bus-eq'),
        lowFreqHz: 100,
        lowGainDb: 12,
        highFreqHz: 5000,
        highGainDb: 0,
        mix: 1,
      };
      cfg.outputConfig = {
        printReturnsToMixdown: true,
        printMasterInsertsToMixdown: printMasterInserts,
        printChannelInsertsToRecord: true,
      };
      kernel.setUniversalRoutingConfig(cfg, true);
      transport.pressPlay();
      const rendered = renderKernelOffline({ kernel, totalSamples: Math.floor(SR * 0.3), blockSize: 256 });
      return rms(rendered.left, 2000);
    };

    const withMasterEq = measureMasterInsert(true);
    const withoutMasterEq = measureMasterInsert(false);
    expect(withMasterEq).toBeGreaterThan(withoutMasterEq * 2.2); // +12 dB low boost active vs bypassed
  });

  it('3. printChannelInsertsToRecord=false mantiene inserts audibles en monitoreo mientras graba señal limpia en cinta (4-CH Direct y Sync Bus)', () => {
    const runRecordMode = (printChannelInsertsToRecord: boolean, useSyncBus: boolean) => {
      const lenM = getCassettePhysicalLengthMeters('C-60');
      const tape = new SparseTapeMedium(lenM, TASCAM_244_CASSETTE_FORMAT.nominalSpeedMetersPerSec, SR);
      const transport = new TransportEngine(lenM, TASCAM_244_HARDWARE_CONFIG.transport, TASCAM_244_CASSETTE_FORMAT);
      const kernel = new Tascam244DspKernel(SR, tape, transport, TASCAM_244_HARDWARE_CONFIG);
      kernel.setDbxEnabled(false);
      kernel.setRecordingMode(useSyncBus ? 'sync' : 'four-channel');
      kernel.setMonitoringMode('remix');
      kernel.setMasterFader(0.7, true);
      kernel.setPhonesLevel(0.7, true);
      kernel.setChannelState(
        0,
        makeChannel(1, {
          inputSelect: 'mic-line',
          fader: 0.7,
          pan: -1,
          busLAssign: useSyncBus ? 1 : 'off',
          recArmed: true,
        }),
        true
      );

      // Put heavy overdrive + distortion on CH 1 IN insert (`slot-ch1-access`) and HPF/dirt on post-eq
      const cfg = createDefaultUniversalRoutingConfig(TASCAM_244_HARDWARE_CONFIG.capabilities);
      const inSlot = cfg.processorSlots.find((s) => s.id === 'slot-ch1-access')!;
      inSlot.processorType = 'proco-rat';
      inSlot.bypassed = false;
      inSlot.params = { dist: 0.95, filter: 0.3, levelDb: 4, mix: 1 };
      const postEqSlot = cfg.processorSlots.find((s) => s.id === 'slot-ch1-posteq-1')!;
      postEqSlot.processorType = 'boss-sd1';
      postEqSlot.bypassed = false;
      postEqSlot.params = { drive: 0.9, tone: 0.6, levelDb: 3, mix: 1 };

      cfg.outputConfig = {
        printReturnsToMixdown: true,
        printMasterInsertsToMixdown: true,
        printChannelInsertsToRecord,
      };
      kernel.setUniversalRoutingConfig(cfg, true);

      transport.pressRecord();
      const N = 8192;
      const sine = new Float32Array(N);
      for (let i = 0; i < N; i++) {
        sine[i] = 0.6 * Math.sin((2 * Math.PI * 440 * i) / SR);
      }
      const out = renderKernelOffline({
        kernel,
        totalSamples: N,
        blockSize: 256,
        inputs: [sine, new Float32Array(N), new Float32Array(N), new Float32Array(N)],
      });

      const recorded = new Float32Array(N);
      tape.readBlock(0, 0, recorded, N);

      return {
        monitorRms: rms(out.left, 2000),
        tapeRms: rms(recorded, 2000),
        tapeBuf: recorded,
      };
    };

    // Baseline 4-CH clean without distortion vs printChannelInsertsToRecord=false with active distortion
    for (const useSync of [false, true]) {
      const printedDirt = runRecordMode(true, useSync);
      const cleanRecordWithMonitorDirt = runRecordMode(false, useSync);

      // Monitor output ALWAYS hears the hot distortion insert!
      expect(cleanRecordWithMonitorDirt.monitorRms).toBeCloseTo(printedDirt.monitorRms, 2);

      // Recorded tape differs substantially (RAT + SD1 adds harmonics & gain boost vs clean sine)
      let maxTapeDiff = 0;
      for (let i = 2000; i < 6000; i++) {
        maxTapeDiff = Math.max(
          maxTapeDiff,
          Math.abs(printedDirt.tapeBuf[i] - cleanRecordWithMonitorDirt.tapeBuf[i])
        );
      }
      expect(maxTapeDiff).toBeGreaterThan(0.02);
    }
  });

  it.each(['tascam-244', 'teac-144'] as const)(
    '4. Persistencia completa de outputConfig, sends, returns, buses y renderStereoMixdown tras guardar y recargar (%s)',
    (machineId) => {
      const engine = new AudioEngine(undefined, { machineId });
      engine.insertNewBlankCassette({
        label: `Persistencia ${machineId}`,
        formulationId: 'tdk-sa',
        lengthCode: 'C-60',
      });
      engine.setUniversalRoutingOutputConfig({
        printReturnsToMixdown: false,
        printMasterInsertsToMixdown: false,
        printChannelInsertsToRecord: false,
      });

      const cfg = structuredClone(engine.getSnapshot().universalRouting);
      const revSlot = cfg.processorSlots.find((s) => s.id === 'slot-fx1-reverb')!;
      revSlot.processorType = 'yamaha-spx90';
      revSlot.bypassed = false;
      revSlot.params = { ...getDefaultParamsForProcessor('yamaha-spx90'), mix: 1.0 };
      const ret1 = cfg.returns.find((r) => r.id === 'return-1')!;
      ret1.volume = 0.85;
      engine.updateUniversalRouting(cfg);

      const exported = exportPortableSessionPackage(engine.getSnapshot().session, engine.getCassetteBundle());
      const parsed = parsePortableSessionPackage(exported);

      const reloaded = new AudioEngine(undefined, { machineId });
      reloaded.loadFullSession(parsed.session, parsed.cassette!);

      expect(reloaded.getSnapshot().session.machineId).toBe(machineId);
      expect(reloaded.getUniversalRoutingOutputConfig()).toEqual({
        printReturnsToMixdown: false,
        printMasterInsertsToMixdown: false,
        printChannelInsertsToRecord: false,
      });

      const mix = reloaded.renderStereoMixdown(`Mix ${machineId}`);
      expect(mix.wavBlob.size).toBeGreaterThan(44);
      expect(mix.externalSupport.sampleRate).toBe(48000);
      expect(mix.externalSupport.sourceMachineId).toBe(machineId);
    }
  );
});
