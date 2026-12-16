// @vitest-environment jsdom
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { SessionSampleRate } from '../../audio/AudioStandard';
import { SparseTapeMedium } from '../../cassette/Cassette';
import { getCassettePhysicalLengthMetersForFormat } from '../../cassette/CassetteFormat';
import { getDefaultParamsForProcessor } from '../../dsp/effects/UniversalProcessorCatalog';
import { Tascam244DspKernel } from '../../dsp/tape/TapeCoreKernel';
import { AudioEngine } from '../../engine/AudioEngine';
import {
  computeAudioLatencyPlan,
  computeSrcLatencyDetails,
  LATENCY_CALIBRATION_STORAGE_KEY,
} from '../../engine/AudioLatencyManager';
import { resolvePerformanceProfile } from '../../engine/PerformanceProfile';
import { extractTransportControls, TransportEngine } from '../../engine/TransportEngine';
import {
  WorkletInboundMessage,
  WorkletOutboundMessage,
  WorkletProcessorCore,
} from '../../engine/WorkletProcessorCore';
import type { MachineId } from '../../machines/Machine';
import { resolveMachineHardwareConfig } from '../../machines/MachineRegistry';
import { createDefaultMm30SessionState } from '../../machines/yamahaMt44/Mm30MixerUnit';
import { computeRoutingConfigLatencySummary } from '../../routing/UniversalRoutingEngine';
import type { UniversalRoutingGraphConfig } from '../../routing/UniversalRoutingTypes';
import {
  createDefaultClarion5500SystemSessionExtension,
  createDefaultCutecMr402SystemSessionExtension,
  createDefaultFostexX15SystemSessionExtension,
  createDefaultYamahaMt44SystemSessionExtension,
} from '../../session/MachineSessionExtensions';
import { createInitialSessionForMachine } from '../../session/Session';
import { ConnectionDiagnosticDialog } from '../../ui/dialogs/ConnectionDiagnosticDialog';

function cloneRoutingConfig(base: UniversalRoutingGraphConfig): UniversalRoutingGraphConfig {
  return {
    ...base,
    processorSlots: base.processorSlots.map((slot) => ({ ...slot, params: { ...slot.params } })),
    connections: base.connections.map((conn) => ({
      ...conn,
      ...(conn.processorSlotIds ? { processorSlotIds: [...conn.processorSlotIds] } : {}),
    })),
    buses: base.buses.map((bus) => ({ ...bus, insertSlotIds: [...bus.insertSlotIds] })),
    returns: base.returns.map((ret) => ({ ...ret, insertSlotIds: [...ret.insertSlotIds] })),
    ...(base.outputConfig ? { outputConfig: { ...base.outputConfig } } : {}),
  };
}

function withSlotConfigured(
  cfg: UniversalRoutingGraphConfig,
  slotId: string,
  processorType: UniversalRoutingGraphConfig['processorSlots'][number]['processorType'],
  bypassed = false
): UniversalRoutingGraphConfig {
  const next = cloneRoutingConfig(cfg);
  const slot = next.processorSlots.find((s) => s.id === slotId);
  if (slot) {
    slot.processorType = processorType;
    slot.bypassed = bypassed;
    slot.params = getDefaultParamsForProcessor(processorType);
  }
  return next;
}

function withPointInsertConfigured(
  cfg: UniversalRoutingGraphConfig,
  pointId: string,
  slotId: string,
  processorType: UniversalRoutingGraphConfig['processorSlots'][number]['processorType'],
  bypassed = false
): UniversalRoutingGraphConfig {
  const next = cloneRoutingConfig(cfg);
  const existingSlot = next.processorSlots.find((s) => s.id === slotId);
  if (existingSlot) {
    existingSlot.processorType = processorType;
    existingSlot.bypassed = bypassed;
    existingSlot.params = getDefaultParamsForProcessor(processorType);
  } else {
    next.processorSlots.push({
      id: slotId,
      label: slotId,
      processorType,
      bypassed,
      params: getDefaultParamsForProcessor(processorType),
    });
  }
  const existingConn = next.connections.find(
    (c) => c.type === 'insert' && c.sourceNodeId === pointId
  );
  if (existingConn) {
    existingConn.enabled = true;
    existingConn.chainBypassed = false;
    existingConn.processorSlotIds = [slotId];
  } else {
    next.connections.push({
      id: `conn-${slotId}`,
      type: 'insert',
      sourceNodeId: pointId,
      destinationNodeId: pointId,
      signalType: 'insert-chain',
      channelFormat: pointId.startsWith('master') ? 'stereo' : 'mono',
      conversionMode: 'auto',
      enabled: true,
      chainBypassed: false,
      virtualExternal: false,
      params: { gain: 1, pan: 0 },
      processorSlotIds: [slotId],
    });
  }
  return next;
}

function findFirstSignificantPeak(
  buf: Float32Array,
  minPeak = 0.004,
  start = 0,
  end = buf.length
): { index: number; peak: number } {
  let bestIdx = -1;
  let bestVal = 0;
  for (let i = start; i < end; i++) {
    const a = Math.abs(buf[i]);
    if (a > bestVal) {
      bestVal = a;
      bestIdx = i;
    }
  }
  return bestVal >= minPeak ? { index: bestIdx, peak: bestVal } : { index: -1, peak: bestVal };
}

function createKernelEnv(machineId: MachineId, sampleRate: SessionSampleRate = 48000) {
  const hw = resolveMachineHardwareConfig(machineId).hardwareConfig;
  const lenMeters = getCassettePhysicalLengthMetersForFormat(
    hw.cassette.defaultLengthCode,
    hw.cassette.defaultFormatSpec
  );
  const tape = new SparseTapeMedium(
    lenMeters,
    hw.tapeSpeed.nominalSpeedMetersPerSec,
    sampleRate,
    4
  );
  const secondaryTape = hw.controls.hasSecondaryStereoDeck
    ? new SparseTapeMedium(lenMeters, hw.tapeSpeed.nominalSpeedMetersPerSec, sampleRate, 2)
    : null;
  const transport = new TransportEngine(
    lenMeters,
    hw.transport,
    hw.cassette.defaultFormatSpec,
    extractTransportControls(hw.controls)
  );
  const session = createInitialSessionForMachine({
    id: `opt05-${machineId}-${sampleRate}`,
    cassetteId: `cas-opt05-${machineId}`,
    machineId,
    sampleRate,
  });
  const kernel = new Tascam244DspKernel(
    sampleRate,
    tape,
    transport,
    hw,
    secondaryTape
  );
  kernel.setPerformanceProfile('low-latency');
  kernel.setDbxEnabled(false);
  session.mixer.channels.forEach((c, idx) => kernel.setChannelState(idx, c, true));
  kernel.setMasterFader(0.75, true);
  kernel.setPhonesLevel(0.75, true);
  kernel.setMonitoringMode(session.monitoringMode);
  if (session.fostexPhonesSource) {
    kernel.setFostexPhonesSource(session.fostexPhonesSource);
  }
  return { hw, lenMeters, tape, secondaryTape, transport, session, kernel };
}

function measureImpulsePeakLagSamples(
  kernel: Tascam244DspKernel,
  channelIndex = 0,
  impulseVal = 0.25,
  target: 'phones' | 'lineOut' = 'phones'
): number {
  kernel.resetAllDspStates();
  const bs = 128;
  const totalBlocks = 8;
  const zero = new Float32Array(bs);
  const imp = new Float32Array(bs);
  const outL = new Float32Array(bs);
  const outR = new Float32Array(bs);
  const lineL = new Float32Array(bs);
  const lineR = new Float32Array(bs);
  const capture = new Float32Array(bs * totalBlocks);

  const impOffset = 20;
  for (let b = 0; b < totalBlocks; b++) {
    imp.fill(0);
    if (b === 0) imp[impOffset] = impulseVal;
    const inputs: Float32Array[] = [zero, zero, zero, zero];
    inputs[channelIndex] = b === 0 ? imp : zero;
    kernel.processBlock({
      inputs,
      outputs: [outL, outR],
      lineOut: [lineL, lineR],
      blockSize: bs,
    });
    const srcBuf = target === 'phones' ? outL : lineL;
    capture.set(srcBuf, b * bs);
  }
  const peak = findFirstSignificantPeak(capture, 0.002);
  expect(peak.index).toBeGreaterThanOrEqual(impOffset);
  return peak.index - impOffset;
}

function createWorkletBackedEngine(
  machineId: MachineId,
  sessionSampleRate: SessionSampleRate = 48000,
  deviceSampleRate: number = sessionSampleRate,
  ctxOverrides?: Partial<{
    baseLatency: number;
    outputLatency: number;
    getOutputTimestamp: () => { contextTime: number; performanceTime: number };
  }>
) {
  let core: WorkletProcessorCore | null = null;
  const outboundMessages: WorkletOutboundMessage[] = [];
  const mockNode = () => ({ connect: () => {}, disconnect: () => {} });
  const fakeCtx = {
    sampleRate: deviceSampleRate,
    state: 'running' as AudioContextState,
    currentTime: 2.0,
    baseLatency: ctxOverrides?.baseLatency ?? 128 / deviceSampleRate,
    outputLatency:
      ctxOverrides && 'outputLatency' in ctxOverrides
        ? ctxOverrides.outputLatency
        : 256 / deviceSampleRate,
    ...(ctxOverrides?.getOutputTimestamp
      ? { getOutputTimestamp: ctxOverrides.getOutputTimestamp }
      : {}),
    destination: mockNode(),
    audioWorklet: { addModule: async () => {} },
    resume: async () => {},
    close: async () => {},
    createChannelMerger: () => mockNode(),
    createGain: () => mockNode(),
    createAnalyser: () => ({ fftSize: 256, getFloatTimeDomainData: () => {}, connect: () => {}, disconnect: () => {} }),
    createScriptProcessor: () => ({ ...mockNode(), onaudioprocess: null }),
  };

  const engine = new AudioEngine(undefined, {
    machineId,
    sampleRate: sessionSampleRate,
    createAudioContext: () => fakeCtx as unknown as AudioContext,
    createWorkletNode: () => {
      const node = {
        port: {
          onmessage: null as ((ev: MessageEvent<WorkletOutboundMessage>) => void) | null,
          postMessage: (data: unknown) => {
            core?.handleMessage(data as WorkletInboundMessage);
          },
        },
        onprocessorerror: null,
        connect: () => {},
        disconnect: () => {},
      };
      core = new WorkletProcessorCore(
        deviceSampleRate,
        (outbound) => {
          outboundMessages.push(outbound);
          node.port.onmessage?.({ data: outbound } as MessageEvent<WorkletOutboundMessage>);
        },
        undefined,
        machineId,
        { projectSampleRate: sessionSampleRate }
      );
      return node as unknown as AudioWorkletNode;
    },
    workletModuleUrl: '/mock/opt05-worklet.js',
  });

  const pumpBlocks = (blocks = 16) => {
    if (!core) return;
    const bs = 128;
    const z = new Float32Array(bs);
    const oL = new Float32Array(bs);
    const oR = new Float32Array(bs);
    for (let i = 0; i < blocks; i++) {
      core.process([z, z, z, z], oL, oR, bs);
    }
  };

  return {
    engine,
    pumpBlocks,
    getCore: () => core,
    outboundMessages,
  };
}

describe('Fase 2 · Optimización 05: Coherencia entre latencia calculada y rutas reales de monitorización', () => {
  beforeEach(() => {
    window.localStorage.removeItem(LATENCY_CALIBRATION_STORAGE_KEY);
  });

  afterEach(() => {
    window.localStorage.removeItem(LATENCY_CALIBRATION_STORAGE_KEY);
  });

  it('1. Sin doble compensación: brickwall-limiter en canal o subgrupo NO infla limiterLookaheadSamples y pdcLatencySamples se suma una sola vez', () => {
    const sr: SessionSampleRate = 48000;
    const { session, kernel } = createKernelEnv('tascam-244', sr);

    try {
      // A) Limiter on channel insert (ch-1:post-eq), Master empty -> limiterLookaheadSamples MUST be 0, pdcLatencySamples = single channel limiter delay
      let cfg = withSlotConfigured(
        session.universalRouting!,
        'slot-ch1-posteq-1',
        'brickwall-limiter',
        false
      );
      kernel.setUniversalRoutingConfig(cfg);
      const kernelLatChLim = kernel.getLatencyBreakdownSamples();
      const summaryChLim = computeRoutingConfigLatencySummary(cfg, sr, 2, 4, 4);

      expect(kernelLatChLim.limiterLookaheadSamples).toBe(0);
      expect(kernelLatChLim.masterLatencySamples).toBe(0);
      expect(kernelLatChLim.pdcLatencySamples).toBe(96); // Math.round(48000 * 0.002)
      expect(summaryChLim).toMatchObject(kernelLatChLim);
      expect(summaryChLim.channelInsertUpToPostEq[0]).toBe(96);
      expect(summaryChLim.channelInsertUpToPostPreamp[0]).toBe(0);

      // Verify effective DSP impulse lag through channel -> master matches 96 samples once (not 192!)
      kernel.setChannelState(
        0,
        {
          ...session.mixer.channels[0],
          inputSelect: 'line',
          trimDb: 0,
          fader: 0.78,
          pan: 0,
          busLAssign: 1,
          busRAssign: 2,
          monitorEnabled: false,
        },
        true
      );
      kernel.setMonitoringMode('remix');
      const lagChLim = measureImpulsePeakLagSamples(kernel, 0, 0.25, 'phones');
      expect(Math.abs(lagChLim - 96)).toBeLessThanOrEqual(2);

      // B) Add Master brickwall-limiter + Master case-reel-tape -> exact sum without double counting under low-latency (ceiling=2 -> 25 + 144) and balanced (ceiling=32 -> 33 + 144)
      cfg = withSlotConfigured(cfg, 'slot-master-3', 'brickwall-limiter', false);
      cfg = withSlotConfigured(cfg, 'slot-master-sat', 'case-reel-tape', false);
      kernel.setUniversalRoutingConfig(cfg);
      const kernelLatLowLat = kernel.getLatencyBreakdownSamples();
      const summaryLowLat = computeRoutingConfigLatencySummary(cfg, sr, 2, 4, 4);
      expect(summaryLowLat.limiterLookaheadSamples).toBe(96);
      expect(summaryLowLat.pdcLatencySamples).toBe(96 + 25 + 144);
      expect(summaryLowLat).toMatchObject(kernelLatLowLat);

      kernel.setPerformanceProfile('balanced');
      const kernelLatBal = kernel.getLatencyBreakdownSamples();
      const summaryBal = computeRoutingConfigLatencySummary(cfg, sr, 32, 4, 4);
      expect(summaryBal.pdcLatencySamples).toBe(96 + 33 + 144);
      expect(summaryBal).toMatchObject(kernelLatBal);
      kernel.setPerformanceProfile('low-latency');

      // Exact additive invariant: total Master + branch delay = pdcLatencySamples + limiterLookaheadSamples
      const expectedTotal = kernelLatLowLat.pdcLatencySamples + kernelLatLowLat.limiterLookaheadSamples;
      const lagFull = measureImpulsePeakLagSamples(kernel, 0, 0.25, 'phones');
      expect(Math.abs(lagFull - expectedTotal)).toBeLessThanOrEqual(4);

      // C) Limiter on subgroup only (parallel PDC via slot-sub1-comp) + Master bypass (printMasterInsertsToMixdown = false)
      let subCfg = withSlotConfigured(session.universalRouting!, 'slot-sub1-comp', 'brickwall-limiter', false);
      subCfg = withSlotConfigured(subCfg, 'slot-master-3', 'brickwall-limiter', false);
      subCfg.outputConfig = {
        printReturnsToMixdown: subCfg.outputConfig?.printReturnsToMixdown ?? true,
        printChannelInsertsToRecord: subCfg.outputConfig?.printChannelInsertsToRecord ?? true,
        printMasterInsertsToMixdown: false,
      };
      kernel.setUniversalRoutingConfig(subCfg);
      const kernelLatNoPrint = kernel.getLatencyBreakdownSamples();
      const summaryNoPrint = computeRoutingConfigLatencySummary(subCfg, sr, 2, 4, 4);

      expect(kernelLatNoPrint.limiterLookaheadSamples).toBe(0);
      expect(kernelLatNoPrint.masterLatencySamples).toBe(0);
      expect(kernelLatNoPrint.pdcLatencySamples).toBe(96); // subgroup PDC only, NOT subgroup + master
      expect(summaryNoPrint).toMatchObject(kernelLatNoPrint);
      expect(summaryNoPrint.mainBusCompensatorSamples).toBe(96);
    } finally {
      kernel.dispose();
    }
  });

  it('2. Toggle de printMasterInsertsToMixdown, cadenas Master y Worklet estacionario actualiza diagnósticos inmediatamente sin telemetría obsoleta', async () => {
    const { engine, pumpBlocks, outboundMessages } = createWorkletBackedEngine('tascam-244', 48000, 48000);
    try {
      await engine.ensureAudioContext();
      pumpBlocks(16); // Al menos 1 intervalo completo de telemetría (1600 samples) en STOP/idle

      const baseCfg = engine.getSnapshot().session.universalRouting!;
      const withMasterLim = withSlotConfigured(baseCfg, 'slot-master-3', 'brickwall-limiter', false);
      engine.updateUniversalRouting(withMasterLim);

      // Before next worklet telemetry arrives, AudioEngine must reflect Master limiter lookahead immediately (workletLatencyTelemetryDirty = true)
      const diagImmediate = engine.getConnectionDiagnostics().audioEngine.latencyBreakdown;
      expect(diagImmediate.limiterLookaheadSamples).toBe(96);
      expect(diagImmediate.activeMonitorPlaybackDelaySamples).toBe(96);

      // Even with transport stopped & silent meters, WorkletProcessorCore must flush updated latency telemetry
      const countBefore = outboundMessages.filter((m) => m.type === 'telemetry').length;
      pumpBlocks(16);
      const telemetryAfter = outboundMessages.filter((m) => m.type === 'telemetry');
      expect(telemetryAfter.length).toBeGreaterThan(countBefore);
      const latestTel = telemetryAfter[telemetryAfter.length - 1] as Extract<
        WorkletOutboundMessage,
        { type: 'telemetry' }
      >;
      expect(latestTel.limiterLookaheadSamples).toBe(96);
      expect(latestTel.activeMonitorPlaybackDelaySamples).toBe(96);

      // Toggle printMasterInsertsToMixdown = false -> Master chain bypassed immediately even while stationary
      const mutedMasterCfg = cloneRoutingConfig(withMasterLim);
      mutedMasterCfg.outputConfig = {
        printReturnsToMixdown: mutedMasterCfg.outputConfig?.printReturnsToMixdown ?? true,
        printChannelInsertsToRecord: mutedMasterCfg.outputConfig?.printChannelInsertsToRecord ?? true,
        printMasterInsertsToMixdown: false,
      };
      engine.updateUniversalRouting(mutedMasterCfg);
      const diagUnprinted = engine.getConnectionDiagnostics().audioEngine.latencyBreakdown;
      expect(diagUnprinted.limiterLookaheadSamples).toBe(0);
      expect(diagUnprinted.activeMonitorPlaybackDelaySamples).toBe(0);

      pumpBlocks(16);
      const latestAfterUnprint = outboundMessages
        .filter((m) => m.type === 'telemetry')
        .pop() as Extract<WorkletOutboundMessage, { type: 'telemetry' }>;
      expect(latestAfterUnprint.limiterLookaheadSamples).toBe(0);
      expect(latestAfterUnprint.activeMonitorPlaybackDelaySamples).toBe(0);
    } finally {
      await engine.dispose();
    }
  });

  it('3. Correspondencia individual de los 8 modelos entre AudioEngine (diagnóstico), Kernel y retardo efectivo por impulso en rutas pre-Master vs post-Master', async () => {
    const sr: SessionSampleRate = 48000;

    // 3A) Modelos clásicos (TEAC 144, TASCAM 244, TASCAM 246): CUE vs AUX vs REMIX y ch.monitorEnabled (input vs channel)
    for (const mId of ['teac-144', 'tascam-244', 'tascam-246'] as const) {
      const env = createKernelEnv(mId, sr);
      const eng = new AudioEngine(undefined, { machineId: mId, sampleRate: sr });
      try {
        let cfg = withSlotConfigured(env.session.universalRouting!, 'slot-master-3', 'brickwall-limiter', false);
        cfg = withSlotConfigured(cfg, 'slot-ch1-posteq-1', 'case-reel-tape', false);
        cfg = withPointInsertConfigured(cfg, 'tape-1:tape-playback', 'slot-tape1-pb', 'brickwall-limiter', false);
        env.kernel.setUniversalRoutingConfig(cfg);
        eng.updateUniversalRouting(cfg);

        // low-latency AudioEngine uses balanced by default unless set; explicitly align profile on eng too
        eng.setPerformanceProfile('low-latency');
        const ch0Insert = 25 + Math.round(0.003 * sr); // case-reel-tape with ceiling=2 -> 169 samples
        const ch0Base = {
          ...env.session.mixer.channels[0],
          inputSelect: 'line' as const,
          trimDb: 0,
          fader: 0.78,
          pan: 0,
          busLAssign: 1 as const,
          busRAssign: 2 as const,
          monitorEnabled: false,
          monitorSource: 'channel' as const,
          monitorLevel: 0.75,
        };

        // Case 1: REMIX without chMon -> input traverses ch0Insert + Master(96)
        env.kernel.setChannelState(0, ch0Base, true);
        env.kernel.setMonitoringMode('remix');
        eng.updateChannel(0, ch0Base);
        eng.setMonitoringMode('remix');

        const diagRemix = eng.getConnectionDiagnostics().audioEngine.latencyBreakdown;
        expect(diagRemix.activeMonitorPlaybackDelaySamples).toBe(96 + 96); // Master(96) + tape-1:tape-playback(96)
        expect(env.kernel.getActivePlaybackMonitorDelaySamples()).toBe(
          diagRemix.activeMonitorPlaybackDelaySamples
        );
        const lagRemix = measureImpulsePeakLagSamples(env.kernel, 0, 0.25, 'phones');
        expect(Math.abs(lagRemix - (ch0Insert + 96))).toBeLessThanOrEqual(4);

        // Case 2: REMIX with chMon enabled ('channel' source) -> bypasses Master, keeps ch0Insert only!
        const chMonChannel = { ...ch0Base, monitorEnabled: true, monitorSource: 'channel' as const };
        env.kernel.setChannelState(0, chMonChannel, true);
        eng.updateChannel(0, chMonChannel);
        const diagChMonPostEq = eng.getConnectionDiagnostics().audioEngine.latencyBreakdown;
        expect(diagChMonPostEq.monitoringOneWayMs).toBeCloseTo((ch0Insert / sr) * 1000, 1);
        const lagChMonChannel = measureImpulsePeakLagSamples(env.kernel, 0, 0.25, 'phones');
        expect(Math.abs(lagChMonChannel - ch0Insert)).toBeLessThanOrEqual(4);

        // Case 3: REMIX with chMon enabled ('input' source) -> bypasses BOTH channel insert and Master (0 delay)
        const chMonInput = { ...ch0Base, monitorEnabled: true, monitorSource: 'input' as const };
        env.kernel.setChannelState(0, chMonInput, true);
        eng.updateChannel(0, chMonInput);
        const diagChMonInput = eng.getConnectionDiagnostics().audioEngine.latencyBreakdown;
        expect(diagChMonInput.monitoringOneWayMs).toBeCloseTo(0, 2);
        const lagChMonInput = measureImpulsePeakLagSamples(env.kernel, 0, 0.25, 'phones');
        expect(lagChMonInput).toBeLessThanOrEqual(2);

        // Case 4: CUE mode -> playback reference sees ONLY tape-playback insert (96), NOT Master(96)
        env.kernel.setMonitoringMode('cue');
        eng.setMonitoringMode('cue');
        const diagCue = eng.getConnectionDiagnostics().audioEngine.latencyBreakdown;
        expect(diagCue.activeMonitorPlaybackDelaySamples).toBe(96);
        expect(env.kernel.getActivePlaybackMonitorDelaySamples()).toBe(96);

        // Case 5: AUX mode -> 0 playback monitor delay
        env.kernel.setMonitoringMode('aux');
        eng.setMonitoringMode('aux');
        const diagAux = eng.getConnectionDiagnostics().audioEngine.latencyBreakdown;
        expect(diagAux.activeMonitorPlaybackDelaySamples).toBe(0);
        expect(env.kernel.getActivePlaybackMonitorDelaySamples()).toBe(0);
      } finally {
        await eng.dispose();
        env.kernel.dispose();
      }
    }

    // 3B) Fostex 250: selector OFF / MONMIX / BUS 1-4 y phonesLevel (siempre pre-Master)
    {
      const env = createKernelEnv('fostex-250', sr);
      const eng = new AudioEngine(undefined, { machineId: 'fostex-250', sampleRate: sr });
      try {
        eng.setPerformanceProfile('low-latency');
        let cfg = withSlotConfigured(env.session.universalRouting!, 'slot-master-3', 'brickwall-limiter', false);
        cfg = withSlotConfigured(cfg, 'slot-ch1-posteq-1', 'brickwall-limiter', false); // 96
        cfg = withPointInsertConfigured(cfg, 'tape-1:tape-playback', 'slot-tape1-pb', 'line-transformer', false); // oversampling 1 -> 25
        env.kernel.setUniversalRoutingConfig(cfg);
        eng.updateUniversalRouting(cfg);

        const ch0 = {
          ...env.session.mixer.channels[0],
          inputSelect: 'line' as const,
          trimDb: 0,
          fader: 0.78,
          monmixLevel: 0.75,
          busAssignGroup: '1-2' as const,
          recArmed: true,
        };
        env.kernel.setChannelState(0, ch0, true);
        env.kernel.setFostexTrackRecStates(['record-ready', 'safe', 'safe', 'safe']);
        eng.updateChannel(0, ch0);
        await eng.setFostexTrackRecordState(0, 'record-ready');

        // MONMIX with phones ON -> playback=tapePb(25), input=ch0(96), NEVER Master(96)
        env.kernel.setPhonesLevel(0.75, true);
        env.kernel.setFostexPhonesSource('monmix');
        eng.setPhonesLevel(0.75);
        eng.setFostexPhonesSource('monmix');
        const diagMm = eng.getConnectionDiagnostics().audioEngine.latencyBreakdown;
        expect(diagMm.activeMonitorPlaybackDelaySamples).toBe(25);
        expect(env.kernel.getActivePlaybackMonitorDelaySamples()).toBe(25);
        expect(diagMm.monitoringOneWayMs).toBeCloseTo((96 / sr) * 1000, 1);
        const lagMm = measureImpulsePeakLagSamples(env.kernel, 0, 0.25, 'phones');
        expect(Math.abs(lagMm - 96)).toBeLessThanOrEqual(2);

        // BUS 1 with tape channel -> includes tape channel insert (for ch on 'tape') + tapePb (25)
        const ch1Tape = {
          ...env.session.mixer.channels[1],
          inputSelect: 'tape' as const,
          trimDb: 0,
          fader: 0.78,
          busAssignGroup: '1-2' as const,
        };
        const cfgCh2Lim = withSlotConfigured(cfg, 'slot-ch2-posteq-1', 'brickwall-limiter', false);
        env.kernel.setUniversalRoutingConfig(cfgCh2Lim);
        eng.updateUniversalRouting(cfgCh2Lim);
        env.kernel.setChannelState(1, ch1Tape, true);
        eng.updateChannel(1, ch1Tape);
        env.kernel.setFostexPhonesSource('bus-1');
        eng.setFostexPhonesSource('bus-1');

        const diagBus1 = eng.getConnectionDiagnostics().audioEngine.latencyBreakdown;
        expect(diagBus1.activeMonitorPlaybackDelaySamples).toBe(96 + 25);
        expect(env.kernel.getActivePlaybackMonitorDelaySamples()).toBe(96 + 25);

        // OFF or phonesLevel=0 -> 0 active delay
        env.kernel.setFostexPhonesSource('off');
        eng.setFostexPhonesSource('off');
        expect(eng.getConnectionDiagnostics().audioEngine.latencyBreakdown.activeMonitorPlaybackDelaySamples).toBe(0);
        expect(env.kernel.getActivePlaybackMonitorDelaySamples()).toBe(0);

        env.kernel.setFostexPhonesSource('monmix');
        env.kernel.setPhonesLevel(0, true);
        eng.setFostexPhonesSource('monmix');
        eng.setPhonesLevel(0);
        expect(eng.getConnectionDiagnostics().audioEngine.latencyBreakdown.activeMonitorPlaybackDelaySamples).toBe(0);
        expect(env.kernel.getActivePlaybackMonitorDelaySamples()).toBe(0);
      } finally {
        await eng.dispose();
        env.kernel.dispose();
      }
    }

    // 3C) Yamaha MT44: CUE (MT44 pre-MM30) vs REMIX/AUX (MM30 post-Master)
    {
      const env = createKernelEnv('yamaha-mt44', sr);
      const eng = new AudioEngine(undefined, { machineId: 'yamaha-mt44', sampleRate: sr });
      try {
        const cfg = withSlotConfigured(env.session.universalRouting!, 'slot-master-3', 'brickwall-limiter', false);
        env.kernel.setUniversalRoutingConfig(cfg);
        eng.updateUniversalRouting(cfg);

        const yExt = createDefaultYamahaMt44SystemSessionExtension();
        const mm30 = createDefaultMm30SessionState();
        mm30.channels[0].inputSource = 'mic-line';
        mm30.channels[0].fader = 0.78;
        mm30.masterFader = 0.78;
        mm30.phonesLevel = 0.75;
        yExt.mm30 = mm30 as unknown as Record<string, unknown>;
        yExt.mt44.tracks[0].mode = 'rec';
        yExt.mt44.tracks[0].recLevel = 0.75;
        yExt.mt44.phonesLevel = 0.75;
        env.kernel.applyYamahaMt44Extension(yExt);
        eng.updateYamahaMt44Extension(() => yExt);

        env.kernel.setMonitoringMode('cue');
        eng.setMonitoringMode('cue');
        expect(eng.getConnectionDiagnostics().audioEngine.latencyBreakdown.activeMonitorPlaybackDelaySamples).toBe(0);
        expect(env.kernel.getActivePlaybackMonitorDelaySamples()).toBe(0);

        env.kernel.setMonitoringMode('remix');
        eng.setMonitoringMode('remix');
        expect(eng.getConnectionDiagnostics().audioEngine.latencyBreakdown.activeMonitorPlaybackDelaySamples).toBe(96);
        expect(env.kernel.getActivePlaybackMonitorDelaySamples()).toBe(96);
        const lagMtRemix = measureImpulsePeakLagSamples(env.kernel, 0, 0.25, 'phones');
        expect(Math.abs(lagMtRemix - 96)).toBeLessThanOrEqual(2);
      } finally {
        await eng.dispose();
        env.kernel.dispose();
      }
    }

    // 3D) Clarion XD/XA-5500: Speakers vs XD/XA Phones y monSendSum pre-Master (fader=0, monitorLevel>0)
    {
      const env = createKernelEnv('clarion-5500', sr);
      const eng = new AudioEngine(undefined, { machineId: 'clarion-5500', sampleRate: sr });
      try {
        const cfg = withSlotConfigured(env.session.universalRouting!, 'slot-master-3', 'brickwall-limiter', false);
        env.kernel.setUniversalRoutingConfig(cfg);
        eng.updateUniversalRouting(cfg);

        const cExt = createDefaultClarion5500SystemSessionExtension();
        cExt.xa5500.channels[0].inputSource = 'mic-line';
        cExt.xa5500.channels[0].fader = 0.78;
        cExt.xa5500.channels[0].monitorLevel = 0;
        cExt.xa5500.masterLevel = 0.78;
        cExt.xa5500.speakerMonitorEnabled = true;
        cExt.xa5500.xs5500SpeakersEnabled = false;
        cExt.xa5500.stereoDeck.monitorFromDeck = false;
        env.kernel.applyClarion5500Extension(cExt, true);
        eng.updateClarion5500Extension(() => cExt);

        // Speakers on Master -> 96 samples playback & input delay
        const diagSpk = eng.getConnectionDiagnostics().audioEngine.latencyBreakdown;
        expect(diagSpk.activeMonitorPlaybackDelaySamples).toBe(96);
        expect(env.kernel.getActivePlaybackMonitorDelaySamples()).toBe(96);
        const lagSpk = measureImpulsePeakLagSamples(env.kernel, 0, 0.25, 'phones');
        expect(Math.abs(lagSpk - 96)).toBeLessThanOrEqual(2);

        // Channel monitorLevel > 0 with fader = 0 routes live input via monSendSum (pre-Master -> 0 ms input delay)
        const cMonSend = structuredClone(cExt);
        cMonSend.xa5500.channels[0].fader = 0;
        cMonSend.xa5500.channels[0].monitorLevel = 0.8;
        env.kernel.applyClarion5500Extension(cMonSend, true);
        eng.updateClarion5500Extension(() => cMonSend);
        const diagMonSend = eng.getConnectionDiagnostics().audioEngine.latencyBreakdown;
        expect(diagMonSend.monitoringOneWayMs).toBeCloseTo(0, 2);
        const lagMonSend = measureImpulsePeakLagSamples(env.kernel, 0, 0.25, 'phones');
        expect(lagMonSend).toBeLessThanOrEqual(2);

        // XD-only phones -> 0 Master delay
        const cXdOnly = structuredClone(cExt);
        cXdOnly.xa5500.speakerMonitorEnabled = false;
        cXdOnly.xa5500.phonesLevel = 0;
        cXdOnly.xd5500.phonesLevel = 0.75;
        env.kernel.applyClarion5500Extension(cXdOnly, true);
        eng.updateClarion5500Extension(() => cXdOnly);
        expect(eng.getConnectionDiagnostics().audioEngine.latencyBreakdown.activeMonitorPlaybackDelaySamples).toBe(0);
        expect(env.kernel.getActivePlaybackMonitorDelaySamples()).toBe(0);
      } finally {
        await eng.dispose();
        env.kernel.dispose();
      }
    }

    // 3E) Fostex X-15: siempre post-Master incluso en 'cue'
    {
      const env = createKernelEnv('fostex-x15', sr);
      const eng = new AudioEngine(undefined, { machineId: 'fostex-x15', sampleRate: sr });
      try {
        const xExt = createDefaultFostexX15SystemSessionExtension();
        xExt.channels[0].inputSelect = 'line';
        xExt.channels[0].fader = 0.78;
        xExt.phonesLevel = 0.75;
        env.kernel.applyFostexX15Extension(xExt, true);
        eng.updateFostexX15Extension(() => xExt);
        env.kernel.setMonitoringMode('cue');
        eng.setMonitoringMode('cue');

        expect(eng.getConnectionDiagnostics().audioEngine.latencyBreakdown.activeMonitorPlaybackDelaySamples).toBe(0);
        expect(env.kernel.getActivePlaybackMonitorDelaySamples()).toBe(0);
        const lagX15Dry = measureImpulsePeakLagSamples(env.kernel, 0, 0.25, 'phones');

        const cfg = withSlotConfigured(env.session.universalRouting!, 'slot-master-3', 'brickwall-limiter', false);
        env.kernel.setUniversalRoutingConfig(cfg);
        eng.updateUniversalRouting(cfg);

        const diagX15 = eng.getConnectionDiagnostics().audioEngine.latencyBreakdown;
        expect(diagX15.activeMonitorPlaybackDelaySamples).toBe(96);
        expect(env.kernel.getActivePlaybackMonitorDelaySamples()).toBe(96);
        const lagX15 = measureImpulsePeakLagSamples(env.kernel, 0, 0.25, 'phones');
        expect(Math.abs(lagX15 - lagX15Dry - 96)).toBeLessThanOrEqual(2);
      } finally {
        await eng.dispose();
        env.kernel.dispose();
      }
    }

    // 3F) Cutec MR402: MONITOR (pre-Master mono 'record') vs MIXDOWN (post-Master stereo 'play')
    {
      const env = createKernelEnv('cutec-mr402', sr);
      const eng = new AudioEngine(undefined, { machineId: 'cutec-mr402', sampleRate: sr });
      try {
        const cfg = withSlotConfigured(env.session.universalRouting!, 'slot-master-3', 'brickwall-limiter', false);
        env.kernel.setUniversalRoutingConfig(cfg);
        eng.updateUniversalRouting(cfg);

        const mExt = createDefaultCutecMr402SystemSessionExtension();
        mExt.channels[0].inputSource = 'line';
        mExt.channels[0].status = 'record';
        mExt.channels[0].recordLevel = 0.75;
        mExt.channels[0].outputLevel = 0.75;
        mExt.monitorTracks = [true, true, true, true];
        mExt.monitorMode = 'monitor';
        env.kernel.applyCutecMr402Extension(mExt, true);
        eng.updateCutecMr402Extension(() => mExt);

        expect(eng.getConnectionDiagnostics().audioEngine.latencyBreakdown.activeMonitorPlaybackDelaySamples).toBe(0);
        expect(env.kernel.getActivePlaybackMonitorDelaySamples()).toBe(0);
        const lagCutecMon = measureImpulsePeakLagSamples(env.kernel, 0, 0.25, 'phones');
        expect(lagCutecMon).toBeLessThanOrEqual(2);

        const mMix = { ...mExt, monitorMode: 'mixdown' as const };
        env.kernel.applyCutecMr402Extension(mMix, true);
        eng.updateCutecMr402Extension(() => mMix);
        expect(eng.getConnectionDiagnostics().audioEngine.latencyBreakdown.activeMonitorPlaybackDelaySamples).toBe(96);
        expect(env.kernel.getActivePlaybackMonitorDelaySamples()).toBe(96);
      } finally {
        await eng.dispose();
        env.kernel.dispose();
      }
    }
  });

  it('4. Continuidad al cambiar selector, volumen y rutas durante PLAY y RECORD sin saltos en rampas ni alteración de compensación en cinta', () => {
    const sr: SessionSampleRate = 48000;
    const bs = 128;

    // A) TASCAM 244: rampas de PHONES/MON VOL suaves durante PLAY y RECORD + conmutación CUE <-> REMIX sin NaN ni alteración de grabación
    {
      const { session, transport, tape, kernel, hw } = createKernelEnv('tascam-244', sr);
      try {
        kernel.setUniversalRoutingConfig(
          withSlotConfigured(session.universalRouting!, 'slot-master-3', 'brickwall-limiter', false)
        );
        const speed = hw.tapeSpeed.nominalSpeedMetersPerSec;
        const startPos = 0.05;
        const startSample = Math.round((startPos * sr) / speed);
        for (let i = 0; i < 48000; i++) {
          tape.writeSample(0, startSample + i, 0.08 * Math.sin((2 * Math.PI * 440 * i) / sr));
        }

        const ch0 = {
          ...session.mixer.channels[0],
          inputSelect: 'tape' as const,
          trimDb: 0,
          fader: 0.78,
          pan: 0,
          busLAssign: 1 as const,
          busRAssign: 2 as const,
        };
        const ch1Rec = {
          ...session.mixer.channels[1],
          inputSelect: 'mic-line' as const,
          trimDb: 0,
          fader: 0.78,
          pan: 1,
          busLAssign: 'off' as const,
          busRAssign: 2 as const,
          recArmed: true,
          monitorEnabled: true,
          monitorSource: 'input' as const,
          monitorLevel: 0.7,
        };
        kernel.setChannelState(0, ch0, true);
        kernel.setChannelState(1, ch1Rec, true);
        kernel.setRecordCompensationSamples(480);

        const in1 = new Float32Array(bs);
        const zero = new Float32Array(bs);
        const outL = new Float32Array(bs);
        const outR = new Float32Array(bs);

        // PLAY test: smooth volume ramps (PHONES 0.75 -> 0.25 -> 0.85, MON VOL 0.7 -> 0 -> 0.7) without jumps
        transport.seekToMeters(startPos);
        transport.pressPlay();
        let prevSample = 0;
        let maxPlayRampJump = 0;
        let sampleClock = 0;
        for (let b = 0; b < 45; b++) {
          if (b === 15) kernel.setPhonesLevel(0.25, false);
          if (b === 24) kernel.setChannelState(1, { ...ch1Rec, monitorLevel: 0.0 }, false);
          if (b === 32) kernel.setPhonesLevel(0.85, false);
          if (b === 38) kernel.setChannelState(1, { ...ch1Rec, monitorLevel: 0.75 }, false);
          for (let i = 0; i < bs; i++) {
            in1[i] = 0.05 * Math.sin((2 * Math.PI * 660 * sampleClock) / sr);
            sampleClock++;
          }
          kernel.processBlock({ inputs: [zero, in1], outputs: [outL, outR], blockSize: bs });
          for (let i = 0; i < bs; i++) {
            expect(Number.isFinite(outL[i])).toBe(true);
            expect(Number.isFinite(outR[i])).toBe(true);
            if (b >= 12) {
              maxPlayRampJump = Math.max(maxPlayRampJump, Math.abs(outL[i] - prevSample));
            }
            prevSample = outL[i];
          }
        }
        expect(maxPlayRampJump).toBeLessThan(0.08);
        transport.pressStop();

        // RECORD test: mid-RECORD switching between CUE <-> REMIX and monitor selector/volume -> finite, bounded, compensation intact
        transport.seekToMeters(startPos + 0.01);
        transport.pressRecord();
        let maxAbsRec = 0;
        for (let b = 0; b < 50; b++) {
          if (b === 14) kernel.setMonitoringMode('cue');
          if (b === 22) kernel.setChannelState(1, { ...ch1Rec, monitorLevel: 0.15 }, false);
          if (b === 30) kernel.setMonitoringMode('remix');
          if (b === 38) kernel.setChannelState(1, { ...ch1Rec, monitorEnabled: false, monitorLevel: 0 }, false);
          for (let i = 0; i < bs; i++) {
            in1[i] = 0.08 * Math.sin((2 * Math.PI * 660 * sampleClock) / sr);
            sampleClock++;
          }
          kernel.processBlock({ inputs: [zero, in1], outputs: [outL, outR], blockSize: bs });
          for (let i = 0; i < bs; i++) {
            expect(Number.isFinite(outL[i])).toBe(true);
            expect(Number.isFinite(outR[i])).toBe(true);
            maxAbsRec = Math.max(maxAbsRec, Math.abs(outL[i]), Math.abs(outR[i]));
          }
        }
        expect(maxAbsRec).toBeLessThan(1.0);
        expect(maxAbsRec).toBeGreaterThan(0.02);
        expect(kernel.getRecordCompensationSamples()).toBe(480);
        transport.pressStop();
      } finally {
        kernel.dispose();
      }
    }

    // B) Fostex 250 & Cutec MR402 mid-PLAY / mid-RECORD route switches stay finite and glitch-free
    {
      const fEnv = createKernelEnv('fostex-250', sr);
      const cEnv = createKernelEnv('cutec-mr402', sr);
      try {
        fEnv.kernel.setChannelState(
          0,
          { ...fEnv.session.mixer.channels[0], inputSelect: 'line', fader: 0.78, monmixLevel: 0.75, busAssignGroup: '1-2', recArmed: true },
          true
        );
        fEnv.kernel.setFostexTrackRecStates(['record-ready', 'safe', 'safe', 'safe']);
        fEnv.transport.pressPlay();
        const sig = new Float32Array(bs);
        const outL = new Float32Array(bs);
        const outR = new Float32Array(bs);
        let maxAbsFostex = 0;
        for (let b = 0; b < 30; b++) {
          if (b === 10) fEnv.kernel.setFostexPhonesSource('bus-1');
          if (b === 18) fEnv.kernel.setFostexPhonesSource('off');
          if (b === 24) fEnv.kernel.setFostexPhonesSource('monmix');
          for (let i = 0; i < bs; i++) {
            sig[i] = 0.08 * Math.sin((2 * Math.PI * 440 * (b * bs + i)) / sr);
          }
          fEnv.kernel.processBlock({ inputs: [sig], outputs: [outL, outR], blockSize: bs });
          for (let i = 0; i < bs; i++) {
            expect(Number.isFinite(outL[i])).toBe(true);
            maxAbsFostex = Math.max(maxAbsFostex, Math.abs(outL[i]));
          }
        }
        expect(maxAbsFostex).toBeGreaterThan(0.01);
        expect(maxAbsFostex).toBeLessThan(0.5);
        fEnv.transport.pressStop();

        const cExt = createDefaultCutecMr402SystemSessionExtension();
        cExt.channels[0].inputSource = 'line';
        cExt.channels[0].status = 'record';
        cExt.channels[0].recordLevel = 0.75;
        cExt.monitorTracks = [true, true, true, true];
        cExt.monitorMode = 'monitor';
        cEnv.kernel.applyCutecMr402Extension(cExt, true);
        cEnv.transport.pressRecord();
        const mixOutL = new Float32Array(bs);
        const mixOutR = new Float32Array(bs);
        let maxAbsCutec = 0;
        for (let b = 0; b < 30; b++) {
          if (b === 12) cEnv.kernel.applyCutecMr402Extension({ ...cExt, monitorMode: 'mixdown' }, false);
          if (b === 20) cEnv.kernel.applyCutecMr402Extension({ ...cExt, monitorMode: 'monitor' }, false);
          for (let i = 0; i < bs; i++) {
            sig[i] = 0.05 * Math.sin((2 * Math.PI * 440 * (b * bs + i)) / sr);
          }
          cEnv.kernel.processBlock({ inputs: [sig], outputs: [outL, outR], lineOut: [mixOutL, mixOutR], blockSize: bs });
          for (let i = 0; i < bs; i++) {
            expect(Number.isFinite(outL[i])).toBe(true);
            maxAbsCutec = Math.max(maxAbsCutec, Math.abs(outL[i]));
          }
        }
        expect(maxAbsCutec).toBeGreaterThan(0.01);
        expect(maxAbsCutec).toBeLessThan(0.5);
        cEnv.transport.pressStop();
      } finally {
        fEnv.kernel.dispose();
        cEnv.kernel.dispose();
      }
    }
  });

  it('5. Separación estricta entre estimaciones API/simuladas y mediciones físicas de hardware (loopback + cambio de frecuencia + UI honesta)', async () => {
    const profile = resolvePerformanceProfile('low-latency');
    const sr: SessionSampleRate = 48000;

    // A) Sin medición física: AudioContext reporta base + getOutputTimestamp fallback + SRC (44.1 -> 48) sin doble conteo
    const tsCtx = {
      sampleRate: 44100,
      state: 'running' as AudioContextState,
      baseLatency: 0.004,
      outputLatency: 0,
      currentTime: 2.5,
      getOutputTimestamp: () => ({ contextTime: 2.49, performanceTime: performance.now() }),
    } as unknown as AudioContext;

    const estPlan = computeAudioLatencyPlan({
      ctx: tsCtx,
      backend: 'audioworklet',
      deviceSampleRate: 44100,
      sessionSampleRate: sr,
      profileSpec: profile,
      pdcLatencySamples: 96,
      limiterLookaheadSamples: 96,
      activeMonitorPlaybackDelaySamples: 192,
      activeMonitorInputChannelDelaySamples: 192,
      connectedStreams: [{ channelIndex: 0, deviceId: 'usb-a', reportedLatencySec: 0.005 }],
      calibrations: new Map(),
    });

    const expectedSrc = computeSrcLatencyDetails(44100, sr);
    expect(estPlan.breakdown.outputLatencySource).toBe('getOutputTimestamp-fallback');
    expect(estPlan.breakdown.hasPhysicalLoopbackMeasurement).toBe(false);
    expect(estPlan.breakdown.calibrationMethod).toBe('none');
    expect(estPlan.breakdown.measuredRoundTripMs).toBeNull();
    expect(estPlan.breakdown.residualIoOffsetMs).toBe(0);
    expect(estPlan.breakdown.extraBackendBlockMs).toBe(0); // AudioWorklet quantum NOT added twice
    expect(estPlan.breakdown.srcLatencyMs).toBeCloseTo(expectedSrc.totalSrcMs, 4);

    // B) End-to-end AudioEngine without physical measurement vs with loopback measurement
    const { engine } = createWorkletBackedEngine('tascam-244', 48000, 48000, {
      baseLatency: 0.005,
      outputLatency: 0.01,
    });
    try {
      await engine.ensureAudioContext();
      const beforeDiag = engine.getConnectionDiagnostics();
      expect(beforeDiag.audioEngine.latencyBreakdown.hasPhysicalLoopbackMeasurement).toBe(false);
      expect(beforeDiag.audioEngine.latencyBreakdown.measuredRoundTripMs).toBeNull();

      const htmlUnmeasured = renderToStaticMarkup(
        React.createElement(ConnectionDiagnosticDialog, {
          open: true,
          diagnostics: beforeDiag,
          onClose: () => {},
          onRefresh: () => {},
          onConnectAudioDevice: () => {},
        })
      );
      expect(htmlUnmeasured).toContain('SOLO ESTIMACIÓN / REPORTES API (SIN MEDICIÓN FÍSICA)');
      expect(htmlUnmeasured).toContain('Valores estimados de software');

      // Now run calibrated loopback test via mock hardware probe on default active slot (25 ms real RT vs 15 ms known browser = +10 ms physical residual)
      const loopbackEngine = new AudioEngine(undefined, {
        machineId: 'tascam-244',
        sampleRate: 48000,
        createAudioContext: () =>
          ({
            state: 'running' as AudioContextState,
            sampleRate: 48000,
            baseLatency: 0.005,
            outputLatency: 0.01,
            currentTime: 1.0,
            destination: { connect() {}, disconnect() {} },
            audioWorklet: { addModule: async () => {} },
            resume: async () => {},
            close: async () => {},
            createChannelMerger: () => ({ connect() {}, disconnect() {} }),
            createGain: () => ({ gain: { value: 1 }, connect() {}, disconnect() {} }),
            createAnalyser: () => ({ fftSize: 256, getFloatTimeDomainData() {}, connect() {}, disconnect() {} }),
          }) as unknown as AudioContext,
        createWorkletNode: () =>
          ({
            connect() {},
            disconnect() {},
            port: { onmessage: null, postMessage() {} },
            onprocessorerror: null,
          }) as unknown as AudioWorkletNode,
        captureLoopbackProbe: async ({ probe, sampleRate }) => {
          const lag = Math.round(0.025 * sampleRate);
          const out = new Float32Array(lag + probe.length + 128);
          out.set(probe, lag);
          return out;
        },
      });
      await loopbackEngine.ensureAudioContext();
      const res = await loopbackEngine.measureDeviceLoopbackLatency('default');
      expect(res.ok).toBe(true);

      const afterDiag = loopbackEngine.getConnectionDiagnostics();
      expect(afterDiag.audioEngine.latencyBreakdown.hasPhysicalLoopbackMeasurement).toBe(true);
      expect(afterDiag.audioEngine.latencyBreakdown.calibrationMethod).toBe('loopback');
      expect(afterDiag.audioEngine.latencyBreakdown.measuredRoundTripMs).toBeCloseTo(25, 1);
      expect(afterDiag.audioEngine.latencyBreakdown.residualIoOffsetMs).toBeCloseTo(10, 1);

      const htmlMeasured = renderToStaticMarkup(
        React.createElement(ConnectionDiagnosticDialog, {
          open: true,
          diagnostics: afterDiag,
          onClose: () => {},
          onRefresh: () => {},
          onConnectAudioDevice: () => {},
        })
      );
      expect(htmlMeasured).toContain('MEDICIÓN FÍSICA LOOPBACK VERIFICADA');

      // Changing hardware sampleRate flags sampleRateChangedSinceMeasurement cleanly
      const cal = loopbackEngine.getDeviceLatencyCalibration('default')!;
      const changedPlan = computeAudioLatencyPlan({
        ctx: tsCtx,
        backend: 'audioworklet',
        deviceSampleRate: 44100,
        sessionSampleRate: 48000,
        profileSpec: profile,
        pdcLatencySamples: 0,
        limiterLookaheadSamples: 0,
        activeMonitorPlaybackDelaySamples: 0,
        connectedStreams: [{ channelIndex: 0, deviceId: 'default', reportedLatencySec: 0.005 }],
        calibrations: new Map([['default', cal]]),
      });
      expect(changedPlan.breakdown.sampleRateChangedSinceMeasurement).toBe(true);

      await loopbackEngine.dispose();
    } finally {
      await engine.dispose();
    }
  });

  it('6. Coherencia de latencia de inserts en rutas efectivas de Cutec MR402 y Fostex X-15 (sin omisiones, fugas ni doble PDC)', async () => {
    const sr: SessionSampleRate = 48000;
    const getInputChannelDelaySamples = (
      b: ReturnType<AudioEngine['getConnectionDiagnostics']>['audioEngine']['latencyBreakdown']
    ) =>
      Math.round(
        ((b.monitoringOneWayMs -
          (b.reportedCaptureLatencyMs + b.outputLatencyMs + b.extraBackendBlockMs + b.srcLatencyMs)) /
          1000) *
          sr
      );

    const captureTapePlaybackWaveform = (
      env: ReturnType<typeof createKernelEnv>,
      trackIdx = 0
    ): Float32Array => {
      env.tape.clear();
      env.kernel.resetAllDspStates();
      env.transport.pressStop();
      env.transport.seekToMeters(0.05);

      const bs = 128;
      const zero = new Float32Array(bs);
      const outL = new Float32Array(bs);
      const outR = new Float32Array(bs);
      const lineL = new Float32Array(bs);
      const lineR = new Float32Array(bs);

      env.transport.pressPlay();
      // Avanzar hasta que transporte alcance PLAY estable
      for (let w = 0; w < 160; w++) {
        env.kernel.processBlock({
          inputs: [zero, zero, zero, zero],
          outputs: [outL, outR],
          lineOut: [lineL, lineR],
          blockSize: bs,
        });
        if (env.transport.getState() === 'PLAY') break;
      }

      const samplesPerMeter = sr / env.hw.tapeSpeed.nominalSpeedMetersPerSec;
      const startSample = Math.round(
        env.transport.getPositionMeters() * samplesPerMeter
      );
      const offsetAhead = 256;
      const pulseLen = 24; // 1 ciclo completo a 2 kHz (sin componente DC; pasa limpio por cabezal inductivo)
      for (let k = 0; k < pulseLen; k++) {
        env.tape.writeSample(
          trackIdx,
          startSample + offsetAhead + k,
          0.12 * Math.sin((2 * Math.PI * k) / pulseLen)
        );
      }

      const totalBlocks = 14;
      const capture = new Float32Array(bs * totalBlocks);
      for (let b = 0; b < totalBlocks; b++) {
        env.kernel.processBlock({
          inputs: [zero, zero, zero, zero],
          outputs: [outL, outR],
          lineOut: [lineL, lineR],
          blockSize: bs,
        });
        for (let i = 0; i < bs; i++) {
          capture[b * bs + i] = outL[i] + outR[i];
        }
      }
      env.transport.pressStop();
      const peak = findFirstSignificantPeak(capture, 0.005);
      expect(peak.index).toBeGreaterThan(0);
      return capture;
    };

    const measureWaveLagDeltaSamples = (dryWave: Float32Array, wetWave: Float32Array): number => {
      let bestLag = 0;
      let bestCorr = -Infinity;
      for (let lag = -16; lag <= 600; lag++) {
        let corr = 0;
        const start = Math.max(0, -lag);
        const end = Math.min(dryWave.length, wetWave.length - lag);
        for (let i = start; i < end; i++) {
          corr += dryWave[i] * wetWave[i + lag];
        }
        if (corr > bestCorr) {
          bestCorr = corr;
          bestLag = lag;
        }
      }
      expect(bestCorr).toBeGreaterThan(1e-4);
      return bestLag;
    };

    // =========================================================================
    // 6A) CUTEC MR402: ch-N:post-eq en reproducción ('play'/'send') y entrada viva ('record')
    // =========================================================================
    {
      const env = createKernelEnv('cutec-mr402', sr);
      const eng = new AudioEngine(undefined, { machineId: 'cutec-mr402', sampleRate: sr });
      try {
        const setCutecAndSync = (ext: ReturnType<typeof createDefaultCutecMr402SystemSessionExtension>) => {
          env.kernel.applyCutecMr402Extension(ext, true);
          eng.updateCutecMr402Extension(() => ext);
        };
        const setCfgAndSync = (cfg: UniversalRoutingGraphConfig) => {
          env.kernel.setUniversalRoutingConfig(cfg);
          eng.updateUniversalRouting(cfg);
        };

        const baseExt = createDefaultCutecMr402SystemSessionExtension();
        baseExt.powerOn = true;
        baseExt.cassetteInserted = true;
        baseExt.masterFader = 0.75;
        baseExt.phonesLevel = 0.75;
        baseExt.monitorTracks = [true, true, true, true];
        baseExt.channels[0].status = 'play';
        baseExt.channels[0].outputLevel = 0.8;
        baseExt.channels[0].recordLevel = 0.8;
        baseExt.channels[0].inputSource = 'line';
        baseExt.channels[1].status = 'play';
        baseExt.channels[1].outputLevel = 0.8;

        // 1) MIXDOWN + Track 1 en 'play' con insert activo en ch-1:post-eq (96 muestras)
        baseExt.monitorMode = 'mixdown';
        setCutecAndSync(baseExt);
        setCfgAndSync(env.session.universalRouting!);
        const dryPbWave = captureTapePlaybackWaveform(env, 0);
        expect(eng.getConnectionDiagnostics().audioEngine.latencyBreakdown.activeMonitorPlaybackDelaySamples).toBe(0);
        expect(env.kernel.getActivePlaybackMonitorDelaySamples()).toBe(0);

        const cfgCh1PostEq = withPointInsertConfigured(
          env.session.universalRouting!,
          'ch-1:post-eq',
          'slot-cutec-posteq-1',
          'brickwall-limiter',
          false
        );
        setCfgAndSync(cfgCh1PostEq);
        const diagMixPlay = eng.getConnectionDiagnostics().audioEngine.latencyBreakdown;
        expect(diagMixPlay.activeMonitorPlaybackDelaySamples).toBe(96);
        expect(getInputChannelDelaySamples(diagMixPlay)).toBe(0);
        expect(env.kernel.getActivePlaybackMonitorDelaySamples()).toBe(96);
        const wetPbMixWave = captureTapePlaybackWaveform(env, 0);
        expect(Math.abs(measureWaveLagDeltaSamples(dryPbWave, wetPbMixWave) - 96)).toBeLessThanOrEqual(2);

        // 2) Bypass del slot y chainBypassed => 0 latencia añadida
        const cfgSlotBypassed = withPointInsertConfigured(
          env.session.universalRouting!,
          'ch-1:post-eq',
          'slot-cutec-posteq-1',
          'brickwall-limiter',
          true
        );
        setCfgAndSync(cfgSlotBypassed);
        expect(eng.getConnectionDiagnostics().audioEngine.latencyBreakdown.activeMonitorPlaybackDelaySamples).toBe(0);
        expect(env.kernel.getActivePlaybackMonitorDelaySamples()).toBe(0);

        const cfgChainBypassed = cloneRoutingConfig(cfgCh1PostEq);
        const ch1Conn = cfgChainBypassed.connections.find(
          (c) => c.type === 'insert' && c.sourceNodeId === 'ch-1:post-eq'
        )!;
        ch1Conn.chainBypassed = true;
        setCfgAndSync(cfgChainBypassed);
        expect(eng.getConnectionDiagnostics().audioEngine.latencyBreakdown.activeMonitorPlaybackDelaySamples).toBe(0);
        expect(env.kernel.getActivePlaybackMonitorDelaySamples()).toBe(0);

        // 3) MONITOR + Track 1 en 'play' (monitorTracks[0] = true) => 96 sin Master; monitorTracks[0] = false => 0
        const cfgPostEqAndMaster = withSlotConfigured(cfgCh1PostEq, 'slot-master-3', 'brickwall-limiter', false);
        setCfgAndSync(cfgPostEqAndMaster);
        const monPlayExt = structuredClone(baseExt);
        monPlayExt.monitorMode = 'monitor';
        monPlayExt.monitorTracks = [true, true, true, true];
        setCutecAndSync(monPlayExt);
        expect(eng.getConnectionDiagnostics().audioEngine.latencyBreakdown.activeMonitorPlaybackDelaySamples).toBe(96);
        expect(env.kernel.getActivePlaybackMonitorDelaySamples()).toBe(96);
        const wetPbMonWave = captureTapePlaybackWaveform(env, 0);
        expect(Math.abs(measureWaveLagDeltaSamples(dryPbWave, wetPbMonWave) - 96)).toBeLessThanOrEqual(2);

        const monMutedTrk1 = structuredClone(monPlayExt);
        monMutedTrk1.monitorTracks[0] = false;
        setCutecAndSync(monMutedTrk1);
        expect(eng.getConnectionDiagnostics().audioEngine.latencyBreakdown.activeMonitorPlaybackDelaySamples).toBe(0);
        expect(env.kernel.getActivePlaybackMonitorDelaySamples()).toBe(0);

        // 4) Track 1 en 'send': en 'mixdown' no entra en mixL/mixR (sin fuga de ch-1:post-eq); en 'monitor' con track habilitada sí entra (96)
        setCfgAndSync(cfgCh1PostEq);
        const sendMixExt = structuredClone(baseExt);
        sendMixExt.channels[0].status = 'send';
        sendMixExt.monitorMode = 'mixdown';
        setCutecAndSync(sendMixExt);
        expect(eng.getConnectionDiagnostics().audioEngine.latencyBreakdown.activeMonitorPlaybackDelaySamples).toBe(0);
        expect(env.kernel.getActivePlaybackMonitorDelaySamples()).toBe(0);

        const sendMonExt = structuredClone(sendMixExt);
        sendMonExt.monitorMode = 'monitor';
        sendMonExt.monitorTracks = [true, true, true, true];
        setCutecAndSync(sendMonExt);
        expect(eng.getConnectionDiagnostics().audioEngine.latencyBreakdown.activeMonitorPlaybackDelaySamples).toBe(96);
        expect(env.kernel.getActivePlaybackMonitorDelaySamples()).toBe(96);
        const wetPbSendWave = captureTapePlaybackWaveform(env, 0);
        expect(Math.abs(measureWaveLagDeltaSamples(dryPbWave, wetPbSendWave) - 96)).toBeLessThanOrEqual(2);

        // 5) Track 1 en 'record': ch-1:post-eq NO se filtra a activeMonitorPlaybackDelaySamples (ni en mixdown ni en monitor),
        //    y SÍ cuenta exactamente una vez en activeMonitorInputChannelDelaySamples bajo 'monitor' (con monitorTracks[0]=true)
        const recMonExt = structuredClone(baseExt);
        recMonExt.channels[0].status = 'record';
        recMonExt.monitorMode = 'monitor';
        recMonExt.monitorTracks = [true, true, true, true];
        setCutecAndSync(recMonExt);
        expect(eng.getConnectionDiagnostics().audioEngine.latencyBreakdown.activeMonitorPlaybackDelaySamples).toBe(0);
        expect(env.kernel.getActivePlaybackMonitorDelaySamples()).toBe(0);

        // Medición DSP de entrada viva en MONITOR sin inserts vs con ch-1:post-eq (96) + ch-1:post-preamp (96)
        setCfgAndSync(env.session.universalRouting!);
        const dryInLag = measureImpulsePeakLagSamples(env.kernel, 0, 0.25, 'phones');
        expect(getInputChannelDelaySamples(eng.getConnectionDiagnostics().audioEngine.latencyBreakdown)).toBe(0);

        setCfgAndSync(cfgCh1PostEq);
        const diagInPostEq = eng.getConnectionDiagnostics().audioEngine.latencyBreakdown;
        expect(getInputChannelDelaySamples(diagInPostEq)).toBe(96);
        const wetInPostEqLag = measureImpulsePeakLagSamples(env.kernel, 0, 0.25, 'phones');
        expect(Math.abs(wetInPostEqLag - dryInLag - 96)).toBeLessThanOrEqual(2);

        const cfgPreAndPostEq = withPointInsertConfigured(
          cfgCh1PostEq,
          'ch-1:post-preamp',
          'slot-cutec-postpre-1',
          'brickwall-limiter',
          false
        );
        setCfgAndSync(cfgPreAndPostEq);
        expect(getInputChannelDelaySamples(eng.getConnectionDiagnostics().audioEngine.latencyBreakdown)).toBe(192);
        const wetInBothLag = measureImpulsePeakLagSamples(env.kernel, 0, 0.25, 'phones');
        expect(Math.abs(wetInBothLag - dryInLag - 192)).toBeLessThanOrEqual(2);

        // En 'monitor' con monitorTracks[0] = false, entrada viva tampoco se monitoriza (0)
        const recMonMuted = structuredClone(recMonExt);
        recMonMuted.monitorTracks[0] = false;
        setCutecAndSync(recMonMuted);
        expect(getInputChannelDelaySamples(eng.getConnectionDiagnostics().audioEngine.latencyBreakdown)).toBe(0);

        // 6) ch-1:post-preamp cuando Track 1 está en 'play' NO se suma a la ruta de reproducción de cinta
        const cfgPostPreOnly = withPointInsertConfigured(
          env.session.universalRouting!,
          'ch-1:post-preamp',
          'slot-cutec-postpre-only',
          'brickwall-limiter',
          false
        );
        setCfgAndSync(cfgPostPreOnly);
        setCutecAndSync(baseExt); // ch1 = 'play', monitorMode = 'mixdown'
        expect(eng.getConnectionDiagnostics().audioEngine.latencyBreakdown.activeMonitorPlaybackDelaySamples).toBe(0);
        expect(env.kernel.getActivePlaybackMonitorDelaySamples()).toBe(0);

        // 7) No duplicación con PDC (subgrupo) + Master + ch-1:post-eq en MIXDOWN ('play')
        let fullCfg = withPointInsertConfigured(
          env.session.universalRouting!,
          'ch-1:post-eq',
          'slot-cutec-posteq-1',
          'brickwall-limiter',
          false
        ); // 96
        fullCfg = withSlotConfigured(fullCfg, 'slot-master-3', 'brickwall-limiter', false); // 96
        fullCfg = withSlotConfigured(fullCfg, 'slot-sub1-comp', 'brickwall-limiter', false); // subPDC = 96 -> mainBusCompensator = 96 (sin duplicar ch-1:post-eq)
        setCfgAndSync(fullCfg);
        const fullSummary = computeRoutingConfigLatencySummary(fullCfg, sr, 2, 4, 4);
        expect(fullSummary.mainBusCompensatorSamples).toBe(96);
        const expectedCutecTotal = 96 + 96 + 96; // mainBusCompensator(96) + master(96) + ch1-post-eq(96)
        expect(eng.getConnectionDiagnostics().audioEngine.latencyBreakdown.activeMonitorPlaybackDelaySamples).toBe(
          expectedCutecTotal
        );
        expect(env.kernel.getActivePlaybackMonitorDelaySamples()).toBe(expectedCutecTotal);
        const wetFullCutecWave = captureTapePlaybackWaveform(env, 0);
        expect(Math.abs(measureWaveLagDeltaSamples(dryPbWave, wetFullCutecWave) - expectedCutecTotal)).toBeLessThanOrEqual(3);
      } finally {
        await eng.dispose();
        env.kernel.dispose();
      }
    }

    // =========================================================================
    // 6B) FOSTEX X-15: inserts de Canales A/B solo cuando inputSelect === 'remix'
    // =========================================================================
    {
      const env = createKernelEnv('fostex-x15', sr);
      const eng = new AudioEngine(undefined, { machineId: 'fostex-x15', sampleRate: sr });
      try {
        const setX15AndSync = (ext: ReturnType<typeof createDefaultFostexX15SystemSessionExtension>) => {
          env.kernel.applyFostexX15Extension(ext, true);
          eng.updateFostexX15Extension(() => ext);
        };
        const setCfgAndSync = (cfg: UniversalRoutingGraphConfig) => {
          env.kernel.setUniversalRoutingConfig(cfg);
          eng.updateUniversalRouting(cfg);
        };

        const baseX15 = createDefaultFostexX15SystemSessionExtension();
        baseX15.phonesLevel = 0.75;
        baseX15.monmix[0].gain = 0.8;
        baseX15.monmix[0].pan = -1; // alimenta bus A (Canal A)
        baseX15.channels[0].inputSelect = 'remix';
        baseX15.channels[0].fader = 0.8;
        baseX15.channels[1].inputSelect = 'off';
        baseX15.channels[1].fader = 0.8;

        // 1) Canal A en 'remix' con insert activo en ch-1:post-eq (96 muestras)
        setX15AndSync(baseX15);
        setCfgAndSync(env.session.universalRouting!);
        const dryX15PbWave = captureTapePlaybackWaveform(env, 0);
        expect(eng.getConnectionDiagnostics().audioEngine.latencyBreakdown.activeMonitorPlaybackDelaySamples).toBe(0);
        expect(env.kernel.getActivePlaybackMonitorDelaySamples()).toBe(0);

        const cfgX15Ch1 = withPointInsertConfigured(
          env.session.universalRouting!,
          'ch-1:post-eq',
          'slot-x15-ch1-lim',
          'brickwall-limiter',
          false
        );
        setCfgAndSync(cfgX15Ch1);
        const diagX15Remix = eng.getConnectionDiagnostics().audioEngine.latencyBreakdown;
        expect(diagX15Remix.activeMonitorPlaybackDelaySamples).toBe(96);
        expect(getInputChannelDelaySamples(diagX15Remix)).toBe(0);
        expect(env.kernel.getActivePlaybackMonitorDelaySamples()).toBe(96);
        const wetX15RemixWave = captureTapePlaybackWaveform(env, 0);
        expect(Math.abs(measureWaveLagDeltaSamples(dryX15PbWave, wetX15RemixWave) - 96)).toBeLessThanOrEqual(2);

        // 2) Bypass del slot y chainBypassed => 0 latencia añadida
        const cfgX15Bypass = withPointInsertConfigured(
          env.session.universalRouting!,
          'ch-1:post-eq',
          'slot-x15-ch1-lim',
          'brickwall-limiter',
          true
        );
        setCfgAndSync(cfgX15Bypass);
        expect(eng.getConnectionDiagnostics().audioEngine.latencyBreakdown.activeMonitorPlaybackDelaySamples).toBe(0);
        expect(env.kernel.getActivePlaybackMonitorDelaySamples()).toBe(0);

        const cfgX15ChainByp = cloneRoutingConfig(cfgX15Ch1);
        const x15Conn = cfgX15ChainByp.connections.find(
          (c) => c.type === 'insert' && c.sourceNodeId === 'ch-1:post-eq'
        )!;
        x15Conn.chainBypassed = true;
        setCfgAndSync(cfgX15ChainByp);
        expect(eng.getConnectionDiagnostics().audioEngine.latencyBreakdown.activeMonitorPlaybackDelaySamples).toBe(0);
        expect(env.kernel.getActivePlaybackMonitorDelaySamples()).toBe(0);

        // 3) Canal A en 'line', 'mic' u 'off': el insert de ch-1 NO participa en la reproducción de cinta
        setCfgAndSync(cfgX15Ch1);
        for (const nonRemixMode of ['line', 'mic', 'off'] as const) {
          const extMode = structuredClone(baseX15);
          extMode.channels[0].inputSelect = nonRemixMode;
          setX15AndSync(extMode);
          const diagNonRemix = eng.getConnectionDiagnostics().audioEngine.latencyBreakdown;
          expect(diagNonRemix.activeMonitorPlaybackDelaySamples).toBe(0);
          expect(env.kernel.getActivePlaybackMonitorDelaySamples()).toBe(0);
          expect(getInputChannelDelaySamples(diagNonRemix)).toBe(
            nonRemixMode === 'off' ? 0 : 96
          );
          const waveNonRemix = captureTapePlaybackWaveform(env, 0);
          expect(Math.abs(measureWaveLagDeltaSamples(dryX15PbWave, waveNonRemix))).toBeLessThanOrEqual(2);
        }

        // Canal B en 'remix' con insert en ch-2:pre-fader (96) mientras Canal A está en 'line' (sin insert en ch-1)
        const cfgX15Ch2Only = withPointInsertConfigured(
          env.session.universalRouting!,
          'ch-2:pre-fader',
          'slot-x15-ch2-lim',
          'brickwall-limiter',
          false
        );
        setCfgAndSync(cfgX15Ch2Only);
        const extChBRemix = structuredClone(baseX15);
        extChBRemix.channels[0].inputSelect = 'line';
        extChBRemix.channels[1].inputSelect = 'remix';
        extChBRemix.monmix[0].pan = 1; // alimenta bus B
        setX15AndSync(extChBRemix);
        expect(eng.getConnectionDiagnostics().audioEngine.latencyBreakdown.activeMonitorPlaybackDelaySamples).toBe(96);
        expect(getInputChannelDelaySamples(eng.getConnectionDiagnostics().audioEngine.latencyBreakdown)).toBe(0);
        expect(env.kernel.getActivePlaybackMonitorDelaySamples()).toBe(96);

        // 4) No duplicación con PDC (subgrupo) + Master + tape-1:tape-playback en Canal A = 'remix'
        setX15AndSync(baseX15);
        let fullX15Cfg = withPointInsertConfigured(
          env.session.universalRouting!,
          'ch-1:post-eq',
          'slot-x15-ch1-lim',
          'brickwall-limiter',
          false
        ); // 96
        fullX15Cfg = withPointInsertConfigured(
          fullX15Cfg,
          'tape-1:tape-playback',
          'slot-x15-tapepb-1',
          'brickwall-limiter',
          false
        ); // 96
        fullX15Cfg = withSlotConfigured(fullX15Cfg, 'slot-master-3', 'brickwall-limiter', false); // 96
        fullX15Cfg = withSlotConfigured(fullX15Cfg, 'slot-sub1-comp', 'brickwall-limiter', false); // subPDC = 96 -> mainBusCompensator = 96
        setCfgAndSync(fullX15Cfg);
        const fullX15Summary = computeRoutingConfigLatencySummary(fullX15Cfg, sr, 2, 2, 4);
        expect(fullX15Summary.mainBusCompensatorSamples).toBe(96);
        const expectedX15Total = 96 + 96 + 96 + 96; // mainBusCompensator(96) + master(96) + ch1(96) + tapePb(96)
        expect(eng.getConnectionDiagnostics().audioEngine.latencyBreakdown.activeMonitorPlaybackDelaySamples).toBe(
          expectedX15Total
        );
        expect(env.kernel.getActivePlaybackMonitorDelaySamples()).toBe(expectedX15Total);
        const wetFullX15Wave = captureTapePlaybackWaveform(env, 0);
        expect(Math.abs(measureWaveLagDeltaSamples(dryX15PbWave, wetFullX15Wave) - expectedX15Total)).toBeLessThanOrEqual(3);
      } finally {
        await eng.dispose();
        env.kernel.dispose();
      }
    }

    // =========================================================================
    // 6C) Paridad de telemetría Worklet <-> AudioEngine para Cutec MR402 y Fostex X-15
    // =========================================================================
    {
      const cutecWb = createWorkletBackedEngine('cutec-mr402', sr, sr);
      try {
        await cutecWb.engine.ensureAudioContext();
        cutecWb.engine.updateCutecMr402Extension((prev) => ({
          ...prev,
          monitorMode: 'mixdown',
          channels: prev.channels.map((ch, idx) =>
            idx === 0 ? { ...ch, status: 'play' } : ch
          ) as typeof prev.channels,
        }));
        cutecWb.engine.updateUniversalRouting(
          withPointInsertConfigured(
            cutecWb.engine.getSnapshot().session.universalRouting!,
            'ch-1:post-eq',
            'slot-wb-cutec-posteq',
            'brickwall-limiter',
            false
          )
        );
        cutecWb.pumpBlocks(16);
        const cutecTel = [...cutecWb.outboundMessages]
          .reverse()
          .find((m): m is Extract<WorkletOutboundMessage, { type: 'telemetry' }> => m.type === 'telemetry')!;
        expect(cutecTel.activeMonitorPlaybackDelaySamples).toBe(96);
        expect(cutecWb.engine.getConnectionDiagnostics().audioEngine.latencyBreakdown.activeMonitorPlaybackDelaySamples).toBe(96);
      } finally {
        await cutecWb.engine.dispose();
      }

      const x15Wb = createWorkletBackedEngine('fostex-x15', sr, sr);
      try {
        await x15Wb.engine.ensureAudioContext();
        x15Wb.engine.updateFostexX15Extension((prev) => ({
          ...prev,
          channels: [
            { ...prev.channels[0], inputSelect: 'remix' },
            { ...prev.channels[1], inputSelect: 'off' },
          ],
        }));
        x15Wb.engine.updateUniversalRouting(
          withPointInsertConfigured(
            x15Wb.engine.getSnapshot().session.universalRouting!,
            'ch-1:post-eq',
            'slot-wb-x15-posteq',
            'brickwall-limiter',
            false
          )
        );
        x15Wb.pumpBlocks(16);
        const x15Tel = [...x15Wb.outboundMessages]
          .reverse()
          .find((m): m is Extract<WorkletOutboundMessage, { type: 'telemetry' }> => m.type === 'telemetry')!;
        expect(x15Tel.activeMonitorPlaybackDelaySamples).toBe(96);
        expect(x15Wb.engine.getConnectionDiagnostics().audioEngine.latencyBreakdown.activeMonitorPlaybackDelaySamples).toBe(96);
      } finally {
        await x15Wb.engine.dispose();
      }
    }
  });
});

