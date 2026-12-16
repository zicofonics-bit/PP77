import type { MachineId } from '../Machine';
import type { TransportSnapshot } from '../../session/Session';
import type { TapeFormulationId } from '../../dsp/tape/TapeProfiles';

export type Xd5500GainMode = 'low' | 'normal';
export type Xd5500ChannelMode = 'rec' | 'play' | 'send';
export type Xd5500MonitorSelect = 'mix' | 1 | 2 | 3 | 4 | 'off';

export interface Xd5500ChannelState {
  channelNumber: 1 | 2 | 3 | 4;
  gainMode: Xd5500GainMode;
  mode: Xd5500ChannelMode;
  inputOutputLevel: number; // 0..1
  pan: number; // -1..+1
  positionMarker: number | null; // Optional physical slider marker 0..1
}

export interface Xd5500RecorderSessionState {
  powerOn: boolean;
  speedIps: 3.75; // Fixed 3-3/4 ips (9.525 cm/s) per E&MM June 1983
  pitchFraction: number; // -0.10 .. +0.10
  dolbyBEnabled: boolean;
  mixDownEnabled: boolean;
  lineModeEnabled: boolean;
  memoryStopEnabled: boolean;
  punchInArmed: boolean;
  monitorSelect: Xd5500MonitorSelect;
  outputMasterLevel: number; // 0..1
  phonesLevel: number; // 0..1
  channels: [
    Xd5500ChannelState,
    Xd5500ChannelState,
    Xd5500ChannelState,
    Xd5500ChannelState,
  ];
}

export type Xa5500ChannelInputSource =
  | 'xd-tape'
  | 'mic-line'
  | 'guitar-hi-z'
  | 'aux'
  | 'off';

export interface Xa5500ChannelState {
  channelNumber: 1 | 2 | 3 | 4;
  inputSource: Xa5500ChannelInputSource;
  inputTrimDb: number; // 0..45 dB (approximation)
  bassDb: number; // -12..+12 dB
  trebleDb: number; // -12..+12 dB
  pan: number; // -1..+1
  monitorLevel: number; // 0..1
  effectAssign: boolean;
  fader: number; // 0..1
  mute: boolean;
  solo: boolean;
  preampModelId?: MachineId;
  eqModelId?: MachineId;
  eqLowMidFreqHz?: number;
  eqMidHighFreqHz?: number;
}

export type Xa5500EchoMode = 'off' | 'echo-1' | 'echo-2';

export interface Xa5500EchoState {
  mode: Xa5500EchoMode;
  delayMs: number; // Echo 1 variable delay (~40..320 ms)
  repeat: number; // Echo 1 variable intensity/feedback (0..0.88)
  level: number; // 0..1
}

export type Xa5500RhythmPreset =
  | 'beguine'
  | 'bossa-nova'
  | 'bossa-rock'
  | 'rock'
  | 'swing'
  | 'march'
  | 'waltz-rock'
  | 'waltz';

export interface Xa5500RhythmInstrumentSwitches {
  kick: boolean;
  snare: boolean;
  hihat: boolean;
  cymbal: boolean;
  percussion: boolean;
}

export interface Xa5500RhythmState {
  preset: Xa5500RhythmPreset;
  running: boolean;
  tempoBpm: number; // 50..210 BPM
  level: number; // 0..1
  instrumentSwitches: Xa5500RhythmInstrumentSwitches;
}

export type Xa5500TapeSelector = 'normal' | 'fecr' | 'cro2' | 'metal';

export type Xa5500StereoDeckRecordSource = 'mixer-stereo' | 'xd-mix-out';

export interface Xa5500StereoDeckState {
  tapeSpeedIps: 1.875 | 3.75; // 1-7/8 ips or 3-3/4 ips
  pitchFraction: number; // -0.15 .. +0.15
  tapeSelector: Xa5500TapeSelector;
  formulationId: TapeFormulationId;
  dolbyBEnabled: boolean;
  mpxFilterEnabled: boolean;
  recordMuteActive: boolean;
  apcTargetIndex: number; // 0 = off, 1..12 = 12-position Auto Program Control
  recordSource: Xa5500StereoDeckRecordSource;
  recLevel: number; // 0..1
  playLevel: number; // 0..1
  monitorFromDeck: boolean; // Listen to XA stereo cassette playback through monitor
  transportSnapshot: TransportSnapshot;
}

export interface Xa5500MixerAndMasterState {
  powerOn: boolean;
  channels: [
    Xa5500ChannelState,
    Xa5500ChannelState,
    Xa5500ChannelState,
    Xa5500ChannelState,
  ];
  graphicEqEnabled: boolean;
  /** 7-band stereo graphic EQ gains in dB [-10..+10] at 63, 160, 400, 1k, 2.5k, 6.3k, 16k Hz */
  graphicEqBandsDb: [number, number, number, number, number, number, number];
  echo: Xa5500EchoState;
  rhythm: Xa5500RhythmState;
  stereoDeck: Xa5500StereoDeckState;
  masterLevel: number; // 0..1
  phonesLevel: number; // 0..1
  speakerMonitorEnabled: boolean; // 30W stereo power amp output enable
  xs5500SpeakersEnabled: boolean; // Optional XS-5500 3-way 8-ohm monitor speaker simulation
  masterMeterMode: 'pre' | 'post';
}

export interface Clarion5500InterconnectState {
  rackOrder: 'xd-top' | 'xa-top';
  xdTracksToXaChannels: boolean;
  xdMixOutToXaAux: boolean;
  xaMasterOutToXdRecord: boolean;
  xdSendLoopToXaEcho: boolean;
  dinRemoteLinked: boolean;
}

export interface Clarion5500SystemSessionExtension {
  schemaVersion: 1;
  secondaryCassetteId?: string;
  xd5500: Xd5500RecorderSessionState;
  xa5500: Xa5500MixerAndMasterState;
  interconnect: Clarion5500InterconnectState;
}

export interface Clarion5500TelemetryData {
  xd12SegLevels: [number, number, number, number]; // 0..1 linear normalized meter envelope
  xd12SegPeaks: [number, number, number, number];
  xdRecordWaitingFlash: boolean;
  xaStereoDeckMeters: [number, number]; // L/R 0..1
  xaApcActive: boolean;
  xaApcDetectedGaps: number;
  rhythmDownbeatBarLed: boolean;
  rhythmCurrentStep: number;
  xaStereoDeckTransport?: TransportSnapshot;
}
