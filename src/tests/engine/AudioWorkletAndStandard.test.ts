import { describe, expect, it, vi } from 'vitest';
import {
  PROJECT_INTERNAL_FORMAT,
  PROJECT_PCM_BIT_DEPTH,
  PROJECT_SAMPLE_RATE,
  resampleFloat32Sinc,
  StreamingCubicResampler,
} from '../../audio/AudioStandard';
import { encodePcmWav } from '../../audio/wavEncoder';
import { SparseTapeMedium } from '../../cassette/Cassette';
import { TASCAM_244_CASSETTE_FORMAT } from '../../cassette/CassetteFormat';
import { serializeTapeMediumToChunks } from '../../cassette/CassetteLibrary';
import { createIdleTelemetrySnapshot, Tascam244DspKernel } from '../../dsp/tape/TapeCoreKernel';
import { AudioEngine } from '../../engine/AudioEngine';
import { renderKernelOffline } from '../../engine/OfflineRenderer';
import { TransportEngine } from '../../engine/TransportEngine';
import { WorkletOutboundMessage, WorkletProcessorCore } from '../../engine/WorkletProcessorCore';
import { TASCAM_244_CAPABILITIES } from '../../machines/tascam244/Tascam244Config';
import { createDefaultUniversalRoutingConfig } from '../../routing/UniversalRoutingEngine';
import { ChannelMixerState, createInitialTascam244Session } from '../../session/Session';

function makeChannel(id: 1 | 2 | 3 | 4, overrides: Partial<ChannelMixerState> = {}): ChannelMixerState {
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
    fader: 0.75,
    pan: 0,
    busLAssign: 'off',
    busRAssign: 'off',
    tapeCueGain: 0.75,
    tapeCuePan: 0,
    ...overrides,
  };
}

function estimateDominantFreqZeroCrossing(signal: Float32Array, sampleRate: number, skipStart = 4096): number {
  let crossings = 0;
  let firstIdx = -1;
  let lastIdx = -1;
  for (let i = Math.max(1, skipStart); i < signal.length; i++) {
    if (signal[i - 1] <= 0 && signal[i] > 0) {
      if (firstIdx < 0) firstIdx = i;
      lastIdx = i;
      crossings += 1;
    }
  }
  if (crossings <= 1 || lastIdx <= firstIdx) return 0;
  const periods = crossings - 1;
  const elapsedSec = (lastIdx - firstIdx) / sampleRate;
  return periods / elapsedSec;
}

function rms(buf: Float32Array, start = 0, end = buf.length): number {
  let acc = 0;
  const s = Math.max(0, start);
  const e = Math.min(buf.length, end);
  if (e <= s) return 0;
  for (let i = s; i < e; i++) acc += buf[i] * buf[i];
  return Math.sqrt(acc / (e - s));
}

async function blobToArrayBuffer(blob: Blob): Promise<ArrayBuffer> {
  if (typeof blob.arrayBuffer === 'function') {
    return blob.arrayBuffer();
  }
  return new Response(blob).arrayBuffer();
}

function createMockWebAudioHarness(opts: {
  deviceSampleRate?: number;
  addModuleShouldFail?: boolean;
}) {
  const deviceRate = opts.deviceSampleRate ?? 48000;
  let createdScriptProcessor = false;
  let closed = false;
  let workletCore: WorkletProcessorCore | null = null;
  let activeWorkletNode: {
    port: {
      onmessage: ((ev: MessageEvent<WorkletOutboundMessage>) => void) | null;
      postMessage: (data: unknown) => void;
    };
    onprocessorerror: ((ev: Event) => void) | null;
    connect: () => void;
    disconnect: () => void;
  } | null = null;
  const addModuleCalls: string[] = [];

  const mockNode = () => ({
    connect: vi.fn(),
    disconnect: vi.fn(),
  });

  const fakeCtx = {
    sampleRate: deviceRate,
    state: 'suspended' as AudioContextState,
    destination: mockNode(),
    audioWorklet: {
      addModule: vi.fn(async (url: string) => {
        addModuleCalls.push(url);
        if (opts.addModuleShouldFail) {
          throw new Error('AudioWorklet addModule rejected by test harness');
        }
      }),
    },
    resume: vi.fn(async () => {
      fakeCtx.state = 'running';
    }),
    close: vi.fn(async () => {
      closed = true;
      fakeCtx.state = 'closed';
    }),
    createChannelMerger: vi.fn(() => mockNode()),
    createGain: vi.fn(() => mockNode()),
    createScriptProcessor: vi.fn(() => {
      createdScriptProcessor = true;
      return {
        ...mockNode(),
        onaudioprocess: null,
      };
    }),
  };

  const createWorkletNode = vi.fn((_ctx: AudioContext) => {
    const node = {
      port: {
        onmessage: null as ((ev: MessageEvent<WorkletOutboundMessage>) => void) | null,
        postMessage: (data: unknown) => {
          workletCore?.handleMessage(data);
        },
      },
      onprocessorerror: null as ((ev: Event) => void) | null,
      connect: vi.fn(),
      disconnect: vi.fn(),
    };
    workletCore = new WorkletProcessorCore(deviceRate, (outbound) => {
      node.port.onmessage?.({ data: outbound } as MessageEvent<WorkletOutboundMessage>);
    });
    activeWorkletNode = node;
    return node as unknown as AudioWorkletNode;
  });

  return {
    fakeCtx: fakeCtx as unknown as AudioContext,
    createAudioContext: () => fakeCtx as unknown as AudioContext,
    createWorkletNode,
    getWorkletCore: () => workletCore,
    getActiveWorkletNode: () => activeWorkletNode,
    wasScriptProcessorCreated: () => createdScriptProcessor,
    isClosed: () => closed,
    addModuleCalls,
  };
}

describe('AudioWorklet Migration, 48kHz / 24-bit Standard & Real-Time Validation', () => {
  it('enforces 48,000 Hz sample rate, 24-bit PCM WAV export, float32 internal format, and immutable source asset isolation', async () => {
    expect(PROJECT_SAMPLE_RATE).toBe(48000);
    expect(PROJECT_PCM_BIT_DEPTH).toBe(24);
    expect(PROJECT_INTERNAL_FORMAT).toBe('float32');

    const session = createInitialTascam244Session({ id: 'std-test', cassetteId: 'cas-std' });
    expect(session.sampleRate).toBe(48000);

    // Encode a known 48 kHz stereo sine wave to 24-bit PCM WAV and verify binary header + 24-bit sample integrity
    const n = 4800;
    const chL = new Float32Array(n);
    const chR = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      chL[i] = 0.5 * Math.sin((2 * Math.PI * 1000 * i) / PROJECT_SAMPLE_RATE);
      chR[i] = -0.25 * Math.sin((2 * Math.PI * 1000 * i) / PROJECT_SAMPLE_RATE);
    }
    const buf = encodePcmWav([chL, chR], PROJECT_SAMPLE_RATE, 24);
    const view = new DataView(buf);

    expect(String.fromCharCode(view.getUint8(0), view.getUint8(1), view.getUint8(2), view.getUint8(3))).toBe('RIFF');
    expect(view.getUint16(20, true)).toBe(1); // PCM
    expect(view.getUint16(22, true)).toBe(2); // Stereo
    expect(view.getUint32(24, true)).toBe(48000); // 48,000 Hz
    expect(view.getUint16(32, true)).toBe(6); // blockAlign = 2 ch * 3 bytes (24-bit)
    expect(view.getUint16(34, true)).toBe(24); // 24 bits/sample
    expect(buf.byteLength).toBe(44 + n * 2 * 3);

    // Check 24-bit signed decoding of a non-zero sample matches ~0.5
    const idx = 12; // 12 samples @ 1kHz/48kHz = 0.25 cycle => sin = 1.0 => +0.5
    const off = 44 + idx * 6;
    const b0 = view.getUint8(off);
    const b1 = view.getUint8(off + 1);
    const b2 = view.getUint8(off + 2);
    let s24 = b0 | (b1 << 8) | (b2 << 16);
    if (s24 & 0x800000) s24 -= 0x1000000;
    const norm = s24 / 8388607;
    expect(norm).toBeCloseTo(chL[idx], 4);

    // Verify AudioEngine.importFloat32ToTrack keeps an untouched immutable source asset
    // converted cleanly from 44.1 kHz to 48 kHz while printing DBX/tape onto the cassette medium
    const engine = new AudioEngine();
    const src441 = new Float32Array(44100);
    for (let i = 0; i < src441.length; i++) {
      src441[i] = 0.6 * Math.sin((2 * Math.PI * 1000 * i) / 44100);
    }
    const asset = engine.importFloat32ToTrack(0, src441, 44100, 'Lead 1kHz 44.1k');
    expect(asset.originalSampleRate).toBe(44100);
    expect(asset.projectSampleRate).toBe(48000);
    expect(asset.bitDepth).toBe(24);
    expect(asset.lengthSamples).toBe(48000); // exact 1.000 s duration preserved!
    expect(estimateDominantFreqZeroCrossing(asset.channelData[0], 48000, 1024)).toBeCloseTo(1000, 0);

    // Tape medium receives magnetized/DBX signal (distinct from raw clean source float32)
    let tapePeak = 0;
    for (let i = 1000; i < 4000; i++) {
      tapePeak = Math.max(tapePeak, Math.abs(engine.getTapeMedium().readSample(0, i)));
    }
    expect(tapePeak).toBeGreaterThan(0.01);

    // Render stereo mixdown WAV & confirm it is 48 kHz 24-bit PCM
    const mix = engine.renderStereoMixdown('Test Mixdown 244');
    const mixBuf = await blobToArrayBuffer(mix.wavBlob);
    const mixView = new DataView(mixBuf);
    expect(mixView.getUint32(24, true)).toBe(48000);
    expect(mixView.getUint16(34, true)).toBe(24);
    engine.dispose();
  }, 15000);

  it('converts between 44.1 kHz, 96 kHz, and canonical 48 kHz in StreamingCubicResampler and WorkletProcessorCore without altering pitch or speed', () => {
    const idResamp = new StreamingCubicResampler(48000, 48000);
    expect(idResamp.isIdentity).toBe(true);

    // Direct streaming cubic SRC precision check (44.1 kHz -> 48 kHz -> 44.1 kHz & 96 kHz -> 48 kHz)
    for (const srcRate of [44100, 96000]) {
      const up = new StreamingCubicResampler(srcRate, 48000);
      const total48k = 24000;
      const out48k = new Float32Array(total48k);
      const srcScratch = new Float32Array(1024);
      const dstScratch = new Float32Array(512);
      let written = 0;
      let srcSampleCursor = 0;
      while (written < total48k) {
        const outCount = Math.min(256, total48k - written);
        const needIn = up.computeRequiredInputAdvance(outCount);
        for (let i = 0; i < needIn; i++) {
          srcScratch[i] = 0.5 * Math.sin((2 * Math.PI * 1000 * (srcSampleCursor + i)) / srcRate);
        }
        srcSampleCursor += needIn;
        up.processBlock(srcScratch, needIn, dstScratch, outCount);
        out48k.set(dstScratch.subarray(0, outCount), written);
        written += outCount;
      }
      expect(estimateDominantFreqZeroCrossing(out48k, 48000, 2048)).toBeCloseTo(1000, 0);
    }

    for (const deviceRate of [44100, 96000]) {
      const outbound: WorkletOutboundMessage[] = [];
      const core = new WorkletProcessorCore(deviceRate, (m) => outbound.push(m));
      // Assign CH1 to Bus L (1) -> Track 1 recording & remix monitoring
      const chs = [
        makeChannel(1, { inputSelect: 'mic-line', busLAssign: 1, fader: 0.78 }),
        makeChannel(2, { inputSelect: 'off' }),
        makeChannel(3, { inputSelect: 'off' }),
        makeChannel(4, { inputSelect: 'off' }),
      ];
      core.handleMessage({
        type: 'initState',
        totalLengthMeters: 15 * 60 * TASCAM_244_CASSETTE_FORMAT.nominalSpeedMetersPerSec,
        channels: chs,
        recordingMode: 'sync',
        monitoringMode: 'remix',
        dbxEnabled: false,
        masterFader: 0.8,
        auxReturnGain: 0,
        auxLoopback: false,
        phonesLevel: 0.75,
        availablePhysicalInputs: 1,
        cassetteProfile: {
          formulationId: 'tdk-sa',
          biasOffset: 0.5,
          coercivityRetention: 1,
          defects: [],
        },
        transportSnapshot: core.getTransport().getSnapshot(),
        universalRouting: createDefaultUniversalRoutingConfig(TASCAM_244_CAPABILITIES),
      });
      core.handleMessage({ type: 'record' });

      // Feed 0.8 seconds of 1000 Hz sine at deviceRate across variable block sizes
      const totalDeviceSamples = Math.floor(deviceRate * 0.8);
      const renderedMonitor = new Float32Array(totalDeviceSamples);
      const outL = new Float32Array(512);
      const outR = new Float32Array(512);
      const in0 = new Float32Array(512);
      const empty = new Float32Array(512);

      let offset = 0;
      const varBlocks = [128, 256, 173, 384];
      let bIdx = 0;
      while (offset < totalDeviceSamples) {
        const bs = Math.min(varBlocks[bIdx % varBlocks.length], totalDeviceSamples - offset);
        bIdx++;
        for (let i = 0; i < bs; i++) {
          const sampleIdx = offset + i;
          in0[i] = 0.35 * Math.sin((2 * Math.PI * 1000 * sampleIdx) / deviceRate);
        }
        core.process([in0, empty, empty, empty], outL, outR, bs);
        renderedMonitor.set(outL.subarray(0, bs), offset);
        offset += bs;
      }

      // 1) Monitor output at deviceRate must preserve exact 1000 Hz frequency
      const monitorFreq = estimateDominantFreqZeroCrossing(renderedMonitor, deviceRate, Math.floor(deviceRate * 0.15));
      expect(monitorFreq).toBeGreaterThan(994);
      expect(monitorFreq).toBeLessThan(1006);

      // 2) Recorded track on canonical 48,000 Hz sparse tape must ALSO be 1000 Hz (after capstan startup ramp) & ~0.8s long!
      const expected48kSamples = Math.round(0.8 * 48000);
      const tapeSlice = new Float32Array(expected48kSamples);
      const tape = core.getTape();
      for (let i = 0; i < expected48kSamples; i++) {
        tapeSlice[i] = tape.readSample(0, i);
      }
      const tapeFreq = estimateDominantFreqZeroCrossing(tapeSlice, 48000, 18000);
      expect(tapeFreq).toBeGreaterThan(994);
      expect(tapeFreq).toBeLessThan(1006);
      expect(rms(tapeSlice, 18000, 32000)).toBeGreaterThan(0.01);

      // Offline Blackman-sinc SRC also preserves 1000 Hz between 48k -> 44.1k
      const back = resampleFloat32Sinc(tapeSlice.subarray(18000, 31000), 48000, 44100);
      expect(estimateDominantFreqZeroCrossing(back, 44100, 512)).toBeCloseTo(1000, 0);
    }
  });

  it('loads AudioWorklet as primary engine (never ScriptProcessor), recovers from DSP/worklet faults, and disposes resources', async () => {
    // A) Primary AudioWorklet path succeeds & disposes cleanly
    const harness = createMockWebAudioHarness({ deviceSampleRate: 48000 });
    const engine = new AudioEngine(undefined, {
      createAudioContext: harness.createAudioContext,
      createWorkletNode: harness.createWorkletNode,
      workletModuleUrl: '/mock/tascam244Worklet.js',
    });

    engine.resetToDemoCassette();
    const ch0 = engine.getSnapshot().session.mixer.channels[0];
    engine.updateChannel(0, { ...ch0, fader: 0.75 });
    engine.setMasterFader(0.75);
    engine.setPhonesLevel(0.75);
    await engine.play();
    expect(harness.addModuleCalls).toEqual(['/mock/tascam244Worklet.js']);
    expect(harness.wasScriptProcessorCreated()).toBe(false);
    expect(engine.getAudioBackendStatus().backend).toBe('audioworklet');
    expect(engine.getSnapshot().audioBackend).toBe('audioworklet');

    // Run live worklet DSP blocks from the AudioWorklet thread
    const core = harness.getWorkletCore()!;
    expect(core).not.toBeNull();
    const outL = new Float32Array(128);
    const outR = new Float32Array(128);
    const zeroIn = new Float32Array(128);
    for (let b = 0; b < 30; b++) {
      expect(core.process([zeroIn, zeroIn, zeroIn, zeroIn], outL, outR, 128)).toBe(true);
    }
    expect(rms(outL) + rms(outR)).toBeGreaterThan(0.005);

    // Inject worklet DSP error -> core isolates, resets DSP, emits recovered error, and continues outputting finite audio
    engine.injectWorkletTestError('Fallo simulado DSP');
    core.process([zeroIn, zeroIn, zeroIn, zeroIn], outL, outR, 128);
    expect(engine.getAudioBackendStatus().workletErrorCount).toBe(1);
    expect(engine.getAudioBackendStatus().workletError).toContain('Fallo simulado DSP');
    expect(core.process([zeroIn, zeroIn, zeroIn, zeroIn], outL, outR, 128)).toBe(true);
    expect(Number.isFinite(outL[0])).toBe(true);

    // Cleanly dispose AudioWorklet engine and verify core stops & resources close
    engine.dispose();
    expect(harness.isClosed()).toBe(true);
    expect(core.isDisposed()).toBe(true);
    expect(core.process([zeroIn, zeroIn, zeroIn, zeroIn], outL, outR, 128)).toBe(false);

    // B) Browser onprocessorerror gracefully transitions to ScriptProcessor compatibility node
    const crashHarness = createMockWebAudioHarness({ deviceSampleRate: 48000 });
    const crashEngine = new AudioEngine(undefined, {
      createAudioContext: crashHarness.createAudioContext,
      createWorkletNode: crashHarness.createWorkletNode,
      workletModuleUrl: '/mock/tascam244Worklet.js',
    });
    await crashEngine.ensureAudioContext();
    expect(crashHarness.wasScriptProcessorCreated()).toBe(false);
    crashHarness.getActiveWorkletNode()?.onprocessorerror?.(new Event('processorerror'));
    expect(crashHarness.wasScriptProcessorCreated()).toBe(true);
    expect(crashEngine.getAudioBackendStatus().backend).toBe('scriptprocessor-fallback');
    crashEngine.dispose();

    // C) Explicit ScriptProcessor fallback ONLY when addModule is rejected
    const fallbackHarness = createMockWebAudioHarness({
      deviceSampleRate: 44100,
      addModuleShouldFail: true,
    });
    const fallbackEngine = new AudioEngine(undefined, {
      createAudioContext: fallbackHarness.createAudioContext,
      createWorkletNode: fallbackHarness.createWorkletNode,
      workletModuleUrl: '/mock/fail.js',
    });
    await fallbackEngine.ensureAudioContext();
    expect(fallbackHarness.wasScriptProcessorCreated()).toBe(true);
    expect(fallbackEngine.getAudioBackendStatus().backend).toBe('scriptprocessor-fallback');
    fallbackEngine.dispose();
  }, 15000);

  it('preserves channel independence, universal routing, shared FX return, PDC, click-free sweeps, and matches renderKernelOffline in WorkletProcessorCore', () => {
    const lengthMeters = 30 * TASCAM_244_CASSETTE_FORMAT.nominalSpeedMetersPerSec;
    const tape = new SparseTapeMedium(lengthMeters, TASCAM_244_CASSETTE_FORMAT.nominalSpeedMetersPerSec, 48000);

    // Print distinct tones on Track 1 (440 Hz) and Track 2 (880 Hz)
    for (let i = 0; i < 48000 * 2; i++) {
      tape.writeSample(0, i, 0.08 * Math.sin((2 * Math.PI * 440 * i) / 48000));
      tape.writeSample(1, i, 0.08 * Math.sin((2 * Math.PI * 880 * i) / 48000));
    }

    const routingCfg = createDefaultUniversalRoutingConfig(TASCAM_244_CAPABILITIES);
    // Track 1: Tape Saturator insert
    const ch1Slot = routingCfg.processorSlots.find((s) => s.id === 'slot-ch1-access')!;
    ch1Slot.processorType = 'tape-saturator';
    ch1Slot.bypassed = false;
    ch1Slot.params = { drive: 3.5, tone: 0.4, mix: 1.0, outputTrim: 1.0 };

    // Track 2: Independent Opto Compressor insert
    const ch2Slot = routingCfg.processorSlots.find((s) => s.id === 'slot-ch2-access')!;
    ch2Slot.processorType = 'opto-compressor';
    ch2Slot.bypassed = false;
    ch2Slot.params = { thresholdDb: -18, ratio: 4, attackMs: 5, releaseMs: 80, makeupDb: 3, mix: 1.0 };

    // Enable Master Saturator + add Soft Limiter with lookahead latency for parallel PDC test
    const mSat = routingCfg.processorSlots.find((s) => s.id === 'slot-master-sat')!;
    mSat.bypassed = false;

    routingCfg.processorSlots.push({
      id: 'slot-sub1-lim',
      label: 'Subgroup Lookahead Limiter',
      processorType: 'soft-limiter',
      bypassed: false,
      params: { thresholdMult: 1.5, lookaheadMs: 2.0, releaseMs: 60 },
    });
    const sub1 = routingCfg.buses.find((b) => b.id === 'subgroup-1')!;
    sub1.insertSlotIds.push('slot-sub1-lim');

    // Both channels send to shared FX-1 Spring Reverb AND Channel 1 sends to Subgroup 1 (latency-bearing parallel path)
    routingCfg.connections.push({
      id: 'send-ch1-fx1',
      type: 'send',
      sourceNodeId: 'ch-1',
      destinationNodeId: 'fx-bus-1',
      signalType: 'audio',
      channelFormat: 'mono',
      conversionMode: 'mono-to-stereo-pan',
      enabled: true,
      virtualExternal: true,
      params: { gain: 0.45, pan: 0, preFader: false, insertTap: 'post-insert' },
    });
    routingCfg.connections.push({
      id: 'send-ch2-fx1',
      type: 'send',
      sourceNodeId: 'ch-2',
      destinationNodeId: 'fx-bus-1',
      signalType: 'audio',
      channelFormat: 'mono',
      conversionMode: 'mono-to-stereo-pan',
      enabled: true,
      virtualExternal: true,
      params: { gain: 0.35, pan: 0, preFader: false, insertTap: 'post-insert' },
    });
    routingCfg.connections.push({
      id: 'send-ch1-sub1',
      type: 'send',
      sourceNodeId: 'ch-1',
      destinationNodeId: 'subgroup-1',
      signalType: 'audio',
      channelFormat: 'mono',
      conversionMode: 'mono-to-stereo-pan',
      enabled: true,
      virtualExternal: true,
      params: { gain: 0.4, pan: 0, preFader: false, insertTap: 'post-insert' },
    });

    const channels = [
      makeChannel(1, { fader: 0.72, pan: -0.4, busLAssign: 1 }),
      makeChannel(2, { fader: 0.72, pan: 0.4, busRAssign: 2 }),
      makeChannel(3, { inputSelect: 'off' }),
      makeChannel(4, { inputSelect: 'off' }),
    ];

    // 1) Offline reference via Tascam244DspKernel
    const offTransport = new TransportEngine(lengthMeters);
    const offKernel = new Tascam244DspKernel(48000, tape, offTransport);
    offKernel.setMonitoringMode('remix');
    offKernel.setDbxEnabled(false);
    offKernel.setMasterFader(0.8, true);
    offKernel.setAuxReturnGain(0, true);
    offKernel.setPhonesLevel(0.75, true);
    offKernel.setUniversalRoutingConfig(routingCfg, true);
    channels.forEach((c, idx) => offKernel.setChannelState(idx, c, true));
    offTransport.pressPlay();
    const totalSamples = 24000;
    const offlineRendered = renderKernelOffline({ kernel: offKernel, totalSamples, blockSize: 256 });

    // 2) Real-time WorkletProcessorCore at 48 kHz with variable block sizes!
    const core = new WorkletProcessorCore(48000, () => {}, lengthMeters);
    core.handleMessage({
      type: 'initState',
      totalLengthMeters: lengthMeters,
      channels,
      recordingMode: 'sync',
      monitoringMode: 'remix',
      dbxEnabled: false,
      masterFader: 0.8,
      auxReturnGain: 0,
      auxLoopback: false,
      phonesLevel: 0.75,
      availablePhysicalInputs: 4,
      cassetteProfile: {
        formulationId: 'tdk-sa',
        biasOffset: 0.5,
        coercivityRetention: 1,
        defects: [],
      },
      transportSnapshot: new TransportEngine(lengthMeters).getSnapshot(),
      universalRouting: routingCfg,
      chunks: serializeTapeMediumToChunks(tape, 3, 48000),
    });
    core.handleMessage({ type: 'play' });

    const rtL = new Float32Array(totalSamples);
    const rtR = new Float32Array(totalSamples);
    const blkL = new Float32Array(1024);
    const blkR = new Float32Array(1024);
    const zero = new Float32Array(1024);
    const sizes = [64, 128, 333, 512, 1024];
    let pos = 0;
    let si = 0;
    while (pos < totalSamples) {
      const bs = Math.min(sizes[si % sizes.length], totalSamples - pos);
      si++;
      core.process([zero, zero, zero, zero], blkL, blkR, bs);
      rtL.set(blkL.subarray(0, bs), pos);
      rtR.set(blkR.subarray(0, bs), pos);
      pos += bs;
    }

    // Real-time AudioWorklet execution must match OfflineRenderer accurately across variable blocks!
    let maxDiff = 0;
    for (let i = 0; i < totalSamples; i++) {
      maxDiff = Math.max(maxDiff, Math.abs(rtL[i] - offlineRendered.left[i]), Math.abs(rtR[i] - offlineRendered.right[i]));
    }
    expect(maxDiff).toBeLessThan(1e-5);
    expect(core.getKernel().routingEngine.getMaxParallelLatencySamples()).toBeGreaterThan(0);

    // 3) Click-free live parameter automation sweep across blocks
    let maxStepDelta = 0;
    let prevSample = rtL[totalSamples - 1];
    for (let step = 0; step < 20; step++) {
      core.handleMessage({
        type: 'channel',
        index: 0,
        params: { ...channels[0], fader: step % 2 === 0 ? 0.95 : 0.15 },
      });
      core.process([zero, zero, zero, zero], blkL, blkR, 128);
      for (let i = 0; i < 128; i++) {
        maxStepDelta = Math.max(maxStepDelta, Math.abs(blkL[i] - prevSample));
        prevSample = blkL[i];
      }
    }
    expect(maxStepDelta).toBeLessThan(0.25); // Smooth parameter ramp without clicks or jumps!
  });

  it('sustains prolonged >60s continuous real-time processing without NaN, Infinity, glitches, or memory exhaustion', () => {
    const lengthMeters = 120 * TASCAM_244_CASSETTE_FORMAT.nominalSpeedMetersPerSec;
    const core = new WorkletProcessorCore(48000, () => {}, lengthMeters);
    const routingCfg = createDefaultUniversalRoutingConfig(TASCAM_244_CAPABILITIES);
    const ch1Slot = routingCfg.processorSlots.find((s) => s.id === 'slot-ch1-access')!;
    ch1Slot.processorType = 'bbd-delay';
    ch1Slot.bypassed = false;

    const channels = [
      makeChannel(1, { inputSelect: 'mic-line', busLAssign: 1, fader: 0.72 }),
      makeChannel(2, { inputSelect: 'off' }),
      makeChannel(3, { inputSelect: 'off' }),
      makeChannel(4, { inputSelect: 'off' }),
    ];
    core.handleMessage({
      type: 'initState',
      totalLengthMeters: lengthMeters,
      channels,
      recordingMode: 'sync',
      monitoringMode: 'remix',
      dbxEnabled: true,
      masterFader: 0.78,
      auxReturnGain: 0.25,
      auxLoopback: false,
      phonesLevel: 0.75,
      availablePhysicalInputs: 1,
      cassetteProfile: {
        formulationId: 'tdk-sa',
        biasOffset: 0.5,
        coercivityRetention: 1,
        defects: [],
      },
      transportSnapshot: core.getTransport().getSnapshot(),
      universalRouting: routingCfg,
    });
    core.handleMessage({ type: 'play' });

    const blockSize = 512;
    const in0 = new Float32Array(blockSize);
    const empty = new Float32Array(blockSize);
    const outL = new Float32Array(blockSize);
    const outR = new Float32Array(blockSize);

    // 62 seconds @ 48,000 Hz = 2,976,000 samples (~5,813 audio blocks)
    const totalBlocks = 5820;
    let nonFiniteCount = 0;
    let maxPeak = 0;
    for (let b = 0; b < totalBlocks; b++) {
      for (let i = 0; i < blockSize; i++) {
        const s = b * blockSize + i;
        in0[i] = 0.22 * Math.sin((2 * Math.PI * 330 * s) / 48000);
      }
      const alive = core.process([in0, empty, empty, empty], outL, outR, blockSize);
      expect(alive).toBe(true);
      for (let i = 0; i < blockSize; i++) {
        if (!Number.isFinite(outL[i]) || !Number.isFinite(outR[i])) {
          nonFiniteCount += 1;
        }
        maxPeak = Math.max(maxPeak, Math.abs(outL[i]), Math.abs(outR[i]));
      }
    }

    expect(nonFiniteCount).toBe(0);
    expect(maxPeak).toBeGreaterThan(0.02);
    expect(maxPeak).toBeLessThan(10.0);
    expect(core.getErrorCount()).toBe(0);
  }, 45000);

  it('keeps main-thread kernel lazy under AudioWorklet, skips redundant chunk transfers on mix/FX edits, and validates block tape I/O & telemetry reuse', async () => {
    // 1. Block tape read/write across chunk boundaries + full-chunk erase deallocation
    const lengthMeters = 30 * TASCAM_244_CASSETTE_FORMAT.nominalSpeedMetersPerSec;
    const tape = new SparseTapeMedium(
      lengthMeters,
      TASCAM_244_CASSETTE_FORMAT.nominalSpeedMetersPerSec,
      PROJECT_SAMPLE_RATE
    );
    const spanLen = 4096;
    const srcBlock = new Float32Array(spanLen);
    for (let i = 0; i < spanLen; i++) {
      srcBlock[i] = 0.25 * Math.sin(i * 0.03);
    }
    const crossBoundaryStart = 48000 * 4 - 1024;
    tape.writeBlock(0, crossBoundaryStart, srcBlock, spanLen);
    expect(tape.getAllocatedChunkCount(0)).toBe(2);

    const readBack = new Float32Array(spanLen + 20);
    tape.readBlock(0, crossBoundaryStart - 10, readBack, readBack.length);
    for (let i = 0; i < 10; i++) expect(readBack[i]).toBe(0);
    for (let i = 0; i < spanLen; i++) expect(readBack[i + 10]).toBeCloseTo(srcBlock[i], 6);
    for (let i = spanLen + 10; i < readBack.length; i++) expect(readBack[i]).toBe(0);

    // Pure-zero writeBlock on unallocated track allocates 0 chunks
    tape.writeBlock(1, 0, new Float32Array(1024), 1024);
    expect(tape.getAllocatedChunkCount(1)).toBe(0);

    // Full-chunk zero erase frees chunk buffer completely
    tape.eraseRange(0, 0, 48000 * 4, 0);
    expect(tape.getAllocatedChunkCount(0)).toBe(1);

    // 2. Lazy kernel under AudioWorklet + non-magnetic updates send zero tape chunks
    const postedTypes: Array<{ type: string; hasChunks: boolean; trackIndices?: number[] }> = [];
    const harness = createMockWebAudioHarness({ deviceSampleRate: 48000 });
    const wrappedCreateWorklet = (ctx: AudioContext) => {
      const node = harness.createWorkletNode(ctx);
      const origPost = node.port.postMessage.bind(node.port);
      node.port.postMessage = (data: unknown) => {
        const msg = data as { type: string; binaryChunks?: Array<{ trackIndex: number }> };
        postedTypes.push({
          type: msg.type,
          hasChunks: Boolean(msg.binaryChunks && msg.binaryChunks.length > 0),
          trackIndices: msg.binaryChunks
            ? Array.from(new Set(msg.binaryChunks.map((c) => c.trackIndex)))
            : undefined,
        });
        origPost(data);
      };
      return node;
    };

    const engine = new AudioEngine(undefined, {
      createAudioContext: harness.createAudioContext,
      createWorkletNode: wrappedCreateWorklet,
      workletModuleUrl: '/mock/tascam244Worklet.js',
    });
    expect((engine as unknown as { kernel: unknown }).kernel).toBeNull();
    engine.resetToDemoCassette();
    expect((engine as unknown as { kernel: unknown }).kernel).toBeNull();

    await engine.ensureAudioContext();
    expect((engine as unknown as { kernel: unknown }).kernel).toBeNull();
    expect(postedTypes.filter((p) => p.type === 'initState' && p.hasChunks).length).toBe(1);

    postedTypes.length = 0;
    const ch0 = engine.getSnapshot().session.mixer.channels[0];
    engine.updateChannel(0, { ...ch0, fader: 0.45 });
    engine.setMasterFader(0.65);
    engine.setAuxReturnGain(0.3);
    engine.setChannelAccessInsert(0, 'tape-saturator');
    engine.updateUniversalSlotParams('slot-ch1-access', { drive: 2.2 }, false);
    engine.setCassetteFormulation('maxell-udxl-ii');
    expect(postedTypes.every((p) => !p.hasChunks)).toBe(true);

    // Single-track import only transfers that track's chunks (not all 4 tracks)
    postedTypes.length = 0;
    const monoTone = new Float32Array(24000);
    for (let i = 0; i < monoTone.length; i++) monoTone[i] = 0.4 * Math.sin(i * 0.05);
    engine.importFloat32ToTrack(2, monoTone, 48000, 'Solo Pista 3');
    const chunkTransfers = postedTypes.filter((p) => p.hasChunks);
    expect(chunkTransfers.length).toBe(1);
    expect(chunkTransfers[0].type).toBe('loadTapeChunks');
    expect(chunkTransfers[0].trackIndices).toEqual([2]);

    // Transition to ScriptProcessor fallback lazily instantiates main-thread kernel cleanly
    harness.getActiveWorkletNode()?.onprocessorerror?.(new Event('processorerror'));
    expect((engine as unknown as { kernel: unknown }).kernel).not.toBeNull();
    expect(engine.getAudioBackendStatus().backend).toBe('scriptprocessor-fallback');

    // 3. fillTelemetrySnapshot & getTelemetrySnapshot reuse cached snapshots without breaking value isolation
    const kernel = (engine as unknown as { kernel: Tascam244DspKernel }).kernel;
    const cached1 = kernel.getTelemetrySnapshot();
    const cached2 = kernel.getTelemetrySnapshot();
    expect(cached2).toBe(cached1);
    const targetSnap = createIdleTelemetrySnapshot();
    const returnedRef = kernel.fillTelemetrySnapshot(targetSnap);
    expect(returnedRef).toBe(targetSnap);
    expect(targetSnap).toEqual(kernel.getTelemetrySnapshot());

    engine.dispose();
  }, 15000);

  it('reuses EngineLiveTelemetry, TransportSnapshot, and ReelGeometry when unchanged, double-buffers safely on changes, and suppresses settled stationary telemetry', async () => {
    const telemetryOutboundCount = { count: 0 };
    const harness = createMockWebAudioHarness({ deviceSampleRate: 48000 });
    const wrappedCreateWorklet = (ctx: AudioContext) => {
      const node = harness.createWorkletNode(ctx);
      const origOnMsg = node.port.onmessage;
      void origOnMsg;
      return node;
    };

    const engine = new AudioEngine(undefined, {
      createAudioContext: harness.createAudioContext,
      createWorkletNode: wrappedCreateWorklet,
      workletModuleUrl: '/mock/tascam244Worklet.js',
    });

    // Stationary getLiveTelemetry() reuses identical references (0 allocations)
    const idleLive1 = engine.getLiveTelemetry();
    const idleLive2 = engine.getLiveTelemetry();
    expect(idleLive2).toBe(idleLive1);
    expect(idleLive2.telemetry).toBe(idleLive1.telemetry);
    expect(idleLive2.transport).toBe(idleLive1.transport);
    expect(idleLive2.reelGeometry).toBe(idleLive1.reelGeometry);

    const receivedSnapshots: ReturnType<AudioEngine['getLiveTelemetry']>[] = [];
    const unsubscribe = engine.subscribeLiveTelemetry((live) => {
      receivedSnapshots.push(live);
    });

    await engine.ensureAudioContext();
    const core = harness.getWorkletCore()!;
    expect(core).not.toBeNull();

    // Tap outbound messages from core while preserving harness routing
    const node = harness.getActiveWorkletNode()!;
    const origOnMessage = node.port.onmessage!;
    node.port.onmessage = (ev) => {
      if (ev.data?.type === 'telemetry') {
        telemetryOutboundCount.count += 1;
      }
      origOnMessage(ev);
    };

    const zeroIn = new Float32Array(512);
    const outL = new Float32Array(512);
    const outR = new Float32Array(512);

    // Settled STOP state: emits 1 initial idle frame then suppresses duplicate stationary frames
    telemetryOutboundCount.count = 0;
    for (let i = 0; i < 16; i++) {
      core.process([zeroIn, zeroIn, zeroIn, zeroIn], outL, outR, 512);
    }
    expect(telemetryOutboundCount.count).toBe(1);

    // RECORD_READY stationary state: transitions to 0.55 head engagement, then suppresses further stationary frames
    core.handleMessage({ type: 'recordReady' });
    telemetryOutboundCount.count = 0;
    for (let i = 0; i < 40; i++) {
      core.process([zeroIn, zeroIn, zeroIn, zeroIn], outL, outR, 512);
    }
    const readyMessages = telemetryOutboundCount.count;
    expect(readyMessages).toBeGreaterThan(0);
    expect(readyMessages).toBeLessThan(6);

    // Start PLAY: transport & reelGeometry advance, meters rise, and double-buffered refs alternate cleanly
    receivedSnapshots.length = 0;
    await engine.play();
    for (let i = 0; i < 20; i++) {
      core.process([zeroIn, zeroIn, zeroIn, zeroIn], outL, outR, 512);
    }
    expect(receivedSnapshots.length).toBeGreaterThanOrEqual(2);
    const firstPlay = receivedSnapshots[0];
    const secondPlay = receivedSnapshots[1];
    // References change for React Object.is updates without mutating prior snapshot in-place
    expect(secondPlay).not.toBe(firstPlay);
    expect(secondPlay.transport).not.toBe(firstPlay.transport);
    expect(secondPlay.transport.positionMeters).not.toBe(firstPlay.transport.positionMeters);
    // Double-buffered telemetry wrapper reuses alternating pre-allocated slots (A/B) rather than leaking worklet internals
    const workletInternalTelemetry = (core as unknown as { telemetryMsg: { telemetry: unknown; transport: unknown } }).telemetryMsg;
    expect(secondPlay.telemetry).not.toBe(workletInternalTelemetry.telemetry);
    expect(secondPlay.transport).not.toBe(workletInternalTelemetry.transport);

    unsubscribe();
    engine.dispose();
  }, 15000);

  it('keeps all ScriptProcessor fallback buffers unallocated under AudioWorklet, matches ring resampling bit-for-bit, preserves 48kHz/44.1kHz fallback continuity across ring wraparounds, and frees buffers on dispose', async () => {
    // 1. StreamingCubicResampler circular ring indexing matches contiguous input sample-for-sample across wraparounds
    for (const srcRate of [44100, 48000, 96000]) {
      const lin = new StreamingCubicResampler(srcRate, 48000);
      const ring = new StreamingCubicResampler(srcRate, 48000);
      const outClock = new StreamingCubicResampler(48000, srcRate);
      const total = 16000;
      const ringCap = 1024;
      const ringMask = ringCap - 1;
      const ringBuf = new Float32Array(ringCap);
      let readIdx = 0;
      let count = 2; // 2-sample initial pre-delay matching Worklet & Fallback queues
      const feedBlock = 256;
      const linOut = new Float32Array(1024);
      const ringOut = new Float32Array(1024);
      const linSrc = new Float32Array(feedBlock);
      let sampleCursor = 0;
      let linQueueLen = 2;
      const linQueue = new Float32Array(2048);

      for (let step = 0; step * feedBlock < total; step++) {
        for (let i = 0; i < feedBlock; i++) {
          linSrc[i] = 0.4 * Math.sin((2 * Math.PI * 1000 * (sampleCursor + i)) / srcRate);
        }
        sampleCursor += feedBlock;

        linQueue.set(linSrc, linQueueLen);
        linQueueLen += feedBlock;

        const writeIdx = (readIdx + count) & ringMask;
        const firstLen = Math.min(feedBlock, ringCap - writeIdx);
        ringBuf.set(linSrc.subarray(0, firstLen), writeIdx);
        if (firstLen < feedBlock) {
          ringBuf.set(linSrc.subarray(firstLen, feedBlock), 0);
        }
        count += feedBlock;

        const outInternalCount = outClock.computeRequiredInputAdvance(feedBlock);
        const reqIn = lin.computeRequiredInputAdvance(outInternalCount);
        void ring.computeRequiredInputAdvance(outInternalCount);
        const pullLin = Math.min(reqIn, linQueueLen);
        const pullRing = Math.min(reqIn, count);
        expect(pullRing).toBe(pullLin);

        lin.processBlock(linQueue, pullLin, linOut, outInternalCount);
        if (linQueueLen - pullLin > 0) {
          linQueue.copyWithin(0, pullLin, linQueueLen);
        }
        linQueueLen -= pullLin;

        ring.processBlock(ringBuf, pullRing, ringOut, outInternalCount, readIdx, ringMask);
        readIdx = (readIdx + pullRing) & ringMask;
        count -= pullRing;

        for (let i = 0; i < outInternalCount; i++) {
          expect(ringOut[i]).toBe(linOut[i]);
        }
      }
    }

    // 2. Active AudioWorklet allocates zero ScriptProcessor fallback buffers/queues/scratches
    const workletHarness = createMockWebAudioHarness({ deviceSampleRate: 48000 });
    const awEngine = new AudioEngine(undefined, {
      createAudioContext: workletHarness.createAudioContext,
      createWorkletNode: workletHarness.createWorkletNode,
      workletModuleUrl: '/mock/tascam244Worklet.js',
    });
    const inspectFields = (eng: AudioEngine) =>
      eng as unknown as {
        kernel: unknown;
        fallbackProcessorNode: unknown;
        fallbackTelemetryScratch: unknown;
        fallbackIdentityInputs: unknown;
        fallbackSilentInput: unknown;
        fallbackInResamplers: unknown;
        fallbackOutResamplerL: unknown;
        fallbackOutResamplerR: unknown;
        fallbackInQueue: unknown;
        fallbackInRingReadIdx: unknown;
        fallbackInRingCount: unknown;
        fallbackResampIn: unknown;
        fallbackOutL: unknown;
        fallbackOutR: unknown;
      };

    const preInit = inspectFields(awEngine);
    expect(preInit.kernel).toBeNull();
    expect(preInit.fallbackProcessorNode).toBeNull();
    expect(preInit.fallbackTelemetryScratch).toBeNull();
    expect(preInit.fallbackIdentityInputs).toBeNull();
    expect(preInit.fallbackSilentInput).toBeNull();
    expect(preInit.fallbackInResamplers).toBeNull();
    expect(preInit.fallbackInQueue).toBeNull();
    expect(preInit.fallbackInRingReadIdx).toBeNull();
    expect(preInit.fallbackInRingCount).toBeNull();

    await awEngine.ensureAudioContext();
    await awEngine.play();
    const core = workletHarness.getWorkletCore()!;
    core.process([new Float32Array(256), new Float32Array(256), new Float32Array(256), new Float32Array(256)], new Float32Array(256), new Float32Array(256), 256);

    const activeAw = inspectFields(awEngine);
    expect(activeAw.kernel).toBeNull();
    expect(activeAw.fallbackProcessorNode).toBeNull();
    expect(activeAw.fallbackTelemetryScratch).toBeNull();
    expect(activeAw.fallbackIdentityInputs).toBeNull();
    expect(activeAw.fallbackSilentInput).toBeNull();
    expect(activeAw.fallbackInResamplers).toBeNull();
    expect(activeAw.fallbackOutResamplerL).toBeNull();
    expect(activeAw.fallbackOutResamplerR).toBeNull();
    expect(activeAw.fallbackInQueue).toBeNull();
    expect(activeAw.fallbackInRingReadIdx).toBeNull();
    expect(activeAw.fallbackInRingCount).toBeNull();
    expect(activeAw.fallbackResampIn).toBeNull();
    expect(activeAw.fallbackOutL).toBeNull();
    expect(activeAw.fallbackOutR).toBeNull();
    awEngine.dispose();

    // 3. ScriptProcessor fallback at 48 kHz (identity) and 44.1 kHz (ring-resampling past >2x 8192 ring wraparound)
    for (const rate of [48000, 44100]) {
      const captured: {
        proc: { onaudioprocess: ((ev: AudioProcessingEvent) => void) | null } | null;
      } = { proc: null };
      const mockNode = () => ({ connect: vi.fn(), disconnect: vi.fn() });
      const ctx = {
        sampleRate: rate,
        state: 'running' as AudioContextState,
        destination: mockNode(),
        audioWorklet: {
          addModule: vi.fn(async () => {
            throw new Error('force fallback');
          }),
        },
        resume: vi.fn(async () => {}),
        close: vi.fn(async () => {}),
        createChannelMerger: vi.fn(() => mockNode()),
        createGain: vi.fn(() => mockNode()),
        createScriptProcessor: vi.fn(() => {
          const node = { ...mockNode(), onaudioprocess: null as ((ev: AudioProcessingEvent) => void) | null };
          captured.proc = node;
          return node;
        }),
      };

      const fbEngine = new AudioEngine(undefined, {
        createAudioContext: () => ctx as unknown as AudioContext,
        workletModuleUrl: '/mock/reject.js',
      });
      fbEngine.insertNewBlankCassette({ label: 'FB Ring Test', formulationId: 'tdk-sa', lengthCode: 'C-60' });
      await fbEngine.ensureAudioContext();
      expect(fbEngine.getAudioBackendStatus().backend).toBe('scriptprocessor-fallback');
      expect(captured.proc?.onaudioprocess).not.toBeNull();

      const fbFields = inspectFields(fbEngine);
      if (rate === 48000) {
        expect(fbFields.fallbackIdentityInputs).not.toBeNull();
        expect(fbFields.fallbackInResamplers).toBeNull();
        expect(fbFields.fallbackInQueue).toBeNull();
      } else {
        expect(fbFields.fallbackIdentityInputs).toBeNull();
        expect(fbFields.fallbackInResamplers).not.toBeNull();
        expect(fbFields.fallbackInQueue).not.toBeNull();
      }

      fbEngine.setAvailablePhysicalInputs(1);
      fbEngine.setMasterFader(0.75);
      fbEngine.setPhonesLevel(0.75);
      const channelsSnap = fbEngine.getSnapshot().session.mixer.channels;
      fbEngine.updateChannel(0, { ...channelsSnap[0], inputSelect: 'mic-line', busLAssign: 1, fader: 0.8 });
      for (let ch = 1; ch < 4; ch++) {
        fbEngine.updateChannel(ch, { ...channelsSnap[ch], inputSelect: 'off' });
      }
      fbEngine.setDbxEnabled(false);
      await fbEngine.startOrPunchInRecord();

      const blocks = 24; // 24 * 1024 = 24,576 samples (> 3x 8192 ring buffer wraparound)
      const blockSize = 1024;
      const renderedOutL = new Float32Array(blocks * blockSize);
      const in0 = new Float32Array(blockSize);
      const outL = new Float32Array(blockSize);
      const outR = new Float32Array(blockSize);

      for (let b = 0; b < blocks; b++) {
        for (let i = 0; i < blockSize; i++) {
          in0[i] = 0.25 * Math.sin((2 * Math.PI * 1000 * (b * blockSize + i)) / rate);
        }
        captured.proc!.onaudioprocess!({
          inputBuffer: {
            numberOfChannels: 1, // exercise partial input channel count -> zero pad ch 1..3
            getChannelData: () => in0,
          },
          outputBuffer: {
            numberOfChannels: 2,
            getChannelData: (ch: number) => (ch === 0 ? outL : outR),
          },
        } as unknown as AudioProcessingEvent);
        renderedOutL.set(outL, b * blockSize);
      }

      const freq = estimateDominantFreqZeroCrossing(renderedOutL, rate, Math.floor(rate * 0.15));
      expect(freq).toBeGreaterThan(994);
      expect(freq).toBeLessThan(1006);
      expect(rms(renderedOutL, Math.floor(rate * 0.15))).toBeGreaterThan(0.01);

      const telemetry = fbEngine.getLiveTelemetry();
      expect(telemetry.telemetry.masterLevelL).toBeGreaterThan(0);

      fbEngine.stop();
      fbEngine.dispose();

      const disposedFields = inspectFields(fbEngine);
      expect(disposedFields.kernel).toBeNull();
      expect(disposedFields.fallbackProcessorNode).toBeNull();
      expect(disposedFields.fallbackTelemetryScratch).toBeNull();
      expect(disposedFields.fallbackIdentityInputs).toBeNull();
      expect(disposedFields.fallbackSilentInput).toBeNull();
      expect(disposedFields.fallbackInResamplers).toBeNull();
      expect(disposedFields.fallbackInQueue).toBeNull();
      expect(disposedFields.fallbackInRingReadIdx).toBeNull();
      expect(disposedFields.fallbackInRingCount).toBeNull();
      expect(disposedFields.fallbackResampIn).toBeNull();
      expect(disposedFields.fallbackOutL).toBeNull();
      expect(disposedFields.fallbackOutR).toBeNull();
    }
  }, 15000);

  it('seeks transport and worklet/fallback position cleanly via seekToMeters without corrupting active recordings', async () => {
    // 1) AudioWorklet backend: STOP seek, PLAY seek, and RECORD punch-out + seek
    const harness = createMockWebAudioHarness({ deviceSampleRate: 48000 });
    const engine = new AudioEngine(undefined, {
      createAudioContext: harness.createAudioContext,
      createWorkletNode: harness.createWorkletNode,
      workletModuleUrl: '/mock/tascam244Worklet.js',
    });
    engine.insertNewBlankCassette({ label: 'Seek Test', formulationId: 'tdk-sa', lengthCode: 'C-60' });
    await engine.ensureAudioContext();
    const core = harness.getWorkletCore()!;

    // Seek in STOP preserves STOP and clamps bounds
    engine.seekToMeters(4.5);
    expect(engine.getSnapshot().session.transport.state).toBe('STOP');
    expect(engine.getSnapshot().session.transport.positionMeters).toBeCloseTo(4.5, 5);
    expect(engine.getLiveTelemetry().transport.positionMeters).toBeCloseTo(4.5, 5);
    expect(core.getTransport().getSnapshot().positionMeters).toBeCloseTo(4.5, 5);

    engine.seekToMeters(-10);
    expect(engine.getSnapshot().session.transport.positionMeters).toBe(0);

    // Seek during PLAY preserves PLAY state immediately and syncs worklet playback position
    await engine.play();
    expect(engine.getSnapshot().session.transport.state).toBe('PLAY');

    const zeroIn = new Float32Array(512);
    const outL = new Float32Array(512);
    const outR = new Float32Array(512);
    for (let i = 0; i < 30; i++) {
      core.process([zeroIn, zeroIn, zeroIn, zeroIn], outL, outR, 512);
    }
    expect(engine.getSnapshot().session.transport.state).toBe('PLAY');

    engine.seekToMeters(2.25);
    expect(engine.getSnapshot().session.transport.state).toBe('PLAY');
    expect(engine.getSnapshot().session.transport.positionMeters).toBeCloseTo(2.25, 5);
    expect(core.getTransport().getSnapshot().positionMeters).toBeCloseTo(2.25, 5);
    expect(core.getTransport().getSnapshot().state).toBe('PLAY');

    // Seek during RECORD safely finalizes active recording region and punches out to PLAY
    const channels = engine.getSnapshot().session.mixer.channels;
    engine.updateChannel(0, { ...channels[0], inputSelect: 'mic-line', busLAssign: 1 });
    engine.seekToMeters(1.0);
    const recRes = await engine.startOrPunchInRecord();
    expect(recRes.ok).toBe(true);
    expect(engine.getSnapshot().session.transport.state).toBe('RECORD');

    for (let i = 0; i < 12; i++) {
      core.process([zeroIn, zeroIn, zeroIn, zeroIn], outL, outR, 512);
    }

    engine.seekToMeters(6.0);
    const postSeekSnap = engine.getSnapshot();
    expect(postSeekSnap.session.transport.state).toBe('PLAY');
    expect(postSeekSnap.session.transport.positionMeters).toBeCloseTo(6.0, 5);
    expect(postSeekSnap.session.tracks[0].recordings.length).toBeGreaterThanOrEqual(1);
    const reg = postSeekSnap.session.tracks[0].recordings[0];
    expect(reg.startPosition).toBeCloseTo(1.0, 3);
    expect(reg.endPosition).toBeLessThan(2.0); // never spans across the 6.0 m seek jump!

    engine.dispose();

    // 2) ScriptProcessor fallback backend also synchronizes kernel transport on seekToMeters
    const fbHarness = createMockWebAudioHarness({ deviceSampleRate: 48000, addModuleShouldFail: true });
    const fbEngine = new AudioEngine(undefined, {
      createAudioContext: fbHarness.createAudioContext,
      workletModuleUrl: '/mock/fail.js',
    });
    await fbEngine.ensureAudioContext();
    fbEngine.seekToMeters(3.2);
    expect(fbEngine.getSnapshot().session.transport.positionMeters).toBeCloseTo(3.2, 5);
    expect(fbEngine.getLiveTelemetry().transport.positionMeters).toBeCloseTo(3.2, 5);
    fbEngine.dispose();
  }, 15000);

  it('recovers safely from DSP exceptions inside ScriptProcessor fallback onaudioprocess (with and without active realtime mixdown)', async () => {
    // Escenario A: SRC activo (44.1 kHz -> 48 kHz) + mixdown en tiempo real activo durante excepción DSP
    const procHolderSrc: { proc: { onaudioprocess: ((ev: AudioProcessingEvent) => void) | null } | null } = {
      proc: null,
    };
    const baseSrcHarness = createMockWebAudioHarness({
      deviceSampleRate: 44100,
      addModuleShouldFail: true,
    });
    const fakeCtxSrc = baseSrcHarness.fakeCtx as unknown as {
      createScriptProcessor: () => unknown;
    };
    const origCreateSpSrc = fakeCtxSrc.createScriptProcessor;
    fakeCtxSrc.createScriptProcessor = () => {
      const node = origCreateSpSrc() as { onaudioprocess: ((ev: AudioProcessingEvent) => void) | null };
      procHolderSrc.proc = node;
      return node;
    };

    const onUpdateSrc = vi.fn();
    const srcEngine = new AudioEngine(onUpdateSrc, {
      machineId: 'tascam-244',
      createAudioContext: () => baseSrcHarness.createAudioContext(),
      workletModuleUrl: '/mock/fail.js',
    });
    srcEngine.recallPermanentReferenceCassette('tascam-244');
    for (let i = 0; i < 4; i++) {
      const ch = srcEngine.getSnapshot().session.mixer.channels[i];
      srcEngine.updateChannel(i, { ...ch, inputSelect: 'tape', fader: 0.85, mute: false });
    }
    srcEngine.setMasterFader(0.85);
    await srcEngine.play();
    expect(srcEngine.getAudioBackendStatus().backend).toBe('scriptprocessor-fallback');
    expect(srcEngine.getAudioBackendStatus().srcActive).toBe(true);
    expect(procHolderSrc.proc?.onaudioprocess).toBeTypeOf('function');

    const blockSize = 1024;
    const zeroIn = new Float32Array(blockSize);
    const outL = new Float32Array(blockSize);
    const outR = new Float32Array(blockSize);
    const invokeBlock = (proc: { onaudioprocess: ((ev: AudioProcessingEvent) => void) | null }) => {
      proc.onaudioprocess!({
        inputBuffer: {
          numberOfChannels: 6,
          getChannelData: () => zeroIn,
        },
        outputBuffer: {
          numberOfChannels: 2,
          getChannelData: (ch: number) => (ch === 0 ? outL : outR),
        },
      } as unknown as AudioProcessingEvent);
    };

    // Calentar audio y arrancar captura en tiempo real
    invokeBlock(procHolderSrc.proc!);
    expect(srcEngine.startRealtimeMixdown().ok).toBe(true);
    expect(srcEngine.getRealtimeMixdownStatus().recording).toBe(true);

    // Espiar kernel.resetAllDspStates y resamplers para verificar reinicio seguro al fallar
    const internalSrc = srcEngine as unknown as {
      kernel: {
        processBlock: (args: unknown) => void;
        resetAllDspStates: () => void;
      } | null;
      fallbackInResamplers: Array<{ reset: () => void }> | null;
      fallbackOutResamplerL: { reset: () => void } | null;
      fallbackOutResamplerR: { reset: () => void } | null;
      fallbackInRingCount: Int32Array | null;
    };
    const kernelSrc = internalSrc.kernel!;
    const resetKernelSpy = vi.spyOn(kernelSrc, 'resetAllDspStates');
    const resetInSpies = internalSrc.fallbackInResamplers!.map((r) => vi.spyOn(r, 'reset'));
    const resetOutLSpy = vi.spyOn(internalSrc.fallbackOutResamplerL!, 'reset');
    const resetOutRSpy = vi.spyOn(internalSrc.fallbackOutResamplerR!, 'reset');

    const origProcessBlock = kernelSrc.processBlock.bind(kernelSrc);
    kernelSrc.processBlock = () => {
      throw new Error('Fallo DSP simulado en ScriptProcessor SRC');
    };

    // Pre-llenar salidas con valores no nulos para comprobar silenciamiento explícito ante excepción
    outL.fill(0.77);
    outR.fill(-0.66);
    onUpdateSrc.mockClear();

    invokeBlock(procHolderSrc.proc!);

    // Salidas silenciadas, estados reiniciados, errores registrados y mixdown abortado
    expect(outL.every((s) => s === 0)).toBe(true);
    expect(outR.every((s) => s === 0)).toBe(true);
    expect(resetKernelSpy).toHaveBeenCalledTimes(1);
    for (const spy of resetInSpies) expect(spy).toHaveBeenCalledTimes(1);
    expect(resetOutLSpy).toHaveBeenCalledTimes(1);
    expect(resetOutRSpy).toHaveBeenCalledTimes(1);
    expect(Array.from(internalSrc.fallbackInRingCount!)).toEqual([0, 0, 0, 0, 0, 0]);

    const statusErr = srcEngine.getAudioBackendStatus();
    expect(statusErr.workletErrorCount).toBe(1);
    expect(statusErr.workletError).toBe('Fallo DSP simulado en ScriptProcessor SRC');

    const rtErr = srcEngine.getRealtimeMixdownStatus();
    expect(rtErr.recording).toBe(false);
    expect(rtErr.lastError).toBe('Fallo DSP simulado en ScriptProcessor SRC');
    expect(onUpdateSrc).toHaveBeenCalled();

    const rtStopErr = srcEngine.stopRealtimeMixdown('Fallback Error Check');
    expect(rtStopErr.ok).toBe(false);
    expect(rtStopErr.error).toContain('Fallo DSP simulado en ScriptProcessor SRC');

    // Recuperación posterior: restaurar processBlock y comprobar audio estable y nueva captura RT válida
    kernelSrc.processBlock = origProcessBlock;
    srcEngine.seekToMeters(0.25);
    expect(srcEngine.startRealtimeMixdown().ok).toBe(true);
    for (let b = 0; b < 8; b++) {
      invokeBlock(procHolderSrc.proc!);
    }
    expect(rms(outL) + rms(outR)).toBeGreaterThan(0.005);
    const recoveredMix = srcEngine.stopRealtimeMixdown('Recuperado Fallback RT');
    expect(recoveredMix.ok).toBe(true);
    expect(recoveredMix.metrics!.rmsDbfs).toBeGreaterThan(-60);

    srcEngine.stop();
    srcEngine.dispose();

    // Escenario B: Tasa identidad (48 kHz) SIN captura de mixdown activa
    const procHolderId: { proc: { onaudioprocess: ((ev: AudioProcessingEvent) => void) | null } | null } = {
      proc: null,
    };
    const baseIdHarness = createMockWebAudioHarness({
      deviceSampleRate: 48000,
      addModuleShouldFail: true,
    });
    const fakeCtxId = baseIdHarness.fakeCtx as unknown as {
      createScriptProcessor: () => unknown;
    };
    const origCreateSpId = fakeCtxId.createScriptProcessor;
    fakeCtxId.createScriptProcessor = () => {
      const node = origCreateSpId() as { onaudioprocess: ((ev: AudioProcessingEvent) => void) | null };
      procHolderId.proc = node;
      return node;
    };

    const onUpdateId = vi.fn();
    const idEngine = new AudioEngine(onUpdateId, {
      machineId: 'teac-144',
      createAudioContext: () => baseIdHarness.createAudioContext(),
      workletModuleUrl: '/mock/fail.js',
    });
    idEngine.recallPermanentReferenceCassette('teac-144');
    for (let i = 0; i < 4; i++) {
      const ch = idEngine.getSnapshot().session.mixer.channels[i];
      idEngine.updateChannel(i, { ...ch, inputSelect: 'tape', fader: 0.8, mute: false });
    }
    idEngine.setMasterFader(0.8);
    await idEngine.play();
    expect(idEngine.getAudioBackendStatus().backend).toBe('scriptprocessor-fallback');
    expect(idEngine.getAudioBackendStatus().srcActive).toBe(false);
    expect(idEngine.getRealtimeMixdownStatus().recording).toBe(false);

    const internalId = idEngine as unknown as {
      kernel: {
        processBlock: (args: unknown) => void;
        resetAllDspStates: () => void;
      } | null;
    };
    const kernelId = internalId.kernel!;
    const resetKernelIdSpy = vi.spyOn(kernelId, 'resetAllDspStates');
    const origProcessId = kernelId.processBlock.bind(kernelId);
    kernelId.processBlock = () => {
      throw 'Fallo DSP no-Error en ScriptProcessor';
    };

    outL.fill(0.5);
    outR.fill(-0.5);
    onUpdateId.mockClear();

    invokeBlock(procHolderId.proc!);

    expect(outL.every((s) => s === 0)).toBe(true);
    expect(outR.every((s) => s === 0)).toBe(true);
    expect(resetKernelIdSpy).toHaveBeenCalledTimes(1);
    expect(idEngine.getAudioBackendStatus().workletErrorCount).toBe(1);
    expect(idEngine.getAudioBackendStatus().workletError).toBe(
      'Fallo interno en procesador ScriptProcessor DSP.'
    );
    expect(idEngine.getRealtimeMixdownStatus().recording).toBe(false);
    expect(idEngine.getRealtimeMixdownStatus().lastError).toBeNull();
    expect(onUpdateId).toHaveBeenCalled();

    // Continuidad tras error sin mixdown activo
    kernelId.processBlock = origProcessId;
    for (let b = 0; b < 6; b++) {
      invokeBlock(procHolderId.proc!);
    }
    expect(rms(outL) + rms(outR)).toBeGreaterThan(0.005);
    expect(idEngine.getAudioBackendStatus().workletErrorCount).toBe(1);

    idEngine.stop();
    idEngine.dispose();
  }, 15000);
});
