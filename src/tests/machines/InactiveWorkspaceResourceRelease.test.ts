import { describe, expect, it } from 'vitest';
import { TAPE_CHUNK_SAMPLES } from '../../cassette/Cassette';
import { AudioEngine } from '../../engine/AudioEngine';
import type { MachineId } from '../../machines/Machine';
import { makeChannelAutomationTarget } from '../../session/CaseAutomation';

describe('OPTIMIZACIÓN 07 — Liberación de recursos de máquinas inactivas', () => {
  it('libera referencias de ejecución, dirty tracking, chunks en cero y recursos temporales al cambiar de máquina sin perder datos de usuario', () => {
    const engine = new AudioEngine(undefined, { machineId: 'tascam-244' });
    const caseHost = engine.getCaseContainer();

    // 1. Modificar TASCAM 244 con PCM real, grabaciones, routing, automatización, mixer y transporte
    const tape244 = engine.getTapeMedium();
    const signal244 = new Float32Array(2048);
    for (let i = 0; i < signal244.length; i++) {
      signal244[i] = Math.sin(i * 0.05) * 0.45;
    }
    tape244.writeBlock(0, 0, signal244, signal244.length);
    const tempNonZero = new Float32Array(128).fill(0.15);
    tape244.writeBlock(1, TAPE_CHUNK_SAMPLES * 2, tempNonZero, 128);
    tape244.writeBlock(1, TAPE_CHUNK_SAMPLES * 2, new Float32Array(128), 128);
    expect(tape244.hasDirtyChunks()).toBe(true);
    expect(tape244.getAllocatedChunkCount(1)).toBe(1);

    const sess244 = engine.getSnapshot().session;
    sess244.tracks[0].recordings.push({
      id: 'rec-244-1',
      startPosition: 0,
      endPosition: 1.5,
      audioAssetId: 'asset-used-244',
      generation: 1,
      sourceMachineId: 'tascam-244',
      tapeProfileId: 'tdk-sa',
      recordingLevel: 0.8,
      speed: 3.75,
      dbxEnabled: true,
      eraseState: 'clean',
      recordedAtIso: '2026-12-15T00:00:00.000Z',
    });
    engine.updateChannel(0, { ...sess244.mixer.channels[0], trimDb: 24, fader: 0.63 });
    engine.setChannelAccessInsert(0, 'tape-saturator');
    const faderTarget = makeChannelAutomationTarget(1, 'fader');
    engine.setAutomationMode('write');
    engine.upsertAutomationPoint(faderTarget, 0.5, 0.41);
    engine.seekToMeters(1.25);

    // Simular assets inmutables (uno referenciado y otro huérfano) + segmentos latch y kernel local
    const internalEngine = engine as unknown as {
      immutableSources: Map<string, { id: string; label: string; sampleRate: number; channels: Float32Array[] }>;
      activeLatchedSegments: Map<string, { startMeters: number; value: number }>;
      ensureLocalKernelSynced: (immediate?: boolean) => unknown;
      kernel: unknown;
      analyserScratch: Float32Array | null;
    };
    internalEngine.immutableSources.set('asset-used-244', {
      id: 'asset-used-244',
      label: 'Used',
      sampleRate: 48000,
      channels: [new Float32Array([0.1, 0.2])],
    });
    internalEngine.immutableSources.set('asset-orphan-244', {
      id: 'asset-orphan-244',
      label: 'Orphan',
      sampleRate: 48000,
      channels: [new Float32Array([0.3, 0.4])],
    });
    internalEngine.activeLatchedSegments.set(faderTarget, { startMeters: 0.5, value: 0.41 });
    internalEngine.analyserScratch = new Float32Array(256);
    internalEngine.ensureLocalKernelSynced(true);
    expect(internalEngine.kernel).not.toBeNull();

    // 2. Cambiar a TEAC 144: TASCAM 244 debe liberar recursos de ejecución pero conservar datos persistentes
    const res144 = engine.selectMachine('teac-144');
    expect(res144.ok).toBe(true);
    expect(internalEngine.kernel).toBeNull();
    expect(internalEngine.analyserScratch).toBeNull();
    expect(internalEngine.activeLatchedSegments.size).toBe(0);

    const ws244Inactive = caseHost.getWorkspace('tascam-244');
    expect(ws244Inactive).toBeDefined();
    expect(ws244Inactive!.machine).toBeUndefined();
    expect(ws244Inactive!.tape.hasDirtyChunks()).toBe(false);
    expect(ws244Inactive!.tape.getAllocatedChunkCount(0)).toBeGreaterThan(0);
    expect(ws244Inactive!.tape.getAllocatedChunkCount(1)).toBe(0); // chunk todo-ceros compactado
    expect(ws244Inactive!.immutableSources.has('asset-used-244')).toBe(true);
    expect(ws244Inactive!.immutableSources.has('asset-orphan-244')).toBe(false);

    const statsAfter144 = caseHost.getWorkspaceStats();
    expect(statsAfter144.retainedRuntimeMachineCount).toBe(1); // solo la máquina activa tiene runtime Machine

    // 3. Visitar máquinas sin modificarlas (pristine) -> no deben acumularse como workspaces inactivos
    for (const untouched of ['fostex-250', 'fostex-x15', 'cutec-mr402'] as const) {
      engine.selectMachine(untouched);
    }
    // Ahora solo deben quedar tascam-244 (modificada) y la máquina activa actual (cutec-mr402)
    expect(caseHost.getWorkspaceStats().retainedMachineIds.sort()).toEqual(['cutec-mr402', 'tascam-244']);
    expect(caseHost.getWorkspaceStats().retainedRuntimeMachineCount).toBe(1);

    // 4. Visitar y modificar >4 máquinas en total (superando maxRetainedWorkspaces=4) -> NO debe eliminar ningún workspace modificado
    const modifiedMachines: MachineId[] = ['teac-144', 'fostex-250', 'yamaha-mt44', 'clarion-5500', 'tascam-246'];
    for (let idx = 0; idx < modifiedMachines.length; idx++) {
      const mId = modifiedMachines[idx];
      engine.selectMachine(mId);
      const t = engine.getTapeMedium();
      const pcm = new Float32Array(512);
      pcm[0] = 0.25 + idx * 0.05;
      t.writeBlock(0, 0, pcm, pcm.length);
      engine.setAuxReturnGain(0.2 + idx * 0.1);
      engine.seekToMeters(0.3 + idx * 0.1);
    }

    // Regresar a TASCAM 244 y comprobar reconstrucción bajo demanda y conservación íntegra de datos
    const res244Back = engine.selectMachine('tascam-244');
    expect(res244Back.ok).toBe(true);
    expect(caseHost.getWorkspace('tascam-244')?.machine).toBeDefined();
    expect(caseHost.getWorkspaceStats().retainedRuntimeMachineCount).toBe(1);
    expect(caseHost.getWorkspaceStats().retainedCount).toBe(6); // tascam-244 + 5 máquinas modificadas

    const snap244Back = engine.getSnapshot();
    expect(snap244Back.session.tracks[0].recordings).toHaveLength(1);
    expect(snap244Back.session.tracks[0].recordings[0].id).toBe('rec-244-1');
    expect(snap244Back.session.mixer.channels[0].trimDb).toBe(24);
    expect(snap244Back.session.mixer.channels[0].fader).toBeCloseTo(0.63, 5);
    expect(snap244Back.accessInserts[0]).toBe('tape-saturator');
    expect(
      engine.getAutomationState().lanes.find((l) => l.target === faderTarget)?.points
    ).toMatchObject([{ positionMeters: 0.5, value: 0.41 }]);
    expect(engine.getLiveTelemetry().transport.positionMeters).toBeCloseTo(1.25, 4);

    // Verificar PCM intacto en TASCAM 244
    const readBack244 = new Float32Array(2048);
    engine.getTapeMedium().readBlock(0, 0, readBack244, readBack244.length);
    for (let i = 0; i < signal244.length; i++) {
      expect(readBack244[i]).toBeCloseTo(signal244[i], 6);
    }

    // Verificar que las demás máquinas modificadas también conservan su PCM y estado al regresar
    for (let idx = 0; idx < modifiedMachines.length; idx++) {
      const mId = modifiedMachines[idx];
      engine.selectMachine(mId);
      const snap = engine.getSnapshot();
      expect(snap.auxReturnGain).toBeCloseTo(0.2 + idx * 0.1, 5);
      expect(engine.getLiveTelemetry().transport.positionMeters).toBeCloseTo(0.3 + idx * 0.1, 4);
      const checkBuf = new Float32Array(1);
      engine.getTapeMedium().readBlock(0, 0, checkBuf, 1);
      expect(checkBuf[0]).toBeCloseTo(0.25 + idx * 0.05, 5);
    }

    engine.dispose();
  });
});
