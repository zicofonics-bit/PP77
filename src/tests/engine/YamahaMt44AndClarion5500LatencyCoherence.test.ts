// @vitest-environment jsdom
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
import type { Clarion5500SystemSessionExtension } from '../../machines/clarion5500/Clarion5500Types';
import { resolveMachineHardwareConfig } from '../../machines/MachineRegistry';
import { createDefaultMm30SessionState } from '../../machines/yamahaMt44/Mm30MixerUnit';
import { createDefaultPb44SessionState } from '../../machines/yamahaMt44/Pb44PatchbayUnit';
import {
  computeRoutingConfigLatencySummary,
  createDefaultUniversalRoutingConfig,
  isInsertionPointSupportedByMachine,
} from '../../routing/UniversalRoutingEngine';
import type { UniversalRoutingGraphConfig } from '../../routing/UniversalRoutingTypes';
import {
  createDefaultClarion5500SystemSessionExtension,
  createDefaultYamahaMt44SystemSessionExtension,
} from '../../session/MachineSessionExtensions';
import { createInitialSessionForMachine } from '../../session/Session';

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
  bypassed = false,
  paramOverrides?: Record<string, number>
): UniversalRoutingGraphConfig {
  const next = cloneRoutingConfig(cfg);
  const slot = next.processorSlots.find((s) => s.id === slotId);
  if (!slot) throw new Error(`Slot no encontrado: ${slotId}`);
  slot.processorType = processorType;
  slot.bypassed = bypassed;
  slot.params = { ...getDefaultParamsForProcessor(processorType), ...(paramOverrides ?? {}) };
  return next;
}

function withPointInsertConfigured(
  cfg: UniversalRoutingGraphConfig,
  pointId: string,
  slotId: string,
  processorType: UniversalRoutingGraphConfig['processorSlots'][number]['processorType'],
  bypassed = false,
  chainBypassed = false,
  paramOverrides?: Record<string, number>
): UniversalRoutingGraphConfig {
  const next = cloneRoutingConfig(cfg);
  const existingSlot = next.processorSlots.find((s) => s.id === slotId);
  if (existingSlot) {
    existingSlot.processorType = processorType;
    existingSlot.bypassed = bypassed;
    existingSlot.params = { ...getDefaultParamsForProcessor(processorType), ...(paramOverrides ?? {}) };
  } else {
    next.processorSlots.push({
      id: slotId,
      label: slotId,
      processorType,
      bypassed,
      params: { ...getDefaultParamsForProcessor(processorType), ...(paramOverrides ?? {}) },
    });
  }
  const existingConn = next.connections.find(
    (c) => c.type === 'insert' && c.sourceNodeId === pointId
  );
  if (existingConn) {
    existingConn.enabled = true;
    existingConn.chainBypassed = chainBypassed;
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
      chainBypassed,
      virtualExternal: false,
      params: { gain: 1, pan: 0 },
      processorSlotIds: [slotId],
    });
  }
  return next;
}

function withSourceSendToMaster(
  cfg: UniversalRoutingGraphConfig,
  sourceNodeId: string,
  busId = 'subgroup-1',
  gain = 0.85,
  tapPoint: 'pre-fader' | 'post-fader' | 'post-eq' = 'pre-fader',
  busSlotType?: UniversalRoutingGraphConfig['processorSlots'][number]['processorType'],
  busLookaheadMs?: number,
  insertTap?: 'pre-insert' | 'post-fx1' | 'post-fx2' | 'post-insert'
): UniversalRoutingGraphConfig {
  let next = cloneRoutingConfig(cfg);
  if (busSlotType) {
    const bus = next.buses.find((b) => b.id === busId);
    if (!bus) throw new Error(`Bus no encontrado: ${busId}`);
    const slotId = bus.insertSlotIds[0] ?? `slot-${busId}-1`;
    if (!bus.insertSlotIds.includes(slotId)) {
      bus.insertSlotIds.push(slotId);
    }
    next = withSlotConfigured(
      next,
      slotId,
      busSlotType,
      false,
      busLookaheadMs !== undefined ? { lookaheadMs: busLookaheadMs } : undefined
    );
  }
  next.connections.push({
    id: `conn-send-${sourceNodeId}-${busId}`,
    type: 'send',
    sourceNodeId,
    destinationNodeId: busId,
    signalType: 'aux-feed',
    channelFormat: 'stereo',
    conversionMode: 'auto',
    enabled: true,
    chainBypassed: false,
    virtualExternal: false,
    params: {
      gain,
      pan: 0,
      preFader: tapPoint === 'pre-fader',
      ...(insertTap ? { insertTap } : {}),
    },
    processorSlotIds: [],
  });
  return next;
}

function createKernelEnv(
  machineId: 'yamaha-mt44' | 'clarion-5500',
  sampleRate: SessionSampleRate
) {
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
    id: `coherence-${machineId}-${sampleRate}`,
    cassetteId: `cas-coherence-${machineId}-${sampleRate}`,
    machineId,
    sampleRate,
  });
  const kernel = new Tascam244DspKernel(sampleRate, tape, transport, hw, secondaryTape);
  kernel.setPerformanceProfile('low-latency');
  kernel.setDbxEnabled(false);
  session.mixer.channels.forEach((c, idx) => kernel.setChannelState(idx, c, true));
  kernel.setMasterFader(0.75, true);
  kernel.setPhonesLevel(0.85, true);
  kernel.setMonitoringMode(session.monitoringMode);
  return { hw, lenMeters, tape, secondaryTape, transport, session, kernel };
}

function createWorkletBackedEngine(
  machineId: 'yamaha-mt44' | 'clarion-5500',
  sampleRate: SessionSampleRate
) {
  let workletCore: WorkletProcessorCore | null = null;
  const postedMessages: WorkletInboundMessage[] = [];
  const outboundMessages: WorkletOutboundMessage[] = [];
  const createAudioContext = () =>
    ({
      sampleRate,
      state: 'running',
      audioWorklet: { addModule: async () => undefined },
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
    const n = Math.max(count, 32);
    for (let i = 0; i < n; i++) {
      workletCore.process([z, z, z, z], outL, outR, bs);
    }
  };

  const latestTelemetry = () =>
    [...outboundMessages]
      .reverse()
      .find(
        (m): m is Extract<WorkletOutboundMessage, { type: 'telemetry' }> => m.type === 'telemetry'
      );

  const latestLatencyMsg = () =>
    [...postedMessages]
      .reverse()
      .find(
        (m): m is Extract<WorkletInboundMessage, { type: 'latencyCompensation' }> =>
          m.type === 'latencyCompensation'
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
    pumpBlocks,
    latestTelemetry,
    latestLatencyMsg,
    clearMessages,
    getWorkletKernel,
  };
}

function getLastComputedPlan(engine: AudioEngine): ComputedLatencyPlan {
  const plan = (engine as unknown as { lastComputedLatencyPlan: ComputedLatencyPlan | null })
    .lastComputedLatencyPlan;
  if (!plan) throw new Error('lastComputedLatencyPlan es null');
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

function measureExternalInputImpulseLagSamples(
  kernel: Tascam244DspKernel,
  channelIndex = 0,
  impulseVal = 0.08
): number {
  kernel.resetAllDspStates();
  const bs = 128;
  const totalBlocks = 12;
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
    for (let i = 0; i < bs; i++) {
      capture[b * bs + i] = Math.max(Math.abs(outL[i]), Math.abs(outR[i]));
    }
  }
  let bestIdx = -1;
  let bestVal = 0;
  for (let i = 0; i < capture.length; i++) {
    if (capture[i] > bestVal) {
      bestVal = capture[i];
      bestIdx = i;
    }
  }
  expect(bestVal).toBeGreaterThan(0.001);
  return bestIdx - impOffset;
}

function measureTapePlaybackImpulseLagSamples(
  env: ReturnType<typeof createKernelEnv>,
  trackIndex = 0,
  impulseAmp = 0.14
): number {
  const { hw, tape, transport, kernel, session } = env;
  const sr = session.sampleRate;
  kernel.resetAllDspStates();
  const bs = 128;
  const zero = new Float32Array(bs);
  const outL = new Float32Array(bs);
  const outR = new Float32Array(bs);
  const lineL = new Float32Array(bs);
  const lineR = new Float32Array(bs);
  const inputs = Array.from({ length: hw.controls.channelCount }, () => zero);

  transport.seekToMeters(0.05);
  transport.pressPlay();
  for (let w = 0; w < 160; w++) {
    kernel.processBlock({ inputs, outputs: [outL, outR], lineOut: [lineL, lineR], blockSize: bs });
    if (transport.getState() === 'PLAY') break;
  }

  const samplesPerMeter = sr / hw.tapeSpeed.nominalSpeedMetersPerSec;
  const startSample = Math.round(transport.getPositionMeters() * samplesPerMeter);
  const offsetAhead = 256;
  const pulseLen = 16;
  for (let k = 0; k < pulseLen; k++) {
    tape.writeSample(
      trackIndex,
      startSample + offsetAhead + k,
      impulseAmp * Math.sin((Math.PI * (k + 0.5)) / pulseLen)
    );
  }

  const totalBlocks = 14;
  const captured = new Float32Array(bs * totalBlocks);
  for (let b = 0; b < totalBlocks; b++) {
    kernel.processBlock({ inputs, outputs: [outL, outR], lineOut: [lineL, lineR], blockSize: bs });
    for (let i = 0; i < bs; i++) {
      captured[b * bs + i] = Math.max(Math.abs(outL[i]), Math.abs(outR[i]));
    }
  }
  const peakInPulse = Math.floor(pulseLen / 2);
  let maxVal = 0;
  let maxIdx = 0;
  for (let i = 0; i < captured.length; i++) {
    if (captured[i] > maxVal) {
      maxVal = captured[i];
      maxIdx = i;
    }
  }
  expect(maxVal).toBeGreaterThan(1e-4);
  return maxIdx - (offsetAhead + peakInPulse);
}

function measureClarionExtensionPeakLag(
  sampleRate: SessionSampleRate,
  routingCfg: UniversalRoutingGraphConfig,
  configureExt: (ext: Clarion5500SystemSessionExtension) => void,
  mode: 'input' | 'tape',
  inputChIndex = 0,
  tapeTrackIndex = 0
): {
  measuredLag: number;
  kernelDeclaredPlayback: number;
} {
  const env = createKernelEnv('clarion-5500', sampleRate);
  try {
    const ext = createDefaultClarion5500SystemSessionExtension();
    ext.xd5500.powerOn = true;
    ext.xa5500.powerOn = true;
    ext.xa5500.masterLevel = 0.8;
    ext.xa5500.phonesLevel = 0.85;
    ext.xa5500.echo.mode = 'off';
    ext.xa5500.rhythm.running = false;
    configureExt(ext);

    env.kernel.setUniversalRoutingConfig(routingCfg, true);
    env.kernel.applyClarion5500Extension(ext, true);
    const kernelDeclaredPlayback = env.kernel.getActivePlaybackMonitorDelaySamples();

    const measuredLag =
      mode === 'input'
        ? measureExternalInputImpulseLagSamples(env.kernel, inputChIndex)
        : measureTapePlaybackImpulseLagSamples(env, tapeTrackIndex);

    return { measuredLag, kernelDeclaredPlayback };
  } finally {
    env.kernel.dispose();
  }
}

function measureYamahaExtensionPeakLag(
  sampleRate: SessionSampleRate,
  routingCfg: UniversalRoutingGraphConfig,
  monitoringMode: 'remix' | 'cue',
  configureExt: (
    mt44: ReturnType<typeof createDefaultYamahaMt44SystemSessionExtension>['mt44'],
    mm30: ReturnType<typeof createDefaultMm30SessionState>,
    pb44: ReturnType<typeof createDefaultPb44SessionState>
  ) => void,
  mode: 'input' | 'tape',
  inputChIndex = 0,
  tapeTrackIndex = 0
): {
  measuredLag: number;
  kernelDeclaredPlayback: number;
} {
  const env = createKernelEnv('yamaha-mt44', sampleRate);
  try {
    const baseExt = createDefaultYamahaMt44SystemSessionExtension();
    const mm30 = createDefaultMm30SessionState();
    const pb44 = createDefaultPb44SessionState();
    mm30.masterFader = 0.8;
    mm30.phonesLevel = 0.85;
    configureExt(baseExt.mt44, mm30, pb44);

    env.kernel.setMonitoringMode(monitoringMode);
    env.kernel.setUniversalRoutingConfig(routingCfg, true);
    env.kernel.applyYamahaMt44Extension({
      ...baseExt,
      mm30: mm30 as unknown as Record<string, unknown>,
      pb44: pb44 as unknown as Record<string, unknown>,
    });
    const kernelDeclaredPlayback = env.kernel.getActivePlaybackMonitorDelaySamples();

    const measuredLag =
      mode === 'input'
        ? measureExternalInputImpulseLagSamples(env.kernel, inputChIndex)
        : measureTapePlaybackImpulseLagSamples(env, tapeTrackIndex);

    return { measuredLag, kernelDeclaredPlayback };
  } finally {
    env.kernel.dispose();
  }
}

function findTapePeakSample(
  tape: SparseTapeMedium,
  trackIdx: number,
  startSample: number,
  endSample: number
): { sampleIdx: number; peak: number } {
  let bestIdx = -1;
  let bestVal = 0;
  for (let s = Math.max(0, startSample); s < Math.min(tape.totalSamplesPerTrack, endSample); s++) {
    const v = Math.abs(tape.readSample(trackIdx, s));
    if (v > bestVal) {
      bestVal = v;
      bestIdx = s;
    }
  }
  return { sampleIdx: bestIdx, peak: bestVal };
}

describe.each([44100, 48000] as const)(
  'Auditoría DSP/Latencia Yamaha MT44 y Clarion XD/XA-5500 (%i Hz)',
  (sr) => {
    const lim = Math.max(8, Math.round(sr * 0.002)); // 88 @ 44.1kHz, 96 @ 48kHz
    const soft3ms = Math.round(sr * 0.003); // 132 @ 44.1kHz, 144 @ 48kHz

    describe('Yamaha MT44 (MT44 + MM30 + PB44)', () => {
      it('1-4. Ruta con insert activo ejecutado vs bypassed vs no participante (CUE / muted / rec / foil / PB44) con impulsos reales y coherencia Worklet', async () => {
        let cfg = createDefaultUniversalRoutingConfig();
        cfg = withPointInsertConfigured(cfg, 'tape-1:tape-playback', 'slot-mt44-tp1', 'brickwall-limiter');
        cfg = withPointInsertConfigured(cfg, 'ch-1:post-eq', 'slot-mt44-ch1', 'soft-limiter', false, false, {
          lookaheadMs: 3,
        });
        cfg = withSlotConfigured(cfg, 'slot-master-3', 'brickwall-limiter');

        // A) Active inserts executed in REMIX during tape playback:
        // tape-1:tape-playback (lim) -> ch-1:post-eq (soft3ms) -> master:master-bus (lim)
        const expectedTapeTotal = lim + soft3ms + lim;
        const dryRemix = measureYamahaExtensionPeakLag(
          sr,
          createDefaultUniversalRoutingConfig(),
          'remix',
          (mt44, mm30) => {
            mt44.tracks[0].mode = 'play';
            mm30.channels[0].inputSource = 'tape';
            mm30.channels[0].fader = 0.8;
          },
          'tape',
          0,
          0
        );
        const activeRemix = measureYamahaExtensionPeakLag(
          sr,
          cfg,
          'remix',
          (mt44, mm30) => {
            mt44.tracks[0].mode = 'play';
            mm30.channels[0].inputSource = 'tape';
            mm30.channels[0].fader = 0.8;
          },
          'tape',
          0,
          0
        );
        expect(activeRemix.kernelDeclaredPlayback).toBe(expectedTapeTotal);
        expect(
          Math.abs(activeRemix.measuredLag - dryRemix.measuredLag - expectedTapeTotal)
        ).toBeLessThanOrEqual(2);

        // B) Bypassed inserts (slot.bypassed = true & conn.chainBypassed = true) -> 0 delay declared & measured
        let cfgSlotBypass = withPointInsertConfigured(
          createDefaultUniversalRoutingConfig(),
          'tape-1:tape-playback',
          'slot-mt44-tp1-bp',
          'brickwall-limiter',
          true,
          false
        );
        cfgSlotBypass = withSlotConfigured(cfgSlotBypass, 'slot-master-3', 'brickwall-limiter', true);
        const slotBypassRes = measureYamahaExtensionPeakLag(
          sr,
          cfgSlotBypass,
          'remix',
          (mt44, mm30) => {
            mt44.tracks[0].mode = 'play';
            mm30.channels[0].inputSource = 'tape';
            mm30.channels[0].fader = 0.8;
          },
          'tape',
          0,
          0
        );
        expect(slotBypassRes.kernelDeclaredPlayback).toBe(0);
        expect(Math.abs(slotBypassRes.measuredLag - dryRemix.measuredLag)).toBeLessThanOrEqual(2);

        const cfgChainBypass = withPointInsertConfigured(
          createDefaultUniversalRoutingConfig(),
          'ch-1:post-eq',
          'slot-mt44-ch1-cbp',
          'brickwall-limiter',
          false,
          true
        );
        const chainBypassRes = measureYamahaExtensionPeakLag(
          sr,
          cfgChainBypass,
          'remix',
          (mt44, mm30) => {
            mt44.tracks[0].mode = 'play';
            mm30.channels[0].inputSource = 'tape';
            mm30.channels[0].fader = 0.8;
          },
          'tape',
          0,
          0
        );
        expect(chainBypassRes.kernelDeclaredPlayback).toBe(0);
        expect(Math.abs(chainBypassRes.measuredLag - dryRemix.measuredLag)).toBeLessThanOrEqual(2);

        // C) CUE mode: phones come directly off MT44 pre-PB44/pre-MM30/pre-Master -> 0 declared AND ~0 measured!
        const dryCue = measureYamahaExtensionPeakLag(
          sr,
          createDefaultUniversalRoutingConfig(),
          'cue',
          (mt44) => {
            mt44.tracks[0].mode = 'play';
          },
          'tape',
          0,
          0
        );
        const activeCue = measureYamahaExtensionPeakLag(
          sr,
          cfg,
          'cue',
          (mt44, mm30) => {
            mt44.tracks[0].mode = 'play';
            mm30.channels[0].inputSource = 'tape';
            mm30.channels[0].fader = 0.8;
          },
          'tape',
          0,
          0
        );
        expect(activeCue.kernelDeclaredPlayback).toBe(0);
        expect(Math.abs(activeCue.measuredLag - dryCue.measuredLag)).toBeLessThanOrEqual(2);

        // D) AudioEngine + WorkletProcessorCore coherence across CUE, REMIX, PB44 cross-patch, rec mode & reflective foil
        const wb = createWorkletBackedEngine('yamaha-mt44', sr);
        const eng = wb.engine;
        try {
          await eng.ensureAudioContext();
          eng.updateUniversalRouting(cfg);
          eng.setMonitoringMode('remix');

          // Case D1: track 0 in 'rec' and channels 2-4 'off' -> 2-head does NOT output tape-1:tape-playback; 0 delay!
          eng.updateYamahaMt44Extension((prev) => {
            const mm30 = createDefaultMm30SessionState();
            mm30.masterFader = 0.8;
            mm30.phonesLevel = 0.85;
            mm30.channels[0].inputSource = 'tape';
            mm30.channels[0].fader = 0.8;
            mm30.channels[1].inputSource = 'off';
            mm30.channels[2].inputSource = 'off';
            mm30.channels[3].inputSource = 'off';
            return {
              ...prev,
              mt44: {
                ...prev.mt44,
                tracks: prev.mt44.tracks.map((tr, idx) =>
                  idx === 0 ? { ...tr, mode: 'rec' } : { ...tr, mode: 'play' }
                ) as typeof prev.mt44.tracks,
              },
              mm30: mm30 as unknown as Record<string, unknown>,
            };
          });
          wb.pumpBlocks(16);
          const recTrackPlan = getLastComputedPlan(eng);
          expect(recTrackPlan.breakdown.activeMonitorPlaybackDelaySamples).toBe(0);
          expect(wb.getWorkletKernel().getActivePlaybackMonitorDelaySamples()).toBe(0);
          expect(wb.latestTelemetry()?.activeMonitorPlaybackDelaySamples).toBe(0);

          // Case D2: PB44 cross-patch: mt44-line-out-2 (track 2 in 'play') -> mm30-tape-in-1 (ch-1:post-eq active, master active)
          // tape-1:tape-playback latency should STILL be counted because tape-1 jack processes source into ch 1!
          eng.updateYamahaMt44Extension((prev) => {
            const mm30 = createDefaultMm30SessionState();
            mm30.masterFader = 0.8;
            mm30.phonesLevel = 0.85;
            mm30.channels[0].inputSource = 'tape';
            mm30.channels[0].fader = 0.8;
            mm30.channels[1].inputSource = 'off';
            mm30.channels[2].inputSource = 'off';
            mm30.channels[3].inputSource = 'off';
            const pb44 = createDefaultPb44SessionState();
            pb44.patchCords = [
              {
                id: 'replay-1',
                from: 'mt44-line-out-2',
                to: 'mm30-tape-in-1',
              },
            ];
            return {
              ...prev,
              mt44: {
                ...prev.mt44,
                tracks: prev.mt44.tracks.map((tr, idx) =>
                  idx === 1 ? { ...tr, mode: 'play' } : { ...tr, mode: 'rec' }
                ) as typeof prev.mt44.tracks,
              },
              mm30: mm30 as unknown as Record<string, unknown>,
              pb44: pb44 as unknown as Record<string, unknown>,
            };
          });
          wb.pumpBlocks(16);
          expect(getLastComputedPlan(eng).breakdown.activeMonitorPlaybackDelaySamples).toBe(
            expectedTapeTotal
          );
          expect(wb.latestTelemetry()?.activeMonitorPlaybackDelaySamples).toBe(expectedTapeTotal);

          // Case D3: PB44 replay cord patched to mm30-* self-send -> silenced in routeReplaySample -> 0
          eng.updateYamahaMt44Extension((prev) => {
            const pb44 = createDefaultPb44SessionState();
            pb44.patchCords = [
              {
                id: 'replay-1',
                from: 'mm30-tape-out-1',
                to: 'mm30-tape-in-1',
              },
            ];
            return { ...prev, pb44: pb44 as unknown as Record<string, unknown> };
          });
          wb.pumpBlocks(16);
          expect(getLastComputedPlan(eng).breakdown.activeMonitorPlaybackDelaySamples).toBe(0);
          expect(wb.latestTelemetry()?.activeMonitorPlaybackDelaySamples).toBe(0);

          // Case D4: Stereo cassette without reflective foil disables track 3 (index 2)
          let cfgT3 = withPointInsertConfigured(
            createDefaultUniversalRoutingConfig(),
            'tape-3:tape-playback',
            'slot-mt44-tp3',
            'brickwall-limiter'
          );
          eng.updateUniversalRouting(cfgT3);
          eng.updateYamahaMt44Extension((prev) => {
            const mm30 = createDefaultMm30SessionState();
            mm30.masterFader = 0.8;
            mm30.phonesLevel = 0.85;
            mm30.channels[0].inputSource = 'off';
            mm30.channels[1].inputSource = 'off';
            mm30.channels[2].inputSource = 'tape';
            mm30.channels[2].fader = 0.8;
            mm30.channels[3].inputSource = 'off';
            const pb44 = createDefaultPb44SessionState();
            return {
              ...prev,
              mt44: {
                ...prev.mt44,
                hasReflectiveFoil: false,
                tracks: prev.mt44.tracks.map((tr) => ({ ...tr, mode: 'play' })) as typeof prev.mt44.tracks,
              },
              mm30: mm30 as unknown as Record<string, unknown>,
              pb44: pb44 as unknown as Record<string, unknown>,
            };
          });
          wb.pumpBlocks(16);
          expect(getLastComputedPlan(eng).breakdown.activeMonitorPlaybackDelaySamples).toBe(0);

          // Reflective foil ON -> track 3 becomes active immediately
          eng.updateYamahaMt44Extension((prev) => ({
            ...prev,
            mt44: { ...prev.mt44, hasReflectiveFoil: true },
          }));
          wb.pumpBlocks(16);
          expect(getLastComputedPlan(eng).breakdown.activeMonitorPlaybackDelaySamples).toBe(lim);
          expect(wb.latestTelemetry()?.activeMonitorPlaybackDelaySamples).toBe(lim);
        } finally {
          await eng.dispose();
        }
      });

      it('6, 8, 9. Monitorización de entrada, pre-fader subgroup sends, envíos directos tape-1 y cero doble conteo PDC/lookahead en MT44', async () => {
        // Combine ch-1:post-eq (soft3ms) + bus-sub-a brickwall (lim) + master:master-bus brickwall (lim)
        // With MM30 fader = 0 and pre-fader universal send, ch 1 STILL reaches bus -> master through
        // chInsertUpToPreFader (soft3ms) + bus (lim) + master (lim). Wait: post-eq IS <= pre-fader!
        let cfg = createDefaultUniversalRoutingConfig();
        cfg = withPointInsertConfigured(cfg, 'ch-1:post-eq', 'slot-mt44-in-ch1', 'soft-limiter', false, false, {
          lookaheadMs: 3,
        });
        cfg = withSourceSendToMaster(cfg, 'ch-1', 'subgroup-1', 0.85, 'pre-fader', 'brickwall-limiter');
        cfg = withSlotConfigured(cfg, 'slot-master-3', 'brickwall-limiter');

        const dryInput = measureYamahaExtensionPeakLag(
          sr,
          createDefaultUniversalRoutingConfig(),
          'remix',
          (_mt44, mm30) => {
            mm30.channels[0].inputSource = 'mic-line';
            mm30.channels[0].fader = 0.8;
            mm30.channels[1].inputSource = 'off';
            mm30.channels[2].inputSource = 'off';
            mm30.channels[3].inputSource = 'off';
          },
          'input',
          0
        );

        const activePreFaderSend = measureYamahaExtensionPeakLag(
          sr,
          cfg,
          'remix',
          (_mt44, mm30) => {
            mm30.channels[0].inputSource = 'mic-line';
            mm30.channels[0].fader = 0; // fader closed, pre-fader universal send carries signal
            mm30.channels[0].mute = false;
            mm30.channels[1].inputSource = 'off';
            mm30.channels[2].inputSource = 'off';
            mm30.channels[3].inputSource = 'off';
          },
          'input',
          0
        );

        const expectedStack = soft3ms + lim + lim;
        const wb = createWorkletBackedEngine('yamaha-mt44', sr);
        try {
          await wb.engine.ensureAudioContext();
          wb.engine.updateUniversalRouting(cfg);
          wb.engine.setMonitoringMode('remix');
          wb.engine.updateYamahaMt44Extension((prev) => {
            const mm30 = createDefaultMm30SessionState();
            mm30.masterFader = 0.8;
            mm30.phonesLevel = 0.85;
            mm30.channels[0].inputSource = 'mic-line';
            mm30.channels[0].fader = 0;
            mm30.channels[1].inputSource = 'off';
            mm30.channels[2].inputSource = 'off';
            mm30.channels[3].inputSource = 'off';
            return { ...prev, mm30: mm30 as unknown as Record<string, unknown> };
          });
          wb.pumpBlocks(16);
          const diag = wb.engine.getConnectionDiagnostics().audioEngine.latencyBreakdown;
          // No double counting between subgroup-1, mainBusCompensator and master!
          expect(getInputChannelDelaySamples(diag, sr)).toBe(expectedStack);
          expect(diag.pdcLatencySamples).toBe(soft3ms + lim);
          expect(diag.limiterLookaheadSamples).toBe(lim);
          expect(Math.abs(activePreFaderSend.measuredLag - dryInput.measuredLag - expectedStack)).toBeLessThanOrEqual(3);

          // Direct tape-1 universal send bypasses MM30 channel 1 even when MM30 channel 1 is 'off'
          let cfgDirectTape = withPointInsertConfigured(
            createDefaultUniversalRoutingConfig(),
            'tape-1:tape-playback',
            'slot-mt44-tp1-dir',
            'soft-limiter',
            false,
            false,
            { lookaheadMs: 3 }
          );
          cfgDirectTape = withSourceSendToMaster(cfgDirectTape, 'tape-1', 'subgroup-1', 0.85, 'pre-fader', 'brickwall-limiter');
          wb.engine.updateUniversalRouting(cfgDirectTape);
          wb.engine.updateYamahaMt44Extension((prev) => {
            const mm30 = createDefaultMm30SessionState();
            mm30.masterFader = 0.8;
            mm30.phonesLevel = 0.85;
            mm30.channels[0].inputSource = 'off';
            mm30.channels[1].inputSource = 'off';
            mm30.channels[2].inputSource = 'off';
            mm30.channels[3].inputSource = 'off';
            return {
              ...prev,
              mt44: {
                ...prev.mt44,
                tracks: prev.mt44.tracks.map((tr) => ({ ...tr, mode: 'play' })) as typeof prev.mt44.tracks,
              },
              mm30: mm30 as unknown as Record<string, unknown>,
            };
          });
          wb.pumpBlocks(16);
          const directPlan = getLastComputedPlan(wb.engine);
          expect(directPlan.breakdown.activeMonitorPlaybackDelaySamples).toBe(soft3ms + lim);
          expect(wb.getWorkletKernel().getActivePlaybackMonitorDelaySamples()).toBe(soft3ms + lim);
        } finally {
          await wb.engine.dispose();
        }
      });

      it('7 & 11. Grabación+reproducción simultánea (overdub compensado) y congelación mid-take en Yamaha MT44', async () => {
        const wb = createWorkletBackedEngine('yamaha-mt44', sr);
        const eng = wb.engine;
        try {
          await eng.ensureAudioContext();
          let cfg = createDefaultUniversalRoutingConfig();
          cfg = withPointInsertConfigured(cfg, 'tape-1:tape-playback', 'slot-mt44-ov-tp1', 'brickwall-limiter');
          cfg = withSlotConfigured(cfg, 'slot-master-3', 'brickwall-limiter');
          eng.updateUniversalRouting(cfg);
          eng.setMonitoringMode('remix');

          eng.updateYamahaMt44Extension((prev) => {
            const mm30 = createDefaultMm30SessionState();
            mm30.masterFader = 0.8;
            mm30.phonesLevel = 0.85;
            mm30.channels[0].inputSource = 'tape';
            mm30.channels[0].fader = 0.8;
            mm30.channels[1].inputSource = 'mic-line';
            mm30.channels[1].fader = 0.8;
            return {
              ...prev,
              mt44: {
                ...prev.mt44,
                tracks: prev.mt44.tracks.map((tr, i) =>
                  i === 1 ? { ...tr, mode: 'rec' } : { ...tr, mode: 'play' }
                ) as typeof prev.mt44.tracks,
              },
              mm30: mm30 as unknown as Record<string, unknown>,
            };
          });
          wb.pumpBlocks(16);

          const plan = getLastComputedPlan(eng);
          expect(plan.breakdown.activeMonitorPlaybackDelaySamples).toBe(lim * 2);

          // Lock active take compensation & change routing mid-take -> recordCompensationSamples stays frozen until STOP
          const recRes = await eng.startOrPunchInRecord(true);
          expect(recRes.ok).toBe(true);
          wb.pumpBlocks(4);
          const lockedComp = getEngineLockState(eng).activeTakeLockedRecordCompSamples;
          expect(lockedComp).toBe(plan.recordCompensationSamples);

          eng.updateYamahaMt44Extension((prev) => {
            const mm30 = structuredClone(prev.mm30 as unknown as ReturnType<typeof createDefaultMm30SessionState>);
            mm30.channels[0].inputSource = 'off';
            return { ...prev, mm30: mm30 as unknown as Record<string, unknown> };
          });
          expect(getEngineLockState(eng).activeTakeLockedRecordCompSamples).toBe(lockedComp);
          expect(getEngineLockState(eng).deferredMidTakeLatencyRecalc).toBe(true);
          expect(getLastComputedPlan(eng).recordCompensationSamples).toBe(lockedComp);
          expect(wb.getWorkletKernel().getRecordCompensationSamples()).toBe(lockedComp);

          eng.stop();
          expect(getEngineLockState(eng).activeTakeLockedRecordCompSamples).toBeNull();
          expect(getEngineLockState(eng).deferredMidTakeLatencyRecalc).toBe(false);
          expect(getLastComputedPlan(eng).recordCompensationSamples).not.toBe(lockedComp);
        } finally {
          await eng.dispose();
        }

        // Physical overdub impulse alignment check with kernel using declared recordCompensationSamples
        const env = createKernelEnv('yamaha-mt44', sr);
        try {
          let cfg = createDefaultUniversalRoutingConfig();
          cfg = withPointInsertConfigured(cfg, 'tape-1:tape-playback', 'slot-mt44-sync-tp1', 'brickwall-limiter');
          cfg = withSlotConfigured(cfg, 'slot-master-3', 'brickwall-limiter');
          const ext = createDefaultYamahaMt44SystemSessionExtension();
          const mm30 = createDefaultMm30SessionState();
          mm30.masterFader = 0.8;
          mm30.phonesLevel = 0.85;
          mm30.channels[0].inputSource = 'tape';
          mm30.channels[0].fader = 0.8;
          mm30.channels[1].inputSource = 'mic-line';
          mm30.channels[1].fader = 0.8;
          ext.mt44.tracks[0].mode = 'play';
          ext.mt44.tracks[1].mode = 'rec';
          env.kernel.setMonitoringMode('remix');
          env.kernel.setUniversalRoutingConfig(cfg, true);
          env.kernel.applyYamahaMt44Extension({
            ...ext,
            mm30: mm30 as unknown as Record<string, unknown>,
          });
          const compSamples = 480;
          env.kernel.setRecordCompensationSamples(compSamples);

          const speed = env.hw.tapeSpeed.nominalSpeedMetersPerSec;
          const targetPulseIdx = Math.round(0.25 * sr);
          for (let k = 0; k < 32; k++) {
            env.tape.writeSample(0, targetPulseIdx + k, 0.3 * Math.sin((2 * Math.PI * 1000 * k) / sr));
          }
          env.transport.seekToMeters(0);
          env.transport.pressRecord();

          const bs = 128;
          const in1 = new Float32Array(bs);
          const zero = new Float32Array(bs);
          const outL = new Float32Array(bs);
          const outR = new Float32Array(bs);
          const arrivalIdx = targetPulseIdx + compSamples;
          for (let b = 0; b < 200; b++) {
            const startPosSample = Math.round((env.transport.getPositionMeters() / speed) * sr);
            in1.fill(0);
            for (let i = 0; i < bs; i++) {
              const curIdx = startPosSample + i;
              if (curIdx >= arrivalIdx && curIdx < arrivalIdx + 32) {
                const k = curIdx - arrivalIdx;
                in1[i] = 0.3 * Math.sin((2 * Math.PI * 1000 * k) / sr);
              }
            }
            env.kernel.processBlock({
              inputs: [zero, in1, zero, zero],
              outputs: [outL, outR],
              blockSize: bs,
            });
          }
          const found = findTapePeakSample(env.tape, 1, targetPulseIdx - 120, targetPulseIdx + 120);
          expect(found.peak).toBeGreaterThan(0.01);
          expect(Math.abs(found.sampleIdx - targetPulseIdx)).toBeLessThanOrEqual(80);
        } finally {
          env.kernel.dispose();
        }
      });

      it('10b. Ignora puntos no ejecutados, printReturnsToMixdown=false, y alinea REMIX phones=0, setMasterFader e insertTap pre-fader con impulsos reales', async () => {
        // 1) Contrato estricto de puntos ejecutados vs no ejecutados en Yamaha MT44
        for (const pt of [
          'ch-1:pre-preamp',
          'ch-1:post-preamp',
          'ch-1:pre-eq',
          'ch-1:post-eq',
          'ch-1:pre-fader',
          'ch-1:post-fader',
          'ch-4:pre-record-bus',
          'tape-1:tape-playback',
          'tape-4:tape-playback',
          'machine-bus-l:pre-record-bus',
          'machine-bus-r:pre-record-bus',
          'machine-aux-bus:aux-bus',
          'master:master-bus',
        ]) {
          expect(isInsertionPointSupportedByMachine('yamaha-mt44', pt)).toBe(true);
        }
        for (const pt of [
          'master-l:master-insert',
          'master-r:master-insert',
          'machine-bus-1:pre-record-bus',
          'machine-bus-2:pre-record-bus',
          'machine-bus-3:pre-record-bus',
          'machine-bus-4:pre-record-bus',
          'machine-aux-bus-2:aux-bus',
          'ch-5:post-eq',
          'tape-5:tape-playback',
        ]) {
          expect(isInsertionPointSupportedByMachine('yamaha-mt44', pt)).toBe(false);
        }

        let unexecCfg = createDefaultUniversalRoutingConfig();
        for (const pt of [
          'master-l:master-insert',
          'master-r:master-insert',
          'machine-bus-1:pre-record-bus',
          'machine-bus-2:pre-record-bus',
          'machine-bus-3:pre-record-bus',
          'machine-aux-bus-2:aux-bus',
          'ch-5:post-eq',
          'tape-5:tape-playback',
        ]) {
          unexecCfg = withPointInsertConfigured(
            unexecCfg,
            pt,
            `slot-ym-unexec-${pt.replace(/[:]/g, '-')}`,
            'brickwall-limiter'
          );
        }
        const unexecSummary = computeRoutingConfigLatencySummary(
          unexecCfg,
          sr,
          4,
          4,
          4,
          'yamaha-mt44'
        );
        expect(unexecSummary.masterLatencySamples).toBe(0);
        expect(unexecSummary.pdcLatencySamples).toBe(0);
        expect(unexecSummary.limiterLookaheadSamples).toBe(0);
        expect(unexecSummary.maxChInsertLatencySamples).toBe(0);

        const dryTap = measureYamahaExtensionPeakLag(
          sr,
          createDefaultUniversalRoutingConfig(),
          'remix',
          (mt44, mm30) => {
            mt44.tracks[0].mode = 'play';
            mm30.channels[0].inputSource = 'tape';
            mm30.channels[0].fader = 0.8;
          },
          'tape',
          0,
          0
        );
        const unexecTap = measureYamahaExtensionPeakLag(
          sr,
          unexecCfg,
          'remix',
          (mt44, mm30) => {
            mt44.tracks[0].mode = 'play';
            mm30.channels[0].inputSource = 'tape';
            mm30.channels[0].fader = 0.8;
          },
          'tape',
          0,
          0
        );
        expect(unexecTap.kernelDeclaredPlayback).toBe(0);
        expect(Math.abs(unexecTap.measuredLag - dryTap.measuredLag)).toBeLessThanOrEqual(2);

        // 2) printReturnsToMixdown = false: FX return silenciado hacia Master NO suma PDC ni retraso al canal principal
        let fxNoPrintCfg = withSourceSendToMaster(
          createDefaultUniversalRoutingConfig(),
          'ch-1',
          'fx-bus-1',
          0.9,
          'pre-fader',
          'brickwall-limiter'
        );
        fxNoPrintCfg.outputConfig = {
          printReturnsToMixdown: false,
          printMasterInsertsToMixdown: true,
          printChannelInsertsToRecord: true,
        };
        const noPrintSummary = computeRoutingConfigLatencySummary(
          fxNoPrintCfg,
          sr,
          4,
          4,
          4,
          'yamaha-mt44'
        );
        expect(noPrintSummary.mainBusCompensatorSamples).toBe(0);
        expect(noPrintSummary.pdcLatencySamples).toBe(0);

        const dryInput = measureYamahaExtensionPeakLag(
          sr,
          createDefaultUniversalRoutingConfig(),
          'remix',
          (_mt44, mm30) => {
            mm30.channels[0].inputSource = 'mic-line';
            mm30.channels[0].fader = 0.8;
          },
          'input',
          0
        );
        const fxNoPrintRes = measureYamahaExtensionPeakLag(
          sr,
          fxNoPrintCfg,
          'remix',
          (_mt44, mm30) => {
            mm30.channels[0].inputSource = 'mic-line';
            mm30.channels[0].fader = 0.8;
          },
          'input',
          0
        );
        expect(fxNoPrintRes.kernelDeclaredPlayback).toBe(0);
        expect(Math.abs(fxNoPrintRes.measuredLag - dryInput.measuredLag)).toBeLessThanOrEqual(2);

        // 3) REMIX con phonesLevel = 0 (salida lineOut en Worklet) + setMasterFader(0 -> 0.8) en AudioEngine
        let remixFallbackCfg = withPointInsertConfigured(
          createDefaultUniversalRoutingConfig(),
          'tape-1:tape-playback',
          'slot-ym-fb-tp1',
          'brickwall-limiter'
        );
        remixFallbackCfg = withPointInsertConfigured(
          remixFallbackCfg,
          'ch-1:post-eq',
          'slot-ym-fb-ch1',
          'soft-limiter',
          false,
          false,
          { lookaheadMs: 3 }
        );
        const expectedRemixDelay = lim + soft3ms;
        const wb = createWorkletBackedEngine('yamaha-mt44', sr);
        try {
          await wb.engine.ensureAudioContext();
          wb.engine.updateUniversalRouting(remixFallbackCfg);
          wb.engine.setMonitoringMode('remix');
          wb.engine.setPhonesLevel(0);
          wb.engine.updateYamahaMt44Extension((prev) => {
            const mm30 = createDefaultMm30SessionState();
            mm30.masterFader = 0.8;
            mm30.phonesLevel = 0;
            mm30.channels[0].inputSource = 'tape';
            mm30.channels[0].fader = 0.8;
            return {
              ...prev,
              mt44: {
                ...prev.mt44,
                tracks: prev.mt44.tracks.map((tr) => ({ ...tr, mode: 'play' })) as typeof prev.mt44.tracks,
              },
              mm30: mm30 as unknown as Record<string, unknown>,
            };
          });
          wb.pumpBlocks(16);
          expect(getLastComputedPlan(wb.engine).breakdown.activeMonitorPlaybackDelaySamples).toBe(
            expectedRemixDelay
          );
          expect(wb.getWorkletKernel().getActivePlaybackMonitorDelaySamples()).toBe(expectedRemixDelay);
          expect(wb.latestTelemetry()?.activeMonitorPlaybackDelaySamples).toBe(expectedRemixDelay);

          // AudioEngine.setMasterFader(0) debe actualizar de inmediato plan, kernel y telemetría
          wb.engine.setMasterFader(0);
          wb.pumpBlocks(16);
          expect(getLastComputedPlan(wb.engine).breakdown.activeMonitorPlaybackDelaySamples).toBe(0);
          expect(wb.getWorkletKernel().getActivePlaybackMonitorDelaySamples()).toBe(0);
          expect(wb.latestTelemetry()?.activeMonitorPlaybackDelaySamples).toBe(0);

          wb.engine.setMasterFader(0.8);
          wb.pumpBlocks(16);
          expect(getLastComputedPlan(wb.engine).breakdown.activeMonitorPlaybackDelaySamples).toBe(
            expectedRemixDelay
          );
        } finally {
          await wb.engine.dispose();
        }

        // 4) Pre-fader send con insertTap: 'pre-insert' vs 'post-fx1' vs 'post-fx2' cuando fader = 0
        const soft2ms = Math.round(sr * 0.002);
        const buildTapSendCfg = (insertTap: 'pre-insert' | 'post-fx1' | 'post-fx2') => {
          let cfgTap = withPointInsertConfigured(
            createDefaultUniversalRoutingConfig(),
            'ch-1:pre-preamp',
            'slot-ym-tap-prepre',
            'brickwall-limiter'
          );
          cfgTap = withSlotConfigured(
            withPointInsertConfigured(
              cfgTap,
              'ch-1:post-eq',
              'slot-ym-tap-fx1',
              'soft-limiter',
              false,
              false,
              { lookaheadMs: 2 }
            ),
            'slot-ym-tap-fx1',
            'soft-limiter',
            false,
            { lookaheadMs: 2 }
          );
          cfgTap.processorSlots.push({
            id: 'slot-ym-tap-fx2',
            label: 'slot-ym-tap-fx2',
            processorType: 'soft-limiter',
            bypassed: false,
            params: { ...getDefaultParamsForProcessor('soft-limiter'), lookaheadMs: 3 },
          });
          const postEqConn = cfgTap.connections.find(
            (c) => c.type === 'insert' && c.sourceNodeId === 'ch-1:post-eq'
          )!;
          postEqConn.processorSlotIds = ['slot-ym-tap-fx1', 'slot-ym-tap-fx2'];
          cfgTap = withPointInsertConfigured(
            cfgTap,
            'ch-1:pre-fader',
            'slot-ym-tap-prefader',
            'brickwall-limiter'
          );
          cfgTap = withSourceSendToMaster(
            cfgTap,
            'ch-1',
            'subgroup-1',
            0.9,
            'pre-fader',
            undefined,
            undefined,
            insertTap
          );
          return cfgTap;
        };

        const tapCases: Array<{
          insertTap: 'pre-insert' | 'post-fx1' | 'post-fx2';
          expectedInputDelay: number;
        }> = [
          { insertTap: 'pre-insert', expectedInputDelay: lim },
          { insertTap: 'post-fx1', expectedInputDelay: lim + soft2ms },
          { insertTap: 'post-fx2', expectedInputDelay: lim + soft2ms + soft3ms + lim },
        ];

        for (const tc of tapCases) {
          const cfgTap = buildTapSendCfg(tc.insertTap);
          const measuredTap = measureYamahaExtensionPeakLag(
            sr,
            cfgTap,
            'remix',
            (_mt44, mm30) => {
              mm30.channels[0].inputSource = 'mic-line';
              mm30.channels[0].fader = 0;
              mm30.channels[0].mute = false;
              mm30.channels[1].inputSource = 'off';
              mm30.channels[2].inputSource = 'off';
              mm30.channels[3].inputSource = 'off';
            },
            'input',
            0
          );
          const wbTap = createWorkletBackedEngine('yamaha-mt44', sr);
          try {
            await wbTap.engine.ensureAudioContext();
            wbTap.engine.updateUniversalRouting(cfgTap);
            wbTap.engine.setMonitoringMode('remix');
            wbTap.engine.updateYamahaMt44Extension((prev) => {
              const mm30 = createDefaultMm30SessionState();
              mm30.masterFader = 0.8;
              mm30.phonesLevel = 0.85;
              mm30.channels[0].inputSource = 'mic-line';
              mm30.channels[0].fader = 0;
              mm30.channels[1].inputSource = 'off';
              mm30.channels[2].inputSource = 'off';
              mm30.channels[3].inputSource = 'off';
              return { ...prev, mm30: mm30 as unknown as Record<string, unknown> };
            });
            wbTap.pumpBlocks(16);
            const diag = wbTap.engine.getConnectionDiagnostics().audioEngine.latencyBreakdown;
            expect(getInputChannelDelaySamples(diag, sr)).toBe(tc.expectedInputDelay);
            expect(
              Math.abs(measuredTap.measuredLag - dryInput.measuredLag - tc.expectedInputDelay)
            ).toBeLessThanOrEqual(3);
          } finally {
            await wbTap.engine.dispose();
          }
        }
      });
    });

    describe('Clarion XD-5500 / XA-5500', () => {
      it('1-5. Ignora inserts no ejecutados (tape-playback, pre-preamp, pre-eq, pre-fader, post-fader, pre-record-bus, aux-bus) y mide latencia real en ejecutados (post-preamp, post-eq, master)', async () => {
        // Verify hardware point availability contract
        expect(isInsertionPointSupportedByMachine('clarion-5500', 'ch-1:post-preamp')).toBe(true);
        expect(isInsertionPointSupportedByMachine('clarion-5500', 'ch-1:post-eq')).toBe(true);
        expect(isInsertionPointSupportedByMachine('clarion-5500', 'master:master-bus')).toBe(true);
        expect(isInsertionPointSupportedByMachine('clarion-5500', 'tape-1:tape-playback')).toBe(false);
        expect(isInsertionPointSupportedByMachine('clarion-5500', 'ch-1:pre-preamp')).toBe(false);
        expect(isInsertionPointSupportedByMachine('clarion-5500', 'ch-1:pre-eq')).toBe(false);
        expect(isInsertionPointSupportedByMachine('clarion-5500', 'ch-1:pre-fader')).toBe(false);
        expect(isInsertionPointSupportedByMachine('clarion-5500', 'ch-1:post-fader')).toBe(false);
        expect(isInsertionPointSupportedByMachine('clarion-5500', 'machine-aux-bus:aux-bus')).toBe(false);
        expect(isInsertionPointSupportedByMachine('clarion-5500', 'machine-bus-l:pre-record-bus')).toBe(false);

        // Configure ONLY unexecuted points on Clarion -> summary, kernel, AudioEngine, telemetry & impulse lag MUST stay 0!
        let unexecutedCfg = createDefaultUniversalRoutingConfig();
        for (const pt of [
          'tape-1:tape-playback',
          'ch-1:pre-preamp',
          'ch-1:pre-eq',
          'ch-1:pre-fader',
          'ch-1:post-fader',
          'machine-aux-bus:aux-bus',
          'machine-bus-l:pre-record-bus',
        ]) {
          unexecutedCfg = withPointInsertConfigured(
            unexecutedCfg,
            pt,
            `slot-unexec-${pt.replace(/[:]/g, '-')}`,
            'brickwall-limiter'
          );
        }
        const summaryUnexecuted = computeRoutingConfigLatencySummary(
          unexecutedCfg,
          sr,
          4,
          4,
          4,
          'clarion-5500'
        );
        expect(summaryUnexecuted.maxChInsertLatencySamples).toBe(0);
        expect(summaryUnexecuted.masterLatencySamples).toBe(0);
        expect(summaryUnexecuted.pdcLatencySamples).toBe(0);
        expect(summaryUnexecuted.limiterLookaheadSamples).toBe(0);
        expect(summaryUnexecuted.tapePlaybackInsertLatency).toEqual([0, 0, 0, 0]);

        const dryClarionTape = measureClarionExtensionPeakLag(
          sr,
          createDefaultUniversalRoutingConfig(),
          (ext) => {
            ext.xd5500.channels[0].mode = 'play';
            ext.xd5500.channels[0].inputOutputLevel = 0.85;
            ext.xd5500.outputMasterLevel = 0.85;
            ext.xa5500.channels[0].inputSource = 'xd-tape';
            ext.xa5500.channels[0].fader = 0.8;
          },
          'tape',
          0,
          0
        );

        const unexecutedClarionTape = measureClarionExtensionPeakLag(
          sr,
          unexecutedCfg,
          (ext) => {
            ext.xd5500.channels[0].mode = 'play';
            ext.xd5500.channels[0].inputOutputLevel = 0.85;
            ext.xd5500.outputMasterLevel = 0.85;
            ext.xa5500.channels[0].inputSource = 'xd-tape';
            ext.xa5500.channels[0].fader = 0.8;
          },
          'tape',
          0,
          0
        );
        expect(unexecutedClarionTape.kernelDeclaredPlayback).toBe(0);
        expect(Math.abs(unexecutedClarionTape.measuredLag - dryClarionTape.measuredLag)).toBeLessThanOrEqual(2);

        // Configure executed points ONLY: ch-1:post-preamp (lim) + ch-1:post-eq (soft3ms) + master:master-bus (lim)
        let executedCfg = createDefaultUniversalRoutingConfig();
        executedCfg = withPointInsertConfigured(executedCfg, 'ch-1:post-preamp', 'slot-cl-pp', 'brickwall-limiter');
        executedCfg = withPointInsertConfigured(
          executedCfg,
          'ch-1:post-eq',
          'slot-cl-pe',
          'soft-limiter',
          false,
          false,
          { lookaheadMs: 3 }
        );
        executedCfg = withSlotConfigured(executedCfg, 'slot-master-3', 'brickwall-limiter');
        const expectedExecutedTotal = lim + soft3ms + lim;

        const executedClarionTape = measureClarionExtensionPeakLag(
          sr,
          executedCfg,
          (ext) => {
            ext.xd5500.channels[0].mode = 'play';
            ext.xd5500.channels[0].inputOutputLevel = 0.85;
            ext.xd5500.outputMasterLevel = 0.85;
            ext.xa5500.channels[0].inputSource = 'xd-tape';
            ext.xa5500.channels[0].fader = 0.8;
          },
          'tape',
          0,
          0
        );
        expect(executedClarionTape.kernelDeclaredPlayback).toBe(expectedExecutedTotal);
        expect(
          Math.abs(executedClarionTape.measuredLag - dryClarionTape.measuredLag - expectedExecutedTotal)
        ).toBeLessThanOrEqual(2);

        // Bypassed executed inserts -> 0 declared & measured
        let bypassedCfg = withPointInsertConfigured(
          createDefaultUniversalRoutingConfig(),
          'ch-1:post-eq',
          'slot-cl-pe-bp',
          'brickwall-limiter',
          true,
          false
        );
        bypassedCfg = withSlotConfigured(bypassedCfg, 'slot-master-3', 'brickwall-limiter', true);
        const bypassedClarionTape = measureClarionExtensionPeakLag(
          sr,
          bypassedCfg,
          (ext) => {
            ext.xd5500.channels[0].mode = 'play';
            ext.xd5500.channels[0].inputOutputLevel = 0.85;
            ext.xd5500.outputMasterLevel = 0.85;
            ext.xa5500.channels[0].inputSource = 'xd-tape';
            ext.xa5500.channels[0].fader = 0.8;
          },
          'tape',
          0,
          0
        );
        expect(bypassedClarionTape.kernelDeclaredPlayback).toBe(0);
        expect(Math.abs(bypassedClarionTape.measuredLag - dryClarionTape.measuredLag)).toBeLessThanOrEqual(2);
      });

      it('3, 6, 8, 9. Regresiones Clarion AudioEngine/Kernel: sin fallback espurio de input sin canal externo, solo/mute, xd=rec, monitorLevel sin master, aux+xdMixOut, send+echo y sin doble conteo', async () => {
        let cfg = createDefaultUniversalRoutingConfig();
        cfg = withPointInsertConfigured(cfg, 'ch-1:post-preamp', 'slot-cl-a1', 'brickwall-limiter');
        cfg = withPointInsertConfigured(
          cfg,
          'ch-1:post-eq',
          'slot-cl-a2',
          'soft-limiter',
          false,
          false,
          { lookaheadMs: 3 }
        );
        cfg = withSlotConfigured(cfg, 'slot-master-3', 'brickwall-limiter');
        const ch1Exec = lim + soft3ms;

        const wb = createWorkletBackedEngine('clarion-5500', sr);
        const eng = wb.engine;
        try {
          await eng.ensureAudioContext();
          eng.updateUniversalRouting(cfg);

          // 1) Pure playback: ch 1 xd-tape, ch 2-4 off -> NO spurious maxInputDelay = masterDelay fallback!
          eng.updateClarion5500Extension((prev) => {
            const next = structuredClone(prev);
            next.xd5500.powerOn = true;
            next.xa5500.powerOn = true;
            next.xa5500.masterLevel = 0.8;
            next.xa5500.phonesLevel = 0.85;
            next.xd5500.channels[0].mode = 'play';
            next.xd5500.channels[0].inputOutputLevel = 0.85;
            next.xd5500.outputMasterLevel = 0.85;
            next.xa5500.channels[0].inputSource = 'xd-tape';
            next.xa5500.channels[0].fader = 0.8;
            for (let ch = 1; ch < 4; ch++) {
              next.xa5500.channels[ch].inputSource = 'off';
              next.xa5500.channels[ch].fader = 0;
              next.xa5500.channels[ch].monitorLevel = 0;
            }
            return next;
          });
          wb.pumpBlocks(16);
          const tapeOnlyPlan = getLastComputedPlan(eng);
          expect(getInputChannelDelaySamples(tapeOnlyPlan.breakdown, sr)).toBe(0);
          expect(tapeOnlyPlan.breakdown.activeMonitorPlaybackDelaySamples).toBe(ch1Exec + lim);
          expect(wb.getWorkletKernel().getActivePlaybackMonitorDelaySamples()).toBe(ch1Exec + lim);
          expect(wb.latestTelemetry()?.activeMonitorPlaybackDelaySamples).toBe(ch1Exec + lim);

          // 2) XD channel in 'rec' -> 2-head monitors live inputDrive (no tape playback!) -> activeMonitorPlaybackDelaySamples = 0!
          eng.updateClarion5500Extension((prev) => {
            const next = structuredClone(prev);
            next.xd5500.channels[0].mode = 'rec';
            return next;
          });
          wb.pumpBlocks(16);
          expect(getLastComputedPlan(eng).breakdown.activeMonitorPlaybackDelaySamples).toBe(0);
          expect(wb.latestTelemetry()?.activeMonitorPlaybackDelaySamples).toBe(0);

          // 3) XA ch1 muted OR another channel soloed -> ch1 silent -> 0
          eng.updateClarion5500Extension((prev) => {
            const next = structuredClone(prev);
            next.xd5500.channels[0].mode = 'play';
            next.xa5500.channels[0].mute = true;
            return next;
          });
          expect(getLastComputedPlan(eng).breakdown.activeMonitorPlaybackDelaySamples).toBe(0);

          eng.updateClarion5500Extension((prev) => {
            const next = structuredClone(prev);
            next.xa5500.channels[0].mute = false;
            next.xa5500.channels[1].solo = true;
            next.xa5500.channels[1].inputSource = 'off';
            return next;
          });
          expect(getLastComputedPlan(eng).breakdown.activeMonitorPlaybackDelaySamples).toBe(0);

          // 4) fader = 0 with monitorLevel > 0.002 routes via monSendSum bypassing master:master-bus!
          eng.updateClarion5500Extension((prev) => {
            const next = structuredClone(prev);
            next.xa5500.channels[1].solo = false;
            next.xa5500.channels[0].fader = 0;
            next.xa5500.channels[0].monitorLevel = 0.8;
            return next;
          });
          wb.pumpBlocks(16);
          expect(getLastComputedPlan(eng).breakdown.activeMonitorPlaybackDelaySamples).toBe(ch1Exec);
          expect(wb.getWorkletKernel().getActivePlaybackMonitorDelaySamples()).toBe(ch1Exec);

          // Verify with actual DSP impulse on input monitoring (mic-line, fader=0, monitorLevel=0.8 -> lag = ch1Exec, NOT ch1Exec + lim)
          const dryMon = measureClarionExtensionPeakLag(
            sr,
            createDefaultUniversalRoutingConfig(),
            (ext) => {
              ext.xa5500.channels[0].inputSource = 'mic-line';
              ext.xa5500.channels[0].fader = 0;
              ext.xa5500.channels[0].monitorLevel = 0.8;
            },
            'input',
            0
          );
          const monOnly = measureClarionExtensionPeakLag(
            sr,
            cfg,
            (ext) => {
              ext.xa5500.channels[0].inputSource = 'mic-line';
              ext.xa5500.channels[0].fader = 0;
              ext.xa5500.channels[0].monitorLevel = 0.8;
            },
            'input',
            0
          );
          expect(Math.abs(monOnly.measuredLag - dryMon.measuredLag - ch1Exec)).toBeLessThanOrEqual(2);

          // 5) aux + xdMixOutToXaAux + xdMixDownEnabled -> playback arrives via AUX channel 1!
          eng.updateClarion5500Extension((prev) => {
            const next = structuredClone(prev);
            next.interconnect.xdTracksToXaChannels = false;
            next.interconnect.xdMixOutToXaAux = true;
            next.xd5500.mixDownEnabled = true;
            next.xa5500.channels[0].inputSource = 'aux';
            next.xa5500.channels[0].fader = 0.8;
            next.xa5500.channels[0].monitorLevel = 0;
            return next;
          });
          expect(getLastComputedPlan(eng).breakdown.activeMonitorPlaybackDelaySamples).toBe(ch1Exec + lim);

          // With xdMixOutToXaAux = false, 'aux' feeds EXTERNAL aux-in (input delay, NOT tape playback delay!)
          eng.updateClarion5500Extension((prev) => {
            const next = structuredClone(prev);
            next.interconnect.xdMixOutToXaAux = false;
            return next;
          });
          expect(getLastComputedPlan(eng).breakdown.activeMonitorPlaybackDelaySamples).toBe(0);
          expect(getInputChannelDelaySamples(getLastComputedPlan(eng).breakdown, sr)).toBe(ch1Exec + lim);

          // 6) XD channel 'send' loop to XA Echo: counts Master ONLY when xdSendLoopToXaEcho && echo active
          let echoCfg = withSlotConfigured(createDefaultUniversalRoutingConfig(), 'slot-master-3', 'brickwall-limiter');
          eng.updateUniversalRouting(echoCfg);
          eng.updateClarion5500Extension((prev) => {
            const next = structuredClone(prev);
            next.interconnect.xdTracksToXaChannels = false;
            next.interconnect.xdMixOutToXaAux = false;
            next.interconnect.xdSendLoopToXaEcho = true;
            next.xd5500.mixDownEnabled = false;
            next.xd5500.channels[0].mode = 'send';
            next.xd5500.channels[0].inputOutputLevel = 0.8;
            next.xa5500.channels[0].inputSource = 'off';
            next.xa5500.echo.mode = 'off';
            next.xa5500.echo.level = 0.8;
            return next;
          });
          expect(getLastComputedPlan(eng).breakdown.activeMonitorPlaybackDelaySamples).toBe(0);

          eng.updateClarion5500Extension((prev) => {
            const next = structuredClone(prev);
            next.xa5500.echo.mode = 'echo-1';
            next.xa5500.echo.level = 0.8;
            return next;
          });
          expect(getLastComputedPlan(eng).breakdown.activeMonitorPlaybackDelaySamples).toBe(lim);

          // 7) No double-counting PDC/lookahead when combining channel post-eq + subgroup bus + master
          let stackedCfg = createDefaultUniversalRoutingConfig();
          stackedCfg = withPointInsertConfigured(
            stackedCfg,
            'ch-1:post-eq',
            'slot-cl-stack-ch1',
            'soft-limiter',
            false,
            false,
            { lookaheadMs: 3 }
          );
          stackedCfg = withSourceSendToMaster(
            stackedCfg,
            'ch-1',
            'subgroup-1',
            0.85,
            'post-eq',
            'brickwall-limiter'
          );
          stackedCfg = withSlotConfigured(stackedCfg, 'slot-master-3', 'brickwall-limiter');
          eng.updateUniversalRouting(stackedCfg);
          eng.updateClarion5500Extension((prev) => {
            const next = createDefaultClarion5500SystemSessionExtension();
            next.xd5500.powerOn = true;
            next.xa5500.powerOn = true;
            next.xa5500.masterLevel = 0.8;
            next.xa5500.phonesLevel = 0.85;
            next.xa5500.channels[0].inputSource = 'mic-line';
            next.xa5500.channels[0].fader = 0; // feeds master purely via subgroup send (main bus off)
            next.xa5500.channels[0].monitorLevel = 0;
            for (let ch = 1; ch < 4; ch++) {
              next.xa5500.channels[ch].inputSource = 'off';
              next.xa5500.channels[ch].fader = 0;
              next.xa5500.channels[ch].monitorLevel = 0;
            }
            return next;
          });
          wb.pumpBlocks(16);
          const stackedDiag = eng.getConnectionDiagnostics().audioEngine.latencyBreakdown;
          expect(stackedDiag.pdcLatencySamples).toBe(soft3ms + lim);
          expect(stackedDiag.limiterLookaheadSamples).toBe(lim);
          expect(getInputChannelDelaySamples(stackedDiag, sr)).toBe(soft3ms + lim * 2);
        } finally {
          await eng.dispose();
        }
      });

      it('7 & 11. Grabación+reproducción simultánea (overdub compensado) y congelación mid-take en Clarion 5500', async () => {
        const wb = createWorkletBackedEngine('clarion-5500', sr);
        const eng = wb.engine;
        try {
          await eng.ensureAudioContext();
          let cfg = createDefaultUniversalRoutingConfig();
          cfg = withPointInsertConfigured(cfg, 'ch-1:post-eq', 'slot-cl-take-ch1', 'brickwall-limiter');
          cfg = withSlotConfigured(cfg, 'slot-master-3', 'brickwall-limiter');
          eng.updateUniversalRouting(cfg);

          eng.updateClarion5500Extension((prev) => {
            const next = structuredClone(prev);
            next.xd5500.powerOn = true;
            next.xa5500.powerOn = true;
            next.xa5500.masterLevel = 0.8;
            next.xa5500.phonesLevel = 0.85;
            next.xd5500.channels[0].mode = 'play';
            next.xd5500.channels[0].inputOutputLevel = 0.85;
            next.xd5500.channels[1].mode = 'rec';
            next.xd5500.channels[1].inputOutputLevel = 0.85;
            next.xd5500.outputMasterLevel = 0.85;
            next.xa5500.channels[0].inputSource = 'xd-tape';
            next.xa5500.channels[0].fader = 0.8;
            next.xa5500.channels[1].inputSource = 'mic-line';
            next.xa5500.channels[1].fader = 0.8;
            return next;
          });
          wb.pumpBlocks(16);

          const preRecPlan = getLastComputedPlan(eng);
          expect(preRecPlan.breakdown.activeMonitorPlaybackDelaySamples).toBe(lim * 2);

          const recRes = await eng.startOrPunchInRecord(true);
          expect(recRes.ok).toBe(true);
          wb.pumpBlocks(4);
          const lockedComp = getEngineLockState(eng).activeTakeLockedRecordCompSamples;
          expect(lockedComp).toBe(preRecPlan.recordCompensationSamples);

          // Change Clarion routing mid-take -> locked compensation MUST stay frozen until stop()
          eng.updateClarion5500Extension((prev) => {
            const next = structuredClone(prev);
            next.xa5500.channels[0].mute = true;
            return next;
          });
          expect(getEngineLockState(eng).activeTakeLockedRecordCompSamples).toBe(lockedComp);
          expect(getEngineLockState(eng).deferredMidTakeLatencyRecalc).toBe(true);
          expect(getLastComputedPlan(eng).recordCompensationSamples).toBe(lockedComp);
          expect(wb.getWorkletKernel().getRecordCompensationSamples()).toBe(lockedComp);

          eng.stop();
          expect(getEngineLockState(eng).activeTakeLockedRecordCompSamples).toBeNull();
          expect(getEngineLockState(eng).deferredMidTakeLatencyRecalc).toBe(false);
          expect(getLastComputedPlan(eng).recordCompensationSamples).not.toBe(lockedComp);
        } finally {
          await eng.dispose();
        }

        // Physical overdub impulse alignment check with Clarion kernel using recordCompensationSamples
        const env = createKernelEnv('clarion-5500', sr);
        try {
          let cfg = createDefaultUniversalRoutingConfig();
          cfg = withPointInsertConfigured(cfg, 'ch-1:post-eq', 'slot-cl-ov-ch1', 'brickwall-limiter');
          cfg = withSlotConfigured(cfg, 'slot-master-3', 'brickwall-limiter');
          const ext = createDefaultClarion5500SystemSessionExtension();
          ext.xd5500.powerOn = true;
          ext.xa5500.powerOn = true;
          ext.xa5500.masterLevel = 0.8;
          ext.xa5500.phonesLevel = 0.85;
          ext.xd5500.channels[0].mode = 'play';
          ext.xd5500.channels[0].inputOutputLevel = 0.85;
          ext.xd5500.channels[1].mode = 'rec';
          ext.xd5500.channels[1].inputOutputLevel = 0.85;
          ext.xd5500.outputMasterLevel = 0.85;
          ext.xa5500.channels[0].inputSource = 'xd-tape';
          ext.xa5500.channels[0].fader = 0.8;
          ext.xa5500.channels[1].inputSource = 'mic-line';
          ext.xa5500.channels[1].fader = 0.8;
          ext.interconnect.xaMasterOutToXdRecord = true;

          env.kernel.setUniversalRoutingConfig(cfg, true);
          env.kernel.applyClarion5500Extension(ext, true);

          const compSamples = 480;
          env.kernel.setRecordCompensationSamples(compSamples);

          const speed = env.hw.tapeSpeed.nominalSpeedMetersPerSec;
          const targetPulseIdx = Math.round(0.25 * sr);
          for (let k = 0; k < 32; k++) {
            env.tape.writeSample(0, targetPulseIdx + k, 0.3 * Math.sin((2 * Math.PI * 1000 * k) / sr));
          }
          env.transport.seekToMeters(0);
          env.transport.pressRecord();

          const bs = 128;
          const in1 = new Float32Array(bs);
          const zero = new Float32Array(bs);
          const outL = new Float32Array(bs);
          const outR = new Float32Array(bs);
          const arrivalIdx = targetPulseIdx + compSamples;
          for (let b = 0; b < 200; b++) {
            const startPosSample = Math.round((env.transport.getPositionMeters() / speed) * sr);
            in1.fill(0);
            for (let i = 0; i < bs; i++) {
              const curIdx = startPosSample + i;
              if (curIdx >= arrivalIdx && curIdx < arrivalIdx + 32) {
                const k = curIdx - arrivalIdx;
                in1[i] = 0.3 * Math.sin((2 * Math.PI * 1000 * k) / sr);
              }
            }
            env.kernel.processBlock({
              inputs: [zero, in1, zero, zero],
              outputs: [outL, outR],
              blockSize: bs,
            });
          }
          const found = findTapePeakSample(env.tape, 1, targetPulseIdx - 120, targetPulseIdx + 120);
          expect(found.peak).toBeGreaterThan(0.01);
          expect(Math.abs(found.sampleIdx - targetPulseIdx)).toBeLessThanOrEqual(80);
        } finally {
          env.kernel.dispose();
        }
      });
    });
  }
);
