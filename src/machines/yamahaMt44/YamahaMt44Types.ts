import type { RecordingRegion } from '../../session/Recording';
import type { TransportSnapshot } from '../../session/Session';

/**
 * Formato físico detectado por el sensor óptico de lámina reflectante del Yamaha MT44 (1983).
 * - 'stereo-cassette': cassette convencional sin lámina reflectante (2 canales estéreo, pistas 1–2;
 *   PITCH ±10 % bloqueado durante grabación, activo en reproducción).
 * - 'four-track': cassette 4 pistas multipista con lámina reflectante (4 pistas independientes en
 *   una cara; PITCH ±10 % activo tanto en grabación como en reproducción).
 */
export type Mt44CassetteFormatMode = 'stereo-cassette' | 'four-track';

/**
 * Selector de reducción de ruido Dolby en el Yamaha MT44 (circuitos integrados NE652 / NE654).
 */
export type Mt44DolbyMode = 'off' | 'dolby-b' | 'dolby-c';

/**
 * Selector físico por pista PLAY / REC del MT44.
 * - 'play': indicador verde (reproducción).
 * - 'rec': indicador rojo (armado / grabación).
 */
export type Mt44TrackMode = 'play' | 'rec';

export type Mt44TrackIndex = 0 | 1 | 2 | 3;
export type Mt44TrackNumber = 1 | 2 | 3 | 4;

export interface Mt44OpticalSensorState {
  /** Presencia física de la lámina reflectante en el cassette (true = 4-Track, false = Stereo). */
  readonly hasReflectiveFoil: boolean;
  readonly detectedFormat: Mt44CassetteFormatMode;
  readonly activeTrackCount: 2 | 4;
  /** En modo STEREO CASSETTE el PITCH queda deshabilitado durante la grabación (VERIFIED). */
  readonly pitchAllowedInRecord: boolean;
  /** En ambos formatos el PITCH ±10 % está habilitado en reproducción (VERIFIED). */
  readonly pitchAllowedInPlayback: boolean;
}

export interface Mt44LedSegmentState {
  readonly db: number;
  readonly color: 'green' | 'red';
  readonly lit: boolean;
}

/**
 * Medidor rápido tipo LED por pista del Yamaha MT44 (VERIFIED: verde -20 a -3 dB, rojo 0 a +6 dB).
 */
export interface Mt44FastLedMeterTelemetry {
  readonly trackNumber: Mt44TrackNumber;
  readonly peakLinear: number;
  readonly peakDb: number;
  readonly inRedZone: boolean;
  readonly overloadPeak: boolean;
  readonly segments: readonly Mt44LedSegmentState[];
}

export interface Mt44TrackState {
  readonly trackNumber: Mt44TrackNumber;
  mode: Mt44TrackMode;
  readonly indicatorColor: 'green' | 'red';
  /** Nivel de entrada de grabación por pista (0..1; 0.75 = nominal unidad 0 dB, 1.0 ≈ +6 dB). */
  recLevel: number;
  /** Modo Dolby B / C / OFF seleccionado para esta pista en el panel del MT44. */
  dolbyMode: Mt44DolbyMode;
  /** True si la pista está grabando activamente en este instante sobre la cinta. */
  readonly isRecordingNow: boolean;
  /** True si la pista está operativa según el formato detectado por el sensor óptico. */
  readonly isActiveInFormat: boolean;
  /** Regiones grabadas en esta pista, incluyendo metadatos del Dolby usado al grabar. */
  recordedRegions: RecordingRegion[];
}

export interface Mt44TransportSnapshot extends TransportSnapshot {
  /** True cuando REC MUTE está activo durante la grabación (silencio magnético real, no ceros). */
  recMuteActive: boolean;
  /** Modo de retorno a cero del MT44: ZERO STOP o ZERO PLAY (VERIFIED). */
  zeroReturnMode: 'stop' | 'play';
  /** Contador mecánico relativo (000–999) derivado del desplazamiento respecto al punto RESET. */
  mechanicalCounter: number;
  /** Pitch solicitado por el control físico (-0.10 .. +0.10). */
  requestedPitchFraction: number;
  /** Pitch realmente aplicado al capstan (0 durante grabación en STEREO CASSETTE). */
  effectivePitchFraction: number;
  /** True si el bloqueo físico de PITCH durante grabación STEREO CASSETTE está actuando. */
  pitchLockedByStereoRecord: boolean;
}

export interface Mt44RecorderSnapshot {
  readonly sensor: Mt44OpticalSensorState;
  readonly transport: Mt44TransportSnapshot;
  readonly tracks: readonly [Mt44TrackState, Mt44TrackState, Mt44TrackState, Mt44TrackState];
  readonly phonesLevel: number;
  readonly meters: readonly [
    Mt44FastLedMeterTelemetry,
    Mt44FastLedMeterTelemetry,
    Mt44FastLedMeterTelemetry,
    Mt44FastLedMeterTelemetry,
  ];
}

export interface Mt44PersistedTrackState {
  trackNumber: Mt44TrackNumber;
  mode: Mt44TrackMode;
  recLevel: number;
  dolbyMode: Mt44DolbyMode;
  recordedRegions: RecordingRegion[];
}

export interface Mt44RecorderSessionState {
  hasReflectiveFoil: boolean;
  zeroReturnMode: 'stop' | 'play';
  requestedPitchFraction: number;
  recMuteActive: boolean;
  phonesLevel: number;
  tracks: [
    Mt44PersistedTrackState,
    Mt44PersistedTrackState,
    Mt44PersistedTrackState,
    Mt44PersistedTrackState,
  ];
}

/**
 * Extensión modular de sesión para el Yamaha Producer Series MT44 System (1983).
 * Diseñada para desacoplar la persistencia específica de cada componente (MT44, MM30, PB44)
 * de la interfaz histórica Tascam244Session.
 */
export interface YamahaMt44SystemSessionExtension {
  readonly schemaVersion: 1;
  mt44: Mt44RecorderSessionState;
  /** Reservado para Etapa 3–4 (MM30 + BBD). */
  mm30?: Record<string, unknown>;
  /** Reservado para Etapa 5 (PB44). */
  pb44?: Record<string, unknown>;
}
