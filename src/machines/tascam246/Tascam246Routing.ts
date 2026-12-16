import type { ChannelMixerState } from '../../session/Session';
import { isExternalChannelInput, RecordingMode } from '../Machine';
import type { RoutingValidationResult, TrackRecordSource } from '../tascam244/Tascam244Routing';

export function getChannelPgmAssign(ch: ChannelMixerState): [boolean, boolean, boolean, boolean] {
  if (Array.isArray(ch.pgmAssign) && ch.pgmAssign.length >= 4) {
    return [
      Boolean(ch.pgmAssign[0]),
      Boolean(ch.pgmAssign[1]),
      Boolean(ch.pgmAssign[2]),
      Boolean(ch.pgmAssign[3]),
    ];
  }
  return [
    ch.busLAssign === 1,
    ch.busRAssign === 2,
    ch.busLAssign === 3,
    ch.busRAssign === 4,
  ];
}

/**
 * Resolución auténtica del enrutamiento de grabación TASCAM 246 (6 canales -> 4 pistas PGM):
 *  - Modo PGM / SYNC:
 *      Cada uno de los 6 canales dispone de 4 pulsadores independientes PGM 1..PGM 4.
 *      Ley de paneo impar/par: PAN izquierda alimenta buses impares (PGM 1 y 3),
 *      PAN derecha alimenta buses pares (PGM 2 y 4).
 *      Permite grabar de 1 a 4 pistas simultáneamente combinando canales 1..6.
 *  - Modo DIRECT 4 CH:
 *      Canales 1–4 directos 1->1, 2->2, 3->3, 4->4 (máx. min(4, availablePhysicalInputs)).
 */
export function resolveTascam246RecordingRouting(
  mode: RecordingMode,
  channels: readonly ChannelMixerState[],
  availablePhysicalInputs: number
): RoutingValidationResult {
  if (mode === 'four-channel') {
    const effectiveMax = Math.max(0, Math.min(4, Math.floor(availablePhysicalInputs)));
    if (effectiveMax === 0) {
      return {
        valid: false,
        error: 'No hay entradas físicas disponibles para grabar en modo 4 CH REC.',
        assignments: [],
        armedTrackIndices: [],
      };
    }

    const assignments: TrackRecordSource[] = [];
    const armedTrackIndices: Array<0 | 1 | 2 | 3> = [];

    for (let i = 0; i < 4 && i < channels.length; i++) {
      const idx = i as 0 | 1 | 2 | 3;
      const ch = channels[idx];
      if (
        isExternalChannelInput(ch.inputSelect) &&
        ch.recArmed !== false &&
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

    return {
      valid: true,
      assignments,
      armedTrackIndices,
    };
  }

  // Modo matriz de buses PGM 1..4 del TASCAM 246 (hasta 4 pistas simultáneas)
  const trackContributors: [number[], number[], number[], number[]] = [[], [], [], []];
  let activeExternalInputs = 0;

  for (let i = 0; i < channels.length; i++) {
    const ch = channels[i];
    if (ch.inputSelect === 'off' || ch.recArmed === false) continue;

    const pgm = getChannelPgmAssign(ch);
    let assignedAny = false;
    for (let t = 0; t < 4; t++) {
      if (pgm[t]) {
        trackContributors[t].push(i);
        assignedAny = true;
      }
    }
    if (assignedAny && isExternalChannelInput(ch.inputSelect)) {
      activeExternalInputs++;
    }
  }

  const effectiveExternalCap = Math.max(0, Math.floor(availablePhysicalInputs));
  if (activeExternalInputs > effectiveExternalCap) {
    return {
      valid: false,
      error: `El hardware actual solo expone ${availablePhysicalInputs} entrada(s) física(s); no pueden capturarse ${activeExternalInputs} entradas externas simultáneas.`,
      assignments: [],
      armedTrackIndices: [],
    };
  }

  const assignments: TrackRecordSource[] = [];
  const armedTrackIndices: Array<0 | 1 | 2 | 3> = [];

  for (let t = 0; t < 4; t++) {
    if (trackContributors[t].length === 0) continue;
    const trackIdx = t as 0 | 1 | 2 | 3;
    assignments.push({
      trackIndex: trackIdx,
      sourceType: t === 0 || t === 2 ? 'bus-l' : 'bus-r',
      contributingChannels: trackContributors[t],
    });
    armedTrackIndices.push(trackIdx);
  }

  return {
    valid: true,
    assignments,
    armedTrackIndices,
  };
}
