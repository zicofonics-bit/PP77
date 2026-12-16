import { describe, expect, it, vi } from 'vitest';
import { PROJECT_PCM_BIT_DEPTH, PROJECT_SAMPLE_RATE } from '../../audio/AudioStandard';
import { createCassetteState, SparseTapeMedium } from '../../cassette/Cassette';
import {
  getCassetteDurationMinutesForSpeed,
  getCassettePhysicalLengthMetersForFormat,
  TEAC_144_CASSETTE_FORMAT,
} from '../../cassette/CassetteFormat';
import { BaxandallEq144 } from '../../dsp/equalizers/BaxandallEq144';
import { ParametricEq244 } from '../../dsp/equalizers/ParametricEq244';
import { Tascam244DspKernel } from '../../dsp/tape/TapeCoreKernel';
import { AudioEngine } from '../../engine/AudioEngine';
import { renderKernelOffline } from '../../engine/OfflineRenderer';
import { TransportEngine } from '../../engine/TransportEngine';
import { WorkletOutboundMessage, WorkletProcessorCore } from '../../engine/WorkletProcessorCore';
import {
  isMachineDspImplemented,
  listRegisteredMachines,
  resolveMachineHardwareConfig,
} from '../../machines/MachineRegistry';
import { TASCAM_244_CAPABILITIES, TASCAM_244_HARDWARE_CONFIG } from '../../machines/tascam244/Tascam244Config';
import { TEAC_144_CONFIG, TEAC_144_HARDWARE_CONFIG } from '../../machines/teac144/Teac144Config';
import { TEAC_144_CAPABILITIES } from '../../machines/teac144/Teac144Profile';
import { resolveTeac144RecordingRouting } from '../../machines/teac144/Teac144Routing';
import { MixerChannel } from '../../mixer/Channel';
import { sanitizeRoutingGraph } from '../../routing/RoutingGraphValidator';
import { createDefaultUniversalRoutingConfig } from '../../routing/UniversalRoutingEngine';
import {
  ChannelMixerState,
  createInitialSessionForMachine,
  normalizeLoadedSession,
} from '../../session/Session';
import { exportPortableSessionPackage, parsePortableSessionPackage } from '../../session/SessionPersistence';

function makeChannel(id: 1 | 2 | 3 | 4, overrides: Partial<ChannelMixerState> = {}): ChannelMixerState {
  return {
    id,
    inputSelect: 'tape',
    trimDb: 0,
    eqLowMidFreqHz: 100,
    eqLowMidGainDb: 0,
    eqMidHighFreqHz: 10000,
    eqMidHighGainDb: 0,
    auxMode: 'off',
    auxGain: 0,
    auxPan: 0,
    fader: 0.7,
    pan: 0,
    busLAssign: 'off',
    busRAssign: 'off',
    tapeCueGain: 0.7,
    tapeCuePan: 0,
    ...overrides,
  };
}

function measureSineGainDb(
  processSample: (x: number) => number,
  freqHz: number,
  sampleRate = PROJECT_SAMPLE_RATE
): number {
  const settleSamples = Math.floor(sampleRate * 0.15);
  const measureSamples = Math.floor(sampleRate * 0.1);
  const amp = 0.05;
  let inSq = 0;
  let outSq = 0;
  for (let i = 0; i < settleSamples + measureSamples; i++) {
    const x = amp * Math.sin((2 * Math.PI * freqHz * i) / sampleRate);
    const y = processSample(x);
    if (i >= settleSamples) {
      inSq += x * x;
      outSq += y * y;
    }
  }
  const rmsIn = Math.sqrt(inSq / measureSamples);
  const rmsOut = Math.sqrt(outSq / measureSamples);
  return 20 * Math.log10(Math.max(1e-12, rmsOut) / Math.max(1e-12, rmsIn));
}

function createMockWebAudioHarness(deviceRate = PROJECT_SAMPLE_RATE, addModuleShouldFail = false) {
  let createdScriptProcessor = false;
  let workletCore: WorkletProcessorCore | null = null;
  const inboundMessages: unknown[] = [];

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
        if (addModuleShouldFail) {
          throw new Error('AudioWorklet addModule rejected');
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
    inboundMessages,
  };
}

describe('Etapa 2: Implementacion DSP completa del TEAC 144 Portastudio', () => {
  it('1. Configuracion independiente TEAC_144_HARDWARE_CONFIG, registro full-dsp y honestidad de especificaciones', () => {
    const teacEntry = listRegisteredMachines().find((m) => m.machineId === 'teac-144');
    expect(teacEntry).toBeDefined();
    expect(teacEntry?.implementationStatus).toBe('full-dsp');
    expect(isMachineDspImplemented('teac-144')).toBe(true);

    const resolved = resolveMachineHardwareConfig('teac-144');
    expect(resolved.resolvedMachineId).toBe('teac-144');
    expect(resolved.usedFallback).toBe(false);
    expect(resolved.hardwareConfig).toBe(TEAC_144_HARDWARE_CONFIG);
    expect(resolved.hardwareConfig).not.toBe(TASCAM_244_HARDWARE_CONFIG);

    // Core historical verified truths vs approximations vs pending items
    expect(TEAC_144_HARDWARE_CONFIG.tapeSpeed.nominalSpeedIps).toBe(3.75);
    expect(TEAC_144_HARDWARE_CONFIG.tapeSpeed.nominalSpeedCmPerSec).toBe(9.525);
    expect(TEAC_144_HARDWARE_CONFIG.tapeSpeed.nominalSpeedMetersPerSec).toBe(0.09525);
    expect(TEAC_144_CONFIG.transport.nominalSpeedIps.certainty).toBe('VERIFIED');
    expect(TEAC_144_CONFIG.transport.standardSpeed1875Ips.certainty).toBe('NOT_APPLICABLE');
    expect(TEAC_144_CONFIG.transport.standardSpeed1875Ips.value).toBeNull();
    expect(TEAC_144_CONFIG.dbx.type.certainty).toBe('VERIFIED');
    expect(TEAC_144_CONFIG.dbx.measuredCurveCalibration.certainty).toBe('NOT_APPLICABLE');
    expect(TEAC_144_CONFIG.bias.oscillatorFrequencyHz.certainty).toBe('PENDING');
    expect(TEAC_144_CONFIG.bias.oscillatorFrequencyHz.value).toBeNull();
    expect(TEAC_144_CONFIG.equalizer.lowShelfCornerHz.certainty).toBe('VERIFIED');
    expect(TEAC_144_CONFIG.equalizer.gainRangeDb.value).toBe(10);
    expect(TEAC_144_CONFIG.transport.pitchRangeFraction.certainty).toBe('VERIFIED');

    // Exclusive 244 features must NOT leak into TEAC 144 config, while Dolby B 2-enc / 4-dec is active
    expect(TEAC_144_HARDWARE_CONFIG.equalizer.topology).toBe('two-band-shelving');
    expect(TEAC_144_HARDWARE_CONFIG.noiseReduction.system).toBe('dolby-b');
    expect(TEAC_144_HARDWARE_CONFIG.noiseReduction.enabledByDefault).toBe(true);
    expect(TEAC_144_HARDWARE_CONFIG.noiseReduction.switchable).toBe(false);
    expect(TEAC_144_HARDWARE_CONFIG.noiseReduction.encoderCount.value).toBe(2);
    expect(TEAC_144_HARDWARE_CONFIG.noiseReduction.decoderCount.value).toBe(4);
    expect(TEAC_144_HARDWARE_CONFIG.busesAndInserts.auxFormat).toBe('mono');
    expect(TEAC_144_HARDWARE_CONFIG.recording.supportedModes).toEqual(['sync']);
    expect(TEAC_144_HARDWARE_CONFIG.controls.hasDbxSwitch).toBe(false);
    expect(TEAC_144_HARDWARE_CONFIG.controls.hasZeroReturn).toBe(false);
    expect(TEAC_144_HARDWARE_CONFIG.controls.hasFourChannelRecMode).toBe(false);
    expect(TEAC_144_HARDWARE_CONFIG.controls.hasDirectAccessJacks).toBe(false);

    // Unidirectional 4-track cassette timing at 3-3/4 ips: C-60 = 15 min, C-90 = 22.5 min
    expect(
      getCassetteDurationMinutesForSpeed('C-60', TEAC_144_CASSETTE_FORMAT.nominalSpeedMetersPerSec)
    ).toBeCloseTo(15, 5);
    expect(
      getCassetteDurationMinutesForSpeed('C-90', TEAC_144_CASSETTE_FORMAT.nominalSpeedMetersPerSec)
    ).toBeCloseTo(22.5, 5);
  });

  it('2. Transporte y duracion a 3-3/4 ips (9,525 cm/s, C-60 = 15 min)', () => {
    const cas144 = createCassetteState({
      id: 'cas-144',
      label: 'C-60 TEAC 144',
      formulationId: 'tdk-sa',
      lengthCode: 'C-60',
      hardwareConfig: TEAC_144_HARDWARE_CONFIG,
    });
    const cas244 = createCassetteState({
      id: 'cas-244',
      label: 'C-60 TASCAM 244',
      formulationId: 'tdk-sa',
      lengthCode: 'C-60',
      hardwareConfig: TASCAM_244_HARDWARE_CONFIG,
    });
    expect(cas144.durationMinutes).toBeCloseTo(15, 5);
    expect(cas244.durationMinutes).toBeCloseTo(15, 5);

    const tr144 = new TransportEngine(
      cas144.totalLengthMeters,
      TEAC_144_HARDWARE_CONFIG.transport,
      TEAC_144_HARDWARE_CONFIG.cassette.defaultFormatSpec,
      { hasZeroReturn: TEAC_144_HARDWARE_CONFIG.controls.hasZeroReturn }
    );
    const tr244 = new TransportEngine(
      cas244.totalLengthMeters,
      TASCAM_244_HARDWARE_CONFIG.transport,
      TASCAM_244_HARDWARE_CONFIG.cassette.defaultFormatSpec,
      { hasZeroReturn: TASCAM_244_HARDWARE_CONFIG.controls.hasZeroReturn }
    );

    tr144.pressPlay();
    tr244.pressPlay();
    for (let i = 0; i < 100; i++) {
      tr144.step(0.01);
      tr244.step(0.01);
    }
    const p144Start = tr144.getSnapshot().positionMeters;
    const p244Start = tr244.getSnapshot().positionMeters;
    for (let i = 0; i < 100; i++) {
      tr144.step(0.01);
      tr244.step(0.01);
    }
    const d144 = tr144.getSnapshot().positionMeters - p144Start;
    const d244 = tr244.getSnapshot().positionMeters - p244Start;

    expect(d144).toBeCloseTo(0.09525, 3);
    expect(d244).toBeCloseTo(0.09525, 3);
    expect(d244 / d144).toBeCloseTo(1.0, 2);

    // Zero Return is unsupported on TEAC 144 and must remain a safe no-op
    tr144.pressStop();
    for (let i = 0; i < 60; i++) tr144.step(0.01);
    expect(tr144.getSnapshot().state).toBe('STOP');
    tr144.pressZeroReturn();
    expect(tr144.getSnapshot().state).toBe('STOP');
  });

  it('3. BaxandallEq144: respuesta física U101 acoplada LOW/HIGH, neutralidad plana a 0 dB e interacción Bass/Treble', () => {
    const eq = new BaxandallEq144(PROJECT_SAMPLE_RATE, TEAC_144_HARDWARE_CONFIG.equalizer);
    expect(eq.topology).toBe('two-band-shelving');

    // Neutral 0 dB must be strictly flat (0.00 dB) across spectrum
    for (const f of [50, 200, 1000, 5000, 12000]) {
      eq.reset();
      const g = measureSineGainDb((x) => eq.processSample(x), f);
      expect(Math.abs(g)).toBeLessThan(0.02);
    }

    // LOW +10 dB: U101 Baxandall network peaks softly near 100 Hz (~+10.7 dB) with ~1.5 dB transition @ 1 kHz
    eq.update(100, 10, 10000, 0, true);
    eq.reset();
    const g50 = measureSineGainDb((x) => eq.processSample(x), 50);
    eq.reset();
    const g100 = measureSineGainDb((x) => eq.processSample(x), 100);
    eq.reset();
    const g300 = measureSineGainDb((x) => eq.processSample(x), 300);
    eq.reset();
    const g1000 = measureSineGainDb((x) => eq.processSample(x), 1000);
    expect(g100).toBeGreaterThan(9.5);
    expect(g100).toBeLessThan(11.3);
    expect(g50).toBeGreaterThan(9.5);
    expect(g100).toBeGreaterThan(g300);
    expect(g300).toBeGreaterThan(g1000);
    expect(g1000).toBeGreaterThan(0.8);
    expect(g1000).toBeLessThan(2.2);

    // LOW -10 dB
    eq.update(100, -10, 10000, 0, true);
    eq.reset();
    const cut100 = measureSineGainDb((x) => eq.processSample(x), 100);
    expect(cut100).toBeLessThan(-9.5);
    expect(cut100).toBeGreaterThan(-11.5);

    // HIGH +10 dB: U101 Baxandall +10 dB near 10 kHz with natural top-end ceiling above 10 kHz (TEAC Fig. 3)
    eq.update(100, 0, 10000, 10, true);
    eq.reset();
    const h1000 = measureSineGainDb((x) => eq.processSample(x), 1000);
    eq.reset();
    const h4000 = measureSineGainDb((x) => eq.processSample(x), 4000);
    eq.reset();
    const h10000 = measureSineGainDb((x) => eq.processSample(x), 10000);
    eq.reset();
    const h15000 = measureSineGainDb((x) => eq.processSample(x), 15000);
    expect(h10000).toBeGreaterThan(9.2);
    expect(h10000).toBeLessThan(10.8);
    expect(h15000).toBeGreaterThan(8.5);
    expect(h10000).toBeGreaterThan(h4000);
    expect(h4000).toBeGreaterThan(h1000);
    expect(h1000).toBeGreaterThan(1.5);
    expect(h1000).toBeLessThan(2.35);

    // Gain clamps to TEAC_144_HARDWARE_CONFIG.equalizer.gainRangeDb (±10 dB per TEAC 144 manual)
    eq.update(100, 30, 10000, -30, true);
    expect(eq.getCurrentGainsDb()).toEqual({ lowDb: 10, highDb: -10 });

    // MixerChannel selects BaxandallEq144 when hardware topology is 'two-band-shelving'
    const ch144 = new MixerChannel(PROJECT_SAMPLE_RATE, makeChannel(1), {
      preamp: TEAC_144_HARDWARE_CONFIG.preamp,
      equalizer: TEAC_144_HARDWARE_CONFIG.equalizer,
      auxFormat: TEAC_144_HARDWARE_CONFIG.busesAndInserts.auxFormat,
    });
    expect(ch144.eq.topology).toBe('two-band-shelving');
    expect(ch144.eq).toBeInstanceOf(BaxandallEq144);
  });

  it('4. Ausencia real de DBX integrado en TEAC 144 (kernel, worklet, engine y carga de sesion)', () => {
    const engine = new AudioEngine(undefined, { machineId: 'teac-144' });
    expect(engine.getSnapshot().session.mixer.dbxGlobalEnabled).toBe(false);
    engine.setDbxEnabled(true);
    expect(engine.getSnapshot().session.mixer.dbxGlobalEnabled).toBe(false);

    // WorkletProcessorCore also refuses enabling DBX on TEAC 144
    const core = new WorkletProcessorCore(PROJECT_SAMPLE_RATE, () => {}, undefined, 'teac-144');
    expect(core.getKernel().isDbxEnabled()).toBe(false);
    core.handleMessage({ type: 'dbx', value: true });
    expect(core.getKernel().isDbxEnabled()).toBe(false);

    // Even if a JSON session manually sets dbxGlobalEnabled=true for machineId='teac-144', normalize clamps it
    const forged = createInitialSessionForMachine({
      id: 'sess-forged-dbx',
      cassetteId: 'cas-forged',
      machineId: 'teac-144',
    });
    forged.mixer.dbxGlobalEnabled = true;
    const normalized = normalizeLoadedSession(forged);
    expect(normalized.mixer.dbxGlobalEnabled).toBe(false);
    engine.dispose();
  }, 30000);

  it('5. Limite duro de 2 pistas simultaneas en grabacion y reproduccion intacta de las 4 pistas', () => {
    // 5a. Pure routing validation rejects four-channel and >2 armed tracks
    const fourChannels = [
      makeChannel(1, { inputSelect: 'mic-line', busLAssign: 1 }),
      makeChannel(2, { inputSelect: 'mic-line', busRAssign: 2 }),
      makeChannel(3, { inputSelect: 'mic-line', busLAssign: 3 }),
      makeChannel(4, { inputSelect: 'mic-line', busRAssign: 4 }),
    ] as const;

    expect(resolveTeac144RecordingRouting('four-channel', fourChannels, 4).valid).toBe(false);
    expect(resolveTeac144RecordingRouting('sync', fourChannels, 4).valid).toBe(false);

    // Valid 2-track sync routing (BUS L -> Track 1, BUS R -> Track 2) succeeds when >=2 inputs
    const twoTracks = [
      makeChannel(1, { inputSelect: 'mic-line', busLAssign: 1 }),
      makeChannel(2, { inputSelect: 'mic-line', busRAssign: 2 }),
      makeChannel(3, { inputSelect: 'off' }),
      makeChannel(4, { inputSelect: 'off' }),
    ] as const;
    const valid2 = resolveTeac144RecordingRouting('sync', twoTracks, 2);
    expect(valid2.valid).toBe(true);
    expect(valid2.armedTrackIndices).toEqual([0, 1]);
    expect(resolveTeac144RecordingRouting('sync', twoTracks, 1).valid).toBe(false);

    // 5b. AudioEngine enforces recording mode 'sync' only and rejects pressing Record on 4ch or >2 tracks
    const engine = new AudioEngine(undefined, { machineId: 'teac-144' });
    engine.setRecordingMode('four-channel');
    expect(engine.getSnapshot().session.recordingMode).toBe('sync');
    engine.dispose();

    // 5c. RoutingGraphValidator clamps >2 simultaneous track record assignments on TEAC 144
    const routing = createDefaultUniversalRoutingConfig(TEAC_144_CAPABILITIES);
    routing.buses = [
      { id: 'b1', label: 'B1', category: 'subgroup', channelFormat: 'mono', gain: 1, pan: 0, muted: false, assignToRecordTrack: 1, targetNodeId: 'master-bus', insertSlotIds: [], virtualExternal: true },
      { id: 'b2', label: 'B2', category: 'subgroup', channelFormat: 'mono', gain: 1, pan: 0, muted: false, assignToRecordTrack: 2, targetNodeId: 'master-bus', insertSlotIds: [], virtualExternal: true },
      { id: 'b3', label: 'B3', category: 'subgroup', channelFormat: 'mono', gain: 1, pan: 0, muted: false, assignToRecordTrack: 3, targetNodeId: 'master-bus', insertSlotIds: [], virtualExternal: true },
      { id: 'b4', label: 'B4', category: 'subgroup', channelFormat: 'mono', gain: 1, pan: 0, muted: false, assignToRecordTrack: 4, targetNodeId: 'master-bus', insertSlotIds: [], virtualExternal: true },
    ];
    const sanitized = sanitizeRoutingGraph(TEAC_144_CAPABILITIES, routing);
    const activeTargets = sanitized.config.buses.filter((b) => b.assignToRecordTrack !== null);
    expect(activeTargets.length).toBeLessThanOrEqual(2);
    expect(sanitized.warnings.length).toBeGreaterThan(0);

    // 5d. Kernel-level enforcement: even if 4 tracks are forced on tape/channels, max 2 can record simultaneously,
    // while ALL 4 tracks play back concurrently in remix/play mode!
    const lenMeters = getCassettePhysicalLengthMetersForFormat('C-60', TEAC_144_CASSETTE_FORMAT);
    const tape = new SparseTapeMedium(lenMeters, TEAC_144_CASSETTE_FORMAT.nominalSpeedMetersPerSec, PROJECT_SAMPLE_RATE);
    const transport = new TransportEngine(
      lenMeters,
      TEAC_144_HARDWARE_CONFIG.transport,
      TEAC_144_CASSETTE_FORMAT,
      { hasZeroReturn: false }
    );
    const kernel = new Tascam244DspKernel(PROJECT_SAMPLE_RATE, tape, transport, TEAC_144_HARDWARE_CONFIG);
    kernel.setAvailablePhysicalInputs(4);
    kernel.setChannelState(0, makeChannel(1, { inputSelect: 'mic-line', busLAssign: 1 }), true);
    kernel.setChannelState(1, makeChannel(2, { inputSelect: 'mic-line', busRAssign: 2 }), true);
    // Inject a 3rd record-bus feed directly into routing engine bypassing UI
    kernel.setUniversalRoutingConfig(
      {
        ...createDefaultUniversalRoutingConfig(TEAC_144_CAPABILITIES),
        buses: [
          {
            id: 'rec-extra-3',
            label: 'Extra',
            category: 'subgroup',
            channelFormat: 'mono',
            gain: 1,
            pan: 0,
            muted: false,
            assignToRecordTrack: 3,
            targetNodeId: 'master-bus',
            insertSlotIds: [],
            virtualExternal: true,
          },
        ],
      },
      true
    );

    const block = 256;
    const sineIn = new Float32Array(block);
    const ones = new Float32Array(block).fill(0.25);
    const outL = new Float32Array(block);
    const outR = new Float32Array(block);
    transport.pressRecord();
    // Run ~0.75s so capstan ramp + head actuation reach RECORD and print steady audio onto tape
    for (let b = 0; b < 140; b++) {
      for (let i = 0; i < block; i++) {
        sineIn[i] = 0.25 * Math.sin((2 * Math.PI * 440 * (b * block + i)) / PROJECT_SAMPLE_RATE);
      }
      kernel.processBlock({ inputs: [sineIn, ones, ones, ones], outputs: [outL, outR], blockSize: block });
    }
    // Check written samples on Track 3 (index 2): must remain 0 because Track 1 & 2 filled the 2-track cap
    let maxT1 = 0;
    let maxT2 = 0;
    let maxT3 = 0;
    for (let s = 100; s < 32000; s++) {
      maxT1 = Math.max(maxT1, Math.abs(tape.readSample(0, s)));
      maxT2 = Math.max(maxT2, Math.abs(tape.readSample(1, s)));
      maxT3 = Math.max(maxT3, Math.abs(tape.readSample(2, s)));
    }
    expect(maxT1).toBeGreaterThan(0.01);
    expect(maxT2).toBeGreaterThan(0.01);
    expect(maxT3).toBe(0);

    // Round-trip verification: reset transport to 0 and play back the newly recorded Track 1 on TEAC 144
    transport.pressStop();
    transport.restoreSnapshot({
      ...transport.getSnapshot(),
      state: 'STOP',
      positionMeters: 0,
      linearVelocityMetersPerSec: 0,
      headEngagement: 0,
    });
    kernel.setChannelState(0, makeChannel(1, { inputSelect: 'tape', fader: 0.75 }), true);
    kernel.setChannelState(1, makeChannel(2, { inputSelect: 'off' }), true);
    transport.pressPlay();
    let rtEnergy = 0;
    for (let b = 0; b < 140; b++) {
      kernel.processBlock({ inputs: [ones, ones, ones, ones], outputs: [outL, outR], blockSize: block });
      if (b >= 90) {
        for (let k = 0; k < block; k++) rtEnergy += outL[k] * outL[k];
      }
    }
    expect(rtEnergy).toBeGreaterThan(0.05);

    // Now test 4-track simultaneous playback on TEAC 144 (write unique sines on tracks 1..4)
    const pbTape = new SparseTapeMedium(lenMeters, TEAC_144_CASSETTE_FORMAT.nominalSpeedMetersPerSec, PROJECT_SAMPLE_RATE);
    for (let i = 0; i < 12000; i++) {
      pbTape.writeSample(0, i, 0.06 * Math.sin((2 * Math.PI * 220 * i) / PROJECT_SAMPLE_RATE));
      pbTape.writeSample(1, i, 0.06 * Math.sin((2 * Math.PI * 440 * i) / PROJECT_SAMPLE_RATE));
      pbTape.writeSample(2, i, 0.06 * Math.sin((2 * Math.PI * 660 * i) / PROJECT_SAMPLE_RATE));
      pbTape.writeSample(3, i, 0.06 * Math.sin((2 * Math.PI * 880 * i) / PROJECT_SAMPLE_RATE));
    }
    const pbTr = new TransportEngine(lenMeters, TEAC_144_HARDWARE_CONFIG.transport, TEAC_144_CASSETTE_FORMAT, {
      hasZeroReturn: false,
    });
    const pbKernel = new Tascam244DspKernel(PROJECT_SAMPLE_RATE, pbTape, pbTr, TEAC_144_HARDWARE_CONFIG);
    for (let ch = 0; ch < 4; ch++) {
      pbKernel.setChannelState(ch, makeChannel((ch + 1) as 1 | 2 | 3 | 4, { inputSelect: 'tape', fader: 0.7 }), true);
    }
    pbTr.pressPlay();
    const trackOuts: [Float32Array, Float32Array, Float32Array, Float32Array] = [
      new Float32Array(256),
      new Float32Array(256),
      new Float32Array(256),
      new Float32Array(256),
    ];
    let energy = [0, 0, 0, 0];
    for (let b = 0; b < 40; b++) {
      pbKernel.processBlock({
        inputs: [ones, ones, ones, ones],
        outputs: [outL, outR],
        trackOutputs: trackOuts,
        blockSize: 256,
      });
      if (b >= 20) {
        for (let t = 0; t < 4; t++) {
          for (let k = 0; k < 256; k++) energy[t] += trackOuts[t][k] * trackOuts[t][k];
        }
      }
    }
    expect(energy[0]).toBeGreaterThan(0.05);
    expect(energy[1]).toBeGreaterThan(0.05);
    expect(energy[2]).toBeGreaterThan(0.05);
    expect(energy[3]).toBeGreaterThan(0.05);
  });

  it('6. AUX monofonico, AudioWorklet (48kHz y 44.1kHz), fallback ScriptProcessorNode, round-trip y persistencia', async () => {
    // 6a. Mono AUX ignores auxPan and emits auxL === auxR identically
    const monoCh = new MixerChannel(
      PROJECT_SAMPLE_RATE,
      makeChannel(1, { inputSelect: 'mic-line', auxMode: 'post', auxGain: 0.8, auxPan: -1.0 }),
      {
        preamp: TEAC_144_HARDWARE_CONFIG.preamp,
        equalizer: TEAC_144_HARDWARE_CONFIG.equalizer,
        auxFormat: TEAC_144_HARDWARE_CONFIG.busesAndInserts.auxFormat,
      }
    );
    const monoOut = monoCh.processSample(0.05);
    expect(monoOut.auxL).toBeGreaterThan(0);
    expect(monoOut.auxL).toBe(monoOut.auxR);

    // 6b. AudioWorklet primary at 48kHz and 44.1kHz device sample rates + ScriptProcessor fallback
    const worklet48 = createMockWebAudioHarness(48000, false);
    const engine48 = new AudioEngine(undefined, {
      machineId: 'teac-144',
      createAudioContext: worklet48.createAudioContext,
      createWorkletNode: worklet48.createWorkletNode,
      workletModuleUrl: '/mock/worklet.js',
    });
    await engine48.ensureAudioContext();
    expect(engine48.getAudioBackendStatus().backend).toBe('audioworklet');
    expect(worklet48.wasScriptProcessorCreated()).toBe(false);
    expect(worklet48.getWorkletCore()?.getHardwareConfig().identity.machineId).toBe('teac-144');
    expect(worklet48.getWorkletCore()?.getHardwareConfig().tapeSpeed.nominalSpeedIps).toBe(3.75);

    // Offline mixdown at 48 kHz / 24-bit PCM on TEAC 144
    const mix = engine48.renderStereoMixdown('TEAC 144 Test Mix');
    const wavBuf =
      typeof mix.wavBlob.arrayBuffer === 'function'
        ? await mix.wavBlob.arrayBuffer()
        : await new Response(mix.wavBlob).arrayBuffer();
    const dv = new DataView(wavBuf);
    expect(dv.getUint32(24, true)).toBe(PROJECT_SAMPLE_RATE);
    expect(dv.getUint16(34, true)).toBe(PROJECT_PCM_BIT_DEPTH);

    // Session save -> reload persistence preserves 'teac-144' & 3-3/4 ips
    const pkgJson = exportPortableSessionPackage(engine48.getSnapshot().session);
    const parsedPkg = parsePortableSessionPackage(pkgJson);
    expect(parsedPkg.session.machineId).toBe('teac-144');

    const switchedEngine = new AudioEngine(undefined, { machineId: 'tascam-244' });
    expect(switchedEngine.getSnapshot().hardwareConfig.tapeSpeed.nominalSpeedIps).toBe(3.75);
    switchedEngine.loadFullSession(parsedPkg.session);
    expect(switchedEngine.getSnapshot().session.machineId).toBe('teac-144');
    expect(switchedEngine.getSnapshot().hardwareConfig.tapeSpeed.nominalSpeedIps).toBe(3.75);
    expect(switchedEngine.getSnapshot().hardwareConfig.noiseReduction.system).toBe('dolby-b');
    switchedEngine.dispose();
    engine48.dispose();

    // ScriptProcessorNode fallback path with TEAC 144 at 44.1 kHz
    const fallback44 = createMockWebAudioHarness(44100, true);
    const fallbackEngine = new AudioEngine(undefined, {
      machineId: 'teac-144',
      createAudioContext: fallback44.createAudioContext,
      createWorkletNode: fallback44.createWorkletNode,
      workletModuleUrl: '/mock/fail.js',
    });
    await fallbackEngine.ensureAudioContext();
    expect(fallback44.wasScriptProcessorCreated()).toBe(true);
    expect(fallbackEngine.getAudioBackendStatus().backend).toBe('scriptprocessor-fallback');
    expect(fallbackEngine.getAudioBackendStatus().deviceSampleRate).toBe(44100);
    expect(fallbackEngine.getAudioBackendStatus().projectSampleRate).toBe(48000);
    fallbackEngine.dispose();

    // Direct WorkletProcessorCore execution at 44.1 kHz (~0.52s so capstan finishes ramp)
    const core44 = new WorkletProcessorCore(44100, () => {}, undefined, 'teac-144');
    core44.handleMessage({ type: 'play' });
    const outL = new Float32Array(256);
    const outR = new Float32Array(256);
    const inZero = new Float32Array(256);
    for (let i = 0; i < 90; i++) {
      expect(core44.process([inZero, inZero, inZero, inZero], outL, outR, 256)).toBe(true);
    }
    expect(core44.getTransport().getSnapshot().linearVelocityMetersPerSec).toBeCloseTo(0.09525, 3);
  }, 30000);

  it('7. Prueba comparativa TASCAM 244 vs TEAC 144 (diferencias audibles reales) y regresion cero del 244', () => {
    const len144 = getCassettePhysicalLengthMetersForFormat('C-60', TEAC_144_CASSETTE_FORMAT);
    const len244 = getCassettePhysicalLengthMetersForFormat('C-60', TASCAM_244_HARDWARE_CONFIG.cassette.defaultFormatSpec);

    const rmsRange = (buf: Float32Array, start: number, end: number) => {
      let acc = 0;
      for (let i = start; i < end; i++) acc += buf[i] * buf[i];
      return Math.sqrt(acc / Math.max(1, end - start));
    };

    const totalSamples = 24000;

    // 7a. Pure 9.5 kHz HF tape+head bandwidth comparison (TEAC 144 vs TASCAM 244 at 3-3/4 ips)
    const runHfTrack = (is144: boolean) => {
      const cfg = is144 ? TEAC_144_HARDWARE_CONFIG : TASCAM_244_HARDWARE_CONFIG;
      const len = is144 ? len144 : len244;
      const tp = new SparseTapeMedium(len, cfg.tapeSpeed.nominalSpeedMetersPerSec, PROJECT_SAMPLE_RATE);
      for (let i = 0; i < totalSamples; i++) {
        tp.writeSample(0, i, 0.05 * Math.sin((2 * Math.PI * 9500 * i) / PROJECT_SAMPLE_RATE));
      }
      const tr = new TransportEngine(len, cfg.transport, cfg.cassette.defaultFormatSpec, {
        hasZeroReturn: cfg.controls.hasZeroReturn,
      });
      const kr = new Tascam244DspKernel(PROJECT_SAMPLE_RATE, tp, tr, cfg);
      kr.setDbxEnabled(false);
      kr.setChannelState(0, makeChannel(1, { inputSelect: 'tape', fader: 0.75 }), true);
      tr.pressPlay();
      return renderKernelOffline({ kernel: kr, totalSamples, blockSize: 256 });
    };

    const hfOut144 = runHfTrack(true);
    const hfOut244 = runHfTrack(false);
    const hfRms144 = rmsRange(hfOut144.left, 16000, totalSamples);
    const hfRms244 = rmsRange(hfOut244.left, 16000, totalSamples);
    expect(hfRms144).toBeGreaterThan(0.01);
    expect(hfRms244).toBeGreaterThan(hfRms144);

    // 7b. Comparative EQ + DBX + speed behavior at 500 Hz (Baxandall LOW shelf vs 244 Parametric mid + DBX)
    const tape144 = new SparseTapeMedium(len144, TEAC_144_HARDWARE_CONFIG.tapeSpeed.nominalSpeedMetersPerSec, PROJECT_SAMPLE_RATE);
    const tape244 = new SparseTapeMedium(len244, TASCAM_244_HARDWARE_CONFIG.tapeSpeed.nominalSpeedMetersPerSec, PROJECT_SAMPLE_RATE);
    for (let i = 0; i < totalSamples; i++) {
      const sig = 0.06 * Math.sin((2 * Math.PI * 500 * i) / PROJECT_SAMPLE_RATE);
      tape144.writeSample(0, i, sig);
      tape244.writeSample(0, i, sig);
    }

    const tr144 = new TransportEngine(len144, TEAC_144_HARDWARE_CONFIG.transport, TEAC_144_CASSETTE_FORMAT, {
      hasZeroReturn: false,
    });
    const tr244 = new TransportEngine(
      len244,
      TASCAM_244_HARDWARE_CONFIG.transport,
      TASCAM_244_HARDWARE_CONFIG.cassette.defaultFormatSpec,
      { hasZeroReturn: true }
    );

    const k144 = new Tascam244DspKernel(PROJECT_SAMPLE_RATE, tape144, tr144, TEAC_144_HARDWARE_CONFIG);
    const k244 = new Tascam244DspKernel(PROJECT_SAMPLE_RATE, tape244, tr244, TASCAM_244_HARDWARE_CONFIG);

    k144.setChannelState(
      0,
      makeChannel(1, {
        inputSelect: 'tape',
        eqLowMidGainDb: 8,
        eqMidHighGainDb: 0,
        fader: 0.75,
      }),
      true
    );
    k244.setChannelState(
      0,
      makeChannel(1, {
        inputSelect: 'tape',
        eqLowMidFreqHz: 500,
        eqLowMidGainDb: 8,
        eqMidHighFreqHz: 3000,
        eqMidHighGainDb: 0,
        fader: 0.75,
      }),
      true
    );

    tr144.pressPlay();
    tr244.pressPlay();

    const res144 = renderKernelOffline({ kernel: k144, totalSamples, blockSize: 256 });
    const res244 = renderKernelOffline({ kernel: k244, totalSamples, blockSize: 256 });

    let maxCrossDiff = 0;
    for (let i = 0; i < totalSamples; i++) {
      maxCrossDiff = Math.max(maxCrossDiff, Math.abs(res144.left[i] - res244.left[i]));
    }
    expect(maxCrossDiff).toBeGreaterThan(0.05);

    // Explicit TASCAM 244 Zero-Regression Check (omitted hardwareConfig === explicit TASCAM_244_HARDWARE_CONFIG -> maxDiff === 0)
    const setup244 = (explicitConfig: boolean) => {
      const tp = new SparseTapeMedium(len244, TASCAM_244_HARDWARE_CONFIG.tapeSpeed.nominalSpeedMetersPerSec, PROJECT_SAMPLE_RATE);
      for (let i = 0; i < totalSamples; i++) {
        tp.writeSample(0, i, 0.08 * Math.sin((2 * Math.PI * 315 * i) / PROJECT_SAMPLE_RATE));
      }
      const tr = explicitConfig
        ? new TransportEngine(
            len244,
            TASCAM_244_HARDWARE_CONFIG.transport,
            TASCAM_244_HARDWARE_CONFIG.cassette.defaultFormatSpec,
            { hasZeroReturn: true }
          )
        : new TransportEngine(len244);
      const kr = explicitConfig
        ? new Tascam244DspKernel(PROJECT_SAMPLE_RATE, tp, tr, TASCAM_244_HARDWARE_CONFIG)
        : new Tascam244DspKernel(PROJECT_SAMPLE_RATE, tp, tr);
      kr.setUniversalRoutingConfig(createDefaultUniversalRoutingConfig(TASCAM_244_CAPABILITIES), true);
      kr.setDbxEnabled(true);
      kr.setChannelState(
        0,
        makeChannel(1, {
          inputSelect: 'tape',
          eqLowMidFreqHz: 250,
          eqLowMidGainDb: 4,
          eqMidHighFreqHz: 4000,
          eqMidHighGainDb: -3,
          fader: 0.75,
        }),
        true
      );
      expect(kr.channels[0].eq).toBeInstanceOf(ParametricEq244);
      tr.pressPlay();
      return renderKernelOffline({ kernel: kr, totalSamples, blockSize: 256 });
    };

    const base244 = setup244(false);
    const inj244 = setup244(true);
    let regressionDiff = 0;
    for (let i = 0; i < totalSamples; i++) {
      regressionDiff = Math.max(
        regressionDiff,
        Math.abs(base244.left[i] - inj244.left[i]),
        Math.abs(base244.right[i] - inj244.right[i])
      );
    }
    expect(regressionDiff).toBe(0);
  });
});
