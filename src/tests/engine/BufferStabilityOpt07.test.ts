import { describe, expect, it, vi } from 'vitest';
import type { SessionSampleRate } from '../../audio/AudioStandard';
import { SparseTapeMedium, TAPE_CHUNK_SAMPLES } from '../../cassette/Cassette';
import { AudioEngine } from '../../engine/AudioEngine';
import { WorkletOutboundMessage, WorkletProcessorCore } from '../../engine/WorkletProcessorCore';
import type { MachineId } from '../../machines/Machine';
import { resolveMachineHardwareConfig } from '../../machines/MachineRegistry';
import { createDefaultUniversalRoutingConfig } from '../../routing/UniversalRoutingEngine';
import { createDefaultAutomationState } from '../../session/CaseAutomation';
import { createInitialSessionForMachine } from '../../session/Session';

const ALL_EIGHT_MACHINES: readonly MachineId[] = [
  'teac-144',
  'fostex-250',
  'tascam-244',
  'clarion-5500',
  'cutec-mr402',
  'fostex-x15',
  'yamaha-mt44',
  'tascam-246',
];

function createConfiguredCore(params: {
  machineId: MachineId;
  deviceSampleRate: number;
  projectSampleRate: SessionSampleRate;
  mode?: 'play' | 'record' | 'overdub' | 'stop';
  enableAutomation?: boolean;
  enableInstrumentation?: boolean;
}) {
  const { machineId, deviceSampleRate, projectSampleRate, mode = 'record' } = params;
  const { hardwareConfig } = resolveMachineHardwareConfig(machineId);
  const session = createInitialSessionForMachine({
    id: `opt07-${machineId}`,
    cassetteId: `opt07-cas-${machineId}`,
    machineId,
    sampleRate: projectSampleRate,
  });
  session.monitoringMode = 'remix';
  session.phonesLevel = 0.7;
  session.mixer.masterFader = 0.75;

  session.mixer.channels.forEach((ch, idx) => {
    ch.inputSelect = mode === 'play' || mode === 'stop' ? 'tape' : mode === 'overdub' && idx === 0 ? 'tape' : 'mic-line';
    ch.monitorEnabled = mode !== 'stop';
    ch.monitorLevel = mode === 'stop' ? 0 : 0.7;
    ch.monmixLevel = mode === 'stop' ? 0 : 0.7;
    ch.fader = 0.75;
    ch.busLAssign = idx % 2 === 0 ? 1 : 'off';
    ch.busRAssign = idx % 2 === 1 ? 2 : 'off';
    ch.busAssignGroup = machineId === 'fostex-250' ? (idx < 2 ? '1-2' : '3-4') : ch.busAssignGroup;
    ch.recArmed = idx === 0 ? mode === 'record' : idx === 1 ? mode !== 'play' && mode !== 'stop' : false;
  });

  const ext = session.machineExtensions;
  const x15Ext = ext?.['fostex-x15'];
  if (x15Ext && mode !== 'stop') {
    x15Ext.channels[0].inputSelect = mode === 'play' ? 'remix' : 'line';
    x15Ext.channels[0].recAssign = mode === 'record' ? 1 : 'safe';
    x15Ext.channels[1].inputSelect = mode === 'play' ? 'remix' : 'line';
    x15Ext.channels[1].recAssign = mode === 'overdub' ? 2 : 'safe';
  }
  const cutecExt = ext?.['cutec-mr402'];
  if (cutecExt && mode !== 'stop') {
    cutecExt.channels[0].status = mode === 'record' ? 'record' : 'play';
    cutecExt.channels[1].status = mode === 'overdub' ? 'record' : 'play';
  }
  const yamahaExt = ext?.['yamaha-mt44'];
  if (yamahaExt && mode !== 'stop') {
    yamahaExt.mt44.tracks[0].mode = mode === 'record' ? 'rec' : 'play';
    yamahaExt.mt44.tracks[1].mode = mode === 'overdub' ? 'rec' : 'play';
  }
  const clarionExt = ext?.['clarion-5500'];
  if (clarionExt && mode !== 'stop') {
    clarionExt.xd5500.channels[0].mode = mode === 'record' ? 'rec' : 'play';
    clarionExt.xd5500.channels[1].mode = mode === 'overdub' ? 'rec' : 'play';
  }

  let automation = session.automation;
  if (params.enableAutomation) {
    const autoState = createDefaultAutomationState();
    automation = {
      ...autoState,
      enabled: true,
      globalMode: 'read',
      lanes: [
        {
          id: 'master:fader',
          target: 'master:fader',
          label: 'Master Fader',
          min: 0,
          max: 1,
          defaultValue: 0.7,
          unit: '',
          mode: 'read',
          interpolation: 'linear',
          points: [
            { id: 'p0', positionMeters: 0, value: 0.72 },
            { id: 'p1', positionMeters: 1.5, value: 0.8 },
          ],
        },
      ],
    };
  }

  const outbound: WorkletOutboundMessage[] = [];
  const core = new WorkletProcessorCore(deviceSampleRate, (m) => outbound.push(m), 85.725, machineId, {
    projectSampleRate,
    performanceProfile: 'high-quality',
    performanceInstrumentationEnabled: params.enableInstrumentation ?? false,
  });

  core.handleMessage({
    type: 'initState',
    machineId,
    sampleRate: projectSampleRate,
    totalLengthMeters: 85.725,
    channels: session.mixer.channels,
    recordingMode: session.recordingMode,
    monitoringMode: session.monitoringMode,
    dbxEnabled: session.mixer.dbxGlobalEnabled,
    fostexTrackRecStates:
      mode === 'play'
        ? ['safe', 'safe', 'safe', 'safe']
        : mode === 'overdub'
        ? ['safe', 'record', 'safe', 'safe']
        : ['record', 'record', 'safe', 'safe'],
    masterFader: session.mixer.masterFader,
    auxReturnGain: 0.25,
    auxLoopback: false,
    phonesLevel: session.phonesLevel,
    availablePhysicalInputs: 6,
    cassetteProfile: {
      formulationId: 'tdk-sa',
      biasOffset: 0.5,
      coercivityRetention: 1,
      defects: [],
    },
    transportSnapshot: {
      state: mode === 'stop' ? 'STOP' : mode === 'play' ? 'PLAY' : 'RECORD',
      positionMeters: 0.25,
      linearVelocityMetersPerSec: mode === 'stop' ? 0 : hardwareConfig.tapeSpeed.nominalSpeedMetersPerSec,
      headEngagement: mode === 'stop' ? 0 : 1,
      pitchFraction: 0,
      zeroReferenceMeters: 0,
    },
    universalRouting:
      session.universalRouting ?? createDefaultUniversalRoutingConfig(hardwareConfig.capabilities),
    yamahaMt44Extension: yamahaExt,
    clarion5500Extension: clarionExt,
    fostexX15Extension: x15Ext,
    cutecMr402Extension: cutecExt,
    automation: automation as never,
  });

  if (mode === 'play') core.handleMessage({ type: 'play' });
  else if (mode === 'record' || mode === 'overdub') core.handleMessage({ type: 'record' });

  return { core, outbound, session, hardwareConfig };
}

function createScriptProcessorMockEnv(hardwareRate: number) {
  let scriptProcessorNode: {
    onaudioprocess: ((ev: { inputBuffer: AudioBuffer; outputBuffer: AudioBuffer }) => void) | null;
    connect: ReturnType<typeof vi.fn>;
    disconnect: ReturnType<typeof vi.fn>;
    bufferSize: number;
  } | null = null;

  const mockNode = () => ({ connect: vi.fn(), disconnect: vi.fn() });

  const createCtx = (): AudioContext => {
    const ctxObj = {
      sampleRate: hardwareRate,
      baseLatency: 128 / hardwareRate,
      outputLatency: 256 / hardwareRate,
      state: 'running' as AudioContextState,
      destination: mockNode(),
      audioWorklet: {
        addModule: vi.fn(async () => {
          throw new Error('Force ScriptProcessor fallback');
        }),
      },
      resume: vi.fn(async () => {
        ctxObj.state = 'running';
      }),
      close: vi.fn(async () => {
        ctxObj.state = 'closed';
      }),
      createChannelMerger: vi.fn(() => mockNode()),
      createGain: vi.fn(() => mockNode()),
      createScriptProcessor: vi.fn((bufferSize: number) => {
        scriptProcessorNode = {
          onaudioprocess: null,
          connect: vi.fn(),
          disconnect: vi.fn(),
          bufferSize,
        };
        return scriptProcessorNode;
      }),
    };
    return ctxObj as unknown as AudioContext;
  };

  return {
    createCtx,
    getFallbackNode: () => scriptProcessorNode,
  };
}

function createWorkletMockEnv(hardwareRate: number) {
  let workletNode: {
    port: {
      onmessage: ((ev: MessageEvent<WorkletOutboundMessage>) => void) | null;
      postMessage: ReturnType<typeof vi.fn>;
    };
    onprocessorerror: ((ev: Event) => void) | null;
    connect: ReturnType<typeof vi.fn>;
    disconnect: ReturnType<typeof vi.fn>;
  } | null = null;
  const mockNode = () => ({ connect: vi.fn(), disconnect: vi.fn() });

  const createCtx = (): AudioContext => {
    const ctxObj = {
      sampleRate: hardwareRate,
      baseLatency: 128 / hardwareRate,
      outputLatency: 256 / hardwareRate,
      state: 'running' as AudioContextState,
      destination: mockNode(),
      audioWorklet: {
        addModule: vi.fn(async () => undefined),
      },
      resume: vi.fn(async () => {
        ctxObj.state = 'running';
      }),
      close: vi.fn(async () => {
        ctxObj.state = 'closed';
      }),
      createChannelMerger: vi.fn(() => mockNode()),
      createGain: vi.fn(() => mockNode()),
    };
    return ctxObj as unknown as AudioContext;
  };

  const createWorkletNode = () => {
    workletNode = {
      port: {
        onmessage: null,
        postMessage: vi.fn(),
      },
      onprocessorerror: null,
      connect: vi.fn(),
      disconnect: vi.fn(),
    };
    return workletNode as unknown as AudioWorkletNode;
  };

  return {
    createCtx,
    createWorkletNode,
    getWorkletNode: () => workletNode,
  };
}

describe('Optimización 07 — Pruebas deterministas de estabilidad de buffers, SRC y continuidad', () => {
  it('1. Todas las 8 máquinas procesan bloques grandes con SRC (44.1 ↔ 48 kHz) sin truncado de cola ni ceros residuales', () => {
    for (const blockSize of [2048, 4096]) {
      for (const machineId of ALL_EIGHT_MACHINES) {
        const { core } = createConfiguredCore({
          machineId,
          deviceSampleRate: 44100,
          projectSampleRate: 48000,
          mode: 'play',
        });

        // Sembrar señal continua en todas las pistas
        const tape = core.getTape();
        const seed = new Float32Array(24000);
        for (let i = 0; i < seed.length; i++) {
          seed[i] = 0.25 * Math.sin((2 * Math.PI * 440 * i) / 48000);
        }
        for (let t = 0; t < tape.trackCount; t++) {
          tape.writeBlock(t, 0, seed, seed.length);
        }

        const inputs = Array.from({ length: 6 }, () => new Float32Array(blockSize).fill(0.05));
        const outL = new Float32Array(blockSize);
        const outR = new Float32Array(blockSize);

        for (let b = 0; b < 6; b++) {
          const ok = core.process(inputs, outL, outR, blockSize);
          expect(ok).toBe(true);
        }

        // Ningún bloque debe quedar truncado con ceros al final (como sucedía en >2048 Cutec o >4096 resto)
        let tailZeroRun = 0;
        for (let i = blockSize - 1; i >= 0; i--) {
          if (Math.abs(outL[i]) < 1e-8 && Math.abs(outR[i]) < 1e-8) {
            tailZeroRun++;
          } else {
            break;
          }
        }
        expect(tailZeroRun, `${machineId} blockSize=${blockSize} tailZeroRun=${tailZeroRun}`).toBeLessThan(12);
        expect(core.getErrorCount()).toBe(0);
      }
    }
  });

  it('2. Ring buffers de entrada SRC no acumulan cola progresiva ni descartan bloques grandes o quanta variables', () => {
    for (const [deviceRate, projectRate] of [
      [44100, 48000] as const,
      [48000, 44100] as const,
      [96000, 48000] as const,
    ]) {
      const { core } = createConfiguredCore({
        machineId: 'tascam-244',
        deviceSampleRate: deviceRate,
        projectSampleRate: projectRate,
        mode: 'record',
      });

      const quantaPattern = [64, 128, 256, 384, 512, 1024, 128, 256];
      const maxRingCounts: number[] = [];
      let sampleCursor = 0;

      for (let step = 0; step < 80; step++) {
        const bs = quantaPattern[step % quantaPattern.length];
        const in0 = new Float32Array(bs);
        for (let i = 0; i < bs; i++) {
          in0[i] = 0.2 * Math.sin((2 * Math.PI * 880 * sampleCursor) / deviceRate);
          sampleCursor++;
        }
        const outL = new Float32Array(bs);
        const outR = new Float32Array(bs);
        core.process([in0, in0], outL, outR, bs);

        const priv = core as unknown as { inRingCount: number[] | null };
        expect(priv.inRingCount).not.toBeNull();
        maxRingCounts.push(priv.inRingCount![0]);
      }

      // Verificar cota estable sin crecimiento progresivo (no drift de cola)
      const tailSlice = maxRingCounts.slice(-20);
      const maxObserved = Math.max(...tailSlice);
      expect(maxObserved).toBeLessThan(2048);
      expect(Math.min(...tailSlice)).toBeGreaterThanOrEqual(1);

      // Bloque extremo > INPUT_QUEUE_CAP (16384): debe crecer sin descartar las muestras entrantes
      const hugeBs = 20000;
      const hugeIn = new Float32Array(hugeBs);
      for (let i = 0; i < hugeBs; i++) {
        hugeIn[i] = 0.25 * Math.sin((2 * Math.PI * 500 * i) / deviceRate);
      }
      const hugeOutL = new Float32Array(hugeBs);
      const hugeOutR = new Float32Array(hugeBs);
      core.process([hugeIn, hugeIn], hugeOutL, hugeOutR, hugeBs);

      const privAfterHuge = core as unknown as { inQueueCap: number; inRingCount: number[] | null };
      expect(privAfterHuge.inQueueCap).toBeGreaterThanOrEqual(hugeBs);
      expect(core.getErrorCount()).toBe(0);
      let rms = 0;
      for (let i = 512; i < hugeBs; i++) rms += hugeOutL[i] * hugeOutL[i];
      rms = Math.sqrt(rms / (hugeBs - 512));
      expect(rms).toBeGreaterThan(0.004);
    }
  });

  it('3. SparseTapeMedium pre-calienta chunks de 768 KB fuera del bucle de audio para cruzar fronteras de 4 s sin asignación síncrona', () => {
    const tape = new SparseTapeMedium(85.725, 0.09525, 48000, 4);
    expect(tape.getSpareChunkPoolCount()).toBe(0);

    tape.prewarmSpareChunks(4);
    expect(tape.getSpareChunkPoolCount()).toBe(4);
    expect(tape.getTotalAllocatedChunkCount()).toBe(0);

    // Cruzar la frontera exacto de chunk 0 -> chunk 1 (sampleIndex = 192000) en 4 pistas
    const block = new Float32Array(128).fill(0.15);
    for (let t = 0; t < 4; t++) {
      tape.writeBlock(t, TAPE_CHUNK_SAMPLES - 64, block, 128);
    }
    // Se habrán tomado 2 chunks por pista? chunk 0 + chunk 1 => 8 chunks totales; 4 desde el pool y resto fallback
    // Verificación estricta de que el pool se consumió limpiamente sin alterar getAllocatedChunkCount
    expect(tape.getSpareChunkPoolCount()).toBe(0);
    expect(tape.getAllocatedChunkCount(0)).toBe(2);

    // En flujo WorkletProcessorCore, al enviar 'record' / 'tapeSyncAck' se reabastecen los chunks spare
    const { core } = createConfiguredCore({
      machineId: 'tascam-244',
      deviceSampleRate: 48000,
      projectSampleRate: 48000,
      mode: 'record',
    });
    expect(core.getTape().getSpareChunkPoolCount()).toBe(4);

    // Al hacer flush/ack mientras sigue grabando vuelve a asegurar 4 spare chunks disponibles
    core.getTape().writeSample(0, 10, 0.2); // consume 1
    expect(core.getTape().getSpareChunkPoolCount()).toBe(3);
    core.handleMessage({ type: 'requestTapeSync' });
    expect(core.getTape().getSpareChunkPoolCount()).toBe(4);
  });

  it('4. Continuidad de muestras y ausencia de bloques perdidos/duplicados en 44.1 kHz y 48 kHz (PLAY + RECORD + Overdub + FX + Automatización)', () => {
    for (const sampleRate of [44100, 48000] as const) {
      const { core } = createConfiguredCore({
        machineId: 'tascam-244',
        deviceSampleRate: sampleRate,
        projectSampleRate: sampleRate,
        mode: 'record',
        enableAutomation: true,
      });

      const tape = core.getTape();
      // Sembrar pista 3 para overdub mientras pista 1 graba señal viva continua
      const seedFreq = 330;
      const preSamples = sampleRate * 2;
      const track3Data = new Float32Array(preSamples);
      for (let i = 0; i < preSamples; i++) {
        track3Data[i] = 0.2 * Math.sin((2 * Math.PI * seedFreq * i) / sampleRate);
      }
      tape.writeBlock(2, 0, track3Data, preSamples);

      const bs = 128;
      const blocks = 120;
      const inSignal = new Float32Array(bs);
      const outL = new Float32Array(bs);
      const outR = new Float32Array(bs);
      const collected = new Float32Array(bs * blocks);
      let cursor = 0;

      for (let b = 0; b < blocks; b++) {
        // Simular carga de mensajes UI concurrente
        if (b % 5 === 0) {
          core.handleMessage({ type: 'masterFader', value: 0.75 + (b % 3) * 0.01 });
        }
        for (let i = 0; i < bs; i++) {
          inSignal[i] = 0.2 * Math.sin((2 * Math.PI * 660 * cursor) / sampleRate);
          cursor++;
        }
        core.process([inSignal, inSignal], outL, outR, bs);
        collected.set(outL, b * bs);
      }

      // Verificar que no haya saltos abruptos entre fronteras de bloques ni bloques duplicados en el tramo estable
      let maxBoundaryJump = 0;
      let maxIntraBlockStep = 0;
      for (let b = 20; b < blocks - 1; b++) {
        const endOfPrev = collected[b * bs - 1];
        const startOfNext = collected[b * bs];
        maxBoundaryJump = Math.max(maxBoundaryJump, Math.abs(startOfNext - endOfPrev));
        for (let i = 1; i < bs; i++) {
          const idx = b * bs + i;
          maxIntraBlockStep = Math.max(maxIntraBlockStep, Math.abs(collected[idx] - collected[idx - 1]));
        }
      }

      expect(maxIntraBlockStep).toBeGreaterThan(1e-4);
      expect(maxBoundaryJump).toBeLessThan(maxIntraBlockStep * 2.5 + 1e-3);
      expect(core.getErrorCount()).toBe(0);
    }
  });

  it('5. Fallback ScriptProcessorNode con SRC y buffers de 4096/8192 no descarta entrada ni acumula anillo', async () => {
    const env = createScriptProcessorMockEnv(44100);
    const engine = new AudioEngine(undefined, {
      machineId: 'tascam-244',
      createAudioContext: env.createCtx,
    });
    await engine.createNewSession({ sampleRate: 48000, seedDemo: false });
    engine.setPerformanceProfile('high-quality');
    engine.setMonitoringMode('remix');
    engine.setPhonesLevel(0.7);
    const ch0 = engine.getSnapshot().session.mixer.channels[0];
    engine.updateChannel(0, {
      ...ch0,
      inputSelect: 'mic-line',
      monitorEnabled: true,
      monitorLevel: 0.75,
      fader: 0.8,
      busLAssign: 1,
      busRAssign: 2,
    });

    await engine.ensureAudioContext();
    expect(engine.getAudioBackendStatus().backend).toBe('scriptprocessor-fallback');
    await engine.play();
    const fbNode = env.getFallbackNode();
    expect(fbNode).not.toBeNull();

    const bufLen = fbNode!.bufferSize;
    expect(bufLen).toBe(2048);

    const priv = engine as unknown as {
      fallbackInQueue: Float32Array[] | null;
      fallbackInRingCount: number[] | null;
    };
    expect(priv.fallbackInQueue).not.toBeNull();
    expect(priv.fallbackInQueue![0].length).toBeGreaterThanOrEqual(8192);

    // Probar tanto bloques nominales (2048) como sobredimensionados (8192, donde qCount + 8192 > 8192)
    for (const testBlockLen of [bufLen, 8192]) {
      const in0 = new Float32Array(testBlockLen);
      for (let i = 0; i < testBlockLen; i++) {
        in0[i] = 0.25 * Math.sin((2 * Math.PI * 500 * i) / 44100);
      }
      const zero = new Float32Array(testBlockLen);
      const out0 = new Float32Array(testBlockLen);
      const out1 = new Float32Array(testBlockLen);

      for (let b = 0; b < 4; b++) {
        out0.fill(0);
        out1.fill(0);
        fbNode!.onaudioprocess!({
          inputBuffer: {
            numberOfChannels: 2,
            length: testBlockLen,
            getChannelData: (ch: number) => (ch === 0 ? in0 : zero),
          } as unknown as AudioBuffer,
          outputBuffer: {
            numberOfChannels: 2,
            length: testBlockLen,
            getChannelData: (ch: number) => (ch === 0 ? out0 : out1),
          } as unknown as AudioBuffer,
        });
      }

      let rms = 0;
      for (let i = 512; i < testBlockLen; i++) rms += out0[i] * out0[i];
      rms = Math.sqrt(rms / (testBlockLen - 512));
      expect(rms).toBeGreaterThan(0.01);
      expect(priv.fallbackInRingCount![0]).toBeLessThan(1024);
    }

    expect(priv.fallbackInQueue![0].length).toBeGreaterThanOrEqual(16384);
    await engine.dispose();
  });

  it('6. Sin regresiones: fast-path STOP activo, telemetry Cutec sin strings por bloque y zero-copy realtimeMixdownChunk', async () => {
    for (const machineId of ALL_EIGHT_MACHINES) {
      const { core } = createConfiguredCore({
        machineId,
        deviceSampleRate: 48000,
        projectSampleRate: 48000,
        mode: 'stop',
      });
      const silence = Array.from({ length: 6 }, () => new Float32Array(128));
      const outL = new Float32Array(128);
      const outR = new Float32Array(128);

      // Avanzar suficientes bloques para estabilizar tails/VU en STOP
      for (let b = 0; b < 40; b++) {
        core.process(silence, outL, outR, 128);
      }
      expect(core.getKernel().isIdleSettledForHost(false), `${machineId} idle settled`).toBe(true);
      expect(outL.every((v) => v === 0)).toBe(true);
    }

    const workletEnv = createWorkletMockEnv(48000);
    const engine = new AudioEngine(undefined, {
      machineId: 'tascam-244',
      createAudioContext: workletEnv.createCtx,
      createWorkletNode: workletEnv.createWorkletNode,
    });
    await engine.createNewSession({ sampleRate: 48000, seedDemo: false });
    await engine.ensureAudioContext();
    const node = workletEnv.getWorkletNode();
    expect(node).not.toBeNull();

    const priv = engine as unknown as {
      realtimeMixdownRecording: boolean;
      realtimeMixdownLeftChunks: Float32Array[];
      realtimeMixdownRightChunks: Float32Array[];
    };
    priv.realtimeMixdownRecording = true;
    const txL = new Float32Array([0.1, 0.2, -0.1, 0.05]);
    const txR = new Float32Array([0.1, -0.2, 0.1, -0.05]);
    node!.port.onmessage?.({
      data: { type: 'realtimeMixdownChunk', left: txL, right: txR },
    } as MessageEvent<WorkletOutboundMessage>);

    expect(priv.realtimeMixdownLeftChunks[0]).toBe(txL);
    expect(priv.realtimeMixdownRightChunks[0]).toBe(txR);
    await engine.dispose();
  });
});

describe('Optimización 07 — Telemetría de tiempos por bloque (separada de hardware/navegador real)', () => {
  it('7. Registra avg/max por quantum en las 8 máquinas con instrumentación activa; las cotas reflejan ejecución JS/DSP en host CI (el jitter real de AudioWorklet/driver depende del navegador y hardware)', () => {
    for (const machineId of ALL_EIGHT_MACHINES) {
      const { core } = createConfiguredCore({
        machineId,
        deviceSampleRate: 48000,
        projectSampleRate: 48000,
        mode: 'record',
        enableAutomation: true,
        enableInstrumentation: true,
      });

      const inBus = Array.from({ length: 6 }, () => new Float32Array(128).fill(0.12));
      const outL = new Float32Array(128);
      const outR = new Float32Array(128);

      // Calentamiento JIT
      for (let b = 0; b < 60; b++) {
        core.process(inBus, outL, outR, 128);
      }
      core.handleMessage({ type: 'resetPerformanceStats' });

      for (let b = 0; b < 120; b++) {
        core.process(inBus, outL, outR, 128);
      }

      const stats = core.getPerformanceStatsSnapshot();
      expect(stats.enabled).toBe(true);
      expect(stats.blockCount).toBe(120);
      expect(stats.lastBlockSize).toBe(128);
      expect(stats.budgetMs).toBeCloseTo((128 / 48000) * 1000, 3);
      expect(stats.avgBlockMs).toBeGreaterThanOrEqual(0);
      // Cota amplia para entornos Vitest/tsx compartidos (donde JIT y wrappers ESM ralentizan respecto al bundle de navegador)
      expect(stats.avgBlockMs).toBeLessThan(stats.budgetMs * 2);
      expect(stats.maxBlockMs).toBeGreaterThanOrEqual(stats.avgBlockMs);
    }
  });
});
