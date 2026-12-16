import { describe, expect, it } from 'vitest';
import { PROJECT_SAMPLE_RATE } from '../../audio/AudioStandard';
import {
  computeCassetteAdditionalWowFlutterPercent,
  createCassetteState,
  getTapeMediumPhysicalSpec,
  SparseTapeMedium,
} from '../../cassette/Cassette';
import { getPhysicalTapeGeometry } from '../../cassette/CassetteFormat';
import {
  exportPortableCassettePackage,
  parsePortableCassettePackage,
  restoreTapeMediumFromChunks,
  serializeTapeMediumToChunks,
  StoredCassetteBundle,
} from '../../cassette/CassetteLibrary';
import { analyzeTapeCompatibility } from '../../cassette/TapeCompatibility';
import { MagneticTapeStage } from '../../dsp/tape/MagneticTapeStage';
import { Tascam244DspKernel } from '../../dsp/tape/TapeCoreKernel';
import { AudioEngine } from '../../engine/AudioEngine';
import { TransportEngine } from '../../engine/TransportEngine';
import { WorkletProcessorCore } from '../../engine/WorkletProcessorCore';
import type { MachineId } from '../../machines/Machine';
import { listRegisteredMachines, resolveMachineHardwareConfig } from '../../machines/MachineRegistry';
import { ClarionXa5500StereoDeck } from '../../machines/clarion5500/ClarionXa5500StereoDeck';
import { ClarionXd5500RecorderUnit } from '../../machines/clarion5500/ClarionXd5500RecorderUnit';
import type { Clarion5500SystemSessionExtension } from '../../machines/clarion5500/Clarion5500Types';
import { FOSTEX_X15_HARDWARE_CONFIG } from '../../machines/fostexX15/FostexX15Config';
import { FostexX15System } from '../../machines/fostexX15/FostexX15System';
import { TASCAM_244_HARDWARE_CONFIG } from '../../machines/tascam244/Tascam244Config';
import { Mt44RecorderUnit } from '../../machines/yamahaMt44/Mt44RecorderUnit';
import { createDefaultClarion5500SystemSessionExtension } from '../../session/MachineSessionExtensions';
import {
  exportPortableSessionPackage,
  parsePortableSessionPackage,
} from '../../session/SessionPersistence';

function measureRms(buf: Float32Array, start = 0): number {
  let sum = 0;
  const n = Math.max(1, buf.length - start);
  for (let i = start; i < buf.length; i++) {
    sum += buf[i] * buf[i];
  }
  return Math.sqrt(sum / n);
}

describe('PROMPT 1 — Sistema Universal de Cintas, Compatibilidad, DSP Físico y Modelos Históricos', () => {
  it('1. Modela el soporte físico de forma independiente a la máquina (geometría, bias, EQ, NR, calibración, desgaste y protección)', () => {
    const cas = createCassetteState({
      id: 'cas-univ-1',
      label: 'Cinta Independiente CrO2',
      formulationId: 'maxell-udxl-ii',
      lengthCode: 'C-90',
      hardwareConfig: TASCAM_244_HARDWARE_CONFIG,
    });
    cas.recordedCalibrationTrimDb = -2.5;
    cas.recordedBiasTrim = 0.58;
    cas.mechanicalState.frictionCoefficient = 1.45;
    cas.shellState.guideRollersSmooth = false;
    cas.shellState.writeProtected = true;

    const spec = getTapeMediumPhysicalSpec(cas);
    expect(spec.id).toBe('cas-univ-1');
    expect(spec.formatId).toBe('tascam-244-special-4-track');
    expect(spec.tapeWidthMm).toBeCloseTo(3.81, 2);
    expect(spec.physicalTrackCount).toBe(4);
    expect(spec.transverseGeometry.filter((t) => t.role === 'audio')).toHaveLength(4);
    expect(spec.supportedSpeedsIps).toContain(3.75);
    expect(spec.nominalDurationMinutes).toBeCloseTo(22.5, 2);
    expect(spec.formulationId).toBe('maxell-udxl-ii');
    expect(spec.biasNominal).toBeCloseTo(0.54, 2);
    expect(spec.recordedBiasTrim).toBeCloseTo(0.58, 2);
    expect(spec.recordEqMicroseconds).toBe(70);
    expect(spec.playbackEqMicroseconds).toBe(70);
    expect(spec.compatibleNrSystems).toContain('dbx-type-ii');
    expect(spec.calibrationTrimDb).toBeCloseTo(-2.5, 4);
    expect(spec.writeProtected).toBe(true);
    expect(spec.conservationScore).toBeGreaterThan(0);
    expect(spec.estimatedNoiseFloorDbfs).toBeLessThan(-40);
    expect(spec.estimatedWowFlutterPercent).toBeGreaterThan(
      getPhysicalTapeGeometry('tascam-244-special-4-track').intrinsicWowFlutterPercent
    );
    expect(spec.saturationBehavior.mol315HzOver0VuDb).toBeCloseTo(5.2, 2);
    expect(spec.usageAndWear.frictionCoefficient).toBeCloseTo(1.45, 2);
    expect(spec.recordingHistoryCount).toBeGreaterThanOrEqual(1);
  });

  it('2. Clasifica correctamente los 4 casos de compatibilidad (A/B/C/D) y bloquea físicamente Akai MK20 12.7 mm sin crear máquinas Akai', () => {
    const machineIds = listRegisteredMachines().map((m) => m.machineId);
    expect(machineIds).not.toContain('akai-mg1212');
    expect(machineIds.some((id) => id.toLowerCase().includes('akai'))).toBe(false);

    // Caso A: Compatibilidad física y funcional completa
    const tape244 = createCassetteState({
      id: 'cas-a',
      label: 'TASCAM 244 Nominal',
      formulationId: 'tdk-sa',
      lengthCode: 'C-60',
      hardwareConfig: TASCAM_244_HARDWARE_CONFIG,
    });
    const caseA = analyzeTapeCompatibility(tape244, TASCAM_244_HARDWARE_CONFIG, {
      activeMachineSpeedIps: 3.75,
      activeMachineNrSystem: 'dbx-type-ii',
    });
    expect(caseA.caseType).toBe('A');
    expect(caseA.compatibilityLevel).toBe('A');
    expect(caseA.canMountNormally).toBe(true);
    expect(caseA.restrictions).toHaveLength(0);

    // Caso B: Compatibilidad física con diferencias operativas (velocidad, calibración, bias, EQ, NR)
    const tapeFostexTypeI = createCassetteState({
      id: 'cas-b',
      label: 'Fostex X-15 Férrica 1⅞',
      formulationId: 'sony-chf',
      lengthCode: 'C-60',
      hardwareConfig: FOSTEX_X15_HARDWARE_CONFIG,
    });
    tapeFostexTypeI.recordedEqMicroseconds = 120;
    tapeFostexTypeI.recordedCalibrationTrimDb = -3.0;
    const caseB = analyzeTapeCompatibility(tapeFostexTypeI, TASCAM_244_HARDWARE_CONFIG, {
      activeMachineSpeedIps: 3.75,
      activeMachineNrSystem: 'dbx-type-ii',
    });
    expect(caseB.caseType).toBe('B');
    expect(caseB.canMountNormally).toBe(true);
    expect(caseB.hasSpeedMismatch).toBe(true);
    expect(caseB.hasNrMismatch).toBe(true);
    expect(caseB.hasEqMismatch).toBe(true);
    expect(caseB.hasFormulationMismatch).toBe(true);
    expect(caseB.hasCalibrationMismatch).toBe(true);
    expect(caseB.playbackRateMultiplier).toBeCloseTo(2.0, 2);

    // Caso C: Compatibilidad limitada explícita (falta foil MT44 o lengüeta solo lectura; SIN lectura inversa 2+2)
    const stereoTape = createCassetteState({
      id: 'cas-d-stereo-2plus2',
      label: 'Cassette Estéreo 2+2',
      formulationId: 'tdk-d',
      lengthCode: 'C-60',
      formatId: 'conventional-stereo-cassette',
    });
    for (const id of ['teac-144', 'fostex-250', 'tascam-244', 'clarion-5500', 'fostex-x15', 'yamaha-mt44', 'tascam-246'] as const) {
      const hw = resolveMachineHardwareConfig(id).hardwareConfig;
      const stereoRejected = analyzeTapeCompatibility(stereoTape, hw);
      expect(stereoRejected.caseType).toBe('D');
      expect(stereoRejected.canMountNormally).toBe(false);
      expect(stereoRejected.hasBidirectionalReverseTracks).toBe(false);
    }

    const wpTape = createCassetteState({
      id: 'cas-c-wp',
      label: 'Cinta Protegida',
      formulationId: 'tdk-sa',
      lengthCode: 'C-60',
      hardwareConfig: TASCAM_244_HARDWARE_CONFIG,
    });
    wpTape.shellState.writeProtected = true;
    const caseCWp = analyzeTapeCompatibility(wpTape, TASCAM_244_HARDWARE_CONFIG, {
      activeMachineSpeedIps: 3.75,
      activeMachineNrSystem: 'dbx-type-ii',
    });
    expect(caseCWp.caseType).toBe('C');
    expect(caseCWp.isWriteProtected).toBe(true);

    const mt44Hw = resolveMachineHardwareConfig('yamaha-mt44').hardwareConfig;
    const noFoilMt44 = createCassetteState({
      id: 'cas-c-mt44',
      label: 'Sin Reflector MT44',
      formulationId: 'tdk-sa',
      lengthCode: 'C-60',
      hardwareConfig: mt44Hw,
    });
    const caseCMt44 = analyzeTapeCompatibility(noFoilMt44, mt44Hw, {
      mt44ReflectiveFoilPresent: false,
    });
    expect(caseCMt44.caseType).toBe('C');

    // Caso D: Incompatibilidad física (12.7 mm Akai MK20 vs 3.81 mm Compact Cassette)
    const mk20State = createCassetteState({
      id: 'cas-d-mk20',
      label: 'MK20 Externo',
      formulationId: 'akai-mk20-oxide',
      lengthCode: 'MK20-20',
      formatId: 'akai-mk20-cartridge',
    });
    const mk20Bundle: StoredCassetteBundle = {
      state: mk20State,
      sampleRate: PROJECT_SAMPLE_RATE,
      chunks: [],
      updatedAtMs: Date.now(),
    };
    const caseD = analyzeTapeCompatibility(mk20State, TASCAM_244_HARDWARE_CONFIG);
    expect(caseD.caseType).toBe('D');
    expect(caseD.isPhysicalMediumCompatible).toBe(false);
    expect(caseD.canMountNormally).toBe(false);

    const engine = new AudioEngine(undefined, { machineId: 'clarion-5500' });
    expect(engine.insertCassetteBundle(mk20Bundle).ok).toBe(false);
    expect(engine.insertSecondaryCassetteBundle(mk20Bundle).ok).toBe(false);
    engine.dispose();
  });

  it('3. Persiste en 48 kHz / 24-bit PCM sin conversión destructiva y recupera cintas tras cerrar/reabrir (incluyendo Clarion XD/XA independientes)', () => {
    const tape = new SparseTapeMedium(85.725, 0.09525, PROJECT_SAMPLE_RATE, 4);
    for (let i = 0; i < 4096; i++) {
      tape.writeSample(0, i, 0.45 * Math.sin((2 * Math.PI * 440 * i) / PROJECT_SAMPLE_RATE));
      tape.writeSample(2, i, 1.35 * Math.sin((2 * Math.PI * 880 * i) / PROJECT_SAMPLE_RATE));
    }
    const chunks = serializeTapeMediumToChunks(tape, 10, PROJECT_SAMPLE_RATE);
    expect(chunks.length).toBe(2);
    expect(chunks.every((c) => c.pcmEncoding === 'pcm24' && c.bitDepth === 24 && c.sampleRate === 48000)).toBe(true);
    const track2Chunk = chunks.find((c) => c.trackIndex === 2)!;
    expect(track2Chunk.pcmPeakScale).toBeGreaterThan(1.0);

    const casState = createCassetteState({
      id: 'cas-persist-canon',
      label: 'Master 24-bit',
      formulationId: 'tdk-sa',
      lengthCode: 'C-60',
      hardwareConfig: TASCAM_244_HARDWARE_CONFIG,
    });
    casState.recordedCalibrationTrimDb = 1.5;
    casState.shellState.writeProtected = true;

    const restoredTape = restoreTapeMediumFromChunks(casState, chunks, PROJECT_SAMPLE_RATE, 0.09525);
    expect(restoredTape.readSample(0, 500)).toBeCloseTo(tape.readSample(0, 500), 4);
    expect(restoredTape.readSample(2, 500)).toBeCloseTo(tape.readSample(2, 500), 4);
    expect(restoredTape.getAllocatedChunkCount(1)).toBe(0);
    expect(restoredTape.getAllocatedChunkCount(3)).toBe(0);

    // Cierre y reapertura en Clarion XD-5500 + XA-5500 con dos soportes independientes
    const clarion1 = new AudioEngine(undefined, { machineId: 'clarion-5500' });
    clarion1.insertNewBlankCassette({
      label: 'Cinta 4P XD-5500',
      formulationId: 'tdk-sa',
      lengthCode: 'C-60',
    });
    clarion1.insertNewBlankSecondaryCassette({
      label: 'Master Estéreo XA-5500',
      formulationId: 'tdk-ma',
      lengthCode: 'C-90',
    });
    clarion1.setSecondaryCassetteWriteProtected(true);
    clarion1.getTapeMedium().writeSample(0, 1200, 0.42);
    clarion1.getSecondaryTapeMedium()!.writeSample(1, 1200, -0.31);

    const primaryBundle = clarion1.getCassetteBundle();
    const secondaryBundle = clarion1.getSecondaryCassetteBundle()!;
    expect(primaryBundle.state.id).not.toBe(secondaryBundle.state.id);

    const clarionSess = {
      ...clarion1.getSnapshot().session,
      cassetteId: primaryBundle.state.id,
      machineExtensions: {
        ...clarion1.getSnapshot().session.machineExtensions,
        'clarion-5500': {
          ...(clarion1.getSnapshot().session.machineExtensions?.['clarion-5500'] as Clarion5500SystemSessionExtension),
          secondaryCassetteId: secondaryBundle.state.id,
        },
      },
    };
    const pkgJson = exportPortableSessionPackage(clarionSess, primaryBundle, secondaryBundle);
    const casJson = exportPortableCassettePackage(
      primaryBundle.state,
      clarion1.getTapeMedium(),
      PROJECT_SAMPLE_RATE
    );
    clarion1.dispose();

    const parsedPkg = parsePortableSessionPackage(pkgJson);
    const parsedCas = parsePortableCassettePackage(casJson);
    expect(parsedCas.state.id).toBe(primaryBundle.state.id);

    const clarion2 = new AudioEngine(undefined, { machineId: 'clarion-5500' });
    clarion2.loadFullSession(parsedPkg.session, parsedPkg.cassette, parsedPkg.secondaryCassette);

    const restoredPrimary = clarion2.getSnapshot().cassette;
    const restoredSecondary = clarion2.getSecondaryCassetteState()!;
    expect(restoredPrimary.shellState.label).toBe('Cinta 4P XD-5500');
    expect(restoredPrimary.shellState.writeProtected).toBe(false);
    expect(restoredSecondary.shellState.label).toBe('Master Estéreo XA-5500');
    expect(restoredSecondary.formulationId).toBe('tdk-ma');
    expect(restoredSecondary.shellState.writeProtected).toBe(true);
    expect(clarion2.getTapeMedium().readSample(0, 1200)).toBeCloseTo(0.42, 4);
    expect(clarion2.getSecondaryTapeMedium()!.readSample(1, 1200)).toBeCloseTo(-0.31, 4);
    clarion2.dispose();
  });

  it('4. Produce consecuencias audibles y medibles reales de calibración, bias, velocidad y desgaste mecánico sin alterar el medio crudo', () => {
    // 4.1 Calibración (+/- dB) y Formulación/Bias producen diferencias medibles en MagneticTapeStage
    const stageRef = new MagneticTapeStage(PROJECT_SAMPLE_RATE);
    stageRef.configure('tdk-sa', 0.5, 1.0, undefined, 0);
    const stageHotCal = new MagneticTapeStage(PROJECT_SAMPLE_RATE);
    stageHotCal.configure('tdk-sa', 0.5, 1.0, undefined, 4.5);
    const stageTypeI = new MagneticTapeStage(PROJECT_SAMPLE_RATE);
    stageTypeI.configure('sony-chf', 0.5, 1.0, undefined, 0); // +0.22 over-bias vs TDK SA

    const n = 8192;
    const outRefLf = new Float32Array(n);
    const outHotLf = new Float32Array(n);
    const outRefHf = new Float32Array(n);
    const outTypeIHf = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const sLf = 0.03 * Math.sin((2 * Math.PI * 440 * i) / PROJECT_SAMPLE_RATE);
      const sHf = 0.05 * Math.sin((2 * Math.PI * 6000 * i) / PROJECT_SAMPLE_RATE);
      outRefLf[i] = stageRef.processPlaybackSample(stageRef.processRecordSample(sLf), true);
      outHotLf[i] = stageHotCal.processPlaybackSample(stageHotCal.processRecordSample(sLf), true);
      outRefHf[i] = stageRef.processPlaybackSample(stageRef.processRecordSample(sHf), true);
      outTypeIHf[i] = stageTypeI.processPlaybackSample(stageTypeI.processRecordSample(sHf), true);
    }
    const rmsRefLf = measureRms(outRefLf, 2048);
    const rmsHotLf = measureRms(outHotLf, 2048);
    const rmsRefHf = measureRms(outRefHf, 2048);
    const rmsTypeIHf = measureRms(outTypeIHf, 2048);
    expect(rmsHotLf).toBeGreaterThan(rmsRefLf * 1.45);
    expect(rmsTypeIHf).toBeLessThan(rmsRefHf * 0.88);

    // 4.2 Diferencia de velocidad 1⅞ ips -> 3¾ ips duplica la tasa de lectura en Tascam244DspKernel sin convertir muestras
    const tape = new SparseTapeMedium(85.725, 0.09525, PROJECT_SAMPLE_RATE, 4);
    for (let i = 0; i < 4800; i++) {
      tape.writeSample(0, i, 0.2 * Math.sin((2 * Math.PI * 440 * i) / PROJECT_SAMPLE_RATE));
    }
    const sampleBefore = tape.readSample(0, 1000);
    const transport = new TransportEngine(
      85.725,
      TASCAM_244_HARDWARE_CONFIG.transport,
      TASCAM_244_HARDWARE_CONFIG.cassette.defaultFormatSpec
    );
    const kernel = new Tascam244DspKernel(
      PROJECT_SAMPLE_RATE,
      tape,
      transport,
      TASCAM_244_HARDWARE_CONFIG
    );
    const x15Cas = createCassetteState({
      id: 'cas-x15-speed',
      label: 'X15 Speed',
      formulationId: 'tdk-sa',
      lengthCode: 'C-60',
      hardwareConfig: FOSTEX_X15_HARDWARE_CONFIG,
    });
    kernel.configureHeadCoupling({
      cassette: x15Cas,
      activeMachineSpeedMps: 0.09525,
    });
    transport.pressPlay();
    const outL = new Float32Array(256);
    const outR = new Float32Array(256);
    for (let b = 0; b < 12; b++) {
      kernel.processBlock({ inputs: [], outputs: [outL, outR], blockSize: 256 });
    }
    expect(transport.getPositionMeters()).toBeGreaterThan(
      0.09525 * ((12 * 256) / PROJECT_SAMPLE_RATE) * 0.65
    );
    expect(tape.readSample(0, 1000)).toBe(sampleBefore);

    // 4.3 Desgaste mecánico incrementa el Wow & Flutter aplicado al transporte
    const wornCas = createCassetteState({ id: 'cas-worn', label: 'Desgastada', lengthCode: 'C-60' });
    wornCas.mechanicalState.frictionCoefficient = 2.0;
    wornCas.mechanicalState.tensionAnomalies = 3;
    wornCas.shellState.guideRollersSmooth = false;
    wornCas.shellState.housingIntact = false;
    const addWf = computeCassetteAdditionalWowFlutterPercent(wornCas);
    expect(addWf).toBeGreaterThan(0.15);
    transport.setMediumWowFlutterPercent(addWf);
    expect(transport.getMediumWowFlutterPercent()).toBeCloseTo(addWf, 5);
  });

  it('5. Bloquea toda escritura en cintas con writeProtected=true en motores y máquinas y genera nuevo medio trazable en transferencias', () => {
    const engine = new AudioEngine(undefined, { machineId: 'tascam-244' });
    engine.getTapeMedium().writeSample(0, 500, 0.25);
    expect(engine.setCassetteWriteProtected(true).ok).toBe(true);
    expect(engine.getSnapshot().cassette.shellState.writeProtected).toBe(true);

    const ch0 = engine.getSnapshot().session.mixer.channels[0];
    engine.updateChannel(0, {
      ...ch0,
      inputSelect: 'mic-line',
      busLAssign: 1,
      recArmed: true,
    });
    const recRes = engine.pressRecordReady();
    expect(recRes.ok).toBe(false);
    expect(recRes.errorMessage).toMatch(/sólo lectura|protegid/i);

    expect(() =>
      engine.importExternalMixdownToTrackPair(
        {
          id: 'mix-test',
          title: 'Ext',
          format: 'external-stereo-wav',
          deviceUsed: 'tascam-244',
          sourceMachineId: 'tascam-244',
          sourceCassetteId: 'cas-ext',
          sampleRate: PROJECT_SAMPLE_RATE,
          durationSeconds: 0.1,
          createdAtIso: new Date().toISOString(),
          leftChannel: new Float32Array(480),
          rightChannel: new Float32Array(480),
        },
        '1-2'
      )
    ).toThrow(/sólo lectura|protegid/i);

    expect(() =>
      engine.addPhysicalDefectAtCurrentPosition({
        type: 'dropout-brief',
        lengthMeters: 0.1,
        severity: 0.5,
        affectedTracks: [1],
      })
    ).toThrow(/sólo lectura|protegid/i);

    // WorkletProcessorCore respeta primaryWriteProtected incluso si llega mensaje 'record'
    const core = new WorkletProcessorCore(PROJECT_SAMPLE_RATE, () => {}, undefined, 'tascam-244');
    core.handleMessage({
      type: 'cassetteProfile',
      formulationId: 'tdk-sa',
      biasOffset: 0.5,
      coercivityRetention: 1.0,
      defects: [],
      writeProtected: true,
    });
    core.handleMessage({ type: 'record', active: true });
    const inBuf = new Float32Array(128).fill(0.4);
    const outL = new Float32Array(128);
    const outR = new Float32Array(128);
    core.process([inBuf, undefined, undefined, undefined], outL, outR, 128);
    expect(engine.getTapeMedium().readSample(0, 500)).toBeCloseTo(0.25, 5);

    // Transferencia genera un nuevo soporte editable independiente sin destruir el origen protegido
    const sourceId = engine.getSnapshot().cassette.id;
    const xfer = engine.executeTapeTransfer('compatible-tape-dub', {
      targetMachineId: 'tascam-246',
      label: 'Copia Editable Transferida',
      mountResult: true,
    });
    expect(xfer.ok).toBe(true);
    expect(xfer.bundle?.state.id).not.toBe(sourceId);
    expect(xfer.bundle?.state.shellState.writeProtected).toBe(false);
    expect(xfer.provenance?.sourceCassetteId).toBe(sourceId);
    expect(xfer.provenance?.targetMachineId).toBe('tascam-246');
    engine.dispose();

    // 5.2 Bloqueo directo en FostexX15System, Mt44RecorderUnit, ClarionXd5500RecorderUnit y ClarionXa5500StereoDeck
    const x15Tape = new SparseTapeMedium(85.725, 0.047625, PROJECT_SAMPLE_RATE, 4);
    const x15Transport = new TransportEngine(
      85.725,
      FOSTEX_X15_HARDWARE_CONFIG.transport,
      FOSTEX_X15_HARDWARE_CONFIG.cassette.defaultFormatSpec
    );
    const x15 = new FostexX15System({
      sampleRate: PROJECT_SAMPLE_RATE,
      tapeMedium: x15Tape,
      transport: x15Transport,
    });
    x15.setPrimaryWriteProtected(true);
    x15Transport.pressRecord();
    x15.processBlock(
      {
        extInA: new Float32Array(128).fill(0.4),
        extInB: null,
      },
      128
    );
    expect(x15Tape.getAllocatedChunkCount(0)).toBe(0);

    const mt44Tape = new SparseTapeMedium(85.725, 0.0475, PROJECT_SAMPLE_RATE, 4);
    const mt44Unit = new Mt44RecorderUnit({ sampleRate: PROJECT_SAMPLE_RATE, tapeMedium: mt44Tape });
    mt44Unit.setPrimaryWriteProtected(true);
    mt44Unit.setTrackMode(1, 'rec');
    mt44Unit.pressRecord();
    expect(mt44Unit.transport.getState()).not.toBe('RECORD');

    const xdTape = new SparseTapeMedium(85.725, 0.09525, PROJECT_SAMPLE_RATE, 4);
    const xd = new ClarionXd5500RecorderUnit({ sampleRate: PROJECT_SAMPLE_RATE, tape: xdTape });
    const xdBase = createDefaultClarion5500SystemSessionExtension().xd5500;
    xdBase.channels[0].mode = 'rec';
    xd.applySessionState(xdBase);
    xd.setPrimaryWriteProtected(true);
    xd.transport.pressRecord();
    for (let i = 0; i < 128; i++) {
      xd.processSample(0.5, 0, 0, 0, 0, 0, 0, 0, true);
    }
    expect(xdTape.getAllocatedChunkCount(0)).toBe(0);

    const xaTape = new SparseTapeMedium(85.725, 0.047625, PROJECT_SAMPLE_RATE, 2);
    const xaDeck = new ClarionXa5500StereoDeck({ sampleRate: PROJECT_SAMPLE_RATE, tape: xaTape });
    xaDeck.setSecondaryWriteProtected(true);
    const xaState = createDefaultClarion5500SystemSessionExtension().xa5500.stereoDeck;
    xaDeck.applyState(xaState);
    xaDeck.transport.pressRecord();
    for (let i = 0; i < 128; i++) {
      xaDeck.processSample(0.5, 0.5, true);
    }
    expect(xaTape.getAllocatedChunkCount(0)).toBe(0);
    expect(xaTape.getAllocatedChunkCount(1)).toBe(0);
  }, 30000);

  it('6. Preserva integridad histórica y funcionamiento de los 7 modelos existentes (incluyendo Clarion XD-5500 / XA-5500 independientes)', () => {
    const expected: ReadonlyArray<{ id: MachineId; speedIps: number }> = [
      { id: 'teac-144', speedIps: 3.75 },
      { id: 'fostex-250', speedIps: 3.75 },
      { id: 'tascam-244', speedIps: 3.75 },
      { id: 'clarion-5500', speedIps: 3.75 },
      { id: 'fostex-x15', speedIps: 1.875 },
      { id: 'yamaha-mt44', speedIps: 1.875 },
      { id: 'tascam-246', speedIps: 3.75 },
    ];

    for (const item of expected) {
      const { hardwareConfig } = resolveMachineHardwareConfig(item.id);
      expect(hardwareConfig.tapeSpeed.nominalSpeedIps).toBeCloseTo(item.speedIps, 3);

      const engine = new AudioEngine(undefined, { machineId: item.id });
      const snap = engine.getSnapshot();
      expect(snap.session.machineId).toBe(item.id);
      expect(snap.cassette.recordedTrackCount).toBe(hardwareConfig.controls.trackCount);

      if (item.id === 'clarion-5500') {
        expect(engine.getSecondaryCassetteState()).not.toBeNull();
        expect(engine.getSecondaryCassetteState()!.id).not.toBe(snap.cassette.id);
      } else {
        expect(engine.getSecondaryCassetteState()).toBeNull();
      }
      engine.dispose();
    }
  }, 30000);
});
