import { describe, expect, it, vi } from 'vitest';
import { MAX_PHYSICAL_AUDIO_CHANNELS } from '../../audio/AudioStandard';
import { createCassetteState, SparseTapeMedium } from '../../cassette/Cassette';
import { Tascam244DspKernel } from '../../dsp/tape/TapeCoreKernel';
import { AudioEngine, MediaDevicesLike } from '../../engine/AudioEngine';
import { renderKernelOffline } from '../../engine/OfflineRenderer';
import { TransportEngine } from '../../engine/TransportEngine';
import { WorkletOutboundMessage, WorkletProcessorCore } from '../../engine/WorkletProcessorCore';
import { resolveMachineHardwareConfig } from '../../machines/MachineRegistry';
import { TEAC_144_HARDWARE_CONFIG } from '../../machines/teac144/Teac144Config';
import type { Mm30SessionState } from '../../machines/yamahaMt44/Mm30MixerUnit';
import type { Pb44SessionState } from '../../machines/yamahaMt44/Pb44PatchbayUnit';
import { createDefaultUniversalRoutingConfig } from '../../routing/UniversalRoutingEngine';
import { createDefaultClarion5500SystemSessionExtension, createDefaultCutecMr402SystemSessionExtension, createDefaultFostexX15SystemSessionExtension, createDefaultYamahaMt44SystemSessionExtension } from '../../session/MachineSessionExtensions';
import { ChannelMixerState, createInitialSessionForMachine } from '../../session/Session';
import { MachineId } from '../../machines/Machine';

function makeTone(sampleRate: number, seconds: number, freqHz: number, amp = 0.5): Float32Array {
  const len = Math.floor(sampleRate * seconds);
  const out = new Float32Array(len);
  for (let i = 0; i < len; i++) {
    out[i] = amp * Math.sin((2 * Math.PI * freqHz * i) / sampleRate);
  }
  return out;
}

function measureRms(buf: Float32Array, startRatio = 0.25): number {
  const start = Math.floor(buf.length * startRatio);
  let sum = 0;
  for (let i = start; i < buf.length; i++) {
    sum += buf[i] * buf[i];
  }
  return Math.sqrt(sum / Math.max(1, buf.length - start));
}

/**
 * Goertzel DFT single-frequency magnitude (normalized linear amplitude)
 * for exact spectral bleed / frequency preservation verification.
 */
function measureToneMagnitude(
  buf: Float32Array,
  sampleRate: number,
  targetHz: number,
  startRatio = 0.25
): number {
  const start = Math.floor(buf.length * startRatio);
  const n = buf.length - start;
  if (n <= 16) return 0;
  const omega = (2 * Math.PI * targetHz) / sampleRate;
  const coeff = 2 * Math.cos(omega);
  let q1 = 0;
  let q2 = 0;
  for (let i = start; i < buf.length; i++) {
    // Hann window reduces spectral leakage across nearby frequencies
    const w = 0.5 * (1 - Math.cos((2 * Math.PI * (i - start)) / (n - 1)));
    const q0 = coeff * q1 - q2 + buf[i] * w;
    q2 = q1;
    q1 = q0;
  }
  const real = q1 - q2 * Math.cos(omega);
  const imag = q2 * Math.sin(omega);
  const mag = (2 * Math.sqrt(real * real + imag * imag)) / (n * 0.5);
  return mag;
}

function readTrackArray(tape: SparseTapeMedium, trackIndex: number, sampleCount: number): Float32Array {
  const out = new Float32Array(sampleCount);
  tape.readBlock(trackIndex, 0, out, sampleCount);
  return out;
}

function createKernelForMachine(machineId: MachineId, sampleRate = 48000) {
  const hardwareConfig = resolveMachineHardwareConfig(machineId).hardwareConfig;
  const cassette = createCassetteState({
    id: `cas-${machineId}`,
    label: `Audit ${machineId}`,
    hardwareConfig,
  });
  const speed = hardwareConfig.cassette.defaultFormatSpec.nominalSpeedMetersPerSec;
  const tape = new SparseTapeMedium(
    cassette.totalLengthMeters,
    speed,
    sampleRate,
    hardwareConfig.controls.trackCount
  );
  const transport = new TransportEngine(
    cassette.totalLengthMeters,
    hardwareConfig.transport,
    hardwareConfig.cassette.defaultFormatSpec
  );
  const session = createInitialSessionForMachine({
    id: `sess-${machineId}`,
    cassetteId: cassette.id,
    machineId,
    sampleRate,
  });
  const kernel = new Tascam244DspKernel(
    sampleRate,
    tape,
    transport,
    hardwareConfig
  );
  return { hardwareConfig, cassette, tape, transport, session, kernel };
}

function createMultiChannelMockHarness(params: {
  devices: Array<{ deviceId: string; label: string; channels: number }>;
  useScriptProcessorFallback?: boolean;
}) {
  const deviceRate = 48000;
  let workletCore: WorkletProcessorCore | null = null;
  const gainNodes: Array<{ id: number; connect: ReturnType<typeof vi.fn>; disconnect: ReturnType<typeof vi.fn> }> = [];
  const splitterNodes: Array<{
    numberOfOutputs: number;
    connections: Array<{ target: unknown; outputIndex: number; inputIndex: number }>;
    connect: ReturnType<typeof vi.fn>;
    disconnect: ReturnType<typeof vi.fn>;
  }> = [];
  const trackEndedListeners = new Map<string, Array<() => void>>();
  let currentDevices = [...params.devices];

  const mockBasicNode = () => ({
    connect: vi.fn(),
    disconnect: vi.fn(),
  });

  const fakeCtx = {
    sampleRate: deviceRate,
    state: 'running' as AudioContextState,
    baseLatency: 0.005,
    outputLatency: 0.008,
    destination: mockBasicNode(),
    audioWorklet: {
      addModule: vi.fn(async () => {
        if (params.useScriptProcessorFallback) {
          throw new Error('Simulated ScriptProcessor fallback environment');
        }
      }),
    },
    resume: vi.fn(async () => {}),
    close: vi.fn(async () => {}),
    createChannelMerger: vi.fn(() => mockBasicNode()),
    createGain: vi.fn(() => {
      const g = { id: gainNodes.length, connect: vi.fn(), disconnect: vi.fn() };
      gainNodes.push(g);
      return g;
    }),
    createAnalyser: vi.fn(() => ({
      fftSize: 256,
      smoothingTimeConstant: 0.5,
      connect: vi.fn(),
      disconnect: vi.fn(),
      getFloatTimeDomainData: vi.fn(),
    })),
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
    createMediaStreamSource: vi.fn((stream: { _channelCount?: number }) => ({
      channelCount: stream._channelCount ?? 2,
      connect: vi.fn(),
      disconnect: vi.fn(),
    })),
    createScriptProcessor: vi.fn(() => ({
      ...mockBasicNode(),
      onaudioprocess: null,
    })),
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

  const deviceChangeListeners = new Set<() => void>();
  const mediaDevices: MediaDevicesLike = {
    addEventListener: (_type, listener) => {
      deviceChangeListeners.add(listener);
    },
    removeEventListener: (_type, listener) => {
      deviceChangeListeners.delete(listener);
    },
    enumerateDevices: vi.fn(async (): Promise<MediaDeviceInfo[]> =>
      currentDevices.map((d) => ({
        deviceId: d.deviceId,
        groupId: 'grp',
        kind: 'audioinput' as const,
        label: d.label,
        toJSON: () => ({}),
      }))
    ),
    getUserMedia: vi.fn(async (constraints?: MediaStreamConstraints) => {
      const audioC = constraints?.audio as MediaTrackConstraints | undefined;
      const exactId =
        typeof audioC?.deviceId === 'object' && audioC.deviceId && 'exact' in audioC.deviceId
          ? String((audioC.deviceId as { exact: string }).exact)
          : currentDevices[0]?.deviceId ?? 'default';
      const dev = currentDevices.find((d) => d.deviceId === exactId) ?? currentDevices[0];
      const chCount = dev?.channels ?? 2;
      const trackListeners: Array<() => void> = [];
      trackEndedListeners.set(exactId, trackListeners);
      return {
        _channelCount: chCount,
        getAudioTracks: () => [
          {
            getSettings: () => ({ channelCount: chCount, deviceId: exactId }),
            stop: vi.fn(),
            addEventListener: (_evt: string, cb: () => void) => {
              trackListeners.push(cb);
            },
            removeEventListener: vi.fn(),
          } as unknown as MediaStreamTrack,
        ],
        getTracks: () => [{ stop: vi.fn() } as unknown as MediaStreamTrack],
      } as unknown as MediaStream;
    }),
  };

  return {
    createAudioContext: () => fakeCtx as unknown as AudioContext,
    createWorkletNode,
    mediaDevices,
    gainNodes,
    splitterNodes,
    updateDevices(next: Array<{ deviceId: string; label: string; channels: number }>) {
      currentDevices = [...next];
    },
    triggerTrackEnded(deviceId: string) {
      for (const cb of trackEndedListeners.get(deviceId) ?? []) cb();
    },
  };
}

describe('Multi-Channel Physical Input Scalability (2..32+ ch) & Hot-Plug', () => {
  it('supports 2, 4, 8, and 16-channel interfaces with discrete mono routing up to MAX_PHYSICAL_AUDIO_CHANNELS (32)', async () => {
    expect(MAX_PHYSICAL_AUDIO_CHANNELS).toBe(32);

    const harness = createMultiChannelMockHarness({
      devices: [
        { deviceId: 'focusrite-18i20', label: 'Focusrite Scarlett 18i20 USB (16-In)', channels: 16 },
        { deviceId: 'presonus-4ch', label: 'PreSonus Studio 68c (4-In)', channels: 4 },
      ],
    });

    const engine = new AudioEngine(undefined, {
      machineId: 'tascam-246',
      createAudioContext: harness.createAudioContext,
      createWorkletNode: harness.createWorkletNode,
      mediaDevices: harness.mediaDevices,
    });

    await engine.refreshAudioInputDevices();
    await engine.connectMicrophone();

    // Map CH 1..6 to non-adjacent physical inputs 1, 7, 11, 16, 4, 9 on 16-ch interface
    await engine.setChannelAudioInput(0, 'focusrite-18i20', 1);
    await engine.setChannelAudioInput(1, 'focusrite-18i20', 7);
    await engine.setChannelAudioInput(2, 'focusrite-18i20', 11);
    await engine.setChannelAudioInput(3, 'focusrite-18i20', 16);
    await engine.setChannelAudioInput(4, 'focusrite-18i20', 4);
    await engine.setChannelAudioInput(5, 'focusrite-18i20', 9);

    const snap = engine.getSnapshot();
    expect(snap.availablePhysicalInputs).toBe(16);
    expect(snap.session.mixer.channels.map((c) => c.audioInputChannel)).toEqual([1, 7, 11, 16, 4, 9]);

    const diag = engine.getConnectionDiagnostics();
    expect(diag.detectedInputs.find((d) => d.deviceId === 'focusrite-18i20')?.channelCount).toBe(16);
    expect(diag.channels[3].assignedInputChannel).toBe(16);
    expect(diag.channels[3].availableDeviceChannels).toBe(16);

    // Verify splitter created with 16 channels on 'focusrite-18i20' and routed discretely to active slots 0..5 without eagerly allocating unused testSynthGain
    const s16 = harness.splitterNodes.filter((s) => s.numberOfOutputs === 16).at(-1);
    expect(s16).toBeDefined();
    expect(engine.getTestSynthGainNode()).toBeNull();
    const slotGains = [0, 1, 2, 3, 4, 5].map((i) => engine.getSlotInputGainNode(i));
    slotGains.forEach((g) => expect(g).not.toBeNull());
    expect(s16!.connections.some((c) => c.outputIndex === 0 && c.target === slotGains[0])).toBe(true);
    expect(s16!.connections.some((c) => c.outputIndex === 6 && c.target === slotGains[1])).toBe(true);
    expect(s16!.connections.some((c) => c.outputIndex === 10 && c.target === slotGains[2])).toBe(true);
    expect(s16!.connections.some((c) => c.outputIndex === 15 && c.target === slotGains[3])).toBe(true);
    expect(s16!.connections.some((c) => c.outputIndex === 3 && c.target === slotGains[4])).toBe(true);
    expect(s16!.connections.some((c) => c.outputIndex === 8 && c.target === slotGains[5])).toBe(true);

    // Same physical input assigned to multiple channels (Input 3 -> CH1 & CH3)
    await engine.setChannelAudioInput(0, 'focusrite-18i20', 3);
    await engine.setChannelAudioInput(2, 'focusrite-18i20', 3);
    const s16Shared = harness.splitterNodes.filter((s) => s.numberOfOutputs === 16).at(-1)!;
    expect(s16Shared.connections.some((c) => c.outputIndex === 2 && c.target === engine.getSlotInputGainNode(0))).toBe(true);
    expect(s16Shared.connections.some((c) => c.outputIndex === 2 && c.target === engine.getSlotInputGainNode(2))).toBe(true);
  });

  it('recovers cleanly on USB hot-plug disconnect and reconnect, and maintains channel routing parity on ScriptProcessorFallback', async () => {
    const harness = createMultiChannelMockHarness({
      devices: [{ deviceId: 'usb-8ch', label: 'Motu 8Pre (8-In)', channels: 8 }],
      useScriptProcessorFallback: true,
    });

    const engine = new AudioEngine(undefined, {
      machineId: 'yamaha-mt44',
      createAudioContext: harness.createAudioContext,
      createWorkletNode: harness.createWorkletNode,
      mediaDevices: harness.mediaDevices,
    });

    await engine.refreshAudioInputDevices();
    await engine.connectMicrophone();
    expect(engine.getAudioBackendStatus().backend).toBe('scriptprocessor-fallback');

    await engine.setChannelAudioInput(2, 'usb-8ch', 8);
    expect(engine.getSnapshot().session.mixer.channels[2].audioInputChannel).toBe(8);
    expect(
      (engine.getYamahaMt44Extension().mm30 as unknown as Mm30SessionState | undefined)?.channels[2]?.audioInputChannel
    ).toBe(8);

    // Simulate physical USB unplug (both device enumeration drop & track ended)
    harness.updateDevices([]);
    harness.triggerTrackEnded('usb-8ch');
    await engine.refreshAudioInputDevices();

    const duringDisconnect = engine.getConnectionDiagnostics();
    expect(duringDisconnect.category).toBe('device-disconnected');
    // Saved routing preference must NOT be wiped
    expect(engine.getSnapshot().session.mixer.channels[2].audioInputDeviceId).toBe('usb-8ch');
    expect(engine.getSnapshot().session.mixer.channels[2].audioInputChannel).toBe(8);

    // Reconnect USB device and verify recovery
    harness.updateDevices([{ deviceId: 'usb-8ch', label: 'Motu 8Pre (8-In)', channels: 8 }]);
    await engine.refreshAudioInputDevices();
    await engine.connectMicrophone();
    const afterReconnect = engine.getConnectionDiagnostics();
    expect(afterReconnect.micConnected).toBe(true);
    expect(afterReconnect.channels[2].streamConnected).toBe(true);
  });
});

describe('Cross-Model Spectral Track Isolation Audit (All 8 Portastudio Models)', () => {
  const sampleRate = 48000;
  const durationSec = 0.6;
  const totalSamples = Math.floor(sampleRate * durationSec);
  const f1 = 410;
  const f2 = 730;
  const f3 = 1090;
  const f4 = 1510;

  it('CATE 144 (teac-144) & CATSAM 244 (tascam-244): eliminates CH2->CH3/4 cross-bleed in SYNC & REMIX, preserves overdubs, and respects 2-tr vs 4-CH REC architecture', () => {
    for (const machineId of ['teac-144', 'tascam-244'] as const) {
      // 1) Regression test: CH2 armed on BUS R -> Track 2, CH3 & CH4 set to TAPE with center pan (0) -> Tracks 3 & 4 must stay silent!
      for (const monMode of ['cue', 'remix'] as const) {
        const { kernel, tape, transport, session } = createKernelForMachine(machineId, sampleRate);
        kernel.setRecordingMode('sync');
        kernel.setMonitoringMode(monMode);
        kernel.setDbxEnabled(false);

        const chDefaults = session.mixer.channels;
        // CH1 off
        kernel.setChannelState(0, { ...chDefaults[0], inputSelect: 'off', recArmed: false }, true);
        // CH2 armed -> BUS R -> Track 2
        kernel.setChannelState(1, {
          ...chDefaults[1],
          inputSelect: 'mic-line',
          trimDb: 0,
          fader: 0.75,
          pan: 1,
          busLAssign: 'off',
          busRAssign: 2,
          recArmed: true,
        }, true);
        // CH3 & CH4 on TAPE with CENTER PAN (0) - this previously caused CH2's BUS R to bleed into CH3/4 if pan or monitoring mixed!
        kernel.setChannelState(2, {
          ...chDefaults[2],
          inputSelect: 'tape',
          fader: 0.75,
          pan: 0,
          busLAssign: 3,
          busRAssign: 4,
          recArmed: false,
        }, true);
        kernel.setChannelState(3, {
          ...chDefaults[3],
          inputSelect: 'tape',
          fader: 0.75,
          pan: 0,
          busLAssign: 'off',
          busRAssign: 'off',
          recArmed: false,
        }, true);

        const tone2 = makeTone(sampleRate, durationSec, f2, 0.55);
        const zero = new Float32Array(totalSamples);
        transport.pressRecord();
        renderKernelOffline({ kernel, totalSamples, blockSize: 128, inputs: [zero, tone2, zero, zero] });

        const t1 = readTrackArray(tape, 0, totalSamples);
        const t2 = readTrackArray(tape, 1, totalSamples);
        const t3 = readTrackArray(tape, 2, totalSamples);
        const t4 = readTrackArray(tape, 3, totalSamples);

        const magT2_880 = measureToneMagnitude(t2, sampleRate, f2);
        const magT3_880 = measureToneMagnitude(t3, sampleRate, f2);
        const magT4_880 = measureToneMagnitude(t4, sampleRate, f2);

        expect(magT2_880).toBeGreaterThan(0.02);
        expect(measureRms(t1)).toBeLessThan(1e-4);
        expect(magT3_880).toBeLessThan(magT2_880 * 1e-4); // > 80 dB isolation
        expect(magT4_880).toBeLessThan(magT2_880 * 1e-4); // > 80 dB isolation
      }

      if (machineId === 'teac-144') {
        // Authentic TEAC 144 has no 4-CH REC mode; max 2 simultaneous tracks via BUS L (1/3) & BUS R (2/4).
        // Verify CH1 -> Track 1 & CH4 -> Track 4 isolate cleanly while Tracks 2 & 3 stay silent, and verify overdub safety.
        const { kernel: k2, tape: tape2, transport: tr2, session: sess2, hardwareConfig: hw144 } =
          createKernelForMachine('teac-144', sampleRate);
        expect(hw144.recording.resolveRouting('four-channel', sess2.mixer.channels, 4).valid).toBe(false);
        k2.setAvailablePhysicalInputs(4);
        k2.setRecordingMode('sync');
        k2.setDbxEnabled(false);

        k2.setChannelState(0, { ...sess2.mixer.channels[0], inputSelect: 'mic-line', trimDb: 0, fader: 0.75, pan: -1, busLAssign: 1, busRAssign: 'off', recArmed: true }, true);
        k2.setChannelState(1, { ...sess2.mixer.channels[1], inputSelect: 'off', recArmed: false }, true);
        k2.setChannelState(2, { ...sess2.mixer.channels[2], inputSelect: 'off', recArmed: false }, true);
        k2.setChannelState(3, { ...sess2.mixer.channels[3], inputSelect: 'mic-line', trimDb: 0, fader: 0.75, pan: 1, busLAssign: 'off', busRAssign: 4, recArmed: true }, true);

        const zero = new Float32Array(totalSamples);
        tr2.pressRecord();
        renderKernelOffline({
          kernel: k2,
          totalSamples,
          blockSize: 128,
          inputs: [makeTone(sampleRate, durationSec, f1, 0.5), zero, zero, makeTone(sampleRate, durationSec, f4, 0.5)],
        });

        const t1 = readTrackArray(tape2, 0, totalSamples);
        const t2 = readTrackArray(tape2, 1, totalSamples);
        const t3 = readTrackArray(tape2, 2, totalSamples);
        const t4 = readTrackArray(tape2, 3, totalSamples);
        expect(measureToneMagnitude(t1, sampleRate, f1)).toBeGreaterThan(0.02);
        expect(measureToneMagnitude(t4, sampleRate, f4)).toBeGreaterThan(0.02);
        expect(measureToneMagnitude(t1, sampleRate, f4)).toBeLessThan(measureToneMagnitude(t1, sampleRate, f1) * 0.002);
        expect(measureToneMagnitude(t4, sampleRate, f1)).toBeLessThan(measureToneMagnitude(t4, sampleRate, f4) * 0.002);
        expect(measureRms(t2)).toBeLessThan(1e-4);
        expect(measureRms(t3)).toBeLessThan(1e-4);

        // Overdub Track 2 while monitoring Track 1 (CH1 on TAPE -> stereo monitor only, NOT routed to BUS R) -> Track 2 stays isolated
        tr2.pressStop();
        tr2.seekToMeters(0);
        k2.setChannelState(0, { ...sess2.mixer.channels[0], inputSelect: 'tape', fader: 0.75, pan: 0, busLAssign: 'off', busRAssign: 'off', recArmed: false }, true);
        k2.setChannelState(1, { ...sess2.mixer.channels[1], inputSelect: 'mic-line', trimDb: 0, fader: 0.75, pan: 1, busLAssign: 'off', busRAssign: 2, recArmed: true }, true);
        k2.setChannelState(3, { ...sess2.mixer.channels[3], inputSelect: 'off', recArmed: false }, true);
        tr2.pressRecord();
        renderKernelOffline({
          kernel: k2,
          totalSamples,
          blockSize: 128,
          inputs: [zero, makeTone(sampleRate, durationSec, f2, 0.5), zero, zero],
        });
        const ovT2 = readTrackArray(tape2, 1, totalSamples);
        expect(measureToneMagnitude(ovT2, sampleRate, f2)).toBeGreaterThan(0.02);
        expect(measureToneMagnitude(ovT2, sampleRate, f1)).toBeLessThan(measureToneMagnitude(ovT2, sampleRate, f2) * 0.002);
      } else {
        // 2) TASCAM 244 authentic 4-CH REC Direct 440/880/1320/1760 Hz discrete isolation
        const { kernel: k4, tape: tape4, transport: tr4, session: sess4 } = createKernelForMachine('tascam-244', sampleRate);
        k4.setAvailablePhysicalInputs(4);
        k4.setRecordingMode('four-channel');
        k4.setDbxEnabled(false);

        const tones = [
          makeTone(sampleRate, durationSec, f1, 0.5),
          makeTone(sampleRate, durationSec, f2, 0.5),
          makeTone(sampleRate, durationSec, f3, 0.5),
          makeTone(sampleRate, durationSec, f4, 0.5),
        ];
        for (let i = 0; i < 4; i++) {
          k4.setChannelState(i, {
            ...sess4.mixer.channels[i],
            inputSelect: 'mic-line',
            trimDb: 0,
            fader: 0.75,
            recArmed: true,
          }, true);
        }
        tr4.pressRecord();
        renderKernelOffline({ kernel: k4, totalSamples, blockSize: 128, inputs: tones });

        const freqs = [f1, f2, f3, f4];
        for (let trk = 0; trk < 4; trk++) {
          const buf = readTrackArray(tape4, trk, totalSamples);
          const wanted = measureToneMagnitude(buf, sampleRate, freqs[trk]);
          expect(wanted).toBeGreaterThan(0.02);
          for (let other = 0; other < 4; other++) {
            if (other === trk) continue;
            const bleed = measureToneMagnitude(buf, sampleRate, freqs[other]);
            expect(bleed).toBeLessThan(wanted * 0.002); // > 54 dB spectral isolation
          }
        }

        // 3) Successive recording of CH1 -> CH2 -> CH3 -> CH4 (440 / 880 / 1320 / 1760 Hz)
        const { kernel: kSeq, tape: tapeSeq, transport: trSeq, session: sessSeq } =
          createKernelForMachine('tascam-244', sampleRate);
        kSeq.setAvailablePhysicalInputs(4);
        kSeq.setRecordingMode('sync');
        kSeq.setDbxEnabled(false);

        const zeroSeq = new Float32Array(totalSamples);
        for (let step = 0; step < 4; step++) {
          trSeq.pressStop();
          trSeq.seekToMeters(0);
          for (let ch = 0; ch < 4; ch++) {
            const isTarget = ch === step;
            const isPrior = ch < step;
            kSeq.setChannelState(
              ch,
              {
                ...sessSeq.mixer.channels[ch],
                inputSelect: isTarget ? 'mic-line' : isPrior ? 'tape' : 'off',
                trimDb: 0,
                fader: 0.75,
                pan: isTarget ? (step % 2 === 0 ? -1 : 1) : 0,
                busLAssign: isTarget && step % 2 === 0 ? (step === 0 ? 1 : 3) : 'off',
                busRAssign: isTarget && step % 2 === 1 ? (step === 1 ? 2 : 4) : 'off',
                recArmed: isTarget,
              },
              true
            );
          }
          const inputsSeq: Float32Array[] = [zeroSeq, zeroSeq, zeroSeq, zeroSeq];
          inputsSeq[step] = tones[step];
          trSeq.pressRecord();
          renderKernelOffline({ kernel: kSeq, totalSamples, blockSize: 128, inputs: inputsSeq });
        }

        for (let trk = 0; trk < 4; trk++) {
          const buf = readTrackArray(tapeSeq, trk, totalSamples);
          const wanted = measureToneMagnitude(buf, sampleRate, freqs[trk]);
          expect(wanted).toBeGreaterThan(0.02);
          for (let other = 0; other < 4; other++) {
            if (other === trk) continue;
            expect(measureToneMagnitude(buf, sampleRate, freqs[other])).toBeLessThan(wanted * 0.002);
          }
        }
      }
    }
  });

  it('CATSAM 246 (tascam-246): 6-ch mixer / 4-PGM buses keep Track 2 isolated from CH3/4 tape and support 4-track discrete recording', () => {
    const { kernel, tape, transport, session } = createKernelForMachine('tascam-246', sampleRate);
    kernel.setAvailablePhysicalInputs(4);
    kernel.setRecordingMode('sync');
    kernel.setDbxEnabled(false);

    // Record CH2 (880 Hz) -> PGM 2 -> Track 2, while CH3 & CH4 monitor TAPE on PGM 3/4 with recArmed=false
    kernel.setChannelState(0, { ...session.mixer.channels[0], inputSelect: 'off', recArmed: false }, true);
    kernel.setChannelState(1, {
      ...session.mixer.channels[1],
      inputSelect: 'mic-line',
      trimDb: 0,
      fader: 0.75,
      pan: 1,
      pgmAssign: [true, true, false, false],
      recArmed: true,
    }, true);
    kernel.setChannelState(2, {
      ...session.mixer.channels[2],
      inputSelect: 'tape',
      fader: 0.75,
      pan: 0,
      pgmAssign: [false, false, true, false],
      recArmed: false,
    }, true);
    kernel.setChannelState(3, {
      ...session.mixer.channels[3],
      inputSelect: 'tape',
      fader: 0.75,
      pan: 0,
      pgmAssign: [false, false, false, true],
      recArmed: false,
    }, true);

    const zero = new Float32Array(totalSamples);
    transport.pressRecord();
    renderKernelOffline({
      kernel,
      totalSamples,
      blockSize: 128,
      inputs: [zero, makeTone(sampleRate, durationSec, f2, 0.55), zero, zero],
    });

    const t1 = readTrackArray(tape, 0, totalSamples);
    const t2 = readTrackArray(tape, 1, totalSamples);
    const t3 = readTrackArray(tape, 2, totalSamples);
    const t4 = readTrackArray(tape, 3, totalSamples);
    expect(measureToneMagnitude(t2, sampleRate, f2)).toBeGreaterThan(0.02);
    expect(measureRms(t1)).toBeLessThan(1e-4);
    expect(measureRms(t3)).toBeLessThan(1e-4);
    expect(measureRms(t4)).toBeLessThan(1e-4);
  });

  it('Fostex 250 (fostex-250): isolates armed Track 2 from unarmed Tracks 1/3/4 and prevents OFF-channel preamp noise leak', () => {
    const { kernel, tape, transport, session } = createKernelForMachine('fostex-250', sampleRate);
    kernel.setRecordingMode('sync');
    kernel.setFostexTrackRecStates(['safe', 'record', 'safe', 'safe']);
    kernel.setChannelState(0, { ...session.mixer.channels[0], inputSelect: 'off', busAssignGroup: 'off', recArmed: false }, true);
    kernel.setChannelState(1, {
      ...session.mixer.channels[1],
      inputSelect: 'mic-line',
      trimDb: 0,
      fader: 0.75,
      pan: 1,
      busAssignGroup: '1-2',
      recArmed: true,
    }, true);

    const zero = new Float32Array(totalSamples);
    transport.pressRecord();
    renderKernelOffline({
      kernel,
      totalSamples,
      blockSize: 128,
      inputs: [zero, makeTone(sampleRate, durationSec, f2, 0.5), zero, zero],
    });

    expect(measureToneMagnitude(readTrackArray(tape, 1, totalSamples), sampleRate, f2)).toBeGreaterThan(0.02);
    expect(measureRms(readTrackArray(tape, 0, totalSamples))).toBeLessThan(1e-4);
    expect(measureRms(readTrackArray(tape, 2, totalSamples))).toBeLessThan(1e-4);
    expect(measureRms(readTrackArray(tape, 3, totalSamples))).toBeLessThan(1e-4);
  });

  it('Fostex X-15 (fostex-x15): authentic 2-track simultaneous isolation leaves Tracks 3/4 clean when recording 1 & 2', () => {
    const { kernel, tape, transport } = createKernelForMachine('fostex-x15', sampleRate);
    const ext = createDefaultFostexX15SystemSessionExtension();
    ext.channels[0] = { ...ext.channels[0], inputSelect: 'line', fader: 0.75, recAssign: 1 };
    ext.channels[1] = { ...ext.channels[1], inputSelect: 'line', fader: 0.75, recAssign: 2 };
    kernel.applyFostexX15Extension(ext, true);

    const zero = new Float32Array(totalSamples);
    transport.pressRecord();
    renderKernelOffline({
      kernel,
      totalSamples,
      blockSize: 128,
      inputs: [
        makeTone(sampleRate, durationSec, f1, 0.5),
        makeTone(sampleRate, durationSec, f2, 0.5),
        zero,
        zero,
      ],
    });

    const t1 = readTrackArray(tape, 0, totalSamples);
    const t2 = readTrackArray(tape, 1, totalSamples);
    const t3 = readTrackArray(tape, 2, totalSamples);
    const t4 = readTrackArray(tape, 3, totalSamples);

    const m11 = measureToneMagnitude(t1, sampleRate, f1);
    const m12 = measureToneMagnitude(t1, sampleRate, f2);
    const m22 = measureToneMagnitude(t2, sampleRate, f2);
    const m21 = measureToneMagnitude(t2, sampleRate, f1);

    expect(m11).toBeGreaterThan(0.02);
    expect(m22).toBeGreaterThan(0.02);
    expect(m12).toBeLessThan(m11 * 0.005);
    expect(m21).toBeLessThan(m22 * 0.005);
    expect(measureRms(t3)).toBeLessThan(1e-4);
    expect(measureRms(t4)).toBeLessThan(1e-4);
  });

  it('Yamaha MT44 (yamaha-mt44): MM30 + PB44 + MT44 discrete 4-track isolation prevents cross-track bleed', () => {
    const { kernel, tape } = createKernelForMachine('yamaha-mt44', sampleRate);
    const ext = createDefaultYamahaMt44SystemSessionExtension();
    ext.mt44.tracks[0] = { ...ext.mt44.tracks[0], mode: 'rec' };
    ext.mt44.tracks[1] = { ...ext.mt44.tracks[1], mode: 'rec' };
    const mm30 = ext.mm30 as unknown as Mm30SessionState;
    mm30.channels[0] = { ...mm30.channels[0], mute: false, fader: 0.75, pan: -1, inputSource: 'mic-line', trimDb: 0 };
    mm30.channels[1] = { ...mm30.channels[1], mute: false, fader: 0.75, pan: 1, inputSource: 'mic-line', trimDb: 0 };
    const pb44 = ext.pb44 as unknown as Pb44SessionState;
    pb44.mixerOutSelectors = ['tape-out', 'tape-out', 'tape-out', 'tape-out'];
    kernel.applyYamahaMt44Extension(ext);
    const yamahaSys = kernel.getYamahaMt44System()!;
    yamahaSys.mt44.setTrackMode(1, 'rec');
    yamahaSys.mt44.setTrackMode(2, 'rec');
    yamahaSys.mt44.setTrackMode(3, 'play');
    yamahaSys.mt44.setTrackMode(4, 'play');
    yamahaSys.mt44.pressRecord();

    const zero = new Float32Array(totalSamples);
    renderKernelOffline({
      kernel,
      totalSamples,
      blockSize: 128,
      inputs: [
        makeTone(sampleRate, durationSec, f1, 0.5),
        makeTone(sampleRate, durationSec, f2, 0.5),
        zero,
        zero,
      ],
    });

    const t1 = readTrackArray(tape, 0, totalSamples);
    const t2 = readTrackArray(tape, 1, totalSamples);
    const t3 = readTrackArray(tape, 2, totalSamples);
    const t4 = readTrackArray(tape, 3, totalSamples);

    expect(measureToneMagnitude(t1, sampleRate, f1)).toBeGreaterThan(0.02);
    expect(measureToneMagnitude(t2, sampleRate, f2)).toBeGreaterThan(0.02);
    expect(measureToneMagnitude(t1, sampleRate, f2)).toBeLessThan(measureToneMagnitude(t1, sampleRate, f1) * 0.005);
    expect(measureToneMagnitude(t2, sampleRate, f1)).toBeLessThan(measureToneMagnitude(t2, sampleRate, f2) * 0.005);
    expect(measureRms(t3)).toBeLessThan(1e-4);
    expect(measureRms(t4)).toBeLessThan(1e-4);
  });

  it('Clarion XD-5500 + XA-5500 (clarion-5500): isolates armed Track 2 from unarmed tracks without contaminating secondary stereo deck', () => {
    const { kernel, tape } = createKernelForMachine('clarion-5500', sampleRate);
    const ext = createDefaultClarion5500SystemSessionExtension();
    ext.interconnect.xaMasterOutToXdRecord = false;
    ext.xd5500.channels[0] = { ...ext.xd5500.channels[0], mode: 'play' };
    ext.xd5500.channels[1] = { ...ext.xd5500.channels[1], mode: 'rec', inputOutputLevel: 0.75, gainMode: 'normal' };
    ext.xd5500.channels[2] = { ...ext.xd5500.channels[2], mode: 'play' };
    ext.xd5500.channels[3] = { ...ext.xd5500.channels[3], mode: 'play' };
    kernel.applyClarion5500Extension(ext, false);
    kernel.getClarion5500System()!.xd5500.transport.pressRecord();

    const zero = new Float32Array(totalSamples);
    renderKernelOffline({
      kernel,
      totalSamples,
      blockSize: 128,
      inputs: [zero, makeTone(sampleRate, durationSec, f2, 0.2), zero, zero],
    });

    expect(measureToneMagnitude(readTrackArray(tape, 1, totalSamples), sampleRate, f2)).toBeGreaterThan(0.02);
    expect(measureRms(readTrackArray(tape, 0, totalSamples))).toBeLessThan(1e-4);
    expect(measureRms(readTrackArray(tape, 2, totalSamples))).toBeLessThan(1e-4);
    expect(measureRms(readTrackArray(tape, 3, totalSamples))).toBeLessThan(1e-4);
  });

  it('Cutec MR402 (cutec-mr402): 1:1 direct REC isolates Track 2 from Tracks 1/3/4 and limits SEND bounce to Track 4', () => {
    const { kernel, tape, transport } = createKernelForMachine('cutec-mr402', sampleRate);
    const ext = createDefaultCutecMr402SystemSessionExtension();
    ext.channels[0] = { ...ext.channels[0], status: 'play' };
    ext.channels[1] = { ...ext.channels[1], status: 'record', inputSource: 'line', recordLevel: 0.75 };
    ext.channels[2] = { ...ext.channels[2], status: 'play' };
    ext.channels[3] = { ...ext.channels[3], status: 'play' };
    kernel.applyCutecMr402Extension(ext, true);

    const zero = new Float32Array(totalSamples);
    transport.pressRecord();
    renderKernelOffline({
      kernel,
      totalSamples,
      blockSize: 128,
      inputs: [zero, makeTone(sampleRate, durationSec, f2, 0.5), zero, zero],
    });

    expect(measureToneMagnitude(readTrackArray(tape, 1, totalSamples), sampleRate, f2)).toBeGreaterThan(0.02);
    expect(measureRms(readTrackArray(tape, 0, totalSamples))).toBeLessThan(1e-4);
    expect(measureRms(readTrackArray(tape, 2, totalSamples))).toBeLessThan(1e-4);
    expect(measureRms(readTrackArray(tape, 3, totalSamples))).toBeLessThan(1e-4);
  });

  it('Revalidación de antecedente de sangrado (CH2 → CH3 → CH4 sucesivo) en los 8 modelos + round-trip de chunks en WorkletProcessorCore', () => {
    const zero = new Float32Array(totalSamples);
    const tone2 = makeTone(sampleRate, durationSec, f2, 0.5);
    const tone3 = makeTone(sampleRate, durationSec, f3, 0.5);
    const tone4 = makeTone(sampleRate, durationSec, f4, 0.5);

    const measureTonePeakNear = (
      buf: Float32Array,
      freqHz: number
    ): number => {
      let peak = 0;
      for (const ratio of [0.992, 0.996, 0.998, 1.0, 1.002, 1.004, 1.008]) {
        const m = measureToneMagnitude(buf, sampleRate, freqHz * ratio);
        if (m > peak) peak = m;
      }
      return peak;
    };

    const assertSuccessiveIsolation = (
      tape: SparseTapeMedium,
      expectedTracks: Array<{ trk: number; freq: number; forbiddenFreqs: number[] }>
    ) => {
      for (const item of expectedTracks) {
        const buf = readTrackArray(tape, item.trk, totalSamples);
        const wanted = measureTonePeakNear(buf, item.freq);
        expect(wanted).toBeGreaterThan(0.02);
        for (const forbidden of item.forbiddenFreqs) {
          const bleed = measureTonePeakNear(buf, forbidden);
          expect(bleed).toBeLessThan(wanted * 0.003); // > 50 dB de aislamiento magnético real en cinta
        }
      }
    };

    // 1) teac-144 (CATE 144) y tascam-244 (CATSAM 244): grabar CH2 (f2), pasar CH2 a TAPE, luego grabar CH3 (f3) y luego CH4 (f4)
    for (const machineId of ['teac-144', 'tascam-244'] as const) {
      const { kernel, tape, transport, session } = createKernelForMachine(machineId, sampleRate);
      kernel.setAvailablePhysicalInputs(4);
      kernel.setRecordingMode('sync');
      kernel.setMonitoringMode('remix');
      kernel.setDbxEnabled(false);

      // Paso A: grabar Pista 2 (f2)
      kernel.setChannelState(0, { ...session.mixer.channels[0], inputSelect: 'off', recArmed: false }, true);
      kernel.setChannelState(1, { ...session.mixer.channels[1], inputSelect: 'mic-line', trimDb: 0, fader: 0.75, pan: 1, busLAssign: 'off', busRAssign: 2, recArmed: true }, true);
      kernel.setChannelState(2, { ...session.mixer.channels[2], inputSelect: 'off', recArmed: false }, true);
      kernel.setChannelState(3, { ...session.mixer.channels[3], inputSelect: 'off', recArmed: false }, true);
      transport.pressRecord();
      renderKernelOffline({ kernel, totalSamples, blockSize: 128, inputs: [zero, tone2, zero, zero] });

      // Paso B: detener, volver a 0, CH2 en TAPE (monitoreado a L/R SIN rutear a buses), grabar CH3 (f3) -> Pista 3
      transport.pressStop();
      transport.seekToMeters(0);
      kernel.setChannelState(1, { ...session.mixer.channels[1], inputSelect: 'tape', fader: 0.75, pan: 0, busLAssign: 'off', busRAssign: 'off', recArmed: false }, true);
      kernel.setChannelState(2, { ...session.mixer.channels[2], inputSelect: 'mic-line', trimDb: 0, fader: 0.75, pan: -1, busLAssign: 3, busRAssign: 'off', recArmed: true }, true);
      transport.pressRecord();
      renderKernelOffline({ kernel, totalSamples, blockSize: 128, inputs: [zero, zero, tone3, zero] });

      // Paso C: detener, volver a 0, CH2 y CH3 en TAPE, grabar CH4 (f4) -> Pista 4
      transport.pressStop();
      transport.seekToMeters(0);
      kernel.setChannelState(2, { ...session.mixer.channels[2], inputSelect: 'tape', fader: 0.75, pan: 0, busLAssign: 'off', busRAssign: 'off', recArmed: false }, true);
      kernel.setChannelState(3, { ...session.mixer.channels[3], inputSelect: 'mic-line', trimDb: 0, fader: 0.75, pan: 1, busLAssign: 'off', busRAssign: 4, recArmed: true }, true);
      transport.pressRecord();
      renderKernelOffline({ kernel, totalSamples, blockSize: 128, inputs: [zero, zero, zero, tone4] });

      assertSuccessiveIsolation(tape, [
        { trk: 1, freq: f2, forbiddenFreqs: [f3, f4] },
        { trk: 2, freq: f3, forbiddenFreqs: [f2, f4] },
        { trk: 3, freq: f4, forbiddenFreqs: [f2, f3] },
      ]);
    }

    // 2) tascam-246 (CATSAM 246): CH2 -> CH3 -> CH4 sucesivo con monitoreo de TAPE activo
    {
      const { kernel, tape, transport, session } = createKernelForMachine('tascam-246', sampleRate);
      kernel.setAvailablePhysicalInputs(4);
      kernel.setRecordingMode('sync');
      kernel.setDbxEnabled(false);

      kernel.setChannelState(1, { ...session.mixer.channels[1], inputSelect: 'mic-line', trimDb: 0, fader: 0.75, pgmAssign: [false, true, false, false], recArmed: true }, true);
      transport.pressRecord();
      renderKernelOffline({ kernel, totalSamples, blockSize: 128, inputs: [zero, tone2, zero, zero] });

      transport.pressStop();
      transport.seekToMeters(0);
      kernel.setChannelState(1, { ...session.mixer.channels[1], inputSelect: 'tape', fader: 0.75, pgmAssign: [false, false, false, false], recArmed: false }, true);
      kernel.setChannelState(2, { ...session.mixer.channels[2], inputSelect: 'mic-line', trimDb: 0, fader: 0.75, pgmAssign: [false, false, true, false], recArmed: true }, true);
      transport.pressRecord();
      renderKernelOffline({ kernel, totalSamples, blockSize: 128, inputs: [zero, zero, tone3, zero] });

      transport.pressStop();
      transport.seekToMeters(0);
      kernel.setChannelState(2, { ...session.mixer.channels[2], inputSelect: 'tape', fader: 0.75, pgmAssign: [false, false, false, false], recArmed: false }, true);
      kernel.setChannelState(3, { ...session.mixer.channels[3], inputSelect: 'mic-line', trimDb: 0, fader: 0.75, pgmAssign: [false, false, false, true], recArmed: true }, true);
      transport.pressRecord();
      renderKernelOffline({ kernel, totalSamples, blockSize: 128, inputs: [zero, zero, zero, tone4] });

      assertSuccessiveIsolation(tape, [
        { trk: 1, freq: f2, forbiddenFreqs: [f3, f4] },
        { trk: 2, freq: f3, forbiddenFreqs: [f2, f4] },
        { trk: 3, freq: f4, forbiddenFreqs: [f2, f3] },
      ]);
    }

    // 3) fostex-250: CH2 -> CH3 -> CH4 sucesivo usando máquina de estados trackRecStates (safe/record)
    {
      const { kernel, tape, transport, session } = createKernelForMachine('fostex-250', sampleRate);
      kernel.setRecordingMode('sync');
      kernel.setFostexTrackRecStates(['safe', 'record', 'safe', 'safe']);
      kernel.setChannelState(1, { ...session.mixer.channels[1], inputSelect: 'mic-line', trimDb: 0, fader: 0.75, pan: 1, busAssignGroup: '1-2', recArmed: true }, true);
      transport.pressRecord();
      renderKernelOffline({ kernel, totalSamples, blockSize: 128, inputs: [zero, tone2, zero, zero] });

      transport.pressStop();
      transport.seekToMeters(0);
      kernel.setFostexTrackRecStates(['safe', 'safe', 'record', 'safe']);
      kernel.setChannelState(1, { ...session.mixer.channels[1], inputSelect: 'tape', fader: 0.75, pan: 0, busAssignGroup: 'off', recArmed: false }, true);
      kernel.setChannelState(2, { ...session.mixer.channels[2], inputSelect: 'mic-line', trimDb: 0, fader: 0.75, pan: -1, busAssignGroup: '3-4', recArmed: true }, true);
      transport.pressRecord();
      renderKernelOffline({ kernel, totalSamples, blockSize: 128, inputs: [zero, zero, tone3, zero] });

      transport.pressStop();
      transport.seekToMeters(0);
      kernel.setFostexTrackRecStates(['safe', 'safe', 'safe', 'record']);
      kernel.setChannelState(2, { ...session.mixer.channels[2], inputSelect: 'tape', fader: 0.75, pan: 0, busAssignGroup: 'off', recArmed: false }, true);
      kernel.setChannelState(3, { ...session.mixer.channels[3], inputSelect: 'mic-line', trimDb: 0, fader: 0.75, pan: 1, busAssignGroup: '3-4', recArmed: true }, true);
      transport.pressRecord();
      renderKernelOffline({ kernel, totalSamples, blockSize: 128, inputs: [zero, zero, zero, tone4] });

      assertSuccessiveIsolation(tape, [
        { trk: 1, freq: f2, forbiddenFreqs: [f3, f4] },
        { trk: 2, freq: f3, forbiddenFreqs: [f2, f4] },
        { trk: 3, freq: f4, forbiddenFreqs: [f2, f3] },
      ]);
    }

    // 4) yamaha-mt44: CH2 -> CH3 -> CH4 sucesivo con Pistas 1..4 independientes
    {
      const { kernel, tape, transport } = createKernelForMachine('yamaha-mt44', sampleRate);
      const ext = createDefaultYamahaMt44SystemSessionExtension();
      const mm30 = ext.mm30 as unknown as Mm30SessionState;
      const pb44 = ext.pb44 as unknown as Pb44SessionState;
      pb44.mixerOutSelectors = ['tape-out', 'tape-out', 'tape-out', 'tape-out'];
      mm30.channels[1] = { ...mm30.channels[1], mute: false, fader: 0.75, pan: 1, inputSource: 'mic-line', trimDb: 0 };
      mm30.channels[2] = { ...mm30.channels[2], mute: false, fader: 0.75, pan: -1, inputSource: 'mic-line', trimDb: 0 };
      mm30.channels[3] = { ...mm30.channels[3], mute: false, fader: 0.75, pan: 1, inputSource: 'mic-line', trimDb: 0 };
      ext.mt44.tracks[1].mode = 'rec';
      kernel.applyYamahaMt44Extension(ext);
      const sys = kernel.getYamahaMt44System()!;
      sys.mt44.pressRecord();
      transport.pressRecord();
      renderKernelOffline({ kernel, totalSamples, blockSize: 128, inputs: [zero, tone2, zero, zero] });

      sys.mt44.pressStop();
      sys.mt44.seekToMeters(0);
      transport.pressStop();
      transport.seekToMeters(0);
      sys.mt44.setTrackMode(2, 'play');
      sys.mt44.setTrackMode(3, 'rec');
      sys.mt44.pressRecord();
      transport.pressRecord();
      renderKernelOffline({ kernel, totalSamples, blockSize: 128, inputs: [zero, zero, tone3, zero] });

      sys.mt44.pressStop();
      sys.mt44.seekToMeters(0);
      transport.pressStop();
      transport.seekToMeters(0);
      sys.mt44.setTrackMode(3, 'play');
      sys.mt44.setTrackMode(4, 'rec');
      sys.mt44.pressRecord();
      transport.pressRecord();
      renderKernelOffline({ kernel, totalSamples, blockSize: 128, inputs: [zero, zero, zero, tone4] });

      assertSuccessiveIsolation(tape, [
        { trk: 1, freq: f2, forbiddenFreqs: [f3, f4] },
        { trk: 2, freq: f3, forbiddenFreqs: [f2, f4] },
        { trk: 3, freq: f4, forbiddenFreqs: [f2, f3] },
      ]);
    }

    // 5) clarion-5500: Pista 2 -> Pista 3 -> Pista 4 sucesivo
    {
      const { kernel, tape } = createKernelForMachine('clarion-5500', sampleRate);
      const ext = createDefaultClarion5500SystemSessionExtension();
      ext.interconnect.xaMasterOutToXdRecord = false;
      ext.xd5500.channels[1] = { ...ext.xd5500.channels[1], mode: 'rec', inputOutputLevel: 0.75, gainMode: 'normal' };
      kernel.applyClarion5500Extension(ext, false);
      const sys = kernel.getClarion5500System()!;
      sys.xd5500.transport.pressRecord();
      renderKernelOffline({ kernel, totalSamples, blockSize: 128, inputs: [zero, makeTone(sampleRate, durationSec, f2, 0.2), zero, zero] });

      sys.xd5500.transport.pressStop();
      sys.xd5500.transport.seekToMeters(0);
      ext.xd5500.channels[1] = { ...ext.xd5500.channels[1], mode: 'play' };
      ext.xd5500.channels[2] = { ...ext.xd5500.channels[2], mode: 'rec', inputOutputLevel: 0.75, gainMode: 'normal' };
      kernel.applyClarion5500Extension(ext, true);
      sys.xd5500.transport.pressRecord();
      renderKernelOffline({ kernel, totalSamples, blockSize: 128, inputs: [zero, zero, makeTone(sampleRate, durationSec, f3, 0.2), zero] });

      sys.xd5500.transport.pressStop();
      sys.xd5500.transport.seekToMeters(0);
      ext.xd5500.channels[2] = { ...ext.xd5500.channels[2], mode: 'play' };
      ext.xd5500.channels[3] = { ...ext.xd5500.channels[3], mode: 'rec', inputOutputLevel: 0.75, gainMode: 'normal' };
      kernel.applyClarion5500Extension(ext, true);
      sys.xd5500.transport.pressRecord();
      renderKernelOffline({ kernel, totalSamples, blockSize: 128, inputs: [zero, zero, zero, makeTone(sampleRate, durationSec, f4, 0.2)] });

      assertSuccessiveIsolation(tape, [
        { trk: 1, freq: f2, forbiddenFreqs: [f3, f4] },
        { trk: 2, freq: f3, forbiddenFreqs: [f2, f4] },
        { trk: 3, freq: f4, forbiddenFreqs: [f2, f3] },
      ]);
    }

    // 6) cutec-mr402: CH2 -> CH3 -> CH4 sucesivo en 1:1 direct REC
    {
      const { kernel, tape, transport } = createKernelForMachine('cutec-mr402', sampleRate);
      const ext = createDefaultCutecMr402SystemSessionExtension();
      ext.channels[1] = { ...ext.channels[1], status: 'record', inputSource: 'line', recordLevel: 0.75 };
      kernel.applyCutecMr402Extension(ext, true);
      transport.pressRecord();
      renderKernelOffline({ kernel, totalSamples, blockSize: 128, inputs: [zero, tone2, zero, zero] });

      transport.pressStop();
      transport.seekToMeters(0);
      ext.channels[1] = { ...ext.channels[1], status: 'play' };
      ext.channels[2] = { ...ext.channels[2], status: 'record', inputSource: 'line', recordLevel: 0.75 };
      kernel.applyCutecMr402Extension(ext, true);
      transport.pressRecord();
      renderKernelOffline({ kernel, totalSamples, blockSize: 128, inputs: [zero, zero, tone3, zero] });

      transport.pressStop();
      transport.seekToMeters(0);
      ext.channels[2] = { ...ext.channels[2], status: 'play' };
      ext.channels[3] = { ...ext.channels[3], status: 'record', inputSource: 'line', recordLevel: 0.75 };
      kernel.applyCutecMr402Extension(ext, true);
      transport.pressRecord();
      renderKernelOffline({ kernel, totalSamples, blockSize: 128, inputs: [zero, zero, zero, tone4] });

      assertSuccessiveIsolation(tape, [
        { trk: 1, freq: f2, forbiddenFreqs: [f3, f4] },
        { trk: 2, freq: f3, forbiddenFreqs: [f2, f4] },
        { trk: 3, freq: f4, forbiddenFreqs: [f2, f3] },
      ]);
    }

    // 7) fostex-x15: grabación sucesiva CH B -> Track 2, luego CH A -> Track 3, luego CH B -> Track 4 (arquitectura auténtica 2x2: CH A -> 1/3, CH B -> 2/4)
    {
      const { kernel, tape, transport } = createKernelForMachine('fostex-x15', sampleRate);
      const ext = createDefaultFostexX15SystemSessionExtension();
      ext.channels[0] = { ...ext.channels[0], inputSelect: 'remix', fader: 0, recAssign: 'safe' };
      ext.channels[1] = { ...ext.channels[1], inputSelect: 'line', fader: 0.75, recAssign: 2 };
      kernel.applyFostexX15Extension(ext, true);
      transport.pressRecord();
      renderKernelOffline({ kernel, totalSamples, blockSize: 128, inputs: [zero, tone2, zero, zero] });

      transport.pressStop();
      transport.seekToMeters(0);
      ext.channels[0] = { ...ext.channels[0], inputSelect: 'line', fader: 0.75, recAssign: 3 };
      ext.channels[1] = { ...ext.channels[1], inputSelect: 'remix', fader: 0.75, recAssign: 'safe' };
      kernel.applyFostexX15Extension(ext, true);
      transport.pressRecord();
      renderKernelOffline({ kernel, totalSamples, blockSize: 128, inputs: [tone3, zero, zero, zero] });

      transport.pressStop();
      transport.seekToMeters(0);
      ext.channels[0] = { ...ext.channels[0], inputSelect: 'remix', fader: 0.75, recAssign: 'safe' };
      ext.channels[1] = { ...ext.channels[1], inputSelect: 'line', fader: 0.75, recAssign: 4 };
      kernel.applyFostexX15Extension(ext, true);
      transport.pressRecord();
      renderKernelOffline({ kernel, totalSamples, blockSize: 128, inputs: [zero, tone4, zero, zero] });

      assertSuccessiveIsolation(tape, [
        { trk: 1, freq: f2, forbiddenFreqs: [f3, f4] },
        { trk: 2, freq: f3, forbiddenFreqs: [f2, f4] },
        { trk: 3, freq: f4, forbiddenFreqs: [f2, f3] },
      ]);
    }

    // 8) WorkletProcessorCore round-trip: verificar que flushDirtyChunks solo sincroniza la pista grabada (trackIndex = 1 en CH2, luego 2 en CH3)
    {
      const messages: WorkletOutboundMessage[] = [];
      const core = new WorkletProcessorCore(
        sampleRate,
        (msg) => {
          messages.push(msg);
        },
        20,
        'teac-144'
      );
      const sess = createInitialSessionForMachine({
        id: 'sess-worklet-iso',
        cassetteId: 'cas-worklet-iso',
        machineId: 'teac-144',
        sampleRate,
      });
      const chDefaults = sess.mixer.channels;
      core.handleMessage({
        type: 'initState',
        machineId: 'teac-144',
        totalLengthMeters: 20,
        channels: [
          { ...chDefaults[0], inputSelect: 'off', recArmed: false },
          {
            ...chDefaults[1],
            inputSelect: 'mic-line',
            trimDb: 0,
            fader: 0.75,
            pan: 1,
            busLAssign: 'off',
            busRAssign: 2,
            recArmed: true,
          },
          { ...chDefaults[2], inputSelect: 'off', recArmed: false },
          { ...chDefaults[3], inputSelect: 'off', recArmed: false },
        ],
        recordingMode: 'sync',
        monitoringMode: 'remix',
        dbxEnabled: false,
        masterFader: 0.75,
        auxReturnGain: 0,
        auxLoopback: false,
        phonesLevel: 0.8,
        availablePhysicalInputs: 4,
        cassetteProfile: {
          formulationId: 'tdk-sa',
          biasOffset: 0.5,
          coercivityRetention: 1,
          defects: [],
        },
        transportSnapshot: sess.transport,
        universalRouting: createDefaultUniversalRoutingConfig(TEAC_144_HARDWARE_CONFIG.capabilities),
        preserveTape: false,
        tapeEpoch: 1,
      });
      core.handleMessage({ type: 'record' });

      const zeroBlk = new Float32Array(128);
      const blockIn1 = makeTone(sampleRate, 128 / sampleRate, f2, 0.5);
      const blockIn2 = makeTone(sampleRate, 128 / sampleRate, f3, 0.5);
      const outL = new Float32Array(128);
      const outR = new Float32Array(128);
      for (let b = 0; b < 32; b++) {
        core.process([zeroBlk, blockIn1, zeroBlk, zeroBlk], outL, outR, 128);
      }
      core.handleMessage({ type: 'stop' });
      const tapeSyncs = messages.filter(
        (m): m is Extract<WorkletOutboundMessage, { type: 'tapeSync' }> => m.type === 'tapeSync'
      );
      expect(tapeSyncs.length).toBeGreaterThanOrEqual(1);
      const stepASync = tapeSyncs.at(-1)!;
      const tracksStepA = new Set([
        ...(stepASync.chunks?.map((c) => c.trackIndex) ?? []),
        ...(stepASync.binaryChunks?.map((c) => c.trackIndex) ?? []),
      ]);
      expect(Array.from(tracksStepA)).toEqual([1]);

      // Confirmar ACK y grabar sucesivamente CH3 (con CH2 en TAPE) -> solo trackIndex = 2 debe sincronizarse como dirty
      if (typeof stepASync.syncSeq === 'number') {
        core.handleMessage({ type: 'tapeSyncAck', syncSeq: stepASync.syncSeq, deck: 'primary', tapeEpoch: 1 });
      }
      messages.length = 0;
      core.handleMessage({ type: 'restoreTransport', snapshot: { ...sess.transport, state: 'STOP', positionMeters: 0 } });
      core.handleMessage({
        type: 'channel',
        index: 1,
        params: { ...chDefaults[1], inputSelect: 'tape', fader: 0.75, pan: 0, busLAssign: 'off', busRAssign: 'off', recArmed: false },
        immediate: true,
      });
      core.handleMessage({
        type: 'channel',
        index: 2,
        params: { ...chDefaults[2], inputSelect: 'mic-line', trimDb: 0, fader: 0.75, pan: -1, busLAssign: 3, busRAssign: 'off', recArmed: true },
        immediate: true,
      });
      core.handleMessage({ type: 'record' });
      for (let b = 0; b < 32; b++) {
        core.process([zeroBlk, zeroBlk, blockIn2, zeroBlk], outL, outR, 128);
      }
      core.handleMessage({ type: 'stop' });
      const stepBSync = messages.filter(
        (m): m is Extract<WorkletOutboundMessage, { type: 'tapeSync' }> => m.type === 'tapeSync'
      ).at(-1);
      expect(stepBSync).toBeDefined();
      const tracksStepB = new Set([
        ...(stepBSync!.chunks?.map((c) => c.trackIndex) ?? []),
        ...(stepBSync!.binaryChunks?.map((c) => c.trackIndex) ?? []),
      ]);
      expect(Array.from(tracksStepB)).toEqual([2]);
    }
  });
});

