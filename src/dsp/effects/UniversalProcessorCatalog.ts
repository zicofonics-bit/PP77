import { scaleExpAlphaFrom48k } from '../../audio/AudioStandard';
import { BiquadFilter } from '../filters/BiquadFilter';
import { blendLinearBuffers } from '../filters/LinearVectorChain';
import { StageMeterTelemetry } from '../metering/ChannelMeter';
import { NOMINAL_0VU_INTERNAL } from '../preamps/TascamPreamp';
import {
  AlesisMidiverbIIDsp,
  BossDd3DelayDsp,
  BossDm2DelayDsp,
  BossRv3Dsp,
  EhxHolyGrailDsp,
  IbanezAd9DelayDsp,
  Line6Dl4Dsp,
  YamahaSpx90Dsp,
} from './DelayReverbRackProcessors';
import {
  BossCs3CompressorDsp,
  BrickwallLimiterDsp,
  DodFx84MilkBoxDsp,
  DynamicExpanderDsp,
  NoiseGateDsp,
  SimpleCompressorDsp,
  StudioCompressorDsp,
} from './DynamicsProcessors';
import {
  BossFt2Dsp,
  DodFx13GonkulatorDsp,
  DodFx25Dsp,
  LovetoneMeatballDsp,
  MoogMf102RingModDsp,
} from './EnvelopeRingFilterProcessors';
import {
  BossDs2Dsp,
  BossHm2Dsp,
  BossSd1Dsp,
  DodFx69GrungeDsp,
  EhxRussianBigMuffDsp,
  MarshallShredMasterDsp,
  ProCoRatDsp,
  ZvexFuzzFactoryDsp,
  ZvexWoollyMammothDsp,
} from './GuitarPedalDirtProcessors';
import {
  BossBf3FlangerDsp,
  BossCh1SuperChorusDsp,
  BossPh3PhaserDsp,
  BossPn2TremoloPanDsp,
  BossVb2VibratoDsp,
  EhxSmallCloneDsp,
  HendrixUniVibeDsp,
} from './ModulationPedalProcessors';
import {
  BossOc2OctaveDsp,
  BossPs3Dsp,
  BossPs5SuperShifterDsp,
  DigiTechWhammyDsp,
  EhxPogDsp,
} from './PitchOctaveProcessors';
import {
  DspProcessorInstance,
  ProcessorParamSpec,
  StereoSamplePair,
  UniversalProcessorDescriptor,
  universalProcessorRegistry,
} from './ProcessorRegistry';
import {
  AnalogDistortionDsp,
  AnalogFlangerDsp,
  Console3BandEqDsp,
  OpticalPhaserDsp,
  SvfFilterDsp,
  TremoloVibratoDsp,
  TubeOverdriveDsp,
  VintageFuzzDsp,
} from './SaturationFilterModProcessors';
import {
  HaasSpatializerDsp,
  PingPongDelayDsp,
  PlateReverbDsp,
  ReverseDelayDsp,
  ReverseReverbDsp,
  StereoImagerDsp,
} from './TimeSpatialProcessors';
import { LineTransformerDsp } from './LineTransformerProcessor';
import {
  DEFAULT_GELOSO_G257_PARAMS,
  GelosoG257TapeDsp,
} from './GelosoG257TapeProcessor';
import {
  DEFAULT_GELOSO_TUBE_AMP_PARAMS,
  GelosoG257TubeAmpDsp,
} from './GelosoG257TubeAmpProcessor';
import {
  DEFAULT_REEL_TAPE_PARAMS,
  ReelTapeMachinesDsp,
} from './ReelTapeMachinesProcessor';
import {
  DEFAULT_EHX_LPB1_PARAMS,
  EhxLpb1Dsp,
} from './EhxLpb1Processor';
import {
  DEFAULT_MXR_MICRO_AMP_PARAMS,
  MxrMicroAmpDsp,
} from './MxrMicroAmpProcessor';

export type { StereoSamplePair, ProcessorParamSpec, UniversalProcessorDescriptor };

export type BuiltinUniversalProcessorType =
  | 'bypass'
  // Studio EQs
  | 'hpf-80hz'
  | 'warm-tilt'
  | 'parametric-bus-eq'
  | 'console-3band-eq'
  // Filters & Special FX (Cat 6 + studio SVF)
  | 'svf-filter'
  | 'dod-fx25'
  | 'boss-ft2'
  | 'lovetone-meatball'
  | 'dod-fx13-gonkulator'
  | 'moog-mf102'
  // Studio Dynamics + Cat 7 Pedal Compressors
  | 'simple-compressor'
  | 'studio-compressor'
  | 'opto-compressor'
  | 'soft-limiter'
  | 'brickwall-limiter'
  | 'noise-gate'
  | 'dynamic-expander'
  | 'boss-cs3'
  | 'dod-fx84-milk-box'
  // Studio Reel Tape Machines, Line Transformer & Cat 1 Distortion, Overdrive & Fuzz
  | 'case-reel-tape'
  | 'geloso-g257-tape'
  | 'geloso-g257-tube-amp'
  | 'line-transformer'
  | 'proco-rat'
  | 'boss-sd1'
  | 'boss-ds2'
  | 'boss-hm2'
  | 'ehx-russian-big-muff'
  | 'ehx-lpb1'
  | 'mxr-micro-amp'
  | 'zvex-fuzz-factory'
  | 'marshall-shredmaster'
  | 'dod-fx69-grunge'
  | 'zvex-woolly-mammoth'
  // Cat 2 Chorus, Flanger, Phaser & Modulation (7 processors)
  | 'boss-ch1'
  | 'ehx-small-clone'
  | 'boss-bf3'
  | 'boss-ph3'
  | 'boss-vb2'
  | 'boss-pn2'
  | 'univibe-hendrix'
  // Cat 3 Delay & Echo (4 processors — NO DD-2)
  | 'boss-dm2'
  | 'ibanez-ad9'
  | 'boss-dd3'
  | 'line6-dl4'
  // Cat 4 Reverb & Rack Spatial FX (4 processors — Stereo Master)
  | 'boss-rv3'
  | 'ehx-holy-grail'
  | 'yamaha-spx90'
  | 'alesis-midiverb2'
  // Cat 5 Pitch & Octavers (5 processors — includes BOSS PS-3 & BOSS PS-5)
  | 'boss-oc2'
  | 'digitech-whammy'
  | 'ehx-pog'
  | 'boss-ps3'
  | 'boss-ps5'
  // Master Spatial Utilities
  | 'stereo-imager'
  | 'haas-spatializer';

export type UniversalProcessorType = BuiltinUniversalProcessorType | (string & {});

export const UNIVERSAL_PROCESSOR_CATALOG: readonly UniversalProcessorDescriptor[] = [
  {
    type: 'bypass',
    name: 'Bypass (Directo)',
    category: 'utility',
    description: 'Paso directo sin alteración de señal.',
    stereoCapable: true,
    defaultLatencySamples: 0,
    params: [],
  },
  // ─── ECUALIZADORES DE ESTUDIO ────────────────────────────────────────────
  {
    type: 'hpf-80hz',
    name: 'Filtro Pasa-Altos (HPF)',
    category: 'eq',
    description: 'Elimina subgraves y retumbo mecánico antes de EQ o cinta.',
    stereoCapable: true,
    channelCompatibility: 'mono-and-stereo',
    defaultLatencySamples: 0,
    params: [
      { key: 'cutoffHz', label: 'Frecuencia', min: 30, max: 320, step: 5, defaultValue: 80, unit: 'Hz' },
      { key: 'mix', label: 'Mezcla', min: 0, max: 1, step: 0.02, defaultValue: 1, unit: '%' },
    ],
  },
  {
    type: 'warm-tilt',
    name: 'Tilt Analógico Cálido',
    category: 'eq',
    description: 'Modelado suave de agudos estilo consola analógica.',
    stereoCapable: true,
    channelCompatibility: 'mono-and-stereo',
    defaultLatencySamples: 0,
    params: [
      { key: 'freqHz', label: 'Pivote', min: 800, max: 6000, step: 100, defaultValue: 2500, unit: 'Hz' },
      { key: 'gainDb', label: 'Inclinación', min: -9, max: 9, step: 0.5, defaultValue: -2.5, unit: 'dB' },
      { key: 'mix', label: 'Mezcla', min: 0, max: 1, step: 0.02, defaultValue: 1, unit: '%' },
    ],
  },
  {
    type: 'parametric-bus-eq',
    name: 'EQ Estéreo de Bus (2 Bandas)',
    category: 'eq',
    description: 'Realce/corte paramétrico de graves y agudos para subgrupos, retornos y Master.',
    stereoCapable: true,
    channelCompatibility: 'stereo-only',
    defaultLatencySamples: 0,
    params: [
      { key: 'lowFreqHz', label: 'Graves Freq', min: 45, max: 400, step: 5, defaultValue: 110, unit: 'Hz' },
      { key: 'lowGainDb', label: 'Graves Ganancia', min: -12, max: 12, step: 0.5, defaultValue: 0, unit: 'dB' },
      { key: 'highFreqHz', label: 'Agudos Freq', min: 1500, max: 10000, step: 100, defaultValue: 5000, unit: 'Hz' },
      { key: 'highGainDb', label: 'Agudos Ganancia', min: -12, max: 12, step: 0.5, defaultValue: 0, unit: 'dB' },
      { key: 'mix', label: 'Mezcla', min: 0, max: 1, step: 0.02, defaultValue: 1, unit: '%' },
    ],
  },
  {
    type: 'console-3band-eq',
    name: 'EQ Clásico de Consola (3 Bandas)',
    category: 'eq',
    description: 'Ecualizador británico de 3 bandas con graves/agudos shelving y medios semiparamétricos.',
    stereoCapable: true,
    channelCompatibility: 'mono-and-stereo',
    defaultLatencySamples: 0,
    params: [
      { key: 'lowFreqHz', label: 'Graves Freq', min: 40, max: 250, step: 5, defaultValue: 90, unit: 'Hz' },
      { key: 'lowGainDb', label: 'Graves', min: -12, max: 12, step: 0.5, defaultValue: 0, unit: 'dB' },
      { key: 'midFreqHz', label: 'Medios Freq', min: 250, max: 5000, step: 25, defaultValue: 1100, unit: 'Hz' },
      { key: 'midGainDb', label: 'Medios', min: -12, max: 12, step: 0.5, defaultValue: 0, unit: 'dB' },
      { key: 'midQ', label: 'Medios Q', min: 0.5, max: 4.0, step: 0.1, defaultValue: 1.2, unit: '' },
      { key: 'highFreqHz', label: 'Agudos Freq', min: 2500, max: 14000, step: 250, defaultValue: 8000, unit: 'Hz' },
      { key: 'highGainDb', label: 'Agudos', min: -12, max: 12, step: 0.5, defaultValue: 0, unit: 'dB' },
      { key: 'mix', label: 'Mezcla', min: 0, max: 1, step: 0.02, defaultValue: 1, unit: '%' },
    ],
  },

  // ─── 1. DISTORSIÓN, OVERDRIVE Y FUZZ (11 PROCESADORES) ───────────────────
  {
    type: 'case-reel-tape',
    name: 'CASE Reel Tape Machines (Studer A827 / A80 RC)',
    category: 'saturation',
    description:
      'Emulación electroacústica de magnetófonos de bobina abierta Studer A827 (2" 16 pistas) y Studer A80 RC-2-1/2" (½" 2 pistas) con cintas FG456/FG9, 15/30 ips, Bias, NAB/CCIR, Wow & Flutter, Bass Alignment, Noise Reduction y enlace de 8 grupos.',
    stereoCapable: true,
    channelCompatibility: 'mono-and-stereo',
    defaultLatencySamples: 177,
    params: [
      { key: 'machine', label: 'Máquina (0=A827 / 1=A80 RC)', min: 0, max: 1, step: 1, defaultValue: DEFAULT_REEL_TAPE_PARAMS.machine, unit: '' },
      { key: 'tapeType', label: 'Cinta (0=FG456 / 1=FG9)', min: 0, max: 1, step: 1, defaultValue: DEFAULT_REEL_TAPE_PARAMS.tapeType, unit: '' },
      { key: 'speed', label: 'Velocidad (0=15 / 1=30 ips)', min: 0, max: 1, step: 1, defaultValue: DEFAULT_REEL_TAPE_PARAMS.speed, unit: '' },
      { key: 'bias', label: 'Bias (0=Low / 1=Norm / 2=High)', min: 0, max: 2, step: 1, defaultValue: DEFAULT_REEL_TAPE_PARAMS.bias, unit: '' },
      { key: 'inputGainDb', label: 'Input Gain', min: -24, max: 24, step: 0.1, defaultValue: DEFAULT_REEL_TAPE_PARAMS.inputGainDb, unit: 'dB' },
      { key: 'outputGainDb', label: 'Output Gain', min: -24, max: 24, step: 0.1, defaultValue: DEFAULT_REEL_TAPE_PARAMS.outputGainDb, unit: 'dB' },
      { key: 'ioLink', label: 'I/O Link', min: 0, max: 1, step: 1, defaultValue: DEFAULT_REEL_TAPE_PARAMS.ioLink, unit: '' },
      { key: 'calibrationDb', label: 'Calibration', min: -24, max: -12, step: 0.5, defaultValue: DEFAULT_REEL_TAPE_PARAMS.calibrationDb, unit: 'dB' },
      { key: 'calibrationType', label: 'Cal Type (0=NAB / 1=CCIR)', min: 0, max: 1, step: 1, defaultValue: DEFAULT_REEL_TAPE_PARAMS.calibrationType, unit: '' },
      { key: 'bassAlignmentDb', label: 'Bass Alignment', min: -6, max: 6, step: 0.2, defaultValue: DEFAULT_REEL_TAPE_PARAMS.bassAlignmentDb, unit: 'dB' },
      { key: 'wowFlutterPct', label: 'Wow & Flutter', min: 0, max: 100, step: 1, defaultValue: DEFAULT_REEL_TAPE_PARAMS.wowFlutterPct, unit: '%' },
      { key: 'noiseReductionDb', label: 'Noise Reduction', min: -80, max: 0, step: 1, defaultValue: DEFAULT_REEL_TAPE_PARAMS.noiseReductionDb, unit: 'dB' },
      { key: 'hissAutomute', label: 'Hiss Automute', min: 0, max: 1, step: 1, defaultValue: DEFAULT_REEL_TAPE_PARAMS.hissAutomute, unit: '' },
      { key: 'vuBallistics', label: 'VU Ballistics (0=Fast/1=Mid/2=Slow)', min: 0, max: 2, step: 1, defaultValue: DEFAULT_REEL_TAPE_PARAMS.vuBallistics, unit: '' },
      { key: 'groupId', label: 'Grupo (0=Indep / 1..8)', min: 0, max: 8, step: 1, defaultValue: DEFAULT_REEL_TAPE_PARAMS.groupId, unit: '' },
      { key: 'mix', label: 'Mezcla', min: 0, max: 1, step: 0.02, defaultValue: DEFAULT_REEL_TAPE_PARAMS.mix, unit: '%' },
    ],
  },
  {
    type: 'geloso-g257-tape',
    name: 'GELOSO G-257 TAPE (1962–1964)',
    category: 'saturation',
    description:
      'Grabador de cinta abierta mono Geloso G-257 (4,75 cm/s, cinta 3", válvulas 12AX7 + EL95, bias 35 kHz/0,28 A en cabezal combinado G/R, 80 Hz–6,5 kHz).',
    stereoCapable: true,
    channelCompatibility: 'mono-and-stereo',
    defaultLatencySamples: 177,
    params: [
      { key: 'recordLevelDb', label: 'Record Level', min: -12, max: 24, step: 0.5, defaultValue: DEFAULT_GELOSO_G257_PARAMS.recordLevelDb, unit: 'dB' },
      { key: 'playbackLevelDb', label: 'Playback Level', min: -18, max: 18, step: 0.5, defaultValue: DEFAULT_GELOSO_G257_PARAMS.playbackLevelDb, unit: 'dB' },
      { key: 'noise', label: 'Noise', min: 0, max: 1, step: 0.02, defaultValue: DEFAULT_GELOSO_G257_PARAMS.noise, unit: '%' },
      { key: 'wowFlutter', label: 'Wow & Flutter', min: 0, max: 1, step: 0.02, defaultValue: DEFAULT_GELOSO_G257_PARAMS.wowFlutter, unit: '%' },
      { key: 'mix', label: 'Mezcla', min: 0, max: 1, step: 0.02, defaultValue: DEFAULT_GELOSO_G257_PARAMS.mix, unit: '%' },
    ],
  },
  {
    type: 'geloso-g257-tube-amp',
    name: 'GELOSO G-257 TUBE AMP MOD',
    category: 'saturation',
    description:
      'Conversión valvular de guitarra Geloso G-257 (Original EL95 vs Champ Mod 12AX7 0,022 µF) con transformador 257/2 (100/12694), interacción con carga, 4 sistemas de parlante/gabinete y salida LINE.',
    stereoCapable: true,
    channelCompatibility: 'mono-and-stereo',
    defaultLatencySamples: 33,
    params: [
      {
        key: 'circuit',
        label: 'Circuito',
        min: 0,
        max: 1,
        step: 1,
        defaultValue: DEFAULT_GELOSO_TUBE_AMP_PARAMS.circuit,
        unit: '',
        valueLabels: ['G-257 Original', 'Champ Mod'],
      },
      { key: 'gain', label: 'Gain (12AX7)', min: 0, max: 1, step: 0.02, defaultValue: DEFAULT_GELOSO_TUBE_AMP_PARAMS.gain, unit: '%' },
      { key: 'tone', label: 'Tone', min: 0, max: 1, step: 0.02, defaultValue: DEFAULT_GELOSO_TUBE_AMP_PARAMS.tone, unit: '%' },
      { key: 'master', label: 'Master (EL95)', min: 0, max: 1, step: 0.02, defaultValue: DEFAULT_GELOSO_TUBE_AMP_PARAMS.master, unit: '%' },
      {
        key: 'outputSystem',
        label: 'Sistema de Salida',
        min: 0,
        max: 4,
        step: 1,
        defaultValue: DEFAULT_GELOSO_TUBE_AMP_PARAMS.outputSystem,
        unit: '',
        valueLabels: ['Original 5"', 'Jensen P8R (4Ω)', 'Celestion Blue (8Ω)', 'Greenback (8Ω)', 'LINE (Sin Cab)'],
      },
      { key: 'outputLevelDb', label: 'Nivel Salida', min: -18, max: 12, step: 0.5, defaultValue: DEFAULT_GELOSO_TUBE_AMP_PARAMS.outputLevelDb, unit: 'dB' },
      { key: 'mix', label: 'Mezcla', min: 0, max: 1, step: 0.02, defaultValue: DEFAULT_GELOSO_TUBE_AMP_PARAMS.mix, unit: '%' },
    ],
  },
  {
    type: 'line-transformer',
    name: 'Transformador de Línea (True Iron)',
    category: 'saturation',
    description:
      'Saturador magnético de transformador de línea con 6 voicings (108X, 4001B, V178, 111C, 1166, O-12), flujo dependiente de frecuencia, histéresis, Morph, DNA y oversampling lineal 1×–32×.',
    stereoCapable: true,
    channelCompatibility: 'mono-and-stereo',
    defaultLatencySamples: 25,
    params: [
      {
        key: 'voicing',
        label: 'Voicing (0:108X 1:4001B 2:V178 3:111C 4:1166 5:O-12)',
        min: 0,
        max: 5,
        step: 1,
        defaultValue: 0,
        unit: '',
      },
      { key: 'crushDb', label: 'Crush (Drive)', min: 0, max: 24, step: 0.5, defaultValue: 6.0, unit: 'dB' },
      { key: 'crushX2', label: 'Crush ×2 (0=1× / 1=2×)', min: 0, max: 1, step: 1, defaultValue: 0, unit: '' },
      { key: 'boost', label: 'Entrada (0=Unity / 1=Boost +3dB)', min: 0, max: 1, step: 1, defaultValue: 0, unit: '' },
      { key: 'strength', label: 'Strength (5.0 Ref)', min: 0, max: 10, step: 0.2, defaultValue: 5.0, unit: '' },
      { key: 'morph', label: 'Morph (Armónicos Pares)', min: 0, max: 1, step: 0.02, defaultValue: 0, unit: '%' },
      { key: 'dna', label: 'DNA (Alta Fidelidad Núcleo)', min: 0, max: 1, step: 1, defaultValue: 0, unit: '' },
      {
        key: 'oversampling',
        label: 'Oversampling (0:1× 1:2× 2:4× 3:8× 4:16× 5:32×)',
        min: 0,
        max: 5,
        step: 1,
        defaultValue: 1,
        unit: '',
      },
      { key: 'dcFilter', label: 'DC Filter (0=Off / 1=On)', min: 0, max: 1, step: 1, defaultValue: 1, unit: '' },
      { key: 'outGainDb', label: 'Out Gain', min: -12, max: 12, step: 0.5, defaultValue: 0, unit: 'dB' },
      { key: 'mix', label: 'Mezcla', min: 0, max: 1, step: 0.02, defaultValue: 1, unit: '%' },
    ],
  },
  {
    type: 'proco-rat',
    name: 'D.I.Y. PorCo Cat',
    category: 'saturation',
    description:
      'Emulación D.I.Y. multiversión del ProCo RAT (1979): 6 modos de diodos (Si 1N914, Turbo LED, Ge 1N34A Dirty, MOSFET, Asimétrico y Lift), selector de capacitores (10nF/22nF/100nF), Op-Amp LM308/OP07 y Ruetz Mod (47Ω→1kΩ).',
    stereoCapable: true,
    channelCompatibility: 'mono-and-stereo',
    defaultLatencySamples: 0,
    params: [
      {
        key: 'version',
        label: 'Diodos / Versión',
        min: 0,
        max: 5,
        step: 1,
        defaultValue: 0,
        unit: '',
        valueLabels: [
          'Si 1N914 (RAT 79)',
          'LED (Turbo RAT)',
          'Ge 1N34A (Dirty)',
          'MOSFET (Fat)',
          'Asimétrico (Si+LED)',
          'Lift (Sin Diodos)',
        ],
      },
      {
        key: 'capMod',
        label: 'Cap. Entrada',
        min: 0,
        max: 2,
        step: 1,
        defaultValue: 1,
        unit: '',
        valueLabels: ['Tight (10nF)', 'Stock (22nF)', 'Fat (100nF)'],
      },
      {
        key: 'opAmp',
        label: 'Op-Amp / Slew',
        min: 0,
        max: 2,
        step: 1,
        defaultValue: 0,
        unit: '',
        valueLabels: ['LM308 (30pF)', 'LM308 (100pF)', 'OP07 (Rápido)'],
      },
      { key: 'dist', label: 'Distortion', min: 0.05, max: 1, step: 0.02, defaultValue: 0.52, unit: '%' },
      { key: 'ruetz', label: 'Ruetz Mod (47Ω→1kΩ)', min: 0, max: 1, step: 0.02, defaultValue: 0, unit: '%' },
      { key: 'filter', label: 'Filter (Recorte)', min: 0, max: 1, step: 0.02, defaultValue: 0.38, unit: '%' },
      { key: 'levelDb', label: 'Volume', min: -18, max: 6, step: 0.5, defaultValue: -2, unit: 'dB' },
      { key: 'mix', label: 'Mezcla', min: 0, max: 1, step: 0.02, defaultValue: 1, unit: '%' },
    ],
  },
  {
    type: 'boss-sd1',
    name: 'BOSS SD-1 Super OverDrive (1981)',
    category: 'saturation',
    description: 'Overdrive asimétrico clásico con medios destacados, graves controlados y calidez armónica.',
    stereoCapable: true,
    channelCompatibility: 'mono-and-stereo',
    defaultLatencySamples: 0,
    params: [
      { key: 'drive', label: 'Drive', min: 0.05, max: 1, step: 0.02, defaultValue: 0.48, unit: '%' },
      { key: 'tone', label: 'Tone', min: 0, max: 1, step: 0.02, defaultValue: 0.55, unit: '%' },
      { key: 'levelDb', label: 'Level', min: -14, max: 6, step: 0.5, defaultValue: 0, unit: 'dB' },
      { key: 'mix', label: 'Mezcla', min: 0, max: 1, step: 0.02, defaultValue: 1, unit: '%' },
    ],
  },
  {
    type: 'boss-ds2',
    name: 'BOSS DS-2 Turbo Distortion (1987)',
    category: 'saturation',
    description: 'Distorsión potente con selector Turbo I (clásico) y Turbo II (realce agresivo de medios).',
    stereoCapable: true,
    channelCompatibility: 'mono-and-stereo',
    defaultLatencySamples: 0,
    params: [
      { key: 'turboMode', label: 'Modo (0=I / 1=II)', min: 0, max: 1, step: 1, defaultValue: 1, unit: '' },
      { key: 'dist', label: 'Dist', min: 0.05, max: 1, step: 0.02, defaultValue: 0.58, unit: '%' },
      { key: 'tone', label: 'Tone', min: 0, max: 1, step: 0.02, defaultValue: 0.55, unit: '%' },
      { key: 'levelDb', label: 'Level', min: -18, max: 6, step: 0.5, defaultValue: -2, unit: 'dB' },
      { key: 'mix', label: 'Mezcla', min: 0, max: 1, step: 0.02, defaultValue: 1, unit: '%' },
    ],
  },
  {
    type: 'boss-hm2',
    name: 'BOSS HM-2 Heavy Metal (1983)',
    category: 'saturation',
    description: 'Distorsión extrema con ecualización característica de graves y agudos tipo motosierra.',
    stereoCapable: true,
    channelCompatibility: 'mono-and-stereo',
    defaultLatencySamples: 0,
    params: [
      { key: 'dist', label: 'Dist', min: 0.05, max: 1, step: 0.02, defaultValue: 0.72, unit: '%' },
      { key: 'low', label: 'Color Low', min: 0, max: 1, step: 0.02, defaultValue: 0.85, unit: '%' },
      { key: 'high', label: 'Color High', min: 0, max: 1, step: 0.02, defaultValue: 0.85, unit: '%' },
      { key: 'levelDb', label: 'Level', min: -18, max: 6, step: 0.5, defaultValue: -3, unit: 'dB' },
      { key: 'mix', label: 'Mezcla', min: 0, max: 1, step: 0.02, defaultValue: 1, unit: '%' },
    ],
  },
  {
    type: 'ehx-russian-big-muff',
    name: 'EHX Russian Big Muff (1990)',
    category: 'saturation',
    description: 'Fuzz denso de transistores en cascada, graves abundantes y sustain prolongado.',
    stereoCapable: true,
    channelCompatibility: 'mono-and-stereo',
    defaultLatencySamples: 0,
    params: [
      { key: 'sustain', label: 'Sustain', min: 0.05, max: 1, step: 0.02, defaultValue: 0.65, unit: '%' },
      { key: 'tone', label: 'Tone', min: 0, max: 1, step: 0.02, defaultValue: 0.45, unit: '%' },
      { key: 'levelDb', label: 'Volume', min: -18, max: 6, step: 0.5, defaultValue: -2.5, unit: 'dB' },
      { key: 'mix', label: 'Mezcla', min: 0, max: 1, step: 0.02, defaultValue: 1, unit: '%' },
    ],
  },
  {
    type: 'ehx-lpb1',
    name: 'EHX LPB-1 Linear Power Booster (1968)',
    category: 'saturation',
    description:
      'Booster clásico de un transistor NPN (2N5133/2N5088) en emisor común: hasta +26 dB, filtro de entrada 0.1 µF y saturación asimétrica cálida.',
    stereoCapable: true,
    channelCompatibility: 'mono-and-stereo',
    defaultLatencySamples: 0,
    params: [
      {
        key: 'boost',
        label: 'Boost',
        min: 0,
        max: 1,
        step: 0.02,
        defaultValue: DEFAULT_EHX_LPB1_PARAMS.boost,
        unit: '%',
      },
      {
        key: 'mix',
        label: 'Mezcla',
        min: 0,
        max: 1,
        step: 0.02,
        defaultValue: DEFAULT_EHX_LPB1_PARAMS.mix,
        unit: '%',
      },
    ],
  },
  {
    type: 'mxr-micro-amp',
    name: 'MXR Micro Amp (M133, 1978)',
    category: 'saturation',
    description:
      'Booster limpio con operacional BIFET TL061 a 9V en configuración no inversora: alta impedancia (6.88 MΩ), respuesta plana y hasta +26.7 dB con potenciómetro C500k.',
    stereoCapable: true,
    channelCompatibility: 'mono-and-stereo',
    defaultLatencySamples: 0,
    params: [
      {
        key: 'gain',
        label: 'Gain',
        min: 0,
        max: 1,
        step: 0.02,
        defaultValue: DEFAULT_MXR_MICRO_AMP_PARAMS.gain,
        unit: '%',
      },
      {
        key: 'mix',
        label: 'Mezcla',
        min: 0,
        max: 1,
        step: 0.02,
        defaultValue: DEFAULT_MXR_MICRO_AMP_PARAMS.mix,
        unit: '%',
      },
    ],
  },
  {
    type: 'zvex-fuzz-factory',
    name: 'Z.Vex Fuzz Factory (1995)',
    category: 'saturation',
    description: 'Fuzz experimental de germanio con oscilaciones controlables, gating y realimentación.',
    stereoCapable: true,
    channelCompatibility: 'mono-and-stereo',
    defaultLatencySamples: 0,
    params: [
      { key: 'drive', label: 'Drive', min: 0.05, max: 1, step: 0.02, defaultValue: 0.68, unit: '%' },
      { key: 'gate', label: 'Gate', min: 0, max: 1, step: 0.02, defaultValue: 0.25, unit: '%' },
      { key: 'comp', label: 'Comp', min: 0, max: 1, step: 0.02, defaultValue: 0.4, unit: '%' },
      { key: 'stab', label: 'Stab (Estabilidad)', min: 0, max: 1, step: 0.02, defaultValue: 0.8, unit: '%' },
      { key: 'levelDb', label: 'Volume', min: -18, max: 6, step: 0.5, defaultValue: -3, unit: 'dB' },
      { key: 'mix', label: 'Mezcla', min: 0, max: 1, step: 0.02, defaultValue: 1, unit: '%' },
    ],
  },
  {
    type: 'marshall-shredmaster',
    name: 'Marshall ShredMaster (1991)',
    category: 'saturation',
    description: 'Distorsión británica potente de alta ganancia con control paramétrico de Contour.',
    stereoCapable: true,
    channelCompatibility: 'mono-and-stereo',
    defaultLatencySamples: 0,
    params: [
      { key: 'gain', label: 'Gain', min: 0.05, max: 1, step: 0.02, defaultValue: 0.62, unit: '%' },
      { key: 'bass', label: 'Bass', min: 0, max: 1, step: 0.02, defaultValue: 0.6, unit: '%' },
      { key: 'contour', label: 'Contour', min: 0, max: 1, step: 0.02, defaultValue: 0.5, unit: '%' },
      { key: 'treble', label: 'Treble', min: 0, max: 1, step: 0.02, defaultValue: 0.6, unit: '%' },
      { key: 'levelDb', label: 'Volume', min: -18, max: 6, step: 0.5, defaultValue: -2, unit: 'dB' },
      { key: 'mix', label: 'Mezcla', min: 0, max: 1, step: 0.02, defaultValue: 1, unit: '%' },
    ],
  },
  {
    type: 'dod-fx69-grunge',
    name: 'DOD FX69 Grunge (1993)',
    category: 'saturation',
    description: 'Distorsión exagerada, comprimida y agresiva con ecualización Butt y Face.',
    stereoCapable: true,
    channelCompatibility: 'mono-and-stereo',
    defaultLatencySamples: 0,
    params: [
      { key: 'grunge', label: 'Grunge', min: 0.05, max: 1, step: 0.02, defaultValue: 0.65, unit: '%' },
      { key: 'butt', label: 'Butt (Graves)', min: 0, max: 1, step: 0.02, defaultValue: 0.65, unit: '%' },
      { key: 'face', label: 'Face (Mordida)', min: 0, max: 1, step: 0.02, defaultValue: 0.7, unit: '%' },
      { key: 'levelDb', label: 'Loud', min: -18, max: 6, step: 0.5, defaultValue: -3, unit: 'dB' },
      { key: 'mix', label: 'Mezcla', min: 0, max: 1, step: 0.02, defaultValue: 1, unit: '%' },
    ],
  },
  {
    type: 'zvex-woolly-mammoth',
    name: 'Z.Vex Woolly Mammoth',
    category: 'saturation',
    description: 'Fuzz específico para bajo y subgraves contundentes con control Pinch, EQ y Wool.',
    stereoCapable: true,
    channelCompatibility: 'mono-and-stereo',
    defaultLatencySamples: 0,
    params: [
      { key: 'wool', label: 'Wool (Fuzz)', min: 0.05, max: 1, step: 0.02, defaultValue: 0.65, unit: '%' },
      { key: 'pinch', label: 'Pinch (Gate)', min: 0, max: 1, step: 0.02, defaultValue: 0.28, unit: '%' },
      { key: 'eq', label: 'EQ', min: 0, max: 1, step: 0.02, defaultValue: 0.55, unit: '%' },
      { key: 'levelDb', label: 'Output', min: -18, max: 6, step: 0.5, defaultValue: -2, unit: 'dB' },
      { key: 'mix', label: 'Mezcla', min: 0, max: 1, step: 0.02, defaultValue: 1, unit: '%' },
    ],
  },

  // ─── 2. CHORUS, FLANGER, PHASER Y MODULACIÓN (7 PROCESADORES) ─────────────
  {
    type: 'boss-ch1',
    name: 'BOSS CH-1 Super Chorus (Estéreo)',
    category: 'modulation',
    description: 'Chorus estéreo cristalino con EQ de tono y modulación L/R en cuadratura para Master.',
    stereoCapable: true,
    channelCompatibility: 'stereo-only',
    defaultLatencySamples: 0,
    params: [
      { key: 'rateHz', label: 'Rate', min: 0.15, max: 4.8, step: 0.05, defaultValue: 0.9, unit: 'Hz' },
      { key: 'depthMs', label: 'Depth', min: 0.4, max: 6.5, step: 0.1, defaultValue: 2.6, unit: 'ms' },
      { key: 'eq', label: 'EQ Brillo', min: 0, max: 1, step: 0.02, defaultValue: 0.6, unit: '%' },
      { key: 'mix', label: 'E.Level (Mix)', min: 0, max: 1, step: 0.02, defaultValue: 0.55, unit: '%' },
    ],
  },
  {
    type: 'ehx-small-clone',
    name: 'EHX Small Clone (1979)',
    category: 'modulation',
    description: 'Chorus analógico profundo y ondulante con selector de profundidad Suave/Profundo.',
    stereoCapable: true,
    channelCompatibility: 'mono-and-stereo',
    defaultLatencySamples: 0,
    params: [
      { key: 'rateHz', label: 'Rate', min: 0.15, max: 4.5, step: 0.05, defaultValue: 0.75, unit: 'Hz' },
      { key: 'depthSwitch', label: 'Depth (0=Norm/1=Deep)', min: 0, max: 1, step: 1, defaultValue: 1, unit: '' },
      { key: 'mix', label: 'Mezcla', min: 0, max: 1, step: 0.02, defaultValue: 0.55, unit: '%' },
    ],
  },
  {
    type: 'boss-bf3',
    name: 'BOSS BF-3 Flanger',
    category: 'modulation',
    description: 'Flanger con modos Standard, Ultra, Gate/Pan y barridos con resonancia.',
    stereoCapable: true,
    channelCompatibility: 'mono-and-stereo',
    defaultLatencySamples: 0,
    params: [
      { key: 'mode', label: 'Modo (0=Std/1=Ult/2=Gate)', min: 0, max: 2, step: 1, defaultValue: 0, unit: '' },
      { key: 'rateHz', label: 'Rate', min: 0.05, max: 3.5, step: 0.05, defaultValue: 0.35, unit: 'Hz' },
      { key: 'depthMs', label: 'Depth', min: 0.3, max: 4.8, step: 0.1, defaultValue: 2.2, unit: 'ms' },
      { key: 'manualMs', label: 'Manual', min: 0.4, max: 5.0, step: 0.1, defaultValue: 1.4, unit: 'ms' },
      { key: 'resonance', label: 'Resonance', min: -0.85, max: 0.85, step: 0.05, defaultValue: 0.55, unit: '' },
      { key: 'mix', label: 'Mezcla', min: 0, max: 1, step: 0.02, defaultValue: 0.6, unit: '%' },
    ],
  },
  {
    type: 'boss-ph3',
    name: 'BOSS PH-3 Phase Shifter',
    category: 'modulation',
    description: 'Phaser digital multietapa (4/8/10/12 etapas, Rise, Fall y Step).',
    stereoCapable: true,
    channelCompatibility: 'mono-and-stereo',
    defaultLatencySamples: 0,
    params: [
      { key: 'mode', label: 'Stage/Modo (0-6)', min: 0, max: 6, step: 1, defaultValue: 1, unit: '' },
      { key: 'rateHz', label: 'Rate', min: 0.08, max: 5.5, step: 0.05, defaultValue: 0.5, unit: 'Hz' },
      { key: 'depth', label: 'Depth', min: 0.1, max: 1.0, step: 0.02, defaultValue: 0.78, unit: '%' },
      { key: 'resonance', label: 'Resonance', min: -0.8, max: 0.8, step: 0.05, defaultValue: 0.48, unit: '' },
      { key: 'mix', label: 'Mezcla', min: 0, max: 1, step: 0.02, defaultValue: 0.65, unit: '%' },
    ],
  },
  {
    type: 'boss-vb2',
    name: 'BOSS VB-2 Vibrato (1982)',
    category: 'modulation',
    description: 'Vibrato BBD de tono puro, expresivo e inestable con tiempo de entrada Rise Time.',
    stereoCapable: true,
    channelCompatibility: 'mono-and-stereo',
    defaultLatencySamples: 0,
    params: [
      { key: 'rateHz', label: 'Rate', min: 0.5, max: 10.5, step: 0.1, defaultValue: 4.5, unit: 'Hz' },
      { key: 'depthMs', label: 'Depth', min: 0.2, max: 3.6, step: 0.1, defaultValue: 1.4, unit: 'ms' },
      { key: 'riseSec', label: 'Rise Time', min: 0, max: 1.5, step: 0.05, defaultValue: 0.1, unit: 's' },
      { key: 'mix', label: 'Mezcla', min: 0, max: 1, step: 0.02, defaultValue: 1, unit: '%' },
    ],
  },
  {
    type: 'boss-pn2',
    name: 'BOSS PN-2 Tremolo / Pan (1990)',
    category: 'modulation',
    description: 'Tremolo y autopan estéreo (onda triangular/cuadrada) exclusivo para Master y buses.',
    stereoCapable: true,
    channelCompatibility: 'stereo-only',
    defaultLatencySamples: 0,
    params: [
      { key: 'mode', label: 'Modo (0-1 Pan / 2-3 Trem)', min: 0, max: 3, step: 1, defaultValue: 0, unit: '' },
      { key: 'rateHz', label: 'Rate', min: 0.4, max: 12, step: 0.1, defaultValue: 3.8, unit: 'Hz' },
      { key: 'depth', label: 'Depth', min: 0, max: 1, step: 0.02, defaultValue: 0.75, unit: '%' },
      { key: 'mix', label: 'Mezcla', min: 0, max: 1, step: 0.02, defaultValue: 1, unit: '%' },
    ],
  },
  {
    type: 'univibe-hendrix',
    name: 'Uni-Vibe Estilo Hendrix',
    category: 'modulation',
    description: 'Modulación óptica de 4 fotocélulas con carácter pulsante asimétrico entre Chorus y Vibrato.',
    stereoCapable: true,
    channelCompatibility: 'mono-and-stereo',
    defaultLatencySamples: 0,
    params: [
      { key: 'mode', label: 'Modo (0=Chorus/1=Vib)', min: 0, max: 1, step: 1, defaultValue: 0, unit: '' },
      { key: 'speedHz', label: 'Speed', min: 0.2, max: 7.5, step: 0.05, defaultValue: 1.8, unit: 'Hz' },
      { key: 'intensity', label: 'Intensity', min: 0.1, max: 1.0, step: 0.02, defaultValue: 0.8, unit: '%' },
      { key: 'mix', label: 'Mezcla', min: 0, max: 1, step: 0.02, defaultValue: 0.85, unit: '%' },
    ],
  },

  // ─── 3. DELAY Y ECHO (4 PROCESADORES — DD-2 ELIMINADO) ───────────────────
  {
    type: 'boss-dm2',
    name: 'BOSS DM-2 Analog Delay (1981)',
    category: 'time',
    description: 'Delay analógico BBD de repeticiones oscuras, cálidas y saturación orgánica en feedback.',
    stereoCapable: true,
    channelCompatibility: 'mono-and-stereo',
    defaultLatencySamples: 0,
    params: [
      { key: 'timeMs', label: 'Repeat Rate', min: 20, max: 320, step: 5, defaultValue: 210, unit: 'ms' },
      { key: 'intensity', label: 'Intensity (FB)', min: 0, max: 0.88, step: 0.02, defaultValue: 0.45, unit: '%' },
      { key: 'mix', label: 'Echo Level', min: 0, max: 1, step: 0.02, defaultValue: 0.5, unit: '%' },
    ],
  },
  {
    type: 'ibanez-ad9',
    name: 'Ibanez AD-9 Analog Delay (1982)',
    category: 'time',
    description: 'Delay analógico con repeticiones suaves, redondeadas y caída musical equilibrada.',
    stereoCapable: true,
    channelCompatibility: 'mono-and-stereo',
    defaultLatencySamples: 0,
    params: [
      { key: 'timeMs', label: 'Delay Time', min: 20, max: 320, step: 5, defaultValue: 240, unit: 'ms' },
      { key: 'repeat', label: 'Repeat', min: 0, max: 0.86, step: 0.02, defaultValue: 0.42, unit: '%' },
      { key: 'mix', label: 'Delay Level', min: 0, max: 1, step: 0.02, defaultValue: 0.5, unit: '%' },
    ],
  },
  {
    type: 'boss-dd3',
    name: 'BOSS DD-3 Digital Delay (1986)',
    category: 'time',
    description: 'Delay digital clásico, preciso y definido con modo Hold para congelar repeticiones.',
    stereoCapable: true,
    channelCompatibility: 'mono-and-stereo',
    defaultLatencySamples: 0,
    params: [
      { key: 'timeMs', label: 'Delay Time', min: 15, max: 800, step: 5, defaultValue: 300, unit: 'ms' },
      { key: 'feedback', label: 'Feedback', min: 0, max: 0.86, step: 0.02, defaultValue: 0.42, unit: '%' },
      { key: 'hold', label: 'Hold (0=Off/1=On)', min: 0, max: 1, step: 1, defaultValue: 0, unit: '' },
      { key: 'mix', label: 'E.Level (Mix)', min: 0, max: 1, step: 0.02, defaultValue: 0.5, unit: '%' },
    ],
  },
  {
    type: 'line6-dl4',
    name: 'Line 6 DL4 Delay Modeler (1999)',
    category: 'time',
    description: 'Modelador estéreo (Digital, Tape, Analog, Ping-Pong, Sweep, Reverse, Looper) para Master.',
    stereoCapable: true,
    channelCompatibility: 'stereo-only',
    defaultLatencySamples: 0,
    params: [
      { key: 'model', label: 'Modelo (0-6)', min: 0, max: 6, step: 1, defaultValue: 3, unit: '' },
      { key: 'timeMs', label: 'Delay Time', min: 40, max: 1500, step: 10, defaultValue: 340, unit: 'ms' },
      { key: 'repeats', label: 'Repeats', min: 0, max: 0.88, step: 0.02, defaultValue: 0.48, unit: '%' },
      { key: 'tweak', label: 'Tweak (Mod)', min: 0, max: 1, step: 0.02, defaultValue: 0.35, unit: '%' },
      { key: 'tweez', label: 'Tweez (Tono)', min: 0, max: 1, step: 0.02, defaultValue: 0.55, unit: '%' },
      { key: 'mix', label: 'Mix (Wet)', min: 0, max: 1, step: 0.02, defaultValue: 0.45, unit: '%' },
    ],
  },

  // ─── 4. REVERB Y EFECTOS ESPACIALES (4 PROCESADORES — RACK INCLUIDOS) ────
  {
    type: 'boss-rv3',
    name: 'BOSS RV-3 Digital Reverb / Delay (1994)',
    category: 'time',
    description: 'Reverb digital estéreo combinada con delay (Room, Hall, Plate y Delay+Reverb).',
    stereoCapable: true,
    channelCompatibility: 'stereo-only',
    defaultLatencySamples: 0,
    params: [
      { key: 'mode', label: 'Modo (0-2 D+Rev / 3-5 Rev)', min: 0, max: 5, step: 1, defaultValue: 1, unit: '' },
      { key: 'timeMs', label: 'Time', min: 30, max: 750, step: 10, defaultValue: 260, unit: 'ms' },
      { key: 'decay', label: 'Decay', min: 0.2, max: 0.94, step: 0.02, defaultValue: 0.68, unit: '%' },
      { key: 'toneHz', label: 'Tone LP', min: 1500, max: 10000, step: 100, defaultValue: 4800, unit: 'Hz' },
      { key: 'balance', label: 'Balance Del/Rev', min: 0, max: 1, step: 0.05, defaultValue: 0.6, unit: '%' },
      { key: 'mix', label: 'Mezcla (Wet)', min: 0, max: 1, step: 0.02, defaultValue: 0.5, unit: '%' },
    ],
  },
  {
    type: 'ehx-holy-grail',
    name: 'EHX Holy Grail (2002)',
    category: 'time',
    description: 'Reverb estéreo clásica con modos Spring, Hall y Flerb (reverb + flanger).',
    stereoCapable: true,
    channelCompatibility: 'stereo-only',
    defaultLatencySamples: 0,
    params: [
      { key: 'mode', label: 'Modo (0=Spring/1=Hall/2=Flerb)', min: 0, max: 2, step: 1, defaultValue: 0, unit: '' },
      { key: 'reverb', label: 'Reverb', min: 0.1, max: 1.0, step: 0.02, defaultValue: 0.62, unit: '%' },
      { key: 'mix', label: 'Mezcla (Wet)', min: 0, max: 1, step: 0.02, defaultValue: 0.55, unit: '%' },
    ],
  },
  {
    type: 'yamaha-spx90',
    name: 'Yamaha SPX90 Rack (1985)',
    category: 'time',
    description: 'Procesador de rack multiefecto: Hall, Room, Plate, Gate Reverb, Reverse Reverb y Symphonic.',
    stereoCapable: true,
    channelCompatibility: 'stereo-only',
    defaultLatencySamples: 0,
    params: [
      { key: 'program', label: 'Programa (0-5)', min: 0, max: 5, step: 1, defaultValue: 2, unit: '' },
      { key: 'decay', label: 'Decay / Size', min: 0.2, max: 0.94, step: 0.02, defaultValue: 0.72, unit: '%' },
      { key: 'predelayMs', label: 'Pre-Delay', min: 0, max: 85, step: 2, defaultValue: 18, unit: 'ms' },
      { key: 'damping', label: 'Damping', min: 0.1, max: 0.85, step: 0.02, defaultValue: 0.35, unit: '%' },
      { key: 'mix', label: 'Mezcla (Wet)', min: 0, max: 1, step: 0.02, defaultValue: 0.55, unit: '%' },
    ],
  },
  {
    type: 'alesis-midiverb2',
    name: 'Alesis Midiverb II Rack (1987)',
    category: 'time',
    description: 'Rack de reverberación digital 16-bit con Bright Hall, Chamber, Plate, Bloom y Reverse Reverb.',
    stereoCapable: true,
    channelCompatibility: 'stereo-only',
    defaultLatencySamples: 0,
    params: [
      { key: 'program', label: 'Programa (0-3 Rev / 4 Reverse)', min: 0, max: 4, step: 1, defaultValue: 4, unit: '' },
      { key: 'decay', label: 'Decay', min: 0.2, max: 0.94, step: 0.02, defaultValue: 0.74, unit: '%' },
      { key: 'damping', label: 'Damping', min: 0.1, max: 0.85, step: 0.02, defaultValue: 0.32, unit: '%' },
      { key: 'width', label: 'Amplitud Estéreo', min: 0, max: 1, step: 0.05, defaultValue: 0.9, unit: '%' },
      { key: 'mix', label: 'Mezcla (Wet)', min: 0, max: 1, step: 0.02, defaultValue: 0.55, unit: '%' },
    ],
  },

  // ─── 5. PITCH, OCTAVADORES Y EXPERIMENTALES (4 PROCESADORES — SOLO PS-5) ─
  {
    type: 'boss-oc2',
    name: 'BOSS OC-2 Octave (1982)',
    category: 'pitch',
    description: 'Octavador analógico monofónico con mezcla independiente de señal directa, -1 octava y -2 octavas.',
    stereoCapable: true,
    channelCompatibility: 'mono-and-stereo',
    defaultLatencySamples: 0,
    params: [
      { key: 'directLevel', label: 'Direct Level', min: 0, max: 1, step: 0.02, defaultValue: 0.75, unit: '%' },
      { key: 'oct1Level', label: 'Oct 1 (-1 Oct)', min: 0, max: 1, step: 0.02, defaultValue: 0.7, unit: '%' },
      { key: 'oct2Level', label: 'Oct 2 (-2 Oct)', min: 0, max: 1, step: 0.02, defaultValue: 0.35, unit: '%' },
      { key: 'mix', label: 'Mezcla', min: 0, max: 1, step: 0.02, defaultValue: 1, unit: '%' },
    ],
  },
  {
    type: 'digitech-whammy',
    name: 'DigiTech Whammy (1989)',
    category: 'pitch',
    description: 'Pitch shifter controlado por pedal de expresión (+1/+2/-1/-2 Oct, Dive Bomb, +5th y Detune).',
    stereoCapable: true,
    channelCompatibility: 'mono-and-stereo',
    defaultLatencySamples: 0,
    params: [
      { key: 'mode', label: 'Modo (0-6)', min: 0, max: 6, step: 1, defaultValue: 0, unit: '' },
      { key: 'pedal', label: 'Pedal Expresión', min: 0, max: 1, step: 0.02, defaultValue: 1, unit: '%' },
      { key: 'mix', label: 'Mezcla', min: 0, max: 1, step: 0.02, defaultValue: 1, unit: '%' },
    ],
  },
  {
    type: 'ehx-pog',
    name: 'EHX POG (2005)',
    category: 'pitch',
    description: 'Octavador polifónico con seguimiento limpio de acordes para Sub Octava (-1) y Octava Arriba (+1).',
    stereoCapable: true,
    channelCompatibility: 'mono-and-stereo',
    defaultLatencySamples: 0,
    params: [
      { key: 'dryLevel', label: 'Dry', min: 0, max: 1, step: 0.02, defaultValue: 0.8, unit: '%' },
      { key: 'subOctLevel', label: 'Sub Octave (-1)', min: 0, max: 1, step: 0.02, defaultValue: 0.6, unit: '%' },
      { key: 'octUpLevel', label: 'Octave Up (+1)', min: 0, max: 1, step: 0.02, defaultValue: 0.55, unit: '%' },
      { key: 'lpToneHz', label: 'LP Filter', min: 1000, max: 9000, step: 100, defaultValue: 5800, unit: 'Hz' },
      { key: 'mix', label: 'Mezcla', min: 0, max: 1, step: 0.02, defaultValue: 1, unit: '%' },
    ],
  },
  {
    type: 'boss-ps3',
    name: 'BOSS PS-3 Digital Pitch Shifter/Delay (1994)',
    category: 'pitch',
    description:
      'Pitch Shifter y Delay digital de 11 modos (32 kHz / 16-bit): 3 delays (32–2000 ms), Detune, Pitch Fast/Slow (±2 oct), Inverse (reverso), Dual Detune, Detune+Pitch, Dual Pitch (salidas A/B diferenciadas) y Expression.',
    stereoCapable: true,
    channelCompatibility: 'mono-and-stereo',
    defaultLatencySamples: 0,
    params: [
      {
        key: 'mode',
        label: 'Modo (1–11)',
        min: 1,
        max: 11,
        step: 1,
        defaultValue: 5,
        unit: '',
        valueLabels: [
          '1: Delay 32–125ms',
          '2: Delay 125–500ms',
          '3: Delay 500–2000ms',
          '4: Detune',
          '5: Pitch Fast',
          '6: Pitch Slow',
          '7: Inverse (Rev)',
          '8: Dual Detune',
          '9: Detune + Pitch',
          '10: Dual Pitch',
          '11: Expression',
        ],
      },
      { key: 'balance', label: 'Balance (Dry/FX)', min: 0, max: 1, step: 0.02, defaultValue: 0.5, unit: '%' },
      { key: 'feedback', label: 'Feedback (M1–7)', min: 0, max: 0.92, step: 0.02, defaultValue: 0.35, unit: '%' },
      { key: 'delayTime', label: 'Delay Time (M1–3)', min: 0, max: 1, step: 0.02, defaultValue: 0.45, unit: '%' },
      { key: 'pitchA', label: 'Pitch A (±2 Oct)', min: -13, max: 13, step: 1, defaultValue: 12, unit: 'steps' },
      { key: 'pitchB', label: 'Pitch B (±2 Oct)', min: -13, max: 13, step: 1, defaultValue: -12, unit: 'steps' },
      { key: 'expression', label: 'Expression (M11)', min: 0, max: 1, step: 0.02, defaultValue: 0.5, unit: '%' },
      { key: 'mix', label: 'Mezcla', min: 0, max: 1, step: 0.02, defaultValue: 1, unit: '%' },
    ],
  },
  {
    type: 'boss-ps5',
    name: 'BOSS PS-5 Super Shifter (1999)',
    category: 'pitch',
    description: 'Pitch Shifter, Harmonist, Detune y T.Arm/Flutter con rango de ±24 semitonos.',
    stereoCapable: true,
    channelCompatibility: 'mono-and-stereo',
    defaultLatencySamples: 0,
    params: [
      { key: 'mode', label: 'Modo (0=Pitch/1=Harm/2=Det/3=Arm)', min: 0, max: 3, step: 1, defaultValue: 0, unit: '' },
      { key: 'pitchSt', label: 'Pitch', min: -24, max: 24, step: 1, defaultValue: 12, unit: 'st' },
      { key: 'balance', label: 'Balance', min: 0, max: 1, step: 0.02, defaultValue: 0.65, unit: '%' },
      { key: 'speed', label: 'Speed / Damping', min: 0, max: 1, step: 0.02, defaultValue: 0.4, unit: '%' },
      { key: 'mix', label: 'Mezcla', min: 0, max: 1, step: 0.02, defaultValue: 1, unit: '%' },
    ],
  },

  // ─── 6. FILTROS, AUTO-WAH Y EFECTOS ESPECIALES (5 PEDALES + SVF) ─────────
  {
    type: 'svf-filter',
    name: 'Filtro Resonante Variable (LP/BP/HP)',
    category: 'filter',
    description: 'Filtro TPT analógico multimodo (0=LP, 1=BP, 2=HP) con resonancia y empuje de entrada.',
    stereoCapable: true,
    channelCompatibility: 'mono-and-stereo',
    defaultLatencySamples: 0,
    params: [
      { key: 'mode', label: 'Modo (0 LP/1 BP/2 HP)', min: 0, max: 2, step: 1, defaultValue: 0, unit: '' },
      { key: 'cutoffHz', label: 'Corte', min: 40, max: 12000, step: 20, defaultValue: 2200, unit: 'Hz' },
      { key: 'resonance', label: 'Resonancia Q', min: 0.5, max: 8.0, step: 0.1, defaultValue: 1.2, unit: '' },
      { key: 'drive', label: 'Saturación Entrada', min: 0.8, max: 3.0, step: 0.1, defaultValue: 1.0, unit: '×' },
      { key: 'mix', label: 'Mezcla', min: 0, max: 1, step: 0.02, defaultValue: 1, unit: '%' },
    ],
  },
  {
    type: 'dod-fx25',
    name: 'DOD FX25 Envelope Filter (80s)',
    category: 'filter',
    description: 'Auto-wah analógico sensible a la dinámica de ejecución con barrido bandpass vocal.',
    stereoCapable: true,
    channelCompatibility: 'mono-and-stereo',
    defaultLatencySamples: 0,
    params: [
      { key: 'sensitivity', label: 'Sensitivity', min: 0.1, max: 2.0, step: 0.05, defaultValue: 0.9, unit: '' },
      { key: 'range', label: 'Range', min: 0.1, max: 1.0, step: 0.02, defaultValue: 0.65, unit: '%' },
      { key: 'mix', label: 'Blend (Mix)', min: 0, max: 1, step: 0.02, defaultValue: 1, unit: '%' },
    ],
  },
  {
    type: 'boss-ft2',
    name: 'BOSS FT-2 Dynamic Filter (1986)',
    category: 'filter',
    description: 'Filtro dinámico con modo Up, Down y Manual más control de Cutoff, Sens y Q.',
    stereoCapable: true,
    channelCompatibility: 'mono-and-stereo',
    defaultLatencySamples: 0,
    params: [
      { key: 'mode', label: 'Modo (0=Up/1=Down/2=Man)', min: 0, max: 2, step: 1, defaultValue: 0, unit: '' },
      { key: 'cutoffHz', label: 'Cutoff', min: 90, max: 2200, step: 20, defaultValue: 320, unit: 'Hz' },
      { key: 'sensitivity', label: 'Sens', min: 0.1, max: 2.0, step: 0.05, defaultValue: 1.0, unit: '' },
      { key: 'q', label: 'Q (Resonancia)', min: 0.7, max: 7.0, step: 0.1, defaultValue: 2.6, unit: '' },
      { key: 'mix', label: 'Mezcla', min: 0, max: 1, step: 0.02, defaultValue: 1, unit: '%' },
    ],
  },
  {
    type: 'lovetone-meatball',
    name: 'Lovetone Meatball (1995)',
    category: 'filter',
    description: 'Filtro experimental con envolvente Attack/Decay, resonancia extrema y modulación LFO.',
    stereoCapable: true,
    channelCompatibility: 'mono-and-stereo',
    defaultLatencySamples: 0,
    params: [
      { key: 'filterMode', label: 'Filtro (0 LP/1 BP/2 HP)', min: 0, max: 2, step: 1, defaultValue: 0, unit: '' },
      { key: 'sensitivity', label: 'Sensitivity', min: 0.1, max: 2.2, step: 0.05, defaultValue: 1.1, unit: '' },
      { key: 'attackMs', label: 'Attack', min: 2, max: 120, step: 2, defaultValue: 14, unit: 'ms' },
      { key: 'decayMs', label: 'Decay', min: 30, max: 600, step: 10, defaultValue: 180, unit: 'ms' },
      { key: 'cutoffHz', label: 'Intensity / Cutoff', min: 80, max: 2600, step: 20, defaultValue: 260, unit: 'Hz' },
      { key: 'resonance', label: 'Resonance', min: 0.8, max: 9.0, step: 0.2, defaultValue: 3.4, unit: '' },
      { key: 'modDepth', label: 'Modulación LFO', min: 0, max: 1, step: 0.02, defaultValue: 0.25, unit: '%' },
      { key: 'mix', label: 'Blend (Mix)', min: 0, max: 1, step: 0.02, defaultValue: 1, unit: '%' },
    ],
  },
  {
    type: 'dod-fx13-gonkulator',
    name: 'DOD FX13 Gonkulator (90s)',
    category: 'filter',
    description: 'Ring modulator metálico e inarmónico combinado con distorsión Grunge (Suck/Smear/Heave).',
    stereoCapable: true,
    channelCompatibility: 'mono-and-stereo',
    defaultLatencySamples: 0,
    params: [
      { key: 'suck', label: 'Suck (Distorsión)', min: 0.05, max: 1, step: 0.02, defaultValue: 0.55, unit: '%' },
      { key: 'smear', label: 'Smear (Ring Mod)', min: 0, max: 1, step: 0.02, defaultValue: 0.72, unit: '%' },
      { key: 'ringFreqHz', label: 'Portadora', min: 90, max: 320, step: 2, defaultValue: 138, unit: 'Hz' },
      { key: 'heaveDb', label: 'Heave (Nivel)', min: -16, max: 6, step: 0.5, defaultValue: -2, unit: 'dB' },
      { key: 'mix', label: 'Mezcla', min: 0, max: 1, step: 0.02, defaultValue: 1, unit: '%' },
    ],
  },
  {
    type: 'moog-mf102',
    name: 'Moog Moogerfooger MF-102 Ring Modulator',
    category: 'filter',
    description: 'Ring modulator Moog independiente con oscilador portador Lo/Hi, LFO dual y etapa Drive.',
    stereoCapable: true,
    channelCompatibility: 'mono-and-stereo',
    defaultLatencySamples: 0,
    params: [
      { key: 'drive', label: 'Drive', min: 0.6, max: 4.0, step: 0.1, defaultValue: 1.4, unit: '×' },
      { key: 'rangeHi', label: 'Rango (0=Lo / 1=Hi)', min: 0, max: 1, step: 1, defaultValue: 1, unit: '' },
      { key: 'frequency', label: 'Frequency', min: 0, max: 1, step: 0.01, defaultValue: 0.42, unit: '%' },
      { key: 'lfoWaveSq', label: 'LFO (0=Sin / 1=Sq)', min: 0, max: 1, step: 1, defaultValue: 0, unit: '' },
      { key: 'lfoRateHz', label: 'LFO Rate', min: 0.1, max: 22, step: 0.1, defaultValue: 2.2, unit: 'Hz' },
      { key: 'lfoAmount', label: 'LFO Amount', min: 0, max: 1, step: 0.02, defaultValue: 0.35, unit: '%' },
      { key: 'mix', label: 'Mix', min: 0, max: 1, step: 0.02, defaultValue: 0.7, unit: '%' },
    ],
  },

  // ─── 7. DINÁMICA: 2 COMPRESORES ESTUDIO + 2 PEDALES (SIN CS-2) ───────────
  {
    type: 'simple-compressor',
    name: 'Compresor Sencillo (1 Perilla)',
    category: 'dynamics',
    description: 'Compresor general de estudio de manejo sencillo e inmediato para nivelar pistas rápido.',
    stereoCapable: true,
    channelCompatibility: 'mono-and-stereo',
    defaultLatencySamples: 0,
    params: [
      { key: 'amount', label: 'Compresión', min: 0, max: 1, step: 0.02, defaultValue: 0.45, unit: '%' },
      { key: 'speed', label: 'Respuesta (Rápido/Lento)', min: 0, max: 1, step: 0.05, defaultValue: 0.35, unit: '' },
      { key: 'makeupDb', label: 'Ganancia', min: -6, max: 12, step: 0.5, defaultValue: 1.5, unit: 'dB' },
      { key: 'mix', label: 'Mezcla', min: 0, max: 1, step: 0.02, defaultValue: 1, unit: '%' },
    ],
  },
  {
    type: 'studio-compressor',
    name: 'Compresor VCA Avanzado',
    category: 'dynamics',
    description: 'Compresor de estudio completo con Attack, Release, Ratio, Threshold, Knee, SC HPF y Makeup.',
    stereoCapable: true,
    channelCompatibility: 'mono-and-stereo',
    defaultLatencySamples: 0,
    params: [
      { key: 'thresholdDb', label: 'Threshold', min: -40, max: 0, step: 0.5, defaultValue: -14, unit: 'dB' },
      { key: 'ratio', label: 'Ratio', min: 1.2, max: 20, step: 0.2, defaultValue: 4.0, unit: ':1' },
      { key: 'attackMs', label: 'Attack', min: 0.2, max: 80, step: 0.5, defaultValue: 8, unit: 'ms' },
      { key: 'releaseMs', label: 'Release', min: 15, max: 1200, step: 5, defaultValue: 140, unit: 'ms' },
      { key: 'kneeDb', label: 'Knee', min: 0, max: 18, step: 0.5, defaultValue: 4, unit: 'dB' },
      { key: 'makeupDb', label: 'Makeup Gain', min: -6, max: 18, step: 0.5, defaultValue: 3, unit: 'dB' },
      { key: 'sidechainHpfHz', label: 'SC HPF', min: 20, max: 250, step: 5, defaultValue: 40, unit: 'Hz' },
      { key: 'mix', label: 'Mezcla', min: 0, max: 1, step: 0.02, defaultValue: 1, unit: '%' },
    ],
  },
  {
    type: 'boss-cs3',
    name: 'BOSS CS-3 Compression Sustainer (1986)',
    category: 'dynamics',
    description: 'Pedal compresor con controles dedicados de Attack, Sustain, Tone y Level.',
    stereoCapable: true,
    channelCompatibility: 'mono-and-stereo',
    defaultLatencySamples: 0,
    params: [
      { key: 'sustain', label: 'Sustain', min: 0.05, max: 1, step: 0.02, defaultValue: 0.6, unit: '%' },
      { key: 'attack', label: 'Attack', min: 0, max: 1, step: 0.02, defaultValue: 0.5, unit: '%' },
      { key: 'tone', label: 'Tone', min: 0, max: 1, step: 0.02, defaultValue: 0.55, unit: '%' },
      { key: 'levelDb', label: 'Level', min: -12, max: 12, step: 0.5, defaultValue: 0, unit: 'dB' },
      { key: 'mix', label: 'Mezcla', min: 0, max: 1, step: 0.02, defaultValue: 1, unit: '%' },
    ],
  },
  {
    type: 'dod-fx84-milk-box',
    name: 'DOD FX84 Milk Box Compressor (90s)',
    category: 'dynamics',
    description: 'Pedal compresor con carácter cremoso, expansor de agudos (Hi Exp) y pegada en graves.',
    stereoCapable: true,
    channelCompatibility: 'mono-and-stereo',
    defaultLatencySamples: 0,
    params: [
      { key: 'comp', label: 'Compression', min: 0.05, max: 1, step: 0.02, defaultValue: 0.55, unit: '%' },
      { key: 'hiExp', label: 'Hi Exp', min: 0, max: 1, step: 0.02, defaultValue: 0.55, unit: '%' },
      { key: 'low', label: 'Low (Cream)', min: 0, max: 1, step: 0.02, defaultValue: 0.5, unit: '%' },
      { key: 'levelDb', label: 'Level', min: -12, max: 12, step: 0.5, defaultValue: 0, unit: 'dB' },
      { key: 'mix', label: 'Mezcla', min: 0, max: 1, step: 0.02, defaultValue: 1, unit: '%' },
    ],
  },
  {
    type: 'opto-compressor',
    name: 'Compresor Óptico LA-Style',
    category: 'dynamics',
    description: 'Compresión musical dependiente de RMS con ataque suave y recuperación natural.',
    stereoCapable: true,
    channelCompatibility: 'mono-and-stereo',
    defaultLatencySamples: 0,
    params: [
      { key: 'thresholdDb', label: 'Umbral', min: -28, max: 6, step: 0.5, defaultValue: -10, unit: 'dB' },
      { key: 'ratio', label: 'Ratio', min: 1.5, max: 10, step: 0.5, defaultValue: 4, unit: ':1' },
      { key: 'attackMs', label: 'Ataque', min: 5, max: 80, step: 1, defaultValue: 16, unit: 'ms' },
      { key: 'releaseMs', label: 'Release', min: 40, max: 450, step: 10, defaultValue: 160, unit: 'ms' },
      { key: 'makeupDb', label: 'Makeup', min: -6, max: 12, step: 0.5, defaultValue: 2, unit: 'dB' },
      { key: 'mix', label: 'Mezcla', min: 0, max: 1, step: 0.02, defaultValue: 1, unit: '%' },
    ],
  },
  {
    type: 'soft-limiter',
    name: 'Limitador Analógico Suave',
    category: 'dynamics',
    description: 'Control de picos suave con lookahead opcional para proteger buses o Master.',
    stereoCapable: true,
    channelCompatibility: 'mono-and-stereo',
    defaultLatencySamples: 0,
    params: [
      { key: 'thresholdMult', label: 'Umbral', min: 0.8, max: 4.0, step: 0.1, defaultValue: 2.2, unit: '×VU' },
      { key: 'drive', label: 'Empuje', min: 0.5, max: 2.5, step: 0.05, defaultValue: 1.0, unit: '×' },
      { key: 'lookaheadMs', label: 'Lookahead', min: 0, max: 5, step: 0.5, defaultValue: 0, unit: 'ms' },
      { key: 'mix', label: 'Mezcla', min: 0, max: 1, step: 0.02, defaultValue: 1, unit: '%' },
    ],
  },
  {
    type: 'brickwall-limiter',
    name: 'Limitador Brickwall de Estudio',
    category: 'dynamics',
    description: 'Techo de pico estricto con lookahead de 2 ms para masterización y protección final.',
    stereoCapable: true,
    channelCompatibility: 'mono-and-stereo',
    defaultLatencySamples: 96,
    params: [
      { key: 'ceilingDb', label: 'Techo', min: -12, max: 0, step: 0.5, defaultValue: -1.0, unit: 'dB' },
      { key: 'gainDb', label: 'Empuje', min: 0, max: 18, step: 0.5, defaultValue: 3.0, unit: 'dB' },
      { key: 'releaseMs', label: 'Release', min: 10, max: 400, step: 5, defaultValue: 80, unit: 'ms' },
      { key: 'mix', label: 'Mezcla', min: 0, max: 1, step: 0.02, defaultValue: 1, unit: '%' },
    ],
  },
  {
    type: 'noise-gate',
    name: 'Puerta de Ruido (Noise Gate)',
    category: 'dynamics',
    description: 'Atenúa soplido o fugas debajo del umbral con histéresis, Hold y rango configurable.',
    stereoCapable: true,
    channelCompatibility: 'mono-and-stereo',
    defaultLatencySamples: 0,
    params: [
      { key: 'thresholdDb', label: 'Threshold', min: -60, max: -6, step: 1, defaultValue: -28, unit: 'dB' },
      { key: 'attackMs', label: 'Attack', min: 0.5, max: 30, step: 0.5, defaultValue: 3, unit: 'ms' },
      { key: 'holdMs', label: 'Hold', min: 10, max: 400, step: 5, defaultValue: 60, unit: 'ms' },
      { key: 'releaseMs', label: 'Release', min: 20, max: 800, step: 10, defaultValue: 160, unit: 'ms' },
      { key: 'rangeDb', label: 'Atenuación', min: -60, max: 0, step: 1, defaultValue: -36, unit: 'dB' },
      { key: 'mix', label: 'Mezcla', min: 0, max: 1, step: 0.02, defaultValue: 1, unit: '%' },
    ],
  },
  {
    type: 'dynamic-expander',
    name: 'Expansor Dinámico',
    category: 'dynamics',
    description: 'Expande el rango dinámico debajo del umbral sin corte abrupto.',
    stereoCapable: true,
    channelCompatibility: 'mono-and-stereo',
    defaultLatencySamples: 0,
    params: [
      { key: 'thresholdDb', label: 'Threshold', min: -50, max: -6, step: 1, defaultValue: -24, unit: 'dB' },
      { key: 'ratio', label: 'Ratio', min: 1.2, max: 6.0, step: 0.2, defaultValue: 2.2, unit: ':1' },
      { key: 'attackMs', label: 'Attack', min: 1, max: 40, step: 0.5, defaultValue: 6, unit: 'ms' },
      { key: 'releaseMs', label: 'Release', min: 30, max: 600, step: 10, defaultValue: 150, unit: 'ms' },
      { key: 'mix', label: 'Mezcla', min: 0, max: 1, step: 0.02, defaultValue: 1, unit: '%' },
    ],
  },

  // ─── PROCESADORES ESTÉREO E IMAGEN ESPACIAL (SOLO MASTER) ─────────────────
  {
    type: 'stereo-imager',
    name: 'Procesador Estéreo M/S',
    category: 'spatial',
    description: 'Control Mid/Side de amplitud estéreo, balance L/R y centrado mono de subgraves.',
    stereoCapable: true,
    channelCompatibility: 'stereo-only',
    defaultLatencySamples: 0,
    params: [
      { key: 'width', label: 'Amplitud M/S', min: 0, max: 2.0, step: 0.05, defaultValue: 1.25, unit: '×' },
      { key: 'balance', label: 'Balance L/R', min: -1, max: 1, step: 0.05, defaultValue: 0, unit: '' },
      { key: 'bassMonoHz', label: 'Mono < Hz', min: 20, max: 250, step: 5, defaultValue: 90, unit: 'Hz' },
      { key: 'mix', label: 'Mezcla', min: 0, max: 1, step: 0.02, defaultValue: 1, unit: '%' },
    ],
  },
  {
    type: 'haas-spatializer',
    name: 'Espacializador Haas / Profundidad',
    category: 'spatial',
    description: 'Ensanchamiento psicoacústico con retardo Haas, realce lateral y crossfeed natural.',
    stereoCapable: true,
    channelCompatibility: 'stereo-only',
    defaultLatencySamples: 0,
    params: [
      { key: 'delayMs', label: 'Retardo Haas', min: 0.4, max: 22, step: 0.2, defaultValue: 6.5, unit: 'ms' },
      { key: 'sideBoostDb', label: 'Realce Lateral', min: -6, max: 6, step: 0.5, defaultValue: 1.5, unit: 'dB' },
      { key: 'crossfeed', label: 'Crossfeed', min: 0, max: 0.6, step: 0.02, defaultValue: 0.2, unit: '%' },
      { key: 'mix', label: 'Mezcla', min: 0, max: 1, step: 0.02, defaultValue: 0.8, unit: '%' },
    ],
  },
];

/**
 * Hidden backward-compatibility descriptor lookup for sessions/tests referencing
 * pre-CASE 1.0 generic processor IDs. Never listed in active UI catalogs.
 */
const LEGACY_HIDDEN_DESCRIPTORS: Record<string, UniversalProcessorDescriptor> = {
  'tape-saturator': {
    type: 'tape-saturator',
    name: 'Saturador Armónico Válvula/Cinta (Legacy)',
    category: 'saturation',
    description: 'Compatibilidad heredada reemplazada por CASE Reel Tape Machines.',
    stereoCapable: true,
    channelCompatibility: 'mono-and-stereo',
    defaultLatencySamples: 0,
    params: [
      { key: 'drive', label: 'Saturación', min: 0.5, max: 6.0, step: 0.1, defaultValue: 2.2, unit: '×' },
      { key: 'biasColor', label: 'Asimetría', min: -1, max: 1, step: 0.05, defaultValue: 0.25, unit: '' },
      { key: 'outputDb', label: 'Nivel Salida', min: -12, max: 6, step: 0.5, defaultValue: 0, unit: 'dB' },
      { key: 'mix', label: 'Mezcla', min: 0, max: 1, step: 0.02, defaultValue: 1, unit: '%' },
    ],
  },
  'tube-overdrive': {
    type: 'tube-overdrive',
    name: 'Overdrive de Válvula (Legacy)',
    category: 'saturation',
    description: 'Compatibilidad heredada.',
    stereoCapable: true,
    channelCompatibility: 'mono-and-stereo',
    defaultLatencySamples: 0,
    params: [
      { key: 'drive', label: 'Overdrive', min: 1, max: 15, step: 0.25, defaultValue: 4.5, unit: '×' },
      { key: 'warmth', label: 'Calidez Par', min: 0, max: 1, step: 0.05, defaultValue: 0.65, unit: '' },
      { key: 'toneHz', label: 'Tono LP', min: 1200, max: 8500, step: 100, defaultValue: 4200, unit: 'Hz' },
      { key: 'outputDb', label: 'Nivel Salida', min: -12, max: 6, step: 0.5, defaultValue: 0, unit: 'dB' },
      { key: 'mix', label: 'Mezcla', min: 0, max: 1, step: 0.02, defaultValue: 1, unit: '%' },
    ],
  },
  'analog-distortion': {
    type: 'analog-distortion',
    name: 'Distorsión Analógica (Legacy)',
    category: 'saturation',
    description: 'Compatibilidad heredada.',
    stereoCapable: true,
    channelCompatibility: 'mono-and-stereo',
    defaultLatencySamples: 0,
    params: [
      { key: 'drive', label: 'Distorsión', min: 1, max: 25, step: 0.5, defaultValue: 7.5, unit: '×' },
      { key: 'toneHz', label: 'Filtro Tono', min: 900, max: 7500, step: 100, defaultValue: 3400, unit: 'Hz' },
      { key: 'outputDb', label: 'Nivel Salida', min: -18, max: 6, step: 0.5, defaultValue: -1.5, unit: 'dB' },
      { key: 'mix', label: 'Mezcla', min: 0, max: 1, step: 0.02, defaultValue: 1, unit: '%' },
    ],
  },
  'vintage-fuzz': {
    type: 'vintage-fuzz',
    name: 'Fuzz Vintage (Legacy)',
    category: 'saturation',
    description: 'Compatibilidad heredada.',
    stereoCapable: true,
    channelCompatibility: 'mono-and-stereo',
    defaultLatencySamples: 0,
    params: [
      { key: 'fuzz', label: 'Fuzz', min: 1, max: 40, step: 0.5, defaultValue: 14, unit: '×' },
      { key: 'bias', label: 'Bias Transistor', min: -0.8, max: 0.8, step: 0.05, defaultValue: 0.25, unit: '' },
      { key: 'toneHz', label: 'Tono LP', min: 800, max: 6500, step: 100, defaultValue: 2600, unit: 'Hz' },
      { key: 'outputDb', label: 'Nivel Salida', min: -18, max: 6, step: 0.5, defaultValue: -2, unit: 'dB' },
      { key: 'mix', label: 'Mezcla', min: 0, max: 1, step: 0.02, defaultValue: 1, unit: '%' },
    ],
  },
  'mono-chorus': {
    type: 'mono-chorus',
    name: 'Chorus Analógico (Legacy Mono)',
    category: 'modulation',
    description: 'Compatibilidad heredada.',
    stereoCapable: false,
    channelCompatibility: 'mono-only',
    defaultLatencySamples: 0,
    params: [
      { key: 'rateHz', label: 'Velocidad', min: 0.15, max: 4.5, step: 0.05, defaultValue: 0.85, unit: 'Hz' },
      { key: 'depthMs', label: 'Profundidad', min: 0.5, max: 7.0, step: 0.2, defaultValue: 2.8, unit: 'ms' },
      { key: 'mix', label: 'Mezcla', min: 0, max: 1, step: 0.02, defaultValue: 0.55, unit: '%' },
    ],
  },
  'stereo-chorus': {
    type: 'stereo-chorus',
    name: 'Chorus Estéreo (Legacy)',
    category: 'modulation',
    description: 'Compatibilidad heredada.',
    stereoCapable: true,
    channelCompatibility: 'stereo-only',
    defaultLatencySamples: 0,
    params: [
      { key: 'rateHz', label: 'Velocidad', min: 0.15, max: 4.5, step: 0.05, defaultValue: 0.85, unit: 'Hz' },
      { key: 'depthMs', label: 'Profundidad', min: 0.5, max: 7.0, step: 0.2, defaultValue: 2.8, unit: 'ms' },
      { key: 'mix', label: 'Mezcla', min: 0, max: 1, step: 0.02, defaultValue: 0.55, unit: '%' },
    ],
  },
  'analog-flanger': {
    type: 'analog-flanger',
    name: 'Flanger Analógico (Legacy)',
    category: 'modulation',
    description: 'Compatibilidad heredada.',
    stereoCapable: true,
    channelCompatibility: 'mono-and-stereo',
    defaultLatencySamples: 0,
    params: [
      { key: 'rateHz', label: 'Velocidad', min: 0.05, max: 3.0, step: 0.05, defaultValue: 0.35, unit: 'Hz' },
      { key: 'depthMs', label: 'Profundidad', min: 0.3, max: 4.5, step: 0.1, defaultValue: 2.1, unit: 'ms' },
      { key: 'manualMs', label: 'Manual', min: 0.5, max: 5.0, step: 0.1, defaultValue: 1.4, unit: 'ms' },
      { key: 'feedback', label: 'Resonancia FB', min: -0.85, max: 0.85, step: 0.05, defaultValue: 0.55, unit: '' },
      { key: 'mix', label: 'Mezcla', min: 0, max: 1, step: 0.02, defaultValue: 0.6, unit: '%' },
    ],
  },
  'optical-phaser': {
    type: 'optical-phaser',
    name: 'Phaser Óptico (Legacy)',
    category: 'modulation',
    description: 'Compatibilidad heredada.',
    stereoCapable: true,
    channelCompatibility: 'mono-and-stereo',
    defaultLatencySamples: 0,
    params: [
      { key: 'rateHz', label: 'Velocidad', min: 0.08, max: 5.0, step: 0.05, defaultValue: 0.45, unit: 'Hz' },
      { key: 'depth', label: 'Profundidad', min: 0.1, max: 1.0, step: 0.02, defaultValue: 0.75, unit: '%' },
      { key: 'centerHz', label: 'Centro Freq', min: 220, max: 2400, step: 20, defaultValue: 780, unit: 'Hz' },
      { key: 'feedback', label: 'Feedback', min: -0.75, max: 0.75, step: 0.05, defaultValue: 0.45, unit: '' },
      { key: 'mix', label: 'Mezcla', min: 0, max: 1, step: 0.02, defaultValue: 0.65, unit: '%' },
    ],
  },
  'mono-tremolo': {
    type: 'mono-tremolo',
    name: 'Tremolo & Vibrato (Legacy Mono)',
    category: 'modulation',
    description: 'Compatibilidad heredada.',
    stereoCapable: false,
    channelCompatibility: 'mono-only',
    defaultLatencySamples: 0,
    params: [
      { key: 'rateHz', label: 'Velocidad', min: 0.5, max: 12, step: 0.1, defaultValue: 4.2, unit: 'Hz' },
      { key: 'tremDepth', label: 'Tremolo', min: 0, max: 1, step: 0.02, defaultValue: 0.65, unit: '%' },
      { key: 'vibDepthMs', label: 'Vibrato', min: 0, max: 3.5, step: 0.1, defaultValue: 0.4, unit: 'ms' },
      { key: 'mix', label: 'Mezcla', min: 0, max: 1, step: 0.02, defaultValue: 1, unit: '%' },
    ],
  },
  'tremolo-vibrato': {
    type: 'tremolo-vibrato',
    name: 'Tremolo & Vibrato (Legacy Estéreo)',
    category: 'modulation',
    description: 'Compatibilidad heredada.',
    stereoCapable: true,
    channelCompatibility: 'stereo-only',
    defaultLatencySamples: 0,
    params: [
      { key: 'rateHz', label: 'Velocidad', min: 0.5, max: 12, step: 0.1, defaultValue: 4.2, unit: 'Hz' },
      { key: 'tremDepth', label: 'Tremolo', min: 0, max: 1, step: 0.02, defaultValue: 0.65, unit: '%' },
      { key: 'vibDepthMs', label: 'Vibrato', min: 0, max: 3.5, step: 0.1, defaultValue: 0.4, unit: 'ms' },
      { key: 'stereoPhase', label: 'Fase L/R', min: 0, max: 180, step: 15, defaultValue: 90, unit: '°' },
      { key: 'mix', label: 'Mezcla', min: 0, max: 1, step: 0.02, defaultValue: 1, unit: '%' },
    ],
  },
  'bbd-delay': {
    type: 'bbd-delay',
    name: 'Delay BBD (Legacy)',
    category: 'time',
    description: 'Compatibilidad heredada.',
    stereoCapable: true,
    channelCompatibility: 'mono-and-stereo',
    defaultLatencySamples: 0,
    params: [
      { key: 'timeMs', label: 'Tiempo', min: 20, max: 750, step: 5, defaultValue: 240, unit: 'ms' },
      { key: 'feedback', label: 'Feedback', min: 0, max: 0.85, step: 0.02, defaultValue: 0.42, unit: '%' },
      { key: 'toneHz', label: 'Tono LP', min: 600, max: 8000, step: 100, defaultValue: 2800, unit: 'Hz' },
      { key: 'mix', label: 'Mezcla (Wet)', min: 0, max: 1, step: 0.02, defaultValue: 0.5, unit: '%' },
    ],
  },
  'digital-pingpong-delay': {
    type: 'digital-pingpong-delay',
    name: 'Delay Ping-Pong Estéreo (Legacy)',
    category: 'time',
    description: 'Compatibilidad heredada.',
    stereoCapable: true,
    channelCompatibility: 'stereo-only',
    defaultLatencySamples: 0,
    params: [
      { key: 'timeMs', label: 'Tiempo', min: 30, max: 900, step: 5, defaultValue: 320, unit: 'ms' },
      { key: 'feedback', label: 'Feedback', min: 0, max: 0.88, step: 0.02, defaultValue: 0.48, unit: '%' },
      { key: 'toneHz', label: 'Tono LP', min: 800, max: 10000, step: 100, defaultValue: 4800, unit: 'Hz' },
      { key: 'spread', label: 'Apertura', min: 0, max: 1, step: 0.05, defaultValue: 0.85, unit: '%' },
      { key: 'mix', label: 'Mezcla (Wet)', min: 0, max: 1, step: 0.02, defaultValue: 0.45, unit: '%' },
    ],
  },
  'reverse-delay': {
    type: 'reverse-delay',
    name: 'Reverse Delay (Legacy)',
    category: 'time',
    description: 'Compatibilidad heredada.',
    stereoCapable: true,
    channelCompatibility: 'mono-and-stereo',
    defaultLatencySamples: 0,
    params: [
      { key: 'windowMs', label: 'Ventana', min: 80, max: 850, step: 10, defaultValue: 360, unit: 'ms' },
      { key: 'feedback', label: 'Feedback', min: 0, max: 0.82, step: 0.02, defaultValue: 0.35, unit: '%' },
      { key: 'toneHz', label: 'Tono LP', min: 900, max: 9000, step: 100, defaultValue: 4200, unit: 'Hz' },
      { key: 'mix', label: 'Mezcla (Wet)', min: 0, max: 1, step: 0.02, defaultValue: 0.55, unit: '%' },
    ],
  },
  'spring-reverb': {
    type: 'spring-reverb',
    name: 'Reverb de Muelles (Legacy)',
    category: 'time',
    description: 'Compatibilidad heredada.',
    stereoCapable: true,
    channelCompatibility: 'stereo-only',
    defaultLatencySamples: 0,
    params: [
      { key: 'decay', label: 'Cola', min: 0.15, max: 0.92, step: 0.02, defaultValue: 0.62, unit: '%' },
      { key: 'damping', label: 'Amortiguación', min: 0.1, max: 0.9, step: 0.02, defaultValue: 0.45, unit: '%' },
      { key: 'width', label: 'Amplitud Estéreo', min: 0, max: 1, step: 0.05, defaultValue: 0.85, unit: '%' },
      { key: 'mix', label: 'Mezcla (Wet)', min: 0, max: 1, step: 0.02, defaultValue: 0.65, unit: '%' },
    ],
  },
  'studio-plate-reverb': {
    type: 'studio-plate-reverb',
    name: 'Reverb de Placa (Legacy)',
    category: 'time',
    description: 'Compatibilidad heredada.',
    stereoCapable: true,
    channelCompatibility: 'stereo-only',
    defaultLatencySamples: 0,
    params: [
      { key: 'decay', label: 'Cola', min: 0.2, max: 0.95, step: 0.02, defaultValue: 0.72, unit: '%' },
      { key: 'predelayMs', label: 'Pre-Delay', min: 0, max: 90, step: 2, defaultValue: 18, unit: 'ms' },
      { key: 'damping', label: 'Amortiguación', min: 0.1, max: 0.9, step: 0.02, defaultValue: 0.35, unit: '%' },
      { key: 'width', label: 'Amplitud Estéreo', min: 0, max: 1, step: 0.05, defaultValue: 0.9, unit: '%' },
      { key: 'mix', label: 'Mezcla (Wet)', min: 0, max: 1, step: 0.02, defaultValue: 0.5, unit: '%' },
    ],
  },
  'reverse-reverb': {
    type: 'reverse-reverb',
    name: 'Reverse Reverb (Legacy)',
    category: 'time',
    description: 'Compatibilidad heredada.',
    stereoCapable: true,
    channelCompatibility: 'stereo-only',
    defaultLatencySamples: 0,
    params: [
      { key: 'sizeMs', label: 'Duración', min: 120, max: 850, step: 10, defaultValue: 420, unit: 'ms' },
      { key: 'damping', label: 'Amortiguación', min: 0.1, max: 0.85, step: 0.02, defaultValue: 0.32, unit: '%' },
      { key: 'diffusion', label: 'Difusión', min: 0.2, max: 0.9, step: 0.05, defaultValue: 0.7, unit: '%' },
      { key: 'width', label: 'Amplitud Estéreo', min: 0, max: 1, step: 0.05, defaultValue: 0.9, unit: '%' },
      { key: 'mix', label: 'Mezcla (Wet)', min: 0, max: 1, step: 0.02, defaultValue: 0.55, unit: '%' },
    ],
  },
};

export function getRegisteredUniversalCatalog(): readonly UniversalProcessorDescriptor[] {
  return universalProcessorRegistry.listDescriptors();
}

export function getProcessorDescriptor(type: UniversalProcessorType): UniversalProcessorDescriptor {
  if (universalProcessorRegistry.has(type)) {
    return universalProcessorRegistry.getDescriptor(type);
  }
  return (
    UNIVERSAL_PROCESSOR_CATALOG.find((p) => p.type === type) ??
    LEGACY_HIDDEN_DESCRIPTORS[type] ??
    UNIVERSAL_PROCESSOR_CATALOG[0]
  );
}

export function isProcessorCompatibleWithFormat(
  typeOrDescriptor: UniversalProcessorType | UniversalProcessorDescriptor,
  format: 'mono' | 'stereo'
): boolean {
  const desc =
    typeof typeOrDescriptor === 'string'
      ? getProcessorDescriptor(typeOrDescriptor)
      : typeOrDescriptor;
  const compat = desc.channelCompatibility ?? (desc.stereoCapable ? 'mono-and-stereo' : 'mono-only');
  if (format === 'mono') {
    return compat === 'mono-and-stereo' || compat === 'mono-only';
  }
  return compat === 'mono-and-stereo' || compat === 'stereo-only';
}

export function getCompatibleCatalogForFormat(
  format: 'mono' | 'stereo'
): readonly UniversalProcessorDescriptor[] {
  return getRegisteredUniversalCatalog().filter((desc) =>
    isProcessorCompatibleWithFormat(desc, format)
  );
}

export function getMonoInsertCatalog(): readonly UniversalProcessorDescriptor[] {
  return getCompatibleCatalogForFormat('mono');
}

export function getStereoMasterCatalog(): readonly UniversalProcessorDescriptor[] {
  return getCompatibleCatalogForFormat('stereo');
}

export function getDefaultParamsForProcessor(type: UniversalProcessorType): Record<string, number> {
  if (universalProcessorRegistry.has(type)) {
    return universalProcessorRegistry.getDefaultParams(type);
  }
  const desc = getProcessorDescriptor(type);
  const out: Record<string, number> = {};
  for (let i = 0; i < desc.params.length; i++) {
    out[desc.params[i].key] = desc.params[i].defaultValue;
  }
  return out;
}

export function getDefaultParamsForRoute(
  type: UniversalProcessorType,
  routeKind: 'insert' | 'parallel-fx'
): Record<string, number> {
  const params = getDefaultParamsForProcessor(type);
  if (routeKind === 'parallel-fx' && 'mix' in params) {
    params.mix = 1.0;
  }
  return params;
}

/**
 * Stateful, DOM-free, zero-runtime-allocation DSP processor instance
 * backing every CASE 1.0 universal rack slot across all portastudio emulations.
 */
export class UniversalDspProcessorInstance implements DspProcessorInstance {
  public readonly sampleRate: number;
  private type: UniversalProcessorType = 'bypass';
  private paramsType: UniversalProcessorType | null = null;
  private bypassed = false;
  private params: Record<string, number> = {};
  private defaultParamsForType: Record<string, number> = {};
  private latencySamples = 0;

  // Studio EQ biquads
  private hpfL: BiquadFilter | null = null;
  private hpfR: BiquadFilter | null = null;
  private tiltL: BiquadFilter | null = null;
  private tiltR: BiquadFilter | null = null;
  private busEqLowL: BiquadFilter | null = null;
  private busEqLowR: BiquadFilter | null = null;
  private busEqHighL: BiquadFilter | null = null;
  private busEqHighR: BiquadFilter | null = null;

  // Studio dynamics + lookahead
  private compEnv = 0;
  private lookaheadBufL: Float32Array | null = null;
  private lookaheadBufR: Float32Array | null = null;
  private lookaheadWriteIdx = 0;
  private lookaheadGain = 1;
  private simpleComp: SimpleCompressorDsp | null = null;
  private studioComp: StudioCompressorDsp | null = null;
  private brickwallLim: BrickwallLimiterDsp | null = null;
  private noiseGate: NoiseGateDsp | null = null;
  private dynamicExp: DynamicExpanderDsp | null = null;
  private console3Eq: Console3BandEqDsp | null = null;
  private svfFilter: SvfFilterDsp | null = null;
  private stereoImager: StereoImagerDsp | null = null;
  private haasSpatial: HaasSpatializerDsp | null = null;

  // Cat 1: Dirt / Overdrive / Fuzz (9 pedals + Reel Tape Machines + Geloso G-257 + Tube Amp Mod + Line Transformer)
  private reelTape: ReelTapeMachinesDsp | null = null;
  private gelosoG257: GelosoG257TapeDsp | null = null;
  private gelosoTubeAmp: GelosoG257TubeAmpDsp | null = null;
  private lineTransformer: LineTransformerDsp | null = null;
  private procoRat: ProCoRatDsp | null = null;
  private bossSd1: BossSd1Dsp | null = null;
  private bossDs2: BossDs2Dsp | null = null;
  private bossHm2: BossHm2Dsp | null = null;
  private russianBigMuff: EhxRussianBigMuffDsp | null = null;
  private ehxLpb1: EhxLpb1Dsp | null = null;
  private mxrMicroAmp: MxrMicroAmpDsp | null = null;
  private fuzzFactory: ZvexFuzzFactoryDsp | null = null;
  private shredMaster: MarshallShredMasterDsp | null = null;
  private dodGrunge: DodFx69GrungeDsp | null = null;
  private woollyMammoth: ZvexWoollyMammothDsp | null = null;

  // Cat 2: Modulation (7 processors)
  private bossCh1: BossCh1SuperChorusDsp | null = null;
  private smallClone: EhxSmallCloneDsp | null = null;
  private bossBf3: BossBf3FlangerDsp | null = null;
  private bossPh3: BossPh3PhaserDsp | null = null;
  private bossVb2: BossVb2VibratoDsp | null = null;
  private bossPn2: BossPn2TremoloPanDsp | null = null;
  private uniVibe: HendrixUniVibeDsp | null = null;

  // Cat 3 & 4: Delays, Reverbs & Rack FX (8 processors)
  private bossDm2: BossDm2DelayDsp | null = null;
  private ibanezAd9: IbanezAd9DelayDsp | null = null;
  private bossDd3: BossDd3DelayDsp | null = null;
  private line6Dl4: Line6Dl4Dsp | null = null;
  private bossRv3: BossRv3Dsp | null = null;
  private holyGrail: EhxHolyGrailDsp | null = null;
  private yamahaSpx90: YamahaSpx90Dsp | null = null;
  private alesisMidiverb2: AlesisMidiverbIIDsp | null = null;

  // Cat 5: Pitch & Octavers (5 processors)
  private bossOc2: BossOc2OctaveDsp | null = null;
  private whammy: DigiTechWhammyDsp | null = null;
  private ehxPog: EhxPogDsp | null = null;
  private bossPs3: BossPs3Dsp | null = null;
  private bossPs5: BossPs5SuperShifterDsp | null = null;

  // Cat 6: Filters, Auto-Wah & Ring Mod (5 processors)
  private dodFx25: DodFx25Dsp | null = null;
  private bossFt2: BossFt2Dsp | null = null;
  private meatball: LovetoneMeatballDsp | null = null;
  private gonkulator: DodFx13GonkulatorDsp | null = null;
  private moogMf102: MoogMf102RingModDsp | null = null;

  // Cat 7: Pedal Compressors (2 processors)
  private bossCs3: BossCs3CompressorDsp | null = null;
  private milkBox: DodFx84MilkBoxDsp | null = null;

  // Legacy hidden compatibility instances
  private static readonly COMB_LENGTHS_L = [1387, 1613, 1879, 2111];
  private static readonly COMB_LENGTHS_R = [1439, 1667, 1931, 2179];
  private static readonly AP_LENGTHS_L = [225, 341];
  private static readonly AP_LENGTHS_R = [241, 373];
  private combBufL: Float32Array[] | null = null;
  private combBufR: Float32Array[] | null = null;
  private readonly combIdxL = new Int32Array(4);
  private readonly combIdxR = new Int32Array(4);
  private readonly combLpL = new Float64Array(4);
  private readonly combLpR = new Float64Array(4);
  private apBufL: Float32Array[] | null = null;
  private apBufR: Float32Array[] | null = null;
  private readonly apIdxL = new Int32Array(2);
  private readonly apIdxR = new Int32Array(2);
  private delayBufL: Float32Array | null = null;
  private delayBufR: Float32Array | null = null;
  private delayWriteIdx = 0;
  private delayLpL = 0;
  private delayLpR = 0;
  private delayLfoPhase = 0;
  private chorusBufL: Float32Array | null = null;
  private chorusBufR: Float32Array | null = null;
  private chorusWriteIdx = 0;
  private chorusPhase = 0;
  private tubeOd: TubeOverdriveDsp | null = null;
  private analogDist: AnalogDistortionDsp | null = null;
  private vintageFuzz: VintageFuzzDsp | null = null;
  private analogFlanger: AnalogFlangerDsp | null = null;
  private opticalPhaser: OpticalPhaserDsp | null = null;
  private tremoloVib: TremoloVibratoDsp | null = null;
  private pingPongDelay: PingPongDelayDsp | null = null;
  private reverseDelay: ReverseDelayDsp | null = null;
  private plateReverb: PlateReverbDsp | null = null;
  private reverseReverb: ReverseReverbDsp | null = null;

  // Cached scalar parameters
  private deterministicSlotHash = 0;
  private parallelWetOnly = false;
  private targetMix = 1;
  private smoothedMix = 1;
  private cachedMix = 1;
  private cachedDryMix = 0;
  private cP0 = 0;
  private cP1 = 0;
  private cP2 = 0;
  private cP3 = 0;
  private cP4 = 0;
  private cP5 = 0;
  private cP6 = 0;
  private cD0 = 0;
  private cD1 = 0;
  private cD2 = 0;
  private tapeSatDcInL = 0;
  private tapeSatDcOutL = 0;
  private tapeSatDcInR = 0;
  private tapeSatDcOutR = 0;

  private readonly studioCompParams = {
    thresholdDb: -14,
    ratio: 4.0,
    attackMs: 8,
    releaseMs: 140,
    kneeDb: 4,
    makeupDb: 3,
    sidechainHpfHz: 40,
  };
  private readonly noiseGateParams = {
    thresholdDb: -28,
    attackMs: 3,
    holdMs: 60,
    releaseMs: 160,
    rangeDb: -36,
  };
  private readonly dynamicExpParams = {
    thresholdDb: -24,
    ratio: 2.2,
    attackMs: 6,
    releaseMs: 150,
  };

  private readonly scratchDryRef: StereoSamplePair = { left: 0, right: 0 };
  private readonly scratchWet: StereoSamplePair = { left: 0, right: 0 };
  private readonly console3EqCfg = {
    lowFreqHz: 90,
    lowGainDb: 0,
    midFreqHz: 1100,
    midGainDb: 0,
    midQ: 1.2,
    highFreqHz: 8000,
    highGainDb: 0,
  };
  private readonly reelTapeCfg = { ...DEFAULT_REEL_TAPE_PARAMS };
  private readonly gelosoG257Cfg = { ...DEFAULT_GELOSO_G257_PARAMS };
  private readonly gelosoTubeAmpCfg = { ...DEFAULT_GELOSO_TUBE_AMP_PARAMS };
  private readonly lineTxCfg = {
    voicing: 0,
    crushDb: 6.0,
    crushX2: 0,
    boost: 0,
    strength: 5.0,
    morph: 0,
    dna: 0,
    oversampling: 1,
    dcFilter: 1,
    outGainDb: 0,
  };
  private readonly procoRatCfg = {
    version: 0,
    capMod: 1,
    opAmp: 0,
    ruetz: 0,
    filter: 0.38,
    immediate: false,
  };
  private readonly ehxLpb1Cfg = { boost: DEFAULT_EHX_LPB1_PARAMS.boost };
  private readonly mxrMicroAmpCfg = { gain: DEFAULT_MXR_MICRO_AMP_PARAMS.gain };
  private oversamplingCeiling = 32;
  private readonly mixSmoothAlpha: number;
  private readonly lookaheadAtkCoeff: number;
  private readonly lookaheadRelCoeff: number;
  private blockScratchDryL: Float64Array | null = null;
  private blockScratchDryR: Float64Array | null = null;

  constructor(sampleRate: number, type: UniversalProcessorType = 'bypass', params?: Record<string, number>) {
    this.sampleRate = sampleRate;
    this.mixSmoothAlpha = scaleExpAlphaFrom48k(0.015, sampleRate);
    this.lookaheadAtkCoeff = scaleExpAlphaFrom48k(0.25, sampleRate);
    this.lookaheadRelCoeff = scaleExpAlphaFrom48k(0.004, sampleRate);
    this.configure(type, params, false, true);
  }

  private ensureHpfAllocated(): void {
    if (this.hpfL) return;
    this.hpfL = new BiquadFilter(this.sampleRate);
    this.hpfR = new BiquadFilter(this.sampleRate);
  }

  private ensureTiltAllocated(): void {
    if (this.tiltL) return;
    this.tiltL = new BiquadFilter(this.sampleRate);
    this.tiltR = new BiquadFilter(this.sampleRate);
  }

  private ensureBusEqAllocated(): void {
    if (this.busEqLowL) return;
    this.busEqLowL = new BiquadFilter(this.sampleRate);
    this.busEqLowR = new BiquadFilter(this.sampleRate);
    this.busEqHighL = new BiquadFilter(this.sampleRate);
    this.busEqHighR = new BiquadFilter(this.sampleRate);
  }

  private ensureLookaheadAllocated(): void {
    if (this.lookaheadBufL) return;
    const maxLookahead = Math.ceil(this.sampleRate * 0.01) + 8;
    this.lookaheadBufL = new Float32Array(maxLookahead);
    this.lookaheadBufR = new Float32Array(maxLookahead);
  }

  private ensureSpringReverbAllocated(): void {
    if (this.combBufL) return;
    const srScale = Math.max(1, this.sampleRate / 44100);
    this.combBufL = UniversalDspProcessorInstance.COMB_LENGTHS_L.map(
      (n) => new Float32Array(Math.ceil(n * srScale) + 8)
    );
    this.combBufR = UniversalDspProcessorInstance.COMB_LENGTHS_R.map(
      (n) => new Float32Array(Math.ceil(n * srScale) + 8)
    );
    this.apBufL = UniversalDspProcessorInstance.AP_LENGTHS_L.map(
      (n) => new Float32Array(Math.ceil(n * srScale) + 8)
    );
    this.apBufR = UniversalDspProcessorInstance.AP_LENGTHS_R.map(
      (n) => new Float32Array(Math.ceil(n * srScale) + 8)
    );
  }

  private ensureBbdDelayAllocated(): void {
    if (this.delayBufL) return;
    const maxDelaySamples = Math.ceil(this.sampleRate * 1.0) + 16;
    this.delayBufL = new Float32Array(maxDelaySamples);
    this.delayBufR = new Float32Array(maxDelaySamples);
  }

  private ensureChorusAllocated(): void {
    if (this.chorusBufL) return;
    const maxChorusSamples = Math.ceil(this.sampleRate * 0.08) + 16;
    this.chorusBufL = new Float32Array(maxChorusSamples);
    this.chorusBufR = new Float32Array(maxChorusSamples);
  }

  public applyAutomatedParam(paramKey: string, value: number): void {
    if (!Number.isFinite(value)) return;
    this.params[paramKey] = value;
    this.syncConfiguredParameters(false);
  }

  public configure(
    type: UniversalProcessorType,
    params?: Record<string, number>,
    bypassed = false,
    immediate = false
  ): void {
    const typeChanged = type !== this.type;
    this.type = type;
    this.bypassed = bypassed;

    if (typeChanged || this.paramsType !== type) {
      const defaults = getDefaultParamsForProcessor(type);
      this.defaultParamsForType = defaults;
      this.paramsType = type;
      this.params = { ...defaults };
    } else {
      for (const k in this.defaultParamsForType) {
        this.params[k] = this.defaultParamsForType[k];
      }
    }
    if (params) {
      for (const k in params) {
        this.params[k] = params[k];
      }
    }

    if (typeChanged) {
      this.reset();
    }

    this.syncConfiguredParameters(immediate || typeChanged);
  }

  private syncConfiguredParameters(immediateSync: boolean): void {
    const type = this.type;
    this.latencySamples = 0;
    const nextMix = this.clampParam('mix', 0, 1, 1);
    this.targetMix = nextMix;
    if (immediateSync) {
      this.smoothedMix = nextMix;
      this.cachedMix = nextMix;
      this.cachedDryMix = this.parallelWetOnly ? 0 : 1 - nextMix;
    }

    if (this.bypassed || type === 'bypass') {
      return;
    }

    switch (type) {
      case 'bypass':
        break;
      case 'hpf-80hz': {
        this.ensureHpfAllocated();
        const hz = this.clampParam('cutoffHz', 30, 320, 80);
        this.hpfL!.setParameters('highpass', hz, 0.707, 0, immediateSync);
        this.hpfR!.setParameters('highpass', hz, 0.707, 0, immediateSync);
        break;
      }
      case 'warm-tilt': {
        this.ensureTiltAllocated();
        const hz = this.clampParam('freqHz', 800, 6000, 2500);
        const db = this.clampParam('gainDb', -9, 9, -2.5);
        this.tiltL!.setParameters('highshelf', hz, 0.707, db, immediateSync);
        this.tiltR!.setParameters('highshelf', hz, 0.707, db, immediateSync);
        break;
      }
      case 'parametric-bus-eq': {
        this.ensureBusEqAllocated();
        const lowHz = this.clampParam('lowFreqHz', 45, 400, 110);
        const lowDb = this.clampParam('lowGainDb', -12, 12, 0);
        const highHz = this.clampParam('highFreqHz', 1500, 10000, 5000);
        const highDb = this.clampParam('highGainDb', -12, 12, 0);
        this.busEqLowL!.setParameters('peaking', lowHz, 0.9, lowDb, immediateSync);
        this.busEqLowR!.setParameters('peaking', lowHz, 0.9, lowDb, immediateSync);
        this.busEqHighL!.setParameters('peaking', highHz, 0.9, highDb, immediateSync);
        this.busEqHighR!.setParameters('peaking', highHz, 0.9, highDb, immediateSync);
        break;
      }
      case 'console-3band-eq': {
        if (!this.console3Eq) this.console3Eq = new Console3BandEqDsp(this.sampleRate);
        const cfg = this.console3EqCfg;
        cfg.lowFreqHz = this.clampParam('lowFreqHz', 40, 250, 90);
        cfg.lowGainDb = this.clampParam('lowGainDb', -12, 12, 0);
        cfg.midFreqHz = this.clampParam('midFreqHz', 250, 5000, 1100);
        cfg.midGainDb = this.clampParam('midGainDb', -12, 12, 0);
        cfg.midQ = this.clampParam('midQ', 0.5, 4.0, 1.2);
        cfg.highFreqHz = this.clampParam('highFreqHz', 2500, 14000, 8000);
        cfg.highGainDb = this.clampParam('highGainDb', -12, 12, 0);
        this.console3Eq.configure(cfg, immediateSync);
        break;
      }
      case 'svf-filter':
        if (!this.svfFilter) this.svfFilter = new SvfFilterDsp(this.sampleRate);
        this.cP0 = this.clampParam('mode', 0, 2, 0);
        this.cP1 = this.clampParam('cutoffHz', 40, 12000, 2200);
        this.cP2 = this.clampParam('resonance', 0.5, 8.0, 1.2);
        this.cP3 = this.clampParam('drive', 0.8, 3.0, 1.0);
        break;

      // ─── Cat 1: Dirt / Overdrive / Fuzz ───────────────────────────────────
      case 'case-reel-tape': {
        if (!this.reelTape) {
          this.reelTape = new ReelTapeMachinesDsp(this.sampleRate);
          if (this.deterministicSlotHash !== 0) {
            this.reelTape.setDeterministicSeed(this.deterministicSlotHash);
          }
        }
        const cfg = this.reelTapeCfg;
        cfg.machine = this.clampParam('machine', 0, 1, DEFAULT_REEL_TAPE_PARAMS.machine);
        cfg.tapeType = this.clampParam('tapeType', 0, 1, DEFAULT_REEL_TAPE_PARAMS.tapeType);
        cfg.speed = this.clampParam('speed', 0, 1, DEFAULT_REEL_TAPE_PARAMS.speed);
        cfg.bias = this.clampParam('bias', 0, 2, DEFAULT_REEL_TAPE_PARAMS.bias);
        cfg.inputGainDb = this.clampParam('inputGainDb', -24, 24, DEFAULT_REEL_TAPE_PARAMS.inputGainDb);
        cfg.outputGainDb = this.clampParam('outputGainDb', -24, 24, DEFAULT_REEL_TAPE_PARAMS.outputGainDb);
        cfg.ioLink = this.clampParam('ioLink', 0, 1, DEFAULT_REEL_TAPE_PARAMS.ioLink);
        cfg.calibrationDb = this.clampParam('calibrationDb', -24, -12, DEFAULT_REEL_TAPE_PARAMS.calibrationDb);
        cfg.calibrationType = this.clampParam('calibrationType', 0, 1, DEFAULT_REEL_TAPE_PARAMS.calibrationType);
        cfg.bassAlignmentDb = this.clampParam('bassAlignmentDb', -6, 6, DEFAULT_REEL_TAPE_PARAMS.bassAlignmentDb);
        cfg.wowFlutterPct = this.clampParam('wowFlutterPct', 0, 100, DEFAULT_REEL_TAPE_PARAMS.wowFlutterPct);
        cfg.noiseReductionDb = this.clampParam('noiseReductionDb', -80, 0, DEFAULT_REEL_TAPE_PARAMS.noiseReductionDb);
        cfg.hissAutomute = this.clampParam('hissAutomute', 0, 1, DEFAULT_REEL_TAPE_PARAMS.hissAutomute);
        cfg.vuBallistics = this.clampParam('vuBallistics', 0, 2, DEFAULT_REEL_TAPE_PARAMS.vuBallistics);
        cfg.groupId = this.clampParam('groupId', 0, 8, DEFAULT_REEL_TAPE_PARAMS.groupId);
        cfg.mix = this.clampParam('mix', 0, 1, DEFAULT_REEL_TAPE_PARAMS.mix);
        this.reelTape.configure(cfg, immediateSync);
        this.reelTape.setMaxOversamplingFactor(this.oversamplingCeiling);
        this.latencySamples = this.reelTape.getLatencySamples();
        break;
      }
      case 'geloso-g257-tape': {
        if (!this.gelosoG257) {
          this.gelosoG257 = new GelosoG257TapeDsp(this.sampleRate);
          if (this.deterministicSlotHash !== 0) {
            this.gelosoG257.setDeterministicSeed(this.deterministicSlotHash);
          }
        }
        const cfg = this.gelosoG257Cfg;
        cfg.recordLevelDb = this.clampParam('recordLevelDb', -12, 24, DEFAULT_GELOSO_G257_PARAMS.recordLevelDb);
        cfg.playbackLevelDb = this.clampParam('playbackLevelDb', -18, 18, DEFAULT_GELOSO_G257_PARAMS.playbackLevelDb);
        cfg.noise = this.clampParam('noise', 0, 1, DEFAULT_GELOSO_G257_PARAMS.noise);
        cfg.wowFlutter = this.clampParam('wowFlutter', 0, 1, DEFAULT_GELOSO_G257_PARAMS.wowFlutter);
        this.gelosoG257.configure(cfg, immediateSync);
        this.gelosoG257.setMaxOversamplingFactor(this.oversamplingCeiling);
        this.latencySamples = this.gelosoG257.getLatencySamples();
        break;
      }
      case 'geloso-g257-tube-amp': {
        if (!this.gelosoTubeAmp) {
          this.gelosoTubeAmp = new GelosoG257TubeAmpDsp(this.sampleRate);
        }
        const cfg = this.gelosoTubeAmpCfg;
        cfg.circuit = this.clampParam('circuit', 0, 1, DEFAULT_GELOSO_TUBE_AMP_PARAMS.circuit);
        cfg.gain = this.clampParam('gain', 0, 1, DEFAULT_GELOSO_TUBE_AMP_PARAMS.gain);
        cfg.tone = this.clampParam('tone', 0, 1, DEFAULT_GELOSO_TUBE_AMP_PARAMS.tone);
        cfg.master = this.clampParam('master', 0, 1, DEFAULT_GELOSO_TUBE_AMP_PARAMS.master);
        cfg.outputSystem = this.clampParam('outputSystem', 0, 4, DEFAULT_GELOSO_TUBE_AMP_PARAMS.outputSystem);
        cfg.outputLevelDb = this.clampParam('outputLevelDb', -18, 12, DEFAULT_GELOSO_TUBE_AMP_PARAMS.outputLevelDb);
        this.gelosoTubeAmp.configure(cfg, immediateSync);
        this.gelosoTubeAmp.setMaxOversamplingFactor(this.oversamplingCeiling);
        this.latencySamples = this.gelosoTubeAmp.getLatencySamples();
        break;
      }
      case 'tape-saturator': {
        const drive = this.clampParam('drive', 0.5, 6.0, 2.2);
        const asym = this.clampParam('biasColor', -1, 1, 0.25);
        const outDb = this.clampParam('outputDb', -12, 6, 0);
        const ref = NOMINAL_0VU_INTERNAL * 2.0;
        const trim = Math.pow(10, outDb / 20);
        this.cP0 = drive / ref;
        this.cP1 = Math.max(0.55, 1 + asym * 0.35);
        this.cP2 = Math.max(0.55, 1 - asym * 0.35);
        this.cD0 = (ref * trim) / Math.max(1, Math.pow(drive, 0.55));
        this.cD1 = Math.exp((-2 * Math.PI * 8) / this.sampleRate);
        break;
      }
      case 'line-transformer': {
        if (!this.lineTransformer) this.lineTransformer = new LineTransformerDsp(this.sampleRate);
        const cfg = this.lineTxCfg;
        cfg.voicing = this.clampParam('voicing', 0, 5, 0);
        cfg.crushDb = this.clampParam('crushDb', 0, 24, 6.0);
        cfg.crushX2 = this.clampParam('crushX2', 0, 1, 0);
        cfg.boost = this.clampParam('boost', 0, 1, 0);
        cfg.strength = this.clampParam('strength', 0, 10, 5.0);
        cfg.morph = this.clampParam('morph', 0, 1, 0);
        cfg.dna = this.clampParam('dna', 0, 1, 0);
        cfg.oversampling = this.clampParam('oversampling', 0, 5, 1);
        cfg.dcFilter = this.clampParam('dcFilter', 0, 1, 1);
        cfg.outGainDb = this.clampParam('outGainDb', -12, 12, 0);
        this.lineTransformer.configure(cfg, immediateSync);
        this.lineTransformer.setMaxOversamplingFactor(this.oversamplingCeiling);
        this.latencySamples = this.lineTransformer.getLatencySamples();
        break;
      }
      case 'proco-rat': {
        if (!this.procoRat) this.procoRat = new ProCoRatDsp(this.sampleRate);
        this.cP0 = this.clampParam('dist', 0.05, 1, 0.52);
        this.cP1 = this.clampParam('levelDb', -18, 6, -2);
        const cfg = this.procoRatCfg;
        cfg.version = this.clampParam('version', 0, 5, 0);
        cfg.capMod = this.clampParam('capMod', 0, 2, 1);
        cfg.opAmp = this.clampParam('opAmp', 0, 2, 0);
        cfg.ruetz = this.clampParam('ruetz', 0, 1, 0);
        cfg.filter = this.clampParam('filter', 0, 1, 0.38);
        cfg.immediate = immediateSync;
        this.procoRat.configure(cfg);
        break;
      }
      case 'boss-sd1':
        if (!this.bossSd1) this.bossSd1 = new BossSd1Dsp(this.sampleRate);
        this.cP0 = this.clampParam('drive', 0.05, 1, 0.48);
        this.cP1 = this.clampParam('levelDb', -14, 6, 0);
        this.bossSd1.configure(this.clampParam('tone', 0, 1, 0.55), immediateSync);
        break;
      case 'boss-ds2':
        if (!this.bossDs2) this.bossDs2 = new BossDs2Dsp(this.sampleRate);
        this.cP0 = this.clampParam('turboMode', 0, 1, 1);
        this.cP1 = this.clampParam('dist', 0.05, 1, 0.58);
        this.cP2 = this.clampParam('levelDb', -18, 6, -2);
        this.bossDs2.configure(this.cP0, this.clampParam('tone', 0, 1, 0.55), immediateSync);
        break;
      case 'boss-hm2':
        if (!this.bossHm2) this.bossHm2 = new BossHm2Dsp(this.sampleRate);
        this.cP0 = this.clampParam('dist', 0.05, 1, 0.72);
        this.cP1 = this.clampParam('levelDb', -18, 6, -3);
        this.bossHm2.configure(
          this.clampParam('low', 0, 1, 0.85),
          this.clampParam('high', 0, 1, 0.85),
          immediateSync
        );
        break;
      case 'ehx-lpb1':
        if (!this.ehxLpb1) this.ehxLpb1 = new EhxLpb1Dsp(this.sampleRate);
        this.ehxLpb1Cfg.boost = this.clampParam('boost', 0, 1, DEFAULT_EHX_LPB1_PARAMS.boost);
        this.ehxLpb1.configure(this.ehxLpb1Cfg, immediateSync);
        this.latencySamples = 0;
        break;
      case 'mxr-micro-amp':
        if (!this.mxrMicroAmp) this.mxrMicroAmp = new MxrMicroAmpDsp(this.sampleRate);
        this.mxrMicroAmpCfg.gain = this.clampParam('gain', 0, 1, DEFAULT_MXR_MICRO_AMP_PARAMS.gain);
        this.mxrMicroAmp.configure(this.mxrMicroAmpCfg, immediateSync);
        this.latencySamples = 0;
        break;
      case 'ehx-russian-big-muff':
        if (!this.russianBigMuff) this.russianBigMuff = new EhxRussianBigMuffDsp(this.sampleRate);
        this.cP0 = this.clampParam('sustain', 0.05, 1, 0.65);
        this.cP1 = this.clampParam('tone', 0, 1, 0.45);
        this.cP2 = this.clampParam('levelDb', -18, 6, -2.5);
        break;
      case 'zvex-fuzz-factory':
        if (!this.fuzzFactory) this.fuzzFactory = new ZvexFuzzFactoryDsp(this.sampleRate);
        this.cP0 = this.clampParam('gate', 0, 1, 0.25);
        this.cP1 = this.clampParam('comp', 0, 1, 0.4);
        this.cP2 = this.clampParam('drive', 0.05, 1, 0.68);
        this.cP3 = this.clampParam('stab', 0, 1, 0.8);
        this.cP4 = this.clampParam('levelDb', -18, 6, -3);
        break;
      case 'marshall-shredmaster':
        if (!this.shredMaster) this.shredMaster = new MarshallShredMasterDsp(this.sampleRate);
        this.cP0 = this.clampParam('gain', 0.05, 1, 0.62);
        this.cP1 = this.clampParam('levelDb', -18, 6, -2);
        this.shredMaster.configure(
          this.clampParam('bass', 0, 1, 0.6),
          this.clampParam('contour', 0, 1, 0.5),
          this.clampParam('treble', 0, 1, 0.6),
          immediateSync
        );
        break;
      case 'dod-fx69-grunge':
        if (!this.dodGrunge) this.dodGrunge = new DodFx69GrungeDsp(this.sampleRate);
        this.cP0 = this.clampParam('grunge', 0.05, 1, 0.65);
        this.cP1 = this.clampParam('levelDb', -18, 6, -3);
        this.dodGrunge.configure(
          this.clampParam('butt', 0, 1, 0.65),
          this.clampParam('face', 0, 1, 0.7),
          immediateSync
        );
        break;
      case 'zvex-woolly-mammoth':
        if (!this.woollyMammoth) this.woollyMammoth = new ZvexWoollyMammothDsp(this.sampleRate);
        this.cP0 = this.clampParam('pinch', 0, 1, 0.28);
        this.cP1 = this.clampParam('wool', 0.05, 1, 0.65);
        this.cP2 = this.clampParam('levelDb', -18, 6, -2);
        this.woollyMammoth.configure(this.clampParam('eq', 0, 1, 0.55), immediateSync);
        break;

      // ─── Cat 2: Modulation ────────────────────────────────────────────────
      case 'boss-ch1':
        if (!this.bossCh1) this.bossCh1 = new BossCh1SuperChorusDsp(this.sampleRate);
        this.cP0 = this.clampParam('rateHz', 0.15, 4.8, 0.9);
        this.cP1 = this.clampParam('depthMs', 0.4, 6.5, 2.6);
        this.bossCh1.configure(this.clampParam('eq', 0, 1, 0.6), immediateSync);
        break;
      case 'ehx-small-clone':
        if (!this.smallClone) this.smallClone = new EhxSmallCloneDsp(this.sampleRate);
        this.cP0 = this.clampParam('rateHz', 0.15, 4.5, 0.75);
        this.cP1 = this.clampParam('depthSwitch', 0, 1, 1);
        break;
      case 'boss-bf3':
        if (!this.bossBf3) this.bossBf3 = new BossBf3FlangerDsp(this.sampleRate);
        this.cP0 = this.clampParam('mode', 0, 2, 0);
        this.cP1 = this.clampParam('rateHz', 0.05, 3.5, 0.35);
        this.cP2 = this.clampParam('depthMs', 0.3, 4.8, 2.2);
        this.cP3 = this.clampParam('resonance', -0.85, 0.85, 0.55);
        this.cP4 = this.clampParam('manualMs', 0.4, 5.0, 1.4);
        break;
      case 'boss-ph3':
        if (!this.bossPh3) this.bossPh3 = new BossPh3PhaserDsp(this.sampleRate);
        this.cP0 = this.clampParam('mode', 0, 6, 1);
        this.cP1 = this.clampParam('rateHz', 0.08, 5.5, 0.5);
        this.cP2 = this.clampParam('depth', 0.1, 1.0, 0.78);
        this.cP3 = this.clampParam('resonance', -0.8, 0.8, 0.48);
        break;
      case 'boss-vb2':
        if (!this.bossVb2) this.bossVb2 = new BossVb2VibratoDsp(this.sampleRate);
        this.cP0 = this.clampParam('rateHz', 0.5, 10.5, 4.5);
        this.cP1 = this.clampParam('depthMs', 0.2, 3.6, 1.4);
        this.cP2 = this.clampParam('riseSec', 0, 1.5, 0.1);
        break;
      case 'boss-pn2':
        if (!this.bossPn2) this.bossPn2 = new BossPn2TremoloPanDsp(this.sampleRate);
        this.cP0 = this.clampParam('mode', 0, 3, 0);
        this.cP1 = this.clampParam('rateHz', 0.4, 12, 3.8);
        this.cP2 = this.clampParam('depth', 0, 1, 0.75);
        break;
      case 'univibe-hendrix':
        if (!this.uniVibe) this.uniVibe = new HendrixUniVibeDsp(this.sampleRate);
        this.cP0 = this.clampParam('mode', 0, 1, 0);
        this.cP1 = this.clampParam('speedHz', 0.2, 7.5, 1.8);
        this.cP2 = this.clampParam('intensity', 0.1, 1.0, 0.8);
        break;

      // ─── Cat 3 & 4: Delay & Reverb / Rack ─────────────────────────────────
      case 'boss-dm2':
        if (!this.bossDm2) this.bossDm2 = new BossDm2DelayDsp(this.sampleRate);
        this.cP0 = this.clampParam('timeMs', 20, 320, 210);
        this.cP1 = this.clampParam('intensity', 0, 0.88, 0.45);
        break;
      case 'ibanez-ad9':
        if (!this.ibanezAd9) this.ibanezAd9 = new IbanezAd9DelayDsp(this.sampleRate);
        this.cP0 = this.clampParam('timeMs', 20, 320, 240);
        this.cP1 = this.clampParam('repeat', 0, 0.86, 0.42);
        break;
      case 'boss-dd3':
        if (!this.bossDd3) this.bossDd3 = new BossDd3DelayDsp(this.sampleRate);
        this.cP0 = this.clampParam('timeMs', 15, 800, 300);
        this.cP1 = this.clampParam('feedback', 0, 0.86, 0.42);
        this.cP2 = this.clampParam('hold', 0, 1, 0);
        break;
      case 'line6-dl4':
        if (!this.line6Dl4) this.line6Dl4 = new Line6Dl4Dsp(this.sampleRate);
        this.cP0 = this.clampParam('model', 0, 6, 3);
        this.cP1 = this.clampParam('timeMs', 40, 1500, 340);
        this.cP2 = this.clampParam('repeats', 0, 0.88, 0.48);
        this.cP3 = this.clampParam('tweak', 0, 1, 0.35);
        this.cP4 = this.clampParam('tweez', 0, 1, 0.55);
        break;
      case 'boss-rv3':
        if (!this.bossRv3) this.bossRv3 = new BossRv3Dsp(this.sampleRate);
        this.cP0 = this.clampParam('mode', 0, 5, 1);
        this.cP1 = this.clampParam('timeMs', 30, 750, 260);
        this.cP2 = this.clampParam('decay', 0.2, 0.94, 0.68);
        this.cP3 = this.clampParam('balance', 0, 1, 0.6);
        this.bossRv3.configure(this.clampParam('toneHz', 1500, 10000, 4800), immediateSync);
        break;
      case 'ehx-holy-grail':
        if (!this.holyGrail) this.holyGrail = new EhxHolyGrailDsp(this.sampleRate);
        this.cP0 = this.clampParam('mode', 0, 2, 0);
        this.cP1 = this.clampParam('reverb', 0.1, 1.0, 0.62);
        break;
      case 'yamaha-spx90':
        if (!this.yamahaSpx90) this.yamahaSpx90 = new YamahaSpx90Dsp(this.sampleRate);
        this.cP0 = this.clampParam('program', 0, 5, 2);
        this.cP1 = this.clampParam('decay', 0.2, 0.94, 0.72);
        this.cP2 = this.clampParam('predelayMs', 0, 85, 18);
        this.cP3 = this.clampParam('damping', 0.1, 0.85, 0.35);
        break;
      case 'alesis-midiverb2':
        if (!this.alesisMidiverb2) this.alesisMidiverb2 = new AlesisMidiverbIIDsp(this.sampleRate);
        this.cP0 = this.clampParam('program', 0, 4, 4);
        this.cP1 = this.clampParam('decay', 0.2, 0.94, 0.74);
        this.cP2 = this.clampParam('damping', 0.1, 0.85, 0.32);
        this.cP3 = this.clampParam('width', 0, 1, 0.9);
        break;

      // ─── Cat 5: Pitch & Octavers ──────────────────────────────────────────
      case 'boss-oc2':
        if (!this.bossOc2) this.bossOc2 = new BossOc2OctaveDsp(this.sampleRate);
        this.cP0 = this.clampParam('directLevel', 0, 1, 0.75);
        this.cP1 = this.clampParam('oct1Level', 0, 1, 0.7);
        this.cP2 = this.clampParam('oct2Level', 0, 1, 0.35);
        break;
      case 'digitech-whammy':
        if (!this.whammy) this.whammy = new DigiTechWhammyDsp(this.sampleRate);
        this.cP0 = this.clampParam('mode', 0, 6, 0);
        this.cP1 = this.clampParam('pedal', 0, 1, 1);
        break;
      case 'ehx-pog':
        if (!this.ehxPog) this.ehxPog = new EhxPogDsp(this.sampleRate);
        this.cP0 = this.clampParam('dryLevel', 0, 1, 0.8);
        this.cP1 = this.clampParam('subOctLevel', 0, 1, 0.6);
        this.cP2 = this.clampParam('octUpLevel', 0, 1, 0.55);
        this.ehxPog.configure(this.clampParam('lpToneHz', 1000, 9000, 5800), immediateSync);
        break;
      case 'boss-ps3':
        if (!this.bossPs3) this.bossPs3 = new BossPs3Dsp(this.sampleRate);
        this.cP0 = this.clampParam('mode', 1, 11, 5);
        this.cP1 = this.clampParam('balance', 0, 1, 0.5);
        this.cP2 = this.clampParam('feedback', 0, 0.92, 0.35);
        this.cP3 = this.clampParam('delayTime', 0, 1, 0.45);
        this.cP4 = this.clampParam('pitchA', -13, 13, 12);
        this.cP5 = this.clampParam('pitchB', -13, 13, -12);
        this.cP6 = this.clampParam('expression', 0, 1, 0.5);
        break;
      case 'boss-ps5':
        if (!this.bossPs5) this.bossPs5 = new BossPs5SuperShifterDsp(this.sampleRate);
        this.cP0 = this.clampParam('mode', 0, 3, 0);
        this.cP1 = this.clampParam('pitchSt', -24, 24, 12);
        this.cP2 = this.clampParam('balance', 0, 1, 0.65);
        this.cP3 = this.clampParam('speed', 0, 1, 0.4);
        break;

      // ─── Cat 6: Filters, Auto-Wah & Ring Mod ──────────────────────────────
      case 'dod-fx25':
        if (!this.dodFx25) this.dodFx25 = new DodFx25Dsp(this.sampleRate);
        this.cP0 = this.clampParam('sensitivity', 0.1, 2.0, 0.9);
        this.cP1 = this.clampParam('range', 0.1, 1.0, 0.65);
        break;
      case 'boss-ft2':
        if (!this.bossFt2) this.bossFt2 = new BossFt2Dsp(this.sampleRate);
        this.cP0 = this.clampParam('mode', 0, 2, 0);
        this.cP1 = this.clampParam('cutoffHz', 90, 2200, 320);
        this.cP2 = this.clampParam('sensitivity', 0.1, 2.0, 1.0);
        this.cP3 = this.clampParam('q', 0.7, 7.0, 2.6);
        break;
      case 'lovetone-meatball':
        if (!this.meatball) this.meatball = new LovetoneMeatballDsp(this.sampleRate);
        this.cP0 = this.clampParam('filterMode', 0, 2, 0);
        this.cP1 = this.clampParam('sensitivity', 0.1, 2.2, 1.1);
        this.cP2 = this.clampParam('attackMs', 2, 120, 14);
        this.cP3 = this.clampParam('decayMs', 30, 600, 180);
        this.cP4 = this.clampParam('cutoffHz', 80, 2600, 260);
        this.cP5 = this.clampParam('resonance', 0.8, 9.0, 3.4);
        this.cP6 = this.clampParam('modDepth', 0, 1, 0.25);
        break;
      case 'dod-fx13-gonkulator':
        if (!this.gonkulator) this.gonkulator = new DodFx13GonkulatorDsp(this.sampleRate);
        this.cP0 = this.clampParam('suck', 0.05, 1, 0.55);
        this.cP1 = this.clampParam('smear', 0, 1, 0.72);
        this.cP2 = this.clampParam('heaveDb', -16, 6, -2);
        this.cP3 = this.clampParam('ringFreqHz', 90, 320, 138);
        break;
      case 'moog-mf102':
        if (!this.moogMf102) this.moogMf102 = new MoogMf102RingModDsp(this.sampleRate);
        this.cP0 = this.clampParam('drive', 0.6, 4.0, 1.4);
        this.cP1 = this.clampParam('rangeHi', 0, 1, 1);
        this.cP2 = this.clampParam('frequency', 0, 1, 0.42);
        this.cP3 = this.clampParam('lfoWaveSq', 0, 1, 0);
        this.cP4 = this.clampParam('lfoRateHz', 0.1, 22, 2.2);
        this.cP5 = this.clampParam('lfoAmount', 0, 1, 0.35);
        break;

      // ─── Cat 7: Dynamics (Studio + Pedals) ────────────────────────────────
      case 'simple-compressor':
        if (!this.simpleComp) this.simpleComp = new SimpleCompressorDsp(this.sampleRate);
        this.cP0 = this.clampParam('amount', 0, 1, 0.45);
        this.cP1 = this.clampParam('speed', 0, 1, 0.35);
        this.cP2 = this.clampParam('makeupDb', -6, 12, 1.5);
        break;
      case 'studio-compressor':
        if (!this.studioComp) this.studioComp = new StudioCompressorDsp(this.sampleRate);
        this.studioCompParams.thresholdDb = this.clampParam('thresholdDb', -40, 0, -14);
        this.studioCompParams.ratio = this.clampParam('ratio', 1.2, 20, 4.0);
        this.studioCompParams.attackMs = this.clampParam('attackMs', 0.2, 80, 8);
        this.studioCompParams.releaseMs = this.clampParam('releaseMs', 15, 1200, 140);
        this.studioCompParams.kneeDb = this.clampParam('kneeDb', 0, 18, 4);
        this.studioCompParams.makeupDb = this.clampParam('makeupDb', -6, 18, 3);
        this.studioCompParams.sidechainHpfHz = this.clampParam('sidechainHpfHz', 20, 250, 40);
        break;
      case 'boss-cs3':
        if (!this.bossCs3) this.bossCs3 = new BossCs3CompressorDsp(this.sampleRate);
        this.bossCs3.configure(
          this.clampParam('tone', 0, 1, 0.55),
          this.clampParam('attack', 0, 1, 0.5),
          this.clampParam('sustain', 0.05, 1, 0.6),
          immediateSync
        );
        this.cP0 = this.clampParam('levelDb', -12, 12, 0);
        break;
      case 'dod-fx84-milk-box':
        if (!this.milkBox) this.milkBox = new DodFx84MilkBoxDsp(this.sampleRate);
        this.milkBox.configure(
          this.clampParam('low', 0, 1, 0.5),
          this.clampParam('hiExp', 0, 1, 0.55),
          immediateSync
        );
        this.cP0 = this.clampParam('comp', 0.05, 1, 0.55);
        this.cP1 = this.clampParam('levelDb', -12, 12, 0);
        break;
      case 'opto-compressor': {
        const threshDb = this.clampParam('thresholdDb', -28, 6, -10);
        const ratio = this.clampParam('ratio', 1.5, 10, 4);
        const attackMs = this.clampParam('attackMs', 5, 80, 16);
        const releaseMs = this.clampParam('releaseMs', 40, 450, 160);
        const makeupDb = this.clampParam('makeupDb', -6, 12, 2);
        this.cP0 = threshDb;
        this.cP1 = 1 - 1 / ratio;
        this.cP2 = makeupDb;
        this.cD0 = 1 - Math.exp(-1 / ((attackMs / 1000) * this.sampleRate));
        this.cD1 = 1 - Math.exp(-1 / ((releaseMs / 1000) * this.sampleRate));
        break;
      }
      case 'soft-limiter': {
        const threshMult = this.clampParam('thresholdMult', 0.8, 4.0, 2.2);
        const drive = this.clampParam('drive', 0.5, 2.5, 1.0);
        const lookaheadMs = this.clampParam('lookaheadMs', 0, 5, 0);
        this.latencySamples = Math.round((lookaheadMs / 1000) * this.sampleRate);
        if (this.latencySamples > 0) this.ensureLookaheadAllocated();
        this.cP0 = NOMINAL_0VU_INTERNAL * threshMult;
        this.cP1 = drive;
        break;
      }
      case 'brickwall-limiter':
        if (!this.brickwallLim) this.brickwallLim = new BrickwallLimiterDsp(this.sampleRate);
        this.latencySamples = this.brickwallLim.getLatencySamples();
        this.cP0 = this.clampParam('ceilingDb', -12, 0, -1);
        this.cP1 = this.clampParam('gainDb', 0, 18, 3);
        this.cP2 = this.clampParam('releaseMs', 10, 400, 80);
        break;
      case 'noise-gate':
        if (!this.noiseGate) this.noiseGate = new NoiseGateDsp(this.sampleRate);
        this.noiseGateParams.thresholdDb = this.clampParam('thresholdDb', -60, -6, -28);
        this.noiseGateParams.attackMs = this.clampParam('attackMs', 0.5, 30, 3);
        this.noiseGateParams.holdMs = this.clampParam('holdMs', 10, 400, 60);
        this.noiseGateParams.releaseMs = this.clampParam('releaseMs', 20, 800, 160);
        this.noiseGateParams.rangeDb = this.clampParam('rangeDb', -60, 0, -36);
        break;
      case 'dynamic-expander':
        if (!this.dynamicExp) this.dynamicExp = new DynamicExpanderDsp(this.sampleRate);
        this.dynamicExpParams.thresholdDb = this.clampParam('thresholdDb', -50, -6, -24);
        this.dynamicExpParams.ratio = this.clampParam('ratio', 1.2, 6.0, 2.2);
        this.dynamicExpParams.attackMs = this.clampParam('attackMs', 1, 40, 6);
        this.dynamicExpParams.releaseMs = this.clampParam('releaseMs', 30, 600, 150);
        break;

      // ─── Master Spatial ───────────────────────────────────────────────────
      case 'stereo-imager':
        if (!this.stereoImager) this.stereoImager = new StereoImagerDsp(this.sampleRate);
        this.cP0 = this.clampParam('width', 0, 2.0, 1.25);
        this.cP1 = this.clampParam('balance', -1, 1, 0);
        this.cP2 = this.clampParam('bassMonoHz', 20, 250, 90);
        this.stereoImager.configure(this.cP2, immediateSync);
        break;
      case 'haas-spatializer':
        if (!this.haasSpatial) this.haasSpatial = new HaasSpatializerDsp(this.sampleRate);
        this.cP0 = this.clampParam('delayMs', 0.4, 22, 6.5);
        this.cP1 = this.clampParam('sideBoostDb', -6, 6, 1.5);
        this.cP2 = this.clampParam('crossfeed', 0, 0.6, 0.2);
        break;

      // ─── Hidden Legacy Compatibility ──────────────────────────────────────
      case 'tube-overdrive':
        if (!this.tubeOd) this.tubeOd = new TubeOverdriveDsp(this.sampleRate);
        this.tubeOd.configure(this.clampParam('toneHz', 1200, 8500, 4200), immediateSync);
        this.cP0 = this.clampParam('drive', 1, 15, 4.5);
        this.cP1 = this.clampParam('warmth', 0, 1, 0.65);
        this.cP2 = this.clampParam('outputDb', -12, 6, 0);
        break;
      case 'analog-distortion':
        if (!this.analogDist) this.analogDist = new AnalogDistortionDsp(this.sampleRate);
        this.analogDist.configure(this.clampParam('toneHz', 900, 7500, 3400), immediateSync);
        this.cP0 = this.clampParam('drive', 1, 25, 7.5);
        this.cP1 = this.clampParam('outputDb', -18, 6, -1.5);
        break;
      case 'vintage-fuzz':
        if (!this.vintageFuzz) this.vintageFuzz = new VintageFuzzDsp(this.sampleRate);
        this.vintageFuzz.configure(this.clampParam('toneHz', 800, 6500, 2600), immediateSync);
        this.cP0 = this.clampParam('fuzz', 1, 40, 14);
        this.cP1 = this.clampParam('bias', -0.8, 0.8, 0.25);
        this.cP2 = this.clampParam('outputDb', -18, 6, -2);
        break;
      case 'mono-chorus':
      case 'stereo-chorus': {
        this.ensureChorusAllocated();
        const rateHz = this.clampParam('rateHz', 0.15, 4.5, 0.85);
        const depthMs = this.clampParam('depthMs', 0.5, 7.0, 2.8);
        this.cD0 = (2 * Math.PI * rateHz) / this.sampleRate;
        this.cD1 = (8.0 / 1000) * this.sampleRate;
        this.cD2 = (depthMs / 1000) * this.sampleRate;
        break;
      }
      case 'analog-flanger':
        if (!this.analogFlanger) this.analogFlanger = new AnalogFlangerDsp(this.sampleRate);
        this.cP0 = this.clampParam('rateHz', 0.05, 3.0, 0.35);
        this.cP1 = this.clampParam('depthMs', 0.3, 4.5, 2.1);
        this.cP2 = this.clampParam('feedback', -0.85, 0.85, 0.55);
        this.cP3 = this.clampParam('manualMs', 0.5, 5.0, 1.4);
        break;
      case 'optical-phaser':
        if (!this.opticalPhaser) this.opticalPhaser = new OpticalPhaserDsp(this.sampleRate);
        this.cP0 = this.clampParam('rateHz', 0.08, 5.0, 0.45);
        this.cP1 = this.clampParam('depth', 0.1, 1.0, 0.75);
        this.cP2 = this.clampParam('centerHz', 220, 2400, 780);
        this.cP3 = this.clampParam('feedback', -0.75, 0.75, 0.45);
        break;
      case 'mono-tremolo':
        if (!this.tremoloVib) this.tremoloVib = new TremoloVibratoDsp(this.sampleRate);
        this.cP0 = this.clampParam('rateHz', 0.5, 12, 4.2);
        this.cP1 = this.clampParam('tremDepth', 0, 1, 0.65);
        this.cP2 = this.clampParam('vibDepthMs', 0, 3.5, 0.4);
        this.cP3 = 0;
        break;
      case 'tremolo-vibrato':
        if (!this.tremoloVib) this.tremoloVib = new TremoloVibratoDsp(this.sampleRate);
        this.cP0 = this.clampParam('rateHz', 0.5, 12, 4.2);
        this.cP1 = this.clampParam('tremDepth', 0, 1, 0.65);
        this.cP2 = this.clampParam('vibDepthMs', 0, 3.5, 0.4);
        this.cP3 = this.clampParam('stereoPhase', 0, 180, 90);
        break;
      case 'bbd-delay': {
        this.ensureBbdDelayAllocated();
        const timeMs = this.clampParam('timeMs', 20, 750, 240);
        const feedback = this.clampParam('feedback', 0, 0.85, 0.42);
        const toneHz = this.clampParam('toneHz', 600, 8000, 2800);
        const w = 2 * Math.PI * toneHz;
        this.cP0 = (timeMs / 1000) * this.sampleRate;
        this.cP1 = feedback;
        this.cD0 = Math.min(0.98, w / (this.sampleRate + w));
        this.cD1 = (2 * Math.PI * 0.6) / this.sampleRate;
        this.cD2 = this.sampleRate * 0.0004;
        break;
      }
      case 'digital-pingpong-delay':
        if (!this.pingPongDelay) this.pingPongDelay = new PingPongDelayDsp(this.sampleRate);
        this.cP0 = this.clampParam('timeMs', 30, 900, 320);
        this.cP1 = this.clampParam('feedback', 0, 0.88, 0.48);
        this.cP2 = this.clampParam('toneHz', 800, 10000, 4800);
        this.cP3 = this.clampParam('spread', 0, 1, 0.85);
        break;
      case 'reverse-delay':
        if (!this.reverseDelay) this.reverseDelay = new ReverseDelayDsp(this.sampleRate);
        this.cP0 = this.clampParam('windowMs', 80, 850, 360);
        this.cP1 = this.clampParam('feedback', 0, 0.82, 0.35);
        this.cP2 = this.clampParam('toneHz', 900, 9000, 4200);
        break;
      case 'spring-reverb': {
        this.ensureSpringReverbAllocated();
        const decay = this.clampParam('decay', 0.15, 0.92, 0.62);
        const damp = this.clampParam('damping', 0.1, 0.9, 0.45);
        const width = this.clampParam('width', 0, 1, 0.85);
        this.cP0 = 0.62 + decay * 0.31;
        this.cP1 = 1 - damp;
        this.cP2 = damp;
        this.cP3 = width * 0.5;
        break;
      }
      case 'studio-plate-reverb':
        if (!this.plateReverb) this.plateReverb = new PlateReverbDsp(this.sampleRate);
        this.cP0 = this.clampParam('decay', 0.2, 0.95, 0.72);
        this.cP1 = this.clampParam('predelayMs', 0, 90, 18);
        this.cP2 = this.clampParam('damping', 0.1, 0.9, 0.35);
        this.cP3 = this.clampParam('width', 0, 1, 0.9);
        break;
      case 'reverse-reverb':
        if (!this.reverseReverb) this.reverseReverb = new ReverseReverbDsp(this.sampleRate);
        this.cP0 = this.clampParam('sizeMs', 120, 850, 420);
        this.cP1 = this.clampParam('damping', 0.1, 0.85, 0.32);
        this.cP2 = this.clampParam('diffusion', 0.2, 0.9, 0.7);
        this.cP3 = this.clampParam('width', 0, 1, 0.9);
        break;
    }
  }

  public getType(): UniversalProcessorType {
    return this.type;
  }

  public setParallelWetOnly(enabled: boolean): void {
    this.parallelWetOnly = enabled;
    this.cachedDryMix = this.parallelWetOnly ? 0 : 1 - this.cachedMix;
  }

  public setDeterministicSlotKey(slotKey: string): void {
    let h = 2166136261;
    for (let i = 0; i < slotKey.length; i++) {
      h ^= slotKey.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    this.deterministicSlotHash = (h >>> 0) || 1;
    this.reelTape?.setDeterministicSeed(this.deterministicSlotHash);
    this.gelosoG257?.setDeterministicSeed(this.deterministicSlotHash);
  }

  public getLatencySamples(): number {
    return this.bypassed || this.type === 'bypass' ? 0 : this.latencySamples;
  }

  public setOversamplingCeiling(maxFactor: number): void {
    const clamped = Math.max(1, Math.min(32, Math.round(maxFactor)));
    if (clamped === this.oversamplingCeiling) return;
    this.oversamplingCeiling = clamped;
    if (this.lineTransformer) {
      this.lineTransformer.setMaxOversamplingFactor(clamped);
      if (this.type === 'line-transformer') {
        this.latencySamples = this.lineTransformer.getLatencySamples();
      }
    }
    if (this.reelTape) {
      this.reelTape.setMaxOversamplingFactor(clamped);
      if (this.type === 'case-reel-tape') {
        this.latencySamples = this.reelTape.getLatencySamples();
      }
    }
    if (this.gelosoG257) {
      this.gelosoG257.setMaxOversamplingFactor(clamped);
      if (this.type === 'geloso-g257-tape') {
        this.latencySamples = this.gelosoG257.getLatencySamples();
      }
    }
    if (this.gelosoTubeAmp) {
      this.gelosoTubeAmp.setMaxOversamplingFactor(clamped);
      if (this.type === 'geloso-g257-tube-amp') {
        this.latencySamples = this.gelosoTubeAmp.getLatencySamples();
      }
    }
  }

  public isLinearChain(): boolean {
    if (
      this.bypassed ||
      this.type === 'bypass' ||
      (this.cachedMix <= 0 && this.targetMix <= 0 && !this.parallelWetOnly && this.latencySamples === 0)
    ) {
      return true;
    }
    return (
      this.type === 'hpf-80hz' ||
      this.type === 'warm-tilt' ||
      this.type === 'parametric-bus-eq' ||
      this.type === 'console-3band-eq'
    );
  }

  public canIdleGate(): boolean {
    if (this.bypassed || this.type === 'bypass') return true;
    switch (this.type) {
      case 'case-reel-tape':
        return this.reelTape ? this.reelTape.isNoiseFloorSilent() : false;
      case 'geloso-g257-tape':
        return this.gelosoG257 ? this.gelosoG257.isNoiseFloorSilent() : false;
      case 'zvex-fuzz-factory':
        return this.cP3 >= 0.78;
      default:
        return true;
    }
  }

  public fillVuTelemetry(target: StageMeterTelemetry): boolean {
    if (this.type === 'case-reel-tape' && this.reelTape) {
      this.reelTape.fillVuTelemetry(target);
      return true;
    }
    return false;
  }

  public reset(): void {
    this.hpfL?.resetState();
    this.hpfR?.resetState();
    this.tiltL?.resetState();
    this.tiltR?.resetState();
    this.busEqLowL?.resetState();
    this.busEqLowR?.resetState();
    this.busEqHighL?.resetState();
    this.busEqHighR?.resetState();
    this.compEnv = 0;
    if (this.lookaheadBufL && this.lookaheadBufR) {
      this.lookaheadBufL.fill(0);
      this.lookaheadBufR.fill(0);
    }
    this.lookaheadWriteIdx = 0;
    this.lookaheadGain = 1;

    if (this.combBufL && this.combBufR && this.apBufL && this.apBufR) {
      for (let i = 0; i < 4; i++) {
        this.combBufL[i].fill(0);
        this.combBufR[i].fill(0);
        this.combIdxL[i] = 0;
        this.combIdxR[i] = 0;
        this.combLpL[i] = 0;
        this.combLpR[i] = 0;
      }
      for (let i = 0; i < 2; i++) {
        this.apBufL[i].fill(0);
        this.apBufR[i].fill(0);
        this.apIdxL[i] = 0;
        this.apIdxR[i] = 0;
      }
    }
    if (this.delayBufL && this.delayBufR) {
      this.delayBufL.fill(0);
      this.delayBufR.fill(0);
    }
    this.delayWriteIdx = 0;
    this.delayLpL = 0;
    this.delayLpR = 0;
    this.delayLfoPhase = 0;
    if (this.chorusBufL && this.chorusBufR) {
      this.chorusBufL.fill(0);
      this.chorusBufR.fill(0);
    }
    this.chorusWriteIdx = 0;
    this.chorusPhase = 0;

    this.simpleComp?.reset();
    this.studioComp?.reset();
    this.brickwallLim?.reset();
    this.noiseGate?.reset();
    this.dynamicExp?.reset();
    this.console3Eq?.reset();
    this.svfFilter?.reset();
    this.stereoImager?.reset();
    this.haasSpatial?.reset();

    this.reelTape?.reset();
    this.gelosoG257?.reset();
    this.gelosoTubeAmp?.reset();
    this.lineTransformer?.reset();
    this.procoRat?.reset();
    this.bossSd1?.reset();
    this.bossDs2?.reset();
    this.bossHm2?.reset();
    this.russianBigMuff?.reset();
    this.ehxLpb1?.reset();
    this.mxrMicroAmp?.reset();
    this.fuzzFactory?.reset();
    this.shredMaster?.reset();
    this.dodGrunge?.reset();
    this.woollyMammoth?.reset();

    this.bossCh1?.reset();
    this.smallClone?.reset();
    this.bossBf3?.reset();
    this.bossPh3?.reset();
    this.bossVb2?.reset();
    this.bossPn2?.reset();
    this.uniVibe?.reset();

    this.bossDm2?.reset();
    this.ibanezAd9?.reset();
    this.bossDd3?.reset();
    this.line6Dl4?.reset();
    this.bossRv3?.reset();
    this.holyGrail?.reset();
    this.yamahaSpx90?.reset();
    this.alesisMidiverb2?.reset();

    this.bossOc2?.reset();
    this.whammy?.reset();
    this.ehxPog?.reset();
    this.bossPs3?.reset();
    this.bossPs5?.reset();

    this.dodFx25?.reset();
    this.bossFt2?.reset();
    this.meatball?.reset();
    this.gonkulator?.reset();
    this.moogMf102?.reset();

    this.bossCs3?.reset();
    this.milkBox?.reset();

    this.tubeOd?.reset();
    this.analogDist?.reset();
    this.vintageFuzz?.reset();
    this.analogFlanger?.reset();
    this.opticalPhaser?.reset();
    this.tremoloVib?.reset();
    this.pingPongDelay?.reset();
    this.reverseDelay?.reset();
    this.plateReverb?.reset();
    this.reverseReverb?.reset();
    this.tapeSatDcInL = 0;
    this.tapeSatDcOutL = 0;
    this.tapeSatDcInR = 0;
    this.tapeSatDcOutR = 0;
  }

  private clampParam(key: string, min: number, max: number, fallback: number): number {
    const v = this.params[key];
    if (typeof v !== 'number' || !Number.isFinite(v)) return fallback;
    return Math.max(min, Math.min(max, v));
  }

  private readChorusInterp(buf: Float32Array, delay: number, len: number): number {
    let rp = this.chorusWriteIdx - delay;
    while (rp < 0) rp += len;
    const floorRp = Math.floor(rp);
    const idx0 = floorRp % len;
    const idx1 = (idx0 + 1) % len;
    const f = rp - floorRp;
    return buf[idx0] + (buf[idx1] - buf[idx0]) * f;
  }

  private advanceMixSmoother(): void {
    if (this.smoothedMix !== this.targetMix) {
      const diff = this.targetMix - this.smoothedMix;
      this.smoothedMix = Math.abs(diff) < 1e-6 ? this.targetMix : this.smoothedMix + diff * this.mixSmoothAlpha;
      this.cachedMix = this.smoothedMix;
      this.cachedDryMix = this.parallelWetOnly ? 0 : 1 - this.smoothedMix;
    }
  }

  public processStereo(inL: number, inR: number, out: StereoSamplePair): void {
    this.advanceMixSmoother();
    if (
      this.bypassed ||
      this.type === 'bypass' ||
      (this.cachedMix <= 0 && this.targetMix <= 0 && !this.parallelWetOnly && this.latencySamples === 0)
    ) {
      out.left = inL;
      out.right = inR;
      return;
    }

    const mix = this.cachedMix;
    const wet = this.scratchWet;
    wet.left = inL;
    wet.right = inR;
    const dryRef = this.scratchDryRef;
    dryRef.left = inL;
    dryRef.right = inR;

    switch (this.type) {
      case 'hpf-80hz':
        wet.left = this.hpfL!.processSample(inL);
        wet.right = this.hpfR!.processSample(inR);
        break;
      case 'warm-tilt':
        wet.left = this.tiltL!.processSample(inL);
        wet.right = this.tiltR!.processSample(inR);
        break;
      case 'parametric-bus-eq':
        wet.left = this.busEqHighL!.processSample(this.busEqLowL!.processSample(inL));
        wet.right = this.busEqHighR!.processSample(this.busEqLowR!.processSample(inR));
        break;
      case 'console-3band-eq':
        this.console3Eq?.process(inL, inR, wet);
        break;
      case 'svf-filter':
        this.svfFilter?.process(inL, inR, this.cP0, this.cP1, this.cP2, this.cP3, wet);
        break;

      // Cat 1 Dirt
      case 'case-reel-tape':
        this.reelTape?.process(inL, inR, dryRef, wet);
        break;
      case 'geloso-g257-tape':
        this.gelosoG257?.process(inL, inR, dryRef, wet);
        break;
      case 'geloso-g257-tube-amp':
        this.gelosoTubeAmp?.process(inL, inR, dryRef, wet);
        break;
      case 'tape-saturator': {
        const driveInvRef = this.cP0;
        const posK = this.cP1;
        const negK = this.cP2;
        const outScale = this.cD0;
        const dcR = this.cD1;

        const normL = inL * driveInvRef;
        const kL = normL >= 0 ? posK : negK;
        const rawL = (Math.tanh(normL * kL) / kL) * outScale;
        const dcL = rawL - this.tapeSatDcInL + dcR * this.tapeSatDcOutL;
        this.tapeSatDcInL = rawL;
        this.tapeSatDcOutL = dcL;
        wet.left = dcL;

        const normR = inR * driveInvRef;
        const kR = normR >= 0 ? posK : negK;
        const rawR = (Math.tanh(normR * kR) / kR) * outScale;
        const dcROut = rawR - this.tapeSatDcInR + dcR * this.tapeSatDcOutR;
        this.tapeSatDcInR = rawR;
        this.tapeSatDcOutR = dcROut;
        wet.right = dcROut;
        break;
      }
      case 'line-transformer':
        this.lineTransformer?.process(inL, inR, dryRef, wet);
        break;
      case 'proco-rat':
        this.procoRat?.process(inL, inR, this.cP0, this.cP1, wet);
        break;
      case 'boss-sd1':
        this.bossSd1?.process(inL, inR, this.cP0, this.cP1, wet);
        break;
      case 'boss-ds2':
        this.bossDs2?.process(inL, inR, this.cP0, this.cP1, this.cP2, wet);
        break;
      case 'boss-hm2':
        this.bossHm2?.process(inL, inR, this.cP0, this.cP1, wet);
        break;
      case 'ehx-russian-big-muff':
        this.russianBigMuff?.process(inL, inR, this.cP0, this.cP1, this.cP2, wet);
        break;
      case 'ehx-lpb1':
        this.ehxLpb1?.process(inL, inR, wet);
        break;
      case 'mxr-micro-amp':
        this.mxrMicroAmp?.process(inL, inR, wet);
        break;
      case 'zvex-fuzz-factory':
        this.fuzzFactory?.process(inL, inR, this.cP0, this.cP1, this.cP2, this.cP3, this.cP4, wet);
        break;
      case 'marshall-shredmaster':
        this.shredMaster?.process(inL, inR, this.cP0, this.cP1, wet);
        break;
      case 'dod-fx69-grunge':
        this.dodGrunge?.process(inL, inR, this.cP0, this.cP1, wet);
        break;
      case 'zvex-woolly-mammoth':
        this.woollyMammoth?.process(inL, inR, this.cP0, this.cP1, this.cP2, wet);
        break;

      // Cat 2 Modulation
      case 'boss-ch1':
        this.bossCh1?.process(inL, inR, this.cP0, this.cP1, wet);
        break;
      case 'ehx-small-clone':
        this.smallClone?.process(inL, inR, this.cP0, this.cP1, wet);
        break;
      case 'boss-bf3':
        this.bossBf3?.process(inL, inR, this.cP0, this.cP1, this.cP2, this.cP3, this.cP4, wet);
        break;
      case 'boss-ph3':
        this.bossPh3?.process(inL, inR, this.cP0, this.cP1, this.cP2, this.cP3, wet);
        break;
      case 'boss-vb2':
        this.bossVb2?.process(inL, inR, this.cP0, this.cP1, this.cP2, wet);
        break;
      case 'boss-pn2':
        this.bossPn2?.process(inL, inR, this.cP0, this.cP1, this.cP2, wet);
        break;
      case 'univibe-hendrix':
        this.uniVibe?.process(inL, inR, this.cP0, this.cP1, this.cP2, wet);
        break;

      // Cat 3 & 4 Delay & Reverb/Rack
      case 'boss-dm2':
        this.bossDm2?.process(inL, inR, this.cP0, this.cP1, wet);
        break;
      case 'ibanez-ad9':
        this.ibanezAd9?.process(inL, inR, this.cP0, this.cP1, wet);
        break;
      case 'boss-dd3':
        this.bossDd3?.process(inL, inR, this.cP0, this.cP1, this.cP2, wet);
        break;
      case 'line6-dl4':
        this.line6Dl4?.process(inL, inR, this.cP0, this.cP1, this.cP2, this.cP3, this.cP4, wet);
        break;
      case 'boss-rv3':
        this.bossRv3?.process(inL, inR, this.cP0, this.cP1, this.cP2, this.cP3, wet);
        break;
      case 'ehx-holy-grail':
        this.holyGrail?.process(inL, inR, this.cP0, this.cP1, wet);
        break;
      case 'yamaha-spx90':
        this.yamahaSpx90?.process(inL, inR, this.cP0, this.cP1, this.cP2, this.cP3, wet);
        break;
      case 'alesis-midiverb2':
        this.alesisMidiverb2?.process(inL, inR, this.cP0, this.cP1, this.cP2, this.cP3, wet);
        break;

      // Cat 5 Pitch & Octavers
      case 'boss-oc2':
        this.bossOc2?.process(inL, inR, this.cP0, this.cP1, this.cP2, wet);
        break;
      case 'digitech-whammy':
        this.whammy?.process(inL, inR, this.cP0, this.cP1, wet);
        break;
      case 'ehx-pog':
        this.ehxPog?.process(inL, inR, this.cP0, this.cP1, this.cP2, wet);
        break;
      case 'boss-ps3':
        this.bossPs3?.process(
          inL,
          inR,
          this.cP0,
          this.cP1,
          this.cP2,
          this.cP3,
          this.cP4,
          this.cP5,
          this.cP6,
          wet
        );
        break;
      case 'boss-ps5':
        this.bossPs5?.process(inL, inR, this.cP0, this.cP1, this.cP2, this.cP3, wet);
        break;

      // Cat 6 Envelope Filters & Ring Mod
      case 'dod-fx25':
        this.dodFx25?.process(inL, inR, this.cP0, this.cP1, wet);
        break;
      case 'boss-ft2':
        this.bossFt2?.process(inL, inR, this.cP0, this.cP1, this.cP2, this.cP3, wet);
        break;
      case 'lovetone-meatball':
        this.meatball?.process(inL, inR, this.cP0, this.cP1, this.cP2, this.cP3, this.cP4, this.cP5, this.cP6, wet);
        break;
      case 'dod-fx13-gonkulator':
        this.gonkulator?.process(inL, inR, this.cP0, this.cP1, this.cP2, this.cP3, wet);
        break;
      case 'moog-mf102':
        this.moogMf102?.process(inL, inR, this.cP0, this.cP1, this.cP2, this.cP3, this.cP4, this.cP5, wet);
        break;

      // Cat 7 Dynamics
      case 'simple-compressor':
        this.simpleComp?.process(inL, inR, this.cP0, this.cP1, this.cP2, wet);
        break;
      case 'studio-compressor':
        this.studioComp?.process(inL, inR, this.studioCompParams, wet);
        break;
      case 'boss-cs3':
        this.bossCs3?.process(inL, inR, this.cP0, wet);
        break;
      case 'dod-fx84-milk-box':
        this.milkBox?.process(inL, inR, this.cP0, this.cP1, wet);
        break;
      case 'soft-limiter': {
        const thresh = this.cP0;
        const drive = this.cP1;
        if (this.latencySamples > 0 && this.lookaheadBufL && this.lookaheadBufR) {
          const bufLen = this.lookaheadBufL.length;
          const xL = inL * drive;
          const xR = inR * drive;
          this.lookaheadBufL[this.lookaheadWriteIdx] = xL;
          this.lookaheadBufR[this.lookaheadWriteIdx] = xR;
          const peakAhead = Math.max(Math.abs(xL), Math.abs(xR), 1e-9);
          const desiredGain = peakAhead > thresh ? thresh / peakAhead : 1;
          const coeff = desiredGain < this.lookaheadGain ? this.lookaheadAtkCoeff : this.lookaheadRelCoeff;
          this.lookaheadGain += (desiredGain - this.lookaheadGain) * coeff;
          let readIdx = this.lookaheadWriteIdx - this.latencySamples;
          if (readIdx < 0) readIdx += bufLen;
          const delayedL = this.lookaheadBufL[readIdx];
          const delayedR = this.lookaheadBufR[readIdx];
          this.lookaheadWriteIdx = (this.lookaheadWriteIdx + 1) % bufLen;
          dryRef.left = delayedL / drive;
          dryRef.right = delayedR / drive;
          wet.left = delayedL * this.lookaheadGain;
          wet.right = delayedR * this.lookaheadGain;
        } else {
          const xL = inL * drive;
          const axL = Math.abs(xL);
          wet.left = axL <= thresh ? xL : Math.sign(xL) * (thresh + thresh * 0.5 * Math.tanh((axL - thresh) / thresh));
          const xR = inR * drive;
          const axR = Math.abs(xR);
          wet.right = axR <= thresh ? xR : Math.sign(xR) * (thresh + thresh * 0.5 * Math.tanh((axR - thresh) / thresh));
        }
        break;
      }
      case 'brickwall-limiter':
        this.brickwallLim?.process(inL, inR, this.cP0, this.cP1, this.cP2, dryRef, wet);
        break;
      case 'noise-gate':
        this.noiseGate?.process(inL, inR, this.noiseGateParams, wet);
        break;
      case 'dynamic-expander':
        this.dynamicExp?.process(inL, inR, this.dynamicExpParams, wet);
        break;
      case 'opto-compressor': {
        const threshDb = this.cP0;
        const compSlope = this.cP1;
        const makeupDb = this.cP2;
        const level = Math.max(Math.abs(inL), Math.abs(inR), 1e-7);
        const coeff = level > this.compEnv ? this.cD0 : this.cD1;
        this.compEnv += (level - this.compEnv) * coeff;
        const envDb = 20 * Math.log10(Math.max(this.compEnv, 1e-7) / NOMINAL_0VU_INTERNAL);
        let gainReductionDb = 0;
        if (envDb > threshDb) gainReductionDb = (envDb - threshDb) * compSlope;
        const totalGain = Math.pow(10, (makeupDb - gainReductionDb) / 20);
        wet.left = inL * totalGain;
        wet.right = inR * totalGain;
        break;
      }

      // Master Spatial
      case 'stereo-imager':
        this.stereoImager?.process(inL, inR, this.cP0, this.cP1, this.cP2, wet);
        break;
      case 'haas-spatializer':
        this.haasSpatial?.process(inL, inR, this.cP0, this.cP1, this.cP2, wet);
        break;

      // Legacy hidden compatibility
      case 'tube-overdrive':
        this.tubeOd?.process(inL, inR, this.cP0, this.cP1, this.cP2, wet);
        break;
      case 'analog-distortion':
        this.analogDist?.process(inL, inR, this.cP0, this.cP1, wet);
        break;
      case 'vintage-fuzz':
        this.vintageFuzz?.process(inL, inR, this.cP0, this.cP1, this.cP2, wet);
        break;
      case 'mono-chorus': {
        if (!this.chorusBufL) break;
        const len = this.chorusBufL.length;
        this.chorusBufL[this.chorusWriteIdx] = inL;
        this.chorusPhase += this.cD0;
        if (this.chorusPhase > 2 * Math.PI) this.chorusPhase -= 2 * Math.PI;
        const dM = this.cD1 + this.cD2 * (0.5 + 0.5 * Math.sin(this.chorusPhase));
        const modSig = this.readChorusInterp(this.chorusBufL, dM, len);
        this.chorusWriteIdx = (this.chorusWriteIdx + 1) % len;
        wet.left = modSig;
        wet.right = modSig;
        break;
      }
      case 'stereo-chorus': {
        if (!this.chorusBufL || !this.chorusBufR) break;
        const len = this.chorusBufL.length;
        this.chorusBufL[this.chorusWriteIdx] = inL;
        this.chorusBufR[this.chorusWriteIdx] = inR;
        this.chorusPhase += this.cD0;
        if (this.chorusPhase > 2 * Math.PI) this.chorusPhase -= 2 * Math.PI;
        const dL = this.cD1 + this.cD2 * (0.5 + 0.5 * Math.sin(this.chorusPhase));
        const dR = this.cD1 + this.cD2 * (0.5 + 0.5 * Math.cos(this.chorusPhase));
        wet.left = this.readChorusInterp(this.chorusBufL, dL, len);
        wet.right = this.readChorusInterp(this.chorusBufR, dR, len);
        this.chorusWriteIdx = (this.chorusWriteIdx + 1) % len;
        break;
      }
      case 'analog-flanger':
        this.analogFlanger?.process(inL, inR, this.cP0, this.cP1, this.cP2, this.cP3, wet);
        break;
      case 'optical-phaser':
        this.opticalPhaser?.process(inL, inR, this.cP0, this.cP1, this.cP2, this.cP3, wet);
        break;
      case 'mono-tremolo': {
        const y = this.tremoloVib ? this.tremoloVib.processMono(inL, this.cP0, this.cP1, this.cP2) : inL;
        wet.left = y;
        wet.right = y;
        break;
      }
      case 'tremolo-vibrato':
        this.tremoloVib?.process(inL, inR, this.cP0, this.cP1, this.cP2, this.cP3, wet);
        break;
      case 'bbd-delay': {
        if (!this.delayBufL || !this.delayBufR) break;
        const len = this.delayBufL.length;
        this.delayLfoPhase += this.cD1;
        if (this.delayLfoPhase > 2 * Math.PI) this.delayLfoPhase -= 2 * Math.PI;
        const delaySamples = Math.max(1, Math.min(len - 4, this.cP0 + Math.sin(this.delayLfoPhase) * this.cD2));
        let readPos = this.delayWriteIdx - delaySamples;
        if (readPos < 0) readPos += len;
        const floorRead = Math.floor(readPos);
        const r0 = floorRead % len;
        const r1 = (r0 + 1) % len;
        const frac = readPos - floorRead;
        const delayedL = this.delayBufL[r0] + (this.delayBufL[r1] - this.delayBufL[r0]) * frac;
        const delayedR = this.delayBufR[r0] + (this.delayBufR[r1] - this.delayBufR[r0]) * frac;
        const lpAlpha = this.cD0;
        this.delayLpL += (delayedL - this.delayLpL) * lpAlpha;
        this.delayLpR += (delayedR - this.delayLpR) * lpAlpha;
        const fb = this.cP1;
        const fbLimit = NOMINAL_0VU_INTERNAL * 3.0;
        this.delayBufL[this.delayWriteIdx] = fbLimit * Math.tanh((inL + this.delayLpL * fb) / fbLimit);
        this.delayBufR[this.delayWriteIdx] = fbLimit * Math.tanh((inR + this.delayLpR * fb) / fbLimit);
        this.delayWriteIdx = (this.delayWriteIdx + 1) % len;
        wet.left = this.delayLpL;
        wet.right = this.delayLpR;
        break;
      }
      case 'digital-pingpong-delay':
        this.pingPongDelay?.process(inL, inR, this.cP0, this.cP1, this.cP2, this.cP3, wet);
        break;
      case 'reverse-delay':
        this.reverseDelay?.process(inL, inR, this.cP0, this.cP1, this.cP2, wet);
        break;
      case 'spring-reverb': {
        if (!this.combBufL || !this.combBufR || !this.apBufL || !this.apBufR) break;
        const fbBase = this.cP0;
        const oneMinusDamp = this.cP1;
        const damp = this.cP2;
        const halfWidth = this.cP3;
        const monoIn = (inL + inR) * 0.5;
        let sumL = 0;
        let sumR = 0;
        for (let c = 0; c < 4; c++) {
          const bufL = this.combBufL[c];
          const idxL = this.combIdxL[c];
          const yL = bufL[idxL];
          const lpL = yL * oneMinusDamp + this.combLpL[c] * damp;
          this.combLpL[c] = lpL;
          bufL[idxL] = monoIn + lpL * fbBase;
          this.combIdxL[c] = idxL + 1 >= bufL.length ? 0 : idxL + 1;
          sumL += yL;
          const bufR = this.combBufR[c];
          const idxR = this.combIdxR[c];
          const yR = bufR[idxR];
          const lpR = yR * oneMinusDamp + this.combLpR[c] * damp;
          this.combLpR[c] = lpR;
          bufR[idxR] = monoIn + lpR * fbBase;
          this.combIdxR[c] = idxR + 1 >= bufR.length ? 0 : idxR + 1;
          sumR += yR;
        }
        let diffL = sumL * 0.25;
        let diffR = sumR * 0.25;
        const apG = 0.5;
        for (let a = 0; a < 2; a++) {
          const bL = this.apBufL[a];
          const iL = this.apIdxL[a];
          const dL = bL[iL];
          const nextBL = diffL + apG * dL;
          bL[iL] = nextBL;
          diffL = dL - apG * nextBL;
          this.apIdxL[a] = iL + 1 >= bL.length ? 0 : iL + 1;
          const bR = this.apBufR[a];
          const iR = this.apIdxR[a];
          const dR = bR[iR];
          const nextBR = diffR + apG * dR;
          bR[iR] = nextBR;
          diffR = dR - apG * nextBR;
          this.apIdxR[a] = iR + 1 >= bR.length ? 0 : iR + 1;
        }
        const mid = (diffL + diffR) * 0.5;
        const side = (diffL - diffR) * halfWidth;
        wet.left = mid + side;
        wet.right = mid - side;
        break;
      }
      case 'studio-plate-reverb':
        this.plateReverb?.process(inL, inR, this.cP0, this.cP1, this.cP2, this.cP3, wet);
        break;
      case 'reverse-reverb':
        this.reverseReverb?.process(inL, inR, this.cP0, this.cP1, this.cP2, this.cP3, wet);
        break;
    }

    const dryMix = this.cachedDryMix;
    const outL = dryRef.left * dryMix + wet.left * mix;
    const outR = dryRef.right * dryMix + wet.right * mix;
    out.left = Number.isFinite(outL) ? outL : inL;
    out.right = Number.isFinite(outR) ? outR : inR;
  }

  /**
   * Pure single-channel mono DSP processing path for mono channel inserts.
   * Executes native mono algorithms without artificial L+R stereo mixing or stereo spreading.
   */
  public processMono(sample: number): number {
    this.advanceMixSmoother();
    if (
      this.bypassed ||
      this.type === 'bypass' ||
      (this.cachedMix <= 0 && this.targetMix <= 0 && !this.parallelWetOnly && this.latencySamples === 0)
    ) {
      return sample;
    }

    let wet = sample;
    let handled = true;

    switch (this.type) {
      // Cat 1 Dirt (mono native)
      case 'case-reel-tape':
        return this.reelTape
          ? this.reelTape.processMonoBlended(sample, this.cachedMix, this.cachedDryMix)
          : sample;
      case 'geloso-g257-tape':
        return this.gelosoG257
          ? this.gelosoG257.processMonoBlended(sample, this.cachedMix, this.cachedDryMix)
          : sample;
      case 'geloso-g257-tube-amp':
        return this.gelosoTubeAmp
          ? this.gelosoTubeAmp.processMonoBlended(sample, this.cachedMix, this.cachedDryMix)
          : sample;
      case 'line-transformer':
        return this.lineTransformer
          ? this.lineTransformer.processMonoBlended(sample, this.cachedMix, this.cachedDryMix)
          : sample;
      case 'proco-rat':
        wet = this.procoRat ? this.procoRat.processMono(sample, this.cP0, this.cP1) : sample;
        break;
      case 'boss-sd1':
        wet = this.bossSd1 ? this.bossSd1.processMono(sample, this.cP0, this.cP1) : sample;
        break;
      case 'boss-ds2':
        wet = this.bossDs2 ? this.bossDs2.processMono(sample, this.cP0, this.cP1, this.cP2) : sample;
        break;
      case 'boss-hm2':
        wet = this.bossHm2 ? this.bossHm2.processMono(sample, this.cP0, this.cP1) : sample;
        break;
      case 'ehx-russian-big-muff':
        wet = this.russianBigMuff
          ? this.russianBigMuff.processMono(sample, this.cP0, this.cP1, this.cP2)
          : sample;
        break;
      case 'ehx-lpb1':
        wet = this.ehxLpb1 ? this.ehxLpb1.processMono(sample) : sample;
        break;
      case 'mxr-micro-amp':
        wet = this.mxrMicroAmp ? this.mxrMicroAmp.processMono(sample) : sample;
        break;
      case 'zvex-fuzz-factory':
        wet = this.fuzzFactory
          ? this.fuzzFactory.processMono(sample, this.cP0, this.cP1, this.cP2, this.cP3, this.cP4)
          : sample;
        break;
      case 'marshall-shredmaster':
        wet = this.shredMaster ? this.shredMaster.processMono(sample, this.cP0, this.cP1) : sample;
        break;
      case 'dod-fx69-grunge':
        wet = this.dodGrunge ? this.dodGrunge.processMono(sample, this.cP0, this.cP1) : sample;
        break;
      case 'zvex-woolly-mammoth':
        wet = this.woollyMammoth
          ? this.woollyMammoth.processMono(sample, this.cP0, this.cP1, this.cP2)
          : sample;
        break;

      // Cat 2 Modulation (mono native)
      case 'ehx-small-clone':
        wet = this.smallClone ? this.smallClone.processMono(sample, this.cP0, this.cP1) : sample;
        break;
      case 'boss-bf3':
        wet = this.bossBf3
          ? this.bossBf3.processMono(sample, this.cP0, this.cP1, this.cP2, this.cP3, this.cP4)
          : sample;
        break;
      case 'boss-ph3':
        wet = this.bossPh3
          ? this.bossPh3.processMono(sample, this.cP0, this.cP1, this.cP2, this.cP3)
          : sample;
        break;
      case 'boss-vb2':
        wet = this.bossVb2 ? this.bossVb2.processMono(sample, this.cP0, this.cP1, this.cP2) : sample;
        break;
      case 'univibe-hendrix':
        wet = this.uniVibe ? this.uniVibe.processMono(sample, this.cP0, this.cP1, this.cP2) : sample;
        break;

      // Cat 3 Delay (mono native)
      case 'boss-dm2':
        wet = this.bossDm2 ? this.bossDm2.processMono(sample, this.cP0, this.cP1) : sample;
        break;
      case 'ibanez-ad9':
        wet = this.ibanezAd9 ? this.ibanezAd9.processMono(sample, this.cP0, this.cP1) : sample;
        break;
      case 'boss-dd3':
        wet = this.bossDd3 ? this.bossDd3.processMono(sample, this.cP0, this.cP1, this.cP2) : sample;
        break;

      // Cat 5 Pitch (mono native)
      case 'boss-oc2':
        wet = this.bossOc2 ? this.bossOc2.processMono(sample, this.cP0, this.cP1, this.cP2) : sample;
        break;
      case 'digitech-whammy':
        wet = this.whammy ? this.whammy.processMono(sample, this.cP0, this.cP1) : sample;
        break;
      case 'ehx-pog':
        wet = this.ehxPog ? this.ehxPog.processMono(sample, this.cP0, this.cP1, this.cP2) : sample;
        break;
      case 'boss-ps3':
        wet = this.bossPs3
          ? this.bossPs3.processMono(
              sample,
              this.cP0,
              this.cP1,
              this.cP2,
              this.cP3,
              this.cP4,
              this.cP5,
              this.cP6
            )
          : sample;
        break;
      case 'boss-ps5':
        wet = this.bossPs5 ? this.bossPs5.processMono(sample, this.cP0, this.cP1, this.cP2, this.cP3) : sample;
        break;

      // Cat 6 Filters & Ring Mod (mono native)
      case 'dod-fx25':
        wet = this.dodFx25 ? this.dodFx25.processMono(sample, this.cP0, this.cP1) : sample;
        break;
      case 'boss-ft2':
        wet = this.bossFt2 ? this.bossFt2.processMono(sample, this.cP0, this.cP1, this.cP2, this.cP3) : sample;
        break;
      case 'lovetone-meatball':
        wet = this.meatball
          ? this.meatball.processMono(sample, this.cP0, this.cP1, this.cP2, this.cP3, this.cP4, this.cP5, this.cP6)
          : sample;
        break;
      case 'dod-fx13-gonkulator':
        wet = this.gonkulator
          ? this.gonkulator.processMono(sample, this.cP0, this.cP1, this.cP2, this.cP3)
          : sample;
        break;
      case 'moog-mf102':
        wet = this.moogMf102
          ? this.moogMf102.processMono(sample, this.cP0, this.cP1, this.cP2, this.cP3, this.cP4, this.cP5)
          : sample;
        break;

      // Cat 7 Pedal Compressors (mono native)
      case 'boss-cs3':
        wet = this.bossCs3 ? this.bossCs3.processMono(sample, this.cP0) : sample;
        break;
      case 'dod-fx84-milk-box':
        wet = this.milkBox ? this.milkBox.processMono(sample, this.cP0, this.cP1) : sample;
        break;

      // Legacy mono native paths
      case 'analog-flanger':
        wet = this.analogFlanger
          ? this.analogFlanger.processMono(sample, this.cP0, this.cP1, this.cP2, this.cP3)
          : sample;
        break;
      case 'optical-phaser':
        wet = this.opticalPhaser
          ? this.opticalPhaser.processMono(sample, this.cP0, this.cP1, this.cP2, this.cP3)
          : sample;
        break;
      default:
        handled = false;
        break;
    }

    if (handled) {
      const res = sample * this.cachedDryMix + wet * this.cachedMix;
      return Number.isFinite(res) ? res : sample;
    }

    // Studio EQs / Dynamics / Tape Saturator / Legacy mono-safe
    this.processStereo(sample, sample, this.scratchWet);
    return Number.isFinite(this.scratchWet.left) ? this.scratchWet.left : sample;
  }

  private ensureBlockDryCapacity(needed: number): void {
    const curLen = this.blockScratchDryL ? this.blockScratchDryL.length : 0;
    if (curLen < needed) {
      const cap = Math.max(4096, needed, curLen * 2);
      this.blockScratchDryL = new Float64Array(cap);
      this.blockScratchDryR = new Float64Array(cap);
    }
  }

  public processStereoBlock(
    bufL: Float32Array | Float64Array,
    bufR: Float32Array | Float64Array,
    count: number,
    offset = 0
  ): void {
    if (count <= 0) return;
    if (
      this.bypassed ||
      this.type === 'bypass' ||
      (this.cachedMix <= 0 && this.targetMix <= 0 && !this.parallelWetOnly && this.latencySamples === 0)
    ) {
      return;
    }

    const isLinearVectorizable =
      this.smoothedMix === this.targetMix &&
      (this.type === 'hpf-80hz' ||
        this.type === 'warm-tilt' ||
        this.type === 'parametric-bus-eq' ||
        this.type === 'console-3band-eq');

    if (isLinearVectorizable) {
      const needsMix = this.cachedDryMix !== 0 || this.cachedMix !== 1;
      if (needsMix) {
        const end = offset + count;
        this.ensureBlockDryCapacity(end);
        const dryL = this.blockScratchDryL!;
        const dryR = this.blockScratchDryR!;
        for (let i = offset; i < end; i++) {
          dryL[i] = bufL[i];
          dryR[i] = bufR[i];
        }
      }

      switch (this.type) {
        case 'hpf-80hz':
          this.hpfL?.processBlockInPlace(bufL, count, offset);
          this.hpfR?.processBlockInPlace(bufR, count, offset);
          break;
        case 'warm-tilt':
          this.tiltL?.processBlockInPlace(bufL, count, offset);
          this.tiltR?.processBlockInPlace(bufR, count, offset);
          break;
        case 'parametric-bus-eq':
          this.busEqLowL?.processBlockInPlace(bufL, count, offset);
          this.busEqHighL?.processBlockInPlace(bufL, count, offset);
          this.busEqLowR?.processBlockInPlace(bufR, count, offset);
          this.busEqHighR?.processBlockInPlace(bufR, count, offset);
          break;
        case 'console-3band-eq':
          this.console3Eq?.processStereoBlock(bufL, bufR, count, offset);
          break;
      }

      if (needsMix) {
        blendLinearBuffers(
          this.blockScratchDryL!,
          bufL,
          bufL,
          count,
          this.cachedDryMix,
          this.cachedMix,
          offset
        );
        blendLinearBuffers(
          this.blockScratchDryR!,
          bufR,
          bufR,
          count,
          this.cachedDryMix,
          this.cachedMix,
          offset
        );
      }
      return;
    }

    const end = offset + count;
    const out = this.scratchWet;
    for (let i = offset; i < end; i++) {
      this.processStereo(bufL[i], bufR[i], out);
      bufL[i] = out.left;
      bufR[i] = out.right;
    }
  }

  public processMonoBlock(buf: Float32Array | Float64Array, count: number, offset = 0): void {
    if (count <= 0) return;
    if (
      this.bypassed ||
      this.type === 'bypass' ||
      (this.cachedMix <= 0 && this.targetMix <= 0 && !this.parallelWetOnly && this.latencySamples === 0)
    ) {
      return;
    }

    const isLinearVectorizable =
      this.smoothedMix === this.targetMix &&
      (this.type === 'hpf-80hz' ||
        this.type === 'warm-tilt' ||
        this.type === 'parametric-bus-eq' ||
        this.type === 'console-3band-eq');

    if (isLinearVectorizable) {
      const needsMix = this.cachedDryMix !== 0 || this.cachedMix !== 1;
      if (needsMix) {
        const end = offset + count;
        this.ensureBlockDryCapacity(end);
        const dry = this.blockScratchDryL!;
        for (let i = offset; i < end; i++) {
          dry[i] = buf[i];
        }
      }

      switch (this.type) {
        case 'hpf-80hz':
          this.hpfL?.processBlockInPlace(buf, count, offset);
          break;
        case 'warm-tilt':
          this.tiltL?.processBlockInPlace(buf, count, offset);
          break;
        case 'parametric-bus-eq':
          this.busEqLowL?.processBlockInPlace(buf, count, offset);
          this.busEqHighL?.processBlockInPlace(buf, count, offset);
          break;
        case 'console-3band-eq':
          this.console3Eq?.processMonoBlock(buf, count, offset);
          break;
      }

      if (needsMix) {
        blendLinearBuffers(
          this.blockScratchDryL!,
          buf,
          buf,
          count,
          this.cachedDryMix,
          this.cachedMix,
          offset
        );
      }
      return;
    }

    const end = offset + count;
    for (let i = offset; i < end; i++) {
      buf[i] = this.processMono(buf[i]);
    }
  }
}

let builtinRegistered = false;

export function ensureBuiltinUniversalProcessorsRegistered(): void {
  if (builtinRegistered) return;
  builtinRegistered = true;
  for (const descriptor of UNIVERSAL_PROCESSOR_CATALOG) {
    if (!universalProcessorRegistry.has(descriptor.type)) {
      universalProcessorRegistry.register({
        descriptor,
        createInstance: (sampleRate, params) =>
          new UniversalDspProcessorInstance(sampleRate, descriptor.type, params),
      });
    }
  }
  for (const legacyDescriptor of Object.values(LEGACY_HIDDEN_DESCRIPTORS)) {
    if (!universalProcessorRegistry.has(legacyDescriptor.type)) {
      universalProcessorRegistry.register(
        {
          descriptor: legacyDescriptor,
          createInstance: (sampleRate, params) =>
            new UniversalDspProcessorInstance(sampleRate, legacyDescriptor.type, params),
        },
        true
      );
    }
  }
}

// Register all built-in universal catalog processors into the decoupled registry
ensureBuiltinUniversalProcessorsRegistered();
