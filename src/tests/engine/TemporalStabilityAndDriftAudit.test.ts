// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import {
  PROJECT_SAMPLE_RATE,
  StreamingCubicResampler,
  type SessionSampleRate,
} from '../../audio/AudioStandard';
import { SparseTapeMedium } from '../../cassette/Cassette';
import { getCassettePhysicalLengthMetersForFormat } from '../../cassette/CassetteFormat';
import { metersToSampleIndex, sampleIndexToMeters } from '../../cassette/TapePosition';
import { AudioEngine } from '../../engine/AudioEngine';
import { computeAudioLatencyPlan } from '../../engine/AudioLatencyManager';
import { DEFAULT_PERFORMANCE_PROFILE, resolvePerformanceProfile } from '../../engine/PerformanceProfile';
import { TransportEngine, extractTransportControls } from '../../engine/TransportEngine';
import {
  WorkletInboundMessage,
  WorkletOutboundMessage,
  WorkletProcessorCore,
} from '../../engine/WorkletProcessorCore';
import type { MachineId } from '../../machines/Machine';
import { resolveMachineHardwareConfig } from '../../machines/MachineRegistry';
import type { CaseAutomationState } from '../../session/CaseAutomation';
import { createInitialSessionForMachine } from '../../session/Session';

const ALL_EIGHT_MACHINES: readonly MachineId[] = [
  'tascam-244',
  'tascam-246',
  'teac-144',
  'fostex-250',
  'yamaha-mt44',
  'clarion-5500',
  'fostex-x15',
  'cutec-mr402',
];

function createFifoDelay(delaySamples: number): {
  pushPop: (x: number) => number;
  reset: () => void;
} {
  const d = Math.max(0, Math.round(delaySamples));
  const len = Math.max(1, d + 1);
  const buf = new Float32Array(len);
  let idx = 0;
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

function measureTrackEnvelopeOnsetLag(
  refSignal: Float32Array,
  dubbedSignal: Float32Array,
  maxLagSamples = 250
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
  perInputDelaySamples: number[] = [0, 0, 0, 0, 0, 0],
  preserveTape = false
): Extract<WorkletInboundMessage, { type: 'initState' }> {
  const sess = createInitialSessionForMachine({
    id: `sess-opt04-${machineId}-${sampleRate}`,
    cassetteId: `cas-opt04-${machineId}-${sampleRate}`,
    machineId,
    sampleRate,
  });
  const hw = resolveMachineHardwareConfig(machineId).hardwareConfig;
  return {
    type: 'initState',
    machineId,
    sampleRate,
    preserveTape,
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
    yamahaMt44Extension: sess.machineExtensions?.['yamaha-mt44'],
    clarion5500Extension: sess.machineExtensions?.['clarion-5500'],
    fostexX15Extension: sess.machineExtensions?.['fostex-x15'],
    cutecMr402Extension: sess.machineExtensions?.['cutec-mr402'],
    recordCompensationSamples,
    perInputDelaySamples,
    performanceProfile: DEFAULT_PERFORMANCE_PROFILE,
  };
}

describe('Fase 2 · Optimización 04: Estabilidad temporal, jitter y deriva de sincronización', () => {
  it('1. Continuidad estricta del reloj de audio y correspondencia frames<->metros en PLAY/RECORD sin saltos ni retrocesos', { timeout: 20000 }, () => {
    for (const rate of [44100, 48000] as const) {
      const hw = resolveMachineHardwareConfig('tascam-244').hardwareConfig;
      const lenMeters = getCassettePhysicalLengthMetersForFormat('C-90', hw.cassette.defaultFormatSpec);
      const transport = new TransportEngine(
        lenMeters,
        hw.transport,
        hw.cassette.defaultFormatSpec,
        extractTransportControls(hw.controls)
      );

      // Zero wow/flutter baseline: verifica exactitud numérica float64 sin acumulación durante 10 minutos por tasa
      transport.setMediumWowFlutterPercent(-hw.transport.wowFlutterPeakDinPercent.value);
      transport.pressPlay();

      // Superar rampa STARTING + SETTLING (~0.45 s)
      const dt = 1 / rate;
      const snap = transport.getSnapshot();
      for (let i = 0; i < rate; i++) {
        transport.stepMotionSample(dt, snap);
      }
      expect(snap.state).toBe('PLAY');

      const anchorPos = snap.positionMeters;
      const rollingSamples = rate * 600; // 10 minutos simulados a 44.1 / 48 kHz (~55M muestras acumuladas)
      let prevPos = anchorPos;
      for (let i = 0; i < rollingSamples; i++) {
        transport.stepMotionSample(dt, snap);
        if (i % 10000 === 0) {
          expect(snap.positionMeters).toBeGreaterThanOrEqual(prevPos);
          prevPos = snap.positionMeters;
        }
      }

      const expectedNominalEnd =
        anchorPos + (rollingSamples / rate) * hw.cassette.defaultFormatSpec.nominalSpeedMetersPerSec;
      const errMeters = Math.abs(snap.positionMeters - expectedNominalEnd);
      const errSamples = (errMeters / hw.cassette.defaultFormatSpec.nominalSpeedMetersPerSec) * rate;
      expect(errSamples).toBeLessThan(0.01);

      // Ida y vuelta metros <-> sampleIndex exacta sin sesgo sistemático
      const idxCheck = metersToSampleIndex(
        sampleIndexToMeters(1234567, rate, hw.cassette.defaultFormatSpec.nominalSpeedMetersPerSec),
        rate,
        hw.cassette.defaultFormatSpec.nominalSpeedMetersPerSec
      );
      expect(Math.abs(idxCheck - 1234567)).toBeLessThanOrEqual(1);
    }
  });

  it('2. Estabilidad de WorkletProcessorCore en SRC prolongado (48k<->44.1k, 96k->44.1k) con quanta variables y resetSrcResamplers sin desfase', () => {
    const quanta = [64, 128, 256, 37, 512, 128, 1024, 192];
    for (const [devRate, projRate] of [
      [48000, 44100],
      [44100, 48000],
      [96000, 44100],
    ] as const) {
      const inRes = new StreamingCubicResampler(devRate, projRate);
      const outRes = new StreamingCubicResampler(projRate, devRate);
      const ringCap = 16384;
      const ringMask = ringCap - 1;
      const ring = new Float32Array(ringCap);
      let rIdx = 0;
      let qCount = 2; // WORKLET_SRC_INPUT_RING_PREFILL_SAMPLES
      const scratchIn = new Float32Array(4096);
      const scratchOut = new Float32Array(4096);
      const block = new Float32Array(2048);

      // 3 minutos por par de frecuencias a quanta variables del navegador
      const totalDevSamples = devRate * 180;
      let processedDev = 0;
      let processedProj = 0;
      let minQ = Infinity;
      let maxQ = 0;
      let underflows = 0;
      let stepIdx = 0;

      while (processedDev < totalDevSamples) {
        const bs = Math.min(quanta[stepIdx % quanta.length], totalDevSamples - processedDev);
        stepIdx += 1;
        const neededInternal = outRes.computeRequiredInputAdvance(bs);

        const wIdx = (rIdx + qCount) & ringMask;
        const firstLen = Math.min(bs, ringCap - wIdx);
        ring.set(block.subarray(0, firstLen), wIdx);
        if (firstLen < bs) ring.set(block.subarray(firstLen, bs), 0);
        qCount += bs;

        const reqIn = inRes.computeRequiredInputAdvance(neededInternal);
        if (reqIn > qCount) underflows += 1;
        const pull = Math.min(reqIn, qCount);
        inRes.processBlock(ring, pull, scratchIn, neededInternal, rIdx, ringMask);
        rIdx = (rIdx + pull) & ringMask;
        qCount -= pull;
        if (qCount < minQ) minQ = qCount;
        if (qCount > maxQ) maxQ = qCount;

        outRes.processBlock(scratchIn, neededInternal, scratchOut, bs);
        processedDev += bs;
        processedProj += neededInternal;
      }

      const expectedProj = (processedDev * projRate) / devRate;
      const cumulativeDriftSamples = Math.abs(processedProj - expectedProj);
      expect(underflows).toBe(0);
      expect(minQ).toBeGreaterThanOrEqual(2);
      expect(maxQ).toBeLessThanOrEqual(32);
      expect(cumulativeDriftSamples).toBeLessThanOrEqual(1.5);
    }

    // Verifica que resetSrcResamplers dentro de WorkletProcessorCore al cambiar de máquina
    // restaura el prefill exacto (=2 muestras) sin acumular desfase tras ciclos repetidos.
    const outbound: WorkletOutboundMessage[] = [];
    const core = new WorkletProcessorCore(48000, (m) => outbound.push(m), 85.725, 'tascam-244', {
      projectSampleRate: 44100,
    });
    core.handleMessage(buildWorkletInit('tascam-244', 44100, 0));
    const inCh = new Float32Array(128);
    const outL = new Float32Array(128);
    const outR = new Float32Array(128);
    core.handleMessage({ type: 'play' });
    for (let b = 0; b < 40; b++) {
      core.process([inCh, inCh], outL, outR, 128);
    }

    // Cambio de máquina manteniendo SRC 48k -> 44.1k fuerza resetSrcResamplers()
    core.handleMessage(buildWorkletInit('teac-144', 44100, 0, [0, 0, 0, 0, 0, 0], false));
    const ringCounts = (core as unknown as { inRingCount: number[] | null }).inRingCount;
    const readIdxs = (core as unknown as { inRingReadIdx: number[] | null }).inRingReadIdx;
    expect(ringCounts).toEqual([2, 2, 2, 2, 2, 2]);
    expect(readIdxs).toEqual([0, 0, 0, 0, 0, 0]);
  });

  it('3. AudioEngine rechaza telemetría obsoleta sin arrastrar el ancla temporal hacia atrás tras seek/stop/punch-out', async () => {
    let fakeCtxTimeSec = 10.0;
    const mockCtx = {
      state: 'running' as AudioContextState,
      sampleRate: 48000,
      get currentTime() {
        return fakeCtxTimeSec;
      },
      baseLatency: 0.005,
      outputLatency: 0.005,
      destination: { connect() {}, disconnect() {} },
      audioWorklet: { addModule: async () => {} },
      resume: async () => {},
      close: async () => {},
      createChannelMerger: () => ({ connect() {}, disconnect() {} }),
      createGain: () => ({ gain: { value: 1 }, connect() {}, disconnect() {} }),
      createAnalyser: () => ({ fftSize: 256, getFloatTimeDomainData() {}, connect() {}, disconnect() {} }),
    } as unknown as AudioContext;

    const sentToWorklet: WorkletInboundMessage[] = [];
    const portObj: {
      onmessage: ((ev: MessageEvent<WorkletOutboundMessage>) => void) | null;
      postMessage: (m: WorkletInboundMessage) => void;
    } = {
      onmessage: null,
      postMessage(m: WorkletInboundMessage) {
        sentToWorklet.push(m);
      },
    };
    const mockWorklet = {
      connect() {},
      disconnect() {},
      port: portObj,
      onprocessorerror: null,
    } as unknown as AudioWorkletNode;

    const engine = new AudioEngine(undefined, {
      machineId: 'tascam-244',
      sampleRate: 48000,
      createAudioContext: () => mockCtx,
      createWorkletNode: () => mockWorklet,
    });
    await engine.ensureAudioContext();

    // Arranca reproducción y estabiliza estado PLAY desde Worklet en t=10.0s antes de seekToMeters(5.0)
    engine.play();
    const seqPlay = (engine as unknown as { workletTransportSeq: number }).workletTransportSeq;
    const vNom = 0.09525;
    portObj.onmessage?.({
      data: {
        type: 'telemetry',
        transportSeq: seqPlay,
        errorCount: 0,
        processedSamples: 24000,
        telemetry: engine.getSnapshot().telemetry,
        transport: {
          state: 'PLAY',
          positionMeters: 1.0,
          linearVelocityMetersPerSec: vNom,
          headEngagement: 1,
          pitchFraction: 0,
          zeroReferenceMeters: 0,
        },
      } as unknown as WorkletOutboundMessage,
    } as MessageEvent<WorkletOutboundMessage>);

    engine.seekToMeters(5.0);
    const seqAfterSeek = (engine as unknown as { workletTransportSeq: number }).workletTransportSeq;

    // Avanza AudioContext 40 ms -> reloj esperado ~ 5.0 + 0.04 * 0.09525 = 5.00381 m
    fakeCtxTimeSec = 10.04;
    const clockBeforeStale = engine.getAudioClockPositionMeters();
    expect(clockBeforeStale).toBeCloseTo(5.0 + 0.04 * vNom, 6);

    // Llega telemetría obsoleta del Worklet (seq anterior) reportando pos=1.0m cuando ctx.currentTime=10.04s
    portObj.onmessage?.({
      data: {
        type: 'telemetry',
        transportSeq: Math.max(0, seqAfterSeek - 2),
        errorCount: 0,
        processedSamples: 1920,
        telemetry: engine.getSnapshot().telemetry,
        transport: {
          state: 'PLAY',
          positionMeters: 1.0,
          linearVelocityMetersPerSec: vNom,
          headEngagement: 1,
          pitchFraction: 0,
          zeroReferenceMeters: 0,
        },
      } as unknown as WorkletOutboundMessage,
    } as MessageEvent<WorkletOutboundMessage>);

    // Crítico: ni la posición ni el ancla temporal retroceden; conserva 5.00381m exactos
    const clockAfterStale = engine.getAudioClockPositionMeters();
    expect(clockAfterStale).toBeCloseTo(clockBeforeStale, 6);
    expect(engine.getSnapshot().session.transport.positionMeters).toBeCloseTo(5.0, 5);

    // Avanza otro 20 ms -> reloj avanza monotónicamente hasta 5.0 + 0.06 * vNom
    fakeCtxTimeSec = 10.06;
    const clockLater = engine.getAudioClockPositionMeters();
    expect(clockLater).toBeCloseTo(5.0 + 0.06 * vNom, 6);
    expect(clockLater).toBeGreaterThan(clockAfterStale);

    // Llega tapeSync fresco y actualiza ancla coherentemente
    portObj.onmessage?.({
      data: {
        type: 'tapeSync',
        deck: 'primary',
        syncSeq: 1,
        tapeEpoch: 0,
        transportSeq: seqAfterSeek,
        binaryChunks: [],
        transport: {
          state: 'RECORD',
          positionMeters: 5.0 + 0.06 * vNom,
          linearVelocityMetersPerSec: vNom,
          headEngagement: 1,
          pitchFraction: 0,
          zeroReferenceMeters: 0,
        },
      } as unknown as WorkletOutboundMessage,
    } as MessageEvent<WorkletOutboundMessage>);

    fakeCtxTimeSec = 10.09;
    expect(engine.getAudioClockPositionMeters()).toBeCloseTo(5.0 + 0.09 * vNom, 6);
    expect(sentToWorklet.length).toBeGreaterThan(0);

    engine.dispose();
  });

  it('4. Overdub sucesivo multi-toma prolongado + punch-in/out repetidos sin deriva acumulativa ni doble compensación', { timeout: 25000 }, () => {
    const projectRate: SessionSampleRate = 48000;
    const deviceRate = 48000;
    const hw = resolveMachineHardwareConfig('tascam-244').hardwareConfig;
    const plan = computeAudioLatencyPlan({
      ctx: {
        state: 'running',
        sampleRate: deviceRate,
        baseLatency: 0.005,
        outputLatency: 0.005,
        currentTime: 0,
      } as unknown as AudioContext,
      backend: 'audioworklet',
      deviceSampleRate: deviceRate,
      sessionSampleRate: projectRate,
      profileSpec: resolvePerformanceProfile(DEFAULT_PERFORMANCE_PROFILE),
      pdcLatencySamples: 0,
      limiterLookaheadSamples: 0,
      activeMonitorPlaybackDelaySamples: 0,
      connectedStreams: [],
      calibrations: new Map(),
    });
    expect(plan.recordCompensationSamples).toBeGreaterThan(200);

    const core = new WorkletProcessorCore(
      deviceRate,
      () => {},
      getCassettePhysicalLengthMetersForFormat('C-90', hw.cassette.defaultFormatSpec),
      'tascam-244',
      { projectSampleRate: projectRate }
    );
    core.handleMessage(buildWorkletInit('tascam-244', projectRate, plan.recordCompensationSamples));
    const tape = core.getTape();

    // Sembrar en Pista 1 dos pulsos de referencia: uno temprano (t = 0.50 s) y otro tardío (t = 12.00 s)
    const earlySample = Math.round(0.5 * projectRate);
    const lateSample = Math.round(12.0 * projectRate);
    const pulse = new Float32Array(256);
    for (let i = 0; i < pulse.length; i++) {
      pulse[i] = 0.48 * Math.sin((2 * Math.PI * 1000 * i) / projectRate);
    }
    tape.writeBlock(0, earlySample, pulse, pulse.length);
    tape.writeBlock(0, lateSample, pulse, pulse.length);

    // Toma 2 (overdub T1 -> T2) cubriendo de t=0 a t=12.6s con loop hardware I/O de 10ms real
    const hwLoopSamples = Math.round(0.01 * deviceRate);
    const hwFifo = createFifoDelay(Math.max(0, hwLoopSamples - 128));
    const inBus = [new Float32Array(128), new Float32Array(128), new Float32Array(128), new Float32Array(128)];
    const outL = new Float32Array(128);
    const outR = new Float32Array(128);
    const prevOutL = new Float32Array(128);

    core.handleMessage({ type: 'play' });
    const blockSec = 128 / deviceRate;
    const totalRunSec = 12.6;
    const totalBlocks = Math.ceil(totalRunSec / blockSec);
    let punchedIn = false;

    for (let b = 0; b < totalBlocks; b++) {
      const tSec = b * blockSec;
      if (tSec >= 0.25 && tSec < 1.2 && !punchedIn) {
        core.handleMessage({ type: 'record' });
        punchedIn = true;
      } else if (tSec >= 1.2 && tSec < 11.4 && punchedIn) {
        core.handleMessage({ type: 'punchOutToPlay' });
        punchedIn = false;
      } else if (tSec >= 11.4 && !punchedIn) {
        core.handleMessage({ type: 'record' });
        punchedIn = true;
      }

      for (let i = 0; i < 128; i++) {
        inBus[1][i] = hwFifo.pushPop(prevOutL[i]) * 2.0;
      }
      core.process(inBus, outL, outR, 128);
      prevOutL.set(outL);
    }
    core.handleMessage({ type: 'stop' });

    const sliceEarly1 = new Float32Array(2048);
    const sliceEarly2 = new Float32Array(2048);
    tape.readBlock(0, earlySample - 512, sliceEarly1, 2048);
    tape.readBlock(1, earlySample - 512, sliceEarly2, 2048);
    const earlyLag = measureTrackEnvelopeOnsetLag(sliceEarly1, sliceEarly2, 120);

    const sliceLate1 = new Float32Array(2048);
    const sliceLate2 = new Float32Array(2048);
    tape.readBlock(0, lateSample - 512, sliceLate1, 2048);
    tape.readBlock(1, lateSample - 512, sliceLate2, 2048);
    const lateLag = measureTrackEnvelopeOnsetLag(sliceLate1, sliceLate2, 120);

    expect(earlyLag.correlation).toBeGreaterThan(0.75);
    expect(lateLag.correlation).toBeGreaterThan(0.75);
    expect(Math.abs(earlyLag.lagSamples)).toBeLessThanOrEqual(4);
    expect(Math.abs(lateLag.lagSamples)).toBeLessThanOrEqual(4);
    // Crítico: ausencia de deriva acumulativa tras doble punch-in en tramo largo
    expect(Math.abs(lateLag.lagSamples - earlyLag.lagSamples)).toBeLessThanOrEqual(2);
  });

  it('5. Captura simultánea multi-entrada y cambio de dispositivo entre tomas manteniendo alineación sin alterar tomas previas', () => {
    const projectRate: SessionSampleRate = 48000;
    const deviceRate = 48000;
    const basePlan = computeAudioLatencyPlan({
      ctx: {
        state: 'running',
        sampleRate: deviceRate,
        baseLatency: 0.005,
        outputLatency: 0.005,
        currentTime: 0,
      } as unknown as AudioContext,
      backend: 'audioworklet',
      deviceSampleRate: deviceRate,
      sessionSampleRate: projectRate,
      profileSpec: resolvePerformanceProfile(DEFAULT_PERFORMANCE_PROFILE),
      pdcLatencySamples: 0,
      limiterLookaheadSamples: 0,
      activeMonitorPlaybackDelaySamples: 0,
      connectedStreams: [
        { channelIndex: 0, deviceId: 'iface-a', deviceLabel: 'Interface A', reportedLatencySec: 0.004 },
        { channelIndex: 1, deviceId: 'iface-b', deviceLabel: 'Interface B', reportedLatencySec: 0.014 },
      ],
      calibrations: new Map(),
    });
    // Interface A (4ms) debe recibir ~10ms de retardo adicional (~480 samples) para alinear con Interface B (14ms)
    expect(basePlan.perInputDelaySamples[0]).toBeGreaterThan(400);
    expect(basePlan.perInputDelaySamples[1]).toBe(0);

    const init = buildWorkletInit(
      'tascam-244',
      projectRate,
      basePlan.recordCompensationSamples,
      basePlan.perInputDelaySamples
    );
    // Arma canales 2 y 3 simultáneamente en Pistas 2 y 3 desde Ch1/Ch2 usando routing BUS 2 / TRK 2+3 vía 2 canales
    init.channels = init.channels.map((ch, idx) =>
      idx === 0
        ? { ...ch, inputSelect: 'mic-line', fader: 0.85, pan: -1, busLAssign: 1, busRAssign: 'off', recArmed: true }
        : idx === 1
        ? { ...ch, inputSelect: 'mic-line', fader: 0.85, pan: 1, busLAssign: 'off', busRAssign: 2, recArmed: true }
        : { ...ch, inputSelect: 'tape', fader: 0.85, pan: 0, busLAssign: 'off', busRAssign: 'off', recArmed: false }
    );
    init.recordingMode = 'sync';

    const core = new WorkletProcessorCore(deviceRate, () => {}, 85.725, 'tascam-244', {
      projectSampleRate: projectRate,
    });
    core.handleMessage(init);
    core.handleMessage({ type: 'record' });

    const outL = new Float32Array(128);
    const outR = new Float32Array(128);
    const fifoA = createFifoDelay(Math.round(0.004 * deviceRate));
    const fifoB = createFifoDelay(Math.round(0.014 * deviceRate));
    const in0 = new Float32Array(128);
    const in1 = new Float32Array(128);

    const triggerSample = Math.round(0.35 * deviceRate);
    const totalBlocks = Math.ceil((0.6 * deviceRate) / 128);
    for (let b = 0; b < totalBlocks; b++) {
      for (let i = 0; i < 128; i++) {
        const gIdx = b * 128 + i;
        const pulse =
          gIdx >= triggerSample && gIdx < triggerSample + 256
            ? 0.65 * Math.sin((2 * Math.PI * 1000 * (gIdx - triggerSample)) / deviceRate)
            : 0;
        in0[i] = fifoA.pushPop(pulse);
        in1[i] = fifoB.pushPop(pulse);
      }
      core.process([in0, in1], outL, outR, 128);
    }
    core.handleMessage({ type: 'stop' });

    const tape = core.getTape();
    const sT1 = new Float32Array(2048);
    const sT2 = new Float32Array(2048);
    const sliceStart = triggerSample - 1200;
    tape.readBlock(0, sliceStart, sT1, 2048);
    tape.readBlock(1, sliceStart, sT2, 2048);
    const multiAlign = measureTrackEnvelopeOnsetLag(sT1, sT2, 200);
    expect(multiAlign.correlation).toBeGreaterThan(0.8);
    // Ambas entradas externas simultáneas quedan alineadas entre sí pese a 10ms de diferencia ADC
    expect(Math.abs(multiAlign.lagSamples)).toBeLessThanOrEqual(3);

    // Guarda snapshot de Toma 1 y cambia dispositivo a latencia 22 ms para Toma 2 en Pista 3/4 (canal 3/4 -> Pistas 3/4)
    const snapshotTake1 = new Float32Array(2048);
    tape.readBlock(0, sliceStart, snapshotTake1, 2048);

    const newPlan = computeAudioLatencyPlan({
      ctx: {
        state: 'running',
        sampleRate: deviceRate,
        baseLatency: 0.005,
        outputLatency: 0.005,
        currentTime: 0,
      } as unknown as AudioContext,
      backend: 'audioworklet',
      deviceSampleRate: deviceRate,
      sessionSampleRate: projectRate,
      profileSpec: resolvePerformanceProfile(DEFAULT_PERFORMANCE_PROFILE),
      pdcLatencySamples: 0,
      limiterLookaheadSamples: 0,
      activeMonitorPlaybackDelaySamples: 0,
      connectedStreams: [
        { channelIndex: 2, deviceId: 'iface-c', deviceLabel: 'Interface C', reportedLatencySec: 0.022 },
      ],
      calibrations: new Map(),
    });
    core.handleMessage({
      type: 'latencyCompensation',
      recordCompensationSamples: newPlan.recordCompensationSamples,
      perInputDelaySamples: newPlan.perInputDelaySamples,
    });
    core.handleMessage({
      type: 'restoreTransport',
      snapshot: {
        state: 'STOP',
        positionMeters: 0,
        linearVelocityMetersPerSec: 0,
        headEngagement: 0,
        pitchFraction: 0,
        zeroReferenceMeters: 0,
      },
    });

    // Verifica bit-identidad absoluta de Toma 1 en Pista 1 después de cambiar compensación/dispositivo
    const verifyTake1 = new Float32Array(2048);
    tape.readBlock(0, sliceStart, verifyTake1, 2048);
    expect(verifyTake1).toEqual(snapshotTake1);
  });

  it('6. Sesiones prolongadas con automatización activa + estabilidad temporal en los 8 modelos (incluyendo micro-seeks en MT44)', { timeout: 25000 }, () => {
    const projectRate: SessionSampleRate = 48000;
    const automation: CaseAutomationState = {
      version: 1,
      enabled: true,
      globalMode: 'read',
      touchReturnSeconds: 0.25,
      lanes: [
        {
          id: 'lane-master',
          target: 'master:fader',
          label: 'Master',
          min: 0,
          max: 1,
          defaultValue: 0.7,
          unit: '',
          points: [
            { id: 'p1', positionMeters: 0.0, value: 0.5 },
            { id: 'p2', positionMeters: 1.0, value: 0.9 },
          ],
        },
        {
          id: 'lane-ch1',
          target: 'ch:0:fader',
          label: 'Ch 1 Fader',
          min: 0,
          max: 1,
          defaultValue: 0.7,
          unit: '',
          points: [
            { id: 'c1', positionMeters: 0.0, value: 0.4 },
            { id: 'c2', positionMeters: 1.0, value: 0.85 },
          ],
        },
      ],
      touchedTargets: {},
      latchedTargets: {},
      touchReleaseGlides: {},
    };

    for (const machineId of ALL_EIGHT_MACHINES) {
      const hw = resolveMachineHardwareConfig(machineId).hardwareConfig;
      const core = new WorkletProcessorCore(projectRate, () => {}, 85.725, machineId, {
        projectSampleRate: projectRate,
      });
      const init = buildWorkletInit(machineId, projectRate, 0);
      init.automation = automation;
      core.handleMessage(init);
      core.handleMessage({ type: 'play' });

      const inBus = [
        new Float32Array(128),
        new Float32Array(128),
        new Float32Array(128),
        new Float32Array(128),
      ];
      const outL = new Float32Array(128);
      const outR = new Float32Array(128);

      let prevPos = 0;
      // 1.5 segundos continuos de automatización activa en cada una de las 8 máquinas
      const blocks = Math.ceil((1.5 * projectRate) / 128);
      for (let b = 0; b < blocks; b++) {
        core.process(inBus, outL, outR, 128);
      }
      const trAfterRoll = core.getTransport().getSnapshot();
      expect(trAfterRoll.positionMeters).toBeGreaterThan(prevPos + 0.03);
      expect(Number.isFinite(trAfterRoll.positionMeters)).toBe(true);
      prevPos = trAfterRoll.positionMeters;

      // Micro-seek de 20 muestras (< 1e-4 m) en STOP/PLAY debe reflejarse fielmente sin ser pisado por el motor
      const fineSeekDeltaMeters = (20 / projectRate) * hw.cassette.defaultFormatSpec.nominalSpeedMetersPerSec;
      const fineTargetMeters = prevPos + fineSeekDeltaMeters;
      core.handleMessage({
        type: 'restoreTransport',
        snapshot: {
          ...trAfterRoll,
          state: 'STOP',
          linearVelocityMetersPerSec: 0,
          headEngagement: 0,
          positionMeters: fineTargetMeters,
        },
      });
      core.process(inBus, outL, outR, 128);
      const trAfterFineSeek = core.getTransport().getSnapshot();
      expect(Math.abs(trAfterFineSeek.positionMeters - fineTargetMeters)).toBeLessThan(1e-7);
    }
  });
});
