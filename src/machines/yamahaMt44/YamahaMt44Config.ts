import type { CassetteFormatSpec } from '../../cassette/CassetteFormat';
import { YAMAHA_MT44_HEAD_PROFILE } from '../../dsp/heads/YamahaMt44HeadStage';
import { CalibratedParam, param } from '../Machine';
import type {
  BiasHardwareConfig,
  HeadHardwareConfig,
  NoiseReductionHardwareConfig,
  TapeSpeedHardwareConfig,
  TapeStageHardwareConfig,
  TransportHardwareConfig,
} from '../MachineHardwareConfig';

/**
 * Especificaciones de formato de cassette soportadas por el Yamaha MT44 (1983).
 * Ambos operan a velocidad estándar de Compact Cassette: 4.75 cm/s (0.0475 m/s, 1-7/8 ips).
 * Un cassette C-60 ofrece 30 minutos por cara (1800 s × 0.0475 m/s = 85.5 m);
 * un C-90 ofrece 45 minutos por cara (2700 s × 0.0475 m/s = 128.25 m).
 */
export const YAMAHA_MT44_FOUR_TRACK_CASSETTE_FORMAT: CassetteFormatSpec = {
  formatId: 'compact-cassette-4track-1875',
  mediumFamily: 'compact-cassette',
  tapeWidthMm: 3.81,
  trackCount: 4,
  unidirectional: true,
  nominalSpeedMetersPerSec: 0.0475, // 4.75 cm/s (VERIFIED)
  tapeThicknessMeters: 0.000015, // APPROXIMATION: ~15 µm cinta CrO2 Type II
  hubRadiusMeters: 0.011, // APPROXIMATION: radio de núcleo estándar Compact Cassette (~11 mm)
  physicalLengthMeters: {
    'C-60': 85.5, // 30 min × 60 s × 0.0475 m/s
    'C-90': 128.25, // 45 min × 60 s × 0.0475 m/s
  },
  nominalDurationMinutes: {
    'C-60': 30,
    'C-90': 45,
  },
};

export const YAMAHA_MT44_STEREO_CASSETTE_FORMAT: CassetteFormatSpec = {
  formatId: 'conventional-stereo-cassette',
  mediumFamily: 'compact-cassette',
  tapeWidthMm: 3.81,
  trackCount: 2,
  unidirectional: false,
  nominalSpeedMetersPerSec: 0.0475, // 4.75 cm/s (VERIFIED)
  tapeThicknessMeters: 0.000015, // APPROXIMATION: ~15 µm cinta CrO2 Type II
  hubRadiusMeters: 0.011, // APPROXIMATION
  physicalLengthMeters: {
    'C-60': 85.5,
    'C-90': 128.25,
  },
  nominalDurationMinutes: {
    'C-60': 30,
    'C-90': 45,
  },
};

export interface YamahaMt44DspCalibration {
  /** Puntos de calibración del modelo equivalente de bias AC 85 kHz (sin tono audible PCM). */
  readonly biasLinearizationGain: CalibratedParam<number>;
  readonly biasHfSelfErasureScale: CalibratedParam<number>;
  /** Atenuación residual del cabezal de borrado Ferrita (objetivo > 70 dB; -76 dB nominal). */
  readonly ferriteEraseResidualDb: CalibratedParam<number>;
  /** Escala de ruido magnético CrO2 Type II a 4.75 cm/s calibrada para ~55 dB SNR sin Dolby. */
  readonly baseMagneticNoiseRmsInternal: CalibratedParam<number>;
  /** Ruido residual del amplificador de grabación + oscilador bias durante REC MUTE. */
  readonly recMuteCircuitNoiseRmsInternal: CalibratedParam<number>;
  /** Nivel interno de saturación MOL (graves/medios) para CrO2 70 µs a 4.75 cm/s. */
  readonly molSaturationThresholdInternal: CalibratedParam<number>;
  /** Nivel interno de saturación SOL (agudos) para CrO2 70 µs a 4.75 cm/s. */
  readonly solSaturationThresholdInternal: CalibratedParam<number>;
  /** Asimetría armónica par/impar de la magnetización + cabezal Hard Permalloy. */
  readonly magneticAsymmetry: CalibratedParam<number>;
  /** Memoria de histéresis magnética (curva exacta PENDING, modelo prototipo APPROXIMATION). */
  readonly hysteresisMemory: CalibratedParam<number>;
  /** Profundidad de modulación de intermodulación / ruido de modulación dependiente de señal. */
  readonly modulationNoiseDepth: CalibratedParam<number>;
  /** Envejecimiento de la cinta (factor de retención HF y coercitividad). */
  readonly tapeAgingRetentionFactor: CalibratedParam<number>;
  /** Curvas completas de histéresis magnética medidas en banco. */
  readonly measuredMagneticHysteresisCurves: CalibratedParam<null>;
  /** Curvas completas REC/PB medidas en banco para unidad Yamaha MT44 original. */
  readonly measuredRecPbCurves: CalibratedParam<null>;
  /** Espectro exacto de hiss medido en banco para MT44 con CrO2 70 µs. */
  readonly measuredHissSpectrum: CalibratedParam<null>;
}

export interface YamahaMt44RecorderSpec {
  readonly modelId: 'yamaha-mt44';
  readonly displayName: string;
  readonly manufacturer: string;
  readonly releaseYear: CalibratedParam<number>;
  readonly transportMechanism: CalibratedParam<string>;
  readonly dolbyIcFamily: CalibratedParam<string>;
  readonly tapeSpeed: TapeSpeedHardwareConfig;
  readonly transport: TransportHardwareConfig;
  readonly heads: HeadHardwareConfig;
  readonly tapeStage: TapeStageHardwareConfig;
  readonly bias: BiasHardwareConfig;
  readonly noiseReduction: NoiseReductionHardwareConfig;
  readonly io: {
    readonly lineInCount: CalibratedParam<number>;
    readonly lineInImpedanceOhms: CalibratedParam<number>;
    readonly lineInNominalDb: CalibratedParam<number>;
    readonly lineOutCount: CalibratedParam<number>;
    readonly lineOutImpedanceOhms: CalibratedParam<number>;
    readonly lineOutNominalDb: CalibratedParam<number>;
  };
  readonly performance: {
    readonly freqMinHz: CalibratedParam<number>;
    readonly freqMaxHz: CalibratedParam<number>;
    readonly freqToleranceDb: CalibratedParam<number>;
    readonly thdMaxPercentAtNominal: CalibratedParam<number>;
    readonly channelSeparationMinDb: CalibratedParam<number>;
    readonly erasureMinDb: CalibratedParam<number>;
    readonly snrNoDolbyDb: CalibratedParam<number>;
    readonly snrDolbyBDb: CalibratedParam<number>;
    readonly snrDolbyCDb: CalibratedParam<number>;
    readonly rewindTimeC60Seconds: CalibratedParam<number>;
  };
  readonly metering: {
    readonly type: CalibratedParam<'fast-led-bar'>;
    readonly greenMinDb: CalibratedParam<number>;
    readonly greenMaxDb: CalibratedParam<number>;
    readonly redMinDb: CalibratedParam<number>;
    readonly redMaxDb: CalibratedParam<number>;
    readonly segmentThresholdsDb: CalibratedParam<readonly number[]>;
    readonly attackMs: CalibratedParam<number>;
    readonly releaseMs: CalibratedParam<number>;
  };
  readonly dspCalibration: YamahaMt44DspCalibration;
}

/**
 * Especificación técnica y matriz de calibración del Yamaha MT44 (1983).
 * Separa estrictamente especificaciones verificadas (VERIFIED) de aproximaciones
 * (APPROXIMATION) y datos pendientes de medición física (PENDING).
 */
export const YAMAHA_MT44_CONFIG: YamahaMt44RecorderSpec = {
  modelId: 'yamaha-mt44',
  displayName: 'Yamaha MT44 Multitrack Cassette Recorder',
  manufacturer: 'Yamaha',
  releaseYear: param(
    1983,
    'VERIFIED',
    'Documentación histórica, publicidad y reseñas contemporáneas de la Yamaha Producer Series (1983)'
  ),
  transportMechanism: param(
    'CM270A',
    'VERIFIED',
    'Manual técnico Yamaha MT44: mecanismo de transporte CM270A con motor DC servo, volante, correa y solenoides'
  ),
  dolbyIcFamily: param(
    'NE652 / NE654',
    'VERIFIED',
    'Esquemático / documentación Yamaha MT44: circuitos integrados Dolby B/C NE652 / NE654'
  ),
  tapeSpeed: {
    nominalSpeedIps: 1.875,
    nominalSpeedCmPerSec: 4.75,
    nominalSpeedMetersPerSec: 0.0475,
  },
  transport: {
    nominalSpeedIps: param(1.875, 'VERIFIED', 'Yamaha MT44: velocidad estándar Compact Cassette (1-7/8 ips / 4.75 cm/s)'),
    nominalSpeedCmPerSec: param(4.75, 'VERIFIED', 'Yamaha MT44 spec: 4.75 cm/s'),
    pitchRangeFraction: param(0.10, 'VERIFIED', 'Yamaha MT44 spec: control de PITCH ±10 %'),
    motorCount: param(1, 'APPROXIMATION', 'Transporte CM270A con motor DC servo principal + solenoides de control'),
    wowFlutterPeakDinPercent: param(
      0.11,
      'APPROXIMATION',
      'Conversión aproximada DIN pico a partir de especificación WRMS 0.06 %'
    ),
    wowFlutterRmsJisPercent: param(0.06, 'VERIFIED', 'Yamaha MT44 spec: Wow & Flutter 0.06 % WRMS'),
    standardSpeed1875Ips: param(1.875, 'VERIFIED', 'Velocidad única nominal 4.75 cm/s (1-7/8 ips)'),
    capstanRampSeconds: param(0.09, 'APPROXIMATION', 'Rampa de arranque del servo capstan + volante CM270A'),
    // 85.5 m / 90 s = 0.95 m/s -> 0.95 / 0.0475 = 20.0x; compensando rampas de aceleración/frenado ≈ 20.4x
    shuttleMaxSpeedMultiplier: param(
      20.4,
      'APPROXIMATION',
      'Calibrado para rebobinado C-60 (85.5 m) en ~90 segundos (especificación VERIFIED: 90 s)'
    ),
    shuttleAccelMetersPerSec2: param(
      0.85,
      'APPROXIMATION',
      'Aceleración y frenado de carrete del transporte CM270A'
    ),
    headActuationSeconds: param(
      0.065,
      'APPROXIMATION',
      'Tiempo de acoplamiento del puente de cabezales accionado por solenoides CM270A'
    ),
  },
  heads: {
    recPlayMaterial: YAMAHA_MT44_HEAD_PROFILE.recPlayCoreMaterial,
    eraseMaterial: YAMAHA_MT44_HEAD_PROFILE.eraseHeadMaterial,
    tapeEqMicroseconds: YAMAHA_MT44_HEAD_PROFILE.tapeEqMicroseconds,
    effectiveGapMeters: YAMAHA_MT44_HEAD_PROFILE.documentedGapLengthMeters,
    documentedGapLengthMeters: YAMAHA_MT44_HEAD_PROFILE.documentedGapLengthMeters,
    prototypeGapMeters: YAMAHA_MT44_HEAD_PROFILE.prototypeEffectiveGapMeters,
    eraseToRecGapMeters: YAMAHA_MT44_HEAD_PROFILE.eraseToRecGapMeters,
    crosstalkFloorDb: param(
      -54,
      'APPROXIMATION',
      'Calibrado por debajo de -50 dB para cumplir separación entre pistas > 50 dB (VERIFIED); variación por frecuencia APPROXIMATION'
    ),
    headBumpFreqHz: YAMAHA_MT44_HEAD_PROFILE.headBumpFreqHz,
    headBumpGainDb: YAMAHA_MT44_HEAD_PROFILE.headBumpGainDb,
    headBumpQ: YAMAHA_MT44_HEAD_PROFILE.headBumpQ,
    nominalAzimuthLossDb: YAMAHA_MT44_HEAD_PROFILE.nominalAzimuthLossDb,
    azimuthSensitivityScale: YAMAHA_MT44_HEAD_PROFILE.azimuthSensitivityScale,
    coilInductanceHenries: YAMAHA_MT44_HEAD_PROFILE.coilInductanceHenries,
    dcResistanceOhms: YAMAHA_MT44_HEAD_PROFILE.dcResistanceOhms,
    parasiticSelfResonanceHz: YAMAHA_MT44_HEAD_PROFILE.parasiticSelfResonanceHz,
    recordCoreLossCornerHz: YAMAHA_MT44_HEAD_PROFILE.recordCoreLossCornerHz,
    playbackCoreLossCornerHz: YAMAHA_MT44_HEAD_PROFILE.playbackCoreLossCornerHz,
  },
  tapeStage: {
    hfSplitterHz: param(3400, 'APPROXIMATION', 'Cruce MOL/SOL para cinta CrO2 70 µs a 4.75 cm/s'),
    playbackEqCornerHz: param(2274, 'VERIFIED', 'Constante de tiempo de reproducción 70 µs (f = 1 / (2π · 70 µs) ≈ 2274 Hz)'),
    playbackEqShelfDb: param(4.2, 'APPROXIMATION', 'Compensación de pérdidas de entrehierro y espaciado a 4.75 cm/s'),
    solDriveScale: param(1.38, 'APPROXIMATION', 'Compresión SOL en agudos a 4.75 cm/s en cinta CrO2'),
    noiseScale: param(1.0, 'APPROXIMATION', 'Factor nominal de ruido magnético CrO2 del MT44'),
    hysteresisMemory: param(0.11, 'APPROXIMATION', 'Memoria de histéresis magnética (curvas exactas PENDING)'),
    imModulationDepth: param(0.06, 'APPROXIMATION', 'Modulación HF por flujo LF y ruido de modulación'),
  },
  bias: {
    oscillatorFrequencyHz: param(85000, 'VERIFIED', 'Yamaha MT44 spec: oscilador de bias AC a 85 kHz'),
    recommendedTapeType: param('CrO2 / Type II (70 µs)', 'VERIFIED', 'Yamaha MT44 spec: cinta CrO2 Type II, 70 µs'),
  },
  noiseReduction: {
    system: 'dolby-b-c',
    type: param('Dolby B / Dolby C (switchable OFF / B / C)', 'VERIFIED', 'Yamaha MT44 spec: Dolby B y Dolby C mediante NE652 / NE654'),
    enabledByDefault: false,
    switchable: true,
    encoderCount: param(4, 'VERIFIED', '4 canales independientes de grabación en MT44'),
    decoderCount: param(4, 'VERIFIED', '4 canales independientes de reproducción en MT44'),
    measuredCurveCalibration: param(
      null,
      'PENDING',
      'Curvas medidas exactas del circuito NE652/NE654 en chasis MT44 pendientes de medición'
    ),
  },
  io: {
    lineInCount: param(4, 'VERIFIED', 'Yamaha MT44 spec: 4 entradas LINE IN independientes'),
    lineInImpedanceOhms: param(50000, 'VERIFIED', 'Yamaha MT44 spec: impedancia LINE IN 50 kΩ'),
    lineInNominalDb: param(-10, 'VERIFIED', 'Yamaha MT44 spec: nivel nominal LINE IN ≈ -10 dB'),
    lineOutCount: param(4, 'VERIFIED', 'Yamaha MT44 spec: 4 salidas LINE OUT independientes'),
    lineOutImpedanceOhms: param(2500, 'VERIFIED', 'Yamaha MT44 spec: impedancia LINE OUT 2.5 kΩ'),
    lineOutNominalDb: param(-10, 'VERIFIED', 'Yamaha MT44 spec: nivel nominal LINE OUT ≈ -10 dB'),
  },
  performance: {
    freqMinHz: param(40, 'VERIFIED', 'Yamaha MT44 spec: respuesta REC/PB 40 Hz–14 kHz ±3 dB'),
    freqMaxHz: param(14000, 'VERIFIED', 'Yamaha MT44 spec: respuesta REC/PB 40 Hz–14 kHz ±3 dB'),
    freqToleranceDb: param(3.0, 'VERIFIED', 'Yamaha MT44 spec: tolerancia ±3 dB'),
    thdMaxPercentAtNominal: param(1.0, 'VERIFIED', 'Yamaha MT44 spec: THD < 1 % a nivel nominal'),
    channelSeparationMinDb: param(50, 'VERIFIED', 'Yamaha MT44 spec: separación entre canales > 50 dB'),
    erasureMinDb: param(70, 'VERIFIED', 'Yamaha MT44 spec: relación de borrado > 70 dB'),
    snrNoDolbyDb: param(55, 'VERIFIED', 'Yamaha MT44 spec: SNR 55 dB sin Dolby'),
    snrDolbyBDb: param(63, 'VERIFIED', 'Yamaha MT44 spec: SNR 63 dB con Dolby B'),
    snrDolbyCDb: param(67, 'VERIFIED', 'Yamaha MT44 spec: SNR 67 dB con Dolby C'),
    rewindTimeC60Seconds: param(90, 'VERIFIED', 'Yamaha MT44 spec: tiempo de rebobinado C-60 = 90 segundos'),
  },
  metering: {
    type: param('fast-led-bar', 'VERIFIED', 'Yamaha MT44 spec: 4 medidores rápidos tipo LED por pista'),
    greenMinDb: param(-20, 'VERIFIED', 'Yamaha MT44 spec: zona verde de -20 dB a -3 dB'),
    greenMaxDb: param(-3, 'VERIFIED', 'Yamaha MT44 spec: zona verde de -20 dB a -3 dB'),
    redMinDb: param(0, 'VERIFIED', 'Yamaha MT44 spec: zona roja de 0 dB a +6 dB'),
    redMaxDb: param(6, 'VERIFIED', 'Yamaha MT44 spec: zona roja de 0 dB a +6 dB'),
    segmentThresholdsDb: param(
      [-20, -15, -10, -7, -5, -3, 0, 3, 6] as const,
      'APPROXIMATION',
      'Escalado de segmentos internos entre extremos verificados (-20..-3 dB verde, 0..+6 dB rojo)'
    ),
    attackMs: param(0.8, 'APPROXIMATION', 'Ataque rápido de detector pico LED (~0.8 ms, mucho más rápido que VU)'),
    releaseMs: param(140, 'APPROXIMATION', 'Caída controlada de visualización LED (~140 ms)'),
  },
  dspCalibration: {
    biasLinearizationGain: param(
      1.0,
      'APPROXIMATION',
      'Factor de linealización por corriente de bias AC 85 kHz sobre la curva magnética CrO2'
    ),
    biasHfSelfErasureScale: param(
      1.0,
      'APPROXIMATION',
      'Sensibilidad de auto-borrado HF inducido por sobre-excitación de bias/flujo a 4.75 cm/s'
    ),
    ferriteEraseResidualDb: param(
      -76,
      'APPROXIMATION',
      'Borrado del cabezal de ferrita calibrado en -76 dB (cumple especificación VERIFIED > 70 dB)'
    ),
    // Nivel nominal de referencia interno: 0 VU = NOMINAL_0VU_INTERNAL (0.1 pico -> 0.07071 RMS).
    // Para SNR = 55 dB respecto a 0.07071 RMS: noiseRms = 0.07071 * 10^(-55/20) ≈ 0.0001257.
    baseMagneticNoiseRmsInternal: param(
      0.000126,
      'APPROXIMATION',
      'Piso de ruido magnético + cabezal calibrado para ~55 dB SNR sin Dolby respecto a nominal -10 dB'
    ),
    recMuteCircuitNoiseRmsInternal: param(
      0.000038,
      'APPROXIMATION',
      'Ruido residual de amplificador de grabación y bias AC 85 kHz durante REC MUTE (silencio físico sobre cinta)'
    ),
    molSaturationThresholdInternal: param(
      0.38,
      'APPROXIMATION',
      'Umbral MOL CrO2 calibrado para THD < 1 % a 0 dB nominal y saturación progresiva sobre +3/+6 dB'
    ),
    solSaturationThresholdInternal: param(
      0.125,
      'APPROXIMATION',
      'Umbral SOL HF CrO2 a 4.75 cm/s (~9.6 dB bajo MOL; compresión realista de agudos con el nivel)'
    ),
    magneticAsymmetry: param(
      0.045,
      'APPROXIMATION',
      'Asimetría magnética moderada que aporta armónicos pares e impares realistas (< 1 % THD a nivel nominal)'
    ),
    hysteresisMemory: param(
      0.11,
      'APPROXIMATION',
      'Memoria de histéresis magnética aproximada (curva real PENDING)'
    ),
    modulationNoiseDepth: param(
      0.0032,
      'APPROXIMATION',
      'Ruido de modulación inducido por señal sobre óxido CrO2'
    ),
    tapeAgingRetentionFactor: param(
      1.0,
      'APPROXIMATION',
      'Factor de retención HF/coercitividad para envejecimiento de cinta (1.0 = cinta nueva)'
    ),
    measuredMagneticHysteresisCurves: param(
      null,
      'PENDING',
      'Curvas exactas de histéresis magnética B-H del cabezal/cinta MT44 pendientes de medición'
    ),
    measuredRecPbCurves: param(
      null,
      'PENDING',
      'Curvas REC/PB completas a -20 / -10 / 0 dB medidas en banco pendientes'
    ),
    measuredHissSpectrum: param(
      null,
      'PENDING',
      'Espectro exacto de ruido de fondo (hiss) en cinta CrO2 del MT44 pendiente de medición'
    ),
  },
};
