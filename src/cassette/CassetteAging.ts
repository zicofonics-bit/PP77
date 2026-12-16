import { CassetteState, SparseTapeMedium, TapeDefect } from './Cassette';
import { computeReelGeometry, metersToSampleIndex } from './TapePosition';
import { CassetteFormatSpec, TASCAM_244_CASSETTE_FORMAT } from './CassetteFormat';

/**
 * Three-timescale physical aging & defect accumulation (Spec 13.4 & 13.5):
 * 1. Storage: Print-through (pre/post-echo across wound layers) & binder chemistry.
 * 2. Transport: Friction, shuttle wear, tension spikes -> localized mechanical defects.
 * 3. Magnetic usage: Write/erase passes without arbitrary fixed penalty per playback.
 */
export function applyStorageAging(params: {
  cassette: CassetteState;
  tape: SparseTapeMedium;
  yearsElapsed: number;
  ambientTempC: number;
  relativeHumidityPct: number;
  sampleRate: number;
  maxScanSeconds?: number;
  cassetteFormat?: CassetteFormatSpec;
}): { printThroughEvents: number } {
  const { cassette, tape, yearsElapsed, ambientTempC, relativeHumidityPct, sampleRate } = params;
  const cassetteFormat = params.cassetteFormat ?? TASCAM_244_CASSETTE_FORMAT;
  if (yearsElapsed <= 0) return { printThroughEvents: 0 };

  cassette.chemicalState.storageYears += yearsElapsed;
  cassette.chemicalState.ambientTempC = ambientTempC;
  cassette.chemicalState.relativeHumidityPct = relativeHumidityPct;

  // Higher heat/humidity accelerates binder degradation gently
  const stressFactor = Math.max(0.5, (ambientTempC - 15) / 15 + Math.max(0, relativeHumidityPct - 50) / 50);
  cassette.chemicalState.binderIntegrity = Math.max(
    0.45,
    cassette.chemicalState.binderIntegrity - yearsElapsed * 0.012 * stressFactor
  );
  cassette.magneticState.coercivityRetention = Math.max(
    0.75,
    cassette.magneticState.coercivityRetention - yearsElapsed * 0.004 * stressFactor
  );

  // Physical print-through bleed: hot transients transfer ~ -42dB..-30dB echo to adjacent layer wrap
  const printGain = Math.min(0.035, 0.004 * Math.log1p(cassette.chemicalState.storageYears) * stressFactor);
  const scanSamples = Math.min(
    tape.totalSamplesPerTrack,
    Math.floor((params.maxScanSeconds ?? 60) * sampleRate)
  );
  let printThroughEvents = 0;

  // Approximate single-wrap layer delay from current reel circumference
  const geom = computeReelGeometry(
    cassette.currentPositionMeters || cassette.totalLengthMeters * 0.25,
    cassette.totalLengthMeters,
    cassetteFormat.nominalSpeedMetersPerSec,
    cassetteFormat
  );
  const wrapCircumferenceMeters = 2 * Math.PI * geom.takeUpRadiusMeters;
  const wrapDelaySamples = metersToSampleIndex(
    wrapCircumferenceMeters,
    sampleRate,
    cassetteFormat.nominalSpeedMetersPerSec
  );

  if (wrapDelaySamples > 0 && printGain > 0.0005) {
    const trackLimit = Math.max(1, tape.trackCount);
    for (let ch = 0; ch < trackLimit; ch++) {
      for (let s = 0; s < scanSamples; s += 8) {
        const val = tape.readSample(ch, s);
        if (Math.abs(val) > 0.06) {
          const echo = val * printGain;
          if (s + wrapDelaySamples < scanSamples) {
            const existingPost = tape.readSample(ch, s + wrapDelaySamples);
            tape.writeSample(ch, s + wrapDelaySamples, existingPost + echo);
          }
          if (s - wrapDelaySamples >= 0) {
            const existingPre = tape.readSample(ch, s - wrapDelaySamples);
            tape.writeSample(ch, s - wrapDelaySamples, existingPre + echo * 0.75);
          }
          printThroughEvents++;
        }
      }
    }
  }

  cassette.history.entries.push({
    id: `hist-age-${Date.now()}`,
    timestampIso: new Date().toISOString(),
    kind: 'aged',
    description: `Envejecimiento de almacenamiento (+${yearsElapsed.toFixed(1)} años, ${ambientTempC}°C, ${relativeHumidityPct}% HR).`,
  });

  return { printThroughEvents };
}

export function applyTransportStress(
  cassette: CassetteState,
  metersShuttled: number,
  tensionAnomaly: boolean
): void {
  cassette.mechanicalState.cumulativeShuttleMeters += Math.max(0, metersShuttled);
  cassette.mechanicalState.frictionCoefficient = Math.min(
    1.6,
    1.0 + cassette.mechanicalState.cumulativeShuttleMeters * 0.00015
  );

  if (tensionAnomaly) {
    cassette.mechanicalState.tensionAnomalies += 1;
    const pos = Math.max(0.2, Math.min(cassette.totalLengthMeters - 0.5, cassette.currentPositionMeters));
    const trackCount = Math.max(1, cassette.recordedTrackCount ?? 4);
    const affectedTracks = Array.from({ length: trackCount }, (_, idx) => idx + 1);
    const defect: TapeDefect = {
      id: `def-tension-${Date.now()}`,
      position: pos,
      length: 0.08,
      type: 'crease',
      severity: 0.65,
      affectedTracks,
    };
    cassette.defects.push(defect);
    cassette.history.entries.push({
      id: `hist-anom-${Date.now()}`,
      timestampIso: new Date().toISOString(),
      kind: 'transport-anomaly',
      description: `Anomalía de tensión mecánica en ${pos.toFixed(2)}m (pliegue registrado).`,
      tracks: affectedTracks,
      startMeters: pos,
      endMeters: pos + defect.length,
    });
  }
}

export function addPhysicalTapeDefect(cassette: CassetteState, defect: Omit<TapeDefect, 'id'>): TapeDefect {
  const created: TapeDefect = {
    ...defect,
    id: `def-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
  };
  cassette.defects.push(created);
  return created;
}
