import { describe, expect, it } from 'vitest';
import { createCassetteState, SparseTapeMedium, TAPE_CHUNK_SAMPLES } from '../../cassette/Cassette';
import {
  CassetteFormatSpec,
  getCassetteDurationMinutesAt244Speed,
  getCassetteDurationMinutesForFormat,
  getCassettePhysicalLengthMetersForFormat,
  isCassetteCompatibleWithMachine,
  TASCAM_244_CASSETTE_FORMAT,
  TEAC_144_CASSETTE_FORMAT,
} from '../../cassette/CassetteFormat';
import {
  exportPortableCassettePackage,
  normalizeCassetteBundleForSpeed,
  parsePortableCassettePackage,
  restoreTapeMediumFromChunks,
  serializeTapeMediumToChunks,
  StoredCassetteBundle,
} from '../../cassette/CassetteLibrary';
import { AudioEngine } from '../../engine/AudioEngine';
import { TASCAM_244_CAPABILITIES, TASCAM_244_CONFIG, Tascam244Machine } from '../../machines/tascam244/Tascam244Config';
import { applyDestructiveRegionOverwrite, RecordingRegion } from '../../session/Recording';
import { createInitialSessionForMachine, createInitialTascam244Session } from '../../session/Session';
import { exportPortableSessionPackage, parsePortableSessionPackage } from '../../session/SessionPersistence';

describe('Cassette format, sparse tape, destructive overwrite, and machine config', () => {
  it('computes authentic C-60 (15 min) and C-90 (22.5 min) lengths at 3-3/4 ips', () => {
    expect(getCassetteDurationMinutesAt244Speed('C-60')).toBe(15);
    expect(getCassetteDurationMinutesAt244Speed('C-90')).toBe(22.5);

    const c60 = createCassetteState({ id: 'cas-1', label: 'Demo', lengthCode: 'C-60' });
    expect(c60.durationMinutes).toBe(15);
    expect(c60.totalLengthMeters).toBeCloseTo(15 * 60 * 0.09525, 4);
  });

  it('rejects incompatible conventional stereo cassettes on TASCAM 244', () => {
    const ok = isCassetteCompatibleWithMachine('tascam-244-special-4-track', TASCAM_244_CAPABILITIES);
    expect(ok.compatible).toBe(true);

    const bad = isCassetteCompatibleWithMachine('conventional-stereo-cassette', TASCAM_244_CAPABILITIES);
    expect(bad.compatible).toBe(false);
    expect(bad.reason).toBeDefined();
  });

  it('allocates sparse chunks only for tracks and segments written', () => {
    const tape = new SparseTapeMedium(
      85.725,
      TASCAM_244_CASSETTE_FORMAT.nominalSpeedMetersPerSec,
      44100
    );
    expect(tape.getAllocatedChunkCount(0)).toBe(0);
    tape.writeSample(0, 1000, 0.5);
    expect(tape.getAllocatedChunkCount(0)).toBe(1);
    expect(tape.getAllocatedChunkCount(1)).toBe(0);
    expect(tape.readSample(0, 1000)).toBeCloseTo(0.5, 6);
  });

  it('enforces destructive overwrite on RecordingRegions without hidden undo layers', () => {
    const base: RecordingRegion[] = [
      {
        id: 'reg-1',
        startPosition: 0,
        endPosition: 10,
        audioAssetId: 'asset-a',
        generation: 1,
        sourceMachineId: 'tascam-244',
        tapeProfileId: 'tdk-sa',
        recordingLevel: 0,
        speed: 3.75,
        dbxEnabled: true,
        eraseState: 'clean',
        recordedAtIso: '2026-01-01T00:00:00.000Z',
      },
    ];

    const punch: RecordingRegion = {
      ...base[0],
      id: 'reg-2',
      startPosition: 3,
      endPosition: 6,
      audioAssetId: 'asset-b',
    };

    const { nextRegions, discardedAssetIds } = applyDestructiveRegionOverwrite(base, punch);
    expect(discardedAssetIds).toEqual([]);
    expect(nextRegions.map((r) => [r.startPosition, r.endPosition, r.audioAssetId])).toEqual([
      [0, 3, 'asset-a'],
      [3, 6, 'asset-b'],
      [6, 10, 'asset-a'],
    ]);

    // Full overwrite permanently discards asset-b
    const fullWipe: RecordingRegion = { ...base[0], id: 'reg-3', startPosition: 2, endPosition: 7, audioAssetId: 'asset-c' };
    const wiped = applyDestructiveRegionOverwrite(nextRegions, fullWipe);
    expect(wiped.discardedAssetIds).toEqual(['asset-b']);
  });

  it('tracks parameter certainty explicitly and enforces effective simultaneous input limits', () => {
    expect(TASCAM_244_CONFIG.transport.nominalSpeedIps.certainty).toBe('VERIFIED');
    expect(TASCAM_244_CONFIG.transport.standardSpeed1875Ips.certainty).toBe('NOT_APPLICABLE');
    expect(TASCAM_244_CONFIG.heads.effectiveGapMeters.certainty).toBe('PENDING');
    expect(TASCAM_244_CONFIG.bias.oscillatorFrequencyHz.certainty).toBe('PENDING');
    expect(TASCAM_244_CONFIG.equalizer.defaultQ.certainty).toBe('VERIFIED');
    expect(TASCAM_244_CONFIG.preamp.harmonicColor.certainty).toBe('APPROXIMATION');

    const machine = new Tascam244Machine();
    expect(machine.getMaxSimultaneousRecordings('sync', 4)).toBe(2);
    expect(machine.getMaxSimultaneousRecordings('four-channel', 2)).toBe(2);
    expect(machine.getMaxSimultaneousRecordings('four-channel', 4)).toBe(4);

    const session = createInitialTascam244Session({ id: 'sess-1', cassetteId: 'cas-1' });
    expect(session.tracks).toHaveLength(4);
    expect(session.recordingMode).toBe('sync');
  });

  it('preserves sample ordering, chunk-boundary continuity, absent silence, punch-in merges, and persistence across readBlock/writeBlock/writeOwnedChunk', () => {
    const cassette = createCassetteState({ id: 'cas-blk', label: 'Block Test', lengthCode: 'C-60' });
    const speed = TASCAM_244_CASSETTE_FORMAT.nominalSpeedMetersPerSec;
    const tape = new SparseTapeMedium(cassette.totalLengthMeters, speed, 48000);

    // Write contiguous block spanning chunks 0, 1, and 2 across exact TAPE_CHUNK_SAMPLES boundaries
    const startOffset = TAPE_CHUNK_SAMPLES - 250;
    const spanLen = TAPE_CHUNK_SAMPLES + 600;
    const src = new Float32Array(spanLen);
    for (let i = 0; i < spanLen; i++) {
      src[i] = 0.2 * Math.sin(i * 0.017) + (i % 7) * 0.001;
    }
    tape.writeBlock(0, startOffset, src, spanLen);
    expect(tape.getAllocatedChunkIds(0)).toEqual([0, 1, 2]);

    // Partial punch-in overwrite inside chunk 1 must preserve surrounding samples before and after
    const punchStart = TAPE_CHUNK_SAMPLES + 100;
    const punch = new Float32Array(80).fill(-0.42);
    tape.writeBlock(0, punchStart, punch, punch.length);

    // Read across negative start, absent silence before chunk 0, and into chunk 2
    const readPadBefore = 50;
    const out = new Float32Array(spanLen + 100);
    tape.readBlock(0, startOffset - readPadBefore, out, out.length);
    for (let i = 0; i < readPadBefore; i++) expect(out[i]).toBe(0);
    for (let i = 0; i < spanLen; i++) {
      const absIdx = startOffset + i;
      const expected =
        absIdx >= punchStart && absIdx < punchStart + punch.length ? -0.42 : src[i];
      expect(out[readPadBefore + i]).toBeCloseTo(expected, 6);
    }
    for (let i = readPadBefore + spanLen; i < out.length; i++) expect(out[i]).toBe(0);

    // Reading negative range fills zeros safely and leaves out-of-range tail zeroed
    const negBuf = new Float32Array(64).fill(9);
    tape.readBlock(0, -16, negBuf, 32);
    for (let i = 0; i < 32; i++) expect(negBuf[i]).toBe(0);
    expect(negBuf[32]).toBe(9);

    // writeOwnedChunk adopts unallocated full aligned chunks on track 2 and merges partial updates safely
    const fullChunk = new Float32Array(TAPE_CHUNK_SAMPLES);
    fullChunk[123] = 0.65;
    fullChunk[TAPE_CHUNK_SAMPLES - 1] = -0.33;
    tape.writeOwnedChunk(2, 1, fullChunk);
    expect(tape.getAllocatedChunkIds(2)).toEqual([1]);
    expect(tape.readSample(2, TAPE_CHUNK_SAMPLES + 123)).toBeCloseTo(0.65, 6);

    const mergeSlice = new Float32Array(10).fill(0.11);
    tape.writeOwnedChunk(2, 1, mergeSlice);
    expect(tape.readSample(2, TAPE_CHUNK_SAMPLES + 5)).toBeCloseTo(0.11, 6);
    expect(tape.readSample(2, TAPE_CHUNK_SAMPLES + 123)).toBeCloseTo(0.65, 6);

    // Persistence round-trip omits silent chunks and preserves multi-chunk continuity bit-for-bit
    const serialized = serializeTapeMediumToChunks(tape, 20, 48000);
    const restored = restoreTapeMediumFromChunks(cassette, serialized, 48000, speed);
    const restoredOut = new Float32Array(spanLen);
    restored.readBlock(0, startOffset, restoredOut, spanLen);
    for (let i = 0; i < spanLen; i++) {
      expect(restoredOut[i]).toBeCloseTo(out[readPadBefore + i], 5);
    }
    expect(restored.readSample(2, TAPE_CHUNK_SAMPLES + 123)).toBeCloseTo(0.65, 5);
    expect(restored.getAllocatedChunkCount(1)).toBe(0);
  });

  it('uses provided formatSpec in getCassettePhysicalLengthMetersForFormat while preserving CATE/CATSAM exact dimensions', () => {
    expect(getCassettePhysicalLengthMetersForFormat('C-60', TASCAM_244_CASSETTE_FORMAT)).toBeCloseTo(85.725, 5);
    expect(getCassettePhysicalLengthMetersForFormat('C-90', TASCAM_244_CASSETTE_FORMAT)).toBeCloseTo(128.5875, 5);
    expect(getCassettePhysicalLengthMetersForFormat('C-60', TEAC_144_CASSETTE_FORMAT)).toBeCloseTo(85.725, 5);
    expect(getCassettePhysicalLengthMetersForFormat('C-90', TEAC_144_CASSETTE_FORMAT)).toBeCloseTo(128.5875, 5);
    expect(getCassetteDurationMinutesForFormat('C-60', TEAC_144_CASSETTE_FORMAT)).toBeCloseTo(15, 5);
    expect(getCassetteDurationMinutesForFormat('C-90', TEAC_144_CASSETTE_FORMAT)).toBeCloseTo(22.5, 5);

    const customHalfSpeedFormat: CassetteFormatSpec = {
      ...TASCAM_244_CASSETTE_FORMAT,
      nominalSpeedMetersPerSec: 0.047625,
      physicalLengthMeters: { 'C-60': 72.0, 'C-90': 108.0 },
    };
    expect(getCassettePhysicalLengthMetersForFormat('C-60', customHalfSpeedFormat)).toBeCloseTo(72.0, 5);
    expect(getCassettePhysicalLengthMetersForFormat('C-90', customHalfSpeedFormat)).toBeCloseTo(108.0, 5);

    const customBiDirectional: CassetteFormatSpec = {
      formatId: 'conventional-stereo-cassette',
      mediumFamily: 'compact-cassette',
      tapeWidthMm: 3.81,
      trackCount: 2,
      unidirectional: false,
      nominalSpeedMetersPerSec: 0.047625,
      tapeThicknessMeters: 0.000018,
      hubRadiusMeters: 0.011,
      nominalDurationMinutes: { 'C-60': 25, 'C-90': 40 },
    };
    expect(getCassettePhysicalLengthMetersForFormat('C-60', customBiDirectional)).toBeCloseTo(
      25 * 60 * 0.047625,
      5
    );
    expect(getCassettePhysicalLengthMetersForFormat('C-90', customBiDirectional)).toBeCloseTo(
      40 * 60 * 0.047625,
      5
    );
  });

  it('migrates legacy 30-min/85.725m (and 44.1 kHz) cassette & session bundles coherently at 3-3/4 ips without altering valid configs', () => {
    const legacyTape = new SparseTapeMedium(85.725, 0.09525, 44100);
    for (let i = 0; i < 4410; i++) {
      legacyTape.writeSample(0, i, 0.25 * Math.sin((2 * Math.PI * 440 * i) / 44100));
    }
    const baseCassette = createCassetteState({
      id: 'cas-legacy-144',
      label: 'Demo Antigua 1-7/8',
      lengthCode: 'C-60',
    });
    const legacyBundle: StoredCassetteBundle = {
      state: {
        ...baseCassette,
        originMachineId: 'teac-144',
        durationMinutes: 30, // Legacy 1-7/8 ips metadata for 85.725 m
        totalLengthMeters: 85.725,
        currentPositionMeters: 12.5,
      },
      sampleRate: 44100,
      chunks: serializeTapeMediumToChunks(legacyTape, 10, 44100),
      updatedAtMs: 1700000000000,
    };

    // Already-coherent bundle for 1-7/8 ips speed (85.725 m @ 0.047625 m/s = 30 min) is NOT mutated
    const validHalfSpeed = normalizeCassetteBundleForSpeed(
      { ...legacyBundle, sampleRate: 48000 },
      0.047625,
      48000
    );
    expect(validHalfSpeed.state.durationMinutes).toBe(30);
    expect(validHalfSpeed.state.legacyMetadata).toBeUndefined();

    // Inserting legacy bundle into CATE 144 (3-3/4 ips, 48 kHz) normalizes duration to 15 min, keeps history & resamples audio
    const engine = new AudioEngine(undefined, { machineId: 'teac-144' });
    const insertRes = engine.insertCassetteBundle(legacyBundle);
    expect(insertRes.ok).toBe(true);

    const mounted = engine.getSnapshot().cassette;
    expect(mounted.durationMinutes).toBe(15);
    expect(mounted.totalLengthMeters).toBeCloseTo(85.725, 5);
    expect(mounted.currentPositionMeters).toBeCloseTo(12.5, 5);
    expect(mounted.legacyMetadata?.originalDurationMinutes).toBe(30);
    expect(mounted.legacyMetadata?.originalTotalLengthMeters).toBe(85.725);
    expect(mounted.legacyMetadata?.originalSampleRate).toBe(44100);
    expect(mounted.history.entries.length).toBeGreaterThan(0);

    // Resampled audio on Track 1 preserves ~0.25 amplitude at 48 kHz
    let peak = 0;
    for (let i = 100; i < 4700; i++) {
      peak = Math.max(peak, Math.abs(engine.getTapeMedium().readSample(0, i)));
    }
    expect(peak).toBeGreaterThan(0.2);

    // Save & reload portable session + cassette keeps 15 min and original legacyMetadata intact
    const savedPkg = exportPortableSessionPackage(
      {
        ...createInitialSessionForMachine({
          id: 'sess-legacy-roundtrip',
          cassetteId: mounted.id,
          machineId: 'teac-144',
        }),
        cassetteId: mounted.id,
      },
      engine.getCassetteBundle()
    );
    const parsed = parsePortableSessionPackage(savedPkg);
    const reloaded = new AudioEngine(undefined, { machineId: 'teac-144' });
    reloaded.loadFullSession(parsed.session, parsed.cassette);
    expect(reloaded.getSnapshot().cassette.durationMinutes).toBe(15);
    expect(reloaded.getSnapshot().cassette.legacyMetadata?.originalDurationMinutes).toBe(30);
    expect(reloaded.getSnapshot().session.transport.positionMeters).toBeLessThanOrEqual(85.725);

    const portableCas = parsePortableCassettePackage(
      exportPortableCassettePackage(mounted, engine.getTapeMedium(), 48000)
    );
    expect(portableCas.state.durationMinutes).toBe(15);
    expect(portableCas.state.legacyMetadata?.originalDurationMinutes).toBe(30);

    reloaded.dispose();
    engine.dispose();
  });
});
