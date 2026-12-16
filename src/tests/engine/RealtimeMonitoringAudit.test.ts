// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { AudioEngine } from '../../engine/AudioEngine';
import { WorkletProcessorCore } from '../../engine/WorkletProcessorCore';
import type { WorkletInboundMessage, WorkletOutboundMessage } from '../../engine/WorkletProcessorCore';
import { Tascam244DspKernel } from '../../dsp/tape/TapeCoreKernel';
import { SparseTapeMedium } from '../../cassette/Cassette';
import { getCassettePhysicalLengthMetersForFormat } from '../../cassette/CassetteFormat';
import { TransportEngine } from '../../engine/TransportEngine';
import { resolveMachineHardwareConfig } from '../../machines/MachineRegistry';
import type { MachineId } from '../../machines/Machine';
import { createInitialSessionForMachine } from '../../session/Session';
import {
  createDefaultClarion5500SystemSessionExtension,
  createDefaultCutecMr402SystemSessionExtension,
  createDefaultFostexX15SystemSessionExtension,
  createDefaultYamahaMt44SystemSessionExtension,
} from '../../session/MachineSessionExtensions';
import { createDefaultMm30SessionState } from '../../machines/yamahaMt44/Mm30MixerUnit';
import { getDefaultParamsForProcessor } from '../../dsp/effects/UniversalProcessorCatalog';
import type { UniversalRoutingGraphConfig } from '../../routing/UniversalRoutingTypes';
import type { SessionSampleRate } from '../../audio/AudioStandard';
import { computeSrcLatencyDetails } from '../../engine/AudioLatencyManager';

function measureRms(buf: Float32Array, start = 0, end = buf.length): number {
  let sumSq = 0;
  const count = Math.max(1, end - start);
  for (let i = start; i < end; i++) {
    sumSq += buf[i] * buf[i];
  }
  return Math.sqrt(sumSq / count);
}

function measureToneMagnitudeAt(buf: Float32Array, freqHz: number, sampleRate: number): number {
  let re = 0;
  let im = 0;
  const n = Math.max(1, buf.length);
  for (let i = 0; i < n; i++) {
    const phi = (2 * Math.PI * freqHz * i) / sampleRate;
    re += buf[i] * Math.cos(phi);
    im -= buf[i] * Math.sin(phi);
  }
  return (2 * Math.sqrt(re * re + im * im)) / n;
}

function findPeakSampleIndex(buf: Float32Array, start = 0, end = buf.length): { index: number; peak: number } {
  let bestIdx = -1;
  let bestVal = 0;
  for (let i = start; i < end; i++) {
    const a = Math.abs(buf[i]);
    if (a > bestVal) {
      bestVal = a;
      bestIdx = i;
    }
  }
  return { index: bestIdx, peak: bestVal };
}

function cloneRoutingConfig(base: UniversalRoutingGraphConfig): UniversalRoutingGraphConfig {
  return {
    ...base,
    processorSlots: base.processorSlots.map((slot) => ({ ...slot, params: { ...slot.params } })),
  };
}

function withMasterLimiterRouting(base: UniversalRoutingGraphConfig): UniversalRoutingGraphConfig {
  const next = cloneRoutingConfig(base);
  const masterLimSlot =
    next.processorSlots.find((s) => s.id === 'slot-master-3') ??
    next.processorSlots.find((s) => s.id.startsWith('slot-master-')) ??
    next.processorSlots[0];
  if (masterLimSlot) {
    masterLimSlot.bypassed = false;
    masterLimSlot.processorType = 'brickwall-limiter';
    masterLimSlot.params = getDefaultParamsForProcessor('brickwall-limiter');
  }
  return next;
}

function withMasterLimiterPdcAndCh1InsertRouting(
  base: UniversalRoutingGraphConfig
): UniversalRoutingGraphConfig {
  const next = withMasterLimiterRouting(base);
  const masterSat = next.processorSlots.find((s) => s.id === 'slot-master-sat');
  if (masterSat) {
    masterSat.bypassed = false;
    masterSat.processorType = 'case-reel-tape';
    masterSat.params = getDefaultParamsForProcessor('case-reel-tape');
  }
  const masterEq = next.processorSlots.find((s) => s.id === 'slot-master-eq');
  if (masterEq) {
    masterEq.bypassed = false;
    masterEq.processorType = 'parametric-bus-eq';
    masterEq.params = {
      ...getDefaultParamsForProcessor('parametric-bus-eq'),
      lowGainDb: 3,
      highGainDb: 2,
    };
  }
  const ch1PostEq = next.processorSlots.find((s) => s.id === 'slot-ch1-posteq-1');
  if (ch1PostEq) {
    ch1PostEq.bypassed = false;
    ch1PostEq.processorType = 'parametric-bus-eq';
    ch1PostEq.params = {
      ...getDefaultParamsForProcessor('parametric-bus-eq'),
      highGainDb: 4,
    };
  }
  return next;
}

function createKernelForMachine(machineId: MachineId, sampleRate: SessionSampleRate = 48000) {
  const hw = resolveMachineHardwareConfig(machineId).hardwareConfig;
  const lenMeters = getCassettePhysicalLengthMetersForFormat(
    hw.cassette.defaultLengthCode,
    hw.cassette.defaultFormatSpec
  );
  const tape = new SparseTapeMedium(lenMeters, hw.tapeSpeed.nominalSpeedMetersPerSec, sampleRate);
  const secondaryTape = hw.controls.hasSecondaryStereoDeck
    ? new SparseTapeMedium(lenMeters, hw.tapeSpeed.nominalSpeedMetersPerSec, sampleRate)
    : null;
  const transport = new TransportEngine(lenMeters, hw.transport, hw.cassette.defaultFormatSpec);
  const session = createInitialSessionForMachine({
    id: `mon-audit-${machineId}`,
    cassetteId: `cas-audit-${machineId}`,
    machineId,
    sampleRate,
  });
  const kernel = new Tascam244DspKernel(
    sampleRate,
    tape,
    transport,
    hw,
    secondaryTape
  );
  kernel.setPerformanceProfile('low-latency');
  kernel.setDbxEnabled(false);
  session.mixer.channels.forEach((c, idx) => kernel.setChannelState(idx, c, true));
  kernel.setMasterFader(session.mixer.masterFader, true);
  kernel.setPhonesLevel(0.75, true);
  kernel.setMonitoringMode(session.monitoringMode);
  if (session.fostexPhonesSource) {
    kernel.setFostexPhonesSource(session.fostexPhonesSource);
  }
  return { hw, lenMeters, tape, secondaryTape, transport, session, kernel };
}

function buildAuditWorkletInit(
  machineId: MachineId,
  sampleRate: SessionSampleRate
): Extract<WorkletInboundMessage, { type: 'initState' }> {
  const sess = createInitialSessionForMachine({
    id: `mon-worklet-${machineId}`,
    cassetteId: `cas-worklet-${machineId}`,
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
    channels: sess.mixer.channels,
    recordingMode: hw.recording.defaultMode,
    monitoringMode: sess.monitoringMode,
    dbxEnabled: false,
    masterFader: 0.75,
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
    recordCompensationSamples: 0,
    perInputDelaySamples: [0, 0, 0, 0, 0, 0],
  };
}

function createWorkletBackedAudioEngine(
  machineId: MachineId,
  sessionSampleRate: SessionSampleRate,
  deviceSampleRate: number
) {
  let workletCore: WorkletProcessorCore | null = null;
  let lastCreatedCore: WorkletProcessorCore | null = null;
  let inboundMessages: WorkletInboundMessage[] = [];
  const mockNode = () => ({ connect: () => {}, disconnect: () => {} });
  const fakeCtx = {
    sampleRate: deviceSampleRate,
    state: 'running' as AudioContextState,
    baseLatency: 128 / deviceSampleRate,
    outputLatency: 256 / deviceSampleRate,
    destination: mockNode(),
    audioWorklet: { addModule: async () => {} },
    resume: async () => {},
    close: async () => {},
    createChannelMerger: () => mockNode(),
    createGain: () => mockNode(),
    createScriptProcessor: () => ({ ...mockNode(), onaudioprocess: null }),
  };

  const engine = new AudioEngine(undefined, {
    machineId,
    sampleRate: sessionSampleRate,
    createAudioContext: () => fakeCtx as unknown as AudioContext,
    createWorkletNode: () => {
      const node = {
        port: {
          onmessage: null as ((ev: MessageEvent<WorkletOutboundMessage>) => void) | null,
          postMessage: (data: unknown) => {
            const msg = data as WorkletInboundMessage;
            inboundMessages.push(msg);
            workletCore?.handleMessage(msg);
          },
        },
        onprocessorerror: null,
        connect: () => {},
        disconnect: () => {},
      };
      workletCore = new WorkletProcessorCore(
        deviceSampleRate,
        (outbound) => {
          node.port.onmessage?.({ data: outbound } as MessageEvent<WorkletOutboundMessage>);
        },
        undefined,
        machineId,
        { projectSampleRate: sessionSampleRate }
      );
      lastCreatedCore = workletCore;
      return node as unknown as AudioWorkletNode;
    },
    workletModuleUrl: '/mock/mon-audit-worklet.js',
  });

  const pumpWorkletTelemetry = (blocks = 8) => {
    if (!lastCreatedCore) return;
    const bs = 128;
    const z = new Float32Array(bs);
    const oL = new Float32Array(bs);
    const oR = new Float32Array(bs);
    for (let i = 0; i < blocks; i++) {
      lastCreatedCore.process([z, z, z, z], oL, oR, bs);
    }
  };

  return { engine, pumpWorkletTelemetry, inboundMessages };
}

describe('Fase 2 · Optimización 03: Auditoría de monitorización en tiempo real', () => {
  it('Clarion 5500: activar altavoces 30W/XS-5500 no suma PHONES encima (+6 dB duplicado) y preserva filtrado XS-5500', () => {
    const { kernel } = createKernelForMachine('clarion-5500', 48000);
    const bs = 128;
    const lowFreqIn = new Float32Array(bs);
    const outL = new Float32Array(bs);
    const outR = new Float32Array(bs);
    const lineL = new Float32Array(bs);
    const lineR = new Float32Array(bs);

    const runClarionCase = (speakerMonitorEnabled: boolean, xs5500SpeakersEnabled: boolean, phonesLevel: number) => {
      kernel.resetAllDspStates();
      const ext = createDefaultClarion5500SystemSessionExtension();
      ext.xa5500.channels[0].inputSource = 'mic-line';
      ext.xa5500.channels[0].fader = 0.75;
      ext.xa5500.channels[0].monitorLevel = 0;
      ext.xa5500.masterLevel = 0.75;
      ext.xa5500.phonesLevel = phonesLevel;
      ext.xd5500.phonesLevel = phonesLevel;
      ext.xa5500.speakerMonitorEnabled = speakerMonitorEnabled;
      ext.xa5500.xs5500SpeakersEnabled = xs5500SpeakersEnabled;
      kernel.applyClarion5500Extension(ext, true);
      kernel.setPhonesLevel(phonesLevel, true);

      let rmsOut = 0;
      let rmsLine = 0;
      for (let b = 0; b < 30; b++) {
        for (let i = 0; i < bs; i++) {
          // 50 Hz sine: attenuated by XS-5500 78 Hz HPF if speaker emulation is uncorrupted
          lowFreqIn[i] = 0.08 * Math.sin((2 * Math.PI * 50 * (b * bs + i)) / 48000);
        }
        kernel.processBlock({
          inputs: [lowFreqIn],
          outputs: [outL, outR],
          lineOut: [lineL, lineR],
          blockSize: bs,
        });
        if (b >= 22) {
          rmsOut += measureRms(outL);
          rmsLine += measureRms(lineL);
        }
      }
      return { rmsOut: rmsOut / 8, rmsLine: rmsLine / 8 };
    };

    const phonesOnly = runClarionCase(false, false, 0.7);
    const speakerFlatWithPhones = runClarionCase(true, false, 0.7);
    const speakerXs5500WithPhones = runClarionCase(true, true, 0.7);

    expect(phonesOnly.rmsOut).toBeGreaterThan(0.05);
    expect(speakerFlatWithPhones.rmsOut / speakerFlatWithPhones.rmsLine).toBeCloseTo(1.0, 2);
    expect(speakerXs5500WithPhones.rmsOut).toBeLessThan(speakerFlatWithPhones.rmsOut * 0.6);
  });

  it('Fostex 250 y TASCAM 244: sin fuga de Line Out ni suma doble canal+LineOut con Phones=0 en WorkletProcessorCore', () => {
    const sr: SessionSampleRate = 48000;
    const bs = 128;

    const fostexHw = resolveMachineHardwareConfig('fostex-250').hardwareConfig;
    const fostexLen = getCassettePhysicalLengthMetersForFormat(
      fostexHw.cassette.defaultLengthCode,
      fostexHw.cassette.defaultFormatSpec
    );
    const fostexCore = new WorkletProcessorCore(sr, () => {}, fostexLen, 'fostex-250', {
      projectSampleRate: sr,
    });
    const fostexInit = buildAuditWorkletInit('fostex-250', sr);
    fostexCore.handleMessage({
      ...fostexInit,
      channels: fostexInit.channels.map((c, idx) => ({
        ...c,
        inputSelect: idx === 0 ? 'line' : 'off',
        trimDb: 0,
        fader: 0.75,
        monmixLevel: 0.75,
        busAssignGroup: idx === 0 ? '1-2' : 'off',
      })),
      masterFader: 0.75,
      monitoringMode: 'remix',
      phonesLevel: 0,
      fostexPhonesSource: 'monmix',
    });

    const tone = new Float32Array(bs);
    const outL = new Float32Array(bs);
    const outR = new Float32Array(bs);
    let maxAbsFostex = 0;
    for (let b = 0; b < 8; b++) {
      for (let i = 0; i < bs; i++) {
        tone[i] = 0.25 * Math.sin((2 * Math.PI * 1000 * (b * bs + i)) / sr);
      }
      fostexCore.process([tone], outL, outR, bs);
      for (let i = 0; i < bs; i++) {
        maxAbsFostex = Math.max(maxAbsFostex, Math.abs(outL[i]), Math.abs(outR[i]));
      }
    }
    expect(maxAbsFostex).toBeLessThan(1e-6);

    const tascamHw = resolveMachineHardwareConfig('tascam-244').hardwareConfig;
    const tascamLen = getCassettePhysicalLengthMetersForFormat(
      tascamHw.cassette.defaultLengthCode,
      tascamHw.cassette.defaultFormatSpec
    );
    const runTascamRemixZeroPhones = (monitorEnabled: boolean) => {
      const core = new WorkletProcessorCore(sr, () => {}, tascamLen, 'tascam-244', {
        projectSampleRate: sr,
      });
      const tInit = buildAuditWorkletInit('tascam-244', sr);
      core.handleMessage({
        ...tInit,
        channels: tInit.channels.map((c, idx) => ({
          ...c,
          inputSelect: idx === 0 ? 'line' : 'off',
          trimDb: 0,
          fader: 0.75,
          pan: 0,
          busLAssign: idx === 0 ? 1 : 'off',
          busRAssign: idx === 0 ? 2 : 'off',
          monitorEnabled: idx === 0 ? monitorEnabled : false,
          monitorSource: 'channel',
          monitorLevel: 0.7,
        })),
        masterFader: 0.75,
        monitoringMode: 'remix',
        phonesLevel: 0,
        dbxEnabled: false,
      });
      let rms = 0;
      for (let b = 0; b < 16; b++) {
        for (let i = 0; i < bs; i++) {
          tone[i] = 0.1 * Math.sin((2 * Math.PI * 1000 * (b * bs + i)) / sr);
        }
        core.process([tone], outL, outR, bs);
        if (b >= 10) rms += measureRms(outL);
      }
      return rms / 6;
    };

    const baselineLineOut = runTascamRemixZeroPhones(false);
    const withChMonPhonesZero = runTascamRemixZeroPhones(true);
    expect(baselineLineOut).toBeGreaterThan(0.01);
    expect(withChMonPhonesZero / baselineLineOut).toBeCloseTo(1.0, 2);
  });

  it('TEAC 144 / TASCAM 244 / TASCAM 246: REMIX + monitor de canal elimina duplicación Master/PDC/Channel-Insert y respeta MON VOL=0', () => {
    const sr: SessionSampleRate = 48000;
    const bs = 128;
    const impulse = new Float32Array(bs);
    const zero = new Float32Array(bs);
    const outL = new Float32Array(bs);
    const outR = new Float32Array(bs);
    const lineL = new Float32Array(bs);
    const lineR = new Float32Array(bs);

    for (const mId of ['teac-144', 'tascam-244', 'tascam-246'] as const) {
      const { kernel, session, tape, transport, hw } = createKernelForMachine(mId, sr);
      kernel.setUniversalRoutingConfig(
        withMasterLimiterPdcAndCh1InsertRouting(session.universalRouting!)
      );
      const lat = kernel.getLatencyBreakdownSamples();
      const totalMasterDelay = lat.pdcLatencySamples + lat.limiterLookaheadSamples;
      expect(lat.pdcLatencySamples).toBeGreaterThan(20);
      expect(lat.limiterLookaheadSamples).toBeGreaterThanOrEqual(8);

      const ch0Base = {
        ...session.mixer.channels[0],
        inputSelect: 'line' as const,
        trimDb: 0,
        fader: 0.78,
        pan: 0,
        busLAssign: 1 as const,
        busRAssign: 2 as const,
        monitorEnabled: true,
        monitorSource: 'input' as const,
        monitorLevel: 0.75,
      };
      const ch1Muted = {
        ...session.mixer.channels[1],
        inputSelect: 'off' as const,
      };
      kernel.setChannelState(0, ch0Base, true);
      kernel.setChannelState(1, ch1Muted, true);
      kernel.setMonitoringMode('remix');
      kernel.setPhonesLevel(0.75, true);

      // Case 1: REMIX + ch0 monitorEnabled=true -> phones receives ONLY 1x zero-delay chMon, ZERO Master/PDC ghost peak; lineOut still has full Master/PDC delay!
      kernel.resetAllDspStates();
      const phonesBuf = new Float32Array(512);
      const lineBuf = new Float32Array(512);
      for (let b = 0; b < 4; b++) {
        impulse.fill(0);
        if (b === 0) impulse[20] = 0.22;
        kernel.processBlock({
          inputs: [b === 0 ? impulse : zero],
          outputs: [outL, outR],
          lineOut: [lineL, lineR],
          blockSize: bs,
        });
        phonesBuf.set(outL, b * bs);
        lineBuf.set(lineL, b * bs);
      }
      const directPeak = findPeakSampleIndex(phonesBuf, 0, 40);
      expect(directPeak.peak).toBeGreaterThan(0.02);
      expect(Math.abs(directPeak.index - 20)).toBeLessThanOrEqual(2);

      // Ensure no secondary delayed Master/PDC ghost echo arrives in phones around 20 + totalMasterDelay!
      const ghostPeak = findPeakSampleIndex(
        phonesBuf,
        Math.max(45, 20 + totalMasterDelay - 24),
        Math.min(512, 20 + totalMasterDelay + 24)
      );
      expect(ghostPeak.peak).toBeLessThan(directPeak.peak * 0.02);

      // Meanwhile lineOut retains the full Master PDC + Lookahead chain untouched
      const linePeak = findPeakSampleIndex(lineBuf, 0, 512);
      expect(linePeak.peak).toBeGreaterThan(0.01);
      expect(Math.abs(linePeak.index - (20 + totalMasterDelay))).toBeLessThanOrEqual(6);

      // Case 2: MON VOL = 0 in REMIX -> phones mutes cleanly (< 1e-5) without Master bleed, while lineOut continues outputting
      kernel.setChannelState(0, { ...ch0Base, monitorLevel: 0 }, true);
      kernel.resetAllDspStates();
      const tone = new Float32Array(bs);
      let mutedPhonesRms = 0;
      let mutedPhonesTone1k = 0;
      let activeLineRms = 0;
      for (let b = 0; b < 12; b++) {
        for (let i = 0; i < bs; i++) {
          tone[i] = 0.15 * Math.sin((2 * Math.PI * 1000 * (b * bs + i)) / sr);
        }
        kernel.processBlock({
          inputs: [tone],
          outputs: [outL, outR],
          lineOut: [lineL, lineR],
          blockSize: bs,
        });
        if (b >= 6) {
          mutedPhonesRms += measureRms(outL);
          mutedPhonesTone1k += measureToneMagnitudeAt(outL, 1000, sr);
          activeLineRms += measureRms(lineL);
        }
      }
      // Zero 1 kHz live-signal bleed (< -110 dB) into phones while lineOut still carries full Master signal
      expect(mutedPhonesTone1k / 6).toBeLessThan(1e-5);
      expect(mutedPhonesRms / 6).toBeLessThan(5e-5);
      expect(activeLineRms / 6).toBeGreaterThan(0.01);

      // Case 3: Track 2 Tape playback co-exists with Ch 1 chMon in REMIX and still passes through shadow Master/PDC in phones!
      kernel.setChannelState(0, ch0Base, true);
      kernel.setChannelState(
        1,
        {
          ...session.mixer.channels[1],
          inputSelect: 'tape',
          trimDb: 0,
          fader: 0.78,
          pan: 0,
          busLAssign: 1,
          busRAssign: 2,
          monitorEnabled: false,
        },
        true
      );
      transport.seekToMeters(0.05);
      transport.pressPlay();
      // Spin up motor until PLAY reaches steady nominal speed before placing Track 2 tape burst
      for (let b = 0; b < 400; b++) {
        kernel.processBlock({
          inputs: [zero, zero],
          outputs: [outL, outR],
          lineOut: [lineL, lineR],
          blockSize: bs,
        });
        if (transport.getSnapshot().state === 'PLAY') break;
      }
      const playSnap = transport.getSnapshot();
      expect(playSnap.state).toBe('PLAY');
      const headSampleNow = Math.round(
        (playSnap.positionMeters * sr) / hw.tapeSpeed.nominalSpeedMetersPerSec
      );
      for (let k = 0; k < 256; k++) {
        const s = 0.4 * Math.sin((2 * Math.PI * 660 * k) / sr);
        tape.writeSample(1, headSampleNow + 64 + k, s);
      }
      const ch2PhonesCapture = new Float32Array(bs * 16);
      for (let b = 0; b < 16; b++) {
        kernel.processBlock({
          inputs: [zero, zero],
          outputs: [outL, outR],
          lineOut: [lineL, lineR],
          blockSize: bs,
        });
        ch2PhonesCapture.set(outL, b * bs);
      }
      const trPeak = findPeakSampleIndex(ch2PhonesCapture, 0, ch2PhonesCapture.length);
      expect(trPeak.peak).toBeGreaterThan(0.005);
      transport.pressStop();
    }
  });

  it('Atribución exacta de retardo Master PDC/Lookahead y verificación por impulso en los 8 modelos', () => {
    const sr: SessionSampleRate = 48000;
    const bs = 128;
    const impulseBlock = new Float32Array(bs);
    const zeroBlock = new Float32Array(bs);
    const outL = new Float32Array(bs);
    const outR = new Float32Array(bs);
    const lineL = new Float32Array(bs);
    const lineR = new Float32Array(bs);

    const measureMonitorImpulseLag = (
      kernel: Tascam244DspKernel
    ): { expectedMasterDelay: number; measuredLag: number; limiterLookahead: number } => {
      kernel.resetAllDspStates();
      const expectedMasterDelay = kernel.getActivePlaybackMonitorDelaySamples();
      const limiterLookahead = kernel.getLatencyBreakdownSamples().limiterLookaheadSamples;

      const total = new Float32Array(512);
      for (let b = 0; b < 4; b++) {
        impulseBlock.fill(0);
        if (b === 0) impulseBlock[20] = 0.25;
        kernel.processBlock({
          inputs: [b === 0 ? impulseBlock : zeroBlock],
          outputs: [outL, outR],
          lineOut: [lineL, lineR],
          blockSize: bs,
        });
        total.set(outL, b * bs);
      }
      const peak = findPeakSampleIndex(total);
      expect(peak.peak).toBeGreaterThan(0.005);
      return {
        expectedMasterDelay,
        measuredLag: peak.index - 20,
        limiterLookahead,
      };
    };

    // 1) TASCAM 244 / 246 / TEAC 144: CUE = 0 delay, REMIX = limiterLookahead
    for (const mId of ['tascam-244', 'tascam-246', 'teac-144'] as const) {
      const { kernel, session } = createKernelForMachine(mId, sr);
      kernel.setUniversalRoutingConfig(withMasterLimiterRouting(session.universalRouting!));
      const lim = kernel.getLatencyBreakdownSamples().limiterLookaheadSamples;
      expect(lim).toBeGreaterThanOrEqual(8);

      const ch0 = {
        ...session.mixer.channels[0],
        inputSelect: 'line' as const,
        trimDb: 0,
        fader: 0.78,
        pan: 0,
        busLAssign: 1 as const,
        busRAssign: 2 as const,
        monitorEnabled: true,
        monitorSource: 'input' as const,
        monitorLevel: 0.75,
      };
      kernel.setChannelState(0, ch0, true);

      kernel.setMonitoringMode('cue');
      const cueRes = measureMonitorImpulseLag(kernel);
      expect(cueRes.expectedMasterDelay).toBe(0);
      expect(cueRes.measuredLag).toBeLessThanOrEqual(2);

      kernel.setChannelState(0, { ...ch0, monitorEnabled: false, monitorLevel: 0 }, true);
      kernel.setMonitoringMode('remix');
      const remixRes = measureMonitorImpulseLag(kernel);
      expect(remixRes.expectedMasterDelay).toBe(lim);
      expect(Math.abs(remixRes.measuredLag - lim)).toBeLessThanOrEqual(2);
    }

    // 2) Fostex 250: MONMIX and BUS 1-4 both tap pre-Master (0 delay)
    {
      const { kernel, session } = createKernelForMachine('fostex-250', sr);
      kernel.setUniversalRoutingConfig(withMasterLimiterRouting(session.universalRouting!));
      kernel.setChannelState(
        0,
        {
          ...session.mixer.channels[0],
          inputSelect: 'line',
          trimDb: 0,
          fader: 0.78,
          monmixLevel: 0.75,
          busAssignGroup: '1-2',
        },
        true
      );
      kernel.setFostexTrackRecStates(['record-ready', 'safe', 'safe', 'safe']);
      kernel.setFostexPhonesSource('monmix');
      const mmRes = measureMonitorImpulseLag(kernel);
      expect(mmRes.expectedMasterDelay).toBe(0);
      expect(mmRes.measuredLag).toBeLessThanOrEqual(2);

      kernel.setFostexPhonesSource('bus-1');
      const bus1Res = measureMonitorImpulseLag(kernel);
      expect(bus1Res.expectedMasterDelay).toBe(0);
      expect(bus1Res.measuredLag).toBeLessThanOrEqual(2);
    }

    // 3) Yamaha MT44: CUE (MT44) = 0 delay, REMIX (MM30) = limiterLookahead
    {
      const { kernel, session } = createKernelForMachine('yamaha-mt44', sr);
      kernel.setUniversalRoutingConfig(withMasterLimiterRouting(session.universalRouting!));
      const lim = kernel.getLatencyBreakdownSamples().limiterLookaheadSamples;
      const yExt = createDefaultYamahaMt44SystemSessionExtension();
      const mm30 = createDefaultMm30SessionState();
      mm30.channels[0].inputSource = 'mic-line';
      mm30.channels[0].trimDb = 0;
      mm30.channels[0].fader = 0.78;
      mm30.masterFader = 0.78;
      mm30.phonesLevel = 0.75;
      yExt.mm30 = mm30 as unknown as Record<string, unknown>;
      yExt.mt44.tracks[0].mode = 'rec';
      yExt.mt44.tracks[0].recLevel = 0.75;
      yExt.mt44.phonesLevel = 0.75;
      kernel.applyYamahaMt44Extension(yExt);
      kernel.setPhonesLevel(0.75, true);

      kernel.setMonitoringMode('cue');
      expect(kernel.getActivePlaybackMonitorDelaySamples()).toBe(0);

      kernel.setMonitoringMode('remix');
      const mm30Res = measureMonitorImpulseLag(kernel);
      expect(mm30Res.expectedMasterDelay).toBe(lim);
      expect(Math.abs(mm30Res.measuredLag - lim)).toBeLessThanOrEqual(2);

      kernel.setMonitoringMode('aux');
      expect(kernel.getActivePlaybackMonitorDelaySamples()).toBe(lim);
    }

    // 4) Clarion 5500: XA Master vs Stereo Deck / XD-only Phones
    {
      const { kernel, session } = createKernelForMachine('clarion-5500', sr);
      kernel.setUniversalRoutingConfig(withMasterLimiterRouting(session.universalRouting!));
      const lim = kernel.getLatencyBreakdownSamples().limiterLookaheadSamples;

      const cExt = createDefaultClarion5500SystemSessionExtension();
      cExt.xa5500.channels[0].inputSource = 'mic-line';
      cExt.xa5500.channels[0].fader = 0.78;
      cExt.xa5500.masterLevel = 0.78;
      cExt.xa5500.speakerMonitorEnabled = true;
      cExt.xa5500.xs5500SpeakersEnabled = false;
      cExt.xa5500.stereoDeck.monitorFromDeck = false;
      kernel.applyClarion5500Extension(cExt, true);
      const spkMasterRes = measureMonitorImpulseLag(kernel);
      expect(spkMasterRes.expectedMasterDelay).toBe(lim);
      expect(Math.abs(spkMasterRes.measuredLag - lim)).toBeLessThanOrEqual(2);

      cExt.xa5500.stereoDeck.monitorFromDeck = true;
      kernel.applyClarion5500Extension(cExt, true);
      expect(kernel.getActivePlaybackMonitorDelaySamples()).toBe(0);

      cExt.xa5500.speakerMonitorEnabled = false;
      cExt.xa5500.stereoDeck.monitorFromDeck = false;
      cExt.xa5500.phonesLevel = 0;
      cExt.xd5500.phonesLevel = 0.75;
      kernel.applyClarion5500Extension(cExt, true);
      kernel.setPhonesLevel(0.75, true);
      expect(kernel.getActivePlaybackMonitorDelaySamples()).toBe(0);
    }

    // 5) Fostex X-15: Always monitors post-Master regardless of monitoringMode
    {
      const { kernel, session } = createKernelForMachine('fostex-x15', sr);
      const xExt = createDefaultFostexX15SystemSessionExtension();
      xExt.channels[0].inputSelect = 'line';
      xExt.channels[0].fader = 0.78;
      xExt.phonesLevel = 0.75;
      kernel.applyFostexX15Extension(xExt, true);

      kernel.setMonitoringMode('cue');
      const x15Dry = measureMonitorImpulseLag(kernel);
      expect(x15Dry.expectedMasterDelay).toBe(0);

      kernel.setUniversalRoutingConfig(withMasterLimiterRouting(session.universalRouting!));
      const lim = kernel.getLatencyBreakdownSamples().limiterLookaheadSamples;
      const x15Lim = measureMonitorImpulseLag(kernel);
      expect(x15Lim.expectedMasterDelay).toBe(lim);
      expect(Math.abs((x15Lim.measuredLag - x15Dry.measuredLag) - lim)).toBeLessThanOrEqual(2);
    }

    // 6) CUTEC MR402: MONITOR (pre-Master mono 'record') = 0 delay; MIXDOWN excluye live 'record' y suma tracks 'play' post-Master = limiterLookahead
    {
      const { kernel, tape, transport, session, hw } = createKernelForMachine('cutec-mr402', sr);
      const mExt = createDefaultCutecMr402SystemSessionExtension();
      mExt.channels[0].inputSource = 'line';
      mExt.channels[0].status = 'record';
      mExt.channels[0].recordLevel = 0.75;
      mExt.channels[0].outputLevel = 0.75;
      mExt.masterFader = 0.75;
      mExt.phonesLevel = 0.75;
      mExt.monitorTracks = [true, true, true, true];

      // 6a) Live input in MONITOR arrives pre-Master (0 delay even with Master Limiter enabled)
      kernel.setUniversalRoutingConfig(withMasterLimiterRouting(session.universalRouting!));
      const lim = kernel.getLatencyBreakdownSamples().limiterLookaheadSamples;
      mExt.monitorMode = 'monitor';
      kernel.applyCutecMr402Extension(mExt, true);
      const cutecMon = measureMonitorImpulseLag(kernel);
      expect(cutecMon.expectedMasterDelay).toBe(0);
      expect(cutecMon.measuredLag).toBeLessThanOrEqual(2);

      // 6b) In MIXDOWN, live 'record' input does NOT leak into Master stereo mixdown monitor
      mExt.monitorMode = 'mixdown';
      kernel.applyCutecMr402Extension(mExt, true);
      expect(kernel.getActivePlaybackMonitorDelaySamples()).toBe(lim);
      kernel.resetAllDspStates();
      let liveMixdownMaxAbs = 0;
      for (let b = 0; b < 4; b++) {
        impulseBlock.fill(0);
        if (b === 0) impulseBlock[20] = 0.25;
        kernel.processBlock({
          inputs: [b === 0 ? impulseBlock : zeroBlock],
          outputs: [outL, outR],
          lineOut: [lineL, lineR],
          blockSize: bs,
        });
        for (let i = 0; i < bs; i++) {
          liveMixdownMaxAbs = Math.max(liveMixdownMaxAbs, Math.abs(outL[i]), Math.abs(outR[i]));
        }
      }
      expect(liveMixdownMaxAbs).toBeLessThan(1e-5);

      // 6c) Recorded Tape Track in status='play' traverses MIXDOWN through Master Limiter at exact +limiterLookahead samples
      mExt.channels[0].status = 'play';
      kernel.applyCutecMr402Extension(mExt, true);
      const tapeStartMeters = 0.05;
      const speed = hw.tapeSpeed.nominalSpeedMetersPerSec;
      // Place impulse ~3500 samples after tapeStartMeters so transport motor settles into steady PLAY before reaching it
      const impulseSampleIdx = Math.round((tapeStartMeters * sr) / speed) + 3500;
      tape.writeSample(0, impulseSampleIdx, 0.35);

      const measureCutecMixdownPlaybackPeak = (routingCfg: UniversalRoutingGraphConfig) => {
        kernel.setUniversalRoutingConfig(routingCfg);
        kernel.resetAllDspStates();
        transport.seekToMeters(tapeStartMeters);
        transport.pressPlay();
        const totalFrames = 60 * bs;
        const captured = new Float32Array(totalFrames);
        for (let b = 0; b < 60; b++) {
          kernel.processBlock({
            inputs: [zeroBlock],
            outputs: [outL, outR],
            lineOut: [lineL, lineR],
            blockSize: bs,
          });
          captured.set(outL, b * bs);
        }
        transport.pressStop();
        const peak = findPeakSampleIndex(captured, 0, captured.length);
        expect(peak.peak).toBeGreaterThan(0.01);
        return peak.index;
      };

      const dryIdx = measureCutecMixdownPlaybackPeak(session.universalRouting!);
      const limIdx = measureCutecMixdownPlaybackPeak(withMasterLimiterRouting(session.universalRouting!));
      expect(Math.abs((limIdx - dryIdx) - lim)).toBeLessThanOrEqual(2);
    }
  });

  it('AudioEngine + AudioWorklet + SRC (44.1->48 kHz): actualización inmediata de monitoringOneWayMs y distinción frente a appliedRecordCompensationMs', async () => {
    // 1) TASCAM 244 on AudioWorklet with SRC (device 44.1 kHz, session 48 kHz)
    {
      const { engine, pumpWorkletTelemetry } = createWorkletBackedAudioEngine('tascam-244', 48000, 44100);
      try {
        await engine.ensureAudioContext();
        engine.updateUniversalRouting(
          withMasterLimiterPdcAndCh1InsertRouting(engine.getSnapshot().session.universalRouting!)
        );
        pumpWorkletTelemetry(6);

        const ch0 = engine.getSnapshot().session.mixer.channels[0];
        engine.updateChannel(0, {
          ...ch0,
          inputSelect: 'line',
          monitorEnabled: false,
        });
        engine.setMonitoringMode('remix');
        const diag = engine.getConnectionDiagnostics();
        const remixNoChMon = diag.audioEngine.latencyBreakdown;
        expect(diag.audioEngine.backend).toBe('audioworklet');
        expect(remixNoChMon.backend).toBe('audioworklet');
        expect(diag.audioEngine.srcActive).toBe(true);
        const expectedSrc = computeSrcLatencyDetails(44100, 48000).totalSrcMs;
        expect(remixNoChMon.srcLatencyMs).toBeCloseTo(expectedSrc, 2);

        const masterDelayMs = remixNoChMon.pdcLatencyMs + remixNoChMon.limiterLookaheadMs;
        expect(masterDelayMs).toBeGreaterThan(2);

        // Without chMon in REMIX, live input goes through Master -> monitoringOneWayMs includes Master delay
        const baseHwOneWay =
          remixNoChMon.inputLatencyMs +
          remixNoChMon.outputLatencyMs +
          remixNoChMon.srcLatencyMs;
        expect(remixNoChMon.monitoringOneWayMs).toBeCloseTo(baseHwOneWay + masterDelayMs, 2);

        // Enabling channel monitor immediately removes Master PDC/lookahead from monitoringOneWayMs (BEFORE next worklet telemetry frame)
        engine.updateChannel(0, {
          ...engine.getSnapshot().session.mixer.channels[0],
          inputSelect: 'line',
          monitorEnabled: true,
        });
        const remixWithChMon = engine.getConnectionDiagnostics().audioEngine.latencyBreakdown;
        expect(remixWithChMon.monitoringOneWayMs).toBeCloseTo(baseHwOneWay, 2);
        // Playback overdub reference still uses REMIX Master delay for appliedRecordCompensationMs
        expect(remixWithChMon.activeMonitorPlaybackDelayMs).toBeCloseTo(masterDelayMs, 2);
        expect(remixWithChMon.appliedRecordCompensationMs).toBeGreaterThan(
          remixWithChMon.monitoringOneWayMs + 1
        );

        // Switching to CUE removes Master delay from both live input and playback compensation immediately
        engine.setMonitoringMode('cue');
        const cueBreakdown = engine.getConnectionDiagnostics().audioEngine.latencyBreakdown;
        expect(cueBreakdown.activeMonitorPlaybackDelaySamples).toBe(0);
        expect(cueBreakdown.monitoringOneWayMs).toBeCloseTo(baseHwOneWay, 2);
      } finally {
        engine.dispose();
      }
    }

    // 2) CUTEC MR402 on AudioWorklet: MIXDOWN separates live-input pre-Master (0 Master delay) from track playback overdub compensation (+limiterLookahead)
    {
      const { engine, pumpWorkletTelemetry } = createWorkletBackedAudioEngine('cutec-mr402', 48000, 48000);
      try {
        await engine.ensureAudioContext();
        engine.updateUniversalRouting(
          withMasterLimiterRouting(engine.getSnapshot().session.universalRouting!)
        );
        pumpWorkletTelemetry(6);

        const mixDiag = engine.getConnectionDiagnostics().audioEngine.latencyBreakdown;
        expect(mixDiag.activeMonitorPlaybackDelaySamples).toBeGreaterThanOrEqual(8);
        expect(mixDiag.monitoringOneWayMs).toBeCloseTo(
          mixDiag.inputLatencyMs + mixDiag.outputLatencyMs,
          2
        );
        expect(mixDiag.appliedRecordCompensationMs).toBeCloseTo(
          mixDiag.monitoringOneWayMs + mixDiag.activeMonitorPlaybackDelayMs,
          2
        );

        // Immediate switch to MONITOR zeros activeMonitorPlaybackDelaySamples without waiting on worklet message round-trip
        engine.updateCutecMr402Extension((prev) => ({ ...prev, monitorMode: 'monitor' }));
        const monDiag = engine.getConnectionDiagnostics().audioEngine.latencyBreakdown;
        expect(monDiag.activeMonitorPlaybackDelaySamples).toBe(0);
      } finally {
        engine.dispose();
      }
    }

    // 3) Clarion 5500 setPhonesLevel across XA phones threshold updates latency breakdown synchronously
    {
      const { engine, pumpWorkletTelemetry } = createWorkletBackedAudioEngine('clarion-5500', 48000, 48000);
      try {
        await engine.ensureAudioContext();
        engine.updateUniversalRouting(
          withMasterLimiterRouting(engine.getSnapshot().session.universalRouting!)
        );
        pumpWorkletTelemetry(6);

        engine.updateClarion5500Extension((prev) => ({
          ...prev,
          xa5500: { ...prev.xa5500, speakerMonitorEnabled: false, phonesLevel: 0 },
          xd5500: { ...prev.xd5500, phonesLevel: 0.7 },
        }));
        expect(
          engine.getConnectionDiagnostics().audioEngine.latencyBreakdown
            .activeMonitorPlaybackDelaySamples
        ).toBe(0);

        engine.setPhonesLevel(0.65);
        expect(
          engine.getConnectionDiagnostics().audioEngine.latencyBreakdown
            .activeMonitorPlaybackDelaySamples
        ).toBeGreaterThanOrEqual(8);
      } finally {
        engine.dispose();
      }
    }
  });

  it('AudioEngine actualiza automáticamente activeMonitorPlaybackDelaySamples al conmutar rutas específicas en Cutec MR402, Clarion 5500 y Yamaha MT44', () => {
    const sr: SessionSampleRate = 48000;

    const cutecEngine = new AudioEngine(undefined, { machineId: 'cutec-mr402', sampleRate: sr });
    try {
      const limRouting = withMasterLimiterRouting(cutecEngine.getSnapshot().session.universalRouting!);
      cutecEngine.updateUniversalRouting(limRouting);
      const diagMix = cutecEngine.getConnectionDiagnostics();
      expect(diagMix.audioEngine.latencyBreakdown.activeMonitorPlaybackDelaySamples).toBeGreaterThanOrEqual(8);

      cutecEngine.updateCutecMr402Extension((prev) => ({ ...prev, monitorMode: 'monitor' }));
      const diagMon = cutecEngine.getConnectionDiagnostics();
      expect(diagMon.audioEngine.latencyBreakdown.activeMonitorPlaybackDelaySamples).toBe(0);
    } finally {
      cutecEngine.dispose();
    }

    const clarionEngine = new AudioEngine(undefined, { machineId: 'clarion-5500', sampleRate: sr });
    try {
      clarionEngine.updateUniversalRouting(
        withMasterLimiterRouting(clarionEngine.getSnapshot().session.universalRouting!)
      );
      expect(
        clarionEngine.getConnectionDiagnostics().audioEngine.latencyBreakdown
          .activeMonitorPlaybackDelaySamples
      ).toBeGreaterThanOrEqual(8);

      clarionEngine.updateClarion5500Extension((prev) => ({
        ...prev,
        xa5500: {
          ...prev.xa5500,
          speakerMonitorEnabled: false,
          phonesLevel: 0,
        },
        xd5500: {
          ...prev.xd5500,
          phonesLevel: 0.7,
        },
      }));
      expect(
        clarionEngine.getConnectionDiagnostics().audioEngine.latencyBreakdown
          .activeMonitorPlaybackDelaySamples
      ).toBe(0);
    } finally {
      clarionEngine.dispose();
    }

    const yamahaEngine = new AudioEngine(undefined, { machineId: 'yamaha-mt44', sampleRate: sr });
    try {
      yamahaEngine.updateUniversalRouting(
        withMasterLimiterRouting(yamahaEngine.getSnapshot().session.universalRouting!)
      );
      yamahaEngine.setMonitoringMode('cue');
      expect(
        yamahaEngine.getConnectionDiagnostics().audioEngine.latencyBreakdown
          .activeMonitorPlaybackDelaySamples
      ).toBe(0);

      yamahaEngine.setMonitoringMode('aux');
      expect(
        yamahaEngine.getConnectionDiagnostics().audioEngine.latencyBreakdown
          .activeMonitorPlaybackDelaySamples
      ).toBeGreaterThanOrEqual(8);
    } finally {
      yamahaEngine.dispose();
    }
  });

  it('Aislamiento de Bounce offline (renderStereoMixdown): independiente de Phones, CUE, monitor de canal y altavoces XS-5500', () => {
    const compareMixBuffers = (a: Float32Array, b: Float32Array) => {
      expect(a.length).toBe(b.length);
      let maxDiff = 0;
      for (let i = 0; i < a.length; i++) {
        const d = Math.abs(a[i] - b[i]);
        if (d > maxDiff) maxDiff = d;
      }
      expect(maxDiff).toBeLessThan(1e-6);
    };

    // 1) TASCAM 244 bounce isolation
    const tascamEngine = new AudioEngine(undefined, { machineId: 'tascam-244', sampleRate: 48000 });
    try {
      tascamEngine.recallPermanentReferenceCassette('tascam-244');
      tascamEngine.setMonitoringMode('remix');
      tascamEngine.setPhonesLevel(0.85);
      const ch0 = tascamEngine.getSnapshot().session.mixer.channels[0];
      tascamEngine.updateChannel(0, { ...ch0, monitorEnabled: false, monitorLevel: 0 });
      const mixBaseline = tascamEngine.renderStereoMixdown('Baseline');

      tascamEngine.setMonitoringMode('cue');
      tascamEngine.setPhonesLevel(0);
      tascamEngine.updateChannel(0, { ...ch0, monitorEnabled: true, monitorLevel: 0.9 });
      const mixIsolated = tascamEngine.renderStereoMixdown('Isolated');

      expect(measureRms(mixBaseline.externalSupport.leftChannel)).toBeGreaterThan(0.01);
      compareMixBuffers(mixBaseline.externalSupport.leftChannel, mixIsolated.externalSupport.leftChannel);
      compareMixBuffers(mixBaseline.externalSupport.rightChannel, mixIsolated.externalSupport.rightChannel);
    } finally {
      tascamEngine.dispose();
    }

    // 2) Clarion 5500 bounce isolation against XS-5500 speaker emulation & monitorFromDeck
    const clarionEngine = new AudioEngine(undefined, { machineId: 'clarion-5500', sampleRate: 48000 });
    try {
      clarionEngine.recallPermanentReferenceCassette('clarion-5500');
      const baseMix = clarionEngine.renderStereoMixdown('Clarion Base');

      clarionEngine.updateClarion5500Extension((prev) => ({
        ...prev,
        xa5500: {
          ...prev.xa5500,
          speakerMonitorEnabled: true,
          xs5500SpeakersEnabled: true,
          phonesLevel: 0,
          stereoDeck: {
            ...prev.xa5500.stereoDeck,
            monitorFromDeck: true,
          },
        },
        xd5500: {
          ...prev.xd5500,
          phonesLevel: 0.9,
        },
      }));
      const monSwitchedMix = clarionEngine.renderStereoMixdown('Clarion Speakers On');

      expect(measureRms(baseMix.externalSupport.leftChannel)).toBeGreaterThan(0.01);
      compareMixBuffers(baseMix.externalSupport.leftChannel, monSwitchedMix.externalSupport.leftChannel);
      compareMixBuffers(baseMix.externalSupport.rightChannel, monSwitchedMix.externalSupport.rightChannel);
    } finally {
      clarionEngine.dispose();
    }
  }, 30000);
});
