import { describe, expect, it } from 'vitest';
import { getCassettePhysicalLengthMetersForFormat } from '../../cassette/CassetteFormat';
import { DbxTypeIIEncoder } from '../../dsp/noise-reduction/DbxTypeII';
import { DolbyBEncoder } from '../../dsp/noise-reduction/DolbyB';
import { NOMINAL_0VU_INTERNAL } from '../../dsp/preamps/TascamPreamp';
import { MagneticTapeStage } from '../../dsp/tape/MagneticTapeStage';
import { AudioEngine } from '../../engine/AudioEngine';
import { WorkletProcessorCore, WorkletTapeChunk } from '../../engine/WorkletProcessorCore';
import { resolveMachineHardwareConfig } from '../../machines/MachineRegistry';
import { createDefaultUniversalRoutingConfig } from '../../routing/UniversalRoutingEngine';
import { ChannelMixerState, createInitialSessionForMachine } from '../../session/Session';

function measureRms(buf: Float32Array, startRatio = 0.2): number {
  const start = Math.floor(buf.length * startRatio);
  let sum = 0;
  for (let i = start; i < buf.length; i++) {
    sum += buf[i] * buf[i];
  }
  return Math.sqrt(sum / Math.max(1, buf.length - start));
}

function createRecordedToneChunks(machineId: 'teac-144' | 'tascam-244', sr = 48000): {
  totalLengthMeters: number;
  binaryChunks: WorkletTapeChunk[];
} {
  const { hardwareConfig } = resolveMachineHardwareConfig(machineId);
  const totalLengthMeters = getCassettePhysicalLengthMetersForFormat(
    hardwareConfig.cassette.defaultLengthCode,
    hardwareConfig.cassette.defaultFormatSpec
  );
  const samplesCount = Math.floor(sr * 1.0);
  const track0 = new Float32Array(samplesCount);
  const track1 = new Float32Array(samplesCount);
  const enc0 =
    hardwareConfig.noiseReduction.system === 'dbx-type-ii'
      ? new DbxTypeIIEncoder(sr)
      : hardwareConfig.noiseReduction.system === 'dolby-b'
      ? new DolbyBEncoder(sr)
      : null;
  const enc1 =
    hardwareConfig.noiseReduction.system === 'dbx-type-ii'
      ? new DbxTypeIIEncoder(sr)
      : hardwareConfig.noiseReduction.system === 'dolby-b'
      ? new DolbyBEncoder(sr)
      : null;
  const stg0 = new MagneticTapeStage(sr, hardwareConfig.tapeStage);
  const stg1 = new MagneticTapeStage(sr, hardwareConfig.tapeStage);
  stg0.configure('tdk-sa', 0.5, 1.0);
  stg1.configure('tdk-sa', 0.5, 1.0);

  for (let i = 0; i < samplesCount; i++) {
    const s0 = 0.8 * NOMINAL_0VU_INTERNAL * Math.sin((2 * Math.PI * 440 * i) / sr);
    const s1 = 0.8 * NOMINAL_0VU_INTERNAL * Math.sin((2 * Math.PI * 880 * i) / sr);
    track0[i] = stg0.processRecordSample(enc0 ? enc0.processSample(s0) : s0);
    track1[i] = stg1.processRecordSample(enc1 ? enc1.processSample(s1) : s1);
  }

  return {
    totalLengthMeters,
    binaryChunks: [
      { trackIndex: 0, chunkId: 0, data: track0 },
      { trackIndex: 1, chunkId: 0, data: track1 },
    ],
  };
}

describe('Reproducción directa desde cinta (INPUT = TAPE sin requerir MON ON)', () => {
  for (const machineId of ['teac-144', 'tascam-244'] as const) {
    it(`reproduce pistas grabadas al seleccionar TAPE en INPUT en ${machineId} con MON OFF y PHONES en 0`, () => {
      const sr = 48000;
      const { hardwareConfig, machine } = resolveMachineHardwareConfig(machineId);
      const sess = createInitialSessionForMachine({
        id: `tape-pb-${machineId}`,
        cassetteId: `cas-${machineId}`,
        machineId,
      });
      const { totalLengthMeters, binaryChunks } = createRecordedToneChunks(machineId, sr);

      const core = new WorkletProcessorCore(sr, () => {}, totalLengthMeters, machineId);
      const ch1Tape: ChannelMixerState = {
        ...sess.mixer.channels[0],
        inputSelect: 'tape',
        fader: 0.75,
        pan: 0,
        monitorEnabled: false,
        monitorSource: 'channel',
        monitorLevel: 0,
      };
      const ch2Off: ChannelMixerState = {
        ...sess.mixer.channels[1],
        inputSelect: 'off',
        fader: 0,
        monitorEnabled: false,
        monitorLevel: 0,
      };
      const ch3Off: ChannelMixerState = { ...sess.mixer.channels[2], inputSelect: 'off', fader: 0, monitorEnabled: false };
      const ch4Off: ChannelMixerState = { ...sess.mixer.channels[3], inputSelect: 'off', fader: 0, monitorEnabled: false };

      core.handleMessage({
        type: 'initState',
        machineId,
        totalLengthMeters,
        channels: [ch1Tape, ch2Off, ch3Off, ch4Off],
        recordingMode: sess.recordingMode,
        monitoringMode: 'remix',
        dbxEnabled: hardwareConfig.noiseReduction.system === 'dbx-type-ii',
        masterFader: 0.75,
        auxReturnGain: 0,
        auxLoopback: false,
        phonesLevel: 0,
        availablePhysicalInputs: 2,
        cassetteProfile: {
          formulationId: 'tdk-sa',
          biasOffset: 0.5,
          coercivityRetention: 1,
          defects: [],
        },
        transportSnapshot: sess.transport,
        universalRouting: createDefaultUniversalRoutingConfig(machine.capabilities),
        preserveTape: false,
        binaryChunks,
      });

      core.handleMessage({ type: 'play' });

      const bs = 256;
      const zero = new Float32Array(bs);
      const outL = new Float32Array(bs);
      const outR = new Float32Array(bs);

      // Advance ~0.45s so transport spin-up completes and tape playback stabilizes
      for (let b = 0; b < 84; b++) {
        core.process([zero, zero, zero, zero], outL, outR, bs);
      }

      const playRms = measureRms(outL, 0);
      expect(playRms).toBeGreaterThan(0.03);

      // Switching INPUT to OFF must silence playback
      core.handleMessage({
        type: 'channel',
        index: 0,
        params: { ...ch1Tape, inputSelect: 'off' },
        immediate: true,
      });
      for (let b = 0; b < 4; b++) {
        core.process([zero, zero, zero, zero], outL, outR, bs);
      }
      expect(measureRms(outL, 0)).toBeLessThan(1e-5);

      // Enabling MON ON -> CH on CH2 while inputSelect = 'off' must NOT play recorded tape (MONITOR is external input only)
      core.handleMessage({
        type: 'channel',
        index: 1,
        params: {
          ...ch2Off,
          monitorEnabled: true,
          monitorSource: 'channel',
          monitorLevel: 0.85,
        },
        immediate: true,
      });
      for (let b = 0; b < 8; b++) {
        core.process([zero, zero, zero, zero], outL, outR, bs);
      }
      expect(measureRms(outL, 0)).toBeLessThan(1e-5);

      // Turning PHONES up while CH1 plays TAPE with MON ON ('input') carrying external signal keeps both clean without double-sum or cancellation
      core.handleMessage({
        type: 'channel',
        index: 1,
        params: ch2Off,
        immediate: true,
      });
      core.handleMessage({
        type: 'channel',
        index: 0,
        params: ch1Tape,
        immediate: true,
      });
      core.handleMessage({ type: 'phonesLevel', value: 0.85, immediate: true });
      for (let b = 0; b < 8; b++) {
        core.process([zero, zero, zero, zero], outL, outR, bs);
      }
      const phonesRms = measureRms(outL, 0);
      expect(phonesRms).toBeGreaterThan(0.03);
      expect(phonesRms / playRms).toBeGreaterThan(0.9);
      expect(phonesRms / playRms).toBeLessThan(1.1);

      // Simultaneous MON ON ('input') on CH1 while CH1 reproduces TAPE must not attenuate or cancel tape playback
      core.handleMessage({
        type: 'channel',
        index: 0,
        params: {
          ...ch1Tape,
          monitorEnabled: true,
          monitorSource: 'input',
          monitorLevel: 0.9,
        },
        immediate: true,
      });
      for (let b = 0; b < 10; b++) {
        core.process([zero, zero, zero, zero], outL, outR, bs);
      }
      const tapeWithMonEnabledZeroExt = measureRms(outL, 0);
      expect(tapeWithMonEnabledZeroExt / playRms).toBeGreaterThan(0.95);
      expect(tapeWithMonEnabledZeroExt / playRms).toBeLessThan(1.05);

      const extMonSig = new Float32Array(bs);
      for (let i = 0; i < bs; i++) {
        extMonSig[i] = 0.9 * Math.sin((2 * Math.PI * 1125 * i) / sr);
      }
      for (let b = 0; b < 8; b++) {
        core.process([extMonSig, zero, zero, zero], outL, outR, bs);
      }
      expect(measureRms(outL, 0)).toBeGreaterThan(tapeWithMonEnabledZeroExt);
    });
  }

  it('reproduce TAPE en fallback ScriptProcessor cuando AudioWorklet no está disponible', async () => {
    let processCb: ((ev: AudioProcessingEvent) => void) | null = null;
    const makeNode = () => ({ connect: () => {}, disconnect: () => {} });
    const mockCtx = {
      sampleRate: 48000,
      state: 'running' as AudioContextState,
      destination: makeNode(),
      resume: async () => {},
      close: async () => {},
      createChannelMerger: () => ({ ...makeNode(), channelInterpretation: 'discrete' }),
      createGain: () => ({
        ...makeNode(),
        channelCount: 1,
        channelCountMode: 'explicit',
        channelInterpretation: 'discrete',
      }),
      createScriptProcessor: () => {
        const node = {
          ...makeNode(),
          onaudioprocess: null as ((ev: AudioProcessingEvent) => void) | null,
        };
        Object.defineProperty(node, 'onaudioprocess', {
          set(fn) {
            processCb = fn;
          },
          get() {
            return processCb;
          },
        });
        return node;
      },
    } as unknown as AudioContext;

    const engine = new AudioEngine(undefined, {
      machineId: 'teac-144',
      createAudioContext: () => mockCtx,
    });
    const snap = engine.getSnapshot();
    engine.updateChannel(0, { ...snap.session.mixer.channels[0], inputSelect: 'tape', fader: 0.75, monitorEnabled: false });
    engine.setMasterFader(0.75);
    await engine.play();

    expect(processCb).not.toBeNull();
    const outL = new Float32Array(1024);
    const outR = new Float32Array(1024);
    const fakeEvent = {
      inputBuffer: {
        numberOfChannels: 4,
        getChannelData: () => new Float32Array(1024),
      },
      outputBuffer: {
        numberOfChannels: 2,
        getChannelData: (idx: number) => (idx === 0 ? outL : outR),
      },
    } as unknown as AudioProcessingEvent;

    let peakRms = 0;
    for (let i = 0; i < 35; i++) {
      processCb!(fakeEvent);
      if (i >= 10) {
        peakRms = Math.max(peakRms, measureRms(outL, 0));
      }
    }
    expect(peakRms).toBeGreaterThan(0.02);
    engine.dispose();
  });

  it('silencia con MUTE y aísla con SOLO cada canal durante la reproducción', () => {
    const sr = 48000;
    const { hardwareConfig, machine } = resolveMachineHardwareConfig('teac-144');
    const sess = createInitialSessionForMachine({
      id: 'mute-solo-test',
      cassetteId: 'cas-ms',
      machineId: 'teac-144',
    });
    const { totalLengthMeters, binaryChunks } = createRecordedToneChunks('teac-144', sr);
    const core = new WorkletProcessorCore(sr, () => {}, totalLengthMeters, 'teac-144');

    const ch1 = { ...sess.mixer.channels[0], inputSelect: 'tape' as const, fader: 0.75, pan: -1, mute: false, solo: false };
    const ch2 = { ...sess.mixer.channels[1], inputSelect: 'tape' as const, fader: 0.75, pan: 1, mute: false, solo: false };
    const ch3 = { ...sess.mixer.channels[2], inputSelect: 'off' as const, fader: 0 };
    const ch4 = { ...sess.mixer.channels[3], inputSelect: 'off' as const, fader: 0 };

    core.handleMessage({
      type: 'initState',
      machineId: 'teac-144',
      totalLengthMeters,
      channels: [ch1, ch2, ch3, ch4],
      recordingMode: sess.recordingMode,
      monitoringMode: 'remix',
      dbxEnabled: hardwareConfig.noiseReduction.system === 'dbx-type-ii',
      masterFader: 0.75,
      auxReturnGain: 0,
      auxLoopback: false,
      phonesLevel: 0,
      availablePhysicalInputs: 2,
      cassetteProfile: {
        formulationId: 'tdk-sa',
        biasOffset: 0.5,
        coercivityRetention: 1,
        defects: [],
      },
      transportSnapshot: sess.transport,
      universalRouting: createDefaultUniversalRoutingConfig(machine.capabilities),
      preserveTape: false,
      binaryChunks,
    });
    core.handleMessage({ type: 'play' });

    const bs = 256;
    const outL = new Float32Array(bs);
    const outR = new Float32Array(bs);
    const zero = new Float32Array(bs);

    for (let b = 0; b < 84; b++) core.process([zero, zero, zero, zero], outL, outR, bs);
    expect(measureRms(outL, 0)).toBeGreaterThan(0.03);
    expect(measureRms(outR, 0)).toBeGreaterThan(0.03);

    // MUTE en canal 1: L cae a 0, R sigue sonando
    core.handleMessage({ type: 'channel', index: 0, params: { ...ch1, mute: true }, immediate: true });
    for (let b = 0; b < 6; b++) core.process([zero, zero, zero, zero], outL, outR, bs);
    expect(measureRms(outL, 0)).toBeLessThan(1e-4);
    expect(measureRms(outR, 0)).toBeGreaterThan(0.03);

    // Quitar MUTE en canal 1 y activar SOLO en canal 1: L suena, R cae a 0
    core.handleMessage({ type: 'channel', index: 0, params: { ...ch1, mute: false, solo: true }, immediate: true });
    for (let b = 0; b < 6; b++) core.process([zero, zero, zero, zero], outL, outR, bs);
    expect(measureRms(outL, 0)).toBeGreaterThan(0.03);
    expect(measureRms(outR, 0)).toBeLessThan(1e-4);

    // SOLO también en canal 2 (multi-solo): ambos canales vuelven a sonar
    core.handleMessage({ type: 'channel', index: 1, params: { ...ch2, solo: true }, immediate: true });
    for (let b = 0; b < 6; b++) core.process([zero, zero, zero, zero], outL, outR, bs);
    expect(measureRms(outL, 0)).toBeGreaterThan(0.03);
    expect(measureRms(outR, 0)).toBeGreaterThan(0.03);
  });
});
