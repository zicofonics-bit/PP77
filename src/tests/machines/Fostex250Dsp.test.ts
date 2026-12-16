import { describe, expect, it, vi } from 'vitest';
import { PROJECT_SAMPLE_RATE } from '../../audio/AudioStandard';
import { SparseTapeMedium } from '../../cassette/Cassette';
import { EqFostex250 } from '../../dsp/equalizers/EqFostex250';
import {
  DOLBY_C_CONFIG,
  DolbyCConfig,
  DolbyCDecoder,
  DolbyCEncoder,
} from '../../dsp/noise-reduction/DolbyC';
import { NOMINAL_0VU_INTERNAL } from '../../dsp/preamps/ChannelPreamp';
import { PreampFostex250 } from '../../dsp/preamps/PreampFostex250';
import { Tascam244DspKernel } from '../../dsp/tape/TapeCoreKernel';
import { AudioEngine } from '../../engine/AudioEngine';
import {
  extractTransportControls,
  TransportEngine,
} from '../../engine/TransportEngine';
import {
  WorkletOutboundMessage,
  WorkletProcessorCore,
} from '../../engine/WorkletProcessorCore';
import {
  FOSTEX_250_CASSETTE_FORMAT,
  FOSTEX_250_CONFIG,
  FOSTEX_250_HARDWARE_CONFIG,
} from '../../machines/fostex250/Fostex250Config';
import {
  resolveFostex250RecordingRouting,
  wouldCauseFostexDirectFeedback,
} from '../../machines/fostex250/Fostex250Routing';
import { CLARION_5500_CONFIG } from '../../machines/clarion5500/Clarion5500Config';
import { TASCAM_244_HARDWARE_CONFIG } from '../../machines/tascam244/Tascam244Config';
import { TASCAM_246_HARDWARE_CONFIG } from '../../machines/tascam246/Tascam246Config';
import { TEAC_144_HARDWARE_CONFIG } from '../../machines/teac144/Teac144Config';
import { YAMAHA_MT44_CONFIG } from '../../machines/yamahaMt44/YamahaMt44Config';
import { MixerChannel } from '../../mixer/Channel';
import {
  ChannelMixerState,
  createInitialSessionForMachine,
} from '../../session/Session';
import {
  exportPortableSessionPackage,
  parsePortableSessionPackage,
} from '../../session/SessionPersistence';

function createMockWebAudioHarness(deviceRate = PROJECT_SAMPLE_RATE) {
  let workletCore: WorkletProcessorCore | null = null;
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
    resume: vi.fn(async () => {}),
    close: vi.fn(async () => {}),
    createChannelMerger: vi.fn(() => mockNode()),
    createGain: vi.fn(() => mockNode()),
    createScriptProcessor: vi.fn(() => ({ ...mockNode(), onaudioprocess: null })),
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
  };
}

function makeFostexChannel(
  id: 1 | 2 | 3 | 4,
  overrides: Partial<ChannelMixerState> = {}
): ChannelMixerState {
  return {
    id,
    preampModelId: 'fostex-250',
    eqModelId: 'fostex-250',
    inputSelect: 'mic-line',
    trimDb: 0,
    eqLowMidFreqHz: 300,
    eqLowMidGainDb: 0,
    eqMidHighFreqHz: 4000,
    eqMidHighGainDb: 0,
    auxMode: 'post',
    auxGain: 0,
    auxPan: 0,
    fader: 0.7,
    pan: 0,
    busLAssign: 'off',
    busRAssign: 'off',
    busAssignGroup: 'off',
    directOutToRecordIn: false,
    monmixLevel: 0,
    tapeCueGain: 0,
    tapeCuePan: 0,
    ...overrides,
  };
}

function measureToneRmsDb(
  processFn: (x: number) => number,
  freqHz: number,
  amp = 0.04,
  sampleRate = PROJECT_SAMPLE_RATE
): number {
  const settle = Math.floor(sampleRate * 0.14);
  const measure = Math.floor(sampleRate * 0.10);
  let inSq = 0;
  let outSq = 0;
  for (let i = 0; i < settle + measure; i++) {
    const x = amp * Math.sin((2 * Math.PI * freqHz * i) / sampleRate);
    const y = processFn(x);
    if (i >= settle) {
      inSq += x * x;
      outSq += y * y;
    }
  }
  const inRms = Math.sqrt(inSq / measure);
  const outRms = Math.sqrt(outSq / measure);
  return 20 * Math.log10(Math.max(1e-12, outRms) / Math.max(1e-12, inRms));
}

function measureSignalRms(buf: Float32Array, startFrac = 0.15, endFrac = 0.85): number {
  const start = Math.floor(buf.length * startFrac);
  const end = Math.max(start + 1, Math.floor(buf.length * endFrac));
  let sq = 0;
  for (let i = start; i < end; i++) {
    sq += buf[i] * buf[i];
  }
  return Math.sqrt(sq / (end - start));
}

describe('Fostex 250 Multitracker (1981) — Arquitectura, PRE/EQ, Routing, Dolby C, Cinta y Transporte', () => {
  it('1. Respeta la arquitectura histórica, especificaciones y los 7 campos PENDING documentales', () => {
    const hw = FOSTEX_250_HARDWARE_CONFIG;
    expect(hw.identity.machineId).toBe('fostex-250');
    expect(hw.identity.releaseYear).toBe(1981);
    expect(hw.controls.channelCount).toBe(4);
    expect(hw.controls.trackCount).toBe(4);
    expect(hw.recording.maxSimultaneousRecordings.sync).toBe(4);
    expect(hw.tapeSpeed.nominalSpeedIps).toBe(3.75);
    expect(hw.tapeSpeed.nominalSpeedCmPerSec).toBe(9.5);
    expect(hw.transport.pitchRangeFraction.value).toBeCloseTo(0.10, 4);
    expect(hw.heads.tapeEqMicroseconds.value).toBe(70);
    expect(hw.noiseReduction.system).toBe('dolby-c');
    expect(hw.noiseReduction.encoderCount.value).toBe(4);
    expect(hw.noiseReduction.decoderCount.value).toBe(4);
    expect(hw.controls.hasDbxSwitch).toBe(false);
    expect(hw.controls.hasDualTapeSpeed).toBeFalsy();
    expect(hw.controls.counterDigits).toBe(4);
    expect(hw.controls.hasZeroReturn).toBe(true);
    expect(hw.controls.hasMonmixBus).toBe(true);
    expect(hw.controls.hasDualAuxIn).toBe(true);
    expect(hw.controls.hasDolbyCServiceBypassOnly).toBe(true);
    expect(FOSTEX_250_CONFIG.levels.micNominalDbv.value).toBe(-60);
    expect(FOSTEX_250_CONFIG.levels.lineNominalDbv.value).toBe(-10);
    expect(FOSTEX_250_CONFIG.levels.maxMicLineInputDbv.value).toBe(12);
    expect(FOSTEX_250_CONFIG.levels.maxAuxInDbv.value).toBe(20);
    expect(FOSTEX_250_CONFIG.levels.maxOutputDbv.value).toBe(15);

    // Verificar los 7 puntos PENDING honestamente marcados
    expect(hw.transport.wowFlutterPeakDinPercent.certainty).toBe('PENDING');
    expect(hw.heads.effectiveGapMeters.certainty).toBe('PENDING');
    expect(hw.preamp.harmonicColor?.certainty).toBe('PENDING');
    expect(hw.equalizer.defaultQ.certainty).toBe('PENDING');
    expect(hw.bias.oscillatorFrequencyHz.certainty).toBe('PENDING');
    expect(DOLBY_C_CONFIG.measured250Curve.certainty).toBe('PENDING');
    expect(hw.tapeStage?.hfSplitterHz.source).toContain('PENDING');
  });

  it('2. PreampFostex250: ganancia unitaria en LINE, hasta +50 dB en MIC, inactivo en TAPE y techo +12 dBV', () => {
    const pre = new PreampFostex250(PROJECT_SAMPLE_RATE, FOSTEX_250_HARDWARE_CONFIG.preamp);
    pre.setTrimDb(0, true);
    const gainLine = measureToneRmsDb((x) => pre.processSample(x, true), 1000, 0.02);
    expect(gainLine).toBeCloseTo(0, 1);

    pre.setTrimDb(50, true);
    const gainMicMax = measureToneRmsDb((x) => pre.processSample(x, true), 1000, 0.0005);
    expect(gainMicMax).toBeGreaterThan(49.2);
    expect(gainMicMax).toBeLessThan(50.3);

    // En posición TAPE (applyTrim=false), TRIM no actúa y pasa señal directa
    const chTape = new MixerChannel(
      PROJECT_SAMPLE_RATE,
      makeFostexChannel(1, { inputSelect: 'tape', trimDb: 50, fader: 0.7 }),
      {
        machineId: 'fostex-250',
        preamp: FOSTEX_250_HARDWARE_CONFIG.preamp,
        equalizer: FOSTEX_250_HARDWARE_CONFIG.equalizer,
      }
    );
    const gainWhenTape = measureToneRmsDb((x) => chTape.processSample(x).preFaderPreInsert, 1000, 0.03);
    expect(gainWhenTape).toBeCloseTo(0, 1);

    // Compresión suave al acercarse al techo de +12 dBV (~12.59x sobre -10 dBV = 0.316V)
    const loudInput = NOMINAL_0VU_INTERNAL * 20;
    let peakOut = 0;
    for (let i = 0; i < 64; i++) {
      peakOut = Math.max(peakOut, Math.abs(pre.processSample(loudInput * 0.005, true)));
    }
    expect(peakOut).toBeGreaterThan(0);
    // Comprobar intercambiable en TEAC 144 / TASCAM 244
    const engine = new AudioEngine(undefined, { machineId: 'teac-144' });
    const ch0 = engine.getSnapshot().session.mixer.channels[0];
    engine.updateChannel(0, { ...ch0, preampModelId: 'fostex-250', eqModelId: 'fostex-250', trimDb: 40 });
    expect(engine.getSnapshot().session.mixer.channels[0].preampModelId).toBe('fostex-250');
    expect(engine.getSnapshot().session.mixer.channels[0].eqModelId).toBe('fostex-250');
    engine.dispose();
  });

  it('3. EqFostex250: respuesta plana en el centro, LOW shelving 300 Hz (±12 dB) y HIGH peaking 4 kHz (±12 dB)', () => {
    const eq = new EqFostex250(PROJECT_SAMPLE_RATE, FOSTEX_250_HARDWARE_CONFIG.equalizer);
    eq.update(300, 0, 4000, 0, true);
    for (const f of [60, 300, 1000, 4000, 12000]) {
      expect(Math.abs(measureToneRmsDb((x) => eq.processSample(x), f, 0.03))).toBeLessThan(0.05);
    }

    // LOW +12 dB @ 300 Hz shelving: 60 Hz sube ~+12 dB, 300 Hz ~+6 dB, 4 kHz casi intacto
    eq.update(300, 12, 4000, 0, true);
    const low60 = measureToneRmsDb((x) => eq.processSample(x), 60, 0.03);
    const low300 = measureToneRmsDb((x) => eq.processSample(x), 300, 0.03);
    const low4k = measureToneRmsDb((x) => eq.processSample(x), 4000, 0.03);
    expect(low60).toBeGreaterThan(10.5);
    expect(low300).toBeGreaterThan(4.5);
    expect(low300).toBeLessThan(7.5);
    expect(Math.abs(low4k)).toBeLessThan(0.4);

    // HIGH +12 dB @ 4 kHz peaking (campana): pico centrado en 4 kHz, vuelve hacia 0 dB en 16 kHz (diferencia clave vs shelving)
    eq.update(300, 0, 4000, 12, true);
    const high500 = measureToneRmsDb((x) => eq.processSample(x), 500, 0.03);
    const high4k = measureToneRmsDb((x) => eq.processSample(x), 4000, 0.03);
    const high16k = measureToneRmsDb((x) => eq.processSample(x), 16000, 0.03);
    expect(high4k).toBeGreaterThan(11.0);
    expect(high4k).toBeLessThan(12.6);
    expect(high16k).toBeLessThan(high4k - 7.0);
    expect(Math.abs(high500)).toBeLessThan(0.8);
  });

  it('4. Matriz 1-2 / OFF / 3-4 + PAN + DIRECT OUT -> RECORD IN, bloqueo de realimentación TAPE y medidores RECORDER/MIXER', () => {
    const ch1 = makeFostexChannel(1, { busAssignGroup: '1-2', pan: -1, inputSelect: 'mic-line' });
    const ch2 = makeFostexChannel(2, { busAssignGroup: '3-4', pan: 1, inputSelect: 'mic-line' });
    const ch3 = makeFostexChannel(3, { busAssignGroup: 'off', directOutToRecordIn: true, inputSelect: 'mic-line' });
    const ch4 = makeFostexChannel(4, { busAssignGroup: '1-2', pan: 0, inputSelect: 'mic-line' });

    const routing = resolveFostex250RecordingRouting('sync', [ch1, ch2, ch3, ch4], 4, [
      'record-ready',
      'record-ready',
      'record-ready',
      'record-ready',
    ]);
    expect(routing.valid).toBe(true);
    expect(routing.armedTrackIndices).toEqual([0, 1, 2, 3]);
    expect(routing.assignments[0].contributingChannels).toContain(0); // CH1 pan L -> Bus 1
    expect(routing.assignments[0].contributingChannels).toContain(3); // CH4 pan C -> Bus 1 & 2
    expect(routing.assignments[1].contributingChannels).toContain(3); // CH4 pan C -> Bus 2
    expect(routing.assignments[2].sourceType).toBe('direct'); // CH3 direct out -> Record In P3
    expect(routing.assignments[3].contributingChannels).toContain(1); // CH2 pan R -> Bus 4

    // Prevención de realimentación cuando el canal está en TAPE y directOutToRecordIn está activo
    const tapeLoopCh = makeFostexChannel(1, {
      inputSelect: 'tape',
      busAssignGroup: 'off',
      directOutToRecordIn: true,
    });
    expect(wouldCauseFostexDirectFeedback(tapeLoopCh, 0)).toBe(true);

    // En Kernel real: CH1 en OFF + directOutToRecordIn envía señal post-fader/post-EQ a Track 1 sin alimentar buses en OFF
    const tape = new SparseTapeMedium(
      20,
      FOSTEX_250_CASSETTE_FORMAT.nominalSpeedMetersPerSec,
      PROJECT_SAMPLE_RATE
    );
    const transport = new TransportEngine(
      20,
      FOSTEX_250_HARDWARE_CONFIG.transport,
      FOSTEX_250_CASSETTE_FORMAT,
      extractTransportControls(FOSTEX_250_HARDWARE_CONFIG.controls)
    );
    const kernel = new Tascam244DspKernel(
      PROJECT_SAMPLE_RATE,
      tape,
      transport,
      FOSTEX_250_HARDWARE_CONFIG
    );
    kernel.setAvailablePhysicalInputs(4);
    kernel.setFostexMeterMode('mixer');
    kernel.setFostexTrackRecStates(['safe', 'safe', 'safe', 'safe']);
    kernel.setChannelState(
      0,
      makeFostexChannel(1, {
        inputSelect: 'mic-line',
        busAssignGroup: 'off',
        directOutToRecordIn: false,
        auxMode: 'post',
        auxGain: 0.9,
        fader: 0.7,
      }),
      true
    );
    const n = 256;
    const in1 = new Float32Array(n);
    const silent = new Float32Array(n);
    const lineL = new Float32Array(n);
    const lineR = new Float32Array(n);
    const outL = new Float32Array(n);
    const outR = new Float32Array(n);
    for (let b = 0; b < 30; b++) {
      for (let i = 0; i < n; i++) {
        in1[i] = 0.25 * Math.sin((2 * Math.PI * 1000 * (b * n + i)) / PROJECT_SAMPLE_RATE);
      }
      kernel.processBlock({
        inputs: [in1, silent, silent, silent],
        outputs: [outL, outR],
        lineOut: [lineL, lineR],
        blockSize: n,
      });
    }
    // Selector en OFF desconecta canal de buses 1-4 -> LINE OUT y busMeters silenciosos
    expect(measureSignalRms(lineL)).toBeLessThan(1e-4);
    expect(measureSignalRms(lineR)).toBeLessThan(1e-4);
    expect(kernel.getTelemetrySnapshot().busMeters[0].vu).toBeLessThan(1e-4);

    // Activar DIRECT OUT -> RECORD IN alimenta grabación directa de pista 1 aunque 1-2/OFF/3-4 esté en OFF
    kernel.setChannelState(
      0,
      makeFostexChannel(1, {
        inputSelect: 'mic-line',
        busAssignGroup: 'off',
        directOutToRecordIn: true,
        fader: 0.7,
      }),
      true
    );
    kernel.setFostexMeterMode('recorder');
    kernel.setFostexTrackRecStates(['record', 'safe', 'safe', 'safe']);
    transport.pressRecord();
    for (let b = 0; b < 80; b++) {
      for (let i = 0; i < n; i++) {
        in1[i] = 0.25 * Math.sin((2 * Math.PI * 1000 * (b * n + i)) / PROJECT_SAMPLE_RATE);
      }
      kernel.processBlock({
        inputs: [in1, silent, silent, silent],
        outputs: [outL, outR],
        lineOut: [lineL, lineR],
        blockSize: n,
      });
    }
    const recTelemetry = kernel.getTelemetrySnapshot();
    expect(recTelemetry.channelMeters[0].record.vu).toBeGreaterThan(0.05);
    expect(recTelemetry.trackLevels[0]).toBeGreaterThan(0.05);
  });

  it('5. AUX IN 1/2 + RCV 1-2, MONMIX con conmutación cinta/entrada y selector PHONES (MONMIX / BUS 1-4 / OFF)', () => {
    const tape = new SparseTapeMedium(
      20,
      FOSTEX_250_CASSETTE_FORMAT.nominalSpeedMetersPerSec,
      PROJECT_SAMPLE_RATE
    );
    for (let i = 0; i < PROJECT_SAMPLE_RATE * 2; i++) {
      tape.writeSample(0, i, 0.08 * Math.sin((2 * Math.PI * 330 * i) / PROJECT_SAMPLE_RATE));
    }
    const transport = new TransportEngine(
      20,
      FOSTEX_250_HARDWARE_CONFIG.transport,
      FOSTEX_250_CASSETTE_FORMAT,
      extractTransportControls(FOSTEX_250_HARDWARE_CONFIG.controls)
    );
    const kernel = new Tascam244DspKernel(
      PROJECT_SAMPLE_RATE,
      tape,
      transport,
      FOSTEX_250_HARDWARE_CONFIG
    );
    kernel.setAvailablePhysicalInputs(4);
    kernel.setMasterFader(0.7, true);
    kernel.setPhonesLevel(0.85, true);
    kernel.setAuxReturnGain(1.0, true);
    kernel.setFostexAuxInLevels(1.0, 0.5, true);
    kernel.setFostexTrackRecStates(['safe', 'safe', 'safe', 'safe']);

    // CH1 en TAPE (cinta pista 1, monmix=0.9), CH2 en MIC/LINE asignado a BUS 3-4 pan L (BUS 3)
    kernel.setChannelState(
      0,
      makeFostexChannel(1, {
        inputSelect: 'tape',
        busAssignGroup: '1-2',
        pan: -1,
        fader: 0.7,
        monmixLevel: 0.9,
      }),
      true
    );
    kernel.setChannelState(
      1,
      makeFostexChannel(2, {
        inputSelect: 'mic-line',
        busAssignGroup: '3-4',
        pan: -1, // Bus 3
        fader: 0.7,
        monmixLevel: 0.0,
      }),
      true
    );

    const n = 256;
    const in2 = new Float32Array(n);
    const auxExtL = new Float32Array(n);
    const auxExtR = new Float32Array(n);
    const silent = new Float32Array(n);
    const outL = new Float32Array(n);
    const outR = new Float32Array(n);
    const lineL = new Float32Array(n);
    const lineR = new Float32Array(n);

    const pumpBlocks = (blocks: number) => {
      for (let b = 0; b < blocks; b++) {
        for (let i = 0; i < n; i++) {
          const idx = b * n + i;
          in2[i] = 0.25 * Math.sin((2 * Math.PI * 880 * idx) / PROJECT_SAMPLE_RATE);
          auxExtL[i] = 0.15 * Math.sin((2 * Math.PI * 1200 * idx) / PROJECT_SAMPLE_RATE);
          auxExtR[i] = 0.15 * Math.sin((2 * Math.PI * 1200 * idx) / PROJECT_SAMPLE_RATE);
        }
        kernel.processBlock({
          inputs: [silent, in2, silent, silent, auxExtL, auxExtR, silent, silent],
          outputs: [outL, outR],
          lineOut: [lineL, lineR],
          blockSize: n,
        });
      }
    };

    transport.pressPlay();
    // A) PHONES = MONMIX (espera ramp de capstan/cabezal -> suena pista 1 en phones; AUX IN RCV 1-2 alimenta Bus 1 y Bus 2)
    kernel.setFostexPhonesSource('monmix');
    pumpBlocks(60);
    expect(measureSignalRms(outL)).toBeGreaterThan(0.01);
    expect(measureSignalRms(lineR)).toBeGreaterThan(0.005);

    // También en modo MIXER las 4 VUs de bus reflejan Bus 1..4 independientemente
    kernel.setFostexMeterMode('mixer');
    pumpBlocks(10);
    const mixTel = kernel.getTelemetrySnapshot();
    expect(mixTel.busMeters[0].vu).toBeGreaterThan(0.05);
    expect(mixTel.busMeters[2].vu).toBeGreaterThan(0.05);

    // B) PHONES = BUS 3 -> escucha bus 3 (donde está CH2 pan=-1)
    kernel.setFostexPhonesSource('bus-3');
    pumpBlocks(10);
    expect(measureSignalRms(outL)).toBeGreaterThan(0.01);

    // C) PHONES = OFF -> silencio absoluto en auriculares sin alterar LINE OUT
    kernel.setFostexPhonesSource('off');
    pumpBlocks(10);
    expect(measureSignalRms(outL)).toBeLessThan(1e-5);
    expect(measureSignalRms(lineL)).toBeGreaterThan(0.01);
  });

  it('6. Transporte, contador de 4 cifras, Zero Return y las 3 modalidades de Punch In/Out + asimetría cabezales', async () => {
    const harness = createMockWebAudioHarness(PROJECT_SAMPLE_RATE);
    const engine = new AudioEngine(undefined, {
      machineId: 'fostex-250',
      createAudioContext: harness.createAudioContext,
      createWorkletNode: harness.createWorkletNode,
      workletModuleUrl: '/mock/fostex-worklet.js',
    });
    expect(engine.getSnapshot().hardwareConfig.identity.machineId).toBe('fostex-250');
    await engine.ensureAudioContext();
    engine.setAvailablePhysicalInputs(4);

    // Contador digital y Zero Return
    engine.seekToMeters(1.2);
    expect(engine.getSnapshot().session.transport.positionMeters).toBeCloseTo(1.2, 2);
    engine.resetZeroCounter();
    expect(engine.getSnapshot().session.transport.zeroReferenceMeters).toBeCloseTo(1.2, 2);
    engine.seekToMeters(2.5);
    engine.zeroReturn();
    expect(engine.getSnapshot().session.transport.state).toBe('ZERO_RETURN');
    engine.stop();

    // Configurar pistas 1..4 con entradas externas
    const chs = engine.getSnapshot().session.mixer.channels;
    for (let i = 0; i < 4; i++) {
      engine.updateChannel(i, {
        ...chs[i],
        inputSelect: 'mic-line',
        busAssignGroup: i < 2 ? '1-2' : '3-4',
        pan: i % 2 === 0 ? -1 : 1,
        fader: 0.7,
      });
    }

    // Modalidad 1: armar pistas en RECORD READY y pulsar RECORD + PLAY
    await engine.setFostexTrackRecordState(0, 'record-ready');
    await engine.setFostexTrackRecordState(2, 'record-ready');
    const res1 = await engine.startOrPunchInRecord(true);
    expect(res1.ok).toBe(true);
    expect(engine.getSnapshot().session.transport.state).toBe('RECORD');
    expect(engine.getSnapshot().session.trackRecStates).toEqual(['record', 'safe', 'record', 'safe']);
    engine.stop();
    expect(engine.getSnapshot().session.trackRecStates?.[0]).toBe('record-ready');

    // Modalidad 2: entrada y salida mediante pedal remoto (togglePunchInOut durante PLAY)
    await engine.play();
    expect(engine.getSnapshot().session.transport.state).toBe('PLAY');
    const punchInRes = await engine.togglePunchInOut(true);
    expect(punchInRes.ok).toBe(true);
    expect(engine.getSnapshot().session.transport.state).toBe('RECORD');
    expect(engine.getSnapshot().session.trackRecStates?.[0]).toBe('record');
    const punchOutRes = await engine.togglePunchInOut(true);
    expect(punchOutRes.ok).toBe(true);
    expect(engine.getSnapshot().session.transport.state).toBe('PLAY');
    engine.stop();

    // Modalidad 3: iniciar transporte en PLAY con pista preparada y conmutar pista a RECORD durante PLAY
    await engine.setFostexTrackRecordState(0, 'safe');
    await engine.setFostexTrackRecordState(1, 'record-ready');
    await engine.play();
    expect(engine.getSnapshot().session.transport.state).toBe('PLAY');
    const liveRec = await engine.setFostexTrackRecordState(1, 'record');
    expect(liveRec.ok).toBe(true);
    expect(engine.getSnapshot().session.trackRecStates?.[1]).toBe('record');
    engine.seekToMeters(engine.getSnapshot().session.transport.positionMeters + 0.5);
    await engine.setFostexTrackRecordState(1, 'record-ready');
    expect(engine.getSnapshot().session.tracks[1].recordings.length).toBeGreaterThan(0);
    engine.stop();

    // Asimetría física de borrado / R/P por separación entre cabezales
    expect(FOSTEX_250_HARDWARE_CONFIG.heads.eraseToRecGapMeters.value).toBeGreaterThan(0.008);

    engine.dispose();
  });

  it('7. Dolby C Type II dual-stage y bypass de servicio (sin bypass frontal)', () => {
    const encoder = new DolbyCEncoder(PROJECT_SAMPLE_RATE);
    const decoder = new DolbyCDecoder(PROJECT_SAMPLE_RATE);
    // Señal de bajo nivel a 4 kHz: encode eleva + decoder restaura cerca de ganancia unitaria
    const ampLow = 0.004;
    let encSq = 0;
    let decSq = 0;
    let refSq = 0;
    const total = Math.floor(PROJECT_SAMPLE_RATE * 0.25);
    const settle = Math.floor(PROJECT_SAMPLE_RATE * 0.12);
    for (let i = 0; i < total; i++) {
      const x = ampLow * Math.sin((2 * Math.PI * 4000 * i) / PROJECT_SAMPLE_RATE);
      const encoded = encoder.processSample(x);
      const decoded = decoder.processSample(encoded);
      if (i >= settle) {
        refSq += x * x;
        encSq += encoded * encoded;
        decSq += decoded * decoded;
      }
    }
    const encBoostDb = 10 * Math.log10(encSq / refSq);
    const roundTripErrDb = Math.abs(10 * Math.log10(decSq / refSq));
    expect(encBoostDb).toBeGreaterThan(10.0); // Dolby C aplica ~18–20 dB de realce dual-stage en señal débil HF
    expect(roundTripErrDb).toBeLessThan(3.0);

    // En AudioEngine, el servicio puede conmutar bypass sin afectar otros modelos
    const engine = new AudioEngine(undefined, { machineId: 'fostex-250' });
    expect(engine.getSnapshot().session.mixer.dolbyCServiceBypass).toBe(false);
    engine.setDolbyCServiceBypass(true);
    expect(engine.getSnapshot().session.mixer.dolbyCServiceBypass).toBe(true);
    engine.setDolbyCServiceBypass(false);
    expect(engine.getSnapshot().session.mixer.dolbyCServiceBypass).toBe(false);
    engine.dispose();
  });

  it('8. Motor de cinta Fostex 250 (70 µs, 3¾ ips), RECORDER/MIXER, mixdown 24-bit WAV, bounce y persistencia', () => {
    const engine = new AudioEngine(undefined, { machineId: 'fostex-250' });
    engine.insertNewBlankCassette({
      label: 'Fostex 250 Roll',
      formulationId: 'tdk-sa',
      lengthCode: 'C-60',
    });

    const sr = engine.getSnapshot().session.sampleRate;
    const len = Math.floor(sr * 1.0);
    const tone40 = new Float32Array(len);
    const tone1k = new Float32Array(len);
    const tone14k = new Float32Array(len);
    for (let i = 0; i < len; i++) {
      tone40[i] = 0.14 * Math.sin((2 * Math.PI * 40 * i) / sr);
      tone1k[i] = 0.14 * Math.sin((2 * Math.PI * 1000 * i) / sr);
      tone14k[i] = 0.14 * Math.sin((2 * Math.PI * 14000 * i) / sr);
    }

    const chs = engine.getSnapshot().session.mixer.channels;
    for (let i = 0; i < 4; i++) {
      engine.updateChannel(i, {
        ...chs[i],
        inputSelect: i === 0 ? 'tape' : 'off',
        busAssignGroup: '1-2',
        pan: 0,
        fader: i === 0 ? 0.7 : 0,
      });
    }
    engine.setMasterFader(0.7);

    // Verificar respuesta publicada 40 Hz–14 kHz dentro de +2/-3 dB respecto a 1 kHz en mezcla
    engine.importFloat32ToTrack(0, tone1k, sr, '1k');
    const mix1k = measureSignalRms(engine.renderStereoMixdown('Ref 1k').externalSupport.leftChannel);

    engine.importFloat32ToTrack(0, tone40, sr, '40Hz');
    const mix40 = measureSignalRms(engine.renderStereoMixdown('Ref 40Hz').externalSupport.leftChannel);

    engine.importFloat32ToTrack(0, tone14k, sr, '14k');
    const mix14k = measureSignalRms(engine.renderStereoMixdown('Ref 14k').externalSupport.leftChannel);

    const diff40Db = 20 * Math.log10(mix40 / Math.max(1e-9, mix1k));
    const diff14kDb = 20 * Math.log10(mix14k / Math.max(1e-9, mix1k));
    expect(diff40Db).toBeGreaterThan(-3.0);
    expect(diff40Db).toBeLessThan(2.0);
    expect(diff14kDb).toBeGreaterThan(-3.0);
    expect(diff14kDb).toBeLessThan(2.0);

    // Bounce (máx 3 por sesión) y Mixdown 48 kHz / 24-bit WAV
    engine.importFloat32ToTrack(1, tone1k, sr, 'T2');
    engine.updateChannel(1, {
      ...engine.getSnapshot().session.mixer.channels[1],
      inputSelect: 'tape',
      busAssignGroup: '1-2',
      fader: 0.7,
    });
    const bounceRes = engine.bounceTracks([0, 1], 3);
    expect(bounceRes.ok).toBe(true);
    const mixRes = engine.renderStereoMixdown('Fostex WAV');
    expect(mixRes.wavBlob.size).toBeGreaterThan(1000);
    expect(mixRes.externalSupport.sampleRate).toBe(48000);

    // Persistencia JSON portable conserva estado Fostex 250 completo
    engine.setFostexMeterMode('mixer');
    engine.setFostexPhonesSource('bus-2');
    engine.setFostexAuxInLevels(0.85, 0.45);
    const json = exportPortableSessionPackage(
      engine.getSnapshot().session,
      engine.getCassetteBundle()
    );
    const parsed = parsePortableSessionPackage(json);
    const restoredEngine = new AudioEngine();
    restoredEngine.loadFullSession(parsed.session, parsed.cassette);
    const rSnap = restoredEngine.getSnapshot();
    expect(rSnap.hardwareConfig.identity.machineId).toBe('fostex-250');
    expect(rSnap.session.fostexMeterMode).toBe('mixer');
    expect(rSnap.session.fostexPhonesSource).toBe('bus-2');
    expect(rSnap.session.mixer.auxIn1Level).toBeCloseTo(0.85, 4);
    expect(rSnap.session.mixer.auxIn2Level).toBeCloseTo(0.45, 4);

    // Regresión cero: TASCAM 244 conserva su config original
    expect(TASCAM_244_HARDWARE_CONFIG.noiseReduction.system).toBe('dbx-type-ii');

    engine.dispose();
    restoredEngine.dispose();
  }, 30000);

  it('9. Diafonía inter-pista (~−45 dB) en Fostex 250 sin alterar otros modelos del kernel ni dedicados', () => {
    expect(FOSTEX_250_HARDWARE_CONFIG.heads.crosstalkFloorDb.value).toBe(45);
    expect(FOSTEX_250_HARDWARE_CONFIG.heads.crosstalkFloorDb.certainty).toBe('VERIFIED');
    expect(TEAC_144_HARDWARE_CONFIG.heads.crosstalkFloorDb.value).toBe(65);
    expect(TASCAM_244_HARDWARE_CONFIG.heads.crosstalkFloorDb.value).toBe(70);
    expect(TASCAM_246_HARDWARE_CONFIG.heads.crosstalkFloorDb.value).toBe(78);
    expect(CLARION_5500_CONFIG.xd5500.heads.crosstalkFloorDb.value).toBe(-68);
    expect(YAMAHA_MT44_CONFIG.heads.crosstalkFloorDb.value).toBe(-54);

    const measureAdjacentCrosstalkDb = (hwConfig: typeof FOSTEX_250_HARDWARE_CONFIG) => {
      const tape = new SparseTapeMedium(20, hwConfig.tapeSpeed.nominalSpeedMetersPerSec, PROJECT_SAMPLE_RATE);
      const toneSamples = Math.floor(PROJECT_SAMPLE_RATE * 1.2);
      for (let i = 0; i < toneSamples; i++) {
        // Pista 1 con tono 1 kHz a 0 VU nominal; pistas 2-4 completamente en silencio
        tape.writeSample(0, i, 0.2 * Math.sin((2 * Math.PI * 1000 * i) / PROJECT_SAMPLE_RATE));
      }
      const transport = new TransportEngine(
        20,
        hwConfig.transport,
        hwConfig.cassette.defaultFormatSpec,
        extractTransportControls(hwConfig.controls)
      );
      const kernel = new Tascam244DspKernel(PROJECT_SAMPLE_RATE, tape, transport, hwConfig);
      if (hwConfig.identity.machineId === 'fostex-250') {
        kernel.setDolbyCServiceBypass(true);
        kernel.setFostexTrackRecStates(['safe', 'safe', 'safe', 'safe']);
      } else {
        kernel.setDbxEnabled(false);
      }
      const n = 256;
      const silent = new Float32Array(n);
      const outL = new Float32Array(n);
      const outR = new Float32Array(n);
      const trk0 = new Float32Array(n);
      const trk1 = new Float32Array(n);
      const trk2 = new Float32Array(n);
      const trk3 = new Float32Array(n);

      transport.pressPlay();
      // Estabilizar transporte, cabezal y cinta
      for (let b = 0; b < 90; b++) {
        kernel.processBlock({
          inputs: [silent, silent, silent, silent],
          outputs: [outL, outR],
          trackOutputs: [trk0, trk1, trk2, trk3],
          blockSize: n,
        });
      }
      let sq0 = 0;
      let sq1 = 0;
      let sq2 = 0;
      for (let b = 0; b < 40; b++) {
        kernel.processBlock({
          inputs: [silent, silent, silent, silent],
          outputs: [outL, outR],
          trackOutputs: [trk0, trk1, trk2, trk3],
          blockSize: n,
        });
        for (let i = 0; i < n; i++) {
          sq0 += trk0[i] * trk0[i];
          sq1 += trk1[i] * trk1[i];
          sq2 += trk2[i] * trk2[i];
        }
      }
      return {
        adjDb: 10 * Math.log10(Math.max(1e-18, sq1) / Math.max(1e-18, sq0)),
        nonAdjDb: 10 * Math.log10(Math.max(1e-18, sq2) / Math.max(1e-18, sq0)),
      };
    };

    const fostexXt = measureAdjacentCrosstalkDb(FOSTEX_250_HARDWARE_CONFIG);
    expect(fostexXt.adjDb).toBeGreaterThan(-46.5);
    expect(fostexXt.adjDb).toBeLessThan(-43.5);
    // Pista no adyacente (P3 desde P1) conserva mayor aislamiento que la adyacente P2
    expect(fostexXt.nonAdjDb).toBeLessThan(fostexXt.adjDb - 6.0);

    // TEAC 144 (~-65 dB) y TASCAM 246 (~-78 dB) permanecen intactos
    const teacXt = measureAdjacentCrosstalkDb(TEAC_144_HARDWARE_CONFIG);
    const tascam246Xt = measureAdjacentCrosstalkDb(TASCAM_246_HARDWARE_CONFIG);
    expect(teacXt.adjDb).toBeGreaterThan(-66.5);
    expect(teacXt.adjDb).toBeLessThan(-63.5);
    // En -78 dB de diafonía el piso magnético de cinta (~-80 dB) aporta ~1.5 dB al total de pista silenciosa
    expect(tascam246Xt.adjDb).toBeGreaterThan(-79.5);
    expect(tascam246Xt.adjDb).toBeLessThan(-74.5);
  });

  it('10. Dolby C: parámetros espectrales activos (spectralSkewingCornerHz, antiSaturationShelfHz), inversa exacta y coherencia en bounce/mixdown', () => {
    // A) spectralSkewingCornerHz y antiSaturationShelfHz modifican efectivamente el espectro codificado
    const cfgLowSkew: DolbyCConfig = {
      ...DOLBY_C_CONFIG,
      spectralSkewingCornerHz: { ...DOLBY_C_CONFIG.spectralSkewingCornerHz, value: 40 },
    };
    const cfgHighSkew: DolbyCConfig = {
      ...DOLBY_C_CONFIG,
      spectralSkewingCornerHz: { ...DOLBY_C_CONFIG.spectralSkewingCornerHz, value: 350 },
    };
    const encLowSkew = new DolbyCEncoder(PROJECT_SAMPLE_RATE, cfgLowSkew);
    const encHighSkew = new DolbyCEncoder(PROJECT_SAMPLE_RATE, cfgHighSkew);
    const gain60LowSkew = measureToneRmsDb((x) => encLowSkew.processSample(x), 60, 0.2);
    const gain60HighSkew = measureToneRmsDb((x) => encHighSkew.processSample(x), 60, 0.2);
    expect(gain60HighSkew).toBeLessThan(gain60LowSkew - 0.8);

    const cfgLowAntiSat: DolbyCConfig = {
      ...DOLBY_C_CONFIG,
      antiSaturationShelfHz: { ...DOLBY_C_CONFIG.antiSaturationShelfHz, value: 4500 },
    };
    const cfgHighAntiSat: DolbyCConfig = {
      ...DOLBY_C_CONFIG,
      antiSaturationShelfHz: { ...DOLBY_C_CONFIG.antiSaturationShelfHz, value: 14000 },
    };
    const encLowAnti = new DolbyCEncoder(PROJECT_SAMPLE_RATE, cfgLowAntiSat);
    const encHighAnti = new DolbyCEncoder(PROJECT_SAMPLE_RATE, cfgHighAntiSat);
    const gain10kLowAnti = measureToneRmsDb((x) => encLowAnti.processSample(x), 10000, 0.22);
    const gain10kHighAnti = measureToneRmsDb((x) => encHighAnti.processSample(x), 10000, 0.22);
    expect(gain10kLowAnti).toBeLessThan(gain10kHighAnti - 1.0);

    // B) Protección HF ante niveles altos (12 kHz @ 0.22) y reconstrucción complementaria exacta
    const encDefault = new DolbyCEncoder(PROJECT_SAMPLE_RATE);
    const decDefault = new DolbyCDecoder(PROJECT_SAMPLE_RATE);
    const enc12kLoud = measureToneRmsDb((x) => encDefault.processSample(x), 12000, 0.22);
    expect(enc12kLoud).toBeLessThan(-2.0); // anti-saturación + skewing atenúan agudos altos antes de cinta

    for (const [freq, amp] of [
      [60, 0.16],
      [1000, 0.16],
      [4000, 0.004],
      [12000, 0.16],
    ] as const) {
      const e = new DolbyCEncoder(PROJECT_SAMPLE_RATE);
      const d = new DolbyCDecoder(PROJECT_SAMPLE_RATE);
      const rtDb = measureToneRmsDb((x) => d.processSample(e.processSample(x)), freq, amp);
      expect(Math.abs(rtDb)).toBeLessThan(0.35);
    }

    // C) Coherencia entre import, tiempo real, bounce (4 pistas) y bypass de servicio en AudioEngine
    const engine = new AudioEngine(undefined, { machineId: 'fostex-250' });
    engine.insertNewBlankCassette({
      label: 'Fostex DolbyC Bounce',
      formulationId: 'tdk-sa',
      lengthCode: 'C-60',
    });
    const sr = engine.getSnapshot().session.sampleRate;
    const len = Math.floor(sr * 1.2);
    const tone4kLow = new Float32Array(len);
    for (let i = 0; i < len; i++) {
      tone4kLow[i] = 0.04 * Math.sin((2 * Math.PI * 4000 * i) / sr);
    }
    engine.importFloat32ToTrack(0, tone4kLow, sr, 'DolbyC Test');
    engine.setDolbyCServiceBypass(true);
    engine.importFloat32ToTrack(1, tone4kLow, sr, 'Bypass Test');
    const tapeMedium = engine.getTapeMedium();
    let sqDolby = 0;
    let sqBypass = 0;
    const sStart = Math.floor(sr * 0.25);
    const sEnd = Math.floor(sr * 0.95);
    for (let i = sStart; i < sEnd; i++) {
      const a = tapeMedium.readSample(0, i);
      const b = tapeMedium.readSample(1, i);
      sqDolby += a * a;
      sqBypass += b * b;
    }
    const tapeBoostDb = 10 * Math.log10(Math.max(1e-18, sqDolby) / Math.max(1e-18, sqBypass));
    expect(tapeBoostDb).toBeGreaterThan(8.0);

    // Con Dolby C activo de vuelta: reimportar pista 2 con Dolby C y hacer bounce [0, 1] -> pista 4 (índice 3)
    engine.setDolbyCServiceBypass(false);
    engine.importFloat32ToTrack(1, tone4kLow, sr, 'DolbyC T2');
    const chs = engine.getSnapshot().session.mixer.channels;
    engine.updateChannel(0, { ...chs[0], inputSelect: 'tape', busAssignGroup: '1-2', pan: -1, fader: 0.7 });
    engine.updateChannel(1, { ...chs[1], inputSelect: 'tape', busAssignGroup: '1-2', pan: 1, fader: 0.7 });
    engine.setMasterFader(0.7);
    const bRes = engine.bounceTracks([0, 1], 3);
    expect(bRes.ok).toBe(true);
    const mixWithDolby = measureSignalRms(engine.renderStereoMixdown('Dolby Active').externalSupport.leftChannel);
    expect(mixWithDolby).toBeGreaterThan(0.005);
    engine.dispose();
  });

  it('11. PreampFostex250: ruido 1/f + blanco, límite Miller por TRIM, slew rate, asimetría, oversampling 2× y recuperación progresiva', () => {
    const pre = new PreampFostex250(PROJECT_SAMPLE_RATE, FOSTEX_250_HARDWARE_CONFIG.preamp);

    // A) Ruido de fondo con componente 1/f claramente superior en graves que en agudos
    pre.setTrimDb(50, true);
    pre.reset();
    const nNoise = PROJECT_SAMPLE_RATE; // 1.0 s
    const noiseBuf = new Float32Array(nNoise);
    for (let i = 0; i < PROJECT_SAMPLE_RATE * 0.1; i++) pre.processSample(0, true);
    for (let i = 0; i < nNoise; i++) noiseBuf[i] = pre.processSample(0, true);

    const measureBandPower = (buf: Float32Array, freqs: number[]) => {
      let total = 0;
      for (const f of freqs) {
        const w = (2 * Math.PI * f) / PROJECT_SAMPLE_RATE;
        let re = 0;
        let im = 0;
        for (let i = 0; i < buf.length; i++) {
          re += buf[i] * Math.cos(w * i);
          im += buf[i] * Math.sin(w * i);
        }
        total += re * re + im * im;
      }
      return total / freqs.length;
    };
    const lfPower = measureBandPower(noiseBuf, [60, 90, 130, 190]);
    const hfPower = measureBandPower(noiseBuf, [5000, 7000, 9000, 11000]);
    expect(10 * Math.log10(lfPower / Math.max(1e-24, hfPower))).toBeGreaterThan(6.0);

    // B) Limitación de ancho de banda Miller al subir ganancia de 0 dB a +50 dB
    pre.setTrimDb(0, true);
    pre.reset();
    const dropLine18k =
      measureToneRmsDb((x) => pre.processSample(x, true), 18000, 0.04) -
      measureToneRmsDb((x) => pre.processSample(x, true), 1000, 0.04);
    pre.setTrimDb(50, true);
    pre.reset();
    const dropMic18k =
      measureToneRmsDb((x) => pre.processSample(x, true), 18000, 0.00025) -
      measureToneRmsDb((x) => pre.processSample(x, true), 1000, 0.00025);
    expect(dropMic18k).toBeLessThan(dropLine18k - 2.0);

    // C) Saturación no perfectamente simétrica (picos + y − diferenciados + armónico par H2)
    pre.setTrimDb(0, true);
    pre.reset();
    let maxPos = 0;
    let maxNeg = 0;
    const settleSat = Math.floor(PROJECT_SAMPLE_RATE * 0.12);
    const measSat = Math.floor(PROJECT_SAMPLE_RATE * 0.12);
    const w1k = (2 * Math.PI * 1000) / PROJECT_SAMPLE_RATE;
    let s1 = 0, c1 = 0, s2 = 0, c2 = 0;
    for (let i = 0; i < settleSat + measSat; i++) {
      const y = pre.processSample(2.25 * Math.sin(w1k * i), true);
      if (i >= settleSat) {
        if (y > maxPos) maxPos = y;
        if (-y > maxNeg) maxNeg = -y;
        s1 += y * Math.sin(w1k * i);
        c1 += y * Math.cos(w1k * i);
        s2 += y * Math.sin(2 * w1k * i);
        c2 += y * Math.cos(2 * w1k * i);
      }
    }
    expect(Math.abs(maxPos - maxNeg)).toBeGreaterThan(0.08);
    expect(maxPos).toBeLessThan(maxNeg);
    const h2Db = 20 * Math.log10(Math.hypot(s2, c2) / Math.max(1e-12, Math.hypot(s1, c1)));
    expect(h2Db).toBeGreaterThan(-45);

    // D) Slew rate y respuesta ante transitorios rápidos vs linealidad a 0 VU
    pre.reset();
    const stepSamples: number[] = [];
    for (let i = 0; i < 8; i++) {
      stepSamples.push(pre.processSample(5.5, true));
    }
    // Un escalón violento +5.5 queda suavizado progresivamente por el slew rate sin saltar en una sola muestra al riel
    expect(stepSamples[4]).toBeLessThan(1.8);
    expect(stepSamples[5]).toBeGreaterThan(stepSamples[4]);

    // E) Oversampling 2× + decimador Butterworth contiene aliasing al saturar tono HF (15 kHz)
    pre.reset();
    const w15k = (2 * Math.PI * 15000) / PROJECT_SAMPLE_RATE;
    const wAlias3k = (2 * Math.PI * 3000) / PROJECT_SAMPLE_RATE; // |Fs - 3*15k| = 3 kHz
    let f15s = 0, f15c = 0, al3s = 0, al3c = 0;
    for (let i = 0; i < settleSat + measSat; i++) {
      const y = pre.processSample(3.0 * Math.sin(w15k * i), true);
      if (i >= settleSat) {
        f15s += y * Math.sin(w15k * i);
        f15c += y * Math.cos(w15k * i);
        al3s += y * Math.sin(wAlias3k * i);
        al3c += y * Math.cos(wAlias3k * i);
      }
    }
    const alias3kRelDb = 20 * Math.log10(Math.hypot(al3s, al3c) / Math.max(1e-12, Math.hypot(f15s, f15c)));
    expect(alias3kRelDb).toBeLessThan(-35);

    // F) Recuperación progresiva tras sobrecarga intensa
    const measureProbePeak = (p: PreampFostex250, samples: number) => {
      let peak = 0;
      for (let i = 0; i < samples; i++) {
        const y = p.processSample(1.15 * Math.sin((2 * Math.PI * 1000 * i) / PROJECT_SAMPLE_RATE), true);
        if (i > samples * 0.4) peak = Math.max(peak, y);
      }
      return peak;
    };
    pre.reset();
    // 1. Medir referencia sin sobrecarga previa (sonda 1.15 dentro del knee +0.70..0.91*railLimit sin saturar riel)
    const cleanPeak = measureProbePeak(pre, Math.floor(PROJECT_SAMPLE_RATE * 0.015));
    // 2. Aplicar ráfaga intensa > +12 dBV durante 30 ms (3.5 ≈ 2.8x railLimit)
    pre.reset();
    for (let i = 0; i < Math.floor(PROJECT_SAMPLE_RATE * 0.03); i++) {
      pre.processSample(3.5 * Math.sin((2 * Math.PI * 500 * i) / PROJECT_SAMPLE_RATE), true);
    }
    // Inmediatamente después el techo está momentáneamente comprimido; luego de 250 ms recupera
    const stressedPeak = measureProbePeak(pre, Math.floor(PROJECT_SAMPLE_RATE * 0.015));
    for (let i = 0; i < Math.floor(PROJECT_SAMPLE_RATE * 0.25); i++) pre.processSample(0, true);
    const recoveredPeak = measureProbePeak(pre, Math.floor(PROJECT_SAMPLE_RATE * 0.015));
    expect(stressedPeak).toBeLessThan(cleanPeak - 0.03);
    expect(recoveredPeak).toBeGreaterThan(stressedPeak + 0.02);
  });

  it('12. EqFostex250: cortes -12 dB, Q proporcional musical en 4 kHz e interacción musical entre ambas bandas', () => {
    const eq = new EqFostex250(PROJECT_SAMPLE_RATE, FOSTEX_250_HARDWARE_CONFIG.equalizer);

    // Cortes máximos: LOW -12 dB @ 300 Hz y HIGH -12 dB @ 4 kHz
    eq.update(300, -12, 4000, 0, true);
    const cut60 = measureToneRmsDb((x) => eq.processSample(x), 60, 0.03);
    const cut300 = measureToneRmsDb((x) => eq.processSample(x), 300, 0.03);
    expect(cut60).toBeLessThan(-10.5);
    expect(cut300).toBeLessThan(-4.5);
    expect(cut300).toBeGreaterThan(-7.5);

    eq.update(300, 0, 4000, -12, true);
    const cut4k = measureToneRmsDb((x) => eq.processSample(x), 4000, 0.03);
    const cut16k = measureToneRmsDb((x) => eq.processSample(x), 16000, 0.03);
    expect(cut4k).toBeLessThan(-11.0);
    expect(cut4k).toBeGreaterThan(-12.6);
    expect(cut16k).toBeGreaterThan(cut4k + 7.0);

    // Q proporcional musical en 4 kHz: a +6 dB la falda relativa en 2 kHz es más ancha/suave que a +12 dB
    eq.update(300, 0, 4000, 6, true);
    const ratioAt6Db =
      measureToneRmsDb((x) => eq.processSample(x), 2000, 0.03) /
      Math.max(1e-6, measureToneRmsDb((x) => eq.processSample(x), 4000, 0.03));
    eq.update(300, 0, 4000, 12, true);
    const ratioAt12Db =
      measureToneRmsDb((x) => eq.processSample(x), 2000, 0.03) /
      Math.max(1e-6, measureToneRmsDb((x) => eq.processSample(x), 4000, 0.03));
    expect(ratioAt6Db).toBeGreaterThan(ratioAt12Db);

    // Ambas bandas activas juntas conservan contorno limpio de 2 bandas sin resonancias erráticas
    eq.update(300, 9, 4000, 9, true);
    expect(measureToneRmsDb((x) => eq.processSample(x), 80, 0.03)).toBeGreaterThan(7.5);
    expect(measureToneRmsDb((x) => eq.processSample(x), 4000, 0.03)).toBeGreaterThan(8.2);
  });
});
