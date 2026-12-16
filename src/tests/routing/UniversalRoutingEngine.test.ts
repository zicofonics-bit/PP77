import { describe, expect, it } from 'vitest';
import { SparseTapeMedium } from '../../cassette/Cassette';
import { getCassettePhysicalLengthMeters, TASCAM_244_CASSETTE_FORMAT } from '../../cassette/CassetteFormat';
import {
  DspProcessorInstance,
  DspProcessorRegistry,
  StereoSamplePair,
  universalProcessorRegistry,
} from '../../dsp/effects/ProcessorRegistry';
import {
  ensureBuiltinUniversalProcessorsRegistered,
  getDefaultParamsForProcessor,
  UniversalDspProcessorInstance,
} from '../../dsp/effects/UniversalProcessorCatalog';
import { Tascam244DspKernel } from '../../dsp/tape/TapeCoreKernel';
import { AudioEngine } from '../../engine/AudioEngine';
import { renderKernelOffline } from '../../engine/OfflineRenderer';
import { TransportEngine } from '../../engine/TransportEngine';
import { TASCAM_244_CAPABILITIES } from '../../machines/tascam244/Tascam244Config';
import { TEAC_144_CAPABILITIES } from '../../machines/teac144/Teac144Profile';
import {
  sanitizeRoutingGraph,
  validateRoutingConnection,
} from '../../routing/RoutingGraphValidator';
import {
  applyStabilityGuard,
  canBusAssignToRecordTrack,
  convertChannelFormat,
  createDefaultUniversalRoutingConfig,
  UniversalRoutingEngine,
} from '../../routing/UniversalRoutingEngine';
import { ChannelMixerState } from '../../session/Session';
import {
  exportPortableSessionPackage,
  parsePortableSessionPackage,
} from '../../session/SessionPersistence';

function makeChan(id: 1 | 2 | 3 | 4, overrides: Partial<ChannelMixerState> = {}): ChannelMixerState {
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

function rmsSlice(buf: Float32Array, start: number, end: number): number {
  let sum = 0;
  for (let i = start; i < end; i++) sum += buf[i] * buf[i];
  return Math.sqrt(sum / Math.max(1, end - start));
}

describe('Universal Audio Routing Engine (Machine-Agnostic Graph, 5 Connections, 4 Bus Categories & Real DSP)', () => {
  it('declares authentic physical vs virtual insertion points differently for TASCAM 244 and TEAC 144 while preserving hardware caps', () => {
    const t244Access = TASCAM_244_CAPABILITIES.insertionPoints.find(
      (p) => p.id === 'ch-1:post-preamp'
    );
    const t144Access = TEAC_144_CAPABILITIES.insertionPoints.find(
      (p) => p.id === 'ch-1:post-preamp'
    );

    expect(t244Access?.physicalHardwareJack).toBe(true);
    expect(t244Access?.virtualExternal).toBe(false);

    expect(t144Access?.physicalHardwareJack).toBe(false);
    expect(t144Access?.virtualExternal).toBe(true);

    const cfg144 = createDefaultUniversalRoutingConfig(TEAC_144_CAPABILITIES);
    const engine144 = new UniversalRoutingEngine(44100, TEAC_144_CAPABILITIES, cfg144);
    expect(engine144.getMachineProfile().machineId).toBe('teac-144');

    // Buses do not consume tracks by default
    expect(cfg144.buses.every((b) => b.assignToRecordTrack === null)).toBe(true);

    // Enforces TEAC 144 simultaneous 2-track cap when assigning universal buses to tape tracks
    const busL = cfg144.buses.find((b) => b.id === 'machine-bus-l')!;
    expect(
      canBusAssignToRecordTrack(TEAC_144_CAPABILITIES, busL, cfg144.buses, 2).allowed
    ).toBe(false); // Machine BUS L can only assign to Track 1 or 3

    const sub = cfg144.buses.find((b) => b.id === 'subgroup-1')!;
    const aux = cfg144.buses.find((b) => b.id === 'aux-bus-1')!;
    sub.assignToRecordTrack = 1;
    aux.assignToRecordTrack = 2;
    const fx = cfg144.buses.find((b) => b.id === 'fx-bus-1')!;
    expect(
      canBusAssignToRecordTrack(TEAC_144_CAPABILITIES, fx, cfg144.buses, 3).allowed
    ).toBe(false); // TEAC 144 historical cap = 2 simultaneous record tracks!
  });

  it('performs explicit mono <-> stereo channel conversions cleanly', () => {
    const out = { left: 0, right: 0 };

    // Mono -> Stereo hard Left & hard Right
    convertChannelFormat(1.0, 1.0, 'mono', 'stereo', 'mono-to-stereo-pan', -1, out);
    expect(out.left).toBeCloseTo(1.0, 4);
    expect(out.right).toBeCloseTo(0.0, 4);

    convertChannelFormat(1.0, 1.0, 'mono', 'stereo', 'mono-to-stereo-pan', 1, out);
    expect(out.left).toBeCloseTo(0.0, 4);
    expect(out.right).toBeCloseTo(1.0, 4);

    // Stereo -> Mono sum vs left-only
    convertChannelFormat(0.8, 0.2, 'stereo', 'mono', 'stereo-to-mono-sum', 0, out);
    expect(out.left).toBeCloseTo(0.5, 4);
    expect(out.right).toBeCloseTo(0.5, 4);

    convertChannelFormat(0.8, 0.2, 'stereo', 'mono', 'left-only', 0, out);
    expect(out.left).toBeCloseTo(0.8, 4);
  });

  it('processes real audio through serial INSERT chains on channel post-eq, tape-playback, and master-bus', () => {
    const sr = 44100;
    const totalLen = getCassettePhysicalLengthMeters('C-60');
    const tape = new SparseTapeMedium(totalLen, TASCAM_244_CASSETTE_FORMAT.nominalSpeedMetersPerSec, sr);
    const totalSamples = 8192;

    // 50 Hz low bass signal on Track 1
    for (let i = 0; i < totalSamples * 2; i++) {
      tape.writeSample(0, i, 0.08 * Math.sin((2 * Math.PI * 50 * i) / sr));
    }

    const renderWithInsertPoint = (pointId: string, processorType: 'bypass' | 'hpf-80hz') => {
      const tr = new TransportEngine(totalLen);
      const k = new Tascam244DspKernel(sr, tape, tr);
      k.setDbxEnabled(false);
      k.setChannelState(0, makeChan(1, { inputSelect: 'tape' }), true);
      for (let c = 1; c < 4; c++) k.setChannelState(c, makeChan((c + 1) as 2 | 3 | 4, { inputSelect: 'off' }), true);

      if (processorType === 'hpf-80hz') {
        const cfg = createDefaultUniversalRoutingConfig(TASCAM_244_CAPABILITIES);
        cfg.processorSlots.push({
          id: 'slot-test-hpf',
          label: 'HPF 280Hz Test',
          processorType: 'hpf-80hz',
          bypassed: false,
          params: { cutoffHz: 280, mix: 1 },
        });
        cfg.connections.push({
          id: 'conn-test-insert',
          type: 'insert',
          sourceNodeId: pointId,
          destinationNodeId: pointId,
          signalType: 'insert-chain',
          channelFormat: pointId.startsWith('master') ? 'stereo' : 'mono',
          conversionMode: 'auto',
          enabled: true,
          virtualExternal: true,
          params: { gain: 1, pan: 0 },
          processorSlotIds: ['slot-test-hpf'],
        });
        k.setUniversalRoutingConfig(cfg, true);
      }

      tr.pressPlay();
      return renderKernelOffline({ kernel: k, totalSamples, blockSize: 256 });
    };

    const dry = renderWithInsertPoint('ch-1:post-eq', 'bypass');
    const hpfPostEq = renderWithInsertPoint('ch-1:post-eq', 'hpf-80hz');
    const hpfTape = renderWithInsertPoint('tape-1:tape-playback', 'hpf-80hz');
    const hpfMaster = renderWithInsertPoint('master:master-bus', 'hpf-80hz');

    const dryRms = rmsSlice(dry.left, 2000, totalSamples);
    expect(rmsSlice(hpfPostEq.left, 2000, totalSamples)).toBeLessThan(dryRms * 0.25);
    expect(rmsSlice(hpfTape.left, 2000, totalSamples)).toBeLessThan(dryRms * 0.25);
    expect(rmsSlice(hpfMaster.left, 2000, totalSamples)).toBeLessThan(dryRms * 0.25);
  });

  it('executes SEND -> FX BUS (Spring Reverb) -> Independent RETURN (Volume, Pan, Mute, Solo, Own Insert)', () => {
    const sr = 44100;
    const totalLen = getCassettePhysicalLengthMeters('C-60');
    const tape = new SparseTapeMedium(totalLen, TASCAM_244_CASSETTE_FORMAT.nominalSpeedMetersPerSec, sr);
    const totalSamples = 16000;

    // Short 1 kHz burst occurring ~1,180 samples into render after 0.20s seek (~8,820 samples), ending ~2,680 samples into render
    for (let i = 10000; i < 11500; i++) {
      tape.writeSample(0, i, 0.12 * Math.sin((2 * Math.PI * 1000 * i) / sr));
    }

    const runScenario = (opts: {
      enableSend: boolean;
      muteReturn1?: boolean;
      panReturn1?: number;
      soloReturn2Only?: boolean;
    }) => {
      const tr = new TransportEngine(totalLen);
      const k = new Tascam244DspKernel(sr, tape, tr);
      k.setDbxEnabled(false);
      k.setChannelState(0, makeChan(1, { inputSelect: 'tape', fader: 0.7 }), true);
      for (let c = 1; c < 4; c++) k.setChannelState(c, makeChan((c + 1) as 2 | 3 | 4, { inputSelect: 'off' }), true);

      const cfg = createDefaultUniversalRoutingConfig(TASCAM_244_CAPABILITIES);
      const fx1Slot = cfg.processorSlots.find((s) => s.id === 'slot-fx1-reverb')!;
      fx1Slot.processorType = 'spring-reverb';
      fx1Slot.label = 'Rack 1 · Reverb Muelles';
      fx1Slot.bypassed = false;
      fx1Slot.params = { ...universalProcessorRegistry.getDefaultParams('spring-reverb'), mix: 1.0 };
      if (opts.enableSend) {
        cfg.connections.push({
          id: 'conn-ch1-send-fx1',
          type: 'send',
          sourceNodeId: 'ch-1',
          destinationNodeId: 'fx-bus-1',
          signalType: 'aux-feed',
          channelFormat: 'stereo',
          conversionMode: 'mono-to-stereo-pan',
          enabled: true,
          virtualExternal: true,
          params: { gain: 1.0, pan: 0 },
        });
      }
      const r1 = cfg.returns.find((r) => r.id === 'return-1')!;
      r1.mute = Boolean(opts.muteReturn1);
      r1.pan = opts.panReturn1 ?? 0;
      r1.volume = 1.0;

      if (opts.soloReturn2Only) {
        const r2 = cfg.returns.find((r) => r.id === 'return-2')!;
        r2.solo = true; // Return 2 has no signal on fx-bus-2, so soloing R2 mutes R1!
      }

      k.setUniversalRoutingConfig(cfg, true);
      tr.pressPlay();
      for (let i = 0; i < 20; i++) tr.step(0.01);
      return renderKernelOffline({ kernel: k, totalSamples, blockSize: 256 });
    };

    const dry = runScenario({ enableSend: false });
    const wetReverb = runScenario({ enableSend: true });
    const mutedRet = runScenario({ enableSend: true, muteReturn1: true });
    const hardRightRet = runScenario({ enableSend: true, panReturn1: 1 });
    const soloOtherRet = runScenario({ enableSend: true, soloReturn2Only: true });

    const dryTail = rmsSlice(dry.left, 6000, 15000);
    // Authentic magnetic tape hiss sits around ~2.25e-5; wet reverb tail is > 0.002 (>100x louder)
    expect(dryTail).toBeLessThan(1e-4);
    expect(rmsSlice(wetReverb.left, 6000, 15000)).toBeGreaterThan(0.002);
    expect(rmsSlice(mutedRet.left, 6000, 15000)).toBeLessThan(1e-4);
    expect(rmsSlice(soloOtherRet.left, 6000, 15000)).toBeLessThan(1e-4);

    // Hard right pan on Return 1 puts reverb tail into Right channel while Left matches dry tape hiss
    expect(rmsSlice(hardRightRet.right, 6000, 15000)).toBeGreaterThan(0.002);
    expect(rmsSlice(hardRightRet.left, 6000, 15000)).toBeLessThan(1e-4);
  });

  it('maintains sample-accurate determinism across arbitrary block sizes with stateful FX active', () => {
    const sr = 44100;
    const totalLen = getCassettePhysicalLengthMeters('C-60');
    const tape = new SparseTapeMedium(totalLen, TASCAM_244_CASSETTE_FORMAT.nominalSpeedMetersPerSec, sr);
    for (let i = 0; i < 12000; i++) {
      tape.writeSample(0, i, 0.06 * Math.sin((2 * Math.PI * 440 * i) / sr));
    }

    const renderWithBlock = (blockSize: number) => {
      const tr = new TransportEngine(totalLen);
      const k = new Tascam244DspKernel(sr, tape, tr);
      k.setChannelState(0, makeChan(1, { inputSelect: 'tape' }), true);
      const cfg = createDefaultUniversalRoutingConfig(TASCAM_244_CAPABILITIES);
      const satSlot = cfg.processorSlots.find((s) => s.id === 'slot-master-sat')!;
      satSlot.bypassed = false;
      satSlot.params = getDefaultParamsForProcessor('case-reel-tape');
      cfg.connections.push({
        id: 'send-det',
        type: 'send',
        sourceNodeId: 'ch-1',
        destinationNodeId: 'fx-bus-2',
        signalType: 'aux-feed',
        channelFormat: 'stereo',
        conversionMode: 'mono-to-stereo-pan',
        enabled: true,
        virtualExternal: true,
        params: { gain: 0.8, pan: 0 },
      });
      k.setUniversalRoutingConfig(cfg, true);
      tr.pressPlay();
      return renderKernelOffline({ kernel: k, totalSamples: 4096, blockSize });
    };

    const ref = renderWithBlock(64);
    for (const bs of [128, 256, 512]) {
      const cand = renderWithBlock(bs);
      let maxDiff = 0;
      for (let i = 0; i < 4096; i++) {
        maxDiff = Math.max(maxDiff, Math.abs(ref.left[i] - cand.left[i]));
      }
      expect(maxDiff).toBeLessThan(1e-6);
    }
  });

  it('routes channels through Subgroup Bus (BUS connection + compressor), Return own insert, and OUTPUT scaling', () => {
    const sr = 44100;
    const totalLen = getCassettePhysicalLengthMeters('C-60');
    const tape = new SparseTapeMedium(totalLen, TASCAM_244_CASSETTE_FORMAT.nominalSpeedMetersPerSec, sr);
    const totalSamples = 8192;

    for (let i = 0; i < totalSamples * 2; i++) {
      tape.writeSample(0, i, 0.09 * Math.sin((2 * Math.PI * 100 * i) / sr));
      tape.writeSample(1, i, 0.09 * Math.sin((2 * Math.PI * 150 * i) / sr));
    }

    const run = (opts: { subCompActive: boolean; returnHpfActive: boolean; outputGain: number }) => {
      const tr = new TransportEngine(totalLen);
      const k = new Tascam244DspKernel(sr, tape, tr);
      k.setDbxEnabled(false);
      // Mute main faders to isolate subgroup + FX return paths cleanly
      k.setChannelState(0, makeChan(1, { inputSelect: 'tape', fader: 0.7 }), true);
      k.setChannelState(1, makeChan(2, { inputSelect: 'tape', fader: 0.7 }), true);
      k.setChannelState(2, makeChan(3, { inputSelect: 'off' }), true);
      k.setChannelState(3, makeChan(4, { inputSelect: 'off' }), true);

      const cfg = createDefaultUniversalRoutingConfig(TASCAM_244_CAPABILITIES);
      // Route CH 1 & CH 2 via BUS connections into subgroup-1
      cfg.connections.push(
        {
          id: 'bus-ch1-sub1',
          type: 'bus',
          sourceNodeId: 'ch-1',
          destinationNodeId: 'subgroup-1',
          signalType: 'bus-sum',
          channelFormat: 'stereo',
          conversionMode: 'mono-to-stereo-pan',
          enabled: true,
          virtualExternal: true,
          params: { gain: 1, pan: 0 },
        },
        {
          id: 'bus-ch2-sub1',
          type: 'bus',
          sourceNodeId: 'ch-2',
          destinationNodeId: 'subgroup-1',
          signalType: 'bus-sum',
          channelFormat: 'stereo',
          conversionMode: 'mono-to-stereo-pan',
          enabled: true,
          virtualExternal: true,
          params: { gain: 1, pan: 0 },
        },
        {
          id: 'send-sub1-fx2',
          type: 'send',
          sourceNodeId: 'subgroup-1',
          destinationNodeId: 'fx-bus-2',
          signalType: 'aux-feed',
          channelFormat: 'stereo',
          conversionMode: 'auto',
          enabled: true,
          virtualExternal: true,
          params: { gain: 0.8, pan: 0 },
        }
      );

      const subComp = cfg.processorSlots.find((s) => s.id === 'slot-sub1-comp')!;
      subComp.bypassed = !opts.subCompActive;
      subComp.params = { thresholdDb: -22, ratio: 8, attackMs: 5, releaseMs: 100, makeupDb: 0, mix: 1 };

      if (opts.returnHpfActive) {
        cfg.processorSlots.push({
          id: 'slot-ret2-hpf',
          label: 'Return 2 HPF',
          processorType: 'hpf-80hz',
          bypassed: false,
          params: { cutoffHz: 320, mix: 1 },
        });
        cfg.returns.find((r) => r.id === 'return-2')!.insertSlotIds.push('slot-ret2-hpf');
      }

      const outConn = cfg.connections.find(
        (c) => c.type === 'output' && c.destinationNodeId === 'output-line'
      )!;
      outConn.params.gain = opts.outputGain;

      k.setUniversalRoutingConfig(cfg, true);
      tr.pressPlay();
      return renderKernelOffline({ kernel: k, totalSamples, blockSize: 256 });
    };

    const base = run({ subCompActive: false, returnHpfActive: false, outputGain: 1 });
    const compressed = run({ subCompActive: true, returnHpfActive: true, outputGain: 1 });
    const attenuated = run({ subCompActive: false, returnHpfActive: false, outputGain: 0 });

    expect(rmsSlice(base.left, 2000, totalSamples)).toBeGreaterThan(0.03);
    expect(rmsSlice(compressed.left, 2000, totalSamples)).toBeLessThan(
      rmsSlice(base.left, 2000, totalSamples) * 0.85
    );
    expect(rmsSlice(attenuated.left, 2000, totalSamples)).toBeLessThan(1e-6);
  });

  it('supports pre/post-fader AND pre/post-insert taps on channel sends independently', () => {
    const sr = 44100;
    const totalLen = getCassettePhysicalLengthMeters('C-60');
    const tape = new SparseTapeMedium(totalLen, TASCAM_244_CASSETTE_FORMAT.nominalSpeedMetersPerSec, sr);
    const totalSamples = 8192;

    // 50 Hz bass sine on Track 1
    for (let i = 0; i < totalSamples * 2; i++) {
      tape.writeSample(0, i, 0.08 * Math.sin((2 * Math.PI * 50 * i) / sr));
    }

    const runTapTest = (opts: {
      fader: number;
      preFader: boolean;
      insertTap: 'pre-insert' | 'post-insert';
    }) => {
      const tr = new TransportEngine(totalLen);
      const k = new Tascam244DspKernel(sr, tape, tr);
      k.setDbxEnabled(false);
      // Pan/Mute main bus out via busL/R off & we'll mute channel from main via fader=0 on pre-fader tests,
      // or isolate by placing ch-1 HPF at post-preamp and measuring output through a flat auxiliary bus -> Master.
      // Use fader=0 when testing pre-fader; for post-fader, compare fader=0 vs fader=0.7 with HPF active!
      k.setChannelState(0, makeChan(1, { inputSelect: 'tape', fader: opts.fader }), true);
      for (let c = 1; c < 4; c++) k.setChannelState(c, makeChan((c + 1) as 2 | 3 | 4, { inputSelect: 'off' }), true);

      const cfg = createDefaultUniversalRoutingConfig(TASCAM_244_CAPABILITIES);
      // Insert aggressive 300 Hz HPF at ch-1:post-preamp
      const ch1Slot = cfg.processorSlots.find((s) => s.id === 'slot-ch1-access')!;
      ch1Slot.processorType = 'hpf-80hz';
      ch1Slot.bypassed = false;
      ch1Slot.params = { cutoffHz: 300, mix: 1 };

      // Mute machine-bus-l/r? Better: route send into aux-bus-1 (which has flat bypass chain -> master-bus)
      // Wait: direct ch-1 -> busL still goes to master unless fader=0; for post-fader fader=0.7 we turn off main line gain?
      // No: measure signal difference on a flat FX return-1 (`fx-bus-1` using bypass slot) while comparing fader=0 & fader=0.7!
      const fx1Slot = cfg.processorSlots.find((s) => s.id === 'slot-fx1-reverb')!;
      fx1Slot.processorType = 'bypass';
      fx1Slot.bypassed = false;
      cfg.returns.find((r) => r.id === 'return-1')!.volume = 1.0;

      cfg.connections.push({
        id: 'send-tap-test',
        type: 'send',
        sourceNodeId: 'ch-1',
        destinationNodeId: 'fx-bus-1',
        signalType: 'aux-feed',
        channelFormat: 'stereo',
        conversionMode: 'mono-to-stereo-pan',
        enabled: true,
        virtualExternal: true,
        params: {
          gain: 1.0,
          pan: 0,
          preFader: opts.preFader,
          insertTap: opts.insertTap,
        },
      });

      k.setUniversalRoutingConfig(cfg, true);
      tr.pressPlay();
      return renderKernelOffline({ kernel: k, totalSamples, blockSize: 256 });
    };

    const preFaderPreInsert = runTapTest({ fader: 0, preFader: true, insertTap: 'pre-insert' });
    const preFaderPostInsert = runTapTest({ fader: 0, preFader: true, insertTap: 'post-insert' });
    const postFaderZero = runTapTest({ fader: 0, preFader: false, insertTap: 'pre-insert' });
    const postFaderOpenPreInsert = runTapTest({ fader: 0.7, preFader: false, insertTap: 'pre-insert' });
    const postFaderOpenPostInsert = runTapTest({ fader: 0.7, preFader: false, insertTap: 'post-insert' });

    // Pre-fader + pre-insert bypasses BOTH fader=0 AND 300 Hz HPF insert (~0.0295 RMS after pan=0)
    expect(rmsSlice(preFaderPreInsert.left, 2000, totalSamples)).toBeGreaterThan(0.02);
    // Pre-fader + post-insert passes fader=0, gets heavily filtered by 300 Hz HPF insert
    expect(rmsSlice(preFaderPostInsert.left, 2000, totalSamples)).toBeLessThan(
      rmsSlice(preFaderPreInsert.left, 2000, totalSamples) * 0.25
    );
    // Post-fader with fader=0 emits silence
    expect(rmsSlice(postFaderZero.left, 2000, totalSamples)).toBeLessThan(1e-4);
    // Post-fader open: pre-insert carries full 50 Hz contribution while post-insert has only HPF-attenuated channel
    expect(rmsSlice(postFaderOpenPreInsert.left, 2000, totalSamples)).toBeGreaterThan(
      rmsSlice(postFaderOpenPostInsert.left, 2000, totalSamples) * 2.5
    );
  });

  it('chains Return -> another FX Bus -> Return 2 -> Master and supports multiple instances, reordering, and whole-chain bypass', () => {
    const sr = 44100;
    const engine = new UniversalRoutingEngine(sr, TASCAM_244_CAPABILITIES);
    const cfg = createDefaultUniversalRoutingConfig(TASCAM_244_CAPABILITIES);

    // Clear reverb/delay and wire a pure test on return-1 -> fx-bus-2 -> return-2 -> master-bus
    const fx1Slot = cfg.processorSlots.find((s) => s.id === 'slot-fx1-reverb')!;
    fx1Slot.processorType = 'bypass';
    fx1Slot.bypassed = false;
    const fx2Slot = cfg.processorSlots.find((s) => s.id === 'slot-fx2-delay')!;
    fx2Slot.processorType = 'parametric-bus-eq';
    fx2Slot.bypassed = false;
    fx2Slot.params = { lowFreqHz: 100, lowGainDb: 6, highFreqHz: 5000, highGainDb: 0, mix: 1 };

    // Add second instance of parametric-bus-eq on fx-bus-2
    cfg.processorSlots.push({
      id: 'slot-fx2-eq-2',
      label: 'EQ 2',
      processorType: 'parametric-bus-eq',
      bypassed: false,
      params: { lowFreqHz: 100, lowGainDb: 6, highFreqHz: 5000, highGainDb: 0, mix: 1 },
    });
    const fx2 = cfg.buses.find((b) => b.id === 'fx-bus-2')!;
    fx2.insertSlotIds.push('slot-fx2-eq-2');

    const r1 = cfg.returns.find((r) => r.id === 'return-1')!;
    r1.volume = 1.0;
    r1.destinationNodeId = 'fx-bus-2'; // Return-to-Bus chaining!
    const r2 = cfg.returns.find((r) => r.id === 'return-2')!;
    r2.volume = 1.0;

    cfg.connections.push({
      id: 'send-ch1-fx1',
      type: 'send',
      sourceNodeId: 'ch-1',
      destinationNodeId: 'fx-bus-1',
      signalType: 'aux-feed',
      channelFormat: 'stereo',
      conversionMode: 'auto',
      enabled: true,
      virtualExternal: true,
      params: { gain: 1.0, pan: 0 },
    });

    engine.applyConfig(cfg, true);

    // Pump 100 Hz sine through ch-1 -> fx-bus-1 -> return-1 -> fx-bus-2 (2x EQ +6dB each) -> return-2
    let sumSqTwoEq = 0;
    for (let i = 0; i < 4096; i++) {
      const s = 0.1 * Math.sin((2 * Math.PI * 100 * i) / sr);
      engine.beginSampleFrame();
      engine.emitSourceSignalSample('ch-1', s, s, 'mono');
      const out = engine.processUniversalBusesAndReturnsSample();
      if (i > 2000) sumSqTwoEq += out.auxReturnL * out.auxReturnL;
    }
    const rmsTwoEq = Math.sqrt(sumSqTwoEq / 2096);

    // Whole-chain bypass on fx-bus-2 drops boost back down cleanly
    fx2.chainBypassed = true;
    engine.applyConfig(cfg, true);
    let sumSqBypassed = 0;
    for (let i = 0; i < 4096; i++) {
      const s = 0.1 * Math.sin((2 * Math.PI * 100 * i) / sr);
      engine.beginSampleFrame();
      engine.emitSourceSignalSample('ch-1', s, s, 'mono');
      const out = engine.processUniversalBusesAndReturnsSample();
      if (i > 2000) sumSqBypassed += out.auxReturnL * out.auxReturnL;
    }
    const rmsBypassed = Math.sqrt(sumSqBypassed / 2096);
    expect(rmsTwoEq).toBeGreaterThan(rmsBypassed * 2.2);

    // Verify reordering: Soft Limiter -> EQ(+12dB) leaves signal below limiter threshold then boosts 4x,
    // whereas EQ(+12dB) -> Soft Limiter slams the boosted signal into the limiter ceiling!
    const ordA = createDefaultUniversalRoutingConfig(TASCAM_244_CAPABILITIES);
    ordA.processorSlots.push(
      {
        id: 'ord-lim',
        label: 'Limiter',
        processorType: 'soft-limiter',
        bypassed: false,
        params: { thresholdMult: 1.0, drive: 1.0, lookaheadMs: 0, mix: 1 },
      },
      {
        id: 'ord-eq',
        label: 'EQ Boost',
        processorType: 'parametric-bus-eq',
        bypassed: false,
        params: { lowFreqHz: 100, lowGainDb: 12, highFreqHz: 5000, highGainDb: 0, mix: 1 },
      }
    );
    const mConnA = ordA.connections.find((c) => c.sourceNodeId === 'master:master-bus')!;
    mConnA.processorSlotIds = ['ord-lim', 'ord-eq'];

    const ordB = JSON.parse(JSON.stringify(ordA)) as typeof ordA;
    ordB.connections.find((c) => c.sourceNodeId === 'master:master-bus')!.processorSlotIds = [
      'ord-eq',
      'ord-lim',
    ];

    const runOrder = (c: typeof ordA) => {
      const eng = new UniversalRoutingEngine(sr, TASCAM_244_CAPABILITIES, c);
      const out = { left: 0, right: 0 };
      let sq = 0;
      for (let i = 0; i < 4096; i++) {
        const s = 0.08 * Math.sin((2 * Math.PI * 100 * i) / sr);
        eng.processMasterChainSample(s, s, out);
        if (i > 2000) sq += out.left * out.left;
      }
      return Math.sqrt(sq / 2096);
    };

    expect(runOrder(ordA)).toBeGreaterThan(runOrder(ordB) * 1.5);
  });

  it('allows adding custom DSP plugins via DspProcessorRegistry without modifying routing code & preserves Master stereo + I/O meters', () => {
    const sr = 44100;
    const customRegistry = new DspProcessorRegistry();
    // Copy defaults and register a brand-new plugin
    for (const d of universalProcessorRegistry.listDescriptors()) {
      customRegistry.register({
        descriptor: d,
        createInstance: (sRate, p) => universalProcessorRegistry.create(d.type, sRate, p),
      });
    }

    const LATENCY_SAMPLES = 48;
    customRegistry.register({
      descriptor: {
        type: 'custom-delay-half',
        name: 'Custom Half-Gain PDC Test',
        category: 'utility',
        description: 'Custom plugin for decoupling and PDC testing.',
        stereoCapable: true,
        defaultLatencySamples: LATENCY_SAMPLES,
        params: [{ key: 'gain', label: 'Gain', min: 0, max: 2, step: 0.1, defaultValue: 0.5, unit: '×' }],
      },
      createInstance: (sRate, params): DspProcessorInstance => {
        const ringL = new Float32Array(LATENCY_SAMPLES + 1);
        const ringR = new Float32Array(LATENCY_SAMPLES + 1);
        let idx = 0;
        let g = params?.gain ?? 0.5;
        return {
          sampleRate: sRate,
          getType: () => 'custom-delay-half',
          getLatencySamples: () => LATENCY_SAMPLES,
          configure: (_t, nextP) => {
            if (nextP?.gain !== undefined) g = nextP.gain;
          },
          reset: () => {
            ringL.fill(0);
            ringR.fill(0);
            idx = 0;
          },
          processStereo: (inL: number, inR: number, out: StereoSamplePair) => {
            ringL[idx] = inL * g;
            ringR[idx] = inR * g;
            const rIdx = (idx + 1) % (LATENCY_SAMPLES + 1);
            out.left = ringL[rIdx];
            out.right = ringR[rIdx];
            idx = rIdx;
          },
        };
      },
    });

    const cfg = createDefaultUniversalRoutingConfig(TASCAM_244_CAPABILITIES, customRegistry);
    cfg.processorSlots.push({
      id: 'slot-custom-sub',
      label: 'Custom Plugin',
      processorType: 'custom-delay-half',
      bypassed: false,
      params: { gain: 0.5 },
    });
    cfg.buses.find((b) => b.id === 'subgroup-1')!.insertSlotIds = ['slot-custom-sub'];
    // Send ch-1 into subgroup-1
    cfg.connections.push({
      id: 'bus-ch1-sub-pdc',
      type: 'bus',
      sourceNodeId: 'ch-1',
      destinationNodeId: 'subgroup-1',
      signalType: 'bus-sum',
      channelFormat: 'stereo',
      conversionMode: 'auto',
      enabled: true,
      virtualExternal: true,
      params: { gain: 1, pan: 0 },
    });

    // Enable Master saturator with -6 dB output to test I/O telemetry + stereo separation
    const mSat = cfg.processorSlots.find((s) => s.id === 'slot-master-sat')!;
    mSat.processorType = 'tape-saturator';
    mSat.bypassed = false;
    mSat.params = { drive: 1.0, biasColor: 0, outputDb: -6, mix: 1 };

    const eng = new UniversalRoutingEngine(sr, TASCAM_244_CAPABILITIES, cfg, customRegistry);
    expect(eng.getMaxParallelLatencySamples()).toBe(LATENCY_SAMPLES);

    // Parallel Delay Compensation test: impulse at t=10 arrives on BOTH mainBusCompensator and subgroup-1 on exact same sample!
    const mainScratch: StereoSamplePair = { left: 0, right: 0 };
    let mainPeakSample = -1;
    let subPeakSample = -1;

    for (let i = 0; i < 200; i++) {
      const imp = i === 10 ? 1.0 : 0.0;
      eng.beginSampleFrame();
      eng.emitSourceSignalSample('ch-1', imp, imp, 'mono');
      const uOut = eng.processUniversalBusesAndReturnsSample();
      eng.compensateMainBusPair(imp, imp, mainScratch);
      if (mainScratch.left > 0.5) mainPeakSample = i;
      if (uOut.subgroupMasterL > 0.2) subPeakSample = i;
    }

    expect(mainPeakSample).toBe(10 + LATENCY_SAMPLES);
    expect(subPeakSample).toBe(10 + LATENCY_SAMPLES);

    // Master stereo image preservation + input/output meter divergence
    const mOut: StereoSamplePair = { left: 0, right: 0 };
    for (let i = 0; i < 1000; i++) {
      eng.processMasterChainSample(0.4, 0, mOut);
    }
    expect(Math.abs(mOut.right)).toBeLessThan(1e-6); // Pure left input stays pure left!
    const tel = eng.getMasterTelemetryLevels();
    expect(tel.inputL).toBeGreaterThan(tel.outputL * 1.5);
    expect(tel.inputR).toBeLessThan(1e-6);
  });

  it('rejects invalid/cyclic connections, prevents runaway feedback, ramps clicks smoothly, and prunes unused DSP slots', () => {
    const sr = 44100;
    const cfg = createDefaultUniversalRoutingConfig(TASCAM_244_CAPABILITIES);
    const eng = new UniversalRoutingEngine(sr, TASCAM_244_CAPABILITIES, cfg);

    // 1. Validation rejections
    expect(
      validateRoutingConnection(TASCAM_244_CAPABILITIES, cfg, {
        type: 'send',
        sourceNodeId: 'ch-1',
        destinationNodeId: 'ch-1',
        signalType: 'aux-feed',
        channelFormat: 'stereo',
        conversionMode: 'auto',
        enabled: true,
        virtualExternal: true,
        params: { gain: 1, pan: 0 },
      }).valid
    ).toBe(false);

    expect(
      validateRoutingConnection(TASCAM_244_CAPABILITIES, cfg, {
        type: 'send',
        sourceNodeId: 'output-line',
        destinationNodeId: 'fx-bus-1',
        signalType: 'aux-feed',
        channelFormat: 'stereo',
        conversionMode: 'auto',
        enabled: true,
        virtualExternal: true,
        params: { gain: 1, pan: 0 },
      }).valid
    ).toBe(false);

    expect(
      validateRoutingConnection(TASCAM_244_CAPABILITIES, cfg, {
        type: 'send',
        sourceNodeId: 'fx-bus-1',
        destinationNodeId: 'ch-1',
        signalType: 'aux-feed',
        channelFormat: 'stereo',
        conversionMode: 'auto',
        enabled: true,
        virtualExternal: true,
        params: { gain: 1, pan: 0 },
      }).valid
    ).toBe(false);

    // Multi-hop cycle: return-1 (receives fx-bus-1) -> send to fx-bus-1
    expect(
      validateRoutingConnection(TASCAM_244_CAPABILITIES, cfg, {
        type: 'send',
        sourceNodeId: 'return-1',
        destinationNodeId: 'fx-bus-1',
        signalType: 'aux-feed',
        channelFormat: 'stereo',
        conversionMode: 'auto',
        enabled: true,
        virtualExternal: true,
        params: { gain: 1, pan: 0 },
      }).valid
    ).toBe(false);

    // Sanitizer disables cyclic connection cleanly instead of throwing
    const dirtyCfg = createDefaultUniversalRoutingConfig(TASCAM_244_CAPABILITIES);
    dirtyCfg.connections.push({
      id: 'bad-cycle',
      type: 'send',
      sourceNodeId: 'return-1',
      destinationNodeId: 'fx-bus-1',
      signalType: 'aux-feed',
      channelFormat: 'stereo',
      conversionMode: 'auto',
      enabled: true,
      virtualExternal: true,
      params: { gain: 1, pan: 0 },
    });
    const sanitized = sanitizeRoutingGraph(TASCAM_244_CAPABILITIES, dirtyCfg);
    expect(sanitized.config.connections.find((c) => c.id === 'bad-cycle')?.enabled).toBe(false);
    expect(sanitized.warnings.length).toBeGreaterThan(0);

    // 2. Stability guard handles NaN & extreme runaway peaks
    expect(applyStabilityGuard(Number.NaN)).toBe(0);
    expect(applyStabilityGuard(1000)).toBeLessThanOrEqual(2.5);
    expect(applyStabilityGuard(0.5)).toBe(0.5);

    // 3. Click-free ramp when toggling a SEND on live (immediate = false)
    const liveCfg = createDefaultUniversalRoutingConfig(TASCAM_244_CAPABILITIES);
    const fx1Slot = liveCfg.processorSlots.find((s) => s.id === 'slot-fx1-reverb')!;
    fx1Slot.processorType = 'bypass';
    fx1Slot.bypassed = false;
    liveCfg.returns.find((r) => r.id === 'return-1')!.volume = 1.0;
    liveCfg.connections.push({
      id: 'live-send',
      type: 'send',
      sourceNodeId: 'ch-1',
      destinationNodeId: 'fx-bus-1',
      signalType: 'aux-feed',
      channelFormat: 'stereo',
      conversionMode: 'auto',
      enabled: false,
      virtualExternal: true,
      params: { gain: 1.0, pan: 0 },
    });
    eng.applyConfig(liveCfg, true);

    // Now enable live without resetting state (immediate = false)
    liveCfg.connections.find((c) => c.id === 'live-send')!.enabled = true;
    eng.applyConfig(liveCfg, false);

    const firstSampleOut: number[] = [];
    for (let i = 0; i < 1600; i++) {
      eng.beginSampleFrame();
      eng.emitSourceSignalSample('ch-1', 1.0, 1.0, 'mono');
      const u = eng.processUniversalBusesAndReturnsSample();
      firstSampleOut.push(u.auxReturnL);
    }
    // Sample 0 must be tiny (< 0.02, NOT an abrupt 1.0 click!), ramping steadily upward through ~12ms RC curve
    expect(firstSampleOut[0]).toBeLessThan(0.02);
    expect(firstSampleOut[500]).toBeGreaterThan(0.35);
    expect(firstSampleOut[1500]).toBeGreaterThan(0.65);

    // 4. Resource pruning when unlinking active slots
    for (const sid of ['slot-master-eq', 'slot-master-sat', 'slot-master-3'] as const) {
      const mSlot = liveCfg.processorSlots.find((s) => s.id === sid)!;
      if (mSlot.processorType === 'bypass') {
        mSlot.processorType = 'hpf-80hz';
        mSlot.params = getDefaultParamsForProcessor('hpf-80hz');
      }
      mSlot.bypassed = false;
    }
    eng.applyConfig(liveCfg, false);
    const countBefore = eng.getActiveProcessorPoolCount();
    expect(countBefore).toBeGreaterThanOrEqual(3);
    liveCfg.connections.find((c) => c.sourceNodeId === 'master:master-bus')!.processorSlotIds = [];
    liveCfg.processorSlots = liveCfg.processorSlots.filter(
      (s) => s.id !== 'slot-master-eq' && s.id !== 'slot-master-sat' && s.id !== 'slot-master-3'
    );
    eng.applyConfig(liveCfg, false);
    expect(eng.getActiveProcessorPoolCount()).toBe(countBefore - 3);
  });

  it('Section 9: isolates monitoring FX & Master inserts from recorded magnetic tape while allowing explicit bus-to-track recording', () => {
    const sr = 44100;
    const totalLen = getCassettePhysicalLengthMeters('C-60');
    const tape = new SparseTapeMedium(
      totalLen,
      TASCAM_244_CASSETTE_FORMAT.nominalSpeedMetersPerSec,
      sr
    );

    // Render 24000 samples (~0.54s) starting at 0m: 80 Hz tone burst between samples 10000..13000
    const totalSamples = 24000;
    const ch1Input = new Float32Array(totalSamples);
    for (let i = 10000; i < 13000; i++) {
      ch1Input[i] = 0.6 * Math.sin((2 * Math.PI * 80 * i) / sr);
    }
    const zeroBuf = new Float32Array(totalSamples);

    const recTr = new TransportEngine(totalLen);
    const recKernel = new Tascam244DspKernel(sr, tape, recTr);
    recKernel.setDbxEnabled(false);
    recKernel.setRecordingMode('sync');
    recKernel.setMonitoringMode('remix');
    // Route CH 1 mic-line -> Bus L -> Track 1
    recKernel.setChannelState(
      0,
      makeChan(1, { inputSelect: 'mic-line', fader: 0.8, busLAssign: 1 }),
      true
    );
    for (let c = 1; c < 4; c++) {
      recKernel.setChannelState(
        c,
        makeChan((c + 1) as 2 | 3 | 4, { inputSelect: 'off' }),
        true
      );
    }

    // Active Monitoring Reverb on fx-bus-1 + Aggressive 320Hz HPF on Master + Subgroup-1 -> Track 2 explicit record
    const cfg = createDefaultUniversalRoutingConfig(TASCAM_244_CAPABILITIES);
    const fx1Slot = cfg.processorSlots.find((s) => s.id === 'slot-fx1-reverb')!;
    fx1Slot.processorType = 'spring-reverb';
    fx1Slot.label = 'Rack 1 · Reverb Muelles';
    fx1Slot.bypassed = false;
    fx1Slot.params = { ...universalProcessorRegistry.getDefaultParams('spring-reverb'), mix: 1.0 };
    cfg.connections.push(
      {
        id: 'send-rec-mon-reverb',
        type: 'send',
        sourceNodeId: 'ch-1',
        destinationNodeId: 'fx-bus-1',
        signalType: 'aux-feed',
        channelFormat: 'stereo',
        conversionMode: 'mono-to-stereo-pan',
        enabled: true,
        virtualExternal: true,
        params: { gain: 1.2, pan: 0 },
      },
      {
        id: 'bus-explicit-track2',
        type: 'bus',
        sourceNodeId: 'ch-1',
        destinationNodeId: 'subgroup-1',
        signalType: 'bus-sum',
        channelFormat: 'stereo',
        conversionMode: 'auto',
        enabled: true,
        virtualExternal: true,
        params: { gain: 0.9, pan: 0 },
      }
    );
    cfg.returns.find((r) => r.id === 'return-1')!.volume = 1.2;
    cfg.buses.find((b) => b.id === 'subgroup-1')!.assignToRecordTrack = 2;
    cfg.processorSlots.push({
      id: 'slot-master-hpf-isolation',
      label: 'Master HPF 320Hz',
      processorType: 'hpf-80hz',
      bypassed: false,
      params: { cutoffHz: 320, mix: 1 },
    });
    cfg.connections
      .find((c) => c.sourceNodeId === 'master:master-bus')!
      .processorSlotIds!.push('slot-master-hpf-isolation');

    recKernel.setUniversalRoutingConfig(cfg, true);
    recTr.pressRecord();

    const recRender = renderKernelOffline({
      kernel: recKernel,
      totalSamples,
      blockSize: 256,
      inputs: [ch1Input, zeroBuf, zeroBuf, zeroBuf],
    });

    // Monitor output hears the Spring Reverb tail well after the 80 Hz input burst ends (samples 15000..23000)
    expect(rmsSlice(recRender.left, 15000, 23000)).toBeGreaterThan(0.002);

    // Rewind fresh transport to 0m and play back Track 1 DRY (no routing FX) using identical startup trajectory
    const pbTr = new TransportEngine(totalLen);
    const pbKernel = new Tascam244DspKernel(sr, tape, pbTr);
    pbKernel.setDbxEnabled(false);
    pbKernel.setChannelState(0, makeChan(1, { inputSelect: 'tape', fader: 0.8 }), true);
    pbKernel.setChannelState(1, makeChan(2, { inputSelect: 'off' }), true);
    pbKernel.setChannelState(2, makeChan(3, { inputSelect: 'off' }), true);
    pbKernel.setChannelState(3, makeChan(4, { inputSelect: 'off' }), true);
    pbTr.pressPlay();

    const dryTrack1 = renderKernelOffline({
      kernel: pbKernel,
      totalSamples,
      blockSize: 256,
    });

    // Recorded Track 1 contains strong 80 Hz burst (not filtered out by Master 320 Hz HPF!)
    expect(rmsSlice(dryTrack1.left, 10200, 12800)).toBeGreaterThan(0.04);
    // Recorded Track 1 does NOT have monitoring reverb tail baked onto tape
    // (only sub-millivolt subsonic RC discharge from physical AC coupling C102 after hard-gated burst)
    const monTailRms = rmsSlice(recRender.left, 15000, 23000);
    const dryTailRms = rmsSlice(dryTrack1.left, 15000, 23000);
    expect(dryTailRms).toBeLessThan(1e-3);
    expect(dryTailRms).toBeLessThan(monTailRms * 0.35);

    // Check Track 2 received the explicit subgroup-1 recording signal
    let t2Peak = 0;
    for (let k = 0; k < totalSamples; k++) {
      t2Peak = Math.max(t2Peak, Math.abs(tape.readSample(1, k)));
    }
    expect(t2Peak).toBeGreaterThan(0.02);
  });

  it('Section 11: applies incremental parameter/send/return/bus updates without rebuilding or resetting live DSP tail state', () => {
    const sr = 44100;
    const cfg = createDefaultUniversalRoutingConfig(TASCAM_244_CAPABILITIES);
    const fx1Slot = cfg.processorSlots.find((s) => s.id === 'slot-fx1-reverb')!;
    fx1Slot.processorType = 'spring-reverb';
    fx1Slot.label = 'Rack 1 · Reverb Muelles';
    fx1Slot.bypassed = false;
    fx1Slot.params = { ...universalProcessorRegistry.getDefaultParams('spring-reverb'), mix: 1.0 };
    cfg.connections.push({
      id: 'send-inc-fx1',
      type: 'send',
      sourceNodeId: 'ch-1',
      destinationNodeId: 'fx-bus-1',
      signalType: 'aux-feed',
      channelFormat: 'stereo',
      conversionMode: 'auto',
      enabled: true,
      virtualExternal: true,
      params: { gain: 1.0, pan: 0 },
    });
    cfg.returns.find((r) => r.id === 'return-1')!.volume = 1.0;

    const eng = new UniversalRoutingEngine(sr, TASCAM_244_CAPABILITIES, cfg);
    const poolCountBefore = eng.getActiveProcessorPoolCount();

    // Excite spring reverb tank for 1500 samples
    for (let i = 0; i < 1500; i++) {
      const s = i < 400 ? 0.35 * Math.sin((2 * Math.PI * 660 * i) / sr) : 0;
      eng.beginSampleFrame();
      eng.emitSourceSignalSample('ch-1', s, s, 'mono');
      eng.processUniversalBusesAndReturnsSample();
    }

    // Mutate parameters & return pan incrementally while reverb tail is ringing
    expect(eng.updateSlotParameters('slot-fx1-reverb', { damping: 0.22, decay: 0.78 })).toBe(true);
    expect(eng.updateReturnState('return-1', { pan: 0.5, volume: 1.1 })).toBe(true);
    expect(eng.updateConnectionParams('send-inc-fx1', { gain: 0.8 })).toBe(true);
    expect(eng.updateBusState('fx-bus-1', { gain: 1.0 })).toBe(true);
    expect(eng.getActiveProcessorPoolCount()).toBe(poolCountBefore);

    // Reverb buffer MUST NOT be zeroed out by incremental updates — tail keeps ringing right away!
    let tailEnergy = 0;
    for (let i = 0; i < 200; i++) {
      eng.beginSampleFrame();
      eng.emitSourceSignalSample('ch-1', 0, 0, 'mono');
      const u = eng.processUniversalBusesAndReturnsSample();
      tailEnergy += u.auxReturnR * u.auxReturnR;
    }
    expect(Math.sqrt(tailEnergy / 200)).toBeGreaterThan(0.005);
  });

  it(
    'Section 12: persists full routing topology, custom buses/returns, slot order, parameters, and bypasses across portable session save/reload',
    () => {
      const engine1 = new AudioEngine();
      engine1.insertNewBlankCassette({
        label: 'Persist Test C60',
        formulationId: 'tdk-sa',
        lengthCode: 'C-60',
      });
      const snap1 = engine1.getSnapshot();
      const cfg = JSON.parse(JSON.stringify(snap1.universalRouting)) as typeof snap1.universalRouting;

      // Customize topology deeply
      cfg.buses.push({
        id: 'sub-custom-persist',
        label: 'Subgrupo Voces Persistido',
        category: 'subgroup',
        channelFormat: 'stereo',
        assignToRecordTrack: null,
        targetNodeId: 'master-bus',
        gain: 0.92,
        pan: -0.15,
        muted: false,
        chainBypassed: false,
        insertSlotIds: ['slot-persist-comp'],
        virtualExternal: true,
      });
      cfg.processorSlots.push(
        {
          id: 'slot-persist-comp',
          label: 'Opto Sub',
          processorType: 'opto-compressor',
          bypassed: false,
          params: { thresholdDb: -16, ratio: 5, attackMs: 12, releaseMs: 120, makeupDb: 3, mix: 1 },
        },
        {
          id: 'slot-persist-eq-2',
          label: 'Master EQ Extra',
          processorType: 'parametric-bus-eq',
          bypassed: true,
          params: { lowFreqHz: 95, lowGainDb: 5.5, highFreqHz: 6000, highGainDb: -2, mix: 0.8 },
        }
      );
      cfg.returns.push({
        id: 'return-custom-persist',
        label: 'RTN Persistido',
        sourceBusId: 'fx-bus-2',
        destinationNodeId: 'sub-custom-persist',
        channelFormat: 'stereo',
        volume: 0.88,
        pan: 0.42,
        mute: false,
        solo: false,
        chainBypassed: false,
        insertSlotIds: [],
      });
      cfg.connections.push({
        id: 'send-ch2-persist',
        type: 'send',
        sourceNodeId: 'ch-2',
        destinationNodeId: 'fx-bus-2',
        signalType: 'aux-feed',
        channelFormat: 'stereo',
        conversionMode: 'mono-to-stereo-pan',
        enabled: true,
        virtualExternal: true,
        params: { gain: 0.65, pan: -0.35, preFader: true, insertTap: 'pre-insert' },
      });

      const masterConn = cfg.connections.find((c) => c.sourceNodeId === 'master:master-bus')!;
      // Reorder Master slots: sat first -> eq -> new bypassed eq-2
      masterConn.processorSlotIds = ['slot-master-sat', 'slot-master-eq', 'slot-persist-eq-2'];
      const mSat = cfg.processorSlots.find((s) => s.id === 'slot-master-sat')!;
      mSat.processorType = 'tape-saturator';
      mSat.bypassed = false;
      mSat.params = { drive: 3.1, biasColor: 0.4, outputDb: -1.5, mix: 0.9 };

      engine1.updateUniversalRouting(cfg);

      // Export portable package (JSON round-trip identical to IndexedDB storage cloning)
      const exportedJson = exportPortableSessionPackage(
        engine1.getSnapshot().session,
        engine1.getCassetteBundle()
      );
      const parsed = parsePortableSessionPackage(exportedJson);

      // Restore into a completely fresh AudioEngine instance
      const engine2 = new AudioEngine();
      engine2.loadFullSession(parsed.session, parsed.cassette);

      const restoredRouting = engine2.getSnapshot().universalRouting;
      expect(restoredRouting.buses.find((b) => b.id === 'sub-custom-persist')?.gain).toBeCloseTo(
        0.92,
        5
      );
      expect(
        restoredRouting.returns.find((r) => r.id === 'return-custom-persist')?.destinationNodeId
      ).toBe('sub-custom-persist');
      expect(
        restoredRouting.returns.find((r) => r.id === 'return-custom-persist')?.pan
      ).toBeCloseTo(0.42, 5);

      const restoredSend = restoredRouting.connections.find((c) => c.id === 'send-ch2-persist')!;
      expect(restoredSend.params.preFader).toBe(true);
      expect(restoredSend.params.insertTap).toBe('pre-insert');
      expect(restoredSend.params.gain).toBeCloseTo(0.65, 5);

      const restoredMasterSlots = restoredRouting.connections.find(
        (c) => c.sourceNodeId === 'master:master-bus'
      )!.processorSlotIds;
      expect(restoredMasterSlots).toEqual([
        'slot-master-sat',
        'slot-master-eq',
        'slot-persist-eq-2',
      ]);
      expect(
        restoredRouting.processorSlots.find((s) => s.id === 'slot-persist-eq-2')?.bypassed
      ).toBe(true);
      expect(
        restoredRouting.processorSlots.find((s) => s.id === 'slot-master-sat')?.params.drive
      ).toBeCloseTo(3.1, 5);
    },
    15000
  );

  it('Optimización 02: no instancia procesadores ni reserva buffers en bypass, activa bajo demanda, preserva parámetros y mantiene colas activas', () => {
    const sr = 48000;
    ensureBuiltinUniversalProcessorsRegistered();
    let registryCreateCount = 0;
    const createdTypes: string[] = [];
    const trackedRegistry = Object.create(universalProcessorRegistry) as DspProcessorRegistry;
    trackedRegistry.create = (type, sampleRateArg, params) => {
      registryCreateCount += 1;
      createdTypes.push(type);
      return universalProcessorRegistry.create(type, sampleRateArg, params);
    };

    // 1. Default config (todos los slots en bypass o tipo 'bypass') -> 0 instancias DSP y 0 buffers PDC
    const defaultCfg = createDefaultUniversalRoutingConfig(TASCAM_244_CAPABILITIES, trackedRegistry);
    const eng = new UniversalRoutingEngine(sr, TASCAM_244_CAPABILITIES, defaultCfg, trackedRegistry);
    expect(eng.getActiveProcessorPoolCount()).toBe(0);
    expect(eng.getAllocatedPdcBufferCount()).toBe(0);
    expect(registryCreateCount).toBe(0);

    // 2. Instancia directa en bypass / 'bypass' no reserva sub-motores ni scratch arrays
    const directBypass = new UniversalDspProcessorInstance(sr, 'bypass') as unknown as {
      springL: unknown;
      combBufL: unknown;
      delayBufL: unknown;
      blockScratchDryL: unknown;
      blockScratchDryR: unknown;
      configure: (
        type: 'spring-reverb',
        params: Record<string, number>,
        bypassed: boolean,
        immediate: boolean
      ) => void;
    };
    expect(directBypass.combBufL).toBeNull();
    expect(directBypass.blockScratchDryL).toBeNull();
    expect(directBypass.blockScratchDryR).toBeNull();
    directBypass.configure('spring-reverb', { decay: 0.9, tone: 0.6, mix: 1 }, true, true);
    expect(directBypass.combBufL).toBeNull();
    expect(directBypass.blockScratchDryL).toBeNull();

    // 3. Cadenas completas en bypass (insert, bus, return) no instancian sus slots aunque bypassed=false
    const chainBypassCfg = createDefaultUniversalRoutingConfig(
      TASCAM_244_CAPABILITIES,
      trackedRegistry
    );
    const ch1Slot = chainBypassCfg.processorSlots.find((s) => s.id === 'slot-ch1-access')!;
    ch1Slot.processorType = 'spring-reverb';
    ch1Slot.bypassed = false;
    chainBypassCfg.connections.find(
      (c) => c.type === 'insert' && c.sourceNodeId === 'ch-1:post-preamp'
    )!.chainBypassed = true;

    const subComp = chainBypassCfg.processorSlots.find((s) => s.id === 'slot-sub1-comp')!;
    subComp.bypassed = false;
    chainBypassCfg.buses.find((b) => b.id === 'subgroup-1')!.chainBypassed = true;

    const fx1Slot = chainBypassCfg.processorSlots.find((s) => s.id === 'slot-fx1-reverb')!;
    fx1Slot.processorType = 'studio-plate-reverb';
    fx1Slot.bypassed = false;
    fx1Slot.params = { ...getDefaultParamsForProcessor('studio-plate-reverb'), decay: 0.85, mix: 1 };
    chainBypassCfg.buses.find((b) => b.id === 'fx-bus-1')!.chainBypassed = true;

    eng.applyConfig(chainBypassCfg, true);
    expect(eng.getActiveProcessorPoolCount()).toBe(0);
    expect(registryCreateCount).toBe(0);

    // 4. Edición de parámetros mientras un slot está en bypass conserva configuración y lo activa bajo demanda
    expect(eng.updateBusState('fx-bus-1', { chainBypassed: false })).toBe(true);
    expect(eng.getActiveProcessorPoolCount()).toBe(1);
    expect(createdTypes).toEqual(['studio-plate-reverb']);

    // Activar un slot con latencia lookahead (brickwall-limiter) asigna PDC solo entonces y conserva params editados en bypass
    const masterLimCfg = createDefaultUniversalRoutingConfig(
      TASCAM_244_CAPABILITIES,
      trackedRegistry
    );
    const fx2Slot = masterLimCfg.processorSlots.find((s) => s.id === 'slot-fx2-delay')!;
    fx2Slot.processorType = 'boss-dd3';
    fx2Slot.bypassed = false;
    fx2Slot.params = { ...getDefaultParamsForProcessor('boss-dd3'), timeMs: 180, feedback: 0.65, mix: 1 };
    const subComp2 = masterLimCfg.processorSlots.find((s) => s.id === 'slot-sub1-comp')!;
    subComp2.processorType = 'brickwall-limiter';
    subComp2.bypassed = true;
    subComp2.params = { ...getDefaultParamsForProcessor('brickwall-limiter'), ceilingDb: -4.5 };

    registryCreateCount = 0;
    createdTypes.length = 0;
    eng.applyConfig(masterLimCfg, true);
    expect(eng.getActiveProcessorPoolCount()).toBe(1); // solo slot-fx2-delay activo
    expect(eng.getAllocatedPdcBufferCount()).toBe(0);

    // Editamos parámetro de sub1-comp mientras está en bypass -> se guarda sin instanciar
    expect(eng.updateSlotParameters('slot-sub1-comp', { ceilingDb: -6.0 })).toBe(true);
    expect(eng.getActiveProcessorPoolCount()).toBe(1);
    expect(registryCreateCount).toBe(1);
    expect(eng.getConfig().processorSlots.find((s) => s.id === 'slot-sub1-comp')?.params.ceilingDb).toBe(-6.0);

    // Activamos sub1-comp bajo demanda -> se instancia con su ceilingDb=-6.0 y reserva buffers PDC por lookahead
    expect(eng.updateSlotParameters('slot-sub1-comp', {}, false, true)).toBe(true);
    expect(eng.getActiveProcessorPoolCount()).toBe(2);
    expect(eng.getMaxParallelLatencySamples()).toBeGreaterThan(0);
    expect(eng.getAllocatedPdcBufferCount()).toBeGreaterThan(0);

    // Reactivación conserva comportamiento exacto y vuelta a bypass libera instancia + buffers PDC sin cortar colas activas
    masterLimCfg.connections.push({
      id: 'opt2-send-fx2',
      type: 'send',
      sourceNodeId: 'ch-1',
      destinationNodeId: 'fx-bus-2',
      signalType: 'aux-feed',
      channelFormat: 'stereo',
      conversionMode: 'auto',
      enabled: true,
      virtualExternal: true,
      params: { gain: 1, pan: 0 },
    });
    masterLimCfg.returns.find((r) => r.id === 'return-2')!.volume = 1;
    masterLimCfg.processorSlots.find((s) => s.id === 'slot-sub1-comp')!.bypassed = false;
    eng.applyConfig(masterLimCfg, true);

    // Excitamos delay en fx-bus-2 mientras otro módulo pasa a bypass
    const pair: StereoSamplePair = { left: 0, right: 0 };
    for (let i = 0; i < 400; i++) {
      eng.beginSampleFrame();
      eng.emitSourceSignalSample('ch-1', Math.sin(i * 0.15) * 0.4, Math.sin(i * 0.15) * 0.4, 'mono');
      eng.processUniversalBusesAndReturnsSample();
      eng.compensateMainBusPair(0, 0, pair);
    }

    // Mandamos slot-sub1-comp a bypass vía automatización mientras el delay está en su cola
    eng.applyAutomatedSlotBypass('slot-sub1-comp', true);
    expect(eng.getActiveProcessorPoolCount()).toBe(1);
    expect(eng.getMaxParallelLatencySamples()).toBe(0);
    expect(eng.getAllocatedPdcBufferCount()).toBe(0);

    // La cola natural del delay (180ms = ~8640 samples) en fx-bus-2 NO se interrumpió y sigue sonando con silencio a la entrada
    let maxDelayTailAfterBypass = 0;
    for (let i = 0; i < 10000; i++) {
      eng.beginSampleFrame();
      eng.emitSourceSignalSample('ch-1', 0, 0, 'mono');
      const u = eng.processUniversalBusesAndReturnsSample();
      const mag = Math.max(Math.abs(u.auxReturnL), Math.abs(u.auxReturnR));
      if (mag > maxDelayTailAfterBypass) maxDelayTailAfterBypass = mag;
    }
    expect(maxDelayTailAfterBypass).toBeGreaterThan(0.05);

    // Mientras está en bypass, editar parámetro vía automatización se conserva y se aplica al reactivar
    eng.applyAutomatedSlotParam('slot-sub1-comp', 'ceilingDb', -7.25);
    expect(eng.getActiveProcessorPoolCount()).toBe(1);

    // Al reactivar slot-sub1-comp vía automatización recupera su parámetro guardado (-7.25 dB)
    eng.applyAutomatedSlotBypass('slot-sub1-comp', false);
    expect(eng.getActiveProcessorPoolCount()).toBe(2);
    expect(eng.getMaxParallelLatencySamples()).toBeGreaterThan(0);
    expect(eng.getConfig().processorSlots.find((s) => s.id === 'slot-sub1-comp')?.params.ceilingDb).toBe(-7.25);

    // 5. Orden de tap post-fx1 cuando posteq-1 está en bypass y posteq-2 está activo
    const tapCfg = createDefaultUniversalRoutingConfig(TASCAM_244_CAPABILITIES, trackedRegistry);
    const pe1 = tapCfg.processorSlots.find((s) => s.id === 'slot-ch1-posteq-1')!;
    const pe2 = tapCfg.processorSlots.find((s) => s.id === 'slot-ch1-posteq-2')!;
    pe1.processorType = 'hpf-80hz';
    pe1.bypassed = true;
    pe2.processorType = 'ehx-lpb1';
    pe2.bypassed = false;
    pe2.params = { boost: 1.0, mix: 1.0 };
    eng.applyConfig(tapCfg, true);
    expect(eng.getActiveProcessorPoolCount()).toBe(1);

    const outPostEq = eng.processChannelPoint(0, 3, 0.25);
    const postFx1Tap = eng.getChannelPostFx1Tap(0);
    // Con slot 1 en bypass, post-fx1 tap debe quedar intacto (0.25 sin boost) y posteq-2 aplicarse después del tap
    expect(postFx1Tap).toBeCloseTo(0.25, 6);
    expect(outPostEq).toBeGreaterThan(0.35);
  });
});
