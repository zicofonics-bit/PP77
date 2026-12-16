import { MachineCapabilityProfile } from '../machines/Machine';
import {
  cloneUniversalRoutingConfig,
  RoutingConnection,
  UniversalRoutingGraphConfig,
} from './UniversalRoutingTypes';

export interface ConnectionValidationResult {
  valid: boolean;
  reason?: string;
}

export interface GraphSanitizeResult {
  config: UniversalRoutingGraphConfig;
  warnings: string[];
}

function buildKnownNodeIds(
  profile: MachineCapabilityProfile,
  config: UniversalRoutingGraphConfig
): Set<string> {
  const ids = new Set<string>([
    'machine-aux-send',
    'master-bus',
    'output-line',
    'output-phones',
    'output-offline-render',
  ]);
  if (profile.machineBuses.some((b) => b.id === 'machine-aux-bus-2')) {
    ids.add('machine-aux-2-send');
  }
  for (let ch = 1; ch <= profile.channelCount; ch++) {
    ids.add(`in-${ch}`);
    ids.add(`ch-${ch}`);
  }
  for (let t = 1; t <= profile.trackCount; t++) {
    ids.add(`tape-${t}`);
  }
  for (const ip of profile.insertionPoints) {
    if (ip.availableInSignalPath) ids.add(ip.id);
  }
  for (const b of config.buses) ids.add(b.id);
  for (const r of config.returns) ids.add(r.id);
  return ids;
}

function buildAdjacencyMap(config: UniversalRoutingGraphConfig): Map<string, string[]> {
  const adj = new Map<string, string[]>();
  const addEdge = (from: string, to: string) => {
    if (!from || !to) return;
    const list = adj.get(from) ?? [];
    if (!list.includes(to)) list.push(to);
    adj.set(from, list);
  };

  for (const bus of config.buses) {
    if (bus.muted) continue;
    if ((bus.category === 'auxiliary' || bus.category === 'subgroup') && bus.targetNodeId) {
      addEdge(bus.id, bus.targetNodeId);
    }
  }

  for (const ret of config.returns) {
    if (ret.sourceBusId) addEdge(ret.sourceBusId, ret.id);
    if (ret.destinationNodeId) addEdge(ret.id, ret.destinationNodeId);
  }

  for (const conn of config.connections) {
    if (!conn.enabled || conn.type === 'insert') continue;
    addEdge(conn.sourceNodeId, conn.destinationNodeId);
  }

  return adj;
}

/**
 * Checks whether adding directed edge sourceId -> destId would introduce a feedback cycle in the routing graph.
 */
export function wouldCreateRoutingCycle(
  config: UniversalRoutingGraphConfig,
  sourceId: string,
  destId: string
): boolean {
  if (sourceId === destId) return true;
  const adj = buildAdjacencyMap(config);

  // Reachability DFS starting from destId; if it can reach sourceId, adding sourceId->destId creates a cycle.
  const visited = new Set<string>();
  const stack = [destId];
  while (stack.length > 0) {
    const cur = stack.pop()!;
    if (cur === sourceId) return true;
    if (visited.has(cur)) continue;
    visited.add(cur);
    const nexts = adj.get(cur);
    if (nexts) {
      for (let i = 0; i < nexts.length; i++) {
        if (!visited.has(nexts[i])) {
          stack.push(nexts[i]);
        }
      }
    }
  }
  return false;
}

/**
 * Validates any candidate connection against known nodes, signal direction rules, and cycle prevention.
 */
export function validateRoutingConnection(
  profile: MachineCapabilityProfile,
  config: UniversalRoutingGraphConfig,
  candidate: Omit<RoutingConnection, 'id'> & { id?: string }
): ConnectionValidationResult {
  const knownNodes = buildKnownNodeIds(profile, config);

  if (!knownNodes.has(candidate.sourceNodeId)) {
    return {
      valid: false,
      reason: `Nodo de origen desconocido o no disponible en ${profile.displayName}: "${candidate.sourceNodeId}".`,
    };
  }
  if (!knownNodes.has(candidate.destinationNodeId)) {
    return {
      valid: false,
      reason: `Nodo de destino desconocido o no disponible en ${profile.displayName}: "${candidate.destinationNodeId}".`,
    };
  }

  if (candidate.type === 'insert') {
    if (candidate.sourceNodeId !== candidate.destinationNodeId) {
      return {
        valid: false,
        reason: 'Una conexión INSERT en serie debe tener el mismo punto de inserción como origen y destino.',
      };
    }
    const ip = profile.insertionPoints.find((p) => p.id === candidate.sourceNodeId);
    if (!ip || !ip.availableInSignalPath) {
      return {
        valid: false,
        reason: `Punto de inserción no soportado por ${profile.displayName}: "${candidate.sourceNodeId}".`,
      };
    }
    return { valid: true };
  }

  if (candidate.sourceNodeId === candidate.destinationNodeId) {
    return {
      valid: false,
      reason: 'Conexión inválida: origen y destino no pueden ser el mismo nodo (bucle directo).',
    };
  }

  if (candidate.sourceNodeId.startsWith('output-')) {
    return {
      valid: false,
      reason: 'Un nodo de salida física/render no puede actuar como fuente hacia otro destino.',
    };
  }

  if (
    candidate.destinationNodeId.startsWith('in-') ||
    candidate.destinationNodeId.startsWith('ch-') ||
    candidate.destinationNodeId.startsWith('tape-') ||
    candidate.destinationNodeId === 'machine-aux-send' ||
    candidate.destinationNodeId === 'machine-aux-2-send'
  ) {
    return {
      valid: false,
      reason: `Destino inválido ("${candidate.destinationNodeId}"): las conexiones ${candidate.type.toUpperCase()} deben ir hacia Buses, Retornos, Master o Salidas.`,
    };
  }

  if (
    (candidate.type === 'send' || candidate.type === 'bus' || candidate.type === 'return') &&
    candidate.destinationNodeId.startsWith('output-')
  ) {
    return {
      valid: false,
      reason: 'Solo las conexiones de tipo OUTPUT pueden dirigirse a salidas físicas o de render.',
    };
  }

  // Temporarily remove existing same-id connection when editing an existing connection
  const configWithoutSelf: UniversalRoutingGraphConfig = candidate.id
    ? {
        ...config,
        connections: config.connections.filter((c) => c.id !== candidate.id),
      }
    : config;

  if (
    candidate.enabled &&
    wouldCreateRoutingCycle(configWithoutSelf, candidate.sourceNodeId, candidate.destinationNodeId)
  ) {
    return {
      valid: false,
      reason: `Ciclo de realimentación detectado: "${candidate.sourceNodeId}" → "${candidate.destinationNodeId}" cerraría un bucle en el grafo.`,
    };
  }

  return { valid: true };
}

/**
 * Sanitizes an imported/edited graph config: disables invalid or cyclic connections
 * without crashing and collects clear diagnostics.
 */
export function sanitizeRoutingGraph(
  profile: MachineCapabilityProfile,
  rawConfig: UniversalRoutingGraphConfig
): GraphSanitizeResult {
  const next = cloneUniversalRoutingConfig(rawConfig);
  const warnings: string[] = [];

  const busIds = new Set(next.buses.map((b) => b.id));

  // Break any return->bus cycle if a user edits return.destinationNodeId
  for (const ret of next.returns) {
    if (!busIds.has(ret.sourceBusId)) {
      warnings.push(`Retorno "${ret.label}" apunta a un bus inexistente ("${ret.sourceBusId}"); desactivado.`);
      ret.mute = true;
    }
    if (ret.destinationNodeId === ret.sourceBusId || wouldCreateRoutingCycle(next, ret.id, ret.destinationNodeId)) {
      warnings.push(`Se evitó ciclo en retorno "${ret.label}" → "${ret.destinationNodeId}"; redirigido a Master.`);
      ret.destinationNodeId = 'master-bus';
    }
  }

  // Enforce machine bus assignable tracks & per-machine simultaneous record track cap
  const maxSimultaneousRecordCap = Math.max(
    profile.maxSimultaneousRecordings.sync,
    profile.maxSimultaneousRecordings['four-channel']
  );
  const assignedRecordTracks = new Set<number>();
  for (const bus of next.buses) {
    if (bus.assignToRecordTrack === null) continue;
    const t = bus.assignToRecordTrack;
    if (t < 1 || t > profile.trackCount) {
      warnings.push(
        `Bus "${bus.label}" apuntaba a pista fuera de rango (${t}); asignación a grabación limpiada.`
      );
      bus.assignToRecordTrack = null;
      continue;
    }
    if (bus.category === 'machine') {
      const mDef = profile.machineBuses.find((b) => b.id === bus.id);
      if (mDef && !mDef.recordAssignableTracks.includes(t)) {
        warnings.push(
          `Bus "${bus.label}" no puede asignarse a Pista ${t} en ${profile.displayName}; asignación limpiada.`
        );
        bus.assignToRecordTrack = null;
        continue;
      }
    }
    if (!bus.muted) {
      if (!assignedRecordTracks.has(t) && assignedRecordTracks.size >= maxSimultaneousRecordCap) {
        warnings.push(
          `Límite físico de ${profile.displayName} (${maxSimultaneousRecordCap} pistas simultáneas) excedido por bus "${bus.label}"; asignación a Pista ${t} desactivada.`
        );
        bus.assignToRecordTrack = null;
        continue;
      }
      assignedRecordTracks.add(t);
    }
  }

  const incrementalConfig: UniversalRoutingGraphConfig = {
    ...next,
    connections: [],
  };

  for (const conn of next.connections) {
    if (!conn.enabled) {
      incrementalConfig.connections.push(conn);
      continue;
    }
    const check = validateRoutingConnection(profile, incrementalConfig, conn);
    if (!check.valid) {
      warnings.push(check.reason ?? `Conexión "${conn.id}" deshabilitada por seguridad.`);
      incrementalConfig.connections.push({ ...conn, enabled: false });
    } else {
      incrementalConfig.connections.push(conn);
    }
  }

  return { config: incrementalConfig, warnings };
}
