import type { StageMeterTelemetry } from '../../dsp/metering/ChannelMeter';
import type { MachineId } from '../Machine';

export type X15InputSelect = 'mic' | 'line' | 'remix' | 'off';
export type X15RecAssign = 'safe' | 1 | 2 | 3 | 4;

export interface FostexX15ChannelState {
  id: 'A' | 'B';
  inputSelect: X15InputSelect;
  trimDb: number; // 0 dB en LINE; +30 dB nominal (-50 dBV) hasta +40 dB (-60 dBV) en MIC
  fader: number; // 0..1 (nominal ~0.7)
  bassDb: number; // -12..+12 dB @ 100 Hz
  trebleDb: number; // -12..+12 dB @ 10 kHz
  recAssign: X15RecAssign; // Canal A: 'safe' | 1 | 3 ; Canal B: 'safe' | 2 | 4
  audioInputDeviceId: string | null;
  audioInputChannel: number;
  preampModelId?: MachineId;
  eqModelId?: MachineId;
  eqLowMidFreqHz?: number;
  eqMidHighFreqHz?: number;
  eqHighFreqHz?: number;
  eqHighGainDb?: number;
}

export interface FostexX15MonmixTrackState {
  trackNumber: 1 | 2 | 3 | 4;
  gain: number; // 0..1
  pan: number; // -1 (L / Bus A) .. +1 (R / Bus B)
  eqModelId?: MachineId | 'none';
  eqLowMidFreqHz?: number;
  eqLowMidGainDb?: number;
  eqMidHighFreqHz?: number;
  eqMidHighGainDb?: number;
  eqHighFreqHz?: number;
  eqHighGainDb?: number;
}

export interface FostexX15SystemSessionExtension {
  channels: [FostexX15ChannelState, FostexX15ChannelState];
  monmix: [
    FostexX15MonmixTrackState,
    FostexX15MonmixTrackState,
    FostexX15MonmixTrackState,
    FostexX15MonmixTrackState,
  ];
  phonesLevel: number; // 0..1 independiente del nivel de cinta/LINE OUT
  dolbyBEnabled: boolean; // Sanyo LA2730 Dolby B NR (activo por defecto)
  pitchFraction: number; // -0.15..+0.15 (±15%)
}

export interface FostexX15TelemetryData {
  /** Medidores LED verticales duales (-20 a +6 dB) de los canales A y B */
  channelMeters: [StageMeterTelemetry, StageMeterTelemetry];
  /** Medidores normalizados 0..1 para la barra LED A y B */
  channelLedLevels: [number, number];
  channelLedPeaks: [number, number];
  /** Indica realimentación real de ping-pong cuando una pista destino tiene MONMIX GAIN > 0 y el canal fuente está en REMIX */
  feedbackLoopActive: boolean;
  feedbackTracks: [boolean, boolean, boolean, boolean];
}
