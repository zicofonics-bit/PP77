import {
  decodeAudioFileBuffer,
  type AudioBufferDecodeCapable,
  type DecodedAudioFile,
} from '../audio/AudioFileDecoder';
import {
  getSessionSampleRateInfo,
  ImmutableSourceAsset,
  MAX_PHYSICAL_AUDIO_CHANNELS,
  PROJECT_PCM_BIT_DEPTH,
  PROJECT_SAMPLE_RATE,
  resampleFloat32Sinc,
  resolveSessionSampleRate,
  type SessionSampleRate,
  StreamingCubicResampler,
} from '../audio/AudioStandard';
import {
  type AudioInterfaceConfidence,
  buildPhysicalInputDescriptors,
  type CustomInputLabelsMap,
  extractComparableDeviceTokens,
  loadCustomInputLabels,
  matchAudioInterfaceProfile,
  persistCustomInputLabels,
  type PhysicalInputDescriptor,
  resolveAudioInputIdentity,
  sanitizeAudioDeviceLabel,
} from '../audio/AudioInterfaceRegistry';
import {
  type AudioInputDeviceInfo as CatalogAudioInputDeviceInfo,
  buildCanonicalAudioInputDevices,
  type OpenAudioStreamMetadata,
  resolveDeviceInfoFromIdOrAlias,
} from '../audio/AudioInputCatalog';
import {
  createIdentityPhysicalChannelMap,
  createSwappedStereoPhysicalChannelMap,
  getEffectivePhysicalChannelMap,
  loadPhysicalChannelMappings,
  persistPhysicalChannelMappings,
  type PhysicalChannelCalibrationMap,
  type PhysicalChannelMappingEntry,
  type PhysicalChannelMappingSource,
  resolveSeparatedPhysicalRoute,
  sanitizePhysicalChannelMap,
  type SeparatedChannelRouteResolution,
} from '../audio/PhysicalInputMapping';
import {
  analyzeCapturedChannelSamples,
  identifyPhysicalInputsFromTwoCaptures,
  type PhysicalInputCalibrationResult,
  type StreamChannelProbeReport,
} from '../audio/StreamChannelProbe';
import {
  clearDemoStemsCache,
  generateDemoFourTrackSession,
  getDemoFourTrackDurationSeconds,
} from '../audio/demoStems';
import { PortastudioCase } from '../case/PortastudioCase';
import { encodePcmWav } from '../audio/wavEncoder';
import {
  CassetteState,
  computeCassetteAdditionalWowFlutterPercent,
  createCassetteState,
  RecordedPhysicalTrackInfo,
  SparseTapeMedium,
  TAPE_CHUNK_SAMPLES,
  TapeDefect,
  type TransferProvenanceRecord,
} from '../cassette/Cassette';
import { addPhysicalTapeDefect, applyStorageAging, applyTransportStress } from '../cassette/CassetteAging';
import {
  CassetteFormatId,
  CassetteLengthCode,
  CassetteFormatSpec,
  getPhysicalTapeGeometry,
  isCassetteCompatibleWithMachine,
} from '../cassette/CassetteFormat';
import {
  analyzeTapeCompatibility,
  DEFAULT_EXPERIMENTAL_LAB_CONFIG,
  type ExperimentalLabConfig,
  sanitizeExperimentalLabConfig,
  type TapeCompatibilityAnalysis,
  type TransferProcedureAvailability,
  type TransferProcedureId,
} from '../cassette/TapeCompatibility';
import {
  decodeSerializedSparseChunk,
  exportPortableCassettePackage,
  normalizeCassetteBundleForSpeed,
  restoreTapeMediumFromChunks,
  SerializedSparseChunk,
  serializeTapeMediumToChunks,
  StoredCassetteBundle,
} from '../cassette/CassetteLibrary';
import {
  analyzeTapeSignalActivity,
  EMPTY_TRACK_SIGNAL_ACTIVITY,
  TapeActivityIncrementalCache,
  TrackSignalActivityTuple,
} from '../cassette/TapeActivity';
import { fillReelGeometry, metersToNominalSeconds, nominalSecondsToMeters, ReelGeometry } from '../cassette/TapePosition';
import { ParametricEq246 } from '../dsp/equalizers/ParametricEq246';
import { BiquadFilter } from '../dsp/filters/BiquadFilter';
import { DbxTypeIIEncoder } from '../dsp/noise-reduction/DbxTypeII';
import { DolbyBEncoder, FOSTEX_X15_DOLBY_B_CONFIG } from '../dsp/noise-reduction/DolbyB';
import { DolbyCEncoder } from '../dsp/noise-reduction/DolbyC';
import { Mt44DolbyNe652Channel } from '../dsp/noise-reduction/Mt44DolbyNe652';
import { createChannelPreamp, NOMINAL_0VU_INTERNAL } from '../dsp/preamps/TascamPreamp';
import {
  type PhysicalHeadCouplerSnapshot,
  PhysicalTapeHeadCoupler,
} from '../dsp/heads/PhysicalTapeHeadCoupler';
import {
  Teac144HeadStageParams,
  Teac144RecordHeadStage,
} from '../dsp/heads/Teac144Head60574550';
import {
  Tascam244HeadStageParams,
  Tascam244RecordHeadStage,
} from '../dsp/heads/Tascam244Head5600064600';
import {
  Fostex250HeadStageParams,
  Fostex250RecordHeadStage,
} from '../dsp/heads/Fostex250HeadStage';
import {
  YAMAHA_MT44_HEAD_PROFILE,
  YamahaMt44HeadStageParams,
  YamahaMt44RecordHeadStage,
} from '../dsp/heads/YamahaMt44HeadStage';
import {
  CUTEC_MR402_HEAD_PROFILE,
  CutecMr402HeadStageParams,
  CutecMr402RecordHeadStage,
} from '../dsp/heads/CutecMr402HeadStage';
import {
  CLARION_XD5500_HEAD_PROFILE,
  ClarionXd5500HeadStageParams,
  ClarionXd5500RecordHeadStage,
} from '../dsp/heads/ClarionXd5500HeadStage';
import { MagneticTapeStage } from '../dsp/tape/MagneticTapeStage';
import { Mt44MagneticTapeChannel } from '../dsp/tape/Mt44MagneticTapeProcessor';
import {
  copyTelemetrySnapshot,
  createIdleTelemetrySnapshot,
  KernelTelemetrySnapshot,
  Tascam244DspKernel,
  telemetrySnapshotsEqual,
} from '../dsp/tape/TapeCoreKernel';
import {
  isValidTapeFormulationId,
  TAPE_PROFILES,
  TapeFormulationId,
} from '../dsp/tape/TapeProfiles';
import { UniversalProcessorType, getDefaultParamsForProcessor } from '../dsp/effects/UniversalProcessorCatalog';
import {
  FostexMeterMode,
  FostexPhonesSource,
  Machine,
  MachineCapabilityProfile,
  MachineId,
  MonitoringMode,
  RecordingMode,
  type SignalArchitectureSpec,
  TrackRecordState,
} from '../machines/Machine';
import {
  resolveSignalArchitecture,
  validateSessionSignalArchitecture,
  type PortastudioHardwareConfig,
  type SignalArchitectureValidation,
} from '../machines/MachineHardwareConfig';
import { CLARION_XA5500_STEREO_CASSETTE_FORMAT } from '../machines/clarion5500/Clarion5500Config';
import type { Clarion5500SystemSessionExtension } from '../machines/clarion5500/Clarion5500Types';
import {
  ClarionStereoDeckCommand,
  computeClarion5500MonitorDelayBreakdown,
} from '../machines/clarion5500/Clarion5500System';
import type { FostexX15SystemSessionExtension } from '../machines/fostexX15/FostexX15Types';
import { resolveCutecMr402StateRouting } from '../machines/cutecMr402/CutecMr402Routing';
import {
  CUTEC_MR402_BOUNCE_HF_COMPENSATION,
  recordFaderToGain,
} from '../machines/cutecMr402/CutecMr402System';
import type {
  CutecMr402ChannelState,
  CutecMr402SystemSessionExtension,
} from '../machines/cutecMr402/CutecMr402Types';
import {
  createDefaultMm30SessionState,
  type Mm30SessionState,
} from '../machines/yamahaMt44/Mm30MixerUnit';
import { computeMt44RecLevelGain } from '../machines/yamahaMt44/Mt44RecorderUnit';
import { createDefaultPb44SessionState, type Pb44SessionState } from '../machines/yamahaMt44/Pb44PatchbayUnit';
import { computeYamahaMt44MonitorDelayBreakdown } from '../machines/yamahaMt44/YamahaMt44System';
import type {
  Mt44DolbyMode,
  YamahaMt44SystemSessionExtension,
} from '../machines/yamahaMt44/YamahaMt44Types';
import { AccessInsertType } from '../mixer/Channel';
import { sanitizeRoutingGraph, validateRoutingConnection } from '../routing/RoutingGraphValidator';
import { applyReelTapeSlotPatch } from '../routing/ReelTapeGroupManager';
import {
  computeRoutingConfigLatencySummary,
  createDefaultUniversalRoutingConfig,
  ensureThreeChannelInsertSlots,
  hasActiveUniversalSourceSendToMaster,
  type RoutingConfigLatencySummary,
  SOURCE_IDX_CH_BASE,
  SOURCE_IDX_TAPE_BASE,
} from '../routing/UniversalRoutingEngine';
import {
  cloneUniversalRoutingConfig,
  createDefaultRoutingOutputConfig,
  RoutingEngineOutputConfig,
  SendInsertTap,
  UniversalRoutingGraphConfig,
} from '../routing/UniversalRoutingTypes';
import {
  type AutomationChannelConfig,
  type AutomationHardwareContext,
  type AutomationMode,
  type AutomationTargetKey,
  type CaseAutomationState,
  clampAutomationValue,
  clearAutomationLane,
  createDefaultAutomationState,
  DEFAULT_TOUCH_RETURN_SECONDS,
  deleteAutomationSegment,
  describeAutomationTarget,
  evaluateAutomationLaneAt,
  extractCurrentTargetValueFromSession,
  getEffectiveAutomationMode,
  isAutomationTargetSupportedForSession,
  isLaneReadingForMode,
  type ListedAutomationTarget,
  listAutomatableTargetsForSession,
  makeChannelAutomationTarget,
  removeAutomationPoint,
  sanitizeCaseAutomationState,
  upsertAutomationPoint,
} from '../session/CaseAutomation';
import { createExternalStereoSupport, ExternalStereoSupport, StereoTrackPair } from '../session/ExternalMixdown';
import {
  measureStereoAudioMetrics,
  type MixdownAudioMetrics,
  type MixdownExportConfig,
  type MixdownVersionRecord,
} from '../session/MixdownExporter';
import {
  createDefaultClarion5500SystemSessionExtension,
  createDefaultCutecMr402SystemSessionExtension,
  createDefaultFostexX15SystemSessionExtension,
  createDefaultYamahaMt44SystemSessionExtension,
  type MachineSessionExtensionMap,
  normalizeClarion5500SystemSessionExtension,
  normalizeCutecMr402SystemSessionExtension,
  normalizeFostexX15SystemSessionExtension,
  normalizeYamahaMt44SystemSessionExtension,
} from '../session/MachineSessionExtensions';
import {
  ChannelMixerState,
  createInitialSessionForMachine,
  getNominalChannelFaderForMachine,
  isExternalChannelInput,
  LoopRangeState,
  type MixerState,
  normalizeLoadedSession,
  Tascam244Session,
  TransportSnapshot,
} from '../session/Session';
import {
  type CaseProjectManifest,
  findMissingHardwareDevices,
  type MissingProjectDevice,
} from '../session/ProjectManager';
import { getCassetteFromLibrary, saveCassetteToLibrary, saveSessionToDb } from '../session/SessionPersistence';
import { renderKernelOffline, renderKernelOfflineAsync } from './OfflineRenderer';
import {
  copyPerformanceStats,
  createInitialPerformanceStats,
  DspPerformanceStats,
  PerformanceInstrumentationTracker,
} from './PerformanceInstrumentation';
import {
  DEFAULT_PERFORMANCE_PROFILE,
  PerformanceProfileId,
  resolvePerformanceProfile,
} from './PerformanceProfile';
import { RecordingEngine } from './RecordingEngine';
import { extractTransportControls, TransportEngine, transportSnapshotsEqual } from './TransportEngine';
import { WorkletInboundMessage, WorkletOutboundMessage, WorkletTapeChunk } from './WorkletProcessorCore';
import defaultWorkletModuleUrl from './worklets/tascam244Worklet.ts?worker&url';
import {
  type AudioLatencyBreakdown,
  buildLoopbackCalibrationProbe,
  clampManualTrimMs,
  clampResidualOffsetMs,
  computeAudioLatencyPlan,
  type ComputedLatencyPlan,
  type ConnectedInputStreamLatencyDescriptor,
  detectLoopbackLatencyLagSamples,
  type DeviceLatencyCalibrationEntry,
  type LatencyCalibrationMethod,
  loadPersistedDeviceLatencyCalibrations,
  MAX_INPUT_ALIGNMENT_DELAY_SAMPLES,
  normalizeLatencyDeviceKey,
  savePersistedDeviceLatencyCalibrations,
} from './AudioLatencyManager';

export const CANONICAL_PERMANENT_REFERENCE_MACHINE_ID: MachineId = 'tascam-246';
export const CANONICAL_PERMANENT_REFERENCE_MATERIAL_ID = 'case-ref-1982-catsam246-4track';
export const CANONICAL_PERMANENT_REFERENCE_INSTRUMENTS = [
  'Pista 1 · Batería Analógica (Drum Machine)',
  'Pista 2 · Bajo Eléctrico / Analógico',
  'Pista 3 · Piano Eléctrico Rhodes',
  'Pista 4 · Sintetizador Mono Lead',
] as const;

function buildRecordedPhysicalDistribution(
  formatId: CassetteFormatId,
  trackCount: number,
  instrumentLabels?: readonly string[]
): RecordedPhysicalTrackInfo[] {
  const geom = getPhysicalTapeGeometry(formatId);
  return geom.transverseTracks
    .filter((t) => t.role === 'audio' && t.logicalTrackIndex >= 0 && t.logicalTrackIndex < trackCount)
    .map((t) => ({
      trackNumber: t.trackNumber,
      instrumentLabel: instrumentLabels?.[t.logicalTrackIndex] ?? t.label,
      centerMm: t.centerMm,
      widthMm: t.widthMm,
      direction: t.direction,
    }));
}

export type AudioRealtimeBackend = 'uninitialized' | 'audioworklet' | 'scriptprocessor-fallback';

export type { AudioInterfaceConfidence, PhysicalInputDescriptor };
export {
  buildPhysicalInputDescriptors,
  sanitizeAudioDeviceLabel,
  type PhysicalChannelCalibrationMap,
  type PhysicalChannelMappingEntry,
  type PhysicalChannelMappingSource,
  type PhysicalInputCalibrationResult,
  type SeparatedChannelRouteResolution,
  type StreamChannelProbeReport,
};

export type AudioInputDeviceInfo = CatalogAudioInputDeviceInfo;

export interface MediaDevicesLike {
  enumerateDevices?: () => Promise<MediaDeviceInfo[]>;
  getUserMedia?: (constraints: MediaStreamConstraints) => Promise<MediaStream>;
  addEventListener?: (type: 'devicechange', listener: () => void) => void;
  removeEventListener?: (type: 'devicechange', listener: () => void) => void;
}

export interface LoopbackProbeCaptureRequest {
  probe: Float32Array;
  sampleRate: number;
  channelIndex: number;
  deviceId: string;
  timeoutMs: number;
}

export interface AudioEngineOptions {
  machineId?: MachineId;
  sampleRate?: SessionSampleRate | number;
  createAudioContext?: (options?: AudioContextOptions) => AudioContext;
  createWorkletNode?: (ctx: AudioContext, name: string, options?: AudioWorkletNodeOptions) => AudioWorkletNode;
  workletModuleUrl?: string;
  mediaDevices?: MediaDevicesLike;
  performanceProfile?: PerformanceProfileId;
  performanceInstrumentationEnabled?: boolean;
  captureLoopbackProbe?: (req: LoopbackProbeCaptureRequest) => Promise<Float32Array | null>;
}

export interface RealtimeMixdownStatus {
  readonly recording: boolean;
  readonly durationSeconds: number;
  readonly sampleCount: number;
  readonly hasRecordedTake: boolean;
  readonly startedAtIso?: string | null;
  readonly startMeters?: number;
  readonly currentMeters?: number;
  readonly peakLinear?: number;
  readonly rmsDbfs?: number;
  readonly hasClipping?: boolean;
  readonly lastError?: string | null;
}

export interface MixdownSessionStateSnapshot {
  readonly machineId: MachineId;
  readonly mixerSnapshot: MixerState;
  readonly routingSnapshot: UniversalRoutingGraphConfig;
  readonly automationSnapshot: CaseAutomationState;
  readonly machineExtensionsSnapshot?: MachineSessionExtensionMap;
  readonly auxReturnGain: number;
  readonly auxLoopback: boolean;
}

export interface OfflineMixdownProgress {
  readonly phase: 'render' | 'tail' | 'encode';
  readonly fraction: number; // 0..1
}

export interface OfflineMixdownReadiness {
  readonly ready: boolean;
  readonly blockedReason?: string;
  readonly externalLiveWarnings: string[];
  readonly activeTailSecondsEstimate: number;
  readonly hasRecordedTracks: boolean;
}

export interface EngineUiSnapshot {
  session: Tascam244Session;
  cassette: CassetteState;
  secondaryCassette?: CassetteState | null;
  reelGeometry: ReelGeometry;
  trackSignalActivity: TrackSignalActivityTuple;
  telemetry: KernelTelemetrySnapshot;
  availablePhysicalInputs: number;
  externalSourceMode: 'microphone' | 'test-synth';
  micConnected: boolean;
  micPermissionState: 'granted' | 'prompt' | 'denied' | 'unknown';
  audioInputDevices: AudioInputDeviceInfo[];
  hasEnumeratedAudioDevices: boolean;
  pedalArmed: boolean;
  auxReturnGain: number;
  auxLoopback: boolean;
  phonesLevel: number;
  accessInserts: UniversalProcessorType[];
  universalRouting: UniversalRoutingGraphConfig;
  machineProfile: MachineCapabilityProfile;
  hardwareConfig: PortastudioHardwareConfig;
  signalArchitecture: SignalArchitectureSpec;
  cassetteCompatibility: TapeCompatibilityAnalysis;
  transferAvailability: TransferProcedureAvailability[];
  experimentalLabConfig: ExperimentalLabConfig;
  headCouplerSnapshot: PhysicalHeadCouplerSnapshot | null;
  automation: CaseAutomationState;
  realtimeMixdown: RealtimeMixdownStatus;
  audioBackend: AudioRealtimeBackend;
  deviceSampleRate: number;
  projectSampleRate: SessionSampleRate;
  srcActive: boolean;
  sampleRateMismatchWarning: string | null;
  pcmBitDepth: 24;
  workletError: string | null;
  audioInputError: string | null;
  loop: LoopRangeState;
  loopError: string | null;
  availableMaterialMeters: number;
  performanceProfile: PerformanceProfileId;
  performanceInstrumentationEnabled: boolean;
  performanceStats: DspPerformanceStats | null;
}

export type DiagnosticSeverity = 'green' | 'yellow' | 'red';

export type AudioDiagnosticCategory =
  | 'none'
  | 'no-device'
  | 'permission-denied'
  | 'input-silent'
  | 'device-busy'
  | 'device-disconnected'
  | 'audio-engine-error';

export interface AudioOutputDeviceInfo {
  deviceId: string;
  label: string;
}

export type InputRoutingConnectionState =
  | 'connected-splitter'
  | 'connected-direct'
  | 'connected-test-synth'
  | 'disconnected-insufficient-channels'
  | 'disconnected-no-stream'
  | 'disconnected-no-context';

export interface ChannelInputRoutingAuditEntry {
  channelIndex: number;
  channelNumber: 1 | 2 | 3 | 4 | 5 | 6;
  configuredDeviceId: string;
  effectiveDeviceId: string;
  deviceSignature: string;
  resolvedViaFallbackOrMigration: boolean;
  detectedProfileId: string | null;
  detectedProfileName: string | null;
  detectedConfidence: AudioInterfaceConfidence;
  selectedInputChannel: number;
  selectedWebAudioChannelIndex: number | null;
  physicalInputNumber: number;
  physicalInputRole: string;
  mediaStreamChannelIndex: number | null;
  mappingSource: PhysicalChannelMappingSource;
  mappingSwapped: boolean;
  trackChannelCount: number | null;
  streamChannelCount: number;
  trackSettings: Record<string, unknown> | null;
  splitterOutputIndex: number | null;
  splitterNumberOfOutputs: number | null;
  mergerInputIndex: number;
  streamId: string | null;
  connectionState: InputRoutingConnectionState;
  separatedRoute: SeparatedChannelRouteResolution;
}

export interface InputRoutingAuditReport {
  machineId: MachineId;
  audioBackend: AudioRealtimeBackend;
  contextState: AudioContextState | 'uninitialized';
  distinctStreamIdsInUse: string[];
  allActiveExternalChannelsShareSameStream: boolean;
  channels: ChannelInputRoutingAuditEntry[];
}

export interface ChannelConnectionDiagnostic {
  channelIndex: number;
  channelNumber: 1 | 2 | 3 | 4 | 5 | 6;
  inputSelect: ChannelMixerState['inputSelect'];
  assignedDeviceId: string;
  assignedDeviceLabel: string;
  assignedInputChannel: number;
  assignedInputLabel?: string;
  streamConnected: boolean;
  availableDeviceChannels: number;
  liveSignalPeak: number;
  signalVerified: boolean;
  recArmed: boolean;
  armedTracks: Array<1 | 2 | 3 | 4>;
  monitorEnabled: boolean;
  monitorSource: 'channel' | 'input';
  monitorLevel: number;
  status: DiagnosticSeverity;
  statusText: string;
  routingAudit?: ChannelInputRoutingAuditEntry;
}

export type {
  AudioLatencyBreakdown,
  DeviceLatencyCalibrationEntry,
  LatencyCalibrationMethod,
};

export interface ConnectionDiagnosticsSnapshot {
  machineId: MachineId;
  machineName: string;
  overallStatus: DiagnosticSeverity;
  category: AudioDiagnosticCategory;
  summaryText: string;
  actionHint: string;
  environment: {
    secureContext: boolean;
    permissionsPolicyAllowed: boolean;
    mediaDevicesAvailable: boolean;
    permissionState: 'granted' | 'prompt' | 'denied' | 'unknown';
  };
  audioEngine: {
    backend: AudioRealtimeBackend;
    contextState: AudioContextState | 'uninitialized';
    deviceSampleRate: number;
    projectSampleRate: SessionSampleRate;
    srcActive: boolean;
    sampleRateMismatchWarning: string | null;
    pcmBitDepth: 24;
    error: string | null;
    status: DiagnosticSeverity;
    performanceProfile: PerformanceProfileId;
    performanceInstrumentationEnabled: boolean;
    performanceStats: DspPerformanceStats | null;
    latencyBreakdown: AudioLatencyBreakdown;
  };
  detectedInputs: AudioInputDeviceInfo[];
  detectedOutputs: AudioOutputDeviceInfo[];
  hasEnumeratedDevices: boolean;
  micConnected: boolean;
  availablePhysicalInputs: number;
  lastError: string | null;
  channels: ChannelConnectionDiagnostic[];
  inputRoutingAudit?: InputRoutingAuditReport;
  outputs: {
    masterFader: number;
    phonesLevel: number;
    auxReturnGain: number;
    monitoringMode: MonitoringMode;
    lineOutStatus: DiagnosticSeverity;
    lineOutNote: string;
    phonesStatus: DiagnosticSeverity;
    phonesNote: string;
    mixdownWavStatus: DiagnosticSeverity;
    mixdownWavNote: string;
  };
}

export interface EngineLiveTelemetry {
  telemetry: KernelTelemetrySnapshot;
  transport: ReturnType<TransportEngine['getSnapshot']>;
  reelGeometry: ReelGeometry;
}

function createInitialTransportSnapshot(): TransportSnapshot {
  return {
    state: 'STOP',
    positionMeters: 0,
    linearVelocityMetersPerSec: 0,
    headEngagement: 0,
    pitchFraction: 0,
    zeroReferenceMeters: 0,
  };
}

function createInitialReelGeometry(): ReelGeometry {
  return {
    supplyRadiusMeters: 0,
    takeUpRadiusMeters: 0,
    supplyAngularVelocityRadPerSec: 0,
    takeUpAngularVelocityRadPerSec: 0,
  };
}

const MAX_PRINTED_DEMO_CACHE_ENTRIES = 2;

const PRINTED_DEMO_CACHE = new Map<
  string,
  {
    tracks: [Float32Array, Float32Array, Float32Array, Float32Array];
    activity?: TrackSignalActivityTuple;
  }
>();

let activeAudioEngineCount = 0;

function getPrintedDemoCacheEntry(cacheKey: string) {
  const existing = PRINTED_DEMO_CACHE.get(cacheKey);
  if (!existing) return undefined;
  PRINTED_DEMO_CACHE.delete(cacheKey);
  PRINTED_DEMO_CACHE.set(cacheKey, existing);
  return existing;
}

function setPrintedDemoCacheEntry(
  cacheKey: string,
  entry: {
    tracks: [Float32Array, Float32Array, Float32Array, Float32Array];
    activity?: TrackSignalActivityTuple;
  }
): void {
  if (PRINTED_DEMO_CACHE.has(cacheKey)) {
    PRINTED_DEMO_CACHE.delete(cacheKey);
  }
  while (PRINTED_DEMO_CACHE.size >= MAX_PRINTED_DEMO_CACHE_ENTRIES) {
    const oldestKey = PRINTED_DEMO_CACHE.keys().next().value;
    if (oldestKey === undefined) break;
    PRINTED_DEMO_CACHE.delete(oldestKey);
  }
  PRINTED_DEMO_CACHE.set(cacheKey, entry);
}

export function getDemoCacheStats(): {
  printedEntries: number;
  maxPrintedEntries: number;
  activeEngineCount: number;
} {
  return {
    printedEntries: PRINTED_DEMO_CACHE.size,
    maxPrintedEntries: MAX_PRINTED_DEMO_CACHE_ENTRIES,
    activeEngineCount: activeAudioEngineCount,
  };
}

export function clearPrintedDemoCache(): void {
  PRINTED_DEMO_CACHE.clear();
  clearDemoStemsCache();
}

/**
 * Coordinates real-time Web Audio execution (AudioWorklet primary engine running
 * Tascam244DspKernel at the active session sample rate — 44.1 kHz or 48 kHz — with
 * isolated ScriptProcessorNode fallback only when AudioWorklet is unavailable or fails),
 * physical TransportEngine, RecordingEngine, immutable source assets, Cassette lifecycle,
 * and Offline 24-bit rendering.
 */
export class AudioEngine {
  private readonly caseHost: PortastudioCase;
  private hardwareConfig: PortastudioHardwareConfig;
  private _machine: Machine;
  public readonly recordingEngine: RecordingEngine;

  public get machine(): Machine {
    return this._machine;
  }

  public getHardwareConfig(): PortastudioHardwareConfig {
    return this.hardwareConfig;
  }

  public getSignalArchitecture(): SignalArchitectureSpec {
    return resolveSignalArchitecture(this.hardwareConfig);
  }

  public validateSignalArchitecture(): SignalArchitectureValidation {
    return validateSessionSignalArchitecture(this.session, this.hardwareConfig);
  }

  public getCaseContainer(): PortastudioCase {
    return this.caseHost;
  }

  private ctx: AudioContext | null = null;
  private ctxStateChangeCleanup: (() => void) | null = null;
  private initPromise: Promise<AudioContext> | null = null;
  private reconfiguringAudioContext = false;
  private audioContextRecoveryInFlight: Promise<AudioContext> | null = null;
  private preservedStreamsForContextRecovery: Array<{
    deviceId: string;
    stream: MediaStream;
    streamId: string;
    channelCount: number;
    listedAtConnect: boolean;
    trackLabel: string;
    trackChannelCount: number | null;
    trackSettings: Record<string, unknown> | null;
    trackCapabilities: Record<string, unknown> | null;
  }> = [];
  private workletNode: AudioWorkletNode | null = null;
  // Compatibility fallback node ONLY (never allocated or used when AudioWorklet succeeds)
  private fallbackProcessorNode: ScriptProcessorNode | null = null;
  private fallbackInResamplers: StreamingCubicResampler[] | null = null;
  private fallbackOutResamplerL: StreamingCubicResampler | null = null;
  private fallbackOutResamplerR: StreamingCubicResampler | null = null;
  private fallbackInQueue: Float32Array[] | null = null;
  private fallbackInRingReadIdx: number[] | null = null;
  private fallbackInRingCount: number[] | null = null;
  private fallbackResampIn: Float32Array[] | null = null;
  private fallbackOutL: Float32Array | null = null;
  private fallbackOutR: Float32Array | null = null;
  private fallbackLineOutL: Float32Array | null = null;
  private fallbackLineOutR: Float32Array | null = null;
  private fallbackIdentityInputs: Float32Array[] | null = null;
  private fallbackSilentInput: Float32Array | null = null;
  private readonly fallbackPerInputDelaySamples: number[] = [0, 0, 0, 0, 0, 0];
  private fallbackHasPerInputAlign = false;
  private fallbackInputAlignRings: Float32Array[] | null = null;
  private readonly fallbackInputAlignWriteIdx: number[] = [0, 0, 0, 0, 0, 0];
  private fallbackAlignedInScratch: Float32Array[] | null = null;

  private inputMerger: ChannelMergerNode | null = null;
  private slotInputGains: (GainNode | null)[] | null = null;
  private slotAnalysers: (AnalyserNode | null)[] | null = null;
  private slotRoutingSignatures: (string | null)[] = new Array(6).fill(null);
  private analyserScratch: Float32Array<ArrayBuffer> | null = null;
  private probeSinkGain: GainNode | null = null;
  private deviceStreams = new Map<
    string,
    {
      deviceId: string;
      stream: MediaStream;
      streamId: string;
      source: MediaStreamAudioSourceNode;
      splitter: ChannelSplitterNode | null;
      probeSplitter: ChannelSplitterNode | null;
      probeAnalysers: AnalyserNode[] | null;
      channelCount: number;
      listedAtConnect: boolean;
      trackLabel: string;
      trackChannelCount: number | null;
      trackSettings: Record<string, unknown> | null;
      trackCapabilities: Record<string, unknown> | null;
      streamInterrupted?: boolean;
    }
  >();
  private nextSyntheticStreamSeq = 0;
  private inputRoutingDebugLogging = false;
  private lastInputRoutingAudit: ChannelInputRoutingAuditEntry[] = [];
  private deviceStreamTrackCleanups = new Map<string, () => void>();
  private interruptedDeviceIds = new Set<string>();
  private lastKnownChannelCounts = new Map<string, number>();
  private enumeratedAudioDevices: Array<{
    deviceId: string;
    rawLabel: string;
    label: string;
    groupId?: string;
  }> = [];
  private enumeratedOutputDevices: Array<{ deviceId: string; label: string }> = [];
  private selectedOutputDeviceId: string | null = null;
  private lastEnumeratedOutputSignature: string | null = null;
  private customInputLabels: CustomInputLabelsMap = loadCustomInputLabels();
  private physicalChannelMappings: PhysicalChannelCalibrationMap = loadPhysicalChannelMappings();
  private explicitlyBoundDefaultChannels = new Set<number>();
  private explicitlyConfiguredInputSlotsByMachine = new Map<MachineId, Set<number>>();
  private pendingDeviceConnectPromises = new Map<
    string,
    Promise<{ ok: boolean; deviceId: string; channels: number; error?: string }>
  >();
  private hasEnumeratedDeviceLabels = false;
  private hasCompletedEnumeration = false;
  private hasEnumeratedZeroInputs = false;
  private audioDeviceCatalogDirty = true;
  private audioDeviceCatalogEpoch = 0;
  private deviceEnumerationSeq = 0;
  private lastEnumeratedMicPermissionState: 'granted' | 'prompt' | 'denied' | 'unknown' = 'unknown';
  private inFlightDeviceEnumeration: {
    seq: number;
    epoch: number;
    promise: Promise<AudioInputDeviceInfo[]>;
  } | null = null;
  private readonly audioDeviceCatalogListeners = new Set<() => void>();
  private micPermissionState: 'granted' | 'prompt' | 'denied' | 'unknown' = 'unknown';
  private deviceChangeHandler: (() => void) | null = null;
  private micStream: MediaStream | null = null;
  private micSource: MediaStreamAudioSourceNode | null = null;
  private micSplitter: ChannelSplitterNode | null = null;
  private micInputGain: GainNode | null = null;
  private testSynthGain: GainNode | null = null;

  private audioBackend: AudioRealtimeBackend = 'uninitialized';
  private deviceSampleRate: number = PROJECT_SAMPLE_RATE;
  private srcActive = false;
  private sampleRateMismatchWarning: string | null = null;
  private workletInputSrcConversions = 0;
  private workletOutputSrcConversions = 0;
  private fallbackInputSrcConversions = 0;
  private fallbackOutputSrcConversions = 0;
  private workletPdcLatencySamples = 0;
  private workletLimiterLookaheadSamples = 0;
  private workletActiveMonitorPlaybackDelaySamples = 0;
  private lastComputedLatencyPlan: ComputedLatencyPlan | null = null;
  private lastPushedWorkletRecordCompSamples = -1;
  private readonly lastPushedWorkletPerInputDelays: number[] = [0, 0, 0, 0, 0, 0];
  private activeTakeLockedRecordCompSamples: number | null = null;
  private deferredMidTakeLatencyRecalc = false;
  private allowCompensationUpdateDuringTake = false;
  private readonly deviceLatencyCalibrations: Map<string, DeviceLatencyCalibrationEntry>;
  private loopbackCalibrationRunning = false;
  private pendingPerformanceProfileState: PerformanceProfileId | null = null;
  private hasWorkletTelemetry = false;
  private workletLatencyTelemetryDirty = false;
  private idleTelemetry: KernelTelemetrySnapshot;
  // Pre-allocated double-buffered live telemetry slots (zero 30 Hz GC, preserves Object.is transitions for React)
  private telemetrySlots: [KernelTelemetrySnapshot, KernelTelemetrySnapshot];
  private activeTelemetrySlot = 0;
  private fallbackTelemetryScratch: KernelTelemetrySnapshot | null = null;
  private readonly transportSlots: [TransportSnapshot, TransportSnapshot] = [
    createInitialTransportSnapshot(),
    createInitialTransportSnapshot(),
  ];
  private activeTransportSlot = 0;
  private readonly reelGeometrySlots: [ReelGeometry, ReelGeometry] = [
    createInitialReelGeometry(),
    createInitialReelGeometry(),
  ];
  private activeReelGeometrySlot = 0;
  private lastReelPositionMeters = Number.NaN;
  private lastReelTotalLengthMeters = Number.NaN;
  private lastReelVelocityMetersPerSec = Number.NaN;
  private lastReelFormatRef: CassetteFormatSpec | null = null;
  private readonly liveTelemetrySlots: [EngineLiveTelemetry, EngineLiveTelemetry];
  private activeLiveTelemetrySlot = 0;
  private lastEmittedLiveTelemetry: EngineLiveTelemetry | null = null;
  private workletError: string | null = null;
  private workletErrorCount = 0;
  private audioInputError: string | null = null;
  private audioEngineError: string | null = null;
  private loopError: string | null = null;
  private lastAudioErrorCategory: AudioDiagnosticCategory = 'none';
  private signalObservedPerChannel: boolean[] = [false, false, false, false, false, false];
  private lastSignalPeakPerChannel: number[] = [0, 0, 0, 0, 0, 0];
  private pendingTapeSyncResolvers = new Map<string, () => void>();
  private readonly options: AudioEngineOptions;
  private readonly immutableSources = new Map<string, ImmutableSourceAsset>();
  private performanceProfileState: PerformanceProfileId = DEFAULT_PERFORMANCE_PROFILE;
  private performanceInstrumentationEnabled = false;
  private hasPerfStats = false;
  private readonly perfStatsSlot: DspPerformanceStats;
  private readonly fallbackPerfTracker: PerformanceInstrumentationTracker;

  private session: Tascam244Session;
  private cassette: CassetteState;
  private tape: SparseTapeMedium;
  private secondaryCassette: CassetteState | null = null;
  private secondaryTape: SparseTapeMedium | null = null;
  private transport: TransportEngine;
  // Lazily created ONLY when ScriptProcessorNode fallback is activated (never duplicated under AudioWorklet)
  private kernel: Tascam244DspKernel | null = null;

  private availablePhysicalInputs = 2;
  private externalSourceMode: 'microphone' | 'test-synth' = 'microphone';
  private activeRecordStartMeters: number | null = null;
  private activeRecordTracks: Array<0 | 1 | 2 | 3> = [];
  private activeFostexLiveTrackStartMeters: [number | null, number | null, number | null, number | null] = [
    null,
    null,
    null,
    null,
  ];
  private activeYamahaLiveTrackStartMeters: [number | null, number | null, number | null, number | null] = [
    null,
    null,
    null,
    null,
  ];
  private activeRecordGen = 1;
  private lastShuttleMeters = 0;
  private auxReturnGainState = 0;
  private auxLoopbackState = false;
  private phonesLevelState = 0;
  private accessInsertsState: UniversalProcessorType[] = [
    'bypass',
    'bypass',
    'bypass',
    'bypass',
    'bypass',
    'bypass',
  ];
  private trackSignalActivity: TrackSignalActivityTuple = EMPTY_TRACK_SIGNAL_ACTIVITY;
  private readonly tapeActivityCache = new TapeActivityIncrementalCache();
  private lastLiveTapeSyncMs = 0;
  private lastLiveSecondaryTapeSyncMs = 0;
  private workletTapeEpoch: { primary: number; secondary: number } = { primary: 1, secondary: 1 };
  private workletTransportSeq = 0;
  private workletMayHavePendingTapeSync = false;
  private static readonly EMPTY_PCM_FLOAT32 = new Float32Array(0);
  private cachedTrackPcmSnapshot: {
    tapeInstanceId: number;
    sampleRate: SessionSampleRate;
    tracks: Array<{ revision: number; buffer: Float32Array }>;
  } | null = null;
  private lastTelemetryAudioCtxTimeSec: number | null = null;
  private lastTelemetryPosMeters = 0;
  private lastTelemetryVelocityMps = 0;
  private lastTelemetryTransportState: TransportSnapshot['state'] = 'STOP';
  private readonly activeLatchedSegments = new Map<
    AutomationTargetKey,
    { startMeters: number; value: number }
  >();
  private readonly workletSyncTrackers: {
    primary: {
      contiguousSeq: number;
      receivedOutOfOrderSeqs: Set<number>;
      lastAppliedSeqByTrack: [Map<number, number>, Map<number, number>, Map<number, number>, Map<number, number>];
    };
    secondary: {
      contiguousSeq: number;
      receivedOutOfOrderSeqs: Set<number>;
      lastAppliedSeqByTrack: [Map<number, number>, Map<number, number>, Map<number, number>, Map<number, number>];
    };
  } = {
    primary: {
      contiguousSeq: 0,
      receivedOutOfOrderSeqs: new Set<number>(),
      lastAppliedSeqByTrack: [new Map(), new Map(), new Map(), new Map()],
    },
    secondary: {
      contiguousSeq: 0,
      receivedOutOfOrderSeqs: new Set<number>(),
      lastAppliedSeqByTrack: [new Map(), new Map(), new Map(), new Map()],
    },
  };
  private inspectedReelTapeSlotId: string | null = null;
  private ensuredRoutingRef: UniversalRoutingGraphConfig | null = null;
  private ensuredRoutingMachineId: MachineId | null = null;
  private lastSanitizedRoutingRef: UniversalRoutingGraphConfig | null = null;
  private lastSanitizedRoutingMachineId: MachineId | null = null;
  private lastAccessSyncedRoutingRef: UniversalRoutingGraphConfig | null = null;
  private lastAccessSyncedMachineId: MachineId | null = null;
  private universalRoutingRevision = 0;
  private lastAppliedTransportLoopKey: string | null = null;
  private lastKernelAppliedRoutingRef: UniversalRoutingGraphConfig | null = null;
  private workletSyncedState: {
    workletNode: AudioWorkletNode;
    machineId: MachineId;
    sampleRate: SessionSampleRate;
    totalLengthMeters: number;
    tapeEpochPrimary: number;
    tapeEpochSecondary: number;
    recordedTrackCount: number;
    recordedSpeedMetersPerSec: number;
    channels: ChannelMixerState[];
    recordingMode: RecordingMode;
    monitoringMode: MonitoringMode;
    dbxEnabled: boolean;
    dbxTracks12Enabled: boolean;
    dbxTracks34Enabled: boolean;
    dbxTrack4SyncBypass: boolean;
    dolbyCServiceBypass: boolean;
    fostexTrackRecStates: TrackRecordState[];
    fostexPhonesSource: FostexPhonesSource;
    fostexMeterMode: FostexMeterMode;
    fostexAuxInLevels: [number, number];
    masterFader: number;
    auxReturnGain: number;
    auxLoopback: boolean;
    phonesLevel: number;
    availablePhysicalInputs: number;
    cassetteProfileKey: string;
    secondaryCassetteProfileKey: string | null;
    loopKey: string;
    universalRoutingRevision: number;
    extensionRef: unknown;
    headCouplingCassetteRef: CassetteState | null;
    headCouplingSpeedMps: number | undefined;
    headCouplingLabRef: Partial<ExperimentalLabConfig> | null | undefined;
    automationRef: CaseAutomationState | null;
    performanceProfile: PerformanceProfileId;
    performanceInstrumentationEnabled: boolean;
  } | null = null;
  private experimentalLabConfig: ExperimentalLabConfig = DEFAULT_EXPERIMENTAL_LAB_CONFIG;
  private readonly previewHeadCoupler = new PhysicalTapeHeadCoupler(PROJECT_SAMPLE_RATE);
  private realtimeMixdownRecording = false;
  private realtimeMixdownLeftChunks: Float32Array[] = [];
  private realtimeMixdownRightChunks: Float32Array[] = [];
  private realtimeMixdownSampleCount = 0;
  private hasRealtimeMixdownTake = false;
  private realtimeMixdownStartedAtIso: string | null = null;
  private realtimeMixdownStartMeters = 0;
  private realtimeMixdownEndMeters = 0;
  private realtimeMixdownPeakLinear = 0;
  private realtimeMixdownSumSq = 0;
  private realtimeMixdownHasClipping = false;
  private realtimeMixdownLastError: string | null = null;

  private disposed = false;
  private onUpdate?: () => void;
  private readonly liveTelemetryListeners = new Set<(live: EngineLiveTelemetry) => void>();

  constructor(onUpdate?: () => void, options: AudioEngineOptions = {}) {
    activeAudioEngineCount += 1;
    this.onUpdate = onUpdate;
    this.options = options;
    this.deviceLatencyCalibrations = loadPersistedDeviceLatencyCalibrations();
    const sampleRate = resolveSessionSampleRate(options.sampleRate, PROJECT_SAMPLE_RATE);
    this.deviceSampleRate = sampleRate;
    this.previewHeadCoupler.setSampleRate(sampleRate);

    this.performanceProfileState = options.performanceProfile
      ? resolvePerformanceProfile(options.performanceProfile).id
      : DEFAULT_PERFORMANCE_PROFILE;
    this.performanceInstrumentationEnabled = Boolean(options.performanceInstrumentationEnabled);
    this.perfStatsSlot = createInitialPerformanceStats(
      sampleRate,
      this.performanceProfileState,
      this.performanceInstrumentationEnabled
    );
    this.fallbackPerfTracker = new PerformanceInstrumentationTracker(
      sampleRate,
      this.performanceProfileState,
      this.performanceInstrumentationEnabled
    );

    this.caseHost = new PortastudioCase(options.machineId);
    const resolved = this.caseHost.resolveMachine(options.machineId);
    this.hardwareConfig = resolved.hardwareConfig;
    this._machine = resolved.machine;
    this.recordingEngine = new RecordingEngine(this.hardwareConfig);

    const chCount = this.hardwareConfig.controls.channelCount;
    this.idleTelemetry = createIdleTelemetrySnapshot(chCount);
    this.telemetrySlots = [
      createIdleTelemetrySnapshot(chCount),
      createIdleTelemetrySnapshot(chCount),
    ];

    this.cassette = createCassetteState({
      id: `cas-${this.hardwareConfig.identity.machineId}-initial`,
      label: `SESIÓN · ${this.hardwareConfig.identity.shortName}`,
      formulationId: 'tdk-sa',
      lengthCode: this.hardwareConfig.cassette.defaultLengthCode,
      hardwareConfig: this.hardwareConfig,
    });

    this.tape = new SparseTapeMedium(
      this.cassette.totalLengthMeters,
      this.hardwareConfig.cassette.defaultFormatSpec.nominalSpeedMetersPerSec,
      sampleRate,
      this.hardwareConfig.controls.trackCount
    );
    if (this.hardwareConfig.controls.hasSecondaryStereoDeck) {
      const secBase = createCassetteState({
        id: 'cas-sec-initial',
        label: 'MASTER ESTÉREO · XA-5500',
        formulationId: 'tdk-sa',
        lengthCode: 'C-60',
      });
      this.secondaryCassette = {
        ...secBase,
        format: 'conventional-stereo-cassette',
        originMachineId: this.hardwareConfig.identity.machineId,
        totalLengthMeters: 85.725,
        durationMinutes: 30,
      };
      this.secondaryTape = new SparseTapeMedium(85.725, 0.047625, sampleRate, 2);
    }
    this.transport = new TransportEngine(
      this.cassette.totalLengthMeters,
      this.hardwareConfig.transport,
      this.hardwareConfig.cassette.defaultFormatSpec,
      extractTransportControls(this.hardwareConfig.controls)
    );
    this.transport.setMediumWowFlutterPercent(
      computeCassetteAdditionalWowFlutterPercent(this.cassette)
    );
    this.session = createInitialSessionForMachine({
      id: `sess-${this.hardwareConfig.identity.machineId}-initial`,
      cassetteId: this.cassette.id,
      machineId: this.hardwareConfig.identity.machineId,
      sampleRate,
    });

    this.transport.fillSnapshot(this.transportSlots[0]);
    this.transport.fillSnapshot(this.transportSlots[1]);
    fillReelGeometry(
      this.reelGeometrySlots[0],
      this.transportSlots[0].positionMeters,
      this.cassette.totalLengthMeters,
      this.transportSlots[0].linearVelocityMetersPerSec,
      this.hardwareConfig.cassette.defaultFormatSpec
    );
    fillReelGeometry(
      this.reelGeometrySlots[1],
      this.transportSlots[0].positionMeters,
      this.cassette.totalLengthMeters,
      this.transportSlots[0].linearVelocityMetersPerSec,
      this.hardwareConfig.cassette.defaultFormatSpec
    );
    this.lastReelPositionMeters = this.transportSlots[0].positionMeters;
    this.lastReelTotalLengthMeters = this.cassette.totalLengthMeters;
    this.lastReelVelocityMetersPerSec = this.transportSlots[0].linearVelocityMetersPerSec;
    this.lastReelFormatRef = this.hardwareConfig.cassette.defaultFormatSpec;
    this.liveTelemetrySlots = [
      {
        telemetry: this.idleTelemetry,
        transport: this.transportSlots[0],
        reelGeometry: this.reelGeometrySlots[0],
      },
      {
        telemetry: this.idleTelemetry,
        transport: this.transportSlots[0],
        reelGeometry: this.reelGeometrySlots[0],
      },
    ];

    this.recomputeTrackSignalActivity();
    this.session.automation = sanitizeCaseAutomationState(
      this.session.automation,
      this.getAutomationContext()
    );
    this.syncPreviewHeadCoupler();
    this.syncSessionToKernel(true, 'none');
    this.persistCurrentWorkspaceToCase(true);

    const md = this.getMediaDevicesApi();
    if (md?.addEventListener) {
      this.deviceChangeHandler = () => {
        this.audioDeviceCatalogDirty = true;
        this.audioDeviceCatalogEpoch += 1;
        void this.refreshAudioInputDevices();
      };
      md.addEventListener('devicechange', this.deviceChangeHandler);
    }
  }

  private resizeTelemetryBuffersForActiveMachine(): void {
    const chCount = this.hardwareConfig.controls.channelCount;
    if (this.idleTelemetry.channelMeters.length === chCount) return;
    this.idleTelemetry = createIdleTelemetrySnapshot(chCount);
    this.telemetrySlots = [
      createIdleTelemetrySnapshot(chCount),
      createIdleTelemetrySnapshot(chCount),
    ];
    this.activeTelemetrySlot = 0;
    this.fallbackTelemetryScratch = null;
    this.liveTelemetrySlots[0].telemetry = this.idleTelemetry;
    this.liveTelemetrySlots[1].telemetry = this.idleTelemetry;
  }

  private getActiveNominalSpeedMetersPerSec(): number {
    if (this.hardwareConfig.controls.hasDualTapeSpeed && this.transport.getTapeSpeedIps() === 1.875) {
      return 0.047625;
    }
    return this.hardwareConfig.tapeSpeed.nominalSpeedMetersPerSec;
  }

  private syncCassetteDurationForActiveSpeed(): void {
    if (this.cassette.isPermanentReference) return;
    const speed = Math.max(1e-6, this.getActiveNominalSpeedMetersPerSec());
    const nextMin = this.cassette.totalLengthMeters / (speed * 60);
    if (Math.abs(this.cassette.durationMinutes - nextMin) > 1e-4) {
      this.cassette = {
        ...this.cassette,
        durationMinutes: nextMin,
      };
    }
  }

  private persistCurrentWorkspaceToCase(captureBaselineSignature = false): void {
    this.session.transport = this.transport.getSnapshot();
    this.session.auxReturnGain = this.auxReturnGainState;
    this.session.auxLoopback = this.auxLoopbackState;
    this.session.phonesLevel = this.phonesLevelState;
    this.caseHost.saveWorkspace(
      {
        machineId: this.hardwareConfig.identity.machineId,
        hardwareConfig: this.hardwareConfig,
        machine: this._machine,
        cassette: this.cassette,
        tape: this.tape,
        ...(this.secondaryCassette && this.secondaryTape
          ? {
              secondaryCassette: this.secondaryCassette,
              secondaryTape: this.secondaryTape,
            }
          : {}),
        session: this.session,
        transportSnapshot: this.session.transport,
        auxReturnGain: this.auxReturnGainState,
        auxLoopback: this.auxLoopbackState,
        phonesLevel: this.phonesLevelState,
        availablePhysicalInputs: this.availablePhysicalInputs,
        externalSourceMode: this.externalSourceMode,
        immutableSources: this.immutableSources,
      },
      { captureBaselineSignature }
    );
  }

  private releaseInactiveRuntimeResourcesOnSwitch(): void {
    this.releaseLocalKernel();
    this.resetCachedLiveTelemetry();
    this.analyserScratch = null;
    this.fallbackTelemetryScratch = null;
    if (this.audioBackend !== 'scriptprocessor-fallback') {
      this.fallbackIdentityInputs = null;
      this.fallbackSilentInput = null;
      this.fallbackInResamplers = null;
      this.fallbackOutResamplerL = null;
      this.fallbackOutResamplerR = null;
      this.fallbackInQueue = null;
      this.fallbackInRingReadIdx = null;
      this.fallbackInRingCount = null;
      this.fallbackResampIn = null;
      this.fallbackOutL = null;
      this.fallbackOutR = null;
      this.fallbackLineOutL = null;
      this.fallbackLineOutR = null;
    } else {
      if (this.fallbackInResamplers) {
        for (let i = 0; i < this.fallbackInResamplers.length; i++) {
          this.fallbackInResamplers[i].reset();
        }
      }
      this.fallbackOutResamplerL?.reset();
      this.fallbackOutResamplerR?.reset();
      this.fallbackInRingReadIdx?.fill(0);
      this.fallbackInRingCount?.fill(0);
    }

    this.activeLatchedSegments.clear();
    this.lastInputRoutingAudit = [];
    this.cachedTrackPcmSnapshot = null;
    this.workletMayHavePendingTapeSync = false;
    this.resetWorkletDeckSyncState('primary');
    this.resetWorkletDeckSyncState('secondary');
    for (const resolve of this.pendingTapeSyncResolvers.values()) {
      resolve();
    }
    this.pendingTapeSyncResolvers.clear();

    if (this.realtimeMixdownRecording) {
      this.realtimeMixdownRecording = false;
      this.postWorkletMessage({ type: 'setRealtimeMixdownRecording', enabled: false });
    }
    this.realtimeMixdownLeftChunks = [];
    this.realtimeMixdownRightChunks = [];
    this.realtimeMixdownSampleCount = 0;
    this.hasRealtimeMixdownTake = false;
    this.realtimeMixdownStartedAtIso = null;
    this.realtimeMixdownStartMeters = 0;
    this.realtimeMixdownEndMeters = 0;
    this.realtimeMixdownPeakLinear = 0;
    this.realtimeMixdownSumSq = 0;
    this.realtimeMixdownHasClipping = false;
    this.realtimeMixdownLastError = null;

    this.signalObservedPerChannel.fill(false);
    this.lastSignalPeakPerChannel.fill(0);
    this.lastTelemetryAudioCtxTimeSec = null;
    this.lastTelemetryPosMeters = 0;
    this.lastTelemetryVelocityMps = 0;
    this.lastTelemetryTransportState = 'STOP';
    this.lastReelPositionMeters = Number.NaN;
    this.lastReelTotalLengthMeters = Number.NaN;
    this.lastReelVelocityMetersPerSec = Number.NaN;
    this.fallbackPerfTracker.resetCounters();
  }

  private releaseInactiveCaseWorkspaces(deactivatedMachineId?: MachineId): void {
    const protectedTapes = new Set<SparseTapeMedium>();
    protectedTapes.add(this.tape);
    if (this.secondaryTape) {
      protectedTapes.add(this.secondaryTape);
    }
    this.caseHost.releaseInactiveWorkspaceResources(deactivatedMachineId, {
      protectedTapes,
      activeImmutableSourceIds: new Set(this.immutableSources.keys()),
    });
  }

  private isDbxActiveForTrack(trackIndex?: number): boolean {
    if (
      this.hardwareConfig.noiseReduction.system !== 'dbx-type-ii' ||
      !this.session.mixer.dbxGlobalEnabled
    ) {
      return false;
    }
    if (trackIndex === undefined) return true;
    const t12 = this.session.mixer.dbxTracks12Enabled ?? true;
    const t34 = this.session.mixer.dbxTracks34Enabled ?? true;
    const t4Sync = Boolean(this.session.mixer.dbxTrack4SyncBypass);
    if (trackIndex <= 1) return t12;
    if (trackIndex === 2) return t34;
    if (trackIndex === 3) return t34 && !t4Sync;
    return false;
  }

  private getYamahaTrackDolbyMode(trackIndex?: number): Mt44DolbyMode {
    const ext = this.getYamahaMt44Extension();
    const idx = Math.max(0, Math.min(3, trackIndex ?? 0));
    return ext.mt44.tracks[idx]?.dolbyMode ?? 'off';
  }

  private createActiveRecordNrEncoder(
    trackIndex?: number
  ): {
    processSample: (x: number) => number;
    processBlock?: (src: Float32Array, dst: Float32Array, count: number, scale?: number) => void;
  } | null {
    if (this.isDbxActiveForTrack(trackIndex)) {
      return new DbxTypeIIEncoder(this.session.sampleRate);
    }
    if (this.hardwareConfig.noiseReduction.system === 'dolby-b-c') {
      const mode = this.getYamahaTrackDolbyMode(trackIndex);
      if (mode === 'off') return null;
      const ch = new Mt44DolbyNe652Channel(this.session.sampleRate);
      ch.setMode(mode);
      return {
        processSample: (x: number) => ch.processEncodeSample(x),
        processBlock: (src: Float32Array, dst: Float32Array, count: number, scale = 1) =>
          ch.processEncodeBlock(src, dst, count, scale),
      };
    }
    if (
      this.hardwareConfig.noiseReduction.system === 'dolby-c' &&
      !this.session.mixer.dolbyCServiceBypass
    ) {
      return new DolbyCEncoder(this.session.sampleRate);
    }
    if (this.hardwareConfig.identity.machineId === 'clarion-5500') {
      return this.getClarion5500Extension().xd5500.dolbyBEnabled
        ? new DolbyBEncoder(this.session.sampleRate)
        : null;
    }
    if (this.hardwareConfig.identity.machineId === 'fostex-x15') {
      return this.getFostexX15Extension().dolbyBEnabled
        ? new DolbyBEncoder(this.session.sampleRate, FOSTEX_X15_DOLBY_B_CONFIG)
        : null;
    }
    if (
      this.hardwareConfig.noiseReduction.system === 'dolby-b' &&
      this.hardwareConfig.noiseReduction.enabledByDefault
    ) {
      return new DolbyBEncoder(this.session.sampleRate);
    }
    return null;
  }

  private seedDemoCassetteContent(): void {
    const sampleRate = this.session.sampleRate;
    const endMeters = nominalSecondsToMeters(
      getDemoFourTrackDurationSeconds(sampleRate),
      this.hardwareConfig.tapeSpeed.nominalSpeedMetersPerSec
    );
    const isYamaha = this.hardwareConfig.identity.machineId === 'yamaha-mt44';
    const isClarion = this.hardwareConfig.identity.machineId === 'clarion-5500';
    const isFostexX15 = this.hardwareConfig.identity.machineId === 'fostex-x15';
    const isCutec = this.hardwareConfig.identity.machineId === 'cutec-mr402';
    const isTeac144 = this.hardwareConfig.identity.machineId === 'teac-144';
    const isTascam244 = this.hardwareConfig.identity.machineId === 'tascam-244';
    const isFostex250 = this.hardwareConfig.identity.machineId === 'fostex-250';
    const clarionDolbyB = isClarion ? this.getClarion5500Extension().xd5500.dolbyBEnabled : false;
    const x15DolbyB = isFostexX15 ? this.getFostexX15Extension().dolbyBEnabled : false;
    const yamahaDolbyModes: [Mt44DolbyMode, Mt44DolbyMode, Mt44DolbyMode, Mt44DolbyMode] = isYamaha
      ? [
          this.getYamahaTrackDolbyMode(0),
          this.getYamahaTrackDolbyMode(1),
          this.getYamahaTrackDolbyMode(2),
          this.getYamahaTrackDolbyMode(3),
        ]
      : ['off', 'off', 'off', 'off'];
    const useDbx =
      this.hardwareConfig.noiseReduction.system === 'dbx-type-ii' &&
      this.session.mixer.dbxGlobalEnabled;
    const useDolby =
      this.hardwareConfig.noiseReduction.system === 'dolby-b' &&
      (isClarion
        ? clarionDolbyB
        : isFostexX15
        ? x15DolbyB
        : this.hardwareConfig.noiseReduction.enabledByDefault);
    const useDolbyC =
      this.hardwareConfig.noiseReduction.system === 'dolby-c' &&
      !this.session.mixer.dolbyCServiceBypass;

    const ts = this.hardwareConfig.tapeStage;
    const cacheKey = [
      isYamaha
        ? 'yamaha-mt44-head'
        : isClarion
        ? 'clarion-xd5500-head'
        : isFostexX15
        ? 'fostex-x15'
        : isCutec
        ? 'cutec-mr402-head'
        : isTeac144
        ? 'teac-144-60574550'
        : isTascam244
        ? 'tascam-244-5600064600'
        : isFostex250
        ? 'fostex-250-head'
        : 'std',
      sampleRate,
      this.cassette.formulationId,
      useDbx ? 1 : 0,
      useDolby ? 1 : 0,
      useDolbyC ? 1 : 0,
      isYamaha ? yamahaDolbyModes.join(',') : '',
      this.hardwareConfig.tapeSpeed.nominalSpeedMetersPerSec,
      ts?.hfSplitterHz.value ?? 'def',
      ts?.playbackEqCornerHz.value ?? 'def',
      ts?.playbackEqShelfDb.value ?? 'def',
      ts?.solDriveScale.value ?? 'def',
      ts?.noiseScale.value ?? 'def',
      ts?.hysteresisMemory?.value ?? 0,
      ts?.imModulationDepth?.value ?? 0,
    ].join('|');

    let cached = getPrintedDemoCacheEntry(cacheKey);
    if (!cached) {
      const stems = generateDemoFourTrackSession(sampleRate);
      const printed: [Float32Array, Float32Array, Float32Array, Float32Array] = [
        new Float32Array(stems[0].length),
        new Float32Array(stems[1].length),
        new Float32Array(stems[2].length),
        new Float32Array(stems[3].length),
      ];
      for (let ch = 0; ch < 4; ch++) {
        const encoder = this.createActiveRecordNrEncoder(ch);
        const mtTape = isYamaha ? new Mt44MagneticTapeChannel(sampleRate, ch) : null;
        if (mtTape) {
          mtTape.configureCassetteProfile(this.cassette.formulationId, 0.5, 1.0);
        }
        const tapeStage = isYamaha ? null : new MagneticTapeStage(sampleRate, ts, ch);
        tapeStage?.configure(
          this.cassette.formulationId,
          0.5,
          1.0,
          isClarion || isFostexX15 || isCutec ? 70 : undefined
        );
        if (isFostexX15) {
          tapeStage?.setTapeSpeedRatio(0.5);
        }
        const teac144RecHead = isTeac144
          ? new Teac144RecordHeadStage(sampleRate, this.buildTeac144HeadStageParams(this.hardwareConfig))
          : null;
        const tascam244RecHead = isTascam244
          ? new Tascam244RecordHeadStage(sampleRate, this.buildTascam244HeadStageParams(this.hardwareConfig))
          : null;
        const fostex250RecHead = isFostex250
          ? new Fostex250RecordHeadStage(sampleRate, this.buildFostex250HeadStageParams(this.hardwareConfig))
          : null;
        const yamahaMt44RecHead = isYamaha
          ? new YamahaMt44RecordHeadStage(sampleRate, this.buildYamahaMt44HeadStageParams(this.hardwareConfig))
          : null;
        const cutecMr402RecHead = isCutec
          ? new CutecMr402RecordHeadStage(sampleRate, this.buildCutecMr402HeadStageParams(this.hardwareConfig))
          : null;
        const clarionXd5500RecHead = isClarion
          ? new ClarionXd5500RecordHeadStage(sampleRate, this.buildClarionXd5500HeadStageParams(this.hardwareConfig))
          : null;

        const src = stems[ch];
        const dst = printed[ch];
        const len = src.length;
        if (encoder?.processBlock) {
          encoder.processBlock(src, dst, len, NOMINAL_0VU_INTERNAL);
          if (mtTape) {
            mtTape.processRecordBlock(dst, dst, len, false, 1);
            yamahaMt44RecHead?.processRecordBlockInPlace(dst, len);
          } else {
            clarionXd5500RecHead?.processRecordBlockInPlace(dst, len);
            tapeStage!.processRecordBlock(dst, dst, len, 1);
            teac144RecHead?.processRecordBlockInPlace(dst, len);
            tascam244RecHead?.processRecordBlockInPlace(dst, len);
            fostex250RecHead?.processRecordBlockInPlace(dst, len);
            cutecMr402RecHead?.processRecordBlockInPlace(dst, len);
          }
        } else if (!encoder) {
          if (mtTape) {
            mtTape.processRecordBlock(src, dst, len, false, NOMINAL_0VU_INTERNAL);
            yamahaMt44RecHead?.processRecordBlockInPlace(dst, len);
          } else if (clarionXd5500RecHead) {
            clarionXd5500RecHead.processRecordBlock(src, dst, len);
            tapeStage!.processRecordBlock(dst, dst, len, NOMINAL_0VU_INTERNAL);
          } else {
            tapeStage!.processRecordBlock(src, dst, len, NOMINAL_0VU_INTERNAL);
            teac144RecHead?.processRecordBlockInPlace(dst, len);
            tascam244RecHead?.processRecordBlockInPlace(dst, len);
            fostex250RecHead?.processRecordBlockInPlace(dst, len);
            cutecMr402RecHead?.processRecordBlockInPlace(dst, len);
          }
        } else {
          for (let i = 0; i < len; i++) {
            const nominalSample = src[i] * NOMINAL_0VU_INTERNAL;
            const encoded = encoder.processSample(nominalSample);
            const recInput = clarionXd5500RecHead
              ? clarionXd5500RecHead.processRecordSample(encoded)
              : encoded;
            const magnetized = mtTape
              ? mtTape.processRecordSample(recInput, false)
              : tapeStage!.processRecordSample(recInput);
            dst[i] = teac144RecHead
              ? teac144RecHead.processRecordSample(magnetized)
              : tascam244RecHead
              ? tascam244RecHead.processRecordSample(magnetized)
              : fostex250RecHead
              ? fostex250RecHead.processRecordSample(magnetized)
              : yamahaMt44RecHead
              ? yamahaMt44RecHead.processRecordSample(magnetized)
              : cutecMr402RecHead
              ? cutecMr402RecHead.processRecordSample(magnetized)
              : magnetized;
          }
        }
      }
      cached = { tracks: printed };
      setPrintedDemoCacheEntry(cacheKey, cached);
    }

    for (let ch = 0; ch < 4; ch++) {
      this.tape.writeBlock(ch, 0, cached.tracks[ch], cached.tracks[ch].length);

      this.recordingEngine.commitRecordedRegion({
        session: this.session,
        cassette: this.cassette,
        trackIndex: ch as 0 | 1 | 2 | 3,
        startMeters: 0,
        endMeters,
        generation: 1,
        recordingLevel: 0,
        dbxEnabled: useDbx,
        nrMode: isYamaha
          ? yamahaDolbyModes[ch]
          : isClarion
          ? clarionDolbyB
            ? 'dolby-b'
            : 'off'
          : isFostexX15
          ? x15DolbyB
            ? 'dolby-b'
            : 'off'
          : isCutec
          ? 'off'
          : undefined,
        eraseState: 'clean',
        operationType: 'record',
      });

      if (ch < this.session.mixer.channels.length) {
        this.session.mixer.channels[ch] = {
          ...this.session.mixer.channels[ch],
          inputSelect: 'tape',
          trimDb: 0,
          eqLowMidGainDb: 0,
          eqMidHighGainDb: 0,
          auxMode: this.hardwareConfig.controls.hasChannelBus12Off34Switch ? 'post' : 'off',
          auxGain: 0,
          auxPan: 0,
          fader: getNominalChannelFaderForMachine(this.hardwareConfig.identity.machineId),
          pan: 0,
          busAssignGroup: 'off',
          directOutToRecordIn: false,
          monmixLevel: 0,
          tapeCueGain: 0,
          tapeCuePan: 0,
        };
      }
    }

    if (isYamaha) {
      this.syncYamahaRecordedRegionsFromSession();
      this.syncSessionMixerFromYamahaMt44Extension(this.getYamahaMt44Extension(), false);
    } else if (isClarion) {
      this.syncSessionMixerFromClarion5500Extension(this.getClarion5500Extension(), false);
    } else if (isFostexX15) {
      this.syncSessionMixerFromFostexX15Extension(this.getFostexX15Extension(), false);
    } else if (isCutec) {
      this.syncSessionMixerFromCutecMr402Extension(this.getCutecMr402Extension(), false);
    }

    const anyYamahaDolbyC = isYamaha && yamahaDolbyModes.some((m) => m === 'dolby-c');
    const anyYamahaDolbyB = isYamaha && yamahaDolbyModes.some((m) => m === 'dolby-b');

    // Clear seed history clutter so session starts clean
    this.session.history = [
      {
        id: 'op-init-demo',
        timestampIso: new Date().toISOString(),
        type: 'insert-cassette',
        detail: isYamaha
          ? anyYamahaDolbyC
            ? 'Cassette TDK SA C-60 (4 pistas grabadas con Dolby C) insertado.'
            : anyYamahaDolbyB
            ? 'Cassette TDK SA C-60 (4 pistas grabadas con Dolby B) insertado.'
            : 'Cassette TDK SA C-60 (4 pistas grabadas sin Dolby) insertado.'
          : useDbx
          ? 'Cassette TDK SA C-60 (4 pistas grabadas con DBX) insertado.'
          : useDolbyC
          ? 'Cassette TDK SA C-60 (4 pistas grabadas con Dolby C Type II) insertado.'
          : useDolby
          ? 'Cassette TDK SA C-60 (4 pistas grabadas con Dolby B) insertado.'
          : 'Cassette TDK SA C-60 (4 pistas grabadas sin NR) insertado.',
      },
    ];

    const resolvedNr =
      isYamaha
        ? yamahaDolbyModes.find((m) => m !== 'off') ?? 'none'
        : useDbx
        ? 'dbx-type-ii'
        : useDolbyC
        ? 'dolby-c'
        : useDolby
        ? 'dolby-b'
        : 'none';
    this.cassette = {
      ...this.cassette,
      referenceMaterialId: 'case-demo-1982-4track',
      recordedSpeedIps: this.hardwareConfig.tapeSpeed.nominalSpeedIps,
      recordedSpeedMetersPerSec: this.hardwareConfig.cassette.defaultFormatSpec.nominalSpeedMetersPerSec,
      recordedOrientation: this.hardwareConfig.cassette.defaultFormatSpec.unidirectional
        ? 'unidirectional-forward'
        : 'bidirectional',
      recordedPhysicalDistribution: buildRecordedPhysicalDistribution(
        this.cassette.format,
        this.hardwareConfig.controls.trackCount,
        CANONICAL_PERMANENT_REFERENCE_INSTRUMENTS
      ),
      recordedNrSystem: resolvedNr,
      recordedEqMicroseconds: this.hardwareConfig.heads.tapeEqMicroseconds.value,
      recordedAzimuthDeg: this.cassette.recordedAzimuthDeg ?? 0,
      recordedTrackCount: this.hardwareConfig.controls.trackCount,
      recordedFormulationId: this.cassette.formulationId,
      recordedBiasTrim: 0.5,
      recordedCalibrationTrimDb: 0,
      sourceMachineLabel: this.hardwareConfig.identity.shortName,
    };

    if (!cached.activity) {
      this.recomputeTrackSignalActivity();
      cached.activity = this.trackSignalActivity.map((segs) =>
        segs.map((s) => ({ ...s }))
      ) as TrackSignalActivityTuple;
    } else {
      this.trackSignalActivity = cached.activity.map((segs) =>
        segs.map((s) => ({ ...s }))
      ) as TrackSignalActivityTuple;
    }
  }

  private recomputeTrackSignalActivity(): void {
    const readSpeed =
      this.cassette.recordedSpeedMetersPerSec ??
      getPhysicalTapeGeometry(this.cassette.format).nominalSpeedCmPerSec / 100;
    this.trackSignalActivity = analyzeTapeSignalActivity(
      {
        tape: this.tape,
        nominalSpeedMetersPerSec: readSpeed,
        sampleRate: this.session.sampleRate,
        tracks: this.session.tracks,
      },
      this.tapeActivityCache
    );
  }

  private ensureUniversalRouting(): UniversalRoutingGraphConfig {
    const machineId = this.hardwareConfig.identity.machineId;
    if (!this.session.universalRouting) {
      this.session.universalRouting = createDefaultUniversalRoutingConfig(
        this.machine.capabilities
      );
      this.ensuredRoutingRef = this.session.universalRouting;
      this.ensuredRoutingMachineId = machineId;
      this.universalRoutingRevision += 1;
    } else if (
      this.ensuredRoutingRef !== this.session.universalRouting ||
      this.ensuredRoutingMachineId !== machineId
    ) {
      ensureThreeChannelInsertSlots(this.session.universalRouting, this.machine.capabilities);
      this.ensuredRoutingRef = this.session.universalRouting;
      this.ensuredRoutingMachineId = machineId;
    }
    return this.session.universalRouting;
  }

  private ensureSanitizedUniversalRouting(): UniversalRoutingGraphConfig {
    const routing = this.ensureUniversalRouting();
    const machineId = this.hardwareConfig.identity.machineId;
    if (
      this.lastSanitizedRoutingRef === routing &&
      this.lastSanitizedRoutingMachineId === machineId
    ) {
      return routing;
    }
    const sanitized = sanitizeRoutingGraph(
      this.machine.capabilities,
      cloneUniversalRoutingConfig(routing)
    ).config;
    this.session.universalRouting = sanitized;
    this.ensuredRoutingRef = sanitized;
    this.ensuredRoutingMachineId = machineId;
    this.lastSanitizedRoutingRef = sanitized;
    this.lastSanitizedRoutingMachineId = machineId;
    this.universalRoutingRevision += 1;
    return sanitized;
  }

  private commitGranularRoutingState(
    nextRouting: UniversalRoutingGraphConfig,
    structuralChange = false
  ): void {
    const machineId = this.hardwareConfig.identity.machineId;
    this.session.universalRouting = nextRouting;
    this.ensuredRoutingRef = nextRouting;
    this.ensuredRoutingMachineId = machineId;
    if (structuralChange) {
      this.lastSanitizedRoutingRef = null;
      this.lastSanitizedRoutingMachineId = null;
      this.universalRoutingRevision += 1;
    } else {
      this.lastSanitizedRoutingRef = nextRouting;
      this.lastSanitizedRoutingMachineId = machineId;
    }
  }

  private channelStatesEqual(a: ChannelMixerState, b: ChannelMixerState): boolean {
    if (a === b) return true;
    const aPgm = a.pgmAssign;
    const bPgm = b.pgmAssign;
    if (Boolean(aPgm) !== Boolean(bPgm)) return false;
    if (aPgm && bPgm) {
      if (aPgm.length !== bPgm.length) return false;
      for (let i = 0; i < aPgm.length; i++) {
        if (Boolean(aPgm[i]) !== Boolean(bPgm[i])) return false;
      }
    }
    const keysA = Object.keys(a) as Array<keyof ChannelMixerState>;
    const keysB = Object.keys(b) as Array<keyof ChannelMixerState>;
    for (let i = 0; i < keysA.length; i++) {
      const k = keysA[i];
      if (k === 'pgmAssign') continue;
      if (a[k] !== b[k]) return false;
    }
    if (keysA.length !== keysB.length) {
      for (let i = 0; i < keysB.length; i++) {
        const k = keysB[i];
        if (k === 'pgmAssign') continue;
        if (a[k] !== b[k]) return false;
      }
    }
    return true;
  }

  private computeDefectsKey(defects: readonly TapeDefect[]): string {
    if (defects.length === 0) return '';
    let key = `${defects.length}:`;
    for (let i = 0; i < defects.length; i++) {
      const d = defects[i];
      key += `${d.id}|${d.type}|${d.position}|${d.length}|${d.severity}|${d.affectedTracks.join(',')};`;
    }
    return key;
  }

  private computePrimaryCassetteProfileKey(): string {
    return `${this.cassette.formulationId}|${this.getEffectiveCassetteBiasOffset()}|${this.cassette.magneticState.coercivityRetention}|${this.cassette.recordedCalibrationTrimDb ?? 0}|${this.isPrimaryTapeWriteProtected() ? 1 : 0}|${computeCassetteAdditionalWowFlutterPercent(this.cassette)}|${this.computeDefectsKey(this.cassette.defects)}`;
  }

  private computeSecondaryCassetteProfileKey(): string | null {
    if (!this.hardwareConfig.controls.hasSecondaryStereoDeck || !this.secondaryCassette) {
      return null;
    }
    return `${this.secondaryCassette.magneticState.coercivityRetention}|${this.secondaryCassette.recordedCalibrationTrimDb ?? 0}|${this.isSecondaryTapeWriteProtected() ? 1 : 0}|${this.computeDefectsKey(this.secondaryCassette.defects)}`;
  }

  private computeLoopKey(loop: { enabled: boolean; inMeters: number | null; outMeters: number | null }): string {
    return `${loop.enabled ? 1 : 0}|${loop.inMeters ?? 'n'}|${loop.outMeters ?? 'n'}`;
  }

  private getActiveRawMachineExtension(): unknown {
    const id = this.hardwareConfig.identity.machineId;
    if (id === 'yamaha-mt44') return this.getYamahaMt44Extension();
    if (id === 'clarion-5500') return this.getClarion5500Extension();
    if (id === 'fostex-x15') return this.getFostexX15Extension();
    if (id === 'cutec-mr402') return this.getCutecMr402Extension();
    return undefined;
  }

  private syncAccessStateFromRouting(): void {
    const routing = this.ensureUniversalRouting();
    const machineId = this.hardwareConfig.identity.machineId;
    if (
      this.lastAccessSyncedRoutingRef === routing &&
      this.lastAccessSyncedMachineId === machineId
    ) {
      return;
    }
    const chCount = this.hardwareConfig.controls.channelCount;
    for (let i = 0; i < 6; i++) {
      if (i >= chCount) {
        this.accessInsertsState[i] = 'bypass';
        continue;
      }
      const chNum = i + 1;
      const conn = routing.connections.find(
        (c) => c.type === 'insert' && c.sourceNodeId === `ch-${chNum}:post-preamp`
      );
      let activeType: UniversalProcessorType = 'bypass';
      if (conn && conn.enabled && !conn.chainBypassed && conn.processorSlotIds?.length) {
        for (const sid of conn.processorSlotIds) {
          const slot = routing.processorSlots.find((s) => s.id === sid);
          if (slot && !slot.bypassed && slot.processorType !== 'bypass') {
            activeType = slot.processorType;
            break;
          }
        }
      } else {
        const legacySlot = routing.processorSlots.find((s) => s.id === `slot-ch${chNum}-access`);
        if (legacySlot && !legacySlot.bypassed) {
          activeType = legacySlot.processorType;
        }
      }
      this.accessInsertsState[i] = activeType;
    }
    this.lastAccessSyncedRoutingRef = routing;
    this.lastAccessSyncedMachineId = machineId;
  }

  public subscribeLiveTelemetry(cb: (live: EngineLiveTelemetry) => void): () => void {
    this.liveTelemetryListeners.add(cb);
    return () => {
      this.liveTelemetryListeners.delete(cb);
    };
  }

  private resetCachedLiveTelemetry(): void {
    this.hasWorkletTelemetry = false;
    this.workletLatencyTelemetryDirty = false;
    this.lastReelFormatRef = null;
  }

  private commitTelemetrySnapshot(
    src: KernelTelemetrySnapshot
  ): KernelTelemetrySnapshot {
    const cur = this.telemetrySlots[this.activeTelemetrySlot];
    if (telemetrySnapshotsEqual(cur, src)) {
      return cur;
    }
    const nextIdx = 1 - this.activeTelemetrySlot;
    const next = this.telemetrySlots[nextIdx];
    copyTelemetrySnapshot(next, src);
    this.activeTelemetrySlot = nextIdx;
    return next;
  }

  private syncTransportSlot(): TransportSnapshot {
    const cur = this.transportSlots[this.activeTransportSlot];
    if (this.transport.equalsSnapshot(cur)) {
      return cur;
    }
    const nextIdx = 1 - this.activeTransportSlot;
    const next = this.transportSlots[nextIdx];
    this.transport.fillSnapshot(next);
    this.activeTransportSlot = nextIdx;
    return next;
  }

  private syncReelGeometrySlot(tSnap: TransportSnapshot): ReelGeometry {
    const cur = this.reelGeometrySlots[this.activeReelGeometrySlot];
    const totalLen = this.cassette.totalLengthMeters;
    const fmt = this.hardwareConfig.cassette.defaultFormatSpec;
    if (
      this.lastReelFormatRef === fmt &&
      this.lastReelTotalLengthMeters === totalLen &&
      this.lastReelPositionMeters === tSnap.positionMeters &&
      this.lastReelVelocityMetersPerSec === tSnap.linearVelocityMetersPerSec
    ) {
      return cur;
    }
    const nextIdx = 1 - this.activeReelGeometrySlot;
    const next = this.reelGeometrySlots[nextIdx];
    fillReelGeometry(
      next,
      tSnap.positionMeters,
      totalLen,
      tSnap.linearVelocityMetersPerSec,
      fmt
    );
    this.lastReelFormatRef = fmt;
    this.lastReelTotalLengthMeters = totalLen;
    this.lastReelPositionMeters = tSnap.positionMeters;
    this.lastReelVelocityMetersPerSec = tSnap.linearVelocityMetersPerSec;
    if (
      cur.supplyRadiusMeters === next.supplyRadiusMeters &&
      cur.takeUpRadiusMeters === next.takeUpRadiusMeters &&
      cur.supplyAngularVelocityRadPerSec === next.supplyAngularVelocityRadPerSec &&
      cur.takeUpAngularVelocityRadPerSec === next.takeUpAngularVelocityRadPerSec
    ) {
      return cur;
    }
    this.activeReelGeometrySlot = nextIdx;
    return next;
  }

  private collectFallbackLiveTelemetryOnAudioThread(): EngineLiveTelemetry {
    const chCount = this.hardwareConfig.controls.channelCount;
    if (this.kernel) {
      if (!this.fallbackTelemetryScratch || this.fallbackTelemetryScratch.channelMeters.length !== chCount) {
        this.fallbackTelemetryScratch = createIdleTelemetrySnapshot(chCount);
      }
      this.kernel.fillTelemetrySnapshot(this.fallbackTelemetryScratch);
      const telemetry = this.commitTelemetrySnapshot(this.fallbackTelemetryScratch);
      const transport = this.syncTransportSlot();
      const reelGeometry = this.syncReelGeometrySlot(transport);
      const curLive = this.liveTelemetrySlots[this.activeLiveTelemetrySlot];
      if (
        curLive.telemetry === telemetry &&
        curLive.transport === transport &&
        curLive.reelGeometry === reelGeometry
      ) {
        return curLive;
      }
      const nextIdx = 1 - this.activeLiveTelemetrySlot;
      const nextLive = this.liveTelemetrySlots[nextIdx];
      nextLive.telemetry = telemetry;
      nextLive.transport = transport;
      nextLive.reelGeometry = reelGeometry;
      this.activeLiveTelemetrySlot = nextIdx;
      return nextLive;
    }
    return this.getLiveTelemetry();
  }

  private getActiveTelemetrySnapshot(): KernelTelemetrySnapshot {
    const chCount = this.hardwareConfig.controls.channelCount;
    if (this.audioBackend === 'audioworklet' && this.hasWorkletTelemetry) {
      return this.telemetrySlots[this.activeTelemetrySlot];
    }
    if (this.kernel) {
      if (!this.fallbackTelemetryScratch || this.fallbackTelemetryScratch.channelMeters.length !== chCount) {
        this.fallbackTelemetryScratch = createIdleTelemetrySnapshot(chCount);
      }
      this.kernel.fillTelemetrySnapshot(this.fallbackTelemetryScratch);
      return this.commitTelemetrySnapshot(this.fallbackTelemetryScratch);
    }
    return this.idleTelemetry;
  }

  public getLiveTelemetry(): EngineLiveTelemetry {
    const transport = this.syncTransportSlot();
    const telemetry = this.getActiveTelemetrySnapshot();
    const reelGeometry = this.syncReelGeometrySlot(transport);
    const curLive = this.liveTelemetrySlots[this.activeLiveTelemetrySlot];
    if (
      curLive.telemetry === telemetry &&
      curLive.transport === transport &&
      curLive.reelGeometry === reelGeometry
    ) {
      return curLive;
    }
    const nextIdx = 1 - this.activeLiveTelemetrySlot;
    const nextLive = this.liveTelemetrySlots[nextIdx];
    nextLive.telemetry = telemetry;
    nextLive.transport = transport;
    nextLive.reelGeometry = reelGeometry;
    this.activeLiveTelemetrySlot = nextIdx;
    return nextLive;
  }

  private emitLiveTelemetry(): void {
    if (this.liveTelemetryListeners.size === 0) return;
    const payload = this.getLiveTelemetry();
    if (payload === this.lastEmittedLiveTelemetry) return;
    this.lastEmittedLiveTelemetry = payload;
    for (const cb of this.liveTelemetryListeners) {
      cb(payload);
    }
  }

  private notifyAllListeners(): void {
    this.onUpdate?.();
    this.emitLiveTelemetry();
  }

  private resetWorkletDeckSyncState(deck: 'primary' | 'secondary'): void {
    const tracker = this.workletSyncTrackers[deck];
    tracker.contiguousSeq = 0;
    tracker.receivedOutOfOrderSeqs.clear();
    for (let t = 0; t < 4; t++) {
      tracker.lastAppliedSeqByTrack[t].clear();
    }
  }

  private postWorkletMessage(msg: WorkletInboundMessage): void {
    if (this.workletNode && this.audioBackend === 'audioworklet') {
      if (
        msg.type === 'play' ||
        msg.type === 'stop' ||
        msg.type === 'pause' ||
        msg.type === 'record' ||
        msg.type === 'recordReady' ||
        msg.type === 'rewind' ||
        msg.type === 'fastForward' ||
        msg.type === 'zeroReturn' ||
        msg.type === 'searchMemory' ||
        msg.type === 'punchOutToPlay' ||
        msg.type === 'restoreTransport' ||
        msg.type === 'setMachine' ||
        msg.type === 'initState'
      ) {
        if (msg.transportSeq === undefined) {
          this.workletTransportSeq += 1;
          msg.transportSeq = this.workletTransportSeq;
        } else if (msg.transportSeq > this.workletTransportSeq) {
          this.workletTransportSeq = msg.transportSeq;
        }
      }
      if (
        msg.type === 'play' ||
        msg.type === 'record' ||
        msg.type === 'recordReady' ||
        msg.type === 'punchOutToPlay' ||
        msg.type === 'eraseTrackRange' ||
        msg.type === 'loadTapeChunks' ||
        msg.type === 'fostexTrackRecStates' ||
        msg.type === 'yamahaMt44Extension' ||
        msg.type === 'clarion5500Extension' ||
        msg.type === 'cutecMr402Extension'
      ) {
        this.workletMayHavePendingTapeSync = true;
      }
      try {
        const transfers: ArrayBuffer[] = [];
        if (msg.type === 'initState' || msg.type === 'loadTapeChunks') {
          if (msg.binaryChunks && msg.binaryChunks.length > 0) {
            for (let i = 0; i < msg.binaryChunks.length; i++) {
              const buf = msg.binaryChunks[i].data;
              if (buf.byteLength > 0) {
                transfers.push(buf.buffer as ArrayBuffer);
              }
            }
          }
          if (
            msg.type === 'initState' &&
            msg.secondaryCassette?.binaryChunks &&
            msg.secondaryCassette.binaryChunks.length > 0
          ) {
            for (let i = 0; i < msg.secondaryCassette.binaryChunks.length; i++) {
              const buf = msg.secondaryCassette.binaryChunks[i].data;
              if (buf.byteLength > 0) {
                transfers.push(buf.buffer as ArrayBuffer);
              }
            }
          }
        }
        if (transfers.length > 0) {
          this.workletNode.port.postMessage(msg, transfers);
        } else {
          this.workletNode.port.postMessage(msg);
        }
        this.recordWorkletSyncedMessage(msg);
      } catch {
        // Ignore postMessage on detached port during teardown
      }
    }
  }

  private recordWorkletSyncedMessage(msg: WorkletInboundMessage): void {
    const node = this.workletNode;
    if (!node) {
      this.workletSyncedState = null;
      return;
    }
    if (msg.type === 'dispose' || msg.type === 'setMachine') {
      this.workletSyncedState = null;
      return;
    }
    if (msg.type === 'initState') {
      const mId = msg.machineId ?? this.hardwareConfig.identity.machineId;
      const extRef =
        mId === 'yamaha-mt44'
          ? msg.yamahaMt44Extension
          : mId === 'clarion-5500'
          ? msg.clarion5500Extension
          : mId === 'fostex-x15'
          ? msg.fostexX15Extension
          : mId === 'cutec-mr402'
          ? msg.cutecMr402Extension
          : undefined;
      const secProfile = msg.secondaryCassetteProfile ?? msg.secondaryCassette;
      const secKey = secProfile
        ? `${secProfile.coercivityRetention ?? 1.0}|${secProfile.calibrationTrimDb ?? 0}|${secProfile.writeProtected ? 1 : 0}|${this.computeDefectsKey(secProfile.defects ?? [])}`
        : null;
      const cp = msg.cassetteProfile;
      const casKey = `${cp.formulationId}|${cp.biasOffset}|${cp.coercivityRetention}|${cp.calibrationTrimDb ?? 0}|${cp.writeProtected ? 1 : 0}|${cp.mediumWowFlutterPercent ?? 0}|${this.computeDefectsKey(cp.defects)}`;
      this.workletSyncedState = {
        workletNode: node,
        machineId: mId,
        sampleRate: resolveSessionSampleRate(msg.sampleRate, this.session.sampleRate),
        totalLengthMeters: msg.totalLengthMeters,
        tapeEpochPrimary: msg.tapeEpoch ?? this.workletTapeEpoch.primary,
        tapeEpochSecondary: msg.secondaryTapeEpoch ?? this.workletTapeEpoch.secondary,
        recordedTrackCount: msg.recordedTrackCount ?? this.hardwareConfig.controls.trackCount,
        recordedSpeedMetersPerSec:
          msg.recordedSpeedMetersPerSec ??
          this.hardwareConfig.cassette.defaultFormatSpec.nominalSpeedMetersPerSec,
        channels: msg.channels.map((c) => ({
          ...c,
          ...(c.pgmAssign ? { pgmAssign: [...c.pgmAssign] } : {}),
        })),
        recordingMode: msg.recordingMode,
        monitoringMode: msg.monitoringMode,
        dbxEnabled: Boolean(msg.dbxEnabled),
        dbxTracks12Enabled: msg.dbxTracks12Enabled ?? true,
        dbxTracks34Enabled: msg.dbxTracks34Enabled ?? true,
        dbxTrack4SyncBypass: Boolean(msg.dbxTrack4SyncBypass),
        dolbyCServiceBypass: Boolean(msg.dolbyCServiceBypass),
        fostexTrackRecStates: msg.fostexTrackRecStates ? [...msg.fostexTrackRecStates] : ['safe', 'safe', 'safe', 'safe'],
        fostexPhonesSource: msg.fostexPhonesSource ?? 'monmix',
        fostexMeterMode: msg.fostexMeterMode ?? 'recorder',
        fostexAuxInLevels: msg.fostexAuxInLevels ? [msg.fostexAuxInLevels[0], msg.fostexAuxInLevels[1]] : [1, 1],
        masterFader: msg.masterFader,
        auxReturnGain: msg.auxReturnGain,
        auxLoopback: Boolean(msg.auxLoopback),
        phonesLevel: msg.phonesLevel,
        availablePhysicalInputs: msg.availablePhysicalInputs,
        cassetteProfileKey: casKey,
        secondaryCassetteProfileKey: secKey,
        loopKey: this.computeLoopKey(msg.loop ?? { enabled: false, inMeters: null, outMeters: null }),
        universalRoutingRevision: this.universalRoutingRevision,
        extensionRef: extRef,
        headCouplingCassetteRef: msg.headCoupling?.cassette ?? null,
        headCouplingSpeedMps: msg.headCoupling?.activeMachineSpeedMps,
        headCouplingLabRef: msg.headCoupling?.experimentalLab,
        automationRef: msg.automation ?? null,
        performanceProfile: msg.performanceProfile ?? this.performanceProfileState,
        performanceInstrumentationEnabled: Boolean(msg.performanceInstrumentationEnabled),
      };
      return;
    }

    const s = this.workletSyncedState;
    if (!s || s.workletNode !== node) return;

    switch (msg.type) {
      case 'channel':
        if (msg.index >= 0) {
          s.channels[msg.index] = {
            ...msg.params,
            ...(msg.params.pgmAssign ? { pgmAssign: [...msg.params.pgmAssign] } : {}),
          };
        }
        return;
      case 'masterFader':
        s.masterFader = msg.value;
        return;
      case 'auxReturn':
        s.auxReturnGain = msg.value;
        return;
      case 'auxLoopback':
        s.auxLoopback = Boolean(msg.value);
        return;
      case 'phonesLevel':
        s.phonesLevel = msg.value;
        return;
      case 'availablePhysicalInputs':
        s.availablePhysicalInputs = msg.value;
        return;
      case 'recordingMode':
        s.recordingMode = msg.value;
        return;
      case 'monitoring':
        s.monitoringMode = msg.value;
        return;
      case 'dbx':
        s.dbxEnabled = Boolean(msg.value);
        return;
      case 'dbxSwitches':
        s.dbxTracks12Enabled = msg.tracks12;
        s.dbxTracks34Enabled = msg.tracks34;
        s.dbxTrack4SyncBypass = msg.track4SyncBypass;
        return;
      case 'dolbyCServiceBypass':
        s.dolbyCServiceBypass = Boolean(msg.value);
        return;
      case 'fostexTrackRecStates':
        s.fostexTrackRecStates = [...msg.states];
        return;
      case 'fostexPhonesSource':
        s.fostexPhonesSource = msg.value;
        return;
      case 'fostexMeterMode':
        s.fostexMeterMode = msg.value;
        return;
      case 'fostexAuxInLevels':
        s.fostexAuxInLevels = [msg.auxIn1, msg.auxIn2];
        return;
      case 'cassetteProfile':
        s.cassetteProfileKey = `${msg.formulationId}|${msg.biasOffset}|${msg.coercivityRetention}|${msg.calibrationTrimDb ?? 0}|${msg.writeProtected ? 1 : 0}|${msg.mediumWowFlutterPercent ?? computeCassetteAdditionalWowFlutterPercent(this.cassette)}|${this.computeDefectsKey(msg.defects)}`;
        return;
      case 'secondaryCassetteProfile':
        s.secondaryCassetteProfileKey = `${msg.coercivityRetention}|${msg.calibrationTrimDb ?? 0}|${msg.writeProtected ? 1 : 0}|${this.computeDefectsKey(msg.defects)}`;
        return;
      case 'loop':
        s.loopKey = this.computeLoopKey(msg);
        return;
      case 'universalRouting':
        s.universalRoutingRevision = this.universalRoutingRevision;
        return;
      case 'accessInsert':
      case 'routingSlotParams':
      case 'routingConnParams':
      case 'routingReturnState':
      case 'routingBusState':
        return;
      case 'yamahaMt44Extension':
      case 'clarion5500Extension':
      case 'fostexX15Extension':
      case 'cutecMr402Extension':
        s.extensionRef = msg.extension;
        return;
      case 'headCoupling':
        s.headCouplingCassetteRef = msg.cassette;
        s.headCouplingSpeedMps = msg.activeMachineSpeedMps;
        s.headCouplingLabRef = msg.experimentalLab;
        return;
      case 'automationState':
        s.automationRef = msg.automation;
        return;
      case 'setPerformanceProfile':
        s.performanceProfile = msg.profile;
        return;
      case 'setPerformanceInstrumentation':
        s.performanceInstrumentationEnabled = Boolean(msg.enabled);
        return;
      case 'loadTapeChunks':
        if (msg.replaceExisting) {
          if (msg.deck === 'secondary') {
            s.tapeEpochSecondary = msg.tapeEpoch ?? this.workletTapeEpoch.secondary;
          } else {
            s.tapeEpochPrimary = msg.tapeEpoch ?? this.workletTapeEpoch.primary;
            s.totalLengthMeters = msg.totalLengthMeters;
            if (msg.nominalSpeedMetersPerSec !== undefined) {
              s.recordedSpeedMetersPerSec = msg.nominalSpeedMetersPerSec;
            }
            if (msg.recordedTrackCount !== undefined) {
              s.recordedTrackCount = msg.recordedTrackCount;
            }
          }
        }
        return;
    }
  }

  private extractBinaryChunksForWorklet(
    trackIndices?: readonly number[],
    sourceTape: SparseTapeMedium = this.tape,
    deck: 'primary' | 'secondary' = 'primary'
  ): WorkletTapeChunk[] {
    const out: WorkletTapeChunk[] = [];
    const tracks = trackIndices ?? (deck === 'secondary' ? [0, 1] : [0, 1, 2, 3]);
    for (let k = 0; k < tracks.length; k++) {
      const t = tracks[k];
      if (t < 0 || t > 3) continue;
      for (const chunkId of sourceTape.getAllocatedChunkIds(t)) {
        const start = chunkId * TAPE_CHUNK_SAMPLES;
        const len = Math.min(TAPE_CHUNK_SAMPLES, sourceTape.totalSamplesPerTrack - start);
        if (len <= 0) continue;
        const data = new Float32Array(len);
        sourceTape.readBlock(t, start, data, len);
        out.push({ trackIndex: t, chunkId, data, deck });
      }
    }
    return out;
  }

  private buildInitStateMessage(
    includeTapeChunks = true,
    preserveTape = false
  ): Extract<WorkletInboundMessage, { type: 'initState' }> {
    const includeSecondary =
      includeTapeChunks &&
      this.hardwareConfig.controls.hasSecondaryStereoDeck &&
      this.secondaryCassette &&
      this.secondaryTape;
    if (!preserveTape) {
      this.workletTapeEpoch.primary += 1;
      this.resetWorkletDeckSyncState('primary');
      if (includeSecondary) {
        this.workletTapeEpoch.secondary += 1;
        this.resetWorkletDeckSyncState('secondary');
      }
    }
    const latencyPlan = this.estimateLatencyPlan();
    this.lastComputedLatencyPlan = latencyPlan;
    this.lastPushedWorkletRecordCompSamples = latencyPlan.recordCompensationSamples;
    for (let i = 0; i < 6; i++) {
      this.lastPushedWorkletPerInputDelays[i] = latencyPlan.perInputDelaySamples[i] ?? 0;
    }
    return {
      type: 'initState',
      machineId: this.hardwareConfig.identity.machineId,
      sampleRate: this.session.sampleRate,
      totalLengthMeters: this.cassette.totalLengthMeters,
      channels: this.session.mixer.channels.map((c) => ({ ...c })),
      recordingMode: this.session.recordingMode,
      monitoringMode: this.session.monitoringMode,
      dbxEnabled: this.session.mixer.dbxGlobalEnabled,
      dbxTracks12Enabled: this.session.mixer.dbxTracks12Enabled ?? true,
      dbxTracks34Enabled: this.session.mixer.dbxTracks34Enabled ?? true,
      dbxTrack4SyncBypass: Boolean(this.session.mixer.dbxTrack4SyncBypass),
      dolbyCServiceBypass: Boolean(this.session.mixer.dolbyCServiceBypass),
      fostexTrackRecStates: this.session.trackRecStates
        ? [...this.session.trackRecStates]
        : ['safe', 'safe', 'safe', 'safe'],
      fostexPhonesSource: this.session.fostexPhonesSource ?? 'monmix',
      fostexMeterMode: this.session.fostexMeterMode ?? 'recorder',
      fostexAuxInLevels: [
        this.session.mixer.auxIn1Level ?? 1,
        this.session.mixer.auxIn2Level ?? 1,
      ],
      masterFader: this.session.mixer.masterFader,
      auxReturnGain: this.auxReturnGainState,
      auxLoopback: this.auxLoopbackState,
      phonesLevel: this.phonesLevelState,
      availablePhysicalInputs: this.availablePhysicalInputs,
      cassetteProfile: {
        formulationId: this.cassette.formulationId,
        biasOffset: this.getEffectiveCassetteBiasOffset(),
        coercivityRetention: this.cassette.magneticState.coercivityRetention,
        defects: [...this.cassette.defects],
        calibrationTrimDb: this.cassette.recordedCalibrationTrimDb ?? 0,
        writeProtected: this.isPrimaryTapeWriteProtected(),
        mediumWowFlutterPercent: computeCassetteAdditionalWowFlutterPercent(this.cassette),
      },
      transportSnapshot: this.transport.getSnapshot(),
      loop: this.getNormalizedSessionLoop(),
      universalRouting: this.ensureUniversalRouting(),
      yamahaMt44Extension:
        this.hardwareConfig.identity.machineId === 'yamaha-mt44'
          ? this.getYamahaMt44Extension()
          : undefined,
      clarion5500Extension:
        this.hardwareConfig.identity.machineId === 'clarion-5500'
          ? this.getClarion5500Extension()
          : undefined,
      fostexX15Extension:
        this.hardwareConfig.identity.machineId === 'fostex-x15'
          ? this.getFostexX15Extension()
          : undefined,
      cutecMr402Extension:
        this.hardwareConfig.identity.machineId === 'cutec-mr402'
          ? this.getCutecMr402Extension()
          : undefined,
      secondaryCassette: includeSecondary
        ? {
            totalLengthMeters: this.secondaryCassette!.totalLengthMeters,
            nominalSpeedMetersPerSec: 0.047625,
            coercivityRetention: this.secondaryCassette!.magneticState.coercivityRetention,
            defects: [...this.secondaryCassette!.defects],
            writeProtected: this.isSecondaryTapeWriteProtected(),
            calibrationTrimDb: this.secondaryCassette!.recordedCalibrationTrimDb ?? 0,
            binaryChunks: this.extractBinaryChunksForWorklet(
              [0, 1],
              this.secondaryTape!,
              'secondary'
            ),
          }
        : undefined,
      secondaryCassetteProfile:
        this.hardwareConfig.controls.hasSecondaryStereoDeck && this.secondaryCassette
          ? {
              coercivityRetention: this.secondaryCassette.magneticState.coercivityRetention,
              defects: [...this.secondaryCassette.defects],
              writeProtected: this.isSecondaryTapeWriteProtected(),
              calibrationTrimDb: this.secondaryCassette.recordedCalibrationTrimDb ?? 0,
            }
          : undefined,
      preserveTape,
      tapeEpoch: this.workletTapeEpoch.primary,
      secondaryTapeEpoch: this.workletTapeEpoch.secondary,
      recordCompensationSamples: latencyPlan.recordCompensationSamples,
      perInputDelaySamples: [...latencyPlan.perInputDelaySamples],
      performanceProfile: this.performanceProfileState,
      performanceInstrumentationEnabled: this.performanceInstrumentationEnabled,
      recordedTrackCount: this.cassette.recordedTrackCount ?? this.hardwareConfig.controls.trackCount,
      recordedSpeedMetersPerSec:
        this.cassette.recordedSpeedMetersPerSec ??
        this.hardwareConfig.cassette.defaultFormatSpec.nominalSpeedMetersPerSec,
      headCoupling: this.getHeadCouplingPayload(),
      automation: this.getAutomationState(),
      binaryChunks: includeTapeChunks ? this.extractBinaryChunksForWorklet() : undefined,
    };
  }

  private applySerializedChunksToTape(
    chunks?: readonly SerializedSparseChunk[],
    binaryChunks?: readonly WorkletTapeChunk[],
    targetTape: SparseTapeMedium = this.tape,
    syncSeq?: number,
    deck: 'primary' | 'secondary' = 'primary'
  ): boolean {
    const lastAppliedByTrack =
      syncSeq !== undefined ? this.workletSyncTrackers[deck].lastAppliedSeqByTrack : null;
    let mutated = false;
    targetTape.setDirtyTrackingPaused(true);
    try {
      if (binaryChunks && binaryChunks.length > 0) {
        for (let i = 0; i < binaryChunks.length; i++) {
          const c = binaryChunks[i];
          if (lastAppliedByTrack && syncSeq !== undefined && c.trackIndex >= 0 && c.trackIndex < 4) {
            const seqMap = lastAppliedByTrack[c.trackIndex];
            const prevSeq = seqMap.get(c.chunkId);
            if (prevSeq !== undefined && syncSeq < prevSeq) {
              continue;
            }
            seqMap.set(c.chunkId, syncSeq);
          }
          if (c.cleared) {
            const start = c.chunkId * TAPE_CHUNK_SAMPLES;
            targetTape.eraseRange(c.trackIndex, start, start + TAPE_CHUNK_SAMPLES, 0);
            mutated = true;
          } else if (c.offset !== undefined && (c.offset > 0 || c.data.length < TAPE_CHUNK_SAMPLES)) {
            targetTape.writeBlock(
              c.trackIndex,
              c.chunkId * TAPE_CHUNK_SAMPLES + c.offset,
              c.data,
              c.data.length
            );
            mutated = true;
          } else {
            targetTape.writeOwnedChunk(c.trackIndex, c.chunkId, c.data);
            mutated = true;
          }
        }
      }
      if (chunks && chunks.length > 0) {
        for (let i = 0; i < chunks.length; i++) {
          const c = chunks[i];
          const data = decodeSerializedSparseChunk(c);
          targetTape.writeOwnedChunk(c.trackIndex, c.chunkId, data);
          mutated = true;
        }
      }
    } finally {
      targetTape.setDirtyTrackingPaused(false);
    }
    return mutated;
  }

  private handleWorkletOutboundMessage(msg: WorkletOutboundMessage): void {
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'tapeSync') {
      // Allow pending tapeSync completion even if node is detaching, unless epoch mismatches
    } else if (!this.workletNode || this.audioBackend !== 'audioworklet') {
      return;
    }
    switch (msg.type) {
      case 'ready':
        this.syncAudioRateStatus(msg.deviceSampleRate);
        if (msg.srcActive !== undefined) {
          this.srcActive = msg.srcActive;
        }
        if (msg.performanceProfile) {
          this.performanceProfileState = resolvePerformanceProfile(msg.performanceProfile).id;
        }
        this.recomputeAndPushLatencyCompensation();
        return;

      case 'telemetry': {
        const prevPos = this.transport.getPositionMeters();
        this.commitTelemetrySnapshot(msg.telemetry);
        if (msg.performanceProfile) {
          this.performanceProfileState = resolvePerformanceProfile(msg.performanceProfile).id;
        }
        if (typeof msg.inputSrcConversions === 'number') {
          this.workletInputSrcConversions = msg.inputSrcConversions;
        }
        if (typeof msg.outputSrcConversions === 'number') {
          this.workletOutputSrcConversions = msg.outputSrcConversions;
        }
        let latencyTelemetryChanged = false;
        if (
          typeof msg.pdcLatencySamples === 'number' &&
          msg.pdcLatencySamples !== this.workletPdcLatencySamples
        ) {
          this.workletPdcLatencySamples = msg.pdcLatencySamples;
          latencyTelemetryChanged = true;
        }
        if (
          typeof msg.limiterLookaheadSamples === 'number' &&
          msg.limiterLookaheadSamples !== this.workletLimiterLookaheadSamples
        ) {
          this.workletLimiterLookaheadSamples = msg.limiterLookaheadSamples;
          latencyTelemetryChanged = true;
        }
        if (
          typeof msg.activeMonitorPlaybackDelaySamples === 'number' &&
          msg.activeMonitorPlaybackDelaySamples !== this.workletActiveMonitorPlaybackDelaySamples
        ) {
          this.workletActiveMonitorPlaybackDelaySamples = msg.activeMonitorPlaybackDelaySamples;
          latencyTelemetryChanged = true;
        }
        if (this.performanceInstrumentationEnabled && msg.perfStats) {
          copyPerformanceStats(this.perfStatsSlot, msg.perfStats);
          this.hasPerfStats = true;
        } else if (!this.performanceInstrumentationEnabled) {
          this.hasPerfStats = false;
        }
        this.hasWorkletTelemetry = true;
        this.workletLatencyTelemetryDirty = false;
        if (latencyTelemetryChanged) {
          this.recomputeAndPushLatencyCompensation();
        }
        const transportFresh =
          msg.transportSeq === undefined || msg.transportSeq >= this.workletTransportSeq;
        if (transportFresh) {
          this.transport.restoreSnapshot(msg.transport);
          const syncedTransport = this.syncTransportSlot();
          this.session.transport = syncedTransport;
          this.cassette.currentPositionMeters = syncedTransport.positionMeters;
          this.lastTelemetryAudioCtxTimeSec = this.ctx?.currentTime ?? null;
          this.lastTelemetryPosMeters = syncedTransport.positionMeters;
          this.lastTelemetryVelocityMps = syncedTransport.linearVelocityMetersPerSec;
          this.lastTelemetryTransportState = syncedTransport.state;
          if (
            this.hardwareConfig.identity.machineId === 'clarion-5500' &&
            msg.telemetry.clarionTelemetry?.xaStereoDeckTransport
          ) {
            const deckSnap = msg.telemetry.clarionTelemetry.xaStereoDeckTransport;
            const clarionExt = this.session.machineExtensions?.['clarion-5500'];
            if (clarionExt) {
              clarionExt.xa5500.stereoDeck.transportSnapshot = { ...deckSnap };
            }
            if (this.secondaryCassette) {
              this.secondaryCassette.currentPositionMeters = deckSnap.positionMeters;
            }
          }
        }
        const syncedTransport = transportFresh
          ? this.session.transport
          : this.transport.getSnapshot();

        const deltaMeters = Math.abs(syncedTransport.positionMeters - prevPos);
        if (
          syncedTransport.state === 'FAST_FORWARD' ||
          syncedTransport.state === 'REWIND' ||
          syncedTransport.state === 'ZERO_RETURN' ||
          syncedTransport.state === 'SEARCH_MEMORY'
        ) {
          this.lastShuttleMeters += deltaMeters;
          if (this.lastShuttleMeters > 1.0) {
            applyTransportStress(this.cassette, this.lastShuttleMeters, false);
            this.transport.setMediumWowFlutterPercent(
              computeCassetteAdditionalWowFlutterPercent(this.cassette)
            );
            this.lastShuttleMeters = 0;
          }
        }

        const anyFostexPlayPunch = Boolean(
          this.hardwareConfig.controls.hasTrackRecStateMachine &&
            syncedTransport.state === 'PLAY' &&
            this.session.trackRecStates?.some((s) => s === 'record')
        );
        const anyClarionPlayPunch = this.isClarionPlayPunchActive(syncedTransport.state);
        const anyCutecPlayPunch = this.isCutecPlayPunchActive(syncedTransport.state);
        const anyYamahaLivePunch =
          this.hardwareConfig.identity.machineId === 'yamaha-mt44' &&
          (syncedTransport.state === 'PLAY' || syncedTransport.state === 'RECORD') &&
          this.activeYamahaLiveTrackStartMeters.some((m) => m !== null);
        const isEngagingOrRecording =
          syncedTransport.state === 'RECORD' ||
          syncedTransport.state === 'STARTING' ||
          syncedTransport.state === 'SETTLING' ||
          anyFostexPlayPunch ||
          anyClarionPlayPunch ||
          anyCutecPlayPunch ||
          anyYamahaLivePunch;
        if (
          (this.activeRecordStartMeters !== null ||
            this.activeFostexLiveTrackStartMeters.some((m) => m !== null) ||
            this.activeYamahaLiveTrackStartMeters.some((m) => m !== null)) &&
          !isEngagingOrRecording
        ) {
          this.finalizeActiveRecordingRegion(syncedTransport.positionMeters);
        } else if (
          (this.activeRecordStartMeters !== null ||
            anyFostexPlayPunch ||
            anyClarionPlayPunch ||
            anyCutecPlayPunch ||
            anyYamahaLivePunch) &&
          (syncedTransport.state === 'RECORD' ||
            anyFostexPlayPunch ||
            anyClarionPlayPunch ||
            anyCutecPlayPunch ||
            anyYamahaLivePunch)
        ) {
          const now = Date.now();
          if (now - this.lastLiveTapeSyncMs >= 450) {
            this.lastLiveTapeSyncMs = now;
            this.postWorkletMessage({ type: 'requestTapeSync', full: false });
          }
        }
        if (
          this.hardwareConfig.controls.hasSecondaryStereoDeck &&
          msg.telemetry.clarionTelemetry?.xaStereoDeckTransport?.state === 'RECORD'
        ) {
          const nowSec = Date.now();
          if (nowSec - this.lastLiveSecondaryTapeSyncMs >= 450) {
            this.lastLiveSecondaryTapeSyncMs = nowSec;
            this.postWorkletMessage({ type: 'requestTapeSync', full: false, deck: 'secondary' });
          }
        }
        this.emitLiveTelemetry();
        return;
      }

      case 'tapeSync': {
        const deck: 'primary' | 'secondary' = msg.deck === 'secondary' ? 'secondary' : 'primary';
        const activeEpoch = this.workletTapeEpoch[deck];
        if (msg.tapeEpoch !== undefined && msg.tapeEpoch !== activeEpoch) {
          if (msg.requestId) {
            const resolver = this.pendingTapeSyncResolvers.get(msg.requestId);
            if (resolver) {
              this.pendingTapeSyncResolvers.delete(msg.requestId);
              resolver();
            }
          }
          return;
        }
        const tracker = this.workletSyncTrackers[deck];
        if (msg.syncSeq !== undefined) {
          if (msg.retriedUnacked) {
            if (msg.syncSeq > tracker.contiguousSeq) {
              tracker.contiguousSeq = msg.syncSeq;
              for (const seq of tracker.receivedOutOfOrderSeqs) {
                if (seq <= tracker.contiguousSeq) {
                  tracker.receivedOutOfOrderSeqs.delete(seq);
                }
              }
            }
          } else if (msg.syncSeq === tracker.contiguousSeq + 1) {
            tracker.contiguousSeq = msg.syncSeq;
            while (tracker.receivedOutOfOrderSeqs.has(tracker.contiguousSeq + 1)) {
              tracker.contiguousSeq += 1;
              tracker.receivedOutOfOrderSeqs.delete(tracker.contiguousSeq);
            }
          } else if (msg.syncSeq > tracker.contiguousSeq + 1) {
            tracker.receivedOutOfOrderSeqs.add(msg.syncSeq);
            this.postWorkletMessage({
              type: 'requestTapeSync',
              full: false,
              deck,
              retryUnacked: true,
            });
          }
          this.postWorkletMessage({
            type: 'tapeSyncAck',
            syncSeq: msg.syncSeq,
            contiguousSeq: tracker.contiguousSeq,
            deck,
            tapeEpoch: msg.tapeEpoch ?? activeEpoch,
          });
        }
        if (deck === 'secondary') {
          if (this.secondaryTape) {
            this.applySerializedChunksToTape(
              msg.chunks,
              msg.binaryChunks,
              this.secondaryTape,
              msg.syncSeq,
              'secondary'
            );
          }
        } else {
          const tapeChanged = this.applySerializedChunksToTape(
            msg.chunks,
            msg.binaryChunks,
            this.tape,
            msg.syncSeq,
            'primary'
          );
          if (msg.transportSeq === undefined || msg.transportSeq >= this.workletTransportSeq) {
            this.transport.restoreSnapshot(msg.transport);
            const syncedTransport = this.syncTransportSlot();
            this.session.transport = syncedTransport;
            this.cassette.currentPositionMeters = syncedTransport.positionMeters;
            this.lastTelemetryAudioCtxTimeSec = this.ctx?.currentTime ?? null;
            this.lastTelemetryPosMeters = syncedTransport.positionMeters;
            this.lastTelemetryVelocityMps = syncedTransport.linearVelocityMetersPerSec;
            this.lastTelemetryTransportState = syncedTransport.state;
          }
          if (tapeChanged) {
            this.recomputeTrackSignalActivity();
          }
        }
        this.onUpdate?.();
        if (msg.requestId) {
          const resolver = this.pendingTapeSyncResolvers.get(msg.requestId);
          if (resolver) {
            this.pendingTapeSyncResolvers.delete(msg.requestId);
            resolver();
          }
        }
        return;
      }

      case 'realtimeMixdownChunk': {
        if (this.realtimeMixdownRecording && msg.left.length > 0 && msg.right.length > 0) {
          const cL =
            msg.left.byteOffset === 0 && msg.left.byteLength === msg.left.buffer.byteLength
              ? msg.left
              : new Float32Array(msg.left);
          const cR =
            msg.right.byteOffset === 0 && msg.right.byteLength === msg.right.buffer.byteLength
              ? msg.right
              : new Float32Array(msg.right);
          this.realtimeMixdownLeftChunks.push(cL);
          this.realtimeMixdownRightChunks.push(cR);
          this.realtimeMixdownSampleCount += cL.length;
          this.hasRealtimeMixdownTake = true;
          this.realtimeMixdownEndMeters = this.getAudioClockPositionMeters();
          for (let i = 0; i < cL.length; i++) {
            const sL = cL[i];
            const sR = cR[i];
            const aL = Math.abs(sL);
            const aR = Math.abs(sR);
            if (aL > this.realtimeMixdownPeakLinear) this.realtimeMixdownPeakLinear = aL;
            if (aR > this.realtimeMixdownPeakLinear) this.realtimeMixdownPeakLinear = aR;
            if (aL >= 0.9999 || aR >= 0.9999) this.realtimeMixdownHasClipping = true;
            this.realtimeMixdownSumSq += sL * sL + sR * sR;
          }
        }
        return;
      }

      case 'error':
        this.workletErrorCount = msg.errorCount;
        this.workletError = msg.message;
        if (this.realtimeMixdownRecording) {
          this.realtimeMixdownLastError = msg.message;
          this.realtimeMixdownRecording = false;
        }
        this.notifyAllListeners();
        return;
    }
  }

  public async syncWorkletTapeToMain(full = false, timeoutMs = 400): Promise<void> {
    if (!this.workletNode || this.audioBackend !== 'audioworklet') return;
    const syncDeck = async (deck: 'primary' | 'secondary'): Promise<boolean> => {
      const attempt = async (retryUnacked: boolean): Promise<boolean> => {
        const requestId = `sync-${deck}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
        return new Promise<boolean>((resolve) => {
          const timer = setTimeout(() => {
            this.pendingTapeSyncResolvers.delete(requestId);
            resolve(false);
          }, timeoutMs);
          this.pendingTapeSyncResolvers.set(requestId, () => {
            clearTimeout(timer);
            resolve(true);
          });
          this.postWorkletMessage({
            type: 'requestTapeSync',
            requestId,
            full,
            deck,
            retryUnacked,
          });
        });
      };
      let ok = await attempt(true);
      if (!ok && this.workletNode && this.audioBackend === 'audioworklet') {
        ok = await attempt(true);
      }
      return ok;
    };
    const primaryOk = await syncDeck('primary');
    if (this.hardwareConfig.controls.hasSecondaryStereoDeck) {
      await syncDeck('secondary');
    }
    if (primaryOk && !this.isTransportActiveOrRecording()) {
      this.workletMayHavePendingTapeSync = false;
    }
  }

  private buildTeac144HeadStageParams(cfg: PortastudioHardwareConfig): Teac144HeadStageParams {
    return {
      nominalSpeedMetersPerSec: cfg.transport.nominalSpeedCmPerSec.value / 100,
      effectiveGapMeters: cfg.heads.effectiveGapMeters.value,
      headBumpFreqHz: cfg.heads.headBumpFreqHz?.value,
      headBumpGainDb: cfg.heads.headBumpGainDb?.value,
      headBumpQ: cfg.heads.headBumpQ?.value,
      nominalAzimuthLossDb: cfg.heads.nominalAzimuthLossDb?.value,
      azimuthSensitivityScale: cfg.heads.azimuthSensitivityScale?.value,
      recordCoreLossCornerHz: cfg.heads.recordCoreLossCornerHz?.value,
      playbackCoreLossCornerHz: cfg.heads.playbackCoreLossCornerHz?.value,
      wallaceFilterQ: cfg.heads.wallaceFilterQ?.value,
    };
  }

  private buildTascam244HeadStageParams(cfg: PortastudioHardwareConfig): Tascam244HeadStageParams {
    return {
      nominalSpeedMetersPerSec: cfg.transport.nominalSpeedCmPerSec.value / 100,
      prototypeGapMeters: cfg.heads.prototypeGapMeters?.value,
      headBumpFreqHz: cfg.heads.headBumpFreqHz?.value,
      headBumpGainDb: cfg.heads.headBumpGainDb?.value,
      headBumpQ: cfg.heads.headBumpQ?.value,
      nominalAzimuthLossDb: cfg.heads.nominalAzimuthLossDb?.value,
      azimuthSensitivityScale: cfg.heads.azimuthSensitivityScale?.value,
      recordCoreLossCornerHz: cfg.heads.recordCoreLossCornerHz?.value,
      playbackCoreLossCornerHz: cfg.heads.playbackCoreLossCornerHz?.value,
    };
  }

  private buildFostex250HeadStageParams(cfg: PortastudioHardwareConfig): Fostex250HeadStageParams {
    return {
      nominalSpeedMetersPerSec: cfg.transport.nominalSpeedCmPerSec.value / 100,
      prototypeGapMeters: cfg.heads.prototypeGapMeters?.value,
      headBumpFreqHz: cfg.heads.headBumpFreqHz?.value,
      headBumpGainDb: cfg.heads.headBumpGainDb?.value,
      headBumpQ: cfg.heads.headBumpQ?.value,
      nominalAzimuthLossDb: cfg.heads.nominalAzimuthLossDb?.value,
      azimuthSensitivityScale: cfg.heads.azimuthSensitivityScale?.value,
      recordCoreLossCornerHz: cfg.heads.recordCoreLossCornerHz?.value,
      playbackCoreLossCornerHz: cfg.heads.playbackCoreLossCornerHz?.value,
    };
  }

  private buildYamahaMt44HeadStageParams(cfg: PortastudioHardwareConfig): YamahaMt44HeadStageParams {
    return {
      nominalSpeedMetersPerSec: YAMAHA_MT44_HEAD_PROFILE.nominalSpeedMetersPerSec.value,
      prototypeGapMeters: cfg.heads.prototypeGapMeters?.value,
      headBumpFreqHz: cfg.heads.headBumpFreqHz?.value,
      headBumpGainDb: cfg.heads.headBumpGainDb?.value,
      headBumpQ: cfg.heads.headBumpQ?.value,
      nominalAzimuthLossDb: cfg.heads.nominalAzimuthLossDb?.value,
      azimuthSensitivityScale: cfg.heads.azimuthSensitivityScale?.value,
      recordCoreLossCornerHz: cfg.heads.recordCoreLossCornerHz?.value,
      playbackCoreLossCornerHz: cfg.heads.playbackCoreLossCornerHz?.value,
    };
  }

  private buildCutecMr402HeadStageParams(cfg: PortastudioHardwareConfig): CutecMr402HeadStageParams {
    return {
      nominalSpeedMetersPerSec: CUTEC_MR402_HEAD_PROFILE.nominalSpeedMetersPerSec.value,
      prototypeGapMeters: cfg.heads.prototypeGapMeters?.value,
      headBumpFreqHz: cfg.heads.headBumpFreqHz?.value,
      headBumpGainDb: cfg.heads.headBumpGainDb?.value,
      headBumpQ: cfg.heads.headBumpQ?.value,
      nominalAzimuthLossDb: cfg.heads.nominalAzimuthLossDb?.value,
      azimuthSensitivityScale: cfg.heads.azimuthSensitivityScale?.value,
      recordCoreLossCornerHz: cfg.heads.recordCoreLossCornerHz?.value,
      playbackCoreLossCornerHz: cfg.heads.playbackCoreLossCornerHz?.value,
    };
  }

  private buildClarionXd5500HeadStageParams(cfg: PortastudioHardwareConfig): ClarionXd5500HeadStageParams {
    return {
      nominalSpeedMetersPerSec: CLARION_XD5500_HEAD_PROFILE.nominalSpeedMetersPerSec.value,
      prototypeGapMeters: cfg.heads.effectiveGapMeters.value ?? cfg.heads.prototypeGapMeters?.value,
      eraseToRecGapMeters: cfg.heads.eraseToRecGapMeters?.value,
      headBumpFreqHz: cfg.heads.headBumpFreqHz?.value,
      headBumpGainDb: cfg.heads.headBumpGainDb?.value,
      headBumpQ: cfg.heads.headBumpQ?.value,
      nominalAzimuthLossDb: cfg.heads.nominalAzimuthLossDb?.value,
      azimuthSensitivityScale: cfg.heads.azimuthSensitivityScale?.value,
      recordCoreLossCornerHz: cfg.heads.recordCoreLossCornerHz?.value,
      playbackCoreLossCornerHz: cfg.heads.playbackCoreLossCornerHz?.value,
    };
  }

  private releaseLocalKernel(): void {
    this.lastKernelAppliedRoutingRef = null;
    if (this.kernel) {
      this.kernel.dispose();
      this.kernel = null;
    }
  }

  private ensureLocalKernelSynced(immediate = true): Tascam244DspKernel {
    if (!this.kernel) {
      this.kernel = new Tascam244DspKernel(
        this.session.sampleRate || PROJECT_SAMPLE_RATE,
        this.tape,
        this.transport,
        this.hardwareConfig,
        this.secondaryTape
      );
      this.lastKernelAppliedRoutingRef = null;
      this.kernel.setPerformanceProfile(this.performanceProfileState);
      this.applySessionStateToLocalKernel(immediate);
    }
    return this.kernel;
  }

  private applySessionStateToLocalKernel(immediate = false): void {
    if (!this.kernel) return;
    this.kernel.setPerformanceProfile(this.performanceProfileState);
    this.kernel.setRecordingMode(this.session.recordingMode);
    this.kernel.setMonitoringMode(this.session.monitoringMode);
    this.kernel.setDbxEnabled(this.session.mixer.dbxGlobalEnabled);
    this.kernel.setDbxTrackSwitches(
      this.session.mixer.dbxTracks12Enabled ?? true,
      this.session.mixer.dbxTracks34Enabled ?? true,
      Boolean(this.session.mixer.dbxTrack4SyncBypass)
    );
    this.kernel.setDolbyCServiceBypass(Boolean(this.session.mixer.dolbyCServiceBypass));
    this.kernel.setFostexTrackRecStates(
      this.session.trackRecStates ?? ['safe', 'safe', 'safe', 'safe']
    );
    this.kernel.setFostexPhonesSource(this.session.fostexPhonesSource ?? 'monmix');
    this.kernel.setFostexMeterMode(this.session.fostexMeterMode ?? 'recorder');
    this.kernel.setFostexAuxInLevels(
      this.session.mixer.auxIn1Level ?? 1,
      this.session.mixer.auxIn2Level ?? 1,
      immediate
    );
    this.kernel.setMasterFader(this.session.mixer.masterFader, immediate);
    this.kernel.setAvailablePhysicalInputs(this.availablePhysicalInputs);
    this.transport.setMediumWowFlutterPercent(
      computeCassetteAdditionalWowFlutterPercent(this.cassette)
    );
    this.kernel.setCassetteProfile(
      this.cassette.formulationId,
      this.getEffectiveCassetteBiasOffset(),
      this.cassette.magneticState.coercivityRetention,
      this.cassette.defects,
      this.cassette.recordedCalibrationTrimDb ?? 0,
      this.isPrimaryTapeWriteProtected()
    );
    if (this.hardwareConfig.controls.hasSecondaryStereoDeck && this.secondaryCassette) {
      this.kernel.setSecondaryCassetteProfile(
        this.secondaryCassette.magneticState.coercivityRetention,
        this.secondaryCassette.defects,
        this.isSecondaryTapeWriteProtected(),
        this.secondaryCassette.recordedCalibrationTrimDb ?? 0
      );
    }
    this.kernel.setAuxReturnGain(this.auxReturnGainState, immediate);
    this.kernel.aux.setLoopbackEnabled(this.auxLoopbackState);
    this.kernel.aux2.setLoopbackEnabled(this.auxLoopbackState);
    this.kernel.setPhonesLevel(this.phonesLevelState, immediate);
    const routing = this.ensureUniversalRouting();
    if (this.lastKernelAppliedRoutingRef !== routing) {
      this.kernel.setUniversalRoutingConfig(routing, immediate);
      this.lastKernelAppliedRoutingRef = routing;
    }
    if (this.hardwareConfig.identity.machineId === 'yamaha-mt44') {
      const yamahaExt = this.getYamahaMt44Extension();
      this.syncSessionMixerFromYamahaMt44Extension(yamahaExt, false);
      this.kernel.setMasterFader(this.session.mixer.masterFader, immediate);
      this.kernel.applyYamahaMt44Extension(yamahaExt);
    } else if (this.hardwareConfig.identity.machineId === 'clarion-5500') {
      const clarionExt = this.getClarion5500Extension();
      this.syncSessionMixerFromClarion5500Extension(clarionExt, false);
      this.kernel.setMasterFader(this.session.mixer.masterFader, immediate);
      this.kernel.applyClarion5500Extension(clarionExt);
    } else if (this.hardwareConfig.identity.machineId === 'fostex-x15') {
      const x15Ext = this.getFostexX15Extension();
      this.syncSessionMixerFromFostexX15Extension(x15Ext, false);
      this.kernel.applyFostexX15Extension(x15Ext);
    } else if (this.hardwareConfig.identity.machineId === 'cutec-mr402') {
      const cutecExt = this.getCutecMr402Extension();
      this.syncSessionMixerFromCutecMr402Extension(cutecExt, false);
      this.kernel.setMasterFader(this.session.mixer.masterFader, immediate);
      this.kernel.applyCutecMr402Extension(cutecExt, immediate);
    }
    this.kernel.setInspectedReelTapeSlot(this.inspectedReelTapeSlotId);
    this.kernel.configureHeadCoupling(this.getHeadCouplingPayload());
    this.kernel.setAutomationState(this.getAutomationState());
    const chCount = Math.min(this.kernel.channelCount, this.session.mixer.channels.length);
    for (let i = 0; i < chCount; i++) {
      this.kernel.setChannelState(i, this.session.mixer.channels[i], immediate);
    }
    const latencyPlan = this.estimateLatencyPlan();
    this.lastComputedLatencyPlan = latencyPlan;
    this.kernel.setRecordCompensationSamples(latencyPlan.recordCompensationSamples);
  }

  private collectConnectedInputLatencyDescriptors(): ConnectedInputStreamLatencyDescriptor[] {
    const out: ConnectedInputStreamLatencyDescriptor[] = [];
    const chCount = Math.min(
      6,
      this.hardwareConfig.controls.channelCount,
      this.session.mixer.channels.length
    );
    for (let i = 0; i < chCount; i++) {
      const ch = this.session.mixer.channels[i];
      if (!ch || !isExternalChannelInput(ch.inputSelect)) continue;
      const resolved = this.resolveSlotStreamAndRoute(i);
      if (resolved.isSynth) {
        out.push({
          channelIndex: i,
          deviceId: 'test-synth',
          deviceLabel: 'Sinte interno',
          reportedLatencySec: 0,
        });
        continue;
      }
      const rawLat = resolved.streamEntry?.trackSettings?.latency;
      const reportedLatencySec =
        typeof rawLat === 'number' && Number.isFinite(rawLat) && rawLat >= 0 ? rawLat : null;
      out.push({
        channelIndex: i,
        deviceId: resolved.effectiveDeviceId,
        deviceLabel: resolved.streamEntry?.trackLabel,
        reportedLatencySec,
      });
    }
    if (out.length === 0 && this.deviceStreams.size > 0) {
      let slotIdx = 0;
      for (const entry of this.deviceStreams.values()) {
        if (slotIdx >= 6) break;
        const rawLat = entry.trackSettings?.latency;
        out.push({
          channelIndex: slotIdx,
          deviceId: entry.deviceId,
          deviceLabel: entry.trackLabel,
          reportedLatencySec:
            typeof rawLat === 'number' && Number.isFinite(rawLat) && rawLat >= 0 ? rawLat : null,
        });
        slotIdx++;
      }
    }
    return out;
  }

  private computeActiveMonitorDelayBreakdown(
    routingSummary: RoutingConfigLatencySummary
  ): {
    activeMonitorPlaybackDelaySamples: number;
    activeMonitorInputChannelDelaySamples: number;
  } {
    const masterDelay =
      routingSummary.mainBusCompensatorSamples +
      routingSummary.machineBusLatencySamples +
      routingSummary.masterLatencySamples;
    const machineId = this.hardwareConfig.identity.machineId;
    const chCount = Math.min(
      this.hardwareConfig.controls.channelCount,
      this.session.mixer.channels.length
    );

    let maxTapeChInsert = 0;
    let maxExtChInsertAll = 0;
    let hasActiveExtInput = false;
    for (let i = 0; i < chCount; i++) {
      const ch = this.session.mixer.channels[i];
      if (!ch || ch.mute) continue;
      if (ch.inputSelect === 'tape') {
        const lat = routingSummary.channelInsertAll[i] ?? 0;
        if (lat > maxTapeChInsert) maxTapeChInsert = lat;
      } else if (isExternalChannelInput(ch.inputSelect)) {
        hasActiveExtInput = true;
        const lat = routingSummary.channelInsertAll[i] ?? 0;
        if (lat > maxExtChInsertAll) maxExtChInsertAll = lat;
      }
    }

    let maxTapePbInsert = 0;
    for (let trk = 0; trk < routingSummary.tapePlaybackInsertLatency.length; trk++) {
      const lat = routingSummary.tapePlaybackInsertLatency[trk] ?? 0;
      if (lat > maxTapePbInsert) maxTapePbInsert = lat;
    }

    const phonesOn = this.phonesLevelState > 0.005;

    if (machineId === 'fostex-250') {
      const phonesSource = this.session.fostexPhonesSource ?? 'monmix';
      if (phonesSource === 'off' || !phonesOn) {
        return {
          activeMonitorPlaybackDelaySamples: 0,
          activeMonitorInputChannelDelaySamples: 0,
        };
      }
      if (phonesSource === 'monmix') {
        const recStates = this.session.trackRecStates ?? ['safe', 'safe', 'safe', 'safe'];
        let maxRecChDelay = 0;
        for (let i = 0; i < chCount; i++) {
          const ch = this.session.mixer.channels[i];
          if (!ch || !isExternalChannelInput(ch.inputSelect)) continue;
          const busL = ch.busLAssign;
          const busR = ch.busRAssign;
          const armedViaBus =
            (busL !== 'off' && recStates[busL - 1] !== 'safe') ||
            (busR !== 'off' && recStates[busR - 1] !== 'safe') ||
            ch.recArmed;
          if (!armedViaBus) continue;
          const chLat = routingSummary.channelInsertAll[i] ?? 0;
          const busLat = ch.directOutToRecordIn ? 0 : routingSummary.machineBusLatencySamples;
          const total = chLat + busLat;
          if (total > maxRecChDelay) maxRecChDelay = total;
        }
        return {
          activeMonitorPlaybackDelaySamples: maxTapePbInsert,
          activeMonitorInputChannelDelaySamples: maxRecChDelay,
        };
      }
      // BUS 1-4 taps pre-Master
      return {
        activeMonitorPlaybackDelaySamples:
          maxTapeChInsert + maxTapePbInsert + routingSummary.machineBusLatencySamples,
        activeMonitorInputChannelDelaySamples:
          maxExtChInsertAll + routingSummary.machineBusLatencySamples,
      };
    }

    if (machineId === 'yamaha-mt44') {
      const yamahaExt = this.getYamahaMt44Extension();
      return this.computeYamahaExtensionMonitorDelayBreakdown(yamahaExt, routingSummary);
    }

    if (machineId === 'fostex-x15') {
      const fostexExt = this.session.machineExtensions?.['fostex-x15'];
      let x15TapeChInsert = 0;
      let x15ExtChInsert = 0;
      let hasExtInput = false;
      for (let i = 0; i < Math.min(2, chCount); i++) {
        const xCh = fostexExt?.channels?.[i];
        const sessCh = this.session.mixer.channels[i];
        if (sessCh?.mute) continue;
        const mode = xCh
          ? xCh.inputSelect
          : !sessCh || sessCh.inputSelect === 'off'
          ? 'off'
          : sessCh.inputSelect === 'tape'
          ? 'remix'
          : 'mic';
        const lat = routingSummary.channelInsertAll[i] ?? 0;
        if (mode === 'remix') {
          if (lat > x15TapeChInsert) x15TapeChInsert = lat;
        } else if (mode === 'mic' || mode === 'line') {
          hasExtInput = true;
          if (lat > x15ExtChInsert) x15ExtChInsert = lat;
        }
      }
      return {
        activeMonitorPlaybackDelaySamples:
          masterDelay + x15TapeChInsert + maxTapePbInsert,
        activeMonitorInputChannelDelaySamples: hasExtInput
          ? masterDelay + x15ExtChInsert
          : 0,
      };
    }

    if (machineId === 'cutec-mr402') {
      const cutecExt = this.session.machineExtensions?.['cutec-mr402'];
      const cutecMode = cutecExt?.monitorMode ?? 'mixdown';
      const monTracks = cutecExt?.monitorTracks;
      let anyMonitoredRecTrack = false;
      for (let i = 0; i < Math.min(4, chCount); i++) {
        const cCh = cutecExt?.channels?.[i];
        const status = cCh
          ? cCh.status
          : this.session.mixer.channels[i]?.recArmed
          ? 'record'
          : 'play';
        const monOn = monTracks ? monTracks[i] !== false : true;
        if (status === 'record' && monOn) {
          anyMonitoredRecTrack = true;
          break;
        }
      }

      let maxPlayDelay = 0;
      let maxRecChDelay = 0;
      for (let i = 0; i < Math.min(4, chCount); i++) {
        const cCh = cutecExt?.channels?.[i];
        const status = cCh
          ? cCh.status
          : this.session.mixer.channels[i]?.recArmed
          ? 'record'
          : 'play';
        const monOn = monTracks ? monTracks[i] !== false : true;
        const postPreLat = routingSummary.channelInsertUpToPostPreamp[i] ?? 0;
        const postEqUpToLat = routingSummary.channelInsertUpToPostEq[i] ?? 0;
        const postEqOnlyLat = Math.max(0, postEqUpToLat - postPreLat);
        const tapePbLat = routingSummary.tapePlaybackInsertLatency[i] ?? 0;

        if (cutecMode === 'mixdown') {
          if (status === 'play') {
            const pbDelay = tapePbLat + postEqOnlyLat;
            if (pbDelay > maxPlayDelay) maxPlayDelay = pbDelay;
          }
        } else {
          if (
            (status === 'play' && monOn) ||
            (status === 'send' && (monOn || anyMonitoredRecTrack))
          ) {
            const pbDelay = tapePbLat + postEqOnlyLat;
            if (pbDelay > maxPlayDelay) maxPlayDelay = pbDelay;
          }
          if (status === 'record' && monOn) {
            if (postEqUpToLat > maxRecChDelay) maxRecChDelay = postEqUpToLat;
          } else if (status === 'send' && anyMonitoredRecTrack) {
            if (postPreLat > maxRecChDelay) maxRecChDelay = postPreLat;
          }
        }
      }
      return {
        activeMonitorPlaybackDelaySamples:
          cutecMode === 'mixdown' ? masterDelay + maxPlayDelay : maxPlayDelay,
        activeMonitorInputChannelDelaySamples: cutecMode === 'monitor' ? maxRecChDelay : 0,
      };
    }

    if (machineId === 'clarion-5500') {
      const clarionExt = this.getClarion5500Extension();
      return this.computeClarionExtensionMonitorDelayBreakdown(clarionExt, routingSummary);
    }

    // Classic 4/6-ch Portastudios (teac-144, tascam-244, tascam-246)
    const mode = this.session.monitoringMode;
    let activeMonitorPlaybackDelaySamples = 0;
    if (mode === 'remix') {
      activeMonitorPlaybackDelaySamples = masterDelay + maxTapeChInsert + maxTapePbInsert;
    } else if (mode === 'cue') {
      activeMonitorPlaybackDelaySamples = maxTapePbInsert;
    }

    let activeMonitorInputChannelDelaySamples = 0;
    const extChannels = this.session.mixer.channels
      .slice(0, chCount)
      .map((c, idx) => ({ c, idx }))
      .filter(({ c }) => Boolean(c) && isExternalChannelInput(c.inputSelect));

    for (let k = 0; k < extChannels.length; k++) {
      const { c, idx } = extChannels[k];
      if (c.monitorEnabled) {
        if ((c.monitorLevel ?? 0) > 0.005) {
          const d =
            c.monitorSource === 'channel' ? (routingSummary.channelInsertUpToPostEq[idx] ?? 0) : 0;
          if (d > activeMonitorInputChannelDelaySamples) {
            activeMonitorInputChannelDelaySamples = d;
          }
        }
      } else if (mode === 'remix' && !c.mute) {
        const d = masterDelay + (routingSummary.channelInsertAll[idx] ?? 0);
        if (d > activeMonitorInputChannelDelaySamples) {
          activeMonitorInputChannelDelaySamples = d;
        }
      }
    }

    return {
      activeMonitorPlaybackDelaySamples,
      activeMonitorInputChannelDelaySamples,
    };
  }

  private getActiveRoutingSummaryForLatencyCheck(): RoutingConfigLatencySummary {
    if (this.kernel) {
      return this.buildRoutingSummaryFromActiveKernel(this.kernel);
    }
    const sessionRate = resolveSessionSampleRate(this.session.sampleRate, PROJECT_SAMPLE_RATE);
    const activeProfileSpec = resolvePerformanceProfile(this.performanceProfileState);
    return computeRoutingConfigLatencySummary(
      this.session.universalRouting,
      sessionRate,
      activeProfileSpec.maxOversamplingFactor,
      this.hardwareConfig.controls.channelCount,
      this.hardwareConfig.controls.trackCount,
      this.hardwareConfig.identity.machineId
    );
  }

  private computeYamahaExtensionMonitorDelayBreakdown(
    yamahaExt: YamahaMt44SystemSessionExtension,
    routingSummary: RoutingConfigLatencySummary
  ): {
    activeMonitorPlaybackDelaySamples: number;
    activeMonitorInputChannelDelaySamples: number;
  } {
    const mm30 = (yamahaExt.mm30 as Mm30SessionState | undefined) ?? createDefaultMm30SessionState();
    const pb44 = (yamahaExt.pb44 as Pb44SessionState | undefined) ?? createDefaultPb44SessionState();
    const cordIdx: [number, number, number, number] = [-1, -1, -1, -1];
    const pbSrcToIdx: Record<string, number> = {
      'mm30-tape-out-1': 0,
      'mm30-tape-out-2': 1,
      'mm30-tape-out-3': 2,
      'mm30-tape-out-4': 3,
      'mm30-line-out-l': 4,
      'mm30-line-out-r': 5,
      'mt44-line-out-1': 6,
      'mt44-line-out-2': 7,
      'mt44-line-out-3': 8,
      'mt44-line-out-4': 9,
    };
    const pbDestToIdx: Record<string, number> = {
      'mm30-tape-in-1': 0,
      'mm30-tape-in-2': 1,
      'mm30-tape-in-3': 2,
      'mm30-tape-in-4': 3,
    };
    for (let i = 0; i < (pb44.patchCords?.length ?? 0); i++) {
      const cord = pb44.patchCords[i];
      const dst = pbDestToIdx[cord.to];
      const src = pbSrcToIdx[cord.from];
      if (dst !== undefined && src !== undefined) {
        cordIdx[dst] = src;
      }
    }

    const trackModes: [
      'play' | 'rec',
      'play' | 'rec',
      'play' | 'rec',
      'play' | 'rec',
    ] = [
      yamahaExt.mt44.tracks[0]?.mode ?? 'play',
      yamahaExt.mt44.tracks[1]?.mode ?? 'play',
      yamahaExt.mt44.tracks[2]?.mode ?? 'play',
      yamahaExt.mt44.tracks[3]?.mode ?? 'play',
    ];
    const mmChannels = [0, 1, 2, 3].map((idx) => {
      const ch = mm30.channels?.[idx];
      return {
        inputSource: ch?.inputSource ?? 'tape',
        fader: ch?.fader ?? 0.75,
        mute: Boolean(ch?.mute),
      };
    });

    const re = this.kernel?.routingEngine;
    const cfg = this.session.universalRouting;
    const hasTapeSend = [0, 1, 2, 3].map((i) =>
      re
        ? re.hasActiveSourceSendToMaster(SOURCE_IDX_TAPE_BASE + i, true)
        : hasActiveUniversalSourceSendToMaster(cfg, `tape-${i + 1}`, true)
    );
    const hasChPreSend = [0, 1, 2, 3].map((i) =>
      re
        ? re.hasActiveSourceSendToMaster(SOURCE_IDX_CH_BASE + i, false)
        : hasActiveUniversalSourceSendToMaster(cfg, `ch-${i + 1}`, false)
    );

    const chPreFader =
      routingSummary.channelInsertUpToPreFader ?? routingSummary.channelInsertUpToPostEq;
    const mainBusAndMasterDelaySamples =
      routingSummary.mainBusCompensatorSamples +
      routingSummary.machineBusLatencySamples +
      routingSummary.masterLatencySamples;

    return computeYamahaMt44MonitorDelayBreakdown({
      monitoringMode: this.session.monitoringMode,
      hostPhonesLevel: this.phonesLevelState,
      mm30PhonesLevel: mm30.phonesLevel ?? 0.7,
      mm30MasterFader: mm30.masterFader ?? 0.75,
      hasReflectiveFoil: yamahaExt.mt44.hasReflectiveFoil !== false,
      mt44TrackModes: trackModes,
      pb44ReplayCordSourceIdx: cordIdx,
      mm30Channels: mmChannels,
      tapePlaybackInsertLatency: routingSummary.tapePlaybackInsertLatency,
      channelInsertUpToPreFader: chPreFader,
      chPreFaderSendLatency: routingSummary.channelPreFaderSendLatency ?? chPreFader,
      channelInsertAll: routingSummary.channelInsertAll,
      hasTapeDirectSendToMaster: hasTapeSend,
      hasChPreFaderSendToMaster: hasChPreSend,
      mainBusAndMasterDelaySamples,
    });
  }

  private computeClarionExtensionMonitorDelayBreakdown(
    clarionExt: Clarion5500SystemSessionExtension,
    routingSummary: RoutingConfigLatencySummary
  ): {
    activeMonitorPlaybackDelaySamples: number;
    activeMonitorInputChannelDelaySamples: number;
  } {
    const re = this.kernel?.routingEngine;
    const cfg = this.session.universalRouting;
    const hasChSend = [0, 1, 2, 3].map((i) =>
      re
        ? re.hasActiveSourceSendToMaster(SOURCE_IDX_CH_BASE + i, true)
        : hasActiveUniversalSourceSendToMaster(cfg, `ch-${i + 1}`, true)
    );
    const xdModes = [0, 1, 2, 3].map((i) => clarionExt.xd5500.channels[i]?.mode ?? 'play');
    const xdIoLevels = [0, 1, 2, 3].map(
      (i) => clarionExt.xd5500.channels[i]?.inputOutputLevel ?? 0.75
    );
    const xaChannels = [0, 1, 2, 3].map((i) => {
      const ch = clarionExt.xa5500.channels[i];
      return {
        inputSource: ch?.inputSource ?? 'xd-tape',
        fader: ch?.fader ?? 0.75,
        monitorLevel: ch?.monitorLevel ?? 0.7,
        mute: Boolean(ch?.mute),
        solo: Boolean(ch?.solo),
      };
    });
    const masterOnlyDelaySamples =
      routingSummary.mainBusCompensatorSamples + routingSummary.masterLatencySamples;

    return computeClarion5500MonitorDelayBreakdown({
      xdPowerOn: clarionExt.xd5500.powerOn !== false,
      xaPowerOn: clarionExt.xa5500.powerOn !== false,
      speakerMonitorEnabled: Boolean(clarionExt.xa5500.speakerMonitorEnabled),
      hostPhonesLevel: this.phonesLevelState,
      xaPhonesLevel: clarionExt.xa5500.phonesLevel ?? 0.7,
      monitorFromStereoDeck: Boolean(clarionExt.xa5500.stereoDeck?.monitorFromDeck),
      xaMasterLevel: clarionExt.xa5500.masterLevel ?? 0.8,
      xdTracksToXaChannels: clarionExt.interconnect?.xdTracksToXaChannels !== false,
      xdMixOutToXaAux: Boolean(clarionExt.interconnect?.xdMixOutToXaAux),
      xdSendLoopToXaEcho: clarionExt.interconnect?.xdSendLoopToXaEcho !== false,
      xdMixDownEnabled: Boolean(clarionExt.xd5500.mixDownEnabled),
      xdOutputMasterLevel: clarionExt.xd5500.outputMasterLevel ?? 0.8,
      xaEchoActive:
        clarionExt.xa5500.echo.mode !== 'off' && clarionExt.xa5500.echo.level > 0.005,
      xdChannelModes: xdModes,
      xdIoLevels,
      xaChannels,
      chInsertUpToPostEq: routingSummary.channelInsertUpToPostEq,
      hasChSendToMaster: hasChSend,
      masterOnlyDelaySamples,
    });
  }

  private buildRoutingSummaryFromActiveKernel(
    kernel: Tascam244DspKernel
  ): RoutingConfigLatencySummary {
    const chCount = this.hardwareConfig.controls.channelCount;
    const trkCount = this.hardwareConfig.controls.trackCount;
    const re = kernel.routingEngine;
    const lat = kernel.getLatencyBreakdownSamples();
    const chPre: number[] = [];
    const chEq: number[] = [];
    const chPreFader: number[] = [];
    const chPreFaderSendLat: number[] = [];
    const chAll: number[] = [];
    let maxCh = 0;
    for (let ch = 1; ch <= chCount; ch++) {
      const pre = re.getChannelInsertLatencySamples(ch, 'post-preamp');
      const eq = re.getChannelInsertLatencySamples(ch, 'post-eq');
      const preFader = re.getChannelInsertLatencySamples(ch, 'pre-fader');
      const preFaderSend = re.getChannelPreFaderSendLatencySamples(ch);
      const all = re.getChannelInsertLatencySamples(ch, 'all');
      chPre.push(pre);
      chEq.push(eq);
      chPreFader.push(preFader);
      chPreFaderSendLat.push(preFaderSend);
      chAll.push(all);
      if (all > maxCh) maxCh = all;
    }
    const tapeLat: number[] = [];
    for (let trk = 1; trk <= trkCount; trk++) {
      tapeLat.push(re.getTapePlaybackInsertLatencySamples(trk));
    }
    return {
      pdcLatencySamples: lat.pdcLatencySamples,
      limiterLookaheadSamples: lat.limiterLookaheadSamples,
      masterLatencySamples: lat.masterLatencySamples,
      mainBusCompensatorSamples: re.getMainBusCompensatorSamples(),
      machineBusLatencySamples: re.getMachineBusLatencySamples(),
      maxChInsertLatencySamples: maxCh,
      channelInsertUpToPostPreamp: chPre,
      channelInsertUpToPostEq: chEq,
      channelInsertUpToPreFader: chPreFader,
      channelPreFaderSendLatency: chPreFaderSendLat,
      channelInsertAll: chAll,
      tapePlaybackInsertLatency: tapeLat,
    };
  }

  private estimateLatencyPlan(): ComputedLatencyPlan {
    const sessionRate = resolveSessionSampleRate(this.session.sampleRate, PROJECT_SAMPLE_RATE);
    const activeProfileSpec = resolvePerformanceProfile(this.performanceProfileState);

    let routingSummary: RoutingConfigLatencySummary;
    let pdcLatencySamples = 0;
    let limiterLookaheadSamples = 0;

    if (
      this.audioBackend === 'audioworklet' &&
      this.hasWorkletTelemetry &&
      !this.workletLatencyTelemetryDirty
    ) {
      routingSummary = computeRoutingConfigLatencySummary(
        this.session.universalRouting,
        sessionRate,
        activeProfileSpec.maxOversamplingFactor,
        this.hardwareConfig.controls.channelCount,
        this.hardwareConfig.controls.trackCount,
        this.hardwareConfig.identity.machineId
      );
      pdcLatencySamples = this.workletPdcLatencySamples;
      limiterLookaheadSamples = this.workletLimiterLookaheadSamples;
    } else if (this.kernel) {
      routingSummary = this.buildRoutingSummaryFromActiveKernel(this.kernel);
      pdcLatencySamples = routingSummary.pdcLatencySamples;
      limiterLookaheadSamples = routingSummary.limiterLookaheadSamples;
    } else {
      routingSummary = computeRoutingConfigLatencySummary(
        this.session.universalRouting,
        sessionRate,
        activeProfileSpec.maxOversamplingFactor,
        this.hardwareConfig.controls.channelCount,
        this.hardwareConfig.controls.trackCount,
        this.hardwareConfig.identity.machineId
      );
      pdcLatencySamples = routingSummary.pdcLatencySamples;
      limiterLookaheadSamples = routingSummary.limiterLookaheadSamples;
    }

    const {
      activeMonitorPlaybackDelaySamples,
      activeMonitorInputChannelDelaySamples,
    } = this.computeActiveMonitorDelayBreakdown(routingSummary);

    const assignedExternalDeviceIds: string[] = [];
    const chCount = Math.min(
      6,
      this.hardwareConfig.controls.channelCount,
      this.session.mixer.channels.length
    );
    for (let i = 0; i < chCount; i++) {
      const ch = this.session.mixer.channels[i];
      if (!ch || !isExternalChannelInput(ch.inputSelect)) continue;
      assignedExternalDeviceIds.push(normalizeLatencyDeviceKey(ch.audioInputDeviceId ?? 'default'));
    }

    return computeAudioLatencyPlan({
      ctx: this.ctx,
      backend: this.audioBackend,
      deviceSampleRate: this.deviceSampleRate || sessionRate,
      sessionSampleRate: sessionRate,
      profileSpec: activeProfileSpec,
      pdcLatencySamples,
      limiterLookaheadSamples,
      activeMonitorPlaybackDelaySamples,
      activeMonitorInputChannelDelaySamples,
      selectedOutputDeviceId: this.getEffectiveSelectedOutputDeviceId(),
      assignedExternalDeviceIds,
      connectedStreams: this.collectConnectedInputLatencyDescriptors(),
      calibrations: this.deviceLatencyCalibrations,
    });
  }

  private getEffectiveSelectedOutputDeviceId(): string {
    const explicit = this.selectedOutputDeviceId?.trim() ?? '';
    if (explicit.length > 0 && explicit !== 'default') {
      return explicit;
    }
    const defaultOut = this.enumeratedOutputDevices.find((d) => d.deviceId === 'default');
    if (defaultOut && defaultOut.label.trim().length > 0) {
      return `default:${defaultOut.label.trim()}`;
    }
    return 'default';
  }

  private resetFallbackPerInputAlignmentState(): void {
    this.fallbackPerInputDelaySamples.fill(0);
    this.fallbackHasPerInputAlign = false;
    this.fallbackInputAlignWriteIdx.fill(0);
    if (this.fallbackInputAlignRings) {
      for (let i = 0; i < this.fallbackInputAlignRings.length; i++) {
        this.fallbackInputAlignRings[i].fill(0);
      }
    }
  }

  private clearStaleWorkletTelemetryState(): void {
    this.hasWorkletTelemetry = false;
    this.workletLatencyTelemetryDirty = true;
    this.workletPdcLatencySamples = 0;
    this.workletLimiterLookaheadSamples = 0;
    this.workletActiveMonitorPlaybackDelaySamples = 0;
    this.workletInputSrcConversions = 0;
    this.workletOutputSrcConversions = 0;
    this.lastPushedWorkletRecordCompSamples = -1;
    this.lastPushedWorkletPerInputDelays.fill(0);
    this.lastComputedLatencyPlan = null;
  }

  public recomputeAndPushLatencyCompensation(force = false): ComputedLatencyPlan {
    const rawPlan = this.estimateLatencyPlan();
    const lockActiveMidTake =
      !this.allowCompensationUpdateDuringTake &&
      this.isActivelyRecordingNow() &&
      this.activeTakeLockedRecordCompSamples !== null &&
      rawPlan.recordCompensationSamples !== this.activeTakeLockedRecordCompSamples;

    let plan = rawPlan;
    if (lockActiveMidTake && this.activeTakeLockedRecordCompSamples !== null) {
      this.deferredMidTakeLatencyRecalc = true;
      const lockedSamples = this.activeTakeLockedRecordCompSamples;
      const sessionRate = resolveSessionSampleRate(this.session.sampleRate, PROJECT_SAMPLE_RATE);
      plan = {
        ...rawPlan,
        recordCompensationSamples: lockedSamples,
        breakdown: {
          ...rawPlan.breakdown,
          appliedRecordCompensationSamples: lockedSamples,
          appliedRecordCompensationMs: (lockedSamples / sessionRate) * 1000,
        },
      };
    }

    this.lastComputedLatencyPlan = plan;

    let hasAlign = false;
    for (let i = 0; i < 6; i++) {
      const nextD = Math.min(
        MAX_INPUT_ALIGNMENT_DELAY_SAMPLES,
        Math.max(0, plan.perInputDelaySamples[i] ?? 0)
      );
      if (this.fallbackPerInputDelaySamples[i] !== nextD) {
        this.fallbackPerInputDelaySamples[i] = nextD;
        this.fallbackInputAlignWriteIdx[i] = 0;
        if (this.fallbackInputAlignRings && this.fallbackInputAlignRings[i]) {
          this.fallbackInputAlignRings[i].fill(0);
        }
      }
      if (nextD > 0) hasAlign = true;
    }
    this.fallbackHasPerInputAlign = hasAlign;

    if (this.kernel) {
      this.kernel.setRecordCompensationSamples(plan.recordCompensationSamples);
    }

    if (this.workletNode && this.audioBackend === 'audioworklet') {
      let changed = force || this.lastPushedWorkletRecordCompSamples !== plan.recordCompensationSamples;
      if (!changed) {
        for (let i = 0; i < 6; i++) {
          if (this.lastPushedWorkletPerInputDelays[i] !== (plan.perInputDelaySamples[i] ?? 0)) {
            changed = true;
            break;
          }
        }
      }
      if (changed) {
        this.lastPushedWorkletRecordCompSamples = plan.recordCompensationSamples;
        for (let i = 0; i < 6; i++) {
          this.lastPushedWorkletPerInputDelays[i] = plan.perInputDelaySamples[i] ?? 0;
        }
        this.postWorkletMessage({
          type: 'latencyCompensation',
          recordCompensationSamples: plan.recordCompensationSamples,
          perInputDelaySamples: [...plan.perInputDelaySamples],
        });
      }
    }

    return plan;
  }

  private applyFallbackPerInputAlignment(
    rawInputs: Float32Array[],
    channelCount: number,
    blockSize: number
  ): Float32Array[] {
    if (!this.fallbackHasPerInputAlign) {
      return rawInputs;
    }
    const RING_CAP = 8192;
    const RING_MASK = RING_CAP - 1;
    if (!this.fallbackInputAlignRings) {
      this.fallbackInputAlignRings = [
        new Float32Array(RING_CAP),
        new Float32Array(RING_CAP),
        new Float32Array(RING_CAP),
        new Float32Array(RING_CAP),
        new Float32Array(RING_CAP),
        new Float32Array(RING_CAP),
      ];
    }
    if (!this.fallbackAlignedInScratch) {
      const cap = Math.max(4096, blockSize);
      this.fallbackAlignedInScratch = [
        new Float32Array(cap),
        new Float32Array(cap),
        new Float32Array(cap),
        new Float32Array(cap),
        new Float32Array(cap),
        new Float32Array(cap),
      ];
    }
    const maxCh = Math.min(6, channelCount, rawInputs.length);
    for (let ch = 0; ch < maxCh; ch++) {
      const delay = this.fallbackPerInputDelaySamples[ch] | 0;
      if (delay <= 0) {
        this.fallbackAlignedInScratch[ch] = rawInputs[ch];
        continue;
      }
      const clampedDelay = Math.min(MAX_INPUT_ALIGNMENT_DELAY_SAMPLES, delay);
      let scratch = this.fallbackAlignedInScratch[ch];
      if (!scratch || scratch.length < blockSize) {
        scratch = new Float32Array(Math.max(4096, blockSize));
        this.fallbackAlignedInScratch[ch] = scratch;
      }
      const ring = this.fallbackInputAlignRings[ch];
      const src = rawInputs[ch];
      let wIdx = this.fallbackInputAlignWriteIdx[ch];
      for (let i = 0; i < blockSize; i++) {
        ring[wIdx] = i < src.length ? src[i] : 0;
        scratch[i] = ring[(wIdx - clampedDelay) & RING_MASK];
        wIdx = (wIdx + 1) & RING_MASK;
      }
      this.fallbackInputAlignWriteIdx[ch] = wIdx;
    }
    return this.fallbackAlignedInScratch;
  }

  public getDeviceLatencyCalibrations(): DeviceLatencyCalibrationEntry[] {
    return Array.from(this.deviceLatencyCalibrations.values()).map((c) => ({ ...c }));
  }

  public getDeviceLatencyCalibration(deviceId?: string): DeviceLatencyCalibrationEntry | null {
    const key = normalizeLatencyDeviceKey(deviceId);
    const entry = this.deviceLatencyCalibrations.get(key);
    return entry ? { ...entry } : null;
  }

  public setDeviceLatencyManualTrim(
    deviceId: string,
    manualTrimMs: number,
    deviceLabel?: string
  ): DeviceLatencyCalibrationEntry {
    const key = normalizeLatencyDeviceKey(deviceId);
    const prev = this.deviceLatencyCalibrations.get(key);
    const cleanTrim = clampManualTrimMs(manualTrimMs);
    const next: DeviceLatencyCalibrationEntry = {
      deviceId: key,
      deviceLabel: deviceLabel ?? prev?.deviceLabel,
      residualIoOffsetMs: prev?.residualIoOffsetMs ?? 0,
      manualTrimMs: cleanTrim,
      calibrationMethod:
        prev?.calibrationMethod === 'loopback'
          ? 'loopback'
          : cleanTrim !== 0
          ? 'manual'
          : 'none',
      measuredRoundTripMs: prev?.measuredRoundTripMs,
      measuredAtSampleRate: prev?.measuredAtSampleRate,
      measuredOutputDeviceId: prev?.measuredOutputDeviceId,
      updatedAtIso: new Date().toISOString(),
    };
    this.deviceLatencyCalibrations.set(key, next);
    savePersistedDeviceLatencyCalibrations(this.deviceLatencyCalibrations);
    // Applies exclusively to FUTURE recordings; never shifts previously recorded TapeMedium takes.
    this.recomputeAndPushLatencyCompensation(true);
    this.onUpdate?.();
    return { ...next };
  }

  public resetDeviceLatencyCalibration(deviceId?: string): void {
    if (typeof deviceId === 'string' && deviceId.trim().length > 0) {
      this.deviceLatencyCalibrations.delete(normalizeLatencyDeviceKey(deviceId));
    } else {
      this.deviceLatencyCalibrations.clear();
    }
    savePersistedDeviceLatencyCalibrations(this.deviceLatencyCalibrations);
    this.recomputeAndPushLatencyCompensation(true);
    this.onUpdate?.();
  }

  public isLoopbackCalibrationRunning(): boolean {
    return this.loopbackCalibrationRunning;
  }

  /**
   * Plays a short deterministic broadband chirp + impulse probe and cross-correlates
   * the captured return to measure uncompensated hardware/driver residual I/O offset
   * for a specific audio device. Never modifies already-recorded tracks.
   */
  public async measureDeviceLoopbackLatency(
    deviceId?: string,
    options?: { channelIndex?: number; timeoutMs?: number }
  ): Promise<{
    ok: boolean;
    deviceId: string;
    measuredRoundTripMs?: number;
    residualIoOffsetMs?: number;
    confidence?: number;
    error?: string;
  }> {
    if (this.loopbackCalibrationRunning) {
      return {
        ok: false,
        deviceId: normalizeLatencyDeviceKey(deviceId),
        error: 'Ya hay una medición loopback en curso.',
      };
    }

    this.loopbackCalibrationRunning = true;
    this.onUpdate?.();
    try {
      const ctx = await this.ensureAudioContext();
      const devRate = Math.max(8000, this.deviceSampleRate || ctx.sampleRate || 48000);

      let targetChannelIdx = options?.channelIndex ?? -1;
      const connected = this.collectConnectedInputLatencyDescriptors();
      const normalizedTarget = deviceId ? normalizeLatencyDeviceKey(deviceId) : null;
      if (targetChannelIdx < 0) {
        const matched = normalizedTarget
          ? connected.find((d) => normalizeLatencyDeviceKey(d.deviceId) === normalizedTarget)
          : connected.find((d) => d.deviceId !== 'test-synth') ?? connected[0];
        targetChannelIdx = matched?.channelIndex ?? 0;
      }

      const resolved = this.resolveSlotStreamAndRoute(targetChannelIdx);
      const resolvedDevKey = normalizeLatencyDeviceKey(
        normalizedTarget ?? (resolved.isSynth ? 'test-synth' : resolved.effectiveDeviceId)
      );
      const resolvedLabel =
        resolved.streamEntry?.trackLabel ||
        this.enumeratedAudioDevices.find((d) => d.deviceId === resolvedDevKey)?.label ||
        resolvedDevKey;

      const probe = buildLoopbackCalibrationProbe(devRate, 80);
      const timeoutMs = Math.min(600, Math.max(250, options?.timeoutMs ?? 420));
      const emitOffsetSamples = 32;
      let captured: Float32Array | null = null;
      let usedBrowserScriptProbe = false;

      if (this.options.captureLoopbackProbe) {
        captured = await this.options.captureLoopbackProbe({
          probe,
          sampleRate: devRate,
          channelIndex: targetChannelIdx,
          deviceId: resolvedDevKey,
          timeoutMs,
        });
      } else {
        const tapNode =
          this.slotInputGains?.[targetChannelIdx] ??
          resolved.streamEntry?.source ??
          null;
        if (
          !tapNode ||
          typeof ctx.createBuffer !== 'function' ||
          typeof ctx.createBufferSource !== 'function' ||
          typeof ctx.createScriptProcessor !== 'function'
        ) {
          return {
            ok: false,
            deviceId: resolvedDevKey,
            error:
              'Conectá primero una interfaz/entrada de audio activa para realizar la medición loopback.',
          };
        }

        usedBrowserScriptProbe = true;
        const captureBlockSize = 256;
        const totalCaptureSamples = Math.max(
          probe.length + Math.round(devRate * 0.3),
          Math.round((timeoutMs / 1000) * devRate)
        );
        const capBuf = new Float32Array(totalCaptureSamples);
        let written = 0;

        const playBuf = ctx.createBuffer(1, emitOffsetSamples + probe.length + 64, devRate);
        playBuf.getChannelData(0).set(probe, emitOffsetSamples);
        const srcNode = ctx.createBufferSource();
        srcNode.buffer = playBuf;

        const probeProc = ctx.createScriptProcessor(captureBlockSize, 1, 1);
        const muteSink = typeof ctx.createGain === 'function' ? ctx.createGain() : null;
        if (muteSink) {
          muteSink.gain.value = 0;
        }

        await new Promise<void>((resolve) => {
          let finished = false;
          const finish = () => {
            if (finished) return;
            finished = true;
            clearTimeout(timer);
            try {
              probeProc.onaudioprocess = null;
              tapNode.disconnect(probeProc);
            } catch {
              // ignore
            }
            try {
              probeProc.disconnect();
            } catch {
              // ignore
            }
            try {
              muteSink?.disconnect();
            } catch {
              // ignore
            }
            try {
              srcNode.stop();
              srcNode.disconnect();
            } catch {
              // ignore
            }
            resolve();
          };
          const timer = setTimeout(finish, timeoutMs + 120);
          probeProc.onaudioprocess = (ev) => {
            const inCh = ev.inputBuffer.getChannelData(0);
            const take = Math.min(inCh.length, capBuf.length - written);
            if (take > 0) {
              capBuf.set(inCh.subarray(0, take), written);
              written += take;
            }
            const out0 = ev.outputBuffer.getChannelData(0);
            out0.fill(0);
            if (written >= capBuf.length) {
              finish();
            }
          };
          tapNode.connect(probeProc);
          if (muteSink) {
            probeProc.connect(muteSink);
            muteSink.connect(ctx.destination);
          } else {
            probeProc.connect(ctx.destination);
          }
          srcNode.connect(ctx.destination);
          srcNode.start(0);
        });
        captured = capBuf.subarray(0, written);
      }

      if (!captured || captured.length < probe.length) {
        return {
          ok: false,
          deviceId: resolvedDevKey,
          error: 'No se capturaron suficientes muestras durante la prueba loopback.',
        };
      }

      const detection = detectLoopbackLatencyLagSamples(probe, captured, 0);
      if (!detection.detected) {
        return {
          ok: false,
          deviceId: resolvedDevKey,
          confidence: detection.confidence,
          error:
            'No se detectó retorno loopback suficiente. Conectá un cable de salida a entrada o activá loopback en tu placa y reintentá.',
        };
      }

      const rawLagSamples = usedBrowserScriptProbe
        ? Math.max(0, detection.lagSamples - emitOffsetSamples - 256)
        : Math.max(0, detection.lagSamples);
      const measuredRoundTripMs = (rawLagSamples / devRate) * 1000;

      // Subtract browser-reported base + hardware output + track capture latency so residualIoOffsetMs
      // holds strictly the unmeasured hardware/driver offset without double counting.
      const zeroCalMap = new Map<string, DeviceLatencyCalibrationEntry>();
      const baselinePlan = computeAudioLatencyPlan({
        ctx,
        backend: this.audioBackend,
        deviceSampleRate: devRate,
        sessionSampleRate: resolveSessionSampleRate(this.session.sampleRate, PROJECT_SAMPLE_RATE),
        profileSpec: resolvePerformanceProfile(this.performanceProfileState),
        pdcLatencySamples: 0,
        limiterLookaheadSamples: 0,
        activeMonitorPlaybackDelaySamples: 0,
        connectedStreams: connected,
        calibrations: zeroCalMap,
      });
      const knownBrowserIoMs =
        baselinePlan.breakdown.outputLatencyMs + baselinePlan.breakdown.reportedCaptureLatencyMs;
      const residualIoOffsetMs = clampResidualOffsetMs(measuredRoundTripMs - knownBrowserIoMs);

      const prev = this.deviceLatencyCalibrations.get(resolvedDevKey);
      const nextEntry: DeviceLatencyCalibrationEntry = {
        deviceId: resolvedDevKey,
        deviceLabel: resolvedLabel,
        residualIoOffsetMs,
        manualTrimMs: prev?.manualTrimMs ?? 0,
        calibrationMethod: 'loopback',
        measuredRoundTripMs: Math.round(measuredRoundTripMs * 100) / 100,
        measuredAtSampleRate: Math.round(devRate),
        measuredOutputDeviceId: this.getEffectiveSelectedOutputDeviceId(),
        updatedAtIso: new Date().toISOString(),
      };
      this.deviceLatencyCalibrations.set(resolvedDevKey, nextEntry);
      savePersistedDeviceLatencyCalibrations(this.deviceLatencyCalibrations);
      this.recomputeAndPushLatencyCompensation(true);
      this.onUpdate?.();

      return {
        ok: true,
        deviceId: resolvedDevKey,
        measuredRoundTripMs: nextEntry.measuredRoundTripMs,
        residualIoOffsetMs,
        confidence: Math.round(detection.confidence * 1000) / 1000,
      };
    } finally {
      this.loopbackCalibrationRunning = false;
      this.onUpdate?.();
    }
  }

  private syncChangedWorkletDeltas(immediate = false): void {
    const s = this.workletSyncedState;
    if (!s || !this.workletNode || s.workletNode !== this.workletNode) return;

    if (s.performanceProfile !== this.performanceProfileState) {
      this.postWorkletMessage({
        type: 'setPerformanceProfile',
        profile: this.performanceProfileState,
      });
    }
    if (s.performanceInstrumentationEnabled !== this.performanceInstrumentationEnabled) {
      this.postWorkletMessage({
        type: 'setPerformanceInstrumentation',
        enabled: this.performanceInstrumentationEnabled,
      });
    }

    const curLoop = this.getNormalizedSessionLoop();
    if (s.loopKey !== this.computeLoopKey(curLoop)) {
      this.postWorkletMessage({
        type: 'loop',
        enabled: curLoop.enabled,
        inMeters: curLoop.inMeters,
        outMeters: curLoop.outMeters,
      });
    }

    if (s.recordingMode !== this.session.recordingMode) {
      this.postWorkletMessage({ type: 'recordingMode', value: this.session.recordingMode });
    }
    if (s.monitoringMode !== this.session.monitoringMode) {
      this.postWorkletMessage({ type: 'monitoring', value: this.session.monitoringMode });
    }
    if (s.dbxEnabled !== Boolean(this.session.mixer.dbxGlobalEnabled)) {
      this.postWorkletMessage({ type: 'dbx', value: Boolean(this.session.mixer.dbxGlobalEnabled) });
    }

    const t12 = this.session.mixer.dbxTracks12Enabled ?? true;
    const t34 = this.session.mixer.dbxTracks34Enabled ?? true;
    const t4Sync = Boolean(this.session.mixer.dbxTrack4SyncBypass);
    if (
      s.dbxTracks12Enabled !== t12 ||
      s.dbxTracks34Enabled !== t34 ||
      s.dbxTrack4SyncBypass !== t4Sync
    ) {
      this.postWorkletMessage({
        type: 'dbxSwitches',
        tracks12: t12,
        tracks34: t34,
        track4SyncBypass: t4Sync,
      });
    }

    const dolbyBypass = Boolean(this.session.mixer.dolbyCServiceBypass);
    if (s.dolbyCServiceBypass !== dolbyBypass) {
      this.postWorkletMessage({ type: 'dolbyCServiceBypass', value: dolbyBypass });
    }

    const recStates = this.session.trackRecStates ?? ['safe', 'safe', 'safe', 'safe'];
    if (
      s.fostexTrackRecStates.length !== recStates.length ||
      recStates.some((st, idx) => s.fostexTrackRecStates[idx] !== st)
    ) {
      this.postWorkletMessage({
        type: 'fostexTrackRecStates',
        states: [...recStates],
      });
    }

    const phonesSource = this.session.fostexPhonesSource ?? 'monmix';
    if (s.fostexPhonesSource !== phonesSource) {
      this.postWorkletMessage({ type: 'fostexPhonesSource', value: phonesSource });
    }

    const meterMode = this.session.fostexMeterMode ?? 'recorder';
    if (s.fostexMeterMode !== meterMode) {
      this.postWorkletMessage({ type: 'fostexMeterMode', value: meterMode });
    }

    const aux1 = this.session.mixer.auxIn1Level ?? 1;
    const aux2 = this.session.mixer.auxIn2Level ?? 1;
    if (s.fostexAuxInLevels[0] !== aux1 || s.fostexAuxInLevels[1] !== aux2) {
      this.postWorkletMessage({
        type: 'fostexAuxInLevels',
        auxIn1: aux1,
        auxIn2: aux2,
        immediate,
      });
    }

    if (s.masterFader !== this.session.mixer.masterFader) {
      this.postWorkletMessage({
        type: 'masterFader',
        value: this.session.mixer.masterFader,
        immediate,
      });
    }
    if (s.auxReturnGain !== this.auxReturnGainState) {
      this.postWorkletMessage({
        type: 'auxReturn',
        value: this.auxReturnGainState,
        immediate,
      });
    }
    if (s.auxLoopback !== this.auxLoopbackState) {
      this.postWorkletMessage({
        type: 'auxLoopback',
        value: this.auxLoopbackState,
      });
    }
    if (s.phonesLevel !== this.phonesLevelState) {
      this.postWorkletMessage({
        type: 'phonesLevel',
        value: this.phonesLevelState,
        immediate,
      });
    }
    if (s.availablePhysicalInputs !== this.availablePhysicalInputs) {
      this.postWorkletMessage({
        type: 'availablePhysicalInputs',
        value: this.availablePhysicalInputs,
      });
    }

    const casKey = this.computePrimaryCassetteProfileKey();
    if (s.cassetteProfileKey !== casKey) {
      this.postWorkletMessage({
        type: 'cassetteProfile',
        formulationId: this.cassette.formulationId,
        biasOffset: this.getEffectiveCassetteBiasOffset(),
        coercivityRetention: this.cassette.magneticState.coercivityRetention,
        defects: [...this.cassette.defects],
        calibrationTrimDb: this.cassette.recordedCalibrationTrimDb ?? 0,
        writeProtected: this.isPrimaryTapeWriteProtected(),
        mediumWowFlutterPercent: computeCassetteAdditionalWowFlutterPercent(this.cassette),
      });
    }

    const secKey = this.computeSecondaryCassetteProfileKey();
    if (secKey !== null && s.secondaryCassetteProfileKey !== secKey && this.secondaryCassette) {
      this.postWorkletMessage({
        type: 'secondaryCassetteProfile',
        coercivityRetention: this.secondaryCassette.magneticState.coercivityRetention,
        defects: [...this.secondaryCassette.defects],
        writeProtected: this.isSecondaryTapeWriteProtected(),
        calibrationTrimDb: this.secondaryCassette.recordedCalibrationTrimDb ?? 0,
      });
    }

    if (s.universalRoutingRevision !== this.universalRoutingRevision) {
      this.postWorkletMessage({
        type: 'universalRouting',
        config: this.ensureUniversalRouting(),
        immediate,
      });
    }

    const machineId = this.hardwareConfig.identity.machineId;
    const rawExt = this.getActiveRawMachineExtension();
    if (rawExt !== undefined && s.extensionRef !== rawExt) {
      if (machineId === 'yamaha-mt44') {
        this.postWorkletMessage({
          type: 'yamahaMt44Extension',
          extension: rawExt as YamahaMt44SystemSessionExtension,
        });
      } else if (machineId === 'clarion-5500') {
        this.postWorkletMessage({
          type: 'clarion5500Extension',
          extension: rawExt as Clarion5500SystemSessionExtension,
        });
      } else if (machineId === 'fostex-x15') {
        this.postWorkletMessage({
          type: 'fostexX15Extension',
          extension: rawExt as FostexX15SystemSessionExtension,
          immediate,
        });
      } else if (machineId === 'cutec-mr402') {
        this.postWorkletMessage({
          type: 'cutecMr402Extension',
          extension: rawExt as CutecMr402SystemSessionExtension,
          immediate,
        });
      }
    }

    const headPayload = this.getHeadCouplingPayload();
    if (
      s.headCouplingCassetteRef !== headPayload.cassette ||
      s.headCouplingSpeedMps !== headPayload.activeMachineSpeedMps ||
      s.headCouplingLabRef !== headPayload.experimentalLab
    ) {
      this.postWorkletMessage({ type: 'headCoupling', ...headPayload });
    }

    if (s.automationRef !== this.session.automation) {
      this.postWorkletMessage({
        type: 'automationState',
        automation: this.getAutomationState(),
      });
    }

    const channels = this.session.mixer.channels;
    for (let i = 0; i < channels.length; i++) {
      const ch = channels[i];
      const syncedCh = s.channels[i];
      if (!syncedCh || !this.channelStatesEqual(syncedCh, ch)) {
        this.postWorkletMessage({
          type: 'channel',
          index: i,
          params: { ...ch },
          immediate,
        });
      }
    }
  }

  private syncSessionToKernel(
    immediate = false,
    tapeSyncMode: 'full' | 'tracks' | 'none' = 'full',
    modifiedTracks?: readonly number[],
    forceFullInitState = false
  ): void {
    this.ensureSanitizedUniversalRouting();
    this.syncAccessStateFromRouting();
    const curLoop = this.getNormalizedSessionLoop();
    const curLoopKey = this.computeLoopKey(curLoop);
    if (this.lastAppliedTransportLoopKey !== curLoopKey) {
      this.transport.setLoopConfig(curLoop.enabled, curLoop.inMeters, curLoop.outMeters);
      this.lastAppliedTransportLoopKey = curLoopKey;
    }

    if (this.kernel) {
      this.applySessionStateToLocalKernel(immediate);
    }

    if (this.workletNode && this.audioBackend === 'audioworklet') {
      const synced = this.workletSyncedState;
      const currentRecordedTrackCount =
        this.cassette.recordedTrackCount ?? this.hardwareConfig.controls.trackCount;
      const currentRecordedSpeedMps =
        this.cassette.recordedSpeedMetersPerSec ??
        this.hardwareConfig.cassette.defaultFormatSpec.nominalSpeedMetersPerSec;
      const canUseIncrementalSync =
        !forceFullInitState &&
        tapeSyncMode !== 'full' &&
        synced !== null &&
        synced.workletNode === this.workletNode &&
        synced.machineId === this.hardwareConfig.identity.machineId &&
        synced.sampleRate === this.session.sampleRate &&
        Math.abs(synced.totalLengthMeters - this.cassette.totalLengthMeters) <= 1e-6 &&
        synced.recordedTrackCount === currentRecordedTrackCount &&
        Math.abs(synced.recordedSpeedMetersPerSec - currentRecordedSpeedMps) <= 1e-6 &&
        synced.tapeEpochPrimary === this.workletTapeEpoch.primary &&
        synced.tapeEpochSecondary === this.workletTapeEpoch.secondary;

      if (tapeSyncMode === 'full') {
        this.postWorkletMessage(this.buildInitStateMessage(true, false));
      } else if (tapeSyncMode === 'none') {
        if (canUseIncrementalSync) {
          this.syncChangedWorkletDeltas(immediate);
        } else {
          this.postWorkletMessage(this.buildInitStateMessage(false, true));
        }
      } else {
        if (canUseIncrementalSync) {
          this.syncChangedWorkletDeltas(immediate);
        } else {
          this.postWorkletMessage(this.buildInitStateMessage(false, true));
        }
        if (modifiedTracks && modifiedTracks.length > 0) {
          for (let i = 0; i < modifiedTracks.length; i++) {
            const trIdx = modifiedTracks[i];
            if (trIdx >= 0 && trIdx < 4) {
              this.workletSyncTrackers.primary.lastAppliedSeqByTrack[trIdx].clear();
            }
            this.postWorkletMessage({
              type: 'eraseTrackRange',
              trackIndex: trIdx,
              startSample: 0,
              endSample: this.tape.totalSamplesPerTrack,
              residualAttenuation: 0,
            });
          }
          const trackChunks = this.extractBinaryChunksForWorklet(modifiedTracks);
          if (trackChunks.length > 0) {
            this.postWorkletMessage({
              type: 'loadTapeChunks',
              totalLengthMeters: this.cassette.totalLengthMeters,
              nominalSpeedMetersPerSec: currentRecordedSpeedMps,
              recordedTrackCount: currentRecordedTrackCount,
              binaryChunks: trackChunks,
              replaceExisting: false,
            });
          }
        }
      }
    }
    this.recomputeAndPushLatencyCompensation();
  }

  private syncAudioRateStatus(explicitDeviceRate?: number): void {
    const sessionRate = resolveSessionSampleRate(this.session?.sampleRate, PROJECT_SAMPLE_RATE);
    if (this.ctx) {
      const effective =
        explicitDeviceRate !== undefined && Number.isFinite(explicitDeviceRate) && explicitDeviceRate > 0
          ? explicitDeviceRate
          : this.ctx.sampleRate || sessionRate;
      this.deviceSampleRate = effective;
      const mismatch = Math.abs(effective - sessionRate) >= 0.5;
      this.srcActive = mismatch;
      this.sampleRateMismatchWarning = mismatch
        ? `El dispositivo/sistema está operando a ${Math.round(effective)} Hz mientras la sesión permanece fijada en ${sessionRate} Hz (${getSessionSampleRateInfo(sessionRate).modeLabel}). C.A.S.E. aplicará SRC en tiempo real; para ejecución 100% nativa sin conversión, configurá tu placa/SO a ${sessionRate} Hz o convertí explícitamente la sesión.`
        : null;
    } else {
      this.deviceSampleRate = sessionRate;
      this.srcActive = false;
      this.sampleRateMismatchWarning = null;
    }
  }

  private createWebAudioContext(requestedSampleRate: SessionSampleRate = this.session.sampleRate): AudioContext {
    const profileSpec = resolvePerformanceProfile(this.performanceProfileState);
    const contextOptions: AudioContextOptions = {
      sampleRate: resolveSessionSampleRate(requestedSampleRate, PROJECT_SAMPLE_RATE),
      latencyHint: profileSpec.audioContextLatencyHint,
    };
    if (this.options.createAudioContext) {
      try {
        return this.options.createAudioContext(contextOptions);
      } catch {
        return this.options.createAudioContext();
      }
    }
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    try {
      return new AudioCtx(contextOptions);
    } catch {
      return new AudioCtx();
    }
  }

  /**
   * Primary real-time path: initializes AudioWorkletProcessor module & node
   * executing Tascam244DspKernel at the session sample rate (44.1 kHz or 48 kHz) without duplicating DSP.
   */
  private syncTransportPositionToAudioClock(): number {
    const clockMeters = this.getAudioClockPositionMeters();
    const snap = this.transport.getSnapshot();
    if (
      (snap.state === 'PLAY' || snap.state === 'RECORD') &&
      Number.isFinite(clockMeters) &&
      clockMeters > snap.positionMeters
    ) {
      this.transport.restoreSnapshot({
        ...snap,
        positionMeters: clockMeters,
      });
      const synced = this.syncTransportSlot();
      this.session.transport = synced;
      this.cassette.currentPositionMeters = synced.positionMeters;
      return synced.positionMeters;
    }
    return snap.positionMeters;
  }

  private async attachAudioWorkletProcessor(ctx: AudioContext): Promise<void> {
    if (!ctx.audioWorklet) {
      throw new Error('AudioWorklet API no disponible en este AudioContext.');
    }
    const workletUrl = this.options.workletModuleUrl ?? defaultWorkletModuleUrl;
    await ctx.audioWorklet.addModule(workletUrl);

    if (this.workletNode) {
      const oldNode = this.workletNode;
      this.postWorkletMessage({ type: 'dispose' });
      oldNode.port.onmessage = null;
      oldNode.onprocessorerror = null;
      try {
        this.inputMerger?.disconnect(oldNode);
      } catch {
        // ignore
      }
      try {
        oldNode.disconnect();
      } catch {
        // ignore
      }
      this.workletNode = null;
      this.workletSyncedState = null;
    }
    if (this.fallbackProcessorNode) {
      const oldFallback = this.fallbackProcessorNode;
      oldFallback.onaudioprocess = null;
      try {
        this.inputMerger?.disconnect(oldFallback);
      } catch {
        // ignore
      }
      try {
        oldFallback.disconnect();
      } catch {
        // ignore
      }
      this.fallbackProcessorNode = null;
      this.releaseLocalKernel();
    }

    const nodeOptions: AudioWorkletNodeOptions = {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      outputChannelCount: [2],
      channelCount: 6,
      channelCountMode: 'explicit',
      channelInterpretation: 'discrete',
      processorOptions: {
        machineId: this.hardwareConfig.identity.machineId,
        initialLengthMeters: this.cassette.totalLengthMeters,
        projectSampleRate: this.session.sampleRate,
        performanceProfile: this.performanceProfileState,
        performanceInstrumentationEnabled: this.performanceInstrumentationEnabled,
      },
    };
    const node = this.options.createWorkletNode
      ? this.options.createWorkletNode(ctx, 'tascam-244-processor', nodeOptions)
      : new AudioWorkletNode(ctx, 'tascam-244-processor', nodeOptions);

    this.syncTransportPositionToAudioClock();
    this.clearStaleWorkletTelemetryState();
    this.workletNode = node;
    this.audioBackend = 'audioworklet';
    this.workletError = null;
    this.syncAudioRateStatus(ctx.sampleRate || this.session.sampleRate);

    node.port.onmessage = (ev: MessageEvent<WorkletOutboundMessage>) => {
      if (this.workletNode !== node) return;
      this.handleWorkletOutboundMessage(ev.data);
    };

    node.onprocessorerror = () => {
      if (this.workletNode !== node) return;
      this.workletErrorCount += 1;
      this.workletError = 'Fallo en el hilo de AudioWorklet; cambiando a compatibilidad ScriptProcessor.';
      this.syncTransportPositionToAudioClock();
      node.port.onmessage = null;
      node.onprocessorerror = null;
      try {
        this.inputMerger?.disconnect(node);
      } catch {
        // ignore
      }
      try {
        node.disconnect();
      } catch {
        // ignore
      }
      this.workletNode = null;
      this.workletSyncedState = null;
      this.workletMayHavePendingTapeSync = false;
      for (const resolve of this.pendingTapeSyncResolvers.values()) {
        resolve();
      }
      this.pendingTapeSyncResolvers.clear();
      this.clearStaleWorkletTelemetryState();
      this.resetFallbackPerInputAlignmentState();
      if (this.ctx === ctx && !this.fallbackProcessorNode && !this.disposed) {
        this.attachScriptProcessorFallback(ctx);
      }
      this.recomputeAndPushLatencyCompensation(true);
      this.onUpdate?.();
    };

    if (this.inputMerger) {
      this.inputMerger.connect(node);
    }
    node.connect(ctx.destination);
    this.postWorkletMessage(this.buildInitStateMessage(true));
    if (this.inspectedReelTapeSlotId !== null) {
      this.postWorkletMessage({
        type: 'setInspectedReelTapeSlot',
        slotId: this.inspectedReelTapeSlotId,
      });
    }
  }

  /**
   * Compatibility fallback ONLY (separated from the primary AudioWorklet path).
   * Invoked exclusively when AudioWorklet is unsupported or fails to initialize.
   * Uses StreamingCubicResampler ONLY when device sample rate differs from session sample rate.
   */
  private attachScriptProcessorFallback(ctx: AudioContext): void {
    const profileSpec = resolvePerformanceProfile(this.performanceProfileState);
    const blockLen = profileSpec.fallbackBufferSize;
    const FALLBACK_IN_CH = 6;
    let fallbackInRingCap = 8192;
    const minRingCap = Math.max(8192, blockLen * 2);
    while (fallbackInRingCap < minRingCap) {
      fallbackInRingCap *= 2;
    }
    const processor = ctx.createScriptProcessor(blockLen, FALLBACK_IN_CH, 2);
    try {
      processor.channelCount = FALLBACK_IN_CH;
      processor.channelCountMode = 'explicit';
      processor.channelInterpretation = 'discrete';
    } catch {
      // Ignore on minimal Web Audio mocks
    }
    this.fallbackProcessorNode = processor;
    this.audioBackend = 'scriptprocessor-fallback';
    const sessionRate = resolveSessionSampleRate(this.session.sampleRate, PROJECT_SAMPLE_RATE);
    const localKernel = this.ensureLocalKernelSynced(true);
    const deviceRate = ctx.sampleRate || sessionRate;
    this.fallbackPerfTracker.setProfile(profileSpec.id);
    this.fallbackPerfTracker.setSampleRate(deviceRate);

    const isIdentityRate = Math.abs(deviceRate - sessionRate) < 0.5;
    this.syncAudioRateStatus(deviceRate);
    if (isIdentityRate) {
      const zeroBuf = new Float32Array(blockLen);
      this.fallbackSilentInput = zeroBuf;
      this.fallbackIdentityInputs = [zeroBuf, zeroBuf, zeroBuf, zeroBuf, zeroBuf, zeroBuf];
      this.fallbackInResamplers = null;
      this.fallbackOutResamplerL = null;
      this.fallbackOutResamplerR = null;
      this.fallbackInQueue = null;
      this.fallbackInRingReadIdx = null;
      this.fallbackInRingCount = null;
      this.fallbackResampIn = null;
      this.fallbackOutL = null;
      this.fallbackOutR = null;
      this.fallbackLineOutL = new Float32Array(blockLen);
      this.fallbackLineOutR = new Float32Array(blockLen);
    } else {
      this.fallbackIdentityInputs = null;
      this.fallbackSilentInput = null;
      this.fallbackInResamplers = [];
      this.fallbackInQueue = [];
      this.fallbackInRingReadIdx = [];
      this.fallbackInRingCount = [];
      this.fallbackResampIn = [];
      for (let i = 0; i < FALLBACK_IN_CH; i++) {
        this.fallbackInResamplers.push(new StreamingCubicResampler(deviceRate, sessionRate));
        this.fallbackInQueue.push(new Float32Array(fallbackInRingCap));
        this.fallbackInRingReadIdx.push(0);
        this.fallbackInRingCount.push(2);
        this.fallbackResampIn.push(new Float32Array(Math.max(4096, blockLen * 2)));
      }
      this.fallbackOutResamplerL = new StreamingCubicResampler(sessionRate, deviceRate);
      this.fallbackOutResamplerR = new StreamingCubicResampler(sessionRate, deviceRate);
      this.fallbackOutL = new Float32Array(4096);
      this.fallbackOutR = new Float32Array(4096);
      this.fallbackLineOutL = new Float32Array(4096);
      this.fallbackLineOutR = new Float32Array(4096);
    }

    if (this.inputMerger) {
      this.inputMerger.connect(processor);
    }
    processor.connect(ctx.destination);

    let fallbackSamplesSinceTelemetry = 0;
    let fallbackSamplesSinceActivity = 0;
    const fallbackTelemetryIntervalSamples = Math.max(
      512,
      Math.floor(deviceRate / Math.max(10, profileSpec.telemetryRateHz))
    );
    const fallbackActivityIntervalSamples = Math.max(4096, Math.floor(deviceRate * 0.45));
    let lastFallbackEmittedLive: EngineLiveTelemetry | null = null;
    let lastFallbackTransportState = this.transport.getState();

    processor.onaudioprocess = (ev) => {
      const outL = ev.outputBuffer.getChannelData(0);
      const outR = ev.outputBuffer.getChannelData(1);
      const blockSize = outL.length;
      const inCount = ev.inputBuffer.numberOfChannels;

      const activeKernel = this.kernel ?? localKernel;
      try {
      const activeChCount = activeKernel.channelCount;
      const prevPos = this.transport.getPositionMeters();
      const perfActive =
        this.performanceInstrumentationEnabled && this.fallbackPerfTracker.isEnabled();
      const perfStartMs = perfActive ? this.fallbackPerfTracker.now() : 0;
      let processedInternalSamples = blockSize;
      if (
        isIdentityRate ||
        !this.fallbackOutResamplerL ||
        !this.fallbackOutResamplerR ||
        !this.fallbackInResamplers ||
        !this.fallbackInQueue ||
        !this.fallbackInRingReadIdx ||
        !this.fallbackInRingCount ||
        !this.fallbackResampIn ||
        !this.fallbackOutL ||
        !this.fallbackOutR
      ) {
        let silent = this.fallbackSilentInput;
        if (!silent || silent.length < blockSize) {
          silent = new Float32Array(blockSize);
          this.fallbackSilentInput = silent;
        }
        let identityInputs = this.fallbackIdentityInputs;
        if (!identityInputs || identityInputs.length < FALLBACK_IN_CH) {
          identityInputs = [silent, silent, silent, silent, silent, silent];
          this.fallbackIdentityInputs = identityInputs;
        }
        for (let ch = 0; ch < activeChCount; ch++) {
          if (ch < inCount) {
            const chData = ev.inputBuffer.getChannelData(ch);
            identityInputs[ch] = chData.length >= blockSize ? chData : silent;
          } else {
            identityInputs[ch] = silent;
          }
        }
        const alignedIdentityInputs = this.applyFallbackPerInputAlignment(
          identityInputs,
          activeChCount,
          blockSize
        );
        if (!this.fallbackLineOutL || this.fallbackLineOutL.length < blockSize) {
          this.fallbackLineOutL = new Float32Array(Math.max(blockSize, 1024));
          this.fallbackLineOutR = new Float32Array(Math.max(blockSize, 1024));
        }
        const fbLineL = this.fallbackLineOutL;
        const fbLineR = this.fallbackLineOutR!;
        activeKernel.processBlock({
          inputs: alignedIdentityInputs,
          outputs: [outL, outR],
          lineOut: [fbLineL, fbLineR],
          blockSize,
        });
        if (
          !activeKernel.isFostex250Machine() &&
          !activeKernel.isClarionSpeakerMonitorActive() &&
          !activeKernel.getFostexX15System() &&
          !activeKernel.getCutecMr402System() &&
          activeKernel.monitoring.getMode() === 'remix' &&
          activeKernel.monitoring.getTargetPhonesLevel() <= 0.005 &&
          activeKernel.monitoring.getLastPhonesGain() <= 1e-4
        ) {
          for (let i = 0; i < blockSize; i++) {
            outL[i] = fbLineL[i];
            outR[i] = fbLineR[i];
          }
        }
        if (this.realtimeMixdownRecording && blockSize > 0) {
          const cL = new Float32Array(fbLineL.subarray(0, blockSize));
          const cR = new Float32Array(fbLineR.subarray(0, blockSize));
          this.realtimeMixdownLeftChunks.push(cL);
          this.realtimeMixdownRightChunks.push(cR);
          this.realtimeMixdownSampleCount += blockSize;
          this.hasRealtimeMixdownTake = true;
          this.realtimeMixdownEndMeters = this.getAudioClockPositionMeters();
          for (let i = 0; i < blockSize; i++) {
            const sL = cL[i];
            const sR = cR[i];
            const aL = Math.abs(sL);
            const aR = Math.abs(sR);
            if (aL > this.realtimeMixdownPeakLinear) this.realtimeMixdownPeakLinear = aL;
            if (aR > this.realtimeMixdownPeakLinear) this.realtimeMixdownPeakLinear = aR;
            if (aL >= 0.9999 || aR >= 0.9999) this.realtimeMixdownHasClipping = true;
            this.realtimeMixdownSumSq += sL * sL + sR * sR;
          }
        }
      } else {
        const neededInternal = this.fallbackOutResamplerL.computeRequiredInputAdvance(blockSize);
        void this.fallbackOutResamplerR.computeRequiredInputAdvance(blockSize);
        if (this.fallbackOutL.length < neededInternal) {
          const grownCap = Math.max(neededInternal * 2, this.fallbackOutL.length * 2);
          this.fallbackOutL = new Float32Array(grownCap);
          this.fallbackOutR = new Float32Array(grownCap);
          this.fallbackLineOutL = new Float32Array(grownCap);
          this.fallbackLineOutR = new Float32Array(grownCap);
          for (let i = 0; i < FALLBACK_IN_CH; i++) {
            this.fallbackResampIn[i] = new Float32Array(grownCap);
          }
        }

        let alignedSrcInputs: Float32Array[] | null = null;
        if (this.fallbackHasPerInputAlign) {
          let silent = this.fallbackSilentInput;
          if (!silent || silent.length < blockSize) {
            silent = new Float32Array(blockSize);
            this.fallbackSilentInput = silent;
          }
          let rawArr = this.fallbackIdentityInputs;
          if (!rawArr || rawArr.length < FALLBACK_IN_CH) {
            rawArr = [silent, silent, silent, silent, silent, silent];
            this.fallbackIdentityInputs = rawArr;
          }
          for (let ch = 0; ch < activeChCount; ch++) {
            if (ch < inCount) {
              const chData = ev.inputBuffer.getChannelData(ch);
              rawArr[ch] = chData.length >= blockSize ? chData : silent;
            } else {
              rawArr[ch] = silent;
            }
          }
          alignedSrcInputs = this.applyFallbackPerInputAlignment(rawArr, activeChCount, blockSize);
        }

        for (let ch = 0; ch < activeChCount; ch++) {
          let q = this.fallbackInQueue[ch];
          let ringCap = q.length;
          let readIdx = this.fallbackInRingReadIdx[ch];
          let qCount = this.fallbackInRingCount[ch];
          if (qCount + blockSize > ringCap) {
            let nextCap = ringCap;
            while (nextCap < qCount + blockSize) {
              nextCap *= 2;
            }
            const grown = new Float32Array(nextCap);
            if (qCount > 0) {
              const copyFirst = Math.min(qCount, ringCap - readIdx);
              grown.set(q.subarray(readIdx, readIdx + copyFirst), 0);
              if (copyFirst < qCount) {
                grown.set(q.subarray(0, qCount - copyFirst), copyFirst);
              }
            }
            q = grown;
            this.fallbackInQueue[ch] = grown;
            readIdx = 0;
            this.fallbackInRingReadIdx[ch] = 0;
            ringCap = nextCap;
          }
          const ringMask = ringCap - 1;
          const srcCh = alignedSrcInputs
            ? alignedSrcInputs[ch]
            : ch < inCount
            ? ev.inputBuffer.getChannelData(ch)
            : null;

          const writeIdx = (readIdx + qCount) & ringMask;
          const firstLen = Math.min(blockSize, ringCap - writeIdx);
          if (srcCh && srcCh.length >= blockSize) {
            q.set(srcCh.subarray(0, firstLen), writeIdx);
            if (firstLen < blockSize) {
              q.set(srcCh.subarray(firstLen, blockSize), 0);
            }
          } else {
            const avail = srcCh ? Math.min(blockSize, srcCh.length) : 0;
            if (avail > 0 && srcCh) {
              const copyFirst = Math.min(avail, firstLen);
              q.set(srcCh.subarray(0, copyFirst), writeIdx);
              if (copyFirst < avail) {
                q.set(srcCh.subarray(copyFirst, avail), 0);
              }
            }
            if (avail < blockSize) {
              const zeroStart = (writeIdx + avail) & ringMask;
              const zeroCount = blockSize - avail;
              const zeroFirst = Math.min(zeroCount, ringCap - zeroStart);
              q.fill(0, zeroStart, zeroStart + zeroFirst);
              if (zeroFirst < zeroCount) {
                q.fill(0, 0, zeroCount - zeroFirst);
              }
            }
          }
          qCount += blockSize;

          const reqIn = this.fallbackInResamplers[ch].computeRequiredInputAdvance(neededInternal);
          const pullCount = Math.min(reqIn, qCount);
          this.fallbackInResamplers[ch].processBlock(
            q,
            pullCount,
            this.fallbackResampIn[ch],
            neededInternal,
            readIdx,
            ringMask
          );
          readIdx = (readIdx + pullCount) & ringMask;
          this.fallbackInRingReadIdx[ch] = readIdx;
          this.fallbackInRingCount[ch] = qCount - pullCount;
        }
        this.fallbackInputSrcConversions += activeChCount;
        if (neededInternal > 0) {
          processedInternalSamples = neededInternal;
          if (!this.fallbackLineOutL || this.fallbackLineOutL.length < neededInternal) {
            this.fallbackLineOutL = new Float32Array(Math.max(neededInternal, 4096));
            this.fallbackLineOutR = new Float32Array(Math.max(neededInternal, 4096));
          }
          const fbLineL = this.fallbackLineOutL;
          const fbLineR = this.fallbackLineOutR!;
          activeKernel.processBlock({
            inputs: this.fallbackResampIn,
            outputs: [this.fallbackOutL, this.fallbackOutR],
            lineOut: [fbLineL, fbLineR],
            blockSize: neededInternal,
          });
          if (
            !activeKernel.isFostex250Machine() &&
            !activeKernel.isClarionSpeakerMonitorActive() &&
            !activeKernel.getFostexX15System() &&
            !activeKernel.getCutecMr402System() &&
            activeKernel.monitoring.getMode() === 'remix' &&
            activeKernel.monitoring.getTargetPhonesLevel() <= 0.005 &&
            activeKernel.monitoring.getLastPhonesGain() <= 1e-4
          ) {
            for (let i = 0; i < neededInternal; i++) {
              this.fallbackOutL[i] = fbLineL[i];
              this.fallbackOutR[i] = fbLineR[i];
            }
          }
          if (this.realtimeMixdownRecording) {
            const cL = new Float32Array(fbLineL.subarray(0, neededInternal));
            const cR = new Float32Array(fbLineR.subarray(0, neededInternal));
            this.realtimeMixdownLeftChunks.push(cL);
            this.realtimeMixdownRightChunks.push(cR);
            this.realtimeMixdownSampleCount += neededInternal;
            this.hasRealtimeMixdownTake = true;
            this.realtimeMixdownEndMeters = this.getAudioClockPositionMeters();
            for (let i = 0; i < neededInternal; i++) {
              const sL = cL[i];
              const sR = cR[i];
              const aL = Math.abs(sL);
              const aR = Math.abs(sR);
              if (aL > this.realtimeMixdownPeakLinear) this.realtimeMixdownPeakLinear = aL;
              if (aR > this.realtimeMixdownPeakLinear) this.realtimeMixdownPeakLinear = aR;
              if (aL >= 0.9999 || aR >= 0.9999) this.realtimeMixdownHasClipping = true;
              this.realtimeMixdownSumSq += sL * sL + sR * sR;
            }
          }
        } else {
          processedInternalSamples = 0;
        }
        this.fallbackOutResamplerL.processBlock(this.fallbackOutL, neededInternal, outL, blockSize);
        this.fallbackOutResamplerR.processBlock(this.fallbackOutR, neededInternal, outR, blockSize);
        this.fallbackOutputSrcConversions += 2;
      }

      if (perfActive) {
        const elapsedMs = this.fallbackPerfTracker.now() - perfStartMs;
        this.fallbackPerfTracker.recordBlock(
          elapsedMs,
          blockSize,
          activeKernel.routingEngine.getVectorizedLinearChainCount(),
          activeKernel.routingEngine.getIdleGatedChainCount(),
          activeKernel.routingEngine.getActiveChainCount()
        );
        this.fallbackPerfTracker.fillSnapshot(this.perfStatsSlot);
        this.hasPerfStats = true;
      }

      const nextSnap = this.syncTransportSlot();
      this.session.transport = nextSnap;
      this.cassette.currentPositionMeters = nextSnap.positionMeters;
      this.lastTelemetryAudioCtxTimeSec = this.ctx?.currentTime ?? null;
      this.lastTelemetryPosMeters = nextSnap.positionMeters;
      this.lastTelemetryVelocityMps = nextSnap.linearVelocityMetersPerSec;
      this.lastTelemetryTransportState = nextSnap.state;

      const deltaMeters = Math.abs(nextSnap.positionMeters - prevPos);
      if (
        nextSnap.state === 'FAST_FORWARD' ||
        nextSnap.state === 'REWIND' ||
        nextSnap.state === 'ZERO_RETURN' ||
        nextSnap.state === 'SEARCH_MEMORY'
      ) {
        this.lastShuttleMeters += deltaMeters;
        if (this.lastShuttleMeters > 1.0) {
          applyTransportStress(this.cassette, this.lastShuttleMeters, false);
          this.transport.setMediumWowFlutterPercent(
            computeCassetteAdditionalWowFlutterPercent(this.cassette)
          );
          this.lastShuttleMeters = 0;
        }
      }

      const anyFostexPlayPunch = Boolean(
        this.hardwareConfig.controls.hasTrackRecStateMachine &&
          nextSnap.state === 'PLAY' &&
          this.session.trackRecStates?.some((s) => s === 'record')
      );
      const anyClarionPlayPunch = this.isClarionPlayPunchActive(nextSnap.state);
      const anyCutecPlayPunch = this.isCutecPlayPunchActive(nextSnap.state);
      const anyYamahaLivePunch =
        this.hardwareConfig.identity.machineId === 'yamaha-mt44' &&
        (nextSnap.state === 'PLAY' || nextSnap.state === 'RECORD') &&
        this.activeYamahaLiveTrackStartMeters.some((m) => m !== null);
      const isEngagingOrRecording =
        nextSnap.state === 'RECORD' ||
        nextSnap.state === 'STARTING' ||
        nextSnap.state === 'SETTLING' ||
        anyFostexPlayPunch ||
        anyClarionPlayPunch ||
        anyCutecPlayPunch ||
        anyYamahaLivePunch;
      if (
        (this.activeRecordStartMeters !== null ||
          this.activeFostexLiveTrackStartMeters.some((m) => m !== null) ||
          this.activeYamahaLiveTrackStartMeters.some((m) => m !== null)) &&
        !isEngagingOrRecording
      ) {
        this.finalizeActiveRecordingRegion(nextSnap.positionMeters);
        fallbackSamplesSinceActivity = 0;
        this.onUpdate?.();
      } else if (
        (nextSnap.state === 'RECORD' && this.activeRecordStartMeters !== null) ||
        anyFostexPlayPunch ||
        anyClarionPlayPunch ||
        anyCutecPlayPunch ||
        anyYamahaLivePunch
      ) {
        fallbackSamplesSinceActivity += blockSize;
        if (fallbackSamplesSinceActivity >= fallbackActivityIntervalSamples) {
          fallbackSamplesSinceActivity = 0;
          this.recomputeTrackSignalActivity();
          this.onUpdate?.();
        }
      }

      fallbackSamplesSinceTelemetry += blockSize;
      const stateChanged = nextSnap.state !== lastFallbackTransportState;
      if (stateChanged || fallbackSamplesSinceTelemetry >= fallbackTelemetryIntervalSamples) {
        fallbackSamplesSinceTelemetry = 0;
        lastFallbackTransportState = nextSnap.state;
        if (this.liveTelemetryListeners.size > 0) {
          const live = this.collectFallbackLiveTelemetryOnAudioThread();
          if (stateChanged || live !== lastFallbackEmittedLive) {
            lastFallbackEmittedLive = live;
            for (const cb of this.liveTelemetryListeners) {
              cb(live);
            }
          }
        }
      }
      } catch (err) {
        outL.fill(0, 0, blockSize);
        outR.fill(0, 0, blockSize);
        activeKernel.resetAllDspStates();
        if (this.fallbackInResamplers) {
          for (let i = 0; i < this.fallbackInResamplers.length; i++) {
            this.fallbackInResamplers[i].reset();
          }
        }
        this.fallbackOutResamplerL?.reset();
        this.fallbackOutResamplerR?.reset();
        this.fallbackInRingReadIdx?.fill(0);
        this.fallbackInRingCount?.fill(0);
        const message =
          err instanceof Error ? err.message : 'Fallo interno en procesador ScriptProcessor DSP.';
        this.workletErrorCount += 1;
        this.workletError = message;
        if (this.realtimeMixdownRecording) {
          this.realtimeMixdownLastError = message;
          this.realtimeMixdownRecording = false;
        }
        this.notifyAllListeners();
      }
    };
    this.recomputeAndPushLatencyCompensation();
  }

  private getMediaDevicesApi(): MediaDevicesLike | undefined {
    if (this.options.mediaDevices) return this.options.mediaDevices;
    if (typeof navigator !== 'undefined' && navigator.mediaDevices) {
      return navigator.mediaDevices as unknown as MediaDevicesLike;
    }
    return undefined;
  }

  private async refreshMicPermissionState(): Promise<'granted' | 'prompt' | 'denied' | 'unknown'> {
    try {
      if (typeof navigator !== 'undefined' && navigator.permissions?.query) {
        const status = await navigator.permissions.query({
          name: 'microphone' as PermissionName,
        });
        if (status?.state === 'granted' || status?.state === 'prompt' || status?.state === 'denied') {
          this.micPermissionState = status.state;
          return status.state;
        }
      }
    } catch {
      // Headless / Firefox / mocks may not support querying 'microphone'
    }
    return this.micPermissionState;
  }

  private handleMediaStreamInterrupted(deviceId: string): void {
    const entry = this.deviceStreams.get(deviceId);
    if (!entry) return;
    entry.streamInterrupted = true;
    this.interruptedDeviceIds.add(deviceId);
    for (let i = 0; i < this.signalObservedPerChannel.length; i++) {
      const resolved = this.resolveSlotStreamAndRoute(i);
      if (!resolved.isSynth && resolved.streamEntry?.deviceId === deviceId) {
        this.signalObservedPerChannel[i] = false;
        this.lastSignalPeakPerChannel[i] = 0;
      }
    }
    this.onUpdate?.();
  }

  private handleMediaStreamResumed(deviceId: string): void {
    const entry = this.deviceStreams.get(deviceId);
    if (!entry) return;
    entry.streamInterrupted = false;
    this.interruptedDeviceIds.delete(deviceId);
    const track = entry.stream.getAudioTracks?.()?.[0];
    const nextSettings = track?.getSettings?.();
    if (nextSettings && typeof nextSettings === 'object') {
      entry.trackSettings = { ...nextSettings } as Record<string, unknown>;
    }
    if (this.ctx) {
      const ctxRate = this.ctx.sampleRate || this.session.sampleRate;
      const trackRate =
        typeof nextSettings?.sampleRate === 'number' && Number.isFinite(nextSettings.sampleRate)
          ? nextSettings.sampleRate
          : undefined;
      if (Math.abs(ctxRate - this.deviceSampleRate) >= 0.5) {
        void this.handleObservedAudioContextRateChange(this.ctx);
      } else if (trackRate && Math.abs(trackRate - this.deviceSampleRate) >= 0.5) {
        this.syncAudioRateStatus(ctxRate);
      }
    }
    this.recomputeAndPushLatencyCompensation(true);
    this.onUpdate?.();
  }

  private handleUnexpectedDeviceDisconnect(deviceId: string, labelHint?: string): void {
    const entry = this.deviceStreams.get(deviceId);
    if (!entry) return;
    const label =
      labelHint ||
      this.enumeratedAudioDevices.find((d) => d.deviceId === deviceId)?.label ||
      `Interfaz (${deviceId})`;
    const wasActivelyRecordingDevice = this.isDeviceStreamActivelyUsed(deviceId, {
      includeMonitoring: false,
    });
    this.interruptedDeviceIds.delete(deviceId);
    this.disconnectDeviceStreamEntry(deviceId, entry);

    if (wasActivelyRecordingDevice) {
      const exactDisconnectMeters = this.getAudioClockPositionMeters();
      if (this.workletNode && this.audioBackend === 'audioworklet') {
        this.postWorkletMessage({ type: 'requestTapeSync', full: false });
      }
      this.finalizeActiveRecordingRegion(exactDisconnectMeters);
      if (this.transport.getSnapshot().state === 'RECORD') {
        this.transport.punchOutToPlay();
        const nextSnap = this.transport.getSnapshot();
        const preservedPos = Math.max(nextSnap.positionMeters, exactDisconnectMeters);
        this.session.transport = { ...nextSnap, positionMeters: preservedPos };
        this.reAnchorAudioClockForVelocityChange(this.session.transport);
        this.postWorkletMessage({ type: 'punchOutToPlay' });
      }
    }

    this.applyAvailablePhysicalInputsCount(this.recomputeAvailablePhysicalInputs());
    this.rebuildInputRoutingMatrix();
    this.recomputeAndPushLatencyCompensation(true);
    this.lastAudioErrorCategory = 'device-disconnected';
    this.audioInputError = `Dispositivo de audio desconectado (${label}). Reconectá la interfaz USB y volvé a pulsar "Conectar / Detectar Placa".`;
    this.notifyAllListeners();
  }

  public subscribeAudioDeviceCatalog(cb: () => void): () => void {
    this.audioDeviceCatalogListeners.add(cb);
    return () => {
      this.audioDeviceCatalogListeners.delete(cb);
    };
  }

  private notifyAudioDeviceCatalogListeners(): void {
    if (this.audioDeviceCatalogListeners.size === 0) return;
    for (const cb of this.audioDeviceCatalogListeners) {
      try {
        cb();
      } catch {
        // ignore listener errors
      }
    }
  }

  public async ensureAudioInputDevices(): Promise<AudioInputDeviceInfo[]> {
    if (this.disposed) {
      return this.listAudioInputDevices();
    }
    if (this.hasCompletedEnumeration && !this.audioDeviceCatalogDirty) {
      if (this.hasEnumeratedDeviceLabels) {
        return this.listAudioInputDevices();
      }
      if (typeof navigator !== 'undefined' && typeof navigator.permissions?.query === 'function') {
        const prevPerm = this.lastEnumeratedMicPermissionState;
        const nextPerm = await this.refreshMicPermissionState();
        if (this.disposed) {
          return this.listAudioInputDevices();
        }
        if (!this.audioDeviceCatalogDirty && !(nextPerm === 'granted' && prevPerm !== 'granted')) {
          return this.listAudioInputDevices();
        }
      } else {
        return this.listAudioInputDevices();
      }
    }
    if (
      this.inFlightDeviceEnumeration &&
      this.inFlightDeviceEnumeration.epoch === this.audioDeviceCatalogEpoch
    ) {
      return this.inFlightDeviceEnumeration.promise;
    }
    return this.executeDeviceEnumeration();
  }

  public async refreshAudioInputDevices(): Promise<AudioInputDeviceInfo[]> {
    if (this.disposed) {
      return this.listAudioInputDevices();
    }
    return this.executeDeviceEnumeration();
  }

  private executeDeviceEnumeration(): Promise<AudioInputDeviceInfo[]> {
    const reqEpoch = this.audioDeviceCatalogEpoch;
    const reqSeq = ++this.deviceEnumerationSeq;
    const md = this.getMediaDevicesApi();
    const enumerateDevicesFn = md?.enumerateDevices?.bind(md);
    if (!enumerateDevicesFn) {
      return Promise.resolve(this.listAudioInputDevices());
    }

    const run = (async (): Promise<AudioInputDeviceInfo[]> => {
      try {
        let permState = this.micPermissionState;
        if (typeof navigator !== 'undefined' && typeof navigator.permissions?.query === 'function') {
          permState = await this.refreshMicPermissionState();
        }
        if (this.disposed) {
          return this.listAudioInputDevices();
        }
        if (reqSeq !== this.deviceEnumerationSeq || reqEpoch !== this.audioDeviceCatalogEpoch) {
          if (this.inFlightDeviceEnumeration && this.inFlightDeviceEnumeration.seq > reqSeq) {
            return this.inFlightDeviceEnumeration.promise;
          }
          return this.listAudioInputDevices();
        }

        const all = await enumerateDevicesFn();
        if (this.disposed) {
          return this.listAudioInputDevices();
        }
        if (reqSeq !== this.deviceEnumerationSeq || reqEpoch !== this.audioDeviceCatalogEpoch) {
          if (this.inFlightDeviceEnumeration && this.inFlightDeviceEnumeration.seq > reqSeq) {
            return this.inFlightDeviceEnumeration.promise;
          }
          return this.listAudioInputDevices();
        }

        const audioInputs = all.filter((d) => d.kind === 'audioinput');
        const audioOutputs = all.filter((d) => d.kind === 'audiooutput');
        this.hasCompletedEnumeration = true;
        this.audioDeviceCatalogDirty = false;
        this.lastEnumeratedMicPermissionState = permState;
        this.hasEnumeratedZeroInputs = audioInputs.length === 0;
        this.enumeratedAudioDevices = audioInputs.map((d) => ({
          deviceId: d.deviceId,
          rawLabel: d.label ?? '',
          label: sanitizeAudioDeviceLabel(d.label ?? ''),
          ...(typeof d.groupId === 'string' && d.groupId.length > 0 ? { groupId: d.groupId } : {}),
        }));
        this.enumeratedOutputDevices = audioOutputs.map((d) => ({
          deviceId: d.deviceId,
          label: sanitizeAudioDeviceLabel(d.label ?? '') || `Salida (${d.deviceId.slice(0, 8)})`,
        }));
        const nextOutSignature = this.enumeratedOutputDevices
          .map((d) => `${d.deviceId}:${d.label}`)
          .join('|');
        let outputChanged =
          this.lastEnumeratedOutputSignature !== null &&
          this.lastEnumeratedOutputSignature !== nextOutSignature;
        this.lastEnumeratedOutputSignature = nextOutSignature;
        if (
          this.selectedOutputDeviceId &&
          this.selectedOutputDeviceId !== 'default' &&
          audioOutputs.length > 0 &&
          !audioOutputs.some((d) => d.deviceId === this.selectedOutputDeviceId)
        ) {
          this.selectedOutputDeviceId = 'default';
          outputChanged = true;
        }
        this.hasEnumeratedDeviceLabels = this.enumeratedAudioDevices.some((d) => d.label.length > 0);

        // Detect active USB interfaces that ended or disappeared on devicechange
        for (const [devId, entry] of Array.from(this.deviceStreams.entries())) {
          const tracks = entry.stream.getAudioTracks?.() ?? [];
          const endedTrack = tracks.length > 0 && tracks.every((t) => t.readyState === 'ended');
          const vanishedFromList =
            entry.listedAtConnect &&
            devId !== 'default' &&
            !audioInputs.some((d) => d.deviceId === devId);
          if (endedTrack || vanishedFromList || this.hasEnumeratedZeroInputs) {
            this.handleUnexpectedDeviceDisconnect(devId);
          } else if (typeof tracks[0]?.getSettings === 'function') {
            const liveSettings = tracks[0].getSettings();
            if (liveSettings && typeof liveSettings === 'object') {
              entry.trackSettings = { ...liveSettings } as Record<string, unknown>;
            }
          }
        }

        if (this.ctx && Math.abs((this.ctx.sampleRate || this.deviceSampleRate) - this.deviceSampleRate) >= 0.5) {
          void this.handleObservedAudioContextRateChange(this.ctx);
        } else if (outputChanged) {
          this.recomputeAndPushLatencyCompensation(true);
        }

        this.reconcileImplicitDefaultChannelsWithHardware();
        this.onUpdate?.();
        this.notifyAudioDeviceCatalogListeners();
      } catch {
        // Ignore enumeration rejection in headless/sandbox environments
      } finally {
        if (this.inFlightDeviceEnumeration?.seq === reqSeq) {
          this.inFlightDeviceEnumeration = null;
        }
      }
      return this.listAudioInputDevices();
    })();

    this.inFlightDeviceEnumeration = { seq: reqSeq, epoch: reqEpoch, promise: run };
    return run;
  }

  public setDeviceInputCustomLabel(
    deviceSignature: string,
    inputChannel: number,
    customLabel: string
  ): void {
    const sig = deviceSignature.trim();
    if (!sig) return;
    const ch = Math.max(1, Math.min(MAX_PHYSICAL_AUDIO_CHANNELS, Math.floor(inputChannel)));
    const trimmed = customLabel.trim().slice(0, 64);
    const nextMap: CustomInputLabelsMap = { ...this.customInputLabels };
    const currentForDevice = { ...(nextMap[sig] ?? {}) };
    if (trimmed.length > 0) {
      currentForDevice[ch] = trimmed;
      nextMap[sig] = currentForDevice;
    } else {
      delete currentForDevice[ch];
      if (Object.keys(currentForDevice).length > 0) {
        nextMap[sig] = currentForDevice;
      } else {
        delete nextMap[sig];
      }
    }
    this.customInputLabels = nextMap;
    persistCustomInputLabels(nextMap);
    this.onUpdate?.();
  }

  public resetDeviceInputCustomLabels(deviceSignature?: string): void {
    if (!deviceSignature) {
      this.customInputLabels = {};
    } else {
      const nextMap: CustomInputLabelsMap = { ...this.customInputLabels };
      delete nextMap[deviceSignature.trim()];
      this.customInputLabels = nextMap;
    }
    persistCustomInputLabels(this.customInputLabels);
    this.onUpdate?.();
  }

  private findSiblingHardwareDeviceForDefault(
    settingsDeviceId?: string,
    settingsGroupId?: string,
    trackLabel?: string
  ): { deviceId: string; rawLabel: string; label: string; groupId?: string } | undefined {
    const hardwareCandidates = this.enumeratedAudioDevices.filter(
      (d) => d.deviceId !== 'default' && d.deviceId !== 'communications'
    );
    if (hardwareCandidates.length === 0) return undefined;

    if (
      typeof settingsDeviceId === 'string' &&
      settingsDeviceId.trim().length > 0 &&
      settingsDeviceId !== 'default' &&
      settingsDeviceId !== 'communications'
    ) {
      const exactMatch = hardwareCandidates.find((d) => d.deviceId === settingsDeviceId);
      if (exactMatch) return exactMatch;
    }

    const defaultEntry = this.enumeratedAudioDevices.find((d) => d.deviceId === 'default');
    const defaultRaw = defaultEntry?.rawLabel || defaultEntry?.label || trackLabel || '';
    const defaultSanitized = sanitizeAudioDeviceLabel(defaultRaw);
    const defaultGroupId =
      (typeof settingsGroupId === 'string' && settingsGroupId.length > 0
        ? settingsGroupId
        : undefined) ?? defaultEntry?.groupId;

    const defaultProfile = defaultRaw
      ? matchAudioInterfaceProfile({
          deviceId: 'default',
          rawLabel: defaultRaw,
          sanitizedLabel: defaultSanitized,
          cleanDeviceName: defaultSanitized,
          groupId: defaultGroupId,
          channelCount: 1,
          isDefaultAlias: true,
        }).profile
      : null;

    if (defaultProfile) {
      const profileMatch = hardwareCandidates.find((d) => {
        const candMatch = matchAudioInterfaceProfile({
          deviceId: d.deviceId,
          rawLabel: d.rawLabel,
          sanitizedLabel: d.label,
          cleanDeviceName: d.label,
          groupId: d.groupId,
          channelCount: this.lastKnownChannelCounts.get(d.deviceId) ?? 2,
          isDefaultAlias: false,
        }).profile;
        return candMatch?.id === defaultProfile.id;
      });
      if (profileMatch) return profileMatch;
    }

    if (defaultGroupId) {
      const sameGroup = hardwareCandidates.filter((d) => d.groupId === defaultGroupId);
      if (sameGroup.length === 1) return sameGroup[0];
      if (sameGroup.length > 1) {
        const stereoSameGroup = sameGroup.find(
          (d) =>
            (this.deviceStreams.get(d.deviceId)?.channelCount ??
              this.lastKnownChannelCounts.get(d.deviceId) ??
              0) >= 2
        );
        if (stereoSameGroup) return stereoSameGroup;
        return sameGroup[0];
      }
    }

    const strippedDefault = defaultSanitized
      .replace(/^(predeterminad[ao]|default)\s*[-–:]\s*/i, '')
      .trim()
      .toLowerCase();
    if (strippedDefault.length > 0) {
      const substringMatch = hardwareCandidates.find((d) =>
        sanitizeAudioDeviceLabel(d.rawLabel || d.label)
          .toLowerCase()
          .includes(strippedDefault)
      );
      if (substringMatch) return substringMatch;
    }

    const defaultTokens = extractComparableDeviceTokens(defaultRaw);
    if (defaultTokens.length > 0) {
      let bestCandidate: (typeof hardwareCandidates)[number] | undefined;
      let bestScore = 0;
      for (const cand of hardwareCandidates) {
        const candTokens = new Set(extractComparableDeviceTokens(cand.rawLabel || cand.label));
        if (candTokens.size === 0) continue;
        let overlap = 0;
        for (const tok of defaultTokens) {
          if (candTokens.has(tok)) overlap += 1;
        }
        const minLen = Math.min(defaultTokens.length, candTokens.size);
        if (overlap >= Math.max(2, minLen) && overlap > bestScore) {
          bestScore = overlap;
          bestCandidate = cand;
        }
      }
      if (bestCandidate) return bestCandidate;
    }

    return undefined;
  }

  private syncChannelAudioInputToMachineExtension(
    channelIndex: number,
    normalizedDevice: string,
    clampedInput: number
  ): void {
    const activeMachine = this.hardwareConfig.identity.machineId;
    if (activeMachine === 'fostex-x15' && channelIndex < 2) {
      const ext = this.getFostexX15Extension();
      const channels = ext.channels.map((ch, i) =>
        i === channelIndex
          ? { ...ch, audioInputDeviceId: normalizedDevice, audioInputChannel: clampedInput }
          : ch
      ) as FostexX15SystemSessionExtension['channels'];
      const syncedExt = normalizeFostexX15SystemSessionExtension({ ...ext, channels });
      this.session.machineExtensions = {
        ...(this.session.machineExtensions ?? {}),
        'fostex-x15': syncedExt,
      };
      this.kernel?.applyFostexX15Extension(syncedExt);
      this.postWorkletMessage({ type: 'fostexX15Extension', extension: syncedExt });
    } else if (activeMachine === 'cutec-mr402' && channelIndex < 4) {
      const ext = this.getCutecMr402Extension();
      const channels = ext.channels.map((ch, i) =>
        i === channelIndex
          ? { ...ch, audioInputDeviceId: normalizedDevice, audioInputChannel: clampedInput }
          : ch
      ) as CutecMr402SystemSessionExtension['channels'];
      const normalized = normalizeCutecMr402SystemSessionExtension({ ...ext, channels });
      const syncedExt: CutecMr402SystemSessionExtension = {
        ...normalized,
        remotePunchActive: ext.remotePunchActive,
      };
      this.session.machineExtensions = {
        ...(this.session.machineExtensions ?? {}),
        'cutec-mr402': syncedExt,
      };
      this.kernel?.applyCutecMr402Extension(syncedExt);
      this.postWorkletMessage({ type: 'cutecMr402Extension', extension: syncedExt });
    } else if (activeMachine === 'yamaha-mt44' && channelIndex < 4) {
      const ext = this.getYamahaMt44Extension();
      const rawMm30 = (ext.mm30 as Mm30SessionState | undefined) ?? createDefaultMm30SessionState();
      const mmChannels = rawMm30.channels.map((ch, i) =>
        i === channelIndex
          ? { ...ch, audioInputDeviceId: normalizedDevice, audioInputChannel: clampedInput }
          : ch
      ) as Mm30SessionState['channels'];
      const syncedExt = normalizeYamahaMt44SystemSessionExtension({
        ...ext,
        mm30: { ...rawMm30, channels: mmChannels } as unknown as Record<string, unknown>,
      });
      this.session.machineExtensions = {
        ...(this.session.machineExtensions ?? {}),
        'yamaha-mt44': syncedExt,
      };
      this.kernel?.applyYamahaMt44Extension(syncedExt);
      this.postWorkletMessage({ type: 'yamahaMt44Extension', extension: syncedExt });
    }
  }

  private isIdentifiedAudioBoxGoDevice(deviceId: string): boolean {
    if (!deviceId || deviceId === 'test-synth') return false;
    const enumDev = this.enumeratedAudioDevices.find((d) => d.deviceId === deviceId);
    const stream = this.deviceStreams.get(deviceId);
    const rawLabel = enumDev?.rawLabel || enumDev?.label || stream?.trackLabel || '';
    if (!rawLabel) return false;
    const matched = matchAudioInterfaceProfile({
      deviceId,
      rawLabel,
      sanitizedLabel: sanitizeAudioDeviceLabel(rawLabel),
      cleanDeviceName: sanitizeAudioDeviceLabel(rawLabel),
      groupId: enumDev?.groupId,
      channelCount: stream?.channelCount ?? 2,
      isDefaultAlias: deviceId === 'default' || deviceId === 'communications',
    });
    return matched.profile?.id === 'presonus-audiobox-go';
  }

  private findEnumeratedAudioBoxGoDevice():
    | { deviceId: string; rawLabel: string; label: string; groupId?: string }
    | undefined {
    return this.enumeratedAudioDevices.find(
      (d) =>
        d.deviceId !== 'default' &&
        d.deviceId !== 'communications' &&
        this.isIdentifiedAudioBoxGoDevice(d.deviceId)
    );
  }

  private resolveDefaultHardwareAliasTarget(
    settingsDeviceId?: string,
    settingsGroupId?: string,
    trackLabel?: string
  ): { deviceId: string; rawLabel: string; label: string; groupId?: string } | undefined {
    const sibling = this.findSiblingHardwareDeviceForDefault(
      settingsDeviceId,
      settingsGroupId,
      trackLabel
    );
    if (sibling) return sibling;

    const defaultEntry = this.enumeratedAudioDevices.find((d) => d.deviceId === 'default');
    const raw = (defaultEntry?.rawLabel || defaultEntry?.label || trackLabel || '').trim();
    const cleaned = sanitizeAudioDeviceLabel(raw)
      .replace(/^(predeterminad[ao]|default|communications)\s*[-–:]?\s*/i, '')
      .trim();
    // Only auto-map unnamed/generic OS 'default' aliases to AudioBox GO; never hijack a distinct named default (e.g. Realtek)
    if (cleaned.length === 0) {
      return this.findEnumeratedAudioBoxGoDevice();
    }
    return undefined;
  }

  private migrateDefaultAssignedChannelsToDevice(
    targetDeviceId: string,
    targetChannelCount?: number,
    forceAllDefault = false
  ): void {
    const chLimit =
      typeof targetChannelCount === 'number' && Number.isFinite(targetChannelCount) && targetChannelCount >= 1
        ? Math.max(1, Math.min(MAX_PHYSICAL_AUDIO_CHANNELS, Math.floor(targetChannelCount)))
        : null;
    for (let chIdx = 0; chIdx < this.session.mixer.channels.length; chIdx++) {
      const ch = this.session.mixer.channels[chIdx];
      if ((ch.audioInputDeviceId ?? 'default') !== 'default') continue;
      if (!forceAllDefault && this.explicitlyBoundDefaultChannels.has(chIdx)) continue;

      const rawInput = Math.max(
        1,
        Math.min(MAX_PHYSICAL_AUDIO_CHANNELS, Math.floor(ch.audioInputChannel ?? chIdx + 1))
      );
      const clampedInput =
        chLimit && rawInput > chLimit ? ((rawInput - 1) % chLimit) + 1 : rawInput;
      const updated: ChannelMixerState = {
        ...ch,
        audioInputDeviceId: targetDeviceId,
        audioInputChannel: clampedInput,
      };
      this.explicitlyBoundDefaultChannels.delete(chIdx);
      this.session.mixer.channels[chIdx] = updated;
      this.kernel?.setChannelState(chIdx, updated);
      this.postWorkletMessage({
        type: 'channel',
        index: chIdx,
        params: { ...updated },
      });
      this.syncChannelAudioInputToMachineExtension(chIdx, targetDeviceId, clampedInput);
    }
  }

  private reconcileImplicitDefaultChannelsWithHardware(): void {
    const canonical = this.listAudioInputDevices();
    const defaultHardwareAlias = canonical.find(
      (d) =>
        !d.isVirtual &&
        d.deviceId !== 'default' &&
        Boolean(d.aliasedDeviceIds?.includes('default'))
    );
    const connectedDefaultEntry = this.deviceStreams.get('default');

    let routingChanged = false;
    for (let chIdx = 0; chIdx < this.session.mixer.channels.length; chIdx++) {
      if (this.isSlotActivelyRecording(chIdx)) continue;
      const ch = this.session.mixer.channels[chIdx];
      const curDevId = (ch.audioInputDeviceId ?? 'default').trim() || 'default';
      const curChNum = Math.max(
        1,
        Math.min(MAX_PHYSICAL_AUDIO_CHANNELS, Math.floor(ch.audioInputChannel ?? chIdx + 1))
      );

      let targetDevId = curDevId;
      let targetChNum = curChNum;

      if (curDevId === 'default' && !this.explicitlyBoundDefaultChannels.has(chIdx)) {
        if (defaultHardwareAlias) {
          targetDevId = defaultHardwareAlias.deviceId;
          const maxCh = Math.max(1, defaultHardwareAlias.channelCount || 2);
          targetChNum = curChNum > maxCh ? ((curChNum - 1) % maxCh) + 1 : curChNum;
        } else if (connectedDefaultEntry) {
          const maxCh = Math.max(1, connectedDefaultEntry.channelCount || 2);
          if (curChNum > maxCh) {
            targetChNum = ((curChNum - 1) % maxCh) + 1;
          }
        }
      } else if (curDevId !== 'default' && curDevId !== 'test-synth') {
        const matchedCanonical = canonical.find(
          (d) => !d.isVirtual && d.deviceId !== curDevId && d.aliasedDeviceIds?.includes(curDevId)
        );
        if (matchedCanonical) {
          targetDevId = matchedCanonical.deviceId;
          const maxCh = Math.max(1, matchedCanonical.channelCount || 2);
          targetChNum = curChNum > maxCh ? ((curChNum - 1) % maxCh) + 1 : curChNum;
        }
      }

      if (targetDevId !== curDevId || targetChNum !== curChNum) {
        routingChanged = true;
        const updated: ChannelMixerState = {
          ...ch,
          audioInputDeviceId: targetDevId,
          audioInputChannel: targetChNum,
        };
        this.session.mixer.channels[chIdx] = updated;
        this.kernel?.setChannelState(chIdx, updated);
        this.postWorkletMessage({
          type: 'channel',
          index: chIdx,
          params: { ...updated },
        });
        this.syncChannelAudioInputToMachineExtension(chIdx, targetDevId, targetChNum);
      }
    }

    if (routingChanged) {
      this.rebuildInputRoutingMatrix();
    }
  }

  public getPhysicalChannelMappings(): PhysicalChannelCalibrationMap {
    return { ...this.physicalChannelMappings };
  }

  public getEffectivePhysicalChannelMapForDevice(deviceIdOrSignature?: string): {
    deviceSignature: string;
    channelMap: Record<number, number>;
    source: PhysicalChannelMappingSource;
    verified: boolean;
    swapped: boolean;
  } {
    const devices = this.listAudioInputDevices();
    const matched = deviceIdOrSignature
      ? devices.find(
          (d) =>
            d.deviceId === deviceIdOrSignature || d.deviceSignature === deviceIdOrSignature
        )
      : devices.find((d) => !d.isVirtual && d.deviceId !== 'default' && d.connected) ??
        devices.find((d) => !d.isVirtual && d.deviceId !== 'default') ??
        devices.find((d) => !d.isVirtual);

    const sig = matched?.deviceSignature ?? deviceIdOrSignature ?? 'profile:presonus-audiobox-go';
    const profileMatch = matched
      ? matchAudioInterfaceProfile({
          deviceId: matched.deviceId,
          rawLabel: matched.rawLabel ?? matched.label,
          sanitizedLabel: matched.label,
          cleanDeviceName: matched.label,
          groupId: matched.groupId,
          channelCount: matched.channelCount,
          isDefaultAlias: matched.deviceId === 'default',
        }).profile
      : null;

    const eff = getEffectivePhysicalChannelMap({
      deviceSignature: sig,
      profile: profileMatch,
      configuredMappings: this.physicalChannelMappings,
      channelCount: matched?.channelCount ?? 2,
    });
    return {
      deviceSignature: sig,
      ...eff,
    };
  }

  public setPhysicalChannelMapping(
    deviceSignature: string,
    channelMap: Record<number, number>,
    options?: { source?: PhysicalChannelMappingSource; verified?: boolean }
  ): void {
    const sig = deviceSignature.trim();
    if (!sig) return;
    const cleanMap = sanitizePhysicalChannelMap(channelMap);
    if (Object.keys(cleanMap).length === 0) return;
    const nextMappings: PhysicalChannelCalibrationMap = {
      ...this.physicalChannelMappings,
      [sig]: {
        deviceSignature: sig,
        source: options?.source ?? 'manual',
        channelMap: cleanMap,
        verified: Boolean(options?.verified),
        updatedAt: new Date().toISOString(),
      },
    };
    this.physicalChannelMappings = nextMappings;
    persistPhysicalChannelMappings(nextMappings);
    this.rebuildInputRoutingMatrix();
    this.onUpdate?.();
  }

  public toggleStereoPhysicalChannelSwap(deviceIdOrSignature?: string): {
    deviceSignature: string;
    swapped: boolean;
    channelMap: Record<number, number>;
  } {
    const cur = this.getEffectivePhysicalChannelMapForDevice(deviceIdOrSignature);
    const nextMap = cur.swapped
      ? createIdentityPhysicalChannelMap(2)
      : createSwappedStereoPhysicalChannelMap(2);
    this.setPhysicalChannelMapping(cur.deviceSignature, nextMap, {
      source: 'manual',
      verified: false,
    });
    return {
      deviceSignature: cur.deviceSignature,
      swapped: !cur.swapped,
      channelMap: nextMap,
    };
  }

  public resetPhysicalChannelMapping(deviceSignature?: string): void {
    if (!deviceSignature) {
      this.physicalChannelMappings = {};
    } else {
      const nextMappings: PhysicalChannelCalibrationMap = { ...this.physicalChannelMappings };
      delete nextMappings[deviceSignature.trim()];
      this.physicalChannelMappings = nextMappings;
    }
    persistPhysicalChannelMappings(this.physicalChannelMappings);
    this.rebuildInputRoutingMatrix();
    this.onUpdate?.();
  }

  private ensureStreamProbeNodes(entry: {
    deviceId: string;
    source: MediaStreamAudioSourceNode;
    probeSplitter: ChannelSplitterNode | null;
    probeAnalysers: AnalyserNode[] | null;
    channelCount: number;
  }): AnalyserNode[] | null {
    if (!this.ctx || typeof this.ctx.createAnalyser !== 'function') {
      return entry.probeAnalysers;
    }
    if (entry.probeAnalysers && entry.probeAnalysers.length >= entry.channelCount) {
      return entry.probeAnalysers;
    }

    const chCount = Math.max(1, entry.channelCount);
    const probeSplitter =
      entry.probeSplitter ??
      (chCount >= 2 && typeof this.ctx.createChannelSplitter === 'function'
        ? this.ctx.createChannelSplitter(Math.max(2, chCount))
        : null);

    if (probeSplitter && !entry.probeSplitter) {
      try {
        probeSplitter.channelInterpretation = 'discrete';
      } catch {
        // Ignore on minimal Web Audio mocks
      }
      entry.source.connect(probeSplitter);
      entry.probeSplitter = probeSplitter;
    }

    if (!this.probeSinkGain && typeof this.ctx.createGain === 'function') {
      const sink = this.ctx.createGain();
      try {
        sink.gain.value = 0;
      } catch {
        // Ignore on minimal Web Audio mocks without AudioParam
      }
      try {
        sink.connect(this.ctx.destination);
      } catch {
        // Ignore if destination mock doesn't accept gain
      }
      this.probeSinkGain = sink;
    }

    const analysers: AnalyserNode[] = [];
    for (let c = 0; c < chCount; c++) {
      const an = this.ctx.createAnalyser();
      try {
        an.fftSize = 1024;
      } catch {
        // Ignore on readonly mocks
      }
      if (probeSplitter) {
        probeSplitter.connect(an, c, 0);
      } else if (c === 0) {
        entry.source.connect(an);
      }
      if (this.probeSinkGain) {
        try {
          an.connect(this.probeSinkGain);
        } catch {
          // Ignore on minimal mocks
        }
      }
      analysers.push(an);
    }
    entry.probeAnalysers = analysers;
    return analysers;
  }

  public inspectStreamPhysicalChannels(deviceId?: string): StreamChannelProbeReport {
    const activeEntries = Array.from(this.deviceStreams.values());
    const entry = deviceId
      ? this.deviceStreams.get(deviceId)
      : activeEntries.find((e) => e.deviceId !== 'default') ?? activeEntries[0];

    const devices = this.listAudioInputDevices();
    const matchedInfo = entry
      ? devices.find((d) => d.deviceId === entry.deviceId)
      : deviceId
        ? devices.find((d) => d.deviceId === deviceId)
        : devices.find((d) => !d.isVirtual && d.deviceId !== 'default');

    if (!entry) {
      return analyzeCapturedChannelSamples({
        channelSamples: [],
        deviceId: matchedInfo?.deviceId ?? deviceId ?? 'none',
        deviceSignature: matchedInfo?.deviceSignature ?? 'none',
        streamId: null,
        reportedSettingsChannelCount: null,
        sampleRate: this.ctx?.sampleRate || this.deviceSampleRate || this.session.sampleRate,
      });
    }

    const analysers = this.ensureStreamProbeNodes(entry);
    const channelSamples: Float32Array[] = [];
    if (analysers && analysers.length > 0) {
      for (let c = 0; c < entry.channelCount; c++) {
        const an = analysers[c];
        const len = Math.max(256, Math.min(2048, Number(an?.fftSize) || 1024));
        const buf = new Float32Array(new ArrayBuffer(len * 4));
        if (an && typeof an.getFloatTimeDomainData === 'function') {
          an.getFloatTimeDomainData(buf);
        }
        channelSamples.push(buf);
      }
    }

    const liveSettings = entry.stream.getAudioTracks?.()?.[0]?.getSettings?.() ?? entry.trackSettings;
    const reportedCh =
      typeof liveSettings?.channelCount === 'number' && Number.isFinite(liveSettings.channelCount)
        ? liveSettings.channelCount
        : entry.trackChannelCount;

    return analyzeCapturedChannelSamples({
      channelSamples,
      deviceId: entry.deviceId,
      deviceSignature: matchedInfo?.deviceSignature ?? `id:${entry.deviceId}`,
      streamId: entry.streamId,
      reportedSettingsChannelCount: reportedCh,
      sampleRate:
        (typeof liveSettings?.sampleRate === 'number' && Number.isFinite(liveSettings.sampleRate)
          ? liveSettings.sampleRate
          : null) ??
        this.ctx?.sampleRate ??
        this.deviceSampleRate ??
        this.session.sampleRate,
    });
  }

  public calibratePhysicalInputsFromCaptures(
    captureForPhysical1: StreamChannelProbeReport,
    captureForPhysical2: StreamChannelProbeReport,
    deviceSignatureOrId?: string
  ): PhysicalInputCalibrationResult {
    const res = identifyPhysicalInputsFromTwoCaptures(
      captureForPhysical1,
      captureForPhysical2
    );
    if (res.status === 'verified-direct' || res.status === 'verified-swapped') {
      const targetSig =
        deviceSignatureOrId ??
        (captureForPhysical1.deviceSignature && captureForPhysical1.deviceSignature !== 'none'
          ? captureForPhysical1.deviceSignature
          : this.getEffectivePhysicalChannelMapForDevice().deviceSignature);
      this.setPhysicalChannelMapping(targetSig, res.detectedChannelMap, {
        source: 'calibrated',
        verified: true,
      });
    }
    return res;
  }

  public listAudioInputDevices(): AudioInputDeviceInfo[] {
    const openStreams = new Map<string, OpenAudioStreamMetadata>();
    for (const [devId, entry] of this.deviceStreams.entries()) {
      openStreams.set(devId, {
        deviceId: devId,
        channelCount: entry.channelCount,
        trackLabel: entry.trackLabel,
        trackSettings: entry.trackSettings,
      });
    }
    return buildCanonicalAudioInputDevices({
      enumeratedAudioDevices: this.enumeratedAudioDevices,
      openStreams,
      lastKnownChannelCounts: this.lastKnownChannelCounts,
      customInputLabels: this.customInputLabels,
      physicalChannelMappings: this.physicalChannelMappings,
    });
  }

  public setInputRoutingDebugLogging(enabled: boolean): void {
    this.inputRoutingDebugLogging = Boolean(enabled);
  }

  private resolveStreamId(stream: MediaStream, deviceId: string): string {
    const rawId = typeof stream?.id === 'string' ? stream.id.trim() : '';
    if (rawId.length > 0) return rawId;
    this.nextSyntheticStreamSeq += 1;
    return `stream:${deviceId}#${this.nextSyntheticStreamSeq}`;
  }

  private resolveSlotStreamAndRoute(slotIdx: number): {
    configuredDeviceId: string;
    effectiveDeviceId: string;
    resolvedViaFallbackOrMigration: boolean;
    isSynth: boolean;
    streamEntry:
      | {
          deviceId: string;
          stream: MediaStream;
          streamId: string;
          source: MediaStreamAudioSourceNode;
          splitter: ChannelSplitterNode | null;
          probeSplitter: ChannelSplitterNode | null;
          probeAnalysers: AnalyserNode[] | null;
          channelCount: number;
          listedAtConnect: boolean;
          trackLabel: string;
          trackChannelCount: number | null;
          trackSettings: Record<string, unknown> | null;
          trackCapabilities: Record<string, unknown> | null;
        }
      | undefined;
    separatedRoute: SeparatedChannelRouteResolution;
    detectedProfileId: string | null;
    detectedProfileName: string | null;
    detectedConfidence: AudioInterfaceConfidence;
    trackChannelCount: number | null;
    trackSettings: Record<string, unknown> | null;
    splitterNumberOfOutputs: number | null;
  } {
    const ch = this.session.mixer.channels[slotIdx];
    const configuredDeviceId = ch?.audioInputDeviceId ?? 'default';
    const selectedInputChannel = Math.max(
      1,
      Math.min(MAX_PHYSICAL_AUDIO_CHANNELS, ch?.audioInputChannel ?? 1)
    );
    const isSynth =
      configuredDeviceId === 'test-synth' ||
      (configuredDeviceId === 'default' && this.externalSourceMode === 'test-synth');

    const canonicalInfo =
      configuredDeviceId !== 'default' && configuredDeviceId !== 'test-synth'
        ? resolveDeviceInfoFromIdOrAlias(this.listAudioInputDevices(), configuredDeviceId)
        : null;
    const directLookupId =
      canonicalInfo && !canonicalInfo.isVirtual && canonicalInfo.deviceId !== 'default'
        ? canonicalInfo.deviceId
        : configuredDeviceId;
    const directStream = this.deviceStreams.get(directLookupId);
    const siblingForDefault =
      configuredDeviceId === 'default'
        ? this.findSiblingHardwareDeviceForDefault(
            typeof directStream?.trackSettings?.deviceId === 'string'
              ? directStream.trackSettings.deviceId
              : undefined,
            typeof directStream?.trackSettings?.groupId === 'string'
              ? directStream.trackSettings.groupId
              : undefined,
            directStream?.trackLabel
          )
        : undefined;
    const siblingEntry = siblingForDefault
      ? this.deviceStreams.get(siblingForDefault.deviceId)
      : undefined;
    const fallbackStream =
      !directStream && configuredDeviceId === 'default'
        ? (siblingEntry ??
          (this.deviceStreams.size === 1 ? this.deviceStreams.values().next().value : undefined))
        : undefined;
    let streamEntry = directStream ?? fallbackStream;
    let resolvedViaFallbackOrMigration = Boolean(!directStream && fallbackStream);

    if (
      configuredDeviceId === 'default' &&
      streamEntry &&
      streamEntry.channelCount < selectedInputChannel &&
      siblingEntry &&
      siblingEntry.channelCount >= selectedInputChannel
    ) {
      streamEntry = siblingEntry;
      resolvedViaFallbackOrMigration = true;
    }

    const effectiveDeviceId = isSynth
      ? 'test-synth'
      : (streamEntry?.deviceId ?? configuredDeviceId);

    const enumDev =
      this.enumeratedAudioDevices.find((d) => d.deviceId === effectiveDeviceId) ??
      this.enumeratedAudioDevices.find((d) => d.deviceId === configuredDeviceId);
    const rawLabel =
      enumDev?.rawLabel || enumDev?.label || streamEntry?.trackLabel || '';
    const streamChannelCount = isSynth ? 1 : (streamEntry?.channelCount ?? 0);

    const identity = resolveAudioInputIdentity({
      deviceId: effectiveDeviceId,
      rawLabel,
      groupId: enumDev?.groupId,
      channelCount: Math.max(2, streamChannelCount || 2),
      isVirtual: isSynth,
      customLabelsMap: this.customInputLabels,
    });

    const inputDesc =
      identity.physicalInputs.find((p) => p.inputChannel === selectedInputChannel) ??
      identity.physicalInputs[0];

    const splitterNumberOfOutputs = streamEntry?.splitter
      ? streamEntry.splitter.numberOfOutputs
      : null;

    const separatedRoute = resolveSeparatedPhysicalRoute({
      channelIndex: slotIdx,
      configuredDeviceId,
      effectiveDeviceId,
      deviceSignature: identity.deviceSignature,
      profile: identity.profile,
      profileName: identity.profileName,
      confidence: identity.confidence,
      userSelectedLogicalInput: selectedInputChannel,
      physicalInputLabel: inputDesc?.label ?? `Entrada física ${selectedInputChannel}`,
      physicalInputShortLabel: inputDesc?.shortLabel ?? `EF ${selectedInputChannel}`,
      physicalInputRole: inputDesc?.inputRole,
      streamChannelCount,
      hasLiveStream: isSynth ? Boolean(this.testSynthGain) : Boolean(streamEntry),
      splitterNumberOfOutputs,
      configuredMappings: this.physicalChannelMappings,
      isVirtual: isSynth,
    });

    const liveTrack = streamEntry?.stream.getAudioTracks?.()?.[0];
    const liveSettingsRaw = liveTrack?.getSettings?.() ?? streamEntry?.trackSettings ?? null;
    const trackSettings =
      liveSettingsRaw && typeof liveSettingsRaw === 'object'
        ? ({ ...liveSettingsRaw } as Record<string, unknown>)
        : null;
    const trackChannelCount =
      typeof trackSettings?.channelCount === 'number' && Number.isFinite(trackSettings.channelCount)
        ? (trackSettings.channelCount as number)
        : (streamEntry?.trackChannelCount ?? null);

    return {
      configuredDeviceId,
      effectiveDeviceId,
      resolvedViaFallbackOrMigration,
      isSynth,
      streamEntry,
      separatedRoute,
      detectedProfileId: identity.profileId,
      detectedProfileName: identity.profileName,
      detectedConfidence: identity.confidence,
      trackChannelCount,
      trackSettings,
      splitterNumberOfOutputs,
    };
  }

  private getExplicitConfiguredSlotsForActiveMachine(createIfMissing = false): Set<number> | undefined {
    const machineId = this.hardwareConfig.identity.machineId;
    let set = this.explicitlyConfiguredInputSlotsByMachine.get(machineId);
    if (!set && createIfMissing) {
      set = new Set<number>();
      this.explicitlyConfiguredInputSlotsByMachine.set(machineId, set);
    }
    return set;
  }

  private isSlotActivelyRecording(slotIdx: number): boolean {
    if (!this.isActivelyRecordingNow()) return false;
    const ch = this.session.mixer.channels[slotIdx];
    if (!ch || !isExternalChannelInput(ch.inputSelect)) return false;
    if (this.hardwareConfig.controls.hasTrackRecStateMachine) {
      return this.session.trackRecStates?.[slotIdx] === 'record';
    }
    if (this.hardwareConfig.identity.machineId === 'yamaha-mt44') {
      const ext = this.session.machineExtensions?.['yamaha-mt44'];
      const tr = ext?.mt44?.tracks?.[slotIdx];
      return Boolean(ch.recArmed || tr?.mode === 'rec');
    }
    if (this.hardwareConfig.identity.machineId === 'clarion-5500') {
      const ext = this.session.machineExtensions?.['clarion-5500'];
      return Boolean(ch.recArmed || ext?.xd5500?.channels?.[slotIdx]?.mode === 'rec');
    }
    if (this.hardwareConfig.identity.machineId === 'cutec-mr402') {
      const ext = this.session.machineExtensions?.['cutec-mr402'];
      return Boolean(ch.recArmed || ext?.channels?.[slotIdx]?.status === 'record');
    }
    return Boolean(ch.recArmed);
  }

  private isSlotActivelyMonitoringOrRecording(slotIdx: number): boolean {
    const ch = this.session.mixer.channels[slotIdx];
    if (!ch) return false;
    if (this.isSlotActivelyRecording(slotIdx)) return true;
    const isAudibleTransport =
      this.transport.getState() === 'PLAY' || this.transport.getState() === 'RECORD';
    const isInputMonitorActive = Boolean(ch.monitorEnabled) && ch.monitorSource === 'input';
    return isInputMonitorActive || (isAudibleTransport && isExternalChannelInput(ch.inputSelect));
  }

  private isDeviceStreamActivelyUsed(
    deviceId: string,
    options?: { includeMonitoring?: boolean }
  ): boolean {
    const chCount = this.hardwareConfig.controls.channelCount;
    for (let slotIdx = 0; slotIdx < chCount && slotIdx < this.session.mixer.channels.length; slotIdx++) {
      const isBusy = options?.includeMonitoring
        ? this.isSlotActivelyMonitoringOrRecording(slotIdx)
        : this.isSlotActivelyRecording(slotIdx);
      if (!isBusy) continue;
      const resolved = this.resolveSlotStreamAndRoute(slotIdx);
      if (!resolved.isSynth && resolved.streamEntry?.deviceId === deviceId) {
        return true;
      }
    }
    return false;
  }

  private isSlotInputNeeded(
    slotIdx: number,
    resolved: ReturnType<AudioEngine['resolveSlotStreamAndRoute']>
  ): boolean {
    const chCount = this.hardwareConfig.controls.channelCount;
    if (slotIdx < 0 || slotIdx >= chCount || slotIdx >= 6) return false;
    const ch = this.session.mixer.channels[slotIdx];
    if (!ch) return false;
    const explicitSlots = this.getExplicitConfiguredSlotsForActiveMachine(false);
    const channelWantsExternal =
      isExternalChannelInput(ch.inputSelect) ||
      (Boolean(ch.monitorEnabled) && ch.monitorSource === 'input') ||
      Boolean(explicitSlots?.has(slotIdx));

    if (resolved.isSynth) {
      if (ch.audioInputDeviceId === 'test-synth') {
        return channelWantsExternal || ch.inputSelect !== 'off';
      }
      return channelWantsExternal || (this.externalSourceMode === 'test-synth' && ch.inputSelect !== 'off');
    }

    if (!channelWantsExternal) return false;
    const entry = resolved.streamEntry;
    const route = resolved.separatedRoute;
    if (!entry || route.mediaStreamChannelIndex === null) return false;
    if (entry.splitter) {
      return route.splitterOutputIndex !== null;
    }
    return route.mediaStreamChannelIndex === 0;
  }

  private ensureInputMerger(): ChannelMergerNode | null {
    if (!this.ctx) return null;
    if (this.inputMerger) return this.inputMerger;
    const MAX_SLOTS = 6;
    const merger = this.ctx.createChannelMerger(MAX_SLOTS);
    try {
      merger.channelInterpretation = 'discrete';
    } catch {
      // Ignore on minimal Web Audio mocks
    }
    if (this.workletNode) {
      merger.connect(this.workletNode);
    }
    if (this.fallbackProcessorNode) {
      merger.connect(this.fallbackProcessorNode);
    }
    this.inputMerger = merger;
    return merger;
  }

  private ensureSlotInputNodes(slotIdx: number): GainNode | null {
    if (!this.ctx || slotIdx < 0 || slotIdx >= 6) return null;
    const merger = this.ensureInputMerger();
    if (!merger) return null;

    if (!this.slotInputGains) {
      this.slotInputGains = new Array<GainNode | null>(6).fill(null);
    }
    let gain = this.slotInputGains[slotIdx];
    if (!gain) {
      gain = this.ctx.createGain();
      try {
        gain.channelCount = 1;
        gain.channelCountMode = 'explicit';
        gain.channelInterpretation = 'discrete';
      } catch {
        // Ignore on minimal Web Audio mocks
      }
      gain.connect(merger, 0, slotIdx);
      this.slotInputGains[slotIdx] = gain;
      if (slotIdx === 0) {
        this.micInputGain = gain;
      }
    }

    if (typeof this.ctx.createAnalyser === 'function') {
      if (!this.slotAnalysers) {
        this.slotAnalysers = new Array<AnalyserNode | null>(6).fill(null);
      }
      if (!this.slotAnalysers[slotIdx]) {
        const analyser = this.ctx.createAnalyser();
        try {
          analyser.fftSize = 256;
        } catch {
          // Ignore on minimal mocks
        }
        gain.connect(analyser);
        this.slotAnalysers[slotIdx] = analyser;
      }
    }

    return gain;
  }

  private releaseSlotInputNodes(slotIdx: number): void {
    if (slotIdx < 0 || slotIdx >= 6) return;
    const gain = this.slotInputGains?.[slotIdx] ?? null;
    const analyser = this.slotAnalysers?.[slotIdx] ?? null;
    if (gain) {
      try {
        gain.disconnect();
      } catch {
        // ignore
      }
      this.slotInputGains![slotIdx] = null;
    }
    if (analyser) {
      try {
        analyser.disconnect();
      } catch {
        // ignore
      }
      this.slotAnalysers![slotIdx] = null;
    }
    this.slotRoutingSignatures[slotIdx] = null;
    if (slotIdx === 0) {
      this.micInputGain = null;
    }
    if (slotIdx < this.lastSignalPeakPerChannel.length) {
      this.lastSignalPeakPerChannel[slotIdx] = 0;
    }
  }

  private pruneUnusedInputGraphNodes(): void {
    const anyGainActive = Boolean(this.slotInputGains?.some((g) => g !== null));
    if (!anyGainActive) {
      this.slotInputGains = null;
      this.slotAnalysers = null;
      this.analyserScratch = null;
      if (this.inputMerger) {
        try {
          this.inputMerger.disconnect();
        } catch {
          // ignore
        }
        this.inputMerger = null;
      }
      return;
    }
    if (this.slotAnalysers && !this.slotAnalysers.some((a) => a !== null)) {
      this.slotAnalysers = null;
      this.analyserScratch = null;
    }
  }

  private ensureTestSynthGain(): GainNode | null {
    if (!this.ctx) return null;
    if (!this.testSynthGain) {
      this.testSynthGain = this.ctx.createGain();
    }
    return this.testSynthGain;
  }

  private releaseTestSynthGain(): void {
    if (!this.testSynthGain) return;
    try {
      this.testSynthGain.disconnect();
    } catch {
      // ignore
    }
    this.testSynthGain = null;
  }

  public getSlotInputGainNode(slotIdx: number): GainNode | null {
    if (!this.slotInputGains || slotIdx < 0 || slotIdx >= this.slotInputGains.length) {
      return null;
    }
    return this.slotInputGains[slotIdx] ?? null;
  }

  public getTestSynthGainNode(): GainNode | null {
    return this.testSynthGain;
  }

  public getInputResourceAllocationStats(): {
    hasInputMerger: boolean;
    hasTestSynthGain: boolean;
    hasProbeSinkGain: boolean;
    allocatedSlotGains: number;
    allocatedSlotAnalysers: number;
    activeSlotIndices: number[];
    activeDeviceStreamIds: string[];
    activeTrackCount: number;
  } {
    const activeSlotIndices: number[] = [];
    let allocatedSlotGains = 0;
    let allocatedSlotAnalysers = 0;
    if (this.slotInputGains) {
      for (let i = 0; i < this.slotInputGains.length; i++) {
        if (this.slotInputGains[i]) {
          allocatedSlotGains += 1;
          activeSlotIndices.push(i);
        }
      }
    }
    if (this.slotAnalysers) {
      for (let i = 0; i < this.slotAnalysers.length; i++) {
        if (this.slotAnalysers[i]) allocatedSlotAnalysers += 1;
      }
    }
    let activeTrackCount = 0;
    for (const entry of this.deviceStreams.values()) {
      const tracks = entry.stream.getAudioTracks?.() ?? entry.stream.getTracks?.() ?? [];
      activeTrackCount += tracks.filter((t) => !t.readyState || t.readyState === 'live').length;
    }
    return {
      hasInputMerger: Boolean(this.inputMerger),
      hasTestSynthGain: Boolean(this.testSynthGain),
      hasProbeSinkGain: Boolean(this.probeSinkGain),
      allocatedSlotGains,
      allocatedSlotAnalysers,
      activeSlotIndices,
      activeDeviceStreamIds: Array.from(this.deviceStreams.keys()),
      activeTrackCount,
    };
  }

  private resolveAuditEntriesForAllChannels(): ChannelInputRoutingAuditEntry[] {
    const chCount = this.session.mixer.channels.length;
    const entries: ChannelInputRoutingAuditEntry[] = [];
    for (let slotIdx = 0; slotIdx < chCount; slotIdx++) {
      const resolved = this.resolveSlotStreamAndRoute(slotIdx);
      const route = resolved.separatedRoute;
      const slotGain = this.slotInputGains?.[slotIdx] ?? null;

      let connectionState: InputRoutingConnectionState;
      if (!this.ctx) {
        connectionState = 'disconnected-no-context';
      } else if (resolved.isSynth) {
        connectionState =
          this.testSynthGain && slotGain ? 'connected-test-synth' : 'disconnected-no-stream';
      } else if (!resolved.streamEntry) {
        connectionState = 'disconnected-no-stream';
      } else if (route.mediaStreamChannelIndex === null) {
        connectionState = 'disconnected-insufficient-channels';
      } else if (resolved.streamEntry.splitter) {
        connectionState =
          route.splitterOutputIndex !== null && slotGain
            ? 'connected-splitter'
            : route.splitterOutputIndex === null
              ? 'disconnected-insufficient-channels'
              : 'disconnected-no-stream';
      } else if (route.mediaStreamChannelIndex === 0) {
        connectionState = slotGain ? 'connected-direct' : 'disconnected-no-stream';
      } else {
        connectionState = 'disconnected-insufficient-channels';
      }

      entries.push({
        channelIndex: slotIdx,
        channelNumber: (slotIdx + 1) as 1 | 2 | 3 | 4 | 5 | 6,
        configuredDeviceId: resolved.configuredDeviceId,
        effectiveDeviceId: resolved.effectiveDeviceId,
        deviceSignature: route.deviceIdentity.deviceSignature,
        resolvedViaFallbackOrMigration: resolved.resolvedViaFallbackOrMigration,
        detectedProfileId: resolved.detectedProfileId,
        detectedProfileName: resolved.detectedProfileName,
        detectedConfidence: resolved.detectedConfidence,
        selectedInputChannel: route.userSelectedLogicalInput,
        selectedWebAudioChannelIndex: route.mediaStreamChannelIndex,
        physicalInputNumber: route.physicalInputIdentity.physicalInputNumber,
        physicalInputRole: route.physicalInputIdentity.role,
        mediaStreamChannelIndex: route.mediaStreamChannelIndex,
        mappingSource: route.mappingSource,
        mappingSwapped: route.mappingSwapped,
        trackChannelCount: resolved.trackChannelCount,
        streamChannelCount: route.streamChannelCount,
        trackSettings: resolved.trackSettings,
        splitterOutputIndex: route.splitterOutputIndex,
        splitterNumberOfOutputs: resolved.splitterNumberOfOutputs,
        mergerInputIndex: slotIdx,
        streamId: resolved.isSynth ? 'virtual:test-synth' : (resolved.streamEntry?.streamId ?? null),
        connectionState,
        separatedRoute: route,
      });
    }
    return entries;
  }

  public getInputRoutingAuditReport(): InputRoutingAuditReport {
    const channels =
      this.ctx && this.lastInputRoutingAudit.length === this.session.mixer.channels.length
        ? this.lastInputRoutingAudit.map((entry) => ({
            ...entry,
            trackSettings: entry.trackSettings ? { ...entry.trackSettings } : null,
          }))
        : this.resolveAuditEntriesForAllChannels();

    const externalStreamIds = Array.from(
      new Set(
        channels
          .filter((c) => c.streamId && c.streamId !== 'virtual:test-synth')
          .map((c) => c.streamId as string)
      )
    );

    return {
      machineId: this.hardwareConfig.identity.machineId,
      audioBackend: this.audioBackend,
      contextState: this.ctx ? this.ctx.state : 'uninitialized',
      distinctStreamIdsInUse: externalStreamIds,
      allActiveExternalChannelsShareSameStream: externalStreamIds.length <= 1,
      channels,
    };
  }

  public rebuildInputRoutingMatrix(options?: { skipLatencyRecompute?: boolean }): void {
    if (!this.ctx) {
      this.lastInputRoutingAudit = this.resolveAuditEntriesForAllChannels();
      return;
    }

    const safeDisconnect = (node: AudioNode | null | undefined) => {
      if (!node) return;
      try {
        node.disconnect();
      } catch {
        // ignore
      }
    };

    const chCount = Math.min(6, this.session.mixer.channels.length);
    type PlannedSlotRoute = {
      needed: boolean;
      signature: string | null;
      isSynth: boolean;
      streamDeviceId: string | null;
      splitterOutputIndex: number | null;
      directMono: boolean;
    };
    const plans: PlannedSlotRoute[] = [];
    let anySynthNeeded = false;

    for (let slotIdx = 0; slotIdx < 6; slotIdx++) {
      if (slotIdx >= chCount || slotIdx >= this.hardwareConfig.controls.channelCount) {
        plans.push({
          needed: false,
          signature: null,
          isSynth: false,
          streamDeviceId: null,
          splitterOutputIndex: null,
          directMono: false,
        });
        continue;
      }

      const resolved = this.resolveSlotStreamAndRoute(slotIdx);
      const needed = this.isSlotInputNeeded(slotIdx, resolved);
      if (!needed) {
        plans.push({
          needed: false,
          signature: null,
          isSynth: false,
          streamDeviceId: null,
          splitterOutputIndex: null,
          directMono: false,
        });
        continue;
      }

      if (resolved.isSynth) {
        anySynthNeeded = true;
        plans.push({
          needed: true,
          signature: 'synth',
          isSynth: true,
          streamDeviceId: null,
          splitterOutputIndex: null,
          directMono: false,
        });
        continue;
      }

      const entry = resolved.streamEntry!;
      const route = resolved.separatedRoute;
      if (entry.splitter && route.splitterOutputIndex !== null) {
        plans.push({
          needed: true,
          signature: `splitter:${entry.deviceId}:${entry.streamId}:${route.splitterOutputIndex}`,
          isSynth: false,
          streamDeviceId: entry.deviceId,
          splitterOutputIndex: route.splitterOutputIndex,
          directMono: false,
        });
      } else {
        plans.push({
          needed: true,
          signature: `direct:${entry.deviceId}:${entry.streamId}`,
          isSynth: false,
          streamDeviceId: entry.deviceId,
          splitterOutputIndex: null,
          directMono: true,
        });
      }
    }

    // Determine which upstream sources changed so unchanged active streams/slots stay uninterrupted
    let synthChanged = false;
    const dirtyStreamDeviceIds = new Set<string>();
    const extractDeviceFromSig = (sig: string | null): string | null => {
      if (!sig || sig === 'synth') return null;
      const firstColon = sig.indexOf(':');
      if (firstColon < 0) return null;
      const rest = sig.slice(firstColon + 1);
      const secondColon = rest.indexOf(':');
      return secondColon >= 0 ? rest.slice(0, secondColon) : rest;
    };

    for (let slotIdx = 0; slotIdx < 6; slotIdx++) {
      const prevSig = this.slotRoutingSignatures[slotIdx];
      const nextSig = plans[slotIdx].signature;
      if (prevSig === nextSig) continue;
      if (prevSig === 'synth' || nextSig === 'synth') {
        synthChanged = true;
      }
      const prevDev = extractDeviceFromSig(prevSig);
      const nextDev = extractDeviceFromSig(nextSig);
      if (prevDev) dirtyStreamDeviceIds.add(prevDev);
      if (nextDev) dirtyStreamDeviceIds.add(nextDev);
    }

    // 1. Release unused slot GainNode/AnalyserNode pairs first
    for (let slotIdx = 0; slotIdx < 6; slotIdx++) {
      if (!plans[slotIdx].needed) {
        this.releaseSlotInputNodes(slotIdx);
      }
    }

    // 2. Disconnect only dirty upstream sources (never disturb unrelated active streams)
    if (!anySynthNeeded) {
      this.releaseTestSynthGain();
    } else if (synthChanged) {
      safeDisconnect(this.testSynthGain);
    }

    for (const devId of dirtyStreamDeviceIds) {
      const entry = this.deviceStreams.get(devId);
      if (!entry) continue;
      if (entry.splitter) {
        safeDisconnect(entry.splitter);
      } else if (this.slotInputGains) {
        for (const gainNode of this.slotInputGains) {
          if (!gainNode) continue;
          try {
            entry.source.disconnect(gainNode);
          } catch {
            // ignore if not connected
          }
        }
      }
    }

    // 3. Ensure needed slot nodes & connect dirty/newly active routes
    for (let slotIdx = 0; slotIdx < 6; slotIdx++) {
      const plan = plans[slotIdx];
      if (!plan.needed) continue;
      const prevSig = this.slotRoutingSignatures[slotIdx];
      const existedBefore = Boolean(this.slotInputGains?.[slotIdx]);
      const targetGain = this.ensureSlotInputNodes(slotIdx);
      if (!targetGain) continue;

      if (plan.isSynth) {
        const synthGain = this.ensureTestSynthGain();
        if (synthGain && (synthChanged || !existedBefore || prevSig !== plan.signature)) {
          synthGain.connect(targetGain);
        }
        this.slotRoutingSignatures[slotIdx] = plan.signature;
        continue;
      }

      const streamEntry = plan.streamDeviceId ? this.deviceStreams.get(plan.streamDeviceId) : undefined;
      if (!streamEntry) continue;
      const needsReconnect =
        !existedBefore || prevSig !== plan.signature || dirtyStreamDeviceIds.has(streamEntry.deviceId);
      if (needsReconnect) {
        if (streamEntry.splitter && plan.splitterOutputIndex !== null) {
          streamEntry.splitter.connect(targetGain, plan.splitterOutputIndex, 0);
        } else if (plan.directMono) {
          streamEntry.source.connect(targetGain);
        }
      }
      this.slotRoutingSignatures[slotIdx] = plan.signature;
    }

    this.pruneUnusedInputGraphNodes();
    this.lastInputRoutingAudit = this.resolveAuditEntriesForAllChannels();
    if (!options?.skipLatencyRecompute) {
      this.recomputeAndPushLatencyCompensation();
    }
    if (this.inputRoutingDebugLogging) {
      console.info('[C.A.S.E. Input Routing Audit]', this.getInputRoutingAuditReport());
    }
  }

  public getChannelInputSignalLevels(): number[] {
    const chCount = this.hardwareConfig.controls.channelCount;
    const out: number[] = new Array(chCount).fill(0);
    const hasDspTelemetry = this.hasWorkletTelemetry || this.kernel !== null;
    const activeTel = hasDspTelemetry ? this.getActiveTelemetrySnapshot() : null;

    if (this.slotAnalysers && this.ctx && this.ctx.state === 'running') {
      if (!this.analyserScratch) {
        this.analyserScratch = new Float32Array(new ArrayBuffer(256 * 4));
      }
      const buf = this.analyserScratch;
      const hasRealStream =
        this.micStream !== null ||
        this.deviceStreams.size > 0;
      for (let i = 0; i < chCount; i++) {
        const analyser = this.slotAnalysers[i];
        let peak = 0;
        if (analyser && typeof analyser.getFloatTimeDomainData === 'function') {
          analyser.getFloatTimeDomainData(buf);
          for (let s = 0; s < buf.length; s++) {
            const a = Math.abs(buf[s]);
            if (a > peak) peak = a;
          }
        }
        const dspPeak =
          activeTel && i < activeTel.channelMeters.length
            ? activeTel.channelMeters[i].input.instant * NOMINAL_0VU_INTERNAL
            : 0;
        const resolvedPeak = Math.max(peak, dspPeak);
        const chInputMode = this.session.mixer.channels[i]?.inputSelect;
        const isFostexNonExternal =
          this.hardwareConfig.identity.machineId === 'fostex-x15' &&
          (chInputMode === 'off' || chInputMode === 'tape');
        if (isFostexNonExternal) {
          out[i] = 0;
          this.lastSignalPeakPerChannel[i] = 0;
          continue;
        }
        out[i] = resolvedPeak;
        this.lastSignalPeakPerChannel[i] = resolvedPeak;
        const devId = this.session.mixer.channels[i]?.audioInputDeviceId ?? 'default';
        if (resolvedPeak > 0.002 && (hasRealStream || devId === 'test-synth')) {
          this.signalObservedPerChannel[i] = true;
        }
      }
      return out;
    }

    if (activeTel) {
      for (let i = 0; i < chCount && i < activeTel.channelMeters.length; i++) {
        const chInputMode = this.session.mixer.channels[i]?.inputSelect;
        if (
          this.hardwareConfig.identity.machineId === 'fostex-x15' &&
          (chInputMode === 'off' || chInputMode === 'tape')
        ) {
          out[i] = 0;
          this.lastSignalPeakPerChannel[i] = 0;
          continue;
        }
        out[i] = activeTel.channelMeters[i].input.instant * NOMINAL_0VU_INTERNAL;
        this.lastSignalPeakPerChannel[i] = out[i];
      }
    }
    return out;
  }

  private computeRollingAudioClockMetersFromCtx(ctx: AudioContext): number {
    const snap = this.transport.getSnapshot();
    const maxLen = Math.max(0.1, this.cassette.totalLengthMeters);
    if (
      Number.isFinite(ctx.currentTime) &&
      typeof this.lastTelemetryAudioCtxTimeSec === 'number' &&
      Number.isFinite(this.lastTelemetryAudioCtxTimeSec) &&
      (this.lastTelemetryTransportState === 'PLAY' ||
        this.lastTelemetryTransportState === 'RECORD')
    ) {
      const dtSec = Math.max(0, Math.min(0.25, ctx.currentTime - this.lastTelemetryAudioCtxTimeSec));
      const vel =
        Math.abs(this.lastTelemetryVelocityMps) > 1e-6
          ? this.lastTelemetryVelocityMps
          : this.getActiveNominalSpeedMetersPerSec();
      const basePos = Number.isFinite(this.lastTelemetryPosMeters)
        ? this.lastTelemetryPosMeters
        : snap.positionMeters;
      return Math.max(0, Math.min(maxLen, basePos + dtSec * vel));
    }
    return Math.max(0, Math.min(maxLen, snap.positionMeters));
  }

  private bindAudioContextLifecycle(ctx: AudioContext): void {
    this.ctxStateChangeCleanup?.();
    this.ctxStateChangeCleanup = null;
    const anyCtx = ctx as AudioContext & {
      addEventListener?: (type: string, listener: () => void) => void;
      removeEventListener?: (type: string, listener: () => void) => void;
    };
    if (typeof anyCtx.addEventListener !== 'function') return;

    const onStateChange = () => {
      if (this.ctx !== ctx || this.disposed || this.reconfiguringAudioContext) return;
      const st = ctx.state as string;
      if (st === 'suspended' || st === 'interrupted') {
        const frozenPos = this.computeRollingAudioClockMetersFromCtx(ctx);
        const snap = this.transport.getSnapshot();
        if (
          (snap.state === 'PLAY' || snap.state === 'RECORD') &&
          Number.isFinite(frozenPos) &&
          frozenPos > snap.positionMeters
        ) {
          this.transport.restoreSnapshot({
            ...snap,
            positionMeters: frozenPos,
          });
          const synced = this.syncTransportSlot();
          this.session.transport = synced;
          this.cassette.currentPositionMeters = synced.positionMeters;
        }
        this.lastTelemetryPosMeters = frozenPos;
        this.lastTelemetryAudioCtxTimeSec = null;
        this.recomputeAndPushLatencyCompensation();
        this.notifyAllListeners();
        return;
      }

      if (st === 'running') {
        if (Math.abs((ctx.sampleRate || this.deviceSampleRate) - this.deviceSampleRate) >= 0.5) {
          void this.handleObservedAudioContextRateChange(ctx);
        } else {
          const curSnap = this.transport.getSnapshot();
          if (curSnap.state === 'PLAY' || curSnap.state === 'RECORD') {
            this.lastTelemetryAudioCtxTimeSec = Number.isFinite(ctx.currentTime)
              ? ctx.currentTime
              : null;
          }
          this.recomputeAndPushLatencyCompensation(true);
          this.notifyAllListeners();
        }
        return;
      }

      if (st === 'closed') {
        const exactClosePos = this.computeRollingAudioClockMetersFromCtx(ctx);
        if (this.isActivelyRecordingNow()) {
          this.finalizeActiveRecordingRegion(exactClosePos);
          if (this.transport.getSnapshot().state === 'RECORD') {
            this.transport.punchOutToPlay();
            const nextSnap = this.transport.getSnapshot();
            this.session.transport = {
              ...nextSnap,
              positionMeters: Math.max(nextSnap.positionMeters, exactClosePos),
            };
          }
        } else {
          this.syncTransportPositionToAudioClock();
        }
        this.lastTelemetryPosMeters = Math.max(this.lastTelemetryPosMeters, exactClosePos);
        this.lastTelemetryAudioCtxTimeSec = null;

        this.preservedStreamsForContextRecovery = this.detachContextBoundNodesKeepingLiveStreams();
        this.ctxStateChangeCleanup?.();
        this.ctxStateChangeCleanup = null;
        this.ctx = null;
        this.audioBackend = 'uninitialized';
        this.clearStaleWorkletTelemetryState();
        this.resetFallbackPerInputAlignmentState();
        this.audioEngineError =
          'El contexto de audio se cerró inesperadamente. Reanudá reproducción o recuperá la cadena de audio.';
        this.lastAudioErrorCategory = 'audio-engine-error';
        this.recomputeAndPushLatencyCompensation(true);
        this.notifyAllListeners();
      }
    };

    anyCtx.addEventListener('statechange', onStateChange);
    this.ctxStateChangeCleanup = () => {
      try {
        anyCtx.removeEventListener?.('statechange', onStateChange);
      } catch {
        // ignore
      }
    };
  }

  private detachContextBoundNodesKeepingLiveStreams(): Array<{
    deviceId: string;
    stream: MediaStream;
    streamId: string;
    channelCount: number;
    listedAtConnect: boolean;
    trackLabel: string;
    trackChannelCount: number | null;
    trackSettings: Record<string, unknown> | null;
    trackCapabilities: Record<string, unknown> | null;
  }> {
    const liveStreams: Array<{
      deviceId: string;
      stream: MediaStream;
      streamId: string;
      channelCount: number;
      listedAtConnect: boolean;
      trackLabel: string;
      trackChannelCount: number | null;
      trackSettings: Record<string, unknown> | null;
      trackCapabilities: Record<string, unknown> | null;
    }> = [];

    for (const [deviceId, entry] of this.deviceStreams.entries()) {
      const tracks = entry.stream.getAudioTracks?.() ?? [];
      const isLive = tracks.length === 0 || tracks.some((t) => !t.readyState || t.readyState === 'live');
      if (isLive) {
        liveStreams.push({
          deviceId,
          stream: entry.stream,
          streamId: entry.streamId,
          channelCount: entry.channelCount,
          listedAtConnect: entry.listedAtConnect,
          trackLabel: entry.trackLabel,
          trackChannelCount: entry.trackChannelCount,
          trackSettings: entry.trackSettings,
          trackCapabilities: entry.trackCapabilities,
        });
      }
    }

    const safeDisconnect = (node: AudioNode | null | undefined) => {
      if (!node) return;
      try {
        node.disconnect();
      } catch {
        // ignore
      }
    };

    if (this.workletNode) {
      this.postWorkletMessage({ type: 'dispose' });
      this.workletNode.port.onmessage = null;
      this.workletNode.onprocessorerror = null;
      safeDisconnect(this.workletNode);
      this.workletNode = null;
    }
    this.workletSyncedState = null;
    this.workletMayHavePendingTapeSync = false;
    for (const resolve of this.pendingTapeSyncResolvers.values()) {
      resolve();
    }
    this.pendingTapeSyncResolvers.clear();

    if (this.fallbackProcessorNode) {
      this.fallbackProcessorNode.onaudioprocess = null;
      safeDisconnect(this.fallbackProcessorNode);
      this.fallbackProcessorNode = null;
    }
    for (const cleanup of this.deviceStreamTrackCleanups.values()) {
      try {
        cleanup();
      } catch {
        // ignore
      }
    }
    this.deviceStreamTrackCleanups.clear();
    for (const entry of this.deviceStreams.values()) {
      safeDisconnect(entry.probeSplitter);
      entry.probeAnalysers?.forEach((a) => safeDisconnect(a));
      safeDisconnect(entry.splitter);
      safeDisconnect(entry.source);
    }
    this.deviceStreams.clear();
    safeDisconnect(this.probeSinkGain);
    this.probeSinkGain = null;
    safeDisconnect(this.inputMerger);
    safeDisconnect(this.testSynthGain);
    safeDisconnect(this.micSplitter);
    safeDisconnect(this.micSource);
    this.slotInputGains?.forEach((g) => safeDisconnect(g));
    this.slotAnalysers?.forEach((a) => safeDisconnect(a));
    this.slotRoutingSignatures.fill(null);
    this.inputMerger = null;
    this.slotInputGains = null;
    this.slotAnalysers = null;
    this.testSynthGain = null;
    this.micInputGain = null;
    this.micSource = null;
    this.micSplitter = null;
    this.ensuredRoutingRef = null;
    this.lastSanitizedRoutingRef = null;
    this.lastAccessSyncedRoutingRef = null;
    this.lastKernelAppliedRoutingRef = null;
    this.releaseLocalKernel();

    return liveStreams;
  }

  private rebindPreservedStreamsToContext(
    ctx: AudioContext,
    streams: ReadonlyArray<{
      deviceId: string;
      stream: MediaStream;
      streamId: string;
      channelCount: number;
      listedAtConnect: boolean;
      trackLabel: string;
      trackChannelCount: number | null;
      trackSettings: Record<string, unknown> | null;
      trackCapabilities: Record<string, unknown> | null;
    }>
  ): void {
    for (const item of streams) {
      try {
        const tracks = item.stream.getAudioTracks?.() ?? [];
        const hasLive =
          tracks.length === 0 || tracks.some((t) => !t.readyState || t.readyState === 'live');
        if (!hasLive) continue;
        const source = ctx.createMediaStreamSource(item.stream);
        try {
          source.channelCountMode = 'max';
          source.channelInterpretation = 'discrete';
        } catch {
          // ignore
        }
        const splitter =
          typeof ctx.createChannelSplitter === 'function'
            ? ctx.createChannelSplitter(Math.max(2, item.channelCount))
            : null;
        if (splitter) {
          try {
            splitter.channelInterpretation = 'discrete';
          } catch {
            // ignore
          }
          source.connect(splitter);
        }
        this.deviceStreams.set(item.deviceId, {
          deviceId: item.deviceId,
          stream: item.stream,
          streamId: item.streamId,
          source,
          splitter,
          probeSplitter: null,
          probeAnalysers: null,
          channelCount: item.channelCount,
          listedAtConnect: item.listedAtConnect,
          trackLabel: item.trackLabel,
          trackChannelCount: item.trackChannelCount,
          trackSettings: item.trackSettings,
          trackCapabilities: item.trackCapabilities,
          streamInterrupted: this.interruptedDeviceIds.has(item.deviceId),
        });
        this.attachStreamTrackLifecycleListeners(item.deviceId, item.stream, tracks[0], item.trackLabel);
        if (!this.micSource) {
          this.micStream = item.stream;
          this.micSource = source;
          this.micSplitter = splitter;
        }
      } catch {
        // ignore failed rebind if stream ended concurrently
      }
    }
  }

  private async handleObservedAudioContextRateChange(ctx: AudioContext): Promise<void> {
    if (this.disposed || this.ctx !== ctx) return;
    const newRate = ctx.sampleRate || this.session.sampleRate;
    if (Math.abs(newRate - this.deviceSampleRate) < 0.5) return;

    this.syncTransportPositionToAudioClock();
    this.syncAudioRateStatus(newRate);
    this.clearStaleWorkletTelemetryState();
    this.resetFallbackPerInputAlignmentState();

    if (this.audioBackend === 'scriptprocessor-fallback' && this.fallbackProcessorNode) {
      const oldFallback = this.fallbackProcessorNode;
      oldFallback.onaudioprocess = null;
      try {
        this.inputMerger?.disconnect(oldFallback);
      } catch {
        // ignore
      }
      try {
        oldFallback.disconnect();
      } catch {
        // ignore
      }
      this.fallbackProcessorNode = null;
      this.attachScriptProcessorFallback(ctx);
    } else if (this.audioBackend === 'audioworklet' && this.workletNode) {
      if (this.workletMayHavePendingTapeSync) {
        await this.syncWorkletTapeToMain(true, 150);
      }
      try {
        await this.attachAudioWorkletProcessor(ctx);
      } catch {
        if (this.ctx === ctx && !this.fallbackProcessorNode) {
          this.attachScriptProcessorFallback(ctx);
        }
      }
    }

    this.recomputeAndPushLatencyCompensation(true);
    this.notifyAllListeners();
  }

  public async ensureAudioContext(): Promise<AudioContext> {
    if (this.disposed) {
      throw new Error('AudioEngine disposed during audio initialization.');
    }
    if (this.ctx) {
      if (this.initPromise) {
        await this.initPromise;
      }
      if (!this.ctx) {
        if (this.disposed) {
          throw new Error('AudioEngine disposed during audio initialization.');
        }
        return this.recoverAudioContextInternal();
      }
      if ((this.ctx.state as string) === 'closed') {
        return this.recoverAudioContextInternal();
      }
      if (this.ctx.state === 'suspended' || (this.ctx.state as string) === 'interrupted') {
        await this.ctx.resume?.();
        if (this.ctx && Math.abs((this.ctx.sampleRate || this.deviceSampleRate) - this.deviceSampleRate) >= 0.5) {
          await this.handleObservedAudioContextRateChange(this.ctx);
        }
        this.recomputeAndPushLatencyCompensation();
      }
      return this.ctx;
    }

    if (this.initPromise) {
      const ctx = await this.initPromise;
      const currentCtx = (this.ctx ?? ctx) as AudioContext | null;
      if (currentCtx && (currentCtx.state === 'suspended' || (currentCtx.state as string) === 'interrupted')) {
        await currentCtx.resume?.();
      }
      if (currentCtx && (currentCtx.state as string) === 'closed') {
        return this.recoverAudioContextInternal();
      }
      return currentCtx ?? ctx;
    }

    const restoredStreams = this.preservedStreamsForContextRecovery;
    this.preservedStreamsForContextRecovery = [];

    this.initPromise = (async () => {
      const ctx = this.createWebAudioContext(this.session.sampleRate);
      this.ctx = ctx;
      this.bindAudioContextLifecycle(ctx);
      this.syncAudioRateStatus(ctx.sampleRate || this.session.sampleRate);
      if (restoredStreams.length > 0) {
        this.rebindPreservedStreamsToContext(ctx, restoredStreams);
      }
      this.rebuildInputRoutingMatrix();

      try {
        await this.attachAudioWorkletProcessor(ctx);
      } catch {
        // Explicit fallback ONLY when AudioWorklet cannot be loaded or is unsupported
        this.attachScriptProcessorFallback(ctx);
      }
      return ctx;
    })();

    try {
      const ctx = await this.initPromise;
      if (ctx.state === 'suspended' || (ctx.state as string) === 'interrupted') {
        await ctx.resume?.();
      }
      if (this.selectedOutputDeviceId && this.selectedOutputDeviceId !== 'default') {
        const sinkCtx = ctx as AudioContext & { setSinkId?: (id: string) => Promise<void> };
        if (typeof sinkCtx.setSinkId === 'function') {
          try {
            await sinkCtx.setSinkId(this.selectedOutputDeviceId);
          } catch {
            // Ignore sink error on headless/unsupported environments
          }
        }
      }
      this.syncAudioRateStatus(ctx.sampleRate || this.session.sampleRate);
      this.audioEngineError = null;
      if (this.lastAudioErrorCategory === 'audio-engine-error') {
        this.lastAudioErrorCategory = 'none';
      }
      this.recomputeAndPushLatencyCompensation(true);
      return ctx;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err ?? 'Error desconocido de Web Audio');
      this.audioEngineError = `Error al inicializar el motor de audio: ${msg}`;
      this.lastAudioErrorCategory = 'audio-engine-error';
      this.onUpdate?.();
      throw err;
    } finally {
      this.initPromise = null;
    }
  }

  private async recoverAudioContextInternal(): Promise<AudioContext> {
    if (this.audioContextRecoveryInFlight) {
      return this.audioContextRecoveryInFlight;
    }
    const recovery = (async () => {
      const liveStreams = this.detachContextBoundNodesKeepingLiveStreams();
      const mergedPreserved = [...this.preservedStreamsForContextRecovery];
      for (const s of liveStreams) {
        if (!mergedPreserved.some((m) => m.deviceId === s.deviceId)) {
          mergedPreserved.push(s);
        }
      }
      this.preservedStreamsForContextRecovery = mergedPreserved;
      this.ctxStateChangeCleanup?.();
      this.ctxStateChangeCleanup = null;
      this.ctx = null;
      this.audioBackend = 'uninitialized';
      this.clearStaleWorkletTelemetryState();
      this.resetFallbackPerInputAlignmentState();
      return this.ensureAudioContext();
    })();
    this.audioContextRecoveryInFlight = recovery;
    try {
      return await recovery;
    } finally {
      if (this.audioContextRecoveryInFlight === recovery) {
        this.audioContextRecoveryInFlight = null;
      }
    }
  }

  public async reinitializeAudioWorklet(): Promise<{
    ok: boolean;
    backend: AudioRealtimeBackend;
    error?: string;
  }> {
    if (this.disposed) {
      return { ok: false, backend: this.audioBackend, error: 'AudioEngine disposed.' };
    }
    const ctx = await this.ensureAudioContext();
    if (this.workletNode && this.audioBackend === 'audioworklet' && this.workletMayHavePendingTapeSync) {
      await this.syncWorkletTapeToMain(true, 200);
    }
    this.syncTransportPositionToAudioClock();
    this.clearStaleWorkletTelemetryState();
    this.resetFallbackPerInputAlignmentState();
    for (const resolve of this.pendingTapeSyncResolvers.values()) {
      resolve();
    }
    this.pendingTapeSyncResolvers.clear();

    try {
      await this.attachAudioWorkletProcessor(ctx);
      this.recomputeAndPushLatencyCompensation(true);
      this.notifyAllListeners();
      return { ok: true, backend: this.audioBackend };
    } catch (err) {
      if (!this.fallbackProcessorNode) {
        this.attachScriptProcessorFallback(ctx);
      }
      this.recomputeAndPushLatencyCompensation(true);
      this.notifyAllListeners();
      const msg = err instanceof Error ? err.message : String(err ?? 'Error al reinicializar AudioWorklet');
      return { ok: false, backend: this.audioBackend, error: msg };
    }
  }

  public async recoverAudioEngineChain(): Promise<{
    ok: boolean;
    backend: AudioRealtimeBackend;
    sampleRate: number;
    error?: string;
  }> {
    if (this.disposed) {
      return {
        ok: false,
        backend: this.audioBackend,
        sampleRate: this.deviceSampleRate,
        error: 'AudioEngine disposed.',
      };
    }
    try {
      const wasClosedOrErrored =
        !this.ctx ||
        (this.ctx.state as string) === 'closed' ||
        Boolean(this.audioEngineError);
      const ctx = wasClosedOrErrored
        ? await this.recoverAudioContextInternal()
        : await this.ensureAudioContext();
      if (this.audioBackend !== 'audioworklet' || this.workletError) {
        await this.reinitializeAudioWorklet();
      } else {
        this.syncAudioRateStatus(ctx.sampleRate || this.session.sampleRate);
        this.recomputeAndPushLatencyCompensation(true);
      }
      this.notifyAllListeners();
      return {
        ok: true,
        backend: this.audioBackend,
        sampleRate: this.deviceSampleRate,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err ?? 'Error de recuperación de audio');
      return {
        ok: false,
        backend: this.audioBackend,
        sampleRate: this.deviceSampleRate,
        error: msg,
      };
    }
  }

  public async setAudioOutputDevice(
    deviceId: string
  ): Promise<{ ok: boolean; deviceId: string; sinkApplied: boolean; error?: string }> {
    const cleanId = typeof deviceId === 'string' && deviceId.trim().length > 0 ? deviceId.trim() : 'default';
    this.selectedOutputDeviceId = cleanId;
    let sinkApplied = false;
    let error: string | undefined;

    if (this.ctx && (this.ctx.state as string) !== 'closed') {
      const sinkCtx = this.ctx as AudioContext & { setSinkId?: (id: string) => Promise<void> };
      if (typeof sinkCtx.setSinkId === 'function') {
        try {
          await sinkCtx.setSinkId(cleanId === 'default' ? '' : cleanId);
          sinkApplied = true;
        } catch (err) {
          error = err instanceof Error ? err.message : String(err ?? 'No se pudo cambiar la salida');
        }
      }
    }

    this.recomputeAndPushLatencyCompensation(true);
    this.notifyAllListeners();
    return {
      ok: !error,
      deviceId: cleanId,
      sinkApplied,
      ...(error ? { error } : {}),
    };
  }

  public getSelectedOutputDeviceId(): string {
    return this.selectedOutputDeviceId ?? 'default';
  }

  public async reconnectDisconnectedAudioDevices(): Promise<{
    ok: boolean;
    reconnectedDeviceIds: string[];
    failedDeviceIds: string[];
    error?: string;
  }> {
    await this.refreshAudioInputDevices();
    const chCount = Math.min(this.hardwareConfig.controls.channelCount, this.session.mixer.channels.length);
    const explicitSlots = this.getExplicitConfiguredSlotsForActiveMachine(false);
    const needed = new Set<string>();
    for (let i = 0; i < chCount; i++) {
      const ch = this.session.mixer.channels[i];
      if (!ch) continue;
      const isNeeded =
        isExternalChannelInput(ch.inputSelect) ||
        (Boolean(ch.monitorEnabled) && ch.monitorSource === 'input') ||
        Boolean(explicitSlots?.has(i));
      if (!isNeeded) continue;
      const devId = ch.audioInputDeviceId ?? 'default';
      if (devId === 'test-synth') continue;
      const entry = this.deviceStreams.get(devId);
      const tracks = entry?.stream.getAudioTracks?.() ?? [];
      const hasLive = Boolean(
        entry && (tracks.length === 0 || tracks.some((t) => !t.readyState || t.readyState === 'live'))
      );
      if (!hasLive) {
        needed.add(devId);
      }
    }

    const reconnectedDeviceIds: string[] = [];
    const failedDeviceIds: string[] = [];
    let lastError: string | undefined;
    for (const devId of needed) {
      const res = await this.connectAudioInputDevice(devId, true);
      if (res.ok) {
        reconnectedDeviceIds.push(res.deviceId);
      } else {
        failedDeviceIds.push(devId);
        if (res.error) lastError = res.error;
      }
    }
    this.recomputeAndPushLatencyCompensation(true);
    this.notifyAllListeners();
    return {
      ok: failedDeviceIds.length === 0,
      reconnectedDeviceIds,
      failedDeviceIds,
      ...(lastError ? { error: lastError } : {}),
    };
  }

  private async reconfigureAudioContextForSessionRate(targetRate: SessionSampleRate): Promise<void> {
    if (this.initPromise) {
      try {
        await this.initPromise;
      } catch {
        // ignore prior init failure
      }
    }
    if (!this.ctx) {
      this.syncAudioRateStatus();
      this.recomputeAndPushLatencyCompensation(true);
      return;
    }
    const curRate = this.ctx.sampleRate || this.session.sampleRate;
    if (Math.abs(curRate - targetRate) < 0.5) {
      this.workletInputSrcConversions = 0;
      this.workletOutputSrcConversions = 0;
      this.fallbackInputSrcConversions = 0;
      this.fallbackOutputSrcConversions = 0;
      this.resetFallbackPerInputAlignmentState();
      if (this.audioBackend === 'scriptprocessor-fallback' && this.fallbackProcessorNode) {
        try {
          this.fallbackProcessorNode.onaudioprocess = null;
          this.fallbackProcessorNode.disconnect();
        } catch {
          // ignore
        }
        this.fallbackProcessorNode = null;
        this.attachScriptProcessorFallback(this.ctx);
      } else {
        this.postWorkletMessage({ type: 'resetPerformanceStats' });
        this.syncAudioRateStatus(curRate);
      }
      this.recomputeAndPushLatencyCompensation(true);
      return;
    }

    this.syncTransportPositionToAudioClock();

    // Preserve active physical MediaStreams across AudioContext rebuild (only AudioNodes are context-bound)
    const preservedStreams = this.detachContextBoundNodesKeepingLiveStreams();
    this.clearStaleWorkletTelemetryState();
    this.resetFallbackPerInputAlignmentState();

    const oldCtx = this.ctx;
    this.reconfiguringAudioContext = true;
    this.ctxStateChangeCleanup?.();
    this.ctxStateChangeCleanup = null;
    this.ctx = null;
    this.audioBackend = 'uninitialized';
    try {
      await oldCtx.close?.();
    } catch {
      // ignore close errors on minimal mocks
    } finally {
      this.reconfiguringAudioContext = false;
    }

    this.preservedStreamsForContextRecovery = preservedStreams;
    const nextCtx = await this.ensureAudioContext();
    this.workletInputSrcConversions = 0;
    this.workletOutputSrcConversions = 0;
    this.fallbackInputSrcConversions = 0;
    this.fallbackOutputSrcConversions = 0;
    this.rebuildInputRoutingMatrix();
    this.syncAudioRateStatus(nextCtx.sampleRate || targetRate);
    this.recomputeAndPushLatencyCompensation(true);
    this.notifyAllListeners();
  }

  private canCreateAudioContextInEnv(): boolean {
    if (this.options.createAudioContext) return true;
    if (typeof window === 'undefined') return false;
    const w = window as unknown as { AudioContext?: unknown; webkitAudioContext?: unknown };
    return Boolean(w.AudioContext || w.webkitAudioContext);
  }

  private disconnectDeviceStreamEntry(
    deviceId: string,
    entry: {
      deviceId: string;
      stream: MediaStream;
      source: MediaStreamAudioSourceNode;
      splitter: ChannelSplitterNode | null;
      probeSplitter?: ChannelSplitterNode | null;
      probeAnalysers?: AnalyserNode[] | null;
      channelCount: number;
    }
  ): void {
    const trackCleanup = this.deviceStreamTrackCleanups.get(deviceId);
    if (trackCleanup) {
      try {
        trackCleanup();
      } catch {
        // ignore
      }
      this.deviceStreamTrackCleanups.delete(deviceId);
    }
    try {
      entry.probeSplitter?.disconnect();
    } catch {
      // ignore
    }
    entry.probeAnalysers?.forEach((a) => {
      try {
        a.disconnect();
      } catch {
        // ignore
      }
    });
    try {
      entry.splitter?.disconnect();
    } catch {
      // ignore
    }
    try {
      entry.source.disconnect();
    } catch {
      // ignore
    }
    entry.stream.getAudioTracks?.().forEach((t) => {
      try {
        t.stop();
      } catch {
        // ignore
      }
    });
    entry.stream.getTracks?.().forEach((t) => {
      try {
        t.stop();
      } catch {
        // ignore
      }
    });
    this.deviceStreams.delete(deviceId);
    if (this.micStream === entry.stream) {
      const replacement = this.deviceStreams.values().next().value;
      if (replacement) {
        this.micStream = replacement.stream;
        this.micSource = replacement.source;
        this.micSplitter = replacement.splitter;
      } else {
        this.micStream = null;
        this.micSource = null;
        this.micSplitter = null;
      }
    }
    const anyProbeRemaining = Array.from(this.deviceStreams.values()).some((e) =>
      Boolean(e.probeAnalysers && e.probeAnalysers.length > 0)
    );
    if (!anyProbeRemaining && this.probeSinkGain) {
      try {
        this.probeSinkGain.disconnect();
      } catch {
        // ignore
      }
      this.probeSinkGain = null;
    }
    for (let i = 0; i < this.signalObservedPerChannel.length; i++) {
      const slotDev = this.session.mixer.channels[i]?.audioInputDeviceId ?? 'default';
      if (slotDev === deviceId || this.deviceStreams.size === 0) {
        this.signalObservedPerChannel[i] = false;
        this.lastSignalPeakPerChannel[i] = 0;
      }
    }
  }

  private releaseUnusedDeviceStreams(options?: {
    requireActiveExternalChannel?: boolean;
    onlyDeviceIds?: Set<string>;
  }): string[] {
    if (this.deviceStreams.size === 0) return [];
    const chCount = this.hardwareConfig.controls.channelCount;
    const explicitSlots = this.getExplicitConfiguredSlotsForActiveMachine(false);
    const referencedStreamIds = new Set<string>();

    for (let slotIdx = 0; slotIdx < chCount && slotIdx < this.session.mixer.channels.length; slotIdx++) {
      const ch = this.session.mixer.channels[slotIdx];
      if (!ch) continue;
      if (options?.requireActiveExternalChannel) {
        const isSlotActive =
          isExternalChannelInput(ch.inputSelect) ||
          (Boolean(ch.monitorEnabled) && ch.monitorSource === 'input') ||
          Boolean(explicitSlots?.has(slotIdx));
        if (!isSlotActive) continue;
      }
      const resolved = this.resolveSlotStreamAndRoute(slotIdx);
      if (!resolved.isSynth && resolved.streamEntry) {
        referencedStreamIds.add(resolved.streamEntry.deviceId);
      }
    }

    const released: string[] = [];
    for (const [devId, entry] of Array.from(this.deviceStreams.entries())) {
      if (options?.onlyDeviceIds && !options.onlyDeviceIds.has(devId)) continue;
      if (referencedStreamIds.has(devId)) continue;
      if (this.isDeviceStreamActivelyUsed(devId)) continue;
      this.disconnectDeviceStreamEntry(devId, entry);
      released.push(devId);
    }

    if (released.length > 0) {
      this.applyAvailablePhysicalInputsCount(this.recomputeAvailablePhysicalInputs());
    }
    return released;
  }

  public disconnectAudioInputDevice(
    deviceId?: string,
    options?: { force?: boolean }
  ): { ok: boolean; disconnectedDeviceIds: string[]; skippedActiveDeviceIds: string[] } {
    const targets =
      typeof deviceId === 'string' && deviceId.trim().length > 0
        ? [deviceId.trim()]
        : Array.from(this.deviceStreams.keys());
    const disconnectedDeviceIds: string[] = [];
    const skippedActiveDeviceIds: string[] = [];

    for (const targetId of targets) {
      const entry = this.deviceStreams.get(targetId);
      if (!entry) continue;
      if (!options?.force && this.isDeviceStreamActivelyUsed(targetId, { includeMonitoring: true })) {
        skippedActiveDeviceIds.push(targetId);
        continue;
      }
      if (options?.force && this.isDeviceStreamActivelyUsed(targetId, { includeMonitoring: false })) {
        const exactPos = this.getAudioClockPositionMeters();
        this.finalizeActiveRecordingRegion(exactPos);
        if (this.transport.getState() === 'RECORD') {
          this.transport.punchOutToPlay();
          const nextSnap = this.transport.getSnapshot();
          this.session.transport = { ...nextSnap, positionMeters: exactPos };
          this.reAnchorAudioClockForVelocityChange({ ...nextSnap, positionMeters: exactPos });
          this.postWorkletMessage({ type: 'punchOutToPlay' });
        }
      }
      this.disconnectDeviceStreamEntry(targetId, entry);
      disconnectedDeviceIds.push(targetId);
    }

    if (disconnectedDeviceIds.length > 0) {
      this.applyAvailablePhysicalInputsCount(this.recomputeAvailablePhysicalInputs());
      this.rebuildInputRoutingMatrix();
      this.recomputeAndPushLatencyCompensation(true);
      this.onUpdate?.();
    }

    return {
      ok: skippedActiveDeviceIds.length === 0,
      disconnectedDeviceIds,
      skippedActiveDeviceIds,
    };
  }

  private recomputeAvailablePhysicalInputs(): number {
    if (this.deviceStreams.size === 0) {
      return 2;
    }
    let highestCh = 0;
    let liveCount = 0;
    for (const [devId, entry] of Array.from(this.deviceStreams.entries())) {
      const tracks = entry.stream.getAudioTracks?.() ?? [];
      const hasLive =
        tracks.length === 0 ||
        tracks.some((t) => !t.readyState || t.readyState === 'live');
      if (!hasLive) {
        this.disconnectDeviceStreamEntry(devId, entry);
        continue;
      }
      liveCount += 1;
      if (entry.channelCount > highestCh) {
        highestCh = entry.channelCount;
      }
    }
    if (liveCount === 0) {
      return 2;
    }
    return Math.max(1, Math.min(MAX_PHYSICAL_AUDIO_CHANNELS, Math.max(highestCh, liveCount)));
  }

  private applyAvailablePhysicalInputsCount(nextCount: number): void {
    const clamped = Math.max(1, Math.min(MAX_PHYSICAL_AUDIO_CHANNELS, Math.floor(nextCount)));
    this.availablePhysicalInputs = clamped;
    this.kernel?.setAvailablePhysicalInputs(clamped);
    this.postWorkletMessage({
      type: 'availablePhysicalInputs',
      value: clamped,
    });
  }

  private checkAudioCaptureEnvironment(): string | null {
    if (typeof window !== 'undefined' && window.isSecureContext === false) {
      return 'Contexto no seguro (HTTP): el navegador exige HTTPS o localhost para acceder a la placa de audio.';
    }
    if (typeof document !== 'undefined') {
      const docPolicy = document as unknown as {
        permissionsPolicy?: { allowsFeature?: (name: string) => boolean };
        featurePolicy?: { allowsFeature?: (name: string) => boolean };
      };
      const allowedByPolicy =
        docPolicy.permissionsPolicy?.allowsFeature?.('microphone') ??
        docPolicy.featurePolicy?.allowsFeature?.('microphone');
      if (allowedByPolicy === false) {
        return 'Acceso bloqueado por Permissions-Policy del contenedor/iframe (microphone deshabilitado). Abrí la aplicación fuera del iframe restringido o habilitá allow="microphone".';
      }
    }
    return null;
  }

  private isFatalDeviceAccessError(err: unknown): boolean {
    const name =
      err instanceof Error
        ? err.name
        : typeof err === 'object' && err !== null && 'name' in err
          ? String((err as { name?: unknown }).name ?? '')
          : '';
    const msg = err instanceof Error ? err.message : String(err ?? '');
    if (
      name === 'NotAllowedError' ||
      name === 'PermissionDeniedError' ||
      name === 'SecurityError' ||
      name === 'NotFoundError' ||
      name === 'DevicesNotFoundError' ||
      name === 'NotReadableError' ||
      name === 'TrackStartError' ||
      name === 'AbortError'
    ) {
      return true;
    }
    return /permission denied|notallowed|dismissed|security|requested device not found/i.test(msg);
  }

  private isPermissionOrSecurityError(err: unknown): boolean {
    const name =
      err instanceof Error
        ? err.name
        : typeof err === 'object' && err !== null && 'name' in err
          ? String((err as { name?: unknown }).name ?? '')
          : '';
    const msg = err instanceof Error ? err.message : String(err ?? '');
    return (
      name === 'NotAllowedError' ||
      name === 'PermissionDeniedError' ||
      name === 'SecurityError' ||
      /permission denied|notallowed|dismissed|security/i.test(msg)
    );
  }

  private async diagnoseAudioPermissionError(
    err: unknown
  ): Promise<{ message: string; category: AudioDiagnosticCategory }> {
    const envBlock = this.checkAudioCaptureEnvironment();
    if (envBlock) return { message: envBlock, category: 'permission-denied' };

    const name =
      err instanceof Error
        ? err.name
        : typeof err === 'object' && err !== null && 'name' in err
          ? String((err as { name?: unknown }).name ?? '')
          : '';
    const msg = err instanceof Error ? err.message : String(err ?? '');

    if (/permission denied by system/i.test(msg)) {
      this.micPermissionState = 'denied';
      return {
        category: 'permission-denied',
        message:
          'Permiso denegado por el sistema ("Permission denied by system"). Windows/macOS o el contenedor está bloqueando el micrófono para el navegador. En Windows: Configuración → Privacidad y seguridad → Micrófono → activá "Acceso al micrófono" y "Permitir que las aplicaciones de escritorio accedan al micrófono" (en macOS: Ajustes del Sistema → Privacidad y seguridad → Micrófono). Luego recargá la página y volvé a pulsar "Conectar / Detectar Placa".',
      };
    }

    if (this.isPermissionOrSecurityError(err)) {
      const permState = await this.refreshMicPermissionState();

      if (/dismissed/i.test(msg)) {
        return {
          category: 'permission-denied',
          message:
            'Ventana de permiso cerrada sin autorizar el micrófono. Volvé a pulsar "Conectar / Detectar Placa" y elegí "Permitir".',
        };
      }
      if (permState === 'denied' || /permission denied/i.test(msg)) {
        this.micPermissionState = 'denied';
        return {
          category: 'permission-denied',
          message:
            'Permiso de micrófono denegado en el navegador para este sitio. Hacé clic en el icono de candado/permisos junto a la URL, habilitá "Micrófono: Permitir", recargá y volvé a pulsar "Conectar / Detectar Placa".',
        };
      }
      return {
        category: 'permission-denied',
        message: `Acceso al micrófono bloqueado por permisos del navegador o del iframe (${msg || name || 'NotAllowedError'}).`,
      };
    }

    if (
      name === 'NotFoundError' ||
      name === 'DevicesNotFoundError' ||
      /notfound|requested device not found/i.test(msg)
    ) {
      return {
        category: 'no-device',
        message:
          'No se detectó ninguna placa de audio ni micrófono conectado en el sistema operativo. Verificá la conexión USB de la placa.',
      };
    }

    if (name === 'NotReadableError' || name === 'TrackStartError' || name === 'AbortError') {
      return {
        category: 'device-busy',
        message: `La placa de audio está ocupada en modo exclusivo por otra aplicación (DAW/ASIO/llamada) o falló al abrir el driver (${msg || name}). Cerrá los demás programas de audio y reintentá.`,
      };
    }

    if (name === 'OverconstrainedError' || name === 'ConstraintNotSatisfiedError') {
      return {
        category: 'audio-engine-error',
        message: `La placa de audio no aceptó el formato o cantidad de canales solicitados (${msg || name}).`,
      };
    }

    return {
      category: 'audio-engine-error',
      message: msg || 'No se pudo conectar la entrada de micrófono/línea.',
    };
  }

  public clearAudioInputError(): void {
    if (this.audioInputError !== null || this.lastAudioErrorCategory !== 'none') {
      this.audioInputError = null;
      this.lastAudioErrorCategory = 'none';
      this.onUpdate?.();
    }
  }

  public async connectAudioInputDevice(
    deviceId = 'default',
    forceReconnect = false,
    minRequestedChannels = 2
  ): Promise<{ ok: boolean; deviceId: string; channels: number; error?: string }> {
    const targetId = deviceId && deviceId.trim().length > 0 ? deviceId.trim() : 'default';
    if (!forceReconnect) {
      const inflight = this.pendingDeviceConnectPromises.get(targetId);
      if (inflight) {
        return inflight;
      }
    }
    const promise = this.connectAudioInputDeviceImpl(
      targetId,
      forceReconnect,
      minRequestedChannels
    );
    this.pendingDeviceConnectPromises.set(targetId, promise);
    try {
      return await promise;
    } finally {
      if (this.pendingDeviceConnectPromises.get(targetId) === promise) {
        this.pendingDeviceConnectPromises.delete(targetId);
      }
    }
  }

  private attachStreamTrackLifecycleListeners(
    deviceId: string,
    stream: MediaStream,
    track: MediaStreamTrack | undefined,
    labelHint?: string
  ): void {
    const prevCleanup = this.deviceStreamTrackCleanups.get(deviceId);
    if (prevCleanup) {
      try {
        prevCleanup();
      } catch {
        // ignore
      }
      this.deviceStreamTrackCleanups.delete(deviceId);
    }

    const resolvedLabel =
      labelHint ||
      this.enumeratedAudioDevices.find((d) => d.deviceId === deviceId)?.label ||
      sanitizeAudioDeviceLabel(track?.label || '') ||
      deviceId;

    const cleanupCallbacks: Array<() => void> = [];

    if (track && typeof track.addEventListener === 'function') {
      const onEnded = () => {
        this.handleUnexpectedDeviceDisconnect(deviceId, resolvedLabel);
      };
      const onMute = () => {
        this.handleMediaStreamInterrupted(deviceId);
      };
      const onUnmute = () => {
        this.handleMediaStreamResumed(deviceId);
      };
      track.addEventListener('ended', onEnded);
      track.addEventListener('mute', onMute);
      track.addEventListener('unmute', onUnmute);
      cleanupCallbacks.push(() => {
        try {
          track.removeEventListener?.('ended', onEnded);
          track.removeEventListener?.('mute', onMute);
          track.removeEventListener?.('unmute', onUnmute);
        } catch {
          // ignore
        }
      });
    }

    if (typeof stream.addEventListener === 'function') {
      const onRemoveTrack = () => {
        const remaining = stream.getAudioTracks?.() ?? [];
        const hasLive = remaining.some((t) => !t.readyState || t.readyState === 'live');
        if (!hasLive) {
          this.handleUnexpectedDeviceDisconnect(deviceId, resolvedLabel);
        }
      };
      stream.addEventListener('removetrack', onRemoveTrack);
      cleanupCallbacks.push(() => {
        try {
          stream.removeEventListener?.('removetrack', onRemoveTrack);
        } catch {
          // ignore
        }
      });
    }

    if (cleanupCallbacks.length > 0) {
      this.deviceStreamTrackCleanups.set(deviceId, () => {
        for (const fn of cleanupCallbacks) {
          fn();
        }
      });
    }
  }

  private async connectAudioInputDeviceImpl(
    rawTargetId: string,
    forceReconnect = false,
    minRequestedChannels = 2
  ): Promise<{ ok: boolean; deviceId: string; channels: number; error?: string }> {
    let targetId = rawTargetId;
    if (targetId !== 'default' && targetId !== 'test-synth') {
      const canonicalMatch = resolveDeviceInfoFromIdOrAlias(
        this.listAudioInputDevices(),
        targetId
      );
      if (canonicalMatch && !canonicalMatch.isVirtual && canonicalMatch.deviceId !== 'default') {
        targetId = canonicalMatch.deviceId;
      }
    }
    const minChannels = Math.max(2, Math.min(MAX_PHYSICAL_AUDIO_CHANNELS, Math.floor(minRequestedChannels)));
    if (targetId === 'test-synth') {
      this.audioInputError = null;
      this.lastAudioErrorCategory = 'none';
      await this.ensureAudioContext();
      this.rebuildInputRoutingMatrix();
      this.onUpdate?.();
      return { ok: true, deviceId: 'test-synth', channels: 1 };
    }

    const envErr = this.checkAudioCaptureEnvironment();
    if (envErr) {
      this.audioInputError = envErr;
      this.lastAudioErrorCategory = 'permission-denied';
      this.onUpdate?.();
      return {
        ok: false,
        deviceId: targetId,
        channels: this.availablePhysicalInputs,
        error: envErr,
      };
    }

    const md = this.getMediaDevicesApi();
    if (!md?.getUserMedia) {
      const msg =
        'Este navegador o entorno no expone captura de dispositivos de audio (navigator.mediaDevices.getUserMedia no disponible).';
      this.audioInputError = msg;
      this.lastAudioErrorCategory = 'audio-engine-error';
      this.onUpdate?.();
      return {
        ok: false,
        deviceId: targetId,
        channels: this.availablePhysicalInputs,
        error: msg,
      };
    }

    try {
      const ctx = await this.ensureAudioContext();
      let entry = this.deviceStreams.get(targetId);

      if (entry) {
        const tracks = entry.stream.getAudioTracks?.() ?? [];
        const hasLive =
          tracks.length === 0 ||
          tracks.some((t) => !t.readyState || t.readyState === 'live');
        if (!hasLive || (forceReconnect && entry.channelCount < minChannels)) {
          this.disconnectDeviceStreamEntry(targetId, entry);
          entry = undefined;
        }
      }

      if (targetId === 'default') {
        const existingSibling = this.resolveDefaultHardwareAliasTarget(
          typeof entry?.trackSettings?.deviceId === 'string'
            ? entry.trackSettings.deviceId
            : undefined,
          typeof entry?.trackSettings?.groupId === 'string'
            ? entry.trackSettings.groupId
            : undefined,
          entry?.trackLabel
        );
        const existingSiblingEntry = existingSibling
          ? this.deviceStreams.get(existingSibling.deviceId)
          : undefined;
        if (
          existingSibling &&
          existingSiblingEntry &&
          (existingSiblingEntry.channelCount >= 2 ||
            this.isIdentifiedAudioBoxGoDevice(existingSibling.deviceId))
        ) {
          this.migrateDefaultAssignedChannelsToDevice(
            existingSibling.deviceId,
            existingSiblingEntry.channelCount,
            true
          );
          if (entry && entry !== existingSiblingEntry) {
            if (this.micStream === entry.stream) {
              this.micStream = existingSiblingEntry.stream;
              this.micSource = existingSiblingEntry.source;
              this.micSplitter = existingSiblingEntry.splitter;
            }
            this.disconnectDeviceStreamEntry('default', entry);
          }
          entry = existingSiblingEntry;
          this.applyAvailablePhysicalInputsCount(this.recomputeAvailablePhysicalInputs());
          this.audioInputError = null;
          this.lastAudioErrorCategory = 'none';
          this.externalSourceMode = 'microphone';
          this.rebuildInputRoutingMatrix();
          this.onUpdate?.();
          return { ok: true, deviceId: entry.deviceId, channels: entry.channelCount };
        }
      } else if (entry) {
        const targetIsAudioBoxGo = this.isIdentifiedAudioBoxGoDevice(targetId);
        const staleDefault = this.deviceStreams.get('default');
        const defaultAliasTarget = staleDefault
          ? this.resolveDefaultHardwareAliasTarget(
              typeof staleDefault.trackSettings?.deviceId === 'string'
                ? staleDefault.trackSettings.deviceId
                : undefined,
              typeof staleDefault.trackSettings?.groupId === 'string'
                ? staleDefault.trackSettings.groupId
                : undefined,
              staleDefault.trackLabel
            )
          : undefined;
        const matchesSameInterface = defaultAliasTarget?.deviceId === targetId;
        if (staleDefault && matchesSameInterface) {
          this.migrateDefaultAssignedChannelsToDevice(
            targetId,
            entry.channelCount,
            targetIsAudioBoxGo
          );
          if (this.micStream === staleDefault.stream) {
            this.micStream = entry.stream;
            this.micSource = entry.source;
            this.micSplitter = entry.splitter;
          }
          this.disconnectDeviceStreamEntry('default', staleDefault);
        } else if (targetIsAudioBoxGo || matchesSameInterface) {
          this.migrateDefaultAssignedChannelsToDevice(targetId, entry.channelCount, false);
        }
      }

      if (!entry) {
        const baseAudio: MediaTrackConstraints = {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
        };

        const attempts: MediaTrackConstraints[] =
          targetId !== 'default'
            ? [
                { ...baseAudio, deviceId: { exact: targetId }, channelCount: { min: 2, ideal: 16 } },
                { ...baseAudio, deviceId: { exact: targetId }, channelCount: { min: 2, ideal: 8 } },
                { ...baseAudio, deviceId: { exact: targetId }, channelCount: { min: 2, ideal: 4 } },
                { ...baseAudio, deviceId: { exact: targetId }, channelCount: { ideal: 2 } },
                { ...baseAudio, deviceId: { ideal: targetId }, channelCount: { ideal: 2 } },
                { ...baseAudio, deviceId: { ideal: targetId } },
                baseAudio,
              ]
            : [
                { ...baseAudio, channelCount: { min: 2, ideal: 8 } },
                { ...baseAudio, channelCount: { min: 2, ideal: 4 } },
                { ...baseAudio, channelCount: { ideal: 2 } },
                baseAudio,
              ];

        let stream: MediaStream | null = null;
        let lastErr: unknown = null;
        for (const audioConstraint of attempts) {
          try {
            stream = await md.getUserMedia({ audio: audioConstraint });
            break;
          } catch (err) {
            lastErr = err;
            if (this.isFatalDeviceAccessError(err)) {
              break;
            }
          }
        }
        if (!stream) {
          throw lastErr ?? new Error('No se pudo abrir el stream de audio.');
        }

        const track = stream.getAudioTracks?.()?.[0];
        let settings = track?.getSettings?.();
        const caps = track?.getCapabilities?.() as
          | (MediaTrackCapabilities & { channelCount?: { min?: number; max?: number } })
          | undefined;

        if (
          track &&
          typeof track.applyConstraints === 'function' &&
          (typeof settings?.channelCount !== 'number' || settings.channelCount < minChannels) &&
          typeof caps?.channelCount?.max === 'number' &&
          caps.channelCount.max >= 2
        ) {
          const desiredCh = Math.min(MAX_PHYSICAL_AUDIO_CHANNELS, caps.channelCount.max);
          try {
            await track.applyConstraints({
              ...baseAudio,
              channelCount: desiredCh,
            });
            settings = track.getSettings?.() ?? settings;
          } catch {
            try {
              await track.applyConstraints({
                ...baseAudio,
                channelCount: { ideal: desiredCh },
              });
              settings = track.getSettings?.() ?? settings;
            } catch {
              // Ignore if browser rejects post-acquire channelCount update
            }
          }
        }

        const source = ctx.createMediaStreamSource(stream);
        try {
          source.channelCountMode = 'max';
          source.channelInterpretation = 'discrete';
        } catch {
          // Ignore on minimal Web Audio mocks
        }

        const settingsCh =
          typeof settings?.channelCount === 'number' && settings.channelCount > 0
            ? settings.channelCount
            : 0;
        const capsMaxCh =
          typeof caps?.channelCount?.max === 'number' && caps.channelCount.max > 0
            ? caps.channelCount.max
            : 0;
        const sourceCh =
          typeof source.channelCount === 'number' && source.channelCount > 0
            ? source.channelCount
            : 0;

        const rawChannelCount =
          settingsCh > 0
            ? settingsCh
            : capsMaxCh > 0
              ? Math.min(MAX_PHYSICAL_AUDIO_CHANNELS, capsMaxCh)
              : sourceCh > 0
                ? sourceCh
                : 2;
        const channelCount = Math.max(1, Math.min(MAX_PHYSICAL_AUDIO_CHANNELS, Math.floor(rawChannelCount)));

        const splitter =
          typeof ctx.createChannelSplitter === 'function'
            ? ctx.createChannelSplitter(Math.max(2, channelCount))
            : null;
        if (splitter) {
          try {
            splitter.channelInterpretation = 'discrete';
          } catch {
            // Ignore on minimal Web Audio mocks
          }
          source.connect(splitter);
        }

        const listedAtConnect = this.enumeratedAudioDevices.some((d) => d.deviceId === targetId);
        const streamId = this.resolveStreamId(stream, targetId);
        entry = {
          deviceId: targetId,
          stream,
          streamId,
          source,
          splitter,
          probeSplitter: null,
          probeAnalysers: null,
          channelCount,
          listedAtConnect,
          trackLabel: track?.label ?? '',
          trackChannelCount: settingsCh > 0 ? settingsCh : null,
          trackSettings:
            settings && typeof settings === 'object' ? ({ ...settings } as Record<string, unknown>) : null,
          trackCapabilities:
            caps && typeof caps === 'object' ? ({ ...caps } as Record<string, unknown>) : null,
        };
        const priorEntry = this.deviceStreams.get(targetId);
        if (priorEntry) {
          this.disconnectDeviceStreamEntry(targetId, priorEntry);
        }
        this.deviceStreams.set(targetId, entry);
        this.lastKnownChannelCounts.set(targetId, channelCount);
        if (typeof settings?.deviceId === 'string' && settings.deviceId.trim().length > 0) {
          this.lastKnownChannelCounts.set(settings.deviceId.trim(), channelCount);
        }

        const devLabelHint =
          this.enumeratedAudioDevices.find((d) => d.deviceId === targetId)?.label ||
          sanitizeAudioDeviceLabel(track?.label || '') ||
          targetId;
        this.attachStreamTrackLifecycleListeners(targetId, stream, track, devLabelHint);
        this.interruptedDeviceIds.delete(targetId);

        if (!this.micStream) {
          this.micStream = stream;
          this.micSource = source;
          this.micSplitter = splitter;
        }
        this.micPermissionState = 'granted';

        await this.refreshAudioInputDevices();

        // If Windows/macOS 'default' endpoint opened mono (1 ch), resolved to a sibling
        // hardware device already open, or represents an identified AudioBox GO endpoint,
        // unify on that single physical endpoint and never let 'default' + hardware streams coexist.
        if (targetId === 'default') {
          const candidate = this.resolveDefaultHardwareAliasTarget(
            typeof settings?.deviceId === 'string' ? settings.deviceId : undefined,
            typeof settings?.groupId === 'string' ? settings.groupId : undefined,
            track?.label
          );

          if (candidate) {
            const existingCandidate = this.deviceStreams.get(candidate.deviceId);
            const shouldUpgradeMono = entry.channelCount === 1;
            const shouldReuseExistingHardwareStream = Boolean(
              existingCandidate && existingCandidate.channelCount >= 2
            );
            const isAudioBoxGoCandidate = this.isIdentifiedAudioBoxGoDevice(candidate.deviceId);
            if (shouldUpgradeMono || shouldReuseExistingHardwareStream || isAudioBoxGoCandidate) {
              if (!existingCandidate || existingCandidate.channelCount < 2) {
                await this.connectAudioInputDevice(candidate.deviceId, true, minChannels);
              }
              const realEntry = this.deviceStreams.get(candidate.deviceId);
              if (realEntry && (realEntry.channelCount >= 2 || shouldUpgradeMono || isAudioBoxGoCandidate)) {
                this.migrateDefaultAssignedChannelsToDevice(
                  candidate.deviceId,
                  realEntry.channelCount,
                  true
                );
                if (this.micStream === entry.stream) {
                  this.micStream = realEntry.stream;
                  this.micSource = realEntry.source;
                  this.micSplitter = realEntry.splitter;
                }
                this.disconnectDeviceStreamEntry('default', entry);
                entry = realEntry;
              }
            }
          }
        } else {
          const targetIsAudioBoxGo = this.isIdentifiedAudioBoxGoDevice(targetId);
          const staleDefault = this.deviceStreams.get('default');
          const defaultAliasTarget = staleDefault
            ? this.resolveDefaultHardwareAliasTarget(
                typeof staleDefault.trackSettings?.deviceId === 'string'
                  ? staleDefault.trackSettings.deviceId
                  : undefined,
                typeof staleDefault.trackSettings?.groupId === 'string'
                  ? staleDefault.trackSettings.groupId
                  : undefined,
                staleDefault.trackLabel
              )
            : undefined;
          const matchesSameInterface = defaultAliasTarget?.deviceId === targetId;
          if (staleDefault && matchesSameInterface && (staleDefault.channelCount === 1 || targetIsAudioBoxGo || defaultAliasTarget?.deviceId === targetId)) {
            this.migrateDefaultAssignedChannelsToDevice(
              targetId,
              entry.channelCount,
              targetIsAudioBoxGo
            );
            if (this.micStream === staleDefault.stream) {
              this.micStream = entry.stream;
              this.micSource = entry.source;
              this.micSplitter = entry.splitter;
            }
            this.disconnectDeviceStreamEntry('default', staleDefault);
          } else if (targetIsAudioBoxGo || matchesSameInterface) {
            this.migrateDefaultAssignedChannelsToDevice(targetId, entry.channelCount, false);
          }
        }

        this.applyAvailablePhysicalInputsCount(this.recomputeAvailablePhysicalInputs());
      }

      if (Math.abs((ctx.sampleRate || this.deviceSampleRate) - this.deviceSampleRate) >= 0.5) {
        await this.handleObservedAudioContextRateChange(ctx);
      }
      this.audioInputError = null;
      this.lastAudioErrorCategory = 'none';
      this.externalSourceMode = 'microphone';
      this.rebuildInputRoutingMatrix();
      this.recomputeAndPushLatencyCompensation(true);
      this.onUpdate?.();
      return { ok: true, deviceId: entry.deviceId, channels: entry.channelCount };
    } catch (err) {
      if (this.audioEngineError && this.lastAudioErrorCategory === 'audio-engine-error') {
        this.audioInputError = this.audioEngineError;
        this.onUpdate?.();
        return {
          ok: false,
          deviceId: targetId,
          channels: this.availablePhysicalInputs,
          error: this.audioEngineError,
        };
      }
      const diag = await this.diagnoseAudioPermissionError(err);
      this.audioInputError = diag.message;
      this.lastAudioErrorCategory = diag.category;
      this.onUpdate?.();
      return {
        ok: false,
        deviceId: targetId,
        channels: this.availablePhysicalInputs,
        error: diag.message,
      };
    }
  }

  public async connectMicrophone(): Promise<{ ok: boolean; channels: number; error?: string }> {
    this.audioInputError = null;
    await this.ensureAudioInputDevices();

    const activeNonDefault = Array.from(
      new Set(
        this.session.mixer.channels
          .map((c) => c.audioInputDeviceId ?? 'default')
          .filter((id) => id !== 'default' && id !== 'test-synth')
      )
    );
    const hasInitialDefaultChannels = this.session.mixer.channels.some(
      (c, idx) =>
        (c.audioInputDeviceId ?? 'default') === 'default' &&
        !this.explicitlyBoundDefaultChannels.has(idx)
    );
    const preferredHardwareSibling = hasInitialDefaultChannels
      ? this.resolveDefaultHardwareAliasTarget()
      : undefined;

    if (activeNonDefault.length > 0 || preferredHardwareSibling) {
      const targetDevices = Array.from(
        new Set([
          ...activeNonDefault,
          ...(preferredHardwareSibling ? [preferredHardwareSibling.deviceId] : []),
        ])
      );
      let firstOkChannels = 0;
      let lastError: string | undefined;
      for (const devId of targetDevices) {
        const res = await this.connectAudioInputDevice(devId, true);
        if (res.ok) {
          firstOkChannels = Math.max(firstOkChannels, res.channels);
        } else if (res.error) {
          lastError = res.error;
          if (this.lastAudioErrorCategory === 'permission-denied') {
            return {
              ok: false,
              channels: this.availablePhysicalInputs,
              error: res.error,
            };
          }
        }
      }
      if (firstOkChannels > 0) {
        return {
          ok: true,
          channels: Math.max(firstOkChannels, this.availablePhysicalInputs),
          error: lastError,
        };
      }
      if (lastError) {
        return {
          ok: false,
          channels: this.availablePhysicalInputs,
          error: lastError,
        };
      }
    }

    const res = await this.connectAudioInputDevice('default', true);
    if (!res.ok) {
      return {
        ok: false,
        channels: this.availablePhysicalInputs,
        error: res.error,
      };
    }
    return {
      ok: res.ok,
      channels: Math.max(res.channels, this.availablePhysicalInputs),
      error: res.error,
    };
  }

  public async setChannelAudioInput(
    channelIndex: number,
    deviceId: string,
    inputChannel: number
  ): Promise<{ ok: boolean; error?: string }> {
    const chCount = this.hardwareConfig.controls.channelCount;
    if (channelIndex < 0 || channelIndex >= chCount) {
      return { ok: false, error: 'Índice de canal inválido.' };
    }
    const clampedInput = Math.max(1, Math.min(MAX_PHYSICAL_AUDIO_CHANNELS, Math.floor(inputChannel)));
    const normalizedDevice = deviceId && deviceId.trim().length > 0 ? deviceId.trim() : 'default';

    let targetDeviceForStream = normalizedDevice;
    if (targetDeviceForStream === 'default') {
      const directDefault = this.deviceStreams.get('default');
      const sibling = this.resolveDefaultHardwareAliasTarget(
        typeof directDefault?.trackSettings?.deviceId === 'string'
          ? directDefault.trackSettings.deviceId
          : undefined,
        typeof directDefault?.trackSettings?.groupId === 'string'
          ? directDefault.trackSettings.groupId
          : undefined,
        directDefault?.trackLabel
      );
      const siblingEntry = sibling ? this.deviceStreams.get(sibling.deviceId) : undefined;
      if (
        sibling &&
        (this.isIdentifiedAudioBoxGoDevice(sibling.deviceId) ||
          (siblingEntry && siblingEntry.channelCount >= clampedInput))
      ) {
        targetDeviceForStream = sibling.deviceId;
        this.explicitlyBoundDefaultChannels.delete(channelIndex);
      } else {
        this.explicitlyBoundDefaultChannels.add(channelIndex);
      }
    } else {
      this.explicitlyBoundDefaultChannels.delete(channelIndex);
      if (targetDeviceForStream !== 'test-synth') {
        const canonicalMatch = resolveDeviceInfoFromIdOrAlias(
          this.listAudioInputDevices(),
          targetDeviceForStream
        );
        if (canonicalMatch && !canonicalMatch.isVirtual && canonicalMatch.deviceId !== 'default') {
          targetDeviceForStream = canonicalMatch.deviceId;
        }
      }
    }

    const prev = this.session.mixer.channels[channelIndex];
    const prevResolvedStreamDevId = this.resolveSlotStreamAndRoute(channelIndex).streamEntry?.deviceId;
    const wasExplicitDefault = this.explicitlyBoundDefaultChannels.has(channelIndex);
    const wasSlotActivelyRecording = this.isSlotActivelyRecording(channelIndex);
    const hadLiveProtectedCapture =
      this.isSlotActivelyMonitoringOrRecording(channelIndex) &&
      Boolean(prevResolvedStreamDevId && this.deviceStreams.has(prevResolvedStreamDevId));
    const isRealDeviceSwitch =
      targetDeviceForStream !== prev.audioInputDeviceId &&
      targetDeviceForStream !== prevResolvedStreamDevId;
    const next: ChannelMixerState = {
      ...prev,
      audioInputDeviceId: targetDeviceForStream,
      audioInputChannel: clampedInput,
    };
    this.session.mixer.channels[channelIndex] = next;
    this.getExplicitConfiguredSlotsForActiveMachine(true)!.add(channelIndex);
    this.kernel?.setChannelState(channelIndex, next);
    this.postWorkletMessage({ type: 'channel', index: channelIndex, params: { ...next } });

    // Sync assigned physical input back to machine-specific extensions so UI knobs/updates never revert it
    this.syncChannelAudioInputToMachineExtension(channelIndex, targetDeviceForStream, clampedInput);

    if (targetDeviceForStream !== 'test-synth') {
      const existingEntry = this.deviceStreams.get(targetDeviceForStream);
      if (this.isIdentifiedAudioBoxGoDevice(targetDeviceForStream)) {
        this.migrateDefaultAssignedChannelsToDevice(
          targetDeviceForStream,
          existingEntry?.channelCount ?? this.lastKnownChannelCounts.get(targetDeviceForStream),
          false
        );
      }
      if (!this.deviceStreams.size && clampedInput > this.availablePhysicalInputs) {
        this.setAvailablePhysicalInputs(clampedInput);
      }
      const md = this.getMediaDevicesApi();
      if (md?.getUserMedia && (!existingEntry || existingEntry.channelCount < clampedInput)) {
        const res = await this.connectAudioInputDevice(
          targetDeviceForStream,
          Boolean(existingEntry),
          Math.max(2, clampedInput)
        );
        if (!res.ok) {
          if (hadLiveProtectedCapture && targetDeviceForStream !== prev.audioInputDeviceId) {
            this.session.mixer.channels[channelIndex] = prev;
            if (wasExplicitDefault) {
              this.explicitlyBoundDefaultChannels.add(channelIndex);
            } else {
              this.explicitlyBoundDefaultChannels.delete(channelIndex);
            }
            this.kernel?.setChannelState(channelIndex, prev);
            this.postWorkletMessage({ type: 'channel', index: channelIndex, params: { ...prev } });
            this.syncChannelAudioInputToMachineExtension(
              channelIndex,
              prev.audioInputDeviceId ?? 'default',
              prev.audioInputChannel ?? 1
            );
          }
          this.rebuildInputRoutingMatrix();
          this.onUpdate?.();
          return { ok: false, error: res.error };
        }
      } else {
        this.externalSourceMode = 'microphone';
      }
    } else if (this.canCreateAudioContextInEnv()) {
      this.audioInputError = null;
      await this.ensureAudioContext();
    }

    // If this slot was actively recording on a different physical/virtual device and switched cleanly,
    // commit the completed region up to the exact audio clock position and continue on the new device
    // with freshly computed compensation so neither takes overwrite each other nor inherit stale latency.
    if (wasSlotActivelyRecording && isRealDeviceSwitch) {
      const exactSplitMeters = this.getAudioClockPositionMeters();
      const hadActiveRecordRegion = this.activeRecordStartMeters !== null && this.activeRecordTracks.length > 0;
      const savedActiveTracks = [...this.activeRecordTracks];
      const savedActiveGen = this.activeRecordGen;
      const savedFostexLiveMask = this.activeFostexLiveTrackStartMeters.map((m) => m !== null);
      const savedYamahaLiveMask = this.activeYamahaLiveTrackStartMeters.map((m) => m !== null);
      const savedFostexStates =
        this.hardwareConfig.controls.hasTrackRecStateMachine && this.session.trackRecStates
          ? ([...this.session.trackRecStates] as [
              TrackRecordState,
              TrackRecordState,
              TrackRecordState,
              TrackRecordState,
            ])
          : null;
      const savedClarionPunch =
        this.hardwareConfig.identity.machineId === 'clarion-5500' &&
        Boolean(this.session.machineExtensions?.['clarion-5500']?.xd5500?.punchInArmed);
      const savedCutecPunch =
        this.hardwareConfig.identity.machineId === 'cutec-mr402' &&
        Boolean(this.session.machineExtensions?.['cutec-mr402']?.remotePunchActive);

      this.finalizeActiveRecordingRegion(exactSplitMeters);

      if (hadActiveRecordRegion) {
        this.activeRecordStartMeters = exactSplitMeters;
        this.activeRecordTracks = savedActiveTracks;
        this.activeRecordGen = savedActiveGen + 1;
      }
      if (savedFostexStates) {
        for (let t = 0; t < 4; t++) {
          if (savedFostexLiveMask[t]) {
            this.activeFostexLiveTrackStartMeters[t] = exactSplitMeters;
          }
        }
        this.session.trackRecStates = savedFostexStates;
        this.kernel?.setFostexTrackRecStates(savedFostexStates);
        this.postWorkletMessage({ type: 'fostexTrackRecStates', states: [...savedFostexStates] });
      }
      for (let t = 0; t < 4; t++) {
        if (savedYamahaLiveMask[t]) {
          this.activeYamahaLiveTrackStartMeters[t] = exactSplitMeters;
        }
      }
      if (savedClarionPunch) {
        const clarionExt = this.getClarion5500Extension();
        const restored = normalizeClarion5500SystemSessionExtension({
          ...clarionExt,
          xd5500: { ...clarionExt.xd5500, punchInArmed: true },
        });
        this.session.machineExtensions = {
          ...(this.session.machineExtensions ?? {}),
          'clarion-5500': restored,
        };
        this.kernel?.applyClarion5500Extension(restored);
        this.postWorkletMessage({ type: 'clarion5500Extension', extension: restored });
      }
      if (savedCutecPunch) {
        const cutecExt = this.getCutecMr402Extension();
        const restored = normalizeCutecMr402SystemSessionExtension({
          ...cutecExt,
          remotePunchActive: true,
        });
        this.session.machineExtensions = {
          ...(this.session.machineExtensions ?? {}),
          'cutec-mr402': restored,
        };
        this.kernel?.applyCutecMr402Extension(restored);
        this.postWorkletMessage({ type: 'cutecMr402Extension', extension: restored });
      }

      // Release previous unused device stream before recomputing compensation for the new active device
      const candidateCleanupIds = new Set<string>(['default']);
      if (prevResolvedStreamDevId) {
        candidateCleanupIds.add(prevResolvedStreamDevId);
      }
      this.releaseUnusedDeviceStreams({ onlyDeviceIds: candidateCleanupIds });

      this.activeTakeLockedRecordCompSamples = null;
      this.deferredMidTakeLatencyRecalc = false;
      this.allowCompensationUpdateDuringTake = true;
      try {
        this.rebuildInputRoutingMatrix();
        const updatedPlan = this.recomputeAndPushLatencyCompensation(true);
        this.activeTakeLockedRecordCompSamples = updatedPlan.recordCompensationSamples;
      } finally {
        this.allowCompensationUpdateDuringTake = false;
      }
      this.onUpdate?.();
      return { ok: true };
    }

    // Release any previous device stream ('default' or explicit hardware) left with 0 referencing channels
    const candidateCleanupIds = new Set<string>(['default']);
    if (prevResolvedStreamDevId) {
      candidateCleanupIds.add(prevResolvedStreamDevId);
    }
    this.releaseUnusedDeviceStreams({ onlyDeviceIds: candidateCleanupIds });

    this.rebuildInputRoutingMatrix();
    this.recomputeAndPushLatencyCompensation(true);
    this.onUpdate?.();
    return { ok: true };
  }

  public async setExternalSourceMode(mode: 'microphone' | 'test-synth'): Promise<void> {
    this.externalSourceMode = mode;
    if (mode === 'test-synth') {
      await this.ensureAudioContext();
      this.applyAvailablePhysicalInputsCount(1);
    } else {
      this.applyAvailablePhysicalInputsCount(this.recomputeAvailablePhysicalInputs());
    }
    this.rebuildInputRoutingMatrix();
    this.onUpdate?.();
  }

  public async triggerTestSynthNote(freqHz: number, durationSec = 0.4): Promise<void> {
    const ctx = await this.ensureAudioContext();
    const synthGain = this.testSynthGain ?? this.ensureTestSynthGain();
    if (!synthGain) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const osc2 = ctx.createOscillator();
    const filter = ctx.createBiquadFilter();
    const env = ctx.createGain();

    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(freqHz, now);
    osc2.type = 'triangle';
    osc2.frequency.setValueAtTime(freqHz * 1.003, now);

    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(2200, now);
    filter.frequency.exponentialRampToValueAtTime(480, now + durationSec);

    env.gain.setValueAtTime(0.001, now);
    env.gain.linearRampToValueAtTime(0.55, now + 0.012);
    env.gain.exponentialRampToValueAtTime(0.001, now + durationSec);

    osc.connect(filter);
    osc2.connect(filter);
    filter.connect(env);
    env.connect(synthGain);
    osc.start(now);
    osc2.start(now);
    osc.stop(now + durationSec + 0.02);
    osc2.stop(now + durationSec + 0.02);
  }

  public getSnapshot(): EngineUiSnapshot {
    const tSnap = this.syncTransportSlot();
    const activeTelemetry = this.getActiveTelemetrySnapshot();
    const compat = this.getCassetteCompatibilityAnalysis();
    return {
      session: this.session,
      cassette: this.cassette,
      secondaryCassette: this.secondaryCassette,
      reelGeometry: this.syncReelGeometrySlot(tSnap),
      trackSignalActivity: this.trackSignalActivity,
      telemetry: activeTelemetry,
      availablePhysicalInputs: this.availablePhysicalInputs,
      externalSourceMode: this.externalSourceMode,
      micConnected: this.micStream !== null || this.deviceStreams.size > 0,
      micPermissionState: this.micPermissionState,
      audioInputDevices: this.listAudioInputDevices(),
      hasEnumeratedAudioDevices: this.hasEnumeratedDeviceLabels,
      pedalArmed: true,
      auxReturnGain: this.auxReturnGainState,
      auxLoopback: this.auxLoopbackState,
      phonesLevel: this.phonesLevelState,
      accessInserts: this.accessInsertsState.slice(0, this.hardwareConfig.controls.channelCount),
      universalRouting: this.ensureUniversalRouting(),
      machineProfile: this.hardwareConfig.capabilities,
      hardwareConfig: this.hardwareConfig,
      signalArchitecture: this.getSignalArchitecture(),
      cassetteCompatibility: compat,
      transferAvailability: compat.availableTransfers as TransferProcedureAvailability[],
      experimentalLabConfig: this.experimentalLabConfig,
      headCouplerSnapshot: this.getHeadCouplerSnapshot(),
      automation: this.getAutomationState(),
      realtimeMixdown: this.getRealtimeMixdownStatus(),
      audioBackend: this.audioBackend,
      deviceSampleRate: this.deviceSampleRate,
      projectSampleRate: this.session.sampleRate,
      srcActive: this.srcActive,
      sampleRateMismatchWarning: this.sampleRateMismatchWarning,
      pcmBitDepth: PROJECT_PCM_BIT_DEPTH,
      workletError: this.workletError,
      audioInputError: this.audioInputError,
      loop: this.getNormalizedSessionLoop(),
      loopError: this.loopError,
      availableMaterialMeters: this.getAvailableMaterialMeters(),
      performanceProfile: this.performanceProfileState,
      performanceInstrumentationEnabled: this.performanceInstrumentationEnabled,
      performanceStats: this.getPerformanceStats(),
    };
  }

  private isPermanentReferenceProtected(): boolean {
    return Boolean(this.cassette?.isPermanentReference);
  }

  private isPrimaryTapeWriteProtected(): boolean {
    return Boolean(
      this.cassette?.isPermanentReference || this.cassette?.shellState?.writeProtected
    );
  }

  private isSecondaryTapeWriteProtected(): boolean {
    return Boolean(
      this.secondaryCassette?.isPermanentReference ||
        this.secondaryCassette?.shellState?.writeProtected
    );
  }

  private getEffectiveCassetteBiasOffset(
    cassette: CassetteState = this.cassette,
    machineNominalBias = 0.5
  ): number {
    const profile = TAPE_PROFILES[cassette.formulationId] ?? TAPE_PROFILES['tdk-sa'];
    const optimal = profile.optimalBias.value;
    const recordedBias = cassette.recordedBiasTrim ?? optimal;
    return Math.max(0.05, Math.min(0.95, machineNominalBias + (recordedBias - optimal)));
  }

  private syncClarionSecondaryExtensionId(): void {
    if (
      this.hardwareConfig.identity.machineId !== 'clarion-5500' ||
      !this.secondaryCassette
    ) {
      return;
    }
    const prev = this.getClarion5500Extension();
    if (prev.secondaryCassetteId === this.secondaryCassette.id) return;
    this.session.machineExtensions = {
      ...(this.session.machineExtensions ?? {}),
      'clarion-5500': {
        ...prev,
        secondaryCassetteId: this.secondaryCassette.id,
      },
    };
  }

  private getPermanentReferenceWriteBlockError(): string {
    return 'Cinta de referencia permanente protegida contra borrado, grabación o modificación. Duplicá como copia editable para modificar.';
  }

  private getPrimaryTapeWriteBlockError(): string {
    if (this.cassette?.isPermanentReference) {
      return this.getPermanentReferenceWriteBlockError();
    }
    return 'Cassette protegido contra escritura (lengüeta física de protección activa). Desactivá la protección o usá otro cassette para grabar.';
  }

  private getActiveMachineNrSystemForCompatibility(): PortastudioHardwareConfig['noiseReduction']['system'] {
    if (this.hardwareConfig.noiseReduction.system === 'dbx-type-ii') {
      return this.session.mixer.dbxGlobalEnabled ? 'dbx-type-ii' : 'none';
    }
    if (this.hardwareConfig.noiseReduction.system === 'dolby-c') {
      return this.session.mixer.dolbyCServiceBypass ? 'none' : 'dolby-c';
    }
    if (this.hardwareConfig.noiseReduction.system === 'dolby-b') {
      return this.isDolbyBEnabled() ? 'dolby-b' : 'none';
    }
    if (this.hardwareConfig.noiseReduction.system === 'dolby-b-c') {
      const m0 = this.getYamahaTrackDolbyMode(0);
      if (m0 === 'dolby-c') return 'dolby-c';
      if (m0 === 'dolby-b') return 'dolby-b';
      return 'none';
    }
    return 'none';
  }

  private getHeadCouplingPayload(): {
    cassette: CassetteState;
    activeMachineSpeedMps: number;
    experimentalLab: ExperimentalLabConfig;
  } {
    return {
      cassette: this.cassette,
      activeMachineSpeedMps: this.getActiveNominalSpeedMetersPerSec(),
      experimentalLab: this.experimentalLabConfig,
    };
  }

  private syncPreviewHeadCoupler(): void {
    this.previewHeadCoupler.configure({
      cassette: this.cassette,
      hardwareConfig: this.hardwareConfig,
      activeMachineSpeedMps: this.getActiveNominalSpeedMetersPerSec(),
      experimentalLab: this.experimentalLabConfig,
    });
  }

  private pushHeadCouplingToBackends(): void {
    this.syncPreviewHeadCoupler();
    const payload = this.getHeadCouplingPayload();
    this.kernel?.configureHeadCoupling(payload);
    const s = this.workletSyncedState;
    if (
      s &&
      s.workletNode === this.workletNode &&
      s.headCouplingCassetteRef === payload.cassette &&
      s.headCouplingSpeedMps === payload.activeMachineSpeedMps &&
      s.headCouplingLabRef === payload.experimentalLab
    ) {
      return;
    }
    this.postWorkletMessage({ type: 'headCoupling', ...payload });
  }

  public getHeadCouplerSnapshot(): PhysicalHeadCouplerSnapshot {
    return this.previewHeadCoupler.getSnapshot();
  }

  public getExperimentalLabConfig(): ExperimentalLabConfig {
    return this.experimentalLabConfig;
  }

  public setExperimentalLabConfig(patch: Partial<ExperimentalLabConfig>): ExperimentalLabConfig {
    this.experimentalLabConfig = sanitizeExperimentalLabConfig({
      ...this.experimentalLabConfig,
      ...patch,
    });
    this.pushHeadCouplingToBackends();
    this.persistCurrentWorkspaceToCase();
    this.notifyAllListeners();
    return this.experimentalLabConfig;
  }

  public analyzeCassetteBundleCompatibility(bundle: StoredCassetteBundle): TapeCompatibilityAnalysis {
    return analyzeTapeCompatibility(bundle.state, this.hardwareConfig, {
      activeMachineSpeedIps: this.transport.getTapeSpeedIps(),
      activeMachineNrSystem: this.getActiveMachineNrSystemForCompatibility(),
      experimentalLab: this.experimentalLabConfig,
    });
  }

  public getCassetteCompatibilityAnalysis(): TapeCompatibilityAnalysis {
    return analyzeTapeCompatibility(this.cassette, this.hardwareConfig, {
      activeMachineSpeedIps: this.transport.getTapeSpeedIps(),
      activeMachineNrSystem: this.getActiveMachineNrSystemForCompatibility(),
      experimentalLab: this.experimentalLabConfig,
    });
  }

  public getTransferAvailability(): TransferProcedureAvailability[] {
    return [...this.getCassetteCompatibilityAnalysis().availableTransfers];
  }

  public createPermanentReferenceCassetteBundle(sourceMachineId?: MachineId): StoredCassetteBundle {
    const requestedId = sourceMachineId ?? CANONICAL_PERMANENT_REFERENCE_MACHINE_ID;
    const resolved = this.caseHost.resolveMachine(requestedId);
    const refCfg = resolved.hardwareConfig;
    const isCanonical = refCfg.identity.machineId === CANONICAL_PERMANENT_REFERENCE_MACHINE_ID;

    if (isCanonical) {
      const cachedCanonical = this.caseHost.getPermanentReferenceBundle();
      if (cachedCanonical) {
        return cachedCanonical;
      }
    }

    const sampleRate = PROJECT_SAMPLE_RATE;
    const stems = generateDemoFourTrackSession(sampleRate);
    const trackCount = refCfg.controls.trackCount;
    const speedMps = refCfg.cassette.defaultFormatSpec.nominalSpeedMetersPerSec;
    const isYamaha = refCfg.identity.machineId === 'yamaha-mt44';
    const isClarion = refCfg.identity.machineId === 'clarion-5500';
    const isFostexX15 = refCfg.identity.machineId === 'fostex-x15';
    const isCutec = refCfg.identity.machineId === 'cutec-mr402';

    const refCassetteBase = createCassetteState({
      id: isCanonical
        ? 'cas-ref-permanent-1982-tascam-246'
        : `cas-ref-permanent-1982-${refCfg.identity.machineId}`,
      label: `REFERENCIA PERMANENTE 1982 · ${refCfg.identity.shortName}`,
      formulationId: 'tdk-sa',
      lengthCode: refCfg.cassette.defaultLengthCode,
      hardwareConfig: refCfg,
    });

    const refNr: PortastudioHardwareConfig['noiseReduction']['system'] =
      refCfg.noiseReduction.system === 'dbx-type-ii' && refCfg.noiseReduction.enabledByDefault
        ? 'dbx-type-ii'
        : refCfg.noiseReduction.system === 'dolby-c'
        ? 'dolby-c'
        : refCfg.noiseReduction.system === 'dolby-b' && refCfg.noiseReduction.enabledByDefault
        ? 'dolby-b'
        : refCfg.noiseReduction.system === 'dolby-b-c'
        ? 'dolby-b'
        : 'none';

    const refCassette: CassetteState = {
      ...refCassetteBase,
      isPermanentReference: true,
      referenceMaterialId: isCanonical
        ? CANONICAL_PERMANENT_REFERENCE_MATERIAL_ID
        : `case-ref-1982-${refCfg.identity.machineId}-4track`,
      recordedSpeedIps: refCfg.tapeSpeed.nominalSpeedIps,
      recordedSpeedMetersPerSec: speedMps,
      recordedOrientation: refCfg.cassette.defaultFormatSpec.unidirectional
        ? 'unidirectional-forward'
        : 'bidirectional',
      recordedPhysicalDistribution: buildRecordedPhysicalDistribution(
        refCassetteBase.format,
        trackCount,
        CANONICAL_PERMANENT_REFERENCE_INSTRUMENTS
      ),
      recordedNrSystem: refNr,
      recordedEqMicroseconds: refCfg.heads.tapeEqMicroseconds.value,
      recordedAzimuthDeg: 0,
      recordedTrackCount: trackCount,
      recordedFormulationId: 'tdk-sa',
      recordedBiasTrim: 0.5,
      recordedCalibrationTrimDb: 0,
      sourceMachineLabel: refCfg.identity.shortName,
      history: {
        entries: [
          ...refCassetteBase.history.entries,
          {
            id: `hist-ref-origin-${refCfg.identity.machineId}`,
            timestampIso: new Date().toISOString(),
            kind: 'recorded',
            tracks: [1, 2, 3, 4].slice(0, trackCount),
            startMeters: 0,
            endMeters: nominalSecondsToMeters(stems[0].length / sampleRate, speedMps),
            description:
              'Material musical original sintetizado en C.A.S.E. (demoStems.ts: Pista 1 Batería, Pista 2 Bajo, Pista 3 Rhodes, Pista 4 Sintetizador) e impreso sobre la cadena analógica de referencia.',
          },
        ],
      },
    };

    const refTape = new SparseTapeMedium(
      refCassette.totalLengthMeters,
      speedMps,
      sampleRate,
      trackCount
    );

    const activeStemCount = Math.min(4, trackCount);
    for (let ch = 0; ch < activeStemCount; ch++) {
      let encoder: { processSample: (x: number) => number } | null = null;
      if (refNr === 'dbx-type-ii') {
        encoder = new DbxTypeIIEncoder(sampleRate);
      } else if (refNr === 'dolby-c') {
        encoder = new DolbyCEncoder(sampleRate);
      } else if (refNr === 'dolby-b') {
        if (isYamaha) {
          const mtCh = new Mt44DolbyNe652Channel(sampleRate);
          mtCh.setMode('dolby-b');
          encoder = { processSample: (x: number) => mtCh.processEncodeSample(x) };
        } else if (isFostexX15) {
          encoder = new DolbyBEncoder(sampleRate, FOSTEX_X15_DOLBY_B_CONFIG);
        } else {
          encoder = new DolbyBEncoder(sampleRate);
        }
      }

      const preamp = !isYamaha ? createChannelPreamp(sampleRate, refCfg.preamp) : null;
      preamp?.setTrimDb(0, true);
      const eq246 =
        !isYamaha && refCfg.equalizer.circuitModel === 'tascam-246'
          ? new ParametricEq246(sampleRate, refCfg.equalizer)
          : null;
      eq246?.update(250, 0, 3000, 0, true);

      const mtTape = isYamaha ? new Mt44MagneticTapeChannel(sampleRate, ch) : null;
      if (mtTape) {
        mtTape.configureCassetteProfile('tdk-sa', 0.5, 1.0);
      }
      const tapeStage = isYamaha ? null : new MagneticTapeStage(sampleRate, refCfg.tapeStage, ch);
      tapeStage?.configure('tdk-sa', 0.5, 1.0, isClarion || isFostexX15 || isCutec ? 70 : undefined);
      if (isFostexX15) {
        tapeStage?.setTapeSpeedRatio(0.5);
      }
      const teac144RecHead =
        refCfg.identity.machineId === 'teac-144'
          ? new Teac144RecordHeadStage(sampleRate, this.buildTeac144HeadStageParams(refCfg))
          : null;
      const tascam244RecHead =
        refCfg.identity.machineId === 'tascam-244'
          ? new Tascam244RecordHeadStage(sampleRate, this.buildTascam244HeadStageParams(refCfg))
          : null;
      const fostex250RecHead =
        refCfg.identity.machineId === 'fostex-250'
          ? new Fostex250RecordHeadStage(sampleRate, this.buildFostex250HeadStageParams(refCfg))
          : null;
      const yamahaMt44RecHead =
        refCfg.identity.machineId === 'yamaha-mt44'
          ? new YamahaMt44RecordHeadStage(sampleRate, this.buildYamahaMt44HeadStageParams(refCfg))
          : null;
      const cutecMr402RecHead =
        refCfg.identity.machineId === 'cutec-mr402'
          ? new CutecMr402RecordHeadStage(sampleRate, this.buildCutecMr402HeadStageParams(refCfg))
          : null;
      const clarionXd5500RecHead =
        refCfg.identity.machineId === 'clarion-5500'
          ? new ClarionXd5500RecordHeadStage(sampleRate, this.buildClarionXd5500HeadStageParams(refCfg))
          : null;

      const src = stems[ch];
      const dst = new Float32Array(src.length);
      for (let i = 0; i < src.length; i++) {
        const nominal = src[i] * NOMINAL_0VU_INTERNAL;
        const preamped = preamp ? preamp.processSample(nominal, true) : nominal;
        const eqOut = eq246 ? eq246.processSample(preamped) : preamped;
        const enc = encoder ? encoder.processSample(eqOut) : eqOut;
        const recTransfer = clarionXd5500RecHead ? clarionXd5500RecHead.processRecordSample(enc) : enc;
        const magnetized = mtTape
          ? mtTape.processRecordSample(recTransfer, false)
          : tapeStage!.processRecordSample(recTransfer);
        dst[i] = teac144RecHead
          ? teac144RecHead.processRecordSample(magnetized)
          : tascam244RecHead
          ? tascam244RecHead.processRecordSample(magnetized)
          : fostex250RecHead
          ? fostex250RecHead.processRecordSample(magnetized)
          : yamahaMt44RecHead
          ? yamahaMt44RecHead.processRecordSample(magnetized)
          : cutecMr402RecHead
          ? cutecMr402RecHead.processRecordSample(magnetized)
          : magnetized;
      }
      refTape.writeBlock(ch, 0, dst, dst.length);
    }

    const maxActiveSeconds = Math.max(
      refCassette.durationMinutes * 60,
      stems[0].length / sampleRate + 1
    );
    const bundle: StoredCassetteBundle = {
      state: refCassette,
      sampleRate,
      chunks: serializeTapeMediumToChunks(refTape, maxActiveSeconds, sampleRate),
      updatedAtMs: Date.now(),
    };

    if (isCanonical) {
      this.caseHost.setPermanentReferenceBundle(bundle);
      if (typeof indexedDB !== 'undefined') {
        void getCassetteFromLibrary(bundle.state.id)
          .then((existing) => {
            if (!existing || !Array.isArray(existing.chunks) || existing.chunks.length === 0) {
              return saveCassetteToLibrary(bundle);
            }
            return undefined;
          })
          .catch(() => {});
      }
    }

    return bundle;
  }

  public async hydratePermanentReferenceFromLibrary(): Promise<StoredCassetteBundle> {
    const cachedCanonical = this.caseHost.getPermanentReferenceBundle();
    if (cachedCanonical) {
      return cachedCanonical;
    }
    if (typeof indexedDB !== 'undefined') {
      try {
        const stored = await getCassetteFromLibrary('cas-ref-permanent-1982-tascam-246');
        if (stored && Array.isArray(stored.chunks) && stored.chunks.length > 0) {
          this.caseHost.setPermanentReferenceBundle(stored);
          return stored;
        }
      } catch {
        // Fallback to initial creation below if IndexedDB read fails
      }
    }
    return this.createPermanentReferenceCassetteBundle(CANONICAL_PERMANENT_REFERENCE_MACHINE_ID);
  }

  private configureActiveSessionForMountedPermanentReference(): void {
    const activeStemCount = Math.min(
      4,
      this.cassette.recordedTrackCount ?? this.hardwareConfig.controls.trackCount
    );
    const refSpeed =
      this.cassette.recordedSpeedMetersPerSec ??
      this.hardwareConfig.cassette.defaultFormatSpec.nominalSpeedMetersPerSec;
    const activeSr = this.session.sampleRate || PROJECT_SAMPLE_RATE;
    const refSeconds = getDemoFourTrackDurationSeconds(activeSr);
    const refEndMeters = nominalSecondsToMeters(refSeconds, refSpeed);

    for (let t = 0; t < this.session.tracks.length; t++) {
      this.session.tracks[t].recordings = [];
      if (t < activeStemCount) {
        this.recordingEngine.commitRecordedRegion({
          session: this.session,
          cassette: this.cassette,
          trackIndex: t as 0 | 1 | 2 | 3,
          startMeters: 0,
          endMeters: refEndMeters,
          generation: 1,
          recordingLevel: 0,
          dbxEnabled: this.cassette.recordedNrSystem === 'dbx-type-ii',
          nrMode:
            this.cassette.recordedNrSystem === 'dolby-c'
              ? 'dolby-c'
              : this.cassette.recordedNrSystem === 'dolby-b'
              ? 'dolby-b'
              : 'off',
          eraseState: 'clean',
          operationType: 'record',
        });
      }
    }

    for (let ch = 0; ch < Math.min(activeStemCount, this.session.mixer.channels.length); ch++) {
      this.session.mixer.channels[ch] = {
        ...this.session.mixer.channels[ch],
        inputSelect: 'tape',
        recArmed: false,
      };
    }

    if (this.hardwareConfig.identity.machineId === 'yamaha-mt44') {
      this.syncYamahaRecordedRegionsFromSession();
      const ext = this.getYamahaMt44Extension();
      const mm30 = (ext.mm30 as Mm30SessionState | undefined) ?? createDefaultMm30SessionState();
      const syncedExt = normalizeYamahaMt44SystemSessionExtension({
        ...ext,
        mt44: {
          ...ext.mt44,
          tracks: ext.mt44.tracks.map((tr) => ({
            ...tr,
            mode: 'play' as const,
          })) as YamahaMt44SystemSessionExtension['mt44']['tracks'],
        },
        mm30: {
          ...mm30,
          channels: mm30.channels.map((ch) => ({
            ...ch,
            inputSource: 'tape' as const,
          })),
        } as unknown as Record<string, unknown>,
      });
      this.session.machineExtensions = {
        ...(this.session.machineExtensions ?? {}),
        'yamaha-mt44': syncedExt,
      };
    } else if (this.hardwareConfig.identity.machineId === 'clarion-5500') {
      const ext = this.getClarion5500Extension();
      const syncedExt = normalizeClarion5500SystemSessionExtension({
        ...ext,
        xd5500: {
          ...ext.xd5500,
          punchInArmed: false,
          channels: ext.xd5500.channels.map((ch) => ({
            ...ch,
            mode: 'play' as const,
          })) as Clarion5500SystemSessionExtension['xd5500']['channels'],
        },
        xa5500: {
          ...ext.xa5500,
          channels: ext.xa5500.channels.map((ch) => ({
            ...ch,
            inputSource: 'xd-tape' as const,
          })) as Clarion5500SystemSessionExtension['xa5500']['channels'],
        },
        interconnect: {
          ...ext.interconnect,
          xaMasterOutToXdRecord: false,
        },
      });
      this.session.machineExtensions = {
        ...(this.session.machineExtensions ?? {}),
        'clarion-5500': syncedExt,
      };
    } else if (this.hardwareConfig.identity.machineId === 'fostex-x15') {
      const ext = this.getFostexX15Extension();
      const syncedExt = normalizeFostexX15SystemSessionExtension({
        ...ext,
        channels: [
          { ...ext.channels[0], inputSelect: 'tape' as const, recAssign: 'safe' as const },
          { ...ext.channels[1], inputSelect: 'tape' as const, recAssign: 'safe' as const },
        ],
      });
      this.session.machineExtensions = {
        ...(this.session.machineExtensions ?? {}),
        'fostex-x15': syncedExt,
      };
    } else if (this.hardwareConfig.identity.machineId === 'cutec-mr402') {
      const ext = this.getCutecMr402Extension();
      const syncedExt = normalizeCutecMr402SystemSessionExtension({
        ...ext,
        channels: ext.channels.map((ch) => ({
          ...ch,
          status: 'play' as const,
        })) as CutecMr402SystemSessionExtension['channels'],
        remotePunchActive: false,
      });
      this.session.machineExtensions = {
        ...(this.session.machineExtensions ?? {}),
        'cutec-mr402': syncedExt,
      };
    }
  }

  public recallPermanentReferenceCassette(sourceMachineId?: MachineId): {
    ok: boolean;
    error?: string;
    compatibility: TapeCompatibilityAnalysis;
  } {
    const bundle = this.createPermanentReferenceCassetteBundle(sourceMachineId);
    const compatibility = this.analyzeCassetteBundleCompatibility(bundle);
    const ins = this.insertCassetteBundle(bundle);
    if (!ins.ok) {
      return {
        ok: false,
        error: ins.error,
        compatibility,
      };
    }

    this.configureActiveSessionForMountedPermanentReference();

    this.session.history.push({
      id: `op-ref-recall-${Date.now()}`,
      timestampIso: new Date().toISOString(),
      type: 'insert-cassette',
      detail: `Cinta de referencia permanente montada (${this.cassette.sourceMachineLabel ?? this.cassette.originMachineId}).`,
    });

    this.recomputeTrackSignalActivity();
    this.syncSessionToKernel(true, 'none');
    this.persistCurrentWorkspaceToCase();
    this.notifyAllListeners();
    return {
      ok: true,
      compatibility,
    };
  }

  public duplicatePermanentReferenceToEditable(newLabel?: string): {
    ok: boolean;
    error?: string;
    bundle: StoredCassetteBundle;
  } {
    const cleanLabel =
      newLabel?.trim() || `${this.cassette.shellState.label.replace(/\s*\(Copia editable\)$/, '')} (Copia editable)`;
    const provenance: TransferProvenanceRecord = {
      id: `xfer-ref-${Date.now()}`,
      timestampIso: new Date().toISOString(),
      procedure: 'permanent-reference-copy',
      sourceCassetteId: this.cassette.id,
      sourceMachineId: this.cassette.originMachineId,
      targetMachineId: this.hardwareConfig.identity.machineId,
      trackMapping: Array.from(
        { length: Math.min(4, this.tape.trackCount) },
        (_, i) => ({ sourceTrack: i + 1, targetTrack: i + 1 })
      ),
      speedRatioApplied: 1,
      notes: 'Duplicación no destructiva de cinta de referencia permanente a soporte editable.',
    };

    const nextCassette: CassetteState = {
      ...JSON.parse(JSON.stringify(this.cassette)) as CassetteState,
      id: `cas-edit-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      isPermanentReference: false,
      shellState: {
        ...this.cassette.shellState,
        label: cleanLabel,
        writeProtected: false,
      },
      transferHistory: [...(this.cassette.transferHistory ?? []), provenance],
      history: {
        entries: [
          ...this.cassette.history.entries,
          {
            id: `hist-dup-${Date.now()}`,
            timestampIso: new Date().toISOString(),
            kind: 'transferred',
            description: provenance.notes,
          },
        ],
      },
    };

    const maxActiveSeconds = Math.max(
      this.cassette.durationMinutes * 60,
      this.tape.totalSamplesPerTrack / Math.max(1, this.session.sampleRate)
    );
    const bundle: StoredCassetteBundle = {
      state: nextCassette,
      sampleRate: this.session.sampleRate,
      chunks: serializeTapeMediumToChunks(this.tape, maxActiveSeconds, this.session.sampleRate),
      updatedAtMs: Date.now(),
    };

    const mounted = this.insertCassetteBundle(bundle);
    if (!mounted.ok) {
      return { ok: false, error: mounted.error, bundle };
    }
    return { ok: true, bundle };
  }

  public executeTapeTransfer(
    procedure: TransferProcedureId,
    options?: {
      targetMachineId?: MachineId;
      label?: string;
      sourceTracks?: number[];
      mountResult?: boolean;
    }
  ): {
    ok: boolean;
    error?: string;
    bundle?: StoredCassetteBundle;
    provenance?: TransferProvenanceRecord;
  } {
    if (procedure === 'permanent-reference-copy') {
      const res = this.duplicatePermanentReferenceToEditable(options?.label);
      const latestProv = res.bundle.state.transferHistory?.[res.bundle.state.transferHistory.length - 1];
      return {
        ok: res.ok,
        error: res.error,
        bundle: res.bundle,
        provenance: latestProv,
      };
    }

    const compat = this.getCassetteCompatibilityAnalysis();
    const targetResolved = this.caseHost.resolveMachine(
      options?.targetMachineId ?? this.hardwareConfig.identity.machineId
    );
    const targetCfg = targetResolved.hardwareConfig;
    const sampleRate = this.session.sampleRate || PROJECT_SAMPLE_RATE;

    if (procedure === 'compatible-tape-dub') {
      const targetGeom = getPhysicalTapeGeometry(targetCfg.cassette.defaultFormatSpec.formatId);
      if (
        !compat.isPhysicalMediumCompatible ||
        compat.tapeGeometry.mediumFamily !== targetGeom.mediumFamily ||
        Math.abs(compat.tapeGeometry.tapeWidthMm - targetGeom.tapeWidthMm) >= 0.05
      ) {
        return {
          ok: false,
          error:
            compat.blockedReason ??
            `Duplicado físico incompatible: ${compat.tapeGeometry.mediumLabel} (${compat.tapeGeometry.tapeWidthMm} mm) no corresponde a ${targetCfg.identity.shortName} (${targetGeom.tapeWidthMm} mm). Usá salida de línea o Master estéreo.`,
        };
      }
    }

    // Determine source playback reader machine (either current machine if mountable/lab-enabled, or cassette origin machine for analog line-out transfer)
    const canReadOnCurrent = compat.canMountNormally || compat.canMountWithExperimentalLab;
    const sourceCfg = canReadOnCurrent
      ? this.hardwareConfig
      : this.caseHost.resolveMachine(this.cassette.originMachineId as MachineId).hardwareConfig;

    const maxEndMeters = Math.max(
      this.session.tracks.reduce(
        (acc, tr) => Math.max(acc, ...tr.recordings.map((r) => r.endPosition), 0),
        0
      ),
      0.5
    );
    const sourceHostSpeed = canReadOnCurrent
      ? this.getActiveNominalSpeedMetersPerSec()
      : sourceCfg.tapeSpeed.nominalSpeedMetersPerSec;
    const durationSec = Math.max(
      2,
      Math.min(180, metersToNominalSeconds(maxEndMeters, sourceHostSpeed))
    );
    const totalSamples = Math.max(1024, Math.ceil(durationSec * sampleRate));

    const targetCassetteBase = createCassetteState({
      id: `cas-xfer-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      label:
        options?.label?.trim() ||
        `${this.cassette.shellState.label} → ${targetCfg.identity.shortName}`,
      formulationId: this.cassette.formulationId,
      lengthCode: targetCfg.cassette.defaultLengthCode,
      hardwareConfig: targetCfg,
    });
    const targetSpeedMps = targetCfg.cassette.defaultFormatSpec.nominalSpeedMetersPerSec;
    const targetTrackCount = targetCfg.controls.trackCount;
    const targetTape = new SparseTapeMedium(
      targetCassetteBase.totalLengthMeters,
      targetSpeedMps,
      sampleRate,
      targetTrackCount
    );

      const isTargetYamaha = targetCfg.identity.machineId === 'yamaha-mt44';
      const isTargetClarion = targetCfg.identity.machineId === 'clarion-5500';
      const isTargetX15 = targetCfg.identity.machineId === 'fostex-x15';
      const isTargetCutec = targetCfg.identity.machineId === 'cutec-mr402';
      const targetNr: PortastudioHardwareConfig['noiseReduction']['system'] =
        targetCfg.noiseReduction.system === 'dbx-type-ii' && targetCfg.noiseReduction.enabledByDefault
          ? 'dbx-type-ii'
          : targetCfg.noiseReduction.system === 'dolby-c'
          ? 'dolby-c'
          : targetCfg.noiseReduction.system === 'dolby-b' && targetCfg.noiseReduction.enabledByDefault
          ? 'dolby-b'
          : targetCfg.noiseReduction.system === 'dolby-b-c'
          ? 'dolby-b'
          : 'none';

      const createTargetPrintChain = (trackIdx: number) => {
        let encoder: { processSample: (x: number) => number } | null = null;
        if (targetNr === 'dbx-type-ii') encoder = new DbxTypeIIEncoder(sampleRate);
        else if (targetNr === 'dolby-c') encoder = new DolbyCEncoder(sampleRate);
        else if (targetNr === 'dolby-b') {
          if (isTargetYamaha) {
            const mtCh = new Mt44DolbyNe652Channel(sampleRate);
            mtCh.setMode('dolby-b');
            encoder = { processSample: (x: number) => mtCh.processEncodeSample(x) };
          } else if (isTargetX15) {
            encoder = new DolbyBEncoder(sampleRate, FOSTEX_X15_DOLBY_B_CONFIG);
          } else {
            encoder = new DolbyBEncoder(sampleRate);
          }
        }
        const mtTape = isTargetYamaha ? new Mt44MagneticTapeChannel(sampleRate, trackIdx) : null;
        if (mtTape) mtTape.configureCassetteProfile(targetCassetteBase.formulationId, 0.5, 1.0);
        const tapeStage = isTargetYamaha
          ? null
          : new MagneticTapeStage(sampleRate, targetCfg.tapeStage, trackIdx);
        tapeStage?.configure(
          targetCassetteBase.formulationId,
          0.5,
          1.0,
          isTargetClarion || isTargetX15 || isTargetCutec ? 70 : undefined
        );
        if (isTargetX15) tapeStage?.setTapeSpeedRatio(0.5);
        const teac144RecHead =
          targetCfg.identity.machineId === 'teac-144'
            ? new Teac144RecordHeadStage(sampleRate, this.buildTeac144HeadStageParams(targetCfg))
            : null;
        const tascam244RecHead =
          targetCfg.identity.machineId === 'tascam-244'
            ? new Tascam244RecordHeadStage(sampleRate, this.buildTascam244HeadStageParams(targetCfg))
            : null;
        const fostex250RecHead =
          targetCfg.identity.machineId === 'fostex-250'
            ? new Fostex250RecordHeadStage(sampleRate, this.buildFostex250HeadStageParams(targetCfg))
            : null;
        const yamahaMt44RecHead =
          targetCfg.identity.machineId === 'yamaha-mt44'
            ? new YamahaMt44RecordHeadStage(sampleRate, this.buildYamahaMt44HeadStageParams(targetCfg))
            : null;
        const cutecMr402RecHead =
          targetCfg.identity.machineId === 'cutec-mr402'
            ? new CutecMr402RecordHeadStage(sampleRate, this.buildCutecMr402HeadStageParams(targetCfg))
            : null;
        const clarionXd5500RecHead =
          targetCfg.identity.machineId === 'clarion-5500'
            ? new ClarionXd5500RecordHeadStage(sampleRate, this.buildClarionXd5500HeadStageParams(targetCfg))
            : null;
      return {
        processSample: (s: number) => {
          const enc = encoder ? encoder.processSample(s) : s;
          const recTransfer = clarionXd5500RecHead ? clarionXd5500RecHead.processRecordSample(enc) : enc;
          const magnetized = mtTape
            ? mtTape.processRecordSample(recTransfer, false)
            : tapeStage!.processRecordSample(recTransfer);
          return teac144RecHead
            ? teac144RecHead.processRecordSample(magnetized)
            : tascam244RecHead
            ? tascam244RecHead.processRecordSample(magnetized)
            : fostex250RecHead
            ? fostex250RecHead.processRecordSample(magnetized)
            : yamahaMt44RecHead
            ? yamahaMt44RecHead.processRecordSample(magnetized)
            : cutecMr402RecHead
            ? cutecMr402RecHead.processRecordSample(magnetized)
            : magnetized;
        },
      };
    };

    const trackMapping: Array<{ sourceTrack: number; targetTrack: number }> = [];

    if (
      procedure === 'line-outs-direct' ||
      procedure === 'stereo-master-out' ||
      procedure === 'bounce-mixdown'
    ) {
      const srcTransport = new TransportEngine(
        this.cassette.totalLengthMeters,
        sourceCfg.transport,
        sourceCfg.cassette.defaultFormatSpec,
        extractTransportControls(sourceCfg.controls)
      );
      if (canReadOnCurrent && sourceCfg.controls.hasDualTapeSpeed) {
        srcTransport.setTapeSpeedIps(this.transport.getTapeSpeedIps());
      }
      const srcKernel = new Tascam244DspKernel(
        sampleRate,
        this.tape,
        srcTransport,
        sourceCfg,
        canReadOnCurrent ? this.secondaryTape : null
      );
      let rendered: { left: Float32Array; right: Float32Array };
      try {
        srcKernel.setMonitoringMode('remix');
        srcKernel.setMasterFader(this.session.mixer.masterFader, true);
        srcKernel.setAuxReturnGain(this.auxReturnGainState, true);
        srcKernel.setCassetteProfile(
          this.cassette.formulationId,
          this.getEffectiveCassetteBiasOffset(),
          this.cassette.magneticState.coercivityRetention,
          this.cassette.defects,
          this.cassette.recordedCalibrationTrimDb ?? 0,
          this.isPrimaryTapeWriteProtected()
        );
        srcKernel.configureHeadCoupling({
          cassette: this.cassette,
          activeMachineSpeedMps: sourceHostSpeed,
          experimentalLab: canReadOnCurrent ? this.experimentalLabConfig : DEFAULT_EXPERIMENTAL_LAB_CONFIG,
        });
        if (procedure === 'stereo-master-out' || procedure === 'bounce-mixdown') {
          srcKernel.setAutomationState(this.getAutomationState());
        }
        const requestedTracks =
          options?.sourceTracks && options.sourceTracks.length > 0
            ? options.sourceTracks
            : null;
        const chCount = Math.min(srcKernel.channelCount, this.session.mixer.channels.length);
        for (let i = 0; i < chCount; i++) {
          const curCh = this.session.mixer.channels[i];
          const included = requestedTracks ? requestedTracks.includes(i) : true;
          srcKernel.setChannelState(
            i,
            {
              ...curCh,
              inputSelect: included && i < this.tape.trackCount ? 'tape' : curCh.inputSelect,
              mute: !included ? true : curCh.mute,
              fader: curCh.fader > 0.05 ? curCh.fader : 0.72,
              monitorEnabled: false,
              monitorLevel: 0,
            },
            true
          );
        }
        srcTransport.pressPlay();
        rendered = renderKernelOffline({
          kernel: srcKernel,
          totalSamples,
          blockSize: 256,
          useLineOut: true,
        });
      } finally {
        srcKernel.dispose();
      }

      const writeChCount = Math.min(2, targetTrackCount);
      for (let t = 0; t < writeChCount; t++) {
        const chain = createTargetPrintChain(t);
        const srcArr = t === 0 ? rendered.left : rendered.right;
        const dstArr = new Float32Array(totalSamples);
        for (let i = 0; i < totalSamples; i++) {
          dstArr[i] = chain.processSample(srcArr[i] / 2.5);
        }
        targetTape.writeBlock(t, 0, dstArr, totalSamples);
        trackMapping.push({ sourceTrack: t + 1, targetTrack: t + 1 });
      }
    } else {
      // 'individual-track-transfer' or 'compatible-tape-dub'
      const sourceCount = this.cassette.recordedTrackCount ?? compat.tapeGeometry.physicalAudioTrackCount;
      const maxPairable = Math.min(sourceCount, targetTrackCount);
      const selectedSources =
        options?.sourceTracks && options.sourceTracks.length > 0
          ? options.sourceTracks.slice(0, targetTrackCount)
          : Array.from({ length: maxPairable }, (_, i) => i);

      const readerCoupler = new PhysicalTapeHeadCoupler(sampleRate);
      readerCoupler.configure({
        cassette: this.cassette,
        hardwareConfig: sourceCfg,
        activeMachineSpeedMps: sourceHostSpeed,
        experimentalLab: canReadOnCurrent ? this.experimentalLabConfig : DEFAULT_EXPERIMENTAL_LAB_CONFIG,
      });
      const recSpeedMps =
        this.cassette.recordedSpeedMetersPerSec ?? compat.tapeGeometry.nominalSpeedCmPerSec / 100;

      for (let targetIdx = 0; targetIdx < selectedSources.length && targetIdx < targetTrackCount; targetIdx++) {
        const srcIdx = selectedSources[targetIdx];
        const chain = createTargetPrintChain(targetIdx);
        const dstArr = new Float32Array(totalSamples);
        for (let i = 0; i < totalSamples; i++) {
          const posMeters = (i / sampleRate) * recSpeedMps;
          const rawCoupled = readerCoupler.readCoupledTrackSample(
            this.tape,
            srcIdx,
            posMeters,
            true
          );
          dstArr[targetIdx >= 0 ? i : i] = chain.processSample(rawCoupled);
        }
        targetTape.writeBlock(targetIdx, 0, dstArr, totalSamples);
        trackMapping.push({ sourceTrack: srcIdx + 1, targetTrack: targetIdx + 1 });
      }
    }

    const provenance: TransferProvenanceRecord = {
      id: `xfer-${Date.now()}`,
      timestampIso: new Date().toISOString(),
      procedure:
        procedure === 'bounce-mixdown'
          ? 'stereo-master-out'
          : procedure,
      sourceCassetteId: this.cassette.id,
      sourceMachineId: this.cassette.originMachineId,
      targetMachineId: targetCfg.identity.machineId,
      trackMapping,
      speedRatioApplied: Number(compat.playbackRateMultiplier.toFixed(4)),
      notes: `Transferencia "${procedure}" desde ${this.cassette.sourceMachineLabel ?? this.cassette.originMachineId} hacia ${targetCfg.identity.shortName} sin alterar el soporte original.`,
    };

    const transferredState: CassetteState = {
      ...targetCassetteBase,
      isPermanentReference: false,
      recordedSpeedIps: targetCfg.tapeSpeed.nominalSpeedIps,
      recordedSpeedMetersPerSec: targetSpeedMps,
      recordedNrSystem: targetNr,
      recordedEqMicroseconds: targetCfg.heads.tapeEqMicroseconds.value,
      recordedTrackCount: targetTrackCount,
      sourceMachineLabel: targetCfg.identity.shortName,
      transferHistory: [...(this.cassette.transferHistory ?? []), provenance],
      history: {
        entries: [
          ...targetCassetteBase.history.entries,
          {
            id: `hist-xfer-${Date.now()}`,
            timestampIso: new Date().toISOString(),
            kind: 'transferred',
            description: provenance.notes,
            tracks: trackMapping.map((m) => m.targetTrack),
          },
        ],
      },
    };

    const bundle: StoredCassetteBundle = {
      state: transferredState,
      sampleRate,
      chunks: serializeTapeMediumToChunks(targetTape, Math.max(durationSec + 2, 10), sampleRate),
      updatedAtMs: Date.now(),
    };

    const shouldMount =
      options?.mountResult !== false &&
      (targetCfg.identity.machineId === this.hardwareConfig.identity.machineId ||
        this.analyzeCassetteBundleCompatibility(bundle).canMountNormally);

    if (shouldMount) {
      const ins = this.insertCassetteBundle(bundle);
      if (!ins.ok) {
        return { ok: false, error: ins.error, bundle, provenance };
      }
      const transferEndMeters = nominalSecondsToMeters(totalSamples / sampleRate, targetSpeedMps);
      for (let t = 0; t < this.session.tracks.length; t++) {
        this.session.tracks[t].recordings = [];
      }
      for (const m of trackMapping) {
        const trIdx = (m.targetTrack - 1) as 0 | 1 | 2 | 3;
        if (trIdx >= 0 && trIdx < this.session.tracks.length) {
          this.recordingEngine.commitRecordedRegion({
            session: this.session,
            cassette: this.cassette,
            trackIndex: trIdx,
            startMeters: 0,
            endMeters: transferEndMeters,
            generation: 1,
            recordingLevel: 0,
            dbxEnabled: targetNr === 'dbx-type-ii',
            nrMode: targetNr === 'dolby-c' ? 'dolby-c' : targetNr === 'dolby-b' ? 'dolby-b' : 'off',
            eraseState: 'clean',
            operationType: 'record',
          });
          if (this.session.mixer.channels[trIdx]) {
            this.session.mixer.channels[trIdx] = {
              ...this.session.mixer.channels[trIdx],
              inputSelect: 'tape',
              recArmed: false,
            };
          }
        }
      }
      this.recomputeTrackSignalActivity();
      this.syncSessionToKernel(true, 'none');
      this.persistCurrentWorkspaceToCase();
      this.notifyAllListeners();
    }

    return {
      ok: true,
      bundle,
      provenance,
    };
  }

  // ---- C.A.S.E. Automation System ----

  public getAudioClockPositionMeters(): number {
    const snap = this.transport.getSnapshot();
    const maxLen = Math.max(0.1, this.cassette.totalLengthMeters);
    if (
      this.ctx &&
      this.ctx.state === 'running' &&
      Number.isFinite(this.ctx.currentTime) &&
      typeof this.lastTelemetryAudioCtxTimeSec === 'number' &&
      Number.isFinite(this.lastTelemetryAudioCtxTimeSec) &&
      (this.lastTelemetryTransportState === 'PLAY' ||
        this.lastTelemetryTransportState === 'RECORD')
    ) {
      const dtSec = Math.max(0, Math.min(0.25, this.ctx.currentTime - this.lastTelemetryAudioCtxTimeSec));
      const vel =
        Math.abs(this.lastTelemetryVelocityMps) > 1e-6
          ? this.lastTelemetryVelocityMps
          : this.getActiveNominalSpeedMetersPerSec();
      const basePos = Number.isFinite(this.lastTelemetryPosMeters)
        ? this.lastTelemetryPosMeters
        : snap.positionMeters;
      return Math.max(0, Math.min(maxLen, basePos + dtSec * vel));
    }
    return Math.max(0, Math.min(maxLen, snap.positionMeters));
  }

  private getAutomationContext(): AutomationHardwareContext {
    return {
      routingConfig: this.session.universalRouting,
      hardwareConfig: this.hardwareConfig,
      session: this.session,
    };
  }

  public getAutomationState(): CaseAutomationState {
    const clean = sanitizeCaseAutomationState(
      this.session.automation,
      this.getAutomationContext()
    );
    this.session.automation = clean;
    return clean;
  }

  private pushAutomationToBackends(): void {
    const state = this.getAutomationState();
    this.kernel?.setAutomationState(state);
    this.postWorkletMessage({ type: 'automationState', automation: state });
  }

  private syncSmoothConsoleToBackends(targets?: readonly AutomationTargetKey[]): void {
    if (targets && targets.length === 0) return;
    if (this.kernel) {
      this.applySessionStateToLocalKernel(false);
    }
    if (!this.workletNode || this.audioBackend !== 'audioworklet') {
      return;
    }

    const machineId = this.hardwareConfig.identity.machineId;
    const postActiveExtension = () => {
      if (machineId === 'yamaha-mt44') {
        this.postWorkletMessage({
          type: 'yamahaMt44Extension',
          extension: this.getYamahaMt44Extension(),
        });
      } else if (machineId === 'clarion-5500') {
        this.postWorkletMessage({
          type: 'clarion5500Extension',
          extension: this.getClarion5500Extension(),
        });
      } else if (machineId === 'fostex-x15') {
        this.postWorkletMessage({
          type: 'fostexX15Extension',
          extension: this.getFostexX15Extension(),
          immediate: false,
        });
      } else if (machineId === 'cutec-mr402') {
        this.postWorkletMessage({
          type: 'cutecMr402Extension',
          extension: this.getCutecMr402Extension(),
          immediate: false,
        });
      }
    };

    if (!targets) {
      const chCount = this.session.mixer.channels.length;
      for (let i = 0; i < chCount; i++) {
        this.postWorkletMessage({
          type: 'channel',
          index: i,
          params: { ...this.session.mixer.channels[i] },
          immediate: false,
        });
      }
      this.postWorkletMessage({
        type: 'masterFader',
        value: this.session.mixer.masterFader,
        immediate: false,
      });
      this.postWorkletMessage({
        type: 'auxReturn',
        value: this.auxReturnGainState,
        immediate: false,
      });
      this.postWorkletMessage({
        type: 'phonesLevel',
        value: this.phonesLevelState,
        immediate: false,
      });
      this.postWorkletMessage({
        type: 'fostexAuxInLevels',
        auxIn1: this.session.mixer.auxIn1Level ?? 1,
        auxIn2: this.session.mixer.auxIn2Level ?? 1,
        immediate: false,
      });
      this.postWorkletMessage({
        type: 'universalRouting',
        config: this.ensureUniversalRouting(),
        immediate: false,
      });
      postActiveExtension();
      return;
    }

    const chIndices = new Set<number>();
    const sendConnIds = new Set<string>();
    const retIds = new Set<string>();
    const busIds = new Set<string>();
    const fxBusBypassIds = new Set<string>();
    const slotIds = new Set<string>();
    let syncMasterFader = false;
    let syncAuxReturn = false;
    let syncPhonesLevel = false;
    let syncFostexAuxIn = false;
    let syncMasterInsertBypass = false;
    let syncExtension = false;
    let syncFullRouting = false;

    for (let i = 0; i < targets.length; i++) {
      const t = targets[i];
      if (t.startsWith('ch:')) {
        const parts = t.split(':');
        if (parts.length === 3) {
          const chNum = Number(parts[1]);
          const chIdx = chNum - 1;
          const param = parts[2];
          if (param === 'fxSendA') {
            sendConnIds.add(`conn-send-ch${chNum}-fx-bus-1`);
          } else if (param === 'fxSendB') {
            sendConnIds.add(`conn-send-ch${chNum}-fx-bus-2`);
          } else if (Number.isInteger(chIdx) && chIdx >= 0 && chIdx < this.session.mixer.channels.length) {
            chIndices.add(chIdx);
            if (
              machineId === 'yamaha-mt44' ||
              machineId === 'clarion-5500' ||
              machineId === 'fostex-x15' ||
              machineId === 'cutec-mr402'
            ) {
              syncExtension = true;
            }
          }
        }
      } else if (t === 'master:fader') {
        syncMasterFader = true;
        if (machineId === 'yamaha-mt44' || machineId === 'clarion-5500' || machineId === 'cutec-mr402') {
          syncExtension = true;
        }
      } else if (t === 'auxReturn:gain') {
        syncAuxReturn = true;
      } else if (t === 'master:phonesLevel') {
        syncPhonesLevel = true;
        if (machineId === 'yamaha-mt44' || machineId === 'clarion-5500' || machineId === 'fostex-x15' || machineId === 'cutec-mr402') {
          syncExtension = true;
        }
      } else if (t === 'master:auxIn1Level' || t === 'master:auxIn2Level') {
        syncFostexAuxIn = true;
      } else if (t === 'master:insertChainBypass') {
        syncMasterInsertBypass = true;
      } else if (t.startsWith('master:fxBusBypass:')) {
        fxBusBypassIds.add(t.slice('master:fxBusBypass:'.length));
      } else if (
        t === 'master:mm30AuxInLevel' ||
        t === 'master:graphicEqEnabled' ||
        t.startsWith('master:graphicEqBand:') ||
        t.startsWith('master:echo') ||
        t.startsWith('monmix:')
      ) {
        syncExtension = true;
      } else if (t.startsWith('return:')) {
        const parts = t.split(':');
        if (parts[1]) retIds.add(parts[1]);
      } else if (t.startsWith('bus:')) {
        const parts = t.split(':');
        if (parts[1]) busIds.add(parts[1]);
      } else if (t.startsWith('fx:')) {
        const firstColon = t.indexOf(':');
        const secondColon = t.indexOf(':', firstColon + 1);
        if (secondColon > firstColon + 1) {
          slotIds.add(t.slice(firstColon + 1, secondColon));
        }
      } else {
        syncFullRouting = true;
      }
    }

    for (const idx of chIndices) {
      const ch = this.session.mixer.channels[idx];
      if (!ch) continue;
      this.postWorkletMessage({
        type: 'channel',
        index: idx,
        params: { ...ch },
        immediate: false,
      });
    }
    if (syncMasterFader) {
      this.postWorkletMessage({
        type: 'masterFader',
        value: this.session.mixer.masterFader,
        immediate: false,
      });
    }
    if (syncAuxReturn) {
      this.postWorkletMessage({
        type: 'auxReturn',
        value: this.auxReturnGainState,
        immediate: false,
      });
    }
    if (syncPhonesLevel) {
      this.postWorkletMessage({
        type: 'phonesLevel',
        value: this.phonesLevelState,
        immediate: false,
      });
    }
    if (syncFostexAuxIn) {
      this.postWorkletMessage({
        type: 'fostexAuxInLevels',
        auxIn1: this.session.mixer.auxIn1Level ?? 1,
        auxIn2: this.session.mixer.auxIn2Level ?? 1,
        immediate: false,
      });
    }

    const needsGranularRouting =
      sendConnIds.size > 0 ||
      syncMasterInsertBypass ||
      retIds.size > 0 ||
      busIds.size > 0 ||
      fxBusBypassIds.size > 0 ||
      slotIds.size > 0;
    if (syncFullRouting) {
      this.postWorkletMessage({
        type: 'universalRouting',
        config: this.ensureUniversalRouting(),
        immediate: false,
      });
    } else if (needsGranularRouting) {
      const routing = this.ensureUniversalRouting();
      if (syncMasterInsertBypass) {
        const conn =
          routing.connections.find((c) => c.id === 'conn-insert-master') ??
          routing.connections.find(
            (c) => c.type === 'insert' && c.sourceNodeId === 'master:master-bus'
          );
        if (conn) {
          this.postWorkletMessage({
            type: 'routingConnParams',
            connId: conn.id,
            patch: { chainBypassed: Boolean(conn.chainBypassed) },
          });
        }
      }
      for (const connId of sendConnIds) {
        const conn = routing.connections.find((c) => c.id === connId);
        if (conn) {
          this.postWorkletMessage({
            type: 'routingConnParams',
            connId: conn.id,
            patch: { enabled: conn.enabled, gain: conn.params.gain },
          });
        }
      }
      for (const busId of fxBusBypassIds) {
        const bus = routing.buses.find((b) => b.id === busId);
        if (bus && !busIds.has(busId)) {
          this.postWorkletMessage({
            type: 'routingBusState',
            busId: bus.id,
            patch: { chainBypassed: Boolean(bus.chainBypassed) },
          });
        }
        const ret = routing.returns.find((r) => r.id === busId);
        if (ret && !retIds.has(busId)) {
          this.postWorkletMessage({
            type: 'routingReturnState',
            retId: ret.id,
            patch: { chainBypassed: Boolean(ret.chainBypassed) },
          });
        }
      }
      for (const retId of retIds) {
        const ret = routing.returns.find((r) => r.id === retId);
        if (ret) {
          this.postWorkletMessage({
            type: 'routingReturnState',
            retId: ret.id,
            patch: {
              volume: ret.volume,
              pan: ret.pan,
              mute: Boolean(ret.mute),
              solo: Boolean(ret.solo),
              chainBypassed: Boolean(ret.chainBypassed),
            },
          });
        }
      }
      for (const busId of busIds) {
        const bus = routing.buses.find((b) => b.id === busId);
        if (bus) {
          this.postWorkletMessage({
            type: 'routingBusState',
            busId: bus.id,
            patch: {
              gain: bus.gain,
              pan: bus.pan,
              muted: Boolean(bus.muted),
              chainBypassed: Boolean(bus.chainBypassed),
            },
          });
        }
      }
      for (const slotId of slotIds) {
        const slot = routing.processorSlots.find((s) => s.id === slotId);
        if (slot) {
          this.postWorkletMessage({
            type: 'routingSlotParams',
            slotId: slot.id,
            params: { ...slot.params },
            bypassed: slot.bypassed,
            immediate: false,
          });
        }
      }
    }

    if (syncExtension) {
      postActiveExtension();
    }
  }

  private applyAutomationTargetToSessionSilently(
    target: AutomationTargetKey,
    rawValue: number
  ): boolean {
    if (!Number.isFinite(rawValue)) return false;
    const routing = this.ensureUniversalRouting();
    if (!isAutomationTargetSupportedForSession(target, this.session, this.hardwareConfig)) {
      return false;
    }
    const machineId = this.hardwareConfig.identity.machineId;

    if (target.startsWith('ch:')) {
      const parts = target.split(':');
      if (parts.length !== 3) return false;
      const chIdx = Number(parts[1]) - 1;
      const param = parts[2];
      const ch = this.session.mixer.channels[chIdx];
      if (!Number.isInteger(chIdx) || chIdx < 0 || !ch) return false;

      const value = clampAutomationValue(
        target,
        rawValue,
        routing,
        this.hardwareConfig,
        ch.eqModelId ?? machineId,
        ch.preampModelId ?? machineId
      );

      if (param === 'fxSendA' || param === 'fxSendB') {
        const busId = param === 'fxSendA' ? 'fx-bus-1' : 'fx-bus-2';
        const conn = routing.connections.find(
          (c) =>
            c.type === 'send' &&
            c.sourceNodeId === `ch-${chIdx + 1}` &&
            c.destinationNodeId === busId
        );
        if (!conn) return false;
        conn.enabled = value > 1e-4;
        conn.params = { ...conn.params, gain: value };
        return true;
      }

      if (machineId === 'clarion-5500' && chIdx < 4) {
        const ext = this.getClarion5500Extension();
        const channels = ext.xa5500.channels.map((c, idx) => {
          if (idx !== chIdx) return c;
          if (param === 'xaEffectAssign') return { ...c, effectAssign: value >= 0.5 };
          if (param === 'monitorLevel') return { ...c, monitorLevel: value };
          if (param === 'fader') return { ...c, fader: value };
          if (param === 'pan') return { ...c, pan: value };
          if (param === 'mute') return { ...c, mute: value >= 0.5 };
          if (param === 'solo') return { ...c, solo: value >= 0.5 };
          if (param === 'trimDb') return { ...c, inputTrimDb: value };
          if (param === 'eqLowMidGainDb') return { ...c, bassDb: value };
          if (param === 'eqLowMidFreqHz') return { ...c, eqLowMidFreqHz: value };
          if (param === 'eqMidHighGainDb') return { ...c, trebleDb: value };
          if (param === 'eqMidHighFreqHz') return { ...c, eqMidHighFreqHz: value };
          return c;
        }) as Clarion5500SystemSessionExtension['xa5500']['channels'];
        const nextExt = normalizeClarion5500SystemSessionExtension({
          ...ext,
          xa5500: { ...ext.xa5500, channels },
        });
        this.session.machineExtensions = {
          ...(this.session.machineExtensions ?? {}),
          'clarion-5500': nextExt,
        };
        this.syncSessionMixerFromClarion5500Extension(nextExt, false);
        return true;
      }

      const next: ChannelMixerState = { ...ch };
      switch (param) {
        case 'fader':
          next.fader = value;
          break;
        case 'pan':
          next.pan = value;
          break;
        case 'mute':
          next.mute = value >= 0.5;
          break;
        case 'solo':
          next.solo = value >= 0.5;
          break;
        case 'trimDb':
          next.trimDb = value;
          break;
        case 'lineBGain':
          next.lineBGain = value;
          break;
        case 'auxGain':
          next.auxGain = value;
          break;
        case 'auxPan':
          next.auxPan = value;
          break;
        case 'auxMode':
          next.auxMode = value >= 1.5 ? 'post' : value >= 0.5 ? 'pre' : 'off';
          break;
        case 'aux2Gain':
          next.aux2Gain = value;
          break;
        case 'aux2Pan':
          next.aux2Pan = value;
          break;
        case 'aux2Mode':
          next.aux2Mode = value >= 1.5 ? 'post' : value >= 0.5 ? 'pre' : 'off';
          break;
        case 'eqLowMidGainDb':
          next.eqLowMidGainDb = value;
          break;
        case 'eqLowMidFreqHz':
          next.eqLowMidFreqHz = value;
          break;
        case 'eqMidHighGainDb':
          next.eqMidHighGainDb = value;
          break;
        case 'eqMidHighFreqHz':
          next.eqMidHighFreqHz = value;
          break;
        case 'eqHighGainDb':
          next.eqHighGainDb = value;
          break;
        case 'eqHighFreqHz':
          next.eqHighFreqHz = value;
          break;
        case 'tapeCueGain':
          next.tapeCueGain = value;
          break;
        case 'tapeCuePan':
          next.tapeCuePan = value;
          break;
        case 'monmixLevel':
          next.monmixLevel = value;
          break;
        case 'monitorLevel':
          next.monitorLevel = value;
          break;
        case 'busAssignGroup':
          next.busAssignGroup = value >= 1.5 ? '3-4' : value >= 0.5 ? '1-2' : 'off';
          break;
        case 'busLAssign':
          next.busLAssign = value >= 1.5 ? 3 : value >= 0.5 ? 1 : 'off';
          break;
        case 'busRAssign':
          next.busRAssign = value >= 1.5 ? 4 : value >= 0.5 ? 2 : 'off';
          break;
        case 'pgmAssign0':
        case 'pgmAssign1':
        case 'pgmAssign2':
        case 'pgmAssign3': {
          const b = Number(param.slice('pgmAssign'.length));
          const arr: [boolean, boolean, boolean, boolean] = [
            ...(next.pgmAssign ?? [false, false, false, false]),
          ] as [boolean, boolean, boolean, boolean];
          arr[b] = value >= 0.5;
          next.pgmAssign = arr;
          break;
        }
        default:
          return false;
      }
      this.session.mixer.channels[chIdx] = next;
      if (machineId === 'yamaha-mt44' && chIdx < 4) {
        const ext = this.getYamahaMt44Extension();
        const rawMm30 = (ext.mm30 as Mm30SessionState | undefined) ?? createDefaultMm30SessionState();
        const mmChannels = rawMm30.channels.map((mc, idx) =>
          idx === chIdx
            ? {
                ...mc,
                trimDb: next.trimDb,
                toneDb: Math.max(-12, Math.min(12, next.eqMidHighGainDb)),
                fader: next.fader,
                pan: next.pan,
                echoSend: next.auxGain,
                mute: Boolean(next.mute),
                eqLowMidFreqHz: next.eqLowMidFreqHz,
                eqLowMidGainDb: next.eqLowMidGainDb,
                eqMidHighFreqHz: next.eqMidHighFreqHz,
                eqMidHighGainDb: next.eqMidHighGainDb,
              }
            : mc
        ) as Mm30SessionState['channels'];
        this.session.machineExtensions = {
          ...(this.session.machineExtensions ?? {}),
          'yamaha-mt44': normalizeYamahaMt44SystemSessionExtension({
            ...ext,
            mm30: { ...rawMm30, channels: mmChannels } as unknown as Record<string, unknown>,
          }),
        };
      } else if (machineId === 'fostex-x15' && chIdx < 2) {
        const ext = this.getFostexX15Extension();
        const channels = ext.channels.map((xc, idx) =>
          idx === chIdx
            ? {
                ...xc,
                trimDb: next.trimDb,
                bassDb: next.eqLowMidGainDb,
                trebleDb: next.eqMidHighGainDb,
                fader: next.fader,
                eqLowMidFreqHz: next.eqLowMidFreqHz,
                eqMidHighFreqHz: next.eqMidHighFreqHz,
              }
            : xc
        ) as FostexX15SystemSessionExtension['channels'];
        this.session.machineExtensions = {
          ...(this.session.machineExtensions ?? {}),
          'fostex-x15': normalizeFostexX15SystemSessionExtension({ ...ext, channels }),
        };
      } else if (machineId === 'cutec-mr402' && chIdx < 4) {
        const ext = this.getCutecMr402Extension();
        const channels = ext.channels.map((cc, idx) =>
          idx === chIdx
            ? {
                ...cc,
                recordLevel: next.fader,
                outputLevel: next.tapeCueGain,
                pan: next.pan,
              }
            : cc
        ) as CutecMr402SystemSessionExtension['channels'];
        const normalized = normalizeCutecMr402SystemSessionExtension({ ...ext, channels });
        this.session.machineExtensions = {
          ...(this.session.machineExtensions ?? {}),
          'cutec-mr402': { ...normalized, remotePunchActive: ext.remotePunchActive },
        };
      }
      return true;
    }

    const value = clampAutomationValue(target, rawValue, routing, this.hardwareConfig);

    if (target === 'master:fader') {
      this.session.mixer.masterFader = value;
      if (machineId === 'yamaha-mt44') {
        const ext = this.getYamahaMt44Extension();
        const rawMm30 = (ext.mm30 as Mm30SessionState | undefined) ?? createDefaultMm30SessionState();
        this.session.machineExtensions = {
          ...(this.session.machineExtensions ?? {}),
          'yamaha-mt44': normalizeYamahaMt44SystemSessionExtension({
            ...ext,
            mm30: { ...rawMm30, masterFader: value } as unknown as Record<string, unknown>,
          }),
        };
      } else if (machineId === 'clarion-5500') {
        const ext = this.getClarion5500Extension();
        this.session.machineExtensions = {
          ...(this.session.machineExtensions ?? {}),
          'clarion-5500': normalizeClarion5500SystemSessionExtension({
            ...ext,
            xa5500: { ...ext.xa5500, masterLevel: value },
          }),
        };
      } else if (machineId === 'cutec-mr402') {
        const ext = this.getCutecMr402Extension();
        const normalized = normalizeCutecMr402SystemSessionExtension({
          ...ext,
          masterFader: value,
        });
        this.session.machineExtensions = {
          ...(this.session.machineExtensions ?? {}),
          'cutec-mr402': { ...normalized, remotePunchActive: ext.remotePunchActive },
        };
      }
      return true;
    }
    if (target === 'auxReturn:gain') {
      this.auxReturnGainState = value;
      this.session.auxReturnGain = value;
      return true;
    }
    if (target === 'master:phonesLevel') {
      this.phonesLevelState = value;
      this.session.phonesLevel = value;
      if (machineId === 'cutec-mr402') {
        const ext = this.getCutecMr402Extension();
        const normalized = normalizeCutecMr402SystemSessionExtension({
          ...ext,
          phonesLevel: value,
        });
        this.session.machineExtensions = {
          ...(this.session.machineExtensions ?? {}),
          'cutec-mr402': { ...normalized, remotePunchActive: ext.remotePunchActive },
        };
      }
      return true;
    }
    if (target === 'master:auxIn1Level') {
      this.session.mixer.auxIn1Level = value;
      return true;
    }
    if (target === 'master:auxIn2Level') {
      this.session.mixer.auxIn2Level = value;
      return true;
    }
    if (target === 'master:insertChainBypass') {
      const conn =
        routing.connections.find((c) => c.id === 'conn-insert-master') ??
        routing.connections.find(
          (c) => c.type === 'insert' && c.sourceNodeId === 'master:master-bus'
        );
      if (!conn) return false;
      conn.chainBypassed = value >= 0.5;
      return true;
    }
    if (target.startsWith('master:fxBusBypass:')) {
      const busId = target.slice('master:fxBusBypass:'.length);
      const bus = routing.buses.find((b) => b.id === busId);
      if (bus) bus.chainBypassed = value >= 0.5;
      return true;
    }
    if (machineId === 'yamaha-mt44') {
      if (
        target === 'master:mm30AuxInLevel' ||
        target === 'master:graphicEqEnabled' ||
        target.startsWith('master:graphicEqBand:') ||
        target === 'master:echoEnabled' ||
        target === 'master:echoTime' ||
        target === 'master:echoRepeat' ||
        target === 'master:echoLevel'
      ) {
        const ext = this.getYamahaMt44Extension();
        const mm30 = {
          ...((ext.mm30 as Mm30SessionState | undefined) ?? createDefaultMm30SessionState()),
        };
        if (target === 'master:mm30AuxInLevel') mm30.auxInLevel = value;
        else if (target === 'master:graphicEqEnabled') mm30.graphicEqEnabled = value >= 0.5;
        else if (target.startsWith('master:graphicEqBand:')) {
          const b = Math.max(0, Math.min(6, Math.round(Number(target.slice('master:graphicEqBand:'.length)))));
          const bands = [...mm30.graphicEqBandsDb] as Mm30SessionState['graphicEqBandsDb'];
          bands[b] = value;
          mm30.graphicEqBandsDb = bands;
        } else if (target === 'master:echoEnabled') {
          mm30.echo = { ...mm30.echo, enabled: value >= 0.5 };
        } else if (target === 'master:echoTime') {
          mm30.echo = { ...mm30.echo, time: value };
        } else if (target === 'master:echoRepeat') {
          mm30.echo = { ...mm30.echo, repeat: value };
        } else if (target === 'master:echoLevel') {
          mm30.echo = { ...mm30.echo, level: value };
        }
        this.session.machineExtensions = {
          ...(this.session.machineExtensions ?? {}),
          'yamaha-mt44': normalizeYamahaMt44SystemSessionExtension({
            ...ext,
            mm30: mm30 as unknown as Record<string, unknown>,
          }),
        };
        return true;
      }
    } else if (machineId === 'clarion-5500') {
      if (
        target === 'master:graphicEqEnabled' ||
        target.startsWith('master:graphicEqBand:') ||
        target === 'master:echoMode' ||
        target === 'master:echoDelayMs' ||
        target === 'master:echoRepeat' ||
        target === 'master:echoLevel'
      ) {
        const ext = this.getClarion5500Extension();
        const xa = { ...ext.xa5500 };
        if (target === 'master:graphicEqEnabled') xa.graphicEqEnabled = value >= 0.5;
        else if (target.startsWith('master:graphicEqBand:')) {
          const b = Math.max(0, Math.min(6, Math.round(Number(target.slice('master:graphicEqBand:'.length)))));
          const bands = [...xa.graphicEqBandsDb] as typeof xa.graphicEqBandsDb;
          bands[b] = value;
          xa.graphicEqBandsDb = bands;
        } else if (target === 'master:echoMode') {
          xa.echo = {
            ...xa.echo,
            mode: value >= 1.5 ? 'echo-2' : value >= 0.5 ? 'echo-1' : 'off',
          };
        } else if (target === 'master:echoDelayMs') {
          xa.echo = { ...xa.echo, delayMs: value };
        } else if (target === 'master:echoRepeat') {
          xa.echo = { ...xa.echo, repeat: value };
        } else if (target === 'master:echoLevel') {
          xa.echo = { ...xa.echo, level: value };
        }
        this.session.machineExtensions = {
          ...(this.session.machineExtensions ?? {}),
          'clarion-5500': normalizeClarion5500SystemSessionExtension({ ...ext, xa5500: xa }),
        };
        return true;
      }
    }
    if (target.startsWith('monmix:')) {
      const parts = target.split(':');
      const tr = Number(parts[1]) - 1;
      if (!Number.isInteger(tr) || tr < 0 || tr >= 4) return false;
      const ext = this.getFostexX15Extension();
      const monmix = ext.monmix.map((m, idx) =>
        idx !== tr
          ? m
          : parts[2] === 'pan'
          ? { ...m, pan: value }
          : { ...m, gain: value }
      ) as FostexX15SystemSessionExtension['monmix'];
      this.session.machineExtensions = {
        ...(this.session.machineExtensions ?? {}),
        'fostex-x15': normalizeFostexX15SystemSessionExtension({ ...ext, monmix }),
      };
      return true;
    }
    if (target.startsWith('return:')) {
      const parts = target.split(':');
      const ret = routing.returns.find((r) => r.id === parts[1]);
      if (!ret) return false;
      if (parts[2] === 'volume') ret.volume = value;
      else if (parts[2] === 'pan') ret.pan = value;
      else if (parts[2] === 'mute') ret.mute = value >= 0.5;
      else if (parts[2] === 'solo') ret.solo = value >= 0.5;
      else if (parts[2] === 'chainBypassed') ret.chainBypassed = value >= 0.5;
      return true;
    }
    if (target.startsWith('bus:')) {
      const parts = target.split(':');
      const bus = routing.buses.find((b) => b.id === parts[1]);
      if (!bus) return false;
      if (parts[2] === 'gain') bus.gain = value;
      else if (parts[2] === 'pan') bus.pan = value;
      else if (parts[2] === 'muted') bus.muted = value >= 0.5;
      else if (parts[2] === 'chainBypassed') bus.chainBypassed = value >= 0.5;
      return true;
    }
    if (target.startsWith('fx:')) {
      const firstColon = target.indexOf(':');
      const secondColon = target.indexOf(':', firstColon + 1);
      if (secondColon <= firstColon + 1) return false;
      const slotId = target.slice(firstColon + 1, secondColon);
      const paramKey = target.slice(secondColon + 1);
      const slot = routing.processorSlots.find((s) => s.id === slotId);
      if (!slot) return false;
      if (paramKey === 'bypass') slot.bypassed = value >= 0.5;
      else slot.params = { ...slot.params, [paramKey]: value };
      return true;
    }
    return false;
  }

  private applyAutomationTransitionAndPush(
    prevState: CaseAutomationState,
    nextState: CaseAutomationState,
    posMeters = this.getAudioClockPositionMeters()
  ): CaseAutomationState {
    const affectedTargets: AutomationTargetKey[] = [];

    for (const lane of prevState.lanes) {
      const wasReading = isLaneReadingForMode(
        prevState.enabled,
        prevState.globalMode,
        lane,
        Boolean(prevState.touchedTargets?.[lane.target]),
        prevState.channelConfigs,
        Boolean(prevState.latchedTargets?.[lane.target])
      );
      if (!wasReading) continue;

      const nextLane = nextState.lanes.find((l) => l.target === lane.target) ?? lane;
      const willRead = isLaneReadingForMode(
        nextState.enabled,
        nextState.globalMode,
        nextLane,
        Boolean(nextState.touchedTargets?.[lane.target]),
        nextState.channelConfigs,
        Boolean(nextState.latchedTargets?.[lane.target])
      );
      if (!willRead) {
        affectedTargets.push(lane.target);
        const effNext = getEffectiveAutomationMode(nextState, lane.target, nextLane);
        if (effNext.enabled && effNext.mode === 'write') {
          const val = evaluateAutomationLaneAt(
            lane,
            posMeters,
            prevState.touchReleaseGlides?.[lane.target]
          );
          if (val !== null) {
            this.applyAutomationTargetToSessionSilently(lane.target, val);
          }
        }
      }
    }

    this.session.automation = nextState;
    this.pushAutomationToBackends();
    if (affectedTargets.length > 0) {
      this.syncSmoothConsoleToBackends(affectedTargets);
    }
    return nextState;
  }

  public replaceAutomationState(nextState: CaseAutomationState, persist = true): CaseAutomationState {
    const prev = this.getAutomationState();
    const clean = sanitizeCaseAutomationState(nextState, this.getAutomationContext());
    for (const key of Array.from(this.activeLatchedSegments.keys())) {
      const eff = getEffectiveAutomationMode(clean, key);
      if (!eff.enabled || eff.mode !== 'latch') {
        this.activeLatchedSegments.delete(key);
      }
    }
    const nextLatched = { ...(clean.latchedTargets ?? {}) };
    for (const k of Object.keys(nextLatched)) {
      if (!this.activeLatchedSegments.has(k as AutomationTargetKey)) {
        delete nextLatched[k];
      }
    }
    const finalState = this.applyAutomationTransitionAndPush(prev, {
      ...clean,
      latchedTargets: nextLatched,
    });
    if (persist) {
      this.persistCurrentWorkspaceToCase();
    }
    this.notifyAllListeners();
    return finalState;
  }

  public setAutomationEnabled(enabled: boolean): CaseAutomationState {
    const boolEnabled = Boolean(enabled);
    const posMeters = this.getAudioClockPositionMeters();
    if (!boolEnabled && this.activeLatchedSegments.size > 0) {
      this.commitLatchedAutomationPoints(posMeters);
    }
    const prev = this.getAutomationState();
    const next: CaseAutomationState = {
      ...prev,
      enabled: boolEnabled,
      ...(boolEnabled ? {} : { touchedTargets: {}, latchedTargets: {}, touchReleaseGlides: {} }),
    };
    const finalState = this.applyAutomationTransitionAndPush(prev, next, posMeters);
    this.persistCurrentWorkspaceToCase();
    this.notifyAllListeners();
    return finalState;
  }

  public setAutomationMode(mode: AutomationMode): CaseAutomationState {
    const posMeters = this.getAudioClockPositionMeters();
    if (mode !== 'latch' && this.activeLatchedSegments.size > 0) {
      this.commitLatchedAutomationPoints(posMeters, (target) => {
        const curState = this.getAutomationState();
        const lane = curState.lanes.find((l) => l.target === target);
        const simulatedNext: CaseAutomationState = { ...curState, globalMode: mode };
        const effNext = getEffectiveAutomationMode(simulatedNext, target, lane);
        return !effNext.enabled || effNext.mode !== 'latch';
      });
    }
    const prev = this.getAutomationState();
    const next: CaseAutomationState = {
      ...prev,
      globalMode: mode,
    };
    const finalState = this.applyAutomationTransitionAndPush(prev, next, posMeters);
    this.persistCurrentWorkspaceToCase();
    this.notifyAllListeners();
    return finalState;
  }

  public setAutomationTouchReturnSeconds(seconds: number): CaseAutomationState {
    const clamped = Math.max(0.02, Math.min(5, Number.isFinite(seconds) ? seconds : DEFAULT_TOUCH_RETURN_SECONDS));
    const next: CaseAutomationState = {
      ...this.getAutomationState(),
      touchReturnSeconds: clamped,
    };
    this.session.automation = next;
    this.pushAutomationToBackends();
    this.persistCurrentWorkspaceToCase();
    this.notifyAllListeners();
    return next;
  }

  public setAutomationChannelConfig(
    channelNumber: number,
    patch: Partial<AutomationChannelConfig>
  ): CaseAutomationState {
    const posMeters = this.getAudioClockPositionMeters();
    const key = String(Math.max(1, Math.floor(channelNumber)));
    const curBefore = this.getAutomationState();
    const prevCfg: AutomationChannelConfig = curBefore.channelConfigs?.[key] ?? {
      enabled: true,
      mode: 'inherit',
    };
    const nextCfg: AutomationChannelConfig = {
      enabled: patch.enabled !== undefined ? Boolean(patch.enabled) : prevCfg.enabled,
      mode: patch.mode !== undefined ? patch.mode : prevCfg.mode,
    };
    const simulatedNext: CaseAutomationState = {
      ...curBefore,
      channelConfigs: {
        ...(curBefore.channelConfigs ?? {}),
        [key]: nextCfg,
      },
    };
    if (this.activeLatchedSegments.size > 0) {
      this.commitLatchedAutomationPoints(posMeters, (target) => {
        const lane = curBefore.lanes.find((l) => l.target === target);
        const eff = getEffectiveAutomationMode(simulatedNext, target, lane);
        return !eff.enabled || eff.mode !== 'latch';
      });
    }
    const prev = this.getAutomationState();
    const next: CaseAutomationState = {
      ...prev,
      channelConfigs: {
        ...(prev.channelConfigs ?? {}),
        [key]: nextCfg,
      },
    };
    const finalState = this.applyAutomationTransitionAndPush(prev, next, posMeters);
    this.persistCurrentWorkspaceToCase();
    this.notifyAllListeners();
    return finalState;
  }

  public setAutomationTouch(target: AutomationTargetKey, touched: boolean): CaseAutomationState {
    const cur = this.getAutomationState();
    const touchedMap = { ...(cur.touchedTargets ?? {}) };
    const glidesMap = { ...(cur.touchReleaseGlides ?? {}) };
    const { mode: effMode } = getEffectiveAutomationMode(cur, target);
    const tState = this.transport.getState();
    const isPlaying = tState === 'PLAY' || tState === 'RECORD';

    if (touched) {
      touchedMap[target] = true;
      delete glidesMap[target];
    } else {
      delete touchedMap[target];
      if (isPlaying && effMode === 'touch') {
        const lane = cur.lanes.find((l) => l.target === target);
        if (lane && lane.points.length > 0) {
          const releasePos = this.getAudioClockPositionMeters();
          const curVal = extractCurrentTargetValueFromSession(
            target,
            this.session,
            this.hardwareConfig
          );
          const returnSec = Math.max(
            0.02,
            Math.min(5, cur.touchReturnSeconds ?? DEFAULT_TOUCH_RETURN_SECONDS)
          );
          const vel = Math.max(
            0.01,
            Math.abs(this.lastTelemetryVelocityMps) > 1e-4
              ? Math.abs(this.lastTelemetryVelocityMps)
              : this.getActiveNominalSpeedMetersPerSec()
          );
          const endPos = Math.min(
            Math.max(0.1, this.cassette.totalLengthMeters),
            releasePos + vel * returnSec
          );
          if (Number.isFinite(curVal) && endPos > releasePos + 1e-5) {
            glidesMap[target] = {
              startMeters: releasePos,
              endMeters: endPos,
              fromValue: curVal,
            };
          }
        }
      }
    }
    const next: CaseAutomationState = {
      ...cur,
      touchedTargets: touchedMap,
      touchReleaseGlides: glidesMap,
    };
    this.session.automation = next;
    this.pushAutomationToBackends();
    this.notifyAllListeners();
    return next;
  }

  private commitLatchedAutomationPoints(
    positionMeters: number,
    targetFilter?: (target: AutomationTargetKey) => boolean
  ): void {
    if (this.activeLatchedSegments.size === 0) return;
    let cur = this.getAutomationState();
    const ctx = this.getAutomationContext();
    const nextLatched = { ...(cur.latchedTargets ?? {}) };
    let changed = false;

    for (const [target, seg] of Array.from(this.activeLatchedSegments.entries())) {
      if (targetFilter && !targetFilter(target)) continue;
      this.activeLatchedSegments.delete(target);
      if (nextLatched[target]) {
        delete nextLatched[target];
        changed = true;
      }
      const { enabled, mode } = getEffectiveAutomationMode(cur, target);
      if (enabled && mode === 'latch') {
        const startPos = Math.min(seg.startMeters, positionMeters);
        if (positionMeters > startPos + 0.004) {
          cur = deleteAutomationSegment(cur, target, startPos + 0.002, positionMeters - 0.002);
        }
        cur = upsertAutomationPoint(cur, target, positionMeters, seg.value, 0.002, undefined, ctx);
        changed = true;
      }
    }

    if (changed) {
      this.session.automation = {
        ...cur,
        latchedTargets: nextLatched,
      };
      this.pushAutomationToBackends();
      this.persistCurrentWorkspaceToCase();
    }
  }

  public upsertAutomationPoint(
    target: AutomationTargetKey,
    positionMeters: number,
    value: number
  ): CaseAutomationState {
    const next = upsertAutomationPoint(
      this.getAutomationState(),
      target,
      positionMeters,
      value,
      0.004,
      undefined,
      this.getAutomationContext()
    );
    this.session.automation = next;
    this.pushAutomationToBackends();
    this.persistCurrentWorkspaceToCase();
    this.notifyAllListeners();
    return next;
  }

  public removeAutomationPoint(target: AutomationTargetKey, pointId: string): CaseAutomationState {
    const next = removeAutomationPoint(this.getAutomationState(), target, pointId);
    this.session.automation = next;
    this.pushAutomationToBackends();
    this.persistCurrentWorkspaceToCase();
    this.notifyAllListeners();
    return next;
  }

  public clearAutomationLane(target: AutomationTargetKey): CaseAutomationState {
    const cur = clearAutomationLane(this.getAutomationState(), target);
    const glides = { ...(cur.touchReleaseGlides ?? {}) };
    const latched = { ...(cur.latchedTargets ?? {}) };
    delete glides[target];
    delete latched[target];
    this.activeLatchedSegments.delete(target);
    const next: CaseAutomationState = { ...cur, touchReleaseGlides: glides, latchedTargets: latched };
    this.session.automation = next;
    this.pushAutomationToBackends();
    this.syncSmoothConsoleToBackends([target]);
    this.persistCurrentWorkspaceToCase();
    this.notifyAllListeners();
    return next;
  }

  public setAutomationLaneConfig(
    target: AutomationTargetKey,
    patch: { bypassed?: boolean; mode?: 'inherit' | AutomationMode }
  ): CaseAutomationState {
    const posMeters = this.getAudioClockPositionMeters();
    const curBefore = this.getAutomationState();
    const exists = curBefore.lanes.some((l) => l.target === target);
    const buildLanes = (baseState: CaseAutomationState) =>
      exists
        ? baseState.lanes.map((lane) =>
            lane.target === target
              ? {
                  ...lane,
                  ...(patch.bypassed !== undefined ? { bypassed: patch.bypassed } : {}),
                  ...(patch.mode !== undefined ? { mode: patch.mode } : {}),
                }
              : lane
          )
        : [
            ...baseState.lanes,
            (() => {
              const parts = target.startsWith('ch:') ? target.split(':') : null;
              const chIdx = parts && parts.length === 3 ? Number(parts[1]) - 1 : -1;
              const ch = chIdx >= 0 ? this.session.mixer.channels[chIdx] : undefined;
              const machineId = this.hardwareConfig.identity.machineId;
              const meta = describeAutomationTarget(
                target,
                this.session.universalRouting,
                this.hardwareConfig,
                ch?.eqModelId ?? machineId,
                ch?.preampModelId ?? machineId
              );
              return {
                id: `lane-${target}`,
                target,
                label: meta.label,
                min: meta.min,
                max: meta.max,
                defaultValue: meta.defaultValue,
                unit: meta.unit,
                stepCurve: meta.stepCurve,
                interpolation: meta.interpolation,
                bypassed: Boolean(patch.bypassed),
                mode: patch.mode ?? 'inherit',
                points: [],
              };
            })(),
          ];

    if (this.activeLatchedSegments.has(target)) {
      const simNext: CaseAutomationState = { ...curBefore, lanes: buildLanes(curBefore) };
      const simLane = simNext.lanes.find((l) => l.target === target);
      const eff = getEffectiveAutomationMode(simNext, target, simLane);
      if (!eff.enabled || eff.mode !== 'latch') {
        this.commitLatchedAutomationPoints(posMeters, (t) => t === target);
      }
    }

    const prev = this.getAutomationState();
    const next: CaseAutomationState = {
      ...prev,
      lanes: buildLanes(prev),
    };
    const finalState = this.applyAutomationTransitionAndPush(prev, next, posMeters);
    this.persistCurrentWorkspaceToCase();
    this.notifyAllListeners();
    return finalState;
  }

  public isAutomationTargetSupported(target: AutomationTargetKey): boolean {
    return isAutomationTargetSupportedForSession(target, this.session, this.hardwareConfig);
  }

  public listAutomatableTargets(): ListedAutomationTarget[] {
    return listAutomatableTargetsForSession(this.session, this.hardwareConfig);
  }

  public getAutomationTargetValue(target: AutomationTargetKey): number {
    return extractCurrentTargetValueFromSession(target, this.session, this.hardwareConfig);
  }

  /**
   * Headless machine-agnostic parameter setter for any AutomationTargetKey.
   * Synchronizes session, DSP kernel, Worklet, machine extensions, and armed automation recording.
   */
  public setAutomationTargetValue(target: AutomationTargetKey, rawValue: number): boolean {
    if (!Number.isFinite(rawValue)) return false;
    const routing = this.ensureUniversalRouting();
    if (!isAutomationTargetSupportedForSession(target, this.session, this.hardwareConfig)) {
      return false;
    }
    const machineId = this.hardwareConfig.identity.machineId;

    if (target.startsWith('ch:')) {
      const parts = target.split(':');
      if (parts.length !== 3) return false;
      const chIdx = Number(parts[1]) - 1;
      const param = parts[2];
      const ch = this.session.mixer.channels[chIdx];
      if (!Number.isInteger(chIdx) || chIdx < 0 || !ch) return false;

      const value = clampAutomationValue(
        target,
        rawValue,
        routing,
        this.hardwareConfig,
        ch.eqModelId ?? machineId,
        ch.preampModelId ?? machineId
      );

      if (param === 'fxSendA' || param === 'fxSendB') {
        const busId = param === 'fxSendA' ? 'fx-bus-1' : 'fx-bus-2';
        const ensured = this.ensureUniversalRouting();
        const conn = ensured.connections.find(
          (c) =>
            c.type === 'send' &&
            c.sourceNodeId === `ch-${chIdx + 1}` &&
            c.destinationNodeId === busId
        );
        if (!conn) return false;
        this.updateUniversalConnectionParams(conn.id, {
          enabled: value > 1e-4,
          gain: value,
        });
        return true;
      }

      if (machineId === 'clarion-5500' && chIdx < 4) {
        if (param === 'xaEffectAssign') {
          this.updateClarion5500Extension((ext) => {
            const channels = ext.xa5500.channels.map((c, idx) =>
              idx === chIdx ? { ...c, effectAssign: value >= 0.5 } : c
            ) as Clarion5500SystemSessionExtension['xa5500']['channels'];
            return { ...ext, xa5500: { ...ext.xa5500, channels } };
          });
          return true;
        }
        if (param === 'monitorLevel') {
          this.updateClarion5500Extension((ext) => {
            const channels = ext.xa5500.channels.map((c, idx) =>
              idx === chIdx ? { ...c, monitorLevel: value } : c
            ) as Clarion5500SystemSessionExtension['xa5500']['channels'];
            return { ...ext, xa5500: { ...ext.xa5500, channels } };
          });
          return true;
        }
        if (
          param === 'fader' ||
          param === 'pan' ||
          param === 'mute' ||
          param === 'solo' ||
          param === 'trimDb' ||
          param === 'eqLowMidGainDb' ||
          param === 'eqLowMidFreqHz' ||
          param === 'eqMidHighGainDb' ||
          param === 'eqMidHighFreqHz'
        ) {
          this.updateClarion5500Extension((ext) => {
            const channels = ext.xa5500.channels.map((c, idx) => {
              if (idx !== chIdx) return c;
              if (param === 'fader') return { ...c, fader: value };
              if (param === 'pan') return { ...c, pan: value };
              if (param === 'mute') return { ...c, mute: value >= 0.5 };
              if (param === 'solo') return { ...c, solo: value >= 0.5 };
              if (param === 'trimDb') return { ...c, inputTrimDb: value };
              if (param === 'eqLowMidGainDb') return { ...c, bassDb: value };
              if (param === 'eqLowMidFreqHz') return { ...c, eqLowMidFreqHz: value };
              if (param === 'eqMidHighGainDb') return { ...c, trebleDb: value };
              return { ...c, eqMidHighFreqHz: value };
            }) as Clarion5500SystemSessionExtension['xa5500']['channels'];
            return { ...ext, xa5500: { ...ext.xa5500, channels } };
          });
          return true;
        }
      }

      const next: ChannelMixerState = { ...ch };
      switch (param) {
        case 'fader':
          next.fader = value;
          break;
        case 'pan':
          next.pan = value;
          break;
        case 'mute':
          next.mute = value >= 0.5;
          break;
        case 'solo':
          next.solo = value >= 0.5;
          break;
        case 'trimDb':
          next.trimDb = value;
          break;
        case 'lineBGain':
          next.lineBGain = value;
          break;
        case 'auxGain':
          next.auxGain = value;
          break;
        case 'auxPan':
          next.auxPan = value;
          break;
        case 'auxMode':
          next.auxMode = value >= 1.5 ? 'post' : value >= 0.5 ? 'pre' : 'off';
          break;
        case 'aux2Gain':
          next.aux2Gain = value;
          break;
        case 'aux2Pan':
          next.aux2Pan = value;
          break;
        case 'aux2Mode':
          next.aux2Mode = value >= 1.5 ? 'post' : value >= 0.5 ? 'pre' : 'off';
          break;
        case 'eqLowMidGainDb':
          next.eqLowMidGainDb = value;
          break;
        case 'eqLowMidFreqHz':
          next.eqLowMidFreqHz = value;
          break;
        case 'eqMidHighGainDb':
          next.eqMidHighGainDb = value;
          break;
        case 'eqMidHighFreqHz':
          next.eqMidHighFreqHz = value;
          break;
        case 'eqHighGainDb':
          next.eqHighGainDb = value;
          break;
        case 'eqHighFreqHz':
          next.eqHighFreqHz = value;
          break;
        case 'tapeCueGain':
          next.tapeCueGain = value;
          break;
        case 'tapeCuePan':
          next.tapeCuePan = value;
          break;
        case 'monmixLevel':
          next.monmixLevel = value;
          break;
        case 'monitorLevel':
          next.monitorLevel = value;
          break;
        case 'busAssignGroup':
          next.busAssignGroup = value >= 1.5 ? '3-4' : value >= 0.5 ? '1-2' : 'off';
          break;
        case 'busLAssign':
          next.busLAssign = value >= 1.5 ? 3 : value >= 0.5 ? 1 : 'off';
          break;
        case 'busRAssign':
          next.busRAssign = value >= 1.5 ? 4 : value >= 0.5 ? 2 : 'off';
          break;
        case 'pgmAssign0':
        case 'pgmAssign1':
        case 'pgmAssign2':
        case 'pgmAssign3': {
          const b = Number(param.slice('pgmAssign'.length));
          const arr: [boolean, boolean, boolean, boolean] = [
            ...(next.pgmAssign ?? [false, false, false, false]),
          ] as [boolean, boolean, boolean, boolean];
          arr[b] = value >= 0.5;
          next.pgmAssign = arr;
          break;
        }
        default:
          return false;
      }
      this.updateChannel(chIdx, next);
      return true;
    }

    const value = clampAutomationValue(target, rawValue, routing, this.hardwareConfig);

    if (target === 'master:fader') {
      this.setMasterFader(value);
      return true;
    }
    if (target === 'auxReturn:gain') {
      this.setAuxReturnGain(value);
      return true;
    }
    if (target === 'master:phonesLevel') {
      this.setPhonesLevel(value);
      return true;
    }
    if (target === 'master:auxIn1Level') {
      this.setFostexAuxInLevels(value, this.session.mixer.auxIn2Level ?? 1);
      return true;
    }
    if (target === 'master:auxIn2Level') {
      this.setFostexAuxInLevels(this.session.mixer.auxIn1Level ?? 1, value);
      return true;
    }
    if (target === 'master:insertChainBypass') {
      const ensured = this.ensureUniversalRouting();
      const conn =
        ensured.connections.find((c) => c.id === 'conn-insert-master') ??
        ensured.connections.find(
          (c) => c.type === 'insert' && c.sourceNodeId === 'master:master-bus'
        );
      if (!conn) return false;
      this.updateUniversalConnectionParams(conn.id, { chainBypassed: value >= 0.5 });
      return true;
    }
    if (target.startsWith('master:fxBusBypass:')) {
      const busId = target.slice('master:fxBusBypass:'.length);
      this.updateUniversalReturnState(busId, { chainBypassed: value >= 0.5 });
      return true;
    }

    if (machineId === 'yamaha-mt44') {
      if (
        target === 'master:mm30AuxInLevel' ||
        target === 'master:graphicEqEnabled' ||
        target.startsWith('master:graphicEqBand:') ||
        target === 'master:echoEnabled' ||
        target === 'master:echoTime' ||
        target === 'master:echoRepeat' ||
        target === 'master:echoLevel'
      ) {
        this.updateYamahaMt44Extension((ext) => {
          const mm30 = { ...((ext.mm30 as Mm30SessionState | undefined) ?? createDefaultMm30SessionState()) };
          if (target === 'master:mm30AuxInLevel') {
            mm30.auxInLevel = value;
          } else if (target === 'master:graphicEqEnabled') {
            mm30.graphicEqEnabled = value >= 0.5;
          } else if (target.startsWith('master:graphicEqBand:')) {
            const b = Math.max(0, Math.min(6, Math.round(Number(target.slice('master:graphicEqBand:'.length)))));
            const bands = [...mm30.graphicEqBandsDb] as Mm30SessionState['graphicEqBandsDb'];
            bands[b] = value;
            mm30.graphicEqBandsDb = bands;
          } else if (target === 'master:echoEnabled') {
            mm30.echo = { ...mm30.echo, enabled: value >= 0.5 };
          } else if (target === 'master:echoTime') {
            mm30.echo = { ...mm30.echo, time: value };
          } else if (target === 'master:echoRepeat') {
            mm30.echo = { ...mm30.echo, repeat: value };
          } else if (target === 'master:echoLevel') {
            mm30.echo = { ...mm30.echo, level: value };
          }
          return { ...ext, mm30: mm30 as unknown as Record<string, unknown> };
        });
        return true;
      }
    } else if (machineId === 'clarion-5500') {
      if (
        target === 'master:graphicEqEnabled' ||
        target.startsWith('master:graphicEqBand:') ||
        target === 'master:echoMode' ||
        target === 'master:echoDelayMs' ||
        target === 'master:echoRepeat' ||
        target === 'master:echoLevel'
      ) {
        this.updateClarion5500Extension((ext) => {
          const xa = { ...ext.xa5500 };
          if (target === 'master:graphicEqEnabled') {
            xa.graphicEqEnabled = value >= 0.5;
          } else if (target.startsWith('master:graphicEqBand:')) {
            const b = Math.max(0, Math.min(6, Math.round(Number(target.slice('master:graphicEqBand:'.length)))));
            const bands = [...xa.graphicEqBandsDb] as typeof xa.graphicEqBandsDb;
            bands[b] = value;
            xa.graphicEqBandsDb = bands;
          } else if (target === 'master:echoMode') {
            xa.echo = {
              ...xa.echo,
              mode: value >= 1.5 ? 'echo-2' : value >= 0.5 ? 'echo-1' : 'off',
            };
          } else if (target === 'master:echoDelayMs') {
            xa.echo = { ...xa.echo, delayMs: value };
          } else if (target === 'master:echoRepeat') {
            xa.echo = { ...xa.echo, repeat: value };
          } else if (target === 'master:echoLevel') {
            xa.echo = { ...xa.echo, level: value };
          }
          return { ...ext, xa5500: xa };
        });
        return true;
      }
    }

    if (target.startsWith('monmix:')) {
      const parts = target.split(':');
      const tr = Number(parts[1]) - 1;
      if (!Number.isInteger(tr) || tr < 0 || tr >= 4) return false;
      this.updateFostexX15Extension((ext) => {
        const monmix = ext.monmix.map((m, idx) =>
          idx !== tr
            ? m
            : parts[2] === 'pan'
            ? { ...m, pan: value }
            : { ...m, gain: value }
        ) as FostexX15SystemSessionExtension['monmix'];
        return { ...ext, monmix };
      });
      return true;
    }

    if (target.startsWith('return:')) {
      const parts = target.split(':');
      if (parts.length !== 3) return false;
      const retId = parts[1];
      const param = parts[2];
      if (param === 'volume') this.updateUniversalReturnState(retId, { volume: value });
      else if (param === 'pan') this.updateUniversalReturnState(retId, { pan: value });
      else if (param === 'mute') this.updateUniversalReturnState(retId, { mute: value >= 0.5 });
      else if (param === 'solo') this.updateUniversalReturnState(retId, { solo: value >= 0.5 });
      else if (param === 'chainBypassed') {
        this.updateUniversalReturnState(retId, { chainBypassed: value >= 0.5 });
      } else return false;
      return true;
    }

    if (target.startsWith('bus:')) {
      const parts = target.split(':');
      if (parts.length !== 3) return false;
      const busId = parts[1];
      const param = parts[2];
      if (param === 'gain') this.updateUniversalBusState(busId, { gain: value });
      else if (param === 'pan') this.updateUniversalBusState(busId, { pan: value });
      else if (param === 'muted') this.updateUniversalBusState(busId, { muted: value >= 0.5 });
      else if (param === 'chainBypassed') {
        this.updateUniversalBusState(busId, { chainBypassed: value >= 0.5 });
      } else return false;
      return true;
    }

    if (target.startsWith('fx:')) {
      const firstColon = target.indexOf(':');
      const secondColon = target.indexOf(':', firstColon + 1);
      if (secondColon <= firstColon + 1) return false;
      const slotId = target.slice(firstColon + 1, secondColon);
      const paramKey = target.slice(secondColon + 1);
      if (!slotId || !paramKey) return false;
      if (paramKey === 'bypass') {
        this.updateUniversalSlotParams(slotId, {}, value >= 0.5);
      } else {
        this.updateUniversalSlotParams(slotId, { [paramKey]: value });
      }
      return true;
    }

    return false;
  }

  private recordAutomationChangeIfArmed(target: AutomationTargetKey, value: number): void {
    if (!Number.isFinite(value)) return;
    const state = this.getAutomationState();
    if (!state.enabled) return;
    const tState = this.transport.getState();
    if (tState !== 'PLAY' && tState !== 'RECORD') return;
    const lane = state.lanes.find((l) => l.target === target);
    const { enabled: effEnabled, mode: effMode } = getEffectiveAutomationMode(state, target, lane);
    if (!effEnabled) return;
    const isTouched = Boolean(state.touchedTargets?.[target]);
    if (
      effMode === 'write' ||
      effMode === 'latch' ||
      (effMode === 'touch' && isTouched)
    ) {
      const posMeters = this.getAudioClockPositionMeters();
      let baseState = state;
      if (effMode === 'touch' && state.touchReleaseGlides?.[target]) {
        const glides = { ...(state.touchReleaseGlides ?? {}) };
        delete glides[target];
        baseState = { ...state, touchReleaseGlides: glides };
      }
      if (effMode === 'latch') {
        const existingSeg = this.activeLatchedSegments.get(target);
        this.activeLatchedSegments.set(target, {
          startMeters: existingSeg ? existingSeg.startMeters : posMeters,
          value,
        });
        baseState = {
          ...baseState,
          latchedTargets: {
            ...(baseState.latchedTargets ?? {}),
            [target]: true,
          },
        };
      }
      const updated = upsertAutomationPoint(
        baseState,
        target,
        posMeters,
        value,
        0.006,
        undefined,
        this.getAutomationContext()
      );
      this.session.automation = updated;
      this.pushAutomationToBackends();
    }
  }

  // ---- Realtime Mixdown Capture ----

  public getRealtimeMixdownStatus(): RealtimeMixdownStatus {
    const rmsLinear =
      this.realtimeMixdownSampleCount > 0
        ? Math.sqrt(this.realtimeMixdownSumSq / (2 * this.realtimeMixdownSampleCount))
        : 0;
    const rmsDbfs = rmsLinear > 1e-10 ? 20 * Math.log10(rmsLinear) : -120;
    return {
      recording: this.realtimeMixdownRecording,
      durationSeconds: this.realtimeMixdownSampleCount / Math.max(1, this.session.sampleRate),
      sampleCount: this.realtimeMixdownSampleCount,
      hasRecordedTake: this.hasRealtimeMixdownTake,
      startedAtIso: this.realtimeMixdownStartedAtIso,
      startMeters: this.realtimeMixdownStartMeters,
      currentMeters: this.realtimeMixdownRecording
        ? this.getAudioClockPositionMeters()
        : this.realtimeMixdownEndMeters,
      peakLinear: this.realtimeMixdownPeakLinear,
      rmsDbfs,
      hasClipping: this.realtimeMixdownHasClipping,
      lastError: this.realtimeMixdownLastError,
    };
  }

  public startRealtimeMixdown(): { ok: boolean; error?: string } {
    const compat = this.getCassetteCompatibilityAnalysis();
    if (!compat.canMountNormally && !compat.canMountWithExperimentalLab) {
      return {
        ok: false,
        error: compat.blockedReason ?? 'Soporte físicamente incompatible para captura en tiempo real.',
      };
    }
    this.realtimeMixdownLeftChunks = [];
    this.realtimeMixdownRightChunks = [];
    this.realtimeMixdownSampleCount = 0;
    this.hasRealtimeMixdownTake = false;
    this.realtimeMixdownStartedAtIso = new Date().toISOString();
    this.realtimeMixdownStartMeters = this.getAudioClockPositionMeters();
    this.realtimeMixdownEndMeters = this.realtimeMixdownStartMeters;
    this.realtimeMixdownPeakLinear = 0;
    this.realtimeMixdownSumSq = 0;
    this.realtimeMixdownHasClipping = false;
    this.realtimeMixdownLastError = null;
    this.realtimeMixdownRecording = true;
    this.postWorkletMessage({ type: 'setRealtimeMixdownRecording', enabled: true });
    this.notifyAllListeners();
    return { ok: true };
  }

  public stopRealtimeMixdown(
    deviceUsed = 'Grabador Estéreo Externo (Tiempo Real · 24-bit)',
    options?: {
      versionNumber?: number;
      mixName?: string;
      notes?: string;
      exportConfig?: MixdownExportConfig;
    }
  ): {
    ok: boolean;
    error?: string;
    wavBlob?: Blob;
    externalSupport?: ExternalStereoSupport;
    durationSeconds: number;
    metrics?: MixdownAudioMetrics;
    versionRecord?: MixdownVersionRecord;
  } {
    this.realtimeMixdownRecording = false;
    this.postWorkletMessage({ type: 'setRealtimeMixdownRecording', enabled: false });

    const total = this.realtimeMixdownSampleCount;
    if (total <= 0) {
      const recoveredErr = this.realtimeMixdownLastError
        ? `Error en motor de audio durante la toma en tiempo real: ${this.realtimeMixdownLastError}`
        : 'No se capturó audio durante la toma en tiempo real. Reproducí la cinta con la captura armada.';
      this.notifyAllListeners();
      return {
        ok: false,
        error: recoveredErr,
        durationSeconds: 0,
      };
    }

    const left = new Float32Array(total);
    const right = new Float32Array(total);
    let offset = 0;
    for (let i = 0; i < this.realtimeMixdownLeftChunks.length; i++) {
      const cL = this.realtimeMixdownLeftChunks[i];
      const cR = this.realtimeMixdownRightChunks[i];
      const copyLen = Math.min(cL.length, total - offset);
      left.set(cL.subarray(0, copyLen), offset);
      right.set(cR.subarray(0, copyLen), offset);
      offset += copyLen;
    }

    const endedAtIso = new Date().toISOString();
    const startedAtIso = this.realtimeMixdownStartedAtIso ?? endedAtIso;
    const startMeters = this.realtimeMixdownStartMeters;
    const endMeters = Math.max(startMeters, this.realtimeMixdownEndMeters, this.getAudioClockPositionMeters());

    const sampleRate = this.session.sampleRate || PROJECT_SAMPLE_RATE;
    const wavArrayBuffer = encodePcmWav([left, right], sampleRate, PROJECT_PCM_BIT_DEPTH);
    const wavBlob = new Blob([wavArrayBuffer], { type: 'audio/wav' });
    const metrics = measureStereoAudioMetrics(left, right, sampleRate);
    const versionNumber = options?.versionNumber ?? 1;
    const mixName =
      options?.mixName?.trim() || `${this.cassette.shellState.label} — Mix Tiempo Real v${versionNumber}`;

    const externalSupport = createExternalStereoSupport({
      id: `ext-rt-${Date.now()}`,
      title: mixName,
      deviceUsed,
      sourceMachineId: this.session.machineId,
      sourceCassetteId: this.cassette.id,
      sampleRate,
      left,
      right,
    });

    const versionRecord: MixdownVersionRecord = {
      id: `mix-rt-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      versionNumber,
      name: mixName,
      notes: options?.notes?.trim() ?? '',
      createdAtIso: endedAtIso,
      startedAtIso,
      endedAtIso,
      startMeters,
      endMeters,
      captureMode: 'realtime',
      machineId: this.session.machineId,
      sessionId: this.session.id,
      cassetteId: this.cassette.id,
      cassetteLabel: this.cassette.shellState.label,
      deviceUsed,
      sampleRate,
      bitDepth: 24,
      durationSeconds: total / sampleRate,
      leftChannel: left,
      rightChannel: right,
      metrics,
      warnings: metrics.hasClipping
        ? [`Se detectaron ${metrics.clippedSamples} muestras con clipping durante la toma en vivo.`]
        : [],
      mixerSnapshot: JSON.parse(JSON.stringify(this.session.mixer)),
      routingSnapshot: cloneUniversalRoutingConfig(this.ensureUniversalRouting()),
      automationSnapshot: sanitizeCaseAutomationState(
        this.getAutomationState(),
        this.getAutomationContext()
      ),
      machineExtensionsSnapshot: this.session.machineExtensions
        ? JSON.parse(JSON.stringify(this.session.machineExtensions))
        : undefined,
      auxReturnGain: this.auxReturnGainState,
      auxLoopback: this.auxLoopbackState,
      ...(options?.exportConfig ? { exportConfig: JSON.parse(JSON.stringify(options.exportConfig)) } : {}),
      exports: [],
    };

    this.session.history.push({
      id: `op-mix-rt-${Date.now()}`,
      timestampIso: endedAtIso,
      type: 'export-mixdown',
      detail: `Mixdown en tiempo real capturado (${(total / sampleRate).toFixed(2)}s, pico ${metrics.peakDbfs.toFixed(1)} dBFS, ${sampleRate / 1000}kHz 24-bit PCM).`,
    });
    this.notifyAllListeners();

    return {
      ok: true,
      wavBlob,
      externalSupport,
      durationSeconds: total / sampleRate,
      metrics,
      versionRecord,
    };
  }

  private isActivelyRecordingNow(): boolean {
    if (this.activeRecordStartMeters !== null) return true;
    const state = this.transport.getState();
    if (state === 'RECORD') return true;
    if (state === 'PLAY') {
      if (this.activeFostexLiveTrackStartMeters.some((m) => m !== null)) return true;
      if (this.activeYamahaLiveTrackStartMeters.some((m) => m !== null)) return true;
      if (
        this.hardwareConfig.controls.hasTrackRecStateMachine &&
        this.session.trackRecStates?.some((s) => s === 'record')
      ) {
        return true;
      }
      if (
        this.hardwareConfig.identity.machineId === 'clarion-5500' &&
        Boolean(this.session.machineExtensions?.['clarion-5500']?.xd5500?.punchInArmed)
      ) {
        return true;
      }
      if (this.isCutecPlayPunchActive(state)) {
        return true;
      }
    }
    return false;
  }

  public getPerformanceProfile(): PerformanceProfileId {
    return this.performanceProfileState;
  }

  public setPerformanceProfile(profile: PerformanceProfileId): void {
    const spec = resolvePerformanceProfile(profile);
    const currentSpec = resolvePerformanceProfile(this.performanceProfileState);
    if (
      this.isActivelyRecordingNow() &&
      spec.maxOversamplingFactor !== currentSpec.maxOversamplingFactor
    ) {
      // Never alter oversampling latency mid-take; defer cleanly until punch-out / STOP
      this.pendingPerformanceProfileState = spec.id;
      this.postWorkletMessage({ type: 'setPerformanceProfile', profile: spec.id });
      this.notifyAllListeners();
      return;
    }
    this.pendingPerformanceProfileState = null;
    this.performanceProfileState = spec.id;
    this.fallbackPerfTracker.setProfile(spec.id);
    this.perfStatsSlot.activeProfile = spec.id;
    this.workletLatencyTelemetryDirty = true;
    this.kernel?.setPerformanceProfile(spec.id);
    this.postWorkletMessage({ type: 'setPerformanceProfile', profile: spec.id });
    if (
      this.audioBackend === 'scriptprocessor-fallback' &&
      this.ctx &&
      this.fallbackProcessorNode
    ) {
      const oldNode = this.fallbackProcessorNode;
      oldNode.onaudioprocess = null;
      try {
        oldNode.disconnect();
      } catch {
        // ignore
      }
      this.fallbackProcessorNode = null;
      this.attachScriptProcessorFallback(this.ctx);
    } else {
      this.recomputeAndPushLatencyCompensation();
    }
    this.notifyAllListeners();
  }

  public isPerformanceInstrumentationEnabled(): boolean {
    return this.performanceInstrumentationEnabled;
  }

  public setPerformanceInstrumentationEnabled(enabled: boolean): void {
    const next = Boolean(enabled);
    this.performanceInstrumentationEnabled = next;
    this.fallbackPerfTracker.setEnabled(next);
    if (!next) {
      this.hasPerfStats = false;
      this.perfStatsSlot.enabled = false;
    } else {
      this.perfStatsSlot.enabled = true;
    }
    this.postWorkletMessage({ type: 'setPerformanceInstrumentation', enabled: next });
    this.onUpdate?.();
  }

  public getPerformanceStats(): DspPerformanceStats | null {
    if (!this.performanceInstrumentationEnabled) return null;
    if (this.audioBackend === 'scriptprocessor-fallback' && this.fallbackPerfTracker.isEnabled()) {
      this.fallbackPerfTracker.fillSnapshot(this.perfStatsSlot);
      return { ...this.perfStatsSlot };
    }
    if (this.hasPerfStats) {
      return { ...this.perfStatsSlot };
    }
    return createInitialPerformanceStats(
      this.session.sampleRate || PROJECT_SAMPLE_RATE,
      this.performanceProfileState,
      true
    );
  }

  public resetPerformanceStats(): void {
    this.fallbackPerfTracker.resetCounters();
    this.fallbackInputSrcConversions = 0;
    this.fallbackOutputSrcConversions = 0;
    this.workletInputSrcConversions = 0;
    this.workletOutputSrcConversions = 0;
    copyPerformanceStats(
      this.perfStatsSlot,
      createInitialPerformanceStats(
        this.session.sampleRate || PROJECT_SAMPLE_RATE,
        this.performanceProfileState,
        this.performanceInstrumentationEnabled
      )
    );
    this.hasPerfStats = false;
    this.postWorkletMessage({ type: 'resetPerformanceStats' });
    this.onUpdate?.();
  }

  public getAudioBackendStatus(): {
    backend: AudioRealtimeBackend;
    deviceSampleRate: number;
    projectSampleRate: SessionSampleRate;
    srcActive: boolean;
    sampleRateMismatchWarning: string | null;
    pcmBitDepth: 24;
    workletErrorCount: number;
    workletError: string | null;
    performanceProfile: PerformanceProfileId;
    performanceInstrumentationEnabled: boolean;
    inputSrcConversions: number;
    outputSrcConversions: number;
  } {
    const usingFallback = this.audioBackend === 'scriptprocessor-fallback';
    return {
      backend: this.audioBackend,
      deviceSampleRate: this.deviceSampleRate,
      projectSampleRate: this.session.sampleRate,
      srcActive: this.srcActive,
      sampleRateMismatchWarning: this.sampleRateMismatchWarning,
      pcmBitDepth: PROJECT_PCM_BIT_DEPTH,
      workletErrorCount: this.workletErrorCount,
      workletError: this.workletError,
      performanceProfile: this.performanceProfileState,
      performanceInstrumentationEnabled: this.performanceInstrumentationEnabled,
      inputSrcConversions: usingFallback
        ? this.fallbackInputSrcConversions
        : this.workletInputSrcConversions,
      outputSrcConversions: usingFallback
        ? this.fallbackOutputSrcConversions
        : this.workletOutputSrcConversions,
    };
  }

  public getImmutableSourceAsset(id: string): ImmutableSourceAsset | undefined {
    return this.immutableSources.get(id);
  }

  public listSourceAssets(): ImmutableSourceAsset[] {
    return Array.from(this.immutableSources.values());
  }

  public injectWorkletTestError(message?: string): void {
    this.postWorkletMessage({ type: 'injectTestError', message });
  }

  public setAvailablePhysicalInputs(count: number): void {
    this.availablePhysicalInputs = Math.max(1, Math.min(MAX_PHYSICAL_AUDIO_CHANNELS, Math.floor(count)));
    this.kernel?.setAvailablePhysicalInputs(this.availablePhysicalInputs);
    this.postWorkletMessage({ type: 'availablePhysicalInputs', value: this.availablePhysicalInputs });
    this.onUpdate?.();
  }

  public getConnectionDiagnostics(): ConnectionDiagnosticsSnapshot {
    const liveLevels = this.getChannelInputSignalLevels();
    const detectedInputs = this.listAudioInputDevices();
    const detectedOutputs: AudioOutputDeviceInfo[] = this.enumeratedOutputDevices.map((d) => ({ ...d }));
    const secureContext = typeof window === 'undefined' ? true : window.isSecureContext !== false;
    let permissionsPolicyAllowed = true;
    if (typeof document !== 'undefined') {
      const docPolicy = document as unknown as {
        permissionsPolicy?: { allowsFeature?: (name: string) => boolean };
        featurePolicy?: { allowsFeature?: (name: string) => boolean };
      };
      const allowed =
        docPolicy.permissionsPolicy?.allowsFeature?.('microphone') ??
        docPolicy.featurePolicy?.allowsFeature?.('microphone');
      if (allowed === false) permissionsPolicyAllowed = false;
    }
    const md = this.getMediaDevicesApi();
    const mediaDevicesAvailable = Boolean(md?.getUserMedia);
    const micConnected = this.micStream !== null || this.deviceStreams.size > 0;

    const resolvedRouting = this.hardwareConfig.recording.resolveRouting(
      this.session.recordingMode,
      this.session.mixer.channels,
      this.availablePhysicalInputs
    );

    const hasFatalError =
      Boolean(this.audioEngineError) ||
      Boolean(this.workletError) ||
      !secureContext ||
      !permissionsPolicyAllowed ||
      this.lastAudioErrorCategory === 'permission-denied' ||
      this.lastAudioErrorCategory === 'no-device' ||
      this.lastAudioErrorCategory === 'device-busy' ||
      this.lastAudioErrorCategory === 'device-disconnected' ||
      this.lastAudioErrorCategory === 'audio-engine-error' ||
      this.micPermissionState === 'denied' ||
      (this.hasCompletedEnumeration && this.hasEnumeratedZeroInputs && !micConnected);

    let category: AudioDiagnosticCategory = 'none';
    if (this.audioEngineError || this.workletError || this.lastAudioErrorCategory === 'audio-engine-error') {
      category = 'audio-engine-error';
    } else if (
      !secureContext ||
      !permissionsPolicyAllowed ||
      this.lastAudioErrorCategory === 'permission-denied' ||
      this.micPermissionState === 'denied'
    ) {
      category = 'permission-denied';
    } else if (this.lastAudioErrorCategory === 'device-disconnected') {
      category = 'device-disconnected';
    } else if (this.lastAudioErrorCategory === 'device-busy') {
      category = 'device-busy';
    } else if (
      this.lastAudioErrorCategory === 'no-device' ||
      (this.hasCompletedEnumeration && this.hasEnumeratedZeroInputs && !micConnected)
    ) {
      category = 'no-device';
    }

    const routingAuditReport = this.getInputRoutingAuditReport();
    const auditMap = new Map(
      routingAuditReport.channels.map((a) => [a.channelIndex, a])
    );

    const channels: ChannelConnectionDiagnostic[] = this.session.mixer.channels.map((ch, idx) => {
      const devId = ch.audioInputDeviceId ?? 'default';
      const inCh = ch.audioInputChannel ?? 1;
      const devInfo = resolveDeviceInfoFromIdOrAlias(detectedInputs, devId) ?? undefined;
      const directStreamEntry = this.deviceStreams.get(devId);
      const siblingForDefault =
        devId === 'default'
          ? this.findSiblingHardwareDeviceForDefault(
              typeof directStreamEntry?.trackSettings?.deviceId === 'string'
                ? directStreamEntry.trackSettings.deviceId
                : undefined,
              typeof directStreamEntry?.trackSettings?.groupId === 'string'
                ? directStreamEntry.trackSettings.groupId
                : undefined,
              directStreamEntry?.trackLabel
            )
          : undefined;
      const siblingStreamEntry = siblingForDefault
        ? this.deviceStreams.get(siblingForDefault.deviceId)
        : undefined;
      const streamEntry =
        directStreamEntry ??
        (devId === 'default'
          ? (siblingStreamEntry ?? (this.deviceStreams.size === 1 ? this.deviceStreams.values().next().value : undefined))
          : undefined);
      const isSynth = devId === 'test-synth';
      const streamConnected = isSynth ? Boolean(this.ctx) : Boolean(streamEntry);
      const availDevCh = isSynth
        ? 1
        : (streamEntry?.channelCount ?? devInfo?.channelCount ?? 0);
      const peak = Math.max(liveLevels[idx] ?? 0, this.lastSignalPeakPerChannel[idx] ?? 0);
      const signalVerified = Boolean(this.signalObservedPerChannel[idx]);
      const isExternal = isExternalChannelInput(ch.inputSelect);
      const streamInterrupted =
        !isSynth &&
        streamConnected &&
        Boolean(
          streamEntry?.streamInterrupted ||
            this.interruptedDeviceIds.has(streamEntry?.deviceId ?? devId)
        );

      const armedTracks: Array<1 | 2 | 3 | 4> = [];
      for (const assign of resolvedRouting.assignments) {
        if (assign.contributingChannels.includes(idx)) {
          armedTracks.push((assign.trackIndex + 1) as 1 | 2 | 3 | 4);
        }
      }

      let status: DiagnosticSeverity = 'yellow';
      let statusText = 'Pendiente de verificación de señal';

      if (this.audioEngineError) {
        status = 'red';
        statusText = 'Motor de audio con error';
      } else if (!isExternal) {
        if (ch.inputSelect === 'tape' && idx < 4) {
          const hasTapeAudio = this.tape.getAllocatedChunkIds(idx).length > 0;
          status = 'yellow';
          statusText = hasTapeAudio
            ? 'Fuente CINTA lista (comprobar audio en salida física)'
            : 'Fuente CINTA sin audio grabado en pista';
        } else {
          status = 'yellow';
          statusText = 'Canal en OFF (sin entrada asignada)';
        }
      } else if (hasFatalError && !isSynth) {
        status = 'red';
        if (category === 'permission-denied') statusText = 'Permiso de micrófono denegado o bloqueado';
        else if (category === 'device-disconnected') statusText = 'Dispositivo USB desconectado';
        else if (category === 'device-busy') statusText = 'Placa ocupada por otra aplicación';
        else if (category === 'no-device') statusText = 'Sin placa física detectada';
        else statusText = 'Error al abrir entrada de audio';
      } else if (streamConnected && availDevCh > 0 && inCh > availDevCh) {
        status = 'red';
        statusText = `Entrada física ${inCh} excede los ${availDevCh} canales abiertos del dispositivo`;
      } else if (streamInterrupted) {
        status = 'yellow';
        statusText = 'Flujo interrumpido temporalmente por el sistema; esperando reanudación';
      } else if (streamConnected && signalVerified) {
        status = 'green';
        statusText = isSynth
          ? 'Flujo verificado (Sinte interno)'
          : 'Conexión y flujo de señal real comprobados';
      } else if (streamConnected) {
        status = 'yellow';
        statusText = 'Conectado pero sin señal entrante aún (verificá ganancia/instrumento)';
      } else {
        status = 'yellow';
        statusText = 'Pendiente de conectar / autorizar placa y enviar señal';
      }

      const resolvedInputDescriptor =
        devInfo?.physicalInputs?.find((p) => p.inputChannel === inCh) ??
        buildPhysicalInputDescriptors(Math.max(inCh, availDevCh || 2), isSynth).find(
          (p) => p.inputChannel === inCh
        );

      return {
        channelIndex: idx,
        channelNumber: (idx + 1) as 1 | 2 | 3 | 4 | 5 | 6,
        inputSelect: ch.inputSelect,
        assignedDeviceId: devId,
        assignedDeviceLabel: devInfo?.label ?? (isSynth ? 'Sinte de prueba interno' : devId),
        assignedInputChannel: inCh,
        assignedInputLabel: resolvedInputDescriptor?.label,
        streamConnected,
        availableDeviceChannels: availDevCh,
        liveSignalPeak: peak,
        signalVerified,
        recArmed: ch.recArmed !== false && isExternal && armedTracks.length > 0,
        armedTracks,
        monitorEnabled: Boolean(ch.monitorEnabled),
        monitorSource: ch.monitorSource === 'input' ? 'input' : 'channel',
        monitorLevel: ch.monitorLevel ?? 0,
        status,
        statusText,
        routingAudit: auditMap.get(idx),
      };
    });

    const anyExternalVerified = channels.some(
      (c) => isExternalChannelInput(c.inputSelect) && c.status === 'green'
    );
    const anyChannelRed = channels.some((c) => c.status === 'red');

    let overallStatus: DiagnosticSeverity;
    let summaryText: string;
    let actionHint: string;

    if (category !== 'none' || anyChannelRed) {
      overallStatus = 'red';
      if (category === 'none') category = 'audio-engine-error';
      switch (category) {
        case 'no-device':
          summaryText = 'No se detectó ninguna placa o entrada de audio activa.';
          actionHint =
            'Conectá tu PreSonus AudioBox GO por USB en Windows, verificá en Configuración de sonido de Windows que aparezca como entrada/salida activa y pulsá "Conectar / Detectar Placa".';
          break;
        case 'permission-denied':
          summaryText = 'Permiso denegado o bloqueado por navegador/sistema operativo.';
          actionHint =
            this.audioInputError ??
            'Habilitá el permiso de micrófono en Windows y en el candado del navegador junto a la URL, recargá y volvé a autorizar.';
          break;
        case 'device-busy':
          summaryText = 'Interfaz ocupada en modo exclusivo por otro programa.';
          actionHint =
            'Cerrá DAWs, ASIO exclusivo, OBS o videollamadas que estén bloqueando la placa en Windows y reintentá.';
          break;
        case 'device-disconnected':
          summaryText = 'La interfaz de audio conectada se desconectó durante la sesión.';
          actionHint =
            'Volvé a conectar el cable USB de la placa, esperá 2 segundos a que Windows la reconozca y pulsá "Conectar / Detectar Placa".';
          break;
        case 'audio-engine-error':
        default:
          summaryText =
            this.audioEngineError ??
            this.workletError ??
            this.audioInputError ??
            'Error en el motor de audio Web Audio.';
          actionHint =
            'Verificá que la tasa de muestreo de Windows no esté bloqueada y pulsá "Conectar / Detectar Placa" para reiniciar el flujo.';
          break;
      }
    } else if (anyExternalVerified) {
      overallStatus = 'green';
      category = 'none';
      summaryText = 'Señal física real verificada en tiempo real en la consola.';
      actionHint =
        'Confirmá el audio saliente de auriculares/monitores escuchando tus pistas antes de declarar el sistema listo en campo.';
    } else {
      overallStatus = 'yellow';
      category = 'input-silent';
      summaryText = micConnected
        ? 'Placa conectada, pero aún no se recibió señal de audio entrante.'
        : 'Detección pendiente de autorización y comprobación física de señal.';
      actionHint = micConnected
        ? 'Enviá audio real por IN 1 (Mic/Line) o IN 2 (Line/Inst) y verificá que el pico supere 0.002 para validar en VERDE.'
        : 'Pulsá "Conectar / Detectar Placa", autorizá el navegador y tocá o hablá por la entrada asignada.';
    }

    const audioEngineStatus: DiagnosticSeverity =
      this.audioEngineError || this.workletError
        ? 'red'
        : this.ctx && this.ctx.state === 'running'
        ? 'green'
        : 'yellow';

    const masterOutActive = this.ctx?.state === 'running' && this.session.mixer.masterFader > 0.01;
    const phonesActive = this.ctx?.state === 'running' && this.phonesLevelState > 0.01;

    const latencyPlan = this.estimateLatencyPlan();
    this.lastComputedLatencyPlan = latencyPlan;

    return {
      machineId: this.hardwareConfig.identity.machineId,
      machineName: this.hardwareConfig.identity.displayName,
      overallStatus,
      category,
      summaryText,
      actionHint,
      environment: {
        secureContext,
        permissionsPolicyAllowed,
        mediaDevicesAvailable,
        permissionState: this.micPermissionState,
      },
      audioEngine: {
        backend: this.audioBackend,
        contextState: this.ctx ? this.ctx.state : 'uninitialized',
        deviceSampleRate: this.deviceSampleRate,
        projectSampleRate: this.session.sampleRate,
        srcActive: this.srcActive,
        sampleRateMismatchWarning: this.sampleRateMismatchWarning,
        pcmBitDepth: PROJECT_PCM_BIT_DEPTH,
        error: this.audioEngineError ?? this.workletError,
        status: audioEngineStatus,
        performanceProfile: this.performanceProfileState,
        performanceInstrumentationEnabled: this.performanceInstrumentationEnabled,
        performanceStats: this.getPerformanceStats(),
        latencyBreakdown: latencyPlan.breakdown,
      },
      detectedInputs,
      detectedOutputs,
      hasEnumeratedDevices: this.hasEnumeratedDeviceLabels || this.hasCompletedEnumeration,
      micConnected,
      availablePhysicalInputs: this.availablePhysicalInputs,
      lastError: this.audioEngineError ?? this.audioInputError ?? this.workletError,
      channels,
      inputRoutingAudit: routingAuditReport,
      outputs: {
        masterFader: this.session.mixer.masterFader,
        phonesLevel: this.phonesLevelState,
        auxReturnGain: this.auxReturnGainState,
        monitoringMode: this.session.monitoringMode,
        lineOutStatus: this.audioEngineError
          ? 'red'
          : masterOutActive
          ? 'yellow'
          : 'yellow',
        lineOutNote:
          this.session.mixer.masterFader <= 0.01
            ? 'MASTER en 0.00 — subí Master Fader y comprobá escucha física en Main Out L/R'
            : 'Motor encaminado a destino L/R; requiere verificación auditiva física en monitores',
        phonesStatus: this.audioEngineError ? 'red' : phonesActive ? 'yellow' : 'yellow',
        phonesNote:
          this.phonesLevelState <= 0.01
            ? 'PHONES LEVEL en 0.00 — subí PHONES si monitoreás por auriculares sin sangrado al Master'
            : 'Ruta de auriculares activa por software; requiere comprobación física en salida Phones',
        mixdownWavStatus: 'green',
        mixdownWavNote: `Render offline PCM 24-bit / ${this.session.sampleRate / 1000} kHz verificado automáticamente en DSP`,
      },
    };
  }

  public isDolbyBEnabled(): boolean {
    if (this.hardwareConfig.identity.machineId === 'fostex-x15') {
      return this.getFostexX15Extension().dolbyBEnabled;
    }
    if (this.hardwareConfig.identity.machineId === 'clarion-5500') {
      return this.getClarion5500Extension().xd5500.dolbyBEnabled;
    }
    return (
      this.hardwareConfig.noiseReduction.system === 'dolby-b' &&
      this.hardwareConfig.noiseReduction.enabledByDefault
    );
  }

  public isDolbyCEnabled(): boolean {
    return (
      this.hardwareConfig.noiseReduction.system === 'dolby-c' &&
      !this.session.mixer.dolbyCServiceBypass
    );
  }

  public selectMachine(
    machineId: MachineId,
    options: {
      seedDemo?: boolean;
      preserveWorkspace?: boolean;
      carryPermanentReference?: boolean;
      carryCurrentCassette?: boolean;
    } = {}
  ): {
    ok: boolean;
    resolvedMachineId: MachineId;
    usedFallback: boolean;
    reason?: string;
  } {
    this.stop();
    const prevMachineId = this.hardwareConfig.identity.machineId;
    const prevCassette = this.cassette;
    const prevTape = this.tape;
    this.persistCurrentWorkspaceToCase();

    this.releaseInactiveRuntimeResourcesOnSwitch();
    this.activeRecordStartMeters = null;
    this.activeRecordTracks = [];
    this.activeFostexLiveTrackStartMeters.fill(null);
    this.activeYamahaLiveTrackStartMeters.fill(null);
    this.lastShuttleMeters = 0;
    this.loopError = null;

    const shouldPreserve = options.preserveWorkspace !== false;
    const shouldCarryPermanentRef =
      prevCassette?.isPermanentReference === true &&
      shouldPreserve &&
      options.carryPermanentReference !== false;
    const shouldCarryTape = Boolean(options.carryCurrentCassette) || shouldCarryPermanentRef;

    const activated = this.caseHost.activateMachine(machineId, {
      preserveExisting: shouldPreserve,
      sampleRate: this.session.sampleRate,
    });
    const resolved = activated.resolved;
    const ws = activated.workspace;

    this.hardwareConfig = resolved.hardwareConfig;
    this._machine = resolved.machine;
    this.recordingEngine.setHardwareConfig(this.hardwareConfig);
    this.resizeTelemetryBuffersForActiveMachine();

    const compatForCarry = shouldCarryTape
      ? analyzeTapeCompatibility(prevCassette, this.hardwareConfig, {
          experimentalLab: this.experimentalLabConfig,
        })
      : null;
    const canCarryOntoTarget =
      shouldCarryTape &&
      Boolean(compatForCarry?.canMountNormally || compatForCarry?.canMountWithExperimentalLab);

    this.cassette = canCarryOntoTarget ? prevCassette : ws.cassette;
    this.tape = canCarryOntoTarget ? prevTape : ws.tape;
    this.secondaryCassette = ws.secondaryCassette ?? null;
    this.secondaryTape = ws.secondaryTape ?? null;
    this.session = ws.session;
    this.session.cassetteId = this.cassette.id;
    this.auxReturnGainState = ws.auxReturnGain;
    this.auxLoopbackState = ws.auxLoopback;
    this.phonesLevelState = ws.phonesLevel;
    this.availablePhysicalInputs = ws.availablePhysicalInputs;
    this.externalSourceMode = ws.externalSourceMode;
    this.immutableSources.clear();
    for (const [k, v] of ws.immutableSources.entries()) {
      this.immutableSources.set(k, v);
    }

    this.transport = new TransportEngine(
      this.cassette.totalLengthMeters,
      this.hardwareConfig.transport,
      this.hardwareConfig.cassette.defaultFormatSpec,
      extractTransportControls(this.hardwareConfig.controls)
    );
    this.transport.setMediumWowFlutterPercent(
      computeCassetteAdditionalWowFlutterPercent(this.cassette)
    );
    if (canCarryOntoTarget) {
      const clampedPos = Math.max(
        0,
        Math.min(this.cassette.totalLengthMeters, this.cassette.currentPositionMeters ?? 0)
      );
      this.transport.restoreSnapshot({
        ...this.transport.getSnapshot(),
        positionMeters: clampedPos,
      });
    } else {
      this.transport.restoreSnapshot(ws.transportSnapshot);
    }
    this.syncCassetteDurationForActiveSpeed();
    this.session.automation = sanitizeCaseAutomationState(
      this.session.automation,
      this.getAutomationContext()
    );

    this.releaseLocalKernel();
    if (this.deviceStreams.size > 0) {
      this.availablePhysicalInputs = Math.max(
        this.availablePhysicalInputs,
        this.recomputeAvailablePhysicalInputs()
      );
    }
    if (canCarryOntoTarget && this.cassette.isPermanentReference) {
      this.configureActiveSessionForMountedPermanentReference();
      this.recomputeTrackSignalActivity();
    } else if (!canCarryOntoTarget && !activated.restoredExisting && options.seedDemo === true) {
      this.seedDemoCassetteContent();
    } else {
      this.recomputeTrackSignalActivity();
    }
    if (this.hardwareConfig.identity.machineId === 'yamaha-mt44') {
      this.syncSessionMixerFromYamahaMt44Extension(this.getYamahaMt44Extension(), false);
    } else if (this.hardwareConfig.identity.machineId === 'clarion-5500') {
      this.syncSessionMixerFromClarion5500Extension(this.getClarion5500Extension(), false);
    } else if (this.hardwareConfig.identity.machineId === 'fostex-x15') {
      this.syncSessionMixerFromFostexX15Extension(this.getFostexX15Extension(), false);
    } else if (this.hardwareConfig.identity.machineId === 'cutec-mr402') {
      this.syncSessionMixerFromCutecMr402Extension(this.getCutecMr402Extension(), false);
    }
    this.reconcileImplicitDefaultChannelsWithHardware();
    this.syncPreviewHeadCoupler();
    if (this.audioBackend === 'scriptprocessor-fallback') {
      this.ensureLocalKernelSynced(true);
    }
    this.syncSessionToKernel(true, 'full');
    this.syncAudioRateStatus();
    if (this.ctx && Math.abs((this.ctx.sampleRate || this.session.sampleRate) - this.session.sampleRate) >= 0.5) {
      void this.reconfigureAudioContextForSessionRate(this.session.sampleRate).then(() => {
        this.syncAudioRateStatus();
        this.notifyAllListeners();
      });
    }
    this.rebuildInputRoutingMatrix();
    const shouldCaptureBaseline =
      !activated.restoredExisting &&
      !canCarryOntoTarget &&
      options.seedDemo !== true &&
      this.tape.getTotalAllocatedChunkCount() === 0 &&
      this.immutableSources.size === 0;
    this.persistCurrentWorkspaceToCase(shouldCaptureBaseline);
    this.releaseInactiveCaseWorkspaces(
      prevMachineId !== resolved.resolvedMachineId ? prevMachineId : undefined
    );
    this.notifyAllListeners();

    return {
      ok: !resolved.usedFallback,
      resolvedMachineId: resolved.resolvedMachineId,
      usedFallback: resolved.usedFallback,
      reason: resolved.reason,
    };
  }

  public resetToDemoCassette(sampleRateOverride?: SessionSampleRate): void {
    this.stop();
    this.resetCachedLiveTelemetry();
    this.explicitlyBoundDefaultChannels.clear();
    const targetRate = resolveSessionSampleRate(
      sampleRateOverride ?? this.session.sampleRate,
      PROJECT_SAMPLE_RATE
    );
    this.cassette = createCassetteState({
      id: `cas-demo-1982-${Date.now()}`,
      label: 'SESIÓN 1982 · TDK SA',
      formulationId: 'tdk-sa',
      lengthCode: this.hardwareConfig.cassette.defaultLengthCode,
      hardwareConfig: this.hardwareConfig,
    });
    this.tape = new SparseTapeMedium(
      this.cassette.totalLengthMeters,
      this.hardwareConfig.cassette.defaultFormatSpec.nominalSpeedMetersPerSec,
      targetRate,
      this.hardwareConfig.controls.trackCount
    );
    if (this.hardwareConfig.controls.hasSecondaryStereoDeck) {
      const secBase = createCassetteState({
        id: `cas-sec-demo-${Date.now()}`,
        label: 'MASTER ESTÉREO · XA-5500',
        formulationId: 'tdk-sa',
        lengthCode: 'C-60',
      });
      this.secondaryCassette = {
        ...secBase,
        format: 'conventional-stereo-cassette',
        originMachineId: this.hardwareConfig.identity.machineId,
        totalLengthMeters: 85.725,
        durationMinutes: 30,
      };
      this.secondaryTape = new SparseTapeMedium(85.725, 0.047625, targetRate, 2);
    } else {
      this.secondaryCassette = null;
      this.secondaryTape = null;
    }
    this.transport = new TransportEngine(
      this.cassette.totalLengthMeters,
      this.hardwareConfig.transport,
      this.hardwareConfig.cassette.defaultFormatSpec,
      extractTransportControls(this.hardwareConfig.controls)
    );
    this.transport.setMediumWowFlutterPercent(
      computeCassetteAdditionalWowFlutterPercent(this.cassette)
    );
    this.releaseLocalKernel();
    this.auxReturnGainState = 0;
    this.auxLoopbackState = false;
    this.phonesLevelState = 0;
    this.session = createInitialSessionForMachine({
      id: `sess-demo-${Date.now()}`,
      cassetteId: this.cassette.id,
      machineId: this.hardwareConfig.identity.machineId,
      sampleRate: targetRate,
      title: 'Sesión Demo 1982',
    });
    this.previewHeadCoupler.setSampleRate(targetRate);
    this.seedDemoCassetteContent();
    this.session.automation = sanitizeCaseAutomationState(
      this.session.automation,
      this.getAutomationContext()
    );
    this.syncPreviewHeadCoupler();
    if (this.audioBackend === 'scriptprocessor-fallback') {
      this.ensureLocalKernelSynced(true);
    }
    this.syncSessionToKernel(true, 'full');
    this.syncAudioRateStatus();
    if (this.ctx && Math.abs((this.ctx.sampleRate || targetRate) - targetRate) >= 0.5) {
      void this.reconfigureAudioContextForSessionRate(targetRate).then(() => {
        this.syncAudioRateStatus();
        this.notifyAllListeners();
      });
    }
    this.rebuildInputRoutingMatrix();
    this.persistCurrentWorkspaceToCase();
    this.notifyAllListeners();
  }

  public getTapeMedium(): SparseTapeMedium {
    return this.tape;
  }

  public getCassetteBundle(): StoredCassetteBundle {
    const maxActiveSeconds = Math.max(
      this.cassette.durationMinutes * 60,
      this.tape.totalSamplesPerTrack / Math.max(1, this.session.sampleRate)
    );
    return {
      state: this.cassette,
      sampleRate: this.session.sampleRate,
      chunks: serializeTapeMediumToChunks(this.tape, maxActiveSeconds, this.session.sampleRate),
      updatedAtMs: Date.now(),
    };
  }

  public exportPortableCassetteJson(): string {
    return exportPortableCassettePackage(this.cassette, this.tape, this.session.sampleRate);
  }

  public exportPortableSecondaryCassetteJson(): string | null {
    if (!this.secondaryCassette || !this.secondaryTape) return null;
    return exportPortableCassettePackage(
      this.secondaryCassette,
      this.secondaryTape,
      this.session.sampleRate
    );
  }

  public insertCassetteBundle(bundle: StoredCassetteBundle): { ok: boolean; error?: string } {
    const compat = this.analyzeCassetteBundleCompatibility(bundle);
    if (!compat.canMountNormally && !compat.canMountWithExperimentalLab) {
      return {
        ok: false,
        error:
          compat.blockedReason ??
          `El cassette con formato "${bundle.state.format}" no es compatible físicamente con ${this.hardwareConfig.identity.shortName}.`,
      };
    }
    this.stop();
    this.resetCachedLiveTelemetry();
    const targetRate: SessionSampleRate = resolveSessionSampleRate(
      this.session.sampleRate,
      PROJECT_SAMPLE_RATE
    );
    const effectiveBundle: StoredCassetteBundle =
      typeof bundle.sampleRate === 'number' &&
      Number.isFinite(bundle.sampleRate) &&
      bundle.sampleRate > 0
        ? bundle
        : { ...bundle, sampleRate: PROJECT_SAMPLE_RATE };
    const hostSpeed = this.getActiveNominalSpeedMetersPerSec();
    const declaredSpeed = effectiveBundle.state.recordedSpeedMetersPerSec;
    const expectedPhysicalDuration =
      effectiveBundle.state.totalLengthMeters / (Math.max(1e-6, hostSpeed) * 60);
    const hasLegacyDurationOrRateMismatch =
      Math.abs((effectiveBundle.state.durationMinutes ?? expectedPhysicalDuration) - expectedPhysicalDuration) > 0.05 ||
      Math.abs((effectiveBundle.sampleRate ?? targetRate) - targetRate) >= 0.5;
    const isLegacySameFormatWithoutFootprint =
      !effectiveBundle.state.isPermanentReference &&
      effectiveBundle.state.format === this.hardwareConfig.cassette.defaultFormatSpec.formatId &&
      (declaredSpeed === undefined ||
        (Math.abs(declaredSpeed - hostSpeed) < 1e-4 && hasLegacyDurationOrRateMismatch));
    const preparedBundle: StoredCassetteBundle = isLegacySameFormatWithoutFootprint
      ? normalizeCassetteBundleForSpeed(effectiveBundle, hostSpeed, targetRate)
      : {
          ...effectiveBundle,
          state: JSON.parse(JSON.stringify(effectiveBundle.state)) as CassetteState,
        };
    const storageSpeed =
      preparedBundle.state.recordedSpeedMetersPerSec ??
      getPhysicalTapeGeometry(preparedBundle.state.format).nominalSpeedCmPerSec / 100;
    this.cassette = preparedBundle.state;
    this.tape = restoreTapeMediumFromChunks(
      this.cassette,
      preparedBundle.chunks,
      targetRate,
      storageSpeed,
      preparedBundle.sampleRate
    );
    this.transport = new TransportEngine(
      this.cassette.totalLengthMeters,
      this.hardwareConfig.transport,
      this.hardwareConfig.cassette.defaultFormatSpec,
      extractTransportControls(this.hardwareConfig.controls)
    );
    this.transport.setMediumWowFlutterPercent(
      computeCassetteAdditionalWowFlutterPercent(this.cassette)
    );
    if (this.cassette.currentPositionMeters > 0) {
      const snap = this.transport.getSnapshot();
      this.transport.restoreSnapshot({
        ...snap,
        positionMeters: Math.max(0, Math.min(this.cassette.totalLengthMeters, this.cassette.currentPositionMeters)),
      });
    }
    this.syncCassetteDurationForActiveSpeed();
    this.releaseLocalKernel();
    this.session.cassetteId = this.cassette.id;
    this.session.loop = { enabled: false, inMeters: null, outMeters: null };
    this.loopError = null;
    if (this.cassette.isPermanentReference) {
      this.configureActiveSessionForMountedPermanentReference();
    }
    this.session.transport = this.transport.getSnapshot();
    this.syncPreviewHeadCoupler();
    if (this.audioBackend === 'scriptprocessor-fallback') {
      this.ensureLocalKernelSynced(true);
    }
    this.syncSessionToKernel(true, 'full');
    this.pushHeadCouplingToBackends();
    this.recomputeTrackSignalActivity();
    this.persistCurrentWorkspaceToCase();
    this.notifyAllListeners();
    return { ok: true };
  }

  public insertNewBlankCassette(params: {
    label: string;
    formulationId: TapeFormulationId;
    lengthCode: CassetteLengthCode;
  }): void {
    this.stop();
    this.resetCachedLiveTelemetry();
    const form: TapeFormulationId = isValidTapeFormulationId(params.formulationId)
      ? params.formulationId
      : 'tdk-sa';
    this.cassette = createCassetteState({
      id: `cas-${Date.now()}`,
      label: params.label,
      formulationId: form,
      lengthCode: params.lengthCode,
      hardwareConfig: this.hardwareConfig,
    });
    this.tape = new SparseTapeMedium(
      this.cassette.totalLengthMeters,
      this.hardwareConfig.cassette.defaultFormatSpec.nominalSpeedMetersPerSec,
      this.session.sampleRate,
      this.hardwareConfig.controls.trackCount
    );
    this.transport = new TransportEngine(
      this.cassette.totalLengthMeters,
      this.hardwareConfig.transport,
      this.hardwareConfig.cassette.defaultFormatSpec,
      extractTransportControls(this.hardwareConfig.controls)
    );
    this.transport.setMediumWowFlutterPercent(
      computeCassetteAdditionalWowFlutterPercent(this.cassette)
    );
    this.releaseLocalKernel();
    this.auxReturnGainState = 0;
    this.auxLoopbackState = false;
    this.phonesLevelState = 0;
    this.session = createInitialSessionForMachine({
      id: `sess-${Date.now()}`,
      cassetteId: this.cassette.id,
      machineId: this.hardwareConfig.identity.machineId,
      sampleRate: this.session.sampleRate,
      title: params.label,
    });
    this.session.automation = createDefaultAutomationState();
    this.syncPreviewHeadCoupler();
    if (this.audioBackend === 'scriptprocessor-fallback') {
      this.ensureLocalKernelSynced(true);
    }
    this.syncSessionToKernel(true, 'full');
    this.pushHeadCouplingToBackends();
    this.recomputeTrackSignalActivity();
    this.persistCurrentWorkspaceToCase();
    this.notifyAllListeners();
  }

  public getSecondaryCassetteState(): CassetteState | null {
    return this.secondaryCassette;
  }

  public getSecondaryTapeMedium(): SparseTapeMedium | null {
    return this.secondaryTape;
  }

  public getSecondaryCassetteBundle(): StoredCassetteBundle | undefined {
    if (!this.secondaryCassette || !this.secondaryTape) return undefined;
    const maxActiveSeconds = Math.max(
      this.secondaryCassette.durationMinutes * 60,
      this.secondaryTape.totalSamplesPerTrack / Math.max(1, this.session.sampleRate)
    );
    return {
      state: this.secondaryCassette,
      sampleRate: this.session.sampleRate,
      chunks: serializeTapeMediumToChunks(
        this.secondaryTape,
        maxActiveSeconds,
        this.session.sampleRate
      ),
      updatedAtMs: Date.now(),
    };
  }

  public insertNewBlankSecondaryCassette(params: {
    label: string;
    formulationId: TapeFormulationId;
    lengthCode: CassetteLengthCode;
  }): void {
    const form: TapeFormulationId = isValidTapeFormulationId(params.formulationId)
      ? params.formulationId
      : 'tdk-sa';
    const base = createCassetteState({
      id: `cas-sec-${Date.now()}`,
      label: params.label,
      formulationId: form,
      lengthCode: params.lengthCode,
    });
    const totalLengthMeters = params.lengthCode === 'C-90' ? 128.5875 : 85.725;
    const durationMinutes = params.lengthCode === 'C-90' ? 45 : 30;
    this.secondaryCassette = {
      ...base,
      format: 'conventional-stereo-cassette',
      originMachineId: this.hardwareConfig.identity.machineId,
      totalLengthMeters,
      durationMinutes,
    };
    this.secondaryTape = new SparseTapeMedium(
      totalLengthMeters,
      0.047625,
      this.session.sampleRate,
      2
    );
    this.releaseLocalKernel();
    if (this.audioBackend === 'scriptprocessor-fallback') {
      this.ensureLocalKernelSynced(true);
    }
    this.workletTapeEpoch.secondary += 1;
    this.resetWorkletDeckSyncState('secondary');
    this.postWorkletMessage({
      type: 'loadTapeChunks',
      deck: 'secondary',
      totalLengthMeters,
      nominalSpeedMetersPerSec: 0.047625,
      replaceExisting: true,
      tapeEpoch: this.workletTapeEpoch.secondary,
    });
    this.syncClarionSecondaryExtensionId();
    this.syncSessionToKernel(true, 'none');
    this.persistCurrentWorkspaceToCase();
    this.notifyAllListeners();
  }

  public insertSecondaryCassetteBundle(bundle: StoredCassetteBundle): {
    ok: boolean;
    error?: string;
  } {
    if (!this.hardwareConfig.controls.hasSecondaryStereoDeck) {
      return { ok: false, error: 'Este modelo no posee deck estéreo secundario.' };
    }
    const geom = getPhysicalTapeGeometry(bundle.state.format);
    if (geom.mediumFamily !== 'compact-cassette' || Math.abs(geom.tapeWidthMm - 3.81) > 0.25) {
      return {
        ok: false,
        error: `Formato "${geom.mediumLabel}" (${geom.tapeWidthMm.toFixed(2)} mm) físicamente incompatible (Clase D) con el deck estéreo Clarion XA-5500 (Compact Cassette 3.81 mm).`,
      };
    }
    const speed = 0.047625;
    const normalizedBundle = normalizeCassetteBundleForSpeed(
      bundle,
      speed,
      this.session.sampleRate
    );
    this.secondaryCassette = {
      ...normalizedBundle.state,
      format: bundle.state.format,
    };
    this.secondaryTape = restoreTapeMediumFromChunks(
      this.secondaryCassette,
      normalizedBundle.chunks,
      this.session.sampleRate,
      speed,
      normalizedBundle.sampleRate
    );
    this.syncClarionSecondaryExtensionId();
    this.releaseLocalKernel();
    if (this.audioBackend === 'scriptprocessor-fallback') {
      this.ensureLocalKernelSynced(true);
    }
    this.workletTapeEpoch.secondary += 1;
    this.resetWorkletDeckSyncState('secondary');
    this.postWorkletMessage({
      type: 'loadTapeChunks',
      deck: 'secondary',
      totalLengthMeters: this.secondaryCassette.totalLengthMeters,
      nominalSpeedMetersPerSec: speed,
      binaryChunks: this.extractBinaryChunksForWorklet([0, 1], this.secondaryTape, 'secondary'),
      replaceExisting: true,
      tapeEpoch: this.workletTapeEpoch.secondary,
    });
    this.syncSessionToKernel(true, 'none');
    this.persistCurrentWorkspaceToCase();
    this.notifyAllListeners();
    return { ok: true };
  }

  public setCassetteWriteProtected(protectedFlag: boolean): { ok: boolean; error?: string } {
    if (this.cassette.isPermanentReference && !protectedFlag) {
      return {
        ok: false,
        error: this.getPermanentReferenceWriteBlockError(),
      };
    }
    const nextProtected = Boolean(protectedFlag);
    this.cassette = {
      ...this.cassette,
      shellState: {
        ...this.cassette.shellState,
        writeProtected: nextProtected,
      },
      history: {
        entries: [
          ...this.cassette.history.entries,
          {
            id: `hist-wp-${Date.now()}`,
            timestampIso: new Date().toISOString(),
            kind: 'edited',
            description: nextProtected
              ? 'Lengüeta de protección contra escritura activada (solo lectura).'
              : 'Lengüeta de protección contra escritura liberada (grabación habilitada).',
          },
        ],
      },
    };
    const effectiveWriteProtected = this.isPrimaryTapeWriteProtected();
    this.kernel?.setPrimaryWriteProtected(effectiveWriteProtected);
    this.postWorkletMessage({
      type: 'cassetteProfile',
      formulationId: this.cassette.formulationId,
      biasOffset: this.getEffectiveCassetteBiasOffset(),
      coercivityRetention: this.cassette.magneticState.coercivityRetention,
      defects: [...this.cassette.defects],
      calibrationTrimDb: this.cassette.recordedCalibrationTrimDb ?? 0,
      writeProtected: effectiveWriteProtected,
      mediumWowFlutterPercent: computeCassetteAdditionalWowFlutterPercent(this.cassette),
    });
    this.persistCurrentWorkspaceToCase();
    this.notifyAllListeners();
    return { ok: true };
  }

  public setSecondaryCassetteWriteProtected(protectedFlag: boolean): { ok: boolean; error?: string } {
    if (!this.secondaryCassette) {
      return { ok: false, error: 'No hay cassette montado en el deck estéreo secundario XA-5500.' };
    }
    if (this.secondaryCassette.isPermanentReference && !protectedFlag) {
      return { ok: false, error: this.getPermanentReferenceWriteBlockError() };
    }
    const nextProtected = Boolean(protectedFlag);
    this.secondaryCassette = {
      ...this.secondaryCassette,
      shellState: {
        ...this.secondaryCassette.shellState,
        writeProtected: nextProtected,
      },
    };
    const effectiveWriteProtected = this.isSecondaryTapeWriteProtected();
    this.kernel?.setSecondaryCassetteProfile(
      this.secondaryCassette.magneticState.coercivityRetention,
      this.secondaryCassette.defects,
      effectiveWriteProtected,
      this.secondaryCassette.recordedCalibrationTrimDb ?? 0
    );
    this.postWorkletMessage({
      type: 'secondaryCassetteProfile',
      coercivityRetention: this.secondaryCassette.magneticState.coercivityRetention,
      defects: [...this.secondaryCassette.defects],
      writeProtected: effectiveWriteProtected,
      calibrationTrimDb: this.secondaryCassette.recordedCalibrationTrimDb ?? 0,
    });
    this.persistCurrentWorkspaceToCase();
    this.notifyAllListeners();
    return { ok: true };
  }

  public loadFullSession(
    session: Omit<Tascam244Session, 'machineId'> & { machineId?: MachineId | null },
    bundle?: StoredCassetteBundle,
    secondaryBundle?: StoredCassetteBundle
  ): void {
    this.stop();
    const prevMachineId = this.hardwareConfig.identity.machineId;
    this.releaseInactiveRuntimeResourcesOnSwitch();
    this.explicitlyBoundDefaultChannels.clear();
    this.activeRecordStartMeters = null;
    this.activeRecordTracks = [];
    this.activeFostexLiveTrackStartMeters.fill(null);
    this.activeYamahaLiveTrackStartMeters.fill(null);
    this.lastShuttleMeters = 0;
    this.loopError = null;

    const normalized = normalizeLoadedSession(session);
    const resolved = this.caseHost.resolveMachine(normalized.machineId);
    this.hardwareConfig = resolved.hardwareConfig;
    this._machine = resolved.machine;
    this.recordingEngine.setHardwareConfig(this.hardwareConfig);
    this.resizeTelemetryBuffersForActiveMachine();

    const legacySessionRate = resolveSessionSampleRate(
      normalized.sampleRate,
      PROJECT_SAMPLE_RATE
    );
    const targetRate: SessionSampleRate = legacySessionRate;
    this.previewHeadCoupler.setSampleRate(targetRate);
    this.perfStatsSlot.sampleRate = targetRate;
    const speed =
      this.hardwareConfig.controls.hasDualTapeSpeed && normalized.transport?.tapeSpeedIps === 1.875
        ? 0.047625
        : this.hardwareConfig.cassette.defaultFormatSpec.nominalSpeedMetersPerSec;
    let tapeReplaced = false;
    if (bundle) {
      const effectiveBundle: StoredCassetteBundle =
        typeof bundle.sampleRate === 'number' &&
        Number.isFinite(bundle.sampleRate) &&
        bundle.sampleRate > 0
          ? bundle
          : { ...bundle, sampleRate: legacySessionRate };
      const declaredSpeed = effectiveBundle.state.recordedSpeedMetersPerSec;
      const expectedPhysicalDuration =
        effectiveBundle.state.totalLengthMeters / (Math.max(1e-6, speed) * 60);
      const hasLegacyDurationOrRateMismatch =
        Math.abs((effectiveBundle.state.durationMinutes ?? expectedPhysicalDuration) - expectedPhysicalDuration) > 0.05 ||
        Math.abs((effectiveBundle.sampleRate ?? targetRate) - targetRate) >= 0.5;
      const isLegacySameFormat =
        !effectiveBundle.state.isPermanentReference &&
        effectiveBundle.state.format === this.hardwareConfig.cassette.defaultFormatSpec.formatId &&
        (declaredSpeed === undefined ||
          (Math.abs(declaredSpeed - speed) < 1e-4 && hasLegacyDurationOrRateMismatch));
      const preparedBundle: StoredCassetteBundle = isLegacySameFormat
        ? normalizeCassetteBundleForSpeed(effectiveBundle, speed, targetRate)
        : {
            ...effectiveBundle,
            state: JSON.parse(JSON.stringify(effectiveBundle.state)) as CassetteState,
          };
      const storageSpeed =
        preparedBundle.state.recordedSpeedMetersPerSec ??
        getPhysicalTapeGeometry(preparedBundle.state.format).nominalSpeedCmPerSec / 100;
      this.cassette = preparedBundle.state;
      this.tape = restoreTapeMediumFromChunks(
        this.cassette,
        preparedBundle.chunks,
        targetRate,
        storageSpeed,
        preparedBundle.sampleRate
      );
      tapeReplaced = true;
    } else if (this.cassette.format !== this.hardwareConfig.cassette.defaultFormatSpec.formatId) {
      this.cassette = createCassetteState({
        id: normalized.cassetteId || `cas-${Date.now()}`,
        label: normalized.productionMetadata?.title || `SESIÓN · ${this.hardwareConfig.identity.shortName}`,
        formulationId: this.hardwareConfig.cassette.recommendedFormulations[0] ?? 'tdk-sa',
        lengthCode: this.hardwareConfig.cassette.defaultLengthCode,
        hardwareConfig: this.hardwareConfig,
      });
      this.tape = new SparseTapeMedium(
        this.cassette.totalLengthMeters,
        speed,
        targetRate,
        this.hardwareConfig.controls.trackCount
      );
      tapeReplaced = true;
    } else if (!this.cassette.isPermanentReference) {
      // Ensure currently mounted cassette metadata remains speed-coherent if session changed speed/duration
      const expectedMinutes = this.cassette.totalLengthMeters / (Math.max(1e-6, speed) * 60);
      if (Math.abs(this.cassette.durationMinutes - expectedMinutes) > 0.05) {
        this.cassette = normalizeCassetteBundleForSpeed(
          {
            state: this.cassette,
            sampleRate: targetRate,
            chunks: [],
            updatedAtMs: Date.now(),
          },
          speed,
          targetRate
        ).state;
      }
    }

    this.auxReturnGainState = normalized.auxReturnGain ?? 0;
    this.auxLoopbackState = Boolean(normalized.auxLoopback);
    this.phonesLevelState = normalized.phonesLevel ?? 0;

    const maxLen = Math.max(1, this.cassette.totalLengthMeters);
    const clampedTransportPos = Math.max(0, Math.min(maxLen, normalized.transport.positionMeters));
    const clampedZeroRef = Math.max(0, Math.min(maxLen, normalized.transport.zeroReferenceMeters));
    const rawLoopIn = normalized.loop?.inMeters ?? null;
    const rawLoopOut = normalized.loop?.outMeters ?? null;
    const clampedLoopIn =
      rawLoopIn !== null ? Math.max(0, Math.min(maxLen, rawLoopIn)) : null;
    const clampedLoopOut =
      rawLoopOut !== null ? Math.max(0, Math.min(maxLen, rawLoopOut)) : null;
    const loopValidAfterClamp =
      clampedLoopIn !== null && clampedLoopOut !== null && clampedLoopOut > clampedLoopIn;

    this.transport = new TransportEngine(
      this.cassette.totalLengthMeters,
      this.hardwareConfig.transport,
      this.hardwareConfig.cassette.defaultFormatSpec,
      extractTransportControls(this.hardwareConfig.controls)
    );
    this.transport.setMediumWowFlutterPercent(
      computeCassetteAdditionalWowFlutterPercent(this.cassette)
    );
    this.transport.restoreSnapshot({
      ...normalized.transport,
      positionMeters: clampedTransportPos,
      zeroReferenceMeters: clampedZeroRef,
    });

    if (this.hardwareConfig.controls.hasSecondaryStereoDeck) {
      if (secondaryBundle) {
        const secNorm = normalizeCassetteBundleForSpeed(
          secondaryBundle,
          0.047625,
          targetRate
        );
        this.secondaryCassette = {
          ...secNorm.state,
          format: secNorm.state.format,
        };
        this.secondaryTape = restoreTapeMediumFromChunks(
          this.secondaryCassette,
          secNorm.chunks,
          targetRate,
          0.047625,
          secNorm.sampleRate
        );
      } else if (!this.secondaryCassette || !this.secondaryTape) {
        const secBase = createCassetteState({
          id: `cas-sec-${Date.now()}`,
          label: 'MASTER ESTÉREO · XA-5500',
          formulationId: 'tdk-sa',
          lengthCode: 'C-60',
        });
        this.secondaryCassette = {
          ...secBase,
          format: 'conventional-stereo-cassette',
          originMachineId: this.hardwareConfig.identity.machineId,
          totalLengthMeters: 85.725,
          durationMinutes: 30,
        };
        this.secondaryTape = new SparseTapeMedium(85.725, 0.047625, targetRate, 2);
      }
      tapeReplaced = true;
    } else {
      this.secondaryCassette = null;
      this.secondaryTape = null;
    }

    this.releaseLocalKernel();
    this.activeLatchedSegments.clear();
    this.lastTelemetryAudioCtxTimeSec = null;
    this.lastTelemetryPosMeters = clampedTransportPos;
    this.lastTelemetryVelocityMps = 0;
    this.lastTelemetryTransportState = normalized.transport.state;
    this.resetCachedLiveTelemetry();
    const sanitizedLoadedAuto = sanitizeCaseAutomationState(normalized.automation, {
      routingConfig: normalized.universalRouting,
      hardwareConfig: this.hardwareConfig,
      session: normalized,
    });
    this.session = {
      ...normalized,
      sampleRate: targetRate,
      cassetteId: this.cassette.id,
      automation: {
        ...sanitizedLoadedAuto,
        touchedTargets: {},
        latchedTargets: {},
        touchReleaseGlides: {},
      },
      loop: {
        enabled: Boolean(normalized.loop?.enabled) && loopValidAfterClamp,
        inMeters: clampedLoopIn,
        outMeters: clampedLoopOut,
      },
      transport: this.transport.getSnapshot(),
    };
    this.syncCassetteDurationForActiveSpeed();
    if (this.hardwareConfig.identity.machineId === 'yamaha-mt44') {
      this.syncSessionMixerFromYamahaMt44Extension(this.getYamahaMt44Extension(), false);
    } else if (this.hardwareConfig.identity.machineId === 'clarion-5500') {
      this.syncClarionSecondaryExtensionId();
      this.syncSessionMixerFromClarion5500Extension(this.getClarion5500Extension(), false);
    } else if (this.hardwareConfig.identity.machineId === 'fostex-x15') {
      this.syncSessionMixerFromFostexX15Extension(this.getFostexX15Extension(), false);
    }
    this.reconcileImplicitDefaultChannelsWithHardware();
    this.ensureUniversalRouting();
    this.syncPreviewHeadCoupler();
    if (this.audioBackend === 'scriptprocessor-fallback') {
      this.ensureLocalKernelSynced(true);
    }
    this.syncSessionToKernel(true, tapeReplaced ? 'full' : 'none', undefined, !tapeReplaced);
    this.syncAudioRateStatus();
    if (this.ctx && Math.abs((this.ctx.sampleRate || targetRate) - targetRate) >= 0.5) {
      void this.reconfigureAudioContextForSessionRate(targetRate).then(() => {
        this.syncAudioRateStatus();
        this.notifyAllListeners();
      });
    }
    this.explicitlyConfiguredInputSlotsByMachine.clear();
    this.recomputeTrackSignalActivity();
    this.releaseUnusedDeviceStreams();
    this.rebuildInputRoutingMatrix();
    this.persistCurrentWorkspaceToCase();
    this.releaseInactiveCaseWorkspaces(
      prevMachineId !== this.hardwareConfig.identity.machineId ? prevMachineId : undefined
    );
    this.notifyAllListeners();
  }

  /**
   * Duplica la sesión actual (consola, ruteo FX y automatización) conservando intacto
   * el contenido magnético del cassette (Tape Data) para probar mezclas alternativas sin destruir audio.
   */
  public async duplicateSession(newTitle?: string): Promise<Tascam244Session> {
    this.stop();
    const cur = this.session;
    const nowIso = new Date().toISOString();
    const baseTitle = cur.productionMetadata?.title?.trim() || 'Sesión';
    const nextTitle = newTitle?.trim() || `${baseTitle} (Mezcla alt.)`;
    const dupId = `ses-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const dup: Tascam244Session = {
      ...(JSON.parse(JSON.stringify(cur)) as Tascam244Session),
      id: dupId,
      cassetteId: cur.cassetteId,
      automation: sanitizeCaseAutomationState(cur.automation, this.getAutomationContext()),
      productionMetadata: {
        ...cur.productionMetadata,
        title: nextTitle,
        createdAtIso: nowIso,
        updatedAtIso: nowIso,
      },
      history: [
        ...(cur.history ?? []),
        {
          id: `op-dup-${Date.now()}`,
          timestampIso: nowIso,
          type: 'duplicate-session',
          detail: `Sesión duplicada para experimento de mezcla (${nextTitle}) manteniendo intacto el cassette ${cur.cassetteId}.`,
        },
      ],
    };
    if (typeof indexedDB !== 'undefined') {
      await saveSessionToDb(dup);
    }
    this.loadFullSession(dup);
    return dup;
  }

  public isTransportActiveOrRecording(): boolean {
    if (this.realtimeMixdownRecording) return true;
    const st = this.transport.getState();
    return st !== 'STOP' && st !== 'PAUSE';
  }

  /**
   * Crea una nueva sesión con frecuencia de trabajo explícita (44.1 kHz PERFORMANCE o 48 kHz REFERENCE).
   * Reconfigura el motor de audio de forma nativa para operar sin SRC cuando el hardware coincide.
   */
  public async createNewSession(params: {
    title?: string;
    sampleRate: SessionSampleRate;
    label?: string;
    formulationId?: TapeFormulationId;
    lengthCode?: CassetteLengthCode;
    seedDemo?: boolean;
  }): Promise<Tascam244Session> {
    if (this.isTransportActiveOrRecording()) {
      throw new Error('Detené la reproducción o grabación antes de crear una nueva sesión.');
    }
    this.stop();
    this.resetCachedLiveTelemetry();
    const targetRate = resolveSessionSampleRate(params.sampleRate, PROJECT_SAMPLE_RATE);
    const form: TapeFormulationId =
      params.formulationId && isValidTapeFormulationId(params.formulationId)
        ? params.formulationId
        : (this.hardwareConfig.cassette.recommendedFormulations[0] ?? 'tdk-sa');
    const lengthCode: CassetteLengthCode =
      params.lengthCode ?? this.hardwareConfig.cassette.defaultLengthCode;
    const nowId = Date.now();
    const sessionTitle =
      params.title?.trim() ||
      `Sesión ${this.hardwareConfig.identity.shortName} (${targetRate === 44100 ? '44.1 kHz' : '48 kHz'})`;
    const casLabel = params.label?.trim() || sessionTitle;

    this.cassette = createCassetteState({
      id: `cas-${this.hardwareConfig.identity.machineId}-${nowId}`,
      label: casLabel,
      formulationId: form,
      lengthCode,
      hardwareConfig: this.hardwareConfig,
    });
    this.tape = new SparseTapeMedium(
      this.cassette.totalLengthMeters,
      this.hardwareConfig.cassette.defaultFormatSpec.nominalSpeedMetersPerSec,
      targetRate,
      this.hardwareConfig.controls.trackCount
    );
    if (this.hardwareConfig.controls.hasSecondaryStereoDeck) {
      const secBase = createCassetteState({
        id: `cas-sec-${this.hardwareConfig.identity.machineId}-${nowId}`,
        label: 'MASTER ESTÉREO · XA-5500',
        formulationId: 'tdk-sa',
        lengthCode: 'C-60',
      });
      this.secondaryCassette = {
        ...secBase,
        format: 'conventional-stereo-cassette',
        originMachineId: this.hardwareConfig.identity.machineId,
        totalLengthMeters: 85.725,
        durationMinutes: 30,
      };
      this.secondaryTape = new SparseTapeMedium(85.725, 0.047625, targetRate, 2);
    } else {
      this.secondaryCassette = null;
      this.secondaryTape = null;
    }

    this.transport = new TransportEngine(
      this.cassette.totalLengthMeters,
      this.hardwareConfig.transport,
      this.hardwareConfig.cassette.defaultFormatSpec,
      extractTransportControls(this.hardwareConfig.controls)
    );
    this.transport.setMediumWowFlutterPercent(
      computeCassetteAdditionalWowFlutterPercent(this.cassette)
    );
    this.releaseLocalKernel();
    this.immutableSources.clear();
    this.activeRecordStartMeters = null;
    this.activeRecordTracks = [];
    this.activeFostexLiveTrackStartMeters.fill(null);
    this.activeYamahaLiveTrackStartMeters.fill(null);
    this.lastShuttleMeters = 0;
    this.loopError = null;
    this.auxReturnGainState = 0;
    this.auxLoopbackState = false;
    this.phonesLevelState = 0;

    this.session = createInitialSessionForMachine({
      id: `sess-${this.hardwareConfig.identity.machineId}-${nowId}`,
      cassetteId: this.cassette.id,
      machineId: this.hardwareConfig.identity.machineId,
      sampleRate: targetRate,
      title: sessionTitle,
    });
    this.session.automation = sanitizeCaseAutomationState(
      createDefaultAutomationState(),
      this.getAutomationContext()
    );
    this.previewHeadCoupler.setSampleRate(targetRate);
    this.perfStatsSlot.sampleRate = targetRate;

    if (params.seedDemo) {
      this.seedDemoCassetteContent();
    } else {
      this.recomputeTrackSignalActivity();
    }

    this.syncCassetteDurationForActiveSpeed();
    this.syncPreviewHeadCoupler();
    if (this.ctx) {
      await this.reconfigureAudioContextForSessionRate(targetRate);
    } else {
      this.syncAudioRateStatus();
    }
    if (this.audioBackend === 'scriptprocessor-fallback') {
      this.ensureLocalKernelSynced(true);
    }
    this.syncSessionToKernel(true, 'full');
    this.pushHeadCouplingToBackends();
    this.rebuildInputRoutingMatrix();
    this.persistCurrentWorkspaceToCase();
    this.notifyAllListeners();
    return this.session;
  }

  /**
   * Conversión explícita y controlada de frecuencia de sesión (44.1 kHz <-> 48 kHz).
   * - Bloqueada durante reproducción/grabación.
   * - Resamplea audio de cinta y fuentes inmutables offline sin alterar duración ni afinación.
   * - Permite guardar respaldo previo del cassette original antes de convertir.
   */
  public async changeSessionSampleRate(
    targetRateRaw: SessionSampleRate,
    options?: { createBackupCassette?: boolean }
  ): Promise<{
    ok: boolean;
    previousSampleRate: SessionSampleRate;
    sampleRate: SessionSampleRate;
    backupCassetteId?: string;
    error?: string;
  }> {
    const targetRate = resolveSessionSampleRate(targetRateRaw, PROJECT_SAMPLE_RATE);
    const previousSampleRate = resolveSessionSampleRate(
      this.session.sampleRate,
      PROJECT_SAMPLE_RATE
    );
    if (this.isTransportActiveOrRecording()) {
      return {
        ok: false,
        previousSampleRate,
        sampleRate: previousSampleRate,
        error:
          'No se puede cambiar la frecuencia durante reproducción o grabación. Detené el transporte primero.',
      };
    }
    if (targetRate === previousSampleRate) {
      return {
        ok: true,
        previousSampleRate,
        sampleRate: targetRate,
      };
    }

    // Flush worklet dirty chunks if any are pending before reading this.tape
    if (this.workletNode && this.audioBackend === 'audioworklet') {
      await this.syncWorkletTapeToMain(true);
    }

    let backupCassetteId: string | undefined;
    if (options?.createBackupCassette !== false && typeof indexedDB !== 'undefined') {
      try {
        const curBundle = this.getCassetteBundle();
        const backupId = `${curBundle.state.id}-bak-${previousSampleRate}-${Date.now()}`;
        const backupBundle: StoredCassetteBundle = {
          state: {
            ...(JSON.parse(JSON.stringify(curBundle.state)) as CassetteState),
            id: backupId,
            shellState: {
              ...curBundle.state.shellState,
              label: `${curBundle.state.shellState.label} [Respaldo ${previousSampleRate / 1000}kHz]`,
            },
          },
          sampleRate: previousSampleRate,
          chunks: curBundle.chunks,
          updatedAtMs: Date.now(),
        };
        await saveCassetteToLibrary(backupBundle);
        backupCassetteId = backupId;
      } catch {
        // Ignore IndexedDB quota/unavailable in headless or restricted contexts
      }
    }

    const storageSpeed =
      this.cassette.recordedSpeedMetersPerSec ??
      getPhysicalTapeGeometry(this.cassette.format).nominalSpeedCmPerSec / 100;
    const currentChunks = serializeTapeMediumToChunks(
      this.tape,
      Math.max(
        this.cassette.durationMinutes * 60,
        this.tape.totalSamplesPerTrack / Math.max(1, previousSampleRate)
      ),
      previousSampleRate
    );
    const resampledTape = restoreTapeMediumFromChunks(
      this.cassette,
      currentChunks,
      targetRate,
      storageSpeed,
      previousSampleRate
    );
    this.tape = resampledTape;

    if (this.hardwareConfig.controls.hasSecondaryStereoDeck && this.secondaryCassette && this.secondaryTape) {
      const secChunks = serializeTapeMediumToChunks(
        this.secondaryTape,
        Math.max(
          this.secondaryCassette.durationMinutes * 60,
          this.secondaryTape.totalSamplesPerTrack / Math.max(1, previousSampleRate)
        ),
        previousSampleRate
      );
      this.secondaryTape = restoreTapeMediumFromChunks(
        this.secondaryCassette,
        secChunks,
        targetRate,
        0.047625,
        previousSampleRate
      );
    }

    // Re-create converted immutable source assets non-destructively (new Float32Arrays)
    for (const [assetId, asset] of this.immutableSources.entries()) {
      const nextChannelData = asset.channelData.map((ch) =>
        resampleFloat32Sinc(ch, asset.projectSampleRate || previousSampleRate, targetRate)
      );
      const nextLength = nextChannelData[0]?.length ?? 0;
      const updatedAsset: ImmutableSourceAsset = {
        ...asset,
        projectSampleRate: targetRate,
        lengthSamples: nextLength,
        channelData: nextChannelData,
      };
      this.immutableSources.set(assetId, updatedAsset);
      if (this.session.sourceAssets?.[assetId]) {
        this.session.sourceAssets[assetId] = {
          ...this.session.sourceAssets[assetId],
          projectSampleRate: targetRate,
          lengthSamples: nextLength,
        };
      }
    }

    const nowIso = new Date().toISOString();
    this.session = {
      ...this.session,
      sampleRate: targetRate,
      productionMetadata: {
        ...this.session.productionMetadata,
        updatedAtIso: nowIso,
      },
      history: [
        ...(this.session.history ?? []),
        {
          id: `op-sr-${Date.now()}`,
          timestampIso: nowIso,
          type: 'change-sample-rate',
          detail: `Frecuencia de sesión convertida explícitamente de ${previousSampleRate} Hz a ${targetRate} Hz (${getSessionSampleRateInfo(targetRate).modeLabel})${backupCassetteId ? ` · Respaldo guardado (${backupCassetteId})` : ''}.`,
        },
      ],
    };

    this.releaseLocalKernel();
    this.previewHeadCoupler.setSampleRate(targetRate);
    this.perfStatsSlot.sampleRate = targetRate;

    if (this.ctx) {
      await this.reconfigureAudioContextForSessionRate(targetRate);
    } else {
      this.syncAudioRateStatus();
    }
    if (this.audioBackend === 'scriptprocessor-fallback') {
      this.ensureLocalKernelSynced(true);
    }
    this.syncSessionToKernel(true, 'full');
    this.pushHeadCouplingToBackends();
    this.recomputeTrackSignalActivity();
    this.recomputeAndPushLatencyCompensation(true);
    this.persistCurrentWorkspaceToCase();
    this.notifyAllListeners();

    return {
      ok: true,
      previousSampleRate,
      sampleRate: targetRate,
      ...(backupCassetteId ? { backupCassetteId } : {}),
    };
  }

  /**
   * Extrae los buffers PCM mono actuales de cada pista de cinta (Track_01..Track_04)
   * reutilizando en memoria las pistas cuya revisión no cambió desde la última lectura
   * y evitando sincronizaciones completas o copias temporales innecesarias.
   */
  public async getTrackPcmBuffers(options?: {
    fullWorkletSync?: boolean;
  }): Promise<{
    sampleRate: SessionSampleRate;
    tracks: Float32Array[];
    maxSamples: number;
    tapeInstanceId: number;
    trackRevisions: number[];
    changedTrackIndices: number[];
  }> {
    const needsWorkletSync =
      Boolean(this.workletNode && this.audioBackend === 'audioworklet') &&
      (Boolean(options?.fullWorkletSync) ||
        this.workletMayHavePendingTapeSync ||
        this.isTransportActiveOrRecording());
    if (needsWorkletSync) {
      await this.syncWorkletTapeToMain(Boolean(options?.fullWorkletSync));
    }

    const sampleRate = resolveSessionSampleRate(this.session.sampleRate, PROJECT_SAMPLE_RATE);
    const trackCount = Math.max(1, this.hardwareConfig.controls.trackCount);
    const tape = this.tape;
    const tapeInstanceId = tape.tapeInstanceId;
    const prevCache = this.cachedTrackPcmSnapshot;
    const cacheCompatible =
      prevCache !== null &&
      prevCache.tapeInstanceId === tapeInstanceId &&
      prevCache.sampleRate === sampleRate &&
      prevCache.tracks.length === trackCount;

    const tracks: Float32Array[] = new Array(trackCount);
    const trackRevisions: number[] = new Array(trackCount);
    const nextCacheEntries: Array<{ revision: number; buffer: Float32Array }> = new Array(trackCount);
    const changedTrackIndices: number[] = [];
    let maxSamples = 0;

    for (let t = 0; t < trackCount; t++) {
      const revision = tape.getTrackRevision(t);
      trackRevisions[t] = revision;
      if (cacheCompatible && prevCache!.tracks[t].revision === revision) {
        const cachedBuf = prevCache!.tracks[t].buffer;
        tracks[t] = cachedBuf;
        nextCacheEntries[t] = prevCache!.tracks[t];
        if (cachedBuf.length > maxSamples) maxSamples = cachedBuf.length;
        continue;
      }

      const trimmedLen = tape.getTrackTrimmedSampleLength(t);
      const buf = trimmedLen === 0 ? AudioEngine.EMPTY_PCM_FLOAT32 : new Float32Array(trimmedLen);
      if (trimmedLen > 0) {
        tape.readBlock(t, 0, buf, trimmedLen);
      }
      tracks[t] = buf;
      nextCacheEntries[t] = { revision, buffer: buf };
      changedTrackIndices.push(t);
      if (trimmedLen > maxSamples) maxSamples = trimmedLen;
    }

    this.cachedTrackPcmSnapshot = {
      tapeInstanceId,
      sampleRate,
      tracks: nextCacheEntries,
    };

    return {
      sampleRate,
      tracks,
      maxSamples,
      tapeInstanceId,
      trackRevisions,
      changedTrackIndices,
    };
  }

  /**
   * Carga buffers PCM por pista (e.g. Audio/Track_01..04.wav) en el soporte de cinta activo,
   * re-muestreando solo si la frecuencia origen difiere de la frecuencia del proyecto.
   */
  public loadTrackPcmBuffers(
    tracks: ReadonlyArray<Float32Array | null>,
    sourceSampleRate: number
  ): { loadedTracks: number[]; resampledTracks: number[] } {
    const targetRate = resolveSessionSampleRate(this.session.sampleRate, PROJECT_SAMPLE_RATE);
    const trackCount = Math.max(1, this.hardwareConfig.controls.trackCount);
    const needsResample = Math.abs(sourceSampleRate - targetRate) >= 0.5;
    this.tape.clear();
    const loadedTracks: number[] = [];
    const resampledTracks: number[] = [];

    for (let t = 0; t < trackCount; t++) {
      const src = tracks[t];
      if (!src || src.length === 0) continue;
      const pcm = needsResample
        ? resampleFloat32Sinc(src, Math.max(8000, sourceSampleRate), targetRate)
        : src;
      this.tape.writeBlock(t, 0, pcm, pcm.length);
      loadedTracks.push(t + 1);
      if (needsResample) resampledTracks.push(t + 1);
    }

    this.recomputeTrackSignalActivity();
    if (this.audioBackend === 'scriptprocessor-fallback') {
      this.ensureLocalKernelSynced(true);
    }
    this.syncSessionToKernel(true, 'full');
    this.persistCurrentWorkspaceToCase();
    this.notifyAllListeners();
    return { loadedTracks, resampledTracks };
  }

  /**
   * Crea un proyecto limpio con portaestudio, nombre y frecuencia de muestreo explícita.
   */
  public async createNewProjectSession(params: {
    name: string;
    machineId: MachineId;
    sampleRate: SessionSampleRate;
    formulationId?: TapeFormulationId;
    lengthCode?: CassetteLengthCode;
    seedDemo?: boolean;
    preserveHardwareRouting?: boolean;
  }): Promise<Tascam244Session> {
    if (this.isTransportActiveOrRecording()) {
      throw new Error('Detené el transporte antes de crear un nuevo proyecto.');
    }
    const prevRouting = this.session.mixer.channels.map((ch) => ({
      audioInputDeviceId: ch.audioInputDeviceId,
      audioInputChannel: ch.audioInputChannel,
    }));

    if (params.machineId !== this.hardwareConfig.identity.machineId) {
      this.selectMachine(params.machineId, {
        seedDemo: false,
        preserveWorkspace: true,
      });
    }

    const session = await this.createNewSession({
      title: params.name,
      label: params.name,
      sampleRate: params.sampleRate,
      formulationId: params.formulationId,
      lengthCode: params.lengthCode,
      seedDemo: Boolean(params.seedDemo),
    });

    if (params.preserveHardwareRouting !== false) {
      for (let i = 0; i < this.session.mixer.channels.length; i++) {
        const saved = prevRouting[i];
        if (!saved?.audioInputDeviceId) continue;
        this.session.mixer.channels[i] = {
          ...this.session.mixer.channels[i],
          audioInputDeviceId: saved.audioInputDeviceId,
          audioInputChannel: saved.audioInputChannel ?? 1,
        };
      }
      this.syncSessionToKernel(true, 'none');
      this.rebuildInputRoutingMatrix();
      this.persistCurrentWorkspaceToCase();
      this.notifyAllListeners();
    }

    return session;
  }

  /**
   * Abre un proyecto estructurado desde un manifiesto + buffers WAV de pistas,
   * preservando asignaciones de hardware aun cuando la placa no esté conectada actualmente.
   */
  public async openProjectState(params: {
    manifest: CaseProjectManifest;
    trackBuffers: ReadonlyArray<Float32Array | null>;
  }): Promise<{
    ok: boolean;
    missingDevices: MissingProjectDevice[];
    warnings: string[];
  }> {
    if (this.isTransportActiveOrRecording()) {
      this.stop();
    }
    const { manifest, trackBuffers } = params;
    const targetRate = resolveSessionSampleRate(manifest.sampleRate, PROJECT_SAMPLE_RATE);

    if (manifest.machineId !== this.hardwareConfig.identity.machineId) {
      this.selectMachine(manifest.machineId, {
        seedDemo: false,
        preserveWorkspace: true,
      });
    }

    const normalizedSession = normalizeLoadedSession({
      ...manifest.session,
      sampleRate: targetRate,
    });
    const emptyBundle: StoredCassetteBundle = {
      state: JSON.parse(JSON.stringify(manifest.cassette)) as CassetteState,
      sampleRate: targetRate,
      chunks: [],
      updatedAtMs: Date.now(),
    };
    this.loadFullSession(normalizedSession, emptyBundle, manifest.secondaryCassette ?? undefined);

    // Restore track audio from decoded WAV buffers
    this.loadTrackPcmBuffers(trackBuffers, targetRate);

    // Explicitly preserve hardware deviceId + physicalChannel from manifest snapshot
    if (manifest.audioRoutingSnapshot?.length) {
      for (const snap of manifest.audioRoutingSnapshot) {
        const idx = snap.channelNumber - 1;
        if (idx < 0 || idx >= this.session.mixer.channels.length) continue;
        this.session.mixer.channels[idx] = {
          ...this.session.mixer.channels[idx],
          audioInputDeviceId: snap.audioInputDeviceId,
          audioInputChannel: snap.audioInputChannel,
        };
      }
      this.syncSessionToKernel(true, 'none');
      this.rebuildInputRoutingMatrix();
      this.persistCurrentWorkspaceToCase();
      this.notifyAllListeners();
    }

    const detected = this.listAudioInputDevices();
    const missingDevices = findMissingHardwareDevices(
      manifest.audioRoutingSnapshot ?? [],
      detected
    );
    const warnings = missingDevices.map(
      (md) =>
        `Dispositivo ausente en CH ${md.channelNumber}: "${md.deviceLabel}" (Entrada física ${md.physicalChannel}).`
    );

    return {
      ok: missingDevices.length === 0,
      missingDevices,
      warnings,
    };
  }

  public updateChannel(index: number, rawNext: ChannelMixerState): void {
    const prev = this.session.mixer.channels[index];
    const hasTapeTrackOnChannel =
      index < this.hardwareConfig.controls.trackCount &&
      !this.hardwareConfig.controls.lineBChannelNumbers?.includes(index + 1);
    const next: ChannelMixerState = !hasTapeTrackOnChannel
      ? {
          ...rawNext,
          inputSelect:
            rawNext.inputSelect === 'tape'
              ? prev?.inputSelect && prev.inputSelect !== 'tape'
                ? prev.inputSelect
                : 'off'
              : rawNext.inputSelect,
          recArmed: false,
        }
      : rawNext;
    if (prev && this.channelStatesEqual(prev, next)) {
      return;
    }
    this.session.mixer.channels[index] = { ...next };
    this.kernel?.setChannelState(index, next);
    this.postWorkletMessage({ type: 'channel', index, params: { ...next } });
    const chNum = index + 1;
    if (prev) {
      if (Math.abs(next.fader - prev.fader) > 1e-5) {
        this.recordAutomationChangeIfArmed(makeChannelAutomationTarget(chNum, 'fader'), next.fader);
      }
      if (Math.abs(next.pan - prev.pan) > 1e-5) {
        this.recordAutomationChangeIfArmed(makeChannelAutomationTarget(chNum, 'pan'), next.pan);
      }
      if (Boolean(next.mute) !== Boolean(prev.mute)) {
        this.recordAutomationChangeIfArmed(makeChannelAutomationTarget(chNum, 'mute'), next.mute ? 1 : 0);
      }
      if (Boolean(next.solo) !== Boolean(prev.solo)) {
        this.recordAutomationChangeIfArmed(makeChannelAutomationTarget(chNum, 'solo'), next.solo ? 1 : 0);
      }
      if (Math.abs(next.trimDb - prev.trimDb) > 1e-4) {
        this.recordAutomationChangeIfArmed(makeChannelAutomationTarget(chNum, 'trimDb'), next.trimDb);
      }
      if (Math.abs((next.lineBGain ?? 0) - (prev.lineBGain ?? 0)) > 1e-5) {
        this.recordAutomationChangeIfArmed(makeChannelAutomationTarget(chNum, 'lineBGain'), next.lineBGain ?? 0);
      }
      if (Math.abs(next.auxGain - prev.auxGain) > 1e-5) {
        this.recordAutomationChangeIfArmed(makeChannelAutomationTarget(chNum, 'auxGain'), next.auxGain);
      }
      if (Math.abs(next.auxPan - prev.auxPan) > 1e-5) {
        this.recordAutomationChangeIfArmed(makeChannelAutomationTarget(chNum, 'auxPan'), next.auxPan);
      }
      if (next.auxMode !== prev.auxMode) {
        this.recordAutomationChangeIfArmed(
          makeChannelAutomationTarget(chNum, 'auxMode'),
          next.auxMode === 'post' ? 2 : next.auxMode === 'pre' ? 1 : 0
        );
      }
      if (Math.abs((next.aux2Gain ?? 0) - (prev.aux2Gain ?? 0)) > 1e-5) {
        this.recordAutomationChangeIfArmed(makeChannelAutomationTarget(chNum, 'aux2Gain'), next.aux2Gain ?? 0);
      }
      if (Math.abs((next.aux2Pan ?? 0) - (prev.aux2Pan ?? 0)) > 1e-5) {
        this.recordAutomationChangeIfArmed(makeChannelAutomationTarget(chNum, 'aux2Pan'), next.aux2Pan ?? 0);
      }
      if ((next.aux2Mode ?? 'post') !== (prev.aux2Mode ?? 'post')) {
        this.recordAutomationChangeIfArmed(
          makeChannelAutomationTarget(chNum, 'aux2Mode'),
          next.aux2Mode === 'post' ? 2 : next.aux2Mode === 'pre' ? 1 : 0
        );
      }
      if (Math.abs(next.eqLowMidGainDb - prev.eqLowMidGainDb) > 1e-4) {
        this.recordAutomationChangeIfArmed(
          makeChannelAutomationTarget(chNum, 'eqLowMidGainDb'),
          next.eqLowMidGainDb
        );
      }
      if (Math.abs(next.eqMidHighGainDb - prev.eqMidHighGainDb) > 1e-4) {
        this.recordAutomationChangeIfArmed(
          makeChannelAutomationTarget(chNum, 'eqMidHighGainDb'),
          next.eqMidHighGainDb
        );
      }
      if (Math.abs((next.eqHighGainDb ?? 0) - (prev.eqHighGainDb ?? 0)) > 1e-4) {
        this.recordAutomationChangeIfArmed(
          makeChannelAutomationTarget(chNum, 'eqHighGainDb'),
          next.eqHighGainDb ?? 0
        );
      }
      if (Math.abs(next.eqLowMidFreqHz - prev.eqLowMidFreqHz) > 1e-3) {
        this.recordAutomationChangeIfArmed(
          makeChannelAutomationTarget(chNum, 'eqLowMidFreqHz'),
          next.eqLowMidFreqHz
        );
      }
      if (Math.abs(next.eqMidHighFreqHz - prev.eqMidHighFreqHz) > 1e-3) {
        this.recordAutomationChangeIfArmed(
          makeChannelAutomationTarget(chNum, 'eqMidHighFreqHz'),
          next.eqMidHighFreqHz
        );
      }
      if (Math.abs((next.eqHighFreqHz ?? 10000) - (prev.eqHighFreqHz ?? 10000)) > 1e-3) {
        this.recordAutomationChangeIfArmed(
          makeChannelAutomationTarget(chNum, 'eqHighFreqHz'),
          next.eqHighFreqHz ?? 10000
        );
      }
      if (Math.abs(next.tapeCueGain - prev.tapeCueGain) > 1e-5) {
        this.recordAutomationChangeIfArmed(
          makeChannelAutomationTarget(chNum, 'tapeCueGain'),
          next.tapeCueGain
        );
      }
      if (Math.abs(next.tapeCuePan - prev.tapeCuePan) > 1e-5) {
        this.recordAutomationChangeIfArmed(
          makeChannelAutomationTarget(chNum, 'tapeCuePan'),
          next.tapeCuePan
        );
      }
      if (Math.abs((next.monmixLevel ?? 0) - (prev.monmixLevel ?? 0)) > 1e-5) {
        this.recordAutomationChangeIfArmed(
          makeChannelAutomationTarget(chNum, 'monmixLevel'),
          next.monmixLevel ?? 0
        );
      }
      if (Math.abs((next.monitorLevel ?? 0) - (prev.monitorLevel ?? 0)) > 1e-5) {
        this.recordAutomationChangeIfArmed(
          makeChannelAutomationTarget(chNum, 'monitorLevel'),
          next.monitorLevel ?? 0
        );
      }
      if ((next.busAssignGroup ?? 'off') !== (prev.busAssignGroup ?? 'off')) {
        this.recordAutomationChangeIfArmed(
          makeChannelAutomationTarget(chNum, 'busAssignGroup'),
          next.busAssignGroup === '3-4' ? 2 : next.busAssignGroup === '1-2' ? 1 : 0
        );
      }
      if (next.busLAssign !== prev.busLAssign) {
        this.recordAutomationChangeIfArmed(
          makeChannelAutomationTarget(chNum, 'busLAssign'),
          next.busLAssign === 3 ? 2 : next.busLAssign === 1 ? 1 : 0
        );
      }
      if (next.busRAssign !== prev.busRAssign) {
        this.recordAutomationChangeIfArmed(
          makeChannelAutomationTarget(chNum, 'busRAssign'),
          next.busRAssign === 4 ? 2 : next.busRAssign === 2 ? 1 : 0
        );
      }
      if (next.pgmAssign && prev.pgmAssign) {
        const keys = ['pgmAssign0', 'pgmAssign1', 'pgmAssign2', 'pgmAssign3'] as const;
        for (let b = 0; b < 4; b++) {
          if (Boolean(next.pgmAssign[b]) !== Boolean(prev.pgmAssign[b])) {
            this.recordAutomationChangeIfArmed(
              makeChannelAutomationTarget(chNum, keys[b]),
              next.pgmAssign[b] ? 1 : 0
            );
          }
        }
      }
    }
    if (this.hardwareConfig.identity.machineId === 'yamaha-mt44' && index < 4) {
      const ext = this.getYamahaMt44Extension();
      const rawMm30 = (ext.mm30 as Mm30SessionState | undefined) ?? createDefaultMm30SessionState();
      const mmChannels = rawMm30.channels.map((ch, idx) => {
        if (idx !== index) return ch;
        const inputSource: Mm30SessionState['channels'][number]['inputSource'] =
          next.inputSelect === 'off' ? 'off' : next.inputSelect === 'tape' ? 'tape' : 'mic-line';
        return {
          ...ch,
          inputSource,
          trimDb: next.trimDb,
          toneDb: Math.max(-12, Math.min(12, next.eqMidHighGainDb)),
          fader: next.fader,
          pan: next.pan,
          echoSend: next.auxGain,
          mute: Boolean(next.mute),
          audioInputDeviceId: next.audioInputDeviceId,
          audioInputChannel: next.audioInputChannel,
          preampModelId: next.preampModelId ?? ch.preampModelId,
          eqModelId: next.eqModelId ?? ch.eqModelId,
          eqLowMidFreqHz: next.eqLowMidFreqHz,
          eqLowMidGainDb: next.eqLowMidGainDb,
          eqMidHighFreqHz: next.eqMidHighFreqHz,
          eqMidHighGainDb: next.eqMidHighGainDb,
        };
      }) as Mm30SessionState['channels'];
      const allowRec = ext.mt44.hasReflectiveFoil !== false || index < 2;
      const targetRecMode = Boolean(next.recArmed) && allowRec ? 'rec' : 'play';
      const tracks = ext.mt44.tracks.map((tr, idx) =>
        idx === index ? { ...tr, mode: targetRecMode } : tr
      ) as YamahaMt44SystemSessionExtension['mt44']['tracks'];
      const syncedExt = normalizeYamahaMt44SystemSessionExtension({
        ...ext,
        mt44: { ...ext.mt44, tracks },
        mm30: { ...rawMm30, channels: mmChannels } as unknown as Record<string, unknown>,
      });
      this.applyYamahaLivePunchTransitions(ext, syncedExt);
      this.session.machineExtensions = {
        ...(this.session.machineExtensions ?? {}),
        'yamaha-mt44': syncedExt,
      };
      this.kernel?.applyYamahaMt44Extension(syncedExt);
      this.postWorkletMessage({ type: 'yamahaMt44Extension', extension: syncedExt });
    } else if (this.hardwareConfig.identity.machineId === 'fostex-x15' && index < 2) {
      const ext = this.getFostexX15Extension();
      const channels = ext.channels.map((ch, idx) => {
        if (idx !== index) return ch;
        const inputSelect: FostexX15SystemSessionExtension['channels'][number]['inputSelect'] =
          next.inputSelect === 'off'
            ? 'off'
            : next.inputSelect === 'mic-line'
            ? 'mic'
            : next.inputSelect === 'line'
            ? 'line'
            : 'remix';
        let recAssign = ch.recAssign;
        if (next.recArmed === false) {
          recAssign = 'safe';
        } else if (idx === 0 && (next.busLAssign === 1 || next.busLAssign === 3)) {
          recAssign = next.busLAssign;
        } else if (idx === 1 && (next.busRAssign === 2 || next.busRAssign === 4)) {
          recAssign = next.busRAssign;
        }
        return {
          ...ch,
          inputSelect,
          trimDb: Math.max(0, Math.min(40, next.trimDb)),
          fader: next.fader,
          bassDb: Math.max(-12, Math.min(12, next.eqLowMidGainDb)),
          trebleDb: Math.max(-12, Math.min(12, next.eqMidHighGainDb)),
          recAssign,
          audioInputDeviceId: next.audioInputDeviceId,
          audioInputChannel: next.audioInputChannel,
          preampModelId: next.preampModelId ?? ch.preampModelId,
          eqModelId: next.eqModelId ?? ch.eqModelId,
          eqLowMidFreqHz: next.eqLowMidFreqHz,
          eqMidHighFreqHz: next.eqMidHighFreqHz,
        };
      }) as FostexX15SystemSessionExtension['channels'];
      const syncedExt = normalizeFostexX15SystemSessionExtension({
        ...ext,
        channels,
      });
      this.session.machineExtensions = {
        ...(this.session.machineExtensions ?? {}),
        'fostex-x15': syncedExt,
      };
      this.kernel?.applyFostexX15Extension(syncedExt);
      this.postWorkletMessage({ type: 'fostexX15Extension', extension: syncedExt });
    } else if (this.hardwareConfig.identity.machineId === 'cutec-mr402' && index < 4) {
      const ext = this.getCutecMr402Extension();
      const channels = ext.channels.map((ch, idx) => {
        if (idx !== index) return ch;
        const inputSource: CutecMr402ChannelState['inputSource'] =
          next.inputSelect === 'mic-line' ? 'mic' : 'line';
        const status: CutecMr402ChannelState['status'] = next.recArmed
          ? 'record'
          : ch.status === 'record'
          ? 'play'
          : ch.status;
        return {
          ...ch,
          inputSource,
          status,
          recordLevel: next.fader,
          outputLevel: next.tapeCueGain,
          pan: next.pan,
          audioInputDeviceId: next.audioInputDeviceId,
          audioInputChannel: next.audioInputChannel,
          preampModelId: next.preampModelId ?? ch.preampModelId,
        };
      }) as CutecMr402SystemSessionExtension['channels'];
      const normalized = normalizeCutecMr402SystemSessionExtension({ ...ext, channels });
      const syncedExt: CutecMr402SystemSessionExtension = {
        ...normalized,
        remotePunchActive: ext.remotePunchActive,
      };
      this.session.machineExtensions = {
        ...(this.session.machineExtensions ?? {}),
        'cutec-mr402': syncedExt,
      };
      this.kernel?.applyCutecMr402Extension(syncedExt);
      this.postWorkletMessage({ type: 'cutecMr402Extension', extension: syncedExt });
    }
    const prevResolvedStreamDevId =
      prev &&
      (prev.audioInputDeviceId !== next.audioInputDeviceId ||
        prev.inputSelect !== next.inputSelect ||
        Boolean(prev.monitorEnabled) !== Boolean(next.monitorEnabled))
        ? this.resolveSlotStreamAndRoute(index).streamEntry?.deviceId
        : undefined;
    const isDeactivatingSlot =
      !isExternalChannelInput(next.inputSelect) &&
      !(Boolean(next.monitorEnabled) && next.monitorSource === 'input');
    const explicitDeactivationAction =
      next.inputSelect === 'off' ||
      !prev ||
      prev.inputSelect !== next.inputSelect ||
      Boolean(prev.monitorEnabled) !== Boolean(next.monitorEnabled) ||
      prev.monitorSource !== next.monitorSource;
    if (isDeactivatingSlot && explicitDeactivationAction) {
      this.getExplicitConfiguredSlotsForActiveMachine(false)?.delete(index);
    }
    const routingControlChanged =
      !prev ||
      prev.audioInputDeviceId !== next.audioInputDeviceId ||
      prev.audioInputChannel !== next.audioInputChannel ||
      prev.inputSelect !== next.inputSelect ||
      Boolean(prev.monitorEnabled) !== Boolean(next.monitorEnabled) ||
      prev.monitorSource !== next.monitorSource;
    if (routingControlChanged) {
      this.rebuildInputRoutingMatrix();
      if (
        prev &&
        (prev.audioInputDeviceId !== next.audioInputDeviceId ||
          (next.inputSelect === 'off' && prev.inputSelect !== 'off' && !next.monitorEnabled))
      ) {
        const candidateIds = prevResolvedStreamDevId ? new Set([prevResolvedStreamDevId]) : undefined;
        this.releaseUnusedDeviceStreams({
          requireActiveExternalChannel: next.inputSelect === 'off' && prev.audioInputDeviceId === next.audioInputDeviceId,
          onlyDeviceIds: candidateIds,
        });
      }
    }

    const wantsLiveAudio =
      isExternalChannelInput(next.inputSelect) ||
      Boolean(next.monitorEnabled);
    if (wantsLiveAudio && this.canCreateAudioContextInEnv()) {
      void this.ensureAudioContext().catch(() => {});
      const needsExtInput =
        isExternalChannelInput(next.inputSelect) ||
        (Boolean(next.monitorEnabled) && next.monitorSource === 'input');
      const rawDevId = next.audioInputDeviceId ?? 'default';
      const resolvedSibling =
        rawDevId === 'default'
          ? this.resolveDefaultHardwareAliasTarget()
          : undefined;
      const devId = resolvedSibling?.deviceId ?? rawDevId;
      const md = this.getMediaDevicesApi();
      const alreadyAuthorized =
        this.deviceStreams.size > 0 ||
        this.micStream !== null ||
        this.hasEnumeratedDeviceLabels;
      if (
        needsExtInput &&
        alreadyAuthorized &&
        devId !== 'test-synth' &&
        this.externalSourceMode === 'microphone' &&
        !this.deviceStreams.has(devId) &&
        md?.getUserMedia
      ) {
        void this.connectAudioInputDevice(devId);
      }
    }

    const monitorLatencyPropsChanged =
      !prev ||
      prev.inputSelect !== next.inputSelect ||
      Boolean(prev.mute) !== Boolean(next.mute) ||
      Boolean(prev.recArmed) !== Boolean(next.recArmed) ||
      Boolean(prev.monitorEnabled) !== Boolean(next.monitorEnabled) ||
      prev.monitorSource !== next.monitorSource ||
      ((prev.monitorLevel ?? 0) > 0.005) !== ((next.monitorLevel ?? 0) > 0.005) ||
      prev.busLAssign !== next.busLAssign ||
      prev.busRAssign !== next.busRAssign ||
      Boolean(prev.directOutToRecordIn) !== Boolean(next.directOutToRecordIn);
    if (monitorLatencyPropsChanged) {
      this.workletLatencyTelemetryDirty = true;
      this.recomputeAndPushLatencyCompensation();
    }

    this.onUpdate?.();
  }

  public restoreFactoryPreampAndEq(channelIndex?: number): void {
    const factoryId = this.hardwareConfig.identity.machineId;
    const factoryTrimMax = this.hardwareConfig.preamp.trimRangeDb.value;
    const factoryEq = this.hardwareConfig.equalizer;
    const factoryEqGainLimit = factoryEq.gainRangeDb.value;
    const isShelving =
      factoryEq.topology === 'two-band-shelving' ||
      factoryEq.topology === 'two-band-bass-treble';
    const chCount = this.session.mixer.channels.length;

    const indices =
      typeof channelIndex === 'number' && channelIndex >= 0 && channelIndex < chCount
        ? [channelIndex]
        : Array.from({ length: chCount }, (_, i) => i);

    for (const idx of indices) {
      const ch = this.session.mixer.channels[idx];
      if (!ch) continue;
      const next: ChannelMixerState = {
        ...ch,
        preampModelId: factoryId,
        eqModelId: factoryId,
        trimDb: Math.max(0, Math.min(factoryTrimMax, ch.trimDb)),
        eqLowMidGainDb: Math.max(-factoryEqGainLimit, Math.min(factoryEqGainLimit, ch.eqLowMidGainDb)),
        eqMidHighGainDb: Math.max(-factoryEqGainLimit, Math.min(factoryEqGainLimit, ch.eqMidHighGainDb)),
        eqLowMidFreqHz: isShelving
          ? factoryEq.lowShelfCornerHz?.value ?? 100
          : Math.max(factoryEq.lowMidMinHz.value, Math.min(factoryEq.lowMidMaxHz.value, ch.eqLowMidFreqHz)),
        eqMidHighFreqHz: isShelving
          ? factoryEq.highShelfCornerHz?.value ?? 10000
          : Math.max(factoryEq.midHighMinHz.value, Math.min(factoryEq.midHighMaxHz.value, ch.eqMidHighFreqHz)),
      };
      this.session.mixer.channels[idx] = next;
      this.kernel?.setChannelState(idx, next);
      this.postWorkletMessage({ type: 'channel', index: idx, params: { ...next } });
    }

    if (factoryId === 'yamaha-mt44') {
      this.updateYamahaMt44Extension((prev) => {
        const rawMm30 = prev.mm30 as {
          channels?: Array<Record<string, unknown>>;
          [k: string]: unknown;
        };
        if (!Array.isArray(rawMm30?.channels)) return prev;
        const nextChannels = rawMm30.channels.map((ch, idx) => {
          if (typeof channelIndex === 'number' && idx !== channelIndex) return ch;
          const trimVal = typeof ch.trimDb === 'number' ? ch.trimDb : 0;
          const toneVal = typeof ch.toneDb === 'number' ? ch.toneDb : 0;
          return {
            ...ch,
            preampModelId: 'yamaha-mt44',
            eqModelId: 'yamaha-mt44',
            trimDb: Math.max(0, Math.min(50, trimVal)),
            toneDb: Math.max(-12, Math.min(12, toneVal)),
            eqLowMidFreqHz: 250,
            eqLowMidGainDb: 0,
            eqMidHighFreqHz: 10000,
            eqMidHighGainDb: Math.max(-12, Math.min(12, toneVal)),
          };
        });
        return {
          ...prev,
          mm30: {
            ...rawMm30,
            channels: nextChannels,
          },
        };
      });
      return;
    }

    if (factoryId === 'clarion-5500') {
      this.updateClarion5500Extension((prev) => ({
        ...prev,
        xa5500: {
          ...prev.xa5500,
          channels: prev.xa5500.channels.map((ch, idx) => {
            if (typeof channelIndex === 'number' && idx !== channelIndex) return ch;
            return {
              ...ch,
              preampModelId: 'clarion-5500',
              eqModelId: 'clarion-5500',
              inputTrimDb: Math.max(0, Math.min(45, ch.inputTrimDb)),
              bassDb: Math.max(-12, Math.min(12, ch.bassDb)),
              trebleDb: Math.max(-12, Math.min(12, ch.trebleDb)),
            };
          }) as typeof prev.xa5500.channels,
        },
      }));
      return;
    }

    if (factoryId === 'fostex-x15') {
      this.updateFostexX15Extension((prev) => ({
        ...prev,
        channels: prev.channels.map((ch, idx) => {
          if (typeof channelIndex === 'number' && idx !== channelIndex) return ch;
          return {
            ...ch,
            preampModelId: 'fostex-x15',
            eqModelId: 'fostex-x15',
            trimDb: Math.max(0, Math.min(40, ch.trimDb)),
            bassDb: Math.max(-12, Math.min(12, ch.bassDb)),
            trebleDb: Math.max(-12, Math.min(12, ch.trebleDb)),
            eqLowMidFreqHz: 100,
            eqMidHighFreqHz: 10000,
          };
        }) as typeof prev.channels,
      }));
      return;
    }

    if (factoryId === 'cutec-mr402') {
      this.updateCutecMr402Extension((prev) => ({
        ...prev,
        channels: prev.channels.map((ch, idx) => {
          if (typeof channelIndex === 'number' && idx !== channelIndex) return ch;
          return {
            ...ch,
            preampModelId: 'cutec-mr402',
            eqModelId: 'cutec-mr402',
            eqLowMidFreqHz: 250,
            eqLowMidGainDb: 0,
            eqMidHighFreqHz: 3000,
            eqMidHighGainDb: 0,
            eqHighFreqHz: undefined,
            eqHighGainDb: undefined,
          };
        }) as typeof prev.channels,
      }));
      return;
    }

    this.onUpdate?.();
  }

  public setChannelAccessInsert(index: number, insert: AccessInsertType | UniversalProcessorType): void {
    if (index < 0 || index >= this.hardwareConfig.controls.channelCount) return;
    const prevRouting = this.ensureUniversalRouting();
    const channelNumber = index + 1;
    const slotId = `slot-ch${channelNumber}-access`;
    const pointId = `ch-${channelNumber}:post-preamp`;
    const existingSlot = prevRouting.processorSlots.find((s) => s.id === slotId);
    const existingConn = prevRouting.connections.find(
      (c) => c.type === 'insert' && c.sourceNodeId === pointId
    );
    if (
      this.accessInsertsState[index] === insert &&
      existingSlot?.processorType === insert &&
      !existingSlot.bypassed &&
      existingConn?.enabled &&
      existingConn.processorSlotIds?.includes(slotId)
    ) {
      return;
    }

    this.accessInsertsState[index] = insert;
    let nextSlots = prevRouting.processorSlots;
    if (!existingSlot) {
      nextSlots = [
        ...prevRouting.processorSlots,
        {
          id: slotId,
          label: `CH ${channelNumber} · Inserción Access`,
          processorType: insert,
          bypassed: false,
          params: getDefaultParamsForProcessor(insert),
        },
      ];
    } else if (existingSlot.processorType !== insert) {
      nextSlots = prevRouting.processorSlots.map((s) =>
        s.id === slotId
          ? {
              ...s,
              processorType: insert,
              bypassed: false,
              params: getDefaultParamsForProcessor(insert),
            }
          : s
      );
    }

    let nextConns = prevRouting.connections;
    if (!existingConn) {
      nextConns = [
        ...prevRouting.connections,
        {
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
        },
      ];
    } else {
      const hasSlot = existingConn.processorSlotIds?.includes(slotId) ?? false;
      if (!hasSlot || !existingConn.enabled) {
        const nextIds = hasSlot
          ? existingConn.processorSlotIds
          : [slotId, ...(existingConn.processorSlotIds ?? [])];
        nextConns = prevRouting.connections.map((c) =>
          c === existingConn ? { ...c, enabled: true, processorSlotIds: nextIds } : c
        );
      }
    }

    const nextRouting: UniversalRoutingGraphConfig = {
      ...prevRouting,
      processorSlots: nextSlots,
      connections: nextConns,
    };

    if (this.kernel) {
      this.kernel.setChannelAccessInsert(index, insert);
    }
    this.commitGranularRoutingState(nextRouting, false);
    if (this.kernel) {
      this.lastKernelAppliedRoutingRef = nextRouting;
    }
    this.lastAccessSyncedRoutingRef = nextRouting;
    this.lastAccessSyncedMachineId = this.hardwareConfig.identity.machineId;
    this.workletLatencyTelemetryDirty = true;
    this.postWorkletMessage({ type: 'accessInsert', index, insert });
    this.recomputeAndPushLatencyCompensation();
    this.onUpdate?.();
  }

  public updateUniversalSlotParams(
    slotId: string,
    params: Record<string, number>,
    bypassed?: boolean
  ): void {
    const prevRouting = this.ensureUniversalRouting();
    const prevSlot = prevRouting.processorSlots.find((s) => s.id === slotId);
    if (!prevSlot) return;

    const bypassChanged = bypassed !== undefined && bypassed !== prevSlot.bypassed;
    let anyParamChanged = false;
    for (const k in params) {
      const v = params[k];
      if (typeof v === 'number' && Number.isFinite(v) && prevSlot.params[k] !== v) {
        anyParamChanged = true;
        break;
      }
    }
    if (!bypassChanged && !anyParamChanged) {
      return;
    }

    const prevParams = prevSlot.params;
    const prevBypassed = prevSlot.bypassed;
    const workingRouting: UniversalRoutingGraphConfig = {
      ...prevRouting,
      processorSlots: prevRouting.processorSlots.map((s) =>
        s.id === slotId || prevRouting.reelTapeGroups ? { ...s } : s
      ),
      ...(prevRouting.reelTapeGroups
        ? { reelTapeGroups: { ...prevRouting.reelTapeGroups } }
        : {}),
    };

    const { updatedSlotIds } = applyReelTapeSlotPatch(workingRouting, slotId, params, bypassed);
    if (updatedSlotIds.length === 0) return;

    if (this.kernel) {
      const kRouting = this.kernel.getUniversalRoutingConfig();
      kRouting.reelTapeGroups = workingRouting.reelTapeGroups
        ? { ...workingRouting.reelTapeGroups }
        : undefined;
      for (let i = 0; i < updatedSlotIds.length; i++) {
        const id = updatedSlotIds[i];
        const s = workingRouting.processorSlots.find((x) => x.id === id);
        if (!s) continue;
        const kSlot = kRouting.processorSlots.find((x) => x.id === id);
        if (kSlot) {
          kSlot.reelTapeIndependentBackup = s.reelTapeIndependentBackup
            ? { ...s.reelTapeIndependentBackup }
            : undefined;
        }
        const isPrimary = id === slotId;
        this.kernel.routingEngine.updateSlotParameters(
          id,
          s.params,
          isPrimary ? bypassed : undefined,
          false
        );
      }
    }

    this.commitGranularRoutingState(workingRouting, false);
    if (this.kernel) {
      this.lastKernelAppliedRoutingRef = workingRouting;
    }

    for (let i = 0; i < updatedSlotIds.length; i++) {
      const id = updatedSlotIds[i];
      const s = workingRouting.processorSlots.find((x) => x.id === id);
      if (!s) continue;
      const isPrimary = id === slotId;
      this.postWorkletMessage({
        type: 'routingSlotParams',
        slotId: id,
        params: { ...s.params },
        bypassed: isPrimary ? bypassed : undefined,
      });
    }

    if (bypassed !== undefined && bypassed !== prevBypassed) {
      this.recordAutomationChangeIfArmed(
        `fx:${slotId}:bypass` as AutomationTargetKey,
        bypassed ? 1 : 0
      );
    }
    for (const [paramKey, val] of Object.entries(params)) {
      if (typeof val !== 'number' || !Number.isFinite(val)) continue;
      const oldVal = prevParams[paramKey];
      if (oldVal === undefined || Math.abs(val - oldVal) > 1e-5) {
        this.recordAutomationChangeIfArmed(
          `fx:${slotId}:${paramKey}` as AutomationTargetKey,
          val
        );
      }
    }

    this.syncAccessStateFromRouting();
    this.workletLatencyTelemetryDirty = true;
    this.recomputeAndPushLatencyCompensation();
    this.onUpdate?.();
  }

  public setInspectedReelTapeSlot(slotId: string | null): void {
    this.inspectedReelTapeSlotId = slotId;
    this.kernel?.setInspectedReelTapeSlot(slotId);
    this.postWorkletMessage({ type: 'setInspectedReelTapeSlot', slotId });
  }

  public updateUniversalConnectionParams(
    connId: string,
    patch: {
      enabled?: boolean;
      gain?: number;
      pan?: number;
      preFader?: boolean;
      insertTap?: SendInsertTap;
      chainBypassed?: boolean;
    }
  ): void {
    const prevRouting = this.ensureUniversalRouting();
    const conn = prevRouting.connections.find((c) => c.id === connId);
    if (!conn) return;

    const noOp =
      (patch.enabled === undefined || patch.enabled === conn.enabled) &&
      (patch.chainBypassed === undefined ||
        Boolean(patch.chainBypassed) === Boolean(conn.chainBypassed)) &&
      (patch.gain === undefined || patch.gain === conn.params.gain) &&
      (patch.pan === undefined || patch.pan === conn.params.pan) &&
      (patch.preFader === undefined || patch.preFader === conn.params.preFader) &&
      (patch.insertTap === undefined || patch.insertTap === conn.params.insertTap);
    if (noOp) return;

    const prevGain = conn.params.gain;
    const prevEnabled = conn.enabled;
    const prevChainByp = Boolean(conn.chainBypassed);

    if (patch.enabled === true && !conn.enabled && conn.type !== 'insert') {
      const check = validateRoutingConnection(this.machine.capabilities, prevRouting, {
        ...conn,
        enabled: true,
      });
      if (!check.valid) return;
    }

    if (this.kernel) {
      const ok = this.kernel.routingEngine.updateConnectionParams(connId, patch);
      if (!ok) return;
    }

    const nextConn = {
      ...conn,
      ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
      ...(patch.chainBypassed !== undefined ? { chainBypassed: patch.chainBypassed } : {}),
      params: {
        ...conn.params,
        ...(patch.gain !== undefined ? { gain: patch.gain } : {}),
        ...(patch.pan !== undefined ? { pan: patch.pan } : {}),
        ...(patch.preFader !== undefined ? { preFader: patch.preFader } : {}),
        ...(patch.insertTap !== undefined ? { insertTap: patch.insertTap } : {}),
      },
    };
    const nextRouting: UniversalRoutingGraphConfig = {
      ...prevRouting,
      connections: prevRouting.connections.map((c) => (c.id === connId ? nextConn : c)),
    };
    this.commitGranularRoutingState(nextRouting, false);
    if (this.kernel) {
      this.lastKernelAppliedRoutingRef = nextRouting;
    }
    this.postWorkletMessage({ type: 'routingConnParams', connId, patch: { ...patch } });

    if (
      (nextConn.id === 'conn-insert-master' ||
        (nextConn.type === 'insert' && nextConn.sourceNodeId === 'master:master-bus')) &&
      patch.chainBypassed !== undefined &&
      Boolean(patch.chainBypassed) !== prevChainByp
    ) {
      this.recordAutomationChangeIfArmed(
        'master:insertChainBypass',
        patch.chainBypassed ? 1 : 0
      );
    }
    const sendMatch = /^conn-send-ch(\d+)-fx-bus-(1|2)$/.exec(connId);
    if (sendMatch) {
      const nextEffective = nextConn.enabled ? nextConn.params.gain : 0;
      const prevEffective = prevEnabled ? prevGain : 0;
      if (Math.abs(nextEffective - prevEffective) > 1e-5) {
        const chNum = Number(sendMatch[1]);
        const fxParam = sendMatch[2] === '1' ? 'fxSendA' : 'fxSendB';
        this.recordAutomationChangeIfArmed(
          makeChannelAutomationTarget(chNum, fxParam),
          nextEffective
        );
      }
    }

    this.workletLatencyTelemetryDirty = true;
    this.recomputeAndPushLatencyCompensation();
    this.onUpdate?.();
  }

  public updateUniversalReturnState(
    retId: string,
    patch: {
      volume?: number;
      pan?: number;
      mute?: boolean;
      solo?: boolean;
      chainBypassed?: boolean;
    }
  ): void {
    const prevRouting = this.ensureUniversalRouting();
    const ret = prevRouting.returns.find((r) => r.id === retId);
    if (!ret) return;

    const noOp =
      (patch.volume === undefined || patch.volume === ret.volume) &&
      (patch.pan === undefined || patch.pan === ret.pan) &&
      (patch.mute === undefined || Boolean(patch.mute) === Boolean(ret.mute)) &&
      (patch.solo === undefined || Boolean(patch.solo) === Boolean(ret.solo)) &&
      (patch.chainBypassed === undefined ||
        Boolean(patch.chainBypassed) === Boolean(ret.chainBypassed));
    if (noOp) return;

    const prevVol = ret.volume;
    const prevPan = ret.pan;
    const prevMute = Boolean(ret.mute);
    const prevSolo = Boolean(ret.solo);
    const prevChainByp = Boolean(ret.chainBypassed);

    if (this.kernel) {
      const ok = this.kernel.routingEngine.updateReturnState(retId, patch);
      if (!ok) return;
    }

    const nextRet = {
      ...ret,
      ...(patch.volume !== undefined ? { volume: patch.volume } : {}),
      ...(patch.pan !== undefined ? { pan: patch.pan } : {}),
      ...(patch.mute !== undefined ? { mute: patch.mute } : {}),
      ...(patch.solo !== undefined ? { solo: patch.solo } : {}),
      ...(patch.chainBypassed !== undefined ? { chainBypassed: patch.chainBypassed } : {}),
    };
    const nextRouting: UniversalRoutingGraphConfig = {
      ...prevRouting,
      returns: prevRouting.returns.map((r) => (r.id === retId ? nextRet : r)),
    };
    this.commitGranularRoutingState(nextRouting, false);
    if (this.kernel) {
      this.lastKernelAppliedRoutingRef = nextRouting;
    }
    this.postWorkletMessage({ type: 'routingReturnState', retId, patch: { ...patch } });

    if (patch.volume !== undefined && Math.abs(patch.volume - prevVol) > 1e-5) {
      this.recordAutomationChangeIfArmed(
        `return:${retId}:volume` as AutomationTargetKey,
        patch.volume
      );
    }
    if (patch.pan !== undefined && Math.abs(patch.pan - prevPan) > 1e-5) {
      this.recordAutomationChangeIfArmed(
        `return:${retId}:pan` as AutomationTargetKey,
        patch.pan
      );
    }
    if (patch.mute !== undefined && Boolean(patch.mute) !== prevMute) {
      this.recordAutomationChangeIfArmed(
        `return:${retId}:mute` as AutomationTargetKey,
        patch.mute ? 1 : 0
      );
    }
    if (patch.solo !== undefined && Boolean(patch.solo) !== prevSolo) {
      this.recordAutomationChangeIfArmed(
        `return:${retId}:solo` as AutomationTargetKey,
        patch.solo ? 1 : 0
      );
    }
    if (patch.chainBypassed !== undefined && Boolean(patch.chainBypassed) !== prevChainByp) {
      this.recordAutomationChangeIfArmed(
        `return:${retId}:chainBypassed` as AutomationTargetKey,
        patch.chainBypassed ? 1 : 0
      );
      this.recordAutomationChangeIfArmed(
        `master:fxBusBypass:${retId}` as AutomationTargetKey,
        patch.chainBypassed ? 1 : 0
      );
    }

    this.workletLatencyTelemetryDirty = true;
    this.recomputeAndPushLatencyCompensation();
    this.onUpdate?.();
  }

  public updateUniversalBusState(
    busId: string,
    patch: {
      gain?: number;
      pan?: number;
      muted?: boolean;
      chainBypassed?: boolean;
    }
  ): void {
    const prevRouting = this.ensureUniversalRouting();
    const bus = prevRouting.buses.find((b) => b.id === busId);
    if (!bus) return;

    const noOp =
      (patch.gain === undefined || patch.gain === bus.gain) &&
      (patch.pan === undefined || patch.pan === bus.pan) &&
      (patch.muted === undefined || Boolean(patch.muted) === Boolean(bus.muted)) &&
      (patch.chainBypassed === undefined ||
        Boolean(patch.chainBypassed) === Boolean(bus.chainBypassed));
    if (noOp) return;

    const prevGain = bus.gain;
    const prevPan = bus.pan;
    const prevMuted = Boolean(bus.muted);
    const prevChainByp = Boolean(bus.chainBypassed);

    if (this.kernel) {
      const ok = this.kernel.routingEngine.updateBusState(busId, patch);
      if (!ok) return;
    }

    const nextBus = {
      ...bus,
      ...(patch.gain !== undefined ? { gain: patch.gain } : {}),
      ...(patch.pan !== undefined ? { pan: patch.pan } : {}),
      ...(patch.muted !== undefined ? { muted: patch.muted } : {}),
      ...(patch.chainBypassed !== undefined ? { chainBypassed: patch.chainBypassed } : {}),
    };
    const nextRouting: UniversalRoutingGraphConfig = {
      ...prevRouting,
      buses: prevRouting.buses.map((b) => (b.id === busId ? nextBus : b)),
    };
    this.commitGranularRoutingState(nextRouting, false);
    if (this.kernel) {
      this.lastKernelAppliedRoutingRef = nextRouting;
    }
    this.postWorkletMessage({ type: 'routingBusState', busId, patch: { ...patch } });

    if (patch.gain !== undefined && Math.abs(patch.gain - prevGain) > 1e-5) {
      this.recordAutomationChangeIfArmed(`bus:${busId}:gain` as AutomationTargetKey, patch.gain);
    }
    if (patch.pan !== undefined && Math.abs(patch.pan - prevPan) > 1e-5) {
      this.recordAutomationChangeIfArmed(`bus:${busId}:pan` as AutomationTargetKey, patch.pan);
    }
    if (patch.muted !== undefined && Boolean(patch.muted) !== prevMuted) {
      this.recordAutomationChangeIfArmed(
        `bus:${busId}:muted` as AutomationTargetKey,
        patch.muted ? 1 : 0
      );
    }
    if (patch.chainBypassed !== undefined && Boolean(patch.chainBypassed) !== prevChainByp) {
      this.recordAutomationChangeIfArmed(
        `bus:${busId}:chainBypassed` as AutomationTargetKey,
        patch.chainBypassed ? 1 : 0
      );
    }

    this.workletLatencyTelemetryDirty = true;
    this.recomputeAndPushLatencyCompensation();
    this.onUpdate?.();
  }

  public updateUniversalRouting(next: UniversalRoutingGraphConfig): void {
    const machineId = this.hardwareConfig.identity.machineId;
    let nextConfig: UniversalRoutingGraphConfig;
    if (this.kernel) {
      this.kernel.setUniversalRoutingConfig(next, false);
      nextConfig = cloneUniversalRoutingConfig(this.kernel.getUniversalRoutingConfig());
      this.lastKernelAppliedRoutingRef = nextConfig;
    } else {
      nextConfig = sanitizeRoutingGraph(
        this.machine.capabilities,
        cloneUniversalRoutingConfig(next)
      ).config;
    }
    this.session.universalRouting = nextConfig;
    this.ensuredRoutingRef = nextConfig;
    this.ensuredRoutingMachineId = machineId;
    this.lastSanitizedRoutingRef = nextConfig;
    this.lastSanitizedRoutingMachineId = machineId;
    this.universalRoutingRevision += 1;
    this.workletLatencyTelemetryDirty = true;
    this.postWorkletMessage({ type: 'universalRouting', config: nextConfig });
    this.syncAccessStateFromRouting();
    this.recomputeAndPushLatencyCompensation();
    this.onUpdate?.();
  }

  public resetUniversalRouting(): void {
    const def = createDefaultUniversalRoutingConfig(this.machine.capabilities);
    this.updateUniversalRouting(def);
  }

  public getUniversalRoutingOutputConfig(): RoutingEngineOutputConfig {
    const current = this.ensureUniversalRouting().outputConfig;
    const defaults = createDefaultRoutingOutputConfig();
    return current
      ? {
          printReturnsToMixdown: current.printReturnsToMixdown !== false,
          printMasterInsertsToMixdown: current.printMasterInsertsToMixdown !== false,
          printChannelInsertsToRecord: current.printChannelInsertsToRecord !== false,
        }
      : defaults;
  }

  public setUniversalRoutingOutputConfig(patch: Partial<RoutingEngineOutputConfig>): void {
    const routing = cloneUniversalRoutingConfig(this.ensureUniversalRouting());
    routing.outputConfig = {
      ...this.getUniversalRoutingOutputConfig(),
      ...patch,
    };
    this.updateUniversalRouting(routing);
  }

  public setRecordingMode(mode: RecordingMode): void {
    const effectiveMode = this.hardwareConfig.recording.supportedModes.includes(mode)
      ? mode
      : this.hardwareConfig.recording.defaultMode;
    if (this.session.recordingMode === effectiveMode) return;
    this.session.recordingMode = effectiveMode;
    this.kernel?.setRecordingMode(effectiveMode);
    this.postWorkletMessage({ type: 'recordingMode', value: effectiveMode });
    this.onUpdate?.();
  }

  public setMonitoringMode(mode: MonitoringMode): void {
    if (this.session.monitoringMode === mode) return;
    this.session.monitoringMode = mode;
    this.kernel?.setMonitoringMode(mode);
    this.postWorkletMessage({ type: 'monitoring', value: mode });
    this.recomputeAndPushLatencyCompensation();
    this.onUpdate?.();
  }

  public setDbxEnabled(enabled: boolean): void {
    const effective =
      this.hardwareConfig.noiseReduction.system === 'dbx-type-ii' &&
      (this.hardwareConfig.noiseReduction.switchable
        ? enabled
        : this.hardwareConfig.noiseReduction.enabledByDefault);
    if (this.session.mixer.dbxGlobalEnabled === effective) return;
    this.session.mixer.dbxGlobalEnabled = effective;
    this.kernel?.setDbxEnabled(effective);
    this.postWorkletMessage({ type: 'dbx', value: effective });
    this.onUpdate?.();
  }

  public setDbxTrackSwitches(patch: {
    tracks12?: boolean;
    tracks34?: boolean;
    track4SyncBypass?: boolean;
  }): void {
    if (!this.hardwareConfig.controls.hasRearDbxSwitches) return;
    const prevT12 = this.session.mixer.dbxTracks12Enabled ?? true;
    const prevT34 = this.session.mixer.dbxTracks34Enabled ?? true;
    const prevT4Sync = Boolean(this.session.mixer.dbxTrack4SyncBypass);
    const t12 = patch.tracks12 !== undefined ? Boolean(patch.tracks12) : prevT12;
    const t34 = patch.tracks34 !== undefined ? Boolean(patch.tracks34) : prevT34;
    const t4Sync = patch.track4SyncBypass !== undefined ? Boolean(patch.track4SyncBypass) : prevT4Sync;
    if (t12 === prevT12 && t34 === prevT34 && t4Sync === prevT4Sync) return;
    this.session.mixer.dbxTracks12Enabled = t12;
    this.session.mixer.dbxTracks34Enabled = t34;
    this.session.mixer.dbxTrack4SyncBypass = t4Sync;
    this.kernel?.setDbxTrackSwitches(t12, t34, t4Sync);
    this.postWorkletMessage({
      type: 'dbxSwitches',
      tracks12: t12,
      tracks34: t34,
      track4SyncBypass: t4Sync,
    });
    this.onUpdate?.();
  }

  public setDolbyCServiceBypass(bypass: boolean): void {
    if (this.hardwareConfig.noiseReduction.system !== 'dolby-c') return;
    const next = Boolean(bypass);
    if (Boolean(this.session.mixer.dolbyCServiceBypass) === next) return;
    this.session.mixer.dolbyCServiceBypass = next;
    this.kernel?.setDolbyCServiceBypass(next);
    this.postWorkletMessage({ type: 'dolbyCServiceBypass', value: next });
    this.onUpdate?.();
  }

  public setFostexPhonesSource(source: FostexPhonesSource): void {
    if ((this.session.fostexPhonesSource ?? 'monmix') === source) return;
    this.session.fostexPhonesSource = source;
    this.kernel?.setFostexPhonesSource(source);
    this.postWorkletMessage({ type: 'fostexPhonesSource', value: source });
    this.recomputeAndPushLatencyCompensation();
    this.onUpdate?.();
  }

  public setFostexMeterMode(mode: FostexMeterMode): void {
    const nextMode: FostexMeterMode = mode === 'mixer' ? 'mixer' : 'recorder';
    if ((this.session.fostexMeterMode ?? 'recorder') === nextMode) return;
    this.session.fostexMeterMode = nextMode;
    this.kernel?.setFostexMeterMode(nextMode);
    this.postWorkletMessage({ type: 'fostexMeterMode', value: nextMode });
    this.onUpdate?.();
  }

  public setFostexAuxInLevels(auxIn1: number, auxIn2: number): void {
    const prevA1 = this.session.mixer.auxIn1Level ?? 1;
    const prevA2 = this.session.mixer.auxIn2Level ?? 1;
    const a1 = Number.isFinite(auxIn1) ? Math.max(0, Math.min(1, auxIn1)) : 1;
    const a2 = Number.isFinite(auxIn2) ? Math.max(0, Math.min(1, auxIn2)) : 1;
    if (a1 === prevA1 && a2 === prevA2) return;
    this.session.mixer.auxIn1Level = a1;
    this.session.mixer.auxIn2Level = a2;
    this.kernel?.setFostexAuxInLevels(a1, a2);
    this.postWorkletMessage({ type: 'fostexAuxInLevels', auxIn1: a1, auxIn2: a2 });
    if (Math.abs(a1 - prevA1) > 1e-5) {
      this.recordAutomationChangeIfArmed('master:auxIn1Level', a1);
    }
    if (Math.abs(a2 - prevA2) > 1e-5) {
      this.recordAutomationChangeIfArmed('master:auxIn2Level', a2);
    }
    this.onUpdate?.();
  }

  public async setFostexTrackRecordState(
    trackIndex: 0 | 1 | 2 | 3,
    nextState: TrackRecordState
  ): Promise<{ ok: boolean; errorMessage?: string }> {
    if (!this.hardwareConfig.controls.hasTrackRecStateMachine) {
      return { ok: false };
    }
    if (
      (nextState === 'record' || nextState === 'record-ready') &&
      this.isPrimaryTapeWriteProtected()
    ) {
      return {
        ok: false,
        errorMessage: this.getPrimaryTapeWriteBlockError(),
      };
    }
    const states: [TrackRecordState, TrackRecordState, TrackRecordState, TrackRecordState] = [
      ...(this.session.trackRecStates ?? ['safe', 'safe', 'safe', 'safe']),
    ] as [TrackRecordState, TrackRecordState, TrackRecordState, TrackRecordState];
    const prevState = states[trackIndex];
    if (prevState === nextState) {
      return { ok: true };
    }
    const transportSnap = this.transport.getSnapshot();

    // Entering live RECORD while transport is in PLAY requires valid audio context & inputs
    if (nextState === 'record' && transportSnap.state === 'PLAY') {
      try {
        await this.ensureAudioContext();
      } catch (err) {
        return {
          ok: false,
          errorMessage:
            err instanceof Error ? err.message : 'No se pudo inicializar el motor de audio.',
        };
      }
      this.activeFostexLiveTrackStartMeters[trackIndex] = this.getAudioClockPositionMeters();
      this.lockActiveTakeCompensation();
    }

    // Punching out of live RECORD while transport stays in PLAY commits the punched region
    if (
      prevState === 'record' &&
      nextState !== 'record' &&
      this.activeFostexLiveTrackStartMeters[trackIndex] !== null
    ) {
      const startM = this.activeFostexLiveTrackStartMeters[trackIndex]!;
      const endM = this.getAudioClockPositionMeters();
      this.activeFostexLiveTrackStartMeters[trackIndex] = null;
      if (endM > startM + 0.002) {
        this.recordingEngine.commitRecordedRegion({
          session: this.session,
          cassette: this.cassette,
          trackIndex,
          startMeters: startM,
          endMeters: endM,
          generation: 1,
          recordingLevel: 0,
          dbxEnabled: false,
          operationType: 'punch-in',
        });
      }
      this.recomputeTrackSignalActivity();
      this.releaseActiveTakeCompensationIfIdle();
    }

    states[trackIndex] = nextState;
    this.session.trackRecStates = states;
    this.workletLatencyTelemetryDirty = true;
    this.kernel?.setFostexTrackRecStates(states);
    this.postWorkletMessage({ type: 'fostexTrackRecStates', states: [...states] });
    this.recomputeAndPushLatencyCompensation();
    this.notifyAllListeners();
    return { ok: true };
  }

  public getYamahaMt44Extension(): YamahaMt44SystemSessionExtension {
    const existing = this.session.machineExtensions?.['yamaha-mt44'];
    if (existing) {
      return normalizeYamahaMt44SystemSessionExtension(existing);
    }
    const base = createDefaultYamahaMt44SystemSessionExtension();
    const rawMm30 =
      (base.mm30 as Mm30SessionState | undefined) ?? createDefaultMm30SessionState();
    const syncedChannels = rawMm30.channels.map((ch, idx) => {
      const sessCh = this.session.mixer.channels[idx];
      if (!sessCh) return ch;
      const inputSource: Mm30SessionState['channels'][number]['inputSource'] =
        sessCh.inputSelect === 'off'
          ? 'off'
          : sessCh.inputSelect === 'tape'
          ? 'tape'
          : 'mic-line';
      return {
        ...ch,
        inputSource,
        trimDb: sessCh.trimDb,
        fader: sessCh.fader,
        pan: sessCh.pan,
        echoSend: sessCh.auxGain,
        mute: Boolean(sessCh.mute),
        audioInputDeviceId: sessCh.audioInputDeviceId,
        audioInputChannel: sessCh.audioInputChannel,
        eqLowMidFreqHz: sessCh.eqLowMidFreqHz,
        eqLowMidGainDb: sessCh.eqLowMidGainDb,
        eqMidHighFreqHz: sessCh.eqMidHighFreqHz,
        eqMidHighGainDb: sessCh.eqMidHighGainDb,
      };
    }) as Mm30SessionState['channels'];
    const created: YamahaMt44SystemSessionExtension = {
      ...base,
      mt44: {
        ...base.mt44,
        phonesLevel: this.phonesLevelState,
      },
      mm30: {
        ...rawMm30,
        channels: syncedChannels,
        masterFader: this.session.mixer.masterFader,
        phonesLevel: this.phonesLevelState,
      } as unknown as Record<string, unknown>,
    };
    this.session.machineExtensions = {
      ...(this.session.machineExtensions ?? {}),
      'yamaha-mt44': created,
    };
    return created;
  }

  private syncYamahaRecordedRegionsFromSession(): void {
    if (this.hardwareConfig.identity.machineId !== 'yamaha-mt44') return;
    const ext = this.getYamahaMt44Extension();
    const tracks = ext.mt44.tracks.map((tr, i) => ({
      ...tr,
      recordedRegions: this.session.tracks[i].recordings.map((r) => ({ ...r })),
    })) as YamahaMt44SystemSessionExtension['mt44']['tracks'];
    this.session.machineExtensions = {
      ...(this.session.machineExtensions ?? {}),
      'yamaha-mt44': {
        ...ext,
        mt44: {
          ...ext.mt44,
          tracks,
        },
      },
    };
  }

  private syncSessionMixerFromYamahaMt44Extension(
    ext: YamahaMt44SystemSessionExtension,
    pushKernelAndWorklet: boolean
  ): void {
    const mm30 = (ext.mm30 as Mm30SessionState | undefined) ?? createDefaultMm30SessionState();
    const chCount = Math.min(4, this.session.mixer.channels.length);
    for (let i = 0; i < chCount; i++) {
      const cur = this.session.mixer.channels[i];
      const mmCh = mm30.channels?.[i];
      const mtTr = ext.mt44.tracks[i];
      if (!cur || !mmCh || !mtTr) continue;

      const mappedInput: ChannelMixerState['inputSelect'] =
        mmCh.inputSource === 'off' ? 'off' : mmCh.inputSource === 'tape' ? 'tape' : 'mic-line';
      const nextRecArmed =
        mtTr.mode === 'rec' && (ext.mt44.hasReflectiveFoil !== false || i < 2);
      const nextPreamp = mmCh.preampModelId ?? 'yamaha-mt44';
      const nextEq = mmCh.eqModelId ?? 'yamaha-mt44';
      const nextLowHz = mmCh.eqLowMidFreqHz ?? 250;
      const nextLowDb = mmCh.eqLowMidGainDb ?? 0;
      const nextHighHz = mmCh.eqMidHighFreqHz ?? 10000;
      const nextHighDb =
        nextEq === 'yamaha-mt44' ? mmCh.toneDb : mmCh.eqMidHighGainDb ?? mmCh.toneDb;
      const nextDevId =
        mmCh.audioInputDeviceId !== undefined
          ? mmCh.audioInputDeviceId ?? undefined
          : cur.audioInputDeviceId;
      const nextDevCh = mmCh.audioInputChannel ?? cur.audioInputChannel;

      const changed =
        cur.recArmed !== nextRecArmed ||
        cur.inputSelect !== mappedInput ||
        cur.preampModelId !== nextPreamp ||
        cur.eqModelId !== nextEq ||
        cur.trimDb !== mmCh.trimDb ||
        cur.eqLowMidFreqHz !== nextLowHz ||
        cur.eqLowMidGainDb !== nextLowDb ||
        cur.eqMidHighFreqHz !== nextHighHz ||
        cur.eqMidHighGainDb !== nextHighDb ||
        cur.fader !== mmCh.fader ||
        cur.pan !== mmCh.pan ||
        cur.auxGain !== mmCh.echoSend ||
        Boolean(cur.mute) !== Boolean(mmCh.mute) ||
        cur.audioInputDeviceId !== nextDevId ||
        cur.audioInputChannel !== nextDevCh;

      if (!changed) continue;

      const nextCh: ChannelMixerState = {
        ...cur,
        recArmed: nextRecArmed,
        inputSelect: mappedInput,
        preampModelId: nextPreamp,
        eqModelId: nextEq,
        trimDb: mmCh.trimDb,
        eqLowMidFreqHz: nextLowHz,
        eqLowMidGainDb: nextLowDb,
        eqMidHighFreqHz: nextHighHz,
        eqMidHighGainDb: nextHighDb,
        fader: mmCh.fader,
        pan: mmCh.pan,
        auxGain: mmCh.echoSend,
        mute: Boolean(mmCh.mute),
        audioInputDeviceId: nextDevId,
        audioInputChannel: nextDevCh,
      };
      this.session.mixer.channels[i] = nextCh;

      if (pushKernelAndWorklet) {
        this.kernel?.setChannelState(i, nextCh);
        this.postWorkletMessage({ type: 'channel', index: i, params: { ...nextCh } });
        const chNum = i + 1;
        if (Math.abs(nextCh.fader - cur.fader) > 1e-5) {
          this.recordAutomationChangeIfArmed(makeChannelAutomationTarget(chNum, 'fader'), nextCh.fader);
        }
        if (Math.abs(nextCh.pan - cur.pan) > 1e-5) {
          this.recordAutomationChangeIfArmed(makeChannelAutomationTarget(chNum, 'pan'), nextCh.pan);
        }
        if (Boolean(nextCh.mute) !== Boolean(cur.mute)) {
          this.recordAutomationChangeIfArmed(makeChannelAutomationTarget(chNum, 'mute'), nextCh.mute ? 1 : 0);
        }
        if (Math.abs(nextCh.trimDb - cur.trimDb) > 1e-4) {
          this.recordAutomationChangeIfArmed(makeChannelAutomationTarget(chNum, 'trimDb'), nextCh.trimDb);
        }
        if (Math.abs(nextCh.auxGain - cur.auxGain) > 1e-5) {
          this.recordAutomationChangeIfArmed(makeChannelAutomationTarget(chNum, 'auxGain'), nextCh.auxGain);
        }
        if (Math.abs(nextCh.eqLowMidGainDb - cur.eqLowMidGainDb) > 1e-4) {
          this.recordAutomationChangeIfArmed(
            makeChannelAutomationTarget(chNum, 'eqLowMidGainDb'),
            nextCh.eqLowMidGainDb
          );
        }
        if (Math.abs(nextCh.eqMidHighGainDb - cur.eqMidHighGainDb) > 1e-4) {
          this.recordAutomationChangeIfArmed(
            makeChannelAutomationTarget(chNum, 'eqMidHighGainDb'),
            nextCh.eqMidHighGainDb
          );
        }
        if (Math.abs(nextCh.eqLowMidFreqHz - cur.eqLowMidFreqHz) > 1e-3) {
          this.recordAutomationChangeIfArmed(
            makeChannelAutomationTarget(chNum, 'eqLowMidFreqHz'),
            nextCh.eqLowMidFreqHz
          );
        }
        if (Math.abs(nextCh.eqMidHighFreqHz - cur.eqMidHighFreqHz) > 1e-3) {
          this.recordAutomationChangeIfArmed(
            makeChannelAutomationTarget(chNum, 'eqMidHighFreqHz'),
            nextCh.eqMidHighFreqHz
          );
        }
        if (
          mappedInput !== cur.inputSelect &&
          isExternalChannelInput(mappedInput) &&
          this.canCreateAudioContextInEnv()
        ) {
          void this.ensureAudioContext().catch(() => {});
        }
      }
    }

    if (
      typeof mm30.masterFader === 'number' &&
      Number.isFinite(mm30.masterFader) &&
      Math.abs(this.session.mixer.masterFader - mm30.masterFader) > 1e-6
    ) {
      this.session.mixer.masterFader = mm30.masterFader;
      if (pushKernelAndWorklet) {
        this.kernel?.setMasterFader(mm30.masterFader);
        this.postWorkletMessage({ type: 'masterFader', value: mm30.masterFader });
        this.recordAutomationChangeIfArmed('master:fader', mm30.masterFader);
      }
    }
  }

  private applyYamahaLivePunchTransitions(
    prev: YamahaMt44SystemSessionExtension,
    next: YamahaMt44SystemSessionExtension
  ): void {
    if (this.isPrimaryTapeWriteProtected()) return;
    const trSnap = this.transport.getSnapshot();
    const isRolling = trSnap.state === 'PLAY' || trSnap.state === 'RECORD';
    if (!isRolling) return;

    let anyArmed = false;
    let committedAny = false;
    for (let t = 0; t < 4; t++) {
      const idx = t as 0 | 1 | 2 | 3;
      const wasRec =
        prev.mt44.tracks[idx]?.mode === 'rec' &&
        (prev.mt44.hasReflectiveFoil !== false || idx < 2);
      const isRec =
        next.mt44.tracks[idx]?.mode === 'rec' &&
        (next.mt44.hasReflectiveFoil !== false || idx < 2);
      if (isRec) anyArmed = true;

      if (!wasRec && isRec) {
        this.disarmLoopForRecordingIfActive();
        if (this.activeYamahaLiveTrackStartMeters[idx] === null) {
          this.activeYamahaLiveTrackStartMeters[idx] = this.getAudioClockPositionMeters();
        }
        this.lockActiveTakeCompensation();
        if (this.canCreateAudioContextInEnv()) {
          void this.ensureAudioContext().catch(() => {});
        }
      } else if (wasRec && !isRec) {
        const startM = this.activeYamahaLiveTrackStartMeters[idx];
        this.activeYamahaLiveTrackStartMeters[idx] = null;
        const endM = this.getAudioClockPositionMeters();
        if (startM !== null && endM > startM + 0.002) {
          this.recordingEngine.commitRecordedRegion({
            session: this.session,
            cassette: this.cassette,
            trackIndex: idx,
            startMeters: startM,
            endMeters: endM,
            generation: 1,
            recordingLevel: 0,
            dbxEnabled: false,
            nrMode: prev.mt44.tracks[idx]?.dolbyMode ?? 'off',
            operationType: 'punch-in',
          });
          next.mt44.tracks[idx] = {
            ...next.mt44.tracks[idx],
            recordedRegions: this.session.tracks[idx].recordings.map((r) => ({ ...r })),
          };
          committedAny = true;
        }
      }
    }

    if (anyArmed && trSnap.state === 'PLAY') {
      this.transport.pressRecord();
      this.session.transport = this.transport.getSnapshot();
      this.postWorkletMessage({ type: 'record' });
    } else if (!anyArmed && trSnap.state === 'RECORD' && this.activeRecordStartMeters === null) {
      this.transport.punchOutToPlay();
      this.session.transport = this.transport.getSnapshot();
      this.postWorkletMessage({ type: 'punchOutToPlay' });
    }
    if (committedAny) {
      this.recomputeTrackSignalActivity();
    }
    this.releaseActiveTakeCompensationIfIdle();
  }

  private getChannelInsertLatencyArrayForCheck(): number[] {
    if (this.kernel) {
      const count = this.hardwareConfig.controls.channelCount;
      const out: number[] = [];
      for (let i = 1; i <= count; i++) {
        out.push(this.kernel.routingEngine.getChannelInsertLatencySamples(i, 'all'));
      }
      return out;
    }
    const sessionRate = resolveSessionSampleRate(this.session.sampleRate, PROJECT_SAMPLE_RATE);
    const activeProfileSpec = resolvePerformanceProfile(this.performanceProfileState);
    return computeRoutingConfigLatencySummary(
      this.session.universalRouting,
      sessionRate,
      activeProfileSpec.maxOversamplingFactor,
      this.hardwareConfig.controls.channelCount,
      this.hardwareConfig.controls.trackCount,
      this.hardwareConfig.identity.machineId
    ).channelInsertAll;
  }

  private reconcileChannelInputRoutingTransitions(
    prevMeta: ReadonlyArray<{
      prevCh: ChannelMixerState | undefined;
      prevResolvedStreamDevId: string | undefined;
    }>
  ): void {
    let routingControlChanged = false;
    let needsRelease = false;
    let requireActiveExternalChannelForRelease = false;
    let releaseCandidateIds: Set<string> | undefined;

    for (let i = 0; i < prevMeta.length; i++) {
      const prev = prevMeta[i].prevCh;
      const next = this.session.mixer.channels[i];
      if (!next) continue;

      const isDeactivatingSlot =
        !isExternalChannelInput(next.inputSelect) &&
        !(Boolean(next.monitorEnabled) && next.monitorSource === 'input');
      const explicitDeactivationAction =
        next.inputSelect === 'off' ||
        !prev ||
        prev.inputSelect !== next.inputSelect ||
        Boolean(prev.monitorEnabled) !== Boolean(next.monitorEnabled) ||
        prev.monitorSource !== next.monitorSource;
      if (isDeactivatingSlot && explicitDeactivationAction) {
        this.getExplicitConfiguredSlotsForActiveMachine(false)?.delete(i);
      }

      const slotChanged =
        !prev ||
        prev.audioInputDeviceId !== next.audioInputDeviceId ||
        prev.audioInputChannel !== next.audioInputChannel ||
        prev.inputSelect !== next.inputSelect ||
        Boolean(prev.monitorEnabled) !== Boolean(next.monitorEnabled) ||
        prev.monitorSource !== next.monitorSource;
      if (!slotChanged) continue;
      routingControlChanged = true;

      if (
        prev &&
        (prev.audioInputDeviceId !== next.audioInputDeviceId ||
          (next.inputSelect === 'off' && prev.inputSelect !== 'off' && !next.monitorEnabled))
      ) {
        needsRelease = true;
        if (next.inputSelect === 'off' && prev.audioInputDeviceId === next.audioInputDeviceId) {
          requireActiveExternalChannelForRelease = true;
        }
        const candidateId = prevMeta[i].prevResolvedStreamDevId;
        if (candidateId) {
          if (!releaseCandidateIds) releaseCandidateIds = new Set<string>();
          releaseCandidateIds.add(candidateId);
        }
      }
    }

    if (routingControlChanged) {
      this.rebuildInputRoutingMatrix({ skipLatencyRecompute: true });
      if (needsRelease) {
        this.releaseUnusedDeviceStreams({
          requireActiveExternalChannel: requireActiveExternalChannelForRelease,
          onlyDeviceIds: releaseCandidateIds,
        });
      }
    }

    if (!this.canCreateAudioContextInEnv()) return;
    const md = this.getMediaDevicesApi();
    const alreadyAuthorized =
      this.deviceStreams.size > 0 ||
      this.micStream !== null ||
      this.hasEnumeratedDeviceLabels;
    for (let i = 0; i < prevMeta.length; i++) {
      const prev = prevMeta[i].prevCh;
      const next = this.session.mixer.channels[i];
      if (!next) continue;
      const slotChanged =
        !prev ||
        prev.audioInputDeviceId !== next.audioInputDeviceId ||
        prev.audioInputChannel !== next.audioInputChannel ||
        prev.inputSelect !== next.inputSelect ||
        Boolean(prev.monitorEnabled) !== Boolean(next.monitorEnabled) ||
        prev.monitorSource !== next.monitorSource;
      if (!slotChanged) continue;
      const wantsLiveAudio =
        isExternalChannelInput(next.inputSelect) ||
        Boolean(next.monitorEnabled);
      if (!wantsLiveAudio) continue;
      const needsExtInput =
        isExternalChannelInput(next.inputSelect) ||
        (Boolean(next.monitorEnabled) && next.monitorSource === 'input');
      if (
        !needsExtInput ||
        !alreadyAuthorized ||
        this.externalSourceMode !== 'microphone' ||
        !md?.getUserMedia
      ) {
        continue;
      }
      const rawDevId = next.audioInputDeviceId ?? 'default';
      const resolvedSibling =
        rawDevId === 'default'
          ? this.resolveDefaultHardwareAliasTarget()
          : undefined;
      const devId = resolvedSibling?.deviceId ?? rawDevId;
      if (devId !== 'test-synth' && !this.deviceStreams.has(devId)) {
        void this.connectAudioInputDevice(devId);
      }
    }
  }

  public updateYamahaMt44Extension(
    updater:
      | YamahaMt44SystemSessionExtension
      | ((prev: YamahaMt44SystemSessionExtension) => YamahaMt44SystemSessionExtension)
  ): YamahaMt44SystemSessionExtension {
    const prev = this.getYamahaMt44Extension();
    const rawNext = typeof updater === 'function' ? updater(prev) : updater;
    let next = normalizeYamahaMt44SystemSessionExtension(rawNext);
    if (this.isPrimaryTapeWriteProtected()) {
      next = normalizeYamahaMt44SystemSessionExtension({
        ...next,
        mt44: {
          ...next.mt44,
          tracks: next.mt44.tracks.map((tr) =>
            tr.mode === 'rec' ? { ...tr, mode: 'play' as const } : tr
          ) as YamahaMt44SystemSessionExtension['mt44']['tracks'],
        },
      });
    }
    const prevMm30 = (prev.mm30 as Mm30SessionState | undefined) ?? createDefaultMm30SessionState();
    const nextMm30 = (next.mm30 as Mm30SessionState | undefined) ?? createDefaultMm30SessionState();
    const isYamahaActive = this.hardwareConfig.identity.machineId === 'yamaha-mt44';

    const prevChannelsMeta = isYamahaActive
      ? this.session.mixer.channels.slice(0, 4).map((cur, idx) => {
          const nextMmCh = nextMm30.channels?.[idx];
          const nextMappedInput: ChannelMixerState['inputSelect'] = !nextMmCh
            ? cur.inputSelect
            : nextMmCh.inputSource === 'off'
            ? 'off'
            : nextMmCh.inputSource === 'tape'
            ? 'tape'
            : 'mic-line';
          const nextDevId =
            nextMmCh && nextMmCh.audioInputDeviceId !== undefined
              ? nextMmCh.audioInputDeviceId ?? undefined
              : cur.audioInputDeviceId;
          const devChanged = cur.audioInputDeviceId !== nextDevId;
          const inputChanged = cur.inputSelect !== nextMappedInput;
          return {
            prevCh: cur,
            prevResolvedStreamDevId:
              devChanged || inputChanged
                ? this.resolveSlotStreamAndRoute(idx).streamEntry?.deviceId
                : undefined,
          };
        })
      : [];

    this.session.machineExtensions = {
      ...(this.session.machineExtensions ?? {}),
      'yamaha-mt44': next,
    };

    if (Math.abs(next.mt44.requestedPitchFraction - prev.mt44.requestedPitchFraction) > 1e-6) {
      this.transport.setPitch(next.mt44.requestedPitchFraction);
      this.session.transport = this.transport.getSnapshot();
      this.postWorkletMessage({ type: 'pitch', value: next.mt44.requestedPitchFraction });
    }
    if (next.mt44.zeroReturnMode !== prev.mt44.zeroReturnMode) {
      this.transport.setZeroReturnMode(next.mt44.zeroReturnMode);
      this.session.transport = this.transport.getSnapshot();
      this.postWorkletMessage({ type: 'zeroReturnMode', value: next.mt44.zeroReturnMode });
    }

    const mm30PhonesChanged = Math.abs((nextMm30.phonesLevel ?? 0.7) - (prevMm30.phonesLevel ?? 0.7)) > 1e-6;
    const mt44PhonesChanged = Math.abs(next.mt44.phonesLevel - prev.mt44.phonesLevel) > 1e-6;
    if (mm30PhonesChanged || mt44PhonesChanged) {
      const nextPhones = mm30PhonesChanged ? nextMm30.phonesLevel : next.mt44.phonesLevel;
      this.phonesLevelState = nextPhones;
      this.session.phonesLevel = nextPhones;
      this.kernel?.setPhonesLevel(nextPhones);
      this.postWorkletMessage({ type: 'phonesLevel', value: nextPhones });
    }

    let yamahaLatencyRouteChanged = false;
    if (isYamahaActive) {
      this.syncSessionMixerFromYamahaMt44Extension(next, true);
      this.reconcileChannelInputRoutingTransitions(prevChannelsMeta);
      this.applyYamahaLivePunchTransitions(prev, next);
      this.session.machineExtensions = {
        ...(this.session.machineExtensions ?? {}),
        'yamaha-mt44': next,
      };
      const routingSummary = this.getActiveRoutingSummaryForLatencyCheck();
      const prevMonBreakdown = this.computeYamahaExtensionMonitorDelayBreakdown(prev, routingSummary);
      const nextMonBreakdown = this.computeYamahaExtensionMonitorDelayBreakdown(next, routingSummary);
      if (
        prevMonBreakdown.activeMonitorPlaybackDelaySamples !==
          nextMonBreakdown.activeMonitorPlaybackDelaySamples ||
        prevMonBreakdown.activeMonitorInputChannelDelaySamples !==
          nextMonBreakdown.activeMonitorInputChannelDelaySamples
      ) {
        yamahaLatencyRouteChanged = true;
      } else {
        for (let i = 0; i < 4; i++) {
          const pCh = prevMm30.channels?.[i];
          const nCh = nextMm30.channels?.[i];
          if (!pCh || !nCh) continue;
          const pExtAssigned = (pCh.inputSource ?? 'tape') === 'mic-line';
          const nExtAssigned = (nCh.inputSource ?? 'tape') === 'mic-line';
          const pDevId = prevChannelsMeta[i]?.prevCh?.audioInputDeviceId ?? 'default';
          const nDevId = this.session.mixer.channels[i]?.audioInputDeviceId ?? 'default';
          if (pExtAssigned !== nExtAssigned || (nExtAssigned && pDevId !== nDevId)) {
            yamahaLatencyRouteChanged = true;
            break;
          }
        }
      }
      if (Math.abs((nextMm30.auxInLevel ?? 0.75) - (prevMm30.auxInLevel ?? 0.75)) > 1e-5) {
        this.recordAutomationChangeIfArmed('master:mm30AuxInLevel', nextMm30.auxInLevel);
      }
      if (Boolean(nextMm30.graphicEqEnabled) !== Boolean(prevMm30.graphicEqEnabled)) {
        this.recordAutomationChangeIfArmed(
          'master:graphicEqEnabled',
          nextMm30.graphicEqEnabled ? 1 : 0
        );
      }
      for (let b = 0; b < 7; b++) {
        const nb = nextMm30.graphicEqBandsDb[b] ?? 0;
        const pb = prevMm30.graphicEqBandsDb[b] ?? 0;
        if (Math.abs(nb - pb) > 1e-4) {
          this.recordAutomationChangeIfArmed(
            `master:graphicEqBand:${b as 0 | 1 | 2 | 3 | 4 | 5 | 6}`,
            nb
          );
        }
      }
      if (Boolean(nextMm30.echo.enabled) !== Boolean(prevMm30.echo.enabled)) {
        this.recordAutomationChangeIfArmed('master:echoEnabled', nextMm30.echo.enabled ? 1 : 0);
      }
      if (Math.abs(nextMm30.echo.time - prevMm30.echo.time) > 1e-5) {
        this.recordAutomationChangeIfArmed('master:echoTime', nextMm30.echo.time);
      }
      if (Math.abs(nextMm30.echo.repeat - prevMm30.echo.repeat) > 1e-5) {
        this.recordAutomationChangeIfArmed('master:echoRepeat', nextMm30.echo.repeat);
      }
      if (Math.abs(nextMm30.echo.level - prevMm30.echo.level) > 1e-5) {
        this.recordAutomationChangeIfArmed('master:echoLevel', nextMm30.echo.level);
      }
      if (mm30PhonesChanged || mt44PhonesChanged) {
        this.recordAutomationChangeIfArmed(
          'master:phonesLevel',
          mm30PhonesChanged ? nextMm30.phonesLevel : next.mt44.phonesLevel
        );
      }
    }

    this.kernel?.applyYamahaMt44Extension(next);
    this.postWorkletMessage({ type: 'yamahaMt44Extension', extension: next });
    if (yamahaLatencyRouteChanged) {
      this.workletLatencyTelemetryDirty = true;
      this.recomputeAndPushLatencyCompensation();
    }
    this.notifyAllListeners();
    return next;
  }

  private mapXaInputSourceToChannelInputSelect(
    src: Clarion5500SystemSessionExtension['xa5500']['channels'][number]['inputSource']
  ): ChannelMixerState['inputSelect'] {
    if (src === 'mic-line') return 'mic-line';
    if (src === 'guitar-hi-z' || src === 'aux') return 'line';
    if (src === 'off') return 'off';
    return 'tape';
  }

  private syncSessionMixerFromClarion5500Extension(
    ext: Clarion5500SystemSessionExtension,
    pushKernelAndWorklet: boolean
  ): void {
    const chCount = Math.min(4, this.session.mixer.channels.length);
    for (let i = 0; i < chCount; i++) {
      const cur = this.session.mixer.channels[i];
      const xdCh = ext.xd5500.channels[i];
      const xaCh = ext.xa5500.channels[i];
      if (!cur || !xdCh || !xaCh) continue;

      const mappedInput = this.mapXaInputSourceToChannelInputSelect(xaCh.inputSource);
      const nextRecArmed = xdCh.mode === 'rec';
      const nextPreamp = xaCh.preampModelId ?? 'clarion-5500';
      const nextEq = xaCh.eqModelId ?? 'clarion-5500';
      const nextLowHz = xaCh.eqLowMidFreqHz ?? 100;
      const nextHighHz = xaCh.eqMidHighFreqHz ?? 10000;

      const changed =
        cur.recArmed !== nextRecArmed ||
        cur.inputSelect !== mappedInput ||
        cur.preampModelId !== nextPreamp ||
        cur.eqModelId !== nextEq ||
        cur.trimDb !== xaCh.inputTrimDb ||
        cur.eqLowMidFreqHz !== nextLowHz ||
        cur.eqLowMidGainDb !== xaCh.bassDb ||
        cur.eqMidHighFreqHz !== nextHighHz ||
        cur.eqMidHighGainDb !== xaCh.trebleDb ||
        cur.fader !== xaCh.fader ||
        cur.pan !== xaCh.pan ||
        cur.mute !== xaCh.mute ||
        cur.solo !== xaCh.solo;

      if (!changed) continue;

      const nextCh: ChannelMixerState = {
        ...cur,
        recArmed: nextRecArmed,
        inputSelect: mappedInput,
        preampModelId: nextPreamp,
        eqModelId: nextEq,
        trimDb: xaCh.inputTrimDb,
        eqLowMidFreqHz: nextLowHz,
        eqLowMidGainDb: xaCh.bassDb,
        eqMidHighFreqHz: nextHighHz,
        eqMidHighGainDb: xaCh.trebleDb,
        fader: xaCh.fader,
        pan: xaCh.pan,
        mute: xaCh.mute,
        solo: xaCh.solo,
      };
      this.session.mixer.channels[i] = nextCh;

      if (pushKernelAndWorklet) {
        this.kernel?.setChannelState(i, nextCh);
        this.postWorkletMessage({ type: 'channel', index: i, params: { ...nextCh } });
        const chNum = i + 1;
        if (Math.abs(nextCh.fader - cur.fader) > 1e-5) {
          this.recordAutomationChangeIfArmed(makeChannelAutomationTarget(chNum, 'fader'), nextCh.fader);
        }
        if (Math.abs(nextCh.pan - cur.pan) > 1e-5) {
          this.recordAutomationChangeIfArmed(makeChannelAutomationTarget(chNum, 'pan'), nextCh.pan);
        }
        if (Boolean(nextCh.mute) !== Boolean(cur.mute)) {
          this.recordAutomationChangeIfArmed(makeChannelAutomationTarget(chNum, 'mute'), nextCh.mute ? 1 : 0);
        }
        if (Boolean(nextCh.solo) !== Boolean(cur.solo)) {
          this.recordAutomationChangeIfArmed(makeChannelAutomationTarget(chNum, 'solo'), nextCh.solo ? 1 : 0);
        }
        if (Math.abs(nextCh.trimDb - cur.trimDb) > 1e-4) {
          this.recordAutomationChangeIfArmed(makeChannelAutomationTarget(chNum, 'trimDb'), nextCh.trimDb);
        }
        if (Math.abs(nextCh.eqLowMidGainDb - cur.eqLowMidGainDb) > 1e-4) {
          this.recordAutomationChangeIfArmed(
            makeChannelAutomationTarget(chNum, 'eqLowMidGainDb'),
            nextCh.eqLowMidGainDb
          );
        }
        if (Math.abs(nextCh.eqMidHighGainDb - cur.eqMidHighGainDb) > 1e-4) {
          this.recordAutomationChangeIfArmed(
            makeChannelAutomationTarget(chNum, 'eqMidHighGainDb'),
            nextCh.eqMidHighGainDb
          );
        }
        if (Math.abs(nextCh.eqLowMidFreqHz - cur.eqLowMidFreqHz) > 1e-3) {
          this.recordAutomationChangeIfArmed(
            makeChannelAutomationTarget(chNum, 'eqLowMidFreqHz'),
            nextCh.eqLowMidFreqHz
          );
        }
        if (Math.abs(nextCh.eqMidHighFreqHz - cur.eqMidHighFreqHz) > 1e-3) {
          this.recordAutomationChangeIfArmed(
            makeChannelAutomationTarget(chNum, 'eqMidHighFreqHz'),
            nextCh.eqMidHighFreqHz
          );
        }
        if (
          mappedInput !== cur.inputSelect &&
          isExternalChannelInput(mappedInput) &&
          this.canCreateAudioContextInEnv()
        ) {
          void this.ensureAudioContext().catch(() => {});
        }
      }
    }

    if (Math.abs(this.session.mixer.masterFader - ext.xa5500.masterLevel) > 1e-6) {
      this.session.mixer.masterFader = ext.xa5500.masterLevel;
      if (pushKernelAndWorklet) {
        this.kernel?.setMasterFader(ext.xa5500.masterLevel);
        this.postWorkletMessage({ type: 'masterFader', value: ext.xa5500.masterLevel });
        this.recordAutomationChangeIfArmed('master:fader', ext.xa5500.masterLevel);
      }
    }
  }

  private isClarionPlayPunchActive(state: TransportSnapshot['state']): boolean {
    if (this.hardwareConfig.identity.machineId !== 'clarion-5500' || state !== 'PLAY') {
      return false;
    }
    const ext = this.session.machineExtensions?.['clarion-5500'];
    return Boolean(
      ext?.xd5500?.punchInArmed && ext.xd5500.channels.some((c) => c.mode === 'rec')
    );
  }

  public getClarion5500Extension(): Clarion5500SystemSessionExtension {
    const existing = this.session.machineExtensions?.['clarion-5500'];
    if (existing) {
      return normalizeClarion5500SystemSessionExtension(existing);
    }
    const created = createDefaultClarion5500SystemSessionExtension();
    this.session.machineExtensions = {
      ...(this.session.machineExtensions ?? {}),
      'clarion-5500': created,
    };
    return created;
  }

  public updateClarion5500Extension(
    updater:
      | Clarion5500SystemSessionExtension
      | ((prev: Clarion5500SystemSessionExtension) => Clarion5500SystemSessionExtension)
  ): Clarion5500SystemSessionExtension {
    const prev = this.getClarion5500Extension();
    const rawNext = typeof updater === 'function' ? updater(prev) : updater;
    let next = normalizeClarion5500SystemSessionExtension(rawNext);
    if (this.isPrimaryTapeWriteProtected()) {
      next = normalizeClarion5500SystemSessionExtension({
        ...next,
        xd5500: {
          ...next.xd5500,
          punchInArmed: false,
          channels: next.xd5500.channels.map((ch) =>
            ch.mode === 'rec' ? { ...ch, mode: 'play' as const } : ch
          ) as Clarion5500SystemSessionExtension['xd5500']['channels'],
        },
        interconnect: {
          ...next.interconnect,
          xaMasterOutToXdRecord: false,
        },
      });
    }
    this.session.machineExtensions = {
      ...(this.session.machineExtensions ?? {}),
      'clarion-5500': next,
    };
    if (Math.abs(next.xd5500.pitchFraction - prev.xd5500.pitchFraction) > 1e-6) {
      this.transport.setPitch(next.xd5500.pitchFraction);
      this.session.transport = this.transport.getSnapshot();
      this.postWorkletMessage({ type: 'pitch', value: next.xd5500.pitchFraction });
    }
    if (
      Math.abs(next.xd5500.phonesLevel - prev.xd5500.phonesLevel) > 1e-6 ||
      Math.abs(next.xa5500.phonesLevel - prev.xa5500.phonesLevel) > 1e-6
    ) {
      const nextPhones = Math.max(next.xd5500.phonesLevel, next.xa5500.phonesLevel);
      this.phonesLevelState = nextPhones;
      this.session.phonesLevel = nextPhones;
      this.kernel?.setPhonesLevel(nextPhones);
      this.postWorkletMessage({ type: 'phonesLevel', value: nextPhones });
    }
    if (this.hardwareConfig.identity.machineId === 'clarion-5500') {
      this.syncSessionMixerFromClarion5500Extension(next, true);
      for (let i = 0; i < 4; i++) {
        const nc = next.xa5500.channels[i];
        const pc = prev.xa5500.channels[i];
        if (!nc || !pc) continue;
        if (Math.abs(nc.monitorLevel - pc.monitorLevel) > 1e-5) {
          this.recordAutomationChangeIfArmed(
            makeChannelAutomationTarget(i + 1, 'monitorLevel'),
            nc.monitorLevel
          );
        }
        if (Boolean(nc.effectAssign) !== Boolean(pc.effectAssign)) {
          this.recordAutomationChangeIfArmed(
            makeChannelAutomationTarget(i + 1, 'xaEffectAssign'),
            nc.effectAssign ? 1 : 0
          );
        }
      }
      if (Boolean(next.xa5500.graphicEqEnabled) !== Boolean(prev.xa5500.graphicEqEnabled)) {
        this.recordAutomationChangeIfArmed(
          'master:graphicEqEnabled',
          next.xa5500.graphicEqEnabled ? 1 : 0
        );
      }
      for (let b = 0; b < 7; b++) {
        const nb = next.xa5500.graphicEqBandsDb[b] ?? 0;
        const pb = prev.xa5500.graphicEqBandsDb[b] ?? 0;
        if (Math.abs(nb - pb) > 1e-4) {
          this.recordAutomationChangeIfArmed(
            `master:graphicEqBand:${b as 0 | 1 | 2 | 3 | 4 | 5 | 6}`,
            nb
          );
        }
      }
      if (next.xa5500.echo.mode !== prev.xa5500.echo.mode) {
        this.recordAutomationChangeIfArmed(
          'master:echoMode',
          next.xa5500.echo.mode === 'echo-2' ? 2 : next.xa5500.echo.mode === 'echo-1' ? 1 : 0
        );
      }
      if (Math.abs(next.xa5500.echo.delayMs - prev.xa5500.echo.delayMs) > 1e-3) {
        this.recordAutomationChangeIfArmed('master:echoDelayMs', next.xa5500.echo.delayMs);
      }
      if (Math.abs(next.xa5500.echo.repeat - prev.xa5500.echo.repeat) > 1e-5) {
        this.recordAutomationChangeIfArmed('master:echoRepeat', next.xa5500.echo.repeat);
      }
      if (Math.abs(next.xa5500.echo.level - prev.xa5500.echo.level) > 1e-5) {
        this.recordAutomationChangeIfArmed('master:echoLevel', next.xa5500.echo.level);
      }
      if (
        Math.abs(next.xd5500.phonesLevel - prev.xd5500.phonesLevel) > 1e-6 ||
        Math.abs(next.xa5500.phonesLevel - prev.xa5500.phonesLevel) > 1e-6
      ) {
        this.recordAutomationChangeIfArmed(
          'master:phonesLevel',
          Math.max(next.xd5500.phonesLevel, next.xa5500.phonesLevel)
        );
      }
      if (!this.isPrimaryTapeWriteProtected()) {
        const trSnap = this.transport.getSnapshot();
        const wasPlayPunch =
          trSnap.state === 'PLAY' &&
          Boolean(prev.xd5500.punchInArmed) &&
          prev.xd5500.channels.some((c) => c.mode === 'rec');
        const isNowPlayPunch =
          trSnap.state === 'PLAY' &&
          Boolean(next.xd5500.punchInArmed) &&
          next.xd5500.channels.some((c) => c.mode === 'rec');
        if (!wasPlayPunch && isNowPlayPunch && this.activeRecordStartMeters === null) {
          this.disarmLoopForRecordingIfActive();
          this.activeRecordStartMeters = this.getAudioClockPositionMeters();
          this.activeRecordTracks = next.xd5500.channels
            .map((c, idx) => (c.mode === 'rec' ? idx : -1))
            .filter((idx): idx is 0 | 1 | 2 | 3 => idx >= 0);
          this.activeRecordGen = 1;
          this.lockActiveTakeCompensation();
        } else if (wasPlayPunch && !isNowPlayPunch && this.activeRecordStartMeters !== null) {
          this.finalizeActiveRecordingRegion(this.getAudioClockPositionMeters());
        }
      }
    }
    this.kernel?.applyClarion5500Extension(next);
    this.postWorkletMessage({ type: 'clarion5500Extension', extension: next });
    if (this.hardwareConfig.identity.machineId === 'clarion-5500') {
      const routingSummary = this.getActiveRoutingSummaryForLatencyCheck();
      const prevMonBreakdown = this.computeClarionExtensionMonitorDelayBreakdown(
        prev,
        routingSummary
      );
      const nextMonBreakdown = this.computeClarionExtensionMonitorDelayBreakdown(
        next,
        routingSummary
      );
      const extAssignedChanged = next.xa5500.channels.some((nc, idx) => {
        const pc = prev.xa5500.channels[idx];
        const nExt =
          nc.inputSource === 'mic-line' ||
          nc.inputSource === 'guitar-hi-z' ||
          nc.inputSource === 'aux';
        const pExt =
          pc?.inputSource === 'mic-line' ||
          pc?.inputSource === 'guitar-hi-z' ||
          pc?.inputSource === 'aux';
        return nExt !== pExt;
      });
      if (
        extAssignedChanged ||
        prevMonBreakdown.activeMonitorPlaybackDelaySamples !==
          nextMonBreakdown.activeMonitorPlaybackDelaySamples ||
        prevMonBreakdown.activeMonitorInputChannelDelaySamples !==
          nextMonBreakdown.activeMonitorInputChannelDelaySamples
      ) {
        this.workletLatencyTelemetryDirty = true;
        this.recomputeAndPushLatencyCompensation();
      }
    }
    this.notifyAllListeners();
    return next;
  }

  public dispatchClarionStereoDeckCommand(
    command: ClarionStereoDeckCommand,
    value?: number
  ): void {
    if (this.hardwareConfig.identity.machineId !== 'clarion-5500') return;
    if (command === 'record' && this.isSecondaryTapeWriteProtected()) {
      this.notifyAllListeners();
      return;
    }
    if (command === 'apc' && typeof value === 'number') {
      this.updateClarion5500Extension((prev) => ({
        ...prev,
        xa5500: {
          ...prev.xa5500,
          stereoDeck: {
            ...prev.xa5500.stereoDeck,
            apcTargetIndex: Math.max(0, Math.min(12, Math.round(value))),
          },
        },
      }));
    }
    if (!this.kernel && this.canCreateAudioContextInEnv() && (command === 'play' || command === 'record')) {
      void this.ensureAudioContext()
        .then(() => {
          this.kernel?.dispatchClarionStereoDeckCommand(command, value);
          this.postWorkletMessage({ type: 'clarionStereoDeckCommand', command, value });
          this.notifyAllListeners();
        })
        .catch(() => {});
      return;
    }
    if (this.canCreateAudioContextInEnv() && (command === 'play' || command === 'record')) {
      void this.ensureAudioContext().catch(() => {});
    }
    this.kernel?.dispatchClarionStereoDeckCommand(command, value);
    this.postWorkletMessage({ type: 'clarionStereoDeckCommand', command, value });
    this.notifyAllListeners();
  }

  public getFostexX15Extension(): FostexX15SystemSessionExtension {
    const existing = this.session.machineExtensions?.['fostex-x15'];
    if (existing) {
      return normalizeFostexX15SystemSessionExtension(existing);
    }
    const base = createDefaultFostexX15SystemSessionExtension();
    const created: FostexX15SystemSessionExtension = {
      ...base,
      phonesLevel: this.phonesLevelState,
      pitchFraction: this.transport.getSnapshot().pitchFraction,
    };
    this.session.machineExtensions = {
      ...(this.session.machineExtensions ?? {}),
      'fostex-x15': created,
    };
    return created;
  }

  private syncSessionMixerFromFostexX15Extension(
    ext: FostexX15SystemSessionExtension,
    pushKernelAndWorklet: boolean
  ): void {
    const chCount = Math.min(2, this.session.mixer.channels.length);
    for (let i = 0; i < chCount; i++) {
      const cur = this.session.mixer.channels[i];
      const xCh = ext.channels[i];
      if (!cur || !xCh) continue;

      const mappedInput: ChannelMixerState['inputSelect'] =
        xCh.inputSelect === 'off'
          ? 'off'
          : xCh.inputSelect === 'mic'
          ? 'mic-line'
          : xCh.inputSelect === 'line'
          ? 'line'
          : 'tape';
      const nextRecArmed = xCh.recAssign !== 'safe';
      const nextBusL =
        i === 0 && (xCh.recAssign === 1 || xCh.recAssign === 3) ? xCh.recAssign : 'off';
      const nextBusR =
        i === 1 && (xCh.recAssign === 2 || xCh.recAssign === 4) ? xCh.recAssign : 'off';
      const nextGroup: ChannelMixerState['busAssignGroup'] =
        xCh.recAssign === 1 || xCh.recAssign === 2
          ? '1-2'
          : xCh.recAssign === 3 || xCh.recAssign === 4
          ? '3-4'
          : 'off';
      const nextPreamp = xCh.preampModelId ?? 'fostex-x15';
      const nextEq = xCh.eqModelId ?? 'fostex-x15';
      const nextLowHz = xCh.eqLowMidFreqHz ?? 100;
      const nextHighHz = xCh.eqMidHighFreqHz ?? 10000;
      const nextEqHighHz = xCh.eqHighFreqHz;
      const nextEqHighDb = xCh.eqHighGainDb;
      const nextDevId =
        xCh.audioInputDeviceId !== undefined
          ? xCh.audioInputDeviceId ?? undefined
          : cur.audioInputDeviceId;
      const nextDevCh = (xCh.audioInputChannel ??
        cur.audioInputChannel) as ChannelMixerState['audioInputChannel'];

      const changed =
        cur.recArmed !== nextRecArmed ||
        cur.inputSelect !== mappedInput ||
        cur.busLAssign !== nextBusL ||
        cur.busRAssign !== nextBusR ||
        cur.busAssignGroup !== nextGroup ||
        cur.preampModelId !== nextPreamp ||
        cur.eqModelId !== nextEq ||
        cur.trimDb !== xCh.trimDb ||
        cur.eqLowMidFreqHz !== nextLowHz ||
        cur.eqLowMidGainDb !== xCh.bassDb ||
        cur.eqMidHighFreqHz !== nextHighHz ||
        cur.eqMidHighGainDb !== xCh.trebleDb ||
        cur.eqHighFreqHz !== nextEqHighHz ||
        cur.eqHighGainDb !== nextEqHighDb ||
        cur.fader !== xCh.fader ||
        cur.audioInputDeviceId !== nextDevId ||
        cur.audioInputChannel !== nextDevCh;

      if (!changed) continue;

      const nextCh: ChannelMixerState = {
        ...cur,
        recArmed: nextRecArmed,
        inputSelect: mappedInput,
        busLAssign: nextBusL,
        busRAssign: nextBusR,
        busAssignGroup: nextGroup,
        pan: i === 0 ? -1 : 1,
        preampModelId: nextPreamp,
        eqModelId: nextEq,
        trimDb: xCh.trimDb,
        eqLowMidFreqHz: nextLowHz,
        eqLowMidGainDb: xCh.bassDb,
        eqMidHighFreqHz: nextHighHz,
        eqMidHighGainDb: xCh.trebleDb,
        eqHighFreqHz: nextEqHighHz,
        eqHighGainDb: nextEqHighDb,
        fader: xCh.fader,
        audioInputDeviceId: nextDevId,
        audioInputChannel: nextDevCh,
      };
      this.session.mixer.channels[i] = nextCh;

      if (pushKernelAndWorklet) {
        this.kernel?.setChannelState(i, nextCh);
        this.postWorkletMessage({ type: 'channel', index: i, params: { ...nextCh } });
        const chNum = i + 1;
        if (Math.abs(nextCh.fader - cur.fader) > 1e-5) {
          this.recordAutomationChangeIfArmed(makeChannelAutomationTarget(chNum, 'fader'), nextCh.fader);
        }
        if (Math.abs(nextCh.trimDb - cur.trimDb) > 1e-4) {
          this.recordAutomationChangeIfArmed(makeChannelAutomationTarget(chNum, 'trimDb'), nextCh.trimDb);
        }
        if (Math.abs(nextCh.eqLowMidGainDb - cur.eqLowMidGainDb) > 1e-4) {
          this.recordAutomationChangeIfArmed(
            makeChannelAutomationTarget(chNum, 'eqLowMidGainDb'),
            nextCh.eqLowMidGainDb
          );
        }
        if (Math.abs(nextCh.eqMidHighGainDb - cur.eqMidHighGainDb) > 1e-4) {
          this.recordAutomationChangeIfArmed(
            makeChannelAutomationTarget(chNum, 'eqMidHighGainDb'),
            nextCh.eqMidHighGainDb
          );
        }
        if (Math.abs(nextCh.eqLowMidFreqHz - cur.eqLowMidFreqHz) > 1e-3) {
          this.recordAutomationChangeIfArmed(
            makeChannelAutomationTarget(chNum, 'eqLowMidFreqHz'),
            nextCh.eqLowMidFreqHz
          );
        }
        if (Math.abs(nextCh.eqMidHighFreqHz - cur.eqMidHighFreqHz) > 1e-3) {
          this.recordAutomationChangeIfArmed(
            makeChannelAutomationTarget(chNum, 'eqMidHighFreqHz'),
            nextCh.eqMidHighFreqHz
          );
        }
        if (
          mappedInput !== cur.inputSelect &&
          isExternalChannelInput(mappedInput) &&
          this.canCreateAudioContextInEnv()
        ) {
          void this.ensureAudioContext().catch(() => {});
        }
      }
    }
  }

  public updateFostexX15Extension(
    updater:
      | FostexX15SystemSessionExtension
      | ((prev: FostexX15SystemSessionExtension) => FostexX15SystemSessionExtension)
  ): FostexX15SystemSessionExtension {
    const prev = this.getFostexX15Extension();
    const rawNext = typeof updater === 'function' ? updater(prev) : updater;
    let next = normalizeFostexX15SystemSessionExtension(rawNext);
    if (this.isPrimaryTapeWriteProtected()) {
      next = normalizeFostexX15SystemSessionExtension({
        ...next,
        channels: [
          { ...next.channels[0], recAssign: 'safe' },
          { ...next.channels[1], recAssign: 'safe' },
        ],
      });
    }
    const isFostexX15Active = this.hardwareConfig.identity.machineId === 'fostex-x15';
    const prevChannelsMeta = isFostexX15Active
      ? this.session.mixer.channels.slice(0, 2).map((cur, idx) => {
          const xCh = next.channels[idx];
          const nextMappedInput: ChannelMixerState['inputSelect'] = !xCh
            ? cur.inputSelect
            : xCh.inputSelect === 'off'
            ? 'off'
            : xCh.inputSelect === 'mic'
            ? 'mic-line'
            : xCh.inputSelect === 'line'
            ? 'line'
            : 'tape';
          const nextDevId =
            xCh && xCh.audioInputDeviceId !== undefined
              ? xCh.audioInputDeviceId ?? undefined
              : cur.audioInputDeviceId;
          const devChanged = cur.audioInputDeviceId !== nextDevId;
          const inputChanged = cur.inputSelect !== nextMappedInput;
          return {
            prevCh: cur,
            prevResolvedStreamDevId:
              devChanged || inputChanged
                ? this.resolveSlotStreamAndRoute(idx).streamEntry?.deviceId
                : undefined,
          };
        })
      : [];

    this.session.machineExtensions = {
      ...(this.session.machineExtensions ?? {}),
      'fostex-x15': next,
    };

    if (Math.abs(next.pitchFraction - prev.pitchFraction) > 1e-6) {
      this.transport.setPitch(next.pitchFraction);
      this.session.transport = this.transport.getSnapshot();
      this.postWorkletMessage({ type: 'pitch', value: next.pitchFraction });
    }
    if (Math.abs(next.phonesLevel - prev.phonesLevel) > 1e-6) {
      this.phonesLevelState = next.phonesLevel;
      this.session.phonesLevel = next.phonesLevel;
      this.kernel?.setPhonesLevel(next.phonesLevel);
      this.postWorkletMessage({ type: 'phonesLevel', value: next.phonesLevel });
      this.recordAutomationChangeIfArmed('master:phonesLevel', next.phonesLevel);
    }

    let fostexLatencyRouteChanged = false;
    if (isFostexX15Active) {
      this.syncSessionMixerFromFostexX15Extension(next, true);
      this.reconcileChannelInputRoutingTransitions(prevChannelsMeta);
      let chInsertLatencies: number[] | null = null;
      for (let i = 0; i < 2; i++) {
        const pCh = prev.channels[i];
        const nCh = next.channels[i];
        if (!pCh || !nCh) continue;
        const pIn = pCh.inputSelect;
        const nIn = nCh.inputSelect;
        const pExt = pIn === 'mic' || pIn === 'line';
        const nExt = nIn === 'mic' || nIn === 'line';
        const pDevId = prevChannelsMeta[i]?.prevCh?.audioInputDeviceId ?? 'default';
        const nDevId = this.session.mixer.channels[i]?.audioInputDeviceId ?? 'default';
        if (pExt !== nExt || (nExt && pDevId !== nDevId)) {
          fostexLatencyRouteChanged = true;
          break;
        }
        if (pIn !== nIn && (pIn === 'remix' || nIn === 'remix')) {
          // Only 'remix' <-> 'off' reaches here (ext transitions handled above)
          if (!this.session.mixer.channels[i]?.mute) {
            if (!chInsertLatencies) {
              chInsertLatencies = this.getChannelInsertLatencyArrayForCheck();
            }
            if ((chInsertLatencies[i] ?? 0) > 0) {
              fostexLatencyRouteChanged = true;
              break;
            }
          }
        }
      }
      for (let t = 0; t < 4; t++) {
        const nm = next.monmix[t];
        const pm = prev.monmix[t];
        if (!nm || !pm) continue;
        if (Math.abs(nm.gain - pm.gain) > 1e-5) {
          this.recordAutomationChangeIfArmed(
            `monmix:${(t + 1) as 1 | 2 | 3 | 4}:gain`,
            nm.gain
          );
        }
        if (Math.abs(nm.pan - pm.pan) > 1e-5) {
          this.recordAutomationChangeIfArmed(
            `monmix:${(t + 1) as 1 | 2 | 3 | 4}:pan`,
            nm.pan
          );
        }
      }
    }

    this.kernel?.applyFostexX15Extension(next);
    this.postWorkletMessage({ type: 'fostexX15Extension', extension: next });
    if (fostexLatencyRouteChanged) {
      this.workletLatencyTelemetryDirty = true;
      this.recomputeAndPushLatencyCompensation();
    }
    this.notifyAllListeners();
    return next;
  }

  private isCutecPlayPunchActive(state: TransportSnapshot['state']): boolean {
    if (this.hardwareConfig.identity.machineId !== 'cutec-mr402' || state !== 'PLAY') {
      return false;
    }
    const ext = this.session.machineExtensions?.['cutec-mr402'];
    return Boolean(
      ext?.powerOn &&
        ext?.cassetteInserted &&
        ext?.remotePunchActive &&
        ext?.channels?.some((c) => c.status === 'record')
    );
  }

  public getCutecMr402Extension(): CutecMr402SystemSessionExtension {
    const existing = this.session.machineExtensions?.['cutec-mr402'];
    if (existing) {
      const normalized = normalizeCutecMr402SystemSessionExtension(existing);
      return {
        ...normalized,
        remotePunchActive: Boolean(existing.remotePunchActive),
      };
    }
    const base = createDefaultCutecMr402SystemSessionExtension();
    const created: CutecMr402SystemSessionExtension = {
      ...base,
      masterFader: this.session.mixer.masterFader,
      phonesLevel: this.phonesLevelState,
      pitchFraction: this.transport.getSnapshot().pitchFraction,
    };
    this.session.machineExtensions = {
      ...(this.session.machineExtensions ?? {}),
      'cutec-mr402': created,
    };
    return created;
  }

  private syncSessionMixerFromCutecMr402Extension(
    ext: CutecMr402SystemSessionExtension,
    pushKernelAndWorklet: boolean
  ): void {
    const chCount = Math.min(4, this.session.mixer.channels.length);
    for (let i = 0; i < chCount; i++) {
      const cur = this.session.mixer.channels[i];
      const cCh = ext.channels[i];
      if (!cur || !cCh) continue;

      const mappedInput: ChannelMixerState['inputSelect'] =
        cCh.inputSource === 'mic' ? 'mic-line' : 'line';
      const nextRecArmed = cCh.status === 'record';
      const nextTrimDb = cCh.inputSource === 'mic' ? 40 : 0;
      const nextPreamp = cCh.preampModelId ?? 'cutec-mr402';
      const nextEq = cCh.eqModelId ?? 'cutec-mr402';
      const nextEqLowFreq = cCh.eqLowMidFreqHz ?? 250;
      const nextEqLowGain = cCh.eqLowMidGainDb ?? 0;
      const nextEqMidHighFreq = cCh.eqMidHighFreqHz ?? 3000;
      const nextEqMidHighGain = cCh.eqMidHighGainDb ?? 0;
      const nextDevId =
        cCh.audioInputDeviceId !== undefined
          ? cCh.audioInputDeviceId ?? undefined
          : cur.audioInputDeviceId;
      const nextDevCh = (cCh.audioInputChannel ??
        cur.audioInputChannel) as ChannelMixerState['audioInputChannel'];

      const changed =
        cur.recArmed !== nextRecArmed ||
        cur.inputSelect !== mappedInput ||
        cur.fader !== cCh.recordLevel ||
        cur.tapeCueGain !== cCh.outputLevel ||
        cur.pan !== cCh.pan ||
        cur.trimDb !== nextTrimDb ||
        cur.preampModelId !== nextPreamp ||
        cur.eqModelId !== nextEq ||
        cur.eqLowMidFreqHz !== nextEqLowFreq ||
        cur.eqLowMidGainDb !== nextEqLowGain ||
        cur.eqMidHighFreqHz !== nextEqMidHighFreq ||
        cur.eqMidHighGainDb !== nextEqMidHighGain ||
        cur.eqHighFreqHz !== cCh.eqHighFreqHz ||
        cur.eqHighGainDb !== cCh.eqHighGainDb ||
        cur.mute !== false ||
        cur.solo !== false ||
        cur.audioInputDeviceId !== nextDevId ||
        cur.audioInputChannel !== nextDevCh;

      if (!changed) continue;

      const nextCh: ChannelMixerState = {
        ...cur,
        recArmed: nextRecArmed,
        inputSelect: mappedInput,
        fader: cCh.recordLevel,
        tapeCueGain: cCh.outputLevel,
        pan: cCh.pan,
        trimDb: nextTrimDb,
        preampModelId: nextPreamp,
        eqModelId: nextEq,
        eqLowMidFreqHz: nextEqLowFreq,
        eqLowMidGainDb: nextEqLowGain,
        eqMidHighFreqHz: nextEqMidHighFreq,
        eqMidHighGainDb: nextEqMidHighGain,
        eqHighFreqHz: cCh.eqHighFreqHz,
        eqHighGainDb: cCh.eqHighGainDb,
        mute: false,
        solo: false,
        audioInputDeviceId: nextDevId,
        audioInputChannel: nextDevCh,
      };
      this.session.mixer.channels[i] = nextCh;

      if (pushKernelAndWorklet) {
        this.kernel?.setChannelState(i, nextCh);
        this.postWorkletMessage({ type: 'channel', index: i, params: { ...nextCh } });
        const chNum = i + 1;
        if (Math.abs(nextCh.fader - cur.fader) > 1e-5) {
          this.recordAutomationChangeIfArmed(makeChannelAutomationTarget(chNum, 'fader'), nextCh.fader);
        }
        if (Math.abs(nextCh.tapeCueGain - cur.tapeCueGain) > 1e-5) {
          this.recordAutomationChangeIfArmed(
            makeChannelAutomationTarget(chNum, 'tapeCueGain'),
            nextCh.tapeCueGain
          );
        }
        if (Math.abs(nextCh.pan - cur.pan) > 1e-5) {
          this.recordAutomationChangeIfArmed(makeChannelAutomationTarget(chNum, 'pan'), nextCh.pan);
        }
      }
    }
    this.session.mixer.masterFader = ext.masterFader;
    this.session.phonesLevel = ext.phonesLevel;
    this.phonesLevelState = ext.phonesLevel;
  }

  public updateCutecMr402Extension(
    updater:
      | CutecMr402SystemSessionExtension
      | ((prev: CutecMr402SystemSessionExtension) => CutecMr402SystemSessionExtension)
  ): CutecMr402SystemSessionExtension {
    const prev = this.getCutecMr402Extension();
    const rawNext = typeof updater === 'function' ? updater(prev) : updater;
    const normalized = normalizeCutecMr402SystemSessionExtension(rawNext);
    const trSnap = this.transport.getSnapshot();
    const canPunch =
      normalized.powerOn &&
      normalized.cassetteInserted &&
      !this.isPrimaryTapeWriteProtected() &&
      normalized.channels.some((c) => c.status === 'record') &&
      trSnap.state === 'PLAY';
    const next: CutecMr402SystemSessionExtension = {
      ...normalized,
      remotePunchActive: Boolean(rawNext.remotePunchActive) && canPunch,
    };

    if (prev.powerOn && !next.powerOn) {
      this.stop();
    }

    this.session.machineExtensions = {
      ...(this.session.machineExtensions ?? {}),
      'cutec-mr402': next,
    };

    if (Math.abs(next.pitchFraction - prev.pitchFraction) > 1e-6) {
      this.transport.setPitch(next.pitchFraction);
      this.session.transport = this.transport.getSnapshot();
      this.postWorkletMessage({ type: 'pitch', value: next.pitchFraction });
    }
    if (Math.abs(next.masterFader - prev.masterFader) > 1e-6) {
      this.session.mixer.masterFader = next.masterFader;
      this.kernel?.setMasterFader(next.masterFader);
      this.postWorkletMessage({ type: 'masterFader', value: next.masterFader });
      this.recordAutomationChangeIfArmed('master:fader', next.masterFader);
    }
    if (Math.abs(next.phonesLevel - prev.phonesLevel) > 1e-6) {
      this.phonesLevelState = next.phonesLevel;
      this.session.phonesLevel = next.phonesLevel;
      this.kernel?.setPhonesLevel(next.phonesLevel);
      this.postWorkletMessage({ type: 'phonesLevel', value: next.phonesLevel });
      this.recordAutomationChangeIfArmed('master:phonesLevel', next.phonesLevel);
    }

    if (this.hardwareConfig.identity.machineId === 'cutec-mr402') {
      this.syncSessionMixerFromCutecMr402Extension(next, true);
      if (!prev.remotePunchActive && next.remotePunchActive && this.activeRecordStartMeters === null) {
        this.disarmLoopForRecordingIfActive();
        this.activeRecordStartMeters = this.getAudioClockPositionMeters();
        this.activeRecordTracks = next.channels
          .map((c, idx) => (c.status === 'record' ? idx : -1))
          .filter((idx): idx is 0 | 1 | 2 | 3 => idx >= 0);
        this.activeRecordGen = 1;
        this.lockActiveTakeCompensation();
      } else if (prev.remotePunchActive && !next.remotePunchActive && this.activeRecordStartMeters !== null) {
        this.finalizeActiveRecordingRegion(this.getAudioClockPositionMeters());
      }
    }

    this.kernel?.applyCutecMr402Extension(next);
    this.postWorkletMessage({ type: 'cutecMr402Extension', extension: next });
    const cutecChChanged = next.channels.some((nc, idx) => {
      const pc = prev.channels[idx];
      return !pc || nc.status !== pc.status || nc.inputSource !== pc.inputSource;
    });
    if (
      next.monitorMode !== prev.monitorMode ||
      (next.phonesLevel > 0.005) !== (prev.phonesLevel > 0.005) ||
      cutecChChanged
    ) {
      this.workletLatencyTelemetryDirty = true;
      this.recomputeAndPushLatencyCompensation();
    }
    this.notifyAllListeners();
    return next;
  }

  public pressCutecRecordKeyOnly(): {
    ok: false;
    interlocked: boolean;
    errorMessage: string;
  } {
    if (this.hardwareConfig.identity.machineId !== 'cutec-mr402') {
      return {
        ok: false,
        interlocked: false,
        errorMessage: 'El enclavamiento PLAY+REC pertenece al CUTEC MR402.',
      };
    }
    this.kernel?.triggerCutecRecordInterlockFlash();
    this.postWorkletMessage({ type: 'cutecRecordInterlockFlash' });
    this.notifyAllListeners();
    return {
      ok: false,
      interlocked: true,
      errorMessage:
        'Enclave mecánico CUTEC MR402: pulsá PLAY + REC simultáneamente para iniciar la grabación (o usá REMOTE durante PLAY).',
    };
  }

  public async pressCutecPlayAndRecord(destructiveEraseConfirmed = false): Promise<{
    ok: boolean;
    requiresDestructiveConfirmation?: boolean;
    warningMessage?: string;
    errorMessage?: string;
  }> {
    if (this.hardwareConfig.identity.machineId !== 'cutec-mr402') {
      return this.startOrPunchInRecord(destructiveEraseConfirmed);
    }
    const ext = this.getCutecMr402Extension();
    const check = resolveCutecMr402StateRouting(ext);
    if (!check.valid) {
      this.kernel?.triggerCutecRecordInterlockFlash();
      this.postWorkletMessage({ type: 'cutecRecordInterlockFlash' });
      this.notifyAllListeners();
      return { ok: false, errorMessage: check.error };
    }
    return this.startOrPunchInRecord(destructiveEraseConfirmed);
  }

  public toggleCutecRemotePunchFootswitch(): {
    ok: boolean;
    active: boolean;
    errorMessage?: string;
  } {
    if (this.hardwareConfig.identity.machineId !== 'cutec-mr402') {
      return { ok: false, active: false, errorMessage: 'Función exclusiva de CUTEC MR402.' };
    }
    const ext = this.getCutecMr402Extension();
    if (!ext.powerOn || !ext.cassetteInserted) {
      return {
        ok: false,
        active: false,
        errorMessage: !ext.powerOn
          ? 'El CUTEC MR402 está apagado (POWER OFF).'
          : 'Insertá un cassette antes de usar el pedal REMOTE.',
      };
    }
    if (this.isPrimaryTapeWriteProtected()) {
      return {
        ok: false,
        active: false,
        errorMessage: this.getPrimaryTapeWriteBlockError(),
      };
    }
    const snap = this.transport.getSnapshot();
    if (snap.state !== 'PLAY') {
      this.kernel?.triggerCutecRecordInterlockFlash();
      this.postWorkletMessage({ type: 'cutecRecordInterlockFlash' });
      this.notifyAllListeners();
      return {
        ok: false,
        active: false,
        errorMessage: 'El pedal REMOTE Punch-In/Out opera únicamente con el transporte en PLAY.',
      };
    }
    if (!ext.channels.some((c) => c.status === 'record')) {
      this.kernel?.triggerCutecRecordInterlockFlash();
      this.postWorkletMessage({ type: 'cutecRecordInterlockFlash' });
      this.notifyAllListeners();
      return {
        ok: false,
        active: false,
        errorMessage: 'Seleccioná al menos un canal en estado RECORD antes de activar REMOTE.',
      };
    }
    const updated = this.updateCutecMr402Extension((prev) => ({
      ...prev,
      remotePunchActive: !prev.remotePunchActive,
    }));
    return { ok: true, active: updated.remotePunchActive };
  }

  public ejectCutecCassette(): CutecMr402SystemSessionExtension {
    this.stop();
    return this.updateCutecMr402Extension((prev) => ({
      ...prev,
      cassetteInserted: !prev.cassetteInserted,
      remotePunchActive: false,
    }));
  }

  public setMasterFader(value: number): void {
    if (this.session.mixer.masterFader === value) return;
    this.session.mixer.masterFader = value;
    let yamahaThresholdCrossed = false;
    if (this.hardwareConfig.identity.machineId === 'yamaha-mt44') {
      const ext = this.getYamahaMt44Extension();
      const rawMm30 = (ext.mm30 as Mm30SessionState | undefined) ?? createDefaultMm30SessionState();
      const prevMm30Master = rawMm30.masterFader ?? 0.75;
      if (Math.abs(prevMm30Master - value) > 1e-6) {
        yamahaThresholdCrossed = (prevMm30Master > 0.001) !== (value > 0.001);
        const next: YamahaMt44SystemSessionExtension = {
          ...ext,
          mm30: { ...rawMm30, masterFader: value } as unknown as Record<string, unknown>,
        };
        this.session.machineExtensions = {
          ...(this.session.machineExtensions ?? {}),
          'yamaha-mt44': next,
        };
        this.kernel?.applyYamahaMt44Extension(next);
        this.postWorkletMessage({ type: 'yamahaMt44Extension', extension: next });
      }
    } else if (this.hardwareConfig.identity.machineId === 'cutec-mr402') {
      const ext = this.getCutecMr402Extension();
      if (Math.abs(ext.masterFader - value) > 1e-6) {
        const normalized = normalizeCutecMr402SystemSessionExtension({
          ...ext,
          masterFader: value,
        });
        const next: CutecMr402SystemSessionExtension = {
          ...normalized,
          remotePunchActive: ext.remotePunchActive,
        };
        this.session.machineExtensions = {
          ...(this.session.machineExtensions ?? {}),
          'cutec-mr402': next,
        };
        this.kernel?.applyCutecMr402Extension(next);
        this.postWorkletMessage({ type: 'cutecMr402Extension', extension: next });
      }
    }
    this.kernel?.setMasterFader(value);
    this.postWorkletMessage({ type: 'masterFader', value });
    if (yamahaThresholdCrossed) {
      this.workletLatencyTelemetryDirty = true;
      this.recomputeAndPushLatencyCompensation();
    }
    this.recordAutomationChangeIfArmed('master:fader', value);
    this.onUpdate?.();
  }

  public setAuxReturnGain(value: number): void {
    if (this.auxReturnGainState === value && this.session.auxReturnGain === value) return;
    this.auxReturnGainState = value;
    this.session.auxReturnGain = value;
    this.kernel?.setAuxReturnGain(value);
    this.postWorkletMessage({ type: 'auxReturn', value });
    this.recordAutomationChangeIfArmed('auxReturn:gain', value);
    this.onUpdate?.();
  }

  public setAuxLoopback(enabled: boolean): void {
    if (this.auxLoopbackState === enabled && this.session.auxLoopback === enabled) return;
    this.auxLoopbackState = enabled;
    this.session.auxLoopback = enabled;
    this.kernel?.aux.setLoopbackEnabled(enabled);
    this.kernel?.aux2.setLoopbackEnabled(enabled);
    this.postWorkletMessage({ type: 'auxLoopback', value: enabled });
    this.onUpdate?.();
  }

  public setPhonesLevel(value: number): void {
    const prevPhones = this.phonesLevelState;
    if (prevPhones === value && this.session.phonesLevel === value) {
      if (this.ctx && this.ctx.state === 'suspended') {
        void this.ctx.resume();
      }
      return;
    }
    this.phonesLevelState = value;
    this.session.phonesLevel = value;
    if (this.hardwareConfig.identity.machineId === 'yamaha-mt44') {
      const ext = this.getYamahaMt44Extension();
      const rawMm30 = (ext.mm30 as Mm30SessionState | undefined) ?? createDefaultMm30SessionState();
      const next: YamahaMt44SystemSessionExtension = {
        ...ext,
        mt44: {
          ...ext.mt44,
          phonesLevel: value,
        },
        mm30: {
          ...rawMm30,
          phonesLevel: value,
        } as unknown as Record<string, unknown>,
      };
      this.session.machineExtensions = {
        ...(this.session.machineExtensions ?? {}),
        'yamaha-mt44': next,
      };
      this.kernel?.applyYamahaMt44Extension(next);
      this.postWorkletMessage({ type: 'yamahaMt44Extension', extension: next });
    } else if (this.hardwareConfig.identity.machineId === 'fostex-x15') {
      const ext = this.getFostexX15Extension();
      if (Math.abs(ext.phonesLevel - value) > 1e-6) {
        const next: FostexX15SystemSessionExtension = {
          ...ext,
          phonesLevel: value,
        };
        this.session.machineExtensions = {
          ...(this.session.machineExtensions ?? {}),
          'fostex-x15': next,
        };
        this.kernel?.applyFostexX15Extension(next);
        this.postWorkletMessage({ type: 'fostexX15Extension', extension: next });
      }
    } else if (this.hardwareConfig.identity.machineId === 'clarion-5500') {
      const ext = this.getClarion5500Extension();
      if (
        Math.abs(ext.xd5500.phonesLevel - value) > 1e-6 ||
        Math.abs(ext.xa5500.phonesLevel - value) > 1e-6
      ) {
        const next: Clarion5500SystemSessionExtension = {
          ...ext,
          xd5500: {
            ...ext.xd5500,
            phonesLevel: value,
          },
          xa5500: {
            ...ext.xa5500,
            phonesLevel: value,
          },
        };
        this.session.machineExtensions = {
          ...(this.session.machineExtensions ?? {}),
          'clarion-5500': next,
        };
        this.kernel?.applyClarion5500Extension(next);
        this.postWorkletMessage({ type: 'clarion5500Extension', extension: next });
        if (
          ext.xa5500.phonesLevel > 0.005 !== next.xa5500.phonesLevel > 0.005 ||
          ext.xd5500.phonesLevel > 0.005 !== next.xd5500.phonesLevel > 0.005
        ) {
          this.recomputeAndPushLatencyCompensation();
        }
      }
    } else if (this.hardwareConfig.identity.machineId === 'cutec-mr402') {
      const ext = this.getCutecMr402Extension();
      if (Math.abs(ext.phonesLevel - value) > 1e-6) {
        const normalized = normalizeCutecMr402SystemSessionExtension({
          ...ext,
          phonesLevel: value,
        });
        const next: CutecMr402SystemSessionExtension = {
          ...normalized,
          remotePunchActive: ext.remotePunchActive,
        };
        this.session.machineExtensions = {
          ...(this.session.machineExtensions ?? {}),
          'cutec-mr402': next,
        };
        this.kernel?.applyCutecMr402Extension(next);
        this.postWorkletMessage({ type: 'cutecMr402Extension', extension: next });
      }
    }
    this.kernel?.setPhonesLevel(value);
    this.postWorkletMessage({ type: 'phonesLevel', value });
    if ((prevPhones > 0.005) !== (value > 0.005)) {
      this.workletLatencyTelemetryDirty = true;
      this.recomputeAndPushLatencyCompensation();
    }
    if (Math.abs(value - prevPhones) > 1e-5) {
      this.recordAutomationChangeIfArmed('master:phonesLevel', value);
    }
    if (this.ctx && this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }
    this.onUpdate?.();
  }

  private reAnchorAudioClockForVelocityChange(snap: TransportSnapshot): void {
    const rolling = snap.state === 'PLAY' || snap.state === 'RECORD';
    if (rolling) {
      this.lastTelemetryPosMeters = this.getAudioClockPositionMeters();
      this.lastTelemetryAudioCtxTimeSec =
        this.ctx && Number.isFinite(this.ctx.currentTime) ? this.ctx.currentTime : null;
    } else {
      this.lastTelemetryPosMeters = snap.positionMeters;
      this.lastTelemetryAudioCtxTimeSec = null;
    }
    this.lastTelemetryVelocityMps = snap.linearVelocityMetersPerSec;
    this.lastTelemetryTransportState = snap.state;
  }

  public setPitch(pitchFraction: number): void {
    const curPosBefore = this.getAudioClockPositionMeters();
    this.transport.setPitch(pitchFraction);
    const nextSnap = this.transport.getSnapshot();
    this.session.transport = nextSnap;
    this.lastTelemetryPosMeters = curPosBefore;
    this.reAnchorAudioClockForVelocityChange(nextSnap);
    if (this.hardwareConfig.identity.machineId === 'yamaha-mt44') {
      const ext = this.getYamahaMt44Extension();
      if (Math.abs(ext.mt44.requestedPitchFraction - this.session.transport.pitchFraction) > 1e-6) {
        const next: YamahaMt44SystemSessionExtension = {
          ...ext,
          mt44: {
            ...ext.mt44,
            requestedPitchFraction: this.session.transport.pitchFraction,
          },
        };
        this.session.machineExtensions = {
          ...(this.session.machineExtensions ?? {}),
          'yamaha-mt44': next,
        };
        this.kernel?.applyYamahaMt44Extension(next);
        this.postWorkletMessage({ type: 'yamahaMt44Extension', extension: next });
      }
    } else if (this.hardwareConfig.identity.machineId === 'clarion-5500') {
      const ext = this.getClarion5500Extension();
      if (Math.abs(ext.xd5500.pitchFraction - this.session.transport.pitchFraction) > 1e-6) {
        const next: Clarion5500SystemSessionExtension = {
          ...ext,
          xd5500: {
            ...ext.xd5500,
            pitchFraction: this.session.transport.pitchFraction,
          },
        };
        this.session.machineExtensions = {
          ...(this.session.machineExtensions ?? {}),
          'clarion-5500': next,
        };
        this.kernel?.applyClarion5500Extension(next);
        this.postWorkletMessage({ type: 'clarion5500Extension', extension: next });
      }
    } else if (this.hardwareConfig.identity.machineId === 'fostex-x15') {
      const ext = this.getFostexX15Extension();
      if (Math.abs(ext.pitchFraction - this.session.transport.pitchFraction) > 1e-6) {
        const next: FostexX15SystemSessionExtension = {
          ...ext,
          pitchFraction: this.session.transport.pitchFraction,
        };
        this.session.machineExtensions = {
          ...(this.session.machineExtensions ?? {}),
          'fostex-x15': next,
        };
        this.kernel?.applyFostexX15Extension(next);
        this.postWorkletMessage({ type: 'fostexX15Extension', extension: next });
      }
    } else if (this.hardwareConfig.identity.machineId === 'cutec-mr402') {
      const ext = this.getCutecMr402Extension();
      if (Math.abs(ext.pitchFraction - this.session.transport.pitchFraction) > 1e-6) {
        const normalized = normalizeCutecMr402SystemSessionExtension({
          ...ext,
          pitchFraction: this.session.transport.pitchFraction,
        });
        const next: CutecMr402SystemSessionExtension = {
          ...normalized,
          remotePunchActive: ext.remotePunchActive,
        };
        this.session.machineExtensions = {
          ...(this.session.machineExtensions ?? {}),
          'cutec-mr402': next,
        };
        this.kernel?.applyCutecMr402Extension(next);
        this.postWorkletMessage({ type: 'cutecMr402Extension', extension: next });
      }
    }
    this.postWorkletMessage({ type: 'pitch', value: pitchFraction });
    this.notifyAllListeners();
  }

  public setPitchEnabled(enabled: boolean): void {
    if (!this.hardwareConfig.controls.hasPitchEnableSwitch) return;
    this.transport.setPitchEnabled(enabled);
    const nextSnap = this.transport.getSnapshot();
    this.session.transport = nextSnap;
    this.reAnchorAudioClockForVelocityChange(nextSnap);
    this.postWorkletMessage({ type: 'pitchEnabled', value: enabled });
    this.notifyAllListeners();
  }

  public setTapeSpeedIps(ips: 1.875 | 3.75): void {
    if (!this.hardwareConfig.controls.hasDualTapeSpeed) return;
    this.transport.setTapeSpeedIps(ips);
    const nextSnap = this.transport.getSnapshot();
    this.session.transport = nextSnap;
    this.reAnchorAudioClockForVelocityChange(nextSnap);
    this.syncCassetteDurationForActiveSpeed();
    this.postWorkletMessage({ type: 'tapeSpeed', value: ips });
    this.pushHeadCouplingToBackends();
    this.notifyAllListeners();
  }

  public setMemoryMeters(meters: number | null): void {
    if (!this.hardwareConfig.controls.hasMemorySearch) return;
    this.transport.setMemoryMeters(meters);
    this.session.transport = this.transport.getSnapshot();
    this.postWorkletMessage({ type: 'memoryMeters', value: this.session.transport.memoryMeters ?? null });
    this.notifyAllListeners();
  }

  public setMemoryAtCurrentPosition(): void {
    if (!this.hardwareConfig.controls.hasMemorySearch) return;
    this.transport.setMemoryAtCurrentPosition();
    this.session.transport = this.transport.getSnapshot();
    this.postWorkletMessage({ type: 'memoryMeters', value: this.session.transport.memoryMeters ?? null });
    this.notifyAllListeners();
  }

  public clearMemory(): void {
    if (!this.hardwareConfig.controls.hasMemorySearch) return;
    this.transport.clearMemory();
    this.session.transport = this.transport.getSnapshot();
    this.postWorkletMessage({ type: 'memoryMeters', value: null });
    this.notifyAllListeners();
  }

  public searchMemory(): void {
    if (!this.hardwareConfig.controls.hasMemorySearch) return;
    const pos = this.getAudioClockPositionMeters();
    this.commitLatchedAutomationPoints(pos);
    if (this.activeRecordStartMeters !== null) {
      this.finalizeActiveRecordingRegion(pos);
    }
    this.transport.pressSearchMemory();
    const nextSnap = this.transport.getSnapshot();
    this.session.transport = nextSnap;
    this.lastTelemetryPosMeters = nextSnap.positionMeters;
    this.lastTelemetryAudioCtxTimeSec = null;
    this.lastTelemetryVelocityMps = nextSnap.linearVelocityMetersPerSec;
    this.lastTelemetryTransportState = nextSnap.state;
    this.postWorkletMessage({ type: 'searchMemory' });
    this.notifyAllListeners();
  }

  public setZeroReturnMode(mode: 'stop' | 'play'): void {
    if (!this.hardwareConfig.controls.hasZeroReturnPlayMode) return;
    this.transport.setZeroReturnMode(mode);
    this.session.transport = this.transport.getSnapshot();
    if (this.hardwareConfig.identity.machineId === 'yamaha-mt44') {
      const ext = this.getYamahaMt44Extension();
      if (ext.mt44.zeroReturnMode !== mode) {
        const next: YamahaMt44SystemSessionExtension = {
          ...ext,
          mt44: {
            ...ext.mt44,
            zeroReturnMode: mode,
          },
        };
        this.session.machineExtensions = {
          ...(this.session.machineExtensions ?? {}),
          'yamaha-mt44': next,
        };
        this.kernel?.applyYamahaMt44Extension(next);
        this.postWorkletMessage({ type: 'yamahaMt44Extension', extension: next });
      }
    }
    this.postWorkletMessage({ type: 'zeroReturnMode', value: mode });
    this.notifyAllListeners();
  }

  public setRehearsalEnabled(enabled: boolean): void {
    if (!this.hardwareConfig.controls.hasRehearsalRepeat) return;
    this.transport.setRehearsalEnabled(enabled);
    this.session.transport = this.transport.getSnapshot();
    this.postWorkletMessage({ type: 'rehearsal', value: enabled });
    this.notifyAllListeners();
  }

  public getAvailableMaterialMeters(): number {
    let maxEnd = 0;
    for (const segs of this.trackSignalActivity) {
      for (const seg of segs) {
        if (seg.endMeters > maxEnd) maxEnd = seg.endMeters;
      }
    }
    for (const tr of this.session.tracks) {
      for (const reg of tr.recordings) {
        if (reg.endPosition > maxEnd) maxEnd = reg.endPosition;
      }
    }
    return Math.min(this.cassette.totalLengthMeters, maxEnd);
  }

  private getNormalizedSessionLoop(): LoopRangeState {
    if (!this.session.loop) {
      this.session.loop = { enabled: false, inMeters: null, outMeters: null };
    }
    return this.session.loop;
  }

  private validateLoopBounds(
    inMeters: number | null,
    outMeters: number | null,
    forActivation: boolean
  ): { ok: boolean; error?: string; inMeters: number | null; outMeters: number | null } {
    const available = this.getAvailableMaterialMeters();
    if (available <= 0) {
      return {
        ok: false,
        error: 'No hay audio grabado disponible para definir o activar LOOP.',
        inMeters,
        outMeters,
      };
    }

    if (forActivation && (inMeters === null || outMeters === null)) {
      return {
        ok: false,
        error: 'Definí puntos IN y OUT válidos dentro del material grabado antes de activar LOOP.',
        inMeters,
        outMeters,
      };
    }

    let cleanIn: number | null = inMeters;
    if (cleanIn !== null) {
      if (!Number.isFinite(cleanIn) || cleanIn < -1e-4 || cleanIn > available + 1e-4) {
        return {
          ok: false,
          error: 'El punto IN debe ubicarse dentro de la duración del material grabado.',
          inMeters,
          outMeters,
        };
      }
      cleanIn = Math.max(0, Math.min(available, cleanIn));
    }

    let cleanOut: number | null = outMeters;
    if (cleanOut !== null) {
      if (!Number.isFinite(cleanOut) || cleanOut < -1e-4 || cleanOut > available + 1e-4) {
        return {
          ok: false,
          error: 'El punto OUT debe ubicarse dentro de la duración del material grabado.',
          inMeters,
          outMeters,
        };
      }
      cleanOut = Math.max(0, Math.min(available, cleanOut));
    }

    if (cleanIn !== null && cleanOut !== null) {
      if (cleanIn >= cleanOut - 1e-4) {
        return {
          ok: false,
          error: 'El punto IN debe ser anterior al punto OUT.',
          inMeters: cleanIn,
          outMeters: cleanOut,
        };
      }
      if (cleanOut - cleanIn < 0.002) {
        return {
          ok: false,
          error: 'El intervalo entre IN y OUT es demasiado corto para el bucle.',
          inMeters: cleanIn,
          outMeters: cleanOut,
        };
      }
    }

    return { ok: true, inMeters: cleanIn, outMeters: cleanOut };
  }

  private disarmLoopForRecordingIfActive(): void {
    const loop = this.getNormalizedSessionLoop();
    if (loop.enabled) {
      loop.enabled = false;
      this.transport.setLoopConfig(false, loop.inMeters, loop.outMeters);
      this.postWorkletMessage({
        type: 'loop',
        enabled: false,
        inMeters: loop.inMeters,
        outMeters: loop.outMeters,
      });
    }
  }

  public setLoopPoints(
    inMeters: number | null,
    outMeters: number | null
  ): { ok: boolean; error?: string } {
    const cur = this.getNormalizedSessionLoop();
    if (inMeters === null && outMeters === null) {
      this.session.loop = { enabled: false, inMeters: null, outMeters: null };
      this.loopError = null;
      this.transport.setLoopConfig(false, null, null);
      this.postWorkletMessage({ type: 'loop', enabled: false, inMeters: null, outMeters: null });
      this.notifyAllListeners();
      return { ok: true };
    }

    const check = this.validateLoopBounds(inMeters, outMeters, cur.enabled);
    if (!check.ok) {
      this.loopError = check.error ?? 'Selección de LOOP inválida.';
      this.notifyAllListeners();
      return { ok: false, error: this.loopError };
    }

    const canStayEnabled =
      cur.enabled &&
      check.inMeters !== null &&
      check.outMeters !== null &&
      check.outMeters > check.inMeters;
    this.session.loop = {
      enabled: canStayEnabled,
      inMeters: check.inMeters,
      outMeters: check.outMeters,
    };
    this.loopError = null;
    this.transport.setLoopConfig(canStayEnabled, check.inMeters, check.outMeters);
    this.postWorkletMessage({
      type: 'loop',
      enabled: canStayEnabled,
      inMeters: check.inMeters,
      outMeters: check.outMeters,
    });
    this.notifyAllListeners();
    return { ok: true };
  }

  public setLoopInMeters(meters: number | null): { ok: boolean; error?: string } {
    const cur = this.getNormalizedSessionLoop();
    return this.setLoopPoints(meters, cur.outMeters);
  }

  public setLoopOutMeters(meters: number | null): { ok: boolean; error?: string } {
    const cur = this.getNormalizedSessionLoop();
    return this.setLoopPoints(cur.inMeters, meters);
  }

  public setLoopInAtCurrentPosition(): { ok: boolean; error?: string } {
    return this.setLoopInMeters(this.transport.getPositionMeters());
  }

  public setLoopOutAtCurrentPosition(): { ok: boolean; error?: string } {
    return this.setLoopOutMeters(this.transport.getPositionMeters());
  }

  public setLoopEnabled(enabled: boolean): { ok: boolean; error?: string } {
    const cur = this.getNormalizedSessionLoop();
    if (!enabled) {
      this.session.loop = { ...cur, enabled: false };
      this.loopError = null;
      this.transport.setLoopConfig(false, cur.inMeters, cur.outMeters);
      this.postWorkletMessage({
        type: 'loop',
        enabled: false,
        inMeters: cur.inMeters,
        outMeters: cur.outMeters,
      });
      this.notifyAllListeners();
      return { ok: true };
    }

    const st = this.transport.getState();
    if (st === 'RECORD' || st === 'RECORD_READY' || st === 'RECORD_PAUSE') {
      this.loopError = 'LOOP es solo de reproducción y no puede activarse durante grabación.';
      this.notifyAllListeners();
      return { ok: false, error: this.loopError };
    }

    const check = this.validateLoopBounds(cur.inMeters, cur.outMeters, true);
    if (!check.ok) {
      this.session.loop = { ...cur, enabled: false };
      this.loopError = check.error ?? 'Selección de LOOP inválida.';
      this.transport.setLoopConfig(false, cur.inMeters, cur.outMeters);
      this.postWorkletMessage({
        type: 'loop',
        enabled: false,
        inMeters: cur.inMeters,
        outMeters: cur.outMeters,
      });
      this.notifyAllListeners();
      return { ok: false, error: this.loopError };
    }

    this.session.loop = {
      enabled: true,
      inMeters: check.inMeters,
      outMeters: check.outMeters,
    };
    this.loopError = null;
    this.transport.setLoopConfig(true, check.inMeters, check.outMeters);
    this.postWorkletMessage({
      type: 'loop',
      enabled: true,
      inMeters: check.inMeters,
      outMeters: check.outMeters,
    });
    this.notifyAllListeners();
    return { ok: true };
  }

  public toggleLoop(): { ok: boolean; error?: string } {
    const cur = this.getNormalizedSessionLoop();
    return this.setLoopEnabled(!cur.enabled);
  }

  public clearLoopError(): void {
    this.loopError = null;
    this.notifyAllListeners();
  }

  public setCassetteFormulation(formulationId: TapeFormulationId): void {
    if (this.isPermanentReferenceProtected()) {
      return;
    }
    const safeForm: TapeFormulationId = isValidTapeFormulationId(formulationId)
      ? formulationId
      : 'tdk-sa';
    this.cassette = {
      ...this.cassette,
      formulationId: safeForm,
    };
    const biasOffset = this.getEffectiveCassetteBiasOffset();
    const calDb = this.cassette.recordedCalibrationTrimDb ?? 0;
    const writeProt = this.isPrimaryTapeWriteProtected();
    const wowPct = computeCassetteAdditionalWowFlutterPercent(this.cassette);
    this.transport.setMediumWowFlutterPercent(wowPct);
    this.kernel?.setCassetteProfile(
      safeForm,
      biasOffset,
      this.cassette.magneticState.coercivityRetention,
      this.cassette.defects,
      calDb,
      writeProt
    );
    this.postWorkletMessage({
      type: 'cassetteProfile',
      formulationId: safeForm,
      biasOffset,
      coercivityRetention: this.cassette.magneticState.coercivityRetention,
      defects: [...this.cassette.defects],
      calibrationTrimDb: calDb,
      writeProtected: writeProt,
      mediumWowFlutterPercent: wowPct,
    });
    this.persistCurrentWorkspaceToCase();
    this.notifyAllListeners();
  }

  public async play(): Promise<void> {
    if (this.hardwareConfig.identity.machineId === 'cutec-mr402') {
      const ext = this.getCutecMr402Extension();
      if (!ext.powerOn || !ext.cassetteInserted) {
        return;
      }
    }
    await this.ensureAudioContext();
    const curState = this.transport.getSnapshot().state;
    if (curState === 'RECORD') {
      // Punch-out seamlessly to playback!
      const exactPunchOutMeters = this.getAudioClockPositionMeters();
      this.finalizeActiveRecordingRegion(exactPunchOutMeters);
      this.transport.punchOutToPlay();
      this.postWorkletMessage({ type: 'punchOutToPlay' });
      this.releaseActiveTakeCompensationIfIdle();
    } else if (curState === 'RECORD_READY' || curState === 'RECORD_PAUSE') {
      const check = this.recordingEngine.validateStartRecording(
        this.session,
        this.availablePhysicalInputs,
        true
      );
      if (check.allowed && check.routing) {
        if (
          curState === 'RECORD_READY' &&
          this.session.recordingMode === 'four-channel' &&
          this.hardwareConfig.recording.requireFourChannelPreErase
        ) {
          this.recordingEngine.executeFourChannelPreErase(this.session, this.cassette, this.tape);
          this.recomputeTrackSignalActivity();
          for (let tr = 0; tr < 4; tr++) {
            this.postWorkletMessage({
              type: 'eraseTrackRange',
              trackIndex: tr,
              startSample: 0,
              endSample: this.tape.totalSamplesPerTrack,
              residualAttenuation: 0,
            });
          }
        }
        this.activeRecordStartMeters = this.getAudioClockPositionMeters();
        this.activeRecordTracks = [...check.routing.armedTrackIndices];
        this.activeRecordGen = 1;
        this.lockActiveTakeCompensation();
      }
      this.transport.pressPlay();
      this.postWorkletMessage({ type: 'play' });
    } else {
      this.transport.pressPlay();
      this.postWorkletMessage({ type: 'play' });
    }
    const nextSnap = this.transport.getSnapshot();
    const wasAlreadyRolling = curState === 'PLAY' || curState === 'RECORD';
    const liveClockMeters = wasAlreadyRolling
      ? this.getAudioClockPositionMeters()
      : nextSnap.positionMeters;
    this.session.transport = wasAlreadyRolling
      ? { ...nextSnap, positionMeters: liveClockMeters }
      : nextSnap;
    this.lastTelemetryPosMeters = liveClockMeters;
    this.lastTelemetryVelocityMps = nextSnap.linearVelocityMetersPerSec;
    this.lastTelemetryTransportState = nextSnap.state;
    this.lastTelemetryAudioCtxTimeSec =
      this.ctx && Number.isFinite(this.ctx.currentTime) ? this.ctx.currentTime : null;
    this.notifyAllListeners();
  }

  public pressRecordReady(destructiveEraseConfirmed = false): {
    ok: boolean;
    requiresDestructiveConfirmation?: boolean;
    warningMessage?: string;
    errorMessage?: string;
  } {
    if (this.isPrimaryTapeWriteProtected()) {
      return {
        ok: false,
        errorMessage: this.getPrimaryTapeWriteBlockError(),
      };
    }
    const check = this.recordingEngine.validateStartRecording(
      this.session,
      this.availablePhysicalInputs,
      destructiveEraseConfirmed
    );
    if (!check.allowed) {
      return {
        ok: false,
        requiresDestructiveConfirmation: check.requiresDestructiveConfirmation,
        warningMessage: check.warningMessage,
        errorMessage: check.errorMessage,
      };
    }
    this.disarmLoopForRecordingIfActive();
    this.transport.pressRecordReady();
    this.session.transport = this.transport.getSnapshot();
    this.postWorkletMessage({ type: 'recordReady' });
    this.notifyAllListeners();
    return { ok: true };
  }

  public async startOrPunchInRecord(destructiveEraseConfirmed = false): Promise<{
    ok: boolean;
    requiresDestructiveConfirmation?: boolean;
    warningMessage?: string;
    errorMessage?: string;
  }> {
    if (this.hardwareConfig.identity.machineId === 'cutec-mr402') {
      const ext = this.getCutecMr402Extension();
      const checkCutec = resolveCutecMr402StateRouting(ext);
      if (!checkCutec.valid) {
        this.kernel?.triggerCutecRecordInterlockFlash();
        this.postWorkletMessage({ type: 'cutecRecordInterlockFlash' });
        this.notifyAllListeners();
        return {
          ok: false,
          errorMessage: checkCutec.error,
        };
      }
    }
    if (this.isPrimaryTapeWriteProtected()) {
      return {
        ok: false,
        errorMessage: this.getPrimaryTapeWriteBlockError(),
      };
    }
    try {
      await this.ensureAudioContext();
    } catch (err) {
      const msg =
        this.audioEngineError ??
        (err instanceof Error ? err.message : 'No se pudo inicializar el motor de audio.');
      return {
        ok: false,
        errorMessage: msg,
      };
    }

    if (this.externalSourceMode === 'microphone') {
      const md = this.getMediaDevicesApi();
      const neededDevices = new Set<string>();
      let anyExternalArmed = false;
      for (const ch of this.session.mixer.channels) {
        if (isExternalChannelInput(ch.inputSelect) && ch.recArmed !== false) {
          anyExternalArmed = true;
          const devId = ch.audioInputDeviceId ?? 'default';
          if (devId !== 'test-synth' && !this.deviceStreams.has(devId)) {
            neededDevices.add(devId);
          }
        }
      }
      if (neededDevices.size > 0 && md?.getUserMedia) {
        let lastConnectErr: string | undefined;
        for (const devId of neededDevices) {
          const res = await this.connectAudioInputDevice(devId);
          if (!res.ok && res.error) {
            lastConnectErr = res.error;
            if (!this.micStream && this.deviceStreams.size === 0) break;
          }
        }
        if (lastConnectErr && !this.micStream && this.deviceStreams.size === 0) {
          return {
            ok: false,
            errorMessage: lastConnectErr,
          };
        }
      } else if (
        !(this.hardwareConfig.identity.machineId === 'fostex-x15' && !anyExternalArmed) &&
        !this.micStream &&
        this.deviceStreams.size === 0 &&
        md?.getUserMedia
      ) {
        const res = await this.connectMicrophone();
        if (!res.ok && res.error) {
          return {
            ok: false,
            errorMessage: res.error,
          };
        }
      }
    }

    const check = this.recordingEngine.validateStartRecording(
      this.session,
      this.availablePhysicalInputs,
      destructiveEraseConfirmed
    );

    if (!check.allowed || !check.routing) {
      return {
        ok: false,
        requiresDestructiveConfirmation: check.requiresDestructiveConfirmation,
        warningMessage: check.warningMessage,
        errorMessage: check.errorMessage,
      };
    }

    if (
      this.session.recordingMode === 'four-channel' &&
      this.hardwareConfig.recording.requireFourChannelPreErase
    ) {
      this.recordingEngine.executeFourChannelPreErase(this.session, this.cassette, this.tape);
      this.recomputeTrackSignalActivity();
      for (let tr = 0; tr < 4; tr++) {
        this.postWorkletMessage({
          type: 'eraseTrackRange',
          trackIndex: tr,
          startSample: 0,
          endSample: this.tape.totalSamplesPerTrack,
          residualAttenuation: 0,
        });
      }
    }

    this.disarmLoopForRecordingIfActive();
    const prevTransportState = this.transport.getState();
    const wasRolling = prevTransportState === 'PLAY' || prevTransportState === 'RECORD';
    const clockStartMeters = this.getAudioClockPositionMeters();
    this.activeRecordStartMeters = clockStartMeters;
    this.activeRecordTracks = [...check.routing.armedTrackIndices];
    if (this.hardwareConfig.controls.hasTrackRecStateMachine) {
      const states: [TrackRecordState, TrackRecordState, TrackRecordState, TrackRecordState] = [
        ...(this.session.trackRecStates ?? ['safe', 'safe', 'safe', 'safe']),
      ] as [TrackRecordState, TrackRecordState, TrackRecordState, TrackRecordState];
      for (const idx of this.activeRecordTracks) {
        states[idx] = 'record';
      }
      this.session.trackRecStates = states;
      this.kernel?.setFostexTrackRecStates(states);
      this.postWorkletMessage({ type: 'fostexTrackRecStates', states: [...states] });
    }
    this.activeRecordGen = 1;
    this.lockActiveTakeCompensation();
    this.transport.pressRecord();
    const recSnap = this.transport.getSnapshot();
    const effectiveRecMeters = wasRolling ? clockStartMeters : recSnap.positionMeters;
    this.session.transport = wasRolling
      ? { ...recSnap, positionMeters: effectiveRecMeters }
      : recSnap;
    this.lastTelemetryPosMeters = effectiveRecMeters;
    this.lastTelemetryVelocityMps = recSnap.linearVelocityMetersPerSec;
    this.lastTelemetryTransportState = recSnap.state;
    this.lastTelemetryAudioCtxTimeSec =
      this.ctx && Number.isFinite(this.ctx.currentTime) ? this.ctx.currentTime : null;
    this.postWorkletMessage({ type: 'record' });
    this.notifyAllListeners();
    return { ok: true };
  }

  public togglePunchInOut(destructiveEraseConfirmed = false): Promise<{
    ok: boolean;
    requiresDestructiveConfirmation?: boolean;
    warningMessage?: string;
    errorMessage?: string;
  }> {
    const snap = this.transport.getSnapshot();
    const anyFostexPlayRecord = Boolean(
      this.hardwareConfig.controls.hasTrackRecStateMachine &&
        snap.state === 'PLAY' &&
        this.session.trackRecStates?.some((s) => s === 'record')
    );
    const anyClarionPlayPunch = this.isClarionPlayPunchActive(snap.state);
    const anyCutecPlayPunch = this.isCutecPlayPunchActive(snap.state);
    const anyYamahaPlayPunch =
      this.hardwareConfig.identity.machineId === 'yamaha-mt44' &&
      (snap.state === 'RECORD' || this.activeYamahaLiveTrackStartMeters.some((m) => m !== null));
    if (
      snap.state === 'RECORD' ||
      anyFostexPlayRecord ||
      anyClarionPlayPunch ||
      anyCutecPlayPunch ||
      anyYamahaPlayPunch
    ) {
      this.finalizeActiveRecordingRegion(this.getAudioClockPositionMeters());
      if (snap.state === 'RECORD') {
        this.transport.punchOutToPlay();
        const nextSnap = this.transport.getSnapshot();
        this.session.transport = nextSnap;
        this.reAnchorAudioClockForVelocityChange(nextSnap);
        this.postWorkletMessage({ type: 'punchOutToPlay' });
      }
      this.releaseActiveTakeCompensationIfIdle();
      this.notifyAllListeners();
      return Promise.resolve({ ok: true });
    }
    return this.startOrPunchInRecord(destructiveEraseConfirmed);
  }

  private finalizeActiveRecordingRegion(endMeters: number): void {
    const isYamaha = this.hardwareConfig.identity.machineId === 'yamaha-mt44';
    const isClarion = this.hardwareConfig.identity.machineId === 'clarion-5500';
    const isFostexX15 = this.hardwareConfig.identity.machineId === 'fostex-x15';
    const isCutec = this.hardwareConfig.identity.machineId === 'cutec-mr402';
    const clarionDolbyMode: Mt44DolbyMode | undefined = isClarion
      ? this.getClarion5500Extension().xd5500.dolbyBEnabled
        ? 'dolby-b'
        : 'off'
      : undefined;
    const x15DolbyMode: Mt44DolbyMode | undefined = isFostexX15
      ? this.getFostexX15Extension().dolbyBEnabled
        ? 'dolby-b'
        : 'off'
      : undefined;
    if (this.activeRecordStartMeters !== null && this.activeRecordTracks.length > 0) {
      const start = this.activeRecordStartMeters;
      if (endMeters > start + 0.002) {
        for (const idx of this.activeRecordTracks) {
          this.recordingEngine.commitRecordedRegion({
            session: this.session,
            cassette: this.cassette,
            trackIndex: idx,
            startMeters: start,
            endMeters,
            generation: this.activeRecordGen,
            recordingLevel: 0,
            dbxEnabled:
              this.hardwareConfig.noiseReduction.system === 'dbx-type-ii' &&
              this.session.mixer.dbxGlobalEnabled,
            nrMode: isYamaha
              ? this.getYamahaTrackDolbyMode(idx)
              : isCutec
              ? 'off'
              : clarionDolbyMode ?? x15DolbyMode,
            operationType:
              !isYamaha && this.session.recordingMode === 'four-channel' ? 'four-ch-rec' : 'punch-in',
          });
        }
      }
      this.activeRecordStartMeters = null;
      this.activeRecordTracks = [];
    }
    if (isYamaha) {
      for (let t = 0; t < 4; t++) {
        const liveStart = this.activeYamahaLiveTrackStartMeters[t];
        if (liveStart !== null) {
          this.activeYamahaLiveTrackStartMeters[t] = null;
          if (endMeters > liveStart + 0.002) {
            this.recordingEngine.commitRecordedRegion({
              session: this.session,
              cassette: this.cassette,
              trackIndex: t as 0 | 1 | 2 | 3,
              startMeters: liveStart,
              endMeters,
              generation: 1,
              recordingLevel: 0,
              dbxEnabled: false,
              nrMode: this.getYamahaTrackDolbyMode(t),
              operationType: 'punch-in',
            });
          }
        }
      }
      this.syncYamahaRecordedRegionsFromSession();
    }
    if (this.hardwareConfig.identity.machineId === 'clarion-5500') {
      const clarionExt = this.session.machineExtensions?.['clarion-5500'];
      if (clarionExt?.xd5500?.punchInArmed) {
        const cleared: Clarion5500SystemSessionExtension = {
          ...clarionExt,
          xd5500: {
            ...clarionExt.xd5500,
            punchInArmed: false,
          },
        };
        this.session.machineExtensions = {
          ...(this.session.machineExtensions ?? {}),
          'clarion-5500': cleared,
        };
        this.kernel?.applyClarion5500Extension(cleared);
        this.postWorkletMessage({ type: 'clarion5500Extension', extension: cleared });
      }
    }
    if (isCutec) {
      const cutecExt = this.session.machineExtensions?.['cutec-mr402'];
      if (cutecExt?.remotePunchActive) {
        const normalized = normalizeCutecMr402SystemSessionExtension({
          ...cutecExt,
          remotePunchActive: false,
        });
        this.session.machineExtensions = {
          ...(this.session.machineExtensions ?? {}),
          'cutec-mr402': normalized,
        };
        this.kernel?.applyCutecMr402Extension(normalized);
        this.postWorkletMessage({ type: 'cutecMr402Extension', extension: normalized });
      }
    }
    if (this.hardwareConfig.controls.hasTrackRecStateMachine && this.session.trackRecStates) {
      let changed = false;
      const states: [TrackRecordState, TrackRecordState, TrackRecordState, TrackRecordState] = [
        ...this.session.trackRecStates,
      ] as [TrackRecordState, TrackRecordState, TrackRecordState, TrackRecordState];
      for (let t = 0; t < 4; t++) {
        const liveStart = this.activeFostexLiveTrackStartMeters[t];
        if (liveStart !== null) {
          this.activeFostexLiveTrackStartMeters[t] = null;
          if (endMeters > liveStart + 0.002) {
            this.recordingEngine.commitRecordedRegion({
              session: this.session,
              cassette: this.cassette,
              trackIndex: t as 0 | 1 | 2 | 3,
              startMeters: liveStart,
              endMeters,
              generation: 1,
              recordingLevel: 0,
              dbxEnabled: false,
              operationType: 'punch-in',
            });
          }
        }
        if (states[t] === 'record') {
          states[t] = 'record-ready';
          changed = true;
        }
      }
      if (changed) {
        this.session.trackRecStates = states;
        this.kernel?.setFostexTrackRecStates(states);
        this.postWorkletMessage({ type: 'fostexTrackRecStates', states: [...states] });
      }
    }
    this.recomputeTrackSignalActivity();
    this.releaseActiveTakeCompensationIfIdle();
    if (this.pendingPerformanceProfileState !== null && !this.isActivelyRecordingNow()) {
      const deferredProfile = this.pendingPerformanceProfileState;
      this.pendingPerformanceProfileState = null;
      this.setPerformanceProfile(deferredProfile);
    }
  }

  private lockActiveTakeCompensation(): void {
    if (this.activeTakeLockedRecordCompSamples === null) {
      this.activeTakeLockedRecordCompSamples =
        this.lastComputedLatencyPlan?.recordCompensationSamples ??
        this.estimateLatencyPlan().recordCompensationSamples;
    }
  }

  private releaseActiveTakeCompensationIfIdle(): void {
    if (!this.isActivelyRecordingNow()) {
      this.activeTakeLockedRecordCompSamples = null;
      if (this.deferredMidTakeLatencyRecalc) {
        this.deferredMidTakeLatencyRecalc = false;
        this.recomputeAndPushLatencyCompensation(true);
      }
    }
  }

  public stop(): void {
    const pos = this.getAudioClockPositionMeters();
    this.commitLatchedAutomationPoints(pos);
    const curAuto = this.getAutomationState();
    if (
      (curAuto.touchReleaseGlides && Object.keys(curAuto.touchReleaseGlides).length > 0) ||
      (curAuto.touchedTargets && Object.keys(curAuto.touchedTargets).length > 0) ||
      (curAuto.latchedTargets && Object.keys(curAuto.latchedTargets).length > 0)
    ) {
      this.session.automation = {
        ...curAuto,
        touchedTargets: {},
        latchedTargets: {},
        touchReleaseGlides: {},
      };
      this.pushAutomationToBackends();
    }
    if (
      this.activeRecordStartMeters !== null ||
      this.activeFostexLiveTrackStartMeters.some((m) => m !== null) ||
      this.activeYamahaLiveTrackStartMeters.some((m) => m !== null)
    ) {
      this.finalizeActiveRecordingRegion(pos);
    }
    this.transport.pressStop();
    const nextSnap = this.transport.getSnapshot();
    this.session.transport = nextSnap;
    this.lastTelemetryPosMeters = nextSnap.positionMeters;
    this.lastTelemetryVelocityMps = 0;
    this.lastTelemetryAudioCtxTimeSec = null;
    this.lastTelemetryTransportState = nextSnap.state;
    this.postWorkletMessage({ type: 'stop' });
    this.releaseActiveTakeCompensationIfIdle();
    if (this.pendingPerformanceProfileState !== null && !this.isActivelyRecordingNow()) {
      const deferredProfile = this.pendingPerformanceProfileState;
      this.pendingPerformanceProfileState = null;
      this.setPerformanceProfile(deferredProfile);
      return;
    }
    this.notifyAllListeners();
  }

  public pause(): void {
    const pos = this.getAudioClockPositionMeters();
    this.commitLatchedAutomationPoints(pos);
    const trState = this.transport.getSnapshot().state;
    if (this.hardwareConfig.identity.machineId === 'cutec-mr402') {
      const ext = this.getCutecMr402Extension();
      if (!ext.powerOn || !ext.cassetteInserted || trState === 'FAST_FORWARD' || trState === 'REWIND') {
        return;
      }
    }
    if (
      (this.activeRecordStartMeters !== null && trState === 'RECORD') ||
      (this.activeFostexLiveTrackStartMeters.some((m) => m !== null) && trState === 'PLAY') ||
      (this.activeYamahaLiveTrackStartMeters.some((m) => m !== null) && trState === 'RECORD')
    ) {
      this.finalizeActiveRecordingRegion(pos);
    }
    this.transport.pressPause();
    const nextSnap = this.transport.getSnapshot();
    this.session.transport = nextSnap;
    this.lastTelemetryPosMeters = nextSnap.positionMeters;
    this.lastTelemetryVelocityMps = 0;
    this.lastTelemetryAudioCtxTimeSec = null;
    this.lastTelemetryTransportState = nextSnap.state;
    this.postWorkletMessage({ type: 'pause' });
    this.releaseActiveTakeCompensationIfIdle();
    this.notifyAllListeners();
  }

  public rewind(): void {
    if (this.hardwareConfig.identity.machineId === 'cutec-mr402') {
      const ext = this.getCutecMr402Extension();
      if (!ext.powerOn || !ext.cassetteInserted) return;
    }
    const pos = this.getAudioClockPositionMeters();
    this.commitLatchedAutomationPoints(pos);
    if (
      this.activeRecordStartMeters !== null ||
      this.activeFostexLiveTrackStartMeters.some((m) => m !== null) ||
      this.activeYamahaLiveTrackStartMeters.some((m) => m !== null)
    ) {
      this.finalizeActiveRecordingRegion(pos);
    }
    this.transport.pressRewind();
    const nextSnap = this.transport.getSnapshot();
    this.session.transport = nextSnap;
    this.lastTelemetryPosMeters = nextSnap.positionMeters;
    this.lastTelemetryVelocityMps = nextSnap.linearVelocityMetersPerSec;
    this.lastTelemetryAudioCtxTimeSec = null;
    this.lastTelemetryTransportState = nextSnap.state;
    this.postWorkletMessage({ type: 'rewind' });
    this.releaseActiveTakeCompensationIfIdle();
    this.notifyAllListeners();
  }

  public fastForward(): void {
    if (this.hardwareConfig.identity.machineId === 'cutec-mr402') {
      const ext = this.getCutecMr402Extension();
      if (!ext.powerOn || !ext.cassetteInserted) return;
    }
    const pos = this.getAudioClockPositionMeters();
    this.commitLatchedAutomationPoints(pos);
    if (
      this.activeRecordStartMeters !== null ||
      this.activeFostexLiveTrackStartMeters.some((m) => m !== null) ||
      this.activeYamahaLiveTrackStartMeters.some((m) => m !== null)
    ) {
      this.finalizeActiveRecordingRegion(pos);
    }
    this.transport.pressFastForward();
    const nextSnap = this.transport.getSnapshot();
    this.session.transport = nextSnap;
    this.lastTelemetryPosMeters = nextSnap.positionMeters;
    this.lastTelemetryVelocityMps = nextSnap.linearVelocityMetersPerSec;
    this.lastTelemetryAudioCtxTimeSec = null;
    this.lastTelemetryTransportState = nextSnap.state;
    this.postWorkletMessage({ type: 'fastForward' });
    this.releaseActiveTakeCompensationIfIdle();
    this.notifyAllListeners();
  }

  public zeroReturn(): void {
    if (!this.hardwareConfig.controls.hasZeroReturn) {
      return;
    }
    const pos = this.getAudioClockPositionMeters();
    this.commitLatchedAutomationPoints(pos);
    if (
      this.activeRecordStartMeters !== null ||
      this.activeFostexLiveTrackStartMeters.some((m) => m !== null) ||
      this.activeYamahaLiveTrackStartMeters.some((m) => m !== null)
    ) {
      this.finalizeActiveRecordingRegion(pos);
    }
    this.transport.pressZeroReturn();
    const nextSnap = this.transport.getSnapshot();
    this.session.transport = nextSnap;
    this.lastTelemetryPosMeters = nextSnap.positionMeters;
    this.lastTelemetryVelocityMps = nextSnap.linearVelocityMetersPerSec;
    this.lastTelemetryAudioCtxTimeSec = null;
    this.lastTelemetryTransportState = nextSnap.state;
    this.postWorkletMessage({ type: 'zeroReturn' });
    this.releaseActiveTakeCompensationIfIdle();
    this.notifyAllListeners();
  }

  public resetZeroCounter(): void {
    this.transport.resetZeroCounter();
    this.session.transport = this.transport.getSnapshot();
    this.postWorkletMessage({ type: 'resetZeroCounter' });
    this.notifyAllListeners();
  }

  public seekToMeters(targetMeters: number): void {
    const curPos = this.getAudioClockPositionMeters();
    if (this.activeLatchedSegments.size > 0 && targetMeters < curPos - 0.01) {
      this.commitLatchedAutomationPoints(curPos);
    }
    const curSnap = this.transport.getSnapshot();
    const hasFostexLive = this.activeFostexLiveTrackStartMeters.some((m) => m !== null);
    const hasYamahaLive = this.activeYamahaLiveTrackStartMeters.some((m) => m !== null);
    if (curSnap.state === 'RECORD' || (curSnap.state === 'PLAY' && hasFostexLive)) {
      if (this.activeRecordStartMeters !== null || hasFostexLive || hasYamahaLive) {
        this.finalizeActiveRecordingRegion(curPos);
      }
      if (curSnap.state === 'RECORD') {
        this.transport.punchOutToPlay();
        this.postWorkletMessage({ type: 'punchOutToPlay' });
      }
      this.releaseActiveTakeCompensationIfIdle();
    }
    this.transport.seekToMeters(targetMeters);
    const nextSnap = this.transport.getSnapshot();
    this.session.transport = nextSnap;
    this.cassette.currentPositionMeters = nextSnap.positionMeters;
    this.lastTelemetryPosMeters = nextSnap.positionMeters;
    this.lastTelemetryVelocityMps = nextSnap.linearVelocityMetersPerSec;
    this.lastTelemetryAudioCtxTimeSec =
      (nextSnap.state === 'PLAY' || nextSnap.state === 'RECORD') &&
      this.ctx &&
      Number.isFinite(this.ctx.currentTime)
        ? this.ctx.currentTime
        : null;
    this.lastTelemetryTransportState = nextSnap.state;
    this.postWorkletMessage({ type: 'restoreTransport', snapshot: nextSnap });
    this.notifyAllListeners();
  }

  /**
   * Executes authentic magnetic bounce (Spec 14.1–14.2) through the complete
   * Playback -> DBX Decoder -> Mixer -> DBX Encoder -> Record Amp/Tape chain.
   */
  public bounceTracks(
    sourceTrackIndices: number[],
    targetTrackIndex: 0 | 1 | 2 | 3
  ): { ok: boolean; error?: string } {
    if (this.isPrimaryTapeWriteProtected()) {
      return {
        ok: false,
        error: this.getPrimaryTapeWriteBlockError(),
      };
    }
    this.stop();
    const maxEndMeters = this.session.tracks.reduce(
      (acc, tr) => Math.max(acc, ...tr.recordings.map((r) => r.endPosition), 0),
      0
    );
    const activeSpeed = this.getActiveNominalSpeedMetersPerSec();
    const durationSec = Math.max(
      4,
      metersToNominalSeconds(maxEndMeters, activeSpeed)
    );

    const isYamaha = this.hardwareConfig.identity.machineId === 'yamaha-mt44';
    const isClarion = this.hardwareConfig.identity.machineId === 'clarion-5500';
    const isFostexX15 = this.hardwareConfig.identity.machineId === 'fostex-x15';
    const isCutec = this.hardwareConfig.identity.machineId === 'cutec-mr402';
    const res = this.recordingEngine.executeMagneticBounce({
      session: this.session,
      cassette: this.cassette,
      tape: this.tape,
      sourceTrackIndices,
      targetTrackIndex,
      durationSeconds: durationSec,
      processBounceAudio: (durationSamples, plan) => {
        // Use isolated offline Transport + Kernel starting at 0 in PLAY mode over source tracks
        const bounceTransport = new TransportEngine(
          this.cassette.totalLengthMeters,
          this.hardwareConfig.transport,
          this.hardwareConfig.cassette.defaultFormatSpec,
          extractTransportControls(this.hardwareConfig.controls)
        );
        if (this.hardwareConfig.controls.hasDualTapeSpeed) {
          bounceTransport.setTapeSpeedIps(this.transport.getTapeSpeedIps());
        }
        const bounceKernel = new Tascam244DspKernel(
          this.session.sampleRate,
          this.tape,
          bounceTransport,
          this.hardwareConfig,
          this.secondaryTape
        );
        let targetRecLevelGain = 1.0;
        let rendered: { left: Float32Array; right: Float32Array };
        try {
          bounceKernel.setDbxEnabled(this.session.mixer.dbxGlobalEnabled);
          bounceKernel.setDbxTrackSwitches(
            this.session.mixer.dbxTracks12Enabled ?? true,
            this.session.mixer.dbxTracks34Enabled ?? true,
            Boolean(this.session.mixer.dbxTrack4SyncBypass)
          );
          bounceKernel.setDolbyCServiceBypass(Boolean(this.session.mixer.dolbyCServiceBypass));
          bounceKernel.setMasterFader(this.session.mixer.masterFader, true);
          bounceKernel.setUniversalRoutingConfig(this.ensureUniversalRouting(), true);
          bounceKernel.setAutomationState(this.getAutomationState());
        if (isYamaha) {
          const baseExt = normalizeYamahaMt44SystemSessionExtension(this.getYamahaMt44Extension());
          const rawMm30 =
            (baseExt.mm30 as Mm30SessionState | undefined) ?? createDefaultMm30SessionState();
          const rawPb44 =
            (baseExt.pb44 as Pb44SessionState | undefined) ?? createDefaultPb44SessionState();
          targetRecLevelGain = computeMt44RecLevelGain(
            baseExt.mt44.tracks[targetTrackIndex]?.recLevel ?? 0.75
          );
          const bounceMm30: Mm30SessionState = {
            ...rawMm30,
            // En MM30+PB44, LINE OUT L/R (pre-GEQ y pre-MasterFader) alimenta PB44 BUS L/R -> MT44
            masterFader: 0.75,
            graphicEqEnabled: false,
            channels: rawMm30.channels.map((ch, idx) => ({
              ...ch,
              inputSource: sourceTrackIndices.includes(idx) ? 'tape' : 'off',
            })) as Mm30SessionState['channels'],
          };
          const nextSelectors = [...rawPb44.mixerOutSelectors] as Pb44SessionState['mixerOutSelectors'];
          nextSelectors[targetTrackIndex] = plan.busUsed;
          const bounceExt: YamahaMt44SystemSessionExtension = {
            schemaVersion: 1,
            mt44: {
              ...baseExt.mt44,
              recMuteActive: false,
              tracks: baseExt.mt44.tracks.map((tr) => ({
                ...tr,
                mode: 'play',
              })) as YamahaMt44SystemSessionExtension['mt44']['tracks'],
            },
            mm30: bounceMm30 as unknown as Record<string, unknown>,
            pb44: {
              ...rawPb44,
              mixerOutSelectors: nextSelectors,
            } as unknown as Record<string, unknown>,
          };
          bounceKernel.applyYamahaMt44Extension(bounceExt);
        } else if (isClarion) {
          const baseClarion = normalizeClarion5500SystemSessionExtension(
            this.getClarion5500Extension()
          );
          const targetSlider =
            baseClarion.xd5500.channels[targetTrackIndex]?.inputOutputLevel ?? 0.75;
          targetRecLevelGain =
            targetSlider <= 0.002 ? 0 : Math.pow(targetSlider / 0.75, 1.65);
          const bounceClarion: Clarion5500SystemSessionExtension = {
            ...baseClarion,
            xd5500: {
              ...baseClarion.xd5500,
              punchInArmed: false,
              channels: baseClarion.xd5500.channels.map((ch) => ({
                ...ch,
                mode: 'play',
              })) as Clarion5500SystemSessionExtension['xd5500']['channels'],
            },
            xa5500: {
              ...baseClarion.xa5500,
              rhythm: {
                ...baseClarion.xa5500.rhythm,
                running: false,
              },
              channels: baseClarion.xa5500.channels.map((ch, idx) => ({
                ...ch,
                inputSource: sourceTrackIndices.includes(idx) ? 'xd-tape' : 'off',
              })) as Clarion5500SystemSessionExtension['xa5500']['channels'],
            },
            interconnect: {
              ...baseClarion.interconnect,
              xdTracksToXaChannels: true,
              xaMasterOutToXdRecord: false,
            },
          };
          bounceKernel.applyClarion5500Extension(bounceClarion);
        } else if (isFostexX15) {
          const baseX15 = normalizeFostexX15SystemSessionExtension(
            this.getFostexX15Extension()
          );
          const targetIsA = plan.busUsed === 'bus-l';
          const targetChIdx = targetIsA ? 0 : 1;
          const curFaderA = baseX15.channels[0].fader;
          const curFaderB = baseX15.channels[1].fader;
          const bounceX15: FostexX15SystemSessionExtension = {
            ...baseX15,
            channels: [
              {
                ...baseX15.channels[0],
                inputSelect: 'remix',
                recAssign: 'safe',
                fader: targetChIdx === 0 ? (curFaderA > 0.05 ? curFaderA : 0.7) : 0,
              },
              {
                ...baseX15.channels[1],
                inputSelect: 'remix',
                recAssign: 'safe',
                fader: targetChIdx === 1 ? (curFaderB > 0.05 ? curFaderB : 0.7) : 0,
              },
            ],
            monmix: baseX15.monmix.map((m, idx) => {
              if (idx === targetTrackIndex || !sourceTrackIndices.includes(idx)) {
                return { ...m, gain: 0 };
              }
              return {
                ...m,
                gain: m.gain > 0.05 ? m.gain : 0.7,
                pan: targetIsA ? -1 : 1,
              };
            }) as FostexX15SystemSessionExtension['monmix'],
          };
          bounceKernel.applyFostexX15Extension(bounceX15);
        } else if (isCutec) {
          const baseCutec = this.getCutecMr402Extension();
          targetRecLevelGain = recordFaderToGain(
            baseCutec.channels[targetTrackIndex]?.recordLevel ?? 0.7
          );
          const bounceCutec: CutecMr402SystemSessionExtension = {
            ...baseCutec,
            powerOn: true,
            cassetteInserted: true,
            remotePunchActive: false,
            masterFader: 0.75,
            channels: baseCutec.channels.map((ch, idx) => ({
              ...ch,
              status:
                idx !== targetTrackIndex && sourceTrackIndices.includes(idx) ? 'play' : 'send',
              outputLevel:
                idx !== targetTrackIndex && sourceTrackIndices.includes(idx)
                  ? ch.outputLevel > 0.02
                    ? ch.outputLevel
                    : 0.75
                  : 0,
              pan: -1,
            })) as CutecMr402SystemSessionExtension['channels'],
          };
          bounceKernel.applyCutecMr402Extension(bounceCutec, true);
        }

        bounceKernel.setCassetteProfile(
          this.cassette.formulationId,
          this.getEffectiveCassetteBiasOffset(),
          this.cassette.magneticState.coercivityRetention,
          this.cassette.defects,
          this.cassette.recordedCalibrationTrimDb ?? 0,
          this.isPrimaryTapeWriteProtected()
        );
        if (!isYamaha && !isClarion && !isFostexX15 && !isCutec) {
          for (let i = 0; i < this.session.mixer.channels.length; i++) {
            const isSource = i < 4 && sourceTrackIndices.includes(i);
            bounceKernel.setChannelState(
              i,
              {
                ...this.session.mixer.channels[i],
                inputSelect: isSource ? 'tape' : 'off',
                monitorEnabled: false,
                monitorLevel: 0,
                busLAssign: 'off',
                busRAssign: 'off',
                busAssignGroup: isSource ? '1-2' : 'off',
                directOutToRecordIn: false,
                pgmAssign: [false, false, false, false],
              },
              true
            );
          }
        }

        bounceTransport.pressPlay();

        rendered = renderKernelOffline({
          kernel: bounceKernel,
          totalSamples: durationSamples,
          blockSize: 256,
          useLineOut: true,
        });
        } finally {
          bounceKernel.dispose();
        }

        // Pass target bus through active NR Encoder (DBX / Dolby B / Dolby C) + Magnetic stage
        const encoder = this.createActiveRecordNrEncoder(targetTrackIndex);
        const mtTape = isYamaha
          ? new Mt44MagneticTapeChannel(this.session.sampleRate, targetTrackIndex)
          : null;
        if (mtTape) {
          mtTape.configureCassetteProfile(
            this.cassette.formulationId,
            0.5,
            this.cassette.magneticState.coercivityRetention
          );
        }
        const tapeStage = isYamaha
          ? null
          : new MagneticTapeStage(
              this.session.sampleRate,
              this.hardwareConfig.tapeStage,
              targetTrackIndex
            );
        tapeStage?.configure(
          this.cassette.formulationId,
          0.5,
          this.cassette.magneticState.coercivityRetention,
          isClarion || isFostexX15 || isCutec ? 70 : undefined
        );
        if (isFostexX15) {
          tapeStage?.setTapeSpeedRatio(0.5);
        }
        const teac144RecHead =
          this.hardwareConfig.identity.machineId === 'teac-144'
            ? new Teac144RecordHeadStage(
                this.session.sampleRate,
                this.buildTeac144HeadStageParams(this.hardwareConfig)
              )
            : null;
        const tascam244RecHead =
          this.hardwareConfig.identity.machineId === 'tascam-244'
            ? new Tascam244RecordHeadStage(
                this.session.sampleRate,
                this.buildTascam244HeadStageParams(this.hardwareConfig)
              )
            : null;
        const fostex250RecHead =
          this.hardwareConfig.identity.machineId === 'fostex-250'
            ? new Fostex250RecordHeadStage(
                this.session.sampleRate,
                this.buildFostex250HeadStageParams(this.hardwareConfig)
              )
            : null;
        const yamahaMt44RecHead =
          this.hardwareConfig.identity.machineId === 'yamaha-mt44'
            ? new YamahaMt44RecordHeadStage(
                this.session.sampleRate,
                this.buildYamahaMt44HeadStageParams(this.hardwareConfig)
              )
            : null;
        const cutecMr402RecHead =
          this.hardwareConfig.identity.machineId === 'cutec-mr402'
            ? new CutecMr402RecordHeadStage(
                this.session.sampleRate,
                this.buildCutecMr402HeadStageParams(this.hardwareConfig)
              )
            : null;
        const clarionXd5500RecHead =
          this.hardwareConfig.identity.machineId === 'clarion-5500'
            ? new ClarionXd5500RecordHeadStage(
                this.session.sampleRate,
                this.buildClarionXd5500HeadStageParams(this.hardwareConfig)
              )
            : null;
        const cutecHfCompFilter = isCutec ? new BiquadFilter(this.session.sampleRate) : null;
        cutecHfCompFilter?.setParameters(
          'highshelf',
          CUTEC_MR402_BOUNCE_HF_COMPENSATION.centerFreqHz,
          CUTEC_MR402_BOUNCE_HF_COMPENSATION.slopeQ,
          CUTEC_MR402_BOUNCE_HF_COMPENSATION.gainDb,
          true
        );
        const mono = new Float32Array(durationSamples);
        for (let i = 0; i < durationSamples; i++) {
          let sumInternal =
            isYamaha || isClarion || isFostexX15
              ? ((plan.busUsed === 'bus-r' ? rendered.right[i] : rendered.left[i]) / 2.5) *
                targetRecLevelGain
              : isCutec
              ? (rendered.left[i] / 2.5) * targetRecLevelGain
              : ((rendered.left[i] + rendered.right[i]) * 0.5) / 2.5;
          if (cutecHfCompFilter) {
            sumInternal = cutecHfCompFilter.processSample(sumInternal);
          }
          const enc = encoder ? encoder.processSample(sumInternal) : sumInternal;
          const recTransfer = clarionXd5500RecHead ? clarionXd5500RecHead.processRecordSample(enc) : enc;
          const magnetized = mtTape
            ? mtTape.processRecordSample(recTransfer, false)
            : tapeStage!.processRecordSample(recTransfer);
          mono[i] = teac144RecHead
            ? teac144RecHead.processRecordSample(magnetized)
            : tascam244RecHead
            ? tascam244RecHead.processRecordSample(magnetized)
            : fostex250RecHead
            ? fostex250RecHead.processRecordSample(magnetized)
            : yamahaMt44RecHead
            ? yamahaMt44RecHead.processRecordSample(magnetized)
            : cutecMr402RecHead
            ? cutecMr402RecHead.processRecordSample(magnetized)
            : magnetized;
        }
        return mono;
      },
    });

    if (res.ok) {
      if (isYamaha) {
        this.syncYamahaRecordedRegionsFromSession();
      }
      this.syncSessionToKernel(true, 'tracks', [targetTrackIndex]);
      this.recomputeTrackSignalActivity();
      this.onUpdate?.();
    }
    return { ok: res.ok, error: res.error };
  }

  /**
   * Renders stereo master mixdown offline via the exact same DSP kernel
   * and returns both downloadable 24-bit PCM 48kHz WAV Blob and ExternalStereoSupport metadata (Spec 14.3).
   */
  private estimateActiveEffectTailSeconds(): number {
    let maxTailSec = 0;
    const routing = this.ensureUniversalRouting();
    const timeFxTypes = new Set([
      'bbd-delay',
      'digital-pingpong-delay',
      'reverse-delay',
      'spring-reverb',
      'studio-plate-reverb',
      'reverse-reverb',
      'boss-rv3',
      'ehx-holy-grail',
      'alesis-midiverb-ii',
      'digitech-whammy-ips',
    ]);
    for (const slot of routing.processorSlots) {
      if (slot.bypassed || !timeFxTypes.has(slot.processorType)) continue;
      if (
        slot.processorType === 'spring-reverb' ||
        slot.processorType === 'studio-plate-reverb' ||
        slot.processorType === 'reverse-reverb' ||
        slot.processorType === 'ehx-holy-grail' ||
        slot.processorType === 'alesis-midiverb-ii' ||
        slot.processorType === 'boss-rv3'
      ) {
        const decay = Number(slot.params?.decay ?? slot.params?.reverb ?? slot.params?.decaySeconds ?? 0.55);
        maxTailSec = Math.max(maxTailSec, Math.min(5.0, 1.2 + decay * 2.8));
      } else {
        const delayMs = Number(
          slot.params?.delayMs ?? slot.params?.timeMs ?? Number(slot.params?.delayTime ?? 0.45) * 1200
        );
        const fb = Number(slot.params?.feedback ?? 0.4);
        const repeatsTail = (Math.max(80, delayMs) / 1000) * (1 + Math.min(0.9, Math.max(0, fb)) * 5.0);
        maxTailSec = Math.max(maxTailSec, Math.min(5.0, repeatsTail));
      }
    }
    if (this.hardwareConfig.identity.machineId === 'clarion-5500') {
      const clarion = this.getClarion5500Extension();
      if (clarion.xa5500.echo.mode !== 'off' && clarion.xa5500.echo.level > 0.01) {
        const delaySec = Math.max(0.05, clarion.xa5500.echo.delayMs / 1000);
        const rep = Math.max(0, Math.min(0.95, clarion.xa5500.echo.repeat));
        maxTailSec = Math.max(maxTailSec, Math.min(4.5, delaySec * (2 + rep * 6)));
      }
    } else if (this.hardwareConfig.identity.machineId === 'yamaha-mt44') {
      const yamaha = this.getYamahaMt44Extension();
      const mm30 = yamaha.mm30 as unknown as Mm30SessionState | undefined;
      if (mm30?.echo?.enabled && mm30.echo.level > 0.01) {
        maxTailSec = Math.max(maxTailSec, 2.5);
      }
    }
    if (this.auxReturnGainState > 0.02 && this.auxLoopbackState) {
      maxTailSec = Math.max(maxTailSec, 1.5);
    }
    return maxTailSec;
  }

  public analyzeOfflineMixdownReadiness(): OfflineMixdownReadiness {
    const compat = this.getCassetteCompatibilityAnalysis();
    const blockedReason =
      !compat.canMountNormally && !compat.canMountWithExperimentalLab
        ? compat.blockedReason ??
          'No es posible realizar mixdown offline de un soporte físicamente incompatible.'
        : undefined;

    const externalLiveWarnings: string[] = [];
    const machineId = this.hardwareConfig.identity.machineId;
    if (machineId === 'fostex-x15') {
      const x15 = this.getFostexX15Extension();
      x15.channels.forEach((ch, idx) => {
        if (ch.inputSelect !== 'remix' && ch.fader > 0.005) {
          externalLiveWarnings.push(
            `Canal ${idx === 0 ? 'A' : 'B'} (Fostex X-15) está en entrada externa "${ch.inputSelect.toUpperCase()}": el render offline no procesa entradas en vivo no grabadas en cinta.`
          );
        }
      });
    } else if (machineId === 'yamaha-mt44') {
      const ym = this.getYamahaMt44Extension();
      const mm30 = ym.mm30 as unknown as Mm30SessionState | undefined;
      mm30?.channels.forEach((ch, idx) => {
        if (ch.inputSource === 'mic-line' && !ch.mute && ch.fader > 0.005) {
          externalLiveWarnings.push(
            `MM30 Canal ${idx + 1} tiene entrada externa (${ch.inputSource.toUpperCase()}) activa sin grabar en cinta.`
          );
        }
      });
      if ((mm30?.auxInLevel ?? 0) > 0.01) {
        externalLiveWarnings.push(
          'MM30 AUX IN tiene nivel activo: las señales externas en vivo requieren grabarse en cinta o usar Mixdown en Tiempo Real.'
        );
      }
    } else if (machineId === 'clarion-5500') {
      const cl = this.getClarion5500Extension();
      cl.xa5500.channels.forEach((ch, idx) => {
        if (
          (ch.inputSource === 'mic-line' || ch.inputSource === 'guitar-hi-z' || ch.inputSource === 'aux') &&
          !ch.mute &&
          ch.fader > 0.005
        ) {
          externalLiveWarnings.push(
            `XA-5500 Canal ${idx + 1} tiene entrada externa (${ch.inputSource.toUpperCase()}) activa sin grabar en cinta.`
          );
        }
      });
    } else if (machineId === 'cutec-mr402') {
      const cutec = this.getCutecMr402Extension();
      cutec.channels.forEach((ch, idx) => {
        if (ch.status === 'record' && ch.recordLevel > 0.005) {
          externalLiveWarnings.push(
            `CUTEC MR402 Canal ${idx + 1} está en RECORD: grabá en tiempo real o pasalo a PLAY para mezclarlo al MIXDOWN OUT offline.`
          );
        } else if (ch.status === 'send' && ch.outputLevel > 0.005) {
          externalLiveWarnings.push(
            `CUTEC MR402 Canal ${idx + 1} está en SEND y no ingresa al bus estéreo MIXDOWN OUT.`
          );
        }
      });
    } else {
      this.session.mixer.channels.forEach((ch, idx) => {
        const activeRouting =
          ch.fader > 0.005 ||
          ch.auxGain > 0.005 ||
          (ch.aux2Gain ?? 0) > 0.005 ||
          Boolean(ch.monitorEnabled);
        if (!ch.mute && isExternalChannelInput(ch.inputSelect) && activeRouting) {
          externalLiveWarnings.push(
            `Canal ${idx + 1} está en entrada externa (${ch.inputSelect.toUpperCase()}): grabá su señal en una pista o usá Mixdown en Tiempo Real para incluirla.`
          );
        }
      });
      if (
        this.hardwareConfig.controls.hasDualAuxIn &&
        ((this.session.mixer.auxIn1Level ?? 0) > 0.01 || (this.session.mixer.auxIn2Level ?? 0) > 0.01) &&
        !this.auxLoopbackState
      ) {
        externalLiveWarnings.push(
          'Entradas AUX IN 1/2 activas sin retorno interno: si usás procesadores externos en vivo, capturá en tiempo real o grabá el retorno en cinta.'
        );
      }
    }

    const maxEndMeters = this.session.tracks.reduce(
      (acc, tr) => Math.max(acc, ...tr.recordings.map((r) => r.endPosition), 0),
      0
    );
    const hasRecordedTracks = maxEndMeters > 0;
    if (!hasRecordedTracks) {
      externalLiveWarnings.push('No hay pasajes grabados en las pistas del casete actual.');
    }

    return {
      ready: !blockedReason,
      blockedReason,
      externalLiveWarnings,
      activeTailSecondsEstimate: this.estimateActiveEffectTailSeconds(),
      hasRecordedTracks,
    };
  }

  public captureSessionMixStateSnapshot(): MixdownSessionStateSnapshot {
    return {
      machineId: this.hardwareConfig.identity.machineId,
      mixerSnapshot: JSON.parse(JSON.stringify(this.session.mixer)),
      routingSnapshot: cloneUniversalRoutingConfig(this.ensureUniversalRouting()),
      automationSnapshot: sanitizeCaseAutomationState(
        this.getAutomationState(),
        this.getAutomationContext()
      ),
      machineExtensionsSnapshot: this.session.machineExtensions
        ? JSON.parse(JSON.stringify(this.session.machineExtensions))
        : undefined,
      auxReturnGain: this.auxReturnGainState,
      auxLoopback: this.auxLoopbackState,
    };
  }

  public restoreSessionMixStateSnapshot(
    snapshot: MixdownSessionStateSnapshot | MixdownVersionRecord
  ): { ok: boolean; error?: string } {
    this.stop();
    if (snapshot.machineId && snapshot.machineId !== this.hardwareConfig.identity.machineId) {
      const switched = this.selectMachine(snapshot.machineId);
      if (!switched.ok) {
        return {
          ok: false,
          error: switched.reason ?? `No se pudo cambiar al modelo ${snapshot.machineId}.`,
        };
      }
    }
    this.session.mixer = JSON.parse(JSON.stringify(snapshot.mixerSnapshot));
    if (snapshot.routingSnapshot) {
      this.session.universalRouting = cloneUniversalRoutingConfig(snapshot.routingSnapshot);
    }
    if (snapshot.automationSnapshot) {
      this.session.automation = sanitizeCaseAutomationState(
        snapshot.automationSnapshot,
        this.getAutomationContext()
      );
    }
    if (snapshot.machineExtensionsSnapshot) {
      this.session.machineExtensions = JSON.parse(
        JSON.stringify(snapshot.machineExtensionsSnapshot)
      );
    }
    this.auxReturnGainState = Math.max(0, Math.min(1, snapshot.auxReturnGain));
    this.auxLoopbackState = Boolean(snapshot.auxLoopback);
    this.session.auxReturnGain = this.auxReturnGainState;
    this.session.auxLoopback = this.auxLoopbackState;

    this.ensureUniversalRouting();
    this.syncSessionToKernel(true, 'none', undefined, true);
    this.pushAutomationToBackends();
    this.persistCurrentWorkspaceToCase();
    this.notifyAllListeners();
    return { ok: true };
  }

  public applyMixdownVersionSnapshot(version: MixdownVersionRecord): { ok: boolean; error?: string } {
    return this.restoreSessionMixStateSnapshot(version);
  }

  private prepareOfflineMixdownContext(options?: { includeEffectTails?: boolean }) {
    const startedAtIso = new Date().toISOString();
    const readiness = this.analyzeOfflineMixdownReadiness();
    if (!readiness.ready) {
      throw new Error(
        readiness.blockedReason ??
          'No es posible realizar mixdown offline de un soporte físicamente incompatible.'
      );
    }
    const maxEndMeters = this.session.tracks.reduce(
      (acc, tr) => Math.max(acc, ...tr.recordings.map((r) => r.endPosition), 0),
      0
    );
    const snap = this.transport.getSnapshot();
    const effectivePitch =
      !this.hardwareConfig.controls.hasPitchEnableSwitch || snap.pitchEnabled !== false
        ? snap.pitchFraction
        : 0;
    const rate = Math.max(0.25, 1 + effectivePitch);
    const activeSpeed = this.getActiveNominalSpeedMetersPerSec();
    const durationSec = Math.max(
      2,
      metersToNominalSeconds(maxEndMeters, activeSpeed) / rate
    );
    const programSamples = Math.ceil(durationSec * this.session.sampleRate);

    const offTransport = new TransportEngine(
      this.cassette.totalLengthMeters,
      this.hardwareConfig.transport,
      this.hardwareConfig.cassette.defaultFormatSpec,
      extractTransportControls(this.hardwareConfig.controls)
    );
    offTransport.setPitch(snap.pitchFraction);
    if (this.hardwareConfig.controls.hasPitchEnableSwitch && snap.pitchEnabled !== undefined) {
      offTransport.setPitchEnabled(snap.pitchEnabled);
    }
    if (this.hardwareConfig.controls.hasDualTapeSpeed) {
      offTransport.setTapeSpeedIps(this.transport.getTapeSpeedIps());
    }
    const offKernel = new Tascam244DspKernel(
      this.session.sampleRate,
      this.tape,
      offTransport,
      this.hardwareConfig,
      this.secondaryTape
    );
    offKernel.setMonitoringMode('remix');
    offKernel.setDbxEnabled(this.session.mixer.dbxGlobalEnabled);
    offKernel.setDbxTrackSwitches(
      this.session.mixer.dbxTracks12Enabled ?? true,
      this.session.mixer.dbxTracks34Enabled ?? true,
      Boolean(this.session.mixer.dbxTrack4SyncBypass)
    );
    offKernel.setDolbyCServiceBypass(Boolean(this.session.mixer.dolbyCServiceBypass));
    offKernel.setFostexAuxInLevels(
      this.session.mixer.auxIn1Level ?? 1,
      this.session.mixer.auxIn2Level ?? 1,
      true
    );
    offKernel.setMasterFader(this.session.mixer.masterFader, true);
    offKernel.setAuxReturnGain(this.auxReturnGainState, true);
    offKernel.aux.setLoopbackEnabled(this.auxLoopbackState);
    offKernel.aux2.setLoopbackEnabled(this.auxLoopbackState);
    offKernel.setUniversalRoutingConfig(this.ensureUniversalRouting(), true);
    offKernel.configureHeadCoupling(this.getHeadCouplingPayload());
    offKernel.setAutomationState(this.getAutomationState());
    if (this.hardwareConfig.identity.machineId === 'yamaha-mt44') {
      const mixExt = normalizeYamahaMt44SystemSessionExtension(this.getYamahaMt44Extension());
      // En mixdown offline desde cinta, todas las pistas del MT44 deben reproducirse en modo PLAY
      const offExt: YamahaMt44SystemSessionExtension = {
        ...mixExt,
        mt44: {
          ...mixExt.mt44,
          recMuteActive: false,
          tracks: mixExt.mt44.tracks.map((tr) => ({
            ...tr,
            mode: 'play',
          })) as YamahaMt44SystemSessionExtension['mt44']['tracks'],
        },
      };
      offKernel.applyYamahaMt44Extension(offExt);
    } else if (this.hardwareConfig.identity.machineId === 'clarion-5500') {
      const mixClarion = normalizeClarion5500SystemSessionExtension(
        this.getClarion5500Extension()
      );
      // En mixdown offline desde cinta, todas las pistas del XD-5500 deben reproducirse sin punch-in ni monitorización de entrada
      const offClarion: Clarion5500SystemSessionExtension = {
        ...mixClarion,
        xd5500: {
          ...mixClarion.xd5500,
          punchInArmed: false,
          channels: mixClarion.xd5500.channels.map((ch) => ({
            ...ch,
            mode: ch.mode === 'rec' ? 'play' : ch.mode,
          })) as Clarion5500SystemSessionExtension['xd5500']['channels'],
        },
        interconnect: {
          ...mixClarion.interconnect,
          xaMasterOutToXdRecord: false,
        },
      };
      offKernel.applyClarion5500Extension(offClarion);
    } else if (this.hardwareConfig.identity.machineId === 'fostex-x15') {
      const mixX15 = normalizeFostexX15SystemSessionExtension(this.getFostexX15Extension());
      // En mixdown offline desde cinta, ninguna pista del X-15 debe quedar armada en grabación (evitar silenciamiento 2-head)
      const offX15: FostexX15SystemSessionExtension = {
        ...mixX15,
        channels: [
          { ...mixX15.channels[0], recAssign: 'safe' },
          { ...mixX15.channels[1], recAssign: 'safe' },
        ],
      };
      offKernel.applyFostexX15Extension(offX15, true);
    } else if (this.hardwareConfig.identity.machineId === 'cutec-mr402') {
      const mixCutec = this.getCutecMr402Extension();
      // En mixdown offline desde cinta, todas las pistas RECORD del MR402 deben reproducirse en PLAY sin punch remoto
      const offCutec: CutecMr402SystemSessionExtension = {
        ...mixCutec,
        powerOn: true,
        cassetteInserted: true,
        remotePunchActive: false,
        channels: mixCutec.channels.map((ch) => ({
          ...ch,
          status: ch.status === 'record' ? 'play' : ch.status,
        })) as CutecMr402SystemSessionExtension['channels'],
      };
      offKernel.applyCutecMr402Extension(offCutec, true);
    }
    offKernel.setCassetteProfile(
      this.cassette.formulationId,
      this.getEffectiveCassetteBiasOffset(),
      this.cassette.magneticState.coercivityRetention,
      this.cassette.defects,
      this.cassette.recordedCalibrationTrimDb ?? 0,
      this.isPrimaryTapeWriteProtected()
    );
    if (this.hardwareConfig.controls.hasSecondaryStereoDeck && this.secondaryCassette) {
      offKernel.setSecondaryCassetteProfile(
        this.secondaryCassette.magneticState.coercivityRetention,
        this.secondaryCassette.defects,
        this.isSecondaryTapeWriteProtected(),
        this.secondaryCassette.recordedCalibrationTrimDb ?? 0
      );
    }
    for (let i = 0; i < this.session.mixer.channels.length; i++) {
      offKernel.setChannelState(
        i,
        {
          ...this.session.mixer.channels[i],
          monitorEnabled: false,
          monitorLevel: 0,
        },
        true
      );
    }

    offTransport.pressPlay();
    const estimatedTailSec =
      options?.includeEffectTails === false ? 0 : readiness.activeTailSecondsEstimate;

    return {
      startedAtIso,
      readiness,
      maxEndMeters,
      programSamples,
      offKernel,
      estimatedTailSec,
    };
  }

  private muteOfflineTailSources(offKernel: Tascam244DspKernel): void {
    // Mute tape read cleanly so reverb/delay/echo tails ring out without tape hiss
    offKernel.setOfflineTapeReadMuted(true);
    if (this.hardwareConfig.identity.machineId === 'yamaha-mt44') {
      const mixExt = normalizeYamahaMt44SystemSessionExtension(this.getYamahaMt44Extension());
      const mm30State = mixExt.mm30 as unknown as Mm30SessionState | undefined;
      offKernel.applyYamahaMt44Extension({
        ...mixExt,
        mt44: {
          ...mixExt.mt44,
          recMuteActive: false,
          tracks: mixExt.mt44.tracks.map((tr) => ({
            ...tr,
            mode: 'play',
          })) as YamahaMt44SystemSessionExtension['mt44']['tracks'],
        },
        mm30: mm30State
          ? ({
              ...mm30State,
              channels: mm30State.channels.map((ch) => ({
                ...ch,
                inputSource: 'off' as const,
              })),
            } as unknown as Record<string, unknown>)
          : mixExt.mm30,
      });
    } else if (this.hardwareConfig.identity.machineId === 'clarion-5500') {
      const mixClarion = normalizeClarion5500SystemSessionExtension(
        this.getClarion5500Extension()
      );
      offKernel.applyClarion5500Extension({
        ...mixClarion,
        xd5500: {
          ...mixClarion.xd5500,
          punchInArmed: false,
          channels: mixClarion.xd5500.channels.map((ch) => ({
            ...ch,
            mode: ch.mode === 'rec' ? 'play' : ch.mode,
          })) as Clarion5500SystemSessionExtension['xd5500']['channels'],
        },
        xa5500: {
          ...mixClarion.xa5500,
          channels: mixClarion.xa5500.channels.map((ch) => ({
            ...ch,
            inputSource: 'off' as const,
          })) as unknown as Clarion5500SystemSessionExtension['xa5500']['channels'],
        },
        interconnect: {
          ...mixClarion.interconnect,
          xaMasterOutToXdRecord: false,
        },
      });
    } else if (this.hardwareConfig.identity.machineId === 'cutec-mr402') {
      const mixCutec = this.getCutecMr402Extension();
      offKernel.applyCutecMr402Extension(
        {
          ...mixCutec,
          powerOn: true,
          cassetteInserted: true,
          remotePunchActive: false,
          channels: mixCutec.channels.map((ch) => ({
            ...ch,
            status: 'play' as const,
            outputLevel: 0,
          })) as CutecMr402SystemSessionExtension['channels'],
        },
        true
      );
    }
  }

  private trimAndMergeOfflineTail(
    renderedProgram: { left: Float32Array; right: Float32Array },
    tailRes: { left: Float32Array; right: Float32Array },
    programSamples: number,
    maxTailSamples: number
  ): { finalLeft: Float32Array; finalRight: Float32Array; tailSamplesAdded: number } {
    // Find last sample above -78 dBFS (~0.000125 linear) so we preserve full decay without dead silence
    const silenceThresh = 0.000125;
    let lastAudibleIdx = -1;
    for (let i = maxTailSamples - 1; i >= 0; i--) {
      if (Math.abs(tailRes.left[i]) > silenceThresh || Math.abs(tailRes.right[i]) > silenceThresh) {
        lastAudibleIdx = i;
        break;
      }
    }
    if (lastAudibleIdx < 0) {
      return {
        finalLeft: renderedProgram.left,
        finalRight: renderedProgram.right,
        tailSamplesAdded: 0,
      };
    }
    const tailSamplesAdded = Math.min(maxTailSamples, lastAudibleIdx + 1);
    const finalLeft = new Float32Array(programSamples + tailSamplesAdded);
    const finalRight = new Float32Array(programSamples + tailSamplesAdded);
    finalLeft.set(renderedProgram.left, 0);
    finalRight.set(renderedProgram.right, 0);
    finalLeft.set(tailRes.left.subarray(0, tailSamplesAdded), programSamples);
    finalRight.set(tailRes.right.subarray(0, tailSamplesAdded), programSamples);
    return { finalLeft, finalRight, tailSamplesAdded };
  }

  private finalizeOfflineMixdownResult(params: {
    deviceUsed: string;
    options?: {
      versionNumber?: number;
      mixName?: string;
      notes?: string;
      exportConfig?: MixdownExportConfig;
    };
    startedAtIso: string;
    readiness: OfflineMixdownReadiness;
    maxEndMeters: number;
    offKernel: Tascam244DspKernel;
    finalLeft: Float32Array;
    finalRight: Float32Array;
    tailSamplesAdded: number;
  }) {
    const {
      deviceUsed,
      options,
      startedAtIso,
      readiness,
      maxEndMeters,
      offKernel,
      finalLeft,
      finalRight,
      tailSamplesAdded,
    } = params;
    const totalSamples = finalLeft.length;
    const offlineOutCfg = offKernel.routingEngine.getOutputGain('output-offline-render');
    const offlineGain = offlineOutCfg.enabled ? offlineOutCfg.gain : 0;
    if (Math.abs(offlineGain - 1) > 1e-4) {
      for (let i = 0; i < totalSamples; i++) {
        finalLeft[i] *= offlineGain;
        finalRight[i] *= offlineGain;
      }
    }

    const sampleRate = this.session.sampleRate || PROJECT_SAMPLE_RATE;
    const wavArrayBuffer = encodePcmWav(
      [finalLeft, finalRight],
      sampleRate,
      PROJECT_PCM_BIT_DEPTH
    );
    const wavBlob = new Blob([wavArrayBuffer], { type: 'audio/wav' });
    const metrics = measureStereoAudioMetrics(finalLeft, finalRight, sampleRate);
    const endedAtIso = new Date().toISOString();
    const tailSecondsAdded = tailSamplesAdded / sampleRate;
    const warnings = [...readiness.externalLiveWarnings];
    if (metrics.hasClipping) {
      warnings.push(`Se detectaron ${metrics.clippedSamples} muestras con clipping en la mezcla offline.`);
    }

    const versionNumber = options?.versionNumber ?? 1;
    const mixName =
      options?.mixName?.trim() || `${this.cassette.shellState.label} — Mix Estéreo v${versionNumber}`;

    const externalSupport = createExternalStereoSupport({
      id: `ext-${Date.now()}`,
      title: mixName,
      deviceUsed,
      sourceMachineId: this.session.machineId,
      sourceCassetteId: this.cassette.id,
      sampleRate,
      left: finalLeft,
      right: finalRight,
    });

    const versionRecord: MixdownVersionRecord = {
      id: `mix-off-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      versionNumber,
      name: mixName,
      notes: options?.notes?.trim() ?? '',
      createdAtIso: endedAtIso,
      startedAtIso,
      endedAtIso,
      startMeters: 0,
      endMeters: maxEndMeters,
      captureMode: 'offline',
      machineId: this.session.machineId,
      sessionId: this.session.id,
      cassetteId: this.cassette.id,
      cassetteLabel: this.cassette.shellState.label,
      deviceUsed,
      sampleRate,
      bitDepth: 24,
      durationSeconds: totalSamples / sampleRate,
      leftChannel: finalLeft,
      rightChannel: finalRight,
      metrics,
      warnings,
      mixerSnapshot: JSON.parse(JSON.stringify(this.session.mixer)),
      routingSnapshot: cloneUniversalRoutingConfig(this.ensureUniversalRouting()),
      automationSnapshot: sanitizeCaseAutomationState(
        this.getAutomationState(),
        this.getAutomationContext()
      ),
      machineExtensionsSnapshot: this.session.machineExtensions
        ? JSON.parse(JSON.stringify(this.session.machineExtensions))
        : undefined,
      auxReturnGain: this.auxReturnGainState,
      auxLoopback: this.auxLoopbackState,
      tailSecondsAdded,
      externalLiveInputWarnings: readiness.externalLiveWarnings,
      ...(options?.exportConfig ? { exportConfig: JSON.parse(JSON.stringify(options.exportConfig)) } : {}),
      exports: [],
    };

    this.session.history.push({
      id: `op-mix-${Date.now()}`,
      timestampIso: endedAtIso,
      type: 'export-mixdown',
      detail: `Mixdown estéreo offline renderizado (${deviceUsed}, ${(totalSamples / sampleRate).toFixed(2)}s, pico ${metrics.peakDbfs.toFixed(1)} dBFS, ${sampleRate / 1000}kHz 24-bit PCM).`,
    });
    this.onUpdate?.();

    return {
      wavBlob,
      externalSupport,
      versionRecord,
      metrics,
      warnings,
      tailSecondsAdded,
    };
  }

  /**
   * Renders stereo master mixdown offline via the exact same DSP kernel
   * and returns both downloadable 24-bit PCM 48kHz WAV Blob, ExternalStereoSupport metadata,
   * full MixdownVersionRecord, audio metrics, and preserved reverb/delay tails (Spec 14.3 & Parte IV).
   */
  public renderStereoMixdown(
    deviceUsed = 'Grabador Estéreo Externo (CrO₂)',
    options?: {
      versionNumber?: number;
      mixName?: string;
      notes?: string;
      includeEffectTails?: boolean;
      exportConfig?: MixdownExportConfig;
    }
  ): {
    wavBlob: Blob;
    externalSupport: ExternalStereoSupport;
    versionRecord: MixdownVersionRecord;
    metrics: MixdownAudioMetrics;
    warnings: string[];
    tailSecondsAdded: number;
  } {
    const ctx = this.prepareOfflineMixdownContext(options);
    try {
      // Render with exact 128-sample AudioWorklet quantum for block-level parity
      const renderedProgram = renderKernelOffline({
        kernel: ctx.offKernel,
        totalSamples: ctx.programSamples,
        blockSize: 128,
        useLineOut: true,
      });

      let finalLeft = renderedProgram.left;
      let finalRight = renderedProgram.right;
      let tailSamplesAdded = 0;

      if (ctx.estimatedTailSec > 0) {
        this.muteOfflineTailSources(ctx.offKernel);
        const maxTailSamples = Math.ceil(ctx.estimatedTailSec * this.session.sampleRate);
        const tailRes = renderKernelOffline({
          kernel: ctx.offKernel,
          totalSamples: maxTailSamples,
          blockSize: 128,
          useLineOut: true,
        });
        const merged = this.trimAndMergeOfflineTail(
          renderedProgram,
          tailRes,
          ctx.programSamples,
          maxTailSamples
        );
        finalLeft = merged.finalLeft;
        finalRight = merged.finalRight;
        tailSamplesAdded = merged.tailSamplesAdded;
      }

      return this.finalizeOfflineMixdownResult({
        deviceUsed,
        options,
        startedAtIso: ctx.startedAtIso,
        readiness: ctx.readiness,
        maxEndMeters: ctx.maxEndMeters,
        offKernel: ctx.offKernel,
        finalLeft,
        finalRight,
        tailSamplesAdded,
      });
    } finally {
      ctx.offKernel.dispose();
    }
  }

  /**
   * Non-blocking asynchronous variant of renderStereoMixdown using the exact same DSP kernel
   * and 128-sample block quantum, yielding periodically with progress updates and supporting
   * safe AbortSignal cancellation without mutating the session, tape, or history.
   */
  public async renderStereoMixdownAsync(
    deviceUsed = 'Grabador Estéreo Externo (CrO₂)',
    options?: {
      versionNumber?: number;
      mixName?: string;
      notes?: string;
      includeEffectTails?: boolean;
      exportConfig?: MixdownExportConfig;
      signal?: AbortSignal;
      onProgress?: (progress: OfflineMixdownProgress) => void;
    }
  ): Promise<{
    wavBlob: Blob;
    externalSupport: ExternalStereoSupport;
    versionRecord: MixdownVersionRecord;
    metrics: MixdownAudioMetrics;
    warnings: string[];
    tailSecondsAdded: number;
  }> {
    if (options?.signal?.aborted) {
      throw typeof DOMException !== 'undefined'
        ? new DOMException('Mixdown offline cancelado por el usuario.', 'AbortError')
        : Object.assign(new Error('Mixdown offline cancelado por el usuario.'), { name: 'AbortError' });
    }
    const ctx = this.prepareOfflineMixdownContext(options);
    try {
      const hasTail = ctx.estimatedTailSec > 0;
      const maxTailSamples = hasTail
        ? Math.ceil(ctx.estimatedTailSec * this.session.sampleRate)
        : 0;
      const totalEstimatedSamples = ctx.programSamples + maxTailSamples;

      const renderedProgram = await renderKernelOfflineAsync({
        kernel: ctx.offKernel,
        totalSamples: ctx.programSamples,
        blockSize: 128,
        useLineOut: true,
        signal: options?.signal,
        onProgress: (done) => {
          options?.onProgress?.({
            phase: 'render',
            fraction: Math.min(0.92, (done / Math.max(1, totalEstimatedSamples)) * 0.92),
          });
        },
      });

      let finalLeft = renderedProgram.left;
      let finalRight = renderedProgram.right;
      let tailSamplesAdded = 0;

      if (hasTail && maxTailSamples > 0) {
        this.muteOfflineTailSources(ctx.offKernel);
        const tailRes = await renderKernelOfflineAsync({
          kernel: ctx.offKernel,
          totalSamples: maxTailSamples,
          blockSize: 128,
          useLineOut: true,
          signal: options?.signal,
          onProgress: (done) => {
            options?.onProgress?.({
              phase: 'tail',
              fraction: Math.min(
                0.94,
                ((ctx.programSamples + done) / Math.max(1, totalEstimatedSamples)) * 0.94
              ),
            });
          },
        });
        const merged = this.trimAndMergeOfflineTail(
          renderedProgram,
          tailRes,
          ctx.programSamples,
          maxTailSamples
        );
        finalLeft = merged.finalLeft;
        finalRight = merged.finalRight;
        tailSamplesAdded = merged.tailSamplesAdded;
      }

      if (options?.signal?.aborted) {
        throw typeof DOMException !== 'undefined'
          ? new DOMException('Mixdown offline cancelado por el usuario.', 'AbortError')
          : Object.assign(new Error('Mixdown offline cancelado por el usuario.'), { name: 'AbortError' });
      }

      options?.onProgress?.({ phase: 'encode', fraction: 0.96 });
      const result = this.finalizeOfflineMixdownResult({
        deviceUsed,
        options,
        startedAtIso: ctx.startedAtIso,
        readiness: ctx.readiness,
        maxEndMeters: ctx.maxEndMeters,
        offKernel: ctx.offKernel,
        finalLeft,
        finalRight,
        tailSamplesAdded,
      });
      options?.onProgress?.({ phase: 'encode', fraction: 1 });
      return result;
    } finally {
      ctx.offKernel.dispose();
    }
  }

  public importExternalMixdownToTrackPair(
    support: ExternalStereoSupport,
    targetPair: StereoTrackPair
  ): { tracksWritten: [number, number] } {
    if (this.isPrimaryTapeWriteProtected()) {
      throw new Error(this.getPrimaryTapeWriteBlockError());
    }
    this.stop();
    const isYamaha = this.hardwareConfig.identity.machineId === 'yamaha-mt44';
    const isClarion = this.hardwareConfig.identity.machineId === 'clarion-5500';
    const isFostexX15 = this.hardwareConfig.identity.machineId === 'fostex-x15';
    const isCutec = this.hardwareConfig.identity.machineId === 'cutec-mr402';
    const res = this.recordingEngine.rerecordExternalMixdownToTrackPair({
      session: this.session,
      cassette: this.cassette,
      tape: this.tape,
      external: support,
      targetPair,
      processChannelThroughRecordChain: (monoAudio, trackIdx) => {
        const resampled =
          support.sampleRate !== this.session.sampleRate
            ? resampleFloat32Sinc(monoAudio, support.sampleRate, this.session.sampleRate)
            : monoAudio;
        const encoder = this.createActiveRecordNrEncoder(trackIdx);
        const effBias = this.getEffectiveCassetteBiasOffset();
        const calTrimDb = this.cassette.recordedCalibrationTrimDb ?? 0;
        const mtTape = isYamaha
          ? new Mt44MagneticTapeChannel(this.session.sampleRate, trackIdx)
          : null;
        if (mtTape) {
          mtTape.configureCassetteProfile(
            this.cassette.formulationId,
            effBias,
            this.cassette.magneticState.coercivityRetention,
            calTrimDb
          );
        }
        const tapeStage = isYamaha
          ? null
          : new MagneticTapeStage(
              this.session.sampleRate,
              this.hardwareConfig.tapeStage,
              trackIdx
            );
        tapeStage?.configure(
          this.cassette.formulationId,
          effBias,
          this.cassette.magneticState.coercivityRetention,
          isClarion || isFostexX15 || isCutec ? 70 : undefined,
          calTrimDb
        );
        if (isFostexX15) {
          tapeStage?.setTapeSpeedRatio(0.5);
        }
        const teac144RecHead =
          this.hardwareConfig.identity.machineId === 'teac-144'
            ? new Teac144RecordHeadStage(
                this.session.sampleRate,
                this.buildTeac144HeadStageParams(this.hardwareConfig)
              )
            : null;
        const tascam244RecHead =
          this.hardwareConfig.identity.machineId === 'tascam-244'
            ? new Tascam244RecordHeadStage(
                this.session.sampleRate,
                this.buildTascam244HeadStageParams(this.hardwareConfig)
              )
            : null;
        const fostex250RecHead =
          this.hardwareConfig.identity.machineId === 'fostex-250'
            ? new Fostex250RecordHeadStage(
                this.session.sampleRate,
                this.buildFostex250HeadStageParams(this.hardwareConfig)
              )
            : null;
        const yamahaMt44RecHead =
          this.hardwareConfig.identity.machineId === 'yamaha-mt44'
            ? new YamahaMt44RecordHeadStage(
                this.session.sampleRate,
                this.buildYamahaMt44HeadStageParams(this.hardwareConfig)
              )
            : null;
        const cutecMr402RecHead =
          this.hardwareConfig.identity.machineId === 'cutec-mr402'
            ? new CutecMr402RecordHeadStage(
                this.session.sampleRate,
                this.buildCutecMr402HeadStageParams(this.hardwareConfig)
              )
            : null;
        const clarionXd5500RecHead =
          this.hardwareConfig.identity.machineId === 'clarion-5500'
            ? new ClarionXd5500RecordHeadStage(
                this.session.sampleRate,
                this.buildClarionXd5500HeadStageParams(this.hardwareConfig)
              )
            : null;
        const out = new Float32Array(resampled.length);
        for (let i = 0; i < resampled.length; i++) {
          const internal = resampled[i] / 2.5;
          const enc = encoder ? encoder.processSample(internal) : internal;
          const recTransfer = clarionXd5500RecHead ? clarionXd5500RecHead.processRecordSample(enc) : enc;
          const magnetized = mtTape
            ? mtTape.processRecordSample(recTransfer, false)
            : tapeStage!.processRecordSample(recTransfer);
          out[i] = teac144RecHead
            ? teac144RecHead.processRecordSample(magnetized)
            : tascam244RecHead
            ? tascam244RecHead.processRecordSample(magnetized)
            : fostex250RecHead
            ? fostex250RecHead.processRecordSample(magnetized)
            : yamahaMt44RecHead
            ? yamahaMt44RecHead.processRecordSample(magnetized)
            : cutecMr402RecHead
            ? cutecMr402RecHead.processRecordSample(magnetized)
            : magnetized;
        }
        return out;
      },
    });
    if (isYamaha) {
      this.syncYamahaRecordedRegionsFromSession();
    }
    this.syncSessionToKernel(true, 'tracks', res.tracksWritten);
    this.recomputeTrackSignalActivity();
    this.onUpdate?.();
    return res;
  }

  public hasChannelRecordedAudio(trackIndex: 0 | 1 | 2 | 3): boolean {
    const recordings = this.session.tracks[trackIndex]?.recordings;
    return (recordings ? recordings.length > 0 : false) || this.tape.getAllocatedChunkCount(trackIndex) > 0;
  }

  /**
   * Decodes a user-selected WAV, MP3, or FLAC file into independent Float32Array channels
   * WITHOUT modifying any tape track, channel, or session state.
   */
  public async decodeAudioFileForChannelImport(file: File): Promise<DecodedAudioFile> {
    const arr = await file.arrayBuffer();
    let nativeDecoder: AudioBufferDecodeCapable | null = this.ctx;
    if (!nativeDecoder && typeof window !== 'undefined') {
      const hasAudioCtx =
        typeof window.AudioContext === 'function' ||
        typeof (window as unknown as { webkitAudioContext?: unknown }).webkitAudioContext === 'function';
      if (hasAudioCtx) {
        try {
          nativeDecoder = await this.ensureAudioContext();
        } catch {
          nativeDecoder = null;
        }
      }
    }
    return decodeAudioFileBuffer({
      arrayBuffer: arr,
      fileName: file.name,
      mimeType: file.type,
      nativeDecoder,
    });
  }

  /**
   * Imports raw float32 audio onto a track while:
   * 1) converting sample rate without altering pitch/speed (sinc SRC to 48,000 Hz),
   * 2) storing an untouched immutable canonical 48 kHz float32 source asset (24-bit PCM standard),
   * 3) printing destructively onto tape through active NR + MagneticTapeStage.
   */
  public importFloat32ToTrack(
    trackIndex: 0 | 1 | 2 | 3,
    monoInput: Float32Array,
    sourceSampleRate: number,
    label = `Pista ${trackIndex + 1} Importada`,
    options?: {
      replaceFullTrack?: boolean;
      setInputSelectTape?: boolean;
      deferSync?: boolean;
    }
  ): ImmutableSourceAsset {
    if (this.isPrimaryTapeWriteProtected()) {
      throw new Error(this.getPrimaryTapeWriteBlockError());
    }
    this.stop();
    const canonicalMono = resampleFloat32Sinc(monoInput, sourceSampleRate, this.session.sampleRate);
    const maxSamples = Math.min(this.tape.totalSamplesPerTrack, canonicalMono.length);
    const clippedMono = canonicalMono.subarray(0, maxSamples);

    const assetId = `src-${Date.now()}-${trackIndex + 1}-${Math.random().toString(36).slice(2, 6)}`;
    const asset: ImmutableSourceAsset = {
      id: assetId,
      label,
      originalSampleRate: sourceSampleRate,
      projectSampleRate: this.session.sampleRate,
      bitDepth: PROJECT_PCM_BIT_DEPTH,
      channels: 1,
      lengthSamples: clippedMono.length,
      createdAtIso: new Date().toISOString(),
      channelData: [new Float32Array(clippedMono)],
    };
    this.immutableSources.set(assetId, asset);
    if (!this.session.sourceAssets) {
      this.session.sourceAssets = {};
    }
    this.session.sourceAssets[assetId] = {
      id: asset.id,
      label: asset.label,
      originalSampleRate: asset.originalSampleRate,
      projectSampleRate: asset.projectSampleRate,
      bitDepth: asset.bitDepth,
      channels: asset.channels,
      lengthSamples: asset.lengthSamples,
      createdAtIso: asset.createdAtIso,
    };

    if (options?.replaceFullTrack) {
      this.tape.eraseRange(trackIndex, 0, this.tape.totalSamplesPerTrack, 0);
      this.session.tracks[trackIndex].recordings = [];
    } else {
      this.tape.eraseRange(trackIndex, 0, clippedMono.length, 0);
    }

    const isYamaha = this.hardwareConfig.identity.machineId === 'yamaha-mt44';
    const isClarion = this.hardwareConfig.identity.machineId === 'clarion-5500';
    const isFostexX15 = this.hardwareConfig.identity.machineId === 'fostex-x15';
    const isCutec = this.hardwareConfig.identity.machineId === 'cutec-mr402';
    const clarionDolbyMode: Mt44DolbyMode | undefined = isClarion
      ? this.getClarion5500Extension().xd5500.dolbyBEnabled
        ? 'dolby-b'
        : 'off'
      : undefined;
    const x15DolbyMode: Mt44DolbyMode | undefined = isFostexX15
      ? this.getFostexX15Extension().dolbyBEnabled
        ? 'dolby-b'
        : 'off'
      : undefined;
    const useDbx =
      this.hardwareConfig.noiseReduction.system === 'dbx-type-ii' &&
      this.session.mixer.dbxGlobalEnabled;
    const encoder = this.createActiveRecordNrEncoder(trackIndex);
    const effBias = this.getEffectiveCassetteBiasOffset();
    const calTrimDb = this.cassette.recordedCalibrationTrimDb ?? 0;
    const mtTape = isYamaha
      ? new Mt44MagneticTapeChannel(this.session.sampleRate, trackIndex)
      : null;
    if (mtTape) {
      mtTape.configureCassetteProfile(
        this.cassette.formulationId,
        effBias,
        this.cassette.magneticState.coercivityRetention,
        calTrimDb
      );
    }
    const tapeStage = isYamaha
      ? null
      : new MagneticTapeStage(
          this.session.sampleRate,
          this.hardwareConfig.tapeStage,
          trackIndex
        );
    tapeStage?.configure(
      this.cassette.formulationId,
      effBias,
      this.cassette.magneticState.coercivityRetention,
      isClarion || isFostexX15 || isCutec ? 70 : undefined,
      calTrimDb
    );
    if (isFostexX15) {
      tapeStage?.setTapeSpeedRatio(0.5);
    }
    const teac144RecHead =
      this.hardwareConfig.identity.machineId === 'teac-144'
        ? new Teac144RecordHeadStage(
            this.session.sampleRate,
            this.buildTeac144HeadStageParams(this.hardwareConfig)
          )
        : null;
    const tascam244RecHead =
      this.hardwareConfig.identity.machineId === 'tascam-244'
        ? new Tascam244RecordHeadStage(
            this.session.sampleRate,
            this.buildTascam244HeadStageParams(this.hardwareConfig)
          )
        : null;
    const fostex250RecHead =
      this.hardwareConfig.identity.machineId === 'fostex-250'
        ? new Fostex250RecordHeadStage(
            this.session.sampleRate,
            this.buildFostex250HeadStageParams(this.hardwareConfig)
          )
        : null;
    const yamahaMt44RecHead =
      this.hardwareConfig.identity.machineId === 'yamaha-mt44'
        ? new YamahaMt44RecordHeadStage(
            this.session.sampleRate,
            this.buildYamahaMt44HeadStageParams(this.hardwareConfig)
          )
        : null;
    const cutecMr402RecHead =
      this.hardwareConfig.identity.machineId === 'cutec-mr402'
        ? new CutecMr402RecordHeadStage(
            this.session.sampleRate,
            this.buildCutecMr402HeadStageParams(this.hardwareConfig)
          )
        : null;
    const clarionXd5500RecHead =
      this.hardwareConfig.identity.machineId === 'clarion-5500'
        ? new ClarionXd5500RecordHeadStage(
            this.session.sampleRate,
            this.buildClarionXd5500HeadStageParams(this.hardwareConfig)
          )
        : null;

    const printBuf = new Float32Array(clippedMono.length);
    for (let i = 0; i < clippedMono.length; i++) {
      const internal = clippedMono[i] * NOMINAL_0VU_INTERNAL;
      const enc = encoder ? encoder.processSample(internal) : internal;
      const recTransfer = clarionXd5500RecHead ? clarionXd5500RecHead.processRecordSample(enc) : enc;
      const magnetized = mtTape
        ? mtTape.processRecordSample(recTransfer, false)
        : tapeStage!.processRecordSample(recTransfer);
      printBuf[i] = teac144RecHead
        ? teac144RecHead.processRecordSample(magnetized)
        : tascam244RecHead
        ? tascam244RecHead.processRecordSample(magnetized)
        : fostex250RecHead
        ? fostex250RecHead.processRecordSample(magnetized)
        : yamahaMt44RecHead
        ? yamahaMt44RecHead.processRecordSample(magnetized)
        : cutecMr402RecHead
        ? cutecMr402RecHead.processRecordSample(magnetized)
        : magnetized;
    }
    this.tape.writeBlock(trackIndex, 0, printBuf, clippedMono.length);

    this.recordingEngine.commitRecordedRegion({
      session: this.session,
      cassette: this.cassette,
      trackIndex,
      startMeters: 0,
      endMeters: nominalSecondsToMeters(
        clippedMono.length / this.session.sampleRate,
        this.getActiveNominalSpeedMetersPerSec()
      ),
      generation: 1,
      recordingLevel: 0,
      dbxEnabled: useDbx,
      nrMode: isYamaha
        ? this.getYamahaTrackDolbyMode(trackIndex)
        : isCutec
        ? 'off'
        : clarionDolbyMode ?? x15DolbyMode,
      operationType: 'record',
    });

    if (options?.setInputSelectTape) {
      if (this.session.mixer.channels[trackIndex]) {
        this.session.mixer.channels[trackIndex].inputSelect = 'tape';
      }
      if (isYamaha) {
        const ext = this.getYamahaMt44Extension();
        const rawMm30 =
          (ext.mm30 as Mm30SessionState | undefined) ?? createDefaultMm30SessionState();
        rawMm30.channels[trackIndex] = {
          ...rawMm30.channels[trackIndex],
          inputSource: 'tape',
        };
        this.session.machineExtensions = {
          ...(this.session.machineExtensions ?? {}),
          'yamaha-mt44': {
            ...ext,
            mm30: rawMm30 as unknown as Record<string, unknown>,
          },
        };
      } else if (isClarion) {
        const ext = this.getClarion5500Extension();
        const nextXdChannels = ext.xd5500.channels.map((ch, idx) =>
          idx === trackIndex ? { ...ch, mode: 'play' as const } : ch
        ) as Clarion5500SystemSessionExtension['xd5500']['channels'];
        const nextXaChannels = ext.xa5500.channels.map((ch, idx) =>
          idx === trackIndex ? { ...ch, inputSource: 'xd-tape' as const } : ch
        ) as Clarion5500SystemSessionExtension['xa5500']['channels'];
        this.session.machineExtensions = {
          ...(this.session.machineExtensions ?? {}),
          'clarion-5500': {
            ...ext,
            xd5500: { ...ext.xd5500, channels: nextXdChannels },
            xa5500: { ...ext.xa5500, channels: nextXaChannels },
          },
        };
      } else if (isCutec) {
        const ext = this.getCutecMr402Extension();
        const nextCutecChannels = ext.channels.map((ch, idx) =>
          idx === trackIndex ? { ...ch, status: 'play' as const } : ch
        ) as CutecMr402SystemSessionExtension['channels'];
        const normalized = normalizeCutecMr402SystemSessionExtension({
          ...ext,
          channels: nextCutecChannels,
        });
        this.session.machineExtensions = {
          ...(this.session.machineExtensions ?? {}),
          'cutec-mr402': { ...normalized, remotePunchActive: ext.remotePunchActive },
        };
      }
    }
    if (isYamaha) {
      this.syncYamahaRecordedRegionsFromSession();
    }

    if (!options?.deferSync) {
      this.syncSessionToKernel(true, 'tracks', [trackIndex]);
      this.recomputeTrackSignalActivity();
      this.onUpdate?.();
    }
    return asset;
  }

  public importDecodedMonoToChannel(
    channelIndex: 0 | 1 | 2 | 3,
    decoded: DecodedAudioFile
  ): ImmutableSourceAsset {
    if (decoded.channelData.length < 1) {
      throw new Error('El archivo de audio no contiene canales válidos.');
    }
    return this.importFloat32ToTrack(
      channelIndex,
      decoded.channelData[0],
      decoded.sampleRate,
      decoded.fileName,
      { replaceFullTrack: true, setInputSelectTape: true }
    );
  }

  public importDecodedStereoToChannels(
    leftChannelIndex: 0 | 1 | 2 | 3,
    rightChannelIndex: 0 | 1 | 2 | 3,
    decoded: DecodedAudioFile
  ): {
    ok: boolean;
    error?: string;
    leftAsset?: ImmutableSourceAsset;
    rightAsset?: ImmutableSourceAsset;
  } {
    if (this.isPrimaryTapeWriteProtected()) {
      return {
        ok: false,
        error: this.getPrimaryTapeWriteBlockError(),
      };
    }
    if (leftChannelIndex === rightChannelIndex) {
      return {
        ok: false,
        error: 'No está permitido asignar los canales L y R al mismo canal de C.A.S.E.',
      };
    }
    if (decoded.channelData.length < 2) {
      return {
        ok: false,
        error: 'El archivo seleccionado es mono y no contiene un canal R independiente.',
      };
    }

    const leftAsset = this.importFloat32ToTrack(
      leftChannelIndex,
      decoded.channelData[0],
      decoded.sampleRate,
      `${decoded.fileName} (L)`,
      { replaceFullTrack: true, setInputSelectTape: true, deferSync: true }
    );
    const rightAsset = this.importFloat32ToTrack(
      rightChannelIndex,
      decoded.channelData[1],
      decoded.sampleRate,
      `${decoded.fileName} (R)`,
      { replaceFullTrack: true, setInputSelectTape: true, deferSync: true }
    );

    this.syncSessionToKernel(true, 'tracks', [leftChannelIndex, rightChannelIndex]);
    this.recomputeTrackSignalActivity();
    this.onUpdate?.();
    return { ok: true, leftAsset, rightAsset };
  }

  public async importAudioFileToTrack(trackIndex: 0 | 1 | 2 | 3, file: File): Promise<void> {
    const decoded = await this.decodeAudioFileForChannelImport(file);
    this.importDecodedMonoToChannel(trackIndex, decoded);
  }

  public simulateStorageAging(yearsElapsed: number, tempC = 26, humidityPct = 62): { printThroughEvents: number } {
    if (this.isPrimaryTapeWriteProtected()) {
      throw new Error(this.getPrimaryTapeWriteBlockError());
    }
    this.stop();
    const res = applyStorageAging({
      cassette: this.cassette,
      tape: this.tape,
      yearsElapsed,
      ambientTempC: tempC,
      relativeHumidityPct: humidityPct,
      sampleRate: this.session.sampleRate,
      cassetteFormat: this.hardwareConfig.cassette.defaultFormatSpec,
    });
    if (
      this.hardwareConfig.controls.hasSecondaryStereoDeck &&
      this.secondaryCassette &&
      this.secondaryTape
    ) {
      const secRes = applyStorageAging({
        cassette: this.secondaryCassette,
        tape: this.secondaryTape,
        yearsElapsed,
        ambientTempC: tempC,
        relativeHumidityPct: humidityPct,
        sampleRate: this.session.sampleRate,
        cassetteFormat: CLARION_XA5500_STEREO_CASSETTE_FORMAT,
      });
      res.printThroughEvents += secRes.printThroughEvents;
      this.postWorkletMessage({
        type: 'secondaryCassetteProfile',
        coercivityRetention: this.secondaryCassette.magneticState.coercivityRetention,
        defects: [...this.secondaryCassette.defects],
        writeProtected: this.isSecondaryTapeWriteProtected(),
        calibrationTrimDb: this.secondaryCassette.recordedCalibrationTrimDb ?? 0,
      });
    }
    this.syncSessionToKernel(true);
    this.recomputeTrackSignalActivity();
    this.onUpdate?.();
    return res;
  }

  public addPhysicalDefectAtCurrentPosition(params: {
    type: TapeDefect['type'];
    severity: number;
    lengthMeters: number;
    affectedTracks: Array<1 | 2 | 3 | 4>;
  }): void {
    if (this.isPrimaryTapeWriteProtected()) {
      throw new Error(this.getPrimaryTapeWriteBlockError());
    }
    const pos = this.transport.getSnapshot().positionMeters;
    addPhysicalTapeDefect(this.cassette, {
      type: params.type,
      position: pos,
      length: Math.max(0.01, Math.min(this.cassette.totalLengthMeters - pos, params.lengthMeters)),
      severity: params.severity,
      affectedTracks: params.affectedTracks,
    });
    const effBias = this.getEffectiveCassetteBiasOffset();
    const calDb = this.cassette.recordedCalibrationTrimDb ?? 0;
    const writeProt = this.isPrimaryTapeWriteProtected();
    const wowPct = computeCassetteAdditionalWowFlutterPercent(this.cassette);
    this.transport.setMediumWowFlutterPercent(wowPct);
    this.kernel?.setCassetteProfile(
      this.cassette.formulationId,
      effBias,
      this.cassette.magneticState.coercivityRetention,
      this.cassette.defects,
      calDb,
      writeProt
    );
    this.postWorkletMessage({
      type: 'cassetteProfile',
      formulationId: this.cassette.formulationId,
      biasOffset: effBias,
      coercivityRetention: this.cassette.magneticState.coercivityRetention,
      defects: [...this.cassette.defects],
      calibrationTrimDb: calDb,
      writeProtected: writeProt,
      mediumWowFlutterPercent: wowPct,
    });
    this.onUpdate?.();
  }

  public removePhysicalDefect(defectId: string): void {
    if (this.isPrimaryTapeWriteProtected()) {
      throw new Error(this.getPrimaryTapeWriteBlockError());
    }
    this.cassette.defects = this.cassette.defects.filter((d) => d.id !== defectId);
    const effBias = this.getEffectiveCassetteBiasOffset();
    const calDb = this.cassette.recordedCalibrationTrimDb ?? 0;
    const writeProt = this.isPrimaryTapeWriteProtected();
    const wowPct = computeCassetteAdditionalWowFlutterPercent(this.cassette);
    this.transport.setMediumWowFlutterPercent(wowPct);
    this.kernel?.setCassetteProfile(
      this.cassette.formulationId,
      effBias,
      this.cassette.magneticState.coercivityRetention,
      this.cassette.defects,
      calDb,
      writeProt
    );
    this.postWorkletMessage({
      type: 'cassetteProfile',
      formulationId: this.cassette.formulationId,
      biasOffset: effBias,
      coercivityRetention: this.cassette.magneticState.coercivityRetention,
      defects: [...this.cassette.defects],
      calibrationTrimDb: calDb,
      writeProtected: writeProt,
      mediumWowFlutterPercent: wowPct,
    });
    this.onUpdate?.();
  }

  public dispose(): void {
    this.stop();
    this.postWorkletMessage({ type: 'dispose' });

    for (const resolve of this.pendingTapeSyncResolvers.values()) {
      resolve();
    }
    this.pendingTapeSyncResolvers.clear();

    const safeDisconnect = (node: AudioNode | null) => {
      if (!node) return;
      try {
        node.disconnect();
      } catch {
        // ignore already-disconnected errors
      }
    };

    if (this.workletNode) {
      this.workletNode.port.onmessage = null;
      this.workletNode.onprocessorerror = null;
      safeDisconnect(this.workletNode);
      this.workletNode = null;
    }
    if (this.fallbackProcessorNode) {
      this.fallbackProcessorNode.onaudioprocess = null;
      safeDisconnect(this.fallbackProcessorNode);
      this.fallbackProcessorNode = null;
    }
    const md = this.getMediaDevicesApi();
    if (md?.removeEventListener && this.deviceChangeHandler) {
      md.removeEventListener('devicechange', this.deviceChangeHandler);
      this.deviceChangeHandler = null;
    }
    if (this.ctxStateChangeCleanup) {
      try {
        this.ctxStateChangeCleanup();
      } catch {
        // ignore
      }
      this.ctxStateChangeCleanup = null;
    }
    for (const preserved of this.preservedStreamsForContextRecovery) {
      preserved.stream.getTracks?.().forEach((t) => t.stop());
    }
    this.preservedStreamsForContextRecovery = [];
    this.interruptedDeviceIds.clear();
    this.activeTakeLockedRecordCompSamples = null;
    this.deferredMidTakeLatencyRecalc = false;
    this.tapeActivityCache.reset(null);

    safeDisconnect(this.inputMerger);
    safeDisconnect(this.micInputGain);
    safeDisconnect(this.testSynthGain);
    safeDisconnect(this.micSplitter);
    safeDisconnect(this.micSource);
    if (this.slotInputGains) {
      this.slotInputGains.forEach((g) => safeDisconnect(g));
      this.slotInputGains = null;
    }
    if (this.slotAnalysers) {
      this.slotAnalysers.forEach((a) => safeDisconnect(a));
      this.slotAnalysers = null;
    }
    this.analyserScratch = null;
    for (const cleanup of this.deviceStreamTrackCleanups.values()) {
      try {
        cleanup();
      } catch {
        // ignore
      }
    }
    this.deviceStreamTrackCleanups.clear();
    for (const entry of this.deviceStreams.values()) {
      safeDisconnect(entry.probeSplitter);
      entry.probeAnalysers?.forEach((a) => safeDisconnect(a));
      safeDisconnect(entry.splitter);
      safeDisconnect(entry.source);
      entry.stream.getTracks?.().forEach((t) => t.stop());
    }
    this.deviceStreams.clear();
    this.slotRoutingSignatures.fill(null);
    this.explicitlyBoundDefaultChannels.clear();
    this.explicitlyConfiguredInputSlotsByMachine.clear();
    this.pendingDeviceConnectPromises.clear();
    safeDisconnect(this.probeSinkGain);
    this.probeSinkGain = null;
    this.inputMerger = null;
    this.micInputGain = null;
    this.testSynthGain = null;
    this.micSplitter = null;
    this.micSource = null;

    if (this.micStream) {
      this.micStream.getTracks?.().forEach((t) => t.stop());
      this.micStream = null;
    }
    if (this.ctx) {
      if (typeof this.ctx.close === 'function') {
        void this.ctx.close();
      }
      this.ctx = null;
    }
    this.releaseLocalKernel();
    this.fallbackTelemetryScratch = null;
    this.fallbackIdentityInputs = null;
    this.fallbackSilentInput = null;
    this.fallbackInResamplers = null;
    this.fallbackOutResamplerL = null;
    this.fallbackOutResamplerR = null;
    this.fallbackInQueue = null;
    this.fallbackInRingReadIdx = null;
    this.fallbackInRingCount = null;
    this.fallbackResampIn = null;
    this.fallbackOutL = null;
    this.fallbackOutR = null;
    this.fallbackLineOutL = null;
    this.fallbackLineOutR = null;
    this.cachedTrackPcmSnapshot = null;
    this.workletMayHavePendingTapeSync = false;
    this.audioBackend = 'uninitialized';
    this.onUpdate = undefined;
    this.liveTelemetryListeners.clear();
    this.audioDeviceCatalogListeners.clear();
    this.inFlightDeviceEnumeration = null;
    this.audioDeviceCatalogEpoch += 1;
    this.deviceEnumerationSeq += 1;
    this.caseHost.clearPermanentReferenceBundle();
    this.caseHost.clearAllWorkspaces();
    if (!this.disposed) {
      this.disposed = true;
      activeAudioEngineCount = Math.max(0, activeAudioEngineCount - 1);
      if (activeAudioEngineCount === 0) {
        PRINTED_DEMO_CACHE.clear();
        clearDemoStemsCache();
      }
    }
  }
}
