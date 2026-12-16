import { SparseTapeMedium } from '../../cassette/Cassette';
import {
  computeHeadTrackCoupling,
  DEFAULT_EXPERIMENTAL_LAB_CONFIG,
  EXPERIMENTAL_TAPE_INVERSION_ENABLED,
  ExperimentalLabConfig,
  hasIncompatibleBidirectionalOrientation,
  HeadTrackCouplingRow,
  sanitizeExperimentalLabConfig,
} from '../../cassette/TapeCompatibility';
import {
  CassetteFormatId,
  getMachineHeadGeometry,
  getPhysicalTapeGeometry,
} from '../../cassette/CassetteFormat';
import type { PortastudioHardwareConfig } from '../../machines/MachineHardwareConfig';
import type { CassetteState } from '../../cassette/Cassette';

const MAX_MACHINE_HEAD_TRACKS = 16;
const MAX_CONTRIBS_PER_HEAD = 4;

/**
 * @experimental @pending
 * Reusable reverse-track sample-position calculation for future tape-inversion support.
 * Disconnected from active DSP while `EXPERIMENTAL_TAPE_INVERSION_ENABLED === false`
 * so reverse playback or reverse recording paths cannot be activated accidentally.
 *
 * Dependencies:
 * - `EXPERIMENTAL_TAPE_INVERSION_ENABLED` & `HeadTrackCouplingContribution.reversed` (`src/cassette/TapeCompatibility.ts`)
 * - `PhysicalTrackGeometry.direction` (`src/cassette/CassetteFormat.ts`)
 * - `PhysicalTapeHeadCoupler.contribReversed`
 */
export function resolveExperimentalTrackReadMeters(
  positionMeters: number,
  totalLengthMeters: number,
  isReversedContribution: boolean
): number {
  if (!EXPERIMENTAL_TAPE_INVERSION_ENABLED || !isReversedContribution) {
    return Math.max(0, positionMeters);
  }
  return Math.max(0, totalLengthMeters - positionMeters);
}

export interface PhysicalHeadCouplerSnapshot {
  readonly active: boolean;
  readonly sampleRate: number;
  readonly totalLengthMeters: number;
  readonly tapeRecordedSpeedMps: number;
  readonly hostNominalSpeedMps: number;
  readonly effectiveReadSpeedMps: number;
  readonly playbackRateMultiplier: number;
  readonly azimuthLossDb: Float64Array;
  readonly spacingLossSeverity: Float64Array;
  readonly eqMismatchTiltDb: number;
  readonly eqCoeffAlpha: number;
  readonly isPhysicalMediumCompatible: boolean;
  readonly labEnabled: boolean;
  readonly rows: readonly HeadTrackCouplingRow[];
}

/**
 * Zero-allocation physical head-to-tape coupling engine shared across TapeCoreKernel
 * and dedicated machine DSP units (Yamaha MT44, Clarion XD-5500, Fostex X-15).
 *
 * Translates:
 * - Physical tape track positions vs machine head geometry (Case A / B / C)
 * - Authentic speed discrepancy (host capstan speed vs tape recorded speed, no resampling)
 * - Reverse track orientation (e.g. bidirectional stereo Side B on tracks 3-4)
 * - Azimuth HF loss & spacing loss
 * - EQ time-constant mismatch (70 µs vs 120 µs)
 * - Opt-in Experimental Compatibility Lab overrides (offset mm, width mm, spillover, speed, trim)
 */
export class PhysicalTapeHeadCoupler {
  private sampleRate: number;
  private active = false;
  private isPhysicalMediumCompatible = true;
  private hasBidirectionalOrientationMismatch = false;
  private totalLengthMeters = 85.725;
  private tapeRecordedSpeedMps = 0.09525;
  private hostNominalSpeedMps = 0.09525;
  private effectiveReadSpeedMps = 0.09525;
  private playbackRateMultiplier = 1.0;

  private readonly contribCount = new Uint8Array(MAX_MACHINE_HEAD_TRACKS);
  private readonly contribSourceTrack = new Int16Array(
    MAX_MACHINE_HEAD_TRACKS * MAX_CONTRIBS_PER_HEAD
  );
  private readonly contribGain = new Float64Array(
    MAX_MACHINE_HEAD_TRACKS * MAX_CONTRIBS_PER_HEAD
  );
  /** @experimental @pending Disconnected while `EXPERIMENTAL_TAPE_INVERSION_ENABLED === false` (always 0). */
  private readonly contribReversed = new Uint8Array(
    MAX_MACHINE_HEAD_TRACKS * MAX_CONTRIBS_PER_HEAD
  );

  public readonly azimuthLossDb = new Float64Array(MAX_MACHINE_HEAD_TRACKS);
  public readonly spacingLossSeverity = new Float64Array(MAX_MACHINE_HEAD_TRACKS);

  // Simple 1st-order shelf filter state per head track for 70µs <-> 120µs EQ discrepancy
  private eqShelfGainDb = 0;
  private eqAlpha = 0;
  private eqFeedbackGain = 0;
  private readonly eqLpState = new Float64Array(MAX_MACHINE_HEAD_TRACKS);
  private calibrationGain = 1.0;

  private labConfig: ExperimentalLabConfig = DEFAULT_EXPERIMENTAL_LAB_CONFIG;
  private cachedRows: HeadTrackCouplingRow[] = [];

  constructor(sampleRate: number) {
    this.sampleRate = Math.max(8000, sampleRate);
    this.resetDefaults();
  }

  public setSampleRate(sampleRate: number): void {
    const clamped = Math.max(8000, sampleRate);
    if (Math.abs(clamped - this.sampleRate) < 0.5) return;
    this.sampleRate = clamped;
    const fc = 2200;
    const omega = (2 * Math.PI * fc) / this.sampleRate;
    this.eqAlpha = Math.max(0.01, Math.min(0.95, omega / (1 + omega)));
    this.resetFilterStates();
  }

  public resetDefaults(): void {
    this.active = false;
    this.isPhysicalMediumCompatible = true;
    this.hasBidirectionalOrientationMismatch = false;
    this.contribCount.fill(1);
    this.contribSourceTrack.fill(-1);
    this.contribGain.fill(0);
    this.contribReversed.fill(0);
    this.azimuthLossDb.fill(0);
    this.spacingLossSeverity.fill(0);
    this.eqShelfGainDb = 0;
    this.eqFeedbackGain = 0;
    this.calibrationGain = 1.0;
    this.eqLpState.fill(0);
    for (let t = 0; t < MAX_MACHINE_HEAD_TRACKS; t++) {
      const base = t * MAX_CONTRIBS_PER_HEAD;
      this.contribSourceTrack[base] = t;
      this.contribGain[base] = 1.0;
      this.contribReversed[base] = 0;
    }
  }

  public resetFilterStates(): void {
    this.eqLpState.fill(0);
  }

  public configure(params: {
    cassette: CassetteState;
    hardwareConfig: PortastudioHardwareConfig;
    activeMachineSpeedMps?: number;
    experimentalLab?: Partial<ExperimentalLabConfig> | null;
  }): void {
    const { cassette, hardwareConfig } = params;
    const lab = sanitizeExperimentalLabConfig(params.experimentalLab);
    this.labConfig = lab;

    const tapeGeom = getPhysicalTapeGeometry(cassette.format as CassetteFormatId);
    const machineGeom = getMachineHeadGeometry(hardwareConfig);

    const hostSpeed =
      params.activeMachineSpeedMps ?? hardwareConfig.tapeSpeed.nominalSpeedMetersPerSec;
    const recordedSpeed =
      cassette.recordedSpeedMetersPerSec ?? tapeGeom.nominalSpeedCmPerSec / 100;

    this.totalLengthMeters = Math.max(0.5, cassette.totalLengthMeters);
    this.hostNominalSpeedMps = Math.max(1e-6, hostSpeed);
    this.tapeRecordedSpeedMps = Math.max(1e-6, recordedSpeed);

    const physicalRate = this.hostNominalSpeedMps / this.tapeRecordedSpeedMps;
    this.playbackRateMultiplier =
      lab.enabled && lab.speedOverrideRatio > 0 ? lab.speedOverrideRatio : physicalRate;
    // Converting transport positionMeters -> stored tape sample index uses:
    // exactSample = (posMeters / effectiveReadSpeedMps) * sampleRate
    // Because transport advances posMeters at activeHostSpeed per second,
    // sample rate of advancement = activeHostSpeed / effectiveReadSpeedMps.
    this.effectiveReadSpeedMps =
      lab.enabled && lab.speedOverrideRatio > 0
        ? this.hostNominalSpeedMps / Math.max(0.1, lab.speedOverrideRatio)
        : this.tapeRecordedSpeedMps;

    const bidirectionalMismatch = hasIncompatibleBidirectionalOrientation(
      tapeGeom,
      machineGeom
    );
    const sameMediumFamily =
      tapeGeom.mediumFamily === machineGeom.mediumFamily &&
      Math.abs(tapeGeom.tapeWidthMm - machineGeom.tapeWidthMm) < 0.05 &&
      !bidirectionalMismatch;
    this.isPhysicalMediumCompatible = sameMediumFamily;
    this.hasBidirectionalOrientationMismatch = bidirectionalMismatch;

    const rows = computeHeadTrackCoupling({
      cassette,
      hardwareConfig,
      tapeGeom,
      machineGeom,
      labConfig: lab,
      isPhysicalMediumCompatible: sameMediumFamily,
    });
    this.cachedRows = rows;

    this.contribCount.fill(0);
    this.contribSourceTrack.fill(-1);
    this.contribGain.fill(0);
    this.contribReversed.fill(0);
    this.azimuthLossDb.fill(0);
    this.spacingLossSeverity.fill(0);

    let nonIdentityCoupling = false;

    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      const h = row.machineTrackIndex;
      if (h < 0 || h >= MAX_MACHINE_HEAD_TRACKS) continue;

      this.azimuthLossDb[h] = row.azimuthLossDb;
      this.spacingLossSeverity[h] = row.spacingLossSeverity;
      if (row.azimuthLossDb > 0.05 || row.spacingLossSeverity > 0.01) {
        nonIdentityCoupling = true;
      }

      const maxC = Math.min(MAX_CONTRIBS_PER_HEAD, row.contributions.length);
      this.contribCount[h] = maxC;
      for (let c = 0; c < maxC; c++) {
        const contrib = row.contributions[c];
        const slot = h * MAX_CONTRIBS_PER_HEAD + c;
        this.contribSourceTrack[slot] = contrib.sourceTrackIndex;
        this.contribGain[slot] = contrib.effectiveGain;
        const isContribRev = EXPERIMENTAL_TAPE_INVERSION_ENABLED && contrib.reversed;
        this.contribReversed[slot] = isContribRev ? 1 : 0;
        if (
          contrib.sourceTrackIndex !== h ||
          Math.abs(contrib.effectiveGain - 1.0) > 0.005 ||
          isContribRev
        ) {
          nonIdentityCoupling = true;
        }
      }
      if (maxC !== 1) {
        nonIdentityCoupling = true;
      }
    }

    const recordedEqUs = cassette.recordedEqMicroseconds ?? tapeGeom.nominalEqMicroseconds;
    const machineEqUs =
      lab.enabled && lab.eqMicrosecondsOverride !== null
        ? lab.eqMicrosecondsOverride
        : machineGeom.nominalEqMicroseconds;
    // 120µs vs 70µs corresponds to ~4.6 dB high-frequency tilt above ~2 kHz
    const eqRatioDb =
      Math.abs(recordedEqUs - machineEqUs) > 5
        ? 20 * Math.log10(recordedEqUs / Math.max(20, machineEqUs))
        : 0;
    this.eqShelfGainDb = Math.max(-6, Math.min(6, eqRatioDb));
    this.eqFeedbackGain =
      Math.abs(this.eqShelfGainDb) > 0.1
        ? Math.pow(10, this.eqShelfGainDb / 20) - 1
        : 0;
    // Cutoff ~2200 Hz shelf pivot
    const fc = 2200;
    const omega = (2 * Math.PI * fc) / this.sampleRate;
    this.eqAlpha = Math.max(0.01, Math.min(0.95, omega / (1 + omega)));

    const calibrationDeltaDb =
      (cassette.recordedCalibrationTrimDb ?? 0) +
      (lab.enabled ? lab.magneticResponseTrimDb : 0);
    this.calibrationGain =
      Math.abs(calibrationDeltaDb) > 1e-3
        ? Math.pow(10, Math.max(-18, Math.min(18, calibrationDeltaDb)) / 20)
        : 1.0;

    const speedDiff = Math.abs(this.effectiveReadSpeedMps - this.hostNominalSpeedMps) > 1e-4;
    const eqDiff = Math.abs(this.eqFeedbackGain) > 0.01;
    const calDiff = Math.abs(this.calibrationGain - 1.0) > 1e-3;

    this.active =
      nonIdentityCoupling ||
      speedDiff ||
      eqDiff ||
      calDiff ||
      !sameMediumFamily ||
      lab.enabled;
  }

  public isActive(): boolean {
    return this.active;
  }

  public getEffectiveReadSpeedMps(): number {
    return this.effectiveReadSpeedMps;
  }

  public getPlaybackRateMultiplier(): number {
    return this.playbackRateMultiplier;
  }

  public isCompatibleOrLabEnabled(): boolean {
    return (
      this.isPhysicalMediumCompatible ||
      (this.labConfig.enabled && !this.hasBidirectionalOrientationMismatch)
    );
  }

  public getAzimuthLossDb(headTrackIndex: number): number {
    return headTrackIndex >= 0 && headTrackIndex < MAX_MACHINE_HEAD_TRACKS
      ? this.azimuthLossDb[headTrackIndex]
      : 0;
  }

  public getSpacingLossSeverity(headTrackIndex: number): number {
    return headTrackIndex >= 0 && headTrackIndex < MAX_MACHINE_HEAD_TRACKS
      ? this.spacingLossSeverity[headTrackIndex]
      : 0;
  }

  public getLabNrDecodeOverride(): ExperimentalLabConfig['nrDecodeOverride'] {
    return this.labConfig.enabled ? this.labConfig.nrDecodeOverride : 'machine-default';
  }

  public getSnapshot(): PhysicalHeadCouplerSnapshot {
    return {
      active: this.active,
      sampleRate: this.sampleRate,
      totalLengthMeters: this.totalLengthMeters,
      tapeRecordedSpeedMps: this.tapeRecordedSpeedMps,
      hostNominalSpeedMps: this.hostNominalSpeedMps,
      effectiveReadSpeedMps: this.effectiveReadSpeedMps,
      playbackRateMultiplier: this.playbackRateMultiplier,
      azimuthLossDb: this.azimuthLossDb,
      spacingLossSeverity: this.spacingLossSeverity,
      eqMismatchTiltDb: this.eqShelfGainDb,
      eqCoeffAlpha: this.eqAlpha,
      isPhysicalMediumCompatible: this.isPhysicalMediumCompatible,
      labEnabled: this.labConfig.enabled,
      rows: this.cachedRows,
    };
  }

  /**
   * Zero-allocation sample reader for a given machine playback head track at physical `positionMeters`.
   * Evaluates mapped source tape tracks, reverse side orientation, partial overlap & spillover,
   * cubic/linear interpolation, and EQ curve tilt without any heap allocations.
   */
  public readCoupledTrackSample(
    tape: SparseTapeMedium,
    headTrackIndex: number,
    positionMeters: number,
    useCubicInterp: boolean
  ): number {
    if (!this.isCompatibleOrLabEnabled()) {
      return 0;
    }
    if (headTrackIndex < 0 || headTrackIndex >= MAX_MACHINE_HEAD_TRACKS) {
      return 0;
    }
    const cCount = this.contribCount[headTrackIndex];
    if (cCount === 0) return 0;

    const base = headTrackIndex * MAX_CONTRIBS_PER_HEAD;
    const speedMps = this.effectiveReadSpeedMps;
    const totalLen = this.totalLengthMeters;
    const sr = this.sampleRate;
    const trackLimit = tape.trackCount;
    const maxSampleIdx = tape.totalSamplesPerTrack - 1;

    let acc = 0;

    for (let c = 0; c < cCount; c++) {
      const slot = base + c;
      const srcTrack = this.contribSourceTrack[slot];
      if (srcTrack < 0 || srcTrack >= trackLimit) continue;
      const gain = this.contribGain[slot];
      if (gain <= 1e-6) continue;

      const isRev = EXPERIMENTAL_TAPE_INVERSION_ENABLED && this.contribReversed[slot] !== 0;
      const readMeters = resolveExperimentalTrackReadMeters(positionMeters, totalLen, isRev);
      const exactSamplePos = (readMeters / speedMps) * sr;
      if (exactSamplePos < 0 || exactSamplePos > maxSampleIdx + 2) continue;

      const idx0 = Math.floor(exactSamplePos);
      const frac = exactSamplePos - idx0;
      const s0 = tape.readSample(srcTrack, idx0);
      const s1 = tape.readSample(srcTrack, idx0 + 1);

      let sampleVal: number;
      if (useCubicInterp) {
        const sm1 = tape.readSample(srcTrack, Math.max(0, idx0 - 1));
        const s2 = tape.readSample(srcTrack, idx0 + 2);
        const t2 = frac * frac;
        const t3 = t2 * frac;
        sampleVal =
          0.5 *
          (2 * s0 +
            (-sm1 + s1) * frac +
            (2 * sm1 - 5 * s0 + 4 * s1 - s2) * t2 +
            (-sm1 + 3 * s0 - 3 * s1 + s2) * t3);
      } else {
        sampleVal = s0 + (s1 - s0) * frac;
      }

      acc += sampleVal * gain;
    }

    if (this.eqFeedbackGain !== 0) {
      const lp = this.eqLpState[headTrackIndex] + this.eqAlpha * (acc - this.eqLpState[headTrackIndex]);
      this.eqLpState[headTrackIndex] = lp;
      const hfComponent = acc - lp;
      acc += hfComponent * this.eqFeedbackGain;
    }

    return acc * this.calibrationGain;
  }
}
