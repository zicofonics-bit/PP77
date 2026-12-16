import { describe, expect, it, vi } from 'vitest';
import { PROJECT_SAMPLE_RATE } from '../../audio/AudioStandard';
import { SparseTapeMedium } from '../../cassette/Cassette';
import { createIdleTelemetrySnapshot, Tascam244DspKernel } from '../../dsp/tape/TapeCoreKernel';
import { AudioEngine } from '../../engine/AudioEngine';
import { TransportEngine } from '../../engine/TransportEngine';
import { WorkletOutboundMessage, WorkletProcessorCore } from '../../engine/WorkletProcessorCore';
import { resolveMachineHardwareConfig } from '../../machines/MachineRegistry';

function createWorkletHarness(opts?: {
  onOutbound?: (
    msg: WorkletOutboundMessage,
    forward: (m: WorkletOutboundMessage) => void
  ) => void;
}) {
  let core: WorkletProcessorCore | null = null;
  let activeNode: {
    port: {
      onmessage: ((ev: MessageEvent<WorkletOutboundMessage>) => void) | null;
      postMessage: (data: unknown) => void;
    };
    onprocessorerror: ((ev: Event) => void) | null;
    connect: () => void;
    disconnect: () => void;
  } | null = null;

  const mockNode = () => ({ connect: vi.fn(), disconnect: vi.fn() });

  const ctx = {
    sampleRate: PROJECT_SAMPLE_RATE,
    state: 'running' as AudioContextState,
    destination: mockNode(),
    audioWorklet: { addModule: vi.fn(async () => {}) },
    resume: vi.fn(async () => {}),
    close: vi.fn(async () => {}),
    createChannelMerger: vi.fn(() => mockNode()),
    createGain: vi.fn(() => mockNode()),
    createScriptProcessor: vi.fn(() => ({ ...mockNode(), onaudioprocess: null })),
  };

  const createWorkletNode = vi.fn(() => {
    const node = {
      port: {
        onmessage: null as ((ev: MessageEvent<WorkletOutboundMessage>) => void) | null,
        postMessage: (data: unknown) => {
          core?.handleMessage(data);
        },
      },
      onprocessorerror: null as ((ev: Event) => void) | null,
      connect: vi.fn(),
      disconnect: vi.fn(),
    };
    core = new WorkletProcessorCore(
      PROJECT_SAMPLE_RATE,
      (outbound) => {
        const forward = (m: WorkletOutboundMessage) => {
          node.port.onmessage?.({ data: m } as MessageEvent<WorkletOutboundMessage>);
        };
        if (opts?.onOutbound) {
          opts.onOutbound(outbound, forward);
        } else {
          forward(outbound);
        }
      },
      undefined,
      undefined
    );
    activeNode = node;
    return node as unknown as AudioWorkletNode;
  });

  return {
    createAudioContext: () => ctx as unknown as AudioContext,
    createWorkletNode,
    getCore: () => core,
    getNode: () => activeNode,
  };
}

describe('Fase 2: MT44 Zero-Alloc, Off-Thread FFT & Lossless Chunk Sync', () => {
  it('MT44 DSP + telemetry executes without allocating mm30.getMeterSnapshot() or mt44.getSnapshot() per sample/tick', () => {
    const resolved = resolveMachineHardwareConfig('yamaha-mt44').hardwareConfig;
    const tape = new SparseTapeMedium(
      85.725,
      resolved.cassette.defaultFormatSpec.nominalSpeedMetersPerSec,
      PROJECT_SAMPLE_RATE
    );
    const transport = new TransportEngine(
      85.725,
      resolved.transport,
      resolved.cassette.defaultFormatSpec
    );
    const kernel = new Tascam244DspKernel(PROJECT_SAMPLE_RATE, tape, transport, resolved);
    const sys = kernel.getYamahaMt44System()!;
    expect(sys).not.toBeNull();

    const mm30SnapshotSpy = vi.spyOn(sys.mm30, 'getMeterSnapshot');
    const mt44SnapshotSpy = vi.spyOn(sys.mt44, 'getSnapshot');
    const systemProcessBlockSpy = vi.spyOn(sys, 'processBlock');

    // Configure CH 1 hot mic-line input to drive preamp overload LED
    sys.mm30.setChannelState(
      1,
      {
        inputSource: 'mic-line',
        trimDb: 36,
        fader: 0.75,
      },
      true
    );
    transport.pressPlay();

    const blockSize = 128;
    const hotIn = new Float32Array(blockSize);
    const silence = new Float32Array(blockSize);
    for (let i = 0; i < blockSize; i++) {
      hotIn[i] = 0.85 * Math.sin((2 * Math.PI * 1000 * i) / PROJECT_SAMPLE_RATE);
    }
    const outL = new Float32Array(blockSize);
    const outR = new Float32Array(blockSize);
    const telTarget = createIdleTelemetrySnapshot(4);

    for (let b = 0; b < 8; b++) {
      kernel.processBlock({
        inputs: [hotIn, silence, silence, silence, silence, silence],
        outputs: [outL, outR],
        blockSize,
      });
      kernel.fillTelemetrySnapshot(telTarget);
      kernel.getTelemetrySnapshot();
    }

    expect(mm30SnapshotSpy).not.toHaveBeenCalled();
    expect(mt44SnapshotSpy).not.toHaveBeenCalled();
    expect(systemProcessBlockSpy).not.toHaveBeenCalled();
    expect(telTarget.channelOverloadLeds[0]).toBe(true);
    expect(telTarget.channelOverloadLeds[1]).toBe(false);
  });

  it('emits live master/channel telemetry without spectrum FFT in both AudioWorklet and ScriptProcessorNode fallback', async () => {
    // 1. AudioWorklet emits live telemetry cleanly without any spectrum payload
    const harness = createWorkletHarness();
    const engine = new AudioEngine(undefined, {
      createAudioContext: harness.createAudioContext,
      createWorkletNode: harness.createWorkletNode,
      workletModuleUrl: '/mock/tascam244Worklet.js',
    });
    await engine.ensureAudioContext();

    engine.setAvailablePhysicalInputs(1);
    engine.setMasterFader(0.8);
    engine.setPhonesLevel(0.8);
    const chs = engine.getSnapshot().session.mixer.channels;
    engine.updateChannel(0, { ...chs[0], inputSelect: 'mic-line', fader: 0.85 });
    await engine.play();

    const core = harness.getCore()!;
    const blockSize = 512;
    const tone = new Float32Array(blockSize);
    const zero = new Float32Array(blockSize);
    const outL = new Float32Array(blockSize);
    const outR = new Float32Array(blockSize);

    for (let b = 0; b < 16; b++) {
      for (let i = 0; i < blockSize; i++) {
        tone[i] = 0.5 * Math.sin((2 * Math.PI * 1100 * (b * blockSize + i)) / PROJECT_SAMPLE_RATE);
      }
      core.process([tone, zero, zero, zero], outL, outR, blockSize);
    }

    const wkTel = engine.getLiveTelemetry().telemetry;
    expect('masterSpectrum' in wkTel).toBe(false);
    expect(wkTel.masterMeters[0].instant).toBeGreaterThan(0.1);
    engine.dispose();

    // 2. ScriptProcessorNode fallback emits live telemetry cleanly without any spectrum FFT timers or payload
    let procNode: { onaudioprocess: ((ev: AudioProcessingEvent) => void) | null } | null = null;
    const fbCtx = {
      sampleRate: PROJECT_SAMPLE_RATE,
      state: 'running' as AudioContextState,
      destination: { connect: vi.fn(), disconnect: vi.fn() },
      audioWorklet: {
        addModule: vi.fn(async () => {
          throw new Error('Worklet unsupported');
        }),
      },
      resume: vi.fn(async () => {}),
      close: vi.fn(async () => {}),
      createChannelMerger: vi.fn(() => ({ connect: vi.fn(), disconnect: vi.fn() })),
      createGain: vi.fn(() => ({ connect: vi.fn(), disconnect: vi.fn() })),
      createScriptProcessor: vi.fn(() => {
        procNode = {
          connect: vi.fn(),
          disconnect: vi.fn(),
          onaudioprocess: null,
        } as unknown as { onaudioprocess: ((ev: AudioProcessingEvent) => void) | null };
        return procNode;
      }),
    };

    const fbEngine = new AudioEngine(undefined, {
      createAudioContext: () => fbCtx as unknown as AudioContext,
      workletModuleUrl: '/mock/fail.js',
    });
    await fbEngine.ensureAudioContext();
    expect(fbEngine.getAudioBackendStatus().backend).toBe('scriptprocessor-fallback');

    fbEngine.setAvailablePhysicalInputs(1);
    fbEngine.setMasterFader(0.8);
    fbEngine.setPhonesLevel(0.8);
    const fbChs = fbEngine.getSnapshot().session.mixer.channels;
    fbEngine.updateChannel(0, { ...fbChs[0], inputSelect: 'mic-line', fader: 0.85 });
    for (let chIdx = 1; chIdx < fbChs.length; chIdx++) {
      fbEngine.updateChannel(chIdx, { ...fbChs[chIdx], inputSelect: 'off', fader: 0 });
    }
    const listener = vi.fn();
    fbEngine.subscribeLiveTelemetry(listener);
    await fbEngine.play();

    const fbBlock = 1024;
    const fbIn = new Float32Array(fbBlock);
    const fbOutL = new Float32Array(fbBlock);
    const fbOutR = new Float32Array(fbBlock);
    for (let b = 0; b < 4; b++) {
      for (let i = 0; i < fbBlock; i++) {
        fbIn[i] = 0.55 * Math.sin((2 * Math.PI * 1100 * (b * fbBlock + i)) / PROJECT_SAMPLE_RATE);
      }
      procNode!.onaudioprocess!({
        inputBuffer: { numberOfChannels: 1, getChannelData: () => fbIn },
        outputBuffer: {
          numberOfChannels: 2,
          getChannelData: (c: number) => (c === 0 ? fbOutL : fbOutR),
        },
      } as unknown as AudioProcessingEvent);
    }

    expect(listener).toHaveBeenCalled();
    const fbLive = fbEngine.getLiveTelemetry();
    expect('masterSpectrum' in fbLive.telemetry).toBe(false);
    expect(fbLive.telemetry.masterMeters[0].instant).toBeGreaterThan(0.1);

    fbEngine.dispose();
  });

  it('recovers dropped syncSeq, coalesces unacked chunks without tail/head loss, and prevents stale transport/chunk overwrites', async () => {
    let dropNextTapeSync = false;
    let holdNextTapeSync = false;
    const heldMessages: WorkletOutboundMessage[] = [];
    const seenSyncSeqs: number[] = [];

    const harness = createWorkletHarness({
      onOutbound: (msg, forward) => {
        if (msg.type === 'tapeSync') {
          if (msg.syncSeq !== undefined) seenSyncSeqs.push(msg.syncSeq);
          if (dropNextTapeSync) {
            dropNextTapeSync = false;
            return;
          }
          if (holdNextTapeSync) {
            holdNextTapeSync = false;
            heldMessages.push(msg);
            return;
          }
        }
        forward(msg);
      },
    });

    const engine = new AudioEngine(undefined, {
      createAudioContext: harness.createAudioContext,
      createWorkletNode: harness.createWorkletNode,
      workletModuleUrl: '/mock/tascam244Worklet.js',
    });
    engine.insertNewBlankCassette({ label: 'Lossless Sync', formulationId: 'tdk-sa', lengthCode: 'C-60' });
    await engine.ensureAudioContext();
    const core = harness.getCore()!;
    const node = harness.getNode()!;

    // 1. Write chunk 0 -> flush syncSeq=1 -> DROP it!
    // Then write chunk 1 -> flush syncSeq=2 -> deliver syncSeq=2!
    // Contiguous ACK must NOT wipe syncSeq=1 from unackedMaps; retry must recover chunk 0!
    core.getTape().writeSample(0, 120, 0.42);
    dropNextTapeSync = true;
    core.handleMessage({ type: 'requestTapeSync', full: false, retryUnacked: false });

    core.getTape().writeSample(0, 192000 + 80, -0.33);
    core.handleMessage({ type: 'requestTapeSync', full: false, retryUnacked: false });

    expect(engine.getTapeMedium().readSample(0, 120)).toBeCloseTo(0.42, 6);
    expect(engine.getTapeMedium().readSample(0, 192000 + 80)).toBeCloseTo(-0.33, 6);

    // 2. Write [0..256] on chunk 2 -> drop flush; write [512..768] on chunk 2 -> incremental flush (retryUnacked: false)
    // Verify coalesced range [0..768] is sent intact without losing [0..256].
    const c2Base = 2 * 192000;
    const headData = new Float32Array(256).fill(0.21);
    const tailData = new Float32Array(256).fill(-0.64);
    core.getTape().writeBlock(0, c2Base + 0, headData, headData.length);
    dropNextTapeSync = true;
    core.handleMessage({ type: 'requestTapeSync', full: false, retryUnacked: false });

    core.getTape().writeBlock(0, c2Base + 512, tailData, tailData.length);
    core.handleMessage({ type: 'requestTapeSync', full: false, retryUnacked: false });

    expect(engine.getTapeMedium().readSample(0, c2Base + 10)).toBeCloseTo(0.21, 6);
    expect(engine.getTapeMedium().readSample(0, c2Base + 600)).toBeCloseTo(-0.64, 6);

    // 3. Drop stop flush when dirty queue becomes empty, then verify syncWorkletTapeToMain() barrier recovers it
    core.getTape().writeSample(1, 500, 0.55);
    dropNextTapeSync = true;
    core.handleMessage({ type: 'requestTapeSync', full: false, retryUnacked: false });
    expect(engine.getTapeMedium().readSample(1, 500)).toBe(0);

    await engine.syncWorkletTapeToMain();
    expect(engine.getTapeMedium().readSample(1, 500)).toBeCloseTo(0.55, 6);

    // 4. Partial overwrite starting at offset 0 preserves tail samples in chunk 3
    const c3Base = 3 * 192000;
    const fullInit = new Float32Array(1000).fill(0.5);
    core.getTape().writeBlock(0, c3Base, fullInit, fullInit.length);
    await engine.syncWorkletTapeToMain();
    expect(engine.getTapeMedium().readSample(0, c3Base + 800)).toBeCloseTo(0.5, 6);

    const partialZero = new Float32Array(200).fill(-0.25);
    core.getTape().writeBlock(0, c3Base, partialZero, partialZero.length);
    await engine.syncWorkletTapeToMain();
    expect(engine.getTapeMedium().readSample(0, c3Base + 50)).toBeCloseTo(-0.25, 6);
    expect(engine.getTapeMedium().readSample(0, c3Base + 800)).toBeCloseTo(0.5, 6);

    // 5. Reordered stale sync packet never overwrites newer chunk data
    core.getTape().writeSample(2, 300, 0.11);
    holdNextTapeSync = true;
    core.handleMessage({ type: 'requestTapeSync', full: false, retryUnacked: false });
    expect(heldMessages.length).toBe(1);

    core.getTape().writeSample(2, 300, 0.77);
    await engine.syncWorkletTapeToMain();
    expect(engine.getTapeMedium().readSample(2, 300)).toBeCloseTo(0.77, 6);

    // Deliver delayed older message now
    node.port.onmessage?.({ data: heldMessages[0] } as MessageEvent<WorkletOutboundMessage>);
    expect(engine.getTapeMedium().readSample(2, 300)).toBeCloseTo(0.77, 6);

    // 6. Stale pre-seek tapeSync does not revert seekToMeters position while still applying its chunk data
    const chs = engine.getSnapshot().session.mixer.channels;
    engine.updateChannel(0, { ...chs[0], inputSelect: 'mic-line', busLAssign: 1 });
    engine.seekToMeters(1.0);
    await engine.startOrPunchInRecord();

    holdNextTapeSync = true;
    core.getTape().writeSample(0, 777, 0.88);
    core.handleMessage({ type: 'requestTapeSync', full: false, retryUnacked: false });
    const preSeekMsg = heldMessages[1];
    expect(preSeekMsg?.type).toBe('tapeSync');

    engine.seekToMeters(6.0);
    expect(engine.getSnapshot().session.transport.positionMeters).toBeCloseTo(6.0, 5);

    // Deliver pre-seek tapeSync after seekToMeters(6.0)
    node.port.onmessage?.({ data: preSeekMsg } as MessageEvent<WorkletOutboundMessage>);
    expect(engine.getTapeMedium().readSample(0, 777)).toBeCloseTo(0.88, 6);
    expect(engine.getSnapshot().session.transport.positionMeters).toBeCloseTo(6.0, 5);
    expect(seenSyncSeqs.length).toBeGreaterThanOrEqual(6);

    engine.dispose();
  });
});
