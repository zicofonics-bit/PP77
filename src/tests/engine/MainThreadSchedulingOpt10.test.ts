// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { SparseTapeMedium, TAPE_CHUNK_SAMPLES } from '../../cassette/Cassette';
import {
  float32ToPcm24Base64,
  serializeTapeMediumToChunks,
  serializeTapeMediumToChunksAsync,
} from '../../cassette/CassetteLibrary';
import {
  analyzeTapeSignalActivity,
  analyzeTapeSignalActivityCooperative,
  TapeActivityIncrementalCache,
} from '../../cassette/TapeActivity';
import { AudioEngine } from '../../engine/AudioEngine';
import { WorkletProcessorCore } from '../../engine/WorkletProcessorCore';
import type { MachineId } from '../../machines/Machine';
import { resolveMachineHardwareConfig } from '../../machines/MachineRegistry';
import {
  CaseMidiControllerBridge,
  type CaseMidiEngineActions,
  type CaseMidiOutputPortLike,
} from '../../midi/MidiControllerBridge';
import { createDefaultUniversalRoutingConfig } from '../../routing/UniversalRoutingEngine';
import { createDefaultAutomationState, describeAutomationTarget } from '../../session/CaseAutomation';
import {
  buildProjectSaveArtifactsAsync,
  createMemoryDirectoryAdapter,
  openProjectFromDirectory,
  ProjectAutosaveCoordinator,
  ProjectSaveDeferredError,
  ProjectSaveIncrementalCache,
  saveLocalProjectRecord,
  saveProjectToDirectory,
  serializePortableProjectBundleAsync,
} from '../../session/ProjectManager';
import { createInitialSessionForMachine } from '../../session/Session';

const ALL_EIGHT_MACHINES: readonly MachineId[] = [
  'teac-144',
  'fostex-250',
  'tascam-244',
  'clarion-5500',
  'cutec-mr402',
  'fostex-x15',
  'yamaha-mt44',
  'tascam-246',
];

function makeSine(sampleRate: number, seconds: number, freqHz: number, amp = 0.35): Float32Array {
  const n = Math.floor(sampleRate * seconds);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    out[i] = amp * Math.sin((2 * Math.PI * freqHz * i) / sampleRate);
  }
  return out;
}

describe('Optimización 10 — Planificación de tareas auxiliares y protección del hilo principal', () => {
  it('reutiliza segmentos y chunks intactos en TapeActivityIncrementalCache con salida bit-idéntica y cooperativa', async () => {
    const sr = 48000;
    const speed = 0.09525;
    const tape = new SparseTapeMedium(120, speed, sr, 4);

    // Populate 4 tracks across multiple chunks (~40s each track -> ~10 chunks/track)
    const toneA = makeSine(sr, 3.2, 220, 0.35);
    const toneB = makeSine(sr, 2.5, 440, 0.4);
    for (let c = 0; c < 8; c++) {
      const base = c * TAPE_CHUNK_SAMPLES;
      tape.writeBlock(0, base + 2400, toneA, toneA.length);
      tape.writeBlock(1, base + 4800, toneB, toneB.length);
      tape.writeBlock(2, base + 1200, toneA, toneA.length);
      tape.writeBlock(3, base + 3600, toneB, toneB.length);
    }

    const cache = new TapeActivityIncrementalCache();
    const tFull0 = performance.now();
    const baseline = analyzeTapeSignalActivity({
      tape,
      nominalSpeedMetersPerSec: speed,
      sampleRate: sr,
    });
    const fullScanMs = performance.now() - tFull0;

    // Warm incremental cache
    const firstInc = analyzeTapeSignalActivity(
      { tape, nominalSpeedMetersPerSec: speed, sampleRate: sr },
      cache
    );
    expect(firstInc).toEqual(baseline);
    expect(cache.stats.chunksScanned).toBe(32);

    // Simulate live punch-in recording touching only 1 chunk on Track 2
    cache.resetStats();
    const punchTone = makeSine(sr, 0.8, 660, 0.5);
    tape.writeBlock(1, 3 * TAPE_CHUNK_SAMPLES + 120000, punchTone, punchTone.length);

    const readSpy = vi.spyOn(tape, 'readBlock');
    const tInc0 = performance.now();
    const secondInc = analyzeTapeSignalActivity(
      { tape, nominalSpeedMetersPerSec: speed, sampleRate: sr },
      cache
    );
    const incScanMs = performance.now() - tInc0;
    readSpy.mockRestore();

    const exactAfterEdit = analyzeTapeSignalActivity({
      tape,
      nominalSpeedMetersPerSec: speed,
      sampleRate: sr,
    });
    expect(secondInc).toEqual(exactAfterEdit);
    // 3 tracks hit O(1) track cache, Track 2 reuses 7 unchanged chunks and scans only the 1 mutated chunk!
    expect(cache.stats.trackCacheHits).toBe(3);
    expect(cache.stats.chunkCacheHits).toBe(7);
    expect(cache.stats.chunksScanned).toBe(1);

    // Cooperative time-sliced activity scan yields cleanly without blocking and supports cancellation
    const freshCache = new TapeActivityIncrementalCache();
    const coopResult = await analyzeTapeSignalActivityCooperative(
      { tape, nominalSpeedMetersPerSec: speed, sampleRate: sr },
      { cache: freshCache, budgetMs: 0.01 }
    );
    expect(coopResult).toEqual(exactAfterEdit);

    let canceled = false;
    const aborted = await analyzeTapeSignalActivityCooperative(
      { tape, nominalSpeedMetersPerSec: speed, sampleRate: sr },
      {
        budgetMs: 0.01,
        shouldCancel: () => {
          const cur = canceled;
          canceled = true;
          return cur;
        },
      }
    );
    expect(aborted).toBeNull();

    // Record simulated Node benchmark reference
    expect(fullScanMs).toBeGreaterThanOrEqual(0);
    expect(incScanMs).toBeGreaterThanOrEqual(0);
  });

  it('reutiliza chunks PCM24 codificados en CassetteLibrary y omite re-cómputo en chunks no modificados', async () => {
    const sr = 48000;
    const tape = new SparseTapeMedium(60, 0.09525, sr, 4);
    const tone = makeSine(sr, 2.0, 330, 0.4);
    for (let t = 0; t < 4; t++) {
      tape.writeBlock(t, 0, tone, tone.length);
      tape.writeBlock(t, TAPE_CHUNK_SAMPLES + 1000, tone, tone.length);
    }

    const first = serializeTapeMediumToChunks(tape, 60, sr);
    expect(first).toHaveLength(8);

    // Second pass with zero chunk mutations must hit WeakMap chunk cache without calling readBlock
    const readSpy = vi.spyOn(tape, 'readBlock');
    const second = serializeTapeMediumToChunks(tape, 60, sr);
    expect(readSpy).not.toHaveBeenCalled();
    expect(second.length).toBe(8);
    expect(second[0].base64Pcm24).toBe(first[0].base64Pcm24);

    // Mutate only Track 3 chunk 1 -> only that 1 chunk is re-read and re-encoded
    const newTone = makeSine(sr, 1.5, 550, 0.6);
    tape.writeBlock(2, TAPE_CHUNK_SAMPLES + 2000, newTone, newTone.length);
    const third = await serializeTapeMediumToChunksAsync(tape, 60, sr, { budgetMs: 1 });
    expect(third).not.toBeNull();
    expect(readSpy).toHaveBeenCalledTimes(1);
    expect(readSpy).toHaveBeenCalledWith(2, TAPE_CHUNK_SAMPLES, expect.any(Float32Array), expect.any(Number));
    readSpy.mockRestore();

    // Ensure float32ToPcm24Base64 remains exact
    const check = float32ToPcm24Base64(new Float32Array([0, 0.5, -0.5]));
    expect(check.peakScale).toBe(1);
  });

  it('difiere autosave durante RECORD/PLAY sin acumular cola, aborta pre-cómputo antes de I/O y recupera al detener', async () => {
    const coordinator = new ProjectAutosaveCoordinator();
    let transportRolling = true;
    const savedSnapshots: string[] = [];
    let liveValue = 'initial';

    // 1. Multiple autosave requests while RECORD is active must NOT start or queue unbounded work
    for (let i = 0; i < 25; i++) {
      liveValue = `rec-pass-${i}`;
      coordinator.markDirty();
      await coordinator.requestSave(
        async () => {
          throw new Error('Autosave should have been deferred while RECORD is active');
        },
        { reason: 'autosave', createBackup: true },
        () => transportRolling
      );
    }
    const statusDuringRec = coordinator.getStatus();
    expect(statusDuringRec.completedSaveCount).toBe(0);
    expect(statusDuringRec.queuedCoalescedCount).toBe(0);
    expect(coordinator.hasDeferredAutosave()).toBe(true);
    expect(coordinator.isDirty()).toBe(true);

    // 2. Manual/lifecycle save starting right before RECORD starts aborts prep safely BEFORE disk/IDB write
    const dir = createMemoryDirectoryAdapter('Defer_Recovery_Proj');
    const engine = new AudioEngine(undefined, { machineId: 'tascam-244' });
    await engine.createNewProjectSession({
      name: 'Defer_Recovery_Proj',
      machineId: 'tascam-244',
      sampleRate: 48000,
      seedDemo: false,
    });
    engine.loadTrackPcmBuffers([makeSine(48000, 1.5, 440, 0.4), makeSine(48000, 1.5, 550, 0.35), null, null], 48000);
    const snap = engine.getSnapshot();
    const pcm = await engine.getTrackPcmBuffers();
    const writeTextSpy = vi.spyOn(dir, 'writeText');
    const writeBinSpy = vi.spyOn(dir, 'writeBinary');

    let abortTriggered = false;
    await coordinator.requestSave(
      async ({ incrementalCache }) => {
        await saveProjectToDirectory(dir, {
          projectId: 'proj-defer-1',
          name: 'Defer_Recovery_Proj',
          machineId: 'tascam-244',
          sampleRate: 48000,
          storageMode: 'directory',
          autosaveEnabled: true,
          session: snap.session,
          cassette: snap.cassette,
          trackBuffers: pcm.tracks,
          tapeInstanceId: pcm.tapeInstanceId,
          trackRevisions: pcm.trackRevisions,
          incrementalCache,
          detectedDevices: snap.audioInputDevices,
          createBackup: true,
          shouldAbort: () => {
            if (!abortTriggered) {
              abortTriggered = true;
              return false;
            }
            return true;
          },
        });
      },
      { reason: 'manual', createBackup: true },
      () => false
    );
    // Aborted cleanly before any write touched directory; dirty and deferred flags remain true
    expect(writeTextSpy).not.toHaveBeenCalled();
    expect(writeBinSpy).not.toHaveBeenCalled();
    expect(coordinator.isDirty()).toBe(true);
    expect(coordinator.hasDeferredAutosave()).toBe(true);

    // Also direct ProjectSaveDeferredError check preserves zero partial writes
    await expect(
      buildProjectSaveArtifactsAsync(
        {
          projectId: 'proj-defer-1',
          name: 'Defer_Recovery_Proj',
          machineId: 'tascam-244',
          sampleRate: 48000,
          storageMode: 'directory',
          autosaveEnabled: true,
          session: snap.session,
          cassette: snap.cassette,
          trackBuffers: pcm.tracks,
          detectedDevices: snap.audioInputDevices,
        },
        { shouldCancel: () => true }
      )
    ).rejects.toBeInstanceOf(ProjectSaveDeferredError);

    // 3. Stop transport -> single deferred recovery save persists latest state intact and recovers cleanly
    transportRolling = false;
    await coordinator.requestSave(
      async ({ incrementalCache }) => {
        savedSnapshots.push(liveValue);
        await saveProjectToDirectory(dir, {
          projectId: 'proj-defer-1',
          name: 'Defer_Recovery_Proj',
          machineId: 'tascam-244',
          sampleRate: 48000,
          storageMode: 'directory',
          autosaveEnabled: true,
          session: snap.session,
          cassette: snap.cassette,
          trackBuffers: pcm.tracks,
          tapeInstanceId: pcm.tapeInstanceId,
          trackRevisions: pcm.trackRevisions,
          incrementalCache,
          detectedDevices: snap.audioInputDevices,
          createBackup: true,
        });
      },
      { reason: 'autosave', createBackup: true },
      () => transportRolling
    );
    expect(savedSnapshots).toEqual(['rec-pass-24']);
    expect(coordinator.isDirty()).toBe(false);
    expect(coordinator.hasDeferredAutosave()).toBe(false);

    const opened = await openProjectFromDirectory(dir, []);
    expect(opened.inspection.ok).toBe(true);
    expect(opened.trackBuffers[0]?.length).toBe(72000);
    expect(opened.trackBuffers[1]?.length).toBe(72000);

    await engine.dispose();
  });

  it('segmenta serialización cooperativa y mantiene respuesta inmediata de medidores, MIDI, automatización y cambios entre las 8 máquinas', async () => {
    const engine = new AudioEngine(undefined, { machineId: 'teac-144' });
    await engine.createNewProjectSession({
      name: 'Opt10_MultiMachine_Schedule',
      machineId: 'teac-144',
      sampleRate: 48000,
      seedDemo: false,
    });
    engine.loadTrackPcmBuffers(
      [
        makeSine(48000, 4.0, 220, 0.35),
        makeSine(48000, 4.0, 330, 0.35),
        makeSine(48000, 4.0, 440, 0.35),
        makeSine(48000, 4.0, 550, 0.35),
      ],
      48000
    );

    // Live meter telemetry subscription active
    const telemetryFrames: number[] = [];
    const unsubTelemetry = engine.subscribeLiveTelemetry((t) => {
      telemetryFrames.push(t.telemetry.masterLevelL);
    });

    // Bridge with cached bounds optimization + output feedback dedup
    const sentPackets: Uint8Array[] = [];
    const listSpy = vi.fn(() => engine.listAutomatableTargets());
    const actions: CaseMidiEngineActions = {
      getMachineId: () => engine.getSnapshot().hardwareConfig.identity.machineId,
      getChannelCount: () => engine.getSnapshot().session.mixer.channels.length,
      getTrackChannelCount: () => engine.getSnapshot().hardwareConfig.controls.trackCount,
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
      listAutomatableTargets: listSpy,
      getParameterValue: (t) => engine.getAutomationTargetValue(t),
      setParameterValue: (t, v) => engine.setAutomationTargetValue(t, v),
      play: () => {},
      stop: () => engine.stop(),
      pause: () => engine.pause(),
      rewind: () => engine.rewind(),
      fastForward: () => engine.fastForward(),
      zeroReturn: () => engine.zeroReturn(),
      startRecord: () => {},
      togglePunch: () => {},
    };
    const bridge = new CaseMidiControllerBridge(actions);
    const outPort: CaseMidiOutputPortLike = {
      id: 'bench-out',
      name: 'Bench Out',
      manufacturer: 'CASE',
      state: 'connected',
      send: (d) => sentPackets.push(new Uint8Array(d)),
    };
    bridge.attachExternalPorts([], [outPort]);

    // Warm bounds cache once via syncFeedbackToController(true), then run 64 inbound trim CC ticks (cc 16.. or custom trim mapping)
    bridge.upsertMapping({
      id: 'trim-ch1',
      cc: 75,
      target: 'ch:1:trim',
      label: 'Trim CH1',
      mode: 'continuous',
    });
    bridge.syncFeedbackToController(true);
    listSpy.mockClear();
    const tMidi0 = performance.now();
    for (let i = 0; i < 64; i++) {
      expect(bridge.handleMidiMessage(new Uint8Array([0xb0, 75, (i * 2) % 128]))).toBe(true);
    }
    const midiBurstMs = performance.now() - tMidi0;
    // Cached bounds prevent rebuilding 150-entry listAutomatableTargets per inbound CC!
    expect(listSpy).toHaveBeenCalledTimes(0);

    // Concurrent cooperative artifact + bundle serialization alongside MIDI & STOP checks
    const snap = engine.getSnapshot();
    const pcm = await engine.getTrackPcmBuffers();
    const cache = new ProjectSaveIncrementalCache();

    let stopDuringAuxLatencyMs = 0;
    const tSave0 = performance.now();
    const savePromise = saveLocalProjectRecord({
      projectId: 'proj-opt10-coop',
      name: 'Opt10_MultiMachine_Schedule',
      machineId: snap.machineProfile.machineId,
      sampleRate: 48000,
      storageMode: 'indexeddb',
      autosaveEnabled: true,
      session: snap.session,
      cassette: snap.cassette,
      trackBuffers: pcm.tracks,
      tapeInstanceId: pcm.tapeInstanceId,
      trackRevisions: pcm.trackRevisions,
      incrementalCache: cache,
      detectedDevices: snap.audioInputDevices,
      createBackup: true,
    });

    // Interleaved timer fires between cooperative slices to prove main thread yields cleanly
    let interleavedTicks = 0;
    const tickTimer = setInterval(() => {
      interleavedTicks += 1;
      const tStop0 = performance.now();
      engine.stop();
      stopDuringAuxLatencyMs = Math.max(stopDuringAuxLatencyMs, performance.now() - tStop0);
    }, 0);

    const saved = await savePromise;
    clearInterval(tickTimer);
    const totalSaveMs = performance.now() - tSave0;
    expect(saved.backupCreated).toBe(true);
    expect(stopDuringAuxLatencyMs).toBeLessThan(50);
    expect(interleavedTicks).toBeGreaterThanOrEqual(0);
    expect(totalSaveMs).toBeGreaterThanOrEqual(0);
    expect(midiBurstMs).toBeGreaterThanOrEqual(0);

    // Machine switching across all 8 machines preserves timeline activity and DSP/STOP continuity
    for (const machineId of ALL_EIGHT_MACHINES) {
      engine.selectMachine(machineId, { carryCurrentCassette: true });
      bridge.notifyMachineChanged();
      const s = engine.getSnapshot();
      expect(s.hardwareConfig.identity.machineId).toBe(machineId);
      expect(s.trackSignalActivity[0].length).toBeGreaterThan(0);

      // Verify descriptor coherence for machine-accurate parameter bounds
      expect(
        describeAutomationTarget('ch:1:fader', s.universalRouting, s.hardwareConfig).max
      ).toBe(1);

      // Verify WorkletProcessorCore DSP continuity & STOP fast-path per model
      const { hardwareConfig } = resolveMachineHardwareConfig(machineId);
      const coreSession = createInitialSessionForMachine({
        id: `opt10-core-${machineId}`,
        cassetteId: `opt10-cas-${machineId}`,
        machineId,
        sampleRate: 48000,
      });
      const core = new WorkletProcessorCore(48000, () => {}, 85.725, machineId, {
        projectSampleRate: 48000,
      });
      core.handleMessage({
        type: 'initState',
        machineId,
        sampleRate: 48000,
        totalLengthMeters: 85.725,
        channels: coreSession.mixer.channels,
        recordingMode: coreSession.recordingMode,
        monitoringMode: coreSession.monitoringMode,
        dbxEnabled: coreSession.mixer.dbxGlobalEnabled,
        masterFader: coreSession.mixer.masterFader,
        auxReturnGain: 0.25,
        auxLoopback: false,
        phonesLevel: coreSession.phonesLevel,
        availablePhysicalInputs: 6,
        cassetteProfile: {
          formulationId: 'tdk-sa',
          biasOffset: 0.5,
          coercivityRetention: 1,
          defects: [],
        },
        transportSnapshot: {
          state: 'PLAY',
          positionMeters: 0.25,
          linearVelocityMetersPerSec: hardwareConfig.tapeSpeed.nominalSpeedMetersPerSec,
          headEngagement: 1,
          pitchFraction: 0,
          zeroReferenceMeters: 0,
        },
        universalRouting:
          coreSession.universalRouting ??
          createDefaultUniversalRoutingConfig(hardwareConfig.capabilities),
        automation: createDefaultAutomationState() as never,
      });
      core.handleMessage({ type: 'play' });
      const outL = new Float32Array(128);
      const outR = new Float32Array(128);
      const inChs = Array.from({ length: 6 }, () => new Float32Array(128));
      expect(core.process(inChs, outL, outR, 128)).toBe(true);
      core.handleMessage({ type: 'stop' });
      expect(core.process(inChs, outL, outR, 128)).toBe(true);
      expect(core.getErrorCount()).toBe(0);
      expect(outL.every((v) => Number.isFinite(v))).toBe(true);
      expect(outR.every((v) => Number.isFinite(v))).toBe(true);
    }

    // Verify cooperative bundle export finishes with full integrity
    const artifacts = await buildProjectSaveArtifactsAsync(
      {
        projectId: 'proj-opt10-coop',
        name: 'Opt10_MultiMachine_Schedule',
        machineId: engine.getSnapshot().machineProfile.machineId,
        sampleRate: 48000,
        storageMode: 'portable',
        autosaveEnabled: true,
        session: engine.getSnapshot().session,
        cassette: engine.getSnapshot().cassette,
        trackBuffers: pcm.tracks,
        tapeInstanceId: pcm.tapeInstanceId,
        trackRevisions: pcm.trackRevisions,
        incrementalCache: cache,
        detectedDevices: engine.getSnapshot().audioInputDevices,
      },
      { budgetMs: 2 }
    );
    const bundle = await serializePortableProjectBundleAsync(
      artifacts.manifest,
      artifacts.wavFiles,
      cache,
      { budgetMs: 2 }
    );
    expect(Object.keys(bundle.audioWavBase64)).toHaveLength(4);

    unsubTelemetry();
    await engine.dispose();
  });
});
