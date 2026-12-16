// @vitest-environment jsdom
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  buildLoopbackCalibrationProbe,
  computeAudioLatencyPlan,
  computeSrcLatencyDetails,
  detectLoopbackLatencyLagSamples,
  LATENCY_CALIBRATION_STORAGE_KEY,
  measureOutputLatencyFromTimestampMs,
} from '../../engine/AudioLatencyManager';
import { AudioEngine } from '../../engine/AudioEngine';
import { WorkletInboundMessage, WorkletProcessorCore } from '../../engine/WorkletProcessorCore';
import { Tascam244DspKernel } from '../../dsp/tape/TapeCoreKernel';
import { SparseTapeMedium } from '../../cassette/Cassette';
import { getCassettePhysicalLengthMetersForFormat } from '../../cassette/CassetteFormat';
import { TransportEngine, extractTransportControls } from '../../engine/TransportEngine';
import { resolveMachineHardwareConfig } from '../../machines/MachineRegistry';
import type { MachineId } from '../../machines/Machine';
import { createInitialSessionForMachine } from '../../session/Session';
import { DEFAULT_PERFORMANCE_PROFILE, resolvePerformanceProfile } from '../../engine/PerformanceProfile';
import type { SessionSampleRate } from '../../audio/AudioStandard';
import { ConnectionDiagnosticDialog } from '../../ui/dialogs/ConnectionDiagnosticDialog';

function createFifoDelay(delaySamples: number): {
  pushPop: (x: number) => number;
  reset: () => void;
} {
  const len = Math.max(1, Math.round(delaySamples) + 1);
  const buf = new Float32Array(len);
  let idx = 0;
  const d = Math.max(0, Math.round(delaySamples));
  return {
    pushPop(x: number): number {
      if (d === 0) return x;
      buf[idx] = x;
      const rIdx = (idx - d + len) % len;
      idx = (idx + 1) % len;
      return buf[rIdx];
    },
    reset() {
      buf.fill(0);
      idx = 0;
    },
  };
}

function findSignalPeakSample(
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

function measureTrackEnvelopeOnsetLag(
  refSignal: Float32Array,
  dubbedSignal: Float32Array,
  maxLagSamples = 400
): { lagSamples: number; correlation: number } {
  const n = Math.min(refSignal.length, dubbedSignal.length);
  const smoothWin = 16;
  const envR = new Float32Array(n);
  const envD = new Float32Array(n);
  let sumR = 0;
  let sumD = 0;
  let maxD = 0;
  for (let i = 0; i < n; i++) {
    sumR += Math.abs(refSignal[i]);
    sumD += Math.abs(dubbedSignal[i]);
    if (i >= smoothWin) {
      sumR -= Math.abs(refSignal[i - smoothWin]);
      sumD -= Math.abs(dubbedSignal[i - smoothWin]);
    }
    envR[i] = sumR / smoothWin;
    envD[i] = sumD / smoothWin;
    if (envD[i] > maxD) maxD = envD[i];
  }
  const threshD = maxD * 0.12;
  let refEnergy = 0;
  let dubEnergy = 0;
  for (let i = 0; i < n; i++) {
    if (envD[i] < threshD) envD[i] = 0;
    refEnergy += envR[i] * envR[i];
    dubEnergy += envD[i] * envD[i];
  }
  if (refEnergy <= 1e-12 || dubEnergy <= 1e-12) {
    return { lagSamples: 99999, correlation: 0 };
  }
  let bestLag = 0;
  let bestCorr = -Infinity;
  for (let lag = -maxLagSamples; lag <= maxLagSamples; lag++) {
    let dot = 0;
    let eR = 0;
    let eD = 0;
    for (let i = 0; i < n; i++) {
      const j = i + lag;
      if (j < 0 || j >= n) continue;
      const r = envR[i];
      const d = envD[j];
      dot += r * d;
      eR += r * r;
      eD += d * d;
    }
    const corr = dot / Math.sqrt(Math.max(1e-12, eR * eD));
    if (corr > bestCorr) {
      bestCorr = corr;
      bestLag = lag;
    }
  }
  return { lagSamples: bestLag, correlation: bestCorr };
}

function buildWorkletInit(
  machineId: MachineId,
  sampleRate: SessionSampleRate,
  recordCompensationSamples = 0,
  perInputDelaySamples: number[] = [0, 0, 0, 0, 0, 0]
): Extract<WorkletInboundMessage, { type: 'initState' }> {
  const sess = createInitialSessionForMachine({
    id: `sess-lat-${machineId}-${sampleRate}`,
    cassetteId: `cas-lat-${machineId}-${sampleRate}`,
    machineId,
    sampleRate,
  });
  const hw = resolveMachineHardwareConfig(machineId).hardwareConfig;
  return {
    type: 'initState',
    machineId,
    sampleRate,
    totalLengthMeters: getCassettePhysicalLengthMetersForFormat(
      hw.cassette.defaultLengthCode,
      hw.cassette.defaultFormatSpec
    ),
    channels: sess.mixer.channels.map((c, i) => ({
      ...c,
      inputSelect: i === 0 ? 'tape' : i === 1 ? 'mic-line' : 'off',
      trimDb: 0,
      fader: 0.78,
      pan: i === 0 ? -1 : i === 1 ? 1 : 0,
      busLAssign: i === 1 ? ('off' as const) : (1 as const),
      busRAssign: i === 1 ? (2 as const) : ('off' as const),
      recArmed: i === 1,
    })),
    recordingMode: hw.recording.defaultMode,
    monitoringMode: 'remix',
    dbxEnabled: false,
    masterFader: 0.85,
    auxReturnGain: 0,
    auxLoopback: false,
    phonesLevel: 0,
    availablePhysicalInputs: 4,
    cassetteProfile: {
      formulationId: 'tdk-sa',
      biasOffset: 0.5,
      coercivityRetention: 1,
      defects: [],
    },
    transportSnapshot: sess.transport,
    universalRouting: sess.universalRouting!,
    recordCompensationSamples,
    perInputDelaySamples,
  };
}

describe('Fase 2 · Optimización 01 — Auditoría, Latencia de Grabación y Sincronización Multipista', () => {
  beforeEach(() => {
    window.localStorage.removeItem(LATENCY_CALIBRATION_STORAGE_KEY);
  });

  afterEach(() => {
    window.localStorage.removeItem(LATENCY_CALIBRATION_STORAGE_KEY);
  });

  it('1. Ruta de monitorización Web Audio sin doble escucha y con constraints limpias (sin EC/NS/AGC)', async () => {
    const connections: Array<{ from: string; to: string }> = [];
    const createdProbeSinkGains: Array<{ gain: { value: number } }> = [];
    const capturedConstraints: MediaStreamConstraints[] = [];
    const workletInbound: WorkletInboundMessage[] = [];

    const makeMockNode = (kind: string) => ({
      kind,
      channelCount: 2,
      channelCountMode: 'explicit',
      channelInterpretation: 'discrete',
      gain: { value: 1 },
      fftSize: 256,
      getFloatTimeDomainData: (arr: Float32Array) => arr.fill(0),
      connect(dest: { kind?: string }) {
        connections.push({ from: kind, to: dest?.kind ?? 'unknown' });
        return dest;
      },
      disconnect() {},
    });

    const mockCtx = {
      state: 'running' as AudioContextState,
      sampleRate: 48000,
      baseLatency: 0.008,
      outputLatency: 0.012,
      currentTime: 1.5,
      destination: makeMockNode('destination'),
      audioWorklet: { addModule: async () => {} },
      resume: async () => {},
      createMediaStreamSource: () => makeMockNode('mediaStreamSource'),
      createChannelSplitter: (n = 2) => ({ ...makeMockNode('channelSplitter'), numberOfOutputs: n }),
      createChannelMerger: () => makeMockNode('channelMerger'),
      createGain: () => {
        const g = makeMockNode('gain');
        createdProbeSinkGains.push(g);
        return g;
      },
      createAnalyser: () => makeMockNode('analyser'),
      getOutputTimestamp: () => ({ contextTime: 1.488, performanceTime: performance.now() }),
    } as unknown as AudioContext;

    const mockWorkletNode = {
      kind: 'workletNode',
      connect(dest: { kind?: string }) {
        connections.push({ from: 'workletNode', to: dest?.kind ?? 'unknown' });
        return dest;
      },
      disconnect() {},
      port: {
        onmessage: null,
        postMessage(msg: WorkletInboundMessage) {
          workletInbound.push(msg);
        },
      },
      onprocessorerror: null,
    } as unknown as AudioWorkletNode;

    const mockStream = {
      id: 'stream-audiobox',
      getAudioTracks: () => [
        {
          id: 'track-1',
          label: 'PreSonus AudioBox GO',
          readyState: 'live',
          getSettings: () => ({ channelCount: 2, latency: 0.005, deviceId: 'dev-audiobox' }),
          getCapabilities: () => ({ channelCount: { min: 1, max: 2 } }),
          addEventListener: () => {},
          removeEventListener: () => {},
        },
      ],
    } as unknown as MediaStream;

    const prevSecureContext = window.isSecureContext;
    Object.defineProperty(window, 'isSecureContext', {
      value: true,
      configurable: true,
    });
    const engine = new AudioEngine(undefined, {
      machineId: 'tascam-244',
      sampleRate: 48000,
      createAudioContext: () => mockCtx,
      createWorkletNode: () => mockWorkletNode,
      mediaDevices: {
        enumerateDevices: async () =>
          [
            {
              deviceId: 'dev-audiobox',
              kind: 'audioinput',
              label: 'PreSonus AudioBox GO',
              groupId: 'grp-1',
            },
          ] as MediaDeviceInfo[],
        getUserMedia: async (constraints) => {
          capturedConstraints.push(constraints);
          return mockStream;
        },
      },
    });

    try {
      const sessCh = engine.getSnapshot().session.mixer.channels;
      engine.updateChannel(0, { ...sessCh[0], inputSelect: 'mic-line' });
      engine.updateChannel(1, { ...sessCh[1], inputSelect: 'mic-line' });
      const connRes = await engine.connectAudioInputDevice('dev-audiobox', true, 2);
      expect(connRes.ok).toBe(true);
      await engine.setChannelAudioInput(0, 'dev-audiobox', 1);
      await engine.setChannelAudioInput(1, 'dev-audiobox', 2);

    // Constraints strictly disable browser echoCancellation / noiseSuppression / autoGainControl
    expect(capturedConstraints.length).toBeGreaterThan(0);
    const audioConstraint = capturedConstraints[0].audio as MediaTrackConstraints;
    expect(audioConstraint.echoCancellation).toBe(false);
    expect(audioConstraint.noiseSuppression).toBe(false);
    expect(audioConstraint.autoGainControl).toBe(false);

    // No direct connection from MediaStreamSource or Splitter or slotInputGain directly to destination
    expect(
      connections.some(
        (c) =>
          (c.from === 'mediaStreamSource' || c.from === 'channelSplitter') &&
          c.to === 'destination'
      )
    ).toBe(false);
    // Single processed output node to destination
    expect(connections.filter((c) => c.to === 'destination').length).toBeGreaterThanOrEqual(1);
    expect(
      connections.some((c) => c.from === 'channelMerger' && c.to === 'workletNode')
    ).toBe(true);
    // Check latency breakdown cleanly separated baseLatency, hardware outputLatency & track capture latency
    const diag = engine.getConnectionDiagnostics();
    const lb = diag.audioEngine.latencyBreakdown;
    expect(lb.reportedCaptureLatencyKnown).toBe(true);
    expect(lb.reportedCaptureLatencyMs).toBeCloseTo(5.0, 2);
    expect(lb.baseLatencyMs).toBeCloseTo(8.0, 2);
    expect(lb.hardwareOutputLatencyMs).toBeCloseTo(12.0, 2);
    expect(lb.outputLatencyMs).toBeCloseTo(20.0, 2);
    // AudioWorklet quantum (128 samples = 2.667 ms) is NOT double-counted inside appliedRecordCompensationMs
    expect(lb.appliedRecordCompensationMs).toBeCloseTo(25.0, 2);
    // initState starts at 960 samples (before stream opens) then lightweight latencyCompensation pushes 1200 samples
    const initMsg = workletInbound.find((m) => m.type === 'initState') as
      | Extract<WorkletInboundMessage, { type: 'initState' }>
      | undefined;
    expect(initMsg?.recordCompensationSamples).toBe(960);
    const compMsg = workletInbound.filter((m) => m.type === 'latencyCompensation').pop() as
      | Extract<WorkletInboundMessage, { type: 'latencyCompensation' }>
      | undefined;
    expect(compMsg?.recordCompensationSamples).toBe(1200);

    } finally {
      engine.dispose();
      Object.defineProperty(window, 'isSecureContext', {
        value: prevSecureContext,
        configurable: true,
      });
    }
  });

  it('2. Compensación de ida y vuelta exacta en AudioWorklet y ScriptProcessor fallback (sin doble conteo)', () => {
    const sampleRate: SessionSampleRate = 48000;
    const baseSec = 0.008; // 384 samples
    const outSec = 0.012; // 576 samples
    const adcSec = 0.006; // 288 samples
    const mockCtx = {
      state: 'running' as AudioContextState,
      sampleRate,
      baseLatency: baseSec,
      outputLatency: outSec,
      currentTime: 2.0,
    } as unknown as AudioContext;

    const profile = resolvePerformanceProfile('low-latency'); // fallbackBufferSize = 256
    const workletPlan = computeAudioLatencyPlan({
      ctx: mockCtx,
      backend: 'audioworklet',
      deviceSampleRate: sampleRate,
      sessionSampleRate: sampleRate,
      profileSpec: profile,
      pdcLatencySamples: 0,
      limiterLookaheadSamples: 0,
      activeMonitorPlaybackDelaySamples: 0,
      connectedStreams: [
        { channelIndex: 0, deviceId: 'dev-1', reportedLatencySec: adcSec },
      ],
      calibrations: new Map(),
    });
    // Worklet compensation = 384 + 576 + 288 = 1248 samples (no +128 extra block double-count!)
    expect(workletPlan.recordCompensationSamples).toBe(1248);

    const fallbackPlan = computeAudioLatencyPlan({
      ctx: mockCtx,
      backend: 'scriptprocessor-fallback',
      deviceSampleRate: sampleRate,
      sessionSampleRate: sampleRate,
      profileSpec: profile,
      pdcLatencySamples: 0,
      limiterLookaheadSamples: 0,
      activeMonitorPlaybackDelaySamples: 0,
      connectedStreams: [
        { channelIndex: 0, deviceId: 'dev-1', reportedLatencySec: adcSec },
      ],
      calibrations: new Map(),
    });
    // Fallback adds 256 samples ScriptProcessor buffer on top -> 1248 + 256 = 1504
    expect(fallbackPlan.recordCompensationSamples).toBe(1504);

    // Now simulate actual audio playback + DAC/ADC delay FIFO + compensated recording inside WorkletProcessorCore
    const core = new WorkletProcessorCore(
      sampleRate,
      () => {},
      85.725,
      'tascam-244',
      { projectSampleRate: sampleRate }
    );
    const init = buildWorkletInit('tascam-244', sampleRate, workletPlan.recordCompensationSamples);
    core.handleMessage(init);

    // Preload a clean transient pulse on Track 1 at t = 0.35s (sample 16800)
    const pulseSampleIdx = 16800;
    const tape = core.getTape();
    const burst = new Float32Array(256);
    for (let k = 0; k < burst.length; k++) {
      burst[k] = 0.55 * Math.sin((2 * Math.PI * 1200 * k) / sampleRate);
    }
    tape.writeBlock(0, pulseSampleIdx, burst, burst.length);

    // Transport start at RECORD, engage head & play Track 1 while feeding delayed Track 1 output into Ch 2
    // Note: prevOutL delays by 128 samples (1 block), so FIFO holds the remaining (D - 128) samples.
    const delayFifo = createFifoDelay(Math.max(0, workletPlan.recordCompensationSamples - 128));
    const inCh1 = new Float32Array(128);
    const outL = new Float32Array(128);
    const outR = new Float32Array(128);
    const prevOutL = new Float32Array(128);
    core.handleMessage({ type: 'record' });

    const totalBlocks = 300; // ~0.8 seconds
    for (let b = 0; b < totalBlocks; b++) {
      for (let i = 0; i < 128; i++) {
        // Delayed playback from speakers/DAC enters mic/ADC after D = 1248 samples
        inCh1[i] = delayFifo.pushPop(prevOutL[i]) * 2.0;
      }
      core.process([new Float32Array(128), inCh1], outL, outR, 128);
      prevOutL.set(outL);
    }

    // Export Track 1 (original) and Track 2 (recorded dub) and check envelope lag!
    const t1Slice = new Float32Array(4096);
    const t2Slice = new Float32Array(4096);
    const sliceStart = pulseSampleIdx - 1024;
    tape.readBlock(0, sliceStart, t1Slice, 4096);
    tape.readBlock(1, sliceStart, t2Slice, 4096);

    const t1Peak = findSignalPeakSample(tape, 0, sliceStart, sliceStart + 4096);
    const t2Peak = findSignalPeakSample(tape, 1, sliceStart, sliceStart + 4096);
    expect(t1Peak.peak).toBeGreaterThan(0.1);
    expect(t2Peak.peak).toBeGreaterThan(0.05);

    const { lagSamples, correlation } = measureTrackEnvelopeOnsetLag(t1Slice, t2Slice, 200);
    expect(correlation).toBeGreaterThan(0.75);
    // Must NOT lag by +1248 samples! Must align within +/- 2 samples of original Track 1 burst!
    expect(Math.abs(lagSamples)).toBeLessThanOrEqual(2);

    // Also verify ScriptProcessor fallback block-level alignment (blockSize = 256, total D = 1504 samples)
    const fbHw = resolveMachineHardwareConfig('tascam-244').hardwareConfig;
    const fbLen = getCassettePhysicalLengthMetersForFormat(
      fbHw.cassette.defaultLengthCode,
      fbHw.cassette.defaultFormatSpec
    );
    const fbTape = new SparseTapeMedium(
      fbLen,
      fbHw.tapeSpeed.nominalSpeedMetersPerSec,
      sampleRate,
      4
    );
    const fbTransport = new TransportEngine(
      fbLen,
      fbHw.transport,
      fbHw.cassette.defaultFormatSpec,
      extractTransportControls(fbHw.controls)
    );
    const fbKernel = new Tascam244DspKernel(sampleRate, fbTape, fbTransport, fbHw);
    const fbInit = buildWorkletInit('tascam-244', sampleRate, fallbackPlan.recordCompensationSamples);
    fbKernel.setMonitoringMode('remix');
    fbKernel.setRecordingMode(fbInit.recordingMode);
    fbKernel.setChannelState(0, fbInit.channels[0], true);
    fbKernel.setChannelState(1, fbInit.channels[1], true);
    fbKernel.setMasterFader(0.85, true);
    fbKernel.setRecordCompensationSamples(fallbackPlan.recordCompensationSamples);
    fbTape.writeBlock(0, pulseSampleIdx, burst, burst.length);
    fbTransport.pressRecord();

    const fbBlock = 256;
    const fbFifo = createFifoDelay(Math.max(0, fallbackPlan.recordCompensationSamples - fbBlock));
    const fbIn0 = new Float32Array(fbBlock);
    const fbIn1 = new Float32Array(fbBlock);
    const fbOutL = new Float32Array(fbBlock);
    const fbOutR = new Float32Array(fbBlock);
    const fbPrevOutL = new Float32Array(fbBlock);
    for (let b = 0; b < 150; b++) {
      for (let i = 0; i < fbBlock; i++) {
        fbIn1[i] = fbFifo.pushPop(fbPrevOutL[i]) * 2.0;
      }
      fbKernel.processBlock({ inputs: [fbIn0, fbIn1], outputs: [fbOutL, fbOutR], blockSize: fbBlock });
      fbPrevOutL.set(fbOutL);
    }
    const fbS1 = new Float32Array(4096);
    const fbS2 = new Float32Array(4096);
    fbTape.readBlock(0, sliceStart, fbS1, 4096);
    fbTape.readBlock(1, sliceStart, fbS2, 4096);
    const fbSync = measureTrackEnvelopeOnsetLag(fbS1, fbS2, 200);
    expect(fbSync.correlation).toBeGreaterThan(0.75);
    expect(Math.abs(fbSync.lagSamples)).toBeLessThanOrEqual(2);
    fbKernel.dispose();
  });

  it('3. Sincronización en todos los 8 modelos (244, 246, TEAC 144, Fostex 250, Yamaha MT44, Clarion XD/XA-5500, Fostex X-15, Cutec MR402)', () => {
    const models: MachineId[] = [
      'tascam-244',
      'tascam-246',
      'teac-144',
      'fostex-250',
      'yamaha-mt44',
      'clarion-5500',
      'fostex-x15',
      'cutec-mr402',
    ];
    const sampleRate = 48000;
    const compSamples = 640; // ~13.3 ms simulated hardware I/O latency
    const targetPulseIdx = 12000; // 0.25 s

    for (const machineId of models) {
      const hw = resolveMachineHardwareConfig(machineId).hardwareConfig;
      const sess = createInitialSessionForMachine({
        id: `m-${machineId}`,
        cassetteId: `c-${machineId}`,
        machineId,
        sampleRate,
      });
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
      const kernel = new Tascam244DspKernel(sampleRate, tape, transport, hw);

      // Configure model-specific recording track 1 (index 0) and playback monitoring
      kernel.setMonitoringMode('remix');
      if (machineId === 'fostex-250') {
        kernel.setFostexTrackRecStates(['record', 'safe', 'safe', 'safe']);
        for (let i = 0; i < 4; i++) {
          kernel.setChannelState(i, {
            ...sess.mixer.channels[i],
            inputSelect: i === 0 ? 'mic-line' : 'off',
            recArmed: i === 0,
            busAssignGroup: i === 0 ? '1-2' : 'off',
            pan: -1,
            fader: 0.85,
          }, true);
        }
      } else if (machineId === 'yamaha-mt44') {
        const ext = sess.machineExtensions!['yamaha-mt44']!;
        ext.mt44.tracks[0].mode = 'rec';
        ext.mt44.tracks[0].recLevel = 0.85;
        const mm30 = ext.mm30 as unknown as {
          channels: Array<{ inputSource: string; fader: number }>;
        };
        mm30.channels[0].inputSource = 'mic-line';
        mm30.channels[0].fader = 0.85;
        kernel.applyYamahaMt44Extension(ext);
      } else if (machineId === 'clarion-5500') {
        const ext = sess.machineExtensions!['clarion-5500']!;
        ext.xd5500.powerOn = true;
        ext.xd5500.channels[0].mode = 'rec';
        ext.xd5500.channels[0].inputOutputLevel = 0.85;
        ext.xa5500.channels[0].inputSource = 'mic-line';
        ext.xa5500.channels[0].fader = 0.85;
        kernel.applyClarion5500Extension(ext, true);
      } else if (machineId === 'fostex-x15') {
        const ext = sess.machineExtensions!['fostex-x15']!;
        ext.channels[0].inputSelect = 'line';
        ext.channels[0].fader = 0.85;
        ext.channels[0].recAssign = 1;
        kernel.applyFostexX15Extension(ext, true);
      } else if (machineId === 'cutec-mr402') {
        const ext = sess.machineExtensions!['cutec-mr402']!;
        ext.powerOn = true;
        ext.cassetteInserted = true;
        ext.channels[0].status = 'record';
        ext.channels[0].recordLevel = 0.85;
        ext.channels[0].inputSource = 'line';
        kernel.applyCutecMr402Extension(ext, true);
      } else {
        kernel.setRecordingMode('sync');
        kernel.setChannelState(
          0,
          {
            ...sess.mixer.channels[0],
            inputSelect: 'mic-line',
            trimDb: 0,
            fader: 0.85,
            pan: -1,
            busLAssign: 1,
            busRAssign: 'off',
            ...(machineId === 'tascam-246' ? { pgmAssign: [true, false, false, false] } : {}),
            recArmed: true,
          },
          true
        );
      }

      kernel.setRecordCompensationSamples(compSamples);
      transport.pressRecord();

      const blockSize = 128;
      const in0 = new Float32Array(blockSize);
      const outL = new Float32Array(blockSize);
      const outR = new Float32Array(blockSize);

      // Run 250 blocks (~0.67s); emit transient at physical tape clock sample targetPulseIdx,
      // arriving at ADC compSamples later (targetPulseIdx + compSamples)
      const arrivalIdx = targetPulseIdx + compSamples;
      let sampleClock = 0;
      for (let b = 0; b < 250; b++) {
        const preSnap = transport.getSnapshot();
        const nomSpeed = hw.tapeSpeed.nominalSpeedMetersPerSec;
        const startPosSample = Math.round((preSnap.positionMeters / nomSpeed) * sampleRate);
        in0.fill(0);
        for (let i = 0; i < blockSize; i++) {
          const curTapeIdx = startPosSample + i;
          if (curTapeIdx >= arrivalIdx && curTapeIdx < arrivalIdx + 64) {
            const k = curTapeIdx - arrivalIdx;
            in0[i] = 0.45 * Math.sin((2 * Math.PI * 1000 * k) / sampleRate);
          }
          sampleClock++;
        }
        void sampleClock;
        kernel.processBlock({
          inputs: [in0],
          outputs: [outL, outR],
          blockSize,
        });
      }

      const found = findSignalPeakSample(tape, 0, targetPulseIdx - 200, targetPulseIdx + 400);
      expect(found.peak, `machine ${machineId} peak`).toBeGreaterThan(0.01);
      // Should land at ~targetPulseIdx (definitely NOT shifted late to targetPulseIdx + 640!)
      const offsetFromTarget = Math.abs(found.sampleIdx - targetPulseIdx);
      expect(offsetFromTarget, `machine ${machineId} offset`).toBeLessThanOrEqual(80);
      kernel.dispose();
    }
  });

  it('4. Grabación simultánea multi-canal y multi-dispositivo: alineación interna por canal y bypass 0-copy cuando coinciden', () => {
    const sampleRate: SessionSampleRate = 48000;
    const mockCtx = {
      state: 'running' as AudioContextState,
      sampleRate,
      baseLatency: 0.005,
      outputLatency: 0.005,
    } as unknown as AudioContext;
    const profile = resolvePerformanceProfile(DEFAULT_PERFORMANCE_PROFILE);

    // Same device latency -> perInputDelaySamples must be all zeros (zero-copy bypass)
    const sameDevPlan = computeAudioLatencyPlan({
      ctx: mockCtx,
      backend: 'audioworklet',
      deviceSampleRate: sampleRate,
      sessionSampleRate: sampleRate,
      profileSpec: profile,
      pdcLatencySamples: 0,
      limiterLookaheadSamples: 0,
      activeMonitorPlaybackDelaySamples: 0,
      connectedStreams: [
        { channelIndex: 0, deviceId: 'dev-a', reportedLatencySec: 0.015 },
        { channelIndex: 1, deviceId: 'dev-a', reportedLatencySec: 0.015 },
      ],
      calibrations: new Map(),
    });
    expect(sameDevPlan.perInputDelaySamples).toEqual([0, 0, 0, 0, 0, 0]);

    // Multi-device mismatch: CH0 (dev-slow: 18 ms) vs CH1 (dev-fast: 4 ms) -> CH1 delayed 14 ms = 672 samples
    const multiDevPlan = computeAudioLatencyPlan({
      ctx: mockCtx,
      backend: 'audioworklet',
      deviceSampleRate: sampleRate,
      sessionSampleRate: sampleRate,
      profileSpec: profile,
      pdcLatencySamples: 0,
      limiterLookaheadSamples: 0,
      activeMonitorPlaybackDelaySamples: 0,
      connectedStreams: [
        { channelIndex: 0, deviceId: 'dev-slow', reportedLatencySec: 0.018 },
        { channelIndex: 1, deviceId: 'dev-fast', reportedLatencySec: 0.004 },
      ],
      calibrations: new Map(),
    });
    expect(multiDevPlan.perInputDelaySamples[0]).toBe(0);
    expect(multiDevPlan.perInputDelaySamples[1]).toBe(672);

    // Verify in WorkletProcessorCore that CH0 delayed externally by 18ms and CH1 delayed by 4ms
    // align onto Track 1 and Track 2 at exact same tape sample!
    const core = new WorkletProcessorCore(
      sampleRate,
      () => {},
      85.725,
      'tascam-244',
      { projectSampleRate: sampleRate }
    );
    const sess = createInitialSessionForMachine({
      id: 'sess-multidev',
      cassetteId: 'cas-multidev',
      machineId: 'tascam-244',
      sampleRate,
    });
    core.handleMessage({
      type: 'initState',
      machineId: 'tascam-244',
      sampleRate,
      totalLengthMeters: 85.725,
      channels: sess.mixer.channels.map((c, idx) => ({
        ...c,
        inputSelect: idx < 2 ? 'mic-line' : 'off',
        trimDb: 0,
        fader: 0.85,
        pan: idx === 0 ? -1 : idx === 1 ? 1 : 0,
        busLAssign: idx === 0 ? (1 as const) : ('off' as const),
        busRAssign: idx === 1 ? (2 as const) : ('off' as const),
        recArmed: idx < 2,
      })),
      recordingMode: 'sync',
      monitoringMode: 'cue',
      dbxEnabled: false,
      masterFader: 0.85,
      auxReturnGain: 0,
      auxLoopback: false,
      phonesLevel: 0,
      availablePhysicalInputs: 4,
      cassetteProfile: {
        formulationId: 'tdk-sa',
        biasOffset: 0.5,
        coercivityRetention: 1,
        defects: [],
      },
      transportSnapshot: sess.transport,
      universalRouting: sess.universalRouting!,
      recordCompensationSamples: multiDevPlan.recordCompensationSamples,
      perInputDelaySamples: multiDevPlan.perInputDelaySamples,
    });

    core.handleMessage({ type: 'record' });
    const fifoSlow = createFifoDelay(Math.round(0.018 * sampleRate)); // 864 samples
    const fifoFast = createFifoDelay(Math.round(0.004 * sampleRate)); // 192 samples
    const in0 = new Float32Array(128);
    const in1 = new Float32Array(128);
    const outL = new Float32Array(128);
    const outR = new Float32Array(128);

    const acousticEventSample = 14400; // 0.30s
    let samplePos = 0;
    for (let b = 0; b < 240; b++) {
      for (let i = 0; i < 128; i++) {
        const dryClick =
          samplePos >= acousticEventSample && samplePos < acousticEventSample + 32
            ? 0.45 * Math.sin((2 * Math.PI * 1000 * (samplePos - acousticEventSample)) / sampleRate)
            : 0;
        in0[i] = fifoSlow.pushPop(dryClick);
        in1[i] = fifoFast.pushPop(dryClick);
        samplePos++;
      }
      core.process([in0, in1], outL, outR, 128);
    }

    const tape = core.getTape();
    const peakT1 = findSignalPeakSample(tape, 0, 12000, 18000);
    const peakT2 = findSignalPeakSample(tape, 1, 12000, 18000);
    expect(peakT1.peak).toBeGreaterThan(0.05);
    expect(peakT2.peak).toBeGreaterThan(0.05);
    expect(Math.abs(peakT1.sampleIdx - peakT2.sampleIdx)).toBeLessThanOrEqual(2);
  });

  it('5. Punch-in / punch-out: nunca borra ni sobrescribe audio previo al punto de entrada', () => {
    const sampleRate = 48000;
    const hw = resolveMachineHardwareConfig('tascam-244').hardwareConfig;
    const sess = createInitialSessionForMachine({
      id: 'sess-punch',
      cassetteId: 'cas-punch',
      machineId: 'tascam-244',
      sampleRate,
    });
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
    const kernel = new Tascam244DspKernel(sampleRate, tape, transport, hw);
    kernel.setChannelState(
      0,
      {
        ...sess.mixer.channels[0],
        inputSelect: 'mic-line',
        trimDb: 0,
        fader: 0.85,
        pan: -1,
        busLAssign: 1,
        busRAssign: 'off',
        recArmed: true,
      },
      true
    );
    kernel.setRecordingMode('sync');
    kernel.setRecordCompensationSamples(960); // 20 ms compensation

    // Pre-write existing musical material on Track 1 from 0.20s to 0.55s (before punch-in at 0.50s)
    const preSignalMarker = 0.25;
    for (let s = Math.round(0.2 * sampleRate); s < Math.round(0.55 * sampleRate); s++) {
      tape.writeSample(0, s, preSignalMarker);
    }

    // Play from 0.40s to 0.50s, then punch-in right at 0.50s
    const punchMeters = 0.5 * hw.tapeSpeed.nominalSpeedMetersPerSec;
    transport.seekToMeters(punchMeters);
    const punchSampleIdx = Math.round(0.5 * sampleRate);
    transport.pressRecord();

    const in0 = new Float32Array(128).fill(0);
    const outL = new Float32Array(128);
    const outR = new Float32Array(128);

    // Run 40 blocks into punch-in (first 7.5 blocks fall inside compSamples lookback window)
    for (let b = 0; b < 40; b++) {
      // Inject transient strictly AFTER punch-in latency settles (at +30 ms = 1440 samples -> arrives after comp)
      for (let i = 0; i < 128; i++) {
        const gIdx = b * 128 + i;
        in0[i] = gIdx >= 1440 && gIdx < 1500 ? 0.5 : 0;
      }
      kernel.processBlock({ inputs: [in0], outputs: [outL, outR], blockSize: 128 });
    }

    // Verify samples strictly BEFORE punchSampleIdx (even within the 960-sample compensation window!)
    // were NEVER erased or overwritten!
    for (let s = punchSampleIdx - 1000; s < punchSampleIdx - 10; s++) {
      expect(tape.readSample(0, s)).toBeCloseTo(preSignalMarker, 5);
    }

    // Punch out cleanly and verify repeated punch-in at a later point resets floor index cleanly
    transport.punchOutToPlay();
    for (let b = 0; b < 4; b++) {
      in0.fill(0);
      kernel.processBlock({ inputs: [in0], outputs: [outL, outR], blockSize: 128 });
    }
    const minGuardAfterPunchOut = (
      kernel as unknown as { recordMinWriteSampleIdx: [number, number, number, number] }
    ).recordMinWriteSampleIdx[0];
    expect(minGuardAfterPunchOut).toBe(-1);

    kernel.dispose();
  });

  it('6. Frecuencias 44.1 kHz y 48 kHz nativas y desajuste SRC (48k <-> 44.1k): retardo SRC compensado con precisión', () => {
    const src48to44 = computeSrcLatencyDetails(48000, 44100);
    expect(src48to44.isNativeSampleRate).toBe(false);
    expect(src48to44.totalSrcProjectSamples).toBeGreaterThan(7);
    expect(src48to44.totalSrcProjectSamples).toBeLessThan(9);

    const pairs: Array<{ deviceRate: number; projectRate: SessionSampleRate }> = [
      { deviceRate: 44100, projectRate: 44100 },
      { deviceRate: 48000, projectRate: 48000 },
      { deviceRate: 48000, projectRate: 44100 },
      { deviceRate: 44100, projectRate: 48000 },
    ];

    for (const { deviceRate, projectRate } of pairs) {
      const mockCtx = {
        state: 'running' as AudioContextState,
        sampleRate: deviceRate,
        baseLatency: 0.005,
        outputLatency: 0.005,
      } as unknown as AudioContext;
      const plan = computeAudioLatencyPlan({
        ctx: mockCtx,
        backend: 'audioworklet',
        deviceSampleRate: deviceRate,
        sessionSampleRate: projectRate,
        profileSpec: resolvePerformanceProfile('low-latency'),
        pdcLatencySamples: 0,
        limiterLookaheadSamples: 0,
        activeMonitorPlaybackDelaySamples: 0,
        connectedStreams: [{ channelIndex: 0, deviceId: 'dev', reportedLatencySec: 0.005 }],
        calibrations: new Map(),
      });

      const core = new WorkletProcessorCore(
        deviceRate,
        () => {},
        85.725,
        'tascam-244',
        { projectSampleRate: projectRate }
      );
      core.handleMessage(buildWorkletInit('tascam-244', projectRate, plan.recordCompensationSamples));

      // Preload Track 1 burst at 0.30s in projectRate samples
      const burstStart = Math.round(0.3 * projectRate);
      const tape = core.getTape();
      const burst = new Float32Array(256);
      for (let i = 0; i < burst.length; i++) {
        burst[i] = 0.5 * Math.sin((2 * Math.PI * 1000 * i) / projectRate);
      }
      tape.writeBlock(0, burstStart, burst, burst.length);

      // Hardware I/O loop at deviceRate (15 ms = base 5 + out 5 + adc 5 ms)
      // prevOutL introduces 128 device-rate samples; hwFifo provides remaining (hwLoopSamplesDev - 128).
      const hwLoopSamplesDev = Math.round(0.015 * deviceRate);
      const hwFifo = createFifoDelay(Math.max(0, hwLoopSamplesDev - 128));
      const inCh1 = new Float32Array(128);
      const outL = new Float32Array(128);
      const outR = new Float32Array(128);
      const prevOutL = new Float32Array(128);

      core.handleMessage({ type: 'record' });
      const blocks = Math.ceil((0.65 * deviceRate) / 128);
      for (let b = 0; b < blocks; b++) {
        for (let i = 0; i < 128; i++) {
          inCh1[i] = hwFifo.pushPop(prevOutL[i]) * 2.0;
        }
        core.process([new Float32Array(128), inCh1], outL, outR, 128);
        prevOutL.set(outL);
      }

      const sliceStart = burstStart - 512;
      const s1 = new Float32Array(2048);
      const s2 = new Float32Array(2048);
      tape.readBlock(0, sliceStart, s1, 2048);
      tape.readBlock(1, sliceStart, s2, 2048);
      const { lagSamples, correlation } = measureTrackEnvelopeOnsetLag(s1, s2, 120);
      expect(correlation, `pair ${deviceRate}->${projectRate} corr`).toBeGreaterThan(0.75);
      expect(Math.abs(lagSamples), `pair ${deviceRate}->${projectRate} lag`).toBeLessThanOrEqual(4);
    }
  });

  it('7. Fallbacks si faltan propiedades del navegador + detección loopback + persistencia por deviceId sin retroactividad', async () => {
    // A) Graceful fallback when AudioContext omits baseLatency / outputLatency / getOutputTimestamp
    const bareCtx = {
      state: 'running' as AudioContextState,
      sampleRate: 48000,
    } as unknown as AudioContext;
    expect(measureOutputLatencyFromTimestampMs(bareCtx)).toBeNull();
    const barePlan = computeAudioLatencyPlan({
      ctx: bareCtx,
      backend: 'audioworklet',
      deviceSampleRate: 48000,
      sessionSampleRate: 48000,
      profileSpec: resolvePerformanceProfile(DEFAULT_PERFORMANCE_PROFILE),
      pdcLatencySamples: 0,
      limiterLookaheadSamples: 0,
      activeMonitorPlaybackDelaySamples: 0,
      connectedStreams: [],
      calibrations: new Map(),
    });
    expect(barePlan.breakdown.baseLatencyMs).toBe(0);
    expect(barePlan.breakdown.hardwareOutputLatencyMs).toBe(0);
    expect(barePlan.breakdown.reportedCaptureLatencyMs).toBe(0);
    expect(barePlan.recordCompensationSamples).toBe(0);

    // Fallback to getOutputTimestamp() when outputLatency is missing/0
    const tsCtx = {
      state: 'running' as AudioContextState,
      sampleRate: 48000,
      baseLatency: 0.005,
      outputLatency: 0,
      currentTime: 2.5,
      getOutputTimestamp: () => ({ contextTime: 2.482, performanceTime: performance.now() }),
    } as unknown as AudioContext;
    const tsPlan = computeAudioLatencyPlan({
      ctx: tsCtx,
      backend: 'audioworklet',
      deviceSampleRate: 48000,
      sessionSampleRate: 48000,
      profileSpec: resolvePerformanceProfile(DEFAULT_PERFORMANCE_PROFILE),
      pdcLatencySamples: 0,
      limiterLookaheadSamples: 0,
      activeMonitorPlaybackDelaySamples: 0,
      connectedStreams: [],
      calibrations: new Map(),
    });
    expect(tsPlan.breakdown.timestampOutputLatencyMs).not.toBeNull();
    expect(tsPlan.breakdown.hardwareOutputLatencyMs).toBeGreaterThan(15);

    // B) Probe detection accuracy & silence rejection
    const sr = 48000;
    const probe = buildLoopbackCalibrationProbe(sr, 80);
    const expectedLag = 768; // 16.0 ms
    const cap = new Float32Array(sr * 0.25);
    for (let i = 0; i < probe.length; i++) {
      cap[expectedLag + i] = probe[i] * 0.8 + (Math.sin(i * 0.7) * 0.005);
    }
    const det = detectLoopbackLatencyLagSamples(probe, cap, 0);
    expect(det.detected).toBe(true);
    expect(Math.abs(det.lagSamples - expectedLag)).toBeLessThanOrEqual(1);

    const silentDet = detectLoopbackLatencyLagSamples(probe, new Float32Array(sr * 0.2), 0);
    expect(silentDet.detected).toBe(false);

    // C) End-to-end AudioEngine loopback calibration, localStorage persistence, and strictly NON-retroactive guarantee
    const mockCtxForEngine = {
      state: 'running' as AudioContextState,
      sampleRate: 48000,
      baseLatency: 0.004, // 4 ms
      outputLatency: 0.006, // 6 ms (known = 10 ms total)
      currentTime: 1.0,
      destination: { connect() {}, disconnect() {} },
      audioWorklet: { addModule: async () => {} },
      resume: async () => {},
      close: async () => {},
      createChannelMerger: () => ({ connect() {}, disconnect() {} }),
      createGain: () => ({ gain: { value: 1 }, connect() {}, disconnect() {} }),
      createAnalyser: () => ({ fftSize: 256, getFloatTimeDomainData() {}, connect() {}, disconnect() {} }),
    } as unknown as AudioContext;

    const workletMsgs: WorkletInboundMessage[] = [];
    const mockWorklet = {
      connect() {},
      disconnect() {},
      port: {
        onmessage: null,
        postMessage(m: WorkletInboundMessage) {
          workletMsgs.push(m);
        },
      },
      onprocessorerror: null,
    } as unknown as AudioWorkletNode;

    const engine = new AudioEngine(undefined, {
      machineId: 'tascam-244',
      sampleRate: 48000,
      createAudioContext: () => mockCtxForEngine,
      createWorkletNode: () => mockWorklet,
      // Simulate 22.0 ms physical loopback round-trip (so residual unmeasured offset = +12.0 ms)
      captureLoopbackProbe: async ({ probe: p, sampleRate: rate }) => {
        const lag = Math.round(0.022 * rate);
        const out = new Float32Array(lag + p.length + 256);
        out.set(p, lag);
        return out;
      },
    });
    await engine.ensureAudioContext();

    // Seed an existing recorded take BEFORE calibration
    const tapeBefore = (engine as unknown as { tape: SparseTapeMedium }).tape;
    const preSampleIdx = 2400;
    tapeBefore.writeSample(0, preSampleIdx, 0.42);
    tapeBefore.writeSample(0, preSampleIdx + 1, -0.31);
    const snapBeforeRegions = JSON.stringify(engine.getSnapshot().session.tracks[0].recordings);

    const loopRes = await engine.measureDeviceLoopbackLatency('dev-usb-1');
    expect(loopRes.ok).toBe(true);
    expect(loopRes.measuredRoundTripMs).toBeCloseTo(22.0, 1);
    expect(loopRes.residualIoOffsetMs).toBeCloseTo(12.0, 1);

    // Apply +3.5 ms manual trim as well
    engine.setDeviceLatencyManualTrim('dev-usb-1', 3.5, 'USB Audio 1');
    const compMsg = workletMsgs.filter((m) => m.type === 'latencyCompensation').pop() as
      | Extract<WorkletInboundMessage, { type: 'latencyCompensation' }>
      | undefined;
    expect(compMsg).toBeDefined();

    // Verify previously recorded audio & regions are BIT-IDENTICAL after calibration
    expect(tapeBefore.readSample(0, preSampleIdx)).toBeCloseTo(0.42, 6);
    expect(tapeBefore.readSample(0, preSampleIdx + 1)).toBeCloseTo(-0.31, 6);
    expect(tapeBefore.readSample(0, preSampleIdx - 10)).toBe(0);
    expect(JSON.stringify(engine.getSnapshot().session.tracks[0].recordings)).toBe(snapBeforeRegions);

    // New AudioEngine instance restores persisted per-device calibration from localStorage
    const engineReloaded = new AudioEngine(undefined, { machineId: 'tascam-244', sampleRate: 48000 });
    const restoredCal = engineReloaded.getDeviceLatencyCalibration('dev-usb-1');
    expect(restoredCal).not.toBeNull();
    expect(restoredCal!.calibrationMethod).toBe('loopback');
    expect(restoredCal!.residualIoOffsetMs).toBeCloseTo(12.0, 1);
    expect(restoredCal!.manualTrimMs).toBeCloseTo(3.5, 2);

    // Reset calibration clears entry and updates storage
    engineReloaded.resetDeviceLatencyCalibration('dev-usb-1');
    expect(engineReloaded.getDeviceLatencyCalibration('dev-usb-1')).toBeNull();

    engine.dispose();
    engineReloaded.dispose();
  });

  it('8. ConnectionDiagnosticDialog expone desglose honesto y controles de calibración por dispositivo', () => {
    const engine = new AudioEngine(undefined, { machineId: 'tascam-244', sampleRate: 48000 });
    engine.setDeviceLatencyManualTrim('default', 4.5, 'AudioBox GO');
    const html = renderToStaticMarkup(
      React.createElement(ConnectionDiagnosticDialog, {
        open: true,
        diagnostics: engine.getConnectionDiagnostics(),
        onClose: () => {},
        onRefresh: () => {},
        onConnectAudioDevice: () => {},
        onMeasureLoopbackLatency: async () => ({ ok: true, deviceId: 'default' }),
        onSetLatencyManualTrim: () => {},
        onResetLatencyCalibration: () => {},
      })
    );
    expect(html).toContain('latency-breakdown-panel');
    expect(html).toContain('CAPTURA ADC');
    expect(html).toContain('BASE / SALIDA DAC');
    expect(html).toContain('COMP. GRABACIÓN');
    expect(html).toContain('Calibración por dispositivo');
    expect(html).toContain('Medir Loopback');
    expect(html).toContain('4.5');
    engine.dispose();
  });

  it('9. Punch-in / punch-out en AudioEngine deriva inicio/fin de región del reloj de audio (no de telemetría estancada)', async () => {
    let fakeCtxTime = 1.0;
    const mockCtx = {
      state: 'running' as AudioContextState,
      sampleRate: 48000,
      baseLatency: 0.005,
      outputLatency: 0.005,
      get currentTime() {
        return fakeCtxTime;
      },
      destination: { connect() {}, disconnect() {} },
      audioWorklet: { addModule: async () => {} },
      resume: async () => {},
      close: async () => {},
      createChannelMerger: () => ({ connect() {}, disconnect() {} }),
      createGain: () => ({ gain: { value: 1 }, connect() {}, disconnect() {} }),
      createAnalyser: () => ({ fftSize: 256, getFloatTimeDomainData() {}, connect() {}, disconnect() {} }),
    } as unknown as AudioContext;

    const mockWorklet = {
      connect() {},
      disconnect() {},
      port: { onmessage: null, postMessage() {} },
      onprocessorerror: null,
    } as unknown as AudioWorkletNode;

    const engine = new AudioEngine(undefined, {
      machineId: 'tascam-244',
      sampleRate: 48000,
      createAudioContext: () => mockCtx,
      createWorkletNode: () => mockWorklet,
    });

    try {
      await engine.ensureAudioContext();
      const ch0 = engine.getSnapshot().session.mixer.channels[0];
      engine.updateChannel(0, {
        ...ch0,
        inputSelect: 'mic-line',
        audioInputDeviceId: 'test-synth',
        busLAssign: 1,
        busRAssign: 'off',
        recArmed: true,
      });

      await engine.play();
      // Advance audio clock by 45 ms since play() started (stale telemetry snapshot still sits at 0 m)
      fakeCtxTime += 0.045;
      const expectedStartMeters = engine.getAudioClockPositionMeters();
      expect(expectedStartMeters).toBeGreaterThan(0.003);

      const punchRes = await engine.startOrPunchInRecord(true);
      expect(punchRes.ok).toBe(true);

      // Advance audio clock by another 100 ms before punching out via play()
      fakeCtxTime += 0.1;
      const expectedEndMeters = engine.getAudioClockPositionMeters();
      await engine.play();

      const regions = engine.getSnapshot().session.tracks[0].recordings;
      expect(regions.length).toBe(1);
      expect(regions[0].startPosition).toBeCloseTo(expectedStartMeters, 5);
      expect(regions[0].endPosition).toBeCloseTo(expectedEndMeters, 5);
    } finally {
      engine.dispose();
    }
  });

  it('10. Overdub sucesivo multi-toma (T1 -> T2 -> T3), bounce magnético sin desplazamiento I/O y cambio de dispositivo sin alterar tomas previas', () => {
    const sampleRate: SessionSampleRate = 48000;
    const hw = resolveMachineHardwareConfig('tascam-244').hardwareConfig;
    const lenMeters = getCassettePhysicalLengthMetersForFormat(
      hw.cassette.defaultLengthCode,
      hw.cassette.defaultFormatSpec
    );

    // 1) Grabaciones sucesivas (Toma 1 en Pista 1, Toma 2 overdub en Pista 2, Toma 3 overdub en Pista 3)
    const core = new WorkletProcessorCore(
      sampleRate,
      () => {},
      lenMeters,
      'tascam-244',
      { projectSampleRate: sampleRate }
    );
    const compSamples = 960; // 20 ms round-trip I/O latency
    const sess = createInitialSessionForMachine({
      id: 'sess-seq-overdub',
      cassetteId: 'cas-seq-overdub',
      machineId: 'tascam-244',
      sampleRate,
    });

    const burst = new Float32Array(256);
    for (let k = 0; k < burst.length; k++) {
      burst[k] = 0.55 * Math.sin((2 * Math.PI * 1000 * k) / sampleRate);
    }
    const targetBurstSample = 14400; // 0.30s on timeline

    // Take 1: Record burst onto Track 1 arriving at targetBurstSample + compSamples
    core.handleMessage({
      ...buildWorkletInit('tascam-244', sampleRate, compSamples),
      channels: sess.mixer.channels.map((c, i) => ({
        ...c,
        inputSelect: i === 0 ? 'mic-line' : 'off',
        trimDb: 0,
        fader: 0.78,
        pan: -1,
        busLAssign: i === 0 ? (1 as const) : ('off' as const),
        busRAssign: 'off' as const,
        recArmed: i === 0,
      })),
    });
    core.handleMessage({ type: 'record' });
    const inCh0 = new Float32Array(128);
    const outL = new Float32Array(128);
    const outR = new Float32Array(128);
    let sampleClock = 0;
    const totalBlocks = 260;
    for (let b = 0; b < totalBlocks; b++) {
      const arrivalStart = targetBurstSample + compSamples;
      for (let i = 0; i < 128; i++) {
        const g = sampleClock++;
        const k = g - arrivalStart;
        inCh0[i] = k >= 0 && k < burst.length ? burst[k] : 0;
      }
      core.process([inCh0], outL, outR, 128);
    }
    core.handleMessage({ type: 'stop' });

    // Take 2: Rewind to 0 and overdub Track 2 listening to Track 1 via delayed monitor loop
    const transport0 = { ...sess.transport, positionMeters: 0, state: 'STOP' as const };
    core.handleMessage({
      ...buildWorkletInit('tascam-244', sampleRate, compSamples),
      preserveTape: true,
      transportSnapshot: transport0,
      channels: sess.mixer.channels.map((c, i) => ({
        ...c,
        inputSelect: i === 0 ? 'tape' : i === 1 ? 'mic-line' : 'off',
        trimDb: 0,
        fader: 0.78,
        pan: i === 0 ? -1 : i === 1 ? 1 : 0,
        busLAssign: i === 0 ? (1 as const) : ('off' as const),
        busRAssign: i === 1 ? (2 as const) : ('off' as const),
        recArmed: i === 1,
      })),
    });
    const fifoTake2 = createFifoDelay(compSamples - 128);
    const inCh1 = new Float32Array(128);
    const prevOutL = new Float32Array(128);
    const zero128 = new Float32Array(128);
    core.handleMessage({ type: 'record' });
    for (let b = 0; b < totalBlocks; b++) {
      for (let i = 0; i < 128; i++) {
        inCh1[i] = fifoTake2.pushPop(prevOutL[i]) * 2.0;
      }
      core.process([zero128, inCh1], outL, outR, 128);
      prevOutL.set(outL);
    }
    core.handleMessage({ type: 'stop' });

    // Take 3: Device change changes round-trip latency to compSamples3 = 1344 samples (28 ms)
    const compSamples3 = 1344;
    core.handleMessage({
      ...buildWorkletInit('tascam-244', sampleRate, compSamples3),
      preserveTape: true,
      transportSnapshot: transport0,
      channels: sess.mixer.channels.map((c, i) => ({
        ...c,
        inputSelect: i === 0 ? 'tape' : i === 2 ? 'mic-line' : 'off',
        trimDb: 0,
        fader: 0.78,
        pan: i === 0 ? 1 : -1,
        busLAssign: i === 2 ? (3 as const) : ('off' as const),
        busRAssign: i === 0 ? (2 as const) : ('off' as const),
        recArmed: i === 2,
      })),
    });
    const fifoTake3 = createFifoDelay(compSamples3 - 128);
    const inCh2 = new Float32Array(128);
    const prevOutR = new Float32Array(128);
    core.handleMessage({ type: 'record' });
    for (let b = 0; b < totalBlocks; b++) {
      for (let i = 0; i < 128; i++) {
        inCh2[i] = fifoTake3.pushPop(prevOutR[i]) * 2.0;
      }
      core.process([zero128, zero128, inCh2], outL, outR, 128);
      prevOutR.set(outR);
    }
    core.handleMessage({ type: 'stop' });

    const tape = core.getTape();
    const sliceStart = targetBurstSample - 512;
    const t1 = new Float32Array(2048);
    const t2 = new Float32Array(2048);
    const t3 = new Float32Array(2048);
    tape.readBlock(0, sliceStart, t1, 2048);
    tape.readBlock(1, sliceStart, t2, 2048);
    tape.readBlock(2, sliceStart, t3, 2048);

    const lag12 = measureTrackEnvelopeOnsetLag(t1, t2, 120);
    const lag13 = measureTrackEnvelopeOnsetLag(t1, t3, 120);
    expect(lag12.correlation).toBeGreaterThan(0.75);
    expect(lag13.correlation).toBeGreaterThan(0.75);
    expect(Math.abs(lag12.lagSamples)).toBeLessThanOrEqual(2);
    expect(Math.abs(lag13.lagSamples)).toBeLessThanOrEqual(2);

    // 2) Bounce magnético offline (Tracks 1+2 -> Track 4) no aplica retardo I/O y conserva alineación
    const bounceEngine = new AudioEngine(undefined, { machineId: 'tascam-244', sampleRate });
    try {
      const bTape = bounceEngine.getTapeMedium();
      bTape.writeBlock(0, sliceStart, t1, 2048);
      bTape.writeBlock(1, sliceStart, t2, 2048);
      // Set nonzero device trim so bounce proves it ignores live hardware I/O offset
      bounceEngine.setDeviceLatencyManualTrim('default', 25, 'USB Slow');
      const nowIso = new Date().toISOString();
      const speedIps = 3.75;
      bounceEngine.getSnapshot().session.tracks[0].recordings.push({
        id: 'reg-t1',
        audioAssetId: 'asset-t1',
        sourceMachineId: 'tascam-244',
        tapeProfileId: 'tdk-sa',
        speed: speedIps,
        startPosition: 0.25 * hw.tapeSpeed.nominalSpeedMetersPerSec,
        endPosition: 0.45 * hw.tapeSpeed.nominalSpeedMetersPerSec,
        generation: 1,
        recordingLevel: 0,
        dbxEnabled: false,
        eraseState: 'clean',
        recordedAtIso: nowIso,
      });
      bounceEngine.getSnapshot().session.tracks[1].recordings.push({
        id: 'reg-t2',
        audioAssetId: 'asset-t2',
        sourceMachineId: 'tascam-244',
        tapeProfileId: 'tdk-sa',
        speed: speedIps,
        startPosition: 0.25 * hw.tapeSpeed.nominalSpeedMetersPerSec,
        endPosition: 0.45 * hw.tapeSpeed.nominalSpeedMetersPerSec,
        generation: 1,
        recordingLevel: 0,
        dbxEnabled: false,
        eraseState: 'clean',
        recordedAtIso: nowIso,
      });
      const bCh = bounceEngine.getSnapshot().session.mixer.channels;
      bounceEngine.updateChannel(0, { ...bCh[0], inputSelect: 'tape', fader: 0.78, busRAssign: 4 });
      bounceEngine.updateChannel(1, { ...bCh[1], inputSelect: 'tape', fader: 0.78, busRAssign: 4 });
      const bRes = bounceEngine.bounceTracks([0, 1], 3);
      expect(bRes.ok).toBe(true);

      const t4 = new Float32Array(2048);
      bTape.readBlock(3, sliceStart, t4, 2048);
      const lagBounce = measureTrackEnvelopeOnsetLag(t1, t4, 120);
      expect(lagBounce.correlation).toBeGreaterThan(0.7);
      // 2nd-gen tape head + anti-alias group delay is ~3 samples (0.06 ms); 25 ms (1200 samples) live I/O trim is ignored
      expect(Math.abs(lagBounce.lagSamples)).toBeLessThanOrEqual(6);
    } finally {
      bounceEngine.dispose();
    }
  });

  it('11. Optimización 02: Diagnóstico real en navegador distingue estimaciones vs medición loopback, atribuye getOutputTimestamp() como respaldo y expone retardo diferencial por entrada', async () => {
    const profile = resolvePerformanceProfile('low-latency');

    // A) AudioContext uninitialized -> explicit notice & SOLO ESTIMACIÓN badge
    const idleEngine = new AudioEngine(undefined, { machineId: 'tascam-244', sampleRate: 48000 });
    const idleHtml = renderToStaticMarkup(
      React.createElement(ConnectionDiagnosticDialog, {
        open: true,
        diagnostics: idleEngine.getConnectionDiagnostics(),
        onClose: () => {},
        onRefresh: () => {},
        onConnectAudioDevice: () => {},
      })
    );
    expect(idleHtml).toContain('latency-ctx-uninitialized-notice');
    expect(idleHtml).toContain('SOLO ESTIMACIÓN / REPORTES API (SIN MEDICIÓN FÍSICA)');
    idleEngine.dispose();

    // B) outputLatency missing/0 -> getOutputTimestamp() explicitly flagged as active fallback
    const fallbackTsCtx = {
      state: 'running' as AudioContextState,
      sampleRate: 48000,
      baseLatency: 0.005,
      outputLatency: 0,
      currentTime: 2.5,
      getOutputTimestamp: () => ({ contextTime: 2.482, performanceTime: performance.now() }),
    } as unknown as AudioContext;
    const fallbackTsPlan = computeAudioLatencyPlan({
      ctx: fallbackTsCtx,
      backend: 'scriptprocessor-fallback',
      deviceSampleRate: 48000,
      sessionSampleRate: 44100,
      profileSpec: profile,
      pdcLatencySamples: 0,
      limiterLookaheadSamples: 0,
      activeMonitorPlaybackDelaySamples: 0,
      connectedStreams: [
        { channelIndex: 0, deviceId: 'dev-slow', deviceLabel: 'USB Slow', reportedLatencySec: 0.018 },
        { channelIndex: 1, deviceId: 'dev-fast', deviceLabel: 'USB Fast', reportedLatencySec: 0.004 },
      ],
      calibrations: new Map(),
    });
    expect(fallbackTsPlan.breakdown.audioContextAvailable).toBe(true);
    expect(fallbackTsPlan.breakdown.baseLatencyKnown).toBe(true);
    expect(fallbackTsPlan.breakdown.outputLatencySource).toBe('getOutputTimestamp-fallback');
    expect(fallbackTsPlan.breakdown.hasPhysicalLoopbackMeasurement).toBe(false);
    expect(fallbackTsPlan.breakdown.perInputSlotDiagnostics.length).toBe(2);
    expect(fallbackTsPlan.breakdown.perInputSlotDiagnostics[0].differentialDelaySamples).toBe(0);
    expect(fallbackTsPlan.breakdown.perInputSlotDiagnostics[1].differentialDelaySamples).toBe(672);

    const mockDiagBase = new AudioEngine(undefined, { machineId: 'tascam-244', sampleRate: 44100 });
    const customDiag = mockDiagBase.getConnectionDiagnostics();
    customDiag.audioEngine.backend = 'scriptprocessor-fallback';
    customDiag.audioEngine.deviceSampleRate = 48000;
    customDiag.audioEngine.projectSampleRate = 44100;
    customDiag.audioEngine.srcActive = true;
    customDiag.audioEngine.latencyBreakdown = fallbackTsPlan.breakdown;

    const fallbackHtml = renderToStaticMarkup(
      React.createElement(ConnectionDiagnosticDialog, {
        open: true,
        diagnostics: customDiag,
        onClose: () => {},
        onRefresh: () => {},
        onConnectAudioDevice: () => {},
      })
    );
    expect(fallbackHtml).toContain('RESPALDO ACTIVO: getOutputTimestamp()');
    expect(fallbackHtml).toContain('scriptprocessor-fallback');
    expect(fallbackHtml).toContain('Dispositivo: <strong>48000 Hz</strong>');
    expect(fallbackHtml).toContain('Sesión: <strong>44100 Hz</strong>');
    expect(fallbackHtml).toContain('per-input-latency-panel');
    expect(fallbackHtml).toContain('+672 smp');
    expect(fallbackHtml).toContain('18.00 ms');
    expect(fallbackHtml).toContain('4.00 ms');
    expect(fallbackHtml).toContain('copy-latency-report-btn');
    mockDiagBase.dispose();

    // C) Real outputLatency > 0 + physical loopback measurement -> verified badge + rate-change detection
    const reportedOutCtx = {
      state: 'running' as AudioContextState,
      sampleRate: 48000,
      baseLatency: 0.004,
      outputLatency: 0.008,
      currentTime: 2.0,
      getOutputTimestamp: () => ({ contextTime: 1.99, performanceTime: performance.now() }),
    } as unknown as AudioContext;
    const calMap = new Map([
      [
        'dev-usb',
        {
          deviceId: 'dev-usb',
          deviceLabel: 'AudioBox GO',
          residualIoOffsetMs: 11.5,
          manualTrimMs: 0,
          calibrationMethod: 'loopback' as const,
          measuredRoundTripMs: 23.5,
          measuredAtSampleRate: 48000,
          updatedAtIso: '2026-12-15T08:00:00.000Z',
        },
      ],
    ]);
    const verifiedPlan = computeAudioLatencyPlan({
      ctx: reportedOutCtx,
      backend: 'audioworklet',
      deviceSampleRate: 48000,
      sessionSampleRate: 48000,
      profileSpec: profile,
      pdcLatencySamples: 0,
      limiterLookaheadSamples: 0,
      activeMonitorPlaybackDelaySamples: 0,
      connectedStreams: [
        { channelIndex: 0, deviceId: 'dev-usb', deviceLabel: 'AudioBox GO', reportedLatencySec: null },
      ],
      calibrations: calMap,
    });
    expect(verifiedPlan.breakdown.outputLatencySource).toBe('outputLatency');
    expect(verifiedPlan.breakdown.hasPhysicalLoopbackMeasurement).toBe(true);
    expect(verifiedPlan.breakdown.measuredRoundTripMs).toBeCloseTo(23.5, 2);
    expect(verifiedPlan.breakdown.sampleRateChangedSinceMeasurement).toBe(false);
    expect(verifiedPlan.breakdown.reportedCaptureLatencyKnown).toBe(false);

    // Rate mismatch since loopback measurement sets sampleRateChangedSinceMeasurement
    const rateChangedPlan = computeAudioLatencyPlan({
      ctx: reportedOutCtx,
      backend: 'audioworklet',
      deviceSampleRate: 44100,
      sessionSampleRate: 44100,
      profileSpec: profile,
      pdcLatencySamples: 0,
      limiterLookaheadSamples: 0,
      activeMonitorPlaybackDelaySamples: 0,
      connectedStreams: [
        { channelIndex: 0, deviceId: 'dev-usb', deviceLabel: 'AudioBox GO', reportedLatencySec: null },
      ],
      calibrations: calMap,
    });
    expect(rateChangedPlan.breakdown.sampleRateChangedSinceMeasurement).toBe(true);

    const engVerified = new AudioEngine(undefined, { machineId: 'tascam-244', sampleRate: 48000 });
    const diagVerified = engVerified.getConnectionDiagnostics();
    diagVerified.audioEngine.latencyBreakdown = verifiedPlan.breakdown;
    const verifiedHtml = renderToStaticMarkup(
      React.createElement(ConnectionDiagnosticDialog, {
        open: true,
        diagnostics: diagVerified,
        onClose: () => {},
        onRefresh: () => {},
        onConnectAudioDevice: () => {},
      })
    );
    expect(verifiedHtml).toContain('Fuente: AudioContext.outputLatency');
    expect(verifiedHtml).toContain('getOutputTimestamp aux:');
    expect(verifiedHtml).toContain('MEDICIÓN FÍSICA LOOPBACK VERIFICADA (23.50 ms)');
    expect(verifiedHtml).toContain('No reportado');
    engVerified.dispose();
  });
});
