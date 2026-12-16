import {
  InsertionPointLocation,
  MachineId,
} from '../machines/Machine';

export type SignalChannelFormat = 'mono' | 'stereo';

export type ChannelConversionMode =
  | 'auto'
  | 'mono-to-stereo-pan'
  | 'stereo-to-mono-sum'
  | 'left-only'
  | 'right-only';

export type RoutingConnectionType = 'insert' | 'send' | 'return' | 'bus' | 'output';

export type RoutingSignalType =
  | 'audio'
  | 'insert-chain'
  | 'aux-feed'
  | 'fx-return'
  | 'bus-sum'
  | 'master-feed';

export type BusCategory = 'machine' | 'auxiliary' | 'subgroup' | 'fx';

export type RoutingNodeKind =
  | 'input'
  | 'channel'
  | 'tape-track'
  | 'insert-point'
  | 'aux-send'
  | 'bus'
  | 'fx-return'
  | 'master'
  | 'output';

export interface RoutingNodeDescriptor {
  readonly id: string;
  readonly kind: RoutingNodeKind;
  readonly label: string;
  readonly channelFormat: SignalChannelFormat;
  readonly busCategory?: BusCategory;
  readonly virtualExternal: boolean;
  readonly machineInsertionLocation?: InsertionPointLocation;
  readonly physicalHardware?: boolean;
}

export interface ProcessorRackSlotConfig {
  id: string;
  label: string;
  /** Registry-decoupled processor type identifier. */
  processorType: string;
  bypassed: boolean;
  params: Record<string, number>;
  /** Saved independent parameters when a CASE Reel Tape Machines instance joins an occupied VTM group. */
  reelTapeIndependentBackup?: Record<string, number>;
}

export interface UniversalBusConfig {
  id: string;
  label: string;
  category: BusCategory;
  channelFormat: SignalChannelFormat;
  /** Optional recordable tape track (1..N). Null means no tape track is consumed! */
  assignToRecordTrack: number | null;
  targetNodeId: string; // e.g., 'master-bus', 'fx-bus-1', 'return-1', etc.
  gain: number; // 0..1.5
  pan: number; // -1..1
  muted: boolean;
  chainBypassed?: boolean;
  insertSlotIds: string[];
  virtualExternal: boolean;
}

export interface UniversalReturnChannelConfig {
  id: string;
  label: string;
  sourceBusId: string;
  destinationNodeId: string; // e.g. 'master-bus', subgroup, or another bus (cycle-checked)
  channelFormat: SignalChannelFormat;
  volume: number; // 0..1.5
  pan: number; // -1..1
  mute: boolean;
  solo: boolean;
  chainBypassed?: boolean;
  insertSlotIds: string[];
}

export type SendInsertTap = 'pre-insert' | 'post-fx1' | 'post-fx2' | 'post-insert';

export interface RoutingConnectionParams {
  gain: number; // 0..1.5
  pan: number; // -1..1
  preFader?: boolean;
  insertTap?: SendInsertTap;
  wetMix?: number;
}

export interface RoutingConnection {
  id: string;
  type: RoutingConnectionType;
  sourceNodeId: string;
  destinationNodeId: string;
  signalType: RoutingSignalType;
  channelFormat: SignalChannelFormat;
  conversionMode: ChannelConversionMode;
  enabled: boolean;
  chainBypassed?: boolean;
  virtualExternal: boolean;
  params: RoutingConnectionParams;
  processorSlotIds?: string[];
}

export interface UniversalRoutingGraphConfig {
  machineId: MachineId;
  processorSlots: ProcessorRackSlotConfig[];
  buses: UniversalBusConfig[];
  returns: UniversalReturnChannelConfig[];
  connections: RoutingConnection[];
  outputConfig?: RoutingEngineOutputConfig;
  /** Persistent state for CASE Reel Tape Machines VTM 8-group linking (keys '1'..'8'). */
  reelTapeGroups?: Record<string, Record<string, number>>;
}

export interface RoutingEngineOutputConfig {
  printReturnsToMixdown: boolean;
  printMasterInsertsToMixdown: boolean;
  printChannelInsertsToRecord: boolean;
}

export function createDefaultRoutingOutputConfig(): RoutingEngineOutputConfig {
  return {
    printReturnsToMixdown: true,
    printMasterInsertsToMixdown: true,
    printChannelInsertsToRecord: true,
  };
}

export function cloneUniversalRoutingConfig(
  src: UniversalRoutingGraphConfig
): UniversalRoutingGraphConfig {
  const processorSlots: ProcessorRackSlotConfig[] = new Array(src.processorSlots.length);
  for (let i = 0; i < src.processorSlots.length; i++) {
    const s = src.processorSlots[i];
    processorSlots[i] = {
      id: s.id,
      label: s.label,
      processorType: s.processorType,
      bypassed: s.bypassed,
      params: { ...s.params },
      ...(s.reelTapeIndependentBackup
        ? { reelTapeIndependentBackup: { ...s.reelTapeIndependentBackup } }
        : {}),
    };
  }

  const buses: UniversalBusConfig[] = new Array(src.buses.length);
  for (let i = 0; i < src.buses.length; i++) {
    const b = src.buses[i];
    buses[i] = {
      ...b,
      insertSlotIds: b.insertSlotIds.slice(),
    };
  }

  const returns: UniversalReturnChannelConfig[] = new Array(src.returns.length);
  for (let i = 0; i < src.returns.length; i++) {
    const r = src.returns[i];
    returns[i] = {
      ...r,
      insertSlotIds: r.insertSlotIds.slice(),
    };
  }

  const connections: RoutingConnection[] = new Array(src.connections.length);
  for (let i = 0; i < src.connections.length; i++) {
    const c = src.connections[i];
    connections[i] = {
      ...c,
      params: { ...c.params },
      processorSlotIds: c.processorSlotIds ? c.processorSlotIds.slice() : undefined,
    };
  }

  const cloned: UniversalRoutingGraphConfig = {
    machineId: src.machineId,
    processorSlots,
    buses,
    returns,
    connections,
  };
  if (src.outputConfig) {
    cloned.outputConfig = {
      printReturnsToMixdown: src.outputConfig.printReturnsToMixdown !== false,
      printMasterInsertsToMixdown: src.outputConfig.printMasterInsertsToMixdown !== false,
      printChannelInsertsToRecord: src.outputConfig.printChannelInsertsToRecord !== false,
    };
  }
  if (src.reelTapeGroups) {
    const copiedGroups: Record<string, Record<string, number>> = {};
    for (const gk of Object.keys(src.reelTapeGroups)) {
      const val = src.reelTapeGroups[gk];
      if (val && typeof val === 'object') {
        copiedGroups[gk] = { ...val };
      }
    }
    cloned.reelTapeGroups = copiedGroups;
  }
  return cloned;
}
