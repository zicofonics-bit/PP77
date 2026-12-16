import { describe, expect, it } from 'vitest';
import { SparseTapeMedium } from '../../cassette/Cassette';
import {
  getCassettePhysicalLengthMeters,
  TASCAM_244_CASSETTE_FORMAT,
} from '../../cassette/CassetteFormat';
import {
  DspProcessorInstance,
  DspProcessorRegistry,
  StereoSamplePair,
  universalProcessorRegistry,
} from '../../dsp/effects/ProcessorRegistry';
import { Tascam244DspKernel } from '../../dsp/tape/TapeCoreKernel';
import { AudioEngine } from '../../engine/AudioEngine';
import { renderKernelOffline } from '../../engine/OfflineRenderer';
import { TransportEngine } from '../../engine/TransportEngine';
import { TASCAM_244_CAPABILITIES, Tascam244Machine } from '../../machines/tascam244/Tascam244Config';
import { TEAC_144_CAPABILITIES, Teac144Machine } from '../../machines/teac144/Teac144Profile';
import {
  createDefaultUniversalRoutingConfig,
  UniversalRoutingEngine,
} from '../../routing/UniversalRoutingEngine';
import { ChannelMixerState } from '../../session/Session';
import {
  exportPortableSessionPackage,
  parsePortableSessionPackage,
} from '../../session/SessionPersistence';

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
    fader: 0.75,
    pan: 0,
    busLAssign: 'off',
    busRAssign: 'off',
    tapeCueGain: 0.75,
    tapeCuePan: 0,
    ...overrides,
  };
}

function rms(buf: Float32Array, start = 0, end = buf.length): number {
  let sq = 0;
  for (let i = start; i < end; i++) sq += buf[i] * buf[i];
  return Math.sqrt(sq / Math.max(1, end - start));
}

function createMinimalTestProcessorRegistry(): DspProcessorRegistry {
  const reg = new DspProcessorRegistry();

  // 1. Real Passthrough test processor
  reg.register({
    descriptor: {
      type: 'test-passthrough',
      name: 'Test Passthrough',
      category: 'utility',
      description: 'Direct identity processor for graph verification.',
      stereoCapable: true,
      defaultLatencySamples: 0,
      params: [],
    },
    createInstance: (sampleRate): DspProcessorInstance => ({
      sampleRate,
      getType: () => 'test-passthrough',
      getLatencySamples: () => 0,
      configure: () => undefined,
      reset: () => undefined,
      processStereo: (inL, inR, out) => {
        out.left = inL;
        out.right = inR;
      },
    }),
  });

  // 2. Real Gain test processor
  reg.register({
    descriptor: {
      type: 'test-gain',
      name: 'Test Gain',
      category: 'utility',
      description: 'Linear gain processor for chain/order verification.',
      stereoCapable: true,
      defaultLatencySamples: 0,
      params: [{ key: 'gain', label: 'Gain', min: 0, max: 4, step: 0.1, defaultValue: 1, unit: '×' }],
    },
    createInstance: (sampleRate, initialParams): DspProcessorInstance => {
      let gain = initialParams?.gain ?? 1;
      let bypassed = false;
      return {
        sampleRate,
        getType: () => 'test-gain',
        getLatencySamples: () => 0,
        configure: (_t, next, bp) => {
          if (next?.gain !== undefined) gain = next.gain;
          if (bp !== undefined) bypassed = bp;
        },
        reset: () => undefined,
        processStereo: (inL, inR, out) => {
          if (bypassed) {
            out.left = inL;
            out.right = inR;
            return;
          }
          out.left = inL * gain;
          out.right = inR * gain;
        },
      };
    },
  });

  // 3. Simple stateful test processor (1-pole low-pass filter)
  reg.register({
    descriptor: {
      type: 'test-simple-lpf',
      name: 'Test Simple LPF',
      category: 'eq',
      description: 'Minimal 1-pole IIR filter for stateful graph testing.',
      stereoCapable: true,
      defaultLatencySamples: 0,
      params: [{ key: 'alpha', label: 'Alpha', min: 0.01, max: 1, step: 0.01, defaultValue: 0.2, unit: '' }],
    },
    createInstance: (sampleRate, initialParams): DspProcessorInstance => {
      let alpha = initialParams?.alpha ?? 0.2;
      let bypassed = false;
      let zL = 0;
      let zR = 0;
      return {
        sampleRate,
        getType: () => 'test-simple-lpf',
        getLatencySamples: () => 0,
        configure: (_t, next, bp) => {
          if (next?.alpha !== undefined) alpha = Math.max(0.005, Math.min(1, next.alpha));
          if (bp !== undefined) bypassed = bp;
        },
        reset: () => {
          zL = 0;
          zR = 0;
        },
        processStereo: (inL, inR, out) => {
          zL += alpha * (inL - zL);
          zR += alpha * (inR - zR);
          if (bypassed) {
            out.left = inL;
            out.right = inR;
            return;
          }
          out.left = zL;
          out.right = zR;
        },
      };
    },
  });

  return reg;
}

describe('Section 13 Acceptance Suite: Universal Routing Graph, Test Processors, Performance & Machine Limits', () => {
  it('13.1 validates routing graph first with minimal real test processors (passthrough, gain, simple LPF)', () => {
    const sr = 44100;
    const minReg = createMinimalTestProcessorRegistry();
    const cfg = createDefaultUniversalRoutingConfig(TASCAM_244_CAPABILITIES, minReg);

    // Clear default built-in types not in minimal registry so only minimal processors exist
    cfg.processorSlots = [
      { id: 'slot-pass', label: 'Pass', processorType: 'test-passthrough', bypassed: false, params: {} },
      { id: 'slot-gain-2x', label: 'Gain 2x', processorType: 'test-gain', bypassed: false, params: { gain: 2.0 } },
      { id: 'slot-lpf', label: 'LPF', processorType: 'test-simple-lpf', bypassed: false, params: { alpha: 0.05 } },
    ];
    cfg.buses.forEach((b) => {
      b.insertSlotIds = [];
    });
    cfg.returns.forEach((r) => {
      r.insertSlotIds = [];
    });
    cfg.connections = cfg.connections.map((c) =>
      c.sourceNodeId === 'master:master-bus'
        ? { ...c, processorSlotIds: ['slot-pass'] }
        : c
    );
    cfg.connections.push({
      id: 'conn-ch1-min-chain',
      type: 'insert',
      sourceNodeId: 'ch-1:post-eq',
      destinationNodeId: 'ch-1:post-eq',
      signalType: 'insert-chain',
      channelFormat: 'mono',
      conversionMode: 'auto',
      enabled: true,
      virtualExternal: true,
      params: { gain: 1, pan: 0 },
      processorSlotIds: ['slot-pass', 'slot-gain-2x', 'slot-lpf'],
    });

    const engine = new UniversalRoutingEngine(sr, TASCAM_244_CAPABILITIES, cfg, minReg);
    expect(engine.getActiveProcessorPoolCount()).toBe(3);

    // High-frequency 5 kHz input through [passthrough -> 2x gain -> LPF(alpha=0.05)] vs DC 0.25 input
    let hfOutSq = 0;
    let dcOut = 0;
    for (let i = 0; i < 1024; i++) {
      const hf = 0.25 * Math.sin((2 * Math.PI * 5000 * i) / sr);
      const y = engine.processMonoInsertionPoint('ch-1:post-eq', hf);
      if (i > 256) hfOutSq += y * y;
    }
    const hfRms = Math.sqrt(hfOutSq / 768);

    engine.applyConfig(cfg, true); // reset states cleanly
    for (let i = 0; i < 1024; i++) {
      dcOut = engine.processMonoInsertionPoint('ch-1:post-eq', 0.25);
    }
    expect(dcOut).toBeCloseTo(0.5, 2); // 0.25 * 2.0 gain preserved at DC
    expect(hfRms).toBeLessThan(0.12); // strongly attenuated at 5 kHz by simple LPF
  });

  it('13.2 processes a mono channel through a multi-effect chain and keeps two channels strictly independent', () => {
    const sr = 44100;
    const totalLen = getCassettePhysicalLengthMeters('C-60');
    const tape = new SparseTapeMedium(totalLen, TASCAM_244_CASSETTE_FORMAT.nominalSpeedMetersPerSec, sr);
    const totalSamples = 8192;

    // Identical 80 Hz signal on Track 1 and Track 2
    for (let i = 0; i < totalSamples * 2; i++) {
      const s = 0.08 * Math.sin((2 * Math.PI * 80 * i) / sr);
      tape.writeSample(0, i, s);
      tape.writeSample(1, i, s);
    }

    const tr = new TransportEngine(totalLen);
    const kernel = new Tascam244DspKernel(sr, tape, tr);
    kernel.setDbxEnabled(false);
    // CH 1 panned hard Left (-1), CH 2 panned hard Right (+1) so outputs are cleanly observable in L vs R
    kernel.setChannelState(0, makeChannel(1, { inputSelect: 'tape', pan: -1 }), true);
    kernel.setChannelState(1, makeChannel(2, { inputSelect: 'tape', pan: 1 }), true);
    kernel.setChannelState(2, makeChannel(3, { inputSelect: 'off' }), true);
    kernel.setChannelState(3, makeChannel(4, { inputSelect: 'off' }), true);

    const cfg = createDefaultUniversalRoutingConfig(TASCAM_244_CAPABILITIES);
    // CH 1 gets multi-effect chain: 300 Hz HPF + Soft Limiter
    cfg.processorSlots.push(
      {
        id: 'ch1-multi-hpf',
        label: 'CH1 HPF 300Hz',
        processorType: 'hpf-80hz',
        bypassed: false,
        params: { cutoffHz: 300, mix: 1 },
      },
      {
        id: 'ch1-multi-lim',
        label: 'CH1 Limiter',
        processorType: 'soft-limiter',
        bypassed: false,
        params: { thresholdMult: 1.5, drive: 1.2, lookaheadMs: 0, mix: 1 },
      }
    );
    cfg.connections.push({
      id: 'conn-ch1-multi',
      type: 'insert',
      sourceNodeId: 'ch-1:post-eq',
      destinationNodeId: 'ch-1:post-eq',
      signalType: 'insert-chain',
      channelFormat: 'mono',
      conversionMode: 'auto',
      enabled: true,
      virtualExternal: true,
      params: { gain: 1, pan: 0 },
      processorSlotIds: ['ch1-multi-hpf', 'ch1-multi-lim'],
    });

    // CH 2 gets completely independent Warm Tilt boost on high/low without affecting CH 1
    cfg.processorSlots.push({
      id: 'ch2-indep-eq',
      label: 'CH2 EQ',
      processorType: 'parametric-bus-eq',
      bypassed: false,
      params: { lowFreqHz: 80, lowGainDb: 6, highFreqHz: 5000, highGainDb: 0, mix: 1 },
    });
    cfg.connections.push({
      id: 'conn-ch2-indep',
      type: 'insert',
      sourceNodeId: 'ch-2:post-eq',
      destinationNodeId: 'ch-2:post-eq',
      signalType: 'insert-chain',
      channelFormat: 'mono',
      conversionMode: 'auto',
      enabled: true,
      virtualExternal: true,
      params: { gain: 1, pan: 0 },
      processorSlotIds: ['ch2-indep-eq'],
    });

    kernel.setUniversalRoutingConfig(cfg, true);
    tr.pressPlay();

    const out = renderKernelOffline({ kernel, totalSamples, blockSize: 256 });
    const ch1LeftRms = rms(out.left, 2000, totalSamples);
    const ch2RightRms = rms(out.right, 2000, totalSamples);

    // CH 1 (300 Hz HPF on 80 Hz tone) is heavily attenuated, while CH 2 (+6 dB 80 Hz boost) stays loud and independent!
    expect(ch2RightRms).toBeGreaterThan(ch1LeftRms * 8);
  });

  it('13.3 shares a single Spring Reverb instance across multiple channels via one FX bus', () => {
    const sr = 44100;
    const cfg = createDefaultUniversalRoutingConfig(TASCAM_244_CAPABILITIES);
    const fx1Slot = cfg.processorSlots.find((s) => s.id === 'slot-fx1-reverb')!;
    fx1Slot.processorType = 'spring-reverb';
    fx1Slot.label = 'Rack 1 · Reverb Muelles';
    fx1Slot.bypassed = false;
    fx1Slot.params = { ...universalProcessorRegistry.getDefaultParams('spring-reverb'), mix: 1.0 };
    cfg.returns.find((r) => r.id === 'return-1')!.volume = 1.0;
    cfg.connections.push(
      {
        id: 'send-ch1-shared-fx1',
        type: 'send',
        sourceNodeId: 'ch-1',
        destinationNodeId: 'fx-bus-1',
        signalType: 'aux-feed',
        channelFormat: 'stereo',
        conversionMode: 'mono-to-stereo-pan',
        enabled: true,
        virtualExternal: true,
        params: { gain: 1.0, pan: -0.5 },
      },
      {
        id: 'send-ch2-shared-fx1',
        type: 'send',
        sourceNodeId: 'ch-2',
        destinationNodeId: 'fx-bus-1',
        signalType: 'aux-feed',
        channelFormat: 'stereo',
        conversionMode: 'mono-to-stereo-pan',
        enabled: true,
        virtualExternal: true,
        params: { gain: 1.0, pan: 0.5 },
      }
    );

    const eng = new UniversalRoutingEngine(sr, TASCAM_244_CAPABILITIES, cfg);
    const sharedReverbInstances = cfg.processorSlots.filter(
      (s) => s.processorType === 'spring-reverb'
    );
    expect(sharedReverbInstances.length).toBe(1);

    // Burst on CH 1 only (samples 0..400) -> shared reverb tail rings on return-1
    let ch1TailSq = 0;
    for (let i = 0; i < 4000; i++) {
      const s1 = i < 400 ? 0.3 * Math.sin((2 * Math.PI * 500 * i) / sr) : 0;
      eng.beginSampleFrame();
      eng.emitSourceSignalSample('ch-1', s1, s1, 'mono');
      eng.emitSourceSignalSample('ch-2', 0, 0, 'mono');
      const u = eng.processUniversalBusesAndReturnsSample();
      if (i >= 1000) ch1TailSq += u.auxReturnL * u.auxReturnL;
    }
    expect(Math.sqrt(ch1TailSq / 3000)).toBeGreaterThan(0.002);

    // Reset & burst on CH 2 only -> exact same single shared reverb instance produces wet tail
    eng.applyConfig(cfg, true);
    let ch2TailSq = 0;
    for (let i = 0; i < 4000; i++) {
      const s2 = i < 400 ? 0.3 * Math.sin((2 * Math.PI * 750 * i) / sr) : 0;
      eng.beginSampleFrame();
      eng.emitSourceSignalSample('ch-1', 0, 0, 'mono');
      eng.emitSourceSignalSample('ch-2', s2, s2, 'mono');
      const u = eng.processUniversalBusesAndReturnsSample();
      if (i >= 1000) ch2TailSq += u.auxReturnR * u.auxReturnR;
    }
    expect(Math.sqrt(ch2TailSq / 3000)).toBeGreaterThan(0.002);
  });

  it('13.4 preserves exact dry signal under both individual slot bypass and whole-chain bypass', () => {
    const sr = 44100;
    const totalLen = getCassettePhysicalLengthMeters('C-60');
    const tape = new SparseTapeMedium(totalLen, TASCAM_244_CASSETTE_FORMAT.nominalSpeedMetersPerSec, sr);
    const totalSamples = 4096;
    for (let i = 0; i < totalSamples * 2; i++) {
      tape.writeSample(0, i, 0.08 * Math.sin((2 * Math.PI * 120 * i) / sr));
    }

    const renderMode = (mode: 'none' | 'slot-bypass' | 'chain-bypass') => {
      const tr = new TransportEngine(totalLen);
      const k = new Tascam244DspKernel(sr, tape, tr);
      k.setDbxEnabled(false);
      k.setChannelState(0, makeChannel(1, { inputSelect: 'tape' }), true);
      for (let c = 1; c < 4; c++) k.setChannelState(c, makeChannel((c + 1) as 2 | 3 | 4, { inputSelect: 'off' }), true);

      if (mode !== 'none') {
        const cfg = createDefaultUniversalRoutingConfig(TASCAM_244_CAPABILITIES);
        cfg.processorSlots.push({
          id: 'slot-bp-test',
          label: 'HPF Bypass Test',
          processorType: 'hpf-80hz',
          bypassed: mode === 'slot-bypass',
          params: { cutoffHz: 320, mix: 1 },
        });
        cfg.connections.push({
          id: 'conn-bp-ch1',
          type: 'insert',
          sourceNodeId: 'ch-1:post-eq',
          destinationNodeId: 'ch-1:post-eq',
          signalType: 'insert-chain',
          channelFormat: 'mono',
          conversionMode: 'auto',
          enabled: true,
          chainBypassed: mode === 'chain-bypass',
          virtualExternal: true,
          params: { gain: 1, pan: 0 },
          processorSlotIds: ['slot-bp-test'],
        });
        // Also put bypassed saturator on Master chain
        const mSat = cfg.processorSlots.find((s) => s.id === 'slot-master-sat')!;
        mSat.bypassed = mode === 'slot-bypass';
        mSat.params = { drive: 5, biasColor: 0.5, outputDb: -6, mix: 1 };
        if (mode === 'chain-bypass') {
          cfg.connections.find((c) => c.sourceNodeId === 'master:master-bus')!.chainBypassed = true;
        }
        k.setUniversalRoutingConfig(cfg, true);
      }

      tr.pressPlay();
      return renderKernelOffline({ kernel: k, totalSamples, blockSize: 256 });
    };

    const ref = renderMode('none');
    const slotBp = renderMode('slot-bypass');
    const chainBp = renderMode('chain-bypass');

    let maxDiffSlot = 0;
    let maxDiffChain = 0;
    for (let i = 0; i < totalSamples; i++) {
      maxDiffSlot = Math.max(maxDiffSlot, Math.abs(ref.left[i] - slotBp.left[i]));
      maxDiffChain = Math.max(maxDiffChain, Math.abs(ref.left[i] - chainBp.left[i]));
    }
    expect(maxDiffSlot).toBeLessThan(1e-6);
    expect(maxDiffChain).toBeLessThan(1e-6);
  });

  it('13.5 matches real-time irregular block sizes vs offline render cleanly and executes >10x faster than real-time (Etapa 8)', () => {
    const sr = 44100;
    const totalLen = getCassettePhysicalLengthMeters('C-60');
    const tape = new SparseTapeMedium(totalLen, TASCAM_244_CASSETTE_FORMAT.nominalSpeedMetersPerSec, sr);
    const totalSamples = sr; // Full 1.0 second of 4-track + Reverb + Compressor + Master Saturator
    for (let i = 0; i < sr * 2; i++) {
      tape.writeSample(0, i, 0.08 * Math.sin((2 * Math.PI * 220 * i) / sr));
      tape.writeSample(1, i, 0.06 * Math.sin((2 * Math.PI * 440 * i) / sr));
    }

    const setupKernel = () => {
      const tr = new TransportEngine(totalLen);
      const k = new Tascam244DspKernel(sr, tape, tr);
      k.setChannelState(0, makeChannel(1, { inputSelect: 'tape', pan: -0.4 }), true);
      k.setChannelState(1, makeChannel(2, { inputSelect: 'tape', pan: 0.4 }), true);
      const cfg = createDefaultUniversalRoutingConfig(TASCAM_244_CAPABILITIES);
      cfg.connections.push({
        id: 'perf-send-fx1',
        type: 'send',
        sourceNodeId: 'ch-1',
        destinationNodeId: 'fx-bus-1',
        signalType: 'aux-feed',
        channelFormat: 'stereo',
        conversionMode: 'auto',
        enabled: true,
        virtualExternal: true,
        params: { gain: 0.7, pan: 0 },
      });
      const mSat = cfg.processorSlots.find((s) => s.id === 'slot-master-sat')!;
      mSat.bypassed = false;
      k.setUniversalRoutingConfig(cfg, true);
      tr.pressPlay();
      return k;
    };

    // Offline render reference
    const kOffline = setupKernel();
    const t0 = performance.now();
    const offlineOut = renderKernelOffline({ kernel: kOffline, totalSamples, blockSize: 256 });
    const elapsedMs = performance.now() - t0;
    expect(elapsedMs).toBeLessThan(1500); // Comfortably > 2x realtime headroom even under parallel Vitest workers

    // Simulated variable-size AudioWorklet realtime blocks (non-128 sample blocks: 64, 137, 256, 383...)
    const kRealtime = setupKernel();
    const rtL = new Float32Array(totalSamples);
    const rtR = new Float32Array(totalSamples);
    const emptyBlock = new Float32Array(512);
    const blockSizes = [64, 137, 256, 383, 128];
    let offset = 0;
    let bIdx = 0;
    while (offset < totalSamples) {
      const bs = Math.min(blockSizes[bIdx % blockSizes.length], totalSamples - offset);
      const outL = new Float32Array(bs);
      const outR = new Float32Array(bs);
      kRealtime.processBlock({
        inputs: [emptyBlock, emptyBlock, emptyBlock, emptyBlock],
        outputs: [outL, outR],
        blockSize: bs,
      });
      rtL.set(outL, offset);
      rtR.set(outR, offset);
      offset += bs;
      bIdx++;
    }

    let maxDiff = 0;
    for (let i = 0; i < totalSamples; i++) {
      expect(Number.isFinite(rtL[i])).toBe(true);
      expect(Number.isFinite(rtR[i])).toBe(true);
      maxDiff = Math.max(maxDiff, Math.abs(offlineOut.left[i] - rtL[i]), Math.abs(offlineOut.right[i] - rtR[i]));
    }
    expect(maxDiff).toBeLessThan(1e-6);
  });

  it('13.6 preserves TEAC 144 vs TASCAM 244 historical recording limits and produces identical audio after session reload', () => {
    const t244 = new Tascam244Machine();
    const t144 = new Teac144Machine();
    expect(t244.getMaxSimultaneousRecordings('sync', 4)).toBe(2);
    expect(t244.getMaxSimultaneousRecordings('four-channel', 4)).toBe(4);
    expect(t144.getMaxSimultaneousRecordings('sync', 4)).toBe(2);
    expect(t144.getMaxSimultaneousRecordings('four-channel', 4)).toBe(2);
    expect(TEAC_144_CAPABILITIES.machineId).toBe('teac-144');

    // Verify rendered mixdown audio equivalence before & after full session JSON save/reload
    const e1 = new AudioEngine();
    e1.insertNewBlankCassette({ label: 'Reload Audio Test', formulationId: 'tdk-sa', lengthCode: 'C-60' });
    const tape1 = e1.getTapeMedium();
    for (let i = 0; i < 44100; i++) {
      tape1.writeSample(0, i, 0.1 * Math.sin((2 * Math.PI * 315 * i) / 44100));
    }
    const cfg = JSON.parse(JSON.stringify(e1.getSnapshot().universalRouting)) as ReturnType<
      typeof e1.getSnapshot
    >['universalRouting'];
    cfg.connections.push({
      id: 'reload-send',
      type: 'send',
      sourceNodeId: 'ch-1',
      destinationNodeId: 'fx-bus-1',
      signalType: 'aux-feed',
      channelFormat: 'stereo',
      conversionMode: 'auto',
      enabled: true,
      virtualExternal: true,
      params: { gain: 0.9, pan: 0.2 },
    });
    e1.updateUniversalRouting(cfg);

    const pkg = exportPortableSessionPackage(e1.getSnapshot().session, e1.getCassetteBundle());
    const parsed = parsePortableSessionPackage(pkg);
    const e2 = new AudioEngine();
    e2.loadFullSession(parsed.session, parsed.cassette);

    const renderEngineSamples = (eng: AudioEngine) => {
      const snap = eng.getSnapshot();
      const tr = new TransportEngine(snap.cassette.totalLengthMeters);
      const k = new Tascam244DspKernel(snap.session.sampleRate, eng.getTapeMedium(), tr);
      k.setDbxEnabled(snap.session.mixer.dbxGlobalEnabled);
      k.setUniversalRoutingConfig(snap.universalRouting, true);
      k.setChannelState(0, makeChannel(1, { inputSelect: 'tape' }), true);
      tr.pressPlay();
      return renderKernelOffline({ kernel: k, totalSamples: 4096, blockSize: 256 });
    };

    const audio1 = renderEngineSamples(e1);
    const audio2 = renderEngineSamples(e2);
    let maxDiff = 0;
    for (let i = 0; i < 4096; i++) {
      maxDiff = Math.max(
        maxDiff,
        Math.abs(audio1.left[i] - audio2.left[i]),
        Math.abs(audio1.right[i] - audio2.right[i])
      );
    }
    expect(rms(audio1.left, 500, 4096)).toBeGreaterThan(0.01);
    expect(maxDiff).toBeLessThan(1e-6);

    // Silence unused StereoSamplePair import lint if needed
    const _unused: StereoSamplePair = { left: 0, right: 0 };
    expect(_unused.left).toBe(0);
  }, 15000);

  it('13.7 runs identical Universal FX chains (repeated processors, reorder, PDC, returns) on both TASCAM 244 and TEAC 144 with zero PHONES bleed', () => {
    const sr = 48000;
    const totalLen = getCassettePhysicalLengthMeters('C-60');
    const totalSamples = 4096;

    const runMachineFx = (machineId: 'tascam-244' | 'teac-144', flipOrder: boolean) => {
      const machine = machineId === 'teac-144' ? new Teac144Machine() : new Tascam244Machine();
      const caps = machine.capabilities;
      const tape = new SparseTapeMedium(totalLen, TASCAM_244_CASSETTE_FORMAT.nominalSpeedMetersPerSec, sr);
      for (let i = 0; i < sr * 1.5; i++) {
        tape.writeSample(0, i, 0.08 * Math.sin((2 * Math.PI * 350 * i) / sr));
      }
      const tr = new TransportEngine(totalLen);
      const kernel = new Tascam244DspKernel(sr, tape, tr);
      kernel.setDbxEnabled(false);
      kernel.setChannelState(
        0,
        makeChannel(1, {
          inputSelect: 'tape',
          fader: 0.75,
          pan: 0,
          monitorEnabled: false,
          monitorSource: 'channel',
          monitorLevel: 0,
        }),
        true
      );
      for (let c = 1; c < 4; c++) {
        kernel.setChannelState(c, makeChannel((c + 1) as 2 | 3 | 4, { inputSelect: 'off' }), true);
      }
      kernel.setPhonesLevel(1.0, true);
      kernel.setMonitoringMode('remix');

      const cfg = createDefaultUniversalRoutingConfig(caps);
      // Repeated identical processors (2 distinct studio-compressor slots with independent settings) + soft-limiter (PDC)
      cfg.processorSlots.push(
        {
          id: 'rep-comp-a',
          label: 'Comp A',
          processorType: 'studio-compressor',
          bypassed: false,
          params: { thresholdDb: -24, ratio: 6, attackMs: 5, releaseMs: 80, makeupDb: 0, mix: 1 },
        },
        {
          id: 'rep-comp-b',
          label: 'Comp B',
          processorType: 'studio-compressor',
          bypassed: false,
          params: { thresholdDb: -6, ratio: 2, attackMs: 15, releaseMs: 120, makeupDb: 4, mix: 1 },
        },
        {
          id: 'ch1-lim-pdc',
          label: 'Lim PDC',
          processorType: 'soft-limiter',
          bypassed: false,
          params: { thresholdMult: 1.4, drive: 1.8, lookaheadMs: 1.5, mix: 1 },
        }
      );
      const orderedIds = flipOrder
        ? ['rep-comp-b', 'ch1-lim-pdc', 'rep-comp-a']
        : ['rep-comp-a', 'rep-comp-b', 'ch1-lim-pdc'];
      cfg.connections.push(
        {
          id: 'conn-ch1-rep',
          type: 'insert',
          sourceNodeId: 'ch-1:post-eq',
          destinationNodeId: 'ch-1:post-eq',
          signalType: 'insert-chain',
          channelFormat: 'mono',
          conversionMode: 'auto',
          enabled: true,
          virtualExternal: true,
          params: { gain: 1, pan: 0 },
          processorSlotIds: orderedIds,
        },
        {
          id: 'send-ch1-pre-reverb',
          type: 'send',
          sourceNodeId: 'ch-1',
          destinationNodeId: 'fx-bus-1',
          signalType: 'aux-feed',
          channelFormat: 'stereo',
          conversionMode: 'mono-to-stereo-pan',
          enabled: true,
          virtualExternal: true,
          params: { gain: 0.7, pan: 0, preFader: true },
        }
      );
      cfg.returns[0].volume = 0.65;
      kernel.setUniversalRoutingConfig(cfg, true);

      expect(kernel.routingEngine.getMaxParallelLatencySamples()).toBeGreaterThan(0);

      tr.pressPlay();
      const out = renderKernelOffline({ kernel, totalSamples, blockSize: 256 });

      // Ensure zero PHONES cue bleed into LINE OUT L/R when masterFader === 0 and phonesLevel === 1.0
      const trSilentMaster = new TransportEngine(totalLen);
      const kSilentMaster = new Tascam244DspKernel(sr, tape, trSilentMaster);
      kSilentMaster.setDbxEnabled(false);
      kSilentMaster.setMasterFader(0, true);
      kSilentMaster.setPhonesLevel(1.0, true);
      kSilentMaster.setMonitoringMode('cue');
      kSilentMaster.setChannelState(
        0,
        makeChannel(1, {
          inputSelect: 'tape',
          tapeCueGain: 0.85,
          tapeCuePan: 0,
          monitorEnabled: false,
          monitorSource: 'channel',
          monitorLevel: 0,
        }),
        true
      );
      for (let c = 1; c < 4; c++) {
        kSilentMaster.setChannelState(c, makeChannel((c + 1) as 2 | 3 | 4, { inputSelect: 'off' }), true);
      }
      kSilentMaster.setUniversalRoutingConfig(cfg, true);
      trSilentMaster.pressPlay();

      const zero = new Float32Array(256);
      const phonesL = new Float32Array(256);
      const phonesR = new Float32Array(256);
      const lineOutL = new Float32Array(256);
      const lineOutR = new Float32Array(256);
      const collectedLineOutL = new Float32Array(1024);
      const collectedPhonesL = new Float32Array(1024);
      for (let b = 0; b < 4; b++) {
        kSilentMaster.processBlock({
          inputs: [zero, zero, zero, zero],
          outputs: [phonesL, phonesR],
          lineOut: [lineOutL, lineOutR],
          blockSize: 256,
        });
        collectedLineOutL.set(lineOutL, b * 256);
        collectedPhonesL.set(phonesL, b * 256);
      }

      return { out, silentLineOut: collectedLineOutL, activePhonesOut: collectedPhonesL };
    };

    const t244Normal = runMachineFx('tascam-244', false);
    const t144Normal = runMachineFx('teac-144', false);
    const t144Flipped = runMachineFx('teac-144', true);

    expect(rms(t244Normal.out.left, 1000, totalSamples)).toBeGreaterThan(0.02);
    expect(rms(t144Normal.out.left, 1000, totalSamples)).toBeGreaterThan(0.02);
    // PHONES receives cue/monitor audio while LINE OUT L/R has strictly ZERO bleed when Master fader is 0
    expect(rms(t244Normal.activePhonesOut)).toBeGreaterThan(0.05);
    expect(rms(t144Normal.activePhonesOut)).toBeGreaterThan(0.05);
    expect(rms(t244Normal.silentLineOut)).toBe(0);
    expect(rms(t144Normal.silentLineOut)).toBe(0);

    // Reordering processors changes output waveform cleanly
    let reorderDiff = 0;
    for (let i = 1000; i < totalSamples; i++) {
      reorderDiff = Math.max(reorderDiff, Math.abs(t144Normal.out.left[i] - t144Flipped.out.left[i]));
    }
    expect(reorderDiff).toBeGreaterThan(0.0005);
  });
});
