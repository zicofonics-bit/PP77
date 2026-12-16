import { describe, expect, it, vi } from 'vitest';
import type { SessionSampleRate } from '../../audio/AudioStandard';
import { SparseTapeMedium } from '../../cassette/Cassette';
import { getCassettePhysicalLengthMetersForFormat } from '../../cassette/CassetteFormat';
import { getDefaultParamsForProcessor } from '../../dsp/effects/UniversalProcessorCatalog';
import { Tascam244DspKernel } from '../../dsp/tape/TapeCoreKernel';
import { AudioEngine } from '../../engine/AudioEngine';
import type {
  AudioLatencyBreakdown,
  ComputedLatencyPlan,
} from '../../engine/AudioLatencyManager';
import { extractTransportControls, TransportEngine } from '../../engine/TransportEngine';
import {
  WorkletInboundMessage,
  WorkletOutboundMessage,
  WorkletProcessorCore,
} from '../../engine/WorkletProcessorCore';
import { resolveMachineHardwareConfig } from '../../machines/MachineRegistry';
import { createDefaultMm30SessionState } from '../../machines/yamahaMt44/Mm30MixerUnit';
import { createDefaultUniversalRoutingConfig } from '../../routing/UniversalRoutingEngine';
import type { UniversalRoutingGraphConfig } from '../../routing/UniversalRoutingTypes';
import { createDefaultFostexX15SystemSessionExtension } from '../../session/MachineSessionExtensions';
import { createInitialSessionForMachine } from '../../session/Session';

function createWorkletBackedEngine(
  machineId: 'yamaha-mt44' | 'fostex-x15',
  sampleRate: SessionSampleRate
) {
  let workletCore: WorkletProcessorCore | null = null;
  const postedMessages: WorkletInboundMessage[] = [];
  const outboundMessages: WorkletOutboundMessage[] = [];
  const createAudioContext = () =>
    ({
      sampleRate,
      state: 'running',
      audioWorklet: {
        addModule: async () => undefined,
      },
      createGain: () => ({ gain: { value: 1 }, connect: vi.fn(), disconnect: vi.fn() }),
      createChannelMerger: () => ({ connect: vi.fn(), disconnect: vi.fn() }),
      createChannelSplitter: () => ({ connect: vi.fn(), disconnect: vi.fn() }),
      destination: {},
      close: async () => undefined,
      resume: async () => undefined,
    } as unknown as AudioContext);

  const createWorkletNode = () => {
    const port = {
      onmessage: null as ((ev: MessageEvent<WorkletOutboundMessage>) => void) | null,
      postMessage: (data: WorkletInboundMessage) => {
        postedMessages.push(data);
        workletCore?.handleMessage(data);
      },
    };
    workletCore = new WorkletProcessorCore(sampleRate, (outbound) => {
      outboundMessages.push(outbound);
      port.onmessage?.({ data: outbound } as MessageEvent<WorkletOutboundMessage>);
    });
    return {
      port,
      onprocessorerror: null,
      connect: vi.fn(),
      disconnect: vi.fn(),
    } as unknown as AudioWorkletNode;
  };

  const engine = new AudioEngine(undefined, {
    machineId,
    sampleRate,
    createAudioContext,
    createWorkletNode,
    workletModuleUrl: '/mock/worklet.js',
  });

  const pumpBlocks = (count = 32) => {
    if (!workletCore) return;
    const bs = 128;
    const z = new Float32Array(bs);
    const outL = new Float32Array(bs);
    const outR = new Float32Array(bs);
    const effectiveBlocks = Math.max(count, 32);
    for (let i = 0; i < effectiveBlocks; i++) {
      workletCore.process([z, z, z, z], outL, outR, bs);
    }
  };

  const latestLatencyMsg = () =>
    [...postedMessages]
      .reverse()
      .find(
        (m): m is Extract<WorkletInboundMessage, { type: 'latencyCompensation' }> =>
          m.type === 'latencyCompensation'
      );

  const latestTelemetry = () =>
    [...outboundMessages]
      .reverse()
      .find(
        (m): m is Extract<WorkletOutboundMessage, { type: 'telemetry' }> =>
          m.type === 'telemetry'
      );

  const clearMessages = () => {
    postedMessages.length = 0;
    outboundMessages.length = 0;
  };

  const getWorkletKernel = (): Tascam244DspKernel => {
    return (workletCore as unknown as { kernel: Tascam244DspKernel }).kernel;
  };

  return {
    engine,
    postedMessages,
    outboundMessages,
    pumpBlocks,
    latestLatencyMsg,
    latestTelemetry,
    clearMessages,
    getWorkletKernel,
  };
}

function getLastComputedPlan(engine: AudioEngine): ComputedLatencyPlan {
  const plan = (engine as unknown as { lastComputedLatencyPlan: ComputedLatencyPlan | null })
    .lastComputedLatencyPlan;
  if (!plan) {
    throw new Error('lastComputedLatencyPlan es null (no se invalidó/recalculó aún)');
  }
  return plan;
}

function getInputChannelDelaySamples(b: AudioLatencyBreakdown, sampleRate: SessionSampleRate): number {
  return Math.round(
    ((b.monitoringOneWayMs -
      (b.reportedCaptureLatencyMs + b.outputLatencyMs + b.extraBackendBlockMs + b.srcLatencyMs)) /
      1000) *
      sampleRate
  );
}

function getEngineLockState(engine: AudioEngine): {
  activeTakeLockedRecordCompSamples: number | null;
  deferredMidTakeLatencyRecalc: boolean;
} {
  const internal = engine as unknown as {
    activeTakeLockedRecordCompSamples: number | null;
    deferredMidTakeLatencyRecalc: boolean;
  };
  return {
    activeTakeLockedRecordCompSamples: internal.activeTakeLockedRecordCompSamples,
    deferredMidTakeLatencyRecalc: internal.deferredMidTakeLatencyRecalc,
  };
}

function registerSyntheticConnectedDevices(
  engine: AudioEngine,
  devices: Array<{ deviceId: string; label: string; latencySec: number; channelCount?: number }>
) {
  const map = (engine as unknown as {
    deviceStreams: Map<string, Record<string, unknown>>;
  }).deviceStreams;
  for (const dev of devices) {
    map.set(dev.deviceId, {
      deviceId: dev.deviceId,
      stream: {},
      source: { connect: vi.fn(), disconnect: vi.fn() },
      splitter: { connect: vi.fn(), disconnect: vi.fn() },
      analyser: { connect: vi.fn(), disconnect: vi.fn() },
      meterWorkletNode: null,
      meterPeak: 0,
      meterPeakPerChannel: [0, 0],
      meterLastSignalTs: 0,
      channelCount: dev.channelCount ?? 2,
      trackLabel: dev.label,
      trackSettings: {
        deviceId: dev.deviceId,
        latency: dev.latencySec,
        channelCount: dev.channelCount ?? 2,
      },
      endedCleanups: [],
      muted: false,
      lastChannelGains: [],
    });
  }
}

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
  if (!slot) throw new Error(`Slot no encontrado: ${slotId}`);
  slot.processorType = processorType;
  slot.bypassed = bypassed;
  slot.params = getDefaultParamsForProcessor(processorType);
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

function measureTapePlaybackImpulseLagSamples(
  machineId: 'yamaha-mt44' | 'fostex-x15',
  sampleRate: SessionSampleRate,
  routingCfg: UniversalRoutingGraphConfig,
  applyExt: (kernel: Tascam244DspKernel) => void,
  monitoringMode: 'remix' | 'cue' = 'remix'
): number {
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
  const transport = new TransportEngine(
    lenMeters,
    hw.transport,
    hw.cassette.defaultFormatSpec,
    extractTransportControls(hw.controls)
  );
  const session = createInitialSessionForMachine({
    id: `sess-lag-${machineId}-${sampleRate}`,
    cassetteId: `cas-lag-${machineId}-${sampleRate}`,
    machineId,
    sampleRate,
    title: 'Lag Verify',
  });

  const kernel = new Tascam244DspKernel(sampleRate, tape, transport, hw, null);
  try {
    kernel.setPerformanceProfile('low-latency');
    kernel.setDbxEnabled(false);
    session.mixer.channels.forEach((c, idx) => kernel.setChannelState(idx, c, true));
    kernel.setMasterFader(0.75, true);
    kernel.setPhonesLevel(0.85, true);
    kernel.setMonitoringMode(monitoringMode);
    kernel.setUniversalRoutingConfig(routingCfg, true);
    applyExt(kernel);

    const bs = 128;
    const zero = new Float32Array(bs);
    const outL = new Float32Array(bs);
    const outR = new Float32Array(bs);
    const inputs = Array.from({ length: hw.controls.channelCount }, () => zero);

    transport.seekToMeters(0.05);
    transport.pressPlay();
    for (let w = 0; w < 160; w++) {
      kernel.processBlock({ inputs, outputs: [outL, outR], blockSize: bs });
      if (transport.getState() === 'PLAY') break;
    }

    const samplesPerMeter = sampleRate / hw.tapeSpeed.nominalSpeedMetersPerSec;
    const startSample = Math.round(transport.getPositionMeters() * samplesPerMeter);
    const offsetAhead = 256;
    const pulseLen = 24;
    for (let k = 0; k < pulseLen; k++) {
      tape.writeSample(
        0,
        startSample + offsetAhead + k,
        0.15 * Math.sin((2 * Math.PI * k) / pulseLen)
      );
    }

    const totalBlocks = 14;
    const captured = new Float32Array(bs * totalBlocks);
    for (let b = 0; b < totalBlocks; b++) {
      kernel.processBlock({
        inputs,
        outputs: [outL, outR],
        blockSize: bs,
      });
      captured.set(outL, b * bs);
    }

    let maxAbs = 0;
    let maxIdx = 0;
    for (let i = 0; i < captured.length; i++) {
      const a = Math.abs(captured[i]);
      if (a > maxAbs) {
        maxAbs = a;
        maxIdx = i;
      }
    }
    expect(maxAbs).toBeGreaterThan(1e-4);
    return maxIdx - offsetAhead;
  } finally {
    kernel.dispose();
  }
}

describe.each([44100, 48000] as const)(
  'Invalidación y recálculo de latencia ante cambios de routing (%i Hz)',
  (sr) => {
    const lim = Math.round(0.002 * sr); // Brickwall limiter lookahead: 88 @ 44.1k, 96 @ 48k

    describe('Yamaha MT44 — inputSource y mute', () => {
      it('actualiza inmediatamente lastComputedLatencyPlan, Worklet y telemetría al cambiar inputSource detenido, en reproducción y en monitorización', async () => {
        const wb = createWorkletBackedEngine('yamaha-mt44', sr);
        const eng = wb.engine;
        try {
          await eng.ensureAudioContext();

          let cfg = createDefaultUniversalRoutingConfig();
          cfg = withPointInsertConfigured(cfg, 'ch-1:post-eq', 'slot-mt44-ch1-lim', 'brickwall-limiter', false);
          cfg = withSlotConfigured(cfg, 'slot-master-3', 'brickwall-limiter', false);
          eng.updateUniversalRouting(cfg);
          eng.setMonitoringMode('remix');
          wb.pumpBlocks(16);

          eng.updateYamahaMt44Extension((prev) => {
            const mm30 = createDefaultMm30SessionState();
            mm30.channels[0].inputSource = 'mic-line';
            mm30.channels[0].fader = 0.75;
            mm30.masterFader = 0.75;
            return { ...prev, mm30: mm30 as unknown as Record<string, unknown> };
          });
          wb.pumpBlocks(16);
          const baselinePlan = getLastComputedPlan(eng);
          expect(baselinePlan.breakdown.activeMonitorPlaybackDelaySamples).toBe(lim);
          expect(getInputChannelDelaySamples(baselinePlan.breakdown, sr)).toBe(lim * 2);
          expect(wb.getWorkletKernel().getActivePlaybackMonitorDelaySamples()).toBe(lim);
          expect(wb.latestTelemetry()?.activeMonitorPlaybackDelaySamples).toBe(lim);

          // 1) Transporte detenido (STOP): mic-line -> tape en canal 1 con insert activo
          wb.clearMessages();
          eng.updateYamahaMt44Extension((prev) => {
            const mm30 = structuredClone(
              (prev.mm30 as unknown as ReturnType<typeof createDefaultMm30SessionState>) ??
                createDefaultMm30SessionState()
            );
            mm30.channels[0].inputSource = 'tape';
            return { ...prev, mm30: mm30 as unknown as Record<string, unknown> };
          });

          // Actualización INMEDIATA en lastComputedLatencyPlan y Worklet sin llamar antes a getConnectionDiagnostics()
          const afterTapeStopped = getLastComputedPlan(eng);
          expect(afterTapeStopped.breakdown.activeMonitorPlaybackDelaySamples).toBe(lim * 2);
          expect(getInputChannelDelaySamples(afterTapeStopped.breakdown, sr)).toBe(0);
          expect(wb.latestLatencyMsg()?.recordCompensationSamples).toBe(
            afterTapeStopped.recordCompensationSamples
          );
          expect(wb.getWorkletKernel().getRecordCompensationSamples()).toBe(
            afterTapeStopped.recordCompensationSamples
          );
          expect(wb.getWorkletKernel().getActivePlaybackMonitorDelaySamples()).toBe(lim * 2);
          wb.pumpBlocks(16);
          expect(wb.latestTelemetry()?.activeMonitorPlaybackDelaySamples).toBe(lim * 2);
          expect(
            getInputChannelDelaySamples(
              eng.getConnectionDiagnostics().audioEngine.latencyBreakdown,
              sr
            )
          ).toBe(0);

          // 2) Durante reproducción (PLAY): tape -> mic-line
          eng.play();
          wb.pumpBlocks(4);
          wb.clearMessages();
          eng.updateYamahaMt44Extension((prev) => {
            const mm30 = structuredClone(prev.mm30 as unknown as ReturnType<typeof createDefaultMm30SessionState>);
            mm30.channels[0].inputSource = 'mic-line';
            return { ...prev, mm30: mm30 as unknown as Record<string, unknown> };
          });
          const duringPlayPlan = getLastComputedPlan(eng);
          expect(duringPlayPlan.breakdown.activeMonitorPlaybackDelaySamples).toBe(lim);
          expect(getInputChannelDelaySamples(duringPlayPlan.breakdown, sr)).toBe(lim * 2);
          expect(wb.latestLatencyMsg()?.recordCompensationSamples).toBe(
            duringPlayPlan.recordCompensationSamples
          );
          expect(wb.getWorkletKernel().getRecordCompensationSamples()).toBe(
            duringPlayPlan.recordCompensationSamples
          );
          wb.pumpBlocks(16);
          expect(wb.latestTelemetry()?.activeMonitorPlaybackDelaySamples).toBe(lim);

          // 3) Durante monitorización: 'remix' (mic-line -> off -> tape) y 'cue' (pre-MM30)
          wb.clearMessages();
          eng.updateYamahaMt44Extension((prev) => {
            const mm30 = structuredClone(prev.mm30 as unknown as ReturnType<typeof createDefaultMm30SessionState>);
            mm30.channels[0].inputSource = 'off';
            return { ...prev, mm30: mm30 as unknown as Record<string, unknown> };
          });
          const afterOffPlan = getLastComputedPlan(eng);
          expect(afterOffPlan.breakdown.activeMonitorPlaybackDelaySamples).toBe(lim);
          expect(getInputChannelDelaySamples(afterOffPlan.breakdown, sr)).toBe(0);
          wb.pumpBlocks(16);
          expect(wb.latestTelemetry()?.activeMonitorPlaybackDelaySamples).toBe(lim);

          wb.clearMessages();
          eng.updateYamahaMt44Extension((prev) => {
            const mm30 = structuredClone(prev.mm30 as unknown as ReturnType<typeof createDefaultMm30SessionState>);
            mm30.channels[0].inputSource = 'tape';
            return { ...prev, mm30: mm30 as unknown as Record<string, unknown> };
          });
          expect(getLastComputedPlan(eng).breakdown.activeMonitorPlaybackDelaySamples).toBe(lim * 2);
          expect(wb.latestLatencyMsg()?.recordCompensationSamples).toBe(
            getLastComputedPlan(eng).recordCompensationSamples
          );
          wb.pumpBlocks(16);
          expect(wb.latestTelemetry()?.activeMonitorPlaybackDelaySamples).toBe(lim * 2);

          eng.setMonitoringMode('cue');
          wb.pumpBlocks(16);
          expect(getLastComputedPlan(eng).breakdown.activeMonitorPlaybackDelaySamples).toBe(0);
          expect(getInputChannelDelaySamples(getLastComputedPlan(eng).breakdown, sr)).toBe(0);

          eng.stop();
        } finally {
          await eng.dispose();
        }
      });

      it('actualiza al activar/desactivar mute en rutas activas y NO recalcula cuando el estado no altera la ruta efectiva', async () => {
        const wb = createWorkletBackedEngine('yamaha-mt44', sr);
        const eng = wb.engine;
        try {
          await eng.ensureAudioContext();

          let cfg = createDefaultUniversalRoutingConfig();
          cfg = withPointInsertConfigured(cfg, 'ch-1:post-eq', 'slot-mt44-mute-ch1', 'brickwall-limiter', false);
          cfg = withSlotConfigured(cfg, 'slot-master-3', 'brickwall-limiter', false);
          eng.updateUniversalRouting(cfg);
          eng.setMonitoringMode('remix');

          eng.updateYamahaMt44Extension((prev) => {
            const mm30 = createDefaultMm30SessionState();
            mm30.channels[0].inputSource = 'tape';
            mm30.channels[2].inputSource = 'off';
            return { ...prev, mm30: mm30 as unknown as Record<string, unknown> };
          });
          wb.pumpBlocks(16);
          expect(getLastComputedPlan(eng).breakdown.activeMonitorPlaybackDelaySamples).toBe(lim * 2);

          wb.clearMessages();
          eng.updateYamahaMt44Extension((prev) => {
            const mm30 = structuredClone(prev.mm30 as unknown as ReturnType<typeof createDefaultMm30SessionState>);
            mm30.channels[0].mute = true;
            return { ...prev, mm30: mm30 as unknown as Record<string, unknown> };
          });
          const mutedPlan = getLastComputedPlan(eng);
          expect(mutedPlan.breakdown.activeMonitorPlaybackDelaySamples).toBe(lim);
          expect(wb.latestLatencyMsg()?.recordCompensationSamples).toBe(mutedPlan.recordCompensationSamples);
          expect(wb.getWorkletKernel().getActivePlaybackMonitorDelaySamples()).toBe(lim);
          wb.pumpBlocks(16);
          expect(wb.latestTelemetry()?.activeMonitorPlaybackDelaySamples).toBe(lim);

          wb.clearMessages();
          eng.updateYamahaMt44Extension((prev) => {
            const mm30 = structuredClone(prev.mm30 as unknown as ReturnType<typeof createDefaultMm30SessionState>);
            mm30.channels[0].mute = false;
            return { ...prev, mm30: mm30 as unknown as Record<string, unknown> };
          });
          expect(getLastComputedPlan(eng).breakdown.activeMonitorPlaybackDelaySamples).toBe(lim * 2);
          expect(wb.getWorkletKernel().getActivePlaybackMonitorDelaySamples()).toBe(lim * 2);

          eng.updateYamahaMt44Extension((prev) => {
            const mm30 = structuredClone(prev.mm30 as unknown as ReturnType<typeof createDefaultMm30SessionState>);
            mm30.channels[0].inputSource = 'mic-line';
            mm30.channels[0].mute = false;
            return { ...prev, mm30: mm30 as unknown as Record<string, unknown> };
          });
          expect(getInputChannelDelaySamples(getLastComputedPlan(eng).breakdown, sr)).toBe(lim * 2);

          eng.updateYamahaMt44Extension((prev) => {
            const mm30 = structuredClone(prev.mm30 as unknown as ReturnType<typeof createDefaultMm30SessionState>);
            mm30.channels[0].mute = true;
            return { ...prev, mm30: mm30 as unknown as Record<string, unknown> };
          });
          expect(getInputChannelDelaySamples(getLastComputedPlan(eng).breakdown, sr)).toBe(0);

          // Asegurar que canal 0 parte de 'tape' y canal 1 sin inserts antes de medir invariancia
          eng.updateYamahaMt44Extension((prev) => {
            const mm30 = structuredClone(prev.mm30 as unknown as ReturnType<typeof createDefaultMm30SessionState>);
            mm30.channels[0].inputSource = 'tape';
            mm30.channels[0].mute = true;
            mm30.channels[1].inputSource = 'off'; // canal 2 sin inserts
            mm30.channels[1].mute = false;
            return { ...prev, mm30: mm30 as unknown as Record<string, unknown> };
          });

          const recomputeSpy = vi.spyOn(eng, 'recomputeAndPushLatencyCompensation');
          wb.clearMessages();

          // En REMIX: mute en canal 'off', y tape <-> off en canal muteado no alteran ruta efectiva
          eng.updateYamahaMt44Extension((prev) => {
            const mm30 = structuredClone(prev.mm30 as unknown as ReturnType<typeof createDefaultMm30SessionState>);
            mm30.channels[2].mute = true; // canal 3 en 'off'
            return { ...prev, mm30: mm30 as unknown as Record<string, unknown> };
          });
          eng.updateYamahaMt44Extension((prev) => {
            const mm30 = structuredClone(prev.mm30 as unknown as ReturnType<typeof createDefaultMm30SessionState>);
            mm30.channels[0].inputSource = 'off';
            return { ...prev, mm30: mm30 as unknown as Record<string, unknown> };
          });
          eng.updateYamahaMt44Extension((prev) => {
            const mm30 = structuredClone(prev.mm30 as unknown as ReturnType<typeof createDefaultMm30SessionState>);
            mm30.channels[0].inputSource = 'tape';
            return { ...prev, mm30: mm30 as unknown as Record<string, unknown> };
          });
          expect(recomputeSpy).not.toHaveBeenCalled();

          // En CUE: cambiar inputSource entre 'tape' y 'off' (sin entrada externa) tampoco altera la ruta
          eng.setMonitoringMode('cue');
          recomputeSpy.mockClear();
          wb.clearMessages();
          eng.updateYamahaMt44Extension((prev) => {
            const mm30 = structuredClone(prev.mm30 as unknown as ReturnType<typeof createDefaultMm30SessionState>);
            mm30.channels[0].mute = false;
            return { ...prev, mm30: mm30 as unknown as Record<string, unknown> };
          });
          eng.updateYamahaMt44Extension((prev) => {
            const mm30 = structuredClone(prev.mm30 as unknown as ReturnType<typeof createDefaultMm30SessionState>);
            mm30.channels[0].inputSource = 'off';
            return { ...prev, mm30: mm30 as unknown as Record<string, unknown> };
          });

          expect(recomputeSpy).not.toHaveBeenCalled();
          expect(wb.postedMessages.some((m) => m.type === 'latencyCompensation')).toBe(false);
          recomputeSpy.mockRestore();
        } finally {
          await eng.dispose();
        }
      });

      it('conserva compensaciones por entrada y mantiene congelada la compensación de una toma activa mid-take', async () => {
        const wb = createWorkletBackedEngine('yamaha-mt44', sr);
        const eng = wb.engine;
        try {
          await eng.ensureAudioContext();
          registerSyntheticConnectedDevices(eng, [
            { deviceId: 'dev-slow', label: 'USB Slow', latencySec: 0.02 },
            { deviceId: 'dev-fast', label: 'PCI Fast', latencySec: 0.005 },
          ]);
          eng.setDeviceLatencyManualTrim('dev-slow', 4, 'USB Slow');

          eng.updateYamahaMt44Extension((prev) => {
            const mm30 = createDefaultMm30SessionState();
            mm30.channels[0].inputSource = 'mic-line';
            mm30.channels[0].audioInputDeviceId = 'dev-slow';
            mm30.channels[1].inputSource = 'mic-line';
            mm30.channels[1].audioInputDeviceId = 'dev-fast';
            return { ...prev, mm30: mm30 as unknown as Record<string, unknown> };
          });

          const bothExtPlan = getLastComputedPlan(eng);
          expect(bothExtPlan.perInputDelaySamples[1]).toBeGreaterThan(0);
          const expectedDifferentialDelay = bothExtPlan.perInputDelaySamples[1];

          eng.updateYamahaMt44Extension((prev) => {
            const mm30 = structuredClone(prev.mm30 as unknown as ReturnType<typeof createDefaultMm30SessionState>);
            mm30.channels[0].mute = true;
            return { ...prev, mm30: mm30 as unknown as Record<string, unknown> };
          });
          expect(getLastComputedPlan(eng).perInputDelaySamples[1]).toBe(expectedDifferentialDelay);
          expect(eng.getDeviceLatencyCalibration('dev-slow')?.manualTrimMs).toBe(4);

          eng.updateYamahaMt44Extension((prev) => {
            const mm30 = structuredClone(prev.mm30 as unknown as ReturnType<typeof createDefaultMm30SessionState>);
            mm30.channels[0].mute = false;
            mm30.channels[0].inputSource = 'tape';
            return { ...prev, mm30: mm30 as unknown as Record<string, unknown> };
          });
          expect(getLastComputedPlan(eng).perInputDelaySamples[1]).toBe(0);
          expect(eng.getDeviceLatencyCalibration('dev-slow')?.manualTrimMs).toBe(4);

          eng.updateYamahaMt44Extension((prev) => {
            const mm30 = structuredClone(prev.mm30 as unknown as ReturnType<typeof createDefaultMm30SessionState>);
            mm30.channels[0].inputSource = 'mic-line';
            return { ...prev, mm30: mm30 as unknown as Record<string, unknown> };
          });
          expect(getLastComputedPlan(eng).perInputDelaySamples[1]).toBe(expectedDifferentialDelay);

          let cfg = createDefaultUniversalRoutingConfig();
          cfg = withPointInsertConfigured(cfg, 'ch-1:post-eq', 'slot-mt44-rec-ch1', 'brickwall-limiter', false);
          eng.updateUniversalRouting(cfg);
          eng.setMonitoringMode('remix');

          eng.updateYamahaMt44Extension((prev) => {
            const mm30 = structuredClone(prev.mm30 as unknown as ReturnType<typeof createDefaultMm30SessionState>);
            mm30.channels[0].inputSource = 'mic-line';
            mm30.channels[1].inputSource = 'tape';
            return {
              ...prev,
              mt44: {
                ...prev.mt44,
                tracks: prev.mt44.tracks.map((tr, i) =>
                  i === 0 ? { ...tr, mode: 'rec' } : { ...tr, mode: 'play' }
                ) as typeof prev.mt44.tracks,
              },
              mm30: mm30 as unknown as Record<string, unknown>,
            };
          });
          const recResult = await eng.startOrPunchInRecord(true);
          expect(recResult.ok).toBe(true);
          wb.pumpBlocks(4);
          const lockedComp = getEngineLockState(eng).activeTakeLockedRecordCompSamples;
          expect(lockedComp).not.toBeNull();

          eng.updateYamahaMt44Extension((prev) => {
            const mm30 = structuredClone(prev.mm30 as unknown as ReturnType<typeof createDefaultMm30SessionState>);
            mm30.channels[0].inputSource = 'tape';
            return { ...prev, mm30: mm30 as unknown as Record<string, unknown> };
          });

          const midTakeLock = getEngineLockState(eng);
          expect(midTakeLock.activeTakeLockedRecordCompSamples).toBe(lockedComp);
          expect(midTakeLock.deferredMidTakeLatencyRecalc).toBe(true);
          expect(getLastComputedPlan(eng).recordCompensationSamples).toBe(lockedComp);
          expect(wb.getWorkletKernel().getRecordCompensationSamples()).toBe(lockedComp);

          eng.stop();
          const postStopLock = getEngineLockState(eng);
          expect(postStopLock.activeTakeLockedRecordCompSamples).toBeNull();
          expect(postStopLock.deferredMidTakeLatencyRecalc).toBe(false);
          expect(getLastComputedPlan(eng).recordCompensationSamples).not.toBe(lockedComp);
        } finally {
          await eng.dispose();
        }
      });
    });

    describe('Fostex X-15 — inputSelect e inserts A/B', () => {
      it('fuerza recálculo inmediato en remix -> mic, remix -> line y remix -> off (detenido y en reproducción), sin valores obsoletos', async () => {
        const wb = createWorkletBackedEngine('fostex-x15', sr);
        const eng = wb.engine;
        try {
          await eng.ensureAudioContext();

          let cfg = createDefaultUniversalRoutingConfig();
          cfg = withPointInsertConfigured(cfg, 'ch-1:post-eq', 'slot-x15-ch1', 'brickwall-limiter', false);
          eng.updateUniversalRouting(cfg);
          eng.updateFostexX15Extension((prev) => ({
            ...prev,
            channels: [
              { ...prev.channels[0], inputSelect: 'remix', fader: 0.8 },
              { ...prev.channels[1], inputSelect: 'off', fader: 0.8 },
            ],
          }));
          wb.pumpBlocks(16);

          const baseRemixPlan = getLastComputedPlan(eng);
          expect(baseRemixPlan.breakdown.activeMonitorPlaybackDelaySamples).toBe(lim);
          expect(getInputChannelDelaySamples(baseRemixPlan.breakdown, sr)).toBe(0);
          expect(wb.latestTelemetry()?.activeMonitorPlaybackDelaySamples).toBe(lim);

          // 1) remix -> mic (detenido)
          wb.clearMessages();
          eng.updateFostexX15Extension((prev) => ({
            ...prev,
            channels: [
              { ...prev.channels[0], inputSelect: 'mic' },
              prev.channels[1],
            ],
          }));
          const afterMic = getLastComputedPlan(eng);
          expect(afterMic.breakdown.activeMonitorPlaybackDelaySamples).toBe(0);
          expect(getInputChannelDelaySamples(afterMic.breakdown, sr)).toBe(lim);
          expect(afterMic.recordCompensationSamples).not.toBe(baseRemixPlan.recordCompensationSamples);
          expect(wb.latestLatencyMsg()?.recordCompensationSamples).toBe(afterMic.recordCompensationSamples);
          expect(wb.getWorkletKernel().getRecordCompensationSamples()).toBe(afterMic.recordCompensationSamples);
          expect(wb.getWorkletKernel().getActivePlaybackMonitorDelaySamples()).toBe(0);
          wb.pumpBlocks(16);
          expect(wb.latestTelemetry()?.activeMonitorPlaybackDelaySamples).toBe(0);

          // 2) Volver a remix durante PLAY -> remix -> line
          eng.play();
          eng.updateFostexX15Extension((prev) => ({
            ...prev,
            channels: [
              { ...prev.channels[0], inputSelect: 'remix' },
              prev.channels[1],
            ],
          }));
          expect(getLastComputedPlan(eng).breakdown.activeMonitorPlaybackDelaySamples).toBe(lim);
          wb.pumpBlocks(16);
          expect(wb.latestTelemetry()?.activeMonitorPlaybackDelaySamples).toBe(lim);

          wb.clearMessages();
          eng.updateFostexX15Extension((prev) => ({
            ...prev,
            channels: [
              { ...prev.channels[0], inputSelect: 'line' },
              prev.channels[1],
            ],
          }));
          const afterLine = getLastComputedPlan(eng);
          expect(afterLine.breakdown.activeMonitorPlaybackDelaySamples).toBe(0);
          expect(getInputChannelDelaySamples(afterLine.breakdown, sr)).toBe(lim);
          expect(wb.latestLatencyMsg()?.recordCompensationSamples).toBe(afterLine.recordCompensationSamples);
          expect(wb.getWorkletKernel().getActivePlaybackMonitorDelaySamples()).toBe(0);
          wb.pumpBlocks(16);
          expect(wb.latestTelemetry()?.activeMonitorPlaybackDelaySamples).toBe(0);

          // Invariante: mic <-> line sobre el mismo dispositivo no recalcula ni emite mensaje redundante
          const recomputeSpy = vi.spyOn(eng, 'recomputeAndPushLatencyCompensation');
          wb.clearMessages();
          eng.updateFostexX15Extension((prev) => ({
            ...prev,
            channels: [
              { ...prev.channels[0], inputSelect: 'mic' },
              prev.channels[1],
            ],
          }));
          expect(recomputeSpy).not.toHaveBeenCalled();
          expect(wb.postedMessages.some((m) => m.type === 'latencyCompensation')).toBe(false);
          recomputeSpy.mockRestore();

          // 3) remix -> off (en reproducción): limpia valores anteriores tanto de playback como de input
          eng.updateFostexX15Extension((prev) => ({
            ...prev,
            channels: [
              { ...prev.channels[0], inputSelect: 'remix' },
              prev.channels[1],
            ],
          }));
          expect(getLastComputedPlan(eng).breakdown.activeMonitorPlaybackDelaySamples).toBe(lim);

          wb.clearMessages();
          eng.updateFostexX15Extension((prev) => ({
            ...prev,
            channels: [
              { ...prev.channels[0], inputSelect: 'off' },
              prev.channels[1],
            ],
          }));
          const afterOff = getLastComputedPlan(eng);
          expect(afterOff.breakdown.activeMonitorPlaybackDelaySamples).toBe(0);
          expect(getInputChannelDelaySamples(afterOff.breakdown, sr)).toBe(0);
          expect(afterOff.recordCompensationSamples).not.toBe(baseRemixPlan.recordCompensationSamples);
          expect(wb.latestLatencyMsg()?.recordCompensationSamples).toBe(afterOff.recordCompensationSamples);
          expect(wb.getWorkletKernel().getRecordCompensationSamples()).toBe(afterOff.recordCompensationSamples);
          wb.pumpBlocks(16);
          expect(wb.latestTelemetry()?.activeMonitorPlaybackDelaySamples).toBe(0);

          eng.stop();
        } finally {
          await eng.dispose();
        }
      });

      it('incluye inserts A/B únicamente cuando la ruta los atraviesa (coherente con lag real DSP)', async () => {
        const wb = createWorkletBackedEngine('fostex-x15', sr);
        const eng = wb.engine;
        try {
          await eng.ensureAudioContext();

          eng.updateFostexX15Extension((prev) => ({
            ...prev,
            channels: [
              { ...prev.channels[0], inputSelect: 'off', fader: 0.8 },
              { ...prev.channels[1], inputSelect: 'remix', fader: 0.8 },
            ],
          }));
          expect(getLastComputedPlan(eng).breakdown.activeMonitorPlaybackDelaySamples).toBe(0);

          let cfg = createDefaultUniversalRoutingConfig();
          cfg = withPointInsertConfigured(cfg, 'ch-1:post-eq', 'slot-x15-a', 'brickwall-limiter', false);
          eng.updateUniversalRouting(cfg);
          expect(getLastComputedPlan(eng).breakdown.activeMonitorPlaybackDelaySamples).toBe(0);
          expect(getInputChannelDelaySamples(getLastComputedPlan(eng).breakdown, sr)).toBe(0);

          cfg = withPointInsertConfigured(cfg, 'ch-2:pre-fader', 'slot-x15-b', 'brickwall-limiter', false);
          eng.updateUniversalRouting(cfg);
          expect(getLastComputedPlan(eng).breakdown.activeMonitorPlaybackDelaySamples).toBe(lim);

          const cfgOnlyA = withPointInsertConfigured(
            createDefaultUniversalRoutingConfig(),
            'ch-1:post-eq',
            'slot-x15-a',
            'brickwall-limiter',
            false
          );
          const lagRemixA = measureTapePlaybackImpulseLagSamples(
            'fostex-x15',
            sr,
            cfgOnlyA,
            (k) => {
              const ext = createDefaultFostexX15SystemSessionExtension();
              ext.monmix[0].gain = 0.8;
              ext.monmix[0].pan = -1;
              ext.channels[0].inputSelect = 'remix';
              ext.channels[1].inputSelect = 'off';
              k.applyFostexX15Extension(ext, true);
            }
          );
          const lagOffA = measureTapePlaybackImpulseLagSamples(
            'fostex-x15',
            sr,
            cfgOnlyA,
            (k) => {
              const ext = createDefaultFostexX15SystemSessionExtension();
              ext.monmix[0].gain = 0.8;
              ext.monmix[0].pan = -1;
              ext.channels[0].inputSelect = 'off';
              ext.channels[1].inputSelect = 'off';
              k.applyFostexX15Extension(ext, true);
            }
          );
          expect(Math.abs(lagRemixA - lagOffA - lim)).toBeLessThanOrEqual(2);

          const cfgBypassB = withPointInsertConfigured(cfg, 'ch-2:pre-fader', 'slot-x15-b', 'brickwall-limiter', true);
          eng.updateUniversalRouting(cfgBypassB);
          expect(getLastComputedPlan(eng).breakdown.activeMonitorPlaybackDelaySamples).toBe(0);

          eng.updateUniversalRouting(cfg);
          expect(getLastComputedPlan(eng).breakdown.activeMonitorPlaybackDelaySamples).toBe(lim);
          eng.updateFostexX15Extension((prev) => ({
            ...prev,
            channels: [
              prev.channels[0],
              { ...prev.channels[1], inputSelect: 'off' },
            ],
          }));
          expect(getLastComputedPlan(eng).breakdown.activeMonitorPlaybackDelaySamples).toBe(0);
          expect(wb.getWorkletKernel().getActivePlaybackMonitorDelaySamples()).toBe(0);
        } finally {
          await eng.dispose();
        }
      });

      it('conserva compensación congelada durante toma activa y preserva calibración por entrada al conmutar inputSelect', async () => {
        const wb = createWorkletBackedEngine('fostex-x15', sr);
        const eng = wb.engine;
        try {
          await eng.ensureAudioContext();
          registerSyntheticConnectedDevices(eng, [
            { deviceId: 'x15-dev-a', label: 'Interface A', latencySec: 0.018 },
            { deviceId: 'x15-dev-b', label: 'Interface B', latencySec: 0.004 },
          ]);
          eng.setDeviceLatencyManualTrim('x15-dev-a', 3, 'Interface A');

          eng.updateFostexX15Extension((prev) => ({
            ...prev,
            channels: [
              { ...prev.channels[0], inputSelect: 'mic', audioInputDeviceId: 'x15-dev-a', recAssign: 1 },
              { ...prev.channels[1], inputSelect: 'line', audioInputDeviceId: 'x15-dev-b', recAssign: 2 },
            ],
          }));
          const alignedSamples = getLastComputedPlan(eng).perInputDelaySamples[1];
          expect(alignedSamples).toBeGreaterThan(0);

          let cfg = createDefaultUniversalRoutingConfig();
          cfg = withPointInsertConfigured(cfg, 'ch-1:post-eq', 'slot-x15-rec-lock', 'brickwall-limiter', false);
          eng.updateUniversalRouting(cfg);
          const recRes = await eng.startOrPunchInRecord(true);
          expect(recRes.ok).toBe(true);
          wb.pumpBlocks(4);

          const lockedComp = getEngineLockState(eng).activeTakeLockedRecordCompSamples;
          expect(lockedComp).not.toBeNull();

          eng.updateFostexX15Extension((prev) => ({
            ...prev,
            channels: [
              { ...prev.channels[0], inputSelect: 'remix' },
              prev.channels[1],
            ],
          }));
          expect(getEngineLockState(eng).activeTakeLockedRecordCompSamples).toBe(lockedComp);
          expect(getEngineLockState(eng).deferredMidTakeLatencyRecalc).toBe(true);
          expect(getLastComputedPlan(eng).recordCompensationSamples).toBe(lockedComp);
          expect(wb.getWorkletKernel().getRecordCompensationSamples()).toBe(lockedComp);
          expect(eng.getDeviceLatencyCalibration('x15-dev-a')?.manualTrimMs).toBe(3);

          eng.stop();
          expect(getEngineLockState(eng).activeTakeLockedRecordCompSamples).toBeNull();
          expect(getEngineLockState(eng).deferredMidTakeLatencyRecalc).toBe(false);
          expect(getLastComputedPlan(eng).recordCompensationSamples).not.toBe(lockedComp);

          eng.updateFostexX15Extension((prev) => ({
            ...prev,
            channels: [
              { ...prev.channels[0], inputSelect: 'mic' },
              prev.channels[1],
            ],
          }));
          expect(getLastComputedPlan(eng).perInputDelaySamples[1]).toBe(alignedSamples);
        } finally {
          await eng.dispose();
        }
      });
    });
  }
);
