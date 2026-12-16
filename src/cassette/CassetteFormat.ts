import { MachineCapabilityProfile } from '../machines/Machine';
import type { NoiseReductionSystemType, PortastudioHardwareConfig } from '../machines/MachineHardwareConfig';

export type CassetteFormatId =
  | 'tascam-244-special-4-track'
  | 'compact-cassette-4track-1875'
  | 'conventional-stereo-cassette'
  | 'akai-mk20-cartridge';

export type CassetteLengthCode = 'C-60' | 'C-90' | 'MK20-10' | 'MK20-20';

export type TapeMediumFamily = 'compact-cassette' | 'akai-mk20-cartridge';

export interface PhysicalTrackGeometry {
  readonly trackNumber: number; // 1-based physical track index across tape width
  readonly logicalTrackIndex: number; // 0-based audio track index, or -1 for control/sync guard track
  readonly centerMm: number; // Transverse center measured from bottom reference edge (0..tapeWidthMm)
  readonly widthMm: number;
  readonly guardBandMm: number;
  readonly direction: 'forward' | 'reverse';
  readonly side: 'A' | 'B' | 'full';
  readonly role: 'audio' | 'control-sync';
  readonly label: string;
}

export interface PhysicalTapeGeometrySpec {
  readonly formatId: CassetteFormatId;
  readonly mediumFamily: TapeMediumFamily;
  readonly mediumLabel: string;
  readonly tapeWidthMm: number; // 3.81 mm Compact Cassette vs 12.7 mm (1/2") MK20
  readonly tapeThicknessMicrons: number;
  readonly backingMaterial: string;
  readonly iecType: 'Type I' | 'Type II' | 'Type IV' | 'Proprietary MK20';
  readonly coercivityOersted: number;
  readonly retentivityGauss: number;
  readonly biasReferenceLabel: string;
  readonly physicalAudioTrackCount: number;
  readonly totalMagneticTracks: number; // includes control/sync guard tracks when applicable
  readonly unidirectional: boolean;
  readonly nominalSpeedIps: number;
  readonly supportedSpeedsIps: readonly number[];
  readonly nominalSpeedCmPerSec: number;
  readonly nominalEqMicroseconds: number;
  readonly nominalBiasLevel: number;
  readonly defaultNrExpectation: NoiseReductionSystemType;
  readonly compatibleNrSystems: readonly NoiseReductionSystemType[];
  readonly frequencyLimitHz: number;
  readonly dynamicHeadroomDb: number;
  readonly nominalNoiseFloorDbfs: number;
  readonly nominalCrosstalkDb: number;
  readonly intrinsicWowFlutterPercent: number;
  readonly saturationProfileSummary: string;
  readonly transverseTracks: readonly PhysicalTrackGeometry[];
}

export interface HeadPickupGeometry {
  readonly trackIndex: number; // 0-based recorder/playback track
  readonly centerMm: number;
  readonly pickupWidthMm: number;
  readonly direction: 'forward' | 'reverse';
  readonly role: 'audio' | 'control-sync';
}

export interface MachineHeadGeometrySpec {
  readonly mediumFamily: TapeMediumFamily;
  readonly tapeWidthMm: number;
  readonly arrangementLabel: string;
  readonly readingDirection: 'unidirectional-forward' | 'bidirectional';
  readonly supportedSpeedsIps: readonly number[];
  readonly nominalEqMicroseconds: number;
  readonly supportedNrSystems: readonly NoiseReductionSystemType[];
  readonly nominalAzimuthDeg: number;
  readonly azimuthToleranceDeg: number;
  readonly pickupTracks: readonly HeadPickupGeometry[];
}

export interface CassetteFormatSpec {
  readonly formatId: CassetteFormatId;
  readonly mediumFamily: TapeMediumFamily;
  readonly tapeWidthMm: number;
  readonly trackCount: number;
  readonly unidirectional: boolean;
  readonly nominalSpeedMetersPerSec: number;
  readonly tapeThicknessMeters: number; // ~12-18 µm for Type II cassette or MK20 1/2"
  readonly hubRadiusMeters: number;
  readonly physicalLengthMeters?: Readonly<Partial<Record<CassetteLengthCode, number>>>;
  readonly nominalDurationMinutes?: Readonly<Partial<Record<CassetteLengthCode, number>>>;
}

/**
 * Standard 4-track unidirectional Compact Cassette transverse geometry (3.81 mm width):
 * Tracks 1..4 occupy full tape width from bottom edge (0 mm) to top edge (3.81 mm):
 * Track width = 0.60 mm, guard bands = 0.30 mm, edge margins ≈ 0.255 mm.
 */
export const COMPACT_CASSETTE_4TRACK_TRANSVERSE_LAYOUT: readonly PhysicalTrackGeometry[] = [
  {
    trackNumber: 1,
    logicalTrackIndex: 0,
    centerMm: 0.555,
    widthMm: 0.60,
    guardBandMm: 0.30,
    direction: 'forward',
    side: 'full',
    role: 'audio',
    label: 'Pista 1 (Borde inferior)',
  },
  {
    trackNumber: 2,
    logicalTrackIndex: 1,
    centerMm: 1.455,
    widthMm: 0.60,
    guardBandMm: 0.30,
    direction: 'forward',
    side: 'full',
    role: 'audio',
    label: 'Pista 2 (Centro inferior)',
  },
  {
    trackNumber: 3,
    logicalTrackIndex: 2,
    centerMm: 2.355,
    widthMm: 0.60,
    guardBandMm: 0.30,
    direction: 'forward',
    side: 'full',
    role: 'audio',
    label: 'Pista 3 (Centro superior)',
  },
  {
    trackNumber: 4,
    logicalTrackIndex: 3,
    centerMm: 3.255,
    widthMm: 0.60,
    guardBandMm: 0.30,
    direction: 'forward',
    side: 'full',
    role: 'audio',
    label: 'Pista 4 (Borde superior)',
  },
];

/**
 * Philips standard stereo Compact Cassette (3.81 mm, 2+2 bidirectional):
 * Side A occupies lower half (Tracks 1-2 L/R forward, 0.60 mm wide, 0.30 mm guard);
 * Center guard band separates Side A and Side B;
 * Side B occupies upper half (Tracks 3-4 R/L reverse, read backwards when passed unidirectionally).
 */
export const CONVENTIONAL_STEREO_TRANSVERSE_LAYOUT: readonly PhysicalTrackGeometry[] = [
  {
    trackNumber: 1,
    logicalTrackIndex: 0,
    centerMm: 0.555,
    widthMm: 0.60,
    guardBandMm: 0.30,
    direction: 'forward',
    side: 'A',
    role: 'audio',
    label: 'Cara A · Izquierda (L)',
  },
  {
    trackNumber: 2,
    logicalTrackIndex: 1,
    centerMm: 1.455,
    widthMm: 0.60,
    guardBandMm: 0.30,
    direction: 'forward',
    side: 'A',
    role: 'audio',
    label: 'Cara A · Derecha (R)',
  },
  {
    trackNumber: 3,
    logicalTrackIndex: 2,
    centerMm: 2.355,
    widthMm: 0.60,
    guardBandMm: 0.30,
    direction: 'reverse',
    side: 'B',
    role: 'audio',
    label: 'Cara B · Derecha invertida (R rev)',
  },
  {
    trackNumber: 4,
    logicalTrackIndex: 3,
    centerMm: 3.255,
    widthMm: 0.60,
    guardBandMm: 0.30,
    direction: 'reverse',
    side: 'B',
    role: 'audio',
    label: 'Cara B · Izquierda invertida (L rev)',
  },
];

/**
 * Akai MK20 proprietary 0.5" (12.7 mm) 14-track cartridge layout:
 * 12 audio tracks (~0.62 mm width, 0.28 mm guard) + 2 control/sync tracks interleaved at edges/center.
 */
export const AKAI_MK20_TRANSVERSE_LAYOUT: readonly PhysicalTrackGeometry[] = (() => {
  const tracks: PhysicalTrackGeometry[] = [];
  // 14 physical slots across 12.7 mm: margin 0.29 mm, track pitch 0.90 mm, track width 0.62 mm, guard 0.28 mm
  // Track 0 (slot 1): Control/Bias guard A, Slots 2..13: Audio tracks 1..12, Slot 14: Sync/Tape-Speed Control track
  for (let slot = 0; slot < 14; slot++) {
    const centerMm = Number((0.50 + slot * 0.90).toFixed(3));
    if (slot === 0) {
      tracks.push({
        trackNumber: 13,
        logicalTrackIndex: -1,
        centerMm,
        widthMm: 0.55,
        guardBandMm: 0.28,
        direction: 'forward',
        side: 'full',
        role: 'control-sync',
        label: 'Pista Control / Bias Guard (MK20 A)',
      });
    } else if (slot === 13) {
      tracks.push({
        trackNumber: 14,
        logicalTrackIndex: -1,
        centerMm,
        widthMm: 0.55,
        guardBandMm: 0.28,
        direction: 'forward',
        side: 'full',
        role: 'control-sync',
        label: 'Pista Sincronía / Transporte (MK20 B)',
      });
    } else {
      const audioNum = slot; // 1..12
      tracks.push({
        trackNumber: audioNum,
        logicalTrackIndex: audioNum - 1,
        centerMm,
        widthMm: 0.62,
        guardBandMm: 0.28,
        direction: 'forward',
        side: 'full',
        role: 'audio',
        label: `Pista Audio MK20 #${audioNum}`,
      });
    }
  }
  return tracks;
})();

export const TASCAM_244_CASSETTE_FORMAT: CassetteFormatSpec = {
  formatId: 'tascam-244-special-4-track',
  mediumFamily: 'compact-cassette',
  tapeWidthMm: 3.81,
  trackCount: 4,
  unidirectional: true,
  nominalSpeedMetersPerSec: 0.09525, // 3-3/4 ips = 9.525 cm/s (VERIFIED)
  tapeThicknessMeters: 0.000015, // ~15 µm Type II polyester + oxide
  hubRadiusMeters: 0.011, // ~11 mm standard cassette hub radius
  physicalLengthMeters: {
    'C-60': 85.725, // 15 min * 60 * 0.09525 m/s
    'C-90': 128.5875, // 22.5 min * 60 * 0.09525 m/s
  },
};

export const TEAC_144_CASSETTE_FORMAT: CassetteFormatSpec = {
  formatId: 'tascam-244-special-4-track',
  mediumFamily: 'compact-cassette',
  tapeWidthMm: 3.81,
  trackCount: 4,
  unidirectional: true,
  nominalSpeedMetersPerSec: 0.09525,
  tapeThicknessMeters: 0.000015,
  hubRadiusMeters: 0.011,
  physicalLengthMeters: {
    'C-60': 85.725,
    'C-90': 128.5875,
  },
};

export const COMPACT_CASSETTE_4TRACK_1875_FORMAT: CassetteFormatSpec = {
  formatId: 'compact-cassette-4track-1875',
  mediumFamily: 'compact-cassette',
  tapeWidthMm: 3.81,
  trackCount: 4,
  unidirectional: true,
  nominalSpeedMetersPerSec: 0.047625, // 1-7/8 ips = 4.7625 cm/s
  tapeThicknessMeters: 0.000015,
  hubRadiusMeters: 0.011,
  physicalLengthMeters: {
    'C-60': 85.725, // 30 min unidirectional @ 1-7/8 ips
    'C-90': 128.5875, // 45 min unidirectional @ 1-7/8 ips
  },
  nominalDurationMinutes: {
    'C-60': 30,
    'C-90': 45,
  },
};

export const CONVENTIONAL_STEREO_CASSETTE_FORMAT: CassetteFormatSpec = {
  formatId: 'conventional-stereo-cassette',
  mediumFamily: 'compact-cassette',
  tapeWidthMm: 3.81,
  trackCount: 2,
  unidirectional: false,
  nominalSpeedMetersPerSec: 0.047625, // 1-7/8 ips
  tapeThicknessMeters: 0.000015,
  hubRadiusMeters: 0.011,
  physicalLengthMeters: {
    'C-60': 85.725, // 30 min per side at 1-7/8 ips, 15 min per side at 3-3/4 ips
    'C-90': 128.5875, // 45 min per side at 1-7/8 ips, 22.5 min per side at 3-3/4 ips
  },
};

export const AKAI_MK20_CARTRIDGE_FORMAT: CassetteFormatSpec = {
  formatId: 'akai-mk20-cartridge',
  mediumFamily: 'akai-mk20-cartridge',
  tapeWidthMm: 12.7, // 0.5 inch proprietary cartridge
  trackCount: 12,
  unidirectional: true,
  nominalSpeedMetersPerSec: 0.1905, // 7-1/2 ips = 19.05 cm/s (also switchable to 3-3/4 ips = 0.09525 m/s)
  tapeThicknessMeters: 0.000018, // 18 µm heavy-duty beta-shell video-grade tape
  hubRadiusMeters: 0.022, // MK20 larger precision cartridge hub (~22 mm)
  physicalLengthMeters: {
    'MK20-10': 114.3, // 10 min @ 7.5 ips (20 min @ 3.75 ips)
    'MK20-20': 228.6, // 20 min @ 7.5 ips (40 min @ 3.75 ips)
    'C-60': 114.3,
    'C-90': 228.6,
  },
  nominalDurationMinutes: {
    'MK20-10': 10,
    'MK20-20': 20,
    'C-60': 10,
    'C-90': 20,
  },
};

export const PHYSICAL_TAPE_GEOMETRIES: Record<CassetteFormatId, PhysicalTapeGeometrySpec> = {
  'tascam-244-special-4-track': {
    formatId: 'tascam-244-special-4-track',
    mediumFamily: 'compact-cassette',
    mediumLabel: 'Compact Cassette Type II · 4 Pistas Unidireccional (3¾ ips)',
    tapeWidthMm: 3.81,
    tapeThicknessMicrons: 15,
    backingMaterial: 'Poliéster tensilizado + óxido CrO₂ / cobalto Type II',
    iecType: 'Type II',
    coercivityOersted: 600,
    retentivityGauss: 1650,
    biasReferenceLabel: 'High Bias CrO₂ (IEC II / 70 µs)',
    physicalAudioTrackCount: 4,
    totalMagneticTracks: 4,
    unidirectional: true,
    nominalSpeedIps: 3.75,
    supportedSpeedsIps: [3.75, 1.875],
    nominalSpeedCmPerSec: 9.525,
    nominalEqMicroseconds: 70,
    nominalBiasLevel: 0.5,
    defaultNrExpectation: 'dbx-type-ii',
    compatibleNrSystems: ['dbx-type-ii', 'dolby-c', 'dolby-b', 'none'],
    frequencyLimitHz: 18000,
    dynamicHeadroomDb: 90,
    nominalNoiseFloorDbfs: -68,
    nominalCrosstalkDb: -70,
    intrinsicWowFlutterPercent: 0.04,
    saturationProfileSummary: 'MOL +4.5 dB / SOL -3.5 dB @ 10 kHz · saturación simétrica Type II CrO₂',
    transverseTracks: COMPACT_CASSETTE_4TRACK_TRANSVERSE_LAYOUT,
  },
  'compact-cassette-4track-1875': {
    formatId: 'compact-cassette-4track-1875',
    mediumFamily: 'compact-cassette',
    mediumLabel: 'Compact Cassette Type II · 4 Pistas Unidireccional (1⅞ ips)',
    tapeWidthMm: 3.81,
    tapeThicknessMicrons: 15,
    backingMaterial: 'Poliéster tensilizado + óxido CrO₂ / cobalto Type II',
    iecType: 'Type II',
    coercivityOersted: 580,
    retentivityGauss: 1600,
    biasReferenceLabel: 'High Bias CrO₂ (IEC II / 70 µs · 1⅞ ips)',
    physicalAudioTrackCount: 4,
    totalMagneticTracks: 4,
    unidirectional: true,
    nominalSpeedIps: 1.875,
    supportedSpeedsIps: [1.875, 3.75],
    nominalSpeedCmPerSec: 4.7625,
    nominalEqMicroseconds: 70,
    nominalBiasLevel: 0.5,
    defaultNrExpectation: 'dolby-b',
    compatibleNrSystems: ['dolby-b', 'dolby-c', 'none'],
    frequencyLimitHz: 13500,
    dynamicHeadroomDb: 74,
    nominalNoiseFloorDbfs: -60,
    nominalCrosstalkDb: -50,
    intrinsicWowFlutterPercent: 0.06,
    saturationProfileSummary: 'MOL +4.2 dB / SOL -4.5 dB @ 10 kHz (1⅞ ips compresión HF)',
    transverseTracks: COMPACT_CASSETTE_4TRACK_TRANSVERSE_LAYOUT,
  },
  'conventional-stereo-cassette': {
    formatId: 'conventional-stereo-cassette',
    mediumFamily: 'compact-cassette',
    mediumLabel: 'Compact Cassette Estándar Philips Estéreo (Cara A / Cara B · 1⅞ ips)',
    tapeWidthMm: 3.81,
    tapeThicknessMicrons: 15,
    backingMaterial: 'Poliéster estándar Type I / Type II',
    iecType: 'Type I',
    coercivityOersted: 370,
    retentivityGauss: 1450,
    biasReferenceLabel: 'Normal Bias Ferric (IEC I / 120 µs · Bidireccional)',
    physicalAudioTrackCount: 2,
    totalMagneticTracks: 4,
    unidirectional: false,
    nominalSpeedIps: 1.875,
    supportedSpeedsIps: [1.875, 3.75],
    nominalSpeedCmPerSec: 4.7625,
    nominalEqMicroseconds: 120,
    nominalBiasLevel: 0.32,
    defaultNrExpectation: 'dolby-b',
    compatibleNrSystems: ['dolby-b', 'dolby-c', 'none'],
    frequencyLimitHz: 14000,
    dynamicHeadroomDb: 66,
    nominalNoiseFloorDbfs: -56,
    nominalCrosstalkDb: -42,
    intrinsicWowFlutterPercent: 0.07,
    saturationProfileSummary: 'MOL +2.5 dB / SOL -6.2 dB @ 10 kHz · saturación temprana férrica IEC I',
    transverseTracks: CONVENTIONAL_STEREO_TRANSVERSE_LAYOUT,
  },
  'akai-mk20-cartridge': {
    formatId: 'akai-mk20-cartridge',
    mediumFamily: 'akai-mk20-cartridge',
    mediumLabel: 'Cartucho Propietario Akai MK20 ½″ (12 Pistas Audio + 2 Control · 7½ ips)',
    tapeWidthMm: 12.7,
    tapeThicknessMicrons: 18,
    backingMaterial: 'Poliéster alta resistencia ½″ + óxido férrico-cobalto alta coercitividad',
    iecType: 'Proprietary MK20',
    coercivityOersted: 680,
    retentivityGauss: 1750,
    biasReferenceLabel: 'Cartucho Beta ½″ Alta Coercitividad (70 µs · 7½ ips)',
    physicalAudioTrackCount: 12,
    totalMagneticTracks: 14,
    unidirectional: true,
    nominalSpeedIps: 7.5,
    supportedSpeedsIps: [7.5, 3.75],
    nominalSpeedCmPerSec: 19.05,
    nominalEqMicroseconds: 70,
    nominalBiasLevel: 0.62,
    defaultNrExpectation: 'dbx-type-i',
    compatibleNrSystems: ['dbx-type-i'],
    frequencyLimitHz: 20000,
    dynamicHeadroomDb: 102,
    nominalNoiseFloorDbfs: -76,
    nominalCrosstalkDb: -68,
    intrinsicWowFlutterPercent: 0.03,
    saturationProfileSummary: 'Cartucho ½″ propietario 12 pistas (+control/sync) · alto headroom',
    transverseTracks: AKAI_MK20_TRANSVERSE_LAYOUT,
  },
};

export function getCassetteFormatSpec(formatId: CassetteFormatId | string): CassetteFormatSpec {
  switch (formatId) {
    case 'akai-mk20-cartridge':
      return AKAI_MK20_CARTRIDGE_FORMAT;
    case 'compact-cassette-4track-1875':
      return COMPACT_CASSETTE_4TRACK_1875_FORMAT;
    case 'conventional-stereo-cassette':
      return CONVENTIONAL_STEREO_CASSETTE_FORMAT;
    case 'tascam-244-special-4-track':
    default:
      return TASCAM_244_CASSETTE_FORMAT;
  }
}

export function getPhysicalTapeGeometry(formatId: CassetteFormatId | string): PhysicalTapeGeometrySpec {
  if (formatId in PHYSICAL_TAPE_GEOMETRIES) {
    return PHYSICAL_TAPE_GEOMETRIES[formatId as CassetteFormatId];
  }
  return PHYSICAL_TAPE_GEOMETRIES['tascam-244-special-4-track'];
}

export function getMachineHeadGeometry(hardwareConfig: PortastudioHardwareConfig): MachineHeadGeometrySpec {
  if (hardwareConfig.heads.headGeometry) {
    return hardwareConfig.heads.headGeometry;
  }
  const defaultFmt = hardwareConfig.cassette.defaultFormatSpec;
  const geom = getPhysicalTapeGeometry(defaultFmt.formatId);
  const speeds: number[] = [hardwareConfig.tapeSpeed.nominalSpeedIps];
  if (hardwareConfig.transport.standardSpeed1875Ips.value !== null) {
    const alt = hardwareConfig.transport.standardSpeed1875Ips.value;
    if (!speeds.includes(alt)) speeds.push(alt);
  }
  const nrList: NoiseReductionSystemType[] =
    hardwareConfig.noiseReduction.system === 'dolby-b-c'
      ? ['dolby-c', 'dolby-b']
      : [hardwareConfig.noiseReduction.system];
  if (hardwareConfig.noiseReduction.switchable && !nrList.includes('none')) {
    nrList.push('none');
  }
  return {
    mediumFamily: geom.mediumFamily,
    tapeWidthMm: geom.tapeWidthMm,
    arrangementLabel: hardwareConfig.heads.recPlayMaterial.value,
    readingDirection: defaultFmt.unidirectional ? 'unidirectional-forward' : 'bidirectional',
    supportedSpeedsIps: speeds,
    nominalEqMicroseconds: hardwareConfig.heads.tapeEqMicroseconds.value,
    supportedNrSystems: nrList,
    nominalAzimuthDeg: 0,
    azimuthToleranceDeg: hardwareConfig.identity.machineId === 'tascam-246' ? 0.08 : 0.12,
    pickupTracks: geom.transverseTracks
      .filter((t) => t.role === 'audio' && t.logicalTrackIndex >= 0 && t.logicalTrackIndex < hardwareConfig.controls.trackCount)
      .map((t) => ({
        trackIndex: t.logicalTrackIndex,
        centerMm: t.centerMm,
        pickupWidthMm: t.widthMm,
        direction: t.direction,
        role: t.role,
      })),
  };
}

export function getCassetteDurationMinutesAt244Speed(lengthCode: CassetteLengthCode): number {
  if (lengthCode === 'MK20-10') return 10;
  if (lengthCode === 'MK20-20') return 20;
  // Spec 3 (VERIFIED): C-60 = 15 min, C-90 = 22.5 min at 3-3/4 ips
  return lengthCode === 'C-60' ? 15 : 22.5;
}

export function getCassettePhysicalLengthMeters(lengthCode: CassetteLengthCode): number {
  if (lengthCode === 'MK20-10') return AKAI_MK20_CARTRIDGE_FORMAT.physicalLengthMeters!['MK20-10']!;
  if (lengthCode === 'MK20-20') return AKAI_MK20_CARTRIDGE_FORMAT.physicalLengthMeters!['MK20-20']!;
  const seconds = getCassetteDurationMinutesAt244Speed(lengthCode) * 60;
  return seconds * TASCAM_244_CASSETTE_FORMAT.nominalSpeedMetersPerSec;
}

export function getCassetteDurationMinutesForSpeed(
  lengthCode: CassetteLengthCode,
  nominalSpeedMetersPerSec: number = TASCAM_244_CASSETTE_FORMAT.nominalSpeedMetersPerSec
): number {
  const lengthMeters = getCassettePhysicalLengthMeters(lengthCode);
  return lengthMeters / Math.max(1e-6, nominalSpeedMetersPerSec) / 60;
}

export function getCassettePhysicalLengthMetersForFormat(
  lengthCode: CassetteLengthCode,
  formatSpec: CassetteFormatSpec = TASCAM_244_CASSETTE_FORMAT
): number {
  const explicitMeters = formatSpec.physicalLengthMeters?.[lengthCode];
  if (typeof explicitMeters === 'number' && Number.isFinite(explicitMeters) && explicitMeters > 0) {
    return explicitMeters;
  }
  const explicitDurationMinutes = formatSpec.nominalDurationMinutes?.[lengthCode];
  if (
    typeof explicitDurationMinutes === 'number' &&
    Number.isFinite(explicitDurationMinutes) &&
    explicitDurationMinutes > 0
  ) {
    return explicitDurationMinutes * 60 * Math.max(1e-6, formatSpec.nominalSpeedMetersPerSec);
  }
  const baseMinutes = formatSpec.unidirectional
    ? getCassetteDurationMinutesAt244Speed(lengthCode)
    : lengthCode === 'C-60'
    ? 30
    : 45;
  return baseMinutes * 60 * Math.max(1e-6, formatSpec.nominalSpeedMetersPerSec);
}

export function getCassetteDurationMinutesForFormat(
  lengthCode: CassetteLengthCode,
  formatSpec: CassetteFormatSpec = TASCAM_244_CASSETTE_FORMAT
): number {
  const lengthMeters = getCassettePhysicalLengthMetersForFormat(lengthCode, formatSpec);
  return lengthMeters / Math.max(1e-6, formatSpec.nominalSpeedMetersPerSec) / 60;
}

export function isCassetteCompatibleWithMachine(
  formatId: CassetteFormatId,
  machine: MachineCapabilityProfile
): { compatible: boolean; reason?: string } {
  const targetGeom = getPhysicalTapeGeometry(formatId);
  const machineFormats = machine.supportedCassetteFormats;
  const supportedFamily = getPhysicalTapeGeometry(machineFormats[0] ?? 'tascam-244-special-4-track').mediumFamily;
  if (targetGeom.mediumFamily !== supportedFamily) {
    return {
      compatible: false,
      reason: `Incompatibilidad física de soporte: "${targetGeom.mediumLabel}" (${targetGeom.tapeWidthMm} mm) no encaja mecánicamente en ${machine.displayName}.`,
    };
  }
  if (!machineFormats.includes(formatId)) {
    return {
      compatible: false,
      reason: `Formato "${formatId}" incompatible con ${machine.displayName}. Se requiere "${machineFormats.join(', ')}".`,
    };
  }
  return { compatible: true };
}
