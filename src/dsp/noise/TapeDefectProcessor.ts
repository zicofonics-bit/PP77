import { TapeDefect } from '../../cassette/Cassette';

export interface DefectEvaluation {
  amplitudeGain: number; // 0..1 attenuation (dropout)
  spacingLossSeverity: number; // 0..1 extra HF separation loss
  azimuthLossDb: number;
  transientThump: number; // deterministic crease impulse
}

export const NO_DEFECT: Readonly<DefectEvaluation> = Object.freeze({
  amplitudeGain: 1,
  spacingLossSeverity: 0,
  azimuthLossDb: 0,
  transientThump: 0,
});

/**
 * Evaluates physical tape defects anchored at exact tape meter coordinates (Spec 13.5).
 * Deterministic by position so replaying the same region always reproduces the exact defect.
 */
export function evaluateTapeDefectsAtPosition(
  defects: readonly TapeDefect[],
  positionMeters: number,
  trackNumber: 1 | 2 | 3 | 4,
  out?: DefectEvaluation
): DefectEvaluation {
  if (defects.length === 0) {
    if (out) {
      out.amplitudeGain = 1;
      out.spacingLossSeverity = 0;
      out.azimuthLossDb = 0;
      out.transientThump = 0;
      return out;
    }
    return NO_DEFECT;
  }

  let amplitudeGain = 1;
  let spacingLossSeverity = 0;
  let azimuthLossDb = 0;
  let transientThump = 0;

  for (let i = 0; i < defects.length; i++) {
    const d = defects[i];
    if (positionMeters < d.position || positionMeters > d.position + d.length) continue;
    if (!d.affectedTracks.includes(trackNumber)) continue;

    // Normalized bell envelope across defect length [0..1] -> smooth entry/exit
    const u = (positionMeters - d.position) / Math.max(1e-5, d.length);
    const env = Math.sin(Math.PI * Math.max(0, Math.min(1, u)));

    // Edge damage affects edge tracks (1 and 4) far more severely than inner tracks (2 and 3)
    const edgeFactor =
      d.type === 'edge-damage' ? (trackNumber === 1 || trackNumber === 4 ? 1.0 : 0.15) : 1.0;

    const sev = Math.max(0, Math.min(1, d.severity)) * env * edgeFactor;

    switch (d.type) {
      case 'dropout-brief':
        amplitudeGain *= 1 - sev * 0.72;
        spacingLossSeverity = Math.max(spacingLossSeverity, sev * 0.35);
        break;
      case 'hf-partial-loss':
        spacingLossSeverity = Math.max(spacingLossSeverity, sev * 0.55);
        break;
      case 'severe-loss':
        amplitudeGain *= 1 - sev * 0.85;
        spacingLossSeverity = Math.max(spacingLossSeverity, sev * 0.75);
        break;
      case 'crease':
        amplitudeGain *= 1 - sev * 0.8;
        spacingLossSeverity = Math.max(spacingLossSeverity, sev * 0.85);
        transientThump += Math.sin(u * Math.PI * 3) * sev * 0.04;
        break;
      case 'edge-damage':
        amplitudeGain *= 1 - sev * 0.78;
        spacingLossSeverity = Math.max(spacingLossSeverity, sev * 0.65);
        azimuthLossDb = Math.max(azimuthLossDb, sev * 5.0);
        break;
      case 'contact-issue':
        spacingLossSeverity = Math.max(spacingLossSeverity, sev * 0.6 * (0.5 + 0.5 * Math.sin(u * 25)));
        break;
      case 'localized-wear':
        amplitudeGain *= 1 - sev * 0.28;
        spacingLossSeverity = Math.max(spacingLossSeverity, sev * 0.42);
        break;
    }
  }

  const finalAmp = Math.max(0.02, amplitudeGain);
  const finalSpacing = Math.min(1, spacingLossSeverity);
  if (out) {
    out.amplitudeGain = finalAmp;
    out.spacingLossSeverity = finalSpacing;
    out.azimuthLossDb = azimuthLossDb;
    out.transientThump = transientThump;
    return out;
  }

  return {
    amplitudeGain: finalAmp,
    spacingLossSeverity: finalSpacing,
    azimuthLossDb,
    transientThump,
  };
}
