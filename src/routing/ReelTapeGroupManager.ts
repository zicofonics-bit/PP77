import {
  DEFAULT_REEL_TAPE_PARAMS,
  ReelTapeMachinesParams,
} from '../dsp/effects/ReelTapeMachinesProcessor';
import {
  ProcessorRackSlotConfig,
  UniversalRoutingGraphConfig,
} from './UniversalRoutingTypes';

export const REEL_TAPE_PROCESSOR_TYPE = 'case-reel-tape';

export const REEL_TAPE_MAX_GROUPS = 8;

/**
 * Exact 12 shared parameters synchronized across VTM-style 8-group linking.
 * `mix`, `bypassed`, `hissAutomute`, and `vuBallistics` remain independent per instance.
 */
export const REEL_TAPE_GROUPED_PARAM_KEYS: ReadonlyArray<keyof ReelTapeMachinesParams> = [
  'machine',
  'tapeType',
  'speed',
  'bias',
  'inputGainDb',
  'outputGainDb',
  'ioLink',
  'calibrationDb',
  'calibrationType',
  'bassAlignmentDb',
  'wowFlutterPct',
  'noiseReductionDb',
];

function clampGainDb(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.max(-24, Math.min(24, Math.round(v * 100) / 100));
}

export function extractReelTapeGroupedParams(
  params: Record<string, number>
): Record<string, number> {
  const out: Record<string, number> = {};
  for (let i = 0; i < REEL_TAPE_GROUPED_PARAM_KEYS.length; i++) {
    const key = REEL_TAPE_GROUPED_PARAM_KEYS[i];
    const val = params[key];
    out[key] =
      typeof val === 'number' && Number.isFinite(val)
        ? val
        : DEFAULT_REEL_TAPE_PARAMS[key];
  }
  return out;
}

export function getReelTapeGroupMemberSlots(
  config: UniversalRoutingGraphConfig,
  groupId: number,
  excludeSlotId?: string
): ProcessorRackSlotConfig[] {
  const g = Math.round(groupId);
  if (g < 1 || g > REEL_TAPE_MAX_GROUPS) return [];
  const members: ProcessorRackSlotConfig[] = [];
  for (let i = 0; i < config.processorSlots.length; i++) {
    const s = config.processorSlots[i];
    if (s.processorType !== REEL_TAPE_PROCESSOR_TYPE) continue;
    if (excludeSlotId && s.id === excludeSlotId) continue;
    const sg = Math.round(s.params.groupId ?? 0);
    if (sg === g) {
      members.push(s);
    }
  }
  return members;
}

export function listOccupiedReelTapeGroups(
  config: UniversalRoutingGraphConfig
): Map<number, number> {
  const counts = new Map<number, number>();
  for (let i = 0; i < config.processorSlots.length; i++) {
    const s = config.processorSlots[i];
    if (s.processorType !== REEL_TAPE_PROCESSOR_TYPE) continue;
    const g = Math.round(s.params.groupId ?? 0);
    if (g >= 1 && g <= REEL_TAPE_MAX_GROUPS) {
      counts.set(g, (counts.get(g) ?? 0) + 1);
    }
  }
  return counts;
}

export interface ReelTapePatchResult {
  /** All slot IDs whose parameters/bypass state were updated (target + any linked group peers). */
  updatedSlotIds: string[];
}

/**
 * Applies a parameter / bypass / group assignment patch to a `case-reel-tape` slot
 * inside `config` (mutating `config` in place) while enforcing exact VTM 8-group rules & I/O Link:
 * - Ungrouped (0): independent parameters.
 * - Joining an empty group (1..8 with no other members): group adopts this slot's parameters.
 * - Joining an occupied group (1..8 with >= 1 other member): saves previous independent parameters
 *   into `reelTapeIndependentBackup` (if coming from group 0) and adopts the group's parameters.
 * - Leaving a group back to 0: restores saved `reelTapeIndependentBackup` parameters if available.
 * - Updating any of the 12 grouped parameters on a grouped slot propagates to all group members.
 * - `I/O Link` inversely adjusts Input/Output gains (clamped to [-24, +24] dB).
 */
export function applyReelTapeSlotPatch(
  config: UniversalRoutingGraphConfig,
  slotId: string,
  patch: Record<string, number>,
  bypassed?: boolean
): ReelTapePatchResult {
  const slot = config.processorSlots.find((s) => s.id === slotId);
  if (!slot) return { updatedSlotIds: [] };

  if (bypassed !== undefined) {
    slot.bypassed = bypassed;
  }

  if (slot.processorType !== REEL_TAPE_PROCESSOR_TYPE) {
    slot.params = { ...slot.params, ...patch };
    return { updatedSlotIds: [slotId] };
  }

  if (!config.reelTapeGroups) {
    config.reelTapeGroups = {};
  }

  const updatedSet = new Set<string>([slotId]);
  const prevGroup = Math.max(
    0,
    Math.min(REEL_TAPE_MAX_GROUPS, Math.round(slot.params.groupId ?? 0))
  );

  // 1. Handle Group Assignment transitions cleanly before applying remaining param edits
  const hasGroupChange = typeof patch.groupId === 'number' && Number.isFinite(patch.groupId);
  if (hasGroupChange) {
    const nextGroup = Math.max(
      0,
      Math.min(REEL_TAPE_MAX_GROUPS, Math.round(patch.groupId))
    );

    if (nextGroup !== prevGroup) {
      if (nextGroup === 0) {
        // Leaving group -> restore backed-up independent parameters if present
        if (slot.reelTapeIndependentBackup) {
          slot.params = {
            ...slot.params,
            ...slot.reelTapeIndependentBackup,
            groupId: 0,
          };
          delete slot.reelTapeIndependentBackup;
        } else {
          slot.params = { ...slot.params, groupId: 0 };
        }
      } else {
        const peers = getReelTapeGroupMemberSlots(config, nextGroup, slotId);
        const groupKey = String(nextGroup);
        if (peers.length === 0) {
          // Joining an EMPTY group: if currently ungrouped, preserve no stale backup;
          // if switching from an occupied group, preserve existing ungrouped backup for later ungrouping.
          if (prevGroup === 0) {
            delete slot.reelTapeIndependentBackup;
          }
          const adopted = extractReelTapeGroupedParams(slot.params);
          config.reelTapeGroups[groupKey] = adopted;
          slot.params = { ...slot.params, groupId: nextGroup };
        } else {
          // Joining an OCCUPIED group: back up current independent params (if ungrouped), adopt group's params
          if (prevGroup === 0) {
            slot.reelTapeIndependentBackup = extractReelTapeGroupedParams(slot.params);
          }
          const groupSnapshot =
            config.reelTapeGroups[groupKey] ?? extractReelTapeGroupedParams(peers[0].params);
          config.reelTapeGroups[groupKey] = { ...groupSnapshot };
          slot.params = {
            ...slot.params,
            ...groupSnapshot,
            groupId: nextGroup,
          };
        }
      }

      // Clean up vacated group snapshot if no members remain
      if (prevGroup >= 1 && prevGroup <= REEL_TAPE_MAX_GROUPS) {
        const remaining = getReelTapeGroupMemberSlots(config, prevGroup, slotId);
        if (remaining.length === 0) {
          delete config.reelTapeGroups[String(prevGroup)];
        }
      }
    }
  }

  // 2. Apply non-group parameter edits with inverse I/O Link handling
  const cleanPatch: Record<string, number> = {};
  for (const k in patch) {
    if (k === 'groupId') continue;
    const v = patch[k];
    if (typeof v === 'number' && Number.isFinite(v)) {
      cleanPatch[k] = v;
    }
  }

  const prevInput = slot.params.inputGainDb ?? DEFAULT_REEL_TAPE_PARAMS.inputGainDb;
  const prevOutput = slot.params.outputGainDb ?? DEFAULT_REEL_TAPE_PARAMS.outputGainDb;
  const nextIoLink =
    cleanPatch.ioLink !== undefined
      ? cleanPatch.ioLink >= 0.5
      : (slot.params.ioLink ?? DEFAULT_REEL_TAPE_PARAMS.ioLink) >= 0.5;

  if (nextIoLink) {
    const hasIn = cleanPatch.inputGainDb !== undefined;
    const hasOut = cleanPatch.outputGainDb !== undefined;
    if (hasIn && !hasOut) {
      const nextIn = clampGainDb(cleanPatch.inputGainDb);
      const delta = nextIn - prevInput;
      cleanPatch.inputGainDb = nextIn;
      cleanPatch.outputGainDb = clampGainDb(prevOutput - delta);
    } else if (hasOut && !hasIn) {
      const nextOut = clampGainDb(cleanPatch.outputGainDb);
      const delta = nextOut - prevOutput;
      cleanPatch.outputGainDb = nextOut;
      cleanPatch.inputGainDb = clampGainDb(prevInput - delta);
    }
  }

  if (Object.keys(cleanPatch).length > 0) {
    slot.params = { ...slot.params, ...cleanPatch };
  }

  // 3. Propagate any changed grouped parameters across active group members
  const activeGroup = Math.max(
    0,
    Math.min(REEL_TAPE_MAX_GROUPS, Math.round(slot.params.groupId ?? 0))
  );
  if (activeGroup >= 1 && activeGroup <= REEL_TAPE_MAX_GROUPS) {
    const groupKey = String(activeGroup);
    const updatedGroupedValues = extractReelTapeGroupedParams(slot.params);
    config.reelTapeGroups[groupKey] = updatedGroupedValues;

    const groupedDelta: Record<string, number> = {};
    let hasGroupedEdit = false;
    for (let i = 0; i < REEL_TAPE_GROUPED_PARAM_KEYS.length; i++) {
      const key = REEL_TAPE_GROUPED_PARAM_KEYS[i];
      if (cleanPatch[key] !== undefined) {
        groupedDelta[key] = updatedGroupedValues[key];
        hasGroupedEdit = true;
      }
    }

    if (hasGroupedEdit) {
      const peers = getReelTapeGroupMemberSlots(config, activeGroup, slotId);
      for (let i = 0; i < peers.length; i++) {
        const peer = peers[i];
        peer.params = {
          ...peer.params,
          ...groupedDelta,
          groupId: activeGroup,
        };
        updatedSet.add(peer.id);
      }
    }
  }

  return { updatedSlotIds: Array.from(updatedSet) };
}
