import { TASCAM_244_CASSETTE_FORMAT } from '../../cassette/CassetteFormat';
import { TASCAM_244_HEAD_5600064600_PROFILE } from '../../dsp/heads/Tascam244Head5600064600';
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
import { resolveRecordingRouting } from './Tascam244Routing';

export interface Tascam244ProfileConfig {
  readonly transport: {
    readonly nominalSpeedIps: CalibratedParam<number>;
    readonly nominalSpeedCmPerSec: CalibratedParam<number>;
    readonly pitchRangeFraction: CalibratedParam<number>;
    readonly motorCount: CalibratedParam<number>;
    readonly wowFlutterPeakDinPercent: CalibratedParam<number>;
    readonly wowFlutterRmsJisPercent: CalibratedParam<number>;
    readonly standardSpeed1875Ips: CalibratedParam<null>;
    readonly capstanRampSeconds: CalibratedParam<number>;
    readonly shuttleMaxSpeedMultiplier: CalibratedParam<number>;
    readonly shuttleAccelMetersPerSec2: CalibratedParam<number>;
    readonly headActuationSeconds: CalibratedParam<number>;
  };
  readonly heads: {
    readonly partNumber: CalibratedParam<string>;
    readonly commercialReference: CalibratedParam<string>;
    readonly eraseHeadPartNumber: CalibratedParam<string>;
    readonly eraseHeadCommercialReference: CalibratedParam<string>;
    readonly recPlayMaterial: CalibratedParam<string>;
    readonly eraseMaterial: CalibratedParam<string>;
    readonly tapeEqMicroseconds: CalibratedParam<number>;
    readonly effectiveGapMeters: CalibratedParam<number | null>;
    readonly prototypeGapMeters: CalibratedParam<number>;
    readonly documentedGapLengthMeters: CalibratedParam<number | null>;
    readonly internalPoleGeometry: CalibratedParam<string | null>;
    readonly coilInductanceHenries: CalibratedParam<number | null>;
    readonly dcResistanceOhms: CalibratedParam<number | null>;
    readonly impedanceOhms: CalibratedParam<number | null>;
    readonly parasiticCapacitanceFarads: CalibratedParam<number | null>;
    readonly parasiticSelfResonanceHz: CalibratedParam<number | null>;
    readonly corePermeabilityRelative: CalibratedParam<number | null>;
    readonly coreAlloyComposition: CalibratedParam<string | null>;
    readonly coreLaminationGeometry: CalibratedParam<string | null>;
    readonly isolatedHeadLossCurve: CalibratedParam<string | null>;
    readonly isolatedHeadBump: CalibratedParam<string | null>;
    readonly eraseToRecGapMeters: CalibratedParam<number>;
    readonly crosstalkFloorDb: CalibratedParam<number>;
    readonly headBumpFreqHz: CalibratedParam<number>;
    readonly headBumpGainDb: CalibratedParam<number>;
    readonly headBumpQ: CalibratedParam<number>;
    readonly recordCoreLossCornerHz: CalibratedParam<number>;
    readonly playbackCoreLossCornerHz: CalibratedParam<number>;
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
    readonly topology: 'diff-jfet-opamp';
    readonly hasOverloadLed: boolean;
    readonly micNominalVolts: CalibratedParam<number>;
    readonly lineNominalVolts: CalibratedParam<number>;
    readonly maxInputVolts: CalibratedParam<number>;
    readonly trimRangeDb: CalibratedParam<number>;
    readonly overloadLedAboveNominalDb: CalibratedParam<number>;
    readonly harmonicColor: CalibratedParam<number>;
    readonly electronicNoiseInternal: CalibratedParam<number>;
    readonly inputReferredNoiseInternal: CalibratedParam<number>;
  };
  readonly equalizer: {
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

export const TASCAM_244_CONFIG: Tascam244ProfileConfig = {
  transport: {
    nominalSpeedIps: param(3.75, 'VERIFIED', 'Spec 3: Velocidad nominal 3¾ ips'),
    nominalSpeedCmPerSec: param(9.525, 'VERIFIED', 'Spec 3: 9,525 cm/s'),
    pitchRangeFraction: param(0.15, 'VERIFIED', 'Spec 3 & 12.2: Pitch ±15 %'),
    motorCount: param(3, 'VERIFIED', 'Spec 3: 3 motores (Capstan FG, Carretes DC, Control DC)'),
    wowFlutterPeakDinPercent: param(0.06, 'VERIFIED', 'Spec 3: 0,06 % peak DIN/IEC/ANSI'),
    wowFlutterRmsJisPercent: param(0.04, 'VERIFIED', 'Spec 3: 0,04 % RMS JIS/NAB'),
    standardSpeed1875Ips: param(null, 'NOT_APPLICABLE', 'Spec 3 & 23: 1⅞ ips corresponde al CATE 144, no al 244'),
    capstanRampSeconds: param(0.18, 'APPROXIMATION', 'Spec 12.1/12.4: rampa de arranque/frenado capstan servo'),
    shuttleMaxSpeedMultiplier: param(14, 'APPROXIMATION', 'Spec 12.3: velocidad pico de bobinado rápido FF/REW'),
    shuttleAccelMetersPerSec2: param(2.6, 'APPROXIMATION', 'Spec 12.3: aceleración/deceleración de motor DC de carretes'),
    headActuationSeconds: param(0.14, 'APPROXIMATION', 'Spec 12.4: desplazamiento mecánico del motor DC de cabezales'),
  },
  heads: {
    partNumber: TASCAM_244_HEAD_5600064600_PROFILE.partNumber,
    commercialReference: TASCAM_244_HEAD_5600064600_PROFILE.commercialReference,
    eraseHeadPartNumber: TASCAM_244_HEAD_5600064600_PROFILE.eraseHeadPartNumber,
    eraseHeadCommercialReference: TASCAM_244_HEAD_5600064600_PROFILE.eraseHeadCommercialReference,
    recPlayMaterial: TASCAM_244_HEAD_5600064600_PROFILE.recPlayCoreMaterial,
    eraseMaterial: TASCAM_244_HEAD_5600064600_PROFILE.eraseHeadMaterial,
    tapeEqMicroseconds: TASCAM_244_HEAD_5600064600_PROFILE.tapeEqMicroseconds,
    effectiveGapMeters: param(
      null,
      'PENDING',
      'Spec 11.5: Dimensión real del entrehierro del conjunto TEAC 5600064600 pendiente de medición/manual de servicio',
      'El motor usa prototypeGapMeters (3,2 µm) marcado explícitamente como APPROXIMATION en Tascam244PlaybackHeadStage.'
    ),
    prototypeGapMeters: TASCAM_244_HEAD_5600064600_PROFILE.prototypeEffectiveGapMeters,
    documentedGapLengthMeters: TASCAM_244_HEAD_5600064600_PROFILE.documentedGapLengthMeters,
    internalPoleGeometry: TASCAM_244_HEAD_5600064600_PROFILE.internalPoleGeometry,
    coilInductanceHenries: TASCAM_244_HEAD_5600064600_PROFILE.coilInductanceHenries,
    dcResistanceOhms: TASCAM_244_HEAD_5600064600_PROFILE.dcResistanceOhms,
    impedanceOhms: TASCAM_244_HEAD_5600064600_PROFILE.impedanceOhms,
    parasiticCapacitanceFarads: TASCAM_244_HEAD_5600064600_PROFILE.parasiticCapacitanceFarads,
    parasiticSelfResonanceHz: TASCAM_244_HEAD_5600064600_PROFILE.parasiticSelfResonanceHz,
    corePermeabilityRelative: TASCAM_244_HEAD_5600064600_PROFILE.corePermeabilityRelative,
    coreAlloyComposition: TASCAM_244_HEAD_5600064600_PROFILE.coreAlloyComposition,
    coreLaminationGeometry: TASCAM_244_HEAD_5600064600_PROFILE.coreLaminationGeometry,
    isolatedHeadLossCurve: TASCAM_244_HEAD_5600064600_PROFILE.isolatedHeadLossCurve,
    isolatedHeadBump: TASCAM_244_HEAD_5600064600_PROFILE.isolatedHeadBump,
    eraseToRecGapMeters: TASCAM_244_HEAD_5600064600_PROFILE.eraseToRecGapMeters,
    crosstalkFloorDb: TASCAM_244_HEAD_5600064600_PROFILE.crosstalkSpecFloorDb,
    headBumpFreqHz: TASCAM_244_HEAD_5600064600_PROFILE.headBumpFreqHz,
    headBumpGainDb: TASCAM_244_HEAD_5600064600_PROFILE.headBumpGainDb,
    headBumpQ: TASCAM_244_HEAD_5600064600_PROFILE.headBumpQ,
    recordCoreLossCornerHz: TASCAM_244_HEAD_5600064600_PROFILE.recordCoreLossCornerHz,
    playbackCoreLossCornerHz: TASCAM_244_HEAD_5600064600_PROFILE.playbackCoreLossCornerHz,
    nominalAzimuthLossDb: TASCAM_244_HEAD_5600064600_PROFILE.nominalAzimuthLossDb,
    azimuthSensitivityScale: TASCAM_244_HEAD_5600064600_PROFILE.azimuthSensitivityScale,
  },
  tapeStage: {
    hfSplitterHz: param(
      3200,
      'APPROXIMATION',
      'Punto de cruce LP/HP del modelado MOL/SOL en MagneticTapeStage (valor por defecto explicitado para CATSAM 244)'
    ),
    playbackEqCornerHz: param(
      2274,
      'VERIFIED',
      'Constante de tiempo estándar 70 μs Type II (1 / (2π × 70 μs) ≈ 2274 Hz)'
    ),
    playbackEqShelfDb: param(
      -1.5,
      'APPROXIMATION',
      'De-énfasis neto y caída de agudos de cinta en MagneticTapeStage (valor por defecto explicitado para CATSAM 244)'
    ),
    solDriveScale: param(
      1.45,
      'APPROXIMATION',
      'Escala de drive SOL respecto a MOL en MagneticTapeStage (valor por defecto explicitado para CATSAM 244)'
    ),
    noiseScale: param(
      1.0,
      'APPROXIMATION',
      'Escala de ruido magnético en MagneticTapeStage (valor por defecto explicitado para CATSAM 244)'
    ),
    hysteresisMemory: param(
      0,
      'APPROXIMATION',
      'Memoria de histéresis en MagneticTapeStage (valor por defecto explicitado para CATSAM 244)'
    ),
    imModulationDepth: param(
      0,
      'APPROXIMATION',
      'Profundidad de modulación IM flujo-grave en MagneticTapeStage (valor por defecto explicitado para CATSAM 244)'
    ),
  },
  bias: {
    oscillatorFrequencyHz: param(
      null,
      'PENDING',
      'Spec 11.4: Frecuencia exacta del oscilador de bias del 244 pendiente de confirmación'
    ),
    recommendedTapeType: param('Gamma-ferric High Bias (Type II)', 'VERIFIED', 'Spec 3'),
  },
  preamp: {
    topology: 'diff-jfet-opamp',
    hasOverloadLed: true,
    micNominalVolts: param(0.001, 'VERIFIED', 'Manual servicio TASCAM 244 Sec. 3/6: MIC nominal -60 dB (1 mV)'),
    lineNominalVolts: param(0.3, 'VERIFIED', 'Manual servicio TASCAM 244 Sec. 3/6: LINE nominal -10 dB (0,3 V)'),
    maxInputVolts: param(5.6, 'VERIFIED', 'Manual servicio TASCAM 244 Sec. 3/6: Máx. +15 dBV (5,6 V RMS)'),
    trimRangeDb: param(50, 'VERIFIED', 'Esquemático INPUT AMPL (VR01=10kΩ C, R113=30Ω) y Sec. 3: TRIM ~50 dB'),
    overloadLedAboveNominalDb: param(22, 'VERIFIED', 'Esquemático R139/R140 (100k/12k) + Sec. 6-5-2: LED Overload +22 dB sobre nominal'),
    harmonicColor: param(
      0.008,
      'APPROXIMATION',
      'Compresión cúbica sutil del par diferencial 2SK68AL + NJM072D (subconjunto de THD 0,05% global del mezclador)'
    ),
    electronicNoiseInternal: param(
      0.00001121,
      'APPROXIMATION',
      'Estimación derivada de S/N global LINE (76 dB sin ponderar ref. 0 VU RMS = 0,1/√2), no medición aislada en ACCESS SEND'
    ),
    inputReferredNoiseInternal: param(
      0.0000001206,
      'APPROXIMATION',
      'Estimación de ruido referido a entrada 2SK68AL derivada de S/N global MIC (65 dB sin ponderar @ +50 dB ref. 0 VU RMS), no medición aislada'
    ),
  },
  equalizer: {
    lowMidMinHz: param(62, 'VERIFIED', 'Manual servicio TASCAM 244 Sec. 6-5-11: Low/Mid 62 Hz – 1,5 kHz'),
    lowMidMaxHz: param(1500, 'VERIFIED', 'Manual servicio TASCAM 244 Sec. 6-5-11: Low/Mid 62 Hz – 1,5 kHz'),
    midHighMinHz: param(1000, 'VERIFIED', 'Manual servicio TASCAM 244 Sec. 6-5-10: Mid/High 1 kHz – 8 kHz'),
    midHighMaxHz: param(8000, 'VERIFIED', 'Manual servicio TASCAM 244 Sec. 6-5-10: Mid/High 1 kHz – 8 kHz'),
    gainRangeDb: param(15, 'VERIFIED', 'Manual servicio TASCAM 244 p. 6: Ganancia nominal de panel ±15 dB (±15,85/16,08 dB teóricos en puente Wien)'),
    defaultQ: param(0.64, 'VERIFIED', 'Esquemático U102 (Puentes de Wien R119..R126, C110..C113): Q proporcional a ganancia (Q_half ~0,44..0,64)'),
  },
  dbx: {
    type: param('DBX Type II', 'VERIFIED', 'Spec 3 & 10'),
    encoderCount: param(4, 'VERIFIED', 'Spec 3 & 10.1: 4 encoders'),
    decoderCount: param(4, 'VERIFIED', 'Spec 3 & 10.1: 4 decoders'),
    measuredCurveCalibration: param(
      null,
      'PENDING',
      'Spec 10.5: Parámetros exactos de la curva DBX Type II del 244 pendientes de medición'
    ),
  },
  validationTargets: {
    publishedFreqMinHz: param(40, 'VERIFIED', 'Spec 3: 40 Hz – 14 kHz ±3 dB'),
    publishedFreqMaxHz: param(14000, 'VERIFIED', 'Spec 3: 40 Hz – 14 kHz ±3 dB'),
    publishedFreqToleranceDb: param(3, 'VERIFIED', 'Spec 3: ±3 dB'),
    publishedThdPercentAt315Hz0Vu: param(1.5, 'VERIFIED', 'Spec 3: 1,5 % THD a 315 Hz, 0 VU'),
    publishedSnrDb: param(70, 'VERIFIED', 'Spec 3: > 70 dB por canal'),
    publishedSnrDbxIhfADb: param(90, 'VERIFIED', 'Spec 3: 90 dB IHF-A con DBX'),
  },
};

export const TASCAM_244_MACHINE_BUSES: readonly MachineBusDescriptor[] = [
  {
    id: 'machine-bus-l',
    label: 'BUS L (Grabación P1 / P3)',
    channelFormat: 'mono',
    recordAssignableTracks: [1, 3],
    physicalHardwareBus: true,
  },
  {
    id: 'machine-bus-r',
    label: 'BUS R (Grabación P2 / P4)',
    channelFormat: 'mono',
    recordAssignableTracks: [2, 4],
    physicalHardwareBus: true,
  },
  {
    id: 'machine-aux-bus',
    label: 'AUX ESTÉREO (Envío/Retorno)',
    channelFormat: 'stereo',
    recordAssignableTracks: [],
    physicalHardwareBus: true,
  },
  {
    id: 'machine-cue-bus',
    label: 'TAPE CUE ESTÉREO (Monitor Cinta)',
    channelFormat: 'stereo',
    recordAssignableTracks: [],
    physicalHardwareBus: true,
  },
];

export function buildTascam244InsertionPoints(): readonly MachineInsertionPointDescriptor[] {
  const points: MachineInsertionPointDescriptor[] = [];

  for (let ch = 1; ch <= 4; ch++) {
    points.push(
      {
        id: `ch-${ch}:pre-preamp`,
        location: 'pre-preamp',
        scope: 'channel',
        scopeIndex: ch,
        label: `CH ${ch} · Pre-Preamplificador`,
        signalPositionDescription: 'Antes del preamp MIC/LINE + Trim (inserción externa virtual)',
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
        label: `CH ${ch} · ACCESS SEND/RETURN`,
        signalPositionDescription: 'Punto físico Access Send/Return tras el preamp y antes de bifurcación AUX/EQ',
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
        label: `CH ${ch} · Pre-EQ Paramétrico`,
        signalPositionDescription: 'Justo antes del EQ paramétrico de 2 bandas (virtual)',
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
        label: `CH ${ch} · Post-EQ Paramétrico`,
        signalPositionDescription: 'Entre el EQ paramétrico y el fader de entrada (virtual)',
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
        signalPositionDescription: 'Entrada inmediata al fader lineal de 60mm (virtual)',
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
        signalPositionDescription: 'Después del fader de canal y antes de PAN / asignación a buses (virtual)',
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
        label: `CH ${ch} · Pre-Bus Grabación`,
        signalPositionDescription: 'Señal directa post-fader antes de entrar a DBX Encoder en modo 4 CH REC (virtual)',
        channelFormat: 'mono',
        availableInSignalPath: true,
        physicalHardwareJack: false,
        virtualExternal: true,
      },
      {
        id: `tape-${ch}:tape-playback`,
        location: 'tape-playback',
        scope: 'tape-track',
        scopeIndex: ch,
        label: `PISTA ${ch} · TAPE OUT`,
        signalPositionDescription: 'Salida física post-DBX Decoder antes del selector TAPE del mixer',
        channelFormat: 'mono',
        availableInSignalPath: true,
        physicalHardwareJack: true,
        virtualExternal: false,
      }
    );
  }

  points.push(
    {
      id: 'machine-bus-l:pre-record-bus',
      location: 'pre-record-bus',
      scope: 'machine-bus',
      scopeIndex: 1,
      label: 'BUS L · Post-Suma Analógica',
      signalPositionDescription: 'Suma de BUS L tras limitador de carril antes de DBX Encoder / Master (virtual)',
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
      label: 'BUS R · Post-Suma Analógica',
      signalPositionDescription: 'Suma de BUS R tras limitador de carril antes de DBX Encoder / Master (virtual)',
      channelFormat: 'mono',
      availableInSignalPath: true,
      physicalHardwareJack: false,
      virtualExternal: true,
    },
    {
      id: 'machine-aux-bus:aux-bus',
      location: 'aux-bus',
      scope: 'auxiliary-bus',
      label: 'AUX ESTÉREO · Send/Return Hardware',
      signalPositionDescription: 'Punto físico AUX OUT → Rack/FX → AUX RETURN L/R',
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

export const TASCAM_244_CAPABILITIES: MachineCapabilityProfile = {
  machineId: 'tascam-244',
  displayName: 'CATSAM 244 Portastudio',
  releaseYear: 1982,
  channelCount: 4,
  trackCount: 4,
  signalArchitecture: {
    mixerChannels: 4,
    recorderTracks: 4,
    playbackChannels: 4,
    masterOutputs: 2,
    auxSends: 1,
    auxReturns: 1,
    architectureSummary:
      '4 canales de consola + 4 pistas físicas de grabación/reproducción, buses PGM L/R, 1 AUX estéreo y Tape Cue.',
  },
  supportedCassetteFormats: ['tascam-244-special-4-track'],
  maxSimultaneousRecordings: {
    sync: 2,
    'four-channel': 4,
  },
  machineBuses: TASCAM_244_MACHINE_BUSES,
  insertionPoints: buildTascam244InsertionPoints(),
};

export const TASCAM_244_HARDWARE_CONFIG: PortastudioHardwareConfig = {
  identity: {
    machineId: 'tascam-244',
    displayName: TASCAM_244_CAPABILITIES.displayName,
    shortName: 'CATSAM 244',
    manufacturer: 'CATE / CATSAM',
    releaseYear: TASCAM_244_CAPABILITIES.releaseYear,
    implementationStatus: 'full-dsp',
  },
  tapeSpeed: {
    nominalSpeedIps: TASCAM_244_CONFIG.transport.nominalSpeedIps.value,
    nominalSpeedCmPerSec: TASCAM_244_CONFIG.transport.nominalSpeedCmPerSec.value,
    nominalSpeedMetersPerSec: TASCAM_244_CASSETTE_FORMAT.nominalSpeedMetersPerSec,
  },
  cassette: {
    supportedFormats: ['tascam-244-special-4-track'],
    defaultFormatSpec: TASCAM_244_CASSETTE_FORMAT,
    supportedLengths: ['C-60', 'C-90'],
    defaultLengthCode: 'C-60',
    recommendedFormulations: ['tdk-sa', 'maxell-udxl-ii'],
  },
  transport: TASCAM_244_CONFIG.transport,
  heads: TASCAM_244_CONFIG.heads,
  tapeStage: TASCAM_244_CONFIG.tapeStage,
  bias: TASCAM_244_CONFIG.bias,
  preamp: TASCAM_244_CONFIG.preamp,
  equalizer: {
    topology: 'two-band-parametric',
    ...TASCAM_244_CONFIG.equalizer,
  },
  noiseReduction: {
    system: 'dbx-type-ii',
    type: TASCAM_244_CONFIG.dbx.type,
    enabledByDefault: true,
    switchable: true,
    encoderCount: TASCAM_244_CONFIG.dbx.encoderCount,
    decoderCount: TASCAM_244_CONFIG.dbx.decoderCount,
    measuredCurveCalibration: TASCAM_244_CONFIG.dbx.measuredCurveCalibration,
  },
  busesAndInserts: {
    auxFormat: 'stereo',
    machineBuses: TASCAM_244_MACHINE_BUSES,
    insertionPoints: TASCAM_244_CAPABILITIES.insertionPoints,
  },
  recording: {
    supportedModes: ['sync', 'four-channel'],
    defaultMode: 'sync',
    maxSimultaneousRecordings: TASCAM_244_CAPABILITIES.maxSimultaneousRecordings,
    maxBouncesPerSession: 3,
    requireFourChannelPreErase: true,
    resolveRouting: resolveRecordingRouting,
  },
  controls: {
    hasPitchControl: true,
    hasZeroReturn: true,
    hasDirectAccessJacks: true,
    hasDedicatedTapeCueMixer: true,
    hasDbxSwitch: true,
    hasFourChannelRecMode: true,
    meterType: 'vu-mechanical',
    channelCount: TASCAM_244_CAPABILITIES.channelCount,
    trackCount: TASCAM_244_CAPABILITIES.trackCount,
  },
  capabilities: TASCAM_244_CAPABILITIES,
  validationTargets: TASCAM_244_CONFIG.validationTargets,
};

export class Tascam244Machine implements Machine {
  public readonly capabilities = TASCAM_244_CAPABILITIES;
  public readonly config = TASCAM_244_CONFIG;
  public readonly hardwareConfig = TASCAM_244_HARDWARE_CONFIG;

  public getMaxSimultaneousRecordings(mode: RecordingMode, availablePhysicalInputs: number): number {
    const machineCap = this.capabilities.maxSimultaneousRecordings[mode];
    return Math.max(0, Math.min(machineCap, Math.floor(availablePhysicalInputs)));
  }
}
