import React, { useMemo, useRef } from 'react';
import {
  getMonoInsertCatalog,
  getProcessorDescriptor,
  UniversalProcessorDescriptor,
  UniversalProcessorType,
} from '../../dsp/effects/UniversalProcessorCatalog';
import {
  ProcessorRackSlotConfig,
  SendInsertTap,
} from '../../routing/UniversalRoutingTypes';
import { RecordingMode } from '../../machines/Machine';
import {
  listEqualizerHardwareModules,
  listPreampHardwareModules,
  resolveEqualizerModuleConfig,
  resolvePreampModuleConfig,
} from '../../machines/HardwareModuleCatalog';
import type { PortastudioHardwareConfig } from '../../machines/MachineHardwareConfig';
import { TASCAM_244_HARDWARE_CONFIG } from '../../machines/tascam244/Tascam244Config';
import {
  createIdleStageMeterTelemetry,
  type StageMeterTelemetry,
} from '../../dsp/metering/ChannelMeter';
import {
  buildChannelInputSelectorModel,
  parseChannelInputSelectorValue,
} from '../../audio/AudioInputCatalog';
import {
  type AudioInputDeviceInfo,
  type EngineLiveTelemetry,
} from '../../engine/AudioEngine';
import {
  ChannelMixerState,
  isExternalChannelInput,
} from '../../session/Session';
import {
  formatPanEditValue,
  parsePanInput,
  parsePercentToUnit,
} from '../controls/InlineNumericValue';
import { LinearFader } from '../controls/LinearFader';
import { RotaryKnob } from '../controls/RotaryKnob';
import { ChannelInputLedMeter } from '../meters/ChannelInputLedMeter';
import { ChannelInputSignalDot } from '../meters/ChannelInputSignalDot';

export interface ChannelFxSendViewState {
  gain: number;
  insertTap: SendInsertTap;
}

interface ChannelStrip244Props {
  channelIndex: number;
  state: ChannelMixerState;
  allChannels: readonly ChannelMixerState[];
  recordingMode: RecordingMode;
  availablePhysicalInputs: number;
  audioInputDevices?: AudioInputDeviceInfo[];
  hasEnumeratedAudioDevices?: boolean;
  inputSignalPresent?: boolean;
  inputSignalLevel?: number;
  subscribeChannelInputSignal?: (
    channelIndex: number,
    cb: (level: number) => void
  ) => () => void;
  inputMeter?: StageMeterTelemetry;
  subscribeLiveTelemetry?: (cb: (live: EngineLiveTelemetry) => void) => () => void;
  masterFaderZero?: boolean;
  accessInsert: UniversalProcessorType;
  inputInsertSlot?: ProcessorRackSlotConfig | null;
  postEqInsertSlots?: readonly ProcessorRackSlotConfig[];
  insertSlots?: readonly ProcessorRackSlotConfig[];
  fxSendA?: ChannelFxSendViewState;
  fxSendB?: ChannelFxSendViewState;
  overloadLedLit: boolean;
  isArmedForRec: boolean;
  isActivelyRecording: boolean;
  hasRecordedAudio: boolean;
  hardwareConfig?: PortastudioHardwareConfig;
  activeFxCount?: number;
  onOpenChannelFx?: () => void;
  onSelectChannelSlotProcessor?: (slotId: string, processorType: UniversalProcessorType) => void;
  onSwapPostEqInserts?: () => void;
  onAddInsert?: (processorType: UniversalProcessorType) => void;
  onToggleInsertBypass?: (slotId: string) => void;
  onReorderInsert?: (slotId: string, delta: -1 | 1) => void;
  onRemoveInsert?: (slotId: string) => void;
  onEditInsertSlot?: (slotId: string) => void;
  onFxSendChange?: (
    busId: 'fx-bus-1' | 'fx-bus-2',
    patch: { gain?: number; insertTap?: SendInsertTap }
  ) => void;
  onChange: (next: ChannelMixerState) => void;
  onAudioInputChange?: (deviceId: string, inputChannel: number) => void;
  onDetectAudioDevices?: () => void;
  onEnsureAudioDevices?: () => void;
  onRecordingConflict?: (message: string | null) => void;
  onAccessInsertChange: (insert: UniversalProcessorType) => void;
  onImportAudioFile: (file: File) => void;
  onAutomationTouch?: (target: string, touched: boolean) => void;
}

const INPUT_OPTIONS: Array<{ value: ChannelMixerState['inputSelect']; label: string }> = [
  { value: 'mic-line', label: 'MIC/LINE' },
  { value: 'line', label: 'LINE' },
  { value: 'tape', label: 'TAPE' },
  { value: 'off', label: 'OFF' },
];

const LINE_B_INPUT_OPTIONS: Array<{ value: ChannelMixerState['inputSelect']; label: string }> = [
  { value: 'mic-line', label: 'MIC/LINE' },
  { value: 'line-b', label: 'LINE B' },
  { value: 'off', label: 'OFF' },
];

const FOSTEX_INPUT_OPTIONS: Array<{ value: ChannelMixerState['inputSelect']; label: string }> = [
  { value: 'mic-line', label: 'LINE/MIC' },
  { value: 'off', label: 'OFF' },
  { value: 'tape', label: 'TAPE' },
];

const AUX_MODES: Array<{ value: ChannelMixerState['auxMode']; label: string }> = [
  { value: 'pre', label: 'PRE' },
  { value: 'off', label: 'OFF' },
  { value: 'post', label: 'POST' },
];

const MONO_CATEGORY_LABELS: Array<{
  key: UniversalProcessorDescriptor['category'];
  label: string;
}> = [
  { key: 'saturation', label: 'Distorsión, Overdrive y Fuzz (Mono)' },
  { key: 'modulation', label: 'Chorus, Flanger, Phaser y Mod (Mono)' },
  { key: 'time', label: 'Delay y Echo (Mono)' },
  { key: 'pitch', label: 'Pitch y Octavadores (Mono)' },
  { key: 'filter', label: 'Filtros, Auto-Wah y Ring Mod (Mono)' },
  { key: 'dynamics', label: 'Compresión y Dinámica (Mono)' },
  { key: 'eq', label: 'Ecualizadores de Estudio (Mono)' },
];

export const ChannelStrip244: React.FC<ChannelStrip244Props> = React.memo(({
  channelIndex,
  state,
  allChannels,
  recordingMode,
  availablePhysicalInputs,
  audioInputDevices = [],
  hasEnumeratedAudioDevices = false,
  inputSignalPresent = false,
  inputSignalLevel = 0,
  subscribeChannelInputSignal,
  inputMeter,
  subscribeLiveTelemetry,
  masterFaderZero = false,
  accessInsert,
  inputInsertSlot = null,
  postEqInsertSlots = [],
  insertSlots = [],
  fxSendA = { gain: 0, insertTap: 'post-fx2' },
  fxSendB = { gain: 0, insertTap: 'post-fx2' },
  overloadLedLit,
  isArmedForRec,
  isActivelyRecording,
  hasRecordedAudio,
  hardwareConfig = TASCAM_244_HARDWARE_CONFIG,
  activeFxCount = 0,
  onOpenChannelFx,
  onSelectChannelSlotProcessor,
  onSwapPostEqInserts,
  onToggleInsertBypass,
  onEditInsertSlot,
  onFxSendChange,
  onChange,
  onAudioInputChange,
  onDetectAudioDevices,
  onEnsureAudioDevices,
  onRecordingConflict,
  onAccessInsertChange,
  onImportAudioFile,
  onAutomationTouch,
}) => {
  const monoInsertGroups = useMemo(() => {
    const monoCatalog = getMonoInsertCatalog();
    return MONO_CATEGORY_LABELS.map((cat) => ({
      ...cat,
      items: monoCatalog.filter((p) => p.category === cat.key),
    })).filter((g) => g.items.length > 0);
  }, []);
  const resolvedInputSlot = useMemo<ProcessorRackSlotConfig | null>(
    () => inputInsertSlot ?? insertSlots.find((s) => s.id === `slot-ch${state.id}-access`) ?? insertSlots[0] ?? null,
    [inputInsertSlot, insertSlots, state.id]
  );
  const extraInputSlots = useMemo<readonly ProcessorRackSlotConfig[]>(
    () =>
      resolvedInputSlot
        ? insertSlots.filter((s) => s.id !== resolvedInputSlot.id)
        : insertSlots,
    [insertSlots, resolvedInputSlot]
  );
  const resolvedPostEqSlots = useMemo<readonly ProcessorRackSlotConfig[]>(() => {
    if (postEqInsertSlots.length >= 2) return postEqInsertSlots;
    const list = [...postEqInsertSlots];
    while (list.length < 2) {
      const idx = list.length + 1;
      list.push({
        id: `slot-ch${state.id}-posteq-${idx}`,
        label: `CH ${state.id} · Insert Post EQ ${idx}`,
        processorType: 'bypass',
        bypassed: false,
        params: {},
      });
    }
    return list;
  }, [postEqInsertSlots, state.id]);
  const fileRef = useRef<HTMLInputElement>(null);
  const patch = (partial: Partial<ChannelMixerState>) => onChange({ ...state, ...partial });

  const hostMachineId = hardwareConfig.identity.machineId;
  const isTascam246 = hostMachineId === 'tascam-246';
  const preampCatalog = useMemo(() => listPreampHardwareModules(), []);
  const eqCatalog = useMemo(() => listEqualizerHardwareModules(), []);

  const resolvedPreamp = useMemo(
    () => resolvePreampModuleConfig(state.preampModelId ?? hostMachineId, hardwareConfig.preamp),
    [state.preampModelId, hostMachineId, hardwareConfig.preamp]
  );
  const resolvedEq = useMemo(
    () => resolveEqualizerModuleConfig(state.eqModelId ?? hostMachineId, hardwareConfig.equalizer),
    [state.eqModelId, hostMachineId, hardwareConfig.equalizer]
  );

  const activePreampModelId = resolvedPreamp.modelId;
  const activeEqModelId = resolvedEq.modelId;
  const activePreamp = resolvedPreamp.config;
  const activeEq = resolvedEq.config;
  const isFactoryPreEq = activePreampModelId === hostMachineId && activeEqModelId === hostMachineId;

  const handleChangePreampModule = (nextPreampModelId: string) => {
    const nextResolved = resolvePreampModuleConfig(nextPreampModelId, hardwareConfig.preamp);
    const nextTrimMax = nextResolved.config.trimRangeDb.value;
    patch({
      preampModelId: nextResolved.modelId,
      trimDb: Math.max(0, Math.min(nextTrimMax, state.trimDb)),
    });
  };

  const handleChangeEqModule = (nextEqModelId: string) => {
    const nextResolved = resolveEqualizerModuleConfig(nextEqModelId, hardwareConfig.equalizer);
    const nextEq = nextResolved.config;
    const nextGainLimit = nextEq.gainRangeDb.value;
    const nextIsFixedTwoBand =
      nextEq.topology === 'two-band-shelving' ||
      nextEq.topology === 'two-band-shelf-peak' ||
      nextEq.topology === 'two-band-bass-treble';
    patch({
      eqModelId: nextResolved.modelId,
      eqLowMidGainDb: Math.max(-nextGainLimit, Math.min(nextGainLimit, state.eqLowMidGainDb)),
      eqMidHighGainDb: Math.max(-nextGainLimit, Math.min(nextGainLimit, state.eqMidHighGainDb)),
      eqLowMidFreqHz: nextIsFixedTwoBand
        ? nextEq.lowShelfCornerHz?.value ?? 100
        : Math.max(nextEq.lowMidMinHz.value, Math.min(nextEq.lowMidMaxHz.value, state.eqLowMidFreqHz)),
      eqMidHighFreqHz: nextIsFixedTwoBand
        ? nextEq.highPeakCenterHz?.value ?? nextEq.highShelfCornerHz?.value ?? 10000
        : Math.max(nextEq.midHighMinHz.value, Math.min(nextEq.midHighMaxHz.value, state.eqMidHighFreqHz)),
    });
  };

  const handleRestoreChannelFactoryModules = () => {
    const hostPreampMax = hardwareConfig.preamp.trimRangeDb.value;
    const hostEq = hardwareConfig.equalizer;
    const hostGainLimit = hostEq.gainRangeDb.value;
    const hostIsFixedTwoBand =
      hostEq.topology === 'two-band-shelving' ||
      hostEq.topology === 'two-band-shelf-peak' ||
      hostEq.topology === 'two-band-bass-treble';
    patch({
      preampModelId: hostMachineId,
      eqModelId: hostMachineId,
      trimDb: Math.max(0, Math.min(hostPreampMax, state.trimDb)),
      eqLowMidGainDb: Math.max(-hostGainLimit, Math.min(hostGainLimit, state.eqLowMidGainDb)),
      eqMidHighGainDb: Math.max(-hostGainLimit, Math.min(hostGainLimit, state.eqMidHighGainDb)),
      eqLowMidFreqHz: hostIsFixedTwoBand
        ? hostEq.lowShelfCornerHz?.value ?? 100
        : Math.max(hostEq.lowMidMinHz.value, Math.min(hostEq.lowMidMaxHz.value, state.eqLowMidFreqHz)),
      eqMidHighFreqHz: hostIsFixedTwoBand
        ? hostEq.highPeakCenterHz?.value ?? hostEq.highShelfCornerHz?.value ?? 10000
        : Math.max(hostEq.midHighMinHz.value, Math.min(hostEq.midHighMaxHz.value, state.eqMidHighFreqHz)),
    });
  };

  const activeDeviceId = state.audioInputDeviceId ?? 'default';
  const activeInputChannel = state.audioInputChannel ?? 1;
  const isFostex250 = Boolean(hardwareConfig.controls.hasChannelBus12Off34Switch);
  const isLineBChannel = Boolean(
    hardwareConfig.controls.hasLineBInputs &&
      hardwareConfig.controls.lineBChannelNumbers?.includes(state.id as 5 | 6)
  );
  const hasTapeReturnOnChannel = !isLineBChannel && state.id <= hardwareConfig.controls.trackCount;
  const channelInputOptions = isFostex250
    ? FOSTEX_INPUT_OPTIONS
    : isLineBChannel
    ? LINE_B_INPUT_OPTIONS
    : INPUT_OPTIONS;
  const hasTwoAuxSends = (hardwareConfig.controls.auxSendCount ?? 1) >= 2;
  const hasFourTrackAssignButtons =
    !isFostex250 && (hardwareConfig.controls.trackAssignButtonCount ?? 2) === 4;

  const inputSelectorModel = useMemo(
    () =>
      buildChannelInputSelectorModel({
        audioInputDevices,
        audioInputDeviceId: activeDeviceId,
        audioInputChannel: activeInputChannel,
        defaultChannelFallback: state.id,
        availablePhysicalInputs,
        includeTestSynth: true,
      }),
    [audioInputDevices, activeDeviceId, activeInputChannel, state.id, availablePhysicalInputs]
  );

  const resolvedActiveInputChannel = inputSelectorModel.activeInputChannel;
  const activePhysicalInputDescriptor = inputSelectorModel.activePhysicalDescriptor;
  const isVirtualInput = inputSelectorModel.isVirtual;
  const isConnectedDevice = inputSelectorModel.isConnected;
  const activeDeviceDisplayLabel =
    inputSelectorModel.activeDeviceInfo?.label ??
    (isVirtualInput ? 'Sinte de prueba interno' : 'Dispositivo de audio');

  const trimMaxDb = activePreamp.trimRangeDb.value;
  const overloadDb = activePreamp.overloadLedAboveNominalDb.value;
  const hasPreampOverloadLed = activePreamp.hasOverloadLed !== false;

  const isTwoBandShelving = activeEq.topology === 'two-band-shelving';
  const isTwoBandShelfPeak = activeEq.topology === 'two-band-shelf-peak';
  const isTwoBandBassTreble = activeEq.topology === 'two-band-bass-treble';
  const eqGainLimit = activeEq.gainRangeDb.value;
  const lowShelfHz = activeEq.lowShelfCornerHz?.value ?? 100;
  const highShelfHz = activeEq.highShelfCornerHz?.value ?? 10000;
  const highPeakHz = activeEq.highPeakCenterHz?.value ?? 4000;
  const lowMidMinHz = activeEq.lowMidMinHz.value;
  const lowMidMaxHz = activeEq.lowMidMaxHz.value;
  const midHighMinHz = activeEq.midHighMinHz.value;
  const midHighMaxHz = activeEq.midHighMaxHz.value;

  const isMonoAux = hardwareConfig.busesAndInserts.auxFormat === 'mono';

  const canAssignBusTarget = (
    bus: 'L' | 'R',
    targetTrack: 1 | 2 | 3 | 4
  ): { allowed: boolean; reason?: string } => {
    const busId = bus === 'L' ? 'machine-bus-l' : 'machine-bus-r';
    const busDesc = hardwareConfig.busesAndInserts.machineBuses.find((b) => b.id === busId);
    if (busDesc && !busDesc.recordAssignableTracks.includes(targetTrack)) {
      return { allowed: false, reason: `${busId} no admite pista ${targetTrack}.` };
    }
    for (let i = 0; i < allChannels.length; i++) {
      if (i === channelIndex) continue;
      const other = allChannels[i];
      if (!other || other.inputSelect === 'off' || other.recArmed === false) continue;
      if (bus === 'L' && other.busLAssign !== 'off' && other.busLAssign !== targetTrack) {
        return { allowed: false, reason: `El BUS L ya está asignado a CH ${other.id} (Pista ${other.busLAssign}).` };
      }
      if (bus === 'R' && other.busRAssign !== 'off' && other.busRAssign !== targetTrack) {
        return { allowed: false, reason: `El BUS R ya está asignado a CH ${other.id} (Pista ${other.busRAssign}).` };
      }
    }
    return { allowed: true };
  };

  const canBusL1 = canAssignBusTarget('L', 1);
  const canBusL3 = canAssignBusTarget('L', 3);
  const canBusR2 = canAssignBusTarget('R', 2);
  const canBusR4 = canAssignBusTarget('R', 4);

  const isBusTargetActive = (bus: 'L' | 'R', target: 1 | 2 | 3 | 4): boolean => {
    const assigned = bus === 'L' ? state.busLAssign === target : state.busRAssign === target;
    return assigned && state.inputSelect !== 'off' && state.recArmed !== false;
  };

  const toggleBusL = (target: 1 | 3) => {
    if (recordingMode !== 'sync') return;
    if (isBusTargetActive('L', target)) {
      patch({
        busLAssign: 'off',
        ...(state.busRAssign === 'off' ? { recArmed: false } : {}),
      });
      return;
    }
    const allowed = target === 1 ? canBusL1.allowed : canBusL3.allowed;
    if (!allowed) return;
    patch({
      busLAssign: target,
      recArmed: true,
      inputSelect: state.inputSelect === 'off' ? 'mic-line' : state.inputSelect,
    });
  };

  const toggleBusR = (target: 2 | 4) => {
    if (recordingMode !== 'sync') return;
    if (isBusTargetActive('R', target)) {
      patch({
        busRAssign: 'off',
        ...(state.busLAssign === 'off' ? { recArmed: false } : {}),
      });
      return;
    }
    const allowed = target === 2 ? canBusR2.allowed : canBusR4.allowed;
    if (!allowed) return;
    patch({
      busRAssign: target,
      recArmed: true,
      inputSelect: state.inputSelect === 'off' ? 'mic-line' : state.inputSelect,
    });
  };

  const currentPgmAssign: [boolean, boolean, boolean, boolean] = state.pgmAssign
    ? [
        Boolean(state.pgmAssign[0]),
        Boolean(state.pgmAssign[1]),
        Boolean(state.pgmAssign[2]),
        Boolean(state.pgmAssign[3]),
      ]
    : [
        state.busLAssign === 1,
        state.busRAssign === 2,
        state.busLAssign === 3,
        state.busRAssign === 4,
      ];

  const isPgmTrackActive = (trackNum: 1 | 2 | 3 | 4): boolean =>
    Boolean(currentPgmAssign[trackNum - 1]) &&
    state.inputSelect !== 'off' &&
    state.recArmed !== false;

  const togglePgmTrack = (trackNum: 1 | 2 | 3 | 4) => {
    if (recordingMode !== 'sync') return;
    const nextPgm: [boolean, boolean, boolean, boolean] = [...currentPgmAssign];
    const nextVal = !isPgmTrackActive(trackNum);
    nextPgm[trackNum - 1] = nextVal;
    const anyActive = nextPgm.some(Boolean);
    const nextBusL: 'off' | 1 | 3 = nextPgm[0] ? 1 : nextPgm[2] ? 3 : 'off';
    const nextBusR: 'off' | 2 | 4 = nextPgm[1] ? 2 : nextPgm[3] ? 4 : 'off';
    patch({
      pgmAssign: nextPgm,
      busLAssign: nextBusL,
      busRAssign: nextBusR,
      recArmed: anyActive,
      inputSelect: anyActive && state.inputSelect === 'off' ? 'mic-line' : state.inputSelect,
    });
  };

  const fostexBusGroup = state.busAssignGroup ?? 'off';
  const fostexDirectFeedbackBlocked =
    isFostex250 && Boolean(state.directOutToRecordIn) && state.inputSelect === 'tape';

  const assignedTracksInSync: number[] = isFostex250
    ? state.directOutToRecordIn
      ? fostexDirectFeedbackBlocked
        ? []
        : [state.id]
      : fostexBusGroup === '1-2'
      ? [1, 2]
      : fostexBusGroup === '3-4'
      ? [3, 4]
      : []
    : hasFourTrackAssignButtons
    ? ([1, 2, 3, 4] as const).filter((t) => isPgmTrackActive(t))
    : [
        ...(state.busLAssign !== 'off' ? [state.busLAssign] : []),
        ...(state.busRAssign !== 'off' ? [state.busRAssign] : []),
      ];

  const assignedTrackInSync: number | null = assignedTracksInSync[0] ?? null;

  const isChannelRecArmed = isFostex250
    ? isArmedForRec
    : recordingMode === 'four-channel'
      ? hasTapeReturnOnChannel && isArmedForRec && state.recArmed !== false
      : state.recArmed !== false &&
        state.inputSelect !== 'off' &&
        assignedTracksInSync.length > 0;

  const armedTrackLabel = isFostex250
    ? state.directOutToRecordIn
      ? `DIR→P${state.id}`
      : fostexBusGroup === '1-2'
      ? 'B1-2'
      : fostexBusGroup === '3-4'
      ? 'B3-4'
      : `P${state.id}`
    : recordingMode === 'four-channel'
      ? `P${state.id}`
      : assignedTracksInSync.length > 1
      ? `P${assignedTracksInSync.join('+')}`
      : `P${assignedTrackInSync ?? state.id}`;

  const fourChOtherArmedCount = allChannels.reduce(
    (acc, c, idx) =>
      idx !== channelIndex &&
      c.id <= hardwareConfig.controls.trackCount &&
      isExternalChannelInput(c.inputSelect) &&
      c.recArmed !== false
        ? acc + 1
        : acc,
    0
  );

  const handleToggleFourChannelRecordArm = () => {
    if (recordingMode !== 'four-channel' || !hasTapeReturnOnChannel) return;
    onRecordingConflict?.(null);
    if (isChannelRecArmed) {
      patch({ recArmed: false });
      return;
    }
    if (fourChOtherArmedCount >= availablePhysicalInputs) {
      onRecordingConflict?.(
        `La configuración actual detectó ${availablePhysicalInputs} entrada(s) física(s); desarmá otro canal.`
      );
      return;
    }
    patch({
      recArmed: true,
      inputSelect: isExternalChannelInput(state.inputSelect) ? state.inputSelect : 'mic-line',
    });
  };

  const handleSelectUnifiedInput = (rawValue: string) => {
    const parsed = parseChannelInputSelectorValue(rawValue);
    if (!parsed) return;
    if (onAudioInputChange) {
      onAudioInputChange(parsed.deviceId, parsed.inputChannel);
    } else {
      patch({ audioInputDeviceId: parsed.deviceId, audioInputChannel: parsed.inputChannel });
    }
  };

  return (
    <section
      aria-label={`Canal ${state.id}`}
      style={{
        borderColor: 'var(--case-face-divider)',
        color: 'var(--case-face-ink)',
      }}
      className={`flex flex-col items-center justify-between border-r last:border-r-0 py-0 ${
        isTascam246 ? 'px-[2px] min-w-[122px]' : 'px-1 min-w-[144px]'
      }`}
    >
      {/* Header strip + Armed status text */}
      <div
        style={{
          borderColor: isFostex250 ? 'var(--case-accent)' : 'var(--case-face-divider)',
        }}
        className={`w-full flex items-center justify-between pb-0 mb-0 ${
          isFostex250 ? 'border-b-[1.5px]' : 'border-b'
        }`}
      >
        <span
          style={{ color: 'var(--case-face-ink)' }}
          className="font-display font-bold tracking-wider leading-none text-[10px]"
        >
          {isFostex250 ? `INPUT ${state.id}` : `CH ${state.id}`}
        </span>
        <div className="flex items-center gap-1 text-[8px] font-mono tabular-nums leading-none">
          <span
            style={{
              color: isActivelyRecording
                ? 'var(--case-danger)'
                : isChannelRecArmed
                ? 'var(--case-accent)'
                : hasRecordedAudio
                ? 'var(--case-face-ink)'
                : 'var(--case-face-ink-muted)',
            }}
            className="font-bold"
          >
            {isActivelyRecording
              ? 'REC'
              : isChannelRecArmed
              ? `ARM ${armedTrackLabel}`
              : hasRecordedAudio
              ? 'CINTA'
              : isLineBChannel
              ? 'AUX/LINE B'
              : 'VACÍO'}
          </span>
        </div>
      </div>

      {/* DEDICATED INPUT INTERFACE & CHANNEL SELECTOR TAB (BEFORE PRE) */}
      <div
        style={{
          borderColor: 'var(--case-face-divider)',
          backgroundColor: 'var(--case-face-tint)',
        }}
        className={`w-full rounded-[3px] border flex flex-col py-[1px] mb-0 gap-[1px] ${
          isTascam246 ? 'px-[3px]' : 'px-1'
        }`}
      >
        {/* Signal LED + Unified Physical Input Selector + Optional Connect/Nota */}
        <div className="flex items-center gap-[2px] w-full">
          <ChannelInputSignalDot
            channelIndex={channelIndex}
            present={inputSignalPresent}
            subscribeChannelInputSignal={subscribeChannelInputSignal}
            activeBackgroundColor="var(--case-ok)"
            idleBackgroundColor="transparent"
            activeBorderColor="var(--case-border)"
            idleBorderColor="var(--case-ok)"
            title={isVirtualInput ? 'PLACA · SINTE' : undefined}
            activeTitle={`${activePhysicalInputDescriptor?.label ?? `EF ${resolvedActiveInputChannel}`} (Señal de entrada física detectada)`}
            idleTitle={`${activePhysicalInputDescriptor?.label ?? `EF ${resolvedActiveInputChannel}`} (Sin señal física activa)`}
            className="w-1.5 h-1.5 rounded-full border shrink-0 transition-colors duration-75"
          />
          <select
            aria-label={`Entrada de audio canal ${state.id}`}
            data-testid={`channel-${state.id}-audio-input-select`}
            value={inputSelectorModel.selectedValue}
            onPointerDown={onEnsureAudioDevices}
            onMouseDown={onEnsureAudioDevices}
            onFocus={onEnsureAudioDevices}
            onChange={(e) => handleSelectUnifiedInput(e.target.value)}
            title={`Entrada asignada a CH ${state.id} (${activeDeviceDisplayLabel}): ${
              activePhysicalInputDescriptor?.label ?? activeDeviceDisplayLabel
            }`}
            className="case-select flex-1 w-full px-1 py-0 text-[7.5px] font-mono font-semibold cursor-pointer leading-tight min-w-0 truncate"
          >
            {inputSelectorModel.options.map((opt) => (
              <option key={opt.value} value={opt.value} disabled={opt.disabled}>
                {opt.label}
              </option>
            ))}
          </select>
          {onDetectAudioDevices &&
            (!hasEnumeratedAudioDevices || (!isConnectedDevice && !isVirtualInput)) && (
              <button
                type="button"
                onClick={onDetectAudioDevices}
                title="Conectar y detectar canales de tu placa de audio (ej. 2 entradas)"
                className="case-drawn-btn px-1 py-0 text-[6px] font-mono font-bold whitespace-nowrap cursor-pointer leading-tight shrink-0"
              >
                {hasEnumeratedAudioDevices ? 'Con.' : 'Det.'}
              </button>
            )}
        </div>

        {/* Input Select Switch */}
        <div
          style={{
            backgroundColor: 'var(--case-well)',
            borderColor: 'var(--case-border)',
          }}
          className={`grid ${
            isTascam246 && isLineBChannel
              ? 'grid-cols-[1.35fr_1.05fr_0.65fr]'
              : isFostex250 || isLineBChannel
              ? 'grid-cols-3'
              : 'grid-cols-2'
          } gap-[1px] w-full rounded-[3px] p-[1px] border`}
        >
          {channelInputOptions.map((opt) => {
            const active = state.inputSelect === opt.value;
            return (
              <button
                key={opt.value}
                type="button"
                aria-pressed={active}
                data-testid={`channel-${state.id}-input-${opt.value}-btn`}
                onClick={() => patch({ inputSelect: opt.value })}
                title={
                  opt.value === 'mic-line'
                    ? isFostex250
                      ? 'Entrada frontal LINE (ganancia unitaria 0 dB) / MIC (hasta +50 dB TRIM)'
                      : 'Entrada MIC/LINE con Preamplificador Trim activo'
                    : opt.value === 'line-b'
                    ? 'Entrada dedicada LINE B (28 kΩ, -10 dBV nom., bypass Trim)'
                    : opt.value === 'line'
                    ? 'Entrada LINE calibrada a 0 dB (bypass Trim)'
                    : opt.value === 'tape'
                    ? `Reproducción de Pista ${state.id} de la cinta`
                    : 'Canal silenciado (OFF)'
                }
                style={
                  active
                    ? opt.value === 'tape'
                      ? {
                          backgroundColor: 'var(--case-accent)',
                          color: 'var(--case-accent-ink)',
                        }
                      : opt.value === 'mic-line'
                      ? {
                          backgroundColor: 'var(--case-btn-bg)',
                          color: 'var(--case-btn-ink)',
                        }
                      : opt.value === 'line' || opt.value === 'line-b'
                      ? {
                          backgroundColor: 'var(--case-ok)',
                          color: 'var(--case-ok-ink)',
                        }
                      : {
                          backgroundColor: 'var(--case-accent-2)',
                          color: 'var(--case-accent-2-ink)',
                        }
                    : { color: 'var(--case-well-muted)' }
                }
                className={`py-0 text-[7.5px] font-display font-bold ${
                  isTascam246 && isLineBChannel ? 'tracking-normal' : 'tracking-wider'
                } rounded-[2px] transition-colors whitespace-nowrap shrink-0 cursor-pointer leading-tight`}
              >
                {opt.label}
              </button>
            );
          })}
        </div>

        {isChannelRecArmed && (state.fader <= 0.01 || (recordingMode === 'sync' && masterFaderZero)) && (
          <span
            style={{ color: 'var(--case-accent)' }}
            className="text-[7px] font-mono text-center leading-tight font-semibold"
          >
            {state.fader <= 0.01 ? 'Subí Fader CH para grabar' : 'Subí MASTER para grabar'}
          </span>
        )}
      </div>

      {/* AUTHENTIC MODEL PREAMP + TRIM + OVERLOAD LED */}
      <div
        style={{ borderColor: 'var(--case-face-divider)' }}
        className="w-full border-y flex flex-col py-0 gap-0"
      >
        <div className="w-full flex items-center gap-[2px]">
          <span
            style={{ color: 'var(--case-face-ink-muted)' }}
            title={
              hasPreampOverloadLed
                ? `Preamplificador ${resolvedPreamp.shortName} (${resolvedPreamp.releaseYear}) — Trim +${trimMaxDb} dB, OL +${overloadDb} dB`
                : `Preamplificador ${resolvedPreamp.shortName} (${resolvedPreamp.releaseYear}) — Trim +${trimMaxDb} dB, Máx ${activePreamp.maxInputVolts.value} V (sin LED OL)`
            }
            className="text-[6.5px] font-display font-bold tracking-wider shrink-0 leading-none"
          >
            PRE
          </span>
          <select
            aria-label={`Preamplificador canal ${state.id}`}
            value={activePreampModelId}
            onChange={(e) => handleChangePreampModule(e.target.value)}
            title={`Seleccionar módulo PRE independiente para CH ${state.id} (no modifica EQ ni modelo activo)`}
            className="case-select flex-1 min-w-0 px-0.5 py-0 text-[7px] font-mono font-semibold cursor-pointer leading-tight"
          >
            {preampCatalog.map((mod) => (
              <option key={mod.modelId} value={mod.modelId}>
                {mod.shortName} ({mod.releaseYear})
              </option>
            ))}
          </select>
          {!isFactoryPreEq && (
            <button
              type="button"
              onClick={handleRestoreChannelFactoryModules}
              aria-label={`Restaurar módulos originales canal ${state.id}`}
              title={`Restaurar PRE y EQ originales de ${hardwareConfig.identity.shortName} en CH ${state.id}`}
              className="case-drawn-btn px-1 py-0 text-[6.5px] font-mono font-bold whitespace-nowrap cursor-pointer leading-tight shrink-0"
            >
              Orig.
            </button>
          )}
        </div>

        <div
          className={`w-full flex items-center ${
            isTascam246 && isLineBChannel ? 'justify-between gap-0' : 'justify-around gap-0.5'
          }`}
        >
          <RotaryKnob
            label={isFostex250 ? 'TRIM 0–50' : `TRIM ${trimMaxDb}`}
            value={
              state.inputSelect === 'line' ||
              state.inputSelect === 'line-b' ||
              (isFostex250 && state.inputSelect !== 'mic-line')
                ? 0
                : Math.min(trimMaxDb, state.trimDb)
            }
            min={0}
            max={trimMaxDb}
            defaultValue={0}
            step={1}
            capColor={
              hostMachineId === 'teac-144'
                ? 'dark-orange'
                : hostMachineId === 'fostex-250'
                ? 'red'
                : 'red'
            }
            size="xs"
            disabled={state.inputSelect !== 'mic-line'}
            formatValue={(v) =>
              state.inputSelect === 'line' || state.inputSelect === 'line-b'
                ? 'BYPASS'
                : isFostex250 && state.inputSelect !== 'mic-line'
                ? 'INACTIVO'
                : v === 0
                ? isFostex250
                  ? 'LINE 0dB'
                  : '0 dB'
                : `+${v.toFixed(0)} dB`
            }
            onChange={(v) => patch({ trimDb: v })}
            onTouchChange={(touched) => onAutomationTouch?.(`ch:${state.id}:trimDb`, touched)}
          />

          {isLineBChannel && (
            <RotaryKnob
              label="LINE B"
              value={state.lineBGain ?? 0}
              min={0}
              max={1}
              defaultValue={0}
              step={0.02}
              capColor={hostMachineId === 'tascam-246' ? 'red' : 'silver'}
              size="xs"
              disabled={state.inputSelect !== 'line-b'}
              formatValue={(v) => `${Math.round(v * 100)}%`}
              formatEditValue={(v) => String(Math.round(v * 100))}
              parseValue={parsePercentToUnit}
              onChange={(v) => patch({ lineBGain: v })}
              onTouchChange={(touched) => onAutomationTouch?.(`ch:${state.id}:lineBGain`, touched)}
            />
          )}

          <div className="flex flex-col items-center gap-0.5">
            {hasPreampOverloadLed ? (
              <div className="flex flex-col items-center">
                <span
                  aria-label={overloadLedLit ? `Sobrecarga activa +${overloadDb} dB` : 'Sin sobrecarga'}
                  style={{
                    backgroundColor: overloadLedLit ? 'var(--case-danger)' : 'transparent',
                    borderColor: overloadLedLit ? 'var(--case-border)' : 'var(--case-danger)',
                  }}
                  className="w-2.5 h-2.5 rounded-full border-[1.5px] transition-colors duration-75"
                />
                <span
                  style={{ color: 'var(--case-danger)' }}
                  className="mt-0.5 text-[7px] font-display font-bold tracking-wider leading-none"
                >
                  OL +{overloadDb}
                </span>
              </div>
            ) : (
              <span
                style={{ color: 'var(--case-face-ink-muted)' }}
                title={`${resolvedPreamp.shortName}: entrada 50 kΩ sin LED Overload (máx. ${activePreamp.maxInputVolts.value} V RMS)`}
                className="text-[6.5px] font-mono font-bold tracking-tight leading-none text-center whitespace-nowrap"
              >
                MÁX {activePreamp.maxInputVolts.value}V
              </span>
            )}

            {hasTapeReturnOnChannel && (
              <>
                <input
                  ref={fileRef}
                  type="file"
                  accept=".wav,.mp3,.flac,audio/wav,audio/x-wav,audio/wave,audio/mpeg,audio/mp3,audio/flac,audio/x-flac"
                  className="hidden"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) onImportAudioFile(file);
                    e.target.value = '';
                  }}
                />
                <button
                  type="button"
                  onClick={() => fileRef.current?.click()}
                  aria-label={`Importar archivo de audio (WAV, MP3, FLAC) en CH ${state.id}`}
                  data-testid={`channel-${state.id}-import-folder-btn`}
                  title={`Importar WAV, MP3 o FLAC en CH ${state.id}`}
                  className="case-drawn-btn px-1.5 py-0.5 flex items-center justify-center shrink-0 cursor-pointer"
                >
                  <svg
                    viewBox="0 0 24 24"
                    className="w-[15px] h-[15px]"
                    data-icon="windows-folder"
                    aria-hidden="true"
                  >
                    <defs>
                      <linearGradient
                        id={`win-folder-front-${state.id}`}
                        x1="0"
                        y1="0"
                        x2="0"
                        y2="1"
                      >
                        <stop offset="0%" stopColor="#ffe169" />
                        <stop offset="55%" stopColor="#f5b91f" />
                        <stop offset="100%" stopColor="#df9506" />
                      </linearGradient>
                    </defs>
                    <path
                      d="M2 5.2C2 4.26 2.76 3.5 3.7 3.5H8.9C9.42 3.5 9.91 3.74 10.23 4.15L11.4 5.6H20.3C21.24 5.6 22 6.36 22 7.3V10.2H2V5.2Z"
                      fill="#d48c00"
                      stroke="#8c5a00"
                      strokeWidth="0.65"
                    />
                    <rect x="4" y="6.8" width="16" height="2.4" rx="0.6" fill="#f8fafc" />
                    <path
                      d="M2 8.9C2 8.24 2.54 7.7 3.2 7.7H20.8C21.46 7.7 22 8.24 22 8.9V18.8C22 19.74 21.24 20.5 20.3 20.5H3.7C2.76 20.5 2 19.74 2 18.8V8.9Z"
                      fill={`url(#win-folder-front-${state.id})`}
                      stroke="#946000"
                      strokeWidth="0.65"
                    />
                    <path
                      d="M2.8 8.4H21.2"
                      stroke="#fff3b0"
                      strokeWidth="0.8"
                      strokeLinecap="round"
                    />
                  </svg>
                </button>
              </>
            )}
          </div>
        </div>
      </div>

      {/* ACCESS / PATCH EXT: Ordered Mono INSERT Chain (PRE -> INSERTS -> EQ) */}
      <div
        style={{ borderColor: 'var(--case-face-divider)' }}
        className="w-full border-b flex flex-col py-0 gap-0"
      >
        {(() => {
          const inSlot = resolvedInputSlot;
          const inType = inSlot?.processorType ?? accessInsert;
          const inDesc = getProcessorDescriptor(inType);
          const hasActiveType = inType !== 'bypass';
          const isBypassed = Boolean(inSlot?.bypassed);
          return (
            <div className="flex flex-col gap-[1px]">
              <div className="flex items-center gap-[2px] w-full">
                <span
                  style={{ color: 'var(--case-face-ink-muted)' }}
                  title="INSERT INPUT (Mono): posición después de PRE y antes de EQ (INPUT -> PRE -> INSERT INPUT -> EQ)"
                  className={`text-[5.5px] font-display font-bold tracking-tight leading-none shrink min-w-0 truncate ${
                    isTascam246 ? 'max-w-[30px]' : 'max-w-[54px]'
                  }`}
                >
                  {hardwareConfig.controls.hasDirectAccessJacks ? 'INS IN · ACCESS INS' : 'INS IN · PATCH EXT'}
                </span>
                <select
                  aria-label={`${hardwareConfig.controls.hasDirectAccessJacks ? 'Insert Input Access' : 'Insert Input Patch externo'} canal ${state.id}`}
                  data-testid={`channel-${state.id}-insert-select`}
                  data-bypass={!hasActiveType || isBypassed ? 'true' : 'false'}
                  value={inType}
                  onChange={(e) => {
                    const nextVal = e.target.value as UniversalProcessorType;
                    if (inSlot && onSelectChannelSlotProcessor) {
                      onSelectChannelSlotProcessor(inSlot.id, nextVal);
                    } else {
                      onAccessInsertChange(nextVal);
                    }
                  }}
                  title="INSERT INPUT mono individual del canal (después de PRE y antes de EQ)"
                  className={`case-select ${
                    !hasActiveType || isBypassed ? 'case-select-bypass' : ''
                  } flex-1 min-w-0 px-0.5 py-0 text-[7px] font-mono cursor-pointer leading-tight`}
                >
                  <option value="bypass">Bypass (Directo)</option>
                  {monoInsertGroups.map((group) => (
                    <optgroup key={group.key} label={group.label}>
                      {group.items.map((opt) => (
                        <option key={opt.type} value={opt.type}>
                          {opt.name}
                        </option>
                      ))}
                    </optgroup>
                  ))}
                </select>
                {onOpenChannelFx && (
                  <button
                    type="button"
                    onClick={onOpenChannelFx}
                    title={`Abrir Rack FX para Canal ${state.id}`}
                    className="case-drawn-btn px-1 py-0 text-[6px] font-mono font-bold cursor-pointer leading-none shrink-0"
                  >
                    {activeFxCount > 0 ? `FX (${activeFxCount})` : 'FX'}
                  </button>
                )}
              </div>

              {hasActiveType && inSlot && (
                <div
                  style={{
                    borderColor: 'var(--case-face-divider)',
                    backgroundColor: isBypassed ? 'var(--case-face-tint-soft)' : 'var(--case-face-tint-strong)',
                  }}
                  className={`w-full rounded-[2px] border px-1 py-[1px] flex items-center justify-between gap-1 ${
                    isBypassed ? 'opacity-65' : ''
                  }`}
                >
                  <button
                    type="button"
                    data-testid={`channel-${state.id}-insert-edit-0`}
                    onClick={() => onEditInsertSlot?.(inSlot.id)}
                    title={`Abrir editor de ${inDesc.name} (controles, WET/DRY, ON/BYPASS)`}
                    style={{ color: 'var(--case-face-ink)' }}
                    className="flex-1 min-w-0 text-left text-[7px] font-mono font-semibold truncate hover:underline cursor-pointer leading-tight"
                  >
                    Ed: {inDesc.name}
                  </button>
                  {onToggleInsertBypass && (
                    <button
                      type="button"
                      data-testid={`channel-${state.id}-insert-input-bypass`}
                      aria-label={`${isBypassed ? 'Activar' : 'Desactivar'} ${inDesc.name}`}
                      onClick={() => onToggleInsertBypass(inSlot.id)}
                      style={
                        !isBypassed
                          ? {
                              backgroundColor: 'var(--case-ok)',
                              color: 'var(--case-ok-ink)',
                              borderColor: 'var(--case-border)',
                            }
                          : undefined
                      }
                      className={`${
                        isBypassed ? 'case-drawn-btn' : 'border rounded-[2px]'
                      } px-[3px] py-0 text-[6.5px] font-mono font-bold cursor-pointer leading-tight shrink-0`}
                    >
                      {isBypassed ? 'BYP' : 'ON'}
                    </button>
                  )}
                </div>
              )}
              {extraInputSlots.map((extraSlot, extraIdx) => {
                const eType = extraSlot.processorType;
                const eHas = eType !== 'bypass';
                const eDesc = getProcessorDescriptor(eType);
                const eByp = extraSlot.bypassed;
                return (
                  <div
                    key={extraSlot.id}
                    style={{
                      borderColor: 'var(--case-face-divider)',
                      backgroundColor: eByp || !eHas ? 'var(--case-face-tint-soft)' : 'var(--case-face-tint-strong)',
                    }}
                    className={`w-full rounded-[2px] border px-1 py-[1px] flex items-center justify-between gap-1 ${
                      eByp || !eHas ? 'opacity-65' : ''
                    }`}
                  >
                    <button
                      type="button"
                      data-testid={`channel-${state.id}-insert-edit-${extraIdx + 1}`}
                      onClick={() => onEditInsertSlot?.(extraSlot.id)}
                      title={`Abrir editor de ${eDesc.name} (Insert Input ${extraIdx + 2})`}
                      style={{ color: 'var(--case-face-ink)' }}
                      className="flex-1 min-w-0 text-left text-[7px] font-mono font-semibold truncate hover:underline cursor-pointer leading-tight"
                    >
                      In{extraIdx + 2}: {eDesc.name}
                    </button>
                    {eHas && onToggleInsertBypass && (
                      <button
                        type="button"
                        data-testid={`channel-${state.id}-insert-input-bypass-${extraIdx + 1}`}
                        aria-label={`${eByp ? 'Activar' : 'Desactivar'} ${eDesc.name}`}
                        onClick={() => onToggleInsertBypass(extraSlot.id)}
                        style={
                          !eByp
                            ? {
                                backgroundColor: 'var(--case-ok)',
                                color: 'var(--case-ok-ink)',
                                borderColor: 'var(--case-border)',
                              }
                            : undefined
                        }
                        className={`${
                          eByp ? 'case-drawn-btn' : 'border rounded-[2px]'
                        } px-[3px] py-0 text-[6.5px] font-mono font-bold cursor-pointer leading-tight shrink-0`}
                      >
                        {eByp ? 'BYP' : 'ON'}
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          );
        })()}
      </div>

      {/* AUTHENTIC MODEL EQ SECTION */}
      <div
        style={{ borderColor: 'var(--case-face-divider)' }}
        className="w-full border-b flex flex-col py-0 gap-0"
      >
        <div className="w-full flex items-center gap-[2px]">
          <span
            style={{ color: 'var(--case-face-ink-muted)' }}
            className="text-[6.5px] font-display font-bold tracking-wider shrink-0 leading-none"
          >
            EQ
          </span>
          <select
            aria-label={`Ecualizador canal ${state.id}`}
            value={activeEqModelId}
            onChange={(e) => handleChangeEqModule(e.target.value)}
            title={`Seleccionar módulo EQ independiente para CH ${state.id} (no modifica PRE ni modelo activo)`}
            className="case-select flex-1 min-w-0 px-0.5 py-0 text-[7px] font-mono font-semibold cursor-pointer leading-tight"
          >
            {eqCatalog.map((mod) => (
              <option key={mod.modelId} value={mod.modelId}>
                {mod.shortName} ·{' '}
                {mod.topology === 'single-band-high-shelf'
                  ? 'TONE 10k'
                  : mod.topology === 'two-band-shelf-peak'
                  ? '300Hz/4kHz'
                  : mod.topology === 'two-band-bass-treble'
                  ? 'Bass/Treble'
                  : mod.topology === 'two-band-shelving'
                  ? 'Baxandall'
                  : 'Paramétrico'}
              </option>
            ))}
          </select>
          <span
            style={{ color: 'var(--case-face-ink)' }}
            className={
              isTascam246
                ? 'sr-only'
                : 'text-[6.5px] font-mono font-semibold shrink-0 leading-none'
            }
            title={`Ecualizador ${resolvedEq.shortName} (${resolvedEq.releaseYear}) — ${
              activeEq.topology === 'single-band-high-shelf'
                ? `TONE High-Shelf ${Math.round(highShelfHz / 1000)}kHz ±${eqGainLimit}dB`
                : isTwoBandShelfPeak
                ? `LOW shelving ${lowShelfHz}Hz / HIGH peaking ${(highPeakHz / 1000).toFixed(0)}kHz ±${eqGainLimit}dB`
                : isTwoBandBassTreble
                ? `BASS ${lowShelfHz}Hz / TREBLE ${Math.round(highShelfHz / 1000)}kHz ±${eqGainLimit}dB`
                : isTwoBandShelving
                ? `Baxandall ${lowShelfHz}Hz / ${Math.round(highShelfHz / 1000)}kHz ±${eqGainLimit}dB`
                : `Paramétrico ±${eqGainLimit}dB`
            }`}
          >
            {activeEq.topology === 'single-band-high-shelf'
              ? 'TONE 10k'
              : isTwoBandShelfPeak
              ? '300Hz / 4kHz'
              : isTwoBandBassTreble
              ? 'BASS/TREBLE'
              : isTwoBandShelving
              ? 'BAXANDALL'
              : 'PARAMÉTRICO'}
          </span>
        </div>

        {activeEq.topology === 'single-band-high-shelf' ? (
          <div className="flex items-center justify-center py-0">
            <RotaryKnob
              label="TONE 10k"
              value={Math.max(-eqGainLimit, Math.min(eqGainLimit, state.eqMidHighGainDb))}
              min={-eqGainLimit}
              max={eqGainLimit}
              defaultValue={0}
              step={0.5}
              capColor="amber"
              size="xs"
              centerDetent
              formatValue={(v) => `${v > 0 ? '+' : ''}${v.toFixed(1)} dB`}
              onChange={(v) => patch({ eqMidHighGainDb: v, eqMidHighFreqHz: highShelfHz })}
              onTouchChange={(touched) =>
                onAutomationTouch?.(`ch:${state.id}:eqMidHighGainDb`, touched)
              }
            />
          </div>
        ) : isTwoBandShelfPeak ? (
          <div className="grid grid-cols-2 gap-0.5 place-items-center py-0">
            <RotaryKnob
              label="HIGH 4k"
              value={Math.max(-eqGainLimit, Math.min(eqGainLimit, state.eqMidHighGainDb))}
              min={-eqGainLimit}
              max={eqGainLimit}
              defaultValue={0}
              step={0.5}
              capColor={hostMachineId === 'fostex-250' ? 'light-grey' : 'grey'}
              size="xs"
              centerDetent
              formatValue={(v) => `${v > 0 ? '+' : ''}${v.toFixed(1)} dB`}
              onChange={(v) => patch({ eqMidHighGainDb: v, eqMidHighFreqHz: highPeakHz })}
              onTouchChange={(touched) =>
                onAutomationTouch?.(`ch:${state.id}:eqMidHighGainDb`, touched)
              }
            />
            <RotaryKnob
              label="LOW 300"
              value={Math.max(-eqGainLimit, Math.min(eqGainLimit, state.eqLowMidGainDb))}
              min={-eqGainLimit}
              max={eqGainLimit}
              defaultValue={0}
              step={0.5}
              capColor={hostMachineId === 'fostex-250' ? 'light-grey' : 'grey'}
              size="xs"
              centerDetent
              formatValue={(v) => `${v > 0 ? '+' : ''}${v.toFixed(1)} dB`}
              onChange={(v) => patch({ eqLowMidGainDb: v, eqLowMidFreqHz: lowShelfHz })}
              onTouchChange={(touched) =>
                onAutomationTouch?.(`ch:${state.id}:eqLowMidGainDb`, touched)
              }
            />
          </div>
        ) : isTwoBandShelving || isTwoBandBassTreble ? (
          <div className="grid grid-cols-2 gap-0.5 place-items-center py-0">
            <RotaryKnob
              label="TREBLE 10k"
              value={Math.max(-eqGainLimit, Math.min(eqGainLimit, state.eqMidHighGainDb))}
              min={-eqGainLimit}
              max={eqGainLimit}
              defaultValue={0}
              step={0.5}
              capColor={hostMachineId === 'teac-144' ? 'grey' : 'amber'}
              size="xs"
              centerDetent
              formatValue={(v) => `${v > 0 ? '+' : ''}${v.toFixed(1)} dB`}
              onChange={(v) => patch({ eqMidHighGainDb: v, eqMidHighFreqHz: highShelfHz })}
              onTouchChange={(touched) =>
                onAutomationTouch?.(`ch:${state.id}:eqMidHighGainDb`, touched)
              }
            />
            <RotaryKnob
              label="BASS 100"
              value={Math.max(-eqGainLimit, Math.min(eqGainLimit, state.eqLowMidGainDb))}
              min={-eqGainLimit}
              max={eqGainLimit}
              defaultValue={0}
              step={0.5}
              capColor={hostMachineId === 'teac-144' ? 'grey' : 'amber'}
              size="xs"
              centerDetent
              formatValue={(v) => `${v > 0 ? '+' : ''}${v.toFixed(1)} dB`}
              onChange={(v) => patch({ eqLowMidGainDb: v, eqLowMidFreqHz: lowShelfHz })}
              onTouchChange={(touched) =>
                onAutomationTouch?.(`ch:${state.id}:eqLowMidGainDb`, touched)
              }
            />
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-x-0.5 gap-y-0 place-items-center">
            <RotaryKnob
              label="HI FREQ"
              value={Math.max(midHighMinHz, Math.min(midHighMaxHz, state.eqMidHighFreqHz))}
              min={midHighMinHz}
              max={midHighMaxHz}
              defaultValue={Math.round((midHighMinHz + midHighMaxHz) / 2)}
              step={50}
              capColor={hostMachineId === 'teac-144' ? 'grey' : hostMachineId === 'tascam-246' ? 'amber' : 'navy'}
              size="xs"
              formatValue={(v) => (v >= 1000 ? `${(v / 1000).toFixed(1)}k` : `${v}Hz`)}
              onChange={(v) => patch({ eqMidHighFreqHz: v })}
              onTouchChange={(touched) =>
                onAutomationTouch?.(`ch:${state.id}:eqMidHighFreqHz`, touched)
              }
            />
            <RotaryKnob
              label={`HI ±${eqGainLimit}`}
              value={Math.max(-eqGainLimit, Math.min(eqGainLimit, state.eqMidHighGainDb))}
              min={-eqGainLimit}
              max={eqGainLimit}
              defaultValue={0}
              step={0.5}
              capColor={hostMachineId === 'teac-144' ? 'grey' : 'amber'}
              size="xs"
              centerDetent
              formatValue={(v) => `${v > 0 ? '+' : ''}${v.toFixed(1)} dB`}
              onChange={(v) => patch({ eqMidHighGainDb: v })}
              onTouchChange={(touched) =>
                onAutomationTouch?.(`ch:${state.id}:eqMidHighGainDb`, touched)
              }
            />
            <RotaryKnob
              label="LO FREQ"
              value={Math.max(lowMidMinHz, Math.min(lowMidMaxHz, state.eqLowMidFreqHz))}
              min={lowMidMinHz}
              max={lowMidMaxHz}
              defaultValue={Math.round((lowMidMinHz + lowMidMaxHz) / 2)}
              step={10}
              capColor={hostMachineId === 'teac-144' ? 'grey' : hostMachineId === 'tascam-246' ? 'amber' : 'navy'}
              size="xs"
              formatValue={(v) => (v >= 1000 ? `${(v / 1000).toFixed(2)}k` : `${v.toFixed(0)} Hz`)}
              onChange={(v) => patch({ eqLowMidFreqHz: v })}
              onTouchChange={(touched) =>
                onAutomationTouch?.(`ch:${state.id}:eqLowMidFreqHz`, touched)
              }
            />
            <RotaryKnob
              label={`LO ±${eqGainLimit}`}
              value={Math.max(-eqGainLimit, Math.min(eqGainLimit, state.eqLowMidGainDb))}
              min={-eqGainLimit}
              max={eqGainLimit}
              defaultValue={0}
              step={0.5}
              capColor={hostMachineId === 'teac-144' ? 'grey' : 'amber'}
              size="xs"
              centerDetent
              formatValue={(v) => `${v > 0 ? '+' : ''}${v.toFixed(1)} dB`}
              onChange={(v) => patch({ eqLowMidGainDb: v })}
              onTouchChange={(touched) =>
                onAutomationTouch?.(`ch:${state.id}:eqLowMidGainDb`, touched)
              }
            />
          </div>
        )}
      </div>

      {/* TWO INDEPENDENT POST-EQ MONO INSERTS (POST EQ 1 & POST EQ 2) WITH REORDER */}
      <div
        style={{ borderColor: 'var(--case-face-divider)' }}
        className={`w-full border-b grid grid-cols-[1fr_auto] items-center py-0 gap-[2px] ${
          isTascam246 ? 'px-0' : 'px-0.5'
        }`}
      >
        <span className="sr-only">INS POST EQ 1 / 2</span>
        <div className="flex flex-col gap-[1px] min-w-0">
          {resolvedPostEqSlots.map((slot, idx) => {
            const slotNum = idx + 1;
            const hasProc = slot.processorType !== 'bypass';
            const desc = getProcessorDescriptor(slot.processorType);
            return (
              <div key={slot.id} className="flex items-center gap-[2px] w-full">
                <span
                  style={{ color: 'var(--case-face-ink-muted)' }}
                  className="text-[6.5px] font-mono font-bold w-2.5 shrink-0 text-center"
                >
                  {slotNum}
                </span>
                <select
                  aria-label={`Insert Post EQ ${slotNum} canal ${state.id}`}
                  data-testid={`channel-${state.id}-posteq-${slotNum}-select`}
                  data-bypass={!hasProc || slot.bypassed ? 'true' : 'false'}
                  value={slot.processorType}
                  disabled={!onSelectChannelSlotProcessor}
                  onChange={(e) =>
                    onSelectChannelSlotProcessor?.(
                      slot.id,
                      e.target.value as UniversalProcessorType
                    )
                  }
                  title={`INSERT POST EQ ${slotNum} (mono, después del EQ)`}
                  className={`case-select ${
                    !hasProc || slot.bypassed ? 'case-select-bypass' : ''
                  } flex-1 min-w-0 px-1 py-0 text-[7px] font-mono cursor-pointer leading-tight`}
                >
                  <option value="bypass">Bypass</option>
                  {monoInsertGroups.map((group) => (
                    <optgroup key={group.key} label={group.label}>
                      {group.items.map((opt) => (
                        <option key={opt.type} value={opt.type}>
                          {opt.name}
                        </option>
                      ))}
                    </optgroup>
                  ))}
                </select>
                {hasProc && onEditInsertSlot && (
                  <button
                    type="button"
                    data-testid={`channel-${state.id}-posteq-${slotNum}-edit`}
                    onClick={() => onEditInsertSlot(slot.id)}
                    title={`Editar ${desc.name} (Post EQ ${slotNum}) y WET/DRY`}
                    className="case-drawn-btn px-[3px] py-0 text-[6.5px] font-mono font-bold cursor-pointer leading-tight shrink-0"
                  >
                    Ed.
                  </button>
                )}
                {hasProc && onToggleInsertBypass && (
                  <button
                    type="button"
                    data-testid={`channel-${state.id}-posteq-${slotNum}-bypass`}
                    aria-label={`${slot.bypassed ? 'Activar' : 'Desactivar'} ${desc.name}`}
                    onClick={() => onToggleInsertBypass(slot.id)}
                    style={
                      !slot.bypassed
                        ? {
                            backgroundColor: 'var(--case-ok)',
                            color: 'var(--case-ok-ink)',
                            borderColor: 'var(--case-border)',
                          }
                        : undefined
                    }
                    className={`${
                      slot.bypassed ? 'case-drawn-btn' : 'border rounded-[2px]'
                    } px-[3px] py-0 text-[6.5px] font-mono font-bold cursor-pointer leading-tight shrink-0`}
                  >
                    {slot.bypassed ? 'BYP' : 'ON'}
                  </button>
                )}
              </div>
            );
          })}
        </div>
        {onSwapPostEqInserts && (
          <div className="flex flex-col items-center justify-center gap-[1px] shrink-0">
            <span
              style={{ color: 'var(--case-face-ink-muted)' }}
              className="text-[5.5px] font-display font-bold tracking-tight leading-none"
            >
              P.EQ
            </span>
            <button
              type="button"
              data-testid={`channel-${state.id}-posteq-swap-btn`}
              onClick={onSwapPostEqInserts}
              title="Intercambiar orden de INSERT POST EQ 1 ↔ INSERT POST EQ 2"
              className="case-drawn-btn px-1 py-0 text-[6px] font-mono font-bold cursor-pointer leading-tight"
            >
              1⇄2
            </button>
          </div>
        )}
      </div>

      {/* AUX (EFF) & MONMIX on Fostex 250 / AUX 1 & 2 on TASCAM-TEAC */}
      <div
        style={{ borderColor: 'var(--case-face-divider)' }}
        className="w-full border-b flex flex-col items-center py-0 gap-0"
      >
        {isFostex250 ? (
          <div className="grid grid-cols-2 gap-0.5 place-items-center w-full">
            <RotaryKnob
              label="AUX BUSS"
              value={state.auxGain}
              min={0}
              max={1}
              defaultValue={0}
              step={0.02}
              capColor="green"
              size="xs"
              formatValue={(v) => `${Math.round(v * 100)}%`}
              formatEditValue={(v) => String(Math.round(v * 100))}
              parseValue={parsePercentToUnit}
              onChange={(v) =>
                patch({
                  auxGain: v,
                  auxMode: v > 0.005 ? 'post' : 'off',
                })
              }
              onTouchChange={(touched) => onAutomationTouch?.(`ch:${state.id}:auxGain`, touched)}
            />
            <RotaryKnob
              label="MONMIX"
              value={state.monmixLevel ?? 0.7}
              min={0}
              max={1}
              defaultValue={0.7}
              step={0.02}
              capColor="blue"
              size="xs"
              formatValue={(v) => `${Math.round(v * 100)}%`}
              formatEditValue={(v) => String(Math.round(v * 100))}
              parseValue={parsePercentToUnit}
              onChange={(v) => patch({ monmixLevel: v })}
              onTouchChange={(touched) => onAutomationTouch?.(`ch:${state.id}:monmixLevel`, touched)}
            />
          </div>
        ) : hasTwoAuxSends ? (
          <>
            {/* Compact side-by-side AUX 1 + AUX 2 mode switches on 1 row */}
            <div className="grid grid-cols-2 gap-[2px] w-full">
              <div
                style={{
                  backgroundColor: 'var(--case-well)',
                  borderColor: 'var(--case-border)',
                }}
                className="grid grid-cols-3 rounded-[2px] p-[0.5px] border"
                title="Modo AUX 1 (EFF 1)"
              >
                {AUX_MODES.map((m) => {
                  const active = state.auxMode === m.value;
                  return (
                    <button
                      key={m.value}
                      type="button"
                      onClick={() => patch({ auxMode: m.value })}
                      style={
                        active
                          ? {
                              backgroundColor: 'var(--case-accent)',
                              color: 'var(--case-accent-ink)',
                            }
                          : { color: 'var(--case-well-muted)' }
                      }
                      className="py-0 text-[6px] font-display font-bold rounded-[1px] transition-colors whitespace-nowrap shrink-0 cursor-pointer leading-tight"
                    >
                      {m.label}
                    </button>
                  );
                })}
              </div>
              <div
                style={{
                  backgroundColor: 'var(--case-well)',
                  borderColor: 'var(--case-border)',
                }}
                className="grid grid-cols-3 rounded-[2px] p-[0.5px] border"
                title="Modo AUX 2 (MON)"
              >
                {AUX_MODES.map((m) => {
                  const active = (state.aux2Mode ?? 'off') === m.value;
                  return (
                    <button
                      key={m.value}
                      type="button"
                      data-testid={`channel-${state.id}-aux2-mode-${m.value}`}
                      onClick={() => patch({ aux2Mode: m.value })}
                      style={
                        active
                          ? {
                              backgroundColor: 'var(--case-accent)',
                              color: 'var(--case-accent-ink)',
                            }
                          : { color: 'var(--case-well-muted)' }
                      }
                      className="py-0 text-[6px] font-display font-bold rounded-[1px] transition-colors whitespace-nowrap shrink-0 cursor-pointer leading-tight"
                    >
                      {m.label}
                    </button>
                  );
                })}
              </div>
            </div>
            <div
              className={`grid ${isMonoAux ? 'grid-cols-2' : 'grid-cols-2'} gap-x-0.5 gap-y-0 place-items-center w-full`}
            >
              <RotaryKnob
                label="AUX 1 (EFF1)"
                value={state.auxGain}
                min={0}
                max={1}
                defaultValue={0}
                step={0.02}
                capColor={hostMachineId === 'tascam-246' ? 'light-grey' : 'dark'}
                size="xs"
                disabled={state.auxMode === 'off'}
                formatValue={(v) => `${Math.round(v * 100)}%`}
                formatEditValue={(v) => String(Math.round(v * 100))}
                parseValue={parsePercentToUnit}
                onChange={(v) => patch({ auxGain: v })}
                onTouchChange={(touched) => onAutomationTouch?.(`ch:${state.id}:auxGain`, touched)}
              />
              {!isMonoAux && (
                <RotaryKnob
                  label="AUX 1 PAN"
                  value={state.auxPan}
                  min={-1}
                  max={1}
                  defaultValue={0}
                  step={0.05}
                  capColor={hostMachineId === 'tascam-246' ? 'dark' : 'dark-blue'}
                  size="xs"
                  centerDetent
                  disabled={state.auxMode === 'off'}
                  formatValue={(v) => (Math.abs(v) < 0.04 ? 'C' : v < 0 ? `L${Math.round(-v * 10)}` : `R${Math.round(v * 10)}`)}
                  formatEditValue={formatPanEditValue}
                  parseValue={parsePanInput}
                  onChange={(v) => patch({ auxPan: v })}
                  onTouchChange={(touched) => onAutomationTouch?.(`ch:${state.id}:auxPan`, touched)}
                />
              )}
              <RotaryKnob
                label="AUX 2 (MON)"
                value={state.aux2Gain ?? 0}
                min={0}
                max={1}
                defaultValue={0}
                step={0.02}
                capColor={hostMachineId === 'tascam-246' ? 'light-grey' : 'amber'}
                size="xs"
                disabled={(state.aux2Mode ?? 'off') === 'off'}
                formatValue={(v) => `${Math.round(v * 100)}%`}
                formatEditValue={(v) => String(Math.round(v * 100))}
                parseValue={parsePercentToUnit}
                onChange={(v) => patch({ aux2Gain: v })}
                onTouchChange={(touched) => onAutomationTouch?.(`ch:${state.id}:aux2Gain`, touched)}
              />
              {!isMonoAux && (
                <RotaryKnob
                  label="AUX 2 PAN"
                  value={state.aux2Pan ?? 0}
                  min={-1}
                  max={1}
                  defaultValue={0}
                  step={0.05}
                  capColor={hostMachineId === 'tascam-246' ? 'dark' : 'dark-blue'}
                  size="xs"
                  centerDetent
                  disabled={(state.aux2Mode ?? 'off') === 'off'}
                  formatValue={(v) => (Math.abs(v) < 0.04 ? 'C' : v < 0 ? `L${Math.round(-v * 10)}` : `R${Math.round(v * 10)}`)}
                  formatEditValue={formatPanEditValue}
                  parseValue={parsePanInput}
                  onChange={(v) => patch({ aux2Pan: v })}
                  onTouchChange={(touched) => onAutomationTouch?.(`ch:${state.id}:aux2Pan`, touched)}
                />
              )}
            </div>
          </>
        ) : (
          <>
            <div
              style={{
                backgroundColor: 'var(--case-well)',
                borderColor: 'var(--case-border)',
              }}
              className="grid grid-cols-3 w-full rounded-[3px] p-[1px] border"
            >
              {AUX_MODES.map((m) => {
                const active = state.auxMode === m.value;
                return (
                  <button
                    key={m.value}
                    type="button"
                    onClick={() => patch({ auxMode: m.value })}
                    style={
                      active
                        ? {
                            backgroundColor: 'var(--case-accent)',
                            color: 'var(--case-accent-ink)',
                          }
                        : { color: 'var(--case-well-muted)' }
                    }
                    className="py-0 text-[7.5px] font-display font-bold rounded-[2px] transition-colors whitespace-nowrap shrink-0 cursor-pointer leading-tight"
                  >
                    {m.label}
                  </button>
                );
              })}
            </div>
            <div
              className={`grid ${isMonoAux ? 'grid-cols-1' : 'grid-cols-2'} gap-0.5 place-items-center w-full`}
            >
              <RotaryKnob
                label={isMonoAux ? 'AUX (MONO)' : 'AUX LVL'}
                value={state.auxGain}
                min={0}
                max={1}
                defaultValue={0}
                step={0.02}
                capColor="dark"
                size="xs"
                disabled={state.auxMode === 'off'}
                formatValue={(v) => `${Math.round(v * 100)}%`}
                formatEditValue={(v) => String(Math.round(v * 100))}
                parseValue={parsePercentToUnit}
                onChange={(v) => patch({ auxGain: v })}
                onTouchChange={(touched) => onAutomationTouch?.(`ch:${state.id}:auxGain`, touched)}
              />
              {!isMonoAux && (
                <RotaryKnob
                  label="AUX PAN"
                  value={state.auxPan}
                  min={-1}
                  max={1}
                  defaultValue={0}
                  step={0.05}
                  capColor={hostMachineId === 'teac-144' ? 'green' : 'dark-blue'}
                  size="xs"
                  centerDetent
                  disabled={state.auxMode === 'off'}
                  formatValue={(v) => (Math.abs(v) < 0.04 ? 'C' : v < 0 ? `L${Math.round(-v * 10)}` : `R${Math.round(v * 10)}`)}
                  formatEditValue={formatPanEditValue}
                  parseValue={parsePanInput}
                  onChange={(v) => patch({ auxPan: v })}
                  onTouchChange={(touched) => onAutomationTouch?.(`ch:${state.id}:auxPan`, touched)}
                />
              )}
            </div>
          </>
        )}
      </div>

      {/* TWO INDEPENDENT POST-FADER FX SENDS (FX A & FX B) WITH PRE FX / POST FX1 / POST FX2 TAP */}
      <div
        style={{
          borderColor: 'var(--case-face-divider)',
          backgroundColor: 'var(--case-face-tint)',
        }}
        className={`w-full border-b flex flex-col py-0 gap-0 ${
          isTascam246 ? 'px-0' : 'px-0.5'
        }`}
      >
        <span className="sr-only">ENVÍOS FX (POST-FADER)</span>
        <div className="grid grid-cols-2 gap-1 w-full">
          {(
            [
              {
                key: 'fx-bus-1' as const,
                label: 'FX A',
                send: fxSendA,
                cap: (hostMachineId === 'tascam-244' || hostMachineId === 'tascam-246'
                  ? 'green'
                  : 'amber') as 'green' | 'amber',
              },
              {
                key: 'fx-bus-2' as const,
                label: 'FX B',
                send: fxSendB,
                cap: (hostMachineId === 'tascam-244'
                  ? 'green'
                  : hostMachineId === 'tascam-246'
                  ? 'navy'
                  : 'blue') as 'green' | 'navy' | 'blue',
              },
            ] as const
          ).map((item) => {
            const tapValue: 'pre-insert' | 'post-fx1' | 'post-fx2' =
              item.send.insertTap === 'pre-insert'
                ? 'pre-insert'
                : item.send.insertTap === 'post-fx1'
                ? 'post-fx1'
                : 'post-fx2';
            const testKey = item.key === 'fx-bus-1' ? 'fxa' : 'fxb';
            return (
              <div key={item.key} className="flex flex-col items-center gap-[1px]">
                <RotaryKnob
                  label={item.label}
                  value={item.send.gain}
                  min={0}
                  max={1.2}
                  defaultValue={0}
                  step={0.02}
                  capColor={item.cap}
                  size="xs"
                  formatValue={(v) => `${Math.round(v * 100)}%`}
                  formatEditValue={(v) => String(Math.round(v * 100))}
                  parseValue={parsePercentToUnit}
                  onChange={(v) => onFxSendChange?.(item.key, { gain: v })}
                  onTouchChange={(touched) =>
                    onAutomationTouch?.(
                      `ch:${state.id}:${item.key === 'fx-bus-1' ? 'fxSendA' : 'fxSendB'}`,
                      touched
                    )
                  }
                />
                <select
                  aria-label={`Toma ${item.label} canal ${state.id}`}
                  data-testid={`channel-${state.id}-${testKey}-tap-select`}
                  value={tapValue}
                  onChange={(e) =>
                    onFxSendChange?.(item.key, {
                      insertTap: e.target.value as SendInsertTap,
                    })
                  }
                  title="Envío post-fader · PRE FX: antes de inserts · POST FX1: tras Insert Post EQ 1 · POST FX2: tras Insert Post EQ 2"
                  className="case-select w-full px-0.5 py-0 text-[6.5px] font-mono font-bold cursor-pointer leading-tight text-center"
                >
                  <option value="pre-insert">PRE FX</option>
                  <option value="post-fx1">POST FX1</option>
                  <option value="post-fx2">POST FX2</option>
                </select>
              </div>
            );
          })}
        </div>
      </div>

      {/* Centered PAN above fader + Fostex 250 1-2/OFF/3-4 + DIRECT OUT, or BUS L/R / PGM 1-4 */}
      {isFostex250 ? (
        <div
          style={{ borderColor: 'var(--case-face-divider)' }}
          className="w-full border-b flex flex-col items-center py-0 gap-[1px]"
        >
          <div className="w-full grid grid-cols-[1fr_auto] items-center gap-1">
            <div
              style={{
                backgroundColor: 'var(--case-well)',
                borderColor: 'var(--case-border)',
              }}
              className="grid grid-cols-3 rounded-[3px] p-[1px] border"
            >
              {(
                [
                  { id: '1-2', label: '1–2' },
                  { id: 'off', label: 'OFF' },
                  { id: '3-4', label: '3–4' },
                ] as const
              ).map((opt) => {
                const active = fostexBusGroup === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    data-testid={`channel-${state.id}-bus-${opt.id}-btn`}
                    aria-pressed={active}
                    onClick={() =>
                      patch({
                        busAssignGroup: opt.id,
                        recArmed: opt.id !== 'off' || Boolean(state.directOutToRecordIn),
                      })
                    }
                    title={
                      opt.id === '1-2'
                        ? 'Asignar canal a buses 1–2 (PAN L=Bus 1, R=Bus 2, C=ambos)'
                        : opt.id === '3-4'
                        ? 'Asignar canal a buses 3–4 (PAN L=Bus 3, R=Bus 4, C=ambos)'
                        : 'Desconectar canal de los buses 1–4 (conserva DIRECT OUT y AUX)'
                    }
                    style={
                      active
                        ? opt.id === 'off'
                          ? {
                              backgroundColor: 'var(--case-btn-bg)',
                              color: 'var(--case-btn-ink)',
                            }
                          : {
                              backgroundColor: 'var(--case-accent)',
                              color: 'var(--case-accent-ink)',
                            }
                        : { color: 'var(--case-well-muted)' }
                    }
                    className="py-0.5 text-[7.5px] font-display font-bold rounded-[2px] transition-colors cursor-pointer leading-none"
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>

            <RotaryKnob
              label="PAN"
              value={state.pan}
              min={-1}
              max={1}
              defaultValue={0}
              step={0.04}
              capColor="amber"
              size="xs"
              centerDetent
              formatValue={(v) => (Math.abs(v) < 0.04 ? 'C' : v < 0 ? `L${Math.round(-v * 10)}` : `R${Math.round(v * 10)}`)}
              formatEditValue={formatPanEditValue}
              parseValue={parsePanInput}
              onChange={(v) => patch({ pan: v })}
              onTouchChange={(touched) => onAutomationTouch?.(`ch:${state.id}:pan`, touched)}
            />
          </div>

          <button
            type="button"
            data-testid={`channel-${state.id}-direct-rec-btn`}
            aria-pressed={Boolean(state.directOutToRecordIn)}
            onClick={() =>
              patch({
                directOutToRecordIn: !state.directOutToRecordIn,
                recArmed: !state.directOutToRecordIn || fostexBusGroup !== 'off',
              })
            }
            title="Conectar DIRECT OUT (post-fader/post-EQ, pre-PAN) directamente a RECORD IN de Pista"
            style={
              fostexDirectFeedbackBlocked
                ? {
                    backgroundColor: 'var(--case-danger)',
                    color: 'var(--case-danger-ink)',
                    borderColor: 'var(--case-border)',
                  }
                : state.directOutToRecordIn
                ? {
                    backgroundColor: 'var(--case-ok)',
                    color: 'var(--case-ok-ink)',
                    borderColor: 'var(--case-border)',
                  }
                : undefined
            }
            className={`w-full py-[1px] px-1 text-[7px] font-mono font-bold rounded-[2px] border cursor-pointer leading-tight ${
              state.directOutToRecordIn ? '' : 'case-drawn-btn'
            }`}
          >
            {fostexDirectFeedbackBlocked
              ? `DIR→REC ${state.id} (BLOQ TAPE)`
              : state.directOutToRecordIn
              ? `DIRECT OUT → REC IN ${state.id} ON`
              : `DIRECT OUT → REC IN ${state.id}`}
          </button>
        </div>
      ) : (
        <div
          style={{ borderColor: 'var(--case-face-divider)' }}
          className={`w-full border-b grid grid-cols-[1fr_auto_1fr] items-center py-0 ${
            isTascam246 ? 'gap-0.5' : 'gap-1'
          }`}
        >
          {recordingMode === 'sync' ? (
            hasFourTrackAssignButtons ? (
              <div className="w-[38px] justify-self-start flex flex-col gap-[1px]">
                {([1, 3] as const).map((tNum) => {
                  const active = isPgmTrackActive(tNum);
                  return (
                    <button
                      key={tNum}
                      type="button"
                      data-testid={`channel-${state.id}-pgm-${tNum}-btn`}
                      aria-pressed={active}
                      title={`Asignar CH ${state.id} → PGM Pista ${tNum} (Paneo Odd/L)`}
                      onClick={() => togglePgmTrack(tNum)}
                      style={
                        active
                          ? {
                              backgroundColor: 'var(--case-danger)',
                              color: 'var(--case-danger-ink)',
                              borderColor: 'var(--case-border)',
                            }
                          : undefined
                      }
                      className={`py-[0.5px] px-[2px] text-[7px] font-mono font-bold rounded-[2px] border transition-colors whitespace-nowrap leading-tight cursor-pointer ${
                        active ? '' : 'case-drawn-btn'
                      }`}
                    >
                      PGM {tNum}
                    </button>
                  );
                })}
              </div>
            ) : (
              <div className="w-[36px] justify-self-start flex flex-col gap-[2px]">
                <button
                  type="button"
                  disabled={!isBusTargetActive('L', 1) && !canBusL1.allowed}
                  title={canBusL1.reason || 'Asignar BUS L → Pista 1'}
                  onClick={() => toggleBusL(1)}
                  style={
                    isBusTargetActive('L', 1)
                      ? {
                          backgroundColor: 'var(--case-danger)',
                          color: 'var(--case-danger-ink)',
                          borderColor: 'var(--case-border)',
                        }
                      : canBusL1.allowed
                      ? undefined
                      : {
                          backgroundColor: 'var(--case-btn-disabled-bg)',
                          color: 'var(--case-btn-disabled-ink)',
                          borderColor: 'var(--case-border-muted)',
                        }
                  }
                  className={`py-[1px] px-0.5 text-[7px] font-mono font-bold rounded-[2px] border transition-colors whitespace-nowrap leading-tight ${
                    isBusTargetActive('L', 1)
                      ? 'cursor-pointer'
                      : canBusL1.allowed
                      ? 'case-drawn-btn cursor-pointer'
                      : 'cursor-not-allowed opacity-70'
                  }`}
                >
                  L → P1
                </button>
                <button
                  type="button"
                  disabled={!isBusTargetActive('L', 3) && !canBusL3.allowed}
                  title={canBusL3.reason || 'Asignar BUS L → Pista 3'}
                  onClick={() => toggleBusL(3)}
                  style={
                    isBusTargetActive('L', 3)
                      ? {
                          backgroundColor: 'var(--case-danger)',
                          color: 'var(--case-danger-ink)',
                          borderColor: 'var(--case-border)',
                        }
                      : canBusL3.allowed
                      ? undefined
                      : {
                          backgroundColor: 'var(--case-btn-disabled-bg)',
                          color: 'var(--case-btn-disabled-ink)',
                          borderColor: 'var(--case-border-muted)',
                        }
                  }
                  className={`py-[1px] px-0.5 text-[7px] font-mono font-bold rounded-[2px] border transition-colors whitespace-nowrap leading-tight ${
                    isBusTargetActive('L', 3)
                      ? 'cursor-pointer'
                      : canBusL3.allowed
                      ? 'case-drawn-btn cursor-pointer'
                      : 'cursor-not-allowed opacity-70'
                  }`}
                >
                  L → P3
                </button>
              </div>
            )
          ) : (
            <div aria-hidden="true" />
          )}

          <div className="flex justify-center">
            <RotaryKnob
              label="PAN"
              value={state.pan}
              min={-1}
              max={1}
              defaultValue={0}
              step={0.04}
              capColor={hostMachineId === 'teac-144' ? 'green' : hostMachineId === 'tascam-246' ? 'dark' : 'dark-blue'}
              size="xs"
              centerDetent
              formatValue={(v) => (Math.abs(v) < 0.04 ? 'C' : v < 0 ? `L${Math.round(-v * 10)}` : `R${Math.round(v * 10)}`)}
              formatEditValue={formatPanEditValue}
              parseValue={parsePanInput}
              onChange={(v) => patch({ pan: v })}
              onTouchChange={(touched) => onAutomationTouch?.(`ch:${state.id}:pan`, touched)}
            />
          </div>

          {recordingMode === 'sync' ? (
            hasFourTrackAssignButtons ? (
              <div className="w-[38px] justify-self-end flex flex-col gap-[1px]">
                {([2, 4] as const).map((tNum) => {
                  const active = isPgmTrackActive(tNum);
                  return (
                    <button
                      key={tNum}
                      type="button"
                      data-testid={`channel-${state.id}-pgm-${tNum}-btn`}
                      aria-pressed={active}
                      title={`Asignar CH ${state.id} → PGM Pista ${tNum} (Paneo Even/R)`}
                      onClick={() => togglePgmTrack(tNum)}
                      style={
                        active
                          ? {
                              backgroundColor: 'var(--case-danger)',
                              color: 'var(--case-danger-ink)',
                              borderColor: 'var(--case-border)',
                            }
                          : undefined
                      }
                      className={`py-[0.5px] px-[2px] text-[7px] font-mono font-bold rounded-[2px] border transition-colors whitespace-nowrap leading-tight cursor-pointer ${
                        active ? '' : 'case-drawn-btn'
                      }`}
                    >
                      PGM {tNum}
                    </button>
                  );
                })}
              </div>
            ) : (
              <div className="w-[36px] justify-self-end flex flex-col gap-[2px]">
                <button
                  type="button"
                  disabled={!isBusTargetActive('R', 2) && !canBusR2.allowed}
                  title={canBusR2.reason || 'Asignar BUS R → Pista 2'}
                  onClick={() => toggleBusR(2)}
                  style={
                    isBusTargetActive('R', 2)
                      ? {
                          backgroundColor: 'var(--case-danger)',
                          color: 'var(--case-danger-ink)',
                          borderColor: 'var(--case-border)',
                        }
                      : canBusR2.allowed
                      ? undefined
                      : {
                          backgroundColor: 'var(--case-btn-disabled-bg)',
                          color: 'var(--case-btn-disabled-ink)',
                          borderColor: 'var(--case-border-muted)',
                        }
                  }
                  className={`py-[1px] px-0.5 text-[7px] font-mono font-bold rounded-[2px] border transition-colors whitespace-nowrap leading-tight ${
                    isBusTargetActive('R', 2)
                      ? 'cursor-pointer'
                      : canBusR2.allowed
                      ? 'case-drawn-btn cursor-pointer'
                      : 'cursor-not-allowed opacity-70'
                  }`}
                >
                  R → P2
                </button>
                <button
                  type="button"
                  disabled={!isBusTargetActive('R', 4) && !canBusR4.allowed}
                  title={canBusR4.reason || 'Asignar BUS R → Pista 4'}
                  onClick={() => toggleBusR(4)}
                  style={
                    isBusTargetActive('R', 4)
                      ? {
                          backgroundColor: 'var(--case-danger)',
                          color: 'var(--case-danger-ink)',
                          borderColor: 'var(--case-border)',
                        }
                      : canBusR4.allowed
                      ? undefined
                      : {
                          backgroundColor: 'var(--case-btn-disabled-bg)',
                          color: 'var(--case-btn-disabled-ink)',
                          borderColor: 'var(--case-border-muted)',
                        }
                  }
                  className={`py-[1px] px-0.5 text-[7px] font-mono font-bold rounded-[2px] border transition-colors whitespace-nowrap leading-tight ${
                    isBusTargetActive('R', 4)
                      ? 'cursor-pointer'
                      : canBusR4.allowed
                      ? 'case-drawn-btn cursor-pointer'
                      : 'cursor-not-allowed opacity-70'
                  }`}
                >
                  R → P4
                </button>
              </div>
            )
          ) : hasTapeReturnOnChannel ? (
            <button
              type="button"
              aria-pressed={isChannelRecArmed}
              aria-label={`Armar pista directa canal ${state.id}`}
              onClick={handleToggleFourChannelRecordArm}
              title={
                isChannelRecArmed
                  ? `Desarmar grabación directa de CH ${state.id} en Pista ${state.id}`
                  : fourChOtherArmedCount >= availablePhysicalInputs
                  ? `Límite de ${availablePhysicalInputs} entrada(s) física(s) alcanzado`
                  : `Armar CH ${state.id} directo a Pista ${state.id} (4 CH REC)`
              }
              style={
                isChannelRecArmed
                  ? {
                      backgroundColor: 'var(--case-danger)',
                      color: 'var(--case-danger-ink)',
                      borderColor: 'var(--case-border)',
                    }
                  : undefined
              }
              className={`w-full py-0.5 px-0.5 rounded-[2px] border text-center text-[6.5px] font-mono font-bold transition-colors cursor-pointer leading-tight ${
                isChannelRecArmed ? '' : 'case-drawn-btn'
              }`}
            >
              {isChannelRecArmed
                ? `DIRECTO → P${state.id}`
                : fourChOtherArmedCount >= availablePhysicalInputs
                ? `MÁX ${availablePhysicalInputs} IN ACTIVO`
                : `LISTO → P${state.id}`}
            </button>
          ) : (
            <span
              style={{ color: 'var(--case-face-ink-muted)' }}
              title="En modo 4 CH directo, CH 5–6 suman al bus L-R / Cue sin pista directa en cinta"
              className="text-[6.5px] font-mono font-bold text-center leading-tight"
            >
              SOLO MIX
            </span>
          )}
        </div>
      )}

      {/* Compact M / S + Linear Fader + Real-Time INPUT LED Meter */}
      <div
        className={`w-full pt-[1px] flex items-start ${isTascam246 ? 'gap-[2px]' : 'gap-1'} ${
          isFostex250
            ? 'fostex-fader-plate -mx-1 px-1 pb-[2px] mt-0 border-t rounded-b-[2px]'
            : ''
        }`}
      >
        <div
          className={`flex flex-col items-center justify-center shrink-0 gap-2 h-[110px] ${
            isTascam246 ? 'w-[18px]' : 'w-[34px]'
          }`}
        >
          <button
            type="button"
            data-testid={`channel-${state.id}-mute-btn`}
            aria-pressed={Boolean(state.mute)}
            aria-label={`Silenciar canal ${state.id}`}
            title={
              state.mute
                ? `Quitar Mute del Canal ${state.id}`
                : `Silenciar Canal ${state.id} (Mute)`
            }
            onClick={() => patch({ mute: !state.mute })}
            style={
              state.mute
                ? {
                    backgroundColor: 'var(--case-danger)',
                    color: 'var(--case-danger-ink)',
                    borderColor: 'var(--case-border)',
                  }
                : undefined
            }
            className={`w-[18px] h-[16px] text-[8px] font-display font-bold tracking-wider rounded-[2px] border transition-colors cursor-pointer leading-none flex items-center justify-center ${
              state.mute ? '' : 'case-drawn-btn'
            }`}
          >
            M
          </button>

          <button
            type="button"
            data-testid={`channel-${state.id}-solo-btn`}
            aria-pressed={Boolean(state.solo)}
            aria-label={`Solo canal ${state.id}`}
            title={
              state.solo
                ? `Desactivar Solo del Canal ${state.id}`
                : `Aislar Canal ${state.id} (Solo)`
            }
            onClick={() => patch({ solo: !state.solo })}
            style={
              state.solo
                ? {
                    backgroundColor: 'var(--case-accent-2)',
                    color: 'var(--case-accent-2-ink)',
                    borderColor: 'var(--case-border)',
                  }
                : undefined
            }
            className={`w-[18px] h-[16px] text-[8px] font-display font-bold tracking-wider rounded-[2px] border transition-colors cursor-pointer leading-none flex items-center justify-center ${
              state.solo ? '' : 'case-drawn-btn'
            }`}
          >
            S
          </button>
        </div>

        <div className={`flex-1 ${isTascam246 ? 'min-w-[56px]' : 'min-w-[60px]'}`}>
          <LinearFader
            label={`CH ${state.id}`}
            value={state.fader}
            defaultValue={0.7}
            compact
            onChange={(v) => patch({ fader: v })}
            onTouchChange={(touched) => onAutomationTouch?.(`ch:${state.id}:fader`, touched)}
          />
        </div>
        <ChannelInputLedMeter
          channelNumber={state.id}
          initialMeter={inputMeter ?? createIdleStageMeterTelemetry()}
          subscribeLiveTelemetry={subscribeLiveTelemetry}
          subscribeChannelInputSignal={subscribeChannelInputSignal}
          enableFallbackSignal={
            isExternalChannelInput(state.inputSelect) ||
            (Boolean(state.monitorEnabled) && state.monitorSource === 'input')
          }
          fallbackSignalLevel={
            isExternalChannelInput(state.inputSelect) ||
            (Boolean(state.monitorEnabled) && state.monitorSource === 'input')
              ? inputSignalLevel
              : 0
          }
          sourceLabel={
            state.inputSelect === 'off'
              ? 'OFF'
              : state.inputSelect === 'tape'
                ? 'TAPE'
                : isVirtualInput
                  ? 'SINTE'
                  : `EF ${resolvedActiveInputChannel}`
          }
        />
      </div>
    </section>
  );
});
