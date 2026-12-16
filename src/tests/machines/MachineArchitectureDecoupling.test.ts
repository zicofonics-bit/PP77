import { afterEach, describe, expect, it, vi } from 'vitest';
import { PROJECT_PCM_BIT_DEPTH, PROJECT_SAMPLE_RATE } from '../../audio/AudioStandard';
import { createCassetteState, SparseTapeMedium } from '../../cassette/Cassette';
import {
  CassetteFormatSpec,
  TASCAM_244_CASSETTE_FORMAT,
  getCassetteDurationMinutesAt244Speed,
  getCassetteDurationMinutesForSpeed,
  getCassettePhysicalLengthMetersForFormat,
} from '../../cassette/CassetteFormat';
import { ParametricEq244 } from '../../dsp/equalizers/ParametricEq244';
import { NOMINAL_0VU_INTERNAL, TascamPreamp } from '../../dsp/preamps/TascamPreamp';
import { Tascam244DspKernel } from '../../dsp/tape/TapeCoreKernel';
import { AudioEngine } from '../../engine/AudioEngine';
import { renderKernelOffline } from '../../engine/OfflineRenderer';
import { RecordingEngine } from '../../engine/RecordingEngine';
import { TransportEngine } from '../../engine/TransportEngine';
import { WorkletOutboundMessage, WorkletProcessorCore } from '../../engine/WorkletProcessorCore';
import { param } from '../../machines/Machine';
import type { PortastudioHardwareConfig } from '../../machines/MachineHardwareConfig';
import {
  DEFAULT_MACHINE_ID,
  isMachineDspImplemented,
  listRegisteredMachines,
  registerMachineHardwareConfig,
  resolveMachineCapabilities,
  resolveMachineHardwareConfig,
  unregisterMachine,
} from '../../machines/MachineRegistry';
import {
  TASCAM_244_CAPABILITIES,
  TASCAM_244_CONFIG,
  TASCAM_244_HARDWARE_CONFIG,
} from '../../machines/tascam244/Tascam244Config';
import { createDefaultUniversalRoutingConfig } from '../../routing/UniversalRoutingEngine';
import {
  ChannelMixerState,
  createInitialSessionForMachine,
  createInitialTascam244Session,
  normalizeLoadedSession,
} from '../../session/Session';
import { exportPortableSessionPackage, parsePortableSessionPackage } from '../../session/SessionPersistence';

const TEST_ALT_MACHINE_ID = 'test-portastudio-1875';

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

function buildSyntheticHalfSpeedConfig(machineId = TEST_ALT_MACHINE_ID): PortastudioHardwareConfig {
  const halfSpeedFormat: CassetteFormatSpec = {
    ...TASCAM_244_CASSETTE_FORMAT,
    formatId: 'tascam-244-special-4-track',
    nominalSpeedMetersPerSec: 0.047625,
  };

  return {
    ...TASCAM_244_HARDWARE_CONFIG,
    identity: {
      machineId,
      displayName: 'Test Portastudio 1.875 IPS',
      shortName: 'TEST 1875',
      manufacturer: 'Test Lab',
      releaseYear: 1979,
      implementationStatus: 'full-dsp',
    },
    tapeSpeed: {
      nominalSpeedIps: 1.875,
      nominalSpeedCmPerSec: 4.7625,
      nominalSpeedMetersPerSec: 0.047625,
    },
    cassette: {
      ...TASCAM_244_HARDWARE_CONFIG.cassette,
      defaultFormatSpec: halfSpeedFormat,
    },
    transport: {
      ...TASCAM_244_HARDWARE_CONFIG.transport,
      nominalSpeedIps: param(1.875, 'VERIFIED', 'Test 1-7/8 ips'),
      nominalSpeedCmPerSec: param(4.7625, 'VERIFIED', 'Test 4.7625 cm/s'),
      pitchRangeFraction: param(0.1, 'VERIFIED', 'Test pitch ±10%'),
      standardSpeed1875Ips: param(1.875, 'VERIFIED', 'Test native 1-7/8 ips'),
    },
    preamp: {
      ...TASCAM_244_HARDWARE_CONFIG.preamp,
      trimRangeDb: param(30, 'VERIFIED', 'Test trim 30 dB'),
    },
    equalizer: {
      ...TASCAM_244_HARDWARE_CONFIG.equalizer,
      lowMidMinHz: param(100, 'VERIFIED', 'Test low/mid min 100 Hz'),
      gainRangeDb: param(12, 'VERIFIED', 'Test ±12 dB'),
    },
    noiseReduction: {
      ...TASCAM_244_HARDWARE_CONFIG.noiseReduction,
      system: 'none',
      type: param('None (Bypass)', 'VERIFIED', 'Sin reducción de ruido'),
      enabledByDefault: false,
      switchable: false,
    },
    recording: {
      ...TASCAM_244_HARDWARE_CONFIG.recording,
      supportedModes: ['sync'],
      defaultMode: 'sync',
      maxSimultaneousRecordings: { sync: 2, 'four-channel': 0 },
      maxBouncesPerSession: 1,
      requireFourChannelPreErase: false,
    },
    controls: {
      ...TASCAM_244_HARDWARE_CONFIG.controls,
      hasDbxSwitch: false,
      hasFourChannelRecMode: false,
    },
    capabilities: {
      ...TASCAM_244_CAPABILITIES,
      machineId,
      displayName: 'Test Portastudio 1.875 IPS',
      releaseYear: 1979,
      maxSimultaneousRecordings: { sync: 2, 'four-channel': 0 },
    },
  };
}

function createMockWorkletAudioHarness(addModuleShouldFail = false) {
  const inboundMessages: unknown[] = [];
  let createdScriptProcessor = false;
  let workletCore: WorkletProcessorCore | null = null;

  const mockNode = () => ({
    connect: vi.fn(),
    disconnect: vi.fn(),
  });

  const fakeCtx = {
    sampleRate: PROJECT_SAMPLE_RATE,
    state: 'running' as AudioContextState,
    destination: mockNode(),
    audioWorklet: {
      addModule: vi.fn(async () => {
        if (addModuleShouldFail) {
          throw new Error('addModule rejected in test');
        }
      }),
    },
    resume: vi.fn(async () => {}),
    close: vi.fn(async () => {}),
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

  const createWorkletNode = vi.fn(() => {
    const node = {
      port: {
        onmessage: null as ((ev: MessageEvent<WorkletOutboundMessage>) => void) | null,
        postMessage: (data: unknown) => {
          inboundMessages.push(data);
          workletCore?.handleMessage(data);
        },
      },
      onprocessorerror: null,
      connect: vi.fn(),
      disconnect: vi.fn(),
    };
    workletCore = new WorkletProcessorCore(PROJECT_SAMPLE_RATE, (outbound) => {
      node.port.onmessage?.({ data: outbound } as MessageEvent<WorkletOutboundMessage>);
    });
    return node as unknown as AudioWorkletNode;
  });

  return {
    createAudioContext: () => fakeCtx as unknown as AudioContext,
    createWorkletNode,
    getWorkletCore: () => workletCore,
    inboundMessages,
    wasScriptProcessorCreated: () => createdScriptProcessor,
  };
}

afterEach(() => {
  unregisterMachine(TEST_ALT_MACHINE_ID);
});

describe('Etapa 1: Desacoplamiento multimodelo, contrato de hardware y compatibilidad TASCAM 244', () => {
  it('1. Configuracion completa y fiel del TASCAM 244 en PortastudioHardwareConfig', () => {
    expect(TASCAM_244_HARDWARE_CONFIG.identity.machineId).toBe('tascam-244');
    expect(TASCAM_244_HARDWARE_CONFIG.identity.displayName).toBe('CATSAM 244 Portastudio');
    expect(TASCAM_244_HARDWARE_CONFIG.identity.implementationStatus).toBe('full-dsp');

    expect(TASCAM_244_HARDWARE_CONFIG.tapeSpeed.nominalSpeedIps).toBe(3.75);
    expect(TASCAM_244_HARDWARE_CONFIG.tapeSpeed.nominalSpeedCmPerSec).toBe(9.525);
    expect(TASCAM_244_HARDWARE_CONFIG.tapeSpeed.nominalSpeedMetersPerSec).toBe(0.09525);

    expect(TASCAM_244_HARDWARE_CONFIG.cassette.supportedFormats).toEqual(['tascam-244-special-4-track']);
    expect(TASCAM_244_HARDWARE_CONFIG.cassette.defaultLengthCode).toBe('C-60');
    expect(TASCAM_244_HARDWARE_CONFIG.transport.pitchRangeFraction.value).toBe(0.15);
    expect(TASCAM_244_HARDWARE_CONFIG.heads.eraseToRecGapMeters.value).toBe(0.012);
    expect(TASCAM_244_HARDWARE_CONFIG.heads.tapeEqMicroseconds.value).toBe(70);

    expect(TASCAM_244_HARDWARE_CONFIG.equalizer.topology).toBe('two-band-parametric');
    expect(TASCAM_244_HARDWARE_CONFIG.equalizer.lowMidMinHz.value).toBe(62);
    expect(TASCAM_244_HARDWARE_CONFIG.equalizer.lowMidMaxHz.value).toBe(1500);
    expect(TASCAM_244_HARDWARE_CONFIG.equalizer.midHighMinHz.value).toBe(1000);
    expect(TASCAM_244_HARDWARE_CONFIG.equalizer.midHighMaxHz.value).toBe(8000);
    expect(TASCAM_244_HARDWARE_CONFIG.equalizer.gainRangeDb.value).toBe(15);

    expect(TASCAM_244_HARDWARE_CONFIG.noiseReduction.system).toBe('dbx-type-ii');
    expect(TASCAM_244_HARDWARE_CONFIG.noiseReduction.enabledByDefault).toBe(true);
    expect(TASCAM_244_HARDWARE_CONFIG.noiseReduction.encoderCount.value).toBe(4);
    expect(TASCAM_244_HARDWARE_CONFIG.noiseReduction.decoderCount.value).toBe(4);

    expect(TASCAM_244_HARDWARE_CONFIG.busesAndInserts.auxFormat).toBe('stereo');
    expect(TASCAM_244_HARDWARE_CONFIG.busesAndInserts.machineBuses.length).toBe(4);
    expect(TASCAM_244_HARDWARE_CONFIG.busesAndInserts.insertionPoints.length).toBeGreaterThan(20);

    expect(TASCAM_244_HARDWARE_CONFIG.recording.supportedModes).toEqual(['sync', 'four-channel']);
    expect(TASCAM_244_HARDWARE_CONFIG.recording.maxSimultaneousRecordings).toEqual({
      sync: 2,
      'four-channel': 4,
    });
    expect(TASCAM_244_HARDWARE_CONFIG.recording.maxBouncesPerSession).toBe(3);
    expect(TASCAM_244_HARDWARE_CONFIG.controls.channelCount).toBe(4);
    expect(TASCAM_244_HARDWARE_CONFIG.controls.trackCount).toBe(4);
    expect(TASCAM_244_HARDWARE_CONFIG.controls.hasDbxSwitch).toBe(true);
  });

  it('2. Resolucion del modelo predeterminado, registro centralizado y estado full-dsp de TEAC 144 y fallback de desconocidos', () => {
    expect(DEFAULT_MACHINE_ID).toBe('tascam-244');

    for (const emptyInput of [undefined, null, '', '   '] as const) {
      const res = resolveMachineHardwareConfig(emptyInput);
      expect(res.resolvedMachineId).toBe('tascam-244');
      expect(res.hardwareConfig).toBe(TASCAM_244_HARDWARE_CONFIG);
      expect(res.usedFallback).toBe(false);
    }

    const allMachines = listRegisteredMachines();
    const teacEntry = allMachines.find((m) => m.machineId === 'teac-144');
    expect(teacEntry).toBeDefined();
    expect(teacEntry?.implementationStatus).toBe('full-dsp');
    expect(teacEntry?.hardwareConfig).toBeDefined();
    expect(isMachineDspImplemented('tascam-244')).toBe(true);
    expect(isMachineDspImplemented('teac-144')).toBe(true);

    // Selecting TEAC 144 resolves directly to its Stage 2 full-dsp hardware configuration
    const teacCap = resolveMachineCapabilities('teac-144');
    expect(teacCap.machineId).toBe('teac-144');
    expect(teacCap.maxSimultaneousRecordings['four-channel']).toBe(2);

    const teacResolved = resolveMachineHardwareConfig('teac-144');
    expect(teacResolved.resolvedMachineId).toBe('teac-144');
    expect(teacResolved.implementationStatus).toBe('full-dsp');
    expect(teacResolved.usedFallback).toBe(false);
    expect(teacResolved.hardwareConfig.identity.machineId).toBe('teac-144');

    // Unknown machine ID resolves cleanly with fallback to TASCAM 244
    const unknownResolved = resolveMachineHardwareConfig('fostex-250-unknown');
    expect(unknownResolved.resolvedMachineId).toBe('tascam-244');
    expect(unknownResolved.usedFallback).toBe(true);
    expect(unknownResolved.hardwareConfig).toBe(TASCAM_244_HARDWARE_CONFIG);
  });

  it('3. Conservacion de machineId en sesiones nuevas, portables y AudioEngine', () => {
    const altConfig = buildSyntheticHalfSpeedConfig();
    registerMachineHardwareConfig(altConfig);

    const created = createInitialSessionForMachine({
      id: 'sess-alt-1',
      cassetteId: 'cas-alt-1',
      machineId: TEST_ALT_MACHINE_ID,
    });
    expect(created.machineId).toBe(TEST_ALT_MACHINE_ID);
    expect(created.mixer.dbxGlobalEnabled).toBe(false);
    expect(created.universalRouting?.machineId).toBe(TEST_ALT_MACHINE_ID);
    expect(created.universalRouting?.buses.length).toBeGreaterThan(0);

    // Export + Parse portable JSON preserves machineId
    const jsonPkg = exportPortableSessionPackage(created);
    const parsedPkg = parsePortableSessionPackage(jsonPkg);
    expect(parsedPkg.session.machineId).toBe(TEST_ALT_MACHINE_ID);

    // AudioEngine preserves machineId on creation, selectMachine, and loadFullSession
    const engine = new AudioEngine(undefined, { machineId: TEST_ALT_MACHINE_ID });
    expect(engine.getSnapshot().session.machineId).toBe(TEST_ALT_MACHINE_ID);
    expect(engine.getSnapshot().hardwareConfig.identity.machineId).toBe(TEST_ALT_MACHINE_ID);
    expect(engine.getSnapshot().cassette.durationMinutes).toBeCloseTo(30, 5);

    const switchRes = engine.selectMachine('tascam-244');
    expect(switchRes.ok).toBe(true);
    expect(switchRes.resolvedMachineId).toBe('tascam-244');
    expect(engine.getSnapshot().session.machineId).toBe('tascam-244');

    engine.loadFullSession(parsedPkg.session);
    expect(engine.getSnapshot().session.machineId).toBe(TEST_ALT_MACHINE_ID);
    expect(engine.getSnapshot().hardwareConfig.tapeSpeed.nominalSpeedIps).toBe(1.875);
    engine.dispose();
  }, 30000);

  it('4. Compatibilidad con sesiones anteriores sin machineId (abren como TASCAM 244)', () => {
    const baseSession = createInitialTascam244Session({
      id: 'sess-legacy-1982',
      cassetteId: 'cas-legacy-1982',
      title: 'Grabacion Antigua',
    });

    const legacyRaw = JSON.parse(JSON.stringify(baseSession)) as Record<string, unknown>;
    delete legacyRaw.machineId;
    delete legacyRaw.universalRouting;

    const normalized = normalizeLoadedSession(
      legacyRaw as unknown as Parameters<typeof normalizeLoadedSession>[0]
    );
    expect(normalized.machineId).toBe('tascam-244');
    expect(normalized.sampleRate).toBe(PROJECT_SAMPLE_RATE);
    expect(normalized.universalRouting).toBeDefined();

    // Also via portable session importer
    const legacyPkgJson = JSON.stringify({
      packageType: 'tascam-244-session',
      schemaVersion: 1,
      exportedAtIso: new Date().toISOString(),
      session: legacyRaw,
    });
    const parsedLegacy = parsePortableSessionPackage(legacyPkgJson);
    expect(parsedLegacy.session.machineId).toBe('tascam-244');

    // Loading legacy session into an engine previously configured for another machine restores TASCAM 244
    registerMachineHardwareConfig(buildSyntheticHalfSpeedConfig());
    const engine = new AudioEngine(undefined, { machineId: TEST_ALT_MACHINE_ID });
    expect(engine.getSnapshot().session.machineId).toBe(TEST_ALT_MACHINE_ID);

    engine.loadFullSession(
      legacyRaw as unknown as Parameters<AudioEngine['loadFullSession']>[0]
    );
    expect(engine.getSnapshot().session.machineId).toBe('tascam-244');
    expect(engine.getSnapshot().hardwareConfig.identity.machineId).toBe('tascam-244');
    expect(engine.getSnapshot().hardwareConfig.tapeSpeed.nominalSpeedIps).toBe(3.75);
    engine.dispose();
  }, 30000);

  it('5. Configuracion de AudioWorklet, propagacion de machineId y preservacion de fallback ScriptProcessorNode', async () => {
    registerMachineHardwareConfig(buildSyntheticHalfSpeedConfig());

    // Direct WorkletProcessorCore ready payload & message switching
    const outbound: WorkletOutboundMessage[] = [];
    const core = new WorkletProcessorCore(PROJECT_SAMPLE_RATE, (msg) => outbound.push(msg), undefined, TEST_ALT_MACHINE_ID);
    expect(outbound[0]).toEqual({
      type: 'ready',
      deviceSampleRate: PROJECT_SAMPLE_RATE,
      projectSampleRate: PROJECT_SAMPLE_RATE,
      srcActive: false,
      machineId: TEST_ALT_MACHINE_ID,
      performanceProfile: 'balanced',
    });
    expect(core.getHardwareConfig().tapeSpeed.nominalSpeedIps).toBe(1.875);

    core.handleMessage({ type: 'setMachine', machineId: 'tascam-244' });
    expect(core.getHardwareConfig().identity.machineId).toBe('tascam-244');
    expect(core.getHardwareConfig().tapeSpeed.nominalSpeedIps).toBe(3.75);

    // AudioEngine primary AudioWorklet sends machineId inside initState and avoids ScriptProcessor
    const primaryHarness = createMockWorkletAudioHarness(false);
    const engine = new AudioEngine(undefined, {
      machineId: TEST_ALT_MACHINE_ID,
      createAudioContext: primaryHarness.createAudioContext,
      createWorkletNode: primaryHarness.createWorkletNode,
      workletModuleUrl: '/mock/worklet.js',
    });
    await engine.ensureAudioContext();
    expect(primaryHarness.wasScriptProcessorCreated()).toBe(false);
    expect(engine.getAudioBackendStatus().backend).toBe('audioworklet');
    expect(engine.getAudioBackendStatus().projectSampleRate).toBe(48000);
    expect(engine.getAudioBackendStatus().pcmBitDepth).toBe(24);

    const initMsg = primaryHarness.inboundMessages.find(
      (m): m is { type: 'initState'; machineId?: string } =>
        Boolean(m && typeof m === 'object' && (m as { type?: string }).type === 'initState')
    );
    expect(initMsg?.machineId).toBe(TEST_ALT_MACHINE_ID);
    expect(primaryHarness.getWorkletCore()?.getHardwareConfig().identity.machineId).toBe(TEST_ALT_MACHINE_ID);
    engine.dispose();

    // ScriptProcessor remains exclusively as fallback when AudioWorklet addModule rejects
    const fallbackHarness = createMockWorkletAudioHarness(true);
    const fallbackEngine = new AudioEngine(undefined, {
      createAudioContext: fallbackHarness.createAudioContext,
      createWorkletNode: fallbackHarness.createWorkletNode,
      workletModuleUrl: '/mock/fail.js',
    });
    await fallbackEngine.ensureAudioContext();
    expect(fallbackHarness.wasScriptProcessorCreated()).toBe(true);
    expect(fallbackEngine.getAudioBackendStatus().backend).toBe('scriptprocessor-fallback');
    fallbackEngine.dispose();
  }, 30000);

  it('6. Independencia real de los motores ante una configuracion de hardware alternativa sin modificar codigo fuente', () => {
    const altConfig = buildSyntheticHalfSpeedConfig();
    registerMachineHardwareConfig(altConfig);

    // Cassette duration reflects 1-7/8 ips (30 min for C-60 single direction vs 15 min at 3-3/4 ips)
    expect(getCassetteDurationMinutesAt244Speed('C-60')).toBeCloseTo(15, 5);
    expect(
      getCassetteDurationMinutesForSpeed(
        'C-60',
        altConfig.cassette.defaultFormatSpec.nominalSpeedMetersPerSec
      )
    ).toBeCloseTo(30, 5);
    const casAlt = createCassetteState({
      id: 'cas-alt-speed',
      label: 'Test C-60',
      formulationId: 'tdk-sa',
      lengthCode: 'C-60',
      hardwareConfig: altConfig,
    });
    expect(casAlt.durationMinutes).toBeCloseTo(30, 5);

    // TransportEngine uses injected speed and pitch limit (±10% instead of ±15%)
    const lenMeters = getCassettePhysicalLengthMetersForFormat('C-60', altConfig.cassette.defaultFormatSpec);
    const altTransport = new TransportEngine(lenMeters, altConfig.transport, altConfig.cassette.defaultFormatSpec);
    altTransport.setPitch(0.15);
    expect(altTransport.getSnapshot().pitchFraction).toBeCloseTo(0.1, 6);
    altTransport.pressPlay();
    for (let i = 0; i < 100; i++) altTransport.step(0.01); // 1.0s settle
    const p0 = altTransport.getSnapshot().positionMeters;
    for (let i = 0; i < 100; i++) altTransport.step(0.01); // +1.0s run
    const p1 = altTransport.getSnapshot().positionMeters;
    expect(p1 - p0).toBeCloseTo(0.047625 * 1.1, 3);

    // RecordingEngine obeys injected supportedModes & maxBouncesPerSession
    const altRecording = new RecordingEngine(altConfig);
    const session = createInitialSessionForMachine({
      id: 'sess-rec-alt',
      cassetteId: casAlt.id,
      machineId: TEST_ALT_MACHINE_ID,
    });
    session.recordingMode = 'four-channel';
    const check4ch = altRecording.validateStartRecording(session, 4, true);
    expect(check4ch.allowed).toBe(false);
    expect(check4ch.errorMessage).toContain(altConfig.identity.displayName);

    session.recordingMode = 'sync';
    session.history.push({
      id: 'b1',
      timestampIso: new Date().toISOString(),
      type: 'bounce',
      detail: 'Bounce 1',
    });
    const bouncePlan = altRecording.validateBouncePlan(session, [0], 2);
    expect(bouncePlan.valid).toBe(false);
    expect(bouncePlan.error).toContain('1 bounces');

    // ParametricEq244 and TascamPreamp respect injected parameter bounds
    const eqAlt = new ParametricEq244(48000, altConfig.equalizer);
    const eq244 = new ParametricEq244(48000, TASCAM_244_HARDWARE_CONFIG.equalizer);
    // Test clamping behavior at 70 Hz: valid on 244 (min 62 Hz), clamped to 100 Hz on altConfig
    eqAlt.update(70, 10, 3000, 0, true);
    eq244.update(70, 10, 3000, 0, true);
    let diffEq = 0;
    for (let i = 0; i < 512; i++) {
      const s = 0.2 * Math.sin((2 * Math.PI * 80 * i) / 48000);
      diffEq += Math.abs(eqAlt.processSample(s) - eq244.processSample(s));
    }
    expect(diffEq).toBeGreaterThan(0.1);

    const preampAlt = new TascamPreamp(48000, altConfig.preamp);
    preampAlt.setTrimDb(50, true); // Clamped to 30 dB instead of 50 dB
    const preGainOut = preampAlt.processSample(0.01, true);
    expect(preGainOut).toBeCloseTo(0.01 * Math.pow(10, 30 / 20), 3);

    // Tascam244DspKernel honors noiseReduction.system = 'none' even if setDbxEnabled(true) is called
    const tapeAlt = new SparseTapeMedium(lenMeters, altConfig.tapeSpeed.nominalSpeedMetersPerSec, 48000);
    const kernelAlt = new Tascam244DspKernel(48000, tapeAlt, altTransport, altConfig);
    expect(kernelAlt.hardwareConfig.identity.machineId).toBe(TEST_ALT_MACHINE_ID);
    kernelAlt.setDbxEnabled(true);
    expect(kernelAlt.hardwareConfig.noiseReduction.system).toBe('none');
  });

  it('7. Ausencia de cambios en los resultados de procesamiento del TASCAM 244 (identidad exacta muestra a muestra)', async () => {
    // Verify static calibration values remain unmodified
    expect(TASCAM_244_CONFIG.transport.nominalSpeedIps.value).toBe(3.75);
    expect(TASCAM_244_CONFIG.transport.nominalSpeedCmPerSec.value).toBe(9.525);
    expect(TASCAM_244_CONFIG.preamp.trimRangeDb.value).toBe(50);
    expect(TASCAM_244_CONFIG.equalizer.defaultQ.value).toBe(0.64);

    const lenMeters = 30 * TASCAM_244_CASSETTE_FORMAT.nominalSpeedMetersPerSec;
    const totalSamples = 24000; // 0.5 s @ 48 kHz

    const setupPair = (injectExplicitConfig: boolean) => {
      const tape = new SparseTapeMedium(
        lenMeters,
        TASCAM_244_CASSETTE_FORMAT.nominalSpeedMetersPerSec,
        PROJECT_SAMPLE_RATE
      );
      for (let i = 0; i < totalSamples; i++) {
        tape.writeSample(0, i, 0.08 * Math.sin((2 * Math.PI * 315 * i) / PROJECT_SAMPLE_RATE));
        tape.writeSample(1, i, 0.05 * Math.sin((2 * Math.PI * 1000 * i) / PROJECT_SAMPLE_RATE));
      }
      const transport = injectExplicitConfig
        ? new TransportEngine(
            lenMeters,
            TASCAM_244_HARDWARE_CONFIG.transport,
            TASCAM_244_HARDWARE_CONFIG.cassette.defaultFormatSpec
          )
        : new TransportEngine(lenMeters);
      const kernel = injectExplicitConfig
        ? new Tascam244DspKernel(PROJECT_SAMPLE_RATE, tape, transport, TASCAM_244_HARDWARE_CONFIG)
        : new Tascam244DspKernel(PROJECT_SAMPLE_RATE, tape, transport);

      const routing = createDefaultUniversalRoutingConfig(TASCAM_244_CAPABILITIES);
      kernel.setUniversalRoutingConfig(routing, true);
      kernel.setMonitoringMode('remix');
      kernel.setDbxEnabled(true);
      kernel.setMasterFader(0.75, true);
      kernel.setAuxReturnGain(0.2, true);
      kernel.setPhonesLevel(0.75, true);
      kernel.setChannelState(
        0,
        makeChannel(1, {
          inputSelect: 'tape',
          trimDb: 6,
          eqLowMidFreqHz: 200,
          eqLowMidGainDb: 3.5,
          eqMidHighFreqHz: 4500,
          eqMidHighGainDb: -2,
          fader: 0.72,
          pan: -0.35,
          busLAssign: 1,
        }),
        true
      );
      kernel.setChannelState(
        1,
        makeChannel(2, {
          inputSelect: 'mic-line',
          trimDb: 12,
          eqLowMidFreqHz: 500,
          eqLowMidGainDb: -3,
          eqMidHighFreqHz: 2200,
          eqMidHighGainDb: 4,
          fader: 0.68,
          pan: 0.4,
          busRAssign: 2,
        }),
        true
      );
      transport.pressPlay();

      const inputBufs: [Float32Array, Float32Array, Float32Array, Float32Array] = [
        new Float32Array(totalSamples),
        new Float32Array(totalSamples),
        new Float32Array(totalSamples),
        new Float32Array(totalSamples),
      ];
      for (let i = 0; i < totalSamples; i++) {
        inputBufs[1][i] = (0.3 * NOMINAL_0VU_INTERNAL) * Math.sin((2 * Math.PI * 660 * i) / PROJECT_SAMPLE_RATE);
      }

      return renderKernelOffline({
        kernel,
        totalSamples,
        blockSize: 256,
        inputs: inputBufs,
      });
    };

    const refDefault = setupPair(false);
    const refInjected = setupPair(true);

    let maxDiff = 0;
    let energyL = 0;
    for (let i = 0; i < totalSamples; i++) {
      maxDiff = Math.max(
        maxDiff,
        Math.abs(refDefault.left[i] - refInjected.left[i]),
        Math.abs(refDefault.right[i] - refInjected.right[i])
      );
      energyL += refDefault.left[i] * refDefault.left[i];
    }
    expect(energyL).toBeGreaterThan(0.1);
    expect(maxDiff).toBe(0);

    // Offline 24-bit / 48 kHz renderStereoMixdown on default AudioEngine matches standard cleanly
    const engine = new AudioEngine();
    const mix = engine.renderStereoMixdown('Verificacion Mixdown 244');
    const wavBuf =
      typeof mix.wavBlob.arrayBuffer === 'function'
        ? await mix.wavBlob.arrayBuffer()
        : await new Response(mix.wavBlob).arrayBuffer();
    const dv = new DataView(wavBuf);
    expect(dv.getUint32(24, true)).toBe(PROJECT_SAMPLE_RATE);
    expect(dv.getUint16(34, true)).toBe(PROJECT_PCM_BIT_DEPTH);
    engine.dispose();
  }, 30000);
});
