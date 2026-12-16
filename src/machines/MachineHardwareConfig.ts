import type {
  CassetteFormatId,
  CassetteFormatSpec,
  CassetteLengthCode,
  MachineHeadGeometrySpec,
} from '../cassette/CassetteFormat';
import type { TapeFormulationId } from '../dsp/tape/TapeProfiles';
import type { ChannelMixerState } from '../session/Session';
import type {
  CalibratedParam,
  MachineBusDescriptor,
  MachineCapabilityProfile,
  MachineId,
  MachineInsertionPointDescriptor,
  RecordingMode,
  SignalArchitectureSpec,
} from './Machine';
import type { RoutingValidationResult } from './tascam244/Tascam244Routing';

export type MachineImplementationStatus = 'full-dsp' | 'capability-profile-only';

export type EqualizerTopology =
  | 'two-band-parametric'
  | 'two-band-shelving'
  | 'two-band-shelf-peak'
  | 'single-band-high-shelf'
  | 'two-band-bass-treble'
  | 'none';

export type PreampTopology =
  | 'discrete-jfet-class-a'
  | 'diff-jfet-opamp'
  | 'discrete-fet-njm4560'
  | 'fostex-250-mic-line'
  | 'fostex-x15-mic-line'
  | 'yamaha-mm30-mic-line'
  | 'clarion-5500-low-normal'
  | 'cutec-mr402-mic-line';

export type NoiseReductionSystemType =
  | 'dbx-type-ii'
  | 'dbx-type-i'
  | 'dolby-b'
  | 'dolby-c'
  | 'dolby-b-c'
  | 'none';

export type RoutingResolutionFn = (
  mode: RecordingMode,
  channels: readonly ChannelMixerState[],
  availablePhysicalInputs: number
) => RoutingValidationResult;

export interface MachineIdentityConfig {
  readonly machineId: MachineId;
  readonly displayName: string;
  readonly shortName: string;
  readonly manufacturer: string;
  readonly releaseYear: number;
  readonly implementationStatus: MachineImplementationStatus;
}

export interface TapeSpeedHardwareConfig {
  readonly nominalSpeedIps: number;
  readonly nominalSpeedCmPerSec: number;
  readonly nominalSpeedMetersPerSec: number;
}

export interface CassetteHardwareConfig {
  readonly supportedFormats: readonly CassetteFormatId[];
  readonly defaultFormatSpec: CassetteFormatSpec;
  readonly supportedLengths: readonly CassetteLengthCode[];
  readonly defaultLengthCode: CassetteLengthCode;
  readonly recommendedFormulations: readonly TapeFormulationId[];
}

export interface TransportHardwareConfig {
  readonly nominalSpeedIps: CalibratedParam<number>;
  readonly nominalSpeedCmPerSec: CalibratedParam<number>;
  readonly pitchRangeFraction: CalibratedParam<number>;
  readonly motorCount: CalibratedParam<number>;
  readonly wowFlutterPeakDinPercent: CalibratedParam<number>;
  readonly wowFlutterRmsJisPercent: CalibratedParam<number>;
  readonly standardSpeed1875Ips: CalibratedParam<number | null>;
  readonly capstanRampSeconds: CalibratedParam<number>;
  readonly shuttleMaxSpeedMultiplier: CalibratedParam<number>;
  readonly shuttleAccelMetersPerSec2: CalibratedParam<number>;
  readonly headActuationSeconds: CalibratedParam<number>;
}

export interface HeadHardwareConfig {
  readonly recPlayMaterial: CalibratedParam<string>;
  readonly eraseMaterial: CalibratedParam<string>;
  readonly tapeEqMicroseconds: CalibratedParam<number>;
  readonly effectiveGapMeters: CalibratedParam<number | null>;
  readonly prototypeGapMeters?: CalibratedParam<number>;
  readonly eraseToRecGapMeters: CalibratedParam<number>;
  /**
   * Aislamiento/diafonía inter-pista en dB.
   * En configuraciones del kernel compartido (TEAC 144, TASCAM 244/246, Fostex 250) se expresa
   * como magnitud positiva de atenuación (p. ej. 45 => −45 dB en TapeCoreKernel).
   * Los subsistemas dedicados (Clarion / Yamaha MT44) declaran explícitamente valor negativo.
   */
  readonly crosstalkFloorDb: CalibratedParam<number>;
  readonly headBumpFreqHz?: CalibratedParam<number>;
  readonly headBumpGainDb?: CalibratedParam<number>;
  readonly headBumpQ?: CalibratedParam<number>;
  readonly nominalAzimuthLossDb?: CalibratedParam<number>;
  readonly azimuthSensitivityScale?: CalibratedParam<number>;
  readonly partNumber?: CalibratedParam<string>;
  readonly commercialReference?: CalibratedParam<string>;
  readonly eraseHeadPartNumber?: CalibratedParam<string>;
  readonly documentedGapLengthMeters?: CalibratedParam<number | null>;
  readonly coilInductanceHenries?: CalibratedParam<number | null>;
  readonly dcResistanceOhms?: CalibratedParam<number | null>;
  readonly impedanceOhms?: CalibratedParam<number | null>;
  readonly parasiticSelfResonanceHz?: CalibratedParam<number | null>;
  readonly corePermeabilityRelative?: CalibratedParam<number | null>;
  readonly coreLaminationGeometry?: CalibratedParam<string | null>;
  readonly recordCoreLossCornerHz?: CalibratedParam<number>;
  readonly playbackCoreLossCornerHz?: CalibratedParam<number>;
  readonly wallaceFilterQ?: CalibratedParam<number>;
  readonly headGeometry?: MachineHeadGeometrySpec;
}

export interface TapeStageHardwareConfig {
  readonly hfSplitterHz: CalibratedParam<number>;
  readonly playbackEqCornerHz: CalibratedParam<number>;
  readonly playbackEqShelfDb: CalibratedParam<number>;
  readonly solDriveScale: CalibratedParam<number>;
  readonly noiseScale: CalibratedParam<number>;
  readonly hysteresisMemory?: CalibratedParam<number>;
  readonly imModulationDepth?: CalibratedParam<number>;
}

export interface BiasHardwareConfig {
  readonly oscillatorFrequencyHz: CalibratedParam<number | null>;
  readonly recommendedTapeType: CalibratedParam<string>;
}

export interface PreampHardwareConfig {
  readonly topology?: PreampTopology;
  readonly circuitModel?: 'teac-144' | 'tascam-244' | 'tascam-246' | 'fostex-250' | 'fostex-x15' | 'yamaha-mm30' | 'clarion-5500' | 'cutec-mr402';
  readonly hasOverloadLed?: boolean;
  readonly inputImpedanceOhms?: CalibratedParam<number>;
  readonly micNominalVolts: CalibratedParam<number>;
  readonly lineNominalVolts: CalibratedParam<number>;
  readonly maxInputVolts: CalibratedParam<number>;
  readonly trimRangeDb: CalibratedParam<number>;
  readonly overloadLedAboveNominalDb: CalibratedParam<number>;
  readonly lineBNominalVolts?: CalibratedParam<number>;
  readonly lineBInputImpedanceOhms?: CalibratedParam<number>;
  readonly harmonicColor?: CalibratedParam<number>;
  readonly electronicNoiseInternal?: CalibratedParam<number>;
  readonly inputReferredNoiseInternal?: CalibratedParam<number>;
}

export interface EqualizerHardwareConfig {
  readonly topology?: EqualizerTopology;
  readonly circuitModel?: 'teac-144' | 'tascam-244' | 'tascam-246' | 'fostex-250' | 'fostex-x15' | 'yamaha-mm30' | 'clarion-5500' | 'cutec-mr402';
  readonly lowMidMinHz: CalibratedParam<number>;
  readonly lowMidMaxHz: CalibratedParam<number>;
  readonly midHighMinHz: CalibratedParam<number>;
  readonly midHighMaxHz: CalibratedParam<number>;
  readonly lowShelfCornerHz?: CalibratedParam<number>;
  readonly highShelfCornerHz?: CalibratedParam<number>;
  readonly highPeakCenterHz?: CalibratedParam<number>;
  readonly gainRangeDb: CalibratedParam<number>;
  readonly defaultQ: CalibratedParam<number>;
}

export interface NoiseReductionHardwareConfig {
  readonly system: NoiseReductionSystemType;
  readonly type: CalibratedParam<string>;
  readonly enabledByDefault: boolean;
  readonly switchable: boolean;
  readonly encoderCount: CalibratedParam<number>;
  readonly decoderCount: CalibratedParam<number>;
  readonly measuredCurveCalibration: CalibratedParam<number | null>;
}

export interface BusesAndInsertsHardwareConfig {
  readonly auxFormat: 'mono' | 'stereo';
  readonly machineBuses: readonly MachineBusDescriptor[];
  readonly insertionPoints: readonly MachineInsertionPointDescriptor[];
}

export interface RecordingHardwareConfig {
  readonly supportedModes: readonly RecordingMode[];
  readonly defaultMode: RecordingMode;
  readonly maxSimultaneousRecordings: Readonly<Record<RecordingMode, number>>;
  readonly maxBouncesPerSession: number;
  readonly requireFourChannelPreErase: boolean;
  readonly resolveRouting: RoutingResolutionFn;
}

export interface PhysicalControlsHardwareConfig {
  readonly hasPitchControl: boolean;
  readonly hasPitchEnableSwitch?: boolean;
  readonly hasDualTapeSpeed?: boolean;
  readonly hasZeroReturn: boolean;
  readonly hasZeroReturnPlayMode?: boolean;
  readonly hasMemorySearch?: boolean;
  readonly hasRehearsalRepeat?: boolean;
  readonly hasDirectAccessJacks: boolean;
  readonly hasDedicatedTapeCueMixer: boolean;
  readonly hasLineBInputs?: boolean;
  readonly lineBChannelNumbers?: readonly number[];
  readonly auxSendCount?: 1 | 2;
  readonly trackAssignButtonCount?: number;
  readonly hasDbxSwitch: boolean;
  readonly hasRearDbxSwitches?: boolean;
  readonly hasRearTrack4DbxSyncBypass?: boolean;
  readonly hasFourChannelRecMode: boolean;
  readonly counterDigits?: 3 | 4;
  readonly hasChannelBus12Off34Switch?: boolean;
  readonly hasDirectOutToRecordIn?: boolean;
  readonly hasMonmixBus?: boolean;
  readonly hasDualAuxIn?: boolean;
  readonly hasRecorderMixerMeterSwitch?: boolean;
  readonly hasTrackRecStateMachine?: boolean;
  readonly hasRemotePunchPedal?: boolean;
  readonly hasDolbyCServiceBypassOnly?: boolean;
  readonly hasSecondaryStereoDeck?: boolean;
  readonly meterType: 'vu-mechanical' | 'led-bar' | 'led-bar-12seg';
  readonly channelCount: number;
  readonly trackCount: number;
}

export interface ValidationTargetsHardwareConfig {
  readonly publishedFreqMinHz: CalibratedParam<number>;
  readonly publishedFreqMaxHz: CalibratedParam<number>;
  readonly publishedFreqToleranceDb: CalibratedParam<number>;
  readonly publishedThdPercentAt315Hz0Vu: CalibratedParam<number>;
  readonly publishedSnrDb: CalibratedParam<number>;
  readonly publishedSnrDbxIhfADb: CalibratedParam<number | null>;
}

/**
 * Per-machine hardware specification contract decoupled from universal DSP,
 * transport, recording, tape, and session engines.
 */
export interface PortastudioHardwareConfig {
  readonly identity: MachineIdentityConfig;
  readonly tapeSpeed: TapeSpeedHardwareConfig;
  readonly cassette: CassetteHardwareConfig;
  readonly transport: TransportHardwareConfig;
  readonly heads: HeadHardwareConfig;
  readonly tapeStage?: TapeStageHardwareConfig;
  readonly bias: BiasHardwareConfig;
  readonly preamp: PreampHardwareConfig;
  readonly equalizer: EqualizerHardwareConfig;
  readonly noiseReduction: NoiseReductionHardwareConfig;
  readonly busesAndInserts: BusesAndInsertsHardwareConfig;
  readonly recording: RecordingHardwareConfig;
  readonly controls: PhysicalControlsHardwareConfig;
  readonly signalArchitecture?: SignalArchitectureSpec;
  readonly capabilities: MachineCapabilityProfile;
  readonly validationTargets: ValidationTargetsHardwareConfig;
}

export function resolveSignalArchitecture(
  hardwareConfig: PortastudioHardwareConfig
): SignalArchitectureSpec {
  if (hardwareConfig.signalArchitecture) {
    return hardwareConfig.signalArchitecture;
  }
  if (hardwareConfig.capabilities.signalArchitecture) {
    return hardwareConfig.capabilities.signalArchitecture;
  }
  const mixerChannels = hardwareConfig.controls.channelCount;
  const recorderTracks = hardwareConfig.controls.trackCount;
  const playbackChannels = hardwareConfig.controls.trackCount;
  const auxSends = hardwareConfig.controls.auxSendCount ?? 1;
  const auxReturns = hardwareConfig.controls.hasDualAuxIn ? 2 : 1;
  return {
    mixerChannels,
    recorderTracks,
    playbackChannels,
    masterOutputs: 2,
    auxSends,
    auxReturns,
    architectureSummary: `${mixerChannels} ch consola → ${recorderTracks} pistas grabador / ${playbackChannels} ch reproducción / Master 2 (L/R) / ${auxSends} AUX`,
  };
}

export interface SignalArchitectureValidation {
  readonly valid: boolean;
  readonly architecture: SignalArchitectureSpec;
  readonly mixerOnlyChannels: readonly number[];
  readonly violations: readonly string[];
}

export function validateSessionSignalArchitecture(
  session: {
    readonly channels?: readonly { id: number; inputSelect: string; recArmed?: boolean }[];
    readonly mixer?: { readonly channels: readonly { id: number; inputSelect: string; recArmed?: boolean }[] };
    readonly tracks: readonly { id: number }[];
  },
  hardwareConfig: PortastudioHardwareConfig
): SignalArchitectureValidation {
  const arch = resolveSignalArchitecture(hardwareConfig);
  const channels = session.mixer?.channels ?? session.channels ?? [];
  const violations: string[] = [];
  const mixerOnlyChannels: number[] = [];

  if (channels.length !== arch.mixerChannels) {
    violations.push(
      `La consola de ${hardwareConfig.identity.shortName} tiene ${arch.mixerChannels} canales de mezcla, pero la sesión declara ${channels.length}.`
    );
  }
  if (session.tracks.length !== arch.recorderTracks) {
    violations.push(
      `El grabador físico de ${hardwareConfig.identity.shortName} tiene ${arch.recorderTracks} pistas, pero la sesión declara ${session.tracks.length}.`
    );
  }

  for (let i = 0; i < channels.length; i++) {
    const ch = channels[i];
    const chNum = ch.id ?? i + 1;
    if (chNum > arch.playbackChannels) {
      mixerOnlyChannels.push(chNum);
      if (ch.inputSelect === 'tape') {
        violations.push(
          `Canal de consola ${chNum} no tiene pista de reproducción física (pistas disponibles: 1–${arch.playbackChannels}); no puede seleccionarse en modo TAPE.`
        );
      }
    }
  }

  return {
    valid: violations.length === 0,
    architecture: arch,
    mixerOnlyChannels,
    violations,
  };
}

