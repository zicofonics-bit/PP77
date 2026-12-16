import { describe, expect, it } from 'vitest';
import { createCassetteState, SparseTapeMedium } from '../../cassette/Cassette';
import {
  AKAI_MK20_CARTRIDGE_FORMAT,
  getPhysicalTapeGeometry,
} from '../../cassette/CassetteFormat';
import {
  analyzeTapeCompatibility,
  DEFAULT_EXPERIMENTAL_LAB_CONFIG,
} from '../../cassette/TapeCompatibility';
import { PhysicalTapeHeadCoupler } from '../../dsp/heads/PhysicalTapeHeadCoupler';
import { AudioEngine } from '../../engine/AudioEngine';
import { listRegisteredMachines } from '../../machines/MachineRegistry';
import { FOSTEX_X15_HARDWARE_CONFIG } from '../../machines/fostexX15/FostexX15Config';
import { TASCAM_244_HARDWARE_CONFIG } from '../../machines/tascam244/Tascam244Config';

describe('Parte I — Sistema Universal de Soportes Físicos, Geometría y Compatibilidad', () => {
  it('distingue geometría física 3.81 mm Compact Cassette vs 12.7 mm MK20 y bloquea Case C sin conversión automática', () => {
    const ccGeom = getPhysicalTapeGeometry('tascam-244-special-4-track');
    const mk20Geom = getPhysicalTapeGeometry('akai-mk20-cartridge');

    expect(ccGeom.tapeWidthMm).toBeCloseTo(3.81, 2);
    expect(ccGeom.physicalAudioTrackCount).toBe(4);
    expect(mk20Geom.tapeWidthMm).toBeCloseTo(12.7, 2);
    expect(mk20Geom.physicalAudioTrackCount).toBe(12);
    expect(AKAI_MK20_CARTRIDGE_FORMAT.trackCount).toBe(12);

    // Verificar que Akai MG1212 NO está registrado como máquina emulada
    const machineIds = listRegisteredMachines().map((m) => m.machineId);
    expect(machineIds).not.toContain('akai-mg1212');

    const engine = new AudioEngine(undefined, { machineId: 'tascam-244' });
    const mk20State = createCassetteState({
      id: 'cas-mk20-test',
      label: 'MK20 Cartucho Externo',
      formulationId: 'akai-mk20-oxide',
      lengthCode: 'MK20-20',
      formatId: 'akai-mk20-cartridge',
    });
    const mk20Bundle = {
      state: { ...mk20State, originMachineId: 'akai-mk20-external', recordedTrackCount: 12 },
      sampleRate: 48000,
      chunks: [],
      updatedAtMs: Date.now(),
    };

    const compat = engine.analyzeCassetteBundleCompatibility(mk20Bundle);
    expect(compat.caseType).toBe('D');
    expect(compat.compatibilityLevel).toBe('D');
    expect(compat.isPhysicalMediumCompatible).toBe(false);
    expect(compat.canMountNormally).toBe(false);
    expect(compat.blockedReason).toBeTruthy();

    // Intentar montar normalmente debe rechazar sin convertir 12 pistas en 4
    const insertRes = engine.insertCassetteBundle(mk20Bundle);
    expect(insertRes.ok).toBe(false);
    expect(insertRes.error).toBeTruthy();

    engine.dispose();
  });

  it('Caso A y Caso B: preserva consecuencias físicas reales de velocidad, pitch, NR y EQ sin inversión automática', () => {
    // Grabación hecha en Fostex X-15 (1 7/8 ips, sin NR) -> abierta en TASCAM 244 (3 3/4 ips, DBX)
    const x15Cassette = createCassetteState({
      id: 'cas-x15-1875',
      label: 'Cinta X-15 1⅞ ips',
      formulationId: 'tdk-sa',
      lengthCode: 'C-60',
      hardwareConfig: FOSTEX_X15_HARDWARE_CONFIG,
    });
    const compatB = analyzeTapeCompatibility(x15Cassette, TASCAM_244_HARDWARE_CONFIG, {
      activeMachineSpeedIps: 3.75,
      activeMachineNrSystem: 'dbx-type-ii',
    });

    expect(compatB.caseType).toBe('B');
    expect(compatB.canMountNormally).toBe(true);
    expect(compatB.hasSpeedMismatch).toBe(true);
    expect(compatB.playbackRateMultiplier).toBeCloseTo(2.0, 2);
    expect(compatB.pitchShiftSemitones).toBeCloseTo(12, 1);

    // Misma máquina y velocidad -> Caso A
    const compatA = analyzeTapeCompatibility(x15Cassette, FOSTEX_X15_HARDWARE_CONFIG, {
      activeMachineSpeedIps: 1.875,
      activeMachineNrSystem: 'none',
    });
    expect(compatA.caseType).toBe('A');
    expect(compatA.playbackRateMultiplier).toBeCloseTo(1.0, 4);

    // Cassette estéreo convencional (Cara A forward 1-2, Cara B reverse 3-4) en cabezal unidireccional 4-pistas:
    // con la inversión de cinta desactivada debe rechazarse (Clase D) y NO habilitar lectura inversa 3-4.
    const stereoTape = createCassetteState({
      id: 'cas-stereo-ab',
      label: 'Cassette Estéreo 2+2',
      formulationId: 'tdk-d',
      lengthCode: 'C-60',
      formatId: 'conventional-stereo-cassette',
    });
    const compatStereo = analyzeTapeCompatibility(stereoTape, TASCAM_244_HARDWARE_CONFIG, {
      experimentalLab: { enabled: true },
    });
    expect(compatStereo.caseType).toBe('D');
    expect(compatStereo.isPhysicalMediumCompatible).toBe(false);
    expect(compatStereo.canMountNormally).toBe(false);
    expect(compatStereo.canMountWithExperimentalLab).toBe(false);
    expect(compatStereo.hasBidirectionalReverseTracks).toBe(false);
    expect(compatStereo.couplingRows.every((r) => !r.hasReversePickup && r.totalPickupGain === 0)).toBe(true);
  });

  it('Caso D: executeTapeTransfer genera una copia nueva con trazabilidad sin destruir el soporte origen', () => {
    const engine = new AudioEngine(undefined, { machineId: 'teac-144' });
    const refRes = engine.recallPermanentReferenceCassette('teac-144');
    expect(refRes.ok).toBe(true);
    const originId = engine.getSnapshot().cassette.id;

    const xfer = engine.executeTapeTransfer('line-outs-direct', {
      targetMachineId: 'tascam-246',
      label: 'Transfer Line TEAC→246',
      mountResult: true,
    });
    expect(xfer.ok).toBe(true);
    expect(xfer.provenance?.procedure).toBe('line-outs-direct');
    expect(xfer.provenance?.sourceCassetteId).toBe(originId);
    expect(xfer.provenance?.targetMachineId).toBe('tascam-246');
    expect(xfer.bundle?.state.isPermanentReference).toBe(false);
    expect(xfer.bundle?.state.shellState.label).toBe('Transfer Line TEAC→246');

    engine.dispose();
  }, 30000);

  it('Laboratorio Experimental (opt-in): desplazamiento transversal genera acoplamiento adyacente, pero no habilita lectura inversa ni medios 2+2', () => {
    const sampleRate = 48000;
    const tape = new SparseTapeMedium(10, 0.09525, sampleRate, 4);
    const toneP2 = new Float32Array(1024);
    for (let i = 0; i < toneP2.length; i++) {
      toneP2[i] = Math.sin((2 * Math.PI * 440 * i) / sampleRate) * 0.5;
    }
    tape.writeBlock(1, 0, toneP2, toneP2.length);

    const cas = createCassetteState({
      id: 'cas-lab',
      label: 'Cinta Lab',
      formulationId: 'tdk-sa',
      lengthCode: 'C-60',
      hardwareConfig: TASCAM_244_HARDWARE_CONFIG,
    });

    const coupler = new PhysicalTapeHeadCoupler(sampleRate);
    coupler.configure({
      cassette: cas,
      hardwareConfig: TASCAM_244_HARDWARE_CONFIG,
      experimentalLab: DEFAULT_EXPERIMENTAL_LAB_CONFIG,
    });
    // Sin lab, cabezal 1 no lee pista 2
    expect(Math.abs(coupler.readCoupledTrackSample(tape, 0, 200 * (0.09525 / sampleRate), false))).toBe(0);

    // Con desplazamiento +0.90 mm (hacia pista 2) en Lab Experimental, cabezal 1 capta pista 2
    coupler.configure({
      cassette: cas,
      hardwareConfig: TASCAM_244_HARDWARE_CONFIG,
      experimentalLab: {
        enabled: true,
        virtualHeadOffsetMm: 0.9,
      },
    });
    let maxPickup = 0;
    for (let s = 10; s < 300; s++) {
      maxPickup = Math.max(
        maxPickup,
        Math.abs(coupler.readCoupledTrackSample(tape, 0, s * (0.09525 / sampleRate), false))
      );
    }
    expect(maxPickup).toBeGreaterThan(0.15);

    // Un cassette estéreo 2+2 permanece bloqueado en PhysicalTapeHeadCoupler incluso con Lab Experimental activo
    const stereoTape = new SparseTapeMedium(85.725, 0.047625, sampleRate, 4);
    stereoTape.writeBlock(2, 0, toneP2, toneP2.length);
    const stereoCas = createCassetteState({
      id: 'cas-stereo-blocked',
      label: 'Stereo 2+2 Bloqueado',
      formulationId: 'tdk-d',
      lengthCode: 'C-60',
      formatId: 'conventional-stereo-cassette',
    });
    coupler.configure({
      cassette: stereoCas,
      hardwareConfig: TASCAM_244_HARDWARE_CONFIG,
      experimentalLab: { enabled: true },
    });
    expect(coupler.isCompatibleOrLabEnabled()).toBe(false);
    expect(coupler.readCoupledTrackSample(stereoTape, 2, 0.01, false)).toBe(0);
  });
});
