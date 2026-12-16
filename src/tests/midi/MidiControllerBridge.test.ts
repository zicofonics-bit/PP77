import { describe, expect, it, vi } from 'vitest';
import {
  applyMidiCalibration,
  CASE_FUTURE_CONTROLLER_PROFILE,
  CaseMidiControllerBridge,
  CaseMidiEngineActions,
  CaseMidiInputPortLike,
  CaseMidiOutputPortLike,
  invertMidiCalibration,
} from '../../midi/MidiControllerBridge';
import {
  clearMidiPersistedConfig,
  loadMidiPersistedConfig,
  parseMidiConfigJson,
  parseMidiProfileOrConfigJson,
  saveMidiPersistedConfig,
  serializeMidiConfigJson,
} from '../../midi/MidiPersistence';
import { AudioEngine } from '../../engine/AudioEngine';
import { describeAutomationTarget, type AutomationMode, type AutomationTargetKey } from '../../session/CaseAutomation';

function createMockActions(options?: { withAutomation?: boolean; channelCount?: number }) {
  const chCount = options?.channelCount ?? 6;
  const withAutomation = options?.withAutomation ?? true;
  const chState = Array.from({ length: chCount }, () => ({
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

  let masterFader = 0.7;
  let auxReturn = 0;
  let phonesLevel = 0.7;
  let transportState: 'STOP' | 'PLAY' | 'PAUSE' | 'FF' | 'REW' | 'RECORD' = 'STOP';
  let punchActive = false;
  let autoEnabled = false;
  let autoMode: AutomationMode = 'read';
  const paramStore: Record<string, number> = {};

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
      masterFader = v;
    }),
    setAuxReturnGain: vi.fn((v) => {
      auxReturn = v;
    }),
    setPhonesLevel: vi.fn((v) => {
      phonesLevel = v;
    }),
    ...(withAutomation
      ? {
          setAutomationTouch: vi.fn(),
          toggleAutomationEnabled: vi.fn(() => {
            autoEnabled = !autoEnabled;
          }),
          cycleAutomationMode: vi.fn(() => {
            const order: AutomationMode[] = ['off', 'read', 'write', 'touch', 'latch'];
            autoMode = order[(order.indexOf(autoMode) + 1) % order.length];
          }),
          setAutomationMode: vi.fn((m: AutomationMode) => {
            autoMode = m;
          }),
          getAutomationStateSnapshot: () => ({ enabled: autoEnabled, globalMode: autoMode }),
        }
      : {}),
    getTransportStateSnapshot: () => ({ state: transportState, punchActive }),
    getParameterValue: (target: AutomationTargetKey) => {
      if (target === 'master:fader') return masterFader;
      if (target === 'auxReturn:gain') return auxReturn;
      if (target === 'master:phonesLevel') return phonesLevel;
      return paramStore[target] ?? 0;
    },
    setParameterValue: vi.fn((target: AutomationTargetKey, v: number) => {
      paramStore[target] = v;
      return true;
    }),
    play: vi.fn(() => {
      transportState = 'PLAY';
    }),
    stop: vi.fn(() => {
      transportState = 'STOP';
      punchActive = false;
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
    togglePunch: vi.fn(() => {
      punchActive = !punchActive;
    }),
  };

  return {
    actions,
    chState,
    getMasterFader: () => masterFader,
    getTransportState: () => transportState,
    getAutoState: () => ({ enabled: autoEnabled, mode: autoMode }),
  };
}

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (k) => map.get(k) ?? null,
    key: (idx) => Array.from(map.keys())[idx] ?? null,
    removeItem: (k) => {
      map.delete(k);
    },
    setItem: (k, v) => {
      map.set(k, v);
    },
  };
}

describe('CaseMidiControllerBridge — Arquitectura MIDI preparada para Portastudios', () => {
  it('mapea CC 7-bit estándar de Portastudio: faders, pan center-detent, mute, master, pedal punch CC64 y transporte', () => {
    const { actions, chState } = createMockActions();
    const bridge = new CaseMidiControllerBridge(actions);

    // CC 16 (CH 1 Fader) = 127 -> 1.0
    expect(bridge.handleMidiMessage(new Uint8Array([0xb0, 16, 127]))).toBe(true);
    expect(chState[0].fader).toBeCloseTo(1, 3);

    // CC 22 (CH 1 Pan) = 64 -> center 0
    expect(bridge.handleMidiMessage(new Uint8Array([0xb0, 22, 64]))).toBe(true);
    expect(chState[0].pan).toBe(0);

    // CC 28 (CH 1 Mute) = 127 -> toggle true
    expect(bridge.handleMidiMessage(new Uint8Array([0xb0, 28, 127]))).toBe(true);
    expect(chState[0].mute).toBe(true);

    // CC 7 (Master) = 64 -> ~0.504
    expect(bridge.handleMidiMessage(new Uint8Array([0xb0, 7, 64]))).toBe(true);
    expect(actions.setMasterFader).toHaveBeenCalledTimes(1);

    // CC 64 (Sustain pedal Punch In/Out) = 127 -> togglePunch
    expect(bridge.handleMidiMessage(new Uint8Array([0xb0, 64, 127]))).toBe(true);
    expect(actions.togglePunch).toHaveBeenCalledTimes(1);

    // CC 109 (Automation toggle)
    expect(bridge.handleMidiMessage(new Uint8Array([0xb0, 109, 127]))).toBe(true);
    expect(actions.toggleAutomationEnabled).toHaveBeenCalledTimes(1);
  });

  it('procesa mensajes MMC SysEx de transporte y notas Touch-Fader de automatización', () => {
    const { actions } = createMockActions();
    const bridge = new CaseMidiControllerBridge(actions);

    expect(bridge.handleMidiMessage(new Uint8Array([0xf0, 0x7f, 0x7f, 0x06, 0x02, 0xf7]))).toBe(true);
    expect(actions.play).toHaveBeenCalledTimes(1);

    expect(bridge.handleMidiMessage(new Uint8Array([0xf0, 0x7f, 0x7f, 0x06, 0x01, 0xf7]))).toBe(true);
    expect(actions.stop).toHaveBeenCalledTimes(1);

    expect(bridge.handleMidiMessage(new Uint8Array([0xf0, 0x7f, 0x7f, 0x06, 0x06, 0xf7]))).toBe(true);
    expect(actions.startRecord).toHaveBeenCalledTimes(1);

    // Touch fader Note 104 ON / OFF
    expect(bridge.handleMidiMessage(new Uint8Array([0x90, 104, 127]))).toBe(true);
    expect(actions.setAutomationTouch).toHaveBeenCalledWith('ch:1:fader', true);
    expect(bridge.handleMidiMessage(new Uint8Array([0x80, 104, 0]))).toBe(true);
    expect(actions.setAutomationTouch).toHaveBeenCalledWith('ch:1:fader', false);
  });

  it('soporta MIDI Learn para reasignar CC y restablecimiento al mapa clásico', () => {
    const { actions, chState } = createMockActions();
    const bridge = new CaseMidiControllerBridge(actions);

    bridge.setLearnTarget('ch:2:fader');
    expect(bridge.getStatus().learnTarget).toBe('ch:2:fader');

    expect(bridge.handleMidiMessage(new Uint8Array([0xb0, 77, 100]))).toBe(true);
    expect(bridge.getStatus().learnTarget).toBeNull();

    expect(bridge.handleMidiMessage(new Uint8Array([0xb0, 77, 127]))).toBe(true);
    expect(chState[1].fader).toBeCloseTo(1, 3);

    bridge.resetDefaultMappings();
    expect(bridge.getStatus().mappings.some((m) => m.cc === 17 && m.target === 'ch:2:fader')).toBe(true);
  });

  it('soporta CC de 14 bits (MSB+LSB en cualquier orden) y Pitch Bend de 14 bits', () => {
    const { actions, chState } = createMockActions();
    const bridge = new CaseMidiControllerBridge(actions);

    bridge.upsertMapping({
      id: 'cc14-ch1',
      cc: 16,
      ccLsb: 48,
      target: 'ch:1:fader',
      label: 'CH1 14-bit',
      mode: 'continuous',
      calibration: { resolution: '14bit' },
    });

    // MSB primero, luego LSB fino sin reenviar MSB
    expect(bridge.handleMidiMessage(new Uint8Array([0xb0, 16, 64]))).toBe(true);
    expect(chState[0].fader).toBeCloseTo((64 << 7) / 16383, 5);
    expect(bridge.handleMidiMessage(new Uint8Array([0xb0, 48, 50]))).toBe(true);
    expect(chState[0].fader).toBeCloseTo(((64 << 7) | 50) / 16383, 5);

    // Pitch Bend 14-bit con centro exacto en 8192 y extremos 0 / 16383
    bridge.upsertMapping({
      id: 'pb-pan',
      cc: 0,
      messageType: 'pitch-bend',
      channel: 0,
      target: 'ch:2:pan',
      label: 'CH2 Pan PB',
      mode: 'continuous',
    });
    expect(bridge.handleMidiMessage(new Uint8Array([0xe0, 0x00, 0x40]))).toBe(true);
    expect(chState[1].pan).toBe(0);
    expect(bridge.handleMidiMessage(new Uint8Array([0xe0, 0x7f, 0x7f]))).toBe(true);
    expect(chState[1].pan).toBeCloseTo(1, 4);
    expect(bridge.handleMidiMessage(new Uint8Array([0xe0, 0x00, 0x00]))).toBe(true);
    expect(chState[1].pan).toBeCloseTo(-1, 4);
  });

  it('soporta encoders relativos (2s comp, binary offset, sign-bit) e inversión sin saltos ni oscilar', () => {
    const { actions, chState } = createMockActions();
    const bridge = new CaseMidiControllerBridge(actions);

    // Two's complement invertido: +1 step debe bajar en lugar de invertir 1-x
    chState[0].fader = 0.5;
    bridge.upsertMapping({
      id: 'rel-2s',
      cc: 70,
      ccEncoding: 'relative-twos-comp',
      target: 'ch:1:fader',
      label: 'Rel 2s',
      mode: 'continuous',
      calibration: { relativeStepScale: 0.05, invert: true, minNormalized: 0.1, maxNormalized: 0.9 },
    });
    expect(bridge.handleMidiMessage(new Uint8Array([0xb0, 70, 1]))).toBe(true);
    expect(chState[0].fader).toBeCloseTo(0.45, 4);
    expect(bridge.handleMidiMessage(new Uint8Array([0xb0, 70, 127]))).toBe(true); // -1 * -1 = +0.05
    expect(chState[0].fader).toBeCloseTo(0.5, 4);
    // Valor 64 no debe provocar salto brusco
    expect(bridge.handleMidiMessage(new Uint8Array([0xb0, 70, 64]))).toBe(true);
    expect(chState[0].fader).toBeCloseTo(0.5, 4);

    // Binary offset (64 = 0, 66 = +2, 62 = -2)
    chState[1].fader = 0.5;
    bridge.upsertMapping({
      id: 'rel-bin',
      cc: 71,
      ccEncoding: 'relative-binary-offset',
      target: 'ch:2:fader',
      label: 'Rel Bin',
      mode: 'continuous',
      calibration: { relativeStepScale: 0.025 },
    });
    expect(bridge.handleMidiMessage(new Uint8Array([0xb0, 71, 66]))).toBe(true);
    expect(chState[1].fader).toBeCloseTo(0.55, 4);
    expect(bridge.handleMidiMessage(new Uint8Array([0xb0, 71, 62]))).toBe(true);
    expect(chState[1].fader).toBeCloseTo(0.5, 4);

    // Sign bit (0x03 = +3, 0x42 = -2)
    chState[2].fader = 0.4;
    bridge.upsertMapping({
      id: 'rel-sign',
      cc: 72,
      ccEncoding: 'relative-sign-bit',
      target: 'ch:3:fader',
      label: 'Rel Sign',
      mode: 'continuous',
      calibration: { relativeStepScale: 0.05 },
    });
    expect(bridge.handleMidiMessage(new Uint8Array([0xb0, 72, 0x03]))).toBe(true);
    expect(chState[2].fader).toBeCloseTo(0.55, 4);
    expect(bridge.handleMidiMessage(new Uint8Array([0xb0, 72, 0x42]))).toBe(true);
    expect(chState[2].fader).toBeCloseTo(0.45, 4);
  });

  it('soporta Note On / Note Off (vel=0 y 0x80) en modos toggle, momentary y continuous', () => {
    const { actions, chState } = createMockActions();
    const bridge = new CaseMidiControllerBridge(actions);

    bridge.upsertMapping({
      id: 'note-momentary-mute',
      cc: 30,
      note: 30,
      messageType: 'note',
      target: 'ch:1:mute',
      label: 'Momentary Mute',
      mode: 'momentary',
    });
    expect(bridge.handleMidiMessage(new Uint8Array([0x90, 30, 100]))).toBe(true);
    expect(chState[0].mute).toBe(true);
    // Note On vel=0 equivale a Note Off
    expect(bridge.handleMidiMessage(new Uint8Array([0x90, 30, 0]))).toBe(true);
    expect(chState[0].mute).toBe(false);

    bridge.upsertMapping({
      id: 'note-vel-fader',
      cc: 31,
      note: 31,
      messageType: 'note',
      target: 'ch:2:fader',
      label: 'Vel Fader',
      mode: 'continuous',
    });
    expect(bridge.handleMidiMessage(new Uint8Array([0x90, 31, 64]))).toBe(true);
    expect(chState[1].fader).toBeCloseTo(64 / 127, 4);
    expect(bridge.handleMidiMessage(new Uint8Array([0x80, 31, 0]))).toBe(true);
    expect(chState[1].fader).toBe(0);
  });

  it('permite elegir entre modo Pickup y Actualización Inmediata sin saltos bruscos', () => {
    const { actions, chState } = createMockActions();
    const bridge = new CaseMidiControllerBridge(actions);

    chState[0].fader = 0.75;
    bridge.setDefaultTakeoverMode('pickup');
    expect(bridge.getStatus().defaultTakeoverMode).toBe('pickup');

    // HW empieza lejos (0.15) -> no salta
    expect(bridge.handleMidiMessage(new Uint8Array([0xb0, 16, 20]))).toBe(true);
    expect(chState[0].fader).toBeCloseTo(0.75, 4);
    expect(bridge.getStatus().pickupWaitingMappingIds).toContain('midi-ch1-fader');

    // HW cruza 0.75 (CC 96 ~ 0.756) -> engancha sin salto
    expect(bridge.handleMidiMessage(new Uint8Array([0xb0, 16, 96]))).toBe(true);
    expect(chState[0].fader).toBeCloseTo(96 / 127, 4);
    expect(bridge.getStatus().pickupWaitingMappingIds).not.toContain('midi-ch1-fader');

    // Si el software cambia externamente a 0.2, vuelve a esperar pickup antes de saltar
    chState[0].fader = 0.2;
    expect(bridge.handleMidiMessage(new Uint8Array([0xb0, 16, 98]))).toBe(true);
    expect(chState[0].fader).toBeCloseTo(0.2, 4);
    expect(bridge.getStatus().pickupWaitingMappingIds).toContain('midi-ch1-fader');

    // Cambiar a actualización inmediata aplica directamente
    bridge.setDefaultTakeoverMode('immediate');
    expect(bridge.handleMidiMessage(new Uint8Array([0xb0, 16, 110]))).toBe(true);
    expect(chState[0].fader).toBeCloseTo(110 / 127, 4);
  });

  it('calibra curvas (linear, log, exp, center-detent) e invierte simétricamente para feedback', () => {
    const curves = ['linear', 'logarithmic', 'exponential', 'center-detent'] as const;
    for (const curve of curves) {
      const cal = { curve, inputMin: 0.1, inputMax: 0.9, minNormalized: 0.05, maxNormalized: 0.95 };
      const forward = applyMidiCalibration(0.5, cal);
      const back = invertMidiCalibration(forward, cal);
      expect(back).toBeCloseTo(0.5, 3);
    }
  });

  it('selecciona puertos de entrada/salida, gestiona desconexión y reconexión conservando configuración y enviando feedback', () => {
    const { actions, chState } = createMockActions();
    const bridge = new CaseMidiControllerBridge(actions);

    const out1Packets: Uint8Array[] = [];
    const out2Packets: Uint8Array[] = [];
    const in1: CaseMidiInputPortLike = {
      id: 'in-1',
      name: 'Portastudio Ctrl A',
      manufacturer: 'CASE',
      state: 'connected',
      onmidimessage: null,
    };
    const in2: CaseMidiInputPortLike = {
      id: 'in-2',
      name: 'Other Ctrl B',
      manufacturer: 'Other',
      state: 'connected',
      onmidimessage: null,
    };
    const out1: CaseMidiOutputPortLike = {
      id: 'out-1',
      name: 'Portastudio Ctrl A',
      manufacturer: 'CASE',
      state: 'connected',
      send: (d) => out1Packets.push(new Uint8Array(d)),
    };
    const out2: CaseMidiOutputPortLike = {
      id: 'out-2',
      name: 'Other Ctrl B',
      manufacturer: 'Other',
      state: 'connected',
      send: (d) => out2Packets.push(new Uint8Array(d)),
    };

    bridge.upsertMapping({
      id: 'custom-f1',
      cc: 88,
      target: 'ch:1:fader',
      label: 'F1 Custom',
      mode: 'continuous',
      calibration: { curve: 'logarithmic', takeoverMode: 'pickup' },
    });
    bridge.attachExternalPorts([in1, in2], [out1, out2]);
    bridge.setSelectedInputPort('in-1');
    bridge.setSelectedOutputPort('out-1');

    // Solo in-1 tiene listener activo; in-2 fue desvinculado
    expect(in1.onmidimessage).not.toBeNull();
    expect(in2.onmidimessage).toBeNull();

    chState[0].fader = 0.6;
    out1Packets.length = 0;
    out2Packets.length = 0;
    bridge.syncFeedbackToController(true);
    expect(out1Packets.length).toBeGreaterThan(0);
    expect(out2Packets.length).toBe(0);

    // Desconexión física/manual NO destruye configuración ni perfil ni curvas
    bridge.disconnectWebMidi();
    expect(bridge.getStatus().active).toBe(false);
    expect(bridge.getStatus().mappings.find((m) => m.id === 'custom-f1')?.calibration?.curve).toBe('logarithmic');

    // Reconexión con nuevo port ID pero mismo fingerprint re-selecciona puerto y resincroniza feedback
    const out1ReconnectPackets: Uint8Array[] = [];
    const in1Reconnected: CaseMidiInputPortLike = {
      id: 'in-1-new-id',
      name: 'Portastudio Ctrl A',
      manufacturer: 'CASE',
      state: 'connected',
      onmidimessage: null,
    };
    const out1Reconnected: CaseMidiOutputPortLike = {
      id: 'out-1-new-id',
      name: 'Portastudio Ctrl A',
      manufacturer: 'CASE',
      state: 'connected',
      send: (d) => out1ReconnectPackets.push(new Uint8Array(d)),
    };
    bridge.attachExternalPorts([in1Reconnected, in2], [out1Reconnected, out2]);
    expect(bridge.getStatus().selectedInputId).toBe('in-1-new-id');
    expect(bridge.getStatus().selectedOutputId).toBe('out-1-new-id');
    expect(in1Reconnected.onmidimessage).not.toBeNull();
    expect(out1ReconnectPackets.length).toBeGreaterThan(0);
  });

  it('persiste asignaciones, perfiles, curvas, dispositivos y preferencias y funciona sin hardware conectado', () => {
    const storage = createMemoryStorage();
    const { actions } = createMockActions();
    const bridge1 = new CaseMidiControllerBridge(actions);

    bridge1.setDefaultTakeoverMode('pickup');
    bridge1.setBankSize(4);
    bridge1.setFeedbackEnabled(false);
    bridge1.upsertMapping({
      id: 'persisted-pan',
      cc: 89,
      target: 'ch:1:pan',
      label: 'Pan Persisted',
      mode: 'continuous',
      calibration: { curve: 'center-detent', invert: true, takeoverMode: 'pickup' },
    });
    const savedProfile = bridge1.saveCurrentAsProfile('Mi Controlador Portastudio', 'my-ctrl');
    expect(savedProfile.id).toBe('my-ctrl');

    const persisted = bridge1.exportPersistenceState();
    expect(saveMidiPersistedConfig(persisted, storage)).toBe(true);

    // Export / Import JSON
    const json = serializeMidiConfigJson(persisted);
    expect(parseMidiConfigJson(json)?.activeProfileId).toBe('my-ctrl');

    // Nueva instancia sin hardware conectado restaura toda la configuración
    const loaded = loadMidiPersistedConfig(storage);
    expect(loaded).not.toBeNull();
    const bridge2 = new CaseMidiControllerBridge(actions, loaded);
    const st2 = bridge2.getStatus();
    expect(st2.activeProfileId).toBe('my-ctrl');
    expect(st2.defaultTakeoverMode).toBe('pickup');
    expect(st2.bankSize).toBe(4);
    expect(st2.feedbackEnabled).toBe(false);
    expect(st2.mappings.find((m) => m.id === 'persisted-pan')?.calibration?.invert).toBe(true);

    clearMidiPersistedConfig(storage);
    expect(loadMidiPersistedConfig(storage)).toBeNull();
  });

  it('funciona de manera independiente sin sistema de automatización disponible', () => {
    const { actions, chState } = createMockActions({ withAutomation: false });
    const bridge = new CaseMidiControllerBridge(actions);

    expect(bridge.isAutomationAvailable()).toBe(false);
    expect(bridge.isTargetSupported('automation:toggle-enabled')).toBe(false);
    expect(bridge.isTargetSupported('ch:1:fader')).toBe(true);
    expect(bridge.listAssignableTargets().some((t) => t.group === 'automation')).toBe(false);

    expect(bridge.handleMidiMessage(new Uint8Array([0xb0, 16, 127]))).toBe(true);
    expect(chState[0].fader).toBeCloseTo(1, 3);
  });

  it('expone únicamente los parámetros reales de cada modelo en AudioEngine y modifica parámetros reales', async () => {
    const engineX15 = new AudioEngine(undefined, { machineId: 'fostex-x15' });
    const createEngineBridge = (engine: AudioEngine) =>
      new CaseMidiControllerBridge({
        getMachineId: () => engine.getSnapshot().hardwareConfig.identity.machineId,
        getChannelCount: () => engine.getSnapshot().session.mixer.channels.length,
        getTrackChannelCount: () => engine.getSnapshot().hardwareConfig.controls.trackCount,
        getHardwareParameterDescriptor: (target) =>
          describeAutomationTarget(target, engine.getSnapshot().universalRouting, engine.getSnapshot().hardwareConfig),
        getChannelState: (idx) => {
          const ch = engine.getSnapshot().session.mixer.channels[idx];
          return ch
            ? {
                fader: ch.fader,
                pan: ch.pan,
                mute: Boolean(ch.mute),
                solo: Boolean(ch.solo),
                auxGain: ch.auxGain,
                aux2Gain: ch.aux2Gain,
                trimDb: ch.trimDb,
                eqLowMidGainDb: ch.eqLowMidGainDb,
                eqMidHighGainDb: ch.eqMidHighGainDb,
                recArmed: Boolean(ch.recArmed),
              }
            : null;
        },
        setChannelFader: (i, v) => {
          engine.setAutomationTargetValue(`ch:${i + 1}:fader`, v);
        },
        setChannelPan: (i, v) => {
          engine.setAutomationTargetValue(`ch:${i + 1}:pan`, v);
        },
        setChannelMute: (i, v) => {
          engine.setAutomationTargetValue(`ch:${i + 1}:mute`, v ? 1 : 0);
        },
        setChannelSolo: (i, v) => {
          engine.setAutomationTargetValue(`ch:${i + 1}:solo`, v ? 1 : 0);
        },
        setChannelAux1: (i, v) => {
          engine.setAutomationTargetValue(`ch:${i + 1}:auxGain`, v);
        },
        setChannelAux2: (i, v) => {
          engine.setAutomationTargetValue(`ch:${i + 1}:aux2Gain`, v);
        },
        setChannelTrimDb: (i, v) => {
          engine.setAutomationTargetValue(`ch:${i + 1}:trimDb`, v);
        },
        setChannelEqLowGainDb: (i, v) => {
          engine.setAutomationTargetValue(`ch:${i + 1}:eqLowMidGainDb`, v);
        },
        setChannelEqHighGainDb: (i, v) => {
          engine.setAutomationTargetValue(`ch:${i + 1}:eqMidHighGainDb`, v);
        },
        toggleChannelRecArm: () => {},
        setMasterFader: (v) => engine.setMasterFader(v),
        setAuxReturnGain: (v) => engine.setAuxReturnGain(v),
        setPhonesLevel: (v) => engine.setPhonesLevel(v),
        listAutomatableTargets: () => engine.listAutomatableTargets(),
        getParameterValue: (t) => engine.getAutomationTargetValue(t),
        setParameterValue: (t, v) => engine.setAutomationTargetValue(t, v),
        play: () => {
          void engine.play();
        },
        stop: () => engine.stop(),
        pause: () => engine.pause(),
        rewind: () => engine.rewind(),
        fastForward: () => engine.fastForward(),
        zeroReturn: () => engine.zeroReturn(),
        startRecord: () => {},
        togglePunch: () => {},
      });

    // Fostex X-15: 2 canales, sin Pan/Mute/Solo/MasterFader, con MONMIX 1..4
    const bridgeX15 = createEngineBridge(engineX15);
    const x15Targets = bridgeX15.listAssignableTargets().map((t) => t.target);
    expect(x15Targets).toContain('ch:1:fader');
    expect(x15Targets).toContain('ch:2:fader');
    expect(x15Targets).toContain('param:monmix:1:gain');
    expect(x15Targets).not.toContain('ch:3:fader');
    expect(x15Targets).not.toContain('ch:1:pan');
    expect(x15Targets).not.toContain('ch:1:mute');
    expect(x15Targets).not.toContain('master:fader');

    // Control real sobre ch:1:fader y monmix:1:gain en AudioEngine
    bridgeX15.upsertMapping({
      id: 'x15-monmix1',
      cc: 80,
      target: 'param:monmix:1:gain',
      label: 'MONMIX 1',
      mode: 'continuous',
    });
    expect(bridgeX15.handleMidiMessage(new Uint8Array([0xb0, 80, 127]))).toBe(true);
    expect(engineX15.getAutomationTargetValue('monmix:1:gain')).toBeCloseTo(1, 3);
    // Enviar CC de Pan en X-15 es ignorado porque el modelo no posee Pan
    expect(bridgeX15.handleMidiMessage(new Uint8Array([0xb0, 22, 127]))).toBe(false);

    // Clarion 5500: actualiza xa5500.channels reales y GEQ
    const engineClarion = new AudioEngine(undefined, { machineId: 'clarion-5500' });
    const bridgeClarion = createEngineBridge(engineClarion);
    expect(bridgeClarion.handleMidiMessage(new Uint8Array([0xb0, 16, 127]))).toBe(true);
    expect(engineClarion.getClarion5500Extension().xa5500.channels[0].fader).toBeCloseTo(1, 3);
    await engineX15.dispose();
    await engineClarion.dispose();
  });

  it('auditoría reconexión: connectWebMidi repetido y onstatechange no duplican listeners y documentan sysex:false', async () => {
    const { actions } = createMockActions();
    const bridge = new CaseMidiControllerBridge(actions);
    bridge.upsertMapping({
      id: 'keep-custom-cc',
      cc: 74,
      target: 'ch:1:fader',
      label: 'Custom Fader 1',
      mode: 'continuous',
    });

    const inPort: CaseMidiInputPortLike = {
      id: 'usb-in-1',
      name: 'Portastudio Deck HW',
      manufacturer: 'CASE',
      state: 'connected',
      onmidimessage: null,
    };

    const access1 = {
      inputs: new Map([['usb-in-1', inPort]]),
      outputs: new Map(),
      onstatechange: null as (() => void) | null,
    };
    const access2 = {
      inputs: new Map([['usb-in-1', inPort]]),
      outputs: new Map(),
      onstatechange: null as (() => void) | null,
    };

    const requestSpy = vi
      .fn()
      .mockResolvedValueOnce(access1)
      .mockResolvedValueOnce(access2);
    const originalNav = globalThis.navigator;
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: { requestMIDIAccess: requestSpy },
    });

    try {
      const r1 = await bridge.connectWebMidi();
      expect(r1.ok).toBe(true);
      expect(requestSpy).toHaveBeenCalledWith({ sysex: false });
      expect(bridge.getStatus().sysexEnabled).toBe(false);

      // Segundo connectWebMidi sin disconnect previo debe limpiar el primer access
      const r2 = await bridge.connectWebMidi();
      expect(r2.ok).toBe(true);
      expect(access1.onstatechange).toBeNull();
      expect(access2.onstatechange).not.toBeNull();

      // Ciclo statechange
      access2.onstatechange?.();
      expect(bridge.getStatus().mappings.some((m) => m.id === 'keep-custom-cc')).toBe(true);

      // Un único mensaje MIDI debe disparar exactamente una llamada
      (actions.setChannelFader as ReturnType<typeof vi.fn>).mockClear();
      inPort.onmidimessage?.({ data: new Uint8Array([0xb0, 74, 100]) });
      expect(actions.setChannelFader).toHaveBeenCalledTimes(1);
    } finally {
      bridge.disconnectWebMidi();
      Object.defineProperty(globalThis, 'navigator', {
        configurable: true,
        value: originalNav,
      });
    }
  });

  it('auditoría cambio de máquina y pickup: limpia selección, desactiva controles incompatibles y evita saltos al cambiar de banco/máquina', async () => {
    const engine = new AudioEngine(undefined, { machineId: 'tascam-246' });
    const bridge = new CaseMidiControllerBridge({
      getMachineId: () => engine.getSnapshot().hardwareConfig.identity.machineId,
      getChannelCount: () => engine.getSnapshot().session.mixer.channels.length,
      getTrackChannelCount: () => engine.getSnapshot().hardwareConfig.controls.trackCount,
      getHardwareParameterDescriptor: (target) =>
        describeAutomationTarget(target, engine.getSnapshot().universalRouting, engine.getSnapshot().hardwareConfig),
      getChannelState: (idx) => {
        const ch = engine.getSnapshot().session.mixer.channels[idx];
        return ch
          ? {
              fader: ch.fader,
              pan: ch.pan,
              mute: Boolean(ch.mute),
              solo: Boolean(ch.solo),
              auxGain: ch.auxGain,
              aux2Gain: ch.aux2Gain,
              trimDb: ch.trimDb,
              eqLowMidGainDb: ch.eqLowMidGainDb,
              eqMidHighGainDb: ch.eqMidHighGainDb,
              recArmed: Boolean(ch.recArmed),
            }
          : null;
      },
      setChannelFader: (i, v) => {
        engine.setAutomationTargetValue(`ch:${i + 1}:fader`, v);
      },
      setChannelPan: (i, v) => {
        engine.setAutomationTargetValue(`ch:${i + 1}:pan`, v);
      },
      setChannelMute: (i, v) => {
        engine.setAutomationTargetValue(`ch:${i + 1}:mute`, v ? 1 : 0);
      },
      setChannelSolo: (i, v) => {
        engine.setAutomationTargetValue(`ch:${i + 1}:solo`, v ? 1 : 0);
      },
      setChannelAux1: (i, v) => {
        engine.setAutomationTargetValue(`ch:${i + 1}:auxGain`, v);
      },
      setChannelAux2: (i, v) => {
        engine.setAutomationTargetValue(`ch:${i + 1}:aux2Gain`, v);
      },
      setChannelTrimDb: (i, v) => {
        engine.setAutomationTargetValue(`ch:${i + 1}:trimDb`, v);
      },
      setChannelEqLowGainDb: (i, v) => {
        engine.setAutomationTargetValue(`ch:${i + 1}:eqLowMidGainDb`, v);
      },
      setChannelEqHighGainDb: (i, v) => {
        engine.setAutomationTargetValue(`ch:${i + 1}:eqMidHighGainDb`, v);
      },
      toggleChannelRecArm: () => {},
      setMasterFader: (v) => engine.setMasterFader(v),
      setAuxReturnGain: (v) => engine.setAuxReturnGain(v),
      setPhonesLevel: (v) => engine.setPhonesLevel(v),
      listAutomatableTargets: () => engine.listAutomatableTargets(),
      getParameterValue: (t) => engine.getAutomationTargetValue(t),
      setParameterValue: (t, v) => engine.setAutomationTargetValue(t, v),
      play: () => {
        void engine.play();
      },
      stop: () => engine.stop(),
      pause: () => engine.pause(),
      rewind: () => engine.rewind(),
      fastForward: () => engine.fastForward(),
      zeroReturn: () => engine.zeroReturn(),
      startRecord: () => {},
      togglePunch: () => {},
    });

    bridge.activateProfile(CASE_FUTURE_CONTROLLER_PROFILE.id);
    bridge.setDefaultTakeoverMode('pickup');
    bridge.setSelectedChannel(4);
    bridge.setBankOffset(2);

    // En Bank 2 (CH 3), enganchamos el fader 14-bit cerca de 0.85
    engine.setAutomationTargetValue('ch:3:fader', 0.85);
    expect(bridge.handleMidiMessage(new Uint8Array([0xb0, 16, 108]))).toBe(true); // ((108 << 7) | 0) / 16383 ≈ 0.8438
    expect(engine.getSnapshot().session.mixer.channels[2].fader).toBeCloseTo((108 << 7) / 16383, 4);

    // Cambiar de banco con CH 4 en 0.82 y enviar salto brusco hacia 0.55 NO debe cruzar falsamente ni saltar
    engine.setAutomationTargetValue('ch:4:fader', 0.82);
    bridge.setBankOffset(3);
    expect(bridge.handleMidiMessage(new Uint8Array([0xb0, 16, 70]))).toBe(true); // 0.551
    expect(engine.getSnapshot().session.mixer.channels[3].fader).toBeCloseTo(0.82, 2);
    expect(bridge.getStatus().pickupWaitingMappingIds).toContain('hw-bank1-fader');

    // Cambiar a Fostex X-15 (2 canales, sin Pan ni Mute ni Master)
    engine.selectMachine('fostex-x15');
    bridge.notifyMachineChanged();
    const stAfter = bridge.getStatus();
    expect(stAfter.selectedChannelIndex).toBeLessThan(2);
    expect(stAfter.bankOffset).toBeLessThan(2);
    expect(bridge.isTargetSupported('ch:1:pan')).toBe(false);
    expect(bridge.isTargetSupported('master:fader')).toBe(false);

    // En X-15 CH 1 está en 0.7: CC16=20 debe esperar pickup sin saltar
    engine.setAutomationTargetValue('ch:1:fader', 0.7);
    expect(bridge.handleMidiMessage(new Uint8Array([0xb0, 16, 20]))).toBe(true);
    expect(engine.getSnapshot().session.mixer.channels[0].fader).toBeCloseTo(0.7, 2);

    await engine.dispose();
  });

  it('auditoría feedback y faders motorizados: bloquea loopbacks síncronos y evita pelear con el motor durante Touch o ventana holdoff', () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
      const { actions, chState } = createMockActions();
      const bridge = new CaseMidiControllerBridge(actions);
      bridge.setMotorizedFeedbackHoldoffMs(150);

      const sentLog: number[][] = [];
      let loopbackPortRef: CaseMidiInputPortLike | null = null;
      const inLoop: CaseMidiInputPortLike = {
        id: 'loop-in',
        name: 'Motorized Fader',
        manufacturer: 'CASE',
        state: 'connected',
        onmidimessage: null,
      };
      loopbackPortRef = inLoop;
      const outLoop: CaseMidiOutputPortLike = {
        id: 'loop-out',
        name: 'Motorized Fader',
        manufacturer: 'CASE',
        state: 'connected',
        send: (data) => {
          const bytes = Array.from(data);
          sentLog.push(bytes);
          // Simula un loopback MIDI físico/virtual síncrono de vuelta hacia la entrada
          loopbackPortRef?.onmidimessage?.({ data: new Uint8Array(bytes) });
        },
      };

      bridge.attachExternalPorts([inLoop], [outLoop]);
      sentLog.length = 0;

      // 1. Feedback saliente no debe provocar reentrada en handleMidiMessage
      chState[0].fader = 0.4;
      bridge.syncFeedbackToController(true);
      expect(sentLog.some((m) => m[0] === 0xb0 && m[1] === 16)).toBe(true);
      expect(actions.setChannelFader).not.toHaveBeenCalled();

      // 2. Usuario toca físicamente el fader (Note 104 ON) y mueve CC 16
      sentLog.length = 0;
      inLoop.onmidimessage?.({ data: new Uint8Array([0x90, 104, 127]) });
      inLoop.onmidimessage?.({ data: new Uint8Array([0xb0, 16, 90]) });
      expect(chState[0].fader).toBeCloseTo(90 / 127, 3);

      // Sync no forzado inmediato (dentro de holdoff y con Touch activo) NO debe reenviar CC 16 al motor
      chState[0].fader = 0.8; // simula ligera deriva/cuantización
      bridge.syncFeedbackToController(false);
      expect(sentLog.some((m) => m[0] === 0xb0 && m[1] === 16)).toBe(false);

      // Incluso pasados 200 ms, mientras siga tocado (Touch ON), NO envía eco al fader motorizado
      vi.advanceTimersByTime(200);
      bridge.syncFeedbackToController(false);
      expect(sentLog.some((m) => m[0] === 0xb0 && m[1] === 16)).toBe(false);

      // Suelta Touch (Note 104 OFF): ahora una actualización del DAW/UI sí mueve el fader motorizado
      inLoop.onmidimessage?.({ data: new Uint8Array([0x80, 104, 0]) });
      bridge.syncFeedbackToController(false);
      expect(sentLog.some((m) => m[0] === 0xb0 && m[1] === 16)).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('auditoría rendimiento: syncFeedbackToController y snapshot consultan listAutomatableTargets como máximo una vez por pasada', () => {
    const base = createMockActions();
    const targetsList = Array.from({ length: 6 }, (_, i) => ({
      target: `ch:${i + 1}:fader` as AutomationTargetKey,
      meta: describeAutomationTarget(`ch:${i + 1}:fader` as AutomationTargetKey),
    }));
    const listSpy = vi.fn(() => targetsList);
    const bridge = new CaseMidiControllerBridge({
      ...base.actions,
      listAutomatableTargets: listSpy,
    });

    const out: CaseMidiOutputPortLike = {
      id: 'perf-out',
      name: 'Fast Ctrl',
      manufacturer: 'CASE',
      state: 'connected',
      send: () => {},
    };
    bridge.attachExternalPorts([], [out]);
    listSpy.mockClear();

    bridge.syncFeedbackToController(true);
    expect(listSpy).toHaveBeenCalledTimes(1);

    listSpy.mockClear();
    bridge.getFeedbackStateSnapshot();
    expect(listSpy).toHaveBeenCalledTimes(1);
  });

  it('auditoría persistencia: importar configuración o perfil externo conserva perfiles y puertos locales si los remotos no existen', () => {
    const { actions } = createMockActions();
    const bridge = new CaseMidiControllerBridge(actions);

    const localIn: CaseMidiInputPortLike = {
      id: 'local-in-1',
      name: 'Local Fader Box',
      manufacturer: 'CASE',
      state: 'connected',
      onmidimessage: null,
    };
    const localOut: CaseMidiOutputPortLike = {
      id: 'local-out-1',
      name: 'Local Fader Box',
      manufacturer: 'CASE',
      state: 'connected',
      send: () => {},
    };
    bridge.attachExternalPorts([localIn], [localOut]);
    bridge.setSelectedInputPort('local-in-1');
    bridge.setSelectedOutputPort('local-out-1');
    bridge.saveCurrentAsProfile('Mi Perfil Local', 'local-custom-profile');

    // Simula archivo JSON exportado desde otro estudio con otro controlador y IDs de puerto inexistentes aquí
    const remoteBridge = new CaseMidiControllerBridge(actions);
    remoteBridge.upsertMapping({
      id: 'remote-f1',
      cc: 91,
      target: 'ch:1:fader',
      label: 'Remote F1',
      mode: 'continuous',
    });
    const remoteProfile = remoteBridge.saveCurrentAsProfile('Controlador Estudio B', 'remote-ctrl-b');
    remoteBridge.setSelectedInputPort('nonexistent-remote-in');
    remoteBridge.setSelectedOutputPort('nonexistent-remote-out');
    const remoteConfig = remoteBridge.exportPersistenceState();

    // Importar config externa: conserva 'local-custom-profile' y mantiene 'local-in-1' / 'local-out-1'
    expect(bridge.importExternalConfig(remoteConfig)).toBe(true);
    const st = bridge.getStatus();
    expect(st.profiles.some((p) => p.id === 'local-custom-profile')).toBe(true);
    expect(st.profiles.some((p) => p.id === 'remote-ctrl-b')).toBe(true);
    expect(st.activeProfileId).toBe('remote-ctrl-b');
    expect(st.selectedInputId).toBe('local-in-1');
    expect(st.selectedOutputId).toBe('local-out-1');

    // También valida parseMidiProfileOrConfigJson para perfiles individuales
    const parsedStandalone = parseMidiProfileOrConfigJson(JSON.stringify(remoteProfile));
    expect(parsedStandalone?.kind).toBe('profile');
  });
});
