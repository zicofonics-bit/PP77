import { scaleExpAlphaFrom48k } from '../../audio/AudioStandard';
import { CalibratedParam, param } from '../../machines/Machine';
import { BiquadFilter } from '../filters/BiquadFilter';

/**
 * Calibrated physical and electroacoustic profile for the CUTEC MR402 (1983)
 * combined 4-track Record/Playback Permalloy head and independent Ferrite erase head.
 *
 * Strictly separates:
 * - VERIFIED historical facts from 1983–1984 documentation (Ian Gilby, E&MM June 1983; Mike Beecher, OTT June 1984)
 * - PENDING unmeasured physical/electrical dimensions (never fabricated, stored as null)
 * - APPROXIMATION operational DSP parameters clearly identified as modeling estimates
 *
 * Architectural isolation (never duplicated inside the head model):
 * 1. Electrical-to-magnetic record transfer -> CutecMr402RecordHeadStage
 * 2. Magnetic-to-electrical playback recovery -> CutecMr402PlaybackHeadStage
 * 3. Head-intrinsic losses (Wallace gap + spacing + core/eddy loss + dynamic azimuth) -> CutecMr402HeadStage
 * 4. Tape saturation, hysteresis, bias tilt, MOL/SOL, and magnetic noise -> MagneticTapeStage
 * 5. 70 µs Type II tape EQ -> MagneticTapeStage (no channel EQ or tone controls on MR402)
 * 6. Noise reduction -> None (deliberately absent: no Dolby B/C, no dbx)
 * 7. Bounce HF compensation (SEND -> RECORD) -> CutecMr402System / AudioEngine (NOT part of the head)
 */
export interface CutecMr402HeadProfile {
  readonly manufacturer: CalibratedParam<string>;
  readonly model: CalibratedParam<string>;
  readonly releaseYear: CalibratedParam<number>;
  readonly headArchitecture: CalibratedParam<string>;
  readonly recPlayCoreMaterial: CalibratedParam<string>;
  readonly eraseHeadMaterial: CalibratedParam<string>;
  readonly tapeFormat: CalibratedParam<string>;
  readonly nominalSpeedIps: CalibratedParam<number>;
  readonly nominalSpeedMetersPerSec: CalibratedParam<number>;
  readonly recommendedTapeBiasType: CalibratedParam<string>;
  readonly tapeEqMicroseconds: CalibratedParam<number>;
  readonly noiseReductionArchitecture: CalibratedParam<string>;
  readonly trackCapabilities: CalibratedParam<string>;
  readonly publishedSystemFrequencyResponseMaxHz: CalibratedParam<number>;
  readonly publishedSystemSnrDb: CalibratedParam<number>;

  // Undocumented physical/electrical specs — NEVER fabricated as confirmed measurements
  readonly partNumber: CalibratedParam<string | null>;
  readonly documentedGapLengthMeters: CalibratedParam<number | null>;
  readonly coilInductanceHenries: CalibratedParam<number | null>;
  readonly dcResistanceOhms: CalibratedParam<number | null>;
  readonly parasiticCapacitanceFarads: CalibratedParam<number | null>;
  readonly parasiticSelfResonanceHz: CalibratedParam<number | null>;
  readonly corePermeabilityAndComposition: CalibratedParam<string | null>;
  readonly eraseHeadGeometry: CalibratedParam<string | null>;
  readonly biasOscillatorFrequencyHz: CalibratedParam<number | null>;
  readonly isolatedHeadLossCurve: CalibratedParam<string | null>;
  readonly isolatedHeadBump: CalibratedParam<string | null>;
  readonly isolatedPhaseCurve: CalibratedParam<string | null>;

  // Explicitly labeled DSP modeling approximations (isolated from MagneticTapeStage, 70 µs EQ, and bounce comp)
  readonly prototypeEffectiveGapMeters: CalibratedParam<number>;
  readonly recordCoreLossCornerHz: CalibratedParam<number>;
  readonly playbackCoreLossCornerHz: CalibratedParam<number>;
  readonly headBumpFreqHz: CalibratedParam<number>;
  readonly headBumpGainDb: CalibratedParam<number>;
  readonly headBumpQ: CalibratedParam<number>;
  readonly nominalAzimuthLossDb: CalibratedParam<number>;
  readonly azimuthSensitivityScale: CalibratedParam<number>;
  readonly crosstalkAttenuationDb: CalibratedParam<number>;
  readonly eraseToRecGapMeters: CalibratedParam<number>;
}

export const CUTEC_MR402_HEAD_PROFILE: CutecMr402HeadProfile = {
  manufacturer: param('CUTEC', 'VERIFIED', 'Fabricante documentado: CUTEC (CUTEC MR402, 1983)'),
  model: param('MR402', 'VERIFIED', 'Modelo documentado: CUTEC MR402 (grabador cassette 4 pistas, 1983)'),
  releaseYear: param(1983, 'VERIFIED', 'Año de lanzamiento documentado del CUTEC MR402: 1983'),
  headArchitecture: param(
    '2-head transport (4-track Ferrite erase head + 4-track Permalloy combined REC/PLAY head)',
    'VERIFIED',
    'Ian Gilby, E&MM junio 1983: diseño de 2 cabezales con cabezal combinado de grabación/reproducción y cabezal de borrado independiente'
  ),
  recPlayCoreMaterial: param(
    'Permalloy',
    'VERIFIED',
    'Material documentado del cabezal combinado REC/PLAY del CUTEC MR402: Permalloy'
  ),
  eraseHeadMaterial: param(
    'Ferrite',
    'VERIFIED',
    'Cabezal de borrado independiente de ferrita para 4 pistas'
  ),
  tapeFormat: param(
    'Compact Cassette 4-track single-direction (3.81 mm)',
    'VERIFIED',
    'Formato Compact Cassette de 4 pistas unidireccionales'
  ),
  nominalSpeedIps: param(
    3.75,
    'VERIFIED',
    'Ian Gilby, E&MM junio 1983, pp. 74–76: velocidad nominal fija de 3¾ ips'
  ),
  nominalSpeedMetersPerSec: param(
    0.09525,
    'VERIFIED',
    'Velocidad física exacta a 3¾ ips: 0,09525 m/s'
  ),
  recommendedTapeBiasType: param(
    'High Bias (Type II / CrO₂) — TDK SA documented compatible',
    'VERIFIED',
    'E&MM junio 1983, p. 74: cinta de alta polarización (Type II), con TDK SA documentada como compatible'
  ),
  tapeEqMicroseconds: param(
    70,
    'VERIFIED',
    'Constante estándar de cinta Type II de 70 µs (implementada en MagneticTapeStage, no duplicada en el cabezal)'
  ),
  noiseReductionArchitecture: param(
    'None (no Dolby B/C, no dbx)',
    'VERIFIED',
    'E&MM junio 1983, pp. 74–76: el CUTEC MR402 no incorpora Dolby ni dbx'
  ),
  trackCapabilities: param(
    'Simultaneous 4-track recording, individual track playback, overdubbing, and SEND->RECORD bouncing',
    'VERIFIED',
    'Grabación simultánea en las 4 pistas, reproducción individual por pista, overdubbing y bouncing'
  ),
  publishedSystemFrequencyResponseMaxHz: param(
    14000,
    'VERIFIED',
    'Ian Gilby, E&MM junio 1983, p. 76: respuesta publicada del sistema completo hasta 14 kHz (referencia de equipo completo, no medición aislada del cabezal)'
  ),
  publishedSystemSnrDb: param(
    54,
    'VERIFIED',
    'Ian Gilby, E&MM junio 1983, p. 76: relación señal/ruido publicada del equipo completo de 54 dB sin NR (referencia global, no medición aislada del cabezal)'
  ),

  // PENDING undocumented parameters
  partNumber: param<string | null>(
    null,
    'PENDING',
    'Número de parte OEM específico del cabezal combinado CUTEC MR402 desconocido; no se inventa'
  ),
  documentedGapLengthMeters: param<number | null>(
    null,
    'PENDING',
    'Ancho físico del entrehierro (gap) no publicado en E&MM, One Two Testing ni Mix (1983–1984)'
  ),
  coilInductanceHenries: param<number | null>(
    null,
    'PENDING',
    'Inductancia real del bobinado del cabezal R/P pendiente de esquemático o medición LCR'
  ),
  dcResistanceOhms: param<number | null>(
    null,
    'PENDING',
    'Resistencia DC del bobinado pendiente de medición'
  ),
  parasiticCapacitanceFarads: param<number | null>(
    null,
    'PENDING',
    'Capacitancia parásita del conjunto bobinado/cableado pendiente de medición'
  ),
  parasiticSelfResonanceHz: param<number | null>(
    null,
    'PENDING',
    'Autorresonancia L-C parásita del cabezal pendiente de medición; no se introduce pico artificial'
  ),
  corePermeabilityAndComposition: param<string | null>(
    null,
    'PENDING',
    'Permeabilidad y laminación exacta del núcleo Permalloy del MR402 pendientes de documentación técnica'
  ),
  eraseHeadGeometry: param<string | null>(
    null,
    'PENDING',
    'Geometría interna exacta del cabezal de borrado pendiente de plano o despiece'
  ),
  biasOscillatorFrequencyHz: param<number | null>(
    null,
    'PENDING',
    'Frecuencia exacta del oscilador de borrado/bias pendiente de esquemático'
  ),
  isolatedHeadLossCurve: param<string | null>(
    null,
    'PENDING',
    'Curva de pérdidas aislada del cabezal pendiente de medición directa (la cifra de 14 kHz corresponde al sistema completo)'
  ),
  isolatedHeadBump: param<string | null>(
    null,
    'PENDING',
    'Contorno de baja frecuencia atribuible exclusivamente al cabezal pendiente de medición aislada'
  ),
  isolatedPhaseCurve: param<string | null>(
    null,
    'PENDING',
    'Curva de fase aislada del cabezal pendiente de medición instrumental directa'
  ),

  // APPROXIMATION operational DSP model parameters
  prototypeEffectiveGapMeters: param(
    0.0000018,
    'APPROXIMATION',
    'Entrehierro efectivo configurable de 1,8 µm (f_null Wallace ≈ 52,92 kHz, −3 dB ≈ 23,44 kHz, caída suave ~−0,91 dB @ 14 kHz a 0,09525 m/s sin corte artificial en 14 kHz; ancho real PENDING)'
  ),
  recordCoreLossCornerHz: param(
    18000,
    'APPROXIMATION',
    'Esquina causal conservadora de primer orden por pérdidas HF de núcleo/corrientes parásitas en grabación (~−0,14 dB @ 10 kHz, 0 dB @ DC/1 kHz; aproximación hasta medir inductancia real)'
  ),
  playbackCoreLossCornerHz: param(
    21500,
    'APPROXIMATION',
    'Esquina causal conservadora de primer orden por pérdidas HF de núcleo en reproducción (~−0,10 dB @ 10 kHz, fase causal monótona; aproximación de modelado)'
  ),
  headBumpFreqHz: param(
    52,
    'APPROXIMATION',
    'Frecuencia estructural configurable del contorno LF aproximado del cabezal combinado'
  ),
  headBumpGainDb: param(
    0,
    'APPROXIMATION',
    'Realce nominal neutro (0 dB) por defecto: no se impone resonancia artificial mientras isolatedHeadBump permanezca PENDING (configurable por parámetro)'
  ),
  headBumpQ: param(
    1.0,
    'APPROXIMATION',
    'Factor Q estructural neutro para etapa opcional de contorno LF (inactivo en 0 dB por defecto)'
  ),
  nominalAzimuthLossDb: param(
    0,
    'APPROXIMATION',
    'Alineación nominal neutra de azimut (0 dB base; modulable dinámicamente por acoplador o defectos de cinta)'
  ),
  azimuthSensitivityScale: param(
    1.0,
    'APPROXIMATION',
    'Escala de sensibilidad frente a deriva dinámica de azimut a 0,09525 m/s'
  ),
  crosstalkAttenuationDb: param(
    44,
    'APPROXIMATION',
    'Aislamiento aproximado entre pistas adyacentes (~−44 dB @ 1 kHz; coherente con bloque Permalloy 4-ch y CutecMr402Config)'
  ),
  eraseToRecGapMeters: param(
    0.012,
    'APPROXIMATION',
    'Separación mecánica aproximada entre el cabezal independiente de borrado y el cabezal combinado R/P Permalloy'
  ),
};

export interface CutecMr402HeadStageParams {
  readonly nominalSpeedMetersPerSec?: number;
  readonly prototypeGapMeters?: number | null;
  readonly headBumpFreqHz?: number;
  readonly headBumpGainDb?: number;
  readonly headBumpQ?: number;
  readonly nominalAzimuthLossDb?: number;
  readonly azimuthSensitivityScale?: number;
  readonly recordCoreLossCornerHz?: number;
  readonly playbackCoreLossCornerHz?: number;
}

const CUTEC_CORE_LOSS_ASYMPTOTE_LINEAR = 0.93; // Conservative -0.63 dB HF asymptote (strictly <= 0 dB, monotonic causal phase)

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
export function evaluateCutecMr402WallaceGapLoss(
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
 * without adding latency, without artificial 14 kHz brickwall truncation, and without
 * substituting a generic Butterworth response.
 */
function fillCutecMr402WallaceCoeffs(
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

    const fA = Math.min(safeSr * 0.14, safeFnull * 0.20);
    const fB = Math.min(safeSr * 0.32, safeFnull * 0.42);
    const uA = Math.tan((Math.PI * fA) / safeSr);
    const uB = Math.tan((Math.PI * fB) / safeSr);
    const xA = uA * uA;
    const xB = uB * uB;
    const sA = evaluateCutecMr402WallaceGapLoss(fA, 1, safeFnull);
    const sB = evaluateCutecMr402WallaceGapLoss(fB, 1, safeFnull);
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

  const sA = evaluateCutecMr402WallaceGapLoss(fA, 1, safeFnull);
  const sB = evaluateCutecMr402WallaceGapLoss(fB, 1, safeFnull);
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
  const sC = evaluateCutecMr402WallaceGapLoss(fC, 1, safeFnull);
  const k1 = Math.max(0.45, uC * Math.pow(Math.max(1e-4, 1 / Math.max(1e-4, sC * sC) - 1), -0.25));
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
 * Isolated Record Head stage exclusively for CUTEC MR402 (1983) combined 4-track Permalloy R/P head.
 *
 * Responsibilities (electrical-to-magnetic transfer into SparseTapeMedium):
 * - Shares physical geometry & nominal speed (0.09525 m/s, configurable prototypeGapMeters)
 *   with CutecMr402PlaybackHeadStage because both operate on the same combined R/P Permalloy head.
 * - Unity 0 dB pass-through at DC and ~1 kHz / 0 VU.
 * - Causal first-order HF core/eddy-current transfer loss scaled by real tape velocity & head contact.
 * - Independent from playback Wallace gap / azimuth / LF head-bump recovery losses.
 * - Strictly zero heap allocations, pre-allocated filter states, scalar/block equivalence (< 1e-12).
 * - Does NOT duplicate MagneticTapeStage (Type II 70 µs EQ, saturation, hysteresis, bias, noise, MOL/SOL)
 *   or bounce HF compensation (which remains in CutecMr402System / AudioEngine).
 */
export class CutecMr402RecordHeadStage {
  public readonly partNumber: string | null = CUTEC_MR402_HEAD_PROFILE.partNumber.value;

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

  constructor(sampleRate: number, params?: CutecMr402HeadStageParams) {
    this.sampleRate = Math.max(8000, sampleRate);
    this.nominalSpeedMetersPerSec = Math.max(
      0.01,
      params?.nominalSpeedMetersPerSec ?? CUTEC_MR402_HEAD_PROFILE.nominalSpeedMetersPerSec.value
    );
    this.prototypeGapMeters = Math.max(
      1e-7,
      params?.prototypeGapMeters ?? CUTEC_MR402_HEAD_PROFILE.prototypeEffectiveGapMeters.value
    );
    this.nominalCornerHz = Math.max(
      1200,
      params?.recordCoreLossCornerHz ?? CUTEC_MR402_HEAD_PROFILE.recordCoreLossCornerHz.value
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
    const engagement = Math.max(0, Math.min(1.25, Number.isFinite(headEngagement) ? headEngagement : 1));
    const spacing = Math.max(0, Math.min(1, Number.isFinite(spacingLossSeverity) ? spacingLossSeverity : 0));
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
      CUTEC_CORE_LOSS_ASYMPTOTE_LINEAR,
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

  public processRecordBlockInPlace(buffer: Float32Array | Float64Array, count: number, offset = 0): void {
    this.processRecordBlock(buffer, buffer, count, offset, offset);
  }
}

/**
 * Isolated Playback Head stage exclusively for CUTEC MR402 (1983) combined 4-track Permalloy R/P head.
 *
 * Responsibilities (magnetic-to-electrical recovery from SparseTapeMedium):
 * - Shares physical geometry & nominal speed (0.09525 m/s, configurable prototypeGapMeters)
 *   with CutecMr402RecordHeadStage as a combined R/P head.
 * - Optional pre-allocated LF contour stage (strictly 0 dB / neutral by default while
 *   isolatedHeadBump remains PENDING — no artificial resonance imposed).
 * - Causal minimum-phase Wallace gap-loss model fitted to |sinc(π g f / v)| using configurable
 *   prototype gap (1.8 µm APPROXIMATION; documented gap PENDING) and real tape velocity v,
 *   plus dynamic spacing/contact loss.
 * - Conservative first-order causal HF core/winding loss (independent from record stage; PENDING inductance).
 * - Dynamic azimuth tilt (0 dB nominal, tracking coupler/tape defect azimuth).
 * - Strictly zero heap allocations, pre-allocated filter states, scalar/block equivalence (< 1e-12).
 * - Does NOT include 70 µs EQ (MagneticTapeStage), Dolby/dbx (absent on MR402), or bounce HF comp.
 */
export class CutecMr402PlaybackHeadStage {
  public readonly partNumber: string | null = CUTEC_MR402_HEAD_PROFILE.partNumber.value;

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

  private readonly wallaceBiquadScratch: SecondOrderIirCoeffs = { b0: 1, b1: 0, b2: 0, a1: 0, a2: 0 };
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
  private lastEffectiveGapCutoffHz = 23440;
  private lastEffectiveGapNullHz = 52917;
  private lastCoreCornerHz: number;

  constructor(sampleRate: number, params?: CutecMr402HeadStageParams) {
    this.sampleRate = Math.max(8000, sampleRate);
    this.smoothCoeff = scaleExpAlphaFrom48k(0.015, this.sampleRate);

    this.headBumpFilter = new BiquadFilter(this.sampleRate);
    this.azimuthTilt = new BiquadFilter(this.sampleRate);

    this.nominalSpeedMetersPerSec = Math.max(
      0.01,
      params?.nominalSpeedMetersPerSec ?? CUTEC_MR402_HEAD_PROFILE.nominalSpeedMetersPerSec.value
    );
    this.prototypeGapMeters = Math.max(
      1e-7,
      params?.prototypeGapMeters ?? CUTEC_MR402_HEAD_PROFILE.prototypeEffectiveGapMeters.value
    );
    this.nominalCoreLossCornerHz = Math.max(
      1200,
      params?.playbackCoreLossCornerHz ?? CUTEC_MR402_HEAD_PROFILE.playbackCoreLossCornerHz.value
    );
    this.lastCoreCornerHz = this.nominalCoreLossCornerHz;
    this.nominalAzimuthLossDb = Math.max(
      0,
      params?.nominalAzimuthLossDb ?? CUTEC_MR402_HEAD_PROFILE.nominalAzimuthLossDb.value
    );
    this.azimuthSensitivityScale = Math.max(
      0.1,
      params?.azimuthSensitivityScale ?? CUTEC_MR402_HEAD_PROFILE.azimuthSensitivityScale.value
    );

    const bumpGain = params?.headBumpGainDb ?? CUTEC_MR402_HEAD_PROFILE.headBumpGainDb.value;
    this.headBumpActive = Math.abs(bumpGain) > 1e-6;

    this.headBumpFilter.setParameters(
      'peaking',
      params?.headBumpFreqHz ?? CUTEC_MR402_HEAD_PROFILE.headBumpFreqHz.value,
      params?.headBumpQ ?? CUTEC_MR402_HEAD_PROFILE.headBumpQ.value,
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
    const engagement = Math.max(0, Math.min(1.25, Number.isFinite(headEngagement) ? headEngagement : 1));
    const spacing = Math.max(0, Math.min(1, Number.isFinite(spacingLossSeverity) ? spacingLossSeverity : 0));
    const spacingFactor = engagement - 1 + spacing;
    const totalAzimuthLoss = this.nominalAzimuthLossDb + Math.abs(azimuthLossDb) * this.azimuthSensitivityScale;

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

      fillCutecMr402WallaceCoeffs(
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
      const rawCoreCorner = this.nominalCoreLossCornerHz * speedScale * Math.max(0.15, contactPenalty);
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
          CUTEC_CORE_LOSS_ASYMPTOTE_LINEAR,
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

  public processPlaybackBlock(buffer: Float32Array | Float64Array, count: number, offset = 0): void {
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
