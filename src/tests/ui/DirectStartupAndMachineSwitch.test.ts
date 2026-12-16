import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../app/App';
import { createIdleStageMeterTelemetry } from '../../dsp/metering/ChannelMeter';
import { AudioEngine } from '../../engine/AudioEngine';
import { param } from '../../machines/Machine';
import type { PortastudioHardwareConfig } from '../../machines/MachineHardwareConfig';
import {
  formatChronologicalMachineMenuLabel,
  listRegisteredMachines,
  registerMachineHardwareConfig,
  unregisterMachine,
} from '../../machines/MachineRegistry';
import { TASCAM_244_CAPABILITIES, TASCAM_244_HARDWARE_CONFIG } from '../../machines/tascam244/Tascam244Config';
import { TEAC_144_HARDWARE_CONFIG } from '../../machines/teac144/Teac144Config';
import { MasterSection } from '../../mixer/Master';
import {
  createInitialSessionForMachine,
  getNominalChannelFaderForMachine,
  normalizeLoadedSession,
} from '../../session/Session';
import {
  exportPortableSessionPackage,
  parsePortableSessionPackage,
} from '../../session/SessionPersistence';
import { ChannelStrip244 } from '../../ui/mixer/ChannelStrip244';
import { MasterCuePanel244 } from '../../ui/mixer/MasterCuePanel244';

const TEST_MODEL_1986 = 'test-future-1986';

afterEach(() => {
  unregisterMachine(TEST_MODEL_1986);
});

describe('CASE 1.0 — Inicio directo en CATE 144, selector Cambiar portaestudio y módulos PRE/EQ', () => {
  it('inicia directamente en CATE 144 (1979) sin pantalla de selección inicial', () => {
    const html = renderToStaticMarkup(React.createElement(App));

    expect(html).not.toContain('¿Qué portaestudio querés utilizar hoy?');
    expect(html).not.toContain('— Seleccioná un portaestudio —');

    expect(html).toContain('data-testid="active-session-machine-label"');
    expect(html).toContain('CATE 144 (1979)');
    expect(html).not.toContain('TEAC 144');
    expect(html).not.toContain('TASCAM 244');
    expect(html).toContain('3¾ ips');
    expect(html).toContain('BAXANDALL ±10dB');
    expect(html).toContain('DOLBY B');
    expect(html).toContain('TRIM 50');
    expect(html).toContain('MÁX 2.5V');
    expect(html).not.toContain('OL +20');
    expect(html).toContain('Exportar Mixdown');
    expect(html).toContain('Cassettes y Sesiones');

    // Selector "Cambiar portaestudio" integrado dentro de la aplicación en orden cronológico
    expect(html).toContain('data-testid="machine-switcher-select"');
    expect(html).toContain('Cambiar portaestudio');
    const idx144 = html.indexOf('CATE 144 (1979)');
    const idx250 = html.indexOf('FOXTEC 250 (1981)');
    const idx244 = html.indexOf('CATSAM 244 (1982)');
    const idxClarion = html.indexOf('CLARION XD/XA-5500 (1983)');
    const idxCutec = html.indexOf('CUTEC MR402 (1983)');
    const idxX15 = html.indexOf('Fostex X-15 (1983)');
    const idxMt44 = html.indexOf('MAHAYA MT44 (1983)');
    const idx246 = html.indexOf('CATSAM 246 (1985)');
    expect(idx144).toBeGreaterThan(-1);
    expect(idx250).toBeGreaterThan(idx144);
    expect(idx244).toBeGreaterThan(idx250);
    expect(idxClarion).toBeGreaterThan(idx244);
    expect(idxCutec).toBeGreaterThan(idxClarion);
    expect(idxX15).toBeGreaterThan(idxCutec);
    expect(idxMt44).toBeGreaterThan(idxX15);
    expect(idx246).toBeGreaterThan(idxMt44);
  });

  it('incorpora futuros portaestudios al menú Cambiar portaestudio manteniendo orden cronológico', () => {
    const futureConfig: PortastudioHardwareConfig = {
      ...TASCAM_244_HARDWARE_CONFIG,
      identity: {
        machineId: TEST_MODEL_1986,
        displayName: 'CATSAM 248 Portastudio',
        shortName: 'CATSAM 248',
        manufacturer: 'CATSAM',
        releaseYear: 1986,
        implementationStatus: 'full-dsp',
      },
      preamp: {
        ...TASCAM_244_HARDWARE_CONFIG.preamp,
        trimRangeDb: param(50, 'VERIFIED', 'Test 248'),
      },
      capabilities: {
        ...TASCAM_244_CAPABILITIES,
        machineId: TEST_MODEL_1986,
        displayName: 'CATSAM 248 Portastudio',
        releaseYear: 1986,
      },
    };
    registerMachineHardwareConfig(futureConfig);

    const machines = listRegisteredMachines().filter((m) => m.implementationStatus === 'full-dsp');
    expect(machines.map((m) => formatChronologicalMachineMenuLabel(m))).toEqual([
      'CATE 144 (1979)',
      'FOXTEC 250 (1981)',
      'CATSAM 244 (1982)',
      'CLARION XD/XA-5500 (1983)',
      'CUTEC MR402 (1983)',
      'Fostex X-15 (1983)',
      'MAHAYA MT44 (1983)',
      'CATSAM 246 (1985)',
      'CATSAM 248 (1986)',
    ]);

    const html = renderToStaticMarkup(React.createElement(App));
    const idx144 = html.indexOf('CATE 144 (1979)');
    const idx244 = html.indexOf('CATSAM 244 (1982)');
    const idxClarion = html.indexOf('CLARION XD/XA-5500 (1983)');
    const idxCutec = html.indexOf('CUTEC MR402 (1983)');
    const idxX15 = html.indexOf('Fostex X-15 (1983)');
    const idxMt44 = html.indexOf('MAHAYA MT44 (1983)');
    const idx246 = html.indexOf('CATSAM 246 (1985)');
    const idx248 = html.indexOf('CATSAM 248 (1986)');
    expect(idx144).toBeGreaterThan(-1);
    expect(idx144).toBeLessThan(idx244);
    expect(idx244).toBeLessThan(idxClarion);
    expect(idxClarion).toBeLessThan(idxCutec);
    expect(idxCutec).toBeLessThan(idxX15);
    expect(idxX15).toBeLessThan(idxMt44);
    expect(idxMt44).toBeLessThan(idx246);
    expect(idx246).toBeLessThan(idx248);
  });

  it('no solicita getUserMedia ni conecta audio externo automáticamente al iniciar en CATE 144 o cambiar a CATSAM 244', () => {
    const getUserMedia = vi.fn();
    const enumerateDevices = vi.fn().mockResolvedValue([]);

    const engine = new AudioEngine(undefined, {
      machineId: 'teac-144',
      mediaDevices: {
        enumerateDevices,
        getUserMedia,
      },
    });

    expect(engine.getSnapshot().hardwareConfig.identity.machineId).toBe('teac-144');
    expect(getUserMedia).not.toHaveBeenCalled();

    engine.selectMachine('tascam-244');
    expect(engine.getSnapshot().hardwareConfig.identity.machineId).toBe('tascam-244');
    expect(getUserMedia).not.toHaveBeenCalled();

    engine.selectMachine('teac-144');
    expect(engine.getSnapshot().hardwareConfig.identity.machineId).toBe('teac-144');
    expect(getUserMedia).not.toHaveBeenCalled();

    engine.dispose();
  }, 20000);

  it('cambia manualmente de CATE 144 a CATSAM 244 y regresa a CATE aislando sesiones, configuraciones y arquitecturas', () => {
    const engine = new AudioEngine(undefined, { machineId: 'teac-144' });

    // 1. Inicio directo en CATE 144 (1979) con configuración de fábrica
    let snap = engine.getSnapshot();
    expect(snap.hardwareConfig.identity.machineId).toBe('teac-144');
    expect(snap.hardwareConfig.noiseReduction.system).toBe('dolby-b');
    expect(snap.hardwareConfig.equalizer.topology).toBe('two-band-shelving');
    expect(snap.hardwareConfig.tapeSpeed.nominalSpeedIps).toBeCloseTo(3.75, 2);
    expect(snap.hardwareConfig.recording.supportedModes).toEqual(['sync']);

    // Modificar sesión en CATE 144
    engine.setMasterFader(0.75);
    engine.updateChannel(0, { ...snap.session.mixer.channels[0], fader: 0.65, trimDb: 18 });

    // 2. Cambiar a CATSAM 244 (1982)
    engine.selectMachine('tascam-244');
    snap = engine.getSnapshot();
    expect(snap.hardwareConfig.identity.machineId).toBe('tascam-244');
    expect(snap.hardwareConfig.noiseReduction.system).toBe('dbx-type-ii');
    expect(snap.hardwareConfig.equalizer.topology).toBe('two-band-parametric');
    expect(snap.hardwareConfig.tapeSpeed.nominalSpeedIps).toBeCloseTo(3.75, 2);
    expect(snap.hardwareConfig.recording.supportedModes).toEqual(['sync', 'four-channel']);
    // La sesión de CATSAM 244 arranca aislada con MASTER = 7 y fader nominal sin arrastrar parámetros modificados de CATE 144
    expect(snap.session.mixer.masterFader).toBe(0.7);
    expect(snap.session.mixer.channels[0].fader).toBe(getNominalChannelFaderForMachine('tascam-244'));
    expect(snap.session.mixer.channels[0].trimDb).toBe(0);

    // Modificar sesión de CATSAM 244
    engine.setMasterFader(0.5);

    // 3. Regresar a CATE 144 conservando su propia sesión y arquitectura
    engine.selectMachine('teac-144');
    snap = engine.getSnapshot();
    expect(snap.hardwareConfig.identity.machineId).toBe('teac-144');
    expect(snap.hardwareConfig.noiseReduction.system).toBe('dolby-b');
    expect(snap.hardwareConfig.tapeSpeed.nominalSpeedIps).toBeCloseTo(3.75, 2);
    expect(snap.session.mixer.masterFader).toBeCloseTo(0.75, 4);
    expect(snap.session.mixer.channels[0].fader).toBeCloseTo(0.65, 4);
    expect(snap.session.mixer.channels[0].trimDb).toBe(18);

    engine.dispose();
  }, 20000);

  it('restaura selectores independientes PRE/EQ y botón de módulos originales en ChannelStrip244', () => {
    const sess144 = createInitialSessionForMachine({
      id: 'sess-144-ui',
      cassetteId: 'cas-144-ui',
      machineId: 'teac-144',
    });

    // Combinación cruzada en CATE 144: PRE de CATSAM 244 + EQ original BAXANDALL de CATE 144
    const mixedCh1 = {
      ...sess144.mixer.channels[0],
      preampModelId: 'tascam-244',
      eqModelId: 'teac-144',
    };

    const htmlMixed = renderToStaticMarkup(
      React.createElement(ChannelStrip244, {
        channelIndex: 0,
        state: mixedCh1,
        allChannels: [mixedCh1, sess144.mixer.channels[1], sess144.mixer.channels[2], sess144.mixer.channels[3]],
        recordingMode: sess144.recordingMode,
        availablePhysicalInputs: 2,
        inputMeter: createIdleStageMeterTelemetry(),
        accessInsert: 'bypass',
        overloadLedLit: false,
        isArmedForRec: false,
        isActivelyRecording: false,
        hasRecordedAudio: false,
        hardwareConfig: TEAC_144_HARDWARE_CONFIG,
        onChange: vi.fn(),
        onAccessInsertChange: vi.fn(),
        onImportAudioFile: vi.fn(),
      })
    );

    expect(htmlMixed).toContain('aria-label="Preamplificador canal 1"');
    expect(htmlMixed).toContain('aria-label="Ecualizador canal 1"');
    expect(htmlMixed).toContain('aria-label="Restaurar módulos originales canal 1"');
    // PRE muestra Trim +50 / OL +22 de CATSAM 244, mientras EQ sigue siendo BAXANDALL de CATE 144
    expect(htmlMixed).toContain('TRIM 50');
    expect(htmlMixed).toContain('OL +22');
    expect(htmlMixed).toContain('>BAXANDALL<');

    // En CATSAM 244 con EQ de CATE 144 (Paramétrico -> Baxandall) conservando PRE de CATSAM 244
    const sess244 = createInitialSessionForMachine({
      id: 'sess-244-ui',
      cassetteId: 'cas-244-ui',
      machineId: 'tascam-244',
    });
    const mixed244 = {
      ...sess244.mixer.channels[0],
      preampModelId: 'tascam-244',
      eqModelId: 'teac-144',
    };
    const html244 = renderToStaticMarkup(
      React.createElement(ChannelStrip244, {
        channelIndex: 0,
        state: mixed244,
        allChannels: [mixed244, sess244.mixer.channels[1], sess244.mixer.channels[2], sess244.mixer.channels[3]],
        recordingMode: sess244.recordingMode,
        availablePhysicalInputs: 2,
        inputMeter: createIdleStageMeterTelemetry(),
        accessInsert: 'bypass',
        overloadLedLit: false,
        isArmedForRec: false,
        isActivelyRecording: false,
        hasRecordedAudio: false,
        hardwareConfig: TASCAM_244_HARDWARE_CONFIG,
        onChange: vi.fn(),
        onAccessInsertChange: vi.fn(),
        onImportAudioFile: vi.fn(),
      })
    );

    expect(html244).toContain('TRIM 50');
    expect(html244).toContain('OL +22');
    expect(html244).toContain('>BAXANDALL<');
    expect(html244).toContain('aria-label="Restaurar módulos originales canal 1"');
  });

  it('ETAPA D — establece MASTER = 7 (0.7) en sesiones nuevas y restauraciones de fábrica, conserva guardados y alinea lectura visual con ganancia real del motor en CATE 144 y CATSAM 244', () => {
    for (const machineId of ['teac-144', 'tascam-244'] as const) {
      const engine = new AudioEngine(undefined, { machineId });
      expect(engine.getSnapshot().session.mixer.masterFader).toBe(0.7);

      // UI visual MASTER L/R muestra valor 7 y 0.0 dB en sesiones nuevas de ambos modelos
      const hw = engine.getSnapshot().hardwareConfig;
      const htmlMaster = renderToStaticMarkup(
        React.createElement(MasterCuePanel244, {
          monitoringMode: 'remix',
          masterFader: engine.getSnapshot().session.mixer.masterFader,
          auxReturnGain: 0,
          auxLoopback: false,
          phonesLevel: 0,
          hardwareConfig: hw,
          onChangeMonitoringMode: vi.fn(),
          onChangeMasterFader: vi.fn(),
          onChangeAuxReturnGain: vi.fn(),
          onToggleAuxLoopback: vi.fn(),
          onChangePhonesLevel: vi.fn(),
        })
      );
      expect(htmlMaster).toContain('aria-label="MASTER L/R"');
      expect(htmlMaster).toContain('aria-valuenow="7"');
      expect(htmlMaster).toContain('0.0 dB');

      // Cambiar MASTER, luego restaurar demo y cassette virgen -> vuelven a MASTER = 7
      engine.setMasterFader(0.35);
      expect(engine.getSnapshot().session.mixer.masterFader).toBeCloseTo(0.35, 5);
      engine.resetToDemoCassette();
      expect(engine.getSnapshot().session.mixer.masterFader).toBe(0.7);

      engine.setMasterFader(0.92);
      engine.insertNewBlankCassette({ label: 'Blank Factory', formulationId: 'tdk-sa', lengthCode: 'C-60' });
      expect(engine.getSnapshot().session.mixer.masterFader).toBe(0.7);

      // Conservar MASTER guardado en sesiones existentes (incluso 0.0)
      engine.setMasterFader(0);
      const savedZeroJson = exportPortableSessionPackage(
        engine.getSnapshot().session,
        engine.getCassetteBundle()
      );
      const parsedZero = parsePortableSessionPackage(savedZeroJson);
      expect(parsedZero.session.mixer.masterFader).toBe(0);

      const loader = new AudioEngine(undefined, { machineId });
      loader.loadFullSession(parsedZero.session, parsedZero.cassette);
      expect(loader.getSnapshot().session.mixer.masterFader).toBe(0);
      loader.dispose();

      // Si falta masterFader en una sesión heredada corrupta/incompleta, normaliza a 0.7
      const brokenSession = createInitialSessionForMachine({
        id: `legacy-${machineId}`,
        cassetteId: `cas-${machineId}`,
        machineId,
      });
      delete (brokenSession.mixer as { masterFader?: number }).masterFader;
      expect(normalizeLoadedSession(brokenSession).mixer.masterFader).toBe(0.7);

      engine.dispose();
    }

    // Comprobar que la ganancia real de MasterSection coincide con la curva visual (value/0.7)^1.8
    const master = new MasterSection();
    expect(master.getMasterFader()).toBe(0.7);
    expect(master.processSample(0.5, -0.25).masterGain).toBeCloseTo(1.0, 6);

    for (const pos of [0, 0.3, 0.5, 0.7, 0.85, 1.0]) {
      master.setMasterFader(pos, true);
      const out = master.processSample(1.0, 1.0);
      const expectedGain = pos <= 0.005 ? 0 : Math.pow(pos / 0.7, 1.8);
      expect(out.masterGain).toBeCloseTo(expectedGain, 6);
      expect(out.masterL).toBeCloseTo(expectedGain, 6);
    }
  }, 20000);
});
