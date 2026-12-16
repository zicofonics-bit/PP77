import { describe, expect, it, vi } from 'vitest';
import { createCassetteState, SparseTapeMedium } from '../../cassette/Cassette';
import { Tascam244DspKernel } from '../../dsp/tape/TapeCoreKernel';
import { AudioEngine, MediaDevicesLike } from '../../engine/AudioEngine';
import { renderKernelOffline } from '../../engine/OfflineRenderer';
import { TransportEngine } from '../../engine/TransportEngine';
import { resolveMachineHardwareConfig } from '../../machines/MachineRegistry';
import { createInitialSessionForMachine } from '../../session/Session';
import {
  createMemoryDirectoryAdapter,
  decodePcmWav,
  openProjectFromDirectory,
  parsePortableProjectBundle,
  saveLocalProjectRecord,
  saveProjectCopyToDirectory,
  saveProjectToDirectory,
  serializePortableProjectBundle,
} from '../../session/ProjectManager';

function makeSine(sampleRate: number, seconds: number, freqHz: number, amp = 0.45): Float32Array {
  const n = Math.floor(sampleRate * seconds);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    out[i] = amp * Math.sin((2 * Math.PI * freqHz * i) / sampleRate);
  }
  return out;
}

function goertzelMag(buf: Float32Array, sampleRate: number, freqHz: number, startRatio = 0.15): number {
  const start = Math.floor(buf.length * startRatio);
  const n = buf.length - start;
  if (n < 16) return 0;
  const omega = (2 * Math.PI * freqHz) / sampleRate;
  const coeff = 2 * Math.cos(omega);
  let q1 = 0;
  let q2 = 0;
  for (let i = start; i < buf.length; i++) {
    const w = 0.5 * (1 - Math.cos((2 * Math.PI * (i - start)) / (n - 1)));
    const q0 = coeff * q1 - q2 + buf[i] * w;
    q2 = q1;
    q1 = q0;
  }
  const real = q1 - q2 * Math.cos(omega);
  const imag = q2 * Math.sin(omega);
  return (2 * Math.sqrt(real * real + imag * imag)) / (n * 0.5);
}

describe('Structured Project Folder, Backups, Missing Resource Handling, Sample Rate & Latency', () => {
  it('saves Audio/Track_01..04.wav (24-bit PCM), Session/Proyecto.case, Backups/, avoids duplicate backups, and saves independent copies', async () => {
    const engine = new AudioEngine(undefined, { machineId: 'teac-144' });
    await engine.createNewProjectSession({
      name: 'Proyecto_CATE_Test',
      machineId: 'teac-144',
      sampleRate: 48000,
      seedDemo: false,
    });

    // Assign custom physical device on CH 2 and load track 1 & 2 audio
    await engine.setChannelAudioInput(1, 'presonus-audiobox-go', 2);
    const tone1 = makeSine(48000, 0.25, 440, 0.4);
    const tone2 = makeSine(48000, 0.25, 880, 0.35);
    engine.loadTrackPcmBuffers([tone1, tone2, null, null], 48000);

    const dir = createMemoryDirectoryAdapter('Proyecto_CATE_Test');
    const snap = engine.getSnapshot();
    const pcm = await engine.getTrackPcmBuffers();
    expect(pcm.sampleRate).toBe(48000);
    expect(pcm.tracks[0].length).toBe(12000);

    const firstSave = await saveProjectToDirectory(dir, {
      projectId: 'proj-1',
      name: 'Proyecto_CATE_Test',
      machineId: 'teac-144',
      sampleRate: 48000,
      storageMode: 'directory',
      autosaveEnabled: true,
      session: snap.session,
      cassette: snap.cassette,
      trackBuffers: pcm.tracks,
      detectedDevices: [{ deviceId: 'presonus-audiobox-go', label: 'PreSonus AudioBox GO' }],
      createBackup: true,
    });

    expect(firstSave.backupCreated).toBe(true);
    expect(firstSave.skippedDuplicateBackup).toBe(false);
    expect(await dir.exists('Session/Proyecto.case')).toBe(true);
    expect(await dir.exists('Audio/Track_01.wav')).toBe(true);
    expect(await dir.exists('Audio/Track_02.wav')).toBe(true);
    expect(await dir.exists('Audio/Track_03.wav')).toBe(true);
    expect(await dir.exists('Audio/Track_04.wav')).toBe(true);
    expect((await dir.listFiles('Backups')).length).toBe(1);

    // Decode Audio/Track_01.wav and verify 24-bit / 48 kHz + 440 Hz content
    const wav1Buf = await dir.readBinary('Audio/Track_01.wav');
    expect(wav1Buf).not.toBeNull();
    const decoded1 = decodePcmWav(wav1Buf!);
    expect(decoded1.sampleRate).toBe(48000);
    expect(decoded1.bitDepth).toBe(24);
    expect(decoded1.channels[0].length).toBe(12000);
    expect(goertzelMag(decoded1.channels[0], 48000, 440)).toBeGreaterThan(0.35);

    // Duplicate backup prevention: saving identical state must NOT create a second backup
    const secondSave = await saveProjectToDirectory(dir, {
      projectId: 'proj-1',
      name: 'Proyecto_CATE_Test',
      machineId: 'teac-144',
      sampleRate: 48000,
      storageMode: 'directory',
      autosaveEnabled: true,
      lastBackupId: firstSave.manifest.lastBackupId,
      lastBackupContentHash: firstSave.manifest.lastBackupContentHash,
      session: snap.session,
      cassette: snap.cassette,
      trackBuffers: pcm.tracks,
      detectedDevices: [{ deviceId: 'presonus-audiobox-go', label: 'PreSonus AudioBox GO' }],
      createBackup: true,
    });
    expect(secondSave.backupCreated).toBe(false);
    expect(secondSave.skippedDuplicateBackup).toBe(true);
    expect((await dir.listFiles('Backups')).length).toBe(1);

    // Save Copy As into independent directory without modifying original
    const copyDir = createMemoryDirectoryAdapter('Proyecto_CATE_Copy');
    const copyRes = await saveProjectCopyToDirectory(copyDir, {
      name: 'Proyecto_CATE_Copy',
      newName: 'Proyecto_CATE_Copy',
      machineId: 'teac-144',
      sampleRate: 48000,
      storageMode: 'directory',
      autosaveEnabled: true,
      session: snap.session,
      cassette: snap.cassette,
      trackBuffers: pcm.tracks,
      detectedDevices: [{ deviceId: 'presonus-audiobox-go', label: 'PreSonus AudioBox GO' }],
    });
    expect(copyRes.manifest.projectId).not.toBe('proj-1');
    expect(await copyDir.exists('Session/Proyecto.case')).toBe(true);
    expect(await copyDir.exists('Audio/Track_01.wav')).toBe(true);
    expect((await dir.listFiles('Backups')).length).toBe(1); // Original untouched
  });

  it('detects missing Audio/Track_XX.wav cleanly and preserves missing hardware device assignments without inventing mock hardware', async () => {
    const engine = new AudioEngine(undefined, { machineId: 'teac-144' });
    await engine.createNewProjectSession({
      name: 'Recovery_Test',
      machineId: 'teac-144',
      sampleRate: 44100,
    });
    await engine.setChannelAudioInput(0, 'missing-scarlett-18i20', 7);
    engine.loadTrackPcmBuffers(
      [makeSine(44100, 0.2, 440, 0.4), makeSine(44100, 0.2, 880, 0.4), null, null],
      44100
    );

    const dir = createMemoryDirectoryAdapter('Recovery_Test');
    const snap = engine.getSnapshot();
    const pcm = await engine.getTrackPcmBuffers();
    await saveProjectToDirectory(dir, {
      projectId: 'proj-rec',
      name: 'Recovery_Test',
      machineId: 'teac-144',
      sampleRate: 44100,
      storageMode: 'directory',
      autosaveEnabled: true,
      session: snap.session,
      cassette: snap.cassette,
      trackBuffers: pcm.tracks,
      detectedDevices: [{ deviceId: 'missing-scarlett-18i20', label: 'Focusrite 18i20' }],
      createBackup: true,
    });

    // Simulate missing Audio/Track_02.wav and missing hardware device on open
    dir.deleteFile('Audio/Track_02.wav');
    const opened = await openProjectFromDirectory(dir, []);
    expect(opened.inspection.ok).toBe(false);
    expect(opened.inspection.missingAudioTracks).toHaveLength(1);
    expect(opened.inspection.missingAudioTracks[0].relativePath).toBe('Audio/Track_02.wav');
    expect(opened.inspection.missingDevices).toHaveLength(1);
    expect(opened.inspection.missingDevices[0].deviceId).toBe('missing-scarlett-18i20');
    expect(opened.inspection.missingDevices[0].physicalChannel).toBe(7);

    // Load into a fresh engine and verify Track 1 stays intact and CH1 hardware mapping is preserved verbatim
    const freshEngine = new AudioEngine(undefined, { machineId: 'tascam-244' });
    const openStateRes = await freshEngine.openProjectState({
      manifest: opened.inspection.manifest,
      trackBuffers: opened.trackBuffers,
    });
    expect(openStateRes.missingDevices).toHaveLength(1);
    const freshSnap = freshEngine.getSnapshot();
    expect(freshSnap.machineProfile.machineId).toBe('teac-144');
    expect(freshSnap.session.sampleRate).toBe(44100);
    expect(freshSnap.session.mixer.channels[0].audioInputDeviceId).toBe('missing-scarlett-18i20');
    expect(freshSnap.session.mixer.channels[0].audioInputChannel).toBe(7);

    const freshPcm = await freshEngine.getTrackPcmBuffers();
    expect(goertzelMag(freshPcm.tracks[0], 44100, 440)).toBeGreaterThan(0.35);

    // Also verify portable bundle + IndexedDB memory fallback store round-trip
    const localSave = await saveLocalProjectRecord({
      projectId: 'proj-local-1',
      name: 'Local_Portable',
      machineId: 'teac-144',
      sampleRate: 44100,
      storageMode: 'indexeddb',
      autosaveEnabled: true,
      session: snap.session,
      cassette: snap.cassette,
      trackBuffers: pcm.tracks,
      detectedDevices: [{ deviceId: 'missing-scarlett-18i20', label: 'Focusrite 18i20' }],
      createBackup: true,
    });
    const portableJson = JSON.stringify(
      serializePortableProjectBundle(localSave.record.bundle.manifest, [])
    );
    const parsed = parsePortableProjectBundle(portableJson, []);
    expect(parsed.inspection.manifest.name).toBe('Local_Portable');
  });

  it('maintains pitch/duration accuracy across 44.1 kHz & 48 kHz, resamples mid-session cleanly, and flags device-rate mismatches without overriding project Hz', async () => {
    for (const sr of [44100, 48000] as const) {
      const hw = resolveMachineHardwareConfig('teac-144').hardwareConfig;
      const cassette = createCassetteState({ id: `cas-${sr}`, label: `SR ${sr}`, hardwareConfig: hw });
      const tape = new SparseTapeMedium(cassette.totalLengthMeters, hw.cassette.defaultFormatSpec.nominalSpeedMetersPerSec, sr, 4);
      const transport = new TransportEngine(cassette.totalLengthMeters, hw.transport, hw.cassette.defaultFormatSpec);
      const kernel = new Tascam244DspKernel(sr, tape, transport, hw);
      kernel.setDbxEnabled(false);
      kernel.setRecordingMode('sync');
      const sess = createInitialSessionForMachine({ id: `s-${sr}`, cassetteId: cassette.id, machineId: 'teac-144', sampleRate: sr });
      const ch0 = sess.mixer.channels[0];
      kernel.setChannelState(0, { ...ch0, inputSelect: 'mic-line', trimDb: 0, fader: 0.75, pan: -1, busLAssign: 1, recArmed: true }, true);

      const n = Math.floor(sr * 0.5);
      const zero = new Float32Array(n);
      transport.pressRecord();
      renderKernelOffline({ kernel, totalSamples: n, blockSize: 128, inputs: [makeSine(sr, 0.5, 1000, 0.5), zero, zero, zero] });

      const out = new Float32Array(n);
      tape.readBlock(0, 0, out, n);
      expect(goertzelMag(out, sr, 1000)).toBeGreaterThan(0.025);
      // Must NOT drift in pitch to 1088 Hz or 918 Hz (which happens on sample rate mismatch)
      expect(goertzelMag(out, sr, Math.round(1000 * (48000 / 44100)))).toBeLessThan(0.002);
    }

    // Device rate mismatch test: mock context forced at 48000 Hz while project is 44100 Hz
    const mockCtx48k = {
      sampleRate: 48000,
      state: 'running' as AudioContextState,
      baseLatency: 0.004,
      outputLatency: 0.006,
      destination: { connect: vi.fn(), disconnect: vi.fn() },
      audioWorklet: { addModule: vi.fn(async () => { throw new Error('fallback'); }) },
      resume: vi.fn(async () => {}),
      close: vi.fn(async () => {}),
      createChannelMerger: vi.fn(() => ({ connect: vi.fn(), disconnect: vi.fn() })),
      createGain: vi.fn(() => ({ connect: vi.fn(), disconnect: vi.fn() })),
      createAnalyser: vi.fn(() => ({ fftSize: 256, smoothingTimeConstant: 0.5, connect: vi.fn(), disconnect: vi.fn(), getFloatTimeDomainData: vi.fn() })),
      createChannelSplitter: vi.fn(() => ({ connect: vi.fn(), disconnect: vi.fn() })),
      createMediaStreamSource: vi.fn(() => ({ channelCount: 2, connect: vi.fn(), disconnect: vi.fn() })),
      createScriptProcessor: vi.fn(() => ({ connect: vi.fn(), disconnect: vi.fn(), onaudioprocess: null })),
    } as unknown as AudioContext;

    const mediaDevices: MediaDevicesLike = {
      enumerateDevices: vi.fn(async () => []),
      getUserMedia: vi.fn(),
    };

    const engine = new AudioEngine(undefined, {
      machineId: 'teac-144',
      createAudioContext: () => mockCtx48k,
      mediaDevices,
    });
    await engine.createNewProjectSession({
      name: 'Rate_Mismatch_Check',
      machineId: 'teac-144',
      sampleRate: 44100,
    });
    await engine.connectMicrophone().catch(() => {});
    // Trigger AudioContext init directly via resume/ensure path
    await engine.setPerformanceProfile('low-latency');
    const engineAny = engine as unknown as { ensureAudioContext: () => Promise<AudioContext> };
    await engineAny.ensureAudioContext();

    const diag = engine.getConnectionDiagnostics();
    expect(diag.audioEngine.projectSampleRate).toBe(44100);
    expect(diag.audioEngine.deviceSampleRate).toBe(48000);
    expect(diag.audioEngine.srcActive).toBe(true);
    expect(diag.audioEngine.sampleRateMismatchWarning).toContain('48000 Hz');
    expect(diag.audioEngine.sampleRateMismatchWarning).toContain('44100 Hz');
    expect(diag.audioEngine.latencyBreakdown.totalEstimatedMs).toBeGreaterThan(0);

    // Mid-session sample rate conversion preserves 1000 Hz tone & duration
    engine.loadTrackPcmBuffers([makeSine(44100, 0.25, 1000, 0.4), null, null, null], 44100);
    const conv = await engine.changeSessionSampleRate(48000, { createBackupCassette: false });
    expect(conv.ok).toBe(true);
    const resampled = await engine.getTrackPcmBuffers();
    expect(resampled.sampleRate).toBe(48000);
    expect(goertzelMag(resampled.tracks[0], 48000, 1000)).toBeGreaterThan(0.3);
  });

  it('remains numerically stable (zero NaN/Infinity, zero drift) over sustained multi-block DSP processing', () => {
    const sr = 48000;
    const hw = resolveMachineHardwareConfig('tascam-246').hardwareConfig;
    const cassette = createCassetteState({ id: 'cas-stab', label: 'Stability', hardwareConfig: hw });
    const tape = new SparseTapeMedium(cassette.totalLengthMeters, hw.cassette.defaultFormatSpec.nominalSpeedMetersPerSec, sr, 4);
    const transport = new TransportEngine(cassette.totalLengthMeters, hw.transport, hw.cassette.defaultFormatSpec);
    const kernel = new Tascam244DspKernel(sr, tape, transport, hw);

    const sess = createInitialSessionForMachine({ id: 's-stab', cassetteId: cassette.id, machineId: 'tascam-246', sampleRate: sr });
    const ch0 = sess.mixer.channels[0];
    kernel.setChannelState(0, { ...ch0, inputSelect: 'mic-line', fader: 0.75, pgmAssign: [true, false, false, false], recArmed: true }, true);

    const seconds = 5;
    const totalSamples = sr * seconds; // 240,000 samples (~1875 blocks of 128)
    const tone = makeSine(sr, seconds, 440, 0.4);
    const zero = new Float32Array(totalSamples);
    transport.pressRecord();
    const out = renderKernelOffline({
      kernel,
      totalSamples,
      blockSize: 128,
      inputs: [tone, zero, zero, zero],
    });

    for (let i = 0; i < out.left.length; i++) {
      expect(Number.isFinite(out.left[i])).toBe(true);
      expect(Number.isFinite(out.right[i])).toBe(true);
    }
    const recorded = new Float32Array(totalSamples);
    tape.readBlock(0, 0, recorded, totalSamples);
    for (let i = 0; i < recorded.length; i++) {
      expect(Number.isFinite(recorded[i])).toBe(true);
    }
    expect(goertzelMag(recorded, sr, 440)).toBeGreaterThan(0.025);
    expect(goertzelMag(recorded, sr, 880)).toBeLessThan(0.005);
  }, 20000);
});
