import { describe, expect, it, vi } from 'vitest';
import { AudioEngine } from '../../engine/AudioEngine';
import { SvfFilterDsp } from '../../dsp/effects/SaturationFilterModProcessors';
import { UniversalDspProcessorInstance } from '../../dsp/effects/UniversalProcessorCatalog';
import { ClarionXa5500MixerUnit } from '../../machines/clarion5500/ClarionXa5500MixerUnit';
import { createDefaultClarion5500SystemSessionExtension } from '../../session/MachineSessionExtensions';
import { FostexX15System } from '../../machines/fostexX15/FostexX15System';
import { createDefaultFostexX15SystemSessionExtension } from '../../session/MachineSessionExtensions';
import { Mm30MixerUnit } from '../../machines/yamahaMt44/Mm30MixerUnit';
import { MixerChannel } from '../../mixer/Channel';
import { UniversalRoutingEngine } from '../../routing/UniversalRoutingEngine';
import {
  CaseMidiControllerBridge,
  CaseMidiDeviceProfile,
  CaseMidiEngineActions,
  CaseMidiInputPortLike,
  CaseMidiOutputPortLike,
} from '../../midi/MidiControllerBridge';
import { SparseTapeMedium } from '../../cassette/Cassette';
import { Tascam244DspKernel } from '../../dsp/tape/TapeCoreKernel';
import { extractTransportControls, TransportEngine } from '../../engine/TransportEngine';
import { FOSTEX_X15_HARDWARE_CONFIG } from '../../machines/fostexX15/FostexX15Config';
import { TASCAM_244_HARDWARE_CONFIG } from '../../machines/tascam244/Tascam244Config';
import {
  AutomationCurveEvaluator,
  AutomationTargetKey,
  type CaseAutomationState,
  createDefaultAutomationState,
  evaluateAutomationLaneAt,
  getAutomationSlotIndex,
  resolveAutomationInterpolation,
  upsertAutomationPoint,
} from '../../session/CaseAutomation';
import { createInitialSessionForMachine } from '../../session/Session';

function createMockAudioContext(): AudioContext {
  const makeNode = () => ({ connect: () => {}, disconnect: () => {} });
  const ctx = {
    sampleRate: 48000,
    currentTime: 0,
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
    createScriptProcessor: () => ({ ...makeNode(), onaudioprocess: null }),
  };
  return ctx as unknown as AudioContext;
}

describe('PARTE V — Integración DSP de Automatización (48 kHz, Curvas Perceptuales y Suavizado sin Clicks)', () => {
  it('aplica interpolación logarítmica en frecuencias (Hz), escalonada en switches y lineal en faders', () => {
    let state: CaseAutomationState = {
      ...createDefaultAutomationState(),
      enabled: true,
      globalMode: 'read',
    };
    state = upsertAutomationPoint(state, 'ch:1:eqLowMidFreqHz', 0, 100);
    state = upsertAutomationPoint(state, 'ch:1:eqLowMidFreqHz', 1.0, 900);
    state = upsertAutomationPoint(state, 'ch:1:fader', 0, 0.2);
    state = upsertAutomationPoint(state, 'ch:1:fader', 1.0, 0.8);
    state = upsertAutomationPoint(state, 'ch:1:mute', 0, 0);
    state = upsertAutomationPoint(state, 'ch:1:mute', 1.0, 1);

    const freqLane = state.lanes.find((l) => l.target === 'ch:1:eqLowMidFreqHz')!;
    expect(resolveAutomationInterpolation(freqLane)).toBe('logarithmic');

    // En t = 0.5, la media geométrica de 100 Hz y 900 Hz es 300 Hz (no 500 Hz lineal)
    expect(evaluateAutomationLaneAt(freqLane, 0.5)).toBeCloseTo(300, 3);

    // En t = 0.5 con TOUCH release glide sobre parámetro Hz, el retorno también es logarítmico
    const glided = evaluateAutomationLaneAt(freqLane, 0.5, {
      startMeters: 0.4,
      endMeters: 0.6,
      fromValue: 1200,
    });
    // En 0.5 el objetivo de la curva es 300 Hz; con u = 0.5 desde 1200 Hz -> sqrt(1200 * 300) = 600 Hz
    expect(glided).toBeCloseTo(600, 2);

    // El evaluador zero-allocation del kernel/Worklet produce resultados idénticos
    const ev = new AutomationCurveEvaluator();
    ev.loadState({
      ...state,
      touchReleaseGlides: {},
    });
    ev.evaluateAtPosition(0.5);

    const faderSlot = getAutomationSlotIndex('ch:1:fader');
    const muteSlot = getAutomationSlotIndex('ch:1:mute');
    expect(ev.values[faderSlot]).toBeCloseTo(0.5, 4);
    expect(ev.values[muteSlot]).toBe(0);

    let dynFreq = NaN;
    for (let i = 0; i < ev.dynamicLaneCount; i++) {
      if (ev.dynamicArg1[i] === 8) {
        dynFreq = ev.dynamicValues[i];
      }
    }
    expect(dynFreq).toBeCloseTo(300, 2);
  });

  it('evita saltos instantáneos y zipper noise al automatizar MixerChannel a 48 kHz', () => {
    const initial = createInitialSessionForMachine({
      id: 'test-sess',
      cassetteId: 'test-cas',
      machineId: 'tascam-244',
    }).mixer.channels[0];
    initial.fader = 0;
    initial.inputSelect = 'mic-line';
    initial.busLAssign = 1;
    initial.mute = false;
    const ch = new MixerChannel(48000, initial);
    const routing = new UniversalRoutingEngine(48000);

    // Salto de automatización de 0 a 1 mientras entra señal constante
    ch.setAutomationScalars(1.0, 0, 0, 0, 0, 0, 0);

    const outs: number[] = [];
    for (let i = 0; i < 16; i++) {
      outs.push(Math.abs(ch.processSample(0.5, routing, 1).busL));
    }
    // Primera muestra NO salta directamente al valor final: rampa suavizada creciente
    expect(outs[0]).toBeGreaterThan(0);
    expect(outs[0]).toBeLessThan(outs[15] * 0.25);
    for (let i = 1; i < outs.length; i++) {
      expect(outs[i]).toBeGreaterThanOrEqual(outs[i - 1]);
    }
  });

  it('suaviza parámetros automatizados en MM30, Clarion XA-5500, Fostex X-15, SVF y Universal FX Mix', () => {
    // 1. Yamaha MM30
    const mm30 = new Mm30MixerUnit(48000);
    mm30.setChannelState(1, { inputSource: 'mic-line', fader: 0 }, true);
    mm30.setMasterFader(1.0, true);
    mm30.setAutomationScalars(0, 1.0);
    const mmInput = {
      micLineIn: [0.4, 0, 0, 0] as const,
      tapeIn: [0, 0, 0, 0] as const,
      auxInL: 0,
      auxInR: 0,
    };
    const mmFirst = Math.abs(mm30.processSample(mmInput).stereoOutL);
    let mmLater = mmFirst;
    for (let i = 0; i < 200; i++) {
      mmLater = Math.abs(mm30.processSample(mmInput).stereoOutL);
    }
    expect(mmFirst).toBeLessThan(mmLater * 0.25);

    // 2. Clarion XA-5500
    const xa = new ClarionXa5500MixerUnit(48000);
    const clarionExt = createDefaultClarion5500SystemSessionExtension();
    clarionExt.xa5500.channels[0].inputSource = 'mic-line';
    clarionExt.xa5500.channels[0].fader = 0;
    clarionExt.xa5500.masterLevel = 1.0;
    clarionExt.xa5500.graphicEqEnabled = false;
    xa.applyState(clarionExt.xa5500, true);
    xa.setAutomationScalars(0, 1.0);
    const xaInput = {
      xdTrackOuts: [0, 0, 0, 0] as const,
      extLineIn: [0.4, 0, 0, 0] as const,
      xdMixOutL: 0,
      xdMixOutR: 0,
      xdSendBusIn: 0,
      stereoDeckPbL: 0,
      stereoDeckPbR: 0,
      monitorFromStereoDeck: false,
    };
    const xaFirst = Math.abs(xa.processSample(xaInput).masterOutL);
    let xaLater = xaFirst;
    for (let i = 0; i < 200; i++) {
      xaLater = Math.abs(xa.processSample(xaInput).masterOutL);
    }
    expect(xaFirst).toBeLessThan(xaLater * 0.25);

    // 3. Fostex X-15 MONMIX
    const x15Tape = new SparseTapeMedium(
      10,
      FOSTEX_X15_HARDWARE_CONFIG.tapeSpeed.nominalSpeedMetersPerSec,
      48000,
      4
    );
    for (let s = 0; s < 4096; s++) {
      x15Tape.writeSample(0, s, 0.35 * Math.sin((2 * Math.PI * 1000 * s) / 48000));
    }
    const x15Transport = new TransportEngine(
      10,
      FOSTEX_X15_HARDWARE_CONFIG.transport,
      FOSTEX_X15_HARDWARE_CONFIG.cassette.defaultFormatSpec,
      extractTransportControls(FOSTEX_X15_HARDWARE_CONFIG.controls)
    );
    x15Transport.pressPlay();
    const x15 = new FostexX15System({
      sampleRate: 48000,
      tapeMedium: x15Tape,
      transport: x15Transport,
    });
    const x15Ext = createDefaultFostexX15SystemSessionExtension();
    x15Ext.dolbyBEnabled = false;
    x15Ext.monmix[0].gain = 0;
    x15Ext.monmix[0].pan = -1;
    x15.applySessionExtension(x15Ext, true);
    // Estabilizar acoplamiento de cabezal antes de automatizar el fader MONMIX
    for (let b = 0; b < 4; b++) {
      x15.processBlock({ extInA: null, extInB: null }, 256);
    }
    x15.setAutomationMonmix(0, false, 1.0);
    const x15Block = x15.processBlock({ extInA: null, extInB: null }, 256);
    const peakStart = Math.max(
      ...Array.from(x15Block.lineOutL.subarray(0, 8), (v) => Math.abs(v))
    );
    const peakEnd = Math.max(
      ...Array.from(x15Block.lineOutL.subarray(192, 256), (v) => Math.abs(v))
    );
    expect(peakStart).toBeLessThan(peakEnd * 0.35);

    // 4. SVF Filter smoothing on huge cutoff jump (no abrupt step spike)
    const svf = new SvfFilterDsp(48000);
    const pair = { left: 0, right: 0 };
    for (let i = 0; i < 64; i++) {
      svf.process(0.3, 0.3, 0, 200, 1.5, 1, pair);
    }
    const beforeJump = pair.left;
    svf.process(0.3, 0.3, 0, 8000, 1.5, 1, pair);
    const firstAfterJump = pair.left;
    for (let i = 0; i < 300; i++) {
      svf.process(0.3, 0.3, 0, 8000, 1.5, 1, pair);
    }
    const settledAfterJump = pair.left;
    // El primer sample después del salto permanece cerca del valor previo en vez de saltar de golpe
    expect(Math.abs(firstAfterJump - beforeJump)).toBeLessThan(
      Math.abs(settledAfterJump - beforeJump) * 0.25 + 1e-4
    );

    // 5. UniversalDspProcessorInstance mix smoothing + zero-alloc param automation
    const proc = new UniversalDspProcessorInstance(48000, 'boss-sd1', {
      drive: 0.7,
      tone: 0.5,
      level: 0.9,
      mix: 0,
    });
    const mixBufL = new Float32Array(256).fill(0.25);
    const mixBufR = new Float32Array(256).fill(0.25);
    proc.processStereoBlock(mixBufL, mixBufR, 256);
    const dryBaseline = mixBufL[255];

    proc.applyAutomatedParam('mix', 1.0);
    const stepL = new Float32Array(256).fill(0.25);
    const stepR = new Float32Array(256).fill(0.25);
    proc.processStereoBlock(stepL, stepR, 256);
    expect(Math.abs(stepL[0] - dryBaseline)).toBeLessThan(
      Math.abs(stepL[255] - dryBaseline) * 0.25 + 1e-4
    );
  });

  it('expone control headless de parámetros del modelo en AudioEngine (tascam-244 y yamaha-mt44) sin depender de React', () => {
    const engine = new AudioEngine(undefined, {
      machineId: 'yamaha-mt44',
      createAudioContext: createMockAudioContext,
    });

    const targets = engine.listAutomatableTargets();
    expect(targets.some((t) => t.target === 'master:echoRepeat')).toBe(true);
    expect(targets.some((t) => t.target === 'master:graphicEqBand:0')).toBe(true);

    expect(engine.setAutomationTargetValue('master:echoRepeat', 0.62)).toBe(true);
    expect(engine.getAutomationTargetValue('master:echoRepeat')).toBeCloseTo(0.62, 4);

    expect(engine.setAutomationTargetValue('ch:2:fader', 0.85)).toBe(true);
    expect(engine.getAutomationTargetValue('ch:2:fader')).toBeCloseTo(0.85, 4);

    // En tascam-244 también actualiza parámetros de EQ en Hz y buses (busLAssign / busRAssign discretos 0='off', 1=P1/P2, 2=P3/P4)
    engine.selectMachine('tascam-244');
    expect(engine.setAutomationTargetValue('ch:1:eqLowMidFreqHz', 420)).toBe(true);
    expect(engine.getAutomationTargetValue('ch:1:eqLowMidFreqHz')).toBeCloseTo(420, 2);

    expect(engine.setAutomationTargetValue('ch:1:busLAssign', 2)).toBe(true);
    expect(engine.getSnapshot().session.mixer.channels[0].busLAssign).toBe(3);
    expect(engine.setAutomationTargetValue('ch:1:busLAssign', 0)).toBe(true);
    expect(engine.getSnapshot().session.mixer.channels[0].busLAssign).toBe('off');

    expect(engine.setAutomationTargetValue('ch:1:busRAssign', 2)).toBe(true);
    expect(engine.getSnapshot().session.mixer.channels[0].busRAssign).toBe(4);
    expect(engine.setAutomationTargetValue('ch:1:busRAssign', 1)).toBe(true);
    expect(engine.getSnapshot().session.mixer.channels[0].busRAssign).toBe(2);
    expect(engine.setAutomationTargetValue('ch:1:busRAssign', 0)).toBe(true);
    expect(engine.getSnapshot().session.mixer.channels[0].busRAssign).toBe('off');
  });

  it('decodifica ch:1:busLAssign=2 (P3) y ch:1:busRAssign=2 (P4) en Tascam244DspKernel para pistas P3/P4', () => {
    const tape = new SparseTapeMedium(
      10,
      TASCAM_244_HARDWARE_CONFIG.tapeSpeed.nominalSpeedMetersPerSec,
      48000,
      4
    );
    const transport = new TransportEngine(
      10,
      TASCAM_244_HARDWARE_CONFIG.transport,
      TASCAM_244_HARDWARE_CONFIG.cassette.defaultFormatSpec,
      extractTransportControls(TASCAM_244_HARDWARE_CONFIG.controls)
    );
    const kernel = new Tascam244DspKernel(48000, tape, transport, TASCAM_244_HARDWARE_CONFIG);
    const sess = createInitialSessionForMachine({
      id: 'bus-reg-sess',
      cassetteId: 'bus-reg-cas',
      machineId: 'tascam-244',
    });
    const ch1 = {
      ...sess.mixer.channels[0],
      inputSelect: 'mic-line' as const,
      fader: 0.7,
      busLAssign: 'off' as const,
      busRAssign: 'off' as const,
    };
    kernel.setChannelState(0, ch1, true);

    let auto: CaseAutomationState = {
      ...createDefaultAutomationState(),
      enabled: true,
      globalMode: 'read',
    };
    auto = upsertAutomationPoint(auto, 'ch:1:busLAssign', 0, 2); // Pista 3
    auto = upsertAutomationPoint(auto, 'ch:1:busRAssign', 0, 2); // Pista 4
    kernel.setAutomationState(auto);

    const tone = new Float32Array(4096);
    for (let s = 0; s < tone.length; s++) {
      tone[s] = 0.25 * Math.sin((2 * Math.PI * 440 * s) / 48000);
    }
    const zero = new Float32Array(4096);
    const outL = new Float32Array(4096);
    const outR = new Float32Array(4096);
    kernel.processBlock({
      inputs: [tone, zero, zero, zero],
      outputs: [outL, outR],
      blockSize: 4096,
    });

    const telem = kernel.getTelemetrySnapshot();
    expect(telem.channelMeters[0].record.vu).toBeLessThan(0.01);
    expect(telem.channelMeters[1].record.vu).toBeLessThan(0.01);
    expect(telem.channelMeters[2].record.vu).toBeGreaterThan(0.05);
    expect(telem.channelMeters[3].record.vu).toBeGreaterThan(0.05);
  });
});

function createExtendedMockActions() {
  const chState = Array.from({ length: 8 }, () => ({
    fader: 0,
    pan: 0,
    mute: false,
    solo: false,
    auxGain: 0,
    aux2Gain: 0,
    trimDb: 0,
    eqLowMidGainDb: 0,
    eqMidHighGainDb: 0,
    recArmed: false,
  }));
  const modelParams: Record<string, number> = {
    'master:fader': 0.7,
    'auxReturn:gain': 0.25,
    'master:phonesLevel': 0.6,
    'master:echoRepeat': 0.3,
    'ch:1:eqLowMidFreqHz': 250,
  };
  let autoState = {
    enabled: true,
    globalMode: 'read' as 'off' | 'read' | 'write' | 'touch' | 'latch',
  };
  let transportState: 'STOP' | 'PLAY' | 'PAUSE' | 'FF' | 'REW' | 'RECORD' = 'STOP';

  const actions: CaseMidiEngineActions = {
    getChannelCount: () => chState.length,
    getChannelState: (idx) => chState[idx] ?? null,
    setChannelFader: vi.fn((idx, v) => {
      chState[idx].fader = v;
    }),
    setChannelPan: vi.fn((idx, v) => {
      chState[idx].pan = v;
    }),
    setChannelMute: vi.fn((idx, m) => {
      chState[idx].mute = m;
    }),
    setChannelSolo: vi.fn((idx, s) => {
      chState[idx].solo = s;
    }),
    setChannelAux1: vi.fn((idx, v) => {
      chState[idx].auxGain = v;
    }),
    setChannelAux2: vi.fn((idx, v) => {
      chState[idx].aux2Gain = v;
    }),
    setChannelTrimDb: vi.fn((idx, v) => {
      chState[idx].trimDb = v;
    }),
    setChannelEqLowGainDb: vi.fn((idx, v) => {
      chState[idx].eqLowMidGainDb = v;
    }),
    setChannelEqHighGainDb: vi.fn((idx, v) => {
      chState[idx].eqMidHighGainDb = v;
    }),
    toggleChannelRecArm: vi.fn((idx) => {
      chState[idx].recArmed = !chState[idx].recArmed;
    }),
    setMasterFader: vi.fn((v) => {
      modelParams['master:fader'] = v;
    }),
    setAuxReturnGain: vi.fn((v) => {
      modelParams['auxReturn:gain'] = v;
    }),
    setPhonesLevel: vi.fn((v) => {
      modelParams['master:phonesLevel'] = v;
    }),
    setAutomationTouch: vi.fn(),
    toggleAutomationEnabled: vi.fn(() => {
      autoState = { ...autoState, enabled: !autoState.enabled };
    }),
    cycleAutomationMode: vi.fn(),
    setAutomationMode: vi.fn((mode) => {
      autoState = { ...autoState, globalMode: mode };
    }),
    getAutomationStateSnapshot: () => autoState,
    getTransportStateSnapshot: () => ({
      state: transportState,
      punchActive: transportState === 'RECORD',
    }),
    getParameterValue: (target: AutomationTargetKey) => modelParams[target] ?? 0,
    setParameterValue: vi.fn((target: AutomationTargetKey, v: number) => {
      modelParams[target] = v;
      return true;
    }),
    setChannelSelection: vi.fn(),
    play: vi.fn(() => {
      transportState = 'PLAY';
    }),
    stop: vi.fn(() => {
      transportState = 'STOP';
    }),
    pause: vi.fn(() => {
      transportState = 'PAUSE';
    }),
    rewind: vi.fn(() => {
      transportState = 'REW';
    }),
    fastForward: vi.fn(() => {
      transportState = 'FF';
    }),
    zeroReturn: vi.fn(),
    startRecord: vi.fn(() => {
      transportState = 'RECORD';
    }),
    togglePunch: vi.fn(),
  };

  return { actions, chState, modelParams, getAutoState: () => autoState };
}

describe('PARTE V — Arquitectura Headless de Controlador MIDI Físico (Sección 18)', () => {
  it('soporta 14-bit CC (MSB+LSB), Pitch Bend de 14 bits, encoders relativos y Note On/Off', () => {
    const { actions, chState } = createExtendedMockActions();
    const bridge = new CaseMidiControllerBridge(actions);

    // 1. 14-bit CC pair: CC 16 MSB + CC 48 LSB -> 8192/16383 (~0.50003)
    bridge.upsertMapping({
      id: 'hi-res-ch1',
      cc: 16,
      ccLsb: 48,
      target: 'ch:1:fader',
      label: 'CH 1 14-bit',
      mode: 'continuous',
      calibration: { resolution: '14bit' },
    });
    expect(bridge.handleMidiMessage(new Uint8Array([0xb0, 48, 0]))).toBe(true);
    expect(bridge.handleMidiMessage(new Uint8Array([0xb0, 16, 64]))).toBe(true);
    expect(chState[0].fader).toBeCloseTo(8192 / 16383, 5);

    // Cambiar solo LSB ajusta pasos finos (< 1/127)
    expect(bridge.handleMidiMessage(new Uint8Array([0xb0, 48, 32]))).toBe(true);
    expect(bridge.handleMidiMessage(new Uint8Array([0xb0, 16, 64]))).toBe(true);
    expect(chState[0].fader).toBeCloseTo(((64 << 7) | 32) / 16383, 5);

    // 2. Pitch Bend 14-bit en canal 2 -> CH 2 Pan con centro exacto en 8192 (0x00, 0x40)
    bridge.upsertMapping({
      id: 'pb-pan-2',
      cc: 0,
      messageType: 'pitch-bend',
      channel: 1,
      target: 'ch:2:pan',
      label: 'CH 2 Pan PB',
      mode: 'continuous',
    });
    expect(bridge.handleMidiMessage(new Uint8Array([0xe1, 0x00, 0x40]))).toBe(true);
    expect(chState[1].pan).toBe(0);

    // 3. Encoder relativo (two's complement)
    chState[2].fader = 0.5;
    bridge.upsertMapping({
      id: 'rel-enc-3',
      cc: 80,
      ccEncoding: 'relative-twos-comp',
      target: 'ch:3:fader',
      label: 'Encoder CH3',
      mode: 'continuous',
      calibration: { relativeStepScale: 0.05 },
    });
    expect(bridge.handleMidiMessage(new Uint8Array([0xb0, 80, 2]))).toBe(true); // +2 steps = +0.10
    expect(chState[2].fader).toBeCloseTo(0.6, 4);
    expect(bridge.handleMidiMessage(new Uint8Array([0xb0, 80, 127]))).toBe(true); // -1 step = -0.05
    expect(chState[2].fader).toBeCloseTo(0.55, 4);

    // 4. Note On / Off mapping (Solo toggle y momentary)
    bridge.upsertMapping({
      id: 'note-solo-4',
      cc: 12,
      note: 12,
      messageType: 'note',
      target: 'ch:4:solo',
      label: 'CH4 Solo Note',
      mode: 'toggle-on-high',
    });
    expect(bridge.handleMidiMessage(new Uint8Array([0x90, 12, 127]))).toBe(true);
    expect(chState[3].solo).toBe(true);
  });

  it('calibración de recorrido, curvas, pickup takeover y selección de canal/banco', () => {
    const { actions, chState } = createExtendedMockActions();
    const bridge = new CaseMidiControllerBridge(actions);

    chState[0].fader = 0.7;
    bridge.upsertMapping({
      id: 'pickup-ch1',
      cc: 90,
      target: 'ch:1:fader',
      label: 'Pickup Fader',
      mode: 'continuous',
      calibration: {
        inputMin: 0.1,
        inputMax: 0.9,
        minNormalized: 0.0,
        maxNormalized: 1.0,
        takeoverMode: 'pickup',
      },
    });

    // Fader físico empieza muy por debajo (0.2 -> no debe saltar desde 0.7)
    expect(bridge.handleMidiMessage(new Uint8Array([0xb0, 90, 25]))).toBe(true);
    expect(chState[0].fader).toBeCloseTo(0.7, 4);

    // Cruza por 0.7 (~CC 84 con inputMin=0.1..0.9 -> (0.66 - 0.1)/0.8 = 0.70)
    expect(bridge.handleMidiMessage(new Uint8Array([0xb0, 90, 84]))).toBe(true);
    expect(chState[0].fader).not.toBe(0.7); // Toma el control limpiamente

    // Selector de canal + control virtual selected-ch
    bridge.upsertMapping({
      id: 'sel-next',
      cc: 91,
      target: 'channel:select-next',
      label: 'Next Ch',
      mode: 'trigger-on-high',
    });
    bridge.upsertMapping({
      id: 'sel-mute',
      cc: 92,
      target: 'selected-ch:mute',
      label: 'Sel Mute',
      mode: 'toggle-on-high',
    });
    expect(bridge.handleMidiMessage(new Uint8Array([0xb0, 91, 127]))).toBe(true);
    expect(bridge.getStatus().selectedChannelIndex).toBe(1);
    expect(bridge.handleMidiMessage(new Uint8Array([0xb0, 92, 127]))).toBe(true);
    expect(chState[1].mute).toBe(true);
  });

  it('soporta botones directos WRITE/READ/TOUCH/LATCH, parámetros internos por modelo, perfiles e indicadores de feedback', () => {
    const { actions, chState, modelParams, getAutoState } = createExtendedMockActions();
    const bridge = new CaseMidiControllerBridge(actions);

    const sentPackets: Uint8Array[] = [];
    const mockIn: CaseMidiInputPortLike = {
      id: 'in-1',
      name: 'Portastudio FaderMix 8',
      manufacturer: 'CASE-Lab',
      state: 'connected',
      onmidimessage: null,
    };
    const mockOut: CaseMidiOutputPortLike = {
      id: 'out-1',
      name: 'Portastudio FaderMix 8',
      manufacturer: 'CASE-Lab',
      state: 'connected',
      send: (data) => {
        sentPackets.push(new Uint8Array(data));
      },
    };

    const customProfile: CaseMidiDeviceProfile = {
      id: 'fadermix-8',
      name: 'Portastudio FaderMix 8 Motorized',
      manufacturerPattern: 'CASE-Lab',
      deviceNamePattern: 'FaderMix',
      bankSize: 4,
      supportsFeedback: true,
      mappings: [
        { id: 'fm-fader1', cc: 16, target: 'ch:1:fader', label: 'F1', mode: 'continuous' },
        { id: 'fm-mute1', cc: 28, messageType: 'note', note: 28, target: 'ch:1:mute', label: 'M1', mode: 'toggle-on-high' },
        { id: 'fm-write', cc: 50, messageType: 'note', note: 50, target: 'automation:mode:write', label: 'WRITE', mode: 'trigger-on-high' },
        { id: 'fm-touch', cc: 51, messageType: 'note', note: 51, target: 'automation:mode:touch', label: 'TOUCH', mode: 'trigger-on-high' },
        { id: 'fm-play', cc: 52, messageType: 'note', note: 52, target: 'transport:play', label: 'PLAY', mode: 'trigger-on-high' },
        { id: 'fm-echo-rep', cc: 71, target: 'param:master:echoRepeat', label: 'Echo Repeat', mode: 'continuous' },
        { id: 'fm-eq-hz', cc: 72, target: 'param:ch:1:eqLowMidFreqHz', label: 'EQ Freq', mode: 'continuous' },
      ],
    };

    bridge.registerDeviceProfile(customProfile);
    bridge.attachExternalPorts([mockIn], [mockOut]);

    // Autodetección e identificación del dispositivo
    expect(bridge.getStatus().activeProfileId).toBe('fadermix-8');
    expect(bridge.getStatus().matchedDeviceName).toBe('Portastudio FaderMix 8');
    expect(bridge.getStatus().outputs).toHaveLength(1);

    // Botones directos WRITE y TOUCH
    expect(bridge.handleMidiMessage(new Uint8Array([0x90, 50, 127]))).toBe(true);
    expect(getAutoState().globalMode).toBe('write');
    expect(bridge.handleMidiMessage(new Uint8Array([0x90, 51, 127]))).toBe(true);
    expect(getAutoState().globalMode).toBe('touch');

    // Enlace a parámetro interno del modelo sin UI ('param:master:echoRepeat' y 'param:ch:1:eqLowMidFreqHz')
    expect(bridge.handleMidiMessage(new Uint8Array([0xb0, 71, 64]))).toBe(true);
    expect(modelParams['master:echoRepeat']).toBeGreaterThan(0.45);
    expect(bridge.handleMidiMessage(new Uint8Array([0xb0, 72, 127]))).toBe(true);
    expect(modelParams['ch:1:eqLowMidFreqHz']).toBeCloseTo(1500, 1);

    // Feedback bidireccional hacia LEDs y faders motorizados
    chState[0].fader = 0.8;
    chState[0].mute = true;
    bridge.handleMidiMessage(new Uint8Array([0x90, 52, 127])); // Play LED ON
    const deliveries = bridge.syncFeedbackToController(true);
    expect(deliveries).toBeGreaterThan(0);

    // Verificar que envió CC 16 (fader ~ 102), Note 28 ON (mute), Note 51 ON (TOUCH LED), Note 52 ON (PLAY LED)
    expect(sentPackets.some((p) => p[0] === 0xb0 && p[1] === 16 && p[2] >= 100)).toBe(true);
    expect(sentPackets.some((p) => p[0] === 0x90 && p[1] === 28 && p[2] === 127)).toBe(true);
    expect(sentPackets.some((p) => p[0] === 0x90 && p[1] === 51 && p[2] === 127)).toBe(true);
    expect(sentPackets.some((p) => p[0] === 0x90 && p[1] === 52 && p[2] === 127)).toBe(true);

    // Export / Import de perfil
    const exported = bridge.exportProfile('Mi Perfil Custom');
    expect(exported.mappings).toHaveLength(7);
    const bridge2 = new CaseMidiControllerBridge(actions);
    bridge2.importProfile(exported);
    expect(bridge2.getStatus().profileName).toBe('Mi Perfil Custom');
  });
});
