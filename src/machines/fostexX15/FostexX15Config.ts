import type { CassetteFormatSpec } from '../../cassette/CassetteFormat';
import { FOSTEX_X15_EQUALIZER_HARDWARE_CONFIG } from '../../dsp/equalizers/EqFostexX15';
import { FOSTEX_X15_DOLBY_B_CONFIG } from '../../dsp/noise-reduction/DolbyB';
import { FOSTEX_X15_PREAMP_HARDWARE_CONFIG } from '../../dsp/preamps/PreampFostexX15';
import {
  CalibratedParam,
  Machine,
  MachineBusDescriptor,
  MachineCapabilityProfile,
  MachineInsertionPointDescriptor,
  param,
  RecordingMode,
} from '../Machine';
import type {
  BiasHardwareConfig,
  HeadHardwareConfig,
  NoiseReductionHardwareConfig,
  PortastudioHardwareConfig,
  TapeSpeedHardwareConfig,
  TapeStageHardwareConfig,
  TransportHardwareConfig,
} from '../MachineHardwareConfig';
import { resolveFostexX15RecordingRouting } from './FostexX15Routing';

/**
 * Formato físico de cassette del Fostex X-15 Multitracker (1983):
 * Compact Cassette de 4 pistas unidireccional a velocidad estándar 1⅞ ips (4,75 / 4,7625 cm/s).
 * C-60 = 30 minutos (85,725 m), C-90 = 45 minutos (128,5875 m).
 */
export const FOSTEX_X15_CASSETTE_FORMAT: CassetteFormatSpec = {
  formatId: 'compact-cassette-4track-1875',
  mediumFamily: 'compact-cassette',
  tapeWidthMm: 3.81,
  trackCount: 4,
  unidirectional: true,
  nominalSpeedMetersPerSec: 0.047625, // 1-7/8 ips = 4.7625 cm/s (VERIFIED manual Fostex X-15)
  tapeThicknessMeters: 0.000015, // APPROXIMATION: ~15 µm cinta Type II CrO2
  hubRadiusMeters: 0.011, // APPROXIMATION: radio de núcleo Compact Cassette (~11 mm)
  physicalLengthMeters: {
    'C-60': 85.725,
    'C-90': 128.5875,
  },
  nominalDurationMinutes: {
    'C-60': 30,
    'C-90': 45,
  },
};

export interface FostexX15ProfileSpec {
  readonly tapeSpeed: TapeSpeedHardwareConfig;
  readonly transport: TransportHardwareConfig;
  readonly heads: HeadHardwareConfig;
  readonly tapeStage: TapeStageHardwareConfig;
  readonly bias: BiasHardwareConfig;
  readonly noiseReduction: NoiseReductionHardwareConfig;
  readonly tapeEqualizationRecordUs: CalibratedParam<string>;
  readonly tapeEqualizationPlayUs: CalibratedParam<string>;
  readonly speedTolerancePercent: CalibratedParam<number>;
  readonly crosstalkAt1kHzDb: CalibratedParam<number>;
  readonly eraseAt1kHzDb: CalibratedParam<number>;
  readonly levels: {
    readonly micNominalDbv: CalibratedParam<number>;
    readonly micMinDbv: CalibratedParam<number>;
    readonly micMaxDbv: CalibratedParam<number>;
    readonly micImpedanceOhms: CalibratedParam<number>;
    readonly lineNominalDbv: CalibratedParam<number>;
    readonly lineMaxDbv: CalibratedParam<number>;
    readonly lineImpedanceOhms: CalibratedParam<number>;
    readonly tapeOutNominalDbv: CalibratedParam<number>;
    readonly lineOutNominalDbv: CalibratedParam<number>;
  };
  readonly validationTargets: {
    readonly publishedFreqMinHz: CalibratedParam<number>;
    readonly publishedFreqMaxHz: CalibratedParam<number>;
    readonly publishedFreqToleranceDb: CalibratedParam<number>;
    readonly publishedThdPercentAt1kHz0Vu: CalibratedParam<number>;
    readonly publishedSnrWeightedDb: CalibratedParam<number>;
    readonly publishedSnrUnweightedDb: CalibratedParam<number>;
  };
}

/**
 * Especificaciones documentadas del **Fostex X-15 Multitracker (1983)**.
 * Fuentes primarias: Manual de usuario Fostex X-15, Manual de servicio Fostex X-15
 * (placa MIC AMPLIFIER NJM4559DF + 2SC2240BL/2SA1015GR/2SC1815GR, Sanyo LA2730 Dolby B)
 * y documentación técnica de época (1983).
 */
export const FOSTEX_X15_CONFIG: FostexX15ProfileSpec = {
  tapeSpeed: {
    nominalSpeedIps: 1.875,
    nominalSpeedCmPerSec: 4.7625,
    nominalSpeedMetersPerSec: 0.047625,
  },
  transport: {
    nominalSpeedIps: param(
      1.875,
      'VERIFIED',
      'Manual Fostex X-15 (1983): velocidad estándar 1⅞ ips (4,75 cm/s nominal; 4,7625 cm/s exacto)'
    ),
    nominalSpeedCmPerSec: param(
      4.7625,
      'VERIFIED',
      'Fostex X-15: 1⅞ ips = 4,7625 cm/s exacto (impreso redondeado como 4,75 cm/s, tolerancia ±1 %)'
    ),
    pitchRangeFraction: param(
      0.15,
      'VERIFIED',
      'Manual Fostex X-15: control de Pitch ±15 % sobre la velocidad nominal de 1⅞ ips'
    ),
    motorCount: param(
      1,
      'VERIFIED',
      'Manual de servicio Fostex X-15: un solo motor DC con gobernador'
    ),
    wowFlutterPeakDinPercent: param(
      0.10,
      'VERIFIED',
      'Manual Fostex X-15: ±0,10 % pico ponderado IEC/ANSI'
    ),
    wowFlutterRmsJisPercent: param(
      0.065,
      'APPROXIMATION',
      'Equivalente WRMS aproximado a partir de especificación ±0,10 % pico IEC/ANSI'
    ),
    standardSpeed1875Ips: param(
      1.875,
      'VERIFIED',
      'El Fostex X-15 opera exclusivamente a velocidad estándar 1⅞ ips (no 3¾ ips)'
    ),
    capstanRampSeconds: param(
      0.16,
      'APPROXIMATION',
      'Inercia y rampa de estabilización de motor DC único con gobernador'
    ),
    shuttleMaxSpeedMultiplier: param(
      16.0,
      'APPROXIMATION',
      'Velocidad mecánica aproximada de bobinado FF/REW en mecanismo portátil'
    ),
    shuttleAccelMetersPerSec2: param(
      1.8,
      'APPROXIMATION',
      'Aceleración del mecanismo de bobinado FF/REW'
    ),
    headActuationSeconds: param(
      0.09,
      'APPROXIMATION',
      'Acoplamiento mecánico directo mediante teclas tipo piano (Play/Rec/Pause)'
    ),
  },
  heads: {
    recPlayMaterial: param(
      '4-Track Permalloy REC/PLAY',
      'VERIFIED',
      'Manual Fostex X-15: cabezal combinado de grabación/reproducción de 4 pistas de permalloy'
    ),
    eraseMaterial: param(
      '4-Track Ferrite Erase',
      'VERIFIED',
      'Manual Fostex X-15: cabezal de borrado de 4 pistas de ferrita'
    ),
    tapeEqMicroseconds: param(
      70,
      'VERIFIED',
      'Manual de servicio Fostex X-15: cinta IEC Type II CrO2 con constante de cinta 3180/70 µs (independiente del EQ 100 Hz / 10 kHz)'
    ),
    effectiveGapMeters: param(
      null,
      'PENDING',
      'Entrehierro físico exacto del cabezal permalloy no publicado en especificaciones'
    ),
    prototypeGapMeters: param(
      1.45e-6,
      'APPROXIMATION',
      'Entrehierro efectivo calibrado (~1,45 µm) para cumplir respuesta 40 Hz–12,5 kHz ±3 dB a 1⅞ ips con pérdida de Wallace real'
    ),
    eraseToRecGapMeters: param(
      0.0085,
      'APPROXIMATION',
      'Separación física aproximada entre cabezal de borrado de ferrita y cabezal R/P permalloy'
    ),
    crosstalkFloorDb: param(
      -40,
      'VERIFIED',
      'Manual Fostex X-15: diafonía especificada 40 dB a 1 kHz'
    ),
    headBumpFreqHz: param(
      52,
      'APPROXIMATION',
      'Contorno LF de cabezal permalloy a 1⅞ ips (4,76 cm/s)'
    ),
    headBumpGainDb: param(
      0.9,
      'APPROXIMATION',
      'Realce head-bump moderado'
    ),
    nominalAzimuthLossDb: param(
      0.35,
      'APPROXIMATION',
      'Pérdida nominal de azimut a 1⅞ ips'
    ),
    azimuthSensitivityScale: param(
      1.15,
      'APPROXIMATION',
      'Sensibilidad de azimut ligeramente superior a 1⅞ ips frente a 3¾ ips'
    ),
  },
  tapeStage: {
    hfSplitterHz: param(
      2800,
      'APPROXIMATION',
      'Divisor MOL/SOL calibrado para cinta CrO2 a 1⅞ ips'
    ),
    playbackEqCornerHz: param(
      2274,
      'VERIFIED',
      'Constante IEC Type II 70 µs = 2274 Hz (red de cinta 3180/70 µs)'
    ),
    playbackEqShelfDb: param(
      -1.4,
      'APPROXIMATION',
      'Compensación de cinta para 1⅞ ips (respuesta conjunta 40 Hz–12,5 kHz ±3 dB @ -10 VU)'
    ),
    solDriveScale: param(
      1.62,
      'APPROXIMATION',
      'Mayor compresión de alta frecuencia (SOL) inherente a la velocidad 1⅞ ips frente a 3¾ ips'
    ),
    noiseScale: param(
      1.12,
      'APPROXIMATION',
      'Piso de ruido calibrado hacia especificación SNR 50 dB sin ponderar / 60 dB ponderado'
    ),
    hysteresisMemory: param(
      0.12,
      'APPROXIMATION',
      'Memoria de histéresis magnética aproximada en óxido CrO2'
    ),
    imModulationDepth: param(
      0.06,
      'APPROXIMATION',
      'Modulación HF por flujo LF a 1⅞ ips'
    ),
  },
  bias: {
    oscillatorFrequencyHz: param(
      null,
      'PENDING',
      'Frecuencia exacta del oscilador de borrado/bias pendiente de verificación en esquemático completo'
    ),
    recommendedTapeType: param(
      'IEC Type II High Bias CrO2 (70 µs / 3180+70 µs, sin selector de cinta)',
      'VERIFIED',
      'Manual Fostex X-15: calibrado exclusivamente para cassette de cromo / alta polarización Type II'
    ),
  },
  noiseReduction: {
    system: 'dolby-b',
    type: param(
      'Dolby B (Sanyo LA2730)',
      'VERIFIED',
      'Manual Fostex X-15 / esquema: reducción de ruido Dolby B basada en integrado Sanyo LA2730'
    ),
    enabledByDefault: true,
    switchable: true,
    encoderCount: param(
      2,
      'VERIFIED',
      '2 canales de codificación compartidos según selección REC TRACK A (1/3) y B (2/4)'
    ),
    decoderCount: param(
      4,
      'APPROXIMATION',
      'Decodificación Dolby B independiente por pista en reproducción de 4 pistas'
    ),
    measuredCurveCalibration: FOSTEX_X15_DOLBY_B_CONFIG.measured144Curve,
  },
  tapeEqualizationRecordUs: param(
    '3180 / 70 µs (ecualización interna de cinta)',
    'VERIFIED',
    'Manual de servicio Fostex X-15: red de ecualización de cinta 3180/70 µs'
  ),
  tapeEqualizationPlayUs: param(
    '3180 / 70 µs (ecualización interna de reproducción)',
    'VERIFIED',
    'Manual de servicio Fostex X-15: red de ecualización de cinta 3180/70 µs'
  ),
  speedTolerancePercent: param(1.0, 'VERIFIED', 'Tolerancia de velocidad nominal documentada: ±1 %'),
  crosstalkAt1kHzDb: param(40, 'VERIFIED', 'Diafonía documentada: 40 dB a 1 kHz'),
  eraseAt1kHzDb: param(70, 'VERIFIED', 'Supresión de borrado documentada: 70 dB a 1 kHz'),
  levels: {
    micNominalDbv: param(-50, 'VERIFIED', 'Entrada MIC nominal: -50 dBV'),
    micMinDbv: param(-60, 'VERIFIED', 'Entrada MIC sensibilidad mínima: -60 dBV'),
    micMaxDbv: param(-20, 'VERIFIED', 'Entrada MIC nivel máximo: -20 dBV'),
    micImpedanceOhms: param(50000, 'VERIFIED', 'Impedancia entrada MIC: 50 kΩ'),
    lineNominalDbv: param(-20, 'VERIFIED', 'Entrada LINE nominal: -20 dBV'),
    lineMaxDbv: param(20, 'VERIFIED', 'Entrada LINE nivel máximo: +20 dBV'),
    lineImpedanceOhms: param(20000, 'VERIFIED', 'Impedancia entrada LINE: 20 kΩ'),
    tapeOutNominalDbv: param(-10, 'APPROXIMATION', 'Salidas TAPE OUT 1–4 tomadas antes de MONMIX'),
    lineOutNominalDbv: param(-10, 'APPROXIMATION', 'Salidas estéreo LINE OUT L/R'),
  },
  validationTargets: {
    publishedFreqMinHz: param(40, 'VERIFIED', 'Fostex X-15: respuesta mínima publicada 40 Hz'),
    publishedFreqMaxHz: param(12500, 'VERIFIED', 'Fostex X-15: respuesta máxima publicada 12,5 kHz (±3 dB @ -10 VU)'),
    publishedFreqToleranceDb: param(3, 'VERIFIED', 'Tolerancia ±3 dB a -10 VU'),
    publishedThdPercentAt1kHz0Vu: param(1.5, 'VERIFIED', 'Distorsión armónica total documentada: 1,5 % @ 1 kHz, 0 VU'),
    publishedSnrWeightedDb: param(60, 'VERIFIED', 'Relación señal/ruido ponderada con Dolby B: 60 dB'),
    publishedSnrUnweightedDb: param(50, 'VERIFIED', 'Relación señal/ruido sin ponderar: 50 dB'),
  },
};

export const FOSTEX_X15_MACHINE_BUSES: readonly MachineBusDescriptor[] = [
  {
    id: 'machine-bus-l',
    label: 'REMIX BUS A (L) · MONMIX → Canal A / LINE OUT L',
    channelFormat: 'mono',
    recordAssignableTracks: [1, 3],
    physicalHardwareBus: true,
  },
  {
    id: 'machine-bus-r',
    label: 'REMIX BUS B (R) · MONMIX → Canal B / LINE OUT R',
    channelFormat: 'mono',
    recordAssignableTracks: [2, 4],
    physicalHardwareBus: true,
  },
  {
    id: 'machine-bus-1',
    label: 'TAPE OUT 1 (Pre-MONMIX)',
    channelFormat: 'mono',
    recordAssignableTracks: [],
    physicalHardwareBus: true,
  },
  {
    id: 'machine-bus-2',
    label: 'TAPE OUT 2 (Pre-MONMIX)',
    channelFormat: 'mono',
    recordAssignableTracks: [],
    physicalHardwareBus: true,
  },
  {
    id: 'machine-bus-3',
    label: 'TAPE OUT 3 (Pre-MONMIX)',
    channelFormat: 'mono',
    recordAssignableTracks: [],
    physicalHardwareBus: true,
  },
  {
    id: 'machine-bus-4',
    label: 'TAPE OUT 4 (Pre-MONMIX)',
    channelFormat: 'mono',
    recordAssignableTracks: [],
    physicalHardwareBus: true,
  },
];

export function buildFostexX15InsertionPoints(): readonly MachineInsertionPointDescriptor[] {
  const points: MachineInsertionPointDescriptor[] = [];

  for (let ch = 1; ch <= 2; ch++) {
    const chLetter = ch === 1 ? 'A' : 'B';
    points.push(
      {
        id: `ch-${ch}:pre-preamp`,
        location: 'pre-preamp',
        scope: 'channel',
        scopeIndex: ch,
        label: `CH ${chLetter} · Pre-Entrada MIC/LINE (Extensión virtual C.A.S.E.)`,
        signalPositionDescription:
          'Antes de la placa MIC/LINE NJM4559DF (sin jack físico de inserción en el X-15)',
        channelFormat: 'mono',
        availableInSignalPath: true,
        physicalHardwareJack: false,
        virtualExternal: true,
      },
      {
        id: `ch-${ch}:post-preamp`,
        location: 'post-preamp',
        scope: 'channel',
        scopeIndex: ch,
        label: `CH ${chLetter} · Post-PRE (Extensión virtual C.A.S.E.)`,
        signalPositionDescription:
          'Después de etapa MIC/LINE y antes de ecualizador 100 Hz / 10 kHz (virtual)',
        channelFormat: 'mono',
        availableInSignalPath: true,
        physicalHardwareJack: false,
        virtualExternal: true,
      },
      {
        id: `ch-${ch}:pre-eq`,
        location: 'pre-eq',
        scope: 'channel',
        scopeIndex: ch,
        label: `CH ${chLetter} · Pre-EQ (Extensión virtual C.A.S.E.)`,
        signalPositionDescription: 'Antes de BASS 100 Hz / TREBLE 10 kHz (virtual)',
        channelFormat: 'mono',
        availableInSignalPath: true,
        physicalHardwareJack: false,
        virtualExternal: true,
      },
      {
        id: `ch-${ch}:post-eq`,
        location: 'post-eq',
        scope: 'channel',
        scopeIndex: ch,
        label: `CH ${chLetter} · Post-EQ (Extensión virtual C.A.S.E.)`,
        signalPositionDescription: 'Tras BASS 100 Hz / TREBLE 10 kHz (virtual)',
        channelFormat: 'mono',
        availableInSignalPath: true,
        physicalHardwareJack: false,
        virtualExternal: true,
      },
      {
        id: `ch-${ch}:pre-fader`,
        location: 'pre-fader',
        scope: 'channel',
        scopeIndex: ch,
        label: `CH ${chLetter} · Pre-Fader (Extensión virtual C.A.S.E.)`,
        signalPositionDescription: 'Antes del fader vertical del canal (virtual)',
        channelFormat: 'mono',
        availableInSignalPath: true,
        physicalHardwareJack: false,
        virtualExternal: true,
      },
      {
        id: `ch-${ch}:post-fader`,
        location: 'post-fader',
        scope: 'channel',
        scopeIndex: ch,
        label: `CH ${chLetter} · Post-Fader hacia REC TRACK ${ch === 1 ? '1/3' : '2/4'} (Virtual)`,
        signalPositionDescription:
          'Después del fader de canal hacia selector REC TRACK y salida estéreo (virtual)',
        channelFormat: 'mono',
        availableInSignalPath: true,
        physicalHardwareJack: false,
        virtualExternal: true,
      }
    );
  }

  for (let trk = 1; trk <= 4; trk++) {
    points.push({
      id: `tape-${trk}:tape-playback`,
      location: 'tape-playback',
      scope: 'tape-track',
      scopeIndex: trk,
      label: `PISTA ${trk} · TAPE OUT (Pre-MONMIX)`,
      signalPositionDescription:
        'Salida TAPE OUT física tomada después del decodificador Dolby B y antes de MONMIX GAIN/PAN',
      channelFormat: 'mono',
      availableInSignalPath: true,
      physicalHardwareJack: true,
      virtualExternal: false,
    });
  }

  points.push({
    id: 'master:master-bus',
    location: 'master-bus',
    scope: 'master',
    label: 'LINE OUT L/R · Salida Estéreo 4×2',
    signalPositionDescription: 'Salida estéreo física LINE OUT L/R del Fostex X-15',
    channelFormat: 'stereo',
    availableInSignalPath: true,
    physicalHardwareJack: true,
    virtualExternal: true,
  });

  return points;
}

export const FOSTEX_X15_CAPABILITIES: MachineCapabilityProfile = {
  machineId: 'fostex-x15',
  displayName: 'Fostex X-15 Multitracker (1983)',
  releaseYear: 1983,
  channelCount: 2,
  trackCount: 4,
  signalArchitecture: {
    mixerChannels: 2,
    recorderTracks: 4,
    playbackChannels: 4,
    masterOutputs: 2,
    auxSends: 0,
    auxReturns: 0,
    architectureSummary:
      '2 canales de entrada/mezcla (A/B) con sección MONMIX 4×2 sobre 4 pistas físicas de grabación/reproducción a 1⅞ ips y salida estéreo LINE OUT L/R.',
  },
  supportedCassetteFormats: ['compact-cassette-4track-1875'],
  maxSimultaneousRecordings: {
    sync: 2,
    'four-channel': 2,
  },
  machineBuses: FOSTEX_X15_MACHINE_BUSES,
  insertionPoints: buildFostexX15InsertionPoints(),
};

export const FOSTEX_X15_HARDWARE_CONFIG: PortastudioHardwareConfig = {
  identity: {
    machineId: 'fostex-x15',
    displayName: FOSTEX_X15_CAPABILITIES.displayName,
    shortName: 'Fostex X-15',
    manufacturer: 'Fostex',
    releaseYear: 1983,
    implementationStatus: 'full-dsp',
  },
  tapeSpeed: FOSTEX_X15_CONFIG.tapeSpeed,
  cassette: {
    supportedFormats: ['compact-cassette-4track-1875'],
    defaultFormatSpec: FOSTEX_X15_CASSETTE_FORMAT,
    supportedLengths: ['C-60', 'C-90'],
    defaultLengthCode: 'C-60',
    recommendedFormulations: ['tdk-sa', 'maxell-udxl-ii'],
  },
  transport: FOSTEX_X15_CONFIG.transport,
  heads: FOSTEX_X15_CONFIG.heads,
  tapeStage: FOSTEX_X15_CONFIG.tapeStage,
  bias: FOSTEX_X15_CONFIG.bias,
  preamp: FOSTEX_X15_PREAMP_HARDWARE_CONFIG,
  equalizer: FOSTEX_X15_EQUALIZER_HARDWARE_CONFIG,
  noiseReduction: FOSTEX_X15_CONFIG.noiseReduction,
  busesAndInserts: {
    auxFormat: 'stereo',
    machineBuses: FOSTEX_X15_MACHINE_BUSES,
    insertionPoints: FOSTEX_X15_CAPABILITIES.insertionPoints,
  },
  recording: {
    supportedModes: ['sync'],
    defaultMode: 'sync',
    maxSimultaneousRecordings: FOSTEX_X15_CAPABILITIES.maxSimultaneousRecordings,
    maxBouncesPerSession: 4,
    requireFourChannelPreErase: false,
    resolveRouting: resolveFostexX15RecordingRouting,
  },
  controls: {
    hasPitchControl: true,
    hasZeroReturn: false,
    hasDirectAccessJacks: false,
    hasDedicatedTapeCueMixer: true,
    trackAssignButtonCount: 2,
    hasDbxSwitch: false,
    hasFourChannelRecMode: false,
    counterDigits: 3,
    hasMonmixBus: true,
    meterType: 'led-bar',
    channelCount: 2,
    trackCount: 4,
  },
  signalArchitecture: FOSTEX_X15_CAPABILITIES.signalArchitecture,
  capabilities: FOSTEX_X15_CAPABILITIES,
  validationTargets: {
    publishedFreqMinHz: FOSTEX_X15_CONFIG.validationTargets.publishedFreqMinHz,
    publishedFreqMaxHz: FOSTEX_X15_CONFIG.validationTargets.publishedFreqMaxHz,
    publishedFreqToleranceDb: FOSTEX_X15_CONFIG.validationTargets.publishedFreqToleranceDb,
    publishedThdPercentAt315Hz0Vu: FOSTEX_X15_CONFIG.validationTargets.publishedThdPercentAt1kHz0Vu,
    publishedSnrDb: FOSTEX_X15_CONFIG.validationTargets.publishedSnrWeightedDb,
    publishedSnrDbxIhfADb: param(null, 'NOT_APPLICABLE', 'El Fostex X-15 utiliza Dolby B (LA2730), no DBX'),
  },
};

export class FostexX15Machine implements Machine {
  public readonly capabilities = FOSTEX_X15_CAPABILITIES;
  public readonly config = FOSTEX_X15_CONFIG;
  public readonly hardwareConfig = FOSTEX_X15_HARDWARE_CONFIG;

  public getMaxSimultaneousRecordings(mode: RecordingMode, availablePhysicalInputs: number): number {
    const machineCap = this.capabilities.maxSimultaneousRecordings[mode] ?? 2;
    return Math.max(0, Math.min(machineCap, Math.floor(availablePhysicalInputs)));
  }
}
