import { describe, expect, it, vi } from 'vitest';
import { AudioEngine, MediaDevicesLike } from '../../engine/AudioEngine';
import { WorkletOutboundMessage, WorkletProcessorCore } from '../../engine/WorkletProcessorCore';

interface MockTrackRecord {
  deviceId: string;
  label: string;
  channelCount: number;
  readyState: 'live' | 'ended';
  stop: ReturnType<typeof vi.fn>;
  getSettings: () => MediaTrackSettings;
  addEventListener: ReturnType<typeof vi.fn>;
  removeEventListener: ReturnType<typeof vi.fn>;
}

function createSelectiveInputHarness(opts?: { failingDeviceIds?: string[] }) {
  const deviceRate = 48000;
  let workletCore: WorkletProcessorCore | null = null;
  const failingIds = new Set(opts?.failingDeviceIds ?? []);

  const gainNodes: Array<{
    id: number;
    gain: { value: number; setValueAtTime: ReturnType<typeof vi.fn> };
    connect: ReturnType<typeof vi.fn>;
    disconnect: ReturnType<typeof vi.fn>;
  }> = [];
  const analyserNodes: Array<{
    id: number;
    fftSize: number;
    smoothingTimeConstant: number;
    connect: ReturnType<typeof vi.fn>;
    disconnect: ReturnType<typeof vi.fn>;
    getFloatTimeDomainData: ReturnType<typeof vi.fn>;
  }> = [];
  const mergerNodes: Array<{
    id: number;
    channelInterpretation: string;
    connect: ReturnType<typeof vi.fn>;
    disconnect: ReturnType<typeof vi.fn>;
  }> = [];
  const sourceNodes: Array<{
    id: number;
    channelCount: number;
    connect: ReturnType<typeof vi.fn>;
    disconnect: ReturnType<typeof vi.fn>;
  }> = [];
  const splitterNodes: Array<{
    id: number;
    numberOfOutputs: number;
    channelInterpretation: string;
    connections: Array<{ target: unknown; outputIndex: number; inputIndex: number }>;
    connect: ReturnType<typeof vi.fn>;
    disconnect: ReturnType<typeof vi.fn>;
  }> = [];
  const createdTracks: MockTrackRecord[] = [];

  const mockBasicNode = () => ({
    connect: vi.fn(),
    disconnect: vi.fn(),
  });

  const fakeCtx = {
    sampleRate: deviceRate,
    state: 'running' as AudioContextState,
    currentTime: 0,
    destination: mockBasicNode(),
    audioWorklet: {
      addModule: vi.fn(async () => {}),
    },
    resume: vi.fn(async () => {}),
    close: vi.fn(async () => {}),
    createChannelMerger: vi.fn(() => {
      const m = {
        id: mergerNodes.length,
        channelInterpretation: 'discrete',
        connect: vi.fn(),
        disconnect: vi.fn(),
      };
      mergerNodes.push(m);
      return m;
    }),
    createGain: vi.fn(() => {
      const g = {
        id: gainNodes.length,
        gain: { value: 1, setValueAtTime: vi.fn() },
        connect: vi.fn(),
        disconnect: vi.fn(),
      };
      gainNodes.push(g);
      return g;
    }),
    createAnalyser: vi.fn(() => {
      const a = {
        id: analyserNodes.length,
        fftSize: 256,
        smoothingTimeConstant: 0.25,
        connect: vi.fn(),
        disconnect: vi.fn(),
        getFloatTimeDomainData: vi.fn(),
      };
      analyserNodes.push(a);
      return a;
    }),
    createChannelSplitter: vi.fn((numOutputs = 2) => {
      const s = {
        id: splitterNodes.length,
        numberOfOutputs: numOutputs,
        channelInterpretation: 'discrete',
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
    createMediaStreamSource: vi.fn(() => {
      const src = {
        id: sourceNodes.length,
        channelCount: 2,
        connect: vi.fn(),
        disconnect: vi.fn(),
      };
      sourceNodes.push(src);
      return src;
    }),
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
        deviceId: 'dev-a',
        groupId: 'grp-a',
        kind: 'audioinput' as const,
        label: 'Focusrite Scarlett 2i2 USB (2-In)',
        toJSON: () => ({}),
      },
      {
        deviceId: 'dev-b',
        groupId: 'grp-b',
        kind: 'audioinput' as const,
        label: 'MOTU M4 USB (4-In)',
        toJSON: () => ({}),
      },
      {
        deviceId: 'dev-c',
        groupId: 'grp-c',
        kind: 'audioinput' as const,
        label: 'PreSonus AudioBox GO (2-In)',
        toJSON: () => ({}),
      },
    ]),
    getUserMedia: vi.fn(async (constraints?: MediaStreamConstraints) => {
      const audioC = constraints?.audio as MediaTrackConstraints | undefined;
      const devIdObj = audioC?.deviceId;
      const requestedId =
        typeof devIdObj === 'object' && devIdObj !== null && 'exact' in devIdObj
          ? String((devIdObj as { exact: string }).exact)
          : typeof devIdObj === 'object' && devIdObj !== null && 'ideal' in devIdObj
            ? String((devIdObj as { ideal: string }).ideal)
            : 'dev-a';
      if (failingIds.has(requestedId)) {
        const err = new Error(`Device unavailable: ${requestedId}`);
        (err as Error & { name: string }).name = 'NotFoundError';
        throw err;
      }
      const chCount = requestedId === 'dev-b' ? 4 : 2;
      const trackRecord: MockTrackRecord = {
        deviceId: requestedId,
        label:
          requestedId === 'dev-b'
            ? 'MOTU M4 USB (4-In)'
            : requestedId === 'dev-c'
              ? 'PreSonus AudioBox GO (2-In)'
              : 'Focusrite Scarlett 2i2 USB (2-In)',
        channelCount: chCount,
        readyState: 'live',
        stop: vi.fn(() => {
          trackRecord.readyState = 'ended';
        }),
        getSettings: () => ({ channelCount: chCount, deviceId: requestedId }),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      };
      createdTracks.push(trackRecord);
      return {
        id: `stream-${requestedId}-${createdTracks.length}`,
        getAudioTracks: () => [trackRecord as unknown as MediaStreamTrack],
        getTracks: () => [trackRecord as unknown as MediaStreamTrack],
      } as unknown as MediaStream;
    }),
  };

  return {
    createAudioContext: () => fakeCtx as unknown as AudioContext,
    createWorkletNode,
    mediaDevices,
    gainNodes,
    analyserNodes,
    mergerNodes,
    sourceNodes,
    splitterNodes,
    createdTracks,
    failingIds,
  };
}

describe('Selective Input Resource Lifecycle (Optimization 09)', () => {
  it('avoids eager allocation of all 6 input slots, analysers, merger, testSynthGain, and streams on tape-only startup, allocating only active slots', async () => {
    const harness = createSelectiveInputHarness();
    const engine = new AudioEngine(undefined, {
      machineId: 'tascam-246', // 6-channel model
      createAudioContext: harness.createAudioContext,
      createWorkletNode: harness.createWorkletNode,
      workletModuleUrl: '/mock/tascam244Worklet.js',
      mediaDevices: harness.mediaDevices,
    });

    await engine.ensureAudioContext();

    // Tape-only default startup allocates 0 input slot gains, 0 analysers, 0 merger, 0 testSynthGain, 0 MediaStreams
    let stats = engine.getInputResourceAllocationStats();
    expect(stats.allocatedSlotGains).toBe(0);
    expect(stats.allocatedSlotAnalysers).toBe(0);
    expect(stats.hasInputMerger).toBe(false);
    expect(stats.hasTestSynthGain).toBe(false);
    expect(stats.hasProbeSinkGain).toBe(false);
    expect(stats.activeDeviceStreamIds).toEqual([]);
    expect(harness.gainNodes).toHaveLength(0);
    expect(harness.analyserNodes).toHaveLength(0);
    expect(harness.mergerNodes).toHaveLength(0);

    // Enable CH 1 only -> allocates strictly 1 slot GainNode + 1 AnalyserNode + 1 inputMerger (not 6 slots!)
    await engine.refreshAudioInputDevices();
    await engine.setChannelAudioInput(0, 'dev-a', 1);
    const snap1 = engine.getSnapshot();
    engine.updateChannel(0, { ...snap1.session.mixer.channels[0], inputSelect: 'mic-line' });

    stats = engine.getInputResourceAllocationStats();
    expect(stats.allocatedSlotGains).toBe(1);
    expect(stats.allocatedSlotAnalysers).toBe(1);
    expect(stats.activeSlotIndices).toEqual([0]);
    expect(stats.hasInputMerger).toBe(true);
    expect(stats.hasTestSynthGain).toBe(false);
    expect(stats.activeDeviceStreamIds).toEqual(['dev-a']);
    for (let i = 1; i < 6; i++) {
      expect(engine.getSlotInputGainNode(i)).toBeNull();
    }
    expect(engine.getTestSynthGainNode()).toBeNull();

    engine.dispose();
  });

  it('reuses existing slot nodes and open device stream without disconnecting unaffected channels', async () => {
    const harness = createSelectiveInputHarness();
    const engine = new AudioEngine(undefined, {
      machineId: 'tascam-244',
      createAudioContext: harness.createAudioContext,
      createWorkletNode: harness.createWorkletNode,
      workletModuleUrl: '/mock/tascam244Worklet.js',
      mediaDevices: harness.mediaDevices,
    });

    await engine.refreshAudioInputDevices();
    await engine.setChannelAudioInput(0, 'dev-a', 1);
    const ch1GainBefore = engine.getSlotInputGainNode(0) as unknown as {
      disconnect: ReturnType<typeof vi.fn>;
    };
    const ch1AnalyserBefore = harness.analyserNodes[0];
    expect(ch1GainBefore).not.toBeNull();
    expect(harness.mediaDevices.getUserMedia).toHaveBeenCalledTimes(1);

    // Add CH 2 on the exact same device 'dev-a' -> reuses the open stream and keeps CH 1 Gain/Analyser intact
    await engine.setChannelAudioInput(1, 'dev-a', 2);
    expect(harness.mediaDevices.getUserMedia).toHaveBeenCalledTimes(1);
    expect(engine.getSlotInputGainNode(0)).toBe(ch1GainBefore);
    expect(harness.analyserNodes).toHaveLength(2);
    expect(harness.analyserNodes[0]).toBe(ch1AnalyserBefore);
    expect(ch1GainBefore.disconnect).not.toHaveBeenCalled();

    const stats = engine.getInputResourceAllocationStats();
    expect(stats.allocatedSlotGains).toBe(2);
    expect(stats.allocatedSlotAnalysers).toBe(2);
    expect(stats.activeSlotIndices).toEqual([0, 1]);

    engine.dispose();
  });

  it('disconnects nodes and stops MediaStreamTracks definitively when inputs are deactivated or switched away', async () => {
    const harness = createSelectiveInputHarness();
    const engine = new AudioEngine(undefined, {
      machineId: 'tascam-244',
      createAudioContext: harness.createAudioContext,
      createWorkletNode: harness.createWorkletNode,
      workletModuleUrl: '/mock/tascam244Worklet.js',
      mediaDevices: harness.mediaDevices,
    });

    await engine.refreshAudioInputDevices();
    await engine.setChannelAudioInput(0, 'dev-a', 1);
    await engine.setChannelAudioInput(1, 'dev-b', 3);

    const trackA = harness.createdTracks.find((t) => t.deviceId === 'dev-a')!;
    const trackB = harness.createdTracks.find((t) => t.deviceId === 'dev-b')!;
    const ch2Gain = engine.getSlotInputGainNode(1) as unknown as {
      disconnect: ReturnType<typeof vi.fn>;
    };
    expect(trackA.stop).not.toHaveBeenCalled();
    expect(trackB.stop).not.toHaveBeenCalled();

    // Switch CH 2 from 'dev-b' to 'dev-c' -> 'dev-b' becomes unused and its MediaStreamTrack MUST be stopped
    await engine.setChannelAudioInput(1, 'dev-c', 2);
    expect(trackB.stop).toHaveBeenCalled();
    expect(trackB.readyState).toBe('ended');
    expect(trackA.stop).not.toHaveBeenCalled();
    expect(trackA.readyState).toBe('live');
    expect(engine.getInputResourceAllocationStats().activeDeviceStreamIds).toEqual(['dev-a', 'dev-c']);

    // Turn CH 2 inputSelect to 'off' -> slot 1 GainNode & AnalyserNode are disconnected & released AND 'dev-c' track stops
    const trackC = harness.createdTracks.find((t) => t.deviceId === 'dev-c')!;
    const snap = engine.getSnapshot();
    engine.updateChannel(1, { ...snap.session.mixer.channels[1], inputSelect: 'off', monitorEnabled: false });

    expect(ch2Gain.disconnect).toHaveBeenCalled();
    expect(engine.getSlotInputGainNode(1)).toBeNull();
    expect(trackC.stop).toHaveBeenCalled();
    expect(trackC.readyState).toBe('ended');
    expect(trackA.stop).not.toHaveBeenCalled();
    expect(engine.getInputResourceAllocationStats().activeSlotIndices).toEqual([0]);
    expect(engine.getInputResourceAllocationStats().activeDeviceStreamIds).toEqual(['dev-a']);

    // Turn CH 1 to 'off' as well -> slot 0, inputMerger, and 'dev-a' all release cleanly
    engine.updateChannel(0, { ...engine.getSnapshot().session.mixer.channels[0], inputSelect: 'off', monitorEnabled: false });
    expect(trackA.stop).toHaveBeenCalled();
    expect(trackA.readyState).toBe('ended');
    const finalStats = engine.getInputResourceAllocationStats();
    expect(finalStats.allocatedSlotGains).toBe(0);
    expect(finalStats.allocatedSlotAnalysers).toBe(0);
    expect(finalStats.hasInputMerger).toBe(false);
    expect(finalStats.activeDeviceStreamIds).toEqual([]);
    expect(finalStats.activeTrackCount).toBe(0);

    engine.dispose();
  });

  it('preserves input selections, assignments, levels, and settings across machine switches while releasing out-of-range slots', async () => {
    const harness = createSelectiveInputHarness();
    const engine = new AudioEngine(undefined, {
      machineId: 'tascam-246', // 6 channels
      createAudioContext: harness.createAudioContext,
      createWorkletNode: harness.createWorkletNode,
      workletModuleUrl: '/mock/tascam244Worklet.js',
      mediaDevices: harness.mediaDevices,
    });

    await engine.refreshAudioInputDevices();
    await engine.setChannelAudioInput(0, 'dev-a', 2);
    await engine.setChannelAudioInput(5, 'dev-b', 4);
    const snap246 = engine.getSnapshot();
    engine.updateChannel(0, {
      ...snap246.session.mixer.channels[0],
      inputSelect: 'mic-line',
      trimDb: 6,
      fader: 0.72,
    });
    engine.updateChannel(5, {
      ...engine.getSnapshot().session.mixer.channels[5],
      inputSelect: 'mic-line',
      trimDb: 9,
      fader: 0.81,
    });
    expect(engine.getSlotInputGainNode(0)).not.toBeNull();
    expect(engine.getSlotInputGainNode(5)).not.toBeNull();

    // Switch to Fostex X-15 (2 mixer channels) -> only CH 1..2 can exist; slots 2..5 released cleanly
    const toX15 = engine.selectMachine('fostex-x15', { preserveWorkspace: true });
    expect(toX15.ok).toBe(true);
    await engine.setChannelAudioInput(0, 'dev-a', 1);
    expect(engine.getInputResourceAllocationStats().activeSlotIndices).toEqual([0]);
    for (let i = 2; i < 6; i++) {
      expect(engine.getSlotInputGainNode(i)).toBeNull();
    }

    // Switch back to Tascam 246 -> selected devices, physical inputs, trimDb, fader, and active slot allocations match
    const to246 = engine.selectMachine('tascam-246', { preserveWorkspace: true });
    expect(to246.ok).toBe(true);
    const restored = engine.getSnapshot().session.mixer;
    expect(restored.channels[0].audioInputDeviceId).toBe('dev-a');
    expect(restored.channels[0].audioInputChannel).toBe(2);
    expect(restored.channels[0].trimDb).toBe(6);
    expect(restored.channels[0].fader).toBeCloseTo(0.72, 4);
    expect(restored.channels[5].audioInputDeviceId).toBe('dev-b');
    expect(restored.channels[5].audioInputChannel).toBe(4);
    expect(restored.channels[5].trimDb).toBe(9);
    expect(restored.channels[5].fader).toBeCloseTo(0.81, 4);
    expect(engine.getSlotInputGainNode(0)).not.toBeNull();
    expect(engine.getSlotInputGainNode(5)).not.toBeNull();
    expect(engine.getSlotInputGainNode(2)).toBeNull();

    engine.dispose();
  });

  it('never interrupts an active recording or monitored stream when switching/removing another channel device, disconnecting safely, or recovering from a failed device switch', async () => {
    const harness = createSelectiveInputHarness({ failingDeviceIds: ['missing-dev'] });
    const engine = new AudioEngine(undefined, {
      machineId: 'tascam-244',
      createAudioContext: harness.createAudioContext,
      createWorkletNode: harness.createWorkletNode,
      workletModuleUrl: '/mock/tascam244Worklet.js',
      mediaDevices: harness.mediaDevices,
    });

    await engine.refreshAudioInputDevices();
    await engine.setChannelAudioInput(0, 'dev-a', 1);
    await engine.setChannelAudioInput(1, 'dev-b', 2);

    // Arm CH 1 and start active monitoring + recording
    const s1 = engine.getSnapshot();
    engine.updateChannel(0, {
      ...s1.session.mixer.channels[0],
      inputSelect: 'mic-line',
      monitorEnabled: true,
      monitorSource: 'input',
      recArmed: true,
      busLAssign: 1,
      fader: 0.75,
    });
    engine.setMasterFader(0.75);
    const recRes = await engine.startOrPunchInRecord(true);
    expect(recRes.ok).toBe(true);
    expect(engine.getSnapshot().session.transport.state).toBe('RECORD');

    const ch1Gain = engine.getSlotInputGainNode(0) as unknown as {
      disconnect: ReturnType<typeof vi.fn>;
    };
    const trackA = harness.createdTracks.find((t) => t.deviceId === 'dev-a')!;
    const trackB = harness.createdTracks.find((t) => t.deviceId === 'dev-b')!;
    const sourceA = harness.sourceNodes[0];
    const splitterA = harness.splitterNodes[0];
    sourceA.disconnect.mockClear();
    splitterA.disconnect.mockClear();
    ch1Gain.disconnect.mockClear();

    // 1. Switching CH 2 from 'dev-b' to 'dev-c' during active recording on CH 1 frees 'dev-b' without touching 'dev-a'
    await engine.setChannelAudioInput(1, 'dev-c', 1);
    expect(trackB.stop).toHaveBeenCalled();
    expect(trackB.readyState).toBe('ended');
    expect(trackA.stop).not.toHaveBeenCalled();
    expect(sourceA.disconnect).not.toHaveBeenCalled();
    expect(splitterA.disconnect).not.toHaveBeenCalled();
    expect(ch1Gain.disconnect).not.toHaveBeenCalled();

    // 2. Attempting non-forced disconnect on actively recorded/monitored 'dev-a' skips 'dev-a' cleanly
    const disconnectResult = engine.disconnectAudioInputDevice('dev-a');
    expect(disconnectResult.ok).toBe(false);
    expect(disconnectResult.skippedActiveDeviceIds).toEqual(['dev-a']);
    expect(trackA.stop).not.toHaveBeenCalled();
    expect(engine.getSlotInputGainNode(0)).toBe(ch1Gain);

    // 3. Attempting to switch actively recording CH 1 to a failing device preserves previous active capture on 'dev-a'
    const failedSwitch = await engine.setChannelAudioInput(0, 'missing-dev', 1);
    expect(failedSwitch.ok).toBe(false);
    expect(trackA.stop).not.toHaveBeenCalled();
    expect(engine.getSnapshot().session.mixer.channels[0].audioInputDeviceId).toBe('dev-a');
    expect(engine.getSlotInputGainNode(0)).toBe(ch1Gain);

    engine.stop();
    engine.dispose();
  });
});
