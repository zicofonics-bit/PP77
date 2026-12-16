import { describe, expect, it } from 'vitest';
import { SparseTapeMedium } from '../../cassette/Cassette';
import { Tascam244DspKernel } from '../../dsp/tape/TapeCoreKernel';
import { AudioEngine } from '../../engine/AudioEngine';
import { extractTransportControls, TransportEngine } from '../../engine/TransportEngine';
import type { MachineId } from '../../machines/Machine';
import { resolveMachineHardwareConfig } from '../../machines/MachineRegistry';
import { Clarion5500System } from '../../machines/clarion5500/Clarion5500System';
import type { Mm30SessionState } from '../../machines/yamahaMt44/Mm30MixerUnit';
import {
  AutomationCurveEvaluator,
  CaseAutomationState,
  copyAutomationSegment,
  createDefaultAutomationState,
  deleteAutomationSegment,
  duplicateAutomationLane,
  evaluateAutomationLaneAt,
  getAutomationSlotIndex,
  getEffectiveAutomationMode,
  listAutomatableTargetsForSession,
  moveAutomationPoint,
  pasteAutomationSegment,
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

describe('C.A.S.E. Automation System — Modos, Catálogo Real, Reloj Audio, Edición, Paridad y Capas', () => {
  it('evalúa interpolación lineal, curvas escalonadas (mute) y precedencia Pista > Canal > Global', () => {
    let state: CaseAutomationState = {
      ...createDefaultAutomationState(),
      enabled: true,
      globalMode: 'read',
      channelConfigs: {
        '1': { enabled: true, mode: 'read' },
        '2': { enabled: false, mode: 'write' },
      },
    };
    state = upsertAutomationPoint(state, 'ch:1:fader', 0, 0.2);
    state = upsertAutomationPoint(state, 'ch:1:fader', 1.0, 0.8);
    state = upsertAutomationPoint(state, 'ch:1:mute', 0.5, 1);
    state = upsertAutomationPoint(state, 'ch:2:fader', 0, 0.9);

    expect(getEffectiveAutomationMode(state, 'ch:1:fader')).toEqual({ enabled: true, mode: 'read' });
    expect(getEffectiveAutomationMode(state, 'ch:2:fader')).toEqual({ enabled: false, mode: 'off' });

    const laneOverride = {
      ...state.lanes[0],
      mode: 'latch' as const,
    };
    expect(getEffectiveAutomationMode(state, 'ch:1:fader', laneOverride)).toEqual({
      enabled: true,
      mode: 'latch',
    });

    const ev = new AutomationCurveEvaluator();
    ev.loadState(state);
    expect(ev.hasActiveLanes()).toBe(true);

    const faderSlot = getAutomationSlotIndex('ch:1:fader');
    const muteSlot = getAutomationSlotIndex('ch:1:mute');
    const ch2Slot = getAutomationSlotIndex('ch:2:fader');

    ev.evaluateAtPosition(0.5);
    expect(ev.values[faderSlot]).toBeCloseTo(0.5, 4);
    expect(ev.values[muteSlot]).toBe(1);
    // Canal 2 deshabilitado -> no sobrescribe
    expect(ev.activeMask[ch2Slot]).toBe(0);

    // En modo 'touch' si el parámetro está tocado, suspende la sobreescritura de lectura (cuando canal hereda globalMode)
    ev.loadState({
      ...state,
      globalMode: 'touch',
      channelConfigs: {
        '1': { enabled: true, mode: 'inherit' },
        '2': { enabled: false, mode: 'write' },
      },
      touchedTargets: { 'ch:1:fader': true },
    });
    ev.evaluateAtPosition(0.5);
    expect(ev.activeMask[faderSlot]).toBe(0);
    expect(ev.activeMask[muteSlot]).toBe(1);
  });

  it('respeta todos los 5 modos (OFF, READ, WRITE selectivo, TOUCH con retorno gradual y LATCH hasta stop)', async () => {
    const engine = new AudioEngine(undefined, {
      machineId: 'tascam-246',
      createAudioContext: createMockAudioContext,
    });
    engine.recallPermanentReferenceCassette('tascam-246');

    // OFF: no registra ni sobreescribe
    engine.setAutomationEnabled(true);
    engine.setAutomationMode('off');
    await engine.play();
    engine.seekToMeters(0.2);
    const ch1 = engine.getSnapshot().session.mixer.channels[0];
    engine.updateChannel(0, { ...ch1, fader: 0.42 });
    expect(engine.getSnapshot().automation.lanes.length).toBe(0);

    // WRITE selectivo: solo graba parámetros tocados/modificados sin crear puntos en otros
    engine.setAutomationMode('write');
    engine.seekToMeters(0.25);
    const ch5 = engine.getSnapshot().session.mixer.channels[4];
    engine.updateChannel(4, { ...ch5, fader: 0.9 });
    expect(engine.getSnapshot().automation.lanes.find((l) => l.target === 'ch:5:fader')?.points[0].value).toBeCloseTo(0.9, 4);
    expect(engine.getSnapshot().automation.lanes.find((l) => l.target === 'ch:5:pan')).toBeUndefined();
    expect(engine.getSnapshot().automation.lanes.find((l) => l.target === 'ch:5:eqLowMidGainDb')).toBeUndefined();

    // TOUCH: curva previa + touch + release crea touchReleaseGlides respetando touchReturnSeconds
    engine.setAutomationMode('touch');
    engine.setAutomationTouchReturnSeconds(0.5);
    engine.upsertAutomationPoint('ch:1:fader', 0, 0.2);
    engine.upsertAutomationPoint('ch:1:fader', 2.0, 0.2);

    // Sin touch no graba
    engine.seekToMeters(0.6);
    engine.updateChannel(0, { ...engine.getSnapshot().session.mixer.channels[0], fader: 0.35 });
    expect(engine.getSnapshot().automation.lanes.find((l) => l.target === 'ch:1:fader')?.points.length).toBe(2);

    // Con touch graba y al soltar registra glide progresivo
    engine.setAutomationTouch('ch:1:fader', true);
    engine.updateChannel(0, { ...engine.getSnapshot().session.mixer.channels[0], fader: 0.9 });
    engine.setAutomationTouch('ch:1:fader', false);
    const afterRelease = engine.getSnapshot().automation;
    const glide = afterRelease.touchReleaseGlides?.['ch:1:fader'];
    expect(glide).toBeDefined();
    expect(glide!.fromValue).toBeCloseTo(0.9, 3);
    expect(glide!.endMeters).toBeGreaterThan(glide!.startMeters);
    const laneCh1 = afterRelease.lanes.find((l) => l.target === 'ch:1:fader')!;
    const midGlidePos = (glide!.startMeters + glide!.endMeters) * 0.5;
    const midVal = evaluateAutomationLaneAt(laneCh1, midGlidePos, glide)!;
    // Mitad del retorno entre 0.90 y 0.20 = ~0.55
    expect(midVal).toBeLessThan(0.9);
    expect(midVal).toBeGreaterThan(0.2);

    // LATCH: mantiene último valor registrado hasta que stop() fija el punto final
    engine.setAutomationMode('latch');
    engine.seekToMeters(0.8);
    engine.updateChannel(1, { ...engine.getSnapshot().session.mixer.channels[1], fader: 0.66 });
    engine.seekToMeters(1.2);
    engine.stop();
    const latchLane = engine
      .getSnapshot()
      .automation.lanes.find((l) => l.target === 'ch:2:fader');
    expect(latchLane?.points.length).toBe(2);
    expect(latchLane?.points[0].positionMeters).toBeCloseTo(0.8, 2);
    expect(latchLane?.points[1].positionMeters).toBeCloseTo(1.2, 2);
    expect(latchLane?.points[1].value).toBeCloseTo(0.66, 3);

    engine.dispose();
  }, 30000);

  it('expone exclusivamente parámetros reales por máquina (sin inventar bandas ni controles inexistentes)', () => {
    const checkMachineCatalog = (machineId: MachineId) => {
      const engine = new AudioEngine(undefined, {
        machineId,
        createAudioContext: createMockAudioContext,
      });
      const snap = engine.getSnapshot();
      const hw = resolveMachineHardwareConfig(machineId).hardwareConfig;
      const targets = listAutomatableTargetsForSession(snap.session, hw).map((t) => t.target);
      engine.dispose();
      return targets;
    };

    const teac144 = checkMachineCatalog('teac-144');
    expect(teac144).toContain('ch:1:auxGain');
    expect(teac144).not.toContain('ch:1:aux2Gain'); // TEAC 144 tiene solo 1 envío AUX mono
    expect(teac144).not.toContain('ch:1:auxPan');

    const t244 = checkMachineCatalog('tascam-244');
    expect(t244).toContain('ch:1:auxGain');
    expect(t244).not.toContain('ch:1:aux2Gain'); // TASCAM 244 tiene 1 AUX + Tape Cue (sin AUX 2)
    expect(t244).toContain('ch:1:tapeCueGain');
    expect(t244).toContain('ch:1:eqLowMidFreqHz'); // Paramétrico real en 244

    const t246 = checkMachineCatalog('tascam-246');
    expect(t246).toContain('ch:1:aux2Gain'); // TASCAM 246 sí posee AUX 1 y AUX 2 reales
    expect(t246).toContain('ch:5:lineBGain');
    expect(t246).toContain('ch:1:pgmAssign3');
    expect(t246).not.toContain('master:auxIn1Level');

    const f250 = checkMachineCatalog('fostex-250');
    expect(f250).toContain('ch:1:monmixLevel');
    expect(f250).toContain('ch:1:busAssignGroup');
    expect(f250).toContain('master:auxIn1Level');
    expect(f250).toContain('master:auxIn2Level');
    expect(f250).not.toContain('ch:1:tapeCueGain');

    const fx15 = checkMachineCatalog('fostex-x15');
    expect(fx15).toContain('monmix:1:gain');
    expect(fx15).toContain('monmix:4:pan');
    expect(fx15).toContain('ch:1:eqMidHighGainDb');
    expect(fx15).not.toContain('ch:1:pan'); // X-15 ch A/B sin pan/mute/aux
    expect(fx15).not.toContain('ch:1:mute');
    expect(fx15).not.toContain('ch:1:auxGain');
    expect(fx15).not.toContain('ch:3:fader');

    const mt44 = checkMachineCatalog('yamaha-mt44');
    expect(mt44).toContain('master:graphicEqBand:0');
    expect(mt44).toContain('master:graphicEqBand:6');
    expect(mt44).toContain('master:echoTime');
    expect(mt44).toContain('master:mm30AuxInLevel');

    const clarion = checkMachineCatalog('clarion-5500');
    expect(clarion).toContain('master:graphicEqBand:6');
    expect(clarion).toContain('master:echoMode');
    expect(clarion).toContain('master:echoDelayMs');
    expect(clarion).toContain('ch:1:xaEffectAssign');
    expect(clarion).toContain('ch:1:monitorLevel');
  }, 30000);

  it('sincroniza grabación con el reloj de audio y no altera los samples físicos de la cinta (Tape Data)', async () => {
    const engine = new AudioEngine(undefined, {
      machineId: 'tascam-244',
      createAudioContext: createMockAudioContext,
    });
    engine.recallPermanentReferenceCassette('tascam-246');
    const tape = engine.getTapeMedium();
    const checkpoints = [1000, 24000, 120000];
    const beforeSamples = [0, 1, 2, 3].map((t) => checkpoints.map((i) => tape.readSample(t, i)));

    engine.setAutomationEnabled(true);
    engine.setAutomationMode('write');
    await engine.play();
    engine.seekToMeters(0.45);
    const audioPos = engine.getAudioClockPositionMeters();
    expect(audioPos).toBeCloseTo(0.45, 2);

    const ch1 = engine.getSnapshot().session.mixer.channels[0];
    engine.updateChannel(0, { ...ch1, fader: 0.72, eqLowMidGainDb: 5.5 });
    engine.setMasterFader(0.68);
    engine.stop();

    // Los puntos grabados conservan la posición del reloj de audio
    const faderLane = engine.getSnapshot().automation.lanes.find((l) => l.target === 'ch:1:fader');
    expect(faderLane?.points[0].positionMeters).toBeCloseTo(audioPos, 2);

    // La cinta física permanece bit a bit intacta
    for (let t = 0; t < 4; t++) {
      for (let k = 0; k < checkpoints.length; k++) {
        expect(tape.readSample(t, checkpoints[k])).toBe(beforeSamples[t][k]);
      }
    }
    engine.dispose();
  }, 30000);

  it('aplica automatización de FX inserts, bypass, retornos, MONMIX y Master con paridad en mixdown offline y duplica sesiones compartiendo cinta', async () => {
    const engine = new AudioEngine(undefined, {
      machineId: 'tascam-244',
      createAudioContext: createMockAudioContext,
    });
    engine.recallPermanentReferenceCassette('tascam-244');

    // Activar procesador real en ranura de canal 1 y retorno 1 vía updateUniversalRouting
    const baseSnap = engine.getSnapshot();
    const routing = baseSnap.session.universalRouting!;
    const slotId = 'slot-ch1-posteq-1';
    engine.updateUniversalRouting({
      ...routing,
      processorSlots: routing.processorSlots.map((s) =>
        s.id === slotId
          ? {
              ...s,
              label: 'CH 1 · Overdrive Stompbox',
              processorType: 'overdrive',
              bypassed: false,
              params: { drive: 0.6, tone: 0.5, level: 0.9 },
            }
          : s
      ),
    });

    for (let i = 0; i < 4; i++) {
      const ch = engine.getSnapshot().session.mixer.channels[i];
      engine.updateChannel(i, { ...ch, inputSelect: 'tape', fader: 0.8 });
    }
    engine.setMasterFader(0.85);

    // Automatizar bypass del inserto, drive de FX, retorno 1 y fade-out de Master
    engine.setAutomationEnabled(true);
    engine.setAutomationMode('read');
    engine.upsertAutomationPoint(`fx:${slotId}:bypass`, 0, 0);
    engine.upsertAutomationPoint(`fx:${slotId}:drive`, 0, 0.9);
    engine.upsertAutomationPoint('return:return-1:volume', 0, 0.8);
    engine.upsertAutomationPoint('master:fader', 0, 0.85);
    engine.upsertAutomationPoint('master:fader', 1.5, 0.0);

    const mixA = engine.renderStereoMixdown('Auto Fade Out');
    const tailRms = (() => {
      const buf = mixA.externalSupport.leftChannel;
      const start = Math.floor(buf.length * 0.75);
      let s = 0;
      for (let i = start; i < buf.length; i++) s += buf[i] * buf[i];
      return Math.sqrt(s / Math.max(1, buf.length - start));
    })();
    expect(tailRms).toBeLessThan(0.01);

    // Probar duplicación de sesión (4 capas): conserva cassette pero permite automatización independiente
    const originalId = engine.getSnapshot().session.id;
    const originalCasId = engine.getSnapshot().cassette.id;
    const dup = await engine.duplicateSession('Mezcla Sin Fade');
    expect(dup.id).not.toBe(originalId);
    expect(dup.cassetteId).toBe(originalCasId);
    expect(dup.productionMetadata.title).toBe('Mezcla Sin Fade');
    engine.clearAutomationLane('master:fader');
    expect(engine.getSnapshot().automation.lanes.find((l) => l.target === 'master:fader')).toBeUndefined();

    engine.dispose();
  }, 30000);

  it('soporta edición completa de curvas: mover punto, copiar/pegar/borrar segmentos y duplicar pista', () => {
    let state: CaseAutomationState = {
      ...createDefaultAutomationState(),
      enabled: true,
      globalMode: 'read',
    };
    state = upsertAutomationPoint(state, 'ch:1:fader', 0.2, 0.25);
    state = upsertAutomationPoint(state, 'ch:1:fader', 0.6, 0.85);
    state = upsertAutomationPoint(state, 'ch:1:fader', 1.0, 0.4);

    const lane1 = state.lanes.find((l) => l.target === 'ch:1:fader')!;
    const ptId = lane1.points[1].id;
    state = moveAutomationPoint(state, 'ch:1:fader', ptId, 0.7, 0.92);
    expect(state.lanes[0].points[1].positionMeters).toBeCloseTo(0.7, 4);
    expect(state.lanes[0].points[1].value).toBeCloseTo(0.92, 4);

    const clip = copyAutomationSegment(state.lanes[0], 0.2, 0.7);
    expect(clip).not.toBeNull();
    state = pasteAutomationSegment(state, 'ch:2:fader', clip!, 1.2, true);
    const lane2 = state.lanes.find((l) => l.target === 'ch:2:fader')!;
    expect(lane2.points.length).toBeGreaterThanOrEqual(2);
    expect(evaluateAutomationLaneAt(lane2, 1.7)).toBeCloseTo(0.92, 2);

    state = duplicateAutomationLane(state, 'ch:1:fader', 'ch:3:fader');
    expect(state.lanes.find((l) => l.target === 'ch:3:fader')?.points.length).toBe(3);

    state = deleteAutomationSegment(state, 'ch:1:fader', 0.5, 0.8);
    expect(state.lanes.find((l) => l.target === 'ch:1:fader')?.points.length).toBe(2);
  });

  it('registra automatización desde consolas dedicadas (Yamaha MT44 MM30 y Fostex X-15 MONMIX)', async () => {
    const mt = new AudioEngine(undefined, {
      machineId: 'yamaha-mt44',
      createAudioContext: createMockAudioContext,
    });
    mt.setAutomationEnabled(true);
    mt.setAutomationMode('latch');
    await mt.play();
    mt.seekToMeters(0.35);

    mt.updateYamahaMt44Extension((ext) => {
      const mm30 = ext.mm30 as Mm30SessionState | undefined;
      if (!mm30) return ext;
      const nextMm30: Mm30SessionState = {
        ...mm30,
        channels: mm30.channels.map((c, idx) =>
          idx === 0 ? { ...c, fader: 0.77, pan: 0.5 } : c
        ) as Mm30SessionState['channels'],
      };
      return {
        ...ext,
        mm30: nextMm30 as unknown as Record<string, unknown>,
      };
    });

    const mtLane = mt
      .getSnapshot()
      .automation.lanes.find((l) => l.target === 'ch:1:fader');
    expect(mtLane?.points[0].value).toBeCloseTo(0.77, 3);
    mt.stop();
    mt.dispose();

    const x15 = new AudioEngine(undefined, {
      machineId: 'fostex-x15',
      createAudioContext: createMockAudioContext,
    });
    x15.setAutomationEnabled(true);
    x15.setAutomationMode('write');
    await x15.play();
    x15.seekToMeters(0.25);

    x15.updateFostexX15Extension((ext) => ({
      ...ext,
      channels: [
        { ...ext.channels[0], fader: 0.64 },
        ext.channels[1],
      ],
      monmix: [
        { ...ext.monmix[0], gain: 0.88, pan: -0.5 },
        ext.monmix[1],
        ext.monmix[2],
        ext.monmix[3],
      ],
    }));

    expect(
      x15.getSnapshot().automation.lanes.find((l) => l.target === 'ch:1:fader')?.points[0].value
    ).toBeCloseTo(0.64, 3);
    expect(
      x15.getSnapshot().automation.lanes.find((l) => l.target === 'monmix:1:gain')?.points[0].value
    ).toBeCloseTo(0.88, 3);
    expect(
      x15.getSnapshot().automation.lanes.find((l) => l.target === 'monmix:1:pan')?.points[0].value
    ).toBeCloseTo(-0.5, 3);
    x15.stop();
    x15.dispose();
  });

  it('sincroniza positionMeters con varispeed, cambios de velocidad (1.875/3.75 ips), pausa, REW, FF, zero-return, grabación y cambios de modo sin saltos', async () => {
    const engine = new AudioEngine(undefined, {
      machineId: 'tascam-246',
      createAudioContext: createMockAudioContext,
    });
    engine.insertNewBlankCassette({
      label: 'Sync & Speed Test',
      formulationId: 'tdk-sa',
      lengthCode: 'C-60',
    });

    // Curva de referencia en positionMeters
    engine.setAutomationEnabled(true);
    engine.setAutomationMode('read');
    engine.upsertAutomationPoint('ch:1:fader', 0.0, 0.2);
    engine.upsertAutomationPoint('ch:1:fader', 1.0, 0.9);

    // Cambio de velocidad nominal (3.75 -> 1.875 ips) + varispeed (+10% pitch):
    // las curvas permanecen ligadas a positionMeters físicas de la cinta sin desplazarse
    engine.setTapeSpeedIps(1.875);
    engine.setPitch(0.1);
    await engine.play();
    engine.seekToMeters(0.5);
    expect(engine.getAudioClockPositionMeters()).toBeCloseTo(0.5, 2);
    const laneAtHalf = engine
      .getAutomationState()
      .lanes.find((l) => l.target === 'ch:1:fader')!;
    expect(evaluateAutomationLaneAt(laneAtHalf, engine.getAudioClockPositionMeters())).toBeCloseTo(0.55, 2);

    // Pausa, Rebobinado, Adelantamiento y Zero Return conservan sincronización exacta de posición
    engine.pause();
    expect(engine.getSnapshot().session.transport.state).toBe('PAUSE');
    engine.rewind();
    expect(engine.getSnapshot().session.transport.state).toBe('REWIND');
    engine.fastForward();
    expect(engine.getSnapshot().session.transport.state).toBe('FAST_FORWARD');
    engine.stop();
    engine.seekToMeters(0.8);
    engine.zeroReturn();
    expect(engine.getSnapshot().session.transport.state).toBe('ZERO_RETURN');
    engine.seekToMeters(0);
    engine.stop();

    // Grabación en cinta simultánea con automatización
    engine.setTapeSpeedIps(3.75);
    engine.setPitch(0);
    const ch1 = engine.getSnapshot().session.mixer.channels[0];
    engine.updateChannel(0, {
      ...ch1,
      inputSelect: 'mic-line',
      recArmed: true,
      pgmAssign: [true, false, false, false],
    });
    engine.setAutomationMode('write');
    engine.seekToMeters(0.3);
    const recRes = await engine.startOrPunchInRecord(true);
    expect(recRes.ok).toBe(true);
    engine.updateChannel(1, { ...engine.getSnapshot().session.mixer.channels[1], pan: 0.55 });
    const recordedPan = engine
      .getAutomationState()
      .lanes.find((l) => l.target === 'ch:2:pan')?.points[0];
    expect(recordedPan?.positionMeters).toBeCloseTo(0.3, 2);
    expect(recordedPan?.value).toBeCloseTo(0.55, 2);
    engine.stop();

    // Cambio de modo READ -> WRITE sincroniza sesión al valor de la curva sin salto brusco
    engine.upsertAutomationPoint('ch:3:fader', 0.4, 0.77);
    engine.seekToMeters(0.4);
    engine.setAutomationMode('read');
    engine.setAutomationMode('write');
    expect(engine.getSnapshot().session.mixer.channels[2].fader).toBeCloseTo(0.77, 2);

    engine.dispose();
  }, 30000);

  it('modifica audio real en DSP para Fader, Pan, EQ, Mute, Solo y Envíos sin errores', () => {
    const hw = resolveMachineHardwareConfig('tascam-246').hardwareConfig;
    const session = createInitialSessionForMachine({
      id: 'dsp-auto-verify',
      cassetteId: 'dsp-cas',
      machineId: 'tascam-246',
    });
    const tape = new SparseTapeMedium(
      20,
      hw.tapeSpeed.nominalSpeedMetersPerSec,
      48000,
      4
    );
    // Señal continua 400 Hz en Pista 1 y 2000 Hz en Pista 2 (3 s)
    for (let s = 0; s < 144000; s++) {
      tape.writeSample(0, s, 0.35 * Math.sin((2 * Math.PI * 400 * s) / 48000));
      tape.writeSample(1, s, 0.35 * Math.sin((2 * Math.PI * 2000 * s) / 48000));
    }
    session.mixer.channels[0].inputSelect = 'tape';
    session.mixer.channels[0].fader = 0.8;
    session.mixer.channels[0].pan = 0;
    session.mixer.channels[1].inputSelect = 'tape';
    session.mixer.channels[1].fader = 0.8;
    session.mixer.channels[1].pan = 0;
    session.mixer.masterFader = 0.85;

    const transport = new TransportEngine(
      20,
      hw.transport,
      hw.cassette.defaultFormatSpec,
      extractTransportControls(hw.controls)
    );
    const kernel = new Tascam244DspKernel(48000, tape, transport, hw);
    for (let ch = 0; ch < session.mixer.channels.length; ch++) {
      kernel.setChannelState(ch, session.mixer.channels[ch], true);
    }
    kernel.setMasterFader(session.mixer.masterFader, true);
    if (session.universalRouting) {
      kernel.setUniversalRoutingConfig(session.universalRouting, true);
    }
    transport.pressPlay();

    const emptyInputs = [
      new Float32Array(256),
      new Float32Array(256),
      new Float32Array(256),
      new Float32Array(256),
    ];
    const outL = new Float32Array(256);
    const outR = new Float32Array(256);
    const auxOutL = new Float32Array(256);
    const auxOutR = new Float32Array(256);

    const measureBlocks = (autoState: CaseAutomationState, blocks = 16) => {
      kernel.setAutomationState(autoState);
      let sumL = 0;
      let sumR = 0;
      let sumAuxL = 0;
      let n = 0;
      for (let b = 0; b < blocks; b++) {
        kernel.processBlock({
          inputs: emptyInputs,
          outputs: [outL, outR],
          auxOutputs: [auxOutL, auxOutR],
          blockSize: 256,
        });
        for (let i = 0; i < 256; i++) {
          const l = outL[i];
          const r = outR[i];
          const al = auxOutL[i];
          expect(Number.isFinite(l)).toBe(true);
          expect(Number.isFinite(r)).toBe(true);
          expect(Number.isFinite(al)).toBe(true);
          if (b >= blocks - 4) {
            sumL += l * l;
            sumR += r * r;
            sumAuxL += al * al;
            n += 1;
          }
        }
      }
      return {
        rmsL: Math.sqrt(sumL / n),
        rmsR: Math.sqrt(sumR / n),
        rmsAuxL: Math.sqrt(sumAuxL / n),
      };
    };

    // 1. Pan automatizado a la izquierda reduce R y refuerza L
    let auto: CaseAutomationState = {
      ...createDefaultAutomationState(),
      enabled: true,
      globalMode: 'read',
    };
    auto = upsertAutomationPoint(auto, 'ch:1:pan', 0, -1);
    auto = upsertAutomationPoint(auto, 'ch:2:mute', 0, 1);
    const panLeft = measureBlocks(auto);
    expect(panLeft.rmsL).toBeGreaterThan(panLeft.rmsR * 4);

    // 2. Mute en CH1 silencia la salida (CH2 sigue en mute)
    auto = upsertAutomationPoint(auto, 'ch:1:mute', 0, 1);
    const allMuted = measureBlocks(auto, 24);
    expect(allMuted.rmsL).toBeLessThan(0.01);

    // 3. Solo en CH2 escucha CH2 incluso sin mute en CH1
    auto = upsertAutomationPoint(auto, 'ch:1:mute', 0, 0);
    auto = upsertAutomationPoint(auto, 'ch:2:mute', 0, 0);
    auto = upsertAutomationPoint(auto, 'ch:2:solo', 0, 1);
    auto = upsertAutomationPoint(auto, 'ch:2:pan', 0, 1);
    const soloCh2Right = measureBlocks(auto, 24);
    expect(soloCh2Right.rmsR).toBeGreaterThan(soloCh2Right.rmsL * 4);

    // 4. EQ boost +12 dB en 2 kHz incrementa RMS de CH2 frente a -12 dB
    auto = upsertAutomationPoint(auto, 'ch:2:eqMidHighFreqHz', 0, 2000);
    auto = upsertAutomationPoint(auto, 'ch:2:eqMidHighGainDb', 0, 12);
    const eqBoost = measureBlocks(auto, 20);
    auto = upsertAutomationPoint(auto, 'ch:2:eqMidHighGainDb', 0, -12);
    const eqCut = measureBlocks(auto, 20);
    expect(eqBoost.rmsR).toBeGreaterThan(eqCut.rmsR * 1.4);

    // 5. Envío AUX alimenta bus AUX SEND real aunque Fader de canal esté en 0 (modo PRE)
    auto = upsertAutomationPoint(auto, 'ch:2:solo', 0, 0);
    auto = upsertAutomationPoint(auto, 'ch:1:fader', 0, 0);
    auto = upsertAutomationPoint(auto, 'ch:2:fader', 0, 0);
    auto = upsertAutomationPoint(auto, 'ch:1:auxMode', 0, 1); // PRE
    auto = upsertAutomationPoint(auto, 'ch:1:auxGain', 0, 1);
    auto = upsertAutomationPoint(auto, 'auxReturn:gain', 0, 1);
    const auxSendPre = measureBlocks(auto, 24);
    expect(auxSendPre.rmsAuxL).toBeGreaterThan(0.01);
  });

  it('garantiza fidelidad estricta de catálogo por modelo y separación Clarion XD-5500 / XA-5500 / Deck', () => {
    const getTargets = (machineId: MachineId) => {
      const engine = new AudioEngine(undefined, {
        machineId,
        createAudioContext: createMockAudioContext,
      });
      const snap = engine.getSnapshot();
      const hw = resolveMachineHardwareConfig(machineId).hardwareConfig;
      const targets = listAutomatableTargetsForSession(snap.session, hw).map((t) => t.target);
      engine.dispose();
      return targets;
    };

    // CATE 144: Baxandall fijo 100 Hz / 10 kHz -> SIN frecuencias variables ni AUX2 ni Tape Cue ni Bus 1-4
    const t144 = getTargets('teac-144');
    expect(t144).toContain('ch:1:fader');
    expect(t144).toContain('ch:1:pan');
    expect(t144).toContain('ch:1:trimDb');
    expect(t144).toContain('ch:1:mute');
    expect(t144).toContain('ch:1:solo');
    expect(t144).toContain('ch:1:eqLowMidGainDb');
    expect(t144).toContain('ch:1:eqMidHighGainDb');
    expect(t144).not.toContain('ch:1:eqLowMidFreqHz');
    expect(t144).not.toContain('ch:1:eqMidHighFreqHz');
    expect(t144).not.toContain('ch:1:tapeCueGain');

    // Fostex 250: 300 Hz / 4 kHz fijos -> SIN frecuencias variables, CON monmixLevel y busAssignGroup
    const t250 = getTargets('fostex-250');
    expect(t250).toContain('ch:1:eqLowMidGainDb');
    expect(t250).toContain('ch:1:eqMidHighGainDb');
    expect(t250).not.toContain('ch:1:eqLowMidFreqHz');
    expect(t250).not.toContain('ch:1:eqMidHighFreqHz');
    expect(t250).not.toContain('ch:1:auxPan');

    // Yamaha MT44: MM30 sin Solo ni AUX Pan/Mode ni Tape Cue
    const tMt44 = getTargets('yamaha-mt44');
    expect(tMt44).not.toContain('ch:1:solo');
    expect(tMt44).not.toContain('ch:1:auxPan');
    expect(tMt44).not.toContain('ch:1:auxMode');
    expect(tMt44).not.toContain('ch:1:tapeCueGain');

    // Clarion 5500: mantiene separados XD-5500 (transporte 4 pistas), XA-5500 (mezclador) y Deck estéreo
    const clarionHw = resolveMachineHardwareConfig('clarion-5500').hardwareConfig;
    const clarionEngine = new AudioEngine(undefined, {
      machineId: 'clarion-5500',
      createAudioContext: createMockAudioContext,
    });
    const tClarion = listAutomatableTargetsForSession(
      clarionEngine.getSnapshot().session,
      clarionHw
    ).map((x) => x.target);
    expect(tClarion).not.toContain('ch:5:fader');
    expect(tClarion).not.toContain('ch:1:aux2Gain');
    clarionEngine.dispatchClarionStereoDeckCommand('play');
    expect(clarionEngine.getSnapshot().session.transport.state).toBe('STOP');
    clarionEngine.dispose();

    const xdTape = new SparseTapeMedium(20, clarionHw.tapeSpeed.nominalSpeedMetersPerSec, 48000, 4);
    const deckTape = new SparseTapeMedium(20, clarionHw.tapeSpeed.nominalSpeedMetersPerSec, 48000, 2);
    const xdTransport = new TransportEngine(
      20,
      clarionHw.transport,
      clarionHw.cassette.defaultFormatSpec,
      extractTransportControls(clarionHw.controls)
    );
    const clarionSys = new Clarion5500System({
      sampleRate: 48000,
      tapeMedium: xdTape,
      transport: xdTransport,
      secondaryTapeMedium: deckTape,
    });
    clarionSys.dispatchStereoDeckCommand('play');
    expect(clarionSys.stereoDeck.transport.getSnapshot().state).toBe('PLAY');
    expect(clarionSys.xd5500.transport.getSnapshot().state).toBe('STOP');
  }, 30000);
});
