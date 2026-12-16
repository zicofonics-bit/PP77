import {
  Machine,
  MachineBusDescriptor,
  MachineCapabilityProfile,
  MachineInsertionPointDescriptor,
  RecordingMode,
} from '../Machine';

export const TEAC_144_MACHINE_BUSES: readonly MachineBusDescriptor[] = [
  {
    id: 'machine-bus-l',
    label: 'BUS L (CATE 144)',
    channelFormat: 'mono',
    recordAssignableTracks: [1, 3],
    physicalHardwareBus: true,
  },
  {
    id: 'machine-bus-r',
    label: 'BUS R (CATE 144)',
    channelFormat: 'mono',
    recordAssignableTracks: [2, 4],
    physicalHardwareBus: true,
  },
  {
    id: 'machine-aux-bus',
    label: 'AUX OUT/RCV (Mono)',
    channelFormat: 'mono',
    recordAssignableTracks: [],
    physicalHardwareBus: true,
  },
  {
    id: 'machine-cue-bus',
    label: 'CUE MONITOR BUS',
    channelFormat: 'mono',
    recordAssignableTracks: [],
    physicalHardwareBus: true,
  },
];

export function buildTeac144InsertionPoints(): readonly MachineInsertionPointDescriptor[] {
  const points: MachineInsertionPointDescriptor[] = [];

  for (let ch = 1; ch <= 4; ch++) {
    points.push(
      {
        id: `ch-${ch}:pre-preamp`,
        location: 'pre-preamp',
        scope: 'channel',
        scopeIndex: ch,
        label: `CH ${ch} · Pre-Preamplificador`,
        signalPositionDescription: 'Antes del preamplificador MIC/LINE del canal (inserción externa virtual)',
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
        label: `CH ${ch} · Post-Preamplificador (Virtual)`,
        signalPositionDescription: 'El CATE 144 no posee jack ACCESS físico; punto disponible como parche externo virtual',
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
        label: `CH ${ch} · Pre-EQ 2 Bandas`,
        signalPositionDescription: 'Justo antes del EQ Baxandall Bass/Treble del 144 (parche externo virtual)',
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
        label: `CH ${ch} · Post-EQ 2 Bandas`,
        signalPositionDescription: 'Después del EQ Baxandall Bass/Treble del 144',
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
        label: `CH ${ch} · Pre-Fader`,
        signalPositionDescription: 'Entrada inmediata al fader lineal de canal (parche externo virtual)',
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
        label: `CH ${ch} · Post-Fader`,
        signalPositionDescription: 'Después del fader de canal y antes de asignación PAN/BUS',
        channelFormat: 'mono',
        availableInSignalPath: true,
        physicalHardwareJack: false,
        virtualExternal: true,
      },
      {
        id: `ch-${ch}:pre-record-bus`,
        location: 'pre-record-bus',
        scope: 'channel',
        scopeIndex: ch,
        label: `CH ${ch} · Pre-Bus Grabación`,
        signalPositionDescription: 'Punto de parche virtual post-fader antes del bus de cinta',
        channelFormat: 'mono',
        availableInSignalPath: true,
        physicalHardwareJack: false,
        virtualExternal: true,
      }
    );

    points.push({
      id: `tape-${ch}:tape-playback`,
      location: 'tape-playback',
      scope: 'tape-track',
      scopeIndex: ch,
      label: `PISTA ${ch} · TAPE OUT`,
      signalPositionDescription: 'Salida directa TAPE OUT post-Dolby B Decoder de pista en cinta (4 decoders independientes)',
      channelFormat: 'mono',
      availableInSignalPath: true,
      physicalHardwareJack: true,
      virtualExternal: false,
    });
  }

  points.push(
    {
      id: 'machine-aux-bus:aux-bus',
      location: 'aux-bus',
      scope: 'auxiliary-bus',
      label: 'AUX Hardware 144',
      signalPositionDescription: 'Bucle AUX físico del CATE 144',
      channelFormat: 'mono',
      availableInSignalPath: true,
      physicalHardwareJack: true,
      virtualExternal: false,
    },
    {
      id: 'master:master-bus',
      location: 'master-bus',
      scope: 'master',
      label: 'MASTER LINE OUT L/R',
      signalPositionDescription: 'Salida Master estéreo (parche externo sobre LINE OUT)',
      channelFormat: 'stereo',
      availableInSignalPath: true,
      physicalHardwareJack: true,
      virtualExternal: true,
    }
  );

  return points;
}

export const TEAC_144_CAPABILITIES: MachineCapabilityProfile = {
  machineId: 'teac-144',
  displayName: 'CATE 144 Portastudio (1979)',
  releaseYear: 1979,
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
      '4 canales de consola + 4 pistas físicas unidireccionales (máx. 2 pistas grabables simultáneamente en modo Sync).',
  },
  supportedCassetteFormats: ['tascam-244-special-4-track'],
  maxSimultaneousRecordings: {
    sync: 2,
    'four-channel': 2, // Historical 144 hardware limitation: max 2 simultaneous record tracks!
  },
  machineBuses: TEAC_144_MACHINE_BUSES,
  insertionPoints: buildTeac144InsertionPoints(),
};

export class Teac144Machine implements Machine {
  public readonly capabilities = TEAC_144_CAPABILITIES;

  public getMaxSimultaneousRecordings(mode: RecordingMode, availablePhysicalInputs: number): number {
    const machineCap = this.capabilities.maxSimultaneousRecordings[mode];
    return Math.max(0, Math.min(machineCap, Math.floor(availablePhysicalInputs)));
  }
}
