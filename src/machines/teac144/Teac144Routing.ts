import { RecordingMode } from '../Machine';
import type { ChannelMixerState } from '../../session/Session';
import type { RoutingValidationResult, TrackRecordSource } from '../tascam244/Tascam244Routing';

/**
 * Enforces authentic TEAC 144 Portastudio recording routing:
 * - No 4-CH REC direct mode exists on the 144; only buss-assigned SYNC recording
 *   via L/R track assignment switches (BUS L -> Track 1 or 3; BUS R -> Track 2 or 4).
 * - Hard limit of at most 2 simultaneous recordable tracks even if an external or
 *   programmatic caller attempts to request 'four-channel' or >2 inputs.
 */
export function resolveTeac144RecordingRouting(
  mode: RecordingMode,
  channels: readonly ChannelMixerState[],
  availablePhysicalInputs: number
): RoutingValidationResult {
  if (mode === 'four-channel') {
    return {
      valid: false,
      error: 'El CATE 144 no dispone de modo 4-CH REC simultáneo; solo permite grabar hasta 2 pistas simultáneas mediante BUS L/R.',
      assignments: [],
      armedTrackIndices: [],
    };
  }

  const busLTargets = new Set<1 | 3>();
  const busRTargets = new Set<2 | 4>();
  const busLChannels: number[] = [];
  const busRChannels: number[] = [];

  for (let i = 0; i < 4; i++) {
    const ch = channels[i];
    if (ch.inputSelect === 'off' || ch.recArmed === false) continue;
    if (ch.busLAssign !== 'off') {
      if (ch.busLAssign !== 1 && ch.busLAssign !== 3) {
        return {
          valid: false,
          error: `Asignación incompatible en CATE 144 BUS L: solo puede grabar en Pista 1 o Pista 3 (recibido Pista ${ch.busLAssign}).`,
          assignments: [],
          armedTrackIndices: [],
        };
      }
      busLTargets.add(ch.busLAssign);
      busLChannels.push(i);
    }
    if (ch.busRAssign !== 'off') {
      if (ch.busRAssign !== 2 && ch.busRAssign !== 4) {
        return {
          valid: false,
          error: `Asignación incompatible en CATE 144 BUS R: solo puede grabar en Pista 2 o Pista 4 (recibido Pista ${ch.busRAssign}).`,
          assignments: [],
          armedTrackIndices: [],
        };
      }
      busRTargets.add(ch.busRAssign);
      busRChannels.push(i);
    }
  }

  if (busLTargets.size > 1) {
    return {
      valid: false,
      error: 'Asignación incompatible en BUS L (CATE 144): solo puede grabar en Pista 1 o Pista 3, nunca en ambas simultáneamente.',
      assignments: [],
      armedTrackIndices: [],
    };
  }

  if (busRTargets.size > 1) {
    return {
      valid: false,
      error: 'Asignación incompatible en BUS R (CATE 144): solo puede grabar en Pista 2 o Pista 4, nunca en ambas simultáneamente.',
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

  const effectiveMax = Math.max(0, Math.min(2, Math.floor(availablePhysicalInputs)));
  if (armedTrackIndices.length > effectiveMax) {
    return {
      valid: false,
      error: `El CATE 144 solo admite hasta ${effectiveMax} pista(s) grabada(s) simultáneamente con las entradas físicas disponibles.`,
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
