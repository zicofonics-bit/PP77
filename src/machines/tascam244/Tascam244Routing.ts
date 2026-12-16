import { isExternalChannelInput, RecordingMode } from '../Machine';
import type { ChannelMixerState } from '../../session/Session';

export interface TrackRecordSource {
  trackIndex: 0 | 1 | 2 | 3; // physical tape track 1..4
  sourceType: 'bus-l' | 'bus-r' | 'direct';
  contributingChannels: number[]; // channel indices 0..3
}

export interface RoutingValidationResult {
  valid: boolean;
  error?: string;
  assignments: TrackRecordSource[];
  armedTrackIndices: Array<0 | 1 | 2 | 3>;
}

/**
 * Enforces authentic TASCAM 244 recording routing (Spec 7.1 & 7.2):
 * - SYNC mode:
 *     BUS L -> Track 1 (idx 0) OR Track 3 (idx 2) — never both!
 *     BUS R -> Track 2 (idx 1) OR Track 4 (idx 3) — never both!
 *     Maximum 2 tracks armed simultaneously.
 * - 4 CH REC mode:
 *     Direct 1->1, 2->2, 3->3, 4->4 (bypasses L/R PAN bus).
 *     Up to min(4, availablePhysicalInputs) simultaneous tracks.
 */
export function resolveRecordingRouting(
  mode: RecordingMode,
  channels: readonly ChannelMixerState[],
  availablePhysicalInputs: number
): RoutingValidationResult {
  if (mode === 'four-channel') {
    const effectiveMax = Math.max(0, Math.min(4, Math.floor(availablePhysicalInputs)));
    const assignments: TrackRecordSource[] = [];
    const armedTrackIndices: Array<0 | 1 | 2 | 3> = [];

    for (let i = 0; i < 4; i++) {
      const idx = i as 0 | 1 | 2 | 3;
      if (
        isExternalChannelInput(channels[idx].inputSelect) &&
        channels[idx].recArmed !== false &&
        armedTrackIndices.length < effectiveMax
      ) {
        assignments.push({
          trackIndex: idx,
          sourceType: 'direct',
          contributingChannels: [idx],
        });
        armedTrackIndices.push(idx);
      }
    }

    if (effectiveMax === 0) {
      return {
        valid: false,
        error: 'No hay entradas físicas disponibles para grabar en modo 4 CH REC.',
        assignments: [],
        armedTrackIndices: [],
      };
    }

    return {
      valid: true,
      assignments,
      armedTrackIndices,
    };
  }

  // SYNC mode (Spec 7.1)
  const busLTargets = new Set<1 | 3>();
  const busRTargets = new Set<2 | 4>();
  const busLChannels: number[] = [];
  const busRChannels: number[] = [];

  for (let i = 0; i < 4; i++) {
    const ch = channels[i];
    if (ch.inputSelect === 'off' || ch.recArmed === false) continue;
    if (ch.busLAssign !== 'off') {
      busLTargets.add(ch.busLAssign);
      busLChannels.push(i);
    }
    if (ch.busRAssign !== 'off') {
      busRTargets.add(ch.busRAssign);
      busRChannels.push(i);
    }
  }

  if (busLTargets.size > 1) {
    return {
      valid: false,
      error: 'Asignación incompatible en BUS L: solo puede grabar en Pista 1 o Pista 3, nunca en ambas simultáneamente.',
      assignments: [],
      armedTrackIndices: [],
    };
  }

  if (busRTargets.size > 1) {
    return {
      valid: false,
      error: 'Asignación incompatible en BUS R: solo puede grabar en Pista 2 o Pista 4, nunca en ambas simultáneamente.',
      assignments: [],
      armedTrackIndices: [],
    };
  }

  const assignments: TrackRecordSource[] = [];
  const armedTrackIndices: Array<0 | 1 | 2 | 3> = [];

  if (busLTargets.size === 1) {
    const targetTrack = Array.from(busLTargets)[0];
    const trackIdx = (targetTrack - 1) as 0 | 2;
    assignments.push({
      trackIndex: trackIdx,
      sourceType: 'bus-l',
      contributingChannels: busLChannels,
    });
    armedTrackIndices.push(trackIdx);
  }

  if (busRTargets.size === 1) {
    const targetTrack = Array.from(busRTargets)[0];
    const trackIdx = (targetTrack - 1) as 1 | 3;
    assignments.push({
      trackIndex: trackIdx,
      sourceType: 'bus-r',
      contributingChannels: busRChannels,
    });
    armedTrackIndices.push(trackIdx);
  }

  // Enforce machine sync limit (2) and available physical inputs (Spec 7.3)
  const effectiveMax = Math.max(0, Math.min(2, Math.floor(availablePhysicalInputs)));
  if (armedTrackIndices.length > effectiveMax) {
    return {
      valid: false,
      error: `El hardware actual solo expone ${availablePhysicalInputs} entrada(s) física(s); no pueden grabarse ${armedTrackIndices.length} pistas simultáneas.`,
      assignments: [],
      armedTrackIndices: [],
    };
  }

  return {
    valid: true,
    assignments,
    armedTrackIndices,
  };
}

/**
 * Checks whether a single channel's bus toggle is compatible with the other channels
 * in SYNC mode before applying it in the UI or session state.
 */
export function canAssignChannelToBus(
  channels: readonly ChannelMixerState[],
  channelIndex: number,
  bus: 'L' | 'R',
  targetTrack: 'off' | 1 | 2 | 3 | 4
): { allowed: boolean; reason?: string } {
  if (targetTrack === 'off') return { allowed: true };

  if (bus === 'L' && targetTrack !== 1 && targetTrack !== 3) {
    return { allowed: false, reason: 'BUS L solo puede asignarse a Pista 1 o Pista 3.' };
  }
  if (bus === 'R' && targetTrack !== 2 && targetTrack !== 4) {
    return { allowed: false, reason: 'BUS R solo puede asignarse a Pista 2 o Pista 4.' };
  }

  for (let i = 0; i < 4; i++) {
    if (i === channelIndex) continue;
    const other = channels[i];
    if (other.inputSelect === 'off' || other.recArmed === false) continue;
    if (bus === 'L' && other.busLAssign !== 'off' && other.busLAssign !== targetTrack) {
      return {
        allowed: false,
        reason: `Conflicto en BUS L: el Canal ${i + 1} ya asignó BUS L a Pista ${other.busLAssign}.`,
      };
    }
    if (bus === 'R' && other.busRAssign !== 'off' && other.busRAssign !== targetTrack) {
      return {
        allowed: false,
        reason: `Conflicto en BUS R: el Canal ${i + 1} ya asignó BUS R a Pista ${other.busRAssign}.`,
      };
    }
  }

  return { allowed: true };
}
