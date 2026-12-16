import { afterEach, describe, expect, it } from 'vitest';
import { PROJECT_SAMPLE_RATE } from '../../audio/AudioStandard';
import { universalProcessorRegistry } from '../../dsp/effects/ProcessorRegistry';
import '../../dsp/effects/UniversalProcessorCatalog';
import { AudioEngine } from '../../engine/AudioEngine';
import {
  listEqualizerHardwareModules,
  listPreampHardwareModules,
} from '../../machines/HardwareModuleCatalog';
import { param } from '../../machines/Machine';
import type { PortastudioHardwareConfig } from '../../machines/MachineHardwareConfig';
import {
  listRegisteredMachines,
  registerMachineHardwareConfig,
  unregisterMachine,
} from '../../machines/MachineRegistry';
import { TASCAM_244_CAPABILITIES, TASCAM_244_HARDWARE_CONFIG } from '../../machines/tascam244/Tascam244Config';
import { MixerChannel } from '../../mixer/Channel';
import {
  ChannelMixerState,
  createInitialSessionForMachine,
  normalizeLoadedSession,
} from '../../session/Session';
import {
  exportPortableSessionPackage,
  parsePortableSessionPackage,
} from '../../session/SessionPersistence';
import { TEAC_144_HARDWARE_CONFIG } from '../../machines/teac144/Teac144Config';

const TEST_OLDER_MACHINE_ID = 'test-teac-1975';
const TEST_NEWER_MACHINE_ID = 'test-tascam-1988';

function buildSyntheticMachine(
  machineId: string,
  displayName: string,
  releaseYear: number
): PortastudioHardwareConfig {
  return {
    ...TASCAM_244_HARDWARE_CONFIG,
    identity: {
      machineId,
      displayName,
      shortName: displayName,
      manufacturer: 'Test Lab',
      releaseYear,
      implementationStatus: 'full-dsp',
    },
    capabilities: {
      ...TASCAM_244_CAPABILITIES,
      machineId,
      displayName,
      releaseYear,
    },
    preamp: {
      ...TASCAM_244_HARDWARE_CONFIG.preamp,
      trimRangeDb: param(40, 'VERIFIED', 'Test 40 dB trim'),
    },
    equalizer: {
      ...TASCAM_244_HARDWARE_CONFIG.equalizer,
      gainRangeDb: param(12, 'VERIFIED', 'Test ±12 dB EQ'),
    },
  };
}

function makeChannel(id: 1 | 2 | 3 | 4, overrides: Partial<ChannelMixerState> = {}): ChannelMixerState {
  return {
    id,
    inputSelect: 'mic-line',
    trimDb: 0,
    eqLowMidFreqHz: 250,
    eqLowMidGainDb: 0,
    eqMidHighFreqHz: 3000,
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

function measureGainDb(
  fn: (sample: number) => number,
  freqHz: number,
  sampleRate = PROJECT_SAMPLE_RATE
): number {
  const settle = Math.floor(sampleRate * 0.12);
  const measure = Math.floor(sampleRate * 0.08);
  const amp = 0.04;
  let inSq = 0;
  let outSq = 0;
  for (let i = 0; i < settle + measure; i++) {
    const x = amp * Math.sin((2 * Math.PI * freqHz * i) / sampleRate);
    const y = fn(x);
    if (i >= settle) {
      inSq += x * x;
      outSq += y * y;
    }
  }
  return 20 * Math.log10(Math.max(1e-12, Math.sqrt(outSq / measure)) / Math.max(1e-12, Math.sqrt(inSq / measure)));
}

afterEach(() => {
  unregisterMachine(TEST_OLDER_MACHINE_ID);
  unregisterMachine(TEST_NEWER_MACHINE_ID);
});

describe('Etapa 2: Orden cronológico, PRE/EQ independientes e identidad C.A.S.E. v1.0', () => {
  it('1. Ordena cronológicamente los portaestudios por año de lanzamiento ascendente y expone CATE 144 / FOXTEC 250 / CATSAM 244 / CLARION XD/XA-5500 / CUTEC MR402 / FOSTEX X-15 / MAHAYA MT44 / CATSAM 246', () => {
    const baseMachines = listRegisteredMachines();
    expect(baseMachines.map((m) => [m.machineId, m.displayName, m.releaseYear])).toEqual([
      ['teac-144', 'CATE 144 Portastudio (1979)', 1979],
      ['fostex-250', 'FOXTEC 250 Multitracker (1981)', 1981],
      ['tascam-244', 'CATSAM 244 Portastudio', 1982],
      ['clarion-5500', 'Clarion XD-5500 + XA-5500 (1983)', 1983],
      ['cutec-mr402', 'CUTEC MR402 (1983)', 1983],
      ['fostex-x15', 'Fostex X-15 Multitracker (1983)', 1983],
      ['yamaha-mt44', 'MAHAYA Producer Series MT44 System (1983)', 1983],
      ['tascam-246', 'CATSAM 246 Portastudio', 1985],
    ]);
    expect(baseMachines.map((m) => m.hardwareConfig?.identity.shortName)).toEqual([
      'CATE 144',
      'FOXTEC 250',
      'CATSAM 244',
      'CLARION XD/XA-5500',
      'CUTEC MR402',
      'Fostex X-15',
      'MAHAYA MT44',
      'CATSAM 246',
    ]);

    // Registrar modelos sintéticos anteriores y posteriores verifica orden cronológico automático
    registerMachineHardwareConfig(buildSyntheticMachine(TEST_NEWER_MACHINE_ID, 'Z-OlderName LaterYear', 1988));
    registerMachineHardwareConfig(buildSyntheticMachine(TEST_OLDER_MACHINE_ID, 'A-EarlyModel', 1975));

    const updated = listRegisteredMachines();
    expect(updated.map((m) => [m.machineId, m.releaseYear])).toEqual([
      [TEST_OLDER_MACHINE_ID, 1975],
      ['teac-144', 1979],
      ['fostex-250', 1981],
      ['tascam-244', 1982],
      ['clarion-5500', 1983],
      ['cutec-mr402', 1983],
      ['fostex-x15', 1983],
      ['yamaha-mt44', 1983],
      ['tascam-246', 1985],
      [TEST_NEWER_MACHINE_ID, 1988],
    ]);
  });

  it('2. Mantiene el catálogo de módulos de hardware PRE/EQ separado del motor universal de efectos', () => {
    const preamps = listPreampHardwareModules();
    const eqs = listEqualizerHardwareModules();

    expect(preamps.map((m) => [m.modelId, m.shortName, m.releaseYear])).toEqual([
      ['teac-144', 'CATE 144', 1979],
      ['fostex-250', 'FOXTEC 250', 1981],
      ['tascam-244', 'CATSAM 244', 1982],
      ['clarion-5500', 'CLARION XD/XA-5500', 1983],
      ['cutec-mr402', 'CUTEC MR402', 1983],
      ['fostex-x15', 'Fostex X-15', 1983],
      ['yamaha-mt44', 'MAHAYA MT44', 1983],
      ['tascam-246', 'CATSAM 246', 1985],
    ]);
    expect(eqs.map((m) => [m.modelId, m.shortName, m.releaseYear, m.topology])).toEqual([
      ['teac-144', 'CATE 144', 1979, 'two-band-shelving'],
      ['fostex-250', 'FOXTEC 250', 1981, 'two-band-shelf-peak'],
      ['tascam-244', 'CATSAM 244', 1982, 'two-band-parametric'],
      ['clarion-5500', 'CLARION XD/XA-5500', 1983, 'two-band-bass-treble'],
      ['fostex-x15', 'Fostex X-15', 1983, 'two-band-bass-treble'],
      ['yamaha-mt44', 'MAHAYA MT44', 1983, 'single-band-high-shelf'],
      ['tascam-246', 'CATSAM 246', 1985, 'two-band-parametric'],
    ]);

    const fxTypes = universalProcessorRegistry.listDescriptors().map((p) => p.type);
    expect(fxTypes).not.toContain('teac-144');
    expect(fxTypes).not.toContain('fostex-250');
    expect(fxTypes).not.toContain('tascam-244');
    expect(fxTypes).not.toContain('clarion-5500');
    expect(fxTypes).not.toContain('cutec-mr402');
    expect(fxTypes).not.toContain('fostex-x15');
    expect(fxTypes).not.toContain('yamaha-mt44');
    expect(fxTypes).not.toContain('tascam-246');
    expect(fxTypes.some((t) => t.includes('preamp'))).toBe(false);
  });

  it('3. Permite intercambiar PRE y EQ independientemente entre canales sin alterar la máquina activa', () => {
    const engine = new AudioEngine(undefined, { machineId: 'teac-144' });
    const baseSnap = engine.getSnapshot();
    expect(baseSnap.hardwareConfig.identity.machineId).toBe('teac-144');

    // CH 1: PRE de TASCAM 244 + EQ de TEAC 144
    // CH 2: PRE de TEAC 144 + EQ de TASCAM 244
    const ch1 = baseSnap.session.mixer.channels[0];
    const ch2 = baseSnap.session.mixer.channels[1];

    engine.updateChannel(0, {
      ...ch1,
      preampModelId: 'tascam-244',
      eqModelId: 'teac-144',
      trimDb: 48,
      eqLowMidFreqHz: 100,
      eqLowMidGainDb: 8,
    });
    engine.updateChannel(1, {
      ...ch2,
      preampModelId: 'teac-144',
      eqModelId: 'tascam-244',
      trimDb: 45,
      eqLowMidFreqHz: 500,
      eqLowMidGainDb: 14,
    });

    const afterSnap = engine.getSnapshot();
    // La máquina anfitriona sigue siendo TEAC 144
    expect(afterSnap.hardwareConfig.identity.machineId).toBe('teac-144');
    expect(afterSnap.session.machineId).toBe('teac-144');

    // Independencia entre canales
    expect(afterSnap.session.mixer.channels[0].preampModelId).toBe('tascam-244');
    expect(afterSnap.session.mixer.channels[0].eqModelId).toBe('teac-144');
    expect(afterSnap.session.mixer.channels[1].preampModelId).toBe('teac-144');
    expect(afterSnap.session.mixer.channels[1].eqModelId).toBe('tascam-244');
    expect(afterSnap.session.mixer.channels[2].preampModelId).toBe('teac-144');
    expect(afterSnap.session.mixer.channels[2].eqModelId).toBe('teac-144');
    engine.dispose();
  }, 30000);

  it('4. Aplica comportamiento DSP real distinto al intercambiar PRE (144 vs 244) y EQ (Baxandall vs Paramétrico)', () => {
    // 4A. Comparar PRE: ambos entregan +50 dB de TRIM, pero PRE 144 (JFET+BJT) presenta caída Miller HF (-1 dB @ 20 kHz)
    //     y saturación asimétrica temprana a +18 dB (2.5V), mientras PRE 244 (2SK68AL + NJM072D) es plano hasta 20 kHz y soporta 5.6V
    const chWith244Pre = new MixerChannel(
      PROJECT_SAMPLE_RATE,
      makeChannel(1, {
        preampModelId: 'tascam-244',
        eqModelId: 'teac-144',
        trimDb: 50,
      }),
      {
        machineId: 'teac-144',
        preamp: listPreampHardwareModules().find((m) => m.modelId === 'teac-144')!.config,
        equalizer: listEqualizerHardwareModules().find((m) => m.modelId === 'teac-144')!.config,
      }
    );
    const chWith144Pre = new MixerChannel(
      PROJECT_SAMPLE_RATE,
      makeChannel(2, {
        preampModelId: 'teac-144',
        eqModelId: 'teac-144',
        trimDb: 50,
      }),
      {
        machineId: 'teac-144',
        preamp: listPreampHardwareModules().find((m) => m.modelId === 'teac-144')!.config,
        equalizer: listEqualizerHardwareModules().find((m) => m.modelId === 'teac-144')!.config,
      }
    );

    // A 20 kHz con +50 dB de ganancia, C102 RF + polo Miller C114 en 144 atenúan ~1.66 dB respecto al 244
    const g244At20k = measureGainDb((x) => chWith244Pre.processSample(x * 0.005).preFaderPreInsert / 0.005, 20000);
    const g144At20k = measureGainDb((x) => chWith144Pre.processSample(x * 0.005).preFaderPreInsert / 0.005, 20000);
    expect(g244At20k - g144At20k).toBeGreaterThan(1.3);
    expect(g244At20k - g144At20k).toBeLessThan(2.0);

    // 4B. Comparar EQ: en máquina TASCAM 244, cambiar CH 1 a EQ TEAC 144 (Baxandall 100Hz/10kHz ±10 dB)
    //     versus CH 2 con EQ TASCAM 244 (Paramétrico 62-1500Hz ±15 dB)
    const chHost244Eq144 = new MixerChannel(
      PROJECT_SAMPLE_RATE,
      makeChannel(1, {
        inputSelect: 'tape',
        preampModelId: 'tascam-244',
        eqModelId: 'teac-144',
        eqLowMidFreqHz: 100,
        eqLowMidGainDb: 15, // Baxandall debe limitar a ±10 dB
      }),
      {
        machineId: 'tascam-244',
        preamp: TASCAM_244_HARDWARE_CONFIG.preamp,
        equalizer: TASCAM_244_HARDWARE_CONFIG.equalizer,
      }
    );
    const chHost244Eq244 = new MixerChannel(
      PROJECT_SAMPLE_RATE,
      makeChannel(2, {
        inputSelect: 'tape',
        preampModelId: 'tascam-244',
        eqModelId: 'tascam-244',
        eqLowMidFreqHz: 400,
        eqLowMidGainDb: 15, // Paramétrico alcanza +15 dB en 400 Hz
      }),
      {
        machineId: 'tascam-244',
        preamp: TASCAM_244_HARDWARE_CONFIG.preamp,
        equalizer: TASCAM_244_HARDWARE_CONFIG.equalizer,
      }
    );

    const baxandallGainAt400Hz = measureGainDb((x) => chHost244Eq144.processSample(x).postEqSample, 400);
    const parametricGainAt400Hz = measureGainDb((x) => chHost244Eq244.processSample(x).postEqSample, 400);
    // Paramétrico centrado en 400 Hz (+15 dB) debe exceder claramente al Baxandall shelf U101 de 100 Hz a 400 Hz (~+6.89 dB)
    expect(parametricGainAt400Hz).toBeGreaterThan(14.0);
    expect(baxandallGainAt400Hz).toBeLessThan(8.0);
  });

  it('5. Persiste selecciones PRE y EQ independientes por canal en sesión portable y compatibilidad retroactiva', () => {
    const engine = new AudioEngine(undefined, { machineId: 'teac-144' });
    const ch1 = engine.getSnapshot().session.mixer.channels[0];
    const ch3 = engine.getSnapshot().session.mixer.channels[2];

    engine.updateChannel(0, {
      ...ch1,
      preampModelId: 'tascam-244',
      eqModelId: 'tascam-244',
      trimDb: 47,
      eqLowMidFreqHz: 420,
      eqLowMidGainDb: 12,
    });
    engine.updateChannel(2, {
      ...ch3,
      preampModelId: 'teac-144',
      eqModelId: 'tascam-244',
      eqMidHighFreqHz: 5200,
      eqMidHighGainDb: -11,
    });

    const exported = exportPortableSessionPackage(
      engine.getSnapshot().session,
      engine.getCassetteBundle()
    );
    const parsed = parsePortableSessionPackage(exported);

    expect(parsed.session.machineId).toBe('teac-144');
    expect(parsed.session.mixer.channels[0].preampModelId).toBe('tascam-244');
    expect(parsed.session.mixer.channels[0].eqModelId).toBe('tascam-244');
    expect(parsed.session.mixer.channels[0].trimDb).toBe(47);
    expect(parsed.session.mixer.channels[1].preampModelId).toBe('teac-144');
    expect(parsed.session.mixer.channels[1].eqModelId).toBe('teac-144');
    expect(parsed.session.mixer.channels[2].preampModelId).toBe('teac-144');
    expect(parsed.session.mixer.channels[2].eqModelId).toBe('tascam-244');

    const fresh = new AudioEngine();
    fresh.loadFullSession(parsed.session, parsed.cassette);
    const restored = fresh.getSnapshot();
    expect(restored.session.machineId).toBe('teac-144');
    expect(restored.session.mixer.channels[0].preampModelId).toBe('tascam-244');
    expect(restored.session.mixer.channels[0].eqModelId).toBe('tascam-244');
    expect(restored.session.mixer.channels[2].eqModelId).toBe('tascam-244');

    // Compatibilidad retroactiva: sesión antigua sin preampModelId / eqModelId adopta los de su máquina
    const legacy = createInitialSessionForMachine({
      id: 'legacy-144',
      cassetteId: 'cas-144',
      machineId: 'teac-144',
    });
    delete legacy.mixer.channels[0].preampModelId;
    delete legacy.mixer.channels[0].eqModelId;
    const normalized = normalizeLoadedSession(legacy);
    expect(normalized.mixer.channels[0].preampModelId).toBe('teac-144');
    expect(normalized.mixer.channels[0].eqModelId).toBe('teac-144');

    engine.dispose();
    fresh.dispose();
  }, 30000);

  it('6. Conserva la identidad auténtica de cada modelo (CATE 144 y CATSAM 244) con sus años históricos', () => {
    expect(TEAC_144_HARDWARE_CONFIG.identity.machineId).toBe('teac-144');
    expect(TEAC_144_HARDWARE_CONFIG.identity.shortName).toBe('CATE 144');
    expect(TEAC_144_HARDWARE_CONFIG.identity.releaseYear).toBe(1979);

    expect(TASCAM_244_HARDWARE_CONFIG.identity.machineId).toBe('tascam-244');
    expect(TASCAM_244_HARDWARE_CONFIG.identity.shortName).toBe('CATSAM 244');
    expect(TASCAM_244_HARDWARE_CONFIG.identity.releaseYear).toBe(1982);
  });

  it('7. Soporta todas las combinaciones PRE/EQ en ambos modelos y restaura módulos de fábrica sin cambiar la máquina activa', () => {
    // A. En CATE 144: probar las 4 combinaciones en CH1..CH4 sin perder arquitectura TEAC 144
    const engine = new AudioEngine(undefined, { machineId: 'teac-144' });
    const baseChannels = engine.getSnapshot().session.mixer.channels;

    // Intercambiar solo PRE en CH1 (CATSAM PRE + CATE EQ)
    engine.updateChannel(0, { ...baseChannels[0], preampModelId: 'tascam-244', trimDb: 49 });
    // Intercambiar solo EQ en CH2 (CATE PRE + CATSAM EQ)
    engine.updateChannel(1, { ...baseChannels[1], eqModelId: 'tascam-244', eqLowMidFreqHz: 400, eqLowMidGainDb: 13 });
    // Ambos de CATSAM en CH3
    engine.updateChannel(2, {
      ...baseChannels[2],
      preampModelId: 'tascam-244',
      eqModelId: 'tascam-244',
      trimDb: 48,
      eqLowMidGainDb: 12,
    });
    // Ambos originales de CATE en CH4
    engine.updateChannel(3, { ...baseChannels[3], preampModelId: 'teac-144', eqModelId: 'teac-144' });

    let snap = engine.getSnapshot();
    expect(snap.hardwareConfig.identity.machineId).toBe('teac-144');
    expect(snap.hardwareConfig.noiseReduction.system).toBe('dolby-b');
    expect(snap.session.mixer.channels.map((c) => [c.preampModelId, c.eqModelId])).toEqual([
      ['tascam-244', 'teac-144'],
      ['teac-144', 'tascam-244'],
      ['tascam-244', 'tascam-244'],
      ['teac-144', 'teac-144'],
    ]);

    // Restaurar canal individual (CH1) a fábrica CATE 144 conserva Trim válido (<= 50 dB) y conserva CH2/CH3
    engine.restoreFactoryPreampAndEq(0);
    snap = engine.getSnapshot();
    expect(snap.session.mixer.channels[0].preampModelId).toBe('teac-144');
    expect(snap.session.mixer.channels[0].eqModelId).toBe('teac-144');
    expect(snap.session.mixer.channels[0].trimDb).toBe(49);
    expect(snap.session.mixer.channels[1].eqModelId).toBe('tascam-244');
    expect(snap.session.mixer.channels[2].preampModelId).toBe('tascam-244');

    // Restaurar todos los canales a fábrica CATE 144 limita EQ gain ±15 -> ±10 dB y restaura corner Baxandall
    engine.restoreFactoryPreampAndEq();
    snap = engine.getSnapshot();
    expect(snap.session.mixer.channels.every((c) => c.preampModelId === 'teac-144' && c.eqModelId === 'teac-144')).toBe(true);
    expect(snap.session.mixer.channels[1].eqLowMidGainDb).toBe(10);
    expect(snap.session.mixer.channels[1].eqLowMidFreqHz).toBe(100);

    // B. En CATSAM 244: usar PRE de CATE + EQ de CATE y restaurar fábrica CATSAM 244
    engine.selectMachine('tascam-244');
    const ch244 = engine.getSnapshot().session.mixer.channels[0];
    engine.updateChannel(0, { ...ch244, preampModelId: 'teac-144', eqModelId: 'teac-144', eqLowMidGainDb: 9 });
    expect(engine.getSnapshot().hardwareConfig.identity.machineId).toBe('tascam-244');
    expect(engine.getSnapshot().hardwareConfig.noiseReduction.system).toBe('dbx-type-ii');
    expect(engine.getSnapshot().session.mixer.channels[0].preampModelId).toBe('teac-144');
    expect(engine.getSnapshot().session.mixer.channels[0].eqModelId).toBe('teac-144');

    engine.restoreFactoryPreampAndEq(0);
    expect(engine.getSnapshot().session.mixer.channels[0].preampModelId).toBe('tascam-244');
    expect(engine.getSnapshot().session.mixer.channels[0].eqModelId).toBe('tascam-244');

    engine.dispose();
  }, 30000);

  it('8. Verifica en renderizado DSP real (offline mixdown) que el módulo PRE/EQ seleccionado procesa el audio en AudioEngine', () => {
    const engine = new AudioEngine(undefined, { machineId: 'teac-144' });
    engine.insertNewBlankCassette({ label: 'DSP Probe', formulationId: 'tdk-sa', lengthCode: 'C-60' });
    const sr = engine.getSnapshot().session.sampleRate;
    const len = Math.floor(sr * 1.0);
    const tone400 = new Float32Array(len);
    for (let i = 0; i < len; i++) {
      tone400[i] = 0.08 * Math.sin((2 * Math.PI * 400 * i) / sr);
    }
    engine.importFloat32ToTrack(0, tone400, sr, 'Tone 400Hz');
    engine.setMasterFader(0.8);

    // Apagar CH2..CH4 para aislar exclusivamente CH1
    const curChannels = engine.getSnapshot().session.mixer.channels;
    for (let chIdx = 1; chIdx <= 3; chIdx++) {
      engine.updateChannel(chIdx, { ...curChannels[chIdx], inputSelect: 'off', fader: 0 });
    }

    // 1) EQ original CATE 144 (Baxandall 100 Hz shelf @ +10 dB) en Pista 1
    engine.updateChannel(0, {
      ...curChannels[0],
      inputSelect: 'tape',
      eqModelId: 'teac-144',
      eqLowMidFreqHz: 100,
      eqLowMidGainDb: 10,
      fader: 0.75,
    });
    const mixBax = engine.renderStereoMixdown('Baxandall Test');

    // 2) Cambiar únicamente el módulo EQ a CATSAM 244 (Paramétrico centrado en 400 Hz @ +15 dB)
    engine.updateChannel(0, {
      ...engine.getSnapshot().session.mixer.channels[0],
      eqModelId: 'tascam-244',
      eqLowMidFreqHz: 400,
      eqLowMidGainDb: 15,
    });
    const mixParam = engine.renderStereoMixdown('Parametric Test');

    const rmsWindow = (buf: Float32Array) => {
      let s = 0;
      const start = Math.floor(sr * 0.15);
      const end = Math.min(buf.length, Math.floor(sr * 0.85));
      for (let i = start; i < end; i++) s += buf[i] * buf[i];
      return Math.sqrt(s / Math.max(1, end - start));
    };

    const rmsBax = rmsWindow(mixBax.externalSupport.leftChannel);
    const rmsParam = rmsWindow(mixParam.externalSupport.leftChannel);
    expect(rmsBax).toBeGreaterThan(0.01);
    expect(rmsParam).toBeGreaterThan(rmsBax * 1.6);

    // 3) Verificar también que cambiar PRE entre CATE 144 (2.5V Clase A, sin LED OL) y CATSAM 244 (5.6V diferencial, OL +22 dB)
    //    modifica realmente la respuesta y el headroom en AudioEngine
    const engPre = new AudioEngine(undefined, { machineId: 'teac-144' });
    const preCh = engPre.getSnapshot().session.mixer.channels[0];
    engPre.updateChannel(0, {
      ...preCh,
      inputSelect: 'mic-line',
      preampModelId: 'teac-144',
      trimDb: 24,
      fader: 0.75,
    });
    engPre.setMasterFader(0.75);
    const kernel = (
      engPre as unknown as {
        ensureLocalKernelSynced: (immediate?: boolean) => import('../../dsp/tape/TapeCoreKernel').Tascam244DspKernel;
      }
    ).ensureLocalKernelSynced(true);
    const n = 512;
    const probeIn = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      probeIn[i] = 0.9 * Math.sin((2 * Math.PI * 1000 * i) / sr); // +23.1 dB sobre 0 VU
    }
    const silent = new Float32Array(n);
    const outL = new Float32Array(n);
    const outR = new Float32Array(n);
    const lineL = new Float32Array(n);
    const lineR = new Float32Array(n);
    kernel.processBlock({
      inputs: [probeIn, silent, silent, silent],
      outputs: [outL, outR],
      lineOut: [lineL, lineR],
      blockSize: n,
    });
    const rmsPre144 = Math.sqrt(lineL.reduce((acc, v) => acc + v * v, 0) / n);
    const ol144 = kernel.getTelemetrySnapshot().channelOverloadLeds[0];

    engPre.updateChannel(0, {
      ...engPre.getSnapshot().session.mixer.channels[0],
      preampModelId: 'tascam-244',
      trimDb: 24,
    });
    outL.fill(0);
    outR.fill(0);
    lineL.fill(0);
    lineR.fill(0);
    kernel.processBlock({
      inputs: [probeIn, silent, silent, silent],
      outputs: [outL, outR],
      lineOut: [lineL, lineR],
      blockSize: n,
    });
    const rmsPre244 = Math.sqrt(lineL.reduce((acc, v) => acc + v * v, 0) / n);
    const ol244 = kernel.getTelemetrySnapshot().channelOverloadLeds[0];
    expect(ol144).toBe(false);
    expect(ol244).toBe(true);
    expect(rmsPre244).toBeGreaterThan(rmsPre144 * 1.15);

    engine.dispose();
    engPre.dispose();
  }, 30000);
});
