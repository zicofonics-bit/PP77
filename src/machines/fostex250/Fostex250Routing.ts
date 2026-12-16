import type { ChannelMixerState } from '../../session/Session';
import {
  ChannelBusAssignGroup,
  isExternalChannelInput,
  RecordingMode,
  TrackRecordState,
} from '../Machine';
import type { RoutingValidationResult, TrackRecordSource } from '../tascam244/Tascam244Routing';

/**
 * Resuelve la posición del selector de asignación 1-2 / OFF / 3-4 del Fostex 250.
 */
export function getFostexChannelBusGroup(ch: ChannelMixerState): ChannelBusAssignGroup {
  if (ch.busAssignGroup === '1-2' || ch.busAssignGroup === 'off' || ch.busAssignGroup === '3-4') {
    return ch.busAssignGroup;
  }
  if (Array.isArray(ch.pgmAssign) && ch.pgmAssign.length >= 4) {
    if (ch.pgmAssign[0] || ch.pgmAssign[1]) return '1-2';
    if (ch.pgmAssign[2] || ch.pgmAssign[3]) return '3-4';
    return 'off';
  }
  if (ch.busLAssign === 1 || ch.busRAssign === 2) return '1-2';
  if (ch.busLAssign === 3 || ch.busRAssign === 4) return '3-4';
  return 'off';
}

/**
 * Traduce el grupo 1-2 / OFF / 3-4 del Fostex 250 a la máscara booleana [bus1, bus2, bus3, bus4].
 * La distribución fina según PAN (impar izquierda / par derecha / ambos en centro) se ejecuta
 * continuamente en muestra dentro de Tascam244DspKernel.
 */
export function resolveFostexBusMaskForChannel(ch: ChannelMixerState): [boolean, boolean, boolean, boolean] {
  const group = getFostexChannelBusGroup(ch);
  if (group === '1-2') return [true, true, false, false];
  if (group === '3-4') return [false, false, true, true];
  return [false, false, false, false];
}

/**
 * Detecta y evita realimentación involuntaria directa:
 * Un canal en posición TAPE reproduce la pista N; si su DIRECT OUT vuelve a RECORD IN
 * de la misma pista N se produciría un bucle de realimentación cerrado.
 */
export function wouldCauseFostexDirectFeedback(
  channel: ChannelMixerState,
  targetTrackIndex: 0 | 1 | 2 | 3
): boolean {
  const channelIndex = channel.id - 1;
  return channelIndex === targetTrackIndex && channel.inputSelect === 'tape';
}

/**
 * Resolución histórica del enrutamiento de grabación del Fostex 250 Multitracker (1981):
 *  - 4 canales de mezclador -> 4 buses de asignación de grabación (1-2 / OFF / 3-4 con PAN).
 *  - Cada canal dispone además de DIRECT OUT (post-fader, post-EQ, pre-PAN) conectable a RECORD IN
 *    de su pista correspondiente (bloqueando bucle directo cuando el canal está en TAPE).
 *  - Grabación simultánea de hasta 4 pistas independientes según su estado (SAFE / RECORD READY / RECORD)
 *    o asignación activa cuando no se pasan estados de pista explícitos.
 */
export function resolveFostex250RecordingRouting(
  _mode: RecordingMode,
  channels: readonly ChannelMixerState[],
  availablePhysicalInputs: number,
  trackRecStates?: readonly TrackRecordState[]
): RoutingValidationResult {
  const trackContributors: [number[], number[], number[], number[]] = [[], [], [], []];
  const directTrackTargets: [boolean, boolean, boolean, boolean] = [false, false, false, false];
  let externalSourcesNeeded = 0;

  for (let i = 0; i < 4 && i < channels.length; i++) {
    const ch = channels[i];
    if (ch.inputSelect === 'off') continue;
    const isExt = isExternalChannelInput(ch.inputSelect);

    // 1. DIRECT OUT -> RECORD IN (post-fader, post-EQ, pre-PAN/bus)
    if (ch.directOutToRecordIn) {
      if (!wouldCauseFostexDirectFeedback(ch, i as 0 | 1 | 2 | 3)) {
        directTrackTargets[i] = true;
        if (!trackContributors[i].includes(i)) {
          trackContributors[i].push(i);
        }
        if (isExt) {
          externalSourcesNeeded++;
        }
      }
      continue;
    }

    // 2. Matriz 1-2 / OFF / 3-4 + PAN (impar izquierda / par derecha / ambos centro)
    const group = getFostexChannelBusGroup(ch);
    if (group === 'off') continue;

    let contributedBus = false;
    if (group === '1-2') {
      // Pan <= 0.98 alimenta bus impar (1); Pan >= -0.98 alimenta bus par (2)
      if (ch.pan <= 0.98) {
        trackContributors[0].push(i);
        contributedBus = true;
      }
      if (ch.pan >= -0.98) {
        trackContributors[1].push(i);
        contributedBus = true;
      }
    } else if (group === '3-4') {
      if (ch.pan <= 0.98) {
        trackContributors[2].push(i);
        contributedBus = true;
      }
      if (ch.pan >= -0.98) {
        trackContributors[3].push(i);
        contributedBus = true;
      }
    }

    if (contributedBus && isExt) {
      externalSourcesNeeded++;
    }
  }

  const effectiveExternalCap = Math.max(0, Math.floor(availablePhysicalInputs));
  if (trackRecStates) {
    // Contar solo las entradas externas que alimentan pistas efectivamente preparadas/grabando
    let armedExternalContributors = 0;
    const countedExtCh = new Set<number>();
    for (let t = 0; t < 4; t++) {
      if (trackRecStates[t] === 'safe') continue;
      for (const chIdx of trackContributors[t]) {
        if (!countedExtCh.has(chIdx) && isExternalChannelInput(channels[chIdx].inputSelect)) {
          countedExtCh.add(chIdx);
          armedExternalContributors++;
        }
      }
    }
    if (armedExternalContributors > effectiveExternalCap) {
      return {
        valid: false,
        error: `El hardware actual solo expone ${availablePhysicalInputs} entrada(s) física(s); no pueden capturarse ${armedExternalContributors} entradas externas simultáneas.`,
        assignments: [],
        armedTrackIndices: [],
      };
    }
  } else if (externalSourcesNeeded > effectiveExternalCap) {
    return {
      valid: false,
      error: `El hardware actual solo expone ${availablePhysicalInputs} entrada(s) física(s); no pueden capturarse ${externalSourcesNeeded} entradas externas simultáneas.`,
      assignments: [],
      armedTrackIndices: [],
    };
  }

  const assignments: TrackRecordSource[] = [];
  const armedTrackIndices: Array<0 | 1 | 2 | 3> = [];

  for (let t = 0; t < 4; t++) {
    const trackIdx = t as 0 | 1 | 2 | 3;
    const recState = trackRecStates?.[t];
    if (recState === 'safe') continue;

    // Si hay máquina de estados por pista explícita y la pista está en RECORD READY o RECORD,
    // queda armada incluso para borrado silencioso si el bus/direct está en blanco o con fuente asignada.
    const hasSignalRoute = trackContributors[t].length > 0;
    const explicitlyArmed = recState === 'record-ready' || recState === 'record';
    if (!explicitlyArmed && !hasSignalRoute) continue;

    // Si se usa recArmed === false en ausencia de máquina de estados, respetarlo:
    if (!explicitlyArmed && trackContributors[t].every((c) => channels[c].recArmed === false)) {
      continue;
    }

    assignments.push({
      trackIndex: trackIdx,
      sourceType: directTrackTargets[t] ? 'direct' : t === 0 || t === 2 ? 'bus-l' : 'bus-r',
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
