import { describe, expect, it } from 'vitest';
import { SparseTapeMedium } from '../../cassette/Cassette';
import { analyzeTapeSignalActivity } from '../../cassette/TapeActivity';
import { AudioEngine } from '../../engine/AudioEngine';

describe('Timeline de señal real por pista (TapeActivity)', () => {
  it('mantiene pistas vacías completamente neutras y colorea solo los tramos con señal real entre silencios', () => {
    const sr = 48000;
    const speed = 0.095;
    const tape = new SparseTapeMedium(85, speed, sr);

    // Track 0: tone [0.5s..1.5s], silence [1.5s..3.0s], tone [3.0s..3.8s]
    const writeTone = (trackIdx: number, startSec: number, endSec: number, amp = 0.08) => {
      const start = Math.floor(startSec * sr);
      const len = Math.floor((endSec - startSec) * sr);
      const buf = new Float32Array(len);
      for (let i = 0; i < len; i++) {
        buf[i] = amp * Math.sin((2 * Math.PI * 440 * i) / sr);
      }
      tape.writeBlock(trackIdx, start, buf, len);
    };

    writeTone(0, 0.5, 1.5);
    writeTone(0, 3.0, 3.8);
    // Track 1: low-level residual silence only (< threshold)
    writeTone(1, 0.0, 1.0, 1e-5);
    // Tracks 2 and 3: completely blank

    const activity = analyzeTapeSignalActivity({
      tape,
      nominalSpeedMetersPerSec: speed,
      sampleRate: sr,
    });

    expect(activity[0].length).toBe(2);
    expect(activity[0][0].startMeters).toBeCloseTo(0.5 * speed, 2);
    expect(activity[0][0].endMeters).toBeCloseTo(1.5 * speed, 2);
    expect(activity[0][1].startMeters).toBeCloseTo(3.0 * speed, 2);
    expect(activity[0][1].endMeters).toBeCloseTo(3.8 * speed, 2);
    // Gap between 1.5s and 3.0s must remain neutral (no segment spanning the silence)
    expect(activity[0][0].endMeters).toBeLessThan(activity[0][1].startMeters - 0.1);

    expect(activity[1]).toEqual([]);
    expect(activity[2]).toEqual([]);
    expect(activity[3]).toEqual([]);

    // Erasing second region removes only that segment
    tape.eraseRange(0, Math.floor(2.8 * sr), Math.floor(4.0 * sr), 0);
    const afterErase = analyzeTapeSignalActivity({
      tape,
      nominalSpeedMetersPerSec: speed,
      sampleRate: sr,
    });
    expect(afterErase[0].length).toBe(1);
    expect(afterErase[0][0].endMeters).toBeCloseTo(1.5 * speed, 2);
  });

  it('detecta silencios reales en la demo y se limpia al insertar cassette en blanco en AudioEngine', () => {
    const engine = new AudioEngine(undefined, { machineId: 'tascam-244' });
    expect(engine.getSnapshot().trackSignalActivity).toEqual([[], [], [], []]);
    engine.resetToDemoCassette();
    const snap = engine.getSnapshot();

    // Demo session has 4 tracks with phrasing rests (e.g. Track 4 starts at step 2 with rests between phrases)
    expect(snap.trackSignalActivity[0].length).toBeGreaterThan(1);
    expect(snap.trackSignalActivity[3].length).toBeGreaterThan(1);
    // Track 4 (mono synth lead) enters after a rest (step 2 = ~0.26s > 0.02s), so first active segment starts after 0m
    expect(snap.trackSignalActivity[3][0].startMeters).toBeGreaterThan(0.015);

    // Blank cassette makes all 4 tracks completely neutral
    engine.insertNewBlankCassette({
      label: 'Blank C-60',
      formulationId: 'tdk-sa',
      lengthCode: 'C-60',
    });
    const blankSnap = engine.getSnapshot();
    expect(blankSnap.trackSignalActivity).toEqual([[], [], [], []]);
    engine.dispose();
  });
});
