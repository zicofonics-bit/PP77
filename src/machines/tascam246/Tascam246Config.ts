import { TASCAM_244_CASSETTE_FORMAT } from '../../cassette/CassetteFormat';
import {
  CalibratedParam,
  Machine,
  MachineBusDescriptor,
  MachineCapabilityProfile,
  MachineInsertionPointDescriptor,
  param,
  RecordingMode,
} from '../Machine';
import type { PortastudioHardwareConfig } from '../MachineHardwareConfig';
import { resolveTascam246RecordingRouting } from './Tascam246Routing';

export interface Tascam246ProfileConfig {
  readonly transport: {
    readonly nominalSpeedIps: CalibratedParam<number>;
    readonly nominalSpeedCmPerSec: CalibratedParam<number>;
    readonly pitchRangeFraction: CalibratedParam<number>;
    readonly motorCount: CalibratedParam<number>;
    readonly wowFlutterPeakDinPercent: CalibratedParam<number>;
    readonly wowFlutterRmsJisPercent: CalibratedParam<number>;
    readonly standardSpeed1875Ips: CalibratedParam<number>;
    readonly capstanRampSeconds: CalibratedParam<number>;
    readonly shuttleMaxSpeedMultiplier: CalibratedParam<number>;
    readonly shuttleAccelMetersPerSec2: CalibratedParam<number>;
    readonly headActuationSeconds: CalibratedParam<number>;
  };
  readonly heads: {
    readonly recPlayMaterial: CalibratedParam<string>;
    readonly eraseMaterial: CalibratedParam<string>;
    readonly tapeEqMicroseconds: CalibratedParam<number>;
    readonly effectiveGapMeters: CalibratedParam<number>;
    readonly eraseToRecGapMeters: CalibratedParam<number>;
    readonly crosstalkFloorDb: CalibratedParam<number>;
    readonly headBumpFreqHz: CalibratedParam<number>;
    readonly headBumpGainDb: CalibratedParam<number>;
    readonly nominalAzimuthLossDb: CalibratedParam<number>;
    readonly azimuthSensitivityScale: CalibratedParam<number>;
  };
  readonly tapeStage: {
    readonly hfSplitterHz: CalibratedParam<number>;
    readonly playbackEqCornerHz: CalibratedParam<number>;
    readonly playbackEqShelfDb: CalibratedParam<number>;
    readonly solDriveScale: CalibratedParam<number>;
    readonly noiseScale: CalibratedParam<number>;
    readonly hysteresisMemory: CalibratedParam<number>;
    readonly imModulationDepth: CalibratedParam<number>;
  };
  readonly bias: {
    readonly oscillatorFrequencyHz: CalibratedParam<number | null>;
    readonly recommendedTapeType: CalibratedParam<string>;
  };
  readonly preamp: {
    readonly topology: 'discrete-fet-njm4560';
    readonly circuitModel: 'tascam-246';
    readonly hasOverloadLed: boolean;
    readonly micNominalVolts: CalibratedParam<number>;
    readonly lineNominalVolts: CalibratedParam<number>;
    readonly maxInputVolts: CalibratedParam<number>;
    readonly trimRangeDb: CalibratedParam<number>;
    readonly overloadLedAboveNominalDb: CalibratedParam<number>;
    readonly lineBNominalVolts: CalibratedParam<number>;
    readonly lineBInputImpedanceOhms: CalibratedParam<number>;
    readonly harmonicColor: CalibratedParam<number>;
    readonly electronicNoiseInternal: CalibratedParam<number>;
    readonly inputReferredNoiseInternal: CalibratedParam<number>;
  };
  readonly equalizer: {
    readonly circuitModel: 'tascam-246';
    readonly lowMidMinHz: CalibratedParam<number>;
    readonly lowMidMaxHz: CalibratedParam<number>;
    readonly midHighMinHz: CalibratedParam<number>;
    readonly midHighMaxHz: CalibratedParam<number>;
    readonly gainRangeDb: CalibratedParam<number>;
    readonly defaultQ: CalibratedParam<number>;
  };
  readonly dbx: {
    readonly type: CalibratedParam<string>;
    readonly encoderCount: CalibratedParam<number>;
    readonly decoderCount: CalibratedParam<number>;
    readonly measuredCurveCalibration: CalibratedParam<null>;
  };
  readonly validationTargets: {
    readonly publishedFreqMinHz: CalibratedParam<number>;
    readonly publishedFreqMaxHz: CalibratedParam<number>;
    readonly publishedFreqToleranceDb: CalibratedParam<number>;
    readonly publishedThdPercentAt315Hz0Vu: CalibratedParam<number>;
    readonly publishedSnrDb: CalibratedParam<number>;
    readonly publishedSnrDbxIhfADb: CalibratedParam<number>;
  };
}

/**
 * Hardware profile for the TASCAM 246 Portastudio (1985).
 * Verified facts from User/Service Manuals are marked VERIFIED;
 * internal component values or approximations are explicitly labeled APPROXIMATION / PENDING.
 */
export const TASCAM_246_CONFIG: Tascam246ProfileConfig = {
  transport: {
    nominalSpeedIps: param(3.75, 'VERIFIED', 'Manual TASCAM 246: Velocidad alta 3¾ ips (9,5 cm/s)'),
    nominalSpeedCmPerSec: param(9.525, 'VERIFIED', 'Manual TASCAM 246: 9,5 cm/s (conmutable a 1⅞ ips / 4,8 cm/s)'),
    pitchRangeFraction: param(0.12, 'VERIFIED', 'Manual TASCAM 246: Control de Pitch ±12 % con interruptor ON/OFF'),
    motorCount: param(
      3,
      'VERIFIED',
      'Manual TASCAM 246: 3 motores (Capstan servo DC, Carretes DC, Motor auxiliar/cabezales DC)'
    ),
    wowFlutterPeakDinPercent: param(
      0.06,
      'VERIFIED',
      'Manual TASCAM 246: Fluttuación ≤ 0,06 % (3¾ ips)'
    ),
    wowFlutterRmsJisPercent: param(
      0.04,
      'APPROXIMATION',
      'Estimación WRMS JIS equivalente a 3¾ ips (manual publica ≤ 0,06 %)'
    ),
    standardSpeed1875Ips: param(
      1.875,
      'VERIFIED',
      'Manual TASCAM 246: Selector mecánico de doble velocidad 1⅞ ips (4,8 cm/s) y 3¾ ips (9,5 cm/s)'
    ),
    capstanRampSeconds: param(0.16, 'APPROXIMATION', 'Rampa servo de capstan DC'),
    shuttleMaxSpeedMultiplier: param(14, 'APPROXIMATION', 'Velocidad máxima de bobinado rápido FF/REW / SEARCH'),
    shuttleAccelMetersPerSec2: param(2.6, 'APPROXIMATION', 'Aceleración del motor DC de carretes'),
    headActuationSeconds: param(0.13, 'APPROXIMATION', 'Actuación del puente de cabezales por motor DC auxiliar'),
  },
  heads: {
    recPlayMaterial: param('Hard Permalloy Laminated 4-ch', 'VERIFIED', 'Manual TASCAM 246: Cabezal combinado R/P Hard Permalloy de núcleo laminado 4 canales'),
    eraseMaterial: param('Ferrite 4-ch', 'VERIFIED', 'Manual TASCAM 246: Cabezal de borrado Ferrite 4 pistas'),
    tapeEqMicroseconds: param(70, 'VERIFIED', 'Manual TASCAM 246: Cinta High Bias Type II CrO2 (70 μs)'),
    effectiveGapMeters: param(
      0.00000235,
      'APPROXIMATION',
      'Gap efectivo calibrado del cabezal Hard Permalloy laminado (2,35 µm vs 3,2 µm en 244 -> corte Wallace -3 dB ≈ 18,0 kHz a 3¾ ips)'
    ),
    eraseToRecGapMeters: param(
      0.012,
      'APPROXIMATION',
      'Separación física estimada entre cabezal de borrado Ferrite y cabezal R/P Hard Permalloy'
    ),
    crosstalkFloorDb: param(
      78,
      'APPROXIMATION',
      'Mayor aislamiento entre pistas adyacentes (~78 dB vs ~73 dB en 244) por apantallamiento laminado Hard Permalloy'
    ),
    headBumpFreqHz: param(
      74,
      'APPROXIMATION',
      'Frecuencia de contorno de graves del bloque laminado Hard Permalloy 246'
    ),
    headBumpGainDb: param(
      0.55,
      'APPROXIMATION',
      'Menor ondulación head-bump (+0,55 dB vs +1,1 dB en 244) gracias al núcleo laminado de baja reluctancia'
    ),
    nominalAzimuthLossDb: param(
      0,
      'APPROXIMATION',
      'Alineación de fábrica precisa Hard Permalloy 246 (0 dB de error de azimut nominal)'
    ),
    azimuthSensitivityScale: param(
      0.65,
      'APPROXIMATION',
      'Mayor estabilidad mecánica de guiado/azimut del puente de cabezales 246 (35% menor pérdida HF ante desviación de azimut)'
    ),
  },
  tapeStage: {
    hfSplitterHz: param(
      3800,
      'APPROXIMATION',
      'Punto de cruce LP/HP de saturación SOL extendido en cinta Type II a 3¾ ips para CATSAM 246'
    ),
    playbackEqCornerHz: param(
      2274,
      'VERIFIED',
      'Constante de tiempo estándar 70 μs Type II (1 / (2π × 70 μs) ≈ 2274 Hz)'
    ),
    playbackEqShelfDb: param(
      -0.5,
      'APPROXIMATION',
      'Contorno HF extendido hacia 18 kHz a 3¾ ips respecto al 244 (-1,5 dB), escalado dinámicamente al pasar a 1⅞ ips'
    ),
    solDriveScale: param(
      1.22,
      'APPROXIMATION',
      'Menor compresión SOL en agudos gracias a la eficiencia HF del cabezal Hard Permalloy y etapa revisada 246'
    ),
    noiseScale: param(
      0.92,
      'APPROXIMATION',
      'Escala base de ruido magnético crudo antes de decodificación dbx Type II'
    ),
    hysteresisMemory: param(0, 'APPROXIMATION', 'Histéresis remanente estándar'),
    imModulationDepth: param(0, 'APPROXIMATION', 'Intermodulación flujo-grave nominal'),
  },
  bias: {
    oscillatorFrequencyHz: param(
      null,
      'PENDING',
      'Frecuencia exacta del oscilador de bias/borrado del TASCAM 246 pendiente de verificación de plano'
    ),
    recommendedTapeType: param('High Bias Type II (CrO2, 70 μs)', 'VERIFIED', 'Manual TASCAM 246'),
  },
  preamp: {
    topology: 'discrete-fet-njm4560',
    circuitModel: 'tascam-246',
    hasOverloadLed: true,
    micNominalVolts: param(0.001, 'VERIFIED', 'Manual TASCAM 246: MIC nominal -60 dBV (1 mV)'),
    lineNominalVolts: param(0.3, 'VERIFIED', 'Manual TASCAM 246: LINE nominal -10 dBV (0,3 V)'),
    maxInputVolts: param(5.6, 'VERIFIED', 'Manual TASCAM 246: Máx. LINE / LINE B +15 dBV (5,6 V RMS)'),
    trimRangeDb: param(50, 'VERIFIED', 'Manual TASCAM 246: Rango TRIM 50 dB (MIC -60 a LINE -10 dBV)'),
    overloadLedAboveNominalDb: param(
      22,
      'APPROXIMATION',
      'Umbral de indicador OVERLOAD por canal antes del recorte de etapa (+22 dB ref. nominal)'
    ),
    lineBNominalVolts: param(0.3, 'VERIFIED', 'Manual TASCAM 246: LINE B (Ch 5–6) nominal -10 dBV (0,3 V), máx +15 dBV'),
    lineBInputImpedanceOhms: param(28000, 'VERIFIED', 'Manual TASCAM 246: Impedancia LINE B = 28 kΩ (MIC/LINE Z_in = 100 kΩ)'),
    harmonicColor: param(
      0.011,
      'APPROXIMATION',
      'Asimetría de etapa discreta FET + NJM4560D (pendiente medición directa de componentes PCB)'
    ),
    electronicNoiseInternal: param(
      0.0000105,
      'APPROXIMATION',
      'Piso de ruido electrónico estimado de la etapa NJM4560D en rango de mezclador'
    ),
    inputReferredNoiseInternal: param(
      0.000000108,
      'APPROXIMATION',
      'Ruido referido a entrada de etapa FET + NJM4560D estimado desde especificación global del 246'
    ),
  },
  equalizer: {
    circuitModel: 'tascam-246',
    lowMidMinHz: param(62, 'VERIFIED', 'Manual TASCAM 246: Banda LOW/MID 62 Hz – 1,5 kHz'),
    lowMidMaxHz: param(1500, 'VERIFIED', 'Manual TASCAM 246: Banda LOW/MID 62 Hz – 1,5 kHz'),
    midHighMinHz: param(1000, 'VERIFIED', 'Manual TASCAM 246: Banda MID/HIGH 1 kHz – 8 kHz'),
    midHighMaxHz: param(8000, 'VERIFIED', 'Manual TASCAM 246: Banda MID/HIGH 1 kHz – 8 kHz'),
    gainRangeDb: param(12, 'VERIFIED', 'Manual TASCAM 246: Margen de ganancia EQ ±12 dB (operacional NJM4560DX)'),
    defaultQ: param(0.64, 'APPROXIMATION', 'Q proporcional de red paramétrica NJM4560DX calibrada para ±12 dB'),
  },
  dbx: {
    type: param('DBX Type II (conmutación trasera 1-2 / 3-4 / Sync T4)', 'VERIFIED', 'Manual TASCAM 246: Sistema dbx II con bypass trasero por pares y bypass Sync en Pista 4'),
    encoderCount: param(4, 'VERIFIED', 'Manual TASCAM 246: 4 encoders dbx Type II'),
    decoderCount: param(4, 'VERIFIED', 'Manual TASCAM 246: 4 decoders dbx Type II'),
    measuredCurveCalibration: param(
      null,
      'PENDING',
      'Parámetros de curva exacta del circuito dbx II del 246 pendientes de medición'
    ),
  },
  validationTargets: {
    publishedFreqMinHz: param(40, 'VERIFIED', 'Manual TASCAM 246: 40 Hz – 14 kHz ±3 dB típica en cinta (20 Hz – 18 kHz general)'),
    publishedFreqMaxHz: param(18000, 'VERIFIED', 'Manual TASCAM 246: Extensión operativa hasta 18 kHz a 3¾ ips (40 Hz – 14 kHz ±3 dB ref. CrO2)'),
    publishedFreqToleranceDb: param(3, 'VERIFIED', 'Manual TASCAM 246: ±3 dB'),
    publishedThdPercentAt315Hz0Vu: param(1.0, 'VERIFIED', 'Manual TASCAM 246: ~1,0 % THD general'),
    publishedSnrDb: param(58, 'APPROXIMATION', 'Relación señal/ruido aproximada con dbx desactivado'),
    publishedSnrDbxIhfADb: param(95, 'VERIFIED', 'Manual TASCAM 246: Hasta 95 dB IHF-A con dbx II activo'),
  },
};

export const TASCAM_246_MACHINE_BUSES: readonly MachineBusDescriptor[] = [
  {
    id: 'machine-bus-l',
    label: 'PGM ODD BUS (Pistas 1 / 3)',
    channelFormat: 'mono',
    recordAssignableTracks: [1, 3],
    physicalHardwareBus: true,
  },
  {
    id: 'machine-bus-r',
    label: 'PGM EVEN BUS (Pistas 2 / 4)',
    channelFormat: 'mono',
    recordAssignableTracks: [2, 4],
    physicalHardwareBus: true,
  },
  {
    id: 'machine-aux-bus',
    label: 'EFF 1 / AUX 1 ESTÉREO',
    channelFormat: 'stereo',
    recordAssignableTracks: [],
    physicalHardwareBus: true,
  },
  {
    id: 'machine-aux-bus-2',
    label: 'EFF 2 / AUX 2-MON',
    channelFormat: 'stereo',
    recordAssignableTracks: [],
    physicalHardwareBus: true,
  },
  {
    id: 'machine-cue-bus',
    label: 'MONITOR / CUE ESTÉREO (Pistas 1-4)',
    channelFormat: 'stereo',
    recordAssignableTracks: [],
    physicalHardwareBus: true,
  },
];

export function buildTascam246InsertionPoints(): readonly MachineInsertionPointDescriptor[] {
  const points: MachineInsertionPointDescriptor[] = [];

  for (let ch = 1; ch <= 6; ch++) {
    points.push(
      {
        id: `ch-${ch}:pre-preamp`,
        location: 'pre-preamp',
        scope: 'channel',
        scopeIndex: ch,
        label: `CH ${ch} · Pre-Preamplificador`,
        signalPositionDescription: 'Antes del módulo Input Amplifier (FET + NJM4560D)',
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
        label: `CH ${ch} · ACCESS SEND/RCV`,
        signalPositionDescription:
          ch >= 5
            ? 'Insert físico Access Send/Receive (post-Input Amp / entrada LINE B)'
            : 'Insert físico Access Send/Receive tras el preamp FET + NJM4560D',
        channelFormat: 'mono',
        availableInSignalPath: true,
        physicalHardwareJack: true,
        virtualExternal: false,
      },
      {
        id: `ch-${ch}:pre-eq`,
        location: 'pre-eq',
        scope: 'channel',
        scopeIndex: ch,
        label: `CH ${ch} · Pre-EQ (±12 dB)`,
        signalPositionDescription: 'Antes del EQ paramétrico de 2 bandas NJM4560DX (virtual)',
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
        label: `CH ${ch} · Post-EQ (±12 dB)`,
        signalPositionDescription: 'Después del EQ paramétrico de 2 bandas NJM4560DX (virtual)',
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
        label: `CH ${ch} · Pre-Fader`,
        signalPositionDescription: 'Antes del fader de canal (virtual)',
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
        label: `CH ${ch} · Post-Fader`,
        signalPositionDescription: 'Después del fader de canal y antes de PAN / asignación PGM 1-4 (virtual)',
        channelFormat: 'mono',
        availableInSignalPath: true,
        physicalHardwareJack: false,
        virtualExternal: true,
      },
      {
        id: `ch-${ch}:pre-record-bus`,
        location: 'pre-record-bus',
        scope: 'channel',
        scopeIndex: ch,
        label: `CH ${ch} · Pre-Bus PGM`,
        signalPositionDescription: 'Antes de la matriz de grabación PGM 1-4 (virtual)',
        channelFormat: 'mono',
        availableInSignalPath: true,
        physicalHardwareJack: false,
        virtualExternal: true,
      }
    );
  }

  for (let t = 1; t <= 4; t++) {
    points.push({
      id: `tape-${t}:tape-playback`,
      location: 'tape-playback',
      scope: 'tape-track',
      scopeIndex: t,
      label: `PISTA ${t} · TAPE OUT`,
      signalPositionDescription: 'Salida física TAPE OUT post-dbx II Decoder antes de canales 1-4',
      channelFormat: 'mono',
      availableInSignalPath: true,
      physicalHardwareJack: true,
      virtualExternal: false,
    });
  }

  points.push(
    {
      id: 'machine-bus-l:pre-record-bus',
      location: 'pre-record-bus',
      scope: 'machine-bus',
      scopeIndex: 1,
      label: 'PGM L / ODD · Post-Suma Analógica',
      signalPositionDescription: 'Bus impar PGM 1/3 antes de dbx II / Master (virtual)',
      channelFormat: 'mono',
      availableInSignalPath: true,
      physicalHardwareJack: false,
      virtualExternal: true,
    },
    {
      id: 'machine-bus-r:pre-record-bus',
      location: 'pre-record-bus',
      scope: 'machine-bus',
      scopeIndex: 2,
      label: 'PGM R / EVEN · Post-Suma Analógica',
      signalPositionDescription: 'Bus par PGM 2/4 antes de dbx II / Master (virtual)',
      channelFormat: 'mono',
      availableInSignalPath: true,
      physicalHardwareJack: false,
      virtualExternal: true,
    },
    {
      id: 'machine-aux-bus:aux-bus',
      location: 'aux-bus',
      scope: 'auxiliary-bus',
      label: 'AUX 1 (EFF 1) · Send/Return Hardware',
      signalPositionDescription: 'Bucle físico AUX 1 OUT → Rack/FX → RCV',
      channelFormat: 'stereo',
      availableInSignalPath: true,
      physicalHardwareJack: true,
      virtualExternal: false,
    },
    {
      id: 'master:master-bus',
      location: 'master-bus',
      scope: 'master',
      label: 'MASTER · LINE OUT L/R',
      signalPositionDescription: 'Inserción estéreo sobre bus Master / Line Out L/R',
      channelFormat: 'stereo',
      availableInSignalPath: true,
      physicalHardwareJack: true,
      virtualExternal: true,
    }
  );

  return points;
}

export const TASCAM_246_CAPABILITIES: MachineCapabilityProfile = {
  machineId: 'tascam-246',
  displayName: 'CATSAM 246 Portastudio',
  releaseYear: 1985,
  channelCount: 6,
  trackCount: 4,
  signalArchitecture: {
    mixerChannels: 6,
    recorderTracks: 4,
    playbackChannels: 4,
    masterOutputs: 2,
    auxSends: 2,
    auxReturns: 2,
    architectureSummary:
      '6 canales de mezcla simultáneos (CH 1-4 TAPE/MIC/LINE + CH 5-6 LINE B/MIC-LINE) sobre 4 pistas físicas de grabación/reproducción y 2 envíos AUX.',
  },
  supportedCassetteFormats: ['tascam-244-special-4-track', 'compact-cassette-4track-1875'],
  maxSimultaneousRecordings: {
    sync: 4,
    'four-channel': 4,
  },
  machineBuses: TASCAM_246_MACHINE_BUSES,
  insertionPoints: buildTascam246InsertionPoints(),
};

export const TASCAM_246_HARDWARE_CONFIG: PortastudioHardwareConfig = {
  identity: {
    machineId: 'tascam-246',
    displayName: TASCAM_246_CAPABILITIES.displayName,
    shortName: 'CATSAM 246',
    manufacturer: 'CATE / CATSAM',
    releaseYear: TASCAM_246_CAPABILITIES.releaseYear,
    implementationStatus: 'full-dsp',
  },
  tapeSpeed: {
    nominalSpeedIps: TASCAM_246_CONFIG.transport.nominalSpeedIps.value,
    nominalSpeedCmPerSec: TASCAM_246_CONFIG.transport.nominalSpeedCmPerSec.value,
    nominalSpeedMetersPerSec: TASCAM_244_CASSETTE_FORMAT.nominalSpeedMetersPerSec,
  },
  cassette: {
    supportedFormats: ['tascam-244-special-4-track', 'compact-cassette-4track-1875'],
    defaultFormatSpec: TASCAM_244_CASSETTE_FORMAT,
    supportedLengths: ['C-60', 'C-90'],
    defaultLengthCode: 'C-60',
    recommendedFormulations: ['tdk-sa', 'maxell-udxl-ii'],
  },
  transport: TASCAM_246_CONFIG.transport,
  heads: TASCAM_246_CONFIG.heads,
  tapeStage: TASCAM_246_CONFIG.tapeStage,
  bias: TASCAM_246_CONFIG.bias,
  preamp: TASCAM_246_CONFIG.preamp,
  equalizer: {
    topology: 'two-band-parametric',
    ...TASCAM_246_CONFIG.equalizer,
  },
  noiseReduction: {
    system: 'dbx-type-ii',
    type: TASCAM_246_CONFIG.dbx.type,
    enabledByDefault: true,
    switchable: true,
    encoderCount: TASCAM_246_CONFIG.dbx.encoderCount,
    decoderCount: TASCAM_246_CONFIG.dbx.decoderCount,
    measuredCurveCalibration: TASCAM_246_CONFIG.dbx.measuredCurveCalibration,
  },
  busesAndInserts: {
    auxFormat: 'stereo',
    machineBuses: TASCAM_246_MACHINE_BUSES,
    insertionPoints: TASCAM_246_CAPABILITIES.insertionPoints,
  },
  recording: {
    supportedModes: ['sync', 'four-channel'],
    defaultMode: 'sync',
    maxSimultaneousRecordings: TASCAM_246_CAPABILITIES.maxSimultaneousRecordings,
    maxBouncesPerSession: 3,
    requireFourChannelPreErase: true,
    resolveRouting: resolveTascam246RecordingRouting,
  },
  controls: {
    hasPitchControl: true,
    hasPitchEnableSwitch: true,
    hasDualTapeSpeed: true,
    hasZeroReturn: true,
    hasZeroReturnPlayMode: true,
    hasMemorySearch: true,
    hasRehearsalRepeat: true,
    hasDirectAccessJacks: true,
    hasDedicatedTapeCueMixer: true,
    hasLineBInputs: true,
    lineBChannelNumbers: [5, 6],
    auxSendCount: 2,
    trackAssignButtonCount: 4,
    hasDbxSwitch: true,
    hasRearDbxSwitches: true,
    hasRearTrack4DbxSyncBypass: true,
    hasFourChannelRecMode: true,
    meterType: 'vu-mechanical',
    channelCount: TASCAM_246_CAPABILITIES.channelCount,
    trackCount: TASCAM_246_CAPABILITIES.trackCount,
  },
  capabilities: TASCAM_246_CAPABILITIES,
  validationTargets: TASCAM_246_CONFIG.validationTargets,
};

export class Tascam246Machine implements Machine {
  public readonly capabilities = TASCAM_246_CAPABILITIES;
  public readonly config = TASCAM_246_CONFIG;
  public readonly hardwareConfig = TASCAM_246_HARDWARE_CONFIG;

  public getMaxSimultaneousRecordings(mode: RecordingMode, availablePhysicalInputs: number): number {
    const machineCap = this.capabilities.maxSimultaneousRecordings[mode];
    return Math.max(0, Math.min(machineCap, Math.floor(availablePhysicalInputs)));
  }
}
