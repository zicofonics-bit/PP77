import { describe, expect, it, vi } from 'vitest';
import { SparseTapeMedium } from '../../cassette/Cassette';
import { AudioEngine } from '../../engine/AudioEngine';
import {
  buildProjectSaveArtifacts,
  createMemoryDirectoryAdapter,
  decodePcmWav,
  getLocalProjectRecord,
  openProjectFromDirectory,
  parsePortableProjectBundle,
  ProjectAutosaveCoordinator,
  ProjectDirectoryAdapter,
  ProjectSaveIncrementalCache,
  saveLocalProjectRecord,
  saveProjectCopyToDirectory,
  saveProjectToDirectory,
} from '../../session/ProjectManager';

function makeSine(sampleRate: number, seconds: number, freqHz: number, amp = 0.4): Float32Array {
  const n = Math.floor(sampleRate * seconds);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    out[i] = amp * Math.sin((2 * Math.PI * freqHz * i) / sampleRate);
  }
  return out;
}

describe('Optimización 10 — Autosave incremental, caché PCM y concurrencia segura', () => {
  it('SparseTapeMedium increments per-track revisions only on mutated tracks and trims without temp buffers', () => {
    const tape = new SparseTapeMedium(20, 0.0476, 48000, 4);
    const rev0 = tape.getTrackRevisions();
    expect(rev0).toEqual([0, 0, 0, 0]);
    expect(tape.getTrackTrimmedSampleLength(0)).toBe(0);

    const tone = makeSine(48000, 0.1, 440, 0.5);
    tape.writeBlock(1, 0, tone, tone.length); // Track 2 only
    expect(tape.getTrackRevision(0)).toBe(0);
    expect(tape.getTrackRevision(1)).toBe(1);
    expect(tape.getTrackRevision(2)).toBe(0);
    expect(tape.getTrackRevision(3)).toBe(0);
    expect(tape.getTrackTrimmedSampleLength(1)).toBe(tone.length);
    expect(tape.getTrackTrimmedSampleLength(0)).toBe(0);

    // Pause dirty tracking (e.g. session load); revision still tracks real PCM mutation
    tape.setDirtyTrackingPaused(true);
    tape.writeBlock(2, 0, tone, tone.length);
    tape.setDirtyTrackingPaused(false);
    expect(tape.getTrackRevision(2)).toBe(1);
    expect(tape.getTrackRevision(1)).toBe(1);

    tape.eraseRange(1, 0, 100);
    expect(tape.getTrackRevision(1)).toBe(2);
    expect(tape.getTrackRevision(0)).toBe(0);
  });

  it('AudioEngine.getTrackPcmBuffers reuses unchanged track Float32Arrays and only re-reads modified tracks', async () => {
    const engine = new AudioEngine(undefined, { machineId: 'teac-144' });
    await engine.createNewProjectSession({
      name: 'Incremental_PCM_Engine',
      machineId: 'teac-144',
      sampleRate: 48000,
      seedDemo: false,
    });

    const t1 = makeSine(48000, 0.15, 440, 0.4);
    const t2 = makeSine(48000, 0.15, 880, 0.35);
    engine.loadTrackPcmBuffers([t1, t2, null, null], 48000);

    const tape = (engine as unknown as { tape: SparseTapeMedium }).tape;
    const readBlockSpy = vi.spyOn(tape, 'readBlock');

    // First extraction reads tracks 1 and 2 (tracks 3 and 4 have trimmed length 0 -> no readBlock needed)
    const first = await engine.getTrackPcmBuffers();
    expect(first.changedTrackIndices).toEqual([0, 1, 2, 3]);
    expect(readBlockSpy).toHaveBeenCalledTimes(2);
    readBlockSpy.mockClear();

    // Mixer-only edit (fader/pan/EQ): ZERO tape mutations -> ZERO readBlock calls, exact same buffer refs!
    engine.updateChannel(0, { ...engine.getSnapshot().session.mixer.channels[0], fader: 0.55, pan: -0.4 });
    const second = await engine.getTrackPcmBuffers();
    expect(second.changedTrackIndices).toEqual([]);
    expect(readBlockSpy).toHaveBeenCalledTimes(0);
    expect(second.tracks[0]).toBe(first.tracks[0]);
    expect(second.tracks[1]).toBe(first.tracks[1]);
    expect(second.tracks[2]).toBe(first.tracks[2]);
    expect(second.tracks[3]).toBe(first.tracks[3]);

    // Modify ONLY Track 2 directly on active tape -> re-extracts ONLY Track 2
    const overdub = makeSine(48000, 0.2, 660, 0.3);
    tape.writeBlock(1, 0, overdub, overdub.length);
    const third = await engine.getTrackPcmBuffers();
    expect(third.changedTrackIndices).toEqual([1]);
    expect(readBlockSpy).toHaveBeenCalledTimes(1);
    expect(third.tracks[0]).toBe(first.tracks[0]); // Track 1 reused verbatim
    expect(third.tracks[1]).not.toBe(first.tracks[1]); // Track 2 refreshed
    expect(third.tracks[1].length).toBe(overdub.length);
    expect(third.tracks[2]).toBe(first.tracks[2]);
    expect(third.tracks[3]).toBe(first.tracks[3]);

    // Changing sample rate invalidates PCM cache and preserves audio
    readBlockSpy.mockClear();
    await engine.changeSessionSampleRate(44100, { createBackupCassette: false });
    const fourth = await engine.getTrackPcmBuffers();
    expect(fourth.sampleRate).toBe(44100);
    expect(fourth.changedTrackIndices).toEqual([0, 1, 2, 3]);
    expect(fourth.tracks[0]).not.toBe(first.tracks[0]);

    engine.dispose();
  });

  it('skips unchanged WAV re-encoding and disk writes on metadata autosaves, rewrites only modified tracks, and repairs deleted WAVs', async () => {
    const engine = new AudioEngine(undefined, { machineId: 'teac-144' });
    await engine.createNewProjectSession({
      name: 'Incremental_Save_Dir',
      machineId: 'teac-144',
      sampleRate: 48000,
      seedDemo: false,
    });
    engine.loadTrackPcmBuffers(
      [makeSine(48000, 0.1, 440, 0.4), makeSine(48000, 0.1, 554.37, 0.35), null, null],
      48000
    );

    const baseDir = createMemoryDirectoryAdapter('Incremental_Save_Dir');
    const writeBinarySpy = vi.fn(baseDir.writeBinary.bind(baseDir));
    const adapter: ProjectDirectoryAdapter = {
      ...baseDir,
      writeBinary: writeBinarySpy,
    };
    const cache = new ProjectSaveIncrementalCache();

    // 1. Initial save writes all 4 WAVs + Session/Proyecto.case + initial backup
    const snap1 = engine.getSnapshot();
    const pcm1 = await engine.getTrackPcmBuffers();
    const res1 = await saveProjectToDirectory(adapter, {
      projectId: 'proj-inc-1',
      name: 'Incremental_Save_Dir',
      machineId: 'teac-144',
      sampleRate: 48000,
      storageMode: 'directory',
      autosaveEnabled: true,
      session: snap1.session,
      cassette: snap1.cassette,
      trackBuffers: pcm1.tracks,
      tapeInstanceId: pcm1.tapeInstanceId,
      trackRevisions: pcm1.trackRevisions,
      incrementalCache: cache,
      detectedDevices: snap1.audioInputDevices,
      createBackup: true,
    });
    expect(writeBinarySpy).toHaveBeenCalledTimes(4);
    expect(res1.writtenWavPaths).toHaveLength(4);
    expect(res1.skippedWavPaths).toHaveLength(0);
    expect(res1.backupCreated).toBe(true);

    // 2. Mixer-only change + autosave: 0 WAV disk writes and identical WAV ArrayBuffer refs reused
    writeBinarySpy.mockClear();
    const ch0 = engine.getSnapshot().session.mixer.channels[0];
    engine.updateChannel(0, { ...ch0, fader: 0.42, pan: 0.65 });
    const snap2 = engine.getSnapshot();
    const pcm2 = await engine.getTrackPcmBuffers();
    const res2 = await saveProjectToDirectory(adapter, {
      projectId: 'proj-inc-1',
      name: 'Incremental_Save_Dir',
      machineId: 'teac-144',
      sampleRate: 48000,
      storageMode: 'directory',
      autosaveEnabled: true,
      session: snap2.session,
      cassette: snap2.cassette,
      trackBuffers: pcm2.tracks,
      tapeInstanceId: pcm2.tapeInstanceId,
      trackRevisions: pcm2.trackRevisions,
      incrementalCache: cache,
      detectedDevices: snap2.audioInputDevices,
      createBackup: true,
    });
    expect(writeBinarySpy).toHaveBeenCalledTimes(0);
    expect(res2.skippedWavPaths).toEqual([
      'Audio/Track_01.wav',
      'Audio/Track_02.wav',
      'Audio/Track_03.wav',
      'Audio/Track_04.wav',
    ]);
    for (let i = 0; i < 4; i++) {
      expect(res2.wavFiles[i].arrayBuffer).toBe(res1.wavFiles[i].arrayBuffer);
    }

    // 3. Edit ONLY Track 3 on tape -> writes ONLY Audio/Track_03.wav
    writeBinarySpy.mockClear();
    const tape = (engine as unknown as { tape: SparseTapeMedium }).tape;
    const track3Tone = makeSine(48000, 0.12, 330, 0.45);
    tape.writeBlock(2, 0, track3Tone, track3Tone.length);
    const snap3 = engine.getSnapshot();
    const pcm3 = await engine.getTrackPcmBuffers();
    const res3 = await saveProjectToDirectory(adapter, {
      projectId: 'proj-inc-1',
      name: 'Incremental_Save_Dir',
      machineId: 'teac-144',
      sampleRate: 48000,
      storageMode: 'directory',
      autosaveEnabled: true,
      session: snap3.session,
      cassette: snap3.cassette,
      trackBuffers: pcm3.tracks,
      tapeInstanceId: pcm3.tapeInstanceId,
      trackRevisions: pcm3.trackRevisions,
      incrementalCache: cache,
      detectedDevices: snap3.audioInputDevices,
      createBackup: true,
    });
    expect(writeBinarySpy).toHaveBeenCalledTimes(1);
    expect(res3.writtenWavPaths).toEqual(['Audio/Track_03.wav']);
    expect(res3.skippedWavPaths).toEqual([
      'Audio/Track_01.wav',
      'Audio/Track_02.wav',
      'Audio/Track_04.wav',
    ]);
    expect(res3.wavFiles[0].arrayBuffer).toBe(res1.wavFiles[0].arrayBuffer);
    expect(res3.wavFiles[2].arrayBuffer).not.toBe(res1.wavFiles[2].arrayBuffer);

    // 4. Missing file repair: delete Track_02.wav from disk and verify next save restores it
    writeBinarySpy.mockClear();
    baseDir.deleteFile('Audio/Track_02.wav');
    const res4 = await saveProjectToDirectory(adapter, {
      projectId: 'proj-inc-1',
      name: 'Incremental_Save_Dir',
      machineId: 'teac-144',
      sampleRate: 48000,
      storageMode: 'directory',
      autosaveEnabled: true,
      session: snap3.session,
      cassette: snap3.cassette,
      trackBuffers: pcm3.tracks,
      tapeInstanceId: pcm3.tapeInstanceId,
      trackRevisions: pcm3.trackRevisions,
      incrementalCache: cache,
      detectedDevices: snap3.audioInputDevices,
      createBackup: true,
    });
    expect(writeBinarySpy).toHaveBeenCalledTimes(1);
    expect(res4.writtenWavPaths).toEqual(['Audio/Track_02.wav']);
    expect(await baseDir.exists('Audio/Track_02.wav')).toBe(true);

    // 5. Full restore round-trip from directory preserves mixer state and all 3 audio tracks
    const opened = await openProjectFromDirectory(baseDir, []);
    expect(opened.inspection.ok).toBe(true);
    expect(opened.inspection.manifest.session.mixer.channels[0].fader).toBeCloseTo(0.42, 4);
    expect(opened.inspection.manifest.session.mixer.channels[0].pan).toBeCloseTo(0.65, 4);
    expect(opened.trackBuffers[0]?.length).toBe(4800);
    expect(opened.trackBuffers[1]?.length).toBe(4800);
    expect(opened.trackBuffers[2]?.length).toBe(track3Tone.length);

    // 6. Save Copy As writes all 4 WAVs cleanly to new directory without polluting original cache
    const copyDir = createMemoryDirectoryAdapter('Copy_Dir');
    const copyRes = await saveProjectCopyToDirectory(copyDir, {
      name: 'Copy_Dir',
      newName: 'Copy_Dir',
      machineId: 'teac-144',
      sampleRate: 48000,
      storageMode: 'directory',
      autosaveEnabled: true,
      session: snap3.session,
      cassette: snap3.cassette,
      trackBuffers: pcm3.tracks,
      tapeInstanceId: pcm3.tapeInstanceId,
      trackRevisions: pcm3.trackRevisions,
      incrementalCache: cache,
      detectedDevices: snap3.audioInputDevices,
    });
    expect(copyRes.writtenWavPaths).toHaveLength(4);
    expect(await copyDir.exists('Audio/Track_01.wav')).toBe(true);

    // 7. Local IndexedDB fallback save reuses cached base64 between bundle & backup and restores cleanly
    const localSave = await saveLocalProjectRecord({
      projectId: 'proj-inc-local',
      name: 'Local_Inc',
      machineId: 'teac-144',
      sampleRate: 48000,
      storageMode: 'indexeddb',
      autosaveEnabled: true,
      session: snap3.session,
      cassette: snap3.cassette,
      trackBuffers: pcm3.tracks,
      tapeInstanceId: pcm3.tapeInstanceId,
      trackRevisions: pcm3.trackRevisions,
      incrementalCache: new ProjectSaveIncrementalCache(),
      detectedDevices: snap3.audioInputDevices,
      createBackup: true,
    });
    expect(localSave.backupCreated).toBe(true);
    expect(localSave.record.backups[0].bundle.audioWavBase64).toBe(
      localSave.record.bundle.audioWavBase64
    );
    const stored = await getLocalProjectRecord('proj-inc-local');
    expect(stored).not.toBeNull();
    const parsedLocal = parsePortableProjectBundle(JSON.stringify(stored!.bundle), []);
    expect(parsedLocal.trackBuffers[2]?.length).toBe(track3Tone.length);

    // Verify cached artifact in buildProjectSaveArtifacts carries base64 for unmodified tracks
    const localArtifacts = buildProjectSaveArtifacts({
      projectId: 'proj-inc-local',
      name: 'Local_Inc',
      machineId: 'teac-144',
      sampleRate: 48000,
      storageMode: 'indexeddb',
      autosaveEnabled: true,
      session: snap3.session,
      cassette: snap3.cassette,
      trackBuffers: pcm3.tracks,
      tapeInstanceId: pcm3.tapeInstanceId,
      trackRevisions: pcm3.trackRevisions,
      incrementalCache: cache,
      detectedDevices: snap3.audioInputDevices,
    });
    expect(decodePcmWav(localArtifacts.wavFiles[0].arrayBuffer).channels[0].length).toBe(4800);

    engine.dispose();
  });

  it('ProjectAutosaveCoordinator serializes concurrent saves, preserves mid-save edits for trailing flush, handles errors, and guards epoch switches', async () => {
    const coordinator = new ProjectAutosaveCoordinator();
    let inFlightCount = 0;
    let maxConcurrent = 0;
    let currentValue = 'v1';
    const persistedSnapshots: string[] = [];

    let releaseFirstSave!: () => void;
    const firstSaveGate = new Promise<void>((resolve) => {
      releaseFirstSave = resolve;
    });

    coordinator.markDirty();
    let callIndex = 0;
    const p1 = coordinator.requestSave(async () => {
      callIndex += 1;
      inFlightCount += 1;
      maxConcurrent = Math.max(maxConcurrent, inFlightCount);
      const snapshotAtStart = currentValue;
      if (callIndex === 1) {
        await firstSaveGate;
      }
      persistedSnapshots.push(snapshotAtStart);
      inFlightCount -= 1;
    }, { reason: 'autosave', createBackup: true });

    // Trigger overlapping saves AND mutate state while first save is paused in flight
    currentValue = 'v2-mid-save-edit';
    coordinator.markDirty();
    const p2 = coordinator.requestSave(
      async () => {
        throw new Error('Should coalesce into serialized loop rather than executing separately');
      },
      { reason: 'autosave', createBackup: true }
    );
    const p3 = coordinator.requestSave(
      async () => {},
      { reason: 'manual', createBackup: true }
    );

    expect(coordinator.isSaving()).toBe(true);
    expect(coordinator.isDirty()).toBe(true);

    releaseFirstSave();
    await Promise.all([p1, p2, p3]);

    expect(maxConcurrent).toBe(1);
    expect(persistedSnapshots).toEqual(['v1', 'v2-mid-save-edit']);
    expect(coordinator.isSaving()).toBe(false);
    expect(coordinator.isDirty()).toBe(false);
    expect(coordinator.getStatus().completedSaveCount).toBe(2);

    // Failed save leaves dirty === true and recovers on retry
    coordinator.markDirty();
    await expect(
      coordinator.requestSave(async () => {
        throw new Error('Disk full');
      })
    ).rejects.toThrow('Disk full');
    expect(coordinator.isDirty()).toBe(true);

    await coordinator.requestSave(async () => {});
    expect(coordinator.isDirty()).toBe(false);

    // Project switch mid-save: stale save completion must NOT clear new project's dirty flag
    let releaseOldProjectSave!: () => void;
    const oldGate = new Promise<void>((resolve) => {
      releaseOldProjectSave = resolve;
    });
    coordinator.markDirty();
    const stalePromise = coordinator.requestSave(async () => {
      await oldGate;
    });
    coordinator.resetForProject('proj-new', true);
    expect(coordinator.isDirty()).toBe(true);
    releaseOldProjectSave();
    await stalePromise;
    expect(coordinator.isDirty()).toBe(true);
  });
});
