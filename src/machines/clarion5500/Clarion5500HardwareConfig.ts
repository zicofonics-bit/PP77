import type { CassetteFormatSpec } from '../../cassette/CassetteFormat';
import { CLARION_5500_EQUALIZER_HARDWARE_CONFIG } from '../../dsp/equalizers/EqClarion5500';
import { CLARION_5500_PREAMP_HARDWARE_CONFIG } from '../../dsp/preamps/PreampClarion5500';
import type { ChannelMixerState } from '../../session/Session';
import {
  Machine,
  MachineBusDescriptor,
  MachineCapabilityProfile,
  MachineInsertionPointDescriptor,
  param,
  RecordingMode,
} from '../Machine';
import type { PortastudioHardwareConfig } from '../MachineHardwareConfig';
import type {
  RoutingValidationResult,
  TrackRecordSource,
} from '../tascam244/Tascam244Routing';
import {
  CLARION_5500_CONFIG,
  CLARION_XD5500_CASSETTE_FORMAT,
} from './Clarion5500Config';

export const CLARION_5500_HARDWARE_CASSETTE_FORMAT: CassetteFormatSpec = {
  ...CLARION_XD5500_CASSETTE_FORMAT,
};

export function resolveClarion5500RecordingRouting(
  _mode: RecordingMode,
  channels: readonly ChannelMixerState[],
  availablePhysicalInputs: number
): RoutingValidationResult {
  const maxTracks = Math.max(0, Math.min(4, Math.floor(availablePhysicalInputs) || 4));
  const assignments: TrackRecordSource[] = [];
  const armedTrackIndices: Array<0 | 1 | 2 | 3> = [];

  for (let i = 0; i < Math.min(4, channels.length); i++) {
    const idx = i as 0 | 1 | 2 | 3;
    const ch = channels[idx];
    if (ch.recArmed === true && assignments.length < maxTracks) {
      assignments.push({
        trackIndex: idx,
        sourceType: 'direct',
        contributingChannels: [idx],
      });
      armedTrackIndices.push(idx);
    }
  }

  return {
    valid: true,
    assignments,
    armedTrackIndices,
  };
}

export const CLARION_5500_MACHINE_BUSES: readonly MachineBusDescriptor[] = [
  {
    id: 'machine-bus-1',
    label: 'XD-5500 TRACK 1 OUT / RCA 1',
    channelFormat: 'mono',
    recordAssignableTracks: [1],
    physicalHardwareBus: true,
  },
  {
    id: 'machine-bus-2',
    label: 'XD-5500 TRACK 2 OUT / RCA 2',
    channelFormat: 'mono',
    recordAssignableTracks: [2],
    physicalHardwareBus: true,
  },
  {
    id: 'machine-bus-3',
    label: 'XD-5500 TRACK 3 OUT / RCA 3',
    channelFormat: 'mono',
    recordAssignableTracks: [3],
    physicalHardwareBus: true,
  },
  {
    id: 'machine-bus-4',
    label: 'XD-5500 TRACK 4 OUT / RCA 4',
    channelFormat: 'mono',
    recordAssignableTracks: [4],
    physicalHardwareBus: true,
  },
  {
    id: 'machine-bus-l',
    label: 'XA-5500 MIXER BUS L (Pre-Master)',
    channelFormat: 'mono',
    recordAssignableTracks: [1, 3],
    physicalHardwareBus: true,
  },
  {
    id: 'machine-bus-r',
    label: 'XA-5500 MIXER BUS R (Pre-Master)',
    channelFormat: 'mono',
    recordAssignableTracks: [2, 4],
    physicalHardwareBus: true,
  },
  {
    id: 'machine-aux-bus',
    label: 'XA-5500 ECHO / XD SEND / RHYTHM BUS',
    channelFormat: 'stereo',
    recordAssignableTracks: [],
    physicalHardwareBus: true,
  },
];

export function buildClarion5500InsertionPoints(): readonly MachineInsertionPointDescriptor[] {
  const points: MachineInsertionPointDescriptor[] = [];

  for (let ch = 1; ch <= 4; ch++) {
    points.push(
      {
        id: `ch-${ch}:pre-preamp`,
        location: 'pre-preamp',
        scope: 'channel',
        scopeIndex: ch,
        label: `XA-5500 CH ${ch} · Entrada MIC/LINE/Hi-Z`,
        signalPositionDescription: 'Antes del preamplificador de canal del XA-5500',
        channelFormat: 'mono',
        availableInSignalPath: false,
        physicalHardwareJack: false,
        virtualExternal: true,
      },
      {
        id: `ch-${ch}:post-preamp`,
        location: 'post-preamp',
        scope: 'channel',
        scopeIndex: ch,
        label: `XA-5500 CH ${ch} · Post-PRE`,
        signalPositionDescription: 'Tras el preamplificador del canal XA-5500',
        channelFormat: 'mono',
        availableInSignalPath: true,
        physicalHardwareJack: false,
        virtualExternal: true,
      },
      {
        id: `ch-${ch}:pre-eq`,
        location: 'pre-eq',
        scope: 'channel',
        scopeIndex: ch,
        label: `XA-5500 CH ${ch} · Pre-EQ`,
        signalPositionDescription: 'Antes del ecualizador Bass/Treble del XA-5500',
        channelFormat: 'mono',
        availableInSignalPath: false,
        physicalHardwareJack: false,
        virtualExternal: true,
      },
      {
        id: `ch-${ch}:post-eq`,
        location: 'post-eq',
        scope: 'channel',
        scopeIndex: ch,
        label: `XA-5500 CH ${ch} · Post-EQ`,
        signalPositionDescription: 'Tras el ecualizador del canal XA-5500',
        channelFormat: 'mono',
        availableInSignalPath: true,
        physicalHardwareJack: false,
        virtualExternal: true,
      },
      {
        id: `ch-${ch}:pre-fader`,
        location: 'pre-fader',
        scope: 'channel',
        scopeIndex: ch,
        label: `XA-5500 CH ${ch} · Pre-Fader`,
        signalPositionDescription: 'Antes del fader de canal del XA-5500',
        channelFormat: 'mono',
        availableInSignalPath: false,
        physicalHardwareJack: false,
        virtualExternal: true,
      },
      {
        id: `ch-${ch}:post-fader`,
        location: 'post-fader',
        scope: 'channel',
        scopeIndex: ch,
        label: `XA-5500 CH ${ch} · Post-Fader`,
        signalPositionDescription: 'Después del fader de canal del XA-5500',
        channelFormat: 'mono',
        availableInSignalPath: false,
        physicalHardwareJack: false,
        virtualExternal: true,
      },
      {
        id: `tape-${ch}:tape-playback`,
        location: 'tape-playback',
        scope: 'tape-track',
        scopeIndex: ch,
        label: `XD-5500 TRK ${ch} · Playback / Send Loop`,
        signalPositionDescription: 'Retorno de cinta 2 cabezales del XD-5500 hacia canal RCA',
        channelFormat: 'mono',
        availableInSignalPath: false,
        physicalHardwareJack: true,
        virtualExternal: false,
      }
    );
  }

  points.push(
    {
      id: 'machine-aux-bus:aux-bus',
      location: 'aux-bus',
      scope: 'auxiliary-bus',
      label: 'XA-5500 Analog Echo / XD Send Loop',
      signalPositionDescription: 'Lazo de envío XD Send y unidad de eco analógica XA-5500',
      channelFormat: 'stereo',
      availableInSignalPath: false,
      physicalHardwareJack: true,
      virtualExternal: false,
    },
    {
      id: 'master:master-bus',
      location: 'master-bus',
      scope: 'master',
      label: 'XA-5500 MASTER STEREO OUT L/R (Post-Graphic EQ 7 Bandas)',
      signalPositionDescription:
        'Salida estéreo maestra del XA-5500 tras Graphic EQ 7 bandas y Master Level',
      channelFormat: 'stereo',
      availableInSignalPath: true,
      physicalHardwareJack: true,
      virtualExternal: true,
    }
  );

  return points;
}

export const CLARION_5500_CAPABILITIES: MachineCapabilityProfile = {
  machineId: 'clarion-5500',
  displayName: 'Clarion XD-5500 + XA-5500 (1983)',
  releaseYear: 1983,
  channelCount: 4,
  trackCount: 4,
  signalArchitecture: {
    mixerChannels: 4,
    recorderTracks: 4,
    playbackChannels: 4,
    masterOutputs: 2,
    auxSends: 1,
    auxReturns: 1,
    architectureSummary:
      'Mezclador XA-5500 de 4 canales + grabador XD-5500 de 4 pistas físicas (3¾ ips Dolby B) + deck maestro estéreo secundario independiente y envío Echo/XD.',
  },
  supportedCassetteFormats: ['tascam-244-special-4-track', 'conventional-stereo-cassette'],
  maxSimultaneousRecordings: {
    sync: 4,
    'four-channel': 4,
  },
  machineBuses: CLARION_5500_MACHINE_BUSES,
  insertionPoints: buildClarion5500InsertionPoints(),
};

export const CLARION_5500_HARDWARE_CONFIG: PortastudioHardwareConfig = {
  identity: {
    machineId: 'clarion-5500',
    displayName: CLARION_5500_CAPABILITIES.displayName,
    shortName: 'CLARION XD/XA-5500',
    manufacturer: 'Clarion',
    releaseYear: 1983,
    implementationStatus: 'full-dsp',
  },
  tapeSpeed: CLARION_5500_CONFIG.xd5500.tapeSpeed,
  cassette: {
    supportedFormats: ['tascam-244-special-4-track', 'conventional-stereo-cassette'],
    defaultFormatSpec: CLARION_5500_HARDWARE_CASSETTE_FORMAT,
    supportedLengths: ['C-60', 'C-90'],
    defaultLengthCode: 'C-60',
    recommendedFormulations: ['tdk-sa', 'maxell-udxl-ii'],
  },
  transport: CLARION_5500_CONFIG.xd5500.transport,
  heads: CLARION_5500_CONFIG.xd5500.heads,
  tapeStage: CLARION_5500_CONFIG.xd5500.tapeStage,
  bias: CLARION_5500_CONFIG.xd5500.bias,
  preamp: CLARION_5500_PREAMP_HARDWARE_CONFIG,
  equalizer: CLARION_5500_EQUALIZER_HARDWARE_CONFIG,
  noiseReduction: CLARION_5500_CONFIG.xd5500.noiseReduction,
  busesAndInserts: {
    auxFormat: 'stereo',
    machineBuses: CLARION_5500_MACHINE_BUSES,
    insertionPoints: CLARION_5500_CAPABILITIES.insertionPoints,
  },
  recording: {
    supportedModes: ['sync', 'four-channel'],
    defaultMode: 'four-channel',
    maxSimultaneousRecordings: CLARION_5500_CAPABILITIES.maxSimultaneousRecordings,
    maxBouncesPerSession: 4,
    requireFourChannelPreErase: false,
    resolveRouting: resolveClarion5500RecordingRouting,
  },
  controls: {
    hasPitchControl: true,
    hasZeroReturn: true,
    hasMemorySearch: true,
    hasDirectAccessJacks: false,
    hasDedicatedTapeCueMixer: false,
    auxSendCount: 1,
    trackAssignButtonCount: 4,
    hasDbxSwitch: false,
    hasFourChannelRecMode: true,
    hasSecondaryStereoDeck: true,
    counterDigits: 3,
    meterType: 'led-bar',
    channelCount: 4,
    trackCount: 4,
  },
  signalArchitecture: CLARION_5500_CAPABILITIES.signalArchitecture,
  capabilities: CLARION_5500_CAPABILITIES,
  validationTargets: {
    publishedFreqMinHz: param(35, 'APPROXIMATION', 'Rango útil a doble velocidad 3¾ ips'),
    publishedFreqMaxHz: param(16000, 'APPROXIMATION', 'Respuesta a 3¾ ips con cinta CrO2'),
    publishedFreqToleranceDb: param(3, 'APPROXIMATION', 'Tolerancia nominal ±3 dB'),
    publishedThdPercentAt315Hz0Vu: param(1.0, 'APPROXIMATION', 'Distorsión armónica típica a 0 VU'),
    publishedSnrDb: param(58, 'APPROXIMATION', 'Relación señal/ruido con Dolby B activo'),
    publishedSnrDbxIhfADb: param(null, 'NOT_APPLICABLE', 'Clarion XD-5500 usa Dolby B, no DBX'),
  },
};

export class Clarion5500Machine implements Machine {
  public readonly capabilities = CLARION_5500_CAPABILITIES;
  public readonly config = CLARION_5500_CONFIG;
  public readonly hardwareConfig = CLARION_5500_HARDWARE_CONFIG;

  public getMaxSimultaneousRecordings(mode: RecordingMode, availablePhysicalInputs: number): number {
    const machineCap = this.capabilities.maxSimultaneousRecordings[mode] ?? 4;
    return Math.max(0, Math.min(machineCap, Math.floor(availablePhysicalInputs)));
  }
}
