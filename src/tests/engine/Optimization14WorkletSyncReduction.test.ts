import { describe, expect, it, vi } from 'vitest';
import { AudioEngine } from '../../engine/AudioEngine';
import { WorkletInboundMessage, WorkletOutboundMessage, WorkletProcessorCore } from '../../engine/WorkletProcessorCore';
import * as RoutingGraphValidator from '../../routing/RoutingGraphValidator';

function createWorkletHarness(deviceRate = 48000) {
  let workletCore: WorkletProcessorCore | null = null;
  const postedMessages: WorkletInboundMessage[] = [];

  const mockNode = () => ({
    connect: vi.fn(),
    disconnect: vi.fn(),
  });

  const fakeCtx = {
    sampleRate: deviceRate,
    state: 'running' as AudioContextState,
    destination: mockNode(),
    audioWorklet: {
      addModule: vi.fn(async () => {}),
    },
    resume: vi.fn(async () => {
      fakeCtx.state = 'running';
    }),
    close: vi.fn(async () => {
      fakeCtx.state = 'closed';
    }),
    createChannelMerger: vi.fn(() => mockNode()),
    createGain: vi.fn(() => mockNode()),
    createScriptProcessor: vi.fn(() => ({
      ...mockNode(),
      onaudioprocess: null,
    })),
  };

  const createWorkletNode = vi.fn((_ctx: AudioContext) => {
    const node = {
      port: {
        onmessage: null as ((ev: MessageEvent<WorkletOutboundMessage>) => void) | null,
        postMessage: (data: unknown) => {
          const msg = data as WorkletInboundMessage;
          postedMessages.push(msg);
          workletCore?.handleMessage(msg);
        },
      },
      onprocessorerror: null as ((ev: Event) => void) | null,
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
    postedMessages,
    clearPosted: () => {
      postedMessages.length = 0;
    },
  };
}

describe('Optimización 14 — Reducción de sincronizaciones innecesarias con AudioWorklet', () => {
  it('envía solo actualizaciones granulares y evita initState o re-sanitización/clonado en cambios puntuales', async () => {
    const harness = createWorkletHarness(48000);
    const engine = new AudioEngine(undefined, {
      createAudioContext: harness.createAudioContext,
      createWorkletNode: harness.createWorkletNode,
      workletModuleUrl: '/mock/tascam244Worklet.js',
    });

    await engine.ensureAudioContext();
    expect(harness.postedMessages.filter((m) => m.type === 'initState').length).toBe(1);
    harness.clearPosted();

    const sanitizeSpy = vi.spyOn(RoutingGraphValidator, 'sanitizeRoutingGraph');
    const initialRouting = engine.getSnapshot().session.universalRouting!;
    const initialMasterConn = initialRouting.connections.find((c) => c.id === 'conn-insert-master');
    expect(initialMasterConn).toBeDefined();

    // 1. Cambios puntuales de mezcla y routing granular
    const ch0 = engine.getSnapshot().session.mixer.channels[0];
    engine.updateChannel(0, { ...ch0, fader: 0.42, pan: -0.35 });
    engine.setMasterFader(0.68);
    engine.setAuxReturnGain(0.55);
    engine.setPhonesLevel(0.61);
    engine.setRecordingMode('four-channel');
    engine.setMonitoringMode('cue');
    engine.setDbxEnabled(false);

    // Granular routing updates
    engine.setChannelAccessInsert(0, 'tape-saturator');
    engine.updateUniversalSlotParams('slot-ch1-access', { drive: 2.5 }, false);
    engine.updateUniversalConnectionParams('conn-send-machine-aux-fx1', { enabled: true, gain: 0.44 });
    engine.updateUniversalReturnState('return-1', { volume: 0.72, pan: 0.2 });
    engine.updateUniversalBusState('fx-bus-1', { gain: 0.85 });

    // Nunca debe reconstruirse ni enviarse initState ni universalRouting completo
    expect(harness.postedMessages.some((m) => m.type === 'initState')).toBe(false);
    expect(harness.postedMessages.some((m) => m.type === 'universalRouting')).toBe(false);
    expect(sanitizeSpy).not.toHaveBeenCalled();

    const types = harness.postedMessages.map((m) => m.type);
    expect(types).toContain('channel');
    expect(types).toContain('masterFader');
    expect(types).toContain('auxReturn');
    expect(types).toContain('phonesLevel');
    expect(types).toContain('recordingMode');
    expect(types).toContain('monitoring');
    expect(types).toContain('dbx');
    expect(types).toContain('accessInsert');
    expect(types).toContain('routingSlotParams');
    expect(types).toContain('routingConnParams');
    expect(types).toContain('routingReturnState');
    expect(types).toContain('routingBusState');

    // Structural sharing preservado para ramas intactas (e.g. buses intactos al editar slot)
    const afterSlotRouting = engine.getSnapshot().session.universalRouting!;
    expect(afterSlotRouting).not.toBe(initialRouting);
    const updatedSlot = afterSlotRouting.processorSlots.find((s) => s.id === 'slot-ch1-access');
    expect(updatedSlot?.params.drive).toBe(2.5);
    // Unchanged connection keeps exact reference across granular slot/bus/return updates
    const afterMasterConn = afterSlotRouting.connections.find((c) => c.id === 'conn-insert-master');
    expect(afterMasterConn).toBe(initialMasterConn);

    // El kernel dentro del Worklet refleja el estado coherente
    const coreKernel = (harness.getWorkletCore() as unknown as {
      kernel: {
        getUniversalRoutingConfig: () => {
          processorSlots: Array<{ id: string; params: Record<string, number> }>;
          returns: Array<{ id: string; volume: number; pan: number }>;
          buses: Array<{ id: string; gain: number }>;
        };
      };
    }).kernel;
    expect(
      coreKernel.getUniversalRoutingConfig().processorSlots.find((s) => s.id === 'slot-ch1-access')
        ?.params.drive
    ).toBe(2.5);
    expect(coreKernel.getUniversalRoutingConfig().returns.find((r) => r.id === 'return-1')?.volume).toBeCloseTo(
      0.72,
      5
    );
    expect(coreKernel.getUniversalRoutingConfig().buses.find((b) => b.id === 'fx-bus-1')?.gain).toBeCloseTo(
      0.85,
      5
    );

    sanitizeSpy.mockRestore();
    engine.dispose();
  });

  it('suprime mensajes redundantes cuando se repiten valores idénticos o hay cambios que no modifican estado Worklet', async () => {
    const harness = createWorkletHarness(48000);
    const engine = new AudioEngine(undefined, {
      createAudioContext: harness.createAudioContext,
      createWorkletNode: harness.createWorkletNode,
      workletModuleUrl: '/mock/tascam244Worklet.js',
    });

    await engine.ensureAudioContext();
    engine.setChannelAccessInsert(0, 'tape-saturator');
    engine.updateUniversalSlotParams('slot-ch1-access', { drive: 1.8 }, false);
    engine.updateUniversalConnectionParams('conn-send-machine-aux-fx1', { enabled: true, gain: 0.5 });
    engine.updateUniversalReturnState('return-1', { volume: 0.65 });
    engine.updateUniversalBusState('fx-bus-1', { gain: 0.9 });
    harness.clearPosted();

    // Repetir exactamente los mismos valores no debe emitir ningún mensaje al Worklet
    const curCh0 = engine.getSnapshot().session.mixer.channels[0];
    engine.updateChannel(0, { ...curCh0 });
    engine.setMasterFader(engine.getSnapshot().session.mixer.masterFader);
    engine.setAuxReturnGain(engine.getSnapshot().auxReturnGain);
    engine.setAuxLoopback(engine.getSnapshot().auxLoopback);
    engine.setPhonesLevel(engine.getSnapshot().phonesLevel);
    engine.setRecordingMode(engine.getSnapshot().session.recordingMode);
    engine.setMonitoringMode(engine.getSnapshot().session.monitoringMode);
    engine.setDbxEnabled(engine.getSnapshot().session.mixer.dbxGlobalEnabled);
    engine.setChannelAccessInsert(0, 'tape-saturator');
    engine.updateUniversalSlotParams('slot-ch1-access', { drive: 1.8 }, false);
    engine.updateUniversalConnectionParams('conn-send-machine-aux-fx1', { enabled: true, gain: 0.5 });
    engine.updateUniversalReturnState('return-1', { volume: 0.65 });
    engine.updateUniversalBusState('fx-bus-1', { gain: 0.9 });
    (engine as unknown as { pushHeadCouplingToBackends: () => void }).pushHeadCouplingToBackends();

    expect(harness.postedMessages.length).toBe(0);
    engine.dispose();
  });

  it('evita initState en syncSessionToKernel incremental (importar pistas / loop) y mantiene coherencia en cambios concurrentes rápidos', async () => {
    const harness = createWorkletHarness(48000);
    const engine = new AudioEngine(undefined, {
      createAudioContext: harness.createAudioContext,
      createWorkletNode: harness.createWorkletNode,
      workletModuleUrl: '/mock/tascam244Worklet.js',
    });

    await engine.ensureAudioContext();
    harness.clearPosted();

    // Importar PCM a una pista tras inicializar Worklet usa sync incremental + eraseTrackRange + loadTapeChunks, sin initState
    const tone = new Float32Array(12000);
    for (let i = 0; i < tone.length; i++) tone[i] = 0.35 * Math.sin(i * 0.08);
    engine.importFloat32ToTrack(1, tone, 48000, 'Pista 2 Test');

    expect(harness.postedMessages.some((m) => m.type === 'initState')).toBe(false);
    expect(harness.postedMessages.some((m) => m.type === 'eraseTrackRange' && m.trackIndex === 1)).toBe(true);
    expect(harness.postedMessages.some((m) => m.type === 'loadTapeChunks')).toBe(true);

    // Cambios rápidos concurrentes A -> B -> A no se pierden ni dejan estado viejo en el Worklet
    harness.clearPosted();
    engine.setMasterFader(0.25);
    engine.setMasterFader(0.92);
    engine.setMasterFader(0.47);
    const faderMsgs = harness.postedMessages.filter((m) => m.type === 'masterFader');
    expect(faderMsgs.map((m) => (m as { value: number }).value)).toEqual([0.25, 0.92, 0.47]);

    // Transición selectiva / borrado de carril de automatización no envía universalRouting ni otros canales
    engine.setAutomationEnabled(true);
    engine.upsertAutomationPoint('ch:1:fader', 0.2, 0.5);
    harness.clearPosted();
    engine.clearAutomationLane('ch:1:fader');

    expect(harness.postedMessages.some((m) => m.type === 'universalRouting')).toBe(false);
    expect(harness.postedMessages.some((m) => m.type === 'masterFader')).toBe(false);
    const chRestoreMsgs = harness.postedMessages.filter((m) => m.type === 'channel');
    expect(chRestoreMsgs.length).toBe(1);
    expect((chRestoreMsgs[0] as { index: number }).index).toBe(0);

    engine.dispose();
  });

  it('mantiene sincronización completa (initState / universalRouting) en operaciones estructurales o reemplazo de estado', async () => {
    const harness = createWorkletHarness(48000);
    const engine = new AudioEngine(undefined, {
      createAudioContext: harness.createAudioContext,
      createWorkletNode: harness.createWorkletNode,
      workletModuleUrl: '/mock/tascam244Worklet.js',
    });

    await engine.ensureAudioContext();
    const initialSnapshot = engine.captureSessionMixStateSnapshot();
    const fullSessionCopy = JSON.parse(JSON.stringify(engine.getSnapshot().session));
    harness.clearPosted();

    // 1. Cambio estructural de routing
    const nextRouting = JSON.parse(JSON.stringify(engine.getSnapshot().session.universalRouting));
    engine.updateUniversalRouting(nextRouting);
    expect(harness.postedMessages.some((m) => m.type === 'universalRouting')).toBe(true);

    // 2. Restauración de snapshot de mezcla
    harness.clearPosted();
    engine.restoreSessionMixStateSnapshot(initialSnapshot);
    expect(harness.postedMessages.some((m) => m.type === 'initState')).toBe(true);

    // 3. Carga completa de sesión sin reemplazar cinta
    harness.clearPosted();
    engine.loadFullSession(fullSessionCopy);
    const loadInit = harness.postedMessages.find((m) => m.type === 'initState') as
      | Extract<WorkletInboundMessage, { type: 'initState' }>
      | undefined;
    expect(loadInit).toBeDefined();
    expect(loadInit?.preserveTape).toBe(true);

    // 4. Cambio de máquina
    harness.clearPosted();
    engine.selectMachine('fostex-250', { seedDemo: false });
    const postSwitchInit = harness.postedMessages.find((m) => m.type === 'initState') as
      | Extract<WorkletInboundMessage, { type: 'initState' }>
      | undefined;
    expect(postSwitchInit?.machineId).toBe('fostex-250');

    // 5. Una actualización granular tras una revisión estructural pendiente no enmascara el universalRouting completo
    harness.clearPosted();
    const internal = engine as unknown as {
      universalRoutingRevision: number;
      syncSessionToKernel: (immediate?: boolean, tapeSyncMode?: 'full' | 'tracks' | 'none') => void;
    };
    internal.universalRoutingRevision += 1;
    engine.updateUniversalBusState('fx-bus-1', { gain: 0.77 });
    expect(harness.postedMessages.some((m) => m.type === 'routingBusState')).toBe(true);
    expect(harness.postedMessages.some((m) => m.type === 'universalRouting')).toBe(false);

    internal.syncSessionToKernel(true, 'none');
    expect(harness.postedMessages.some((m) => m.type === 'universalRouting')).toBe(true);

    engine.dispose();
  });
});
