import type { CassetteLengthCode } from '../../cassette/CassetteFormat';
import { getCassettePhysicalLengthMetersForFormat } from '../../cassette/CassetteFormat';
import {
  TransportEngine,
  TransportStepResult,
} from '../../engine/TransportEngine';
import type { TransportSnapshot } from '../../session/Session';
import {
  YAMAHA_MT44_CONFIG,
  YAMAHA_MT44_FOUR_TRACK_CASSETTE_FORMAT,
  YAMAHA_MT44_STEREO_CASSETTE_FORMAT,
} from './YamahaMt44Config';
import type {
  Mt44CassetteFormatMode,
  Mt44TransportSnapshot,
} from './YamahaMt44Types';

/**
 * Controlador del mecanismo de transporte CM270A del Yamaha MT44 (1983).
 *
 * Encapsula el `TransportEngine` compartido de C.A.S.E. añadiendo la lógica específica
 * del hardware Yamaha MT44 sin alterar los cuatro modelos previos:
 * - Controles: PLAY, STOP, REW, FF, REC/PAUSE, REC MUTE, ZERO STOP, ZERO PLAY, RESET y PITCH ±10 %.
 * - Bloqueo físico de PITCH durante la grabación en modo STEREO CASSETTE (VERIFIED),
 *   manteniéndolo activo en reproducción estéreo y en grabación/reproducción 4-TRACK.
 * - Contador mecánico relativo de 3 dígitos (000–999) derivado del giro de carretes
 *   respecto a `zeroReferenceMeters` (no un reloj digital absoluto).
 * - Coherencia de estados (impide transiciones físicamente imposibles y desactiva REC MUTE
 *   al salir de grabación).
 */
export class Mt44TransportController {
  private readonly engine: TransportEngine;
  private formatMode: Mt44CassetteFormatMode = 'four-track';
  private requestedPitchFraction = 0;
  private recMuteActive = false;
  private zeroReturnMode: 'stop' | 'play' = 'stop';
  private totalLengthMeters: number;
  private lastPitchEnabledState: boolean | null = null;

  constructor(lengthCode: CassetteLengthCode = 'C-60') {
    this.totalLengthMeters = getCassettePhysicalLengthMetersForFormat(
      lengthCode,
      YAMAHA_MT44_FOUR_TRACK_CASSETTE_FORMAT
    );
    this.engine = new TransportEngine(
      this.totalLengthMeters,
      YAMAHA_MT44_CONFIG.transport,
      YAMAHA_MT44_FOUR_TRACK_CASSETTE_FORMAT,
      {
        hasZeroReturn: true,
        hasZeroReturnPlayMode: true,
        hasPitchEnableSwitch: true,
        hasDualTapeSpeed: false,
        hasMemorySearch: false,
        hasRehearsalRepeat: false,
      }
    );
    this.engine.setZeroReturnMode('stop');
    this.engine.setPitchEnabled(true);
    this.lastPitchEnabledState = true;
  }

  public getTotalLengthMeters(): number {
    return this.totalLengthMeters;
  }

  public getNominalSpeedMetersPerSec(): number {
    return YAMAHA_MT44_CONFIG.tapeSpeed.nominalSpeedMetersPerSec;
  }

  public setCassetteLength(lengthCode: CassetteLengthCode): void {
    const spec =
      this.formatMode === 'four-track'
        ? YAMAHA_MT44_FOUR_TRACK_CASSETTE_FORMAT
        : YAMAHA_MT44_STEREO_CASSETTE_FORMAT;
    this.totalLengthMeters = getCassettePhysicalLengthMetersForFormat(lengthCode, spec);
    this.engine.setCassetteLength(this.totalLengthMeters);
  }

  public setFormatMode(mode: Mt44CassetteFormatMode): void {
    this.formatMode = mode;
    this.syncPitchLock();
  }

  public getFormatMode(): Mt44CassetteFormatMode {
    return this.formatMode;
  }

  public isPitchLockedByStereoRecord(forState?: string): boolean {
    const st = forState ?? this.engine.getState();
    return (
      this.formatMode === 'stereo-cassette' &&
      (st === 'RECORD' || st === 'RECORD_PAUSE' || st === 'RECORD_READY')
    );
  }

  private syncPitchLock(targetState?: string): void {
    const enabled = !this.isPitchLockedByStereoRecord(targetState);
    if (enabled !== this.lastPitchEnabledState) {
      this.lastPitchEnabledState = enabled;
      this.engine.setPitchEnabled(enabled);
    }
  }

  public setPitchFraction(fraction: number): void {
    const limit = YAMAHA_MT44_CONFIG.transport.pitchRangeFraction.value; // ±0.10
    const clamped = Number.isFinite(fraction)
      ? Math.max(-limit, Math.min(limit, fraction))
      : 0;
    this.requestedPitchFraction = clamped;
    this.engine.setPitch(clamped);
    this.syncPitchLock();
  }

  public getRequestedPitchFraction(): number {
    return this.requestedPitchFraction;
  }

  public getEffectivePitchFraction(): number {
    return this.isPitchLockedByStereoRecord() ? 0 : this.requestedPitchFraction;
  }

  public isRecMuteActive(): boolean {
    return this.recMuteActive && this.engine.getState() === 'RECORD';
  }

  /**
   * Activa o desactiva REC MUTE (silencio magnético físico durante grabación).
   * Solo puede activarse cuando el transporte está grabando activamente.
   */
  public setRecMute(active: boolean): boolean {
    if (!active) {
      this.recMuteActive = false;
      return false;
    }
    if (this.engine.getState() !== 'RECORD') {
      this.recMuteActive = false;
      return false;
    }
    this.recMuteActive = true;
    return true;
  }

  public setZeroReturnMode(mode: 'stop' | 'play'): void {
    this.zeroReturnMode = mode === 'play' ? 'play' : 'stop';
    this.engine.setZeroReturnMode(this.zeroReturnMode);
  }

  public getZeroReturnMode(): 'stop' | 'play' {
    return this.zeroReturnMode;
  }

  public resetMechanicalCounter(): void {
    this.engine.resetZeroCounter();
  }

  /**
   * Calcula el contador mecánico relativo (000–999) del transporte CM270A
   * a partir del ángulo acumulado de carrete respecto a `zeroReferenceMeters`.
   */
  public computeMechanicalCounter(positionMeters: number, zeroReferenceMeters: number): number {
    const hubR = YAMAHA_MT44_FOUR_TRACK_CASSETTE_FORMAT.hubRadiusMeters;
    const thickness = YAMAHA_MT44_FOUR_TRACK_CASSETTE_FORMAT.tapeThicknessMeters;

    const turnsFromStart = (meters: number): number => {
      const m = Math.max(0, meters);
      // Radio del carrete receptor: R(x) = sqrt(R0^2 + x * d / pi)
      // Número de vueltas aproximado: (R(x) - R0) / d
      const radius = Math.sqrt(hubR * hubR + (m * thickness) / Math.PI);
      return (radius - hubR) / thickness;
    };

    // Relación de engranaje mecánica típica de contador de 3 dígitos (~1.12 vueltas por cuenta)
    const relTurns = turnsFromStart(positionMeters) - turnsFromStart(zeroReferenceMeters);
    const counts = Math.round(relTurns / 1.12);
    return ((counts % 1000) + 1000) % 1000;
  }

  public pressPlay(hasArmedActiveTrack: boolean): void {
    const cur = this.engine.getState();
    if ((cur === 'RECORD_PAUSE' || cur === 'RECORD_READY') && !hasArmedActiveTrack) {
      // Si se desarmaron todas las pistas antes de reanudar desde REC/PAUSE, pasa a PLAY seguro
      this.recMuteActive = false;
      this.syncPitchLock('PLAY');
      this.engine.pressStop();
      this.engine.pressPlay();
      return;
    }
    const target = cur === 'RECORD_PAUSE' || cur === 'RECORD_READY' ? 'RECORD' : 'PLAY';
    this.syncPitchLock(target);
    this.engine.pressPlay();
    if (this.engine.getState() !== 'RECORD') {
      this.recMuteActive = false;
    }
  }

  public pressRecordPause(hasArmedActiveTrack: boolean): boolean {
    if (!hasArmedActiveTrack) {
      return false;
    }
    const cur = this.engine.getState();
    if (cur === 'REWIND' || cur === 'FAST_FORWARD' || cur === 'ZERO_RETURN') {
      return false;
    }
    this.recMuteActive = false;
    this.syncPitchLock('RECORD_PAUSE');
    if (cur === 'STOP') {
      this.engine.pressRecordReady();
      this.engine.pressPause();
      return true;
    }
    if (cur === 'RECORD' || cur === 'RECORD_READY') {
      this.engine.pressPause();
      return true;
    }
    if (cur === 'PLAY') {
      this.engine.pressPause();
      this.engine.pressRecordReady();
      return true;
    }
    if (cur === 'PAUSE') {
      this.engine.pressRecordReady();
      return true;
    }
    return cur === 'RECORD_PAUSE';
  }

  public pressRecord(hasArmedActiveTrack: boolean): boolean {
    if (!hasArmedActiveTrack) {
      return false;
    }
    const cur = this.engine.getState();
    if (cur === 'REWIND' || cur === 'FAST_FORWARD' || cur === 'ZERO_RETURN') {
      return false;
    }
    this.syncPitchLock('RECORD');
    this.engine.pressRecord();
    return this.engine.getState() === 'RECORD';
  }

  public punchOutToPlay(): void {
    this.recMuteActive = false;
    this.syncPitchLock('PLAY');
    this.engine.punchOutToPlay();
  }

  public pressStop(): void {
    this.recMuteActive = false;
    this.engine.pressStop();
    this.syncPitchLock('STOP');
  }

  public pressRewind(): void {
    this.recMuteActive = false;
    this.engine.pressRewind();
    this.syncPitchLock('REWIND');
  }

  public pressFastForward(): void {
    this.recMuteActive = false;
    this.engine.pressFastForward();
    this.syncPitchLock('FAST_FORWARD');
  }

  public pressZeroStop(): void {
    this.recMuteActive = false;
    this.setZeroReturnMode('stop');
    this.syncPitchLock('STOP');
    this.engine.pressZeroReturn();
  }

  public pressZeroPlay(): void {
    this.recMuteActive = false;
    this.setZeroReturnMode('play');
    this.syncPitchLock('PLAY');
    this.engine.pressZeroReturn();
  }

  public pressPause(): void {
    this.recMuteActive = false;
    this.engine.pressPause();
    this.syncPitchLock();
  }

  public seekToMeters(targetMeters: number): void {
    this.recMuteActive = false;
    this.engine.seekToMeters(targetMeters);
    this.syncPitchLock();
  }

  public restoreSnapshot(snapshot: TransportSnapshot): void {
    this.engine.restoreSnapshot(snapshot);
    if (snapshot.zeroReturnMode === 'play' || snapshot.zeroReturnMode === 'stop') {
      this.zeroReturnMode = snapshot.zeroReturnMode;
    }
    if (snapshot.state !== 'RECORD') {
      this.recMuteActive = false;
    }
    this.syncPitchLock();
  }

  public getPositionMeters(): number {
    return this.engine.getPositionMeters();
  }

  public getState(): Mt44TransportSnapshot['state'] {
    return this.engine.getState();
  }

  public stepMotionSample(dtSeconds: number, outSnap: TransportSnapshot): 'start' | 'end' | null {
    this.syncPitchLock();
    const reachedTapeLimit = this.engine.stepMotionSample(dtSeconds, outSnap);
    if (outSnap.state !== 'RECORD') {
      this.recMuteActive = false;
    }
    return reachedTapeLimit;
  }

  public fillBaseSnapshot(outSnap: TransportSnapshot): TransportSnapshot {
    return this.engine.fillSnapshot(outSnap);
  }

  public step(dtSeconds: number): {
    stepResult: TransportStepResult;
    snapshot: Mt44TransportSnapshot;
  } {
    this.syncPitchLock();
    const stepResult = this.engine.step(dtSeconds);
    if (stepResult.snapshot.state !== 'RECORD') {
      this.recMuteActive = false;
    }
    return {
      stepResult,
      snapshot: this.buildSnapshot(stepResult.snapshot),
    };
  }

  public getSnapshot(): Mt44TransportSnapshot {
    return this.buildSnapshot(this.engine.getSnapshot());
  }

  private buildSnapshot(base: ReturnType<TransportEngine['getSnapshot']>): Mt44TransportSnapshot {
    const locked = this.isPitchLockedByStereoRecord(base.state);
    return {
      ...base,
      recMuteActive: this.recMuteActive && base.state === 'RECORD',
      zeroReturnMode: this.zeroReturnMode,
      mechanicalCounter: this.computeMechanicalCounter(
        base.positionMeters,
        base.zeroReferenceMeters
      ),
      requestedPitchFraction: this.requestedPitchFraction,
      effectivePitchFraction: locked ? 0 : this.requestedPitchFraction,
      pitchLockedByStereoRecord: locked,
    };
  }
}
