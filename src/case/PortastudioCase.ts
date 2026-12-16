import {
  ImmutableSourceAsset,
  PROJECT_SAMPLE_RATE,
  resolveSessionSampleRate,
  type SessionSampleRate,
} from '../audio/AudioStandard';
import { CassetteState, createCassetteState, SparseTapeMedium } from '../cassette/Cassette';
import type { StoredCassetteBundle } from '../cassette/CassetteLibrary';
import { Machine, MachineId } from '../machines/Machine';
import type { PortastudioHardwareConfig } from '../machines/MachineHardwareConfig';
import {
  MachineRegistry,
  RegisteredMachineEntry,
  ResolvedMachineConfigResult,
  defaultMachineRegistry,
} from '../machines/MachineRegistry';
import {
  createInitialSessionForMachine,
  Tascam244Session,
  TransportSnapshot,
} from '../session/Session';

/**
 * Isolated per-machine workspace held inside the CASE container.
 * Ensures switching models or opening/closing sessions never leaks mixer,
 * tape, cassette, FX routing, or monitor settings between portastudio models.
 */
export interface CaseMachineWorkspace {
  machineId: MachineId;
  hardwareConfig: PortastudioHardwareConfig;
  /**
   * Instantiated runtime Machine adapter; released when the workspace is inactive
   * and reconstructed on demand by `activateMachine()`.
   */
  machine?: Machine;
  cassette: CassetteState;
  tape: SparseTapeMedium;
  secondaryCassette?: CassetteState;
  secondaryTape?: SparseTapeMedium;
  session: Tascam244Session;
  transportSnapshot: TransportSnapshot;
  auxReturnGain: number;
  auxLoopback: boolean;
  phonesLevel: number;
  availablePhysicalInputs: number;
  externalSourceMode: 'microphone' | 'test-synth';
  immutableSources: Map<string, ImmutableSourceAsset>;
  /**
   * Canonical structural digest captured when this workspace started in a clean
   * default state, used to avoid retaining untouched inactive workspaces in memory.
   */
  pristineSignature?: string;
}

export const DEFAULT_MAX_RETAINED_WORKSPACES = 4;

export interface PortastudioCaseOptions {
  maxRetainedWorkspaces?: number;
}

export interface ReleaseInactiveWorkspaceOptions {
  protectedTapes?: ReadonlySet<SparseTapeMedium>;
  activeImmutableSourceIds?: ReadonlySet<string>;
}

export interface CaseWorkspaceStats {
  activeMachineId: MachineId;
  retainedCount: number;
  maxRetainedWorkspaces: number;
  retainedMachineIds: MachineId[];
  retainedRuntimeMachineCount: number;
  totalAllocatedTapeChunks: number;
  totalImmutableSourceCount: number;
}

function computeWorkspaceSignature(ws: CaseMachineWorkspace): string {
  const s = ws.session;
  return JSON.stringify({
    machineId: ws.machineId,
    tapeChunks: ws.tape.getTotalAllocatedChunkCount(),
    secTapeChunks: ws.secondaryTape?.getTotalAllocatedChunkCount() ?? 0,
    immutableCount: ws.immutableSources.size,
    cassette: {
      format: ws.cassette.format,
      formulationId: ws.cassette.formulationId,
      lengthCode: ws.cassette.lengthCode,
      durationMinQ: Math.round(ws.cassette.durationMinutes * 1000),
      totalLenQ: Math.round(ws.cassette.totalLengthMeters * 1000),
      isPermRef: Boolean(ws.cassette.isPermanentReference),
      refMatId: ws.cassette.referenceMaterialId ?? null,
      shell: ws.cassette.shellState,
      defects: ws.cassette.defects,
      generations: ws.cassette.generations,
      biasTrim: ws.cassette.recordedBiasTrim,
      calDb: ws.cassette.recordedCalibrationTrimDb ?? 0,
      writePasses: ws.cassette.magneticState.cumulativeWritePasses,
      erasePasses: ws.cassette.magneticState.cumulativeErasePasses,
    },
    secCassette: ws.secondaryCassette
      ? {
          shell: ws.secondaryCassette.shellState,
          defects: ws.secondaryCassette.defects,
          generations: ws.secondaryCassette.generations,
          isPermRef: Boolean(ws.secondaryCassette.isPermanentReference),
          writePasses: ws.secondaryCassette.magneticState.cumulativeWritePasses,
          erasePasses: ws.secondaryCassette.magneticState.cumulativeErasePasses,
        }
      : null,
    auxReturnGain: ws.auxReturnGain,
    auxLoopback: ws.auxLoopback,
    phonesLevel: ws.phonesLevel,
    availablePhysicalInputs: ws.availablePhysicalInputs,
    externalSourceMode: ws.externalSourceMode,
    transport: ws.transportSnapshot,
    session: {
      machineId: s.machineId,
      sampleRate: s.sampleRate,
      recordingMode: s.recordingMode,
      monitoringMode: s.monitoringMode,
      trackRecStates: s.trackRecStates ?? null,
      fostexPhonesSource: s.fostexPhonesSource ?? null,
      fostexMeterMode: s.fostexMeterMode ?? null,
      tracks: s.tracks.map((tr) => ({
        id: tr.id,
        playbackEnabled: tr.playbackEnabled,
        dbxEncoder: tr.dbx.encoderActive,
        dbxDecoder: tr.dbx.decoderActive,
        recTrimDb: tr.calibration.recordSensitivityTrimDb,
        playTrimDb: tr.calibration.playbackGainTrimDb,
        recordings: tr.recordings.length,
      })),
      mixer: s.mixer,
      loop: s.loop ?? null,
      universalRouting: s.universalRouting ?? null,
      automation: s.automation ?? null,
      machineExtensions: s.machineExtensions ?? null,
      sourceAssetKeys: Object.keys(s.sourceAssets ?? {}).sort(),
      historyLen: s.history.length,
      title: s.productionMetadata?.title ?? '',
      notes: s.productionMetadata?.notes ?? '',
    },
  });
}

function collectReferencedAssetIds(ws: CaseMachineWorkspace): Set<string> {
  const referenced = new Set<string>();
  if (ws.session.sourceAssets) {
    for (const key of Object.keys(ws.session.sourceAssets)) {
      referenced.add(key);
    }
  }
  for (const track of ws.session.tracks) {
    for (const rec of track.recordings) {
      if (rec.audioAssetId) {
        referenced.add(rec.audioAssetId);
      }
    }
  }
  return referenced;
}

/**
 * CASE — Main Portastudio Container Architecture.
 *
 * Responsibilities:
 * - Hosts registered portastudio modules using `MachineRegistry` without coupling
 *   CASE internals to model specifics.
 * - Maintains bounded LRU `CaseMachineWorkspace` slots keyed by resolved `machineId`.
 * - Enforces clean state boundaries and releases inactive/evicted machine resources
 *   while protecting shared cassette/tape references across model switches.
 */
export class PortastudioCase {
  private readonly registry: MachineRegistry;
  private readonly maxRetainedWorkspaces: number;
  private readonly workspaces = new Map<MachineId, CaseMachineWorkspace>();
  private readonly blankSignatureCache = new Map<string, string>();
  private activeMachineId: MachineId;
  private permanentReferenceBundle: StoredCassetteBundle | null = null;

  constructor(
    initialMachineId?: MachineId,
    registryOrOptions: MachineRegistry | PortastudioCaseOptions = defaultMachineRegistry,
    options: PortastudioCaseOptions = {}
  ) {
    if (registryOrOptions instanceof MachineRegistry) {
      this.registry = registryOrOptions;
      this.maxRetainedWorkspaces = Math.max(
        1,
        Math.floor(options.maxRetainedWorkspaces ?? DEFAULT_MAX_RETAINED_WORKSPACES)
      );
    } else {
      this.registry = defaultMachineRegistry;
      const opts = registryOrOptions ?? options;
      this.maxRetainedWorkspaces = Math.max(
        1,
        Math.floor(opts.maxRetainedWorkspaces ?? DEFAULT_MAX_RETAINED_WORKSPACES)
      );
    }
    const resolved = this.registry.resolveHardwareConfig(initialMachineId);
    this.activeMachineId = resolved.resolvedMachineId;
  }

  public getActiveMachineId(): MachineId {
    return this.activeMachineId;
  }

  public getMaxRetainedWorkspaces(): number {
    return this.maxRetainedWorkspaces;
  }

  public getWorkspaceCount(): number {
    return this.workspaces.size;
  }

  public getWorkspaceIds(): MachineId[] {
    return Array.from(this.workspaces.keys());
  }

  public getWorkspaceStats(): CaseWorkspaceStats {
    let totalAllocatedTapeChunks = 0;
    let totalImmutableSourceCount = 0;
    let retainedRuntimeMachineCount = 0;
    const countedTapes = new Set<SparseTapeMedium>();
    for (const ws of this.workspaces.values()) {
      if (ws.machine) {
        retainedRuntimeMachineCount += 1;
      }
      if (!countedTapes.has(ws.tape)) {
        countedTapes.add(ws.tape);
        totalAllocatedTapeChunks += ws.tape.getTotalAllocatedChunkCount();
      }
      if (ws.secondaryTape && !countedTapes.has(ws.secondaryTape)) {
        countedTapes.add(ws.secondaryTape);
        totalAllocatedTapeChunks += ws.secondaryTape.getTotalAllocatedChunkCount();
      }
      totalImmutableSourceCount += ws.immutableSources.size;
    }
    return {
      activeMachineId: this.activeMachineId,
      retainedCount: this.workspaces.size,
      maxRetainedWorkspaces: this.maxRetainedWorkspaces,
      retainedMachineIds: Array.from(this.workspaces.keys()),
      retainedRuntimeMachineCount,
      totalAllocatedTapeChunks,
      totalImmutableSourceCount,
    };
  }

  public getPermanentReferenceBundle(): StoredCassetteBundle | null {
    return this.permanentReferenceBundle;
  }

  public setPermanentReferenceBundle(bundle: StoredCassetteBundle): void {
    this.permanentReferenceBundle = bundle;
  }

  public listAvailableMachines(): RegisteredMachineEntry[] {
    return this.registry.listDspImplemented();
  }

  public resolveMachine(machineId?: MachineId | null): ResolvedMachineConfigResult {
    return this.registry.resolveHardwareConfig(machineId);
  }

  public registerFutureMachine(hardwareConfig: PortastudioHardwareConfig): void {
    this.registry.registerHardwareConfig(hardwareConfig);
  }

  public hasWorkspace(machineId: MachineId): boolean {
    const resolvedId = this.registry.resolveHardwareConfig(machineId).resolvedMachineId;
    return this.workspaces.has(resolvedId);
  }

  public getWorkspace(machineId: MachineId): CaseMachineWorkspace | undefined {
    const resolvedId = this.registry.resolveHardwareConfig(machineId).resolvedMachineId;
    return this.workspaces.get(resolvedId);
  }

  private touchWorkspaceLru(machineId: MachineId, workspace: CaseMachineWorkspace): void {
    if (this.workspaces.has(machineId)) {
      this.workspaces.delete(machineId);
    }
    this.workspaces.set(machineId, workspace);
  }

  private buildBlankWorkspaceObject(
    machineId?: MachineId | null,
    sampleRate: SessionSampleRate | number = PROJECT_SAMPLE_RATE
  ): { workspace: CaseMachineWorkspace; resolved: ResolvedMachineConfigResult } {
    const resolvedRate = resolveSessionSampleRate(sampleRate, PROJECT_SAMPLE_RATE);
    const resolved = this.registry.resolveHardwareConfig(machineId);
    const hw = resolved.hardwareConfig;
    const nowId = `${Date.now()}-${Math.floor(Math.random() * 1000)}`;

    const cassette = createCassetteState({
      id: `cas-${hw.identity.machineId}-${nowId}`,
      label: `SESIÓN · ${hw.identity.shortName}`,
      formulationId: hw.cassette.recommendedFormulations[0] ?? 'tdk-sa',
      lengthCode: hw.cassette.defaultLengthCode,
      hardwareConfig: hw,
    });

    const tape = new SparseTapeMedium(
      cassette.totalLengthMeters,
      hw.cassette.defaultFormatSpec.nominalSpeedMetersPerSec,
      resolvedRate,
      hw.controls.trackCount
    );

    const session = createInitialSessionForMachine({
      id: `sess-${hw.identity.machineId}-${nowId}`,
      cassetteId: cassette.id,
      machineId: hw.identity.machineId,
      sampleRate: resolvedRate,
    });

    let secondaryCassette: CassetteState | undefined;
    let secondaryTape: SparseTapeMedium | undefined;
    if (hw.controls.hasSecondaryStereoDeck) {
      secondaryCassette = createCassetteState({
        id: `cas-sec-${hw.identity.machineId}-${nowId}`,
        label: `MASTER ESTÉREO · XA-5500`,
        formulationId: 'tdk-sa',
        lengthCode: 'C-60',
      });
      secondaryCassette = {
        ...secondaryCassette,
        format: 'conventional-stereo-cassette',
        durationMinutes: 30,
        totalLengthMeters: 85.725,
      };
      secondaryTape = new SparseTapeMedium(85.725, 0.047625, resolvedRate, 2);
    }

    const workspace: CaseMachineWorkspace = {
      machineId: resolved.resolvedMachineId,
      hardwareConfig: hw,
      machine: resolved.machine,
      cassette,
      tape,
      ...(secondaryCassette && secondaryTape ? { secondaryCassette, secondaryTape } : {}),
      session,
      transportSnapshot: { ...session.transport },
      auxReturnGain: session.auxReturnGain ?? 0,
      auxLoopback: Boolean(session.auxLoopback),
      phonesLevel: session.phonesLevel ?? 0,
      availablePhysicalInputs: 2,
      externalSourceMode: 'microphone',
      immutableSources: new Map(),
    };
    workspace.pristineSignature = computeWorkspaceSignature(workspace);

    return { workspace, resolved };
  }

  private getDefaultBlankSignature(machineId: MachineId, sampleRate: SessionSampleRate): string {
    const cacheKey = `${machineId}:${sampleRate}`;
    const cached = this.blankSignatureCache.get(cacheKey);
    if (cached) return cached;
    const { workspace } = this.buildBlankWorkspaceObject(machineId, sampleRate);
    const sig = workspace.pristineSignature ?? computeWorkspaceSignature(workspace);
    workspace.tape.clear();
    workspace.secondaryTape?.clear();
    this.blankSignatureCache.set(cacheKey, sig);
    return sig;
  }

  private hasNonPristineMedia(ws: CaseMachineWorkspace): boolean {
    return (
      ws.cassette.isPermanentReference === true ||
      ws.tape.getTotalAllocatedChunkCount() > 0 ||
      (ws.secondaryTape?.getTotalAllocatedChunkCount() ?? 0) > 0 ||
      ws.immutableSources.size > 0
    );
  }

  public isWorkspacePristine(ws: CaseMachineWorkspace): boolean {
    if (this.hasNonPristineMedia(ws)) return false;
    const baseline =
      ws.pristineSignature ?? this.getDefaultBlankSignature(ws.machineId, ws.session.sampleRate);
    return computeWorkspaceSignature(ws) === baseline;
  }

  private isTapeReferencedElsewhere(
    tape: SparseTapeMedium,
    excludeMachineId?: MachineId,
    protectedTapes?: ReadonlySet<SparseTapeMedium>
  ): boolean {
    if (protectedTapes?.has(tape)) return true;
    for (const [id, ws] of this.workspaces.entries()) {
      if (excludeMachineId !== undefined && id === excludeMachineId) continue;
      if (ws.tape === tape || ws.secondaryTape === tape) {
        return true;
      }
    }
    return false;
  }

  private disposeWorkspaceResources(
    ws: CaseMachineWorkspace,
    protectedTapes?: ReadonlySet<SparseTapeMedium>
  ): void {
    if (!this.isTapeReferencedElsewhere(ws.tape, ws.machineId, protectedTapes)) {
      ws.tape.clearDirtyTracking();
      ws.tape.clear();
    }
    if (
      ws.secondaryTape &&
      !this.isTapeReferencedElsewhere(ws.secondaryTape, ws.machineId, protectedTapes)
    ) {
      ws.secondaryTape.clearDirtyTracking();
      ws.secondaryTape.clear();
    }
    ws.immutableSources.clear();
  }

  public saveWorkspace(
    workspace: CaseMachineWorkspace,
    options: { captureBaselineSignature?: boolean } = {}
  ): void {
    const existing = this.workspaces.get(workspace.machineId);
    let pristineSignature = existing?.pristineSignature ?? workspace.pristineSignature;
    if (options.captureBaselineSignature && !this.hasNonPristineMedia(workspace)) {
      pristineSignature = computeWorkspaceSignature(workspace);
    }
    const stored: CaseMachineWorkspace = {
      ...workspace,
      immutableSources: new Map(workspace.immutableSources),
      ...(pristineSignature ? { pristineSignature } : {}),
    };
    this.touchWorkspaceLru(workspace.machineId, stored);
    this.activeMachineId = workspace.machineId;
  }

  public createBlankWorkspace(
    machineId?: MachineId | null,
    sampleRate: SessionSampleRate | number = PROJECT_SAMPLE_RATE
  ): { workspace: CaseMachineWorkspace; resolved: ResolvedMachineConfigResult } {
    const created = this.buildBlankWorkspaceObject(machineId, sampleRate);
    this.touchWorkspaceLru(created.resolved.resolvedMachineId, created.workspace);
    this.activeMachineId = created.resolved.resolvedMachineId;
    return created;
  }

  public activateMachine(
    targetMachineId: MachineId,
    options: {
      preserveExisting?: boolean;
      sampleRate?: SessionSampleRate | number;
      protectedTapes?: ReadonlySet<SparseTapeMedium>;
    } = {}
  ): {
    workspace: CaseMachineWorkspace;
    resolved: ResolvedMachineConfigResult;
    restoredExisting: boolean;
  } {
    const resolved = this.registry.resolveHardwareConfig(targetMachineId);
    const preserve = options.preserveExisting !== false;
    const existing = this.workspaces.get(resolved.resolvedMachineId);

    if (preserve && existing) {
      // Reconstruct runtime Machine adapter on demand when returning to this workspace.
      existing.machine = existing.machine ?? resolved.machine;
      existing.hardwareConfig = resolved.hardwareConfig;
      this.touchWorkspaceLru(resolved.resolvedMachineId, existing);
      this.activeMachineId = resolved.resolvedMachineId;
      return {
        workspace: existing,
        resolved,
        restoredExisting: true,
      };
    }

    if (!preserve && existing) {
      this.workspaces.delete(resolved.resolvedMachineId);
      this.disposeWorkspaceResources(existing, options.protectedTapes);
    }

    const created = this.createBlankWorkspace(resolved.resolvedMachineId, options.sampleRate);
    return {
      workspace: created.workspace,
      resolved: created.resolved,
      restoredExisting: false,
    };
  }

  /**
   * Releases execution/transient resources on inactive workspaces while preserving
   * all user-modified session data, tracks, recordings, tape PCM, routing,
   * automation, and transport state. Untouched pristine workspaces are evicted
   * cleanly and reconstructed on demand if revisited.
   */
  public releaseInactiveWorkspaceResources(
    deactivatedMachineId?: MachineId | null,
    options: ReleaseInactiveWorkspaceOptions = {}
  ): {
    evictedMachineIds: MachineId[];
    compactedChunks: number;
    prunedSourceCount: number;
  } {
    const evictedMachineIds: MachineId[] = [];
    let compactedChunks = 0;
    let prunedSourceCount = 0;
    const protectedTapes = options.protectedTapes;
    const resolvedDeactivated = deactivatedMachineId
      ? this.registry.resolveHardwareConfig(deactivatedMachineId).resolvedMachineId
      : null;

    for (const [id, ws] of Array.from(this.workspaces.entries())) {
      if (id === this.activeMachineId) continue;

      // 1. Untouched/pristine inactive workspaces hold no user data and can be evicted.
      if (this.isWorkspacePristine(ws)) {
        this.workspaces.delete(id);
        this.disposeWorkspaceResources(ws, protectedTapes);
        evictedMachineIds.push(id);
        continue;
      }

      // 2. Modified inactive workspaces must keep 100% of persistent session/PCM state,
      //    while releasing runtime execution adapters, dirty tracking, zero chunks, and
      //    orphaned source assets.
      ws.machine = undefined;
      if (resolvedDeactivated === null || id === resolvedDeactivated) {
        if (!protectedTapes?.has(ws.tape)) {
          ws.tape.clearDirtyTracking();
          compactedChunks += ws.tape.compactSilentChunks();
        }
        if (ws.secondaryTape && !protectedTapes?.has(ws.secondaryTape)) {
          ws.secondaryTape.clearDirtyTracking();
          compactedChunks += ws.secondaryTape.compactSilentChunks();
        }
        if (ws.immutableSources.size > 0) {
          const referenced = collectReferencedAssetIds(ws);
          for (const assetId of Array.from(ws.immutableSources.keys())) {
            if (!referenced.has(assetId) && !options.activeImmutableSourceIds?.has(assetId)) {
              ws.immutableSources.delete(assetId);
              prunedSourceCount += 1;
            }
          }
        }
      }
    }

    return {
      evictedMachineIds,
      compactedChunks,
      prunedSourceCount,
    };
  }

  public clearPermanentReferenceBundle(): void {
    this.permanentReferenceBundle = null;
  }

  public clearWorkspace(
    machineId: MachineId,
    protectedTapes?: ReadonlySet<SparseTapeMedium>
  ): void {
    const resolvedId = this.registry.resolveHardwareConfig(machineId).resolvedMachineId;
    const existing = this.workspaces.get(resolvedId);
    if (existing) {
      this.workspaces.delete(resolvedId);
      this.disposeWorkspaceResources(existing, protectedTapes);
    }
  }

  public clearAllWorkspaces(protectedTapes?: ReadonlySet<SparseTapeMedium>): void {
    const entries = Array.from(this.workspaces.values());
    this.workspaces.clear();
    this.blankSignatureCache.clear();
    for (const ws of entries) {
      this.disposeWorkspaceResources(ws, protectedTapes);
    }
  }
}
