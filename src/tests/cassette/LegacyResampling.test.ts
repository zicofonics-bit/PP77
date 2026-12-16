import { describe, expect, it } from 'vitest';
import { createCassetteState, SparseTapeMedium, TAPE_CHUNK_SAMPLES } from '../../cassette/Cassette';
import { TASCAM_244_CASSETTE_FORMAT } from '../../cassette/CassetteFormat';
import {
  decodeSerializedSparseChunk,
  restoreTapeMediumFromChunks,
  serializeTapeMediumToChunks,
  StoredCassetteBundle,
} from '../../cassette/CassetteLibrary';
import { AudioEngine } from '../../engine/AudioEngine';
import { WorkletProcessorCore } from '../../engine/WorkletProcessorCore';
import { createInitialSessionForMachine } from '../../session/Session';

function estimateFreqZeroCrossings(buf: Float32Array, start: number, len: number, sampleRate: number): number {
  let crossings = 0;
  let firstIdx = -1;
  let lastIdx = -1;
  for (let i = start + 1; i < start + len; i++) {
    if (buf[i - 1] <= 0 && buf[i] > 0) {
      const frac = -buf[i - 1] / Math.max(1e-12, buf[i] - buf[i - 1]);
      const pos = i - 1 + frac;
      if (firstIdx < 0) firstIdx = pos;
      lastIdx = pos;
      crossings++;
    }
  }
  if (crossings <= 1 || lastIdx <= firstIdx) return 0;
  return ((crossings - 1) * sampleRate) / (lastIdx - firstIdx);
}

describe('Step 4 — Remuestreo real y continuo de sesiones heredadas', () => {
  it.each([44100, 96000])(
    'remuestrea sin saltos de fase ni clics en los bordes de chunk (>384,000 muestras) desde %i Hz a 48,000 Hz',
    (sourceRate) => {
      const speed = TASCAM_244_CASSETTE_FORMAT.nominalSpeedMetersPerSec;
      const cassette = createCassetteState({
        id: `cas-multi-${sourceRate}`,
        label: `Multi-chunk ${sourceRate}`,
        lengthCode: 'C-60',
      });
      const srcTape = new SparseTapeMedium(cassette.totalLengthMeters, speed, sourceRate);

      // Span chunks 0 -> 1 -> 2 cleanly across 192,000 and 384,000 boundaries
      const totalSrcSamples = TAPE_CHUNK_SAMPLES * 2 + 2400; // 386,400 samples
      const freqHz = 1000;
      const amp = 0.5;
      const srcWave = new Float32Array(totalSrcSamples);
      for (let i = 0; i < totalSrcSamples; i++) {
        srcWave[i] = amp * Math.sin((2 * Math.PI * freqHz * i) / sourceRate);
      }
      srcTape.writeBlock(0, 0, srcWave, totalSrcSamples);
      expect(srcTape.getAllocatedChunkIds(0)).toEqual([0, 1, 2]);

      const chunks = serializeTapeMediumToChunks(srcTape, 20, sourceRate);
      expect(chunks).toHaveLength(3);

      const restored = restoreTapeMediumFromChunks(cassette, chunks, 48000, speed, sourceRate);

      const ratio = 48000 / sourceRate;
      const b1Target = Math.round(TAPE_CHUNK_SAMPLES * ratio);
      const b2Target = Math.round(TAPE_CHUNK_SAMPLES * 2 * ratio);

      // Inspect window spanning each boundary (-120..+120 target samples) against ideal 1 kHz @ 48 kHz
      for (const center of [b1Target, b2Target]) {
        const winStart = center - 120;
        const winLen = 240;
        const out = new Float32Array(winLen);
        restored.readBlock(0, winStart, out, winLen);

        let maxPhaseAmpErr = 0;
        for (let i = 0; i < winLen; i++) {
          const targetIdx = winStart + i;
          const expected = amp * Math.sin((2 * Math.PI * freqHz * targetIdx) / 48000);
          maxPhaseAmpErr = Math.max(maxPhaseAmpErr, Math.abs(out[i] - expected));
        }
        // Without contiguous phase-locked resampling, 44.1k->48k boundary shifts ~0.41 samples -> error > 0.027
        expect(maxPhaseAmpErr).toBeLessThan(0.004);
      }
    }
  );

  it.each([
    ['teac-144', 44100],
    ['tascam-244', 96000],
  ] as const)(
    'AudioEngine.loadFullSession migra sesión heredada (%s, %i Hz + 1-7/8 ips) remuestreando a 48 kHz y preservando tono y metadatos',
    (machineId, srcRate) => {
      const speed = TASCAM_244_CASSETTE_FORMAT.nominalSpeedMetersPerSec;
      const baseCassette = createCassetteState({
        id: `cas-leg-${machineId}`,
        label: `Legacy ${srcRate}`,
        lengthCode: 'C-60',
      });
      const srcTape = new SparseTapeMedium(85.725, speed, srcRate);

      // Write across chunk 0 -> chunk 1 boundary (192,000 +/- 3000) so resampling crosses chunk boundary
      const segStart = TAPE_CHUNK_SAMPLES - 3000;
      const segLen = 6000;
      const seg = new Float32Array(segLen);
      for (let i = 0; i < segLen; i++) {
        seg[i] = 0.4 * Math.sin((2 * Math.PI * 1000 * (segStart + i)) / srcRate);
      }
      srcTape.writeBlock(1, segStart, seg, segLen);

      const bundle: StoredCassetteBundle = {
        state: {
          ...baseCassette,
          originMachineId: machineId,
          durationMinutes: 30, // Legacy 1-7/8 ips duration metadata on 85.725 m
          totalLengthMeters: 85.725,
        },
        sampleRate: srcRate,
        chunks: serializeTapeMediumToChunks(srcTape, 20, srcRate),
        updatedAtMs: 1700000000000,
      };

      const legacySession = createInitialSessionForMachine({
        id: `sess-leg-${machineId}`,
        cassetteId: bundle.state.id,
        machineId,
        sampleRate: 48000,
      });

      const engine = new AudioEngine(undefined, { machineId });
      engine.loadFullSession(legacySession, bundle);

      const snap = engine.getSnapshot();
      expect(snap.session.sampleRate).toBe(48000);
      expect(snap.cassette.durationMinutes).toBe(15);
      expect(snap.cassette.legacyMetadata?.originalSampleRate).toBe(srcRate);
      expect(snap.cassette.legacyMetadata?.originalDurationMinutes).toBe(30);

      // Verify Track 2 (index 1) resampled across boundary preserves exact 1000 Hz pitch at 48,000 Hz
      const boundaryTarget = Math.round(TAPE_CHUNK_SAMPLES * (48000 / srcRate));
      const checkBuf = new Float32Array(3000);
      engine.getTapeMedium().readBlock(1, boundaryTarget - 1500, checkBuf, checkBuf.length);
      const measuredHz = estimateFreqZeroCrossings(checkBuf, 200, 2600, 48000);
      expect(measuredHz).toBeGreaterThan(998);
      expect(measuredHz).toBeLessThan(1002);

      if (srcRate === 44100) {
        const perfSession = createInitialSessionForMachine({
          id: `sess-perf-${machineId}`,
          cassetteId: bundle.state.id,
          machineId,
          sampleRate: 44100,
        });
        engine.loadFullSession(perfSession, bundle);
        expect(engine.getSnapshot().session.sampleRate).toBe(44100);
        expect(engine.getTapeMedium().sampleRate).toBe(44100);
      }

      engine.dispose();
    }
  );
});

describe('Compatibilidad de insertCassetteBundle con bundles heredados y modernos (44.1 / 48 kHz)', () => {
  function buildToneBundle(options: {
    id: string;
    sourceRate: 44100 | 48000;
    omitBundleSampleRate?: boolean;
    omitChunkSampleRate?: boolean;
    freqHz?: number;
  }): StoredCassetteBundle {
    const speed = TASCAM_244_CASSETTE_FORMAT.nominalSpeedMetersPerSec;
    const freqHz = options.freqHz ?? 1000;
    const cassette = createCassetteState({
      id: options.id,
      label: `Cassette ${options.id}`,
      lengthCode: 'C-60',
    });
    const tape = new SparseTapeMedium(cassette.totalLengthMeters, speed, options.sourceRate);

    // Escribimos 4,000 muestras en track 0 (incluyendo un tono de 1000 Hz) y un impulso aislado en track 1
    const len = 4000;
    const wave = new Float32Array(len);
    for (let i = 0; i < len; i++) {
      wave[i] = 0.4 * Math.sin((2 * Math.PI * freqHz * i) / options.sourceRate);
    }
    tape.writeBlock(0, 0, wave, len);
    tape.writeSample(1, 500, 0.75);

    const serializedChunks = serializeTapeMediumToChunks(tape, 10, options.sourceRate).map((chunk) => {
      if (!options.omitChunkSampleRate) return chunk;
      const copy = { ...chunk };
      delete copy.sampleRate;
      return copy;
    });

    const bundle: StoredCassetteBundle = {
      state: {
        ...cassette,
        durationMinutes: 15,
        totalLengthMeters: 85.725,
      },
      sampleRate: options.sourceRate,
      chunks: serializedChunks,
      updatedAtMs: 1700000000000,
    };

    if (options.omitBundleSampleRate) {
      delete (bundle as Partial<StoredCassetteBundle>).sampleRate;
    }

    return bundle;
  }

  it('1. Bundle heredado sin sampleRate (original 48 kHz) insertado en sesión 44.1 kHz remuestrea offline una sola vez y preserva afinación', async () => {
    const legacyBundle = buildToneBundle({
      id: 'legacy-48k-no-sr',
      sourceRate: 48000,
      omitBundleSampleRate: true,
      omitChunkSampleRate: true,
    });
    const originalSnapshotJson = JSON.stringify(legacyBundle);

    const engine = new AudioEngine(undefined, { machineId: 'tascam-244', sampleRate: 44100 });
    await engine.createNewSession({ title: 'Sesión 44.1', sampleRate: 44100, seedDemo: false });

    const res = engine.insertCassetteBundle(legacyBundle);
    expect(res.ok).toBe(true);

    const mountedTape = engine.getTapeMedium();
    expect(mountedTape.sampleRate).toBe(44100);
    expect(engine.getSnapshot().cassette.legacyMetadata?.originalSampleRate).toBe(48000);

    // Verificar remuestreo correcto 48 kHz -> 44.1 kHz (afinación 1000 Hz y amplitud estable sin saltos)
    const readBuf = new Float32Array(2400);
    mountedTape.readBlock(0, 200, readBuf, readBuf.length);
    const measuredHz = estimateFreqZeroCrossings(readBuf, 100, 2200, 44100);
    expect(measuredHz).toBeGreaterThan(997);
    expect(measuredHz).toBeLessThan(1003);

    // Verificar fase coherente con conversión única 48000 -> 44100
    let maxErr = 0;
    for (let i = 0; i < 1500; i++) {
      const idx = 300 + i;
      const expected = 0.4 * Math.sin((2 * Math.PI * 1000 * idx) / 44100);
      maxErr = Math.max(maxErr, Math.abs(mountedTape.readSample(0, idx) - expected));
    }
    expect(maxErr).toBeLessThan(0.004);

    // Integridad del bundle original: sin mutaciones
    expect(JSON.stringify(legacyBundle)).toBe(originalSnapshotJson);
    expect('sampleRate' in legacyBundle).toBe(false);

    // Ausencia de SRC duplicado al ejecutar en WorkletProcessorCore nativo a 44.1 kHz
    const core = new WorkletProcessorCore(44100, () => {}, 85.725, 'tascam-244', {
      projectSampleRate: 44100,
    });
    const sessionSnap = engine.getSnapshot();
    const resampledChunks = serializeTapeMediumToChunks(mountedTape, 5, 44100);
    core.handleMessage({
      type: 'initState',
      sampleRate: 44100,
      machineId: 'tascam-244',
      totalLengthMeters: sessionSnap.cassette.totalLengthMeters,
      recordedSpeedMetersPerSec: sessionSnap.cassette.recordedSpeedMetersPerSec,
      recordedTrackCount: 4,
      chunks: resampledChunks,
      transportSnapshot: sessionSnap.session.transport,
      recordingMode: 'safe',
      monitoringMode: 'remix',
      dbxEnabled: false,
      masterFader: 0.7,
      auxReturnGain: 0,
      auxLoopback: false,
      phonesLevel: 0,
      availablePhysicalInputs: 4,
      cassetteProfile: {
        formulationId: sessionSnap.cassette.formulationId,
        biasOffset: 0,
        coercivityRetention: 1,
        defects: [],
      },
      universalRouting: sessionSnap.session.universalRouting,
      channels: sessionSnap.session.mixer.channels,
    });
    expect(core.isIdentitySampleRate()).toBe(true);
    const outL = new Float32Array(128);
    const outR = new Float32Array(128);
    core.process([], outL, outR, 128);
    expect(core.getSrcConversionStats()).toEqual({ inputSrcConversions: 0, outputSrcConversions: 0 });

    engine.dispose();
  });

  it('2. Bundle heredado sin sampleRate (original 48 kHz) insertado en sesión 48 kHz se monta sin SRC y sin mutar el origen', async () => {
    const legacyBundle = buildToneBundle({
      id: 'legacy-48k-matching',
      sourceRate: 48000,
      omitBundleSampleRate: true,
      omitChunkSampleRate: true,
    });
    const originalSnapshotJson = JSON.stringify(legacyBundle);
    const rawChunk0 = decodeSerializedSparseChunk(legacyBundle.chunks[0]);
    const rawChunk1 = decodeSerializedSparseChunk(legacyBundle.chunks[1]);

    const engine = new AudioEngine(undefined, { machineId: 'tascam-244', sampleRate: 48000 });
    await engine.createNewSession({ title: 'Sesión 48', sampleRate: 48000, seedDemo: false });

    const res = engine.insertCassetteBundle(legacyBundle);
    expect(res.ok).toBe(true);

    const mountedTape = engine.getTapeMedium();
    expect(mountedTape.sampleRate).toBe(48000);
    expect(engine.getSnapshot().cassette.legacyMetadata?.originalSampleRate).toBeUndefined();

    // Sin SRC: muestras bit-a-bit idénticas a la decodificación directa e impulso aislado sin ringing sinc
    expect(mountedTape.readSample(0, 123)).toBe(rawChunk0[123]);
    expect(mountedTape.readSample(1, 499)).toBe(0);
    expect(mountedTape.readSample(1, 500)).toBe(rawChunk1[500]);
    expect(mountedTape.readSample(1, 501)).toBe(0);

    expect(JSON.stringify(legacyBundle)).toBe(originalSnapshotJson);
    engine.dispose();
  });

  it('3. Bundle moderno de 44.1 kHz insertado en sesión 48 kHz remuestrea correctamente sin alterar el bundle original', async () => {
    const modern44Bundle = buildToneBundle({
      id: 'modern-44100',
      sourceRate: 44100,
    });
    const originalSnapshotJson = JSON.stringify(modern44Bundle);

    const engine = new AudioEngine(undefined, { machineId: 'tascam-244', sampleRate: 48000 });
    await engine.createNewSession({ title: 'Sesión 48', sampleRate: 48000, seedDemo: false });

    const res = engine.insertCassetteBundle(modern44Bundle);
    expect(res.ok).toBe(true);

    const mountedTape = engine.getTapeMedium();
    expect(mountedTape.sampleRate).toBe(48000);

    const readBuf = new Float32Array(2400);
    mountedTape.readBlock(0, 200, readBuf, readBuf.length);
    const measuredHz = estimateFreqZeroCrossings(readBuf, 100, 2200, 48000);
    expect(measuredHz).toBeGreaterThan(997);
    expect(measuredHz).toBeLessThan(1003);

    let maxErr = 0;
    for (let i = 0; i < 1500; i++) {
      const idx = 300 + i;
      const expected = 0.4 * Math.sin((2 * Math.PI * 1000 * idx) / 48000);
      maxErr = Math.max(maxErr, Math.abs(mountedTape.readSample(0, idx) - expected));
    }
    expect(maxErr).toBeLessThan(0.004);

    expect(JSON.stringify(modern44Bundle)).toBe(originalSnapshotJson);
    engine.dispose();
  });

  it('4. Bundle moderno de 48 kHz insertado en sesión 44.1 kHz remuestrea correctamente y coincide en sesión 48 kHz sin SRC', async () => {
    const modern48Bundle = buildToneBundle({
      id: 'modern-48000',
      sourceRate: 48000,
    });
    const originalSnapshotJson = JSON.stringify(modern48Bundle);

    const engine = new AudioEngine(undefined, { machineId: 'tascam-244', sampleRate: 44100 });
    await engine.createNewSession({ title: 'Sesión 44.1', sampleRate: 44100, seedDemo: false });

    const res44 = engine.insertCassetteBundle(modern48Bundle);
    expect(res44.ok).toBe(true);
    expect(engine.getTapeMedium().sampleRate).toBe(44100);

    const readBuf = new Float32Array(2400);
    engine.getTapeMedium().readBlock(0, 200, readBuf, readBuf.length);
    const measuredHz = estimateFreqZeroCrossings(readBuf, 100, 2200, 44100);
    expect(measuredHz).toBeGreaterThan(997);
    expect(measuredHz).toBeLessThan(1003);

    let maxErr = 0;
    for (let i = 0; i < 1500; i++) {
      const idx = 300 + i;
      const expected = 0.4 * Math.sin((2 * Math.PI * 1000 * idx) / 44100);
      maxErr = Math.max(maxErr, Math.abs(engine.getTapeMedium().readSample(0, idx) - expected));
    }
    expect(maxErr).toBeLessThan(0.004);

    // Verificar ahora inserción del mismo bundle en sesión 48 kHz sin SRC
    await engine.createNewSession({ title: 'Sesión 48', sampleRate: 48000, seedDemo: false });
    const res48 = engine.insertCassetteBundle(modern48Bundle);
    expect(res48.ok).toBe(true);
    expect(engine.getTapeMedium().sampleRate).toBe(48000);
    expect(engine.getTapeMedium().readSample(1, 499)).toBe(0);
    expect(engine.getTapeMedium().readSample(1, 500)).toBe(
      decodeSerializedSparseChunk(modern48Bundle.chunks[1])[500]
    );
    expect(engine.getTapeMedium().readSample(1, 501)).toBe(0);

    expect(JSON.stringify(modern48Bundle)).toBe(originalSnapshotJson);
    engine.dispose();
  });
});
