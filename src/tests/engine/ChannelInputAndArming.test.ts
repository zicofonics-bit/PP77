import { describe, expect, it, vi } from 'vitest';
import { AudioEngine, MediaDevicesLike } from '../../engine/AudioEngine';
import { resolveRecordingRouting } from '../../machines/tascam244/Tascam244Routing';
import { resolveTeac144RecordingRouting } from '../../machines/teac144/Teac144Routing';
import { WorkletOutboundMessage, WorkletProcessorCore } from '../../engine/WorkletProcessorCore';
import { createInitialTascam244Session, normalizeLoadedSession } from '../../session/Session';

function createAudioRoutingMockHarness() {
  const deviceRate = 48000;
  let workletCore: WorkletProcessorCore | null = null;
  const gainNodes: Array<{ id: number; connect: ReturnType<typeof vi.fn>; disconnect: ReturnType<typeof vi.fn> }> = [];
  const splitterNodes: Array<{
    numberOfOutputs: number;
    connections: Array<{ target: unknown; outputIndex: number; inputIndex: number }>;
    connect: ReturnType<typeof vi.fn>;
    disconnect: ReturnType<typeof vi.fn>;
  }> = [];

  const mockBasicNode = () => ({
    connect: vi.fn(),
    disconnect: vi.fn(),
  });

  const fakeCtx = {
    sampleRate: deviceRate,
    state: 'running' as AudioContextState,
    destination: mockBasicNode(),
    audioWorklet: {
      addModule: vi.fn(async () => {}),
    },
    resume: vi.fn(async () => {}),
    close: vi.fn(async () => {}),
    createChannelMerger: vi.fn(() => mockBasicNode()),
    createGain: vi.fn(() => {
      const g = { id: gainNodes.length, connect: vi.fn(), disconnect: vi.fn() };
      gainNodes.push(g);
      return g;
    }),
    createChannelSplitter: vi.fn((numOutputs = 2) => {
      const s = {
        numberOfOutputs: numOutputs,
        connections: [] as Array<{ target: unknown; outputIndex: number; inputIndex: number }>,
        connect: vi.fn((target: unknown, outputIndex = 0, inputIndex = 0) => {
          s.connections.push({ target, outputIndex, inputIndex });
        }),
        disconnect: vi.fn(() => {
          s.connections.length = 0;
        }),
      };
      splitterNodes.push(s);
      return s;
    }),
    createMediaStreamSource: vi.fn(() => ({
      channelCount: 2,
      connect: vi.fn(),
      disconnect: vi.fn(),
    })),
    createScriptProcessor: vi.fn(() => ({ ...mockBasicNode(), onaudioprocess: null })),
  };

  const createWorkletNode = vi.fn((_ctx: AudioContext) => {
    const node = {
      port: {
        onmessage: null as ((ev: MessageEvent<WorkletOutboundMessage>) => void) | null,
        postMessage: (data: unknown) => {
          workletCore?.handleMessage(data);
        },
      },
      onprocessorerror: null,
      connect: vi.fn(),
      disconnect: vi.fn(),
    };
    workletCore = new WorkletProcessorCore(deviceRate, (outbound) => {
      node.port.onmessage?.({ data: outbound } as MessageEvent<WorkletOutboundMessage>);
    });
    return node as unknown as AudioWorkletNode;
  });

  const mediaDevices: MediaDevicesLike = {
    enumerateDevices: vi.fn(async (): Promise<MediaDeviceInfo[]> => [
      {
        deviceId: 'default',
        groupId: 'g1',
        kind: 'audioinput' as const,
        label: 'Predeterminada - PreSonus AudioBox GO',
        toJSON: () => ({}),
      },
      {
        deviceId: 'audiobox-go-usb',
        groupId: 'g1',
        kind: 'audioinput' as const,
        label: 'PreSonus AudioBox GO (2-In / 2-Out)',
        toJSON: () => ({}),
      },
    ]),
    getUserMedia: vi.fn(async () => ({
      getAudioTracks: () => [
        {
          getSettings: () => ({ channelCount: 2 }),
          stop: vi.fn(),
        } as unknown as MediaStreamTrack,
      ],
      getTracks: () => [{ stop: vi.fn() } as unknown as MediaStreamTrack],
    }) as unknown as MediaStream),
  };

  return {
    fakeCtx: fakeCtx as unknown as AudioContext,
    createAudioContext: () => fakeCtx as unknown as AudioContext,
    createWorkletNode,
    mediaDevices,
    gainNodes,
    splitterNodes,
  };
}

describe('Per-Channel Audio Interface, Physical Input Selection & Independent Record Arming', () => {
  it('enumerates 2-input PreSonus AudioBox GO and routes any physical input (IN 1 / IN 2) to any mixer channel CH 1..4', async () => {
    const harness = createAudioRoutingMockHarness();
    const engine = new AudioEngine(undefined, {
      createAudioContext: harness.createAudioContext,
      createWorkletNode: harness.createWorkletNode,
      workletModuleUrl: '/mock/tascam244Worklet.js',
      mediaDevices: harness.mediaDevices,
    });

    await engine.refreshAudioInputDevices();
    const devices = engine.listAudioInputDevices();
    const audioBox = devices.find((d) => d.deviceId === 'audiobox-go-usb');
    expect(audioBox).toBeDefined();
    expect(audioBox?.label).toContain('PreSonus AudioBox GO');

    // Route AudioBox GO Input 2 -> Mixer CH 1, and Input 1 -> Mixer CH 3, Input 2 -> Mixer CH 4
    const r1 = await engine.setChannelAudioInput(0, 'audiobox-go-usb', 2);
    const r3 = await engine.setChannelAudioInput(2, 'audiobox-go-usb', 1);
    const r4 = await engine.setChannelAudioInput(3, 'audiobox-go-usb', 2);
    expect(r1.ok).toBe(true);
    expect(r3.ok).toBe(true);
    expect(r4.ok).toBe(true);

    const snap = engine.getSnapshot();
    expect(snap.availablePhysicalInputs).toBe(2);
    expect(snap.hasEnumeratedAudioDevices).toBe(true);
    expect(snap.session.mixer.channels[0].audioInputDeviceId).toBe('audiobox-go-usb');
    expect(snap.session.mixer.channels[0].audioInputChannel).toBe(2);
    expect(snap.session.mixer.channels[2].audioInputChannel).toBe(1);
    expect(snap.session.mixer.channels[3].audioInputChannel).toBe(2);

    const ch1Gain = engine.getSlotInputGainNode(0);
    const ch3Gain = engine.getSlotInputGainNode(2);
    const ch4Gain = engine.getSlotInputGainNode(3);
    expect(ch1Gain).not.toBeNull();
    expect(ch3Gain).not.toBeNull();
    expect(ch4Gain).not.toBeNull();
    expect(harness.splitterNodes.length).toBeGreaterThanOrEqual(1);
    const splitter = harness.splitterNodes[harness.splitterNodes.length - 1];
    expect(splitter.connections).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ target: ch1Gain, outputIndex: 1 }), // CH1 <- IN 2
        expect.objectContaining({ target: ch3Gain, outputIndex: 0 }), // CH3 <- IN 1
        expect.objectContaining({ target: ch4Gain, outputIndex: 1 }), // CH4 <- IN 2
      ])
    );

    // Switching CH 2 to test-synth allocates testSynthGain & slot 1 on demand without disturbing CH 1/3/4
    await engine.setChannelAudioInput(1, 'test-synth', 1);
    const ch2Gain = engine.getSlotInputGainNode(1);
    const synthGain = engine.getTestSynthGainNode();
    expect(ch2Gain).not.toBeNull();
    expect(synthGain).not.toBeNull();
    expect((synthGain as unknown as { connect: ReturnType<typeof vi.fn> }).connect).toHaveBeenCalledWith(ch2Gain);

    engine.dispose();
  });

  it('allows independent recording onto tracks 3/4 with a 2-input interface in both SYNC (CATSAM 244 & CATE 144) and 4 CH REC', () => {
    const sess = createInitialTascam244Session({ id: 'arm-test', cassetteId: 'cas-arm' });

    // Arm CH 3 -> BUS L (Track 3) & CH 4 -> BUS R (Track 4) in SYNC with 2 physical inputs (AudioBox GO)
    sess.mixer.channels[2] = {
      ...sess.mixer.channels[2],
      audioInputDeviceId: 'audiobox-go-usb',
      audioInputChannel: 1,
      inputSelect: 'mic-line',
      busLAssign: 3,
    };
    sess.mixer.channels[3] = {
      ...sess.mixer.channels[3],
      audioInputDeviceId: 'audiobox-go-usb',
      audioInputChannel: 2,
      inputSelect: 'mic-line',
      busRAssign: 4,
    };

    const sync244 = resolveRecordingRouting('sync', sess.mixer.channels, 2);
    expect(sync244.valid).toBe(true);
    expect(sync244.armedTrackIndices).toEqual([2, 3]);

    const sync144 = resolveTeac144RecordingRouting('sync', sess.mixer.channels, 2);
    expect(sync144.valid).toBe(true);
    expect(sync144.armedTrackIndices).toEqual([2, 3]);

    // In 4 CH REC on CATSAM 244, arming ONLY CH 3 & CH 4 with 2 physical inputs succeeds on Tracks 3 & 4!
    sess.mixer.channels[0].inputSelect = 'tape';
    sess.mixer.channels[1].inputSelect = 'tape';
    const fourCh34 = resolveRecordingRouting('four-channel', sess.mixer.channels, 2);
    expect(fourCh34.valid).toBe(true);
    expect(fourCh34.armedTrackIndices).toEqual([2, 3]);

    // Meanwhile CATE 144 still strictly rejects 4 CH REC
    expect(resolveTeac144RecordingRouting('four-channel', sess.mixer.channels, 2).valid).toBe(false);
  });

  it('persists and normalizes per-channel audioInputDeviceId & audioInputChannel safely across legacy and new sessions', () => {
    const sess = createInitialTascam244Session({ id: 'pers-1', cassetteId: 'cas-pers' });
    expect(sess.mixer.channels[0].audioInputDeviceId).toBe('default');
    expect(sess.mixer.channels[0].audioInputChannel).toBe(1);

    sess.mixer.channels[1].audioInputDeviceId = 'audiobox-go-usb';
    sess.mixer.channels[1].audioInputChannel = 2;

    const reloaded = normalizeLoadedSession(JSON.parse(JSON.stringify(sess)));
    expect(reloaded.mixer.channels[1].audioInputDeviceId).toBe('audiobox-go-usb');
    expect(reloaded.mixer.channels[1].audioInputChannel).toBe(2);

    // Simulate legacy saved session missing audioInputDeviceId/audioInputChannel
    const legacy = JSON.parse(JSON.stringify(sess));
    delete legacy.mixer.channels[0].audioInputDeviceId;
    delete legacy.mixer.channels[0].audioInputChannel;
    delete legacy.mixer.channels[0].monitorEnabled;
    delete legacy.mixer.channels[0].monitorSource;
    delete legacy.mixer.channels[0].monitorLevel;
    const normalizedLegacy = normalizeLoadedSession(legacy);
    expect(normalizedLegacy.mixer.channels[0].audioInputDeviceId).toBe('default');
    expect(normalizedLegacy.mixer.channels[0].audioInputChannel).toBe(1);
    expect(normalizedLegacy.mixer.channels[0].monitorEnabled).toBe(false);
    expect(normalizedLegacy.mixer.channels[0].monitorSource).toBe('channel');
    expect(normalizedLegacy.mixer.channels[0].monitorLevel).toBe(0);

    // Non-legacy monitor fields persist accurately
    sess.mixer.channels[2].inputSelect = 'line';
    sess.mixer.channels[2].monitorEnabled = true;
    sess.mixer.channels[2].monitorSource = 'input';
    sess.mixer.channels[2].monitorLevel = 0.65;
    const reloadedMon = normalizeLoadedSession(JSON.parse(JSON.stringify(sess)));
    expect(reloadedMon.mixer.channels[2].inputSelect).toBe('line');
    expect(reloadedMon.mixer.channels[2].monitorEnabled).toBe(true);
    expect(reloadedMon.mixer.channels[2].monitorSource).toBe('input');
    expect(reloadedMon.mixer.channels[2].monitorLevel).toBeCloseTo(0.65, 5);
  });

  it('negotiates 2-channel capture via applyConstraints and auto-upgrades mono default streams to named 2-in interface', async () => {
    const harness = createAudioRoutingMockHarness();
    let currentChannelsForDefault = 1;
    let upgradedViaConstraints = false;

    const customMediaDevices: MediaDevicesLike = {
      enumerateDevices: harness.mediaDevices.enumerateDevices,
      getUserMedia: vi.fn(async (constraints?: MediaStreamConstraints) => {
        const audioCfg =
          typeof constraints?.audio === 'object' ? (constraints.audio as MediaTrackConstraints) : {};
        const reqDeviceId =
          typeof audioCfg.deviceId === 'object' && 'exact' in audioCfg.deviceId
            ? audioCfg.deviceId.exact
            : typeof audioCfg.deviceId === 'string'
              ? audioCfg.deviceId
              : 'default';

        if (reqDeviceId === 'audiobox-go-usb') {
          return {
            getAudioTracks: () => [
              {
                readyState: 'live',
                getSettings: () => ({ channelCount: 2, deviceId: 'audiobox-go-usb' }),
                getCapabilities: () => ({ channelCount: { min: 1, max: 2 } }),
                stop: vi.fn(),
              } as unknown as MediaStreamTrack,
            ],
            getTracks: () => [{ stop: vi.fn() } as unknown as MediaStreamTrack],
          } as unknown as MediaStream;
        }

        // 'default' starts at 1 channel; applyConstraints either upgrades or keeps 1 channel to test both paths
        return {
          getAudioTracks: () => [
            {
              readyState: 'live',
              getSettings: () => ({ channelCount: currentChannelsForDefault }),
              getCapabilities: () => ({ channelCount: { min: 1, max: 2 } }),
              applyConstraints: vi.fn(async () => {
                if (upgradedViaConstraints) {
                  currentChannelsForDefault = 2;
                }
              }),
              stop: vi.fn(),
            } as unknown as MediaStreamTrack,
          ],
          getTracks: () => [{ stop: vi.fn() } as unknown as MediaStreamTrack],
        } as unknown as MediaStream;
      }),
    };

    const engine = new AudioEngine(undefined, {
      createAudioContext: harness.createAudioContext,
      createWorkletNode: harness.createWorkletNode,
      workletModuleUrl: '/mock/tascam244Worklet.js',
      mediaDevices: customMediaDevices,
    });

    // Case A: 'default' returns mono and applyConstraints doesn't raise it -> fallback upgrades to 'audiobox-go-usb' (2ch)
    const conn = await engine.connectAudioInputDevice('default');
    expect(conn.ok).toBe(true);
    expect(conn.channels).toBe(2);
    expect(engine.getSnapshot().availablePhysicalInputs).toBe(2);
    expect(engine.getSnapshot().session.mixer.channels[0].audioInputDeviceId).toBe('audiobox-go-usb');
    expect(engine.getSnapshot().session.mixer.channels[1].audioInputChannel).toBe(2);

    // Switching external source mode to test-synth and back to microphone restores 2 physical inputs
    await engine.setExternalSourceMode('test-synth');
    expect(engine.getSnapshot().availablePhysicalInputs).toBe(1);
    await engine.setExternalSourceMode('microphone');
    expect(engine.getSnapshot().availablePhysicalInputs).toBe(2);

    engine.dispose();

    // Case B: track upgrades from 1 -> 2 channels directly via applyConstraints
    upgradedViaConstraints = true;
    currentChannelsForDefault = 1;
    const engine2 = new AudioEngine(undefined, {
      createAudioContext: harness.createAudioContext,
      createWorkletNode: harness.createWorkletNode,
      workletModuleUrl: '/mock/tascam244Worklet.js',
      mediaDevices: customMediaDevices,
    });
    const conn2 = await engine2.connectAudioInputDevice('default');
    expect(conn2.ok).toBe(true);
    expect(conn2.channels).toBe(2);
    expect(engine2.getSnapshot().availablePhysicalInputs).toBe(2);
    engine2.dispose();
  });

  it('supports LINE mode input arming identically to MIC/LINE in both SYNC and 4 CH REC', () => {
    const sess = createInitialTascam244Session({ id: 'line-arm', cassetteId: 'cas-line' });
    sess.mixer.channels[0] = {
      ...sess.mixer.channels[0],
      inputSelect: 'line',
      busLAssign: 1,
    };
    sess.mixer.channels[1] = {
      ...sess.mixer.channels[1],
      inputSelect: 'line',
      busRAssign: 2,
    };

    const sync244 = resolveRecordingRouting('sync', sess.mixer.channels, 2);
    expect(sync244.valid).toBe(true);
    expect(sync244.armedTrackIndices).toEqual([0, 1]);

    const sync144 = resolveTeac144RecordingRouting('sync', sess.mixer.channels, 2);
    expect(sync144.valid).toBe(true);
    expect(sync144.armedTrackIndices).toEqual([0, 1]);

    const fourCh = resolveRecordingRouting('four-channel', sess.mixer.channels, 2);
    expect(fourCh.valid).toBe(true);
    expect(fourCh.armedTrackIndices).toEqual([0, 1]);
  });

  it('diagnoses Permission denied by system, stops retrying getUserMedia, refuses fake connection, and surfaces audioInputError', async () => {
    const harness = createAudioRoutingMockHarness();
    const sysErr = new Error('Permission denied by system');
    sysErr.name = 'NotAllowedError';
    const gumMock = vi.fn(async () => {
      throw sysErr;
    });
    const mediaDevices: MediaDevicesLike = {
      enumerateDevices: harness.mediaDevices.enumerateDevices,
      getUserMedia: gumMock,
    };

    const engine = new AudioEngine(undefined, {
      createAudioContext: harness.createAudioContext,
      createWorkletNode: harness.createWorkletNode,
      workletModuleUrl: '/mock/tascam244Worklet.js',
      mediaDevices,
    });

    const res = await engine.connectMicrophone();
    expect(res.ok).toBe(false);
    expect(res.error).toContain('Permission denied by system');
    expect(res.error).toContain('Privacidad');
    // Must break immediately on fatal permission error instead of retrying 3–5 constraint variants
    expect(gumMock).toHaveBeenCalledTimes(1);

    const snap = engine.getSnapshot();
    expect(snap.micConnected).toBe(false);
    expect(snap.audioInputError).toBe(res.error);

    engine.clearAudioInputError();
    expect(engine.getSnapshot().audioInputError).toBeNull();

    // startOrPunchInRecord must refuse silently faking hardware capture when armed on external input
    const ch0 = engine.getSnapshot().session.mixer.channels[0];
    engine.updateChannel(0, { ...ch0, inputSelect: 'mic-line', recArmed: true, busLAssign: 1, fader: 0.7 });
    engine.setMasterFader(0.7);
    const recRes = await engine.startOrPunchInRecord(false);
    expect(recRes.ok).toBe(false);
    expect(recRes.errorMessage).toContain('Permission denied by system');
    expect(engine.getSnapshot().session.transport.state).not.toBe('RECORD');

    engine.dispose();
  });

  it('diagnoses NotFoundError, NotReadableError, insecure context, and blocked Permissions-Policy cleanly', { timeout: 15000 }, async () => {
    const harness = createAudioRoutingMockHarness();

    const runWithError = async (errName: string, errMsg: string) => {
      const e = new Error(errMsg);
      e.name = errName;
      const eng = new AudioEngine(undefined, {
        createAudioContext: harness.createAudioContext,
        createWorkletNode: harness.createWorkletNode,
        workletModuleUrl: '/mock/tascam244Worklet.js',
        mediaDevices: {
          enumerateDevices: harness.mediaDevices.enumerateDevices,
          getUserMedia: vi.fn(async () => {
            throw e;
          }),
        },
      });
      const r = await eng.connectMicrophone();
      eng.dispose();
      return r;
    };

    const notFound = await runWithError('NotFoundError', 'Requested device not found');
    expect(notFound.ok).toBe(false);
    expect(notFound.error).toContain('No se detectó ninguna placa');

    const busy = await runWithError('NotReadableError', 'Could not start audio source');
    expect(busy.ok).toBe(false);
    expect(busy.error).toContain('ocupada en modo exclusivo');

    const siteBlocked = await runWithError('NotAllowedError', 'Permission denied');
    expect(siteBlocked.ok).toBe(false);
    expect(siteBlocked.error).toContain('Permiso de micrófono denegado');

    // Insecure context pre-flight guard
    const hadWindow = 'window' in globalThis;
    const origWin = (globalThis as { window?: unknown }).window;
    (globalThis as { window?: unknown }).window = { isSecureContext: false };
    try {
      const engInsecure = new AudioEngine(undefined, {
        createAudioContext: harness.createAudioContext,
        createWorkletNode: harness.createWorkletNode,
        workletModuleUrl: '/mock/tascam244Worklet.js',
        mediaDevices: harness.mediaDevices,
      });
      const rInsecure = await engInsecure.connectMicrophone();
      expect(rInsecure.ok).toBe(false);
      expect(rInsecure.error).toContain('HTTPS');
      engInsecure.dispose();
    } finally {
      if (hadWindow) {
        (globalThis as { window?: unknown }).window = origWin;
      } else {
        delete (globalThis as { window?: unknown }).window;
      }
    }

    // Permissions-Policy iframe block pre-flight guard
    const hadDoc = 'document' in globalThis;
    const origDoc = (globalThis as { document?: unknown }).document;
    (globalThis as { document?: unknown }).document = {
      permissionsPolicy: { allowsFeature: (f: string) => f !== 'microphone' },
    };
    try {
      const engPolicy = new AudioEngine(undefined, {
        createAudioContext: harness.createAudioContext,
        createWorkletNode: harness.createWorkletNode,
        workletModuleUrl: '/mock/tascam244Worklet.js',
        mediaDevices: harness.mediaDevices,
      });
      const rPolicy = await engPolicy.connectMicrophone();
      expect(rPolicy.ok).toBe(false);
      expect(rPolicy.error).toContain('Permissions-Policy');
      engPolicy.dispose();
    } finally {
      if (hadDoc) {
        (globalThis as { document?: unknown }).document = origDoc;
      } else {
        delete (globalThis as { document?: unknown }).document;
      }
    }
  });

  it('decouples live input selection from record arming (recArmed: false keeps channels disarmed independently)', () => {
    const sess = createInitialTascam244Session({ id: 'decouple-arm', cassetteId: 'cas-decouple' });
    // User selects LINE on CH 1 and MIC/LINE on CH 2, but leaves CH 1 disarmed and arms ONLY CH 2
    sess.mixer.channels[0] = {
      ...sess.mixer.channels[0],
      inputSelect: 'line',
      recArmed: false,
      busLAssign: 1,
    };
    sess.mixer.channels[1] = {
      ...sess.mixer.channels[1],
      inputSelect: 'mic-line',
      recArmed: true,
      busRAssign: 2,
    };

    const sync244 = resolveRecordingRouting('sync', sess.mixer.channels, 2);
    expect(sync244.valid).toBe(true);
    expect(sync244.armedTrackIndices).toEqual([1]);

    const sync144 = resolveTeac144RecordingRouting('sync', sess.mixer.channels, 2);
    expect(sync144.valid).toBe(true);
    expect(sync144.armedTrackIndices).toEqual([1]);

    const fourCh = resolveRecordingRouting('four-channel', sess.mixer.channels, 4);
    expect(fourCh.valid).toBe(true);
    expect(fourCh.armedTrackIndices).toEqual([1]);
  });

  it('reports AMARILLO until real incoming signal > 0.002 is verified and diagnoses all 6 fault classes cleanly', async () => {
    const harness = createAudioRoutingMockHarness();
    let analyserInjectPeak = 0;
    (harness.fakeCtx as unknown as { createAnalyser?: () => AnalyserNode }).createAnalyser = vi.fn(
      () =>
        ({
          fftSize: 256,
          connect: vi.fn(),
          disconnect: vi.fn(),
          getFloatTimeDomainData: (buf: Float32Array) => {
            buf.fill(analyserInjectPeak);
          },
        }) as unknown as AnalyserNode
    );

    const trackEndedListeners = new Set<() => void>();
    const deviceChangeListeners = new Set<() => void>();
    let currentEnumerated: MediaDeviceInfo[] = [
      {
        deviceId: 'default',
        groupId: 'g1',
        kind: 'audioinput' as const,
        label: 'Predeterminada - PreSonus AudioBox GO',
        toJSON: () => ({}),
      },
      {
        deviceId: 'audiobox-go-usb',
        groupId: 'g1',
        kind: 'audioinput' as const,
        label: 'PreSonus AudioBox GO (2-In / 2-Out)',
        toJSON: () => ({}),
      },
      {
        deviceId: 'audiobox-go-out',
        groupId: 'g1',
        kind: 'audiooutput' as const,
        label: 'Main Out 1/2 (PreSonus AudioBox GO)',
        toJSON: () => ({}),
      },
    ];

    const liveMediaDevices: MediaDevicesLike = {
      enumerateDevices: vi.fn(async () => currentEnumerated),
      addEventListener: vi.fn((_ev, cb) => deviceChangeListeners.add(cb)),
      removeEventListener: vi.fn((_ev, cb) => deviceChangeListeners.delete(cb)),
      getUserMedia: vi.fn(async () => ({
        getAudioTracks: () => [
          {
            readyState: 'live',
            label: 'PreSonus AudioBox GO',
            getSettings: () => ({ channelCount: 2, deviceId: 'audiobox-go-usb' }),
            addEventListener: (_ev: string, fn: () => void) => trackEndedListeners.add(fn),
            removeEventListener: (_ev: string, fn: () => void) => trackEndedListeners.delete(fn),
            stop: vi.fn(),
          } as unknown as MediaStreamTrack,
        ],
        getTracks: () => [{ stop: vi.fn() } as unknown as MediaStreamTrack],
      }) as unknown as MediaStream),
    };

    const engine = new AudioEngine(undefined, {
      createAudioContext: harness.createAudioContext,
      createWorkletNode: harness.createWorkletNode,
      workletModuleUrl: '/mock/tascam244Worklet.js',
      mediaDevices: liveMediaDevices,
    });
    await engine.refreshAudioInputDevices();

    // 1. Enumerated only -> MUST NOT be green; must stay AMARILLO ('input-silent')
    const ch0 = engine.getSnapshot().session.mixer.channels[0];
    engine.updateChannel(0, { ...ch0, inputSelect: 'mic-line', busLAssign: 1, recArmed: true });
    let diag = engine.getConnectionDiagnostics();
    expect(diag.overallStatus).toBe('yellow');
    expect(diag.category).toBe('input-silent');
    expect(diag.channels[0].status).toBe('yellow');
    expect(diag.detectedOutputs.length).toBe(1);

    // 2. Stream connected, but silence on input -> still AMARILLO until real peak arrives
    await engine.setChannelAudioInput(0, 'audiobox-go-usb', 1);
    diag = engine.getConnectionDiagnostics();
    expect(diag.micConnected).toBe(true);
    expect(diag.overallStatus).toBe('yellow');
    expect(diag.category).toBe('input-silent');
    expect(diag.channels[0].signalVerified).toBe(false);

    // 3. Real incoming signal (> 0.002) arrives -> transitions honestly to VERDE
    analyserInjectPeak = 0.25;
    diag = engine.getConnectionDiagnostics();
    expect(diag.overallStatus).toBe('green');
    expect(diag.channels[0].status).toBe('green');
    expect(diag.channels[0].signalVerified).toBe(true);

    // 4. Physical USB unplug mid-session (track 'ended') -> ROJO ('device-disconnected') & clears micConnected
    analyserInjectPeak = 0;
    trackEndedListeners.forEach((cb) => cb());
    diag = engine.getConnectionDiagnostics();
    expect(diag.micConnected).toBe(false);
    expect(diag.overallStatus).toBe('red');
    expect(diag.category).toBe('device-disconnected');
    expect(diag.channels[0].status).toBe('red');

    // 5. Enumerating 0 devices -> ROJO ('no-device')
    currentEnumerated = [];
    await engine.refreshAudioInputDevices();
    engine.clearAudioInputError();
    diag = engine.getConnectionDiagnostics();
    expect(diag.overallStatus).toBe('red');
    expect(diag.category).toBe('no-device');
    engine.dispose();

    // 6. AudioContext constructor failure -> ROJO ('audio-engine-error') & startOrPunchInRecord rejects cleanly
    const brokenEngine = new AudioEngine(undefined, {
      createAudioContext: () => {
        throw new Error('WASAPI driver locked');
      },
      mediaDevices: liveMediaDevices,
    });
    const recFail = await brokenEngine.startOrPunchInRecord(false);
    expect(recFail.ok).toBe(false);
    expect(recFail.errorMessage).toContain('WASAPI driver locked');
    const brokenDiag = brokenEngine.getConnectionDiagnostics();
    expect(brokenDiag.overallStatus).toBe('red');
    expect(brokenDiag.category).toBe('audio-engine-error');
    expect(brokenDiag.audioEngine.status).toBe('red');
    brokenEngine.dispose();
  });

  it('limpia prefijos numéricos WASAPI ("2- ") sin alterar especificaciones ni índices Web Audio reales', async () => {
    const { sanitizeAudioDeviceLabel } = await import('../../engine/AudioEngine');
    expect(sanitizeAudioDeviceLabel('2- PreSonus AudioBox GO')).toBe('PreSonus AudioBox GO');
    expect(sanitizeAudioDeviceLabel('Predeterminada - 2- PreSonus AudioBox GO')).toBe(
      'Predeterminada - PreSonus AudioBox GO'
    );
    expect(sanitizeAudioDeviceLabel('Línea (2- PreSonus AudioBox GO)')).toBe(
      'Línea (PreSonus AudioBox GO)'
    );
    expect(sanitizeAudioDeviceLabel('PreSonus AudioBox GO (2-In / 2-Out)')).toBe(
      'PreSonus AudioBox GO (2-In / 2-Out)'
    );
    expect(sanitizeAudioDeviceLabel('Focusrite Scarlett 2i2 USB')).toBe('Focusrite Scarlett 2i2 USB');

    const harness = createAudioRoutingMockHarness();
    const wasapiMediaDevices: MediaDevicesLike = {
      enumerateDevices: vi.fn(async (): Promise<MediaDeviceInfo[]> => [
        {
          deviceId: 'default',
          groupId: 'g1',
          kind: 'audioinput' as const,
          label: 'Predeterminada - 2- PreSonus AudioBox GO',
          toJSON: () => ({}),
        },
        {
          deviceId: 'audiobox-go-usb',
          groupId: 'g1',
          kind: 'audioinput' as const,
          label: '2- PreSonus AudioBox GO (2-In / 2-Out)',
          toJSON: () => ({}),
        },
      ]),
      getUserMedia: harness.mediaDevices.getUserMedia,
    };

    const engine = new AudioEngine(undefined, {
      createAudioContext: harness.createAudioContext,
      createWorkletNode: harness.createWorkletNode,
      workletModuleUrl: '/mock/tascam244Worklet.js',
      mediaDevices: wasapiMediaDevices,
    });

    await engine.refreshAudioInputDevices();
    const devices = engine.listAudioInputDevices();
    const audioBox = devices.find((d) => d.deviceId === 'audiobox-go-usb');
    expect(audioBox?.label).toBe('PreSonus AudioBox GO (2-In / 2-Out)');
    expect(audioBox?.profileId).toBe('presonus-audiobox-go');
    expect(audioBox?.confidence).toBe('high');
    expect(audioBox?.physicalInputs).toEqual([
      {
        inputChannel: 1,
        webAudioChannelIndex: 0,
        label: '1 AudioBox GO - Mic/Line',
        shortLabel: '1 GO Mic/Line',
        defaultLabel: '1 AudioBox GO - Mic/Line',
        inputRole: 'Mic/Line',
      },
      {
        inputChannel: 2,
        webAudioChannelIndex: 1,
        label: '2 AudioBox GO - Line',
        shortLabel: '2 GO Line',
        defaultLabel: '2 AudioBox GO - Line',
        inputRole: 'Line',
      },
    ]);

    // La asignación real sigue conectando Entrada física 1 -> outputIndex 0 y Entrada física 2 -> outputIndex 1
    await engine.setChannelAudioInput(0, 'audiobox-go-usb', 1);
    await engine.setChannelAudioInput(1, 'audiobox-go-usb', 2);
    const splitter = harness.splitterNodes[harness.splitterNodes.length - 1];
    expect(splitter.connections).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ target: harness.gainNodes[0], outputIndex: 0 }),
        expect.objectContaining({ target: harness.gainNodes[1], outputIndex: 1 }),
      ])
    );

    // La interfaz distingue las entradas descriptivas del AudioBox GO respecto a CH 1/2 y mantiene EF 1/2
    const React = await import('react');
    const { renderToStaticMarkup } = await import('react-dom/server');
    const { ChannelStrip244 } = await import('../../ui/mixer/ChannelStrip244');
    const { ConnectionDiagnosticDialog } = await import('../../ui/dialogs/ConnectionDiagnosticDialog');
    const { createIdleStageMeterTelemetry } = await import('../../dsp/metering/ChannelMeter');

    const snap = engine.getSnapshot();
    const stripHtml = renderToStaticMarkup(
      React.createElement(ChannelStrip244, {
        channelIndex: 0,
        state: snap.session.mixer.channels[0],
        allChannels: snap.session.mixer.channels,
        recordingMode: snap.session.recordingMode,
        availablePhysicalInputs: snap.availablePhysicalInputs,
        audioInputDevices: snap.audioInputDevices,
        hasEnumeratedAudioDevices: snap.hasEnumeratedAudioDevices,
        inputMeter: createIdleStageMeterTelemetry(),
        accessInsert: 'bypass',
        overloadLedLit: false,
        isArmedForRec: false,
        isActivelyRecording: false,
        hasRecordedAudio: false,
        hardwareConfig: snap.hardwareConfig,
        onChange: vi.fn(),
        onAccessInsertChange: vi.fn(),
        onImportAudioFile: vi.fn(),
      })
    );
    expect(stripHtml).toContain('CH 1');
    expect(stripHtml).toContain('1 AudioBox GO - Mic/Line');
    expect(stripHtml).toContain('2 AudioBox GO - Line');
    expect(stripHtml).toContain('PreSonus AudioBox GO (2-In / 2-Out)');
    expect(stripHtml).not.toContain('2- PreSonus');

    const diagHtml = renderToStaticMarkup(
      React.createElement(ConnectionDiagnosticDialog, {
        open: true,
        diagnostics: engine.getConnectionDiagnostics(),
        onClose: vi.fn(),
        onRefresh: vi.fn(),
        onConnectAudioDevice: vi.fn(),
      })
    );
    expect(diagHtml).toContain('1 AudioBox GO - Mic/Line');
    expect(diagHtml).toContain('2 AudioBox GO - Line');
    expect(diagHtml).toContain('EF 1');
    expect(diagHtml).toContain('EF 2');
    expect(diagHtml).not.toContain('2- PreSonus');

    engine.dispose();
  });

  it('CATE 144 CH1: corrige la selección independiente de Entrada física 2 cuando default abre mono y CH2–CH4 ya usan la interfaz USB (Worklet y ScriptProcessorFallback)', async () => {
    for (const useFallback of [false, true]) {
      const harness = createAudioRoutingMockHarness();
      let workletNodeCreated = false;
      const customCtxFactory = () => {
        const ctx = harness.createAudioContext() as unknown as Record<string, unknown>;
        if (useFallback) {
          ctx.audioWorklet = {
            addModule: vi.fn(async () => {
              throw new Error('Fallback test');
            }),
          };
        }
        return ctx as unknown as AudioContext;
      };

      const wasapiMonoDefaultMediaDevices: MediaDevicesLike = {
        enumerateDevices: vi.fn(async (): Promise<MediaDeviceInfo[]> => [
          {
            deviceId: 'default',
            groupId: 'grp-go-1',
            kind: 'audioinput' as const,
            label: 'Predeterminada - Micrófono (PreSonus AudioBox GO)',
            toJSON: () => ({}),
          },
          {
            deviceId: 'audiobox-go-usb',
            groupId: 'grp-go-1',
            kind: 'audioinput' as const,
            label: '2- PreSonus AudioBox GO (2-In / 2-Out)',
            toJSON: () => ({}),
          },
        ]),
        // Emula Windows WASAPI: endpoint 'default' entrega 1 canal mono, mientras 'audiobox-go-usb' entrega 2 canales discretos
        getUserMedia: vi.fn(async (constraints?: MediaStreamConstraints) => {
          const audioC = constraints?.audio as MediaTrackConstraints | undefined;
          const devIdObj = audioC?.deviceId;
          const requestedId =
            typeof devIdObj === 'object' && devIdObj !== null && 'exact' in devIdObj
              ? String((devIdObj as { exact: string }).exact)
              : typeof devIdObj === 'object' && devIdObj !== null && 'ideal' in devIdObj
                ? String((devIdObj as { ideal: string }).ideal)
                : 'default';
          const chCount = requestedId === 'audiobox-go-usb' ? 2 : 1;
          return {
            getAudioTracks: () => [
              {
                label:
                  requestedId === 'audiobox-go-usb'
                    ? '2- PreSonus AudioBox GO (2-In / 2-Out)'
                    : 'Predeterminada - Micrófono (PreSonus AudioBox GO)',
                getSettings: () => ({
                  channelCount: chCount,
                  deviceId: requestedId === 'audiobox-go-usb' ? 'audiobox-go-usb' : 'default',
                  groupId: 'grp-go-1',
                }),
                stop: vi.fn(),
              } as unknown as MediaStreamTrack,
            ],
            getTracks: () => [{ stop: vi.fn() } as unknown as MediaStreamTrack],
          } as unknown as MediaStream;
        }),
      };

      // Verificar política: al iniciar AudioEngine NO debe llamarse getUserMedia automáticamente
      const engine = new AudioEngine(undefined, {
        machineId: 'teac-144',
        createAudioContext: customCtxFactory,
        createWorkletNode: (ctx) => {
          workletNodeCreated = true;
          return harness.createWorkletNode(ctx);
        },
        workletModuleUrl: '/mock/tascam244Worklet.js',
        mediaDevices: wasapiMonoDefaultMediaDevices,
      });
      expect(wasapiMonoDefaultMediaDevices.getUserMedia).not.toHaveBeenCalled();

      await engine.refreshAudioInputDevices();
      expect(wasapiMonoDefaultMediaDevices.getUserMedia).not.toHaveBeenCalled();

      // Reproducir escenario crítico: CH2, CH3 y CH4 abren primero 'audiobox-go-usb' en entradas 2, 1 y 2
      await engine.setChannelAudioInput(1, 'audiobox-go-usb', 2);
      await engine.setChannelAudioInput(2, 'audiobox-go-usb', 1);
      await engine.setChannelAudioInput(3, 'audiobox-go-usb', 2);

      // CH1 sigue inicialmente en 'default' y el usuario prueba Entrada física 1 y luego Entrada física 2
      await engine.connectAudioInputDevice('default', false);
      await engine.setChannelAudioInput(0, 'default', 1);
      await engine.setChannelAudioInput(0, 'default', 2);

      if (useFallback) {
        expect(engine.getAudioBackendStatus().backend).toBe('scriptprocessor-fallback');
        expect(workletNodeCreated).toBe(false);
      } else {
        expect(engine.getAudioBackendStatus().backend).toBe('audioworklet');
      }

      const snap = engine.getSnapshot();
      // CH1 debe haber migrado de 'default' (1 ch) a 'audiobox-go-usb' (2 ch) y conservar audioInputChannel = 2
      expect(snap.session.mixer.channels[0].audioInputDeviceId).toBe('audiobox-go-usb');
      expect(snap.session.mixer.channels[0].audioInputChannel).toBe(2);
      expect(snap.session.mixer.channels[1].audioInputChannel).toBe(2);
      expect(snap.session.mixer.channels[2].audioInputChannel).toBe(1);
      expect(snap.session.mixer.channels[3].audioInputChannel).toBe(2);

      // Verificar matriz física real en Web Audio ChannelSplitterNode (sin suma ni inversión):
      // CH1 conectado EXCLUSIVAMENTE a outputIndex 1 (Entrada física 2), NO a outputIndex 0
      const ch1Gain = engine.getSlotInputGainNode(0);
      const ch2Gain = engine.getSlotInputGainNode(1);
      const ch3Gain = engine.getSlotInputGainNode(2);
      const ch4Gain = engine.getSlotInputGainNode(3);
      const liveSplitters = harness.splitterNodes.filter((s) => s.connections.length > 0);
      expect(liveSplitters).toHaveLength(1);
      const activeSplitter = liveSplitters[0];
      expect(activeSplitter.numberOfOutputs).toBe(2);
      const ch1Connections = activeSplitter.connections.filter((c) => c.target === ch1Gain);
      expect(ch1Connections).toHaveLength(1);
      expect(ch1Connections[0].outputIndex).toBe(1);

      // CH2..CH4 mantienen exactamente su selección independiente
      expect(
        activeSplitter.connections.filter((c) => c.target === ch2Gain).map((c) => c.outputIndex)
      ).toEqual([1]);
      expect(
        activeSplitter.connections.filter((c) => c.target === ch3Gain).map((c) => c.outputIndex)
      ).toEqual([0]);
      expect(
        activeSplitter.connections.filter((c) => c.target === ch4Gain).map((c) => c.outputIndex)
      ).toEqual([1]);

      // Cambiar CH1 a Entrada física 1 sin tocar CH2..CH4
      await engine.setChannelAudioInput(0, 'audiobox-go-usb', 1);
      expect(
        activeSplitter.connections.filter((c) => c.target === ch1Gain).map((c) => c.outputIndex)
      ).toEqual([0]);
      expect(
        activeSplitter.connections.filter((c) => c.target === ch2Gain).map((c) => c.outputIndex)
      ).toEqual([1]);

      // Volver a seleccionar Entrada física 2 en CH1
      await engine.setChannelAudioInput(0, 'audiobox-go-usb', 2);
      expect(
        activeSplitter.connections.filter((c) => c.target === ch1Gain).map((c) => c.outputIndex)
      ).toEqual([1]);

      engine.dispose();
    }
  });

  it('reconoce estrictamente PreSonus AudioBox GO sin falsos positivos, genera nombres genéricos 1..N y persiste etiquetas editables desacopladas', async () => {
    const {
      CUSTOM_INPUT_LABELS_STORAGE_KEY,
      resolveAudioInputIdentity,
    } = await import('../../audio/AudioInterfaceRegistry');

    // Mock localStorage limpio para verificar persistencia entre instancias de AudioEngine
    const memStore = new Map<string, string>();
    const prevStorage = (globalThis as { localStorage?: Storage }).localStorage;
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: {
        getItem: (k: string) => memStore.get(k) ?? null,
        setItem: (k: string, v: string) => {
          memStore.set(k, String(v));
        },
        removeItem: (k: string) => {
          memStore.delete(k);
        },
        clear: () => {
          memStore.clear();
        },
        key: (i: number) => Array.from(memStore.keys())[i] ?? null,
        get length() {
          return memStore.size;
        },
      } as Storage,
    });

    try {
      // Negativos estrictos: otros modelos PreSonus o etiquetas vacías previas al permiso NUNCA coinciden con AudioBox GO
      for (const nonGoLabel of [
        'PreSonus AudioBox USB 96',
        'PreSonus AudioBox iTwo',
        'PreSonus Studio 24c',
        'PreSonus Revelator',
        '',
      ]) {
        const res = resolveAudioInputIdentity({
          deviceId: 'other-dev',
          rawLabel: nonGoLabel,
          channelCount: 4,
        });
        expect(res.profileId).toBeNull();
        expect(res.confidence).toBe('generic');
      }

      // Dispositivo desconocido multicanal -> "1 <Nombre> - Entrada 1" .. "4 <Nombre> - Entrada 4"
      const unknown4ch = resolveAudioInputIdentity({
        deviceId: 'scarlett-4i4',
        rawLabel: 'Focusrite Scarlett 4i4 USB',
        channelCount: 4,
      });
      expect(unknown4ch.profileId).toBeNull();
      expect(unknown4ch.physicalInputs.map((p) => p.label)).toEqual([
        '1 Focusrite Scarlett 4i4 USB - Entrada 1',
        '2 Focusrite Scarlett 4i4 USB - Entrada 2',
        '3 Focusrite Scarlett 4i4 USB - Entrada 3',
        '4 Focusrite Scarlett 4i4 USB - Entrada 4',
      ]);

      // Etiquetas antes del permiso (rawLabel vacío)
      const prePerm = resolveAudioInputIdentity({
        deviceId: 'opaque-id-1',
        rawLabel: '',
        channelCount: 2,
      });
      expect(prePerm.profileId).toBeNull();
      expect(prePerm.physicalInputs[0].label).toBe('1 Dispositivo de audio - Entrada 1');
      expect(prePerm.physicalInputs[1].label).toBe('2 Dispositivo de audio - Entrada 2');

      const harness = createAudioRoutingMockHarness();
      const multiDev: MediaDevicesLike = {
        enumerateDevices: vi.fn(async (): Promise<MediaDeviceInfo[]> => [
          {
            deviceId: 'audiobox-go-usb',
            groupId: 'g-go',
            kind: 'audioinput' as const,
            label: 'PreSonus AudioBox GO',
            toJSON: () => ({}),
          },
          {
            deviceId: 'other-presonus',
            groupId: 'g-96',
            kind: 'audioinput' as const,
            label: 'PreSonus AudioBox USB 96',
            toJSON: () => ({}),
          },
        ]),
        getUserMedia: harness.mediaDevices.getUserMedia,
      };

      const engine1 = new AudioEngine(undefined, {
        machineId: 'teac-144',
        createAudioContext: harness.createAudioContext,
        createWorkletNode: harness.createWorkletNode,
        mediaDevices: multiDev,
      });
      await engine1.refreshAudioInputDevices();

      const list1 = engine1.listAudioInputDevices();
      const goInfo = list1.find((d) => d.deviceId === 'audiobox-go-usb')!;
      const usb96Info = list1.find((d) => d.deviceId === 'other-presonus')!;
      expect(goInfo.profileId).toBe('presonus-audiobox-go');
      expect(usb96Info.profileId).toBeNull();
      expect(usb96Info.physicalInputs?.map((p) => p.label)).toEqual([
        '1 PreSonus AudioBox USB 96 - Entrada 1',
        '2 PreSonus AudioBox USB 96 - Entrada 2',
      ]);

      // Personalizar etiqueta de Entrada 2 en AudioBox GO sin alterar el índice técnico real (inputChannel=2, webAudioChannelIndex=1)
      engine1.setDeviceInputCustomLabel(goInfo.deviceSignature!, 2, 'Bajo DI (Entrada 2)');
      expect(memStore.get(CUSTOM_INPUT_LABELS_STORAGE_KEY)).toContain('Bajo DI (Entrada 2)');
      engine1.dispose();

      // Nueva instancia de AudioEngine carga automáticamente la etiqueta personalizada desde localStorage
      const engine2 = new AudioEngine(undefined, {
        machineId: 'teac-144',
        createAudioContext: harness.createAudioContext,
        createWorkletNode: harness.createWorkletNode,
        mediaDevices: multiDev,
      });
      await engine2.refreshAudioInputDevices();
      const goReloaded = engine2.listAudioInputDevices().find((d) => d.deviceId === 'audiobox-go-usb')!;
      expect(goReloaded.physicalInputs?.[1]).toMatchObject({
        inputChannel: 2,
        webAudioChannelIndex: 1,
        label: 'Bajo DI (Entrada 2)',
        defaultLabel: '2 AudioBox GO - Line',
        customLabel: 'Bajo DI (Entrada 2)',
      });

      // Reset restaura los nombres detectados del perfil sin afectar el ruteo
      engine2.resetDeviceInputCustomLabels(goReloaded.deviceSignature);
      const goReset = engine2.listAudioInputDevices().find((d) => d.deviceId === 'audiobox-go-usb')!;
      expect(goReset.physicalInputs?.[1].label).toBe('2 AudioBox GO - Line');
      engine2.dispose();
    } finally {
      Object.defineProperty(globalThis, 'localStorage', {
        configurable: true,
        value: prevStorage,
      });
    }
  });
});

