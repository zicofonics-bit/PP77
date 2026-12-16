import { describe, expect, it, vi } from 'vitest';
import { PROJECT_PCM_BIT_DEPTH, PROJECT_SAMPLE_RATE } from '../../audio/AudioStandard';
import { SparseTapeMedium } from '../../cassette/Cassette';
import { getCassettePhysicalLengthMetersForFormat } from '../../cassette/CassetteFormat';
import { Tascam244DspKernel } from '../../dsp/tape/TapeCoreKernel';
import { AudioEngine } from '../../engine/AudioEngine';
import { TransportEngine } from '../../engine/TransportEngine';
import { WorkletOutboundMessage, WorkletProcessorCore } from '../../engine/WorkletProcessorCore';
import { MachineId } from '../../machines/Machine';
import { resolveMachineHardwareConfig } from '../../machines/MachineRegistry';
import { ChannelMixerState, createInitialTascam244Session } from '../../session/Session';
import { exportPortableSessionPackage, parsePortableSessionPackage } from '../../session/SessionPersistence';

function makeChannel(
  id: 1 | 2 | 3 | 4,
  machineId: MachineId,
  overrides: Partial<ChannelMixerState> = {}
): ChannelMixerState {
  const is144 = machineId === 'teac-144';
  return {
    id,
    inputSelect: 'tape',
    trimDb: 0,
    eqLowMidFreqHz: is144 ? 100 : 250,
    eqLowMidGainDb: 0,
    eqMidHighFreqHz: is144 ? 10000 : 3000,
    eqMidHighGainDb: 0,
    auxMode: 'off',
    auxGain: 0,
    auxPan: 0,
    fader: 0.72,
    pan: 0,
    busLAssign: 'off',
    busRAssign: 'off',
    tapeCueGain: 0.72,
    tapeCuePan: 0,
    ...overrides,
  };
}

function createMockAudioBackend(deviceRate = PROJECT_SAMPLE_RATE, addModuleShouldFail = false) {
  let createdScriptProcessor = false;
  let workletCore: WorkletProcessorCore | null = null;
  let scriptOnAudioProcess: ((ev: AudioProcessingEvent) => void) | null = null;

  const mockNode = () => ({
    connect: vi.fn(),
    disconnect: vi.fn(),
  });

  const fakeCtx = {
    sampleRate: deviceRate,
    state: 'running' as AudioContextState,
    destination: mockNode(),
    audioWorklet: {
      addModule: vi.fn(async () => {
        if (addModuleShouldFail) throw new Error('AudioWorklet blocked in test');
      }),
    },
    resume: vi.fn(async () => {}),
    close: vi.fn(async () => {}),
    createChannelMerger: vi.fn(() => mockNode()),
    createGain: vi.fn(() => mockNode()),
    createScriptProcessor: vi.fn(() => {
      createdScriptProcessor = true;
      const proc = {
        ...mockNode(),
        onaudioprocess: null as ((ev: AudioProcessingEvent) => void) | null,
      };
      // Wrap setter so test can pump ScriptProcessor fallback synchronously
      return new Proxy(proc, {
        set(target, prop, value) {
          (target as Record<string, unknown>)[prop as string] = value;
          if (prop === 'onaudioprocess') {
            scriptOnAudioProcess = value as (ev: AudioProcessingEvent) => void;
          }
          return true;
        },
      });
    }),
  };

  const createWorkletNode = vi.fn(() => {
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

  return {
    createAudioContext: () => fakeCtx as unknown as AudioContext,
    createWorkletNode,
    getWorkletCore: () => workletCore,
    wasScriptProcessorCreated: () => createdScriptProcessor,
    pumpScriptProcessorBlock: (inChannels: Float32Array[], blockSize = 1024) => {
      const outL = new Float32Array(blockSize);
      const outR = new Float32Array(blockSize);
      const ev = {
        inputBuffer: {
          numberOfChannels: inChannels.length,
          getChannelData: (c: number) => inChannels[c] ?? new Float32Array(blockSize),
        },
        outputBuffer: {
          numberOfChannels: 2,
          getChannelData: (c: number) => (c === 0 ? outL : outR),
        },
      } as unknown as AudioProcessingEvent;
      scriptOnAudioProcess?.(ev);
      return { outL, outR };
    },
  };
}

describe('Validacion funcional completa multimodelo (TASCAM 244 y TEAC 144)', () => {
  it.each(['tascam-244', 'teac-144'] as const)(
    '1. [%s] Continuidad de estado DSP entre bloques irregulares sin saltos ni reinicios',
    (machineId) => {
      const hw = resolveMachineHardwareConfig(machineId).hardwareConfig;
      const lenMeters = getCassettePhysicalLengthMetersForFormat('C-60', hw.cassette.defaultFormatSpec);
      const totalSamples = 20000;

      const makeDeterministicTape = () => {
        const tape = new SparseTapeMedium(lenMeters, hw.tapeSpeed.nominalSpeedMetersPerSec, PROJECT_SAMPLE_RATE);
        for (let i = 0; i < totalSamples; i++) {
          tape.writeSample(0, i, 0.06 * Math.sin((2 * Math.PI * 330 * i) / PROJECT_SAMPLE_RATE));
          tape.writeSample(1, i, 0.04 * Math.sin((2 * Math.PI * 2800 * i) / PROJECT_SAMPLE_RATE));
        }
        return tape;
      };

      const runWithSchedule = (sizes: number[]) => {
        const tape = makeDeterministicTape();
        const transport = new TransportEngine(lenMeters, hw.transport, hw.cassette.defaultFormatSpec, {
          hasZeroReturn: hw.controls.hasZeroReturn,
        });
        const kernel = new Tascam244DspKernel(PROJECT_SAMPLE_RATE, tape, transport, hw);
        kernel.setChannelState(
          0,
          makeChannel(1, machineId, { inputSelect: 'tape', eqLowMidGainDb: 5, fader: 0.72, pan: -0.4 }),
          true
        );
        kernel.setChannelState(
          1,
          makeChannel(2, machineId, { inputSelect: 'tape', eqMidHighGainDb: -4, fader: 0.68, pan: 0.4 }),
          true
        );
        kernel.setChannelState(
          2,
          makeChannel(3, machineId, { inputSelect: 'mic-line', fader: 0.6, busLAssign: 3 }),
          true
        );
        transport.pressPlay();

        const outFullL = new Float32Array(totalSamples);
        const outFullR = new Float32Array(totalSamples);
        let cursor = 0;
        let idx = 0;
        while (cursor < totalSamples) {
          const blk = Math.min(sizes[idx % sizes.length], totalSamples - cursor);
          const inCh = new Float32Array(blk);
          for (let j = 0; j < blk; j++) {
            inCh[j] = 0.04 * Math.sin((2 * Math.PI * 1000 * (cursor + j)) / PROJECT_SAMPLE_RATE);
          }
          const bOutL = new Float32Array(blk);
          const bOutR = new Float32Array(blk);
          const z = new Float32Array(blk);
          kernel.processBlock({
            inputs: [z, z, inCh, z],
            outputs: [bOutL, bOutR],
            blockSize: blk,
          });
          outFullL.set(bOutL, cursor);
          outFullR.set(bOutR, cursor);
          cursor += blk;
          idx++;
        }
        return { left: outFullL, right: outFullR };
      };

      const uniform256 = runWithSchedule([256]);
      const irregular = runWithSchedule([64, 137, 256, 333, 512, 777, 1024]);

      let maxDiff = 0;
      let rmsEnergy = 0;
      for (let i = 0; i < totalSamples; i++) {
        maxDiff = Math.max(
          maxDiff,
          Math.abs(uniform256.left[i] - irregular.left[i]),
          Math.abs(uniform256.right[i] - irregular.right[i])
        );
        rmsEnergy += uniform256.left[i] * uniform256.left[i];
      }
      expect(rmsEnergy).toBeGreaterThan(0.05);
      expect(maxDiff).toBeLessThan(1e-5);
    }
  );

  it.each(['tascam-244', 'teac-144'] as const)(
    '2. [%s] Grabacion en tiempo real, detencion, rebobinado y reproduccion via AudioWorklet y fallback ScriptProcessor',
    async (machineId) => {
      // 2a. AudioWorklet path round-trip
      const harness = createMockAudioBackend(PROJECT_SAMPLE_RATE, false);
      const engine = new AudioEngine(undefined, {
        machineId,
        createAudioContext: harness.createAudioContext,
        createWorkletNode: harness.createWorkletNode,
        workletModuleUrl: '/mock/worklet.js',
      });
      engine.insertNewBlankCassette({ label: 'RT Test', formulationId: 'tdk-sa', lengthCode: 'C-60' });
      await engine.ensureAudioContext();
      expect(engine.getAudioBackendStatus().backend).toBe('audioworklet');
      expect(harness.wasScriptProcessorCreated()).toBe(false);

      const core = harness.getWorkletCore()!;
      expect(core.getHardwareConfig().identity.machineId).toBe(machineId);

      // Arm Channel 1 -> BUS L -> Track 1
      engine.setAvailablePhysicalInputs(2);
      engine.setMasterFader(0.75);
      engine.setPhonesLevel(0.75);
      engine.updateChannel(
        0,
        makeChannel(1, machineId, { inputSelect: 'mic-line', busLAssign: 1, fader: 0.8 })
      );
      const recRes = await engine.startOrPunchInRecord();
      expect(recRes.ok).toBe(true);

      const blk = 256;
      const in0 = new Float32Array(blk);
      const zero = new Float32Array(blk);
      const outL = new Float32Array(blk);
      const outR = new Float32Array(blk);

      for (let b = 0; b < 140; b++) {
        for (let i = 0; i < blk; i++) {
          in0[i] = 0.25 * Math.sin((2 * Math.PI * 520 * (b * blk + i)) / PROJECT_SAMPLE_RATE);
        }
        core.process([in0, zero, zero, zero], outL, outR, blk);
      }

      engine.stop();
      await engine.syncWorkletTapeToMain(true);
      expect(engine.getSnapshot().session.tracks[0].recordings.length).toBe(1);

      // Rewind Worklet + Main back to start & play recorded Track 1
      core.handleMessage({
        type: 'restoreTransport',
        snapshot: {
          ...core.getTransport().getSnapshot(),
          state: 'STOP',
          positionMeters: 0,
          linearVelocityMetersPerSec: 0,
          headEngagement: 0,
        },
      });
      engine.updateChannel(
        0,
        makeChannel(1, machineId, { inputSelect: 'tape', busLAssign: 'off', fader: 0.8 })
      );
      await engine.play();

      let playEnergy = 0;
      for (let b = 0; b < 120; b++) {
        core.process([zero, zero, zero, zero], outL, outR, blk);
        if (b >= 60) {
          for (let i = 0; i < blk; i++) playEnergy += outL[i] * outL[i];
        }
      }
      expect(playEnergy).toBeGreaterThan(0.05);
      engine.dispose();

      // 2b. ScriptProcessorNode fallback execution check at 44.1 kHz
      const fbHarness = createMockAudioBackend(44100, true);
      const fbEngine = new AudioEngine(undefined, {
        machineId,
        createAudioContext: fbHarness.createAudioContext,
        createWorkletNode: fbHarness.createWorkletNode,
        workletModuleUrl: '/mock/reject.js',
      });
      fbEngine.insertNewBlankCassette({ label: 'FB Test', formulationId: 'tdk-sa', lengthCode: 'C-60' });
      await fbEngine.ensureAudioContext();
      expect(fbHarness.wasScriptProcessorCreated()).toBe(true);
      expect(fbEngine.getAudioBackendStatus().backend).toBe('scriptprocessor-fallback');

      fbEngine.setAvailablePhysicalInputs(1);
      fbEngine.updateChannel(
        0,
        makeChannel(1, machineId, { inputSelect: 'mic-line', busLAssign: 1, fader: 0.8 })
      );
      await fbEngine.startOrPunchInRecord();
      const fbIn = new Float32Array(1024);
      for (let b = 0; b < 35; b++) {
        for (let i = 0; i < 1024; i++) {
          fbIn[i] = 0.2 * Math.sin((2 * Math.PI * 440 * (b * 1024 + i)) / 44100);
        }
        fbHarness.pumpScriptProcessorBlock([fbIn], 1024);
      }
      fbEngine.stop();
      expect(fbEngine.getSnapshot().session.tracks[0].recordings.length).toBe(1);
      fbEngine.dispose();
    },
    30000
  );

  it.each(['tascam-244', 'teac-144'] as const)(
    '3. [%s] Overdubbing multicapa en sincronia (graba Pista 2 escuchando Pista 1 sin borrarla), bounce y render offline 24-bit/48kHz',
    async (machineId) => {
      const hw = resolveMachineHardwareConfig(machineId).hardwareConfig;
      const lenMeters = getCassettePhysicalLengthMetersForFormat('C-60', hw.cassette.defaultFormatSpec);
      const tape = new SparseTapeMedium(lenMeters, hw.tapeSpeed.nominalSpeedMetersPerSec, PROJECT_SAMPLE_RATE);
      const transport = new TransportEngine(lenMeters, hw.transport, hw.cassette.defaultFormatSpec, {
        hasZeroReturn: hw.controls.hasZeroReturn,
      });
      const kernel = new Tascam244DspKernel(PROJECT_SAMPLE_RATE, tape, transport, hw);
      kernel.setAvailablePhysicalInputs(2);

      // Step A: Pass 1 - Record Track 1 only
      kernel.setChannelState(
        0,
        makeChannel(1, machineId, { inputSelect: 'mic-line', busLAssign: 1, fader: 0.78 }),
        true
      );
      const blk = 256;
      const in1 = new Float32Array(blk);
      const in2 = new Float32Array(blk);
      const zero = new Float32Array(blk);
      const outL = new Float32Array(blk);
      const outR = new Float32Array(blk);

      transport.pressRecord();
      for (let b = 0; b < 140; b++) {
        for (let i = 0; i < blk; i++) {
          in1[i] = 0.22 * Math.sin((2 * Math.PI * 330 * (b * blk + i)) / PROJECT_SAMPLE_RATE);
        }
        kernel.processBlock({ inputs: [in1, zero, zero, zero], outputs: [outL, outR], blockSize: blk });
      }
      transport.pressStop();
      for (let b = 0; b < 25; b++) {
        kernel.processBlock({ inputs: [zero, zero, zero, zero], outputs: [outL, outR], blockSize: blk });
      }

      // Snapshot raw samples printed on Track 1 to assert zero destructive corruption during overdub on Track 2
      const track1Reference = new Float32Array(28000);
      for (let s = 0; s < 28000; s++) track1Reference[s] = tape.readSample(0, s);
      const peakT1 = track1Reference.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
      expect(peakT1).toBeGreaterThan(0.01);

      // Step B: Rewind & Overdub Pass 2 - Listen to Track 1 in sync (pan left) while recording Track 2 (BUS R -> P2, pan right)
      transport.restoreSnapshot({
        ...transport.getSnapshot(),
        state: 'STOP',
        positionMeters: 0,
        linearVelocityMetersPerSec: 0,
        headEngagement: 0,
      });
      kernel.setChannelState(
        0,
        makeChannel(1, machineId, { inputSelect: 'tape', busLAssign: 'off', pan: -0.9, fader: 0.78 }),
        true
      );
      kernel.setChannelState(
        1,
        makeChannel(2, machineId, { inputSelect: 'mic-line', busRAssign: 2, pan: 0.9, fader: 0.78 }),
        true
      );
      transport.pressRecord();

      let syncMonitorLeftEnergy = 0;
      for (let b = 0; b < 140; b++) {
        for (let i = 0; i < blk; i++) {
          in2[i] = 0.22 * Math.sin((2 * Math.PI * 660 * (b * blk + i)) / PROJECT_SAMPLE_RATE);
        }
        kernel.processBlock({ inputs: [zero, in2, zero, zero], outputs: [outL, outR], blockSize: blk });
        if (b >= 70 && b <= 110) {
          for (let i = 0; i < blk; i++) syncMonitorLeftEnergy += outL[i] * outL[i];
        }
      }
      // Track 1 must have remained intact bit-for-bit on tape while reproducing live during overdub!
      let maxTrack1Drift = 0;
      let peakT2 = 0;
      for (let s = 0; s < 28000; s++) {
        maxTrack1Drift = Math.max(maxTrack1Drift, Math.abs(tape.readSample(0, s) - track1Reference[s]));
        peakT2 = Math.max(peakT2, Math.abs(tape.readSample(1, s)));
      }
      expect(maxTrack1Drift).toBe(0);
      expect(peakT2).toBeGreaterThan(0.01);
      expect(syncMonitorLeftEnergy).toBeGreaterThan(0.02);

      // Step C: AudioEngine-level Bounce + 24-bit/48kHz Offline Mixdown + Session Persistence Round-Trip
      const engine = new AudioEngine(undefined, { machineId });
      engine.insertNewBlankCassette({ label: 'Overdub Mix', formulationId: 'tdk-sa', lengthCode: 'C-60' });
      const sig1 = new Float32Array(24000);
      const sig2 = new Float32Array(24000);
      for (let i = 0; i < 24000; i++) {
        sig1[i] = 0.35 * Math.sin((2 * Math.PI * 220 * i) / PROJECT_SAMPLE_RATE);
        sig2[i] = 0.35 * Math.sin((2 * Math.PI * 440 * i) / PROJECT_SAMPLE_RATE);
      }
      engine.importFloat32ToTrack(0, sig1, PROJECT_SAMPLE_RATE, 'Layer 1');
      engine.importFloat32ToTrack(1, sig2, PROJECT_SAMPLE_RATE, 'Layer 2');

      const bounceRes = engine.bounceTracks([0, 1], 2);
      expect(bounceRes.ok).toBe(true);
      expect(engine.getSnapshot().session.tracks[2].recordings[0].generation).toBe(2);

      const mix = engine.renderStereoMixdown(`Mixdown ${hw.identity.shortName}`);
      expect(mix.externalSupport.deviceUsed).toContain(hw.identity.shortName);
      const wavBuf =
        typeof mix.wavBlob.arrayBuffer === 'function'
          ? await mix.wavBlob.arrayBuffer()
          : await new Response(mix.wavBlob).arrayBuffer();
      const dv = new DataView(wavBuf);
      expect(dv.getUint32(24, true)).toBe(PROJECT_SAMPLE_RATE);
      expect(dv.getUint16(34, true)).toBe(PROJECT_PCM_BIT_DEPTH);

      // Export portable package with cassette -> reload into another engine instance starting from the opposite model
      const oppositeId: MachineId = machineId === 'tascam-244' ? 'teac-144' : 'tascam-244';
      const exportedJson = exportPortableSessionPackage(
        engine.getSnapshot().session,
        engine.getCassetteBundle()
      );
      const parsed = parsePortableSessionPackage(exportedJson);
      expect(parsed.session.machineId).toBe(machineId);

      const targetEngine = new AudioEngine(undefined, { machineId: oppositeId });
      expect(targetEngine.getSnapshot().session.machineId).toBe(oppositeId);
      targetEngine.loadFullSession(parsed.session, parsed.cassette);

      expect(targetEngine.getSnapshot().session.machineId).toBe(machineId);
      expect(targetEngine.getSnapshot().hardwareConfig.tapeSpeed.nominalSpeedIps).toBe(
        hw.tapeSpeed.nominalSpeedIps
      );
      expect(targetEngine.getSnapshot().session.tracks[2].recordings[0].generation).toBe(2);
      expect(targetEngine.isDolbyBEnabled()).toBe(machineId === 'teac-144');

      // Legacy session without machineId must still restore to tascam-244
      const legacy = createInitialTascam244Session({
        id: 'legacy-1',
        cassetteId: 'c1',
      }) as unknown as Record<string, unknown>;
      delete legacy.machineId;
      targetEngine.loadFullSession(legacy as unknown as Parameters<AudioEngine['loadFullSession']>[0]);
      expect(targetEngine.getSnapshot().session.machineId).toBe('tascam-244');

      engine.dispose();
      targetEngine.dispose();
    },
    30000
  );
});
