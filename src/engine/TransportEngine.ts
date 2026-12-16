import { CassetteFormatSpec, TASCAM_244_CASSETTE_FORMAT } from '../cassette/CassetteFormat';
import { computeReelGeometry, ReelGeometry } from '../cassette/TapePosition';
import type { TransportHardwareConfig } from '../machines/MachineHardwareConfig';
import { TASCAM_244_CONFIG } from '../machines/tascam244/Tascam244Config';
import { TransportSnapshot, TransportStateName } from '../session/Session';

export interface TransportStepResult {
  snapshot: TransportSnapshot;
  reelGeometry: ReelGeometry;
  instantWowFlutterFactor: number; // correlated multiplier ~1.0 ± 0.0006
  reachedTapeLimit: 'start' | 'end' | null;
  anomalyDetected: string | null;
}

export function transportSnapshotsEqual(a: TransportSnapshot, b: TransportSnapshot): boolean {
  return (
    a.state === b.state &&
    a.positionMeters === b.positionMeters &&
    a.linearVelocityMetersPerSec === b.linearVelocityMetersPerSec &&
    a.headEngagement === b.headEngagement &&
    a.pitchFraction === b.pitchFraction &&
    a.zeroReferenceMeters === b.zeroReferenceMeters &&
    a.tapeSpeedIps === b.tapeSpeedIps &&
    a.pitchEnabled === b.pitchEnabled &&
    a.memoryMeters === b.memoryMeters &&
    a.zeroReturnMode === b.zeroReturnMode &&
    a.rehearsalEnabled === b.rehearsalEnabled
  );
}

export function copyTransportSnapshot(
  target: TransportSnapshot,
  src: TransportSnapshot
): TransportSnapshot {
  target.state = src.state;
  target.positionMeters = src.positionMeters;
  target.linearVelocityMetersPerSec = src.linearVelocityMetersPerSec;
  target.headEngagement = src.headEngagement;
  target.pitchFraction = src.pitchFraction;
  target.zeroReferenceMeters = src.zeroReferenceMeters;
  if (src.tapeSpeedIps !== undefined) target.tapeSpeedIps = src.tapeSpeedIps;
  else delete target.tapeSpeedIps;
  if (src.pitchEnabled !== undefined) target.pitchEnabled = src.pitchEnabled;
  else delete target.pitchEnabled;
  if (src.memoryMeters !== undefined) target.memoryMeters = src.memoryMeters;
  else delete target.memoryMeters;
  if (src.zeroReturnMode !== undefined) target.zeroReturnMode = src.zeroReturnMode;
  else delete target.zeroReturnMode;
  if (src.rehearsalEnabled !== undefined) target.rehearsalEnabled = src.rehearsalEnabled;
  else delete target.rehearsalEnabled;
  return target;
}

type PendingPlayTarget = 'PLAY' | 'RECORD' | null;
type BrakeTarget = 'STOP' | 'PAUSE' | 'RECORD_PAUSE' | null;

export interface TransportControlFlags {
  hasZeroReturn?: boolean;
  hasDualTapeSpeed?: boolean;
  hasPitchEnableSwitch?: boolean;
  hasZeroReturnPlayMode?: boolean;
  hasMemorySearch?: boolean;
  hasRehearsalRepeat?: boolean;
}

export function extractTransportControls(
  controls?: TransportControlFlags
): TransportControlFlags {
  return {
    hasZeroReturn: controls?.hasZeroReturn ?? true,
    hasDualTapeSpeed: controls?.hasDualTapeSpeed ?? false,
    hasPitchEnableSwitch: controls?.hasPitchEnableSwitch ?? false,
    hasZeroReturnPlayMode: controls?.hasZeroReturnPlayMode ?? false,
    hasMemorySearch: controls?.hasMemorySearch ?? false,
    hasRehearsalRepeat: controls?.hasRehearsalRepeat ?? false,
  };
}

export class TransportEngine {
  private state: TransportStateName = 'STOP';
  private positionMeters = 0;
  private linearVelocity = 0; // m/s signed
  private headEngagement = 0; // 0..1
  private pitchFraction = 0; // -0.15..+0.15
  private zeroReferenceMeters = 0;
  private tapeSpeedIps: 1.875 | 3.75 | 7.5 = 3.75;
  private pitchEnabled = true;
  private memoryMeters: number | null = null;
  private zeroReturnMode: 'stop' | 'play' = 'stop';
  private rehearsalEnabled = false;
  private totalLengthMeters: number;

  private readonly transportConfig: TransportHardwareConfig;
  private readonly cassetteFormat: CassetteFormatSpec;
  private readonly hasZeroReturn: boolean;
  private readonly hasDualTapeSpeed: boolean;
  private readonly hasPitchEnableSwitch: boolean;
  private readonly hasZeroReturnPlayMode: boolean;
  private readonly hasMemorySearch: boolean;
  private readonly hasRehearsalRepeat: boolean;

  private pendingPlayTarget: PendingPlayTarget = null;
  private brakeTarget: BrakeTarget = null;
  private settleElapsed = 0;
  private wowPhaseA = 0;
  private wowPhaseB = 0;
  private loopEnabled = false;
  private loopInMeters: number | null = null;
  private loopOutMeters: number | null = null;
  private lastLoopWrapOutMeters: number | null = null;
  private mediumAdditionalWowFlutterPercent = 0;

  constructor(
    totalLengthMeters: number,
    transportConfig: TransportHardwareConfig = TASCAM_244_CONFIG.transport,
    cassetteFormat: CassetteFormatSpec = TASCAM_244_CASSETTE_FORMAT,
    controls?: TransportControlFlags
  ) {
    this.totalLengthMeters = Math.max(1, totalLengthMeters);
    this.transportConfig = transportConfig;
    this.cassetteFormat = cassetteFormat;
    this.hasZeroReturn = controls?.hasZeroReturn ?? true;
    this.hasDualTapeSpeed = controls?.hasDualTapeSpeed ?? false;
    this.hasPitchEnableSwitch = controls?.hasPitchEnableSwitch ?? false;
    this.hasZeroReturnPlayMode = controls?.hasZeroReturnPlayMode ?? false;
    this.hasMemorySearch = controls?.hasMemorySearch ?? false;
    this.hasRehearsalRepeat = controls?.hasRehearsalRepeat ?? false;
    const nom = transportConfig.nominalSpeedIps.value;
    this.tapeSpeedIps = nom === 1.875 ? 1.875 : nom === 7.5 ? 7.5 : 3.75;
  }

  public setCassetteLength(totalLengthMeters: number): void {
    this.totalLengthMeters = Math.max(1, totalLengthMeters);
    this.positionMeters = Math.max(0, Math.min(this.totalLengthMeters, this.positionMeters));
    if (this.memoryMeters !== null) {
      this.memoryMeters = Math.max(0, Math.min(this.totalLengthMeters, this.memoryMeters));
    }
  }

  private readonly stepMetaScratch = {
    instantWowFlutterFactor: 1,
    reachedTapeLimit: null as 'start' | 'end' | null,
    anomalyDetected: null as string | null,
    shuttleMaxV: 0,
  };

  private static moveToward(current: number, target: number, maxDelta: number): number {
    const diff = target - current;
    if (Math.abs(diff) <= maxDelta) return target;
    return current + Math.sign(diff) * maxDelta;
  }

  public getState(): TransportStateName {
    return this.state;
  }

  public isHeadingToRecord(): boolean {
    return (
      (this.state === 'STARTING' || this.state === 'SETTLING') &&
      this.pendingPlayTarget === 'RECORD'
    );
  }

  public getPositionMeters(): number {
    return this.positionMeters;
  }

  public getTapeSpeedIps(): 1.875 | 3.75 | 7.5 {
    return this.tapeSpeedIps;
  }

  public getActiveNominalSpeedMetersPerSec(): number {
    if (this.hasDualTapeSpeed) {
      if (this.tapeSpeedIps === 1.875) return 0.047625;
      if (this.tapeSpeedIps === 3.75) return 0.09525;
      if (this.tapeSpeedIps === 7.5) return 0.1905;
    }
    return this.transportConfig.nominalSpeedCmPerSec.value / 100;
  }

  public fillSnapshot(out: TransportSnapshot): TransportSnapshot {
    out.state = this.state;
    out.positionMeters = this.positionMeters;
    out.linearVelocityMetersPerSec = this.linearVelocity;
    out.headEngagement = this.headEngagement;
    out.pitchFraction = this.pitchFraction;
    out.zeroReferenceMeters = this.zeroReferenceMeters;
    if (this.hasDualTapeSpeed) out.tapeSpeedIps = this.tapeSpeedIps;
    if (this.hasPitchEnableSwitch) out.pitchEnabled = this.pitchEnabled;
    if (this.hasMemorySearch) out.memoryMeters = this.memoryMeters;
    if (this.hasZeroReturnPlayMode) out.zeroReturnMode = this.zeroReturnMode;
    if (this.hasRehearsalRepeat) out.rehearsalEnabled = this.rehearsalEnabled;
    return out;
  }

  public equalsSnapshot(snap: TransportSnapshot): boolean {
    return (
      snap.state === this.state &&
      snap.positionMeters === this.positionMeters &&
      snap.linearVelocityMetersPerSec === this.linearVelocity &&
      snap.headEngagement === this.headEngagement &&
      snap.pitchFraction === this.pitchFraction &&
      snap.zeroReferenceMeters === this.zeroReferenceMeters &&
      (!this.hasDualTapeSpeed || snap.tapeSpeedIps === this.tapeSpeedIps) &&
      (!this.hasPitchEnableSwitch || snap.pitchEnabled === this.pitchEnabled) &&
      (!this.hasMemorySearch || snap.memoryMeters === this.memoryMeters) &&
      (!this.hasZeroReturnPlayMode || snap.zeroReturnMode === this.zeroReturnMode) &&
      (!this.hasRehearsalRepeat || snap.rehearsalEnabled === this.rehearsalEnabled)
    );
  }

  public getSnapshot(): TransportSnapshot {
    return {
      state: this.state,
      positionMeters: this.positionMeters,
      linearVelocityMetersPerSec: this.linearVelocity,
      headEngagement: this.headEngagement,
      pitchFraction: this.pitchFraction,
      zeroReferenceMeters: this.zeroReferenceMeters,
      ...(this.hasDualTapeSpeed ? { tapeSpeedIps: this.tapeSpeedIps } : {}),
      ...(this.hasPitchEnableSwitch ? { pitchEnabled: this.pitchEnabled } : {}),
      ...(this.hasMemorySearch ? { memoryMeters: this.memoryMeters } : {}),
      ...(this.hasZeroReturnPlayMode ? { zeroReturnMode: this.zeroReturnMode } : {}),
      ...(this.hasRehearsalRepeat ? { rehearsalEnabled: this.rehearsalEnabled } : {}),
    };
  }

  public setLoopConfig(
    enabled: boolean,
    inMeters: number | null,
    outMeters: number | null
  ): void {
    const cleanIn =
      inMeters !== null && Number.isFinite(inMeters)
        ? Math.max(0, Math.min(this.totalLengthMeters, inMeters))
        : null;
    const cleanOut =
      outMeters !== null && Number.isFinite(outMeters)
        ? Math.max(0, Math.min(this.totalLengthMeters, outMeters))
        : null;
    const canEnable =
      enabled && cleanIn !== null && cleanOut !== null && cleanOut > cleanIn + 1e-6;
    this.loopInMeters = cleanIn;
    this.loopOutMeters = cleanOut;
    this.loopEnabled = canEnable;
    if (!canEnable) {
      this.lastLoopWrapOutMeters = null;
    }
  }

  public getLoopConfig(): {
    enabled: boolean;
    inMeters: number | null;
    outMeters: number | null;
  } {
    return {
      enabled: this.loopEnabled,
      inMeters: this.loopInMeters,
      outMeters: this.loopOutMeters,
    };
  }

  public isLoopActive(): boolean {
    return (
      this.loopEnabled &&
      this.state === 'PLAY' &&
      this.loopInMeters !== null &&
      this.loopOutMeters !== null &&
      this.loopOutMeters > this.loopInMeters + 1e-6
    );
  }

  public consumeLoopWrapOutMeters(): number | null {
    const out = this.lastLoopWrapOutMeters;
    this.lastLoopWrapOutMeters = null;
    return out;
  }

  public restoreSnapshot(snapshot: TransportSnapshot): void {
    this.state =
      !this.hasZeroReturn && snapshot.state === 'ZERO_RETURN'
        ? 'STOP'
        : !this.hasMemorySearch && snapshot.state === 'SEARCH_MEMORY'
        ? 'STOP'
        : snapshot.state;
    this.positionMeters = Math.max(
      0,
      Math.min(
        this.totalLengthMeters,
        Number.isFinite(snapshot.positionMeters) ? snapshot.positionMeters : 0
      )
    );
    this.linearVelocity = Number.isFinite(snapshot.linearVelocityMetersPerSec)
      ? snapshot.linearVelocityMetersPerSec
      : 0;
    this.headEngagement = Number.isFinite(snapshot.headEngagement)
      ? snapshot.headEngagement
      : 0;
    this.setPitch(Number.isFinite(snapshot.pitchFraction) ? snapshot.pitchFraction : 0);
    this.zeroReferenceMeters = Math.max(
      0,
      Math.min(
        this.totalLengthMeters,
        Number.isFinite(snapshot.zeroReferenceMeters) ? snapshot.zeroReferenceMeters : 0
      )
    );
    if (
      this.hasDualTapeSpeed &&
      (snapshot.tapeSpeedIps === 1.875 || snapshot.tapeSpeedIps === 3.75 || snapshot.tapeSpeedIps === 7.5)
    ) {
      this.tapeSpeedIps = snapshot.tapeSpeedIps;
    }
    if (this.hasPitchEnableSwitch && typeof snapshot.pitchEnabled === 'boolean') {
      this.pitchEnabled = snapshot.pitchEnabled;
    }
    if (this.hasMemorySearch && snapshot.memoryMeters !== undefined) {
      this.memoryMeters =
        snapshot.memoryMeters === null
          ? null
          : Math.max(0, Math.min(this.totalLengthMeters, snapshot.memoryMeters));
    }
    if (
      this.hasZeroReturnPlayMode &&
      (snapshot.zeroReturnMode === 'stop' || snapshot.zeroReturnMode === 'play')
    ) {
      this.zeroReturnMode = snapshot.zeroReturnMode;
    }
    if (this.hasRehearsalRepeat && typeof snapshot.rehearsalEnabled === 'boolean') {
      this.rehearsalEnabled = snapshot.rehearsalEnabled;
    }
    this.lastLoopWrapOutMeters = null;
  }

  public setPitch(pitchFraction: number): void {
    const limit = this.transportConfig.pitchRangeFraction.value;
    this.pitchFraction = Math.max(-limit, Math.min(limit, pitchFraction));
  }

  public setMediumWowFlutterPercent(additionalPercent: number): void {
    this.mediumAdditionalWowFlutterPercent = Math.max(
      0,
      Math.min(0.5, Number.isFinite(additionalPercent) ? additionalPercent : 0)
    );
  }

  public getMediumWowFlutterPercent(): number {
    return this.mediumAdditionalWowFlutterPercent;
  }

  public setTapeSpeedIps(ips: 1.875 | 3.75 | 7.5): void {
    if (!this.hasDualTapeSpeed) return;
    if (this.transportConfig.nominalSpeedIps.value === 7.5) {
      this.tapeSpeedIps = ips === 3.75 ? 3.75 : 7.5;
    } else {
      this.tapeSpeedIps = ips === 1.875 ? 1.875 : 3.75;
    }
    if (this.state === 'PLAY' || this.state === 'RECORD') {
      this.linearVelocity = this.computeTargetPlayVelocity();
    }
  }

  public setPitchEnabled(enabled: boolean): void {
    if (!this.hasPitchEnableSwitch) return;
    this.pitchEnabled = enabled;
    if (this.state === 'PLAY' || this.state === 'RECORD') {
      this.linearVelocity = this.computeTargetPlayVelocity();
    }
  }

  public setMemoryMeters(meters: number | null): void {
    if (!this.hasMemorySearch) return;
    this.memoryMeters =
      meters === null || !Number.isFinite(meters)
        ? null
        : Math.max(0, Math.min(this.totalLengthMeters, meters));
  }

  public setMemoryAtCurrentPosition(): void {
    this.setMemoryMeters(this.positionMeters);
  }

  public clearMemory(): void {
    if (!this.hasMemorySearch) return;
    this.memoryMeters = null;
    if (this.state === 'SEARCH_MEMORY') {
      this.pressStop();
    }
  }

  public setZeroReturnMode(mode: 'stop' | 'play'): void {
    if (!this.hasZeroReturnPlayMode) return;
    this.zeroReturnMode = mode === 'play' ? 'play' : 'stop';
  }

  public setRehearsalEnabled(enabled: boolean): void {
    if (!this.hasRehearsalRepeat) return;
    this.rehearsalEnabled = Boolean(enabled);
  }

  public resetZeroCounter(): void {
    this.zeroReferenceMeters = this.positionMeters;
  }

  public seekToMeters(targetMeters: number): void {
    const clamped = Math.max(0, Math.min(this.totalLengthMeters, Number.isFinite(targetMeters) ? targetMeters : 0));
    this.positionMeters = clamped;
    this.lastLoopWrapOutMeters = null;
    if (
      this.state === 'FAST_FORWARD' ||
      this.state === 'REWIND' ||
      this.state === 'ZERO_RETURN' ||
      this.state === 'SEARCH_MEMORY' ||
      this.state === 'DECELERATING' ||
      this.state === 'BRAKING'
    ) {
      this.linearVelocity = 0;
      this.pendingPlayTarget = null;
      this.brakeTarget = null;
      this.state = 'STOP';
      this.headEngagement = 0;
    } else if (this.state === 'STOP' || this.state === 'PAUSE' || this.state === 'RECORD_READY' || this.state === 'RECORD_PAUSE') {
      this.linearVelocity = 0;
    }
  }

  private computeTargetPlayVelocity(): number {
    const nominalV = this.getActiveNominalSpeedMetersPerSec();
    const effectivePitch = !this.hasPitchEnableSwitch || this.pitchEnabled ? this.pitchFraction : 0;
    return nominalV * (1 + effectivePitch);
  }

  public pressPlay(): void {
    if (this.state === 'PLAY') return;
    if (
      this.loopEnabled &&
      this.loopInMeters !== null &&
      this.loopOutMeters !== null &&
      this.loopOutMeters > this.loopInMeters + 1e-6 &&
      this.state !== 'RECORD_READY' &&
      this.state !== 'RECORD_PAUSE' &&
      this.positionMeters >= this.loopOutMeters
    ) {
      this.positionMeters = this.loopInMeters;
    }
    if (this.positionMeters >= this.totalLengthMeters) return;
    const isRecTarget = this.state === 'RECORD_READY' || this.state === 'RECORD_PAUSE';
    this.pendingPlayTarget = null;
    this.brakeTarget = null;
    this.headEngagement = 1.0;
    this.linearVelocity = this.computeTargetPlayVelocity();
    this.state = isRecTarget ? 'RECORD' : 'PLAY';
  }

  public pressRecordReady(): void {
    if (this.state === 'STOP') {
      this.state = 'RECORD_READY';
    } else if (this.state === 'PAUSE') {
      this.state = 'RECORD_PAUSE';
    } else if (this.state === 'PLAY') {
      // Direct Punch-In while playing
      this.state = 'RECORD';
    }
  }

  public pressRecord(): void {
    if (this.positionMeters >= this.totalLengthMeters) return;
    if (this.state === 'PLAY' || this.state === 'SETTLING') {
      // Seamless Punch-In
      this.state = 'RECORD';
      return;
    }
    this.pendingPlayTarget = null;
    this.brakeTarget = null;
    this.headEngagement = 1.0;
    this.linearVelocity = this.computeTargetPlayVelocity();
    this.state = 'RECORD';
  }

  public punchOutToPlay(): void {
    if (this.state === 'RECORD') {
      this.state = 'PLAY';
    }
  }

  public pressPause(): void {
    if (this.state === 'PAUSE' || this.state === 'RECORD_PAUSE') {
      const targetState: TransportStateName =
        this.state === 'RECORD_PAUSE' ? 'RECORD' : 'PLAY';
      this.pendingPlayTarget = null;
      this.brakeTarget = null;
      this.headEngagement = 1.0;
      this.linearVelocity = this.computeTargetPlayVelocity();
      this.state = targetState;
      return;
    }
    if (this.state === 'RECORD' || this.state === 'RECORD_READY') {
      this.pendingPlayTarget = null;
      this.brakeTarget = null;
      this.linearVelocity = 0;
      this.headEngagement = 0.55;
      this.state = 'RECORD_PAUSE';
      return;
    }
    if (this.state === 'PLAY' || this.state === 'STARTING' || this.state === 'SETTLING') {
      this.pendingPlayTarget = null;
      this.brakeTarget = null;
      this.linearVelocity = 0;
      this.headEngagement = 0.55;
      this.state = 'PAUSE';
    }
  }

  public pressStop(): void {
    if (this.state === 'STOP') return;
    this.pendingPlayTarget = null;
    this.brakeTarget = null;
    this.lastLoopWrapOutMeters = null;
    this.linearVelocity = 0;
    this.headEngagement = 0;
    this.state = 'STOP';
  }

  public pressFastForward(): void {
    if (this.positionMeters >= this.totalLengthMeters) return;
    this.pendingPlayTarget = null;
    this.brakeTarget = null;
    this.state = 'FAST_FORWARD';
  }

  public pressRewind(): void {
    if (this.positionMeters <= 0) return;
    this.pendingPlayTarget = null;
    this.brakeTarget = null;
    this.state = 'REWIND';
  }

  public pressZeroReturn(): void {
    if (!this.hasZeroReturn) {
      // Historical hardware without Zero Return autostop (e.g. TEAC 144) ignores Zero Return
      return;
    }
    if (Math.abs(this.positionMeters - this.zeroReferenceMeters) < 0.002) {
      if (this.hasZeroReturnPlayMode && this.zeroReturnMode === 'play') {
        this.pressPlay();
      } else {
        this.pressStop();
      }
      return;
    }
    this.pendingPlayTarget = null;
    this.brakeTarget = null;
    this.state = 'ZERO_RETURN';
  }

  public pressSearchMemory(): void {
    if (!this.hasMemorySearch || this.memoryMeters === null) {
      return;
    }
    if (Math.abs(this.positionMeters - this.memoryMeters) < 0.002) {
      if (this.hasRehearsalRepeat && this.rehearsalEnabled) {
        this.pressPlay();
      } else {
        this.pressStop();
      }
      return;
    }
    this.pendingPlayTarget = null;
    this.brakeTarget = null;
    this.state = 'SEARCH_MEMORY';
  }

  private integrateMotion(dtSeconds: number, computeWowForResult: boolean): void {
    const dt = dtSeconds <= 0 ? 0 : dtSeconds >= 0.1 ? 0.1 : dtSeconds;
    const cfg = this.transportConfig;
    const nominalV = this.getActiveNominalSpeedMetersPerSec();
    const effectivePitch = !this.hasPitchEnableSwitch || this.pitchEnabled ? this.pitchFraction : 0;
    const targetPlayV = nominalV * (1 + effectivePitch);
    const shuttleBaseV = cfg.nominalSpeedCmPerSec.value / 100;
    const shuttleMaxV = shuttleBaseV * cfg.shuttleMaxSpeedMultiplier.value;
    const shuttleAccel = cfg.shuttleAccelMetersPerSec2.value;
    const capstanAccel = Math.max(0.02, nominalV) / Math.max(0.02, cfg.capstanRampSeconds.value);
    const headRate = 1 / Math.max(0.02, cfg.headActuationSeconds.value);

    let reachedTapeLimit: 'start' | 'end' | null = null;
    const anomalyDetected: string | null = null;

    // Advance phase deterministically; only evaluate trig when playback wow/flutter is active or step() requests it
    this.wowPhaseA += dt * 2 * Math.PI * 0.65;
    this.wowPhaseB += dt * 2 * Math.PI * 5.8;
    const needsWowSin =
      computeWowForResult ||
      this.state === 'PLAY' ||
      this.state === 'RECORD' ||
      this.state === 'SETTLING';
    let instantWowFlutterFactor = 1;
    if (needsWowSin) {
      const effectiveWfPercent =
        cfg.wowFlutterPeakDinPercent.value + this.mediumAdditionalWowFlutterPercent;
      const wowAmplitude = (effectiveWfPercent / 100) * 0.72;
      const flutterAmplitude = (effectiveWfPercent / 100) * 0.28;
      instantWowFlutterFactor =
        1 + Math.sin(this.wowPhaseA) * wowAmplitude + Math.sin(this.wowPhaseB) * flutterAmplitude;
    }

    switch (this.state) {
      case 'STOP': {
        this.linearVelocity = 0;
        if (this.headEngagement > 0) {
          this.headEngagement = TransportEngine.moveToward(this.headEngagement, 0, headRate * dt);
        }
        break;
      }
      case 'RECORD_READY':
      case 'PAUSE':
      case 'RECORD_PAUSE': {
        this.linearVelocity = 0;
        if (this.headEngagement !== 0.55) {
          this.headEngagement = TransportEngine.moveToward(this.headEngagement, 0.55, headRate * dt);
        }
        break;
      }
      case 'STARTING': {
        this.headEngagement = TransportEngine.moveToward(this.headEngagement, 1.0, headRate * dt);
        this.linearVelocity = TransportEngine.moveToward(
          this.linearVelocity,
          targetPlayV,
          capstanAccel * dt
        );
        if (this.headEngagement >= 0.99 && Math.abs(this.linearVelocity - targetPlayV) < 0.001) {
          this.settleElapsed = 0;
          this.state = 'SETTLING';
        }
        break;
      }
      case 'SETTLING': {
        this.headEngagement = 1.0;
        this.linearVelocity = targetPlayV * instantWowFlutterFactor;
        this.settleElapsed += dt;
        if (this.settleElapsed >= 0.04) {
          this.state = this.pendingPlayTarget === 'RECORD' ? 'RECORD' : 'PLAY';
          this.pendingPlayTarget = null;
        }
        break;
      }
      case 'PLAY':
      case 'RECORD': {
        this.headEngagement = 1.0;
        this.linearVelocity = targetPlayV * instantWowFlutterFactor;
        break;
      }
      case 'FAST_FORWARD': {
        this.headEngagement = TransportEngine.moveToward(this.headEngagement, 0, headRate * dt);
        const remainingToEnd = this.totalLengthMeters - this.positionMeters;
        const brakingDist = (this.linearVelocity * this.linearVelocity) / (2 * shuttleAccel * 1.4);
        const desiredV = remainingToEnd <= brakingDist ? 0.08 : shuttleMaxV;
        this.linearVelocity = TransportEngine.moveToward(
          this.linearVelocity,
          desiredV,
          shuttleAccel * dt
        );
        break;
      }
      case 'REWIND': {
        this.headEngagement = TransportEngine.moveToward(this.headEngagement, 0, headRate * dt);
        const remainingToStart = this.positionMeters;
        const brakingDist = (this.linearVelocity * this.linearVelocity) / (2 * shuttleAccel * 1.4);
        const desiredV = remainingToStart <= brakingDist ? -0.08 : -shuttleMaxV;
        this.linearVelocity = TransportEngine.moveToward(
          this.linearVelocity,
          desiredV,
          shuttleAccel * dt
        );
        break;
      }
      case 'ZERO_RETURN': {
        this.headEngagement = TransportEngine.moveToward(this.headEngagement, 0, headRate * dt);
        const delta = this.zeroReferenceMeters - this.positionMeters;
        const dist = Math.abs(delta);
        if (dist < 0.003) {
          this.positionMeters = this.zeroReferenceMeters;
          this.brakeTarget = null;
          if (this.hasZeroReturnPlayMode && this.zeroReturnMode === 'play') {
            this.headEngagement = 1.0;
            this.linearVelocity = targetPlayV * instantWowFlutterFactor;
            this.state = 'PLAY';
          } else {
            this.linearVelocity = 0;
            this.headEngagement = 0;
            this.state = 'STOP';
          }
          break;
        }
        const dir = Math.sign(delta);
        const maxSafeApproachV = Math.sqrt(2 * shuttleAccel * 1.2 * dist);
        const desiredV = dir * Math.min(shuttleMaxV, Math.max(0.06, maxSafeApproachV));
        this.linearVelocity = TransportEngine.moveToward(
          this.linearVelocity,
          desiredV,
          shuttleAccel * dt
        );
        break;
      }
      case 'SEARCH_MEMORY': {
        this.headEngagement = TransportEngine.moveToward(this.headEngagement, 0, headRate * dt);
        const targetPos = this.memoryMeters ?? 0;
        const delta = targetPos - this.positionMeters;
        const dist = Math.abs(delta);
        if (dist < 0.003) {
          this.positionMeters = targetPos;
          this.brakeTarget = null;
          if (this.hasRehearsalRepeat && this.rehearsalEnabled) {
            this.headEngagement = 1.0;
            this.linearVelocity = targetPlayV * instantWowFlutterFactor;
            this.state = 'PLAY';
          } else {
            this.linearVelocity = 0;
            this.headEngagement = 0;
            this.state = 'STOP';
          }
          break;
        }
        const dir = Math.sign(delta);
        const maxSafeApproachV = Math.sqrt(2 * shuttleAccel * 1.2 * dist);
        const desiredV = dir * Math.min(shuttleMaxV, Math.max(0.06, maxSafeApproachV));
        this.linearVelocity = TransportEngine.moveToward(
          this.linearVelocity,
          desiredV,
          shuttleAccel * dt
        );
        break;
      }
      case 'DECELERATING': {
        this.headEngagement = TransportEngine.moveToward(this.headEngagement, 0, headRate * dt);
        this.linearVelocity = TransportEngine.moveToward(
          this.linearVelocity,
          0,
          shuttleAccel * 1.4 * dt
        );
        if (Math.abs(this.linearVelocity) < 0.12) {
          this.state = 'BRAKING';
        }
        break;
      }
      case 'BRAKING': {
        const targetHead =
          this.brakeTarget === 'PAUSE' || this.brakeTarget === 'RECORD_PAUSE' ? 0.55 : 0;
        this.headEngagement = TransportEngine.moveToward(
          this.headEngagement,
          targetHead,
          headRate * dt
        );
        this.linearVelocity = TransportEngine.moveToward(
          this.linearVelocity,
          0,
          shuttleAccel * 2.2 * dt
        );
        if (Math.abs(this.linearVelocity) < 0.001) {
          this.linearVelocity = 0;
          if (this.brakeTarget === 'PAUSE') this.state = 'PAUSE';
          else if (this.brakeTarget === 'RECORD_PAUSE') this.state = 'RECORD_PAUSE';
          else this.state = 'STOP';
          this.brakeTarget = null;
        }
        break;
      }
    }

    // Integrate physical tape position: x(t) = ∫ v(τ) dτ
    if (this.linearVelocity !== 0) {
      this.positionMeters += this.linearVelocity * dt;
    }

    // Playback-only seamless LOOP wrap (never runs during RECORD or shuttle modes)
    if (
      this.state === 'PLAY' &&
      this.loopEnabled &&
      this.loopInMeters !== null &&
      this.loopOutMeters !== null &&
      this.loopOutMeters > this.loopInMeters + 1e-6 &&
      this.linearVelocity > 0 &&
      this.positionMeters >= this.loopOutMeters
    ) {
      const span = this.loopOutMeters - this.loopInMeters;
      const overshoot = (this.positionMeters - this.loopOutMeters) % span;
      this.lastLoopWrapOutMeters = this.loopOutMeters;
      this.positionMeters = this.loopInMeters + overshoot;
    }

    if (this.positionMeters <= 0) {
      this.positionMeters = 0;
      if (this.linearVelocity < 0) {
        this.linearVelocity = 0;
        this.state = 'STOP';
        reachedTapeLimit = 'start';
      }
    } else if (this.positionMeters >= this.totalLengthMeters) {
      this.positionMeters = this.totalLengthMeters;
      if (this.linearVelocity > 0) {
        this.linearVelocity = 0;
        this.state = 'STOP';
        reachedTapeLimit = 'end';
      }
    }

    this.stepMetaScratch.instantWowFlutterFactor = instantWowFlutterFactor;
    this.stepMetaScratch.reachedTapeLimit = reachedTapeLimit;
    this.stepMetaScratch.anomalyDetected = anomalyDetected;
    this.stepMetaScratch.shuttleMaxV = shuttleMaxV;
  }

  /**
   * Zero-allocation per-sample transport step for DSP inner loops.
   * Updates `outSnap` in place with exact bit-identical physics to `step()`.
   */
  public stepMotionSample(dtSeconds: number, outSnap: TransportSnapshot): 'start' | 'end' | null {
    this.integrateMotion(dtSeconds, false);
    this.fillSnapshot(outSnap);
    return this.stepMetaScratch.reachedTapeLimit;
  }

  public step(dtSeconds: number): TransportStepResult {
    this.integrateMotion(dtSeconds, true);
    const res = this.stepMetaScratch;
    const reelGeometry = computeReelGeometry(
      this.positionMeters,
      this.totalLengthMeters,
      this.linearVelocity,
      this.cassetteFormat
    );

    let anomalyDetected = res.anomalyDetected;
    if (Math.abs(this.linearVelocity) > res.shuttleMaxV * 1.25) {
      anomalyDetected = 'EXCESS_TAPE_VELOCITY';
    }

    return {
      snapshot: this.getSnapshot(),
      reelGeometry,
      instantWowFlutterFactor: res.instantWowFlutterFactor,
      reachedTapeLimit: res.reachedTapeLimit,
      anomalyDetected,
    };
  }
}
