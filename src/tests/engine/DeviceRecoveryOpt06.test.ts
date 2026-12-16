// @vitest-environment jsdom
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SessionSampleRate } from '../../audio/AudioStandard';
import { Tascam244DspKernel } from '../../dsp/tape/TapeCoreKernel';
import { AudioEngine, MediaDevicesLike } from '../../engine/AudioEngine';
import {
  computeAudioLatencyPlan,
  LATENCY_CALIBRATION_STORAGE_KEY,
} from '../../engine/AudioLatencyManager';
import { resolvePerformanceProfile } from '../../engine/PerformanceProfile';
import { extractTransportControls, TransportEngine } from '../../engine/TransportEngine';
import { WorkletOutboundMessage, WorkletProcessorCore } from '../../engine/WorkletProcessorCore';
import type { MachineId } from '../../machines/Machine';
import { resolveMachineHardwareConfig } from '../../machines/MachineRegistry';
import { createInitialSessionForMachine } from '../../session/Session';
import { ConnectionDiagnosticDialog } from '../../ui/dialogs/ConnectionDiagnosticDialog';

type ListenerMap = Record<string, Array<(ev?: unknown) => void>>;

interface SimTrack {
  id: string;
  label: string;
  channelCount: number;
  readyState: 'live' | 'ended';
  muted: boolean;
  sampleRate?: number;
  latency?: number;
  stop: ReturnType<typeof vi.fn>;
  getSettings: () => MediaTrackSettings;
  getCapabilities: () => MediaTrackCapabilities;
  applyConstraints: ReturnType<typeof vi.fn>;
  addEventListener: (type: string, cb: (ev?: unknown) => void) => void;
  removeEventListener: (type: string, cb: (ev?: unknown) => void) => void;
  dispatch: (type: string) => void;
}

interface SimStream {
  id: string;
  deviceId: string;
  track: SimTrack;
  getAudioTracks: () => SimTrack[];
  getTracks: () => SimTrack[];
  addEventListener: (type: string, cb: (ev?: unknown) => void) => void;
  removeEventListener: (type: string, cb: (ev?: unknown) => void) => void;
  dispatch: (type: string) => void;
}

function createSimStream(opts: {
  deviceId: string;
  label: string;
  channelCount?: number;
  sampleRate?: number;
  latency?: number;
}): SimStream {
  const trackListeners: ListenerMap = {};
  const streamListeners: ListenerMap = {};
  let currentTracks: SimTrack[] = [];

  const track: SimTrack = {
    id: `trk-${opts.deviceId}-${Math.random().toString(36).slice(2, 7)}`,
    label: opts.label,
    channelCount: opts.channelCount ?? 2,
    readyState: 'live',
    muted: false,
    sampleRate: opts.sampleRate,
    latency: opts.latency,
    stop: vi.fn(() => {
      track.readyState = 'ended';
    }),
    getSettings: () =>
      ({
        deviceId: opts.deviceId,
        channelCount: track.channelCount,
        ...(typeof track.sampleRate === 'number' ? { sampleRate: track.sampleRate } : {}),
        ...(typeof track.latency === 'number' ? { latency: track.latency } : {}),
      }) as unknown as MediaTrackSettings,
    getCapabilities: () =>
      ({
        channelCount: { min: 1, max: track.channelCount },
      }) as unknown as MediaTrackCapabilities,
    applyConstraints: vi.fn(async () => {}),
    addEventListener: (type, cb) => {
      if (!trackListeners[type]) trackListeners[type] = [];
      trackListeners[type].push(cb);
    },
    removeEventListener: (type, cb) => {
      if (!trackListeners[type]) return;
      trackListeners[type] = trackListeners[type].filter((fn) => fn !== cb);
    },
    dispatch: (type) => {
      if (type === 'ended') track.readyState = 'ended';
      if (type === 'mute') track.muted = true;
      if (type === 'unmute') track.muted = false;
      for (const cb of [...(trackListeners[type] ?? [])]) {
        cb({ target: track });
      }
    },
  };

  currentTracks = [track];

  return {
    id: `stream-${opts.deviceId}-${Math.random().toString(36).slice(2, 7)}`,
    deviceId: opts.deviceId,
    track,
    getAudioTracks: () => [...currentTracks],
    getTracks: () => [...currentTracks],
    addEventListener: (type, cb) => {
      if (!streamListeners[type]) streamListeners[type] = [];
      streamListeners[type].push(cb);
    },
    removeEventListener: (type, cb) => {
      if (!streamListeners[type]) return;
      streamListeners[type] = streamListeners[type].filter((fn) => fn !== cb);
    },
    dispatch: (type) => {
      if (type === 'removetrack') {
        currentTracks = [];
      }
      for (const cb of [...(streamListeners[type] ?? [])]) {
        cb({ track });
      }
    },
  };
}

interface SimHarnessOptions {
  initialDeviceSampleRate?: number;
  baseLatency?: number;
  outputLatency?: number;
  inputs?: Array<{ deviceId: string; groupId: string; label: string; latency?: number; channelCount?: number }>;
  outputs?: Array<{ deviceId: string; groupId: string; label: string }>;
  sessionRate?: SessionSampleRate;
  machineId?: MachineId;
  supportWorklet?: boolean;
  failNextGetUserMediaFor?: string[];
}

function createDeviceRecoveryHarness(opts: SimHarnessOptions = {}) {
  let ctxSampleRate = opts.initialDeviceSampleRate ?? 48000;
  let baseLatency = opts.baseLatency ?? 0.005;
  let outputLatency = opts.outputLatency ?? 0.012;
  let supportWorklet = opts.supportWorklet ?? true;

  let currentInputs =
    opts.inputs ?? [
      {
        deviceId: 'dev-a',
        groupId: 'grp-a',
        label: 'PreSonus AudioBox GO USB (2-In)',
        latency: 0.008,
        channelCount: 2,
      },
      {
        deviceId: 'dev-b',
        groupId: 'grp-b',
        label: 'Focusrite Scarlett 4i4 USB (4-In)',
        latency: 0.018,
        channelCount: 4,
      },
    ];
  let currentOutputs =
    opts.outputs ?? [
      { deviceId: 'out-a', groupId: 'grp-a', label: 'PreSonus AudioBox GO Out' },
      { deviceId: 'out-b', groupId: 'grp-b', label: 'Studio Monitors USB Out' },
    ];

  const failDevices = new Set(opts.failNextGetUserMediaFor ?? []);
  const deviceChangeListeners: Array<() => void> = [];
  const activeStreamsByDevice = new Map<string, SimStream[]>();
  const createdContexts: Array<{
    state: AudioContextState;
    sampleRate: number;
    currentTime: number;
    baseLatency: number;
    outputLatency: number;
    sinkId: string;
    setSinkId: ReturnType<typeof vi.fn>;
    resume: ReturnType<typeof vi.fn>;
    close: ReturnType<typeof vi.fn>;
    dispatchStateChange: (nextState: AudioContextState) => void;
    workletNodes: Array<{
      port: {
        onmessage: ((ev: MessageEvent<WorkletOutboundMessage>) => void) | null;
        postMessage: (data: unknown) => void;
      };
      onprocessorerror: ((ev: unknown) => void) | null;
      core: WorkletProcessorCore;
      connect: ReturnType<typeof vi.fn>;
      disconnect: ReturnType<typeof vi.fn>;
    }>;
    fallbackNodes: Array<{
      onaudioprocess: ((ev: AudioProcessingEvent) => void) | null;
      connect: ReturnType<typeof vi.fn>;
      disconnect: ReturnType<typeof vi.fn>;
    }>;
  }> = [];

  const mockBasicNode = () => ({
    connect: vi.fn(),
    disconnect: vi.fn(),
  });

  const makeAudioContext = () => {
    const ctxListeners: ListenerMap = {};
    const ctxWorkletNodes: (typeof createdContexts)[number]['workletNodes'] = [];
    const ctxFallbackNodes: (typeof createdContexts)[number]['fallbackNodes'] = [];

    const ctxObj = {
      sampleRate: ctxSampleRate,
      state: 'running' as AudioContextState,
      currentTime: 0,
      baseLatency,
      outputLatency,
      sinkId: 'default',
      destination: mockBasicNode(),
      audioWorklet: supportWorklet
        ? {
            addModule: vi.fn(async () => {}),
          }
        : undefined,
      setSinkId: vi.fn(async (id: string) => {
        ctxObj.sinkId = id;
      }),
      resume: vi.fn(async () => {
        ctxObj.state = 'running';
        ctxObj.dispatchStateChange('running');
      }),
      close: vi.fn(async () => {
        ctxObj.state = 'closed';
        ctxObj.dispatchStateChange('closed');
      }),
      addEventListener: (type: string, cb: (ev?: unknown) => void) => {
        if (!ctxListeners[type]) ctxListeners[type] = [];
        ctxListeners[type].push(cb);
      },
      removeEventListener: (type: string, cb: (ev?: unknown) => void) => {
        if (!ctxListeners[type]) return;
        ctxListeners[type] = ctxListeners[type].filter((fn) => fn !== cb);
      },
      dispatchStateChange: (nextState: AudioContextState) => {
        ctxObj.state = nextState;
        for (const cb of [...(ctxListeners['statechange'] ?? [])]) {
          cb({ target: ctxObj });
        }
      },
      createChannelMerger: vi.fn(() => ({
        channelInterpretation: 'discrete',
        ...mockBasicNode(),
      })),
      createGain: vi.fn(() => ({
        gain: { value: 1, setValueAtTime: vi.fn() },
        ...mockBasicNode(),
      })),
      createAnalyser: vi.fn(() => ({
        fftSize: 256,
        smoothingTimeConstant: 0.25,
        getFloatTimeDomainData: vi.fn(),
        ...mockBasicNode(),
      })),
      createChannelSplitter: vi.fn((numOutputs = 2) => ({
        numberOfOutputs: numOutputs,
        channelInterpretation: 'discrete',
        ...mockBasicNode(),
      })),
      createMediaStreamSource: vi.fn((stream: MediaStream) => {
        const tracks = stream.getAudioTracks?.() ?? [];
        const ch = (tracks[0]?.getSettings?.().channelCount as number | undefined) ?? 2;
        return {
          channelCount: ch,
          channelCountMode: 'max',
          channelInterpretation: 'discrete',
          ...mockBasicNode(),
        };
      }),
      createScriptProcessor: vi.fn(() => {
        const node = {
          onaudioprocess: null as ((ev: AudioProcessingEvent) => void) | null,
          ...mockBasicNode(),
        };
        ctxFallbackNodes.push(node);
        return node;
      }),
      createOscillator: vi.fn(() => ({
        type: 'sine',
        frequency: { setValueAtTime: vi.fn() },
        start: vi.fn(),
        stop: vi.fn(),
        ...mockBasicNode(),
      })),
      createBiquadFilter: vi.fn(() => ({
        type: 'lowpass',
        frequency: { setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() },
        ...mockBasicNode(),
      })),
      workletNodes: ctxWorkletNodes,
      fallbackNodes: ctxFallbackNodes,
    };

    createdContexts.push(ctxObj);
    return ctxObj as unknown as AudioContext;
  };

  const createWorkletNode = vi.fn((ctx: AudioContext) => {
    const ctxEntry = createdContexts.find((c) => (c as unknown as AudioContext) === ctx);
    let node: (typeof createdContexts)[number]['workletNodes'][number] | null = null;
    const core = new WorkletProcessorCore(ctx.sampleRate || ctxSampleRate, (outbound) => {
      node?.port.onmessage?.({ data: outbound } as MessageEvent<WorkletOutboundMessage>);
    });
    node = {
      port: {
        onmessage: null,
        postMessage: (data: unknown) => {
          core.handleMessage(data);
        },
      },
      onprocessorerror: null,
      core,
      connect: vi.fn(),
      disconnect: vi.fn(),
    };
    ctxEntry?.workletNodes.push(node);
    return node as unknown as AudioWorkletNode;
  });

  const mediaDevices: MediaDevicesLike = {
    enumerateDevices: vi.fn(async (): Promise<MediaDeviceInfo[]> => {
      const ins: MediaDeviceInfo[] = currentInputs.map((d) => ({
        deviceId: d.deviceId,
        groupId: d.groupId,
        kind: 'audioinput' as const,
        label: d.label,
        toJSON: () => ({}),
      }));
      const outs: MediaDeviceInfo[] = currentOutputs.map((d) => ({
        deviceId: d.deviceId,
        groupId: d.groupId,
        kind: 'audiooutput' as const,
        label: d.label,
        toJSON: () => ({}),
      }));
      return [...ins, ...outs];
    }),
    getUserMedia: vi.fn(async (constraints: MediaStreamConstraints): Promise<MediaStream> => {
      const audioObj =
        typeof constraints.audio === 'object' && constraints.audio !== null
          ? constraints.audio
          : {};
      const requestedRaw = audioObj.deviceId;
      const requestedId =
        typeof requestedRaw === 'string'
          ? requestedRaw
          : typeof requestedRaw === 'object' && requestedRaw !== null
            ? ('exact' in requestedRaw && requestedRaw.exact
                ? String(requestedRaw.exact)
                : 'ideal' in requestedRaw && requestedRaw.ideal
                  ? String(requestedRaw.ideal)
                  : 'default')
            : 'default';

      if (failDevices.has(requestedId)) {
        const err = new Error(`Requested device not found: ${requestedId}`);
        err.name = 'NotFoundError';
        throw err;
      }

      const matched =
        currentInputs.find((d) => d.deviceId === requestedId) ??
        (requestedId === 'default' ? currentInputs[0] : undefined);
      if (!matched) {
        const err = new Error(`Requested device not found: ${requestedId}`);
        err.name = 'NotFoundError';
        throw err;
      }

      const simStream = createSimStream({
        deviceId: requestedId === 'default' ? 'default' : matched.deviceId,
        label: matched.label,
        channelCount: matched.channelCount ?? 2,
        sampleRate: ctxSampleRate,
        latency: matched.latency,
      });
      const list = activeStreamsByDevice.get(matched.deviceId) ?? [];
      list.push(simStream);
      activeStreamsByDevice.set(matched.deviceId, list);
      return simStream as unknown as MediaStream;
    }),
    addEventListener: vi.fn((type: string, cb: () => void) => {
      if (type === 'devicechange') deviceChangeListeners.push(cb);
    }),
    removeEventListener: vi.fn((type: string, cb: () => void) => {
      if (type === 'devicechange') {
        const idx = deviceChangeListeners.indexOf(cb);
        if (idx >= 0) deviceChangeListeners.splice(idx, 1);
      }
    }),
  };

  const engine = new AudioEngine(undefined, {
    machineId: opts.machineId ?? 'tascam-244',
    sampleRate: opts.sessionRate ?? 48000,
    mediaDevices,
    createAudioContext: makeAudioContext,
    createWorkletNode,
    workletModuleUrl: 'mock-worklet.js',
  });

  const renderFallbackBlock = (inputToneFreqHz = 0, blockFrames = 128) => {
    const ctx = createdContexts[createdContexts.length - 1];
    const fb = ctx?.fallbackNodes[ctx.fallbackNodes.length - 1];
    if (!ctx || !fb?.onaudioprocess) return;
    const inChannels: Float32Array[] = [];
    for (let c = 0; c < 6; c++) {
      const buf = new Float32Array(blockFrames);
      if (inputToneFreqHz > 0) {
        for (let i = 0; i < blockFrames; i++) {
          const t = ctx.currentTime + i / ctx.sampleRate;
          buf[i] = 0.4 * Math.sin(2 * Math.PI * inputToneFreqHz * t);
        }
      }
      inChannels.push(buf);
    }
    const outL = new Float32Array(blockFrames);
    const outR = new Float32Array(blockFrames);
    const ev = {
      inputBuffer: {
        numberOfChannels: 6,
        length: blockFrames,
        getChannelData: (idx: number) => inChannels[idx] ?? new Float32Array(blockFrames),
      },
      outputBuffer: {
        numberOfChannels: 2,
        length: blockFrames,
        getChannelData: (idx: number) => (idx === 0 ? outL : outR),
      },
    } as unknown as AudioProcessingEvent;
    ctx.currentTime += blockFrames / ctx.sampleRate;
    fb.onaudioprocess(ev);
    return { outL, outR };
  };

  const renderWorkletBlocks = (numBlocks: number, inputSampleValue = 0) => {
    const ctx = createdContexts[createdContexts.length - 1];
    const wn = ctx?.workletNodes[ctx.workletNodes.length - 1];
    if (!ctx || !wn) return;
    for (let b = 0; b < numBlocks; b++) {
      const inBuf = new Float32Array(128).fill(inputSampleValue);
      const outL = new Float32Array(128);
      const outR = new Float32Array(128);
      ctx.currentTime += 128 / ctx.sampleRate;
      wn.core.process([inBuf, inBuf], outL, outR, 128);
    }
  };

  return {
    engine,
    mediaDevices,
    createdContexts,
    activeStreamsByDevice,
    failDevices,
    renderFallbackBlock,
    renderWorkletBlocks,
    getLatestContext: () => createdContexts[createdContexts.length - 1],
    setDeviceSampleRate: (nextRate: number) => {
      ctxSampleRate = nextRate;
      const ctx = createdContexts[createdContexts.length - 1];
      if (ctx) ctx.sampleRate = nextRate;
    },
    setBaseAndOutputLatency: (nextBase: number, nextOut: number) => {
      baseLatency = nextBase;
      outputLatency = nextOut;
      const ctx = createdContexts[createdContexts.length - 1];
      if (ctx) {
        ctx.baseLatency = nextBase;
        ctx.outputLatency = nextOut;
      }
    },
    setWorkletSupported: (supported: boolean) => {
      supportWorklet = supported;
    },
    setInputs: (nextInputs: typeof currentInputs) => {
      currentInputs = nextInputs;
    },
    setOutputs: (nextOutputs: typeof currentOutputs) => {
      currentOutputs = nextOutputs;
    },
    triggerDeviceChange: () => {
      for (const fn of [...deviceChangeListeners]) {
        fn();
      }
    },
  };
}

describe('Fase 2 · Optimización 06 — Cambios de dispositivo y recuperación de la cadena de audio', () => {
  afterEach(() => {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.removeItem(LATENCY_CALIBRATION_STORAGE_KEY);
    }
  });

  // =========================================================================
  // PARTE A: PRUEBAS SIMULADAS EN ENTORNO HEADLESS (MOCKS WEB AUDIO)
  // =========================================================================

  const setChannelInputAndArm = (
    engine: AudioEngine,
    chIdx: number,
    inputSelect: 'mic-line' | 'tape' | 'off',
    recArmed: boolean
  ) => {
    const prev = engine.getSnapshot().session.mixer.channels[chIdx];
    engine.updateChannel(chIdx, {
      ...prev,
      inputSelect,
      recArmed,
      busLAssign: chIdx === 0 && inputSelect === 'mic-line' ? 1 : 'off',
      busRAssign: chIdx === 1 && inputSelect === 'mic-line' ? 2 : 'off',
      fader: inputSelect === 'mic-line' ? 0.8 : prev.fader,
    });
  };

  describe('A. Pruebas simuladas en entorno headless (mocks Web Audio / MediaDevices / Worklet)', () => {
    it('1. Cambio de dispositivo durante PLAY: mantiene posición continua sin retrocesos y recalcula compensación sin arrastrar caché anterior', async () => {
      const harness = createDeviceRecoveryHarness({ supportWorklet: false });
      const { engine } = harness;

      await engine.ensureAudioInputDevices();
      await engine.setChannelAudioInput(0, 'dev-a', 1);
      await engine.play();

      for (let i = 0; i < 40; i++) {
        harness.renderFallbackBlock(440);
      }
      const posBeforeSwitch = engine.getAudioClockPositionMeters();
      expect(posBeforeSwitch).toBeGreaterThan(0.004);

      const planBefore = engine.recomputeAndPushLatencyCompensation();
      expect(planBefore.breakdown.reportedCaptureLatencyMs).toBeCloseTo(8.0, 2);

      const switchRes = await engine.setChannelAudioInput(0, 'dev-b', 1);
      expect(switchRes.ok).toBe(true);

      const posAfterSwitch = engine.getAudioClockPositionMeters();
      // Nunca retrocede ni salta abruptamente durante PLAY
      expect(posAfterSwitch).toBeGreaterThanOrEqual(posBeforeSwitch);
      expect(posAfterSwitch - posBeforeSwitch).toBeLessThan(0.01);
      expect(engine.getSnapshot().session.transport.state).toBe('PLAY');

      const planAfter = engine.recomputeAndPushLatencyCompensation();
      // Actualiza inmediatamente al retardo de dev-b (18 ms) y descarta el de dev-a (8 ms)
      expect(planAfter.breakdown.reportedCaptureLatencyMs).toBeCloseTo(18.0, 2);
      expect(planAfter.recordCompensationSamples).not.toBe(planBefore.recordCompensationSamples);

      engine.dispose();
    });

    it('2. Cambio de dispositivo y desconexión durante RECORD: protege toma existente sin perder/duplicar muestras ni aplicar compensación del dispositivo previo', async () => {
      const harness = createDeviceRecoveryHarness({ supportWorklet: false });
      const { engine } = harness;

      await engine.ensureAudioInputDevices();
      setChannelInputAndArm(engine, 0, 'mic-line', true);
      setChannelInputAndArm(engine, 1, 'off', false);
      await engine.setChannelAudioInput(0, 'dev-a', 1);

      const recRes = await engine.startOrPunchInRecord(true);
      expect(recRes.ok).toBe(true);

      const compDeviceA = engine.recomputeAndPushLatencyCompensation().recordCompensationSamples;

      // Renderizamos la primera parte de la toma con dev-a (8 ms)
      for (let i = 0; i < 80; i++) {
        harness.renderFallbackBlock(330);
      }

      const tapeRef = engine.getTapeMedium();
      const firstAllocatedChunk = tapeRef.getAllocatedChunkIds(0)[0];
      expect(firstAllocatedChunk).toBeDefined();
      const ch0BeforeSwitch = new Float32Array(1280);
      tapeRef.readBlock(0, 0, ch0BeforeSwitch);

      // Caso 2a: Intento fallido de cambiar a dispositivo inexistente NO rompe la toma activa
      harness.failDevices.add('missing-dev');
      const failedSwitch = await engine.setChannelAudioInput(0, 'missing-dev', 1);
      expect(failedSwitch.ok).toBe(false);
      expect(engine.getSnapshot().session.transport.state).toBe('RECORD');
      expect(engine.recomputeAndPushLatencyCompensation().recordCompensationSamples).toBe(compDeviceA);

      // Caso 2b: Desconexión de dispositivo inactivo (dev-b en un canal OFF) NO altera toma activa ni recordCompensationSamples
      await engine.connectAudioInputDevice('dev-b');
      const devBStreams = harness.activeStreamsByDevice.get('dev-b') ?? [];
      expect(devBStreams.length).toBeGreaterThan(0);
      devBStreams[0].track.dispatch('ended');
      expect(engine.getSnapshot().session.transport.state).toBe('RECORD');
      expect(engine.recomputeAndPushLatencyCompensation().recordCompensationSamples).toBe(compDeviceA);

      // Caso 2c: Cambio válido de dev-a -> dev-b en mitad de RECORD particiona la toma protegiendo Región 1
      const posBeforeSplit = engine.getAudioClockPositionMeters();
      const switchOk = await engine.setChannelAudioInput(0, 'dev-b', 1);
      expect(switchOk.ok).toBe(true);
      expect(engine.getSnapshot().session.transport.state).toBe('RECORD');
      expect(engine.getAudioClockPositionMeters()).toBeGreaterThanOrEqual(posBeforeSplit);

      // Región 1 ya quedó comprometida en el historial de la pista 0
      const regionsAfterSplit = engine.getSnapshot().session.tracks[0].recordings;
      expect(regionsAfterSplit.length).toBeGreaterThanOrEqual(1);
      const region1 = regionsAfterSplit[0];
      expect(region1.endPosition).toBeCloseTo(posBeforeSplit, 3);

      // La nueva región aplica la compensación de dev-b (sin reutilizar la de dev-a)
      const compDeviceB = engine.recomputeAndPushLatencyCompensation().recordCompensationSamples;
      expect(compDeviceB).not.toBe(compDeviceA);

      // Renderizamos la segunda parte con dev-b y verificamos que las muestras tempranas de Región 1 son bit-a-bit idénticas
      for (let i = 0; i < 60; i++) {
        harness.renderFallbackBlock(660);
      }
      const ch0AfterSecondSegment = new Float32Array(1280);
      tapeRef.readBlock(0, 0, ch0AfterSecondSegment);
      expect(Array.from(ch0AfterSecondSegment.slice(0, 600))).toEqual(
        Array.from(ch0BeforeSwitch.slice(0, 600))
      );

      // Caso 2d: Desconexión inesperada de dev-b durante RECORD protege la segunda región y sale a PLAY sin retroceder transporte
      const posAtDisconnect = engine.getAudioClockPositionMeters();
      const activeDevB = harness.activeStreamsByDevice.get('dev-b') ?? [];
      activeDevB[activeDevB.length - 1].track.dispatch('ended');

      expect(engine.getSnapshot().session.transport.state).toBe('PLAY');
      expect(engine.getAudioClockPositionMeters()).toBeGreaterThanOrEqual(posAtDisconnect);
      expect(engine.getSnapshot().session.tracks[0].recordings.length).toBeGreaterThanOrEqual(2);
      expect(engine.getConnectionDiagnostics().category).toBe('device-disconnected');

      engine.dispose();
    });

    it('3. Interrupción (mute/unmute) del MediaStream y reconexión posterior tras desconexión restauran la cadena sin duplicar streams ni desplazar tomas', async () => {
      const harness = createDeviceRecoveryHarness({ supportWorklet: false });
      const { engine } = harness;

      await engine.ensureAudioInputDevices();
      setChannelInputAndArm(engine, 0, 'mic-line', true);
      await engine.setChannelAudioInput(0, 'dev-a', 1);

      const streams = harness.activeStreamsByDevice.get('dev-a') ?? [];
      expect(streams.length).toBe(1);
      const primaryTrack = streams[0].track;

      // Interrupción temporal del MediaStream (OS mute)
      primaryTrack.dispatch('mute');
      const interruptedDiag = engine.getConnectionDiagnostics();
      expect(interruptedDiag.channels[0].status).toBe('yellow');
      expect(interruptedDiag.channels[0].statusText).toMatch(/interrumpido/i);

      // Reanudación del MediaStream (OS unmute)
      primaryTrack.dispatch('unmute');
      const resumedDiag = engine.getConnectionDiagnostics();
      expect(resumedDiag.channels[0].streamConnected).toBe(true);
      expect(resumedDiag.channels[0].statusText).not.toMatch(/interrumpido/i);

      // Desconexión física simulada y posterior reconexión vía devicechange
      harness.setInputs([]);
      primaryTrack.dispatch('ended');
      expect(engine.getConnectionDiagnostics().category).toBe('device-disconnected');

      // Reconexión física del mismo dispositivo y evento devicechange
      harness.setInputs([
        {
          deviceId: 'dev-a',
          groupId: 'grp-a',
          label: 'PreSonus AudioBox GO USB (2-In)',
          latency: 0.008,
          channelCount: 2,
        },
      ]);
      const reconnectRes = await engine.reconnectDisconnectedAudioDevices();
      expect(reconnectRes.ok).toBe(true);
      expect(reconnectRes.reconnectedDeviceIds).toContain('dev-a');
      expect(engine.getConnectionDiagnostics().channels[0].streamConnected).toBe(true);
      // Sin duplicación de streams abiertos para dev-a
      expect(
        engine.getConnectionDiagnostics().detectedInputs.filter((d) => d.deviceId === 'dev-a').length
      ).toBe(1);

      engine.dispose();
    });

    it('4. Cambio entre 44.1 kHz y 48 kHz (sesión y AudioContext del dispositivo): recalcula retardos, actualiza SRC, invalida loopback y conserva alineación en overdubs', async () => {
      window.localStorage.setItem(
        LATENCY_CALIBRATION_STORAGE_KEY,
        JSON.stringify({
          'dev-a': {
            deviceId: 'dev-a',
            deviceLabel: 'PreSonus AudioBox GO USB (2-In)',
            measuredRoundTripMs: 26.5,
            residualIoOffsetMs: 6.5,
            manualTrimMs: 0,
            measuredAtSampleRate: 48000,
            updatedAtIso: new Date().toISOString(),
            calibrationMethod: 'loopback',
            measuredOutputDeviceId: 'default',
          },
        })
      );

      const harness = createDeviceRecoveryHarness({
        initialDeviceSampleRate: 48000,
        sessionRate: 48000,
        supportWorklet: false,
      });
      const { engine } = harness;

      await engine.ensureAudioInputDevices();
      await engine.setChannelAudioInput(0, 'dev-a', 1);

      const valid48 = engine.recomputeAndPushLatencyCompensation().breakdown;
      expect(valid48.physicalLoopbackMeasurementValid).toBe(true);
      expect(valid48.latencyMeasurementStatus).toBe('measured-loopback');
      expect(valid48.residualIoOffsetMs).toBeCloseTo(6.5, 2);

      // 4a. Cambio de sample rate de sesión (48 kHz -> 44.1 kHz) en STOP
      const srRes = await engine.changeSessionSampleRate(44100, { createBackupCassette: false });
      expect(srRes.ok).toBe(true);
      expect(engine.getSnapshot().projectSampleRate).toBe(44100);
      expect(engine.getSnapshot().srcActive).toBe(true);

      const planAfterSessionRate = engine.recomputeAndPushLatencyCompensation();
      expect(planAfterSessionRate.breakdown.sessionSampleRate).toBe(44100);
      expect(planAfterSessionRate.breakdown.srcLatencyMs).toBeGreaterThan(0);

      // 4b. Cambio observado de sample rate en AudioContext del dispositivo durante PLAY (48 kHz -> 44.1 kHz)
      await engine.play();
      for (let i = 0; i < 30; i++) {
        harness.renderFallbackBlock(440);
      }
      const posBeforeRateDrift = engine.getAudioClockPositionMeters();

      harness.setDeviceSampleRate(44100);
      await engine.refreshAudioInputDevices();

      const snapAfterDeviceRate = engine.getSnapshot();
      expect(snapAfterDeviceRate.deviceSampleRate).toBe(44100);
      expect(snapAfterDeviceRate.srcActive).toBe(false);
      // Posición conservada sin saltos hacia atrás
      expect(engine.getAudioClockPositionMeters()).toBeGreaterThanOrEqual(posBeforeRateDrift);

      // La calibración loopback medida a 48 kHz queda invalidada y NO aplica residualIoOffsetMs obsoleto
      const invalidatedBd = engine.recomputeAndPushLatencyCompensation().breakdown;
      expect(invalidatedBd.sampleRateChangedSinceMeasurement).toBe(true);
      expect(invalidatedBd.physicalLoopbackMeasurementValid).toBe(false);
      expect(invalidatedBd.latencyMeasurementStatus).toBe('measured-loopback-invalidated');
      expect(invalidatedBd.residualIoOffsetMs).toBe(0);
      expect(invalidatedBd.calibrationMethod).toBe('none');

      // Overdub posterior a 44.1 kHz escribe en pista 1 con la compensación actualizada a 44.1 kHz
      setChannelInputAndArm(engine, 0, 'tape', false);
      setChannelInputAndArm(engine, 1, 'mic-line', true);
      await engine.setChannelAudioInput(1, 'dev-a', 1);

      const overdubRes = await engine.startOrPunchInRecord(true);
      expect(overdubRes.ok).toBe(true);
      for (let i = 0; i < 40; i++) {
        harness.renderFallbackBlock(523.25);
      }
      engine.stop();
      expect(engine.getSnapshot().session.tracks[1].recordings.length).toBeGreaterThan(0);

      engine.dispose();
    });

    it('5. Suspensión, cierre inesperado y recuperación del AudioContext: congela reloj al suspender, protege toma en close y recupera streams activos', async () => {
      const harness = createDeviceRecoveryHarness({ supportWorklet: false });
      const { engine } = harness;

      await engine.ensureAudioInputDevices();
      setChannelInputAndArm(engine, 0, 'mic-line', true);
      await engine.setChannelAudioInput(0, 'dev-a', 1);
      await engine.play();

      for (let i = 0; i < 30; i++) {
        harness.renderFallbackBlock(220);
      }
      const posBeforeSuspend = engine.getAudioClockPositionMeters();
      const ctx1 = harness.getLatestContext();

      // Simular suspensión por sistema operativo ('interrupted' / 'suspended') mientras avanza el reloj wall/audio
      ctx1.dispatchStateChange('suspended');
      ctx1.currentTime += 5.0; // Un salto de tiempo mientras estuvo suspendido NO debe avanzar la cinta
      expect(engine.getAudioClockPositionMeters()).toBeCloseTo(posBeforeSuspend, 4);

      // Reanudación a 'running'
      await engine.ensureAudioContext();
      expect(engine.getAudioClockPositionMeters()).toBeCloseTo(posBeforeSuspend, 4);

      // Ahora entramos en RECORD y simulamos un cierre inesperado del AudioContext ('closed')
      const recRes = await engine.startOrPunchInRecord(true);
      expect(recRes.ok).toBe(true);
      for (let i = 0; i < 35; i++) {
        harness.renderFallbackBlock(440);
      }
      const posBeforeUnexpectedClose = engine.getAudioClockPositionMeters();

      ctx1.dispatchStateChange('closed');

      // Debe haber protegido la región grabada y salido limpiamente a PLAY sin perder la posición
      expect(engine.getSnapshot().session.transport.state).toBe('PLAY');
      expect(engine.getAudioClockPositionMeters()).toBeCloseTo(posBeforeUnexpectedClose, 3);
      expect(engine.getSnapshot().session.tracks[0].recordings.length).toBeGreaterThanOrEqual(1);

      // Recuperamos toda la cadena en un nuevo AudioContext conservando streams vivos y estado
      const recovered = await engine.recoverAudioEngineChain();
      expect(recovered.ok).toBe(true);
      const ctx2 = harness.getLatestContext();
      expect(ctx2).not.toBe(ctx1);
      expect(ctx2.state).toBe('running');
      expect(engine.getConnectionDiagnostics().channels[0].streamConnected).toBe(true);
      expect(engine.getAudioClockPositionMeters()).toBeCloseTo(posBeforeUnexpectedClose, 3);

      engine.dispose();
    });

    it('6. Fallo del AudioWorklet -> ScriptProcessor fallback y reinicialización del AudioWorklet: conserva cinta/posición, limpia telemetría obsoleta y resetea anillos', async () => {
      const harness = createDeviceRecoveryHarness({ supportWorklet: true });
      const { engine } = harness;

      await engine.ensureAudioContext();
      expect(engine.getSnapshot().audioBackend).toBe('audioworklet');

      await engine.play();
      harness.renderWorkletBlocks(45, 0.25);

      const posWorklet = engine.getAudioClockPositionMeters();
      expect(posWorklet).toBeGreaterThan(0.005);

      // Inyectamos un fallo en tiempo de ejecución del WorkletNode
      const ctx = harness.getLatestContext();
      const oldWorkletNode = ctx.workletNodes[0];
      expect(oldWorkletNode.onprocessorerror).toBeTypeOf('function');
      oldWorkletNode.onprocessorerror?.({ message: 'Worklet crashed' });

      expect(engine.getSnapshot().audioBackend).toBe('scriptprocessor-fallback');
      expect(engine.getAudioClockPositionMeters()).toBeGreaterThanOrEqual(posWorklet);

      // Seguimos procesando en ScriptProcessor fallback sin retrocesos
      for (let i = 0; i < 25; i++) {
        harness.renderFallbackBlock(440);
      }
      const posAfterFallback = engine.getAudioClockPositionMeters();
      expect(posAfterFallback).toBeGreaterThan(posWorklet);

      // Reinicializamos explícitamente el AudioWorklet
      const reinitRes = await engine.reinitializeAudioWorklet();
      expect(reinitRes.ok).toBe(true);
      expect(reinitRes.backend).toBe('audioworklet');
      expect(ctx.workletNodes.length).toBe(2);
      // Mensajes de un WorkletNode obsoleto son ignorados
      oldWorkletNode.port.onmessage?.({
        data: { type: 'error', message: 'stale-node-err', errorCount: 99 },
      } as MessageEvent<WorkletOutboundMessage>);
      expect(engine.getSnapshot().audioBackend).toBe('audioworklet');
      expect(engine.getAudioClockPositionMeters()).toBeGreaterThanOrEqual(posAfterFallback);

      engine.dispose();
    });

    it('7. Invalidación por salida, no herencia de calibración default y distinción estricta entre latencia medida, invalidada, estimada y no disponible', async () => {
      window.localStorage.setItem(
        LATENCY_CALIBRATION_STORAGE_KEY,
        JSON.stringify({
          'dev-a': {
            deviceId: 'dev-a',
            deviceLabel: 'PreSonus AudioBox GO USB (2-In)',
            measuredRoundTripMs: 28.0,
            residualIoOffsetMs: 7.2,
            manualTrimMs: 0,
            measuredAtSampleRate: 48000,
            updatedAtIso: new Date().toISOString(),
            calibrationMethod: 'loopback',
            measuredOutputDeviceId: 'out-a',
          },
        })
      );

      // 7a. Medición loopback válida -> invalidación al cambiar dispositivo de salida -> UI diagnóstico coherente
      const harness = createDeviceRecoveryHarness({ supportWorklet: false });
      const { engine } = harness;

      await engine.ensureAudioInputDevices();
      await engine.setChannelAudioInput(0, 'dev-a', 1);
      await engine.setAudioOutputDevice('out-a');

      const validPlan = engine.recomputeAndPushLatencyCompensation().breakdown;
      expect(validPlan.physicalLoopbackMeasurementValid).toBe(true);
      expect(validPlan.latencyMeasurementStatus).toBe('measured-loopback');
      expect(validPlan.residualIoOffsetMs).toBeCloseTo(7.2, 2);

      // Cambiamos dispositivo de salida out-a -> out-b
      const outRes = await engine.setAudioOutputDevice('out-b');
      expect(outRes.ok).toBe(true);

      const invalidatedPlan = engine.recomputeAndPushLatencyCompensation().breakdown;
      expect(invalidatedPlan.outputDeviceChangedSinceMeasurement).toBe(true);
      expect(invalidatedPlan.physicalLoopbackMeasurementValid).toBe(false);
      expect(invalidatedPlan.latencyMeasurementStatus).toBe('measured-loopback-invalidated');
      expect(invalidatedPlan.residualIoOffsetMs).toBe(0);
      expect(invalidatedPlan.calibrationMethod).toBe('none');

      const diagHtml = renderToStaticMarkup(
        React.createElement(ConnectionDiagnosticDialog, {
          open: true,
          diagnostics: engine.getConnectionDiagnostics(),
          onClose: () => {},
          onRefresh: () => {},
          onConnectAudioDevice: () => {},
        })
      );
      expect(diagHtml).toContain('latency-invalidated-output-notice');
      expect(diagHtml).toContain('MEDICIÓN LOOPBACK INVALIDADA (CAMBIO DE DISPOSITIVO DE SALIDA)');

      // 7b. Desconexión de dispositivo explícito NO hereda calibración residual de 'default'
      const profile = resolvePerformanceProfile('low-latency');
      const strictPlan = computeAudioLatencyPlan({
        ctx: harness.getLatestContext() as unknown as AudioContext,
        backend: 'scriptprocessor-fallback',
        deviceSampleRate: 48000,
        sessionSampleRate: 48000,
        profileSpec: profile,
        pdcLatencySamples: 0,
        limiterLookaheadSamples: 0,
        activeMonitorPlaybackDelaySamples: 0,
        connectedStreams: [],
        assignedExternalDeviceIds: ['dev-b'],
        calibrations: new Map([
          [
            'default',
            {
              deviceId: 'default',
              deviceLabel: 'Default OS',
              measuredRoundTripMs: 35,
              residualIoOffsetMs: 11.5,
              manualTrimMs: 0,
              measuredAtSampleRate: 48000,
              updatedAtIso: new Date().toISOString(),
              calibrationMethod: 'loopback',
            },
          ],
        ]),
        selectedOutputDeviceId: 'out-b',
      });
      expect(strictPlan.breakdown.calibratedDeviceId).toBe('dev-b');
      expect(strictPlan.breakdown.residualIoOffsetMs).toBe(0);
      expect(strictPlan.breakdown.hasPhysicalLoopbackMeasurement).toBe(false);
      expect(strictPlan.breakdown.latencyMeasurementStatus).toBe('partial-estimate');

      // 7c. AudioContext inactivo se reporta como 'unavailable' (no como medición)
      const unavailEngine = new AudioEngine(undefined, { machineId: 'tascam-244', sampleRate: 48000 });
      const unavailBd = unavailEngine.recomputeAndPushLatencyCompensation().breakdown;
      expect(unavailBd.audioContextAvailable).toBe(false);
      expect(unavailBd.latencyMeasurementStatus).toBe('unavailable');
      expect(unavailBd.hasPhysicalLoopbackMeasurement).toBe(false);

      // 7d. Kernel forward-only guard: ajustar recordCompensationSamples mid-take no sobrescribe muestras previas
      const hw = resolveMachineHardwareConfig('tascam-244').hardwareConfig;
      const transport = new TransportEngine(
        unavailEngine.getSnapshot().cassette.totalLengthMeters,
        hw.transport,
        hw.cassette.defaultFormatSpec,
        extractTransportControls(hw.controls)
      );
      const kernel = new Tascam244DspKernel(
        48000,
        unavailEngine.getTapeMedium(),
        transport,
        hw
      );
      const sess = unavailEngine.getSnapshot().session;
      kernel.setRecordingMode('sync');
      kernel.setChannelState(0, {
        ...sess.mixer.channels[0],
        inputSelect: 'mic-line',
        recArmed: true,
        busLAssign: 1,
        fader: 0.85,
      }, true);
      kernel.setMasterFader(0.85, true);
      kernel.setRecordCompensationSamples(120);
      transport.pressRecord();
      const inBuf = new Float32Array(128).fill(0.5);
      const outL = new Float32Array(128);
      const outR = new Float32Array(128);
      for (let b = 0; b < 6; b++) {
        kernel.processBlock({
          inputs: [inBuf, inBuf, inBuf, inBuf],
          outputs: [outL, outR],
          blockSize: 128,
        });
      }
      const beforeOverwriteCheck = new Float32Array(200);
      unavailEngine.getTapeMedium().readBlock(0, 0, beforeOverwriteCheck);
      // Cambiamos a una compensación mayor (retroceso de escritura potencial)
      kernel.setRecordCompensationSamples(400);
      const zeroIn = new Float32Array(128).fill(0);
      kernel.processBlock({
        inputs: [zeroIn, zeroIn, zeroIn, zeroIn],
        outputs: [outL, outR],
        blockSize: 128,
      });
      const afterGuardCheck = new Float32Array(200);
      unavailEngine.getTapeMedium().readBlock(0, 0, afterGuardCheck);
      expect(Array.from(afterGuardCheck)).toEqual(Array.from(beforeOverwriteCheck));

      unavailEngine.dispose();
      engine.dispose();
    });

    it('8. No regresión en STOP (idle sin avanzar cinta) y en las 8 máquinas ante cambios de dispositivo, sample rate y recuperación', async () => {
      const machines: MachineId[] = [
        'tascam-244',
        'tascam-246',
        'teac-144',
        'fostex-250',
        'yamaha-mt44',
        'clarion-5500',
        'fostex-x15',
        'cutec-mr402',
      ];

      for (const machineId of machines) {
        const harness = createDeviceRecoveryHarness({
          machineId,
          initialDeviceSampleRate: 48000,
          sessionRate: 48000,
          supportWorklet: false,
        });
        const { engine } = harness;

        await engine.ensureAudioInputDevices();
        await engine.setChannelAudioInput(0, 'dev-a', 1);

        // En STOP, la cinta no debe moverse ni al procesar bloques en fallback ni al cambiar de dispositivo
        expect(engine.getSnapshot().session.transport.state).toBe('STOP');
        harness.renderFallbackBlock(440);
        expect(engine.getAudioClockPositionMeters()).toBe(0);

        await engine.setChannelAudioInput(0, 'dev-b', 1);
        harness.renderFallbackBlock(440);
        expect(engine.getAudioClockPositionMeters()).toBe(0);
        expect(engine.getSnapshot().session.transport.state).toBe('STOP');

        // Cambio de sample rate + recuperación en cada una de las 8 máquinas
        harness.setDeviceSampleRate(44100);
        await engine.refreshAudioInputDevices();
        expect(engine.getSnapshot().deviceSampleRate).toBe(44100);

        const ctx = harness.getLatestContext();
        ctx.dispatchStateChange('closed');
        const rec = await engine.recoverAudioEngineChain();
        expect(rec.ok).toBe(true);
        expect(engine.recomputeAndPushLatencyCompensation().recordCompensationSamples).toBeGreaterThanOrEqual(0);

        engine.dispose();
      }
    });
  });

  // =========================================================================
  // PARTE B: VERIFICACIONES DEPENDIENTES DE INTERFAZ FÍSICA Y NAVEGADOR REAL
  // =========================================================================

  describe('B. Verificaciones dependientes de interfaz física y navegador real (requisitos fuera de mocks)', () => {
    it('Documenta la matriz física pendiente de hardware real, ASIO/WASAPI/CoreAudio y Chromium setSinkId', () => {
      const hardwarePendingScenarios = [
        {
          id: 'HW-01',
          requirement: 'Hot-plug USB real de interfaz física (PreSonus AudioBox GO / Scarlett) durante PLAY y RECORD en Chromium/Windows/macOS',
          limitation: 'En mocks JS no existe enumeración USB del SO ni corte eléctrico del driver ASIO/WASAPI/CoreAudio.',
        },
        {
          id: 'HW-02',
          requirement: 'Cambio de dispositivo de salida hardware con HTMLAudioElement/AudioContext.setSinkId() real',
          limitation: 'El enrutamiento físico a altavoces/auriculares y su outputLatency real dependen del mezclador del SO.',
        },
        {
          id: 'HW-03',
          requirement: 'Cambio real de frecuencia del sistema operativo (44.1 <-> 48 kHz) en medio de una sesión con audio entrante real',
          limitation: 'El navegador real puede suspender, cerrar o mutear el MediaStream según el backend de audio del SO.',
        },
        {
          id: 'HW-04',
          requirement: 'Recalibración física por cable loopback tras cambio de placa o sample rate',
          limitation: 'Requiere loopback analógico real entre Main Out / Phones y Entrada 1 para medir residualIoOffsetMs físico.',
        },
        {
          id: 'HW-05',
          requirement: 'Suspensión/hibernación real del sistema operativo y recuperación de permisos/AudioContext en pestaña real',
          limitation: 'Requiere evento real del SO y navegador real con AudioWorklet thread dedicado.',
        },
      ];

      expect(hardwarePendingScenarios).toHaveLength(5);
      for (const item of hardwarePendingScenarios) {
        expect(item.id).toMatch(/^HW-\d{2}$/);
        expect(item.requirement.length).toBeGreaterThan(10);
        expect(item.limitation.length).toBeGreaterThan(10);
      }
    });
  });
});
