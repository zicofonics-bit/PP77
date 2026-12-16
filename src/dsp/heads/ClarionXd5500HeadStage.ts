import { scaleExpAlphaFrom48k } from '../../audio/AudioStandard';
import { CalibratedParam, param } from '../../machines/Machine';
import { BiquadFilter } from '../filters/BiquadFilter';

/**
 * Explicit module reservation for the Clarion XA-5500 stereo deck.
 *
 * CRITICAL ARCHITECTURAL ISOLATION:
 * This implementation belongs exclusively to the **Clarion XD-5500 (1983)** 4-track recorder.
 * The **Clarion XA-5500** complementary module retains a completely separate identifier and
 * independent lifecycle (`ClarionXa5500StereoDeck`). It MUST NOT copy, inherit, or assume
 * physical/electrical parameters, head materials, bias, EQ, or calibrations from the XD-5500.
 */
export interface ClarionXa5500HeadReservation {
  readonly moduleId: 'clarion-xa5500-stereo-deck';
  readonly implementationStatus: 'RESERVED_SEPARATE_MODULE';
  readonly inheritsXd5500HeadProfile: false;
  readonly sharedParametersAssumed: false;
  readonly note: string;
}

export const CLARION_XA5500_HEAD_RESERVATION: ClarionXa5500HeadReservation = {
  moduleId: 'clarion-xa5500-stereo-deck',
  implementationStatus: 'RESERVED_SEPARATE_MODULE',
  inheritsXd5500HeadProfile: false,
  sharedParametersAssumed: false,
  note: 'Identificador reservado exclusivamente para investigación documental independiente futura del módulo Clarion XA-5500; prohibido copiar o heredar parámetros del XD-5500.',
};

/**
 * Calibrated physical, historical, and electroacoustic profile for the **Clarion XD-5500 (1983)**
 * 2-head 4-track cassette recorder magnetic head system.
 *
 * Strictly separates:
 * - VERIFIED historical & architectural facts from contemporary 1983–1984 press sources:
 *   * Electronics & Music Maker (June 1983), "Clarion Recording System" (muzines #6052)
 *   * One Two Testing (January 1983), "Clarion & Fostex" (muzines #4704)
 *   * One Two Testing (June 1984), "Fourplay" group comparison (whole-system XD5 measurements ONLY)
 * - PENDING unknown OEM / physical / electrical / bias / EQ parameters (strictly null, never fabricated
 *   and never copied from TEAC 144, TASCAM 244, Fostex 250, Yamaha MT44, or Cutec MR402)
 * - NOT_APPLICABLE features absent from this 2-head single-speed architecture
 * - APPROXIMATION configurable operational DSP parameters clearly labeled as modeling estimates
 *
 * Signal-chain isolation (5 decoupled stages, zero duplication):
 * 1. Record electronics (input gain + Dolby B encoder) -> ClarionXd5500RecorderUnit
 * 2. REC/PLAY magnetic head in record mode -> ClarionXd5500RecordHeadStage
 * 3. Independent erase head (record mode only) + tape medium (saturation/hysteresis/noise) -> SparseTapeMedium + MagneticTapeStage
 * 4. REC/PLAY magnetic head in playback mode (same physical head identity & geometry) -> ClarionXd5500PlaybackHeadStage
 * 5. Playback electronics (70 µs playback EQ in MagneticTapeStage + Dolby B decoder + output slider)
 */
export interface ClarionXd5500HeadProfile {
  // VERIFIED documentary & architectural attributes
  readonly manufacturer: CalibratedParam<string>;
  readonly model: CalibratedParam<string>;
  readonly releaseYear: CalibratedParam<number>;
  readonly tapeFormat: CalibratedParam<string>;
  readonly nominalSpeedIps: CalibratedParam<number>;
  readonly nominalSpeedMetersPerSec: CalibratedParam<number>;
  readonly noiseReductionArchitecture: CalibratedParam<string>;
  readonly headArchitecture: CalibratedParam<string>;
  readonly eraseHeadArchitecture: CalibratedParam<string>;
  readonly historicalSources: CalibratedParam<string>;
  /** Whole-system published reference for Clarion XD5 (OTT June 1984), NOT an isolated head measurement. */
  readonly publishedSystemCrosstalkDb: CalibratedParam<number>;
  /** Whole-system published reference for Clarion XD5 (OTT June 1984), NOT an isolated head measurement. */
  readonly publishedSystemSnrDb: CalibratedParam<number>;

  // PENDING unknown physical/electrical/calibration specifications (NEVER fabricated; strictly null)
  readonly partNumber: CalibratedParam<string | null>;
  readonly originalHeadManufacturer: CalibratedParam<string | null>;
  readonly coreMaterialAndComposition: CalibratedParam<string | null>;
  readonly polePieceMaterial: CalibratedParam<string | null>;
  readonly eraseHeadMaterial: CalibratedParam<string | null>;
  readonly documentedGapLengthMeters: CalibratedParam<number | null>;
  readonly gapLengthAndGeometry: CalibratedParam<string | null>;
  readonly effectiveTapeContactWidthMeters: CalibratedParam<number | null>;
  readonly fourTrackLayoutAndDimensions: CalibratedParam<string | null>;
  readonly biasOscillatorFrequencyHz: CalibratedParam<number | null>;
  readonly originalBiasCurrentAmps: CalibratedParam<number | null>;
  readonly originalRecordEq: CalibratedParam<string | null>;
  readonly originalPlaybackEq: CalibratedParam<string | null>;
  readonly calibrationReferenceFrequencies: CalibratedParam<string | null>;
  readonly referenceMagneticFluxLevel: CalibratedParam<string | null>;
  readonly azimuthAdjustmentProcedure: CalibratedParam<string | null>;
  readonly magneticSaturationValues: CalibratedParam<string | null>;
  readonly isolatedHeadLossCurve: CalibratedParam<string | null>;
  readonly isolatedHeadBump: CalibratedParam<string | null>;
  readonly isolatedPhaseCurve: CalibratedParam<string | null>;
  readonly coilInductanceHenries: CalibratedParam<number | null>;
  readonly dcResistanceOhms: CalibratedParam<number | null>;
  readonly parasiticSelfResonanceHz: CalibratedParam<number | null>;
  /** OTT June 1984 group distortion figures cannot be unambiguously assigned to Clarion XD5. */
  readonly publishedSystemDistortion: CalibratedParam<string | null>;

  // NOT_APPLICABLE architectural features absent on Clarion XD-5500
  readonly separateReproPlaybackHead: CalibratedParam<null>;
  readonly simulSyncMonitoring: CalibratedParam<null>;
  readonly standardSpeed1875Ips: CalibratedParam<null>;

  // APPROXIMATION configurable operational DSP parameters (neutral/conservative defaults)
  readonly prototypeEffectiveGapMeters: CalibratedParam<number>;
  readonly recordCoreLossCornerHz: CalibratedParam<number>;
  readonly playbackCoreLossCornerHz: CalibratedParam<number>;
  readonly headBumpFreqHz: CalibratedParam<number>;
  readonly headBumpGainDb: CalibratedParam<number>;
  readonly headBumpQ: CalibratedParam<number>;
  readonly nominalAzimuthLossDb: CalibratedParam<number>;
  readonly azimuthSensitivityScale: CalibratedParam<number>;
  readonly eraseToRecGapMeters: CalibratedParam<number>;
}

export const CLARION_XD5500_HEAD_PROFILE: ClarionXd5500HeadProfile = {
  manufacturer: param(
    'Clarion',
    'VERIFIED',
    'Fabricante documentado: Clarion (Clarion XD-5500, 1983)'
  ),
  model: param(
    'XD-5500',
    'VERIFIED',
    'Modelo documentado: Clarion XD-5500 (grabador multipista de cuatro pistas, 1983)'
  ),
  releaseYear: param(
    1983,
    'VERIFIED',
    'Año documentado: 1983 (Electronics & Music Maker junio 1983; One Two Testing enero 1983)'
  ),
  tapeFormat: param(
    'Compact Cassette 4-track single-direction (3.81 mm)',
    'VERIFIED',
    'Formato documentado: cassette compacto de cuatro pistas'
  ),
  nominalSpeedIps: param(
    3.75,
    'VERIFIED',
    'Velocidad fija documentada en fuentes contemporáneas de 1983: 3¾ ips'
  ),
  nominalSpeedMetersPerSec: param(
    0.09525,
    'VERIFIED',
    'Velocidad física exacta a 3¾ ips: 9,525 cm/s = 0,09525 m/s'
  ),
  noiseReductionArchitecture: param(
    'Dolby B NR (switchable 4-channel encode/decode, separate from head)',
    'VERIFIED',
    'E&MM junio 1983: reducción de ruido Dolby B integrada en electrónica XD-5500, independiente del cabezal'
  ),
  headArchitecture: param(
    '2-head transport (1 combined 4-track REC/PLAY head + 1 independent erase head; no separate repro head / no simul-sync)',
    'VERIFIED',
    'Arquitectura de 2 cabezales: un único cabezal combinado REC/PLAY de 4 pistas sin cabezal de reproducción separado'
  ),
  eraseHeadArchitecture: param(
    'Independent 4-track erase head (physically separate component ahead of REC/PLAY head, never active in playback)',
    'VERIFIED',
    'Cabezal de borrado independiente de 4 pistas activo únicamente en modo de grabación'
  ),
  historicalSources: param(
    'E&MM June 1983 ("Clarion Recording System", muzines #6052); OTT Jan 1983 ("Clarion & Fostex", muzines #4704); OTT June 1984 ("Fourplay")',
    'VERIFIED',
    'Fuentes contemporáneas documentadas: Electronics & Music Maker (junio 1983) y One Two Testing (enero 1983 y junio 1984)'
  ),
  publishedSystemCrosstalkDb: param(
    -60,
    'VERIFIED',
    'Medición de equipo completo publicada para el Clarion XD5 en One Two Testing (junio 1984, "Fourplay"): diafonía aprox. −60 dB. Referencia global del sistema completo, NO parámetro físico aislado del cabezal.'
  ),
  publishedSystemSnrDb: param(
    64,
    'VERIFIED',
    'Medición de equipo completo publicada para el Clarion XD5 en One Two Testing (junio 1984, "Fourplay"): relación señal/ruido aprox. 64 dB. Referencia global del sistema completo, NO parámetro físico aislado del cabezal.'
  ),

  // PENDING undocumented manufacturer / physical / electrical / calibration parameters
  partNumber: param<string | null>(
    null,
    'PENDING',
    'Número de pieza OEM del cabezal REC/PLAY Clarion XD-5500 sin confirmación documental primaria'
  ),
  originalHeadManufacturer: param<string | null>(
    null,
    'PENDING',
    'Fabricante original del cabezal combinado REC/PLAY pendiente de manual de servicio Clarion XD-5500'
  ),
  coreMaterialAndComposition: param<string | null>(
    null,
    'PENDING',
    'Material y composición del núcleo magnético pendientes de documentación primaria (no asumidos)'
  ),
  polePieceMaterial: param<string | null>(
    null,
    'PENDING',
    'Material de las piezas polares pendiente de documentación primaria'
  ),
  eraseHeadMaterial: param<string | null>(
    null,
    'PENDING',
    'Material y composición del cabezal independiente de borrado pendientes de manual de servicio'
  ),
  documentedGapLengthMeters: param<number | null>(
    null,
    'PENDING',
    'Ancho físico del entrehierro del cabezal REC/PLAY no confirmado en fuentes primarias'
  ),
  gapLengthAndGeometry: param<string | null>(
    null,
    'PENDING',
    'Longitud física y geometría exacta del entrehierro pendientes de manual de servicio'
  ),
  effectiveTapeContactWidthMeters: param<number | null>(
    null,
    'PENDING',
    'Ancho efectivo de contacto con la cinta pendiente de plano mecánico o medición directa'
  ),
  fourTrackLayoutAndDimensions: param<string | null>(
    null,
    'PENDING',
    'Distribución y dimensiones exactas de las cuatro pistas en el cabezal pendientes de documentación primaria'
  ),
  biasOscillatorFrequencyHz: param<number | null>(
    null,
    'PENDING',
    'Frecuencia exacta del oscilador de bias del XD-5500 pendiente de esquemático de servicio'
  ),
  originalBiasCurrentAmps: param<number | null>(
    null,
    'PENDING',
    'Corriente original de bias pendiente de manual de servicio Clarion XD-5500'
  ),
  originalRecordEq: param<string | null>(
    null,
    'PENDING',
    'Valores originales de ecualización de grabación (REC EQ) pendientes de esquemático de servicio'
  ),
  originalPlaybackEq: param<string | null>(
    null,
    'PENDING',
    'Valores originales de ecualización de reproducción (PLAYBACK EQ) del XD-5500 pendientes de esquemático'
  ),
  calibrationReferenceFrequencies: param<string | null>(
    null,
    'PENDING',
    'Frecuencias utilizadas en los procedimientos de calibración pendientes de manual de servicio'
  ),
  referenceMagneticFluxLevel: param<string | null>(
    null,
    'PENDING',
    'Nivel de flujo magnético de referencia (nWb/m) pendiente de manual de servicio'
  ),
  azimuthAdjustmentProcedure: param<string | null>(
    null,
    'PENDING',
    'Procedimiento oficial de ajuste de azimut pendiente de manual de servicio'
  ),
  magneticSaturationValues: param<string | null>(
    null,
    'PENDING',
    'Valores originales de saturación magnética del cabezal pendientes de documentación primaria'
  ),
  isolatedHeadLossCurve: param<string | null>(
    null,
    'PENDING',
    'Curva de pérdidas aislada del cabezal pendiente de medición instrumental directa'
  ),
  isolatedHeadBump: param<string | null>(
    null,
    'PENDING',
    'Contorno LF aislado (head bump) pendiente de medición; se mantiene neutro (0 dB) por defecto'
  ),
  isolatedPhaseCurve: param<string | null>(
    null,
    'PENDING',
    'Curva de fase aislada del cabezal pendiente de medición directa'
  ),
  coilInductanceHenries: param<number | null>(
    null,
    'PENDING',
    'Inductancia real del bobinado del cabezal REC/PLAY pendiente de medición LCR o esquemático'
  ),
  dcResistanceOhms: param<number | null>(
    null,
    'PENDING',
    'Resistencia DC del bobinado pendiente de documentación primaria o medición'
  ),
  parasiticSelfResonanceHz: param<number | null>(
    null,
    'PENDING',
    'Autorresonancia L-C parásita del cabezal pendiente de medición; no se introduce pico artificial'
  ),
  publishedSystemDistortion: param<string | null>(
    null,
    'PENDING',
    'One Two Testing (junio 1984) publica distorsiones grupales sin asignación inequívoca al Clarion XD5; no se utiliza como especificación'
  ),

  // NOT_APPLICABLE
  separateReproPlaybackHead: param<null>(
    null,
    'NOT_APPLICABLE',
    'El Clarion XD-5500 es un sistema de 2 cabezales sin cabezal independiente de reproducción'
  ),
  simulSyncMonitoring: param<null>(
    null,
    'NOT_APPLICABLE',
    'Sin monitorización simul-sync independiente por arquitectura de 2 cabezales (cabezal combinado REC/PLAY)'
  ),
  standardSpeed1875Ips: param<null>(
    null,
    'NOT_APPLICABLE',
    'El Clarion XD-5500 funciona únicamente a 3¾ ips (9,525 cm/s); no dispone de velocidad 1⅞ ips'
  ),

  // APPROXIMATION operational DSP parameters
  prototypeEffectiveGapMeters: param(
    0.0000021,
    'APPROXIMATION',
    'Entrehierro operativo configurable de 2,1 µm (f_null Wallace ≈ 45,36 kHz, −3 dB ≈ 20,09 kHz a 0,09525 m/s; ancho físico real PENDING)'
  ),
  recordCoreLossCornerHz: param(
    17500,
    'APPROXIMATION',
    'Esquina causal conservadora de primer orden por pérdidas HF de núcleo/corrientes parásitas en modo grabación (~−0,14 dB @ 10 kHz, 0 dB @ DC/1 kHz; aproximación operativa hasta recuperar manual de servicio)'
  ),
  playbackCoreLossCornerHz: param(
    21000,
    'APPROXIMATION',
    'Esquina causal conservadora de primer orden por pérdidas HF de núcleo en modo reproducción (~−0,10 dB @ 10 kHz; aproximación operativa)'
  ),
  headBumpFreqHz: param(
    58,
    'APPROXIMATION',
    'Frecuencia central configurable de contorno LF (inactiva en 0 dB por defecto hasta disponer de medición primaria)'
  ),
  headBumpGainDb: param(
    0,
    'APPROXIMATION',
    'Contorno LF neutro (0 dB) por defecto para evitar resonancias inventadas mientras isolatedHeadBump sea PENDING'
  ),
  headBumpQ: param(
    1.0,
    'APPROXIMATION',
    'Factor Q estructural neutro para etapa opcional de contorno LF (0 dB por defecto)'
  ),
  nominalAzimuthLossDb: param(
    0,
    'APPROXIMATION',
    'Alineación nominal neutra de azimut (0 dB base; modulable dinámicamente por acoplador o defectos de cinta)'
  ),
  azimuthSensitivityScale: param(
    1.0,
    'APPROXIMATION',
    'Escala operativa de sensibilidad frente a deriva dinámica de azimut a 0,09525 m/s'
  ),
  eraseToRecGapMeters: param(
    0.0085,
    'APPROXIMATION',
    'Separación mecánica aproximada entre el cabezal independiente de borrado y el cabezal combinado REC/PLAY'
  ),
};

/**
 * Shared physical identity and geometry for the Clarion XD-5500 single 4-track
 * combined REC/PLAY magnetic head. Both `ClarionXd5500RecordHeadStage` and
 * `ClarionXd5500PlaybackHeadStage` reference this same physical head specification
 * so geometry, part number status (`null` PENDING), and speed stay unified while
 * electrical/functional states remain strictly decoupled between REC and PLAY modes.
 */
export interface ClarionXd5500PhysicalHeadSpec {
  readonly headId: 'clarion-xd5500-combined-rp-head';
  readonly machineModel: 'Clarion XD-5500';
  readonly partNumber: string | null;
  readonly headArchitecture: 'combined-rec-play-4-track';
  readonly nominalSpeedMetersPerSec: number;
  readonly prototypeGapMeters: number;
  readonly eraseToRecGapMeters: number;
}

export interface ClarionXd5500HeadStageParams {
  readonly nominalSpeedMetersPerSec?: number;
  readonly prototypeGapMeters?: number | null;
  readonly eraseToRecGapMeters?: number;
  readonly headBumpFreqHz?: number;
  readonly headBumpGainDb?: number;
  readonly headBumpQ?: number;
  readonly nominalAzimuthLossDb?: number;
  readonly azimuthSensitivityScale?: number;
  readonly recordCoreLossCornerHz?: number;
  readonly playbackCoreLossCornerHz?: number;
}

export function createClarionXd5500PhysicalHeadSpec(
  params?: ClarionXd5500HeadStageParams
): ClarionXd5500PhysicalHeadSpec {
  return {
    headId: 'clarion-xd5500-combined-rp-head',
    machineModel: 'Clarion XD-5500',
    partNumber: CLARION_XD5500_HEAD_PROFILE.partNumber.value,
    headArchitecture: 'combined-rec-play-4-track',
    nominalSpeedMetersPerSec: Math.max(
      0.01,
      params?.nominalSpeedMetersPerSec ??
        CLARION_XD5500_HEAD_PROFILE.nominalSpeedMetersPerSec.value
    ),
    prototypeGapMeters: Math.max(
      1e-7,
      params?.prototypeGapMeters ??
        CLARION_XD5500_HEAD_PROFILE.prototypeEffectiveGapMeters.value
    ),
    eraseToRecGapMeters: Math.max(
      0.001,
      params?.eraseToRecGapMeters ??
        CLARION_XD5500_HEAD_PROFILE.eraseToRecGapMeters.value
    ),
  };
}

const CLARION_CORE_LOSS_ASYMPTOTE_LINEAR = 0.93; // Conservative -0.63 dB HF asymptote (strictly <= 0 dB, monotonic causal phase)

interface FirstOrderIirCoeffs {
  b0: number;
  b1: number;
  a1: number;
}

interface SecondOrderIirCoeffs {
  b0: number;
  b1: number;
  b2: number;
  a1: number;
  a2: number;
}

/**
 * Analytical physical Wallace gap-loss transfer magnitude:
 *   |H_Wallace(f)| = |sin(π g f / v) / (π g f / v)|
 */
export function evaluateClarionXd5500WallaceGapLoss(
  freqHz: number,
  gapMeters: number,
  velocityMetersPerSec: number
): number {
  if (freqHz <= 0 || gapMeters <= 0 || velocityMetersPerSec <= 0) return 1;
  const x = (Math.PI * gapMeters * freqHz) / velocityMetersPerSec;
  if (Math.abs(x) < 1e-6) return 1;
  return Math.abs(Math.sin(x) / x);
}

/**
 * Computes exact bilinear 1st-order pole-zero HF loss coefficients for:
 *   H(s) = (1 + gamma * s / wc) / (1 + s / wc)
 * Guarantees exact 0.00 dB DC gain, zero overshoot, and strictly monotonic causal phase lag.
 */
function fillFirstOrderPoleZeroCoeffs(
  sampleRate: number,
  cornerHz: number,
  gamma: number,
  out: FirstOrderIirCoeffs
): void {
  const safeSr = Math.max(8000, sampleRate);
  const safeFc = Math.max(200, Math.min(safeSr * 0.47, cornerHz));
  const k = Math.tan((Math.PI * safeFc) / safeSr);
  const denom = k + 1;
  out.b0 = (k + gamma) / denom;
  out.b1 = (k - gamma) / denom;
  out.a1 = (k - 1) / denom;
}

/**
 * Computes a causal minimum-phase discrete approximation fitted to the physical Wallace
 * gap-loss curve |sinc(π g f / v)| across the audible passband at v = 0.09525 m/s
 * without adding latency, without artificial brickwall truncation, and without
 * substituting a generic EQ curve.
 */
function fillClarionXd5500WallaceCoeffs(
  sampleRate: number,
  effectiveNullHz: number,
  outBiquad: SecondOrderIirCoeffs,
  outShape: FirstOrderIirCoeffs
): void {
  const safeSr = Math.max(8000, sampleRate);
  const safeFnull = Math.max(400, effectiveNullHz);
  const ratio = safeFnull / safeSr;

  if (ratio < 0.485) {
    const kz = Math.tan((Math.PI * Math.max(250, safeFnull)) / safeSr);
    const kzSq = kz * kz;

    const fA = Math.min(safeSr * 0.14, safeFnull * 0.2);
    const fB = Math.min(safeSr * 0.32, safeFnull * 0.42);
    const uA = Math.tan((Math.PI * fA) / safeSr);
    const uB = Math.tan((Math.PI * fB) / safeSr);
    const xA = uA * uA;
    const xB = uB * uB;
    const sA = evaluateClarionXd5500WallaceGapLoss(fA, 1, safeFnull);
    const sB = evaluateClarionXd5500WallaceGapLoss(fB, 1, safeFnull);
    const numA = 1 - xA / kzSq;
    const numB = 1 - xB / kzSq;
    const dA = (numA * numA) / Math.max(1e-9, sA * sA);
    const dB = (numB * numB) / Math.max(1e-9, sB * sB);
    const slopeA = (dA - 1) / Math.max(1e-12, xA);
    const slopeB = (dB - 1) / Math.max(1e-12, xB);
    const c2 = (slopeB - slopeA) / Math.max(1e-12, xB - xA);
    const c1 = slopeA - c2 * xA;

    let k1: number;
    let q1: number;
    if (c2 > 1e-6 && c1 > -2 * Math.sqrt(c2) + 0.05) {
      const k1Sq = 1 / Math.sqrt(c2);
      k1 = Math.sqrt(k1Sq);
      const invQ1Sq = 2 + c1 * k1Sq;
      q1 = invQ1Sq > 0.25 ? 1 / Math.sqrt(invQ1Sq) : 0.65;
    } else {
      k1 = Math.tan((Math.PI * Math.max(150, safeFnull * 0.65)) / safeSr);
      q1 = 0.66;
    }

    const k1sq = k1 * k1;
    const d1a = 1 + k1 / q1 + k1sq;

    const invKzSq = 1 / kzSq;
    const rawB0 = 1 + invKzSq;
    const rawB1 = 2 - 2 * invKzSq;
    const dcScale = (4 * k1sq) / (rawB0 + rawB1 + rawB0);

    outBiquad.b0 = (rawB0 * dcScale) / d1a;
    outBiquad.b1 = (rawB1 * dcScale) / d1a;
    outBiquad.b2 = outBiquad.b0;
    outBiquad.a1 = (2 * (k1sq - 1)) / d1a;
    outBiquad.a2 = (1 - k1 / q1 + k1sq) / d1a;

    outShape.b0 = 1;
    outShape.b1 = 0;
    outShape.a1 = 0;
    return;
  }

  const fA = Math.min(safeSr * 0.18, safeFnull * 0.25);
  const fB = Math.min(safeSr * 0.41, safeFnull * 0.58);
  const uA = Math.tan((Math.PI * fA) / safeSr);
  const uB = Math.tan((Math.PI * fB) / safeSr);
  const uA2 = uA * uA;
  const uB2 = uB * uB;

  const sA = evaluateClarionXd5500WallaceGapLoss(fA, 1, safeFnull);
  const sB = evaluateClarionXd5500WallaceGapLoss(fB, 1, safeFnull);
  const dA = 1 - sA * sA;
  const dB = 1 - sB * sB;
  const denom = dB * uA2 - dA * uB2;
  const k2 = Math.abs(denom) > 1e-12 ? (uA2 * uB2 * (dA - dB)) / denom : 0;
  const g2 = k2 > 1e-8 ? 1 - (dB * (uB2 + k2)) / uB2 : -1;

  if (k2 > 1e-8 && g2 >= 0) {
    const k = Math.sqrt(k2);
    const gamma = Math.sqrt(g2);
    const pzDenom = k + 1;

    outBiquad.b0 = 1;
    outBiquad.b1 = 0;
    outBiquad.b2 = 0;
    outBiquad.a1 = 0;
    outBiquad.a2 = 0;

    outShape.b0 = (k + gamma) / pzDenom;
    outShape.b1 = (k - gamma) / pzDenom;
    outShape.a1 = (k - 1) / pzDenom;
    return;
  }

  const fC = Math.min(safeSr * 0.42, safeFnull * 0.56);
  const uC = Math.tan((Math.PI * fC) / safeSr);
  const sC = evaluateClarionXd5500WallaceGapLoss(fC, 1, safeFnull);
  const k1 = Math.max(
    0.45,
    uC * Math.pow(Math.max(1e-4, 1 / Math.max(1e-4, sC * sC) - 1), -0.25)
  );
  const k1sq = k1 * k1;
  const q1 = 0.65;
  const d1a = 1 + k1 / q1 + k1sq;

  outBiquad.b0 = k1sq / d1a;
  outBiquad.b1 = (2 * k1sq) / d1a;
  outBiquad.b2 = outBiquad.b0;
  outBiquad.a1 = (2 * (k1sq - 1)) / d1a;
  outBiquad.a2 = (1 - k1 / q1 + k1sq) / d1a;

  outShape.b0 = 1;
  outShape.b1 = 0;
  outShape.a1 = 0;
}

/**
 * Isolated Record Head stage exclusively for **Clarion XD-5500 (1983)** combined
 * 4-track REC/PLAY magnetic head.
 *
 * Architectural role:
 * - Shares `ClarionXd5500PhysicalHeadSpec` (identity, gap geometry, speed = 0.09525 m/s,
 *   partNumber = null PENDING) with `ClarionXd5500PlaybackHeadStage`, modeling one physical
 *   REC/PLAY head operating in record mode.
 * - Strictly isolated from record electronics (Dolby B encoder) and magnetic tape medium
 *   (`MagneticTapeStage`: 70 µs EQ, bias tilt, saturation, hysteresis, noise).
 * - Strictly zero heap allocations, pre-allocated filter state, scalar/block equivalence (< 1e-12).
 */
export class ClarionXd5500RecordHeadStage {
  public readonly physicalHead: ClarionXd5500PhysicalHeadSpec;
  public readonly partNumber: string | null;

  private readonly sampleRate: number;
  private readonly nominalSpeedMetersPerSec: number;
  private readonly prototypeGapMeters: number;
  private readonly nominalCornerHz: number;
  private readonly smoothCoeff: number;
  private readonly coeffScratch: FirstOrderIirCoeffs = { b0: 1, b1: 0, a1: 0 };

  private b0 = 1;
  private b1 = 0;
  private a1 = 0;
  private targetB0 = 1;
  private targetB1 = 0;
  private targetA1 = 0;
  private coeffsSettled = true;
  private z1 = 0;

  private lastSpacingFactor = -1;
  private lastVelocity = -1;
  private lastCornerHz: number;

  constructor(
    sampleRate: number,
    params?: ClarionXd5500HeadStageParams,
    physicalSpec?: ClarionXd5500PhysicalHeadSpec
  ) {
    this.sampleRate = Math.max(8000, sampleRate);
    this.physicalHead = physicalSpec ?? createClarionXd5500PhysicalHeadSpec(params);
    this.partNumber = this.physicalHead.partNumber;
    this.nominalSpeedMetersPerSec = this.physicalHead.nominalSpeedMetersPerSec;
    this.prototypeGapMeters = this.physicalHead.prototypeGapMeters;
    this.nominalCornerHz = Math.max(
      1200,
      params?.recordCoreLossCornerHz ?? CLARION_XD5500_HEAD_PROFILE.recordCoreLossCornerHz.value
    );
    this.lastCornerHz = this.nominalCornerHz;
    this.smoothCoeff = scaleExpAlphaFrom48k(0.015, this.sampleRate);

    this.updateDynamicHeadGeometry(1.0, this.nominalSpeedMetersPerSec, 0, true);
  }

  public updateDynamicHeadGeometry(
    headEngagement: number,
    velocityMetersPerSec: number,
    spacingLossSeverity = 0,
    immediate = false
  ): void {
    const v = Math.max(0.02, Math.abs(velocityMetersPerSec));
    const engagement = Math.max(
      0,
      Math.min(1.25, Number.isFinite(headEngagement) ? headEngagement : 1)
    );
    const spacing = Math.max(
      0,
      Math.min(1, Number.isFinite(spacingLossSeverity) ? spacingLossSeverity : 0)
    );
    const spacingFactor = engagement - 1 + spacing;

    const geometryChanged =
      Math.abs(spacingFactor - this.lastSpacingFactor) >= 0.005 ||
      Math.abs(v - this.lastVelocity) >= 0.002;

    if (!immediate && !geometryChanged) {
      return;
    }

    this.lastSpacingFactor = spacingFactor;
    this.lastVelocity = v;

    const speedScale = Math.max(0.25, Math.min(2.0, v / this.nominalSpeedMetersPerSec));
    const contactPenalty = Math.max(0.08, Math.min(1.0, engagement * (1 - spacing * 0.75)));
    const effectiveCorner = Math.max(
      800,
      Math.min(this.sampleRate * 0.44, this.nominalCornerHz * speedScale * contactPenalty)
    );
    this.lastCornerHz = effectiveCorner;

    fillFirstOrderPoleZeroCoeffs(
      this.sampleRate,
      effectiveCorner,
      CLARION_CORE_LOSS_ASYMPTOTE_LINEAR,
      this.coeffScratch
    );
    this.targetB0 = this.coeffScratch.b0;
    this.targetB1 = this.coeffScratch.b1;
    this.targetA1 = this.coeffScratch.a1;

    if (immediate) {
      this.b0 = this.targetB0;
      this.b1 = this.targetB1;
      this.a1 = this.targetA1;
      this.coeffsSettled = true;
    } else {
      this.coeffsSettled =
        this.b0 === this.targetB0 &&
        this.b1 === this.targetB1 &&
        this.a1 === this.targetA1;
    }
  }

  public getPhysicalHeadSpec(): ClarionXd5500PhysicalHeadSpec {
    return this.physicalHead;
  }

  public getHeadId(): 'clarion-xd5500-combined-rp-head' {
    return this.physicalHead.headId;
  }

  public getPartNumber(): string | null {
    return this.partNumber;
  }

  public getEffectiveRecordCornerHz(): number {
    return this.lastCornerHz;
  }

  public getNominalSpeedMetersPerSec(): number {
    return this.nominalSpeedMetersPerSec;
  }

  public getPrototypeGapMeters(): number {
    return this.prototypeGapMeters;
  }

  public getSampleRate(): number {
    return this.sampleRate;
  }

  public reset(): void {
    this.z1 = 0;
  }

  public processRecordSample(x: number): number {
    if (!this.coeffsSettled) {
      const c = this.smoothCoeff;
      const db0 = this.targetB0 - this.b0;
      const db1 = this.targetB1 - this.b1;
      const da1 = this.targetA1 - this.a1;
      if (Math.abs(db0) < 1e-13 && Math.abs(db1) < 1e-13 && Math.abs(da1) < 1e-13) {
        this.b0 = this.targetB0;
        this.b1 = this.targetB1;
        this.a1 = this.targetA1;
        this.coeffsSettled = true;
      } else {
        this.b0 += db0 * c;
        this.b1 += db1 * c;
        this.a1 += da1 * c;
      }
    }

    const y = this.b0 * x + this.z1;
    this.z1 = this.b1 * x - this.a1 * y;
    return y;
  }

  public processRecordBlock(
    src: Float32Array | Float64Array,
    dst: Float32Array | Float64Array,
    count: number,
    inOffset = 0,
    outOffset = 0
  ): void {
    if (count <= 0) return;
    let i = 0;
    if (!this.coeffsSettled) {
      while (i < count && !this.coeffsSettled) {
        dst[outOffset + i] = this.processRecordSample(src[inOffset + i]);
        i++;
      }
      if (i >= count) return;
    }

    const b0 = this.b0;
    const b1 = this.b1;
    const a1 = this.a1;
    let z1 = this.z1;
    for (; i < count; i++) {
      const x = src[inOffset + i];
      const y = b0 * x + z1;
      z1 = b1 * x - a1 * y;
      dst[outOffset + i] = y;
    }
    this.z1 = z1;
  }

  public processRecordBlockInPlace(
    buffer: Float32Array | Float64Array,
    count: number,
    offset = 0
  ): void {
    this.processRecordBlock(buffer, buffer, count, offset, offset);
  }
}

/**
 * Isolated Playback Head stage exclusively for **Clarion XD-5500 (1983)** combined
 * 4-track REC/PLAY magnetic head.
 *
 * Architectural role:
 * - Shares `ClarionXd5500PhysicalHeadSpec` with `ClarionXd5500RecordHeadStage` as a single
 *   physical combined REC/PLAY head operating in playback mode (2-head transport).
 * - Optional pre-allocated LF contour stage (strictly 0 dB / neutral by default while
 *   `isolatedHeadBump` remains PENDING — configurable once primary measurements exist).
 * - Causal minimum-phase Wallace gap-loss model fitted to |sinc(π g f / v)| using configurable
 *   prototype gap (2.1 µm APPROXIMATION; documented physical gap PENDING) and real tape velocity v,
 *   plus dynamic spacing/contact loss.
 * - Conservative first-order causal HF core/winding loss (independent from record mode stage).
 * - Dynamic azimuth tilt (0 dB nominal; tracks coupler or tape defect azimuth dynamically).
 * - Strictly zero heap allocations, pre-allocated filter states, scalar/block equivalence (< 1e-12).
 * - Never duplicates 70 µs tape EQ (`MagneticTapeStage`) or Dolby B decoding (`DolbyBDecoder`).
 */
export class ClarionXd5500PlaybackHeadStage {
  public readonly physicalHead: ClarionXd5500PhysicalHeadSpec;
  public readonly partNumber: string | null;

  private readonly sampleRate: number;
  private readonly headBumpFilter: BiquadFilter;
  private readonly azimuthTilt: BiquadFilter;
  private readonly headBumpActive: boolean;

  private readonly nominalSpeedMetersPerSec: number;
  private readonly prototypeGapMeters: number;
  private readonly nominalCoreLossCornerHz: number;
  private readonly nominalAzimuthLossDb: number;
  private readonly azimuthSensitivityScale: number;
  private readonly smoothCoeff: number;

  private readonly wallaceBiquadScratch: SecondOrderIirCoeffs = {
    b0: 1,
    b1: 0,
    b2: 0,
    a1: 0,
    a2: 0,
  };
  private readonly wallaceShapeScratch: FirstOrderIirCoeffs = { b0: 1, b1: 0, a1: 0 };
  private readonly coreCoeffScratch: FirstOrderIirCoeffs = { b0: 1, b1: 0, a1: 0 };

  // Pre-allocated Wallace 2nd-order section states
  private wb0 = 1;
  private wb1 = 0;
  private wb2 = 0;
  private wa1 = 0;
  private wa2 = 0;
  private targetWb0 = 1;
  private targetWb1 = 0;
  private targetWb2 = 0;
  private targetWa1 = 0;
  private targetWa2 = 0;
  private wz1 = 0;
  private wz2 = 0;

  // Pre-allocated Wallace 1st-order pole-zero shaping states
  private wsB0 = 1;
  private wsB1 = 0;
  private wsA1 = 0;
  private targetWsB0 = 1;
  private targetWsB1 = 0;
  private targetWsA1 = 0;
  private wsZ1 = 0;

  // Pre-allocated Core loss 1st-order pole-zero states
  private coreB0 = 1;
  private coreB1 = 0;
  private coreA1 = 0;
  private targetCoreB0 = 1;
  private targetCoreB1 = 0;
  private targetCoreA1 = 0;
  private coreZ1 = 0;

  private coeffsSettled = true;

  private lastSpacingFactor = -1;
  private lastVelocity = -1;
  private lastAzimuthLossDb = -1;
  private lastEffectiveGapCutoffHz = 20091;
  private lastEffectiveGapNullHz = 45357;
  private lastCoreCornerHz: number;

  constructor(
    sampleRate: number,
    params?: ClarionXd5500HeadStageParams,
    physicalSpec?: ClarionXd5500PhysicalHeadSpec
  ) {
    this.sampleRate = Math.max(8000, sampleRate);
    this.smoothCoeff = scaleExpAlphaFrom48k(0.015, this.sampleRate);
    this.physicalHead = physicalSpec ?? createClarionXd5500PhysicalHeadSpec(params);
    this.partNumber = this.physicalHead.partNumber;

    this.headBumpFilter = new BiquadFilter(this.sampleRate);
    this.azimuthTilt = new BiquadFilter(this.sampleRate);

    this.nominalSpeedMetersPerSec = this.physicalHead.nominalSpeedMetersPerSec;
    this.prototypeGapMeters = this.physicalHead.prototypeGapMeters;
    this.nominalCoreLossCornerHz = Math.max(
      1200,
      params?.playbackCoreLossCornerHz ?? CLARION_XD5500_HEAD_PROFILE.playbackCoreLossCornerHz.value
    );
    this.lastCoreCornerHz = this.nominalCoreLossCornerHz;
    this.nominalAzimuthLossDb = Math.max(
      0,
      params?.nominalAzimuthLossDb ?? CLARION_XD5500_HEAD_PROFILE.nominalAzimuthLossDb.value
    );
    this.azimuthSensitivityScale = Math.max(
      0.1,
      params?.azimuthSensitivityScale ?? CLARION_XD5500_HEAD_PROFILE.azimuthSensitivityScale.value
    );

    const bumpGain = params?.headBumpGainDb ?? CLARION_XD5500_HEAD_PROFILE.headBumpGainDb.value;
    this.headBumpActive = Math.abs(bumpGain) > 1e-6;

    this.headBumpFilter.setParameters(
      'peaking',
      params?.headBumpFreqHz ?? CLARION_XD5500_HEAD_PROFILE.headBumpFreqHz.value,
      params?.headBumpQ ?? CLARION_XD5500_HEAD_PROFILE.headBumpQ.value,
      bumpGain,
      true
    );
    this.azimuthTilt.setParameters('highshelf', 6500, 0.707, -this.nominalAzimuthLossDb, true);
    this.lastAzimuthLossDb = this.nominalAzimuthLossDb;

    this.updateDynamicHeadGeometry(1.0, this.nominalSpeedMetersPerSec, 0, true, 0);
  }

  public updateDynamicHeadGeometry(
    headEngagement: number,
    velocityMetersPerSec: number,
    spacingLossSeverity = 0,
    immediate = false,
    azimuthLossDb = 0
  ): void {
    const v = Math.max(0.02, Math.abs(velocityMetersPerSec));
    const engagement = Math.max(
      0,
      Math.min(1.25, Number.isFinite(headEngagement) ? headEngagement : 1)
    );
    const spacing = Math.max(
      0,
      Math.min(1, Number.isFinite(spacingLossSeverity) ? spacingLossSeverity : 0)
    );
    const spacingFactor = engagement - 1 + spacing;
    const totalAzimuthLoss =
      this.nominalAzimuthLossDb + Math.abs(azimuthLossDb) * this.azimuthSensitivityScale;

    const geometryChanged =
      Math.abs(spacingFactor - this.lastSpacingFactor) >= 0.005 ||
      Math.abs(v - this.lastVelocity) >= 0.002;
    const azimuthChanged = Math.abs(totalAzimuthLoss - this.lastAzimuthLossDb) >= 0.01;

    if (!immediate && !geometryChanged && !azimuthChanged) {
      return;
    }

    if (immediate || geometryChanged) {
      this.lastSpacingFactor = spacingFactor;
      this.lastVelocity = v;

      const nominalGapNullHz = v / this.prototypeGapMeters;
      const contactPenalty = Math.max(0.04, engagement * (1 - spacing * 0.85));
      const effectiveGapNullHz = Math.max(560, nominalGapNullHz * contactPenalty);
      this.lastEffectiveGapNullHz = effectiveGapNullHz;
      // -3 dB of sinc(π f / f_null) sits at f_{-3dB} = 0.44295 * f_null
      this.lastEffectiveGapCutoffHz = 0.44295 * effectiveGapNullHz;

      fillClarionXd5500WallaceCoeffs(
        this.sampleRate,
        effectiveGapNullHz,
        this.wallaceBiquadScratch,
        this.wallaceShapeScratch
      );

      this.targetWb0 = this.wallaceBiquadScratch.b0;
      this.targetWb1 = this.wallaceBiquadScratch.b1;
      this.targetWb2 = this.wallaceBiquadScratch.b2;
      this.targetWa1 = this.wallaceBiquadScratch.a1;
      this.targetWa2 = this.wallaceBiquadScratch.a2;

      this.targetWsB0 = this.wallaceShapeScratch.b0;
      this.targetWsB1 = this.wallaceShapeScratch.b1;
      this.targetWsA1 = this.wallaceShapeScratch.a1;

      const speedScale = Math.max(0.25, Math.min(2.0, v / this.nominalSpeedMetersPerSec));
      const rawCoreCorner =
        this.nominalCoreLossCornerHz * speedScale * Math.max(0.15, contactPenalty);
      if (rawCoreCorner >= this.sampleRate * 0.495) {
        this.lastCoreCornerHz = rawCoreCorner;
        this.targetCoreB0 = 1;
        this.targetCoreB1 = 0;
        this.targetCoreA1 = 0;
      } else {
        const coreCorner = Math.max(800, Math.min(this.sampleRate * 0.488, rawCoreCorner));
        this.lastCoreCornerHz = coreCorner;

        fillFirstOrderPoleZeroCoeffs(
          this.sampleRate,
          coreCorner,
          CLARION_CORE_LOSS_ASYMPTOTE_LINEAR,
          this.coreCoeffScratch
        );
        this.targetCoreB0 = this.coreCoeffScratch.b0;
        this.targetCoreB1 = this.coreCoeffScratch.b1;
        this.targetCoreA1 = this.coreCoeffScratch.a1;
      }

      if (immediate) {
        this.wb0 = this.targetWb0;
        this.wb1 = this.targetWb1;
        this.wb2 = this.targetWb2;
        this.wa1 = this.targetWa1;
        this.wa2 = this.targetWa2;
        this.wsB0 = this.targetWsB0;
        this.wsB1 = this.targetWsB1;
        this.wsA1 = this.targetWsA1;
        this.coreB0 = this.targetCoreB0;
        this.coreB1 = this.targetCoreB1;
        this.coreA1 = this.targetCoreA1;
        this.coeffsSettled = true;
      } else {
        this.coeffsSettled =
          this.wb0 === this.targetWb0 &&
          this.wb1 === this.targetWb1 &&
          this.wb2 === this.targetWb2 &&
          this.wa1 === this.targetWa1 &&
          this.wa2 === this.targetWa2 &&
          this.wsB0 === this.targetWsB0 &&
          this.wsB1 === this.targetWsB1 &&
          this.wsA1 === this.targetWsA1 &&
          this.coreB0 === this.targetCoreB0 &&
          this.coreB1 === this.targetCoreB1 &&
          this.coreA1 === this.targetCoreA1;
      }
    }

    if (immediate || azimuthChanged) {
      this.lastAzimuthLossDb = totalAzimuthLoss;
      this.azimuthTilt.setParameters('highshelf', 6500, 0.707, -totalAzimuthLoss, immediate);
    }
  }

  public getPhysicalHeadSpec(): ClarionXd5500PhysicalHeadSpec {
    return this.physicalHead;
  }

  public getHeadId(): 'clarion-xd5500-combined-rp-head' {
    return this.physicalHead.headId;
  }

  public getPartNumber(): string | null {
    return this.partNumber;
  }

  public getEffectiveGapCutoffHz(): number {
    return this.lastEffectiveGapCutoffHz;
  }

  public getEffectiveGapNullHz(): number {
    return this.lastEffectiveGapNullHz;
  }

  public getEffectiveCoreLossCornerHz(): number {
    return this.lastCoreCornerHz;
  }

  public getEffectiveAzimuthLossDb(): number {
    return this.lastAzimuthLossDb;
  }

  public getNominalSpeedMetersPerSec(): number {
    return this.nominalSpeedMetersPerSec;
  }

  public getPrototypeGapMeters(): number {
    return this.prototypeGapMeters;
  }

  public getSampleRate(): number {
    return this.sampleRate;
  }

  public reset(): void {
    this.headBumpFilter.resetState();
    this.azimuthTilt.resetState();
    this.wz1 = 0;
    this.wz2 = 0;
    this.wsZ1 = 0;
    this.coreZ1 = 0;
  }

  private stepCoeffSmoothing(): void {
    const c = this.smoothCoeff;
    const dwb0 = this.targetWb0 - this.wb0;
    const dwb1 = this.targetWb1 - this.wb1;
    const dwb2 = this.targetWb2 - this.wb2;
    const dwa1 = this.targetWa1 - this.wa1;
    const dwa2 = this.targetWa2 - this.wa2;
    const dwsb0 = this.targetWsB0 - this.wsB0;
    const dwsb1 = this.targetWsB1 - this.wsB1;
    const dwsa1 = this.targetWsA1 - this.wsA1;
    const dcb0 = this.targetCoreB0 - this.coreB0;
    const dcb1 = this.targetCoreB1 - this.coreB1;
    const dca1 = this.targetCoreA1 - this.coreA1;

    if (
      Math.abs(dwb0) < 1e-13 &&
      Math.abs(dwb1) < 1e-13 &&
      Math.abs(dwb2) < 1e-13 &&
      Math.abs(dwa1) < 1e-13 &&
      Math.abs(dwa2) < 1e-13 &&
      Math.abs(dwsb0) < 1e-13 &&
      Math.abs(dwsb1) < 1e-13 &&
      Math.abs(dwsa1) < 1e-13 &&
      Math.abs(dcb0) < 1e-13 &&
      Math.abs(dcb1) < 1e-13 &&
      Math.abs(dca1) < 1e-13
    ) {
      this.wb0 = this.targetWb0;
      this.wb1 = this.targetWb1;
      this.wb2 = this.targetWb2;
      this.wa1 = this.targetWa1;
      this.wa2 = this.targetWa2;
      this.wsB0 = this.targetWsB0;
      this.wsB1 = this.targetWsB1;
      this.wsA1 = this.targetWsA1;
      this.coreB0 = this.targetCoreB0;
      this.coreB1 = this.targetCoreB1;
      this.coreA1 = this.targetCoreA1;
      this.coeffsSettled = true;
    } else {
      this.wb0 += dwb0 * c;
      this.wb1 += dwb1 * c;
      this.wb2 += dwb2 * c;
      this.wa1 += dwa1 * c;
      this.wa2 += dwa2 * c;
      this.wsB0 += dwsb0 * c;
      this.wsB1 += dwsb1 * c;
      this.wsA1 += dwsa1 * c;
      this.coreB0 += dcb0 * c;
      this.coreB1 += dcb1 * c;
      this.coreA1 += dca1 * c;
    }
  }

  public processPlaybackSample(x: number): number {
    if (!this.coeffsSettled) {
      this.stepCoeffSmoothing();
    }

    const bumped = this.headBumpActive ? this.headBumpFilter.processSample(x) : x;

    const w2Out = this.wb0 * bumped + this.wz1;
    this.wz1 = this.wb1 * bumped - this.wa1 * w2Out + this.wz2;
    this.wz2 = this.wb2 * bumped - this.wa2 * w2Out;

    const wShapeOut = this.wsB0 * w2Out + this.wsZ1;
    this.wsZ1 = this.wsB1 * w2Out - this.wsA1 * wShapeOut;

    const coreOut = this.coreB0 * wShapeOut + this.coreZ1;
    this.coreZ1 = this.coreB1 * wShapeOut - this.coreA1 * coreOut;

    return this.azimuthTilt.processSample(coreOut);
  }

  public processPlaybackBlock(
    buffer: Float32Array | Float64Array,
    count: number,
    offset = 0
  ): void {
    if (count <= 0) return;

    if (this.headBumpActive) {
      this.headBumpFilter.processBlockInPlace(buffer, count, offset);
    }

    const end = offset + count;
    let i = offset;
    if (!this.coeffsSettled) {
      while (i < end && !this.coeffsSettled) {
        this.stepCoeffSmoothing();
        const bumped = buffer[i];

        const w2Out = this.wb0 * bumped + this.wz1;
        this.wz1 = this.wb1 * bumped - this.wa1 * w2Out + this.wz2;
        this.wz2 = this.wb2 * bumped - this.wa2 * w2Out;

        const wShapeOut = this.wsB0 * w2Out + this.wsZ1;
        this.wsZ1 = this.wsB1 * w2Out - this.wsA1 * wShapeOut;

        const coreOut = this.coreB0 * wShapeOut + this.coreZ1;
        this.coreZ1 = this.coreB1 * wShapeOut - this.coreA1 * coreOut;

        buffer[i] = coreOut;
        i++;
      }
    }

    if (i < end) {
      const wb0 = this.wb0;
      const wb1 = this.wb1;
      const wb2 = this.wb2;
      const wa1 = this.wa1;
      const wa2 = this.wa2;
      let wz1 = this.wz1;
      let wz2 = this.wz2;

      const wsB0 = this.wsB0;
      const wsB1 = this.wsB1;
      const wsA1 = this.wsA1;
      let wsZ1 = this.wsZ1;

      const cb0 = this.coreB0;
      const cb1 = this.coreB1;
      const ca1 = this.coreA1;
      let cz1 = this.coreZ1;

      for (; i < end; i++) {
        const bumped = buffer[i];

        const w2Out = wb0 * bumped + wz1;
        wz1 = wb1 * bumped - wa1 * w2Out + wz2;
        wz2 = wb2 * bumped - wa2 * w2Out;

        const wShapeOut = wsB0 * w2Out + wsZ1;
        wsZ1 = wsB1 * w2Out - wsA1 * wShapeOut;

        const coreOut = cb0 * wShapeOut + cz1;
        cz1 = cb1 * wShapeOut - ca1 * coreOut;

        buffer[i] = coreOut;
      }

      this.wz1 = wz1;
      this.wz2 = wz2;
      this.wsZ1 = wsZ1;
      this.coreZ1 = cz1;
    }

    this.azimuthTilt.processBlockInPlace(buffer, count, offset);
  }
}
