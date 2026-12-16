import { CalibratedParam, param } from '../../machines/Machine';

export type TapeBiasType = 'II' | 'I' | 'III' | 'IV';

export type TapeFormulationId =
  | 'tdk-sa'
  | 'maxell-udxl-ii'
  | 'ampex-grand-master-ii'
  | 'scotch-master-ii'
  | 'sony-chf'
  | 'tdk-d'
  | 'maxell-ul-ur'
  | 'maxell-xlii'
  | 'sony-fecr'
  | 'tdk-ma'
  | 'akai-mk20-oxide';

export const SELECTABLE_TAPE_FORMULATIONS: readonly TapeFormulationId[] = [
  'tdk-sa',
  'maxell-udxl-ii',
  'ampex-grand-master-ii',
  'scotch-master-ii',
  'sony-chf',
  'tdk-d',
  'maxell-ul-ur',
] as const;

export const MASTER_STEREO_TAPE_FORMULATIONS: readonly TapeFormulationId[] = [
  'tdk-d',
  'sony-fecr',
  'tdk-sa',
  'tdk-ma',
] as const;

export interface TapeFormulationProfile {
  readonly id: TapeFormulationId;
  readonly shortName: string;
  readonly displayName: string;
  readonly tapeType: TapeBiasType;
  readonly tapeEqMicroseconds: 70 | 120;
  readonly shellColor: string;
  readonly labelAccent: string;
  readonly statusNote: string;
  readonly sensitivityDb: CalibratedParam<number>;
  readonly optimalBias: CalibratedParam<number>; // normalized 0..1 around 0.5 machine nominal (Type II High Bias)
  readonly mol315HzOver0VuDb: CalibratedParam<number>; // Low/mid saturation ceiling
  readonly sol10kHzOver0VuDb: CalibratedParam<number>; // HF self-erasure/saturation ceiling
  readonly thdDriveCoeff: CalibratedParam<number>; // Calibrated to hit ~1.5% THD @ 315Hz 0 VU on TDK SA
  readonly noiseFloorInternal: CalibratedParam<number>; // Base magnetic noise amplitude (relative to 0.1 = 0 VU)
  readonly modulationNoiseCoeff: CalibratedParam<number>;
  readonly hfContourDb: CalibratedParam<number>; // Natural formulation HF presence vs rolloff
  readonly dropoutSusceptibility: CalibratedParam<number>;
  readonly frictionCoeff: CalibratedParam<number>;
}

export const TAPE_PROFILES: Record<TapeFormulationId, TapeFormulationProfile> = {
  'tdk-sa': {
    id: 'tdk-sa',
    shortName: 'TDK SA',
    displayName: 'TDK SA (High Bias Type II · 70 µs)',
    tapeType: 'II',
    tapeEqMicroseconds: 70,
    shellColor: '#1f2328',
    labelAccent: '#d97724',
    statusNote: 'Perfil base de fábrica (Type II 70 µs, aproximación calibrada sobre referencia TASCAM 244 / TEAC 144).',
    sensitivityDb: param(0.0, 'APPROXIMATION', 'Spec 11.1/13.2: Referencia nominal TDK SA (70 µs)'),
    optimalBias: param(0.5, 'APPROXIMATION', 'Spec 11.4: Bias nominal centrado High Bias para TDK SA'),
    mol315HzOver0VuDb: param(4.5, 'APPROXIMATION', 'Spec 11.1/11.3: Techo MOL 315 Hz'),
    sol10kHzOver0VuDb: param(-3.5, 'APPROXIMATION', 'Spec 11.1/11.3: Techo SOL 10 kHz (pérdida HF dependiente de nivel)'),
    thdDriveCoeff: param(0.24, 'APPROXIMATION', 'Spec 3: Calibrado para ~1,5% THD a 315 Hz, 0 VU'),
    noiseFloorInternal: param(0.000022, 'APPROXIMATION', 'Spec 3: Base > 70 dB SNR respecto a nivel nominal'),
    modulationNoiseCoeff: param(0.0018, 'APPROXIMATION', 'Spec 11.1: Ruido de modulación proporcional a señal'),
    hfContourDb: param(0.8, 'APPROXIMATION', 'Spec 11.1: Ligero realce en medios-agudos característico TDK SA'),
    dropoutSusceptibility: param(0.15, 'APPROXIMATION', 'Spec 11.1'),
    frictionCoeff: param(1.0, 'APPROXIMATION', 'Spec 11.1'),
  },
  'maxell-udxl-ii': {
    id: 'maxell-udxl-ii',
    shortName: 'Maxell UDXL-II',
    displayName: 'Maxell UDXL-II (Epitaxial Type II · 70 µs)',
    tapeType: 'II',
    tapeEqMicroseconds: 70,
    shellColor: '#25262b',
    labelAccent: '#c4a459',
    statusNote: 'Perfil Epitaxial Type II 70 µs (aproximación diferenciada en MOL/SOL y ruido respecto a TDK SA).',
    sensitivityDb: param(0.4, 'APPROXIMATION', 'Spec 11.1/13.2: Ligera mayor sensibilidad Maxell UDXL-II'),
    optimalBias: param(0.54, 'APPROXIMATION', 'Spec 11.4: Requiere bias High ligeramente superior'),
    mol315HzOver0VuDb: param(5.2, 'APPROXIMATION', 'Spec 11.1/11.3: Mayor headroom MOL en graves/medios'),
    sol10kHzOver0VuDb: param(-2.8, 'APPROXIMATION', 'Spec 11.1/11.3: Mejor retención SOL en agudos'),
    thdDriveCoeff: param(0.21, 'APPROXIMATION', 'Spec 3: Distorsión ligeramente más suave a 0 VU'),
    noiseFloorInternal: param(0.000019, 'APPROXIMATION', 'Spec 3: Piso magnético levemente más bajo'),
    modulationNoiseCoeff: param(0.0015, 'APPROXIMATION', 'Spec 11.1'),
    hfContourDb: param(0.3, 'APPROXIMATION', 'Spec 11.1: Respuesta suave en banda alta'),
    dropoutSusceptibility: param(0.12, 'APPROXIMATION', 'Spec 11.1'),
    frictionCoeff: param(0.95, 'APPROXIMATION', 'Spec 11.1'),
  },
  'ampex-grand-master-ii': {
    id: 'ampex-grand-master-ii',
    shortName: 'Ampex GM II',
    displayName: 'Ampex Grand Master II (High Bias Type II · 70 µs)',
    tapeType: 'II',
    tapeEqMicroseconds: 70,
    shellColor: '#2c2520',
    labelAccent: '#d65f31',
    statusNote: 'Aproximación histórica de formulación CrO₂ de estudio de alta salida (Ampex GM II, 70 µs).',
    sensitivityDb: param(0.2, 'APPROXIMATION', 'Sensibilidad ligeramente cálida en banda media'),
    optimalBias: param(0.48, 'APPROXIMATION', 'Bias High estándar con leve predominio de medios'),
    mol315HzOver0VuDb: param(4.9, 'APPROXIMATION', 'Techo MOL robusto para compresión de medios-graves'),
    sol10kHzOver0VuDb: param(-3.9, 'APPROXIMATION', 'SOL 10 kHz ligeramente más blando al saturar agudos'),
    thdDriveCoeff: param(0.27, 'APPROXIMATION', 'Coloración armónica ligeramente más densa'),
    noiseFloorInternal: param(0.000024, 'APPROXIMATION', 'Piso magnético típico CrO₂ de alta energía'),
    modulationNoiseCoeff: param(0.0019, 'APPROXIMATION', 'Ruido de modulación moderado'),
    hfContourDb: param(-0.2, 'APPROXIMATION', 'Contorno sutilmente más cálido arriba'),
    dropoutSusceptibility: param(0.18, 'APPROXIMATION', 'Susceptibilidad moderada a dropouts en archivo'),
    frictionCoeff: param(1.04, 'APPROXIMATION', 'Fricción estándar de carcasa clásica'),
  },
  'scotch-master-ii': {
    id: 'scotch-master-ii',
    shortName: 'Scotch Master II',
    displayName: 'Scotch Master II (High Bias Type II · 70 µs)',
    tapeType: 'II',
    tapeEqMicroseconds: 70,
    shellColor: '#1d222a',
    labelAccent: '#4b86b4',
    statusNote: 'Aproximación histórica de formulación Scotch Master II (70 µs High Bias, ataque brillante).',
    sensitivityDb: param(-0.3, 'APPROXIMATION', 'Sensibilidad nominal levemente conservadora'),
    optimalBias: param(0.46, 'APPROXIMATION', 'Punto óptimo de bias apenas por debajo del nominal TDK SA'),
    mol315HzOver0VuDb: param(4.1, 'APPROXIMATION', 'Techo MOL compacto en baja frecuencia'),
    sol10kHzOver0VuDb: param(-3.1, 'APPROXIMATION', 'Buena extensión SOL en altas frecuencias'),
    thdDriveCoeff: param(0.25, 'APPROXIMATION', 'Carácter de histéresis definido al empujar +3 VU'),
    noiseFloorInternal: param(0.000025, 'APPROXIMATION', 'Piso magnético CrO₂ ligeramente superior a Maxell UDXL-II'),
    modulationNoiseCoeff: param(0.0017, 'APPROXIMATION', 'Ruido de modulación controlado'),
    hfContourDb: param(1.1, 'APPROXIMATION', 'Presencia pronunciada en banda media-alta'),
    dropoutSusceptibility: param(0.16, 'APPROXIMATION', 'Susceptibilidad estándar'),
    frictionCoeff: param(1.02, 'APPROXIMATION', 'Fricción mecánica estándar'),
  },
  'sony-chf': {
    id: 'sony-chf',
    shortName: 'Sony CHF',
    displayName: 'Sony CHF (Ferric Normal Bias Type I · 120 µs)',
    tapeType: 'I',
    tapeEqMicroseconds: 120,
    shellColor: '#2d2926',
    labelAccent: '#b87f47',
    statusNote: 'Cinta férrica básica Type I (120 µs) usada en máquina calibrada para High Bias 70 µs: mayor soplido, menor headroom y compresión temprana (aproximación).',
    sensitivityDb: param(-1.4, 'APPROXIMATION', 'Menor eficiencia de salida en cinta férrica estándar'),
    optimalBias: param(0.28, 'APPROXIMATION', 'Bias Normal Type I: queda sobre-polarizada (+0.22) en deck 70 µs fijo'),
    mol315HzOver0VuDb: param(1.8, 'APPROXIMATION', 'Techo MOL reducido propio de óxido férrico convencional'),
    sol10kHzOver0VuDb: param(-7.5, 'APPROXIMATION', 'Auto-borrado HF temprano en 120 µs sobre deck High Bias'),
    thdDriveCoeff: param(0.38, 'APPROXIMATION', 'No linealidad férrica mayor a niveles nominales'),
    noiseFloorInternal: param(0.000044, 'APPROXIMATION', 'Piso de hiss férrico ~6 dB superior respecto a CrO₂ Type II'),
    modulationNoiseCoeff: param(0.0029, 'APPROXIMATION', 'Mayor ruido de modulación granular férrico'),
    hfContourDb: param(-1.2, 'APPROXIMATION', 'Pérdida de agudos y desajuste EQ 120 µs vs deck 70 µs'),
    dropoutSusceptibility: param(0.28, 'APPROXIMATION', 'Mayor propensión a micro-dropouts que cintas CrO₂'),
    frictionCoeff: param(1.08, 'APPROXIMATION', 'Arrastre ligeramente mayor en casete férrico básico'),
  },
  'tdk-d': {
    id: 'tdk-d',
    shortName: 'TDK D',
    displayName: 'TDK D (Dynamic Ferric Type I · 120 µs)',
    tapeType: 'I',
    tapeEqMicroseconds: 120,
    shellColor: '#242529',
    labelAccent: '#cf4c38',
    statusNote: 'Cinta férrica dinámica Type I (120 µs) en máquina High Bias 70 µs fija: color férrico más vivo pero con mayor hiss y saturación HF antes que CrO₂ (aproximación).',
    sensitivityDb: param(-0.8, 'APPROXIMATION', 'Sensibilidad férrica dinámica mejorada frente a Sony CHF'),
    optimalBias: param(0.32, 'APPROXIMATION', 'Bias Normal Type I sobre deck High Bias 70 µs'),
    mol315HzOver0VuDb: param(2.6, 'APPROXIMATION', 'MOL medio en baja/media frecuencia'),
    sol10kHzOver0VuDb: param(-6.4, 'APPROXIMATION', 'Saturación HF más temprana que Type II a +0/+3 VU'),
    thdDriveCoeff: param(0.33, 'APPROXIMATION', 'Saturación armónica cálida férrica'),
    noiseFloorInternal: param(0.000038, 'APPROXIMATION', 'Piso férrico ~4.7 dB por encima de TDK SA'),
    modulationNoiseCoeff: param(0.0025, 'APPROXIMATION', 'Modulación granular moderada'),
    hfContourDb: param(-0.4, 'APPROXIMATION', 'Respuesta HF moderadamente amortiguada por desajuste 120/70 µs'),
    dropoutSusceptibility: param(0.22, 'APPROXIMATION', 'Fiabilidad sólida dentro de Type I'),
    frictionCoeff: param(1.03, 'APPROXIMATION', 'Mecánica TDK de baja fricción'),
  },
  'maxell-ul-ur': {
    id: 'maxell-ul-ur',
    shortName: 'Maxell UL/UR',
    displayName: 'Maxell UL / UR (Normal Bias Type I · 120 µs)',
    tapeType: 'I',
    tapeEqMicroseconds: 120,
    shellColor: '#222629',
    labelAccent: '#d6a43e',
    statusNote: 'Cinta férrica Maxell UL/UR Type I (120 µs) en máquina High Bias 70 µs fija: buen equilibrio dentro de Normal Bias, con mayor soplido y menor SOL que Type II (aproximación).',
    sensitivityDb: param(-0.6, 'APPROXIMATION', 'Sensibilidad consistente dentro de cintas Type I'),
    optimalBias: param(0.33, 'APPROXIMATION', 'Bias Normal Type I en deck 70 µs fijo'),
    mol315HzOver0VuDb: param(2.9, 'APPROXIMATION', 'Mayor margen MOL de las formulaciones Type I'),
    sol10kHzOver0VuDb: param(-6.0, 'APPROXIMATION', 'SOL 10 kHz férrico superior a Sony CHF pero inferior a Type II'),
    thdDriveCoeff: param(0.31, 'APPROXIMATION', 'Compresión férrica progresiva'),
    noiseFloorInternal: param(0.000036, 'APPROXIMATION', 'Soplido férrico ~4.3 dB superior a CrO₂ Type II'),
    modulationNoiseCoeff: param(0.0023, 'APPROXIMATION', 'Ruido de modulación contenido en Type I'),
    hfContourDb: param(-0.2, 'APPROXIMATION', 'Caída leve de brillo en deck 70 µs'),
    dropoutSusceptibility: param(0.2, 'APPROXIMATION', 'Buena uniformidad de óxido'),
    frictionCoeff: param(1.0, 'APPROXIMATION', 'Arrastre suave en guía Maxell'),
  },
  'maxell-xlii': {
    id: 'maxell-xlii',
    shortName: 'Maxell XLII',
    displayName: 'Maxell XLII (Compatibilidad Type II · 70 µs)',
    tapeType: 'II',
    tapeEqMicroseconds: 70,
    shellColor: '#25262b',
    labelAccent: '#c4a459',
    statusNote: 'Perfil heredado de compatibilidad (Maxell XLII, 70 µs Type II).',
    sensitivityDb: param(0.5, 'PENDING', 'Spec 13.2: Sujeto a caracterización'),
    optimalBias: param(0.55, 'PENDING', 'Spec 13.2: Sujeto a caracterización'),
    mol315HzOver0VuDb: param(5.5, 'PENDING', 'Spec 13.2: Sujeto a caracterización'),
    sol10kHzOver0VuDb: param(-2.5, 'PENDING', 'Spec 13.2: Sujeto a caracterización'),
    thdDriveCoeff: param(0.2, 'PENDING', 'Spec 13.2: Sujeto a caracterización'),
    noiseFloorInternal: param(0.000018, 'PENDING', 'Spec 13.2: Sujeto a caracterización'),
    modulationNoiseCoeff: param(0.0014, 'PENDING', 'Spec 13.2: Sujeto a caracterización'),
    hfContourDb: param(0.5, 'PENDING', 'Spec 13.2: Sujeto a caracterización'),
    dropoutSusceptibility: param(0.12, 'PENDING', 'Spec 13.2: Sujeto a caracterización'),
    frictionCoeff: param(0.95, 'PENDING', 'Spec 13.2: Sujeto a caracterización'),
  },
  'sony-fecr': {
    id: 'sony-fecr',
    shortName: 'Sony FeCr',
    displayName: 'Sony FeCr (Ferrichrome Type III · 70 µs)',
    tapeType: 'III',
    tapeEqMicroseconds: 70,
    shellColor: '#292421',
    labelAccent: '#d98c3f',
    statusNote: 'Cinta Ferrichrome bicapa Type III (capa inferior férrica + capa superior de cromo, EQ 70 µs; aproximación calibrada).',
    sensitivityDb: param(0.6, 'APPROXIMATION', 'Sensibilidad cálida combinada capa férrica/CrO2'),
    optimalBias: param(0.42, 'APPROXIMATION', 'Bias intermedio Ferrichrome Type III'),
    mol315HzOver0VuDb: param(5.4, 'APPROXIMATION', 'Alto headroom MOL en baja frecuencia gracias a la base férrica'),
    sol10kHzOver0VuDb: param(-3.3, 'APPROXIMATION', 'Retención HF de capa superficial CrO2 (70 µs)'),
    thdDriveCoeff: param(0.25, 'APPROXIMATION', 'Compresión progresiva cálida de medios-graves'),
    noiseFloorInternal: param(0.000024, 'APPROXIMATION', 'Piso magnético intermedio Type III'),
    modulationNoiseCoeff: param(0.0019, 'APPROXIMATION', 'Modulación moderada en capa férrica/cromo'),
    hfContourDb: param(0.6, 'APPROXIMATION', 'Presencia de capa superficial cromo'),
    dropoutSusceptibility: param(0.17, 'APPROXIMATION', 'Susceptibilidad estándar Type III'),
    frictionCoeff: param(1.01, 'APPROXIMATION', 'Fricción mecánica estándar'),
  },
  'tdk-ma': {
    id: 'tdk-ma',
    shortName: 'TDK MA',
    displayName: 'TDK MA (Metal Particle Type IV · 70 µs)',
    tapeType: 'IV',
    tapeEqMicroseconds: 70,
    shellColor: '#1a1d22',
    labelAccent: '#9da7b5',
    statusNote: 'Cinta Metal Type IV de alta coercitividad (partícula metálica pura, EQ 70 µs; aproximación calibrada).',
    sensitivityDb: param(1.2, 'APPROXIMATION', 'Mayor eficiencia y remanencia magnética Metal Type IV'),
    optimalBias: param(0.76, 'APPROXIMATION', 'Bias alto requerido por partícula metálica Type IV'),
    mol315HzOver0VuDb: param(7.2, 'APPROXIMATION', 'Headroom MOL ampliado típico de cinta Metal'),
    sol10kHzOver0VuDb: param(-0.8, 'APPROXIMATION', 'Excelente retención SOL a 10 kHz en Type IV'),
    thdDriveCoeff: param(0.17, 'APPROXIMATION', 'Menor distorsión armónica a 0 VU en formulación Metal'),
    noiseFloorInternal: param(0.000016, 'APPROXIMATION', 'Piso magnético más bajo que CrO2 convencional'),
    modulationNoiseCoeff: param(0.0012, 'APPROXIMATION', 'Baja modulación granular en partícula metálica'),
    hfContourDb: param(1.3, 'APPROXIMATION', 'Extensión HF limpia propia de Metal Type IV'),
    dropoutSusceptibility: param(0.1, 'APPROXIMATION', 'Alta estabilidad magnética de partícula metálica'),
    frictionCoeff: param(0.96, 'APPROXIMATION', 'Carcasa de precisión para deck Metal'),
  },
  'akai-mk20-oxide': {
    id: 'akai-mk20-oxide',
    shortName: 'AKAI MK20',
    displayName: 'Akai MK20 ½″ High-Energy Ferric-Cobalt Cartridge',
    tapeType: 'II',
    tapeEqMicroseconds: 70,
    shellColor: '#191b1f',
    labelAccent: '#d4522a',
    statusNote: 'Cartucho propietario Akai MK20 de ½ pulgada (12,7 mm) de óxido férrico-cobalto de alta energía para MG1212.',
    sensitivityDb: param(1.0, 'APPROXIMATION', 'Alta sensibilidad y salida magnética en soporte ½″ a 7½ ips'),
    optimalBias: param(0.56, 'APPROXIMATION', 'Calibración interna Akai MG1212 para cartucho propietario MK20'),
    mol315HzOver0VuDb: param(6.4, 'APPROXIMATION', 'Mayor margen MOL gracias al soporte ½″ y velocidad 7½ ips'),
    sol10kHzOver0VuDb: param(-1.4, 'APPROXIMATION', 'Baja pérdida SOL por alta velocidad lineal (19,05 cm/s)'),
    thdDriveCoeff: param(0.18, 'APPROXIMATION', 'Compresión magnética progresiva controlada con dbx Type I'),
    noiseFloorInternal: param(0.000017, 'APPROXIMATION', 'Piso magnético reducido en pista de 0,68 mm sobre soporte ½″'),
    modulationNoiseCoeff: param(0.0013, 'APPROXIMATION', 'Baja modulación granular en cinta de ½″'),
    hfContourDb: param(0.6, 'APPROXIMATION', 'Respuesta HF extendida en MK20 a 7½ ips'),
    dropoutSusceptibility: param(0.09, 'APPROXIMATION', 'Cinta gruesa (~18 µm) de alta estabilidad mecánica en cartucho cerrado'),
    frictionCoeff: param(0.94, 'APPROXIMATION', 'Transporte directo de baja fricción del cartucho MK20'),
  },
};

export function isValidTapeFormulationId(value: unknown): value is TapeFormulationId {
  return typeof value === 'string' && value in TAPE_PROFILES;
}
