import type {
  AudioInputDeviceInfo,
  EngineLiveTelemetry,
  EngineUiSnapshot,
} from '../engine/AudioEngine';
import type { CassetteState } from '../cassette/Cassette';
import type { TapeCompatibilityAnalysis } from '../cassette/TapeCompatibility';
import type { ReelGeometry } from '../cassette/TapePosition';
import type { TrackSignalActivityTuple } from '../cassette/TapeActivity';
import type { StageMeterTelemetry } from '../dsp/metering/ChannelMeter';
import type { KernelTelemetrySnapshot } from '../dsp/tape/TapeCoreKernel';
import type { Clarion5500TelemetryData } from '../machines/clarion5500/Clarion5500Types';
import type { CutecMr402TelemetryData } from '../machines/cutecMr402/CutecMr402Types';
import type { FostexX15TelemetryData } from '../machines/fostexX15/FostexX15Types';
import {
  cloneUniversalRoutingConfig,
  ProcessorRackSlotConfig,
  UniversalRoutingGraphConfig,
} from '../routing/UniversalRoutingTypes';
import type { CaseAutomationState } from '../session/CaseAutomation';
import type {
  CaseSession,
  ChannelMixerState,
  LoopRangeState,
  MixerState,
  TransportSnapshot,
} from '../session/Session';
import type { TrackState } from '../session/Track';

function arrayShallowEqual<T>(a: readonly T[] | undefined, b: readonly T[] | undefined): boolean {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function shallowRecordEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  const keysA = Object.keys(a as Record<string, unknown>);
  const keysB = Object.keys(b as Record<string, unknown>);
  if (keysA.length !== keysB.length) return false;
  for (let i = 0; i < keysA.length; i++) {
    const k = keysA[i];
    if (
      !Object.prototype.hasOwnProperty.call(b, k) ||
      !Object.is((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k])
    ) {
      return false;
    }
  }
  return true;
}

export function deepValueEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') {
    return false;
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (!deepValueEqual(a[i], b[i])) return false;
    }
    return true;
  }
  const keysA = Object.keys(a as Record<string, unknown>);
  const keysB = Object.keys(b as Record<string, unknown>);
  if (keysA.length !== keysB.length) return false;
  for (let i = 0; i < keysA.length; i++) {
    const k = keysA[i];
    if (!Object.prototype.hasOwnProperty.call(b, k)) return false;
    if (!deepValueEqual((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k])) {
      return false;
    }
  }
  return true;
}

function clonePlainDeep<T>(value: T): T {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) {
    return value.map((item) => clonePlainDeep(item)) as unknown as T;
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    out[k] = clonePlainDeep(v);
  }
  return out as T;
}

function transportEqual(a: TransportSnapshot, b: TransportSnapshot): boolean {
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

function cloneChannel(ch: ChannelMixerState): ChannelMixerState {
  return ch.pgmAssign ? { ...ch, pgmAssign: [...ch.pgmAssign] } : { ...ch };
}

function channelEqual(a: ChannelMixerState, b: ChannelMixerState): boolean {
  return (
    a.id === b.id &&
    a.preampModelId === b.preampModelId &&
    a.eqModelId === b.eqModelId &&
    a.audioInputDeviceId === b.audioInputDeviceId &&
    a.audioInputChannel === b.audioInputChannel &&
    a.inputSelect === b.inputSelect &&
    a.recArmed === b.recArmed &&
    a.monitorEnabled === b.monitorEnabled &&
    a.monitorSource === b.monitorSource &&
    a.monitorLevel === b.monitorLevel &&
    a.trimDb === b.trimDb &&
    a.lineBGain === b.lineBGain &&
    a.eqLowMidFreqHz === b.eqLowMidFreqHz &&
    a.eqLowMidGainDb === b.eqLowMidGainDb &&
    a.eqMidHighFreqHz === b.eqMidHighFreqHz &&
    a.eqMidHighGainDb === b.eqMidHighGainDb &&
    a.eqHighGainDb === b.eqHighGainDb &&
    a.eqHighFreqHz === b.eqHighFreqHz &&
    a.auxMode === b.auxMode &&
    a.auxGain === b.auxGain &&
    a.auxPan === b.auxPan &&
    a.aux2Mode === b.aux2Mode &&
    a.aux2Gain === b.aux2Gain &&
    a.aux2Pan === b.aux2Pan &&
    a.fader === b.fader &&
    a.pan === b.pan &&
    a.busLAssign === b.busLAssign &&
    a.busRAssign === b.busRAssign &&
    a.busAssignGroup === b.busAssignGroup &&
    a.directOutToRecordIn === b.directOutToRecordIn &&
    a.monmixLevel === b.monmixLevel &&
    a.tapeCueGain === b.tapeCueGain &&
    a.tapeCuePan === b.tapeCuePan &&
    a.mute === b.mute &&
    a.solo === b.solo &&
    arrayShallowEqual(a.pgmAssign, b.pgmAssign)
  );
}

export function areChannelRoutingFieldsEqual(a: ChannelMixerState, b: ChannelMixerState): boolean {
  return (
    a.id === b.id &&
    a.inputSelect === b.inputSelect &&
    a.recArmed === b.recArmed &&
    a.busLAssign === b.busLAssign &&
    a.busRAssign === b.busRAssign &&
    a.busAssignGroup === b.busAssignGroup &&
    a.directOutToRecordIn === b.directOutToRecordIn &&
    arrayShallowEqual(a.pgmAssign, b.pgmAssign)
  );
}

function trackEqual(a: TrackState, b: TrackState): boolean {
  if (
    a.id !== b.id ||
    a.playbackEnabled !== b.playbackEnabled ||
    a.dbx.encoderActive !== b.dbx.encoderActive ||
    a.dbx.decoderActive !== b.dbx.decoderActive ||
    a.calibration.recordSensitivityTrimDb !== b.calibration.recordSensitivityTrimDb ||
    a.calibration.playbackGainTrimDb !== b.calibration.playbackGainTrimDb ||
    a.recordings.length !== b.recordings.length
  ) {
    return false;
  }
  for (let i = 0; i < a.recordings.length; i++) {
    const ra = a.recordings[i];
    const rb = b.recordings[i];
    if (
      ra.id !== rb.id ||
      ra.startPosition !== rb.startPosition ||
      ra.endPosition !== rb.endPosition ||
      ra.audioAssetId !== rb.audioAssetId ||
      ra.generation !== rb.generation ||
      ra.eraseState !== rb.eraseState
    ) {
      return false;
    }
  }
  return true;
}

function cloneTrack(t: TrackState): TrackState {
  return {
    ...t,
    dbx: { ...t.dbx },
    calibration: { ...t.calibration },
    recordings: t.recordings.map((r) => ({ ...r })),
  };
}

function stageMeterEqual(a: StageMeterTelemetry, b: StageMeterTelemetry): boolean {
  return a.instant === b.instant && a.vu === b.vu && a.peak === b.peak && a.clip === b.clip;
}

function cloneStageMeter(m: StageMeterTelemetry): StageMeterTelemetry {
  return { instant: m.instant, vu: m.vu, peak: m.peak, clip: m.clip };
}

function slotEqual(a: ProcessorRackSlotConfig, b: ProcessorRackSlotConfig): boolean {
  return (
    a.id === b.id &&
    a.label === b.label &&
    a.processorType === b.processorType &&
    a.bypassed === b.bypassed &&
    shallowRecordEqual(a.params, b.params) &&
    shallowRecordEqual(a.reelTapeIndependentBackup, b.reelTapeIndependentBackup)
  );
}

function busEqual(
  a: UniversalRoutingGraphConfig['buses'][number],
  b: UniversalRoutingGraphConfig['buses'][number]
): boolean {
  return (
    a.id === b.id &&
    a.chainBypassed === b.chainBypassed &&
    a.gain === b.gain &&
    a.pan === b.pan &&
    a.muted === b.muted &&
    a.assignToRecordTrack === b.assignToRecordTrack &&
    arrayShallowEqual(a.insertSlotIds, b.insertSlotIds)
  );
}

function returnEqual(
  a: UniversalRoutingGraphConfig['returns'][number],
  b: UniversalRoutingGraphConfig['returns'][number]
): boolean {
  return (
    a.id === b.id &&
    a.volume === b.volume &&
    a.pan === b.pan &&
    a.mute === b.mute &&
    a.solo === b.solo &&
    a.chainBypassed === b.chainBypassed &&
    arrayShallowEqual(a.insertSlotIds, b.insertSlotIds)
  );
}

function connectionEqual(
  a: UniversalRoutingGraphConfig['connections'][number],
  b: UniversalRoutingGraphConfig['connections'][number]
): boolean {
  return (
    a.id === b.id &&
    a.type === b.type &&
    a.sourceNodeId === b.sourceNodeId &&
    a.destinationNodeId === b.destinationNodeId &&
    a.enabled === b.enabled &&
    a.chainBypassed === b.chainBypassed &&
    shallowRecordEqual(a.params, b.params) &&
    arrayShallowEqual(a.processorSlotIds, b.processorSlotIds)
  );
}

export function areSlotListsEqual(
  a: readonly ProcessorRackSlotConfig[],
  b: readonly ProcessorRackSlotConfig[]
): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (!slotEqual(a[i], b[i])) return false;
  }
  return true;
}

function reconcileUniversalRouting(
  prev: UniversalRoutingGraphConfig,
  rawNext: UniversalRoutingGraphConfig
): UniversalRoutingGraphConfig {
  const outputSame = shallowRecordEqual(prev.outputConfig, rawNext.outputConfig);
  const reelGroupsSame = deepValueEqual(prev.reelTapeGroups, rawNext.reelTapeGroups);

  const prevSlotsById = new Map<string, ProcessorRackSlotConfig>();
  for (const s of prev.processorSlots) prevSlotsById.set(s.id, s);
  let slotsSame = prev.processorSlots.length === rawNext.processorSlots.length;
  const nextSlots = rawNext.processorSlots.map((ns, i) => {
    const ps = prev.processorSlots[i]?.id === ns.id ? prev.processorSlots[i] : prevSlotsById.get(ns.id);
    if (ps && slotEqual(ps, ns)) {
      if (prev.processorSlots[i] !== ps) slotsSame = false;
      return ps;
    }
    slotsSame = false;
    return { ...ns, params: { ...ns.params } };
  });

  const prevBusesById = new Map(prev.buses.map((b) => [b.id, b] as const));
  let busesSame = prev.buses.length === rawNext.buses.length;
  const nextBuses = rawNext.buses.map((nb, i) => {
    const pb = prev.buses[i]?.id === nb.id ? prev.buses[i] : prevBusesById.get(nb.id);
    if (pb && busEqual(pb, nb)) {
      if (prev.buses[i] !== pb) busesSame = false;
      return pb;
    }
    busesSame = false;
    return { ...nb, insertSlotIds: [...nb.insertSlotIds] };
  });

  const prevReturnsById = new Map(prev.returns.map((r) => [r.id, r] as const));
  let returnsSame = prev.returns.length === rawNext.returns.length;
  const nextReturns = rawNext.returns.map((nr, i) => {
    const pr = prev.returns[i]?.id === nr.id ? prev.returns[i] : prevReturnsById.get(nr.id);
    if (pr && returnEqual(pr, nr)) {
      if (prev.returns[i] !== pr) returnsSame = false;
      return pr;
    }
    returnsSame = false;
    return { ...nr, insertSlotIds: [...nr.insertSlotIds] };
  });

  const prevConnsById = new Map(prev.connections.map((c) => [c.id, c] as const));
  let connsSame = prev.connections.length === rawNext.connections.length;
  const nextConns = rawNext.connections.map((nc, i) => {
    const pc = prev.connections[i]?.id === nc.id ? prev.connections[i] : prevConnsById.get(nc.id);
    if (pc && connectionEqual(pc, nc)) {
      if (prev.connections[i] !== pc) connsSame = false;
      return pc;
    }
    connsSame = false;
    return {
      ...nc,
      params: { ...nc.params },
      processorSlotIds: nc.processorSlotIds ? [...nc.processorSlotIds] : undefined,
    };
  });

  if (
    prev.machineId === rawNext.machineId &&
    outputSame &&
    reelGroupsSame &&
    slotsSame &&
    busesSame &&
    returnsSame &&
    connsSame
  ) {
    return prev;
  }

  return {
    machineId: rawNext.machineId,
    outputConfig: outputSame
      ? prev.outputConfig
      : rawNext.outputConfig
      ? { ...rawNext.outputConfig }
      : undefined,
    reelTapeGroups: reelGroupsSame
      ? prev.reelTapeGroups
      : rawNext.reelTapeGroups
      ? clonePlainDeep(rawNext.reelTapeGroups)
      : undefined,
    processorSlots: slotsSame ? prev.processorSlots : nextSlots,
    buses: busesSame ? prev.buses : nextBuses,
    returns: returnsSame ? prev.returns : nextReturns,
    connections: connsSame ? prev.connections : nextConns,
  };
}

function cloneCassette(c: CassetteState): CassetteState {
  return {
    ...c,
    magneticState: { ...c.magneticState },
    mechanicalState: { ...c.mechanicalState },
    chemicalState: { ...c.chemicalState },
    shellState: { ...c.shellState },
    defects: c.defects ? c.defects.map((d) => ({ ...d, affectedTracks: [...d.affectedTracks] })) : [],
    generations: c.generations ? c.generations.map((g) => ({ ...g })) : [],
    history: {
      entries: c.history?.entries ? c.history.entries.map((e) => ({ ...e })) : [],
    },
  };
}

function cassetteEqual(a: CassetteState, b: CassetteState): boolean {
  return (
    a.id === b.id &&
    a.format === b.format &&
    a.formulationId === b.formulationId &&
    a.lengthCode === b.lengthCode &&
    a.totalLengthMeters === b.totalLengthMeters &&
    a.originMachineId === b.originMachineId &&
    a.isPermanentReference === b.isPermanentReference &&
    a.recordedSpeedIps === b.recordedSpeedIps &&
    a.recordedNrSystem === b.recordedNrSystem &&
    a.recordedEqMicroseconds === b.recordedEqMicroseconds &&
    a.recordedAzimuthDeg === b.recordedAzimuthDeg &&
    a.recordedBiasTrim === b.recordedBiasTrim &&
    a.recordedFormulationId === b.recordedFormulationId &&
    a.defects.length === b.defects.length &&
    shallowRecordEqual(a.shellState, b.shellState) &&
    deepValueEqual(a.defects, b.defects)
  );
}

function reelGeometryEqual(a: ReelGeometry, b: ReelGeometry): boolean {
  return (
    a.supplyRadiusMeters === b.supplyRadiusMeters &&
    a.takeUpRadiusMeters === b.takeUpRadiusMeters &&
    a.supplyAngularVelocityRadPerSec === b.supplyAngularVelocityRadPerSec &&
    a.takeUpAngularVelocityRadPerSec === b.takeUpAngularVelocityRadPerSec
  );
}

function trackActivityEqual(
  a: TrackSignalActivityTuple,
  b: TrackSignalActivityTuple
): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const sa = a[i];
    const sb = b[i];
    if (sa.length !== sb.length) return false;
    for (let j = 0; j < sa.length; j++) {
      if (
        sa[j].startMeters !== sb[j].startMeters ||
        sa[j].endMeters !== sb[j].endMeters ||
        sa[j].peak !== sb[j].peak ||
        sa[j].generation !== sb[j].generation
      ) {
        return false;
      }
    }
  }
  return true;
}

function cloneTrackActivity(a: TrackSignalActivityTuple): TrackSignalActivityTuple {
  return a.map((segs) => segs.map((s) => ({ ...s }))) as TrackSignalActivityTuple;
}

function audioInputDeviceEqual(a: AudioInputDeviceInfo, b: AudioInputDeviceInfo): boolean {
  if (
    a.deviceId !== b.deviceId ||
    a.label !== b.label ||
    a.connected !== b.connected ||
    a.channelCount !== b.channelCount ||
    a.isVirtual !== b.isVirtual ||
    a.profileId !== b.profileId ||
    a.deviceSignature !== b.deviceSignature
  ) {
    return false;
  }
  const pa = a.physicalInputs ?? [];
  const pb = b.physicalInputs ?? [];
  if (pa.length !== pb.length) return false;
  for (let i = 0; i < pa.length; i++) {
    if (
      pa[i].inputChannel !== pb[i].inputChannel ||
      pa[i].webAudioChannelIndex !== pb[i].webAudioChannelIndex ||
      pa[i].label !== pb[i].label ||
      pa[i].customLabel !== pb[i].customLabel
    ) {
      return false;
    }
  }
  return true;
}

function audioInputDevicesEqual(
  a: readonly AudioInputDeviceInfo[],
  b: readonly AudioInputDeviceInfo[]
): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (!audioInputDeviceEqual(a[i], b[i])) return false;
  }
  return true;
}

function cloneAudioInputDevices(
  devices: readonly AudioInputDeviceInfo[]
): AudioInputDeviceInfo[] {
  return devices.map((d) => ({
    ...d,
    physicalInputs: d.physicalInputs ? d.physicalInputs.map((p) => ({ ...p })) : undefined,
  }));
}

function clarionTelemetryEqual(
  a: Clarion5500TelemetryData | undefined,
  b: Clarion5500TelemetryData | undefined
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return deepValueEqual(a, b);
}

function fostexX15TelemetryEqual(
  a: FostexX15TelemetryData | undefined,
  b: FostexX15TelemetryData | undefined
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return deepValueEqual(a, b);
}

function cutecTelemetryEqual(
  a: CutecMr402TelemetryData | undefined,
  b: CutecMr402TelemetryData | undefined
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return deepValueEqual(a, b);
}

function cloneTelemetry(t: KernelTelemetrySnapshot): KernelTelemetrySnapshot {
  return {
    ...t,
    trackLevels: [...t.trackLevels],
    channelMeters: t.channelMeters.map((cm) => ({
      input: cloneStageMeter(cm.input),
      record: cloneStageMeter(cm.record),
      tapePlayback: cloneStageMeter(cm.tapePlayback),
    })),
    channelOverloadLeds: [...t.channelOverloadLeds],
    busMeters: [
      cloneStageMeter(t.busMeters[0]),
      cloneStageMeter(t.busMeters[1]),
      cloneStageMeter(t.busMeters[2]),
      cloneStageMeter(t.busMeters[3]),
    ],
    masterMeters: [cloneStageMeter(t.masterMeters[0]), cloneStageMeter(t.masterMeters[1])],
    masterPreFaderMeters: [
      cloneStageMeter(t.masterPreFaderMeters[0]),
      cloneStageMeter(t.masterPreFaderMeters[1]),
    ],
    reelTapeMeter: cloneStageMeter(t.reelTapeMeter),
    clarionTelemetry: t.clarionTelemetry ? clonePlainDeep(t.clarionTelemetry) : undefined,
    fostexX15Telemetry: t.fostexX15Telemetry ? clonePlainDeep(t.fostexX15Telemetry) : undefined,
    cutecTelemetry: t.cutecTelemetry ? clonePlainDeep(t.cutecTelemetry) : undefined,
  };
}

function reconcileTelemetry(
  prev: KernelTelemetrySnapshot,
  next: KernelTelemetrySnapshot
): KernelTelemetrySnapshot {
  let changed = false;

  let nextChannelMeters = prev.channelMeters;
  if (prev.channelMeters.length !== next.channelMeters.length) {
    changed = true;
    nextChannelMeters = next.channelMeters.map((cm) => ({
      input: cloneStageMeter(cm.input),
      record: cloneStageMeter(cm.record),
      tapePlayback: cloneStageMeter(cm.tapePlayback),
    }));
  } else {
    let copied: typeof prev.channelMeters | null = null;
    for (let i = 0; i < next.channelMeters.length; i++) {
      const pm = prev.channelMeters[i];
      const nm = next.channelMeters[i];
      const inSame = stageMeterEqual(pm.input, nm.input);
      const recSame = stageMeterEqual(pm.record, nm.record);
      const pbSame = stageMeterEqual(pm.tapePlayback, nm.tapePlayback);
      if (!inSame || !recSame || !pbSame) {
        if (!copied) copied = prev.channelMeters.slice();
        copied[i] = {
          input: inSame ? pm.input : cloneStageMeter(nm.input),
          record: recSame ? pm.record : cloneStageMeter(nm.record),
          tapePlayback: pbSame ? pm.tapePlayback : cloneStageMeter(nm.tapePlayback),
        };
      }
    }
    if (copied) {
      changed = true;
      nextChannelMeters = copied;
    }
  }

  const trackLevelsSame = arrayShallowEqual(prev.trackLevels, next.trackLevels);
  if (!trackLevelsSame) changed = true;

  const overloadSame = arrayShallowEqual(prev.channelOverloadLeds, next.channelOverloadLeds);
  if (!overloadSame) changed = true;

  const masterSame =
    stageMeterEqual(prev.masterMeters[0], next.masterMeters[0]) &&
    stageMeterEqual(prev.masterMeters[1], next.masterMeters[1]);
  if (!masterSame) changed = true;

  const preMasterSame =
    stageMeterEqual(prev.masterPreFaderMeters[0], next.masterPreFaderMeters[0]) &&
    stageMeterEqual(prev.masterPreFaderMeters[1], next.masterPreFaderMeters[1]);
  if (!preMasterSame) changed = true;

  const busSame =
    stageMeterEqual(prev.busMeters[0], next.busMeters[0]) &&
    stageMeterEqual(prev.busMeters[1], next.busMeters[1]) &&
    stageMeterEqual(prev.busMeters[2], next.busMeters[2]) &&
    stageMeterEqual(prev.busMeters[3], next.busMeters[3]);
  if (!busSame) changed = true;

  const reelTapeSame = stageMeterEqual(prev.reelTapeMeter, next.reelTapeMeter);
  if (!reelTapeSame) changed = true;

  const clarionSame = clarionTelemetryEqual(prev.clarionTelemetry, next.clarionTelemetry);
  const x15Same = fostexX15TelemetryEqual(prev.fostexX15Telemetry, next.fostexX15Telemetry);
  const cutecSame = cutecTelemetryEqual(prev.cutecTelemetry, next.cutecTelemetry);
  if (!clarionSame || !x15Same || !cutecSame) changed = true;

  if (
    !changed &&
    prev.masterInputLevelL === next.masterInputLevelL &&
    prev.masterInputLevelR === next.masterInputLevelR &&
    prev.masterLevelL === next.masterLevelL &&
    prev.masterLevelR === next.masterLevelR &&
    prev.busOverloadL === next.busOverloadL &&
    prev.busOverloadR === next.busOverloadR
  ) {
    return prev;
  }

  return {
    ...next,
    trackLevels: trackLevelsSame ? prev.trackLevels : [...next.trackLevels],
    channelMeters: nextChannelMeters,
    channelOverloadLeds: overloadSame ? prev.channelOverloadLeds : [...next.channelOverloadLeds],
    busMeters: busSame
      ? prev.busMeters
      : [
          cloneStageMeter(next.busMeters[0]),
          cloneStageMeter(next.busMeters[1]),
          cloneStageMeter(next.busMeters[2]),
          cloneStageMeter(next.busMeters[3]),
        ],
    masterMeters: masterSame
      ? prev.masterMeters
      : [cloneStageMeter(next.masterMeters[0]), cloneStageMeter(next.masterMeters[1])],
    masterPreFaderMeters: preMasterSame
      ? prev.masterPreFaderMeters
      : [
          cloneStageMeter(next.masterPreFaderMeters[0]),
          cloneStageMeter(next.masterPreFaderMeters[1]),
        ],
    reelTapeMeter: reelTapeSame ? prev.reelTapeMeter : cloneStageMeter(next.reelTapeMeter),
    clarionTelemetry: clarionSame
      ? prev.clarionTelemetry
      : next.clarionTelemetry
      ? clonePlainDeep(next.clarionTelemetry)
      : undefined,
    fostexX15Telemetry: x15Same
      ? prev.fostexX15Telemetry
      : next.fostexX15Telemetry
      ? clonePlainDeep(next.fostexX15Telemetry)
      : undefined,
    cutecTelemetry: cutecSame
      ? prev.cutecTelemetry
      : next.cutecTelemetry
      ? clonePlainDeep(next.cutecTelemetry)
      : undefined,
  };
}

function compatibilityEqual(a: TapeCompatibilityAnalysis, b: TapeCompatibilityAnalysis): boolean {
  return (
    a.caseType === b.caseType &&
    a.summary === b.summary &&
    a.playbackRateMultiplier === b.playbackRateMultiplier &&
    a.availableTransfers.length === b.availableTransfers.length &&
    deepValueEqual(a, b)
  );
}

function loopEqual(a: LoopRangeState, b: LoopRangeState): boolean {
  return a.enabled === b.enabled && a.inMeters === b.inMeters && a.outMeters === b.outMeters;
}

function reconcileSession(
  prev: CaseSession,
  rawNext: CaseSession,
  reconciledRouting: UniversalRoutingGraphConfig
): CaseSession {
  const transportSame = transportEqual(prev.transport, rawNext.transport);
  const nextTransport = transportSame ? prev.transport : { ...rawNext.transport };

  let channelsSame = prev.mixer.channels.length === rawNext.mixer.channels.length;
  let nextChannels = prev.mixer.channels;
  if (!channelsSame) {
    nextChannels = rawNext.mixer.channels.map(cloneChannel);
  } else {
    let copied: ChannelMixerState[] | null = null;
    for (let i = 0; i < rawNext.mixer.channels.length; i++) {
      if (!channelEqual(prev.mixer.channels[i], rawNext.mixer.channels[i])) {
        if (!copied) copied = prev.mixer.channels.slice();
        copied[i] = cloneChannel(rawNext.mixer.channels[i]);
      }
    }
    if (copied) {
      channelsSame = false;
      nextChannels = copied;
    }
  }

  const mixerScalarsSame =
    prev.mixer.masterFader === rawNext.mixer.masterFader &&
    prev.mixer.dbxGlobalEnabled === rawNext.mixer.dbxGlobalEnabled &&
    prev.mixer.dbxTracks12Enabled === rawNext.mixer.dbxTracks12Enabled &&
    prev.mixer.dbxTracks34Enabled === rawNext.mixer.dbxTracks34Enabled &&
    prev.mixer.dbxTrack4SyncBypass === rawNext.mixer.dbxTrack4SyncBypass &&
    prev.mixer.dolbyCServiceBypass === rawNext.mixer.dolbyCServiceBypass &&
    prev.mixer.auxIn1Level === rawNext.mixer.auxIn1Level &&
    prev.mixer.auxIn2Level === rawNext.mixer.auxIn2Level;

  const mixerSame = channelsSame && mixerScalarsSame;
  const nextMixer: MixerState = mixerSame
    ? prev.mixer
    : {
        ...rawNext.mixer,
        channels: nextChannels,
      };

  let tracksSame = prev.tracks.length === rawNext.tracks.length;
  let nextTracks = prev.tracks;
  if (!tracksSame) {
    nextTracks = rawNext.tracks.map(cloneTrack);
  } else {
    let copied: TrackState[] | null = null;
    for (let i = 0; i < rawNext.tracks.length; i++) {
      if (!trackEqual(prev.tracks[i], rawNext.tracks[i])) {
        if (!copied) copied = prev.tracks.slice();
        copied[i] = cloneTrack(rawNext.tracks[i]);
      }
    }
    if (copied) {
      tracksSame = false;
      nextTracks = copied;
    }
  }

  const recStatesSame = arrayShallowEqual(prev.trackRecStates, rawNext.trackRecStates);
  const nextRecStates = recStatesSame
    ? prev.trackRecStates
    : rawNext.trackRecStates
    ? [...rawNext.trackRecStates]
    : undefined;

  const routingSame = prev.universalRouting === reconciledRouting;

  const machineExtSame = deepValueEqual(prev.machineExtensions, rawNext.machineExtensions);
  const nextMachineExtensions = machineExtSame
    ? prev.machineExtensions
    : rawNext.machineExtensions
    ? clonePlainDeep(rawNext.machineExtensions)
    : undefined;

  const historySame =
    prev.history.length === rawNext.history.length &&
    (prev.history.length === 0 ||
      prev.history[prev.history.length - 1]?.id === rawNext.history[rawNext.history.length - 1]?.id);
  const nextHistory = historySame ? prev.history : rawNext.history.map((h) => ({ ...h }));

  const metaSame = shallowRecordEqual(prev.productionMetadata, rawNext.productionMetadata);
  const nextMeta = metaSame ? prev.productionMetadata : { ...rawNext.productionMetadata };

  const loopSame = deepValueEqual(prev.loop, rawNext.loop);
  const nextLoop = loopSame ? prev.loop : rawNext.loop ? { ...rawNext.loop } : undefined;

  const scalarSame =
    prev.id === rawNext.id &&
    prev.machineId === rawNext.machineId &&
    prev.cassetteId === rawNext.cassetteId &&
    prev.sampleRate === rawNext.sampleRate &&
    prev.recordingMode === rawNext.recordingMode &&
    prev.monitoringMode === rawNext.monitoringMode &&
    prev.fostexPhonesSource === rawNext.fostexPhonesSource &&
    prev.fostexMeterMode === rawNext.fostexMeterMode &&
    prev.auxReturnGain === rawNext.auxReturnGain &&
    prev.auxLoopback === rawNext.auxLoopback &&
    prev.phonesLevel === rawNext.phonesLevel;

  if (
    scalarSame &&
    transportSame &&
    mixerSame &&
    tracksSame &&
    recStatesSame &&
    routingSame &&
    machineExtSame &&
    historySame &&
    metaSame &&
    loopSame
  ) {
    return prev;
  }

  return {
    ...rawNext,
    transport: nextTransport,
    mixer: nextMixer,
    tracks: nextTracks,
    trackRecStates: nextRecStates,
    universalRouting: reconciledRouting,
    machineExtensions: nextMachineExtensions,
    history: nextHistory,
    productionMetadata: nextMeta,
    loop: nextLoop,
  };
}

/**
 * Produces an immutable React-facing snapshot from `AudioEngine.getSnapshot()`.
 * Clones mutable engine structures so subsequent in-place engine mutations can be
 * detected reliably during `reconcileUiSnapshot`.
 */
export function createUiSnapshot(raw: EngineUiSnapshot): EngineUiSnapshot {
  const clonedRouting = cloneUniversalRoutingConfig(raw.universalRouting);
  const clonedSession: CaseSession = {
    ...raw.session,
    transport: { ...raw.session.transport },
    mixer: {
      ...raw.session.mixer,
      channels: raw.session.mixer.channels.map(cloneChannel),
    },
    tracks: raw.session.tracks.map(cloneTrack),
    trackRecStates: raw.session.trackRecStates ? [...raw.session.trackRecStates] : undefined,
    universalRouting: clonedRouting,
    machineExtensions: raw.session.machineExtensions
      ? clonePlainDeep(raw.session.machineExtensions)
      : undefined,
    history: raw.session.history.map((h) => ({ ...h })),
    productionMetadata: { ...raw.session.productionMetadata },
    loop: raw.session.loop ? { ...raw.session.loop } : undefined,
  };

  return {
    ...raw,
    session: clonedSession,
    cassette: cloneCassette(raw.cassette),
    secondaryCassette: raw.secondaryCassette ? cloneCassette(raw.secondaryCassette) : raw.secondaryCassette,
    reelGeometry: { ...raw.reelGeometry },
    trackSignalActivity: cloneTrackActivity(raw.trackSignalActivity),
    telemetry: cloneTelemetry(raw.telemetry),
    audioInputDevices: cloneAudioInputDevices(raw.audioInputDevices),
    accessInserts: [...raw.accessInserts],
    universalRouting: clonedRouting,
    experimentalLabConfig: { ...raw.experimentalLabConfig },
    automation: clonePlainDeep(raw.automation),
    realtimeMixdown: { ...raw.realtimeMixdown },
    loop: { ...raw.loop },
  };
}

/**
 * Reconciles a new raw `EngineUiSnapshot` against the previous immutable React snapshot.
 * Unchanged sub-objects/arrays keep their exact previous references so `React.memo` and
 * `useMemo` dependents avoid redundant re-renders and recomputations.
 * Returns `prev` itself if no UI-observable field changed.
 */
export function reconcileUiSnapshot(
  prev: EngineUiSnapshot,
  rawNext: EngineUiSnapshot
): EngineUiSnapshot {
  const nextRouting = reconcileUniversalRouting(prev.universalRouting, rawNext.universalRouting);
  const routingSame = nextRouting === prev.universalRouting;

  const nextSession = reconcileSession(prev.session, rawNext.session, nextRouting);

  const cassetteSame = cassetteEqual(prev.cassette, rawNext.cassette);
  const nextCassette = cassetteSame ? prev.cassette : cloneCassette(rawNext.cassette);

  const secCassetteSame =
    prev.secondaryCassette === rawNext.secondaryCassette
      ? !rawNext.secondaryCassette || cassetteEqual(prev.secondaryCassette!, rawNext.secondaryCassette!)
      : Boolean(prev.secondaryCassette && rawNext.secondaryCassette) &&
        cassetteEqual(prev.secondaryCassette!, rawNext.secondaryCassette!);
  const nextSecondaryCassette = secCassetteSame
    ? prev.secondaryCassette
    : rawNext.secondaryCassette
    ? cloneCassette(rawNext.secondaryCassette)
    : rawNext.secondaryCassette;

  const reelSame = reelGeometryEqual(prev.reelGeometry, rawNext.reelGeometry);
  const nextReelGeometry = reelSame ? prev.reelGeometry : { ...rawNext.reelGeometry };

  const activitySame = trackActivityEqual(prev.trackSignalActivity, rawNext.trackSignalActivity);
  const nextTrackActivity = activitySame
    ? prev.trackSignalActivity
    : cloneTrackActivity(rawNext.trackSignalActivity);

  const nextTelemetry = reconcileTelemetry(prev.telemetry, rawNext.telemetry);

  const devicesSame = audioInputDevicesEqual(prev.audioInputDevices, rawNext.audioInputDevices);
  const nextDevices = devicesSame
    ? prev.audioInputDevices
    : cloneAudioInputDevices(rawNext.audioInputDevices);

  const accessSame = arrayShallowEqual(prev.accessInserts, rawNext.accessInserts);
  const nextAccess = accessSame ? prev.accessInserts : [...rawNext.accessInserts];

  const compatSame = compatibilityEqual(prev.cassetteCompatibility, rawNext.cassetteCompatibility);
  const nextCompat = compatSame ? prev.cassetteCompatibility : rawNext.cassetteCompatibility;
  const nextTransfers = compatSame ? prev.transferAvailability : rawNext.transferAvailability;

  const expLabSame = deepValueEqual(prev.experimentalLabConfig, rawNext.experimentalLabConfig);
  const nextExpLab = expLabSame ? prev.experimentalLabConfig : { ...rawNext.experimentalLabConfig };

  const headSame = deepValueEqual(prev.headCouplerSnapshot, rawNext.headCouplerSnapshot);
  const nextHead = headSame ? prev.headCouplerSnapshot : rawNext.headCouplerSnapshot;

  const autoSame = deepValueEqual(prev.automation, rawNext.automation);
  const nextAuto: CaseAutomationState = autoSame ? prev.automation : clonePlainDeep(rawNext.automation);

  const mixdownSame = shallowRecordEqual(prev.realtimeMixdown, rawNext.realtimeMixdown);
  const nextMixdown = mixdownSame ? prev.realtimeMixdown : { ...rawNext.realtimeMixdown };

  const loopSame = loopEqual(prev.loop, rawNext.loop);
  const nextLoop = loopSame ? prev.loop : { ...rawNext.loop };

  const hwSame = prev.hardwareConfig.identity.machineId === rawNext.hardwareConfig.identity.machineId;
  const nextHw = hwSame ? prev.hardwareConfig : rawNext.hardwareConfig;
  const nextProfile = hwSame ? prev.machineProfile : rawNext.machineProfile;
  const nextSigArch = hwSame ? prev.signalArchitecture : rawNext.signalArchitecture;

  const scalarsSame =
    prev.availablePhysicalInputs === rawNext.availablePhysicalInputs &&
    prev.externalSourceMode === rawNext.externalSourceMode &&
    prev.micConnected === rawNext.micConnected &&
    prev.micPermissionState === rawNext.micPermissionState &&
    prev.hasEnumeratedAudioDevices === rawNext.hasEnumeratedAudioDevices &&
    prev.pedalArmed === rawNext.pedalArmed &&
    prev.auxReturnGain === rawNext.auxReturnGain &&
    prev.auxLoopback === rawNext.auxLoopback &&
    prev.phonesLevel === rawNext.phonesLevel &&
    prev.audioBackend === rawNext.audioBackend &&
    prev.deviceSampleRate === rawNext.deviceSampleRate &&
    prev.projectSampleRate === rawNext.projectSampleRate &&
    prev.srcActive === rawNext.srcActive &&
    prev.sampleRateMismatchWarning === rawNext.sampleRateMismatchWarning &&
    prev.pcmBitDepth === rawNext.pcmBitDepth &&
    prev.workletError === rawNext.workletError &&
    prev.audioInputError === rawNext.audioInputError &&
    prev.loopError === rawNext.loopError &&
    prev.availableMaterialMeters === rawNext.availableMaterialMeters &&
    prev.performanceProfile === rawNext.performanceProfile &&
    prev.performanceInstrumentationEnabled === rawNext.performanceInstrumentationEnabled;

  if (
    scalarsSame &&
    hwSame &&
    routingSame &&
    nextSession === prev.session &&
    cassetteSame &&
    secCassetteSame &&
    reelSame &&
    activitySame &&
    nextTelemetry === prev.telemetry &&
    devicesSame &&
    accessSame &&
    compatSame &&
    expLabSame &&
    headSame &&
    autoSame &&
    mixdownSame &&
    loopSame
  ) {
    return prev;
  }

  return {
    ...rawNext,
    session: nextSession,
    cassette: nextCassette,
    secondaryCassette: nextSecondaryCassette,
    reelGeometry: nextReelGeometry,
    trackSignalActivity: nextTrackActivity,
    telemetry: nextTelemetry,
    audioInputDevices: nextDevices,
    accessInserts: nextAccess,
    universalRouting: nextRouting,
    machineProfile: nextProfile,
    hardwareConfig: nextHw,
    signalArchitecture: nextSigArch,
    cassetteCompatibility: nextCompat,
    transferAvailability: nextTransfers,
    experimentalLabConfig: nextExpLab,
    headCouplerSnapshot: nextHead,
    automation: nextAuto,
    realtimeMixdown: nextMixdown,
    loop: nextLoop,
  };
}

/**
 * Selectively patches ONLY channelOverloadLeds when overload LEDs transition in live telemetry,
 * without calling `engine.getSnapshot()` or disturbing unrelated slices.
 */
export function patchSnapshotOverloadLeds(
  prev: EngineUiSnapshot,
  nextLeds: readonly boolean[]
): EngineUiSnapshot {
  if (arrayShallowEqual(prev.telemetry.channelOverloadLeds, nextLeds)) {
    return prev;
  }
  return {
    ...prev,
    telemetry: {
      ...prev.telemetry,
      channelOverloadLeds: [...nextLeds],
    },
  };
}

/**
 * Selectively patches ONLY transport snapshot, reel geometry, and overload LEDs when
 * transport state transitions (e.g. STARTING -> PLAY -> PAUSE) without rebuilding the full snapshot.
 */
export function patchSnapshotLiveTransport(
  prev: EngineUiSnapshot,
  live: EngineLiveTelemetry
): EngineUiSnapshot {
  const transportSame = transportEqual(prev.session.transport, live.transport);
  const reelSame = reelGeometryEqual(prev.reelGeometry, live.reelGeometry);
  const overloadSame = arrayShallowEqual(
    prev.telemetry.channelOverloadLeds,
    live.telemetry.channelOverloadLeds
  );
  if (transportSame && reelSame && overloadSame) {
    return prev;
  }
  return {
    ...prev,
    session: transportSame
      ? prev.session
      : {
          ...prev.session,
          transport: { ...live.transport },
        },
    reelGeometry: reelSame ? prev.reelGeometry : { ...live.reelGeometry },
    telemetry: overloadSame
      ? prev.telemetry
      : {
          ...prev.telemetry,
          channelOverloadLeds: [...live.telemetry.channelOverloadLeds],
        },
  };
}
