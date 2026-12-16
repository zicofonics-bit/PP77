import { CassetteFormatSpec, TASCAM_244_CASSETTE_FORMAT } from '../../cassette/CassetteFormat';
import { FOSTEX_250_HEAD_PROFILE } from '../../dsp/heads/Fostex250HeadStage';
import { DOLBY_C_CONFIG } from '../../dsp/noise-reduction/DolbyC';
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
import { resolveFostex250RecordingRouting } from './Fostex250Routing';

/**
 * Especificación física del cassette del Fostex 250 Multitracker (1981):
 * Cassette compacto especial de 4 pistas unidireccionales a 3¾ ips (9,5 cm/s nominal).
 */
export const FOSTEX_250_CASSETTE_FORMAT: CassetteFormatSpec = {
  ...TASCAM_244_CASSETTE_FORMAT,
  formatId: 'tascam-244-special-4-track',
  trackCount: 4,
  unidirectional: true,
  nominalSpeedMetersPerSec: 0.09525, // 3¾ ips (~9.5 cm/s)
};

export interface Fostex250ProfileConfig {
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
    readonly recPlayMaterial: CalibratedParam<string>;
    readonly eraseMaterial: CalibratedParam<string>;
    readonly tapeEqMicroseconds: CalibratedParam<number>;
    readonly effectiveGapMeters: CalibratedParam<number | null>;
    readonly prototypeGapMeters: CalibratedParam<number>;
    readonly documentedGapLengthMeters: CalibratedParam<number | null>;
    readonly coilInductanceHenries: CalibratedParam<number | null>;
    readonly dcResistanceOhms: CalibratedParam<number | null>;
    readonly parasiticSelfResonanceHz: CalibratedParam<number | null>;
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
    readonly topology: 'fostex-250-mic-line';
    readonly circuitModel: 'fostex-250';
    readonly hasOverloadLed: boolean;
    readonly inputImpedanceOhms: CalibratedParam<number>;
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
    readonly topology: 'two-band-shelf-peak';
    readonly circuitModel: 'fostex-250';
    readonly lowMidMinHz: CalibratedParam<number>;
    readonly lowMidMaxHz: CalibratedParam<number>;
    readonly midHighMinHz: CalibratedParam<number>;
    readonly midHighMaxHz: CalibratedParam<number>;
    readonly lowShelfCornerHz: CalibratedParam<number>;
    readonly highPeakCenterHz: CalibratedParam<number>;
    readonly gainRangeDb: CalibratedParam<number>;
    readonly defaultQ: CalibratedParam<number>;
  };
  readonly noiseReduction: {
    readonly type: CalibratedParam<string>;
    readonly encoderCount: CalibratedParam<number>;
    readonly decoderCount: CalibratedParam<number>;
    readonly measuredCurveCalibration: CalibratedParam<null>;
  };
  readonly dbx: {
    readonly type: CalibratedParam<string>;
    readonly encoderCount: CalibratedParam<number>;
    readonly decoderCount: CalibratedParam<number>;
    readonly measuredCurveCalibration: CalibratedParam<null>;
  };
  readonly levels: {
    readonly micNominalDbv: CalibratedParam<number>;
    readonly lineNominalDbv: CalibratedParam<number>;
    readonly maxMicLineInputDbv: CalibratedParam<number>;
    readonly maxRecordInDbv: CalibratedParam<number>;
    readonly maxAuxInDbv: CalibratedParam<number>;
    readonly maxOutputDbv: CalibratedParam<number>;
  };
  readonly validationTargets: {
    readonly publishedFreqMinHz: CalibratedParam<number>;
    readonly publishedFreqMaxHz: CalibratedParam<number>;
    readonly publishedFreqToleranceDb: CalibratedParam<number>;
    readonly publishedThdPercentAt315Hz0Vu: CalibratedParam<number>;
    readonly publishedSnrDb: CalibratedParam<number>;
    readonly publishedSnrDbxIhfADb: CalibratedParam<null>;
  };
}

/**
 * Perfil independiente del Fostex 250 Multitracker (1981).
 * Mantiene clasificación documental estricta (VERIFIED / APPROXIMATION / PENDING / NOT_APPLICABLE)
 * sin atribuir mediciones no confirmadas.
 */
export const FOSTEX_250_CONFIG: Fostex250ProfileConfig = {
  transport: {
    nominalSpeedIps: param(3.75, 'VERIFIED', 'Documentación Fostex 250 (1981): velocidad nominal 3¾ ips'),
    nominalSpeedCmPerSec: param(9.5, 'VERIFIED', 'Documentación Fostex 250: 9,5 cm/s (cassette 4 pistas unidireccional)'),
    pitchRangeFraction: param(0.10, 'VERIFIED', 'Documentación Fostex 250: Pitch variable ±10 %'),
    motorCount: param(2, 'VERIFIED', 'Capstan servo-controlado + motor de carrete'),
    wowFlutterPeakDinPercent: param(
      0.07,
      'PENDING',
      'Medición exacta de wow & flutter del transporte Fostex 250 pendiente de verificación física en banco'
    ),
    wowFlutterRmsJisPercent: param(
      0.045,
      'PENDING',
      'Medición exacta WRMS de wow & flutter del transporte Fostex 250 pendiente de verificación física'
    ),
    standardSpeed1875Ips: param(
      null,
      'NOT_APPLICABLE',
      'El Fostex 250 opera exclusivamente a velocidad nominal de 3¾ ips (9,5 cm/s)'
    ),
    capstanRampSeconds: param(
      0.20,
      'APPROXIMATION',
      'Rampa de estabilización de capstan servo-controlado en arranque/frenado'
    ),
    shuttleMaxSpeedMultiplier: param(13, 'APPROXIMATION', 'Velocidad rápida de bobinado motor de carrete FF/REW'),
    shuttleAccelMetersPerSec2: param(2.4, 'APPROXIMATION', 'Aceleración del motor de carretes del Fostex 250'),
    headActuationSeconds: param(0.15, 'APPROXIMATION', 'Tiempo de acoplamiento mecánico del bloque de cabezales'),
  },
  heads: {
    recPlayMaterial: FOSTEX_250_HEAD_PROFILE.recPlayCoreMaterial,
    eraseMaterial: FOSTEX_250_HEAD_PROFILE.eraseHeadMaterial,
    tapeEqMicroseconds: FOSTEX_250_HEAD_PROFILE.tapeEqMicroseconds,
    effectiveGapMeters: param(
      null,
      'PENDING',
      'Geometría exacta de cabezales (longitud efectiva de gap y contorno) pendiente de medición física del Fostex 250',
      'El modelo usa prototypeEffectiveGapMeters (1,1 µm) clasificado explícitamente como APPROXIMATION en Fostex250PlaybackHeadStage.'
    ),
    prototypeGapMeters: FOSTEX_250_HEAD_PROFILE.prototypeEffectiveGapMeters,
    documentedGapLengthMeters: FOSTEX_250_HEAD_PROFILE.documentedGapLengthMeters,
    coilInductanceHenries: FOSTEX_250_HEAD_PROFILE.coilInductanceHenries,
    dcResistanceOhms: FOSTEX_250_HEAD_PROFILE.dcResistanceOhms,
    parasiticSelfResonanceHz: FOSTEX_250_HEAD_PROFILE.parasiticSelfResonanceHz,
    eraseToRecGapMeters: FOSTEX_250_HEAD_PROFILE.eraseToRecGapMeters,
    crosstalkFloorDb: FOSTEX_250_HEAD_PROFILE.crosstalkSpecFloorDb,
    headBumpFreqHz: FOSTEX_250_HEAD_PROFILE.headBumpFreqHz,
    headBumpGainDb: FOSTEX_250_HEAD_PROFILE.headBumpGainDb,
    headBumpQ: FOSTEX_250_HEAD_PROFILE.headBumpQ,
    recordCoreLossCornerHz: FOSTEX_250_HEAD_PROFILE.recordCoreLossCornerHz,
    playbackCoreLossCornerHz: FOSTEX_250_HEAD_PROFILE.playbackCoreLossCornerHz,
    nominalAzimuthLossDb: FOSTEX_250_HEAD_PROFILE.nominalAzimuthLossDb,
    azimuthSensitivityScale: FOSTEX_250_HEAD_PROFILE.azimuthSensitivityScale,
  },
  tapeStage: {
    hfSplitterHz: param(
      3400,
      'APPROXIMATION',
      'Curvas magnéticas exactas de cinta (MOL/SOL/histéresis) PENDING — calibrado provisionalmente para +2/−3 dB entre 40 Hz y 14 kHz a 0 VU'
    ),
    playbackEqCornerHz: param(
      2274,
      'VERIFIED',
      'Constante de tiempo estándar 70 μs Type II (1 / (2π × 70 μs) ≈ 2274 Hz)'
    ),
    playbackEqShelfDb: param(
      3.2,
      'APPROXIMATION',
      'Balance HF de lectura 70 μs calibrado dentro de +2/−3 dB hasta 14 kHz (20 Hz–18 kHz publicado)'
    ),
    solDriveScale: param(
      0.16,
      'APPROXIMATION',
      'Compresión HF / saturación dependiente de nivel y frecuencia a 3¾ ips (curva exacta de cinta PENDING)'
    ),
    noiseScale: param(
      1.0,
      'APPROXIMATION',
      'Ruido magnético base Type II gamma-férrico compensado por 4 decoders Dolby C'
    ),
    hysteresisMemory: param(
      0.14,
      'APPROXIMATION',
      'Memoria de histéresis magnética no lineal (pendiente medición física en Fostex 250)'
    ),
    imModulationDepth: param(
      0.10,
      'APPROXIMATION',
      'Modulación dinámica de alta frecuencia por flujo grave (auto-borrado; pendiente medición)'
    ),
  },
  bias: {
    oscillatorFrequencyHz: param(
      null,
      'PENDING',
      'Parámetros eléctricos exactos del oscilador de bias y borrado del Fostex 250 pendientes de esquemático/medición'
    ),
    recommendedTapeType: param(
      'Gamma-ferric High Bias (Type II, 70 μs)',
      'VERIFIED',
      'Documentación Fostex 250: cinta gamma-férrica de alta polarización (70 μs)'
    ),
  },
  preamp: {
    topology: 'fostex-250-mic-line',
    circuitModel: 'fostex-250',
    hasOverloadLed: false,
    inputImpedanceOhms: param(50000, 'VERIFIED', 'Documentación Fostex 250: impedancia de entrada MIC/LINE 50 kΩ'),
    micNominalVolts: param(0.001, 'VERIFIED', 'Nivel nominal MIC -60 dBV (1 mV RMS)'),
    lineNominalVolts: param(0.316, 'VERIFIED', 'Nivel nominal LINE / TAPE / RECORD IN -10 dBV (0,316 V RMS)'),
    maxInputVolts: param(3.98, 'VERIFIED', 'Nivel máximo de entrada MIC/LINE y RECORD IN +12 dBV (~3,98 V RMS)'),
    trimRangeDb: param(50, 'VERIFIED', 'Ganancia unitaria en LINE y hasta +50 dB continuos hacia MIC (inactivo en TAPE)'),
    overloadLedAboveNominalDb: param(22, 'VERIFIED', 'Techo +12 dBV equivale a +22 dB sobre -10 dBV nominal'),
    harmonicColor: param(
      0.012,
      'PENDING',
      'Topología completa del PRE y componentes exactos pendientes de esquemático Fostex 250; comportamiento de nivel/TRIM verificado'
    ),
    electronicNoiseInternal: param(
      0.000014,
      'APPROXIMATION',
      'Piso de ruido electrónico estimado de etapa de entrada 50 kΩ (pendiente medición aislada de placa)'
    ),
    inputReferredNoiseInternal: param(
      0.00000015,
      'APPROXIMATION',
      'Ruido referido a entrada de micrófono con TRIM +50 dB (pendiente esquemático completo)'
    ),
  },
  equalizer: {
    topology: 'two-band-shelf-peak',
    circuitModel: 'fostex-250',
    lowMidMinHz: param(300, 'VERIFIED', 'LOW shelving fijo a 300 Hz (sin barrido)'),
    lowMidMaxHz: param(300, 'VERIFIED', 'LOW shelving fijo a 300 Hz'),
    midHighMinHz: param(4000, 'VERIFIED', 'HIGH peaking fijo a 4 kHz (sin barrido)'),
    midHighMaxHz: param(4000, 'VERIFIED', 'HIGH peaking fijo a 4 kHz'),
    lowShelfCornerHz: param(300, 'VERIFIED', 'Banda LOW original Fostex 250: shelving @ 300 Hz, ±12 dB'),
    highPeakCenterHz: param(4000, 'VERIFIED', 'Banda HIGH original Fostex 250: peaking @ 4 kHz, ±12 dB'),
    gainRangeDb: param(12, 'VERIFIED', 'Documentación Fostex 250: ±12 dB en LOW y HIGH; centro plano'),
    defaultQ: param(
      0.9,
      'PENDING',
      'Topología eléctrica detallada y valores exactos de red RC del EQ pendientes de esquemático Fostex 250'
    ),
  },
  noiseReduction: {
    type: param(
      'Dolby C Type II (4 enc / 4 dec)',
      'VERIFIED',
      'Fostex 250: 4 encoders y 4 decoders Dolby C Type II independientes sin bypass frontal'
    ),
    encoderCount: param(4, 'VERIFIED', '4 encoders Dolby C independientes en grabación'),
    decoderCount: param(4, 'VERIFIED', '4 decoders Dolby C independientes en reproducción'),
    measuredCurveCalibration: DOLBY_C_CONFIG.measured250Curve,
  },
  dbx: {
    type: param('NONE (Usa Dolby C Type II)', 'VERIFIED', 'El Fostex 250 utiliza Dolby C Type II, no DBX'),
    encoderCount: param(0, 'VERIFIED', '0 encoders DBX en Fostex 250'),
    decoderCount: param(0, 'VERIFIED', '0 decoders DBX en Fostex 250'),
    measuredCurveCalibration: param(null, 'NOT_APPLICABLE', 'El Fostex 250 no integra DBX Type II'),
  },
  levels: {
    micNominalDbv: param(-60, 'VERIFIED', 'Nominal MIC -60 dBV'),
    lineNominalDbv: param(-10, 'VERIFIED', 'Nominal LINE / RECORD IN / AUX / MONMIX / DIRECT OUT / TAPE OUT / LINE OUT -10 dBV'),
    maxMicLineInputDbv: param(12, 'VERIFIED', 'Nivel máximo MIC/LINE +12 dBV'),
    maxRecordInDbv: param(12, 'VERIFIED', 'Nivel máximo RECORD IN +12 dBV'),
    maxAuxInDbv: param(20, 'VERIFIED', 'Nivel máximo AUX IN +20 dBV'),
    maxOutputDbv: param(15, 'VERIFIED', 'Nivel máximo de salida +15 dBV'),
  },
  validationTargets: {
    publishedFreqMinHz: param(20, 'VERIFIED', 'Respuesta publicada Fostex 250: 20 Hz – 18 kHz (40 Hz–14 kHz dentro de +2/−3 dB @ 0 VU)'),
    publishedFreqMaxHz: param(18000, 'VERIFIED', 'Respuesta publicada Fostex 250: 20 Hz – 18 kHz'),
    publishedFreqToleranceDb: param(3, 'VERIFIED', '40 Hz – 14 kHz dentro de +2/−3 dB a 0 VU'),
    publishedThdPercentAt315Hz0Vu: param(1.5, 'APPROXIMATION', 'THD objetivo de referencia Type II a 0 VU (pendiente medición exacta)'),
    publishedSnrDb: param(72, 'APPROXIMATION', 'SNR objetivo con Dolby C Type II (~72+ dB; medición exacta pendiente)'),
    publishedSnrDbxIhfADb: param(null, 'NOT_APPLICABLE', 'No aplica DBX al Fostex 250 (usa Dolby C Type II)'),
  },
};

export const FOSTEX_250_MACHINE_BUSES: readonly MachineBusDescriptor[] = [
  {
    id: 'machine-bus-1',
    label: 'BUS 1 (Impar 1-2 · Grabación Pista 1)',
    channelFormat: 'mono',
    recordAssignableTracks: [1],
    physicalHardwareBus: true,
  },
  {
    id: 'machine-bus-2',
    label: 'BUS 2 (Par 1-2 · Grabación Pista 2)',
    channelFormat: 'mono',
    recordAssignableTracks: [2],
    physicalHardwareBus: true,
  },
  {
    id: 'machine-bus-3',
    label: 'BUS 3 (Impar 3-4 · Grabación Pista 3)',
    channelFormat: 'mono',
    recordAssignableTracks: [3],
    physicalHardwareBus: true,
  },
  {
    id: 'machine-bus-4',
    label: 'BUS 4 (Par 3-4 · Grabación Pista 4)',
    channelFormat: 'mono',
    recordAssignableTracks: [4],
    physicalHardwareBus: true,
  },
  {
    id: 'machine-aux-bus',
    label: 'AUX MONO SEND + AUX IN 1/2 (RCV 1–2)',
    channelFormat: 'stereo',
    recordAssignableTracks: [],
    physicalHardwareBus: true,
  },
  {
    id: 'machine-monmix-bus',
    label: 'MONMIX MONO (Monitor Independiente)',
    channelFormat: 'mono',
    recordAssignableTracks: [],
    physicalHardwareBus: true,
  },
];

export function buildFostex250InsertionPoints(): readonly MachineInsertionPointDescriptor[] {
  const points: MachineInsertionPointDescriptor[] = [];

  for (let ch = 1; ch <= 4; ch++) {
    points.push(
      {
        id: `ch-${ch}:pre-preamp`,
        location: 'pre-preamp',
        scope: 'channel',
        scopeIndex: ch,
        label: `CH ${ch} · Entrada MIC/LINE (50 kΩ)`,
        signalPositionDescription: 'Antes del PRE Fostex 250 (virtual)',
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
        label: `CH ${ch} · Post-PRE`,
        signalPositionDescription: 'Tras el PRE Fostex 250 / selector LINE/MIC-OFF-TAPE (virtual)',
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
        label: `CH ${ch} · Pre-EQ (300 Hz / 4 kHz)`,
        signalPositionDescription: 'Antes del EQ 2 bandas del Fostex 250 (virtual)',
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
        label: `CH ${ch} · Post-EQ`,
        signalPositionDescription: 'Tras EQ 300 Hz shelf / 4 kHz peak (virtual)',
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
        label: `CH ${ch} · DIRECT OUT (Post-Fader/EQ)`,
        signalPositionDescription: 'Salida DIRECT OUT física (-10 dBV), post-fader y post-EQ, pre-PAN/bus',
        channelFormat: 'mono',
        availableInSignalPath: true,
        physicalHardwareJack: true,
        virtualExternal: false,
      },
      {
        id: `ch-${ch}:pre-record-bus`,
        location: 'pre-record-bus',
        scope: 'channel',
        scopeIndex: ch,
        label: `CH ${ch} · Pre-RECORD IN`,
        signalPositionDescription: 'Entrada directa hacia RECORD IN / Dolby C Encoder de la pista',
        channelFormat: 'mono',
        availableInSignalPath: true,
        physicalHardwareJack: true,
        virtualExternal: false,
      },
      {
        id: `tape-${ch}:tape-playback`,
        location: 'tape-playback',
        scope: 'tape-track',
        scopeIndex: ch,
        label: `PISTA ${ch} · TAPE OUT (-10 dBV)`,
        signalPositionDescription: 'Salida TAPE OUT post-Dolby C Decoder de pista física',
        channelFormat: 'mono',
        availableInSignalPath: true,
        physicalHardwareJack: true,
        virtualExternal: false,
      }
    );
  }

  points.push(
    {
      id: 'machine-bus-1:pre-record-bus',
      location: 'pre-record-bus',
      scope: 'machine-bus',
      scopeIndex: 1,
      label: 'BUS 1 · Grabación / Mezcla L',
      signalPositionDescription: 'Bus 1 antes de Dolby C Encoder / LINE OUT L',
      channelFormat: 'mono',
      availableInSignalPath: true,
      physicalHardwareJack: false,
      virtualExternal: true,
    },
    {
      id: 'machine-bus-2:pre-record-bus',
      location: 'pre-record-bus',
      scope: 'machine-bus',
      scopeIndex: 2,
      label: 'BUS 2 · Grabación / Mezcla R',
      signalPositionDescription: 'Bus 2 antes de Dolby C Encoder / LINE OUT R',
      channelFormat: 'mono',
      availableInSignalPath: true,
      physicalHardwareJack: false,
      virtualExternal: true,
    },
    {
      id: 'machine-aux-bus:aux-bus',
      location: 'aux-bus',
      scope: 'auxiliary-bus',
      label: 'AUX SEND MONO → AUX IN 1/2 (RCV 1–2)',
      signalPositionDescription: 'Envío AUX mono post-fader/post-EQ y retorno estéreo AUX IN 1–2 hacia buses 1 y 2',
      channelFormat: 'stereo',
      availableInSignalPath: true,
      physicalHardwareJack: true,
      virtualExternal: false,
    },
    {
      id: 'master:master-bus',
      location: 'master-bus',
      scope: 'master',
      label: 'LINE OUT L/R (-10 dBV / Máx +15 dBV)',
      signalPositionDescription: 'Salida principal estéreo sobre buses 1 y 2',
      channelFormat: 'stereo',
      availableInSignalPath: true,
      physicalHardwareJack: true,
      virtualExternal: true,
    }
  );

  return points;
}

export const FOSTEX_250_CAPABILITIES: MachineCapabilityProfile = {
  machineId: 'fostex-250',
  displayName: 'FOXTEC 250 Multitracker (1981)',
  releaseYear: 1981,
  channelCount: 4,
  trackCount: 4,
  signalArchitecture: {
    mixerChannels: 4,
    recorderTracks: 4,
    playbackChannels: 4,
    masterOutputs: 2,
    auxSends: 1,
    auxReturns: 2,
    architectureSummary:
      '4 canales de consola con subgrupos BUS 1-2/3-4 y MONMIX independiente sobre 4 pistas físicas Dolby C, salida Master L/R, 1 envío AUX y 2 retornos AUX IN.',
  },
  supportedCassetteFormats: ['tascam-244-special-4-track'],
  maxSimultaneousRecordings: {
    sync: 4,
    'four-channel': 4,
  },
  machineBuses: FOSTEX_250_MACHINE_BUSES,
  insertionPoints: buildFostex250InsertionPoints(),
};

export const FOSTEX_250_HARDWARE_CONFIG: PortastudioHardwareConfig = {
  identity: {
    machineId: 'fostex-250',
    displayName: FOSTEX_250_CAPABILITIES.displayName,
    shortName: 'FOXTEC 250',
    manufacturer: 'FOXTEC',
    releaseYear: FOSTEX_250_CAPABILITIES.releaseYear,
    implementationStatus: 'full-dsp',
  },
  tapeSpeed: {
    nominalSpeedIps: FOSTEX_250_CONFIG.transport.nominalSpeedIps.value,
    nominalSpeedCmPerSec: FOSTEX_250_CONFIG.transport.nominalSpeedCmPerSec.value,
    nominalSpeedMetersPerSec: FOSTEX_250_CASSETTE_FORMAT.nominalSpeedMetersPerSec,
  },
  cassette: {
    supportedFormats: ['tascam-244-special-4-track'],
    defaultFormatSpec: FOSTEX_250_CASSETTE_FORMAT,
    supportedLengths: ['C-60', 'C-90'],
    defaultLengthCode: 'C-60',
    recommendedFormulations: ['tdk-sa', 'maxell-udxl-ii'],
  },
  transport: FOSTEX_250_CONFIG.transport,
  heads: FOSTEX_250_CONFIG.heads,
  tapeStage: FOSTEX_250_CONFIG.tapeStage,
  bias: FOSTEX_250_CONFIG.bias,
  preamp: FOSTEX_250_CONFIG.preamp,
  equalizer: FOSTEX_250_CONFIG.equalizer,
  noiseReduction: {
    system: 'dolby-c',
    type: FOSTEX_250_CONFIG.noiseReduction.type,
    enabledByDefault: true,
    switchable: false,
    encoderCount: FOSTEX_250_CONFIG.noiseReduction.encoderCount,
    decoderCount: FOSTEX_250_CONFIG.noiseReduction.decoderCount,
    measuredCurveCalibration: FOSTEX_250_CONFIG.noiseReduction.measuredCurveCalibration,
  },
  busesAndInserts: {
    auxFormat: 'mono',
    machineBuses: FOSTEX_250_MACHINE_BUSES,
    insertionPoints: FOSTEX_250_CAPABILITIES.insertionPoints,
  },
  recording: {
    supportedModes: ['sync'],
    defaultMode: 'sync',
    maxSimultaneousRecordings: FOSTEX_250_CAPABILITIES.maxSimultaneousRecordings,
    maxBouncesPerSession: 3,
    requireFourChannelPreErase: false,
    resolveRouting: resolveFostex250RecordingRouting,
  },
  controls: {
    hasPitchControl: true,
    hasZeroReturn: true,
    hasDirectAccessJacks: false,
    hasDedicatedTapeCueMixer: true,
    auxSendCount: 1,
    trackAssignButtonCount: 4,
    hasDbxSwitch: false,
    hasFourChannelRecMode: false,
    counterDigits: 4,
    hasChannelBus12Off34Switch: true,
    hasDirectOutToRecordIn: true,
    hasMonmixBus: true,
    hasDualAuxIn: true,
    hasRecorderMixerMeterSwitch: true,
    hasTrackRecStateMachine: true,
    hasRemotePunchPedal: true,
    hasDolbyCServiceBypassOnly: true,
    meterType: 'vu-mechanical',
    channelCount: FOSTEX_250_CAPABILITIES.channelCount,
    trackCount: FOSTEX_250_CAPABILITIES.trackCount,
  },
  signalArchitecture: FOSTEX_250_CAPABILITIES.signalArchitecture,
  capabilities: FOSTEX_250_CAPABILITIES,
  validationTargets: FOSTEX_250_CONFIG.validationTargets,
};

export class Fostex250Machine implements Machine {
  public readonly capabilities = FOSTEX_250_CAPABILITIES;
  public readonly config = FOSTEX_250_CONFIG;
  public readonly hardwareConfig = FOSTEX_250_HARDWARE_CONFIG;

  public getMaxSimultaneousRecordings(mode: RecordingMode, availablePhysicalInputs: number): number {
    const machineCap = this.capabilities.maxSimultaneousRecordings[mode] ?? 4;
    return Math.max(0, Math.min(machineCap, Math.floor(availablePhysicalInputs)));
  }
}
