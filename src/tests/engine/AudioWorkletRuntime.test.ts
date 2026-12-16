import { afterEach, describe, expect, it, vi } from 'vitest';
import { SparseTapeMedium } from '../../cassette/Cassette';
import { TASCAM_244_CASSETTE_FORMAT } from '../../cassette/CassetteFormat';
import { serializeTapeMediumToChunks } from '../../cassette/CassetteLibrary';
import { NOMINAL_0VU_INTERNAL } from '../../dsp/preamps/TascamPreamp';
import { AudioEngine } from '../../engine/AudioEngine';
import { WorkletInboundMessage, WorkletOutboundMessage } from '../../engine/WorkletProcessorCore';
import { TASCAM_244_CAPABILITIES } from '../../machines/tascam244/Tascam244Config';
import { TEAC_144_HARDWARE_CONFIG } from '../../machines/teac144/Teac144Config';
import { createDefaultUniversalRoutingConfig } from '../../routing/UniversalRoutingEngine';
import { createInitialSessionForMachine } from '../../session/Session';

interface RegisteredProcessorCtor {
  new (): {
    port: MessagePort;
    process(
      inputs: Float32Array[][],
      outputs: Float32Array[][],
      parameters: Record<string, Float32Array>
    ): boolean;
  };
}

interface InstalledWorkletHarness {
  ctor: RegisteredProcessorCtor;
  createInstance: () => {
    proc: InstanceType<RegisteredProcessorCtor>;
    outbound: WorkletOutboundMessage[];
    transfersLog: ArrayBuffer[][];
    send: (msg: WorkletInboundMessage) => void;
  };
}

async function loadRealWorkletProcessor(deviceSampleRate: number): Promise<InstalledWorkletHarness> {
  vi.resetModules();

  const registry = new Map<string, RegisteredProcessorCtor>();

  class MockAudioWorkletProcessor {
    public readonly port: MessagePort;
    public readonly __initialOutbound: WorkletOutboundMessage[] = [];
    constructor() {
      const initBuf = this.__initialOutbound;
      const channel = {
        onmessage: null as ((ev: MessageEvent) => void) | null,
        postMessage: (data: WorkletOutboundMessage) => {
          initBuf.push(data);
        },
      };
      this.port = channel as unknown as MessagePort;
    }
  }

  Object.assign(globalThis, {
    AudioWorkletProcessor: MockAudioWorkletProcessor,
    registerProcessor: (name: string, ctor: RegisteredProcessorCtor) => {
      registry.set(name, ctor);
    },
    sampleRate: deviceSampleRate,
  });

  await import('../../engine/worklets/tascam244Worklet');
  const ctor = registry.get('tascam-244-processor');
  if (!ctor) {
    throw new Error('tascam-244-processor was not registered by tascam244Worklet.ts');
  }

  return {
    ctor,
    createInstance: () => {
      const proc = new ctor() as InstanceType<RegisteredProcessorCtor> & {
        __initialOutbound?: WorkletOutboundMessage[];
      };
      const outbound: WorkletOutboundMessage[] = [...(proc.__initialOutbound ?? [])];
      const transfersLog: ArrayBuffer[][] = [];
      (proc.port as unknown as { postMessage: (d: WorkletOutboundMessage, t?: Transferable[]) => void }).postMessage = (
        data: WorkletOutboundMessage,
        transfers?: Transferable[]
      ) => {
        outbound.push(data);
        if (transfers) transfersLog.push(transfers as ArrayBuffer[]);
      };
      const send = (msg: WorkletInboundMessage) => {
        proc.port.onmessage?.({ data: msg } as MessageEvent<WorkletInboundMessage>);
      };
      return { proc, outbound, transfersLog, send };
    },
  };
}

function estimateFreq(buf: Float32Array, sampleRate: number, start = 400): number {
  let crossings = 0;
  let first = -1;
  let last = -1;
  for (let i = start + 1; i < buf.length; i++) {
    if (buf[i - 1] <= 0 && buf[i] > 0) {
      const frac = -buf[i - 1] / Math.max(1e-12, buf[i] - buf[i - 1]);
      const p = i - 1 + frac;
      if (first < 0) first = p;
      last = p;
      crossings++;
    }
  }
  if (crossings <= 1 || last <= first) return 0;
  return ((crossings - 1) * sampleRate) / (last - first);
}

afterEach(() => {
  delete (globalThis as Record<string, unknown>).AudioWorkletProcessor;
  delete (globalThis as Record<string, unknown>).registerProcessor;
  delete (globalThis as Record<string, unknown>).sampleRate;
});

describe('Step 5 — Ejecución real de tascam244Worklet en entorno AudioWorklet', () => {
  it('registra tascam-244-processor, adapta bloques dinámicos (64/128/384/512) y reproduce audio + tapeSync transferible', async () => {
    const harness = await loadRealWorkletProcessor(48000);
    const { proc, outbound, transfersLog, send } = harness.createInstance();

    // Ready message issued on construction
    expect(outbound.some((m) => m.type === 'ready' && m.deviceSampleRate === 48000)).toBe(true);

    // Prepare recorded 1 kHz sine on Track 1
    const speed = TASCAM_244_CASSETTE_FORMAT.nominalSpeedMetersPerSec;
    const tape = new SparseTapeMedium(85.725, speed, 48000);
    for (let i = 0; i < 12000; i++) {
      tape.writeSample(0, i, 0.45 * Math.sin((2 * Math.PI * 1000 * i) / 48000));
    }
    const serialized = serializeTapeMediumToChunks(tape, 10, 48000);

    const session = createInitialSessionForMachine({
      id: 'wk-test',
      cassetteId: 'cas-wk',
      machineId: 'tascam-244',
    });
    session.mixer.channels[0].inputSelect = 'tape';
    session.mixer.channels[0].fader = 0.8;
    session.mixer.masterFader = 0.8;

    const routing = createDefaultUniversalRoutingConfig(TASCAM_244_CAPABILITIES);
    const revSlot = routing.processorSlots.find((s) => s.id === 'slot-fx1-reverb')!;
    revSlot.processorType = 'yamaha-spx90';
    revSlot.bypassed = false;
    session.mixer.channels[0].auxGain = 0.5;
    session.mixer.channels[0].auxMode = 'pre';

    send({
      type: 'initState',
      machineId: 'tascam-244',
      totalLengthMeters: 85.725,
      channels: session.mixer.channels,
      recordingMode: session.recordingMode,
      monitoringMode: 'remix',
      dbxEnabled: session.mixer.dbxGlobalEnabled,
      masterFader: session.mixer.masterFader,
      auxReturnGain: 0.7,
      auxLoopback: false,
      phonesLevel: 0.5,
      availablePhysicalInputs: 2,
      cassetteProfile: {
        formulationId: 'tdk-sa',
        biasOffset: 0.5,
        coercivityRetention: 1.0,
        defects: [],
      },
      transportSnapshot: session.transport,
      universalRouting: routing,
      chunks: serialized,
    });

    send({ type: 'play' });

    // Run variable block sizes sequentially on the real AudioWorkletProcessor.process
    const blockSizes = [64, 128, 384, 512, 128, 64, 256, 384];
    const collectedL: number[] = [];
    for (const bs of blockSizes) {
      const inBus = [new Float32Array(bs), new Float32Array(bs)];
      const outL = new Float32Array(bs);
      const outR = new Float32Array(bs);
      const keepAlive = proc.process([inBus], [[outL, outR]], {});
      expect(keepAlive).toBe(true);
      for (let i = 0; i < bs; i++) {
        expect(Number.isFinite(outL[i])).toBe(true);
        expect(Number.isFinite(outR[i])).toBe(true);
        collectedL.push(outL[i]);
      }
    }

    const peakOut = collectedL.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
    expect(peakOut).toBeGreaterThan(0.05);
    expect(outbound.some((m) => m.type === 'telemetry')).toBe(true);

    // Trigger recording on Track 2 and verify tapeSync transfers binary ArrayBuffers
    send({ type: 'stop' });
    send({
      type: 'channel',
      index: 1,
      params: {
        ...session.mixer.channels[1],
        inputSelect: 'mic-line',
        trimDb: 0,
        busRAssign: 2,
        recArmed: true,
        fader: 0.8,
      },
      immediate: true,
    });
    send({ type: 'record' });

    const recBs = 384;
    for (let b = 0; b < 6; b++) {
      const in0 = new Float32Array(recBs);
      const in1 = new Float32Array(recBs);
      for (let i = 0; i < recBs; i++) {
        in1[i] = NOMINAL_0VU_INTERNAL * Math.sin((2 * Math.PI * 440 * (b * recBs + i)) / 48000);
      }
      const outL = new Float32Array(recBs);
      const outR = new Float32Array(recBs);
      proc.process([[in0, in1]], [[outL, outR]], {});
    }

    send({ type: 'requestTapeSync', requestId: 'sync-1' });
    const syncMsg = outbound.find((m) => m.type === 'tapeSync' && m.requestId === 'sync-1');
    expect(syncMsg).toBeDefined();
    expect(syncMsg?.type === 'tapeSync' && (syncMsg.binaryChunks?.length ?? 0)).toBeGreaterThan(0);
    expect(transfersLog.length).toBeGreaterThan(0);
  });

  it.each([44100, 96000])(
    'tascam244Worklet remuestrea entrada/salida en vivo a %i Hz manteniendo afinación exacta',
    async (deviceRate) => {
      const harness = await loadRealWorkletProcessor(deviceRate);
      const { proc, outbound, send } = harness.createInstance();

      const session = createInitialSessionForMachine({
        id: `wk-${deviceRate}`,
        cassetteId: `cas-${deviceRate}`,
        machineId: 'teac-144',
      });
      session.mixer.channels[0] = {
        ...session.mixer.channels[0],
        inputSelect: 'mic-line',
        trimDb: 0,
        busLAssign: 1,
        fader: 0.75,
        recArmed: true,
      };
      session.mixer.masterFader = 0.75;

      send({
        type: 'initState',
        machineId: 'teac-144',
        totalLengthMeters: 85.725,
        channels: session.mixer.channels,
        recordingMode: 'sync',
        monitoringMode: 'remix',
        dbxEnabled: false,
        masterFader: 0.75,
        auxReturnGain: 0,
        auxLoopback: false,
        phonesLevel: 0,
        availablePhysicalInputs: 2,
        cassetteProfile: {
          formulationId: 'tdk-sa',
          biasOffset: 0.5,
          coercivityRetention: 1.0,
          defects: [],
        },
        transportSnapshot: session.transport,
        universalRouting: createDefaultUniversalRoutingConfig(TEAC_144_HARDWARE_CONFIG.capabilities),
      });

      send({ type: 'record' });

      const totalDeviceSamples = Math.round(deviceRate * 0.25);
      const bs = 128;
      const outMerged = new Float32Array(totalDeviceSamples);
      let cursor = 0;
      while (cursor < totalDeviceSamples) {
        const len = Math.min(bs, totalDeviceSamples - cursor);
        const in0 = new Float32Array(len);
        for (let i = 0; i < len; i++) {
          in0[i] = NOMINAL_0VU_INTERNAL * Math.sin((2 * Math.PI * 1000 * (cursor + i)) / deviceRate);
        }
        const outL = new Float32Array(len);
        const outR = new Float32Array(len);
        proc.process([[in0, new Float32Array(len)]], [[outL, outR]], {});
        outMerged.set(outL, cursor);
        cursor += len;
      }

      const measuredHz = estimateFreq(outMerged, deviceRate, Math.floor(totalDeviceSamples * 0.25));
      expect(measuredHz).toBeGreaterThan(995);
      expect(measuredHz).toBeLessThan(1005);

      send({ type: 'requestTapeSync', requestId: `sync-${deviceRate}` });
      const syncMsg = outbound.find(
        (m) => m.type === 'tapeSync' && m.requestId === `sync-${deviceRate}`
      );
      expect(syncMsg).toBeDefined();
    }
  );

  it('AudioEngine.startAudio conecta audioWorklet.addModule + Tascam244WorkletProcessor real y reproduce sin fallback', async () => {
    const harness = await loadRealWorkletProcessor(48000);
    let activeProc: InstanceType<RegisteredProcessorCtor> | null = null;
    let fakeNodePort: {
      onmessage: ((ev: MessageEvent<WorkletOutboundMessage>) => void) | null;
      postMessage: (data: unknown) => void;
    } | null = null;

    const noopNode = { connect: vi.fn(), disconnect: vi.fn() };
    const fakeCtx = {
      sampleRate: 48000,
      state: 'running' as AudioContextState,
      destination: noopNode,
      audioWorklet: {
        addModule: vi.fn(async () => {}),
      },
      resume: vi.fn(async () => {}),
      close: vi.fn(async () => {}),
      createChannelMerger: vi.fn(() => noopNode),
      createGain: vi.fn(() => noopNode),
      createScriptProcessor: vi.fn(() => {
        throw new Error('ScriptProcessor fallback must NOT be called when AudioWorklet succeeds');
      }),
    } as unknown as AudioContext;

    const engine = new AudioEngine(undefined, {
      machineId: 'tascam-244',
      createAudioContext: () => fakeCtx,
      createWorkletNode: () => {
        const inst = harness.createInstance();
        activeProc = inst.proc;
        // Forward worklet outbound messages to engine port.onmessage
        (inst.proc.port as unknown as { postMessage: (data: WorkletOutboundMessage) => void }).postMessage = (
          data: WorkletOutboundMessage
        ) => {
          fakeNodePort?.onmessage?.({ data } as MessageEvent<WorkletOutboundMessage>);
        };
        fakeNodePort = {
          onmessage: null,
          postMessage: (data: unknown) => {
            inst.send(data as WorkletInboundMessage);
          },
        };
        return {
          port: fakeNodePort,
          onprocessorerror: null,
          connect: vi.fn(),
          disconnect: vi.fn(),
        } as unknown as AudioWorkletNode;
      },
    });

    const sine = new Float32Array(12000);
    for (let i = 0; i < sine.length; i++) {
      sine[i] = 0.5 * Math.sin((2 * Math.PI * 1000 * i) / 48000);
    }
    engine.importFloat32ToTrack(0, sine, 48000, 'Worklet Audio');
    const ch0 = engine.getSnapshot().session.mixer.channels[0];
    engine.updateChannel(0, { ...ch0, inputSelect: 'tape', fader: 0.85, busLAssign: 1 });
    engine.setMasterFader(0.85);

    await engine.ensureAudioContext();
    expect(engine.getAudioBackendStatus().backend).toBe('audioworklet');
    expect(activeProc).not.toBeNull();

    await engine.play();
    const outL = new Float32Array(256);
    const outR = new Float32Array(256);
    const in0 = new Float32Array(256);
    let peak = 0;
    for (let i = 0; i < 16; i++) {
      activeProc!.process([[in0, in0]], [[outL, outR]], {});
      for (let j = 0; j < 256; j++) {
        peak = Math.max(peak, Math.abs(outL[j]), Math.abs(outR[j]));
      }
    }
    expect(peak).toBeGreaterThan(0.01);

    await engine.dispose();
  });
});
