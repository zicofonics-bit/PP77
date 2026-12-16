import { TEAC_144_CASSETTE_FORMAT } from '../../cassette/CassetteFormat';
import { TEAC_144_HEAD_60574550_PROFILE } from '../../dsp/heads/Teac144Head60574550';
import { CalibratedParam, param } from '../Machine';
import type { PortastudioHardwareConfig } from '../MachineHardwareConfig';
import { TEAC_144_CAPABILITIES, TEAC_144_MACHINE_BUSES } from './Teac144Profile';
import { resolveTeac144RecordingRouting } from './Teac144Routing';

export interface Teac144ProfileConfig {
  readonly transport: {
    readonly nominalSpeedIps: CalibratedParam<number>;
    readonly nominalSpeedCmPerSec: CalibratedParam<number>;
    readonly pitchRangeFraction: CalibratedParam<number>;
    readonly motorCount: CalibratedParam<number>;
    readonly wowFlutterPeakDinPercent: CalibratedParam<number>;
    readonly wowFlutterRmsJisPercent: CalibratedParam<number>;
    readonly standardSpeed1875Ips: CalibratedParam<number | null>;
    readonly capstanRampSeconds: CalibratedParam<number>;
    readonly shuttleMaxSpeedMultiplier: CalibratedParam<number>;
    readonly shuttleAccelMetersPerSec2: CalibratedParam<number>;
    readonly headActuationSeconds: CalibratedParam<number>;
  };
  readonly heads: {
    readonly partNumber: CalibratedParam<string>;
    readonly recPlayMaterial: CalibratedParam<string>;
    readonly eraseMaterial: CalibratedParam<string>;
    readonly tapeEqMicroseconds: CalibratedParam<number>;
    readonly effectiveGapMeters: CalibratedParam<number | null>;
    readonly documentedGapLengthMeters: CalibratedParam<number | null>;
    readonly coilInductanceHenries: CalibratedParam<number | null>;
    readonly dcResistanceOhms: CalibratedParam<number | null>;
    readonly parasiticSelfResonanceHz: CalibratedParam<number | null>;
    readonly corePermeabilityRelative: CalibratedParam<number | null>;
    readonly eraseToRecGapMeters: CalibratedParam<number>;
    readonly crosstalkFloorDb: CalibratedParam<number>;
    readonly headBumpFreqHz: CalibratedParam<number>;
    readonly headBumpGainDb: CalibratedParam<number>;
    readonly headBumpQ: CalibratedParam<number>;
    readonly recordCoreLossCornerHz: CalibratedParam<number>;
    readonly playbackCoreLossCornerHz: CalibratedParam<number>;
    readonly wallaceFilterQ: CalibratedParam<number>;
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
    readonly topology: 'discrete-jfet-class-a';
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
    readonly lowShelfCornerHz: CalibratedParam<number>;
    readonly highShelfCornerHz: CalibratedParam<number>;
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
 * Independent hardware profile for the TEAC 144 Portastudio (1979).
 * Confirmed facts are marked VERIFIED; unconfirmed service-manual figures
 * are explicitly labeled APPROXIMATION or PENDING so historical limits stay honest.
 */
export const TEAC_144_CONFIG: Teac144ProfileConfig = {
  transport: {
    nominalSpeedIps: param(
      3.75,
      'VERIFIED',
      'Manual TEAC 144 (producción): Velocidad nominal 3¾ ips (9,525 cm/s)'
    ),
    nominalSpeedCmPerSec: param(
      9.525,
      'VERIFIED',
      'Manual TEAC 144: 9,525 cm/s (C-60 = 15 min, C-90 = 22,5 min a 3¾ ips)'
    ),
    pitchRangeFraction: param(
      0.15,
      'VERIFIED',
      'Manual TEAC 144: Control de tono/velocidad Pitch ±15 % en panel frontal'
    ),
    motorCount: param(
      1,
      'APPROXIMATION',
      'Transporte mecánico de teclas con servo DC (pendiente confirmar detalle de submotores)'
    ),
    wowFlutterPeakDinPercent: param(
      0.10,
      'APPROXIMATION',
      'Estimación conservadora a 3¾ ips para transporte mecánico CATE 144 (pendiente medición/manual de servicio)'
    ),
    wowFlutterRmsJisPercent: param(
      0.07,
      'APPROXIMATION',
      'Estimación conservadora WRMS a 3¾ ips (pendiente medición/manual de servicio CATE 144)'
    ),
    standardSpeed1875Ips: param(null, 'NOT_APPLICABLE', 'El TEAC 144 opera a velocidad nominal de 3¾ ips (sin velocidad estándar 1⅞ ips)'),
    capstanRampSeconds: param(
      0.24,
      'APPROXIMATION',
      'Rampa provisional de estabilización de capstan/inercia a 3¾ ips en transporte mecánico de teclas (pendiente calibración)'
    ),
    shuttleMaxSpeedMultiplier: param(
      12,
      'APPROXIMATION',
      'Bobinado rápido FF/REW mecánico (sin Zero Return automático; pendiente calibración)'
    ),
    shuttleAccelMetersPerSec2: param(2.0, 'APPROXIMATION', 'Aceleración estimada de carretes del TEAC 144'),
    headActuationSeconds: param(
      0.16,
      'APPROXIMATION',
      'Accionamiento mecánico directo de puente de cabezales por teclas piano'
    ),
  },
  heads: {
    partNumber: TEAC_144_HEAD_60574550_PROFILE.partNumber,
    recPlayMaterial: TEAC_144_HEAD_60574550_PROFILE.recPlayCoreMaterial,
    eraseMaterial: TEAC_144_HEAD_60574550_PROFILE.eraseHeadMaterial,
    tapeEqMicroseconds: TEAC_144_HEAD_60574550_PROFILE.tapeEqMicroseconds,
    effectiveGapMeters: TEAC_144_HEAD_60574550_PROFILE.effectiveGapMeters,
    documentedGapLengthMeters: TEAC_144_HEAD_60574550_PROFILE.documentedGapLengthMeters,
    coilInductanceHenries: TEAC_144_HEAD_60574550_PROFILE.coilInductanceHenries,
    dcResistanceOhms: TEAC_144_HEAD_60574550_PROFILE.dcResistanceOhms,
    parasiticSelfResonanceHz: TEAC_144_HEAD_60574550_PROFILE.parasiticSelfResonanceHz,
    corePermeabilityRelative: TEAC_144_HEAD_60574550_PROFILE.corePermeabilityRelative,
    eraseToRecGapMeters: TEAC_144_HEAD_60574550_PROFILE.eraseToRecGapMeters,
    crosstalkFloorDb: TEAC_144_HEAD_60574550_PROFILE.crosstalkFloorDb,
    headBumpFreqHz: TEAC_144_HEAD_60574550_PROFILE.headBumpFreqHz,
    headBumpGainDb: TEAC_144_HEAD_60574550_PROFILE.headBumpGainDb,
    headBumpQ: TEAC_144_HEAD_60574550_PROFILE.headBumpQ,
    recordCoreLossCornerHz: TEAC_144_HEAD_60574550_PROFILE.recordCoreLossCornerHz,
    playbackCoreLossCornerHz: TEAC_144_HEAD_60574550_PROFILE.playbackCoreLossCornerHz,
    wallaceFilterQ: TEAC_144_HEAD_60574550_PROFILE.wallaceFilterQ,
    nominalAzimuthLossDb: TEAC_144_HEAD_60574550_PROFILE.nominalAzimuthLossDb,
    azimuthSensitivityScale: TEAC_144_HEAD_60574550_PROFILE.azimuthSensitivityScale,
  },
  tapeStage: {
    hfSplitterHz: param(
      2200,
      'APPROXIMATION',
      'Punto de cruce provisional de compresión/pérdida por auto-borrado magnético a 3¾ ips en CATE 144 (pendiente calibración en banco)'
    ),
    playbackEqCornerHz: param(
      2274,
      'VERIFIED',
      'Constante de tiempo estándar 70 μs Type II (1 / (2π × 70 μs) ≈ 2274 Hz); permanece explícita y separada de las pérdidas del cabezal 60574550'
    ),
    playbackEqShelfDb: param(
      -1.8,
      'APPROXIMATION',
      'De-énfasis electroacústico de 70 μs de cinta/electrónica a 3¾ ips en CATE 144 (desacoplado de las pérdidas del cabezal 60574550)'
    ),
    solDriveScale: param(
      1.85,
      'APPROXIMATION',
      'Factor provisional de compresión HF / saturación SOL a 3¾ ips en CATE 144 (pendiente calibración en banco)'
    ),
    noiseScale: param(
      1.15,
      'APPROXIMATION',
      'Factor provisional de piso de ruido magnético crudo a 3¾ ips compensado luego por los 4 decoders Dolby B'
    ),
    hysteresisMemory: param(
      0.16,
      'APPROXIMATION',
      'Retención provisional de histéresis magnética en cinta CrO2 a velocidad nominal 3¾ ips (pendiente calibración)'
    ),
    imModulationDepth: param(
      0.22,
      'APPROXIMATION',
      'Intermodulación flujo-grave provisional sobre compresión HF a 3¾ ips (auto-borrado dinámico; pendiente medición)'
    ),
  },
  bias: {
    oscillatorFrequencyHz: param(
      null,
      'PENDING',
      'Frecuencia exacta del oscilador de bias/borrado del CATE 144 pendiente de esquemático/manual de servicio'
    ),
    recommendedTapeType: param('High Bias Type II (CrO2, 70 μs)', 'VERIFIED', 'Spec histórica CATE 144 (C-60 / C-90 CrO2)'),
  },
  preamp: {
    topology: 'discrete-jfet-class-a',
    hasOverloadLed: false,
    micNominalVolts: param(
      0.001,
      'VERIFIED',
      'Manual TEAC 144 Sec. 14: nivel nominal MIC -60 dBV (1 mV)'
    ),
    lineNominalVolts: param(
      0.3,
      'VERIFIED',
      'Manual TEAC 144 Sec. 14: nivel nominal LINE -10 dBV (0,3 V)'
    ),
    maxInputVolts: param(
      2.5,
      'VERIFIED',
      'Manual TEAC 144 Sec. 14: nivel máximo de entrada +8 dBV (2,5 V RMS)'
    ),
    trimRangeDb: param(
      50,
      'VERIFIED',
      'Manual TEAC 144 Fig. 3 y Sec. 14 / Esquemático MIX AMP (R131=10kΩ, R111=30Ω): rango TRIM 50 dB'
    ),
    overloadLedAboveNominalDb: param(
      18,
      'VERIFIED',
      'Sin LED OL por canal en TEAC 144; umbral de bus equivalente al techo +8 dBV (18 dB sobre -10 dBV)'
    ),
    harmonicColor: param(
      0.04,
      'APPROXIMATION',
      'Asimetría discreta Clase A (Q101 2SK68A + Q103 2SA970) aislada del PRE (subconjunto de THD 0,3% global del mezclador)'
    ),
    electronicNoiseInternal: param(
      0.00001776,
      'APPROXIMATION',
      'Estimación derivada de S/N global LINE (72 dB sin ponderar ref. 0 VU RMS = 0,1/√2), no medición aislada de etapa'
    ),
    inputReferredNoiseInternal: param(
      0.0000002164,
      'APPROXIMATION',
      'Estimación de ruido referido a entrada JFET derivada de S/N global MIC (60 dB sin ponderar @ +50 dB ref. 0 VU RMS), no medición aislada'
    ),
  },
  equalizer: {
    lowMidMinHz: param(
      100,
      'VERIFIED',
      'Manual TEAC 144 Fig. 3 / Sec. 14: referencia Bass 100 Hz'
    ),
    lowMidMaxHz: param(
      100,
      'VERIFIED',
      'Banda fija LOW Baxandall acoplado del TEAC 144 (U101, sin barrido paramétrico)'
    ),
    midHighMinHz: param(
      10000,
      'VERIFIED',
      'Manual TEAC 144 Fig. 3 / Sec. 14: referencia Treble 10 kHz'
    ),
    midHighMaxHz: param(
      10000,
      'VERIFIED',
      'Banda fija HIGH Baxandall acoplado del TEAC 144 (U101, sin barrido paramétrico)'
    ),
    lowShelfCornerHz: param(
      100,
      'VERIFIED',
      'Manual TEAC 144 Fig. 3: referencia Bass 100 Hz (±10,75 dB calculados en red RC acoplada U101)'
    ),
    highShelfCornerHz: param(
      10000,
      'VERIFIED',
      'Manual TEAC 144 Fig. 3: referencia Treble 10 kHz (±10,02 dB calculados en red RC acoplada U101)'
    ),
    gainRangeDb: param(
      10,
      'VERIFIED',
      'Manual TEAC 144 Fig. 3 y Sec. 14: rango Baxandall ±10 dB (Bass @ 100 Hz / Treble @ 10 kHz)'
    ),
    defaultQ: param(
      0.55,
      'VERIFIED',
      'Esquemático MIX AMP U101 (R119..R126, C109..C112): función de transferencia nodal acoplada de 4.º orden'
    ),
  },
  noiseReduction: {
    type: param(
      'Dolby B NR (2 enc / 4 dec)',
      'VERIFIED',
      'Arquitectura histórica CATE 144: Dolby Type B permanente (2 encoders de grabación + 4 decoders de reproducción, sin bypass frontal)'
    ),
    encoderCount: param(2, 'VERIFIED', '2 encoders Dolby B en buses de grabación L/R (máx. 2 pistas simultáneas)'),
    decoderCount: param(4, 'VERIFIED', '4 decoders Dolby B dedicados para reproducción simultánea de las 4 pistas'),
    measuredCurveCalibration: param(
      null,
      'PENDING',
      'Calibración fina de umbral/trazado Dolby B en hardware CATE 144 pendiente de medición física'
    ),
  },
  dbx: {
    type: param('NONE (Usa Dolby B)', 'VERIFIED', 'El CATE 144 original no incorpora DBX Type II; utiliza Dolby B integrado'),
    encoderCount: param(0, 'VERIFIED', '0 encoders DBX integrados en CATE 144'),
    decoderCount: param(0, 'VERIFIED', '0 decoders DBX integrados en CATE 144'),
    measuredCurveCalibration: param(null, 'NOT_APPLICABLE', 'No aplica DBX al CATE 144 (sustituido por Dolby B integrado)'),
  },
  validationTargets: {
    publishedFreqMinHz: param(40, 'APPROXIMATION', 'Límite inferior estimado a 3¾ ips (valor aproximado heredado; pendiente hoja técnica/medición)'),
    publishedFreqMaxHz: param(10000, 'APPROXIMATION', 'Límite superior estimado en cinta Type II a 3¾ ips (~10 kHz aproximado; pendiente hoja técnica/medición)'),
    publishedFreqToleranceDb: param(3, 'APPROXIMATION', 'Tolerancia ±3 dB estándar de medición en cinta'),
    publishedThdPercentAt315Hz0Vu: param(1.8, 'APPROXIMATION', 'Distorsión armónica total estimada a 0 VU (pendiente hoja técnica)'),
    publishedSnrDb: param(61, 'APPROXIMATION', 'SNR aproximado en cinta Type II con Dolby B integrado (pendiente especificación oficial)'),
    publishedSnrDbxIhfADb: param(null, 'NOT_APPLICABLE', 'El CATE 144 no posee DBX Type II integrado'),
  },
};

export const TEAC_144_HARDWARE_CONFIG: PortastudioHardwareConfig = {
  identity: {
    machineId: 'teac-144',
    displayName: TEAC_144_CAPABILITIES.displayName,
    shortName: 'CATE 144',
    manufacturer: 'CATE',
    releaseYear: TEAC_144_CAPABILITIES.releaseYear,
    implementationStatus: 'full-dsp',
  },
  tapeSpeed: {
    nominalSpeedIps: TEAC_144_CONFIG.transport.nominalSpeedIps.value,
    nominalSpeedCmPerSec: TEAC_144_CONFIG.transport.nominalSpeedCmPerSec.value,
    nominalSpeedMetersPerSec: TEAC_144_CASSETTE_FORMAT.nominalSpeedMetersPerSec,
  },
  cassette: {
    supportedFormats: ['tascam-244-special-4-track'],
    defaultFormatSpec: TEAC_144_CASSETTE_FORMAT,
    supportedLengths: ['C-60', 'C-90'],
    defaultLengthCode: 'C-60',
    recommendedFormulations: ['tdk-sa', 'maxell-udxl-ii'],
  },
  transport: TEAC_144_CONFIG.transport,
  heads: TEAC_144_CONFIG.heads,
  tapeStage: TEAC_144_CONFIG.tapeStage,
  bias: TEAC_144_CONFIG.bias,
  preamp: TEAC_144_CONFIG.preamp,
  equalizer: {
    topology: 'two-band-shelving',
    ...TEAC_144_CONFIG.equalizer,
  },
  noiseReduction: {
    system: 'dolby-b',
    type: TEAC_144_CONFIG.noiseReduction.type,
    enabledByDefault: true,
    switchable: false,
    encoderCount: TEAC_144_CONFIG.noiseReduction.encoderCount,
    decoderCount: TEAC_144_CONFIG.noiseReduction.decoderCount,
    measuredCurveCalibration: TEAC_144_CONFIG.noiseReduction.measuredCurveCalibration,
  },
  busesAndInserts: {
    auxFormat: 'mono',
    machineBuses: TEAC_144_MACHINE_BUSES,
    insertionPoints: TEAC_144_CAPABILITIES.insertionPoints,
  },
  recording: {
    supportedModes: ['sync'],
    defaultMode: 'sync',
    maxSimultaneousRecordings: TEAC_144_CAPABILITIES.maxSimultaneousRecordings,
    maxBouncesPerSession: 3,
    requireFourChannelPreErase: false,
    resolveRouting: resolveTeac144RecordingRouting,
  },
  controls: {
    hasPitchControl: true,
    hasZeroReturn: false,
    hasDirectAccessJacks: false,
    hasDedicatedTapeCueMixer: false,
    hasDbxSwitch: false,
    hasFourChannelRecMode: false,
    meterType: 'vu-mechanical',
    channelCount: TEAC_144_CAPABILITIES.channelCount,
    trackCount: TEAC_144_CAPABILITIES.trackCount,
  },
  capabilities: TEAC_144_CAPABILITIES,
  validationTargets: TEAC_144_CONFIG.validationTargets,
};
