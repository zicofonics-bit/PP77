import type { CassetteFormatSpec } from '../../cassette/CassetteFormat';
import { CLARION_XD5500_HEAD_PROFILE } from '../../dsp/heads/ClarionXd5500HeadStage';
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
 * Formato de cassette multipista del Clarion XD-5500 (1983):
 * Compact Cassette de 4 pistas unidireccional a doble velocidad fija 3¾ ips (9,525 cm/s).
 * C-60 = 15 minutos, C-90 = 22,5 minutos (85,725 m / 128,5875 m).
 */
export const CLARION_XD5500_CASSETTE_FORMAT: CassetteFormatSpec = {
  formatId: 'tascam-244-special-4-track',
  mediumFamily: 'compact-cassette',
  tapeWidthMm: 3.81,
  trackCount: 4,
  unidirectional: true,
  nominalSpeedMetersPerSec: 0.09525, // 3-3/4 ips = 9.525 cm/s (VERIFIED E&MM June 1983)
  tapeThicknessMeters: 0.000015, // APPROXIMATION: ~15 µm cinta Type II
  hubRadiusMeters: 0.011, // APPROXIMATION: radio de núcleo Compact Cassette (~11 mm)
  physicalLengthMeters: {
    'C-60': 85.725,
    'C-90': 128.5875,
  },
  nominalDurationMinutes: {
    'C-60': 15,
    'C-90': 22.5,
  },
};

/**
 * Formato de cassette estéreo convencional del deck maestro integrado en Clarion XA-5500 (1983):
 * Velocidad conmutable 1⅞ ips (4,7625 cm/s) / 3¾ ips (9,525 cm/s), 2 canales estéreo.
 */
export const CLARION_XA5500_STEREO_CASSETTE_FORMAT: CassetteFormatSpec = {
  formatId: 'conventional-stereo-cassette',
  mediumFamily: 'compact-cassette',
  tapeWidthMm: 3.81,
  trackCount: 2,
  unidirectional: false,
  nominalSpeedMetersPerSec: 0.047625, // 1-7/8 ips nominal
  tapeThicknessMeters: 0.000015,
  hubRadiusMeters: 0.011,
  physicalLengthMeters: {
    'C-60': 85.725, // 30 min por cara a 1-7/8 ips / 15 min a 3-3/4 ips
    'C-90': 128.5875, // 45 min por cara a 1-7/8 ips / 22,5 min a 3-3/4 ips
  },
  nominalDurationMinutes: {
    'C-60': 30,
    'C-90': 45,
  },
};

export interface Clarion5500SystemSpec {
  readonly modelId: 'clarion-5500';
  readonly displayName: string;
  readonly manufacturer: string;
  readonly releaseYear: CalibratedParam<number>;
  readonly ukDistributor: CalibratedParam<string>;
  readonly xd5500: {
    readonly marketingTitle: CalibratedParam<string>;
    readonly headArchitecture: CalibratedParam<string>;
    readonly powerConsumptionWatts: CalibratedParam<number>;
    readonly tapeSpeed: TapeSpeedHardwareConfig;
    readonly transport: TransportHardwareConfig;
    readonly heads: HeadHardwareConfig;
    readonly tapeStage: TapeStageHardwareConfig;
    readonly bias: BiasHardwareConfig;
    readonly noiseReduction: NoiseReductionHardwareConfig;
    readonly lowGainAttenuationDb: CalibratedParam<number>;
    readonly ffRewAudibleMonitorGain: CalibratedParam<number>;
    readonly ferriteEraseResidualDb: CalibratedParam<number>;
    readonly dolbyIcFamily: CalibratedParam<string | null>;
    readonly ledMeterSegments: CalibratedParam<number>;
    readonly ledSegmentThresholdsDb: CalibratedParam<readonly number[]>;
  };
  readonly xa5500: {
    readonly marketingTitle: CalibratedParam<string>;
    readonly graphicEqCenterFreqsHz: CalibratedParam<readonly [number, number, number, number, number, number, number]>;
    readonly graphicEqRangeDb: CalibratedParam<number>;
    readonly bassShelfCornerHz: CalibratedParam<number>;
    readonly trebleShelfCornerHz: CalibratedParam<number>;
    readonly channelEqRangeDb: CalibratedParam<number>;
    readonly echo2FixedDelayMs: CalibratedParam<number>;
    readonly echo2FixedRepeat: CalibratedParam<number>;
    readonly echoLowPassHz: CalibratedParam<number>;
    readonly rhythmPresetCount: CalibratedParam<number>;
    readonly stereoDeckPitchRangeFraction: CalibratedParam<number>;
    readonly mpxFilterNotchHz: CalibratedParam<number>;
    readonly apcMaxPrograms: CalibratedParam<number>;
    readonly apcSilenceThresholdDb: CalibratedParam<number>;
    readonly apcMinGapSeconds: CalibratedParam<number>;
    readonly recMuteCircuitNoiseRmsInternal: CalibratedParam<number>;
    readonly amplifierTotalWatts: CalibratedParam<number>;
    readonly xs5500SpeakerImpedanceOhms: CalibratedParam<number>;
    readonly xs5500LowCornerHz: CalibratedParam<number>;
    readonly xs5500HighRolloffHz: CalibratedParam<number>;
  };
}

/**
 * Especificación técnica y matriz de calibración histórica del sistema
 * Clarion XD-5500 + XA-5500 (1983).
 * Fuentes primarias: E&MM Junio 1983, Music UK Mayo 1983, folletos Clarion 1983.
 * No importa prestaciones de la revisión posterior XA-5600 / XA-5600A de 1984.
 */
export const CLARION_5500_CONFIG: Clarion5500SystemSpec = {
  modelId: 'clarion-5500',
  displayName: 'Clarion XD-5500 + XA-5500 (1983)',
  manufacturer: 'Clarion',
  releaseYear: param(
    1983,
    'VERIFIED',
    'Presentación comercial documentada en reseñas E&MM (junio 1983) y Music UK (mayo 1983)'
  ),
  ukDistributor: param(
    'Rose-Morris',
    'VERIFIED',
    'Distribución británica documentada en prensa musical de 1983'
  ),
  xd5500: {
    marketingTitle: param(
      '4-Channel Sound Create Machine',
      'VERIFIED',
      'Denominación original del panel del Clarion XD-5500'
    ),
    headArchitecture: param(
      '2-Head System (Combined 4-Track REC/PB + Independent Erase)',
      'VERIFIED',
      'Reseña E&MM junio 1983: arquitectura de 2 cabezales con cabezal combinado REC/PLAY y cabezal de borrado independiente (sin simul-sync)'
    ),
    powerConsumptionWatts: param(
      30,
      'VERIFIED',
      'Consumo eléctrico declarado del XD-5500: 30 W'
    ),
    tapeSpeed: {
      nominalSpeedIps: 3.75,
      nominalSpeedCmPerSec: 9.525,
      nominalSpeedMetersPerSec: 0.09525,
    },
    transport: {
      nominalSpeedIps: param(3.75, 'VERIFIED', 'XD-5500: doble velocidad nominal fija 3¾ ips'),
      nominalSpeedCmPerSec: param(9.525, 'VERIFIED', 'XD-5500: 9,525 cm/s'),
      pitchRangeFraction: param(0.10, 'VERIFIED', 'Deslizador Pitch/Speed con punto central nominal y ±10 %'),
      motorCount: param(2, 'APPROXIMATION', 'Transporte lógico controlado electrónicamente'),
      wowFlutterPeakDinPercent: param(0.08, 'APPROXIMATION', 'Estimado a 3¾ ips para transporte lógico de 1983'),
      wowFlutterRmsJisPercent: param(0.05, 'APPROXIMATION', 'WRMS estimado a 3¾ ips'),
      standardSpeed1875Ips: param(null, 'NOT_APPLICABLE', 'El XD-5500 opera únicamente a doble velocidad 3¾ ips'),
      capstanRampSeconds: param(0.085, 'APPROXIMATION', 'Arranque lógico del volante capstan'),
      shuttleMaxSpeedMultiplier: param(19.5, 'APPROXIMATION', 'Velocidad de bobinado lógico FF/REW'),
      shuttleAccelMetersPerSec2: param(1.05, 'APPROXIMATION', 'Rampa de aceleración/frenado lógico'),
      headActuationSeconds: param(0.055, 'APPROXIMATION', 'Acoplamiento lógico de puente de 2 cabezales'),
    },
    heads: {
      recPlayMaterial: param(
        'No confirmado (cabezal combinado REC/PLAY de 4 pistas)',
        'PENDING',
        'Fabricante original, material del núcleo y piezas polares pendientes de manual de servicio primario del Clarion XD-5500 (no asumidos)'
      ),
      eraseMaterial: param(
        'No confirmado (cabezal independiente de borrado)',
        'PENDING',
        'Material y composición del cabezal independiente de borrado pendientes de manual de servicio primario'
      ),
      tapeEqMicroseconds: param(
        70,
        'VERIFIED',
        'Ecualización 70 µs estándar en multipista de doble velocidad (implementada en MagneticTapeStage, no duplicada en el cabezal)'
      ),
      effectiveGapMeters: param(
        null,
        'PENDING',
        'Ancho físico exacto del entrehierro del cabezal REC/PLAY no confirmado en fuentes primarias'
      ),
      prototypeGapMeters: CLARION_XD5500_HEAD_PROFILE.prototypeEffectiveGapMeters,
      eraseToRecGapMeters: CLARION_XD5500_HEAD_PROFILE.eraseToRecGapMeters,
      crosstalkFloorDb: param(
        -68,
        'APPROXIMATION',
        'Nivel operativo DSP entre pistas adyacentes (−68 dB); la medición publicada de equipo completo para el Clarion XD5 en One Two Testing (junio 1984) es ~−60 dB (no es medición aislada del cabezal)'
      ),
      headBumpFreqHz: CLARION_XD5500_HEAD_PROFILE.headBumpFreqHz,
      headBumpGainDb: CLARION_XD5500_HEAD_PROFILE.headBumpGainDb,
      headBumpQ: CLARION_XD5500_HEAD_PROFILE.headBumpQ,
      nominalAzimuthLossDb: CLARION_XD5500_HEAD_PROFILE.nominalAzimuthLossDb,
      azimuthSensitivityScale: CLARION_XD5500_HEAD_PROFILE.azimuthSensitivityScale,
      documentedGapLengthMeters: CLARION_XD5500_HEAD_PROFILE.documentedGapLengthMeters,
      coilInductanceHenries: CLARION_XD5500_HEAD_PROFILE.coilInductanceHenries,
      dcResistanceOhms: CLARION_XD5500_HEAD_PROFILE.dcResistanceOhms,
      parasiticSelfResonanceHz: CLARION_XD5500_HEAD_PROFILE.parasiticSelfResonanceHz,
      corePermeabilityRelative: param(
        null,
        'PENDING',
        'Permeabilidad relativa del núcleo pendiente de documentación primaria'
      ),
      coreLaminationGeometry: param(
        null,
        'PENDING',
        'Geometría de laminación y dimensiones exactas de las 4 pistas pendientes de documentación primaria'
      ),
      recordCoreLossCornerHz: CLARION_XD5500_HEAD_PROFILE.recordCoreLossCornerHz,
      playbackCoreLossCornerHz: CLARION_XD5500_HEAD_PROFILE.playbackCoreLossCornerHz,
    },
    tapeStage: {
      hfSplitterHz: param(4200, 'APPROXIMATION', 'División MOL/SOL a doble velocidad 3¾ ips'),
      playbackEqCornerHz: param(2274, 'VERIFIED', 'Constante 70 µs = 2274 Hz'),
      playbackEqShelfDb: param(3.4, 'APPROXIMATION', 'Compensación de pérdidas a 3¾ ips'),
      solDriveScale: param(1.08, 'APPROXIMATION', 'Compresión SOL moderada a doble velocidad'),
      noiseScale: param(0.92, 'APPROXIMATION', 'Factor nominal de ruido magnético a 3¾ ips'),
      hysteresisMemory: param(0.10, 'APPROXIMATION', 'Memoria magnética de histéresis'),
      imModulationDepth: param(0.05, 'APPROXIMATION', 'Modulación HF por flujo LF'),
    },
    bias: {
      oscillatorFrequencyHz: param(null, 'PENDING', 'Frecuencia exacta del oscilador de bias no publicada en reseñas'),
      recommendedTapeType: param('High Bias CrO2 / Type II (70 µs)', 'APPROXIMATION', 'Cinta Type II recomendada'),
    },
    noiseReduction: {
      system: 'dolby-b',
      type: param('Dolby B NR (conmutable)', 'VERIFIED', 'XD-5500 incorpora reducción de ruido Dolby B conmutable'),
      enabledByDefault: true,
      switchable: true,
      encoderCount: param(4, 'VERIFIED', 'Codificación simultánea hasta en 4 pistas'),
      decoderCount: param(4, 'VERIFIED', 'Decodificación independiente en las 4 pistas'),
      measuredCurveCalibration: param(null, 'PENDING', 'Circuito integrado exacto Dolby B no identificado'),
    },
    lowGainAttenuationDb: param(
      -18,
      'APPROXIMATION',
      'Conmutador Low/Normal Gain por canal para adaptar micrófonos o fuentes de línea en jack ¼"'
    ),
    ffRewAudibleMonitorGain: param(
      0.16,
      'APPROXIMATION',
      'Señal residual audible de cinta durante FF y REW documentada en reseña E&MM 1983 (no es Cue/Review)'
    ),
    ferriteEraseResidualDb: param(
      -76,
      'APPROXIMATION',
      'Atenuación operativa residual del cabezal independiente de borrado antes de imprimir nueva señal (material del cabezal PENDING)'
    ),
    dolbyIcFamily: param(
      null,
      'PENDING',
      'Circuito integrado específico de Dolby B en XD-5500 sin identificar en fuentes primarias'
    ),
    ledMeterSegments: param(12, 'VERIFIED', 'Medidor LED de 12 segmentos por canal en XD-5500'),
    ledSegmentThresholdsDb: param(
      [-24, -20, -16, -12, -9, -6, -3, -1, 0, 2, 4, 6] as const,
      'APPROXIMATION',
      'Escala aproximada de 12 segmentos cubriendo rango dinámico de cinta multipista'
    ),
  },
  xa5500: {
    marketingTitle: param(
      'Hybrid Multi Mixing Machine',
      'VERIFIED',
      'Denominación original del Clarion XA-5500 (1983)'
    ),
    graphicEqCenterFreqsHz: param(
      [63, 160, 400, 1000, 2500, 6300, 16000] as const,
      'VERIFIED',
      'Ecualizador gráfico estéreo de 7 bandas documentado en XA-5500'
    ),
    graphicEqRangeDb: param(
      10,
      'VERIFIED',
      'Margen ±10 dB según especificación primaria E&MM junio 1983'
    ),
    bassShelfCornerHz: param(100, 'APPROXIMATION', 'Frecuencia aproximada de estantería Bass por canal'),
    trebleShelfCornerHz: param(10000, 'APPROXIMATION', 'Frecuencia aproximada de estantería Treble por canal'),
    channelEqRangeDb: param(12, 'APPROXIMATION', 'Recorrido nominal ±12 dB de Bass y Treble'),
    echo2FixedDelayMs: param(
      115,
      'APPROXIMATION',
      'Tiempo fijo calibrado de Echo 2 (slapback analógico no ajustable)'
    ),
    echo2FixedRepeat: param(
      0.34,
      'APPROXIMATION',
      'Realimentación fija de Echo 2'
    ),
    echoLowPassHz: param(
      3400,
      'APPROXIMATION',
      'Coloración pasa-bajos analógica BBD de la unidad de eco del XA-5500'
    ),
    rhythmPresetCount: param(
      8,
      'VERIFIED',
      'XA-5500 (1983): 8 ritmos analógicos fijos (no programables; sin secuenciador del XA-5600 de 1984)'
    ),
    stereoDeckPitchRangeFraction: param(
      0.15,
      'VERIFIED',
      'Control de Pitch ±15 % del deck estéreo integrado en XA-5500'
    ),
    mpxFilterNotchHz: param(
      19000,
      'VERIFIED',
      'Filtro MPX conmutable para supresión de tono piloto FM estéreo de 19 kHz antes de Dolby B'
    ),
    apcMaxPrograms: param(
      12,
      'VERIFIED',
      'Selector APC (Auto Program Control) de 12 posiciones para búsqueda por silencios'
    ),
    apcSilenceThresholdDb: param(
      -38,
      'APPROXIMATION',
      'Umbral de detección de silencio entre canciones para APC'
    ),
    apcMinGapSeconds: param(
      2.4,
      'APPROXIMATION',
      'Duración mínima de pausa entre temas detectada por APC (~2,4 s)'
    ),
    recMuteCircuitNoiseRmsInternal: param(
      0.000035,
      'APPROXIMATION',
      'Ruido residual de bias y amplificador de grabación durante Record Mute (nunca ceros digitales)'
    ),
    amplifierTotalWatts: param(
      30,
      'VERIFIED',
      'Amplificador de potencia estéreo integrado de 30 W totales'
    ),
    xs5500SpeakerImpedanceOhms: param(
      8,
      'VERIFIED',
      'Cajas acústicas opcionales Clarion XS-5500 de 3 vías y 8 Ω'
    ),
    xs5500LowCornerHz: param(
      78,
      'APPROXIMATION',
      'Caída en graves de gabinete compacto de 3 vías XS-5500 (solo salida de monitor/altavoces)'
    ),
    xs5500HighRolloffHz: param(
      16500,
      'APPROXIMATION',
      'Atenuación superior y presencia media de monitores pasivos XS-5500'
    ),
  },
};
