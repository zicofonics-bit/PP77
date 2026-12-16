import type { CassetteState } from './Cassette';
import {
  CassetteFormatId,
  getMachineHeadGeometry,
  getPhysicalTapeGeometry,
  MachineHeadGeometrySpec,
  PhysicalTapeGeometrySpec,
  PhysicalTrackGeometry,
} from './CassetteFormat';
import { TAPE_PROFILES, TapeFormulationId } from '../dsp/tape/TapeProfiles';
import type { NoiseReductionSystemType, PortastudioHardwareConfig } from '../machines/MachineHardwareConfig';

export type CompatibilityCase = 'A' | 'B' | 'C' | 'D';
export type CompatibilityLevel = CompatibilityCase;

/**
 * @experimental @pending
 * Tape inversion and reverse-track reading (e.g. reading Side B tracks 3-4 backwards
 * on a unidirectional 4-track head) are temporarily disabled and removed from active
 * C.A.S.E. compatibility rules.
 *
 * Future implementation dependencies:
 * - `PhysicalTrackGeometry.direction` & `MachineHeadGeometrySpec.readingDirection` (`src/cassette/CassetteFormat.ts`)
 * - `PhysicalTapeHeadCoupler.contribReversed` & `resolveExperimentalTrackReadMeters` (`src/dsp/heads/PhysicalTapeHeadCoupler.ts`)
 * - `AudioEngine` / `CompatibilityLabPanel` (currently disconnected)
 *
 * Keep `false` so no incompatible format can be bypassed via tape inversion.
 */
export const EXPERIMENTAL_TAPE_INVERSION_ENABLED = false as const;

/**
 * @experimental @pending
 * Isolated reusable check determining whether a physical tape track runs in reverse
 * relative to a unidirectional machine head. Returns `false` while
 * `EXPERIMENTAL_TAPE_INVERSION_ENABLED` is `false`.
 */
export function computePendingReverseTrackPickup(
  trackDirection: PhysicalTrackGeometry['direction'],
  machineReadingDirection: MachineHeadGeometrySpec['readingDirection']
): boolean {
  if (!EXPERIMENTAL_TAPE_INVERSION_ENABLED) {
    return false;
  }
  return trackDirection === 'reverse' && machineReadingDirection === 'unidirectional-forward';
}

/**
 * Checks whether a tape format uses bidirectional/reverse tracks that are physically
 * incompatible with a unidirectional machine head while tape inversion is disabled.
 */
export function hasIncompatibleBidirectionalOrientation(
  tapeGeom: PhysicalTapeGeometrySpec,
  machineGeom: MachineHeadGeometrySpec
): boolean {
  if (EXPERIMENTAL_TAPE_INVERSION_ENABLED) {
    return false;
  }
  const tapeHasReverseTracks = tapeGeom.transverseTracks.some(
    (t) => t.role === 'audio' && t.direction === 'reverse'
  );
  return (
    (!tapeGeom.unidirectional || tapeHasReverseTracks) &&
    machineGeom.readingDirection === 'unidirectional-forward'
  );
}

export type TransferProcedureId =
  | 'line-outs-direct'
  | 'stereo-master-out'
  | 'compatible-tape-dub'
  | 'individual-track-transfer'
  | 'bounce-mixdown'
  | 'permanent-reference-copy';

export interface ExperimentalLabConfig {
  readonly enabled: boolean;
  /** Desplazamiento transversal virtual del bloque de cabezales en mm (-2.5 .. +2.5). */
  readonly virtualHeadOffsetMm: number;
  /** Ancho de captación virtual por pista en mm (0 = ancho nativo del cabezal). */
  readonly virtualHeadWidthMm: number;
  /** Desalineación adicional de azimut en grados (-3.0 .. +3.0). */
  readonly virtualAzimuthOffsetDeg: number;
  /** Multiplicador manual de velocidad de lectura (0 = velocidad física real). */
  readonly speedOverrideRatio: number;
  /** Ganancia de captación parcial / diafonía entre pistas adyacentes (0 .. 1). */
  readonly crossTrackSpilloverGain: number;
  /** Anulación manual de constante EQ de lectura en µs (null = máquina real). */
  readonly eqMicrosecondsOverride: number | null;
  /** Anulación manual de decodificación NR en laboratorio. */
  readonly nrDecodeOverride:
    | 'machine-default'
    | 'bypass'
    | 'dbx-type-ii'
    | 'dolby-b'
    | 'dolby-c';
  /** Ajuste de respuesta magnética / sensibilidad en dB (-12 .. +12). */
  readonly magneticResponseTrimDb: number;
}

export const DEFAULT_EXPERIMENTAL_LAB_CONFIG: ExperimentalLabConfig = {
  enabled: false,
  virtualHeadOffsetMm: 0,
  virtualHeadWidthMm: 0,
  virtualAzimuthOffsetDeg: 0,
  speedOverrideRatio: 0,
  crossTrackSpilloverGain: 0,
  eqMicrosecondsOverride: null,
  nrDecodeOverride: 'machine-default',
  magneticResponseTrimDb: 0,
};

export interface HeadTrackCouplingContribution {
  readonly sourceTrackIndex: number;
  readonly overlapMm: number;
  readonly overlapRatio: number;
  readonly effectiveGain: number;
  readonly reversed: boolean;
  readonly isPrimaryMatch: boolean;
  readonly label: string;
}

export interface HeadTrackCouplingRow {
  readonly machineTrackIndex: number;
  readonly headCenterMm: number;
  readonly headWidthMm: number;
  readonly totalPickupGain: number;
  readonly azimuthErrorDeg: number;
  readonly azimuthLossDb: number;
  readonly spacingLossSeverity: number;
  readonly hasReversePickup: boolean;
  readonly hasPartialAdjacentPickup: boolean;
  readonly contributions: readonly HeadTrackCouplingContribution[];
}

export interface TransferProcedureAvailability {
  readonly id: TransferProcedureId;
  readonly label: string;
  readonly description: string;
  readonly supported: boolean;
  readonly reasonIfUnsupported?: string;
}

export interface TapeCompatibilityAnalysis {
  readonly caseType: CompatibilityCase;
  readonly compatibilityLevel: CompatibilityLevel;
  readonly compatibilityLabel: string;
  readonly isExperimentalOverride: boolean;
  readonly canMountNormally: boolean;
  readonly canMountWithExperimentalLab: boolean;
  readonly isPhysicalMediumCompatible: boolean;
  readonly tapeGeometry: PhysicalTapeGeometrySpec;
  readonly machineGeometry: MachineHeadGeometrySpec;
  readonly recordedFormatId: CassetteFormatId;
  readonly recordedFormulationId: TapeFormulationId;
  readonly recordedSpeedIps: number;
  readonly recordedSpeedMetersPerSec: number;
  readonly activeMachineSpeedIps: number;
  readonly activeMachineSpeedMetersPerSec: number;
  /** Multiplicador de lectura real = activeMachineSpeed / recordedSpeed (>1 = rápido/agudo). */
  readonly playbackRateMultiplier: number;
  readonly pitchShiftSemitones: number;
  readonly hasSpeedMismatch: boolean;
  readonly recordedNrSystem: NoiseReductionSystemType;
  readonly machineNrSystem: NoiseReductionSystemType;
  readonly hasNrMismatch: boolean;
  readonly recordedEqMicroseconds: number;
  readonly machineEqMicroseconds: number;
  readonly hasEqMismatch: boolean;
  readonly recordedBiasTrim: number;
  readonly machineNominalBias: number;
  readonly calibrationTrimDb: number;
  readonly hasCalibrationMismatch: boolean;
  readonly hasFormulationMismatch: boolean;
  readonly isWriteProtected: boolean;
  readonly azimuthDeltaDeg: number;
  readonly hasAzimuthMismatch: boolean;
  readonly hasBidirectionalReverseTracks: boolean;
  readonly summary: string;
  readonly consequences: readonly string[];
  readonly restrictions: readonly string[];
  readonly blockedReason?: string;
  readonly availableTransfers: readonly TransferProcedureAvailability[];
  readonly couplingRows: readonly HeadTrackCouplingRow[];
}

function getEffectiveAudioTracksForCassette(
  cassette: CassetteState,
  geom: PhysicalTapeGeometrySpec
): readonly PhysicalTrackGeometry[] {
  const audioTracks = geom.transverseTracks.filter(
    (t) => t.role === 'audio' && t.logicalTrackIndex >= 0
  );
  if (geom.formatId === 'conventional-stereo-cassette') {
    // Un cassette estéreo convencional posee Cara A (pistas 1-2 forward) y Cara B (pistas 3-4 reverse)
    // distribuidas físicamente a lo ancho de los 3.81 mm de cinta (2+2 = 4 pistas físicas).
    return audioTracks;
  }
  return audioTracks.slice(0, Math.max(1, cassette.recordedTrackCount ?? geom.physicalAudioTrackCount));
}

export function sanitizeExperimentalLabConfig(
  raw?: Partial<ExperimentalLabConfig> | null
): ExperimentalLabConfig {
  if (!raw) return DEFAULT_EXPERIMENTAL_LAB_CONFIG;
  return {
    enabled: Boolean(raw.enabled),
    virtualHeadOffsetMm: Math.max(-2.5, Math.min(2.5, Number(raw.virtualHeadOffsetMm) || 0)),
    virtualHeadWidthMm: Math.max(0, Math.min(2.0, Number(raw.virtualHeadWidthMm) || 0)),
    virtualAzimuthOffsetDeg: Math.max(-3.0, Math.min(3.0, Number(raw.virtualAzimuthOffsetDeg) || 0)),
    speedOverrideRatio:
      typeof raw.speedOverrideRatio === 'number' && raw.speedOverrideRatio > 0
        ? Math.max(0.25, Math.min(4.0, raw.speedOverrideRatio))
        : 0,
    crossTrackSpilloverGain: Math.max(
      0,
      Math.min(1, Number(raw.crossTrackSpilloverGain) || 0)
    ),
    eqMicrosecondsOverride:
      raw.eqMicrosecondsOverride === 70 || raw.eqMicrosecondsOverride === 120
        ? raw.eqMicrosecondsOverride
        : null,
    nrDecodeOverride:
      raw.nrDecodeOverride === 'bypass' ||
      raw.nrDecodeOverride === 'dbx-type-ii' ||
      raw.nrDecodeOverride === 'dolby-b' ||
      raw.nrDecodeOverride === 'dolby-c'
        ? raw.nrDecodeOverride
        : 'machine-default',
    magneticResponseTrimDb: Math.max(
      -12,
      Math.min(12, Number(raw.magneticResponseTrimDb) || 0)
    ),
  };
}

export function computeHeadTrackCoupling(params: {
  cassette: CassetteState;
  hardwareConfig: PortastudioHardwareConfig;
  tapeGeom: PhysicalTapeGeometrySpec;
  machineGeom: MachineHeadGeometrySpec;
  labConfig?: ExperimentalLabConfig;
  isPhysicalMediumCompatible: boolean;
}): HeadTrackCouplingRow[] {
  const {
    cassette,
    hardwareConfig,
    tapeGeom,
    machineGeom,
    labConfig = DEFAULT_EXPERIMENTAL_LAB_CONFIG,
    isPhysicalMediumCompatible,
  } = params;

  const bidirectionalOrientationMismatch = hasIncompatibleBidirectionalOrientation(
    tapeGeom,
    machineGeom
  );
  const labActive = labConfig.enabled && !bidirectionalOrientationMismatch;
  const effectiveTracks = getEffectiveAudioTracksForCassette(cassette, tapeGeom);
  const recordedAzimuth = cassette.recordedAzimuthDeg ?? 0;
  const baseAzimuthDelta = Math.abs(recordedAzimuth - machineGeom.nominalAzimuthDeg);
  const labAzimuth = labActive ? Math.abs(labConfig.virtualAzimuthOffsetDeg) : 0;
  const totalAzimuthErrorDeg = baseAzimuthDelta + labAzimuth;

  // Pérdida HF por azimut aproximada: ~3.2 dB * escala por grado fuera de alineación (ponderada en HeadStage)
  const azScale = hardwareConfig.heads.azimuthSensitivityScale?.value ?? 1.0;
  const extraAzimuthLossDb = Math.min(18, totalAzimuthErrorDeg * 3.5 * azScale);
  const magneticTrimGain = labActive
    ? Math.pow(10, labConfig.magneticResponseTrimDb / 20)
    : 1.0;

  const rows: HeadTrackCouplingRow[] = [];

  for (const head of machineGeom.pickupTracks) {
    if (!isPhysicalMediumCompatible && !labActive) {
      rows.push({
        machineTrackIndex: head.trackIndex,
        headCenterMm: head.centerMm,
        headWidthMm: head.pickupWidthMm,
        totalPickupGain: 0,
        azimuthErrorDeg: totalAzimuthErrorDeg,
        azimuthLossDb: extraAzimuthLossDb,
        spacingLossSeverity: 1,
        hasReversePickup: false,
        hasPartialAdjacentPickup: false,
        contributions: [],
      });
      continue;
    }

    const headWidthMm =
      labActive && labConfig.virtualHeadWidthMm > 0
        ? labConfig.virtualHeadWidthMm
        : head.pickupWidthMm;
    const headCenterMm = head.centerMm + (labActive ? labConfig.virtualHeadOffsetMm : 0);
    const hMin = headCenterMm - headWidthMm * 0.5;
    const hMax = headCenterMm + headWidthMm * 0.5;

    const contributions: HeadTrackCouplingContribution[] = [];
    let totalPickupGain = 0;
    let hasReversePickup = false;
    let hasPartialAdjacentPickup = false;

    for (const trk of effectiveTracks) {
      // Do not couple reverse-oriented tracks onto unidirectional heads while tape inversion is disabled
      if (
        !EXPERIMENTAL_TAPE_INVERSION_ENABLED &&
        trk.direction === 'reverse' &&
        machineGeom.readingDirection === 'unidirectional-forward'
      ) {
        continue;
      }

      const tMin = trk.centerMm - trk.widthMm * 0.5;
      const tMax = trk.centerMm + trk.widthMm * 0.5;
      const directOverlap = Math.max(0, Math.min(hMax, tMax) - Math.max(hMin, tMin));

      let overlapMm = directOverlap;
      let spilloverBonus = 0;
      if (labActive && labConfig.crossTrackSpilloverGain > 0 && directOverlap === 0) {
        const edgeDistance = Math.max(0, Math.max(hMin - tMax, tMin - hMax));
        // Spillover decae suavemente con distancia transversal en mm
        if (edgeDistance < 1.25) {
          spilloverBonus =
            labConfig.crossTrackSpilloverGain *
            0.35 *
            Math.max(0, 1 - edgeDistance / 1.25);
        }
      }

      if (overlapMm <= 1e-6 && spilloverBonus <= 1e-6) {
        continue;
      }

      const overlapRatio = Math.min(1, overlapMm / Math.max(1e-6, headWidthMm));
      // Atenuación realista de banda de guarda cuando solo hay solapamiento parcial
      const rawGain = (overlapRatio > 0 ? overlapRatio : spilloverBonus) * magneticTrimGain;
      const reversed = computePendingReverseTrackPickup(
        trk.direction,
        machineGeom.readingDirection
      );

      if (reversed) hasReversePickup = true;
      const isPrimaryMatch =
        trk.logicalTrackIndex === head.trackIndex &&
        overlapRatio >= 0.85 &&
        !reversed;
      if (!isPrimaryMatch && rawGain > 0.01) {
        hasPartialAdjacentPickup = true;
      }

      contributions.push({
        sourceTrackIndex: trk.logicalTrackIndex,
        overlapMm: Number(overlapMm.toFixed(4)),
        overlapRatio: Number(overlapRatio.toFixed(4)),
        effectiveGain: Number(rawGain.toFixed(5)),
        reversed,
        isPrimaryMatch,
        label: trk.label,
      });
      totalPickupGain += rawGain;
    }

    // Pérdida de espaciado ligera cuando la relación geométrica de pista no cubre todo el núcleo
    const spacingLossSeverity =
      totalPickupGain <= 0.01
        ? 1.0
        : totalPickupGain < 0.75
        ? Math.min(0.85, (1 - totalPickupGain) * 0.75)
        : 0;

    rows.push({
      machineTrackIndex: head.trackIndex,
      headCenterMm,
      headWidthMm,
      totalPickupGain: Number(totalPickupGain.toFixed(5)),
      azimuthErrorDeg: Number(totalAzimuthErrorDeg.toFixed(3)),
      azimuthLossDb: Number(extraAzimuthLossDb.toFixed(2)),
      spacingLossSeverity: Number(spacingLossSeverity.toFixed(4)),
      hasReversePickup,
      hasPartialAdjacentPickup,
      contributions,
    });
  }

  return rows;
}

export function buildTransferAvailability(
  cassette: CassetteState,
  targetMachine: PortastudioHardwareConfig,
  tapeGeom: PhysicalTapeGeometrySpec,
  machineGeom: MachineHeadGeometrySpec
): TransferProcedureAvailability[] {
  const sameFamily = tapeGeom.mediumFamily === machineGeom.mediumFamily;
  const bidirectionalIncompatible = hasIncompatibleBidirectionalOrientation(
    tapeGeom,
    machineGeom
  );
  const directDubSupported = sameFamily && !bidirectionalIncompatible;
  const targetTracks = targetMachine.controls.trackCount;
  const sourceTracks = cassette.recordedTrackCount ?? tapeGeom.physicalAudioTrackCount;
  const targetChannels = targetMachine.controls.channelCount;

  return [
    {
      id: 'line-outs-direct',
      label: 'Transferencia por salidas de línea / buses directos (L/R)',
      description:
        'Captura la mezcla/salidas analógicas reales del equipo de origen y graba en pistas 1–2 de un nuevo soporte compatible en la máquina destino.',
      supported: targetTracks >= 2,
    },
    {
      id: 'stereo-master-out',
      label: 'Captura desde Master Estéreo L/R a nuevo soporte',
      description:
        'Volcado no destructivo desde Master Outputs (con EQ/FX/automatización activa) hacia una cinta destino nueva.',
      supported: targetTracks >= 2,
    },
    {
      id: 'individual-track-transfer',
      label: `Transferencia pista a pista (${Math.min(sourceTracks, targetTracks)} pistas simultáneas)`,
      description:
        sourceTracks <= targetTracks
          ? `Transfiere directamente pistas físicas individuales (1..${Math.min(sourceTracks, targetTracks)}) mediante salidas TAPE OUT → LINE IN creando un nuevo soporte nativo.`
          : `La fuente posee ${sourceTracks} pistas y el grabador destino dispone de ${targetTracks} pistas físicas (no se crean pistas ficticias; se transfieren las ${targetTracks} asignables o subgrupos).`,
      supported: targetTracks >= 1 && targetChannels >= 1,
    },
    {
      id: 'compatible-tape-dub',
      label: 'Duplicado físico directo en formato compatible',
      description: directDubSupported
        ? 'Copia pista a pista generando un nuevo soporte calibrado para la velocidad y NR del equipo destino sin alterar la cinta original.'
        : 'Requiere transferencia analógica por salidas de línea porque los soportes físicos o su geometría de pistas son incompatibles.',
      supported: directDubSupported,
      reasonIfUnsupported: directDubSupported
        ? undefined
        : bidirectionalIncompatible
        ? `La geometría bidireccional 2+2 de "${tapeGeom.mediumLabel}" es incompatible con el cabezal unidireccional de ${targetMachine.identity.shortName} (inversión de cinta desactivada).`
        : `El soporte origen (${tapeGeom.tapeWidthMm} mm) no es físicamente compatible con ${targetMachine.identity.shortName} (${machineGeom.tapeWidthMm} mm).`,
    },
    {
      id: 'bounce-mixdown',
      label: 'Bounce / Submezcla a pistas libres en nuevo soporte',
      description:
        'Genera un nuevo cassette consolidando pistas mediante buses reales de la consola destino sin destruir la grabación original.',
      supported: targetTracks >= 2,
    },
    ...(cassette.isPermanentReference
      ? [
          {
            id: 'permanent-reference-copy' as const,
            label: 'Duplicar grabación de referencia permanente a cinta editable',
            description:
              'Crea una copia independiente editable para experimentar, grabar o remezclar conservando intacta la cinta maestra de referencia.',
            supported: true,
          },
        ]
      : []),
  ];
}

export interface AnalyzeCompatibilityOptions {
  readonly activeMachineSpeedIps?: number;
  readonly activeMachineNrSystem?: NoiseReductionSystemType;
  readonly activeMachineEqMicroseconds?: 70 | 120;
  readonly activeMachineBias?: number;
  readonly mt44ReflectiveFoilPresent?: boolean;
  readonly experimentalLab?: Partial<ExperimentalLabConfig> | null;
}

/**
 * Evaluates authentic physical compatibility between a Tape Cassette/Cartridge medium
 * and a target Portastudio machine according to C.A.S.E. rules:
 * - Case A: Compatibilidad física y funcional directa (geometría, pistas, velocidad, calibración, EQ, NR).
 * - Case B: Compatibilidad física con diferencias operativas (velocidad, calibración, formulación/bias,
 *   EQ, NR o azimut) con consecuencias reales audibles y medibles sin autocorrección.
 * - Case C: Compatibilidad limitada (puede utilizarse con restricciones explícitas: diferencia de pistas
 *   físicas, modo solo lectura por lengüeta o cinta sin foil reflector en MT44).
 * - Case D: Incompatibilidad física (familia/ancho/cartucho incompatible, p.ej. 3.81 mm vs 12.7 mm MK20,
 *   o geometría bidireccional 2+2 sobre cabezal unidireccional sin inversión de cinta).
 */
export function analyzeTapeCompatibility(
  cassette: CassetteState,
  targetMachine: PortastudioHardwareConfig,
  options: AnalyzeCompatibilityOptions = {}
): TapeCompatibilityAnalysis {
  const lab = sanitizeExperimentalLabConfig(options.experimentalLab);
  const tapeGeom = getPhysicalTapeGeometry(cassette.format);
  const machineGeom = getMachineHeadGeometry(targetMachine);

  const sameFamilyAndWidth =
    tapeGeom.mediumFamily === machineGeom.mediumFamily &&
    Math.abs(tapeGeom.tapeWidthMm - machineGeom.tapeWidthMm) < 0.05;
  const bidirectionalOrientationMismatch = hasIncompatibleBidirectionalOrientation(
    tapeGeom,
    machineGeom
  );

  const isPhysicalMediumCompatible =
    sameFamilyAndWidth && !bidirectionalOrientationMismatch;

  const recordedSpeedIps = cassette.recordedSpeedIps ?? tapeGeom.nominalSpeedIps;
  const recordedSpeedMetersPerSec =
    cassette.recordedSpeedMetersPerSec ?? tapeGeom.nominalSpeedCmPerSec / 100;

  const activeMachineSpeedIps =
    options.activeMachineSpeedIps ?? targetMachine.tapeSpeed.nominalSpeedIps;
  const activeMachineSpeedMetersPerSec =
    Math.abs(activeMachineSpeedIps - 1.875) < 0.05
      ? 0.047625
      : Math.abs(activeMachineSpeedIps - 3.75) < 0.05
      ? 0.09525
      : Math.abs(activeMachineSpeedIps - 7.5) < 0.05
      ? 0.1905
      : targetMachine.tapeSpeed.nominalSpeedMetersPerSec;

  const physicalPlaybackRate =
    activeMachineSpeedMetersPerSec / Math.max(1e-6, recordedSpeedMetersPerSec);
  const playbackRateMultiplier =
    lab.enabled && lab.speedOverrideRatio > 0 ? lab.speedOverrideRatio : physicalPlaybackRate;
  const pitchShiftSemitones = 12 * Math.log2(Math.max(0.05, playbackRateMultiplier));
  const hasSpeedMismatch = Math.abs(physicalPlaybackRate - 1) > 0.025;

  const recordedNrSystem = cassette.recordedNrSystem ?? tapeGeom.defaultNrExpectation;
  const machineNrSystem =
    options.activeMachineNrSystem ?? targetMachine.noiseReduction.system;
  const machineSupportsRecordedNr =
    machineGeom.supportedNrSystems.includes(recordedNrSystem) ||
    recordedNrSystem === 'none';
  const hasNrMismatch =
    recordedNrSystem !== 'none' &&
    recordedNrSystem !== machineNrSystem &&
    !machineSupportsRecordedNr;

  const recordedEqMicroseconds =
    cassette.recordedEqMicroseconds ?? tapeGeom.nominalEqMicroseconds;
  const machineEqMicroseconds =
    options.activeMachineEqMicroseconds ?? machineGeom.nominalEqMicroseconds;
  const hasEqMismatch = Math.abs(recordedEqMicroseconds - machineEqMicroseconds) > 5;

  const recordedFormulationId: TapeFormulationId =
    cassette.recordedFormulationId ?? cassette.formulationId;
  const formProfile = TAPE_PROFILES[cassette.formulationId] ?? TAPE_PROFILES['tdk-sa'];
  const machineNominalBias = options.activeMachineBias ?? 0.5;
  const recordedBiasTrim = cassette.recordedBiasTrim ?? formProfile.optimalBias.value;
  const calibrationTrimDb = cassette.recordedCalibrationTrimDb ?? 0;
  const recommendedFormulations = targetMachine.cassette.recommendedFormulations;
  const hasBiasDeviation =
    Math.abs(recordedBiasTrim - machineNominalBias) > 0.08 ||
    Math.abs(formProfile.optimalBias.value - machineNominalBias) > 0.14;
  const hasFormulationMismatch =
    !recommendedFormulations.includes(cassette.formulationId) || hasBiasDeviation;
  const hasCalibrationMismatch =
    Math.abs(calibrationTrimDb) > 0.35 || hasBiasDeviation;

  const isWriteProtected = Boolean(
    cassette.shellState?.writeProtected || cassette.isPermanentReference
  );

  const recordedAzimuthDeg = cassette.recordedAzimuthDeg ?? 0;
  const azimuthDeltaDeg =
    Math.abs(recordedAzimuthDeg - machineGeom.nominalAzimuthDeg) +
    (lab.enabled ? Math.abs(lab.virtualAzimuthOffsetDeg) : 0);
  const hasAzimuthMismatch = azimuthDeltaDeg > machineGeom.azimuthToleranceDeg;

  const couplingRows = computeHeadTrackCoupling({
    cassette,
    hardwareConfig: targetMachine,
    tapeGeom,
    machineGeom,
    labConfig: lab,
    isPhysicalMediumCompatible,
  });

  const hasBidirectionalReverseTracks =
    EXPERIMENTAL_TAPE_INVERSION_ENABLED && couplingRows.some((r) => r.hasReversePickup);
  const hasPartialAdjacentPickup = couplingRows.some((r) => r.hasPartialAdjacentPickup);
  const sourceTracks = cassette.recordedTrackCount ?? tapeGeom.physicalAudioTrackCount;
  const machineTracks = targetMachine.controls.trackCount;
  const hasTrackCountLimitation = sourceTracks !== machineTracks;
  const mt44MissingFoil =
    targetMachine.identity.machineId === 'yamaha-mt44' &&
    options.mt44ReflectiveFoilPresent === false;

  const consequences: string[] = [];
  const restrictions: string[] = [];

  if (!sameFamilyAndWidth) {
    consequences.push(
      `Incompatibilidad física de soporte: la cinta "${tapeGeom.mediumLabel}" (${tapeGeom.tapeWidthMm} mm, ${tapeGeom.physicalAudioTrackCount} pistas) no encaja mecánicamente en el bloque de transporte de ${targetMachine.identity.shortName} (${machineGeom.tapeWidthMm} mm, ${targetMachine.controls.trackCount} pistas).`
    );
  } else if (bidirectionalOrientationMismatch) {
    consequences.push(
      `Incompatibilidad física de geometría de pistas: "${tapeGeom.mediumLabel}" emplea pistas bidireccionales 2+2 (Cara A forward / Cara B inversa) incompatibles con el cabezal unidireccional de ${targetMachine.identity.shortName}. La inversión de cinta y la lectura inversa de pistas 3–4 están desactivadas.`
    );
  }
  if (isPhysicalMediumCompatible && hasTrackCountLimitation) {
    const msg = `Diferencia de pistas físicas: soporte de ${sourceTracks} pistas en equipo de ${machineTracks} pistas (se utilizan exclusivamente las ${Math.min(sourceTracks, machineTracks)} pistas alineadas).`;
    consequences.push(msg);
    restrictions.push(`Uso limitado a ${Math.min(sourceTracks, machineTracks)} de ${machineTracks} pistas físicas disponibles.`);
  }
  if (isWriteProtected) {
    const reason = cassette.shellState?.writeProtected
      ? 'Lengüeta de protección contra escritura activa (solo lectura): reproducción habilitada; grabación y borrado bloqueados.'
      : 'Soporte protegido contra escritura (referencia permanente): reproducción y mezcla habilitadas; grabación y borrado bloqueados.';
    consequences.push(reason);
    if (cassette.shellState?.writeProtected) {
      restrictions.push('Solo lectura: grabación y borrado bloqueados físicamente.');
    }
  }
  if (mt44MissingFoil) {
    const msg = 'Sin banda reflectora (reflective foil) detectada en MT44: grabación limitada a pistas 1–2 (pistas 3–4 protegidas).';
    consequences.push(msg);
    restrictions.push('MT44 sin reflective foil: pistas 3–4 restringidas a lectura.');
  }
  if (hasSpeedMismatch) {
    const pct = (physicalPlaybackRate * 100).toFixed(0);
    const semi = `${pitchShiftSemitones >= 0 ? '+' : ''}${pitchShiftSemitones.toFixed(1)} st`;
    consequences.push(
      `Diferencia de velocidad de transporte: grabada a ${recordedSpeedIps} ips y reproducida a ${activeMachineSpeedIps} ips (${pct}% velocidad, desplazamiento de tono ${semi}). El soporte original NO se altera.`
    );
  }
  if (hasNrMismatch) {
    consequences.push(
      `Desajuste de reducción de ruido: cinta codificada con "${recordedNrSystem}" y máquina configurada con "${machineNrSystem}" — producirá bombeo dinámico / brillo o pérdida de aire en agudos sin alterar la cinta original.`
    );
  }
  if (hasEqMismatch) {
    consequences.push(
      `Diferencia de ecualización de cinta: grabada a ${recordedEqMicroseconds} µs vs cabeza/etapa de reproducción a ${machineEqMicroseconds} µs (inclinación espectral HF).`
    );
  }
  if (hasCalibrationMismatch || hasFormulationMismatch) {
    consequences.push(
      `Diferencia de calibración/formulación (${formProfile.shortName}, bias cinta ${recordedBiasTrim.toFixed(2)} vs máquina ${machineNominalBias.toFixed(2)}, trim ${calibrationTrimDb >= 0 ? '+' : ''}${calibrationTrimDb.toFixed(1)} dB): altera nivel efectivo, saturación MOL/SOL y respuesta en agudos.`
    );
  }
  if (hasAzimuthMismatch) {
    consequences.push(
      `Desviación de azimut (${azimuthDeltaDeg.toFixed(2)}° > tolerancia ${machineGeom.azimuthToleranceDeg.toFixed(2)}°): atenuación progresiva de altas frecuencias en cabezal Permalloy.`
    );
  }
  if (hasPartialAdjacentPickup) {
    consequences.push(
      'Captación parcial / desplazamiento transversal de cabezal: lectura asimétrica con filtración desde pistas adyacentes.'
    );
  }

  let caseType: CompatibilityCase;
  let compatibilityLabel: string;
  let summary: string;
  let blockedReason: string | undefined;

  if (!isPhysicalMediumCompatible) {
    caseType = 'D';
    compatibilityLabel = 'D · Incompatibilidad física';
    summary = `Clase D · Incompatibilidad física: ${tapeGeom.mediumLabel} (${tapeGeom.tapeWidthMm} mm) no es utilizable directamente en ${targetMachine.identity.shortName}.`;
    blockedReason = consequences[0];
  } else if (restrictions.length > 0) {
    caseType = 'C';
    compatibilityLabel = 'C · Compatibilidad limitada';
    summary = `Clase C · Compatibilidad limitada en ${targetMachine.identity.shortName}: el soporte puede utilizarse con restricciones explícitas (${restrictions[0]}).`;
  } else if (
    hasSpeedMismatch ||
    hasNrMismatch ||
    hasEqMismatch ||
    hasCalibrationMismatch ||
    hasFormulationMismatch ||
    hasAzimuthMismatch ||
    hasPartialAdjacentPickup
  ) {
    caseType = 'B';
    compatibilityLabel = 'B · Compatibilidad física con diferencias operativas';
    summary = `Clase B · Compatibilidad física con diferencias operativas (${targetMachine.identity.shortName}): la cinta conserva sus parámetros originales (${recordedSpeedIps} ips / ${recordedNrSystem} / ${recordedEqMicroseconds} µs / ${formProfile.shortName}).`;
  } else {
    caseType = 'A';
    compatibilityLabel = 'A · Compatibilidad física y funcional';
    summary = `Clase A · Compatibilidad física y funcional directa entre soporte y ${targetMachine.identity.shortName} (${recordedSpeedIps} ips, ${tapeGeom.physicalAudioTrackCount} pistas alineadas).`;
  }

  const availableTransfers = buildTransferAvailability(
    cassette,
    targetMachine,
    tapeGeom,
    machineGeom
  );

  return {
    caseType,
    compatibilityLevel: caseType,
    compatibilityLabel,
    isExperimentalOverride:
      lab.enabled &&
      !bidirectionalOrientationMismatch &&
      (caseType === 'D' ||
        hasPartialAdjacentPickup ||
        lab.virtualHeadOffsetMm !== 0 ||
        lab.virtualAzimuthOffsetDeg !== 0 ||
        lab.speedOverrideRatio > 0),
    canMountNormally: caseType !== 'D',
    canMountWithExperimentalLab: lab.enabled && !bidirectionalOrientationMismatch,
    isPhysicalMediumCompatible,
    tapeGeometry: tapeGeom,
    machineGeometry: machineGeom,
    recordedFormatId: cassette.format,
    recordedFormulationId,
    recordedSpeedIps,
    recordedSpeedMetersPerSec,
    activeMachineSpeedIps,
    activeMachineSpeedMetersPerSec,
    playbackRateMultiplier,
    pitchShiftSemitones,
    hasSpeedMismatch,
    recordedNrSystem,
    machineNrSystem,
    hasNrMismatch,
    recordedEqMicroseconds,
    machineEqMicroseconds,
    hasEqMismatch,
    recordedBiasTrim,
    machineNominalBias,
    calibrationTrimDb,
    hasCalibrationMismatch,
    hasFormulationMismatch,
    isWriteProtected,
    azimuthDeltaDeg,
    hasAzimuthMismatch,
    hasBidirectionalReverseTracks,
    summary,
    consequences,
    restrictions,
    blockedReason,
    availableTransfers,
    couplingRows,
  };
}
