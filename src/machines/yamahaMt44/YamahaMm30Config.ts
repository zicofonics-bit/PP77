import { CalibratedParam, param } from '../Machine';
import type { EqualizerHardwareConfig, PreampHardwareConfig } from '../MachineHardwareConfig';

export const MM30_GRAPHIC_EQ_FREQUENCIES_HZ = [60, 150, 400, 1000, 2400, 6000, 15000] as const;

export interface YamahaMm30BbdConfig {
  readonly bbdIc: CalibratedParam<string>;
  readonly clockIc: CalibratedParam<string>;
  readonly companderIc: CalibratedParam<string>;
  readonly stageCount: CalibratedParam<number>;
  readonly minDelayMs: CalibratedParam<number>;
  readonly maxDelayMs: CalibratedParam<number>;
  readonly antiAliasCutoffHz: CalibratedParam<number>;
  readonly reconstructionCutoffHz: CalibratedParam<number>;
  readonly companderAttackMs: CalibratedParam<number>;
  readonly companderReleaseMs: CalibratedParam<number>;
  readonly bucketChargeCeilingInternal: CalibratedParam<number>;
  readonly chargeTransferLossPerStage: CalibratedParam<number>;
  readonly bbdNoiseFloorRmsInternal: CalibratedParam<number>;
  readonly maxFeedbackGain: CalibratedParam<number>;
  readonly measuredBbdBenchResponse: CalibratedParam<null>;
}

export interface YamahaMm30HardwareSpec {
  readonly modelId: 'yamaha-mm30';
  readonly displayName: string;
  readonly releaseYear: CalibratedParam<number>;
  readonly channelCount: CalibratedParam<number>;
  readonly stereoBusCount: CalibratedParam<number>;
  readonly preamp: PreampHardwareConfig;
  readonly channelTone: EqualizerHardwareConfig;
  readonly graphicEq: {
    readonly bandCount: CalibratedParam<number>;
    readonly centerFrequenciesHz: CalibratedParam<readonly number[]>;
    readonly gainRangeDb: CalibratedParam<number>;
    readonly bandQ: CalibratedParam<number>;
    readonly stereoLinked: CalibratedParam<boolean>;
  };
  readonly bbdEcho: YamahaMm30BbdConfig;
  readonly io: {
    readonly micLineNominalLineDb: CalibratedParam<number>;
    readonly micNominalDb: CalibratedParam<number>;
    readonly auxInNominalDb: CalibratedParam<number>;
    readonly tapeOutNominalDb: CalibratedParam<number>;
    readonly lineOutNominalDb: CalibratedParam<number>;
    readonly stereoOutNominalDb: CalibratedParam<number>;
  };
}

/**
 * Especificaciones técnicas del mezclador analógico Yamaha MM30 (1983),
 * parte integral del Yamaha Producer Series MT44 System.
 */
export const YAMAHA_MM30_CONFIG: YamahaMm30HardwareSpec = {
  modelId: 'yamaha-mm30',
  displayName: 'Yamaha MM30 4-Channel Analog Mixer',
  releaseYear: param(1983, 'VERIFIED', 'Yamaha Producer Series (1983): mezclador compañero del MT44'),
  channelCount: param(4, 'VERIFIED', 'Yamaha MM30: 4 canales de entrada independientes'),
  stereoBusCount: param(2, 'VERIFIED', 'Yamaha MM30: 2 buses estéreo (L / R) más salidas TAPE OUT por canal'),
  preamp: {
    topology: 'yamaha-mm30-mic-line',
    circuitModel: 'yamaha-mm30',
    hasOverloadLed: true,
    inputImpedanceOhms: param(50000, 'APPROXIMATION', 'Entrada desbalanceada MIC/LINE de alta impedancia'),
    micNominalVolts: param(0.001, 'APPROXIMATION', 'Sensibilidad nominal MIC ≈ -60 dBV (1 mV RMS)'),
    lineNominalVolts: param(0.316, 'VERIFIED', 'Nivel nominal LINE ≈ -10 dB (0.316 V RMS)'),
    maxInputVolts: param(3.16, 'APPROXIMATION', 'Techo de entrada ~+10 dBV (+20 dB sobre nominal -10 dB)'),
    trimRangeDb: param(50, 'APPROXIMATION', 'Rango continuo GAIN/TRIM 0 a +50 dB de LINE a MIC'),
    overloadLedAboveNominalDb: param(12, 'APPROXIMATION', 'Umbral de indicador de sobrecarga (+12 dB sobre 0 dB)'),
    harmonicColor: param(0.011, 'APPROXIMATION', 'Coloración armónica discreta de etapa operacional Yamaha de 1983'),
    electronicNoiseInternal: param(0.000012, 'APPROXIMATION', 'Piso electrónico residual del canal MM30'),
    inputReferredNoiseInternal: param(0.00000014, 'APPROXIMATION', 'Ruido equivalente de entrada en ganancia MIC'),
  },
  channelTone: {
    topology: 'single-band-high-shelf',
    circuitModel: 'yamaha-mm30',
    lowMidMinHz: param(10000, 'VERIFIED', 'Control TONE de 1 banda centrado en agudos (10 kHz)'),
    lowMidMaxHz: param(10000, 'VERIFIED', 'Control TONE fijo en 10 kHz'),
    midHighMinHz: param(10000, 'VERIFIED', 'Control TONE fijo en 10 kHz'),
    midHighMaxHz: param(10000, 'VERIFIED', 'Control TONE fijo en 10 kHz'),
    highShelfCornerHz: param(10000, 'VERIFIED', 'Yamaha MM30: control TONE en 10 kHz por canal'),
    gainRangeDb: param(12, 'APPROXIMATION', 'Rango típico ±12 dB del control TONE 10 kHz'),
    defaultQ: param(0.707, 'APPROXIMATION', 'Pendiente shelving de primer/segundo orden suave'),
  },
  graphicEq: {
    bandCount: param(7, 'VERIFIED', 'Yamaha MM30: ecualizador gráfico estéreo de 7 bandas en salida maestra'),
    centerFrequenciesHz: param(
      MM30_GRAPHIC_EQ_FREQUENCIES_HZ,
      'VERIFIED',
      'Frecuencias Yamaha MM30 7 bandas: 60, 150, 400, 1.000, 2.400, 6.000 y 15.000 Hz'
    ),
    gainRangeDb: param(12, 'APPROXIMATION', 'Rango ±12 dB por banda del ecualizador gráfico'),
    bandQ: param(1.45, 'APPROXIMATION', 'Factor Q constante típico de giradores analógicos de 7 bandas'),
    stereoLinked: param(true, 'VERIFIED', 'Deslizadores estéreo emparejados actuando sobre L y R'),
  },
  bbdEcho: {
    bbdIc: param('MN3008', 'VERIFIED', 'Yamaha MM30: línea de retardo analógica BBD Panasonic MN3008 (2048 etapas)'),
    clockIc: param('MN3101', 'VERIFIED', 'Yamaha MM30: generador/driver de reloj bifásico MN3101'),
    companderIc: param('NE571N', 'VERIFIED', 'Yamaha MM30: compansor analógico dual NE571N (2:1 / 1:2)'),
    stageCount: param(2048, 'VERIFIED', 'Datasheet MN3008: 2048 etapas BBD (T = 2048 / (2 * f_clk) = 1024 / f_clk)'),
    minDelayMs: param(18, 'APPROXIMATION', 'Retardo mínimo operativo del MM30 (~18 ms, f_clk ≈ 56.9 kHz)'),
    maxDelayMs: param(102, 'APPROXIMATION', 'Retardo máximo operativo MN3008 (~102 ms, f_clk ≈ 10.04 kHz)'),
    antiAliasCutoffHz: param(3800, 'APPROXIMATION', 'Filtro pasa-bajos anti-aliasing previo al MN3008'),
    reconstructionCutoffHz: param(3600, 'APPROXIMATION', 'Filtro pasa-bajos de reconstrucción post-MN3008'),
    companderAttackMs: param(5.5, 'APPROXIMATION', 'Ataque del rectificador del compansor NE571N'),
    companderReleaseMs: param(68, 'APPROXIMATION', 'Recuperación del rectificador del compansor NE571N'),
    bucketChargeCeilingInternal: param(
      0.28,
      'APPROXIMATION',
      'Límite físico de carga de los condensadores del MN3008 (saturación cálida en auto-oscilación)'
    ),
    chargeTransferLossPerStage: param(
      0.000045,
      'APPROXIMATION',
      'Ineficiencia acumulada de transferencia de carga (CTI) en 2048 etapas MN3008'
    ),
    bbdNoiseFloorRmsInternal: param(
      0.00028,
      'APPROXIMATION',
      'Ruido térmico/reloj intrínseco del BBD antes de la expansión 1:2 del NE571N'
    ),
    maxFeedbackGain: param(
      1.18,
      'APPROXIMATION',
      'Realimentación máxima permitiendo auto-oscilación analógica controlada al máximo de REPEAT'
    ),
    measuredBbdBenchResponse: param(
      null,
      'PENDING',
      'Curva exacta medida en banco de MN3008 + MN3101 + NE571N en chasis MM30 original'
    ),
  },
  io: {
    micLineNominalLineDb: param(-10, 'VERIFIED', 'Entradas LINE nominales a -10 dB'),
    micNominalDb: param(-60, 'APPROXIMATION', 'Sensibilidad MIC nominal aproximada'),
    auxInNominalDb: param(-10, 'VERIFIED', 'Entrada estéreo AUX IN nominal a -10 dB'),
    tapeOutNominalDb: param(-10, 'VERIFIED', 'Salidas independientes TAPE OUT 1–4 nominales a -10 dB'),
    lineOutNominalDb: param(-10, 'VERIFIED', 'Salidas LINE OUT L/R nominales a -10 dB'),
    stereoOutNominalDb: param(-10, 'VERIFIED', 'Salidas STEREO OUT L/R nominales a -10 dB'),
  },
};
