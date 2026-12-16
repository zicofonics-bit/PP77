import { describe, expect, it } from 'vitest';
import { PortastudioCase } from '../../case/PortastudioCase';
import { AudioEngine } from '../../engine/AudioEngine';
import {
  getNominalChannelFaderForMachine,
  getNominalMasterFaderForMachine,
} from '../../session/Session';
import {
  exportPortableSessionPackage,
  parsePortableSessionPackage,
} from '../../session/SessionPersistence';

describe('CASE Architecture — Contenedor Principal y Aislamiento entre Modelos', () => {
  it('expone CLARION 5500, CUTEC MR402, FOSTEX 250, FOSTEX X-15, TASCAM 244, TASCAM 246, TEAC 144 y YAMAHA MT44 como módulos activos implementados', () => {
    const caseHost = new PortastudioCase();
    const ids = caseHost.listAvailableMachines().map((m) => m.machineId).sort();
    expect(ids).toEqual(['clarion-5500', 'cutec-mr402', 'fostex-250', 'fostex-x15', 'tascam-244', 'tascam-246', 'teac-144', 'yamaha-mt44']);
  });

  it('aísla completamente el estado, mezclador, auxiliares, casete y ruteo FX al alternar entre TASCAM 244 y TEAC 144', () => {
    const engine = new AudioEngine();
    expect(engine.getSnapshot().hardwareConfig.identity.machineId).toBe('tascam-244');

    // Modificar estado en TASCAM 244
    engine.setAuxReturnGain(0.91);
    engine.setAuxLoopback(true);
    engine.setPhonesLevel(0.32);
    engine.setMasterFader(0.88);
    engine.setChannelAccessInsert(0, 'tape-saturator');
    const ch1Before = engine.getSnapshot().session.mixer.channels[0];
    engine.updateChannel(0, { ...ch1Before, trimDb: 28, fader: 0.42 });

    // Cambiar a TEAC 144 -> no debe heredar NADA del 244
    const res144 = engine.selectMachine('teac-144');
    expect(res144.ok).toBe(true);
    expect(res144.resolvedMachineId).toBe('teac-144');

    const snap144 = engine.getSnapshot();
    expect(snap144.hardwareConfig.identity.machineId).toBe('teac-144');
    expect(snap144.auxReturnGain).toBe(0);
    expect(snap144.auxLoopback).toBe(false);
    expect(snap144.phonesLevel).toBe(0);
    expect(snap144.session.mixer.masterFader).toBe(0.7);
    expect(snap144.accessInserts[0]).toBe('bypass');
    expect(snap144.session.mixer.dbxGlobalEnabled).toBe(false);
    expect(snap144.session.mixer.channels[0].trimDb).toBe(0);
    expect(snap144.universalRouting.machineId).toBe('teac-144');

    // Modificar estado específico del TEAC 144
    engine.setAuxReturnGain(0.18);
    engine.setMasterFader(0.61);

    // Volver al TASCAM 244 -> restaura exactamente el workspace del 244 sin contaminación del 144
    const res244 = engine.selectMachine('tascam-244');
    expect(res244.ok).toBe(true);
    const snap244Restored = engine.getSnapshot();
    expect(snap244Restored.auxReturnGain).toBeCloseTo(0.91, 5);
    expect(snap244Restored.auxLoopback).toBe(true);
    expect(snap244Restored.phonesLevel).toBeCloseTo(0.32, 5);
    expect(snap244Restored.session.mixer.masterFader).toBeCloseTo(0.88, 5);
    expect(snap244Restored.accessInserts[0]).toBe('tape-saturator');
    expect(snap244Restored.session.mixer.channels[0].trimDb).toBe(28);
    expect(snap244Restored.session.mixer.channels[0].fader).toBeCloseTo(0.42, 5);

    // Volver al TEAC 144 con preserveWorkspace: false -> reinicio limpio
    engine.selectMachine('teac-144', { preserveWorkspace: false });
    expect(engine.getSnapshot().auxReturnGain).toBe(0);
    expect(engine.getSnapshot().phonesLevel).toBe(0);
    expect(engine.getSnapshot().session.mixer.masterFader).toBe(0.7);

    engine.dispose();
  }, 30000);

  it('persiste y restaura auxReturnGain, auxLoopback y phonesLevel por sesión manteniendo compatibilidad hacia atrás', () => {
    const engine = new AudioEngine(undefined, { machineId: 'teac-144' });
    engine.setAuxReturnGain(0.83);
    engine.setAuxLoopback(true);
    engine.setPhonesLevel(0.41);

    const exportedJson = exportPortableSessionPackage(
      engine.getSnapshot().session,
      engine.getCassetteBundle()
    );
    const parsed = parsePortableSessionPackage(exportedJson);
    expect(parsed.session.machineId).toBe('teac-144');
    expect(parsed.session.auxReturnGain).toBeCloseTo(0.83, 5);
    expect(parsed.session.auxLoopback).toBe(true);
    expect(parsed.session.phonesLevel).toBeCloseTo(0.41, 5);

    // Cargar en motor limpio de 244 restaura exactamente modelo + monitoreo de la sesión
    const freshEngine = new AudioEngine();
    freshEngine.loadFullSession(parsed.session, parsed.cassette);
    const snap = freshEngine.getSnapshot();
    expect(snap.hardwareConfig.identity.machineId).toBe('teac-144');
    expect(snap.auxReturnGain).toBeCloseTo(0.83, 5);
    expect(snap.auxLoopback).toBe(true);
    expect(snap.phonesLevel).toBeCloseTo(0.41, 5);

    engine.dispose();
    freshEngine.dispose();
  }, 30000);

  it('inicializa MASTER en 7 (0.7) y los demás knobs/faders en cero o al centro al abrir el programa', () => {
    for (const machineId of ['teac-144', 'fostex-250', 'tascam-244', 'yamaha-mt44', 'tascam-246'] as const) {
      const engine = new AudioEngine(undefined, { machineId });
      const snap = engine.getSnapshot();
      const hw = snap.hardwareConfig;

      expect(snap.session.mixer.masterFader).toBe(getNominalMasterFaderForMachine(machineId));
      expect(snap.auxReturnGain).toBe(0);
      expect(snap.phonesLevel).toBe(0);
      expect(snap.session.transport.pitchFraction).toBe(0);

      for (const ch of snap.session.mixer.channels) {
        expect(ch.trimDb).toBe(0);
        expect(ch.eqLowMidGainDb).toBe(0);
        expect(ch.eqMidHighGainDb).toBe(0);
        expect(ch.auxMode).toBe(hw.controls.hasMonmixBus ? 'post' : 'off');
        expect(ch.auxGain).toBe(0);
        expect(ch.auxPan).toBe(0);
        expect(ch.fader).toBe(getNominalChannelFaderForMachine(machineId));
        expect(ch.pan).toBe(0);
        expect(ch.tapeCueGain).toBe(0);
        expect(ch.tapeCuePan).toBe(0);

        if (hw.equalizer.topology === 'two-band-parametric') {
          expect(ch.eqLowMidFreqHz).toBe(
            Math.round((hw.equalizer.lowMidMinHz.value + hw.equalizer.lowMidMaxHz.value) / 2)
          );
          expect(ch.eqMidHighFreqHz).toBe(
            Math.round((hw.equalizer.midHighMinHz.value + hw.equalizer.midHighMaxHz.value) / 2)
          );
        } else if (hw.equalizer.topology === 'two-band-shelf-peak') {
          expect(ch.eqLowMidFreqHz).toBe(hw.equalizer.lowShelfCornerHz?.value ?? 300);
          expect(ch.eqMidHighFreqHz).toBe(hw.equalizer.highPeakCenterHz?.value ?? 4000);
        } else if (hw.equalizer.topology === 'single-band-high-shelf') {
          expect(ch.eqLowMidFreqHz).toBe(hw.equalizer.highShelfCornerHz?.value ?? 10000);
          expect(ch.eqMidHighFreqHz).toBe(hw.equalizer.highShelfCornerHz?.value ?? 10000);
        } else {
          expect(ch.eqLowMidFreqHz).toBe(hw.equalizer.lowShelfCornerHz?.value ?? 100);
          expect(ch.eqMidHighFreqHz).toBe(hw.equalizer.highShelfCornerHz?.value ?? 10000);
        }
      }

      engine.dispose();
    }
  }, 30000);
});
