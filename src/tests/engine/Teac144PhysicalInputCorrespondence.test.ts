import { describe, expect, it, vi } from 'vitest';
import {
  AudioEngine,
  type MediaDevicesLike,
} from '../../engine/AudioEngine';
import {
  resolveSeparatedPhysicalRoute,
  sanitizePhysicalChannelMap,
} from '../../audio/PhysicalInputMapping';
import {
  analyzeCapturedChannelSamples,
  identifyPhysicalInputsFromTwoCaptures,
} from '../../audio/StreamChannelProbe';
import { WorkletProcessorCore, type WorkletOutboundMessage } from '../../engine/WorkletProcessorCore';

const SAMPLE_RATE = 48000;
const BLOCK_SIZE = 128;
const PROBE_FFT_SIZE = 1024;
const SIGNAL_A_HZ = 431; // Entrada física 1 (Mic/Line) -> Señal de referencia A
const SIGNAL_B_HZ = 1187; // Entrada física 2 (Line)     -> Señal de referencia B

function makeSineBlock(freqHz: number, startSample: number, blockSize: number, amplitude = 0.45): Float32Array {
  const out = new Float32Array(blockSize);
  for (let i = 0; i < blockSize; i++) {
    out[i] = amplitude * Math.sin((2 * Math.PI * freqHz * (startSample + i)) / SAMPLE_RATE);
  }
  return out;
}

function measureToneMagnitude(buffer: Float32Array, freqHz: number): number {
  const n = buffer.length;
  if (n === 0) return 0;
  let re = 0;
  let im = 0;
  const omega = (2 * Math.PI * freqHz) / SAMPLE_RATE;
  for (let i = 0; i < n; i++) {
    const angle = omega * i;
    re += buffer[i] * Math.cos(angle);
    im -= buffer[i] * Math.sin(angle);
  }
  return (2 * Math.hypot(re, im)) / n;
}

function measureNormalizedCorrelation(signal: Float32Array, reference: Float32Array): number {
  const n = Math.min(signal.length, reference.length);
  if (n === 0) return 0;
  let dot = 0;
  let normS = 0;
  let normR = 0;
  for (let i = 0; i < n; i++) {
    dot += signal[i] * reference[i];
    normS += signal[i] * signal[i];
    normR += reference[i] * reference[i];
  }
  if (normS <= 1e-12 || normR <= 1e-12) return 0;
  return Math.abs(dot) / Math.sqrt(normS * normR);
}

interface SimulatedStream {
  stream: MediaStream;
  channels: Float32Array[];
}

interface SignalGraphNode {
  id: string;
  kind: 'source' | 'splitter' | 'gain' | 'merger' | 'analyser' | 'worklet' | 'scriptprocessor' | 'dest';
  fftSize?: number;
  channelCount?: number;
  channelCountMode?: ChannelCountMode;
  channelInterpretation?: ChannelInterpretation;
  numberOfOutputs?: number;
  numberOfInputs?: number;
  streamRef?: SimulatedStream;
  outgoing: Array<{ target: SignalGraphNode; outputIndex: number; inputIndex: number }>;
  incoming: Array<{ source: SignalGraphNode; outputIndex: number; inputIndex: number }>;
  onaudioprocess?: ((ev: AudioProcessingEvent) => void) | null;
  connect: (target: SignalGraphNode, outputIndex?: number, inputIndex?: number) => SignalGraphNode;
  disconnect: (target?: SignalGraphNode) => void;
}

function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => {
      store.set(k, String(v));
    },
    removeItem: (k: string) => {
      store.delete(k);
    },
    clear: () => {
      store.clear();
    },
    key: (i: number) => Array.from(store.keys())[i] ?? null,
    get length() {
      return store.size;
    },
  } as Storage;
}

function createSignalRoutingHarness(options: {
  useFallback?: boolean;
  defaultChannelCount?: number;
  audioboxChannelCount?: number;
  defaultDeviceIdInSettings?: string;
  defaultGroupId?: string;
  defaultRawLabel?: string;
  audioboxGroupId?: string;
  swapCapturedChannels?: boolean;
} = {}) {
  let nodeSeq = 0;
  const allNodes: SignalGraphNode[] = [];
  let workletCore: WorkletProcessorCore | null = null;
  let activeScriptNode: SignalGraphNode | null = null;
  const streamAudioBuffers = new Map<MediaStream, Float32Array[]>();
  const streamProbeBuffers = new Map<MediaStream, Float32Array[]>();

  const makeNode = (
    kind: SignalGraphNode['kind'],
    extra: Partial<SignalGraphNode> = {}
  ): SignalGraphNode => {
    nodeSeq += 1;
    const node: SignalGraphNode = {
      id: `${kind}-${nodeSeq}`,
      kind,
      outgoing: [],
      incoming: [],
      connect(target: SignalGraphNode, outputIndex = 0, inputIndex = 0) {
        this.outgoing.push({ target, outputIndex, inputIndex });
        target.incoming.push({ source: this, outputIndex, inputIndex });
        return target;
      },
      disconnect(target?: SignalGraphNode) {
        if (!target) {
          for (const edge of this.outgoing) {
            edge.target.incoming = edge.target.incoming.filter((inc) => inc.source !== this);
          }
          this.outgoing.length = 0;
          return;
        }
        this.outgoing = this.outgoing.filter((edge) => edge.target !== target);
        target.incoming = target.incoming.filter((inc) => inc.source !== this);
      },
      ...extra,
    };
    allNodes.push(node);
    return node;
  };

  const evaluateNodeChannels = (
    node: SignalGraphNode,
    blockSize: number,
    useProbeWindow = false
  ): Float32Array[] => {
    if (node.kind === 'source') {
      const chs =
        (useProbeWindow && node.streamRef
          ? streamProbeBuffers.get(node.streamRef.stream)
          : node.streamRef?.channels) ?? [];
      return chs.map((b) => b.subarray(0, blockSize));
    }
    if (node.kind === 'splitter') {
      const nOut = node.numberOfOutputs ?? 2;
      const out: Float32Array[] = Array.from({ length: nOut }, () => new Float32Array(blockSize));
      for (const edge of node.incoming) {
        const srcChs = evaluateNodeChannels(edge.source, blockSize, useProbeWindow);
        for (let c = 0; c < nOut && c < srcChs.length; c++) {
          const s = srcChs[c];
          const d = out[c];
          for (let i = 0; i < blockSize; i++) d[i] += s[i];
        }
      }
      return out;
    }
    if (node.kind === 'gain') {
      const sum = new Float32Array(blockSize);
      for (const edge of node.incoming) {
        const srcChs = evaluateNodeChannels(edge.source, blockSize, useProbeWindow);
        const chBuf = srcChs[edge.outputIndex];
        if (chBuf) {
          for (let i = 0; i < blockSize; i++) sum[i] += chBuf[i];
        }
      }
      return [sum];
    }
    if (node.kind === 'merger') {
      const nIn = node.numberOfInputs ?? 6;
      const out: Float32Array[] = Array.from({ length: nIn }, () => new Float32Array(blockSize));
      for (const edge of node.incoming) {
        const srcChs = evaluateNodeChannels(edge.source, blockSize, useProbeWindow);
        const mono = srcChs[edge.outputIndex] ?? srcChs[0];
        if (mono && edge.inputIndex < nIn) {
          const d = out[edge.inputIndex];
          for (let i = 0; i < blockSize; i++) d[i] += mono[i];
        }
      }
      return out;
    }
    return [];
  };

  const destinationNode = makeNode('dest');
  const fakeCtx = {
    sampleRate: SAMPLE_RATE,
    state: 'running' as AudioContextState,
    destination: destinationNode,
    audioWorklet: {
      addModule: vi.fn(async () => {
        if (options.useFallback) {
          throw new Error('Fallback mode requested');
        }
      }),
    },
    resume: vi.fn(async () => {}),
    close: vi.fn(async () => {}),
    createChannelMerger: vi.fn((numInputs = 6) =>
      makeNode('merger', { numberOfInputs: numInputs, channelInterpretation: 'discrete' })
    ),
    createGain: vi.fn(() => makeNode('gain')),
    createAnalyser: vi.fn(() => {
      const node = makeNode('analyser', { fftSize: 256 });
      return Object.assign(node, {
        getFloatTimeDomainData: (buf: Float32Array) => {
          buf.fill(0);
          const inc = node.incoming[0];
          if (!inc) return;
          if (inc.source.kind === 'splitter' || inc.source.kind === 'source') {
            const srcChs = evaluateNodeChannels(inc.source, buf.length, true);
            const chan = srcChs[inc.outputIndex] ?? srcChs[0];
            if (chan) {
              buf.set(chan.subarray(0, buf.length));
            }
          }
        },
      });
    }),
    createChannelSplitter: vi.fn((numOutputs = 2) =>
      makeNode('splitter', { numberOfOutputs: numOutputs, channelInterpretation: 'discrete' })
    ),
    createMediaStreamSource: vi.fn((stream: MediaStream) => {
      const channels = streamAudioBuffers.get(stream) ?? [new Float32Array(BLOCK_SIZE)];
      return makeNode('source', {
        channelCount: channels.length,
        streamRef: { stream, channels },
      });
    }),
    createScriptProcessor: vi.fn((_bufLen: number, inCh: number, _outCh: number) => {
      const sp = makeNode('scriptprocessor', { numberOfInputs: inCh, onaudioprocess: null });
      activeScriptNode = sp;
      return sp;
    }),
  };

  const createWorkletNode = vi.fn((_ctx: AudioContext) => {
    const node = makeNode('worklet');
    const port = {
      onmessage: null as ((ev: MessageEvent<WorkletOutboundMessage>) => void) | null,
      postMessage: (data: unknown) => {
        workletCore?.handleMessage(data);
      },
    };
    workletCore = new WorkletProcessorCore(SAMPLE_RATE, (outbound) => {
      port.onmessage?.({ data: outbound } as MessageEvent<WorkletOutboundMessage>);
    });
    return Object.assign(node, { port, onprocessorerror: null }) as unknown as AudioWorkletNode;
  });

  const defaultRawLabel =
    options.defaultRawLabel ?? 'Predeterminada - Micrófono (PreSonus AudioBox GO)';
  const defaultGroupId = options.defaultGroupId ?? 'grp-go';
  const audioboxGroupId = options.audioboxGroupId ?? 'grp-go';
  const audioboxChCount = options.audioboxChannelCount ?? 2;

  const mediaDevices: MediaDevicesLike = {
    enumerateDevices: vi.fn(async (): Promise<MediaDeviceInfo[]> => [
      {
        deviceId: 'default',
        groupId: defaultGroupId,
        kind: 'audioinput' as const,
        label: defaultRawLabel,
        toJSON: () => ({}),
      },
      {
        deviceId: 'audiobox-go-usb',
        groupId: audioboxGroupId,
        kind: 'audioinput' as const,
        label: '2- PreSonus AudioBox GO (2-In / 2-Out)',
        toJSON: () => ({}),
      },
    ]),
    getUserMedia: vi.fn(async (constraints?: MediaStreamConstraints) => {
      const audioCfg =
        typeof constraints?.audio === 'object' ? (constraints.audio as MediaTrackConstraints) : {};
      const devObj = audioCfg.deviceId;
      const reqId =
        typeof devObj === 'object' && devObj !== null && 'exact' in devObj
          ? String((devObj as { exact: string }).exact)
          : typeof devObj === 'object' && devObj !== null && 'ideal' in devObj
            ? String((devObj as { ideal: string }).ideal)
            : 'default';

      const chCount =
        reqId === 'audiobox-go-usb' ? audioboxChCount : (options.defaultChannelCount ?? 2);
      const buffers = Array.from({ length: chCount }, () => new Float32Array(BLOCK_SIZE));
      const probeBuffers = Array.from({ length: chCount }, () => new Float32Array(PROBE_FFT_SIZE));
      const stream = {
        id: `stream-${reqId}-${Math.random().toString(36).slice(2, 7)}`,
        getAudioTracks: () => [
          {
            readyState: 'live',
            label:
              reqId === 'audiobox-go-usb'
                ? '2- PreSonus AudioBox GO (2-In / 2-Out)'
                : defaultRawLabel,
            getSettings: () => ({
              channelCount: chCount,
              deviceId:
                reqId === 'audiobox-go-usb'
                  ? 'audiobox-go-usb'
                  : (options.defaultDeviceIdInSettings ?? 'default'),
              groupId: reqId === 'audiobox-go-usb' ? audioboxGroupId : defaultGroupId,
              sampleRate: SAMPLE_RATE,
            }),
            getCapabilities: () => ({ channelCount: { min: 1, max: chCount } }),
            addEventListener: vi.fn(),
            removeEventListener: vi.fn(),
            stop: vi.fn(),
          } as unknown as MediaStreamTrack,
        ],
        getTracks: () => [{ stop: vi.fn() } as unknown as MediaStreamTrack],
      } as unknown as MediaStream;

      streamAudioBuffers.set(stream, buffers);
      streamProbeBuffers.set(stream, probeBuffers);
      return stream;
    }),
  };

  /**
   * Injects independent physical jack signals into the live MediaStream probe buffers.
   * When `swapCapturedChannels` is enabled (simulating swapped WASAPI/driver channels),
   * Jack 1 (physical 1) lands on stream Ch1 and Jack 2 (physical 2) lands on stream Ch0.
   */
  const pushProbeJackSignals = (opts: { jack1?: Float32Array | null; jack2?: Float32Array | null }) => {
    const ch0Data = options.swapCapturedChannels ? opts.jack2 : opts.jack1;
    const ch1Data = options.swapCapturedChannels ? opts.jack1 : opts.jack2;
    for (const buffers of streamProbeBuffers.values()) {
      if (buffers[0]) {
        buffers[0].fill(0);
        if (ch0Data) buffers[0].set(ch0Data.subarray(0, buffers[0].length));
      }
      if (buffers[1]) {
        buffers[1].fill(0);
        if (ch1Data) buffers[1].set(ch1Data.subarray(0, buffers[1].length));
      }
    }
  };

  /**
   * Drives `numBlocks` of distinct Physical Input 1 (Signal A) & Physical Input 2 (Signal B)
   * through the actual Web Audio graph (`MediaStreamAudioSourceNode` -> `ChannelSplitterNode` ->
   * `slotInputGains[0..3]` -> `ChannelMergerNode`) into either `WorkletProcessorCore` or `ScriptProcessorNode`.
   */
  const renderHardwareBlocks = (numBlocks: number) => {
    const capturedDspInputs = [
      new Float32Array(numBlocks * BLOCK_SIZE),
      new Float32Array(numBlocks * BLOCK_SIZE),
      new Float32Array(numBlocks * BLOCK_SIZE),
      new Float32Array(numBlocks * BLOCK_SIZE),
    ];
    const outLTotal = new Float32Array(numBlocks * BLOCK_SIZE);
    const outRTotal = new Float32Array(numBlocks * BLOCK_SIZE);

    const processorNode = options.useFallback
      ? activeScriptNode
      : allNodes.find((n) => n.kind === 'worklet') ?? null;

    for (let b = 0; b < numBlocks; b++) {
      const startSample = b * BLOCK_SIZE;
      const sigA = makeSineBlock(SIGNAL_A_HZ, startSample, BLOCK_SIZE, 0.45);
      const sigB = makeSineBlock(SIGNAL_B_HZ, startSample, BLOCK_SIZE, 0.45);

      const streamCh0 = options.swapCapturedChannels ? sigB : sigA;
      const streamCh1 = options.swapCapturedChannels ? sigA : sigB;

      for (const buffers of streamAudioBuffers.values()) {
        if (buffers[0]) buffers[0].set(streamCh0);
        if (buffers[1]) buffers[1].set(streamCh1);
      }

      const mergerEdge = processorNode?.incoming[0];
      const mergerInputs = mergerEdge
        ? evaluateNodeChannels(mergerEdge.source, BLOCK_SIZE, false)
        : [
            new Float32Array(BLOCK_SIZE),
            new Float32Array(BLOCK_SIZE),
            new Float32Array(BLOCK_SIZE),
            new Float32Array(BLOCK_SIZE),
          ];

      for (let ch = 0; ch < 4; ch++) {
        if (mergerInputs[ch]) {
          capturedDspInputs[ch].set(mergerInputs[ch], startSample);
        }
      }

      const blkOutL = new Float32Array(BLOCK_SIZE);
      const blkOutR = new Float32Array(BLOCK_SIZE);
      if (options.useFallback && activeScriptNode?.onaudioprocess) {
        activeScriptNode.onaudioprocess({
          inputBuffer: {
            numberOfChannels: mergerInputs.length,
            length: BLOCK_SIZE,
            sampleRate: SAMPLE_RATE,
            getChannelData: (c: number) => mergerInputs[c] ?? new Float32Array(BLOCK_SIZE),
          },
          outputBuffer: {
            numberOfChannels: 2,
            length: BLOCK_SIZE,
            sampleRate: SAMPLE_RATE,
            getChannelData: (c: number) => (c === 0 ? blkOutL : blkOutR),
          },
        } as unknown as AudioProcessingEvent);
      } else if (workletCore) {
        workletCore.process(mergerInputs, blkOutL, blkOutR, BLOCK_SIZE);
      }
      outLTotal.set(blkOutL, startSample);
      outRTotal.set(blkOutR, startSample);
    }

    return { capturedDspInputs, outLTotal, outRTotal };
  };

  return {
    createAudioContext: () => fakeCtx as unknown as AudioContext,
    createWorkletNode,
    mediaDevices,
    pushProbeJackSignals,
    renderHardwareBlocks,
    getCapturedReferenceA: (numBlocks: number) => {
      const ref = new Float32Array(numBlocks * BLOCK_SIZE);
      for (let b = 0; b < numBlocks; b++) {
        ref.set(makeSineBlock(SIGNAL_A_HZ, b * BLOCK_SIZE, BLOCK_SIZE, 0.45), b * BLOCK_SIZE);
      }
      return ref;
    },
    getCapturedReferenceB: (numBlocks: number) => {
      const ref = new Float32Array(numBlocks * BLOCK_SIZE);
      for (let b = 0; b < numBlocks; b++) {
        ref.set(makeSineBlock(SIGNAL_B_HZ, b * BLOCK_SIZE, BLOCK_SIZE, 0.45), b * BLOCK_SIZE);
      }
      return ref;
    },
  };
}

describe('1. Pruebas de lógica y separación de capas físicas (CH1..CH4 + AudioBox GO)', () => {
  it('separa explícitamente selección lógica, identidad física, canal de MediaStream, splitter y canal C.A.S.E., y nunca inventa un 2.º canal en streams mono', () => {
    const directMap = sanitizePhysicalChannelMap({ 1: 0, 2: 1 });
    const routeDirect = resolveSeparatedPhysicalRoute({
      channelIndex: 0,
      configuredDeviceId: 'audiobox-go-usb',
      effectiveDeviceId: 'audiobox-go-usb',
      deviceSignature: 'profile:presonus-audiobox-go',
      profile: null,
      profileName: 'PreSonus AudioBox GO',
      confidence: 'high',
      userSelectedLogicalInput: 2,
      physicalInputLabel: '2 AudioBox GO - Line',
      physicalInputShortLabel: '2 GO Line',
      physicalInputRole: 'Line',
      streamChannelCount: 2,
      hasLiveStream: true,
      splitterNumberOfOutputs: 2,
      configuredMappings: {
        'profile:presonus-audiobox-go': {
          deviceSignature: 'profile:presonus-audiobox-go',
          source: 'calibrated',
          channelMap: directMap,
          verified: true,
          updatedAt: '2026-01-01T00:00:00.000Z',
        },
      },
      isVirtual: false,
    });
    expect(routeDirect.userSelectedLogicalInput).toBe(2);
    expect(routeDirect.physicalInputIdentity.physicalInputNumber).toBe(2);
    expect(routeDirect.mediaStreamChannelIndex).toBe(1);
    expect(routeDirect.splitterOutputIndex).toBe(1);
    expect(routeDirect.caseChannelDestination.channelIndex).toBe(0);
    expect(routeDirect.unavailableReason).toBeNull();

    // En stream mono real (1 ch), seleccionar EF 2 NO debe simular ni inventar el canal 2
    const monoRoute = resolveSeparatedPhysicalRoute({
      channelIndex: 0,
      configuredDeviceId: 'audiobox-go-usb',
      effectiveDeviceId: 'audiobox-go-usb',
      deviceSignature: 'profile:presonus-audiobox-go',
      profile: null,
      profileName: 'PreSonus AudioBox GO',
      confidence: 'high',
      userSelectedLogicalInput: 2,
      physicalInputLabel: '2 AudioBox GO - Line',
      physicalInputShortLabel: '2 GO Line',
      physicalInputRole: 'Line',
      streamChannelCount: 1,
      hasLiveStream: true,
      splitterNumberOfOutputs: 2,
      isVirtual: false,
    });
    expect(monoRoute.mediaStreamChannelIndex).toBeNull();
    expect(monoRoute.splitterOutputIndex).toBeNull();
    expect(monoRoute.unavailableReason).toBe('mono-stream-no-second-channel');
  });

  it('elimina la ambigüedad default vs audiobox-go-usb: aunque default abra en 2ch o primero que audiobox-go-usb, ningún canal permanece en default ni coexisten dos streams', async () => {
    // Escenario crítico: usuario conecta primero 'default' (2ch) y luego selecciona 'audiobox-go-usb' en CH2
    const harness = createSignalRoutingHarness({
      useFallback: false,
      defaultChannelCount: 2,
      defaultRawLabel: 'Predeterminada - PreSonus AudioBox GO',
      defaultGroupId: 'grp-go',
      audioboxGroupId: 'grp-go',
    });
    const engine = new AudioEngine(undefined, {
      machineId: 'teac-144',
      createAudioContext: harness.createAudioContext,
      createWorkletNode: harness.createWorkletNode,
      workletModuleUrl: '/mock/tascam244Worklet.js',
      mediaDevices: harness.mediaDevices,
    });

    await engine.connectAudioInputDevice('audiobox-go-usb');
    const snap = engine.getSnapshot();

    // CH1..CH4 deben usar TODOS el mismo endpoint explícito (CH3/CH4 normalizados al rango 1..2)
    expect(snap.session.mixer.channels.slice(0, 4).map((c) => c.audioInputDeviceId)).toEqual([
      'audiobox-go-usb',
      'audiobox-go-usb',
      'audiobox-go-usb',
      'audiobox-go-usb',
    ]);
    expect(snap.session.mixer.channels.slice(0, 4).map((c) => c.audioInputChannel)).toEqual([
      1, 2, 1, 2,
    ]);

    // No deben coexistir streams 'default' y 'audiobox-go-usb'
    const audit = engine.getInputRoutingAuditReport();
    expect(audit.distinctStreamIdsInUse).toHaveLength(1);
    expect(audit.allActiveExternalChannelsShareSameStream).toBe(true);
    expect(audit.channels.slice(0, 4).every((c) => c.configuredDeviceId === 'audiobox-go-usb')).toBe(true);
    expect(audit.channels.slice(0, 4).every((c) => c.effectiveDeviceId === 'audiobox-go-usb')).toBe(true);

    engine.dispose();
  });

  it('cuando "default" es un dispositivo ajeno mono (Realtek 1 ch), respeta la selección explícita y no inventa canal 2', async () => {
    const harness = createSignalRoutingHarness({
      useFallback: false,
      defaultChannelCount: 1,
      defaultRawLabel: 'Predeterminada - Realtek High Definition Audio',
      defaultGroupId: 'grp-realtek',
      audioboxGroupId: 'grp-go',
    });
    const engine = new AudioEngine(undefined, {
      machineId: 'teac-144',
      createAudioContext: harness.createAudioContext,
      createWorkletNode: harness.createWorkletNode,
      workletModuleUrl: '/mock/tascam244Worklet.js',
      mediaDevices: harness.mediaDevices,
    });

    await engine.refreshAudioInputDevices();
    await engine.setChannelAudioInput(0, 'default', 1);
    await engine.setChannelAudioInput(1, 'audiobox-go-usb', 1);
    await engine.setChannelAudioInput(2, 'audiobox-go-usb', 2);
    await engine.setChannelAudioInput(3, 'audiobox-go-usb', 2);

    const devicesWhenOpened = engine.listAudioInputDevices();
    const defaultInfo = devicesWhenOpened.find((d) => d.deviceId === 'default')!;
    expect(defaultInfo.connected).toBe(true);
    expect(defaultInfo.channelCount).toBe(1);

    await engine.setChannelAudioInput(0, 'default', 2);
    const audit = engine.getInputRoutingAuditReport();
    expect(audit.distinctStreamIdsInUse).toHaveLength(2);
    expect(audit.allActiveExternalChannelsShareSameStream).toBe(false);
    expect(audit.channels[0].effectiveDeviceId).toBe('default');
    expect(audit.channels[0].streamChannelCount).toBe(1);
    expect(audit.channels[0].connectionState).toBe('disconnected-insufficient-channels');
    expect(audit.channels[0].separatedRoute?.unavailableReason).toBe('mono-stream-no-second-channel');
    expect(audit.channels[1].effectiveDeviceId).toBe('audiobox-go-usb');
    expect(audit.channels[1].connectionState).toBe('connected-splitter');

    engine.dispose();
  });
});

describe('2. Pruebas de sonda real de captura del stream (RMS, Pico, Energía y Correlación)', () => {
  it('mide muestras PCM reales por canal sin depender de getSettings(), detectando señal en Ch0/Ch1, duplicación mono y stream 1-canal', async () => {
    // A) Análisis matemático directo de muestras PCM
    const sigA = makeSineBlock(SIGNAL_A_HZ, 0, PROBE_FFT_SIZE, 0.5);
    const sigB = makeSineBlock(SIGNAL_B_HZ, 0, PROBE_FFT_SIZE, 0.35);
    const silence = new Float32Array(PROBE_FFT_SIZE);

    const mirrorReport = analyzeCapturedChannelSamples({
      channelSamples: [sigA, new Float32Array(sigA)],
      deviceId: 'default',
      deviceSignature: 'profile:presonus-audiobox-go',
      streamId: 's-mirror',
      reportedSettingsChannelCount: 2,
      sampleRate: SAMPLE_RATE,
    });
    expect(mirrorReport.classification).toBe('duplicated-mono-mirror');
    expect(mirrorReport.pairCorrelations[0]?.zeroLagCorrelation).toBeGreaterThan(0.99);

    const monoReport = analyzeCapturedChannelSamples({
      channelSamples: [sigA],
      deviceId: 'default',
      deviceSignature: 'id:mono',
      streamId: 's-mono',
      reportedSettingsChannelCount: 2, // getSettings dice 2, pero la captura real entrega 1
      sampleRate: SAMPLE_RATE,
    });
    expect(monoReport.classification).toBe('mono-stream-only');
    expect(monoReport.channels).toHaveLength(1);
    expect(identifyPhysicalInputsFromTwoCaptures(monoReport, monoReport).status).toBe(
      'mono-only-cannot-resolve-input-2'
    );

    // B) Sonda en vivo dentro de AudioEngine usando AnalyserNode por canal del stream (con canales invertidos por driver)
    const harness = createSignalRoutingHarness({
      useFallback: false,
      swapCapturedChannels: true,
    });
    const engine = new AudioEngine(undefined, {
      machineId: 'teac-144',
      createAudioContext: harness.createAudioContext,
      createWorkletNode: harness.createWorkletNode,
      workletModuleUrl: '/mock/tascam244Worklet.js',
      mediaDevices: harness.mediaDevices,
    });

    await engine.refreshAudioInputDevices();
    await engine.connectAudioInputDevice('audiobox-go-usb');

    // Paso 1: señal física solo en Jack 1 -> driver invertido la entrega en Ch1 y deja Ch0 mudo
    harness.pushProbeJackSignals({ jack1: sigA, jack2: silence });
    const probeJack1 = engine.inspectStreamPhysicalChannels('audiobox-go-usb');
    expect(probeJack1.analyzedChannelCount).toBe(2);
    expect(probeJack1.classification).toBe('channel-1-dominant');
    expect(probeJack1.channels[0].signalPresent).toBe(false);
    expect(probeJack1.channels[1].signalPresent).toBe(true);
    expect(probeJack1.channels[1].rms).toBeGreaterThan(0.3);
    expect(probeJack1.channels[1].peak).toBeGreaterThan(0.45);
    expect(probeJack1.channels[1].energy).toBeGreaterThan(10);

    // Paso 2: señal física solo en Jack 2 -> driver invertido la entrega en Ch0 y deja Ch1 mudo
    harness.pushProbeJackSignals({ jack1: silence, jack2: sigB });
    const probeJack2 = engine.inspectStreamPhysicalChannels('audiobox-go-usb');
    expect(probeJack2.classification).toBe('channel-0-dominant');
    expect(probeJack2.channels[0].signalPresent).toBe(true);
    expect(probeJack2.channels[1].signalPresent).toBe(false);
    expect(probeJack2.channels[0].rms).toBeGreaterThan(0.2);

    const cal = identifyPhysicalInputsFromTwoCaptures(probeJack1, probeJack2);
    expect(cal.status).toBe('verified-swapped');
    expect(cal.detectedChannelMap).toEqual({ 1: 1, 2: 0 });

    engine.dispose();
  });
});

describe('3. Pruebas de correspondencia física e inversión de driver en CATE 144 (Worklet y ScriptProcessorFallback)', () => {
  it('verifica las 8 combinaciones CH1..CH4 × (Entrada 1 = Señal A, Entrada 2 = Señal B) con captura directa [Ch0=A, Ch1=B]', async () => {
    const NUM_BLOCKS = 32;

    for (const useFallback of [false, true]) {
      const harness = createSignalRoutingHarness({ useFallback });
      const engine = new AudioEngine(undefined, {
        machineId: 'teac-144',
        createAudioContext: harness.createAudioContext,
        createWorkletNode: harness.createWorkletNode,
        workletModuleUrl: '/mock/tascam244Worklet.js',
        mediaDevices: harness.mediaDevices,
      });

      await engine.refreshAudioInputDevices();
      const refA = harness.getCapturedReferenceA(NUM_BLOCKS);
      const refB = harness.getCapturedReferenceB(NUM_BLOCKS);

      for (const chIdx of [0, 1, 2, 3] as const) {
        for (let other = 0; other < 4; other++) {
          const cur = engine.getSnapshot().session.mixer.channels[other];
          engine.updateChannel(other, {
            ...cur,
            inputSelect: other === chIdx ? 'mic-line' : 'off',
            trimDb: 0,
            fader: other === chIdx ? 0.85 : 0,
            pan: 0,
            mute: other !== chIdx,
            recArmed: false,
            monitorEnabled: other === chIdx,
            monitorSource: 'input',
            monitorLevel: other === chIdx ? 0.8 : 0,
          });
        }

        for (const physicalInput of [1, 2] as const) {
          const res = await engine.setChannelAudioInput(chIdx, 'audiobox-go-usb', physicalInput);
          expect(res.ok).toBe(true);

          const audit = engine.getInputRoutingAuditReport();
          const chAudit = audit.channels[chIdx];
          expect(chAudit.selectedInputChannel).toBe(physicalInput);
          expect(chAudit.selectedWebAudioChannelIndex).toBe(physicalInput - 1);
          expect(chAudit.splitterOutputIndex).toBe(physicalInput - 1);
          expect(chAudit.mergerInputIndex).toBe(chIdx);
          expect(chAudit.detectedProfileId).toBe('presonus-audiobox-go');
          expect(chAudit.connectionState).toBe('connected-splitter');

          const { capturedDspInputs, outLTotal } = harness.renderHardwareBlocks(NUM_BLOCKS);
          const chBus = capturedDspInputs[chIdx];
          const steadyOut = outLTotal.subarray(BLOCK_SIZE * 4);

          const magAin = measureToneMagnitude(chBus, SIGNAL_A_HZ);
          const magBin = measureToneMagnitude(chBus, SIGNAL_B_HZ);
          const corrA = measureNormalizedCorrelation(chBus, refA);
          const corrB = measureNormalizedCorrelation(chBus, refB);
          const magAout = measureToneMagnitude(steadyOut, SIGNAL_A_HZ);
          const magBout = measureToneMagnitude(steadyOut, SIGNAL_B_HZ);

          if (physicalInput === 1) {
            expect(magAin).toBeGreaterThan(0.4);
            expect(magBin).toBeLessThan(0.005);
            expect(corrA).toBeGreaterThan(0.99);
            expect(corrB).toBeLessThan(0.05);
            expect(magAout).toBeGreaterThan(0.05);
            expect(magBout).toBeLessThan(magAout * 0.02);
          } else {
            expect(magBin).toBeGreaterThan(0.4);
            expect(magAin).toBeLessThan(0.005);
            expect(corrB).toBeGreaterThan(0.99);
            expect(corrA).toBeLessThan(0.05);
            expect(magBout).toBeGreaterThan(0.05);
            expect(magAout).toBeLessThan(magBout * 0.02);
          }
        }
      }

      engine.dispose();
    }
  });

  it('cuando el driver físico entrega los canales invertidos [Ch0=B, Ch1=A], la calibración central corrige CH1..CH4 sin excepciones por canal, persiste y pasa las 8 combinaciones (Worklet y ScriptProcessorFallback)', async () => {
    const NUM_BLOCKS = 32;
    const prevStorage = (globalThis as { localStorage?: Storage }).localStorage;
    const memStorage = createMemoryStorage();
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: memStorage,
    });

    try {
      for (const useFallback of [false, true]) {
        memStorage.clear();
        const harness = createSignalRoutingHarness({
          useFallback,
          swapCapturedChannels: true,
        });
        const engine = new AudioEngine(undefined, {
          machineId: 'teac-144',
          createAudioContext: harness.createAudioContext,
          createWorkletNode: harness.createWorkletNode,
          workletModuleUrl: '/mock/tascam244Worklet.js',
          mediaDevices: harness.mediaDevices,
        });

        await engine.refreshAudioInputDevices();
        await engine.connectAudioInputDevice('audiobox-go-usb');

        // 1) Confirmar que sin calibración previa la captura invertida [Ch0=B, Ch1=A] invierte las señales
        await engine.setChannelAudioInput(1, 'audiobox-go-usb', 1);
        const beforeCalibration = harness.renderHardwareBlocks(NUM_BLOCKS);
        const refA = harness.getCapturedReferenceA(NUM_BLOCKS);
        const refB = harness.getCapturedReferenceB(NUM_BLOCKS);
        expect(measureNormalizedCorrelation(beforeCalibration.capturedDspInputs[1], refB)).toBeGreaterThan(0.99);

        // 2) Calibrar mediante sonda PCM real con señal independiente en EF1 (Jack 1) y luego EF2 (Jack 2)
        const sigA = makeSineBlock(SIGNAL_A_HZ, 0, PROBE_FFT_SIZE, 0.45);
        const sigB = makeSineBlock(SIGNAL_B_HZ, 0, PROBE_FFT_SIZE, 0.45);
        const silence = new Float32Array(PROBE_FFT_SIZE);

        harness.pushProbeJackSignals({ jack1: sigA, jack2: silence });
        const cap1 = engine.inspectStreamPhysicalChannels('audiobox-go-usb');

        harness.pushProbeJackSignals({ jack1: silence, jack2: sigB });
        const cap2 = engine.inspectStreamPhysicalChannels('audiobox-go-usb');

        const calRes = engine.calibratePhysicalInputsFromCaptures(cap1, cap2);
        expect(calRes.status).toBe('verified-swapped');
        expect(calRes.detectedChannelMap).toEqual({ 1: 1, 2: 0 });

        // 3) Verificar TODAS las 8 combinaciones CH1..CH4 × (Entrada 1 -> A, Entrada 2 -> B) tras calibración central
        for (const chIdx of [0, 1, 2, 3] as const) {
          for (let other = 0; other < 4; other++) {
            const cur = engine.getSnapshot().session.mixer.channels[other];
            engine.updateChannel(other, {
              ...cur,
              inputSelect: other === chIdx ? 'mic-line' : 'off',
              trimDb: 0,
              fader: other === chIdx ? 0.85 : 0,
              pan: 0,
              mute: other !== chIdx,
              recArmed: false,
              monitorEnabled: other === chIdx,
              monitorSource: 'input',
              monitorLevel: other === chIdx ? 0.8 : 0,
            });
          }

          for (const physicalInput of [1, 2] as const) {
            const setRes = await engine.setChannelAudioInput(chIdx, 'audiobox-go-usb', physicalInput);
            expect(setRes.ok).toBe(true);

            const expectedStreamCh = physicalInput === 1 ? 1 : 0;
            const audit = engine.getInputRoutingAuditReport();
            const chAudit = audit.channels[chIdx];
            expect(chAudit.selectedInputChannel).toBe(physicalInput);
            expect(chAudit.mediaStreamChannelIndex).toBe(expectedStreamCh);
            expect(chAudit.splitterOutputIndex).toBe(expectedStreamCh);
            expect(chAudit.mappingSwapped).toBe(true);

            const { capturedDspInputs, outLTotal } = harness.renderHardwareBlocks(NUM_BLOCKS);
            const chBus = capturedDspInputs[chIdx];
            const steadyOut = outLTotal.subarray(BLOCK_SIZE * 4);

            if (physicalInput === 1) {
              expect(measureNormalizedCorrelation(chBus, refA)).toBeGreaterThan(0.99);
              expect(measureToneMagnitude(chBus, SIGNAL_B_HZ)).toBeLessThan(0.005);
              expect(measureToneMagnitude(steadyOut, SIGNAL_A_HZ)).toBeGreaterThan(0.05);
              expect(measureToneMagnitude(steadyOut, SIGNAL_B_HZ)).toBeLessThan(
                measureToneMagnitude(steadyOut, SIGNAL_A_HZ) * 0.02
              );
            } else {
              expect(measureNormalizedCorrelation(chBus, refB)).toBeGreaterThan(0.99);
              expect(measureToneMagnitude(chBus, SIGNAL_A_HZ)).toBeLessThan(0.005);
              expect(measureToneMagnitude(steadyOut, SIGNAL_B_HZ)).toBeGreaterThan(0.05);
              expect(measureToneMagnitude(steadyOut, SIGNAL_A_HZ)).toBeLessThan(
                measureToneMagnitude(steadyOut, SIGNAL_B_HZ) * 0.02
              );
            }
          }
        }

        engine.dispose();

        // 4) Nueva instancia de AudioEngine recarga la calibración central automáticamente desde localStorage
        const harness2 = createSignalRoutingHarness({
          useFallback,
          swapCapturedChannels: true,
        });
        const reloadedEngine = new AudioEngine(undefined, {
          machineId: 'teac-144',
          createAudioContext: harness2.createAudioContext,
          createWorkletNode: harness2.createWorkletNode,
          workletModuleUrl: '/mock/tascam244Worklet.js',
          mediaDevices: harness2.mediaDevices,
        });
        await reloadedEngine.refreshAudioInputDevices();
        await reloadedEngine.setChannelAudioInput(0, 'audiobox-go-usb', 1);
        await reloadedEngine.setChannelAudioInput(1, 'audiobox-go-usb', 2);

        const reloadedSnap = harness2.renderHardwareBlocks(NUM_BLOCKS);
        expect(measureNormalizedCorrelation(reloadedSnap.capturedDspInputs[0], refA)).toBeGreaterThan(0.99);
        expect(measureNormalizedCorrelation(reloadedSnap.capturedDspInputs[1], refB)).toBeGreaterThan(0.99);

        reloadedEngine.dispose();
      }
    } finally {
      Object.defineProperty(globalThis, 'localStorage', {
        configurable: true,
        value: prevStorage,
      });
    }
  });

  it('graba en pista CATE 144 manteniendo correspondencia exclusiva A vs B sin suma ni inversión', async () => {
    const NUM_BLOCKS = 40;
    const harness = createSignalRoutingHarness({ useFallback: true });
    const engine = new AudioEngine(undefined, {
      machineId: 'teac-144',
      createAudioContext: harness.createAudioContext,
      createWorkletNode: harness.createWorkletNode,
      workletModuleUrl: '/mock/tascam244Worklet.js',
      mediaDevices: harness.mediaDevices,
    });

    await engine.refreshAudioInputDevices();
    await engine.setChannelAudioInput(0, 'audiobox-go-usb', 1);
    await engine.setChannelAudioInput(1, 'audiobox-go-usb', 2);

    const ch0 = engine.getSnapshot().session.mixer.channels[0];
    const ch1 = engine.getSnapshot().session.mixer.channels[1];
    engine.updateChannel(0, {
      ...ch0,
      inputSelect: 'mic-line',
      trimDb: 0,
      fader: 0.85,
      busLAssign: 1,
      busRAssign: 'off',
      recArmed: true,
    });
    engine.updateChannel(1, {
      ...ch1,
      inputSelect: 'line',
      trimDb: 0,
      fader: 0.85,
      busLAssign: 'off',
      busRAssign: 2,
      recArmed: true,
    });

    const rec = await engine.startOrPunchInRecord(true);
    expect(rec.ok).toBe(true);
    harness.renderHardwareBlocks(NUM_BLOCKS);
    engine.stop();

    const len = NUM_BLOCKS * BLOCK_SIZE;
    const trk1 = new Float32Array(len);
    const trk2 = new Float32Array(len);
    engine.getTapeMedium().readBlock(0, 0, trk1, len);
    engine.getTapeMedium().readBlock(1, 0, trk2, len);

    const steady1 = trk1.subarray(BLOCK_SIZE * 8);
    const steady2 = trk2.subarray(BLOCK_SIZE * 8);
    const trk1MagA = measureToneMagnitude(steady1, SIGNAL_A_HZ);
    const trk1MagB = measureToneMagnitude(steady1, SIGNAL_B_HZ);
    const trk2MagA = measureToneMagnitude(steady2, SIGNAL_A_HZ);
    const trk2MagB = measureToneMagnitude(steady2, SIGNAL_B_HZ);

    expect(trk1MagA).toBeGreaterThan(0.02);
    expect(trk1MagB).toBeLessThan(trk1MagA * 0.02);
    expect(trk2MagB).toBeGreaterThan(0.02);
    expect(trk2MagA).toBeLessThan(trk2MagB * 0.02);

    engine.dispose();
  });

  it('unifica CH1 en "default" hermano (1 ch en Windows) al stream 2 ch de AudioBox GO sin abrir stream redundante y conserva asignaciones independientes en los 4 canales', async () => {
    const NUM_BLOCKS = 32;
    const harness = createSignalRoutingHarness({
      useFallback: false,
      defaultChannelCount: 1,
      defaultRawLabel: 'Predeterminada - Micrófono (PreSonus AudioBox GO)',
      defaultGroupId: 'grp-go',
      audioboxGroupId: 'grp-go',
    });
    const engine = new AudioEngine(undefined, {
      machineId: 'teac-144',
      createAudioContext: harness.createAudioContext,
      createWorkletNode: harness.createWorkletNode,
      workletModuleUrl: '/mock/tascam244Worklet.js',
      mediaDevices: harness.mediaDevices,
    });

    await engine.refreshAudioInputDevices();

    await engine.setChannelAudioInput(1, 'audiobox-go-usb', 1);
    await engine.setChannelAudioInput(2, 'audiobox-go-usb', 2);
    await engine.setChannelAudioInput(3, 'audiobox-go-usb', 1);

    const resCh1In2 = await engine.setChannelAudioInput(0, 'default', 2);
    expect(resCh1In2.ok).toBe(true);

    const gUMMock = harness.mediaDevices.getUserMedia as ReturnType<typeof vi.fn>;
    expect(gUMMock).toHaveBeenCalledTimes(1);

    const audit = engine.getInputRoutingAuditReport();
    expect(audit.distinctStreamIdsInUse).toHaveLength(1);
    expect(audit.allActiveExternalChannelsShareSameStream).toBe(true);
    expect(audit.channels[0].effectiveDeviceId).toBe('audiobox-go-usb');
    expect(audit.channels[0].selectedInputChannel).toBe(2);
    expect(audit.channels[0].splitterOutputIndex).toBe(1);
    expect(audit.channels[0].connectionState).toBe('connected-splitter');

    const { capturedDspInputs } = harness.renderHardwareBlocks(NUM_BLOCKS);
    const refA = harness.getCapturedReferenceA(NUM_BLOCKS);
    const refB = harness.getCapturedReferenceB(NUM_BLOCKS);

    expect(measureNormalizedCorrelation(capturedDspInputs[0], refB)).toBeGreaterThan(0.99);
    expect(measureNormalizedCorrelation(capturedDspInputs[1], refA)).toBeGreaterThan(0.99);
    expect(measureNormalizedCorrelation(capturedDspInputs[2], refB)).toBeGreaterThan(0.99);
    expect(measureNormalizedCorrelation(capturedDspInputs[3], refA)).toBeGreaterThan(0.99);

    engine.dispose();
  });
});


