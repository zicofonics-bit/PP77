import type { CassetteFormatSpec } from '../../cassette/CassetteFormat';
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
import { YAMAHA_MM30_CONFIG } from './YamahaMm30Config';
import {
  YAMAHA_MT44_CONFIG,
  YAMAHA_MT44_FOUR_TRACK_CASSETTE_FORMAT,
} from './YamahaMt44Config';

/**
 * Especificación de formato físico de cassette del Yamaha MT44 (1983):
 * 4.75 cm/s (1-7/8 ips), CrO2 Type II (70 µs), 4 pistas unidireccionales (C-60 = 30 min, C-90 = 45 min)
 * con detección óptica automática de cassette estéreo convencional vs multipista 4 pistas.
 */
export const YAMAHA_MT44_HARDWARE_CASSETTE_FORMAT: CassetteFormatSpec = {
  formatId: 'compact-cassette-4track-1875',
  mediumFamily: 'compact-cassette',
  tapeWidthMm: 3.81,
  trackCount: 4,
  unidirectional: true,
  nominalSpeedMetersPerSec: YAMAHA_MT44_FOUR_TRACK_CASSETTE_FORMAT.nominalSpeedMetersPerSec,
  tapeThicknessMeters: YAMAHA_MT44_FOUR_TRACK_CASSETTE_FORMAT.tapeThicknessMeters,
  hubRadiusMeters: YAMAHA_MT44_FOUR_TRACK_CASSETTE_FORMAT.hubRadiusMeters,
  physicalLengthMeters: YAMAHA_MT44_FOUR_TRACK_CASSETTE_FORMAT.physicalLengthMeters,
  nominalDurationMinutes: YAMAHA_MT44_FOUR_TRACK_CASSETTE_FORMAT.nominalDurationMinutes,
};

export function resolveYamahaMt44RecordingRouting(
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

export const YAMAHA_MT44_MACHINE_BUSES: readonly MachineBusDescriptor[] = [
  {
    id: 'machine-bus-1',
    label: 'MM30 TAPE OUT 1 / PB44 Track 1',
    channelFormat: 'mono',
    recordAssignableTracks: [1],
    physicalHardwareBus: true,
  },
  {
    id: 'machine-bus-2',
    label: 'MM30 TAPE OUT 2 / PB44 Track 2',
    channelFormat: 'mono',
    recordAssignableTracks: [2],
    physicalHardwareBus: true,
  },
  {
    id: 'machine-bus-3',
    label: 'MM30 TAPE OUT 3 / PB44 Track 3',
    channelFormat: 'mono',
    recordAssignableTracks: [3],
    physicalHardwareBus: true,
  },
  {
    id: 'machine-bus-4',
    label: 'MM30 TAPE OUT 4 / PB44 Track 4',
    channelFormat: 'mono',
    recordAssignableTracks: [4],
    physicalHardwareBus: true,
  },
  {
    id: 'machine-bus-l',
    label: 'MM30 LINE OUT L (Bus L · PB44 Selectable)',
    channelFormat: 'mono',
    recordAssignableTracks: [1, 2, 3, 4],
    physicalHardwareBus: true,
  },
  {
    id: 'machine-bus-r',
    label: 'MM30 LINE OUT R (Bus R · PB44 Selectable)',
    channelFormat: 'mono',
    recordAssignableTracks: [1, 2, 3, 4],
    physicalHardwareBus: true,
  },
  {
    id: 'machine-aux-bus',
    label: 'MM30 ECHO BBD (MN3008) / AUX IN L-R',
    channelFormat: 'stereo',
    recordAssignableTracks: [],
    physicalHardwareBus: true,
  },
];

export function buildYamahaMt44InsertionPoints(): readonly MachineInsertionPointDescriptor[] {
  const points: MachineInsertionPointDescriptor[] = [];

  for (let ch = 1; ch <= 4; ch++) {
    points.push(
      {
        id: `ch-${ch}:pre-preamp`,
        location: 'pre-preamp',
        scope: 'channel',
        scopeIndex: ch,
        label: `MM30 CH ${ch} · Entrada MIC/LINE`,
        signalPositionDescription: 'Antes del preamplificador analógico del MM30 (virtual)',
        channelFormat: 'mono',
        availableInSignalPath: true,
        physicalHardwareJack: false,
        virtualExternal: true,
      },
      {
        id: `ch-${ch}:post-preamp`,
        location: 'post-preamp',
        scope: 'channel',
        scopeIndex: ch,
        label: `MM30 CH ${ch} · Post-PRE`,
        signalPositionDescription: 'Tras el preamplificador MM30 (virtual)',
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
        label: `MM30 CH ${ch} · Pre-TONE (10 kHz)`,
        signalPositionDescription: 'Antes del control TONE 10 kHz del MM30 (virtual)',
        channelFormat: 'mono',
        availableInSignalPath: true,
        physicalHardwareJack: false,
        virtualExternal: true,
      },
      {
        id: `ch-${ch}:post-eq`,
        location: 'post-eq',
        scope: 'channel',
        scopeIndex: ch,
        label: `MM30 CH ${ch} · Post-TONE`,
        signalPositionDescription: 'Tras el control TONE 10 kHz del MM30 (virtual)',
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
        label: `MM30 CH ${ch} · Pre-Fader`,
        signalPositionDescription: 'Antes del fader de canal del MM30 (virtual)',
        channelFormat: 'mono',
        availableInSignalPath: true,
        physicalHardwareJack: false,
        virtualExternal: true,
      },
      {
        id: `ch-${ch}:post-fader`,
        location: 'post-fader',
        scope: 'channel',
        scopeIndex: ch,
        label: `MM30 CH ${ch} · TAPE OUT ${ch} (-10 dBV)`,
        signalPositionDescription: 'Salida directa TAPE OUT del MM30 hacia PB44',
        channelFormat: 'mono',
        availableInSignalPath: true,
        physicalHardwareJack: true,
        virtualExternal: false,
      },
      {
        id: `ch-${ch}:pre-record-bus`,
        location: 'pre-record-bus',
        scope: 'channel',
        scopeIndex: ch,
        label: `PB44 TRK ${ch} · Recording Accessory Terminal`,
        signalPositionDescription:
          'Inserción física PB44 Recording System Accessory (entre MM30/PB44 y MT44 LINE IN)',
        channelFormat: 'mono',
        availableInSignalPath: true,
        physicalHardwareJack: true,
        virtualExternal: false,
      },
      {
        id: `tape-${ch}:tape-playback`,
        location: 'tape-playback',
        scope: 'tape-track',
        scopeIndex: ch,
        label: `PB44 TRK ${ch} · Replay Accessory Terminal`,
        signalPositionDescription:
          'Inserción física PB44 Replay System Accessory (entre MT44 LINE OUT y MM30 TAPE IN)',
        channelFormat: 'mono',
        availableInSignalPath: true,
        physicalHardwareJack: true,
        virtualExternal: false,
      }
    );
  }

  points.push(
    {
      id: 'machine-bus-l:pre-record-bus',
      location: 'pre-record-bus',
      scope: 'machine-bus',
      scopeIndex: 1,
      label: 'MM30 LINE OUT L (Pre-Graphic EQ)',
      signalPositionDescription: 'Bus L del MM30 disponible en PB44 para submezcla y bounce',
      channelFormat: 'mono',
      availableInSignalPath: true,
      physicalHardwareJack: true,
      virtualExternal: false,
    },
    {
      id: 'machine-bus-r:pre-record-bus',
      location: 'pre-record-bus',
      scope: 'machine-bus',
      scopeIndex: 2,
      label: 'MM30 LINE OUT R (Pre-Graphic EQ)',
      signalPositionDescription: 'Bus R del MM30 disponible en PB44 para submezcla y bounce',
      channelFormat: 'mono',
      availableInSignalPath: true,
      physicalHardwareJack: true,
      virtualExternal: false,
    },
    {
      id: 'machine-aux-bus:aux-bus',
      location: 'aux-bus',
      scope: 'auxiliary-bus',
      label: 'MM30 ECHO / AUX IN Estéreo',
      signalPositionDescription: 'Bus de eco interno MN3008 y entrada estéreo AUX IN L/R',
      channelFormat: 'stereo',
      availableInSignalPath: true,
      physicalHardwareJack: true,
      virtualExternal: false,
    },
    {
      id: 'master:master-bus',
      location: 'master-bus',
      scope: 'master',
      label: 'MM30 STEREO OUT L/R (Post-Graphic EQ 7 Bandas)',
      signalPositionDescription: 'Salida estéreo principal del MM30 tras EQ gráfico de 7 bandas y Master Fader',
      channelFormat: 'stereo',
      availableInSignalPath: true,
      physicalHardwareJack: true,
      virtualExternal: true,
    }
  );

  return points;
}

export const YAMAHA_MT44_CAPABILITIES: MachineCapabilityProfile = {
  machineId: 'yamaha-mt44',
  displayName: 'MAHAYA Producer Series MT44 System (1983)',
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
      'Mezclador MM30 de 4 canales + matriz PB44 + grabador MT44 de 4 pistas físicas (1⅞ ips Dolby B/C), salida Stereo Out L/R y bus Echo/AUX.',
  },
  supportedCassetteFormats: ['compact-cassette-4track-1875', 'conventional-stereo-cassette'],
  maxSimultaneousRecordings: {
    sync: 4,
    'four-channel': 4,
  },
  machineBuses: YAMAHA_MT44_MACHINE_BUSES,
  insertionPoints: buildYamahaMt44InsertionPoints(),
};

export const YAMAHA_MT44_HARDWARE_CONFIG: PortastudioHardwareConfig = {
  identity: {
    machineId: 'yamaha-mt44',
    displayName: YAMAHA_MT44_CAPABILITIES.displayName,
    shortName: 'MAHAYA MT44',
    manufacturer: 'MAHAYA',
    releaseYear: 1983,
    implementationStatus: 'full-dsp',
  },
  tapeSpeed: {
    nominalSpeedIps: YAMAHA_MT44_CONFIG.transport.nominalSpeedIps.value,
    nominalSpeedCmPerSec: YAMAHA_MT44_CONFIG.transport.nominalSpeedCmPerSec.value,
    nominalSpeedMetersPerSec: YAMAHA_MT44_HARDWARE_CASSETTE_FORMAT.nominalSpeedMetersPerSec,
  },
  cassette: {
    supportedFormats: ['compact-cassette-4track-1875', 'conventional-stereo-cassette'],
    defaultFormatSpec: YAMAHA_MT44_HARDWARE_CASSETTE_FORMAT,
    supportedLengths: ['C-60', 'C-90'],
    defaultLengthCode: 'C-60',
    recommendedFormulations: ['tdk-sa', 'maxell-udxl-ii'],
  },
  transport: YAMAHA_MT44_CONFIG.transport,
  heads: YAMAHA_MT44_CONFIG.heads,
  tapeStage: YAMAHA_MT44_CONFIG.tapeStage,
  bias: YAMAHA_MT44_CONFIG.bias,
  preamp: YAMAHA_MM30_CONFIG.preamp,
  equalizer: YAMAHA_MM30_CONFIG.channelTone,
  noiseReduction: YAMAHA_MT44_CONFIG.noiseReduction,
  busesAndInserts: {
    auxFormat: 'mono',
    machineBuses: YAMAHA_MT44_MACHINE_BUSES,
    insertionPoints: YAMAHA_MT44_CAPABILITIES.insertionPoints,
  },
  recording: {
    supportedModes: ['sync', 'four-channel'],
    defaultMode: 'four-channel',
    maxSimultaneousRecordings: YAMAHA_MT44_CAPABILITIES.maxSimultaneousRecordings,
    maxBouncesPerSession: 4,
    requireFourChannelPreErase: false,
    resolveRouting: resolveYamahaMt44RecordingRouting,
  },
  controls: {
    hasPitchControl: true,
    hasZeroReturn: true,
    hasDirectAccessJacks: false,
    hasDedicatedTapeCueMixer: false,
    auxSendCount: 1,
    trackAssignButtonCount: 4,
    hasDbxSwitch: false,
    hasFourChannelRecMode: true,
    counterDigits: 3,
    meterType: 'led-bar',
    channelCount: 4,
    trackCount: 4,
  },
  signalArchitecture: YAMAHA_MT44_CAPABILITIES.signalArchitecture,
  capabilities: YAMAHA_MT44_CAPABILITIES,
  validationTargets: {
    publishedFreqMinHz: YAMAHA_MT44_CONFIG.performance.freqMinHz,
    publishedFreqMaxHz: YAMAHA_MT44_CONFIG.performance.freqMaxHz,
    publishedFreqToleranceDb: YAMAHA_MT44_CONFIG.performance.freqToleranceDb,
    publishedThdPercentAt315Hz0Vu: YAMAHA_MT44_CONFIG.performance.thdMaxPercentAtNominal,
    publishedSnrDb: YAMAHA_MT44_CONFIG.performance.snrDolbyCDb,
    publishedSnrDbxIhfADb: param(null, 'NOT_APPLICABLE', 'Yamaha MT44 usa Dolby B/C, no DBX'),
  },
};

export class YamahaMt44Machine implements Machine {
  public readonly capabilities = YAMAHA_MT44_CAPABILITIES;
  public readonly config = YAMAHA_MT44_CONFIG;
  public readonly hardwareConfig = YAMAHA_MT44_HARDWARE_CONFIG;

  public getMaxSimultaneousRecordings(mode: RecordingMode, availablePhysicalInputs: number): number {
    const machineCap = this.capabilities.maxSimultaneousRecordings[mode] ?? 4;
    return Math.max(0, Math.min(machineCap, Math.floor(availablePhysicalInputs)));
  }
}
