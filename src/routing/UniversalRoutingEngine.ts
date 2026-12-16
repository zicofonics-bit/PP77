import { scaleExpAlphaFrom48k } from '../audio/AudioStandard';
import {
  DspProcessorInstance,
  DspProcessorRegistry,
  StereoSamplePair,
  universalProcessorRegistry,
} from '../dsp/effects/ProcessorRegistry';
import {
  ensureBuiltinUniversalProcessorsRegistered,
  type UniversalProcessorType,
} from '../dsp/effects/UniversalProcessorCatalog';
import { MachineCapabilityProfile } from '../machines/Machine';
import { TASCAM_244_CAPABILITIES } from '../machines/tascam244/Tascam244Config';
import { sanitizeRoutingGraph, validateRoutingConnection } from './RoutingGraphValidator';
import {
  ChannelConversionMode,
  cloneUniversalRoutingConfig,
  ProcessorRackSlotConfig,
  RoutingConnection,
  RoutingEngineOutputConfig,
  RoutingNodeDescriptor,
  SendInsertTap,
  SignalChannelFormat,
  UniversalBusConfig,
  UniversalReturnChannelConfig,
  UniversalRoutingGraphConfig,
} from './UniversalRoutingTypes';

const MAX_PDC_DELAY_SAMPLES = 2048;

/**
 * Pre-allocated ring-buffer delay line for parallel path latency compensation (PDC).
 */
class StereoDelayCompensator {
  private readonly maxSamples: number;
  private bufL: Float32Array | null = null;
  private bufR: Float32Array | null = null;
  private writeIdx = 0;
  private delaySamples = 0;
  private pendingSamplesRemaining = 0;

  constructor(maxSamples = MAX_PDC_DELAY_SAMPLES) {
    this.maxSamples = maxSamples;
  }

  public setDelaySamples(samples: number): void {
    const clamped = Math.max(0, Math.min(this.maxSamples - 1, Math.round(samples)));
    if (clamped === this.delaySamples) {
      if (clamped === 0) {
        this.pendingSamplesRemaining = 0;
      }
      return;
    }
    this.delaySamples = clamped;
    if (clamped === 0) {
      this.bufL = null;
      this.bufR = null;
      this.writeIdx = 0;
      this.pendingSamplesRemaining = 0;
    } else if (!this.bufL || !this.bufR) {
      this.bufL = new Float32Array(this.maxSamples);
      this.bufR = new Float32Array(this.maxSamples);
      this.writeIdx = 0;
      this.pendingSamplesRemaining = 0;
    }
  }

  public getDelaySamples(): number {
    return this.delaySamples;
  }

  public hasAllocatedBuffers(): boolean {
    return this.bufL !== null && this.bufR !== null;
  }

  public reset(): void {
    if (this.bufL) this.bufL.fill(0);
    if (this.bufR) this.bufR.fill(0);
    this.writeIdx = 0;
    this.pendingSamplesRemaining = 0;
  }

  public isSettled(): boolean {
    return this.delaySamples === 0 || this.pendingSamplesRemaining === 0;
  }

  public process(inL: number, inR: number, out: StereoSamplePair): void {
    if (this.delaySamples === 0 || !this.bufL || !this.bufR) {
      out.left = inL;
      out.right = inR;
      return;
    }
    if (inL !== 0 || inR !== 0) {
      this.pendingSamplesRemaining = this.delaySamples;
    } else if (this.pendingSamplesRemaining > 0) {
      this.pendingSamplesRemaining--;
    }
    const len = this.bufL.length;
    this.bufL[this.writeIdx] = inL;
    this.bufR[this.writeIdx] = inR;
    let readIdx = this.writeIdx - this.delaySamples;
    if (readIdx < 0) readIdx += len;
    out.left = this.bufL[readIdx];
    out.right = this.bufR[readIdx];
    this.writeIdx = (this.writeIdx + 1) % len;
  }
}

/**
 * Safety limiter against NaN/Inf and runaway summing gain (> +25 dB above 0 VU)
 * while remaining 100% transparent across normal analog studio headroom.
 */
export function applyStabilityGuard(x: number): number {
  if (!Number.isFinite(x)) return 0;
  const knee = 1.8;
  const ceil = 2.5;
  const ax = Math.abs(x);
  if (ax <= knee) return x;
  return Math.sign(x) * (knee + (ceil - knee) * Math.tanh((ax - knee) / (ceil - knee)));
}

/**
 * Explicit mono <-> stereo channel format conversion (Spec Section 1).
 */
export function convertChannelFormat(
  inL: number,
  inR: number,
  sourceFormat: SignalChannelFormat,
  targetFormat: SignalChannelFormat,
  conversionMode: ChannelConversionMode,
  pan: number,
  out: StereoSamplePair
): void {
  if (sourceFormat === 'mono' && targetFormat === 'mono') {
    out.left = inL;
    out.right = inL;
    return;
  }

  if (sourceFormat === 'mono' && targetFormat === 'stereo') {
    if (conversionMode === 'left-only') {
      out.left = inL;
      out.right = 0;
      return;
    }
    if (conversionMode === 'right-only') {
      out.left = 0;
      out.right = inL;
      return;
    }
    const clampedPan = Math.max(-1, Math.min(1, pan));
    const angle = ((clampedPan + 1) * Math.PI) / 4;
    out.left = inL * Math.cos(angle);
    out.right = inL * Math.sin(angle);
    return;
  }

  if (sourceFormat === 'stereo' && targetFormat === 'mono') {
    let mono: number;
    if (conversionMode === 'left-only') mono = inL;
    else if (conversionMode === 'right-only') mono = inR;
    else mono = 0.5 * (inL + inR);
    out.left = mono;
    out.right = mono;
    return;
  }

  if (conversionMode === 'left-only') {
    out.left = inL;
    out.right = 0;
  } else if (conversionMode === 'right-only') {
    out.left = 0;
    out.right = inR;
  } else if (Math.abs(pan) > 0.005) {
    const clampedPan = Math.max(-1, Math.min(1, pan));
    const angle = ((clampedPan + 1) * Math.PI) / 4;
    const gL = Math.cos(angle) * Math.SQRT2;
    const gR = Math.sin(angle) * Math.SQRT2;
    out.left = inL * gL;
    out.right = inR * gR;
  } else {
    out.left = inL;
    out.right = inR;
  }
}

export function createDefaultUniversalRoutingConfig(
  profile: MachineCapabilityProfile = TASCAM_244_CAPABILITIES,
  registry: DspProcessorRegistry = universalProcessorRegistry
): UniversalRoutingGraphConfig {
  const processorSlots: ProcessorRackSlotConfig[] = [
    {
      id: 'slot-fx1-reverb',
      label: 'Sin efecto (Bypass)',
      processorType: 'bypass',
      bypassed: true,
      params: {},
    },
    {
      id: 'slot-fx2-delay',
      label: 'Sin efecto (Bypass)',
      processorType: 'bypass',
      bypassed: true,
      params: {},
    },
    {
      id: 'slot-sub1-comp',
      label: 'Rack 3 · Compresor Óptico Bus',
      processorType: 'opto-compressor',
      bypassed: true,
      params: registry.getDefaultParams('opto-compressor'),
    },
    {
      id: 'slot-master-eq',
      label: 'Rack 4 · EQ Master 2 Bandas',
      processorType: 'parametric-bus-eq',
      bypassed: true,
      params: registry.getDefaultParams('parametric-bus-eq'),
    },
    {
      id: 'slot-master-sat',
      label: 'Rack 5 · CASE Reel Tape Machines',
      processorType: 'case-reel-tape',
      bypassed: true,
      params: registry.getDefaultParams('case-reel-tape'),
    },
    {
      id: 'slot-master-3',
      label: 'Sin efecto (Bypass)',
      processorType: 'bypass',
      bypassed: true,
      params: {},
    },
  ];

  for (let ch = 1; ch <= profile.channelCount; ch++) {
    processorSlots.push(
      {
        id: `slot-ch${ch}-access`,
        label: `CH ${ch} · Insert Input`,
        processorType: 'bypass',
        bypassed: false,
        params: {},
      },
      {
        id: `slot-ch${ch}-posteq-1`,
        label: `CH ${ch} · Insert Post EQ 1`,
        processorType: 'bypass',
        bypassed: false,
        params: {},
      },
      {
        id: `slot-ch${ch}-posteq-2`,
        label: `CH ${ch} · Insert Post EQ 2`,
        processorType: 'bypass',
        bypassed: false,
        params: {},
      }
    );
  }

  const buses: UniversalBusConfig[] = [
    ...profile.machineBuses.map((mb) => ({
      id: mb.id,
      label: mb.label,
      category: 'machine' as const,
      channelFormat: mb.channelFormat,
      assignToRecordTrack: null,
      targetNodeId: 'master-bus',
      gain: 1,
      pan: 0,
      muted: false,
      chainBypassed: false,
      insertSlotIds: [],
      virtualExternal: false,
    })),
    {
      id: 'aux-bus-1',
      label: 'AUX BUS A (Universal)',
      category: 'auxiliary',
      channelFormat: 'stereo',
      assignToRecordTrack: null,
      targetNodeId: 'fx-bus-1',
      gain: 1,
      pan: 0,
      muted: false,
      chainBypassed: false,
      insertSlotIds: [],
      virtualExternal: true,
    },
    {
      id: 'subgroup-1',
      label: 'SUBGRUPO A (Estéreo)',
      category: 'subgroup',
      channelFormat: 'stereo',
      assignToRecordTrack: null,
      targetNodeId: 'master-bus',
      gain: 1,
      pan: 0,
      muted: false,
      chainBypassed: false,
      insertSlotIds: ['slot-sub1-comp'],
      virtualExternal: true,
    },
    {
      id: 'fx-bus-1',
      label: 'FX BUS 1 (Reverb Compartida)',
      category: 'fx',
      channelFormat: 'stereo',
      assignToRecordTrack: null,
      targetNodeId: 'return-1',
      gain: 1,
      pan: 0,
      muted: false,
      chainBypassed: false,
      insertSlotIds: ['slot-fx1-reverb'],
      virtualExternal: true,
    },
    {
      id: 'fx-bus-2',
      label: 'FX BUS 2 (Delay Compartido)',
      category: 'fx',
      channelFormat: 'stereo',
      assignToRecordTrack: null,
      targetNodeId: 'return-2',
      gain: 1,
      pan: 0,
      muted: false,
      chainBypassed: false,
      insertSlotIds: ['slot-fx2-delay'],
      virtualExternal: true,
    },
  ];

  const returns: UniversalReturnChannelConfig[] = [
    {
      id: 'return-1',
      label: 'RTN 1 · Reverb',
      sourceBusId: 'fx-bus-1',
      destinationNodeId: 'master-bus',
      channelFormat: 'stereo',
      volume: 0,
      pan: 0,
      mute: false,
      solo: false,
      chainBypassed: false,
      insertSlotIds: [],
    },
    {
      id: 'return-2',
      label: 'RTN 2 · Delay',
      sourceBusId: 'fx-bus-2',
      destinationNodeId: 'master-bus',
      channelFormat: 'stereo',
      volume: 0,
      pan: 0,
      mute: false,
      solo: false,
      chainBypassed: false,
      insertSlotIds: [],
    },
  ];

  const connections: RoutingConnection[] = [];

  for (let ch = 1; ch <= profile.channelCount; ch++) {
    connections.push(
      {
        id: `conn-insert-ch${ch}-post-preamp`,
        type: 'insert',
        sourceNodeId: `ch-${ch}:post-preamp`,
        destinationNodeId: `ch-${ch}:post-preamp`,
        signalType: 'insert-chain',
        channelFormat: 'mono',
        conversionMode: 'auto',
        enabled: true,
        chainBypassed: false,
        virtualExternal: false,
        params: { gain: 1, pan: 0 },
        processorSlotIds: [`slot-ch${ch}-access`],
      },
      {
        id: `conn-insert-ch${ch}-post-eq`,
        type: 'insert',
        sourceNodeId: `ch-${ch}:post-eq`,
        destinationNodeId: `ch-${ch}:post-eq`,
        signalType: 'insert-chain',
        channelFormat: 'mono',
        conversionMode: 'auto',
        enabled: true,
        chainBypassed: false,
        virtualExternal: true,
        params: { gain: 1, pan: 0 },
        processorSlotIds: [`slot-ch${ch}-posteq-1`, `slot-ch${ch}-posteq-2`],
      }
    );
  }

  connections.push(
    {
      id: 'conn-send-machine-aux-fx1',
      type: 'send',
      sourceNodeId: 'machine-aux-send',
      destinationNodeId: 'fx-bus-1',
      signalType: 'aux-feed',
      channelFormat: 'stereo',
      conversionMode: 'auto',
      enabled: false,
      virtualExternal: true,
      params: { gain: 1.0, pan: 0, preFader: false, insertTap: 'post-insert' },
    },
    {
      id: 'conn-send-machine-aux-fx2',
      type: 'send',
      sourceNodeId: profile.machineBuses.some((b) => b.id === 'machine-aux-bus-2')
        ? 'machine-aux-2-send'
        : 'machine-aux-send',
      destinationNodeId: 'fx-bus-2',
      signalType: 'aux-feed',
      channelFormat: 'stereo',
      conversionMode: 'auto',
      enabled: false,
      virtualExternal: true,
      params: { gain: 0.75, pan: 0, preFader: false, insertTap: 'post-insert' },
    },
    {
      id: 'conn-insert-master',
      type: 'insert',
      sourceNodeId: 'master:master-bus',
      destinationNodeId: 'master:master-bus',
      signalType: 'insert-chain',
      channelFormat: 'stereo',
      conversionMode: 'auto',
      enabled: true,
      chainBypassed: false,
      virtualExternal: true,
      params: { gain: 1, pan: 0 },
      processorSlotIds: ['slot-master-eq', 'slot-master-sat', 'slot-master-3'],
    },
    {
      id: 'conn-return-1-master',
      type: 'return',
      sourceNodeId: 'return-1',
      destinationNodeId: 'master-bus',
      signalType: 'fx-return',
      channelFormat: 'stereo',
      conversionMode: 'auto',
      enabled: true,
      virtualExternal: true,
      params: { gain: 1, pan: 0 },
    },
    {
      id: 'conn-return-2-master',
      type: 'return',
      sourceNodeId: 'return-2',
      destinationNodeId: 'master-bus',
      signalType: 'fx-return',
      channelFormat: 'stereo',
      conversionMode: 'auto',
      enabled: true,
      virtualExternal: true,
      params: { gain: 1, pan: 0 },
    },
    {
      id: 'conn-output-line',
      type: 'output',
      sourceNodeId: 'master-bus',
      destinationNodeId: 'output-line',
      signalType: 'master-feed',
      channelFormat: 'stereo',
      conversionMode: 'auto',
      enabled: true,
      virtualExternal: false,
      params: { gain: 1, pan: 0 },
    },
    {
      id: 'conn-output-offline',
      type: 'output',
      sourceNodeId: 'master-bus',
      destinationNodeId: 'output-offline-render',
      signalType: 'master-feed',
      channelFormat: 'stereo',
      conversionMode: 'auto',
      enabled: true,
      virtualExternal: false,
      params: { gain: 1, pan: 0 },
    }
  );

  return {
    machineId: profile.machineId,
    processorSlots,
    buses,
    returns,
    connections,
  };
}

/**
 * Ensures any routing graph (including sessions saved before the 3-insert architecture)
 * exposes 1 INSERT INPUT (post-preamp) + 2 independent INSERT POST EQ (post-eq) slots per channel.
 */
export function ensureThreeChannelInsertSlots(
  config: UniversalRoutingGraphConfig,
  profile: MachineCapabilityProfile = TASCAM_244_CAPABILITIES,
  registry: DspProcessorRegistry = universalProcessorRegistry
): UniversalRoutingGraphConfig {
  const ensureSlot = (slotId: string, label: string) => {
    let slot = config.processorSlots.find((s) => s.id === slotId);
    if (!slot) {
      slot = {
        id: slotId,
        label,
        processorType: 'bypass',
        bypassed: false,
        params: registry.getDefaultParams('bypass'),
      };
      config.processorSlots.push(slot);
    }
    return slot;
  };

  for (let ch = 1; ch <= profile.channelCount; ch++) {
    // 1. INSERT INPUT (ch-${ch}:post-preamp)
    const inputSlotId = `slot-ch${ch}-access`;
    ensureSlot(inputSlotId, `CH ${ch} · Insert Input`);
    const postPreampId = `ch-${ch}:post-preamp`;
    let inConn = config.connections.find(
      (c) => c.type === 'insert' && c.sourceNodeId === postPreampId
    );
    if (!inConn) {
      inConn = {
        id: `conn-insert-ch${ch}-post-preamp`,
        type: 'insert',
        sourceNodeId: postPreampId,
        destinationNodeId: postPreampId,
        signalType: 'insert-chain',
        channelFormat: 'mono',
        conversionMode: 'auto',
        enabled: true,
        chainBypassed: false,
        virtualExternal: false,
        params: { gain: 1, pan: 0 },
        processorSlotIds: [inputSlotId],
      };
      config.connections.push(inConn);
    } else {
      if (!inConn.processorSlotIds || inConn.processorSlotIds.length === 0) {
        inConn.processorSlotIds = [inputSlotId];
      }
      inConn.enabled = true;
    }

    // 2 & 3. INSERT POST EQ 1 & INSERT POST EQ 2 (ch-${ch}:post-eq)
    const pe1Id = `slot-ch${ch}-posteq-1`;
    const pe2Id = `slot-ch${ch}-posteq-2`;
    const postEqId = `ch-${ch}:post-eq`;
    let postEqConn = config.connections.find(
      (c) => c.type === 'insert' && c.sourceNodeId === postEqId
    );
    if (!postEqConn) {
      ensureSlot(pe1Id, `CH ${ch} · Insert Post EQ 1`);
      ensureSlot(pe2Id, `CH ${ch} · Insert Post EQ 2`);
      postEqConn = {
        id: `conn-insert-ch${ch}-post-eq`,
        type: 'insert',
        sourceNodeId: postEqId,
        destinationNodeId: postEqId,
        signalType: 'insert-chain',
        channelFormat: 'mono',
        conversionMode: 'auto',
        enabled: true,
        chainBypassed: false,
        virtualExternal: true,
        params: { gain: 1, pan: 0 },
        processorSlotIds: [pe1Id, pe2Id],
      };
      config.connections.push(postEqConn);
    } else {
      if (!postEqConn.processorSlotIds) postEqConn.processorSlotIds = [];
      postEqConn.processorSlotIds = postEqConn.processorSlotIds.filter((sid) =>
        config.processorSlots.some((s) => s.id === sid)
      );
      if (postEqConn.processorSlotIds.length === 0) {
        ensureSlot(pe1Id, `CH ${ch} · Insert Post EQ 1`);
        ensureSlot(pe2Id, `CH ${ch} · Insert Post EQ 2`);
        postEqConn.processorSlotIds = [pe1Id, pe2Id];
      } else if (postEqConn.processorSlotIds.length === 1) {
        const fallbackId = postEqConn.processorSlotIds[0] === pe2Id ? pe1Id : pe2Id;
        ensureSlot(
          fallbackId,
          fallbackId === pe1Id ? `CH ${ch} · Insert Post EQ 1` : `CH ${ch} · Insert Post EQ 2`
        );
        postEqConn.processorSlotIds.push(fallbackId);
      } else if (postEqConn.processorSlotIds.length > 2) {
        postEqConn.processorSlotIds = postEqConn.processorSlotIds.slice(0, 2);
      }
      postEqConn.enabled = true;
    }
  }

  // 4. Ensure 3 stereo/mastering slots on Master L/R (`master:master-bus`)
  const defaultMasterSpecs: ReadonlyArray<{
    id: string;
    label: string;
    processorType: UniversalProcessorType;
  }> = [
    {
      id: 'slot-master-eq',
      label: 'Rack 4 · EQ Master 2 Bandas',
      processorType: 'parametric-bus-eq',
    },
    {
      id: 'slot-master-sat',
      label: 'Rack 5 · CASE Reel Tape Machines',
      processorType: 'case-reel-tape',
    },
    {
      id: 'slot-master-3',
      label: 'Sin efecto (Bypass)',
      processorType: 'bypass',
    },
  ];

  const ensureMasterSlot = (spec: {
    id: string;
    label: string;
    processorType: UniversalProcessorType;
  }) => {
    let slot = config.processorSlots.find((s) => s.id === spec.id);
    if (!slot) {
      slot = {
        id: spec.id,
        label: spec.label,
        processorType: spec.processorType,
        bypassed: true,
        params:
          spec.processorType === 'bypass'
            ? {}
            : registry.getDefaultParams(spec.processorType),
      };
      config.processorSlots.push(slot);
    }
    return slot;
  };

  let masterConn = config.connections.find(
    (c) => c.type === 'insert' && c.sourceNodeId === 'master:master-bus'
  );
  if (!masterConn) {
    for (const spec of defaultMasterSpecs) {
      ensureMasterSlot(spec);
    }
    masterConn = {
      id: 'conn-insert-master',
      type: 'insert',
      sourceNodeId: 'master:master-bus',
      destinationNodeId: 'master:master-bus',
      signalType: 'insert-chain',
      channelFormat: 'stereo',
      conversionMode: 'auto',
      enabled: true,
      chainBypassed: false,
      virtualExternal: true,
      params: { gain: 1, pan: 0 },
      processorSlotIds: defaultMasterSpecs.map((s) => s.id),
    };
    config.connections.push(masterConn);
  } else {
    if (!masterConn.processorSlotIds) masterConn.processorSlotIds = [];
    masterConn.processorSlotIds = masterConn.processorSlotIds.filter((sid) =>
      config.processorSlots.some((s) => s.id === sid)
    );
    for (const spec of defaultMasterSpecs) {
      if (masterConn.processorSlotIds.length >= 3) break;
      if (!masterConn.processorSlotIds.includes(spec.id)) {
        ensureMasterSlot(spec);
        masterConn.processorSlotIds.push(spec.id);
      }
    }
    masterConn.enabled = true;
  }

  return config;
}

export function buildRoutingNodesForMachine(
  profile: MachineCapabilityProfile,
  config: UniversalRoutingGraphConfig
): RoutingNodeDescriptor[] {
  const nodes: RoutingNodeDescriptor[] = [];

  for (let ch = 1; ch <= profile.channelCount; ch++) {
    nodes.push(
      {
        id: `in-${ch}`,
        kind: 'input',
        label: `Entrada Física ${ch}`,
        channelFormat: 'mono',
        virtualExternal: false,
        physicalHardware: true,
      },
      {
        id: `ch-${ch}`,
        kind: 'channel',
        label: `Canal ${ch}`,
        channelFormat: 'mono',
        virtualExternal: false,
        physicalHardware: true,
      }
    );
  }

  for (let t = 1; t <= profile.trackCount; t++) {
    nodes.push({
      id: `tape-${t}`,
      kind: 'tape-track',
      label: `Pista Cinta ${t}`,
      channelFormat: 'mono',
      virtualExternal: false,
      physicalHardware: true,
    });
  }

  for (const ip of profile.insertionPoints) {
    if (!ip.availableInSignalPath) continue;
    nodes.push({
      id: ip.id,
      kind: 'insert-point',
      label: ip.label,
      channelFormat: ip.channelFormat,
      virtualExternal: ip.virtualExternal,
      machineInsertionLocation: ip.location,
      physicalHardware: ip.physicalHardwareJack,
    });
  }

  nodes.push({
    id: 'machine-aux-send',
    kind: 'aux-send',
    label: 'AUX 1 SEND Consola',
    channelFormat: 'stereo',
    virtualExternal: false,
    physicalHardware: true,
  });

  if (profile.machineBuses.some((b) => b.id === 'machine-aux-bus-2')) {
    nodes.push({
      id: 'machine-aux-2-send',
      kind: 'aux-send',
      label: 'AUX 2 / EFF 2 SEND Consola',
      channelFormat: 'stereo',
      virtualExternal: false,
      physicalHardware: true,
    });
  }

  for (const bus of config.buses) {
    nodes.push({
      id: bus.id,
      kind: 'bus',
      label: bus.label,
      channelFormat: bus.channelFormat,
      busCategory: bus.category,
      virtualExternal: bus.virtualExternal,
      physicalHardware: bus.category === 'machine',
    });
  }

  for (const ret of config.returns) {
    nodes.push({
      id: ret.id,
      kind: 'fx-return',
      label: ret.label,
      channelFormat: ret.channelFormat,
      virtualExternal: true,
      physicalHardware: false,
    });
  }

  nodes.push(
    {
      id: 'master-bus',
      kind: 'master',
      label: 'Bus Master L/R',
      channelFormat: 'stereo',
      virtualExternal: false,
      physicalHardware: true,
    },
    {
      id: 'output-line',
      kind: 'output',
      label: 'Salida Física LINE OUT L/R',
      channelFormat: 'stereo',
      virtualExternal: false,
      physicalHardware: true,
    },
    {
      id: 'output-phones',
      kind: 'output',
      label: 'Monitorización PHONES',
      channelFormat: 'stereo',
      virtualExternal: false,
      physicalHardware: true,
    },
    {
      id: 'output-offline-render',
      kind: 'output',
      label: 'Render Offline / Mixdown WAV',
      channelFormat: 'stereo',
      virtualExternal: false,
      physicalHardware: false,
    }
  );

  return nodes;
}

export function canBusAssignToRecordTrack(
  profile: MachineCapabilityProfile,
  bus: UniversalBusConfig,
  allBuses: readonly UniversalBusConfig[],
  targetTrack: number | null
): { allowed: boolean; reason?: string } {
  if (targetTrack === null) return { allowed: true };
  if (targetTrack < 1 || targetTrack > profile.trackCount) {
    return {
      allowed: false,
      reason: `Pista ${targetTrack} fuera del rango físico de ${profile.displayName} (1–${profile.trackCount}).`,
    };
  }

  if (bus.category === 'machine') {
    const machineDef = profile.machineBuses.find((b) => b.id === bus.id);
    if (machineDef && !machineDef.recordAssignableTracks.includes(targetTrack)) {
      return {
        allowed: false,
        reason: `${bus.label} no puede asignarse a Pista ${targetTrack} según el esquema de ${profile.displayName}.`,
      };
    }
  }

  const assignedTracks = new Set<number>([targetTrack]);
  for (const other of allBuses) {
    if (other.id !== bus.id && other.assignToRecordTrack !== null) {
      assignedTracks.add(other.assignToRecordTrack);
    }
  }
  const maxAnyCap = Math.max(
    profile.maxSimultaneousRecordings.sync,
    profile.maxSimultaneousRecordings['four-channel']
  );
  if (assignedTracks.size > maxAnyCap) {
    return {
      allowed: false,
      reason: `${profile.displayName} admite un máximo físico de ${maxAnyCap} pistas grabables simultáneas (SYNC: ${profile.maxSimultaneousRecordings.sync}).`,
    };
  }

  return { allowed: true };
}

const IDLE_SILENCE_EPS = 1e-12;

interface ActivePointChainState {
  chain: DspProcessorInstance[];
  allowIdle: number;
  idleGrace: number;
  wakeState: number;
  silentCount: number;
}

const GLOBAL_IDX_MACHINE_BUS_L = 0;
const GLOBAL_IDX_MACHINE_BUS_R = 1;
const GLOBAL_IDX_MACHINE_AUX = 2;
const GLOBAL_IDX_MASTER = 3;
const GLOBAL_IDX_MACHINE_BUS_1 = 4;
const GLOBAL_IDX_MACHINE_BUS_2 = 5;
const GLOBAL_CHAIN_COUNT = 6;

const PASSIVE_ZERO_MEM_TYPES = new Set<string>([
  'bypass',
  'hpf-80hz',
  'warm-tilt',
  'parametric-bus-eq',
  'console-3band-eq',
  'svf-filter',
  'dod-fx25',
  'boss-ft2',
  'lovetone-meatball',
  'dod-fx13-gonkulator',
  'moog-mf102',
  'simple-compressor',
  'studio-compressor',
  'boss-cs3',
  'dod-fx84-milk-box',
  'opto-compressor',
  'soft-limiter',
  'brickwall-limiter',
  'noise-gate',
  'dynamic-expander',
  'tape-saturator',
  'geloso-g257-tube-amp',
  'line-transformer',
  'proco-rat',
  'boss-sd1',
  'boss-ds2',
  'boss-hm2',
  'ehx-russian-big-muff',
  'ehx-lpb1',
  'mxr-micro-amp',
  'marshall-shredmaster',
  'dod-fx69-grunge',
  'zvex-woolly-mammoth',
  'tube-overdrive',
  'analog-distortion',
  'vintage-fuzz',
  'boss-pn2',
  'univibe-hendrix',
  'tremolo-vibrato',
  'mono-tremolo',
  'stereo-imager',
]);

const PASSIVE_TAIL_TYPES = new Set<string>([
  'boss-ch1',
  'ehx-small-clone',
  'boss-bf3',
  'boss-ph3',
  'boss-vb2',
  'boss-dm2',
  'ibanez-ad9',
  'boss-dd3',
  'line6-dl4',
  'boss-rv3',
  'ehx-holy-grail',
  'yamaha-spx90',
  'alesis-midiverb2',
  'boss-oc2',
  'digitech-whammy',
  'ehx-pog',
  'boss-ps3',
  'boss-ps5',
  'stereo-chorus',
  'mono-chorus',
  'analog-flanger',
  'optical-phaser',
  'bbd-delay',
  'digital-pingpong-delay',
  'reverse-delay',
  'spring-reverb',
  'studio-plate-reverb',
  'reverse-reverb',
  'haas-spatializer',
]);

const CH_POINT_LOCATIONS = [
  'pre-preamp',
  'post-preamp',
  'pre-eq',
  'post-eq',
  'pre-fader',
  'post-fader',
  'pre-record-bus',
] as const;

export const MAX_ROUTING_CHANNELS = 12;
export const MAX_ROUTING_TRACKS = 12;
export const SOURCE_IDX_TAPE_BASE = 0;
export const SOURCE_IDX_IN_BASE = 12;
export const SOURCE_IDX_CH_BASE = 24;
export const SOURCE_IDX_BUS_L = 36;
export const SOURCE_IDX_BUS_R = 37;
export const SOURCE_IDX_AUX_1 = 38;
export const SOURCE_IDX_AUX_2 = 39;

const KNOWN_SOURCE_INDEX: Record<string, number> = {
  'tape-1': 0,
  'tape-2': 1,
  'tape-3': 2,
  'tape-4': 3,
  'tape-5': 4,
  'tape-6': 5,
  'tape-7': 6,
  'tape-8': 7,
  'tape-9': 8,
  'tape-10': 9,
  'tape-11': 10,
  'tape-12': 11,
  'in-1': 12,
  'in-2': 13,
  'in-3': 14,
  'in-4': 15,
  'in-5': 16,
  'in-6': 17,
  'in-7': 18,
  'in-8': 19,
  'in-9': 20,
  'in-10': 21,
  'in-11': 22,
  'in-12': 23,
  'ch-1': 24,
  'ch-2': 25,
  'ch-3': 26,
  'ch-4': 27,
  'ch-5': 28,
  'ch-6': 29,
  'ch-7': 30,
  'ch-8': 31,
  'ch-9': 32,
  'ch-10': 33,
  'ch-11': 34,
  'ch-12': 35,
  'machine-bus-l': 36,
  'machine-bus-r': 37,
  'machine-aux-send': 38,
  'machine-aux-2-send': 39,
};

interface CompiledSendConn {
  conn: RoutingConnection;
  smoothIdx: number;
  targetGain: number;
  destBusIdx: number; // -1 = master-bus, -2 = unmapped
  isPreFader: boolean;
  tapKind: 0 | 1 | 2; // 0 = 'pre-insert', 1 = 'post-fx1', 2 = 'post-fx2' | 'post-insert'
  dstFormat: SignalChannelFormat;
  convMode: ChannelConversionMode;
  panGtEps: boolean;
  panCos: number;
  panSin: number;
  panStereoCos: number;
  panStereoSin: number;
}

function normalizeSendTapKind(tap?: SendInsertTap): 0 | 1 | 2 {
  if (tap === 'pre-insert') return 0;
  if (tap === 'post-fx1') return 1;
  return 2;
}

function computePanTrig(pan: number): {
  panGtEps: boolean;
  panCos: number;
  panSin: number;
  panStereoCos: number;
  panStereoSin: number;
} {
  const clamped = Math.max(-1, Math.min(1, pan));
  const angle = ((clamped + 1) * Math.PI) / 4;
  const panCos = Math.cos(angle);
  const panSin = Math.sin(angle);
  return {
    panGtEps: Math.abs(pan) > 0.005,
    panCos,
    panSin,
    panStereoCos: panCos * Math.SQRT2,
    panStereoSin: panSin * Math.SQRT2,
  };
}

function applyCachedConversion(
  inL: number,
  inR: number,
  sourceFormat: SignalChannelFormat,
  targetFormat: SignalChannelFormat,
  conversionMode: ChannelConversionMode,
  panGtEps: boolean,
  panCos: number,
  panSin: number,
  panStereoCos: number,
  panStereoSin: number,
  out: StereoSamplePair
): void {
  if (sourceFormat === 'mono' && targetFormat === 'mono') {
    out.left = inL;
    out.right = inL;
    return;
  }

  if (sourceFormat === 'mono' && targetFormat === 'stereo') {
    if (conversionMode === 'left-only') {
      out.left = inL;
      out.right = 0;
      return;
    }
    if (conversionMode === 'right-only') {
      out.left = 0;
      out.right = inL;
      return;
    }
    out.left = inL * panCos;
    out.right = inL * panSin;
    return;
  }

  if (sourceFormat === 'stereo' && targetFormat === 'mono') {
    let mono: number;
    if (conversionMode === 'left-only') mono = inL;
    else if (conversionMode === 'right-only') mono = inR;
    else mono = 0.5 * (inL + inR);
    out.left = mono;
    out.right = mono;
    return;
  }

  if (conversionMode === 'left-only') {
    out.left = inL;
    out.right = 0;
  } else if (conversionMode === 'right-only') {
    out.left = 0;
    out.right = inR;
  } else if (panGtEps) {
    out.left = inL * panStereoCos;
    out.right = inR * panStereoSin;
  } else {
    out.left = inL;
    out.right = inR;
  }
}

/**
 * Pure TypeScript, zero-runtime-allocation Universal Audio Routing Engine.
 * Supports:
 * - Registry-decoupled DSP plugin instances (zero routing rewrites to add effects)
 * - Cycle/invalid connection sanitization
 * - Pre/post-insert & pre/post-fader sends
 * - Chain bypass, reordering, multiple instances
 * - Click-free ~12ms connection & mute/solo gain ramps
 * - Parallel Delay Compensation (PDC)
 * - Runaway feedback safety ceiling & resource pruning
 */
export class UniversalRoutingEngine {
  public readonly sampleRate: number;
  private readonly registry: DspProcessorRegistry;
  private profile: MachineCapabilityProfile;
  private config: UniversalRoutingGraphConfig;
  private lastWarnings: string[] = [];

  private readonly processorPool = new Map<string, DspProcessorInstance>();
  private readonly slotById = new Map<string, ProcessorRackSlotConfig>();
  private readonly slotByInstance = new Map<DspProcessorInstance, ProcessorRackSlotConfig>();
  private readonly activeSlotIdsScratch = new Set<string>();
  private readonly parallelFxSlotIdsScratch = new Set<string>();
  private readonly keptPoolIdsScratch = new Set<string>();
  private readonly insertChainsByPoint = new Map<string, DspProcessorInstance[]>();
  private readonly activeInsertChainsByPoint = new Map<string, DspProcessorInstance[]>();
  private readonly chainLatencyByPoint = new Map<string, number>();
  private readonly chainBypassedByPoint = new Map<string, boolean>();
  private readonly chPostEqSlotIds: Array<string[] | null> = new Array(MAX_ROUTING_CHANNELS).fill(
    null
  );
  private readonly sendConnsBySource = new Map<string, CompiledSendConn[]>();
  private readonly compiledConnById = new Map<string, CompiledSendConn>();
  private readonly busIndexById = new Map<string, number>();
  private readonly returnIndexById = new Map<string, number>();
  private graphEvalOrder: Array<{ kind: 'bus' | 'return'; idx: number }> = [];

  // Flat pre-indexed insert arrays (0 Map lookups in steady-state hot path)
  private hasAnyChInsert = false;
  private readonly flatChHasAny = new Uint8Array(MAX_ROUTING_CHANNELS);
  private readonly flatChHasPreEq = new Uint8Array(MAX_ROUTING_CHANNELS);
  private readonly flatChPointMask = new Uint8Array(MAX_ROUTING_CHANNELS);
  private readonly flatChChains: Array<DspProcessorInstance[] | null> = new Array(
    MAX_ROUTING_CHANNELS * 7
  ).fill(null);
  private readonly flatChPostEqSlot1: Array<DspProcessorInstance | null> = new Array(
    MAX_ROUTING_CHANNELS
  ).fill(null);
  private readonly flatChPostEqTail: Array<DspProcessorInstance[] | null> = new Array(
    MAX_ROUTING_CHANNELS
  ).fill(null);
  private readonly lastChPostFx1 = new Float64Array(MAX_ROUTING_CHANNELS);
  private readonly flatTapeChains: Array<DspProcessorInstance[] | null> = new Array(
    MAX_ROUTING_TRACKS
  ).fill(null);
  private flatMachineBusLChain: DspProcessorInstance[] | null = null;
  private flatMachineBusRChain: DspProcessorInstance[] | null = null;
  private flatMachineBus1Chain: DspProcessorInstance[] | null = null;
  private flatMachineBus2Chain: DspProcessorInstance[] | null = null;
  private flatMachineAuxChain: DspProcessorInstance[] | null = null;
  private flatMasterChain: DspProcessorInstance[] | null = null;
  private readonly flatSourceSends: Array<CompiledSendConn[] | null> = new Array(40).fill(null);

  // Idle-gating state for channel, post-eq split, tape, global, and point insert chains
  private readonly activePointStateByPoint = new Map<string, ActivePointChainState>();
  private activePointStateList: ActivePointChainState[] = [];
  private compiledConnList: CompiledSendConn[] = [];
  private masterInsertConn: RoutingConnection | null = null;
  private readonly chAllowIdleGate = new Uint8Array(MAX_ROUTING_CHANNELS * 7);
  private readonly chIdleGrace = new Int32Array(MAX_ROUTING_CHANNELS * 7);
  private readonly chWakeState = new Uint8Array(MAX_ROUTING_CHANNELS * 7);
  private readonly chSilentCount = new Int32Array(MAX_ROUTING_CHANNELS * 7);
  private readonly chPostEqSlot1AllowIdle = new Uint8Array(MAX_ROUTING_CHANNELS);
  private readonly chPostEqSlot1IdleGrace = new Int32Array(MAX_ROUTING_CHANNELS);
  private readonly chPostEqSlot1WakeState = new Uint8Array(MAX_ROUTING_CHANNELS);
  private readonly chPostEqSlot1SilentCount = new Int32Array(MAX_ROUTING_CHANNELS);
  private readonly chPostEqTailAllowIdle = new Uint8Array(MAX_ROUTING_CHANNELS);
  private readonly chPostEqTailIdleGrace = new Int32Array(MAX_ROUTING_CHANNELS);
  private readonly chPostEqTailWakeState = new Uint8Array(MAX_ROUTING_CHANNELS);
  private readonly chPostEqTailSilentCount = new Int32Array(MAX_ROUTING_CHANNELS);
  private readonly tapeAllowIdleGate = new Uint8Array(MAX_ROUTING_TRACKS);
  private readonly tapeIdleGrace = new Int32Array(MAX_ROUTING_TRACKS);
  private readonly tapeWakeState = new Uint8Array(MAX_ROUTING_TRACKS);
  private readonly tapeSilentCount = new Int32Array(MAX_ROUTING_TRACKS);
  private readonly globalAllowIdleGate = new Uint8Array(GLOBAL_CHAIN_COUNT);
  private readonly globalIdleGrace = new Int32Array(GLOBAL_CHAIN_COUNT);
  private readonly globalWakeState = new Uint8Array(GLOBAL_CHAIN_COUNT);
  private readonly globalSilentCount = new Int32Array(GLOBAL_CHAIN_COUNT);

  // Click-free gain rampers keyed by connection / bus / return id + flat Float64Arrays
  private readonly connGainSmooth = new Map<string, number>();
  private readonly busGainSmooth = new Map<string, number>();
  private readonly returnGainSmooth = new Map<string, number>();
  private connGainSmoothArr = new Float64Array(32);
  private busGainSmoothArr = new Float64Array(16);
  private returnGainSmoothArr = new Float64Array(16);
  private readonly rampAlpha: number;

  // Precomputed bus / return runtime tables
  private busTargetGains = new Float64Array(16);
  private busPanCos = new Float64Array(16);
  private busPanSin = new Float64Array(16);
  private busPanStereoCos = new Float64Array(16);
  private busPanStereoSin = new Float64Array(16);
  private busPanGtEps = new Uint8Array(16);
  private busActiveChains: Array<DspProcessorInstance[] | null> = new Array(16).fill(null);
  private busComps: Array<StereoDelayCompensator | null> = new Array(16).fill(null);
  private busAllowIdleGate = new Uint8Array(16);
  private busIdleGrace = new Int32Array(16);
  private busWakeState = new Uint8Array(16);
  private busSilentCount = new Int32Array(16);
  private busSuppressBypassedFx = new Uint8Array(16);
  private busTargetBusIdx = new Int32Array(16).fill(-2);
  private busOutSends: Array<CompiledSendConn[] | null> = new Array(16).fill(null);
  private busHasExplicitBusConn = new Uint8Array(16);
  private busHasIncomingRoutes = new Uint8Array(16);
  private busSkippedScratch = new Uint8Array(16);
  private activeDestBusIndices = new Int32Array(16);
  private activeDestBusCount = 0;

  private returnTargetGains = new Float64Array(16);
  private returnSrcBusIdx = new Int32Array(16);
  private returnPanCos = new Float64Array(16);
  private returnPanSin = new Float64Array(16);
  private returnPanStereoCos = new Float64Array(16);
  private returnPanStereoSin = new Float64Array(16);
  private returnPanGtEps = new Uint8Array(16);
  private returnActiveChains: Array<DspProcessorInstance[] | null> = new Array(16).fill(null);
  private returnComps: Array<StereoDelayCompensator | null> = new Array(16).fill(null);
  private returnHasOutSends = new Uint8Array(16);
  private returnOutSends: Array<CompiledSendConn[] | null> = new Array(16).fill(null);
  private returnDestBusIdx = new Int32Array(16).fill(-1);
  private returnAllowIdleGate = new Uint8Array(16);
  private returnIdleGrace = new Int32Array(16);
  private returnWakeState = new Uint8Array(16);
  private returnSilentCount = new Int32Array(16);

  // Per-block evaluation plan & selective clearing metadata
  private activeEvalSteps: Array<{ kind: 'bus' | 'return'; idx: number }> = [];
  private activeEvalCount = 0;
  private evalPlanDirty = true;
  private hasCyclicBusReturnOrder = false;
  private hasAnyGraphCycle = false;
  private hasMasterExtraWriters = false;
  private hasAnySourceSendsFlag = false;
  private needsSampleFrameClear = false;
  private activeRecordTrackIndices = new Int32Array(8);
  private activeRecordTrackCount = 0;

  // Parallel latency delay compensators
  private readonly mainBusCompensator = new StereoDelayCompensator();
  private readonly busCompensators = new Map<string, StereoDelayCompensator>();
  private readonly returnCompensators = new Map<string, StereoDelayCompensator>();
  private maxMasterBranchLatency = 0;

  // Isolated monitor-side Master/Main-Bus mirror (active ONLY when REMIX + chMon + active Master/PDC inserts)
  private readonly monMasterProcessorPool = new Map<string, DspProcessorInstance>();
  private readonly monMasterMainBusCompensator = new StereoDelayCompensator();
  private flatMonMasterChain: DspProcessorInstance[] | null = null;
  private flatMonMachineBusLChain: DspProcessorInstance[] | null = null;
  private flatMonMachineBusRChain: DspProcessorInstance[] | null = null;
  private monMasterMirrorDirty = true;
  private monMasterMirrorEnabled = false;
  private monMasterAllowIdleGate = 1;
  private monMasterIdleGrace = 16;
  private monMasterWakeState = 1;
  private monMasterSilentCount = 0;
  private monBusLAllowIdleGate = 1;
  private monBusLIdleGrace = 16;
  private monBusLWakeState = 1;
  private monBusLSilentCount = 0;
  private monBusRAllowIdleGate = 1;
  private monBusRIdleGrace = 16;
  private monBusRWakeState = 1;
  private monBusRSilentCount = 0;

  // Pre-allocated sample buffers (0 heap allocations in audio loop)
  private busAccumL: Float64Array = new Float64Array(16);
  private busAccumR: Float64Array = new Float64Array(16);
  private busOutL: Float64Array = new Float64Array(16);
  private busOutR: Float64Array = new Float64Array(16);
  private returnOutL: Float64Array = new Float64Array(16);
  private returnOutR: Float64Array = new Float64Array(16);
  private trackBusRecAccum: Float64Array = new Float64Array(8);
  private trackBusRecArmed: boolean[] = [false, false, false, false, false, false, false, false];
  private outputConfig: RoutingEngineOutputConfig = {
    printReturnsToMixdown: true,
    printMasterInsertsToMixdown: true,
    printChannelInsertsToRecord: true,
  };

  private masterExtraL = 0;
  private masterExtraR = 0;
  private masterRetAccumL = 0;
  private masterRetAccumR = 0;
  private anyReturnSoloed = false;

  private masterInRmsL = 0;
  private masterInRmsR = 0;
  private masterOutRmsL = 0;
  private masterOutRmsR = 0;
  private readonly rmsAttackCoeff: number;
  private readonly rmsReleaseCoeff: number;

  private cachedOutputLineGain: { enabled: boolean; gain: number } = { enabled: true, gain: 1 };
  private cachedOutputOfflineGain: { enabled: boolean; gain: number } = { enabled: true, gain: 1 };
  private cachedLineOutputScale = 1;
  private busKeyByIdx: string[] = [];
  private returnKeyByIdx: string[] = [];
  private readonly univBusOutScratch = {
    auxReturnL: 0,
    auxReturnR: 0,
    subgroupMasterL: 0,
    subgroupMasterR: 0,
  };

  private readonly pairScratch: StereoSamplePair = { left: 0, right: 0 };
  private readonly convScratch: StereoSamplePair = { left: 0, right: 0 };
  private readonly pdcScratch: StereoSamplePair = { left: 0, right: 0 };
  private oversamplingCeiling = 32;
  private activeRoutingChainCount = 0;
  private vectorizedLinearChainCount = 0;
  private masterLinearVectorized = false;

  constructor(
    sampleRate: number,
    profile: MachineCapabilityProfile = TASCAM_244_CAPABILITIES,
    initialConfig?: UniversalRoutingGraphConfig,
    registry: DspProcessorRegistry = universalProcessorRegistry
  ) {
    this.sampleRate = sampleRate;
    this.rmsAttackCoeff = scaleExpAlphaFrom48k(0.04, sampleRate);
    this.rmsReleaseCoeff = scaleExpAlphaFrom48k(0.0015, sampleRate);
    this.profile = profile;
    this.registry = registry;
    if (registry === universalProcessorRegistry) {
      ensureBuiltinUniversalProcessorsRegistered();
    }
    this.rampAlpha = 1 - Math.exp(-1 / (0.012 * sampleRate)); // ~12ms click-free ramp

    const raw = initialConfig
      ? cloneUniversalRoutingConfig(initialConfig)
      : createDefaultUniversalRoutingConfig(profile, registry);
    const sanitized = sanitizeRoutingGraph(profile, raw);
    this.config = sanitized.config;
    if (this.config.outputConfig) {
      this.outputConfig = { ...this.outputConfig, ...this.config.outputConfig };
    }
    this.lastWarnings = sanitized.warnings;
    this.rebuildCompiledGraph(true);
  }

  public getValidationWarnings(): readonly string[] {
    return this.lastWarnings;
  }

  public setMachineProfile(profile: MachineCapabilityProfile): void {
    this.profile = profile;
    this.config.machineId = profile.machineId;
    const sanitized = sanitizeRoutingGraph(this.profile, this.config);
    this.config = sanitized.config;
    this.lastWarnings = sanitized.warnings;
    this.rebuildCompiledGraph(false);
  }

  public getMachineProfile(): MachineCapabilityProfile {
    return this.profile;
  }

  public getConfig(): UniversalRoutingGraphConfig {
    return this.config;
  }

  public getMaxParallelLatencySamples(): number {
    return this.maxMasterBranchLatency;
  }

  public applyConfig(next: UniversalRoutingGraphConfig, immediate = false): void {
    const sanitized = sanitizeRoutingGraph(
      this.profile,
      cloneUniversalRoutingConfig(next)
    );
    this.config = sanitized.config;
    if (this.config.outputConfig) {
      this.outputConfig = {
        printReturnsToMixdown: this.config.outputConfig.printReturnsToMixdown !== false,
        printMasterInsertsToMixdown: this.config.outputConfig.printMasterInsertsToMixdown !== false,
        printChannelInsertsToRecord: this.config.outputConfig.printChannelInsertsToRecord !== false,
      };
    } else {
      this.outputConfig = {
        printReturnsToMixdown: true,
        printMasterInsertsToMixdown: true,
        printChannelInsertsToRecord: true,
      };
    }
    this.lastWarnings = sanitized.warnings;
    this.rebuildCompiledGraph(immediate);
  }

  public setOutputConfig(patch: Partial<RoutingEngineOutputConfig>): void {
    this.outputConfig = { ...this.outputConfig, ...patch };
    this.config.outputConfig = { ...this.outputConfig };
    this.recomputeParallelLatencyCompensation();
  }

  public getOutputConfig(): RoutingEngineOutputConfig {
    return this.outputConfig;
  }

  public shouldPrintReturnsToMixdown(): boolean {
    return this.outputConfig.printReturnsToMixdown;
  }

  public shouldPrintMasterInsertsToMixdown(): boolean {
    return this.outputConfig.printMasterInsertsToMixdown;
  }

  public shouldPrintChannelInsertsToRecord(): boolean {
    return this.outputConfig.printChannelInsertsToRecord;
  }

  private filterActiveChainAndIdleInfo(
    chain: readonly DspProcessorInstance[],
    chainBypassed: boolean,
    compDelaySamples: number
  ): {
    activeChain: DspProcessorInstance[] | null;
    allowIdle: number;
    idleGrace: number;
  } {
    if (chainBypassed || chain.length === 0) {
      return {
        activeChain: null,
        allowIdle: 1,
        idleGrace: compDelaySamples + 16,
      };
    }

    const active: DspProcessorInstance[] = [];
    let allowIdle = 1;
    let hasLongTail = false;
    let chainLatencySamples = 0;
    for (let i = 0; i < chain.length; i++) {
      const inst = chain[i];
      const t = inst.getType();
      if (t === 'bypass') continue;
      const isSlotBypassed = Boolean(this.slotByInstance.get(inst)?.bypassed);
      if (isSlotBypassed) continue;

      active.push(inst);
      chainLatencySamples += inst.getLatencySamples();
      if (inst.canIdleGate && !inst.canIdleGate()) {
        allowIdle = 0;
      } else if (PASSIVE_TAIL_TYPES.has(t)) {
        hasLongTail = true;
      } else if (!PASSIVE_ZERO_MEM_TYPES.has(t) && !inst.canIdleGate) {
        allowIdle = 0;
      }
    }

    if (active.length === 0) {
      return {
        activeChain: null,
        allowIdle: 1,
        idleGrace: compDelaySamples + 16,
      };
    }

    const tailSeconds = hasLongTail ? 5.0 : 0.25;
    const idleGrace = Math.max(
      Math.ceil(this.sampleRate * tailSeconds),
      compDelaySamples + chainLatencySamples + 64
    );
    return {
      activeChain: active,
      allowIdle,
      idleGrace,
    };
  }

  private resetAllIdleGates(initialWake: number): void {
    this.busWakeState.fill(initialWake);
    this.busSilentCount.fill(0);
    this.returnWakeState.fill(initialWake);
    this.returnSilentCount.fill(0);
    this.chWakeState.fill(initialWake);
    this.chSilentCount.fill(0);
    this.chPostEqSlot1WakeState.fill(initialWake);
    this.chPostEqSlot1SilentCount.fill(0);
    this.chPostEqTailWakeState.fill(initialWake);
    this.chPostEqTailSilentCount.fill(0);
    this.tapeWakeState.fill(initialWake);
    this.tapeSilentCount.fill(0);
    this.globalWakeState.fill(initialWake);
    this.globalSilentCount.fill(0);
    for (const st of this.activePointStateByPoint.values()) {
      st.wakeState = initialWake;
      st.silentCount = 0;
    }
    this.monMasterWakeState = initialWake;
    this.monMasterSilentCount = 0;
    this.monBusLWakeState = initialWake;
    this.monBusLSilentCount = 0;
    this.monBusRWakeState = initialWake;
    this.monBusRSilentCount = 0;
  }

  private refreshActiveChainsOnly(): void {
    this.activeInsertChainsByPoint.clear();

    const staleKeys: string[] = [];
    for (const key of this.activePointStateByPoint.keys()) {
      const chain = this.insertChainsByPoint.get(key);
      if (!chain) staleKeys.push(key);
    }
    for (let i = 0; i < staleKeys.length; i++) {
      this.activePointStateByPoint.delete(staleKeys[i]);
    }

    for (const [pointId, chain] of this.insertChainsByPoint.entries()) {
      const bypassed = Boolean(this.chainBypassedByPoint.get(pointId));
      const info = this.filterActiveChainAndIdleInfo(chain, bypassed, 0);
      if (info.activeChain) {
        this.activeInsertChainsByPoint.set(pointId, info.activeChain);
        const existing = this.activePointStateByPoint.get(pointId);
        if (existing) {
          existing.chain = info.activeChain;
          existing.allowIdle = info.allowIdle;
          existing.idleGrace = info.idleGrace;
          if (!info.allowIdle) {
            existing.wakeState = 1;
            existing.silentCount = 0;
          }
        } else {
          this.activePointStateByPoint.set(pointId, {
            chain: info.activeChain,
            allowIdle: info.allowIdle,
            idleGrace: info.idleGrace,
            wakeState: 1,
            silentCount: 0,
          });
        }
      } else {
        this.activePointStateByPoint.delete(pointId);
      }
    }

    this.hasAnyChInsert = false;
    this.flatChHasAny.fill(0);
    this.flatChHasPreEq.fill(0);
    this.flatChPointMask.fill(0);
    const activeChCount = Math.min(MAX_ROUTING_CHANNELS, Math.max(2, this.profile.channelCount));
    for (let ch = 0; ch < MAX_ROUTING_CHANNELS; ch++) {
      if (ch >= activeChCount) {
        for (let loc = 0; loc < CH_POINT_LOCATIONS.length; loc++) {
          const flatIdx = ch * 7 + loc;
          this.flatChChains[flatIdx] = null;
          this.chAllowIdleGate[flatIdx] = 1;
          this.chIdleGrace[flatIdx] = 16;
        }
        this.flatChPostEqSlot1[ch] = null;
        this.chPostEqSlot1AllowIdle[ch] = 1;
        this.chPostEqSlot1IdleGrace[ch] = 16;
        this.flatChPostEqTail[ch] = null;
        this.chPostEqTailAllowIdle[ch] = 1;
        this.chPostEqTailIdleGrace[ch] = 16;
        this.flatChHasAny[ch] = 0;
        this.flatChHasPreEq[ch] = 0;
        this.flatChPointMask[ch] = 0;
        continue;
      }
      let chActive = 0;
      let chPreEq = 0;
      let chMask = 0;
      for (let loc = 0; loc < CH_POINT_LOCATIONS.length; loc++) {
        const pid = `ch-${ch + 1}:${CH_POINT_LOCATIONS[loc]}`;
        const flatIdx = ch * 7 + loc;
        const st = this.activePointStateByPoint.get(pid);
        this.flatChChains[flatIdx] = st ? st.chain : null;
        this.chAllowIdleGate[flatIdx] = st ? st.allowIdle : 1;
        this.chIdleGrace[flatIdx] = st ? st.idleGrace : 16;
        if (st) {
          chActive = 1;
          chMask |= 1 << loc;
          this.hasAnyChInsert = true;
          if (loc <= 2) chPreEq = 1;
        }
      }

      const postEqPid = `ch-${ch + 1}:post-eq`;
      const rawPostEq = this.insertChainsByPoint.get(postEqPid) ?? [];
      const postEqSlotIds = this.chPostEqSlotIds[ch];
      const postEqChainBypassed = Boolean(this.chainBypassedByPoint.get(postEqPid));
      if (postEqChainBypassed || rawPostEq.length === 0) {
        this.flatChPostEqSlot1[ch] = null;
        this.chPostEqSlot1AllowIdle[ch] = 1;
        this.chPostEqSlot1IdleGrace[ch] = 16;
        this.flatChPostEqTail[ch] = null;
        this.chPostEqTailAllowIdle[ch] = 1;
        this.chPostEqTailIdleGrace[ch] = 16;
      } else if (postEqSlotIds && postEqSlotIds.length > 0) {
        const slot1Inst = this.processorPool.get(postEqSlotIds[0]);
        if (slot1Inst) {
          const firstInfo = this.filterActiveChainAndIdleInfo([slot1Inst], false, 0);
          this.flatChPostEqSlot1[ch] = firstInfo.activeChain ? firstInfo.activeChain[0] : null;
          this.chPostEqSlot1AllowIdle[ch] = firstInfo.allowIdle;
          this.chPostEqSlot1IdleGrace[ch] = firstInfo.idleGrace;
        } else {
          this.flatChPostEqSlot1[ch] = null;
          this.chPostEqSlot1AllowIdle[ch] = 1;
          this.chPostEqSlot1IdleGrace[ch] = 16;
        }
        const tailInsts: DspProcessorInstance[] = [];
        for (let s = 1; s < postEqSlotIds.length; s++) {
          const tailInst = this.processorPool.get(postEqSlotIds[s]);
          if (tailInst) tailInsts.push(tailInst);
        }
        const tailInfo = this.filterActiveChainAndIdleInfo(tailInsts, false, 0);
        this.flatChPostEqTail[ch] = tailInfo.activeChain;
        this.chPostEqTailAllowIdle[ch] = tailInfo.allowIdle;
        this.chPostEqTailIdleGrace[ch] = tailInfo.idleGrace;
      } else {
        const firstInfo = this.filterActiveChainAndIdleInfo([rawPostEq[0]], false, 0);
        this.flatChPostEqSlot1[ch] = firstInfo.activeChain ? firstInfo.activeChain[0] : null;
        this.chPostEqSlot1AllowIdle[ch] = firstInfo.allowIdle;
        this.chPostEqSlot1IdleGrace[ch] = firstInfo.idleGrace;
        const tailInfo = this.filterActiveChainAndIdleInfo(rawPostEq.slice(1), false, 0);
        this.flatChPostEqTail[ch] = tailInfo.activeChain;
        this.chPostEqTailAllowIdle[ch] = tailInfo.allowIdle;
        this.chPostEqTailIdleGrace[ch] = tailInfo.idleGrace;
      }

      this.flatChHasAny[ch] = chActive;
      this.flatChHasPreEq[ch] = chPreEq;
      this.flatChPointMask[ch] = chMask;
    }

    const activeTrackCount = Math.min(MAX_ROUTING_TRACKS, Math.max(1, this.profile.trackCount));
    for (let t = 0; t < MAX_ROUTING_TRACKS; t++) {
      const st = t < activeTrackCount ? this.activePointStateByPoint.get(`tape-${t + 1}:tape-playback`) : undefined;
      this.flatTapeChains[t] = st ? st.chain : null;
      this.tapeAllowIdleGate[t] = st ? st.allowIdle : 1;
      this.tapeIdleGrace[t] = st ? st.idleGrace : 16;
    }

    const stBusL = this.activePointStateByPoint.get('machine-bus-l:pre-record-bus');
    this.flatMachineBusLChain = stBusL ? stBusL.chain : null;
    this.globalAllowIdleGate[GLOBAL_IDX_MACHINE_BUS_L] = stBusL ? stBusL.allowIdle : 1;
    this.globalIdleGrace[GLOBAL_IDX_MACHINE_BUS_L] = stBusL ? stBusL.idleGrace : 16;

    const stBusR = this.activePointStateByPoint.get('machine-bus-r:pre-record-bus');
    this.flatMachineBusRChain = stBusR ? stBusR.chain : null;
    this.globalAllowIdleGate[GLOBAL_IDX_MACHINE_BUS_R] = stBusR ? stBusR.allowIdle : 1;
    this.globalIdleGrace[GLOBAL_IDX_MACHINE_BUS_R] = stBusR ? stBusR.idleGrace : 16;

    const stAux = this.activePointStateByPoint.get('machine-aux-bus:aux-bus');
    this.flatMachineAuxChain = stAux ? stAux.chain : null;
    this.globalAllowIdleGate[GLOBAL_IDX_MACHINE_AUX] = stAux ? stAux.allowIdle : 1;
    this.globalIdleGrace[GLOBAL_IDX_MACHINE_AUX] = stAux ? stAux.idleGrace : 16;

    const stMaster = this.activePointStateByPoint.get('master:master-bus');
    this.flatMasterChain = stMaster ? stMaster.chain : null;
    this.globalAllowIdleGate[GLOBAL_IDX_MASTER] = stMaster ? stMaster.allowIdle : 1;
    this.globalIdleGrace[GLOBAL_IDX_MASTER] = stMaster ? stMaster.idleGrace : 16;

    const stBus1 = this.activePointStateByPoint.get('machine-bus-1:pre-record-bus');
    this.flatMachineBus1Chain = stBus1 ? stBus1.chain : null;
    this.globalAllowIdleGate[GLOBAL_IDX_MACHINE_BUS_1] = stBus1 ? stBus1.allowIdle : 1;
    this.globalIdleGrace[GLOBAL_IDX_MACHINE_BUS_1] = stBus1 ? stBus1.idleGrace : 16;

    const stBus2 = this.activePointStateByPoint.get('machine-bus-2:pre-record-bus');
    this.flatMachineBus2Chain = stBus2 ? stBus2.chain : null;
    this.globalAllowIdleGate[GLOBAL_IDX_MACHINE_BUS_2] = stBus2 ? stBus2.allowIdle : 1;
    this.globalIdleGrace[GLOBAL_IDX_MACHINE_BUS_2] = stBus2 ? stBus2.idleGrace : 16;

    this.activePointStateList = Array.from(this.activePointStateByPoint.values());

    for (let i = 0; i < this.config.buses.length; i++) {
      const bus = this.config.buses[i];
      const key = this.busKeyByIdx[i];
      const chain = key ? this.insertChainsByPoint.get(key) ?? [] : [];
      const bypassed = Boolean(bus.chainBypassed);
      const comp = this.busComps[i];
      const info = this.filterActiveChainAndIdleInfo(
        chain,
        bypassed,
        comp ? comp.getDelaySamples() : 0
      );
      this.busActiveChains[i] = info.activeChain;
      this.busAllowIdleGate[i] = info.allowIdle;
      this.busIdleGrace[i] = info.idleGrace;

      let suppressBypassedFx = 0;
      if (bus.category === 'fx' && !bypassed && bus.insertSlotIds.length > 0 && !info.activeChain) {
        for (let sIdx = 0; sIdx < bus.insertSlotIds.length; sIdx++) {
          const slot = this.slotById.get(bus.insertSlotIds[sIdx]);
          if (slot?.bypassed) {
            suppressBypassedFx = 1;
            break;
          }
        }
      }
      this.busSuppressBypassedFx[i] = suppressBypassedFx;
    }

    for (let i = 0; i < this.config.returns.length; i++) {
      const ret = this.config.returns[i];
      const key = this.returnKeyByIdx[i];
      const chain = key ? this.insertChainsByPoint.get(key) ?? [] : [];
      const bypassed = Boolean(ret.chainBypassed);
      const comp = this.returnComps[i];
      const info = this.filterActiveChainAndIdleInfo(
        chain,
        bypassed,
        comp ? comp.getDelaySamples() : 0
      );
      this.returnActiveChains[i] = info.activeChain;
      this.returnAllowIdleGate[i] = info.allowIdle;
      this.returnIdleGrace[i] = info.idleGrace;
    }

    this.recomputeRoutingChainStats();
    this.monMasterMirrorDirty = true;
    this.evalPlanDirty = true;
  }

  public setRemixMonitorMasterMirrorActive(active: boolean): void {
    if (this.monMasterMirrorEnabled === active) return;
    this.monMasterMirrorEnabled = active;
    if (!active) {
      this.monMasterProcessorPool.clear();
      this.flatMonMasterChain = null;
      this.flatMonMachineBusLChain = null;
      this.flatMonMachineBusRChain = null;
      this.monMasterMainBusCompensator.setDelaySamples(0);
      this.monMasterMirrorDirty = true;
    } else {
      this.monMasterMirrorDirty = true;
      this.syncMonitorMasterMirrorIfNeeded(true);
    }
  }

  private mirrorChainSlots(
    srcChain: DspProcessorInstance[] | null,
    keepIds: Set<string>,
    immediate: boolean
  ): DspProcessorInstance[] | null {
    if (!srcChain || srcChain.length === 0) return null;
    const out: DspProcessorInstance[] = [];
    for (let i = 0; i < srcChain.length; i++) {
      const srcInst = srcChain[i];
      const slot = this.slotByInstance.get(srcInst);
      if (!slot) continue;
      keepIds.add(slot.id);
      let monInst = this.monMasterProcessorPool.get(slot.id);
      if (!monInst || monInst.getType() !== slot.processorType) {
        monInst = this.registry.create(slot.processorType, this.sampleRate, slot.params);
        monInst.setDeterministicSlotKey?.(slot.id);
        monInst.configure(slot.processorType, slot.params, false, true);
        monInst.setOversamplingCeiling?.(this.oversamplingCeiling);
        monInst.setParallelWetOnly?.(false);
        this.monMasterProcessorPool.set(slot.id, monInst);
      } else {
        monInst.configure(slot.processorType, slot.params, false, immediate);
        monInst.setOversamplingCeiling?.(this.oversamplingCeiling);
        monInst.setParallelWetOnly?.(false);
      }
      out.push(monInst);
    }
    return out.length > 0 ? out : null;
  }

  private syncMonitorMasterMirrorIfNeeded(immediate = false): void {
    if (!this.monMasterMirrorDirty) return;
    this.monMasterMirrorDirty = false;
    const keepIds = new Set<string>();
    this.flatMonMasterChain = this.outputConfig.printMasterInsertsToMixdown
      ? this.mirrorChainSlots(this.flatMasterChain, keepIds, immediate)
      : null;
    this.flatMonMachineBusLChain = this.mirrorChainSlots(
      this.flatMachineBusLChain,
      keepIds,
      immediate
    );
    this.flatMonMachineBusRChain = this.mirrorChainSlots(
      this.flatMachineBusRChain,
      keepIds,
      immediate
    );
    for (const existingId of Array.from(this.monMasterProcessorPool.keys())) {
      if (!keepIds.has(existingId)) {
        this.monMasterProcessorPool.delete(existingId);
      }
    }
    this.monMasterMainBusCompensator.setDelaySamples(this.mainBusCompensator.getDelaySamples());
    this.monMasterAllowIdleGate = this.globalAllowIdleGate[GLOBAL_IDX_MASTER];
    this.monMasterIdleGrace = this.globalIdleGrace[GLOBAL_IDX_MASTER];
    this.monBusLAllowIdleGate = this.globalAllowIdleGate[GLOBAL_IDX_MACHINE_BUS_L];
    this.monBusLIdleGrace = this.globalIdleGrace[GLOBAL_IDX_MACHINE_BUS_L];
    this.monBusRAllowIdleGate = this.globalAllowIdleGate[GLOBAL_IDX_MACHINE_BUS_R];
    this.monBusRIdleGrace = this.globalIdleGrace[GLOBAL_IDX_MACHINE_BUS_R];
  }

  private isChainLinearVectorizable(chain: readonly DspProcessorInstance[] | null): boolean {
    if (!chain || chain.length === 0) return false;
    for (let i = 0; i < chain.length; i++) {
      const inst = chain[i];
      if (
        typeof inst.isLinearChain !== 'function' ||
        !inst.isLinearChain() ||
        typeof inst.processStereoBlock !== 'function'
      ) {
        return false;
      }
    }
    return true;
  }

  private recomputeRoutingChainStats(): void {
    let activeCount = 0;
    let vectorizedCount = 0;
    for (const st of this.activePointStateByPoint.values()) {
      activeCount += 1;
      if (this.isChainLinearVectorizable(st.chain)) {
        vectorizedCount += 1;
      }
    }
    for (let i = 0; i < this.config.buses.length; i++) {
      const bc = this.busActiveChains[i];
      if (bc) {
        activeCount += 1;
        if (this.isChainLinearVectorizable(bc)) {
          vectorizedCount += 1;
        }
      }
    }
    for (let i = 0; i < this.config.returns.length; i++) {
      const rc = this.returnActiveChains[i];
      if (rc) {
        activeCount += 1;
        if (this.isChainLinearVectorizable(rc)) {
          vectorizedCount += 1;
        }
      }
    }
    this.activeRoutingChainCount = activeCount;
    this.vectorizedLinearChainCount = vectorizedCount;
    this.masterLinearVectorized = this.isChainLinearVectorizable(this.flatMasterChain);
  }

  public setOversamplingCeiling(maxFactor: number): void {
    const clamped = Math.max(1, Math.min(32, Math.round(maxFactor)));
    if (clamped === this.oversamplingCeiling) return;
    this.oversamplingCeiling = clamped;
    let latencyChanged = false;
    for (const inst of this.processorPool.values()) {
      const prevLat = inst.getLatencySamples();
      inst.setOversamplingCeiling?.(clamped);
      if (inst.getLatencySamples() !== prevLat) {
        latencyChanged = true;
      }
    }
    if (this.monMasterProcessorPool.size > 0) {
      for (const monInst of this.monMasterProcessorPool.values()) {
        monInst.setOversamplingCeiling?.(clamped);
      }
    }
    if (latencyChanged) {
      this.rebuildCompiledGraph(false);
    }
  }

  public getOversamplingCeiling(): number {
    return this.oversamplingCeiling;
  }

  public getActiveChainCount(): number {
    return this.activeRoutingChainCount;
  }

  public getVectorizedLinearChainCount(): number {
    return this.vectorizedLinearChainCount;
  }

  public getIdleGatedChainCount(): number {
    let gated = 0;
    for (let i = 0; i < MAX_ROUTING_CHANNELS * 7; i++) {
      if (this.flatChChains[i] && this.chAllowIdleGate[i] && this.chWakeState[i] === 0) {
        gated += 1;
      }
    }
    for (let t = 0; t < MAX_ROUTING_TRACKS; t++) {
      if (this.flatTapeChains[t] && this.tapeAllowIdleGate[t] && this.tapeWakeState[t] === 0) {
        gated += 1;
      }
    }
    if (this.flatMachineBusLChain && this.globalAllowIdleGate[0] && this.globalWakeState[0] === 0) gated += 1;
    if (this.flatMachineBusRChain && this.globalAllowIdleGate[1] && this.globalWakeState[1] === 0) gated += 1;
    if (this.flatMachineAuxChain && this.globalAllowIdleGate[2] && this.globalWakeState[2] === 0) gated += 1;
    if (this.flatMasterChain && this.globalAllowIdleGate[3] && this.globalWakeState[3] === 0) gated += 1;
    for (let i = 0; i < this.config.buses.length; i++) {
      if (this.busActiveChains[i] && this.busAllowIdleGate[i] && this.busWakeState[i] === 0) {
        gated += 1;
      }
    }
    for (let i = 0; i < this.config.returns.length; i++) {
      if (this.returnActiveChains[i] && this.returnAllowIdleGate[i] && this.returnWakeState[i] === 0) {
        gated += 1;
      }
    }
    return gated;
  }

  public isPointLinearVectorizable(pointId: string): boolean {
    const chain = this.activeInsertChainsByPoint.get(pointId) ?? null;
    return this.isChainLinearVectorizable(chain);
  }

  public isMasterChainLinearVectorizable(): boolean {
    return Boolean(this.outputConfig.printMasterInsertsToMixdown && this.masterLinearVectorized);
  }

  /**
   * Incremental O(1) update for a single processor slot's parameters or bypass state
   * without tearing down or rebuilding the rest of the routing graph.
   * Instantiates on demand when activated, and releases DSP resources when bypassed.
   */
  public updateSlotParameters(
    slotId: string,
    params: Record<string, number>,
    bypassed?: boolean,
    immediate = false
  ): boolean {
    const slot = this.slotById.get(slotId);
    if (!slot) return false;
    slot.params = { ...slot.params, ...params };
    const bypassChanged = bypassed !== undefined && bypassed !== slot.bypassed;
    if (bypassed !== undefined) slot.bypassed = bypassed;

    this.collectActiveSlotUsage();
    const shouldInstantiate =
      slot.processorType !== 'bypass' &&
      !slot.bypassed &&
      this.activeSlotIdsScratch.has(slot.id);

    const existing = this.processorPool.get(slotId);
    if (!shouldInstantiate) {
      if (existing) {
        this.processorPool.delete(slotId);
        this.slotByInstance.delete(existing);
        this.rebuildChainMappingsAndPdc();
      } else if (bypassChanged) {
        this.refreshActiveChainsOnly();
      }
      return true;
    }

    const isParallelFx = this.parallelFxSlotIdsScratch.has(slot.id);
    if (!existing || existing.getType() !== slot.processorType) {
      this.ensurePoolInstanceForSlot(slot, isParallelFx);
      this.rebuildChainMappingsAndPdc();
      if (!immediate) {
        this.resetAllIdleGates(1);
      }
      return true;
    }

    const prevLat = existing.getLatencySamples();
    const prevCanIdle = existing.canIdleGate ? existing.canIdleGate() : true;
    existing.configure(slot.processorType, slot.params, false, immediate);
    existing.setParallelWetOnly?.(isParallelFx);
    const nextLat = existing.getLatencySamples();
    const nextCanIdle = existing.canIdleGate ? existing.canIdleGate() : true;
    if (prevLat !== nextLat) {
      this.rebuildChainMappingsAndPdc();
      if (!immediate) {
        this.resetAllIdleGates(1);
      }
    } else if (bypassChanged || prevCanIdle !== nextCanIdle) {
      this.refreshActiveChainsOnly();
      if (!immediate) {
        this.resetAllIdleGates(1);
      }
    } else if (!immediate) {
      this.resetAllIdleGates(1);
    }
    if (this.monMasterMirrorEnabled) {
      const monInst = this.monMasterProcessorPool.get(slotId);
      if (monInst && monInst.getType() === slot.processorType) {
        monInst.configure(slot.processorType, slot.params, false, immediate);
      } else {
        this.monMasterMirrorDirty = true;
      }
    }
    return true;
  }

  /**
   * Zero-allocation readout of a specific processor slot's internal VU telemetry (e.g. CASE Reel Tape Machines).
   */
  public fillSlotVuTelemetry(slotId: string, target: import('../dsp/metering/ChannelMeter').StageMeterTelemetry): boolean {
    const inst = this.processorPool.get(slotId);
    if (!inst || !inst.fillVuTelemetry) return false;
    return inst.fillVuTelemetry(target);
  }

  /**
   * Zero-allocation readout of the first active (or first available) CASE Reel Tape Machines slot VU meter.
   */
  public fillPrimaryReelTapeVuTelemetry(
    target: import('../dsp/metering/ChannelMeter').StageMeterTelemetry,
    preferredSlotId?: string | null
  ): boolean {
    if (preferredSlotId) {
      const prefInst = this.processorPool.get(preferredSlotId);
      const prefSlot = this.slotById.get(preferredSlotId);
      if (prefSlot?.processorType === 'case-reel-tape' && prefInst?.fillVuTelemetry) {
        return prefInst.fillVuTelemetry(target);
      }
    }
    let fallbackInst: DspProcessorInstance | null = null;
    for (let i = 0; i < this.config.processorSlots.length; i++) {
      const s = this.config.processorSlots[i];
      if (s.processorType !== 'case-reel-tape') continue;
      const inst = this.processorPool.get(s.id);
      if (!inst?.fillVuTelemetry) continue;
      if (!s.bypassed) {
        return inst.fillVuTelemetry(target);
      }
      if (!fallbackInst) fallbackInst = inst;
    }
    if (fallbackInst?.fillVuTelemetry) {
      return fallbackInst.fillVuTelemetry(target);
    }
    target.vu = 0;
    target.instant = 0;
    target.peak = 0;
    target.clip = false;
    return false;
  }

  /**
   * Incremental O(1) update for a single connection's mix/tap/enable/bypass state.
   */
  public updateConnectionParams(
    connId: string,
    patch: {
      enabled?: boolean;
      gain?: number;
      pan?: number;
      preFader?: boolean;
      insertTap?: SendInsertTap;
      chainBypassed?: boolean;
    }
  ): boolean {
    const conn = this.config.connections.find((c) => c.id === connId);
    if (!conn) return false;

    if (patch.enabled === true && !conn.enabled && conn.type !== 'insert') {
      const check = validateRoutingConnection(this.profile, this.config, {
        ...conn,
        enabled: true,
      });
      if (!check.valid) return false;
    }

    const topologyChanged =
      (patch.enabled !== undefined && patch.enabled !== conn.enabled) ||
      (patch.chainBypassed !== undefined && patch.chainBypassed !== conn.chainBypassed);

    if (patch.enabled !== undefined) conn.enabled = patch.enabled;
    if (patch.chainBypassed !== undefined) conn.chainBypassed = patch.chainBypassed;
    if (patch.gain !== undefined) conn.params.gain = patch.gain;
    if (patch.pan !== undefined) conn.params.pan = patch.pan;
    if (patch.preFader !== undefined) conn.params.preFader = patch.preFader;
    if (patch.insertTap !== undefined) conn.params.insertTap = patch.insertTap;

    const cc = this.compiledConnById.get(connId);
    if (cc) {
      cc.targetGain = conn.enabled ? conn.params.gain : 0;
      cc.isPreFader = Boolean(conn.params.preFader);
      cc.tapKind = normalizeSendTapKind(conn.params.insertTap);
      if (patch.pan !== undefined) {
        const trig = computePanTrig(conn.params.pan);
        cc.panGtEps = trig.panGtEps;
        cc.panCos = trig.panCos;
        cc.panSin = trig.panSin;
        cc.panStereoCos = trig.panStereoCos;
        cc.panStereoSin = trig.panStereoSin;
      }
    }

    if (conn.type === 'output') {
      this.refreshCachedOutputGains();
    }

    if (topologyChanged) {
      if (conn.type === 'insert') {
        this.syncActiveProcessorPool(false, false);
        this.rebuildChainMappingsAndPdc();
        if (conn.enabled && !conn.chainBypassed) {
          this.resetAllIdleGates(1);
        }
      } else {
        if ((conn.type === 'send' || conn.type === 'bus') && cc && conn.enabled) {
          let list = this.sendConnsBySource.get(conn.sourceNodeId);
          if (!list) {
            list = [cc];
            this.sendConnsBySource.set(conn.sourceNodeId, list);
          } else if (!list.includes(cc)) {
            list.push(cc);
          }
          const knownIdx = KNOWN_SOURCE_INDEX[conn.sourceNodeId];
          if (knownIdx !== undefined) {
            this.flatSourceSends[knownIdx] = list;
          }
          const retIdx = this.returnIndexById.get(conn.sourceNodeId);
          if (retIdx !== undefined) {
            this.returnHasOutSends[retIdx] = 1;
          }
        }
        this.rebuildTopologicalEvalOrder();
        this.recomputeParallelLatencyCompensation();
        this.refreshActiveChainsOnly();
      }
    }
    this.evalPlanDirty = true;
    return true;
  }

  private refreshCachedOutputGains(): void {
    let lineEnabled = true;
    let lineGain = 1;
    let offlineEnabled = true;
    let offlineGain = 1;
    for (let i = 0; i < this.config.connections.length; i++) {
      const c = this.config.connections[i];
      if (c.type !== 'output') continue;
      if (c.destinationNodeId === 'output-line') {
        lineEnabled = c.enabled;
        lineGain = c.params.gain;
      } else if (c.destinationNodeId === 'output-offline-render') {
        offlineEnabled = c.enabled;
        offlineGain = c.params.gain;
      }
    }
    this.cachedOutputLineGain = { enabled: lineEnabled, gain: lineGain };
    this.cachedOutputOfflineGain = { enabled: offlineEnabled, gain: offlineGain };
    this.cachedLineOutputScale = lineEnabled ? lineGain : 0;
  }

  /**
   * Incremental O(1) update for Return volume/pan/mute/solo/chainBypassed without graph rebuild.
   */
  public updateReturnState(
    retId: string,
    patch: {
      volume?: number;
      pan?: number;
      mute?: boolean;
      solo?: boolean;
      chainBypassed?: boolean;
    }
  ): boolean {
    const idx = this.returnIndexById.get(retId);
    if (idx === undefined) return false;
    const ret = this.config.returns[idx];
    if (!ret) return false;

    if (patch.volume !== undefined) ret.volume = patch.volume;
    if (patch.pan !== undefined) {
      ret.pan = patch.pan;
      const trig = computePanTrig(ret.pan);
      this.returnPanGtEps[idx] = trig.panGtEps ? 1 : 0;
      this.returnPanCos[idx] = trig.panCos;
      this.returnPanSin[idx] = trig.panSin;
      this.returnPanStereoCos[idx] = trig.panStereoCos;
      this.returnPanStereoSin[idx] = trig.panStereoSin;
    }
    if (patch.mute !== undefined) ret.mute = patch.mute;
    if (patch.solo !== undefined) ret.solo = patch.solo;

    this.anyReturnSoloed = this.config.returns.some((r) => r.solo);
    for (let i = 0; i < this.config.returns.length; i++) {
      const r = this.config.returns[i];
      const muted = r.mute || (this.anyReturnSoloed && !r.solo);
      this.returnTargetGains[i] = muted ? 0 : r.volume;
    }

    let pdcUpdated = false;
    if (patch.chainBypassed !== undefined) {
      const prevBypassed = Boolean(ret.chainBypassed);
      ret.chainBypassed = patch.chainBypassed;
      if (prevBypassed !== Boolean(ret.chainBypassed)) {
        this.syncActiveProcessorPool(false, false);
        this.rebuildChainMappingsAndPdc();
      } else {
        this.chainBypassedByPoint.set(`return:${ret.id}`, Boolean(ret.chainBypassed));
        this.recomputeParallelLatencyCompensation();
        this.refreshActiveChainsOnly();
      }
      pdcUpdated = true;
      this.returnWakeState[idx] = 1;
      this.returnSilentCount[idx] = 0;
    }

    if (
      !pdcUpdated &&
      (patch.mute !== undefined || patch.solo !== undefined || patch.volume !== undefined)
    ) {
      this.recomputeParallelLatencyCompensation();
    }
    this.evalPlanDirty = true;
    return true;
  }

  /**
   * Incremental O(1) update for Bus gain/pan/muted/chainBypassed without graph rebuild.
   */
  public updateBusState(
    busId: string,
    patch: {
      gain?: number;
      pan?: number;
      muted?: boolean;
      chainBypassed?: boolean;
    }
  ): boolean {
    const idx = this.busIndexById.get(busId);
    if (idx === undefined) return false;
    const bus = this.config.buses[idx];
    if (!bus) return false;

    if (patch.gain !== undefined) bus.gain = patch.gain;
    if (patch.pan !== undefined) {
      bus.pan = patch.pan;
      const trig = computePanTrig(bus.pan);
      this.busPanGtEps[idx] = trig.panGtEps ? 1 : 0;
      this.busPanCos[idx] = trig.panCos;
      this.busPanSin[idx] = trig.panSin;
      this.busPanStereoCos[idx] = trig.panStereoCos;
      this.busPanStereoSin[idx] = trig.panStereoSin;
    }
    if (patch.muted !== undefined) bus.muted = patch.muted;
    this.busTargetGains[idx] = bus.muted ? 0 : bus.gain;

    let pdcUpdated = false;
    if (patch.chainBypassed !== undefined) {
      const prevBypassed = Boolean(bus.chainBypassed);
      bus.chainBypassed = patch.chainBypassed;
      if (prevBypassed !== Boolean(bus.chainBypassed)) {
        this.syncActiveProcessorPool(false, false);
        this.rebuildChainMappingsAndPdc();
      } else {
        this.chainBypassedByPoint.set(`bus:${bus.id}`, Boolean(bus.chainBypassed));
        this.recomputeParallelLatencyCompensation();
        this.refreshActiveChainsOnly();
      }
      pdcUpdated = true;
      this.busWakeState[idx] = 1;
      this.busSilentCount[idx] = 0;
    }
    if (!pdcUpdated && (patch.muted !== undefined || patch.gain !== undefined)) {
      this.recomputeParallelLatencyCompensation();
    }
    this.evalPlanDirty = true;
    return true;
  }

  /**
   * Zero-allocation automation updates for C.A.S.E. Automation System.
   */
  public applyAutomatedSlotBypass(slotId: string, bypassed: boolean): void {
    const slot = this.slotById.get(slotId);
    if (!slot || slot.bypassed === bypassed) return;
    slot.bypassed = bypassed;
    if (bypassed) {
      const existing = this.processorPool.get(slotId);
      if (existing) {
        this.processorPool.delete(slotId);
        this.slotByInstance.delete(existing);
        this.rebuildChainMappingsAndPdc();
      } else {
        this.refreshActiveChainsOnly();
      }
      return;
    }

    if (slot.processorType !== 'bypass') {
      this.collectActiveSlotUsage();
      if (this.activeSlotIdsScratch.has(slotId)) {
        const isParallelFx = this.parallelFxSlotIdsScratch.has(slotId);
        const existing = this.processorPool.get(slotId);
        if (!existing || existing.getType() !== slot.processorType) {
          this.ensurePoolInstanceForSlot(slot, isParallelFx);
        } else {
          existing.configure(slot.processorType, slot.params, false, false);
          existing.setParallelWetOnly?.(isParallelFx);
        }
        this.rebuildChainMappingsAndPdc();
        this.resetAllIdleGates(1);
        return;
      }
    }
    this.refreshActiveChainsOnly();
  }

  public applyAutomatedSlotParam(slotId: string, paramKey: string, value: number): void {
    if (!Number.isFinite(value)) return;
    const slot = this.slotById.get(slotId);
    if (!slot) return;
    const prev = slot.params[paramKey];
    if (prev !== undefined && Math.abs(prev - value) < 1e-6) return;
    slot.params[paramKey] = value;
    const proc = this.processorPool.get(slotId);
    if (!proc) return;
    if (proc.applyAutomatedParam) {
      proc.applyAutomatedParam(paramKey, value);
    } else {
      proc.configure(slot.processorType, slot.params, slot.bypassed, false);
    }
    if (this.monMasterMirrorEnabled) {
      const monProc = this.monMasterProcessorPool.get(slotId);
      if (monProc) {
        if (monProc.applyAutomatedParam) {
          monProc.applyAutomatedParam(paramKey, value);
        } else {
          monProc.configure(slot.processorType, slot.params, slot.bypassed, false);
        }
      }
    }
  }

  public applyAutomatedReturnScalar(retId: string, paramCode: number, value: number): void {
    const idx = this.returnIndexById.get(retId);
    if (idx === undefined) return;
    const ret = this.config.returns[idx];
    if (!ret) return;

    if (paramCode === 0) {
      const nextVol = Math.max(0, Math.min(1.5, value));
      if (Math.abs(nextVol - ret.volume) < 1e-6) return;
      ret.volume = nextVol;
      const muted = ret.mute || (this.anyReturnSoloed && !ret.solo);
      this.returnTargetGains[idx] = muted ? 0 : ret.volume;
    } else if (paramCode === 1) {
      const nextPan = Math.max(-1, Math.min(1, value));
      if (Math.abs(nextPan - ret.pan) < 1e-6) return;
      ret.pan = nextPan;
      const trig = computePanTrig(nextPan);
      this.returnPanGtEps[idx] = trig.panGtEps ? 1 : 0;
      this.returnPanCos[idx] = trig.panCos;
      this.returnPanSin[idx] = trig.panSin;
      this.returnPanStereoCos[idx] = trig.panStereoCos;
      this.returnPanStereoSin[idx] = trig.panStereoSin;
    } else if (paramCode === 2) {
      const nextMute = value >= 0.5;
      if (Boolean(ret.mute) === nextMute) return;
      ret.mute = nextMute;
      const muted = ret.mute || (this.anyReturnSoloed && !ret.solo);
      this.returnTargetGains[idx] = muted ? 0 : ret.volume;
    } else if (paramCode === 3) {
      const nextSolo = value >= 0.5;
      if (Boolean(ret.solo) === nextSolo) return;
      ret.solo = nextSolo;
      let anySolo = false;
      for (let i = 0; i < this.config.returns.length; i++) {
        if (this.config.returns[i].solo) {
          anySolo = true;
          break;
        }
      }
      this.anyReturnSoloed = anySolo;
      for (let i = 0; i < this.config.returns.length; i++) {
        const r = this.config.returns[i];
        const muted = r.mute || (anySolo && !r.solo);
        this.returnTargetGains[i] = muted ? 0 : r.volume;
      }
    } else if (paramCode === 4) {
      const nextByp = value >= 0.5;
      if (Boolean(ret.chainBypassed) === nextByp) return;
      ret.chainBypassed = nextByp;
      this.syncActiveProcessorPool(false, false);
      this.rebuildChainMappingsAndPdc();
      this.returnWakeState[idx] = 1;
      this.returnSilentCount[idx] = 0;
    }
    this.evalPlanDirty = true;
  }

  public applyAutomatedBusScalar(busId: string, paramCode: number, value: number): void {
    const idx = this.busIndexById.get(busId);
    if (idx === undefined) return;
    const bus = this.config.buses[idx];
    if (!bus) return;

    if (paramCode === 0) {
      const nextGain = Math.max(0, Math.min(1.5, value));
      if (Math.abs(nextGain - bus.gain) < 1e-6) return;
      bus.gain = nextGain;
      this.busTargetGains[idx] = bus.muted ? 0 : bus.gain;
    } else if (paramCode === 1) {
      const nextPan = Math.max(-1, Math.min(1, value));
      if (Math.abs(nextPan - bus.pan) < 1e-6) return;
      bus.pan = nextPan;
      const trig = computePanTrig(nextPan);
      this.busPanGtEps[idx] = trig.panGtEps ? 1 : 0;
      this.busPanCos[idx] = trig.panCos;
      this.busPanSin[idx] = trig.panSin;
      this.busPanStereoCos[idx] = trig.panStereoCos;
      this.busPanStereoSin[idx] = trig.panStereoSin;
    } else if (paramCode === 2) {
      const nextMuted = value >= 0.5;
      if (Boolean(bus.muted) === nextMuted) return;
      bus.muted = nextMuted;
      this.busTargetGains[idx] = bus.muted ? 0 : bus.gain;
    } else if (paramCode === 3) {
      const nextByp = value >= 0.5;
      if (Boolean(bus.chainBypassed) === nextByp) return;
      bus.chainBypassed = nextByp;
      this.syncActiveProcessorPool(false, false);
      this.rebuildChainMappingsAndPdc();
      this.busWakeState[idx] = 1;
      this.busSilentCount[idx] = 0;
    }
    this.evalPlanDirty = true;
  }

  public applyAutomatedMasterInsertChainBypass(bypassed: boolean): void {
    const conn =
      this.masterInsertConn ??
      this.config.connections.find(
        (c) =>
          c.id === 'conn-insert-master' ||
          (c.type === 'insert' && c.sourceNodeId === 'master:master-bus')
      );
    if (!conn || Boolean(conn.chainBypassed) === bypassed) return;
    conn.chainBypassed = bypassed;
    this.syncActiveProcessorPool(false, false);
    this.rebuildChainMappingsAndPdc();
  }

  public applyAutomatedChannelFxSend(chNum: number, fxBusIndex1Or2: 1 | 2, gain: number): void {
    const connId = `conn-send-ch${chNum}-fx-bus-${fxBusIndex1Or2}`;
    const cc = this.compiledConnById.get(connId);
    if (!cc) return;
    const clamped = Math.max(0, Math.min(1, Number.isFinite(gain) ? gain : 0));
    const target = clamped > 1e-4 ? clamped : 0;
    if (Math.abs(cc.targetGain - target) < 1e-6) return;
    cc.conn.params.gain = clamped;
    cc.conn.enabled = clamped > 1e-4;
    cc.targetGain = target;
    if (cc.conn.enabled) {
      let list = this.sendConnsBySource.get(cc.conn.sourceNodeId);
      if (!list) {
        list = [cc];
        this.sendConnsBySource.set(cc.conn.sourceNodeId, list);
      } else if (!list.includes(cc)) {
        list.push(cc);
      }
      const knownIdx = KNOWN_SOURCE_INDEX[cc.conn.sourceNodeId];
      if (knownIdx !== undefined) {
        this.flatSourceSends[knownIdx] = list;
      }
    }
    this.evalPlanDirty = true;
  }

  public setChannelAccessInsertProcessor(channelNumber: number, processorType: string): void {
    const slotId = `slot-ch${channelNumber}-access`;
    let slot = this.config.processorSlots.find((s) => s.id === slotId);
    if (!slot) {
      slot = {
        id: slotId,
        label: `CH ${channelNumber} · Inserción Access`,
        processorType,
        bypassed: false,
        params: this.registry.getDefaultParams(processorType),
      };
      this.config.processorSlots.push(slot);
    } else if (slot.processorType !== processorType) {
      slot.processorType = processorType;
      slot.bypassed = false;
      slot.params = this.registry.getDefaultParams(processorType);
    }

    const pointId = `ch-${channelNumber}:post-preamp`;
    let conn = this.config.connections.find(
      (c) => c.type === 'insert' && c.sourceNodeId === pointId
    );
    if (!conn) {
      conn = {
        id: `conn-insert-ch${channelNumber}-post-preamp`,
        type: 'insert',
        sourceNodeId: pointId,
        destinationNodeId: pointId,
        signalType: 'insert-chain',
        channelFormat: 'mono',
        conversionMode: 'auto',
        enabled: true,
        chainBypassed: false,
        virtualExternal: false,
        params: { gain: 1, pan: 0 },
        processorSlotIds: [slotId],
      };
      this.config.connections.push(conn);
    } else {
      if (!conn.processorSlotIds) conn.processorSlotIds = [];
      if (!conn.processorSlotIds.includes(slotId)) {
        conn.processorSlotIds.unshift(slotId);
      }
      conn.enabled = true;
    }

    this.rebuildCompiledGraph(false);
  }

  public getChannelAccessInsertProcessor(channelNumber: number): string {
    const slot = this.config.processorSlots.find((s) => s.id === `slot-ch${channelNumber}-access`);
    return slot?.processorType ?? 'bypass';
  }

  public getActiveProcessorPoolCount(): number {
    return this.processorPool.size;
  }

  public getAllocatedPdcBufferCount(): number {
    let count = this.mainBusCompensator.hasAllocatedBuffers() ? 1 : 0;
    for (const comp of this.busCompensators.values()) {
      if (comp.hasAllocatedBuffers()) count += 1;
    }
    for (const comp of this.returnCompensators.values()) {
      if (comp.hasAllocatedBuffers()) count += 1;
    }
    return count;
  }

  public resetAllStates(): void {
    for (const proc of this.processorPool.values()) {
      proc.reset();
    }
    for (const monProc of this.monMasterProcessorPool.values()) {
      monProc.reset();
    }
    this.mainBusCompensator.reset();
    this.monMasterMainBusCompensator.reset();
    for (const comp of this.busCompensators.values()) comp.reset();
    for (const comp of this.returnCompensators.values()) comp.reset();

    this.busAccumL.fill(0);
    this.busAccumR.fill(0);
    this.busOutL.fill(0);
    this.busOutR.fill(0);
    this.returnOutL.fill(0);
    this.returnOutR.fill(0);
    this.trackBusRecAccum.fill(0);
    this.resetAllIdleGates(0);
    this.lastChPostFx1.fill(0);
    this.masterExtraL = 0;
    this.masterExtraR = 0;
    this.masterInRmsL = 0;
    this.masterInRmsR = 0;
    this.masterOutRmsL = 0;
    this.masterOutRmsR = 0;
    this.evalPlanDirty = true;
  }

  /**
   * Removes disconnected processor instances, dead delay compensators, and stale rampers.
   */
  public pruneDisconnectedResources(): void {
    this.collectActiveSlotUsage();

    for (const existingId of Array.from(this.processorPool.keys())) {
      const slot = this.slotById.get(existingId);
      const keep =
        slot &&
        slot.processorType !== 'bypass' &&
        !slot.bypassed &&
        this.activeSlotIdsScratch.has(existingId);
      if (!keep) {
        const existing = this.processorPool.get(existingId);
        if (existing) this.slotByInstance.delete(existing);
        this.processorPool.delete(existingId);
      }
    }

    const activeBusIds = new Set(this.config.buses.map((b) => b.id));
    for (const bid of Array.from(this.busCompensators.keys())) {
      if (!activeBusIds.has(bid)) this.busCompensators.delete(bid);
    }
    for (const bid of Array.from(this.busGainSmooth.keys())) {
      if (!activeBusIds.has(bid)) this.busGainSmooth.delete(bid);
    }

    const activeRetIds = new Set(this.config.returns.map((r) => r.id));
    for (const rid of Array.from(this.returnCompensators.keys())) {
      if (!activeRetIds.has(rid)) this.returnCompensators.delete(rid);
    }
    for (const rid of Array.from(this.returnGainSmooth.keys())) {
      if (!activeRetIds.has(rid)) this.returnGainSmooth.delete(rid);
    }

    const activeConnIds = new Set(this.config.connections.map((c) => c.id));
    for (const cid of Array.from(this.connGainSmooth.keys())) {
      if (!activeConnIds.has(cid)) this.connGainSmooth.delete(cid);
    }
  }

  private ensureBusTableCapacity(len: number): void {
    if (this.busTargetGains.length >= len) return;
    const cap = Math.max(len, 16);
    this.busAccumL = new Float64Array(cap);
    this.busAccumR = new Float64Array(cap);
    this.busOutL = new Float64Array(cap);
    this.busOutR = new Float64Array(cap);
    this.busGainSmoothArr = new Float64Array(cap);
    this.busTargetGains = new Float64Array(cap);
    this.busPanCos = new Float64Array(cap);
    this.busPanSin = new Float64Array(cap);
    this.busPanStereoCos = new Float64Array(cap);
    this.busPanStereoSin = new Float64Array(cap);
    this.busPanGtEps = new Uint8Array(cap);
    this.busActiveChains = new Array(cap).fill(null);
    this.busComps = new Array(cap).fill(null);
    this.busAllowIdleGate = new Uint8Array(cap);
    this.busIdleGrace = new Int32Array(cap);
    this.busWakeState = new Uint8Array(cap);
    this.busSilentCount = new Int32Array(cap);
    this.busSuppressBypassedFx = new Uint8Array(cap);
    this.busTargetBusIdx = new Int32Array(cap).fill(-2);
    this.busOutSends = new Array(cap).fill(null);
    this.busHasExplicitBusConn = new Uint8Array(cap);
    this.busHasIncomingRoutes = new Uint8Array(cap);
    this.busSkippedScratch = new Uint8Array(cap);
    this.activeDestBusIndices = new Int32Array(cap);
  }

  private ensureReturnTableCapacity(len: number): void {
    if (this.returnTargetGains.length >= len) return;
    const cap = Math.max(len, 16);
    this.returnOutL = new Float64Array(cap);
    this.returnOutR = new Float64Array(cap);
    this.returnGainSmoothArr = new Float64Array(cap);
    this.returnTargetGains = new Float64Array(cap);
    this.returnSrcBusIdx = new Int32Array(cap);
    this.returnPanCos = new Float64Array(cap);
    this.returnPanSin = new Float64Array(cap);
    this.returnPanStereoCos = new Float64Array(cap);
    this.returnPanStereoSin = new Float64Array(cap);
    this.returnPanGtEps = new Uint8Array(cap);
    this.returnActiveChains = new Array(cap).fill(null);
    this.returnComps = new Array(cap).fill(null);
    this.returnHasOutSends = new Uint8Array(cap);
    this.returnOutSends = new Array(cap).fill(null);
    this.returnDestBusIdx = new Int32Array(cap).fill(-1);
    this.returnAllowIdleGate = new Uint8Array(cap);
    this.returnIdleGrace = new Int32Array(cap);
    this.returnWakeState = new Uint8Array(cap);
    this.returnSilentCount = new Int32Array(cap);
  }

  private isPointExecutedInSignalPath(pointId: string): boolean {
    return isInsertionPointSupportedByMachine(this.profile.machineId, pointId);
  }

  private collectActiveSlotUsage(): void {
    this.activeSlotIdsScratch.clear();
    this.parallelFxSlotIdsScratch.clear();

    for (let i = 0; i < this.config.connections.length; i++) {
      const conn = this.config.connections[i];
      if (conn.type !== 'insert') continue;
      if (!conn.enabled || conn.chainBypassed) continue;
      if (!this.isPointExecutedInSignalPath(conn.sourceNodeId)) continue;
      const slotIds = conn.processorSlotIds;
      if (!slotIds) continue;
      for (let j = 0; j < slotIds.length; j++) {
        this.activeSlotIdsScratch.add(slotIds[j]);
      }
    }

    for (let i = 0; i < this.config.buses.length; i++) {
      const bus = this.config.buses[i];
      if (bus.chainBypassed) continue;
      const isFx = bus.category === 'fx';
      const slotIds = bus.insertSlotIds;
      for (let j = 0; j < slotIds.length; j++) {
        const sid = slotIds[j];
        this.activeSlotIdsScratch.add(sid);
        if (isFx) {
          this.parallelFxSlotIdsScratch.add(sid);
        }
      }
    }

    for (let i = 0; i < this.config.returns.length; i++) {
      const ret = this.config.returns[i];
      if (ret.chainBypassed) continue;
      const slotIds = ret.insertSlotIds;
      for (let j = 0; j < slotIds.length; j++) {
        this.activeSlotIdsScratch.add(slotIds[j]);
      }
    }
  }

  private ensurePoolInstanceForSlot(
    slot: ProcessorRackSlotConfig,
    isParallelFx: boolean
  ): DspProcessorInstance {
    const inst = this.registry.create(slot.processorType, this.sampleRate, slot.params);
    inst.setDeterministicSlotKey?.(slot.id);
    this.processorPool.set(slot.id, inst);
    this.slotByInstance.set(inst, slot);
    inst.configure(slot.processorType, slot.params, false, true);
    inst.setOversamplingCeiling?.(this.oversamplingCeiling);
    inst.setParallelWetOnly?.(isParallelFx);
    return inst;
  }

  private syncActiveProcessorPool(reconfigureExisting: boolean, immediateForExisting: boolean): void {
    this.collectActiveSlotUsage();
    this.slotById.clear();
    this.slotByInstance.clear();

    const keepIds = this.keptPoolIdsScratch;
    keepIds.clear();

    for (let i = 0; i < this.config.processorSlots.length; i++) {
      const slot = this.config.processorSlots[i];
      this.slotById.set(slot.id, slot);
      const shouldInstantiate =
        slot.processorType !== 'bypass' &&
        !slot.bypassed &&
        this.activeSlotIdsScratch.has(slot.id);

      if (!shouldInstantiate) {
        if (this.processorPool.has(slot.id)) {
          this.processorPool.delete(slot.id);
        }
        continue;
      }

      keepIds.add(slot.id);
      const isParallelFx = this.parallelFxSlotIdsScratch.has(slot.id);
      let inst = this.processorPool.get(slot.id);
      if (!inst || inst.getType() !== slot.processorType) {
        inst = this.ensurePoolInstanceForSlot(slot, isParallelFx);
      } else {
        this.slotByInstance.set(inst, slot);
        if (reconfigureExisting) {
          inst.configure(slot.processorType, slot.params, false, immediateForExisting);
          inst.setOversamplingCeiling?.(this.oversamplingCeiling);
        }
        inst.setParallelWetOnly?.(isParallelFx);
      }
    }

    for (const existingId of this.processorPool.keys()) {
      if (!keepIds.has(existingId)) {
        this.processorPool.delete(existingId);
      }
    }
  }

  private compileInsertConnectionsAndPointMap(): void {
    this.insertChainsByPoint.clear();
    this.chainLatencyByPoint.clear();
    this.chainBypassedByPoint.clear();
    this.chPostEqSlotIds.fill(null);

    for (let i = 0; i < this.config.connections.length; i++) {
      const conn = this.config.connections[i];
      if (conn.type !== 'insert') continue;
      const pointId = conn.sourceNodeId;
      if (!this.isPointExecutedInSignalPath(pointId)) {
        this.chainBypassedByPoint.set(pointId, true);
        if (!this.insertChainsByPoint.has(pointId)) {
          this.insertChainsByPoint.set(pointId, []);
        }
        this.chainLatencyByPoint.set(pointId, 0);
        continue;
      }
      const bypassedChain = !conn.enabled || Boolean(conn.chainBypassed);
      this.chainBypassedByPoint.set(pointId, bypassedChain);

      const chain: DspProcessorInstance[] = this.insertChainsByPoint.get(pointId) ?? [];
      const slotIds = conn.processorSlotIds ?? [];

      if (pointId.startsWith('ch-') && pointId.endsWith(':post-eq')) {
        const chNum = parseInt(pointId.slice(3, pointId.indexOf(':')), 10);
        if (chNum >= 1 && chNum <= MAX_ROUTING_CHANNELS) {
          const existing = this.chPostEqSlotIds[chNum - 1];
          this.chPostEqSlotIds[chNum - 1] = existing ? existing.concat(slotIds) : slotIds;
        }
      }

      let totalLat = 0;
      for (let j = 0; j < slotIds.length; j++) {
        const inst = this.processorPool.get(slotIds[j]);
        if (inst) {
          chain.push(inst);
          if (!bypassedChain) totalLat += inst.getLatencySamples();
        }
      }
      this.insertChainsByPoint.set(pointId, chain);
      this.chainLatencyByPoint.set(pointId, totalLat);
    }
  }

  private rebuildChainMappingsAndPdc(): void {
    this.compileInsertConnectionsAndPointMap();

    for (let i = 0; i < this.config.buses.length; i++) {
      const bus = this.config.buses[i];
      const chain: DspProcessorInstance[] = [];
      let lat = 0;
      const isParallelFxBus = bus.category === 'fx';
      for (let j = 0; j < bus.insertSlotIds.length; j++) {
        const inst = this.processorPool.get(bus.insertSlotIds[j]);
        if (inst) {
          inst.setParallelWetOnly?.(isParallelFxBus);
          chain.push(inst);
          if (!bus.chainBypassed) lat += inst.getLatencySamples();
        }
      }
      const key = this.busKeyByIdx[i] ?? `bus:${bus.id}`;
      this.busKeyByIdx[i] = key;
      this.insertChainsByPoint.set(key, chain);
      this.chainLatencyByPoint.set(key, lat);
      this.chainBypassedByPoint.set(key, Boolean(bus.chainBypassed));
    }

    for (let i = 0; i < this.config.returns.length; i++) {
      const ret = this.config.returns[i];
      const chain: DspProcessorInstance[] = [];
      let lat = 0;
      for (let j = 0; j < ret.insertSlotIds.length; j++) {
        const inst = this.processorPool.get(ret.insertSlotIds[j]);
        if (inst) {
          chain.push(inst);
          if (!ret.chainBypassed) lat += inst.getLatencySamples();
        }
      }
      const key = this.returnKeyByIdx[i] ?? `return:${ret.id}`;
      this.returnKeyByIdx[i] = key;
      this.insertChainsByPoint.set(key, chain);
      this.chainLatencyByPoint.set(key, lat);
      this.chainBypassedByPoint.set(key, Boolean(ret.chainBypassed));
    }

    this.recomputeParallelLatencyCompensation();
    this.refreshActiveChainsOnly();
  }

  private rebuildCompiledGraph(immediate: boolean): void {
    // 1. Create/update only active non-bypassed processor instances WITHOUT resetting existing state unless type changed
    this.syncActiveProcessorPool(true, immediate);
    this.pruneDisconnectedResources();

    // 2. Compile insert chains & latencies
    this.compileInsertConnectionsAndPointMap();

    // 3. Index buses & smoothers
    this.ensureBusTableCapacity(this.config.buses.length);
    this.busIndexById.clear();
    this.busKeyByIdx = new Array(this.config.buses.length);
    for (let i = 0; i < this.config.buses.length; i++) {
      const bus = this.config.buses[i];
      this.busIndexById.set(bus.id, i);

      const targetGain = bus.muted ? 0 : bus.gain;
      this.busTargetGains[i] = targetGain;
      const initialSmooth = immediate
        ? targetGain
        : this.busGainSmooth.has(bus.id)
        ? this.busGainSmooth.get(bus.id)!
        : 0;
      this.busGainSmooth.set(bus.id, initialSmooth);
      this.busGainSmoothArr[i] = initialSmooth;

      let comp = this.busCompensators.get(bus.id);
      if (!comp) {
        comp = new StereoDelayCompensator();
        this.busCompensators.set(bus.id, comp);
      }
      this.busComps[i] = comp;

      const trig = computePanTrig(bus.pan);
      this.busPanGtEps[i] = trig.panGtEps ? 1 : 0;
      this.busPanCos[i] = trig.panCos;
      this.busPanSin[i] = trig.panSin;
      this.busPanStereoCos[i] = trig.panStereoCos;
      this.busPanStereoSin[i] = trig.panStereoSin;

      const chain: DspProcessorInstance[] = [];
      let lat = 0;
      const isParallelFxBus = bus.category === 'fx';
      for (const sid of bus.insertSlotIds) {
        const inst = this.processorPool.get(sid);
        if (inst) {
          inst.setParallelWetOnly?.(isParallelFxBus);
          chain.push(inst);
          if (!bus.chainBypassed) lat += inst.getLatencySamples();
        }
      }
      const key = `bus:${bus.id}`;
      this.busKeyByIdx[i] = key;
      this.insertChainsByPoint.set(key, chain);
      this.chainLatencyByPoint.set(key, lat);
      this.chainBypassedByPoint.set(key, Boolean(bus.chainBypassed));
    }

    // 4. Index returns & smoothers
    this.ensureReturnTableCapacity(this.config.returns.length);
    this.anyReturnSoloed = this.config.returns.some((r) => r.solo);
    this.returnIndexById.clear();
    this.returnKeyByIdx = new Array(this.config.returns.length);
    for (let i = 0; i < this.config.returns.length; i++) {
      const ret = this.config.returns[i];
      this.returnIndexById.set(ret.id, i);
      this.returnSrcBusIdx[i] = this.busIndexById.get(ret.sourceBusId) ?? -1;

      const muted = ret.mute || (this.anyReturnSoloed && !ret.solo);
      const targetVol = muted ? 0 : ret.volume;
      this.returnTargetGains[i] = targetVol;
      const initialRet = immediate
        ? targetVol
        : this.returnGainSmooth.has(ret.id)
        ? this.returnGainSmooth.get(ret.id)!
        : 0;
      this.returnGainSmooth.set(ret.id, initialRet);
      this.returnGainSmoothArr[i] = initialRet;

      let comp = this.returnCompensators.get(ret.id);
      if (!comp) {
        comp = new StereoDelayCompensator();
        this.returnCompensators.set(ret.id, comp);
      }
      this.returnComps[i] = comp;

      const trig = computePanTrig(ret.pan);
      this.returnPanGtEps[i] = trig.panGtEps ? 1 : 0;
      this.returnPanCos[i] = trig.panCos;
      this.returnPanSin[i] = trig.panSin;
      this.returnPanStereoCos[i] = trig.panStereoCos;
      this.returnPanStereoSin[i] = trig.panStereoSin;

      const chain: DspProcessorInstance[] = [];
      let lat = 0;
      for (const sid of ret.insertSlotIds) {
        const inst = this.processorPool.get(sid);
        if (inst) {
          chain.push(inst);
          if (!ret.chainBypassed) lat += inst.getLatencySamples();
        }
      }
      const key = `return:${ret.id}`;
      this.returnKeyByIdx[i] = key;
      this.insertChainsByPoint.set(key, chain);
      this.chainLatencyByPoint.set(key, lat);
      this.chainBypassedByPoint.set(key, Boolean(ret.chainBypassed));
    }

    const trackCap = Math.max(8, this.profile.trackCount + 1);
    if (this.trackBusRecAccum.length < trackCap) {
      this.trackBusRecAccum = new Float64Array(trackCap);
    }
    if (this.activeRecordTrackIndices.length < trackCap) {
      this.activeRecordTrackIndices = new Int32Array(trackCap);
    }
    if (this.trackBusRecArmed.length < trackCap) {
      this.trackBusRecArmed = new Array<boolean>(trackCap).fill(false);
    } else {
      this.trackBusRecArmed.fill(false);
    }
    for (const bus of this.config.buses) {
      if (
        !bus.muted &&
        bus.assignToRecordTrack !== null &&
        bus.assignToRecordTrack >= 1 &&
        bus.assignToRecordTrack < this.trackBusRecArmed.length
      ) {
        this.trackBusRecArmed[bus.assignToRecordTrack] = true;
      }
    }

    // 5. Compile send/bus connections & smoothers into typed arrays & fast structs
    this.sendConnsBySource.clear();
    this.compiledConnById.clear();
    this.compiledConnList = [];
    this.masterInsertConn = null;
    this.flatSourceSends.fill(null);

    const connCap = Math.max(32, this.config.connections.length);
    if (this.connGainSmoothArr.length < connCap) {
      this.connGainSmoothArr = new Float64Array(connCap);
    }

    let cSmoothIdx = 0;
    for (const conn of this.config.connections) {
      if (
        conn.type === 'insert' &&
        (conn.id === 'conn-insert-master' || conn.sourceNodeId === 'master:master-bus')
      ) {
        this.masterInsertConn = conn;
      }
      if (conn.type === 'send' || conn.type === 'bus' || conn.type === 'output') {
        const tgt = conn.enabled ? conn.params.gain : 0;
        const initSmooth = immediate
          ? tgt
          : this.connGainSmooth.has(conn.id)
          ? this.connGainSmooth.get(conn.id)!
          : 0;
        this.connGainSmooth.set(conn.id, initSmooth);

        if (conn.type === 'send' || conn.type === 'bus') {
          const idx = cSmoothIdx++;
          if (idx >= this.connGainSmoothArr.length) {
            const grown = new Float64Array(this.connGainSmoothArr.length * 2);
            grown.set(this.connGainSmoothArr);
            this.connGainSmoothArr = grown;
          }
          this.connGainSmoothArr[idx] = initSmooth;

          const trig = computePanTrig(conn.params.pan);
          const destBusIdx =
            conn.destinationNodeId === 'master-bus'
              ? -1
              : (this.busIndexById.get(conn.destinationNodeId) ?? -2);

          const compiled: CompiledSendConn = {
            conn,
            smoothIdx: idx,
            targetGain: tgt,
            destBusIdx,
            isPreFader: Boolean(conn.params.preFader),
            tapKind: normalizeSendTapKind(conn.params.insertTap),
            dstFormat: conn.channelFormat,
            convMode: conn.conversionMode,
            panGtEps: trig.panGtEps,
            panCos: trig.panCos,
            panSin: trig.panSin,
            panStereoCos: trig.panStereoCos,
            panStereoSin: trig.panStereoSin,
          };
          this.compiledConnById.set(conn.id, compiled);
          this.compiledConnList.push(compiled);

          if (conn.enabled || initSmooth > 1e-6) {
            const list = this.sendConnsBySource.get(conn.sourceNodeId) ?? [];
            list.push(compiled);
            this.sendConnsBySource.set(conn.sourceNodeId, list);

            const knownIdx = KNOWN_SOURCE_INDEX[conn.sourceNodeId];
            if (knownIdx !== undefined) {
              this.flatSourceSends[knownIdx] = list;
            }
          }
        }
      }
    }

    for (let i = 0; i < this.config.returns.length; i++) {
      const retId = this.config.returns[i].id;
      this.returnHasOutSends[i] = this.sendConnsBySource.has(retId) ? 1 : 0;
    }

    // 5.5 Cache output gains for O(1) per-sample access
    this.refreshCachedOutputGains();

    // 6. Precompute single-pass topological evaluation order for Buses & Returns
    this.rebuildTopologicalEvalOrder();

    // 7. Compute Parallel Latency Compensation (PDC) for branches merging at Master
    this.recomputeParallelLatencyCompensation();

    // 8. Build active execution chains & idle gating metadata
    this.refreshActiveChainsOnly();

    this.resetAllIdleGates(immediate ? 0 : 1);
    this.busAccumL.fill(0);
    this.busAccumR.fill(0);
    this.busOutL.fill(0);
    this.busOutR.fill(0);
    this.returnOutL.fill(0);
    this.returnOutR.fill(0);
    this.trackBusRecAccum.fill(0);
    this.masterExtraL = 0;
    this.masterExtraR = 0;
    this.refreshBlockRoutingMetadata();
  }

  private rebuildTopologicalEvalOrder(): void {
    interface TopoNode {
      key: string;
      kind: 'bus' | 'return';
      idx: number;
    }
    const nodes = new Map<string, TopoNode>();
    const adj = new Map<string, string[]>();
    const inDegree = new Map<string, number>();

    for (let i = 0; i < this.config.buses.length; i++) {
      const k = `bus:${this.config.buses[i].id}`;
      nodes.set(k, { key: k, kind: 'bus', idx: i });
      adj.set(k, []);
      inDegree.set(k, 0);
    }
    for (let i = 0; i < this.config.returns.length; i++) {
      const k = `ret:${this.config.returns[i].id}`;
      nodes.set(k, { key: k, kind: 'return', idx: i });
      adj.set(k, []);
      inDegree.set(k, 0);
    }

    const addEdge = (fromKey: string, toKey: string) => {
      if (fromKey === toKey || !nodes.has(fromKey) || !nodes.has(toKey)) return;
      const list = adj.get(fromKey)!;
      if (!list.includes(toKey)) {
        list.push(toKey);
        inDegree.set(toKey, (inDegree.get(toKey) ?? 0) + 1);
      }
    };

    for (const bus of this.config.buses) {
      if ((bus.category === 'auxiliary' || bus.category === 'subgroup') && bus.targetNodeId) {
        addEdge(`bus:${bus.id}`, `bus:${bus.targetNodeId}`);
      }
    }
    for (const ret of this.config.returns) {
      addEdge(`bus:${ret.sourceBusId}`, `ret:${ret.id}`);
      if (ret.destinationNodeId && ret.destinationNodeId !== 'master-bus') {
        addEdge(`ret:${ret.id}`, `bus:${ret.destinationNodeId}`);
      }
    }
    for (const conn of this.config.connections) {
      if (!conn.enabled || (conn.type !== 'send' && conn.type !== 'bus')) continue;
      const fromKey = this.busIndexById.has(conn.sourceNodeId)
        ? `bus:${conn.sourceNodeId}`
        : this.returnIndexById.has(conn.sourceNodeId)
        ? `ret:${conn.sourceNodeId}`
        : '';
      const toKey = this.busIndexById.has(conn.destinationNodeId)
        ? `bus:${conn.destinationNodeId}`
        : '';
      if (fromKey && toKey) addEdge(fromKey, toKey);
    }

    const queue: string[] = [];
    for (const [k, deg] of inDegree.entries()) {
      if (deg === 0) queue.push(k);
    }

    const order: Array<{ kind: 'bus' | 'return'; idx: number }> = [];
    const visited = new Set<string>();
    while (queue.length > 0) {
      const cur = queue.shift()!;
      if (visited.has(cur)) continue;
      visited.add(cur);
      const node = nodes.get(cur)!;
      order.push({ kind: node.kind, idx: node.idx });
      for (const nxt of adj.get(cur) ?? []) {
        const nextDeg = (inDegree.get(nxt) ?? 0) - 1;
        inDegree.set(nxt, nextDeg);
        if (nextDeg <= 0 && !visited.has(nxt)) {
          queue.push(nxt);
        }
      }
    }

    for (const [k, node] of nodes.entries()) {
      if (!visited.has(k)) {
        order.push({ kind: node.kind, idx: node.idx });
      }
    }

    this.graphEvalOrder = order;
    const busOrderPos = new Int32Array(this.config.buses.length).fill(-1);
    for (let k = 0; k < order.length; k++) {
      if (order[k].kind === 'bus') busOrderPos[order[k].idx] = k;
    }
    let cyclicOrder = false;
    for (let k = 0; k < order.length; k++) {
      if (order[k].kind === 'return') {
        const srcBus = this.returnSrcBusIdx[order[k].idx];
        if (srcBus >= 0 && busOrderPos[srcBus] > k) {
          cyclicOrder = true;
          break;
        }
      }
    }
    this.hasCyclicBusReturnOrder = cyclicOrder;
    this.hasAnyGraphCycle = cyclicOrder || visited.size < nodes.size;
    this.evalPlanDirty = true;
  }

  private recomputeParallelLatencyCompensation(): void {
    // Compute channel insert latency (max across active channel insert points feeding main/parallel)
    let maxChInsertLat = 0;
    for (let ch = 1; ch <= this.profile.channelCount; ch++) {
      const chLat =
        (this.chainLatencyByPoint.get(`ch-${ch}:pre-preamp`) ?? 0) +
        (this.chainLatencyByPoint.get(`ch-${ch}:post-preamp`) ?? 0) +
        (this.chainLatencyByPoint.get(`ch-${ch}:pre-eq`) ?? 0) +
        (this.chainLatencyByPoint.get(`ch-${ch}:post-eq`) ?? 0) +
        (this.chainLatencyByPoint.get(`ch-${ch}:pre-fader`) ?? 0) +
        (this.chainLatencyByPoint.get(`ch-${ch}:post-fader`) ?? 0);
      if (chLat > maxChInsertLat) maxChInsertLat = chLat;
    }

    const busLatL = this.chainLatencyByPoint.get('machine-bus-l:pre-record-bus') ?? 0;
    const busLatR = this.chainLatencyByPoint.get('machine-bus-r:pre-record-bus') ?? 0;
    const mainDirectLatency = maxChInsertLat + Math.max(busLatL, busLatR);

    let maxArrival = mainDirectLatency;

    const busLatencies = new Map<string, number>();
    for (const bus of this.config.buses) {
      const lat = maxChInsertLat + (this.chainLatencyByPoint.get(`bus:${bus.id}`) ?? 0);
      busLatencies.set(bus.id, lat);
      if (
        (bus.category === 'subgroup' || bus.category === 'auxiliary') &&
        bus.targetNodeId === 'master-bus' &&
        !bus.muted
      ) {
        if (lat > maxArrival) maxArrival = lat;
      }
    }

    const printReturns = this.outputConfig.printReturnsToMixdown !== false;
    const retLatencies = new Map<string, number>();
    for (const ret of this.config.returns) {
      const srcBusLat = busLatencies.get(ret.sourceBusId) ?? maxChInsertLat;
      const ownLat = this.chainLatencyByPoint.get(`return:${ret.id}`) ?? 0;
      const totalRetLat = srcBusLat + ownLat;
      retLatencies.set(ret.id, totalRetLat);
      const retMuted = ret.mute || (this.anyReturnSoloed && !ret.solo) || ret.volume <= 1e-6;
      if (printReturns && ret.destinationNodeId === 'master-bus' && !retMuted) {
        if (totalRetLat > maxArrival) maxArrival = totalRetLat;
      }
    }

    this.maxMasterBranchLatency = maxArrival;
    this.mainBusCompensator.setDelaySamples(maxArrival - mainDirectLatency);

    for (const bus of this.config.buses) {
      const comp = this.busCompensators.get(bus.id);
      if (!comp) continue;
      if (
        (bus.category === 'subgroup' || bus.category === 'auxiliary') &&
        bus.targetNodeId === 'master-bus'
      ) {
        const bLat = busLatencies.get(bus.id) ?? 0;
        comp.setDelaySamples(maxArrival - bLat);
      } else {
        comp.setDelaySamples(0);
      }
    }

    for (const ret of this.config.returns) {
      const comp = this.returnCompensators.get(ret.id);
      if (!comp) continue;
      if (printReturns && ret.destinationNodeId === 'master-bus') {
        const rLat = retLatencies.get(ret.id) ?? 0;
        comp.setDelaySamples(maxArrival - rLat);
      } else {
        comp.setDelaySamples(0);
      }
    }
  }

  private hasRampingOutSends(conns: readonly CompiledSendConn[] | null): boolean {
    if (!conns) return false;
    for (let i = 0; i < conns.length; i++) {
      const c = conns[i];
      if (this.connGainSmoothArr[c.smoothIdx] !== c.targetGain) return true;
    }
    return false;
  }

  private refreshBlockRoutingMetadata(): void {
    this.evalPlanDirty = false;
    const nBuses = this.config.buses.length;
    const nReturns = this.config.returns.length;

    let anySourceSends = false;
    for (let k = 0; k < this.flatSourceSends.length; k++) {
      if (this.flatSourceSends[k] !== null) {
        anySourceSends = true;
        break;
      }
    }
    this.hasAnySourceSendsFlag = anySourceSends;

    this.busHasIncomingRoutes.fill(0, 0, nBuses);
    let masterExtraWriters = false;

    const propagateOutSends = (list: readonly CompiledSendConn[] | null) => {
      if (!list) return;
      for (let i = 0; i < list.length; i++) {
        const cc = list[i];
        if (cc.targetGain > 1e-6 || this.connGainSmoothArr[cc.smoothIdx] > 1e-6) {
          if (cc.destBusIdx === -1) {
            masterExtraWriters = true;
          } else if (cc.destBusIdx >= 0 && cc.destBusIdx < nBuses) {
            this.busHasIncomingRoutes[cc.destBusIdx] = 1;
          }
        }
      }
    };

    for (let i = 0; i < nBuses; i++) {
      const bus = this.config.buses[i];
      const conns = this.sendConnsBySource.get(bus.id) ?? null;
      this.busOutSends[i] = conns;

      let explicitBus = 0;
      if (conns !== null) {
        for (let c = 0; c < conns.length; c++) {
          if (conns[c].conn.type === 'bus' && conns[c].conn.enabled) {
            explicitBus = 1;
            break;
          }
        }
      }
      this.busHasExplicitBusConn[i] = explicitBus;

      let targetBusIdx = -2;
      if (
        (bus.category === 'auxiliary' || bus.category === 'subgroup') &&
        bus.targetNodeId &&
        bus.targetNodeId !== bus.id
      ) {
        targetBusIdx =
          bus.targetNodeId === 'master-bus'
            ? -1
            : (this.busIndexById.get(bus.targetNodeId) ?? -2);
      }
      this.busTargetBusIdx[i] = targetBusIdx;
    }

    for (let i = 0; i < nReturns; i++) {
      const ret = this.config.returns[i];
      const outConns = this.sendConnsBySource.get(ret.id) ?? null;
      this.returnOutSends[i] = outConns;
      this.returnHasOutSends[i] = outConns !== null ? 1 : 0;
      const destId = ret.destinationNodeId || 'master-bus';
      const destBusIdx =
        destId === 'master-bus' ? -1 : (this.busIndexById.get(destId) ?? -2);
      this.returnDestBusIdx[i] = destBusIdx;
    }

    const useDagPropagation = !this.hasAnyGraphCycle;

    if (useDagPropagation) {
      for (const [sourceId, list] of this.sendConnsBySource.entries()) {
        if (this.busIndexById.has(sourceId) || this.returnIndexById.has(sourceId)) {
          continue;
        }
        propagateOutSends(list);
      }
    } else {
      for (const list of this.sendConnsBySource.values()) {
        propagateOutSends(list);
      }
      for (let i = 0; i < nBuses; i++) {
        const targetBusIdx = this.busTargetBusIdx[i];
        const explicitBus = this.busHasExplicitBusConn[i];
        const busForcedOff =
          this.busGainSmoothArr[i] === this.busTargetGains[i] &&
          (this.busTargetGains[i] <= 1e-6 || this.busSuppressBypassedFx[i] !== 0);
        if (!busForcedOff && explicitBus === 0 && targetBusIdx !== -2) {
          if (targetBusIdx === -1) {
            masterExtraWriters = true;
          } else if (targetBusIdx >= 0 && targetBusIdx < nBuses) {
            this.busHasIncomingRoutes[targetBusIdx] = 1;
          }
        }
      }
      for (let i = 0; i < nReturns; i++) {
        const destBusIdx = this.returnDestBusIdx[i];
        if (destBusIdx >= 0 && destBusIdx < nBuses) {
          this.busHasIncomingRoutes[destBusIdx] = 1;
        }
      }
    }

    // Build filtered active evaluation plan for processUniversalBusesAndReturnsSample()
    // and propagate downstream activity for DAG graphs only when a bus/return is actually active.
    this.busSkippedScratch.fill(0, 0, nBuses);
    let evalCount = 0;
    for (let k = 0; k < this.graphEvalOrder.length; k++) {
      const step = this.graphEvalOrder[k];
      if (step.kind === 'bus') {
        const idx = step.idx;
        const gainSettled = this.busGainSmoothArr[idx] === this.busTargetGains[idx];
        const forcedZero =
          gainSettled &&
          (this.busTargetGains[idx] <= 1e-6 || this.busSuppressBypassedFx[idx] !== 0);
        const idleEmpty =
          gainSettled &&
          this.busHasIncomingRoutes[idx] === 0 &&
          this.busAccumL[idx] === 0 &&
          this.busAccumR[idx] === 0 &&
          this.busAllowIdleGate[idx] !== 0 &&
          this.busWakeState[idx] === 0 &&
          (!this.busComps[idx] || this.busComps[idx]!.isSettled()) &&
          !this.hasRampingOutSends(this.busOutSends[idx]);
        if (forcedZero || idleEmpty) {
          this.busOutL[idx] = 0;
          this.busOutR[idx] = 0;
          this.busSkippedScratch[idx] = 1;
          continue;
        }
        if (useDagPropagation) {
          propagateOutSends(this.busOutSends[idx]);
          const targetBusIdx = this.busTargetBusIdx[idx];
          if (this.busHasExplicitBusConn[idx] === 0 && targetBusIdx !== -2) {
            if (targetBusIdx === -1) {
              masterExtraWriters = true;
            } else if (targetBusIdx >= 0 && targetBusIdx < nBuses) {
              this.busHasIncomingRoutes[targetBusIdx] = 1;
            }
          }
        }
      } else {
        const idx = step.idx;
        const volSettled = this.returnGainSmoothArr[idx] === this.returnTargetGains[idx];
        const srcBus = this.returnSrcBusIdx[idx];
        const forcedZero =
          volSettled && (this.returnTargetGains[idx] <= 1e-6 || srcBus < 0);
        const idleEmpty =
          volSettled &&
          srcBus >= 0 &&
          this.busSkippedScratch[srcBus] === 1 &&
          this.returnAllowIdleGate[idx] !== 0 &&
          this.returnWakeState[idx] === 0 &&
          (!this.returnComps[idx] || this.returnComps[idx]!.isSettled()) &&
          !this.hasRampingOutSends(this.returnOutSends[idx]);
        if (forcedZero || idleEmpty) {
          this.returnOutL[idx] = 0;
          this.returnOutR[idx] = 0;
          continue;
        }
        if (useDagPropagation) {
          propagateOutSends(this.returnOutSends[idx]);
          const destBusIdx = this.returnDestBusIdx[idx];
          if (destBusIdx >= 0 && destBusIdx < nBuses) {
            this.busHasIncomingRoutes[destBusIdx] = 1;
          }
        }
      }
      if (evalCount < this.activeEvalSteps.length) {
        this.activeEvalSteps[evalCount].kind = step.kind;
        this.activeEvalSteps[evalCount].idx = step.idx;
      } else {
        this.activeEvalSteps.push({ kind: step.kind, idx: step.idx });
      }
      evalCount++;
    }
    this.activeEvalCount = evalCount;

    let destCount = 0;
    for (let i = 0; i < nBuses; i++) {
      if (this.busHasIncomingRoutes[i] !== 0) {
        this.activeDestBusIndices[destCount++] = i;
      } else {
        this.busAccumL[i] = 0;
        this.busAccumR[i] = 0;
      }
    }
    this.activeDestBusCount = destCount;

    let recCount = 0;
    const tLen = this.trackBusRecAccum.length;
    this.trackBusRecAccum.fill(0);
    for (let i = 0; i < nBuses; i++) {
      const t = this.config.buses[i].assignToRecordTrack;
      if (t !== null && t >= 1 && t < tLen) {
        let already = false;
        for (let k = 0; k < recCount; k++) {
          if (this.activeRecordTrackIndices[k] === t) {
            already = true;
            break;
          }
        }
        if (!already) {
          this.activeRecordTrackIndices[recCount++] = t;
        }
      }
    }
    this.activeRecordTrackCount = recCount;
    this.hasMasterExtraWriters = masterExtraWriters;
    this.needsSampleFrameClear =
      destCount > 0 || recCount > 0 || masterExtraWriters || this.hasCyclicBusReturnOrder;
  }

  /**
   * Resets per-sample additive summing accumulators (`busAccumL/R`, `masterExtraL/R`,
   * `trackBusRecAccum`) only for active routing destinations before emitting sample-frame
   * sends. Zeroes only destinations that actually receive sends/routes.
   */
  public beginSampleFrame(): void {
    if (this.evalPlanDirty) {
      this.refreshBlockRoutingMetadata();
    }
    this.masterExtraL = 0;
    this.masterExtraR = 0;
    if (!this.needsSampleFrameClear) {
      return;
    }
    const destCount = this.activeDestBusCount;
    for (let k = 0; k < destCount; k++) {
      const idx = this.activeDestBusIndices[k];
      this.busAccumL[idx] = 0;
      this.busAccumR[idx] = 0;
    }
    if (this.hasCyclicBusReturnOrder) {
      const nBuses = this.config.buses.length;
      for (let i = 0; i < nBuses; i++) {
        this.busOutL[i] = 0;
        this.busOutR[i] = 0;
      }
    }
    const recCount = this.activeRecordTrackCount;
    for (let k = 0; k < recCount; k++) {
      this.trackBusRecAccum[this.activeRecordTrackIndices[k]] = 0;
    }
  }

  private runChainStereo(
    chain: readonly DspProcessorInstance[],
    inL: number,
    inR: number,
    out: StereoSamplePair
  ): void {
    let curL = inL;
    let curR = inR;
    for (let i = 0; i < chain.length; i++) {
      chain[i].processStereo(curL, curR, this.pairScratch);
      curL = applyStabilityGuard(this.pairScratch.left);
      curR = applyStabilityGuard(this.pairScratch.right);
    }
    out.left = curL;
    out.right = curR;
  }

  private runChainMono(chain: readonly DspProcessorInstance[], sample: number): number {
    let cur = sample;
    for (let i = 0; i < chain.length; i++) {
      const inst = chain[i];
      if (inst.processMono) {
        cur = applyStabilityGuard(inst.processMono(cur));
      } else {
        inst.processStereo(cur, cur, this.pairScratch);
        cur = applyStabilityGuard(0.5 * (this.pairScratch.left + this.pairScratch.right));
      }
    }
    return cur;
  }

  public runChainStereoBlock(
    chain: readonly DspProcessorInstance[],
    bufL: Float32Array | Float64Array,
    bufR: Float32Array | Float64Array,
    count: number,
    offset = 0
  ): void {
    if (count <= 0 || chain.length === 0) return;
    const end = offset + count;
    for (let c = 0; c < chain.length; c++) {
      const inst = chain[c];
      if (inst.processStereoBlock) {
        inst.processStereoBlock(bufL, bufR, count, offset);
      } else {
        for (let i = offset; i < end; i++) {
          inst.processStereo(bufL[i], bufR[i], this.pairScratch);
          bufL[i] = this.pairScratch.left;
          bufR[i] = this.pairScratch.right;
        }
      }
      for (let i = offset; i < end; i++) {
        bufL[i] = applyStabilityGuard(bufL[i]);
        bufR[i] = applyStabilityGuard(bufR[i]);
      }
    }
  }

  public runChainMonoBlock(
    chain: readonly DspProcessorInstance[],
    buf: Float32Array | Float64Array,
    count: number,
    offset = 0
  ): void {
    if (count <= 0 || chain.length === 0) return;
    const end = offset + count;
    for (let c = 0; c < chain.length; c++) {
      const inst = chain[c];
      if (inst.processMonoBlock) {
        inst.processMonoBlock(buf, count, offset);
      } else if (inst.processMono) {
        for (let i = offset; i < end; i++) {
          buf[i] = inst.processMono(buf[i]);
        }
      } else {
        for (let i = offset; i < end; i++) {
          inst.processStereo(buf[i], buf[i], this.pairScratch);
          buf[i] = 0.5 * (this.pairScratch.left + this.pairScratch.right);
        }
      }
      for (let i = offset; i < end; i++) {
        buf[i] = applyStabilityGuard(buf[i]);
      }
    }
  }

  public processPointStereoBlock(
    pointId: string,
    bufL: Float32Array | Float64Array,
    bufR: Float32Array | Float64Array,
    count: number,
    offset = 0
  ): boolean {
    const chain = this.activeInsertChainsByPoint.get(pointId);
    if (!chain || chain.length === 0) return false;
    this.runChainStereoBlock(chain, bufL, bufR, count, offset);
    return true;
  }

  public processPointMonoBlock(
    pointId: string,
    buf: Float32Array | Float64Array,
    count: number,
    offset = 0
  ): boolean {
    const chain = this.activeInsertChainsByPoint.get(pointId);
    if (!chain || chain.length === 0) return false;
    this.runChainMonoBlock(chain, buf, count, offset);
    return true;
  }

  public hasActiveChannelInserts(chNum1Based: number): boolean {
    return this.hasAnyChInsert && this.flatChHasAny[chNum1Based - 1] !== 0;
  }

  public getChannelInsertMask(chIdx0To11: number): number {
    return this.hasAnyChInsert ? this.flatChPointMask[chIdx0To11] : 0;
  }

  public hasActiveChannelPoint(chIdx0To11: number, loc0To6: number): boolean {
    return this.hasAnyChInsert && (this.flatChPointMask[chIdx0To11] & (1 << loc0To6)) !== 0;
  }

  public hasActiveTapePlaybackInsert(trackIdx0To11: number): boolean {
    return this.flatTapeChains[trackIdx0To11] !== null;
  }

  public hasActiveMachineAuxInsert(): boolean {
    return this.flatMachineAuxChain !== null;
  }

  public hasActiveMachineBusInsert(isRight: boolean): boolean {
    return (isRight ? this.flatMachineBusRChain : this.flatMachineBusLChain) !== null;
  }

  public hasMachineBusInsertPending(isRight: boolean): boolean {
    const chain = isRight ? this.flatMachineBusRChain : this.flatMachineBusLChain;
    if (!chain) return false;
    const gIdx = isRight ? GLOBAL_IDX_MACHINE_BUS_R : GLOBAL_IDX_MACHINE_BUS_L;
    return !this.globalAllowIdleGate[gIdx] || this.globalWakeState[gIdx] !== 0;
  }

  public hasMainBusPdcDelay(): boolean {
    return this.mainBusCompensator.getDelaySamples() > 0;
  }

  public hasAnyTrackRecordBusFeed(): boolean {
    if (this.evalPlanDirty) this.refreshBlockRoutingMetadata();
    return this.activeRecordTrackCount > 0;
  }

  public hasAnySourceSends(): boolean {
    if (this.evalPlanDirty) this.refreshBlockRoutingMetadata();
    return this.hasAnySourceSendsFlag;
  }

  public hasSourceSend(sourceIndex: number): boolean {
    return this.flatSourceSends[sourceIndex] !== null;
  }

  public hasActiveUniversalGraphWork(): boolean {
    if (this.evalPlanDirty) this.refreshBlockRoutingMetadata();
    return this.activeEvalCount > 0 || this.hasMasterExtraWriters;
  }

  public hasChannelPreEqInserts(chNum1Based: number): boolean {
    return this.hasAnyChInsert && this.flatChHasPreEq[chNum1Based - 1] !== 0;
  }

  public hasActiveInsertionAt(pointId: string): boolean {
    return this.activeInsertChainsByPoint.has(pointId);
  }

  public hasActiveMasterInserts(): boolean {
    return (
      (this.outputConfig.printMasterInsertsToMixdown && this.flatMasterChain !== null) ||
      this.flatMachineBusLChain !== null ||
      this.flatMachineBusRChain !== null ||
      this.mainBusCompensator.getDelaySamples() > 0
    );
  }

  public processChannelPostEq(chIdx0To3: number, sample: number): number {
    let cur = sample;
    const first = this.flatChPostEqSlot1[chIdx0To3];
    if (first) {
      const allowIdle1 = this.chPostEqSlot1AllowIdle[chIdx0To3];
      const silentIn1 = cur >= -IDLE_SILENCE_EPS && cur <= IDLE_SILENCE_EPS;
      if (!silentIn1) {
        this.chPostEqSlot1WakeState[chIdx0To3] = 1;
        this.chPostEqSlot1SilentCount[chIdx0To3] = 0;
        if (first.processMono) {
          cur = applyStabilityGuard(first.processMono(cur));
        } else {
          first.processStereo(cur, cur, this.pairScratch);
          cur = applyStabilityGuard(0.5 * (this.pairScratch.left + this.pairScratch.right));
        }
      } else if (!(allowIdle1 && this.chPostEqSlot1WakeState[chIdx0To3] === 0)) {
        if (first.processMono) {
          cur = applyStabilityGuard(first.processMono(cur));
        } else {
          first.processStereo(cur, cur, this.pairScratch);
          cur = applyStabilityGuard(0.5 * (this.pairScratch.left + this.pairScratch.right));
        }
        if (allowIdle1) {
          if (cur >= -IDLE_SILENCE_EPS && cur <= IDLE_SILENCE_EPS) {
            const sc = this.chPostEqSlot1SilentCount[chIdx0To3] + 1;
            this.chPostEqSlot1SilentCount[chIdx0To3] = sc;
            if (sc >= this.chPostEqSlot1IdleGrace[chIdx0To3]) {
              this.chPostEqSlot1WakeState[chIdx0To3] = 0;
            }
          } else {
            this.chPostEqSlot1SilentCount[chIdx0To3] = 0;
          }
        }
      }
    }
    this.lastChPostFx1[chIdx0To3] = cur;
    const tail = this.flatChPostEqTail[chIdx0To3];
    if (tail) {
      const allowIdleT = this.chPostEqTailAllowIdle[chIdx0To3];
      const silentInT = cur >= -IDLE_SILENCE_EPS && cur <= IDLE_SILENCE_EPS;
      if (!silentInT) {
        this.chPostEqTailWakeState[chIdx0To3] = 1;
        this.chPostEqTailSilentCount[chIdx0To3] = 0;
        cur = this.runChainMono(tail, cur);
      } else if (!(allowIdleT && this.chPostEqTailWakeState[chIdx0To3] === 0)) {
        cur = this.runChainMono(tail, cur);
        if (allowIdleT) {
          if (cur >= -IDLE_SILENCE_EPS && cur <= IDLE_SILENCE_EPS) {
            const sc = this.chPostEqTailSilentCount[chIdx0To3] + 1;
            this.chPostEqTailSilentCount[chIdx0To3] = sc;
            if (sc >= this.chPostEqTailIdleGrace[chIdx0To3]) {
              this.chPostEqTailWakeState[chIdx0To3] = 0;
            }
          } else {
            this.chPostEqTailSilentCount[chIdx0To3] = 0;
          }
        }
      }
    }
    return cur;
  }

  public getChannelPostFx1Tap(chIdx0To3: number): number {
    return this.lastChPostFx1[chIdx0To3];
  }

  public processChannelPoint(chIdx0To3: number, loc0To6: number, sample: number): number {
    if (loc0To6 === 3) {
      return this.processChannelPostEq(chIdx0To3, sample);
    }
    const flatIdx = chIdx0To3 * 7 + loc0To6;
    const chain = this.flatChChains[flatIdx];
    if (!chain) return sample;

    const allowIdle = this.chAllowIdleGate[flatIdx];
    const silentIn = sample >= -IDLE_SILENCE_EPS && sample <= IDLE_SILENCE_EPS;
    if (!silentIn) {
      this.chWakeState[flatIdx] = 1;
      this.chSilentCount[flatIdx] = 0;
      return this.runChainMono(chain, sample);
    }
    if (allowIdle && this.chWakeState[flatIdx] === 0) {
      return sample;
    }
    const out = this.runChainMono(chain, sample);
    if (allowIdle) {
      if (out >= -IDLE_SILENCE_EPS && out <= IDLE_SILENCE_EPS) {
        const sc = this.chSilentCount[flatIdx] + 1;
        this.chSilentCount[flatIdx] = sc;
        if (sc >= this.chIdleGrace[flatIdx]) {
          this.chWakeState[flatIdx] = 0;
        }
      } else {
        this.chSilentCount[flatIdx] = 0;
      }
    }
    return out;
  }

  public processTapePlaybackInsert(chIdx0To3: number, sample: number): number {
    const chain = this.flatTapeChains[chIdx0To3];
    if (!chain) return sample;

    const allowIdle = this.tapeAllowIdleGate[chIdx0To3];
    const silentIn = sample >= -IDLE_SILENCE_EPS && sample <= IDLE_SILENCE_EPS;
    if (!silentIn) {
      this.tapeWakeState[chIdx0To3] = 1;
      this.tapeSilentCount[chIdx0To3] = 0;
      return this.runChainMono(chain, sample);
    }
    if (allowIdle && this.tapeWakeState[chIdx0To3] === 0) {
      return sample;
    }
    const out = this.runChainMono(chain, sample);
    if (allowIdle) {
      if (out >= -IDLE_SILENCE_EPS && out <= IDLE_SILENCE_EPS) {
        const sc = this.tapeSilentCount[chIdx0To3] + 1;
        this.tapeSilentCount[chIdx0To3] = sc;
        if (sc >= this.tapeIdleGrace[chIdx0To3]) {
          this.tapeWakeState[chIdx0To3] = 0;
        }
      } else {
        this.tapeSilentCount[chIdx0To3] = 0;
      }
    }
    return out;
  }

  public processMachineBusInsert(isRight: boolean, sample: number): number {
    const chain = isRight ? this.flatMachineBusRChain : this.flatMachineBusLChain;
    if (!chain) return sample;

    const gIdx = isRight ? GLOBAL_IDX_MACHINE_BUS_R : GLOBAL_IDX_MACHINE_BUS_L;
    const allowIdle = this.globalAllowIdleGate[gIdx];
    const silentIn = sample >= -IDLE_SILENCE_EPS && sample <= IDLE_SILENCE_EPS;
    if (!silentIn) {
      this.globalWakeState[gIdx] = 1;
      this.globalSilentCount[gIdx] = 0;
      return this.runChainMono(chain, sample);
    }
    if (allowIdle && this.globalWakeState[gIdx] === 0) {
      return sample;
    }
    const out = this.runChainMono(chain, sample);
    if (allowIdle) {
      if (out >= -IDLE_SILENCE_EPS && out <= IDLE_SILENCE_EPS) {
        const sc = this.globalSilentCount[gIdx] + 1;
        this.globalSilentCount[gIdx] = sc;
        if (sc >= this.globalIdleGrace[gIdx]) {
          this.globalWakeState[gIdx] = 0;
        }
      } else {
        this.globalSilentCount[gIdx] = 0;
      }
    }
    return out;
  }

  public processMonitorMachineBusInsert(isRight: boolean, sample: number): number {
    if (this.monMasterMirrorDirty) {
      this.syncMonitorMasterMirrorIfNeeded(false);
    }
    const chain = isRight ? this.flatMonMachineBusRChain : this.flatMonMachineBusLChain;
    if (!chain) return sample;

    const allowIdle = isRight ? this.monBusRAllowIdleGate : this.monBusLAllowIdleGate;
    const wakeState = isRight ? this.monBusRWakeState : this.monBusLWakeState;
    const silentIn = sample >= -IDLE_SILENCE_EPS && sample <= IDLE_SILENCE_EPS;
    if (!silentIn) {
      if (isRight) {
        this.monBusRWakeState = 1;
        this.monBusRSilentCount = 0;
      } else {
        this.monBusLWakeState = 1;
        this.monBusLSilentCount = 0;
      }
      return this.runChainMono(chain, sample);
    }
    if (allowIdle && wakeState === 0) {
      return sample;
    }
    const out = this.runChainMono(chain, sample);
    if (allowIdle) {
      if (out >= -IDLE_SILENCE_EPS && out <= IDLE_SILENCE_EPS) {
        if (isRight) {
          const sc = this.monBusRSilentCount + 1;
          this.monBusRSilentCount = sc;
          if (sc >= this.monBusRIdleGrace) this.monBusRWakeState = 0;
        } else {
          const sc = this.monBusLSilentCount + 1;
          this.monBusLSilentCount = sc;
          if (sc >= this.monBusLIdleGrace) this.monBusLWakeState = 0;
        }
      } else {
        if (isRight) this.monBusRSilentCount = 0;
        else this.monBusLSilentCount = 0;
      }
    }
    return out;
  }

  public processLegacyMachineBusInsert(isRight: boolean, sample: number): number {
    const chain = isRight ? this.flatMachineBus2Chain : this.flatMachineBus1Chain;
    if (!chain) return sample;

    const gIdx = isRight ? GLOBAL_IDX_MACHINE_BUS_2 : GLOBAL_IDX_MACHINE_BUS_1;
    const allowIdle = this.globalAllowIdleGate[gIdx];
    const silentIn = sample >= -IDLE_SILENCE_EPS && sample <= IDLE_SILENCE_EPS;
    if (!silentIn) {
      this.globalWakeState[gIdx] = 1;
      this.globalSilentCount[gIdx] = 0;
      return this.runChainMono(chain, sample);
    }
    if (allowIdle && this.globalWakeState[gIdx] === 0) {
      return sample;
    }
    const out = this.runChainMono(chain, sample);
    if (allowIdle) {
      if (out >= -IDLE_SILENCE_EPS && out <= IDLE_SILENCE_EPS) {
        const sc = this.globalSilentCount[gIdx] + 1;
        this.globalSilentCount[gIdx] = sc;
        if (sc >= this.globalIdleGrace[gIdx]) {
          this.globalWakeState[gIdx] = 0;
        }
      } else {
        this.globalSilentCount[gIdx] = 0;
      }
    }
    return out;
  }

  public processMachineAuxInsert(inL: number, inR: number, out: StereoSamplePair): void {
    const chain = this.flatMachineAuxChain;
    if (!chain) {
      out.left = inL;
      out.right = inR;
      return;
    }
    const gIdx = GLOBAL_IDX_MACHINE_AUX;
    const allowIdle = this.globalAllowIdleGate[gIdx];
    const silentIn =
      inL >= -IDLE_SILENCE_EPS &&
      inL <= IDLE_SILENCE_EPS &&
      inR >= -IDLE_SILENCE_EPS &&
      inR <= IDLE_SILENCE_EPS;
    if (!silentIn) {
      this.globalWakeState[gIdx] = 1;
      this.globalSilentCount[gIdx] = 0;
      this.runChainStereo(chain, inL, inR, out);
      return;
    }
    if (allowIdle && this.globalWakeState[gIdx] === 0) {
      out.left = inL;
      out.right = inR;
      return;
    }
    this.runChainStereo(chain, inL, inR, out);
    if (allowIdle) {
      if (
        out.left >= -IDLE_SILENCE_EPS &&
        out.left <= IDLE_SILENCE_EPS &&
        out.right >= -IDLE_SILENCE_EPS &&
        out.right <= IDLE_SILENCE_EPS
      ) {
        const sc = this.globalSilentCount[gIdx] + 1;
        this.globalSilentCount[gIdx] = sc;
        if (sc >= this.globalIdleGrace[gIdx]) {
          this.globalWakeState[gIdx] = 0;
        }
      } else {
        this.globalSilentCount[gIdx] = 0;
      }
    }
  }

  public processInsertionPointSample(
    pointId: string,
    inL: number,
    inR: number,
    out: StereoSamplePair
  ): void {
    const st = this.activePointStateByPoint.get(pointId);
    if (!st) {
      out.left = inL;
      out.right = inR;
      return;
    }
    const silentIn =
      inL >= -IDLE_SILENCE_EPS &&
      inL <= IDLE_SILENCE_EPS &&
      inR >= -IDLE_SILENCE_EPS &&
      inR <= IDLE_SILENCE_EPS;
    if (!silentIn) {
      st.wakeState = 1;
      st.silentCount = 0;
      this.runChainStereo(st.chain, inL, inR, out);
      return;
    }
    if (st.allowIdle && st.wakeState === 0) {
      out.left = inL;
      out.right = inR;
      return;
    }
    this.runChainStereo(st.chain, inL, inR, out);
    if (st.allowIdle) {
      if (
        out.left >= -IDLE_SILENCE_EPS &&
        out.left <= IDLE_SILENCE_EPS &&
        out.right >= -IDLE_SILENCE_EPS &&
        out.right <= IDLE_SILENCE_EPS
      ) {
        const sc = st.silentCount + 1;
        st.silentCount = sc;
        if (sc >= st.idleGrace) {
          st.wakeState = 0;
        }
      } else {
        st.silentCount = 0;
      }
    }
  }

  public processMonoInsertionPoint(pointId: string, sample: number): number {
    const st = this.activePointStateByPoint.get(pointId);
    if (!st) return sample;
    const silentIn = sample >= -IDLE_SILENCE_EPS && sample <= IDLE_SILENCE_EPS;
    if (!silentIn) {
      st.wakeState = 1;
      st.silentCount = 0;
      return this.runChainMono(st.chain, sample);
    }
    if (st.allowIdle && st.wakeState === 0) {
      return sample;
    }
    const out = this.runChainMono(st.chain, sample);
    if (st.allowIdle) {
      if (out >= -IDLE_SILENCE_EPS && out <= IDLE_SILENCE_EPS) {
        const sc = st.silentCount + 1;
        st.silentCount = sc;
        if (sc >= st.idleGrace) {
          st.wakeState = 0;
        }
      } else {
        st.silentCount = 0;
      }
    }
    return out;
  }

  private emitCompiledSends(
    conns: readonly CompiledSendConn[],
    postFaderPostInsertL: number,
    postFaderPostInsertR: number,
    sourceFormat: SignalChannelFormat,
    preFaderPostInsert: number,
    preFaderPreInsert: number,
    postFaderPreInsert: number,
    postFx1PreFader: number,
    postFx1PostFader: number
  ): void {
    for (let i = 0; i < conns.length; i++) {
      const c = conns[i];
      const targetGain = c.targetGain;
      let nextGain = this.connGainSmoothArr[c.smoothIdx];
      if (nextGain !== targetGain) {
        const diff = targetGain - nextGain;
        if (Math.abs(diff) < 1e-13) {
          nextGain = targetGain;
        } else {
          nextGain += diff * this.rampAlpha;
        }
        this.connGainSmoothArr[c.smoothIdx] = nextGain;
      }

      if (nextGain <= 1e-6) continue;

      let srcL = postFaderPostInsertL;
      let srcR = postFaderPostInsertR;
      if (c.isPreFader && c.tapKind === 0) {
        srcL = preFaderPreInsert;
        srcR = preFaderPreInsert;
      } else if (c.isPreFader && c.tapKind === 1) {
        srcL = postFx1PreFader;
        srcR = postFx1PreFader;
      } else if (c.isPreFader) {
        srcL = preFaderPostInsert;
        srcR = preFaderPostInsert;
      } else if (c.tapKind === 0) {
        srcL = postFaderPreInsert;
        srcR = postFaderPreInsert;
      } else if (c.tapKind === 1) {
        srcL = postFx1PostFader;
        srcR = postFx1PostFader;
      }

      applyCachedConversion(
        srcL * nextGain,
        srcR * nextGain,
        sourceFormat,
        c.dstFormat,
        c.convMode,
        c.panGtEps,
        c.panCos,
        c.panSin,
        c.panStereoCos,
        c.panStereoSin,
        this.convScratch
      );

      this.routeSignalToCompiledDest(
        c.destBusIdx,
        c.conn.destinationNodeId,
        this.convScratch.left,
        this.convScratch.right
      );
    }
  }

  public emitIndexedSourceSignal(
    sourceIndex: number,
    postFaderPostInsertL: number,
    postFaderPostInsertR: number,
    sourceFormat: SignalChannelFormat,
    preFaderPostInsert = postFaderPostInsertL,
    preFaderPreInsert = preFaderPostInsert,
    postFaderPreInsert = postFaderPostInsertL,
    postFx1PreFader = preFaderPostInsert,
    postFx1PostFader = postFaderPostInsertL
  ): void {
    const conns = this.flatSourceSends[sourceIndex];
    if (!conns) return;
    this.emitCompiledSends(
      conns,
      postFaderPostInsertL,
      postFaderPostInsertR,
      sourceFormat,
      preFaderPostInsert,
      preFaderPreInsert,
      postFaderPreInsert,
      postFx1PreFader,
      postFx1PostFader
    );
  }

  /**
   * Emits SEND or BUS signals from a source node with click-free gain smoothing
   * and support for pre-fader / post-fader & pre-insert / post-fx1 / post-fx2 channel taps.
   */
  public emitSourceSignalSample(
    sourceNodeId: string,
    postFaderPostInsertL: number,
    postFaderPostInsertR: number,
    sourceFormat: SignalChannelFormat,
    preFaderPostInsert = postFaderPostInsertL,
    preFaderPreInsert = preFaderPostInsert,
    postFaderPreInsert = postFaderPostInsertL,
    postFx1PreFader = preFaderPostInsert,
    postFx1PostFader = postFaderPostInsertL
  ): void {
    const conns = this.sendConnsBySource.get(sourceNodeId);
    if (!conns) return;
    this.emitCompiledSends(
      conns,
      postFaderPostInsertL,
      postFaderPostInsertR,
      sourceFormat,
      preFaderPostInsert,
      preFaderPreInsert,
      postFaderPreInsert,
      postFx1PreFader,
      postFx1PostFader
    );
  }

  private routeSignalToCompiledDest(
    destBusIdx: number,
    _destId: string,
    sL: number,
    sR: number
  ): void {
    const safeL = applyStabilityGuard(sL);
    const safeR = applyStabilityGuard(sR);

    if (destBusIdx === -1) {
      this.masterExtraL = applyStabilityGuard(this.masterExtraL + safeL);
      this.masterExtraR = applyStabilityGuard(this.masterExtraR + safeR);
      return;
    }

    if (destBusIdx >= 0) {
      this.busAccumL[destBusIdx] = applyStabilityGuard(this.busAccumL[destBusIdx] + safeL);
      this.busAccumR[destBusIdx] = applyStabilityGuard(this.busAccumR[destBusIdx] + safeR);
    }
  }

  private routeSignalToDestination(destId: string, sL: number, sR: number): void {
    const safeL = applyStabilityGuard(sL);
    const safeR = applyStabilityGuard(sR);

    if (destId === 'master-bus') {
      this.masterExtraL = applyStabilityGuard(this.masterExtraL + safeL);
      this.masterExtraR = applyStabilityGuard(this.masterExtraR + safeR);
      return;
    }

    const busIdx = this.busIndexById.get(destId);
    if (busIdx !== undefined) {
      this.busAccumL[busIdx] = applyStabilityGuard(this.busAccumL[busIdx] + safeL);
      this.busAccumR[busIdx] = applyStabilityGuard(this.busAccumR[busIdx] + safeR);
    }
  }

  public compensateMainBusPair(inL: number, inR: number, out: StereoSamplePair): void {
    this.mainBusCompensator.process(inL, inR, out);
  }

  public compensateMonitorMainBusPair(inL: number, inR: number, out: StereoSamplePair): void {
    if (this.monMasterMirrorDirty) {
      this.syncMonitorMasterMirrorIfNeeded(false);
    }
    this.monMasterMainBusCompensator.process(inL, inR, out);
  }

  public processUniversalBusesAndReturnsSample(): {
    auxReturnL: number;
    auxReturnR: number;
    subgroupMasterL: number;
    subgroupMasterR: number;
  } {
    if (this.evalPlanDirty) {
      this.refreshBlockRoutingMetadata();
    }
    this.masterRetAccumL = 0;
    this.masterRetAccumR = 0;

    const evalCount = this.activeEvalCount;
    const steps = this.activeEvalSteps;
    for (let k = 0; k < evalCount; k++) {
      const step = steps[k];
      if (step.kind === 'bus') {
        this.processSingleBus(step.idx, this.config.buses[step.idx]);
      } else {
        this.processSingleReturn(step.idx, this.config.returns[step.idx]);
      }
    }

    const out = this.univBusOutScratch;
    out.auxReturnL = this.masterRetAccumL;
    out.auxReturnR = this.masterRetAccumR;
    out.subgroupMasterL = this.masterExtraL;
    out.subgroupMasterR = this.masterExtraR;
    return out;
  }

  private processSingleBus(idx: number, bus: UniversalBusConfig): void {
    const targetGain = this.busTargetGains[idx];
    let nextGain = this.busGainSmoothArr[idx];
    if (nextGain !== targetGain) {
      const diff = targetGain - nextGain;
      if (Math.abs(diff) < 1e-13) {
        nextGain = targetGain;
      } else {
        nextGain += diff * this.rampAlpha;
      }
      this.busGainSmoothArr[idx] = nextGain;
    }

    if (nextGain <= 1e-6 || this.busSuppressBypassedFx[idx] !== 0) {
      this.busOutL[idx] = 0;
      this.busOutR[idx] = 0;
      return;
    }

    let sigL = this.busAccumL[idx];
    let sigR = this.busAccumR[idx];
    const inputSilent =
      sigL >= -IDLE_SILENCE_EPS &&
      sigL <= IDLE_SILENCE_EPS &&
      sigR >= -IDLE_SILENCE_EPS &&
      sigR <= IDLE_SILENCE_EPS;

    if (!inputSilent) {
      this.busWakeState[idx] = 1;
      this.busSilentCount[idx] = 0;
    } else if (this.busAllowIdleGate[idx] && this.busWakeState[idx] === 0) {
      this.busOutL[idx] = 0;
      this.busOutR[idx] = 0;
      return;
    }

    if (bus.channelFormat === 'mono') {
      const mono = 0.5 * (sigL + sigR);
      sigL = mono;
      sigR = mono;
    }

    const chain = this.busActiveChains[idx];
    if (chain) {
      this.runChainStereo(chain, sigL, sigR, this.pairScratch);
      sigL = this.pairScratch.left;
      sigR = this.pairScratch.right;
    }

    applyCachedConversion(
      sigL * nextGain,
      sigR * nextGain,
      bus.channelFormat,
      bus.channelFormat,
      'auto',
      this.busPanGtEps[idx] !== 0,
      this.busPanCos[idx],
      this.busPanSin[idx],
      this.busPanStereoCos[idx],
      this.busPanStereoSin[idx],
      this.convScratch
    );

    const comp = this.busComps[idx];
    let outL = this.convScratch.left;
    let outR = this.convScratch.right;
    if (comp) {
      comp.process(outL, outR, this.pdcScratch);
      outL = this.pdcScratch.left;
      outR = this.pdcScratch.right;
    }
    this.busOutL[idx] = outL;
    this.busOutR[idx] = outR;

    if (inputSilent && this.busAllowIdleGate[idx]) {
      if (Math.abs(outL) < 1e-12 && Math.abs(outR) < 1e-12) {
        const sc = this.busSilentCount[idx] + 1;
        this.busSilentCount[idx] = sc;
        if (sc >= this.busIdleGrace[idx]) {
          this.busWakeState[idx] = 0;
          this.evalPlanDirty = true;
        }
      } else {
        this.busSilentCount[idx] = 0;
      }
    }

    if (
      bus.assignToRecordTrack !== null &&
      bus.assignToRecordTrack >= 1 &&
      bus.assignToRecordTrack < this.trackBusRecAccum.length
    ) {
      this.trackBusRecAccum[bus.assignToRecordTrack] = applyStabilityGuard(
        this.trackBusRecAccum[bus.assignToRecordTrack] + 0.5 * (outL + outR)
      );
    }

    if (bus.category === 'auxiliary' || bus.category === 'subgroup') {
      const conns = this.busOutSends[idx];
      if (conns !== null) {
        for (let c = 0; c < conns.length; c++) {
          const cc = conns[c];
          const tGain = cc.targetGain;
          let nGain = this.connGainSmoothArr[cc.smoothIdx];
          if (nGain !== tGain) {
            const d = tGain - nGain;
            nGain = Math.abs(d) < 1e-13 ? tGain : nGain + d * this.rampAlpha;
            this.connGainSmoothArr[cc.smoothIdx] = nGain;
          }
          if (nGain <= 1e-6) continue;

          applyCachedConversion(
            outL * nGain,
            outR * nGain,
            bus.channelFormat,
            cc.dstFormat,
            cc.convMode,
            cc.panGtEps,
            cc.panCos,
            cc.panSin,
            cc.panStereoCos,
            cc.panStereoSin,
            this.pairScratch
          );
          this.routeSignalToCompiledDest(
            cc.destBusIdx,
            cc.conn.destinationNodeId,
            this.pairScratch.left,
            this.pairScratch.right
          );
        }
      }
      const targetBusIdx = this.busTargetBusIdx[idx];
      if (this.busHasExplicitBusConn[idx] === 0 && targetBusIdx !== -2) {
        this.routeSignalToCompiledDest(targetBusIdx, '', outL, outR);
      }
    }
  }

  private processSingleReturn(idx: number, ret: UniversalReturnChannelConfig): void {
    const targetVol = this.returnTargetGains[idx];
    let nextVol = this.returnGainSmoothArr[idx];
    if (nextVol !== targetVol) {
      const diff = targetVol - nextVol;
      if (Math.abs(diff) < 1e-13) {
        nextVol = targetVol;
      } else {
        nextVol += diff * this.rampAlpha;
      }
      this.returnGainSmoothArr[idx] = nextVol;
    }

    if (nextVol <= 1e-6) {
      this.returnOutL[idx] = 0;
      this.returnOutR[idx] = 0;
      return;
    }

    const busIdx = this.returnSrcBusIdx[idx];
    if (busIdx < 0) {
      this.returnOutL[idx] = 0;
      this.returnOutR[idx] = 0;
      return;
    }

    let sL = this.busOutL[busIdx];
    let sR = this.busOutR[busIdx];
    const inputSilent =
      sL >= -IDLE_SILENCE_EPS &&
      sL <= IDLE_SILENCE_EPS &&
      sR >= -IDLE_SILENCE_EPS &&
      sR <= IDLE_SILENCE_EPS;

    if (!inputSilent) {
      this.returnWakeState[idx] = 1;
      this.returnSilentCount[idx] = 0;
    } else if (this.returnAllowIdleGate[idx] && this.returnWakeState[idx] === 0) {
      this.returnOutL[idx] = 0;
      this.returnOutR[idx] = 0;
      return;
    }

    const retChain = this.returnActiveChains[idx];
    if (retChain) {
      this.runChainStereo(retChain, sL, sR, this.pairScratch);
      sL = this.pairScratch.left;
      sR = this.pairScratch.right;
    }

    applyCachedConversion(
      sL * nextVol,
      sR * nextVol,
      ret.channelFormat,
      'stereo',
      'auto',
      this.returnPanGtEps[idx] !== 0,
      this.returnPanCos[idx],
      this.returnPanSin[idx],
      this.returnPanStereoCos[idx],
      this.returnPanStereoSin[idx],
      this.convScratch
    );

    const comp = this.returnComps[idx];
    let outL = this.convScratch.left;
    let outR = this.convScratch.right;
    if (comp) {
      comp.process(outL, outR, this.pdcScratch);
      outL = this.pdcScratch.left;
      outR = this.pdcScratch.right;
    }
    this.returnOutL[idx] = outL;
    this.returnOutR[idx] = outR;

    if (inputSilent && this.returnAllowIdleGate[idx]) {
      if (Math.abs(outL) < 1e-12 && Math.abs(outR) < 1e-12) {
        const sc = this.returnSilentCount[idx] + 1;
        this.returnSilentCount[idx] = sc;
        if (sc >= this.returnIdleGrace[idx]) {
          this.returnWakeState[idx] = 0;
          this.evalPlanDirty = true;
        }
      } else {
        this.returnSilentCount[idx] = 0;
      }
    }

    const retOutConns = this.returnOutSends[idx];
    if (retOutConns !== null) {
      this.emitCompiledSends(
        retOutConns,
        outL,
        outR,
        'stereo',
        outL,
        outL,
        outL,
        outL,
        outL
      );
    }

    const destBusIdx = this.returnDestBusIdx[idx];
    if (destBusIdx !== -1) {
      if (destBusIdx >= 0) {
        this.routeSignalToCompiledDest(destBusIdx, '', outL, outR);
      }
      return;
    }

    this.masterRetAccumL += outL;
    this.masterRetAccumR += outR;
  }

  public isTrackFedByRecordBus(trackNumber: number): boolean {
    if (trackNumber < 1 || trackNumber >= this.trackBusRecArmed.length) return false;
    return this.trackBusRecArmed[trackNumber];
  }

  public getTrackRecordBusContribution(trackNumber: number): number {
    if (trackNumber < 1 || trackNumber >= this.trackBusRecAccum.length) return 0;
    return this.trackBusRecAccum[trackNumber];
  }

  public getOutputGain(outputNodeId: 'output-line' | 'output-offline-render'): {
    enabled: boolean;
    gain: number;
  } {
    return outputNodeId === 'output-offline-render'
      ? this.cachedOutputOfflineGain
      : this.cachedOutputLineGain;
  }

  public getLineOutputScale(): number {
    return this.cachedLineOutputScale;
  }

  public processMasterChainSample(inL: number, inR: number, out: StereoSamplePair): void {
    const absInL = Math.abs(inL);
    const absInR = Math.abs(inR);
    this.masterInRmsL += (absInL - this.masterInRmsL) * (absInL > this.masterInRmsL ? this.rmsAttackCoeff : this.rmsReleaseCoeff);
    this.masterInRmsR += (absInR - this.masterInRmsR) * (absInR > this.masterInRmsR ? this.rmsAttackCoeff : this.rmsReleaseCoeff);
    if (absInL === 0 && this.masterInRmsL < 1e-14) this.masterInRmsL = 0;
    if (absInR === 0 && this.masterInRmsR < 1e-14) this.masterInRmsR = 0;

    const chain = this.outputConfig.printMasterInsertsToMixdown
      ? this.flatMasterChain
      : null;
    if (!chain) {
      out.left = inL;
      out.right = inR;
    } else {
      const gIdx = GLOBAL_IDX_MASTER;
      const allowIdle = this.globalAllowIdleGate[gIdx];
      const silentIn =
        inL >= -IDLE_SILENCE_EPS &&
        inL <= IDLE_SILENCE_EPS &&
        inR >= -IDLE_SILENCE_EPS &&
        inR <= IDLE_SILENCE_EPS;
      if (!silentIn) {
        this.globalWakeState[gIdx] = 1;
        this.globalSilentCount[gIdx] = 0;
        this.runChainStereo(chain, inL, inR, out);
      } else if (allowIdle && this.globalWakeState[gIdx] === 0) {
        out.left = inL;
        out.right = inR;
      } else {
        this.runChainStereo(chain, inL, inR, out);
        if (allowIdle) {
          if (
            out.left >= -IDLE_SILENCE_EPS &&
            out.left <= IDLE_SILENCE_EPS &&
            out.right >= -IDLE_SILENCE_EPS &&
            out.right <= IDLE_SILENCE_EPS
          ) {
            const sc = this.globalSilentCount[gIdx] + 1;
            this.globalSilentCount[gIdx] = sc;
            if (sc >= this.globalIdleGrace[gIdx]) {
              this.globalWakeState[gIdx] = 0;
            }
          } else {
            this.globalSilentCount[gIdx] = 0;
          }
        }
      }
    }

    const absOutL = Math.abs(out.left);
    const absOutR = Math.abs(out.right);
    this.masterOutRmsL +=
      (absOutL - this.masterOutRmsL) * (absOutL > this.masterOutRmsL ? this.rmsAttackCoeff : this.rmsReleaseCoeff);
    this.masterOutRmsR +=
      (absOutR - this.masterOutRmsR) * (absOutR > this.masterOutRmsR ? this.rmsAttackCoeff : this.rmsReleaseCoeff);
    if (absOutL === 0 && this.masterOutRmsL < 1e-14) this.masterOutRmsL = 0;
    if (absOutR === 0 && this.masterOutRmsR < 1e-14) this.masterOutRmsR = 0;
  }

  public processMasterChainBlock(
    bufL: Float32Array | Float64Array,
    bufR: Float32Array | Float64Array,
    count: number,
    offset = 0
  ): void {
    if (count <= 0) return;
    const end = offset + count;

    let inRmsL = this.masterInRmsL;
    let inRmsR = this.masterInRmsR;
    let allInSilent = true;
    for (let i = offset; i < end; i++) {
      const sL = bufL[i];
      const sR = bufR[i];
      if (
        allInSilent &&
        (sL < -IDLE_SILENCE_EPS || sL > IDLE_SILENCE_EPS || sR < -IDLE_SILENCE_EPS || sR > IDLE_SILENCE_EPS)
      ) {
        allInSilent = false;
      }
      const aL = sL < 0 ? -sL : sL;
      const aR = sR < 0 ? -sR : sR;
      inRmsL += (aL - inRmsL) * (aL > inRmsL ? this.rmsAttackCoeff : this.rmsReleaseCoeff);
      inRmsR += (aR - inRmsR) * (aR > inRmsR ? this.rmsAttackCoeff : this.rmsReleaseCoeff);
      if (aL === 0 && inRmsL < 1e-14) inRmsL = 0;
      if (aR === 0 && inRmsR < 1e-14) inRmsR = 0;
    }
    this.masterInRmsL = inRmsL;
    this.masterInRmsR = inRmsR;

    const chain = this.outputConfig.printMasterInsertsToMixdown
      ? this.flatMasterChain
      : null;
    if (chain && chain.length > 0) {
      const gIdx = GLOBAL_IDX_MASTER;
      const allowIdle = this.globalAllowIdleGate[gIdx];
      if (!allInSilent) {
        this.globalWakeState[gIdx] = 1;
        this.globalSilentCount[gIdx] = 0;
        this.runChainStereoBlock(chain, bufL, bufR, count, offset);
      } else if (!(allowIdle && this.globalWakeState[gIdx] === 0)) {
        this.runChainStereoBlock(chain, bufL, bufR, count, offset);
        if (allowIdle) {
          let allOutSilent = true;
          for (let i = offset; i < end; i++) {
            const oL = bufL[i];
            const oR = bufR[i];
            if (oL < -IDLE_SILENCE_EPS || oL > IDLE_SILENCE_EPS || oR < -IDLE_SILENCE_EPS || oR > IDLE_SILENCE_EPS) {
              allOutSilent = false;
              break;
            }
          }
          if (allOutSilent) {
            const sc = this.globalSilentCount[gIdx] + count;
            this.globalSilentCount[gIdx] = sc;
            if (sc >= this.globalIdleGrace[gIdx]) {
              this.globalWakeState[gIdx] = 0;
            }
          } else {
            this.globalSilentCount[gIdx] = 0;
          }
        }
      }
    }

    let outRmsL = this.masterOutRmsL;
    let outRmsR = this.masterOutRmsR;
    for (let i = offset; i < end; i++) {
      const sL = bufL[i];
      const sR = bufR[i];
      const aL = sL < 0 ? -sL : sL;
      const aR = sR < 0 ? -sR : sR;
      outRmsL += (aL - outRmsL) * (aL > outRmsL ? this.rmsAttackCoeff : this.rmsReleaseCoeff);
      outRmsR += (aR - outRmsR) * (aR > outRmsR ? this.rmsAttackCoeff : this.rmsReleaseCoeff);
      if (aL === 0 && outRmsL < 1e-14) outRmsL = 0;
      if (aR === 0 && outRmsR < 1e-14) outRmsR = 0;
    }
    this.masterOutRmsL = outRmsL;
    this.masterOutRmsR = outRmsR;
  }

  public processMonitorMasterChainBlock(
    bufL: Float32Array | Float64Array,
    bufR: Float32Array | Float64Array,
    count: number,
    offset = 0
  ): void {
    if (count <= 0) return;
    if (this.monMasterMirrorDirty) {
      this.syncMonitorMasterMirrorIfNeeded(false);
    }
    const chain = this.outputConfig.printMasterInsertsToMixdown
      ? this.flatMonMasterChain
      : null;
    if (!chain || chain.length === 0) return;

    const end = offset + count;
    let allInSilent = true;
    for (let i = offset; i < end; i++) {
      const sL = bufL[i];
      const sR = bufR[i];
      if (sL < -IDLE_SILENCE_EPS || sL > IDLE_SILENCE_EPS || sR < -IDLE_SILENCE_EPS || sR > IDLE_SILENCE_EPS) {
        allInSilent = false;
        break;
      }
    }

    const allowIdle = this.monMasterAllowIdleGate;
    if (!allInSilent) {
      this.monMasterWakeState = 1;
      this.monMasterSilentCount = 0;
      this.runChainStereoBlock(chain, bufL, bufR, count, offset);
    } else if (!(allowIdle && this.monMasterWakeState === 0)) {
      this.runChainStereoBlock(chain, bufL, bufR, count, offset);
      if (allowIdle) {
        let allOutSilent = true;
        for (let i = offset; i < end; i++) {
          const oL = bufL[i];
          const oR = bufR[i];
          if (oL < -IDLE_SILENCE_EPS || oL > IDLE_SILENCE_EPS || oR < -IDLE_SILENCE_EPS || oR > IDLE_SILENCE_EPS) {
            allOutSilent = false;
            break;
          }
        }
        if (allOutSilent) {
          const sc = this.monMasterSilentCount + count;
          this.monMasterSilentCount = sc;
          if (sc >= this.monMasterIdleGrace) {
            this.monMasterWakeState = 0;
          }
        } else {
          this.monMasterSilentCount = 0;
        }
      }
    }
  }

  public hasPendingActivity(): boolean {
    if (
      this.masterInRmsL > 0 ||
      this.masterInRmsR > 0 ||
      this.masterOutRmsL > 0 ||
      this.masterOutRmsR > 0 ||
      this.masterExtraL !== 0 ||
      this.masterExtraR !== 0 ||
      this.masterRetAccumL !== 0 ||
      this.masterRetAccumR !== 0 ||
      !this.mainBusCompensator.isSettled()
    ) {
      return true;
    }

    const busCount = this.config.buses.length;
    for (let i = 0; i < busCount; i++) {
      if (this.busGainSmoothArr[i] !== this.busTargetGains[i]) return true;
      const comp = this.busComps[i];
      if (comp && !comp.isSettled()) return true;
      if (this.busActiveChains[i] && (!this.busAllowIdleGate[i] || this.busWakeState[i] !== 0)) {
        return true;
      }
    }

    const retCount = this.config.returns.length;
    for (let i = 0; i < retCount; i++) {
      if (this.returnGainSmoothArr[i] !== this.returnTargetGains[i]) return true;
      const comp = this.returnComps[i];
      if (comp && !comp.isSettled()) return true;
      if (this.returnActiveChains[i] && (!this.returnAllowIdleGate[i] || this.returnWakeState[i] !== 0)) {
        return true;
      }
    }

    for (let i = 0; i < this.compiledConnList.length; i++) {
      const cc = this.compiledConnList[i];
      if (this.connGainSmoothArr[cc.smoothIdx] !== cc.targetGain) {
        return true;
      }
    }

    if (this.hasAnyChInsert) {
      for (let i = 0; i < MAX_ROUTING_CHANNELS * 7; i++) {
        if (this.flatChChains[i] && (!this.chAllowIdleGate[i] || this.chWakeState[i] !== 0)) {
          return true;
        }
      }
      for (let c = 0; c < MAX_ROUTING_CHANNELS; c++) {
        if (
          this.flatChPostEqSlot1[c] &&
          (!this.chPostEqSlot1AllowIdle[c] || this.chPostEqSlot1WakeState[c] !== 0)
        ) {
          return true;
        }
        if (
          this.flatChPostEqTail[c] &&
          (!this.chPostEqTailAllowIdle[c] || this.chPostEqTailWakeState[c] !== 0)
        ) {
          return true;
        }
      }
    }

    for (let t = 0; t < MAX_ROUTING_TRACKS; t++) {
      if (this.flatTapeChains[t] && (!this.tapeAllowIdleGate[t] || this.tapeWakeState[t] !== 0)) {
        return true;
      }
    }

    if (this.flatMachineBusLChain && (!this.globalAllowIdleGate[0] || this.globalWakeState[0] !== 0)) {
      return true;
    }
    if (this.flatMachineBusRChain && (!this.globalAllowIdleGate[1] || this.globalWakeState[1] !== 0)) {
      return true;
    }
    if (this.flatMachineAuxChain && (!this.globalAllowIdleGate[2] || this.globalWakeState[2] !== 0)) {
      return true;
    }
    if (
      this.outputConfig.printMasterInsertsToMixdown &&
      this.flatMasterChain &&
      (!this.globalAllowIdleGate[3] || this.globalWakeState[3] !== 0)
    ) {
      return true;
    }
    if (this.flatMachineBus1Chain && (!this.globalAllowIdleGate[4] || this.globalWakeState[4] !== 0)) {
      return true;
    }
    if (this.flatMachineBus2Chain && (!this.globalAllowIdleGate[5] || this.globalWakeState[5] !== 0)) {
      return true;
    }

    for (let i = 0; i < this.activePointStateList.length; i++) {
      const st = this.activePointStateList[i];
      if (!st.allowIdle || st.wakeState !== 0) {
        return true;
      }
    }

    return false;
  }

  public getMasterInputLevelL(): number {
    return this.masterInRmsL;
  }

  public getMasterInputLevelR(): number {
    return this.masterInRmsR;
  }

  public getMasterTelemetryLevels(): {
    inputL: number;
    inputR: number;
    outputL: number;
    outputR: number;
  } {
    return {
      inputL: this.masterInRmsL,
      inputR: this.masterInRmsR,
      outputL: this.masterOutRmsL,
      outputR: this.masterOutRmsR,
    };
  }

  public getPointLatencySamples(pointId: string): number {
    if (!this.isPointExecutedInSignalPath(pointId)) {
      return 0;
    }
    if (
      !this.outputConfig.printMasterInsertsToMixdown &&
      (pointId === 'master:master-bus' ||
        pointId === 'master-l:master-insert' ||
        pointId === 'master-r:master-insert')
    ) {
      return 0;
    }
    return this.chainLatencyByPoint.get(pointId) ?? 0;
  }

  public getChannelInsertLatencySamples(
    channelNumber: number,
    upTo: 'post-preamp' | 'post-eq' | 'pre-fader' | 'all' = 'all'
  ): number {
    if (channelNumber < 1 || channelNumber > this.profile.channelCount) return 0;
    let lat =
      (this.chainLatencyByPoint.get(`ch-${channelNumber}:pre-preamp`) ?? 0) +
      (this.chainLatencyByPoint.get(`ch-${channelNumber}:post-preamp`) ?? 0);
    if (upTo === 'post-preamp') return lat;
    lat +=
      (this.chainLatencyByPoint.get(`ch-${channelNumber}:pre-eq`) ?? 0) +
      (this.chainLatencyByPoint.get(`ch-${channelNumber}:post-eq`) ?? 0);
    if (upTo === 'post-eq') return lat;
    lat += this.chainLatencyByPoint.get(`ch-${channelNumber}:pre-fader`) ?? 0;
    if (upTo === 'pre-fader') return lat;
    return lat + (this.chainLatencyByPoint.get(`ch-${channelNumber}:post-fader`) ?? 0);
  }

  public getChannelPreFaderSendLatencySamples(channelNumber: number): number {
    return this.getChannelSendToMasterLatencySamples(channelNumber, false);
  }

  public getChannelSendToMasterLatencySamples(
    channelNumber: number,
    includePostFader = false
  ): number {
    if (channelNumber < 1 || channelNumber > this.profile.channelCount) return 0;
    const conns = this.flatSourceSends[SOURCE_IDX_CH_BASE + (channelNumber - 1)];
    if (!conns || conns.length === 0) return 0;

    let maxLat = 0;
    for (let i = 0; i < conns.length; i++) {
      const cc = conns[i];
      if (!includePostFader && !cc.isPreFader) continue;
      if (cc.targetGain <= 1e-6 && this.connGainSmoothArr[cc.smoothIdx] <= 1e-6) continue;
      const reachesMaster =
        cc.destBusIdx === -1 || (cc.destBusIdx >= 0 && this.doesBusReachMaster(cc.destBusIdx, 0));
      if (!reachesMaster) continue;

      let tapLat = 0;
      if (cc.tapKind === 0) {
        tapLat = this.chainLatencyByPoint.get(`ch-${channelNumber}:pre-preamp`) ?? 0;
      } else if (cc.tapKind === 1) {
        const postEqSlot1 = this.flatChPostEqSlot1[channelNumber - 1];
        tapLat =
          (this.chainLatencyByPoint.get(`ch-${channelNumber}:pre-preamp`) ?? 0) +
          (this.chainLatencyByPoint.get(`ch-${channelNumber}:post-preamp`) ?? 0) +
          (this.chainLatencyByPoint.get(`ch-${channelNumber}:pre-eq`) ?? 0) +
          (postEqSlot1 ? postEqSlot1.getLatencySamples() : 0);
      } else {
        tapLat = this.getChannelInsertLatencySamples(channelNumber, 'pre-fader');
      }
      if (tapLat > maxLat) maxLat = tapLat;
    }
    return maxLat;
  }

  public getTapePlaybackInsertLatencySamples(trackNumber: number): number {
    if (trackNumber < 1 || trackNumber > this.profile.trackCount) return 0;
    return this.chainLatencyByPoint.get(`tape-${trackNumber}:tape-playback`) ?? 0;
  }

  public getMachineBusLatencySamples(): number {
    return Math.max(
      this.chainLatencyByPoint.get('machine-bus-l:pre-record-bus') ?? 0,
      this.chainLatencyByPoint.get('machine-bus-r:pre-record-bus') ?? 0
    );
  }

  public getMainBusCompensatorSamples(): number {
    return this.mainBusCompensator.getDelaySamples();
  }

  public getLatencyBreakdownSamples(): {
    pdcLatencySamples: number;
    limiterLookaheadSamples: number;
    masterLatencySamples: number;
  } {
    const printMaster = this.outputConfig.printMasterInsertsToMixdown !== false;
    let limiterLookaheadSamples = 0;
    let masterChainLatency = 0;

    if (printMaster) {
      const masterPoints = ['master:master-bus', 'master-l:master-insert', 'master-r:master-insert'] as const;
      for (let p = 0; p < masterPoints.length; p++) {
        const pt = masterPoints[p];
        if (!this.isPointExecutedInSignalPath(pt)) continue;
        masterChainLatency += this.chainLatencyByPoint.get(pt) ?? 0;
        if (this.chainBypassedByPoint.get(pt)) continue;
        const chain = this.insertChainsByPoint.get(pt);
        if (!chain) continue;
        for (let j = 0; j < chain.length; j++) {
          const inst = chain[j];
          const lat = inst.getLatencySamples();
          if (lat <= 0) continue;
          const slot = this.slotByInstance.get(inst);
          if (slot && (slot.processorType === 'brickwall-limiter' || slot.processorType === 'soft-limiter')) {
            limiterLookaheadSamples += lat;
          }
        }
      }
    }

    const branchPdc = Math.max(0, this.maxMasterBranchLatency);
    const masterOtherPdc = Math.max(0, masterChainLatency - limiterLookaheadSamples);
    const pdcLatencySamples = branchPdc + masterOtherPdc;
    return {
      pdcLatencySamples,
      limiterLookaheadSamples,
      masterLatencySamples: masterChainLatency,
    };
  }

  private doesBusReachMaster(busIdx: number, depth: number): boolean {
    if (depth >= 8 || busIdx < 0 || busIdx >= this.config.buses.length) return false;
    const bus = this.config.buses[busIdx];
    if (!bus) return false;
    if (this.busTargetGains[busIdx] <= 1e-6 && this.busGainSmoothArr[busIdx] <= 1e-6) {
      return false;
    }
    if (
      (bus.category === 'subgroup' || bus.category === 'auxiliary') &&
      this.busTargetBusIdx[busIdx] === -1 &&
      this.busHasExplicitBusConn[busIdx] === 0
    ) {
      return true;
    }
    if (
      (bus.category === 'subgroup' || bus.category === 'auxiliary') &&
      this.busTargetBusIdx[busIdx] >= 0 &&
      this.busHasExplicitBusConn[busIdx] === 0 &&
      this.doesBusReachMaster(this.busTargetBusIdx[busIdx], depth + 1)
    ) {
      return true;
    }
    const outSends = this.busOutSends[busIdx];
    if (outSends) {
      for (let i = 0; i < outSends.length; i++) {
        const cc = outSends[i];
        if (cc.targetGain <= 1e-6 && this.connGainSmoothArr[cc.smoothIdx] <= 1e-6) continue;
        if (cc.destBusIdx === -1) return true;
        if (cc.destBusIdx >= 0 && this.doesBusReachMaster(cc.destBusIdx, depth + 1)) {
          return true;
        }
      }
    }
    const retCount = this.config.returns.length;
    const printReturns = this.outputConfig.printReturnsToMixdown !== false;
    for (let r = 0; r < retCount; r++) {
      if (this.returnSrcBusIdx[r] !== busIdx) continue;
      if (this.returnTargetGains[r] <= 1e-6 && this.returnGainSmoothArr[r] <= 1e-6) continue;
      const retDest = this.returnDestBusIdx[r];
      if (retDest === -1) {
        if (printReturns) return true;
        continue;
      }
      if (retDest >= 0 && this.doesBusReachMaster(retDest, depth + 1)) {
        return true;
      }
    }
    return false;
  }

  public hasActiveSourceSendToMaster(sourceIndex: number, includePostFader = true): boolean {
    const conns = this.flatSourceSends[sourceIndex];
    if (!conns || conns.length === 0) return false;
    for (let i = 0; i < conns.length; i++) {
      const cc = conns[i];
      if (!includePostFader && !cc.isPreFader) continue;
      if (cc.targetGain <= 1e-6 && this.connGainSmoothArr[cc.smoothIdx] <= 1e-6) continue;
      if (cc.destBusIdx === -1) return true;
      if (cc.destBusIdx >= 0 && this.doesBusReachMaster(cc.destBusIdx, 0)) {
        return true;
      }
    }
    return false;
  }
}

export function isInsertionPointSupportedByMachine(
  machineId: string | undefined,
  pointId: string
): boolean {
  if (machineId === 'clarion-5500') {
    if (pointId === 'master:master-bus') return true;
    if (pointId.startsWith('ch-')) {
      const colonIdx = pointId.indexOf(':');
      if (colonIdx <= 3) return false;
      const chNum = Number(pointId.slice(3, colonIdx));
      if (!Number.isInteger(chNum) || chNum < 1 || chNum > 4) return false;
      const loc = pointId.slice(colonIdx + 1);
      return loc === 'post-preamp' || loc === 'post-eq';
    }
    return false;
  }
  if (machineId === 'yamaha-mt44') {
    if (
      pointId === 'master:master-bus' ||
      pointId === 'machine-bus-l:pre-record-bus' ||
      pointId === 'machine-bus-r:pre-record-bus' ||
      pointId === 'machine-aux-bus:aux-bus'
    ) {
      return true;
    }
    if (pointId.startsWith('ch-')) {
      const colonIdx = pointId.indexOf(':');
      if (colonIdx <= 3) return false;
      const chNum = Number(pointId.slice(3, colonIdx));
      if (!Number.isInteger(chNum) || chNum < 1 || chNum > 4) return false;
      const loc = pointId.slice(colonIdx + 1);
      return (
        loc === 'pre-preamp' ||
        loc === 'post-preamp' ||
        loc === 'pre-eq' ||
        loc === 'post-eq' ||
        loc === 'pre-fader' ||
        loc === 'post-fader' ||
        loc === 'pre-record-bus'
      );
    }
    if (pointId.startsWith('tape-')) {
      const colonIdx = pointId.indexOf(':');
      if (colonIdx <= 5) return false;
      const trkNum = Number(pointId.slice(5, colonIdx));
      if (!Number.isInteger(trkNum) || trkNum < 1 || trkNum > 4) return false;
      return pointId.slice(colonIdx + 1) === 'tape-playback';
    }
    return false;
  }
  return true;
}

function createUniversalBusReachesMasterChecker(
  config: UniversalRoutingGraphConfig
): (busId: string, depth: number) => boolean {
  const anyRetSolo = config.returns.some((r) => r.solo);
  const printReturns = config.outputConfig?.printReturnsToMixdown !== false;
  const busIndexById = new Map<string, number>();
  for (let i = 0; i < config.buses.length; i++) {
    busIndexById.set(config.buses[i].id, i);
  }
  const busReachesMaster = (busId: string, depth: number): boolean => {
    if (depth >= 8) return false;
    const idx = busIndexById.get(busId);
    if (idx === undefined) return false;
    const bus = config.buses[idx];
    if (!bus || bus.muted || bus.gain <= 1e-6) return false;
    const explicitOut = config.connections.filter(
      (c) =>
        (c.type === 'bus' || c.type === 'send') &&
        c.enabled &&
        c.sourceNodeId === busId &&
        c.params.gain > 1e-6
    );
    if (
      (bus.category === 'subgroup' || bus.category === 'auxiliary') &&
      bus.targetNodeId &&
      !explicitOut.some((c) => c.type === 'bus')
    ) {
      if (bus.targetNodeId === 'master-bus') return true;
      if (busReachesMaster(bus.targetNodeId, depth + 1)) return true;
    }
    for (let i = 0; i < explicitOut.length; i++) {
      const dest = explicitOut[i].destinationNodeId;
      if (dest === 'master-bus') return true;
      if (busReachesMaster(dest, depth + 1)) return true;
    }
    for (let r = 0; r < config.returns.length; r++) {
      const ret = config.returns[r];
      if (ret.sourceBusId !== busId) continue;
      if (ret.mute || (anyRetSolo && !ret.solo) || ret.volume <= 1e-6) continue;
      const dest = ret.destinationNodeId || 'master-bus';
      if (dest === 'master-bus') {
        if (printReturns) return true;
        continue;
      }
      if (busReachesMaster(dest, depth + 1)) return true;
    }
    return false;
  };
  return busReachesMaster;
}

export function hasActiveUniversalSourceSendToMaster(
  config: UniversalRoutingGraphConfig | undefined,
  sourceNodeId: string,
  includePostFader = true
): boolean {
  if (!config) return false;
  const busReachesMaster = createUniversalBusReachesMasterChecker(config);

  for (let i = 0; i < config.connections.length; i++) {
    const conn = config.connections[i];
    if (!conn.enabled || (conn.type !== 'send' && conn.type !== 'bus')) continue;
    if (conn.sourceNodeId !== sourceNodeId) continue;
    if (!includePostFader && !conn.params.preFader) continue;
    if (conn.params.gain <= 1e-6) continue;
    if (conn.destinationNodeId === 'master-bus') return true;
    if (busReachesMaster(conn.destinationNodeId, 0)) return true;
  }
  return false;
}

const OS_STEP_LATENCIES = [0, 25, 33, 35, 36, 37] as const;

export function estimateUniversalSlotLatencySamples(
  slot: ProcessorRackSlotConfig,
  sampleRate: number,
  oversamplingCeiling: number
): number {
  if (slot.bypassed || slot.processorType === 'bypass') return 0;
  const sr = Math.max(8000, sampleRate);
  switch (slot.processorType) {
    case 'soft-limiter': {
      const lookaheadMs = Math.max(
        0,
        Math.min(5, Number.isFinite(slot.params?.lookaheadMs) ? slot.params.lookaheadMs : 0)
      );
      return Math.round((lookaheadMs / 1000) * sr);
    }
    case 'brickwall-limiter':
      return Math.max(8, Math.round(sr * 0.002));
    case 'case-reel-tape': {
      const osLat = oversamplingCeiling <= 2 ? 25 : 33;
      return osLat + Math.round(0.003 * sr);
    }
    case 'geloso-g257-tape': {
      const osLat = oversamplingCeiling <= 2 ? 25 : 33;
      return osLat + Math.max(24, Math.round(0.003 * sr));
    }
    case 'geloso-g257-tube-amp':
      return oversamplingCeiling <= 2 ? 25 : 33;
    case 'line-transformer': {
      const reqIdx = Math.max(
        0,
        Math.min(5, Math.round(Number.isFinite(slot.params?.oversampling) ? slot.params.oversampling : 1))
      );
      const maxIdx =
        oversamplingCeiling >= 32
          ? 5
          : oversamplingCeiling >= 16
          ? 4
          : oversamplingCeiling >= 8
          ? 3
          : oversamplingCeiling >= 4
          ? 2
          : oversamplingCeiling >= 2
          ? 1
          : 0;
      return OS_STEP_LATENCIES[Math.min(reqIdx, maxIdx)];
    }
    default:
      return 0;
  }
}

export interface RoutingConfigLatencySummary {
  pdcLatencySamples: number;
  limiterLookaheadSamples: number;
  masterLatencySamples: number;
  mainBusCompensatorSamples: number;
  machineBusLatencySamples: number;
  maxChInsertLatencySamples: number;
  channelInsertUpToPostPreamp: number[];
  channelInsertUpToPostEq: number[];
  channelInsertUpToPreFader?: number[];
  channelPreFaderSendLatency?: number[];
  channelAllSendLatency?: number[];
  channelInsertAll: number[];
  tapePlaybackInsertLatency: number[];
}

export function computeRoutingConfigLatencySummary(
  config: UniversalRoutingGraphConfig | undefined,
  sampleRate: number,
  oversamplingCeiling: number,
  channelCount: number,
  trackCount = 4,
  machineId?: string
): RoutingConfigLatencySummary {
  const safeCh = Math.max(0, Math.min(MAX_ROUTING_CHANNELS, channelCount));
  const safeTrk = Math.max(0, Math.min(8, trackCount));
  const chPre = new Array<number>(safeCh).fill(0);
  const chEq = new Array<number>(safeCh).fill(0);
  const chPreFader = new Array<number>(safeCh).fill(0);
  const chPreFaderSendLat = new Array<number>(safeCh).fill(0);
  const chAllSendLat = new Array<number>(safeCh).fill(0);
  const chAll = new Array<number>(safeCh).fill(0);
  const tapeLat = new Array<number>(safeTrk).fill(0);

  if (!config) {
    return {
      pdcLatencySamples: 0,
      limiterLookaheadSamples: 0,
      masterLatencySamples: 0,
      mainBusCompensatorSamples: 0,
      machineBusLatencySamples: 0,
      maxChInsertLatencySamples: 0,
      channelInsertUpToPostPreamp: chPre,
      channelInsertUpToPostEq: chEq,
      channelInsertUpToPreFader: chPreFader,
      channelPreFaderSendLatency: chPreFaderSendLat,
      channelAllSendLatency: chAllSendLat,
      channelInsertAll: chAll,
      tapePlaybackInsertLatency: tapeLat,
    };
  }

  const slotById = new Map<string, ProcessorRackSlotConfig>();
  for (let i = 0; i < config.processorSlots.length; i++) {
    const s = config.processorSlots[i];
    slotById.set(s.id, s);
  }

  const chainLatByPoint = new Map<string, number>();
  const chPostEqSlotIds: Array<string[] | null> = new Array(safeCh).fill(null);
  const chPostEqChainBypassed = new Uint8Array(safeCh);
  const printMaster = config.outputConfig?.printMasterInsertsToMixdown !== false;
  let masterChainLatency = 0;
  let masterLimiterLookahead = 0;

  for (let i = 0; i < config.connections.length; i++) {
    const conn = config.connections[i];
    if (conn.type !== 'insert') continue;
    const pt = conn.sourceNodeId;
    if (!isInsertionPointSupportedByMachine(machineId, pt)) {
      chainLatByPoint.set(pt, 0);
      continue;
    }
    const bypassed = !conn.enabled || Boolean(conn.chainBypassed);
    const isMasterPt =
      pt === 'master:master-bus' ||
      pt === 'master-l:master-insert' ||
      pt === 'master-r:master-insert';

    const slotIds = conn.processorSlotIds ?? [];
    if (pt.startsWith('ch-') && pt.endsWith(':post-eq')) {
      const chNum = parseInt(pt.slice(3, pt.indexOf(':')), 10);
      if (chNum >= 1 && chNum <= safeCh) {
        if (bypassed) chPostEqChainBypassed[chNum - 1] = 1;
        const existing = chPostEqSlotIds[chNum - 1];
        chPostEqSlotIds[chNum - 1] = existing ? existing.concat(slotIds) : [...slotIds];
      }
    }

    let ptLat = 0;
    if (!bypassed && (!isMasterPt || printMaster)) {
      for (let j = 0; j < slotIds.length; j++) {
        const slot = slotById.get(slotIds[j]);
        if (!slot) continue;
        const sLat = estimateUniversalSlotLatencySamples(slot, sampleRate, oversamplingCeiling);
        ptLat += sLat;
        if (
          isMasterPt &&
          sLat > 0 &&
          (slot.processorType === 'brickwall-limiter' || slot.processorType === 'soft-limiter')
        ) {
          masterLimiterLookahead += sLat;
        }
      }
    }
    chainLatByPoint.set(pt, (chainLatByPoint.get(pt) ?? 0) + ptLat);
    if (isMasterPt) {
      masterChainLatency += ptLat;
    }
  }

  let maxChInsertLat = 0;
  const chPrePreamp = new Array<number>(safeCh).fill(0);
  const chPostFx1 = new Array<number>(safeCh).fill(0);
  for (let ch = 1; ch <= safeCh; ch++) {
    const prePreampLat = chainLatByPoint.get(`ch-${ch}:pre-preamp`) ?? 0;
    const pre = prePreampLat + (chainLatByPoint.get(`ch-${ch}:post-preamp`) ?? 0);
    const preEqLat = chainLatByPoint.get(`ch-${ch}:pre-eq`) ?? 0;
    let slot1Lat = 0;
    const postEqIds = chPostEqSlotIds[ch - 1];
    if (!chPostEqChainBypassed[ch - 1] && postEqIds && postEqIds.length > 0) {
      const slot1 = slotById.get(postEqIds[0]);
      if (slot1) {
        slot1Lat = estimateUniversalSlotLatencySamples(slot1, sampleRate, oversamplingCeiling);
      }
    }
    const postFx1Lat = pre + preEqLat + slot1Lat;
    const eq = pre + preEqLat + (chainLatByPoint.get(`ch-${ch}:post-eq`) ?? 0);
    const preFader = eq + (chainLatByPoint.get(`ch-${ch}:pre-fader`) ?? 0);
    const all = preFader + (chainLatByPoint.get(`ch-${ch}:post-fader`) ?? 0);
    chPrePreamp[ch - 1] = prePreampLat;
    chPostFx1[ch - 1] = postFx1Lat;
    chPre[ch - 1] = pre;
    chEq[ch - 1] = eq;
    chPreFader[ch - 1] = preFader;
    chAll[ch - 1] = all;
    if (all > maxChInsertLat) maxChInsertLat = all;
  }

  const busReachesMaster = createUniversalBusReachesMasterChecker(config);
  for (let i = 0; i < config.connections.length; i++) {
    const conn = config.connections[i];
    if (!conn.enabled || (conn.type !== 'send' && conn.type !== 'bus')) continue;
    if (conn.params.gain <= 1e-6) continue;
    if (!conn.sourceNodeId.startsWith('ch-')) continue;
    const chNum = parseInt(conn.sourceNodeId.slice(3), 10);
    if (!Number.isInteger(chNum) || chNum < 1 || chNum > safeCh) continue;
    const reachesMaster =
      conn.destinationNodeId === 'master-bus' || busReachesMaster(conn.destinationNodeId, 0);
    if (!reachesMaster) continue;

    const tap = conn.params.insertTap;
    const tapLat =
      tap === 'pre-insert'
        ? chPrePreamp[chNum - 1]
        : tap === 'post-fx1'
        ? chPostFx1[chNum - 1]
        : chPreFader[chNum - 1];
    if (tapLat > chAllSendLat[chNum - 1]) {
      chAllSendLat[chNum - 1] = tapLat;
    }
    if (conn.params.preFader && tapLat > chPreFaderSendLat[chNum - 1]) {
      chPreFaderSendLat[chNum - 1] = tapLat;
    }
  }

  for (let trk = 1; trk <= safeTrk; trk++) {
    tapeLat[trk - 1] = chainLatByPoint.get(`tape-${trk}:tape-playback`) ?? 0;
  }

  const busLatL = chainLatByPoint.get('machine-bus-l:pre-record-bus') ?? 0;
  const busLatR = chainLatByPoint.get('machine-bus-r:pre-record-bus') ?? 0;
  const machineBusLatencySamples = Math.max(busLatL, busLatR);
  const mainDirectLatency = maxChInsertLat + machineBusLatencySamples;
  let maxArrival = mainDirectLatency;

  const busLatencies = new Map<string, number>();
  for (let i = 0; i < config.buses.length; i++) {
    const bus = config.buses[i];
    let ownLat = 0;
    if (!bus.chainBypassed) {
      for (let j = 0; j < bus.insertSlotIds.length; j++) {
        const slot = slotById.get(bus.insertSlotIds[j]);
        if (slot) ownLat += estimateUniversalSlotLatencySamples(slot, sampleRate, oversamplingCeiling);
      }
    }
    const lat = maxChInsertLat + ownLat;
    busLatencies.set(bus.id, lat);
    if (
      (bus.category === 'subgroup' || bus.category === 'auxiliary') &&
      bus.targetNodeId === 'master-bus' &&
      !bus.muted &&
      lat > maxArrival
    ) {
      maxArrival = lat;
    }
  }

  const printReturns = config.outputConfig?.printReturnsToMixdown !== false;
  const anyRetSolo = config.returns.some((r) => r.solo);
  for (let i = 0; i < config.returns.length; i++) {
    const ret = config.returns[i];
    const srcBusLat = busLatencies.get(ret.sourceBusId) ?? maxChInsertLat;
    let ownLat = 0;
    if (!ret.chainBypassed) {
      for (let j = 0; j < ret.insertSlotIds.length; j++) {
        const slot = slotById.get(ret.insertSlotIds[j]);
        if (slot) ownLat += estimateUniversalSlotLatencySamples(slot, sampleRate, oversamplingCeiling);
      }
    }
    const totalRetLat = srcBusLat + ownLat;
    const retMuted = ret.mute || (anyRetSolo && !ret.solo) || ret.volume <= 1e-6;
    if (
      printReturns &&
      ret.destinationNodeId === 'master-bus' &&
      !retMuted &&
      totalRetLat > maxArrival
    ) {
      maxArrival = totalRetLat;
    }
  }

  const mainBusCompensatorSamples = Math.max(0, maxArrival - mainDirectLatency);
  const branchPdc = Math.max(0, maxArrival);
  const masterOtherPdc = Math.max(0, masterChainLatency - masterLimiterLookahead);

  return {
    pdcLatencySamples: branchPdc + masterOtherPdc,
    limiterLookaheadSamples: masterLimiterLookahead,
    masterLatencySamples: masterChainLatency,
    mainBusCompensatorSamples,
    machineBusLatencySamples,
    maxChInsertLatencySamples: maxChInsertLat,
    channelInsertUpToPostPreamp: chPre,
    channelInsertUpToPostEq: chEq,
    channelInsertUpToPreFader: chPreFader,
    channelPreFaderSendLatency: chPreFaderSendLat,
    channelAllSendLatency: chAllSendLat,
    channelInsertAll: chAll,
    tapePlaybackInsertLatency: tapeLat,
  };
}

